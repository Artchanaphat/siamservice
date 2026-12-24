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
  formatDateThai,
  formatDateTimeThai,
  formatTimeHM,
  money,
  pendingTransferTotal,
  toIsoDate,
} from '../lib/format.ts';
import { Modal } from '../components/Modal.tsx';
import { ThaiDateInput } from '../components/ThaiDateInput.tsx';

export type OperationsTab = 'queue' | 'track' | 'dlt';

export interface OperationsPageProps {
  user: AuthUser;
  branch: Branch | null;
  branches: Branch[];
  settings: AppSettings;
  activeTab: OperationsTab;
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

function getQueueLink(bill: Bill): InspQueueItem | null {
  if (!bill.insp_queue) return null;
  return Array.isArray(bill.insp_queue) ? (bill.insp_queue[0] ?? null) : bill.insp_queue;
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

export function OperationsPage({
  user,
  branch,
  settings,
  activeTab,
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

  // DLT filters
  const [dltStage, setDltStage] = useState<'all' | DltStatus>('all');
  const [dltLateOnly, setDltLateOnly] = useState(false);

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
      await updateDltJob(dltModal.bill, dltModal.status, {
        cert_no: dltModal.certNo.trim(),
        receipt_no: dltModal.receiptNo.trim(),
        note: dltModal.note.trim(),
      });
      setDltModal(null);
    } finally {
      setSavingDlt(false);
    }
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

  const TABS: Array<{ key: OperationsTab; label: string; icon: typeof ClipboardCheck }> = [
    { key: 'queue', label: 'คิวตรวจสภาพ', icon: ClipboardCheck },
    { key: 'track', label: 'ติดตามงาน', icon: ClipboardList },
    { key: 'dlt', label: 'งานขนส่ง', icon: Truck },
  ];

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">ศูนย์ปฏิบัติการหน้าร้าน</h1>
          <p className="saas-page-subtitle">
            จัดการคิวตรวจสภาพ ติดตามสถานะงาน 5 ขั้นตอน และงานยื่นขนส่ง
          </p>
        </div>

        <div className="saas-tabs">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onTabChange(t.key)}
                className={`saas-tab px-3.5 py-2 text-sm ${active ? 'saas-tab-active' : ''}`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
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
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              { label: 'คิวทั้งหมด', val: queueStats.total, cls: 'text-slate-900' },
              { label: 'รอตรวจ', val: queueStats.wait, cls: 'text-amber-700' },
              { label: 'กำลังตรวจ', val: queueStats.check, cls: 'text-sky-700' },
              { label: 'ผ่าน', val: queueStats.pass, cls: 'text-emerald-700' },
              { label: 'ไม่ผ่าน', val: queueStats.fail, cls: 'text-rose-600' },
            ].map((s) => (
              <div key={s.label} className="saas-card px-4 py-3.5">
                <div className="saas-kpi-label">{s.label}</div>
                <div className={`saas-kpi-value mt-1 ${s.cls}`}>{s.val}</div>
              </div>
            ))}
          </div>

          {/* Queue List */}
          <div className="saas-card overflow-hidden">
            {queueLoading && queueItems.length === 0 ? (
              <div className="saas-empty">กำลังโหลดคิวตรวจสภาพ...</div>
            ) : filteredQueue.length === 0 ? (
              <div className="saas-empty">
                ยังไม่มีรถในคิวตรวจสภาพสำหรับวันที่ {formatDateThai(queueDate)}
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredQueue.map((item) => {
                  const meta = QUEUE_STATUS_META[item.status] || QUEUE_STATUS_META.wait;
                  const isBusy = busyId === `q-${item.id}` || busyId === `bill-${item.id}`;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-col gap-3 px-5 py-4 transition-colors hover:bg-slate-50/70 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold tracking-tight text-slate-900">{item.plate}</span>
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

                      <div className="flex flex-wrap items-center gap-2">
                        {item.status === 'wait' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleQueueStatus(item, 'check')}
                            className="saas-btn-secondary min-h-[34px] border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                          >
                            <Play className="h-3.5 w-3.5" />
                            เริ่มตรวจ
                          </button>
                        )}
                        {item.status !== 'pass' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleQueueStatus(item, 'pass')}
                            className="saas-btn-secondary min-h-[34px] border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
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
                            className="saas-btn-secondary min-h-[34px] border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            ไม่ผ่าน
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleOpenBillFromQueueClick(item)}
                          className="saas-btn-primary min-h-[34px] px-3.5 py-1.5 text-xs"
                        >
                          <Receipt className="h-3.5 w-3.5" />
                          {item.billed && item.bill_id ? 'ดูบิล' : 'เปิดบิล'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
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
                  className="saas-input h-9 w-full pl-9 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadBills()}
                className="saas-btn-secondary min-h-[36px] shrink-0 px-3 text-xs"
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
                          : `ค้าง ${money(debt).replace(/\.00$/, '')} ฿`,
                    tone: debt <= 0.004 ? 'done' : 'warn',
                  },
                  {
                    label: '4. งานขนส่ง',
                    sub: !needDlt ? 'ไม่ต้องยื่น' : DLT_STAGE_META[dltSt].label,
                    tone: !needDlt ? 'skip' : dltSt === 'done' ? 'done' : 'warn',
                  },
                  {
                    label: '5. ส่งมอบลูกค้า',
                    sub: delivered ? formatDateThai(bill.delivered_at) : 'รอส่งมอบ',
                    tone: delivered ? 'done' : 'idle',
                  },
                ];

