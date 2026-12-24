import type { BillItem, CarTypeCode, PrbRates } from './types.ts';
import { DAY_MS, ceilBaht, parseDate, round2 } from './format.ts';

/**
 * Default Compulsory Insurance (พ.ร.บ.) rates including tax & stamp duty.
 * Exact parity with v1-legacy `PRB_DEF`.
 */
export const DEFAULT_PRB_RATES: Readonly<PrbRates> = {
  car: 645.21,
  pickup: 967.28,
  van: 1182.35,
  m75: 161.57,
  m125: 323.14,
  m150: 430.14,
  mbig: 645.21,
};

export interface TaxSettings {
  fee_tax: number;
  fee_prb_moto: number;
  fee_prb_car: number;
  fee_tr_car: number;
  fee_tr_moto: number;
  insp_car: number;
  insp_heavy: number;
  insp_moto: number;
  insp_age_car: number;
  insp_age_moto: number;
}

/**
 * Default shop fee and inspection threshold settings.
 * Exact parity with v1-legacy `SET_DEF`.
 */
export const DEFAULT_TAX_SETTINGS: Readonly<TaxSettings> = {
  fee_tax: 50,
  fee_prb_moto: 7,
  fee_prb_car: 0,
  fee_tr_car: 300,
  fee_tr_moto: 200,
  insp_car: 200,
  insp_heavy: 300,
  insp_moto: 60,
  insp_age_car: 7,
  insp_age_moto: 5,
};

const PICKUP_WEIGHT_TABLE: ReadonlyArray<readonly [number, number]> = [
  [500, 300],
  [750, 450],
  [1000, 600],
  [1250, 750],
  [1500, 900],
  [1750, 1050],
  [2000, 1350],
  [2500, 1650],
  [3000, 1950],
  [3500, 2250],
  [4000, 2550],
  [4500, 2850],
  [5000, 3150],
  [6000, 3450],
  [7000, 3750],
];

const VAN_WEIGHT_TABLE: ReadonlyArray<readonly [number, number]> = [
  [500, 150],
  [750, 300],
  [1000, 450],
  [1250, 800],
  [1500, 1000],
  [1750, 1300],
  [2000, 1600],
  [2500, 1900],
  [3000, 2200],
  [3500, 2400],
  [4000, 2600],
  [4500, 2800],
  [5000, 3000],
  [6000, 3200],
  [7000, 3400],
];

/**
 * Thai sedan / passenger car <= 7 seats (รย.1) progressive CC tax formula:
 * - First 600 cc: 0.50 THB/cc
 * - 601–1,800 cc: 1.50 THB/cc
 * - Over 1,800 cc: 4.00 THB/cc
 * Exact parity with v1-legacy `carTax(cc)`.
 */
export function carTax(cc: number): number {
  const c = Number(cc) || 0;
  if (c <= 0) return 0;
  let tax = Math.min(c, 600) * 0.5;
  if (c > 600) tax += (Math.min(c, 1800) - 600) * 1.5;
  if (c > 1800) tax += (c - 1800) * 4;
  return tax;
}

/**
 * Thai pickup truck (รย.3) weight-based tax table.
 * Exact parity with v1-legacy `pickupTax(kg)`.
 */
export function pickupTax(kg: number): number {
  const w = Number(kg) || 0;
  if (w <= 0) return 0;
  for (const [limit, fee] of PICKUP_WEIGHT_TABLE) {
    if (w <= limit) return fee;
  }
  return 4050;
}

/**
 * Thai passenger van > 7 seats (รย.2) and EV weight-based tax table.
 * Exact parity with v1-legacy `vanTax(kg)`.
 */
export function vanTax(kg: number): number {
  const w = Number(kg) || 0;
  if (w <= 0) return 0;
  for (const [limit, fee] of VAN_WEIGHT_TABLE) {
    if (w <= limit) return fee;
  }
  return 3600;
}

/**
 * Motorcycle compulsory insurance (พ.ร.บ.) rate by CC tier.
 * Exact parity with v1-legacy `motoPrb(cc)`.
 */
export function motoPrb(cc: number, rates: Partial<PrbRates> = DEFAULT_PRB_RATES): number {
  const r = { ...DEFAULT_PRB_RATES, ...rates };
  const c = Number(cc) || 0;
  if (c <= 75) return r.m75;
  if (c <= 125) return r.m125;
  if (c <= 150) return r.m150;
  return r.mbig;
}

/**
 * Sedan (รย.1) age-based tax discount percentage:
 * Year 1-5: 0%, Year 6: 10%, Year 7: 20%, Year 8: 30%, Year 9: 40%, Year 10+: 50%.
 */
