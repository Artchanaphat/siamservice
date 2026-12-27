import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  FileSpreadsheet,
  FileText,
  PhoneCall,
  Plus,
  PlusCircle,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  Bill,
  Branch,
  Customer,
  Quote,
  QuotePlan,
  RenewalKind,
  RenewalLog,
  RenewalStatus,
  Vehicle,
} from '../lib/types.ts';
import { api, clearQueryCache, friendlyErr } from '../lib/api.ts';
import { vehicleList } from '../lib/queries.ts';
import {
  billSplit,
  carTypeLabel,
  daysUntil,
  formatDateThai,
  money,
  receiptNumber,
} from '../lib/format.ts';
import { RefreshNote } from '../components/RefreshNote.tsx';
import { Modal } from '../components/Modal.tsx';

export interface CustomersPageProps {
  user: AuthUser;
  branch: Branch | null;
  searchQuery: string;
  onNewBillForVehicle: (vehicle: Vehicle, customer?: Customer) => void;
  refreshKey: number;
}

type VehicleTab = 'all' | 'tax' | 'prb' | 'ins' | 'k';

const RENEWAL_KINDS: Array<{ key: RenewalKind; label: string; field: 'tax_exp' | 'prb_exp' | 'ins_exp' }> = [
  { key: 'tax', label: 'ภาษี', field: 'tax_exp' },
  { key: 'prb', label: 'พ.ร.บ.', field: 'prb_exp' },
  { key: 'ins', label: 'ประกัน', field: 'ins_exp' },
];

const RENEWAL_STATUSES: Array<{ key: RenewalStatus; label: string; badgeClass: string; activeBtnClass: string }> = [
  {
    key: 'todo',
    label: 'ยังไม่โทร',
    badgeClass: 'saas-badge-slate',
    activeBtnClass: 'border-slate-500 bg-slate-100 text-slate-900',
  },
  {
    key: 'called',
    label: 'โทรแล้ว',
    badgeClass: 'saas-badge-sky',
    activeBtnClass: 'border-sky-500 bg-sky-50 text-sky-900',
  },
  {
    key: 'quoted',
    label: 'ส่งราคาแล้ว',
    badgeClass: 'saas-badge-amber',
    activeBtnClass: 'border-amber-500 bg-amber-50 text-amber-900',
  },
  {
    key: 'promised',
    label: 'นัดโอน',
    badgeClass: 'saas-badge-violet',
    activeBtnClass: 'border-indigo-500 bg-indigo-50 text-indigo-900',
  },
  {
    key: 'renewed',
    label: 'ต่อแล้ว',
    badgeClass: 'saas-badge-emerald',
    activeBtnClass: 'border-emerald-500 bg-emerald-50 text-emerald-900',
  },
  {
    key: 'lost',
    label: 'ไม่ต่อ',
    badgeClass: 'saas-badge-rose',
    activeBtnClass: 'border-rose-500 bg-rose-50 text-rose-900',
  },
];

const RENEWAL_STATUS_MAP: Record<RenewalStatus, (typeof RENEWAL_STATUSES)[number]> =
  Object.fromEntries(RENEWAL_STATUSES.map((s) => [s.key, s])) as Record<
    RenewalStatus,
    (typeof RENEWAL_STATUSES)[number]
  >;

interface QuotePlanDraft {
  title: string;
  company: string;
  premium: string;
  detail: string;
}

function emptyPlanDraft(): QuotePlanDraft {
  return { title: '', company: '', premium: '', detail: '' };
}

function renewalKey(vehicleId: number, kind: RenewalKind, expDate: string): string {
  return `${vehicleId}:${kind}:${expDate}`;
}

