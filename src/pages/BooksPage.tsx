import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, Landmark, Lock, Printer, Unlock, Wallet } from 'lucide-react';
import { api, friendlyErr } from '../lib/api.ts';
import { downloadCsv } from '../lib/csv.ts';
import { TH_MONTHS_FULL, formatDateThai, formatDateTimeThai, money, round2, toIsoDate } from '../lib/format.ts';
import { activeStaff } from '../lib/queries.ts';
import { commLines, commTotals, normRates, type CommBill } from '../lib/commission.ts';
import {
  DAY_STATUS,
  REMIT_LABEL,
  balances,
  dayRows,
  diffText,
  flows,
  owed,
  owedByCompany,
  pnl,
  type BooksData,
  type DayRow,
  type RemitKind,
} from '../lib/books.ts';
import { ConfirmModal, Modal } from '../components/Modal.tsx';
import { ThaiDateInput } from '../components/ThaiDateInput.tsx';
import { RefreshNote } from '../components/RefreshNote.tsx';
import type { AppSettings, Branch, StaffMember } from '../lib/types.ts';

export interface BooksPageProps {
  branches: Branch[];
  settings: AppSettings;
  refreshKey: number;
  userName: string;
  onSettingsUpdated: (next: AppSettings) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  /** ฝ่ายบัญชี: ดูและส่งออกได้ แต่บันทึกอะไรไม่ได้ */
  readOnly?: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
};
const shiftYm = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
};
const ymLabel = (ym: string) => `${TH_MONTHS_FULL[Number(ym.slice(5)) - 1]} ${Number(ym.slice(0, 4)) + 543}`;
const ageDays = (iso: string, today: string) =>
  Math.max(0, Math.round((Date.parse(today) - Date.parse(toIsoDate(iso))) / 864e5));

const STATUS_BADGE: Record<DayRow['status'], string> = {
  ok: 'saas-badge-emerald',
  noclose: 'saas-badge-amber',
  partial: 'saas-badge-amber',
  diff: 'saas-badge-rose',
  count: 'saas-badge-rose',
  uncounted: 'saas-badge-amber',
};

const SRC_LABEL: Record<string, string> = { drawer: 'เงินสดในลิ้นชัก', bank: 'โอนจากบัญชีร้าน', owner: 'เจ้าของจ่ายเอง' };
const REMIT_KIND_TEXT: Record<string, string> = { tax: 'ภาษีขนส่ง', prb: 'พ.ร.บ.', ins: 'ประกันภัย', other: 'อื่นๆ' };
const OUT_KIND_TEXT: Record<string, string> = { owner: 'เจ้าของเก็บเงิน', bank: 'ฝากธนาคาร', advance: 'พนักงานเบิกล่วงหน้า', other: 'อื่นๆ' };

interface RemitDraft {
  b: number;
  kind: RemitKind;
  date: string;
  payee: string;
  amount: string;
  commDeduct: string;
  method: 'bank' | 'owner' | 'drawer';
  drawer: string;
  note: string;
}

