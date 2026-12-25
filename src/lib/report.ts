import { TH_MONTHS_FULL, formatDateThai, round2 } from './format.ts';
import { monthMoney } from './owner-money.ts';

export type ReportUnit = 'day' | 'month' | 'year';

export interface ReportRaw {
  k: string; // 'YYYY-MM-DD' | 'YYYY-MM' | 'YYYY'
  bills: number;
  total: number;
  pass: number;
  expense: number;
}

export interface MoneyReport {
  /** วันแรกที่มีข้อมูลในระบบ */
  first: string | null;
  rows: ReportRaw[];
}

export interface ReportLine {
  k: string;
  bills: number;
  shop: number;
  held: number;
  expense: number;
  left: number;
  empty: boolean;
}

const two = (n: number) => String(n).padStart(2, '0');

/** ช่วงที่ต้องถามเซิร์ฟเวอร์ (ym = 'YYYY-MM' ที่เลือกอยู่) */
export function reportRange(unit: ReportUnit, ym: string, today: string): [string, string] {
  const [y, m] = ym.split('-').map(Number);
  if (unit === 'day') return [`${ym}-01`, `${ym}-${two(new Date(y, m, 0).getDate())}`];
  if (unit === 'month') return [`${y}-01-01`, `${y}-12-31`];
  return ['2000-01-01', `${today.slice(0, 4)}-12-31`];
}

export function shiftPeriod(unit: ReportUnit, ym: string, step: number): string {
  const [y, m] = ym.split('-').map(Number);
  const n = y * 12 + (m - 1) + step * (unit === 'day' ? 1 : 12);
  return `${Math.floor(n / 12)}-${two((n % 12) + 1)}`;
}

/** เติมช่วงที่ไม่มีรายการให้ครบ แล้วแยกเงินของร้านกับเงินที่เก็บแทน */
export function reportLines(
  unit: ReportUnit,
  ym: string,
  today: string,
  first: string | null,
  raw: ReportRaw[],
): ReportLine[] {
  const year = ym.slice(0, 4);
  let keys: string[];
  if (unit === 'day') {
    const last = Number(reportRange('day', ym, today)[1].slice(8));
    keys = Array.from({ length: last }, (_, i) => `${ym}-${two(i + 1)}`);
  } else if (unit === 'month') {
    keys = Array.from({ length: 12 }, (_, i) => `${year}-${two(i + 1)}`);
  } else {
    const end = Number(today.slice(0, 4));
    const start = Math.min(end, Number((first || today).slice(0, 4)));
    keys = Array.from({ length: end - start + 1 }, (_, i) => String(start + i));
  }
  const byKey = new Map(raw.map((r) => [r.k, r]));
  // ช่วงในอนาคตไม่ต้องแสดง ยกเว้นมีรายการลงไว้ล่วงหน้า ไม่อย่างนั้นยอดรวมจะไม่ครบ
  const shown = keys.filter((k) => k <= today.slice(0, k.length) || byKey.has(k));
  return shown.map((k) => {
    const r = byKey.get(k);
    const m = monthMoney(r ?? { total: 0, pass: 0, expense: 0 }, 0);
    return { k, bills: r?.bills ?? 0, shop: m.shop, held: m.held, expense: m.expense, left: m.left, empty: !r };
  });
}

export function sumLines(lines: ReportLine[]) {
  const add = (f: (l: ReportLine) => number) => round2(lines.reduce((s, l) => s + f(l), 0));
  return {
    bills: add((l) => l.bills),
    shop: add((l) => l.shop),
    held: add((l) => l.held),
    expense: add((l) => l.expense),
    left: add((l) => l.left),
  };
}

export function periodLabel(k: string): string {
  if (k.length === 10) return formatDateThai(k);
  const be = Number(k.slice(0, 4)) + 543;
  return k.length === 7 ? `${TH_MONTHS_FULL[Number(k.slice(5)) - 1]} ${be}` : `ปี ${be}`;
}

/** ช่วงวันที่ของคีย์ช่วง ('YYYY-MM-DD' | 'YYYY-MM' | 'YYYY') */
export function keyRange(k: string): [string, string] {
  if (k.length === 10) return [k, k];
  if (k.length === 7) {
    const [y, m] = k.split('-').map(Number);
    return [`${k}-01`, `${k}-${two(new Date(y, m, 0).getDate())}`];
  }
  return [`${k}-01-01`, `${k}-12-31`];
}

/** ช่วงก่อนหน้าที่ยาวเท่ากัน: วันก่อน / เดือนก่อน / ปีก่อน */
export function prevKey(k: string): string {
  if (k.length === 4) return String(Number(k) - 1);
  if (k.length === 7) return shiftPeriod('day', k, -1);
  const d = new Date(`${k}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export const PREV_LABEL: Record<number, string> = { 10: 'วันก่อน', 7: 'เดือนก่อน', 4: 'ปีก่อน' };

/** เปลี่ยนแปลงจากช่วงก่อน เป็นข้อความสั้น */
export function changeText(cur: number, prev: number): { text: string; tone: 'up' | 'down' | 'same' } {
  const d = round2(cur - prev);
  if (Math.abs(d) < 0.005) return { text: 'เท่าเดิม', tone: 'same' };
  const p = prev > 0 ? Math.round((Math.abs(d) / prev) * 100) : null;
  const pct = p === null ? '' : p === 0 ? ' (ไม่ถึง 1%)' : ` (${d > 0 ? '+' : '−'}${p.toLocaleString('en-US')}%)`;
  const amt = Math.abs(d).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return { text: `${d > 0 ? 'เพิ่ม' : 'ลด'} ${amt}${pct}`, tone: d > 0 ? 'up' : 'down' };
}
