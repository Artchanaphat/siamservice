import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import {
  AlertTriangle,
  Banknote,
  Calculator,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Crown,
  Download,
  FileText,
  Landmark,
  Plus,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  AuthUser,
  Bill,
  BillFile,
  Branch,
  CashClose,
  CashIn,
  CashOut,
  CloseAck,
  ExpRequest,
  Expense,
  Payment,
  Remit,
  StaffMember,
} from '../lib/types.ts';
import { api, clearQueryCache, friendlyErr } from '../lib/api.ts';
import { activeStaff, closeDay, ownerOverview } from '../lib/queries.ts';
import { downloadCsv } from '../lib/csv.ts';
import {
  formatDateThai,
  formatDateTimeThai,
  formatTimeHM,
  money,
  round2,
  toIsoDate,
} from '../lib/format.ts';
import { closeChanged, keepTyped, lastFloats, needsCount } from '../lib/daily.ts';
import type { CloseRow, LiveRow } from '../lib/owner-check.ts';
import { ConfirmModal, Modal } from '../components/Modal.tsx';
import { OwnerDayCheck, type PendingTransfer } from '../components/OwnerDayCheck.tsx';
import { RefreshNote } from '../components/RefreshNote.tsx';
import { ThaiDateInput } from '../components/ThaiDateInput.tsx';

export type FinanceTab = 'close' | 'expense' | 'remit' | 'owner';

export interface FinancePageProps {
  user: AuthUser;
  branch: Branch | null;
  branches: Branch[];
  settings: AppSettings;
  activeTab: FinanceTab;
  onTabChange: (tab: FinanceTab) => void;
  refreshKey: number;
  onDataChanged: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

interface DrawerBreakdownItem {
  key: string;
  label: string;
  sub?: string;
  amount: number;
}

interface StaffDrawerDraft {
  staffName: string;
  cash: number;
  transfer: number;
  card: number;
  other: number;
  cashOut: number;
  /** เงินสดที่คืนลูกค้าจากลิ้นชักนี้ (หักอยู่ใน cash แล้ว) */
  cashRefund: number;
  cashItems: DrawerBreakdownItem[];
  outItems: DrawerBreakdownItem[];
  floatCash: string;
  countedCash: string;
  note: string;
  closedRow: CashClose | null;
  /** เงินสดเข้าออกเพิ่มหลังปิดยอด ต้องนับใหม่ */
  changed?: boolean;
  /** สาขาและวันที่ของยอดที่พิมพ์ค้างไว้และยังไม่บันทึก */
  typedFor?: string;
}

interface OwnerBranchOverview {
  id: number;
  code: string;
  name: string;
  today: {
    car: number;
    moto: number;
    bills: number;
    bill_sum: number;
    insp: number;
    cash: number;
    tr: number;
    card: number;
    other: number;
    pend_n: number;
    pend_sum: number;
    q_all: number;
    q_wait: number;
    docs_wait: number;
  };
  close: {
    staff_n: number;
    close_n: number;
    counted_n: number;
    diff: number;
    float: number;
    cash_out: number;
    sum: number;
    rows: CloseRow[];
    live?: LiveRow[];
    ack: { by: string; note: string; at: string } | null;
  };
  out: {
    exp: number;
    exp_n: number;
    remit: number;
    owner: number;
    bank: number;
    advance: number;
    other: number;
    drawer: number;
  };
  mtd: {
    bills: number;
    cars: number;
    total: number;
    pass: number;
    expense: number;
    recv: number;
  };
  prev: {
    bills: number;
    total: number;
    expense: number;
    recv: number;
  };
  todo: {
    transfers: PendingTransfer[];
    bill_reqs: Array<{ id: number; kind: string; amt: number }>;
    exp_reqs: Array<{ id: number; cat: string; amt: number }>;
    unclosed: string[];
  };
  follow: {
    debt: number;
    debt_n: number;
    dlt_late: number;
    dlt_wait: number;
    adv: number;
    adv_n: number;
    remit_paid_mtd: number;
  };
}

export interface OwnerOverviewData {
  day: string;
  prev_from: string;
  prev_to: string;
  branches: OwnerBranchOverview[];
}

const PAID_FROM_LABELS: Record<string, string> = {
  drawer: 'เงินสดในลิ้นชัก',
  bank: 'โอนจากบัญชีร้าน',
  owner: 'เจ้าของจ่ายเอง',
};

const REMIT_KIND_LABELS: Record<Remit['kind'], string> = {
  tax: 'ภาษีขนส่ง',
  prb: 'พ.ร.บ.',
  ins: 'ประกันภัย',
  other: 'อื่นๆ',
};

const CASHOUT_KIND_LABELS: Record<CashOut['kind'], string> = {
  owner: 'เจ้าของเก็บเงินสด',
  bank: 'นำฝากธนาคาร',
  advance: 'พนักงานเบิกล่วงหน้า',
  other: 'อื่นๆ',
};

const CASHIN_KIND_LABELS: Record<CashIn['kind'], string> = {
  float: 'เติมเงินทอน',
  owner: 'เจ้าของเติมเงิน',
  transfer: 'โอนจากอีกสาขา',
  commission: 'ค่าคอมประกันเข้าจริง',
  advance_return: 'คืนเงินเบิกล่วงหน้า',
  other: 'อื่นๆ',
};

const CASHIN_KINDS: CashIn['kind'][] = [
  'float',
  'owner',
  'transfer',
  'commission',
  'advance_return',
  'other',
];

const PAID_TO_LABELS: Record<CashIn['paid_to'], string> = {
  drawer: 'ลิ้นชักเงินสด',
  bank: 'บัญชีธนาคารร้าน',
};

interface DenomCounts {
  b1000: string;
  b500: string;
  b100: string;
  b50: string;
  b20: string;
  coins: string;
}

const EMPTY_DENOMS: DenomCounts = {
  b1000: '',
  b500: '',
  b100: '',
  b50: '',
  b20: '',
  coins: '',
};

const DENOM_FIELDS: Array<{ key: keyof DenomCounts; label: string; isCoins?: boolean }> = [
  { key: 'b1000', label: '1,000' },
  { key: 'b500', label: '500' },
  { key: 'b100', label: '100' },
  { key: 'b50', label: '50' },
  { key: 'b20', label: '20' },
  { key: 'coins', label: 'เหรียญ (บาท)', isCoins: true },
];

export function FinancePage({
  user,
  branch,
  settings,
  activeTab,
  onTabChange,
  refreshKey,
  onDataChanged,
  onNotify,
}: FinancePageProps) {
  const isOwner = user.role === 'owner';
  const isMgr = user.role === 'owner' || user.role === 'head';
  const todayIso = useMemo(() => toIsoDate(new Date()), []);
  const monthStartIso = useMemo(() => `${todayIso.slice(0, 8)}01`, [todayIso]);

  // Shared staff list for branch (for drawer_staff selector)
  const [branchStaff, setBranchStaff] = useState<StaffMember[]>([]);

  // --- TAB 1: DAILY CLOSE ---
  const [closeDate, setCloseDate] = useState(todayIso);
  const [closeLoading, setCloseLoading] = useState(false);
  const [drawerDrafts, setDrawerDrafts] = useState<StaffDrawerDraft[]>([]);
  const [pendingTransfers, setPendingTransfers] = useState<Payment[]>([]);
  const [pendingBillMap, setPendingBillMap] = useState<
    Record<number, Pick<Bill, 'id' | 'bill_no' | 'snapshot'>>
  >({});
  const [pendingFilesByBill, setPendingFilesByBill] = useState<Record<number, BillFile[]>>({});
  const [transferSlips, setTransferSlips] = useState<Record<number, BillFile[]>>({});
  const [loadingSlipId, setLoadingSlipId] = useState<number | null>(null);
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [verifyingTransferId, setVerifyingTransferId] = useState<number | null>(null);
  const [rejectingTransferId, setRejectingTransferId] = useState<number | null>(null);
  const [rejectTransferReason, setRejectTransferReason] = useState('ไม่พบยอดเงินเข้าบัญชี');
  const [closeAck, setCloseAck] = useState<CloseAck | null>(null);
  /** ลิ้นชักที่ปิดแล้วแต่กดเปิดดูหรือแก้อยู่ (สาขา|วันที่|ชื่อ) */
  const [openClosed, setOpenClosed] = useState<string[]>([]);
  /** รายละเอียดเงินสดรับ/จ่ายจากลิ้นชักที่กดกางดูอยู่ */
  const [expandedBreakdown, setExpandedBreakdown] = useState<Record<string, boolean>>({});
  const toggleBreakdown = (key: string) =>
    setExpandedBreakdown((prev) => ({ ...prev, [key]: !prev[key] }));
  const [savingStaff, setSavingStaff] = useState<string | null>(null);
  const [extraStaffName, setExtraStaffName] = useState('');
  const [denomOpen, setDenomOpen] = useState<Record<string, boolean>>({});
  const [denomByStaff, setDenomByStaff] = useState<Record<string, DenomCounts>>({});

  // --- TAB 2: EXPENSE & REQUESTS ---
  const [expFrom, setExpFrom] = useState(monthStartIso);
  const [expTo, setExpTo] = useState(todayIso);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [expRequests, setExpRequests] = useState<ExpRequest[]>([]);
  const [expLoading, setExpLoading] = useState(false);
  const [expModalOpen, setExpModalOpen] = useState(false);
  /** รายการเงินที่กำลังจะลบ ต้องยืนยันก่อนเสมอ */
  const [deleting, setDeleting] = useState<{ text: string; run: () => Promise<void> } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  /** กันกดบันทึกซ้ำก่อนที่ปุ่มจะถูกปิด */
  const busyRef = useRef(false);
  const once = async (run: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      await run();
    } finally {
      busyRef.current = false;
    }
  };
  const [expForm, setExpForm] = useState({
    date: todayIso,
    category: '',
    amount: '',
    paid_from: 'drawer',
    drawer_staff: user.name,
    vendor: '',
    receipt_no: '',
    wht_rate: 0,
    note: '',
  });
  const [savingExp, setSavingExp] = useState(false);
  const [decideModal, setDecideModal] = useState<{
    req: ExpRequest;
    approve: boolean;
    paidFrom: 'drawer' | 'bank' | 'owner';
    drawerStaff: string;
    note: string;
  } | null>(null);
  const [decidingExp, setDecidingExp] = useState(false);

  // --- TAB 3: REMITS & CASH OUTS ---
  const [remitFrom, setRemitFrom] = useState(monthStartIso);
  const [remitTo, setRemitTo] = useState(todayIso);
  const [remits, setRemits] = useState<Remit[]>([]);
  const [cashOuts, setCashOuts] = useState<CashOut[]>([]);
  const [cashIns, setCashIns] = useState<CashIn[]>([]);
  const [remitLoading, setRemitLoading] = useState(false);
  const [remitFormOpen, setRemitFormOpen] = useState(false);
  const [cashOutFormOpen, setCashOutFormOpen] = useState(false);
  const [cashInFormOpen, setCashInFormOpen] = useState(false);
  const [remitForm, setRemitForm] = useState({
    date: todayIso,
    kind: 'tax' as Remit['kind'],
    payee: '',
    amount: '',
    method: 'drawer',
    drawer_staff: user.name,
    note: '',
  });
  const [cashOutForm, setCashOutForm] = useState({
    date: todayIso,
    kind: 'owner' as CashOut['kind'],
    person: '',
    amount: '',
    paid_from: 'drawer',
    drawer_staff: user.name,
    note: '',
  });
  const [cashInForm, setCashInForm] = useState({
    date: todayIso,
    kind: 'float' as CashIn['kind'],
    person: '',
    amount: '',
    paid_to: 'drawer' as CashIn['paid_to'],
    drawer_staff: user.name,
    note: '',
  });
  const [savingRemit, setSavingRemit] = useState(false);

  // --- TAB 4: OWNER OVERVIEW ---
  const [prevFloats, setPrevFloats] = useState<ReturnType<typeof lastFloats>>(() => new Map());
  const [ownerDate, setOwnerDate] = useState(todayIso);
  const [ownerData, setOwnerData] = useState<OwnerOverviewData | null>(null);
  const [ownerLoading, setOwnerLoading] = useState(false);

  // Load branch staff names for drawer dropdowns
  useEffect(() => {
    if (!branch) return;
    void activeStaff().then((res) => {
        if (!res.error && res.data) {
          setBranchStaff(
            res.data.filter(
              (s) => s.perm !== 'acct' && (s.branch_id === branch.id || s.role === 'owner'),
            ),
          );
        }
      });
  }, [branch]);

  const staffNameOptions = useMemo(() => {
    const set = new Set<string>();
    if (user.name) set.add(user.name);
    for (const s of branchStaff) {
      if (s.full_name) set.add(s.full_name);
    }
    return [...set];
  }, [branchStaff, user.name]);

