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
          <div className="px-3 pb-1.5 pt-4 text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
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
              className={`group relative flex min-h-[40px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition-all duration-150 ${
                isActive
                  ? 'bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-400/25 shadow-[0_0_20px_-8px_rgba(14,165,233,0.65)]'
                  : 'text-slate-300/90 hover:bg-white/[0.05] hover:text-white'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.8)]"
                />
              )}
              <Icon
                className={`h-[17px] w-[17px] shrink-0 transition-colors ${
                  isActive
                    ? 'text-sky-400'
                    : 'text-slate-400 group-hover:text-slate-200'
                }`}
              />
              <span className="flex-1 truncate">{item.label}</span>
              {badge > 0 && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                    isActive
                      ? 'bg-sky-400/20 text-sky-200 ring-1 ring-sky-400/30'
                      : 'bg-rose-500/90 text-white'
                  }`}
                >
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
    <div className="flex h-full flex-col bg-[#0B1220] text-slate-200">
      {/* Brand Header */}
      <div className="flex items-center gap-3 border-b border-slate-800/80 px-4 py-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-sky-400 via-[#00ADEF] to-sky-600 text-sm font-bold tracking-tight text-white shadow-[0_0_20px_-4px_rgba(14,165,233,0.55)] ring-1 ring-white/20">
          ตรอ.
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-bold tracking-tight text-white">
            สยามเซอร์วิส
          </div>
          <div className="truncate text-[11px] font-medium text-slate-400">
            ศูนย์ตรวจสภาพรถเอกชน
          </div>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="ปิดเมนู"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Branch Pill Switcher */}
      {branches.length > 0 && (
        <div className="border-b border-slate-800/80 px-3 py-3">
          {isOwner && branches.length > 1 && onSelectBranch ? (
            <label className="group relative flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-2 transition-colors hover:border-slate-700 focus-within:border-sky-500/70 focus-within:ring-2 focus-within:ring-sky-500/20">
              <Building2 className="h-4 w-4 shrink-0 text-sky-400" />
              <select
                value={currentBranch?.id ?? ''}
                onChange={(e) => onSelectBranch(Number(e.target.value))}
                className="w-full cursor-pointer appearance-none bg-transparent pr-5 text-xs font-semibold text-slate-100 focus:outline-none"
                aria-label="เลือกสาขา"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id} className="bg-[#0B1220] text-slate-100">
                    {b.name}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            </label>
          ) : (
            <div className="flex items-center gap-2 rounded-xl border border-slate-800/90 bg-slate-900/80 px-3 py-2 text-xs font-semibold text-slate-200">
              <Building2 className="h-4 w-4 shrink-0 text-sky-400" />
              <span className="truncate">{currentBranch?.name || 'สยามเซอร์วิส'}</span>
            </div>
          )}
        </div>
      )}

      {/* Navigation */}
      <nav
        className="sidebar-scroll flex-1 space-y-0.5 overflow-y-auto px-3 py-3"
        aria-label="เมนูหลัก"
      >
        {renderGroup(null, 'main')}
        {renderGroup('การเงิน', 'finance')}
        {renderGroup('เครื่องมือ', 'tools')}
        {renderGroup('จัดการระบบ', 'admin')}
      </nav>

      {/* Today's Mini-Summary */}
      {todaySummary && (
        <div className="border-t border-slate-800/80 p-3">
          <div className="rounded-xl border border-slate-800/90 bg-slate-900/85 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wide text-slate-400">
                สรุปงานวันนี้
              </span>
              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                สด
              </span>
            </div>
            <div className="space-y-1 text-xs">
              <button
                type="button"
                onClick={() => go('income')}
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-lg px-1.5 py-1 text-slate-400 transition-colors hover:bg-white/[0.04] hover:text-slate-200"
              >
                <span>บิลวันนี้</span>
                <span className="font-semibold text-white tabular-nums">
                  {todaySummary.billCount} บิล
                </span>
              </button>
              <button
                type="button"
                onClick={() => go('income')}
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-lg px-1.5 py-1 text-slate-400 transition-colors hover:bg-white/[0.04] hover:text-slate-200"
              >
                <span>รับชำระวันนี้</span>
                <span className="font-semibold text-emerald-400 tabular-nums">
                  {money(todaySummary.paidToday).replace(/\.00$/, '')} ฿
                </span>
              </button>
              <button
                type="button"
                onClick={() => go('income')}
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-lg px-1.5 py-1 text-slate-400 transition-colors hover:bg-white/[0.04] hover:text-slate-200"
              >
                <span>ค้างชำระวันนี้</span>
                <span
                  className={`font-semibold tabular-nums ${
                    todaySummary.debtCount > 0 ? 'text-rose-400' : 'text-slate-300'
                  }`}
                >
                  {todaySummary.debtCount} บิล
                </span>
              </button>
              <button
                type="button"
                onClick={() => go('dlt')}
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-lg px-1.5 py-1 text-slate-400 transition-colors hover:bg-white/[0.04] hover:text-slate-200"
              >
                <span>ขนส่งรอยื่น</span>
                <span className="font-semibold text-sky-300 tabular-nums">
                  {todaySummary.dltWaiting} คัน
                </span>
              </button>
              {(todaySummary.pendingTransfers ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => go('close')}
                  className="-mx-1.5 mt-1 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-lg bg-amber-500/10 px-1.5 py-1.5 text-amber-300 ring-1 ring-inset ring-amber-400/20 transition-colors hover:bg-amber-500/15"
                >
                  <span className="font-medium">โอนรอตรวจ</span>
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
    <div className="flex min-h-screen bg-[#F8FAFC] text-slate-900">
      {/* Desktop Deep Navy Sidebar */}
      <aside className="no-print hidden w-64 shrink-0 border-r border-slate-800/80 lg:fixed lg:inset-y-0 lg:left-0 lg:block">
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
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px] animate-[saas-fade-in_150ms_ease-out]"
            onClick={() => setDrawerOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] shadow-2xl animate-[saas-drawer-in_200ms_cubic-bezier(0.16,1,0.3,1)]">
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        {/* Sticky Glass Topbar */}
        <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-slate-200/80 bg-white/85 px-4 backdrop-blur-md sm:px-6">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="เปิดเมนู"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200/80 bg-white text-slate-600 shadow-2xs transition-colors hover:bg-slate-50 hover:text-slate-900 active:scale-[0.98] lg:hidden"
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
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={localSearch}
              onChange={(e) => {
                setLocalSearch(e.target.value);
                onSearch?.(e.target.value);
              }}
              placeholder="ค้นหาทะเบียนรถ / ชื่อลูกค้า / เบอร์โทร"
              className="h-10 w-full rounded-xl border border-slate-200/80 bg-slate-100/70 pl-10 pr-8 text-sm text-slate-800 placeholder:text-slate-400 transition-all hover:bg-slate-100 focus:border-sky-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/20"
            />
            {localSearch && (
              <button
                type="button"
                onClick={() => {
                  setLocalSearch('');
                  onSearch?.('');
                }}
                aria-label="ล้างคำค้นหา"
                className="absolute right-2.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/80 hover:text-slate-600"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </form>

          <div className="ml-auto flex items-center gap-2 sm:gap-2.5">
            {/* Compact Branch Pill on Tablet */}
            {currentBranch && (
              <span className="hidden items-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 md:inline-flex lg:hidden">
                <Building2 className="h-3.5 w-3.5 text-sky-600" />
                <span className="max-w-[120px] truncate">{currentBranch.name}</span>
              </span>
            )}

            {/* Live Thai Date & Time */}
            <div className="hidden text-right text-xs leading-tight xl:block">
              <div className="font-medium text-slate-700">{thaiDateStr}</div>
              <div className="text-slate-400 tabular-nums">{thaiTimeStr}</div>
            </div>

            <div className="hidden h-6 w-px bg-slate-200/80 xl:block" aria-hidden="true" />

            {/* Alert Bell */}
            <div className="relative" ref={bellRef}>
              <button
                type="button"
                onClick={() => setBellOpen((o) => !o)}
                aria-label="รายการแจ้งเตือน"
                aria-expanded={bellOpen}
                className={`relative flex h-10 w-10 items-center justify-center rounded-xl border transition-all active:scale-[0.98] ${
                  bellOpen
                    ? 'border-sky-200 bg-sky-50 text-sky-700'
                    : 'border-transparent text-slate-600 hover:border-slate-200/80 hover:bg-slate-100/80 hover:text-slate-900'
                }`}
              >
                <Bell className="h-[19px] w-[19px]" />
                {totalAlertCount > 0 && (
                  <span className="absolute right-1.5 top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white ring-2 ring-white tabular-nums">
                    {totalAlertCount}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-2 w-80 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[var(--shadow-popover)] animate-[saas-modal-in_140ms_cubic-bezier(0.16,1,0.3,1)]">
                  <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                    <span className="text-sm font-semibold text-slate-900">รายการแจ้งเตือน</span>
                    {totalAlertCount > 0 && (
                      <span className="saas-badge saas-badge-rose">{totalAlertCount} รายการ</span>
                    )}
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
                          <span className="font-medium text-slate-700">{a.label}</span>
                          <span
                            className={`saas-badge ${
                              a.tone === 'rose'
                                ? 'saas-badge-rose'
                                : a.tone === 'amber'
                                  ? 'saas-badge-amber'
                                  : a.tone === 'violet'
                                    ? 'saas-badge-violet'
                                    : 'saas-badge-sky'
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
                className={`flex h-10 items-center gap-2 rounded-xl border px-2 text-sm font-medium transition-all active:scale-[0.99] sm:px-2.5 ${
                  profileOpen
                    ? 'border-sky-200 bg-sky-50/70 text-sky-900'
                    : 'border-slate-200/80 bg-white text-slate-700 shadow-2xs hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-sky-500 to-sky-600 text-xs font-bold text-white shadow-xs">
                  {user.name.slice(0, 1) || 'U'}
                </span>
                <span className="hidden max-w-[120px] truncate text-slate-800 sm:inline">
                  {user.name}
                </span>
                <ChevronDown
                  className={`h-4 w-4 text-slate-400 transition-transform duration-150 ${
                    profileOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-64 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[var(--shadow-popover)] animate-[saas-modal-in_140ms_cubic-bezier(0.16,1,0.3,1)]">
                  <div className="border-b border-slate-100 bg-slate-50/80 px-4 py-3">
                    <div className="text-sm font-semibold text-slate-900">{user.name}</div>
                    <div className="mt-0.5 text-xs text-slate-500">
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
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100"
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
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100"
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
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100"
                        >
                          <History className="h-4 w-4 text-slate-400" />
                          ประวัติการใช้งาน
                        </button>
                      </>
                    )}
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onLogout();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-rose-600 transition-colors hover:bg-rose-50"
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
        <main className="mx-auto w-full max-w-7xl flex-1 overflow-x-clip px-4 py-5 pb-24 sm:px-6 sm:py-6 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="เมนูหลักมือถือ"
        className="no-print fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-slate-200/80 bg-white/95 px-1 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_16px_rgba(15,23,42,0.04)] backdrop-blur-md lg:hidden"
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
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-h-[58px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-all active:scale-95 ${
                isPrimary
                  ? 'text-sky-600'
                  : isActive
                    ? 'font-semibold text-sky-700'
                    : 'text-slate-500'
              }`}
            >
              <span
                className={`flex h-7 w-11 items-center justify-center rounded-full transition-colors ${
                  isPrimary
                    ? 'bg-gradient-to-br from-sky-500 to-sky-600 text-white shadow-sm shadow-sky-500/30'
                    : isActive
                      ? 'bg-sky-50 text-sky-600 ring-1 ring-sky-200/70'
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
