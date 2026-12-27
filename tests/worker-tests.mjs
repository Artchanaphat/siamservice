import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import worker, { app } from '../worker/src/index.ts';
import { MIGRATIONS, SCHEMA, VERSION, migrate, resetMigrate } from '../worker/src/lib/schema.ts';
import { hashPw, forget } from '../worker/src/lib/auth.ts';
import { runSelect, runWrite } from '../worker/src/lib/db.ts';
import { log as auditLog } from '../worker/src/lib/hooks.ts';
import { RPC } from '../worker/src/routes/rpc.ts';
import { files, signUrl } from '../worker/src/lib/files.ts';
import { lineWebhook, pushOwnerAlert, sendReminders, runCron } from '../worker/src/lib/notify.ts';

const stmts = (s) =>
  s
    .split('\n')
    .filter((l) => !/^\s*--/.test(l))
    .join('\n')
    .split(/;\s*\n/)
    .map((x) => x.trim().replace(/;$/, ''))
    .filter(Boolean);

function makeEnv() {
  resetMigrate();
  forget();
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const sql of stmts(SCHEMA)) db.exec(sql);
  for (const m of MIGRATIONS) for (const sql of stmts(m)) db.exec(sql);
  db.prepare(`insert into secrets (name,value) values ('schema_v',?)`).run(String(VERSION));

  const makeStmt = (sql, args = []) => ({
    sql,
    args,
    bind(...a) {
      return makeStmt(sql, a);
    },
    async first(col) {
      const row = db.prepare(sql).get(...args);
      if (row === undefined) return null;
      return col ? row[col] : { ...row };
    },
    async all() {
      const rows = db
        .prepare(sql)
        .all(...args)
        .map((r) => ({ ...r }));
      return { results: rows, meta: { duration: 1 } };
    },
    async run() {
      const info = db.prepare(sql).run(...args);
      return { meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
    },
  });

  const DB = {
    prepare(sql) {
      return makeStmt(sql);
    },
    async batch(list) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of list) {
          const isReturning = /\breturning\b/i.test(s.sql) || /^\s*select\b/i.test(s.sql);
          if (isReturning) out.push(await s.all());
          else out.push(await s.run());
        }
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };

  const store = new Map();
  const FILES = {
    async put(k, body, opts = {}) {
      const buf = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
      store.set(k, { body: buf, httpMetadata: opts.httpMetadata || {} });
    },
    async head(k) {
      return store.has(k) ? { key: k } : null;
    },
    async get(k) {
      const v = store.get(k);
      if (!v) return null;
      return {
        body: v.body,
        httpMetadata: v.httpMetadata,
        async json() {
          return JSON.parse(new TextDecoder().decode(v.body));
        },
        async text() {
          return new TextDecoder().decode(v.body);
        },
      };
    },
    async delete(k) {
      store.delete(k);
    },
  };

  // Seed branches & staff
  db.prepare(`insert into branches (id,code,name,active) values (1,'A','สาขา 1',1),(2,'B','สาขา 2',1)`).run();
  db.prepare(`insert into staff (user_id,username,full_name,role,branch_id,active,avatar_path,pw_hash) values
    ('u-owner','admin','เจ้าของร้าน','owner',null,1,null,'pbkdf2$100000$salt$hash'),
    ('u-head1','head1','หัวหน้า 1','head',1,1,'u-head1/av.webp','pbkdf2$100000$salt$hash'),
    ('u-staff1','staff1','พนักงาน 1','staff',1,1,null,'pbkdf2$100000$salt$hash'),
    ('u-staff2','staff2','พนักงาน 2','staff',1,1,null,'pbkdf2$100000$salt$hash'),
    ('u-staff2b','staff2b','พนักงานสาขา 2','staff',2,1,null,'pbkdf2$100000$salt$hash')`).run();

  return { DB, FILES, SB_URL: 'off', db, store };
}

const U_OWNER = { uid: 'u-owner', username: 'admin', name: 'เจ้าของร้าน', role: 'owner', branch: null };
const U_HEAD1 = { uid: 'u-head1', username: 'head1', name: 'หัวหน้า 1', role: 'head', branch: 1 };
const U_STAFF1 = { uid: 'u-staff1', username: 'staff1', name: 'พนักงาน 1', role: 'staff', branch: 1 };
const U_STAFF2 = { uid: 'u-staff2', username: 'staff2', name: 'พนักงาน 2', role: 'staff', branch: 1 };
const U_STAFF2B = { uid: 'u-staff2b', username: 'staff2b', name: 'พนักงานสาขา 2', role: 'staff', branch: 2 };

test('P0: upsert conflict rejects SQL injection and unvalidated columns', async () => {
  const env = makeEnv();
  await assert.rejects(
    () =>
      runWrite(env, U_STAFF1, {
        op: 'upsert',
        t: 'customers',
        conflict: 'id=1 or 1=1--',
        vals: { first_name: 'สมชาย' },
      }),
    /ไม่พบช่อง/,
  );
});

test('P1: HIDE columns (staff.pw_hash) cannot be filtered or ordered', async () => {
  const env = makeEnv();
  await assert.rejects(
    () => runSelect(env, U_OWNER, { t: 'staff', sel: '*', f: [['pw_hash', 'like', 'pbkdf2%']] }),
    /ไม่พบช่อง staff\.pw_hash/,
  );
  await assert.rejects(
    () => runSelect(env, U_OWNER, { t: 'staff', sel: '*', ord: [['pw_hash', true]] }),
    /ไม่พบช่อง staff\.pw_hash/,
  );
  const rows = await runSelect(env, U_OWNER, { t: 'staff', sel: '*' });
  assert.equal(rows.length, 5);
  assert.equal('pw_hash' in rows[0], false);
});

test('P0: canWrite locks down bills, payments, bill_edits, staff expenses, and cash_outs/remits drawer', async () => {
  const env = makeEnv();
  const b = await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-lock-1',
      branch_id: 1,
      cust: { first_name: 'สมชาย', tel: '0812345678' },
      veh: { plate: 'กข 1234', province: 'นราธิวาส', car_type: 'รย.1' },
      bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
      pays: [{ amount: 200, method: 'เงินสด' }],
    },
  });

  await assert.rejects(() => runWrite(env, U_HEAD1, { op: 'update', t: 'bills', f: [['id', 'eq', b.id]], vals: { total: 1 } }), /ไม่มีสิทธิ์/);
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'update', t: 'bills', f: [['id', 'eq', b.id]], vals: { total: 1 } }), /ไม่มีสิทธิ์/);
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'delete', t: 'payments', f: [['bill_id', 'eq', b.id]] }), /ไม่มีสิทธิ์/);
  await assert.rejects(() => runWrite(env, U_HEAD1, { op: 'insert', t: 'bill_edits', vals: { bill_id: b.id, what: 'fake' } }), /ไม่มีสิทธิ์/);
  await assert.rejects(
    () => runWrite(env, U_STAFF1, { op: 'insert', t: 'expenses', vals: { branch_id: 1, exp_date: '2026-10-29', category: 'ค่าน้ำ', amount: 50 } }),
    /ไม่มีสิทธิ์/,
  );

  const exp = await runWrite(env, U_HEAD1, {
    op: 'insert',
    t: 'expenses',
    vals: { branch_id: 1, exp_date: '2026-10-29', category: 'ค่าน้ำ', amount: 50, photo: 'data:image/png;base64,' + 'A'.repeat(200) },
    ret: '*',
  });
  assert.equal(exp.length, 1);
  const al = env.db.prepare(`select new_data from audit_log where tbl='expenses' order by id desc limit 1`).get();
  assert.match(al.new_data, /\[omitted:/);
  assert.doesNotMatch(al.new_data, /AAAAA/);

  await assert.rejects(
    () =>
      runWrite(env, U_STAFF1, {
        op: 'insert',
        t: 'cash_outs',
        vals: { branch_id: 1, out_date: '2026-10-29', kind: 'advance', person: 'ก', amount: 100, paid_from: 'bank', settled_ym: '2026-10' },
      }),
    /ไม่มีสิทธิ์/,
  );
  await assert.rejects(
    () =>
      runWrite(env, U_STAFF1, {
        op: 'insert',
        t: 'cash_outs',
        vals: { branch_id: 1, out_date: '2026-10-29', kind: 'owner', person: 'เจ้าของ', amount: 100, paid_from: 'drawer', drawer_staff: '' },
      }),
    /เจ้าของลิ้นชัก/,
  );
  await assert.rejects(
    () =>
      runWrite(env, U_STAFF1, {
        op: 'insert',
        t: 'remits',
        vals: { branch_id: 1, remit_date: '2026-10-29', kind: 'tax', payee: 'ขนส่ง', amount: 100, method: 'drawer', drawer_staff: '' },
      }),
    /เจ้าของลิ้นชัก/,
  );
});

test('P1: multi-staff cash close allows 2nd staff in same branch, blocks duplicate for same staff', async () => {
  const env = makeEnv();
  const c1 = await runWrite(env, U_STAFF1, {
    op: 'insert',
    t: 'cash_closes',
    vals: { branch_id: 1, close_date: '2026-10-29', staff_name: 'พนักงาน 1', counted_cash: 0 },
    ret: '*',
  });
  assert.equal(c1.length, 1);
  const c2 = await runWrite(env, U_STAFF2, {
    op: 'insert',
    t: 'cash_closes',
    vals: { branch_id: 1, close_date: '2026-10-29', staff_name: 'พนักงาน 2', counted_cash: 0 },
    ret: '*',
  });
  assert.equal(c2.length, 1);
  await assert.rejects(
    () =>
      runWrite(env, U_STAFF1, {
        op: 'insert',
        t: 'cash_closes',
        vals: { branch_id: 1, close_date: '2026-10-29', staff_name: 'พนักงาน 1', counted_cash: 0 },
      }),
    /วันนี้ปิดยอดไปแล้ว/,
  );
});

test('P1: bill_files enforces bill branch ownership and only removes matching files_pending entry', async () => {
  const env = makeEnv();
  const b = await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-bf-1',
      branch_id: 1,
      cust: { first_name: 'สมศรี' },
      veh: { plate: 'กค 555', province: 'นราธิวาส' },
      bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200, files_pending: ['เล่มรถ.jpg', 'สลิปโอน.jpg'] },
      pays: [],
    },
  });
  await assert.rejects(
    () =>
      runWrite(env, U_STAFF2B, {
        op: 'insert',
        t: 'bill_files',
        vals: { bill_id: b.id, branch_id: 2, kind: 'image', path: '2/x.jpg', file_name: 'x.jpg' },
      }),
    /ไม่มีสิทธิ์/,
  );
  await runWrite(env, U_STAFF1, {
    op: 'insert',
    t: 'bill_files',
    vals: { bill_id: b.id, branch_id: 1, kind: 'image', path: '1/other.jpg', file_name: 'รูปอื่นๆ.jpg' },
  });
  let fp = JSON.parse(env.db.prepare('select files_pending from bills where id=?').get(b.id).files_pending);
  assert.deepEqual(fp, ['เล่มรถ.jpg', 'สลิปโอน.jpg']);

  await runWrite(env, U_STAFF1, {
    op: 'insert',
    t: 'bill_files',
    vals: { bill_id: b.id, branch_id: 1, kind: 'image', path: '1/slip.jpg', file_name: 'สลิปโอน.jpg' },
  });
  fp = JSON.parse(env.db.prepare('select files_pending from bills where id=?').get(b.id).files_pending);
  assert.deepEqual(fp, ['เล่มรถ.jpg']);
});

