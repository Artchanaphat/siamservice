import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AcctTabs } from './components/AcctTabs.tsx';
import { CheckCircle2, Info, XCircle } from 'lucide-react';
import { Layout, type NavAlertItem } from './components/Layout.tsx';
import { Modal } from './components/Modal.tsx';
import { DEFAULT_RECEIPT_OPTIONS } from './components/ReceiptPrint.tsx';
import {
  api,
  markCacheStale,
  resetQueryCache,
  setDataChangedHandler,
  friendlyErr,
  hasStoredToken,
  setCurrentUserRole,
  setUnauthorizedHandler,
} from './lib/api.ts';
import {
  DAY_MS,
  confirmedDebt,
  isPaymentPending,
  toIsoDate,
} from './lib/format.ts';
import { queueOn, visiblePage } from './lib/daily.ts';
import { DEFAULT_TAX_SETTINGS } from './lib/tax.ts';
import type {
  AppSettings,
  AuthUser,
  Bill,
  Branch,
  Customer,
  NavPage,
  StaffMember,
  Vehicle,
} from './lib/types.ts';
import { userRole } from './lib/types.ts';
import { LoginPage } from './pages/LoginPage.tsx';
import { page } from './lib/page.tsx';
import { hashFor, routeFromHash } from './lib/route.ts';
import { prefetchPages } from './lib/queries.ts';
import { DashboardPage } from './pages/DashboardPage.tsx';
import type { OperationsTab } from './pages/OperationsPage.tsx';
import type { FinanceTab } from './pages/FinancePage.tsx';
import type { TrackGroup } from './lib/track.ts';
import type { SettingsTab } from './pages/SettingsPage.tsx';

const NewBillPage = page(() => import('./pages/NewBillPage.tsx').then((m) => m.NewBillPage));
const BillsPage = page(() => import('./pages/BillsPage.tsx').then((m) => m.BillsPage));
const CustomersPage = page(() => import('./pages/CustomersPage.tsx').then((m) => m.CustomersPage));
const OperationsPage = page(() => import('./pages/OperationsPage.tsx').then((m) => m.OperationsPage));
const FinancePage = page(() => import('./pages/FinancePage.tsx').then((m) => m.FinancePage));
const SmsPage = page(() => import('./pages/SmsPage.tsx').then((m) => m.SmsPage));
const ReportPage = page(() => import('./pages/ReportPage.tsx').then((m) => m.ReportPage));
const BooksPage = page(() => import('./pages/BooksPage.tsx').then((m) => m.BooksPage));
const SettingsPage = page(() => import('./pages/SettingsPage.tsx').then((m) => m.SettingsPage));

const BRANCH_STORAGE_KEY = 'siam-branch-id';
const BOOT_CACHE_KEY = 'siam-boot-cache-v1';
const DASH_CACHE_PREFIX = 'siam-dash-v1:';

const DEFAULT_APP_SETTINGS: AppSettings = {
  ...DEFAULT_TAX_SETTINGS,
  reg_min_year: 2490,
  exp_soon: 30,
  dlt_late_received: 2,
  dlt_late_submitted: 7,
  dlt_late_plate: 14,
  pick_days: 7,
  queue_off: [],
  dlt_items_tax: ['ค่าภาษีรถ', 'ค่าฝากต่อภาษี'],
  dlt_items_tr: [
    'ค่าโอน',
    'ค่าย้าย',
    'ค่าโอนย้าย',
    'ค่าเปลี่ยนสี',
    'ค่าตรวจสภาพโอน',
    'ค่าเรื่อง',
  ],
  passthru: ['ค่าภาษีรถ', 'พ.ร.บ.', 'ประกันภาคสมัครใจ', 'ค่าปรับล่าช้า'],
  exp_cats: ['ค่าน้ำมัน', 'ค่าอุปกรณ์สำนักงาน', 'ค่าอาหาร/เครื่องดื่ม', 'ค่าซ่อมบำรุง', 'อื่นๆ'],
  line_oa: '',
  line_days: [30, 7],
  sms_sender: '',
  sms_force: '',
  sms_days: 30,
  sms_tpl_reg: '',
  sms_tpl_ins: '',
  rc: { ...DEFAULT_RECEIPT_OPTIONS },
};

interface ToastItem {
  id: number;
  message: string;
  tone: 'success' | 'error' | 'info';
}

interface BillPrefill {
  vehicle?: Partial<Vehicle>;
  customer?: Partial<Customer>;
  queueId?: number;
}

interface BootCacheData {
  user: AuthUser;
  branches: Branch[];
  settings: AppSettings;
}

