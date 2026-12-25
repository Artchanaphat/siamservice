// ล็อกอินด้วยชื่อผู้ใช้/รหัสผ่าน: รหัสผ่านเก็บเป็น PBKDF2-SHA256 (100,000 รอบ), โทเคนเก็บเป็น SHA-256
import type { AuthUser, Env, Role } from '../env.ts';

const enc = new TextEncoder();
const b64 = (u: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(u instanceof ArrayBuffer ? u : u.buffer, u instanceof ArrayBuffer ? 0 : u.byteOffset, u.byteLength)));
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const now = (): string => new Date().toISOString();

export const sha256 = async (s: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');

async function pbkdf2(pw: string, salt: Uint8Array, iter: number): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, k, 256);
}

export async function hashPw(pw: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const it = 100000;
  return `pbkdf2$${it}$${b64(salt)}$${b64(await pbkdf2(pw, salt, it))}`;
}

export async function checkPw(pw: string, h: string | null | undefined): Promise<boolean> {
  if (!h) return false;
  const [k, it, s, d] = h.split('$');
  if (k !== 'pbkdf2' || !it || !s || !d) return false;
  const x = b64(await pbkdf2(pw, unb64(s), +it));
  if (x.length !== d.length) return false;
  let r = 0;
  for (let i = 0; i < x.length; i++) r |= x.charCodeAt(i) ^ d.charCodeAt(i);
  return r === 0;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
  }
}

export function fail(msg: string, status = 400): never {
  throw new HttpError(status, msg);
}

const DAYS = (d: number): string => new Date(Date.now() + d * 864e5).toISOString();

export async function newSession(env: Env, uid: string, remember: boolean): Promise<string> {
  const tok = b64(crypto.getRandomValues(new Uint8Array(32))).replace(
    /[+/=]/g,
    (c) => ({ '+': '-', '/': '_', '=': '' })[c] ?? '',
  );
  await env.DB.prepare('insert into sessions (token_hash,user_id,expires_at,last_seen) values (?,?,?,?)')
    .bind(await sha256(tok), uid, DAYS(remember ? 30 : 1), now())
    .run();
  await env.DB.prepare('delete from sessions where expires_at < ?').bind(now()).run();
  return tok;
}

interface SessionRow {
  token_hash: string;
  expires_at: string;
  created_at: string;
  user_id: string;
  username: string;
  full_name: string;
  role: Role;
  branch_id: number | null;
  perm?: string;
  active: number;
}

// อ่านผู้ใช้จาก Authorization: Bearer <token> (ยืดอายุอัตโนมัติ)
// จำผู้ใช้ที่ตรวจแล้วไว้ 30 วินาที ลดการถามฐานข้อมูลทุกคำขอ
const WHO = new Map<string, { u: AuthUser; until: number }>();

export const forget = (th?: string): void => {
  if (th) WHO.delete(th);
  else WHO.clear();
};

export async function who(env: Env, req: Request): Promise<AuthUser | null> {
  const h = req.headers.get('authorization') || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!tok) return null;
  const th = await sha256(tok);
  const c = WHO.get(th);
  if (c && c.until > Date.now()) return c.u;

  const r = await env.DB.prepare(
    `select s.token_hash,s.expires_at,s.created_at,st.* from sessions s join staff st on st.user_id=s.user_id where s.token_hash=?`,
  )
    .bind(th)
    .first<SessionRow>();
  if (!r || r.expires_at < now() || !r.active) return null;

  const life = new Date(r.expires_at).getTime() - new Date(r.created_at).getTime();
  if (new Date(r.expires_at).getTime() - Date.now() < life / 2) {
    await env.DB.prepare('update sessions set expires_at=?,last_seen=? where token_hash=?')
      .bind(new Date(Date.now() + life).toISOString(), now(), th)
      .run();
  }
  const u: AuthUser = {
    uid: r.user_id,
    username: r.username,
    name: r.full_name || r.username,
    role: r.perm === 'acct' ? 'acct' : r.role,
    branch: r.perm === 'acct' ? null : r.branch_id,
    token_hash: th,
  };
  if (WHO.size > 500) WHO.clear();
  WHO.set(th, { u, until: Date.now() + 30e3 });
  return u;
}

export const need = (u: AuthUser | null): AuthUser => {
  if (!u) fail('กรุณาเข้าสู่ระบบใหม่', 401);
  return u;
};

export const canSee = (u: AuthUser | null, b: number | string | null | undefined): boolean =>
  !!u && (u.role === 'owner' || (b != null && u.branch != null && +b === +u.branch));

/** เจ้าของ หรือฝ่ายบัญชี (อ่านอย่างเดียว) */
export const canAudit = (u: AuthUser | null): boolean => !!u && (u.role === 'owner' || u.role === 'acct');

export const isMgr = (u: AuthUser | null): boolean => !!u && (u.role === 'owner' || u.role === 'head');

export const requireOwner = (u: AuthUser | null, msg = 'เฉพาะเจ้าของร้านเท่านั้น'): void => {
  if (!u || u.role !== 'owner') fail(msg, 403);
};