test('P1: create_bill validates total, preserves existing vehicle fields, and guards queue duplicate', async () => {
  const env = makeEnv();
  await assert.rejects(
    () =>
      RPC.create_bill(env, U_STAFF1, {
        p: {
          client_key: 'k-bad-tot',
          branch_id: 1,
          cust: { first_name: 'ทดสอบ' },
          veh: { plate: 'กก 1', province: 'นราธิวาส' },
          bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 150 },
        },
      }),
    /ไม่ตรงกับผลรวมรายการ/,
  );

  await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-veh-1',
      branch_id: 1,
      cust: { first_name: 'สมชาย' },
      veh: { plate: 'กง 999', province: 'นราธิวาส', chassis_no: 'CH12345', tax_exp: '2027-05-01', prb_exp: '2027-06-01', cc: 1500 },
      bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
    },
  });
  await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-veh-2',
      branch_id: 1,
      cust: { first_name: 'สมชาย' },
      veh: { plate: 'กง 999', province: 'นราธิวาส', chassis_no: '', tax_exp: null, prb_exp: null, cc: null },
      bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
    },
  });
  const veh = env.db.prepare(`select chassis_no,tax_exp,prb_exp,cc from vehicles where plate='กง 999'`).get();
  assert.equal(veh.chassis_no, 'CH12345');
  assert.equal(veh.tax_exp, '2027-05-01');
  assert.equal(veh.prb_exp, '2027-06-01');
  assert.equal(veh.cc, 1500);

  // ขายภาษี + พ.ร.บ. แล้ว วันสิ้นอายุเลื่อนไปอีกปี (พ.ร.บ. ที่ยังไม่หมดต่อจากวันเดิม)
  await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-veh-3',
      branch_id: 1,
      cust: { first_name: 'สมชาย' },
      veh: { plate: 'กง 999', province: 'นราธิวาส' },
      bill: { items: [['ค่าภาษีรถ', 600], ['พ.ร.บ.', 646]], discount: 0, total: 1246 },
    },
  });
  const rolled = env.db.prepare(`select tax_exp,prb_exp from vehicles where plate='กง 999'`).get();
  assert.equal(rolled.tax_exp, '2028-05-01');
  assert.equal(rolled.prb_exp, '2028-06-01');
  // พ.ร.บ. ที่หมดไปแล้ว เริ่มนับจากวันซื้อ
  await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-veh-4',
      branch_id: 1,
      cust: { first_name: 'สมศรี' },
      veh: { plate: 'กง 998', province: 'นราธิวาส', prb_exp: '2020-01-01' },
      bill: { items: [['พ.ร.บ.', 646]], discount: 0, total: 646 },
    },
  });
  const fresh = env.db.prepare(`select tax_exp,prb_exp from vehicles where plate='กง 998'`).get();
  assert.equal(fresh.tax_exp, null);
  const y1 = new Date(Date.now() + 7 * 3600e3);
  y1.setUTCFullYear(y1.getUTCFullYear() + 1);
  assert.equal(fresh.prb_exp, y1.toISOString().slice(0, 10));

  const qid = env.db.prepare(`insert into insp_queue (branch_id,plate,province,cust_name) values (1,'กจ 111','นราธิวาส','สมหญิง')`).run().lastInsertRowid;
  await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-q-1',
      branch_id: 1,
      queue_id: qid,
      cust: { first_name: 'สมหญิง' },
      veh: { plate: 'กจ 111', province: 'นราธิวาส' },
      bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
    },
  });
  await assert.rejects(
    () =>
      RPC.create_bill(env, U_STAFF1, {
        p: {
          client_key: 'k-q-2',
          branch_id: 1,
          queue_id: qid,
          cust: { first_name: 'สมหญิง' },
          veh: { plate: 'กจ 111', province: 'นราธิวาส' },
          bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
        },
      }),
    /คิวนี้เปิดบิลไปแล้ว/,
  );
});

test('P1/P2: decide_bill_action refund attribution + reject guard, and decide_exp_request reject', async () => {
  const env = makeEnv();
  const b = await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-ref-1',
      branch_id: 1,
      cust: { first_name: 'สมปอง' },
      veh: { plate: 'กฉ 777', province: 'นราธิวาส' },
      bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
      pays: [{ amount: 200, method: 'เงินสด', by_name: 'พนักงาน 1' }],
    },
  });
  const req1 = await RPC.request_bill_action(env, U_STAFF1, {
    p_bill: b.id,
    p_kind: 'refund',
    p_amount: 50,
    p_method: 'เงินสด',
    p_reason: 'คิดเกิน',
  });
  await RPC.decide_bill_action(env, U_HEAD1, { p_id: req1.id, p_approve: true, p_note: 'อนุมัติ' });
  const refPay = env.db.prepare(`select by_name,verified_by from payments where bill_id=? and kind='refund'`).get(b.id);
  assert.equal(refPay.by_name, 'พนักงาน 1');
  assert.equal(refPay.verified_by, 'หัวหน้า 1');

  const er = await runWrite(env, U_STAFF1, {
    op: 'insert',
    t: 'exp_requests',
    vals: { branch_id: 1, category: 'อื่นๆ', amount: 100, note: 'ซื้อของ', req_by: 'พนักงาน 1' },
    ret: '*',
  });
  const res = await RPC.decide_exp_request(env, U_HEAD1, { p_id: er[0].id, p_approve: false, p_paid_from: '', p_note: 'ไม่ผ่าน' });
  assert.equal(res.status, 'rejected');
});

test('P1: files.ts enforces bucket/path, HMAC-SHA256, and nosniff (both direct & via Hono HTTP)', async () => {
  const env = makeEnv();
  await env.FILES.put('bill-files/1/test.png', new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/png' } });
  await env.FILES.put('backups/secret.json', '{"a":1}', { httpMetadata: { contentType: 'application/json' } });

  const signed = await signUrl(env, 'bill-files', '1/test.png', 'https://example.test');
  const res = await app.fetch(new Request(signed), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

  // Tampered signature rejected via HTTP
  const badRes = await app.fetch(new Request(signed.replace(/s=[0-9a-f]+/, 's=' + '0'.repeat(32))), env);
  assert.equal(badRes.status, 403);

  // Non-whitelisted bucket ('backups') rejected even with valid signature
  const backupSigned = await signUrl(env, 'backups', 'secret.json', 'https://example.test');
  await assert.rejects(() => files(env, null, new Request(backupSigned), 'get/backups/secret.json'), /ไม่พบไฟล์/);
});

test('P1/P2: /api/ping?full=1 requires owner and /api/auth/logout requires POST', async () => {
  const env = makeEnv();
  const r0 = await app.fetch(new Request('https://example.test/api/ping'), env);
  assert.equal(r0.status, 200);
  assert.equal(r0.headers.get('cache-control'), 'no-store');
  const p0 = await r0.json();
  assert.equal(p0.via, 'siam-api');
  assert.equal(p0.db_ms.length, 5);

  const r1 = await app.fetch(new Request('https://example.test/api/ping?full=1'), env);
  assert.equal(r1.status, 403);
  const r2 = await app.fetch(new Request('https://example.test/api/auth/logout', { method: 'GET' }), env);
  assert.equal(r2.status, 404);
});

test('P1: LINE webhook prevents hijacking an already-linked customer (via Hono HTTP)', async () => {
  const env = makeEnv();
  const secret = '0123456789abcdef0123456789abcdef';
  env.db.prepare(`insert into secrets (name,value) values ('line_channel_secret',?),('line_token','dummy-token')`).run(secret);
  env.db.prepare(`insert into customers (id,first_name,line_code,line_user_id) values (1,'ลูกค้าเดิม','123456','U_ORIG_USER')`).run();

  const body = JSON.stringify({
    events: [{ type: 'message', source: { type: 'user', userId: 'U_ATTACKER' }, message: { type: 'text', text: '123456' }, replyToken: 'rt' }],
  });
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(body)))));

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 200 });
  try {
    const res = await app.fetch(
      new Request('https://example.test/api/line-webhook', { method: 'POST', headers: { 'x-line-signature': sig }, body }),
      env,
    );
    assert.equal(res.status, 200);
  } finally {
    globalThis.fetch = origFetch;
  }
  const cust = env.db.prepare('select line_user_id from customers where id=1').get();
  assert.equal(cust.line_user_id, 'U_ORIG_USER');
});

test('P1: sendReminders is retry-safe (failed push does not record line_reminders)', async () => {
  const env = makeEnv();
  env.db.prepare(`insert into secrets (name,value) values ('line_token','dummy-token')`).run();
  env.db.prepare(`insert into customers (id,first_name,line_user_id) values (1,'สมหมาย','U_TEST_1')`).run();
  env.db.prepare(`insert into vehicles (id,customer_id,plate,province,tax_exp) values (1,1,'กต 888','นราธิวาส','2026-11-05')`).run();

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('rate limited', { status: 429 });
  try {
    const n = await sendReminders(env, '2026-10-29');
    assert.equal(n, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
  const rem = env.db.prepare('select * from line_reminders').all();
  assert.equal(rem.length, 0);
});

test('P1: makeBackup excludes audit_log, preserves avatar_path; restore_backup handles bill_no > 9999', async () => {
  const env = makeEnv();
  const id = await RPC.backup_now(env, U_OWNER);
  const snap = await RPC.backup_get(env, U_OWNER, { p_id: id });
  assert.deepEqual(snap.skipped, ['audit_log']);
  assert.equal('audit_log' in snap.data, false);
  const head = snap.data.staff.find((x) => x.user_id === 'u-head1');
  assert.equal(head.avatar_path, 'u-head1/av.webp');

  const env2 = makeEnv();
  await RPC.restore_backup(env2, U_OWNER, {
    p: {
      app: 'siam-service-backup',
      data: {
        bills: [
          {
            id: 500,
            branch_id: 1,
            bill_no: 'A-6910005',
            bill_at: '2026-10-29T05:00:00.000Z',
            snapshot: {},
            items: [['ค่าตรวจสภาพ', 200]],
            ins_premium: 0,
            discount: 0,
            total: 200,
            status: 'open',
          },
        ],
      },
    },
  });
  const ctr = env2.db.prepare('select last_no from bill_counters where branch_id=1 and be_year=2569').get();
  assert.equal(ctr.last_no, 10005);
});

test('E2E HTTP: auth login -> me -> /api/q -> /api/rpc/create_bill -> /api/changes -> logout -> cron', async () => {
  const env = makeEnv();
  const pwHash = await hashPw('secret123');
  env.db.prepare(`update staff set pw_hash=? where user_id='u-owner'`).run(pwHash);
  env.db.prepare(`insert into secrets (name,value) values ('cron_key','my-cron-secret')`).run();

  // 1. Login
  const loginRes = await app.fetch(
    new Request('https://example.test/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'secret123', remember: true }),
    }),
    env,
  );
  assert.equal(loginRes.status, 200);
  const { token, user } = await loginRes.json();
  assert.equal(user.id, 'u-owner');
  assert.ok(token.length > 20);
  const authHeader = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };

  // 2. /api/auth/me
  const meRes = await app.fetch(new Request('https://example.test/api/auth/me', { headers: authHeader }), env);
  assert.deepEqual(await meRes.json(), { user: { id: 'u-owner' } });

  // 3. /api/ping?full=1 as owner succeeds
  const pingFull = await app.fetch(new Request('https://example.test/api/ping?full=1', { headers: authHeader }), env);
  assert.equal(pingFull.status, 200);
  assert.equal(typeof (await pingFull.json()).owner_ms, 'number');

  // 4. /api/rpc/create_bill
  const rpcRes = await app.fetch(
    new Request('https://example.test/api/rpc/create_bill', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        p: {
          client_key: 'http-bill-1',
          branch_id: 1,
          cust: { first_name: 'ลูกค้า HTTP' },
          veh: { plate: 'ขก 100', province: 'นราธิวาส' },
          bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
          pays: [{ amount: 200, method: 'เงินสด' }],
        },
      }),
    }),
    env,
  );
  assert.equal(rpcRes.status, 200);
  const { data: billData } = await rpcRes.json();
  assert.ok(billData.id > 0);
  assert.match(billData.bill_no, /^A-\d{6}$/);

  // 5. /api/q select with embed
  const qRes = await app.fetch(
    new Request('https://example.test/api/q', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ op: 'select', t: 'bills', sel: '*,payments(*)', f: [['id', 'eq', billData.id]] }),
    }),
    env,
  );
  assert.equal(qRes.status, 200);
  const { data: rows } = await qRes.json();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].payments.length, 1);

  // 6. /api/changes
  const chRes = await app.fetch(new Request('https://example.test/api/changes?since=0', { headers: authHeader }), env);
  assert.equal(chRes.status, 200);
  const chData = await chRes.json();
  assert.ok(chData.seq > 0);

  // 7. /api/cron auth check
  const cronBad = await app.fetch(new Request('https://example.test/api/cron'), env);
  assert.equal(cronBad.status, 403);
  const cronOk = await app.fetch(new Request('https://example.test/api/cron', { headers: { 'x-cron-key': 'my-cron-secret' } }), env);
  assert.equal(cronOk.status, 200);
  assert.equal((await cronOk.json()).ok, true);

  // 8. Logout invalidates session
  const outRes = await app.fetch(new Request('https://example.test/api/auth/logout', { method: 'POST', headers: authHeader }), env);
  assert.equal(outRes.status, 200);
  const meAfter = await app.fetch(new Request('https://example.test/api/auth/me', { headers: authHeader }), env);
  assert.deepEqual(await meAfter.json(), { user: null });

  // 9. scheduled() export works
  let waited = null;
  worker.scheduled({}, env, { waitUntil(p) { waited = p; } });
  assert.ok(waited);
  await waited;
});

test('SMS: every branch sees which cars were already texted, without numbers or messages', async () => {
  const env = makeEnv();
  env.db.prepare(`insert into sms_sent (branch_id,vehicle_id,kind,msisdn,message,ok) values (1,7,'reg','+66812345678','ข้อความ',1),(1,8,'reg','+66812345678','ข้อความ',0)`).run();
  const rows = await RPC.sms_recent(env, U_STAFF2B, {});
  assert.deepEqual(rows.map((r) => [r.vehicle_id, r.kind]), [[7, 'reg']]);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['kind', 'sent_at', 'vehicle_id']);
});

