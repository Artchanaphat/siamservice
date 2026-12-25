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
