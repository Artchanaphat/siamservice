import test from 'node:test';
import assert from 'node:assert/strict';
import { creditOf, fillTemplate, pendingVehicles, sentKeys, smsMobile, smsParts, smsSettingsError, SMS_DEFAULTS } from '../src/lib/sms.ts';
import type { Vehicle } from '../src/lib/types.ts';

const today = new Date(2026, 11, 24);
const v = (id: number, tax: string | null, tel = '081-234-5678'): Vehicle =>
  ({ id, plate: 'กข 1234', province: 'นราธิวาส', tax_exp: tax, ins_exp: null, customers: { first_name: 'สมชาย', last_name: 'ใจดี', tel } }) as Vehicle;

test('mobile numbers are normalised and landlines refused', () => {
  assert.equal(smsMobile('081-234-5678'), '0812345678');
  assert.equal(smsMobile('+66 81 234 5678'), '0812345678');
  assert.equal(smsMobile('073-123456'), '');
  assert.equal(smsMobile(null), '');
});

test('Thai text counts 70 then 67 per credit, plain English 160 then 153', () => {
  assert.deepEqual([0, 70, 71, 134, 135].map((n) => smsParts('ก'.repeat(n))), [0, 1, 2, 2, 3]);
  assert.deepEqual([160, 161].map((n) => smsParts('a'.repeat(n))), [1, 2]);
});

test('the template is filled, and the phone part goes when the branch has no phone', () => {
  const shop = { title: 'ตรอ.สยามเซอร์วิส', phone: '073000000' };
  const t = fillTemplate(SMS_DEFAULTS.reg, v(1, '2027-01-10'), 'reg', shop);
  assert.equal(t, 'รถทะเบียน กข1234 นราธิวาส ภาษีจะหมดอายุ 10 ม.ค. 70 ต่อภาษีได้ที่ ตรอ.สยามเซอร์วิส โทร 073000000');
  assert.ok(!fillTemplate(SMS_DEFAULTS.reg, v(1, '2027-01-10'), 'reg', { ...shop, phone: '' }).includes('โทร'));
});

test('pending holds cars expiring from tomorrow to the limit, soonest first, with a mobile number', () => {
  const list = [v(1, '2027-01-23'), v(2, '2026-12-25'), v(3, '2026-12-24'), v(4, '2027-01-24'), v(5, null), v(6, '2026-12-30', '073123456')];
  assert.deepEqual(pendingVehicles(list, 'reg', 30, new Set(), today).map((x) => x.id), [2, 1]);
});

test('a car already texted for this kind is not pending again', () => {
  const sent = sentKeys([{ vehicle_id: 2, kind: 'reg' }, { vehicle_id: 1, kind: 'ins' }]);
  const list = [v(1, '2027-01-01'), v(2, '2027-01-02')];
  assert.deepEqual(pendingVehicles(list, 'reg', 30, sent, today).map((x) => x.id), [1]);
});

test('credit is read from the shapes the provider returns', () => {
  assert.equal(creditOf({ remaining_credit: { standard: '12.5', corporate: 3 } }, 'standard'), 12.5);
  assert.equal(creditOf({ remaining_credit: { standard: 12, corporate: 3 } }, 'corporate'), 3);
  assert.equal(creditOf(0, 'standard'), 0);
  assert.equal(creditOf(null, 'standard'), null);
});

test('settings refuse a Thai or long sender name and an empty message', () => {
  const ok = { sms_sender: 'SiamService', sms_tpl_reg: 'x', sms_tpl_ins: 'y' };
  assert.equal(smsSettingsError(ok), '');
  assert.match(smsSettingsError({ ...ok, sms_sender: 'สยาม' }), /ผู้ส่ง/);
  assert.match(smsSettingsError({ ...ok, sms_sender: 'SiamService12' }), /ผู้ส่ง/);
  assert.match(smsSettingsError({ ...ok, sms_tpl_ins: ' ' }), /ข้อความ/);
});
