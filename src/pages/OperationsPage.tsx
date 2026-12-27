import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Copy,
  MessageCircle,
  Play,
  Plus,
  Printer,
  Receipt,
  Search,
  Send,
  Truck,
  XCircle,
} from 'lucide-react';
import type {
  AppSettings,
  AuthUser,
  Bill,
  Branch,
  Customer,
  DltJob,
  DltStatus,
  InspQueueItem,
  QueueStatus,
  Vehicle,
} from '../lib/types.ts';
import { api, clearQueryCache, friendlyErr } from '../lib/api.ts';
import { queueOfDay, trackBills } from '../lib/queries.ts';
import {
  CAR_TYPES,
  DAY_MS,
  carTypeLabel,
  formatDateFullBE,
  formatDateThai,
  formatShopInfo,
  formatTimeHM,
  money,
  round2,
  toIsoDate,
} from '../lib/format.ts';
import { smsMobile, smsParts, type SmsSendResult } from '../lib/sms.ts';
import { splitQueue } from '../lib/daily.ts';
import { isPickDue, trackGroup, trackNext, type TrackGroup } from '../lib/track.ts';
import { getDltJob, isDltBill, trackFactsOf } from '../lib/trackRows.ts';
import { isInspectionFailed, latestQueue } from '../lib/pay.ts';
import { ConfirmModal, Modal } from '../components/Modal.tsx';
import { PaymentModal } from '../components/PaymentModal.tsx';
import { DltRow } from '../components/DltRow.tsx';
import { TrackRow } from '../components/TrackRow.tsx';
import { ThaiDateInput } from '../components/ThaiDateInput.tsx';
import { RefreshNote } from '../components/RefreshNote.tsx';
import ProvinceInput from '../components/ProvinceInput.tsx';

export type OperationsTab = 'queue' | 'track' | 'dlt';

