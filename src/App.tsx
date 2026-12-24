import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Info, XCircle } from 'lucide-react';
import { Layout, type NavAlertItem, type TodaySummary } from './components/Layout.tsx';
import { Modal } from './components/Modal.tsx';
import { DEFAULT_RECEIPT_OPTIONS } from './components/ReceiptPrint.tsx';
import {
  api,
  friendlyErr,
  setCurrentUserRole,
  setUnauthorizedHandler,
} from './lib/api.ts';
import {
  DAY_MS,
  confirmedDebt,
  confirmedPaid,
  isPaymentPending,
  toIsoDate,
} from './lib/format.ts';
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
import { LoginPage } from './pages/LoginPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { NewBillPage } from './pages/NewBillPage.tsx';
import { BillsPage } from './pages/BillsPage.tsx';
import { CustomersPage } from './pages/CustomersPage.tsx';
import { OperationsPage, type OperationsTab } from './pages/OperationsPage.tsx';
import { FinancePage, type FinanceTab } from './pages/FinancePage.tsx';
import { SettingsPage, type SettingsTab } from './pages/SettingsPage.tsx';

const BRANCH_STORAGE_KEY = 'siam-branch-id';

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

export function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loginMessage, setLoginMessage] = useState<string | undefined>(undefined);

  const [branches, setBranches] = useState<Branch[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState<number | null>(() => {
    try {
      const saved = window.localStorage.getItem(BRANCH_STORAGE_KEY);
      return saved ? Number(saved) || null : null;
    } catch {
      return null;
    }
  });
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);

  const [activePage, setActivePage] = useState<NavPage>('home');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('branch');
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);

  // Navigation handoff state
  const [billPrefill, setBillPrefill] = useState<BillPrefill | null>(null);
  const [initialBillId, setInitialBillId] = useState<number | null>(null);

  // Sidebar live summary
  const [todaySummary, setTodaySummary] = useState<TodaySummary | undefined>(undefined);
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

  const bumpRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  // Global 401 handler
  useEffect(() => {
    setUnauthorizedHandler((thaiMessage) => {
      setUser(null);
      setCurrentUserRole(null);
      setLoginMessage(thaiMessage || 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // Restore session on initial mount
  useEffect(() => {
    let alive = true;
    async function restore() {
      try {
        const meRes = await api.auth.me();
        const uid = meRes.data?.user?.id;
        if (!uid) {
          if (alive) setBooting(false);
          return;
        }
        const stRes = await api
          .from<StaffMember>('staff')
          .select('user_id,username,full_name,role,branch_id,active,avatar_path')
          .eq('user_id', uid)
          .maybeSingle();
        const st = stRes.data;
        if (alive && st && st.active) {
          const restored: AuthUser = {
            uid: st.user_id,
            username: st.username,
            name: st.full_name || st.username,
            role: st.role,
            branchId: st.branch_id,
            avatarPath: st.avatar_path,
          };
          setCurrentUserRole(restored.role);
          setUser(restored);
        }
      } catch {
        // Stay on LoginPage
      } finally {
        if (alive) setBooting(false);
      }
    }
    void restore();
    return () => {
      alive = false;
    };
  }, []);

  const loadBranchesAndSettings = useCallback(async () => {
    if (!user) return;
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
      setBranches(brList);

      if (setRes.data?.value) {
        const raw = setRes.data.value;
        setSettings({
          ...DEFAULT_APP_SETTINGS,
          ...raw,
          rc: { ...DEFAULT_RECEIPT_OPTIONS, ...(raw.rc || {}) },
        });
      }

      setSelectedBranchId((prev) => {
        if (user.role !== 'owner' && user.branchId) return user.branchId;
        if (prev && brList.some((b) => b.id === prev)) return prev;
        const firstActive = brList.find((b) => b.active) || brList[0];
        return firstActive ? firstActive.id : null;
      });
    } catch (err) {
      notify(friendlyErr(err, 'โหลดข้อมูลสาขาไม่สำเร็จ'), 'error');
    }
  }, [user, notify]);

  useEffect(() => {
    if (user) {
      setCurrentUserRole(user.role);
      void loadBranchesAndSettings();
    }
  }, [user, loadBranchesAndSettings]);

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

  // Sidebar today summary & alerts
  useEffect(() => {
    if (!user || !currentBranch) return;
    let alive = true;
    async function loadSummary() {
      if (!currentBranch) return;
      try {
        const todayIso = toIsoDate(new Date());
        const t0 = new Date(`${todayIso}T00:00:00+07:00`).toISOString();
        const t1 = new Date(new Date(t0).getTime() + DAY_MS).toISOString();
        const [billsRes, dltRes] = await Promise.all([
          api
            .from<Bill>('bills')
            .select('id,total,refund_total,status,payments(*)')
            .eq('branch_id', currentBranch.id)
            .neq('status', 'void')
            .gte('bill_at', t0)
            .lt('bill_at', t1)
            .limit(200),
          api
            .from<{ bill_id: number; status: string }>('dlt_jobs')
            .select('bill_id,status')
            .eq('branch_id', currentBranch.id)
            .neq('status', 'done')
            .limit(200),
        ]);
        if (!alive) return;
        const todayBills = billsRes.data || [];
        const paidToday = todayBills.reduce((s, b) => s + confirmedPaid(b), 0);
        const debtCount = todayBills.filter((b) => confirmedDebt(b) > 0.004).length;
        const pendingTransfers = todayBills.reduce(
          (s, b) => s + (b.payments || []).filter(isPaymentPending).length,
          0,
        );
        const dltWaiting = (dltRes.data || []).length;

        setTodaySummary({
          billCount: todayBills.length,
          paidToday,
          debtCount,
          dltWaiting,
          pendingTransfers,
        });
        setBadges({
          dlt: dltWaiting,
          close: pendingTransfers,
        });
        setAlerts([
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
          {
            key: 'dlt',
            label: 'งานขนส่งค้างดำเนินการ',
            count: dltWaiting,
            tone: 'sky',
            onClick: () => setActivePage('dlt'),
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

  const handleNavigate = useCallback(
    (
      page: NavPage,
      opts?: {
        billId?: number;
        prefillVehicle?: Partial<Vehicle>;
        prefillCustomer?: Partial<Customer>;
        queueId?: number;
      },
    ) => {
      if (opts?.billId) setInitialBillId(opts.billId);
      else if (page !== 'income' && page !== 'docs' && page !== 'inst') {
        setInitialBillId(null);
      }

      if (opts?.prefillVehicle || opts?.prefillCustomer || opts?.queueId) {
        setBillPrefill({
          vehicle: opts.prefillVehicle,
          customer: opts.prefillCustomer,
          queueId: opts.queueId,
        });
      }
      if (page === 'backup' || page === 'bell') {
        setSettingsTab('system');
      } else if (page === 'settings' || page === 'audit') {
        setSettingsTab('branch');
      }
      setActivePage(page);
    },
    [],
  );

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
    setBillPrefill({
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
    setActivePage('add');
  }, []);

  const handleNewBillForVehicle = useCallback((vehicle: Vehicle, customer?: Customer) => {
    setBillPrefill({ vehicle, customer });
    setActivePage('add');
  }, []);

  const handleOpenBillFromQueue = useCallback(
    (vehicle: Partial<Vehicle>, customer?: Partial<Customer>, queueId?: number) => {
      setBillPrefill({ vehicle, customer, queueId });
      setActivePage('add');
    },
    [],
  );

  const handleLogout = async () => {
    await api.auth.logout();
    setUser(null);
    setCurrentUserRole(null);
    setLoginMessage(undefined);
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
          setActivePage('home');
        }}
      />
    );
  }

  const queueEnabled = currentBranch
    ? !(settings.queue_off || []).includes(currentBranch.id)
    : true;

  const renderPage = () => {
    if (activePage === 'home' || activePage === 'dash') {
      return (
        <DashboardPage
          user={user}
          branch={currentBranch}
          branches={branches}
          onNavigate={handleNavigate}
          refreshKey={refreshKey}
        />
      );
    }

    if (activePage === 'add' || activePage === 'calc') {
      return (
        <NewBillPage
          user={user}
          branch={currentBranch}
          settings={settings}
          prefill={billPrefill}
          onClearPrefill={() => setBillPrefill(null)}
          onBillCreated={() => {
            bumpRefresh();
          }}
          onNavigate={(p) => handleNavigate(p)}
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
      const tab: OperationsTab = activePage;
      return (
        <OperationsPage
          user={user}
          branch={currentBranch}
          branches={branches}
          settings={settings}
          activeTab={tab}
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

    // settings, backup, bell, audit
    return (
      <SettingsPage
        user={user}
        branch={currentBranch}
        branches={branches}
        settings={settings}
        activeTab={settingsTab}
        onTabChange={setSettingsTab}
        refreshKey={refreshKey}
        onBranchesUpdated={loadBranchesAndSettings}
        onSettingsUpdated={setSettings}
        onNotify={notify}
      />
    );
  };

  return (
    <>
      <Layout
        user={user}
        branches={branches}
        currentBranch={currentBranch}
        onSelectBranch={user.role === 'owner' ? handleSelectBranch : undefined}
        activePage={activePage}
        onNavigate={(p) => handleNavigate(p)}
        searchValue={searchQuery}
        onSearch={setSearchQuery}
        badges={badges}
        alerts={alerts}
        todaySummary={todaySummary}
        queueEnabled={queueEnabled}
        onChangePassword={() => {
          setPwNew('');
          setPwConfirm('');
          setPwOpen(true);
        }}
        onLogout={() => void handleLogout()}
      >
        {renderPage()}
      </Layout>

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
