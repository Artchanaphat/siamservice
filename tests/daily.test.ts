import test from 'node:test';
import assert from 'node:assert/strict';
import { lastFloats, needsCount, splitQueue, queueOn, visiblePage } from '../src/lib/daily.ts';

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