test('SMS: only the owner can read the key status or change the keys, and keys are masked', async () => {
  const env = makeEnv();
  await assert.rejects(() => RPC.set_sms_secrets(env, U_HEAD1, { p_key: 'abcdefgh1234', p_secret: '' }));
  await assert.rejects(() => RPC.sms_secret_status(env, U_STAFF1, {}));
  await RPC.set_sms_secrets(env, U_OWNER, { p_key: 'abcdefgh1234', p_secret: 'zyxwvuts9876' });
  const st = JSON.stringify(await RPC.sms_secret_status(env, U_OWNER, {}));
  assert.ok(st.includes('1234') && !st.includes('abcdefgh') && !st.includes('zyxwvuts'));
});

test('owner_overview: live drawer figures name staff who have not closed and show money moved after closing', async () => {
  const env = makeEnv();
  const day = '2026-12-20';
  const at = '2026-12-20T05:00:00.000Z';
  const ins = (sql, ...a) => env.db.prepare(sql).run(...a);
  ins(`insert into bills (id,branch_id,bill_no,bill_at,items,total,snapshot) values (901,1,'T-901',?,'[]',5000,'{}')`, at);
  const pay = (amount, method, by, verified = 1, kind = 'pay') =>
    ins(`insert into payments (bill_id,branch_id,paid_at,amount,method,by_name,verified,kind) values (901,1,?,?,?,?,?,?)`, at, amount, method, by, verified, kind);
  pay(1000, 'เงินสด', 'พนักงาน 1');
  pay(100, 'เงินสด', 'พนักงาน 1', 1, 'refund');
  pay(700, 'โอน', 'พนักงาน 2');
  pay(300, 'โอน', 'พนักงาน 3', 0);
  await runWrite(env, U_OWNER, { op: 'insert', t: 'cash_closes', vals: { branch_id: 1, close_date: day, staff_name: 'พนักงาน 1', float_cash: 500, counted_cash: 1340, note: 'ทอนผิด' } });
  ins(`insert into expenses (branch_id,exp_date,amount,paid_from,drawer_staff) values (1,?,50,'drawer','หัวหน้า 1')`, day);
  const res = await RPC.owner_overview(env, U_OWNER, { p_day: day, p_pass: [] });
  const c = res.branches.find((b) => b.id === 1).close;
  const live = Object.fromEntries(c.live.map((x) => [x.staff, [x.cash, x.other, x.out]]));
  assert.deepEqual(live, { 'พนักงาน 1': [900, 0, 0], 'พนักงาน 2': [0, 700, 0], 'หัวหน้า 1': [0, 0, 50] });
  assert.equal(c.rows[0].diff, -60);
  assert.ok(c.rows[0].at);
  await assert.rejects(() => RPC.owner_overview(env, U_HEAD1, { p_day: day, p_pass: [] }));
});

test('money_report: day, month and year figures agree with owner_overview and use Thai dates', async () => {
  const env = makeEnv();
  const ins = (sql, ...a) => env.db.prepare(sql).run(...a);
  const bill = (id, br, at, total, items = [], status = 'paid', refund = 0) =>
    ins(`insert into bills (id,branch_id,bill_no,bill_at,items,total,refund_total,status,snapshot) values (?,?,?,?,?,?,?,?,'{}')`, id, br, 'R-' + id, at, JSON.stringify(items), total, refund, status);
  bill(801, 1, '2026-12-19T17:30:00.000Z', 1000, [['พ.ร.บ.', 645], ['ค่าตรวจสภาพ', 355]]); // 20 ธ.ค. เวลาไทย
  bill(802, 1, '2026-12-20T05:00:00.000Z', 500, [], 'paid', 100);
  bill(803, 1, '2026-12-20T06:00:00.000Z', 9999, [], 'void');
  bill(804, 2, '2026-12-20T06:00:00.000Z', 200);
  bill(805, 1, '2025-12-31T18:00:00.000Z', 70); // 1 ม.ค. 2026 เวลาไทย
  ins(`insert into expenses (branch_id,exp_date,amount,paid_from) values (1,'2026-12-20',50,'drawer')`);
  ins(`insert into expenses (branch_id,exp_date,amount,paid_from) values (1,'2025-03-02',30,'bank')`);
  const get = (unit, from, to, branch = null) =>
    RPC.money_report(env, U_OWNER, { p_unit: unit, p_from: from, p_to: to, p_branch: branch, p_pass: ['พ.ร.บ.'] });

  const day = await get('day', '2026-12-01', '2026-12-31', 1);
  assert.deepEqual(day.rows, [{ k: '2026-12-20', bills: 2, total: 1400, pass: 645, expense: 50 }]);
  assert.equal(day.first, '2025-03-02');
  const mtd = (await RPC.owner_overview(env, U_OWNER, { p_day: '2026-12-31', p_pass: ['พ.ร.บ.'] })).branches.find((b) => b.id === 1).mtd;
  assert.deepEqual([mtd.bills, mtd.total, mtd.pass, mtd.expense], [2, 1400, 645, 50]);

  assert.equal((await get('day', '2026-12-01', '2026-12-31')).rows[0].total, 1600);
  assert.deepEqual((await get('month', '2026-01-01', '2026-12-31', 1)).rows.map((r) => [r.k, r.total]), [['2026-01', 70], ['2026-12', 1400]]);
  assert.deepEqual((await get('year', '2000-01-01', '2026-12-31', 1)).rows.map((r) => [r.k, r.total, r.expense]), [['2025', 0, 30], ['2026', 1470, 50]]);

  await assert.rejects(() => RPC.money_report(env, U_HEAD1, { p_unit: 'day', p_from: '2026-12-01', p_to: '2026-12-31' }));
  await assert.rejects(() => get('week', '2026-12-01', '2026-12-31'));
  await assert.rejects(() => get('day', 'x', '2026-12-31'));
});

test('backup covers sms_sent/line_reminders and restore adds back only missing rows', async () => {
  const env = makeEnv();
  env.db.prepare(`insert into sms_sent (branch_id,vehicle_id,kind,msisdn,message,ok) values (1,null,'tax','0811111111','ทดสอบ',1)`).run();
  env.db.prepare(`insert into line_reminders (vehicle_id,kind,exp_date,days) values (1,'tax','2026-12-31',7)`).run();
  env.db.prepare(`insert into expenses (id,branch_id,exp_date,category,amount) values (1,1,'2026-12-01','ค่าไฟฟ้า',3000),(2,1,'2026-12-02','ค่าน้ำ',400)`).run();
  const snap = await RPC.backup_get(env, U_OWNER, { p_id: await RPC.backup_now(env, U_OWNER) });
  assert.equal(snap.data.sms_sent.length, 1);
  assert.equal(snap.data.line_reminders.length, 1);

  env.db.prepare('delete from expenses where id=2').run();
  env.db.prepare(`update expenses set amount=9999 where id=1`).run();
  const r = await RPC.restore_backup(env, U_OWNER, { p: { app: 'siam-service-backup', ...snap } });
  assert.equal(r.inserted.expenses, 1);
  // แถวที่มีอยู่แล้วไม่ถูกเขียนทับ
  assert.equal(env.db.prepare('select amount from expenses where id=1').get().amount, 9999);
  assert.equal(env.db.prepare('select count(*) n from expenses').get().n, 2);
  const again = await RPC.restore_backup(env, U_OWNER, { p: { app: 'siam-service-backup', ...snap } });
  assert.equal(again.total, 0);
  await assert.rejects(() => RPC.restore_backup(env, U_HEAD1, { p: { app: 'siam-service-backup', ...snap } }), /เจ้าของ/);
});

test('expense_breakdown: by category vs previous period, branch filter, owner only', async () => {
  const env = makeEnv();
  env.db.prepare(`insert into expenses (branch_id,exp_date,category,amount,photo) values
    (1,'2026-12-05','ค่าไฟฟ้า',3000,'data:image/png;base64,AA'),(2,'2026-12-06','ค่าไฟฟ้า',1000,''),(1,'2026-12-31','ค่าน้ำ',400,''),
    (1,'2026-11-05','ค่าไฟฟ้า',2500,''),(1,'2026-11-30','ค่าเช่า',5000,''),(1,'2027-01-01','ค่าน้ำ',999,'')`).run();
  const args = { p_from: '2026-12-01', p_to: '2026-12-31', p_pfrom: '2026-11-01', p_pto: '2026-11-30', p_branch: null };
  const r = await RPC.expense_breakdown(env, U_OWNER, args);
  const by = Object.fromEntries(r.cats.map((c) => [c.category, c]));
  assert.deepEqual([by['ค่าไฟฟ้า'].amt, by['ค่าไฟฟ้า'].prev, by['ค่าไฟฟ้า'].n], [4000, 2500, 2]);
  assert.deepEqual([by['ค่าน้ำ'].amt, by['ค่าน้ำ'].prev], [400, 0]);
  assert.deepEqual([by['ค่าเช่า'].amt, by['ค่าเช่า'].prev], [0, 5000]);
  assert.equal(r.items.length, 3);
  assert.equal(r.items.some((i) => 'photo' in i), false);
  assert.equal(r.items.find((i) => i.amount === 3000).has_photo, true);
  const b2 = await RPC.expense_breakdown(env, U_OWNER, { ...args, p_branch: 2 });
  assert.equal(b2.items.length, 1);
  const noPrev = await RPC.expense_breakdown(env, U_OWNER, { ...args, p_pfrom: null, p_pto: null });
  assert.equal(noPrev.has_prev, false);
  await assert.rejects(() => RPC.expense_breakdown(env, U_HEAD1, args), /เจ้าของ/);
  await assert.rejects(() => RPC.expense_breakdown(env, U_OWNER, { ...args, p_from: 'x' }), /ไม่ถูกต้อง/);
});

test('money_alerts: void, discount, refund, cash mismatch', async () => {
  const env = makeEnv();
  const mk = (k, disc = 0) =>
    RPC.create_bill(env, U_STAFF1, {
      p: {
        client_key: k,
        branch_id: 1,
        cust: { first_name: 'สมชาย' },
        veh: { plate: 'กข ' + k, province: 'นราธิวาส', car_type: 'รย.1' },
        bill: { items: [['ค่าตรวจสภาพ', 500]], discount: disc, total: 500 - disc },
        pays: [{ amount: 500 - disc, method: 'เงินสด' }],
      },
    });
  const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
  const a = await mk('a1', 100);
  const v = await mk('v1');
  const f = await mk('f1');
  const rv = await RPC.request_bill_action(env, U_STAFF1, { p_bill: v.id, p_kind: 'void', p_reason: 'เปิดซ้ำ' });
  await RPC.decide_bill_action(env, U_HEAD1, { p_id: rv.id, p_approve: true });
  const rf = await RPC.request_bill_action(env, U_STAFF1, { p_bill: f.id, p_kind: 'refund', p_amount: 150, p_reason: 'คืนบางส่วน' });
  await RPC.decide_bill_action(env, U_OWNER, { p_id: rf.id, p_approve: true });
  env.db.prepare(`insert into cash_closes (branch_id,close_date,staff_name,cash,float_cash,cash_out,counted_cash) values
    (1,?,'พนักงาน 1',1000,500,200,1250),(1,?,'พนักงาน 2',800,0,0,800),(1,?,'พนักงาน 3',800,0,0,null)`).run(today, today, today);

  const r = await RPC.money_alerts(env, U_OWNER, { p_from: today, p_to: today, p_branch: null });
  assert.equal(r.voids.length, 1);
  assert.equal(r.voids[0].refunded, 500);
  assert.equal(r.voids[0].reason, 'เปิดซ้ำ');
  assert.equal(r.discounts.length, 1);
  assert.equal(r.discounts[0].id, a.id);
  assert.equal(r.discounts[0].gross, 500);
  // คืนเงินจากการยกเลิกบิล แสดงในรายการยกเลิกแล้ว ไม่นับซ้ำ
  assert.equal(r.refunds.length, 1);
  assert.equal(r.refunds[0].amt, 150);
  assert.equal(r.cash.length, 1);
  assert.equal(r.cash[0].amt, -50);
  const other = await RPC.money_alerts(env, U_OWNER, { p_from: today, p_to: today, p_branch: 2 });
  assert.equal(other.voids.length + other.discounts.length + other.refunds.length + other.cash.length, 0);
  await assert.rejects(() => RPC.money_alerts(env, U_HEAD1, { p_from: today, p_to: today }), /เจ้าของ/);
});

