import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BarChart3,
  Bell,
  Building2,
  Calculator,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  Crown,
  Download,
  FileText,
  History,
  Home,
  KeyRound,
  Landmark,
  LogOut,
  Menu,
  PlusCircle,
  Receipt,
  Search,
  Settings,
  Shield,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { AuthUser, Branch, NavPage } from '../lib/types.ts';
import { TH_DAYS, TH_MONTHS_FULL, formatTimeHM, money } from '../lib/format.ts';

export interface NavAlertItem {
  key: string;
  label: string;
  count: number;
  tone?: 'sky' | 'amber' | 'rose' | 'violet';
  onClick?: () => void;
}

export interface TodaySummary {
  billCount: number;
  paidToday: number;
  debtCount: number;
  dltWaiting: number;
  pendingTransfers?: number;
}

export interface LayoutProps {
  user: AuthUser;
  branches: Branch[];
  currentBranch: Branch | null;
  onSelectBranch?: (branchId: number) => void;
  activePage: NavPage;
  onNavigate: (page: NavPage) => void;
  onSearch?: (query: string) => void;
  searchValue?: string;
  badges?: Partial<Record<NavPage, number>>;
  alerts?: NavAlertItem[];
  todaySummary?: TodaySummary;
  queueEnabled?: boolean;
  onChangePassword?: () => void;
  onLogout: () => void;
  children: ReactNode;
}

interface NavDef {
  page: NavPage;
  label: string;
  shortLabel?: string;
  icon: typeof Home;
  ownerOnly?: boolean;
  staffOnly?: boolean;
  group: 'main' | 'finance' | 'tools' | 'admin';
}

const NAV_ITEMS: NavDef[] = [
  { page: 'home', label: 'หน้าหลัก', shortLabel: 'หน้าหลัก', icon: Home, group: 'main' },
  { page: 'owner', label: 'ภาพรวมเจ้าของ', icon: Crown, ownerOnly: true, group: 'main' },
  { page: 'add', label: 'เปิดบิลใหม่', shortLabel: 'เปิดบิล', icon: PlusCircle, group: 'main' },
  { page: 'cust', label: 'ลูกค้าและรถ', shortLabel: 'ลูกค้า', icon: Users, group: 'main' },
  { page: 'queue', label: 'คิวตรวจสภาพ', icon: ClipboardCheck, group: 'main' },
  { page: 'track', label: 'ติดตามงาน', shortLabel: 'ติดตาม', icon: ClipboardList, group: 'main' },
  { page: 'dlt', label: 'งานขนส่ง', icon: Truck, group: 'main' },
  { page: 'docs', label: 'เอกสารรับ-ส่ง', icon: FileText, group: 'main' },
  { page: 'close', label: 'ปิดยอดประจำวัน', shortLabel: 'ปิดยอด', icon: Wallet, group: 'finance' },
  { page: 'income', label: 'รายได้ + ยอดค้าง', icon: Receipt, group: 'finance' },
  { page: 'remit', label: 'เงินนำส่ง', icon: Landmark, group: 'finance' },
  { page: 'inst', label: 'ประกัน / ค่าคอม', icon: Shield, group: 'finance' },
  { page: 'expense', label: 'รายจ่ายร้าน', icon: Wallet, group: 'finance' },
  { page: 'dash', label: 'สรุปรายเดือน', icon: BarChart3, group: 'finance' },
  { page: 'calc', label: 'คำนวณภาษี', icon: Calculator, group: 'tools' },
  { page: 'bell', label: 'แจ้งเตือน SMS / LINE', icon: Bell, group: 'tools' },
  { page: 'backup', label: 'ส่งออก Excel', icon: Download, group: 'tools' },
  { page: 'settings', label: 'ตั้งค่าระบบ', icon: Settings, ownerOnly: true, group: 'admin' },
  { page: 'audit', label: 'ประวัติการใช้งาน', icon: History, ownerOnly: true, group: 'admin' },
];

