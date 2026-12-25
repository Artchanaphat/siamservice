// ฟังก์ชันฝั่งเซิร์ฟเวอร์ (แทน Supabase RPC) — ชื่อและพารามิเตอร์เหมือนเดิม หน้าเว็บจึงเรียกได้โดยไม่ต้องแก้
import { Hono } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env.ts';
import { fail, forget, hashPw, need, who } from '../lib/auth.ts';
import { log } from '../lib/hooks.ts';
import { BILL } from './rpc_bills.ts';
import { MONEY } from './rpc_money.ts';
import { MISC } from './rpc_misc.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RpcHandler = (env: Env, u: AuthUser, args?: any, req?: Request) => Promise<unknown>;

export const RPC: Record<string, RpcHandler> = {
  async create_staff(env, u, a = {}) {
    if (u.role !== 'owner') fail('เฉพาะเจ้าของร้านเท่านั้นที่สร้างบัญชีได้', 403);
    const un = String(a.p_username || '').trim().toLowerCase();
    const pw = String(a.p_password || '');
    const role = a.p_role;
    if (!/^[a-z0-9._-]{3,30}$/.test(un)) fail('ชื่อผู้ใช้ต้องเป็นภาษาอังกฤษหรือตัวเลข 3-30 ตัว');
    if (pw.length < 6) fail('รหัสผ่านต้องมีอย่างน้อย 6 ตัว');
    if (!['owner', 'head', 'staff', 'acct'].includes(role)) fail('ตำแหน่งไม่ถูกต้อง');
    if (role !== 'owner' && role !== 'acct' && a.p_branch == null) fail('กรุณาเลือกสาขา');
    if (await env.DB.prepare('select 1 from staff where lower(username)=?').bind(un).first()) fail('ชื่อผู้ใช้นี้มีอยู่แล้ว');

    const uid = crypto.randomUUID();
    const row = {
      user_id: uid,
      username: un,
      full_name: String(a.p_full_name || '').trim() || un,
      // ฝ่ายบัญชีเก็บเป็น staff + perm='acct' สาขาใช้แค่ให้ผ่านเงื่อนไขของตาราง (เห็นทุกสาขาอยู่แล้ว)
      role: role === 'acct' ? 'staff' : role,
      perm: role === 'acct' ? 'acct' : '',
      branch_id:
        role === 'owner'
          ? null
          : role === 'acct'
            ? +(a.p_branch ?? (await env.DB.prepare('select min(id) id from branches').first<{ id: number }>('id')) ?? 1)
            : +a.p_branch,
      active: 1,
    };
    await env.DB.prepare('insert into staff (user_id,username,full_name,role,branch_id,active,pw_hash,perm) values (?,?,?,?,?,1,?,?)')
      .bind(uid, un, row.full_name, row.role, row.branch_id, await hashPw(pw), row.perm)
      .run();
    await log(env, u, 'staff', 'insert', null, row);
    return uid;
  },

  async reset_staff_password(env, u, a = {}) {
    if (u.role !== 'owner') fail('เฉพาะเจ้าของร้านเท่านั้นที่ตั้งรหัสให้คนอื่นได้', 403);
    if (String(a.p_password || '').length < 6) fail('รหัสผ่านต้องมีอย่างน้อย 6 ตัว');
    const r = await env.DB.prepare('update staff set pw_hash=? where user_id=?')
      .bind(await hashPw(a.p_password), a.p_user)
      .run();
    if (!r.meta.changes) fail('ไม่พบบัญชีนี้');
    await env.DB.prepare('delete from sessions where user_id=?').bind(a.p_user).run();
    return null;
  },

  async set_staff_avatar_v1(env, u, a = {}) {
    const t = a.p_target_user;
    const p = a.p_avatar_path;
    const tg = await env.DB.prepare('select avatar_path from staff where user_id=? and active=1')
      .bind(t)
      .first<{ avatar_path: string | null }>();
    if (!tg || !(t === u.uid || u.role === 'owner')) fail('ไม่มีสิทธิ์แก้รูปพนักงานบัญชีนี้', 403);
    if (p != null) {
      if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(webp|png)$/.test(p) || p.split('/')[0] !== t) {
        fail('รูปแบบ path รูปพนักงานไม่ถูกต้อง');
      }
      if (!(await env.FILES.head('staff-avatars/' + p))) fail('ไม่พบไฟล์รูป กรุณาอัปโหลดรูปก่อน');
    }
    await env.DB.prepare('update staff set avatar_path=? where user_id=?').bind(p, t).run();
    return tg.avatar_path || null;
  },

  // หน้าตรวจระบบ: บน Cloudflare ทุกส่วนติดตั้งพร้อมกัน
  async schema_status() {
    return { s19: true, s20: true, s20cron: true, s21: true, s22: true };
  },

  ...BILL,
  ...MONEY,
  ...MISC,
};

export const rpcRoute = new Hono<AppEnv>();

rpcRoute.post('/:fn', async (c) => {
  const u = need(await who(c.env, c.req.raw));
  const fnName = c.req.param('fn');
  const fn = RPC[fnName];
  if (!fn) fail('could not find the function ' + fnName, 404);
  const args = await c.req.json().catch(() => ({}));
  const t0 = Date.now();
  const d = await fn(c.env, u, args || {}, c.req.raw);
  if (/staff/.test(fnName)) forget();
  // เวลาที่หลังบ้านใช้ ดูได้ใน DevTools (Network › Timing) ใช้หาว่าช้าที่ไหน
  return c.json({ data: d }, 200, { 'server-timing': `app;dur=${Date.now() - t0}` });
});