function mergeAppSettings(raw?: Partial<AppSettings> | null): AppSettings {
  if (!raw) return DEFAULT_APP_SETTINGS;
  return {
    ...DEFAULT_APP_SETTINGS,
    ...raw,
    rc: { ...DEFAULT_RECEIPT_OPTIONS, ...(raw.rc || {}) },
  };
}

function readBootCache(): BootCacheData | null {
  if (!hasStoredToken()) return null;
  try {
    const raw = window.localStorage.getItem(BOOT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BootCacheData>;
    if (!parsed?.user?.uid || !Array.isArray(parsed.branches)) return null;
    setCurrentUserRole(parsed.user.role);
    return {
      user: parsed.user,
      branches: parsed.branches,
      settings: mergeAppSettings(parsed.settings),
    };
  } catch {
    return null;
  }
}

function writeBootCache(data: BootCacheData): void {
  try {
    window.localStorage.setItem(BOOT_CACHE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

function clearBootAndDashCaches(): void {
  resetQueryCache();
  try {
    window.localStorage.removeItem(BOOT_CACHE_KEY);
  } catch {
    // Ignore
  }
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith(DASH_CACHE_PREFIX)) toRemove.push(k);
    }
    for (const k of toRemove) window.sessionStorage.removeItem(k);
  } catch {
    // Ignore
  }
}

function resolveBranchId(
  targetUser: AuthUser,
  brList: Branch[],
  prevId: number | null,
): number | null {
  if (targetUser.role !== 'owner' && targetUser.branchId) return targetUser.branchId;
  if (prevId && brList.some((b) => b.id === prevId)) return prevId;
  const firstActive = brList.find((b) => b.active) || brList[0];
  return firstActive ? firstActive.id : null;
}

export function App() {
  const [initialCache] = useState<BootCacheData | null>(() => readBootCache());
  const [booting, setBooting] = useState(() => !initialCache && hasStoredToken());
  const [user, setUser] = useState<AuthUser | null>(() => initialCache?.user ?? null);
  const [loginMessage, setLoginMessage] = useState<string | undefined>(undefined);

  const [branches, setBranches] = useState<Branch[]>(() => initialCache?.branches ?? []);
  const [selectedBranchId, setSelectedBranchId] = useState<number | null>(() => {
    let savedId: number | null = null;
    try {
      const saved = window.localStorage.getItem(BRANCH_STORAGE_KEY);
      savedId = saved ? Number(saved) || null : null;
    } catch {
      savedId = null;
    }
    if (initialCache) {
      return resolveBranchId(initialCache.user, initialCache.branches, savedId);
    }
    return savedId;
  });
  const [settings, setSettings] = useState<AppSettings>(
    () => initialCache?.settings ?? DEFAULT_APP_SETTINGS,
  );

  const [startRoute] = useState(() => routeFromHash(window.location.hash, initialCache?.user.role));
  const [activePage, setActivePage] = useState<NavPage>(startRoute.page);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(startRoute.tab);
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);

  // Navigation handoff state
  const [billPrefill, setBillPrefill] = useState<BillPrefill | null>(null);
  const [initialBillId, setInitialBillId] = useState<number | null>(null);
  const [trackPreset, setTrackPreset] = useState<'pick' | TrackGroup | null>(null);
  const [billsPreset, setBillsPreset] = useState<'open' | 'pending_transfer' | null>(null);

  // Sidebar live summary
  const [billDraft, setBillDraft] = useState<string | null>(null);
  const [pendingPrefill, setPendingPrefill] = useState<BillPrefill | null>(null);
  const [alerts, setAlerts] = useState<NavAlertItem[]>([]);
  const [badges, setBadges] = useState<Partial<Record<NavPage, number>>>({});

  // Password change modal
  const [pwOpen, setPwOpen] = useState(false);
  const [pwNew, setPwNew] = useState('');
  const [pwConfirm, setPwConfirm] = useState('');
  const [pwSaving, setPwSaving] = useState(false);

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastCounter = useRef(1);
  const lastSeqRef = useRef(0);

  const notify = useCallback(
    (message: string, tone: 'success' | 'error' | 'info' = 'info') => {
      const id = toastCounter.current++;
      setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    [],
  );

  // ช่องบังคับกรอกที่ว่าง: ใช้ข้อความของระบบแทนป้ายสีดำของเบราว์เซอร์
  useEffect(() => {
    const onInvalid = (e: Event) => {
      const el = e.target as HTMLInputElement;
      e.preventDefault();
      const form = el.form;
      if (form && form.querySelector(':invalid') !== el) return;
      const label = (el.labels?.[0]?.textContent || el.closest('div')?.querySelector('label')?.textContent || '')
        .replace(/[*(฿)]/g, '')
        .trim();
      el.focus();
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const what = label ? `ช่อง "${label}"` : 'ช่องที่มีเครื่องหมาย *';
      notify(el.validity.valueMissing ? `กรุณากรอก${what}` : `${what} ไม่ถูกต้อง กรุณาตรวจอีกครั้ง`, 'error');
    };
    document.addEventListener('invalid', onInvalid, true);
    return () => document.removeEventListener('invalid', onInvalid, true);
  }, [notify]);

  const bumpRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  // หน้าแสดงข้อมูลเดิมไปก่อน พอเช็กแล้วพบว่าเปลี่ยน ให้ทุกหน้าอ่านชุดใหม่
  useEffect(() => {
    setDataChangedHandler(bumpRefresh);
    return () => setDataChangedHandler(null);
  }, [bumpRefresh]);

  // Global 401 handler
  useEffect(() => {
    setUnauthorizedHandler((thaiMessage) => {
      clearBootAndDashCaches();
      setUser(null);
      setCurrentUserRole(null);
      setLoginMessage(thaiMessage || 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // Restore / revalidate session on initial mount in a single parallel round-trip
  useEffect(() => {
    if (!hasStoredToken()) {
      setBooting(false);
      return;
    }
    let alive = true;
    async function restore() {
      try {
        const meRes = await api.auth.me();
        const uid = meRes.data?.user?.id;
        if (!uid) {
          if (alive) {
            clearBootAndDashCaches();
            setUser(null);
            setCurrentUserRole(null);
            setBooting(false);
          }
          return;
        }
        const [stRes, brRes, setRes] = await Promise.all([
          api
            .from<StaffMember>('staff')
            .select('*')
            .eq('user_id', uid)
            .maybeSingle(),
          api.from<Branch>('branches').select('*').order('id', { ascending: true }),
          api
            .from<{ key: string; value: Partial<AppSettings> }>('app_settings')
            .select('*')
            .eq('key', 'main')
            .maybeSingle(),
        ]);
        if (!alive) return;
        const st = stRes.data;
        if (st && st.active) {
          const restored: AuthUser = {
            uid: st.user_id,
            username: st.username,
            name: st.full_name || st.username,
            role: userRole(st),
            branchId: st.branch_id,
            avatarPath: st.avatar_path,
          };
          const brList = brRes.data || [];
          const mergedSettings = mergeAppSettings(setRes.data?.value);
          setCurrentUserRole(restored.role);
          // ไม่มีข้อมูลผู้ใช้เก็บไว้ หรือสิทธิ์เปลี่ยน เพิ่งรู้ตอนนี้ว่าเปิดหน้านั้นได้หรือไม่
          if (restored.role !== initialCache?.user.role) {
            const route = routeFromHash(window.location.hash, restored.role);
            setActivePage(route.page);
            setSettingsTab(route.tab);
          }
          setUser(restored);
          setBranches(brList);
          setSettings(mergedSettings);
          setSelectedBranchId((prev) => resolveBranchId(restored, brList, prev));
          writeBootCache({ user: restored, branches: brList, settings: mergedSettings });
        } else {
          clearBootAndDashCaches();
          setUser(null);
          setCurrentUserRole(null);
        }
      } catch {
        // Keep cached session if offline, or stay on LoginPage if uncached
      } finally {
        if (alive) setBooting(false);
      }
    }
    void restore();
    return () => {
      alive = false;
    };
  }, []);

  const loadBranchesAndSettings = useCallback(
    async (targetUser?: AuthUser | null) => {
      const activeUser = targetUser ?? user;
      if (!activeUser) return;
      try {
        const [brRes, setRes] = await Promise.all([
          api.from<Branch>('branches').select('*').order('id', { ascending: true }),
          api
            .from<{ key: string; value: Partial<AppSettings> }>('app_settings')
            .select('*')
            .eq('key', 'main')
            .maybeSingle(),
        ]);
        const brList = brRes.data || [];
        const mergedSettings = mergeAppSettings(setRes.data?.value);
        setBranches(brList);
        setSettings(mergedSettings);
        setSelectedBranchId((prev) => resolveBranchId(activeUser, brList, prev));
        writeBootCache({ user: activeUser, branches: brList, settings: mergedSettings });
      } catch (err) {
        notify(friendlyErr(err, 'โหลดข้อมูลสาขาไม่สำเร็จ'), 'error');
      }
    },
    [user, notify],
  );

  const currentBranch = useMemo(() => {
    if (!branches.length) return null;
    return (
      branches.find((b) => b.id === selectedBranchId) ||
      (user?.branchId ? branches.find((b) => b.id === user.branchId) : null) ||
      branches[0] ||
      null
    );
  }, [branches, selectedBranchId, user?.branchId]);

  const handleSelectBranch = useCallback((branchId: number) => {
    setSelectedBranchId(branchId);
    try {
      window.localStorage.setItem(BRANCH_STORAGE_KEY, String(branchId));
    } catch {
      // Ignore storage errors
    }
    setRefreshKey((k) => k + 1);
  }, []);

  // Lightweight polling via api.changes(since) every 15s when tab is visible
  useEffect(() => {
    if (!user) return;
    let cancelled = false;

    const poll = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      const res = await api.changes(lastSeqRef.current);
      if (cancelled || res.error || !res.data) return;
      if (lastSeqRef.current === 0) {
        lastSeqRef.current = res.data.seq;
      } else if (res.data.seq > lastSeqRef.current) {
        lastSeqRef.current = res.data.seq;
        if (res.data.rows.length > 0) {
          markCacheStale();
          setRefreshKey((k) => k + 1);
        }
      }
    };

    void poll();
    const timer = window.setInterval(() => {
      void poll();
    }, 15_000);

    const onVis = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [user]);

  const prefetchRef = useRef({ settings, branches });
  prefetchRef.current = { settings, branches };

  // Silent background prefetch of lazy route chunks + core queries for 0ms menu switching
  useEffect(() => {
    if (!user || !currentBranch?.id || user.role === 'acct') return;
    const branchId = currentBranch.id;
    const timer = window.setTimeout(() => {
      void NewBillPage.preload();
      void BillsPage.preload();
      void CustomersPage.preload();
      void OperationsPage.preload();
      void FinancePage.preload();
      void SettingsPage.preload();
      void SmsPage.preload();
      if (user.role === 'owner') void ReportPage.preload();

      const cfg = prefetchRef.current;
      void prefetchPages(branchId, {
        queue: queueOn(cfg.settings.queue_off, branchId, cfg.branches.map((b) => b.id)),
        owner: user.role === 'owner',
        passthru: cfg.settings.passthru,
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [user, currentBranch?.id]);

  // Sidebar today summary & alerts
  useEffect(() => {
    if (!user || !currentBranch || user.role === 'acct') return;
    let alive = true;
    async function loadSummary() {
      if (!currentBranch) return;
      try {
        const todayIso = toIsoDate(new Date());
        const t0 = new Date(`${todayIso}T00:00:00+07:00`).toISOString();
        const t1 = new Date(new Date(t0).getTime() + DAY_MS).toISOString();
        const isMgr = user!.role === 'owner' || user!.role === 'head';
        const [billsRes, billReqRes, expReqRes] = await Promise.all([
          api
            .from<Bill>('bills')
            .select('id,total,refund_total,status,payments(*)')
            .eq('branch_id', currentBranch.id)
            .neq('status', 'void')
            .gte('bill_at', t0)
            .lt('bill_at', t1)
            .limit(200),
          isMgr
            ? api
                .from<{ id: number }>('bill_requests')
                .select('id')
                .eq('branch_id', currentBranch.id)
                .eq('status', 'pending')
                .limit(200)
            : null,
          isMgr
            ? api
                .from<{ id: number }>('exp_requests')
                .select('id')
                .eq('branch_id', currentBranch.id)
                .eq('status', 'pending')
                .limit(200)
            : null,
        ]);
        if (!alive) return;
        const todayBills = billsRes.data || [];
        const debtCount = todayBills.filter((b) => confirmedDebt(b) > 0.004).length;
        const pendingTransfers = todayBills.reduce(
          (s, b) => s + (b.payments || []).filter(isPaymentPending).length,
          0,
        );
        const billReqs = (billReqRes?.data || []).length;
        const expReqs = (expReqRes?.data || []).length;

        setBadges({
          close: pendingTransfers,
          income: billReqs,
          expense: expReqs,
        });
        setAlerts([
          {
            key: 'bill-req',
            label: 'คำขอยกเลิกบิล / คืนเงิน รออนุมัติ',
            count: billReqs,
            tone: 'rose',
            onClick: () => setActivePage('income'),
          },
          {
            key: 'exp-req',
            label: 'คำขอเบิกรายจ่าย รออนุมัติ',
            count: expReqs,
            tone: 'amber',
            onClick: () => setActivePage('expense'),
          },
          {
            key: 'pend-tr',
            label: 'เงินโอนรอตรวจสอบ',
            count: pendingTransfers,
            tone: 'amber',
            onClick: () => setActivePage('income'),
          },
          {
            key: 'debt',
            label: 'บิลค้างชำระวันนี้',
            count: debtCount,
            tone: 'rose',
            onClick: () => setActivePage('income'),
          },
        ]);
      } catch {
        // Non-critical sidebar summary
      }
    }
    void loadSummary();
    return () => {
      alive = false;
    };
  }, [user, currentBranch, refreshKey]);

  // มีบิลกรอกค้างอยู่ ต้องถามก่อนเปิดบิลให้รถคันอื่น ไม่ทับของเดิมเงียบๆ
  const startBill = useCallback(
    (next: BillPrefill) => {
      if (billDraft) {
        setPendingPrefill(next);
        return;
      }
      setBillPrefill(next);
      setActivePage('add');
    },
    [billDraft],
  );

  const handleNavigate = useCallback(
    (
      page: NavPage,
      opts?: {
        billId?: number;
        prefillVehicle?: Partial<Vehicle>;
        prefillCustomer?: Partial<Customer>;
        queueId?: number;
        trackFilter?: 'pick' | TrackGroup;
        billStatus?: 'open' | 'pending_transfer';
      },
    ) => {
      // ปุ่มในหน้าหลัก: เปิดหน้าปลายทางที่ตัวกรองตรงกับตัวเลขที่กด
      setTrackPreset(opts?.trackFilter ?? null);
      setBillsPreset(opts?.billStatus ?? null);
      if (opts?.billId) setInitialBillId(opts.billId);
      else if (page !== 'income' && page !== 'docs' && page !== 'inst') {
        setInitialBillId(null);
      }

      if (opts?.prefillVehicle || opts?.prefillCustomer || opts?.queueId) {
        startBill({
          vehicle: opts.prefillVehicle,
          customer: opts.prefillCustomer,
          queueId: opts.queueId,
        });
        return;
      }
      if (page === 'backup') {
        setSettingsTab('system');
      } else if (page === 'audit') {
        setSettingsTab('audit');
      } else if (page === 'settings') {
        setSettingsTab('branch');
      }
      setActivePage(page);
    },
    [startBill],
  );

  const queueEnabled = queueOn(
    settings.queue_off,
    currentBranch ? currentBranch.id : null,
    branches.map((b) => b.id),
  );

  // เปลี่ยนหน้าแล้วจดลงที่อยู่เว็บ ครั้งแรกหลังเข้าระบบแทนที่ของเดิม ไม่เพิ่มประวัติ
  const signedIn = Boolean(user);
  const routeReady = useRef(false);
  useEffect(() => {
    if (!signedIn) {
      routeReady.current = false;
      return;
    }
    const effectivePage = activePage === 'queue' && !queueEnabled ? 'track' : activePage;
    const hash = hashFor(effectivePage, settingsTab);
    if (window.location.hash !== hash) {
      if (routeReady.current) window.history.pushState(null, '', hash);
      else window.history.replaceState(null, '', hash);
    }
    routeReady.current = true;
  }, [signedIn, activePage, settingsTab, queueEnabled]);

  // สาขาที่ปิดใช้คิวตรวจสภาพ: แจ้งเตือนและพาไปหน้าติดตามงานแทน #queue
  const queueRedirectNotifiedRef = useRef(false);
  useEffect(() => {
    if (!signedIn || user?.role === 'acct' || !currentBranch) return;
    const hashTargetsQueue = /^#\/?queue(?:$|[/?#])/i.test(window.location.hash);
    if (!queueEnabled && (activePage === 'queue' || hashTargetsQueue)) {
      if (!queueRedirectNotifiedRef.current) {
        queueRedirectNotifiedRef.current = true;
        notify('สาขานี้ปิดใช้งานคิวตรวจสภาพ', 'info');
      }
      if (window.location.hash !== '#track') {
        window.history.replaceState(null, '', '#track');
      }
      if (activePage !== 'track') {
        setActivePage('track');
      }
    } else if (activePage !== 'queue' && !hashTargetsQueue) {
      queueRedirectNotifiedRef.current = false;
    }
  }, [signedIn, user?.role, activePage, queueEnabled, currentBranch, notify]);

  // ปุ่มย้อนกลับและไปข้างหน้าของเบราว์เซอร์
  const role = user?.role;
  useEffect(() => {
    if (!role) return;
    const onPop = () => {
      const route = routeFromHash(window.location.hash, role);
      const hash = hashFor(route.page, route.tab);
      if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
      setSearchQuery('');
      setInitialBillId(null);
      setPendingPrefill(null);
      setActivePage(route.page);
      setSettingsTab(route.tab);
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('hashchange', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('hashchange', onPop);
    };
  }, [role]);

  // รีเฟรชหรือปิดหน้าตอนบิลกรอกค้าง ให้เบราว์เซอร์ถามก่อน
  useEffect(() => {
    if (!billDraft) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [billDraft]);

  // Global keyboard shortcuts: F2 -> New Bill, / -> Focus global search
  useEffect(() => {
    if (!user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const modalOpen = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
      if (modalOpen) return;

      if (e.key === 'F2') {
        e.preventDefault();
        handleNavigate('add');
        return;
      }

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target?.isContentEditable
        ) {
          return;
        }
        const searchEl = document.getElementById('global-search-input') as HTMLInputElement | null;
        if (searchEl) {
          e.preventDefault();
          searchEl.focus();
          searchEl.select();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user, handleNavigate]);

  const handleCopyToNewBill = useCallback((bill: Bill) => {
    startBill({
      vehicle: {
        plate: bill.snapshot?.plate || '',
        province: bill.snapshot?.prov || '',
        car_type: bill.snapshot?.ctype || 'sedan',
        model: bill.snapshot?.model || '',
        cc: bill.snapshot?.cc ? Number(bill.snapshot.cc) || null : null,
      },
      customer: {
        prefix: bill.snapshot?.prefix || '',
        first_name: bill.snapshot?.name || '',
        tel: bill.snapshot?.tel || '',
        address: bill.snapshot?.addr || '',
      },
    });
  }, [startBill]);

  const handleNewBillForVehicle = useCallback((vehicle: Vehicle, customer?: Customer) => {
    startBill({ vehicle, customer });
  }, [startBill]);

  const handleOpenBillFromQueue = useCallback(
    (vehicle: Partial<Vehicle>, customer?: Partial<Customer>, queueId?: number) => {
      startBill({ vehicle, customer, queueId });
    },
    [startBill],
  );

  const handleLogout = async () => {
    clearBootAndDashCaches();
    await api.auth.logout();
    setUser(null);
    setCurrentUserRole(null);
    setLoginMessage(undefined);
    setBillPrefill(null);
    setBillDraft(null);
    setSearchQuery('');
    lastSeqRef.current = 0;
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pwNew.length < 6) {
      notify('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร', 'error');
      return;
    }
    if (pwNew !== pwConfirm) {
      notify('รหัสผ่านยืนยันไม่ตรงกัน', 'error');
      return;
    }
    setPwSaving(true);
    try {
      const res = await api.auth.changePassword(pwNew);
      if (res.error) throw new Error(res.error.message);
      setPwOpen(false);
      setPwNew('');
      setPwConfirm('');
      notify('เปลี่ยนรหัสผ่านเรียบร้อยแล้ว', 'success');
    } catch (err) {
      notify(friendlyErr(err, 'เปลี่ยนรหัสผ่านไม่สำเร็จ'), 'error');
    } finally {
      setPwSaving(false);
    }
  };

  // ฝ่ายบัญชีเปิดได้เฉพาะหน้าบัญชีและรายงาน กดไปหน้าอื่นจะกลับมาหน้าบัญชี (ที่อยู่เว็บตรงกับหน้าที่เห็น)
  useEffect(() => {
    if (user?.role === 'acct' && activePage !== 'books' && activePage !== 'report') setActivePage('books');
  }, [user?.role, activePage]);

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-600 text-base font-bold text-white shadow-sm">
            ตรอ.
          </div>
          <p className="mt-3 text-sm font-medium text-slate-500">กำลังเชื่อมต่อระบบสยามเซอร์วิส...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        initialMessage={loginMessage}
        onLoggedIn={(loggedInUser) => {
          setLoginMessage(undefined);
          setCurrentUserRole(loggedInUser.role);
          setUser(loggedInUser);
          setActivePage(loggedInUser.role === 'acct' ? 'books' : 'home');
          void loadBranchesAndSettings(loggedInUser);
        }}
      />
    );
  }

  const renderPage = () => {
    // ฝ่ายบัญชีเปิดได้เฉพาะหน้าบัญชีและรายงาน
    if (user.role === 'acct' && activePage !== 'report' && activePage !== 'books') {
      return (
        <BooksPage
          branches={branches}
          settings={settings}
          refreshKey={refreshKey}
          userName={user.name}
          readOnly
          onSettingsUpdated={() => undefined}
          onNotify={notify}
        />
      );
    }

    if (activePage === 'home' || activePage === 'dash') {
      return (
        <DashboardPage
          queueEnabled={queueEnabled}
          branch={currentBranch}
          branches={branches}
          onNavigate={handleNavigate}
          refreshKey={refreshKey}
          settings={settings}
        />
      );
    }

    if (activePage === 'income' || activePage === 'docs' || activePage === 'inst') {
      return (
        <BillsPage
          user={user}
          branch={currentBranch}
          branches={branches}
          settings={settings}
          searchQuery={searchQuery}
          initialBillId={initialBillId}
          initialStatusFilter={billsPreset}
          onCopyToNewBill={handleCopyToNewBill}
          refreshKey={refreshKey}
          onDataChanged={bumpRefresh}
        />
      );
    }

    if (activePage === 'cust') {
      return (
        <CustomersPage
          user={user}
          branch={currentBranch}
          searchQuery={searchQuery}
          onNewBillForVehicle={handleNewBillForVehicle}
          refreshKey={refreshKey}
        />
      );
    }

    if (activePage === 'queue' || activePage === 'track' || activePage === 'dlt') {
      const tab: OperationsTab = visiblePage(activePage, queueEnabled);
      return (
        <OperationsPage
          user={user}
          branch={currentBranch}
          branches={branches}
          settings={settings}
          activeTab={tab}
          initialTrackFilter={trackPreset}
          queueEnabled={queueEnabled}
          onTabChange={(nextTab) => setActivePage(nextTab)}
          searchQuery={searchQuery}
          refreshKey={refreshKey}
          onOpenBillFromQueue={handleOpenBillFromQueue}
          onOpenBill={(billId) => handleNavigate('income', { billId })}
          onDataChanged={bumpRefresh}
          onNotify={notify}
        />
      );
    }

    if (
      activePage === 'close' ||
      activePage === 'expense' ||
      activePage === 'remit' ||
      activePage === 'owner'
    ) {
      const tab: FinanceTab =
        activePage === 'owner' && user.role !== 'owner' ? 'close' : activePage;
      return (
        <FinancePage
          user={user}
          branch={currentBranch}
          branches={branches}
          settings={settings}
          activeTab={tab}
          onTabChange={(nextTab) => setActivePage(nextTab)}
          refreshKey={refreshKey}
          onDataChanged={bumpRefresh}
          onNotify={notify}
        />
      );
    }

    if (activePage === 'report' && (user.role === 'owner' || user.role === 'acct')) {
      return (
        <div className="space-y-4">
        <AcctTabs active="report" onChange={setActivePage} />
        <ReportPage
          branches={branches}
          settings={settings}
          refreshKey={refreshKey}
          userName={user.name}
          readOnly={user.role === 'acct'}
          onSettingsUpdated={(next) => {
            setSettings(next);
            writeBootCache({ user, branches, settings: next });
          }}
        />
        </div>
      );
    }

    if (activePage === 'books' && (user.role === 'owner' || user.role === 'acct')) {
      return (
        <div className="space-y-4">
        <AcctTabs active="books" onChange={setActivePage} />
        <BooksPage
          branches={branches}
          settings={settings}
          refreshKey={refreshKey}
          userName={user.name}
          readOnly={user.role === 'acct'}
          onSettingsUpdated={(next) => {
            setSettings(next);
            writeBootCache({ user, branches, settings: next });
          }}
          onNotify={notify}
        />
        </div>
      );
    }

    if (activePage === 'bell') {
      return (
        <SmsPage
          user={user}
          branch={currentBranch}
          settings={settings}
          refreshKey={refreshKey}
          onOpenSettings={() => {
            handleNavigate('settings');
            setSettingsTab('sms');
          }}
          onNotify={notify}
        />
      );
    }

    // settings, backup, audit
    return (
      <SettingsPage
        user={user}
        branch={currentBranch}
        branches={branches}
        settings={settings}
        activeTab={settingsTab}
        onTabChange={setSettingsTab}
        refreshKey={refreshKey}
        onBranchesUpdated={() => loadBranchesAndSettings()}
        onSettingsUpdated={(next) => {
          setSettings(next);
          writeBootCache({ user, branches, settings: next });
        }}
        onNotify={notify}
      />
    );
  };

  const onBillPage = activePage === 'add' || activePage === 'calc';

  return (
    <>
      <Layout
        user={user}
        branches={branches}
        currentBranch={currentBranch}
        onSelectBranch={user.role === 'owner' ? handleSelectBranch : undefined}
        activePage={activePage}
        onNavigate={(p) => {
          // คำค้นของหน้าเดิมจะทำให้หน้าใหม่ดูเหมือนข้อมูลหาย
          setSearchQuery('');
          handleNavigate(p);
        }}
        searchValue={searchQuery}
        onSearch={setSearchQuery}
        onSearchSubmit={(q) => {
          const searchable = ['income', 'docs', 'inst', 'cust', 'queue', 'track', 'dlt'];
          if (q.trim() && !searchable.includes(activePage)) setActivePage('cust');
        }}
        badges={badges}
        alerts={alerts}
        draftName={billDraft}
        onChangePassword={() => {
          setPwNew('');
          setPwConfirm('');
          setPwOpen(true);
        }}
        onLogout={() => void handleLogout()}
      >
        <Suspense
          fallback={
            <div className="saas-card p-8 text-center text-sm text-slate-500">
              กำลังเปิดหน้าจอ...
            </div>
          }
        >
          {/* บิลที่กรอกค้างไว้ยังอยู่เมื่อไปดูหน้าอื่นแล้วกลับมา */}
          {(onBillPage || billDraft) && (
            <div hidden={!onBillPage}>
              <NewBillPage
                user={user}
                branch={currentBranch}
                settings={settings}
                prefill={billPrefill}
                onClearPrefill={() => setBillPrefill(null)}
                onDraftChange={setBillDraft}
                onBillCreated={() => {
                  bumpRefresh();
                }}
                onNavigate={(p) => handleNavigate(p)}
              />
            </div>
          )}
          {!onBillPage && renderPage()}
        </Suspense>
      </Layout>

      <Modal
        open={Boolean(pendingPrefill)}
        onClose={() => setPendingPrefill(null)}
        title="มีบิลที่กรอกค้างอยู่"
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="saas-btn-secondary"
              onClick={() => {
                setBillPrefill(pendingPrefill);
                setPendingPrefill(null);
                setActivePage('add');
              }}
            >
              ทิ้งบิลค้าง เปิดบิลใหม่
            </button>
            <button
              type="button"
              className="saas-btn-primary"
              onClick={() => {
                setPendingPrefill(null);
                setActivePage('add');
              }}
            >
              กลับไปกรอกบิลค้าง
            </button>
          </>
        }
      >
        <p className="text-sm text-slate-700">
          บิลของ <b>{billDraft}</b> ยังไม่ได้บันทึก ถ้าเปิดบิลใหม่ตอนนี้ ข้อมูลที่กรอกค้างไว้จะหายไป
        </p>
      </Modal>

      {/* Change Password Modal */}
      <Modal
        open={pwOpen}
        onClose={() => !pwSaving && setPwOpen(false)}
        title="เปลี่ยนรหัสผ่าน"
        subtitle={`บัญชี: ${user.name} (@${user.username})`}
        size="sm"
        footer={
          <>
            <button
              type="button"
              disabled={pwSaving}
              onClick={() => setPwOpen(false)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="change-pw-form"
              disabled={pwSaving}
              className="saas-btn-primary"
            >
              {pwSaving ? 'กำลังบันทึก...' : 'เปลี่ยนรหัสผ่าน'}
            </button>
          </>
        }
      >
        <form id="change-pw-form" onSubmit={handleChangePassword} className="space-y-3.5">
          <div>
            <label className="saas-label">รหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร)</label>
            <input
              type="password"
              required
              minLength={6}
              autoFocus
              value={pwNew}
              onChange={(e) => setPwNew(e.target.value)}
              className="saas-input"
            />
          </div>
          <div>
            <label className="saas-label">ยืนยันรหัสผ่านใหม่</label>
            <input
              type="password"
              required
              minLength={6}
              value={pwConfirm}
              onChange={(e) => setPwConfirm(e.target.value)}
              className="saas-input"
            />
          </div>
        </form>
      </Modal>

      {/* Toast Stack */}
      {toasts.length > 0 && (
        <div
          className="no-print fixed bottom-20 right-4 z-50 flex max-w-sm flex-col gap-2 lg:bottom-5"
          aria-live="polite"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`saas-card flex items-center gap-2.5 px-4 py-3 text-sm font-medium shadow-[var(--shadow-popover)] animate-[saas-modal-in_160ms_ease-out] ${
                t.tone === 'success'
                  ? 'border-emerald-200/90 bg-emerald-50/95 text-emerald-900'
                  : t.tone === 'error'
                    ? 'border-rose-200/90 bg-rose-50/95 text-rose-900'
                    : 'border-slate-200/90 bg-white/95 text-slate-800'
              }`}
            >
              {t.tone === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : t.tone === 'error' ? (
                <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
              ) : (
                <Info className="h-4 w-4 shrink-0 text-sky-600" />
              )}
              <span>{t.message}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export default App;
