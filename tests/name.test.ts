import test from 'node:test';
import assert from 'node:assert/strict';
import { splitTitle } from '../src/lib/name.ts';

test('พิมพ์คำนำหน้าในช่องชื่อ ต้องย้ายไปช่องคำนำหน้า ไม่ให้ใบเสร็จขึ้น คุณนางสาว', () => {
  assert.deepEqual(splitTitle('คุณ', 'นางสาวพิมพ์พิสุทธิ์'), { prefix: 'น.ส.', name: 'พิมพ์พิสุทธิ์' });
  assert.deepEqual(splitTitle('คุณ', 'น.ส. มาลี'), { prefix: 'น.ส.', name: 'มาลี' });
  assert.deepEqual(splitTitle('คุณ', 'นาง มาลี'), { prefix: 'นาง', name: 'มาลี' });
  assert.deepEqual(splitTitle('คุณ', 'นายสมชาย'), { prefix: 'นาย', name: 'สมชาย' });
  assert.deepEqual(splitTitle('คุณ', 'คุณสมชาย'), { prefix: 'คุณ', name: 'สมชาย' });
  assert.deepEqual(splitTitle('คุณ', 'บริษัท สยามขนส่ง จำกัด'), { prefix: 'บจก.', name: 'สยามขนส่ง' });
  assert.deepEqual(splitTitle('คุณ', 'หจก.สยามขนส่ง'), { prefix: 'หจก.', name: 'สยามขนส่ง' });
});

test('ชื่อจริงที่ขึ้นต้นคล้ายคำนำหน้า ต้องไม่ถูกตัด', () => {
  for (const name of ['คุณากร', 'นายิกา', 'สมชาย', 'นาย', 'บริษัท สยาม จำกัด (มหาชน)', '']) {
    assert.deepEqual(splitTitle('คุณ', name), { prefix: 'คุณ', name });
  }
});

test('เลือกคำนำหน้าเองแล้ว ไม่แก้ทับ', () => {
  assert.deepEqual(splitTitle('นาย', 'นางนวล'), { prefix: 'นาย', name: 'นางนวล' });
});

test('พิมพ์ยศทหาร ตำรวจ แพทย์ หรือคำนำหน้าอื่นในช่องชื่อ ต้องแยกไปช่องคำนำหน้าได้', () => {
  assert.deepEqual(splitTitle('คุณ', 'พ.ต.ท. สมชาย'), { prefix: 'พ.ต.ท.', name: 'สมชาย' });
  assert.deepEqual(splitTitle('คุณ', 'ด.ต.อาหมัด'), { prefix: 'ด.ต.', name: 'อาหมัด' });
  assert.deepEqual(splitTitle('คุณ', 'จ.ส.อ. ประเสริฐ'), { prefix: 'จ.ส.อ.', name: 'ประเสริฐ' });
  assert.deepEqual(splitTitle('คุณ', 'ว่าที่ ร.ต. กิตติ'), { prefix: 'ว่าที่ ร.ต.', name: 'กิตติ' });
  assert.deepEqual(splitTitle('คุณ', 'นพ. สมศักดิ์'), { prefix: 'นพ.', name: 'สมศักดิ์' });
  assert.deepEqual(splitTitle('คุณ', 'พระ สมปอง'), { prefix: 'พระ', name: 'สมปอง' });
});
