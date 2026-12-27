import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Banknote,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Paperclip,
  Pencil,
  Printer,
  RotateCcw,
  Search,
  Smartphone,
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
  PaymentMethodLabel,
} from '../lib/types.ts';
import {
  api,
  clearQueryCache,
  createIdempotencyKey,
  friendlyErr,
  idempotencyStore,
} from '../lib/api.ts';
import { BILL_SELECT, activeStaff, billList } from '../lib/queries.ts';
import {
  bahtText,
  billSplit,
  buildPromptPayPayload,
  formatDateThai,
  formatDateTimeThai,
  formatShopInfo,
  formatTimeHM,
  isPaymentPending,
  money,
  pendingTransferTotal,
  receiptNumber,
  round2,
  toIsoDate,
} from '../lib/format.ts';
import { ConfirmModal, Modal } from '../components/Modal.tsx';
import { EditBillModal } from '../components/EditBillModal.tsx';
import { PaymentModal } from '../components/PaymentModal.tsx';
import { RefreshNote } from '../components/RefreshNote.tsx';
import { ReceiptPrintModal, makeQrSvg } from '../components/ReceiptPrint.tsx';
import { ThaiDateInput } from '../components/ThaiDateInput.tsx';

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

type StatusFilter = 'all' | 'open' | 'pending_transfer' | 'installment' | 'paid' | 'void';
type DateRangeFilter = 'today' | '7d' | '30d' | 'all';

interface InsInstallment {
  id: number;
  bill_id: number;
  branch_id: number;
  inst_no: number;
  due_date: string;
  amount: number;
  paid_amount: number;
  paid_at?: string | null;
  status: 'pending' | 'paid';
  note: string;
  created_at?: string;
}

const INST_PAY_METHODS: ReadonlyArray<{ value: PaymentMethodLabel; label: string }> = [
  { value: 'เงินสด', label: 'เงินสด' },
  { value: 'โอน', label: 'โอน' },
  { value: 'บัตรเครดิต', label: 'บัตร' },
];

const BATCH_PAY_METHODS: ReadonlyArray<{
  value: PaymentMethodLabel;
  label: string;
  icon: typeof Banknote;
}> = [
  { value: 'เงินสด', label: 'เงินสด', icon: Banknote },
  { value: 'โอน', label: 'โอนเข้าบัญชี', icon: Smartphone },
  { value: 'บัตรเครดิต', label: 'บัตรเครดิต', icon: CreditCard },
];

