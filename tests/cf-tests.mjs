import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { onRequest } from '../cf/api.js';
import { SCHEMA } from '../cf/lib/schema.js';
import { runSelect, runWrite } from '../cf/lib/query.js';
import { RPC } from '../cf/lib/rpc.js';
import { files, signUrl } from '../cf/lib/files.js';
import { lineWebhook } from '../cf/lib/notify.js';

const stmts = s => s.split('\n').filter(l => !/^\s*--/.test(l)).join('\n').split(/;\s*\n/).map(x => x.trim().replace(/;$/, '')).filter(Boolean);

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const sql of stmts(SCHEMA)) db.exec(sql);
  db.prepare(`insert into secrets (name,value) values ('schema_v','1')`).run();

  const makeStmt = (sql, args = []) => ({
    sql,
    args,
    bind(...a) { return makeStmt(sql, a); },
    async first(col) {
      const row = db.prepare(sql).get(...args);
      if (row === undefined) return null;
      return col ? row[col] : { ...row };
    },
    async all() {
      const rows = db.prepare(sql).all(...args).map(r => ({ ...r }));
      return { results: rows, meta: { duration: 1 } };
    },
    async run() {
      const info = db.prepare(sql).run(...args);
      return { meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
    },
  });

  const DB = {
    prepare(sql) { return makeStmt(sql); },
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
    async head(k) { return store.has(k) ? { key: k } : null; },
    async get(k) {
      const v = store.get(k);
      if (!v) return null;
      return {
        body: v.body,
        httpMetadata: v.httpMetadata,
        async json() { return JSON.parse(new TextDecoder().decode(v.body)); },
        async text() { return new TextDecoder().decode(v.body); },
      };
    },
    async delete(k) { store.delete(k); },
  };

  // Seed branches & staff
  db.prepare(`insert into branches (id,code,name,active) values (1,'A','สาขา 1',1),(2,'B','สาขา 2',1)`).run();
  db.prepare(`insert into staff (user_id,username,full_name,role,branch_id,active,avatar_path,pw_hash) values
    ('u-owner','admin','เจ้าของร้าน','owner',null,1,null,'pbkdf2$100000$salt$hash'),
    ('u-head1','head1','หัวหน้า 1','head',1,1,'u-head1/av.webp','pbkdf2$100000$salt$hash'),
    ('u-staff1','staff1','พนักงาน 1','staff',1,1,null,'pbkdf2$100000$salt$hash'),
    ('u-staff2','staff2','พนักงาน 2','staff',1,1,null,'pbkdf2$100000$salt$hash'),
    ('u-staff2b','staff2b','พนักงานสาขา 2','staff',2,1,null,'pbkdf2$100000$salt$hash')`).run();

  return { DB, FILES, db, store };
}

const U_OWNER = { uid: 'u-owner', username: 'admin', name: 'เจ้าของร้าน', role: 'owner', branch: null };
const U_HEAD1 = { uid: 'u-head1', username: 'head1', name: 'หัวหน้า 1', role: 'head', branch: 1 };
const U_STAFF1 = { uid: 'u-staff1', username: 'staff1', name: 'พนักงาน 1', role: 'staff', branch: 1 };
const U_STAFF2 = { uid: 'u-staff2', username: 'staff2', name: 'พนักงาน 2', role: 'staff', branch: 1 };
const U_STAFF2B = { uid: 'u-staff2b', username: 'staff2b', name: 'พนักงานสาขา 2', role: 'staff', branch: 2 };

test('P0: upsert conflict rejects SQL injection and unvalidated columns', async () => {
  const env = makeEnv();
  await assert.rejects(
    () => runWrite(env, U_STAFF1, {
      op: 'upsert',
      t: 'customers',
      conflict: 'id=1 or 1=1--',
      vals: { first_name: 'สมชาย' },
    }),
    /ไม่พบช่อง/
  );
});

