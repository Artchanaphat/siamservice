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
import { userRole, type AuthUser, type StaffMember } from '../lib/types.ts';
import { api, friendlyErr } from '../lib/api.ts';

export interface LoginPageProps {
  onLoggedIn: (user: AuthUser) => void;
  initialMessage?: string;
}

function SiamLogo({ size = 40 }: { size?: number }) {
  return (
    <img
      src="/logo.png"
      alt="ตรอ.สยามเซอร์วิส"
      width={size}
      height={size}
      className="shrink-0 rounded-full bg-white p-0.5 object-contain ring-1 ring-slate-200"
      style={{ width: size, height: size }}
    />
  );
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
        role: userRole(st),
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
    <div className="grid min-h-screen grid-cols-1 bg-canvas lg:grid-cols-12">
      {/* Left Executive Brand Panel (Desktop) */}
      <aside className="relative hidden flex-col justify-between overflow-hidden border-r border-sky-100 bg-sky-50 px-10 py-10 text-slate-700 lg:col-span-5 lg:flex xl:px-14 xl:py-12">
        {/* Brand Lockup */}
        <div className="relative z-10 flex items-center gap-3">
          <SiamLogo size={42} />
          <div>
            <div className="text-base font-bold tracking-tight text-slate-900">SiamService</div>
            <div className="text-xs text-slate-600">ระบบบริหารงาน ตรอ.</div>
          </div>
        </div>

        {/* Center Headline + 3 Restrained Pillars */}
        <div className="relative z-10 my-auto py-10">
          <h1 className="text-balance text-3xl font-bold leading-tight tracking-tight text-slate-900">
            ระบบบริหารจัดการสถานตรวจสภาพรถครบวงจร
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-slate-600">
            ออกแบบเฉพาะสำหรับสถานตรวจสภาพรถเอกชน (ตรอ.) และตัวแทนต่อภาษี–พ.ร.บ.
            ให้ทำงานหน้าร้านได้รวดเร็ว แม่นยำ และตรวจสอบบัญชีได้ทุกขั้นตอน
          </p>

          <div className="mt-8 space-y-5 border-t border-sky-200 pt-7">
            {FEATURE_PILLARS.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="flex items-start gap-3.5">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-sky-600 ring-1 ring-sky-100">
                    <Icon className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{item.title}</div>
                    <div className="mt-0.5 text-xs leading-relaxed text-slate-600">{item.desc}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer Version Badge */}
        <div className="relative z-10 flex items-center justify-between border-t border-sky-200 pt-5 text-xs text-slate-600">
          <span>© {new Date().getFullYear()} SiamService</span>
          <span className="font-medium">
            SiamService Cloud · v2.0
          </span>
        </div>
      </aside>

      {/* Right Form Surface */}
      <main className="flex flex-col items-center justify-center px-4 py-8 sm:px-8 lg:col-span-7">
        {/* Compact Mobile Brand Header */}
        <div className="mb-6 flex flex-col items-center text-center lg:hidden">
          <SiamLogo size={52} />
          <h1 className="mt-3 text-xl font-bold tracking-tight text-slate-900">
            SiamService · ตรอ.สยามเซอร์วิส
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            ระบบบริหารจัดการสถานตรวจสภาพรถครบวงจร
          </p>
        </div>

        {/* Formal Login Card */}
        <div className="saas-card w-full max-w-[420px] p-6 sm:p-8">
          <div className="mb-6">
            <h2 className="text-xl font-bold tracking-tight text-slate-900">เข้าสู่ระบบ</h2>
            <p className="mt-1 text-sm text-slate-500">
              ลงชื่อเข้าใช้งานด้วยบัญชีพนักงานของสาขา
            </p>
          </div>

          {initialMessage && !errorMsg && (
            <div
              role="status"
              className="mb-5 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>{initialMessage}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-700"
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
                  className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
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
                  className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-600"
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

          <p className="text-center text-xs text-slate-500">
            บัญชีพนักงานสร้างโดยผู้ดูแลระบบหรือเจ้าของกิจการ
          </p>
        </div>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-slate-400 lg:hidden">
          <ShieldCheck className="h-3.5 w-3.5 text-sky-600" />
          <span>SiamService Cloud · v2.0</span>
        </div>
      </main>
    </div>
  );
}
