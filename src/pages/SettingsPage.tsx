import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Building2,
  Database,
  Download,
  KeyRound,
  Lock,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Settings,
  Sliders,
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
import { api, friendlyErr } from '../lib/api.ts';
import { formatDateTimeThai } from '../lib/format.ts';
import { Modal } from '../components/Modal.tsx';

export type SettingsTab = 'branch' | 'staff' | 'rates' | 'system';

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
  }, [settings]);

  const loadStaff = useCallback(async () => {
    if (!isOwner) return;
    setStaffLoading(true);
    try {
      const res = await api
        .from<StaffMember>('staff')
        .select('user_id,username,full_name,role,branch_id,active,created_at')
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
    if (activeTab === 'system') void loadSystemData();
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
        p_branch: newStaff.role === 'owner' ? null : Number(newStaff.branch_id) || null,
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
    patch: Partial<{ role: UserRole; active: number; branch_id: number | null }>,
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

  // --- HANDLERS: RATES & SETTINGS ---
  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setSavingRates(true);
    try {
      const next: AppSettings = {
        ...draftSettings,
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
    { key: 'branch', label: 'สาขา & ร้านค้า', icon: Building2 },
    { key: 'staff', label: 'พนักงาน', icon: Users, ownerOnly: true },
    { key: 'rates', label: 'อัตราค่าบริการ & รายการ', icon: Sliders, ownerOnly: true },
    { key: 'system', label: 'LINE & สำรองข้อมูล & สุขภาพระบบ', icon: Database },
  ];

  const visibleTabs = TABS.filter((t) => !t.ownerOnly || isOwner);

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">ตั้งค่าระบบและร้านค้า</h1>
          <p className="text-sm text-slate-500">
            จัดการข้อมูลสาขา พนักงาน อัตราค่าบริการ LINE และการสำรองข้อมูล
          </p>
        </div>

        <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
          {visibleTabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onTabChange(t.key)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors sm:text-sm ${
                  active
                    ? 'bg-sky-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: BRANCHES */}
      {activeTab === 'branch' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="space-y-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">รายชื่อสาขา ({branches.length})</h2>
              {isOwner && (
                <button
                  type="button"
                  onClick={() => setAddBranchOpen(true)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-sky-600 px-2.5 text-xs font-semibold text-white hover:bg-sky-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  เพิ่มสาขา
                </button>
              )}
            </div>
            <div className="space-y-1.5">
              {branches.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setSelectedBranchId(b.id)}
                  className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left text-sm transition-colors ${
                    b.id === selectedBranchId
                      ? 'border-sky-300 bg-sky-50 text-sky-900'
                      : 'border-slate-200/80 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div>
                    <div className="font-semibold">{b.name}</div>
                    <div className="text-xs text-slate-500">รหัส {b.code}</div>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      b.active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {b.active ? 'เปิดใช้งาน' : 'ปิด'}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <form
            onSubmit={handleSaveBranch}
            className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs lg:col-span-2"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-bold text-slate-900">รายละเอียดสาขา & พร้อมเพย์</h2>
              {!isOwner && (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-500">
                  <Lock className="h-3 w-3" /> ดูอย่างเดียว
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">ชื่อสาขา</label>
                <input
                  type="text"
                  disabled={!isOwner}
                  value={branchForm.name}
                  onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">รหัสสาขา (ใช้ขึ้นต้นเลขบิล)</label>
                <input
                  type="text"
                  disabled={!isOwner}
                  value={branchForm.code}
                  onChange={(e) => setBranchForm({ ...branchForm, code: e.target.value })}
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm disabled:bg-slate-50"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">ที่อยู่ใบเสร็จ</label>
                <textarea
                  rows={2}
                  disabled={!isOwner}
                  value={branchForm.address}
                  onChange={(e) => setBranchForm({ ...branchForm, address: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">เบอร์โทรร้าน</label>
                <input
                  type="text"
                  disabled={!isOwner}
                  value={branchForm.phone}
                  onChange={(e) => setBranchForm({ ...branchForm, phone: e.target.value })}
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  เบอร์ / เลขพร้อมเพย์ (สำหรับ QR รับเงิน)
                </label>
                <input
                  type="text"
                  disabled={!isOwner}
                  value={branchForm.promptpay}
                  onChange={(e) => setBranchForm({ ...branchForm, promptpay: e.target.value })}
                  placeholder="เบอร์มือถือ 10 หลัก หรือ เลขผู้เสียภาษี 13 หลัก"
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">LINE ID สาขา</label>
                <input
                  type="text"
                  disabled={!isOwner}
                  value={branchForm.line_id}
                  onChange={(e) => setBranchForm({ ...branchForm, line_id: e.target.value })}
                  placeholder="@siamservice"
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm disabled:bg-slate-50"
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
                <button
                  type="submit"
                  disabled={savingBranch}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {savingBranch ? 'กำลังบันทึก...' : 'บันทึกข้อมูลสาขา'}
                </button>
              </div>
            )}
          </form>
        </div>
      )}

      {/* TAB 2: STAFF (OWNER ONLY) */}
      {activeTab === 'staff' && isOwner && (
        <div className="space-y-4">
          <div className="flex items-center justify-between rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="text-sm font-semibold text-slate-700">
              พนักงานทั้งหมด {staffList.length} บัญชี
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadStaff()}
                className="flex h-9 items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${staffLoading ? 'animate-spin' : ''}`} />
                รีเฟรช
              </button>
              <button
                type="button"
                onClick={() => setAddStaffOpen(true)}
                className="flex h-9 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-semibold text-white hover:bg-sky-700"
              >
                <UserPlus className="h-4 w-4" />
                เพิ่มพนักงาน
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-slate-200/80 bg-white shadow-xs">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold text-slate-500">
                <tr>
                  <th className="px-4 py-3">ชื่อ-นามสกุล / ชื่อผู้ใช้</th>
                  <th className="px-4 py-3">ตำแหน่ง</th>
                  <th className="px-4 py-3">สาขา</th>
                  <th className="px-4 py-3">สถานะ</th>
                  <th className="px-4 py-3 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staffList.map((s) => {
                  const isSelf = s.user_id === user.uid;
                  const active = Boolean(s.active);
                  return (
                    <tr key={s.user_id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">
                          {s.full_name}
                          {isSelf && (
                            <span className="ml-1.5 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-700">
                              คุณ
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500">@{s.username}</div>
                      </td>
                      <td className="px-4 py-3">
                        <select
                          disabled={isSelf}
                          value={s.role}
                          onChange={(e) => {
                            const role = e.target.value as UserRole;
                            void handleUpdateStaffField(s, {
                              role,
                              branch_id: role === 'owner' ? null : s.branch_id || branches[0]?.id || 1,
                            });
                          }}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold disabled:bg-slate-50"
                        >
                          <option value="owner">{ROLE_LABELS.owner}</option>
                          <option value="head">{ROLE_LABELS.head}</option>
                          <option value="staff">{ROLE_LABELS.staff}</option>
                        </select>
                      </td>
                      <td className="px-4 py-3">
                        {s.role === 'owner' ? (
                          <span className="text-xs text-slate-400">ทุกสาขา</span>
                        ) : (
                          <select
                            value={s.branch_id ?? ''}
                            onChange={(e) =>
                              void handleUpdateStaffField(s, {
                                branch_id: Number(e.target.value) || null,
                              })
                            }
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs"
                          >
                            {branches.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() =>
                            void handleUpdateStaffField(s, { active: active ? 0 : 1 })
                          }
                          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                            active
                              ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200'
                              : 'bg-rose-100 text-rose-700 hover:bg-rose-200'
                          }`}
                        >
                          {active ? 'ใช้งานอยู่' : 'ระงับแล้ว'}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget(s);
                            setResetPw('');
                          }}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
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
        <form onSubmit={handleSaveRates} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Service & Inspection Fees */}
            <div className="space-y-3.5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
              <h2 className="text-base font-bold text-slate-900">ค่าบริการและค่าตรวจสภาพ (บาท)</h2>
              <div className="grid grid-cols-2 gap-3">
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
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{label}</label>
                    <input
                      type="number"
                      value={draftSettings[key]}
                      onChange={(e) =>
                        setDraftSettings({ ...draftSettings, [key]: Number(e.target.value) || 0 })
                      }
                      className="h-9 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Thresholds & Queue Toggle */}
            <div className="space-y-3.5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
              <h2 className="text-base font-bold text-slate-900">เกณฑ์อายุรถและงานขนส่งล่าช้า</h2>
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    ['insp_age_car', 'อายุรถยนต์ต้องตรวจ (ปี)'],
                    ['insp_age_moto', 'อายุ จยย. ต้องตรวจ (ปี)'],
                    ['dlt_late_received', 'ขนส่งล่าช้า: รับเรื่อง (วัน)'],
                    ['dlt_late_submitted', 'ขนส่งล่าช้า: ยื่นแล้ว (วัน)'],
                    ['dlt_late_plate', 'ขนส่งล่าช้า: รอป้าย (วัน)'],
                    ['pick_days', 'วันนัดรับเล่มมาตรฐาน (วัน)'],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key}>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{label}</label>
                    <input
                      type="number"
                      value={draftSettings[key]}
                      onChange={(e) =>
                        setDraftSettings({ ...draftSettings, [key]: Number(e.target.value) || 0 })
                      }
                      className="h-9 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums"
                    />
                  </div>
                ))}
              </div>

              <div className="border-t border-slate-100 pt-3">
                <div className="mb-2 text-xs font-semibold text-slate-700">
                  เปิดใช้งานเมนูคิวตรวจสภาพรายสาขา
                </div>
                <div className="flex flex-wrap gap-3">
                  {branches.map((b) => {
                    const enabled = !(draftSettings.queue_off || []).includes(b.id);
                    return (
                      <label
                        key={b.id}
                        className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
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

            {/* Categories & Receipt */}
            <div className="space-y-3.5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs lg:col-span-2">
              <h2 className="text-base font-bold text-slate-900">รายการหมวดหมู่ & ใบเสร็จ</h2>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    หมวดรายจ่ายร้าน (คั่นด้วยจุลภาค ,)
                  </label>
                  <input
                    type="text"
                    value={expCatsText}
                    onChange={(e) => setExpCatsText(e.target.value)}
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    รายการเงินผ่านมือ (คั่นด้วยจุลภาค ,)
                  </label>
                  <input
                    type="text"
                    value={passthruText}
                    onChange={(e) => setPassthruText(e.target.value)}
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    รูปแบบใบเสร็จ A4
                  </label>
                  <select
                    value={draftSettings.rc.a4}
                    onChange={(e) =>
                      setDraftSettings({
                        ...draftSettings,
                        rc: { ...draftSettings.rc, a4: e.target.value as 'half' | 'full' },
                      })
                    }
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  >
                    <option value="half">ครึ่ง A4 แบ่งฉีก (ต้นฉบับ + สำเนา)</option>
                    <option value="full">เต็มหน้า A4</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    ข้อความท้ายใบเสร็จ
                  </label>
                  <input
                    type="text"
                    value={draftSettings.rc.foot || ''}
                    onChange={(e) =>
                      setDraftSettings({
                        ...draftSettings,
                        rc: { ...draftSettings.rc, foot: e.target.value },
                      })
                    }
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={savingRates}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {savingRates ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่าทั้งหมด'}
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* TAB 4: SYSTEM (LINE, BACKUP, HEALTH) */}
      {activeTab === 'system' && (
        <div className="space-y-4">
          {/* Health Card (/api/ping) */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                  <Activity className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">สุขภาพระบบและการเชื่อมต่อ</h2>
                  <p className="text-xs text-slate-500">ตรวจสอบความเร็วเซิร์ฟเวอร์และฐานข้อมูลแบบเรียลไทม์</p>
                </div>
              </div>
              <button
                type="button"
                disabled={pingLoading}
                onClick={() => void runPing()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${pingLoading ? 'animate-spin' : ''}`} />
                ทดสอบการเชื่อมต่อ
              </button>
            </div>

            {pingResult && (
              <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">สถานะ</div>
                  <div className="mt-0.5 font-bold text-emerald-700">เชื่อมต่อปกติ ({pingResult.via})</div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">Edge / Region</div>
                  <div className="mt-0.5 font-bold text-slate-900">
                    {pingResult.edge || '–'} / {pingResult.db_region || 'D1'}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">DB Latency เฉลี่ย</div>
                  <div className="mt-0.5 font-bold text-sky-700 tabular-nums">
                    {pingResult.avg} ms
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">ค่า Ping ล่าสุด</div>
                  <div className="mt-0.5 font-semibold text-slate-700 tabular-nums">
                    {(pingResult.db_ms || []).map((n) => `${n}ms`).join(' / ') || '–'}
                  </div>
                </div>
              </div>
            )}
          </div>

          {isOwner ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* LINE Settings & Schedule */}
              <form
                onSubmit={handleSaveLine}
                className="space-y-3.5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs"
              >
                <div className="flex items-center gap-2">
                  <MessageSquare className="h-5 w-5 text-emerald-600" />
                  <h2 className="text-base font-bold text-slate-900">ตั้งค่า LINE & เวลาส่งอัตโนมัติ</h2>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    LINE OA ID (แสดงบนใบเสร็จ)
                  </label>
                  <input
                    type="text"
                    value={lineOa}
                    onChange={(e) => setLineOa(e.target.value)}
                    placeholder="@siamservice"
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Channel Access Token {lineStatus?.token ? `(ตั้งค่าแล้ว: ${lineStatus.token})` : ''}
                  </label>
                  <input
                    type="password"
                    value={lineToken}
                    onChange={(e) => setLineToken(e.target.value)}
                    placeholder="เว้นว่างหากไม่ต้องการเปลี่ยน"
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    LINE User ID เจ้าของร้าน (หลายคนคั่นด้วย ,)
                  </label>
                  <input
                    type="text"
                    value={lineTo}
                    onChange={(e) => setLineTo(e.target.value)}
                    placeholder="Uxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Channel Secret {lineStatus?.secret ? `(ตั้งค่าแล้ว: ${lineStatus.secret})` : ''}
                  </label>
                  <input
                    type="password"
                    value={lineSecret}
                    onChange={(e) => setLineSecret(e.target.value)}
                    placeholder="เว้นว่างหากไม่ต้องการเปลี่ยน"
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">
                      เวลาส่งสรุปยอดประจำวัน
                    </label>
                    <input
                      type="time"
                      value={lineSchedule.daily}
                      onChange={(e) =>
                        setLineSchedule({ ...lineSchedule, daily: e.target.value })
                      }
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">
                      เวลาส่งเตือนลูกค้าหมดอายุ
                    </label>
                    <input
                      type="time"
                      value={lineSchedule.remind}
                      onChange={(e) =>
                        setLineSchedule({ ...lineSchedule, remind: e.target.value })
                      }
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="submit"
                    disabled={savingLine}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <Save className="h-4 w-4" />
                    {savingLine ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่า LINE'}
                  </button>
                </div>
              </form>

              {/* Backups */}
              <div className="space-y-3.5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Database className="h-5 w-5 text-sky-600" />
                    <h2 className="text-base font-bold text-slate-900">สำรองข้อมูล (เก็บ 7 ชุดล่าสุด)</h2>
                  </div>
                  <button
                    type="button"
                    disabled={runningBackup}
                    onClick={() => void handleBackupNow()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    <Database className="h-3.5 w-3.5" />
                    {runningBackup ? 'กำลังสำรอง...' : 'สำรองข้อมูลทันที'}
                  </button>
                </div>

                {backupLoading && backups.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">กำลังโหลดรายการสำรอง...</div>
                ) : backups.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">
                    ยังไม่มีชุดสำรองข้อมูล กด "สำรองข้อมูลทันที" เพื่อสร้างชุดแรก
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {backups.map((snap) => (
                      <div
                        key={snap.id}
                        className="flex items-center justify-between gap-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900">
                              {formatDateTimeThai(snap.created_at)}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                snap.kind === 'manual'
                                  ? 'bg-sky-100 text-sky-700'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {snap.kind === 'manual' ? 'กดเอง' : 'อัตโนมัติ'}
                            </span>
                          </div>
                          <div className="text-xs text-slate-500">
                            ขนาด {formatBytes(snap.size_bytes)} · บิล {snap.counts?.bills ?? 0} · รถ{' '}
                            {snap.counts?.vehicles ?? 0} · ลูกค้า {snap.counts?.customers ?? 0}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={downloadingId === snap.id}
                          onClick={() => void handleDownloadBackup(snap)}
                          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          <Download className="h-3.5 w-3.5" />
                          {downloadingId === snap.id ? 'กำลังโหลด...' : 'ดาวน์โหลด'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200/80 bg-white p-6 text-center text-sm text-slate-500">
              การตั้งค่า LINE และการสำรองข้อมูลสงวนสิทธิ์เฉพาะเจ้าของร้าน
            </div>
          )}
        </div>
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
              className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="add-branch-form"
              disabled={savingBranch}
              className="rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700"
            >
              {savingBranch ? 'กำลังบันทึก...' : 'เพิ่มสาขา'}
            </button>
          </>
        }
      >
        <form id="add-branch-form" onSubmit={handleCreateBranch} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">รหัสสาขา *</label>
              <input
                type="text"
                required
                value={newBranch.code}
                onChange={(e) => setNewBranch({ ...newBranch, code: e.target.value })}
                placeholder="เช่น B"
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">ชื่อสาขา *</label>
              <input
                type="text"
                required
                value={newBranch.name}
                onChange={(e) => setNewBranch({ ...newBranch, name: e.target.value })}
                placeholder="เช่น สาขา 2"
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">ที่อยู่</label>
            <input
              type="text"
              value={newBranch.address}
              onChange={(e) => setNewBranch({ ...newBranch, address: e.target.value })}
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">เบอร์โทร</label>
              <input
                type="text"
                value={newBranch.phone}
                onChange={(e) => setNewBranch({ ...newBranch, phone: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">พร้อมเพย์</label>
              <input
                type="text"
                value={newBranch.promptpay}
                onChange={(e) => setNewBranch({ ...newBranch, promptpay: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
              className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="add-staff-form"
              disabled={savingStaff}
              className="rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700"
            >
              {savingStaff ? 'กำลังสร้าง...' : 'สร้างบัญชี'}
            </button>
          </>
        }
      >
        <form id="add-staff-form" onSubmit={handleCreateStaff} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">ชื่อ-นามสกุล *</label>
            <input
              type="text"
              required
              value={newStaff.full_name}
              onChange={(e) => setNewStaff({ ...newStaff, full_name: e.target.value })}
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">ชื่อผู้ใช้ (a-z, 0-9) *</label>
              <input
                type="text"
                required
                value={newStaff.username}
                onChange={(e) => setNewStaff({ ...newStaff, username: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">รหัสผ่าน (6+ ตัว) *</label>
              <input
                type="password"
                required
                minLength={6}
                value={newStaff.password}
                onChange={(e) => setNewStaff({ ...newStaff, password: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">ตำแหน่ง</label>
              <select
                value={newStaff.role}
                onChange={(e) =>
                  setNewStaff({ ...newStaff, role: e.target.value as UserRole })
                }
                className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
              >
                <option value="staff">พนักงาน</option>
                <option value="head">หัวหน้าสาขา</option>
                <option value="owner">เจ้าของร้าน</option>
              </select>
            </div>
            {newStaff.role !== 'owner' && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">สาขา *</label>
                <select
                  required
                  value={newStaff.branch_id}
                  onChange={(e) => setNewStaff({ ...newStaff, branch_id: e.target.value })}
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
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
              className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              form="reset-pw-form"
              disabled={savingStaff}
              className="rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700"
            >
              {savingStaff ? 'กำลังบันทึก...' : 'ตั้งรหัสผ่านใหม่'}
            </button>
          </>
        }
      >
        <form id="reset-pw-form" onSubmit={handleResetPassword} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              รหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร)
            </label>
            <input
              type="password"
              required
              minLength={6}
              autoFocus
              value={resetPw}
              onChange={(e) => setResetPw(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
            />
          </div>
        </form>
      </Modal>
    </div>
  );
}