test('ins_commission: premiums and companies per bill, void excluded, owner only', async () => {
  const env = makeEnv();
  const mk = (k, items, snap) =>
    RPC.create_bill(env, U_STAFF1, {
      p: {
        client_key: k,
        branch_id: 1,
        cust: { first_name: 'สมชาย' },
        veh: { plate: 'คม ' + k, province: 'นราธิวาส', car_type: 'รย.1', prb_company: 'กลาง' },
        bill: { items, discount: 0, total: items.reduce((s, x) => s + x[1], 0), snapshot: snap },
        pays: [],
      },
    });
  await mk('c1', [['ค่าตรวจสภาพ', 200], ['พ.ร.บ.', 646], ['ประกันภาคสมัครใจ', 9000]], { prbCo: 'วิริยะ', insCo: 'เมืองไทย' });
  await mk('c2', [['พ.ร.บ.', 323]], {});
  await mk('c3', [['ค่าตรวจสภาพ', 200]], {});
  const v = await mk('c4', [['พ.ร.บ.', 646]], { prbCo: 'วิริยะ' });
  env.db.prepare(`update bills set status='void' where id=?`).run(v.id);
  const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
  const r = await RPC.ins_commission(env, U_OWNER, { p_from: today, p_to: today, p_branch: null });
  assert.equal(r.rows.length, 2);
  const a = r.rows.find((x) => x.prb === 646);
  assert.deepEqual([a.prb_co, a.ins_co, a.ins], ['วิริยะ', 'เมืองไทย', 9000]);
  // บิลที่ไม่ได้เก็บชื่อบริษัทไว้ ใช้ชื่อบริษัท พ.ร.บ. ของรถ
  assert.equal(r.rows.find((x) => x.prb === 323).prb_co, 'กลาง');
  await assert.rejects(() => RPC.ins_commission(env, U_HEAD1, { p_from: today, p_to: today }), /เจ้าของ/);
});

test('books: income split, balances, owed remits, debt and daily check', async () => {
  const env = makeEnv();
  const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
  const mk = (k, items, pays) =>
    RPC.create_bill(env, U_STAFF1, {
      p: {
        client_key: k,
        branch_id: 1,
        cust: { first_name: 'สมชาย' },
        veh: { plate: 'บช ' + k, province: 'นราธิวาส', car_type: 'รย.1' },
        bill: { items, discount: 0, total: items.reduce((s, x) => s + x[1], 0), snapshot: { plate: 'บช ' + k, name: 'สมชาย' } },
        pays,
      },
    });
  await mk('b1', [['ค่าภาษีรถ', 1500], ['ค่าตรวจสภาพ', 200], ['พ.ร.บ.', 646]], [{ amount: 2346, method: 'เงินสด' }]);
  await mk('b2', [['ค่าตรวจสภาพ', 200]], []);
  const ins = (sql, ...a) => env.db.prepare(sql).run(...a);
  ins(`insert into expenses (branch_id,exp_date,category,amount,paid_from) values (1,?,'ค่าไฟฟ้า',100,'drawer')`, today);
  ins(`insert into remits (branch_id,remit_date,kind,amount,method) values (1,?,'tax',1000,'bank')`, today);
  ins(`insert into cash_outs (branch_id,out_date,kind,amount,paid_from) values (1,?,'bank',500,'drawer')`, today);
  const r = await RPC.books(env, U_OWNER, {
    p_from: today, p_to: today, p_pfrom: '2000-01-01', p_pto: '2000-01-31', p_branch: null, p_pass: ['ค่าภาษีรถ', 'พ.ร.บ.'],
  });
  const item = (l) => r.items.find((x) => x.label === l)?.amt;
  assert.deepEqual([item('ค่าภาษีรถ'), item('ค่าตรวจสภาพ'), item('พ.ร.บ.')], [1500, 400, 646]);
  assert.equal(r.bills.n, 2);
  assert.equal(r.exps[0].amt, 100);
  assert.equal(r.pays.find((p) => p.method === 'เงินสด').per, 2346);
  assert.deepEqual(r.passIn.map((p) => p.label).sort(), ['ค่าภาษีรถ', 'พ.ร.บ.'].sort());
  assert.equal(r.remits[0].upto, 1000);
  assert.equal(r.debtSum.n, 1);
  assert.equal(r.debtSum.amt, 200);
  assert.equal(r.recv[0].amt, 2346);
  assert.equal(r.ledger.length, 5);
  // หน้าจอขอแบบไม่เอาสมุดรายการ ตัวเลขอื่นต้องเหมือนเดิม
  const lite = await RPC.books(env, U_OWNER, {
    p_from: today, p_to: today, p_pfrom: '2000-01-01', p_pto: '2000-01-31', p_branch: null, p_pass: ['ค่าภาษีรถ', 'พ.ร.บ.'], p_ledger: false,
  });
  assert.equal(lite.ledger.length, 0);
  assert.deepEqual(lite.items, r.items);
  assert.deepEqual(lite.debtSum, r.debtSum);
  await assert.rejects(() => RPC.books(env, U_HEAD1, { p_from: today, p_to: today, p_pfrom: today, p_pto: today }), /เจ้าของ/);
  await assert.rejects(() => RPC.books(env, U_OWNER, { p_from: 'x', p_to: today, p_pfrom: today, p_pto: today }), /ช่วงเวลา/);
});

test('acct role: read-only books and reports, no writes, created via create_staff', async () => {
  const env = makeEnv();
  const id = await RPC.create_staff(env, U_OWNER, { p_username: 'acct1', p_password: '123456', p_full_name: 'บัญชี', p_role: 'acct' });
  const row = env.db.prepare('select role,perm,branch_id from staff where user_id=?').get(id);
  assert.deepEqual([row.role, row.perm, row.branch_id != null], ['staff', 'acct', true]);
  const U_ACCT = { uid: id, username: 'acct1', name: 'บัญชี', role: 'acct', branch: null };
  const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
  await RPC.books(env, U_ACCT, { p_from: today, p_to: today, p_pfrom: today, p_pto: today, p_branch: null, p_pass: [] });
  await RPC.money_report(env, U_ACCT, { p_unit: 'day', p_from: today, p_to: today, p_branch: null, p_pass: [] });
  await assert.rejects(() => RPC.owner_overview(env, U_ACCT, { p_day: today, p_pass: [] }), /เจ้าของ/);
  await assert.rejects(
    () => RPC.create_bill(env, U_ACCT, { p: { client_key: 'x', branch_id: 1, cust: {}, veh: { plate: 'ก 1' }, bill: { items: [], total: 0 }, pays: [] } }),
  );
  await assert.rejects(() => runWrite(env, U_ACCT, { op: 'insert', t: 'remits', vals: { branch_id: 1, remit_date: today, amount: 1 } }), /ไม่มีสิทธิ์/);
  await assert.rejects(() => runWrite(env, U_ACCT, { op: 'insert', t: 'customers', vals: { first_name: 'x' } }), /ไม่มีสิทธิ์/);
  env.db.prepare(`insert into expenses (branch_id,exp_date,amount) values (2,?,10)`).run(today);
  const ex = await runSelect(env, U_ACCT, { t: 'expenses', sel: 'id' });
  assert.equal(ex.length, 1);
  const st = await runSelect(env, U_ACCT, { t: 'staff', sel: 'user_id' });
  assert.deepEqual(st.map((x) => x.user_id), [id]);
});

test('migration v2 adds staff.perm to an existing v1 database', async () => {
  const env = makeEnv();
  env.db.exec('alter table staff drop column perm');
  env.db.exec('alter table remits drop column comm_deduct');
  env.db.exec('drop table if exists ins_installments');
  for (const c of ['vendor', 'receipt_no', 'wht_rate', 'wht_amount']) env.db.exec(`alter table expenses drop column ${c}`);
  env.db.prepare(`update secrets set value='1' where name='schema_v'`).run();
  resetMigrate();
  await migrate(env);
  const staffCols = env.db.prepare('pragma table_info(staff)').all().map((c) => c.name);
  const remitCols = env.db.prepare('pragma table_info(remits)').all().map((c) => c.name);
  assert.ok(staffCols.includes('perm'));
  assert.ok(remitCols.includes('comm_deduct'));
});

test('migration v3 adds remits.comm_deduct to an existing v2 database', async () => {
  const env = makeEnv();
  env.db.exec('alter table remits drop column comm_deduct');
  env.db.exec('drop table if exists ins_installments');
  for (const c of ['vendor', 'receipt_no', 'wht_rate', 'wht_amount']) env.db.exec(`alter table expenses drop column ${c}`);
  env.db.prepare(`update secrets set value='2' where name='schema_v'`).run();
  resetMigrate();
  await migrate(env);
  const cols = env.db.prepare('pragma table_info(remits)').all().map((c) => c.name);
  assert.ok(cols.includes('comm_deduct'));
  assert.equal(env.db.prepare(`select value from secrets where name='schema_v'`).get().value, String(VERSION));
});

test('books: open_date filters upto accumulators (Bangkok day boundary) and returns open_date', async () => {
  const env = makeEnv();
  const ins = (sql, ...a) => env.db.prepare(sql).run(...a);
  // Bill & payment before open_date (2026-10-31 23:30 Bangkok = 2026-10-31T16:30:00.000Z)
  ins(`insert into bills (id,branch_id,bill_no,bill_at,items,total,snapshot) values (701,1,'OD-1','2026-10-31T16:30:00.000Z','[["ค่าตรวจสภาพ",1000]]',1000,'{}')`);
  ins(`insert into payments (bill_id,branch_id,paid_at,amount,method,verified) values (701,1,'2026-10-31T16:30:00.000Z',1000,'เงินสด',1)`);
  // Payment on open_date (2026-11-01 00:30 Bangkok = 2026-10-31T17:30:00.000Z)
  ins(`insert into bills (id,branch_id,bill_no,bill_at,items,total,snapshot) values (702,1,'OD-2','2026-10-31T17:30:00.000Z','[["ค่าตรวจสภาพ",400]]',400,'{}')`);
  ins(`insert into payments (bill_id,branch_id,paid_at,amount,method,verified) values (702,1,'2026-10-31T17:30:00.000Z',400,'เงินสด',1)`);
  // Expenses, remits, cash_outs before and on/after open_date
  ins(`insert into expenses (branch_id,exp_date,category,amount,paid_from) values (1,'2026-10-31','ค่าน้ำ',200,'drawer'),(1,'2026-11-05','ค่าน้ำ',80,'drawer')`);
  ins(`insert into remits (branch_id,remit_date,kind,amount,method) values (1,'2026-10-31','tax',300,'bank'),(1,'2026-11-06','tax',120,'bank')`);
  ins(`insert into cash_outs (branch_id,out_date,kind,amount,paid_from) values (1,'2026-10-31','owner',500,'drawer'),(1,'2026-11-07','owner',150,'drawer')`);

  const args = { p_from: '2026-11-01', p_to: '2026-11-30', p_pfrom: '2026-10-01', p_pto: '2026-10-31', p_branch: 1, p_pass: [] };

  // Without open_date: upto includes October rows
  const noOd = await RPC.books(env, U_OWNER, args);
  assert.equal(noOd.open_date, null);
  assert.equal(noOd.pays.find((p) => p.method === 'เงินสด').upto, 1400);
  assert.equal(noOd.expPaid.find((e) => e.src === 'drawer').upto, 280);
  assert.equal(noOd.remits.find((r) => r.kind === 'tax').upto, 420);
  assert.equal(noOd.outs.find((o) => o.kind === 'owner').upto, 650);

  // With open_date = 2026-11-01: upto excludes October rows, keeps Nov rows
  ins(`insert into app_settings (key,value) values ('main',?) on conflict(key) do update set value=excluded.value`, JSON.stringify({ books: { open_date: '2026-11-01', open: { '1': { cash: 5000, bank: 10000 } } } }));
  const withOd = await RPC.books(env, U_OWNER, args);
  assert.equal(withOd.open_date, '2026-11-01');
  assert.equal(withOd.pays.find((p) => p.method === 'เงินสด').upto, 400);
  assert.equal(withOd.expPaid.find((e) => e.src === 'drawer').upto, 80);
  assert.equal(withOd.remits.find((r) => r.kind === 'tax').upto, 120);
  assert.equal(withOd.outs.find((o) => o.kind === 'owner').upto, 150);
  // settleUp on remits still reflects full cumulative settlement across all time
  assert.equal(withOd.remits.find((r) => r.kind === 'tax').settleUp, 420);
});

test('books: historical debt ignores payments received after period end t1', async () => {
  const env = makeEnv();
  const ins = (sql, ...a) => env.db.prepare(sql).run(...a);
  // Bill created in October, paid in full in November
  ins(`insert into bills (id,branch_id,bill_no,bill_at,items,total,status,snapshot) values (710,1,'HD-1','2026-10-15T05:00:00.000Z','[["ค่าตรวจสภาพ",600]]',600,'paid','{"plate":"กด 1","name":"สมชาย"}')`);
  ins(`insert into payments (bill_id,branch_id,paid_at,amount,method,verified) values (710,1,'2026-11-02T05:00:00.000Z',600,'เงินสด',1)`);

  // October statement must still show 600 receivable as of Oct 31
  const oct = await RPC.books(env, U_OWNER, {
    p_from: '2026-10-01', p_to: '2026-10-31', p_pfrom: '2026-09-01', p_pto: '2026-09-30', p_branch: 1, p_pass: [],
  });
  assert.equal(oct.debtSum.n, 1);
  assert.equal(oct.debtSum.amt, 600);
  assert.equal(oct.debt.length, 1);
  assert.equal(oct.debt[0].paid, 0);

  // November statement shows 0 receivable because paid in November
  const nov = await RPC.books(env, U_OWNER, {
    p_from: '2026-11-01', p_to: '2026-11-30', p_pfrom: '2026-10-01', p_pto: '2026-10-31', p_branch: 1, p_pass: [],
  });
  assert.equal(nov.debtSum.n, 0);
  assert.equal(nov.debtSum.amt, 0);
});

