import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Clock,
  ExternalLink,
  PackageCheck,
  Play,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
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
import { api, friendlyErr } from '../lib/api.ts';
import {
  CAR_TYPES,
  DAY_MS,
  carTypeLabel,
  confirmedDebt,
  formatDateFullBE,
  formatDateThai,
  formatDateTimeThai,
  formatTimeHM,
  money,
  pendingTransferTotal,
  round2,
  toIsoDate,
} from '../lib/format.ts';
import { splitQueue } from '../lib/daily.ts';
import { failedInspectionDue, isInspectionFailed, latestQueue } from '../lib/pay.ts';
import { Modal } from '../components/Modal.tsx';
import { ThaiDateInput } from '../components/ThaiDateInput.tsx';

export type OperationsTab = 'queue' | 'track' | 'dlt';

export interface OperationsPageProps {
  user: AuthUser;
  branch: Branch | null;
  branches: Branch[];
  settings: AppSettings;
  activeTab: OperationsTab;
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
    nextLabel: 'ได้ป้าย/เล่มแล้ว',
    badge: 'saas-badge saas-badge-sky',
  },
  plate: {
    label: 'รอป้าย-เล่ม',
    next: 'done',
    nextLabel: 'เสร็จสิ้น',
    badge: 'saas-badge saas-badge-violet',
  },
  done: {
    label: 'เสร็จสิ้น',
    badge: 'saas-badge saas-badge-emerald',
  },
};

function bkkDayRange(isoDate: string): [string, string] {
  const start = new Date(`${isoDate}T00:00:00+07:00`);
  const end = new Date(start.getTime() + DAY_MS);
  return [start.toISOString(), end.toISOString()];
}

function getDltJob(bill: Bill): DltJob | null {
  if (!bill.dlt_jobs) return null;
  return Array.isArray(bill.dlt_jobs) ? (bill.dlt_jobs[0] ?? null) : bill.dlt_jobs;
}

const getQueueLink = latestQueue;

/** ตรวจไม่ผ่าน: งานขนส่งพักไว้จนตรวจซ้ำผ่าน (งานที่ยื่นจนได้ป้าย/เสร็จไปแล้วไม่นับ) */
function isDltHeld(bill: Bill, status: DltStatus): boolean {
  return status !== 'plate' && status !== 'done' && isInspectionFailed(bill);
}

function isDltBill(bill: Bill, settings: AppSettings): boolean {
  if (getDltJob(bill)) return true;
  const dltNames = new Set([
    ...(settings.dlt_items_tax || []),
    ...(settings.dlt_items_tr || []),
  ]);
  return (bill.items || []).some(([label]) => dltNames.has(label));
}

