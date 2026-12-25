import test from 'node:test';
import assert from 'node:assert/strict';
import { isPickDue, pickDueText } from '../src/lib/track.ts';

test('pick-up is due on or after the date until delivered', () => {
  assert.equal(isPickDue('2026-12-25', false, '2026-12-25'), true);
  assert.equal(isPickDue('2026-12-20', false, '2026-12-25'), true);
  assert.equal(isPickDue('2026-12-26', false, '2026-12-25'), false);
  assert.equal(isPickDue('2026-12-20', true, '2026-12-25'), false);
  assert.equal(isPickDue(null, false, '2026-12-25'), false);
  assert.equal(isPickDue('', false, '2026-12-25'), false);
});

test('pick-up text says today, late or later', () => {
  assert.deepEqual(pickDueText('2026-12-25', '2026-12-25'), { text: 'นัดรับวันนี้', tone: 'today' });
  assert.deepEqual(pickDueText('2026-12-23', '2026-12-25'), { text: 'เลยนัดรับ 2 วัน', tone: 'late' });
  assert.deepEqual(pickDueText('2027-01-01', '2026-12-25'), { text: 'นัดรับอีก 7 วัน', tone: 'later' });
});
