import type { DltStatus } from './types.ts';

/** ข้อเท็จจริงของรถหนึ่งคันที่ใช้ตัดสินว่าต้องทำอะไรต่อ */
export interface TrackFacts {
  needInsp: boolean;
  insp: 'pass' | 'fail' | '';
  /** ยอดค้างที่ยังไม่ยืนยัน รวมเงินโอนที่รอตรวจ */
  debt: number;
  /** เงินโอนที่รอตรวจ */
  pending: number;
  /** ค่าตรวจที่ยังเก็บได้เมื่อตรวจไม่ผ่าน */
  failDue: number;
  needDlt: boolean;
  dlt: DltStatus;
  delivered: boolean;
  /** เปลี่ยนผลตรวจที่ลงไปแล้วได้ (เจ้าของหรือหัวหน้าสาขา) */
  canRetest: boolean;
}

export type TrackStep =
  | 'insp'
  | 'retest'
  | 'wait_retest'
  | 'pay'
  | 'verify'
  | 'dlt'
  | 'deliver'
  | 'done';

export type TrackGroup = 'insp' | 'pay' | 'dlt' | 'deliver' | 'done';

const EPS = 0.004;

/** งานถัดไปของรถคันนี้ มีได้อย่างเดียว */
export function trackNext(t: TrackFacts): TrackStep {
  const failed = t.needInsp && t.insp === 'fail';
  // งานที่ขนส่งรับไปจนได้ป้ายแล้วเดินต่อได้ แม้ผลตรวจล่าสุดไม่ผ่าน (กติกาเดียวกับหลังบ้าน)
  const dltMoving = t.needDlt && t.dlt === 'plate';
  if (failed && !dltMoving && !(t.needDlt && t.dlt === 'done')) {
    if (t.failDue > EPS) return 'pay';
    if (t.pending > EPS) return 'verify';
    return t.canRetest ? 'retest' : 'wait_retest';
  }
  if (t.needInsp && t.insp === '' && !t.delivered) return 'insp';
  if (t.debt - t.pending > EPS) return 'pay';
  if (t.pending > EPS) return 'verify';
  if (t.needDlt && t.dlt !== 'done') return 'dlt';
  return t.delivered ? 'done' : 'deliver';
}

export function trackGroup(step: TrackStep): TrackGroup {
  if (step === 'retest' || step === 'wait_retest') return 'insp';
  if (step === 'verify') return 'pay';
  return step;
}

/** ขั้นที่ยังเหลือหลังทำขั้นนี้เสร็จ */
export function remainingSteps(t: TrackFacts): string[] {
  const now = trackGroup(trackNext(t));
  const out: string[] = [];
  if (now !== 'pay' && t.debt > EPS) out.push('รับเงิน');
  if (now !== 'dlt' && t.needDlt && t.dlt !== 'done') out.push('งานขนส่ง');
  if (now !== 'deliver' && !t.delivered) out.push('ส่งมอบ');
  return out;
}

/** ถึงวันนัดรับเอกสารแล้ว (รวมที่เลยนัด) และยังไม่ส่งมอบ */
export function isPickDue(pickDate: string | null | undefined, delivered: boolean, todayIso: string): boolean {
  const d = String(pickDate || '').slice(0, 10);
  return !delivered && /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= todayIso;
}

/** ข้อความวันนัดรับ: "นัดรับวันนี้" / "เลยนัดรับ 2 วัน" / "นัดรับอีก 3 วัน" */
export function pickDueText(pickDate: string, todayIso: string): { text: string; tone: 'late' | 'today' | 'later' } {
  const d = String(pickDate).slice(0, 10);
  const days = Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(todayIso + 'T00:00:00Z')) / 86400000);
  if (days === 0) return { text: 'นัดรับวันนี้', tone: 'today' };
  if (days < 0) return { text: `เลยนัดรับ ${-days} วัน`, tone: 'late' };
  return { text: `นัดรับอีก ${days} วัน`, tone: 'later' };
}
