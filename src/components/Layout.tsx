import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bell,
  Building2,
  Check,
  ChevronDown,
  ClipboardList,
  Home,
  KeyRound,
  LogOut,
  Menu,
  PlusCircle,
  Receipt,
  Search,
  Settings,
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
  group: 'ops' | 'finance';
  matchPages: NavPage[];
  badgePages?: NavPage[];
  shortcut?: string;
}

const NAV_ITEMS: NavDef[] = [
  {
    page: 'home',
    label: 'หน้าหลัก',
    shortLabel: 'หน้าหลัก',
    icon: Home,
    group: 'ops',
    matchPages: ['home', 'dash'],
  },
  {
    page: 'add',
    label: 'เปิดบิลใหม่',
    shortLabel: 'เปิดบิล',
    icon: PlusCircle,
    group: 'ops',
    matchPages: ['add', 'calc'],
    shortcut: 'F2',
  },
  {
    page: 'income',
    label: 'รายการบิล',
    shortLabel: 'รายการบิล',
    icon: Receipt,
    group: 'ops',
    matchPages: ['income', 'docs', 'inst'],
  },
  {
    page: 'cust',
    label: 'ลูกค้าและรถ',
    shortLabel: 'ลูกค้า',
    icon: Users,
    group: 'ops',
    matchPages: ['cust'],
  },
  {
    page: 'track',
    label: 'งานหน้าร้าน & ขนส่ง',
    shortLabel: 'ติดตาม',
    icon: ClipboardList,
    group: 'ops',
    matchPages: ['queue', 'track', 'dlt'],
    badgePages: ['queue', 'track', 'dlt'],
  },
  {
    page: 'close',
    label: 'การเงิน & ปิดยอด',
    shortLabel: 'ปิดยอด',
    icon: Wallet,
    group: 'finance',
    matchPages: ['close', 'expense', 'remit', 'owner'],
    badgePages: ['close', 'expense', 'remit'],
  },
  {
    page: 'settings',
    label: 'ตั้งค่าระบบ',
    shortLabel: 'ตั้งค่า',
    icon: Settings,
    ownerOnly: true,
    group: 'finance',
    matchPages: ['settings', 'backup', 'bell', 'audit'],
  },
];

const MOBILE_BOTTOM_PAGES: NavPage[] = ['home', 'add', 'income', 'track', 'close'];

const ROLE_LABELS: Record<AuthUser['role'], string> = {
  owner: 'เจ้าของกิจการ',
  head: 'หัวหน้าสาขา',
  staff: 'พนักงาน',
};

