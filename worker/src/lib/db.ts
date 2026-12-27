// ข้อมูลตาราง + ตัวแปลงคำสั่งแบบ Supabase (from().select().eq()...) เป็น SQL ของ D1 พร้อมสิทธิ์ตามตำแหน่ง/สาขา
import type { AuthUser, Env } from '../env.ts';
import { canSee, fail, isMgr } from './auth.ts';
import { afterWrite, beforeWrite } from './hooks.ts';

export const JSONC: Record<string, string[]> = {
  bills: ['snapshot', 'items', 'files_pending'],
  bill_edits: ['before', 'after'],
  quotes: ['snapshot', 'plans'],
  app_settings: ['value'],
  audit_log: ['old_data', 'new_data'],
  backup_snapshots: ['counts', 'skipped'],
};

export const BOOLC: Record<string, string[]> = {
  branches: ['active'],
  staff: ['active'],
  payments: ['verified', 'rejected'],
  insp_queue: ['billed'],
  sms_sent: ['ok'],
};

export const PK: Record<string, string> = {
  app_settings: 'key',
  staff: 'user_id',
  dlt_jobs: 'bill_id',
  close_acks: 'branch_id',
};

// ตารางลูก: parent -> child: [fk ในตารางลูก, ช่องในตารางแม่, one=คืนเป็นออบเจ็กต์]
export const REL: Record<string, Record<string, [string, string, number?]>> = {
  bills: {
    payments: ['bill_id', 'id'],
    bill_edits: ['bill_id', 'id'],
    dlt_jobs: ['bill_id', 'id', 1],
    bill_requests: ['bill_id', 'id'],
    insp_queue: ['bill_id', 'id', 1],
    bill_files: ['bill_id', 'id'],
    ins_installments: ['bill_id', 'id'],
  },
  vehicles: {
    customers: ['id', 'customer_id', 1],
  },
};

// ช่องที่ไม่ส่งออกทาง API เด็ดขาด
export const HIDE: Record<string, string[]> = {
  staff: ['pw_hash'],
};

export const TABLES: readonly string[] = [
  'branches', 'staff', 'customers', 'vehicles', 'bills', 'payments', 'bill_edits', 'dlt_jobs',
  'bill_files', 'bill_requests', 'insp_queue', 'cash_closes', 'close_acks', 'expenses', 'remits',
  'cash_outs', 'cash_ins', 'ins_installments', 'quotes', 'renewal_logs', 'exp_requests', 'app_settings', 'news', 'audit_log', 'line_reminders', 'sms_sent',
  'backup_snapshots',
];

export type Row = Record<string, unknown>;

export function decode<T extends Row | null | undefined>(t: string, r: T): T {
  if (!r) return r;
  for (const c of JSONC[t] || []) {
    if (typeof r[c] === 'string') {
      try {
        r[c] = JSON.parse(r[c] as string);
      } catch {
        // leave as string if malformed
      }
    }
  }
  for (const c of BOOLC[t] || []) {
    if (c in r && r[c] !== null) r[c] = !!r[c];
  }
  for (const c of HIDE[t] || []) {
    delete r[c];
  }
  return r;
}

export function encode(t: string, o: Row): Row {
  const r: Row = {};
  for (const [k, v] of Object.entries(o)) {
    if ((JSONC[t] || []).includes(k) && v !== null && typeof v !== 'string') {
      r[k] = JSON.stringify(v);
    } else if (typeof v === 'boolean') {
      r[k] = v ? 1 : 0;
    } else if (v !== null && typeof v === 'object') {
      r[k] = JSON.stringify(v);
    } else {
      r[k] = v === undefined ? null : v;
    }
  }
  return r;
}

const colCache = new WeakMap<D1Database, Record<string, Set<string>>>();

