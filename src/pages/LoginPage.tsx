import { useState, type FormEvent } from 'react';
import { AlertCircle, Eye, EyeOff, Lock, LogIn, ShieldCheck, User } from 'lucide-react';
import type { AuthUser, StaffMember } from '../lib/types.ts';
import { api, friendlyErr } from '../lib/api.ts';

export interface LoginPageProps {
  onLoggedIn: (user: AuthUser) => void;
  initialMessage?: string;
}

export function LoginPage({ onLoggedIn, initialMessage }: LoginPageProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanUser = username.trim();
    if (!cleanUser || !password) {
      setErrorMsg('กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    try {
      const loginRes = await api.auth.login(cleanUser, password, remember);
      if (loginRes.error || !loginRes.data?.user?.id) {
        setErrorMsg(friendlyErr(loginRes.error, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'));
        return;
      }

      const uid = loginRes.data.user.id;
      const staffRes = await api
        .from<StaffMember>('staff')
        .select('*')
        .eq('user_id', uid)
        .single();

      if (staffRes.error || !staffRes.data) {
        setErrorMsg(friendlyErr(staffRes.error, 'ไม่พบข้อมูลบัญชีพนักงานในระบบ'));
        return;
      }

      const st = staffRes.data;
      if (!st.active) {
        setErrorMsg('บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อเจ้าของร้าน');
        return;
      }

      onLoggedIn({
        uid: st.user_id,
        username: st.username,
        name: st.full_name || st.username,
        role: st.role,
        branchId: st.branch_id ?? null,
        avatarPath: st.avatar_path ?? null,
      });
    } catch (err) {
      setErrorMsg(friendlyErr(err, 'เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-[#0b1220] px-4 py-10">
      {/* Subtle Ambient Sky Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-36 left-1/2 h-[420px] w-[620px] -translate-x-1/2 rounded-full bg-sky-500/15 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-40 right-1/4 h-[340px] w-[480px] rounded-full bg-[#14248f]/25 blur-3xl"
      />

      <div className="relative z-10 w-full max-w-[420px]">
        {/* Brand Emblem */}
        <div className="mb-7 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#00adef] to-[#14248f] text-lg font-bold tracking-tight text-white shadow-lg shadow-sky-500/25 ring-1 ring-white/15">
            ตรอ.
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-white">
            ตรอ.สยามเซอร์วิส
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            ระบบบริหารงานหน้าร้าน ต่อภาษี พ.ร.บ. ตรวจสภาพ และประกันภัย
          </p>
        </div>

        {/* White Elevated Card */}
        <div className="rounded-2xl border border-slate-200/90 bg-white p-6 shadow-2xl shadow-slate-950/40 sm:p-8">
          <div className="mb-5">
            <h2 className="text-base font-bold text-slate-900">เข้าสู่ระบบพนักงาน</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              กรอกชื่อผู้ใช้และรหัสผ่านเพื่อเข้าใช้งานระบบหน้าร้าน
            </p>
          </div>

          {initialMessage && !errorMsg && (
            <div
              role="status"
              className="mb-5 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>{initialMessage}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-username" className="saas-label">
                ชื่อผู้ใช้
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  id="login-username"
                  type="text"
                  autoComplete="username"
                  autoFocus
                  disabled={loading}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="กรอกชื่อผู้ใช้"
                  className="saas-input h-11 pl-10"
                />
              </div>
            </div>

            <div>
              <label htmlFor="login-password" className="saas-label">
                รหัสผ่าน
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  disabled={loading}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="กรอกรหัสผ่าน"
                  className="saas-input h-11 pl-10 pr-11"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                  className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-0.5">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-600 select-none">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                  disabled={loading}
                  className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                จำการเข้าสู่ระบบบนเครื่องนี้
              </label>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="saas-btn-primary mt-2 min-h-[46px] w-full shadow-sky-600/20"
            >
              <LogIn className="h-4 w-4" />
              {loading ? 'กำลังตรวจสอบข้อมูล...' : 'เข้าสู่ระบบ'}
            </button>
          </form>
        </div>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-slate-500">
          <ShieldCheck className="h-3.5 w-3.5 text-sky-400" />
          <span>SiamService POS v2 · เชื่อมต่อปลอดภัย</span>
        </div>
      </div>
    </div>
  );
}
