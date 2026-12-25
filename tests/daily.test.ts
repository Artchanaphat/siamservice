import test from 'node:test';
import assert from 'node:assert/strict';
import { closeChanged, lastFloats, needsCount, splitQueue, queueOn, visiblePage, keepTyped } from '../src/lib/daily.ts';

test('เงินทอนตั้งต้นใช้ค่าจากวันปิดยอดล่าสุดของพนักงานคนนั้น', () => {
  const m = lastFloats([
    { staff_name: 'ก', close_date: '2026-12-21', float_cash: 500 },
    { staff_name: 'ก', close_date: '2026-12-23', float_cash: 1000 },
    { staff_name: 'ข', close_date: '2026-12-22', float_cash: 0 },
  ]);
  assert.deepEqual(m.get('ก'), { amount: 1000, date: '2026-12-23' });
  assert.deepEqual(m.get('ข'), { amount: 0, date: '2026-12-22' });
  assert.equal(m.get('ค'), undefined);
});

test('ลิ้นชักที่ควรมีเงินสด ต้องนับเงินก่อนปิดยอด', () => {
  assert.equal(needsCount(1200, ''), true);
  assert.equal(needsCount(1200, '  '), true);
  assert.equal(needsCount(1200, '0'), false);
  assert.equal(needsCount(1200, '1200'), false);
  assert.equal(needsCount(0, ''), false);
  assert.equal(needsCount(-50, ''), true);
});

test('คิว: คันที่กำลังตรวจมาก่อน ตามด้วยคันที่รอนานสุด ส่วนที่เสร็จแล้วแยกไว้ล่าสุดก่อน', () => {
  const q = (id: number, status: string, created_at: string, finished_at: string | null = null) =>
    ({ id, status, created_at, finished_at });
  const { active, done } = splitQueue([
    q(4, 'wait', '2026-12-24T04:00:00Z'),
    q(3, 'check', '2026-12-24T03:00:00Z'),
    q(2, 'wait', '2026-12-24T02:00:00Z'),
    q(1, 'pass', '2026-12-24T01:00:00Z', '2026-12-24T05:00:00Z'),
    q(5, 'fail', '2026-12-24T01:30:00Z', '2026-12-24T06:00:00Z'),
  ]);
  assert.deepEqual(active.map((x) => x.id), [3, 2, 4]);
  assert.deepEqual(done.map((x) => x.id), [5, 1]);
});

test('switching a branch queue off hides it for that branch only', () => {
  assert.equal(queueOn([2], 2, [1, 2]), false);
  assert.equal(queueOn([2], 1, [1, 2]), true);
  assert.equal(queueOn(undefined, 1, [1, 2]), true);
});

test('all-branch view keeps the queue until every branch is off', () => {
  assert.equal(queueOn([2], null, [1, 2]), true);
  assert.equal(queueOn([1, 2], null, [1, 2]), false);
  assert.equal(queueOn([], null, []), true);
});

test('any route to a queue that is off lands on job tracking', () => {
  assert.equal(visiblePage('queue', false), 'track');
  assert.equal(visiblePage('queue', true), 'queue');
  assert.equal(visiblePage('dlt', false), 'dlt');
});

const draft = (staffName: string, over: object = {}) => ({
  staffName, cash: 0, floatCash: '500', countedCash: '', note: '', closedRow: null as { updated_at?: string } | null, typedFor: undefined as string | undefined, ...over,
});

test('โหลดใหม่ไม่ล้างยอดที่กำลังพิมพ์ แต่ยอดรับอัปเดตตามจริง', () => {
  const prev = [draft('ก', { countedCash: '123', note: 'ทอนผิด', typedFor: '1|d' }), draft('ข')];
  const out = keepTyped(prev, [draft('ก', { cash: 900 }), draft('ข', { cash: 50 })], '1|d');
  assert.deepEqual([out[0].countedCash, out[0].note, out[0].cash, out[0].typedFor], ['123', 'ทอนผิด', 900, '1|d']);
  assert.deepEqual([out[1].countedCash, out[1].cash], ['', 50]);
});

test('เปลี่ยนวันหรือสาขาแล้วไม่เอายอดที่พิมพ์ไว้ตามไปด้วย', () => {
  const out = keepTyped([draft('ก', { countedCash: '123', typedFor: '1|d' })], [draft('ก')], '1|e');
  assert.equal(out[0].countedCash, '');
});

test('มีคนอื่นบันทึกปิดยอดนี้ไปแล้ว ให้แสดงยอดที่บันทึก', () => {
  const out = keepTyped(
    [draft('ก', { countedCash: '123', typedFor: '1|d' })],
    [draft('ก', { countedCash: '900', closedRow: { updated_at: 't2' } })],
    '1|d',
  );
  assert.equal(out[0].countedCash, '900');
});

test('ลิ้นชักที่เพิ่มเองและพิมพ์ยอดแล้วไม่หายไป', () => {
  const out = keepTyped([draft('ค', { countedCash: '10', typedFor: '1|d' }), draft('ง')], [draft('ก')], '1|d');
  assert.deepEqual(out.map((d) => d.staffName), ['ก', 'ค']);
});

test('เงินสดเข้าหรือออกหลังปิดยอด ต้องบอกให้นับใหม่ ไม่ใช่บอกว่าเงินขาด', () => {
  const closed = { cash: 1000, cash_out: 200 };
  assert.equal(closeChanged(closed, 1000, 200), false);
  assert.equal(closeChanged(closed, 1660, 200), true);
  assert.equal(closeChanged(closed, 1000, 350), true);
  assert.equal(closeChanged({ cash: 0.3, cash_out: 0 }, 0.1 + 0.2, 0), false);
});
