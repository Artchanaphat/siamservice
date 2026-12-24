import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Banknote,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  FileCheck2,
  FileText,
  Paperclip,
  Printer,
  RefreshCw,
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
import { api, friendlyErr } from '../lib/api.ts';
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
import { Modal } from '../components/Modal.tsx';
import { PaymentModal } from '../components/PaymentModal.tsx';
import { ReceiptPrintModal } from '../components/ReceiptPrint.tsx';

export interface BillsPageProps {
  user: AuthUser;
  branch: Branch | null;
  branches: Branch[];
  settings: AppSettings;
  searchQuery: string;
  initialBillId?: number | null;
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
  onCopyToNewBill,
  refreshKey,
  onDataChanged,
}: BillsPageProps) {
  const [bills, setBills] = useState<Bill[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [dateRange, setDateRange] = useState<DateRangeFilter>('30d');
  const [localSearch, setLocalSearch] = useState(searchQuery);

  // Active modals
  const [selectedBill, setSelectedBill] = useState<Bill | null>(null);
  const [payBill, setPayBill] = useState<Bill | null>(null);
  const [printBill, setPrintBill] = useState<Bill | null>(null);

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
      const q = api
        .from<Bill>('bills')
        .select('*,payments(*),dlt_jobs(*),bill_requests(*),bill_edits(*)')
        .order('bill_at', { ascending: false })
        .limit(400);

      if (branch?.id) {
        q.eq('branch_id', branch.id);
      }

      const res = await q;
      if (res.error) {
        setErrorMsg(friendlyErr(res.error));
        return;
      }
      const rows = res.data || [];
      setBills(rows);

      setSelectedBill((curr) => (curr ? rows.find((r) => r.id === curr.id) ?? curr : null));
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
        .select('*,payments(*),dlt_jobs(*),bill_requests(*),bill_edits(*)')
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
        .select('*,payments(*),dlt_jobs(*),bill_requests(*),bill_edits(*)')
        .eq('id', billId)
        .single();
      if (res.data) {
        setSelectedBill(res.data);
        setBills((prev) => prev.map((b) => (b.id === billId ? res.data! : b)));
      }
      onDataChanged();
    },
    [onDataChanged],
  );

  // Filtered list
  const filteredBills = useMemo(() => {
    const q = localSearch.trim().toLowerCase();
    const todayIso = toIsoDate(new Date());
    const cutoffMs =
      dateRange === '7d'
        ? Date.now() - 7 * 86_400_000
        : dateRange === '30d'
          ? Date.now() - 30 * 86_400_000
          : 0;

    return bills.filter((b) => {
      // Status filter
      if (statusFilter === 'open' && b.status !== 'open') return false;
      if (statusFilter === 'paid' && b.status !== 'paid') return false;
      if (statusFilter === 'void' && b.status !== 'void') return false;
      if (statusFilter === 'pending_transfer' && (b.status === 'void' || pendingTransferTotal(b) <= 0.004)) {
        return false;
      }

      // Date filter (bypass when actively searching)
      if (!q && dateRange !== 'all') {
        if (dateRange === 'today') {
          if (toIsoDate(b.bill_at) !== todayIso) return false;
        } else if (cutoffMs > 0) {
          const ts = new Date(b.bill_at).getTime();
          if (Number.isFinite(ts) && ts < cutoffMs) return false;
        }
      }

      // Text search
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
  }, [bills, statusFilter, dateRange, localSearch]);

  const counts = useMemo(() => {
    let open = 0;
    let pendingTr = 0;
    let paid = 0;
    let voided = 0;
    for (const b of bills) {
      if (b.status === 'void') {
        voided++;
        continue;
      }
      if (b.status === 'open') open++;
      if (b.status === 'paid') paid++;
      if (pendingTransferTotal(b) > 0.004) pendingTr++;
    }
    return { all: bills.length, open, pendingTr, paid, voided };
  }, [bills]);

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
      const res = await api.bills.decideAction(req.id, approve, '');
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

  const isManager = user.role === 'owner' || user.role === 'head';
  const selectedSplit = selectedBill ? billSplit(selectedBill) : null;
  const selectedBranch = selectedBill ? branchById.get(selectedBill.branch_id) ?? branch : branch;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">รายการบิลทั้งหมด</h1>
          <p className="text-xs text-slate-500">
            ตรวจสอบสถานะการชำระเงิน ยืนยันเงินโอน พิมพ์ใบเสร็จ และจัดการเอกสาร
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadBills()}
          disabled={loading}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 text-slate-500 ${loading ? 'animate-spin' : ''}`} />
          รีเฟรช
        </button>
      </div>

      {/* Filter Toolbar */}
      <div className="space-y-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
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
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                statusFilter === key
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={localSearch}
              onChange={(e) => setLocalSearch(e.target.value)}
              placeholder="ค้นหาเลขบิล, ทะเบียนรถ, ชื่อลูกค้า, เบอร์โทร..."
              className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50/50 pl-9 pr-9 text-sm focus:border-sky-500 focus:bg-white focus:outline-none"
            />
            {localSearch && (
              <button
                type="button"
                onClick={() => setLocalSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs">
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
                onClick={() => setDateRange(k)}
                className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${
                  dateRange === k ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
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
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs">
        {loading && bills.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">กำลังโหลดรายการบิล...</div>
        ) : filteredBills.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            ไม่พบบิลที่ตรงกับเงื่อนไขการค้นหา
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-slate-100 bg-slate-50/80 text-xs font-semibold text-slate-500">
                <tr>
                  <th className="px-4 py-3">เลขบิล / วันที่</th>
                  <th className="px-4 py-3">ทะเบียน / ลูกค้า</th>
                  <th className="px-4 py-3">รายการ</th>
                  <th className="px-4 py-3 text-right">ยอดสุทธิ</th>
                  <th className="px-4 py-3 text-center">สถานะ</th>
                  <th className="px-4 py-3 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredBills.map((b) => {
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
                      className="cursor-pointer transition-colors hover:bg-sky-50/40"
                    >
                      <td className="px-4 py-3 align-top">
                        <div className="font-semibold text-slate-900">{receiptNumber(b)}</div>
                        <div className="text-xs text-slate-500">
                          {formatDateThai(b.bill_at)} {formatTimeHM(b.bill_at)}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="font-semibold text-slate-900">
                          {snap.plate || '–'} {snap.prov || ''}
                        </div>
                        <div className="text-xs text-slate-500">
                          {(snap.prefix || 'คุณ') + (snap.name || '-')}
                          {snap.tel ? ` · ${snap.tel}` : ''}
                        </div>
                      </td>
                      <td className="max-w-[220px] px-4 py-3 align-top text-xs text-slate-600">
                        <div className="truncate">
                          {itemsSummary || '–'}
                          {moreCount > 0 ? ` +${moreCount}` : ''}
                        </div>
                        {b.delivered_at && (
                          <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                            <FileCheck2 className="h-3 w-3" />
                            ส่งมอบแล้ว
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right align-top">
                        <div className="font-bold tabular-nums text-slate-900">
                          {money(split.netTotal)}
                        </div>
                        {b.status !== 'void' && split.debt > 0.004 && (
                          <div className="text-xs font-medium tabular-nums text-rose-600">
                            ค้าง {money(split.debt)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center align-top">
                        {b.status === 'void' ? (
                          <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-500">
                            ยกเลิก
                          </span>
                        ) : split.pendingTransfer > 0.004 ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                            <Clock className="h-3 w-3" />
                            รอตรวจโอน
                          </span>
                        ) : split.debt > 0.004 ? (
                          <span className="inline-flex rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-700">
                            ค้างชำระ
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                            ชำระแล้ว
                          </span>
                        )}
                      </td>
                      <td
                        className="px-4 py-3 text-right align-top"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          {b.status !== 'void' && split.debt > 0.004 && (
                            <button
                              type="button"
                              onClick={() => setPayBill(b)}
                              title="รับชำระเพิ่ม"
                              className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                            >
                              รับเงิน
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setPrintBill(b)}
                            title="พิมพ์ใบเสร็จ A4"
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                          >
                            <Printer className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedBill(b)}
                            title="ดูรายละเอียด"
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                          >
                            <Eye className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Bill Detail Modal */}
      <Modal
        open={Boolean(selectedBill)}
        onClose={() => setSelectedBill(null)}
        size="xl"
        title={
          selectedBill ? (
            <div className="flex flex-wrap items-center gap-2">
              <span>บิลเลขที่ {receiptNumber(selectedBill)}</span>
              {selectedBill.status === 'void' ? (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-500">
                  ยกเลิกแล้ว
                </span>
              ) : selectedSplit && selectedSplit.debt > 0.004 ? (
                <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-700">
                  ค้างชำระ {money(selectedSplit.debt)} ฿
                </span>
              ) : (
                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                  ชำระครบแล้ว
                </span>
              )}
              {selectedBill.delivered_at && (
                <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-800">
                  ส่งมอบเอกสารแล้ว
                </span>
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
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-sky-700"
                >
                  <Banknote className="h-4 w-4" />
                  รับชำระเพิ่ม
                </button>
              )}

              <button
                type="button"
                onClick={() => setPrintBill(selectedBill)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Printer className="h-4 w-4 text-sky-600" />
                พิมพ์ใบเสร็จ A4
              </button>

              <button
                type="button"
                onClick={() => {
                  const target = selectedBill;
                  setSelectedBill(null);
                  onCopyToNewBill(target);
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Copy className="h-4 w-4 text-indigo-600" />
                เปิดบิลใหม่ (Copy ข้อมูล)
              </button>

              {selectedBill.status !== 'void' && (
                <button
                  type="button"
                  disabled={busyAction === 'deliver'}
                  onClick={handleToggleDelivered}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold disabled:opacity-50 ${
                    selectedBill.delivered_at
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <FileCheck2 className="h-4 w-4" />
                  {selectedBill.delivered_at ? 'ยกเลิกสถานะส่งมอบ' : 'บันทึกส่งมอบเอกสารแล้ว'}
                </button>
              )}
            </div>

            {/* Customer & Vehicle Snapshot */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-sm">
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

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-sm">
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
            <div className="overflow-hidden rounded-xl border border-slate-200/80">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-500">
                  <tr>
                    <th className="px-3.5 py-2.5 text-left">รายการ</th>
                    <th className="px-3.5 py-2.5 text-right">จำนวนเงิน (บาท)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(selectedBill.items || []).map(([lbl, amt], i) => (
                    <tr key={`${lbl}-${i}`}>
                      <td className="px-3.5 py-2 text-slate-700">{lbl}</td>
                      <td className="px-3.5 py-2 text-right font-medium tabular-nums text-slate-900">
                        {money(amt)}
                      </td>
                    </tr>
                  ))}
                  {selectedBill.discount > 0 && (
                    <tr>
                      <td className="px-3.5 py-2 text-rose-600">ส่วนลด</td>
                      <td className="px-3.5 py-2 text-right font-medium tabular-nums text-rose-600">
                        -{money(selectedBill.discount)}
                      </td>
                    </tr>
                  )}
                  {selectedBill.refund_total > 0 && (
                    <tr>
                      <td className="px-3.5 py-2 text-amber-700">คืนเงิน / ปรับลดยอด</td>
                      <td className="px-3.5 py-2 text-right font-medium tabular-nums text-amber-700">
                        -{money(selectedBill.refund_total)}
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot className="border-t border-slate-200 bg-slate-50/70 font-semibold">
                  <tr>
                    <td className="px-3.5 py-2.5 text-slate-700">รวมสุทธิ</td>
                    <td className="px-3.5 py-2.5 text-right text-base tabular-nums text-sky-700">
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
                        className={`rounded-xl border p-3 text-sm ${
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
                              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                                {p.kind === 'refund' ? `คืนเงิน (${p.method})` : p.method}
                              </span>
                              {isRejected ? (
                                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                                  ปฏิเสธแล้ว ({p.reject_reason || '-'})
                                </span>
                              ) : pending ? (
                                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                                  รอตรวจเงินโอน
                                </span>
                              ) : (
                                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                                  ยืนยันแล้ว
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500">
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
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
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
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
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
                              className="h-9 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-xs"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setRejectingPayId(null)}
                              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600"
                            >
                              ยกเลิก
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleRejectPayment(p)}
                              className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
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
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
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
                      <div className="truncate px-2.5 py-1.5 text-[11px] font-medium text-slate-700 group-hover:text-sky-700">
                        {f.file_name}
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </div>

            {/* Void / Refund Request & Approval */}
            <div className="space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  คำขอยกเลิกบิล / คืนเงิน
                </h3>
                {selectedBill.status !== 'void' && !reqFormKind && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setReqFormKind('refund');
                        setReqAmount('');
                        setReqReason('');
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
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
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      ขอยกเลิกบิล
                    </button>
                  </div>
                )}
              </div>

              {reqFormKind && (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-xs font-semibold text-slate-800">
                    {reqFormKind === 'void' ? 'ส่งคำขอยกเลิกบิล' : 'ส่งคำขอคืนเงินลูกค้า'}
                  </div>
                  {reqFormKind === 'refund' && (
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block text-xs text-slate-600">จำนวนเงินคืน (บาท)</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={reqAmount}
                          onChange={(e) => setReqAmount(e.target.value)}
                          placeholder="0.00"
                          className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-right text-sm tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-slate-600">ช่องทางคืนเงิน</label>
                        <select
                          value={reqMethod}
                          onChange={(e) => setReqMethod(e.target.value)}
                          className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm"
                        >
                          <option value="เงินสด">เงินสด</option>
                          <option value="โอน">โอน</option>
                        </select>
                      </div>
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-xs text-slate-600">เหตุผล</label>
                    <input
                      type="text"
                      value={reqReason}
                      onChange={(e) => setReqReason(e.target.value)}
                      placeholder="ระบุเหตุผลที่ชัดเจน"
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setReqFormKind(null)}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600"
                    >
                      ยกเลิก
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === 'req-submit'}
                      onClick={handleSubmitRequest}
                      className="rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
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
                              className={`rounded-full px-2 py-0.5 text-[11px] ${
                                req.status === 'approved'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : req.status === 'rejected'
                                    ? 'bg-rose-100 text-rose-700'
                                    : 'bg-amber-100 text-amber-800'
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

                        {req.status === 'pending' && isManager && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDecideRequest(req, true)}
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              อนุมัติ
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDecideRequest(req, false)}
                              className="rounded-lg border border-rose-200 bg-white px-3 py-1.5 font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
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