export function BooksPage({ branches, settings, refreshKey, userName, onSettingsUpdated, onNotify, readOnly = false }: BooksPageProps) {
  const today = toIsoDate(new Date());
  const [ym, setYm] = useState(today.slice(0, 7));
  const [branchId, setBranchId] = useState<number | null>(null);
  const [data, setData] = useState<BooksData | null>(null);
  const [commCur, setCommCur] = useState(0);
  const [commPrev, setCommPrev] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [onlyBad, setOnlyBad] = useState(true);
  const [openEdit, setOpenEdit] = useState<Record<string, { cash: string; bank: string }> | null>(null);
  const [openDateEdit, setOpenDateEdit] = useState('');
  const [savingOpen, setSavingOpen] = useState(false);
  const [remit, setRemit] = useState<RemitDraft | null>(null);
  const [savingRemit, setSavingRemit] = useState(false);
  const [lockConfirm, setLockConfirm] = useState<'lock' | 'unlock' | null>(null);
  const [savingLock, setSavingLock] = useState(false);
  const [stmtDrafts, setStmtDrafts] = useState<Record<string, string>>({});
  const [savingStmt, setSavingStmt] = useState<number | null>(null);
  const [showOweCo, setShowOweCo] = useState(false);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [tick, setTick] = useState(0);

  const from = `${ym}-01`;
  const to = ym === today.slice(0, 7) ? today : lastDay(ym);
  const debtRefDate = to < today ? to : today;
  const openDate = data?.open_date || settings.books?.open_date || '';
  const lockedUntil = data?.locked_until !== undefined ? (data.locked_until || '') : (settings.books?.locked_until || '');
  const lockedYm = lockedUntil ? lockedUntil.slice(0, 7) : '';
  const isMonthLocked = Boolean(lockedYm && ym <= lockedYm);
  const pym = shiftYm(ym, -1);
  const pfrom = `${pym}-01`;
  const pto = lastDay(pym);

  // เปิดซ้ำ: แสดงตัวเลขครั้งก่อนทันที แล้วค่อยอัปเดตเบื้องหลัง
  const cacheKey = `siam-books-v1:${branchId ?? 'all'}:${from}:${to}`;

  const shownKey = useRef('');
  const [stale, setStale] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    // อัปเดตตามรอบ (เดือน/สาขาเดิม): ตัวเลขบนจอยังถูก ไม่ต้องดึงของเก่ามาแสดง
    if (shownKey.current !== cacheKey) try {
      shownKey.current = cacheKey;
      const hit = JSON.parse(window.sessionStorage.getItem(cacheKey) || 'null') as
        | { data: BooksData; c1: number; c0: number }
        | null;
      if (hit) {
        setData(hit.data);
        setCommCur(hit.c1);
        setCommPrev(hit.c0);
      } else {
        setData(null);
      }
      setStale(Boolean(hit));
    } catch {
      setData(null);
    }
    const rates = normRates(settings.comm);
    const comm = async (a: string, z: string) => {
      const r = await api.rpc<{ rows: CommBill[] }>('ins_commission', { p_from: a, p_to: z, p_branch: branchId });
      return r.error || !r.data ? 0 : commTotals(commLines(r.data.rows, rates)).comm;
    };
    try {
      const [res, c1, c0] = await Promise.all([
        api.rpc<BooksData>('books', {
          p_from: from,
          p_to: to,
          p_pfrom: pfrom,
          p_pto: pto,
          p_branch: branchId,
          p_pass: settings.passthru,
          // สมุดรายการใหญ่สุด หน้าจอไม่ใช้ ขอแยกตอนกดดาวน์โหลด
          p_ledger: false,
        }),
        comm(from, to),
        comm(pfrom, pto),
      ]);
      if (res.error || !res.data) throw new Error(res.error?.message || 'โหลดข้อมูลบัญชีไม่สำเร็จ');
      setData(res.data);
      setStale(false);
      setCommCur(c1);
      setCommPrev(c0);
      try {
        window.sessionStorage.setItem(cacheKey, JSON.stringify({ data: res.data, c1, c0 }));
      } catch {
        // เต็มก็ไม่เป็นไร ครั้งหน้าโหลดใหม่
      }
    } catch (err) {
      setError(friendlyErr(err, 'โหลดข้อมูลบัญชีไม่สำเร็จ'));
    } finally {
      setLoading(false);
    }
  }, [cacheKey, from, to, pfrom, pto, branchId, settings.passthru, settings.comm]);

  useEffect(() => {
    void load();
  }, [load, refreshKey, tick]);

  useEffect(() => {
    void activeStaff().then((r) => {
      if (!r.error && r.data) setStaff(r.data);
    });
  }, []);

  const brName = useCallback(
    (b: number) => branches.find((x) => x.id === b)?.name ?? data?.branches.find((x) => x.id === b)?.name ?? `สาขา ${b}`,
    [branches, data],
  );
  const scopeIds = useMemo(
    () => (branchId == null ? (data?.branches ?? branches).map((b) => b.id) : [branchId]),
    [branchId, data, branches],
  );

  const view = useMemo(() => {
    if (!data) return null;
    const cur = pnl(data.items, data.bills, data.exps, settings.passthru, commCur);
    const prev = pnl(data.pitems, data.pbills, data.pexps, settings.passthru, commPrev);
    const days = dayRows(data);
    const owe = owed(data);
    const oweCo = owedByCompany(data, branchId);
    const bal = balances(data, scopeIds);
    const flow = flows(data, 'per');
    return { cur, prev, days, owe, oweCo, bal, flow };
  }, [data, settings.passthru, commCur, commPrev, scopeIds, branchId]);

  const years = useMemo(() => {
    const y0 = Number(today.slice(0, 4));
    return Array.from({ length: 6 }, (_, i) => y0 - i);
  }, [today]);
  const [year, month] = ym.split('-').map(Number);
  const scopeName = branchId == null ? 'ทุกสาขา' : brName(branchId);
  const multi = branchId == null && scopeIds.length > 1;

  // ---------- บันทึก ----------
  const saveOpen = async () => {
    if (!openEdit) return;
    const open: Record<string, { cash: number; bank: number }> = { ...(settings.books?.open ?? {}) } as Record<
      string,
      { cash: number; bank: number }
    >;
    for (const [b, v] of Object.entries(openEdit)) {
      const cash = v.cash.trim() === '' ? 0 : Number(v.cash);
      const bank = v.bank.trim() === '' ? 0 : Number(v.bank);
      if (!Number.isFinite(cash) || !Number.isFinite(bank)) {
        onNotify('กรุณากรอกยอดยกมาเป็นตัวเลข', 'error');
        return;
      }
      open[b] = { cash, bank };
    }
    setSavingOpen(true);
    try {
      const nextBooks: NonNullable<AppSettings['books']> = { ...(settings.books ?? {}), open };
      if (openDateEdit.trim()) nextBooks.open_date = openDateEdit.trim();
      else delete nextBooks.open_date;
      const next: AppSettings = { ...settings, books: nextBooks };
      const res = await api
        .from('app_settings')
        .upsert({ key: 'main', value: next, updated_by_name: userName }, { onConflict: 'key' });
      if (res.error) throw new Error(res.error.message);
      onSettingsUpdated(next);
      setOpenEdit(null);
      onNotify('บันทึกยอดยกมาเรียบร้อย', 'success');
      setTick((t) => t + 1);
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกยอดยกมาไม่สำเร็จ'), 'error');
    } finally {
      setSavingOpen(false);
    }
  };

  const saveStmt = async (bId: number, stmtYm: string, rawVal: string) => {
    const trimmed = rawVal.trim();
    const bKey = String(bId);
    const nextStmt: Record<string, Record<string, number>> = { ...(settings.books?.stmt ?? {}) };
    const branchStmt: Record<string, number> = { ...(nextStmt[bKey] ?? {}) };
    if (trimmed === '') {
      delete branchStmt[stmtYm];
      if (Object.keys(branchStmt).length > 0) nextStmt[bKey] = branchStmt;
      else delete nextStmt[bKey];
    } else {
      const num = Number(trimmed);
      if (!Number.isFinite(num)) {
        onNotify('กรุณากรอกยอด Statement เป็นตัวเลข', 'error');
        return;
      }
      branchStmt[stmtYm] = round2(num);
      nextStmt[bKey] = branchStmt;
    }
    setSavingStmt(bId);
    try {
      const nextBooks: NonNullable<AppSettings['books']> = { ...(settings.books ?? {}), stmt: nextStmt };
      const next: AppSettings = { ...settings, books: nextBooks };
      const res = await api
        .from('app_settings')
        .upsert({ key: 'main', value: next, updated_by_name: userName }, { onConflict: 'key' });
      if (res.error) throw new Error(res.error.message);
      onSettingsUpdated(next);
      setStmtDrafts((prev) => {
        const copy = { ...prev };
        delete copy[`${bId}:${stmtYm}`];
        return copy;
      });
      onNotify(trimmed === '' ? 'ล้างยอด Statement เรียบร้อย' : 'บันทึกยอด Statement เรียบร้อย', 'success');
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกยอด Statement ไม่สำเร็จ'), 'error');
    } finally {
      setSavingStmt(null);
    }
  };

  const saveLock = async () => {
    if (!lockConfirm) return;
    setSavingLock(true);
    try {
      const nextBooks: NonNullable<AppSettings['books']> = { ...(settings.books ?? {}) };
      const nextLockedUntil = lockConfirm === 'lock' ? ym : undefined;
      if (nextLockedUntil) nextBooks.locked_until = nextLockedUntil;
      else delete nextBooks.locked_until;
      const next: AppSettings = { ...settings, books: nextBooks };
      const res = await api
        .from('app_settings')
        .upsert({ key: 'main', value: next, updated_by_name: userName }, { onConflict: 'key' });
      if (res.error) throw new Error(res.error.message);
      onSettingsUpdated(next);
      setData((prev) => (prev ? { ...prev, locked_until: nextLockedUntil ?? null } : prev));
      setLockConfirm(null);
      onNotify(
        lockConfirm === 'lock' ? `ล็อกงวดถึง ${ymLabel(ym)} เรียบร้อย` : 'ปลดล็อกงวดบัญชีเรียบร้อย',
        'success',
      );
      setTick((t) => t + 1);
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกการล็อกงวดไม่สำเร็จ'), 'error');
    } finally {
      setSavingLock(false);
    }
  };

  const remitStaff = useMemo(
    () => (remit ? staff.filter((s) => s.perm !== 'acct' && (s.branch_id === remit.b || s.role === 'owner')).map((s) => s.full_name) : []),
    [remit, staff],
  );

  const saveRemit = async () => {
    if (!remit) return;
    const amt = Number(remit.amount);
    if (!amt || amt <= 0) {
      onNotify('กรุณากรอกจำนวนเงินที่ถูกต้อง', 'error');
      return;
    }
    const isInsOrPrb = remit.kind === 'prb' || remit.kind === 'ins';
    const comm = isInsOrPrb ? Number(remit.commDeduct) || 0 : 0;
    if (comm < 0 || !Number.isFinite(comm)) {
      onNotify('กรุณากรอกค่าคอมที่หักไว้ให้ถูกต้อง', 'error');
      return;
    }
    if (remit.method === 'drawer' && !remit.drawer.trim()) {
      onNotify('กรุณาเลือกลิ้นชักพนักงานที่จ่ายเงินสด', 'error');
      return;
    }
    setSavingRemit(true);
    try {
      const res = await api.from('remits').insert({
        branch_id: remit.b,
        remit_date: remit.date,
        kind: remit.kind,
        payee: remit.payee.trim() || REMIT_KIND_TEXT[remit.kind],
        amount: amt,
        comm_deduct: comm,
        method: remit.method,
        drawer_staff: remit.method === 'drawer' ? remit.drawer.trim() : '',
        note: remit.note.trim(),
        by_name: userName,
      });
      if (res.error) throw new Error(res.error.message);
      setRemit(null);
      onNotify('บันทึกการนำส่งเรียบร้อย', 'success');
      setTick((t) => t + 1);
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกการนำส่งไม่สำเร็จ'), 'error');
    } finally {
      setSavingRemit(false);
    }
  };

  // ---------- ส่งออก ----------
  const exportSummary = () => {
    if (!view || !data) return;
    const { cur, prev } = view;
    const rows: Array<Array<string | number>> = [];
    const line = (a: string, c: number | string, p: number | string = '') => rows.push([a, c, p]);
    rows.push([`สรุปบัญชี ${ymLabel(ym)} (${scopeName})`, '', '']);
    line('กำไรขาดทุน', 'เดือนนี้', 'เดือนก่อน');
    const labels = [...new Set([...cur.income.map((i) => i.label), ...prev.income.map((i) => i.label)])];
    for (const l of labels) line(`  ${l}`, cur.income.find((i) => i.label === l)?.amt ?? 0, prev.income.find((i) => i.label === l)?.amt ?? 0);
    line('รวมค่าบริการ', cur.gross, prev.gross);
    line('หัก ส่วนลด', -cur.disc, -prev.disc);
    line('หัก คืนเงินลูกค้า', -cur.refund, -prev.refund);
    line('รายได้ร้านสุทธิ', cur.shopIncome, prev.shopIncome);
    line('ค่าคอมประกัน (ประมาณ)', cur.comm, prev.comm);
    const cats = [...new Set([...cur.exps.map((e) => e.category), ...prev.exps.map((e) => e.category)])];
    for (const c of cats) line(`  รายจ่าย: ${c}`, -(cur.exps.find((e) => e.category === c)?.amt ?? 0), -(prev.exps.find((e) => e.category === c)?.amt ?? 0));
    line('รวมรายจ่าย', -cur.expense, -prev.expense);
    line('กำไรสุทธิ', cur.profit, prev.profit);
    line('เงินรับแทน (ไม่นับเป็นรายได้)', cur.pass, prev.pass);
    rows.push(['', '', '']);
    line(`เงินคงเหลือ ณ ${formatDateThai(to)}`, 'เงินสดในลิ้นชัก', 'บัญชีร้าน');
    for (const b of view.bal) line(b.name, b.cash, b.bank);
    rows.push(['', '', '']);
    line('เงินรับแทนค้างนำส่ง', 'รับไว้เดือนนี้', 'คงค้างสะสม');
    for (const o of view.owe) line(`${brName(o.b)} · ${REMIT_LABEL[o.kind]}`, o.inPer, o.left);
    rows.push(['', '', '']);
    line('ลูกหนี้ค้างรับ', data.debtSum?.n ?? 0, data.debtSum?.amt ?? 0);
    downloadCsv(`บัญชี-สรุป-${ym}.csv`, ['รายการ', 'ค่า 1', 'ค่า 2'], rows);
  };

  const [ledgerBusy, setLedgerBusy] = useState(false);
  const exportLedger = async () => {
    if (!data || ledgerBusy) return;
    setLedgerBusy(true);
    const res = await api.rpc<BooksData>('books', {
      p_from: from,
      p_to: to,
      p_pfrom: pfrom,
      p_pto: pto,
      p_branch: branchId,
      p_pass: settings.passthru,
    });
    setLedgerBusy(false);
    if (res.error || !res.data) {
      onNotify(friendlyErr(res.error, 'เตรียมไฟล์สมุดรายรับ-รายจ่ายไม่สำเร็จ'), 'error');
      return;
    }
    const full = res.data;
    const typeText = (t: string) =>
      t
        .replace(/^นำส่ง: (\w+)/, (_, k: string) => `นำส่ง: ${REMIT_KIND_TEXT[k] ?? k}`)
        .replace(/^นำเงินออก: (\w+)/, (_, k: string) => `นำเงินออก: ${OUT_KIND_TEXT[k] ?? k}`);
    downloadCsv(
      `บัญชี-สมุดรายรับรายจ่าย-${ym}.csv`,
      ['วันที่', 'สาขา', 'ประเภท', 'เลขที่บิล', 'รายละเอียด', 'รับ', 'จ่าย', 'ช่องทาง'],
      full.ledger.map((l) => [
        formatDateThai(l.d),
        brName(l.b),
        typeText(l.type),
        l.doc,
        l.memo,
        l.inn || '',
        l.outt || '',
        SRC_LABEL[l.chan] ?? l.chan,
      ]),
    );
    if (full.ledgerMore) onNotify('รายการเกิน 20,000 รายการ ไฟล์มีเฉพาะ 20,000 รายการแรก', 'info');
  };

  const exportDebt = () => {
    if (!data) return;
    downloadCsv(
      `ลูกหนี้-${to}.csv`,
      ['เลขที่บิล', 'สาขา', 'วันที่', 'ค้างมา (วัน)', 'ทะเบียน', 'ชื่อลูกค้า', 'โทร', 'ยอดบิล', 'จ่ายแล้ว', 'ค้างจ่าย'],
      data.debt.map((x) => [x.no, x.br, formatDateThai(x.at), ageDays(x.at, debtRefDate), x.plate, x.name, x.tel, x.amt, x.paid, Math.round((x.amt - x.paid) * 100) / 100]),
    );
  };

  // ---------- แสดงผล ----------
  const days = view ? (onlyBad ? view.days.filter((d) => d.status !== 'ok') : view.days) : [];
  const badDays = view ? view.days.filter((d) => d.status !== 'ok').length : 0;
  const owedLeft = view ? view.owe.reduce((s, o) => s + Math.max(o.left, 0), 0) : 0;
  const balTotal = view ? view.bal.reduce((s, b) => s + b.cash + b.bank, 0) : 0;

  const cards = view
    ? [
        { label: 'รายได้ร้านสุทธิ', value: view.cur.shopIncome, note: `เดือนก่อน ${money(view.prev.shopIncome)} (${diffText(view.cur.shopIncome, view.prev.shopIncome)})` },
        { label: 'รายจ่าย', value: view.cur.expense, note: `เดือนก่อน ${money(view.prev.expense)} (${diffText(view.cur.expense, view.prev.expense)})` },
        { label: 'กำไรสุทธิ', value: view.cur.profit, note: `รวมค่าคอมประกันประมาณ ${money(view.cur.comm)}` },
        { label: 'เงินสด + เงินในบัญชีที่ควรมี', value: balTotal, note: `ณ ${formatDateThai(to)}` },
        { label: 'เงินรับแทนค้างนำส่ง', value: owedLeft, note: 'ภาษีรถ พ.ร.บ. ประกัน' },
        { label: 'ลูกหนี้ค้างรับ', value: data?.debtSum?.amt ?? 0, note: `${data?.debtSum?.n ?? 0} บิล` },
      ]
    : [];

  const pnlRows = useMemo(() => {
    if (!view) return [];
    const { cur, prev } = view;
    type R = { label: string; c: number; p: number; kind?: 'head' | 'sum' | 'total' | 'sub' };
    const rows: R[] = [{ label: 'รายได้ค่าบริการ', c: 0, p: 0, kind: 'head' }];
    const labels = [...new Set([...cur.income.map((i) => i.label), ...prev.income.map((i) => i.label)])];
    for (const l of labels)
      rows.push({ label: l, c: cur.income.find((i) => i.label === l)?.amt ?? 0, p: prev.income.find((i) => i.label === l)?.amt ?? 0, kind: 'sub' });
    rows.push({ label: 'รวมค่าบริการ', c: cur.gross, p: prev.gross, kind: 'sum' });
    rows.push({ label: 'หัก ส่วนลด', c: -cur.disc, p: -prev.disc });
    rows.push({ label: 'หัก คืนเงินลูกค้า', c: -cur.refund, p: -prev.refund });
    rows.push({ label: 'รายได้ร้านสุทธิ', c: cur.shopIncome, p: prev.shopIncome, kind: 'sum' });
    rows.push({ label: 'ค่าคอมประกัน (ประมาณ)', c: cur.comm, p: prev.comm });
    rows.push({ label: 'รายจ่าย', c: 0, p: 0, kind: 'head' });
    const cats = [...new Set([...cur.exps.map((e) => e.category), ...prev.exps.map((e) => e.category)])];
    for (const c of cats)
      rows.push({ label: c, c: -(cur.exps.find((e) => e.category === c)?.amt ?? 0), p: -(prev.exps.find((e) => e.category === c)?.amt ?? 0), kind: 'sub' });
    rows.push({ label: 'รวมรายจ่าย', c: -cur.expense, p: -prev.expense, kind: 'sum' });
    rows.push({ label: 'กำไรสุทธิ', c: cur.profit, p: prev.profit, kind: 'total' });
    return rows;
  }, [view]);

  const amtClass = (n: number) => (n < 0 ? 'text-rose-700' : 'text-slate-900');

  return (
    <div className="space-y-4">
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">บัญชี</h1>
          <p className="saas-page-subtitle">ตัวเลขสรุปบัญชีของร้านอยู่ที่หน้านี้</p>
        </div>
      </div>

      <div className="saas-card no-print flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <button type="button" onClick={() => setYm(shiftYm(ym, -1))} aria-label="เดือนก่อนหน้า" className="saas-btn-secondary h-11 w-11 shrink-0 px-0">
              <ChevronLeft className="h-5 w-5" />
            </button>
            <select
              aria-label="เดือน"
              value={month}
              onChange={(e) => setYm(`${year}-${pad(Number(e.target.value))}`)}
              className="saas-select min-w-0 flex-1 sm:w-auto sm:flex-none"
            >
              {TH_MONTHS_FULL.map((name, i) => (
                <option key={name} value={i + 1} disabled={`${year}-${pad(i + 1)}` > today.slice(0, 7)}>
                  {name}
                </option>
              ))}
            </select>
            <select
              aria-label="ปี"
              value={year}
              onChange={(e) => {
                const next = `${e.target.value}-${ym.slice(5)}`;
                setYm(next > today.slice(0, 7) ? today.slice(0, 7) : next);
              }}
              className="saas-select min-w-0 flex-1 sm:w-auto sm:flex-none"
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y + 543}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={ym >= today.slice(0, 7)}
              onClick={() => setYm(shiftYm(ym, 1))}
              aria-label="เดือนถัดไป"
              className="saas-btn-secondary h-11 w-11 shrink-0 px-0"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>
          <select
            aria-label="สาขา"
            value={branchId ?? ''}
            onChange={(e) => setBranchId(e.target.value ? Number(e.target.value) : null)}
            className="saas-select w-full sm:w-auto"
          >
            <option value="">ทุกสาขา</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <RefreshNote busy={loading} onRefresh={() => setTick((t) => t + 1)} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && lockedYm && (
            <span className="saas-badge saas-badge-amber inline-flex items-center gap-1">
              <Lock className="h-3.5 w-3.5" />
              ล็อกงวดถึง {ymLabel(lockedYm)}
            </span>
          )}
          {!readOnly && isMonthLocked && (
            <span className="saas-badge saas-badge-amber">งวดนี้ล็อกแล้ว</span>
          )}
          {!readOnly && (
            <button
              type="button"
              onClick={() => setLockConfirm(isMonthLocked ? 'unlock' : 'lock')}
              className="saas-btn-secondary min-h-[44px]"
            >
              {isMonthLocked ? <Unlock className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
              {isMonthLocked ? 'ปลดล็อกงวด' : 'ล็อกงวดเดือนนี้'}
            </button>
          )}
          <button type="button" disabled={!view} onClick={() => window.print()} className="saas-btn-secondary">
            <Printer className="h-4 w-4" />
            พิมพ์
          </button>
          <button type="button" disabled={!view} onClick={exportSummary} className="saas-btn-secondary">
            <Download className="h-4 w-4" />
            สรุปบัญชี (Excel)
          </button>
          <button type="button" disabled={!data || ledgerBusy} onClick={() => void exportLedger()} className="saas-btn-secondary">
            <Download className="h-4 w-4" />
            {ledgerBusy ? 'กำลังเตรียมไฟล์...' : 'สมุดรายรับ-รายจ่าย (Excel)'}
          </button>
        </div>
      </div>

      {error && !data ? (
        <div role="alert" className="saas-card saas-empty">
          <p>{error}</p>
          <button type="button" onClick={() => void load()} className="saas-btn-primary mt-3">
            ลองใหม่
          </button>
        </div>
      ) : !view || !data ? (
        <div className="saas-card saas-empty">กำลังโหลดข้อมูลบัญชี...</div>
      ) : (
        <>
          {((loading && stale) || error) && (
            <div
              role={error ? 'alert' : 'status'}
              className={`flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium ${
                error ? 'bg-rose-50 text-rose-800' : 'bg-sky-50 text-sky-800'
              }`}
            >
              <span>{error ? `${stale ? 'แสดงตัวเลขครั้งก่อน · ' : ''}${error}` : 'แสดงตัวเลขครั้งก่อน กำลังอัปเดตตัวเลขล่าสุด...'}</span>
              {error && (
                <button type="button" onClick={() => void load()} className="saas-btn-secondary min-h-[36px] text-xs">
                  ลองใหม่
                </button>
              )}
            </div>
          )}
          <p className="text-sm text-slate-600">
            {ymLabel(ym)} · {scopeName}
            {to !== lastDay(ym) && ` · ถึงวันที่ ${formatDateThai(to)}`} · หน่วยเป็นบาท
            <span className="hidden print:inline"> · พิมพ์เมื่อ {formatDateTimeThai(new Date())}</span>
          </p>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
            {cards.map((c) => (
              <div key={c.label} className="saas-stat-card min-w-0">
                <div className="saas-kpi-label">{c.label}</div>
                <div className={`mt-1 text-lg font-bold tabular-nums sm:text-xl ${amtClass(c.value)}`}>{money(c.value)}</div>
                <div className="mt-1 text-xs text-slate-500">{c.note}</div>
              </div>
            ))}
          </div>

          {/* 1. ตรวจยอดรายวัน */}
          <section className="saas-card overflow-hidden" aria-labelledby="bk-days">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <div>
                <h2 id="bk-days" className="text-base font-bold text-slate-900">
                  1. ตรวจยอดรายวัน
                </h2>
                <p className="text-xs text-slate-500">
                  เทียบเงินที่รับในระบบกับยอดที่พนักงานปิด และเงินสดที่นับจริง ·{' '}
                  {badDays === 0 ? (
                    <span className="font-semibold text-emerald-700">ทุกวันตรงกัน</span>
                  ) : (
                    <span className="font-semibold text-rose-700">มี {badDays} วันที่ต้องตรวจ</span>
                  )}
                </p>
              </div>
              <div className="saas-tabs no-print" role="group" aria-label="เลือกวันที่แสดง">
                <button type="button" aria-pressed={!onlyBad} onClick={() => setOnlyBad(false)} className={`saas-tab px-3 py-2 ${!onlyBad ? 'saas-tab-active' : ''}`}>
                  ทุกวัน
                </button>
                <button type="button" aria-pressed={onlyBad} onClick={() => setOnlyBad(true)} className={`saas-tab px-3 py-2 ${onlyBad ? 'saas-tab-active' : ''}`}>
                  เฉพาะวันที่ต้องตรวจ
                </button>
              </div>
            </div>
            {days.length === 0 ? (
              <p className="saas-empty text-sm">{onlyBad ? 'ไม่มีวันที่ยอดไม่ตรง' : 'ยังไม่มีรายการในเดือนนี้'}</p>
            ) : (
              <table className="saas-table saas-table-stack text-sm">
                <thead>
                  <tr>
                    <th>วันที่</th>
                    <th className="text-right">ยอดขาย</th>
                    <th className="text-right">รับเงินในระบบ</th>
                    <th className="text-right">ยอดที่ปิด</th>
                    <th className="text-right">ต่างกัน</th>
                    <th className="text-right">เงินสดนับต่าง</th>
                    <th>สถานะ</th>
                  </tr>
                </thead>
                <tbody>
                  {days.map((d) => (
                    <tr key={`${d.d}:${d.b}`}>
                      <td className="whitespace-nowrap font-medium text-slate-900">
                        {formatDateThai(d.d)}
                        {multi && <span className="block text-xs font-normal text-slate-500">{brName(d.b)}</span>}
                      </td>
                      <td data-label="ยอดขาย" className="text-right tabular-nums">
                        <span>
                          {money(d.sales)} <span className="text-xs text-slate-500">({d.bills} บิล)</span>
                        </span>
                      </td>
                      <td data-label="รับเงิน" className="text-right tabular-nums"><span>{money(d.recv)}</span></td>
                      <td data-label="ยอดที่ปิด" className="text-right tabular-nums"><span>{d.closed == null ? '–' : money(d.closed)}</span></td>
                      <td data-label="ต่างกัน" className={`text-right tabular-nums ${Math.abs(d.gap) >= 1 ? 'font-semibold text-rose-700' : ''}`}>
                        <span>{d.closed == null ? '–' : money(d.gap)}</span>
                      </td>
                      <td data-label="นับต่าง" className={`text-right tabular-nums ${Math.abs(d.countDiff) >= 1 ? 'font-semibold text-rose-700' : ''}`}>
                        <span>{d.closed == null ? '–' : money(d.countDiff)}</span>
                      </td>
                      <td data-label="สถานะ">
                        <span>
                          <span className={`saas-badge ${STATUS_BADGE[d.status]}`}>{DAY_STATUS[d.status]}</span>
                          {d.status === 'partial' && <span className="ml-1 text-xs text-slate-500">ปิดแล้ว {d.closers}/{d.ppl} คน</span>}
                          {d.ackBy && <span className="ml-1 text-xs text-slate-500">รับทราบโดย {d.ackBy}</span>}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          {/* 2. กำไรขาดทุน */}
          <section className="saas-card overflow-hidden" aria-labelledby="bk-pnl">
            <div className="border-b border-slate-200 px-4 py-3">
              <h2 id="bk-pnl" className="text-base font-bold text-slate-900">
                2. กำไรขาดทุน {ymLabel(ym)}
              </h2>
              <p className="text-xs text-slate-500">
                ไม่นับเงินรับแทน {money(view.cur.pass)} บาท ({settings.passthru.join(', ')}) เป็นรายได้ · เปลี่ยนรายการได้ที่ ตั้งค่าระบบ
              </p>
            </div>
            <table className="saas-table text-sm">
              <thead>
                <tr>
                  <th>รายการ</th>
                  <th className="text-right">เดือนนี้</th>
                  <th className="text-right">เดือนก่อน</th>
                  <th className="text-right max-sm:hidden">เปลี่ยน</th>
                </tr>
              </thead>
              <tbody>
                {pnlRows.map((r, i) =>
                  r.kind === 'head' ? (
                    <tr key={i} className="bg-slate-50">
                      <td colSpan={4} className="font-bold text-slate-700">{r.label}</td>
                    </tr>
                  ) : (
                    <tr key={i} className={r.kind === 'total' ? 'bg-sky-50' : undefined}>
                      <td className={`${r.kind === 'sub' ? 'pl-6 text-slate-600' : ''} ${r.kind === 'sum' || r.kind === 'total' ? 'font-bold text-slate-900' : ''} [overflow-wrap:anywhere]`}>
                        {r.label}
                      </td>
                      <td className={`text-right tabular-nums ${amtClass(r.c)} ${r.kind === 'total' ? 'text-base font-bold' : r.kind === 'sum' ? 'font-bold' : ''}`}>{money(r.c)}</td>
                      <td className={`text-right tabular-nums text-slate-500 ${r.kind === 'sum' || r.kind === 'total' ? 'font-semibold' : ''}`}>{money(r.p)}</td>
                      <td className="text-right text-xs text-slate-500 max-sm:hidden">{diffText(Math.abs(r.c), Math.abs(r.p))}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
            <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-500">
              ค่าคอมประกันคิดจากอัตราที่ตั้งไว้ในหน้ารายงาน เป็นยอดประมาณ ยังไม่ใช่เงินที่บริษัทจ่ายจริง
            </p>
          </section>

          {/* 3. เงินสดและเงินในบัญชี */}
          <section className="saas-card overflow-hidden" aria-labelledby="bk-cash">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <div>
                <h2 id="bk-cash" className="text-base font-bold text-slate-900">
                  3. เงินสดและเงินในบัญชี
                </h2>
                <p className="text-xs text-slate-500">
                  ยอดที่ควรมี ณ {formatDateThai(to)} = ยอดยกมา + เงินเข้า − เงินออกทั้งหมดที่บันทึกในระบบ
                  {openDate && ` · นับยอดสะสมตั้งแต่ ${formatDateThai(openDate)}`}
                </p>
              </div>
              {!readOnly && (
              <button
                type="button"
                className="saas-btn-secondary no-print"
                onClick={() => {
                  setOpenDateEdit(data.open_date ?? settings.books?.open_date ?? '');
                  setOpenEdit(
                    Object.fromEntries(
                      scopeIds.map((b) => {
                        const o = data.open[String(b)] ?? {};
                        return [String(b), { cash: o.cash ? String(o.cash) : '', bank: o.bank ? String(o.bank) : '' }];
                      }),
                    ),
                  );
                }}
              >
                ตั้งยอดยกมา
              </button>
              )}
            </div>
            <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2">
              {view.bal.map((b) => {
                const stmtYm = to.slice(0, 7);
                const draftKey = `${b.b}:${stmtYm}`;
                const savedStmt = settings.books?.stmt?.[String(b.b)]?.[stmtYm];
                const rawDraft =
                  draftKey in stmtDrafts
                    ? stmtDrafts[draftKey]
                    : savedStmt !== undefined
                      ? String(savedStmt)
                      : '';
                const parsedDraft = rawDraft.trim() !== '' ? Number(rawDraft) : null;
                const activeStmt = parsedDraft !== null && Number.isFinite(parsedDraft) ? parsedDraft : null;
                const stmtDiff = activeStmt !== null ? round2(activeStmt - b.bank) : null;
                const stmtMatched = stmtDiff !== null && Math.abs(stmtDiff) < 0.005;
                return (
                  <div key={b.b} className="rounded-lg border border-slate-200 p-3">
                    {multi && <div className="mb-2 text-sm font-bold text-slate-900">{b.name}</div>}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                          <Wallet className="h-4 w-4" /> เงินสดในลิ้นชัก
                        </div>
                        <div className={`mt-1 text-lg font-bold tabular-nums ${amtClass(b.cash)}`}>{money(b.cash)}</div>
                        <div className="text-xs text-slate-500">ยกมา {money(b.openCash)}</div>
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                          <Landmark className="h-4 w-4" /> บัญชีธนาคารร้าน
                        </div>
                        <div className={`mt-1 text-lg font-bold tabular-nums ${amtClass(b.bank)}`}>{money(b.bank)}</div>
                        <div className="text-xs text-slate-500">ยกมา {money(b.openBank)}</div>
                      </div>
                    </div>

                    <div className="mt-3 border-t border-slate-100 pt-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <label
                          htmlFor={`bk-stmt-${b.b}`}
                          className="text-xs font-semibold text-slate-600"
                        >
                          เทียบยอด Statement ธนาคารสิ้นเดือน
                        </label>
                        {stmtDiff !== null && (
                          <span
                            className={`saas-badge tabular-nums ${
                              stmtMatched ? 'saas-badge-emerald' : 'saas-badge-rose'
                            }`}
                          >
                            {stmtMatched
                              ? 'ตรงยอดพอดี'
                              : `ต่างกัน ${stmtDiff > 0 ? '+' : ''}${money(stmtDiff)}`}
                          </span>
                        )}
                      </div>
                      {readOnly ? (
                        <div className="mt-1.5 text-xs tabular-nums text-slate-600">
                          {savedStmt !== undefined
                            ? `ยอด Statement ${money(savedStmt)} บาท`
                            : 'ยังไม่ได้บันทึกยอด Statement'}
                        </div>
                      ) : (
                        <div className="no-print mt-2 flex flex-wrap items-center gap-2">
                          <input
                            id={`bk-stmt-${b.b}`}
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            value={rawDraft}
                            onChange={(e) =>
                              setStmtDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))
                            }
                            placeholder=""
                            className="saas-input min-w-0 flex-1 tabular-nums"
                          />
                          <button
                            type="button"
                            disabled={savingStmt === b.b}
                            onClick={() => void saveStmt(b.b, stmtYm, rawDraft)}
                            className="saas-btn-secondary min-h-[44px] shrink-0 px-3 text-xs"
                          >
                            {savingStmt === b.b ? 'กำลังบันทึก...' : 'บันทึก Statement'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <h3 className="px-4 pb-2 text-sm font-bold text-slate-900">เงินเข้า-ออกเดือนนี้</h3>
            {view.flow.lines.length === 0 ? (
              <p className="saas-empty text-sm">ยังไม่มีเงินเข้าออกในเดือนนี้</p>
            ) : (
              <table className="saas-table text-sm">
                <thead>
                  <tr>
                    <th>รายการ</th>
                    <th className="text-right">เงินสด</th>
                    <th className="text-right">บัญชีร้าน</th>
                  </tr>
                </thead>
                <tbody>
                  {view.flow.lines.map((l) => (
                    <tr key={l.label}>
                      <td className="[overflow-wrap:anywhere]">{l.label}</td>
                      <td className={`text-right tabular-nums ${amtClass(l.cash)}`}>{money(l.cash)}</td>
                      <td className={`text-right tabular-nums ${amtClass(l.bank)}`}>{money(l.bank)}</td>
                    </tr>
                  ))}
                  <tr className="bg-slate-50 font-bold">
                    <td>เพิ่ม/ลดสุทธิ</td>
                    <td className={`text-right tabular-nums ${amtClass(view.flow.cashIn + view.flow.cashOut)}`}>{money(view.flow.cashIn + view.flow.cashOut)}</td>
                    <td className={`text-right tabular-nums ${amtClass(view.flow.bankIn + view.flow.bankOut)}`}>{money(view.flow.bankIn + view.flow.bankOut)}</td>
                  </tr>
                </tbody>
              </table>
            )}
            <ul className="space-y-1 border-t border-slate-200 px-4 py-2 text-xs text-slate-500">
              {view.flow.ownerPaid > 0 && <li>เจ้าของออกเงินส่วนตัวจ่ายแทนร้าน {money(view.flow.ownerPaid)} บาท (ไม่หักจากเงินร้าน)</li>}
              {view.flow.otherIn > 0 && <li>รับชำระช่องทางอื่น {money(view.flow.otherIn)} บาท (ไม่นับในเงินสดหรือบัญชีร้าน)</li>}
              {(data.pend?.n ?? 0) > 0 && (
                <li className="font-semibold text-amber-700">
                  เงินโอนรอตรวจ {data.pend?.n} รายการ {money(data.pend?.amt)} บาท ยังไม่นับในยอดนี้
                </li>
              )}
              <li>บัตรเครดิตนับเข้าบัญชีร้านเต็มจำนวน (ยังไม่หักค่าธรรมเนียมธนาคาร)</li>
            </ul>
          </section>

          {/* 4. เงินรับแทนที่ต้องนำส่ง */}
          <section className="saas-card overflow-hidden" aria-labelledby="bk-owe">
            <div className="border-b border-slate-200 px-4 py-3">
              <h2 id="bk-owe" className="text-base font-bold text-slate-900">
                4. เงินรับแทนที่ต้องนำส่ง
              </h2>
              <p className="text-xs text-slate-500">
                ยอดที่เก็บจากลูกค้าแทนขนส่งและบริษัทประกัน เทียบกับที่บันทึกนำส่งแล้ว · ถ้าบริษัทประกันหักค่าคอมก่อนโอน ยอดคงค้างจะเหลือเท่ากับค่าคอม
              </p>
            </div>
            {view.owe.length === 0 ? (
              <p className="saas-empty text-sm">ไม่มีเงินรับแทน</p>
            ) : (
              <table className="saas-table saas-table-stack text-sm">
                <thead>
                  <tr>
                    <th>ประเภท</th>
                    <th className="text-right">รับไว้เดือนนี้</th>
                    <th className="text-right">นำส่งเดือนนี้</th>
                    <th className="text-right">คงค้างสะสม</th>
                    {!readOnly && <th className="no-print">บันทึก</th>}
                  </tr>
                </thead>
                <tbody>
                  {view.owe.map((o) => (
                    <tr key={`${o.b}:${o.kind}`}>
                      <td className="font-medium text-slate-900">
                        {REMIT_LABEL[o.kind]}
                        {multi && <span className="block text-xs font-normal text-slate-500">{brName(o.b)}</span>}
                      </td>
                      <td data-label="รับไว้" className="text-right tabular-nums"><span>{money(o.inPer)}</span></td>
                      <td data-label="นำส่งแล้ว" className="text-right tabular-nums"><span>{money(o.outPer)}</span></td>
                      <td data-label="คงค้าง" className={`text-right font-semibold tabular-nums ${o.left > 0.004 ? 'text-amber-700' : 'text-emerald-700'}`}>
                        <span>{money(o.left)}</span>
                      </td>
                      {!readOnly && (
                      <td data-label="" className="no-print">
                        <button
                          type="button"
                          className="saas-btn-secondary min-h-10"
                          onClick={() =>
                            setRemit({
                              b: o.b,
                              kind: o.kind,
                              date: today,
                              payee: '',
                              amount: o.left > 0 ? String(o.left) : '',
                              commDeduct: '',
                              method: 'bank',
                              drawer: '',
                              note: '',
                            })
                          }
                        >
                          บันทึกนำส่ง
                        </button>
                      </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {view.oweCo.length > 0 && (
              <div className="border-t border-slate-200">
                <div className="px-4 py-2.5 no-print">
                  <button
                    type="button"
                    aria-expanded={showOweCo}
                    onClick={() => setShowOweCo((v) => !v)}
                    className="saas-btn-secondary min-h-[44px] w-full justify-between sm:w-auto"
                  >
                    <span>ดูแยกตามบริษัทประกัน ({view.oweCo.length} รายการ)</span>
                    {showOweCo ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </button>
                </div>
                {showOweCo && (
                  <table className="saas-table saas-table-stack border-t border-slate-200 text-sm">
                    <thead>
                      <tr>
                        <th>ประเภท</th>
                        <th>ชื่อบริษัท</th>
                        <th className="text-right">รับเดือนนี้</th>
                        <th className="text-right">นำส่งเดือนนี้</th>
                        <th className="text-right">คงค้างสะสม</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.oweCo.map((r) => (
                        <tr key={`${r.b}:${r.kind}:${r.co}`}>
                          <td data-label="ประเภท" className="whitespace-nowrap">
                            <span className="saas-badge saas-badge-sky">{r.kind === 'prb' ? 'พ.ร.บ.' : 'ประกัน'}</span>
                          </td>
                          <td data-label="ชื่อบริษัท" className="font-medium text-slate-900">
                            <span className="[overflow-wrap:anywhere]">{r.co}</span>
                            {multi && <span className="block text-xs font-normal text-slate-500">{brName(r.b)}</span>}
                          </td>
                          <td data-label="รับเดือนนี้" className="text-right tabular-nums"><span>{money(r.inPer)}</span></td>
                          <td data-label="นำส่งเดือนนี้" className="text-right tabular-nums"><span>{money(r.remIn)}</span></td>
                          <td data-label="คงค้างสะสม" className={`text-right font-semibold tabular-nums ${r.left > 0.004 ? 'text-amber-700' : 'text-emerald-700'}`}>
                            <span>{money(r.left)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </section>

          {/* 5. ลูกหนี้ */}
          <section className="saas-card overflow-hidden" aria-labelledby="bk-debt">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <div>
                <h2 id="bk-debt" className="text-base font-bold text-slate-900">
                  5. ลูกหนี้ (ลูกค้ายังจ่ายไม่ครบ)
                </h2>
                <p className="text-xs text-slate-500">
                  {data.debtSum?.n ?? 0} บิล รวม {money(data.debtSum?.amt)} บาท · บิลที่เปิดถึงวันที่ {formatDateThai(to)}
                </p>
              </div>
              <button type="button" disabled={data.debt.length === 0} onClick={exportDebt} className="saas-btn-secondary no-print">
                <Download className="h-4 w-4" />
                ไฟล์ Excel
              </button>
            </div>
            {data.debt.length === 0 ? (
              <p className="saas-empty text-sm">ไม่มีลูกหนี้ค้าง</p>
            ) : (
              <table className="saas-table saas-table-stack text-sm">
                <thead>
                  <tr>
                    <th>บิล</th>
                    <th>ลูกค้า</th>
                    <th className="text-right">ยอดบิล</th>
                    <th className="text-right">จ่ายแล้ว</th>
                    <th className="text-right">ค้างจ่าย</th>
                  </tr>
                </thead>
                <tbody>
                  {data.debt.map((x) => (
                    <tr key={x.id}>
                      <td className="whitespace-nowrap font-medium text-slate-900">
                        {x.no}
                        <span className="block text-xs font-normal text-slate-500">
                          {formatDateThai(x.at)} · ค้าง {ageDays(x.at, debtRefDate)} วัน{multi ? ` · ${x.br}` : ''}
                        </span>
                      </td>
                      <td data-label="ลูกค้า">
                        <span className="[overflow-wrap:anywhere]">{[x.plate, x.name, x.tel].filter(Boolean).join(' · ')}</span>
                      </td>
                      <td data-label="ยอดบิล" className="text-right tabular-nums"><span>{money(x.amt)}</span></td>
                      <td data-label="จ่ายแล้ว" className="text-right tabular-nums"><span>{money(x.paid)}</span></td>
                      <td data-label="ค้างจ่าย" className="text-right font-semibold tabular-nums text-amber-700"><span>{money(x.amt - x.paid)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {(data.debtSum?.n ?? 0) > data.debt.length && (
              <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-500">แสดง {data.debt.length} บิลที่ค้างนานที่สุด</p>
            )}
          </section>
        </>
      )}

      <Modal
        open={openEdit !== null}
        onClose={() => !savingOpen && setOpenEdit(null)}
        title="ตั้งยอดยกมา"
        subtitle="เงินที่มีอยู่ก่อนเริ่มบันทึกในระบบ ใช้เป็นจุดเริ่มต้นของยอดคงเหลือ"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="saas-btn-secondary" disabled={savingOpen} onClick={() => setOpenEdit(null)}>
              ยกเลิก
            </button>
            <button type="button" className="saas-btn-primary" disabled={savingOpen} onClick={() => void saveOpen()}>
              {savingOpen ? 'กำลังบันทึก...' : 'บันทึก'}
            </button>
          </div>
        }
      >
        {openEdit && (
          <div className="space-y-4">
            <div>
              <label className="saas-label" htmlFor="bk-open-date">วันที่เริ่มนับยอดยกมา</label>
              <ThaiDateInput
                id="bk-open-date"
                value={openDateEdit}
                onChange={setOpenDateEdit}
                clearable
                className="w-full justify-between"
              />
              <p className="mt-1 text-xs text-slate-500">ถ้าเว้นว่าง จะนับรายการสะสมทั้งหมดตั้งแต่วันแรกในระบบ</p>
            </div>
            {Object.entries(openEdit).map(([b, v]) => (
              <fieldset key={b} className="space-y-2">
                <legend className="text-sm font-bold text-slate-900">{brName(Number(b))}</legend>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="saas-label" htmlFor={`bk-oc-${b}`}>เงินสดในลิ้นชัก</label>
                    <input
                      id={`bk-oc-${b}`}
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      value={v.cash}
                      onChange={(e) => setOpenEdit({ ...openEdit, [b]: { ...v, cash: e.target.value } })}
                      className="saas-input tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="saas-label" htmlFor={`bk-ob-${b}`}>บัญชีธนาคารร้าน</label>
                    <input
                      id={`bk-ob-${b}`}
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      value={v.bank}
                      onChange={(e) => setOpenEdit({ ...openEdit, [b]: { ...v, bank: e.target.value } })}
                      className="saas-input tabular-nums"
                    />
                  </div>
                </div>
              </fieldset>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        open={remit !== null}
        onClose={() => !savingRemit && setRemit(null)}
        title="บันทึกการนำส่งเงินรับแทน"
        subtitle={remit ? `${brName(remit.b)} · ${REMIT_LABEL[remit.kind]}` : undefined}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="saas-btn-secondary" disabled={savingRemit} onClick={() => setRemit(null)}>
              ยกเลิก
            </button>
            <button type="button" className="saas-btn-primary" disabled={savingRemit} onClick={() => void saveRemit()}>
              {savingRemit ? 'กำลังบันทึก...' : 'บันทึกการนำส่ง'}
            </button>
          </div>
        }
      >
        {remit && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="saas-label">วันที่นำส่ง</label>
                <ThaiDateInput value={remit.date} onChange={(iso) => iso && setRemit({ ...remit, date: iso })} className="w-full justify-between" />
              </div>
              <div>
                <label className="saas-label" htmlFor="bk-rm-amt">จำนวนเงิน (บาท) *</label>
                <input
                  id="bk-rm-amt"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  value={remit.amount}
                  onChange={(e) => setRemit({ ...remit, amount: e.target.value })}
                  className="saas-input tabular-nums"
                />
              </div>
            </div>
            {(remit.kind === 'prb' || remit.kind === 'ins') && (
              <div>
                <label className="saas-label" htmlFor="bk-rm-comm">หักค่าคอมไว้ (บาท)</label>
                <input
                  id="bk-rm-comm"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  value={remit.commDeduct}
                  onChange={(e) => setRemit({ ...remit, commDeduct: e.target.value })}
                  className="saas-input tabular-nums"
                />
                {(Number(remit.commDeduct) || 0) > 0 && (
                  <p className="mt-1 text-xs text-slate-600 tabular-nums">
                    ตัดยอดค้างนำส่งรวม {money((Number(remit.amount) || 0) + (Number(remit.commDeduct) || 0))} บาท (โอน/จ่ายจริง {money(Number(remit.amount) || 0)} + ค่าคอม {money(Number(remit.commDeduct) || 0)})
                  </p>
                )}
              </div>
            )}
            <div>
              <span className="saas-label">จ่ายจาก</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="group" aria-label="จ่ายจาก">
                {(['bank', 'drawer', 'owner'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={remit.method === m}
                    onClick={() => setRemit({ ...remit, method: m, drawer: m === 'drawer' ? remit.drawer || remitStaff[0] || '' : remit.drawer })}
                    className={`min-h-11 rounded-lg border px-3 text-sm ${
                      remit.method === m ? 'border-sky-500 bg-sky-50 font-semibold text-sky-800' : 'border-slate-200 bg-white text-slate-700 hover:border-sky-300'
                    }`}
                  >
                    {SRC_LABEL[m]}
                  </button>
                ))}
              </div>
            </div>
            {remit.method === 'drawer' && (
              <div>
                <label className="saas-label" htmlFor="bk-rm-staff">ลิ้นชักพนักงาน *</label>
                <select
                  id="bk-rm-staff"
                  value={remit.drawer}
                  onChange={(e) => setRemit({ ...remit, drawer: e.target.value })}
                  className="saas-select"
                >
                  <option value="">เลือกพนักงาน</option>
                  {remitStaff.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="saas-label" htmlFor="bk-rm-payee">ผู้รับเงิน / หน่วยงาน</label>
                <input
                  id="bk-rm-payee"
                  type="text"
                  value={remit.payee}
                  onChange={(e) => setRemit({ ...remit, payee: e.target.value })}
                  placeholder={remit.kind === 'tax' ? 'เช่น ขนส่งจังหวัด' : 'เช่น ชื่อบริษัทประกัน'}
                  className="saas-input"
                />
              </div>
              <div>
                <label className="saas-label" htmlFor="bk-rm-note">หมายเหตุ</label>
                <input
                  id="bk-rm-note"
                  type="text"
                  value={remit.note}
                  onChange={(e) => setRemit({ ...remit, note: e.target.value })}
                  className="saas-input"
                />
              </div>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmModal
        open={lockConfirm !== null}
        onClose={() => !savingLock && setLockConfirm(null)}
        onConfirm={() => void saveLock()}
        title={lockConfirm === 'lock' ? `ล็อกงวดถึง ${ymLabel(ym)}` : 'ปลดล็อกงวดบัญชี'}
        message={
          lockConfirm === 'lock'
            ? `เมื่อล็อกงวดแล้ว จะไม่สามารถแก้ไขหรือลบรายการย้อนหลังตั้งแต่เดือน ${ymLabel(ym)} ลงไปได้ โดยเจ้าของร้านสามารถปลดล็อกภายหลังได้`
            : `ยกเลิกการล็อกงวด (ปัจจุบันล็อกถึง ${lockedYm ? ymLabel(lockedYm) : ''}) เพื่อให้สามารถแก้ไขรายการย้อนหลังได้`
        }
        confirmLabel={lockConfirm === 'lock' ? 'ยืนยันล็อกงวด' : 'ยืนยันปลดล็อก'}
        cancelLabel="ยกเลิก"
        loading={savingLock}
      />
    </div>
  );
}
