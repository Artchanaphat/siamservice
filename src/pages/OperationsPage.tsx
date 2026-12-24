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
  wait: { label: 'รอตรวจ', badge: 'bg-amber-100 text-amber-800' },
  check: { label: 'กำลังตรวจ', badge: 'bg-sky-100 text-sky-800' },
  pass: { label: 'ผ่าน', badge: 'bg-emerald-100 text-emerald-800' },
  fail: { label: 'ไม่ผ่าน', badge: 'bg-rose-100 text-rose-700' },
};

const DLT_STAGE_META: Record<
  DltStatus,
  { label: string; next?: DltStatus; nextLabel?: string; badge: string }
> = {
  received: {
    label: 'รับเรื่อง',
    next: 'submitted',
    nextLabel: 'ยื่นขนส่งแล้ว',
    badge: 'bg-slate-100 text-slate-700',
  },
  submitted: {
    label: 'ยื่นขนส่ง',
    next: 'plate',
    nextLabel: 'ได้ป้าย/เล่มแล้ว',
    badge: 'bg-sky-100 text-sky-800',
  },
  plate: {
    label: 'รอป้าย-เล่ม',
    next: 'done',
    nextLabel: 'เสร็จสิ้น',
    badge: 'bg-violet-100 text-violet-800',
  },
  done: {
    label: 'เสร็จสิ้น',
    badge: 'bg-emerald-100 text-emerald-800',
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
    'all' | 'undelivered' | 'debt' | 'fail' | 'delivered'
  >('undelivered');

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

  // Filtered track bills
  const filteredTrackBills = useMemo(() => {
    return bills.filter((b) => {
      const q = getQueueLink(b);
      const inspStatus = q?.status === 'pass' || q?.status === 'fail' ? q.status : b.insp_result || '';
      const debt = confirmedDebt(b);
      if (trackFilter === 'undelivered' && b.delivered_at) return false;
      if (trackFilter === 'delivered' && !b.delivered_at) return false;
      if (trackFilter === 'debt' && debt <= 0.004) return false;
      if (trackFilter === 'fail' && inspStatus !== 'fail') return false;
      if (effectiveSearch) {
        const hay = `${b.bill_no || ''} ${b.snapshot?.plate || ''} ${b.snapshot?.prov || ''} ${b.snapshot?.name || ''} ${b.snapshot?.tel || ''}`.toLowerCase();
        if (!hay.includes(effectiveSearch)) return false;
      }
      return true;
    });
  }, [bills, trackFilter, effectiveSearch]);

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
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">ศูนย์ปฏิบัติการหน้าร้าน</h1>
          <p className="text-sm text-slate-500">
            จัดการคิวตรวจสภาพ ติดตามสถานะงาน 5 ขั้นตอน และงานยื่นขนส่ง
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onTabChange(t.key)}
                className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors ${
                  active
                    ? 'bg-sky-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4" />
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
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                type="date"
                value={queueDate}
                onChange={(e) => setQueueDate(e.target.value)}
                className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-medium text-slate-800 focus:border-sky-500 focus:bg-white focus:outline-none"
              />
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => setLocalSearch(e.target.value)}
                  placeholder="กรองทะเบียน / ชื่อ..."
                  className="h-10 w-48 rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm focus:border-sky-500 focus:bg-white focus:outline-none sm:w-56"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadQueue()}
                className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className={`h-4 w-4 ${queueLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
            </div>

            <button
              type="button"
              onClick={() => setAddQueueOpen(true)}
              className="flex h-10 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-sky-700"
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
              <div
                key={s.label}
                className="rounded-xl border border-slate-200/80 bg-white px-4 py-3 shadow-xs"
              >
                <div className="text-xs font-medium text-slate-500">{s.label}</div>
                <div className={`mt-1 text-2xl font-bold tabular-nums ${s.cls}`}>{s.val}</div>
              </div>
            ))}
          </div>

          {/* Queue List */}
          <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs">
            {queueLoading && queueItems.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-slate-400">กำลังโหลดคิวตรวจสภาพ...</div>
            ) : filteredQueue.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-slate-400">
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
                      className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-slate-50/70 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold text-slate-900">{item.plate}</span>
                          {item.province && (
                            <span className="text-xs font-medium text-slate-500">{item.province}</span>
                          )}
                          <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${meta.badge}`}>
                            {meta.label}
                          </span>
                          {Boolean(item.billed) && (
                            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200">
                              เปิดบิลแล้ว
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                          <span>{carTypeLabel(item.car_type)}</span>
                          {item.cust_name && <span>ลูกค้า: {item.cust_name}</span>}
                          {item.tel && <span>โทร: {item.tel}</span>}
                          <span>เข้าคิว {formatTimeHM(item.created_at)} น.</span>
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
                            className="inline-flex h-9 items-center gap-1 rounded-xl border border-sky-200 bg-sky-50 px-3 text-xs font-semibold text-sky-700 hover:bg-sky-100 disabled:opacity-50"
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
                            className="inline-flex h-9 items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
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
                            className="inline-flex h-9 items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            ไม่ผ่าน
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleOpenBillFromQueueClick(item)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-semibold text-white shadow-xs hover:bg-sky-700 disabled:opacity-50"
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
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['undelivered', 'ยังไม่ส่งมอบ'],
                  ['all', 'ทั้งหมด'],
                  ['debt', 'ค้างชำระ'],
                  ['fail', 'ตรวจไม่ผ่าน'],
                  ['delivered', 'ส่งมอบแล้ว'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTrackFilter(key)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                    trackFilter === key
                      ? 'bg-sky-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => setLocalSearch(e.target.value)}
                  placeholder="ค้นหาเลขบิล / ทะเบียน..."
                  className="h-9 w-48 rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-xs focus:border-sky-500 focus:bg-white focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadBills()}
                className="flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${billsLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
            </div>
          </div>

          {billsLoading && bills.length === 0 ? (
            <div className="rounded-2xl border border-slate-200/80 bg-white px-6 py-12 text-center text-sm text-slate-400">
              กำลังโหลดรายการติดตามงาน...
            </div>
          ) : filteredTrackBills.length === 0 ? (
            <div className="rounded-2xl border border-slate-200/80 bg-white px-6 py-12 text-center text-sm text-slate-400">
              ไม่พบรายการงานตามเงื่อนไขที่เลือก
            </div>
          ) : (
            <div className="space-y-3">
              {filteredTrackBills.map((bill) => {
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
                  done: 'border-emerald-200 bg-emerald-50 text-emerald-800',
                  warn: 'border-amber-200 bg-amber-50 text-amber-800',
                  fail: 'border-rose-200 bg-rose-50 text-rose-700',
                  idle: 'border-slate-200 bg-slate-50 text-slate-600',
                  skip: 'border-slate-100 bg-slate-50/50 text-slate-400',
                };

                return (
                  <div
                    key={bill.id}
                    className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold text-slate-900">
                            {bill.snapshot?.plate || 'ไม่ระบุทะเบียน'}
                          </span>
                          {bill.snapshot?.prov && (
                            <span className="text-xs text-slate-500">{bill.snapshot.prov}</span>
                          )}
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600 tabular-nums">
                            {bill.bill_no || `#${bill.id}`}
                          </span>
                          <span className="text-xs text-slate-500">
                            {bill.snapshot?.name || 'ลูกค้าทั่วไป'}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-slate-400">
                          ยอดสุทธิ {money(bill.total - bill.refund_total)} ฿ ·{' '}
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
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <ClipboardCheck className="h-3.5 w-3.5 text-sky-600" />
                            ผลตรวจ
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId === `del-${bill.id}`}
                          onClick={() => void handleToggleDelivered(bill)}
                          className={`inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                            delivered
                              ? 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                              : 'bg-emerald-600 text-white hover:bg-emerald-700'
                          }`}
                        >
                          <PackageCheck className="h-3.5 w-3.5" />
                          {delivered ? 'ยกเลิกส่งมอบ' : 'ส่งมอบแล้ว'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenBill(bill.id)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          เปิดบิล
                        </button>
                      </div>
                    </div>

                    {/* 5-step pipeline */}
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {steps.map((st) => (
                        <div
                          key={st.label}
                          className={`rounded-xl border px-3 py-2 ${toneClass[st.tone]}`}
                        >
                          <div className="text-[11px] font-semibold opacity-80">{st.label}</div>
                          <div className="mt-0.5 truncate text-xs font-bold">{st.sub}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: DLT JOBS */}
      {activeTab === 'dlt' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex flex-wrap items-center gap-1.5">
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
                  className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                    dltStage === key
                      ? 'bg-sky-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setDltLateOnly((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                  dltLateOnly
                    ? 'bg-rose-600 text-white'
                    : dltCounts.late > 0
                      ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200 hover:bg-rose-100'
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
              className="flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${billsLoading ? 'animate-spin' : ''}`} />
              รีเฟรช
            </button>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-slate-200/80 bg-white shadow-xs">
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead className="border-b border-slate-100 bg-slate-50/80 text-xs font-semibold text-slate-500">
                <tr>
                  <th className="px-4 py-3">บิล / วันที่</th>
                  <th className="px-4 py-3">ทะเบียน / ลูกค้า</th>
                  <th className="px-4 py-3">รายการขนส่ง</th>
                  <th className="px-4 py-3">สถานะ</th>
                  <th className="px-4 py-3">หมายเหตุ / เลขที่เอกสาร</th>
                  <th className="px-4 py-3 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredDltRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-sm text-slate-400">
                      ไม่พบงานขนส่งตามเงื่อนไขที่เลือก
                    </td>
                  </tr>
                ) : (
                  filteredDltRows.map(({ bill, job, status, late }) => {
                    const meta = DLT_STAGE_META[status];
                    const isBusy = busyId === `dlt-${bill.id}`;
                    return (
                      <tr key={bill.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 align-top">
                          <div className="font-semibold text-slate-900 tabular-nums">
                            {bill.bill_no || `#${bill.id}`}
                          </div>
                          <div className="text-xs text-slate-500">
                            {formatDateThai(bill.bill_at)}
                          </div>
                          {late.isLate && (
                            <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                              <Clock className="h-3 w-3" />
                              ล่าช้า {late.days} วัน
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-bold text-slate-900">
                            {bill.snapshot?.plate || '–'}
                          </div>
                          <div className="text-xs text-slate-500">
                            {bill.snapshot?.name || 'ลูกค้าทั่วไป'}
                            {bill.snapshot?.tel ? ` · ${bill.snapshot.tel}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top text-xs text-slate-600">
                          {bill.items.map(([lbl]) => lbl).join(', ')}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <select
                            disabled={isBusy}
                            value={status}
                            onChange={(e) =>
                              void updateDltJob(bill, e.target.value as DltStatus)
                            }
                            aria-label={`เปลี่ยนสถานะงานขนส่ง ${bill.bill_no || bill.id}`}
                            className={`rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold focus:border-sky-500 focus:outline-none ${meta.badge}`}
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
                        <td className="px-4 py-3 align-top text-xs text-slate-600">
                          {job?.cert_no && <div>เลขใบรับรอง: {job.cert_no}</div>}
                          {job?.receipt_no && <div>เลขใบเสร็จขนส่ง: {job.receipt_no}</div>}
                          {job?.note && <div className="text-slate-500">{job.note}</div>}
                          {!job?.cert_no && !job?.receipt_no && !job?.note && (
                            <span className="text-slate-300">–</span>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top text-right">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {meta.next && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void updateDltJob(bill, meta.next!)}
                                className="rounded-lg bg-sky-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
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
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              รายละเอียด
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenBill(bill.id)}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-50"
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
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="add-queue-form"
              disabled={savingQueue}
              className="rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {savingQueue ? 'กำลังบันทึก...' : 'บันทึกเข้าคิว'}
            </button>
          </>
        }
      >
        <form id="add-queue-form" onSubmit={handleAddQueue} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ทะเบียนรถ *
              </label>
              <input
                type="text"
                required
                autoFocus
                value={qPlate}
                onChange={(e) => setQPlate(e.target.value)}
                placeholder="เช่น กข 1234"
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                จังหวัด
              </label>
              <input
                type="text"
                value={qProv}
                onChange={(e) => setQProv(e.target.value)}
                placeholder="เช่น นราธิวาส"
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              ประเภทรถ
            </label>
            <select
              value={qCarType}
              onChange={(e) => setQCarType(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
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
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ชื่อลูกค้า
              </label>
              <input
                type="text"
                value={qCustName}
                onChange={(e) => setQCustName(e.target.value)}
                placeholder="ชื่อ-นามสกุล (ไม่บังคับ)"
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                เบอร์โทร
              </label>
              <input
                type="tel"
                value={qTel}
                onChange={(e) => setQTel(e.target.value)}
                placeholder="08x-xxx-xxxx"
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              หมายเหตุ
            </label>
            <input
              type="text"
              value={qNote}
              onChange={(e) => setQNote(e.target.value)}
              placeholder="รายละเอียดเพิ่มเติม..."
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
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
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="insp-result-form"
              disabled={savingInsp}
              className="rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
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
                className={`rounded-xl border px-3 py-2.5 text-sm font-semibold ${
                  inspModal.result === 'pass'
                    ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                ผ่านการตรวจ
              </button>
              <button
                type="button"
                onClick={() => setInspModal({ ...inspModal, result: 'fail' })}
                className={`rounded-xl border px-3 py-2.5 text-sm font-semibold ${
                  inspModal.result === 'fail'
                    ? 'border-rose-500 bg-rose-50 text-rose-700'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                ไม่ผ่านการตรวจ
              </button>
            </div>

            {inspModal.result === 'fail' && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    สาเหตุที่ไม่ผ่าน
                  </label>
                  <input
                    type="text"
                    value={inspModal.reason}
                    onChange={(e) =>
                      setInspModal({ ...inspModal, reason: e.target.value })
                    }
                    placeholder="เช่น ไฟหน้าไม่ติด, ควันดำเกินค่ามาตรฐาน"
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    วันนัดตรวจซ้ำ
                  </label>
                  <input
                    type="date"
                    value={inspModal.retest}
                    onChange={(e) =>
                      setInspModal({ ...inspModal, retest: e.target.value })
                    }
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </>
            )}

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                หมายเหตุเพิ่มเติม
              </label>
              <textarea
                rows={2}
                value={inspModal.note}
                onChange={(e) => setInspModal({ ...inspModal, note: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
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
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="dlt-detail-form"
              disabled={savingDlt}
              className="rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {savingDlt ? 'กำลังบันทึก...' : 'บันทึกข้อมูล'}
            </button>
          </>
        }
      >
        {dltModal && (
          <form id="dlt-detail-form" onSubmit={handleSaveDltModal} className="space-y-3.5">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                สถานะงานขนส่ง
              </label>
              <select
                value={dltModal.status}
                onChange={(e) =>
                  setDltModal({ ...dltModal, status: e.target.value as DltStatus })
                }
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
              >
                <option value="received">รับเรื่อง</option>
                <option value="submitted">ยื่นขนส่ง</option>
                <option value="plate">รอป้าย-เล่ม</option>
                <option value="done">เสร็จสิ้น</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                เลขใบรับรอง / หนังสือรับรอง
              </label>
              <input
                type="text"
                value={dltModal.certNo}
                onChange={(e) => setDltModal({ ...dltModal, certNo: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                เลขใบเสร็จขนส่ง
              </label>
              <input
                type="text"
                value={dltModal.receiptNo}
                onChange={(e) => setDltModal({ ...dltModal, receiptNo: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                หมายเหตุ
              </label>
              <textarea
                rows={2}
                value={dltModal.note}
                onChange={(e) => setDltModal({ ...dltModal, note: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
