import { Hono } from 'hono';
import type { AppEnv, Env } from '../env.ts';
import { checkPw, fail, forget, hashPw, need, newSession, who } from '../lib/auth.ts';

const SB_URL = 'https://plilxmgripxmebvjafmj.supabase.co';
const SB_KEY = 'sb_publishable_38gR_gKTmCYqC3RYMcFpmQ_arM3dFxw';

interface StaffRow {
  user_id: string;
  username: string;
  full_name: string;
  role: string;
  branch_id: number | null;
  active: number;
  pw_hash: string | null;
}

async function fromSupabase(env: Env, un: string, pw: string): Promise<StaffRow | null> {
  try {
    const r = await fetch(SB_URL + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: SB_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ email: un + '@siam.app', password: pw }),
    });
    if (!r.ok) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = (await r.json()) as any;
    const h = { apikey: SB_KEY, authorization: 'Bearer ' + t.access_token };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const st = ((await (await fetch(SB_URL + '/rest/v1/staff?select=user_id,username,full_name,role,branch_id,active&user_id=eq.' + t.user.id, { headers: h })).json()) as any[])[0];
    if (!st) return null;
    if (
      !(await env.DB.prepare('select 1 from branches limit 1').first()) ||
      (st.branch_id != null && !(await env.DB.prepare('select 1 from branches where id=?').bind(st.branch_id).first()))
    ) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const bs = (await (await fetch(SB_URL + '/rest/v1/branches?select=*', { headers: h })).json()) as any[];
      for (const b of bs) {
        await env.DB.prepare(
          'insert or ignore into branches (id,code,name,address,phone,line_id,sms_credit,active,promptpay,created_at) values (?,?,?,?,?,?,?,?,?,?)',
        )
          .bind(b.id, b.code, b.name, b.address || '', b.phone || '', b.line_id || '', b.sms_credit || 0, b.active ? 1 : 0, b.promptpay || '', new Date(b.created_at).toISOString())
          .run();
      }
    }
    const hp = await hashPw(pw);
    await env.DB.prepare(
      `insert into staff (user_id,username,full_name,role,branch_id,active,pw_hash) values (?,?,?,?,?,?,?) on conflict(user_id) do update set pw_hash=excluded.pw_hash`,
    )
      .bind(st.user_id, st.username, st.full_name || '', st.role, st.branch_id, st.active ? 1 : 0, hp)
      .run();
    return env.DB.prepare('select * from staff where user_id=?').bind(st.user_id).first<StaffRow>();
  } catch (e) {
    console.warn('supabase login', e);
    return null;
  }
}

export const authRoute = new Hono<AppEnv>();

authRoute.post('/login', async (c) => {
  const { username, password, remember } = (await c.req.json()) as {
    username?: string;
    password?: string;
    remember?: boolean;
  };
  const un = String(username || '').trim().toLowerCase().replace(/@siam\.app$/, '');
  if (!un || !password) fail('กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');

  let st = await c.env.DB.prepare('select * from staff where lower(username)=?').bind(un).first<StaffRow>();
  const noBr = !(await c.env.DB.prepare('select 1 from branches limit 1').first());
  if ((!st || !st.pw_hash || noBr) && c.env.SB_URL !== 'off') {
    const sb = await fromSupabase(c.env, un, String(password));
    if (sb) st = sb;
  }
  if (!st || !(await checkPw(String(password), st.pw_hash))) fail('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 401);
  if (!st.active) fail('บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อเจ้าของร้าน', 403);
  const token = await newSession(c.env, st.user_id, !!remember);
  return c.json({ token, user: { id: st.user_id } });
});

authRoute.all('/me', async (c) => {
  const u = await who(c.env, c.req.raw);
  return c.json({ user: u ? { id: u.uid } : null });
});

authRoute.post('/logout', async (c) => {
  const u = await who(c.env, c.req.raw);
  if (u && u.token_hash) {
    forget(u.token_hash);
    await c.env.DB.prepare('delete from sessions where token_hash=?').bind(u.token_hash).run();
  }
  return c.json({ ok: true });
});

authRoute.post('/password', async (c) => {
  const u = need(await who(c.env, c.req.raw));
  const { password } = (await c.req.json()) as { password?: string };
  if (String(password || '').length < 6) fail('รหัสผ่านสั้นหรือง่ายเกินไป ต้องมีอย่างน้อย 6 ตัว');
  const st = await c.env.DB.prepare('select pw_hash from staff where user_id=?').bind(u.uid).first<{ pw_hash: string | null }>();
  if (await checkPw(String(password), st?.pw_hash)) fail('รหัสใหม่ต้องไม่ซ้ำกับรหัสเดิม');
  await c.env.DB.prepare('update staff set pw_hash=? where user_id=?')
    .bind(await hashPw(String(password)), u.uid)
    .run();
  await c.env.DB.prepare('delete from sessions where user_id=? and token_hash<>?').bind(u.uid, u.token_hash || '').run();
  forget();
  return c.json({ ok: true });
});
