import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  ClipboardCheck,
  PlusCircle,
  Wallet,
} from 'lucide-react';
import type {
  AppSettings,
  Bill,
  Branch,
  Customer,
  InspQueueItem,
  NavPage,
  Vehicle,
} from '../lib/types.ts';
import { clearQueryCache, friendlyErr } from '../lib/api.ts';
import { billList, queueOfDay } from '../lib/queries.ts';
import { isPickDue, trackGroup, trackNext, type TrackGroup } from '../lib/track.ts';
import { isDltOpen, trackFactsOf } from '../lib/trackRows.ts';
import { RefreshNote } from '../components/RefreshNote.tsx';
import {
  activePayments,
  billNetTotal,
  billSplit,
  confirmedPaid,
  formatDateFullBE,
  formatTimeHM,
  isPaymentPending,
  money,
  pendingTransferTotal,
  receiptNumber,
  round2,
  toIsoDate,
} from '../lib/format.ts';

export interface DashboardPageProps {
  branch: Branch | null;
  branches: Branch[];
  queueEnabled: boolean;
  onNavigate: (
    page: NavPage,
    opts?: {
      billId?: number;
      prefillVehicle?: Partial<Vehicle>;
      prefillCustomer?: Partial<Customer>;
      queueId?: number;
      trackFilter?: 'pick' | TrackGroup;
      billStatus?: 'open' | 'pending_transfer';
    },
  ) => void;
  refreshKey: number;
  settings: AppSettings;
}

interface DashboardStats {
  todayBills: Bill[];
  todayCount: number;
  todayTotal: number;
  todayConfirmedPaid: number;
  todayPendingTransferAmt: number;
  todayInspCount: number;
  pendingTransferAmt: number;
  pendingTransferCount: number;
  openDebtCount: number;
  openDebtAmt: number;
  dltPendingCount: number;
  /** งานครบแล้ว รอส่งมอบ (เท่ากับ "รอส่งมอบ" ในหน้าติดตามงาน) */
  deliverCount: number;
  /** นัดรับเอกสารวันนี้หรือเลยนัด ที่ยังไม่ส่งมอบ */
  pickDueCount?: number;
  pickLateCount?: number;
}

const EMPTY_STATS: DashboardStats = {
  todayBills: [],
  todayCount: 0,
  todayTotal: 0,
  todayConfirmedPaid: 0,
  todayPendingTransferAmt: 0,
  todayInspCount: 0,
  pendingTransferAmt: 0,
  pendingTransferCount: 0,
  openDebtCount: 0,
  openDebtAmt: 0,
  dltPendingCount: 0,
  deliverCount: 0,
};

function dashCacheKey(branchId: number | null | undefined): string {
  return `siam-dash-v2:${branchId ?? 'all'}`;
}

