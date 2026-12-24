import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ackState, checkDay, drawerRows } from '../src/lib/owner-check.ts';

const row = (staff: string, over: object = {}) => ({
  staff, cash: 1000, float: 500, out: 200, counted: 1300, diff: 0, note: '', at: '2026-12-24T11:00:00.000Z', ...over,
});
const live = (staff: string, over: object = {}) => ({ staff, cash: 1000, other: 0, out: 200, ...over });

test('ยอดที่ควรมี = เงินสดรับ + เงินทอน - เงินออก และบอกขาด เกิน ตรง', () => {
  const rows = drawerRows(
    [row('ก'), row('ข', { counted: 1240, diff: -60 }), row('ค', { counted: 1320, diff: 20 })],
    [live('ก'), live('ข'), live('ค')],
  );
  const by = Object.fromEntries(rows.map((r) => [r.staff, r]));
  assert.equal(by['ก'].expected, 1300);
  assert.deepEqual([by['ก'].status, by['ก'].diff], ['ok', 0]);
  assert.deepEqual([by['ข'].status, by['ข'].diff], ['short', -60]);
  assert.deepEqual([by['ค'].status, by['ค'].diff], ['over', 20]);
});

test('เศษทศนิยมจากการบวกไม่นับเป็นเงินขาด', () => {
  const [r] = drawerRows([row('ก', { cash: 0.1 + 0.2, float: 0, out: 0, counted: 0.3 })], [live('ก', { cash: 0.3, out: 0 })]);
  assert.equal(r.status, 'ok');
});

test('คนที่มีเงินเข้าแต่ยังไม่ปิดยอดต้องขึ้นชื่อ', () => {
  const [r] = drawerRows([], [live('ก')]);
  assert.deepEqual([r.staff, r.status, r.counted, r.diff], ['ก', 'open', null, null]);
});

test('ปิดยอดแล้วแต่ไม่ได้นับเงินสด ต้องไม่ขึ้นว่าตรง', () => {
  const [r] = drawerRows([row('ก', { counted: null, diff: null })], [live('ก')]);
  assert.equal(r.status, 'uncounted');
  const [zero] = drawerRows(
    [row('ข', { cash: 0, float: 0, out: 0, counted: null, diff: null })], [live('ข', { cash: 0, out: 0, other: 900 })],
  );
  assert.equal(zero.status, 'ok');
});

test('เงินเข้าหรือออกหลังปิดยอด ต้องให้ปิดใหม่', () => {
  assert.equal(drawerRows([row('ก')], [live('ก', { cash: 1500 })])[0].status, 'changed');
  assert.equal(drawerRows([row('ก')], [live('ก', { out: 0 })])[0].status, 'changed');
  assert.equal(drawerRows([row('ก')], [])[0].status, 'changed');
});

test('เซิร์ฟเวอร์รุ่นเดิมไม่ส่งยอดปัจจุบัน ต้องไม่เตือนว่ายอดเปลี่ยน', () => {
  assert.equal(drawerRows([row('ก')], undefined)[0].status, 'ok');
});

test('เรียงคนที่ต้องดูก่อนไว้บนสุด', () => {
  const rows = drawerRows([row('ก'), row('ข', { counted: 1240 })], [live('ก'), live('ข'), live('ค')]);
  assert.deepEqual(rows.map((r) => r.status), ['open', 'short', 'ok']);
});

test('ขาดกับเกินไม่หักล้างกัน', () => {
  const rows = drawerRows([row('ก', { counted: 1240 }), row('ข', { counted: 1360 })], [live('ก'), live('ข')]);
  const d = checkDay(rows, 0);
  assert.deepEqual([d.short, d.over, d.blockers.length], [60, 60, 0]);
});

test('รับรองได้เมื่อปิดครบและไม่มีเงินโอนค้าง แม้มีเงินขาด', () => {
  assert.equal(checkDay(drawerRows([row('ก', { counted: 1240 })], [live('ก')]), 0).canAck, true);
  assert.equal(checkDay(drawerRows([row('ก')], [live('ก')]), 2).canAck, false);
  assert.equal(checkDay(drawerRows([], [live('ก')]), 0).canAck, false);
  assert.equal(checkDay([], 0).canAck, false);
});

test('แก้ยอดปิดหลังรับรอง ต้องรับรองใหม่', () => {
  const rows = drawerRows([row('ก')], [live('ก')]);
  assert.equal(ackState(null, rows), 'none');
  assert.equal(ackState({ at: '2026-12-24T12:00:00.000Z' }, rows), 'done');
  assert.equal(ackState({ at: '2026-12-24T10:00:00.000Z' }, rows), 'stale');
  assert.equal(ackState({ at: '2026-12-24T12:00:00.000Z' }, drawerRows([row('ก')], [live('ก', { cash: 1 })])), 'stale');
  assert.equal(ackState({ at: '2026-12-24T12:00:00.000Z' }, drawerRows([row('ก')], [live('ก'), live('ข')])), 'stale');
});
