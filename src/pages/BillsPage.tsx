import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Banknote,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Paperclip,
  Pencil,
  Printer,
  RotateCcw,
  Search,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AppSettings,
  AuthUser,
  Bill,
  BillFile,
  BillRequest,
  Branch,
  Payment,
} from '../lib/types.ts';
import { api, clearQueryCache, friendlyErr } from '../lib/api.ts';
import { BILL_SELECT, activeStaff, billList } from '../lib/queries.ts';
import {
  billSplit,
  formatDateThai,
  formatDateTimeThai,
  formatTimeHM,
  isPaymentPending,
  money,
  pendingTransferTotal,
  receiptNumber,
  toIsoDate,
} from '../lib/format.ts';
import { ConfirmModal, Modal } from '../components/Modal.tsx';
import { EditBillModal } from '../components/EditBillModal.tsx';
import { PaymentModal } from '../components/PaymentModal.tsx';
import { RefreshNote } from '../components/RefreshNote.tsx';
import { ReceiptPrintModal } from '../components/ReceiptPrint.tsx';

export interface BillsPageProps {
  user: AuthUser;
  branch: Branch | null;
  branches: Branch[];
  settings: AppSettings;
  searchQuery: string;
  initialBillId?: number | null;
  /** มาจากปุ่มในหน้าหลัก: เปิดที่ตัวกรองนี้ */
  initialStatusFilter?: 'open' | 'pending_transfer' | null;
  onCopyToNewBill: (bill: Bill) => void;
  refreshKey: number;
  onDataChanged: () => void;
}

type StatusFilter = 'all' | 'open' | 'pending_transfer' | 'paid' | 'void';
type DateRangeFilter = 'today' | '7d' | '30d' | 'all';

function safeFileName(name: string): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
  const base = name
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 40) || 'file';
  return `${Date.now()}_${base}${ext.replace(/[^a-z0-9.]/g, '')}`;
}