                const toneClass = {
                  done: 'border-emerald-200/80 bg-emerald-50/80 text-emerald-800',
                  warn: 'border-amber-200/80 bg-amber-50/80 text-amber-800',
                  fail: 'border-rose-200/80 bg-rose-50/80 text-rose-700',
                  idle: 'border-slate-200/80 bg-slate-50 text-slate-600',
                  skip: 'border-slate-200/70 bg-slate-50/70 text-slate-600',
                };

                const dotClass = {
                  done: 'bg-emerald-500',
                  warn: 'bg-amber-500',
                  fail: 'bg-rose-500',
                  idle: 'bg-slate-300',
                  skip: 'bg-slate-200',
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
                            className="saas-btn-secondary min-h-[34px] px-3 py-1.5 text-xs"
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
                              ? 'saas-btn-secondary min-h-[34px] px-3 py-1.5 text-xs'
                              : 'saas-btn-success min-h-[34px] px-3 py-1.5 text-xs'
                          }
                        >
                          <PackageCheck className="h-3.5 w-3.5" />
                          {delivered ? 'ยกเลิกส่งมอบ' : 'ส่งมอบแล้ว'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenBill(bill.id)}
                          className="saas-btn-secondary min-h-[34px] border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          เปิดบิล
                        </button>
                      </div>
                    </div>

                    {/* 5-step pipeline */}
                    <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {steps.map((st) => (
                        <div
                          key={st.label}
                          className={`rounded-xl border px-3 py-2.5 transition-colors ${toneClass[st.tone]}`}
                        >
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass[st.tone]}`} />
                            <span className="truncate">{st.label}</span>
                          </div>
                          <div className="mt-1 truncate text-xs font-bold tabular-nums">{st.sub}</div>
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
              className="saas-btn-secondary min-h-[36px] px-3 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${billsLoading ? 'animate-spin' : ''}`} />
              รีเฟรช
            </button>
          </div>

          <div className="saas-table-wrap">
            <table className="saas-table min-w-[780px]">
              <thead>
                <tr>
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
                    <td colSpan={6} className="py-12 text-center text-sm text-slate-400">
                      ไม่พบงานขนส่งตามเงื่อนไขที่เลือก
                    </td>
                  </tr>
                ) : (
                  filteredDltRows.map(({ bill, job, status, late }) => {
                    const meta = DLT_STAGE_META[status];
                    const isBusy = busyId === `dlt-${bill.id}`;
                    return (
                      <tr key={bill.id}>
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
                            disabled={isBusy}
                            value={status}
                            onChange={(e) =>
                              void updateDltJob(bill, e.target.value as DltStatus)
                            }
                            aria-label={`เปลี่ยนสถานะงานขนส่ง ${bill.bill_no || bill.id}`}
                            className="saas-select h-8 w-auto min-w-[116px] py-0 text-xs font-semibold"
                          >
                            <option value="received">รับเรื่อง</option>
                            <option value="submitted">ยื่นขนส่ง</option>
                            <option value="plate">รอป้าย-เล่ม</option>
                            <option value="done">เสร็จสิ้น</option>
                          </select>
                          {job?.updated_at && (
                            <div className="mt-1 text-[11px] text-slate-400">
                              อัปเดต {formatDateTimeThai(job.updated_at)}
                            </div>
                          )}
                        </td>
                        <td className="align-top text-xs text-slate-600">
                          {job?.cert_no && <div>เลขใบรับรอง: {job.cert_no}</div>}
                          {job?.receipt_no && <div>เลขใบเสร็จขนส่ง: {job.receipt_no}</div>}
                          {job?.note && <div className="text-slate-500">{job.note}</div>}
                          {!job?.cert_no && !job?.receipt_no && !job?.note && (
                            <span className="text-slate-300">–</span>
                          )}
                        </td>
                        <td className="w-px whitespace-nowrap align-top text-right">
                          <div className="flex flex-nowrap items-center justify-end gap-1.5">
                            {meta.next && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void updateDltJob(bill, meta.next!)}
                                className="saas-btn-primary min-h-[32px] whitespace-nowrap px-2.5 py-1 text-xs"
                              >
                                {meta.nextLabel}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setDltModal({
                                  bill,
                                  status,
                                  certNo: job?.cert_no || '',
                                  receiptNo: job?.receipt_no || '',
                                  note: job?.note || '',
                                })
                              }
                              className="saas-btn-secondary min-h-[32px] whitespace-nowrap px-2.5 py-1 text-xs"
                            >
                              รายละเอียด
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenBill(bill.id)}
                              className="saas-btn-ghost min-h-[32px] whitespace-nowrap px-2.5 py-1 text-xs text-sky-700 hover:bg-sky-50"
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
    </div>
  );
}