function hasInspectionItem(bill: Bill): boolean {
  return (
    (bill.items || []).some(([label]) => /ตรวจสภาพ/.test(label)) ||
    Boolean(bill.insp_result) ||
    Boolean(getQueueLink(bill))
  );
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
  const [trackFilter, setTrackFilter] = useState<
    'all' | 'need_insp' | 'need_dlt' | 'undelivered'
  >('all');
  const [trackLimit, setTrackLimit] = useState(20);

  // DLT filters & batch selection
  const [dltStage, setDltStage] = useState<'all' | DltStatus>('all');
  const [dltLateOnly, setDltLateOnly] = useState(false);
  const [selectedDltIds, setSelectedDltIds] = useState<number[]>([]);
  const [batchUpdatingDlt, setBatchUpdatingDlt] = useState(false);
  const [runnerSheetOpen, setRunnerSheetOpen] = useState(false);

  // Add to queue modal
  const [addQueueOpen, setAddQueueOpen] = useState(false);
  const [qPlate, setQPlate] = useState('');
  const [qProv, setQProv] = useState('');
  const [qCarType, setQCarType] = useState('sedan');
  const [qCustName, setQCustName] = useState('');
  const [qTel, setQTel] = useState('');
  const [qNote, setQNote] = useState('');
  const [savingQueue, setSavingQueue] = useState(false);

  // Inspection fail / result modal (shared for queue & track)
  const [inspModal, setInspModal] = useState<{
    mode: 'queue' | 'bill';
    queueItem?: InspQueueItem;
    bill?: Bill;
    result: 'pass' | 'fail';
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

  const [busyId, setBusyId] = useState<string | null>(null);

  const effectiveSearch = (searchQuery || localSearch).trim().toLowerCase();

  const loadQueue = useCallback(async () => {
    if (!branch) return;
    setQueueLoading(true);
    try {
      const [t0, t1] = bkkDayRange(queueDate);
      const res = await api
        .from<InspQueueItem>('insp_queue')
        .select('*')
        .eq('branch_id', branch.id)
        .gte('created_at', t0)
        .lt('created_at', t1)
        .order('created_at', { ascending: false })
        .limit(300);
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
      const fromIso = new Date(Date.now() - 180 * DAY_MS).toISOString();
      const res = await api
        .from<Bill>('bills')
        .select('*,payments(*),dlt_jobs(*),insp_queue(*)')
        .eq('branch_id', branch.id)
        .neq('status', 'void')
        .gte('bill_at', fromIso)
        .order('bill_at', { ascending: false })
        .limit(250);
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
      setQProv('');
      setQCarType('sedan');
      setQCustName('');
      setQTel('');
      setQNote('');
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
        onNotify('บันทึกผลตรวจสภาพในบิลเรียบร้อย', 'success');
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

  // Track counts & filtered bills
  const trackCounts = useMemo(() => {
    let needInsp = 0;
    let needDlt = 0;
    let undelivered = 0;
    for (const b of bills) {
      const q = getQueueLink(b);
      const inspState =
        q?.status === 'pass' || q?.status === 'fail' ? q.status : b.insp_result || '';
      if (hasInspectionItem(b) && inspState !== 'pass') needInsp++;
      const job = getDltJob(b);
      if (isDltBill(b, settings) && (job?.status || 'received') !== 'done') needDlt++;
      if (!b.delivered_at) undelivered++;
    }
    return { all: bills.length, needInsp, needDlt, undelivered };
  }, [bills, settings]);

  const filteredTrackBills = useMemo(() => {
    return bills.filter((b) => {
      const q = getQueueLink(b);
      const inspState =
        q?.status === 'pass' || q?.status === 'fail' ? q.status : b.insp_result || '';
      const job = getDltJob(b);
      if (trackFilter === 'need_insp' && !(hasInspectionItem(b) && inspState !== 'pass')) {
        return false;
      }
      if (trackFilter === 'need_dlt' && !(isDltBill(b, settings) && (job?.status || 'received') !== 'done')) {
        return false;
      }
      if (trackFilter === 'undelivered' && b.delivered_at) return false;
      if (effectiveSearch) {
        const hay = `${b.bill_no || ''} ${b.snapshot?.plate || ''} ${b.snapshot?.prov || ''} ${b.snapshot?.name || ''} ${b.snapshot?.tel || ''}`.toLowerCase();
        if (!hay.includes(effectiveSearch)) return false;
      }
      return true;
    });
  }, [bills, settings, trackFilter, effectiveSearch]);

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
      all: dltRows.length,
      received: dltRows.filter((r) => r.status === 'received').length,
      submitted: dltRows.filter((r) => r.status === 'submitted').length,
      plate: dltRows.filter((r) => r.status === 'plate').length,
      done: dltRows.filter((r) => r.status === 'done').length,
      late: dltRows.filter((r) => r.late.isLate).length,
    };
  }, [dltRows]);

  const filteredDltRows = useMemo(() => {
    return dltRows.filter((r) => {
      if (dltStage !== 'all' && r.status !== dltStage) return false;
      if (dltLateOnly && !r.late.isLate) return false;
      if (effectiveSearch) {
        const hay = `${r.bill.bill_no || ''} ${r.bill.snapshot?.plate || ''} ${r.bill.snapshot?.name || ''} ${r.job?.cert_no || ''} ${r.job?.receipt_no || ''}`.toLowerCase();
        if (!hay.includes(effectiveSearch)) return false;
      }
      return true;
    });
  }, [dltRows, dltStage, dltLateOnly, effectiveSearch]);

  // รถตรวจไม่ผ่านเลือกทำเป็นชุดหรือพิมพ์ใบนำส่งไม่ได้
  const selectableDltRows = useMemo(
    () => filteredDltRows.filter((r) => !isDltHeld(r.bill, r.status)),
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
    { key: 'track', label: 'ติดตามงาน', icon: ClipboardList },
    { key: 'dlt', label: 'งานขนส่ง', icon: Truck },
  ];
  const visibleTabs = TABS.filter((t) => t.key !== 'queue' || queueEnabled);

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">งานหน้าร้านและขนส่ง</h1>
          <p className="saas-page-subtitle">
            {queueEnabled
              ? 'คิวตรวจสภาพ ติดตามงาน และงานยื่นขนส่ง'
              : 'ติดตามงาน ลงผลตรวจสภาพ และงานยื่นขนส่ง'}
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
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => setLocalSearch(e.target.value)}
                  placeholder="กรองทะเบียน / ชื่อ..."
                  className="saas-input w-48 pl-9 sm:w-56"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadQueue()}
                className="saas-btn-secondary"
              >
                <RefreshCw className={`h-4 w-4 ${queueLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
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
              { label: 'กำลังตรวจ', val: queueStats.check, cls: 'text-[#0369A1]' },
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

          {/* Queue List */}
          <div className="saas-card overflow-hidden">
            {queueLoading && queueItems.length === 0 ? (
              <div className="saas-empty">กำลังโหลดคิวตรวจสภาพ...</div>
            ) : filteredQueue.length === 0 ? (
              <div className="saas-empty">
                ยังไม่มีรถในคิวตรวจสภาพสำหรับวันที่ {formatDateThai(queueDate)}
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
                            className="saas-btn-secondary whitespace-nowrap px-3"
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
                            className="saas-btn-success whitespace-nowrap px-4"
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
                            className="saas-btn-secondary whitespace-nowrap border-rose-300 px-3 text-rose-700 hover:border-rose-400 hover:bg-rose-50 hover:text-rose-800"
                          >
                            <XCircle className="h-4 w-4" />
                            ไม่ผ่าน
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleOpenBillFromQueueClick(item)}
                          className="saas-btn-secondary whitespace-nowrap px-3"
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

      {/* TAB 2: TRACK (5-Step Pipeline) */}
      {activeTab === 'track' && (
        <div className="space-y-4">
          <div className="saas-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="saas-tabs flex-wrap">
              {(
                [
                  ['all', `ทั้งหมด (${trackCounts.all})`],
                  ['need_insp', `รอตรวจสภาพ (${trackCounts.needInsp})`],
                  ['need_dlt', `รอส่งขนส่ง (${trackCounts.needDlt})`],
                  ['undelivered', `รอส่งมอบลูกค้า (${trackCounts.undelivered})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setTrackFilter(key);
                    setTrackLimit(20);
                  }}
                  className={`saas-tab tabular-nums ${trackFilter === key ? 'saas-tab-active' : ''}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-1 items-center justify-end gap-2 sm:min-w-[260px]">
              <div className="relative flex-1 max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => {
                    setLocalSearch(e.target.value);
                    setTrackLimit(20);
                  }}
                  placeholder="ค้นหาเลขบิล / ทะเบียน / ชื่อลูกค้า..."
                  className="saas-input w-full pl-9"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadBills()}
                className="saas-btn-secondary min-h-[40px] shrink-0 px-3 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${billsLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
            </div>
          </div>

          {billsLoading && bills.length === 0 ? (
            <div className="saas-card saas-empty">กำลังโหลดรายการติดตามงาน...</div>
          ) : filteredTrackBills.length === 0 ? (
            <div className="saas-card saas-empty">ไม่พบรายการงานตามเงื่อนไขที่เลือก</div>
          ) : (
            <div className="space-y-3">
              {filteredTrackBills.slice(0, trackLimit).map((bill) => {
                const needInsp = hasInspectionItem(bill);
                const qLink = getQueueLink(bill);
                const inspState =
                  qLink?.status === 'pass' || qLink?.status === 'fail'
                    ? qLink.status
                    : bill.insp_result || '';
                const debt = confirmedDebt(bill);
                const pendTr = pendingTransferTotal(bill);
                const needDlt = isDltBill(bill, settings);
                const job = getDltJob(bill);
                const dltSt: DltStatus = job?.status || 'received';
                const delivered = Boolean(bill.delivered_at);
                const inspFailed = isInspectionFailed(bill);
                const failDue = failedInspectionDue(bill);
                const dltHeld = needDlt && isDltHeld(bill, dltSt);

                const steps: Array<{
                  label: string;
                  sub: string;
                  tone: 'done' | 'warn' | 'fail' | 'idle' | 'skip';
                }> = [
                  {
                    label: '1. รับเรื่อง',
                    sub: formatDateThai(bill.bill_at),
                    tone: 'done',
                  },
                  {
                    label: '2. ตรวจสภาพ',
                    sub: !needInsp
                      ? 'ไม่ต้องตรวจ'
                      : inspState === 'pass'
                        ? 'ผ่าน'
                        : inspState === 'fail'
                          ? 'ไม่ผ่าน'
                          : 'รอผลตรวจ',
                    tone: !needInsp
                      ? 'skip'
                      : inspState === 'pass'
                        ? 'done'
                        : inspState === 'fail'
                          ? 'fail'
                          : 'warn',
                  },
                  {
                    label: '3. ชำระเงิน',
                    sub:
                      debt <= 0.004
                        ? 'ครบแล้ว'
                        : pendTr > 0
                          ? `โอนรอตรวจ ${money(pendTr).replace(/\.00$/, '')}`
                          : inspFailed
                            ? failDue.now > 0.004
                              ? `ค่าตรวจ ${money(failDue.now).replace(/\.00$/, '')} · ที่เหลือพักไว้`
                              : 'พักไว้ รอตรวจผ่าน'
                          : `ค้าง ${money(debt).replace(/\.00$/, '')} ฿`,
                    tone: debt <= 0.004 ? 'done' : 'warn',
                  },
                  {
                    label: '4. งานขนส่ง',
                    sub: !needDlt
                      ? 'ไม่ต้องยื่น'
                      : dltHeld
                        ? 'พักไว้ รอตรวจผ่าน'
                        : DLT_STAGE_META[dltSt].label,
                    tone: !needDlt ? 'skip' : dltSt === 'done' ? 'done' : 'warn',
                  },
                  {
                    label: '5. ส่งมอบลูกค้า',
                    sub: delivered ? formatDateThai(bill.delivered_at) : 'รอส่งมอบ',
                    tone: delivered ? 'done' : 'idle',
                  },
                ];

                const toneClass = {
                  done: 'border-slate-200 bg-white text-slate-900',
                  warn: 'border-slate-200 bg-white text-slate-900',
                  fail: 'border-rose-200 bg-rose-50/30 text-rose-800',
                  idle: 'border-slate-200 bg-slate-50/70 text-slate-600',
                  skip: 'border-slate-200/80 bg-slate-50/50 text-slate-500',
                };

                const dotClass = {
                  done: 'bg-emerald-500',
                  warn: 'bg-amber-500',
                  fail: 'bg-rose-600',
                  idle: 'bg-slate-300',
                  skip: 'bg-slate-200',
                };

                const subToneClass = {
                  done: 'text-emerald-700',
                  warn: 'text-amber-700',
                  fail: 'text-rose-700',
                  idle: 'text-slate-600',
                  skip: 'text-slate-500',
                };

                return (
                  <div key={bill.id} className="saas-card p-5">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold tracking-tight text-slate-900">
                            {bill.snapshot?.plate || 'ไม่ระบุทะเบียน'}
                          </span>
                          {bill.snapshot?.prov && (
                            <span className="text-xs text-slate-500">{bill.snapshot.prov}</span>
                          )}
                          <span className="saas-badge saas-badge-slate">
                            {bill.bill_no || `#${bill.id}`}
                          </span>
                          <span className="text-xs font-medium text-slate-600">
                            {bill.snapshot?.name || 'ลูกค้าทั่วไป'}
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-slate-500 tabular-nums">
                          ยอดสุทธิ <span className="font-semibold text-slate-700">{money(bill.total - bill.refund_total)} ฿</span> ·{' '}
                          {bill.items.map(([lbl]) => lbl).join(', ')}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {needInsp && (
                          <button
                            type="button"
                            onClick={() =>
                              setInspModal({
                                mode: 'bill',
                                bill,
                                result: inspState === 'fail' ? 'pass' : 'fail',
                                reason: bill.insp_reason || '',
                                retest: bill.insp_retest || '',
                                note: bill.insp_note || '',
                              })
                            }
                            className="saas-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
                          >
                            <ClipboardCheck className="h-3.5 w-3.5 text-sky-600" />
                            ผลตรวจ
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId === `del-${bill.id}`}
                          onClick={() => void handleToggleDelivered(bill)}
                          className={
                            delivered
                              ? 'saas-btn-secondary min-h-[40px] px-3 py-1.5 text-xs'
                              : 'saas-btn-success min-h-[40px] px-3 py-1.5 text-xs'
                          }
                        >
                          <PackageCheck className="h-3.5 w-3.5" />
                          {delivered ? 'ยกเลิกส่งมอบ' : 'ส่งมอบแล้ว'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenBill(bill.id)}
                          className="saas-btn-secondary min-h-[40px] border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          ดูบิล
                        </button>
                      </div>
                    </div>

                    {/* 5-step pipeline */}
                    <div className="saas-divider my-3.5" />
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {steps.map((st) => (
                        <div
                          key={st.label}
                          className={`rounded-lg border px-3 py-2 transition-colors ${toneClass[st.tone]}`}
                        >
                          <div className="flex items-center gap-1.5 text-[13px] font-medium text-slate-500">
                            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass[st.tone]}`} />
                            <span className="truncate">{st.label}</span>
                          </div>
                          <div className={`mt-1 truncate text-xs font-semibold tabular-nums ${subToneClass[st.tone]}`}>
                            {st.sub}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}

              {filteredTrackBills.length > trackLimit && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={() => setTrackLimit((n) => n + 20)}
                    className="saas-btn-secondary px-6 text-xs font-semibold"
                  >
                    แสดงเพิ่มเติม ({filteredTrackBills.length - trackLimit} รายการที่เหลือ)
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
            <div className="flex flex-wrap items-center gap-2">
              <div className="saas-tabs flex-wrap">
                {(
                  [
                    ['all', `ทั้งหมด (${dltCounts.all})`],
                    ['received', `รับเรื่อง (${dltCounts.received})`],
                    ['submitted', `ยื่นขนส่ง (${dltCounts.submitted})`],
                    ['plate', `รอป้าย-เล่ม (${dltCounts.plate})`],
                    ['done', `เสร็จสิ้น (${dltCounts.done})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDltStage(key)}
                    className={`saas-tab tabular-nums ${dltStage === key ? 'saas-tab-active' : ''}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setDltLateOnly((v) => !v)}
                className={`inline-flex h-8 items-center gap-1 rounded-xl px-3 text-xs font-semibold tabular-nums transition-colors ${
                  dltLateOnly
                    ? 'bg-rose-600 text-white shadow-xs'
                    : dltCounts.late > 0
                      ? 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200 hover:bg-rose-100'
                      : 'bg-slate-100 text-slate-500'
                }`}
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                ล่าช้า ({dltCounts.late})
              </button>
            </div>

            <button
              type="button"
              onClick={() => void loadBills()}
              className="saas-btn-secondary min-h-[40px] px-3 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${billsLoading ? 'animate-spin' : ''}`} />
              รีเฟรช
            </button>
          </div>

          {selectedDltRows.length > 0 && (
            <div className="saas-card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-900">
                <span className="saas-badge saas-badge-sky">
                  เลือกแล้ว {selectedDltRows.length} คัน
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedDltIds([])}
                  className="text-xs font-medium text-slate-500 underline hover:text-slate-900"
                >
                  ล้างการเลือก
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRunnerSheetOpen(true)}
                  className="saas-btn-primary min-h-[40px] whitespace-nowrap px-3.5 text-xs"
                >
                  <Printer className="h-3.5 w-3.5" />
                  พิมพ์ใบนำส่งขนส่ง ({selectedDltRows.length} คัน)
                </button>
                <button
                  type="button"
                  disabled={batchUpdatingDlt}
                  onClick={() => void handleBatchDltStatus(selectedDltRows, 'submitted')}
                  className="saas-btn-secondary min-h-[40px] whitespace-nowrap px-3 text-xs font-semibold"
                >
                  ยื่นขนส่งแล้ว ({selectedDltRows.length})
                </button>
                <button
                  type="button"
                  disabled={batchUpdatingDlt}
                  onClick={() => void handleBatchDltStatus(selectedDltRows, 'done')}
                  className="saas-btn-success min-h-[40px] whitespace-nowrap px-3 text-xs"
                >
                  เสร็จสิ้น ({selectedDltRows.length})
                </button>
              </div>
            </div>
          )}

          <div className="saas-table-wrap">
            <table className="saas-table saas-table-stack md:min-w-[820px]">
              <thead>
                <tr>
                  <th className="w-10 text-center">
                    <input
                      type="checkbox"
                      checked={allFilteredDltSelected}
                      onChange={toggleSelectAllDlt}
                      aria-label="เลือกงานขนส่งทั้งหมด"
                      className="h-4 w-4 rounded border-slate-300 text-sky-600"
                    />
                  </th>
                  <th>บิล / วันที่</th>
                  <th>ทะเบียน / ลูกค้า</th>
                  <th>รายการขนส่ง</th>
                  <th>สถานะ</th>
                  <th>หมายเหตุ / เลขที่เอกสาร</th>
                  <th className="text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody>
                {filteredDltRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                      ไม่พบงานขนส่งตามเงื่อนไขที่เลือก
                    </td>
                  </tr>
                ) : (
                  filteredDltRows.map(({ bill, job, status, late }) => {
                    const meta = DLT_STAGE_META[status];
                    const isBusy = busyId === `dlt-${bill.id}`;
                    const held = isDltHeld(bill, status);
                    const isSelected = !held && selectedDltIds.includes(bill.id);
                    const { actualCost, cleanNote } = parseActualDltCost(job?.note);
                    const billedDlt = calcBilledDltAmount(bill, settings);
                    const variance =
                      actualCost !== null ? round2(billedDlt - actualCost) : null;

                    return (
                      <tr key={bill.id} className={isSelected ? 'bg-sky-50/40' : ''}>
                        <td className="w-10 text-center align-top">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={held}
                            onChange={() => toggleSelectOneDlt(bill.id)}
                            aria-label={`เลือกบิล ${bill.bill_no || bill.id}`}
                            className="mt-1 h-4 w-4 rounded border-slate-300 text-sky-600"
                          />
                        </td>
                        <td className="align-top">
                          <div className="font-semibold text-slate-900 tabular-nums">
                            {bill.bill_no || `#${bill.id}`}
                          </div>
                          <div className="text-xs text-slate-500">
                            {formatDateThai(bill.bill_at)}
                          </div>
                          {late.isLate && (
                            <span className="saas-badge saas-badge-rose mt-1.5 whitespace-nowrap">
                              <Clock className="h-3 w-3 shrink-0" />
                              ล่าช้า {late.days} วัน
                            </span>
                          )}
                        </td>
                        <td className="align-top">
                          <div className="font-bold text-slate-900">
                            {bill.snapshot?.plate || '–'}
                          </div>
                          <div className="text-xs text-slate-500">
                            {bill.snapshot?.name || 'ลูกค้าทั่วไป'}
                            {bill.snapshot?.tel ? ` · ${bill.snapshot.tel}` : ''}
                          </div>
                        </td>
                        <td className="align-top text-xs text-slate-600">
                          {bill.items.map(([lbl]) => lbl).join(', ')}
                        </td>
                        <td className="align-top">
                          <select
                            disabled={isBusy || held}
                            value={status}
                            onChange={(e) =>
                              void updateDltJob(bill, e.target.value as DltStatus)
                            }
                            aria-label={`เปลี่ยนสถานะงานขนส่ง ${bill.bill_no || bill.id}`}
                            className="saas-select w-auto min-w-[116px] font-semibold"
                          >
                            <option value="received">รับเรื่อง</option>
                            <option value="submitted">ยื่นขนส่ง</option>
                            <option value="plate">รอป้าย-เล่ม</option>
                            <option value="done">เสร็จสิ้น</option>
                          </select>
                          {held && (
                            <span className="saas-badge saas-badge-rose mt-1.5 whitespace-nowrap">
                              ตรวจไม่ผ่าน พักไว้
                            </span>
                          )}
                          {job?.updated_at && (
                            <div className="mt-1 text-[13px] text-slate-400">
                              อัปเดต {formatDateTimeThai(job.updated_at)}
                            </div>
                          )}
                        </td>
                        <td className="align-top text-xs text-slate-600">
                          {job?.cert_no && <div>เลขใบรับรอง: {job.cert_no}</div>}
                          {job?.receipt_no && <div>เลขใบเสร็จขนส่ง: {job.receipt_no}</div>}
                          {variance !== null && (
                            <div className="mt-1">
                              <span
                                className={`saas-badge whitespace-nowrap ${
                                  Math.abs(variance) < 0.005
                                    ? 'saas-badge-slate'
                                    : variance > 0
                                      ? 'saas-badge-emerald'
                                      : 'saas-badge-rose'
                                }`}
                              >
                                {Math.abs(variance) < 0.005
                                  ? 'พอดี 0 ฿'
                                  : variance > 0
                                    ? `เก็บเกิน +${money(variance).replace(/\.00$/, '')} ฿`
                                    : `เก็บขาด -${money(Math.abs(variance)).replace(/\.00$/, '')} ฿`}
                              </span>
                            </div>
                          )}
                          {cleanNote && <div className="mt-0.5 text-slate-500">{cleanNote}</div>}
                          {!job?.cert_no && !job?.receipt_no && !cleanNote && variance === null && (
                            <span className="text-slate-300">–</span>
                          )}
                        </td>
                        <td className="w-px whitespace-nowrap align-top text-right">
                          <div className="flex flex-nowrap items-center justify-end gap-1.5">
                            {meta.next && !held && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void updateDltJob(bill, meta.next!)}
                                className="saas-btn-primary min-h-[40px] whitespace-nowrap px-2.5 py-1 text-xs"
                              >
                                {meta.nextLabel}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const parsed = parseActualDltCost(job?.note);
                                setDltModal({
                                  bill,
                                  status,
                                  certNo: job?.cert_no || '',
                                  receiptNo: job?.receipt_no || '',
                                  actualCost:
                                    parsed.actualCost !== null ? String(parsed.actualCost) : '',
                                  note: parsed.cleanNote,
                                });
                              }}
                              className="saas-btn-secondary min-h-[40px] whitespace-nowrap px-2.5 py-1 text-xs"
                            >
                              รายละเอียด
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenBill(bill.id)}
                              className="saas-btn-ghost min-h-[40px] whitespace-nowrap px-2.5 py-1 text-xs text-sky-700 hover:bg-sky-50"
                            >
                              บิล
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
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
            <div>
              <label className="saas-label">ทะเบียนรถ *</label>
              <input
                type="text"
                required
                autoFocus
                value={qPlate}
                onChange={(e) => setQPlate(e.target.value)}
                placeholder="เช่น กข 1234"
                className="saas-input"
              />
            </div>
            <div>
              <label className="saas-label">จังหวัด</label>
              <input
                type="text"
                value={qProv}
                onChange={(e) => setQProv(e.target.value)}
                placeholder="เช่น นราธิวาส"
                className="saas-input"
              />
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
                placeholder="ชื่อ-นามสกุล (ไม่บังคับ)"
                className="saas-input"
              />
            </div>
            <div>
              <label className="saas-label">เบอร์โทร</label>
              <input
                type="tel"
                value={qTel}
                onChange={(e) => setQTel(e.target.value)}
                placeholder="08x-xxx-xxxx"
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
              placeholder="รายละเอียดเพิ่มเติม..."
              className="saas-input"
            />
          </div>
        </form>
      </Modal>

      {/* Modal: Record Inspection Result */}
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
              disabled={savingInsp}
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
                    placeholder="เช่น ไฟหน้าไม่ติด, ควันดำเกินค่ามาตรฐาน"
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
                <option value="plate">รอป้าย-เล่ม</option>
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
                placeholder="กรอกยอดที่จ่ายจริง (ถ้ามี)"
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