test('books: remits.comm_deduct adds to settleUp/settleIn without changing cash/bank upto/per', async () => {
  const env = makeEnv();
  // Insert via runWrite to verify db.ts accepts comm_deduct column
  await runWrite(env, U_HEAD1, {
    op: 'insert',
    t: 'remits',
    vals: { branch_id: 1, remit_date: '2026-11-10', kind: 'prb', payee: 'วิริยะ', amount: 550, comm_deduct: 96, method: 'bank' },
  });
  await runWrite(env, U_HEAD1, {
    op: 'insert',
    t: 'remits',
    vals: { branch_id: 1, remit_date: '2026-10-10', kind: 'prb', payee: 'วิริยะ', amount: 500, comm_deduct: 100, method: 'bank' },
  });
  const r = await RPC.books(env, U_OWNER, {
    p_from: '2026-11-01', p_to: '2026-11-30', p_pfrom: '2026-10-01', p_pto: '2026-10-31', p_branch: 1, p_pass: ['พ.ร.บ.'],
  });
  const prb = r.remits.find((x) => x.kind === 'prb' && x.src === 'bank');
  assert.equal(prb.upto, 1050);
  assert.equal(prb.per, 550);
  assert.equal(prb.settleUp, 1246);
  assert.equal(prb.settleIn, 646);
});

test('books: ledger emits both cash-out and bank-in legs for cash_outs.kind=bank', async () => {
  const env = makeEnv();
  env.db.prepare(`insert into cash_outs (branch_id,out_date,kind,person,amount,paid_from,note) values
    (1,'2026-11-15','bank','พนักงาน 1',2500,'drawer','ฝากเข้ากสิกร'),
    (1,'2026-11-16','owner','เจ้าของ',1000,'drawer','เบิกใช้')`).run();
  const r = await RPC.books(env, U_OWNER, {
    p_from: '2026-11-01', p_to: '2026-11-30', p_pfrom: '2026-10-01', p_pto: '2026-10-31', p_branch: 1, p_pass: [], p_ledger: true,
  });
  const bankOut = r.ledger.find((l) => l.chan === 'drawer' && l.outt === 2500);
  const bankIn = r.ledger.find((l) => l.chan === 'bank' && l.inn === 2500);
  assert.ok(bankOut, 'missing cash outflow leg for bank deposit');
  assert.equal(bankOut.inn, 0);
  assert.match(bankOut.type, /นำฝากธนาคาร/);
  assert.ok(bankIn, 'missing bank inflow leg for bank deposit');
  assert.equal(bankIn.outt, 0);
  assert.match(bankIn.type, /นำฝากธนาคาร/);
  // Non-bank cash_out emits only single outflow leg
  assert.equal(r.ledger.filter((l) => l.outt === 1000 || l.inn === 1000).length, 1);
});

test('edit_bill: pick_date changes only when sent', async () => {
  const env = makeEnv();
  const b = await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'pk1', branch_id: 1, cust: { first_name: 'นัด' }, veh: { plate: 'นด 1', province: 'นราธิวาส', car_type: 'รย.1' },
      bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200, pick_date: '2026-12-28', snapshot: {} }, pays: [],
    },
  });
  const pd = () => env.db.prepare('select pick_date from bills where id=?').get(b.id).pick_date;
  assert.equal(pd(), '2026-12-28');
  await RPC.edit_bill(env, U_HEAD1, { p: { bill_id: b.id, what: 'หมายเหตุ', note: 'x' } });
  assert.equal(pd(), '2026-12-28');
  await RPC.edit_bill(env, U_HEAD1, { p: { bill_id: b.id, what: 'วันนัดรับ', pick_date: '2027-01-04' } });
  assert.equal(pd(), '2027-01-04');
  await RPC.edit_bill(env, U_HEAD1, { p: { bill_id: b.id, what: 'วันนัดรับ', pick_date: null } });
  assert.equal(pd(), null);
});

test('expiry: void puts tax/prb dates back; fix_expiry rolls old sales once', async () => {
  const env = makeEnv();
  const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
  const plusDays = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);
  const taxOld = plusDays(30);
  const b = await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'exp-1',
      branch_id: 1,
      cust: { first_name: 'สมชาย' },
      veh: { plate: 'ขข 1', province: 'นราธิวาส', tax_exp: taxOld, prb_exp: plusDays(10) },
      bill: { items: [['ค่าภาษีรถ', 600], ['พ.ร.บ.', 646]], discount: 0, total: 1246 },
      pays: [{ amount: 1246, method: 'เงินสด' }],
    },
  });
  const veh = () => env.db.prepare(`select tax_exp,prb_exp from vehicles where plate='ขข 1'`).get();
  const y = (iso, n) => `${+iso.slice(0, 4) + n}${iso.slice(4)}`;
  assert.equal(veh().tax_exp, y(taxOld, 1));
  // หน้าเจ้าของ: ขายหลังมีระบบเลื่อนวันแล้ว ไม่ต้องเลื่อนซ้ำ
  assert.equal((await RPC.fix_expiry(env, U_OWNER, { p_apply: false })).n, 0);
  const rv = await RPC.request_bill_action(env, U_STAFF1, { p_bill: b.id, p_kind: 'void', p_reason: 'เปิดผิด' });
  await RPC.decide_bill_action(env, U_HEAD1, { p_id: rv.id, p_approve: true });
  assert.deepEqual({ ...veh() }, { tax_exp: taxOld, prb_exp: plusDays(10) });

  // เปิดบิลซ้ำแล้วยกเลิกใบหลัง: ใบแรกยังต่อภาษีให้อยู่ วันต้องไม่เลื่อนกลับ · เงินคืนออกจากลิ้นชักที่เลือก
  const mk = (k) => RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: k,
      branch_id: 1,
      cust: { first_name: 'สมชาย' },
      veh: { plate: 'ขข 1', province: 'นราธิวาส', tax_exp: taxOld },
      bill: { items: [['ค่าภาษีรถ', 600]], discount: 0, total: 600 },
      pays: [{ amount: 600, method: 'เงินสด' }],
    },
  });
  await mk('exp-1a');
  const dup = await mk('exp-1b');
  assert.equal(veh().tax_exp, y(taxOld, 1));
  const rd = await RPC.request_bill_action(env, U_STAFF1, { p_bill: dup.id, p_kind: 'void', p_reason: 'บิลซ้ำ' });
  await RPC.decide_bill_action(env, U_HEAD1, { p_id: rd.id, p_approve: true, p_drawer: 'คนอื่น' });
  assert.equal(veh().tax_exp, y(taxOld, 1));
  assert.equal(env.db.prepare(`select by_name from payments where bill_id=? and kind='refund'`).get(dup.id).by_name, 'คนอื่น');

  // บิลเก่า (ก่อนมีระบบเลื่อนวัน): วันยังเป็นของเดิม
  await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'exp-2',
      branch_id: 1,
      cust: { first_name: 'สมศรี' },
      veh: { plate: 'ขข 2', province: 'นราธิวาส' },
      bill: { items: [['ค่าภาษีรถ', 600]], discount: 0, total: 600 },
    },
  });
  env.db.prepare(`update vehicles set tax_exp=? where plate='ขข 2'`).run(plusDays(20));
  await assert.rejects(() => RPC.fix_expiry(env, U_HEAD1, { p_apply: false }), /เจ้าของ/);
  const pre = await RPC.fix_expiry(env, U_OWNER, { p_apply: false });
  assert.equal(pre.n, 1);
  assert.equal(pre.list[0].plate, 'ขข 2 นราธิวาส');
  await RPC.fix_expiry(env, U_OWNER, { p_apply: true });
  assert.equal(env.db.prepare(`select tax_exp from vehicles where plate='ขข 2'`).get().tax_exp, y(plusDays(20), 1));
  assert.equal((await RPC.fix_expiry(env, U_OWNER, { p_apply: false })).n, 0);
});

test('P0 cash close controls: own-drawer only for staff, note required on short/over, drawer expense requires drawer_staff', async () => {
  const env = makeEnv();
  const day = '2026-12-21';
  const at = '2026-12-21T05:00:00.000Z';
  env.db.prepare(`insert into bills (id,branch_id,bill_no,bill_at,items,total,snapshot) values (950,1,'C-950',?,'[]',1000,'{}')`).run(at);
  env.db.prepare(`insert into payments (bill_id,branch_id,paid_at,amount,method,by_name,verified,kind) values (950,1,?,1000,'เงินสด','พนักงาน 1',1,'pay')`).run(at);

  // a) staff cannot close another staff member's drawer; head/owner can
  await assert.rejects(
    () =>
      runWrite(env, U_STAFF1, {
        op: 'insert',
        t: 'cash_closes',
        vals: { branch_id: 1, close_date: day, staff_name: 'พนักงาน 2', counted_cash: 0 },
      }),
    /พนักงานปิดยอดได้เฉพาะลิ้นชักของตัวเองเท่านั้น/,
  );
  const headClose = await runWrite(env, U_HEAD1, {
    op: 'insert',
    t: 'cash_closes',
    vals: { branch_id: 1, close_date: day, staff_name: 'พนักงาน 2', counted_cash: 0 },
    ret: '*',
  });
  assert.equal(headClose.length, 1);

  // b) short or over cash without note is rejected; succeeds with note
  await assert.rejects(
    () =>
      runWrite(env, U_STAFF1, {
        op: 'insert',
        t: 'cash_closes',
        vals: { branch_id: 1, close_date: day, staff_name: 'พนักงาน 1', float_cash: 500, counted_cash: 1450, note: '   ' },
      }),
    /ยอดเงินสดไม่ตรง กรุณากรอกหมายเหตุแจ้งสาเหตุก่อนปิดยอด/,
  );
  await assert.rejects(
    () =>
      runWrite(env, U_OWNER, {
        op: 'insert',
        t: 'cash_closes',
        vals: { branch_id: 1, close_date: day, staff_name: 'พนักงาน 1', float_cash: 500, counted_cash: 1550, note: '' },
      }),
    /ยอดเงินสดไม่ตรง กรุณากรอกหมายเหตุแจ้งสาเหตุก่อนปิดยอด/,
  );
  const okClose = await runWrite(env, U_STAFF1, {
    op: 'insert',
    t: 'cash_closes',
    vals: { branch_id: 1, close_date: day, staff_name: 'พนักงาน 1', float_cash: 500, counted_cash: 1450, note: 'ทอนเกิน' },
    ret: '*',
  });
  assert.equal(okClose.length, 1);
  assert.equal(okClose[0].note, 'ทอนเกิน');

  // owner can also close/update another staff's drawer when note is provided
  const ownerClose = await runWrite(env, U_OWNER, {
    op: 'insert',
    t: 'cash_closes',
    vals: { branch_id: 1, close_date: '2026-12-22', staff_name: 'พนักงาน 1', counted_cash: 0 },
    ret: '*',
  });
  assert.equal(ownerClose.length, 1);

  // c) drawer expense without drawer_staff is rejected; with drawer_staff succeeds
  await assert.rejects(
    () =>
      runWrite(env, U_HEAD1, {
        op: 'insert',
        t: 'expenses',
        vals: { branch_id: 1, exp_date: day, category: 'ค่าน้ำ', amount: 50, paid_from: 'drawer', drawer_staff: '  ' },
      }),
    /กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก/,
  );
  const okExp = await runWrite(env, U_HEAD1, {
    op: 'insert',
    t: 'expenses',
    vals: { branch_id: 1, exp_date: day, category: 'ค่าน้ำ', amount: 50, paid_from: 'drawer', drawer_staff: 'พนักงาน 1' },
    ret: '*',
  });
  assert.equal(okExp.length, 1);
});

