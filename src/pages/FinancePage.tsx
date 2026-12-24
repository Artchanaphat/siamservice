import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  Check,
  CheckCircle2,
  Crown,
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
  money,
  round2,
  toIsoDate,
} from '../lib/format.ts';
import { Modal } from '../components/Modal.tsx';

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
    transfers: Array<{ id: number; bill_no: string; plate: string; amt: number }>;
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
  };
}

interface OwnerOverviewData {
  day: string;
  prev_from: string;
  prev_to: string;
  branches: OwnerBranchOverview[];
}

function bkkDayRange(isoDate: string): [string, string] {
  const start = new Date(`${isoDate}T00:00:00+07:00`);
  const end = new Date(start.getTime() + DAY_MS);
  return [start.toISOString(), end.toISOString()];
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
  const [ackNote, setAckNote] = useState('');
  const [savingStaff, setSavingStaff] = useState<string | null>(null);
  const [acking, setAcking] = useState(false);
  const [extraStaffName, setExtraStaffName] = useState('');

  // --- TAB 2: EXPENSE & REQUESTS ---
  const [expFrom, setExpFrom] = useState(monthStartIso);
  const [expTo, setExpTo] = useState(todayIso);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [expRequests, setExpRequests] = useState<ExpRequest[]>([]);
  const [expLoading, setExpLoading] = useState(false);
  const [expModalOpen, setExpModalOpen] = useState(false);
  const [expForm, setExpForm] = useState({
    date: todayIso,
    category: settings.exp_cats[0] || 'อื่นๆ',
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
      const [payRes, ccRes, ackRes, expRes, remRes, outRes] = await Promise.all([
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
      ]);

      const pays = payRes.data || [];
      const pend = pays.filter((p) => p.kind === 'pay' && !p.verified && !p.rejected);
      setPendingTransfers(pend);
      setCloseAck(ackRes.data || null);
      setAckNote(ackRes.data?.ack_note || '');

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
        const outAmt = closed ? Number(closed.cash_out) || 0 : outByStaff.get(staffName) || 0;
        return {
          staffName,
          cash: p.cash,
          transfer: p.transfer,
          card: p.card,
          other: p.other,
          cashOut: outAmt,
          floatCash: closed ? String(closed.float_cash ?? 0) : '0',
          countedCash:
            closed && closed.counted_cash != null ? String(closed.counted_cash) : '',
          note: closed?.note || '',
          closedRow: closed,
        };
      });
      setDrawerDrafts(drafts);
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
      onNotify(friendlyErr(err, 'โหลดภาพรวมเจ้าของไม่สำเร็จ'), 'error');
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
      onNotify(`บันทึกปิดยอดของ ${draft.staffName} เรียบร้อย`, 'success');
      onDataChanged();
      void loadCloseData();
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกปิดยอดไม่สำเร็จ'), 'error');
    } finally {
      setSavingStaff(null);
    }
  };

  const handleAckClose = async () => {
    if (!branch || !isOwner) return;
    setAcking(true);
    try {
      const res = await api.rpc('ack_close', {
        p_branch: branch.id,
        p_day: closeDate,
        p_note: ackNote.trim(),
      });
      if (res.error) throw new Error(res.error.message);
      onNotify('รับทราบปิดยอดประจำวันเรียบร้อย', 'success');
      onDataChanged();
      void loadCloseData();
    } catch (err) {
      onNotify(friendlyErr(err, 'รับทราบปิดยอดไม่สำเร็จ'), 'error');
    } finally {
      setAcking(false);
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
        floatCash: '0',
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
        category: settings.exp_cats[0] || 'อื่นๆ',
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

  const TABS: Array<{ key: FinanceTab; label: string; icon: typeof Wallet; ownerOnly?: boolean }> = [
    { key: 'close', label: 'ปิดยอดประจำวัน', icon: Wallet },
    { key: 'expense', label: 'รายจ่าย & คำขอเบิก', icon: Banknote },
    { key: 'remit', label: 'ส่งเงิน & เบิกเงินสด', icon: Landmark },
    { key: 'owner', label: 'ภาพรวมเจ้าของ', icon: Crown, ownerOnly: true },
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
      mtdExp: brs.reduce((s, b) => s + b.mtd.expense, 0),
      prevRecv: brs.reduce((s, b) => s + b.prev.recv, 0),
    };
  }, [ownerData]);

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">การเงินและบัญชีร้าน</h1>
          <p className="text-sm text-slate-500">
            ปิดยอดเงินสดแยกรายพนักงาน รายจ่าย เงินนำส่ง และภาพรวมทุกสาขา
          </p>
        </div>

        <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
          {visibleTabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onTabChange(t.key)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors sm:text-sm ${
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

      {/* TAB 1: DAILY CASH CLOSE */}
      {activeTab === 'close' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="text-xs font-semibold text-slate-500">วันที่ปิดยอด</label>
              <input
                type="date"
                value={closeDate}
                onChange={(e) => setCloseDate(e.target.value)}
                className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-medium focus:border-sky-500 focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void loadCloseData()}
                className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className={`h-4 w-4 ${closeLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={extraStaffName}
                onChange={(e) => setExtraStaffName(e.target.value)}
                aria-label="เพิ่มลิ้นชักพนักงาน"
                className="h-9 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-700"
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
                  className="h-9 rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  เพิ่ม
                </button>
              )}
            </div>
          </div>

          {/* Pending transfer warning */}
          {pendingTransfers.length > 0 && (
            <div className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div className="text-sm">
                <div className="font-bold">
                  ยังมีเงินโอนรอตรวจสอบ {pendingTransfers.length} รายการ (รวม{' '}
                  {money(pendingTransfers.reduce((s, p) => s + Number(p.amount || 0), 0))} ฿)
                </div>
                <p className="mt-0.5 text-xs text-amber-800">
                  ยอดเงินโอนที่ยังไม่ยืนยันจะยังไม่ถูกนับรวมในยอดปิดประจำวัน
                  {!isMgr && ' — พนักงานจะไม่สามารถบันทึกปิดยอดได้จนกว่าจะตรวจสอบเงินโอนครบถ้วน'}
                </p>
              </div>
            </div>
          )}

          {/* Multi-staff drawer cards */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {drawerDrafts.map((d, idx) => {
              const floatNum = Number(d.floatCash) || 0;
              const expectedCash = round2(d.cash + floatNum - d.cashOut);
              const hasCounted = d.countedCash.trim() !== '' && !Number.isNaN(Number(d.countedCash));
              const diff = hasCounted ? round2(Number(d.countedCash) - expectedCash) : null;
              const isLocked = Boolean(d.closedRow) && !isMgr;

              const updateDraft = (patch: Partial<StaffDrawerDraft>) => {
                setDrawerDrafts((prev) =>
                  prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)),
                );
              };

              return (
                <div
                  key={d.staffName}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs"
                >
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <div>
                        <div className="text-base font-bold text-slate-900">
                          ลิ้นชัก: {d.staffName}
                        </div>
                        <div className="text-xs text-slate-500">
                          {d.closedRow
                            ? `ปิดยอดแล้วโดย ${d.closedRow.closed_by_name} (${formatDateTimeThai(d.closedRow.updated_at || d.closedRow.created_at)})`
                            : 'ยังไม่บันทึกปิดยอด'}
                        </div>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          d.closedRow
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {d.closedRow ? 'ปิดยอดแล้ว' : 'รอปิดยอด'}
                      </span>
                    </div>

                    {/* Channel breakdown */}
                    <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
                      <div className="rounded-xl bg-slate-50 p-2.5">
                        <div className="text-slate-500">เงินสดรับ</div>
                        <div className="mt-0.5 text-sm font-bold text-slate-900 tabular-nums">
                          {money(d.cash)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-slate-50 p-2.5">
                        <div className="text-slate-500">เงินโอน (ยืนยัน)</div>
                        <div className="mt-0.5 text-sm font-bold text-sky-700 tabular-nums">
                          {money(d.transfer)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-slate-50 p-2.5">
                        <div className="text-slate-500">บัตรเครดิต</div>
                        <div className="mt-0.5 text-sm font-bold text-violet-700 tabular-nums">
                          {money(d.card)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-slate-50 p-2.5">
                        <div className="text-slate-500">จ่ายออกจากลิ้นชัก</div>
                        <div className="mt-0.5 text-sm font-bold text-rose-600 tabular-nums">
                          -{money(d.cashOut)}
                        </div>
                      </div>
                    </div>

                    {/* Inputs */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-600">
                          เงินทอนตั้งต้น (บาท)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          disabled={isLocked}
                          value={d.floatCash}
                          onChange={(e) => updateDraft({ floatCash: e.target.value })}
                          className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums focus:border-sky-500 focus:outline-none disabled:bg-slate-50"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-600">
                          นับเงินสดได้จริง (บาท)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          disabled={isLocked}
                          value={d.countedCash}
                          onChange={(e) => updateDraft({ countedCash: e.target.value })}
                          placeholder={money(expectedCash)}
                          className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm font-semibold tabular-nums focus:border-sky-500 focus:outline-none disabled:bg-slate-50"
                        />
                      </div>
                    </div>

                    {/* Expected vs Diff */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-sky-50/70 px-3.5 py-2.5 text-sm">
                      <div>
                        <span className="text-xs text-slate-600">เงินสดที่ควรมีในลิ้นชัก: </span>
                        <span className="font-bold text-slate-900 tabular-nums">
                          {money(expectedCash)} ฿
                        </span>
                      </div>
                      {diff !== null && (
                        <div
                          className={`text-xs font-bold tabular-nums ${
                            Math.abs(diff) < 0.005
                              ? 'text-emerald-700'
                              : diff < 0
                                ? 'text-rose-600'
                                : 'text-sky-700'
                          }`}
                        >
                          {Math.abs(diff) < 0.005
                            ? 'ตรงยอดพอดี'
                            : diff < 0
                              ? `ขาด ${money(Math.abs(diff))} ฿`
                              : `เกิน ${money(diff)} ฿`}
                        </div>
                      )}
                    </div>

                    <div>
                      <input
                        type="text"
                        disabled={isLocked}
                        value={d.note}
                        onChange={(e) => updateDraft({ note: e.target.value })}
                        placeholder="หมายเหตุปิดยอด (ถ้ามี)"
                        className="h-9 w-full rounded-xl border border-slate-200 px-3 text-xs focus:border-sky-500 focus:outline-none disabled:bg-slate-50"
                      />
                    </div>
                  </div>

                  <div className="mt-4 flex justify-end">
                    <button
                      type="button"
                      disabled={isLocked || savingStaff === d.staffName}
                      onClick={() => void handleSaveClose(d)}
                      className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-sky-700 disabled:opacity-50"
                    >
                      {savingStaff === d.staffName
                        ? 'กำลังบันทึก...'
                        : d.closedRow
                          ? 'อัปเดตยอดปิด'
                          : 'บันทึกปิดยอด'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Owner Ack Panel */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-bold text-slate-900">การรับทราบปิดยอด (เจ้าของร้าน)</h2>
                {closeAck ? (
                  <p className="mt-0.5 flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                    รับทราบแล้วโดย {closeAck.ack_by} เมื่อ {formatDateTimeThai(closeAck.ack_at)}
                    {closeAck.ack_note ? ` · "${closeAck.ack_note}"` : ''}
                  </p>
                ) : (
                  <p className="mt-0.5 text-xs text-slate-500">
                    ยังไม่ได้รับทราบปิดยอดสำหรับวันที่ {formatDateThai(closeDate)}
                  </p>
                )}
              </div>

              {isOwner && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={ackNote}
                    onChange={(e) => setAckNote(e.target.value)}
                    placeholder="บันทึกเพิ่มเติมของเจ้าของ..."
                    className="h-9 w-56 rounded-xl border border-slate-200 px-3 text-xs focus:border-sky-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={acking}
                    onClick={() => void handleAckClose()}
                    className="h-9 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {acking ? 'กำลังบันทึก...' : closeAck ? 'อัปเดตรับทราบ' : 'รับทราบปิดยอด'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: EXPENSES & REQUESTS */}
      {activeTab === 'expense' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={expFrom}
                onChange={(e) => setExpFrom(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-medium"
              />
              <span className="text-xs text-slate-400">ถึง</span>
              <input
                type="date"
                value={expTo}
                onChange={(e) => setExpTo(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-medium"
              />
              <button
                type="button"
                onClick={() => void loadExpenses()}
                className="flex h-9 items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${expLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
            </div>

            <button
              type="button"
              onClick={() => setExpModalOpen(true)}
              className="flex h-9 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white hover:bg-sky-700"
            >
              <Plus className="h-4 w-4" />
              {isMgr ? 'บันทึกรายจ่าย' : 'ส่งคำขอเบิกรายจ่าย'}
            </button>
          </div>

          {/* Pending Requests Queue */}
          {pendingExpReqs.length > 0 && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4">
              <h2 className="mb-3 text-sm font-bold text-amber-900">
                คำขอเบิกรายจ่ายรออนุมัติ ({pendingExpReqs.length})
              </h2>
              <div className="space-y-2">
                {pendingExpReqs.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-col gap-2 rounded-xl border border-amber-200/80 bg-white p-3 sm:flex-row sm:items-center sm:justify-between"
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
                    {isMgr ? (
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
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700"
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
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                        >
                          <X className="h-3.5 w-3.5" />
                          ไม่อนุมัติ
                        </button>
                      </div>
                    ) : (
                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                        รออนุมัติ
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Recorded Expenses Table */}
          <div className="overflow-x-auto rounded-2xl border border-slate-200/80 bg-white shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <div className="text-sm font-bold text-slate-900">
                รายการรายจ่าย ({expenses.length} รายการ)
              </div>
              <div className="text-sm font-bold text-rose-600 tabular-nums">
                รวม {money(expenses.reduce((s, e) => s + Number(e.amount || 0), 0))} ฿
              </div>
            </div>
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">วันที่</th>
                  <th className="px-4 py-2.5">หมวดหมู่</th>
                  <th className="px-4 py-2.5">แหล่งเงิน</th>
                  <th className="px-4 py-2.5">หมายเหตุ</th>
                  <th className="px-4 py-2.5 text-right">จำนวนเงิน</th>
                  {isMgr && <th className="px-4 py-2.5 text-right">ลบ</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {expenses.length === 0 ? (
                  <tr>
                    <td colSpan={isMgr ? 6 : 5} className="px-4 py-10 text-center text-sm text-slate-400">
                      ยังไม่มีรายจ่ายในช่วงวันที่ที่เลือก
                    </td>
                  </tr>
                ) : (
                  expenses.map((e) => (
                    <tr key={e.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 text-xs text-slate-600">
                        {formatDateThai(e.exp_date)}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">{e.category}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">
                        {PAID_FROM_LABELS[e.paid_from] || e.paid_from || '–'}
                        {e.paid_from === 'drawer' && e.drawer_staff
                          ? ` (${e.drawer_staff})`
                          : ''}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">
                        {e.note || '–'}
                        {e.by_name ? ` · โดย ${e.by_name}` : ''}
                      </td>
                      <td className="px-4 py-2.5 text-right font-bold text-rose-600 tabular-nums">
                        {money(e.amount)}
                      </td>
                      {isMgr && (
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeleteExpense(e.id)}
                            aria-label="ลบรายจ่าย"
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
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
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={remitFrom}
                onChange={(e) => setRemitFrom(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-medium"
              />
              <span className="text-xs text-slate-400">ถึง</span>
              <input
                type="date"
                value={remitTo}
                onChange={(e) => setRemitTo(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-medium"
              />
              <button
                type="button"
                onClick={() => void loadRemits()}
                className="flex h-9 items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${remitLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setRemitFormOpen(true)}
                className="flex h-9 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-semibold text-white hover:bg-sky-700"
              >
                <Plus className="h-4 w-4" />
                บันทึกเงินนำส่ง
              </button>
              <button
                type="button"
                onClick={() => setCashOutFormOpen(true)}
                className="flex h-9 items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Plus className="h-4 w-4" />
                เบิก/นำเงินสดออก
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Remits */}
            <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                <div className="text-sm font-bold text-slate-900">
                  เงินนำส่ง (ภาษี/พ.ร.บ./ประกัน)
                </div>
                <div className="text-sm font-bold text-sky-700 tabular-nums">
                  {money(remits.reduce((s, r) => s + Number(r.amount || 0), 0))} ฿
                </div>
              </div>
              <div className="divide-y divide-slate-100">
                {remits.length === 0 ? (
                  <div className="px-4 py-10 text-center text-xs text-slate-400">
                    ยังไม่มีรายการเงินนำส่ง
                  </div>
                ) : (
                  remits.map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-semibold text-sky-700">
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
                          {money(r.amount)}
                        </span>
                        {isMgr && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteRemit(r.id)}
                            aria-label="ลบเงินนำส่ง"
                            className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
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
            <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                <div className="text-sm font-bold text-slate-900">
                  นำเงินสดออก / เบิกล่วงหน้า
                </div>
                <div className="text-sm font-bold text-amber-700 tabular-nums">
                  {money(cashOuts.reduce((s, o) => s + Number(o.amount || 0), 0))} ฿
                </div>
              </div>
              <div className="divide-y divide-slate-100">
                {cashOuts.length === 0 ? (
                  <div className="px-4 py-10 text-center text-xs text-slate-400">
                    ยังไม่มีรายการนำเงินสดออก
                  </div>
                ) : (
                  cashOuts.map((o) => (
                    <div key={o.id} className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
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
                          {money(o.amount)}
                        </span>
                        {isMgr && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteCashOut(o.id)}
                            aria-label="ลบรายการนำเงินสดออก"
                            className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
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
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex items-center gap-2.5">
              <label className="text-xs font-semibold text-slate-500">ข้อมูล ณ วันที่</label>
              <input
                type="date"
                value={ownerDate}
                onChange={(e) => setOwnerDate(e.target.value)}
                className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-medium"
              />
              <button
                type="button"
                onClick={() => void loadOwnerOverview()}
                className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className={`h-4 w-4 ${ownerLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
            </div>
            {ownerData && (
              <div className="text-xs text-slate-500">
                เทียบช่วงเดือนก่อน: {formatDateThai(ownerData.prev_from)} –{' '}
                {formatDateThai(ownerData.prev_to)}
              </div>
            )}
          </div>

          {ownerLoading && !ownerData ? (
            <div className="rounded-2xl border border-slate-200/80 bg-white px-6 py-12 text-center text-sm text-slate-400">
              กำลังประมวลผลภาพรวมทุกสาขา...
            </div>
          ) : ownerTotals && ownerData ? (
            <>
              {/* Aggregate KPIs */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
                  <div className="text-xs font-medium text-slate-500">รับชำระยืนยันแล้ววันนี้</div>
                  <div className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
                    {money(ownerTotals.confirmed)} ฿
                  </div>
                  <div className="mt-1 text-xs text-slate-500 tabular-nums">
                    สด {money(ownerTotals.cash)} · โอน {money(ownerTotals.tr)} · บัตร{' '}
                    {money(ownerTotals.card)}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
                  <div className="text-xs font-medium text-slate-500">เงินโอนรอตรวจสอบ</div>
                  <div
                    className={`mt-1 text-2xl font-bold tabular-nums ${
                      ownerTotals.pendN > 0 ? 'text-amber-600' : 'text-slate-900'
                    }`}
                  >
                    {money(ownerTotals.pendSum)} ฿
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    {ownerTotals.pendN} รายการรอตรวจสลิป
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
                  <div className="text-xs font-medium text-slate-500">รายจ่าย / นำออกจากลิ้นชัก</div>
                  <div className="mt-1 text-2xl font-bold text-rose-600 tabular-nums">
                    {money(ownerTotals.exp)} ฿
                  </div>
                  <div className="mt-1 text-xs text-slate-500 tabular-nums">
                    เงินสดออกจากลิ้นชักรวม {money(ownerTotals.drawerOut)} ฿
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
                  <div className="text-xs font-medium text-slate-500">รับชำระสะสมเดือนนี้ (MTD)</div>
                  <div className="mt-1 text-2xl font-bold text-sky-700 tabular-nums">
                    {money(ownerTotals.mtdRecv)} ฿
                  </div>
                  <div className="mt-1 text-xs text-slate-500 tabular-nums">
                    เดือนก่อนช่วงเดียวกัน {money(ownerTotals.prevRecv)} ฿ · สุทธิหลังรายจ่าย{' '}
                    {money(ownerTotals.mtdRecv - ownerTotals.mtdExp)} ฿
                  </div>
                </div>
              </div>

              {/* Per-Branch Cards */}
              <div className="space-y-3">
                {ownerData.branches.map((b) => {
                  const confirmed = b.today.cash + b.today.tr + b.today.card + b.today.other;
                  const cashInDrawer = round2(b.today.cash + b.close.float - b.out.drawer);
                  return (
                    <div
                      key={b.id}
                      className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                        <div>
                          <h3 className="text-base font-bold text-slate-900">
                            สาขา {b.name} ({b.code})
                          </h3>
                          <p className="text-xs text-slate-500">
                            บิลวันนี้ {b.today.bills} บิล · รถยนต์ {b.today.car} · จยย. {b.today.moto} · ตรวจสภาพ {b.today.insp}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span
                            className={`rounded-full px-2.5 py-0.5 font-semibold ${
                              b.close.ack
                                ? 'bg-emerald-100 text-emerald-700'
                                : b.close.close_n > 0
                                  ? 'bg-sky-100 text-sky-700'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {b.close.ack
                              ? `รับทราบปิดยอดแล้ว (${b.close.ack.by})`
                              : `ปิดยอดแล้ว ${b.close.close_n}/${Math.max(b.close.staff_n, b.close.close_n)} คน`}
                          </span>
                        </div>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-5">
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-slate-500">รับยืนยันวันนี้</div>
                          <div className="mt-0.5 text-sm font-bold text-emerald-700 tabular-nums">
                            {money(confirmed)} ฿
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-slate-500">โอนรอตรวจ</div>
                          <div className="mt-0.5 text-sm font-bold text-amber-700 tabular-nums">
                            {money(b.today.pend_sum)} ฿ ({b.today.pend_n})
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-slate-500">เงินสดคงเหลือลิ้นชัก</div>
                          <div className="mt-0.5 text-sm font-bold text-slate-900 tabular-nums">
                            {money(cashInDrawer)} ฿
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-slate-500">รายจ่ายวันนี้</div>
                          <div className="mt-0.5 text-sm font-bold text-rose-600 tabular-nums">
                            {money(b.out.exp)} ฿ ({b.out.exp_n})
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-slate-500">สุทธิเดือนนี้ (MTD)</div>
                          <div className="mt-0.5 text-sm font-bold text-sky-700 tabular-nums">
                            {money(b.mtd.recv - b.mtd.expense)} ฿
                          </div>
                        </div>
                      </div>

                      {/* Follow-ups / Alerts */}
                      <div className="mt-3 flex flex-wrap gap-2 text-xs">
                        {b.todo.transfers.length > 0 && (
                          <span className="rounded-lg bg-amber-50 px-2.5 py-1 font-medium text-amber-800">
                            โอนรอตรวจ {b.todo.transfers.length} รายการ
                          </span>
                        )}
                        {b.todo.exp_reqs.length > 0 && (
                          <span className="rounded-lg bg-amber-50 px-2.5 py-1 font-medium text-amber-800">
                            คำขอเบิกรายจ่าย {b.todo.exp_reqs.length} รายการ
                          </span>
                        )}
                        {b.todo.bill_reqs.length > 0 && (
                          <span className="rounded-lg bg-rose-50 px-2.5 py-1 font-medium text-rose-700">
                            คำขอยกเลิก/คืนเงิน {b.todo.bill_reqs.length} รายการ
                          </span>
                        )}
                        {b.follow.dlt_late > 0 && (
                          <span className="rounded-lg bg-rose-50 px-2.5 py-1 font-medium text-rose-700">
                            งานขนส่งล่าช้า {b.follow.dlt_late} คัน
                          </span>
                        )}
                        {b.follow.debt_n > 0 && (
                          <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-medium text-slate-700 tabular-nums">
                            ลูกหนี้ค้างชำระ {b.follow.debt_n} บิล ({money(b.follow.debt)} ฿)
                          </span>
                        )}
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
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="exp-form"
              disabled={savingExp}
              className="rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {savingExp ? 'กำลังบันทึก...' : isMgr ? 'บันทึกรายจ่าย' : 'ส่งคำขอเบิก'}
            </button>
          </>
        }
      >
        <form id="exp-form" onSubmit={handleSubmitExpense} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">วันที่</label>
              <input
                type="date"
                value={expForm.date}
                onChange={(e) => setExpForm({ ...expForm, date: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">จำนวนเงิน (฿) *</label>
              <input
                type="number"
                step="0.01"
                required
                value={expForm.amount}
                onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">หมวดหมู่</label>
            <select
              value={expForm.category}
              onChange={(e) => setExpForm({ ...expForm, category: e.target.value })}
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
            >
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
                <label className="mb-1 block text-xs font-semibold text-slate-700">จ่ายจาก</label>
                <select
                  value={expForm.paid_from}
                  onChange={(e) => setExpForm({ ...expForm, paid_from: e.target.value })}
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                >
                  <option value="drawer">เงินสดในลิ้นชัก</option>
                  <option value="bank">โอนจากบัญชีร้าน</option>
                  <option value="owner">เจ้าของจ่ายเอง</option>
                </select>
              </div>
              {expForm.paid_from === 'drawer' && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    ลิ้นชักพนักงาน *
                  </label>
                  <select
                    required
                    value={expForm.drawer_staff}
                    onChange={(e) => setExpForm({ ...expForm, drawer_staff: e.target.value })}
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
            <label className="mb-1 block text-xs font-semibold text-slate-700">หมายเหตุ</label>
            <input
              type="text"
              value={expForm.note}
              onChange={(e) => setExpForm({ ...expForm, note: e.target.value })}
              placeholder="รายละเอียดค่าใช้จ่าย"
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="decide-exp-form"
              disabled={decidingExp}
              className={`rounded-xl px-5 py-2 text-sm font-semibold text-white disabled:opacity-50 ${
                decideModal?.approve
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-rose-600 hover:bg-rose-700'
              }`}
            >
              {decidingExp ? 'กำลังดำเนินการ...' : decideModal?.approve ? 'ยืนยันอนุมัติ' : 'ยืนยันไม่อนุมัติ'}
            </button>
          </>
        }
      >
        {decideModal && (
          <form id="decide-exp-form" onSubmit={handleDecideExpRequest} className="space-y-3.5">
            {decideModal.approve && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">จ่ายด้วย</label>
                  <select
                    value={decideModal.paidFrom}
                    onChange={(e) =>
                      setDecideModal({
                        ...decideModal,
                        paidFrom: e.target.value as 'drawer' | 'bank' | 'owner',
                      })
                    }
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  >
                    <option value="drawer">เงินสดในลิ้นชัก</option>
                    <option value="bank">โอนจากบัญชีร้าน</option>
                    <option value="owner">เจ้าของจ่ายเอง</option>
                  </select>
                </div>
                {decideModal.paidFrom === 'drawer' && (
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      ลิ้นชักพนักงาน *
                    </label>
                    <select
                      required
                      value={decideModal.drawerStaff}
                      onChange={(e) =>
                        setDecideModal({ ...decideModal, drawerStaff: e.target.value })
                      }
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
              <label className="mb-1 block text-xs font-semibold text-slate-700">หมายเหตุ</label>
              <input
                type="text"
                value={decideModal.note}
                onChange={(e) => setDecideModal({ ...decideModal, note: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="remit-form"
              disabled={savingRemit}
              className="rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {savingRemit ? 'กำลังบันทึก...' : 'บันทึกเงินนำส่ง'}
            </button>
          </>
        }
      >
        <form id="remit-form" onSubmit={handleSaveRemit} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">วันที่</label>
              <input
                type="date"
                value={remitForm.date}
                onChange={(e) => setRemitForm({ ...remitForm, date: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">ประเภท</label>
              <select
                value={remitForm.kind}
                onChange={(e) =>
                  setRemitForm({ ...remitForm, kind: e.target.value as Remit['kind'] })
                }
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
              <label className="mb-1 block text-xs font-semibold text-slate-700">ผู้รับเงิน / หน่วยงาน</label>
              <input
                type="text"
                value={remitForm.payee}
                onChange={(e) => setRemitForm({ ...remitForm, payee: e.target.value })}
                placeholder="เช่น ขนส่งจังหวัด"
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">จำนวนเงิน (฿) *</label>
              <input
                type="number"
                step="0.01"
                required
                value={remitForm.amount}
                onChange={(e) => setRemitForm({ ...remitForm, amount: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">จ่ายจาก</label>
              <select
                value={remitForm.method}
                onChange={(e) => setRemitForm({ ...remitForm, method: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              >
                <option value="drawer">เงินสดในลิ้นชัก</option>
                <option value="bank">โอนจากบัญชีร้าน</option>
                <option value="owner">เจ้าของจ่ายเอง</option>
              </select>
            </div>
            {remitForm.method === 'drawer' && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  ลิ้นชักพนักงาน *
                </label>
                <select
                  required
                  value={remitForm.drawer_staff}
                  onChange={(e) => setRemitForm({ ...remitForm, drawer_staff: e.target.value })}
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
            <label className="mb-1 block text-xs font-semibold text-slate-700">หมายเหตุ</label>
            <input
              type="text"
              value={remitForm.note}
              onChange={(e) => setRemitForm({ ...remitForm, note: e.target.value })}
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="cashout-form"
              disabled={savingRemit}
              className="rounded-xl bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {savingRemit ? 'กำลังบันทึก...' : 'บันทึกรายการ'}
            </button>
          </>
        }
      >
        <form id="cashout-form" onSubmit={handleSaveCashOut} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">วันที่</label>
              <input
                type="date"
                value={cashOutForm.date}
                onChange={(e) => setCashOutForm({ ...cashOutForm, date: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">ประเภท</label>
              <select
                value={cashOutForm.kind}
                onChange={(e) =>
                  setCashOutForm({ ...cashOutForm, kind: e.target.value as CashOut['kind'] })
                }
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
              <label className="mb-1 block text-xs font-semibold text-slate-700">ผู้รับ / พนักงาน</label>
              <input
                type="text"
                value={cashOutForm.person}
                onChange={(e) => setCashOutForm({ ...cashOutForm, person: e.target.value })}
                placeholder="ชื่อผู้รับเงิน"
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">จำนวนเงิน (฿) *</label>
              <input
                type="number"
                step="0.01"
                required
                value={cashOutForm.amount}
                onChange={(e) => setCashOutForm({ ...cashOutForm, amount: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">จ่ายจาก</label>
              <select
                value={cashOutForm.paid_from}
                onChange={(e) => setCashOutForm({ ...cashOutForm, paid_from: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              >
                <option value="drawer">เงินสดในลิ้นชัก</option>
                <option value="bank">โอนจากบัญชีร้าน</option>
                <option value="owner">เจ้าของจ่ายเอง</option>
              </select>
            </div>
            {cashOutForm.paid_from === 'drawer' && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  ลิ้นชักพนักงาน *
                </label>
                <select
                  required
                  value={cashOutForm.drawer_staff}
                  onChange={(e) =>
                    setCashOutForm({ ...cashOutForm, drawer_staff: e.target.value })
                  }
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
            <label className="mb-1 block text-xs font-semibold text-slate-700">หมายเหตุ</label>
            <input
              type="text"
              value={cashOutForm.note}
              onChange={(e) => setCashOutForm({ ...cashOutForm, note: e.target.value })}
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
            />
          </div>
        </form>
      </Modal>
    </div>
  );
}
