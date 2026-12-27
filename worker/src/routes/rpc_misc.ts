// สำรอง/กู้คืน, รหัส LINE/SMS, รหัสผูก LINE ลูกค้า
import type { AuthUser, Env } from '../env.ts';
import { canSee, fail, now } from '../lib/auth.ts';
import { cols, decode, encode, JSONC, type Row } from '../lib/db.ts';
import { NOTIFY } from '../lib/notify.ts';

const owner = (u: AuthUser): void => {
  if (u.role !== 'owner') fail('เฉพาะเจ้าของร้านเท่านั้น', 403);
};

const mask = (v: string): string | null => (v ? '••••' + String(v).slice(-4) : null);

export const getSecret = async (env: Env, n: string): Promise<string> =>
  (await env.DB.prepare('select value from secrets where name=?').bind(n).first<string>('value')) || '';

const putSecret = (env: Env, n: string, v: string) =>
  env.DB.prepare(
    `insert into secrets (name,value,updated_at) values (?,?,?) on conflict(name) do update set value=excluded.value,updated_at=excluded.updated_at`,
  )
    .bind(n, v, now())
    .run();

// ตารางในไฟล์สำรอง (staff ไม่มีรหัสผ่าน: หลังกู้คืน เจ้าของร้านต้องตั้งรหัสให้พนักงานใหม่)
export const BK: readonly [string, string, string?][] = [
  ['branches', 'id'],
  ['staff', 'user_id', 'user_id,username,full_name,role,branch_id,active,avatar_path,created_at'],
  ['customers', 'id'],
  ['vehicles', 'id'],
  ['bills', 'id'],
  ['payments', 'id'],
  ['bill_edits', 'id'],
  ['dlt_jobs', 'bill_id'],
  ['bill_files', 'id'],
  ['bill_requests', 'id'],
  ['insp_queue', 'id'],
  ['cash_closes', 'id'],
  ['expenses', 'id'],
  ['remits', 'id'],
  ['cash_outs', 'id'],
  ['cash_ins', 'id'],
  ['ins_installments', 'id'],
  ['quotes', 'id'],
  ['renewal_logs', 'id'],
  ['exp_requests', 'id'],
  ['close_acks', 'branch_id'],
  ['app_settings', 'key'],
  ['news', 'id'],
  ['sms_sent', 'id'],
  ['line_reminders', 'vehicle_id'],
  ['audit_log', 'id'],
];

export async function makeBackup(env: Env, kind: 'auto' | 'manual'): Promise<number> {
  const data: Record<string, Row[]> = {};
  const counts: Record<string, number> = {};
  const skipped = ['audit_log'];
  for (const [t, k, c] of BK) {
    if (t === 'audit_log') continue;
    const r = await env.DB.prepare(`select ${c || '*'} from ${t} order by ${k}`).all<Row>();
    data[t] = r.results.map((x) => decode(t, x));
    counts[t] = data[t].length;
  }
  const body = JSON.stringify(data);
  const key = `backups/${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}.json`;
  await env.FILES.put(key, body, { httpMetadata: { contentType: 'application/json' } });
  const id = (
    await env.DB.prepare('insert into backup_snapshots (kind,size_bytes,counts,skipped,r2_key) values (?,?,?,?,?) returning id')
      .bind(kind, body.length, JSON.stringify(counts), JSON.stringify(skipped), key)
      .first<{ id: number }>()
  )!.id;
  // เก็บ 7 ชุดล่าสุด
  const old = (
    await env.DB.prepare('select id,r2_key from backup_snapshots order by created_at desc limit -1 offset 7').all<{
      id: number;
      r2_key: string | null;
    }>()
  ).results;
  for (const o of old) {
    if (o.r2_key) await env.FILES.delete(o.r2_key);
    await env.DB.prepare('delete from backup_snapshots where id=?').bind(o.id).run();
  }
  return id;
}

