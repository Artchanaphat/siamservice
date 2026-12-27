import test from 'node:test';
import assert from 'node:assert/strict';
import { balances, dayRows, flows, owed, payChan, pnl, type BooksData } from '../src/lib/books.ts';

const base = (o: Partial<BooksData> = {}): BooksData => ({
  items: [], pitems: [], bills: null, pbills: null, exps: [], pexps: [], pays: [], pend: null, expPaid: [], remits: [], outs: [],
  passIn: [], debt: [], debtSum: null, sales: [], recv: [], closes: [], acks: [], ledger: [], ledgerMore: false, open: {},
  branches: [{ id: 1, name: 'ส1' }], ...o,
});

test('pnl: pass-through money is not shop income', () => {
  const p = pnl(
    [{ label: 'ค่าภาษีรถ', amt: 1500 }, { label: 'ค่าตรวจสภาพ', amt: 400 }, { label: 'ค่าบริการ', amt: 100 }],
    { n: 2, disc: 50, refund: 20, net: 0 },
    [{ category: 'ค่าไฟ', amt: 100, n: 1 }],
    ['ค่าภาษีรถ'],
    30,
  );
  assert.deepEqual([p.gross, p.pass, p.shopIncome, p.expense, p.profit], [500, 1500, 430, 100, 360]);
});

test('flows and balances: cash, bank, deposit moves cash to bank, owner-paid excluded', () => {
  const d = base({
    pays: [
      { b: 1, method: 'เงินสด', kind: 'pay', upto: 1000, per: 600 },
      { b: 1, method: 'โอน', kind: 'pay', upto: 300, per: 300 },
      { b: 1, method: 'เงินสด', kind: 'refund', upto: 50, per: 50 },
    ],
    expPaid: [{ b: 1, src: 'drawer', upto: 100, per: 100 }, { b: 1, src: 'owner', upto: 70, per: 70 }],
    remits: [{ b: 1, kind: 'tax', src: 'bank', upto: 200, per: 200 }],
    outs: [{ b: 1, kind: 'bank', src: 'drawer', upto: 400, per: 400 }],
    open: { '1': { cash: 10, bank: 5 } },
  });
  const [b] = balances(d, [1]);
  assert.equal(b.cash, 10 + 1000 - 50 - 100 - 400);
  assert.equal(b.bank, 5 + 300 - 200 + 400);
  const f = flows(d, 'per');
  assert.equal(f.ownerPaid, 70);
  assert.equal(payChan('บัตรเครดิต'), 'bank');
});

test('owed: collected minus remitted per kind', () => {
  const o = owed(
    base({
      passIn: [
        { b: 1, label: 'ค่าภาษีรถ', upto: 1500, per: 1500 },
        { b: 1, label: 'ค่าปรับล่าช้า', upto: 100, per: 0 },
        { b: 1, label: 'พ.ร.บ.', upto: 646, per: 646 },
      ],
      remits: [{ b: 1, kind: 'tax', src: 'bank', upto: 1000, per: 1000 }],
    }),
  );
  assert.deepEqual(o.map((x) => [x.kind, x.left]), [['tax', 600], ['prb', 646]]);
});

test('owed: commission-deducted remits settle full premium while balances deduct actual cash/bank', () => {
  const d = base({
    pays: [{ b: 1, method: 'โอน', kind: 'pay', upto: 1000, per: 1000 }],
    passIn: [{ b: 1, label: 'ประกันภาคสมัครใจ', upto: 1000, per: 1000 }],
    remits: [{ b: 1, kind: 'ins', src: 'bank', upto: 850, per: 850, settleUp: 1000, settleIn: 1000 }],
  });
  const [o] = owed(d);
  assert.equal(o.kind, 'ins');
  assert.equal(o.outPer, 1000);
  assert.equal(o.outUpto, 1000);
  assert.equal(o.left, 0);
  const [b] = balances(d, [1]);
  assert.equal(b.bank, 1000 - 850);
  assert.equal(b.cash, 0);
});

test('dayRows: statuses', () => {
  const rows = dayRows(
    base({
      sales: [{ d: '2026-12-01', b: 1, n: 1, amt: 100 }, { d: '2026-12-02', b: 1, n: 1, amt: 100 }, { d: '2026-12-03', b: 1, n: 1, amt: 100 }],
      recv: [{ d: '2026-12-01', b: 1, amt: 100 }, { d: '2026-12-02', b: 1, amt: 100 }, { d: '2026-12-03', b: 1, amt: 100 }],
      closes: [
        { d: '2026-12-01', b: 1, n: 1, amt: 100, diff: 0, uncounted: 0 },
        { d: '2026-12-02', b: 1, n: 1, amt: 80, diff: 0, uncounted: 0 },
      ],
    }),
  );
  assert.deepEqual(rows.map((r) => r.status), ['noclose', 'diff', 'ok']);
});

test('dayRows: someone who took money has not closed yet', () => {
  const rows = dayRows(
    base({
      sales: [{ d: '2026-12-04', b: 1, n: 2, amt: 300 }],
      recv: [{ d: '2026-12-04', b: 1, amt: 300, ppl: 2 }],
      closes: [{ d: '2026-12-04', b: 1, n: 1, amt: 100, diff: 0, uncounted: 0 }],
    }),
  );
  assert.equal(rows[0].status, 'partial');
});