  // --- LOADERS ---
  const loadCloseData = useCallback(async () => {
    if (!branch) return;
    setCloseLoading(true);
    try {
      const [payRes, ccRes, ackRes, expRes, remRes, outRes, prevRes] = await Promise.all(
        closeDay(branch.id, closeDate),
      );
      const floats = lastFloats(prevRes.data || []);
      setPrevFloats(floats);

      const pays = payRes.data || [];
      const pend = pays.filter((p) => p.kind === 'pay' && !p.verified && !p.rejected);
      setPendingTransfers(pend);
      setTransferSlips({});
      if (pend.length > 0) {
        const pendBillIds = [...new Set(pend.map((p) => p.bill_id).filter(Boolean))];
        if (pendBillIds.length > 0) {
          const [billsRes, filesRes] = await Promise.all([
            api
              .from<Pick<Bill, 'id' | 'bill_no' | 'snapshot'>>('bills')
              .select('id,bill_no,snapshot')
              .in('id', pendBillIds),
            api.from<BillFile>('bill_files').select('*').in('bill_id', pendBillIds),
          ]);
          const nextBillMap: Record<number, Pick<Bill, 'id' | 'bill_no' | 'snapshot'>> = {};
          if (!billsRes.error && billsRes.data) {
            for (const b of billsRes.data) nextBillMap[b.id] = b;
          }
          setPendingBillMap(nextBillMap);
          const nextFilesMap: Record<number, BillFile[]> = {};
          if (!filesRes.error && filesRes.data) {
            for (const f of filesRes.data) {
              const list = nextFilesMap[f.bill_id] || [];
              list.push(f);
              nextFilesMap[f.bill_id] = list;
            }
          }
          setPendingFilesByBill(nextFilesMap);
        } else {
          setPendingBillMap({});
          setPendingFilesByBill({});
        }
      } else {
        setPendingBillMap({});
        setPendingFilesByBill({});
      }
      setCloseAck(ackRes.data || null);

      const verifiedPays = pays.filter((p) => p.kind === 'refund' || Boolean(p.verified));
      const closes = ccRes.data || [];
      const closeMap = new Map<string, CashClose>();
      for (const c of closes) closeMap.set(c.staff_name, c);

      // Compute drawer outflows per staff
      const outByStaff = new Map<string, number>();
      const outItemsByStaff = new Map<string, DrawerBreakdownItem[]>();
      const addOut = (staff: string, amt: number, item: DrawerBreakdownItem) => {
        const k = (staff || '').trim() || 'ไม่ระบุ';
        outByStaff.set(k, round2((outByStaff.get(k) || 0) + (Number(amt) || 0)));
        const list = outItemsByStaff.get(k) || [];
        list.push(item);
        outItemsByStaff.set(k, list);
      };
      for (const e of expRes.data || []) {
        addOut(e.drawer_staff, e.amount, {
          key: `exp-${e.id}`,
          label: `รายจ่าย: ${e.category}`,
          sub: [e.created_at ? `${formatTimeHM(e.created_at)} น.` : '', (e.note || '').trim()]
            .filter(Boolean)
            .join(' · '),
          amount: Number(e.amount) || 0,
        });
      }
      for (const r of remRes.data || []) {
        addOut(r.drawer_staff, r.amount, {
          key: `rem-${r.id}`,
          label: `นำส่ง (${REMIT_KIND_LABELS[r.kind] || r.kind})${r.payee ? `: ${r.payee}` : ''}`,
          sub: [r.created_at ? `${formatTimeHM(r.created_at)} น.` : '', (r.note || '').trim()]
            .filter(Boolean)
            .join(' · '),
          amount: Number(r.amount) || 0,
        });
      }
      for (const o of outRes.data || []) {
        addOut(o.drawer_staff, o.amount, {
          key: `out-${o.id}`,
          label: `${CASHOUT_KIND_LABELS[o.kind] || o.kind}${o.person ? `: ${o.person}` : ''}`,
          sub: [o.created_at ? `${formatTimeHM(o.created_at)} น.` : '', (o.note || '').trim()]
            .filter(Boolean)
            .join(' · '),
          amount: Number(o.amount) || 0,
        });
      }

      // Group verified payments by staff_name (matches backend hook exact logic)
      const payByStaff = new Map<
        string,
        { cash: number; transfer: number; card: number; other: number; refund: number }
      >();
      const cashItemsByStaff = new Map<string, DrawerBreakdownItem[]>();
      for (const p of verifiedPays) {
        const staff = (p.by_name || '').trim() || 'ไม่ระบุ';
        const cur = payByStaff.get(staff) || { cash: 0, transfer: 0, card: 0, other: 0, refund: 0 };
        const amt = p.kind === 'refund' ? -Math.abs(Number(p.amount) || 0) : Number(p.amount) || 0;
        const m = p.method || '';
        if (/สด/.test(m)) {
          cur.cash = round2(cur.cash + amt);
          if (p.kind === 'refund') cur.refund = round2(cur.refund - amt);
          const list = cashItemsByStaff.get(staff) || [];
          list.push({
            key: `pay-${p.id}`,
            label: p.kind === 'refund' ? `คืนเงิน บิล #${p.bill_id}` : `บิล #${p.bill_id}`,
            sub: [p.paid_at ? `${formatTimeHM(p.paid_at)} น.` : '', (p.note || '').trim()]
              .filter(Boolean)
              .join(' · '),
            amount: amt,
          });
          cashItemsByStaff.set(staff, list);
        }
        else if (/โอน/.test(m)) cur.transfer = round2(cur.transfer + amt);
        else if (/บัตร/.test(m)) cur.card = round2(cur.card + amt);
        else cur.other = round2(cur.other + amt);
        payByStaff.set(staff, cur);
      }

      const staffNames = new Set<string>([
        ...payByStaff.keys(),
        ...closeMap.keys(),
        ...outByStaff.keys(),
      ]);
      // พนักงานต้องเห็นลิ้นชักของตัวเองเสมอ แม้วันนี้ยังไม่ได้รับเงินสด
      if ((staffNames.size === 0 || !isMgr) && user.name) {
        staffNames.add(user.name);
      }

      const drafts: StaffDrawerDraft[] = [...staffNames].sort((x, y) => Number(y === user.name) - Number(x === user.name) || x.localeCompare(y)).map((staffName) => {
        const p = payByStaff.get(staffName) || { cash: 0, transfer: 0, card: 0, other: 0, refund: 0 };
        const closed = closeMap.get(staffName) || null;
        const outAmt = outByStaff.get(staffName) || 0;
        const changed = Boolean(closed) && closeChanged(closed!, p.cash, outAmt);
        return {
          staffName,
          cash: p.cash,
          transfer: p.transfer,
          card: p.card,
          other: p.other,
          cashOut: outAmt,
          cashRefund: p.refund,
          cashItems: cashItemsByStaff.get(staffName) || [],
          outItems: outItemsByStaff.get(staffName) || [],
          floatCash: closed
            ? String(closed.float_cash ?? 0)
            : String(floats.get(staffName)?.amount ?? 0),
          countedCash:
            // ยอดเปลี่ยนหลังปิด ตัวเลขที่นับไว้เดิมใช้ไม่ได้แล้ว
            closed && !changed && closed.counted_cash != null ? String(closed.counted_cash) : '',
          note: closed?.note || '',
          closedRow: closed,
          changed,
        };
      });
      setDrawerDrafts((prev) => keepTyped(prev, drafts, `${branch.id}|${closeDate}`));
    } catch (err) {
      onNotify(friendlyErr(err, 'โหลดข้อมูลปิดยอดไม่สำเร็จ'), 'error');
    } finally {
      setCloseLoading(false);
    }
  }, [branch, closeDate, user.name, isMgr, onNotify]);

  const loadExpenses = useCallback(async () => {
    if (!branch) return;
    setExpLoading(true);
    try {
      const [expRes, reqRes] = await Promise.all([
        api
          .from<Expense>('expenses')
          .select('*')
          .eq('branch_id', branch.id)
          .gte('exp_date', expFrom)
          .lte('exp_date', expTo)
          .order('exp_date', { ascending: false })
          .limit(300),
        api
          .from<ExpRequest>('exp_requests')
          .select('*')
          .eq('branch_id', branch.id)
          .order('created_at', { ascending: false })
          .limit(100),
      ]);
      if (expRes.error) throw new Error(expRes.error.message);
      if (reqRes.error) throw new Error(reqRes.error.message);
      setExpenses(expRes.data || []);
      setExpRequests(reqRes.data || []);
    } catch (err) {
      onNotify(friendlyErr(err, 'โหลดข้อมูลรายจ่ายไม่สำเร็จ'), 'error');
    } finally {
      setExpLoading(false);
    }
  }, [branch, expFrom, expTo, onNotify]);

  const loadRemits = useCallback(async () => {
    if (!branch) return;
    setRemitLoading(true);
    try {
      const [rRes, oRes, iRes] = await Promise.all([
        api
          .from<Remit>('remits')
          .select('*')
          .eq('branch_id', branch.id)
          .gte('remit_date', remitFrom)
          .lte('remit_date', remitTo)
          .order('remit_date', { ascending: false })
          .limit(200),
        api
          .from<CashOut>('cash_outs')
          .select('*')
          .eq('branch_id', branch.id)
          .gte('out_date', remitFrom)
          .lte('out_date', remitTo)
          .order('out_date', { ascending: false })
          .limit(200),
        api
          .from<CashIn>('cash_ins')
          .select('*')
          .eq('branch_id', branch.id)
          .gte('in_date', remitFrom)
          .lte('in_date', remitTo)
          .order('in_date', { ascending: false })
          .limit(200),
      ]);
      if (rRes.error) throw new Error(rRes.error.message);
      if (oRes.error) throw new Error(oRes.error.message);
      if (iRes.error) throw new Error(iRes.error.message);
      setRemits(rRes.data || []);
      setCashOuts(oRes.data || []);
      setCashIns(iRes.data || []);
    } catch (err) {
      onNotify(friendlyErr(err, 'โหลดข้อมูลส่งเงิน/เบิกเงินสดไม่สำเร็จ'), 'error');
    } finally {
      setRemitLoading(false);
    }
  }, [branch, remitFrom, remitTo, onNotify]);

  const loadOwnerOverview = useCallback(async () => {
    if (!isOwner) return;
    setOwnerLoading(true);
    try {
      const res = await ownerOverview(ownerDate, settings.passthru);
      if (res.error) throw new Error(res.error.message);
      setOwnerData(res.data || null);
    } catch (err) {
      onNotify(friendlyErr(err, 'โหลดหน้าตรวจเงินไม่สำเร็จ'), 'error');
    } finally {
      setOwnerLoading(false);
    }
  }, [isOwner, ownerDate, settings.passthru, onNotify]);

  useEffect(() => {
    if (activeTab === 'remit' && !isMgr) {
      onTabChange('close');
      return;
    }
    if (activeTab === 'close') void loadCloseData();
    else if (activeTab === 'expense') void loadExpenses();
    else if (activeTab === 'remit' && isMgr) void loadRemits();
    else if (activeTab === 'owner' && isOwner) void loadOwnerOverview();
  }, [activeTab, isMgr, isOwner, loadCloseData, loadExpenses, loadRemits, loadOwnerOverview, onTabChange, refreshKey]);

  // --- ACTIONS: CLOSE ---
  const handleSaveClose = async (draft: StaffDrawerDraft) => {
    if (!branch) return;
    if (!isMgr && draft.staffName !== user.name) {
      onNotify('พนักงานปิดยอดได้เฉพาะลิ้นชักของตัวเอง', 'error');
      return;
    }
    const expected = round2(draft.cash + (Number(draft.floatCash) || 0) - draft.cashOut);
    if (needsCount(expected, draft.countedCash)) {
      onNotify('กรุณานับเงินสดในลิ้นชักแล้วกรอกยอดที่นับได้ก่อน', 'error');
      document.getElementById(`counted-${draft.staffName}`)?.focus();
      return;
    }
    const counted = draft.countedCash.trim() === '' ? null : Number(draft.countedCash);
    if (counted !== null && Number.isNaN(counted)) {
      onNotify('กรุณากรอกยอดเงินสดที่นับได้เป็นตัวเลข', 'error');
      return;
    }
    if (counted !== null && Math.abs(counted - expected) > 0.004 && !draft.note.trim()) {
      onNotify('ยอดเงินสดไม่ตรง กรุณากรอกหมายเหตุแจ้งสาเหตุก่อนปิดยอด', 'error');
      document.getElementById(`note-${draft.staffName}`)?.focus();
      return;
    }
    setSavingStaff(draft.staffName);
    try {
      const floatVal = Number(draft.floatCash) || 0;
      const res = await api.from('cash_closes').upsert(
        {
          branch_id: branch.id,
          close_date: closeDate,
          staff_name: draft.staffName,
          float_cash: floatVal,
          counted_cash: counted,
          note: draft.note.trim(),
          closed_by_name: user.name,
        },
        { onConflict: 'branch_id,close_date,staff_name' },
      );
      if (res.error) throw new Error(res.error.message);
      setDrawerDrafts((prev) =>
        prev.map((d) => (d.staffName === draft.staffName ? { ...d, typedFor: undefined } : d)),
      );
      setOpenClosed((prev) => prev.filter((k) => k !== `${branch.id}|${closeDate}|${draft.staffName}`));
      onNotify(`บันทึกปิดยอดของ ${draft.staffName} เรียบร้อย`, 'success');
      onDataChanged();
      void loadCloseData();
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกปิดยอดไม่สำเร็จ'), 'error');
    } finally {
      setSavingStaff(null);
    }
  };

  const handleToggleTransferSlips = async (p: Payment) => {
    if (transferSlips[p.id]) {
      setTransferSlips(({ [p.id]: _closed, ...rest }) => rest);
      return;
    }
    const files = pendingFilesByBill[p.bill_id] || [];
    if (files.length === 0) return;
    setLoadingSlipId(p.id);
    try {
      const signed = await api.files.signMany('bill-files', files.map((f) => f.path));
      if (signed.error) throw new Error(signed.error.message);
      const urls = new Map((signed.data || []).map((s) => [s.path, s.signedUrl]));
      setTransferSlips((cur) => ({
        ...cur,
        [p.id]: files.map((f) => ({ ...f, url: urls.get(f.path) || '' })),
      }));
    } catch (err) {
      onNotify(friendlyErr(err, 'เปิดสลิปไม่สำเร็จ'), 'error');
    } finally {
      setLoadingSlipId(null);
    }
  };

  const handleVerifyCloseTransfer = async (p: Payment) => {
    setVerifyingTransferId(p.id);
    try {
      const res = await api.bills.verifyPayment(p.id);
      if (res.error) throw new Error(res.error.message);
      onNotify(`ยืนยันยอดโอน ${money(p.amount)} บาท เรียบร้อย`, 'success');
      if (pendingTransfers.length <= 1) {
        setTransferModalOpen(false);
      }
      onDataChanged();
      void loadCloseData();
    } catch (err) {
      onNotify(friendlyErr(err, 'ยืนยันเงินโอนไม่สำเร็จ'), 'error');
    } finally {
      setVerifyingTransferId(null);
    }
  };

