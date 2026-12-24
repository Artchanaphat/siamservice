import type { AppSettings, ShopInfo, Vehicle } from './types.ts';
import { daysUntil, formatDateThai } from './format.ts';

export type SmsKind = 'reg' | 'ins';

export const SMS_KINDS: Record<SmsKind, { field: 'tax_exp' | 'ins_exp'; label: string }> = {
  reg: { field: 'tax_exp', label: 'ภาษีรถ' },
  ins: { field: 'ins_exp', label: 'ประกันภาคสมัครใจ' },
};

export const SMS_DEFAULTS: Record<SmsKind, string> = {
  reg: 'รถทะเบียน {ทะเบียน} {จังหวัด} ภาษีจะหมดอายุ {วันหมดอายุ} ต่อภาษีได้ที่ {ชื่อร้าน} โทร {เบอร์ร้าน}',
  ins: 'ประกันรถ {ทะเบียน} {จังหวัด} จะหมดอายุ {วันหมดอายุ} ต่ออายุได้ที่ {ชื่อร้าน} โทร {เบอร์ร้าน}',
};

export const SMS_VARS = ['{ทะเบียน}', '{จังหวัด}', '{วันหมดอายุ}', '{ชื่อลูกค้า}', '{ชื่อร้าน}', '{เบอร์ร้าน}'];

/**
 * จำนวนต่อคำขอหนึ่งครั้ง: แต่ละข้อความใช้การเรียกภายนอกหลายครั้งบน Worker
 * จึงส่งทีละน้อยเพื่อไม่ชนเพดานต่อคำขอ
 */
export const SMS_BATCH = 10;

export interface SmsSendResult {
  sent: number;
  failed: number;
  remaining: unknown;
  results: { vehicle_id?: number | null; ok: boolean; error?: string }[];
}

export type SmsCreditResult = { ok: true; credit: unknown } | { ok: false; error: string };

export const smsTemplate = (s: AppSettings, kind: SmsKind): string =>
  (kind === 'reg' ? s.sms_tpl_reg : s.sms_tpl_ins) || SMS_DEFAULTS[kind];

export const customerName = (v: Vehicle): string =>
  [v.customers?.first_name, v.customers?.last_name].filter(Boolean).join(' ');

/** เบอร์มือถือไทย 10 หลัก หรือค่าว่างถ้าส่ง SMS ไม่ได้ */
export function smsMobile(tel: unknown): string {
  const n = String(tel ?? '').replace(/\D/g, '');
  if (/^0[689]\d{8}$/.test(n)) return n;
  return /^66[689]\d{8}$/.test(n) ? '0' + n.slice(2) : '';
}

/** ภาษาไทย 70 ตัวต่อเครดิต (ยาวกว่านั้นส่วนละ 67) · อังกฤษล้วน 160 (ส่วนละ 153) */
export function smsParts(text: string): number {
  const n = [...text].length;
  if (!n) return 0;
  // eslint-disable-next-line no-control-regex
  const [single, multi] = /[^\x00-\x7F]/.test(text) ? [70, 67] : [160, 153];
  return n <= single ? 1 : Math.ceil(n / multi);
}

export function fillTemplate(
  tpl: string,
  v: Vehicle,
  kind: SmsKind,
  shop: Pick<ShopInfo, 'title' | 'phone'>,
): string {
  const vals: Record<string, string> = {
    '{ทะเบียน}': (v.plate || '').replace(/\s/g, ''),
    '{จังหวัด}': v.province || '',
    '{วันหมดอายุ}': formatDateThai(v[SMS_KINDS[kind].field]),
    '{ชื่อลูกค้า}': customerName(v),
    '{ชื่อร้าน}': shop.title,
    '{เบอร์ร้าน}': shop.phone,
  };
  const base = shop.phone ? tpl : tpl.replace(/\s*โทร\.?\s*\{เบอร์ร้าน\}/g, '');
  return SMS_VARS.reduce((t, k) => t.replaceAll(k, vals[k]), base)
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export const sentKeys = (rows: { vehicle_id: number; kind: string }[]): Set<string> =>
  new Set(rows.map((r) => `${r.kind}:${r.vehicle_id}`));

export function pendingVehicles(
  list: Vehicle[],
  kind: SmsKind,
  days: number,
  sent: Set<string>,
  today?: Date,
): Vehicle[] {
  const left = (v: Vehicle): number => daysUntil(v[SMS_KINDS[kind].field], today) ?? 0;
  return list
    .filter((v) => left(v) >= 1 && left(v) <= days && smsMobile(v.customers?.tel) && !sent.has(`${kind}:${v.id}`))
    .sort((a, b) => left(a) - left(b));
}

/** ThaiBulkSMS ส่งยอดเครดิตมาหลายรูปแบบ (ตัวเลข ข้อความ หรือแยกตามประเภทเครดิต) */
export function creditOf(j: unknown, force: string): number | null {
  if (typeof j === 'number') return j;
  if (typeof j === 'string') return j.trim() !== '' && !Number.isNaN(Number(j)) ? Number(j) : null;
  if (!j || typeof j !== 'object') return null;
  const o = j as Record<string, unknown>;
  const first = [force === 'corporate' ? 'corporate' : 'standard', 'remaining_credit', 'credit', 'balance', 'remaining'];
  for (const k of [...first.filter((x) => x in o), ...Object.keys(o)]) {
    const v = creditOf(o[k], force);
    if (v != null) return v;
  }
  return null;
}

export function smsSettingsError(s: Pick<AppSettings, 'sms_sender' | 'sms_tpl_reg' | 'sms_tpl_ins'>): string {
  const sender = s.sms_sender.trim();
  if (sender && !/^[A-Za-z0-9 .-]{1,11}$/.test(sender)) {
    return 'ชื่อผู้ส่งต้องเป็นภาษาอังกฤษหรือตัวเลข ไม่เกิน 11 ตัว';
  }
  if (!s.sms_tpl_reg.trim() || !s.sms_tpl_ins.trim()) return 'กรุณากรอกข้อความ SMS ให้ครบ';
  return '';
}
