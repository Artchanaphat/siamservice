import type { Bill, Branch, CarTypeCode, Payment, ShopInfo } from './types.ts';

export const DAY_MS = 86_400_000;

export const TH_MONTHS_SHORT = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
] as const;

export const TH_MONTHS_FULL = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
] as const;

export const TH_DAYS = [
  'อาทิตย์',
  'จันทร์',
  'อังคาร',
  'พุธ',
  'พฤหัสบดี',
  'ศุกร์',
  'เสาร์',
] as const;

export const CAR_TYPES: ReadonlyArray<readonly [CarTypeCode, string, 'cc' | 'kg' | 'moto' | 'ev' | 'evmoto' | 'none']> = [
  ['sedan', 'รถยนต์นั่งส่วนบุคคลไม่เกิน 7 คน (รย.1)', 'cc'],
  ['van', 'รถยนต์นั่งส่วนบุคคลเกิน 7 คน (รย.2)', 'kg'],
  ['pickup', 'รถยนต์บรรทุกส่วนบุคคล (รย.3)', 'kg'],
  ['moto', 'รถจักรยานยนต์ (รย.12)', 'moto'],
  ['moto_pub', 'รถจักรยานยนต์สาธารณะ (รย.17)', 'moto'],
  ['tractor', 'รถแทรกเตอร์ลากจูง (รย.13)', 'none'],
  ['trailer', 'รถพ่วง / รถกึ่งพ่วง (รย.16)', 'none'],
  ['truck6', 'รถบรรทุก 6 ล้อ (ขบ.)', 'none'],
  ['truck10', 'รถบรรทุก 10 ล้อ (ขบ.)', 'none'],
  ['taxi', 'รถยนต์รับจ้าง (TAXI)', 'none'],
  ['ev', 'EV นั่งส่วนบุคคลไม่เกิน 7 ที่นั่ง', 'ev'],
  ['ev_van', 'EV นั่งส่วนบุคคลเกิน 7 ที่นั่ง', 'ev'],
  ['ev_moto', 'EV จักรยานยนต์ไฟฟ้า', 'evmoto'],
  ['other', 'อื่นๆ', 'none'],
];

export const CAR_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  CAR_TYPES.map(([code, label]) => [code, label]),
);

export function carTypeLabel(code?: string | null): string {
  if (!code) return 'ไม่ระบุประเภทรถ';
  return CAR_TYPE_LABELS[code] ?? `ไม่ทราบประเภท (${code})`;
}

export function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * ร้านเก็บเงินเป็นบาทเต็ม: ปัดเศษสตางค์ขึ้นทุกยอดที่เป็นบวก (645.21 -> 646)
 * Exact parity with v1 `up(x)`.
 */
export function ceilBaht(n: number): number {
  return n > 0 ? Math.ceil(Math.round(n * 100) / 100) : n;
}