function readDashCache(branchId: number | null | undefined, todayIso: string): DashboardStats | null {
  try {
    const raw = window.sessionStorage.getItem(dashCacheKey(branchId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { date?: string; stats?: DashboardStats };
    if (parsed?.date !== todayIso || !parsed.stats) return null;
    return parsed.stats;
  } catch {
    return null;
  }
}

function writeDashCache(
  branchId: number | null | undefined,
  todayIso: string,
  stats: DashboardStats,
): void {
  try {
    const compact: DashboardStats = {
      ...stats,
      todayBills: stats.todayBills.slice(0, 20),
    };
    window.sessionStorage.setItem(
      dashCacheKey(branchId),
      JSON.stringify({ date: todayIso, stats: compact }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function computeDashboardStats(
  bills: Bill[],
  todayQueue: InspQueueItem[],
  todayIso: string,
  settings: AppSettings,
): DashboardStats {
  const validBills = bills.filter((b) => b.status !== 'void');
  const todayBills = validBills.filter((b) => toIsoDate(b.bill_at) === todayIso);

  const todayTotal = round2(todayBills.reduce((sum, b) => sum + billNetTotal(b), 0));
  const todayConfirmedPaid = round2(
    todayBills.reduce((sum, b) => sum + confirmedPaid(b), 0),
  );

  let pendingTransferAmt = 0;
  let pendingTransferCount = 0;
  let todayPendingTransferAmt = 0;
  let openDebtCount = 0;
  let openDebtAmt = 0;
  let dltPendingCount = 0;
  let deliverCount = 0;
  let pickDueCount = 0;
  let pickLateCount = 0;
  const inspBillIds = new Set<number>();

  for (const b of validBills) {
    const split = billSplit(b);
    const pending = pendingTransferTotal(b);
    if (pending > 0.004) {
      pendingTransferAmt = round2(pendingTransferAmt + pending);
      pendingTransferCount += activePayments(b).filter(isPaymentPending).length;
      if (toIsoDate(b.bill_at) === todayIso) {
        todayPendingTransferAmt = round2(todayPendingTransferAmt + pending);
      }
    }
    if (b.status === 'open' && split.debt > 0.004) {
      openDebtCount++;
      openDebtAmt = round2(openDebtAmt + split.debt);
    }
    if (isDltOpen(b, settings)) dltPendingCount++;
    if (trackGroup(trackNext(trackFactsOf(b, settings, false))) === 'deliver') deliverCount++;
    if (isPickDue(b.pick_date, Boolean(b.delivered_at), todayIso)) {
      pickDueCount++;
      if (String(b.pick_date).slice(0, 10) < todayIso) pickLateCount++;
    }
    if (
      toIsoDate(b.bill_at) === todayIso &&
      (b.items || []).some(([lbl]) => /ตรวจสภาพ/.test(lbl))
    ) {
      inspBillIds.add(b.id);
    }
  }

  const queueUnbilledCount = todayQueue.filter(
    (q) => !q.bill_id || !inspBillIds.has(q.bill_id),
  ).length;
  const todayInspCount = inspBillIds.size + queueUnbilledCount;

  return {
    todayBills,
    todayCount: todayBills.length,
    todayTotal,
    todayConfirmedPaid,
    todayPendingTransferAmt,
    todayInspCount,
    pendingTransferAmt,
    pendingTransferCount,
    openDebtCount,
    openDebtAmt,
    dltPendingCount,
    deliverCount,
    pickDueCount,
    pickLateCount,
  };
}

export function DashboardPage({
  branch,
  branches,
  queueEnabled,
  onNavigate,
  refreshKey,
  settings,
}: DashboardPageProps) {
  const todayIso = useMemo(() => toIsoDate(new Date()), []);
  const initialCached = useMemo(() => readDashCache(branch?.id, todayIso), [branch?.id, todayIso]);

  const [stats, setStats] = useState<DashboardStats>(() => initialCached ?? EMPTY_STATS);
  const [hasData, setHasData] = useState<boolean>(() => Boolean(initialCached));
  const [refreshing, setRefreshing] = useState<boolean>(() => !initialCached);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Immediately hydrate from sessionStorage whenever branch changes (frame-0 paint)
  useEffect(() => {
    const cached = readDashCache(branch?.id, todayIso);
    if (cached) {
      setStats(cached);
      setHasData(true);
      setRefreshing(false);
    } else {
      setHasData(false);
      setRefreshing(true);
    }
  }, [branch?.id, todayIso]);

  const loadData = useCallback(
    async (silent = false) => {
      // ยังไม่รู้สาขา (เพิ่งเข้าระบบ): ไม่โหลดบิลทุกสาขาทิ้ง รอสาขามาก่อน
      if (!branch) return;
      if (!silent) setRefreshing(true);
      setErrorMsg(null);
      try {
        const [billRes, queueRes] = await Promise.all([
          billList(branch?.id),
          queueOfDay(branch?.id, todayIso),
        ]);
        if (billRes.error) {
          setErrorMsg(friendlyErr(billRes.error));
          return;
        }
        const computed = computeDashboardStats(
          billRes.data || [],
          queueRes.error ? [] : queueRes.data || [],
          todayIso,
          settings,
        );
        setStats(computed);
        setHasData(true);
        writeDashCache(branch?.id, todayIso, computed);
      } catch (err) {
        setErrorMsg(friendlyErr(err));
      } finally {
        setRefreshing(false);
      }
    },
    [branch?.id, todayIso, settings],
  );

  useEffect(() => {
    const hasCached = Boolean(readDashCache(branch?.id, todayIso));
    void loadData(hasCached);
  }, [loadData, refreshKey, branch?.id, todayIso]);

  const branchMap = useMemo(() => {
    const m = new Map<number, string>();
    for (const b of branches) m.set(b.id, b.name);
    return m;
  }, [branches]);

  type Go = Parameters<DashboardPageProps['onNavigate']>[1];
  const pendingRows: Array<{
    label: string;
    sub: string;
    count: number;
    unit: string;
    badgeClass: string;
    page: NavPage;
    go?: Go;
  }> = [
    {
      label: 'นัดรับเอกสารวันนี้',
      sub: stats.pickLateCount ? `เลยนัดแล้ว ${stats.pickLateCount} รายการ` : '',
      count: stats.pickDueCount ?? 0,
      unit: 'รายการ',
      badgeClass:
        (stats.pickLateCount ?? 0) > 0
          ? 'saas-badge-rose'
          : (stats.pickDueCount ?? 0) > 0
            ? 'saas-badge-sky'
            : 'saas-badge-slate',
      page: 'track',
      go: { trackFilter: 'pick' },
    },
    {
      label: 'เงินโอนรอตรวจสอบ',
      sub: `รวม ${money(stats.pendingTransferAmt)} บาท`,
      count: stats.pendingTransferCount,
      unit: 'รายการ',
      badgeClass: stats.pendingTransferCount > 0 ? 'saas-badge-amber' : 'saas-badge-slate',
      page: 'income',
      go: { billStatus: 'pending_transfer' },
    },
    {
      label: 'บิลค้างชำระ',
      sub: `ค้างรวม ${money(stats.openDebtAmt)} บาท`,
      count: stats.openDebtCount,
      unit: 'บิล',
      badgeClass: stats.openDebtCount > 0 ? 'saas-badge-amber' : 'saas-badge-slate',
      page: 'income',
      go: { billStatus: 'open' },
    },
    {
      label: 'งานขนส่งที่ยังไม่เสร็จ',
      sub: '',
      count: stats.dltPendingCount,
      unit: 'คัน',
      badgeClass: stats.dltPendingCount > 0 ? 'saas-badge-sky' : 'saas-badge-slate',
      page: 'dlt',
    },
    {
      label: 'งานครบแล้ว รอส่งมอบลูกค้า',
      sub: '',
      count: stats.deliverCount ?? 0,
      unit: 'คัน',
      badgeClass: (stats.deliverCount ?? 0) > 0 ? 'saas-badge-sky' : 'saas-badge-slate',
      page: 'track',
      go: { trackFilter: 'deliver' },
    },
  ];

  const loading = refreshing && !hasData;

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">งานวันนี้</h1>
          <p className="saas-page-subtitle">
            {formatDateFullBE(new Date())}
            {branch ? ` · สาขา ${branch.name}` : ' · ทุกสาขา'}
          </p>
        </div>
        <RefreshNote busy={refreshing} onRefresh={() => { clearQueryCache(); void loadData(false); }} />
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* ปุ่มงานหลัก */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        <button type="button" onClick={() => onNavigate('add')} className="saas-btn-primary col-span-2 min-h-[52px] sm:col-span-1">
          <PlusCircle className="h-5 w-5 shrink-0" />
          เปิดบิลใหม่
        </button>
        <button type="button" onClick={() => onNavigate(queueEnabled ? 'queue' : 'track')} className="saas-btn-secondary min-h-[52px]">
          <ClipboardCheck className="h-5 w-5 shrink-0 text-slate-500" />
          {queueEnabled ? 'คิวตรวจสภาพ' : 'ติดตามงาน'}
        </button>
        <button type="button" onClick={() => onNavigate('close')} className="saas-btn-secondary min-h-[52px]">
          <Wallet className="h-5 w-5 shrink-0 text-slate-500" />
          ปิดยอดวันนี้
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* ยอดวันนี้ */}
        <section className="saas-card overflow-hidden">
          <div className="saas-section-header">
            <h2 className="text-sm font-semibold text-slate-900">ยอดวันนี้</h2>
          </div>
          <dl className="divide-y divide-slate-100 text-sm tabular-nums">
            {[
              ['ยอดบิล', `${stats.todayCount} บิล`, money(stats.todayTotal)],
              ['รับเงินแล้ว', 'เงินสดและโอนที่ยืนยันแล้ว', money(stats.todayConfirmedPaid)],
              ['โอนรอตรวจของวันนี้', '', money(stats.todayPendingTransferAmt)],
              ['รถเข้าตรวจ', '', `${stats.todayInspCount} คัน`],
            ].map(([label, sub, value]) => (
              <div key={label} className="flex min-h-[56px] items-center justify-between gap-3 px-5 py-2">
                <dt className="text-slate-700">
                  {label}
                  {sub && <div className="text-xs text-slate-500">{sub}</div>}
                </dt>
                <dd className="shrink-0 text-lg font-semibold text-slate-900">{loading ? '…' : value}</dd>
              </div>
            ))}
          </dl>
        </section>

        {/* งานค้าง: บนมือถือขึ้นก่อนยอดเงิน เพราะเป็นสิ่งที่ต้องทำ */}
        <section className="saas-card order-first overflow-hidden lg:order-none">
          <div className="saas-section-header">
            <h2 className="text-sm font-semibold text-slate-900">งานค้างที่ต้องทำต่อ</h2>
          </div>
          <div className="divide-y divide-slate-100 text-sm">
            {pendingRows.map((row) => (
              <button
                key={row.label}
                type="button"
                onClick={() => onNavigate(row.page, row.go)}
                className="flex min-h-[48px] w-full items-center justify-between gap-3 px-5 py-2 text-left transition-colors hover:bg-slate-50 active:bg-slate-100 sm:min-h-[56px]"
              >
                <span className="min-w-0 text-slate-700">
                  {row.label}
                  {row.count > 0 && row.sub && (
                    <span className="block text-xs text-slate-500 tabular-nums">{row.sub}</span>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-2 tabular-nums">
                  <span className={`saas-badge ${loading ? 'saas-badge-slate' : row.badgeClass}`}>
                    {loading ? '…' : row.count > 0 ? `${row.count} ${row.unit}` : 'ไม่มี'}
                  </span>
                  <ArrowRight className="h-4 w-4 text-slate-400" />
                </span>
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* Recent Bills Today */}
      <div className="saas-card overflow-hidden">
        <div className="saas-section-header">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              บิลล่าสุดวันนี้{loading ? '' : ` (${stats.todayBills.length})`}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('income')}
            className="-my-2 inline-flex min-h-[44px] items-center text-sm font-semibold text-sky-600 transition-colors hover:text-sky-800"
          >
            ดูรายการบิลทั้งหมด →
          </button>
        </div>

        {loading ? (
          <div className="px-5 py-7 text-center text-sm text-slate-400">กำลังโหลดข้อมูล...</div>
        ) : stats.todayBills.length === 0 ? (
          <div className="px-5 py-7 text-center">
            <p className="text-sm text-slate-500">ยังไม่มีบิลที่เปิดในวันนี้</p>
            <button
              type="button"
              onClick={() => onNavigate('add')}
              className="saas-btn-primary mt-2.5 text-xs"
            >
              <PlusCircle className="h-4 w-4" />
              เปิดบิลแรกของวันนี้
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="saas-table saas-table-stack md:min-w-[620px]">
              <thead>
                <tr>
                  <th>ทะเบียน / เลขบิล</th>
                  <th>ลูกค้า / รายการ</th>
                  <th className="text-right">เวลา</th>
                  <th className="text-right">ยอดสุทธิ</th>
                  <th className="text-center">สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {stats.todayBills.slice(0, 10).map((b) => {
                  const split = billSplit(b);
                  const snap = b.snapshot || {};
                  const itemsPreview = (b.items || [])
                    .map(([lbl]) => lbl)
                    .slice(0, 3)
                    .join(' · ');
                  return (
                    <tr
                      key={b.id}
                      onClick={() => onNavigate('income', { billId: b.id })}
                      className="cursor-pointer"
                    >
                      <td>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">
                            {snap.plate || 'ไม่ระบุทะเบียน'} {snap.prov || ''}
                          </span>
                          <span className="saas-badge saas-badge-slate">
                            {receiptNumber(b)}
                          </span>
                        </div>
                        {!branch && branchMap.get(b.branch_id) && (
                          <div className="mt-0.5 text-xs text-slate-400">
                            {branchMap.get(b.branch_id)}
                          </div>
                        )}
                      </td>
                      <td data-label="ลูกค้า">
                        <div className="font-medium text-slate-800">
                          {(snap.prefix || 'คุณ') + (snap.name || '-')}
                        </div>
                        {itemsPreview && (
                          <div className="max-w-[260px] truncate text-xs text-slate-500">
                            {itemsPreview}
                          </div>
                        )}
                      </td>
                      <td data-label="เวลา" className="whitespace-nowrap text-right text-xs text-slate-500 tabular-nums">
                        {formatTimeHM(b.bill_at)} น.
                      </td>
                      <td data-label="ยอดสุทธิ" className="whitespace-nowrap text-right font-bold text-slate-900 tabular-nums">
                        {money(split.netTotal)} ฿
                      </td>
                      <td data-label="สถานะ" className="text-center">
                        {split.pendingTransfer > 0.004 ? (
                          <span className="saas-badge saas-badge-amber">รอตรวจโอน</span>
                        ) : split.debt > 0.004 ? (
                          <span className="saas-badge saas-badge-rose">
                            ค้าง {money(split.debt)}
                          </span>
                        ) : (
                          <span className="saas-badge saas-badge-emerald">ชำระแล้ว</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
