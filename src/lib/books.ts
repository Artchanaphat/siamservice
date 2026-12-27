// หน้าบัญชี: คิดตัวเลขจากผลของ RPC books (ไม่มีการเขียนข้อมูล)

export type Chan = 'cash' | 'bank' | 'other';
export type RemitKind = 'tax' | 'prb' | 'ins';

interface Amt {
  b: number;
  upto: number;
  per: number;
}

export interface BooksData {
  items: Array<{ label: string; amt: number }>;
  pitems: Array<{ label: string; amt: number }>;
  bills: { n: number; disc: number; refund: number; net: number } | null;
  pbills: { n: number; disc: number; refund: number; net: number } | null;
  exps: Array<{ category: string; amt: number; n: number }>;
  pexps: Array<{ category: string; amt: number; n: number }>;
  pays: Array<Amt & { method: string; kind: 'pay' | 'refund' }>;
  pend: { n: number; amt: number } | null;
  expPaid: Array<Amt & { src: string }>;
  remits: Array<Amt & { kind: string; src: string; settleIn?: number; settleUp?: number }>;
  outs: Array<Amt & { kind: string; src: string }>;
  cashIns?: Array<Amt & { kind: string; src: string }>;
  passIn: Array<Amt & { label: string }>;
  passByCo?: Array<{ b: number; kind: 'prb' | 'ins'; co: string; per: number; upto: number }>;
  remitsByCo?: Array<{ b: number; kind: 'prb' | 'ins'; co: string; per: number; upto: number }>;
  debt: Array<{ id: number; no: string; b: number; br: string; at: string; plate: string; name: string; tel: string; amt: number; paid: number }>;
  debtSum: { n: number; amt: number } | null;
  sales: Array<{ d: string; b: number; n: number; amt: number }>;
  recv: Array<{ d: string; b: number; amt: number; ppl?: number }>;
  closes: Array<{ d: string; b: number; n: number; amt: number; diff: number; uncounted: number }>;
  acks: Array<{ d: string; b: number; ack_by: string }>;
  ledger: Array<{ d: string; b: number; type: string; doc: string; memo: string; inn: number; outt: number; chan: string }>;
  ledgerMore: boolean;
  open: Record<string, { cash?: number; bank?: number }>;
  open_date?: string | null;
  locked_until?: string | null;
  branches: Array<{ id: number; name: string }>;
}

const r2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

/** ช่องทางเงินของการรับชำระ ตรงกับหน้าปิดยอด: เงินสด = ลิ้นชัก, โอน/บัตร = บัญชีร้าน */
export function payChan(method: string): Chan {
  const m = method || '';
  if (/สด/.test(m)) return 'cash';
  if (/โอน|บัตร/.test(m)) return 'bank';
  return 'other';
}

/** ช่องทางของรายจ่าย/นำส่ง/นำเงินออก (drawer/bank/owner) */
export function srcChan(src: string): Chan {
  if (src === 'drawer') return 'cash';
  if (src === 'bank') return 'bank';
  return 'other';
}

export function remitKindOf(label: string): RemitKind {
  if (label === 'พ.ร.บ.') return 'prb';
  if (label === 'ประกันภาคสมัครใจ') return 'ins';
  return 'tax';
}

export const REMIT_LABEL: Record<RemitKind, string> = {
  tax: 'ภาษีและค่าธรรมเนียมขนส่ง',
  prb: 'เบี้ย พ.ร.บ.',
  ins: 'เบี้ยประกันภาคสมัครใจ',
};

export interface PnlSide {
  income: Array<{ label: string; amt: number }>;
  gross: number;
  pass: number;
  disc: number;
  refund: number;
  shopIncome: number;
  comm: number;
  exps: Array<{ category: string; amt: number }>;
  expense: number;
  profit: number;
}