test('P1: HIDE columns (staff.pw_hash) cannot be filtered or ordered', async () => {
  const env = makeEnv();
  await assert.rejects(
    () => runSelect(env, U_OWNER, { t: 'staff', sel: '*', f: [['pw_hash', 'like', 'pbkdf2%']] }),
    /ไม่พบช่อง staff\.pw_hash/
  );
  await assert.rejects(
    () => runSelect(env, U_OWNER, { t: 'staff', sel: '*', ord: [['pw_hash', true]] }),
    /ไม่พบช่อง staff\.pw_hash/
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

  // Direct update to bills blocked for head and owner
  await assert.rejects(() => runWrite(env, U_HEAD1, { op: 'update', t: 'bills', f: [['id', 'eq', b.id]], vals: { total: 1 } }), /ไม่มีสิทธิ์/);
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'update', t: 'bills', f: [['id', 'eq', b.id]], vals: { total: 1 } }), /ไม่มีสิทธิ์/);
  // Direct delete on payments blocked for owner
  await assert.rejects(() => runWrite(env, U_OWNER, { op: 'delete', t: 'payments', f: [['bill_id', 'eq', b.id]] }), /ไม่มีสิทธิ์/);
  // Direct insert into bill_edits blocked for head
  await assert.rejects(() => runWrite(env, U_HEAD1, { op: 'insert', t: 'bill_edits', vals: { bill_id: b.id, what: 'fake' } }), /ไม่มีสิทธิ์/);
  // Staff cannot directly insert expenses
  await assert.rejects(() => runWrite(env, U_STAFF1, { op: 'insert', t: 'expenses', vals: { branch_id: 1, exp_date: '2026-10-29', category: 'ค่าน้ำ', amount: 50 } }), /ไม่มีสิทธิ์/);
  // Head CAN insert expenses
  const exp = await runWrite(env, U_HEAD1, { op: 'insert', t: 'expenses', vals: { branch_id: 1, exp_date: '2026-10-29', category: 'ค่าน้ำ', amount: 50, photo: 'data:image/png;base64,' + 'A'.repeat(200) }, ret: '*' });
  assert.equal(exp.length, 1);
  // Audit log strips photo
  const al = env.db.prepare(`select new_data from audit_log where tbl='expenses' order by id desc limit 1`).get();
  assert.match(al.new_data, /\[omitted:/);
  assert.doesNotMatch(al.new_data, /AAAAA/);

  // Staff cannot insert cash_outs with settled_ym set
  await assert.rejects(() => runWrite(env, U_STAFF1, { op: 'insert', t: 'cash_outs', vals: { branch_id: 1, out_date: '2026-10-29', kind: 'advance', person: 'ก', amount: 100, paid_from: 'bank', settled_ym: '2026-10' } }), /ไม่มีสิทธิ์/);
  // Drawer cash_out/remit requires non-empty drawer_staff
  await assert.rejects(() => runWrite(env, U_STAFF1, { op: 'insert', t: 'cash_outs', vals: { branch_id: 1, out_date: '2026-10-29', kind: 'owner', person: 'เจ้าของ', amount: 100, paid_from: 'drawer', drawer_staff: '' } }), /เจ้าของลิ้นชัก/);
  await assert.rejects(() => runWrite(env, U_STAFF1, { op: 'insert', t: 'remits', vals: { branch_id: 1, remit_date: '2026-10-29', kind: 'tax', payee: 'ขนส่ง', amount: 100, method: 'drawer', drawer_staff: '' } }), /เจ้าของลิ้นชัก/);
});

