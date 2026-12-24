import assert from 'node:assert/strict';
import { test } from 'node:test';
import { monthMoney } from '../src/lib/owner-money.ts';

test('เงินที่เก็บแทนลูกค้าไม่นับเป็นรายได้ร้าน', () => {
  const m = monthMoney({ total: 5000, pass: 4300, expense: 160 }, 1000);
  assert.deepEqual(m, { total: 5000, held: 4300, shop: 700, expense: 160, left: 540, remitted: 1000, toRemit: 3300, overRemit: 0 });
});

test('นำส่งมากกว่าที่เก็บเดือนนี้ไม่แสดงยอดค้างติดลบ', () => {
  const m = monthMoney({ total: 200, pass: 0, expense: 500 }, 900);
  assert.equal(m.left, -300);
  assert.equal(m.toRemit, 0);
  assert.equal(m.overRemit, 900);
});

test('ปัดเศษสตางค์ และค่าที่ไม่มีนับเป็นศูนย์', () => {
  const m = monthMoney({ total: 645.21 + 0.1, pass: 645.21, expense: 0 }, undefined);
  assert.equal(m.shop, 0.1);
  assert.equal(m.toRemit, 645.21);
});