export function BillsPage({
  user,
  branch,
  branches,
  settings,
  searchQuery,
  initialBillId,
  initialStatusFilter,
  onCopyToNewBill,
  refreshKey,
  onDataChanged,
}: BillsPageProps) {
  const [bills, setBills] = useState<Bill[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(initialStatusFilter || 'all');
  const [dateRange, setDateRange] = useState<DateRangeFilter>(
    initialStatusFilter === 'open' || initialStatusFilter === 'pending_transfer' ? 'all' : '30d',
  );
  const userPickedDateRangeRef = useRef(false);
  useEffect(() => {
    if (initialStatusFilter) {
      setStatusFilter(initialStatusFilter);
      if (initialStatusFilter === 'open' || initialStatusFilter === 'pending_transfer') {
        userPickedDateRangeRef.current = false;
        setDateRange('all');
      }
    }
  }, [initialStatusFilter]);
  // วาดทีละ 50 แถว: วาด 400 แถวพร้อมกันทำให้เครื่องช้าค้างไป 1-2 วินาที
  const [billLimit, setBillLimit] = useState(50);
  const [localSearch, setLocalSearch] = useState(searchQuery);
  useEffect(() => setBillLimit(50), [dateRange, statusFilter, localSearch]);

  // Active modals
  const [selectedBill, setSelectedBill] = useState<Bill | null>(null);
  const [verifyBill, setVerifyBill] = useState<Bill | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifyRejectPayId, setVerifyRejectPayId] = useState<number | null>(null);
  const [verifyRejectReason, setVerifyRejectReason] = useState('ไม่พบยอดเงินเข้าบัญชี');
  const [payBill, setPayBill] = useState<Bill | null>(null);
  const [printBill, setPrintBill] = useState<Bill | null>(null);
  const [editing, setEditing] = useState(false);

  // Detail modal states
  const [detailError, setDetailError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [rejectingPayId, setRejectingPayId] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState('ไม่พบยอดเงินเข้าบัญชี');

  // Bill files
  const [billFiles, setBillFiles] = useState<BillFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Void / Refund request form
  /** คำขอที่กำลังจะอนุมัติ ต้องยืนยันก่อนเพราะย้อนกลับไม่ได้ */
  const [approving, setApproving] = useState<BillRequest | null>(null);
  // เงินสดคืนลูกค้าออกจากลิ้นชักไหน (ค่าเริ่มต้นคือคนที่ขอ)
  const [drawer, setDrawer] = useState('');
  const [drawerNames, setDrawerNames] = useState<string[]>([]);
  useEffect(() => {
    if (!approving) return;
    setDrawer(approving.requested_by || user.name);
    void activeStaff().then((res) => {
      const set = new Set<string>([approving.requested_by || '', user.name].filter(Boolean));
      for (const st of res.data || [])
        if (st.perm !== 'acct' && (st.branch_id === approving.branch_id || st.role === 'owner') && st.full_name) set.add(st.full_name);
      setDrawerNames([...set]);
    });
  }, [approving, user.name]);
  const [reqFormKind, setReqFormKind] = useState<'void' | 'refund' | null>(null);
  const [reqAmount, setReqAmount] = useState('');
  const [reqMethod, setReqMethod] = useState('เงินสด');
  const [reqReason, setReqReason] = useState('');

  // Track if initialBillId has been opened
  const openedInitialRef = useRef<number | null>(null);

  useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  const branchById = useMemo(() => {
    const m = new Map<number, Branch>();
    for (const b of branches) m.set(b.id, b);
    return m;
  }, [branches]);

  const loadBills = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await billList(branch?.id);
      if (res.error) {
        setErrorMsg(friendlyErr(res.error));
        return;
      }
      const rows = res.data || [];
      setBills(rows);

      // If default 30d range has 0 bills while older bills exist, auto-switch to 'all' once
      if (!userPickedDateRangeRef.current && rows.length > 0) {
        const cutoff30 = Date.now() - 30 * 86_400_000;
        const hasRecent = rows.some((r) => {
          const ts = new Date(r.bill_at).getTime();
          return Number.isFinite(ts) && ts >= cutoff30;
        });
        if (!hasRecent) {
          setDateRange((curr) => (curr === '30d' ? 'all' : curr));
        }
      }

      setSelectedBill((curr) => (curr ? rows.find((r) => r.id === curr.id) ?? curr : null));
      setVerifyBill((curr) => (curr ? rows.find((r) => r.id === curr.id) ?? curr : null));
    } catch (err) {
      setErrorMsg(friendlyErr(err));
    } finally {
      setLoading(false);
    }
  }, [branch?.id]);

  useEffect(() => {
    void loadBills();
  }, [loadBills, refreshKey]);

  // Open initialBillId if requested via navigation
  useEffect(() => {
    if (!initialBillId || openedInitialRef.current === initialBillId) return;
    const found = bills.find((b) => b.id === initialBillId);
    if (found) {
      openedInitialRef.current = initialBillId;
      setSelectedBill(found);
      return;
    }
    if (!loading) {
      openedInitialRef.current = initialBillId;
      void api
        .from<Bill>('bills')
        .select(BILL_SELECT)
        .eq('id', initialBillId)
        .single()
        .then((res) => {
          if (res.data) setSelectedBill(res.data);
        });
    }
  }, [initialBillId, bills, loading]);

  // Load files for selected bill
  const loadBillFiles = useCallback(async (billId: number) => {
    setLoadingFiles(true);
    try {
      const res = await api
        .from<BillFile>('bill_files')
        .select('*')
        .eq('bill_id', billId)
        .order('created_at', { ascending: false });

      if (res.error || !res.data?.length) {
        setBillFiles([]);
        return;
      }

      const paths = res.data.map((f) => f.path);
      const signRes = await api.files.signMany('bill-files', paths);
      const urlMap = new Map<string, string>();
      for (const s of signRes.data || []) {
        if (s.signedUrl) urlMap.set(s.path, s.signedUrl);
      }
      setBillFiles(res.data.map((f) => ({ ...f, url: urlMap.get(f.path) || '' })));
    } catch {
      setBillFiles([]);
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    if (selectedBill?.id) {
      setDetailError(null);
      setRejectingPayId(null);
      setReqFormKind(null);
      void loadBillFiles(selectedBill.id);
    } else {
      setBillFiles([]);
    }
  }, [selectedBill?.id, loadBillFiles]);

  const reloadSelectedBill = useCallback(
    async (billId: number) => {
      const res = await api
        .from<Bill>('bills')
        .select(BILL_SELECT)
        .eq('id', billId)
        .single();
      if (res.data) {
        setSelectedBill((curr) => (curr?.id === billId ? res.data! : curr));
        setVerifyBill((curr) => (curr?.id === billId ? res.data! : curr));
        setBills((prev) => prev.map((b) => (b.id === billId ? res.data! : b)));
      }
      onDataChanged();
    },
    [onDataChanged],
  );

  // Base bills filtered by date range & search query (so status pill counts match displayed rows!)
  const dateAndSearchBills = useMemo(() => {
    const q = localSearch.trim().toLowerCase();
    const todayIso = toIsoDate(new Date());
    const cutoffMs =
      dateRange === '7d'
        ? Date.now() - 7 * 86_400_000
        : dateRange === '30d'
          ? Date.now() - 30 * 86_400_000
          : 0;

    return bills.filter((b) => {
      if (!q && dateRange !== 'all') {
        if (dateRange === 'today') {
          if (toIsoDate(b.bill_at) !== todayIso) return false;
        } else if (cutoffMs > 0) {
          const ts = new Date(b.bill_at).getTime();
          if (Number.isFinite(ts) && ts < cutoffMs) return false;
        }
      }

      if (q) {
        const snap = b.snapshot || {};
        const hay = [
          receiptNumber(b),
          snap.plate,
          snap.prov,
          snap.name,
          snap.tel,
          b.note,
          ...(b.items || []).map(([lbl]) => lbl),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [bills, dateRange, localSearch]);

  const counts = useMemo(() => {
    let open = 0;
    let pendingTr = 0;
    let paid = 0;
    let voided = 0;
    for (const b of dateAndSearchBills) {
      if (b.status === 'void') {
        voided++;
        continue;
      }
      if (b.status === 'open') open++;
      if (b.status === 'paid') paid++;
      if (pendingTransferTotal(b) > 0.004) pendingTr++;
    }
    return { all: dateAndSearchBills.length, open, pendingTr, paid, voided };
  }, [dateAndSearchBills]);

  const filteredBills = useMemo(() => {
    if (statusFilter === 'all') return dateAndSearchBills;
    return dateAndSearchBills.filter((b) => {
      if (statusFilter === 'open') return b.status === 'open';
      if (statusFilter === 'paid') return b.status === 'paid';
      if (statusFilter === 'void') return b.status === 'void';
      if (statusFilter === 'pending_transfer') {
        return b.status !== 'void' && pendingTransferTotal(b) > 0.004;
      }
      return true;
    });
  }, [dateAndSearchBills, statusFilter]);

  // Actions in detail modal
  const handleVerifyPayment = async (p: Payment) => {
    if (!selectedBill) return;
    setBusyAction(`verify-${p.id}`);
    setDetailError(null);
    try {
      const res = await api.bills.verifyPayment(p.id);
      if (res.error) {
        setDetailError(friendlyErr(res.error));
        return;
      }
      await reloadSelectedBill(selectedBill.id);
    } catch (err) {
      setDetailError(friendlyErr(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRejectPayment = async (p: Payment) => {
    if (!selectedBill) return;
    const reason = rejectReason.trim();
    if (!reason) {
      setDetailError('กรุณาระบุเหตุผลที่ปฏิเสธยอดโอน');
      return;
    }
    setBusyAction(`reject-${p.id}`);
    setDetailError(null);
    try {
      const res = await api.bills.rejectPayment(p.id, reason);
      if (res.error) {
        setDetailError(friendlyErr(res.error));
        return;
      }
      setRejectingPayId(null);
      await reloadSelectedBill(selectedBill.id);
    } catch (err) {
      setDetailError(friendlyErr(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickVerifyPayment = async (billId: number, p: Payment) => {
    setBusyAction(`verify-${p.id}`);
    setVerifyError(null);
    try {
      const res = await api.bills.verifyPayment(p.id);
      if (res.error) {
        setVerifyError(friendlyErr(res.error));
        return;
      }
      const hasMorePending = (verifyBill?.payments || []).some(
        (x) => x.id !== p.id && isPaymentPending(x),
      );
      await reloadSelectedBill(billId);
      if (!hasMorePending) {
        setVerifyBill(null);
      }
    } catch (err) {
      setVerifyError(friendlyErr(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickRejectPayment = async (billId: number, p: Payment) => {
    const reason = verifyRejectReason.trim();
    if (!reason) {
      setVerifyError('กรุณาระบุเหตุผลที่ปฏิเสธยอดโอน');
      return;
    }
    setBusyAction(`reject-${p.id}`);
    setVerifyError(null);
    try {
      const res = await api.bills.rejectPayment(p.id, reason);
      if (res.error) {
        setVerifyError(friendlyErr(res.error));
        return;
      }
      setVerifyRejectPayId(null);
      const hasMorePending = (verifyBill?.payments || []).some(
        (x) => x.id !== p.id && isPaymentPending(x),
      );
      await reloadSelectedBill(billId);
      if (!hasMorePending) {
        setVerifyBill(null);
      }
    } catch (err) {
      setVerifyError(friendlyErr(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleDelivered = async () => {
    if (!selectedBill) return;
    const undo = Boolean(selectedBill.delivered_at);
    setBusyAction('deliver');
    setDetailError(null);
    try {
      const res = await api.bills.markDelivered(selectedBill.id, undo);
      if (res.error) {
        setDetailError(friendlyErr(res.error));
        return;
      }
      await reloadSelectedBill(selectedBill.id);
    } catch (err) {
      setDetailError(friendlyErr(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleFileUpload = async (file: File) => {
    if (!selectedBill) return;
    setUploadingFile(true);
    setDetailError(null);
    try {
      const path = `${selectedBill.branch_id}/${selectedBill.id}/${safeFileName(file.name)}`;
      const upRes = await api.files.upload('bill-files', path, file, file.type);
      if (upRes.error) {
        setDetailError(friendlyErr(upRes.error, 'อัปโหลดไฟล์ไม่สำเร็จ'));
        return;
      }
      const kind: 'image' | 'pdf' = file.type === 'application/pdf' ? 'pdf' : 'image';
      const insRes = await api.from<BillFile>('bill_files').insert({
        bill_id: selectedBill.id,
        branch_id: selectedBill.branch_id,
        kind,
        path,
        file_name: file.name,
        size_bytes: file.size,
        by_name: user.name,
      });
      if (insRes.error) {
        setDetailError(friendlyErr(insRes.error, 'บันทึกข้อมูลไฟล์ไม่สำเร็จ'));
        return;
      }
      await loadBillFiles(selectedBill.id);
    } catch (err) {
      setDetailError(friendlyErr(err, 'อัปโหลดไฟล์ไม่สำเร็จ'));
    } finally {
      setUploadingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSubmitRequest = async () => {
    if (!selectedBill || !reqFormKind) return;
    const reason = reqReason.trim();
    if (!reason) {
      setDetailError('กรุณาระบุเหตุผลในการขอยกเลิก / คืนเงิน');
      return;
    }
    const amt = reqFormKind === 'refund' ? parseFloat(reqAmount.replace(/,/g, '')) || 0 : 0;
    if (reqFormKind === 'refund' && amt <= 0) {
      setDetailError('กรุณาระบุจำนวนเงินที่ต้องการคืน');
      return;
    }

    setBusyAction('req-submit');
    setDetailError(null);
    try {
      const res = await api.bills.requestAction({
        billId: selectedBill.id,
        kind: reqFormKind,
        amount: amt,
        method: reqMethod,
        reason,
      });
      if (res.error) {
        setDetailError(friendlyErr(res.error));
        return;
      }
      setReqFormKind(null);
      setReqReason('');
      setReqAmount('');
      await reloadSelectedBill(selectedBill.id);
      onDataChanged();
    } catch (err) {
      setDetailError(friendlyErr(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDecideRequest = async (req: BillRequest, approve: boolean) => {
    if (!selectedBill) return;
    setBusyAction(`decide-${req.id}`);
    setDetailError(null);
    try {
      const res = await api.bills.decideAction(req.id, approve, '', approve ? drawer : '');
      if (res.error) {
        setDetailError(friendlyErr(res.error));
        return;
      }
      await reloadSelectedBill(selectedBill.id);
      onDataChanged();
    } catch (err) {
      setDetailError(friendlyErr(err));
    } finally {
      setBusyAction(null);
    }
  };

  const isManager = user.role === 'owner' || user.role === 'head';
  const waitingRequests = bills.flatMap((bill) =>
    (bill.bill_requests || [])
      .filter((req) => req.status === 'pending')
      .map((req) => ({ bill, req })),
  );
  /** หัวหน้าอนุมัติคำขอของตัวเองไม่ได้ (เซิร์ฟเวอร์บังคับไว้เหมือนกัน) */
  const canDecide = (req: BillRequest) =>
    user.role === 'owner' || (user.role === 'head' && req.requested_uid !== user.uid);
  const selectedSplit = selectedBill ? billSplit(selectedBill) : null;
  const selectedBranch = selectedBill ? branchById.get(selectedBill.branch_id) ?? branch : branch;

  const handleExportCsv = () => {
    if (filteredBills.length === 0) return;
    const esc = (v: unknown) => {
      const s = String(v ?? '');
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = [
      'เลขที่บิล',
      'วันที่',
      'ทะเบียน',
      'จังหวัด',
      'ชื่อลูกค้า',
      'ยอดสุทธิ',
      'ชำระแล้ว',
      'ค้างชำระ',
      'สถานะ',
      'รายการ',
    ];
    const rows = filteredBills.map((b) => {
      const split = billSplit(b);
      const snap = b.snapshot || {};
      const statusText =
        b.status === 'void'
          ? 'ยกเลิก'
          : split.pendingTransfer > 0.004
            ? 'รอตรวจโอน'
            : split.debt > 0.004
              ? 'ค้างชำระ'
              : 'ชำระแล้ว';
      const itemsText = (b.items || [])
        .map(([lbl, amt]) => `${lbl} (${money(amt)})`)
        .join(' | ');
      return [
        receiptNumber(b),
        `${formatDateThai(b.bill_at)} ${formatTimeHM(b.bill_at)}`.trim(),
        snap.plate || '',
        snap.prov || '',
        `${snap.prefix || 'คุณ'}${snap.name || ''}`.trim(),
        split.netTotal.toFixed(2),
        split.paid.toFixed(2),
        split.debt.toFixed(2),
        statusText,
        itemsText,
      ]
        .map(esc)
        .join(',');
    });
    const csv = `\uFEFF${header.map(esc).join(',')}\r\n${rows.join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `siamservice-bills-${toIsoDate(new Date())}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">รายการบิลทั้งหมด</h1>
          <p className="saas-page-subtitle">
            รับเงิน ยืนยันเงินโอน และพิมพ์ใบเสร็จ
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredBills.length === 0}
            className="saas-btn-secondary"
          >
            <Download className="h-4 w-4 text-slate-500" />
            ส่งออก Excel
          </button>
          <RefreshNote busy={loading} onRefresh={() => { clearQueryCache(); void loadBills(); }} />
        </div>
      </div>

      {isManager && waitingRequests.length > 0 && (
        <section className="saas-card overflow-hidden" aria-label="คำขอรออนุมัติ">
          <h2 className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900 sm:px-5">
            คำขอรออนุมัติ {waitingRequests.length} รายการ
          </h2>
          <ul className="divide-y divide-slate-200">
            {waitingRequests.map(({ bill, req }) => (
              <li
                key={req.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm sm:px-5"
              >
                <div className="min-w-0 flex-1 basis-56">
                  <div className="font-bold text-slate-900 [overflow-wrap:anywhere]">
                    {req.kind === 'void' ? 'ขอยกเลิกบิล' : `ขอคืนเงิน ${money(req.amount)} บาท`} ·{' '}
                    {bill.snapshot?.plate || bill.bill_no}
                  </div>
                  <div className="text-slate-600 [overflow-wrap:anywhere]">
                    {bill.bill_no} · เหตุผล: {req.reason} · โดย {req.requested_by}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedBill(bill)}
                  className="saas-btn-secondary"
                >
                  ตรวจคำขอ
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Filter Toolbar */}
      <div className="saas-card space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="saas-tabs flex-wrap">
            {(
              [
                ['all', `ทั้งหมด (${counts.all})`],
                ['open', `ค้างชำระ (${counts.open})`],
                ['pending_transfer', `โอนรอตรวจ (${counts.pendingTr})`],
                ['paid', `ชำระแล้ว (${counts.paid})`],
                ['void', `ยกเลิก (${counts.voided})`],
              ] as Array<[StatusFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`saas-tab ${statusFilter === key ? 'saas-tab-active text-sky-700' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="saas-tabs">
            {(
              [
                ['today', 'วันนี้'],
                ['7d', '7 วัน'],
                ['30d', '30 วัน'],
                ['all', 'ทั้งหมด'],
              ] as Array<[DateRangeFilter, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  userPickedDateRangeRef.current = true;
                  setDateRange(k);
                }}
                className={`saas-tab ${dateRange === k ? 'saas-tab-active' : ''}`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            placeholder="ค้นหาทะเบียน, ชื่อ, เบอร์ หรือเลขบิล"
            className="saas-input pl-10 pr-9"
          />
          {localSearch && (
            <button
              type="button"
              onClick={() => setLocalSearch('')}
              aria-label="ล้างคำค้นหา"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Bill Table */}
      <div className="saas-table-wrap">
        {loading && bills.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">กำลังโหลดรายการบิล...</div>
        ) : filteredBills.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-sm text-slate-500">
              {bills.length > 0 && dateRange !== 'all' && !localSearch.trim()
                ? `ไม่พบบิลในช่วงเวลาที่เลือก (มีบิลทั้งหมด ${bills.length} รายการในระบบ)`
                : 'ไม่พบบิลที่ตรงกับเงื่อนไขการค้นหา'}
            </p>
            {bills.length > 0 && (dateRange !== 'all' || statusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  userPickedDateRangeRef.current = true;
                  setDateRange('all');
                  setStatusFilter('all');
                }}
                className="saas-btn-primary mt-3 text-xs"
              >
                ดูบิลทั้งหมด ({bills.length})
              </button>
            )}
          </div>
        ) : (
          <table className="saas-table saas-table-compact md:min-w-[760px]">
            <thead>
              <tr>
                <th>เลขบิล / วันที่</th>
                <th>ทะเบียน / ลูกค้า</th>
                <th>รายการ</th>
                <th className="text-right">ยอดสุทธิ</th>
                <th className="text-center">สถานะ</th>
                <th className="text-right">จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {filteredBills.slice(0, billLimit).map((b) => {
                const split = billSplit(b);
                const snap = b.snapshot || {};
                const itemsSummary = (b.items || [])
                  .map(([lbl]) => lbl)
                  .slice(0, 2)
                  .join(', ');
                const moreCount = Math.max(0, (b.items || []).length - 2);
                return (
                  <tr
                    key={b.id}
                    onClick={() => setSelectedBill(b)}
                    className="cursor-pointer"
                  >
                    <td data-cell="ref" className="align-top max-md:flex max-md:flex-wrap max-md:items-baseline max-md:gap-x-2">
                      <div className="font-semibold text-slate-900 max-md:text-xs max-md:font-normal max-md:text-slate-600">{receiptNumber(b)}</div>
                      <div className="whitespace-nowrap text-xs text-slate-500 tabular-nums">
                        {formatDateThai(b.bill_at)} {formatTimeHM(b.bill_at)}
                      </div>
                    </td>
                    <td data-cell="main" className="align-top">
                      <div className="font-semibold text-slate-900">
                        {snap.plate || '–'} {snap.prov || ''}
                      </div>
                      <div className="text-xs text-slate-500">
                        {(snap.prefix || 'คุณ') + (snap.name || '-')}
                        {snap.tel ? ` · ${snap.tel}` : ''}
                      </div>
                    </td>
                    <td className="max-w-[170px] align-top text-xs text-slate-600 max-md:hidden">
                      <div className="truncate">
                        {itemsSummary || '–'}
                        {moreCount > 0 ? ` +${moreCount}` : ''}
                      </div>
                      {b.delivered_at && (
                        <span className="mt-1 inline-flex items-center gap-1 text-[13px] font-semibold text-emerald-700">
                          <FileCheck2 className="h-3 w-3" />
                          ส่งมอบแล้ว
                        </span>
                      )}
                    </td>
                    <td data-cell="amt" className="text-right align-top">
                      <div className="font-bold tabular-nums text-slate-900">
                        {money(split.netTotal)}
                      </div>
                      {b.status !== 'void' && split.debt > 0.004 && (
                        <div className="whitespace-nowrap text-xs font-medium tabular-nums text-rose-600">
                          ค้าง {money(split.debt)}
                        </div>
                      )}
                    </td>
                      <td data-cell="status" className="text-center align-top">
                        {b.status === 'void' ? (
                          <span className="saas-badge saas-badge-slate">ยกเลิก</span>
                        ) : split.pendingTransfer > 0.004 ? (
                          <span className="saas-badge saas-badge-amber">รอตรวจโอน</span>
                        ) : split.debt > 0.004 ? (
                          <span className="saas-badge saas-badge-rose">ค้างชำระ</span>
                        ) : (
                          <span className="saas-badge saas-badge-emerald">ชำระแล้ว</span>
                        )}
                      </td>
                    <td
                      data-cell="act"
                      className="text-right align-top"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex flex-wrap items-center justify-end gap-1">
                        {b.status !== 'void' && split.pendingTransfer > 0.004 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setVerifyBill(b);
                              setVerifyError(null);
                              setVerifyRejectPayId(null);
                              setVerifyRejectReason('ไม่พบยอดเงินเข้าบัญชี');
                            }}
                            title="ตรวจสอบและยืนยันเงินโอน"
                            className="saas-btn-secondary min-h-[44px] whitespace-nowrap border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                          >
                            <CheckCircle2 className="h-4 w-4 text-amber-600" />
                            ตรวจโอน
                          </button>
                        )}
                        {b.status !== 'void' && split.debt > 0.004 && (
                          <button
                            type="button"
                            onClick={() => setPayBill(b)}
                            title="รับชำระเพิ่ม"
                            className="saas-btn-primary min-h-[40px] whitespace-nowrap px-3 text-xs"
                          >
                            รับเงิน
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPrintBill(b)}
                          aria-label="พิมพ์ใบเสร็จ A4"
                          className="saas-btn-secondary max-md:hidden min-h-[40px] whitespace-nowrap px-3 text-xs"
                        >
                          <Printer className="h-4 w-4" />
                          พิมพ์
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedBill(b)}
                          aria-label="ดูรายละเอียดบิล"
                          className="saas-btn-secondary min-h-[40px] whitespace-nowrap px-3 text-xs"
                        >
                          <Eye className="h-4 w-4" />
                          ดู
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {filteredBills.length > billLimit && (
          <div className="flex justify-center border-t border-slate-100 p-3">
            <button type="button" onClick={() => setBillLimit((n) => n + 50)} className="saas-btn-secondary px-6">
              แสดงเพิ่มเติม ({filteredBills.length - billLimit} รายการที่เหลือ)
            </button>
          </div>
        )}
      </div>

      {selectedBill && editing && (
        <EditBillModal
          bill={selectedBill}
          onClose={() => setEditing(false)}
          onSaved={() => reloadSelectedBill(selectedBill.id)}
          pickDays={settings.pick_days}
        />
      )}

      {/* Bill Detail Modal */}
      <Modal
        open={Boolean(selectedBill) && !editing}
        onClose={() => setSelectedBill(null)}
        size="xl"
        title={
          selectedBill ? (
            <div className="flex flex-wrap items-center gap-2">
              <span>บิลเลขที่ {receiptNumber(selectedBill)}</span>
              {selectedBill.status === 'void' ? (
                <span className="saas-badge saas-badge-slate">ยกเลิกแล้ว</span>
              ) : selectedSplit && selectedSplit.debt > 0.004 ? (
                <span className="saas-badge saas-badge-rose">
                  ค้างชำระ {money(selectedSplit.debt)} ฿
                </span>
              ) : (
                <span className="saas-badge saas-badge-emerald">ชำระครบแล้ว</span>
              )}
              {selectedBill.delivered_at && (
                <span className="saas-badge saas-badge-sky">ส่งมอบเอกสารแล้ว</span>
              )}
            </div>
          ) : undefined
        }
        subtitle={
          selectedBill
            ? `เปิดบิลเมื่อ ${formatDateTimeThai(selectedBill.bill_at)}${
                selectedBranch ? ` · สาขา ${selectedBranch.name}` : ''
              }`
            : undefined
        }
      >
        {selectedBill && selectedSplit && (
          <div className="space-y-5">
            {detailError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{detailError}</span>
              </div>
            )}

            {/* Quick Action Bar */}
            <div className="flex flex-wrap gap-2">
              {selectedBill.status !== 'void' && selectedSplit.debt > 0.004 && (
                <button
                  type="button"
                  onClick={() => setPayBill(selectedBill)}
                  className="saas-btn-primary text-xs"
                >
                  <Banknote className="h-4 w-4" />
                  รับชำระเพิ่ม
                </button>
              )}

              <button
                type="button"
                onClick={() => setPrintBill(selectedBill)}
                className="saas-btn-secondary text-xs"
              >
                <Printer className="h-4 w-4 text-sky-600" />
                พิมพ์ใบเสร็จ A4
              </button>

              {isManager && selectedBill.status !== 'void' && (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="saas-btn-secondary text-xs"
                >
                  <Pencil className="h-4 w-4 text-amber-600" />
                  แก้ไขบิล
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const target = selectedBill;
                  setSelectedBill(null);
                  onCopyToNewBill(target);
                }}
                className="saas-btn-secondary text-xs"
              >
                <Copy className="h-4 w-4 text-violet-600" />
                เปิดบิลใหม่จากข้อมูลนี้
              </button>

              {selectedBill.status !== 'void' && (
                <button
                  type="button"
                  disabled={busyAction === 'deliver'}
                  onClick={handleToggleDelivered}
                  className={`saas-btn-secondary text-xs ${
                    selectedBill.delivered_at
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      : ''
                  }`}
                >
                  <FileCheck2 className="h-4 w-4" />
                  {selectedBill.delivered_at ? 'ยกเลิกสถานะส่งมอบ' : 'บันทึกส่งมอบเอกสารแล้ว'}
                </button>
              )}
            </div>

            {/* Customer & Vehicle Snapshot */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="saas-card-muted p-4 text-sm">
                <div className="text-xs font-semibold text-slate-400">ข้อมูลลูกค้า</div>
                <div className="mt-1 font-semibold text-slate-900">
                  {(selectedBill.snapshot?.prefix || 'คุณ') + (selectedBill.snapshot?.name || '–')}
                </div>
                {selectedBill.snapshot?.tel && (
                  <div className="text-xs text-slate-600">โทร {selectedBill.snapshot.tel}</div>
                )}
                {selectedBill.snapshot?.addr && (
                  <div className="mt-0.5 text-xs text-slate-500">{selectedBill.snapshot.addr}</div>
                )}
              </div>

              <div className="saas-card-muted p-4 text-sm">
                <div className="text-xs font-semibold text-slate-400">ข้อมูลรถ</div>
                <div className="mt-1 font-semibold text-slate-900">
                  {selectedBill.snapshot?.plate || '–'} {selectedBill.snapshot?.prov || ''}
                </div>
                <div className="text-xs text-slate-600">
                  {[selectedBill.snapshot?.type, selectedBill.snapshot?.model]
                    .filter(Boolean)
                    .join(' · ') || '–'}
                </div>
                {selectedBill.note && (
                  <div className="mt-1 text-xs text-amber-800">หมายเหตุ: {selectedBill.note}</div>
                )}
              </div>
            </div>

            {/* Line Items Table */}
            <div className="saas-table-wrap shadow-none">
              <table className="saas-table">
                <thead>
                  <tr>
                    <th>รายการ</th>
                    <th className="text-right">จำนวนเงิน (บาท)</th>
                  </tr>
                </thead>
                <tbody>
                  {(selectedBill.items || []).map(([lbl, amt], i) => (
                    <tr key={`${lbl}-${i}`}>
                      <td>{lbl}</td>
                      <td className="text-right font-medium tabular-nums text-slate-900">
                        {money(amt)}
                      </td>
                    </tr>
                  ))}
                  {selectedBill.discount > 0 && (
                    <tr>
                      <td className="text-rose-600">ส่วนลด</td>
                      <td className="text-right font-medium tabular-nums text-rose-600">
                        -{money(selectedBill.discount)}
                      </td>
                    </tr>
                  )}
                  {selectedBill.refund_total > 0 && (
                    <tr>
                      <td className="text-amber-700">คืนเงิน / ปรับลดยอด</td>
                      <td className="text-right font-medium tabular-nums text-amber-700">
                        -{money(selectedBill.refund_total)}
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot className="border-t border-slate-200 bg-slate-50/80 font-semibold">
                  <tr>
                    <td className="px-4 py-3 text-slate-700">รวมสุทธิ</td>
                    <td className="px-4 py-3 text-right text-base tabular-nums text-sky-700">
                      {money(selectedSplit.netTotal)} ฿
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Payment List with Verify / Reject */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  ประวัติการรับชำระ ({(selectedBill.payments || []).length})
                </h3>
                <span className="text-xs text-slate-500 tabular-nums">
                  ชำระแล้ว {money(selectedSplit.paid)} · ค้าง {money(selectedSplit.debt)} บาท
                </span>
              </div>

              {(selectedBill.payments || []).length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 py-5 text-center text-xs text-slate-400">
                  ยังไม่มีรายการรับชำระเงิน
                </div>
              ) : (
                <div className="space-y-2">
                  {(selectedBill.payments || []).map((p) => {
                    const pending = isPaymentPending(p);
                    const isRejected = Boolean(p.rejected);
                    const isRejecting = rejectingPayId === p.id;
                    const busy = busyAction === `verify-${p.id}` || busyAction === `reject-${p.id}`;
                    return (
                      <div
                        key={p.id}
                        className={`rounded-xl border p-3.5 text-sm ${
                          isRejected
                            ? 'border-slate-200 bg-slate-50/60 opacity-70'
                            : pending
                              ? 'border-amber-200 bg-amber-50/60'
                              : 'border-slate-200/80 bg-white'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold tabular-nums text-slate-900">
                                {p.kind === 'refund' ? '-' : ''}
                                {money(p.amount)} บาท
                              </span>
                              <span className="saas-badge saas-badge-slate">
                                {p.kind === 'refund' ? `คืนเงิน (${p.method})` : p.method}
                              </span>
                              {isRejected ? (
                                <span className="saas-badge saas-badge-rose">
                                  ปฏิเสธแล้ว ({p.reject_reason || '-'})
                                </span>
                              ) : pending ? (
                                <span className="saas-badge saas-badge-amber">รอตรวจเงินโอน</span>
                              ) : (
                                <span className="saas-badge saas-badge-emerald">ยืนยันแล้ว</span>
                              )}
                            </div>
                            <div className="mt-1 text-xs text-slate-500">
                              {formatDateTimeThai(p.paid_at)} · รับโดย {p.by_name || '-'}
                              {p.verified_by ? ` · ตรวจโดย ${p.verified_by}` : ''}
                            </div>
                          </div>

                          {pending && !isRejecting && (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleVerifyPayment(p)}
                                className="saas-btn-success min-h-[40px] px-3 text-xs"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                ยืนยันเงินเข้า
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setRejectingPayId(p.id);
                                  setRejectReason('ไม่พบยอดเงินเข้าบัญชี');
                                }}
                                className="saas-btn-secondary min-h-[40px] border-rose-200 px-3 text-xs text-rose-600 hover:bg-rose-50"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                ไม่พบยอด
                              </button>
                            </div>
                          )}
                        </div>

                        {isRejecting && (
                          <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-amber-200/70 pt-2.5">
                            <input
                              type="text"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="ระบุเหตุผลที่ปฏิเสธ"
                              className="saas-input flex-1"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setRejectingPayId(null)}
                              className="saas-btn-secondary min-h-[40px] px-3 text-xs"
                            >
                              ยกเลิก
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleRejectPayment(p)}
                              className="saas-btn-danger min-h-[40px] px-3 text-xs"
                            >
                              ยืนยันปฏิเสธ
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* File Attachments */}
            <div className="space-y-2.5 border-t border-slate-100 pt-4">
              <div className="flex items-center justify-between">
                <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <Paperclip className="h-4 w-4 text-slate-500" />
                  ไฟล์แนบ / รูปเล่ม / สลิป ({billFiles.length})
                </h3>
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleFileUpload(f);
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploadingFile}
                    onClick={() => fileInputRef.current?.click()}
                    className="saas-btn-secondary min-h-[40px] px-3 text-xs"
                  >
                    <Upload className="h-3.5 w-3.5 text-sky-600" />
                    {uploadingFile ? 'กำลังอัปโหลด...' : 'แนบไฟล์'}
                  </button>
                </div>
              </div>

              {loadingFiles ? (
                <div className="text-xs text-slate-400">กำลังโหลดไฟล์แนบ...</div>
              ) : billFiles.length === 0 ? (
                <div className="text-xs text-slate-400">ยังไม่มีไฟล์แนบในบิลนี้</div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {billFiles.map((f) => (
                    <a
                      key={f.id}
                      href={f.url || '#'}
                      target="_blank"
                      rel="noreferrer"
                      className="group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50 transition-colors hover:border-sky-300"
                    >
                      {f.kind === 'image' && f.url ? (
                        <img
                          src={f.url}
                          alt={f.file_name}
                          className="h-24 w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-24 items-center justify-center bg-slate-100 text-slate-400">
                          <FileText className="h-8 w-8" />
                        </div>
                      )}
                      <div className="truncate px-2.5 py-1.5 text-[13px] font-medium text-slate-700 group-hover:text-sky-700">
                        {f.file_name}
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </div>

            {(selectedBill.bill_edits || []).length > 0 && (
              <div className="space-y-2 border-t border-slate-100 pt-4">
                <h3 className="text-sm font-semibold text-slate-900">ประวัติการแก้ไข</h3>
                <ul className="space-y-1.5 text-xs text-slate-600">
                  {(selectedBill.bill_edits || []).map((ed) => (
                    <li key={ed.id}>
                      {formatDateTimeThai(ed.edited_at)} · {ed.what} · โดย {ed.by_name || '-'}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Void / Refund Request & Approval */}
            <div className="space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  คำขอยกเลิกบิล / คืนเงิน
                </h3>
                {selectedBill.status !== 'void' &&
                  !reqFormKind &&
                  !(selectedBill.bill_requests || []).some((r) => r.status === 'pending') && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setReqFormKind('refund');
                        setReqAmount('');
                        setReqReason('');
                      }}
                      className="saas-btn-secondary min-h-[40px] border-amber-200 bg-amber-50 px-3 text-xs text-amber-800 hover:bg-amber-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      ขอคืนเงิน
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReqFormKind('void');
                        setReqReason('');
                      }}
                      className="saas-btn-secondary min-h-[40px] border-rose-200 bg-rose-50 px-3 text-xs text-rose-700 hover:bg-rose-100"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      ขอยกเลิกบิล
                    </button>
                  </div>
                )}
              </div>

              {reqFormKind && (
                <div className="saas-card-muted space-y-3 p-4">
                  <div className="text-xs font-semibold text-slate-800">
                    {reqFormKind === 'void' ? 'ส่งคำขอยกเลิกบิล' : 'ส่งคำขอคืนเงินลูกค้า'}
                  </div>
                  {reqFormKind === 'refund' && (
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="saas-label">จำนวนเงินคืน (บาท)</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={reqAmount}
                          onChange={(e) => setReqAmount(e.target.value)}
                          placeholder="0.00"
                          className="saas-input text-right tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="saas-label">ช่องทางคืนเงิน</label>
                        <select
                          value={reqMethod}
                          onChange={(e) => setReqMethod(e.target.value)}
                          className="saas-select"
                        >
                          <option value="เงินสด">เงินสด</option>
                          <option value="โอน">โอน</option>
                        </select>
                      </div>
                    </div>
                  )}
                  <div>
                    <label className="saas-label">เหตุผล</label>
                    <input
                      type="text"
                      value={reqReason}
                      onChange={(e) => setReqReason(e.target.value)}
                      placeholder="ระบุเหตุผลที่ชัดเจน"
                      className="saas-input"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setReqFormKind(null)}
                      className="saas-btn-secondary min-h-[40px] px-3 text-xs"
                    >
                      ยกเลิก
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === 'req-submit'}
                      onClick={handleSubmitRequest}
                      className="saas-btn-danger min-h-[40px] px-3.5 text-xs"
                    >
                      {busyAction === 'req-submit' ? 'กำลังส่ง...' : 'ส่งคำขอ'}
                    </button>
                  </div>
                </div>
              )}

              {(selectedBill.bill_requests || []).length > 0 && (
                <div className="space-y-2">
                  {(selectedBill.bill_requests || []).map((req) => {
                    const busy = busyAction === `decide-${req.id}`;
                    return (
                      <div
                        key={req.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 text-xs"
                      >
                        <div>
                          <div className="flex items-center gap-2 font-semibold text-slate-900">
                            <span>
                              {req.kind === 'void'
                                ? 'ขอยกเลิกบิล'
                                : `ขอคืนเงิน ${money(req.amount)} บาท (${req.method})`}
                            </span>
                            <span
                              className={`saas-badge ${
                                req.status === 'approved'
                                  ? 'saas-badge-emerald'
                                  : req.status === 'rejected'
                                    ? 'saas-badge-rose'
                                    : 'saas-badge-amber'
                              }`}
                            >
                              {req.status === 'approved'
                                ? 'อนุมัติแล้ว'
                                : req.status === 'rejected'
                                  ? 'ไม่อนุมัติ'
                                  : 'รออนุมัติ'}
                            </span>
                          </div>
                          <div className="mt-0.5 text-slate-500">
                            เหตุผล: {req.reason} · โดย {req.requested_by} (
                            {formatDateTimeThai(req.requested_at)})
                          </div>
                        </div>

                        {req.status === 'pending' && isManager && !canDecide(req) && (
                          <span className="text-slate-600">
                            อนุมัติคำขอของตัวเองไม่ได้ รอเจ้าของร้านอนุมัติ
                          </span>
                        )}
                        {req.status === 'pending' && canDecide(req) && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setApproving(req)}
                              className="saas-btn-success min-h-[40px] px-3 text-xs"
                            >
                              อนุมัติ
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDecideRequest(req, false)}
                              className="saas-btn-secondary min-h-[40px] border-rose-200 px-3 text-xs text-rose-600 hover:bg-rose-50"
                            >
                              ไม่อนุมัติ
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Payment Modal */}
      <PaymentModal
        open={Boolean(payBill)}
        onClose={() => setPayBill(null)}
        bill={payBill}
        branch={payBill ? branchById.get(payBill.branch_id) ?? branch : branch}
        staffName={user.name}
        onSuccess={async () => {
          if (payBill) await reloadSelectedBill(payBill.id);
          await loadBills();
        }}
      />

      <ConfirmModal
        open={Boolean(approving)}
        onClose={() => setApproving(null)}
        onConfirm={async () => {
          if (!approving) return;
          await handleDecideRequest(approving, true);
          setApproving(null);
        }}
        title={approving?.kind === 'void' ? 'อนุมัติยกเลิกบิลนี้หรือไม่' : 'อนุมัติคืนเงินหรือไม่'}
        message={
          <>
            <p className="font-semibold text-slate-900">
              บิล {selectedBill?.bill_no}
              {approving?.kind === 'refund'
                ? ` คืน ${money(approving.amount)} บาท (${approving.method})`
                : ''}
            </p>
            <p className="mt-1 [overflow-wrap:anywhere]">เหตุผล: {approving?.reason}</p>
            {approving?.kind === 'void' && selectedSplit && selectedSplit.confirmedPaid > 0.004 && (
              <p className="mt-1">
                ระบบจะบันทึกคืนเงินลูกค้า {money(selectedSplit.confirmedPaid)} บาท ({approving.method})
              </p>
            )}
            {approving?.method === 'เงินสด' &&
              (approving.kind === 'refund' || (selectedSplit?.confirmedPaid ?? 0) > 0.004) && (
                <div className="mt-2">
                  <p className="saas-label">เงินสดออกจากลิ้นชักของ</p>
                  <div className="flex flex-wrap gap-2" role="group" aria-label="เงินสดออกจากลิ้นชักของ">
                    {drawerNames.map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={drawer === n}
                        onClick={() => setDrawer(n)}
                        className={`min-h-[44px] rounded-lg border px-3 py-1 text-sm ${
                          drawer === n
                            ? 'border-sky-500 bg-sky-50 font-semibold text-sky-800'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-sky-300'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            <p className="mt-1">อนุมัติแล้วย้อนกลับไม่ได้</p>
          </>
        }
        confirmLabel={approving?.kind === 'void' ? 'ยกเลิกบิลนี้' : 'อนุมัติคืนเงิน'}
        cancelLabel="กลับ"
        danger
        loading={Boolean(approving) && busyAction === `decide-${approving?.id}`}
      />

      {/* Quick Transfer Verification Modal */}
      <Modal
        open={Boolean(verifyBill)}
        onClose={() => {
          setVerifyBill(null);
          setVerifyError(null);
          setVerifyRejectPayId(null);
        }}
        size="md"
        title={verifyBill ? `ตรวจเงินโอน · บิล ${receiptNumber(verifyBill)}` : 'ตรวจเงินโอน'}
        subtitle={
          verifyBill
            ? `${verifyBill.snapshot?.plate || '–'} ${verifyBill.snapshot?.prov || ''} · ${(verifyBill.snapshot?.prefix || 'คุณ') + (verifyBill.snapshot?.name || '-')}`.trim()
            : undefined
        }
        footer={
          verifyBill ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  const target = verifyBill;
                  setVerifyBill(null);
                  setSelectedBill(target);
                }}
                className="saas-btn-secondary min-h-[44px] text-xs"
              >
                <Eye className="h-4 w-4" />
                ดูรายละเอียดบิลเต็ม
              </button>
              <button
                type="button"
                onClick={() => {
                  setVerifyBill(null);
                  setVerifyError(null);
                  setVerifyRejectPayId(null);
                }}
                className="saas-btn-secondary min-h-[44px]"
              >
                ปิด
              </button>
            </div>
          ) : undefined
        }
      >
        {verifyBill && (() => {
          const pendingPayments = (verifyBill.payments || []).filter((p) => isPaymentPending(p));
          return (
            <div className="space-y-3">
              {verifyError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{verifyError}</span>
                </div>
              )}

              {pendingPayments.length === 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-5 text-center text-sm font-medium text-emerald-800">
                  ตรวจสอบเงินโอนของบิลนี้ครบทุกรายการแล้ว
                </div>
              ) : (
                <div className="space-y-2.5">
                  {pendingPayments.map((p) => {
                    const isRejecting = verifyRejectPayId === p.id;
                    const busy = busyAction === `verify-${p.id}` || busyAction === `reject-${p.id}`;
                    return (
                      <div
                        key={p.id}
                        className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 text-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-base font-bold tabular-nums text-slate-900">
                                {money(p.amount)} บาท
                              </span>
                              <span className="saas-badge saas-badge-amber">{p.method}</span>
                            </div>
                            <div className="mt-1 text-xs text-slate-600">
                              {formatDateTimeThai(p.paid_at)} · รับโดย {p.by_name || '-'}
                            </div>
                          </div>

                          {!isRejecting && (
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleQuickVerifyPayment(verifyBill.id, p)}
                                className="saas-btn-success min-h-[44px] px-3.5 text-xs"
                              >
                                <CheckCircle2 className="h-4 w-4" />
                                {busyAction === `verify-${p.id}` ? 'กำลังยืนยัน...' : 'ยืนยันเงินเข้า'}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setVerifyRejectPayId(p.id);
                                  setVerifyRejectReason('ไม่พบยอดเงินเข้าบัญชี');
                                }}
                                className="saas-btn-secondary min-h-[44px] border-rose-200 px-3 text-xs text-rose-600 hover:bg-rose-50"
                              >
                                <XCircle className="h-4 w-4" />
                                ไม่พบยอด
                              </button>
                            </div>
                          )}
                        </div>

                        {isRejecting && (
                          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-amber-200/80 pt-3">
                            <input
                              type="text"
                              value={verifyRejectReason}
                              onChange={(e) => setVerifyRejectReason(e.target.value)}
                              placeholder="ระบุเหตุผลที่ปฏิเสธ"
                              className="saas-input min-w-[180px] flex-1"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setVerifyRejectPayId(null)}
                              className="saas-btn-secondary min-h-[44px] px-3 text-xs"
                            >
                              ยกเลิก
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleQuickRejectPayment(verifyBill.id, p)}
                              className="saas-btn-danger min-h-[44px] px-3 text-xs"
                            >
                              {busyAction === `reject-${p.id}` ? 'กำลังบันทึก...' : 'ยืนยันปฏิเสธ'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </Modal>

      {/* Receipt Print Modal */}
      <ReceiptPrintModal
        open={Boolean(printBill)}
        onClose={() => setPrintBill(null)}
        bill={printBill}
        branch={printBill ? branchById.get(printBill.branch_id) ?? branch : branch}
        options={settings.rc}
        lineOaId={settings.line_oa}
      />
    </div>
  );
}