const MOBILE_BOTTOM_PAGES: NavPage[] = ['home', 'cust', 'add', 'track', 'close'];

const ROLE_LABELS: Record<AuthUser['role'], string> = {
  owner: 'เจ้าของกิจการ',
  head: 'หัวหน้าสาขา',
  staff: 'พนักงาน',
};

export function Layout({
  user,
  branches,
  currentBranch,
  onSelectBranch,
  activePage,
  onNavigate,
  onSearch,
  searchValue = '',
  badges = {},
  alerts = [],
  todaySummary,
  queueEnabled = true,
  onChangePassword,
  onLogout,
  children,
}: LayoutProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [localSearch, setLocalSearch] = useState(searchValue);
  const [now, setNow] = useState(() => new Date());

  const bellRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLocalSearch(searchValue);
  }, [searchValue]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 20_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (bellRef.current && !bellRef.current.contains(target)) setBellOpen(false);
      if (profileRef.current && !profileRef.current.contains(target)) setProfileOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        setBellOpen(false);
        setProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const isOwner = user.role === 'owner';
  const visibleItems = NAV_ITEMS.filter((item) => {
    if (item.ownerOnly && !isOwner) return false;
    if (item.page === 'queue' && !queueEnabled) return false;
    return true;
  });

  const activeAlerts = alerts.filter((a) => a.count > 0);
  const totalAlertCount = activeAlerts.length;

  const thaiDateStr = `วัน${TH_DAYS[now.getDay()]}ที่ ${now.getDate()} ${TH_MONTHS_FULL[now.getMonth()]} ${now.getFullYear() + 543}`;
  const thaiTimeStr = `${formatTimeHM(now)} น.`;

  const go = (page: NavPage) => {
    setDrawerOpen(false);
    onNavigate(page);
  };

  const renderGroup = (title: string | null, group: NavDef['group']) => {
    const items = visibleItems.filter((i) => i.group === group);
    if (!items.length) return null;
    return (
      <div className="space-y-0.5">
        {title && (
          <div className="px-3 pb-1 pt-3 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            {title}
          </div>
        )}
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = activePage === item.page;
          const badge = badges[item.page] ?? 0;
          return (
            <button
              key={item.page}
              type="button"
              onClick={() => go(item.page)}
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-sky-50 text-sky-700 ring-1 ring-sky-200/70'
                  : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
              }`}
            >
              <Icon
                className={`h-[18px] w-[18px] shrink-0 ${
                  isActive ? 'text-sky-600' : 'text-slate-400'
                }`}
              />
              <span className="flex-1 truncate">{item.label}</span>
              {badge > 0 && (
                <span className="rounded-full bg-rose-500 px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums">
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white">
      <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-sky-700 text-sm font-bold text-white shadow-sm">
          ตรอ.
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-base font-bold text-slate-900">สยามเซอร์วิส</div>
          <div className="truncate text-xs text-slate-500">ศูนย์ตรวจสภาพรถเอกชน</div>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="ปิดเมนู"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {branches.length > 0 && (
        <div className="border-b border-slate-100 px-3 py-2.5">
          {isOwner && branches.length > 1 && onSelectBranch ? (
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <Building2 className="h-4 w-4 shrink-0 text-sky-600" />
              <select
                value={currentBranch?.id ?? ''}
                onChange={(e) => onSelectBranch(Number(e.target.value))}
                className="w-full bg-transparent text-xs font-semibold text-slate-800 focus:outline-none"
                aria-label="เลือกสาขา"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="flex items-center gap-2 rounded-xl bg-sky-50/70 px-3 py-2 text-xs font-semibold text-sky-800">
              <Building2 className="h-4 w-4 shrink-0 text-sky-600" />
              <span className="truncate">{currentBranch?.name || 'สยามเซอร์วิส'}</span>
            </div>
          )}
        </div>
      )}

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-3" aria-label="เมนูหลัก">
        {renderGroup(null, 'main')}
        {renderGroup('การเงิน', 'finance')}
        {renderGroup('เครื่องมือ', 'tools')}
        {renderGroup('จัดการระบบ', 'admin')}
      </nav>

      {todaySummary && (
        <div className="border-t border-slate-100 p-3">
          <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200/70">
            <div className="mb-2 text-xs font-semibold text-slate-500">สรุปงานวันนี้</div>
            <div className="space-y-1.5 text-xs">
              <button
                type="button"
                onClick={() => go('income')}
                className="flex w-full items-center justify-between text-slate-600 hover:text-sky-700"
              >
                <span>บิลวันนี้</span>
                <span className="font-semibold text-slate-900 tabular-nums">
                  {todaySummary.billCount} บิล
                </span>
              </button>
              <button
                type="button"
                onClick={() => go('income')}
                className="flex w-full items-center justify-between text-slate-600 hover:text-sky-700"
              >
                <span>รับชำระวันนี้</span>
                <span className="font-semibold text-emerald-700 tabular-nums">
                  {money(todaySummary.paidToday).replace(/\.00$/, '')} ฿
                </span>
              </button>
              <button
                type="button"
                onClick={() => go('income')}
                className="flex w-full items-center justify-between text-slate-600 hover:text-sky-700"
              >
                <span>ค้างชำระวันนี้</span>
                <span
                  className={`font-semibold tabular-nums ${
                    todaySummary.debtCount > 0 ? 'text-rose-600' : 'text-slate-900'
                  }`}
                >
                  {todaySummary.debtCount} บิล
                </span>
              </button>
              <button
                type="button"
                onClick={() => go('dlt')}
                className="flex w-full items-center justify-between text-slate-600 hover:text-sky-700"
              >
                <span>ขนส่งรอยื่น</span>
                <span className="font-semibold text-slate-900 tabular-nums">
                  {todaySummary.dltWaiting} คัน
                </span>
              </button>
              {(todaySummary.pendingTransfers ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => go('close')}
                  className="flex w-full items-center justify-between text-amber-700 hover:text-amber-800"
                >
                  <span>โอนรอตรวจ</span>
                  <span className="font-bold tabular-nums">
                    {todaySummary.pendingTransfers} รายการ
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden w-64 shrink-0 border-r border-slate-200/80 lg:fixed lg:inset-y-0 lg:left-0 lg:block">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div
          className="no-print fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
        >
          <div
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-[1px]"
            onClick={() => setDrawerOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] shadow-2xl">{sidebarContent}</div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        {/* Topbar */}
        <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-slate-200/80 bg-white/95 px-4 backdrop-blur sm:px-6">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="เปิดเมนู"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>

          {/* Search */}
          <form
            className="relative flex-1 max-w-md"
            onSubmit={(e) => {
              e.preventDefault();
              onSearch?.(localSearch);
            }}
          >
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={localSearch}
              onChange={(e) => {
                setLocalSearch(e.target.value);
                onSearch?.(e.target.value);
              }}
              placeholder="ค้นหาทะเบียนรถ / ชื่อลูกค้า / เบอร์โทร"
              className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400 transition-colors focus:border-sky-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/20"
            />
          </form>

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            {/* Live Thai Date & Time */}
            <div className="hidden text-right text-xs leading-tight xl:block">
              <div className="font-medium text-slate-700">{thaiDateStr}</div>
              <div className="text-slate-400 tabular-nums">{thaiTimeStr}</div>
            </div>

            {/* Alert Bell */}
            <div className="relative" ref={bellRef}>
              <button
                type="button"
                onClick={() => setBellOpen((o) => !o)}
                aria-label="รายการแจ้งเตือน"
                aria-expanded={bellOpen}
                className="relative flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 transition-colors hover:bg-slate-100"
              >
                <Bell className="h-5 w-5" />
                {totalAlertCount > 0 && (
                  <span className="absolute right-1.5 top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white tabular-nums">
                    {totalAlertCount}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-2 w-80 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
                  <div className="border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-800">
                    รายการแจ้งเตือน
                  </div>
                  <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
                    {activeAlerts.length === 0 ? (
                      <div className="px-4 py-8 text-center text-sm text-slate-400">
                        ไม่มีรายการที่ต้องติดตาม
                      </div>
                    ) : (
                      activeAlerts.map((a) => (
                        <button
                          key={a.key}
                          type="button"
                          onClick={() => {
                            setBellOpen(false);
                            a.onClick?.();
                          }}
                          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm transition-colors hover:bg-slate-50"
                        >
                          <span className="text-slate-700">{a.label}</span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
                              a.tone === 'rose'
                                ? 'bg-rose-100 text-rose-700'
                                : a.tone === 'amber'
                                  ? 'bg-amber-100 text-amber-800'
                                  : a.tone === 'violet'
                                    ? 'bg-violet-100 text-violet-700'
                                    : 'bg-sky-100 text-sky-700'
                            }`}
                          >
                            {a.count}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Profile Dropdown */}
            <div className="relative" ref={profileRef}>
              <button
                type="button"
                onClick={() => setProfileOpen((o) => !o)}
                aria-expanded={profileOpen}
                className="flex h-10 items-center gap-2 rounded-xl border border-slate-200/80 bg-white px-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-sky-100 text-xs font-bold text-sky-700">
                  {user.name.slice(0, 1) || 'U'}
                </span>
                <span className="hidden max-w-[120px] truncate sm:inline">{user.name}</span>
                <ChevronDown className="h-4 w-4 text-slate-400" />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-60 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
                  <div className="border-b border-slate-100 bg-slate-50/70 px-4 py-3">
                    <div className="text-sm font-semibold text-slate-900">{user.name}</div>
                    <div className="text-xs text-slate-500">
                      {ROLE_LABELS[user.role]} · {currentBranch?.name || 'ทุกสาขา'}
                    </div>
                  </div>
                  <div className="p-1.5">
                    {onChangePassword && (
                      <button
                        type="button"
                        onClick={() => {
                          setProfileOpen(false);
                          onChangePassword();
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
                      >
                        <KeyRound className="h-4 w-4 text-slate-400" />
                        เปลี่ยนรหัสผ่าน
                      </button>
                    )}
                    {isOwner && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setProfileOpen(false);
                            go('settings');
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
                        >
                          <Settings className="h-4 w-4 text-slate-400" />
                          ตั้งค่าระบบ
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setProfileOpen(false);
                            go('audit');
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
                        >
                          <History className="h-4 w-4 text-slate-400" />
                          ประวัติการใช้งาน
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onLogout();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-rose-600 hover:bg-rose-50"
                    >
                      <LogOut className="h-4 w-4" />
                      ออกจากระบบ
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 pb-24 sm:px-6 lg:pb-8">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="เมนูหลักมือถือ"
        className="no-print fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-slate-200 bg-white/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
      >
        {MOBILE_BOTTOM_PAGES.map((page) => {
          const item = NAV_ITEMS.find((n) => n.page === page);
          if (!item) return null;
          const Icon = item.icon;
          const isActive = activePage === page;
          const isPrimary = page === 'add';
          return (
            <button
              key={page}
              type="button"
              onClick={() => go(page)}
              className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                isPrimary
                  ? 'text-sky-600'
                  : isActive
                    ? 'text-sky-700'
                    : 'text-slate-500'
              }`}
            >
              <span
                className={`flex h-7 w-11 items-center justify-center rounded-full ${
                  isPrimary
                    ? 'bg-sky-600 text-white shadow-sm'
                    : isActive
                      ? 'bg-sky-50 text-sky-600'
                      : ''
                }`}
              >
                <Icon className="h-4 w-4" />
              </span>
              <span>{item.shortLabel || item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