export async function cols(env: Env, t: string): Promise<Set<string>> {
  if (!TABLES.includes(t)) fail('ไม่พบตาราง ' + t, 404);
  let dbCache = colCache.get(env.DB);
  if (!dbCache) {
    dbCache = {};
    colCache.set(env.DB, dbCache);
  }
  if (!dbCache[t]) {
    const hide = new Set(HIDE[t] || []);
    const r = await env.DB.prepare(`pragma table_info(${t})`).all<{ name: string }>();
    dbCache[t] = new Set(r.results.map((x) => x.name).filter((c) => !hide.has(c)));
  }
  return dbCache[t];
}

const col = async (env: Env, t: string, c: string): Promise<string> => {
  if (!(await cols(env, t)).has(c)) fail(`ไม่พบช่อง ${t}.${c}`);
  return c;
};

// ---------- สิทธิ์อ่าน: คืนเงื่อนไข SQL ----------
const BR = [
  'bills', 'payments', 'dlt_jobs', 'bill_files', 'bill_requests', 'insp_queue',
  'cash_closes', 'close_acks', 'expenses', 'remits', 'cash_outs', 'cash_ins', 'ins_installments', 'quotes', 'renewal_logs', 'exp_requests', 'sms_sent',
];

function readScope(u: AuthUser, t: string): [string, unknown[]] {
  if (['app_settings', 'branches', 'customers', 'vehicles', 'news', 'line_reminders'].includes(t)) {
    return ['1=1', []];
  }
  if (t === 'audit_log' || t === 'backup_snapshots') {
    return u.role === 'owner' ? ['1=1', []] : ['0=1', []];
  }
  if (t === 'staff') {
    if (u.role === 'owner') return ['1=1', []];
    if (u.role === 'head') return ['(user_id=? or branch_id=?)', [u.uid, u.branch]];
    return ['user_id=?', [u.uid]];
  }
  if (u.role === 'owner' || u.role === 'acct') return ['1=1', []];
  if (t === 'bill_edits') return ['bill_id in (select id from bills where branch_id=?)', [u.branch]];
  if (BR.includes(t)) return ['branch_id=?', [u.branch]];
  return ['0=1', []];
}

// ---------- สิทธิ์เขียน ----------
const anyRole = (u: AuthUser): boolean => !!u.role;

function canWrite(u: AuthUser, t: string, op: string, row: Row): boolean {
  if (u.role === 'acct') return false;
  const b = row && (row.branch_id as number | string | null | undefined);
  const own = u.role === 'owner';
  const br = canSee(u, b);
  switch (t) {
    case 'customers':
    case 'vehicles':
      return op === 'delete' ? own : anyRole(u);
    case 'branches':
    case 'staff':
    case 'news':
      return own;
    case 'app_settings':
      if (own) return true;
      if (op === 'delete') return false;
      return row.key === 'lists' || (row.key === 'rates' && u.role === 'head');
    case 'bills':
    case 'payments':
    case 'bill_edits':
      return false;
    case 'bill_files':
      return op === 'delete' ? own : op === 'insert' && br;
    case 'cash_closes':
      return op === 'delete' ? own : br;
    case 'dlt_jobs':
    case 'ins_installments':
    case 'quotes':
    case 'renewal_logs':
      return op === 'delete' ? own : br;
    case 'insp_queue':
      return br;
    case 'expenses':
      return br && isMgr(u);
    case 'remits':
      return op === 'insert' ? br : br && isMgr(u);
    case 'cash_outs':
      return op === 'insert' ? br && (isMgr(u) || !(row.settled_ym || row.settled_by)) : br && isMgr(u);
    case 'cash_ins':
      return br && isMgr(u);
    case 'exp_requests':
      if (op === 'insert') return br && row.status === 'pending' && row.req_uid === u.uid && row.expense_id == null;
      if (op === 'delete') return br && ((row.status === 'pending' && row.req_uid === u.uid) || isMgr(u));
      return false;
  }
  return false;
}

// ---------- ตัวกรอง ----------
const OPS: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

const val = (t: string, c: string, v: unknown): unknown =>
  (BOOLC[t] || []).includes(c) ? (v === true || v === 'true' ? 1 : v === false || v === 'false' ? 0 : v) : v;

export type FilterTuple = [string, string, unknown];

