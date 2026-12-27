import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Building2,
  Database,
  Download,
  History,
  KeyRound,
  Lock,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  Sliders,
  Smartphone,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  AppSettings,
  AuthUser,
  Branch,
  PingResult,
  StaffMember,
  UserRole,
} from '../lib/types.ts';
import { userRole } from '../lib/types.ts';
import { api, clearQueryCache, friendlyErr } from '../lib/api.ts';
import { formatDateTimeThai } from '../lib/format.ts';
import { Modal } from '../components/Modal.tsx';
import { SmsSettings } from '../components/SmsSettings.tsx';
import { BackupRestore, type RestoreRequest } from '../components/BackupRestore.tsx';
import { RefreshNote } from '../components/RefreshNote.tsx';
import { ExpiryFix } from '../components/ExpiryFix.tsx';
import { CommRatesCard } from '../components/CommRatesCard.tsx';
import { AuditLogCard } from '../components/AuditLogCard.tsx';
import type { CommRates } from '../lib/commission.ts';

export type SettingsTab = 'branch' | 'staff' | 'rates' | 'sms' | 'line' | 'system' | 'audit';

export interface SettingsPageProps {
  user: AuthUser;
  branch: Branch | null;
  branches: Branch[];
  settings: AppSettings;
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  refreshKey: number;
  onBranchesUpdated: () => Promise<void> | void;
  onSettingsUpdated: (next: AppSettings) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

interface BackupSnapshot {
  id: number;
  created_at: string;
  kind: 'auto' | 'manual';
  size_bytes: number;
  counts: Record<string, number>;
  skipped: string[];
}

interface LineSecretStatus {
  token: string | null;
  to: string;
  secret: string | null;
}

interface LineSchedule {
  daily: string;
  remind: string;
}

const ROLE_LABELS: Record<UserRole, string> = {
  owner: 'เจ้าของร้าน',
  head: 'หัวหน้าสาขา',
  staff: 'พนักงาน',
  acct: 'ฝ่ายบัญชี (ดูอย่างเดียว)',
};

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsPage({
  user,
  branch,
  branches,
  settings,
  activeTab,
  onTabChange,
  refreshKey,
  onBranchesUpdated,
  onSettingsUpdated,
  onNotify,
}: SettingsPageProps) {
  const isOwner = user.role === 'owner';

  // --- TAB 1: BRANCHES ---
  const [selectedBranchId, setSelectedBranchId] = useState<number>(
    branch?.id || branches[0]?.id || 0,
  );
  const [branchForm, setBranchForm] = useState({
    code: '',
    name: '',
    address: '',
    phone: '',
    line_id: '',
    promptpay: '',
    active: true,
  });
  const [savingBranch, setSavingBranch] = useState(false);
  const [addBranchOpen, setAddBranchOpen] = useState(false);
  const [newBranch, setNewBranch] = useState({
    code: '',
    name: '',
    address: '',
    phone: '',
    promptpay: '',
  });

  // --- TAB 2: STAFF ---
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [staffLoading, setStaffLoading] = useState(false);
  const [addStaffOpen, setAddStaffOpen] = useState(false);
  const [newStaff, setNewStaff] = useState({
    username: '',
    password: '',
    full_name: '',
    role: 'staff' as UserRole,
    branch_id: String(branch?.id || branches[0]?.id || ''),
  });
  const [savingStaff, setSavingStaff] = useState(false);
  const [resetTarget, setResetTarget] = useState<StaffMember | null>(null);
  const [resetPw, setResetPw] = useState('');

  // --- TAB 3: RATES & APP SETTINGS ---
  const [draftSettings, setDraftSettings] = useState<AppSettings>(settings);
  const [expCatsText, setExpCatsText] = useState(settings.exp_cats.join(', '));
  const [passthruText, setPassthruText] = useState(settings.passthru.join(', '));
  const [savingRates, setSavingRates] = useState(false);

  // --- TAB 4: LINE, BACKUP & HEALTH ---
  const [pingResult, setPingResult] = useState<PingResult | null>(null);
  const [pingLoading, setPingLoading] = useState(false);
  const [backups, setBackups] = useState<BackupSnapshot[]>([]);
  const [backupLoading, setBackupLoading] = useState(false);
  const [runningBackup, setRunningBackup] = useState(false);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [restoreReq, setRestoreReq] = useState<RestoreRequest>(null);
  const clearRestore = useCallback(() => setRestoreReq(null), []);

  const [lineStatus, setLineStatus] = useState<LineSecretStatus | null>(null);
  const [lineToken, setLineToken] = useState('');
  const [lineTo, setLineTo] = useState('');
  const [lineSecret, setLineSecret] = useState('');
  const [lineOa, setLineOa] = useState(settings.line_oa || '');
  const [lineSchedule, setLineSchedule] = useState<LineSchedule>({
    daily: '20:00',
    remind: '09:00',
  });
  const [savingLine, setSavingLine] = useState(false);

  // --- OWNER LINE ANOMALY ALERTS ---
  const [alertEnabled, setAlertEnabled] = useState(settings.alerts?.enabled !== false);
  const [alertVoidRefund, setAlertVoidRefund] = useState(settings.alerts?.void_refund !== false);
  const [alertDiscountMin, setAlertDiscountMin] = useState(
    String(settings.alerts?.discount_min ?? 100),
  );
  const [alertCashShortMin, setAlertCashShortMin] = useState(
    String(settings.alerts?.cash_short_min ?? 50),
  );
  const [savingAlerts, setSavingAlerts] = useState(false);

  // Sync branch form when selection changes
  useEffect(() => {
    const target =
      branches.find((b) => b.id === selectedBranchId) || branch || branches[0];
    if (!target) return;
    setSelectedBranchId(target.id);
    setBranchForm({
      code: target.code || '',
      name: target.name || '',
      address: target.address || '',
      phone: target.phone || '',
      line_id: target.line_id || '',
      promptpay: target.promptpay || '',
      active: Boolean(target.active),
    });
  }, [branches, branch, selectedBranchId]);

  useEffect(() => {
    setDraftSettings(settings);
    setExpCatsText((settings.exp_cats || []).join(', '));
    setPassthruText((settings.passthru || []).join(', '));
    setLineOa(settings.line_oa || '');
    setAlertEnabled(settings.alerts?.enabled !== false);
    setAlertVoidRefund(settings.alerts?.void_refund !== false);
    setAlertDiscountMin(String(settings.alerts?.discount_min ?? 100));
    setAlertCashShortMin(String(settings.alerts?.cash_short_min ?? 50));
  }, [settings]);

  const loadStaff = useCallback(async () => {
    if (!isOwner) return;
    setStaffLoading(true);
    try {
      const res = await api
        .from<StaffMember>('staff')
        .select('*')
        .order('created_at', { ascending: true });
      if (res.error) throw new Error(res.error.message);
      setStaffList(res.data || []);
    } catch (err) {
      onNotify(friendlyErr(err, 'โหลดรายชื่อพนักงานไม่สำเร็จ'), 'error');
    } finally {
      setStaffLoading(false);
    }
  }, [isOwner, onNotify]);

  const runPing = useCallback(async () => {
    setPingLoading(true);
    try {
      const res = await api.ping(isOwner);
      if (res.error) throw new Error(res.error.message);
      setPingResult(res.data || null);
    } catch (err) {
      onNotify(friendlyErr(err, 'ตรวจสอบสุขภาพระบบไม่สำเร็จ'), 'error');
    } finally {
      setPingLoading(false);
    }
  }, [isOwner, onNotify]);

  const loadSystemData = useCallback(async () => {
    void runPing();
    if (!isOwner) return;
    setBackupLoading(true);
    try {
      const [bkRes, lsRes, scRes] = await Promise.all([
        api.rpc<BackupSnapshot[]>('backup_list'),
        api.rpc<LineSecretStatus>('line_secret_status'),
        api.rpc<LineSchedule>('line_schedule'),
      ]);
      if (!bkRes.error && bkRes.data) setBackups(bkRes.data);
      if (!lsRes.error && lsRes.data) {
        setLineStatus(lsRes.data);
        setLineTo(lsRes.data.to || '');
      }
      if (!scRes.error && scRes.data) setLineSchedule(scRes.data);
    } catch (err) {
      onNotify(friendlyErr(err, 'โหลดข้อมูลระบบไม่สำเร็จ'), 'error');
    } finally {
      setBackupLoading(false);
    }
  }, [isOwner, runPing, onNotify]);

  useEffect(() => {
    if (activeTab === 'staff' && isOwner) void loadStaff();
    if (activeTab === 'line' || activeTab === 'system') void loadSystemData();
  }, [activeTab, isOwner, loadStaff, loadSystemData, refreshKey]);

  // --- HANDLERS: BRANCH ---
  const handleSaveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner || !selectedBranchId) return;
    setSavingBranch(true);
    try {
      const res = await api
        .from('branches')
        .update({
          code: branchForm.code.trim(),
          name: branchForm.name.trim(),
          address: branchForm.address.trim(),
          phone: branchForm.phone.trim(),
          line_id: branchForm.line_id.trim(),
          promptpay: branchForm.promptpay.trim(),
          active: branchForm.active ? 1 : 0,
        })
        .eq('id', selectedBranchId);
      if (res.error) throw new Error(res.error.message);
      onNotify('บันทึกข้อมูลสาขาเรียบร้อย', 'success');
      await onBranchesUpdated();
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกข้อมูลสาขาไม่สำเร็จ'), 'error');
    } finally {
      setSavingBranch(false);
    }
  };

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    if (!newBranch.code.trim() || !newBranch.name.trim()) {
      onNotify('กรุณากรอกรหัสสาขาและชื่อสาขา', 'error');
      return;
    }
    setSavingBranch(true);
    try {
      const res = await api.from('branches').insert({
        code: newBranch.code.trim().toUpperCase(),
        name: newBranch.name.trim(),
        address: newBranch.address.trim(),
        phone: newBranch.phone.trim(),
        promptpay: newBranch.promptpay.trim(),
        active: 1,
      });
      if (res.error) throw new Error(res.error.message);
      setAddBranchOpen(false);
      setNewBranch({ code: '', name: '', address: '', phone: '', promptpay: '' });
      onNotify('เพิ่มสาขาใหม่เรียบร้อย', 'success');
      await onBranchesUpdated();
    } catch (err) {
      onNotify(friendlyErr(err, 'เพิ่มสาขาไม่สำเร็จ'), 'error');
    } finally {
      setSavingBranch(false);
    }
  };

  // --- HANDLERS: STAFF ---
  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setSavingStaff(true);
    try {
      const res = await api.rpc('create_staff', {
        p_username: newStaff.username.trim(),
        p_password: newStaff.password,
        p_full_name: newStaff.full_name.trim(),
        p_role: newStaff.role,
        p_branch: newStaff.role === 'owner' || newStaff.role === 'acct' ? null : Number(newStaff.branch_id) || null,
      });
      if (res.error) throw new Error(res.error.message);
      setAddStaffOpen(false);
      setNewStaff({
        username: '',
        password: '',
        full_name: '',
        role: 'staff',
        branch_id: String(branch?.id || branches[0]?.id || ''),
      });
      onNotify('สร้างบัญชีพนักงานใหม่เรียบร้อย', 'success');
      void loadStaff();
    } catch (err) {
      onNotify(friendlyErr(err, 'สร้างบัญชีพนักงานไม่สำเร็จ'), 'error');
    } finally {
      setSavingStaff(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget || !isOwner) return;
    setSavingStaff(true);
    try {
      const res = await api.rpc('reset_staff_password', {
        p_user: resetTarget.user_id,
        p_password: resetPw,
      });
      if (res.error) throw new Error(res.error.message);
      setResetTarget(null);
      setResetPw('');
      onNotify(`ตั้งรหัสผ่านใหม่ให้ ${resetTarget.full_name} เรียบร้อย`, 'success');
    } catch (err) {
      onNotify(friendlyErr(err, 'รีเซ็ตรหัสผ่านไม่สำเร็จ'), 'error');
    } finally {
      setSavingStaff(false);
    }
  };

  const handleUpdateStaffField = async (
    s: StaffMember,
    patch: Partial<{ role: UserRole; active: number; branch_id: number | null; perm: string }>,
  ) => {
    if (!isOwner) return;
    try {
      const res = await api.from('staff').update(patch).eq('user_id', s.user_id);
      if (res.error) throw new Error(res.error.message);
      onNotify(`อัปเดตข้อมูล ${s.full_name} แล้ว`, 'success');
      void loadStaff();
    } catch (err) {
      onNotify(friendlyErr(err, 'อัปเดตข้อมูลพนักงานไม่สำเร็จ'), 'error');
    }
  };

  const saveCommRates = async (comm: CommRates) => {
    const next: AppSettings = { ...settings, comm };
    const res = await api.from('app_settings').upsert({ key: 'main', value: next, updated_by_name: user.name }, { onConflict: 'key' });
    if (res.error) throw new Error(res.error.message);
    onSettingsUpdated(next);
  };

  // --- HANDLERS: RATES & SETTINGS ---
  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setSavingRates(true);
    try {
      const next: AppSettings = {
        ...draftSettings,
        // ค่าคอม/ยอดยกมา/แจ้งเตือนบันทึกแยก ใช้ค่าล่าสุดเสมอ
        comm: settings.comm,
        books: settings.books,
        alerts: settings.alerts,
        exp_cats: expCatsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        passthru: passthruText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      const res = await api.from('app_settings').upsert(
        {
          key: 'main',
          value: next,
          updated_by_name: user.name,
        },
        { onConflict: 'key' },
      );
      if (res.error) throw new Error(res.error.message);
      onSettingsUpdated(next);
      onNotify('บันทึกอัตราค่าบริการและการตั้งค่าเรียบร้อย', 'success');
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกการตั้งค่าไม่สำเร็จ'), 'error');
    } finally {
      setSavingRates(false);
    }
  };

  const toggleQueueOffBranch = (branchId: number) => {
    const cur = new Set(draftSettings.queue_off || []);
    if (cur.has(branchId)) cur.delete(branchId);
    else cur.add(branchId);
    setDraftSettings({ ...draftSettings, queue_off: [...cur] });
  };

  // --- HANDLERS: LINE & BACKUP ---
  const handleSaveLine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setSavingLine(true);
    try {
      if (lineToken.trim() || lineSecret.trim() || lineTo !== (lineStatus?.to || '')) {
        const sRes = await api.rpc('set_line_secrets', {
          p_token: lineToken.trim() || null,
          p_to: lineTo.trim(),
          p_secret: lineSecret.trim() || null,
        });
        if (sRes.error) throw new Error(sRes.error.message);
      }
      const scRes = await api.rpc('set_line_schedule', {
        p_daily: lineSchedule.daily,
        p_remind: lineSchedule.remind,
      });
      if (scRes.error) throw new Error(scRes.error.message);

      if (lineOa.trim() !== (settings.line_oa || '')) {
        const next: AppSettings = { ...settings, line_oa: lineOa.trim() };
        const aRes = await api.from('app_settings').upsert(
          { key: 'main', value: next, updated_by_name: user.name },
          { onConflict: 'key' },
        );
        if (aRes.error) throw new Error(aRes.error.message);
        onSettingsUpdated(next);
      }
      setLineToken('');
      setLineSecret('');
      onNotify('บันทึกการตั้งค่า LINE เรียบร้อย', 'success');
      void loadSystemData();
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกการตั้งค่า LINE ไม่สำเร็จ'), 'error');
    } finally {
      setSavingLine(false);
    }
  };

  const handleSaveAlerts = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setSavingAlerts(true);
    try {
      const discountMin = Math.max(0, Math.floor(Number(alertDiscountMin) || 0));
      const cashShortMin = Math.max(0, Math.floor(Number(alertCashShortMin) || 0));
      const next: AppSettings = {
        ...settings,
        alerts: {
          enabled: alertEnabled,
          void_refund: alertVoidRefund,
          discount_min: discountMin,
          cash_short_min: cashShortMin,
        },
      };
      const res = await api.from('app_settings').upsert(
        { key: 'main', value: next, updated_by_name: user.name },
        { onConflict: 'key' },
      );
      if (res.error) throw new Error(res.error.message);
      onSettingsUpdated(next);
      onNotify('บันทึกการตั้งค่าแจ้งเตือนเจ้าของเรียบร้อย', 'success');
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกการตั้งค่าแจ้งเตือนไม่สำเร็จ'), 'error');
    } finally {
      setSavingAlerts(false);
    }
  };

  const handleBackupNow = async () => {
    if (!isOwner) return;
    setRunningBackup(true);
    try {
      const res = await api.rpc<number>('backup_now');
      if (res.error) throw new Error(res.error.message);
      onNotify('สำรองข้อมูลสำเร็จแล้ว', 'success');
      void loadSystemData();
    } catch (err) {
      onNotify(friendlyErr(err, 'สำรองข้อมูลไม่สำเร็จ'), 'error');
    } finally {
      setRunningBackup(false);
    }
  };

  const handleDownloadBackup = async (snap: BackupSnapshot) => {
    if (!isOwner) return;
    setDownloadingId(snap.id);
    try {
      const res = await api.rpc<Record<string, unknown>>('backup_get', { p_id: snap.id });
      if (res.error) throw new Error(res.error.message);
      const payload = {
        app: 'siam-service-backup',
        ...res.data,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `siamservice-backup-${snap.id}-${snap.created_at.slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify('ดาวน์โหลดไฟล์สำรองเรียบร้อย', 'success');
    } catch (err) {
      onNotify(friendlyErr(err, 'ดาวน์โหลดไฟล์สำรองไม่สำเร็จ'), 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  const TABS: Array<{ key: SettingsTab; label: string; icon: typeof Settings; ownerOnly?: boolean }> = [
    { key: 'branch', label: 'สาขา', icon: Building2 },
    { key: 'staff', label: 'พนักงาน', icon: Users, ownerOnly: true },
    { key: 'rates', label: 'ราคาและรายการ', icon: Sliders, ownerOnly: true },
    { key: 'sms', label: 'SMS', icon: Smartphone, ownerOnly: true },
    { key: 'line', label: 'LINE', icon: MessageSquare, ownerOnly: true },
    { key: 'system', label: 'สำรองข้อมูล', icon: Database },
    { key: 'audit', label: 'ประวัติการใช้งาน', icon: History, ownerOnly: true },
  ];

  const visibleTabs = TABS.filter((t) => !t.ownerOnly || isOwner);

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">ตั้งค่าระบบและร้านค้า</h1>
          <p className="saas-page-subtitle">
            สาขา พนักงาน ราคา และการสำรองข้อมูล
          </p>
        </div>

        <div className="saas-tabs flex-wrap">
          {visibleTabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onTabChange(t.key)}
                className={`saas-tab px-3 py-2 sm:text-sm ${active ? 'saas-tab-active' : ''}`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: BRANCHES */}
      {activeTab === 'branch' && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
          <div className="saas-card overflow-hidden">
            <div className="saas-section-header">
              <h2 className="text-sm font-bold text-slate-900">รายชื่อสาขา ({branches.length})</h2>
              {isOwner && (
                <button
                  type="button"
                  onClick={() => setAddBranchOpen(true)}
                  className="saas-btn-primary min-h-[40px] px-2.5 py-1 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  เพิ่มสาขา
                </button>
              )}
            </div>
            <div className="space-y-1.5 p-3">
              {branches.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setSelectedBranchId(b.id)}
                  className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left text-sm transition-colors ${
                    b.id === selectedBranchId
                      ? 'border-sky-300 bg-sky-50/80 text-sky-900'
                      : 'border-slate-200/80 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div>
                    <div className="font-semibold">{b.name}</div>
                    <div className="text-xs text-slate-500">รหัส {b.code}</div>
                  </div>
                  <span
                    className={
                      b.active ? 'saas-badge saas-badge-emerald' : 'saas-badge saas-badge-slate'
                    }
                  >
                    {b.active ? 'เปิดใช้งาน' : 'ปิด'}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={handleSaveBranch} className="saas-card overflow-hidden lg:col-span-2">
            <div className="saas-section-header">
              <h2 className="text-base font-bold text-slate-900">รายละเอียดสาขา & พร้อมเพย์</h2>
              {!isOwner && (
                <span className="saas-badge saas-badge-slate">
                  <Lock className="h-3 w-3" /> ดูอย่างเดียว
                </span>
              )}
            </div>

            <div className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="saas-label">ชื่อสาขา</label>
                  <input
                    type="text"
                    disabled={!isOwner}
                    value={branchForm.name}
                    onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
                    className="saas-input"
                  />
                </div>
                <div>
                  <label className="saas-label">รหัสสาขา (ใช้ขึ้นต้นเลขบิล)</label>
                  <input
                    type="text"
                    disabled={!isOwner}
                    value={branchForm.code}
                    onChange={(e) => setBranchForm({ ...branchForm, code: e.target.value })}
                    className="saas-input"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="saas-label">ที่อยู่ใบเสร็จ</label>
                  <textarea
                    rows={2}
                    disabled={!isOwner}
                    value={branchForm.address}
                    onChange={(e) => setBranchForm({ ...branchForm, address: e.target.value })}
                    className="saas-textarea"
                  />
                </div>
                <div>
                  <label className="saas-label">เบอร์โทรร้าน</label>
                  <input
                    type="text"
                    disabled={!isOwner}
                    value={branchForm.phone}
                    onChange={(e) => setBranchForm({ ...branchForm, phone: e.target.value })}
                    className="saas-input"
                  />
                </div>
                <div>
                  <label className="saas-label">เบอร์ / เลขพร้อมเพย์ (สำหรับ QR รับเงิน)</label>
                  <input
                    type="text"
                    disabled={!isOwner}
                    value={branchForm.promptpay}
                    onChange={(e) => setBranchForm({ ...branchForm, promptpay: e.target.value })}
                    placeholder="เบอร์มือถือ 10 หลัก หรือ เลขผู้เสียภาษี 13 หลัก"
                    className="saas-input tabular-nums"
                  />
                </div>
                <div>
                  <label className="saas-label">LINE ID สาขา</label>
                  <input
                    type="text"
                    disabled={!isOwner}
                    value={branchForm.line_id}
                    onChange={(e) => setBranchForm({ ...branchForm, line_id: e.target.value })}
                    placeholder="@siamservice"
                    className="saas-input"
                  />
                </div>
                <div className="flex items-center pt-5">
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      disabled={!isOwner}
                      checked={branchForm.active}
                      onChange={(e) => setBranchForm({ ...branchForm, active: e.target.checked })}
                      className="h-4 w-4 rounded border-slate-300 text-sky-600"
                    />
                    เปิดใช้งานสาขานี้
                  </label>
                </div>
              </div>

              {isOwner && (
                <div className="flex justify-end pt-2">
                  <button type="submit" disabled={savingBranch} className="saas-btn-primary">
                    <Save className="h-4 w-4" />
                    {savingBranch ? 'กำลังบันทึก...' : 'บันทึกข้อมูลสาขา'}
                  </button>
                </div>
              )}
            </div>
          </form>
        </div>
      )}

      {/* TAB 2: STAFF (OWNER ONLY) */}
      {activeTab === 'staff' && isOwner && (
        <div className="space-y-4">
          <div className="saas-card flex items-center justify-between p-4">
            <div className="text-sm font-semibold text-slate-700">
              พนักงานทั้งหมด <span className="tabular-nums">{staffList.length}</span> บัญชี
            </div>
            <div className="flex items-center gap-2">
              <RefreshNote
                busy={staffLoading}
                onRefresh={() => {
                  clearQueryCache();
                  void loadStaff();
                }}
              />
              <button
                type="button"
                onClick={() => setAddStaffOpen(true)}
                className="saas-btn-primary min-h-[40px] text-xs"
              >
                <UserPlus className="h-4 w-4" />
                เพิ่มพนักงาน
              </button>
            </div>
          </div>

          <div className="saas-table-wrap">
            <table className="saas-table saas-table-stack md:min-w-[700px]">
              <thead>
                <tr>
                  <th>ชื่อ-นามสกุล / ชื่อผู้ใช้</th>
                  <th>ตำแหน่ง</th>
                  <th>สาขา</th>
                  <th>สถานะ</th>
                  <th className="text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody>
                {staffList.map((s) => {
                  const isSelf = s.user_id === user.uid;
                  const active = Boolean(s.active);
                  return (
                    <tr key={s.user_id}>
                      <td>
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                          <span>{s.full_name}</span>
                          {isSelf && (
                            <span className="saas-badge saas-badge-sky text-[13px]">คุณ</span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500">@{s.username}</div>
                      </td>
                      <td>
                        <select
                          disabled={isSelf}
                          value={userRole(s)}
                          onChange={(e) => {
                            const role = e.target.value as UserRole;
                            // ฝ่ายบัญชีเก็บเป็น staff + perm='acct'
                            void handleUpdateStaffField(s, {
                              role: role === 'acct' ? 'staff' : role,
                              perm: role === 'acct' ? 'acct' : '',
                              branch_id: role === 'owner' ? null : s.branch_id || branches[0]?.id || 1,
                            });
                          }}
                          className="saas-select w-auto font-semibold"
                        >
                          <option value="owner">{ROLE_LABELS.owner}</option>
                          <option value="head">{ROLE_LABELS.head}</option>
                          <option value="staff">{ROLE_LABELS.staff}</option>
                          <option value="acct">{ROLE_LABELS.acct}</option>
                        </select>
                      </td>
                      <td>
                        {s.role === 'owner' || userRole(s) === 'acct' ? (
                          <span className="inline-block px-2.5 text-xs font-medium text-slate-500">
                            ทุกสาขา
                          </span>
                        ) : (
                          <select
                            value={s.branch_id ?? ''}
                            onChange={(e) =>
                              void handleUpdateStaffField(s, {
                                branch_id: Number(e.target.value) || null,
                              })
                            }
                            className="saas-select w-auto"
                          >
                            {branches.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() =>
                            void handleUpdateStaffField(s, { active: active ? 0 : 1 })
                          }
                          className={`min-h-[36px] transition-colors disabled:opacity-50 ${
                            active
                              ? 'saas-badge saas-badge-emerald hover:bg-emerald-100'
                              : 'saas-badge saas-badge-rose hover:bg-rose-100'
                          }`}
                        >
                          {active ? 'ใช้งานอยู่' : 'ระงับแล้ว'}
                        </button>
                      </td>
                      <td className="text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget(s);
                            setResetPw('');
                          }}
                          className="saas-btn-secondary min-h-[40px] px-2.5 py-1 text-xs"
                        >
                          <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                          รีเซ็ตรหัส
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: RATES & SETTINGS (OWNER ONLY) */}
      {activeTab === 'rates' && isOwner && (
        <div className="space-y-4">
        <form onSubmit={handleSaveRates} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Service & Inspection Fees */}
            <div className="saas-card overflow-hidden">
              <div className="saas-section-header">
                <div className="flex items-center gap-2.5">
                  <span className="saas-step-badge">1</span>
                  <h2 className="text-base font-bold text-slate-900">ค่าบริการและค่าตรวจสภาพ (บาท)</h2>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 p-5">
                {(
                  [
                    ['fee_tax', 'ค่าฝากต่อภาษี'],
                    ['fee_prb_moto', 'ค่าต่อ พ.ร.บ. (จยย.)'],
                    ['fee_prb_car', 'ค่าต่อ พ.ร.บ. (รถยนต์)'],
                    ['fee_tr_car', 'ค่าโอนรถยนต์'],
                    ['fee_tr_moto', 'ค่าโอน จยย.'],
                    ['insp_car', 'ค่าตรวจสภาพ (รถยนต์)'],
                    ['insp_heavy', 'ค่าตรวจสภาพ (>2,000 กก.)'],
                    ['insp_moto', 'ค่าตรวจสภาพ (จยย.)'],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key}>
                    <label className="saas-label">{label}</label>
                    <input
                      type="number"
                      value={draftSettings[key]}
                      onChange={(e) =>
                        setDraftSettings({ ...draftSettings, [key]: Number(e.target.value) || 0 })
                      }
                      className="saas-input tabular-nums"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Thresholds & Queue Toggle */}
            <div className="saas-card overflow-hidden">
              <div className="saas-section-header">
                <div className="flex items-center gap-2.5">
                  <span className="saas-step-badge">2</span>
                  <h2 className="text-base font-bold text-slate-900">เกณฑ์อายุรถและงานขนส่งล่าช้า</h2>
                </div>
              </div>
              <div className="space-y-4 p-5">
                <div className="grid grid-cols-2 gap-3">
                  {(
                    [
                      ['insp_age_car', 'อายุรถยนต์ต้องตรวจ (ปี)'],
                      ['insp_age_moto', 'อายุ จยย. ต้องตรวจ (ปี)'],
                      ['dlt_late_received', 'ขนส่งล่าช้า: รับเรื่อง (วัน)'],
                      ['dlt_late_submitted', 'ขนส่งล่าช้า: ยื่นแล้ว (วัน)'],
                      ['dlt_late_plate', 'ขนส่งล่าช้า: ได้ป้ายแล้ว (วัน)'],
                      ['pick_days', 'วันนัดรับเล่มมาตรฐาน (วัน)'],
                    ] as const
                  ).map(([key, label]) => (
                    <div key={key}>
                      <label className="saas-label">{label}</label>
                      <input
                        type="number"
                        value={draftSettings[key]}
                        onChange={(e) =>
                          setDraftSettings({ ...draftSettings, [key]: Number(e.target.value) || 0 })
                        }
                        className="saas-input tabular-nums"
                      />
                    </div>
                  ))}
                </div>

                <div className="border-t border-slate-100 pt-3">
                  <div className="saas-label">ใช้คิวตรวจสภาพที่สาขา</div>
                  <p className="mb-2 text-sm text-slate-500">
                    สาขาที่ปิดจะไม่เห็นหน้าคิว ให้ลงผลตรวจที่ "ติดตามงาน" แทน ข้อมูลคิวเดิมยังอยู่
                  </p>
                  <div className="flex flex-wrap gap-2.5">
                    {branches.map((b) => {
                      const enabled = !(draftSettings.queue_off || []).includes(b.id);
                      return (
                        <label
                          key={b.id}
                          className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-slate-300/90 px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
                        >
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={() => toggleQueueOffBranch(b.id)}
                            className="h-4 w-4 rounded border-slate-300 text-sky-600"
                          />
                          {b.name}
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Categories & Receipt */}
            <div className="saas-card overflow-hidden lg:col-span-2">
              <div className="saas-section-header">
                <div className="flex items-center gap-2.5">
                  <span className="saas-step-badge">3</span>
                  <h2 className="text-base font-bold text-slate-900">รายการหมวดหมู่ & ใบเสร็จ</h2>
                </div>
              </div>
              <div className="space-y-4 p-5">
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <div>
                    <label className="saas-label">หมวดรายจ่ายร้าน (คั่นด้วยจุลภาค ,)</label>
                    <textarea
                      rows={2}
                      value={expCatsText}
                      onChange={(e) => setExpCatsText(e.target.value)}
                      className="saas-textarea"
                    />
                  </div>
                  <div>
                    <label className="saas-label">รายการเงินผ่านมือ (คั่นด้วยจุลภาค ,)</label>
                    <input
                      type="text"
                      value={passthruText}
                      onChange={(e) => setPassthruText(e.target.value)}
                      className="saas-input"
                    />
                  </div>
                  <div>
                    <label className="saas-label">รูปแบบใบเสร็จ A4</label>
                    <select
                      value={draftSettings.rc.a4}
                      onChange={(e) =>
                        setDraftSettings({
                          ...draftSettings,
                          rc: { ...draftSettings.rc, a4: e.target.value as 'half' | 'full' },
                        })
                      }
                      className="saas-select"
                    >
                      <option value="half">ครึ่ง A4 แบ่งฉีก (ต้นฉบับ + สำเนา)</option>
                      <option value="full">เต็มหน้า A4</option>
                    </select>
                  </div>
                  <div>
                    <label className="saas-label">ข้อความท้ายใบเสร็จ</label>
                    <input
                      type="text"
                      value={draftSettings.rc.foot || ''}
                      onChange={(e) =>
                        setDraftSettings({
                          ...draftSettings,
                          rc: { ...draftSettings.rc, foot: e.target.value },
                        })
                      }
                      className="saas-input"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <button type="submit" disabled={savingRates} className="saas-btn-primary">
                    <Save className="h-4 w-4" />
                    {savingRates ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่าทั้งหมด'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </form>
        <CommRatesCard rates={settings.comm} onSave={saveCommRates} onNotify={onNotify} />
        </div>
      )}

      {activeTab === 'sms' && isOwner && (
        <SmsSettings
          user={user}
          branch={branch}
          settings={settings}
          onSettingsUpdated={onSettingsUpdated}
          onNotify={onNotify}
        />
      )}

      {/* TAB: LINE */}
      {activeTab === 'line' && isOwner && (
        <div className="max-w-3xl space-y-4">
          <form onSubmit={handleSaveLine} className="saas-card overflow-hidden">
            <div className="saas-section-header">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-5 w-5 text-emerald-600" />
                <h2 className="text-base font-bold text-slate-900">LINE ของร้าน</h2>
              </div>
            </div>

            <div className="space-y-3.5 p-5">
              <div>
                <label className="saas-label">ชื่อ LINE ร้าน (แสดงบนใบเสร็จ)</label>
                <input
                  type="text"
                  value={lineOa}
                  onChange={(e) => setLineOa(e.target.value)}
                  placeholder="@siamservice"
                  className="saas-input"
                />
              </div>

              <div>
                <label className="saas-label">
                  กุญแจส่งข้อความ (Channel Access Token){lineStatus?.token ? ` ใส่แล้ว: ${lineStatus.token}` : ''}
                </label>
                <input
                  type="password"
                  value={lineToken}
                  onChange={(e) => setLineToken(e.target.value)}
                  placeholder="เว้นว่างหากไม่ต้องการเปลี่ยน"
                  className="saas-input"
                />
              </div>

              <div>
                <label className="saas-label">
                  ส่งสรุปยอดถึงใคร (LINE User ID หลายคนคั่นด้วย ,)
                </label>
                <input
                  type="text"
                  value={lineTo}
                  onChange={(e) => setLineTo(e.target.value)}
                  placeholder="Uxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  className="saas-input"
                />
              </div>

              <div>
                <label className="saas-label">
                  กุญแจรับข้อความ (Channel Secret){lineStatus?.secret ? ` ใส่แล้ว: ${lineStatus.secret}` : ''}
                </label>
                <input
                  type="password"
                  value={lineSecret}
                  onChange={(e) => setLineSecret(e.target.value)}
                  placeholder="เว้นว่างหากไม่ต้องการเปลี่ยน"
                  className="saas-input"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="saas-label">เวลาส่งสรุปยอดประจำวัน</label>
                  <input
                    type="time"
                    value={lineSchedule.daily}
                    onChange={(e) =>
                      setLineSchedule({ ...lineSchedule, daily: e.target.value })
                    }
                    className="saas-input tabular-nums"
                  />
                </div>
                <div>
                  <label className="saas-label">เวลาส่งเตือนลูกค้าหมดอายุ</label>
                  <input
                    type="time"
                    value={lineSchedule.remind}
                    onChange={(e) =>
                      setLineSchedule({ ...lineSchedule, remind: e.target.value })
                    }
                    className="saas-input tabular-nums"
                  />
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button type="submit" disabled={savingLine} className="saas-btn-primary">
                  <Save className="h-4 w-4" />
                  {savingLine ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่า LINE'}
                </button>
              </div>
            </div>
          </form>

          <form onSubmit={handleSaveAlerts} className="saas-card overflow-hidden">
            <div className="saas-section-header">
              <div className="flex items-center gap-2">
                <Bell className="h-5 w-5 text-amber-600" />
                <h2 className="text-base font-bold text-slate-900">แจ้งเตือนผิดปกติเข้า LINE เจ้าของทันที</h2>
              </div>
            </div>

            <div className="space-y-4 p-5">
              <p className="text-sm text-slate-600">
                ส่งข้อความแจ้งเตือนไปยัง LINE ผู้รับสรุปยอดด้านบนทันทีเมื่อเกิดรายการที่ควรตรวจสอบ
              </p>

              <div className="space-y-2">
                <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={alertEnabled}
                    onChange={(e) => setAlertEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600"
                  />
                  <span>เปิดใช้แจ้งเตือนทันที</span>
                </label>

                <label
                  className={`flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 ${
                    alertEnabled ? '' : 'opacity-60'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!alertEnabled}
                    checked={alertVoidRefund}
                    onChange={(e) => setAlertVoidRefund(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600"
                  />
                  <span>แจ้งเมื่ออนุมัติยกเลิกบิล / คืนเงิน</span>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="saas-label">แจ้งเมื่อส่วนลดตั้งแต่ (บาท)</label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    disabled={!alertEnabled}
                    value={alertDiscountMin}
                    onChange={(e) => setAlertDiscountMin(e.target.value)}
                    placeholder=""
                    className="saas-input tabular-nums"
                  />
                  <p className="mt-1 text-xs text-slate-500">ใส่ 0 หากต้องการปิดการแจ้งเตือนส่วนลด</p>
                </div>

                <div>
                  <label className="saas-label">แจ้งเมื่อปิดยอดเงินสดขาดตั้งแต่ (บาท)</label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    disabled={!alertEnabled}
                    value={alertCashShortMin}
                    onChange={(e) => setAlertCashShortMin(e.target.value)}
                    placeholder=""
                    className="saas-input tabular-nums"
                  />
                  <p className="mt-1 text-xs text-slate-500">ใส่ 0 หากต้องการปิดการแจ้งเตือนเงินสดขาด</p>
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button type="submit" disabled={savingAlerts} className="saas-btn-primary min-h-[44px]">
                  <Save className="h-4 w-4" />
                  {savingAlerts ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่าแจ้งเตือน'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* TAB: BACKUP & CONNECTION */}
      {activeTab === 'system' && (
        <div className="space-y-4">
          {isOwner && <ExpiryFix onNotify={onNotify} />}
          <div className="saas-card flex flex-wrap items-center justify-between gap-3 p-4 sm:px-5">
            <div>
              <h2 className="text-base font-bold text-slate-900">การเชื่อมต่อ</h2>
              <p
                className={`text-sm font-medium ${
                  !pingResult ? 'text-slate-600' : pingResult.avg < 1000 ? 'text-emerald-700' : 'text-amber-800'
                }`}
              >
                {pingLoading
                  ? 'กำลังตรวจ...'
                  : !pingResult
                    ? 'ยังตรวจไม่ได้ ลองกดตรวจอีกครั้ง'
                    : pingResult.avg < 1000
                      ? 'ระบบใช้งานได้ปกติ'
                      : 'ใช้งานได้ แต่ตอบช้ากว่าปกติ'}
              </p>
            </div>
            <button
              type="button"
              disabled={pingLoading}
              onClick={() => void runPing()}
              className="saas-btn-secondary"
            >
              <RefreshCw className={`h-4 w-4 ${pingLoading ? 'animate-spin' : ''}`} />
              ตรวจอีกครั้ง
            </button>
            {pingResult && (
              <details className="w-full text-sm text-slate-600">
                <summary className="cursor-pointer py-1 font-medium">ข้อมูลสำหรับช่างดูแลระบบ</summary>
                <p className="mt-1 tabular-nums [overflow-wrap:anywhere]">
                  {pingResult.via} · Edge {pingResult.edge || '–'} · Region{' '}
                  {pingResult.db_region || 'D1'} · DB เฉลี่ย {pingResult.avg} ms (
                  {(pingResult.db_ms || []).join(' / ') || '–'})
                </p>
              </details>
            )}
          </div>

          {isOwner ? (
            <div className="saas-card overflow-hidden">
              <div className="saas-section-header">
                <div className="flex items-center gap-2">
                  <Database className="h-5 w-5 text-sky-600" />
                  <h2 className="text-base font-bold text-slate-900">ข้อมูลสำรอง (เก็บ 7 ชุดล่าสุด)</h2>
                </div>
                <div className="flex flex-wrap gap-2">
                  <label className="saas-btn-secondary min-h-[40px] cursor-pointer px-3 text-xs">
                    <RotateCcw className="h-3.5 w-3.5" />
                    กู้ข้อมูลจากไฟล์
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="sr-only"
                      disabled={Boolean(restoreReq)}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) setRestoreReq({ kind: 'file', file });
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={runningBackup}
                    onClick={() => void handleBackupNow()}
                    className="saas-btn-primary min-h-[40px] px-3 text-xs"
                  >
                    <Database className="h-3.5 w-3.5" />
                    {runningBackup ? 'กำลังสำรอง...' : 'สำรองตอนนี้'}
                  </button>
                </div>
              </div>

              {backupLoading && backups.length === 0 ? (
                <div className="saas-empty text-xs">กำลังโหลดรายการสำรอง...</div>
              ) : backups.length === 0 ? (
                <div className="saas-empty text-xs">
                  ยังไม่มีชุดสำรองข้อมูล กด "สำรองตอนนี้" เพื่อสร้างชุดแรก
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="saas-table saas-table-stack text-xs">
                    <thead>
                      <tr>
                        <th>วันเวลา / ประเภท</th>
                        <th>ปริมาณข้อมูล</th>
                        <th className="text-right">จัดการ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {backups.map((snap) => (
                        <tr key={snap.id}>
                          <td>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-slate-900 tabular-nums">
                                {formatDateTimeThai(snap.created_at)}
                              </span>
                              <span
                                className={
                                  snap.kind === 'manual'
                                    ? 'saas-badge saas-badge-sky'
                                    : 'saas-badge saas-badge-slate'
                                }
                              >
                                {snap.kind === 'manual' ? 'กดเอง' : 'อัตโนมัติ'}
                              </span>
                            </div>
                          </td>
                          <td className="text-slate-500 tabular-nums">
                            {formatBytes(snap.size_bytes)} · บิล {snap.counts?.bills ?? 0} · รถ{' '}
                            {snap.counts?.vehicles ?? 0} · ลูกค้า {snap.counts?.customers ?? 0}
                          </td>
                          <td className="w-px whitespace-nowrap text-right">
                            <button
                              type="button"
                              disabled={Boolean(restoreReq)}
                              onClick={() => setRestoreReq({ kind: 'snap', id: snap.id, created_at: snap.created_at })}
                              className="saas-btn-secondary mr-2 min-h-[40px] shrink-0 px-2.5 py-1 text-xs"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              กู้คืน
                            </button>
                            <button
                              type="button"
                              disabled={downloadingId === snap.id}
                              onClick={() => void handleDownloadBackup(snap)}
                              className="saas-btn-secondary min-h-[40px] shrink-0 px-2.5 py-1 text-xs"
                            >
                              <Download className="h-3.5 w-3.5" />
                              {downloadingId === snap.id ? 'กำลังโหลด...' : 'ดาวน์โหลด'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="saas-card p-6 text-center text-sm text-slate-600">
              การสำรองข้อมูลทำได้เฉพาะเจ้าของร้าน
            </div>
          )}
        </div>
      )}

      {/* TAB: AUDIT LOG (OWNER ONLY) */}
      {activeTab === 'audit' && isOwner && (
        <AuditLogCard branches={branches} refreshKey={refreshKey} onNotify={onNotify} />
      )}

      {isOwner && (
        <BackupRestore
          request={restoreReq}
          onClear={clearRestore}
          onNotify={onNotify}
          onDone={() => {
            clearQueryCache();
            void onBranchesUpdated();
            void loadSystemData();
          }}
        />
      )}

      {/* MODAL: Add Branch */}
      <Modal
        open={addBranchOpen}
        onClose={() => !savingBranch && setAddBranchOpen(false)}
        title="เพิ่มสาขาใหม่"
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setAddBranchOpen(false)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="add-branch-form"
              disabled={savingBranch}
              className="saas-btn-primary"
            >
              {savingBranch ? 'กำลังบันทึก...' : 'เพิ่มสาขา'}
            </button>
          </>
        }
      >
        <form id="add-branch-form" onSubmit={handleCreateBranch} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="saas-label">รหัสสาขา *</label>
              <input
                type="text"
                required
                value={newBranch.code}
                onChange={(e) => setNewBranch({ ...newBranch, code: e.target.value })}
                placeholder="เช่น B"
                className="saas-input"
              />
            </div>
            <div>
              <label className="saas-label">ชื่อสาขา *</label>
              <input
                type="text"
                required
                value={newBranch.name}
                onChange={(e) => setNewBranch({ ...newBranch, name: e.target.value })}
                placeholder="เช่น สาขา 2"
                className="saas-input"
              />
            </div>
          </div>
          <div>
            <label className="saas-label">ที่อยู่</label>
            <input
              type="text"
              value={newBranch.address}
              onChange={(e) => setNewBranch({ ...newBranch, address: e.target.value })}
              className="saas-input"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="saas-label">เบอร์โทร</label>
              <input
                type="text"
                value={newBranch.phone}
                onChange={(e) => setNewBranch({ ...newBranch, phone: e.target.value })}
                className="saas-input"
              />
            </div>
            <div>
              <label className="saas-label">พร้อมเพย์</label>
              <input
                type="text"
                value={newBranch.promptpay}
                onChange={(e) => setNewBranch({ ...newBranch, promptpay: e.target.value })}
                className="saas-input tabular-nums"
              />
            </div>
          </div>
        </form>
      </Modal>

      {/* MODAL: Create Staff */}
      <Modal
        open={addStaffOpen}
        onClose={() => !savingStaff && setAddStaffOpen(false)}
        title="เพิ่มบัญชีพนักงานใหม่"
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setAddStaffOpen(false)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="add-staff-form"
              disabled={savingStaff}
              className="saas-btn-primary"
            >
              {savingStaff ? 'กำลังสร้าง...' : 'สร้างบัญชี'}
            </button>
          </>
        }
      >
        <form id="add-staff-form" onSubmit={handleCreateStaff} className="space-y-3">
          <div>
            <label className="saas-label">ชื่อ-นามสกุล *</label>
            <input
              type="text"
              required
              value={newStaff.full_name}
              onChange={(e) => setNewStaff({ ...newStaff, full_name: e.target.value })}
              className="saas-input"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="saas-label">ชื่อผู้ใช้ (a-z, 0-9) *</label>
              <input
                type="text"
                required
                value={newStaff.username}
                onChange={(e) => setNewStaff({ ...newStaff, username: e.target.value })}
                className="saas-input"
              />
            </div>
            <div>
              <label className="saas-label">รหัสผ่าน (6+ ตัว) *</label>
              <input
                type="password"
                required
                minLength={6}
                value={newStaff.password}
                onChange={(e) => setNewStaff({ ...newStaff, password: e.target.value })}
                className="saas-input"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="saas-label">ตำแหน่ง</label>
              <select
                value={newStaff.role}
                onChange={(e) =>
                  setNewStaff({ ...newStaff, role: e.target.value as UserRole })
                }
                className="saas-select"
              >
                <option value="staff">พนักงาน</option>
                <option value="head">หัวหน้าสาขา</option>
                <option value="owner">เจ้าของร้าน</option>
                <option value="acct">ฝ่ายบัญชี (ดูหน้าบัญชีและรายงาน แก้ไขไม่ได้)</option>
              </select>
            </div>
            {newStaff.role !== 'owner' && newStaff.role !== 'acct' && (
              <div>
                <label className="saas-label">สาขา *</label>
                <select
                  required
                  value={newStaff.branch_id}
                  onChange={(e) => setNewStaff({ ...newStaff, branch_id: e.target.value })}
                  className="saas-select"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </form>
      </Modal>

      {/* MODAL: Reset Staff Password */}
      <Modal
        open={Boolean(resetTarget)}
        onClose={() => !savingStaff && setResetTarget(null)}
        title="รีเซ็ตรหัสผ่านพนักงาน"
        subtitle={resetTarget ? `${resetTarget.full_name} (@${resetTarget.username})` : undefined}
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setResetTarget(null)}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="reset-pw-form"
              disabled={savingStaff}
              className="saas-btn-primary"
            >
              {savingStaff ? 'กำลังบันทึก...' : 'ตั้งรหัสผ่านใหม่'}
            </button>
          </>
        }
      >
        <form id="reset-pw-form" onSubmit={handleResetPassword} className="space-y-3">
          <div>
            <label className="saas-label">รหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร)</label>
            <input
              type="password"
              required
              minLength={6}
              autoFocus
              value={resetPw}
              onChange={(e) => setResetPw(e.target.value)}
              className="saas-input"
            />
          </div>
        </form>
      </Modal>
    </div>
  );
}
