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
      {/* Page Header */}
      <div className="saas-page-header mb-0">
        <div>
          <h1 className="saas-page-title">ทะเบียนรถและลูกค้า</h1>
          <p className="saas-page-subtitle">
            ค้นหารถทั้งหมดในระบบ ตรวจสอบวันหมดอายุภาษี พ.ร.บ. ประกัน และเปิดบิลได้ทันที
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadVehicles()}
          disabled={loading}
          className="saas-btn-secondary"
        >
          <RefreshCw className={`h-4 w-4 text-slate-500 ${loading ? 'animate-spin' : ''}`} />
          รีเฟรช
        </button>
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
                activeTab === key && !trimmedSearch ? 'saas-tab-active text-[#09090B]' : ''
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
          <div className="text-xs text-[#52525B]">
            กำลังค้นหาจาก <b className="text-[#09090B]">รถทั้งหมดในระบบ</b> พบ{' '}
            <span className="tabular-nums font-semibold text-[#09090B]">
              {displayedVehicles.length}
            </span>{' '}
            คัน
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
          <table className="saas-table min-w-[760px]">
            <thead>
              <tr>
                <th>ทะเบียนรถ / ประเภท</th>
                <th className="min-w-[200px]">ลูกค้า / เบอร์โทร</th>
                <th>วันหมดอายุ</th>
                <th className="w-px whitespace-nowrap text-right">จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {displayedVehicles.map((v) => {
                const c = v.customers ?? undefined;
                const custName = c
                  ? `${c.prefix || 'คุณ'}${c.first_name || ''} ${c.last_name || ''}`.trim()
                  : 'ไม่ระบุชื่อลูกค้า';
                const hasAnyExpiry = Boolean(v.tax_exp || v.prb_exp || v.ins_exp || v.k_exp);

                return (
                  <tr key={v.id}>
                    <td className="align-top">
                      <div className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold text-[#09090B]">
                        <Car className="h-4 w-4 shrink-0 text-zinc-500" />
                        {v.plate} {v.province || ''}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="saas-badge saas-badge-slate whitespace-nowrap">
                          {carTypeLabel(v.car_type)}
                        </span>
                        {(v.brand || v.model) && (
                          <span className="text-xs text-slate-500">
                            {[v.brand, v.model].filter(Boolean).join(' ')}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="min-w-[200px] align-top">
                      <div className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                        <User className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span>{custName}</span>
                      </div>
                      {c?.tel && (
                        <div className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
                          <Phone className="h-3 w-3 shrink-0 text-slate-400" />
                          <span className="tabular-nums">{c.tel}</span>
                        </div>
                      )}
                    </td>

                    <td className="align-top">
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
                            <span className="whitespace-nowrap text-[11px] text-slate-400">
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
                          <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-slate-400">
                            <CalendarClock className="h-3.5 w-3.5" />
                            ยังไม่มีวันหมดอายุ
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="w-px whitespace-nowrap text-right align-top">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void openHistory(v)}
                          className="saas-btn-secondary min-h-[34px] whitespace-nowrap px-3 text-xs"
                        >
                          <History className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                          ประวัติบิล
                        </button>
                        <button
                          type="button"
                          onClick={() => onNewBillForVehicle(v, c)}
                          className="saas-btn-primary min-h-[34px] whitespace-nowrap px-3 text-xs"
                        >
                          <PlusCircle className="h-3.5 w-3.5 shrink-0" />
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
      </div>

      {/* Vehicle Bill History Modal */}
      <Modal
        open={Boolean(historyVehicle)}
        onClose={() => setHistoryVehicle(null)}
        size="lg"
        title={
          historyVehicle ? (
            <span className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-[#18181B]" />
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
    </div>
  );
}
