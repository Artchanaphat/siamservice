import type { Bill, InspQueueItem, PaymentInput, PaymentMethodKey, PaymentMethodLabel } from './types.ts';
import { billNetTotal, billPaidTotal, money, round2 } from './format.ts';

export type PayAmounts = Record<PaymentMethodKey, string>;

const METHODS: ReadonlyArray<[PaymentMethodKey, PaymentMethodLabel, string]> = [
  ['transfer', 'โอน', 'โอนเข้าบัญชี'],
  ['card', 'บัตรเครดิต', 'บัตรเครดิต'],
  ['cash', 'เงินสด', 'เงินสด'],
];

export function parseAmount(raw: string): number {
  const val = parseFloat((raw || '').replace(/,/g, ''));
  return val > 0 ? round2(val) : 0;
}

/**
 * ยอดที่ต้องชำระเปลี่ยนหลังเลือกวิธีรับเงินแล้ว: ถ้าเลือกวิธีเดียวและใส่ไว้เต็มยอดเดิม ให้ตามยอดใหม่
 * ยอดที่รับบางส่วนหรือแบ่งหลายวิธีไม่แตะ
 */
export function followDue(
  amounts: PayAmounts,
  selected: ReadonlySet<PaymentMethodKey>,
  prevDue: number,
  nextDue: number,
): PayAmounts {
  if (Math.abs(nextDue - prevDue) <= 0.004 || selected.size !== 1) return amounts;
  const [key] = selected;
  if (Math.abs(parseAmount(amounts[key]) - prevDue) > 0.004) return amounts;
  return { ...amounts, [key]: nextDue > 0 ? nextDue.toFixed(2) : '' };
}

/** แปลงยอดที่กรอกเป็นรายการรับเงิน เงินสดส่วนที่เกินยอดคือเงินทอน ไม่นับเป็นเงินรับ */
export function buildPayments(
  amounts: PayAmounts,
  selected: ReadonlySet<PaymentMethodKey>,
  due: number,
): { payments: PaymentInput[]; change: number; error?: string } {
  const amt = (k: PaymentMethodKey) => (selected.has(k) ? parseAmount(amounts[k]) : 0);
  const fail = (error: string) => ({ payments: [], change: 0, error });

  for (const [key, , display] of METHODS) {
    if (selected.has(key) && !amt(key)) return fail(`กรุณากรอกจำนวนเงินที่รับเป็น${display}`);
  }
  const nonCash = round2(amt('transfer') + amt('card'));
  if (nonCash - due > 0.004) {
    return fail(`ยอดโอนและบัตรรวมกัน ${money(nonCash)} บาท เกินยอดที่ต้องชำระ ${money(due)} บาท`);
  }
  const payments: PaymentInput[] = [];
  for (const [key, method] of METHODS) {
    const amount = key === 'cash' ? round2(Math.min(amt('cash'), due - nonCash)) : amt(key);
    if (amount > 0) payments.push(key === 'transfer' ? { amount, method, wait: true } : { amount, method });
  }
  return { payments, change: Math.max(0, round2(nonCash + amt('cash') - due)) };
}

export function latestQueue(bill: Pick<Bill, 'insp_queue'>): InspQueueItem | null {
  const q = bill.insp_queue;
  if (!q) return null;
  return Array.isArray(q) ? q.reduce<InspQueueItem | null>((a, b) => (!a || b.id > a.id ? b : a), null) : q;
}

/** ผลจากคิวล่าสุดมาก่อนผลในบิล (กติกาเดียวกับหลังบ้าน worker/src/lib/hooks.ts) */
export function isInspectionFailed(bill: Pick<Bill, 'status' | 'insp_result' | 'insp_queue'>): boolean {
  if (bill.status === 'void') return false;
  const q = latestQueue(bill);
  return (q ? q.status : bill.insp_result) === 'fail';
}

/** ตรวจไม่ผ่าน: เก็บได้แค่ค่าตรวจ (now) ส่วนที่เหลือพักไว้จนตรวจซ้ำผ่าน (held) */
export function failedInspectionDue(bill: Bill): { now: number; held: number } {
  const fee = bill.items.reduce((sum, [label, amount]) => sum + (label === 'ค่าตรวจสภาพ' ? Number(amount) || 0 : 0), 0);
  const paid = billPaidTotal(bill);
  const debt = Math.max(0, round2(billNetTotal(bill) - paid));
  const now = Math.min(debt, Math.max(0, round2(fee - paid)));
  return { now, held: round2(debt - now) };
}
