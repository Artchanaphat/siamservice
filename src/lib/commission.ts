import { round2 } from './format.ts';

/** อัตราค่าคอม (%) [พ.ร.บ., ประกัน] ค่าเริ่มต้น + รายบริษัท (รูปแบบเดียวกับระบบเดิม SET.comm) */
export interface CommRates {
  basis?: 'net' | 'gross';
  def: [number, number];
  co: Record<string, [number | null, number | null]>;
}

export type CommKind = 'prb' | 'ins';

export interface CommBill {
  id: number;
  no: string;
  br: string;
  at: string;
  plate: string | null;
  name: string | null;
  prb_co: string;
  prb: number;
  ins_co: string;
  ins: number;
}

export interface CommLine {
  company: string;
  kind: CommKind;
  n: number;
  gross: number;
  net: number;
  rate: number;
  custom: boolean;
  comm: number;
}

/** เบี้ยสุทธิ = เบี้ยรวม ÷ 1.07428 (หักภาษีมูลค่าเพิ่ม 7% และอากร 0.4%) */
export const NET_DIV = 1.07428;
export const NO_COMPANY = 'ไม่ระบุบริษัท';
const IDX: Record<CommKind, 0 | 1> = { prb: 0, ins: 1 };

export const emptyRates = (): CommRates => ({ basis: 'net', def: [0, 0], co: {} });

export function normRates(r: unknown): CommRates {
  const x = (r && typeof r === 'object' ? r : {}) as Partial<CommRates>;
  const num = (v: unknown) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : null);
  const co: CommRates['co'] = {};
  for (const [k, v] of Object.entries(x.co || {})) {
    if (Array.isArray(v)) co[k] = [num(v[0]), num(v[1])];
  }
  const d = Array.isArray(x.def) ? x.def : [0, 0];
  return { basis: 'net', def: [num(d[0]) ?? 0, num(d[1]) ?? 0], co };
}

export function rateFor(r: CommRates, company: string, kind: CommKind): { rate: number; custom: boolean } {
  const v = company ? r.co[company]?.[IDX[kind]] : null;
  return v == null ? { rate: r.def[IDX[kind]], custom: false } : { rate: v, custom: true };
}

export const netOf = (gross: number) => round2(gross / NET_DIV);

/** รวมตามบริษัทและประเภท เรียงค่าคอมมากไปน้อย */
export function commLines(bills: CommBill[], r: CommRates): CommLine[] {
  const m = new Map<string, { company: string; kind: CommKind; n: number; gross: number }>();
  for (const b of bills) {
    for (const kind of ['prb', 'ins'] as const) {
      const g = Number(b[kind]) || 0;
      if (g <= 0) continue;
      const company = (kind === 'prb' ? b.prb_co : b.ins_co)?.trim() || '';
      const key = `${kind}|${company}`;
      const x = m.get(key) ?? { company, kind, n: 0, gross: 0 };
      x.n += 1;
      x.gross += g;
      m.set(key, x);
    }
  }
  return [...m.values()]
    .map((x) => {
      const gross = round2(x.gross);
      const net = netOf(gross);
      const { rate, custom } = rateFor(r, x.company, x.kind);
      return { ...x, gross, net, rate, custom, comm: round2((net * rate) / 100) };
    })
    .sort((a, z) => z.comm - a.comm || z.gross - a.gross);
}

export function commTotals(lines: CommLine[]) {
  const t = (k: CommKind) => {
    const l = lines.filter((x) => x.kind === k);
    return {
      n: l.reduce((s, x) => s + x.n, 0),
      gross: round2(l.reduce((s, x) => s + x.gross, 0)),
      comm: round2(l.reduce((s, x) => s + x.comm, 0)),
    };
  };
  const prb = t('prb');
  const ins = t('ins');
  return { prb, ins, comm: round2(prb.comm + ins.comm) };
}