/** กำไรขาดทุน: รายได้ร้าน = ค่าบริการที่ไม่ใช่เงินรับแทน หักส่วนลดและเงินคืน บวกค่าคอม หักรายจ่าย */
export function pnl(
  items: BooksData['items'],
  bills: BooksData['bills'],
  exps: BooksData['exps'],
  passthru: string[],
  comm: number,
): PnlSide {
  const pass = new Set(passthru);
  const income = items
    .filter((i) => i.label !== 'ส่วนลด' && !pass.has(i.label))
    .map((i) => ({ label: i.label, amt: r2(i.amt) }))
    .sort((a, z) => z.amt - a.amt);
  const gross = r2(income.reduce((s, i) => s + i.amt, 0));
  const passAmt = r2(items.filter((i) => pass.has(i.label)).reduce((s, i) => s + i.amt, 0));
  const disc = r2(bills?.disc ?? 0);
  const refund = r2(bills?.refund ?? 0);
  const shopIncome = r2(gross - disc - refund);
  const list = exps.map((e) => ({ category: e.category, amt: r2(e.amt) })).sort((a, z) => z.amt - a.amt);
  const expense = r2(list.reduce((s, e) => s + e.amt, 0));
  return {
    income,
    gross,
    pass: passAmt,
    disc,
    refund,
    shopIncome,
    comm: r2(comm),
    exps: list,
    expense,
    profit: r2(shopIncome + comm - expense),
  };
}

export interface Flow {
  cashIn: number;
  cashOut: number;
  bankIn: number;
  bankOut: number;
  otherIn: number;
  ownerPaid: number;
  lines: Array<{ label: string; cash: number; bank: number; other: number }>;
}

export interface Balance {
  b: number;
  name: string;
  openCash: number;
  openBank: number;
  cash: number;
  bank: number;
}

type Pick = 'upto' | 'per';

/** เงินเข้าออกแยกช่องทาง (+ เข้า, - ออก) */
export function flows(d: BooksData, pick: Pick, onlyBranch?: number): Flow {
  const keep = <T extends { b: number }>(rows: T[]) => (onlyBranch == null ? rows : rows.filter((r) => r.b === onlyBranch));
  const lines = new Map<string, { label: string; cash: number; bank: number; other: number }>();
  const add = (label: string, ch: Chan, v: number) => {
    const x = lines.get(label) ?? { label, cash: 0, bank: 0, other: 0 };
    x[ch] = r2(x[ch] + v);
    lines.set(label, x);
  };
  for (const p of keep(d.pays)) {
    add(p.kind === 'refund' ? 'คืนเงินลูกค้า' : 'รับชำระจากลูกค้า', payChan(p.method), p.kind === 'refund' ? -p[pick] : p[pick]);
  }
  for (const e of keep(d.expPaid)) add('รายจ่ายร้าน', srcChan(e.src), -e[pick]);
  for (const r of keep(d.remits)) add('นำส่งขนส่ง/ประกัน', srcChan(r.src), -r[pick]);
  for (const o of keep(d.outs)) {
    const label = o.kind === 'bank' ? 'นำเงินสดฝากธนาคาร' : o.kind === 'owner' ? 'เจ้าของนำเงินออก' : 'เบิก/นำเงินออกอื่นๆ';
    add(label, srcChan(o.src), -o[pick]);
    if (o.kind === 'bank' && o.src === 'drawer') add(label, 'bank', o[pick]);
  }
  for (const x of keep(d.cashIns ?? [])) {
    add('รับเงินอื่น (เติมเงิน/ค่าคอม)', srcChan(x.src), x[pick]);
  }
  const all = [...lines.values()];
  const sum = (ch: Chan, sign: 1 | -1) => r2(all.reduce((s, l) => s + (sign * l[ch] > 0 ? l[ch] : 0), 0));
  const ownerPaid = r2(
    [...keep(d.expPaid), ...keep(d.remits)].filter((x) => x.src === 'owner').reduce((s, x) => s + x[pick], 0),
  );
  return {
    cashIn: sum('cash', 1),
    cashOut: -sum('cash', -1),
    bankIn: sum('bank', 1),
    bankOut: -sum('bank', -1),
    otherIn: r2(all.filter((l) => l.label.startsWith('รับ')).reduce((s, l) => s + l.other, 0)),
    ownerPaid,
    lines: all,
  };
}