test('P0 owner_overview: todo.unclosed flags past date when only 1 of 2 staff closed their drawer', async () => {
  const env = makeEnv();
  const pastDay = '2026-12-19';
  const today = '2026-12-20';
  const pastAt = '2026-12-19T05:00:00.000Z';
  const ins = (sql, ...a) => env.db.prepare(sql).run(...a);
  ins(`insert into bills (id,branch_id,bill_no,bill_at,items,total,snapshot) values (960,1,'U-960',?,'[]',1000,'{}')`, pastAt);
  ins(`insert into payments (bill_id,branch_id,paid_at,amount,method,by_name,verified,kind) values (960,1,?,600,'เงินสด','พนักงาน 1',1,'pay')`, pastAt);
  ins(`insert into payments (bill_id,branch_id,paid_at,amount,method,by_name,verified,kind) values (960,1,?,400,'โอน','พนักงาน 2',1,'pay')`, pastAt);

  // Staff 1 closes their drawer, Staff 2 has not -> pastDay must still be flagged as unclosed
  await runWrite(env, U_STAFF1, {
    op: 'insert',
    t: 'cash_closes',
    vals: { branch_id: 1, close_date: pastDay, staff_name: 'พนักงาน 1', counted_cash: 600 },
  });
  let ov = await RPC.owner_overview(env, U_OWNER, { p_day: today, p_pass: [] });
  assert.ok(ov.branches.find((b) => b.id === 1).todo.unclosed.includes(pastDay));

  // Once Staff 2 also closes their drawer -> pastDay is no longer unclosed
  await runWrite(env, U_STAFF2, {
    op: 'insert',
    t: 'cash_closes',
    vals: { branch_id: 1, close_date: pastDay, staff_name: 'พนักงาน 2', counted_cash: 0 },
  });
  ov = await RPC.owner_overview(env, U_OWNER, { p_day: today, p_pass: [] });
  assert.equal(ov.branches.find((b) => b.id === 1).todo.unclosed.includes(pastDay), false);
});

test('audit_log: readable only by owner, blocked for staff/head/acct, and strips pw_hash on staff changes', async () => {
  const env = makeEnv();

  // Trigger a normal staff update via runWrite
  await runWrite(env, U_OWNER, {
    op: 'update',
    t: 'staff',
    f: [['user_id', 'eq', 'u-staff1']],
    vals: { full_name: 'พนักงาน 1 แก้ไข' },
    ret: '*',
  });

  // Directly invoke auditLog with pw_hash present on insert and update to verify defensive stripping
  await auditLog(env, U_OWNER, 'staff', 'insert', null, {
    user_id: 'u-temp',
    username: 'tempuser',
    full_name: 'ชั่วคราว',
    role: 'staff',
    branch_id: 1,
    pw_hash: 'pbkdf2$100000$secretSalt$secretHashInsert',
  });
  await auditLog(
    env,
    U_OWNER,
    'staff',
    'update',
    { user_id: 'u-temp', full_name: 'ชั่วคราว', pw_hash: 'pbkdf2$100000$old$oldHash' },
    { user_id: 'u-temp', full_name: 'ชั่วคราว 2', pw_hash: 'pbkdf2$100000$new$newHash' },
  );

  // Owner can read audit_log
  const ownerRows = await runSelect(env, U_OWNER, { t: 'audit_log', sel: '*', ord: [['at', false]] });
  assert.ok(ownerRows.length >= 3);

  // Non-owners (staff, head, acct) cannot read audit_log
  const staffRows = await runSelect(env, U_STAFF1, { t: 'audit_log', sel: '*' });
  const headRows = await runSelect(env, U_HEAD1, { t: 'audit_log', sel: '*' });
  const acctRows = await runSelect(env, { ...U_STAFF1, role: 'acct' }, { t: 'audit_log', sel: '*' });
  assert.equal(staffRows.length, 0);
  assert.equal(headRows.length, 0);
  assert.equal(acctRows.length, 0);

  // pw_hash must never appear in any audit_log row (decoded or raw DB)
  for (const row of ownerRows) {
    const oldData = row.old_data;
    const newData = row.new_data;
    if (oldData && typeof oldData === 'object') assert.equal('pw_hash' in oldData, false);
    if (newData && typeof newData === 'object') assert.equal('pw_hash' in newData, false);
  }
  const rawLogs = env.db.prepare(`select old_data, new_data from audit_log where tbl='staff'`).all();
  assert.ok(rawLogs.length >= 3);
  for (const r of rawLogs) {
    assert.doesNotMatch(String(r.old_data || ''), /pw_hash|secretHashInsert|oldHash|newHash/);
    assert.doesNotMatch(String(r.new_data || ''), /pw_hash|secretHashInsert|oldHash|newHash/);
  }
});

test('cross-device sync: writing cash_closes inserts a changes row', async () => {
  const env = makeEnv();
  const res = await runWrite(env, U_STAFF1, {
    op: 'insert',
    t: 'cash_closes',
    vals: { branch_id: 1, close_date: '2026-12-27', staff_name: 'พนักงาน 1', counted_cash: 0 },
    ret: '*',
  });
  assert.equal(res.length, 1);
  const ch = env.db
    .prepare(`select tbl, row_id, branch_id from changes where tbl='cash_closes' order by seq desc limit 1`)
    .get();
  assert.ok(ch);
  assert.equal(ch.tbl, 'cash_closes');
  assert.equal(ch.row_id, String(res[0].id));
  assert.equal(ch.branch_id, 1);
});

test('migration v4 adds cash_ins table, permissions, drawer_staff check, audit/sync, and backup/restore', async () => {
  const env = makeEnv();
  // Simulate upgrading from v3 -> v4+
  env.db.exec('drop table cash_ins');
  env.db.exec('drop table if exists ins_installments');
  for (const c of ['vendor', 'receipt_no', 'wht_rate', 'wht_amount']) env.db.exec(`alter table expenses drop column ${c}`);
  env.db.prepare(`update secrets set value='3' where name='schema_v'`).run();
  resetMigrate();
  await migrate(env);
  const cols = env.db.prepare('pragma table_info(cash_ins)').all().map((c) => c.name);
  assert.ok(cols.includes('in_date') && cols.includes('paid_to') && cols.includes('drawer_staff'));
  assert.equal(env.db.prepare(`select value from secrets where name='schema_v'`).get().value, String(VERSION));

  // Permissions: staff & acct cannot write; head can write own branch only
  await assert.rejects(
    () =>
      runWrite(env, U_STAFF1, {
        op: 'insert',
        t: 'cash_ins',
        vals: { branch_id: 1, in_date: '2026-11-10', kind: 'float', amount: 500, paid_to: 'drawer', drawer_staff: 'พนักงาน 1' },
      }),
    /ไม่มีสิทธิ์/,
  );
  await assert.rejects(
    () =>
      runWrite(env, U_HEAD1, {
        op: 'insert',
        t: 'cash_ins',
        vals: { branch_id: 2, in_date: '2026-11-10', kind: 'float', amount: 500, paid_to: 'drawer', drawer_staff: 'พนักงานสาขา 2' },
      }),
    /ไม่มีสิทธิ์/,
  );

  // drawer_staff required when paid_to === 'drawer'
  await assert.rejects(
    () =>
      runWrite(env, U_HEAD1, {
        op: 'insert',
        t: 'cash_ins',
        vals: { branch_id: 1, in_date: '2026-11-10', kind: 'float', amount: 500, paid_to: 'drawer', drawer_staff: '   ' },
      }),
    /กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก/,
  );

  // Valid drawer & bank inserts succeed, log to audit_log and changes
  const ci1 = await runWrite(env, U_HEAD1, {
    op: 'insert',
    t: 'cash_ins',
    vals: { branch_id: 1, in_date: '2026-11-10', kind: 'float', person: 'เจ้าของ', amount: 1000, paid_to: 'drawer', drawer_staff: 'พนักงาน 1', note: 'เงินทอน' },
    ret: '*',
  });
  assert.equal(ci1.length, 1);
  const ci2 = await runWrite(env, U_OWNER, {
    op: 'insert',
    t: 'cash_ins',
    vals: { branch_id: 2, in_date: '2026-11-11', kind: 'commission', person: 'วิริยะ', amount: 750, paid_to: 'bank', note: 'ค่าคอม' },
    ret: '*',
  });
  assert.equal(ci2.length, 1);

  const al = env.db.prepare(`select count(*) n from audit_log where tbl='cash_ins'`).get();
  assert.equal(al.n, 2);
  const ch = env.db.prepare(`select count(*) n from changes where tbl='cash_ins'`).get();
  assert.equal(ch.n, 2);

  // readScope: head1 sees only branch 1; owner sees both
  assert.equal((await runSelect(env, U_HEAD1, { t: 'cash_ins', sel: 'id' })).length, 1);
  assert.equal((await runSelect(env, U_OWNER, { t: 'cash_ins', sel: 'id' })).length, 2);

  // Backup and restore includes cash_ins
  const snap = await RPC.backup_get(env, U_OWNER, { p_id: await RPC.backup_now(env, U_OWNER) });
  assert.equal(snap.data.cash_ins.length, 2);
  env.db.prepare('delete from cash_ins').run();
  assert.equal(env.db.prepare('select count(*) n from cash_ins').get().n, 0);
  const restored = await RPC.restore_backup(env, U_OWNER, { p: { app: 'siam-service-backup', ...snap } });
  assert.equal(restored.inserted.cash_ins, 2);
  assert.equal(env.db.prepare('select count(*) n from cash_ins').get().n, 2);
});

test('Period Lock: blocks writes and bill edits/decisions in locked months, allows unlocked months', async () => {
  const env = makeEnv();
  const ins = (sql, ...a) => env.db.prepare(sql).run(...a);

  // Seed rows before locking: one in 2026-11 (will be locked), one in 2026-12 (unlocked)
  const expLocked = (await runWrite(env, U_OWNER, {
    op: 'insert', t: 'expenses', vals: { branch_id: 1, exp_date: '2026-11-15', category: 'ค่าน้ำ', amount: 100, paid_from: 'bank' }, ret: '*',
  }))[0];
  const expOpen = (await runWrite(env, U_OWNER, {
    op: 'insert', t: 'expenses', vals: { branch_id: 1, exp_date: '2026-12-05', category: 'ค่าน้ำ', amount: 120, paid_from: 'bank' }, ret: '*',
  }))[0];

  // Seed a bill in 2026-11 and a bill in 2026-12, each with a pending refund request
  ins(`insert into bills (id,branch_id,bill_no,bill_at,items,total,status,snapshot) values
    (981,1,'LK-1','2026-11-20T05:00:00.000Z','[["ค่าตรวจสภาพ",200]]',200,'paid','{}'),
    (982,1,'LK-2','2026-12-02T05:00:00.000Z','[["ค่าตรวจสภาพ",200]]',200,'paid','{}')`);
  ins(`insert into payments (bill_id,branch_id,paid_at,amount,method,by_name,verified,kind) values
    (981,1,'2026-11-20T05:00:00.000Z',200,'เงินสด','พนักงาน 1',1,'pay'),
    (982,1,'2026-12-02T05:00:00.000Z',200,'เงินสด','พนักงาน 1',1,'pay')`);
  const reqLocked = await RPC.request_bill_action(env, U_STAFF1, { p_bill: 981, p_kind: 'refund', p_amount: 50, p_method: 'เงินสด', p_reason: 'ผิด' });
  const reqOpen = await RPC.request_bill_action(env, U_STAFF1, { p_bill: 982, p_kind: 'refund', p_amount: 50, p_method: 'เงินสด', p_reason: 'ผิด' });

  // Lock accounting period up to 2026-11
  ins(`insert into app_settings (key,value) values ('main',?) on conflict(key) do update set value=excluded.value`, JSON.stringify({ books: { locked_until: '2026-11' } }));

  const lockErr = (e) => e.status === 403 && /งวดบัญชีเดือนนี้ถูกล็อกแล้ว/.test(e.message);

  // Blocked inserts across all 6 period-locked tables
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'insert', t: 'expenses', vals: { branch_id: 1, exp_date: '2026-11-30', category: 'ค่าน้ำ', amount: 50, paid_from: 'bank' } }), lockErr);
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'insert', t: 'remits', vals: { branch_id: 1, remit_date: '2026-10-01', kind: 'tax', amount: 100, method: 'bank' } }), lockErr);
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'insert', t: 'cash_outs', vals: { branch_id: 1, out_date: '2026-11-01', kind: 'owner', amount: 100, paid_from: 'bank' } }), lockErr);
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'insert', t: 'cash_ins', vals: { branch_id: 1, in_date: '2026-11-05', kind: 'owner', amount: 100, paid_to: 'bank' } }), lockErr);
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'insert', t: 'cash_closes', vals: { branch_id: 1, close_date: '2026-11-10', staff_name: 'พนักงาน 1', counted_cash: 0 } }), lockErr);

  // Blocked update & delete of existing locked row, and moving unlocked row into locked month
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'update', t: 'expenses', f: [['id', 'eq', expLocked.id]], vals: { amount: 200 } }), lockErr);
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'delete', t: 'expenses', f: [['id', 'eq', expLocked.id]] }), lockErr);
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'update', t: 'expenses', f: [['id', 'eq', expOpen.id]], vals: { exp_date: '2026-11-28' } }), lockErr);

  // Blocked edit_bill & decide_bill_action for locked bill
  await assert.rejects(() => RPC.edit_bill(env, U_OWNER, { p: { bill_id: 981, what: 'แก้', note: 'x' } }), lockErr);
  await assert.rejects(() => RPC.decide_bill_action(env, U_OWNER, { p_id: reqLocked.id, p_approve: true }), lockErr);

  // Unlocked month (2026-12) succeeds for tables and bill RPCs
  const ciOk = await runWrite(env, U_OWNER, { op: 'insert', t: 'cash_ins', vals: { branch_id: 1, in_date: '2026-12-01', kind: 'owner', amount: 300, paid_to: 'bank' }, ret: '*' });
  assert.equal(ciOk.length, 1);
  await RPC.edit_bill(env, U_OWNER, { p: { bill_id: 982, what: 'แก้', note: 'ok' } });
  const dec = await RPC.decide_bill_action(env, U_OWNER, { p_id: reqOpen.id, p_approve: true });
  assert.equal(dec.status, 'approved');
});

