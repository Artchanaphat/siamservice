import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FRESH_MS, MAX_STALE_MS, QueryCache } from '../src/lib/cache.ts';
import type { ApiResponse } from '../src/lib/types.ts';

function server(first: unknown) {
  const s = { value: first, calls: 0, fail: false, waiting: [] as Array<() => void> };
  const fetcher = () =>
    new Promise<ApiResponse<unknown>>((resolve) => {
      s.calls++;
      const value = s.value;
      const fail = s.fail;
      s.waiting.push(() => resolve(fail ? { data: null, error: { message: 'x' } } : { data: value, error: null }));
    });
  const reply = async () => {
    s.waiting.splice(0).forEach((f) => f());
    await new Promise((r) => setImmediate(r));
  };
  return { s, fetcher, reply };
}

async function filled(first: unknown) {
  const c = new QueryCache();
  const srv = server(first);
  const p = c.get('k', srv.fetcher);
  await srv.reply();
  await p;
  return { c, ...srv };
}

test('old data shows at once, then the page is told only if it changed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { c, s, fetcher, reply } = await filled([1]);
  let told = 0;
  c.onChanged = () => told++;
  t.mock.timers.tick(FRESH_MS + 1);
  assert.deepEqual((await c.get('k', fetcher)).data, [1]);
  assert.equal(s.calls, 2);
  await reply();
  assert.equal(told, 0);
  s.value = [1, 2];
  t.mock.timers.tick(FRESH_MS + 1);
  assert.deepEqual((await c.get('k', fetcher)).data, [1]);
  await reply();
  assert.equal(told, 1);
  assert.deepEqual((await c.get('k', fetcher)).data, [1, 2]);
});

test('data older than the limit is not shown', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { c, s, fetcher, reply } = await filled([1]);
  s.value = [2];
  t.mock.timers.tick(MAX_STALE_MS + 1);
  const p = c.get('k', fetcher);
  await reply();
  assert.deepEqual((await p).data, [2]);
});

test('after this machine saves, data from before the save is never returned', async () => {
  const { c, s, fetcher, reply } = await filled([1]);
  c.markStale();
  await c.get('k', fetcher); // เช็กเบื้องหลัง เริ่มก่อนบันทึก
  c.afterWrite();
  s.value = [2];
  await reply(); // คำตอบก่อนบันทึกเพิ่งมาถึง
  const p = c.get('k', fetcher);
  await reply();
  assert.deepEqual((await p).data, [2]);
  c.reset();
});

test('allowStale false waits for the server', async () => {
  const { c, s, fetcher, reply } = await filled([1]);
  c.markStale();
  s.value = [2];
  const p = c.get('k', fetcher, { allowStale: false });
  await reply();
  assert.deepEqual((await p).data, [2]);
});

test('several queries tell the page once, after the last one', async () => {
  const c = new QueryCache();
  const a = server(1);
  const b = server(1);
  const first = [c.get('a', a.fetcher), c.get('b', b.fetcher)];
  await a.reply();
  await b.reply();
  await Promise.all(first);
  let told = 0;
  c.onChanged = () => told++;
  c.markStale();
  a.s.value = 2;
  b.s.value = 2;
  await Promise.all([c.get('a', a.fetcher), c.get('b', b.fetcher)]);
  await a.reply();
  assert.equal(told, 0);
  await b.reply();
  assert.equal(told, 1);
});

test('a failed background check drops the old data and tells the page', async () => {
  const { c, s, fetcher, reply } = await filled([1]);
  let told = 0;
  c.onChanged = () => told++;
  c.markStale();
  s.fail = true;
  await c.get('k', fetcher);
  await reply();
  assert.equal(told, 1);
  const p = c.get('k', fetcher);
  await reply();
  assert.ok((await p).error);
});

test('recently used data is loaded again after a save', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { c, s, fetcher, reply } = await filled([1]);
  c.afterWrite();
  s.value = [2];
  t.mock.timers.tick(1_500);
  assert.equal(s.calls, 2);
  await reply();
  assert.deepEqual((await c.get('k', fetcher)).data, [2]);
  assert.equal(s.calls, 2);
});

test('nothing is kept or reloaded after signing out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { c, s, fetcher } = await filled([1]);
  c.afterWrite();
  c.reset();
  t.mock.timers.tick(5_000);
  assert.equal(s.calls, 1);
  void c.get('k', fetcher);
  assert.equal(s.calls, 2);
});