/** เงินคงเหลือ ณ สิ้นงวด แยกสาขา = ยอดยกมา + เงินเข้าออกสะสม */
export function balances(d: BooksData, branchIds: number[]): Balance[] {
  return branchIds.map((b) => {
    const f = flows(d, 'upto', b);
    const net = (ch: 'cash' | 'bank') => f.lines.reduce((s, l) => s + l[ch], 0);
    const o = d.open[String(b)] ?? {};
    const openCash = Number(o.cash) || 0;
    const openBank = Number(o.bank) || 0;
    return {
      b,
      name: d.branches.find((x) => x.id === b)?.name ?? `สาขา ${b}`,
      openCash,
      openBank,
      cash: r2(openCash + net('cash')),
      bank: r2(openBank + net('bank')),
    };
  });
}

export interface Owed {
  b: number;
  kind: RemitKind;
  inPer: number;
  outPer: number;
  inUpto: number;
  outUpto: number;
  left: number;
}

/** เงินรับแทนที่ยังต้องนำส่ง แยกสาขาและประเภท */
export function owed(d: BooksData): Owed[] {
  const map = new Map<string, Owed>();
  const get = (b: number, kind: RemitKind) => {
    const k = `${b}:${kind}`;
    const x = map.get(k) ?? { b, kind, inPer: 0, outPer: 0, inUpto: 0, outUpto: 0, left: 0 };
    map.set(k, x);
    return x;
  };
  for (const p of d.passIn) {
    const x = get(p.b, remitKindOf(p.label));
    x.inPer = r2(x.inPer + p.per);
    x.inUpto = r2(x.inUpto + p.upto);
  }
  for (const r of d.remits) {
    if (r.kind !== 'tax' && r.kind !== 'prb' && r.kind !== 'ins') continue;
    const x = get(r.b, r.kind);
    x.outPer = r2(x.outPer + (r.settleIn ?? r.per));
    x.outUpto = r2(x.outUpto + (r.settleUp ?? r.upto));
  }
  const order: RemitKind[] = ['tax', 'prb', 'ins'];
  return [...map.values()]
    .map((x) => ({ ...x, left: r2(x.inUpto - x.outUpto) }))
    .sort((a, z) => a.b - z.b || order.indexOf(a.kind) - order.indexOf(z.kind));
}

export interface OwedByCompanyRow {
  b: number;
  kind: 'prb' | 'ins';
  co: string;
  inPer: number;
  remIn: number;
  left: number;
}

/** เงินรับแทน (พ.ร.บ./ประกัน) ค้างนำส่งแยกตามบริษัทประกัน */
export function owedByCompany(d: BooksData, branchId: number | null): OwedByCompanyRow[] {
  const map = new Map<string, { b: number; kind: 'prb' | 'ins'; co: string; inPer: number; remIn: number; inUpto: number; remUpto: number }>();
  const get = (b: number, kind: 'prb' | 'ins', rawCo: string) => {
    const co = (rawCo || '').trim() || 'ไม่ระบุบริษัท';
    const k = `${b}:${kind}:${co}`;
    const x = map.get(k) ?? { b, kind, co, inPer: 0, remIn: 0, inUpto: 0, remUpto: 0 };
    map.set(k, x);
    return x;
  };
  for (const p of d.passByCo ?? []) {
    if (branchId != null && p.b !== branchId) continue;
    const x = get(p.b, p.kind, p.co);
    x.inPer = r2(x.inPer + p.per);
    x.inUpto = r2(x.inUpto + p.upto);
  }
  for (const r of d.remitsByCo ?? []) {
    if (branchId != null && r.b !== branchId) continue;
    const x = get(r.b, r.kind, r.co);
    x.remIn = r2(x.remIn + r.per);
    x.remUpto = r2(x.remUpto + r.upto);
  }
  return [...map.values()]
    .map((x) => ({
      b: x.b,
      kind: x.kind,
      co: x.co,
      inPer: x.inPer,
      remIn: x.remIn,
      left: r2(x.inUpto - x.remUpto),
    }))
    .filter((x) => !(x.inPer === 0 && x.remIn === 0 && Math.abs(x.left) < 0.005))
    .sort((a, z) => z.left - a.left || a.b - z.b || a.kind.localeCompare(z.kind) || a.co.localeCompare(z.co));
}