export function sedanAgeDiscountPct(ageIn: number): number {
  if (ageIn < 6) return 0;
  if (ageIn >= 10) return 50;
  return (ageIn - 5) * 10;
}

/**
 * Computes both `trueAge` (full completed years, used for 7yr/5yr inspection threshold)
 * and `ageIn` (tax year number, used for รย.1 age discount).
 * Exact parity with v1-legacy `autoCalc()`.
 */
export function calcVehicleAges(
  regDate: Date | string | null | undefined,
  today?: Date,
): { trueAge: number; ageIn: number; hasRegDate: boolean } {
  const reg = parseDate(regDate);
  if (!reg) return { trueAge: 0, ageIn: 1, hasRegDate: false };
  const now = today ? new Date(today) : new Date();
  now.setHours(0, 0, 0, 0);

  let trueAge = now.getFullYear() - reg.getFullYear();
  if (now.getMonth() < reg.getMonth() || (now.getMonth() === reg.getMonth() && now.getDate() < reg.getDate())) {
    trueAge--;
  }
  trueAge = Math.max(0, trueAge);
  const ageIn = Math.max(1, now.getFullYear() - reg.getFullYear() + 1);
  return { trueAge, ageIn, hasRegDate: true };
}

/**
 * Late tax penalty: 1% per month of annual tax, partial month counts as 1 full month (30-day blocks).
 * If `taxExpDate` is omitted, falls back to the registration anniversary in the current year.
 * Exact parity with v1-legacy `calcLate()`.
 */
export function calcLatePenalty(
  taxAmount: number,
  taxExpDate?: Date | string | null,
  regDate?: Date | string | null,
  today?: Date,
): { months: number; penalty: number; penaltyRounded: number } {
  const tax = Number(taxAmount) || 0;
  if (tax <= 0) return { months: 0, penalty: 0, penaltyRounded: 0 };

  const now = today ? new Date(today) : new Date();
  now.setHours(0, 0, 0, 0);

  const reg = parseDate(regDate);
  const exp =
    parseDate(taxExpDate) ??
    (reg ? new Date(now.getFullYear(), reg.getMonth(), reg.getDate()) : null);

  if (!exp) return { months: 0, penalty: 0, penaltyRounded: 0 };
  exp.setHours(0, 0, 0, 0);

  if (now <= exp) return { months: 0, penalty: 0, penaltyRounded: 0 };

  const diffDays = Math.round((now.getTime() - exp.getTime()) / DAY_MS);
  const months = Math.ceil(diffDays / 30);
  const penalty = tax * 0.01 * months;
  return {
    months,
    penalty,
    penaltyRounded: ceilBaht(penalty),
  };
}

export interface TaxCalculationInput {
  carType: CarTypeCode | '';
  cc?: number;
  weightKg?: number;
  body?: string;
  regDate?: Date | string | null;
  taxExpDate?: Date | string | null;
  today?: Date;
  inspOnly?: boolean;
  wantInsp?: boolean | null;
  wantTax?: boolean;
  wantPrb?: boolean;
  prbRates?: Partial<PrbRates>;
  settings?: Partial<TaxSettings>;
}

export interface TaxCalculationResult {
  supported: boolean;
  tax: number;
  taxRounded: number;
  discountPct: number;
  ageIn: number;
  trueAge: number;
  requiresInspection: boolean;
  insp: number;
  inspRounded: number;
  prb: number;
  prbRounded: number;
  prbFee: number;
  taxServiceFee: number;
  lateMonths: number;
  latePenalty: number;
  latePenaltyRounded: number;
  note: string;
}

/**
 * Full Thai vehicle tax, inspection fee, PRB, and late penalty calculator.
 * Exact parity with v1-legacy `autoCalc()` + `calcLate()`.
 */
