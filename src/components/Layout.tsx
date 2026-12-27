import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bell,
  BookOpen,
  Building2,
  Check,
  ChevronDown,
  ClipboardList,
  Home,
  KeyRound,
  LogOut,
  Menu,
  MessageSquare,
  PlusCircle,
  Receipt,
  Search,
  Settings,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { AuthUser, Branch, NavPage } from '../lib/types.ts';
import { TH_DAYS, TH_MONTHS_FULL, branchTone, formatTimeHM } from '../lib/format.ts';

export interface NavAlertItem {
  key: string;
  label: string;
  count: number;
  tone?: 'sky' | 'amber' | 'rose' | 'violet';
  onClick?: () => void;
}

export interface LayoutProps {
  user: AuthUser;
  branches: Branch[];
  currentBranch: Branch | null;
  onSelectBranch?: (branchId: number) => void;
  activePage: NavPage;
  onNavigate: (page: NavPage) => void;
  onSearch?: (query: string) => void;
  /** กด Enter ในช่องค้นหา */
  onSearchSubmit?: (query: string) => void;
  searchValue?: string;
  badges?: Partial<Record<NavPage, number>>;
  alerts?: NavAlertItem[];
  /** ทะเบียนของบิลที่กรอกค้างไว้ (null = ไม่มี) */
  draftName?: string | null;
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
  group: 'daily' | 'other';
  matchPages: NavPage[];
  badgePages?: NavPage[];
  shortcut?: string;
}

const NAV_ITEMS: NavDef[] = [
  {
    page: 'home',
    label: 'หน้าหลัก',
    icon: Home,
    group: 'daily',
    matchPages: ['home', 'dash'],
  },
  {
    page: 'add',
    label: 'เปิดบิลใหม่',
    shortLabel: 'เปิดบิล',
    icon: PlusCircle,
    group: 'daily',
    matchPages: ['add', 'calc'],
    shortcut: 'F2',
  },
  {
    page: 'track',
    label: 'ติดตามงาน',
    icon: ClipboardList,
    group: 'daily',
    matchPages: ['queue', 'track', 'dlt'],
    badgePages: ['queue', 'track', 'dlt'],
  },
  {
    page: 'income',
    label: 'รายการบิล',
    icon: Receipt,
    group: 'daily',
    matchPages: ['income', 'docs', 'inst'],
  },
  {
    page: 'close',
    label: 'ปิดยอดและการเงิน',
    shortLabel: 'ปิดยอด',
    icon: Wallet,
    group: 'daily',
    // ตรวจเงิน (owner) เป็นแท็บในหน้านี้ ไม่แยกเมนู
    matchPages: ['close', 'expense', 'remit', 'owner'],
    badgePages: ['close', 'expense', 'remit'],
  },
  {
    page: 'books',
    label: 'บัญชีและรายงาน',
    shortLabel: 'บัญชี',
    icon: BookOpen,
    ownerOnly: true,
    // งานของเจ้าของ/บัญชี ไม่ใช่งานประจำวันของพนักงาน (ฝ่ายบัญชีเห็นเมนูนี้เมนูเดียว อยู่หมวดบน)
    group: 'other',
    // รายงาน (report) เป็นแท็บในเมนูนี้
    matchPages: ['books', 'report'],
  },
  {
    page: 'cust',
    label: 'ลูกค้าและรถ',
    shortLabel: 'ลูกค้า',
    icon: Users,
    group: 'other',
    matchPages: ['cust'],
  },
  {
    page: 'bell',
    label: 'ส่ง SMS แจ้งเตือน',
    shortLabel: 'SMS',
    icon: MessageSquare,
    group: 'other',
    matchPages: ['bell'],
  },
  {
    page: 'settings',
    label: 'ตั้งค่าระบบ',
    shortLabel: 'ตั้งค่า',
    icon: Settings,
    ownerOnly: true,
    group: 'other',
    matchPages: ['settings', 'backup', 'audit'],
  },
];

/** แถบล่างมือถือ 4 ปุ่ม + ปุ่ม "เมนู" (หน้าที่เหลือ เช่น ลูกค้าและรถ ส่ง SMS ปิดยอด) */
const MOBILE_BOTTOM_PAGES: NavPage[] = ['home', 'add', 'track', 'income'];
/** เจ้าของดูเงินจากมือถือเป็นหลัก: ปุ่มการเงินของเจ้าของเปิดแท็บตรวจเงิน (ดู navTarget) เปิดบิลใช้ปุ่มในหน้าหลัก */
const OWNER_BOTTOM_PAGES: NavPage[] = ['home', 'track', 'income', 'close'];