test('books: returns cashIns, passByCo, remitsByCo, locked_until, and cash_ins ledger rows', async () => {
  const env = makeEnv();
  const ins = (sql, ...a) => env.db.prepare(sql).run(...a);

  // Vehicles for fallback company lookup
  ins(`insert into vehicles (id,plate,province,prb_company,ins_company) values (1,'กก 1','นราธิวาส','กลาง','ทิพย')`);
  // Bills: Oct (before period) and Nov (in period), plus void bill (must be excluded)
  ins(`insert into bills (id,branch_id,bill_no,bill_at,vehicle_id,items,total,status,snapshot) values
    (991,1,'CO-1','2026-10-15T05:00:00.000Z',1,'[["พ.ร.บ.",646],["ประกันภาคสมัครใจ",5000]]',5646,'paid','{"prbCo":"วิริยะ","insCo":""}'),
    (992,1,'CO-2','2026-11-10T05:00:00.000Z',1,'[["พ.ร.บ.",323],["ประกันภาคสมัครใจ",8000]]',8323,'paid','{}'),
    (993,1,'CO-3','2026-11-12T05:00:00.000Z',null,'[["พ.ร.บ.",646]]',646,'paid','{}'),
    (994,1,'CO-4','2026-11-13T05:00:00.000Z',1,'[["พ.ร.บ.",999]]',999,'void','{"prbCo":"วิริยะ"}')`);

  // Remits with comm_deduct & empty payee fallback
  ins(`insert into remits (branch_id,remit_date,kind,payee,amount,comm_deduct,method) values
    (1,'2026-10-20','prb','วิริยะ',550,96,'bank'),
    (1,'2026-11-15','prb','กลาง',280,43,'bank'),
    (1,'2026-11-16','ins','  ',4000,500,'bank'),
    (1,'2026-11-16','tax','ขนส่ง',1000,0,'bank')`);

  // Cash ins before and on/after open_date (2026-11-01)
  ins(`insert into cash_ins (branch_id,in_date,kind,person,amount,paid_to,drawer_staff,note) values
    (1,'2026-10-25','float','เจ้าของ',500,'drawer','พนักงาน 1','เก่า'),
    (1,'2026-11-05','float','เจ้าของ',1000,'drawer','พนักงาน 1','ทอน'),
    (1,'2026-11-06','commission','วิริยะ',250,'bank','','คอม')`);

  ins(`insert into app_settings (key,value) values ('main',?) on conflict(key) do update set value=excluded.value`,
    JSON.stringify({ books: { open_date: '2026-11-01', locked_until: '2026-10' } }));

  const r = await RPC.books(env, U_OWNER, {
    p_from: '2026-11-01', p_to: '2026-11-30', p_pfrom: '2026-10-01', p_pto: '2026-10-31', p_branch: 1, p_pass: ['พ.ร.บ.', 'ประกันภาคสมัครใจ'], p_ledger: true,
  });

  assert.equal(r.locked_until, '2026-10');

  // cashIns respects open_date for upto
  const ciFloat = r.cashIns.find((x) => x.kind === 'float' && x.src === 'drawer');
  assert.deepEqual([ciFloat.upto, ciFloat.per], [1000, 1000]);
  const ciComm = r.cashIns.find((x) => x.kind === 'commission' && x.src === 'bank');
  assert.deepEqual([ciComm.upto, ciComm.per], [250, 250]);

  // cash_ins appears in ledger
  const ledFloat = r.ledger.find((l) => l.type === 'รับเงินอื่น: float');
  assert.ok(ledFloat);
  assert.deepEqual([ledFloat.inn, ledFloat.outt, ledFloat.chan], [1000, 0, 'drawer']);
  const ledComm = r.ledger.find((l) => l.type === 'รับเงินอื่น: commission');
  assert.ok(ledComm);
  assert.deepEqual([ledComm.inn, ledComm.outt, ledComm.chan], [250, 0, 'bank']);

  // passByCo: snapshot > vehicle > ไม่ระบุบริษัท, excludes void
  const pBy = (kind, co) => r.passByCo.find((x) => x.kind === kind && x.co === co);
  assert.deepEqual([pBy('prb', 'วิริยะ').upto, pBy('prb', 'วิริยะ').per], [646, 0]);
  assert.deepEqual([pBy('prb', 'กลาง').upto, pBy('prb', 'กลาง').per], [323, 323]);
  assert.deepEqual([pBy('prb', 'ไม่ระบุบริษัท').upto, pBy('prb', 'ไม่ระบุบริษัท').per], [646, 646]);
  assert.deepEqual([pBy('ins', 'ทิพย').upto, pBy('ins', 'ทิพย').per], [13000, 8000]);

  // remitsByCo: amount + comm_deduct, excludes tax, empty payee -> ไม่ระบุบริษัท
  const rBy = (kind, co) => r.remitsByCo.find((x) => x.kind === kind && x.co === co);
  assert.deepEqual([rBy('prb', 'วิริยะ').upto, rBy('prb', 'วิริยะ').per], [646, 0]);
  assert.deepEqual([rBy('prb', 'กลาง').upto, rBy('prb', 'กลาง').per], [323, 323]);
  assert.deepEqual([rBy('ins', 'ไม่ระบุบริษัท').upto, rBy('ins', 'ไม่ระบุบริษัท').per], [4500, 4500]);
  assert.equal(r.remitsByCo.some((x) => x.kind === 'tax'), false);
});

test('Migration v5: ins_installments table + permissions/audit/sync + expenses vendor/wht columns + backup/restore', async () => {
  assert.ok(VERSION >= 5);
  const env = makeEnv();

  // Simulate upgrading from v4 -> latest
  env.db.exec('drop table ins_installments');
  for (const c of ['vendor', 'receipt_no', 'wht_rate', 'wht_amount']) env.db.exec(`alter table expenses drop column ${c}`);
  env.db.prepare(`update secrets set value='4' where name='schema_v'`).run();
  resetMigrate();
  await migrate(env);
  assert.equal(env.db.prepare(`select value from secrets where name='schema_v'`).get().value, String(VERSION));

  // Verify expenses has vendor, receipt_no, wht_rate, wht_amount columns
  const expCols = env.db.prepare('pragma table_info(expenses)').all().map((c) => c.name);
  for (const c of ['vendor', 'receipt_no', 'wht_rate', 'wht_amount']) {
    assert.ok(expCols.includes(c), `missing expenses.${c}`);
  }

  // Verify ins_installments index exists
  const idx = env.db.prepare(`select name from sqlite_master where type='index' and name='ins_installments_branch_due'`).get();
  assert.ok(idx);

  // Create a bill for FK reference
  const b = await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-inst-1',
      branch_id: 1,
      cust: { first_name: 'สมชาย' },
      veh: { plate: 'กข 5555', province: 'นราธิวาส' },
      bill: { items: [['ประกันภาคสมัครใจ', 9000]], discount: 0, total: 9000 },
      pays: [],
    },
  });

  // Staff in branch 1 can insert & update ins_installments; other branch and delete by non-owner blocked
  const i1 = await runWrite(env, U_STAFF1, {
    op: 'insert',
    t: 'ins_installments',
    vals: { bill_id: b.id, branch_id: 1, inst_no: 1, due_date: '2026-12-01', amount: 3000, note: 'งวด 1' },
    ret: '*',
  });
  assert.equal(i1.length, 1);
  assert.equal(i1[0].status, 'pending');
  assert.equal(i1[0].paid_amount, 0);

  const i1u = await runWrite(env, U_STAFF1, {
    op: 'update',
    t: 'ins_installments',
    f: [['id', 'eq', i1[0].id]],
    vals: { paid_amount: 3000, status: 'paid', paid_at: '2026-12-01T05:00:00.000Z' },
    ret: '*',
  });
  assert.equal(i1u[0].status, 'paid');

  // Other branch staff cannot insert into branch 1 or delete
  await assert.rejects(
    () =>
      runWrite(env, U_STAFF2B, {
        op: 'insert',
        t: 'ins_installments',
        vals: { bill_id: b.id, branch_id: 1, inst_no: 2, due_date: '2027-01-01', amount: 3000 },
      }),
    /ไม่มีสิทธิ์/,
  );
  await assert.rejects(
    () => runWrite(env, U_STAFF1, { op: 'delete', t: 'ins_installments', f: [['id', 'eq', i1[0].id]] }),
    /ไม่มีสิทธิ์/,
  );

  // Audit log and sync changes recorded
  const al = env.db.prepare(`select count(*) n from audit_log where tbl='ins_installments'`).get();
  assert.equal(al.n, 2);
  const ch = env.db.prepare(`select count(*) n from changes where tbl='ins_installments'`).get();
  assert.equal(ch.n, 2);

  // Backup and restore includes ins_installments
  const snap = await RPC.backup_get(env, U_OWNER, { p_id: await RPC.backup_now(env, U_OWNER) });
  assert.equal(snap.data.ins_installments.length, 1);
  assert.equal(snap.data.ins_installments[0].amount, 3000);

  env.db.prepare('delete from ins_installments').run();
  assert.equal(env.db.prepare('select count(*) n from ins_installments').get().n, 0);
  const restored = await RPC.restore_backup(env, U_OWNER, { p: { app: 'siam-service-backup', ...snap } });
  assert.equal(restored.inserted.ins_installments, 1);
  assert.equal(env.db.prepare('select count(*) n from ins_installments').get().n, 1);
});

test('expense_breakdown: returns vendor, receipt_no, wht_rate, wht_amount', async () => {
  const env = makeEnv();
  await runWrite(env, U_HEAD1, {
    op: 'insert',
    t: 'expenses',
    vals: {
      branch_id: 1,
      exp_date: '2026-12-10',
      category: 'ค่าเช่า',
      amount: 10000,
      vendor: 'บจก. สยามพร็อพเพอร์ตี้',
      receipt_no: 'RC-2026-001',
      wht_rate: 5,
      wht_amount: 500,
      paid_from: 'bank',
    },
  });
  const r = await RPC.expense_breakdown(env, U_OWNER, {
    p_from: '2026-12-01',
    p_to: '2026-12-31',
    p_pfrom: null,
    p_pto: null,
    p_branch: 1,
  });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].vendor, 'บจก. สยามพร็อพเพอร์ตี้');
  assert.equal(r.items[0].receipt_no, 'RC-2026-001');
  assert.equal(r.items[0].wht_rate, 5);
  assert.equal(r.items[0].wht_amount, 500);
});