export type DayStatus = 'ok' | 'noclose' | 'partial' | 'diff' | 'count' | 'uncounted';

export interface DayRow {
  d: string;
  b: number;
  bills: number;
  sales: number;
  recv: number;
  closed: number | null;
  /** คนที่รับเงินวันนั้น กับคนที่ปิดยอดแล้ว */
  ppl: number;
  closers: number;
  gap: number;
  countDiff: number;
  ackBy: string;
  status: DayStatus;
}

export const DAY_STATUS: Record<DayStatus, string> = {
  ok: 'ตรง',
  noclose: 'ยังไม่ปิดยอด',
  partial: 'ปิดยอดยังไม่ครบทุกคน',
  diff: 'ยอดปิดไม่ตรงกับเงินที่รับ',
  count: 'เงินสดนับไม่ตรง',
  uncounted: 'ยังไม่นับเงินสด',
};

/** ตรวจยอดรายวัน: เงินที่รับในระบบ เทียบยอดที่ปิด และเงินสดที่นับจริง */
export function dayRows(d: BooksData): DayRow[] {
  const map = new Map<string, DayRow>();
  const get = (day: string, b: number) => {
    const k = `${day}:${b}`;
    const x =
      map.get(k) ??
      { d: day, b, bills: 0, sales: 0, recv: 0, closed: null, ppl: 0, closers: 0, gap: 0, countDiff: 0, ackBy: '', status: 'ok' as DayStatus };
    map.set(k, x);
    return x;
  };
  const uncounted = new Set<string>();
  for (const s of d.sales) Object.assign(get(s.d, s.b), { bills: s.n, sales: r2(s.amt) });
  for (const r of d.recv) Object.assign(get(r.d, r.b), { recv: r2(r.amt), ppl: r.ppl ?? 0 });
  for (const c of d.closes) {
    Object.assign(get(c.d, c.b), { closed: r2(c.amt), closers: c.n, countDiff: r2(c.diff) });
    if (c.uncounted > 0) uncounted.add(`${c.d}:${c.b}`);
  }
  for (const a of d.acks) get(a.d, a.b).ackBy = a.ack_by;
  const rows = [...map.values()].map((x) => {
    const gap = x.closed == null ? 0 : r2(x.closed - x.recv);
    let status: DayStatus = 'ok';
    if (x.closed == null) status = x.recv !== 0 || x.bills > 0 ? 'noclose' : 'ok';
    else if (x.closers < x.ppl) status = 'partial';
    else if (Math.abs(gap) >= 1) status = 'diff';
    else if (Math.abs(x.countDiff) >= 1) status = 'count';
    else if (uncounted.has(`${x.d}:${x.b}`)) status = 'uncounted';
    return { ...x, gap, status };
  });
  return rows.sort((a, z) => z.d.localeCompare(a.d) || a.b - z.b);
}

/** เปลี่ยนจากงวดก่อน เป็นข้อความสั้น */
export function diffText(cur: number, prev: number): string {
  if (!prev) return cur ? 'ใหม่' : '–';
  const p = ((cur - prev) / Math.abs(prev)) * 100;
  if (Math.abs(p) < 1) return 'เท่าเดิม';
  return `${p > 0 ? '+' : ''}${Math.round(p)}%`;
}