  const handleRejectCloseTransfer = async (p: Payment) => {
    const reason = rejectTransferReason.trim();
    if (!reason) {
      onNotify('กรุณาระบุเหตุผลที่ปฏิเสธยอดโอน', 'error');
      return;
    }
    setVerifyingTransferId(p.id);
    try {
      const res = await api.bills.rejectPayment(p.id, reason);
      if (res.error) throw new Error(res.error.message);
      setRejectingTransferId(null);
      onNotify('บันทึกปฏิเสธยอดโอนเรียบร้อย', 'success');
      if (pendingTransfers.length <= 1) {
        setTransferModalOpen(false);
      }
      onDataChanged();
      void loadCloseData();
    } catch (err) {
      onNotify(friendlyErr(err, 'ปฏิเสธยอดโอนไม่สำเร็จ'), 'error');
    } finally {
      setVerifyingTransferId(null);
    }
  };

  const handleAddStaffDrawer = () => {
    const name = extraStaffName.trim();
    if (!name) return;
    if (drawerDrafts.some((d) => d.staffName === name)) {
      onNotify('มีรายชื่อพนักงานนี้อยู่แล้ว', 'info');
      return;
    }
    setDrawerDrafts((prev) => [
      ...prev,
      {
        staffName: name,
        cash: 0,
        transfer: 0,
        card: 0,
        other: 0,
        cashOut: 0,
        cashRefund: 0,
        cashItems: [],
        outItems: [],
        floatCash: String(prevFloats.get(name)?.amount ?? 0),
        countedCash: '',
        note: '',
        closedRow: null,
      },
    ]);
    setExtraStaffName('');
  };