test('line_notify_pickup: handles unlinked customer, missing token, branch auth, and push result', async () => {
  const env = makeEnv();
  const bUnlinked = await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-ln-1',
      branch_id: 1,
      cust: { first_name: 'ลูกค้ายังไม่ผูก' },
      veh: { plate: 'กข 1111', province: 'นราธิวาส' },
      bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
      pays: [],
    },
  });

  // Unlinked customer returns clean error object
  const resUnlinked = await RPC.line_notify_pickup(env, U_STAFF1, {
    p_bill_id: bUnlinked.id,
    p_message: 'เอกสารเสร็จแล้วมารับได้ครับ',
  });
  assert.deepEqual(resUnlinked, { ok: false, error: 'ลูกค้ายังไม่ได้ผูก LINE OA' });

  // Other branch rejected
  await assert.rejects(
    () => RPC.line_notify_pickup(env, U_STAFF2B, { p_bill_id: bUnlinked.id, p_message: 'ทดสอบ' }),
    /ไม่มีสิทธิ์/,
  );

  // Link customer, but no line_token configured yet
  const custId = env.db.prepare('select customer_id from bills where id=?').get(bUnlinked.id).customer_id;
  env.db.prepare(`update customers set line_user_id='U1234567890abcdef1234567890abcdef' where id=?`).run(custId);
  const resNoToken = await RPC.line_notify_pickup(env, U_STAFF1, {
    p_bill_id: bUnlinked.id,
    p_message: 'เอกสารเสร็จแล้วครับ',
  });
  assert.deepEqual(resNoToken, { ok: false, error: 'ยังไม่ได้ตั้งค่า LINE Channel Access Token' });

  // Configure token and mock LINE push API
  env.db.prepare(`insert into secrets (name,value) values ('line_token','test-line-token')`).run();
  const origFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response('{}', { status: 200 });
  };
  try {
    const okRes = await RPC.line_notify_pickup(env, U_STAFF1, {
      p_bill_id: bUnlinked.id,
      p_message: 'ป้ายทะเบียนมาแล้วครับ',
    });
    assert.deepEqual(okRes, { ok: true });
    assert.equal(captured.url, 'https://api.line.me/v2/bot/message/push');
    assert.equal(captured.init.headers.authorization, 'Bearer test-line-token');
    assert.deepEqual(JSON.parse(captured.init.body), {
      to: 'U1234567890abcdef1234567890abcdef',
      messages: [{ type: 'text', text: 'ป้ายทะเบียนมาแล้วครับ' }],
    });

    globalThis.fetch = async () => new Response('bad', { status: 500 });
    const failRes = await RPC.line_notify_pickup(env, U_STAFF1, {
      p_bill_id: bUnlinked.id,
      p_message: 'ป้ายทะเบียนมาแล้วครับ',
    });
    assert.deepEqual(failRes, { ok: false, error: 'ส่ง LINE ไม่สำเร็จ (500)' });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Migration v6: quotes + renewal_logs tables, JSONC, permissions/audit/sync, and backup/restore', async () => {
  assert.equal(VERSION, 6);
  const env = makeEnv();

  // Simulate upgrading from v5 -> v6
  env.db.exec('drop table quotes');
  env.db.exec('drop table renewal_logs');
  env.db.prepare(`update secrets set value='5' where name='schema_v'`).run();
  resetMigrate();
  await migrate(env);
  assert.equal(env.db.prepare(`select value from secrets where name='schema_v'`).get().value, '6');

  // Verify indexes exist
  assert.ok(env.db.prepare(`select name from sqlite_master where type='index' and name='quotes_branch_at'`).get());
  assert.ok(env.db.prepare(`select name from sqlite_master where type='index' and name='renewal_logs_branch'`).get());

  // Seed customer & vehicle for FK references
  const cid = env.db.prepare(`insert into customers (first_name,tel) values ('สมชาย','0812345678')`).run().lastInsertRowid;
  const vid = env.db
    .prepare(`insert into vehicles (customer_id,plate,province,tax_exp) values (?,'กข 6000','นราธิวาส','2026-12-31')`)
    .run(cid).lastInsertRowid;

  // Insert & update quote (checks JSONC decode/encode + branch write permission)
  const q1 = await runWrite(env, U_STAFF1, {
    op: 'insert',
    t: 'quotes',
    vals: {
      branch_id: 1,
      quote_no: 'Q-690001',
      customer_id: Number(cid),
      vehicle_id: Number(vid),
      snapshot: { plate: 'กข 6000', cust: 'สมชาย' },
      plans: [{ tier: 'ชั้น 1', company: 'วิริยะ', price: 15000 }],
      note: 'เสนอ 3 แผน',
      by_name: 'พนักงาน 1',
    },
    ret: '*',
  });
  assert.equal(q1.length, 1);
  assert.equal(q1[0].status, 'draft');
  assert.deepEqual(q1[0].snapshot, { plate: 'กข 6000', cust: 'สมชาย' });
  assert.deepEqual(q1[0].plans, [{ tier: 'ชั้น 1', company: 'วิริยะ', price: 15000 }]);

  const q1u = await runWrite(env, U_STAFF1, {
    op: 'update',
    t: 'quotes',
    f: [['id', 'eq', q1[0].id]],
    vals: { status: 'sent', note: 'ส่งให้ลูกค้าแล้ว' },
    ret: '*',
  });
  assert.equal(q1u[0].status, 'sent');

  // Insert & upsert renewal_logs
  const r1 = await runWrite(env, U_STAFF1, {
    op: 'upsert',
    t: 'renewal_logs',
    conflict: 'vehicle_id,kind,exp_date',
    vals: {
      branch_id: 1,
      vehicle_id: Number(vid),
      kind: 'tax',
      exp_date: '2026-12-31',
      status: 'called',
      note: 'โทรแจ้งแล้ว',
      next_follow: '2026-12-20',
      by_name: 'พนักงาน 1',
    },
    ret: '*',
  });
  assert.equal(r1.length, 1);
  assert.equal(r1[0].status, 'called');

  const r1u = await runWrite(env, U_STAFF1, {
    op: 'upsert',
    t: 'renewal_logs',
    conflict: 'vehicle_id,kind,exp_date',
    vals: {
      branch_id: 1,
      vehicle_id: Number(vid),
      kind: 'tax',
      exp_date: '2026-12-31',
      status: 'promised',
      note: 'นัดเข้ามาวันศุกร์',
      by_name: 'พนักงาน 1',
    },
    ret: '*',
  });
  assert.equal(r1u[0].id, r1[0].id);
  assert.equal(r1u[0].status, 'promised');

  // Other branch blocked; non-owner delete blocked
  await assert.rejects(
    () => runWrite(env, U_STAFF2B, { op: 'insert', t: 'quotes', vals: { branch_id: 1, quote_no: 'Q-2' } }),
    /ไม่มีสิทธิ์/,
  );
  await assert.rejects(
    () => runWrite(env, U_STAFF1, { op: 'delete', t: 'quotes', f: [['id', 'eq', q1[0].id]] }),
    /ไม่มีสิทธิ์/,
  );
  await assert.rejects(
    () => runWrite(env, U_STAFF2B, { op: 'insert', t: 'renewal_logs', vals: { branch_id: 1, vehicle_id: Number(vid), kind: 'prb', exp_date: '2026-12-31' } }),
    /ไม่มีสิทธิ์/,
  );
  await assert.rejects(
    () => runWrite(env, U_STAFF1, { op: 'delete', t: 'renewal_logs', f: [['id', 'eq', r1[0].id]] }),
    /ไม่มีสิทธิ์/,
  );

  // Audit log & sync changes recorded
  assert.equal(env.db.prepare(`select count(*) n from audit_log where tbl='quotes'`).get().n, 2);
  assert.equal(env.db.prepare(`select count(*) n from changes where tbl='quotes'`).get().n, 2);
  assert.equal(env.db.prepare(`select count(*) n from audit_log where tbl='renewal_logs'`).get().n, 2);
  assert.equal(env.db.prepare(`select count(*) n from changes where tbl='renewal_logs'`).get().n, 2);

  // Backup and restore includes both quotes and renewal_logs
  const snap = await RPC.backup_get(env, U_OWNER, { p_id: await RPC.backup_now(env, U_OWNER) });
  assert.equal(snap.data.quotes.length, 1);
  assert.deepEqual(snap.data.quotes[0].plans, [{ tier: 'ชั้น 1', company: 'วิริยะ', price: 15000 }]);
  assert.equal(snap.data.renewal_logs.length, 1);
  assert.equal(snap.data.renewal_logs[0].status, 'promised');

  env.db.prepare('delete from quotes').run();
  env.db.prepare('delete from renewal_logs').run();
  const restored = await RPC.restore_backup(env, U_OWNER, { p: { app: 'siam-service-backup', ...snap } });
  assert.equal(restored.inserted.quotes, 1);
  assert.equal(restored.inserted.renewal_logs, 1);
  const qAfter = await runSelect(env, U_STAFF1, { t: 'quotes', sel: '*' });
  assert.deepEqual(qAfter[0].snapshot, { plate: 'กข 6000', cust: 'สมชาย' });
  assert.deepEqual(qAfter[0].plans, [{ tier: 'ชั้น 1', company: 'วิริยะ', price: 15000 }]);
});

test('Owner LINE anomaly alerts: discount, approved void/refund, short cash close, disabled & missing-secret safety', async () => {
  const env = makeEnv();
  const origFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body), auth: init.headers.authorization });
    return new Response('{}', { status: 200 });
  };

  try {
    // 1. Missing token/to -> safely no-op without throwing or calling fetch
    assert.equal(await pushOwnerAlert(env, 'ทดสอบไม่มีรหัส'), false);
    assert.equal(sent.length, 0);

    // Configure LINE secrets (multiple recipients)
    env.db
      .prepare(`insert into secrets (name,value) values ('line_token','owner-tok'),('line_to','U11111111111111111111111111111111,U22222222222222222222222222222222')`)
      .run();

    // 2. create_bill: discount below default 100 -> no alert; >= 100 -> alert
    await RPC.create_bill(env, U_STAFF1, {
      p: {
        client_key: 'k-al-low',
        branch_id: 1,
        cust: { first_name: 'ลูกค้า1' },
        veh: { plate: 'กก 101', province: 'นราธิวาส' },
        bill: { items: [['ค่าตรวจสภาพ', 500]], discount: 50, total: 450 },
        pays: [{ amount: 450, method: 'เงินสด' }],
      },
    });
    assert.equal(sent.length, 0);

    const bHigh = await RPC.create_bill(env, U_STAFF1, {
      p: {
        client_key: 'k-al-high',
        branch_id: 1,
        cust: { first_name: 'ลูกค้า2' },
        veh: { plate: 'กก 102', province: 'นราธิวาส' },
        bill: { items: [['ค่าตรวจสภาพ', 500]], discount: 150, total: 350 },
        pays: [{ amount: 350, method: 'เงินสด', by_name: 'พนักงาน 1' }],
      },
    });
    assert.equal(sent.length, 2);
    assert.match(sent[0].body.messages[0].text, /แจ้งเตือนส่วนลด/);
    assert.match(sent[0].body.messages[0].text, new RegExp(bHigh.bill_no));
    assert.match(sent[0].body.messages[0].text, /150\.00/);
    assert.match(sent[0].body.messages[0].text, /พนักงาน 1/);

    // 3. decide_bill_action: rejected -> no alert; approved void -> alert
    sent.length = 0;
    const reqRej = await RPC.request_bill_action(env, U_STAFF1, {
      p_bill: bHigh.id,
      p_kind: 'refund',
      p_amount: 100,
      p_method: 'เงินสด',
      p_reason: 'ขอคืนผิด',
    });
    await RPC.decide_bill_action(env, U_HEAD1, { p_id: reqRej.id, p_approve: false, p_note: 'ไม่ให้' });
    assert.equal(sent.length, 0);

    const reqVoid = await RPC.request_bill_action(env, U_STAFF1, {
      p_bill: bHigh.id,
      p_kind: 'void',
      p_reason: 'เปิดบิลซ้ำ',
    });
    await RPC.decide_bill_action(env, U_HEAD1, { p_id: reqVoid.id, p_approve: true });
    assert.equal(sent.length, 2);
    assert.match(sent[0].body.messages[0].text, /แจ้งเตือนยกเลิกบิล/);
    assert.match(sent[0].body.messages[0].text, /350\.00/);
    assert.match(sent[0].body.messages[0].text, /หัวหน้า 1/);
    assert.match(sent[0].body.messages[0].text, /เปิดบิลซ้ำ/);

    // 4. cash_closes: short >= 50 triggers alert; short < 50 does not
    sent.length = 0;
    const day = '2026-12-25';
    await runWrite(env, U_OWNER, {
      op: 'insert',
      t: 'cash_closes',
      vals: { branch_id: 1, close_date: day, staff_name: 'พนักงาน 1', float_cash: 500, counted_cash: 480, note: 'ขาดนิดหน่อย' },
    });
    assert.equal(sent.length, 0);

    await runWrite(env, U_OWNER, {
      op: 'insert',
      t: 'cash_closes',
      vals: { branch_id: 1, close_date: day, staff_name: 'พนักงาน 2', float_cash: 500, counted_cash: 420, note: 'ทอนเงินผิด' },
    });
    assert.equal(sent.length, 2);
    assert.match(sent[0].body.messages[0].text, /แจ้งเตือนปิดยอดเงินสดขาด/);
    assert.match(sent[0].body.messages[0].text, /พนักงาน 2/);
    assert.match(sent[0].body.messages[0].text, /80\.00/);
    assert.match(sent[0].body.messages[0].text, /ทอนเงินผิด/);

    // 5. Disabled via app_settings.main.alerts -> no-op
    sent.length = 0;
    env.db
      .prepare(`insert into app_settings (key,value) values ('main',?) on conflict(key) do update set value=excluded.value`)
      .run(JSON.stringify({ alerts: { enabled: false } }));
    await RPC.create_bill(env, U_STAFF1, {
      p: {
        client_key: 'k-al-disabled',
        branch_id: 1,
        cust: { first_name: 'ลูกค้า3' },
        veh: { plate: 'กก 103', province: 'นราธิวาส' },
        bill: { items: [['ค่าตรวจสภาพ', 500]], discount: 200, total: 300 },
        pays: [],
      },
    });
    assert.equal(sent.length, 0);

    // 6. Network error in fetch -> safely caught, does not break create_bill
    env.db
      .prepare(`insert into app_settings (key,value) values ('main',?) on conflict(key) do update set value=excluded.value`)
      .run(JSON.stringify({ alerts: { enabled: true, discount_min: 100 } }));
    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    const bNet = await RPC.create_bill(env, U_STAFF1, {
      p: {
        client_key: 'k-al-neterr',
        branch_id: 1,
        cust: { first_name: 'ลูกค้า4' },
        veh: { plate: 'กก 104', province: 'นราธิวาส' },
        bill: { items: [['ค่าตรวจสภาพ', 500]], discount: 200, total: 300 },
        pays: [],
      },
    });
    assert.ok(bNet.id > 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});