async function cond(env: Env, t: string, [c, op, v]: FilterTuple): Promise<[string, unknown[]]> {
  await col(env, t, c);
  if (op in OPS) {
    if (v === null || v === 'null') return [op === 'neq' ? `${c} is not null` : `${c} is null`, []];
    return [`${c} ${OPS[op]} ?`, [val(t, c, v)]];
  }
  if (op === 'inj') return [`${c} in (select value from json_each(?))`, [JSON.stringify(v)]];
  if (op === 'in') {
    const a = Array.isArray(v) ? v : String(v).replace(/^\(|\)$/g, '').split(',');
    if (!a.length) return ['0=1', []];
    return [`${c} in (${a.map(() => '?').join(',')})`, a.map((x) => val(t, c, x))];
  }
  if (op === 'is') return [v === null || v === 'null' ? `${c} is null` : `${c} is ${v ? 'not null' : 'null'}`, []];
  if (op === 'like' || op === 'ilike') return [`${c} like ?`, [String(v).replace(/\*/g, '%')]];
  if (op === 'cs') {
    const a: unknown[] = Array.isArray(v) ? v : JSON.parse(String(v));
    return [a.map(() => `exists (select 1 from json_each(${c}) where value=?)`).join(' and ') || '1=1', a];
  }
  fail('ไม่รองรับตัวกรอง ' + op);
}

// or('bill_at.gte.2026-01-01T..,status.eq.open')
async function orCond(env: Env, t: string, s: string): Promise<[string, unknown[]]> {
  const parts = String(s).split(/,(?![^(]*\))/);
  const w: string[] = [];
  const p: unknown[] = [];
  for (const x of parts) {
    const m = x.match(/^([a-z_]+)\.([a-z]+)\.(.*)$/);
    if (!m) fail('ตัวกรอง or ไม่ถูกต้อง');
    const [q, a] = await cond(env, t, [m[1], m[2], m[3]]);
    w.push(q);
    p.push(...a);
  }
  return ['(' + w.join(' or ') + ')', p];
}

async function where(
  env: Env,
  u: AuthUser,
  t: string,
  f?: FilterTuple[],
  or?: string,
): Promise<[string, unknown[]]> {
  const [s0, p0] = readScope(u, t);
  const w = [s0];
  const p = [...p0];
  for (const x of f || []) {
    const [q, a] = await cond(env, t, x);
    w.push(q);
    p.push(...a);
  }
  if (or) {
    const [q, a] = await orCond(env, t, or);
    w.push(q);
    p.push(...a);
  }
  return [w.join(' and '), p];
}

interface ParsedSel {
  cols: string[];
  embeds: { t: string; sel: string }[];
}

