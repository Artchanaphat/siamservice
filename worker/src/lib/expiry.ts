import type { Env } from '../env.ts';
import { bkkDate } from './hooks.ts';

// วันหมดอายุภาษี/พ.ร.บ. ของรถ: ขายแล้วเลื่อนไปอีกปี ยกเลิกบิลแล้วเลื่อนกลับ

export const TAX = 'ค่าภาษีรถ';
export const PRB = 'พ.ร.บ.';

const DAY = 86400e3;
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const addYear = (iso: string, n: number) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.toISOString().slice(0, 10);
};

export function itemsOf(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  try {
    const v = JSON.parse(String(raw || '[]'));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export const sold = (items: unknown[], label: string) =>
  items.some((it) => Array.isArray(it) && it[0] === label && +(it[1] as number) > 0);

/**
 * วันหมดอายุที่เก็บไว้ยังเป็นของเดิมก่อนต่อหรือยัง (ต่อภาษีได้ก่อนหมด 3 เดือน)
 * ภาษี: วันเดิมอยู่ช่วง วันที่ขาย −245 วัน ถึง +120 วัน · พ.ร.บ.: ยังไม่ถึงวันที่ขาย +60 วัน
 */
export function taxNeedsRoll(exp: string | null, soldOn: string): boolean {
  return !!exp && exp > addDays(soldOn, -245) && exp <= addDays(soldOn, 120);
}
export function prbNeedsRoll(exp: string | null, soldOn: string): boolean {
  return !exp || exp <= addDays(soldOn, 60);
}
export function prbNext(exp: string | null, soldOn: string): string {
  return addYear(exp && exp >= soldOn ? exp : soldOn, 1);
}

/** ยกเลิกบิล: ถ้าไม่มีบิลอื่นที่ยังต่อภาษี/พ.ร.บ. ให้รถคันนี้ในรอบเดียวกัน เลื่อนวันกลับหนึ่งปี */
export async function rollbackStmt(env: Env, b: Record<string, unknown>): Promise<D1PreparedStatement | null> {
  const items = itemsOf(b.items);
  const tax = sold(items, TAX);
  const prb = sold(items, PRB);
  if ((!tax && !prb) || !b.vehicle_id) return null;
  const other = async (label: string) =>
    !!(await env.DB.prepare(
      `select 1 from bills b where vehicle_id=? and id<>? and status<>'void' and bill_at>?
        and exists (select 1 from json_each(b.items) j where json_extract(j.value,'$[0]')=? and json_extract(j.value,'$[1]')>0)`,
    )
      // บิลอื่นที่ขายรายการเดียวกันหลังบิลนี้ หรือก่อนหน้าไม่เกิน 180 วัน (เช่นเปิดบิลซ้ำ) ยังต่อให้อยู่ จึงไม่เลื่อนกลับ
      .bind(b.vehicle_id, b.id, new Date(Date.parse(String(b.bill_at)) - 180 * DAY).toISOString(), label)
      .first());
  const doTax = tax && !(await other(TAX));
  const doPrb = prb && !(await other(PRB));
  if (!doTax && !doPrb) return null;
  const d = bkkDate(String(b.bill_at));
  return env.DB.prepare(
    `update vehicles set tax_exp=case when ? and tax_exp>? then date(tax_exp,'-1 year') else tax_exp end,
      prb_exp=case when ? and prb_exp>? then date(prb_exp,'-1 year') else prb_exp end where id=?`,
  ).bind(doTax ? 1 : 0, addDays(d, 120), doPrb ? 1 : 0, addDays(d, 60), b.vehicle_id);
}

export interface ExpiryFix {
  id: number;
  plate: string;
  tax?: [string | null, string];
  prb?: [string | null, string];
}

/** รถที่ขายภาษี/พ.ร.บ. ไปแล้วแต่วันหมดอายุยังเป็นวันเดิม (บิลก่อนระบบเลื่อนวันให้เอง) */
export async function expiryFixes(env: Env): Promise<ExpiryFix[]> {
  const lastSale = (label: string) => `(select max(date(b.bill_at,'+7 hours')) from bills b where b.vehicle_id=v.id and b.status<>'void'
      and exists (select 1 from json_each(b.items) j where json_extract(j.value,'$[0]')='${label}' and json_extract(j.value,'$[1]')>0))`;
  const { results } = await env.DB.prepare(
    `select * from (select v.id,v.plate,v.province,v.tax_exp,v.prb_exp,${lastSale(TAX)} td,${lastSale(PRB)} pd from vehicles v)
      where td is not null or pd is not null`,
  ).all<{ id: number; plate: string; province: string; tax_exp: string | null; prb_exp: string | null; td: string | null; pd: string | null }>();
  const out: ExpiryFix[] = [];
  for (const r of results) {
    const f: ExpiryFix = { id: r.id, plate: `${r.plate} ${r.province}`.trim() };
    if (r.td && taxNeedsRoll(r.tax_exp, r.td)) f.tax = [r.tax_exp, addYear(r.tax_exp!, 1)];
    if (r.pd && prbNeedsRoll(r.prb_exp, r.pd)) f.prb = [r.prb_exp, prbNext(r.prb_exp, r.pd)];
    if (f.tax || f.prb) out.push(f);
  }
  return out;
}
