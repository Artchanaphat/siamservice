/** acct = ฝ่ายบัญชี: ดูหน้าบัญชีและรายงานทุกสาขา แก้อะไรไม่ได้ (ในฐานข้อมูลเก็บเป็น staff.perm='acct') */
export type Role = 'owner' | 'head' | 'staff' | 'acct';

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS?: unknown;
  SB_URL?: string;
}

export interface AuthUser {
  uid: string;
  username: string;
  name: string;
  role: Role;
  branch: number | null;
  token_hash?: string;
}

export interface AppVariables {
  user: AuthUser | null;
}

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};
