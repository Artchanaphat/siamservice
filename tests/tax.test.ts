import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PRB_RATES,
  calcLatePenalty,
  calculateTaxBreakdown,
  carTax,
  motoPrb,
  pickupTax,
  recalcBillSummary,
  sedanAgeDiscountPct,
  vanTax,
} from '../src/lib/tax.ts';
import { bahtText, buildPromptPayPayload, ceilBaht } from '../src/lib/format.ts';

test('carTax progressive CC brackets (รย.1)', () => {
  assert.equal(carTax(0), 0);
  assert.equal(carTax(600), 300); // 600 * 0.5
  assert.equal(carTax(1200), 1200); // 300 + 600 * 1.5
  assert.equal(carTax(1500), 1650); // 300 + 900 * 1.5
  assert.equal(carTax(1800), 2100); // 300 + 1200 * 1.5
  assert.equal(carTax(2000), 2900); // 2100 + 200 * 4
  assert.equal(carTax(2500), 4900); // 2100 + 700 * 4
});

test('sedan age discount percentages', () => {
  assert.equal(sedanAgeDiscountPct(1), 0);
  assert.equal(sedanAgeDiscountPct(5), 0);
  assert.equal(sedanAgeDiscountPct(6), 10);
  assert.equal(sedanAgeDiscountPct(7), 20);
  assert.equal(sedanAgeDiscountPct(8), 30);
  assert.equal(sedanAgeDiscountPct(9), 40);
  assert.equal(sedanAgeDiscountPct(10), 50);
  assert.equal(sedanAgeDiscountPct(15), 50);
});

test('pickupTax weight brackets (รย.3)', () => {
  assert.equal(pickupTax(0), 0);
  assert.equal(pickupTax(500), 300);
  assert.equal(pickupTax(1500), 900);
  assert.equal(pickupTax(1800), 1350); // <= 2000
  assert.equal(pickupTax(2000), 1350);
  assert.equal(pickupTax(2500), 1650);
  assert.equal(pickupTax(7000), 3750);
  assert.equal(pickupTax(7500), 4050);
});

test('vanTax weight brackets (รย.2 / EV)', () => {
  assert.equal(vanTax(0), 0);
  assert.equal(vanTax(500), 150);
  assert.equal(vanTax(1500), 1000);
  assert.equal(vanTax(2000), 1600);
  assert.equal(vanTax(7000), 3400);
  assert.equal(vanTax(8000), 3600);
});

test('motoPrb CC tiers', () => {
  assert.equal(motoPrb(50), DEFAULT_PRB_RATES.m75);
  assert.equal(motoPrb(75), DEFAULT_PRB_RATES.m75);
  assert.equal(motoPrb(110), DEFAULT_PRB_RATES.m125);
  assert.equal(motoPrb(125), DEFAULT_PRB_RATES.m125);
  assert.equal(motoPrb(150), DEFAULT_PRB_RATES.m150);
  assert.equal(motoPrb(155), DEFAULT_PRB_RATES.mbig);
});

test('sedan >7yr requires inspection fee (200 THB) and 40%/50% tax discount', () => {
  const today = new Date('2026-06-15T00:00:00');
  // Registered 2018-01-10 -> trueAge = 8 (>7 -> requires inspection), ageIn = 9 (40% discount)
  const res = calculateTaxBreakdown({
    carType: 'sedan',
    cc: 1500,
    regDate: '2018-01-10',
    taxExpDate: '2026-06-20',
    today,
  });

  assert.equal(res.supported, true);
  assert.equal(res.trueAge, 8);
  assert.equal(res.ageIn, 9);
  assert.equal(res.discountPct, 40);
  assert.equal(res.tax, 990); // 1650 * 0.6
  assert.equal(res.taxRounded, 990);
  assert.equal(res.requiresInspection, true);
  assert.equal(res.inspRounded, 200);
  assert.equal(res.prbRounded, 646); // ceil(645.21)
  assert.equal(res.taxServiceFee, 50);
  assert.equal(res.lateMonths, 0);
});

test('sedan <=7yr does not auto-require inspection when regDate is known', () => {
  const today = new Date('2026-06-15T00:00:00');
  // Registered 2022-05-01 -> trueAge = 4 (<=7), ageIn = 5 (0% discount)
  const res = calculateTaxBreakdown({
    carType: 'sedan',
    cc: 1200,
    regDate: '2022-05-01',
    taxExpDate: '2026-07-01',
    today,
  });

  assert.equal(res.trueAge, 4);
  assert.equal(res.discountPct, 0);
  assert.equal(res.taxRounded, 1200);
  assert.equal(res.requiresInspection, false);
  assert.equal(res.inspRounded, 0);
});

test('pickup >7yr and >2000kg uses heavy inspection fee (300 THB)', () => {
  const today = new Date('2026-06-15T00:00:00');
  const res = calculateTaxBreakdown({
    carType: 'pickup',
    weightKg: 2200,
    regDate: '2015-03-01',
    taxExpDate: '2026-07-01',
    today,
  });

  assert.equal(res.taxRounded, 1650);
  assert.equal(res.requiresInspection, true);
  assert.equal(res.inspRounded, 300);
  assert.equal(res.prbRounded, 968); // ceil(967.28)
});

