import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import {
  AlertTriangle,
  Banknote,
  Check,
  CheckCircle2,
  Crown,
  Download,
  Landmark,
  Plus,
  RefreshCw,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  AuthUser,
  Branch,
  CashClose,
  CashOut,
  CloseAck,
  ExpRequest,
  Expense,
  Payment,
  Remit,
  StaffMember,
} from '../lib/types.ts';
import { api, friendlyErr } from '../lib/api.ts';
import {
  DAY_MS,
  formatDateThai,
  formatDateTimeThai,
  formatTimeHM,
  money,
  round2,
  toIsoDate,
} from '../lib/format.ts';
import { closeChanged, keepTyped, lastFloats, needsCount } from '../lib/daily.ts';
import { monthMoney } from '../lib/owner-money.ts';
import type { CloseRow, LiveRow } from '../lib/owner-check.ts';
import { ConfirmModal, Modal } from '../components/Modal.tsx';
import { OwnerDayCheck, type PendingTransfer } from '../components/OwnerDayCheck.tsx';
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

interface StaffDrawerDraft {
  staffName: string;
  cash: number;
  transfer: number;
  card: number;
  other: number;
  cashOut: number;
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

interface OwnerOverviewData {
  day: string;
  prev_from: string;
  prev_to: string;
  branches: OwnerBranchOverview[];
}

/** สรุปเดือนนี้: แยกเงินของร้านกับเงินที่เก็บแทนลูกค้าแล้วต้องนำส่ง */
function MonthMoneyTable({ m }: { m: ReturnType<typeof monthMoney> }) {
  const row = (label: string, value: number, strong = false) => (
    <div
      className={`flex items-baseline justify-between gap-4 px-4 py-2.5 ${
        strong ? 'bg-slate-50 font-bold text-slate-900' : 'text-slate-700'
      }`}
    >
      <dt>{label}</dt>
      <dd className="shrink-0 tabular-nums">{money(value)}</dd>
    </div>
  );
  return (
    <div className="mt-4 grid grid-cols-1 gap-4 text-sm lg:grid-cols-2">
      <section className="overflow-hidden rounded-lg border border-slate-200">
        <h4 className="border-b border-slate-200 px-4 py-2.5 font-semibold text-slate-900">
          รายได้ของร้าน เดือนนี้ (บาท)
        </h4>
        <dl className="divide-y divide-slate-100">
          {row('ยอดบิลทั้งหมด', m.total)}
          {row('หัก เงินที่เก็บแทนลูกค้า', m.held ? -m.held : 0)}
          {row('รายได้ของร้าน', m.shop, true)}
          {row('หัก รายจ่าย', m.expense ? -m.expense : 0)}
          {row('คงเหลือหลังหักรายจ่าย', m.left, true)}
        </dl>
      </section>
      <section className="overflow-hidden rounded-lg border border-slate-200">
        <h4 className="border-b border-slate-200 px-4 py-2.5 font-semibold text-slate-900">
          เงินที่ต้องนำส่ง เดือนนี้ (บาท)
        </h4>
        <dl className="divide-y divide-slate-100">
          {row('เก็บแทนลูกค้า (ภาษี พ.ร.บ. ประกัน)', m.held)}
          {row('นำส่งแล้ว', m.remitted ? -m.remitted : 0)}
          {row('ยังไม่ได้นำส่ง', m.toRemit, true)}
        </dl>
        <p className="border-t border-slate-100 px-4 py-2.5 text-xs text-slate-600">
          {m.overRemit > 0
            ? `นำส่งมากกว่าที่เก็บเดือนนี้ ${money(m.overRemit)} บาท อาจเป็นยอดของเดือนก่อน`
            : 'คิดจากบิลที่เปิดเดือนนี้ รวมบิลที่ลูกค้ายังค้างชำระ'}
        </p>
      </section>
    </div>
  );
}

function bkkDayRange(isoDate: string): [string, string] {
  const start = new Date(`${isoDate}T00:00:00+07:00`);
  const end = new Date(start.getTime() + DAY_MS);
  return [start.toISOString(), end.toISOString()];
}

function downloadCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number>>,
): void {
  const esc = (cell: string | number): string => {
    const s = String(cell ?? '');
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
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
  const [closeAck, setCloseAck] = useState<CloseAck | null>(null);
  /** ลิ้นชักที่ปิดแล้วแต่กดเปิดดูหรือแก้อยู่ (สาขา|วันที่|ชื่อ) */
  const [openClosed, setOpenClosed] = useState<string[]>([]);
  const [savingStaff, setSavingStaff] = useState<string | null>(null);
  const [extraStaffName, setExtraStaffName] = useState('');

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
  const [remitLoading, setRemitLoading] = useState(false);
  const [remitFormOpen, setRemitFormOpen] = useState(false);
  const [cashOutFormOpen, setCashOutFormOpen] = useState(false);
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
  const [savingRemit, setSavingRemit] = useState(false);

  // --- TAB 4: OWNER OVERVIEW ---
  const [prevFloats, setPrevFloats] = useState<ReturnType<typeof lastFloats>>(() => new Map());
  const [ownerDate, setOwnerDate] = useState(todayIso);
  const [ownerData, setOwnerData] = useState<OwnerOverviewData | null>(null);
  const [ownerLoading, setOwnerLoading] = useState(false);

  // Load branch staff names for drawer dropdowns
  useEffect(() => {
    if (!branch) return;
    void api
      .from<StaffMember>('staff')
      .select('user_id,username,full_name,role,branch_id,active')
      .eq('active', 1)
      .order('full_name')
      .then((res) => {
        if (!res.error && res.data) {
          setBranchStaff(
            res.data.filter(
              (s) => s.branch_id === branch.id || s.role === 'owner',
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
      const [t0, t1] = bkkDayRange(closeDate);
      const [payRes, ccRes, ackRes, expRes, remRes, outRes, prevRes] = await Promise.all([
        api
          .from<Payment>('payments')
          .select('*')
          .eq('branch_id', branch.id)
          .eq('rejected', 0)
          .gte('paid_at', t0)
          .lt('paid_at', t1)
          .limit(500),
        api
          .from<CashClose>('cash_closes')
          .select('*')
          .eq('branch_id', branch.id)
          .eq('close_date', closeDate)
          .order('staff_name'),
        api
          .from<CloseAck>('close_acks')
          .select('*')
          .eq('branch_id', branch.id)
          .eq('close_date', closeDate)
          .maybeSingle(),
        api
          .from<Expense>('expenses')
          .select('*')
          .eq('branch_id', branch.id)
          .eq('exp_date', closeDate)
          .eq('paid_from', 'drawer'),
        api
          .from<Remit>('remits')
          .select('*')
          .eq('branch_id', branch.id)
          .eq('remit_date', closeDate)
          .eq('method', 'drawer'),
        api
          .from<CashOut>('cash_outs')
          .select('*')
          .eq('branch_id', branch.id)
          .eq('out_date', closeDate)
          .eq('paid_from', 'drawer'),
        api
          .from<CashClose>('cash_closes')
          .select('staff_name,close_date,float_cash')
          .eq('branch_id', branch.id)
          .lt('close_date', closeDate)
          .order('close_date', { ascending: false })
          .limit(60),
      ]);
      const floats = lastFloats(prevRes.data || []);
      setPrevFloats(floats);

      const pays = payRes.data || [];
      const pend = pays.filter((p) => p.kind === 'pay' && !p.verified && !p.rejected);
      setPendingTransfers(pend);
      setCloseAck(ackRes.data || null);

      const verifiedPays = pays.filter((p) => p.kind === 'refund' || Boolean(p.verified));
      const closes = ccRes.data || [];
      const closeMap = new Map<string, CashClose>();
      for (const c of closes) closeMap.set(c.staff_name, c);

      // Compute drawer outflows per staff
      const outByStaff = new Map<string, number>();
      const addOut = (staff: string, amt: number) => {
        const k = (staff || '').trim() || 'ไม่ระบุ';
        outByStaff.set(k, round2((outByStaff.get(k) || 0) + (Number(amt) || 0)));
      };
      for (const e of expRes.data || []) addOut(e.drawer_staff, e.amount);
      for (const r of remRes.data || []) addOut(r.drawer_staff, r.amount);
      for (const o of outRes.data || []) addOut(o.drawer_staff, o.amount);

      // Group verified payments by staff_name (matches backend hook exact logic)
      const payByStaff = new Map<
        string,
        { cash: number; transfer: number; card: number; other: number }
      >();
      for (const p of verifiedPays) {
        const staff = (p.by_name || '').trim() || 'ไม่ระบุ';
        const cur = payByStaff.get(staff) || { cash: 0, transfer: 0, card: 0, other: 0 };
        const amt = p.kind === 'refund' ? -Math.abs(Number(p.amount) || 0) : Number(p.amount) || 0;
        const m = p.method || '';
        if (/สด/.test(m)) cur.cash = round2(cur.cash + amt);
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
      if (staffNames.size === 0 && user.name) {
        staffNames.add(user.name);
      }

      const drafts: StaffDrawerDraft[] = [...staffNames].sort().map((staffName) => {
        const p = payByStaff.get(staffName) || { cash: 0, transfer: 0, card: 0, other: 0 };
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
  }, [branch, closeDate, user.name, onNotify]);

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
      const [rRes, oRes] = await Promise.all([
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
      ]);
      if (rRes.error) throw new Error(rRes.error.message);
      if (oRes.error) throw new Error(oRes.error.message);
      setRemits(rRes.data || []);
      setCashOuts(oRes.data || []);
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
      const res = await api.rpc<OwnerOverviewData>('owner_overview', {
        p_day: ownerDate,
        p_pass: settings.passthru,
      });
      if (res.error) throw new Error(res.error.message);
      setOwnerData(res.data || null);
    } catch (err) {
      onNotify(friendlyErr(err, 'โหลดหน้าตรวจเงินไม่สำเร็จ'), 'error');
    } finally {
      setOwnerLoading(false);
    }
  }, [isOwner, ownerDate, settings.passthru, onNotify]);

  useEffect(() => {
    if (activeTab === 'close') void loadCloseData();
    else if (activeTab === 'expense') void loadExpenses();
    else if (activeTab === 'remit') void loadRemits();
    else if (activeTab === 'owner' && isOwner) void loadOwnerOverview();
  }, [activeTab, isOwner, loadCloseData, loadExpenses, loadRemits, loadOwnerOverview, refreshKey]);

  // --- ACTIONS: CLOSE ---
  const handleSaveClose = async (draft: StaffDrawerDraft) => {
    if (!branch) return;
    const expected = round2(draft.cash + (Number(draft.floatCash) || 0) - draft.cashOut);
    if (needsCount(expected, draft.countedCash)) {
      onNotify('กรุณานับเงินสดในลิ้นชักแล้วกรอกยอดที่นับได้ก่อน', 'error');
      document.getElementById(`counted-${draft.staffName}`)?.focus();
      return;
    }
    setSavingStaff(draft.staffName);
    try {
      const counted = draft.countedCash.trim() === '' ? null : Number(draft.countedCash);
      if (counted !== null && Number.isNaN(counted)) {
        onNotify('กรุณากรอกยอดเงินสดที่นับได้เป็นตัวเลข', 'error');
        return;
      }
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
        const res = await api.from('expenses').insert({
          branch_id: branch.id,
          exp_date: expForm.date,
          category: expForm.category,
          amount: amt,
          paid_from: expForm.paid_from,
          drawer_staff: expForm.paid_from === 'drawer' ? expForm.drawer_staff.trim() : '',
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
        round2(d.cash).toFixed(2),
        round2(d.transfer).toFixed(2),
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
        'เงินสดรับ',
        'เงินโอน',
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

  const handleExportExpensesCsv = () => {
    const rows = expenses.map((e) => [
      formatDateThai(e.exp_date),
      e.category,
      e.note || '',
      round2(Number(e.amount) || 0).toFixed(2),
      `${PAID_FROM_LABELS[e.paid_from] || e.paid_from || ''}${
        e.paid_from === 'drawer' && e.drawer_staff ? ` (${e.drawer_staff})` : ''
      }`,
      e.by_name || '',
    ]);
    downloadCsv(
      `รายจ่าย-${expFrom}-ถึง-${expTo}.csv`,
      ['วันที่', 'หมวดหมู่', 'รายละเอียด', 'จำนวนเงิน', 'จ่ายจาก', 'ผู้บันทึก'],
      rows,
    );
    onNotify('ส่งออกไฟล์ Excel (CSV) รายจ่ายเรียบร้อย', 'success');
  };

  const TABS: Array<{ key: FinanceTab; label: string; icon: typeof Wallet; ownerOnly?: boolean }> = [
    { key: 'close', label: 'ปิดยอด', icon: Wallet },
    { key: 'expense', label: 'รายจ่าย', icon: Banknote },
    { key: 'remit', label: 'ส่งเงิน / นำเงินออก', icon: Landmark },
    { key: 'owner', label: 'ตรวจเงิน', icon: Crown, ownerOnly: true },
  ];

  const visibleTabs = TABS.filter((t) => !t.ownerOnly || isOwner);
  const pendingExpReqs = expRequests.filter((r) => r.status === 'pending');

  // Owner totals
  const ownerTotals = useMemo(() => {
    if (!ownerData) return null;
    const brs = ownerData.branches;
    return {
      bills: brs.reduce((s, b) => s + b.today.bills, 0),
      cash: brs.reduce((s, b) => s + b.today.cash, 0),
      tr: brs.reduce((s, b) => s + b.today.tr, 0),
      card: brs.reduce((s, b) => s + b.today.card, 0),
      confirmed: brs.reduce((s, b) => s + b.today.cash + b.today.tr + b.today.card + b.today.other, 0),
      pendN: brs.reduce((s, b) => s + b.today.pend_n, 0),
      pendSum: brs.reduce((s, b) => s + b.today.pend_sum, 0),
      drawerOut: brs.reduce((s, b) => s + b.out.drawer, 0),
      exp: brs.reduce((s, b) => s + b.out.exp, 0),
      mtdRecv: brs.reduce((s, b) => s + b.mtd.recv, 0),
      month: monthMoney(
        {
          total: brs.reduce((s, b) => s + b.mtd.total, 0),
          pass: brs.reduce((s, b) => s + b.mtd.pass, 0),
          expense: brs.reduce((s, b) => s + b.mtd.expense, 0),
        },
        brs.reduce((s, b) => s + b.follow.remit_paid_mtd, 0),
      ),
      prevRecv: brs.reduce((s, b) => s + b.prev.recv, 0),
    };
  }, [ownerData]);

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
      const isLocked = Boolean(d.closedRow) && !isMgr;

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
            <dl className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm tabular-nums">
              <div className="flex items-center justify-between gap-3 px-4 py-2">
                <dt>
                  <label htmlFor={`float-${d.staffName}`} className="text-slate-700">
                    เงินทอนตั้งต้น
                  </label>
                  {!d.closedRow && prevFloats.get(d.staffName) && (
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
              <div className="flex justify-between gap-3 px-4 py-2.5">
                <dt className="text-slate-700">บวก เงินสดรับ</dt>
                <dd className="text-slate-900">{money(d.cash)}</dd>
              </div>
              <div className="flex justify-between gap-3 px-4 py-2.5">
                <dt className="text-slate-700">หัก จ่ายจากลิ้นชัก</dt>
                <dd className="text-slate-900">
                  {d.cashOut > 0 ? `-${money(d.cashOut)}` : money(0)}
                </dd>
              </div>
              <div className="flex justify-between gap-3 bg-slate-50 px-4 py-2.5 font-semibold text-slate-900">
                <dt>เงินสดที่ควรมี</dt>
                <dd>{money(expectedCash)}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-2">
                <dt>
                  <label
                    htmlFor={`counted-${d.staffName}`}
                    className="font-semibold text-slate-900"
                  >
                    นับได้จริง
                  </label>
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
                    className="saas-input text-right font-semibold tabular-nums"
                  />
                </dd>
              </div>
              <div className="flex min-h-[45px] items-center justify-between gap-3 bg-slate-50 px-4 py-2 font-semibold">
                <dt className="text-slate-900">ผลต่าง</dt>
                <dd
                  aria-live="polite"
                  className={
                    diff === null
                      ? 'font-normal text-slate-500'
                      : Math.abs(diff) < 0.005
                        ? 'text-emerald-700'
                        : 'text-rose-700'
                  }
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
              <input
                type="text"
                disabled={isLocked}
                value={d.note}
                onChange={(e) => updateDraft({ note: e.target.value })}
                placeholder="หมายเหตุปิดยอด (ถ้ามี)"
                className="saas-input"
              />
            </div>
          </div>

          {!isLocked && (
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
                  : 'ดูว่าใครเงินขาดหรือเกิน แล้วกดรับรองยอด'}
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
              <button
                type="button"
                onClick={() => void loadCloseData()}
                className="saas-btn-secondary"
              >
                <RefreshCw className={`h-4 w-4 ${closeLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
              <button
                type="button"
                disabled={drawerDrafts.length === 0}
                onClick={handleExportCloseCsv}
                className="saas-btn-secondary"
              >
                <Download className="h-4 w-4" />
                ส่งออก Excel
              </button>
            </div>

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
          </div>

          {/* Pending transfer warning */}
          {pendingTransfers.length > 0 && (
            <div className="saas-card flex items-start gap-3 p-4">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div className="text-sm">
                <div className="font-semibold text-slate-900 tabular-nums">
                  ยังมีเงินโอนรอตรวจสอบ {pendingTransfers.length} รายการ (รวม{' '}
                  {money(pendingTransfers.reduce((s, p) => s + Number(p.amount || 0), 0))} ฿)
                </div>
                <p className="mt-0.5 text-xs text-slate-600">
                  ยอดเงินโอนที่ยังไม่ยืนยันจะยังไม่ถูกนับรวมในยอดปิดประจำวัน
                  {!isMgr && ' — พนักงานจะไม่สามารถบันทึกปิดยอดได้จนกว่าจะตรวจสอบเงินโอนครบถ้วน'}
                </p>
              </div>
            </div>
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
                    <li key={d.staffName} className="px-4 py-3 sm:px-5">
                      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 md:grid-cols-[minmax(0,5fr)_minmax(0,5fr)_minmax(0,3fr)_auto]">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 [overflow-wrap:anywhere]">
                            {d.staffName}
                          </div>
                          <div className="text-xs text-slate-600">
                            ปิดโดย {row.closed_by_name} {formatTimeHM(row.updated_at || row.created_at)} น.
                          </div>
                        </div>
                        <div
                          className={`text-right text-sm font-semibold tabular-nums md:order-3 ${
                            d.changed
                              ? 'text-amber-800'
                              : diff === null ? 'text-slate-600' : even ? 'text-emerald-700' : 'text-rose-700'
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
              <button
                type="button"
                onClick={() => void loadExpenses()}
                className="saas-btn-secondary min-h-[40px] px-3 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${expLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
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
                        {e.note || '–'}
                        {e.by_name ? ` · โดย ${e.by_name}` : ''}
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
                            className="rounded-lg p-2.5 text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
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
      {activeTab === 'remit' && (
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
              <button
                type="button"
                onClick={() => void loadRemits()}
                className="saas-btn-secondary min-h-[40px] px-3 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${remitLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setRemitFormOpen(true)}
                className="saas-btn-primary min-h-[40px] text-xs"
              >
                <Plus className="h-4 w-4" />
                บันทึกเงินนำส่ง
              </button>
              <button
                type="button"
                onClick={() => setCashOutFormOpen(true)}
                className="saas-btn-primary min-h-[40px] text-xs"
              >
                <Plus className="h-4 w-4" />
                เบิก/นำเงินสดออก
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
                            className="rounded-lg p-2.5 text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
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
                            className="rounded-lg p-2.5 text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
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
              <button
                type="button"
                onClick={() => void loadOwnerOverview()}
                className="saas-btn-secondary"
              >
                <RefreshCw className={`h-4 w-4 ${ownerLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
            </div>
          </div>

          {ownerLoading && !ownerData ? (
            <div className="saas-card saas-empty">กำลังโหลดข้อมูลทุกสาขา...</div>
          ) : ownerTotals && ownerData ? (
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

              <div className="pt-4">
                <h2 className="text-base font-bold text-slate-900">ยอดวันนี้และเดือนนี้</h2>
                <p className="mt-0.5 text-sm text-slate-600">
                  เทียบช่วงเดือนก่อน {formatDateThai(ownerData.prev_from)} –{' '}
                  {formatDateThai(ownerData.prev_to)}
                </p>
              </div>

              {/* Aggregate KPIs */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="saas-stat-card">
                  <div className="saas-kpi-label">รับชำระยืนยันแล้ววันนี้</div>
                  <div className="saas-kpi-value mt-1.5 text-emerald-700">
                    {money(ownerTotals.confirmed)} ฿
                  </div>
                  <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
                    สด {money(ownerTotals.cash)} · โอน {money(ownerTotals.tr)} · บัตร{' '}
                    {money(ownerTotals.card)}
                  </div>
                </div>

                <div className="saas-stat-card">
                  <div className="saas-kpi-label">เงินโอนรอตรวจสอบ</div>
                  <div
                    className={`saas-kpi-value mt-1.5 ${
                      ownerTotals.pendN > 0 ? 'text-amber-600' : 'text-slate-900'
                    }`}
                  >
                    {money(ownerTotals.pendSum)} ฿
                  </div>
                  <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
                    {ownerTotals.pendN} รายการรอตรวจสลิป
                  </div>
                </div>

                <div className="saas-stat-card">
                  <div className="saas-kpi-label">รายจ่าย / นำออกจากลิ้นชัก</div>
                  <div className="saas-kpi-value mt-1.5 text-rose-600">
                    {money(ownerTotals.exp)} ฿
                  </div>
                  <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
                    เงินสดออกจากลิ้นชักรวม {money(ownerTotals.drawerOut)} ฿
                  </div>
                </div>

                <div className="saas-stat-card">
                  <div className="saas-kpi-label whitespace-nowrap">รับชำระเดือนนี้</div>
                  <div className="saas-kpi-value mt-1.5 text-sky-700">
                    {money(ownerTotals.mtdRecv)} ฿
                  </div>
                  <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
                    เดือนก่อนช่วงเดียวกัน {money(ownerTotals.prevRecv)} ฿
                  </div>
                  <div className="mt-1 text-xs text-slate-500 tabular-nums">
                    เงินของร้านหลังหักรายจ่าย {money(ownerTotals.month.left)} ฿
                  </div>
                </div>
              </div>

              {/* Per-Branch Cards */}
              <div className="space-y-3">
                {ownerData.branches.map((b) => {
                  const confirmed = b.today.cash + b.today.tr + b.today.card + b.today.other;
                  const cashInDrawer = round2(b.today.cash + b.close.float - b.out.drawer);
                  return (
                    <div key={b.id} className="saas-card overflow-hidden">
                      <div className="saas-section-header">
                        <div>
                          <h3 className="text-base font-bold tracking-tight text-slate-900">
                            สาขา {b.name} ({b.code})
                          </h3>
                          <p className="text-xs text-slate-500 tabular-nums">
                            บิลวันนี้ {b.today.bills} บิล · รถยนต์ {b.today.car} · จยย. {b.today.moto} · ตรวจสภาพ {b.today.insp}
                          </p>
                        </div>
                      </div>

                      <div className="p-5">
                        <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                          <div className="saas-stat-card p-3">
                            <div className="saas-kpi-label">รับยืนยันวันนี้</div>
                            <div className="mt-1 text-sm font-bold text-emerald-700 tabular-nums">
                              {money(confirmed)} ฿
                            </div>
                          </div>
                          <div className="saas-stat-card p-3">
                            <div className="saas-kpi-label">โอนรอตรวจ</div>
                            <div className="mt-1 text-sm font-bold text-amber-700 tabular-nums">
                              {money(b.today.pend_sum)} ฿ ({b.today.pend_n})
                            </div>
                          </div>
                          <div className="saas-stat-card p-3">
                            <div className="saas-kpi-label">เงินสดคงเหลือลิ้นชัก</div>
                            <div className="mt-1 text-sm font-bold text-slate-900 tabular-nums">
                              {money(cashInDrawer)} ฿
                            </div>
                          </div>
                          <div className="saas-stat-card p-3">
                            <div className="saas-kpi-label">รายจ่ายวันนี้</div>
                            <div className="mt-1 text-sm font-bold text-rose-600 tabular-nums">
                              {money(b.out.exp)} ฿ ({b.out.exp_n})
                            </div>
                          </div>
                        </div>

                        <MonthMoneyTable m={monthMoney(b.mtd, b.follow.remit_paid_mtd)} />

                        {/* Follow-ups / Alerts */}
                        <div className="mt-3.5 flex flex-wrap gap-2">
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
                      </div>
                    </div>
                  );
                })}
              </div>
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
            <select
              required
              value={expForm.category}
              onChange={(e) => setExpForm({ ...expForm, category: e.target.value })}
              className="saas-select"
            >
              <option value="" disabled>
                เลือกหมวดหมู่
              </option>
              {(settings.exp_cats.length ? settings.exp_cats : ['ค่าน้ำมัน', 'ค่าอุปกรณ์', 'ค่าอาหาร', 'อื่นๆ']).map(
                (c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ),
              )}
            </select>
          </div>

          {isMgr && (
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
