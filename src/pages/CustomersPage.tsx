import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  Car,
  FileText,
  History,
  Phone,
  PlusCircle,
  RefreshCw,
  Search,
  User,
  X,
} from 'lucide-react';
import type { AuthUser, Bill, Branch, Customer, Vehicle } from '../lib/types.ts';
import { api, friendlyErr } from '../lib/api.ts';
import {
  billSplit,
  carTypeLabel,
  daysUntil,
  formatDateThai,
  money,
  receiptNumber,
} from '../lib/format.ts';
import { Modal } from '../components/Modal.tsx';

export interface CustomersPageProps {
  user: AuthUser;
  branch: Branch | null;
  searchQuery: string;
  onNewBillForVehicle: (vehicle: Vehicle, customer?: Customer) => void;
  refreshKey: number;
}

type VehicleTab = 'all' | 'tax' | 'prb' | 'ins' | 'k';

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
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-500">
        {label}: ไม่ระบุ
      </span>
    );
  }

  let tone = 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80';
  let text = `เหลือ ${days} วัน`;
  if (days < 0) {
    tone = 'bg-rose-100 text-rose-800 ring-1 ring-rose-200';
    text = `หมดอายุ ${Math.abs(days)} วัน`;
  } else if (days === 0) {
    tone = 'bg-rose-100 text-rose-800 ring-1 ring-rose-200';
    text = 'หมดอายุวันนี้';
  } else if (days <= 30) {
    tone = 'bg-amber-100 text-amber-900 ring-1 ring-amber-200';
    text = `เหลือ ${days} วัน`;
  } else if (days <= 60) {
    tone = 'bg-sky-50 text-sky-700 ring-1 ring-sky-200';
    text = `เหลือ ${days} วัน`;
  }

  return (
    <span
      title={`${label}: ${formatDateThai(dateStr)}`}
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${tone}`}
    >
      <span>{label}</span>
      <span>·</span>
      <span>{text}</span>
    </span>
  );
}

export function CustomersPage({
  branch,
  searchQuery,
  onNewBillForVehicle,
  refreshKey,
}: CustomersPageProps) {
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<VehicleTab>('all');
  const [localSearch, setLocalSearch] = useState(searchQuery);

  // Vehicle bill history modal
  const [historyVehicle, setHistoryVehicle] = useState<Vehicle | null>(null);
  const [historyBills, setHistoryBills] = useState<Bill[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  const loadVehicles = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api
        .from<Vehicle>('vehicles')
        .select('*,customers(*)')
        .order('updated_at', { ascending: false })
        .limit(600);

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

  useEffect(() => {
    void loadVehicles();
  }, [loadVehicles, refreshKey]);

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
      // "รถทั้งหมด": show EVERY vehicle including inspection-only without expiry dates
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
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            ทะเบียนรถและลูกค้า
          </h1>
          <p className="text-xs text-slate-500">
            ค้นหารถทั้งหมดในระบบ ตรวจสอบวันหมดอายุภาษี พ.ร.บ. ประกัน และเปิดบิลได้ทันที
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadVehicles()}
          disabled={loading}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 text-slate-500 ${loading ? 'animate-spin' : ''}`} />
          รีเฟรช
        </button>
      </div>

      {/* Tabs & Search */}
      <div className="space-y-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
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
              className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                activeTab === key && !trimmedSearch
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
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
            className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50/50 pl-10 pr-10 text-sm focus:border-sky-500 focus:bg-white focus:outline-none"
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
            กำลังค้นหาจาก <b>รถทั้งหมดในระบบ</b> พบ {displayedVehicles.length} คัน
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

      {/* Vehicle List */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs">
        {loading && vehicles.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">กำลังโหลดข้อมูลรถและลูกค้า...</div>
        ) : displayedVehicles.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            {trimmedSearch
              ? 'ไม่พบรถหรือลูกค้าที่ตรงกับคำค้นหา'
              : 'ยังไม่มีรายการรถในหมวดนี้'}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {displayedVehicles.map((v) => {
              const c = v.customers ?? undefined;
              const custName = c
                ? `${c.prefix || 'คุณ'}${c.first_name || ''} ${c.last_name || ''}`.trim()
                : 'ไม่ระบุชื่อลูกค้า';
              const hasAnyExpiry = Boolean(v.tax_exp || v.prb_exp || v.ins_exp || v.k_exp);

              return (
                <div
                  key={v.id}
                  className="flex flex-col justify-between gap-3 px-5 py-4 transition-colors hover:bg-slate-50/70 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-base font-bold text-slate-900">
                        <Car className="h-4 w-4 text-sky-600" />
                        {v.plate} {v.province || ''}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                        {carTypeLabel(v.car_type)}
                      </span>
                      {(v.brand || v.model) && (
                        <span className="text-xs text-slate-500">
                          {[v.brand, v.model].filter(Boolean).join(' ')}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1">
                        <User className="h-3.5 w-3.5 text-slate-400" />
                        {custName}
                      </span>
                      {c?.tel && (
                        <span className="inline-flex items-center gap-1">
                          <Phone className="h-3.5 w-3.5 text-slate-400" />
                          {c.tel}
                        </span>
                      )}
                    </div>

                    {/* Expiry Badges */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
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
                          <span className="text-[11px] text-slate-400">
                            (วันหมดอายุ:{' '}
                            {formatDateThai(
                              v[expiryFieldForTab(activeTab) ?? 'tax_exp'],
                            )}
                            )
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
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                          <CalendarClock className="h-3.5 w-3.5" />
                          ยังไม่มีวันหมดอายุ (เช่น รถตรวจสภาพอย่างเดียว)
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void openHistory(v)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <History className="h-3.5 w-3.5 text-slate-500" />
                      ประวัติบิล
                    </button>
                    <button
                      type="button"
                      onClick={() => onNewBillForVehicle(v, c)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-sky-700"
                    >
                      <PlusCircle className="h-3.5 w-3.5" />
                      เปิดบิล
                    </button>
                  </div>
                </div>
              );
            })}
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
                className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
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
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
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
                <div
                  key={b.id}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5 text-sm"
                >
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
                        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                          ยกเลิก
                        </span>
                      ) : split.debt > 0.004 ? (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                          ค้าง {money(split.debt)}
                        </span>
                      ) : (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                          ชำระแล้ว
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(b.items || []).map(([lbl, amt], i) => (
                      <span
                        key={`${lbl}-${i}`}
                        className="rounded-lg bg-white px-2 py-0.5 text-xs text-slate-600 ring-1 ring-slate-200/70"
                      >
                        {lbl}: <b className="tabular-nums">{money(amt)}</b>
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Modal>
    </div>
  );
}
