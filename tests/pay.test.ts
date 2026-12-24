import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPayments, failedInspectionDue, followDue, isInspectionFailed } from '../src/lib/pay.ts';
import type { Bill } from '../src/lib/types.ts';

const none = { cash: '', transfer: '', card: '' };
const bill = (o: Partial<Bill> = {}): Bill =>
  ({
    id: 1,
    total: 2000,
    refund_total: 0,
    status: 'open',
    items: [['ค่าภาษีรถ', 1150], ['ค่าตรวจสภาพ', 200], ['พ.ร.บ.', 650]],
    payments: [],
    ...o,
  }) as Bill;

test('a single method holding the full old due follows the new due', () => {
  const r = followDue({ ...none, cash: '200.00' }, new Set(['cash']), 200, 2000);
  assert.equal(r.cash, '2000.00');
});

test('partial, split and unchanged amounts are left as typed', () => {
  const partial = { ...none, cash: '100' };
  assert.equal(followDue(partial, new Set(['cash']), 200, 2000), partial);
  const split = { ...none, cash: '100', transfer: '100' };
  assert.equal(followDue(split, new Set(['cash', 'transfer']), 200, 2000), split);
  const same = { ...none, cash: '200.00' };
  assert.equal(followDue(same, new Set(['cash']), 200, 200), same);
});

test('a chosen method without an amount is an error, never a silent unpaid bill', () => {
  assert.match(buildPayments(none, new Set(['cash']), 2000).error ?? '', /กรุณากรอกจำนวนเงิน/);
});

test('cash above the due becomes change and is not recorded as income', () => {
  const r = buildPayments({ ...none, cash: '1000' }, new Set(['cash']), 500);
  assert.deepEqual(r.payments, [{ amount: 500, method: 'เงินสด' }]);
  assert.equal(r.change, 500);
});

test('transfer waits for checking, card and transfer may not exceed the due', () => {
  const ok = buildPayments({ cash: '300', transfer: '1,500', card: '200' }, new Set(['cash', 'transfer', 'card']), 2000);
  assert.deepEqual(ok.payments, [
    { amount: 1500, method: 'โอน', wait: true },
    { amount: 200, method: 'บัตรเครดิต' },
    { amount: 300, method: 'เงินสด' },
  ]);
  assert.match(buildPayments({ ...none, transfer: '2001' }, new Set(['transfer']), 2000).error ?? '', /เกินยอด/);
});

test('failed inspection: the newest queue result wins over the bill result', () => {
  assert.equal(isInspectionFailed(bill({ insp_result: 'fail' })), true);
  assert.equal(isInspectionFailed(bill({ insp_result: 'pass' })), false);
  const q = (id: number, status: string) => ({ id, status }) as never;
  assert.equal(isInspectionFailed(bill({ insp_result: 'fail', insp_queue: [q(1, 'fail'), q(2, 'pass')] })), false);
  assert.equal(isInspectionFailed(bill({ insp_result: 'pass', insp_queue: q(3, 'fail') })), true);
  assert.equal(isInspectionFailed(bill({ insp_result: 'fail', status: 'void' })), false);
});

test('failed inspection: only the inspection fee is due, the rest is held', () => {
  assert.deepEqual(failedInspectionDue(bill()), { now: 200, held: 1800 });
  const paid = [{ id: 1, amount: 200, method: 'เงินสด', kind: 'pay', verified: 1, rejected: 0 }] as never;
  assert.deepEqual(failedInspectionDue(bill({ payments: paid })), { now: 0, held: 1800 });
});