export function money(n: number | string | null | undefined): string {
  return (+(n ?? 0) || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function baht(n: number | string | null | undefined): string {
  return `${(+(n ?? 0) || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 })} ฿`;
}

/**
 * แปลงตัวเลขเป็นคำอ่านเงินบาทภาษาไทย เช่น 2545.21 -> สองพันห้าร้อยสี่สิบห้าบาทยี่สิบเอ็ดสตางค์
 * Exact parity with v1 `bahtText(n)`.
 */
export function bahtText(n: number): string {
  const digits = ['', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
  const places = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];

  const readGroup = (s: string, hi = false): string => {
    const clean = s.replace(/^0+/, '');
    if (!clean) return '';
    if (clean.length > 6) {
      return `${readGroup(clean.slice(0, -6))}ล้าน${readGroup(clean.slice(-6), true)}`;
    }
    let out = '';
    const len = clean.length;
    for (let i = 0; i < len; i++) {
      const d = Number(clean[i]);
      const p = len - i - 1;
      if (!d) continue;
      const word =
        p === 0 && d === 1 && (len > 1 || hi)
          ? 'เอ็ด'
          : p === 1 && d === 2
            ? 'ยี่'
            : p === 1 && d === 1
              ? ''
              : digits[d];
      out += word + places[p];
    }
    return out;
  };

  const [intPart, fracPart] = (Math.round(Math.abs(Number(n) || 0) * 100) / 100).toFixed(2).split('.');
  const ib = readGroup(intPart);
  const fb = readGroup(fracPart);
  return (ib ? `${ib}บาท` : fb ? '' : 'ศูนย์บาท') + (fb ? `${fb}สตางค์` : 'ถ้วน');
}

export function parseDate(input: Date | string | null | undefined): Date | null {
  if (!input) return null;
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
  const s = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function toIsoDate(input: Date | string): string {
  const d = parseDate(input);
  if (!d) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatDateThai(input: Date | string | null | undefined): string {
  const d = parseDate(input);
  if (!d) return '–';
  return `${d.getDate()} ${TH_MONTHS_SHORT[d.getMonth()]} ${String(d.getFullYear() + 543).slice(2)}`;
}

export function formatDateFullBE(input: Date | string | null | undefined): string {
  const d = parseDate(input);
  if (!d) return '–';
  return `${d.getDate()} ${TH_MONTHS_FULL[d.getMonth()]} ${d.getFullYear() + 543}`;
}

export function formatTimeHM(input: Date | string | null | undefined): string {
  const d = parseDate(input);
  if (!d) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatDateTimeThai(input: Date | string | null | undefined): string {
  const d = parseDate(input);
  if (!d) return '–';
  return `${formatDateThai(d)} ${formatTimeHM(d)} น.`;
}

export function daysUntil(target: Date | string | null | undefined, today?: Date): number | null {
  const d = parseDate(target);
  if (!d) return null;
  const t = today ? new Date(today) : new Date();
  t.setHours(0, 0, 0, 0);
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return Math.round((x.getTime() - t.getTime()) / DAY_MS);
}

/**
 * Generates a UUID v4 idempotency key for bill creation / payment attempts.
 */
export function generateIdempotencyKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fallback below
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * EMVCo CRC-16/CCITT-FALSE checksum for Thai PromptPay QR payload.
 */
function crc16Ccitt(str: string): string {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
    }
    crc &= 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Builds an EMVCo-compliant Thai PromptPay QR payload string.
 * Exact parity with v1 `ppPayload(id, amt)`.
 */
export function buildPromptPayPayload(rawId: string, amount?: number): string {
  const id = String(rawId || '').replace(/\D/g, '');
  if (!id) return '';
  const field = (tag: string, val: string) => `${tag}${String(val.length).padStart(2, '0')}${val}`;
  const acc =
    id.length >= 13
      ? id.length >= 15
        ? field('03', id)
        : field('02', id)
      : field('01', `0000000000000${id.replace(/^0/, '66')}`.slice(-13));
  const payload =
    field('00', '01') +
    field('01', amount && amount > 0 ? '12' : '11') +
    field('29', field('00', 'A000000677010111') + acc) +
    field('58', 'TH') +
    field('53', '764') +
    (amount && amount > 0 ? field('54', Number(amount).toFixed(2)) : '') +
    '6304';
  return payload + crc16Ccitt(payload);
}

export function formatShopInfo(branch?: Partial<Branch> | null): ShopInfo {
  const name = branch?.name?.trim() || 'สยามเซอร์วิส';
  return {
    title: /สยาม/.test(name) ? `ตรอ.${name}` : `ตรอ.สยามเซอร์วิส${name ? ` ${name}` : ''}`,
    address: branch?.address || '',
    phone: branch?.phone || '',
    promptpay: String(branch?.promptpay || '').replace(/\D/g, ''),
  };
}

export function isPaymentPending(p: Payment): boolean {
  return p.kind !== 'refund' && !p.verified && !p.rejected;
}

export function activePayments(bill: Pick<Bill, 'payments'>): Payment[] {
  return (bill.payments || []).filter((p) => !p.rejected);
}

export function billNetTotal(bill: Pick<Bill, 'total' | 'refund_total' | 'status'>): number {
  if (bill.status === 'void') return 0;
  return round2((Number(bill.total) || 0) - (Number(bill.refund_total) || 0));
}

export function billPaidTotal(bill: Pick<Bill, 'payments'>): number {
  return round2(
    activePayments(bill).reduce(
      (sum, p) => sum + (p.kind === 'refund' ? -Math.abs(Number(p.amount) || 0) : Number(p.amount) || 0),
      0,
    ),
  );
}

export function pendingTransferTotal(bill: Pick<Bill, 'payments'>): number {
  return round2(
    activePayments(bill)
      .filter(isPaymentPending)
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0),
  );
}

export function confirmedPaid(bill: Pick<Bill, 'payments'>): number {
  return round2(billPaidTotal(bill) - pendingTransferTotal(bill));
}

export function confirmedDebt(bill: Pick<Bill, 'total' | 'refund_total' | 'status' | 'payments'>): number {
  return Math.max(0, round2(billNetTotal(bill) - confirmedPaid(bill)));
}

export function billSplit(bill: Pick<Bill, 'total' | 'refund_total' | 'status' | 'ins_premium' | 'payments'>): {
  netTotal: number;
  paid: number;
  generalTotal: number;
  generalPaid: number;
  insurancePaid: number;
  debt: number;
  pendingTransfer: number;
  confirmedPaid: number;
  confirmedDebt: number;
} {
  const netTotal = billNetTotal(bill);
  const paid = billPaidTotal(bill);
  const ins = Number(bill.ins_premium) || 0;
  const generalTotal = round2(Math.max(0, netTotal - ins));
  const generalPaid = Math.min(Math.max(0, paid), generalTotal);
  const insurancePaid = Math.max(0, round2(paid - generalPaid));
  const debt = Math.max(0, round2(netTotal - paid));
  const pending = pendingTransferTotal(bill);
  const confPaid = round2(paid - pending);
  const confDebt = Math.max(0, round2(netTotal - confPaid));
  return {
    netTotal,
    paid,
    generalTotal,
    generalPaid,
    insurancePaid,
    debt,
    pendingTransfer: pending,
    confirmedPaid: confPaid,
    confirmedDebt: confDebt,
  };
}

export function receiptTitle(bill: Pick<Bill, 'payments'>): 'ใบเสร็จรับเงิน' | 'ใบแจ้งหนี้' {
  return billPaidTotal(bill) > 0.004 ? 'ใบเสร็จรับเงิน' : 'ใบแจ้งหนี้';
}

export function receiptNumber(bill: Pick<Bill, 'id' | 'bill_no' | 'bill_at'>): string {
  if (bill.bill_no) return bill.bill_no;
  const d = parseDate(bill.bill_at) ?? new Date();
  return `SS${d.getFullYear() + 543}-${String(bill.id).padStart(5, '0')}`;
}

/** สีประจำสาขา แยกให้เห็นชัดเพื่อกันเปิดบิลผิดสาขา */
export function branchTone(branchId?: number | null): {
  pill: string;
  dot: string;
  icon: string;
} {
  if (branchId === 1) {
    return {
      pill: 'border-sky-200 bg-sky-100 text-sky-800',
      dot: 'bg-sky-500',
      icon: 'text-sky-600',
    };
  }
  if (branchId === 2) {
    return {
      pill: 'border-violet-200 bg-violet-100 text-violet-800',
      dot: 'bg-violet-500',
      icon: 'text-violet-600',
    };
  }
  if (branchId === 3) {
    return {
      pill: 'border-emerald-200 bg-emerald-100 text-emerald-800',
      dot: 'bg-emerald-500',
      icon: 'text-emerald-600',
    };
  }
  if (branchId && branchId > 3) {
    return {
      pill: 'border-amber-200 bg-amber-100 text-amber-800',
      dot: 'bg-amber-500',
      icon: 'text-amber-600',
    };
  }
  return {
    pill: 'border-slate-200 bg-slate-100 text-slate-700',
    dot: 'bg-slate-400',
    icon: 'text-slate-500',
  };
}