export function calculateTaxBreakdown(input: TaxCalculationInput): TaxCalculationResult {
  const settings: TaxSettings = { ...DEFAULT_TAX_SETTINGS, ...input.settings };
  const rates: PrbRates = { ...DEFAULT_PRB_RATES, ...input.prbRates };
  const cc = Number(input.cc) || 0;
  const kg = Number(input.weightKg) || 0;
  const ty = input.carType;
  const isMoto = /moto/.test(ty);
  const { trueAge, ageIn, hasRegDate } = calcVehicleAges(input.regDate, input.today);

  const carOverAge = hasRegDate && trueAge > settings.insp_age_car;
  const motoOverAge = hasRegDate && trueAge > settings.insp_age_moto;
  const car7Fee = carOverAge ? (kg > 2000 ? settings.insp_heavy : settings.insp_car) : 0;
  const moto5Fee = motoOverAge ? settings.insp_moto : 0;
  const baseInspFee = isMoto ? settings.insp_moto : kg > 2000 ? settings.insp_heavy : settings.insp_car;

  if (input.inspOnly) {
    const autoInsp = isMoto ? moto5Fee : car7Fee;
    const insp = ty ? autoInsp || baseInspFee : 0;
    return {
      supported: Boolean(ty),
      tax: 0,
      taxRounded: 0,
      discountPct: 0,
      ageIn,
      trueAge,
      requiresInspection: Boolean(autoInsp),
      insp,
      inspRounded: ceilBaht(insp),
      prb: 0,
      prbRounded: 0,
      prbFee: 0,
      taxServiceFee: 0,
      lateMonths: 0,
      latePenalty: 0,
      latePenaltyRounded: 0,
      note: ty
        ? 'ตรวจสภาพอย่างเดียว: ไม่คิดภาษี พ.ร.บ. และค่าฝากต่อภาษี (แก้ค่าตรวจสภาพเองได้)'
        : 'ตรวจสภาพอย่างเดียว: เลือกประเภทรถ แล้วระบบจะใส่ค่าตรวจสภาพมาตรฐานให้',
    };
  }

  let rawTax = 0;
  let mandatoryInsp = 0;
  let rawPrb = 0;
  let discountPct = 0;
  let note = '';

  if (ty === 'sedan') {
    rawTax = carTax(cc);
    discountPct = hasRegDate ? sedanAgeDiscountPct(ageIn) : 0;
    rawTax *= 1 - discountPct / 100;
    mandatoryInsp = car7Fee;
    rawPrb = rates.car;
    note = `รถปีที่ ${ageIn}${discountPct ? ` ลด ${discountPct}%` : ''}`;
  } else if (ty === 'van') {
    rawTax = kg > 0 ? vanTax(kg) : 0;
    mandatoryInsp = car7Fee;
    rawPrb = rates.van;
    note = 'รย.2 คิดตามน้ำหนัก';
  } else if (ty === 'pickup') {
    rawTax = kg > 0 ? pickupTax(kg) : 0;
    mandatoryInsp = car7Fee;
    rawPrb = rates.pickup;
    note = 'รย.3 คิดตามน้ำหนัก';
  } else if (ty === 'moto') {
    rawTax = input.body === 'จักรยานยนต์ + พวงข้าง' ? 150 : 100;
    mandatoryInsp = moto5Fee;
    rawPrb = motoPrb(cc, rates);
    note = 'รย.12 เหมาคัน';
  } else if (ty === 'ev') {
    rawTax = kg > 0 ? vanTax(kg) : 0;
    mandatoryInsp = car7Fee;
    rawPrb = rates.car;
    note = 'EV ไม่เกิน 7 ที่นั่ง คิดตามน้ำหนัก';
  } else if (ty === 'ev_van') {
    rawTax = kg > 0 ? Math.round(vanTax(kg) / 2) : 0;
    mandatoryInsp = car7Fee;
    rawPrb = rates.van;
    note = 'EV เกิน 7 ที่นั่ง ครึ่งหนึ่งของอัตรา';
  } else if (ty === 'ev_moto') {
    rawTax = 50;
    mandatoryInsp = moto5Fee;
    rawPrb = motoPrb(cc, rates);
    note = 'EV จักรยานยนต์ เหมาคัน';
  } else {
    return {
      supported: false,
      tax: 0,
      taxRounded: 0,
      discountPct: 0,
      ageIn,
      trueAge,
      requiresInspection: false,
      insp: 0,
      inspRounded: 0,
      prb: 0,
      prbRounded: 0,
      prbFee: 0,
      taxServiceFee: 0,
      lateMonths: 0,
      latePenalty: 0,
      latePenaltyRounded: 0,
      note: ty
        ? 'ประเภทรถนี้ระบบคิดให้ไม่ได้ กรุณากรอกยอดเอง'
        : 'เลือกประเภทรถ วันจดทะเบียน และขนาดรถ แล้วระบบจะคิดภาษีให้',
    };
  }

  const wantTax = input.wantTax ?? true;
  const wantPrb = input.wantPrb ?? true;
  const inspAuto = !hasRegDate || mandatoryInsp > 0;
  const inspEnabled = input.wantInsp == null ? inspAuto : input.wantInsp;

  const insp = inspEnabled ? mandatoryInsp || baseInspFee : 0;
  const tax = wantTax ? rawTax : 0;
  const taxRounded = ceilBaht(tax);
  const taxServiceFee = wantTax ? settings.fee_tax : 0;
  const prb = wantPrb ? rawPrb : 0;
  const prbFee = wantPrb ? (isMoto ? settings.fee_prb_moto : settings.fee_prb_car) : 0;

  const late = wantTax
    ? calcLatePenalty(taxRounded, input.taxExpDate, input.regDate, input.today)
    : { months: 0, penalty: 0, penaltyRounded: 0 };

  if (!wantTax) {
    note = 'ไม่ได้ต่อภาษี';
  } else if (late.months > 0) {
    note = `${note} · ค้าง ${late.months} เดือน`;
  }

  return {
    supported: true,
    tax,
    taxRounded,
    discountPct,
    ageIn,
    trueAge,
    requiresInspection: mandatoryInsp > 0,
    insp,
    inspRounded: ceilBaht(insp),
    prb,
    prbRounded: ceilBaht(prb),
    prbFee: ceilBaht(prbFee),
    taxServiceFee: ceilBaht(taxServiceFee),
    lateMonths: late.months,
    latePenalty: late.penalty,
    latePenaltyRounded: late.penaltyRounded,
    note,
  };
}

