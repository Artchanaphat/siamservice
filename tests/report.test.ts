import test from 'node:test';
import assert from 'node:assert/strict';
import { periodLabel, reportLines, reportRange, shiftPeriod, sumLines } from '../src/lib/report.ts';

const raw = (k: string, total = 0, pass = 0, expense = 0, bills = 1) => ({ k, bills, total, pass, expense });

test('ช่วงวันที่ของแต่ละแบบ รวมเดือนกุมภาพันธ์ปีอธิกสุรทิน', () => {
  assert.deepEqual(reportRange('day', '2028-02', '2028-03-01'), ['2028-02-01', '2028-02-29']);
  assert.deepEqual(reportRange('month', '2026-05', '2026-12-25'), ['2026-01-01', '2026-12-31']);
  assert.deepEqual(reportRange('year', '2026-05', '2026-12-25'), ['2000-01-01', '2026-12-31']);
});

test('เลื่อนเดือนข้ามปี และเลื่อนปี', () => {
  assert.equal(shiftPeriod('day', '2026-01', -1), '2025-12');
  assert.equal(shiftPeriod('day', '2026-12', 1), '2027-01');
  assert.equal(shiftPeriod('month', '2026-05', -1), '2025-05');
});

test('รายวันมีครบทุกวันถึงวันนี้ วันที่ไม่มีรายการเป็นศูนย์', () => {
  const rows = reportLines('day', '2026-12', '2026-12-04', '2026-11-01', [raw('2026-12-02', 1000, 645.21, 50)]);
  assert.deepEqual(rows.map((r) => r.k), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
  assert.deepEqual(rows[1], { k: '2026-12-02', bills: 1, shop: 354.79, held: 645.21, expense: 50, left: 304.79, empty: false });
  assert.equal(rows[0].empty, true);
  assert.equal(reportLines('day', '2026-11', '2026-12-04', '2026-11-01', []).length, 30);
});

test('รายการลงวันล่วงหน้าต้องไม่หายจากยอดรวม', () => {
  const rows = reportLines('day', '2026-12', '2026-12-02', '2026-12-01', [raw('2026-12-20', 0, 0, 300, 0)]);
  assert.deepEqual(rows.map((r) => r.k), ['2026-12-01', '2026-12-02', '2026-12-20']);
  assert.equal(sumLines(rows).left, -300);
});

test('รายเดือนถึงเดือนนี้ รายปีเริ่มจากปีแรกที่มีข้อมูล', () => {
  assert.equal(reportLines('month', '2026-01', '2026-03-10', '2025-06-01', []).length, 3);
  assert.equal(reportLines('month', '2025-01', '2026-03-10', '2025-06-01', []).length, 12);
  assert.deepEqual(reportLines('year', '2026-01', '2026-03-10', '2024-06-01', []).map((r) => r.k), ['2024', '2025', '2026']);
  assert.deepEqual(reportLines('year', '2026-01', '2026-03-10', null, []).map((r) => r.k), ['2026']);
});

test('ยอดรวมไม่มีเศษเพี้ยน และชื่อช่วงเป็นปี พ.ศ.', () => {
  const rows = reportLines('day', '2026-12', '2026-12-03', null, [raw('2026-12-01', 0.1), raw('2026-12-02', 0.2)]);
  assert.equal(sumLines(rows).shop, 0.3);
  assert.equal(periodLabel('2026-12-05'), '5 ธ.ค. 69');
  assert.equal(periodLabel('2026-12'), 'ธันวาคม 2569');
  assert.equal(periodLabel('2026'), 'ปี 2569');
});