test('P1: multi-staff cash close allows 2nd staff in same branch, blocks duplicate for same staff', async () => {
  const env = makeEnv();
  const c1 = await runWrite(env, U_STAFF1, { op: 'insert', t: 'cash_closes', vals: { branch_id: 1, close_date: '2026-10-29', staff_name: 'พนักงาน 1', counted_cash: 0 }, ret: '*' });
  assert.equal(c1.length, 1);
  // 2nd staff at same branch on same date MUST succeed
  const c2 = await runWrite(env, U_STAFF2, { op: 'insert', t: 'cash_closes', vals: { branch_id: 1, close_date: '2026-10-29', staff_name: 'พนักงาน 2', counted_cash: 0 }, ret: '*' });
  assert.equal(c2.length, 1);
  // Same staff closing again MUST be rejected
  await assert.rejects(
    () => runWrite(env, U_STAFF1, { op: 'insert', t: 'cash_closes', vals: { branch_id: 1, close_date: '2026-10-29', staff_name: 'พนักงาน 1', counted_cash: 0 } }),
    /วันนี้ปิดยอดไปแล้ว/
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
  // Branch 2 staff cannot attach file to branch 1 bill even by claiming branch_id: 2
  await assert.rejects(
    () => runWrite(env, U_STAFF2B, { op: 'insert', t: 'bill_files', vals: { bill_id: b.id, branch_id: 2, kind: 'image', path: '2/x.jpg', file_name: 'x.jpg' } }),
    /ไม่มีสิทธิ์/
  );
  // Uploading unrelated file name must NOT splice index 0 ('เล่มรถ.jpg')
  await runWrite(env, U_STAFF1, { op: 'insert', t: 'bill_files', vals: { bill_id: b.id, branch_id: 1, kind: 'image', path: '1/other.jpg', file_name: 'รูปอื่นๆ.jpg' } });
  let fp = JSON.parse(env.db.prepare('select files_pending from bills where id=?').get(b.id).files_pending);
  assert.deepEqual(fp, ['เล่มรถ.jpg', 'สลิปโอน.jpg']);
  // Uploading matching file name removes only that entry
  await runWrite(env, U_STAFF1, { op: 'insert', t: 'bill_files', vals: { bill_id: b.id, branch_id: 1, kind: 'image', path: '1/slip.jpg', file_name: 'สลิปโอน.jpg' } });
  fp = JSON.parse(env.db.prepare('select files_pending from bills where id=?').get(b.id).files_pending);
  assert.deepEqual(fp, ['เล่มรถ.jpg']);
});

test('P1: create_bill validates total, preserves existing vehicle fields, and guards queue duplicate', async () => {
  const env = makeEnv();
  // Mismatched total vs items - discount
  await assert.rejects(
    () => RPC.create_bill(env, U_STAFF1, {
      p: {
        client_key: 'k-bad-tot',
        branch_id: 1,
        cust: { first_name: 'ทดสอบ' },
        veh: { plate: 'กก 1', province: 'นราธิวาส' },
        bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 150 },
      },
    }),
    /ไม่ตรงกับผลรวมรายการ/
  );

  // Create first bill with full vehicle fields
  await RPC.create_bill(env, U_STAFF1, {
    p: {
      client_key: 'k-veh-1',
      branch_id: 1,
      cust: { first_name: 'สมชาย' },
      veh: { plate: 'กง 999', province: 'นราธิวาส', chassis_no: 'CH12345', tax_exp: '2027-05-01', prb_exp: '2027-06-01', cc: 1500 },
      bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
    },
  });
  // Second quick bill with empty/null vehicle fields preserves existing values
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

  // Queue-to-bill duplicate guard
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
    () => RPC.create_bill(env, U_STAFF1, {
      p: {
        client_key: 'k-q-2',
        branch_id: 1,
        queue_id: qid,
        cust: { first_name: 'สมหญิง' },
        veh: { plate: 'กจ 111', province: 'นราธิวาส' },
        bill: { items: [['ค่าตรวจสภาพ', 200]], discount: 0, total: 200 },
      },
    }),
    /คิวนี้เปิดบิลไปแล้ว/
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
  const req1 = await RPC.request_bill_action(env, U_STAFF1, { p_bill: b.id, p_kind: 'refund', p_amount: 50, p_method: 'เงินสด', p_reason: 'คิดเกิน' });
  await RPC.decide_bill_action(env, U_HEAD1, { p_id: req1.id, p_approve: true, p_note: 'อนุมัติ' });
  const refPay = env.db.prepare(`select by_name,verified_by from payments where bill_id=? and kind='refund'`).get(b.id);
  assert.equal(refPay.by_name, 'พนักงาน 1');
  assert.equal(refPay.verified_by, 'หัวหน้า 1');

  // decide_exp_request rejecting with empty p_paid_from should succeed
  const er = await runWrite(env, U_STAFF1, { op: 'insert', t: 'exp_requests', vals: { branch_id: 1, category: 'อื่นๆ', amount: 100, note: 'ซื้อของ', req_by: 'พนักงาน 1' }, ret: '*' });
  const res = await RPC.decide_exp_request(env, U_HEAD1, { p_id: er[0].id, p_approve: false, p_paid_from: '', p_note: 'ไม่ผ่าน' });
  assert.equal(res.status, 'rejected');
});

