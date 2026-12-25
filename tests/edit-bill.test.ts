import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEdit, editFormFrom } from '../src/lib/editBill.ts';
import type { Bill, Customer, Vehicle } from '../src/lib/types.ts';

const bill = {
  id: 7,
  customer_id: 3,
  vehicle_id: 5,
  total: 2546,
  note: 'เดิม',
  status: 'paid',
  snapshot: {
    plate: 'กข 1234', prov: 'นราธิวาส', prefix: 'คุณ', name: 'สมชาย ใจ ดี', tel: '0810000000', addr: '1 ถ.ทดสอบ',
    ctype: 'sedan', type: 'เก๋ง', model: 'TOYOTA Yaris Ativ', cc: '1500', insCo: 'บริษัท ก', prbCo: 'บริษัท ข',
  },
} as Bill;
const veh = {
  id: 5, customer_id: 3, plate: 'กข 1234', province: 'นราธิวาส', car_type: 'sedan', body: '', brand: 'TOYOTA', model: 'Yaris Ativ',
  color: 'ขาว', chassis_no: '', engine_no: '', cc: 1500, weight_kg: null, reg_date: '2015-03-02',
} as Vehicle;
// เบอร์ของลูกค้าเปลี่ยนไปแล้วหลังเปิดบิลนี้
const cust = { id: 3, prefix: 'คุณ', first_name: 'สมชาย', last_name: 'ใจ ดี', tel: '0899999999', id_card: '', address: '1 ถ.ทดสอบ', short_note: '' } as Customer;
const form = () => editFormFrom(bill, veh, cust);

test('the form opens with what the bill shows, filled in from the vehicle and customer', () => {
  const f = form();
  assert.deepEqual([f.plate, f.firstName, f.lastName, f.tel], ['กข 1234', 'สมชาย', 'ใจ ดี', '0810000000']);
  assert.deepEqual([f.brand, f.model, f.cc, f.color, f.regDate], ['TOYOTA', 'Yaris Ativ', '1500', 'ขาว', '2015-03-02']);
});

test('saving without a change sends nothing', () => {
  const r = buildEdit(bill, veh, cust, form());
  assert.equal(r.payload, null);
  assert.equal(r.error, undefined);
});

test('correcting the plate touches only the plate and keeps the rest of the snapshot', () => {
  const p = buildEdit(bill, veh, cust, { ...form(), plate: ' กข 1235 ' }).payload!;
  assert.deepEqual(p.veh, { plate: 'กข 1235' });
  assert.equal(p.cust_id, null);
  assert.deepEqual(p.snapshot, { ...bill.snapshot, plate: 'กข 1235' });
  assert.equal(p.what, 'แก้ไขข้อมูล: ทะเบียน');
  assert.equal(p.note, 'เดิม');
});

test('a newer customer phone number is not overwritten by an old bill', () => {
  const p = buildEdit(bill, veh, cust, { ...form(), firstName: 'สมหมาย' }).payload!;
  assert.deepEqual(p.cust, { first_name: 'สมหมาย', last_name: 'ใจ ดี' });
  assert.equal((p.snapshot as { name: string }).name, 'สมหมาย ใจ ดี');
});

test('the payload never carries amounts', () => {
  const p = buildEdit(bill, veh, cust, { ...form(), note: 'ใหม่' }).payload!;
  assert.deepEqual(Object.keys(p).sort(), ['bill_id', 'cust', 'cust_id', 'note', 'snapshot', 'veh', 'veh_id', 'what']);
  assert.equal(p.note, 'ใหม่');
});

test('car type and weight update both the vehicle and the printed snapshot', () => {
  const p = buildEdit(bill, veh, cust, { ...form(), carType: 'pickup', cc: '', weightKg: '1,650' }).payload!;
  assert.deepEqual(p.veh, { car_type: 'pickup', cc: null, weight_kg: 1650 });
  const s = p.snapshot as { ctype: string; type: string; cc: string };
  assert.deepEqual([s.ctype, s.type, s.cc], ['pickup', 'รถยนต์บรรทุกส่วนบุคคล (รย.3)', '1650']);
});

test('an empty plate or a removed name is refused', () => {
  assert.match(buildEdit(bill, veh, cust, { ...form(), plate: ' ' }).error ?? '', /ทะเบียน/);
  assert.match(buildEdit(bill, veh, cust, { ...form(), firstName: '' }).error ?? '', /ชื่อ/);
});

test('a bill without linked records still edits its own snapshot', () => {
  const p = buildEdit(bill, null, null, { ...editFormFrom(bill, null, null), tel: '0822222222' }).payload!;
  assert.deepEqual([p.veh_id, p.cust_id], [null, null]);
  assert.equal((p.snapshot as { tel: string }).tel, '0822222222');
});

test('changing the pick-up date sends pick_date only when it changed', () => {
  const b = { ...bill, pick_date: '2026-12-28' } as Bill;
  const f = editFormFrom(b, veh, cust);
  assert.equal(f.pickDate, '2026-12-28');
  assert.equal('pick_date' in buildEdit(b, veh, cust, { ...f, plate: 'กข 9' }).payload!, false);
  const p = buildEdit(b, veh, cust, { ...f, pickDate: '2027-01-04' }).payload!;
  assert.equal(p.pick_date, '2027-01-04');
  assert.equal(p.what, 'แก้ไขข้อมูล: วันนัดรับ');
  assert.equal(buildEdit(b, veh, cust, { ...f, pickDate: '' }).payload!.pick_date, null);
});
