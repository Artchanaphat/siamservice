import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Banknote,
  Building2,
  Car,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileCheck2,
  FileText,
  PlusCircle,
  Receipt,
  RefreshCw,
  Search,
  Wallet,
} from 'lucide-react';
import type {
  AuthUser,
  Bill,
  Branch,
  Customer,
  DltJob,
  InspQueueItem,
  NavPage,
  Vehicle,
} from '../lib/types.ts';
import { api, friendlyErr } from '../lib/api.ts';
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
  user: AuthUser;
  branch: Branch | null;
  branches: Branch[];
  onNavigate: (
    page: NavPage,
    opts?: {
      billId?: number;
      prefillVehicle?: Partial<Vehicle>;
      prefillCustomer?: Partial<Customer>;
      queueId?: number;
    },
  ) => void;
  refreshKey: number;
}

function normalizeDlt(dlt: Bill['dlt_jobs']): DltJob | null {
  if (!dlt) return null;
  return Array.isArray(dlt) ? (dlt[0] ?? null) : dlt;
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
  undeliveredCount: number;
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
  undeliveredCount: 0,
};

function dashCacheKey(branchId: number | null | undefined): string {
  return `siam-dash-v1:${branchId ?? 'all'}`;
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
  let undeliveredCount = 0;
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
    const dlt = normalizeDlt(b.dlt_jobs);
    if (dlt && dlt.status !== 'done') {
      dltPendingCount++;
    }
    if (
      !b.delivered_at &&
      (dlt || (b.items || []).some(([lbl]) => /ภาษี|พ\.ร\.บ\.|โอน|ย้าย/.test(lbl)))
    ) {
      undeliveredCount++;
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
    undeliveredCount,
  };
}

