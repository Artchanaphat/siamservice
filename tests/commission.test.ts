import test from 'node:test';
import assert from 'node:assert/strict';
import { commLines, commTotals, normRates, rateFor, type CommBill } from '../src/lib/commission.ts';

const bill = (o: Partial<CommBill>): CommBill => ({ id: 1, no: 'A-1', br: 'ส1', at: '', plate: '', name: '', prb_co: '', prb: 0, ins_co: '', ins: 0, ...o });

test('rate: company override, else default per kind', () => {
  const r = normRates({ def: [12, 18], co: { วิริยะ: [15, null] } });
  assert.deepEqual(rateFor(r, 'วิริยะ', 'prb'), { rate: 15, custom: true });
  assert.deepEqual(rateFor(r, 'วิริยะ', 'ins'), { rate: 18, custom: false });
  assert.deepEqual(rateFor(r, '', 'prb'), { rate: 12, custom: false });
});

test('commission = gross / 1.07428 x rate, grouped by company and kind', () => {
  const r = normRates({ def: [10, 0], co: { วิริยะ: [20, 15] } });
  const lines = commLines(
    [
      bill({ prb_co: 'วิริยะ', prb: 645.21 }),
      bill({ id: 2, prb_co: 'วิริยะ ', prb: 645.21, ins_co: 'วิริยะ', ins: 10742.8 }),
      bill({ id: 3, prb: 323 }),
    ],
    r,
  );
  const v = lines.find((l) => l.kind === 'prb' && l.company === 'วิริยะ')!;
  assert.equal(v.n, 2);
  assert.equal(v.gross, 1290.42);
  assert.equal(v.net, 1201.2);
  assert.equal(v.comm, 240.24);
  const ins = lines.find((l) => l.kind === 'ins')!;
  assert.equal(ins.comm, 1500);
  const none = lines.find((l) => l.company === '')!;
  assert.equal(none.rate, 10);
  assert.equal(commTotals(lines).comm, 240.24 + 1500 + none.comm);
});

test('normRates ignores junk', () => {
  assert.deepEqual(normRates(null), { basis: 'net', def: [0, 0], co: {} });
  assert.deepEqual(normRates({ def: ['5', 'x'], co: { a: 'bad', b: ['', 3] } }), { basis: 'net', def: [5, 0], co: { b: [null, 3] } });
});
