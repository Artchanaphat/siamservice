import test from 'node:test';
import assert from 'node:assert/strict';
import { hashFor, routeFromHash } from '../src/lib/route.ts';

test('รีเฟรชแล้วกลับมาหน้าเดิม รวมถึงแท็บในหน้าตั้งค่า', () => {
  for (const page of ['home', 'add', 'track', 'queue', 'dlt', 'income', 'cust', 'close', 'expense', 'remit', 'owner', 'bell'] as const) {
    assert.deepEqual(routeFromHash(hashFor(page, 'branch'), 'owner'), { page, tab: 'branch' });
  }
  assert.deepEqual(routeFromHash(hashFor('settings', 'sms'), 'owner'), { page: 'settings', tab: 'sms' });
});

test('ชื่อหน้าที่ใช้จอเดียวกันได้ที่อยู่เดียวกัน', () => {
  assert.equal(hashFor('backup', 'system'), '#settings/system');
  assert.equal(hashFor('dash', 'branch'), '#home');
  assert.equal(hashFor('calc', 'branch'), '#add');
});

test('ที่อยู่ว่างหรือไม่รู้จักให้ไปหน้าหลัก', () => {
  for (const h of ['', '#', '#nope', '#toString', '#close/x/y%', '#__proto__']) {
    const want = h.startsWith('#close') ? 'close' : 'home';
    assert.equal(routeFromHash(h, 'owner').page, want, h);
  }
  assert.deepEqual(routeFromHash('#settings/nope', 'owner'), { page: 'settings', tab: 'branch' });
});

test('พนักงานและหัวหน้าเปิดหน้าของเจ้าของผ่านที่อยู่ไม่ได้', () => {
  for (const role of ['staff', 'head'] as const) {
    assert.equal(routeFromHash('#owner', role).page, 'home');
    assert.equal(routeFromHash('#settings/staff', role).page, 'home');
    assert.equal(routeFromHash('#close', role).page, 'close');
  }
});

test('หน้ารายงานเปิดได้เฉพาะเจ้าของ', () => {
  assert.equal(routeFromHash('#report', 'owner').page, 'report');
  assert.equal(routeFromHash('#report', 'head').page, 'home');
});

test('หน้าส่งเงิน/นำเงินออก ซ่อนจากพนักงาน แต่หัวหน้าและเจ้าของเปิดได้', () => {
  assert.equal(routeFromHash('#remit', 'staff').page, 'close');
  assert.equal(routeFromHash('#remit', 'head').page, 'remit');
  assert.equal(routeFromHash('#remit', 'owner').page, 'remit');
});

test('หน้าประวัติการใช้งาน (#settings/audit) เปิดได้เฉพาะเจ้าของร้าน', () => {
  assert.equal(hashFor('settings', 'audit'), '#settings/audit');
  assert.equal(hashFor('audit', 'audit'), '#settings/audit');
  assert.deepEqual(routeFromHash('#settings/audit', 'owner'), { page: 'settings', tab: 'audit' });
  for (const role of ['staff', 'head'] as const) {
    assert.deepEqual(routeFromHash('#settings/audit', role), { page: 'home', tab: 'branch' });
  }
  assert.deepEqual(routeFromHash('#settings/audit', 'acct'), { page: 'books', tab: 'branch' });
});