test('P1: files.js enforces bucket/path, HMAC-SHA256, and nosniff', async () => {
  const env = makeEnv();
  await env.FILES.put('bill-files/1/test.png', new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/png' } });
  await env.FILES.put('backups/secret.json', '{"a":1}', { httpMetadata: { contentType: 'application/json' } });

  const signed = await signUrl(env, 'bill-files', '1/test.png', 'https://example.test');
  const res = await files(env, null, new Request(signed), 'get/bill-files/1/test.png');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

  // Tampered signature rejected
  await assert.rejects(
    () => files(env, null, new Request(signed.replace(/s=[0-9a-f]+/, 's=' + '0'.repeat(32))), 'get/bill-files/1/test.png'),
    /ลิงก์หมดอายุ/
  );
  // Non-whitelisted bucket ('backups') rejected even with valid signature
  const backupSigned = await signUrl(env, 'backups', 'secret.json', 'https://example.test');
  await assert.rejects(
    () => files(env, null, new Request(backupSigned), 'get/backups/secret.json'),
    /ไม่พบไฟล์/
  );
});

test('P1/P2: /api/ping?full=1 requires owner and /api/auth/logout requires POST', async () => {
  const env = makeEnv();
  const r1 = await onRequest({ request: new Request('https://example.test/api/ping?full=1'), env, params: { path: ['ping'] } });
  assert.equal(r1.status, 403);
  const r2 = await onRequest({ request: new Request('https://example.test/api/auth/logout', { method: 'GET' }), env, params: { path: ['auth', 'logout'] } });
  assert.equal(r2.status, 404);
});

test('P1: LINE webhook prevents hijacking an already-linked customer', async () => {
  const env = makeEnv();
  const secret = '0123456789abcdef0123456789abcdef';
  env.db.prepare(`insert into secrets (name,value) values ('line_channel_secret',?),('line_token','dummy-token')`).run(secret);
  env.db.prepare(`insert into customers (id,first_name,line_code,line_user_id) values (1,'ลูกค้าเดิม','123456','U_ORIG_USER')`).run();

  const body = JSON.stringify({ events: [{ type: 'message', source: { type: 'user', userId: 'U_ATTACKER' }, message: { type: 'text', text: '123456' }, replyToken: 'rt' }] });
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(body)))));

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 200 });
  try {
    const res = await lineWebhook(env, new Request('https://example.test/api/line-webhook', { method: 'POST', headers: { 'x-line-signature': sig }, body }));
    assert.equal(res.status, 200);
  } finally {
    globalThis.fetch = origFetch;
  }
  const cust = env.db.prepare('select line_user_id from customers where id=1').get();
  assert.equal(cust.line_user_id, 'U_ORIG_USER');
});

test('P1: makeBackup excludes audit_log, preserves avatar_path; restore_backup handles bill_no > 9999', async () => {
  const env = makeEnv();
  const id = await RPC.backup_now(env, U_OWNER);
  const snap = await RPC.backup_get(env, U_OWNER, { p_id: id });
  assert.deepEqual(snap.skipped, ['audit_log']);
  assert.equal('audit_log' in snap.data, false);
  const head = snap.data.staff.find(x => x.user_id === 'u-head1');
  assert.equal(head.avatar_path, 'u-head1/av.webp');

  // restore_backup with bill_no > 9999
  const env2 = makeEnv();
  await RPC.restore_backup(env2, U_OWNER, {
    p: {
      app: 'siam-service-backup',
      data: {
        bills: [{
          id: 500, branch_id: 1, bill_no: 'A-6910005', bill_at: '2026-10-29T05:00:00.000Z',
          snapshot: {}, items: [['ค่าตรวจสภาพ', 200]], ins_premium: 0, discount: 0, total: 200, status: 'open',
        }],
      },
    },
  });
  const ctr = env2.db.prepare('select last_no from bill_counters where branch_id=1 and be_year=2569').get();
  assert.equal(ctr.last_no, 10005);
});