function pickRenewalTarget(
  v: Vehicle,
  activeTab: VehicleTab,
  trimmedSearch: string,
): { kind: RenewalKind; label: string; expDate: string } | null {
  if (!trimmedSearch && (activeTab === 'tax' || activeTab === 'prb' || activeTab === 'ins')) {
    const item = RENEWAL_KINDS.find((k) => k.key === activeTab)!;
    const expDate = v[item.field];
    return expDate ? { kind: item.key, label: item.label, expDate } : null;
  }
  let best: { kind: RenewalKind; label: string; expDate: string; days: number } | null = null;
  for (const item of RENEWAL_KINDS) {
    const expDate = v[item.field];
    if (!expDate) continue;
    const d = daysUntil(expDate) ?? 99999;
    if (!best || d < best.days) {
      best = { kind: item.key, label: item.label, expDate, days: d };
    }
  }
  return best ? { kind: best.kind, label: best.label, expDate: best.expDate } : null;
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

function formatQuoteLineMessage(
  v: Vehicle,
  plans: QuotePlan[],
  note: string,
  branch: Branch | null,
): string {
  const c = v.customers;
  const custName = c
    ? `${c.prefix || 'คุณ'}${c.first_name || ''} ${c.last_name || ''}`.trim()
    : 'คุณลูกค้า';
  const plateLine = [v.plate, v.province].filter(Boolean).join(' ');
  const carDesc = [carTypeLabel(v.car_type), [v.brand, v.model].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(' ');
  const lines: string[] = [
    `เรียน ${custName}`,
    `ขออนุญาตส่งใบเสนอราคาสำหรับรถทะเบียน ${plateLine}${carDesc ? ` (${carDesc})` : ''} ดังนี้ครับ/ค่ะ`,
    '',
  ];
  plans.forEach((p, idx) => {
    const heading = [p.title, p.company ? `(${p.company})` : ''].filter(Boolean).join(' ');
    lines.push(`แผนที่ ${idx + 1}: ${heading || 'แผนประกันภัย'}`);
    if (p.premium > 0) {
      lines.push(`- เบี้ยรวม: ${money(p.premium)} บาท`);
    }
    if (p.detail) {
      lines.push(`- รายละเอียด: ${p.detail}`);
    }
    lines.push('');
  });
  if (note.trim()) {
    lines.push(`หมายเหตุ: ${note.trim()}`);
    lines.push('');
  }
  lines.push('หากสนใจแผนใดหรือต้องการสอบถามข้อมูลเพิ่มเติม สามารถแจ้งได้เลยครับ/ค่ะ');
  const shopLine = [branch?.name, branch?.phone ? `โทร. ${branch.phone}` : '']
    .filter(Boolean)
    .join(' ');
  if (shopLine) lines.push(shopLine);
  return lines.join('\n');
}

function expiryFieldForTab(tab: VehicleTab): 'tax_exp' | 'prb_exp' | 'ins_exp' | 'k_exp' | null {
  if (tab === 'tax') return 'tax_exp';
  if (tab === 'prb') return 'prb_exp';
  if (tab === 'ins') return 'ins_exp';
  if (tab === 'k') return 'k_exp';
  return null;
}

function CountdownBadge({
  label,
  dateStr,
  compact = false,
}: {
  label: string;
  dateStr: string | null | undefined;
  compact?: boolean;
}) {
  const days = daysUntil(dateStr);
  if (days === null) {
    if (compact) return null;
    return <span className="saas-badge saas-badge-slate">{label}: ไม่ระบุ</span>;
  }

  let badgeClass = 'saas-badge-emerald';
  let text = `เหลือ ${days} วัน`;
  if (days < 0) {
    badgeClass = 'saas-badge-rose';
    text = `หมดอายุ ${Math.abs(days)} วัน`;
  } else if (days === 0) {
    badgeClass = 'saas-badge-rose';
    text = 'หมดอายุวันนี้';
  } else if (days <= 30) {
    badgeClass = 'saas-badge-amber';
    text = `เหลือ ${days} วัน`;
  } else if (days <= 60) {
    badgeClass = 'saas-badge-sky';
    text = `เหลือ ${days} วัน`;
  }

  return (
    <span title={`${label}: ${formatDateThai(dateStr)}`} className={`saas-badge ${badgeClass}`}>
      <span>{label}</span>
      <span>·</span>
      <span>{text}</span>
    </span>
  );
}

export function CustomersPage({
  user,
  branch,
  searchQuery,
  onNewBillForVehicle,
  refreshKey,
}: CustomersPageProps) {
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [renewalLogs, setRenewalLogs] = useState<RenewalLog[]>([]);
  const [quotes, setQuotes] = useState<Quote[]>([]);

  // Inline toast notification (self-contained)
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' | 'info' } | null>(
    null,
  );
  const toastTimer = useRef<number | null>(null);
  const showToast = useCallback((msg: string, tone: 'success' | 'error' | 'info' = 'success') => {
    setToast({ msg, tone });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, []);

  const [activeTab, setActiveTab] = useState<VehicleTab>('all');
  // วาดทีละ 50 แถว ไม่ให้เครื่องช้าค้างตอนเปิดหน้า
  const [vehLimit, setVehLimit] = useState(50);
  const [localSearch, setLocalSearch] = useState(searchQuery);

  // Vehicle bill history modal
  const [historyVehicle, setHistoryVehicle] = useState<Vehicle | null>(null);
  const [historyBills, setHistoryBills] = useState<Bill[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Renewal CRM modal
  const [renewalTarget, setRenewalTarget] = useState<{
    vehicle: Vehicle;
    kind: RenewalKind;
    expDate: string;
  } | null>(null);
  const [renewalStatusDraft, setRenewalStatusDraft] = useState<RenewalStatus>('todo');
  const [renewalNoteDraft, setRenewalNoteDraft] = useState('');
  const [renewalNextFollow, setRenewalNextFollow] = useState('');
  const [savingRenewal, setSavingRenewal] = useState(false);

  // Quotation modal
  const [quoteVehicle, setQuoteVehicle] = useState<Vehicle | null>(null);
  const [quotePlans, setQuotePlans] = useState<QuotePlanDraft[]>([emptyPlanDraft()]);
  const [quoteNote, setQuoteNote] = useState('');
  const [savingQuote, setSavingQuote] = useState(false);

  useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  const loadVehicles = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await vehicleList();

      if (res.error) {
        setErrorMsg(friendlyErr(res.error));
        return;
      }
      setVehicles(res.data || []);
    } catch (err) {
      setErrorMsg(friendlyErr(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCrmData = useCallback(async () => {
    if (!branch?.id) {
      setRenewalLogs([]);
      setQuotes([]);
      return;
    }
    try {
      const [rlRes, qRes] = await Promise.all([
        api
          .from<RenewalLog>('renewal_logs')
          .select('*')
          .eq('branch_id', branch.id)
          .order('updated_at', { ascending: false })
          .limit(500),
        api
          .from<Quote>('quotes')
          .select('*')
          .eq('branch_id', branch.id)
          .order('created_at', { ascending: false })
          .limit(50),
      ]);
      if (!rlRes.error && rlRes.data) setRenewalLogs(rlRes.data);
      if (!qRes.error && qRes.data) setQuotes(qRes.data);
    } catch {
      // Non-critical CRM overlay; keep vehicle table usable
    }
  }, [branch?.id]);

  useEffect(() => {
    void loadVehicles();
    void loadCrmData();
  }, [loadVehicles, loadCrmData, refreshKey]);

  const renewalMap = useMemo(() => {
    const map = new Map<string, RenewalLog>();
    for (const row of renewalLogs) {
      map.set(renewalKey(row.vehicle_id, row.kind, row.exp_date), row);
    }
    return map;
  }, [renewalLogs]);

  const openRenewalModal = (v: Vehicle, kind: RenewalKind, expDate: string) => {
    const existing = renewalMap.get(renewalKey(v.id, kind, expDate));
    setRenewalTarget({ vehicle: v, kind, expDate });
    setRenewalStatusDraft(existing?.status ?? 'todo');
    setRenewalNoteDraft(existing?.note ?? '');
    setRenewalNextFollow(existing?.next_follow ?? '');
  };

  const handleSaveRenewal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewalTarget || !branch?.id) return;
    setSavingRenewal(true);
    try {
      const payload = {
        branch_id: branch.id,
        vehicle_id: renewalTarget.vehicle.id,
        kind: renewalTarget.kind,
        exp_date: renewalTarget.expDate,
        status: renewalStatusDraft,
        note: renewalNoteDraft.trim(),
        next_follow: renewalNextFollow || null,
        by_name: user.name,
      };
      const res = await api
        .from<RenewalLog>('renewal_logs')
        .upsert(payload, { onConflict: 'vehicle_id,kind,exp_date' })
        .select('*');
      if (res.error) throw new Error(res.error.message);
      const saved = res.data?.[0];
      if (saved) {
        setRenewalLogs((prev) => {
          const next = prev.filter(
            (r) =>
              !(
                r.vehicle_id === saved.vehicle_id &&
                r.kind === saved.kind &&
                r.exp_date === saved.exp_date
              ),
          );
          return [saved, ...next];
        });
      } else {
        void loadCrmData();
      }
      setRenewalTarget(null);
      showToast('บันทึกสถานะติดตามต่ออายุเรียบร้อย', 'success');
    } catch (err) {
      showToast(friendlyErr(err, 'บันทึกสถานะติดตามต่ออายุไม่สำเร็จ'), 'error');
    } finally {
      setSavingRenewal(false);
    }
  };

  const openQuoteModal = (v: Vehicle) => {
    setQuoteVehicle(v);
    setQuotePlans([emptyPlanDraft()]);
    setQuoteNote('');
  };

  const parsedQuotePlans = (): QuotePlan[] =>
    quotePlans
      .map((p) => ({
        title: p.title.trim(),
        company: p.company.trim(),
        premium: Math.max(0, Number(p.premium) || 0),
        detail: p.detail.trim(),
      }))
      .filter((p) => p.title || p.company || p.premium > 0 || p.detail);

  const handleSaveQuote = async () => {
    if (!quoteVehicle || !branch?.id) return;
    const plans = parsedQuotePlans();
    if (plans.length === 0) {
      showToast('กรุณากรอกข้อมูลแผนประกันอย่างน้อย 1 แผน', 'error');
      return;
    }
    setSavingQuote(true);
    try {
      const c = quoteVehicle.customers;
      const custName = c
        ? `${c.prefix || 'คุณ'}${c.first_name || ''} ${c.last_name || ''}`.trim()
        : '';
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const quoteNo = `Q${branch.code || 'B'}-${String(now.getFullYear()).slice(-2)}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
      const res = await api
        .from<Quote>('quotes')
        .insert({
          branch_id: branch.id,
          quote_no: quoteNo,
          customer_id: quoteVehicle.customer_id,
          vehicle_id: quoteVehicle.id,
          snapshot: {
            plate: quoteVehicle.plate,
            prov: quoteVehicle.province,
            name: custName,
            tel: c?.tel || '',
            ctype: quoteVehicle.car_type,
            model: [quoteVehicle.brand, quoteVehicle.model].filter(Boolean).join(' '),
          },
          plans,
          note: quoteNote.trim(),
          status: 'sent',
          by_name: user.name,
        })
        .select('*');
      if (res.error) throw new Error(res.error.message);
      const savedQuote = res.data?.[0];
      if (savedQuote) {
        setQuotes((prev) => [savedQuote, ...prev].slice(0, 50));
      }

      // Auto-mark renewal_logs status as 'quoted' when vehicle has an applicable expiry date
      const target =
        (quoteVehicle.ins_exp
          ? { kind: 'ins' as RenewalKind, expDate: quoteVehicle.ins_exp }
          : pickRenewalTarget(quoteVehicle, activeTab, trimmedSearch)) || null;
      if (target) {
        const existing = renewalMap.get(renewalKey(quoteVehicle.id, target.kind, target.expDate));
        const rlRes = await api
          .from<RenewalLog>('renewal_logs')
          .upsert(
            {
              branch_id: branch.id,
              vehicle_id: quoteVehicle.id,
              kind: target.kind,
              exp_date: target.expDate,
              status: 'quoted',
              note: existing?.note || quoteNote.trim(),
              next_follow: existing?.next_follow || null,
              by_name: user.name,
            },
            { onConflict: 'vehicle_id,kind,exp_date' },
          )
          .select('*');
        if (!rlRes.error && rlRes.data?.[0]) {
          const savedRl = rlRes.data[0];
          setRenewalLogs((prev) => {
            const next = prev.filter(
              (r) =>
                !(
                  r.vehicle_id === savedRl.vehicle_id &&
                  r.kind === savedRl.kind &&
                  r.exp_date === savedRl.exp_date
                ),
            );
            return [savedRl, ...next];
          });
        }
      }

      showToast('บันทึกใบเสนอราคาเรียบร้อย', 'success');
    } catch (err) {
      showToast(friendlyErr(err, 'บันทึกใบเสนอราคาไม่สำเร็จ'), 'error');
    } finally {
      setSavingQuote(false);
    }
  };

  const handleCopyQuoteLine = async (
    v: Vehicle,
    plans: QuotePlan[],
    note: string,
  ) => {
    if (plans.length === 0) {
      showToast('กรุณากรอกข้อมูลแผนประกันอย่างน้อย 1 แผนก่อนคัดลอก', 'error');
      return;
    }
    try {
      const msg = formatQuoteLineMessage(v, plans, note, branch);
      await copyTextToClipboard(msg);
      showToast('คัดลอกข้อความใบเสนอราคาสำหรับส่ง LINE เรียบร้อย', 'success');
    } catch (err) {
      showToast(friendlyErr(err, 'คัดลอกข้อความไม่สำเร็จ'), 'error');
    }
  };

  const vehicleQuotes = useMemo(() => {
    if (!quoteVehicle) return [];
    return quotes.filter((q) => q.vehicle_id === quoteVehicle.id);
  }, [quotes, quoteVehicle]);

  const openHistory = async (v: Vehicle) => {
    setHistoryVehicle(v);
    setHistoryBills([]);
    setLoadingHistory(true);
    try {
      const q = api
        .from<Bill>('bills')
        .select('*,payments(*)')
        .eq('vehicle_id', v.id)
        .order('bill_at', { ascending: false })
        .limit(50);

      if (branch?.id) {
        q.eq('branch_id', branch.id);
      }

      const res = await q;
      if (!res.error) {
        setHistoryBills(res.data || []);
      }
    } catch {
      setHistoryBills([]);
    } finally {
      setLoadingHistory(false);
    }
  };

  const tabCounts = useMemo(() => {
    let tax = 0;
    let prb = 0;
    let ins = 0;
    let k = 0;
    for (const v of vehicles) {
      if (v.tax_exp) tax++;
      if (v.prb_exp) prb++;
      if (v.ins_exp) ins++;
      if (v.k_exp) k++;
    }
    return { all: vehicles.length, tax, prb, ins, k };
  }, [vehicles]);

  const trimmedSearch = localSearch.trim().toLowerCase();
  useEffect(() => setVehLimit(50), [activeTab, trimmedSearch]);

  // When searching, ALWAYS search ALL vehicles regardless of activeTab!
  const displayedVehicles = useMemo(() => {
    if (trimmedSearch) {
      return vehicles.filter((v) => {
        const c = v.customers;
        const hay = [
          v.plate,
          v.province,
          v.brand,
          v.model,
          carTypeLabel(v.car_type),
          c?.first_name,
          c?.last_name,
          c?.tel,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(trimmedSearch);
      });
    }

    const field = expiryFieldForTab(activeTab);
    if (!field) {
      return vehicles;
    }

    return vehicles
      .filter((v) => Boolean(v[field]))
      .slice()
      .sort((a, b) => {
        const da = daysUntil(a[field]) ?? 99999;
        const db = daysUntil(b[field]) ?? 99999;
        return da - db;
      });
  }, [vehicles, activeTab, trimmedSearch]);

  return (
    <div className="space-y-5">
      {/* Toast Banner */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 right-4 z-50 flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${
            toast.tone === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : toast.tone === 'info'
                ? 'border-sky-200 bg-sky-50 text-sky-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900'
          }`}
        >
          {toast.tone === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          )}
          <span>{toast.msg}</span>
        </div>
      )}

      {/* Page Header */}
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">ทะเบียนรถและลูกค้า</h1>
          <p className="saas-page-subtitle">
            ค้นหารถ ดูวันหมดอายุ ติดตามต่ออายุ และออกใบเสนอราคา
          </p>
        </div>
        <RefreshNote
          busy={loading}
          onRefresh={() => {
            clearQueryCache();
            void loadVehicles();
            void loadCrmData();
          }}
        />
      </div>

      {/* Tabs & Search */}
      <div className="saas-card space-y-3 p-4">
        <div className="saas-tabs flex-wrap">
          {(
            [
              ['all', `รถทั้งหมด (${tabCounts.all})`],
              ['tax', `ภาษี (${tabCounts.tax})`],
              ['prb', `พ.ร.บ. (${tabCounts.prb})`],
              ['ins', `ประกัน (${tabCounts.ins})`],
              ['k', `ตรอ. (${tabCounts.k})`],
            ] as Array<[VehicleTab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`saas-tab ${
                activeTab === key && !trimmedSearch ? 'saas-tab-active text-sky-700' : ''
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            placeholder="ค้นหาทะเบียนรถ, ชื่อลูกค้า, เบอร์โทร, ยี่ห้อ/รุ่น (ค้นหาจากรถทั้งหมดทุกแท็บ)..."
            className="saas-input pl-10 pr-10"
          />
          {localSearch && (
            <button
              type="button"
              onClick={() => setLocalSearch('')}
              aria-label="ล้างคำค้นหา"
              className="absolute right-2.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {trimmedSearch && (
          <div className="text-xs text-sky-700">
            กำลังค้นหาจาก <b>รถทั้งหมดในระบบ</b> พบ{' '}
            <span className="tabular-nums font-semibold">{displayedVehicles.length}</span> คัน
          </div>
        )}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Vehicle Table */}
      <div className="saas-table-wrap">
        {loading && vehicles.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">กำลังโหลดข้อมูลรถและลูกค้า...</div>
        ) : displayedVehicles.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            {trimmedSearch
              ? 'ไม่พบรถหรือลูกค้าที่ตรงกับคำค้นหา'
              : 'ยังไม่มีรายการรถในหมวดนี้'}
          </div>
        ) : (
          <table className="saas-table saas-table-compact saas-table-compact-wide md:min-w-[760px]">
            <thead>
              <tr>
                <th>ทะเบียนรถ / ประเภท</th>
                <th className="min-w-[200px]">ลูกค้า / เบอร์โทร</th>
                <th>วันหมดอายุ</th>
                <th className="w-px whitespace-nowrap text-right">จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {displayedVehicles.slice(0, vehLimit).map((v) => {
                const c = v.customers ?? undefined;
                const custName = c
                  ? `${c.prefix || 'คุณ'}${c.first_name || ''} ${c.last_name || ''}`.trim()
                  : 'ไม่ระบุชื่อลูกค้า';
                const hasAnyExpiry = Boolean(v.tax_exp || v.prb_exp || v.ins_exp || v.k_exp);
                const rTarget = pickRenewalTarget(v, activeTab, trimmedSearch);
                const rLog = rTarget
                  ? renewalMap.get(renewalKey(v.id, rTarget.kind, rTarget.expDate))
                  : undefined;
                const rStatusInfo = RENEWAL_STATUS_MAP[rLog?.status ?? 'todo'];

                return (
                  <tr key={v.id}>
                    <td data-cell="main" className="align-top">
                      <div className="font-semibold text-slate-900 md:whitespace-nowrap">
                        {v.plate} {v.province || ''}
                      </div>
                      <div className="text-xs text-slate-600 xl:whitespace-nowrap">
                        {[carTypeLabel(v.car_type), [v.brand, v.model].filter(Boolean).join(' ')]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </td>

                    <td data-cell="ref" className="align-top md:min-w-[200px]">
                      <div className="font-medium text-slate-800">{custName}</div>
                      {c?.tel && (
                        <div className="text-xs text-slate-600 tabular-nums">{c.tel}</div>
                      )}
                    </td>

                    <td data-cell="status" className={`align-top ${hasAnyExpiry ? '' : 'max-md:hidden'}`}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!trimmedSearch && activeTab !== 'all' ? (
                          <>
                            {activeTab === 'tax' && (
                              <CountdownBadge label="ภาษี" dateStr={v.tax_exp} />
                            )}
                            {activeTab === 'prb' && (
                              <CountdownBadge label="พ.ร.บ." dateStr={v.prb_exp} />
                            )}
                            {activeTab === 'ins' && (
                              <CountdownBadge label="ประกัน" dateStr={v.ins_exp} />
                            )}
                            {activeTab === 'k' && (
                              <CountdownBadge label="ตรอ." dateStr={v.k_exp} />
                            )}
                            <span className="whitespace-nowrap text-[13px] text-slate-400">
                              ({formatDateThai(v[expiryFieldForTab(activeTab) ?? 'tax_exp'])})
                            </span>
                          </>
                        ) : hasAnyExpiry ? (
                          <>
                            <CountdownBadge label="ภาษี" dateStr={v.tax_exp} compact />
                            <CountdownBadge label="พ.ร.บ." dateStr={v.prb_exp} compact />
                            <CountdownBadge label="ประกัน" dateStr={v.ins_exp} compact />
                            <CountdownBadge label="ตรอ." dateStr={v.k_exp} compact />
                          </>
                        ) : (
                          <span className="whitespace-nowrap text-xs text-slate-500">
                            ยังไม่มีวันหมดอายุ
                          </span>
                        )}

                        {rTarget && branch?.id && (
                          <button
                            type="button"
                            onClick={() => openRenewalModal(v, rTarget.kind, rTarget.expDate)}
                            title={
                              rLog?.note
                                ? `สถานะติดตามต่ออายุ (${rTarget.label}): ${rLog.note}`
                                : `อัปเดตสถานะติดตามต่ออายุ (${rTarget.label})`
                            }
                            className={`saas-badge ${rStatusInfo.badgeClass} min-h-[44px] cursor-pointer px-2.5 transition-opacity hover:opacity-85`}
                          >
                            <PhoneCall className="h-3.5 w-3.5 shrink-0" />
                            <span>{rStatusInfo.label}</span>
                          </button>
                        )}
                      </div>
                    </td>

                    <td data-cell="act" className="text-right align-top md:w-px md:whitespace-nowrap">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openQuoteModal(v)}
                          className="saas-btn-secondary min-h-[44px] whitespace-nowrap px-3 text-xs"
                        >
                          ใบเสนอราคา
                        </button>
                        <button
                          type="button"
                          onClick={() => void openHistory(v)}
                          className="saas-btn-secondary min-h-[44px] whitespace-nowrap px-3 text-xs"
                        >
                          ประวัติ
                        </button>
                        <button
                          type="button"
                          onClick={() => onNewBillForVehicle(v, c)}
                          className="saas-btn-secondary min-h-[44px] whitespace-nowrap px-3 text-xs font-semibold text-sky-700 hover:text-sky-800"
                        >
                          เปิดบิล
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {displayedVehicles.length > vehLimit && (
          <div className="flex justify-center border-t border-slate-100 p-3">
            <button type="button" onClick={() => setVehLimit((n) => n + 50)} className="saas-btn-secondary px-6">
              แสดงเพิ่มเติม ({displayedVehicles.length - vehLimit} รายการที่เหลือ)
            </button>
          </div>
        )}
      </div>

      {/* Vehicle Bill History Modal */}
      <Modal
        open={Boolean(historyVehicle)}
        onClose={() => setHistoryVehicle(null)}
        size="lg"
        title={
          historyVehicle ? (
            <span className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-sky-600" />
              ประวัติบิล · {historyVehicle.plate} {historyVehicle.province || ''}
            </span>
          ) : undefined
        }
        subtitle={
          historyVehicle
            ? [
                carTypeLabel(historyVehicle.car_type),
                historyVehicle.customers
                  ? `${historyVehicle.customers.prefix || 'คุณ'}${historyVehicle.customers.first_name || ''} ${historyVehicle.customers.last_name || ''}`.trim()
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        footer={
          historyVehicle ? (
            <div className="flex w-full items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setHistoryVehicle(null)}
                className="saas-btn-secondary"
              >
                ปิด
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = historyVehicle;
                  setHistoryVehicle(null);
                  onNewBillForVehicle(target, target.customers ?? undefined);
                }}
                className="saas-btn-primary"
              >
                <PlusCircle className="h-4 w-4" />
                เปิดบิลใหม่ให้คันนี้
              </button>
            </div>
          ) : undefined
        }
      >
        {loadingHistory ? (
          <div className="py-10 text-center text-sm text-slate-400">กำลังโหลดประวัติบิล...</div>
        ) : historyBills.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            ยังไม่มีประวัติการเปิดบิลสำหรับรถคันนี้
          </div>
        ) : (
          <div className="space-y-2.5">
            {historyBills.map((b) => {
              const split = billSplit(b);
              return (
                <div key={b.id} className="saas-card-muted p-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900">{receiptNumber(b)}</span>
                      <span className="text-xs text-slate-500">
                        {formatDateThai(b.bill_at)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold tabular-nums text-slate-900">
                        {money(split.netTotal)} ฿
                      </span>
                      {b.status === 'void' ? (
                        <span className="saas-badge saas-badge-slate">ยกเลิก</span>
                      ) : split.debt > 0.004 ? (
                        <span className="saas-badge saas-badge-rose">
                          ค้าง {money(split.debt)}
                        </span>
                      ) : (
                        <span className="saas-badge saas-badge-emerald">ชำระแล้ว</span>
                      )}
                    </div>
                  </div>

                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {(b.items || []).map(([lbl, amt], i) => (
                      <span
                        key={`${lbl}-${i}`}
                        className="rounded-lg bg-white px-2.5 py-0.5 text-xs text-slate-600 ring-1 ring-slate-200/80"
                      >
                        {lbl}: <b className="tabular-nums text-slate-900">{money(amt)}</b>
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      {/* Renewal CRM Status Modal */}
      <Modal
        open={Boolean(renewalTarget)}
        onClose={() => !savingRenewal && setRenewalTarget(null)}
        size="md"
        title={
          renewalTarget ? (
            <span className="flex items-center gap-2">
              <PhoneCall className="h-5 w-5 text-sky-600" />
              สถานะติดตามต่ออายุ · {renewalTarget.vehicle.plate} {renewalTarget.vehicle.province || ''}
            </span>
          ) : undefined
        }
        subtitle={
          renewalTarget
            ? [
                renewalTarget.vehicle.customers
                  ? `${renewalTarget.vehicle.customers.prefix || 'คุณ'}${renewalTarget.vehicle.customers.first_name || ''} ${renewalTarget.vehicle.customers.last_name || ''}`.trim()
                  : null,
                renewalTarget.vehicle.customers?.tel || null,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        footer={
          renewalTarget ? (
            <>
              <button
                type="button"
                disabled={savingRenewal}
                onClick={() => setRenewalTarget(null)}
                className="saas-btn-secondary min-h-[44px]"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                form="renewal-status-form"
                disabled={savingRenewal}
                className="saas-btn-primary min-h-[44px]"
              >
                <Save className="h-4 w-4" />
                {savingRenewal ? 'กำลังบันทึก...' : 'บันทึกสถานะ'}
              </button>
            </>
          ) : undefined
        }
      >
        {renewalTarget && (
          <form id="renewal-status-form" onSubmit={handleSaveRenewal} className="space-y-4">
            {/* Switch between available expiry kinds on this vehicle */}
            <div>
              <label className="saas-label">รายการที่ติดตาม</label>
              <div className="flex flex-wrap gap-2">
                {RENEWAL_KINDS.map((k) => {
                  const exp = renewalTarget.vehicle[k.field];
                  if (!exp) return null;
                  const active = renewalTarget.kind === k.key;
                  return (
                    <button
                      key={k.key}
                      type="button"
                      onClick={() => openRenewalModal(renewalTarget.vehicle, k.key, exp)}
                      className={`min-h-[44px] rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                        active
                          ? 'border-sky-500 bg-sky-50 text-sky-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {k.label} ({formatDateThai(exp)})
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="saas-label">สถานะการติดตาม</label>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {RENEWAL_STATUSES.map((st) => {
                  const active = renewalStatusDraft === st.key;
                  return (
                    <button
                      key={st.key}
                      type="button"
                      onClick={() => setRenewalStatusDraft(st.key)}
                      className={`min-h-[44px] rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${
                        active
                          ? st.activeBtnClass
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {st.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="saas-label">หมายเหตุการติดตาม (ถ้ามี)</label>
              <textarea
                rows={2}
                value={renewalNoteDraft}
                onChange={(e) => setRenewalNoteDraft(e.target.value)}
                placeholder=""
                className="saas-textarea"
              />
            </div>

            <div>
              <label className="saas-label">วันนัดติดตามครั้งถัดไป (ถ้ามี)</label>
              <input
                type="date"
                value={renewalNextFollow}
                onChange={(e) => setRenewalNextFollow(e.target.value)}
                className="saas-input tabular-nums"
              />
            </div>
          </form>
        )}
      </Modal>

      {/* Quotation Modal */}
      <Modal
        open={Boolean(quoteVehicle)}
        onClose={() => !savingQuote && setQuoteVehicle(null)}
        size="lg"
        title={
          quoteVehicle ? (
            <span className="flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-sky-600" />
              ใบเสนอราคา · {quoteVehicle.plate} {quoteVehicle.province || ''}
            </span>
          ) : undefined
        }
        subtitle={
          quoteVehicle
            ? [
                carTypeLabel(quoteVehicle.car_type),
                [quoteVehicle.brand, quoteVehicle.model].filter(Boolean).join(' '),
                quoteVehicle.customers
                  ? `${quoteVehicle.customers.prefix || 'คุณ'}${quoteVehicle.customers.first_name || ''} ${quoteVehicle.customers.last_name || ''}`.trim()
                  : null,
                quoteVehicle.customers?.tel || null,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        footer={
          quoteVehicle ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={savingQuote}
                onClick={() => setQuoteVehicle(null)}
                className="saas-btn-secondary min-h-[44px]"
              >
                ปิด
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savingQuote}
                  onClick={() =>
                    void handleCopyQuoteLine(quoteVehicle, parsedQuotePlans(), quoteNote)
                  }
                  className="saas-btn-secondary min-h-[44px]"
                >
                  <Copy className="h-4 w-4" />
                  คัดลอกส่ง LINE
                </button>
                <button
                  type="button"
                  disabled={savingQuote}
                  onClick={() => void handleSaveQuote()}
                  className="saas-btn-primary min-h-[44px]"
                >
                  <Save className="h-4 w-4" />
                  {savingQuote ? 'กำลังบันทึก...' : 'บันทึกใบเสนอราคา'}
                </button>
                <button
                  type="button"
                  disabled={savingQuote}
                  onClick={() => {
                    const target = quoteVehicle;
                    setQuoteVehicle(null);
                    onNewBillForVehicle(target, target.customers ?? undefined);
                  }}
                  className="saas-btn-success min-h-[44px]"
                >
                  <PlusCircle className="h-4 w-4" />
                  แปลงเป็นบิล
                </button>
              </div>
            </div>
          ) : undefined
        }
      >
        {quoteVehicle && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-800">
                เปรียบเทียบแผนประกัน (1–3 แผน)
              </p>
              {quotePlans.length < 3 && (
                <button
                  type="button"
                  onClick={() => setQuotePlans((prev) => [...prev, emptyPlanDraft()])}
                  className="saas-btn-secondary min-h-[44px] px-3 text-xs"
                >
                  <Plus className="h-4 w-4" />
                  เพิ่มแผนเปรียบเทียบ
                </button>
              )}
            </div>

            <div className="space-y-3">
              {quotePlans.map((plan, idx) => (
                <div key={idx} className="saas-card-muted space-y-3 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900">แผนที่ {idx + 1}</span>
                    {quotePlans.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setQuotePlans((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="saas-btn-ghost min-h-[44px] px-2.5 text-xs text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                      >
                        <Trash2 className="h-4 w-4" />
                        ลบแผนนี้
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="saas-label">ชื่อแผน (เช่น ชั้น 1 / 2+ / 3+)</label>
                      <input
                        type="text"
                        value={plan.title}
                        onChange={(e) =>
                          setQuotePlans((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, title: e.target.value } : item,
                            ),
                          )
                        }
                        placeholder=""
                        className="saas-input"
                      />
                    </div>
                    <div>
                      <label className="saas-label">บริษัทประกัน</label>
                      <input
                        type="text"
                        value={plan.company}
                        onChange={(e) =>
                          setQuotePlans((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, company: e.target.value } : item,
                            ),
                          )
                        }
                        placeholder=""
                        className="saas-input"
                      />
                    </div>
                    <div>
                      <label className="saas-label">เบี้ยรวม (บาท)</label>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={plan.premium}
                        onChange={(e) =>
                          setQuotePlans((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, premium: e.target.value } : item,
                            ),
                          )
                        }
                        placeholder=""
                        className="saas-input tabular-nums"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="saas-label">ความคุ้มครอง / รายละเอียด</label>
                    <input
                      type="text"
                      value={plan.detail}
                      onChange={(e) =>
                        setQuotePlans((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, detail: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder=""
                      className="saas-input"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div>
              <label className="saas-label">หมายเหตุเพิ่มเติม (ถ้ามี)</label>
              <textarea
                rows={2}
                value={quoteNote}
                onChange={(e) => setQuoteNote(e.target.value)}
                placeholder=""
                className="saas-textarea"
              />
            </div>

            {vehicleQuotes.length > 0 && (
              <div className="border-t border-slate-200 pt-4">
                <p className="mb-2 text-xs font-semibold text-slate-600">
                  ใบเสนอราคาที่เคยบันทึกไว้สำหรับคันนี้ ({vehicleQuotes.length})
                </p>
                <div className="space-y-2">
                  {vehicleQuotes.slice(0, 5).map((q) => (
                    <div
                      key={q.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-semibold text-slate-900">
                          {q.quote_no || `#${q.id}`} · {formatDateThai(q.created_at)}
                        </div>
                        <div className="text-slate-600">
                          {(q.plans || [])
                            .map((p) => `${p.title || 'แผน'} ${p.company ? `(${p.company})` : ''} ${money(p.premium)} ฿`.trim())
                            .join(' | ')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyQuoteLine(quoteVehicle, q.plans || [], q.note || '')
                        }
                        className="saas-btn-secondary min-h-[44px] px-3 text-xs"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        คัดลอกส่ง LINE
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
