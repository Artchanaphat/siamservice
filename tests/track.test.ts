import assert from 'node:assert/strict';
import { test } from 'node:test';
import { remainingSteps, trackGroup, trackNext, type TrackFacts } from '../src/lib/track.ts';

const f = (over: Partial<TrackFacts> = {}): TrackFacts => ({
  needInsp: true, insp: '', debt: 0, pending: 0, failDue: 0, needDlt: false, dlt: 'received', delivered: false, canRetest: true, ...over,
});

test('รถที่ยังไม่ตรวจ ให้ลงผลตรวจก่อน ไม่ใช่ส่งมอบ', () => {
  assert.equal(trackNext(f({ debt: 1200, needDlt: true })), 'insp');
});

test('ตรวจผ่านแล้วไล่ตามลำดับ รับเงิน ตรวจเงินโอน ขนส่ง ส่งมอบ เสร็จ', () => {
  const p = { insp: 'pass' as const, needDlt: true };
  assert.equal(trackNext(f({ ...p, debt: 1200 })), 'pay');
  assert.equal(trackNext(f({ ...p, debt: 1200, pending: 1200 })), 'verify');
  assert.equal(trackNext(f({ ...p, debt: 1200, pending: 500 })), 'pay');
  assert.equal(trackNext(f(p)), 'dlt');
  assert.equal(trackNext(f({ ...p, dlt: 'plate' })), 'dlt');
  assert.equal(trackNext(f({ ...p, dlt: 'done' })), 'deliver');
  assert.equal(trackNext(f({ ...p, dlt: 'done', delivered: true })), 'done');
});

test('ตรวจไม่ผ่าน เก็บได้แค่ค่าตรวจ แล้วรอตรวจซ้ำ ไม่ให้ยื่นขนส่ง', () => {
  const p = { insp: 'fail' as const, needDlt: true, debt: 1500 };
  assert.equal(trackNext(f({ ...p, failDue: 200 })), 'pay');
  assert.equal(trackNext(f(p)), 'retest');
  assert.equal(trackNext(f({ ...p, pending: 200 })), 'verify');
  assert.equal(trackNext(f({ ...p, canRetest: false })), 'wait_retest');
});

test('ตรวจไม่ผ่านแต่ได้ป้ายจากขนส่งมาแล้ว ยังเดินงานต่อได้', () => {
  assert.equal(trackNext(f({ insp: 'fail', needDlt: true, dlt: 'plate' })), 'dlt');
  assert.equal(trackNext(f({ insp: 'fail', needDlt: true, dlt: 'done', debt: 400 })), 'pay');
});

test('งานที่ไม่ต้องตรวจข้ามไปรับเงินเลย', () => {
  assert.equal(trackNext(f({ needInsp: false, debt: 100 })), 'pay');
  assert.equal(trackNext(f({ needInsp: false })), 'deliver');
});

test('ส่งมอบไปแล้วแต่ไม่เคยลงผลตรวจ ไม่ค้างในรายการ แต่ถ้ายังค้างเงินต้องยังอยู่', () => {
  assert.equal(trackNext(f({ delivered: true })), 'done');
  assert.equal(trackNext(f({ delivered: true, debt: 300 })), 'pay');
});

test('ทุกงานอยู่ในกลุ่มเดียว ตามสิ่งที่ต้องทำต่อ', () => {
  assert.deepEqual(
    (['insp', 'retest', 'wait_retest', 'pay', 'verify', 'dlt', 'deliver', 'done'] as const).map(trackGroup),
    ['insp', 'insp', 'insp', 'pay', 'pay', 'dlt', 'deliver', 'done'],
  );
});

test('บอกขั้นที่เหลือหลังจากขั้นนี้', () => {
  assert.deepEqual(remainingSteps(f({ debt: 900, needDlt: true })), ['รับเงิน', 'งานขนส่ง', 'ส่งมอบ']);
  assert.deepEqual(remainingSteps(f({ insp: 'pass', debt: 900 })), ['ส่งมอบ']);
  assert.deepEqual(remainingSteps(f({ insp: 'pass' })), []);
});