const ACCT_BOTTOM_PAGES: NavPage[] = ['books'];

const ROLE_LABELS: Record<AuthUser['role'], string> = {
  owner: 'เจ้าของกิจการ',
  head: 'หัวหน้าสาขา',
  staff: 'พนักงาน',
  acct: 'ฝ่ายบัญชี',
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
  onSearchSubmit,
  searchValue = '',
  badges = {},
  alerts = [],
  draftName = null,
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
  const currentBranchTone = branchTone(currentBranch?.id);
  const visibleItems = NAV_ITEMS.filter((item) => {
    if (user.role === 'acct') return item.page === 'books';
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
  // เจ้าของกดเมนูการเงินแล้วไปแท็บตรวจเงิน (เดิมเป็นเมนูแยก) พนักงานไปแท็บปิดยอดเหมือนเดิม
  const navTarget = (page: NavPage): NavPage => (page === 'close' && isOwner ? 'owner' : page);

  const renderGroup = (title: string | null, group: NavDef['group'], withDivider = false) => {
    const items = visibleItems.filter((i) => (user.role === 'acct' ? 'daily' : i.group) === group);
    if (!items.length) return null;
    return (
      <div className={withDivider ? 'mt-3 border-t border-slate-200 pt-3 space-y-0.5' : 'space-y-0.5'}>
        {title && (
          <div className="px-3 pb-1.5 pt-1 text-[13px] font-medium text-slate-500">
            {title}
          </div>
        )}
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = item.matchPages.includes(activePage);
          const isPrimaryAction = item.page === 'add';
          const badge = item.badgePages
            ? item.badgePages.reduce((sum, p) => sum + (badges[p] ?? 0), 0)
            : (badges[item.page] ?? 0);
          return (
            <button
              key={item.page}
              type="button"
              onClick={() => go(navTarget(item.page))}
              aria-current={isActive ? 'page' : undefined}
              className={`group relative flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[15px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40 ${
                isPrimaryAction
                  ? isActive
                    ? 'bg-sky-600 font-semibold text-white'
                    : 'border border-sky-200 bg-sky-50/70 font-semibold text-sky-800 hover:border-sky-300 hover:bg-sky-100/80 hover:text-sky-900'
                  : isActive
                    ? 'bg-sky-100 font-semibold text-sky-800'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className={`absolute inset-y-1.5 left-0 w-[3px] rounded-r-full ${
                    isPrimaryAction ? 'bg-sky-200' : 'bg-sky-600'
                  }`}
                />
              )}
              <Icon
                className={`h-[18px] w-[18px] shrink-0 transition-colors ${
                  isPrimaryAction
                    ? isActive
                      ? 'text-white'
                      : 'text-sky-600 group-hover:text-sky-700'
                    : isActive
                      ? 'text-sky-600'
                      : 'text-slate-500 group-hover:text-slate-700'
                }`}
              />
              <span className="flex-1 truncate">{item.label}</span>
              {item.page === 'add' && draftName && !isActive && (
                <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[13px] font-semibold text-amber-900">
                  กรอกค้าง
                </span>
              )}
              {item.shortcut && badge === 0 && !(item.page === 'add' && draftName) && (
                <kbd
                  className={`hidden rounded border px-1.5 py-0.5 font-sans text-[13px] font-semibold lg:inline-block ${
                    isPrimaryAction && isActive
                      ? 'border-sky-400/70 bg-sky-500/70 text-white'
                      : isPrimaryAction
                        ? 'border-sky-200 bg-white text-sky-700'
                        : 'border-slate-200 bg-white text-slate-500'
                  }`}
                >
                  {item.shortcut}
                </kbd>
              )}
              {badge > 0 && (
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[13px] font-semibold tabular-nums ${
                    isPrimaryAction && isActive
                      ? 'bg-white text-sky-700'
                      : isActive
                        ? 'bg-sky-600 text-white'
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
    <div className="flex h-full flex-col bg-white text-slate-700">
      {/* Brand Header */}
      <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-4">
        <img
          src="/logo.png"
          alt="ตรอ.สยามเซอร์วิส"
          className="h-10 w-10 shrink-0 rounded-full bg-white p-0.5 object-contain ring-1 ring-slate-200"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-bold tracking-tight text-slate-900">
            SiamService
          </div>
          <div className="truncate text-[13px] font-medium text-slate-500">
            ระบบบริหารงาน ตรอ.
          </div>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="ปิดเมนู"
          className="flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Branch Switcher (ฝ่ายบัญชีเห็นทุกสาขาในหน้าบัญชีอยู่แล้ว) */}
      {branches.length > 0 && user.role !== 'acct' && (
        <div className="border-b border-slate-200 px-3 py-3">
          {isOwner && branches.length > 1 && onSelectBranch ? (
            <div className="relative" data-branch-switcher="">
              <button
                type="button"
                onClick={() => setBranchOpen((o) => !o)}
                aria-haspopup="listbox"
                aria-expanded={branchOpen}
                aria-label="เลือกสาขา"
                className={`flex min-h-[44px] w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40 ${
                  branchOpen
                    ? 'border-sky-500 bg-white text-slate-800 ring-2 ring-sky-500/20'
                    : `${currentBranchTone.pill} hover:brightness-[0.97]`
                }`}
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${currentBranchTone.dot}`}
                  aria-hidden="true"
                />
                <Building2 className={`h-3.5 w-3.5 shrink-0 ${currentBranchTone.icon}`} />
                <span className="flex-1 truncate">{currentBranch?.name || 'สยามเซอร์วิส'}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform duration-150 ${
                    branchOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {branchOpen && (
                <div
                  role="listbox"
                  aria-label="รายชื่อสาขา"
                  className="absolute inset-x-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 shadow-[var(--shadow-popover)] animate-[saas-modal-in_120ms_ease-out]"
                >
                  {branches.map((b) => {
                    const selected = b.id === currentBranch?.id;
                    const bTone = branchTone(b.id);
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
                        className={`flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                          selected
                            ? bTone.pill
                            : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                        }`}
                      >
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${bTone.dot}`}
                          aria-hidden="true"
                        />
                        <span className="flex-1 truncate">{b.name}</span>
                        {selected && <Check className={`h-3.5 w-3.5 shrink-0 ${bTone.icon}`} />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div
              className={`flex min-h-[44px] items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold ${currentBranchTone.pill}`}
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${currentBranchTone.dot}`}
                aria-hidden="true"
              />
              <Building2 className={`h-3.5 w-3.5 shrink-0 ${currentBranchTone.icon}`} />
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
        {renderGroup(user.role === 'acct' ? 'ฝ่ายบัญชี' : 'งานประจำวัน', 'daily')}
        {renderGroup('ข้อมูลและรายงาน', 'other', true)}
      </nav>

    </div>
  );

  return (
    <div className="flex min-h-screen bg-canvas text-slate-900">
      {/* Desktop sidebar */}
      <aside className="no-print hidden w-64 shrink-0 border-r border-slate-200 lg:fixed lg:inset-y-0 lg:left-0 lg:block">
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
            className="fixed inset-0 bg-slate-900/40 animate-[saas-fade-in_140ms_ease-out]"
            onClick={() => setDrawerOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] shadow-2xl animate-[saas-drawer-in_190ms_cubic-bezier(0.16,1,0.3,1)]">
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        {/* Topbar */}
        <header className="no-print sticky top-0 z-30 flex h-15 items-center gap-3 border-b border-slate-200 bg-white/95 px-4 backdrop-blur-sm sm:px-6 lg:px-8">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="เปิดเมนู"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>

          {/* Search (ฝ่ายบัญชีไม่มีหน้าค้นหาบิล) */}
          {user.role === 'acct' ? <div className="flex-1" /> : (
          <form
            className="relative flex-1 max-w-md"
            onSubmit={(e) => {
              e.preventDefault();
              onSearch?.(localSearch);
              onSearchSubmit?.(localSearch);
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
              placeholder="ค้นหาบิล/ทะเบียนทั้งระบบ"
              className="h-11 w-full rounded-xl border border-transparent bg-slate-100 pl-9 pr-11 text-sm text-slate-900 placeholder:text-slate-500 transition-colors hover:bg-slate-200/70 focus:border-sky-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/20"
            />
            {localSearch ? (
              <button
                type="button"
                onClick={() => {
                  setLocalSearch('');
                  onSearch?.('');
                }}
                aria-label="ล้างคำค้นหา"
                className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-sans text-[13px] font-medium text-slate-500 sm:inline-block">
                /
              </kbd>
            )}
          </form>
          )}

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            {/* ชื่อสาขา เฉพาะจอที่เมนูซ้ายซ่อนอยู่ จอใหญ่เห็นในเมนูซ้ายแล้ว */}
            {currentBranch && user.role !== 'acct' && (
              <span
                className={`hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold md:inline-flex lg:hidden ${currentBranchTone.pill}`}
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${currentBranchTone.dot}`}
                  aria-hidden="true"
                />
                <Building2 className={`h-3.5 w-3.5 ${currentBranchTone.icon}`} />
                <span className="max-w-[140px] truncate">{currentBranch.name}</span>
              </span>
            )}

            {/* Live Thai Date & Time */}
            <div className="hidden text-right text-xs leading-tight xl:block">
              <div className="font-medium text-slate-700">{thaiDateStr}</div>
              <div className="text-slate-500 tabular-nums">{thaiTimeStr}</div>
            </div>

            <div className="hidden h-5 w-px bg-slate-200 xl:block" aria-hidden="true" />

            {/* Alert Bell */}
            <div className="relative" ref={bellRef}>
              <button
                type="button"
                onClick={() => setBellOpen((o) => !o)}
                aria-label="รายการแจ้งเตือน"
                aria-expanded={bellOpen}
                className={`relative flex h-11 w-11 items-center justify-center rounded-lg border transition-colors ${
                  bellOpen
                    ? 'border-sky-200 bg-sky-50 text-sky-600'
                    : 'border-transparent text-slate-600 hover:border-slate-200 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Bell className="h-[18px] w-[18px]" />
                {totalAlertCount > 0 && (
                  <span className="absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-600 px-1 text-[13px] font-bold text-white ring-2 ring-white tabular-nums">
                    {totalAlertCount}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-2 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[var(--shadow-popover)] animate-[saas-modal-in_130ms_cubic-bezier(0.16,1,0.3,1)]">
                  <div className="flex items-center justify-between border-b border-slate-200/80 bg-slate-50 px-4 py-3">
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
                className={`flex h-11 items-center gap-2 rounded-lg border px-2 text-sm font-medium transition-colors sm:px-2.5 ${
                  profileOpen
                    ? 'border-sky-200 bg-sky-50/70 text-sky-700'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-sky-600 text-[13px] font-semibold text-white">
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
                <div className="absolute right-0 mt-2 w-64 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[var(--shadow-popover)] animate-[saas-modal-in_130ms_cubic-bezier(0.16,1,0.3,1)]">
                  <div className="border-b border-slate-200/80 bg-slate-50 px-4 py-3">
                    <div className="text-sm font-semibold text-slate-900">{user.name}</div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {ROLE_LABELS[user.role]} · {user.role === 'acct' ? 'ทุกสาขา' : currentBranch?.name || 'ทุกสาขา'}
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
        className="no-print fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-slate-200 bg-white/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm lg:hidden"
      >
        {(user.role === 'acct' ? ACCT_BOTTOM_PAGES : isOwner ? OWNER_BOTTOM_PAGES : MOBILE_BOTTOM_PAGES).map((page) => {
          const item = NAV_ITEMS.find((n) => n.page === page);
          if (!item) return null;
          const Icon = item.icon;
          const isActive = item.matchPages.includes(activePage);
          const badge = item.badgePages
            ? item.badgePages.reduce((sum, p) => sum + (badges[p] ?? 0), 0)
            : (badges[item.page] ?? 0);
          return (
            <button
              key={page}
              type="button"
              onClick={() => go(navTarget(page))}
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[13px] font-medium transition-colors ${
                isActive ? 'font-semibold text-sky-700' : 'text-slate-600'
              }`}
            >
              <span
                className={`relative flex h-7 w-11 items-center justify-center rounded-lg transition-colors ${
                  isActive ? 'bg-sky-600 text-white' : ''
                }`}
              >
                <Icon className="h-4 w-4" />
                {badge > 0 && (
                  <span
                    aria-label={`${badge} รายการ`}
                    className="absolute -top-1 right-0 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white tabular-nums"
                  >
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </span>
              <span className="max-w-full truncate">
                {page === 'add' && draftName && !isActive ? 'กรอกค้าง' : item.shortLabel || item.label}
              </span>
            </button>
          );
        })}
        {(() => {
          const inBar = (user.role === 'acct' ? ACCT_BOTTOM_PAGES : isOwner ? OWNER_BOTTOM_PAGES : MOBILE_BOTTOM_PAGES).some((p) =>
            NAV_ITEMS.find((n) => n.page === p)?.matchPages.includes(activePage),
          );
          return (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="เมนูทั้งหมด"
              aria-haspopup="dialog"
              className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[13px] font-medium transition-colors ${
                !inBar ? 'font-semibold text-sky-700' : 'text-slate-600'
              }`}
            >
              <span className={`flex h-7 w-11 items-center justify-center rounded-lg transition-colors ${!inBar ? 'bg-sky-600 text-white' : ''}`}>
                <Menu className="h-4 w-4" />
              </span>
              <span>เมนู</span>
            </button>
          );
        })()}
      </nav>
    </div>
  );
}