function thaiInitial(name: string): string {
  const cleaned = String(name || '')
    .trim()
    .replace(/^[เแโใไ]+/, '');
  return cleaned.slice(0, 1) || String(name || '').trim().slice(0, 1) || 'U';
}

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
  const [branchOpen, setBranchOpen] = useState(false);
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
      if (!(target instanceof Element) || !target.closest('[data-branch-switcher]')) {
        setBranchOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        setBranchOpen(false);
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
  void queueEnabled;
  const visibleItems = NAV_ITEMS.filter((item) => {
    if (item.ownerOnly && !isOwner) return false;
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

  const renderGroup = (title: string | null, group: NavDef['group'], withDivider = false) => {
    const items = visibleItems.filter((i) => i.group === group);
    if (!items.length) return null;
    return (
      <div className={withDivider ? 'mt-3 border-t border-[#1E2A45] pt-3 space-y-0.5' : 'space-y-0.5'}>
        {title && (
          <div className="px-3 pb-1.5 pt-1 text-[10.5px] font-semibold tracking-wider text-[#647B9E] uppercase">
            {title}
          </div>
        )}
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = item.matchPages.includes(activePage);
          const badge = item.badgePages
            ? item.badgePages.reduce((sum, p) => sum + (badges[p] ?? 0), 0)
            : (badges[item.page] ?? 0);
          return (
            <button
              key={item.page}
              type="button"
              onClick={() => go(item.page)}
              aria-current={isActive ? 'page' : undefined}
              className={`group relative flex min-h-[38px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/40 ${
                isActive
                  ? 'bg-[#16223B] text-white ring-1 ring-inset ring-white/10'
                  : 'text-[#B6C5DC] hover:bg-white/[0.04] hover:text-white'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-1/2 h-4 w-[2.5px] -translate-y-1/2 rounded-r-full bg-[#38BDF8]"
                />
              )}
              <Icon
                className={`h-[16px] w-[16px] shrink-0 transition-colors ${
                  isActive
                    ? 'text-[#38BDF8]'
                    : 'text-[#7B91B2] group-hover:text-[#CBD5E1]'
                }`}
              />
              <span className="flex-1 truncate">{item.label}</span>
              {item.shortcut && badge === 0 && (
                <kbd className="hidden rounded border border-[#24324F] bg-[#121C33] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[#8FA3C4] lg:inline-block">
                  {item.shortcut}
                </kbd>
              )}
              {badge > 0 && (
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                    isActive
                      ? 'bg-[#0284C7]/25 text-[#BAE6FD] ring-1 ring-inset ring-[#38BDF8]/30'
                      : 'bg-rose-600 text-white'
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
    <div className="flex h-full flex-col bg-[#0B1324] text-slate-200">
      {/* Brand Header */}
      <div className="flex items-center gap-3 border-b border-[#1E2A45] px-4 py-4">
        <img
          src="/logo.png"
          alt="ตรอ.สยามเซอร์วิส"
          className="h-10 w-10 shrink-0 rounded-full bg-white p-0.5 object-contain shadow-sm ring-1 ring-white/20"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-bold tracking-tight text-white">
            SiamService
          </div>
          <div className="truncate text-[11px] font-medium text-[#8FA3C4]">
            ระบบบริหารงาน ตรอ.
          </div>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="ปิดเมนู"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-[#8FA3C4] transition-colors hover:bg-white/10 hover:text-white lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Branch Switcher */}
      {branches.length > 0 && (
        <div className="border-b border-[#1E2A45] px-3 py-3">
          {isOwner && branches.length > 1 && onSelectBranch ? (
            <div className="relative" data-branch-switcher="">
              <button
                type="button"
                onClick={() => setBranchOpen((o) => !o)}
                aria-haspopup="listbox"
                aria-expanded={branchOpen}
                aria-label="เลือกสาขา"
                className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-semibold text-slate-100 transition-colors focus:outline-none ${
                  branchOpen
                    ? 'border-[#0284C7] bg-[#16223B] ring-2 ring-[#0284C7]/25'
                    : 'border-[#1E2A45] bg-[#121C33] hover:border-[#2C3E61] hover:bg-[#16223B]'
                }`}
              >
                <Building2 className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                <span className="flex-1 truncate">{currentBranch?.name || 'สยามเซอร์วิส'}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-[#8FA3C4] transition-transform duration-150 ${
                    branchOpen ? 'rotate-180 text-white' : ''
                  }`}
                />
              </button>

              {branchOpen && (
                <div
                  role="listbox"
                  aria-label="รายชื่อสาขา"
                  className="absolute inset-x-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border border-[#2C3E61] bg-[#121C33] p-1 shadow-[0_12px_28px_rgba(6,11,22,0.5)] animate-[saas-modal-in_120ms_ease-out]"
                >
                  {branches.map((b) => {
                    const selected = b.id === currentBranch?.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          onSelectBranch(b.id);
                          setBranchOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                          selected
                            ? 'bg-[#1D2D4E] text-white'
                            : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <span className="flex-1 truncate">{b.name}</span>
                        {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-lg border border-[#1E2A45] bg-[#121C33] px-3 py-2 text-xs font-semibold text-slate-200">
              <Building2 className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
              <span className="truncate">{currentBranch?.name || 'สยามเซอร์วิส'}</span>
            </div>
          )}
        </div>
      )}

      {/* Navigation */}
      <nav
        className="sidebar-scroll flex-1 overflow-y-auto px-3 py-3"
        aria-label="เมนูหลัก"
      >
        {renderGroup('งานหน้าร้าน', 'ops')}
        {renderGroup('การเงิน & ระบบ', 'finance', true)}
      </nav>

      {/* Today's Mini-Summary */}
      {todaySummary && (
        <div className="border-t border-[#1E2A45] p-3">
          <div className="rounded-lg border border-[#1E2A45] bg-[#101A2F] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wide text-[#8FA3C4]">
                สรุปงานวันนี้
              </span>
              <span className="inline-flex items-center gap-1.5 text-[10px] font-medium text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                เรียลไทม์
              </span>
            </div>
            <div className="space-y-0.5 text-xs">
              <button
                type="button"
                onClick={() => go('income')}
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-md px-1.5 py-1 text-[#9FB2CE] transition-colors hover:bg-white/[0.04] hover:text-white"
              >
                <span>บิลวันนี้</span>
                <span className="font-semibold text-white tabular-nums">
                  {todaySummary.billCount} บิล
                </span>
              </button>
              <button
                type="button"
                onClick={() => go('income')}
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-md px-1.5 py-1 text-[#9FB2CE] transition-colors hover:bg-white/[0.04] hover:text-white"
              >
                <span>รับชำระวันนี้</span>
                <span className="font-semibold text-emerald-400 tabular-nums">
                  {money(todaySummary.paidToday).replace(/\.00$/, '')} ฿
                </span>
              </button>
              <button
                type="button"
                onClick={() => go('income')}
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-md px-1.5 py-1 text-[#9FB2CE] transition-colors hover:bg-white/[0.04] hover:text-white"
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
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-md px-1.5 py-1 text-[#9FB2CE] transition-colors hover:bg-white/[0.04] hover:text-white"
              >
                <span>ขนส่งรอยื่น</span>
                <span className="font-semibold text-[#7DD3FC] tabular-nums">
                  {todaySummary.dltWaiting} คัน
                </span>
              </button>
              {(todaySummary.pendingTransfers ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => go('close')}
                  className="-mx-1.5 mt-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-md bg-amber-500/10 px-1.5 py-1.5 text-amber-300 ring-1 ring-inset ring-amber-400/20 transition-colors hover:bg-amber-500/15"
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
    <div className="flex min-h-screen bg-[#F6F8FB] text-slate-900">
      {/* Desktop Royal Navy Sidebar */}
      <aside className="no-print hidden w-64 shrink-0 border-r border-[#1E2A45] lg:fixed lg:inset-y-0 lg:left-0 lg:block">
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
            className="fixed inset-0 bg-[#0B1324]/60 backdrop-blur-[2px] animate-[saas-fade-in_140ms_ease-out]"
            onClick={() => setDrawerOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] shadow-2xl animate-[saas-drawer-in_190ms_cubic-bezier(0.16,1,0.3,1)]">
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        {/* Crisp Formal Topbar */}
        <header className="no-print sticky top-0 z-30 flex h-15 items-center gap-3 border-b border-[#E2E8F0] bg-white/95 px-4 backdrop-blur-sm sm:px-6 lg:px-8">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="เปิดเมนู"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 lg:hidden"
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
              id="global-search-input"
              type="search"
              value={localSearch}
              onChange={(e) => {
                setLocalSearch(e.target.value);
                onSearch?.(e.target.value);
              }}
              placeholder="ค้นหาทะเบียนรถ / ชื่อลูกค้า / เบอร์โทร"
              className="h-9 w-full rounded-lg border border-slate-200 bg-[#F6F8FB] pl-9 pr-9 text-sm text-slate-800 placeholder:text-slate-400 transition-colors hover:border-slate-300 focus:border-[#0284C7] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0284C7]/20"
            />
            {localSearch ? (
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
            ) : (
              <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-sans text-[10.5px] font-semibold text-slate-400 sm:inline-block">
                /
              </kbd>
            )}
          </form>

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            {/* Branch Context Indicator */}
            {currentBranch && (
              <span className="hidden items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs font-medium text-slate-700 md:inline-flex">
                <Building2 className="h-3.5 w-3.5 text-[#0369A1]" />
                <span className="max-w-[140px] truncate">{currentBranch.name}</span>
              </span>
            )}

            {/* Live Thai Date & Time */}
            <div className="hidden text-right text-xs leading-tight xl:block">
              <div className="font-medium text-slate-700">{thaiDateStr}</div>
              <div className="text-slate-400 tabular-nums">{thaiTimeStr}</div>
            </div>

            <div className="hidden h-5 w-px bg-slate-200 xl:block" aria-hidden="true" />

            {/* Alert Bell */}
            <div className="relative" ref={bellRef}>
              <button
                type="button"
                onClick={() => setBellOpen((o) => !o)}
                aria-label="รายการแจ้งเตือน"
                aria-expanded={bellOpen}
                className={`relative flex h-9 w-9 items-center justify-center rounded-lg border transition-colors ${
                  bellOpen
                    ? 'border-sky-200 bg-sky-50 text-[#0369A1]'
                    : 'border-transparent text-slate-600 hover:border-slate-200 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Bell className="h-[18px] w-[18px]" />
                {totalAlertCount > 0 && (
                  <span className="absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white ring-2 ring-white tabular-nums">
                    {totalAlertCount}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-2 w-80 overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-[var(--shadow-popover)] animate-[saas-modal-in_130ms_cubic-bezier(0.16,1,0.3,1)]">
                  <div className="flex items-center justify-between border-b border-slate-200/80 bg-[#F8FAFC] px-4 py-3">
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

            {/* Executive Profile Dropdown */}
            <div className="relative" ref={profileRef}>
              <button
                type="button"
                onClick={() => setProfileOpen((o) => !o)}
                aria-expanded={profileOpen}
                className={`flex h-9 items-center gap-2 rounded-lg border px-2 text-sm font-medium transition-colors sm:px-2.5 ${
                  profileOpen
                    ? 'border-sky-200 bg-sky-50/70 text-[#075985]'
                    : 'border-[#E2E8F0] bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[#0B1324] text-[11px] font-semibold text-white">
                  {thaiInitial(user.name)}
                </span>
                <span className="hidden max-w-[120px] truncate text-slate-800 sm:inline">
                  {user.name}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-150 ${
                    profileOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-64 overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-[var(--shadow-popover)] animate-[saas-modal-in_130ms_cubic-bezier(0.16,1,0.3,1)]">
                  <div className="border-b border-slate-200/80 bg-[#F8FAFC] px-4 py-3">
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
                        className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100"
                      >
                        <KeyRound className="h-4 w-4 text-slate-400" />
                        เปลี่ยนรหัสผ่าน
                      </button>
                    )}
                    {isOwner && (
                      <button
                        type="button"
                        onClick={() => {
                          setProfileOpen(false);
                          go('settings');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100"
                      >
                        <Settings className="h-4 w-4 text-slate-400" />
                        ตั้งค่าระบบ
                      </button>
                    )}
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onLogout();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-rose-700 transition-colors hover:bg-rose-50"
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
        <main className="w-full flex-1 overflow-x-clip px-4 py-5 pb-24 sm:px-6 sm:py-6 lg:px-8 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="เมนูหลักมือถือ"
        className="no-print fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-[#E2E8F0] bg-white/95 px-1 pb-[env(safe-area-inset-bottom)] shadow-[0_-2px_10px_rgba(11,19,36,0.05)] backdrop-blur-sm lg:hidden"
      >
        {MOBILE_BOTTOM_PAGES.map((page) => {
          const item = NAV_ITEMS.find((n) => n.page === page);
          if (!item) return null;
          const Icon = item.icon;
          const isActive = item.matchPages.includes(activePage);
          const isPrimary = page === 'add';
          return (
            <button
              key={page}
              type="button"
              onClick={() => go(page)}
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                isPrimary
                  ? 'text-[#0369A1]'
                  : isActive
                    ? 'font-semibold text-[#0369A1]'
                    : 'text-slate-500'
              }`}
            >
              <span
                className={`flex h-7 w-11 items-center justify-center rounded-lg transition-colors ${
                  isPrimary
                    ? 'bg-[#0369A1] text-white'
                    : isActive
                      ? 'bg-sky-50 text-[#0369A1] ring-1 ring-inset ring-sky-200'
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