test('motorcycle >5yr inspection fee (60 THB), sidecar tax (150 THB), and moto PRB service fee (7 THB)', () => {
  const today = new Date('2026-06-15T00:00:00');
  const standardMoto = calculateTaxBreakdown({
    carType: 'moto',
    cc: 125,
    regDate: '2020-01-01', // trueAge = 6 (>5)
    taxExpDate: '2026-07-01',
    today,
  });
  assert.equal(standardMoto.taxRounded, 100);
  assert.equal(standardMoto.requiresInspection, true);
  assert.equal(standardMoto.inspRounded, 60);
  assert.equal(standardMoto.prbRounded, 324); // ceil(323.14)
  assert.equal(standardMoto.prbFee, 7);

  const sidecar = calculateTaxBreakdown({
    carType: 'moto',
    cc: 125,
    body: 'จักรยานยนต์ + พวงข้าง',
    regDate: '2024-01-01', // trueAge = 2 (<=5)
    taxExpDate: '2026-07-01',
    today,
  });
  assert.equal(sidecar.taxRounded, 150);
  assert.equal(sidecar.requiresInspection, false);
  assert.equal(sidecar.inspRounded, 0);
});

test('EV & EV Van & EV Moto formulas', () => {
  const today = new Date('2026-06-15T00:00:00');
  const evCar = calculateTaxBreakdown({
    carType: 'ev',
    weightKg: 1750,
    regDate: '2024-01-01',
    taxExpDate: '2026-07-01',
    today,
  });
  assert.equal(evCar.taxRounded, 1300);
  assert.equal(evCar.prbRounded, 646);

  const evVan = calculateTaxBreakdown({
    carType: 'ev_van',
    weightKg: 2500,
    regDate: '2024-01-01',
    taxExpDate: '2026-07-01',
    today,
  });
  assert.equal(evVan.taxRounded, 950); // Math.round(1900 / 2)
  assert.equal(evVan.prbRounded, 1183); // ceil(1182.35)

  const evMoto = calculateTaxBreakdown({
    carType: 'ev_moto',
    cc: 100,
    regDate: '2024-01-01',
    taxExpDate: '2026-07-01',
    today,
  });
  assert.equal(evMoto.taxRounded, 50);
});

test('late penalty: 1% per month, partial month counts as full month', () => {
  const today = new Date('2026-06-15T00:00:00');

  // 1 day late -> 1 month -> 1% of 1000 = 10
  const oneDay = calcLatePenalty(1000, '2026-06-14', null, today);
  assert.equal(oneDay.months, 1);
  assert.equal(oneDay.penalty, 10);
  assert.equal(oneDay.penaltyRounded, 10);

  // 31 days late -> 2 months -> 2% of 1000 = 20
  const thirtyOneDays = calcLatePenalty(1000, '2026-05-15', null, today);
  assert.equal(thirtyOneDays.months, 2);
  assert.equal(thirtyOneDays.penalty, 20);

  // 45 days late on 895 THB -> 2 months -> 17.90 -> ceilBaht = 18
  const partialSatang = calcLatePenalty(895, '2026-05-01', null, today);
  assert.equal(partialSatang.months, 2);
  assert.equal(partialSatang.penaltyRounded, 18);

  // Not overdue
  const onTime = calcLatePenalty(1000, '2026-06-15', null, today);
  assert.equal(onTime.months, 0);
  assert.equal(onTime.penaltyRounded, 0);
});

test('inspection-only mode zeros tax, PRB, and service fees while keeping inspection fee', () => {
  const today = new Date('2026-06-15T00:00:00');
  const car = calculateTaxBreakdown({
    carType: 'sedan',
    cc: 1500,
    regDate: '2024-01-01', // even under 7yr, insp-only uses standard base insp fee (200)
    inspOnly: true,
    today,
  });
  assert.equal(car.taxRounded, 0);
  assert.equal(car.prbRounded, 0);
  assert.equal(car.taxServiceFee, 0);
  assert.equal(car.latePenaltyRounded, 0);
  assert.equal(car.inspRounded, 200);

  const moto = calculateTaxBreakdown({
    carType: 'moto',
    cc: 125,
    inspOnly: true,
    today,
  });
  assert.equal(moto.inspRounded, 60);
  assert.equal(moto.taxRounded, 0);
  assert.equal(moto.prbRounded, 0);
});

test('recalcBillSummary matches v1 recalcSum (ceilBaht, full insurance vs deposit, discount)', () => {
  const sum = recalcBillSummary({
    tax: 895.5,
    insp: 200,
    prb: 645.21,
    taxFee: 50,
    insFull: 12000,
    insDeposit: 4000,
    discount: 100,
  });

  // ceilBaht: tax=896, insp=200, taxFee=50, prb=646, ins=12000 -> sum=13792 - 100 = 13692
  assert.equal(sum.total, 13692);
  // collectToday = 13692 - 12000 + 4000 = 5692
  assert.equal(sum.collectToday, 5692);
  assert.equal(sum.items.length, 5);
  assert.equal(sum.displayLines.length, 6);
});

test('format helpers: ceilBaht, bahtText, and PromptPay EMVCo payload', () => {
  assert.equal(ceilBaht(645.21), 646);
  assert.equal(ceilBaht(200), 200);
  assert.equal(bahtText(2545.21), 'สองพันห้าร้อยสี่สิบห้าบาทยี่สิบเอ็ดสตางค์');
  assert.equal(bahtText(1000), 'หนึ่งพันบาทถ้วน');

  const pp = buildPromptPayPayload('081-234-5678', 250);
  assert.ok(pp.startsWith('000201010212'));
  assert.ok(pp.includes('A000000677010111'));
  assert.ok(pp.includes('5406250.00'));
  assert.equal(pp.length, pp.indexOf('6304') + 8);
});