  // --- ACTIONS: EXPENSE / REQUEST ---
  const handleSubmitExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branch) return;
    const amt = Number(expForm.amount);
    if (!amt || amt <= 0) {
      onNotify('กรุณากรอกจำนวนเงินที่ถูกต้อง', 'error');
      return;
    }
    if (!expForm.category) {
      onNotify('กรุณาเลือกหมวดหมู่รายจ่าย', 'error');
      return;
    }
    if (isMgr && expForm.paid_from === 'drawer' && !expForm.drawer_staff.trim()) {
      onNotify('กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก', 'error');
      return;
    }
    setSavingExp(true);
    try {
      if (isMgr) {
        const whtRate = expForm.wht_rate || 0;
        const whtAmount = whtRate > 0 ? round2((amt * whtRate) / 100) : 0;
        const res = await api.from('expenses').insert({
          branch_id: branch.id,
          exp_date: expForm.date,
          category: expForm.category,
          amount: amt,
          paid_from: expForm.paid_from,
          drawer_staff: expForm.paid_from === 'drawer' ? expForm.drawer_staff.trim() : '',
          vendor: expForm.vendor.trim(),
          receipt_no: expForm.receipt_no.trim(),
          wht_rate: whtRate,
          wht_amount: whtAmount,
          note: expForm.note.trim(),
          by_name: user.name,
        });
        if (res.error) throw new Error(res.error.message);
        onNotify('บันทึกรายจ่ายเรียบร้อย', 'success');
      } else {
        const res = await api.from('exp_requests').insert({
          branch_id: branch.id,
          req_date: expForm.date,
          category: expForm.category,
          amount: amt,
          note: expForm.note.trim(),
          req_by: user.name,
          req_uid: user.uid,
        });
        if (res.error) throw new Error(res.error.message);
        onNotify('ส่งคำขอเบิกรายจ่ายให้หัวหน้า/เจ้าของร้านแล้ว', 'success');
      }
      setExpModalOpen(false);
      setExpForm({
        date: todayIso,
        category: '',
        amount: '',
        paid_from: 'drawer',
        drawer_staff: user.name,
        vendor: '',
        receipt_no: '',
        wht_rate: 0,
        note: '',
      });
      onDataChanged();
      void loadExpenses();
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกรายการไม่สำเร็จ'), 'error');
    } finally {
      setSavingExp(false);
    }
  };

  const handleDecideExpRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!decideModal) return;
    if (decideModal.approve && decideModal.paidFrom === 'drawer' && !decideModal.drawerStaff.trim()) {
      onNotify('กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก', 'error');
      return;
    }
    setDecidingExp(true);
    try {
      const res = await api.rpc('decide_exp_request', {
        p_id: decideModal.req.id,
        p_approve: decideModal.approve,
        p_paid_from: decideModal.paidFrom,
        p_drawer: decideModal.paidFrom === 'drawer' ? decideModal.drawerStaff.trim() : '',
        p_note: decideModal.note.trim(),
      });
      if (res.error) throw new Error(res.error.message);
      onNotify(
        decideModal.approve ? 'อนุมัติคำขอเบิกและลงรายจ่ายแล้ว' : 'ปฏิเสธคำขอเบิกแล้ว',
        'success',
      );
      setDecideModal(null);
      onDataChanged();
      void loadExpenses();
    } catch (err) {
      onNotify(friendlyErr(err, 'ดำเนินการคำขอเบิกไม่สำเร็จ'), 'error');
    } finally {
      setDecidingExp(false);
    }
  };

  const handleDeleteExpense = async (id: number) => {
    try {
      const res = await api.from('expenses').delete().eq('id', id);
      if (res.error) throw new Error(res.error.message);
      onNotify('ลบรายจ่ายเรียบร้อย', 'success');
      onDataChanged();
      void loadExpenses();
    } catch (err) {
      onNotify(friendlyErr(err, 'ลบรายจ่ายไม่สำเร็จ'), 'error');
    }
  };

  // --- ACTIONS: REMITS & CASH OUTS ---
  const handleSaveRemit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branch) return;
    const amt = Number(remitForm.amount);
    if (!amt || amt <= 0) {
      onNotify('กรุณากรอกจำนวนเงินที่ถูกต้อง', 'error');
      return;
    }
    if (remitForm.method === 'drawer' && !remitForm.drawer_staff.trim()) {
      onNotify('กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก', 'error');
      return;
    }
    setSavingRemit(true);
    try {
      const res = await api.from('remits').insert({
        branch_id: branch.id,
        remit_date: remitForm.date,
        kind: remitForm.kind,
        payee: remitForm.payee.trim() || REMIT_KIND_LABELS[remitForm.kind],
        amount: amt,
        method: remitForm.method,
        drawer_staff: remitForm.method === 'drawer' ? remitForm.drawer_staff.trim() : '',
        note: remitForm.note.trim(),
        by_name: user.name,
      });
      if (res.error) throw new Error(res.error.message);
      setRemitFormOpen(false);
      setRemitForm({
        date: todayIso,
        kind: 'tax',
        payee: '',
        amount: '',
        method: 'drawer',
        drawer_staff: user.name,
        note: '',
      });
      onNotify('บันทึกเงินนำส่งเรียบร้อย', 'success');
      onDataChanged();
      void loadRemits();
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกเงินนำส่งไม่สำเร็จ'), 'error');
    } finally {
      setSavingRemit(false);
    }
  };

  const handleSaveCashOut = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branch) return;
    const amt = Number(cashOutForm.amount);
    if (!amt || amt <= 0) {
      onNotify('กรุณากรอกจำนวนเงินที่ถูกต้อง', 'error');
      return;
    }
    if (cashOutForm.paid_from === 'drawer' && !cashOutForm.drawer_staff.trim()) {
      onNotify('กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก', 'error');
      return;
    }
    setSavingRemit(true);
    try {
      const res = await api.from('cash_outs').insert({
        branch_id: branch.id,
        out_date: cashOutForm.date,
        kind: cashOutForm.kind,
        person: cashOutForm.person.trim() || CASHOUT_KIND_LABELS[cashOutForm.kind],
        amount: amt,
        paid_from: cashOutForm.paid_from,
        drawer_staff: cashOutForm.paid_from === 'drawer' ? cashOutForm.drawer_staff.trim() : '',
        note: cashOutForm.note.trim(),
        by_name: user.name,
      });
      if (res.error) throw new Error(res.error.message);
      setCashOutFormOpen(false);
      setCashOutForm({
        date: todayIso,
        kind: 'owner',
        person: '',
        amount: '',
        paid_from: 'drawer',
        drawer_staff: user.name,
        note: '',
      });
      onNotify('บันทึกการเบิก/นำเงินสดออกเรียบร้อย', 'success');
      onDataChanged();
      void loadRemits();
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกการนำเงินสดออกไม่สำเร็จ'), 'error');
    } finally {
      setSavingRemit(false);
    }
  };

  const handleSaveCashIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branch) return;
    const amt = Number(cashInForm.amount);
    if (!amt || amt <= 0) {
      onNotify('กรุณากรอกจำนวนเงินที่ถูกต้อง', 'error');
      return;
    }
    if (cashInForm.paid_to === 'drawer' && !cashInForm.drawer_staff.trim()) {
      onNotify('กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก', 'error');
      return;
    }
    setSavingRemit(true);
    try {
      const res = await api.from('cash_ins').insert({
        branch_id: branch.id,
        in_date: cashInForm.date,
        kind: cashInForm.kind,
        person: cashInForm.person.trim() || CASHIN_KIND_LABELS[cashInForm.kind],
        amount: amt,
        paid_to: cashInForm.paid_to,
        drawer_staff: cashInForm.paid_to === 'drawer' ? cashInForm.drawer_staff.trim() : '',
        note: cashInForm.note.trim(),
        by_name: user.name,
      });
      if (res.error) throw new Error(res.error.message);
      setCashInFormOpen(false);
      setCashInForm({
        date: todayIso,
        kind: 'float',
        person: '',
        amount: '',
        paid_to: 'drawer',
        drawer_staff: user.name,
        note: '',
      });
      onNotify('บันทึกรับเงินอื่นเรียบร้อย', 'success');
      onDataChanged();
      void loadRemits();
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกรับเงินอื่นไม่สำเร็จ'), 'error');
    } finally {
      setSavingRemit(false);
    }
  };

  const handleDeleteCashIn = async (id: number) => {
    try {
      const res = await api.from('cash_ins').delete().eq('id', id);
      if (res.error) throw new Error(res.error.message);
      onNotify('ลบรายการรับเงินอื่นแล้ว', 'success');
      onDataChanged();
      void loadRemits();
    } catch (err) {
      onNotify(friendlyErr(err, 'ลบรายการไม่สำเร็จ'), 'error');
    }
  };

  const handleDeleteRemit = async (id: number) => {
    try {
      const res = await api.from('remits').delete().eq('id', id);
      if (res.error) throw new Error(res.error.message);
      onNotify('ลบรายการเงินนำส่งแล้ว', 'success');
      onDataChanged();
      void loadRemits();
    } catch (err) {
      onNotify(friendlyErr(err, 'ลบรายการไม่สำเร็จ'), 'error');
    }
  };

  const handleDeleteCashOut = async (id: number) => {
    try {
      const res = await api.from('cash_outs').delete().eq('id', id);
      if (res.error) throw new Error(res.error.message);
      onNotify('ลบรายการนำเงินสดออกแล้ว', 'success');
      onDataChanged();
      void loadRemits();
    } catch (err) {
      onNotify(friendlyErr(err, 'ลบรายการไม่สำเร็จ'), 'error');
    }
  };

  const handleExportCloseCsv = () => {
    const rows = drawerDrafts.map((d) => {
      const floatNum = Number(d.floatCash) || 0;
      const expectedCash = round2(d.cash + floatNum - d.cashOut);
      const hasCounted =
        d.countedCash.trim() !== '' && !Number.isNaN(Number(d.countedCash));
      const counted = hasCounted ? round2(Number(d.countedCash)) : '';
      const diff = hasCounted ? round2(Number(d.countedCash) - expectedCash) : '';
      return [
        formatDateThai(closeDate),
        d.staffName,
        round2(floatNum).toFixed(2),
        round2(d.cash).toFixed(2),
        round2(d.transfer).toFixed(2),
        round2(d.card).toFixed(2),
        round2(d.other).toFixed(2),
        round2(d.cashOut).toFixed(2),
        expectedCash.toFixed(2),
        counted === '' ? '' : counted.toFixed(2),
        diff === '' ? '' : diff.toFixed(2),
        d.note,
      ];
    });
    downloadCsv(
      `ปิดยอด-${closeDate}.csv`,
      [
        'วันที่',
        'พนักงาน',
        'เงินทอนตั้งต้น',
        'เงินสดรับ',
        'เงินโอน',
        'บัตรเครดิต',
        'อื่นๆ',
        'จ่ายจากลิ้นชัก',
        'เงินสดที่ควรมี',
        'นับได้จริง',
        'ส่วนต่าง',
        'หมายเหตุ',
      ],
      rows,
    );
    onNotify('ส่งออกไฟล์ Excel (CSV) ปิดยอดเรียบร้อย', 'success');
  };

  const branchTotals = useMemo(() => {
    let cash = 0;
    let transfer = 0;
    let card = 0;
    let other = 0;
    let cashOut = 0;
    for (const d of drawerDrafts) {
      cash = round2(cash + d.cash);
      transfer = round2(transfer + d.transfer);
      card = round2(card + d.card);
      other = round2(other + d.other);
      cashOut = round2(cashOut + d.cashOut);
    }
    return { cash, transfer, card, other, cashOut };
  }, [drawerDrafts]);

  const handleCopyLineSummary = async () => {
    if (drawerDrafts.length === 0) return;
    const lines: string[] = [
      `สรุปปิดยอดประจำวัน${branch?.name ? ` (${branch.name})` : ''}`,
      `วันที่ ${formatDateThai(closeDate)}`,
      `----------------`,
      `เงินสดรับรวม: ${money(branchTotals.cash)} บาท`,
      `เงินโอนรวม: ${money(branchTotals.transfer)} บาท`,
      `บัตรเครดิตรวม: ${money(branchTotals.card)} บาท`,
    ];
    if (Math.abs(branchTotals.other) > 0.004) {
      lines.push(`อื่นๆ รวม: ${money(branchTotals.other)} บาท`);
    }
    lines.push(`จ่ายจากลิ้นชักรวม: ${money(branchTotals.cashOut)} บาท`);
    lines.push(`----------------`);
    lines.push(`รายละเอียดรายบุคคล (${drawerDrafts.length} คน)`);
    for (const d of drawerDrafts) {
      const floatNum = Number(d.floatCash) || 0;
      const expectedCash = round2(d.cash + floatNum - d.cashOut);
      const hasCounted = d.countedCash.trim() !== '' && !Number.isNaN(Number(d.countedCash));
      const diff = hasCounted ? round2(Number(d.countedCash) - expectedCash) : null;
      const statusText = d.changed
        ? 'ต้องนับใหม่'
        : diff === null
          ? 'ยังไม่ได้นับ'
          : Math.abs(diff) < 0.005
            ? 'ตรงยอดพอดี'
            : diff < 0
              ? `ขาด ${money(Math.abs(diff))} บาท`
              : `เกิน ${money(diff)} บาท`;
      const countedText = hasCounted ? `${money(Number(d.countedCash))} บาท` : '-';
      const noteText = d.note.trim() ? ` (${d.note.trim()})` : '';
      lines.push(`• ${d.staffName}: นับได้ ${countedText} | ${statusText}${noteText}`);
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      onNotify('คัดลอกสรุปปิดยอดสำหรับส่ง LINE เรียบร้อย', 'success');
    } catch {
      onNotify('ไม่สามารถคัดลอกข้อความได้ กรุณาลองใหม่อีกครั้ง', 'error');
    }
  };

  const handleExportExpensesCsv = () => {
    const rows = expenses.map((e) => [
      formatDateThai(e.exp_date),
      e.category,
      e.vendor || '',
      e.receipt_no || '',
      e.note || '',
      round2(Number(e.amount) || 0).toFixed(2),
      round2(Number(e.wht_amount) || 0).toFixed(2),
      `${PAID_FROM_LABELS[e.paid_from] || e.paid_from || ''}${
        e.paid_from === 'drawer' && e.drawer_staff ? ` (${e.drawer_staff})` : ''
      }`,
      e.by_name || '',
    ]);
    downloadCsv(
      `รายจ่าย-${expFrom}-ถึง-${expTo}.csv`,
      ['วันที่', 'หมวดหมู่', 'ผู้ขาย', 'เลขที่ใบเสร็จ', 'รายละเอียด', 'จำนวนเงิน', 'หัก ณ ที่จ่าย', 'จ่ายจาก', 'ผู้บันทึก'],
      rows,
    );
    onNotify('ส่งออกไฟล์ Excel (CSV) รายจ่ายเรียบร้อย', 'success');
  };

  const TABS: Array<{ key: FinanceTab; label: string; icon: typeof Wallet; ownerOnly?: boolean; mgrOnly?: boolean }> = [
    { key: 'close', label: 'ปิดยอด', icon: Wallet },
    { key: 'expense', label: 'รายจ่าย', icon: Banknote },
    { key: 'remit', label: 'ส่งเงิน / นำเงินออก', icon: Landmark, mgrOnly: true },
    { key: 'owner', label: 'ตรวจเงิน', icon: Crown, ownerOnly: true },
  ];

  const visibleTabs = TABS.filter((t) => (!t.ownerOnly || isOwner) && (!t.mgrOnly || isMgr));
  const pendingExpReqs = expRequests.filter((r) => r.status === 'pending');

  const closeScope = `${branch?.id}|${closeDate}`;
  const waitingDrawers = drawerDrafts.filter((d) => !d.closedRow);
  const closedDrawers = drawerDrafts.filter((d) => d.closedRow);
  const ackStale =
    closeAck !== null &&
    (drawerDrafts.some((d) => (d.closedRow ? d.changed : d.cash || d.cashOut)) ||
      closedDrawers.some(
        (d) =>
          new Date(d.closedRow!.updated_at || d.closedRow!.created_at || 0).getTime() >
          new Date(closeAck.ack_at).getTime(),
      ));

  /** ใบนับเงินของลิ้นชักหนึ่งใบ ใช้ทั้งใบที่ยังไม่ปิดและใบที่กดแก้ */
  const renderDrawer = (d: StaffDrawerDraft) => {
      const floatNum = Number(d.floatCash) || 0;
      const expectedCash = round2(d.cash + floatNum - d.cashOut);
      const hasCounted = d.countedCash.trim() !== '' && !Number.isNaN(Number(d.countedCash));
      const diff = hasCounted ? round2(Number(d.countedCash) - expectedCash) : null;
      const isOwnDrawer = d.staffName === user.name;
      const isLocked = (!isMgr && !isOwnDrawer) || (Boolean(d.closedRow) && !isMgr);
      const needsDiffNote = !isLocked && diff !== null && Math.abs(diff) > 0.004 && !d.note.trim();
      const cashKey = `${closeScope}|${d.staffName}|cash`;
      const outKey = `${closeScope}|${d.staffName}|out`;
      const cashOpen = Boolean(expandedBreakdown[cashKey]);
      const outOpen = Boolean(expandedBreakdown[outKey]);
      const isDenomOpen = !isLocked && Boolean(denomOpen[d.staffName]);
      const denoms = denomByStaff[d.staffName] || EMPTY_DENOMS;
      const denomTotal = round2(
        (Number(denoms.b1000) || 0) * 1000 +
          (Number(denoms.b500) || 0) * 500 +
          (Number(denoms.b100) || 0) * 100 +
          (Number(denoms.b50) || 0) * 50 +
          (Number(denoms.b20) || 0) * 20 +
          (Number(denoms.coins) || 0),
      );
      const setDenomField = (field: keyof DenomCounts, val: string) => {
        setDenomByStaff((prev) => ({
          ...prev,
          [d.staffName]: { ...(prev[d.staffName] || EMPTY_DENOMS), [field]: val },
        }));
      };

      const updateDraft = (patch: Partial<StaffDrawerDraft>) => {
        setDrawerDrafts((prev) =>
          prev.map((row) => (row.staffName === d.staffName
              ? { ...row, ...patch, typedFor: `${branch?.id}|${closeDate}` }
              : row)),
        );
      };

      return (
        <div
          key={d.staffName}
          className={
            d.closedRow
              ? 'mt-3 max-w-2xl'
              : 'saas-card flex flex-col justify-between p-4 sm:p-5'
          }
        >
          <div className="space-y-4">
            {!d.closedRow && (
              <h3 className="text-base font-bold tracking-tight text-slate-900">
                {d.staffName}
              </h3>
            )}

            {/* ใบนับเงิน: เรียงเหมือนบวกลบในสมุด */}
            <dl className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 text-sm tabular-nums">
              <div className="flex items-center justify-between gap-3 px-4 py-2">
                <dt>
                  <label htmlFor={`float-${d.staffName}`} className="text-slate-700">
                    เงินทอนตั้งต้น
                  </label>
                  {!isLocked && !d.closedRow && prevFloats.get(d.staffName) && (
                    <div className="text-xs text-slate-500">
                      ยอดเดิมจาก {formatDateThai(prevFloats.get(d.staffName)?.date)} แก้ได้
                    </div>
                  )}
                </dt>
                <dd className="w-36 shrink-0">
                  <input
                    id={`float-${d.staffName}`}
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    disabled={isLocked}
                    value={d.floatCash}
                    onChange={(e) => updateDraft({ floatCash: e.target.value })}
                    className="saas-input text-right tabular-nums"
                  />
                </dd>
              </div>
              <div>
                {d.cashItems.length > 0 ? (
                  <button
                    type="button"
                    aria-expanded={cashOpen}
                    onClick={() => toggleBreakdown(cashKey)}
                    className="flex min-h-[44px] w-full items-center justify-between gap-3 px-4 py-2 text-left transition-colors hover:bg-slate-50"
                  >
                    <span className="flex items-center gap-1.5 text-slate-700">
                      <span>บวก เงินสดรับ</span>
                      <span className="text-xs text-slate-500">({d.cashItems.length})</span>
                      <ChevronDown
                        className={`h-4 w-4 text-slate-400 transition-transform ${
                          cashOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </span>
                    <span className="text-slate-900">{money(d.cash + d.cashRefund)}</span>
                  </button>
                ) : (
                  <div className="flex justify-between gap-3 px-4 py-2.5">
                    <dt className="text-slate-700">บวก เงินสดรับ</dt>
                    <dd className="text-slate-900">{money(d.cash + d.cashRefund)}</dd>
                  </div>
                )}
                {cashOpen && d.cashItems.length > 0 && (
                  <ul className="divide-y divide-slate-100 border-t border-slate-100 bg-slate-50/70 px-4 py-1 text-xs">
                    {d.cashItems.map((item) => (
                      <li key={item.key} className="flex items-start justify-between gap-3 py-1.5">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-700 [overflow-wrap:anywhere]">
                            {item.label}
                          </div>
                          {item.sub && (
                            <div className="text-slate-500 [overflow-wrap:anywhere]">
                              {item.sub}
                            </div>
                          )}
                        </div>
                        <span
                          className={`shrink-0 font-medium tabular-nums ${
                            item.amount < 0 ? 'text-rose-700' : 'text-slate-800'
                          }`}
                        >
                          {item.amount < 0
                            ? `-${money(Math.abs(item.amount))}`
                            : money(item.amount)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {d.cashRefund > 0 && (
                <div className="flex justify-between gap-3 px-4 py-2.5">
                  <dt className="text-slate-700">หัก คืนเงินลูกค้า</dt>
                  <dd className="text-slate-900">-{money(d.cashRefund)}</dd>
                </div>
              )}
              <div>
                {d.outItems.length > 0 ? (
                  <button
                    type="button"
                    aria-expanded={outOpen}
                    onClick={() => toggleBreakdown(outKey)}
                    className="flex min-h-[44px] w-full items-center justify-between gap-3 px-4 py-2 text-left transition-colors hover:bg-slate-50"
                  >
                    <span className="flex items-center gap-1.5 text-slate-700">
                      <span>หัก จ่ายจากลิ้นชัก</span>
                      <span className="text-xs text-slate-500">({d.outItems.length})</span>
                      <ChevronDown
                        className={`h-4 w-4 text-slate-400 transition-transform ${
                          outOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </span>
                    <span className="text-slate-900">
                      {d.cashOut > 0 ? `-${money(d.cashOut)}` : money(0)}
                    </span>
                  </button>
                ) : (
                  <div className="flex justify-between gap-3 px-4 py-2.5">
                    <dt className="text-slate-700">หัก จ่ายจากลิ้นชัก</dt>
                    <dd className="text-slate-900">
                      {d.cashOut > 0 ? `-${money(d.cashOut)}` : money(0)}
                    </dd>
                  </div>
                )}
                {outOpen && d.outItems.length > 0 && (
                  <ul className="divide-y divide-slate-100 border-t border-slate-100 bg-slate-50/70 px-4 py-1 text-xs">
                    {d.outItems.map((item) => (
                      <li key={item.key} className="flex items-start justify-between gap-3 py-1.5">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-700 [overflow-wrap:anywhere]">
                            {item.label}
                          </div>
                          {item.sub && (
                            <div className="text-slate-500 [overflow-wrap:anywhere]">
                              {item.sub}
                            </div>
                          )}
                        </div>
                        <span className="shrink-0 font-medium text-slate-800 tabular-nums">
                          -{money(item.amount)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 bg-slate-50 px-4 py-2.5 font-semibold text-slate-900">
                <dt>เงินสดที่ควรมี</dt>
                <dd className="text-base font-bold sm:text-lg">{money(expectedCash)}</dd>
              </div>
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                  <dt className="flex flex-wrap items-center gap-2">
                    <label
                      htmlFor={`counted-${d.staffName}`}
                      className="font-semibold text-slate-900"
                    >
                      นับได้จริง
                    </label>
                    {!isLocked && (
                      <button
                        type="button"
                        aria-expanded={isDenomOpen}
                        onClick={() =>
                          setDenomOpen((prev) => ({
                            ...prev,
                            [d.staffName]: !prev[d.staffName],
                          }))
                        }
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                      >
                        <Calculator className="h-3.5 w-3.5 text-sky-600" />
                        <span>ช่วยนับแบงก์</span>
                      </button>
                    )}
                  </dt>
                  <dd className="w-36 shrink-0">
                    <input
                      id={`counted-${d.staffName}`}
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      disabled={isLocked}
                      value={d.countedCash}
                      onChange={(e) => updateDraft({ countedCash: e.target.value })}
                      placeholder="กรอกยอด"
                      className="saas-input border-sky-400 bg-sky-50/30 text-right font-semibold tabular-nums"
                    />
                  </dd>
                </div>
                {isDenomOpen && (
                  <div className="border-t border-slate-100 bg-slate-50/80 px-4 py-3">
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                      {DENOM_FIELDS.map((f) => (
                        <label key={f.key} className="block min-w-0">
                          <span className="mb-1 block text-xs font-medium text-slate-600">
                            {f.isCoins ? f.label : `แบงก์ ${f.label}`}
                          </span>
                          <input
                            type="number"
                            inputMode={f.isCoins ? 'decimal' : 'numeric'}
                            step={f.isCoins ? '0.25' : '1'}
                            min="0"
                            value={denoms[f.key]}
                            onChange={(e) => setDenomField(f.key, e.target.value)}
                            placeholder="0"
                            className="saas-input bg-white text-right text-sm tabular-nums"
                          />
                        </label>
                      ))}
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2.5">
                      <div className="text-xs text-slate-600 tabular-nums">
                        รวมที่นับได้{' '}
                        <span className="text-sm font-bold text-slate-900">
                          {money(denomTotal)} ฿
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setDenomByStaff((prev) => ({
                              ...prev,
                              [d.staffName]: { ...EMPTY_DENOMS },
                            }))
                          }
                          className="saas-btn-secondary min-h-[44px] px-3 text-xs"
                        >
                          ล้างค่า
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            updateDraft({ countedCash: String(denomTotal) });
                            setDenomOpen((prev) => ({ ...prev, [d.staffName]: false }));
                          }}
                          className="saas-btn-primary min-h-[44px] px-3.5 text-xs"
                        >
                          ใช้ยอดนี้
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              <div
                className={`flex min-h-[45px] items-center justify-between gap-3 px-4 py-2 font-semibold ${
                  diff === null
                    ? 'bg-slate-50 text-slate-900'
                    : Math.abs(diff) < 0.005
                      ? 'bg-emerald-50 text-emerald-800'
                      : 'bg-rose-50 text-rose-800'
                }`}
              >
                <dt>ผลต่าง</dt>
                <dd
                  aria-live="polite"
                  className={diff === null ? 'font-normal text-slate-500' : undefined}
                >
                  {diff === null
                    ? 'ยังไม่ได้นับ'
                    : Math.abs(diff) < 0.005
                      ? 'ตรงยอดพอดี'
                      : diff < 0
                        ? `ขาด ${money(Math.abs(diff))}`
                        : `เกิน ${money(diff)}`}
                </dd>
              </div>
            </dl>

            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-600 tabular-nums">
              <span>
                เงินโอนที่ยืนยันแล้ว{' '}
                <b className="font-semibold text-slate-900">{money(d.transfer)}</b>
              </span>
              <span>
                บัตรเครดิต <b className="font-semibold text-slate-900">{money(d.card)}</b>
              </span>
              {Math.abs(d.other) > 0.004 && (
                <span>
                  อื่นๆ <b className="font-semibold text-slate-900">{money(d.other)}</b>
                </span>
              )}
            </div>

            <div>
              {needsDiffNote && (
                <label
                  htmlFor={`note-${d.staffName}`}
                  className="mb-1 block text-xs font-semibold text-rose-700"
                >
                  กรุณาระบุสาเหตุที่ยอดเงินขาด/เกิน *
                </label>
              )}
              <input
                id={`note-${d.staffName}`}
                type="text"
                disabled={isLocked}
                value={d.note}
                onChange={(e) => updateDraft({ note: e.target.value })}
                placeholder={
                  needsDiffNote
                    ? 'ระบุสาเหตุที่ยอดเงินสดขาดหรือเกิน'
                    : 'หมายเหตุปิดยอด (ถ้ามี)'
                }
                className={`saas-input ${
                  needsDiffNote
                    ? 'border-rose-400 bg-rose-50/40 focus:border-rose-500 focus:ring-rose-200'
                    : ''
                }`}
              />
            </div>
          </div>

          {!isLocked ? (
          <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
            {!isMgr && (
              <p className="min-w-0 flex-1 basis-52 text-sm text-slate-600">
                กดเมื่อรับเงินคันสุดท้ายของวันแล้ว ปิดแล้วแก้เองไม่ได้ ต้องให้หัวหน้าแก้
              </p>
            )}
            <button
              type="button"
              disabled={isLocked || savingStaff === d.staffName}
              onClick={() => void once(() => handleSaveClose(d))}
              className="saas-btn-primary w-full sm:w-auto"
            >
              {savingStaff === d.staffName
                ? 'กำลังบันทึก...'
                : d.closedRow
                  ? 'บันทึกที่แก้'
                  : 'บันทึกปิดยอด'}
            </button>
          </div>
          ) : (
            !isMgr && !isOwnDrawer && !d.closedRow && (
              <p className="mt-4 text-sm text-slate-500">
                พนักงานปิดยอดได้เฉพาะลิ้นชักของตัวเอง
              </p>
            )
          )}
        </div>
      );
  };

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">{activeTab === 'owner' ? 'ตรวจเงิน' : 'ปิดยอดและการเงิน'}</h1>
          <p className="saas-page-subtitle">
            {activeTab === 'close'
              ? 'นับเงินในลิ้นชัก กรอกยอดที่นับได้ แล้วกดบันทึก'
              : activeTab === 'expense'
                ? 'เงินที่ร้านจ่ายออกไป และคำขอที่รอหัวหน้าอนุมัติ'
                : activeTab === 'remit'
                  ? 'เงินสดที่ส่งให้เจ้าของ หรือนำออกจากร้าน'
                  : 'แสดงทุกสาขา ดูว่าใครเงินขาดหรือเกิน แล้วกดรับรองยอด'}
          </p>
        </div>

        <div className="saas-tabs flex-wrap">
          {visibleTabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onTabChange(t.key)}
                className={`saas-tab px-3 py-2 sm:text-sm ${active ? 'saas-tab-active' : ''}`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: DAILY CASH CLOSE */}
      {activeTab === 'close' && (
        <div className="space-y-4">
          <div className="saas-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="text-xs font-semibold text-slate-500">วันที่ปิดยอด</label>
              <ThaiDateInput
                value={closeDate}
                onChange={(iso) => iso && setCloseDate(iso)}
                showToday
              />
              <RefreshNote busy={closeLoading} onRefresh={() => { clearQueryCache(); void loadCloseData(); }} />
              <button
                type="button"
                disabled={drawerDrafts.length === 0}
                onClick={handleExportCloseCsv}
                className="saas-btn-secondary"
              >
                <Download className="h-4 w-4" />
                ส่งออก Excel
              </button>
              <button
                type="button"
                disabled={drawerDrafts.length === 0}
                onClick={() => void handleCopyLineSummary()}
                className="saas-btn-secondary min-h-[44px]"
              >
                <Copy className="h-4 w-4" />
                คัดลอกสรุปส่ง LINE
              </button>
            </div>

            {isMgr && (
            <div className="flex items-center gap-2">
              <select
                value={extraStaffName}
                onChange={(e) => setExtraStaffName(e.target.value)}
                aria-label="เพิ่มลิ้นชักพนักงาน"
                className="saas-select w-auto font-medium"
              >
                <option value="">+ เพิ่มลิ้นชักพนักงาน...</option>
                {staffNameOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              {extraStaffName && (
                <button
                  type="button"
                  onClick={handleAddStaffDrawer}
                  className="saas-btn-primary min-h-[40px] px-3 text-xs"
                >
                  เพิ่ม
                </button>
              )}
            </div>
            )}
          </div>

          {/* Pending transfer warning */}
          {pendingTransfers.length > 0 && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50/80 p-4"
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                <div className="min-w-0 text-sm">
                  <div className="font-semibold text-amber-950 tabular-nums">
                    ยังมีเงินโอนรอตรวจสอบ {pendingTransfers.length} รายการ (รวม{' '}
                    {money(pendingTransfers.reduce((s, p) => s + Number(p.amount || 0), 0))} ฿)
                  </div>
                  <p className="mt-0.5 text-xs text-amber-900/80">
                    ยอดเงินโอนที่ยังไม่ยืนยันจะยังไม่ถูกนับรวมในยอดปิดประจำวัน
                    {!isMgr && ' — พนักงานจะไม่สามารถบันทึกปิดยอดได้จนกว่าจะตรวจสอบเงินโอนครบถ้วน'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRejectingTransferId(null);
                  setRejectTransferReason('ไม่พบยอดเงินเข้าบัญชี');
                  setTransferModalOpen(true);
                }}
                className="saas-btn-secondary min-h-[44px] shrink-0 border-amber-300 bg-white px-4 text-sm font-semibold text-amber-900 hover:bg-amber-100/70"
              >
                <CheckCircle2 className="h-4 w-4 text-amber-600" />
                ตรวจเงินโอน ({pendingTransfers.length})
              </button>
            </div>
          )}

          {/* ยอดรวมทั้งสาขา */}
          {drawerDrafts.length > 0 && (
            <section aria-label="ยอดรวมทั้งสาขา" className="saas-card p-3.5 sm:p-4">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold tracking-wide text-slate-500">
                  ยอดรวมทั้งสาขา ({drawerDrafts.length} ลิ้นชัก)
                </h2>
                {Math.abs(branchTotals.other) > 0.004 && (
                  <span className="text-xs text-slate-500 tabular-nums">
                    อื่นๆ รวม {money(branchTotals.other)} ฿
                  </span>
                )}
              </div>
              <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3 tabular-nums">
                <div className="min-w-0 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5">
                  <dt className="truncate text-xs text-slate-500">เงินสดรับรวม</dt>
                  <dd className="mt-0.5 truncate text-base font-bold text-slate-900">
                    {money(branchTotals.cash)}
                  </dd>
                </div>
                <div className="min-w-0 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5">
                  <dt className="truncate text-xs text-slate-500">เงินโอนรวม</dt>
                  <dd className="mt-0.5 truncate text-base font-bold text-slate-900">
                    {money(branchTotals.transfer)}
                  </dd>
                </div>
                <div className="min-w-0 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5">
                  <dt className="truncate text-xs text-slate-500">บัตรเครดิตรวม</dt>
                  <dd className="mt-0.5 truncate text-base font-bold text-slate-900">
                    {money(branchTotals.card)}
                  </dd>
                </div>
                <div className="min-w-0 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5">
                  <dt className="truncate text-xs text-slate-500">จ่ายจากลิ้นชักรวม</dt>
                  <dd className="mt-0.5 truncate text-base font-bold text-slate-900">
                    {branchTotals.cashOut > 0 ? `-${money(branchTotals.cashOut)}` : money(0)}
                  </dd>
                </div>
              </dl>
            </section>
          )}

          {/* ยังไม่ปิด: กางให้นับเงินได้เลย */}
          {waitingDrawers.length > 0 ? (
            <section aria-label="ลิ้นชักที่ยังไม่ปิดยอด" className="space-y-3">
              <h2 className="text-base font-bold text-slate-900">
                ยังไม่ปิดยอด {waitingDrawers.length} คน
              </h2>
              <div
                className={`grid grid-cols-1 gap-4 ${
                  waitingDrawers.length === 1 ? 'max-w-2xl' : 'xl:grid-cols-2'
                }`}
              >
                {waitingDrawers.map(renderDrawer)}
              </div>
            </section>
          ) : (
            closedDrawers.length > 0 &&
            (closedDrawers.some((d) => d.changed) ? (
              <p className="text-base font-semibold text-amber-800">
                มีเงินเข้าหรือออกหลังปิดยอด ต้องนับใหม่ {closedDrawers.filter((d) => d.changed).length} คน
              </p>
            ) : (
              <p className="flex items-center gap-2 text-base font-semibold text-emerald-700">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                ปิดยอดครบทุกคนแล้ว
              </p>
            ))
          )}

          {/* ปิดแล้ว: เหลือแถวเดียว กดแก้เมื่อจำเป็น */}
          {closedDrawers.length > 0 && (
            <section aria-label="ลิ้นชักที่ปิดยอดแล้ว" className="saas-card overflow-hidden">
              <h2 className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-sm font-semibold text-slate-900 sm:px-5">
                ปิดยอดแล้ว {closedDrawers.length} คน
              </h2>
              <ul className="divide-y divide-slate-200">
                {closedDrawers.map((d) => {
                  const key = `${closeScope}|${d.staffName}`;
                  const typed = d.typedFor === closeScope;
                  const open = typed || openClosed.includes(key);
                  const row = d.closedRow!;
                  const expected = round2(d.cash + (Number(row.float_cash) || 0) - d.cashOut);
                  const diff =
                    row.counted_cash == null ? null : round2(Number(row.counted_cash) - expected);
                  const even = diff !== null && Math.abs(diff) < 0.005;
                  return (
                    <li
                      key={d.staffName}
                      className={`px-4 py-3 sm:px-5 ${
                        d.changed ? 'border-l-4 border-l-amber-500 bg-amber-50/40' : ''
                      }`}
                    >
                      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 md:grid-cols-[minmax(0,5fr)_minmax(0,5fr)_minmax(0,3fr)_auto]">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 [overflow-wrap:anywhere]">
                            {d.staffName}
                          </div>
                          <div className="text-xs text-slate-600">
                            ปิดโดย {row.closed_by_name} {formatTimeHM(row.updated_at || row.created_at)} น.
                          </div>
                        </div>
                        <div className="text-right md:order-3">
                          <span
                            className={`saas-badge ${
                              d.changed
                                ? 'saas-badge-amber'
                                : diff === null
                                  ? 'saas-badge-slate'
                                  : even
                                    ? 'saas-badge-emerald'
                                    : 'saas-badge-rose'
                            }`}
                          >
                            {d.changed
                              ? 'ต้องนับใหม่'
                              : diff === null
                                ? 'ไม่ได้นับเงิน'
                                : even
                                  ? 'ตรงยอดพอดี'
                                  : diff < 0
                                    ? `ขาด ${money(Math.abs(diff))}`
                                    : `เกิน ${money(diff)}`}
                          </span>
                        </div>
                        <div className="text-sm text-slate-600 tabular-nums md:order-2">
                          <span className="mr-4 whitespace-nowrap">ควรมี {money(expected)}</span>
                          <span className="whitespace-nowrap">
                            นับได้ {row.counted_cash == null ? '–' : money(Number(row.counted_cash))}
                          </span>
                          {d.changed && (
                            <div className="text-sm text-amber-800">
                              {isMgr
                                ? 'มีเงินสดเข้าหรือออกหลังปิดยอด กด "แก้" แล้วกรอกยอดที่นับใหม่'
                                : 'มีเงินสดเข้าหรือออกหลังปิดยอด นับเงินใหม่แล้วแจ้งหัวหน้าให้แก้ยอด'}
                            </div>
                          )}
                          {row.note && (
                            <div className="text-xs [overflow-wrap:anywhere]">{row.note}</div>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-label={`${open ? (isMgr ? 'ยกเลิก' : 'ย่อ') : isMgr ? 'แก้' : 'ดู'} ${d.staffName}`}
                          onClick={() => {
                            setOpenClosed((prev) =>
                              open ? prev.filter((k) => k !== key) : [...prev, key],
                            );
                            if (typed) {
                              // กดย่อ = ทิ้งตัวเลขที่ยังไม่บันทึก กลับไปใช้ยอดที่ปิดไว้
                              setDrawerDrafts((prev) =>
                                prev.map((x) =>
                                  x.staffName === d.staffName
                                    ? {
                                        ...x,
                                        floatCash: String(row.float_cash ?? 0),
                                        countedCash:
                                          !x.changed && row.counted_cash != null
                                            ? String(row.counted_cash)
                                            : '',
                                        note: row.note || '',
                                        typedFor: undefined,
                                      }
                                    : x,
                                ),
                              );
                            }
                          }}
                          className="saas-btn-secondary justify-self-end md:order-4 md:w-24"
                        >
                          {open ? (isMgr ? 'ยกเลิก' : 'ย่อ') : isMgr ? 'แก้' : 'ดู'}
                        </button>
                      </div>
                      {open && renderDrawer(d)}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* สถานะรับรองของเจ้าของ: กดรับรองได้ที่เดียวคือหน้าตรวจเงิน ซึ่งตรวจความครบให้ก่อน */}
          <div className="saas-card px-4 py-3 text-sm sm:px-5">
            <span className="font-semibold text-slate-900">เจ้าของรับรองยอด: </span>
            {!closeAck ? (
              <span className="text-slate-600">
                ยังไม่ได้รับรอง{isOwner ? ' กดรับรองได้ที่เมนู "ตรวจเงิน"' : ''}
              </span>
            ) : ackStale ? (
              <span className="text-amber-800">
                ยอดเปลี่ยนหลังรับรอง ต้องตรวจอีกครั้ง
                {isOwner ? 'ที่เมนู "ตรวจเงิน"' : ''}
              </span>
            ) : (
              <span className="text-emerald-700 [overflow-wrap:anywhere]">
                {closeAck.ack_by} รับรองแล้ว {formatDateTimeThai(closeAck.ack_at)}
                {closeAck.ack_note ? ` · หมายเหตุ: ${closeAck.ack_note}` : ''}
              </span>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: EXPENSES & REQUESTS */}
      {activeTab === 'expense' && (
        <div className="space-y-4">
          <div className="saas-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <ThaiDateInput
                value={expFrom}
                onChange={(iso) => iso && setExpFrom(iso)}
              />
              <span className="text-xs text-slate-400">ถึง</span>
              <ThaiDateInput
                value={expTo}
                onChange={(iso) => iso && setExpTo(iso)}
                showToday
              />
              <RefreshNote busy={expLoading} onRefresh={() => { clearQueryCache(); void loadExpenses(); }} />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={expenses.length === 0}
                onClick={handleExportExpensesCsv}
                className="saas-btn-secondary min-h-[40px] px-3 text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                ส่งออก Excel
              </button>
              <button
                type="button"
                onClick={() => setExpModalOpen(true)}
                className="saas-btn-primary min-h-[40px] text-xs"
              >
                <Plus className="h-4 w-4" />
                {isMgr ? 'บันทึกรายจ่าย' : 'ส่งคำขอเบิกจ่าย'}
              </button>
            </div>
          </div>

          {/* Always-visible Expense Requests Card */}
          <div
            className="saas-card overflow-hidden"
          >
            <div className="saas-section-header">
              <div className="flex items-center gap-2.5">
                <h2 className="text-sm font-bold text-slate-900">คำขอเบิกจ่าย</h2>
                {pendingExpReqs.length > 0 ? (
                  <span className="saas-badge saas-badge-amber">
                    รออนุมัติ {pendingExpReqs.length} รายการ
                  </span>
                ) : (
                  <span className="saas-badge saas-badge-slate">0 รายการ</span>
                )}
              </div>
            </div>

            {pendingExpReqs.length === 0 ? (
              <div className="px-5 py-6 text-center text-sm text-slate-400">
                ไม่มีคำขอเบิกรออนุมัติในขณะนี้
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {pendingExpReqs.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">{r.category}</span>
                        <span className="text-sm font-bold text-rose-600 tabular-nums">
                          {money(r.amount)} ฿
                        </span>
                      </div>
                      <div className="text-xs text-slate-500">
                        ขอเบิกโดย {r.req_by} · วันที่ {formatDateThai(r.req_date)}
                        {r.note ? ` · ${r.note}` : ''}
                      </div>
                    </div>
                    {user.role === 'head' && r.req_uid === user.uid ? (
                      <span className="text-xs text-slate-600">
                        อนุมัติคำขอของตัวเองไม่ได้ รอเจ้าของร้านอนุมัติ
                      </span>
                    ) : isMgr ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setDecideModal({
                              req: r,
                              approve: true,
                              paidFrom: 'drawer',
                              drawerStaff: user.name,
                              note: '',
                            })
                          }
                          className="saas-btn-success min-h-[40px] px-3 py-1.5 text-xs"
                        >
                          <Check className="h-3.5 w-3.5" />
                          อนุมัติ
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDecideModal({
                              req: r,
                              approve: false,
                              paidFrom: 'drawer',
                              drawerStaff: user.name,
                              note: '',
                            })
                          }
                          className="saas-btn-secondary min-h-[40px] border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                        >
                          <X className="h-3.5 w-3.5" />
                          ไม่อนุมัติ
                        </button>
                      </div>
                    ) : (
                      <span className="saas-badge saas-badge-amber">รออนุมัติ</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Recorded Expenses Table */}
          <div className="saas-table-wrap">
            <div className="saas-section-header">
              <div className="text-sm font-bold text-slate-900">
                รายการรายจ่าย ({expenses.length} รายการ)
              </div>
              <div className="text-sm font-bold text-rose-600 tabular-nums">
                รวม {money(expenses.reduce((s, e) => s + Number(e.amount || 0), 0))} ฿
              </div>
            </div>
            <table className="saas-table saas-table-stack md:min-w-[640px]">
              <thead>
                <tr>
                  <th>วันที่</th>
                  <th>หมวดหมู่</th>
                  <th>แหล่งเงิน</th>
                  <th>หมายเหตุ</th>
                  <th className="text-right">จำนวนเงิน</th>
                  {isMgr && <th className="text-right">ลบ</th>}
                </tr>
              </thead>
              <tbody>
                {expenses.length === 0 ? (
                  <tr>
                    <td colSpan={isMgr ? 6 : 5} className="py-10 text-center text-sm text-slate-400">
                      ยังไม่มีรายจ่ายในช่วงวันที่ที่เลือก
                    </td>
                  </tr>
                ) : (
                  expenses.map((e) => (
                    <tr key={e.id}>
                      <td data-label="วันที่" className="text-xs text-slate-600">
                        {formatDateThai(e.exp_date)}
                      </td>
                      <td data-label="หมวดหมู่" className="font-semibold text-slate-900">{e.category}</td>
                      <td data-label="แหล่งเงิน" className="text-xs text-slate-600">
                        {PAID_FROM_LABELS[e.paid_from] || e.paid_from || '–'}
                        {e.paid_from === 'drawer' && e.drawer_staff
                          ? ` (${e.drawer_staff})`
                          : ''}
                      </td>
                      <td data-label="หมายเหตุ" className="text-xs text-slate-500">
                        <span className="block min-w-0 [overflow-wrap:anywhere]">
                          {[
                            e.vendor || '',
                            e.receipt_no ? `ใบเสร็จ ${e.receipt_no}` : '',
                            Number(e.wht_amount) > 0
                              ? `หัก ณ ที่จ่าย ${money(e.wht_amount)} บาท${e.wht_rate ? ` (${e.wht_rate}%)` : ''}`
                              : '',
                            e.note || '',
                            e.by_name ? `โดย ${e.by_name}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ') || '–'}
                        </span>
                      </td>
                      <td data-label="จำนวนเงิน" className="text-right font-bold text-rose-600 tabular-nums">
                        {money(e.amount)}
                      </td>
                      {isMgr && (
                        <td className="text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setDeleting({
                                text: `รายจ่าย ${e.category} ${money(e.amount)} บาท วันที่ ${formatDateThai(e.exp_date)}`,
                                run: () => handleDeleteExpense(e.id),
                              })
                            }
                            aria-label="ลบรายจ่าย"
                            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: REMITS & CASH OUTS */}
      {activeTab === 'remit' && isMgr && (
        <div className="space-y-4">
          <div className="saas-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <ThaiDateInput
                value={remitFrom}
                onChange={(iso) => iso && setRemitFrom(iso)}
              />
              <span className="text-xs text-slate-400">ถึง</span>
              <ThaiDateInput
                value={remitTo}
                onChange={(iso) => iso && setRemitTo(iso)}
                showToday
              />
              <RefreshNote busy={remitLoading} onRefresh={() => { clearQueryCache(); void loadRemits(); }} />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setRemitFormOpen(true)}
                className="saas-btn-primary min-h-[44px] text-xs"
              >
                <Plus className="h-4 w-4" />
                บันทึกเงินนำส่ง
              </button>
              <button
                type="button"
                onClick={() => setCashOutFormOpen(true)}
                className="saas-btn-primary min-h-[44px] text-xs"
              >
                <Plus className="h-4 w-4" />
                เบิก/นำเงินสดออก
              </button>
              <button
                type="button"
                onClick={() => setCashInFormOpen(true)}
                className="saas-btn-success min-h-[44px] text-xs"
              >
                <Plus className="h-4 w-4" />
                รับเงินอื่น
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Remits */}
            <div className="saas-card overflow-hidden">
              <div className="saas-section-header">
                <div className="text-sm font-bold text-slate-900">
                  เงินนำส่ง (ภาษี/พ.ร.บ./ประกัน)
                </div>
                <div className="text-sm font-bold text-sky-700 tabular-nums">
                  {money(remits.reduce((s, r) => s + Number(r.amount || 0), 0))} ฿
                </div>
              </div>
              <div className="divide-y divide-slate-100">
                {remits.length === 0 ? (
                  <div className="saas-empty text-xs">ยังไม่มีรายการเงินนำส่ง</div>
                ) : (
                  remits.map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="saas-badge saas-badge-sky">
                            {REMIT_KIND_LABELS[r.kind]}
                          </span>
                          <span className="truncate text-sm font-semibold text-slate-900">
                            {r.payee}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {formatDateThai(r.remit_date)} · {PAID_FROM_LABELS[r.method] || r.method}
                          {r.method === 'drawer' && r.drawer_staff ? ` (${r.drawer_staff})` : ''}
                          {r.note ? ` · ${r.note}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 tabular-nums">
                          {money(r.amount)} ฿
                        </span>
                        {isMgr && (
                          <button
                            type="button"
                            onClick={() =>
                              setDeleting({
                                text: `เงินนำส่ง ${money(r.amount)} บาท วันที่ ${formatDateThai(r.remit_date)}`,
                                run: () => handleDeleteRemit(r.id),
                              })
                            }
                            aria-label="ลบเงินนำส่ง"
                            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Cash Outs */}
            <div className="saas-card overflow-hidden">
              <div className="saas-section-header">
                <div className="text-sm font-bold text-slate-900">
                  นำเงินสดออก / เบิกล่วงหน้า
                </div>
                <div className="text-sm font-bold text-amber-700 tabular-nums">
                  {money(cashOuts.reduce((s, o) => s + Number(o.amount || 0), 0))} ฿
                </div>
              </div>
              <div className="divide-y divide-slate-100">
                {cashOuts.length === 0 ? (
                  <div className="saas-empty text-xs">ยังไม่มีรายการนำเงินสดออก</div>
                ) : (
                  cashOuts.map((o) => (
                    <div key={o.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="saas-badge saas-badge-amber">
                            {CASHOUT_KIND_LABELS[o.kind]}
                          </span>
                          <span className="truncate text-sm font-semibold text-slate-900">
                            {o.person}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {formatDateThai(o.out_date)} · {PAID_FROM_LABELS[o.paid_from] || o.paid_from}
                          {o.paid_from === 'drawer' && o.drawer_staff ? ` (${o.drawer_staff})` : ''}
                          {o.note ? ` · ${o.note}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 tabular-nums">
                          {money(o.amount)} ฿
                        </span>
                        {isMgr && (
                          <button
                            type="button"
                            onClick={() =>
                              setDeleting({
                                text: `เงินสดที่นำออก ${money(o.amount)} บาท วันที่ ${formatDateThai(o.out_date)}`,
                                run: () => handleDeleteCashOut(o.id),
                              })
                            }
                            aria-label="ลบรายการนำเงินสดออก"
                            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Cash Ins */}
          <div className="saas-card overflow-hidden">
            <div className="saas-section-header">
              <div className="text-sm font-bold text-slate-900">
                รับเงินอื่น
              </div>
              <div className="text-sm font-bold text-emerald-700 tabular-nums">
                {money(cashIns.reduce((s, c) => s + Number(c.amount || 0), 0))} ฿
              </div>
            </div>
            <div className="divide-y divide-slate-100">
              {cashIns.length === 0 ? (
                <div className="saas-empty text-xs">ยังไม่มีรายการรับเงินอื่น</div>
              ) : (
                cashIns.map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="saas-badge saas-badge-emerald">
                          {CASHIN_KIND_LABELS[c.kind] || c.kind}
                        </span>
                        <span className="truncate text-sm font-semibold text-slate-900">
                          {c.person}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        {formatDateThai(c.in_date)} · เข้า{PAID_TO_LABELS[c.paid_to] || c.paid_to}
                        {c.paid_to === 'drawer' && c.drawer_staff ? ` (${c.drawer_staff})` : ''}
                        {c.note ? ` · ${c.note}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-emerald-700 tabular-nums">
                        +{money(c.amount)} ฿
                      </span>
                      {isMgr && (
                        <button
                          type="button"
                          onClick={() =>
                            setDeleting({
                              text: `รับเงินอื่น (${CASHIN_KIND_LABELS[c.kind] || c.kind}) ${money(c.amount)} บาท วันที่ ${formatDateThai(c.in_date)}`,
                              run: () => handleDeleteCashIn(c.id),
                            })
                          }
                          aria-label="ลบรายการรับเงินอื่น"
                          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: OWNER OVERVIEW */}
      {activeTab === 'owner' && isOwner && (
        <div className="space-y-4">
          <div className="saas-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="text-xs font-semibold text-slate-500">ตรวจเงินวันที่</label>
              <ThaiDateInput
                value={ownerDate}
                onChange={(iso) => iso && setOwnerDate(iso)}
                showToday
              />
              <RefreshNote busy={ownerLoading} onRefresh={() => { clearQueryCache(); void loadOwnerOverview(); }} />
            </div>
          </div>

          {ownerLoading && !ownerData ? (
            <div className="saas-card saas-empty">กำลังโหลดข้อมูลทุกสาขา...</div>
          ) : ownerData ? (
            <>
              {/* ตรวจเงินของวัน: อยู่บนสุดเพราะเป็นงานที่เจ้าของต้องทำทุกวัน */}
              {ownerData.branches.map((b) => (
                <OwnerDayCheck
                  key={`${b.id}-${ownerData.day}`}
                  branch={b}
                  day={ownerData.day}
                  rows={b.close.rows}
                  live={b.close.live}
                  ack={b.close.ack}
                  transfers={b.todo.transfers}
                  unclosed={b.todo.unclosed}
                  onPickDay={setOwnerDate}
                  onChanged={() => {
                    onDataChanged();
                    void loadOwnerOverview();
                  }}
                  onNotify={onNotify}
                />
              ))}

              {/* ยอดวันนี้อยู่ที่หน้าหลัก ยอดเดือนอยู่ที่บัญชีและรายงาน ที่นี่เหลือเฉพาะเรื่องที่ต้องตามต่อ */}
              {ownerData.branches.some(
                (b) => b.todo.exp_reqs.length || b.todo.bill_reqs.length || b.follow.dlt_late || b.follow.debt_n,
              ) && (
                <div className="saas-card p-4">
                  <h2 className="text-base font-bold text-slate-900">เรื่องที่ต้องตามต่อ</h2>
                  <div className="mt-2 space-y-2">
                {ownerData.branches.map((b) => {
                  if (!(b.todo.exp_reqs.length || b.todo.bill_reqs.length || b.follow.dlt_late || b.follow.debt_n)) return null;
                  return (
                    <div key={b.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-slate-700">สาขา {b.name}</span>
                          {b.todo.exp_reqs.length > 0 && (
                            <span className="saas-badge saas-badge-amber">
                              คำขอเบิกรายจ่าย {b.todo.exp_reqs.length} รายการ
                            </span>
                          )}
                          {b.todo.bill_reqs.length > 0 && (
                            <span className="saas-badge saas-badge-rose">
                              คำขอยกเลิก/คืนเงิน {b.todo.bill_reqs.length} รายการ
                            </span>
                          )}
                          {b.follow.dlt_late > 0 && (
                            <span className="saas-badge saas-badge-rose">
                              งานขนส่งล่าช้า {b.follow.dlt_late} คัน
                            </span>
                          )}
                          {b.follow.debt_n > 0 && (
                            <span className="saas-badge saas-badge-slate">
                              ลูกหนี้ค้างชำระ {b.follow.debt_n} บิล ({money(b.follow.debt)} ฿)
                            </span>
                          )}
                    </div>
                  );
                })}
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      )}

      {/* MODAL: Add Expense / Expense Request */}
      <Modal
        open={expModalOpen}
        onClose={() => !savingExp && setExpModalOpen(false)}
        title={isMgr ? 'บันทึกรายจ่ายร้าน' : 'ส่งคำขอเบิกรายจ่าย'}
        size="sm"
        footer={
          <>
            <button
              type="button"
              disabled={savingExp}
              onClick={() => setExpModalOpen(false)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="exp-form"
              disabled={savingExp}
              className="saas-btn-primary"
            >
              {savingExp ? 'กำลังบันทึก...' : isMgr ? 'บันทึกรายจ่าย' : 'ส่งคำขอเบิก'}
            </button>
          </>
        }
      >
        <form noValidate id="exp-form" onSubmit={(e) => {
            e.preventDefault();
            void once(() => handleSubmitExpense(e));
          }} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="saas-label">วันที่</label>
              <ThaiDateInput
                value={expForm.date}
                onChange={(iso) => iso && setExpForm({ ...expForm, date: iso })}
                className="w-full justify-between"
              />
            </div>
            <div>
              <label className="saas-label">จำนวนเงิน (฿) *</label>
              <input
                type="number"
                step="0.01"
                required
                value={expForm.amount}
                onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })}
                className="saas-input tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="saas-label">หมวดหมู่ *</label>
            <div role="group" aria-label="หมวดหมู่รายจ่าย" className="flex flex-wrap gap-2">
              {(settings.exp_cats.length
                ? settings.exp_cats
                : ['ค่าน้ำมัน', 'ค่าอุปกรณ์', 'ค่าอาหาร', 'อื่นๆ']
              ).map((c) => {
                const selected = expForm.category === c;
                return (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setExpForm({ ...expForm, category: c })}
                    className={`min-h-[44px] rounded-lg border px-3.5 py-2 text-sm transition-colors ${
                      selected
                        ? 'border-sky-600 bg-sky-50 font-semibold text-sky-900'
                        : 'border-slate-300/90 bg-white font-medium text-slate-700 hover:border-slate-400/90 hover:bg-slate-50'
                    }`}
                  >
                    {c}
                  </button>
                );
              })}
            </div>
          </div>

          {isMgr && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="saas-label">จ่ายจาก</label>
                  <select
                    value={expForm.paid_from}
                    onChange={(e) => setExpForm({ ...expForm, paid_from: e.target.value })}
                    className="saas-select"
                  >
                    <option value="drawer">เงินสดในลิ้นชัก</option>
                    <option value="bank">โอนจากบัญชีร้าน</option>
                    <option value="owner">เจ้าของจ่ายเอง</option>
                  </select>
                </div>
                {expForm.paid_from === 'drawer' && (
                  <div>
                    <label className="saas-label">ลิ้นชักพนักงาน *</label>
                    <select
                      required
                      value={expForm.drawer_staff}
                      onChange={(e) => setExpForm({ ...expForm, drawer_staff: e.target.value })}
                      className="saas-select"
                    >
                      {staffNameOptions.map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="saas-label" htmlFor="exp-vendor">ผู้ขาย / ร้านค้า</label>
                  <input
                    id="exp-vendor"
                    type="text"
                    value={expForm.vendor}
                    onChange={(e) => setExpForm({ ...expForm, vendor: e.target.value })}
                    placeholder=""
                    className="saas-input"
                  />
                </div>
                <div>
                  <label className="saas-label" htmlFor="exp-receipt-no">เลขที่ใบเสร็จ</label>
                  <input
                    id="exp-receipt-no"
                    type="text"
                    value={expForm.receipt_no}
                    onChange={(e) => setExpForm({ ...expForm, receipt_no: e.target.value })}
                    placeholder=""
                    className="saas-input"
                  />
                </div>
              </div>

              <div>
                <span className="saas-label">หัก ณ ที่จ่าย (WHT)</span>
                <div role="group" aria-label="หัก ณ ที่จ่าย (WHT)" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    { rate: 0, label: 'ไม่มี (0%)' },
                    { rate: 1, label: '1%' },
                    { rate: 3, label: '3%' },
                    { rate: 5, label: '5%' },
                  ].map((opt) => {
                    const selected = expForm.wht_rate === opt.rate;
                    return (
                      <button
                        key={opt.rate}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setExpForm({ ...expForm, wht_rate: opt.rate })}
                        className={`min-h-[44px] rounded-lg border px-2.5 py-2 text-sm transition-colors ${
                          selected
                            ? 'border-sky-600 bg-sky-50 font-semibold text-sky-900'
                            : 'border-slate-300/90 bg-white font-medium text-slate-700 hover:border-slate-400/90 hover:bg-slate-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                {expForm.wht_rate > 0 && (() => {
                  const amt = Number(expForm.amount) || 0;
                  const whtAmt = round2((amt * expForm.wht_rate) / 100);
                  return (
                    <p className="mt-1.5 text-xs font-medium tabular-nums text-sky-800">
                      หัก ณ ที่จ่าย {money(whtAmt)} บาท (จ่ายสุทธิ {money(round2(amt - whtAmt))} บาท)
                    </p>
                  );
                })()}
              </div>
            </>
          )}

          <div>
            <label className="saas-label">หมายเหตุ</label>
            <input
              type="text"
              value={expForm.note}
              onChange={(e) => setExpForm({ ...expForm, note: e.target.value })}
              placeholder="รายละเอียดค่าใช้จ่าย"
              className="saas-input"
            />
          </div>
        </form>
      </Modal>

      {/* MODAL: Decide Expense Request */}
      <Modal
        open={Boolean(decideModal)}
        onClose={() => !decidingExp && setDecideModal(null)}
        title={decideModal?.approve ? 'อนุมัติคำขอเบิกรายจ่าย' : 'ปฏิเสธคำขอเบิกรายจ่าย'}
        subtitle={
          decideModal
            ? `${decideModal.req.category} · ${money(decideModal.req.amount)} ฿ (โดย ${decideModal.req.req_by})`
            : undefined
        }
        size="sm"
        footer={
          <>
            <button
              type="button"
              disabled={decidingExp}
              onClick={() => setDecideModal(null)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="decide-exp-form"
              disabled={decidingExp}
              className={decideModal?.approve ? 'saas-btn-success' : 'saas-btn-danger'}
            >
              {decidingExp ? 'กำลังดำเนินการ...' : decideModal?.approve ? 'ยืนยันอนุมัติ' : 'ยืนยันไม่อนุมัติ'}
            </button>
          </>
        }
      >
        {decideModal && (
          <form noValidate id="decide-exp-form" onSubmit={(e) => {
            e.preventDefault();
            void once(() => handleDecideExpRequest(e));
          }} className="space-y-3.5">
            {decideModal.approve && (
              <>
                <div>
                  <label className="saas-label">จ่ายด้วย</label>
                  <select
                    value={decideModal.paidFrom}
                    onChange={(e) =>
                      setDecideModal({
                        ...decideModal,
                        paidFrom: e.target.value as 'drawer' | 'bank' | 'owner',
                      })
                    }
                    className="saas-select"
                  >
                    <option value="drawer">เงินสดในลิ้นชัก</option>
                    <option value="bank">โอนจากบัญชีร้าน</option>
                    <option value="owner">เจ้าของจ่ายเอง</option>
                  </select>
                </div>
                {decideModal.paidFrom === 'drawer' && (
                  <div>
                    <label className="saas-label">ลิ้นชักพนักงาน *</label>
                    <select
                      required
                      value={decideModal.drawerStaff}
                      onChange={(e) =>
                        setDecideModal({ ...decideModal, drawerStaff: e.target.value })
                      }
                      className="saas-select"
                    >
                      {staffNameOptions.map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </>
            )}
            <div>
              <label className="saas-label">หมายเหตุ</label>
              <input
                type="text"
                value={decideModal.note}
                onChange={(e) => setDecideModal({ ...decideModal, note: e.target.value })}
                className="saas-input"
              />
            </div>
          </form>
        )}
      </Modal>

      {/* MODAL: Add Remit */}
      <Modal
        open={remitFormOpen}
        onClose={() => !savingRemit && setRemitFormOpen(false)}
        title="บันทึกเงินนำส่ง"
        size="sm"
        footer={
          <>
            <button
              type="button"
              disabled={savingRemit}
              onClick={() => setRemitFormOpen(false)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="remit-form"
              disabled={savingRemit}
              className="saas-btn-primary"
            >
              {savingRemit ? 'กำลังบันทึก...' : 'บันทึกเงินนำส่ง'}
            </button>
          </>
        }
      >
        <form noValidate id="remit-form" onSubmit={(e) => {
            e.preventDefault();
            void once(() => handleSaveRemit(e));
          }} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="saas-label">วันที่</label>
              <ThaiDateInput
                value={remitForm.date}
                onChange={(iso) => iso && setRemitForm({ ...remitForm, date: iso })}
                className="w-full justify-between"
              />
            </div>
            <div>
              <label className="saas-label">ประเภท</label>
              <select
                value={remitForm.kind}
                onChange={(e) =>
                  setRemitForm({ ...remitForm, kind: e.target.value as Remit['kind'] })
                }
                className="saas-select"
              >
                <option value="tax">ภาษีขนส่ง</option>
                <option value="prb">พ.ร.บ.</option>
                <option value="ins">ประกันภัย</option>
                <option value="other">อื่นๆ</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="saas-label">ผู้รับเงิน / หน่วยงาน</label>
              <input
                type="text"
                value={remitForm.payee}
                onChange={(e) => setRemitForm({ ...remitForm, payee: e.target.value })}
                placeholder="เช่น ขนส่งจังหวัด"
                className="saas-input"
              />
            </div>
            <div>
              <label className="saas-label">จำนวนเงิน (฿) *</label>
              <input
                type="number"
                step="0.01"
                required
                value={remitForm.amount}
                onChange={(e) => setRemitForm({ ...remitForm, amount: e.target.value })}
                className="saas-input tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="saas-label">จ่ายจาก</label>
              <select
                value={remitForm.method}
                onChange={(e) => setRemitForm({ ...remitForm, method: e.target.value })}
                className="saas-select"
              >
                <option value="drawer">เงินสดในลิ้นชัก</option>
                <option value="bank">โอนจากบัญชีร้าน</option>
                <option value="owner">เจ้าของจ่ายเอง</option>
              </select>
            </div>
            {remitForm.method === 'drawer' && (
              <div>
                <label className="saas-label">ลิ้นชักพนักงาน *</label>
                <select
                  required
                  value={remitForm.drawer_staff}
                  onChange={(e) => setRemitForm({ ...remitForm, drawer_staff: e.target.value })}
                  className="saas-select"
                >
                  {staffNameOptions.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div>
            <label className="saas-label">หมายเหตุ</label>
            <input
              type="text"
              value={remitForm.note}
              onChange={(e) => setRemitForm({ ...remitForm, note: e.target.value })}
              className="saas-input"
            />
          </div>
        </form>
      </Modal>

      {/* MODAL: Add Cash Out */}
      <Modal
        open={cashOutFormOpen}
        onClose={() => !savingRemit && setCashOutFormOpen(false)}
        title="บันทึกการเบิก / นำเงินสดออก"
        size="sm"
        footer={
          <>
            <button
              type="button"
              disabled={savingRemit}
              onClick={() => setCashOutFormOpen(false)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="cashout-form"
              disabled={savingRemit}
              className="saas-btn-primary"
            >
              {savingRemit ? 'กำลังบันทึก...' : 'บันทึกรายการ'}
            </button>
          </>
        }
      >
        <form noValidate id="cashout-form" onSubmit={(e) => {
            e.preventDefault();
            void once(() => handleSaveCashOut(e));
          }} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="saas-label">วันที่</label>
              <ThaiDateInput
                value={cashOutForm.date}
                onChange={(iso) => iso && setCashOutForm({ ...cashOutForm, date: iso })}
                className="w-full justify-between"
              />
            </div>
            <div>
              <label className="saas-label">ประเภท</label>
              <select
                value={cashOutForm.kind}
                onChange={(e) =>
                  setCashOutForm({ ...cashOutForm, kind: e.target.value as CashOut['kind'] })
                }
                className="saas-select"
              >
                <option value="owner">เจ้าของเก็บเงินสด</option>
                <option value="bank">นำฝากธนาคาร</option>
                <option value="advance">พนักงานเบิกล่วงหน้า</option>
                <option value="other">อื่นๆ</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="saas-label">ผู้รับ / พนักงาน</label>
              <input
                type="text"
                value={cashOutForm.person}
                onChange={(e) => setCashOutForm({ ...cashOutForm, person: e.target.value })}
                placeholder="ชื่อผู้รับเงิน"
                className="saas-input"
              />
            </div>
            <div>
              <label className="saas-label">จำนวนเงิน (฿) *</label>
              <input
                type="number"
                step="0.01"
                required
                value={cashOutForm.amount}
                onChange={(e) => setCashOutForm({ ...cashOutForm, amount: e.target.value })}
                className="saas-input tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="saas-label">จ่ายจาก</label>
              <select
                value={cashOutForm.paid_from}
                onChange={(e) => setCashOutForm({ ...cashOutForm, paid_from: e.target.value })}
                className="saas-select"
              >
                <option value="drawer">เงินสดในลิ้นชัก</option>
                <option value="bank">โอนจากบัญชีร้าน</option>
                <option value="owner">เจ้าของจ่ายเอง</option>
              </select>
            </div>
            {cashOutForm.paid_from === 'drawer' && (
              <div>
                <label className="saas-label">ลิ้นชักพนักงาน *</label>
                <select
                  required
                  value={cashOutForm.drawer_staff}
                  onChange={(e) =>
                    setCashOutForm({ ...cashOutForm, drawer_staff: e.target.value })
                  }
                  className="saas-select"
                >
                  {staffNameOptions.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div>
            <label className="saas-label">หมายเหตุ</label>
            <input
              type="text"
              value={cashOutForm.note}
              onChange={(e) => setCashOutForm({ ...cashOutForm, note: e.target.value })}
              className="saas-input"
            />
          </div>
        </form>
      </Modal>

      {/* MODAL: Add Cash In */}
      <Modal
        open={cashInFormOpen}
        onClose={() => !savingRemit && setCashInFormOpen(false)}
        title="บันทึกรับเงินอื่น"
        size="md"
        footer={
          <>
            <button
              type="button"
              disabled={savingRemit}
              onClick={() => setCashInFormOpen(false)}
              className="saas-btn-secondary min-h-[44px]"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="cashin-form"
              disabled={savingRemit}
              className="saas-btn-primary min-h-[44px]"
            >
              {savingRemit ? 'กำลังบันทึก...' : 'บันทึกรายการ'}
            </button>
          </>
        }
      >
        <form
          noValidate
          id="cashin-form"
          onSubmit={(e) => {
            e.preventDefault();
            void once(() => handleSaveCashIn(e));
          }}
          className="space-y-3.5"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="saas-label">วันที่</label>
              <ThaiDateInput
                value={cashInForm.date}
                onChange={(iso) => iso && setCashInForm({ ...cashInForm, date: iso })}
                className="w-full justify-between"
              />
            </div>
            <div>
              <label className="saas-label" htmlFor="cashin-amount">จำนวนเงิน (฿) *</label>
              <input
                id="cashin-amount"
                type="number"
                inputMode="decimal"
                step="0.01"
                required
                value={cashInForm.amount}
                onChange={(e) => setCashInForm({ ...cashInForm, amount: e.target.value })}
                className="saas-input tabular-nums"
              />
            </div>
          </div>

          <div>
            <span className="saas-label">ประเภท</span>
            <div role="group" aria-label="ประเภทรับเงินอื่น" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {CASHIN_KINDS.map((k) => {
                const selected = cashInForm.kind === k;
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setCashInForm({ ...cashInForm, kind: k })}
                    className={`min-h-[44px] rounded-lg border px-3 py-2 text-sm transition-colors ${
                      selected
                        ? 'border-sky-600 bg-sky-50 font-semibold text-sky-900'
                        : 'border-slate-300/90 bg-white font-medium text-slate-700 hover:border-slate-400/90 hover:bg-slate-50'
                    }`}
                  >
                    {CASHIN_KIND_LABELS[k]}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="saas-label" htmlFor="cashin-person">ผู้ส่ง / รายละเอียด</label>
            <input
              id="cashin-person"
              type="text"
              value={cashInForm.person}
              onChange={(e) => setCashInForm({ ...cashInForm, person: e.target.value })}
              className="saas-input"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <span className="saas-label">เข้าที่</span>
              <div role="group" aria-label="เข้าที่" className="grid grid-cols-2 gap-2">
                {(['drawer', 'bank'] as const).map((dest) => {
                  const selected = cashInForm.paid_to === dest;
                  return (
                    <button
                      key={dest}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setCashInForm({ ...cashInForm, paid_to: dest })}
                      className={`min-h-[44px] rounded-lg border px-3 py-2 text-sm transition-colors ${
                        selected
                          ? 'border-sky-600 bg-sky-50 font-semibold text-sky-900'
                          : 'border-slate-300/90 bg-white font-medium text-slate-700 hover:border-slate-400/90 hover:bg-slate-50'
                      }`}
                    >
                      {PAID_TO_LABELS[dest]}
                    </button>
                  );
                })}
              </div>
            </div>
            {cashInForm.paid_to === 'drawer' && (
              <div>
                <label className="saas-label" htmlFor="cashin-staff">ลิ้นชักพนักงาน *</label>
                <select
                  id="cashin-staff"
                  required
                  value={cashInForm.drawer_staff}
                  onChange={(e) =>
                    setCashInForm({ ...cashInForm, drawer_staff: e.target.value })
                  }
                  className="saas-select"
                >
                  {staffNameOptions.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div>
            <label className="saas-label" htmlFor="cashin-note">หมายเหตุ</label>
            <input
              id="cashin-note"
              type="text"
              value={cashInForm.note}
              onChange={(e) => setCashInForm({ ...cashInForm, note: e.target.value })}
              className="saas-input"
            />
          </div>
        </form>
      </Modal>

      {/* Pending Transfers Verification Modal */}
      <Modal
        open={transferModalOpen}
        onClose={() => {
          setTransferModalOpen(false);
          setRejectingTransferId(null);
          setTransferSlips({});
        }}
        size="md"
        title={`ตรวจเงินโอนรอตรวจสอบ (${pendingTransfers.length})`}
        subtitle={`ประจำวันที่ ${formatDateThai(closeDate)} · ยืนยันแล้วระบบจะอัปเดตยอดปิดทันที`}
        footer={
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                setTransferModalOpen(false);
                setRejectingTransferId(null);
                setTransferSlips({});
              }}
              className="saas-btn-secondary min-h-[44px]"
            >
              ปิด
            </button>
          </div>
        }
      >
        {pendingTransfers.length === 0 ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-6 text-center text-sm font-medium text-emerald-800">
            ตรวจสอบเงินโอนครบทุกรายการแล้ว
          </div>
        ) : (
          <div className="space-y-2.5">
            {pendingTransfers.map((p) => {
              const busy = verifyingTransferId === p.id;
              const isRejecting = rejectingTransferId === p.id;
              const bill = pendingBillMap[p.bill_id];
              const plateText = [bill?.snapshot?.plate, bill?.snapshot?.prov]
                .filter(Boolean)
                .join(' ')
                .trim();
              const custText = bill?.snapshot?.name
                ? `${bill.snapshot.prefix || ''}${bill.snapshot.name}`.trim()
                : '';
              const billFiles = pendingFilesByBill[p.bill_id] || [];
              const openSlips = transferSlips[p.id];
              const slipLoading = loadingSlipId === p.id;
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
                        <span className="saas-badge saas-badge-slate tabular-nums">
                          บิล {bill?.bill_no || `#${p.bill_id}`}
                        </span>
                      </div>
                      {(plateText || custText) && (
                        <div className="mt-1 text-sm font-medium text-slate-800 [overflow-wrap:anywhere]">
                          {[plateText ? `ทะเบียน ${plateText}` : '', custText]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      )}
                      <div className="mt-1 text-xs text-slate-600 tabular-nums">
                        เวลา {formatTimeHM(p.paid_at)} น. · รับโดย {p.by_name || '-'}
                      </div>
                      {p.note && (
                        <div className="mt-0.5 text-xs text-slate-500 [overflow-wrap:anywhere]">
                          หมายเหตุ: {p.note}
                        </div>
                      )}
                    </div>

                    {!isRejecting && (
                      <div className="flex flex-wrap items-center gap-2">
                        {billFiles.length > 0 && (
                          <button
                            type="button"
                            disabled={slipLoading}
                            aria-expanded={Boolean(openSlips)}
                            onClick={() => void handleToggleTransferSlips(p)}
                            className="saas-btn-secondary min-h-[44px] px-3 text-xs"
                          >
                            <FileText className="h-4 w-4" />
                            {slipLoading
                              ? 'กำลังโหลด...'
                              : openSlips
                                ? 'ซ่อนสลิป'
                                : billFiles.length > 1
                                  ? `ดูสลิป (${billFiles.length})`
                                  : 'ดูสลิป'}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleVerifyCloseTransfer(p)}
                          className="saas-btn-success min-h-[44px] px-3.5 text-xs"
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          {busy ? 'กำลังยืนยัน...' : 'ยืนยันเงินเข้า'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setRejectingTransferId(p.id);
                            setRejectTransferReason('ไม่พบยอดเงินเข้าบัญชี');
                          }}
                          className="saas-btn-secondary min-h-[44px] border-rose-200 px-3 text-xs text-rose-600 hover:bg-rose-50"
                        >
                          <X className="h-4 w-4" />
                          ไม่พบยอด
                        </button>
                      </div>
                    )}
                  </div>

                  {openSlips && (
                    <div className="mt-3 flex flex-wrap gap-3 border-t border-amber-200/80 pt-3">
                      {openSlips.map((f) => (
                        <a
                          key={f.id}
                          href={f.url}
                          target="_blank"
                          rel="noreferrer"
                          className="block rounded-lg border border-slate-200 bg-white p-2 text-sm text-sky-700 underline-offset-2 hover:underline"
                        >
                          {f.kind === 'image' ? (
                            <img
                              src={f.url}
                              alt={f.file_name || 'สลิปโอนเงิน'}
                              className="max-h-72 max-w-full object-contain"
                            />
                          ) : (
                            f.file_name || 'เปิดไฟล์ PDF'
                          )}
                        </a>
                      ))}
                    </div>
                  )}

                  {isRejecting && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-amber-200/80 pt-3">
                      <input
                        type="text"
                        value={rejectTransferReason}
                        onChange={(e) => setRejectTransferReason(e.target.value)}
                        placeholder="ระบุเหตุผลที่ปฏิเสธ"
                        className="saas-input min-w-[180px] flex-1"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setRejectingTransferId(null)}
                        className="saas-btn-secondary min-h-[44px] px-3 text-xs"
                      >
                        ยกเลิก
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRejectCloseTransfer(p)}
                        className="saas-btn-danger min-h-[44px] px-3 text-xs"
                      >
                        {busy ? 'กำลังบันทึก...' : 'ยืนยันปฏิเสธ'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      <ConfirmModal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={() =>
          once(async () => {
            if (!deleting) return;
            setDeleteBusy(true);
            await deleting.run();
            setDeleteBusy(false);
            setDeleting(null);
          })
        }
        title="ลบรายการนี้หรือไม่"
        message={
          <>
            <p className="font-semibold text-slate-900">{deleting?.text}</p>
            <p className="mt-1">ลบแล้วเรียกคืนไม่ได้ และยอดปิดของวันนั้นจะเปลี่ยน</p>
          </>
        }
        confirmLabel="ลบรายการ"
        cancelLabel="ไม่ลบ"
        danger
        loading={deleteBusy}
      />
    </div>
  );
}