// select('*,payments(*),insp_queue(id,status)') -> {cols:['*'], embeds:[{t,sel}]}
function parseSel(s?: string | null): ParsedSel {
  const clean = String(s || '*').replace(/\s+/g, '');
  const out: ParsedSel = { cols: [], embeds: [] };
  let d = 0;
  let cur = '';
  for (const ch of clean + ',') {
    if (ch === '(') d++;
    if (ch === ')') d--;
    if (ch === ',' && d === 0) {
      if (cur) {
        const m = cur.match(/^([a-z_]+)\((.*)\)$/);
        if (m) out.embeds.push({ t: m[1], sel: m[2] });
        else out.cols.push(cur);
      }
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (!out.cols.length) out.cols = ['*'];
  return out;
}

async function colList(env: Env, t: string, cs: string[]): Promise<string> {
  if (cs.includes('*')) return '*';
  for (const c of cs) await col(env, t, c);
  return cs.join(',');
}

async function embed(
  env: Env,
  u: AuthUser,
  t: string,
  rows: Row[],
  embeds: { t: string; sel: string }[],
): Promise<Row[]> {
  if (!rows.length) return rows;
  await Promise.all(
    embeds.map(async (e) => {
      const rel = (REL[t] || {})[e.t];
      if (!rel) fail(`ไม่รองรับการต่อ ${t}.${e.t}`);
      const [fk, pk, one] = rel;
      const keys = [...new Set(rows.map((r) => r[pk]).filter((x) => x != null))];
      const by = new Map<unknown, Row[]>();
      if (keys.length) {
        const sub = parseSel(e.sel);
        let cs = await colList(env, e.t, sub.cols);
        if (cs !== '*' && !cs.split(',').includes(fk)) cs += ',' + fk;
        const [w, p] = await where(env, u, e.t, [[fk, 'inj', keys]]);
        const r = await env.DB.prepare(`select ${cs} from ${e.t} where ${w}`).bind(...p).all<Row>();
        for (const x of r.results) {
          decode(e.t, x);
          const k = x[fk];
          if (!by.has(k)) by.set(k, []);
          by.get(k)!.push(x);
        }
      }
      for (const r of rows) {
        const l = by.get(r[pk]) || [];
        r[e.t] = one ? l[0] || null : l;
      }
    }),
  );
  return rows;
}

export interface SelectQuery {
  t: string;
  sel?: string;
  f?: FilterTuple[];
  or?: string;
  ord?: [string, boolean?][];
  rng?: [number, number];
  lim?: number;
}

export async function runSelect(env: Env, u: AuthUser, q: SelectQuery): Promise<Row[]> {
  const t = q.t;
  await cols(env, t);
  const sel = parseSel(q.sel);
  const [w, p] = await where(env, u, t, q.f, q.or);
  let sql = `select ${await colList(env, t, sel.cols)} from ${t} where ${w}`;
  if (q.ord && q.ord.length) {
    const o: string[] = [];
    for (const [c, asc] of q.ord) o.push(`${await col(env, t, c)} ${asc === false ? 'desc' : 'asc'}`);
    sql += ' order by ' + o.join(',');
  }
  if (q.rng) {
    sql += ` limit ${Math.max(0, q.rng[1] - q.rng[0] + 1) | 0} offset ${q.rng[0] | 0}`;
  } else if (q.lim) {
    sql += ` limit ${q.lim | 0}`;
  }
  const r = await env.DB.prepare(sql).bind(...p).all<Row>();
  const rows = r.results.map((x) => decode(t, x));
  if (sel.cols.includes('*') || sel.embeds.length) await embed(env, u, t, rows, sel.embeds);
  return rows;
}

// ---------- เขียน ----------
const strip = (t: string, o: Row): Row => {
  const x: Row = { ...o };
  for (const c of HIDE[t] || []) delete x[c];
  return x;
};

async function insertOne(
  env: Env,
  u: AuthUser,
  t: string,
  o0: Row,
  conflict: string | null,
): Promise<Row[]> {
  const cs = await cols(env, t);
  let o = strip(t, o0);
  for (const k of Object.keys(o)) {
    if (!cs.has(k)) fail(`ไม่พบช่อง ${t}.${k}`);
  }
  if (t === 'exp_requests') {
    o.req_uid = u.uid;
    if (!o.status) o.status = 'pending';
  }
  if (conflict) {
    const keys = conflict
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (!keys.length) fail('เงื่อนไข conflict ไม่ถูกต้อง');
    for (const k of keys) await col(env, t, k);
    const [s0, p0] = readScope(u, t);
    const w = [s0, ...keys.map((k) => `${k}=?`)].join(' and ');
    const p = [...p0, ...keys.map((k) => val(t, k, o[k]))];
    const old = await env.DB.prepare(`select * from ${t} where ${w}`).bind(...p).first<Row>();
    if (old) {
      const patch: Row = { ...o };
      for (const k of keys) delete patch[k];
      return updateRows(env, u, t, [decode(t, old)], patch);
    }
  }
  if (!canWrite(u, t, 'insert', o)) fail('ไม่มีสิทธิ์บันทึกข้อมูลนี้', 403);
  o = (await beforeWrite(env, u, t, 'insert', null, o)) || o;
  const e = encode(t, o);
  const ks = Object.keys(e);
  const row = await env.DB.prepare(
    `insert into ${t} (${ks.join(',')}) values (${ks.map(() => '?').join(',')}) returning *`,
  )
    .bind(...ks.map((k) => e[k]))
    .first<Row>();
  const d = decode(t, row!);
  await afterWrite(env, u, t, 'insert', null, d);
  return [d];
}

export async function updateRows(
  env: Env,
  u: AuthUser,
  t: string,
  olds: Row[],
  patch0: Row,
): Promise<Row[]> {
  const cs = await cols(env, t);
  const patch = strip(t, patch0);
  for (const k of Object.keys(patch)) {
    if (!cs.has(k)) fail(`ไม่พบช่อง ${t}.${k}`);
  }
  const out: Row[] = [];
  const pk = PK[t] || 'id';
  for (const old of olds) {
    const nw = { ...old, ...patch };
    if (!canWrite(u, t, 'update', old) || !canWrite(u, t, 'update', nw)) fail('ไม่มีสิทธิ์แก้ไขข้อมูลนี้', 403);
    const p2 = (await beforeWrite(env, u, t, 'update', old, { ...patch })) || {};
    const e = encode(t, p2);
    const ks = Object.keys(e);
    if (!ks.length) {
      out.push(old);
      continue;
    }
    const key = t === 'close_acks' ? 'branch_id=? and close_date=?' : `${pk}=?`;
    const kv = t === 'close_acks' ? [old.branch_id, old.close_date] : [old[pk]];
    const row = await env.DB.prepare(`update ${t} set ${ks.map((k) => k + '=?').join(',')} where ${key} returning *`)
      .bind(...ks.map((k) => e[k]), ...kv)
      .first<Row>();
    const d = decode(t, row!);
    await afterWrite(env, u, t, 'update', old, d);
    out.push(d);
  }
  return out;
}

export interface WriteQuery {
  op: 'insert' | 'upsert' | 'update' | 'delete';
  t: string;
  vals?: Row | Row[];
  conflict?: string;
  f?: FilterTuple[];
  or?: string;
  ret?: string | null;
}

export async function runWrite(env: Env, u: AuthUser, q: WriteQuery): Promise<Row[] | null> {
  const t = q.t;
  await cols(env, t);
  let rows: Row[] = [];
  if (q.op === 'insert' || q.op === 'upsert') {
    const list = Array.isArray(q.vals) ? q.vals : [q.vals || {}];
    for (const o of list) {
      rows.push(...(await insertOne(env, u, t, o, q.op === 'upsert' ? q.conflict || PK[t] || 'id' : null)));
    }
  } else {
    if (!(q.f && q.f.length)) fail('ต้องระบุเงื่อนไขก่อนแก้ไข/ลบ');
    const [w, p] = await where(env, u, t, q.f, q.or);
    const olds = (await env.DB.prepare(`select * from ${t} where ${w}`).bind(...p).all<Row>()).results.map((x) =>
      decode(t, x),
    );
    if (q.op === 'update') {
      rows = await updateRows(env, u, t, olds, (q.vals as Row) || {});
    } else if (q.op === 'delete') {
      const pk = PK[t] || 'id';
      for (const old of olds) {
        if (!canWrite(u, t, 'delete', old)) fail('ไม่มีสิทธิ์ลบข้อมูลนี้', 403);
        await beforeWrite(env, u, t, 'delete', old, null);
        const key = t === 'close_acks' ? 'branch_id=? and close_date=?' : `${pk}=?`;
        const kv = t === 'close_acks' ? [old.branch_id, old.close_date] : [old[pk]];
        await env.DB.prepare(`delete from ${t} where ${key}`).bind(...kv).run();
        await afterWrite(env, u, t, 'delete', old, null);
        rows.push(old);
      }
    } else {
      fail('คำสั่งไม่ถูกต้อง');
    }
  }
  if (q.ret == null) return null;
  const sel = parseSel(q.ret);
  if (sel.cols.includes('*')) return rows;
  return rows.map((r) => Object.fromEntries(sel.cols.map((c) => [c, r[c]])));
}