// เวลาจาก Supabase (+00:00 / ไมโครวินาที) -> ISO แบบ Z ให้เทียบกันได้
const TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:?\d{2})?|Z)$/;
const normTs = (v: unknown): unknown =>
  typeof v === 'string' && TS.test(v) ? new Date(v.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')).toISOString() : v;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const MISC: Record<string, (env: Env, u: AuthUser, args: any) => Promise<unknown>> = {
  async backup_list(env, u) {
    owner(u);
    return (
      await env.DB.prepare('select id,created_at,kind,size_bytes,counts,skipped from backup_snapshots order by created_at desc').all<Row>()
    ).results.map((x) => decode('backup_snapshots', x));
  },

  async backup_get(env, u, { p_id }) {
    owner(u);
    const r = await env.DB.prepare('select * from backup_snapshots where id=?').bind(p_id).first<{
      created_at: string;
      kind: string;
      counts: string;
      skipped: string;
      r2_key: string;
    }>();
    if (!r) fail('ไม่พบชุดสำรองนี้');
    const o = await env.FILES.get(r.r2_key);
    if (!o) fail('ไม่พบไฟล์ชุดสำรองนี้');
    return {
      created_at: r.created_at,
      kind: r.kind,
      counts: JSON.parse(r.counts),
      skipped: JSON.parse(r.skipped),
      data: await o.json(),
    };
  },

  async backup_now(env, u) {
    owner(u);
    return makeBackup(env, 'manual');
  },

  async restore_backup(env, u, { p }) {
    owner(u);
    if (!p || p.app !== 'siam-service-backup') fail('ไฟล์นี้ไม่ใช่ไฟล์สำรองของระบบ');
    const out: Record<string, number> = {};
    let total = 0;
    for (const [t] of BK) {
      const rows = p.data && p.data[t];
      if (!Array.isArray(rows) || !rows.length) continue;
      const cs = await cols(env, t);
      let n = 0;
      for (let i = 0; i < rows.length; i += 50) {
        const st: D1PreparedStatement[] = [];
        for (const r0 of rows.slice(i, i + 50)) {
          const r: Row = {};
          for (const [k, v] of Object.entries(r0 as Row)) {
            if (cs.has(k) && k !== 'pw_hash') r[k] = (JSONC[t] || []).includes(k) ? v : normTs(v);
          }
          const e = encode(t, r);
          const ks = Object.keys(e);
          st.push(
            env.DB.prepare(`insert or ignore into ${t} (${ks.join(',')}) values (${ks.map(() => '?').join(',')})`).bind(
              ...ks.map((k) => e[k]),
            ),
          );
        }
        const res = await env.DB.batch(st);
        n += res.reduce((a, x) => a + (x.meta?.changes || 0), 0);
      }
      out[t] = n;
      total += n;
    }
    // เลขบิลต่อจากเลขเดิม (รองรับเลขเกิน 9999 ด้วย instr(bill_no,'-')+3)
    const bs = (
      await env.DB.prepare(
        `select branch_id,cast(strftime('%Y',bill_at,'+7 hours') as integer)+543 y,max(cast(substr(bill_no,instr(bill_no,'-')+3) as integer)) n from bills where bill_no like '%-%' group by 1,2`,
      ).all<{ branch_id: number; y: number; n: number | null }>()
    ).results;
    for (const x of bs) {
      await env.DB.prepare(
        'insert into bill_counters (branch_id,be_year,last_no) values (?,?,?) on conflict(branch_id,be_year) do update set last_no=max(last_no,excluded.last_no)',
      )
        .bind(x.branch_id, x.y, x.n || 0)
        .run();
    }
    return { inserted: out, total };
  },

  async line_code_for(env, _u, { p_customer }) {
    const row = await env.DB.prepare('select line_code from customers where id=?').bind(p_customer).first<{ line_code: string | null }>();
    if (!row) fail('ไม่พบลูกค้า');
    let c = row.line_code;
    while (!c) {
      const x = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
      try {
        const r = await env.DB.prepare('update customers set line_code=? where id=? and line_code is null').bind(x, p_customer).run();
        c = r.meta.changes
          ? x
          : await env.DB.prepare('select line_code from customers where id=?').bind(p_customer).first<string>('line_code');
      } catch (e) {
        if (!/UNIQUE/.test(String((e as Error)?.message || e))) throw e;
      }
    }
    return c;
  },

  async line_secret_status(env, u) {
    owner(u);
    return {
      token: mask(await getSecret(env, 'line_token')),
      to: await getSecret(env, 'line_to'),
      secret: mask(await getSecret(env, 'line_channel_secret')),
    };
  },

  async set_line_secrets(env, u, { p_token, p_to, p_secret }) {
    owner(u);
    const t = String(p_token || '').trim();
    const s = String(p_secret || '').trim();
    if (t) {
      if (t.length < 100) fail('Channel access token สั้นเกินไป ตรวจว่าคัดลอกมาครบ');
      await putSecret(env, 'line_token', t);
    }
    if (p_to != null) {
      const to = String(p_to).trim();
      if (to && to.split(/\s*,\s*/).some((x) => !/^U[0-9a-f]{32}$/.test(x))) {
        fail('User ID ต้องขึ้นต้นด้วย U ตามด้วยตัวอักษร 32 ตัว (หลายคนคั่นด้วย ,)');
      }
      await putSecret(env, 'line_to', to);
    }
    if (s) {
      if (!/^[0-9a-f]{32}$/.test(s)) fail('Channel secret ต้องเป็นตัวอักษร 32 ตัว');
      await putSecret(env, 'line_channel_secret', s);
    }
    return null;
  },

  async line_schedule(env, u) {
    owner(u);
    return {
      daily: (await getSecret(env, 'sched_daily')) || '20:00',
      remind: (await getSecret(env, 'sched_remind')) || '09:00',
    };
  },

  async set_line_schedule(env, u, { p_daily, p_remind }) {
    owner(u);
    const ok = (x: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x);
    if (p_daily && String(p_daily).trim()) {
      if (!ok(String(p_daily).trim())) fail('รูปแบบเวลาไม่ถูกต้อง');
      await putSecret(env, 'sched_daily', String(p_daily).trim());
    }
    if (p_remind && String(p_remind).trim()) {
      if (!ok(String(p_remind).trim())) fail('รูปแบบเวลาไม่ถูกต้อง');
      await putSecret(env, 'sched_remind', String(p_remind).trim());
    }
    return MISC.line_schedule(env, u, {});
  },

  async cron_key(env, u, { p_new }) {
    owner(u);
    let k = await getSecret(env, 'cron_key');
    if (!k || p_new) {
      k = [...crypto.getRandomValues(new Uint8Array(24))].map((x) => x.toString(16).padStart(2, '0')).join('');
      await putSecret(env, 'cron_key', k);
    }
    return k;
  },

  async sms_secret_status(env, u) {
    owner(u);
    return {
      key: mask(await getSecret(env, 'sms_api_key')),
      secret: mask(await getSecret(env, 'sms_api_secret')),
    };
  },

  async set_sms_secrets(env, u, { p_key, p_secret }) {
    owner(u);
    const k = String(p_key || '').trim();
    const s = String(p_secret || '').trim();
    if (k) {
      if (k.length < 8) fail('API Key สั้นเกินไป ตรวจว่าคัดลอกมาครบ');
      await putSecret(env, 'sms_api_key', k);
    }
    if (s) {
      if (s.length < 8) fail('API Secret สั้นเกินไป ตรวจว่าคัดลอกมาครบ');
      await putSecret(env, 'sms_api_secret', s);
    }
    return null;
  },

  // ข้อมูลรถใช้ร่วมกันทุกสาขา จึงบอกทุกสาขาว่าคันไหนส่งแล้ว กันลูกค้าได้ข้อความซ้ำ (ไม่คืนเบอร์หรือข้อความ)
  async sms_recent(env) {
    return (
      await env.DB.prepare(
        `select vehicle_id,kind,max(sent_at) sent_at from sms_sent where ok=1 and vehicle_id is not null and sent_at>? group by 1,2`,
      )
        .bind(new Date(Date.now() - 45 * 864e5).toISOString())
        .all()
    ).results;
  },

  async line_notify_pickup(env, u, { p_bill_id, p_message }) {
    const billId = Number(p_bill_id);
    if (!billId) fail('ไม่พบบิล');
    const msg = String(p_message || '').trim();
    if (!msg) fail('กรุณาระบุข้อความที่จะส่ง');
    const bill = await env.DB.prepare('select branch_id,customer_id from bills where id=?')
      .bind(billId)
      .first<{ branch_id: number; customer_id: number | null }>();
    if (!bill) fail('ไม่พบบิล');
    if (!canSee(u, bill.branch_id)) fail('ไม่มีสิทธิ์เข้าถึงบิลของสาขาอื่น', 403);
    const cust = bill.customer_id
      ? await env.DB.prepare('select line_user_id from customers where id=?')
          .bind(bill.customer_id)
          .first<{ line_user_id: string | null }>()
      : null;
    if (!cust?.line_user_id) return { ok: false, error: 'ลูกค้ายังไม่ได้ผูก LINE OA' };
    const token = await getSecret(env, 'line_token');
    if (!token) return { ok: false, error: 'ยังไม่ได้ตั้งค่า LINE Channel Access Token' };
    const r = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ to: cust.line_user_id, messages: [{ type: 'text', text: msg }] }),
    });
    if (r.ok) return { ok: true };
    return { ok: false, error: 'ส่ง LINE ไม่สำเร็จ (' + r.status + ')' };
  },

  ...NOTIFY,
};