export function DashboardPage({
  user,
  branch,
  branches,
  onNavigate,
  refreshKey,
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
      if (!silent) setRefreshing(true);
      setErrorMsg(null);
      try {
        const billQuery = api
          .from<Bill>('bills')
          .select('*,payments(*),dlt_jobs(*)')
          .order('bill_at', { ascending: false })
          .limit(400);

        if (branch?.id) {
          billQuery.eq('branch_id', branch.id);
        }

        const queueQuery = api
          .from<InspQueueItem>('insp_queue')
          .select('*')
          .gte('created_at', `${todayIso}T00:00:00`)
          .order('created_at', { ascending: false })
          .limit(200);

        if (branch?.id) {
          queueQuery.eq('branch_id', branch.id);
        }

        const [billRes, queueRes] = await Promise.all([billQuery, queueQuery]);
        if (billRes.error) {
          setErrorMsg(friendlyErr(billRes.error));
          return;
        }
        const computed = computeDashboardStats(
          billRes.data || [],
          queueRes.error ? [] : queueRes.data || [],
          todayIso,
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
    [branch?.id, todayIso],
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

  const loading = refreshing && !hasData;

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="saas-page-header mb-0">
        <div>
          <h1 className="saas-page-title">สวัสดี, {user.name}</h1>
          <p className="saas-page-subtitle">
            {formatDateFullBE(new Date())}
            {branch ? ` · สาขา ${branch.name}` : ' · ทุกสาขา'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData(false)}
          disabled={refreshing}
          className="saas-btn-secondary"
        >
          <RefreshCw className={`h-4 w-4 text-slate-500 ${refreshing ? 'animate-spin' : ''}`} />
          รีเฟรชข้อมูล
        </button>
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

      {/* Quick Actions */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate('add')}
          className="group flex items-center gap-3.5 rounded-2xl bg-gradient-to-br from-sky-600 to-sky-700 p-4 text-left text-white shadow-sm shadow-sky-600/20 transition-all duration-150 hover:from-sky-500 hover:to-sky-600 active:scale-[0.99]"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-white/20">
            <PlusCircle className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold sm:text-base">เปิดบิลใหม่</div>
            <div className="truncate text-xs text-sky-100">ภาษี · พ.ร.บ. · ตรอ. · ประกัน</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('queue')}
          className="saas-card-interactive group flex items-center gap-3.5 p-4 text-left active:scale-[0.99]"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200/70">
            <ClipboardCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 sm:text-base">ตรวจสภาพด่วน</div>
            <div className="truncate text-xs text-slate-500">คิวตรวจรถ ตรอ. วันนี้</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('cust')}
          className="saas-card-interactive group flex items-center gap-3.5 p-4 text-left active:scale-[0.99]"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600 ring-1 ring-violet-200/70">
            <Search className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 sm:text-base">ค้นหารถ/ลูกค้า</div>
            <div className="truncate text-xs text-slate-500">ทะเบียน ประวัติ วันหมดอายุ</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('close')}
          className="saas-card-interactive group flex items-center gap-3.5 p-4 text-left active:scale-[0.99]"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 ring-1 ring-amber-200/70">
            <Wallet className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 sm:text-base">ปิดยอดวันนี้</div>
            <div className="truncate text-xs text-slate-500">สรุปเงินสด / โอนประจำวัน</div>
          </div>
        </button>
      </div>

      {/* Today's KPI Cards */}
      <div>
        <h2 className="mb-2.5 text-xs font-semibold tracking-wide text-slate-500">สรุปภาพรวมวันนี้</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="saas-card p-4">
            <div className="flex items-center justify-between">
              <span className="saas-kpi-label">ยอดบิลวันนี้</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
                <Receipt className="h-4 w-4" />
              </span>
            </div>
            <div className="saas-kpi-value mt-2.5">{money(stats.todayTotal)}</div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              {stats.todayCount} บิล (ไม่รวมยกเลิก)
            </div>
          </div>

          <div className="saas-card p-4">
            <div className="flex items-center justify-between">
              <span className="saas-kpi-label">รับเงินยืนยันแล้ว</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                <CheckCircle2 className="h-4 w-4" />
              </span>
            </div>
            <div className="saas-kpi-value mt-2.5 text-emerald-700">
              {money(stats.todayConfirmedPaid)}
            </div>
            <div className="mt-1 text-xs text-slate-500">เงินสด + โอนยืนยันแล้ววันนี้</div>
          </div>

          <div className="saas-card p-4">
            <div className="flex items-center justify-between">
              <span className="saas-kpi-label">เงินโอนรอตรวจ</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
                <Clock className="h-4 w-4" />
              </span>
            </div>
            <div
              className={`saas-kpi-value mt-2.5 ${
                stats.pendingTransferAmt > 0 ? 'text-amber-600' : 'text-slate-900'
              }`}
            >
              {money(stats.pendingTransferAmt)}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              {stats.pendingTransferCount > 0
                ? `${stats.pendingTransferCount} รายการรอตรวจสอบ`
                : 'ตรวจครบทุกรายการแล้ว'}
            </div>
          </div>

          <div className="saas-card p-4">
            <div className="flex items-center justify-between">
              <span className="saas-kpi-label">รถเข้าตรวจวันนี้</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
                <Car className="h-4 w-4" />
              </span>
            </div>
            <div className="saas-kpi-value mt-2.5">{stats.todayInspCount}</div>
            <div className="mt-1 text-xs text-slate-500">คัน (จากคิวและบิลตรวจสภาพ)</div>
          </div>
        </div>
      </div>

      {/* Actionable Pending Work Cards */}
      <div>
        <h2 className="mb-2.5 text-xs font-semibold tracking-wide text-slate-500">งานค้างที่ต้องทำต่อ</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => onNavigate('income')}
            className={`saas-card-interactive flex items-center justify-between p-4 text-left ${
              stats.pendingTransferCount > 0 ? 'border-amber-200/90 bg-amber-50/40' : ''
            }`}
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                <Clock className="h-3.5 w-3.5" />
                เงินโอนรอตรวจสอบ
              </div>
              <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                {stats.pendingTransferCount} รายการ
              </div>
              <div className="text-xs text-slate-500 tabular-nums">
                ยอดรวม {money(stats.pendingTransferAmt)} บาท
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('income')}
            className={`saas-card-interactive flex items-center justify-between p-4 text-left ${
              stats.openDebtCount > 0 ? 'border-rose-200/90 bg-rose-50/40' : ''
            }`}
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-700">
                <Banknote className="h-3.5 w-3.5" />
                บิลค้างชำระ
              </div>
              <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                {stats.openDebtCount} บิล
              </div>
              <div className="text-xs text-slate-500 tabular-nums">
                ค้างรวม {money(stats.openDebtAmt)} บาท
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('dlt')}
            className={`saas-card-interactive flex items-center justify-between p-4 text-left ${
              stats.dltPendingCount > 0 ? 'border-sky-200/90 bg-sky-50/40' : ''
            }`}
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-700">
                <Building2 className="h-3.5 w-3.5" />
                งานขนส่งค้าง
              </div>
              <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                {stats.dltPendingCount} งาน
              </div>
              <div className="text-xs text-slate-500">อยู่ระหว่างดำเนินการขนส่ง</div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('docs')}
            className={`saas-card-interactive flex items-center justify-between p-4 text-left ${
              stats.undeliveredCount > 0 ? 'border-violet-200/90 bg-violet-50/40' : ''
            }`}
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-violet-700">
                <FileCheck2 className="h-3.5 w-3.5" />
                เอกสารรอส่งลูกค้า
              </div>
              <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                {stats.undeliveredCount} รายการ
              </div>
              <div className="text-xs text-slate-500">ยังไม่ได้บันทึกส่งมอบ</div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </button>
        </div>
      </div>

      {/* Recent Bills Today */}
      <div className="saas-card overflow-hidden">
        <div className="saas-section-header">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
              <FileText className="h-4 w-4" />
            </span>
            <h2 className="text-sm font-semibold text-slate-900">
              บิลล่าสุดวันนี้ ({stats.todayBills.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('income')}
            className="text-xs font-semibold text-sky-600 transition-colors hover:text-sky-700"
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
            <table className="saas-table min-w-[620px]">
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
                      <td>
                        <div className="font-medium text-slate-800">
                          {(snap.prefix || 'คุณ') + (snap.name || '-')}
                        </div>
                        {itemsPreview && (
                          <div className="max-w-[260px] truncate text-xs text-slate-500">
                            {itemsPreview}
                          </div>
                        )}
                      </td>
                      <td className="text-right text-xs text-slate-500 tabular-nums">
                        {formatTimeHM(b.bill_at)} น.
                      </td>
                      <td className="text-right font-bold text-slate-900 tabular-nums">
                        {money(split.netTotal)} ฿
                      </td>
                      <td className="text-center">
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