function isUnpaidBill(b: Bill): boolean {
  return b.status !== 'void' && billSplit(b).debt > 0.004;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isInsInstallmentBill(b: Bill): boolean {
  return b.status !== 'void' && Number(b.ins_premium) > 0 && billSplit(b).debt > 0.004;
}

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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(() => {
    if (initialStatusFilter) return initialStatusFilter;
    if (typeof window !== 'undefined' && window.location.hash === '#inst') return 'installment';
    return 'all';
  });
  const [dateRange, setDateRange] = useState<DateRangeFilter>(() => {
    if (initialStatusFilter === 'open' || initialStatusFilter === 'pending_transfer') return 'all';
    if (typeof window !== 'undefined' && window.location.hash === '#inst') return 'all';
    return '30d';
  });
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
  useEffect(() => {
    const syncHash = () => {
      if (window.location.hash === '#inst') {
        setStatusFilter('installment');
        userPickedDateRangeRef.current = false;
        setDateRange('all');
      }
    };
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);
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

  // Multi-select unpaid bills (Consolidated Fleet Billing Statement + Batch Settle)
  const [selectedUnpaidIds, setSelectedUnpaidIds] = useState<Set<number>>(() => new Set());
  const [statementOpen, setStatementOpen] = useState(false);
  const [statementRecipient, setStatementRecipient] = useState('');
  const [statementDueDate, setStatementDueDate] = useState('');
  const [statementNotice, setStatementNotice] = useState<string | null>(null);
  const [batchPayOpen, setBatchPayOpen] = useState(false);
  const [batchPayMethod, setBatchPayMethod] = useState<PaymentMethodLabel>('เงินสด');
  const [batchPayNote, setBatchPayNote] = useState('');
  const [batchPayBusy, setBatchPayBusy] = useState(false);
  const [batchPayError, setBatchPayError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 5000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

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

  // Insurance installments
  const [installments, setInstallments] = useState<InsInstallment[]>([]);
  const [loadingInstallments, setLoadingInstallments] = useState(false);
  const [creatingInstallments, setCreatingInstallments] = useState(false);
  const [payingInstId, setPayingInstId] = useState<number | null>(null);
  const [instPayMethod, setInstPayMethod] = useState<PaymentMethodLabel>('เงินสด');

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

  const loadInstallments = useCallback(async (billId: number) => {
    setLoadingInstallments(true);
    try {
      const res = await api
        .from<InsInstallment>('ins_installments')
        .select('*')
        .eq('bill_id', billId)
        .order('inst_no', { ascending: true });
      if (!res.error && res.data) {
        setInstallments(res.data);
      } else {
        setInstallments([]);
      }
    } catch {
      setInstallments([]);
    } finally {
      setLoadingInstallments(false);
    }
  }, []);

  useEffect(() => {
    if (selectedBill?.id) {
      setDetailError(null);
      setRejectingPayId(null);
      setReqFormKind(null);
      setPayingInstId(null);
      void loadBillFiles(selectedBill.id);
      if (Number(selectedBill.ins_premium) > 0 && selectedBill.status !== 'void') {
        void loadInstallments(selectedBill.id);
      } else {
        setInstallments([]);
      }
    } else {
      setBillFiles([]);
      setInstallments([]);
      setPayingInstId(null);
    }
  }, [selectedBill?.id, selectedBill?.ins_premium, selectedBill?.status, loadBillFiles, loadInstallments]);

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
    let installment = 0;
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
      if (isInsInstallmentBill(b)) installment++;
    }
    return { all: dateAndSearchBills.length, open, pendingTr, installment, paid, voided };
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
      if (statusFilter === 'installment') {
        return isInsInstallmentBill(b);
      }
      return true;
    });
  }, [dateAndSearchBills, statusFilter]);

  const selectedUnpaidBills = useMemo(() => {
    if (selectedUnpaidIds.size === 0) return [];
    return bills.filter((b) => selectedUnpaidIds.has(b.id) && isUnpaidBill(b));
  }, [bills, selectedUnpaidIds]);

  const selectedUnpaidTotal = useMemo(
    () => round2(selectedUnpaidBills.reduce((sum, b) => sum + billSplit(b).debt, 0)),
    [selectedUnpaidBills],
  );

  const visibleUnpaidBills = useMemo(
    () => filteredBills.filter(isUnpaidBill),
    [filteredBills],
  );

  const allVisibleUnpaidSelected = useMemo(
    () =>
      visibleUnpaidBills.length > 0 &&
      visibleUnpaidBills.every((b) => selectedUnpaidIds.has(b.id)),
    [visibleUnpaidBills, selectedUnpaidIds],
  );

  useEffect(() => {
    if (selectedUnpaidIds.size === 0) return;
    const unpaidIdSet = new Set(bills.filter(isUnpaidBill).map((b) => b.id));
    let changed = false;
    for (const id of selectedUnpaidIds) {
      if (!unpaidIdSet.has(id)) {
        changed = true;
        break;
      }
    }
    if (changed) {
      setSelectedUnpaidIds((prev) => {
        const next = new Set<number>();
        for (const id of prev) {
          if (unpaidIdSet.has(id)) next.add(id);
        }
        return next;
      });
    }
  }, [bills, selectedUnpaidIds]);

  const toggleSelectUnpaid = useCallback((billId: number) => {
    setSelectedUnpaidIds((prev) => {
      const next = new Set(prev);
      if (next.has(billId)) {
        next.delete(billId);
      } else {
        next.add(billId);
      }
      return next;
    });
  }, []);

  const toggleSelectAllVisibleUnpaid = useCallback(() => {
    setSelectedUnpaidIds((prev) => {
      const next = new Set(prev);
      const allSelected =
        visibleUnpaidBills.length > 0 &&
        visibleUnpaidBills.every((b) => next.has(b.id));
      if (allSelected) {
        for (const b of visibleUnpaidBills) next.delete(b.id);
      } else {
        for (const b of visibleUnpaidBills) next.add(b.id);
      }
      return next;
    });
  }, [visibleUnpaidBills]);

  const statementBranch = useMemo(() => {
    const first = selectedUnpaidBills[0];
    return first ? branchById.get(first.branch_id) ?? branch : branch;
  }, [selectedUnpaidBills, branchById, branch]);

  const statementShop = useMemo(() => formatShopInfo(statementBranch), [statementBranch]);

  const statementQrSvg = useMemo(() => {
    if (!statementShop.promptpay || selectedUnpaidTotal <= 0.004) return '';
    return makeQrSvg(buildPromptPayPayload(statementShop.promptpay, selectedUnpaidTotal));
  }, [statementShop.promptpay, selectedUnpaidTotal]);

  const openStatementModal = useCallback(() => {
    if (selectedUnpaidBills.length === 0) return;
    const firstSnap = selectedUnpaidBills[0]?.snapshot || {};
    const defaultName = `${firstSnap.prefix || ''}${firstSnap.name || ''}`.trim();
    setStatementRecipient(defaultName);
    setStatementDueDate('');
    setStatementNotice(null);
    setStatementOpen(true);
  }, [selectedUnpaidBills]);

  const handlePrintStatement = useCallback(() => {
    if (selectedUnpaidBills.length === 0) return;
    const printWin = window.open('', '_blank', 'width=920,height=1040');
    if (!printWin) {
      setStatementNotice('เบราว์เซอร์บล็อกหน้าต่างพิมพ์ กรุณาอนุญาตป๊อปอัปแล้วลองอีกครั้ง');
      return;
    }

    const issueDateText = formatDateThai(new Date());
    const dueDateText = statementDueDate ? formatDateThai(statementDueDate) : '';
    const recipientText = statementRecipient.trim() || '-';
    const rowsHtml = selectedUnpaidBills
      .map((b, idx) => {
        const snap = b.snapshot || {};
        const plateText = [snap.plate || '–', snap.prov || ''].filter(Boolean).join(' ');
        const itemsText = (b.items || []).map(([lbl]) => lbl).join(', ') || '–';
        const debt = billSplit(b).debt;
        return `<tr>
          <td class="c">${idx + 1}</td>
          <td class="nw">${escapeHtml(receiptNumber(b))}</td>
          <td class="nw">${escapeHtml(formatDateThai(b.bill_at))}</td>
          <td class="nw">${escapeHtml(plateText)}</td>
          <td>${escapeHtml(itemsText)}</td>
          <td class="r nw">${escapeHtml(money(debt))}</td>
        </tr>`;
      })
      .join('');

    const html = `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <title>ใบวางบิลรวม - ${escapeHtml(statementShop.title)}</title>
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: 'Sarabun', 'Noto Sans Thai', 'Segoe UI', Tahoma, sans-serif;
      color: #0f172a;
      font-size: 13px;
      line-height: 1.5;
      background: #ffffff;
    }
    .sheet { max-width: 186mm; margin: 0 auto; }
    .hdr { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 2px solid #0f172a; padding-bottom: 10px; }
    .shop-name { font-size: 18px; font-weight: 700; margin: 0; }
    .shop-sub { font-size: 12px; color: #475569; margin: 2px 0 0; }
    .doc-box { text-align: right; }
    .doc-title { font-size: 18px; font-weight: 700; margin: 0; color: #0369a1; }
    .doc-meta { font-size: 12px; color: #334155; margin-top: 4px; }
    .info { margin: 14px 0; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 6px; background: #f8fafc; }
    .info-row { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 12.5px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; vertical-align: top; }
    th { background: #f1f5f9; font-weight: 700; text-align: left; }
    .c { text-align: center; }
    .r { text-align: right; font-variant-numeric: tabular-nums; }
    .nw { white-space: nowrap; }
    .total-row td { background: #f0f9ff; font-weight: 700; font-size: 13.5px; }
    .summary { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-top: 14px; }
    .baht-text { font-size: 12.5px; color: #334155; }
    .qr-box { text-align: center; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 10px; width: 138px; flex-shrink: 0; }
    .qr-svg { width: 104px; height: 104px; margin: 0 auto; }
    .qr-svg svg { width: 100%; height: 100%; display: block; }
    .qr-lbl { font-size: 11px; color: #334155; margin-top: 4px; font-weight: 600; }
    .sigs { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 44px; text-align: center; }
    .sig-line { border-top: 1px solid #64748b; padding-top: 6px; font-size: 12.5px; color: #334155; }
    .sig-date { font-size: 11.5px; color: #64748b; margin-top: 4px; }
  </style>
</head>
<body>
  <div class="sheet" id="fleet-statement-print">
    <div class="hdr">
      <div>
        <h1 class="shop-name">${escapeHtml(statementShop.title)}</h1>
        ${statementShop.address ? `<p class="shop-sub">${escapeHtml(statementShop.address)}</p>` : ''}
        ${statementShop.phone ? `<p class="shop-sub">โทร ${escapeHtml(statementShop.phone)}</p>` : ''}
      </div>
      <div class="doc-box">
        <div class="doc-title">ใบวางบิล / ใบแจ้งหนี้รวม</div>
        <div class="doc-meta">วันที่ออกเอกสาร: ${escapeHtml(issueDateText)}</div>
        ${dueDateText ? `<div class="doc-meta">กำหนดชำระ: ${escapeHtml(dueDateText)}</div>` : ''}
      </div>
    </div>

    <div class="info">
      <div class="info-row">
        <div><strong>เรียน / ผู้รับวางบิล:</strong> ${escapeHtml(recipientText)}</div>
        <div><strong>จำนวนเอกสาร:</strong> ${selectedUnpaidBills.length} บิล</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="c" style="width: 38px;">ลำดับ</th>
          <th class="nw">เลขบิล</th>
          <th class="nw">วันที่</th>
          <th class="nw">ทะเบียนรถ</th>
          <th>รายการ</th>
          <th class="r nw">ยอดค้างชำระ (บาท)</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
      <tfoot>
        <tr class="total-row">
          <td colspan="5" class="r">รวมยอดค้างชำระทั้งสิ้น</td>
          <td class="r nw">${escapeHtml(money(selectedUnpaidTotal))}</td>
        </tr>
      </tfoot>
    </table>

    <div class="summary">
      <div class="baht-text">
        <div><strong>จำนวนเงิน (ตัวอักษร):</strong> (${escapeHtml(bahtText(selectedUnpaidTotal))})</div>
        ${statementShop.promptpay ? `<div style="margin-top: 4px;"><strong>พร้อมเพย์:</strong> ${escapeHtml(statementShop.promptpay)}</div>` : ''}
      </div>
      ${
        statementQrSvg
          ? `<div class="qr-box">
              <div class="qr-svg">${statementQrSvg}</div>
              <div class="qr-lbl">สแกนชำระ PromptPay</div>
            </div>`
          : ''
      }
    </div>

    <div class="sigs">
      <div>
        <div class="sig-line">ผู้วางบิล</div>
        <div class="sig-date">วันที่ ............................</div>
      </div>
      <div>
        <div class="sig-line">ผู้รับวางบิล</div>
        <div class="sig-date">วันที่ ............................</div>
      </div>
    </div>
  </div>
  <script>
    window.onload = function () {
      window.focus();
      window.print();
    };
  </script>
</body>
</html>`;

    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
  }, [selectedUnpaidBills, statementDueDate, statementRecipient, statementShop, selectedUnpaidTotal, statementQrSvg]);

  const handleCopyStatementLine = useCallback(async () => {
    if (selectedUnpaidBills.length === 0) return;
    const lines: string[] = [
      'ใบวางบิล / ใบแจ้งหนี้รวม',
      statementShop.title,
      ...(statementRecipient.trim() ? [`เรียน: ${statementRecipient.trim()}`] : []),
      `วันที่ออกเอกสาร: ${formatDateThai(new Date())}`,
      ...(statementDueDate ? [`กำหนดชำระ: ${formatDateThai(statementDueDate)}`] : []),
      '',
      `รายการค้างชำระ (${selectedUnpaidBills.length} บิล):`,
      ...selectedUnpaidBills.map((b, idx) => {
        const snap = b.snapshot || {};
        const plate = [snap.plate || '–', snap.prov || ''].filter(Boolean).join(' ');
        const itemsText = (b.items || []).map(([lbl]) => lbl).join(', ') || '–';
        return `${idx + 1}. ${receiptNumber(b)} | ${plate} | ${itemsText} : ${money(billSplit(b).debt)} บาท`;
      }),
      '',
      `ยอดค้างชำระรวมทั้งสิ้น: ${money(selectedUnpaidTotal)} บาท (${bahtText(selectedUnpaidTotal)})`,
      ...(statementShop.promptpay ? [`พร้อมเพย์: ${statementShop.promptpay}`] : []),
      ...(statementShop.phone ? [`ติดต่อสอบถาม: ${statementShop.phone}`] : []),
    ];
    const summaryText = lines.join('\n');
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(summaryText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = summaryText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setStatementNotice('คัดลอกสรุปส่ง LINE เรียบร้อยแล้ว');
      showToast('คัดลอกสรุปใบวางบิลส่ง LINE เรียบร้อยแล้ว');
    } catch {
      setStatementNotice('คัดลอกข้อความไม่สำเร็จ กรุณาลองอีกครั้ง');
    }
  }, [selectedUnpaidBills, statementShop, statementRecipient, statementDueDate, selectedUnpaidTotal, showToast]);

  const openBatchPayModal = useCallback(() => {
    if (selectedUnpaidBills.length === 0) return;
    setBatchPayMethod('เงินสด');
    setBatchPayNote('');
    setBatchPayError(null);
    setBatchPayOpen(true);
  }, [selectedUnpaidBills.length]);

  const handleConfirmBatchPay = useCallback(async () => {
    if (selectedUnpaidBills.length === 0 || batchPayBusy) return;
    setBatchPayBusy(true);
    setBatchPayError(null);

    const succeededIds: number[] = [];
    const failedMsgs: string[] = [];
    let settledSum = 0;

    try {
      for (const bill of selectedUnpaidBills) {
        const debt = billSplit(bill).debt;
        if (debt <= 0.004) {
          succeededIds.push(bill.id);
          continue;
        }
        const res = await api.bills.addPayments(
          bill.id,
          [
            {
              amount: debt,
              method: batchPayMethod,
              wait: batchPayMethod === 'โอน',
              by_name: user.name,
            },
          ],
          createIdempotencyKey(),
        );
        if (res.error) {
          failedMsgs.push(`${receiptNumber(bill)}: ${friendlyErr(res.error)}`);
        } else {
          succeededIds.push(bill.id);
          settledSum = round2(settledSum + debt);
        }
      }

      if (succeededIds.length > 0) {
        setSelectedUnpaidIds((prev) => {
          const next = new Set(prev);
          for (const id of succeededIds) next.delete(id);
          return next;
        });
        clearQueryCache();
        onDataChanged();
        await loadBills();
      }

      const methodLabel =
        BATCH_PAY_METHODS.find((m) => m.value === batchPayMethod)?.label ?? batchPayMethod;

      if (failedMsgs.length === 0) {
        setBatchPayOpen(false);
        setBatchPayNote('');
        showToast(
          `รับชำระรวมสำเร็จ ${succeededIds.length} บิล ยอดรวม ${money(settledSum)} บาท (${methodLabel})`,
        );
      } else {
        setBatchPayError(
          `บันทึกไม่สำเร็จ ${failedMsgs.length} บิล: ${failedMsgs.join(' · ')}`,
        );
        if (succeededIds.length > 0) {
          showToast(
            `รับชำระสำเร็จ ${succeededIds.length} บิล ยอดรวม ${money(settledSum)} บาท (ไม่สำเร็จ ${failedMsgs.length} บิล)`,
          );
        }
      }
    } catch (err) {
      setBatchPayError(friendlyErr(err, 'บันทึกรับชำระรวมไม่สำเร็จ'));
    } finally {
      setBatchPayBusy(false);
    }
  }, [
    selectedUnpaidBills,
    batchPayBusy,
    batchPayMethod,
    user.name,
    onDataChanged,
    loadBills,
    showToast,
  ]);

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

  const handleCreateInstallments = async (count: number) => {
    if (!selectedBill || !selectedSplit || selectedSplit.debt <= 0.004) return;
    setCreatingInstallments(true);
    setDetailError(null);
    try {
      const totalDebt = round2(selectedSplit.debt);
      const base = Math.floor((totalDebt / count) * 100) / 100;
      const rows = Array.from({ length: count }, (_, idx) => {
        const due = new Date();
        due.setDate(due.getDate() + (idx + 1) * 30);
        const amt =
          idx === count - 1
            ? round2(totalDebt - round2(base * (count - 1)))
            : base;
        return {
          bill_id: selectedBill.id,
          branch_id: selectedBill.branch_id,
          inst_no: idx + 1,
          due_date: toIsoDate(due),
          amount: amt,
          paid_amount: 0,
          status: 'pending',
          note: '',
        };
      });
      const res = await api.from<InsInstallment>('ins_installments').insert(rows);
      if (res.error) {
        setDetailError(friendlyErr(res.error, 'สร้างตารางงวดผ่อนประกันไม่สำเร็จ'));
        return;
      }
      await loadInstallments(selectedBill.id);
    } catch (err) {
      setDetailError(friendlyErr(err, 'สร้างตารางงวดผ่อนประกันไม่สำเร็จ'));
    } finally {
      setCreatingInstallments(false);
    }
  };

  const handlePayInstallment = async (inst: InsInstallment) => {
    if (!selectedBill || !selectedSplit) return;
    const payAmt =
      selectedSplit.debt > 0.004
        ? round2(Math.min(inst.amount, selectedSplit.debt))
        : round2(inst.amount);
    if (payAmt <= 0) {
      setDetailError('ไม่มียอดค้างชำระสำหรับงวดนี้');
      return;
    }
    const attemptKey = `inst-pay:${inst.id}`;
    setBusyAction(`inst-${inst.id}`);
    setDetailError(null);
    try {
      const payRes = await api.bills.addPayments(
        selectedBill.id,
        [
          {
            amount: payAmt,
            method: instPayMethod,
            by_name: user.name,
            wait: instPayMethod === 'โอน',
          },
        ],
        idempotencyStore.getOrCreate(attemptKey),
      );
      if (payRes.error) {
        setDetailError(friendlyErr(payRes.error, 'บันทึกการรับชำระงวดไม่สำเร็จ'));
        return;
      }
      idempotencyStore.clear(attemptKey);

      const updRes = await api
        .from('ins_installments')
        .update({
          status: 'paid',
          paid_amount: payAmt,
          paid_at: new Date().toISOString(),
        })
        .eq('id', inst.id);
      if (updRes.error) {
        setDetailError(friendlyErr(updRes.error, 'อัปเดตสถานะงวดผ่อนไม่สำเร็จ'));
      }
      setPayingInstId(null);
      await Promise.all([
        loadInstallments(selectedBill.id),
        reloadSelectedBill(selectedBill.id),
      ]);
    } catch (err) {
      setDetailError(friendlyErr(err, 'บันทึกการรับชำระงวดไม่สำเร็จ'));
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
                ['installment', `ผ่อนประกัน (${counts.installment})`],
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
        {statusFilter === 'open' && visibleUnpaidBills.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/70 px-3 py-1.5 sm:px-4">
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 pr-2 text-xs font-semibold text-slate-700 select-none">
              <span className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center">
                <input
                  type="checkbox"
                  checked={allVisibleUnpaidSelected}
                  onChange={toggleSelectAllVisibleUnpaid}
                  aria-label="เลือกทั้งหมด"
                  className="h-4 w-4 cursor-pointer rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
              </span>
              <span>เลือกทั้งหมด ({visibleUnpaidBills.length} บิล)</span>
            </label>
            {selectedUnpaidBills.length > 0 && (
              <span className="text-xs font-semibold text-sky-700 tabular-nums">
                เลือกแล้ว {selectedUnpaidBills.length} บิล · {money(selectedUnpaidTotal)} บาท
              </span>
            )}
          </div>
        )}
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
                <th className="w-12 max-md:hidden !px-2 text-center" aria-label="เลือกบิล">
                  {statusFilter === 'open' && visibleUnpaidBills.length > 0 ? (
                    <span className="sr-only">เลือก</span>
                  ) : null}
                </th>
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
                const unpaid = b.status !== 'void' && split.debt > 0.004;
                const isChecked = unpaid && selectedUnpaidIds.has(b.id);
                const itemsSummary = (b.items || [])
                  .map(([lbl]) => lbl)
                  .slice(0, 2)
                  .join(', ');
                const moreCount = Math.max(0, (b.items || []).length - 2);
                return (
                  <tr
                    key={b.id}
                    onClick={() => setSelectedBill(b)}
                    className={`cursor-pointer ${isChecked ? 'bg-sky-50/60' : ''}`}
                  >
                    <td
                      className="w-12 align-top max-md:hidden !p-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {unpaid ? (
                        <label className="flex h-[44px] w-[44px] cursor-pointer items-center justify-center">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelectUnpaid(b.id)}
                            aria-label={`เลือกบิล ${receiptNumber(b)}`}
                            className="h-4 w-4 cursor-pointer rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                          />
                        </label>
                      ) : (
                        <span className="block h-[44px] w-[44px]" aria-hidden="true" />
                      )}
                    </td>
                    <td data-cell="ref" className="align-top max-md:flex max-md:flex-wrap max-md:items-baseline max-md:gap-x-2">
                      <div className="font-semibold text-slate-900 max-md:text-xs max-md:font-normal max-md:text-slate-600">{receiptNumber(b)}</div>
                      <div className="whitespace-nowrap text-xs text-slate-500 tabular-nums">
                        {formatDateThai(b.bill_at)} {formatTimeHM(b.bill_at)}
                      </div>
                    </td>
                    <td data-cell="main" className="align-top">
                      <div className="flex items-start gap-1">
                        {unpaid && (
                          <label
                            className="-ml-2 -mt-1.5 flex h-[44px] w-[44px] shrink-0 cursor-pointer items-center justify-center md:hidden"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleSelectUnpaid(b.id)}
                              aria-label={`เลือกบิล ${receiptNumber(b)}`}
                              className="h-4 w-4 cursor-pointer rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                            />
                          </label>
                        )}
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900">
                            {snap.plate || '–'} {snap.prov || ''}
                          </div>
                          <div className="text-xs text-slate-500">
                            {(snap.prefix || 'คุณ') + (snap.name || '-')}
                            {snap.tel ? ` · ${snap.tel}` : ''}
                          </div>
                        </div>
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

      {/* Sticky Bottom Action Bar for Multi-Selected Unpaid Bills */}
      {selectedUnpaidBills.length > 0 && (
        <div
          role="region"
          aria-label="จัดการบิลค้างชำระที่เลือก"
          className="sticky bottom-16 z-20 rounded-2xl border border-sky-200 bg-white/95 p-3 shadow-[0_12px_32px_-8px_rgba(14,116,144,0.22)] backdrop-blur sm:p-4 lg:bottom-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0 text-sm font-semibold text-slate-900 tabular-nums">
              เลือก {selectedUnpaidBills.length} บิล · ยอดค้างรวม{' '}
              <span className="text-sky-700">{money(selectedUnpaidTotal)}</span> บาท
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={openStatementModal}
                className="saas-btn-secondary min-h-[44px] border-sky-200 bg-sky-50/70 px-3.5 text-xs font-semibold text-sky-800 hover:bg-sky-100"
              >
                <FileText className="h-4 w-4 text-sky-600" />
                ออกใบวางบิลรวม
              </button>
              <button
                type="button"
                onClick={openBatchPayModal}
                className="saas-btn-primary min-h-[44px] px-3.5 text-xs"
              >
                <Banknote className="h-4 w-4" />
                รับชำระรวมทั้งหมด
              </button>
              <button
                type="button"
                onClick={() => setSelectedUnpaidIds(new Set())}
                className="saas-btn-ghost min-h-[44px] px-3 text-xs text-slate-600"
              >
                ล้างที่เลือก
              </button>
            </div>
          </div>
        </div>
      )}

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

            {/* Insurance Installment Schedule & Tracking */}
            {Number(selectedBill.ins_premium) > 0 && selectedBill.status !== 'void' && (
              <div className="space-y-2.5 border-t border-slate-100 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                    <CalendarClock className="h-4 w-4 text-sky-600" />
                    ตารางงวดผ่อนประกัน
                    {installments.length > 0 && (
                      <span className="text-xs font-normal text-slate-500">
                        ({installments.filter((x) => x.status === 'paid').length}/{installments.length} งวด)
                      </span>
                    )}
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    เบี้ยประกัน {money(selectedBill.ins_premium)} บาท
                  </span>
                </div>

                {loadingInstallments ? (
                  <div className="text-xs text-slate-400">กำลังโหลดตารางงวดผ่อน...</div>
                ) : installments.length === 0 ? (
                  selectedSplit.debt > 0.004 ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                      <div className="text-xs font-semibold text-slate-800">แบ่งงวดผ่อนประกัน</div>
                      <p className="mt-0.5 text-xs text-slate-500">
                        แบ่งยอดค้างชำระ {money(selectedSplit.debt)} บาท เป็นงวดรายเดือน (งวดแรกครบกำหนด +30 วัน)
                      </p>
                      <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {[2, 3, 4, 6].map((cnt) => (
                          <button
                            key={cnt}
                            type="button"
                            disabled={creatingInstallments}
                            onClick={() => void handleCreateInstallments(cnt)}
                            className="saas-btn-secondary min-h-[44px] justify-center text-xs font-semibold"
                          >
                            {creatingInstallments ? 'กำลังสร้าง...' : `${cnt} งวด`}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-slate-200 py-3.5 text-center text-xs text-slate-400">
                      ชำระยอดประกันครบถ้วนแล้ว
                    </div>
                  )
                ) : (
                  <div className="space-y-2">
                    {installments.map((inst) => {
                      const todayIso = toIsoDate(new Date());
                      const isPaid = inst.status === 'paid';
                      const isOverdue = !isPaid && Boolean(inst.due_date) && inst.due_date < todayIso;
                      const isPayingThis = payingInstId === inst.id;
                      const isBusy = busyAction === `inst-${inst.id}`;
                      return (
                        <div
                          key={inst.id}
                          className={`rounded-xl border p-3 text-sm ${
                            isPaid
                              ? 'border-emerald-200/80 bg-emerald-50/40'
                              : isOverdue
                                ? 'border-rose-200 bg-rose-50/50'
                                : 'border-slate-200/90 bg-white'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-slate-900">
                                  งวดที่ {inst.inst_no}
                                </span>
                                <span className="font-bold tabular-nums text-slate-900">
                                  {money(inst.amount)} บาท
                                </span>
                                {isPaid ? (
                                  <span className="saas-badge saas-badge-emerald">ชำระแล้ว</span>
                                ) : isOverdue ? (
                                  <span className="saas-badge saas-badge-rose">เลยกำหนด</span>
                                ) : (
                                  <span className="saas-badge saas-badge-amber">รอชำระ</span>
                                )}
                              </div>
                              <div className="mt-0.5 text-xs text-slate-500">
                                ครบกำหนด {formatDateThai(inst.due_date)}
                                {isPaid && inst.paid_at ? ` · ชำระเมื่อ ${formatDateThai(inst.paid_at)}` : ''}
                              </div>
                            </div>

                            {!isPaid && !isPayingThis && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setPayingInstId(inst.id);
                                  setInstPayMethod('เงินสด');
                                  setDetailError(null);
                                }}
                                className="saas-btn-primary min-h-[44px] px-3.5 text-xs"
                              >
                                <Banknote className="h-4 w-4" />
                                รับชำระงวดนี้
                              </button>
                            )}
                          </div>

                          {!isPaid && isPayingThis && (
                            <div className="mt-3 space-y-2.5 border-t border-slate-200/80 pt-3">
                              <div className="text-xs font-medium text-slate-600">เลือกช่องทางรับชำระ</div>
                              <div className="grid grid-cols-3 gap-2" role="group" aria-label="ช่องทางรับชำระงวดประกัน">
                                {INST_PAY_METHODS.map((m) => (
                                  <button
                                    key={m.value}
                                    type="button"
                                    disabled={isBusy}
                                    aria-pressed={instPayMethod === m.value}
                                    onClick={() => setInstPayMethod(m.value)}
                                    className={`min-h-[44px] rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
                                      instPayMethod === m.value
                                        ? 'border-sky-600 bg-sky-600 text-white'
                                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    {m.label}
                                  </button>
                                ))}
                              </div>
                              <div className="flex flex-wrap justify-end gap-2">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setPayingInstId(null)}
                                  className="saas-btn-secondary min-h-[44px] px-3 text-xs"
                                >
                                  ยกเลิก
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handlePayInstallment(inst)}
                                  className="saas-btn-success min-h-[44px] px-3.5 text-xs"
                                >
                                  <CheckCircle2 className="h-4 w-4" />
                                  {isBusy ? 'กำลังบันทึก...' : `ยืนยันรับชำระ ${money(inst.amount)} บาท`}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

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

      {/* Consolidated Fleet / Corporate Billing Statement Modal */}
      <Modal
        open={statementOpen}
        onClose={() => setStatementOpen(false)}
        size="xl"
        title="ใบวางบิล / ใบแจ้งหนี้รวม"
        subtitle={`รวมบิลค้างชำระ ${selectedUnpaidBills.length} รายการ · ยอดค้างรวม ${money(selectedUnpaidTotal)} บาท`}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setStatementOpen(false)}
              className="saas-btn-secondary min-h-[44px]"
            >
              ปิด
            </button>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyStatementLine()}
                className="saas-btn-secondary min-h-[44px]"
              >
                <Copy className="h-4 w-4 text-emerald-600" />
                คัดลอกสรุปส่ง LINE
              </button>
              <button
                type="button"
                onClick={handlePrintStatement}
                className="saas-btn-primary min-h-[44px]"
              >
                <Printer className="h-4 w-4" />
                พิมพ์ใบวางบิล
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          {statementNotice && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-sm text-sky-900">
              <span>{statementNotice}</span>
              <button
                type="button"
                onClick={() => setStatementNotice(null)}
                aria-label="ปิดข้อความแจ้งเตือน"
                className="text-sky-600 hover:text-sky-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Editable Statement Header Controls */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor="fleet-statement-recipient" className="saas-label">
                เรียน / ชื่อบริษัทผู้รับวางบิล
              </label>
              <input
                id="fleet-statement-recipient"
                type="text"
                value={statementRecipient}
                onChange={(e) => setStatementRecipient(e.target.value)}
                className="saas-input"
              />
            </div>
            <div>
              <label htmlFor="fleet-statement-due" className="saas-label">
                กำหนดชำระ (ถ้ามี)
              </label>
              <ThaiDateInput
                id="fleet-statement-due"
                value={statementDueDate}
                onChange={setStatementDueDate}
                showToday
                clearable
                className="w-full"
              />
            </div>
          </div>

          {/* Printable A4 Consolidated Statement Preview */}
          <div
            id="fleet-statement-print"
            className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs sm:p-6"
          >
            {/* Shop Header + Document Title */}
            <div className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-4">
              <div className="min-w-0">
                <h3 className="text-lg font-bold text-slate-900">{statementShop.title}</h3>
                {statementShop.address && (
                  <p className="mt-0.5 text-xs text-slate-600">{statementShop.address}</p>
                )}
                {statementShop.phone && (
                  <p className="mt-0.5 text-xs text-slate-600">โทร {statementShop.phone}</p>
                )}
              </div>
              <div className="text-left sm:text-right">
                <div className="text-lg font-bold text-sky-700">ใบวางบิล / ใบแจ้งหนี้รวม</div>
                <div className="mt-1 text-xs text-slate-600">
                  วันที่ออกเอกสาร: {formatDateThai(new Date())}
                </div>
                {statementDueDate && (
                  <div className="mt-0.5 text-xs font-medium text-slate-700">
                    กำหนดชำระ: {formatDateThai(statementDueDate)}
                  </div>
                )}
              </div>
            </div>

            {/* Recipient Summary */}
            <div className="my-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-semibold text-slate-700">เรียน / ชื่อบริษัทผู้รับวางบิล: </span>
                <span className="font-medium text-slate-900">
                  {statementRecipient.trim() || '–'}
                </span>
              </div>
              <div className="whitespace-nowrap text-xs font-semibold text-slate-600">
                จำนวน {selectedUnpaidBills.length} บิล
              </div>
            </div>

            {/* Consolidated Bills Table */}
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[600px] border-collapse text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-100/80 text-slate-700">
                    <th className="w-12 px-2.5 py-2 text-center font-semibold">ลำดับ</th>
                    <th className="whitespace-nowrap px-2.5 py-2 font-semibold">เลขบิล</th>
                    <th className="whitespace-nowrap px-2.5 py-2 font-semibold">วันที่</th>
                    <th className="whitespace-nowrap px-2.5 py-2 font-semibold">ทะเบียนรถ</th>
                    <th className="px-2.5 py-2 font-semibold">รายการ</th>
                    <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">
                      ยอดค้างชำระ (บาท)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {selectedUnpaidBills.map((b, idx) => {
                    const snap = b.snapshot || {};
                    const plate = [snap.plate || '–', snap.prov || ''].filter(Boolean).join(' ');
                    const itemsText = (b.items || []).map(([lbl]) => lbl).join(', ') || '–';
                    const debt = billSplit(b).debt;
                    return (
                      <tr key={b.id}>
                        <td className="px-2.5 py-2 text-center text-slate-600 tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2 font-medium text-slate-900">
                          {receiptNumber(b)}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2 text-slate-600 tabular-nums">
                          {formatDateThai(b.bill_at)}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2 font-medium text-slate-900">
                          {plate}
                        </td>
                        <td className="px-2.5 py-2 text-slate-700">{itemsText}</td>
                        <td className="whitespace-nowrap px-2.5 py-2 text-right font-semibold text-slate-900 tabular-nums">
                          {money(debt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-300 bg-sky-50/70 font-bold text-slate-900">
                    <td colSpan={5} className="px-2.5 py-2.5 text-right">
                      ยอดค้างชำระรวมทั้งสิ้น
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2.5 text-right text-base text-sky-800 tabular-nums">
                      {money(selectedUnpaidTotal)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Baht Text + PromptPay QR */}
            <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1 text-xs sm:text-sm">
                <div className="font-semibold text-slate-800">
                  จำนวนเงิน (ตัวอักษร):{' '}
                  <span className="font-normal text-slate-700">
                    ({bahtText(selectedUnpaidTotal)})
                  </span>
                </div>
                {statementShop.promptpay && (
                  <div className="text-slate-600">
                    พร้อมเพย์: <span className="font-medium text-slate-900">{statementShop.promptpay}</span>
                  </div>
                )}
              </div>

              {statementQrSvg && (
                <div className="shrink-0 rounded-xl border border-slate-200 bg-white p-2.5 text-center">
                  <div
                    className="mx-auto h-28 w-28 [&>svg]:h-full [&>svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: statementQrSvg }}
                  />
                  <div className="mt-1.5 text-[11px] font-semibold text-slate-700">
                    สแกนชำระ PromptPay
                  </div>
                </div>
              )}
            </div>

            {/* Signature Lines */}
            <div className="mt-10 grid grid-cols-2 gap-6 pt-4 text-center text-xs text-slate-600 sm:gap-12">
              <div>
                <div className="border-t border-slate-400 pt-2 font-medium text-slate-800">
                  ผู้วางบิล
                </div>
                <div className="mt-1 text-[11px] text-slate-500">วันที่ ............................</div>
              </div>
              <div>
                <div className="border-t border-slate-400 pt-2 font-medium text-slate-800">
                  ผู้รับวางบิล
                </div>
                <div className="mt-1 text-[11px] text-slate-500">วันที่ ............................</div>
              </div>
            </div>
          </div>
        </div>
      </Modal>

      {/* Batch Settle Modal */}
      <Modal
        open={batchPayOpen}
        onClose={() => {
          if (!batchPayBusy) setBatchPayOpen(false);
        }}
        size="md"
        title="รับชำระรวมทั้งหมด"
        subtitle={`จำนวน ${selectedUnpaidBills.length} บิล · ยอดค้างรวม ${money(selectedUnpaidTotal)} บาท`}
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={batchPayBusy}
              onClick={() => setBatchPayOpen(false)}
              className="saas-btn-secondary min-h-[44px]"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={batchPayBusy || selectedUnpaidBills.length === 0}
              onClick={() => void handleConfirmBatchPay()}
              className="saas-btn-success min-h-[44px]"
            >
              <CheckCircle2 className="h-4 w-4" />
              {batchPayBusy ? 'กำลังบันทึก...' : 'ยืนยันรับชำระทั้งหมด'}
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          {batchPayError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{batchPayError}</span>
            </div>
          )}

          {/* Selected Bills Summary */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-semibold text-slate-700">
                บิลที่เลือก ({selectedUnpaidBills.length} บิล)
              </span>
              <span className="text-base font-bold text-sky-700 tabular-nums">
                {money(selectedUnpaidTotal)} บาท
              </span>
            </div>
            <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto border-t border-slate-200/80 pt-2 text-xs text-slate-600">
              {selectedUnpaidBills.map((b) => {
                const snap = b.snapshot || {};
                const plate = [snap.plate || '–', snap.prov || ''].filter(Boolean).join(' ');
                return (
                  <li key={b.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      {receiptNumber(b)} · {plate}
                    </span>
                    <span className="shrink-0 font-semibold text-slate-900 tabular-nums">
                      {money(billSplit(b).debt)} บาท
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Payment Method Tap Buttons */}
          <div>
            <div className="saas-label">ช่องทางรับชำระ</div>
            <div
              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
              role="group"
              aria-label="ช่องทางรับชำระรวม"
            >
              {BATCH_PAY_METHODS.map((m) => {
                const Icon = m.icon;
                const active = batchPayMethod === m.value;
                return (
                  <button
                    key={m.value}
                    type="button"
                    disabled={batchPayBusy}
                    aria-pressed={active}
                    onClick={() => setBatchPayMethod(m.value)}
                    className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold transition-colors ${
                      active
                        ? 'border-sky-600 bg-sky-600 text-white shadow-2xs'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{m.label}</span>
                  </button>
                );
              })}
            </div>
            {batchPayMethod === 'โอน' && (
              <p className="mt-1.5 text-xs text-amber-700">
                รายการโอนจะถูกบันทึกในสถานะรอตรวจยอดโอนเข้าบัญชี
              </p>
            )}
          </div>

          {/* Optional Note */}
          <div>
            <label htmlFor="batch-pay-note" className="saas-label">
              หมายเหตุ (ถ้ามี)
            </label>
            <input
              id="batch-pay-note"
              type="text"
              disabled={batchPayBusy}
              value={batchPayNote}
              onChange={(e) => setBatchPayNote(e.target.value)}
              className="saas-input"
            />
          </div>
        </div>
      </Modal>

      {/* Success Toast */}
      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 bottom-20 z-50 flex max-w-[calc(100vw-2rem)] items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-600 px-4 py-3 text-sm font-medium text-white shadow-lg lg:bottom-6"
        >
          <Check className="h-4 w-4 shrink-0" />
          <span className="[overflow-wrap:anywhere]">{toastMsg}</span>
          <button
            type="button"
            onClick={() => setToastMsg(null)}
            aria-label="ปิดการแจ้งเตือน"
            className="ml-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-emerald-100 hover:bg-emerald-700 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
