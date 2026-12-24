import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Calculator,
  Eye,
  EyeOff,
  FileCheck2,
  Lock,
  LogIn,
  ShieldCheck,
  User,
  Wallet,
} from 'lucide-react';
import type { AuthUser, StaffMember } from '../lib/types.ts';
import { api, friendlyErr } from '../lib/api.ts';

export interface LoginPageProps {
  onLoggedIn: (user: AuthUser) => void;
  initialMessage?: string;
}

const FEATURE_PILLARS = [
  {
    icon: Calculator,
    title: 'คำนวณภาษี–พ.ร.บ. อัตโนมัติแม่นยำ',
    desc: 'รองรับรถยนต์ทุกประเภท รถจักรยานยนต์ และรถไฟฟ้า พร้อมส่วนลดตามอายุรถและค่าปรับล่าช้า',
  },
  {
    icon: Wallet,
    title: 'คุมเงินสด–โอนหลายสาขาแบบเรียลไทม์',
    desc: 'แยกลิ้นชักพนักงาน ตรวจสอบเงินโอนเข้าบัญชี และสรุปยอดปิดวันได้แม่นยำทุกสาขา',
  },
  {
    icon: FileCheck2,
    title: 'พิมพ์ใบเสร็จ A4 และแจ้งเตือน LINE อัตโนมัติ',
    desc: 'รองรับใบเสร็จแบ่งครึ่ง A4 พร้อม QR พร้อมเพย์ ติดตามงานขนส่ง และแจ้งเตือนต่ออายุ',
  },
] as const;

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
    <div className="grid min-h-screen grid-cols-1 bg-[#FAFAFA] lg:grid-cols-12">
      {/* Left Executive Brand Panel (Desktop) — Deep Obsidian Monochrome */}
      <aside className="relative hidden flex-col justify-between overflow-hidden border-r border-[#262A34] bg-[#111318] px-10 py-10 text-zinc-100 lg:col-span-5 lg:flex xl:px-14 xl:py-12">
        {/* Subtle architectural hairline grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'linear-gradient(to right, #262A34 1px, transparent 1px), linear-gradient(to bottom, #262A34 1px, transparent 1px)',
            backgroundSize: '40px 40px',
          }}
        />

        {/* Brand Lockup with Official Circular Logo */}
        <div className="relative z-10 flex items-center gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white p-0.5 ring-2 ring-white/85">
            <img
              src="/logo.png"
              alt="ตรอ.สยามเซอร์วิส"
              className="h-full w-full rounded-full object-cover"
            />
          </div>
          <div>
            <div className="text-base font-bold tracking-tight text-white">SiamService</div>
            <div className="text-xs text-[#A1A1AA]">ระบบบริหารงาน ตรอ.</div>
          </div>
        </div>

        {/* Center Headline + 3 Restrained Pillars */}
        <div className="relative z-10 my-auto py-10">
          <div className="inline-flex items-center gap-1.5 rounded-md border border-[#262A34] bg-[#1A1D24] px-2.5 py-1 text-[11px] font-semibold text-zinc-300">
            <ShieldCheck className="h-3.5 w-3.5 text-zinc-400" />
            ตรอ.สยามเซอร์วิส · แพลตฟอร์มบริหารหน้าร้าน
          </div>
          <h1 className="mt-4 text-3xl font-bold leading-tight tracking-tight text-white">
            ระบบบริหารจัดการสถานตรวจสภาพรถครบวงจร
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-[#A1A1AA]">
            ออกแบบเฉพาะสำหรับสถานตรวจสภาพรถเอกชน (ตรอ.) และตัวแทนต่อภาษี–พ.ร.บ.
            ให้ทำงานหน้าร้านได้รวดเร็ว แม่นยำ และตรวจสอบบัญชีได้ทุกขั้นตอน
          </p>

          <div className="mt-8 space-y-5 border-t border-[#262A34] pt-7">
            {FEATURE_PILLARS.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="flex items-start gap-3.5">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#262A34] bg-[#1A1D24] text-zinc-300">
                    <Icon className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-white">{item.title}</div>
                    <div className="mt-0.5 text-xs leading-relaxed text-[#A1A1AA]">{item.desc}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer Version Badge */}
        <div className="relative z-10 flex items-center justify-between border-t border-[#262A34] pt-5 text-xs text-zinc-500">
          <span>© {new Date().getFullYear()} SiamService</span>
          <span className="rounded border border-[#262A34] bg-[#1A1D24] px-2 py-0.5 font-medium text-zinc-400">
            SiamService Cloud · v2.0
          </span>
        </div>
      </aside>

      {/* Right Form Surface — Alabaster #FAFAFA */}
      <main className="flex flex-col items-center justify-center px-4 py-8 sm:px-8 lg:col-span-7">
        {/* Compact Mobile Brand Header */}
        <div className="mb-6 flex flex-col items-center text-center lg:hidden">
          <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-full bg-white p-0.5 shadow-sm ring-1 ring-zinc-200">
            <img
              src="/logo.png"
              alt="ตรอ.สยามเซอร์วิส"
              className="h-full w-full rounded-full object-cover"
            />
          </div>
          <h1 className="mt-3 text-xl font-bold tracking-tight text-[#09090B]">
            SiamService · ตรอ.สยามเซอร์วิส
          </h1>
          <p className="mt-0.5 text-xs text-[#71717A]">
            ระบบบริหารจัดการสถานตรวจสภาพรถครบวงจร
          </p>
        </div>

        {/* Formal Login Card */}
        <div className="saas-card w-full max-w-[420px] p-6 sm:p-8">
          <div className="mb-6">
            <h2 className="text-xl font-bold tracking-tight text-[#09090B]">เข้าสู่ระบบ</h2>
            <p className="mt-1 text-sm text-[#71717A]">
              ลงชื่อเข้าใช้งานด้วยบัญชีพนักงานของสาขา
            </p>
          </div>

          {initialMessage && !errorMsg && (
            <div
              role="status"
              className="mb-5 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-sm text-amber-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span>{initialMessage}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50/70 px-3.5 py-3 text-sm text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-username" className="saas-label">
                ชื่อผู้ใช้
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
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
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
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
                  className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-0.5">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#52525B] select-none">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                  disabled={loading}
                  className="h-4 w-4 rounded border-zinc-300 text-[#18181B] accent-[#18181B] focus:ring-[#18181B]"
                />
                จำการเข้าสู่ระบบบนเครื่องนี้
              </label>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="saas-btn-primary mt-2 min-h-[44px] w-full"
            >
              <LogIn className="h-4 w-4" />
              {loading ? 'กำลังตรวจสอบข้อมูล...' : 'เข้าสู่ระบบ'}
            </button>
          </form>

          <div className="saas-divider my-5" />

          <p className="text-center text-xs text-[#71717A]">
            บัญชีพนักงานสร้างโดยผู้ดูแลระบบหรือเจ้าของกิจการ
          </p>
        </div>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-zinc-400 lg:hidden">
          <ShieldCheck className="h-3.5 w-3.5 text-[#18181B]" />
          <span>SiamService Cloud · v2.0</span>
        </div>
      </main>
    </div>
  );
}