export interface OperationsPageProps {
  user: AuthUser;
  branch: Branch | null;
  branches: Branch[];
  settings: AppSettings;
  activeTab: OperationsTab;
  /** เปิดมาที่ตัวกรองนี้ (ปุ่มนัดรับในหน้าหลัก) */
  initialTrackFilter?: 'pick' | TrackGroup | null;
  queueEnabled: boolean;
  onTabChange: (tab: OperationsTab) => void;
  searchQuery: string;
  refreshKey: number;
  onOpenBillFromQueue: (
    vehicle: Partial<Vehicle>,
    customer?: Partial<Customer>,
    queueId?: number,
  ) => void;
  onOpenBill: (billId: number) => void;
  onDataChanged: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const QUEUE_STATUS_META: Record<
  QueueStatus,
  { label: string; badge: string }
> = {
  wait: { label: 'รอตรวจ', badge: 'saas-badge saas-badge-amber' },
  check: { label: 'กำลังตรวจ', badge: 'saas-badge saas-badge-sky' },
  pass: { label: 'ผ่าน', badge: 'saas-badge saas-badge-emerald' },
  fail: { label: 'ไม่ผ่าน', badge: 'saas-badge saas-badge-rose' },
};

const DLT_STAGE_META: Record<
  DltStatus,
  { label: string; next?: DltStatus; nextLabel?: string; badge: string }
> = {
  received: {
    label: 'รับเรื่อง',
    next: 'submitted',
    nextLabel: 'ยื่นขนส่งแล้ว',
    badge: 'saas-badge saas-badge-slate',
  },
  submitted: {
    label: 'ยื่นขนส่ง',
    next: 'plate',
    nextLabel: 'ได้ป้าย-เล่มแล้ว',
    badge: 'saas-badge saas-badge-sky',
  },
  plate: {
    label: 'ได้ป้าย-เล่มแล้ว',
    next: 'done',
    nextLabel: 'งานขนส่งเสร็จแล้ว',
    badge: 'saas-badge saas-badge-violet',
  },
  done: {
    label: 'เสร็จสิ้น',
    badge: 'saas-badge saas-badge-emerald',
  },
};

const getQueueLink = latestQueue;

/** มีคำขอยกเลิกบิลรออนุมัติ: พักงานไว้ก่อน */
const hasVoidRequest = (bill: Bill) =>
  (bill.bill_requests || []).some((r) => r.kind === 'void' && r.status === 'pending');

/** ตรวจไม่ผ่าน: งานขนส่งพักไว้จนตรวจซ้ำผ่าน (งานที่ยื่นจนได้ป้าย/เสร็จไปแล้วไม่นับ) */
function isDltHeld(bill: Bill, status: DltStatus): boolean {
  return status !== 'plate' && status !== 'done' && isInspectionFailed(bill);
}

function getDltLateDays(
  bill: Bill,
  job: DltJob | null,
  settings: AppSettings,
): { isLate: boolean; days: number; limit: number } {
  const status: DltStatus = job?.status || 'received';
  if (status === 'done') return { isLate: false, days: 0, limit: 0 };
  const fromStr =
    status === 'received'
      ? bill.bill_at
      : status === 'submitted'
        ? job?.submitted_at || bill.bill_at
        : job?.plate_at || bill.bill_at;
  const elapsed = Math.floor((Date.now() - new Date(fromStr).getTime()) / DAY_MS);
  const limit =
    status === 'received'
      ? Number(settings.dlt_late_received) || 2
      : status === 'submitted'
        ? Number(settings.dlt_late_submitted) || 7
        : Number(settings.dlt_late_plate) || 14;
  return { isLate: elapsed > limit, days: Math.max(0, elapsed), limit };
}

const ACTUAL_COST_RE = /\[จ่ายขนส่ง:(\d+(?:\.\d+)?)\]/;

function parseActualDltCost(rawNote: string | null | undefined): {
  actualCost: number | null;
  cleanNote: string;
} {
  const raw = String(rawNote || '');
  const match = ACTUAL_COST_RE.exec(raw);
  const actualCost = match ? Number(match[1]) : null;
  const cleanNote = raw.replace(ACTUAL_COST_RE, '').replace(/\s{2,}/g, ' ').trim();
  return {
    actualCost: actualCost !== null && !Number.isNaN(actualCost) ? actualCost : null,
    cleanNote,
  };
}

function encodeActualDltCost(cleanNote: string, actualCostStr: string): string {
  const stripped = cleanNote.replace(ACTUAL_COST_RE, '').trim();
  const num = Number(actualCostStr.trim());
  if (actualCostStr.trim() === '' || Number.isNaN(num) || num < 0) {
    return stripped;
  }
  const tag = `[จ่ายขนส่ง:${round2(num)}]`;
  return stripped ? `${tag} ${stripped}` : tag;
}

function calcBilledDltAmount(bill: Bill, settings: AppSettings): number {
  const dltNames = new Set([
    ...(settings.dlt_items_tax || []),
    ...(settings.dlt_items_tr || []),
    'ค่าปรับล่าช้า',
    'ค่าอากรแสตมป์',
  ]);
  const sum = (bill.items || [])
    .filter(([label]) => dltNames.has(label))
    .reduce((acc, [, amt]) => acc + (Number(amt) || 0), 0);
  if (sum > 0) return round2(sum);
  return round2((Number(bill.total) || 0) - (Number(bill.refund_total) || 0));
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function OperationsPage({
  user,
  branch,
  settings,
  activeTab,
  initialTrackFilter,
  queueEnabled,
  onTabChange,
  searchQuery,
  refreshKey,
  onOpenBillFromQueue,
  onOpenBill,
  onDataChanged,
  onNotify,
}: OperationsPageProps) {
  const todayIso = useMemo(() => toIsoDate(new Date()), []);
  const [queueDate, setQueueDate] = useState(todayIso);
  const [queueItems, setQueueItems] = useState<InspQueueItem[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);

  const [bills, setBills] = useState<Bill[]>([]);
  const [billsLoading, setBillsLoading] = useState(false);
  const [localSearch, setLocalSearch] = useState('');

  // Track filters
  const [trackFilter, setTrackFilter] = useState<'todo' | 'pick' | TrackGroup>(initialTrackFilter || 'todo');
  useEffect(() => {
    if (initialTrackFilter) setTrackFilter(initialTrackFilter);
  }, [initialTrackFilter]);
  const [payBillId, setPayBillId] = useState<number | null>(null);
  const [deliverConfirmBill, setDeliverConfirmBill] = useState<Bill | null>(null);
  const [trackLimit, setTrackLimit] = useState(20);

  // DLT filters & batch selection
  const [dltStage, setDltStage] = useState<'todo' | DltStatus>('todo');
  const [dltLateOnly, setDltLateOnly] = useState(false);
  const [selectedDltIds, setSelectedDltIds] = useState<number[]>([]);
  const [batchUpdatingDlt, setBatchUpdatingDlt] = useState(false);
  const [runnerSheetOpen, setRunnerSheetOpen] = useState(false);

  // Add to queue modal
  const [addQueueOpen, setAddQueueOpen] = useState(false);
  const [qPlate, setQPlate] = useState('');
  const [qProv, setQProv] = useState('นราธิวาส');
  const [qCarType, setQCarType] = useState('sedan');
  const [qCustName, setQCustName] = useState('');
  const [qTel, setQTel] = useState('');
  const [qNote, setQNote] = useState('');
  const [savingQueue, setSavingQueue] = useState(false);
  const [qPlateResults, setQPlateResults] = useState<Vehicle[]>([]);
  const [qPlateSearching, setQPlateSearching] = useState(false);
  const [qPlateOpen, setQPlateOpen] = useState(false);

  // Inspection fail / result modal (shared for queue & track)
  const [inspModal, setInspModal] = useState<{
    mode: 'queue' | 'bill';
    queueItem?: InspQueueItem;
    bill?: Bill;
    /** ว่าง = ยังไม่ได้เลือกผล ต้องเลือกก่อนบันทึก */
    result: 'pass' | 'fail' | '';
    reason: string;
    retest: string;
    note: string;
  } | null>(null);
  const [savingInsp, setSavingInsp] = useState(false);

  // DLT detail edit modal
  const [dltModal, setDltModal] = useState<{
    bill: Bill;
    status: DltStatus;
    certNo: string;
    receiptNo: string;
    actualCost: string;
    note: string;
  } | null>(null);
  const [savingDlt, setSavingDlt] = useState(false);

  // Notify customer ready for pickup modal
  const [notifyModal, setNotifyModal] = useState<{
    bill: Bill;
    message: string;
  } | null>(null);
  const [sendingNotifySms, setSendingNotifySms] = useState(false);
  const [notifyLineUserId, setNotifyLineUserId] = useState<string | null>(null);
  const [loadingNotifyLine, setLoadingNotifyLine] = useState(false);
  const [sendingNotifyLine, setSendingNotifyLine] = useState(false);

  const [busyId, setBusyId] = useState<string | null>(null);

  const trimmedGlobalSearch = searchQuery.trim();
  const effectiveSearch = (searchQuery || localSearch).trim().toLowerCase();

  const loadQueue = useCallback(async () => {
    if (!branch) return;
    setQueueLoading(true);
    try {
      const res = await queueOfDay(branch.id, queueDate);
      if (res.error) throw new Error(res.error.message);
      setQueueItems(res.data || []);
    } catch (err) {
      onNotify(friendlyErr(err, 'โหลดคิวตรวจสภาพไม่สำเร็จ'), 'error');
    } finally {
      setQueueLoading(false);
    }
  }, [branch, queueDate, onNotify]);

  const loadBills = useCallback(async () => {
    if (!branch) return;
    setBillsLoading(true);
    try {
      const res = await trackBills(branch.id);
      if (res.error) throw new Error(res.error.message);
      setBills(res.data || []);
    } catch (err) {
      onNotify(friendlyErr(err, 'โหลดข้อมูลติดตามงานไม่สำเร็จ'), 'error');
    } finally {
      setBillsLoading(false);
    }
  }, [branch, onNotify]);

  useEffect(() => {
    if (activeTab === 'queue') {
      void loadQueue();
    } else {
      void loadBills();
    }
  }, [activeTab, loadQueue, loadBills, refreshKey]);

  // Debounced existing-vehicle autocomplete for add-queue plate input
  useEffect(() => {
    const q = qPlate.trim();
    if (!addQueueOpen || !qPlateOpen || q.length < 2) {
      setQPlateResults([]);
      setQPlateSearching(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setQPlateSearching(true);
      try {
        const pattern = `*${q}*`;
        const vehRes = await api
          .from<Vehicle>('vehicles')
          .select('*,customers(*)')
          .or(`plate.ilike.${pattern}`)
          .order('updated_at', { ascending: false })
          .limit(6);

        if (cancelled) return;
        setQPlateResults(vehRes.data || []);
      } catch {
        if (!cancelled) setQPlateResults([]);
      } finally {
        if (!cancelled) setQPlateSearching(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addQueueOpen, qPlate, qPlateOpen]);

  const applyQueueVehiclePick = (v: Vehicle) => {
    setQPlate(v.plate || '');
    if (v.province) setQProv(v.province);
    if (v.car_type && CAR_TYPES.some(([code]) => code === v.car_type)) {
      setQCarType(v.car_type);
    }
    const c = v.customers ?? null;
    if (c) {
      const fullName = `${c.prefix || ''}${c.first_name || ''}${c.last_name ? ` ${c.last_name}` : ''}`.trim();
      setQCustName(fullName);
      setQTel(c.tel || '');
    }
    setQPlateOpen(false);
    setQPlateResults([]);
  };

  const handleAddQueue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branch) return;
    if (!qPlate.trim()) {
      onNotify('กรุณากรอกทะเบียนรถ', 'error');
      return;
    }
    setSavingQueue(true);
    try {
      const res = await api.from<InspQueueItem>('insp_queue').insert({
        branch_id: branch.id,
        plate: qPlate.trim(),
        province: qProv.trim(),
        car_type: qCarType,
        cust_name: qCustName.trim(),
        tel: qTel.trim(),
        note: qNote.trim(),
        status: 'wait',
        updated_by_name: user.name,
      });
      if (res.error) throw new Error(res.error.message);
      setAddQueueOpen(false);
      setQPlate('');
      setQProv('นราธิวาส');
      setQCarType('sedan');
      setQCustName('');
      setQTel('');
      setQNote('');
      setQPlateOpen(false);
      setQPlateResults([]);
      onNotify('เพิ่มรถเข้าคิวตรวจสภาพเรียบร้อย', 'success');
      onDataChanged();
      void loadQueue();
    } catch (err) {
      onNotify(friendlyErr(err, 'เพิ่มรถเข้าคิวไม่สำเร็จ'), 'error');
    } finally {
      setSavingQueue(false);
    }
  };

  const handleQueueStatus = async (item: InspQueueItem, next: QueueStatus) => {
    setBusyId(`q-${item.id}`);
    try {
      const nowIso = new Date().toISOString();
      const patch: Record<string, unknown> = {
        status: next,
        updated_by_name: user.name,
      };
      if (next === 'check' && !item.started_at) patch.started_at = nowIso;
      if (next === 'pass' || next === 'fail') patch.finished_at = nowIso;

      const res = await api.from('insp_queue').update(patch).eq('id', item.id);
      if (res.error) throw new Error(res.error.message);

      if (item.bill_id && (next === 'pass' || next === 'fail')) {
        const bRes = await api.bills.setInspResult({
          billId: item.bill_id,
          result: next,
        });
        if (bRes.error) throw new Error(bRes.error.message);
      }

      onNotify(`อัปเดตสถานะ ${item.plate} เป็น "${QUEUE_STATUS_META[next].label}" แล้ว`, 'success');
      onDataChanged();
      void loadQueue();
    } catch (err) {
      onNotify(friendlyErr(err, 'อัปเดตสถานะคิวไม่สำเร็จ'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveInspModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspModal) return;
    if (!inspModal.result) {
      onNotify('กรุณาเลือกผลตรวจ ผ่าน หรือ ไม่ผ่าน', 'error');
      return;
    }
    setSavingInsp(true);
    try {
      const nowIso = new Date().toISOString();
      if (inspModal.mode === 'queue' && inspModal.queueItem) {
        const item = inspModal.queueItem;
        const noteCombined = [inspModal.reason.trim(), inspModal.note.trim()]
          .filter(Boolean)
          .join(' — ');
        const qRes = await api
          .from('insp_queue')
          .update({
            status: inspModal.result,
            finished_at: nowIso,
            retest_date: inspModal.retest || null,
            note: noteCombined || item.note,
            updated_by_name: user.name,
          })
          .eq('id', item.id);
        if (qRes.error) throw new Error(qRes.error.message);

        if (item.bill_id) {
          const bRes = await api.bills.setInspResult({
            billId: item.bill_id,
            result: inspModal.result,
            reason: inspModal.reason.trim(),
            retest: inspModal.retest || undefined,
            note: inspModal.note.trim(),
          });
          if (bRes.error) throw new Error(bRes.error.message);
        }
        onNotify('บันทึกผลตรวจสภาพเรียบร้อย', 'success');
        setInspModal(null);
        onDataChanged();
        void loadQueue();
      } else if (inspModal.mode === 'bill' && inspModal.bill) {
        const bRes = await api.bills.setInspResult({
          billId: inspModal.bill.id,
          result: inspModal.result,
          reason: inspModal.reason.trim(),
          retest: inspModal.retest || undefined,
          note: inspModal.note.trim(),
        });
        if (bRes.error) throw new Error(bRes.error.message);
        // ระบบยึดผลจากคิวก่อนผลในบิล ถ้าไม่แก้คิวด้วย รถที่ตรวจซ้ำผ่านจะยังค้างว่าไม่ผ่าน
        const queue = getQueueLink(inspModal.bill);
        if (queue && queue.status !== inspModal.result) {
          const qRes = await api
            .from('insp_queue')
            .update({
              status: inspModal.result,
              finished_at: nowIso,
              retest_date: inspModal.result === 'fail' ? inspModal.retest || null : null,
              updated_by_name: user.name,
            })
            .eq('id', queue.id);
          if (qRes.error) throw new Error(qRes.error.message);
        }
        onNotify('บันทึกผลตรวจสภาพเรียบร้อย', 'success');
        setInspModal(null);
        onDataChanged();
        void loadBills();
      }
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกผลตรวจสภาพไม่สำเร็จ'), 'error');
    } finally {
      setSavingInsp(false);
    }
  };

  const handleOpenBillFromQueueClick = async (item: InspQueueItem) => {
    if (item.billed && item.bill_id) {
      onOpenBill(item.bill_id);
      return;
    }
    setBusyId(`bill-${item.id}`);
    try {
      const res = await api
        .from<Vehicle>('vehicles')
        .select('*,customers(*)')
        .eq('plate', item.plate.trim())
        .limit(5);
      const matches = res.data || [];
      const exact =
        matches.find(
          (v) =>
            !item.province ||
            !v.province ||
            v.province.trim() === item.province.trim(),
        ) || matches[0];

      if (exact) {
        onOpenBillFromQueue(exact, exact.customers || undefined, item.id);
      } else {
        onOpenBillFromQueue(
          {
            plate: item.plate,
            province: item.province,
            car_type: item.car_type || 'sedan',
          },
          item.cust_name || item.tel
            ? {
                first_name: item.cust_name,
                tel: item.tel,
              }
            : undefined,
          item.id,
        );
      }
    } catch (err) {
      onNotify(friendlyErr(err, 'ค้นหาข้อมูลรถไม่สำเร็จ'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleDelivered = async (bill: Bill) => {
    setBusyId(`del-${bill.id}`);
    try {
      const undo = Boolean(bill.delivered_at);
      const res = await api.bills.markDelivered(bill.id, undo);
      if (res.error) throw new Error(res.error.message);
      onNotify(undo ? 'ยกเลิกสถานะส่งมอบแล้ว' : 'บันทึกส่งมอบลูกค้าเรียบร้อย', 'success');
      onDataChanged();
      void loadBills();
    } catch (err) {
      onNotify(friendlyErr(err, 'อัปเดตสถานะส่งมอบไม่สำเร็จ'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const updateDltJob = async (
    bill: Bill,
    status: DltStatus,
    extra?: { cert_no?: string; receipt_no?: string; note?: string },
  ) => {
    if (!branch) return;
    setBusyId(`dlt-${bill.id}`);
    try {
      const prev = getDltJob(bill);
      const nowIso = new Date().toISOString();
      const payload: Record<string, unknown> = {
        bill_id: bill.id,
        branch_id: bill.branch_id || branch.id,
        status,
        cert_no: extra?.cert_no ?? prev?.cert_no ?? '',
        receipt_no: extra?.receipt_no ?? prev?.receipt_no ?? '',
        note: extra?.note ?? prev?.note ?? '',
        submitted_at:
          status === 'submitted'
            ? prev?.submitted_at || nowIso
            : prev?.submitted_at || null,
        plate_at:
          status === 'plate' ? prev?.plate_at || nowIso : prev?.plate_at || null,
        done_at: status === 'done' ? nowIso : prev?.done_at || null,
        updated_by_name: user.name,
      };
      const res = await api
        .from('dlt_jobs')
        .upsert(payload, { onConflict: 'bill_id' });
      if (res.error) throw new Error(res.error.message);
      onNotify(`อัปเดตงานขนส่งเป็น "${DLT_STAGE_META[status].label}" แล้ว`, 'success');
      onDataChanged();
      void loadBills();
    } catch (err) {
      onNotify(friendlyErr(err, 'อัปเดตงานขนส่งไม่สำเร็จ'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveDltModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dltModal) return;
    setSavingDlt(true);
    try {
      const encodedNote = encodeActualDltCost(dltModal.note, dltModal.actualCost);
      await updateDltJob(dltModal.bill, dltModal.status, {
        cert_no: dltModal.certNo.trim(),
        receipt_no: dltModal.receiptNo.trim(),
        note: encodedNote,
      });
      setDltModal(null);
    } finally {
      setSavingDlt(false);
    }
  };

  const handleOpenNotifyPickup = (bill: Bill) => {
    const shop = formatShopInfo(branch);
    const platePart = [bill.snapshot?.plate?.trim(), bill.snapshot?.prov?.trim()]
      .filter(Boolean)
      .join(' ');
    const message = `${shop.title} แจ้งลูกค้า${platePart ? ` ทะเบียน ${platePart}` : ''} ป้าย/เล่มเอกสารเรียบร้อยแล้ว สามารถมารับได้ที่ร้านครับ${shop.phone ? ` โทร ${shop.phone}` : ''}`;
    setNotifyLineUserId(null);
    setNotifyModal({ bill, message });
  };

  useEffect(() => {
    const custId = notifyModal?.bill.customer_id;
    if (!notifyModal || !custId) {
      setNotifyLineUserId(null);
      setLoadingNotifyLine(false);
      return;
    }
    let cancelled = false;
    setLoadingNotifyLine(true);
    void api
      .from<{ line_user_id?: string | null }>('customers')
      .select('line_user_id')
      .eq('id', custId)
      .maybeSingle()
      .then((res) => {
        if (cancelled) return;
        setNotifyLineUserId(res.data?.line_user_id || null);
      })
      .catch(() => {
        if (!cancelled) setNotifyLineUserId(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingNotifyLine(false);
      });
    return () => {
      cancelled = true;
    };
  }, [notifyModal?.bill.id, notifyModal?.bill.customer_id]);

  const handleSendNotifyLine = async () => {
    if (!notifyModal) return;
    const message = notifyModal.message.trim();
    if (!message) {
      onNotify('กรุณากรอกข้อความก่อนส่ง LINE', 'error');
      return;
    }
    setSendingNotifyLine(true);
    try {
      const res = await api.rpc<{ ok: boolean; error?: string }>('line_notify_pickup', {
        p_bill_id: notifyModal.bill.id,
        p_message: message,
      });
      if (res.error) throw new Error(res.error.message);
      if (res.data && !res.data.ok) {
        throw new Error(res.data.error || 'ส่งแจ้งเตือนผ่าน LINE ไม่สำเร็จ');
      }
      onNotify('ส่งแจ้งเตือนผ่าน LINE OA เรียบร้อยแล้ว', 'success');
      setNotifyModal(null);
    } catch (err) {
      onNotify(friendlyErr(err, 'ส่งแจ้งเตือนผ่าน LINE ไม่สำเร็จ'), 'error');
    } finally {
      setSendingNotifyLine(false);
    }
  };

  const handleCopyNotifyMessage = async () => {
    if (!notifyModal) return;
    const text = notifyModal.message.trim();
    if (!text) {
      onNotify('กรุณากรอกข้อความก่อนคัดลอก', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onNotify('คัดลอกข้อความแจ้งลูกค้าเรียบร้อย', 'success');
    } catch (err) {
      onNotify(friendlyErr(err, 'คัดลอกข้อความไม่สำเร็จ กรุณาลองอีกครั้ง'), 'error');
    }
  };

  const handleSendNotifySms = async () => {
    if (!notifyModal) return;
    const mobile = smsMobile(notifyModal.bill.snapshot?.tel);
    if (!mobile) {
      onNotify('เบอร์โทรลูกค้าไม่รองรับการส่ง SMS', 'error');
      return;
    }
    const message = notifyModal.message.trim();
    if (!message) {
      onNotify('กรุณากรอกข้อความก่อนส่ง SMS', 'error');
      return;
    }
    setSendingNotifySms(true);
    try {
      const res = await api.rpc<SmsSendResult>('sms_send', {
        p_items: [
          {
            to: mobile,
            message,
            kind: 'other',
            branch_id: branch?.id ?? null,
            vehicle_id: notifyModal.bill.vehicle_id ?? null,
          },
        ],
      });
      if (res.error) throw new Error(res.error.message);
      const data = res.data;
      if (data && data.failed > 0 && data.sent === 0) {
        const itemErr = data.results?.[0]?.error;
        throw new Error(itemErr || 'ส่ง SMS แจ้งลูกค้าไม่สำเร็จ');
      }
      onNotify(`ส่ง SMS แจ้งลูกค้า (${mobile}) เรียบร้อยแล้ว`, 'success');
      setNotifyModal(null);
    } catch (err) {
      onNotify(friendlyErr(err, 'ส่ง SMS แจ้งลูกค้าไม่สำเร็จ'), 'error');
    } finally {
      setSendingNotifySms(false);
    }
  };

  const handleBatchDltStatus = async (
    rows: Array<{ bill: Bill; job: DltJob | null }>,
    status: DltStatus,
  ) => {
    if (!branch || rows.length === 0) return;
    setBatchUpdatingDlt(true);
    const nowIso = new Date().toISOString();
    let okCount = 0;
    let firstErr = '';
    try {
      for (const { bill, job } of rows) {
        const payload: Record<string, unknown> = {
          bill_id: bill.id,
          branch_id: bill.branch_id || branch.id,
          status,
          cert_no: job?.cert_no ?? '',
          receipt_no: job?.receipt_no ?? '',
          note: job?.note ?? '',
          submitted_at:
            status === 'submitted'
              ? job?.submitted_at || nowIso
              : job?.submitted_at || null,
          plate_at:
            status === 'plate' ? job?.plate_at || nowIso : job?.plate_at || null,
          done_at: status === 'done' ? nowIso : job?.done_at || null,
          updated_by_name: user.name,
        };
        const res = await api
          .from('dlt_jobs')
          .upsert(payload, { onConflict: 'bill_id' });
        if (res.error) {
          if (!firstErr) firstErr = res.error.message;
        } else {
          okCount++;
        }
      }
      if (okCount > 0) {
        onNotify(
          `อัปเดตสถานะเป็น "${DLT_STAGE_META[status].label}" สำเร็จ ${okCount}/${rows.length} คัน`,
          firstErr ? 'info' : 'success',
        );
        setSelectedDltIds([]);
        onDataChanged();
        void loadBills();
      }
      if (firstErr) {
        onNotify(friendlyErr(firstErr, 'บางรายการไม่สามารถอัปเดตได้'), 'error');
      }
    } finally {
      setBatchUpdatingDlt(false);
    }
  };

  const handlePrintRunnerSheet = (
    rows: Array<{ bill: Bill; job: DltJob | null; status: DltStatus }>,
  ) => {
    if (rows.length === 0) return;
    const win = window.open('', '_blank', 'width=960,height=720');
    if (!win) {
      onNotify('กรุณาอนุญาตป๊อปอัปเพื่อพิมพ์ใบนำส่งขนส่ง', 'error');
      return;
    }
    const todayBE = formatDateFullBE(new Date());
    const totalBilled = rows.reduce(
      (s, r) => s + calcBilledDltAmount(r.bill, settings),
      0,
    );
    const bodyRows = rows
      .map(({ bill }, idx) => {
        const billed = calcBilledDltAmount(bill, settings);
        const docStatus = bill.snapshot?.doc || 'รับเล่มแล้ว';
        const itemsText = (bill.items || []).map(([lbl]) => lbl).join(', ');
        return `<tr>
          <td class="c">${idx + 1}</td>
          <td><b>${escapeHtml(bill.snapshot?.plate || '–')}</b><br/><span class="sub">${escapeHtml(bill.snapshot?.prov || '')}</span></td>
          <td>${escapeHtml(carTypeLabel(bill.snapshot?.ctype))}</td>
          <td>${escapeHtml(bill.snapshot?.name || 'ลูกค้าทั่วไป')}${bill.snapshot?.tel ? `<br/><span class="sub">${escapeHtml(bill.snapshot.tel)}</span>` : ''}</td>
          <td>${escapeHtml(docStatus)}<br/><span class="sub">${escapeHtml(itemsText)}</span></td>
          <td class="c">${escapeHtml(bill.bill_no || `#${bill.id}`)}</td>
          <td class="r">${money(billed)}</td>
          <td></td>
        </tr>`;
      })
      .join('');

    const html = `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8" />
<title>ใบนำส่งงานขนส่ง — ${escapeHtml(branch?.name || 'สยามเซอร์วิส')}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  body { font-family: "Sarabun", "Noto Sans Thai", sans-serif; color: #0f172a; margin: 0; font-size: 11pt; }
  h1 { margin: 0; font-size: 16pt; color: #14248f; }
  .meta { display: flex; justify-content: space-between; margin: 6px 0 14px; font-size: 10pt; color: #475569; border-bottom: 2px solid #14248f; padding-bottom: 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 7px; vertical-align: top; }
  th { background: #eef2ff; color: #1e293b; font-weight: 700; text-align: left; }
  .c { text-align: center; }
  .r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sub { font-size: 8.5pt; color: #64748b; }
  tfoot td { font-weight: 700; background: #f8fafc; }
  .signs { display: flex; justify-content: space-around; margin-top: 36px; font-size: 10pt; }
  .sign-box { width: 220px; text-align: center; }
  .sign-line { border-bottom: 1px dotted #334155; height: 34px; margin-bottom: 6px; }
</style>
</head>
<body>
  <h1>ใบนำส่งงานขนส่ง — ${escapeHtml(branch?.name || 'ตรอ.สยามเซอร์วิส')}</h1>
  <div class="meta">
    <div>วันที่พิมพ์: <b>${escapeHtml(todayBE)}</b> · ผู้จัดทำ: ${escapeHtml(user.name)}</div>
    <div>จำนวนทั้งหมด: <b>${rows.length} คัน</b></div>
  </div>
  <table>
    <thead>
      <tr>
        <th class="c" style="width:32px">#</th>
        <th>ทะเบียน / จังหวัด</th>
        <th>ประเภทรถ</th>
        <th>ชื่อลูกค้า</th>
        <th>สถานะเล่ม / รายการ</th>
        <th class="c">เลขที่บิล</th>
        <th class="r">ยอดภาษี/บิล (฿)</th>
        <th style="width:90px">จ่ายจริง / หมายเหตุ</th>
      </tr>
    </thead>
    <tbody>${bodyRows}</tbody>
    <tfoot>
      <tr>
        <td colspan="6" class="r">รวมยอดเรียกเก็บ (${rows.length} คัน)</td>
        <td class="r">${money(totalBilled)}</td>
        <td></td>
      </tr>
    </tfoot>
  </table>
  <div class="signs">
    <div class="sign-box">
      <div class="sign-line"></div>
      <div>ผู้ส่งงาน (${escapeHtml(user.name)})</div>
      <div class="sub">วันที่ ......../......../............</div>
    </div>
    <div class="sign-box">
      <div class="sign-line"></div>
      <div>ผู้ตรวจรับ / เจ้าหน้าที่วิ่งขนส่ง</div>
      <div class="sub">วันที่ ......../......../............</div>
    </div>
  </div>
  <script>window.onload = function(){ window.print(); };</script>
</body>
</html>`;
    win.document.open();
    win.document.write(html);
    win.document.close();
  };

  // Filtered queue
  const filteredQueue = useMemo(() => {
    if (!effectiveSearch) return queueItems;
    return queueItems.filter((q) =>
      `${q.plate} ${q.province} ${q.cust_name} ${q.tel} ${q.note}`
        .toLowerCase()
        .includes(effectiveSearch),
    );
  }, [queueItems, effectiveSearch]);

  const queueGroups = useMemo(() => {
    const { active, done } = splitQueue(filteredQueue);
    return [
      { title: 'ต้องตรวจ', empty: 'ตรวจครบทุกคันแล้ว', items: active },
      { title: 'ตรวจเสร็จแล้ว', empty: '', items: done },
    ];
  }, [filteredQueue]);

  const queueStats = useMemo(() => {
    const wait = queueItems.filter((q) => q.status === 'wait').length;
    const check = queueItems.filter((q) => q.status === 'check').length;
    const pass = queueItems.filter((q) => q.status === 'pass').length;
    const fail = queueItems.filter((q) => q.status === 'fail').length;
    return { total: queueItems.length, wait, check, pass, fail };
  }, [queueItems]);

  // ติดตามงาน: รถแต่ละคันมีงานถัดไปอย่างเดียว
  const isMgr = user.role === 'owner' || user.role === 'head';
  const trackRows = useMemo(
    () =>
      bills.map((bill) => {
        const job = getDltJob(bill);
        const facts = trackFactsOf(bill, settings, isMgr);
        const step = trackNext(facts);
        return { bill, job, facts, step, group: trackGroup(step) };
      }),
    [bills, settings, isMgr],
  );

  const trackCounts = useMemo(() => {
    const n: Record<'todo' | TrackGroup, number> = {
      todo: 0, insp: 0, pay: 0, dlt: 0, deliver: 0, done: 0,
    };
    for (const row of trackRows) {
      n[row.group]++;
      if (row.group !== 'done') n.todo++;
    }
    return n;
  }, [trackRows]);

  // นัดรับเอกสาร: ถึงวันนัดแล้ว (รวมที่เลยนัด) และยังไม่ส่งมอบ
  const pickDueCount = useMemo(
    () => trackRows.filter(({ bill: b }) => isPickDue(b.pick_date, Boolean(b.delivered_at), todayIso)).length,
    [trackRows, todayIso],
  );

  // ค้นหาแล้วหาในทุกงาน จะได้ไม่ต้องรู้ก่อนว่ารถอยู่ขั้นไหน
  const filteredTrackRows = useMemo(() => {
    const rows = trackRows.filter(({ bill: b, group }) => {
      if (effectiveSearch) {
        return `${b.bill_no || ''} ${b.snapshot?.plate || ''} ${b.snapshot?.prov || ''} ${b.snapshot?.name || ''} ${b.snapshot?.tel || ''}`
          .toLowerCase()
          .includes(effectiveSearch);
      }
      if (trackFilter === 'pick') return isPickDue(b.pick_date, Boolean(b.delivered_at), todayIso);
      return trackFilter === 'todo' ? group !== 'done' : group === trackFilter;
    });
    // นัดรับ: เลยนัดนานสุดขึ้นก่อน
    if (trackFilter === 'pick' && !effectiveSearch) {
      rows.sort((a, z) => String(a.bill.pick_date).localeCompare(String(z.bill.pick_date)));
    }
    return rows;
  }, [trackRows, trackFilter, effectiveSearch, todayIso]);

  const payBill = bills.find((b) => b.id === payBillId) || null;

  // DLT bills
  const dltRows = useMemo(() => {
    return bills
      .filter((b) => isDltBill(b, settings))
      .map((b) => {
        const job = getDltJob(b);
        const status: DltStatus = job?.status || 'received';
        const late = getDltLateDays(b, job, settings);
        return { bill: b, job, status, late };
      });
  }, [bills, settings]);

  const dltCounts = useMemo(() => {
    return {
      todo: dltRows.filter((r) => r.status !== 'done').length,
      received: dltRows.filter((r) => r.status === 'received').length,
      submitted: dltRows.filter((r) => r.status === 'submitted').length,
      plate: dltRows.filter((r) => r.status === 'plate').length,
      done: dltRows.filter((r) => r.status === 'done').length,
      late: dltRows.filter((r) => r.late.isLate).length,
    };
  }, [dltRows]);

  const filteredDltRows = useMemo(() => {
    return dltRows.filter((r) => {
      // กำลังค้นหา: หาจากทุกสถานะ
      if (!effectiveSearch) {
        if (dltStage === 'todo' ? r.status === 'done' : r.status !== dltStage) return false;
        if (dltLateOnly && !r.late.isLate) return false;
      } else {
        const hay = `${r.bill.bill_no || ''} ${r.bill.snapshot?.plate || ''} ${r.bill.snapshot?.name || ''} ${r.job?.cert_no || ''} ${r.job?.receipt_no || ''}`.toLowerCase();
        if (!hay.includes(effectiveSearch)) return false;
      }
      return true;
    });
  }, [dltRows, dltStage, dltLateOnly, effectiveSearch]);

  // รถตรวจไม่ผ่านเลือกทำเป็นชุดหรือพิมพ์ใบนำส่งไม่ได้
  const selectableDltRows = useMemo(
    () => filteredDltRows.filter((r) => !hasVoidRequest(r.bill) && !isDltHeld(r.bill, r.status)),
    [filteredDltRows],
  );

  const selectedDltRows = useMemo(
    () => selectableDltRows.filter((r) => selectedDltIds.includes(r.bill.id)),
    [selectableDltRows, selectedDltIds],
  );

  const allFilteredDltSelected =
    selectableDltRows.length > 0 && selectedDltRows.length === selectableDltRows.length;

  const toggleSelectAllDlt = () => {
    if (allFilteredDltSelected) {
      setSelectedDltIds([]);
    } else {
      setSelectedDltIds(selectableDltRows.map((r) => r.bill.id));
    }
  };

  const toggleSelectOneDlt = (billId: number) => {
    setSelectedDltIds((prev) =>
      prev.includes(billId) ? prev.filter((id) => id !== billId) : [...prev, billId],
    );
  };

  const TABS: Array<{ key: OperationsTab; label: string; icon: typeof ClipboardCheck }> = [
    { key: 'queue', label: 'คิวตรวจสภาพ', icon: ClipboardCheck },
    { key: 'track', label: 'รถทุกคัน', icon: ClipboardList },
    { key: 'dlt', label: 'งานขนส่ง', icon: Truck },
  ];
  const visibleTabs = TABS.filter((t) => t.key !== 'queue' || queueEnabled);

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">ติดตามงาน</h1>
          <p className="saas-page-subtitle">
            {activeTab === 'queue'
              ? 'รถที่รอตรวจวันนี้ ตรวจเสร็จแล้วกดลงผล'
              : activeTab === 'track'
                ? 'กดปุ่มสีฟ้าของรถแต่ละคันเพื่อทำขั้นต่อไป'
                : 'รถที่ต้องยื่นเรื่องกับขนส่งและรอรับป้ายหรือเล่ม'}
          </p>
        </div>

        <div className="saas-tabs flex w-full sm:inline-flex sm:w-auto">
          {visibleTabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onTabChange(t.key)}
                className={`saas-tab min-h-[44px] flex-1 justify-center whitespace-nowrap px-3 text-sm sm:flex-none ${active ? 'saas-tab-active' : ''}`}
              >
                <Icon className={`hidden h-4 w-4 sm:block ${active ? 'text-sky-600' : 'text-slate-400'}`} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: QUEUE */}
      {activeTab === 'queue' && (
        <div className="space-y-4">
          {/* Toolbar */}
          <div className="saas-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <ThaiDateInput
                value={queueDate}
                onChange={(iso) => iso && setQueueDate(iso)}
                showToday
              />
              <div className="relative min-w-0 flex-1 sm:flex-none">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => setLocalSearch(e.target.value)}
                  placeholder="กรองเฉพาะรายการในหน้านี้ (ทะเบียน/ชื่อ)"
                  className="saas-input w-full pl-9 sm:w-72"
                />
              </div>
              <RefreshNote busy={queueLoading} onRefresh={() => { clearQueryCache(); void loadQueue(); }} />
            </div>

            <button
              type="button"
              onClick={() => setAddQueueOpen(true)}
              className="saas-btn-primary"
            >
              <Plus className="h-4 w-4" />
              เพิ่มรถเข้าคิว
            </button>
          </div>

          {/* Stats Strip */}
          <dl className="saas-card grid grid-cols-4 divide-x divide-slate-200 py-3 text-center">
            {[
              { label: 'รอตรวจ', val: queueStats.wait, cls: 'text-amber-700' },
              { label: 'กำลังตรวจ', val: queueStats.check, cls: 'text-sky-600' },
              { label: 'ผ่าน', val: queueStats.pass, cls: 'text-emerald-700' },
              { label: 'ไม่ผ่าน', val: queueStats.fail, cls: 'text-rose-700' },
            ].map((st) => (
              <div key={st.label} className="px-1">
                <dt className="saas-kpi-label whitespace-nowrap">{st.label}</dt>
                <dd className={`mt-0.5 text-xl font-bold tabular-nums ${st.val ? st.cls : 'text-slate-400'}`}>
                  {st.val}
                </dd>
              </div>
            ))}
          </dl>

          {trimmedGlobalSearch && (
            <div className="flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3.5 py-2 text-sm text-sky-900">
              <Search className="h-4 w-4 shrink-0 text-sky-600" />
              <span className="min-w-0 truncate">
                กำลังกรองจากช่องค้นหาด้านบน: &ldquo;{trimmedGlobalSearch}&rdquo;
              </span>
            </div>
          )}

          {/* Queue List */}
          <div className="saas-card overflow-hidden">
            {queueLoading && queueItems.length === 0 ? (
              <div className="saas-empty">กำลังโหลดคิวตรวจสภาพ...</div>
            ) : filteredQueue.length === 0 ? (
              <div className="saas-empty">
                ยังไม่มีรถในคิวตรวจสภาพสำหรับวันที่ {formatDateThai(queueDate)}
                <p className="mt-2 text-sm text-slate-500">
                  คิวนี้สำหรับรถที่มารอตรวจก่อนเปิดบิล รถที่เปิดบิลแล้วดูได้ที่แท็บ "รถทุกคัน"
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setTrackFilter('insp');
                    onTabChange('track');
                  }}
                  className="saas-btn-secondary mt-3"
                >
                  ดูรถที่เปิดบิลแล้ว รอผลตรวจ
                </button>
              </div>
            ) : (
              queueGroups.map((group) => (
              <section key={group.title} className="border-b border-slate-200 last:border-b-0">
                {(group.items.length > 0 || group.empty) && (
                  <h2 className="border-b border-slate-200 bg-slate-50 px-5 py-2.5 text-sm font-semibold text-slate-900 tabular-nums">
                    {group.title} ({group.items.length} คัน)
                  </h2>
                )}
                {group.items.length === 0 && group.empty && (
                  <p className="px-5 py-5 text-sm text-slate-500">{group.empty}</p>
                )}
                <div className="divide-y divide-slate-100">
                {group.items.map((item) => {
                  const meta = QUEUE_STATUS_META[item.status] || QUEUE_STATUS_META.wait;
                  const isBusy = busyId === `q-${item.id}` || busyId === `bill-${item.id}`;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-col gap-3 px-5 py-4 transition-colors hover:bg-slate-50/70 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-lg font-bold text-slate-900">{item.plate}</span>
                          {item.province && (
                            <span className="text-xs font-medium text-slate-500">{item.province}</span>
                          )}
                          <span className={meta.badge}>{meta.label}</span>
                          {Boolean(item.billed) && (
                            <span className="saas-badge saas-badge-emerald">เปิดบิลแล้ว</span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                          <span>{carTypeLabel(item.car_type)}</span>
                          {item.cust_name && <span>ลูกค้า: {item.cust_name}</span>}
                          {item.tel && <span>โทร: {item.tel}</span>}
                          <span className="tabular-nums">เข้าคิว {formatTimeHM(item.created_at)} น.</span>
                        </div>
                        {(item.note || item.retest_date) && (
                          <div className="text-xs text-slate-600">
                            {item.note && <span>หมายเหตุ: {item.note}</span>}
                            {item.retest_date && (
                              <span className="ml-2 font-medium text-rose-600">
                                นัดตรวจซ้ำ: {formatDateThai(item.retest_date)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0 sm:items-center">
                        {item.status === 'wait' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleQueueStatus(item, 'check')}
                            className="saas-btn-primary min-h-[44px] whitespace-nowrap px-3"
                          >
                            <Play className="h-4 w-4" />
                            เริ่มตรวจ
                          </button>
                        )}
                        {item.status !== 'pass' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleQueueStatus(item, 'pass')}
                            className={
                              item.status === 'check'
                                ? 'inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-2xs transition-colors duration-150 hover:bg-emerald-700 active:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/35 focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50'
                                : 'saas-btn-secondary min-h-[44px] whitespace-nowrap px-4'
                            }
                          >
                            <CheckCircle2 className="h-4 w-4" />
                            ผ่าน
                          </button>
                        )}
                        {item.status !== 'fail' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              setInspModal({
                                mode: 'queue',
                                queueItem: item,
                                result: 'fail',
                                reason: '',
                                retest: '',
                                note: item.note || '',
                              })
                            }
                            className="saas-btn-secondary min-h-[44px] whitespace-nowrap border-rose-300 px-3 text-rose-700 hover:border-rose-400 hover:bg-rose-50 hover:text-rose-800"
                          >
                            <XCircle className="h-4 w-4" />
                            ไม่ผ่าน
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleOpenBillFromQueueClick(item)}
                          className="saas-btn-secondary min-h-[44px] whitespace-nowrap px-3"
                        >
                          <Receipt className="h-4 w-4" />
                          {item.billed && item.bill_id ? 'ดูบิล' : 'เปิดบิล'}
                        </button>
                      </div>
                    </div>
                  );
                })}
                </div>
              </section>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 2: TRACK */}
      {activeTab === 'track' && (
        <div className="space-y-4">
          <div className="saas-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="saas-tabs flex w-full flex-wrap gap-2 sm:w-auto">
              {(
                [
                  ['todo', `ต้องทำต่อ (${trackCounts.todo})`],
                  ['pick', `นัดรับวันนี้ (${pickDueCount})`],
                  ['insp', `รอผลตรวจ (${trackCounts.insp})`],
                  ['pay', `รอรับเงิน (${trackCounts.pay})`],
                  ['dlt', `รองานขนส่ง (${trackCounts.dlt})`],
                  ['deliver', `รอส่งมอบ (${trackCounts.deliver})`],
                  ['done', `เสร็จแล้ว (${trackCounts.done})`],
                ] as const
              ).map(([key, label]) => {
                const n = key === 'pick' ? pickDueCount : trackCounts[key];
                const on = !effectiveSearch && trackFilter === key;
                // มีงาน = ตัวเข้ม · ไม่มีงาน = ตัวจาง (ปุ่มอยู่ที่เดิม กดได้เหมือนเดิม)
                const tone = on ? 'saas-tab-active' : n > 0 && key !== 'done' ? 'font-semibold text-slate-900' : 'font-normal text-slate-500';
                return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setTrackFilter(key);
                    setLocalSearch('');
                    setTrackLimit(20);
                  }}
                  className={`saas-tab min-h-[44px] justify-center whitespace-nowrap px-3 text-sm tabular-nums ${tone}`}
                >
                  {label}
                </button>
                );
              })}
            </div>
            <div className="flex w-full min-w-0 flex-1 items-center justify-end gap-2 sm:w-auto sm:min-w-[260px]">
              <div className="relative min-w-0 flex-1 max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => {
                    setLocalSearch(e.target.value);
                    setTrackLimit(20);
                  }}
                  placeholder="กรองเฉพาะรายการในหน้านี้ (ทะเบียน/ชื่อ)"
                  className="saas-input w-full pl-9"
                />
              </div>
              <RefreshNote busy={billsLoading} onRefresh={() => { clearQueryCache(); void loadBills(); }} />
            </div>
          </div>

          {trimmedGlobalSearch && (
            <div className="flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3.5 py-2 text-sm text-sky-900">
              <Search className="h-4 w-4 shrink-0 text-sky-600" />
              <span className="min-w-0 truncate">
                กำลังกรองจากช่องค้นหาด้านบน: &ldquo;{trimmedGlobalSearch}&rdquo;
              </span>
            </div>
          )}

          {billsLoading && bills.length === 0 ? (
            <div className="saas-card saas-empty">กำลังโหลดรายการติดตามงาน...</div>
          ) : filteredTrackRows.length === 0 ? (
            <div className="saas-card saas-empty">
              {effectiveSearch
                ? 'ไม่พบรถหรือบิลที่ค้นหา'
                : trackFilter === 'todo'
                  ? 'ไม่มีงานค้าง'
                  : trackFilter === 'pick'
                    ? 'ไม่มีลูกค้านัดรับเอกสารวันนี้'
                  : 'ไม่มีรถในขั้นนี้'}
            </div>
          ) : (
            <div className="space-y-3">
              {effectiveSearch && (
                <p className="text-sm text-slate-600">
                  พบ {filteredTrackRows.length} รายการ จากทุกงาน
                </p>
              )}
              <ul className="saas-card divide-y divide-slate-200 overflow-hidden">
                {filteredTrackRows.slice(0, trackLimit).map(({ bill, job, facts, step }) => {
                  const meta = DLT_STAGE_META[facts.dlt];
                  const held = isDltHeld(bill, facts.dlt);
                  const late = facts.needDlt ? getDltLateDays(bill, job, settings) : null;
                  return (
                    <TrackRow
                      key={bill.id}
                      bill={bill}
                      facts={facts}
                      step={step}
                      dltLabel={held ? 'พักไว้ รอตรวจผ่าน' : meta.label}
                      dltNextLabel={
                        !facts.needDlt || held || !meta.next
                          ? ''
                          : meta.nextLabel || ''
                      }
                      dltLateDays={late?.isLate ? late.days : 0}
                      isMgr={isMgr}
                      busy={busyId === `del-${bill.id}` || busyId === `dlt-${bill.id}`}
                      onInspect={() =>
                        setInspModal({
                          mode: 'bill',
                          bill,
                          result: '',
                          reason: bill.insp_reason || '',
                          retest: bill.insp_retest || '',
                          note: bill.insp_note || '',
                        })
                      }
                      onPay={() => setPayBillId(bill.id)}
                      onDltNext={() => meta.next && void updateDltJob(bill, meta.next)}
                      onDeliver={() => {
                        if (bill.delivered_at) {
                          void handleToggleDelivered(bill);
                        } else {
                          setDeliverConfirmBill(bill);
                        }
                      }}
                      onOpenBill={() => onOpenBill(bill.id)}
                      onNotifyPickup={handleOpenNotifyPickup}
                      voidPending={hasVoidRequest(bill)}
                    />
                  );
                })}
              </ul>

              {filteredTrackRows.length > trackLimit && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={() => setTrackLimit((n) => n + 20)}
                    className="saas-btn-secondary px-6"
                  >
                    แสดงเพิ่มเติม ({filteredTrackRows.length - trackLimit} รายการที่เหลือ)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: DLT JOBS */}
      {activeTab === 'dlt' && (
        <div className="space-y-4">
          <div className="saas-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="saas-tabs flex w-full flex-wrap gap-2 sm:w-auto">
              {(
                [
                  ['todo', `ยังไม่เสร็จ (${dltCounts.todo})`],
                  ['received', `รับเรื่อง (${dltCounts.received})`],
                  ['submitted', `ยื่นขนส่ง (${dltCounts.submitted})`],
                  ['plate', `ได้ป้าย-เล่มแล้ว (${dltCounts.plate})`],
                  ['done', `เสร็จสิ้น (${dltCounts.done})`],
                ] as const
              ).map(([key, label]) => {
                const on = !effectiveSearch && dltStage === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      setDltStage(key);
                      setDltLateOnly(false);
                      setLocalSearch('');
                    }}
                    className={`saas-tab min-h-[44px] justify-center whitespace-nowrap px-3 text-sm tabular-nums ${on ? 'saas-tab-active' : ''}`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="flex w-full min-w-0 flex-1 items-center justify-end gap-2 sm:w-auto sm:min-w-[260px]">
              <div className="relative min-w-0 max-w-md flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => setLocalSearch(e.target.value)}
                  aria-label="ค้นหางานขนส่ง"
                  placeholder="กรองเฉพาะรายการในหน้านี้ (ทะเบียน/ชื่อ)"
                  className="saas-input w-full pl-9"
                />
              </div>
              <RefreshNote busy={billsLoading} onRefresh={() => { clearQueryCache(); void loadBills(); }} />
            </div>
          </div>

          {trimmedGlobalSearch && (
            <div className="flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3.5 py-2 text-sm text-sky-900">
              <Search className="h-4 w-4 shrink-0 text-sky-600" />
              <span className="min-w-0 truncate">
                กำลังกรองจากช่องค้นหาด้านบน: &ldquo;{trimmedGlobalSearch}&rdquo;
              </span>
            </div>
          )}

          {(dltCounts.late > 0 || dltLateOnly) && !effectiveSearch && (
            <button
              type="button"
              aria-pressed={dltLateOnly}
              onClick={() => {
                setDltStage('todo');
                setDltLateOnly((v) => !v);
              }}
              className="flex min-h-[44px] w-full items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-left text-sm font-semibold text-rose-800 hover:bg-rose-100"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span className="flex-1">ช้ากว่ากำหนด {dltCounts.late} คัน</span>
              <span className="underline">{dltLateOnly ? 'ดูทั้งหมด' : 'ดูเฉพาะงานช้า'}</span>
            </button>
          )}

          <div className="saas-card overflow-hidden">
            {filteredDltRows.length === 0 ? (
              <p className="px-5 py-12 text-center text-sm text-slate-600">
                {effectiveSearch
                  ? 'ไม่พบงานขนส่งที่ค้นหา'
                  : dltStage === 'todo'
                    ? 'ไม่มีงานขนส่งค้าง'
                    : 'ไม่มีงานขนส่งในขั้นนี้'}
              </p>
            ) : (
              <>
                {selectableDltRows.length > 0 && (
                  <label className="flex min-h-[44px] cursor-pointer items-center gap-3 border-b border-slate-200 bg-slate-50 px-4 text-sm font-medium text-slate-700 sm:px-5">
                    <input
                      type="checkbox"
                      checked={allFilteredDltSelected}
                      onChange={toggleSelectAllDlt}
                      className="h-5 w-5"
                    />
                    เลือกทั้งหมด เพื่อพิมพ์ใบนำส่งหรือเปลี่ยนสถานะพร้อมกัน
                  </label>
                )}
                <ul className="divide-y divide-slate-200">
                  {filteredDltRows.map(({ bill, job, status, late }) => {
                    const meta = DLT_STAGE_META[status];
                    const voidPending = hasVoidRequest(bill);
                    const held = voidPending || isDltHeld(bill, status);
                    const { actualCost, cleanNote } = parseActualDltCost(job?.note);
                    return (
                      <DltRow
                        key={bill.id}
                        bill={bill}
                        job={job}
                        label={meta.label}
                        nextLabel={held ? '' : (meta.nextLabel ?? '')}
                        done={status === 'done'}
                        held={held}
                        lateDays={late.isLate ? late.days : 0}
                        variance={
                          actualCost !== null
                            ? round2(calcBilledDltAmount(bill, settings) - actualCost)
                            : null
                        }
                        note={cleanNote}
                        selected={!held && selectedDltIds.includes(bill.id)}
                        busy={busyId === `dlt-${bill.id}` || busyId === `del-${bill.id}`}
                        onToggle={() => toggleSelectOneDlt(bill.id)}
                        onNext={() => meta.next && void updateDltJob(bill, meta.next)}
                        onEdit={() =>
                          setDltModal({
                            bill,
                            status,
                            certNo: job?.cert_no || '',
                            receiptNo: job?.receipt_no || '',
                            actualCost: actualCost !== null ? String(actualCost) : '',
                            note: cleanNote,
                          })
                        }
                        onOpenBill={() => onOpenBill(bill.id)}
                        onNotifyPickup={handleOpenNotifyPickup}
                        onDeliver={setDeliverConfirmBill}
                        voidPending={voidPending}
                      />
                    );
                  })}
                </ul>
              </>
            )}
          </div>

          {selectedDltRows.length > 0 && (
            <div className="saas-card sticky bottom-16 z-20 flex flex-wrap items-center justify-between gap-3 border-sky-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur-sm lg:bottom-3">
              <div className="flex flex-wrap items-center gap-2.5 text-sm font-semibold text-slate-900">
                <span className="saas-badge saas-badge-sky">
                  เลือกแล้ว {selectedDltRows.length} คัน
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedDltIds([])}
                  className="inline-flex min-h-[44px] items-center px-1 text-xs font-medium text-slate-500 underline hover:text-slate-900"
                >
                  ล้างการเลือก
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRunnerSheetOpen(true)}
                  className="saas-btn-primary min-h-[44px] whitespace-nowrap px-3.5 text-xs"
                >
                  <Printer className="h-3.5 w-3.5" />
                  พิมพ์ใบนำส่งขนส่ง ({selectedDltRows.length} คัน)
                </button>
                <button
                  type="button"
                  disabled={batchUpdatingDlt}
                  onClick={() => void handleBatchDltStatus(selectedDltRows, 'submitted')}
                  className="saas-btn-secondary min-h-[44px] whitespace-nowrap px-3 text-xs font-semibold"
                >
                  ยื่นขนส่งแล้ว ({selectedDltRows.length})
                </button>
                <button
                  type="button"
                  disabled={batchUpdatingDlt}
                  onClick={() => void handleBatchDltStatus(selectedDltRows, 'plate')}
                  className="saas-btn-secondary min-h-[44px] whitespace-nowrap px-3 text-xs font-semibold"
                >
                  ได้ป้าย-เล่มแล้ว ({selectedDltRows.length})
                </button>
                <button
                  type="button"
                  disabled={batchUpdatingDlt}
                  onClick={() => void handleBatchDltStatus(selectedDltRows, 'done')}
                  className="saas-btn-success min-h-[44px] whitespace-nowrap px-3 text-xs"
                >
                  งานขนส่งเสร็จแล้ว ({selectedDltRows.length})
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modal: Add Vehicle to Queue */}
      <Modal
        open={addQueueOpen}
        onClose={() => !savingQueue && setAddQueueOpen(false)}
        title="เพิ่มรถเข้าคิวตรวจสภาพ"
        size="md"
        footer={
          <>
            <button
              type="button"
              disabled={savingQueue}
              onClick={() => setAddQueueOpen(false)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="add-queue-form"
              disabled={savingQueue}
              className="saas-btn-primary"
            >
              {savingQueue ? 'กำลังบันทึก...' : 'บันทึกเข้าคิว'}
            </button>
          </>
        }
      >
        <form id="add-queue-form" onSubmit={handleAddQueue} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="relative">
              <label className="saas-label">ทะเบียนรถ *</label>
              <input
                type="text"
                required
                autoFocus
                autoComplete="off"
                value={qPlate}
                onFocus={() => setQPlateOpen(true)}
                onBlur={() => window.setTimeout(() => setQPlateOpen(false), 180)}
                onChange={(e) => {
                  setQPlate(e.target.value);
                  setQPlateOpen(true);
                }}
                placeholder=""
                className="saas-input"
              />
              {qPlateOpen && qPlate.trim().length >= 2 && (qPlateSearching || qPlateResults.length > 0) && (
                <div className="absolute left-0 z-30 mt-1 w-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[var(--shadow-popover)]">
                  {qPlateSearching ? (
                    <div className="px-3.5 py-2.5 text-xs text-slate-400">กำลังค้นหาทะเบียน...</div>
                  ) : (
                    <div className="max-h-60 divide-y divide-slate-100 overflow-y-auto">
                      {qPlateResults.map((v) => {
                        const c = v.customers ?? null;
                        const sublabel = [
                          carTypeLabel(v.car_type),
                          c ? `${c.prefix || ''}${c.first_name || ''}${c.last_name ? ` ${c.last_name}` : ''}`.trim() : null,
                          c?.tel || null,
                        ]
                          .filter(Boolean)
                          .join(' · ');
                        return (
                          <button
                            key={v.id}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              applyQueueVehiclePick(v);
                            }}
                            className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3.5 py-2 text-left transition-colors hover:bg-sky-50/70"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-sm font-semibold text-slate-900">
                                {`${v.plate} ${v.province || ''}`.trim()}
                              </div>
                              {sublabel && (
                                <div className="truncate text-xs text-slate-500">{sublabel}</div>
                              )}
                            </div>
                            <span className="saas-badge saas-badge-sky shrink-0">เลือก</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div>
              <label className="saas-label">จังหวัด</label>
              <ProvinceInput value={qProv} onChange={setQProv} placeholder="" />
            </div>
          </div>

          <div>
            <label className="saas-label">ประเภทรถ</label>
            <select
              value={qCarType}
              onChange={(e) => setQCarType(e.target.value)}
              className="saas-select"
            >
              {CAR_TYPES.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="saas-label">ชื่อลูกค้า</label>
              <input
                type="text"
                value={qCustName}
                onChange={(e) => setQCustName(e.target.value)}
                placeholder=""
                className="saas-input"
              />
            </div>
            <div>
              <label className="saas-label">เบอร์โทร</label>
              <input
                type="tel"
                value={qTel}
                onChange={(e) => setQTel(e.target.value)}
                placeholder=""
                className="saas-input"
              />
            </div>
          </div>

          <div>
            <label className="saas-label">หมายเหตุ</label>
            <input
              type="text"
              value={qNote}
              onChange={(e) => setQNote(e.target.value)}
              placeholder=""
              className="saas-input"
            />
          </div>
        </form>
      </Modal>

      {/* Modal: Record Inspection Result */}
      <PaymentModal
        open={Boolean(payBill)}
        onClose={() => setPayBillId(null)}
        bill={payBill}
        branch={branch}
        staffName={user.name}
        onSuccess={async () => {
          onDataChanged();
          await loadBills();
        }}
      />

      <Modal
        open={Boolean(inspModal)}
        onClose={() => !savingInsp && setInspModal(null)}
        title="บันทึกผลตรวจสภาพ"
        subtitle={
          inspModal?.queueItem
            ? `ทะเบียน ${inspModal.queueItem.plate}`
            : inspModal?.bill
              ? `บิล ${inspModal.bill.bill_no || `#${inspModal.bill.id}`} · ${inspModal.bill.snapshot?.plate || ''}`
              : undefined
        }
        size="sm"
        footer={
          <>
            <button
              type="button"
              disabled={savingInsp}
              onClick={() => setInspModal(null)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="insp-result-form"
              disabled={savingInsp || !inspModal?.result}
              className="saas-btn-primary"
            >
              {savingInsp ? 'กำลังบันทึก...' : 'บันทึกผลตรวจ'}
            </button>
          </>
        }
      >
        {inspModal && (
          <form id="insp-result-form" onSubmit={handleSaveInspModal} className="space-y-3.5">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setInspModal({ ...inspModal, result: 'pass' })}
                className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${
                  inspModal.result === 'pass'
                    ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                ผ่านการตรวจ
              </button>
              <button
                type="button"
                onClick={() => setInspModal({ ...inspModal, result: 'fail' })}
                className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${
                  inspModal.result === 'fail'
                    ? 'border-rose-500 bg-rose-50 text-rose-700'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                ไม่ผ่านการตรวจ
              </button>
            </div>

            {inspModal.result === 'fail' && (
              <>
                <div>
                  <label className="saas-label">สาเหตุที่ไม่ผ่าน</label>
                  <input
                    type="text"
                    value={inspModal.reason}
                    onChange={(e) =>
                      setInspModal({ ...inspModal, reason: e.target.value })
                    }
                    placeholder=""
                    className="saas-input"
                  />
                </div>
                <div>
                  <label className="saas-label">วันนัดตรวจซ้ำ</label>
                  <ThaiDateInput
                    value={inspModal.retest}
                    onChange={(iso) => setInspModal({ ...inspModal, retest: iso })}
                    clearable
                    className="w-full justify-between"
                  />
                </div>
              </>
            )}

            <div>
              <label className="saas-label">หมายเหตุเพิ่มเติม</label>
              <textarea
                rows={2}
                value={inspModal.note}
                onChange={(e) => setInspModal({ ...inspModal, note: e.target.value })}
                className="saas-textarea"
              />
            </div>
          </form>
        )}
      </Modal>

      {/* Modal: DLT Job Details */}
      <Modal
        open={Boolean(dltModal)}
        onClose={() => !savingDlt && setDltModal(null)}
        title="รายละเอียดงานขนส่ง"
        subtitle={
          dltModal
            ? `บิล ${dltModal.bill.bill_no || `#${dltModal.bill.id}`} · ${dltModal.bill.snapshot?.plate || ''}`
            : undefined
        }
        size="sm"
        footer={
          <>
            <button
              type="button"
              disabled={savingDlt}
              onClick={() => setDltModal(null)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="dlt-detail-form"
              disabled={savingDlt}
              className="saas-btn-primary"
            >
              {savingDlt ? 'กำลังบันทึก...' : 'บันทึกข้อมูล'}
            </button>
          </>
        }
      >
        {dltModal && (
          <form id="dlt-detail-form" onSubmit={handleSaveDltModal} className="space-y-3.5">
            <div>
              <label className="saas-label">สถานะงานขนส่ง</label>
              <select
                value={dltModal.status}
                onChange={(e) =>
                  setDltModal({ ...dltModal, status: e.target.value as DltStatus })
                }
                className="saas-select"
              >
                <option value="received">รับเรื่อง</option>
                <option value="submitted">ยื่นขนส่ง</option>
                <option value="plate">ได้ป้าย-เล่มแล้ว</option>
                <option value="done">เสร็จสิ้น</option>
              </select>
            </div>
            <div>
              <label className="saas-label">เลขใบรับรอง / หนังสือรับรอง</label>
              <input
                type="text"
                value={dltModal.certNo}
                onChange={(e) => setDltModal({ ...dltModal, certNo: e.target.value })}
                className="saas-input"
              />
            </div>
            <div>
              <label className="saas-label">เลขใบเสร็จขนส่ง</label>
              <input
                type="text"
                value={dltModal.receiptNo}
                onChange={(e) => setDltModal({ ...dltModal, receiptNo: e.target.value })}
                className="saas-input"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="saas-label mb-0">ยอดจ่ายจริงที่ขนส่ง (บาท)</label>
                <span className="text-[13px] text-slate-500 tabular-nums">
                  ยอดในบิล {money(calcBilledDltAmount(dltModal.bill, settings))} ฿
                </span>
              </div>
              <input
                type="number"
                step="0.01"
                min="0"
                value={dltModal.actualCost}
                onChange={(e) => setDltModal({ ...dltModal, actualCost: e.target.value })}
                placeholder=""
                className="saas-input tabular-nums"
              />
              {dltModal.actualCost.trim() !== '' &&
                !Number.isNaN(Number(dltModal.actualCost)) && (() => {
                  const diff = round2(
                    calcBilledDltAmount(dltModal.bill, settings) - Number(dltModal.actualCost),
                  );
                  return (
                    <div className="mt-1.5">
                      <span
                        className={`saas-badge ${
                          Math.abs(diff) < 0.005
                            ? 'saas-badge-slate'
                            : diff > 0
                              ? 'saas-badge-emerald'
                              : 'saas-badge-rose'
                        }`}
                      >
                        {Math.abs(diff) < 0.005
                          ? 'พอดี 0 ฿'
                          : diff > 0
                            ? `เก็บเกิน +${money(diff).replace(/\.00$/, '')} ฿`
                            : `เก็บขาด -${money(Math.abs(diff)).replace(/\.00$/, '')} ฿`}
                      </span>
                    </div>
                  );
                })()}
            </div>
            <div>
              <label className="saas-label">หมายเหตุ</label>
              <textarea
                rows={2}
                value={dltModal.note}
                onChange={(e) => setDltModal({ ...dltModal, note: e.target.value })}
                className="saas-textarea"
              />
            </div>
          </form>
        )}
      </Modal>

      {/* Modal: Confirm Delivery */}
      <ConfirmModal
        open={Boolean(deliverConfirmBill)}
        onClose={() => setDeliverConfirmBill(null)}
        onConfirm={async () => {
          if (!deliverConfirmBill) return;
          await handleToggleDelivered(deliverConfirmBill);
          setDeliverConfirmBill(null);
        }}
        title="ยืนยันการส่งมอบเอกสาร"
        message={
          deliverConfirmBill && (
            <div className="space-y-2.5">
              <p>ยืนยันบันทึกส่งมอบเอกสารให้ลูกค้าแล้ว?</p>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-slate-800">
                <div className="font-semibold text-slate-900">
                  {deliverConfirmBill.snapshot?.plate || 'ไม่ระบุทะเบียน'}
                  {deliverConfirmBill.snapshot?.prov ? ` ${deliverConfirmBill.snapshot.prov}` : ''}
                </div>
                <div className="text-xs text-slate-600">
                  เลขที่บิล {deliverConfirmBill.bill_no || `#${deliverConfirmBill.id}`}
                  {deliverConfirmBill.snapshot?.name ? ` · ${deliverConfirmBill.snapshot.name}` : ''}
                </div>
              </div>
            </div>
          )
        }
        confirmLabel="ยืนยันส่งมอบ"
        cancelLabel="ยกเลิก"
        loading={Boolean(deliverConfirmBill && busyId === `del-${deliverConfirmBill.id}`)}
      />

      {/* Modal: Notify Customer Ready for Pickup */}
      <Modal
        open={Boolean(notifyModal)}
        onClose={() => !sendingNotifySms && !sendingNotifyLine && setNotifyModal(null)}
        title="แจ้งลูกค้ามารับเอกสาร"
        subtitle={
          notifyModal
            ? `บิล ${notifyModal.bill.bill_no || `#${notifyModal.bill.id}`} · ${notifyModal.bill.snapshot?.plate || 'ไม่ระบุทะเบียน'}`
            : undefined
        }
        size="md"
        footer={
          notifyModal && (() => {
            const mobile = smsMobile(notifyModal.bill.snapshot?.tel);
            const notifyBusy = sendingNotifySms || sendingNotifyLine;
            return (
              <>
                <button
                  type="button"
                  disabled={notifyBusy}
                  onClick={() => setNotifyModal(null)}
                  className="saas-btn-secondary min-h-[44px]"
                >
                  ปิด
                </button>
                <button
                  type="button"
                  disabled={notifyBusy || !notifyModal.message.trim()}
                  onClick={() => void handleCopyNotifyMessage()}
                  className="saas-btn-secondary min-h-[44px]"
                >
                  <Copy className="h-4 w-4" />
                  คัดลอกข้อความ
                </button>
                {mobile && (
                  <button
                    type="button"
                    disabled={notifyBusy || !notifyModal.message.trim()}
                    onClick={() => void handleSendNotifySms()}
                    className="saas-btn-primary min-h-[44px]"
                  >
                    <Send className="h-4 w-4" />
                    {sendingNotifySms ? 'กำลังส่ง SMS...' : 'ส่ง SMS'}
                  </button>
                )}
                {notifyLineUserId && (
                  <button
                    type="button"
                    disabled={notifyBusy || !notifyModal.message.trim()}
                    onClick={() => void handleSendNotifyLine()}
                    className="saas-btn-success min-h-[44px]"
                  >
                    <MessageCircle className="h-4 w-4" />
                    {sendingNotifyLine ? 'กำลังส่ง LINE...' : 'ส่ง LINE ฟรี'}
                  </button>
                )}
              </>
            );
          })()
        }
      >
        {notifyModal && (() => {
          const tel = notifyModal.bill.snapshot?.tel?.trim() || '';
          const mobile = smsMobile(tel);
          const charCount = [...notifyModal.message].length;
          const parts = smsParts(notifyModal.message);
          return (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <div className="min-w-0">
                    <span className="text-slate-500">ลูกค้า: </span>
                    <span className="font-semibold text-slate-900 [overflow-wrap:anywhere]">
                      {notifyModal.bill.snapshot?.name || 'ลูกค้าทั่วไป'}
                    </span>
                  </div>
                  <div className="shrink-0 tabular-nums">
                    <span className="text-slate-500">เบอร์โทร: </span>
                    <span className="font-semibold text-slate-900">{tel || 'ไม่ระบุ'}</span>
                  </div>
                </div>
                {loadingNotifyLine ? (
                  <p className="mt-1.5 text-xs text-slate-500">
                    กำลังตรวจสอบสถานะ LINE OA...
                  </p>
                ) : notifyLineUserId ? (
                  <p className="mt-1.5 text-xs font-medium text-emerald-700">
                    ลูกค้าผูก LINE OA แล้ว สามารถส่งแจ้งเตือนได้ฟรี
                  </p>
                ) : (
                  <p className="mt-1.5 text-xs text-slate-500">
                    ลูกค้ายังไม่ได้ผูก LINE OA
                  </p>
                )}
                {!mobile && (
                  <p className="mt-1.5 text-xs text-amber-700">
                    เบอร์โทรนี้ไม่รองรับการส่ง SMS กรุณาคัดลอกข้อความเพื่อแจ้งผ่านช่องทางอื่น
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="notify-pickup-message" className="saas-label">
                  ข้อความแจ้งลูกค้า
                </label>
                <textarea
                  id="notify-pickup-message"
                  rows={4}
                  value={notifyModal.message}
                  onChange={(e) =>
                    setNotifyModal({ ...notifyModal, message: e.target.value })
                  }
                  placeholder=""
                  className="saas-textarea"
                />
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
                  <span>{charCount} ตัวอักษร</span>
                  <span>ประมาณ {parts} เครดิต SMS</span>
                </div>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Modal: DLT Runner Sheet Preview */}
      <Modal
        open={runnerSheetOpen}
        onClose={() => setRunnerSheetOpen(false)}
        title={`ใบนำส่งงานขนส่ง (${selectedDltRows.length} คัน)`}
        subtitle={`${branch?.name || 'ตรอ.สยามเซอร์วิส'} · ${formatDateFullBE(new Date())}`}
        size="xl"
        footer={
          <>
            <button
              type="button"
              onClick={() => setRunnerSheetOpen(false)}
              className="saas-btn-secondary"
            >
              ปิด
            </button>
            <button
              type="button"
              onClick={() => handlePrintRunnerSheet(selectedDltRows)}
              className="saas-btn-primary"
            >
              <Printer className="h-4 w-4" />
              พิมพ์ใบนำส่ง A4
            </button>
          </>
        }
      >
        <div className="saas-table-wrap">
          <table className="saas-table saas-table-stack text-xs md:min-w-[680px]">
            <thead>
              <tr>
                <th className="w-10 text-center">#</th>
                <th>ทะเบียน / จังหวัด</th>
                <th>ประเภทรถ</th>
                <th>ชื่อลูกค้า</th>
                <th>สถานะเล่ม / รายการ</th>
                <th className="text-center">เลขที่บิล</th>
                <th className="text-right">ยอดภาษี/บิล (฿)</th>
              </tr>
            </thead>
            <tbody>
              {selectedDltRows.map(({ bill }, idx) => (
                <tr key={bill.id}>
                  <td className="text-center tabular-nums">{idx + 1}</td>
                  <td>
                    <div className="font-bold text-slate-900">{bill.snapshot?.plate || '–'}</div>
                    <div className="text-slate-500">{bill.snapshot?.prov || ''}</div>
                  </td>
                  <td>{carTypeLabel(bill.snapshot?.ctype)}</td>
                  <td>
                    <div>{bill.snapshot?.name || 'ลูกค้าทั่วไป'}</div>
                    {bill.snapshot?.tel && (
                      <div className="text-slate-500">{bill.snapshot.tel}</div>
                    )}
                  </td>
                  <td>
                    <div className="font-medium text-slate-800">
                      {bill.snapshot?.doc || 'รับเล่มแล้ว'}
                    </div>
                    <div className="text-slate-500">
                      {(bill.items || []).map(([lbl]) => lbl).join(', ')}
                    </div>
                  </td>
                  <td className="text-center tabular-nums">{bill.bill_no || `#${bill.id}`}</td>
                  <td className="text-right font-semibold tabular-nums">
                    {money(calcBilledDltAmount(bill, settings))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>
    </div>
  );
}
