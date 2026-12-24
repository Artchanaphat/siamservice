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

export function DashboardPage({
  user,
  branch,
  branches,
  onNavigate,
  refreshKey,
}: DashboardPageProps) {
  const [bills, setBills] = useState<Bill[]>([]);
  const [todayQueue, setTodayQueue] = useState<InspQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const todayIso = useMemo(() => toIsoDate(new Date()), []);

  const loadData = useCallback(async () => {
    setLoading(true);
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
      setBills(billRes.data || []);
      setTodayQueue(queueRes.error ? [] : queueRes.data || []);
    } catch (err) {
      setErrorMsg(friendlyErr(err));
    } finally {
      setLoading(false);
    }
  }, [branch?.id, todayIso]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshKey]);

  const branchMap = useMemo(() => {
    const m = new Map<number, string>();
    for (const b of branches) m.set(b.id, b.name);
    return m;
  }, [branches]);

  const stats = useMemo(() => {
    const validBills = bills.filter((b) => b.status !== 'void');
    const todayBills = validBills.filter((b) => toIsoDate(b.bill_at) === todayIso);

    const todayTotal = round2(todayBills.reduce((sum, b) => sum + billNetTotal(b), 0));
    const todayConfirmedPaid = round2(
      todayBills.reduce((sum, b) => sum + confirmedPaid(b), 0),
    );

    // Pending transfers across all non-void bills
    let pendingTransferAmt = 0;
    let pendingTransferCount = 0;
    let todayPendingTransferAmt = 0;

    // Open debt bills
    let openDebtCount = 0;
    let openDebtAmt = 0;

    // DLT pending jobs
    let dltPendingCount = 0;

    // Undelivered docs
    let undeliveredCount = 0;

    // Inspections today (either in queue or bill containing ตรวจสภาพ)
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
      if (!b.delivered_at && (dlt || (b.items || []).some(([lbl]) => /ภาษี|พ\.ร\.บ\.|โอน|ย้าย/.test(lbl)))) {
        undeliveredCount++;
      }
      if (
        toIsoDate(b.bill_at) === todayIso &&
        (b.items || []).some(([lbl]) => /ตรวจสภาพ/.test(lbl))
      ) {
        inspBillIds.add(b.id);
      }
    }

    const queueUnbilledCount = todayQueue.filter((q) => !q.bill_id || !inspBillIds.has(q.bill_id)).length;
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
  }, [bills, todayQueue, todayIso]);

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            สวัสดี, {user.name}
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            {formatDateFullBE(new Date())}
            {branch ? ` · สาขา ${branch.name}` : ' · ทุกสาขา'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 text-slate-500 ${loading ? 'animate-spin' : ''}`} />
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
          className="group flex items-center gap-3 rounded-2xl bg-sky-600 p-4 text-left text-white shadow-sm shadow-sky-600/20 transition-all hover:bg-sky-700 active:scale-[0.99]"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15">
            <PlusCircle className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold sm:text-base">เปิดบิลใหม่</div>
            <div className="truncate text-xs text-sky-100">ภาษี · พ.ร.บ. · ตรอ. · ประกัน</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('queue')}
          className="group flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition-all hover:border-sky-300 hover:bg-sky-50/40 active:scale-[0.99]"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
            <ClipboardCheck className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 sm:text-base">ตรวจสภาพด่วน</div>
            <div className="truncate text-xs text-slate-500">คิวตรวจรถ ตรอ. วันนี้</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('cust')}
          className="group flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition-all hover:border-sky-300 hover:bg-sky-50/40 active:scale-[0.99]"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
            <Search className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 sm:text-base">ค้นหารถ/ลูกค้า</div>
            <div className="truncate text-xs text-slate-500">ทะเบียน ประวัติ วันหมดอายุ</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('close')}
          className="group flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition-all hover:border-sky-300 hover:bg-sky-50/40 active:scale-[0.99]"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
            <Wallet className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 sm:text-base">ปิดยอดวันนี้</div>
            <div className="truncate text-xs text-slate-500">สรุปเงินสด / โอนประจำวัน</div>
          </div>
        </button>
      </div>

      {/* Today's KPI Cards */}
      <div>
        <h2 className="mb-3 text-sm font-semibold text-slate-600">สรุปภาพรวมวันนี้</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">ยอดบิลวันนี้</span>
              <Receipt className="h-4 w-4 text-sky-600" />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
              {money(stats.todayTotal)}
            </div>
            <div className="mt-1 text-xs text-slate-500">{stats.todayCount} บิล (ไม่รวมยกเลิก)</div>
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">รับเงินยืนยันแล้ว</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight text-emerald-700 tabular-nums">
              {money(stats.todayConfirmedPaid)}
            </div>
            <div className="mt-1 text-xs text-slate-500">เงินสด + โอนยืนยันแล้ววันนี้</div>
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">เงินโอนรอตรวจ</span>
              <Clock className="h-4 w-4 text-amber-600" />
            </div>
            <div
              className={`mt-2 text-2xl font-bold tracking-tight tabular-nums ${
                stats.pendingTransferAmt > 0 ? 'text-amber-600' : 'text-slate-900'
              }`}
            >
              {money(stats.pendingTransferAmt)}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {stats.pendingTransferCount > 0
                ? `${stats.pendingTransferCount} รายการรอตรวจสอบ`
                : 'ตรวจครบทุกรายการแล้ว'}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">รถเข้าตรวจวันนี้</span>
              <Car className="h-4 w-4 text-indigo-600" />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
              {stats.todayInspCount}
            </div>
            <div className="mt-1 text-xs text-slate-500">คัน (จากคิวและบิลตรวจสภาพ)</div>
          </div>
        </div>
      </div>

      {/* Actionable Pending Work Cards */}
      <div>
        <h2 className="mb-3 text-sm font-semibold text-slate-600">งานค้างที่ต้องทำต่อ</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => onNavigate('track')}
            className={`flex items-center justify-between rounded-2xl border p-4 text-left transition-all hover:shadow-sm ${
              stats.pendingTransferCount > 0
                ? 'border-amber-200 bg-amber-50/60 hover:bg-amber-50'
                : 'border-slate-200/80 bg-white hover:border-slate-300'
            }`}
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
                <Clock className="h-3.5 w-3.5" />
                เงินโอนรอตรวจสอบ
              </div>
              <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                {stats.pendingTransferCount} รายการ
              </div>
              <div className="text-xs text-slate-600 tabular-nums">
                ยอดรวม {money(stats.pendingTransferAmt)} บาท
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('track')}
            className={`flex items-center justify-between rounded-2xl border p-4 text-left transition-all hover:shadow-sm ${
              stats.openDebtCount > 0
                ? 'border-rose-200 bg-rose-50/50 hover:bg-rose-50'
                : 'border-slate-200/80 bg-white hover:border-slate-300'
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
              <div className="text-xs text-slate-600 tabular-nums">
                ค้างรวม {money(stats.openDebtAmt)} บาท
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('dlt')}
            className={`flex items-center justify-between rounded-2xl border p-4 text-left transition-all hover:shadow-sm ${
              stats.dltPendingCount > 0
                ? 'border-sky-200 bg-sky-50/50 hover:bg-sky-50'
                : 'border-slate-200/80 bg-white hover:border-slate-300'
            }`}
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-800">
                <Building2 className="h-3.5 w-3.5" />
                งานขนส่งค้าง
              </div>
              <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                {stats.dltPendingCount} งาน
              </div>
              <div className="text-xs text-slate-600">อยู่ระหว่างดำเนินการขนส่ง</div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('docs')}
            className={`flex items-center justify-between rounded-2xl border p-4 text-left transition-all hover:shadow-sm ${
              stats.undeliveredCount > 0
                ? 'border-indigo-200 bg-indigo-50/50 hover:bg-indigo-50'
                : 'border-slate-200/80 bg-white hover:border-slate-300'
            }`}
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-800">
                <FileCheck2 className="h-3.5 w-3.5" />
                เอกสารรอส่งลูกค้า
              </div>
              <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                {stats.undeliveredCount} รายการ
              </div>
              <div className="text-xs text-slate-600">ยังไม่ได้บันทึกส่งมอบ</div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </button>
        </div>
      </div>

      {/* Recent Bills Today */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-sky-600" />
            <h2 className="text-sm font-semibold text-slate-900">
              บิลล่าสุดวันนี้ ({stats.todayBills.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('track')}
            className="text-xs font-semibold text-sky-700 hover:text-sky-800"
          >
            ดูบิลทั้งหมด →
          </button>
        </div>

        {loading && bills.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-slate-400">กำลังโหลดข้อมูล...</div>
        ) : stats.todayBills.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm text-slate-500">ยังไม่มีบิลที่เปิดในวันนี้</p>
            <button
              type="button"
              onClick={() => onNavigate('add')}
              className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700"
            >
              <PlusCircle className="h-4 w-4" />
              เปิดบิลแรกของวันนี้
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {stats.todayBills.slice(0, 10).map((b) => {
              const split = billSplit(b);
              const snap = b.snapshot || {};
              const itemsPreview = (b.items || [])
                .map(([lbl]) => lbl)
                .slice(0, 3)
                .join(' · ');
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onNavigate('track', { billId: b.id })}
                  className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-slate-50/80"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">
                        {snap.plate || 'ไม่ระบุทะเบียน'} {snap.prov || ''}
                      </span>
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                        {receiptNumber(b)}
                      </span>
                      {!branch && branchMap.get(b.branch_id) && (
                        <span className="text-xs text-slate-400">
                          {branchMap.get(b.branch_id)}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-slate-500">
                      {(snap.prefix || 'คุณ') + (snap.name || '-')}
                      {itemsPreview ? ` · ${itemsPreview}` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 text-right">
                    <div>
                      <div className="text-sm font-bold text-slate-900 tabular-nums">
                        {money(split.netTotal)} ฿
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {formatTimeHM(b.bill_at)} น.
                      </div>
                    </div>
                    {split.pendingTransfer > 0.004 ? (
                      <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-semibold text-amber-800">
                        รอตรวจโอน
                      </span>
                    ) : split.debt > 0.004 ? (
                      <span className="rounded-full bg-rose-100 px-2.5 py-1 text-[11px] font-semibold text-rose-700">
                        ค้าง {money(split.debt)}
                      </span>
                    ) : (
                      <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
                        ชำระแล้ว
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