export interface BillSummaryInput {
  tax?: number;
  insp?: number;
  late?: number;
  taxFee?: number;
  extra1Label?: string;
  extra1?: number;
  extra2Label?: string;
  extra2?: number;
  prb?: number;
  prbFee?: number;
  transferFee?: number;
  moveFee?: number;
  colorChangeFee?: number;
  transferInspFee?: number;
  paperworkFee?: number;
  stampDutyFee?: number;
  serviceFee?: number;
  extra3Label?: string;
  extra3?: number;
  extra4Label?: string;
  extra4?: number;
  insFull?: number;
  insDeposit?: number | null;
  transportPermitFee?: number;
  discount?: number;
}

export interface BillSummaryResult {
  /** Positive line items (including ประกันภาคสมัครใจ if present, excluding ส่วนลด). */
  items: BillItem[];
  /** Display lines including ส่วนลด (negative) when discount > 0. */
  displayLines: BillItem[];
  insFull: number;
  insDeposit: number;
  discount: number;
  /** Bill total = sum(items) - discount (matches backend create_bill invariant). */
  total: number;
  /** Amount to collect today = total - insFull + insDeposit. */
  collectToday: number;
}

/**
 * Exact parity with v1-legacy `recalcSum()` / `recalc()`.
 * Rounds every positive line item up to whole baht (`ceilBaht`), includes voluntary insurance
 * in `items`, and computes both `total` and `collectToday`.
 */
export function recalcBillSummary(input: BillSummaryInput): BillSummaryResult {
  const items: BillItem[] = [];
  const add = (label: string, val?: number) => {
    const n = Number(val) || 0;
    if (n > 0) items.push([label, ceilBaht(n)]);
  };

  add('ค่าภาษีรถ', input.tax);
  add('ค่าตรวจสภาพ', input.insp);
  add('ค่าปรับล่าช้า', input.late);
  add('ค่าฝากต่อภาษี', input.taxFee);
  add(input.extra1Label?.trim() || 'ค่าอื่นๆ 1', input.extra1);
  add(input.extra2Label?.trim() || 'ค่าอื่นๆ 2', input.extra2);
  add('พ.ร.บ.', input.prb);
  add('ค่าต่อ พ.ร.บ.', input.prbFee);

  add('ค่าโอน', input.transferFee);
  add('ค่าย้าย', input.moveFee);
  add('ค่าเปลี่ยนสี', input.colorChangeFee);
  add('ค่าตรวจสภาพโอน', input.transferInspFee);
  add('ค่าเรื่อง', input.paperworkFee);
  add('ค่าอากรแสตมป์', input.stampDutyFee);
  add('ค่าบริการ', input.serviceFee);
  add(input.extra3Label?.trim() || 'ค่าอื่นๆ 3', input.extra3);
  add(input.extra4Label?.trim() || 'ค่าอื่นๆ 4', input.extra4);

  const insFull = ceilBaht(Number(input.insFull) || 0);
  const insDeposit = input.insDeposit == null ? insFull : ceilBaht(Number(input.insDeposit) || 0);
  const insBillAmount = insFull || insDeposit;
  if (insBillAmount > 0) {
    items.push(['ประกันภาคสมัครใจ', insBillAmount]);
  }

  add('ค่าประกอบการขนส่ง', input.transportPermitFee);

  const discount = Number(input.discount) || 0;
  const displayLines: BillItem[] = discount > 0 ? [...items, ['ส่วนลด', -discount]] : [...items];

  const itemsSum = round2(items.reduce((sum, [, amount]) => sum + amount, 0));
  const total = round2(itemsSum - discount);
  const collectToday = round2(total - insBillAmount + insDeposit);

  return {
    items,
    displayLines,
    insFull: insBillAmount,
    insDeposit,
    discount,
    total,
    collectToday,
  };
}
