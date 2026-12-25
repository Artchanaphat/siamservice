import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Printer } from 'lucide-react';
import { api, friendlyErr } from '../lib/api.ts';
import { downloadCsv } from '../lib/csv.ts';
import { TH_MONTHS_FULL, formatDateTimeThai, money, toIsoDate } from '../lib/format.ts';
import { moneyReport } from '../lib/queries.ts';
import { ExpenseDetail, type ExpenseTarget } from '../components/ExpenseDetail.tsx';
import { MoneyAlerts } from '../components/MoneyAlerts.tsx';
import { InsCommission } from '../components/InsCommission.tsx';
import type { CommRates } from '../lib/commission.ts';
import {
  PREV_LABEL,
  keyRange,
  periodLabel,
  prevKey,
  reportLines,
  shiftPeriod,
  sumLines,
  type MoneyReport,
  type ReportUnit,
} from '../lib/report.ts';
import type { AppSettings, Branch } from '../lib/types.ts';

export interface ReportPageProps {
  branches: Branch[];
  settings: AppSettings;
  refreshKey: number;
  userName: string;
  onSettingsUpdated: (next: AppSettings) => void;
  /** ฝ่ายบัญชี: ดูอย่างเดียว */
  readOnly?: boolean;
}

const UNITS: Array<{ key: ReportUnit; label: string }> = [
  { key: 'day', label: 'รายวัน' },
  { key: 'month', label: 'รายเดือน' },
  { key: 'year', label: 'รายปี' },
];
const UNIT_HEAD: Record<ReportUnit, string> = { day: 'วันที่', month: 'เดือน', year: 'ปี' };

export function ReportPage({ branches, settings, refreshKey, userName, onSettingsUpdated, readOnly = false }: ReportPageProps) {
  const today = toIsoDate(new Date());
  const [unit, setUnit] = useState<ReportUnit>('day');
  const [ym, setYm] = useState(today.slice(0, 7));
  const [branchId, setBranchId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; report: MoneyReport } | null>(null);
  const [error, setError] = useState('');
  const [expTarget, setExpTarget] = useState<ExpenseTarget | null>(null);
  const request = useRef(0);

  // รายเดือนใช้แค่ปี รายปีไม่ใช้ทั้งสองอย่าง
  const key = [unit, unit === 'year' ? '' : unit === 'month' ? ym.slice(0, 4) : ym, branchId].join('|');

  const load = useCallback(async () => {
    const id = ++request.current;
    setError('');
    try {
      const res = await moneyReport(unit, ym, branchId, settings.passthru);
      if (id !== request.current) return;
      if (res.error || !res.data) throw new Error(res.error?.message || '');
      setLoaded({ key, report: res.data });
    } catch (err) {
      if (id === request.current) setError(friendlyErr(err, 'โหลดรายงานไม่สำเร็จ'));
    }
  }, [unit, ym, branchId, settings.passthru, key]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // ไม่แสดงยอดของช่วงอื่นใต้ชื่อช่วงที่เลือก
  const report = loaded?.key === key ? loaded.report : null;
  const first = loaded?.report.first ?? null;
  const lines = useMemo(
    () => (report ? reportLines(unit, ym, today, report.first, report.rows) : []),
    [report, unit, ym, today],
  );
  const total = useMemo(() => sumLines(lines), [lines]);

  const [year, month] = ym.split('-').map(Number);
  const thisYear = Number(today.slice(0, 4));
  const firstYear = Math.min(year, first ? Number(first.slice(0, 4)) : thisYear);
  const years = Array.from({ length: Math.max(thisYear, year) - firstYear + 1 }, (_, i) => Math.max(thisYear, year) - i);

  const size = unit === 'day' ? 7 : 4;
  const canPrev = Boolean(first) && ym.slice(0, size) > first!.slice(0, size);
  const canNext = ym.slice(0, size) < today.slice(0, size);

  const title =
    unit === 'year' ? 'ทุกปีที่มีข้อมูล' : periodLabel(unit === 'day' ? ym : ym.slice(0, 4));
  const branchName =
    branchId === null ? 'ทุกสาขา' : (branches.find((b) => b.id === branchId)?.name ?? '');
  const unitLabel = UNITS.find((u) => u.key === unit)!.label;

  const openLine = (k: string) => {
    if (unit === 'year') {
      setYm(`${k}-${ym.slice(5)}`);
      setUnit('month');
    } else {
      setYm(k);
      setUnit('day');
    }
    window.scrollTo({ top: 0 });
  };

  // ช่วงของทั้งหน้าที่เลือกอยู่ (รายวัน = ทั้งเดือน, รายเดือน = ทั้งปี, รายปี = ทุกปี)
  const viewKey = unit === 'day' ? ym : unit === 'month' ? ym.slice(0, 4) : null;
  const viewRange: [string, string] = viewKey ? keyRange(viewKey) : [first ?? today, today];

  const openExpense = (k: string | null) => {
    if (k === null) {
      setExpTarget({ from: viewRange[0], to: viewRange[1], label: title, prev: null });
      return;
    }
    const p = prevKey(k);
    const [from, to] = keyRange(k);
    const [pf, pt] = keyRange(p);
    setExpTarget({ from, to, label: periodLabel(k), prev: { from: pf, to: pt, label: periodLabel(p), word: PREV_LABEL[k.length] } });
  };

  const saveCommRates = async (comm: CommRates) => {
    const next: AppSettings = { ...settings, comm };
    const res = await api.from('app_settings').upsert({ key: 'main', value: next, updated_by_name: userName }, { onConflict: 'key' });
    if (res.error) throw new Error(res.error.message);
    onSettingsUpdated(next);
  };

  const exportCsv = () => {
    const row = (name: string, r: ReturnType<typeof sumLines>) =>
      [name, r.bills, r.shop, r.held, r.expense, r.left] as Array<string | number>;
    downloadCsv(
      `siamservice-report-${unit}-${unit === 'day' ? ym : unit === 'month' ? year : 'all'}.csv`,
      [UNIT_HEAD[unit], 'จำนวนบิล', 'รายได้ของร้าน', 'เงินที่เก็บแทนลูกค้า', 'รายจ่าย', 'คงเหลือ'],
      [...lines.map((l) => row(periodLabel(l.k), l)), row(`รวม ${title} (${branchName})`, total)],
    );
  };

  const cards = [
    { label: 'รายได้ของร้าน', value: total.shop, note: `${total.bills.toLocaleString('en-US')} บิล` },
    { label: 'รายจ่าย', value: total.expense, note: 'ค่าใช้จ่ายของร้าน' },
    { label: 'คงเหลือ', value: total.left, note: 'รายได้ของร้าน หัก รายจ่าย ยังไม่รวมค่าคอมประกัน' },
    { label: 'เงินที่เก็บแทนลูกค้า', value: total.held, note: 'ภาษี พ.ร.บ. ประกัน ต้องนำส่งต่อ' },
  ];
  const cell = (n: number, empty: boolean) => (empty ? '–' : money(n));

  return (
    <div className="report-sheet space-y-4">
      <div className="saas-page-header no-print">
        <div>
          <h1 className="saas-page-title">รายงาน</h1>
          <p className="saas-page-subtitle">รายได้และรายจ่ายของร้าน ดูย้อนหลังได้</p>
        </div>
        <div className="saas-tabs">
          {UNITS.map((u) => (
            <button
              key={u.key}
              type="button"
              aria-pressed={unit === u.key}
              onClick={() => setUnit(u.key)}
              className={`saas-tab px-4 py-2 sm:text-sm ${unit === u.key ? 'saas-tab-active' : ''}`}
            >
              {u.label}
            </button>
          ))}
        </div>
      </div>

      <div className="saas-card no-print flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {unit !== 'year' && (
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <button
                type="button"
                disabled={!canPrev}
                onClick={() => setYm(shiftPeriod(unit, ym, -1))}
                aria-label={unit === 'day' ? 'เดือนก่อนหน้า' : 'ปีก่อนหน้า'}
                className="saas-btn-secondary h-11 w-11 shrink-0 px-0"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              {unit === 'day' && (
                <select
                  aria-label="เดือน"
                  value={month}
                  onChange={(e) => setYm(`${year}-${e.target.value.padStart(2, '0')}`)}
                  className="saas-select min-w-0 flex-1 sm:w-auto sm:flex-none"
                >
                  {TH_MONTHS_FULL.map((name, i) => (
                    <option key={name} value={i + 1} disabled={year === thisYear && i + 1 > Number(today.slice(5, 7))}>
                      {name}
                    </option>
                  ))}
                </select>
              )}
              <select
                aria-label="ปี"
                value={year}
                onChange={(e) => {
                  const next = `${e.target.value}-${ym.slice(5)}`;
                  setYm(next > today.slice(0, 7) ? today.slice(0, 7) : next);
                }}
                className="saas-select min-w-0 flex-1 sm:w-auto sm:flex-none"
              >
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y + 543}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!canNext}
                onClick={() => {
                  const next = shiftPeriod(unit, ym, 1);
                  setYm(next > today.slice(0, 7) ? today.slice(0, 7) : next);
                }}
                aria-label={unit === 'day' ? 'เดือนถัดไป' : 'ปีถัดไป'}
                className="saas-btn-secondary h-11 w-11 shrink-0 px-0"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            </div>
          )}
          <select
            aria-label="สาขา"
            value={branchId ?? ''}
            onChange={(e) => setBranchId(e.target.value ? Number(e.target.value) : null)}
            className="saas-select w-full sm:w-auto"
          >
            <option value="">ทุกสาขา</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!report} onClick={() => window.print()} className="saas-btn-secondary">
            <Printer className="h-4 w-4" />
            พิมพ์
          </button>
          <button type="button" disabled={!report} onClick={exportCsv} className="saas-btn-secondary">
            <Download className="h-4 w-4" />
            ไฟล์ Excel
          </button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="saas-card saas-empty">
          <p>{error}</p>
          <button type="button" onClick={() => void load()} className="saas-btn-primary mt-3">
            ลองใหม่
          </button>
        </div>
      ) : !report ? (
        <div className="saas-card saas-empty">กำลังโหลดรายงาน...</div>
      ) : (
        <>
          <div className="no-print grid grid-cols-2 gap-3 xl:grid-cols-4">
            {cards.map((c) => {
              const body = (
                <>
                  <div className="saas-kpi-label">{c.label}</div>
                  <div className={`mt-1 text-lg font-bold tabular-nums sm:text-xl ${c.value < 0 ? 'text-rose-700' : 'text-slate-900'}`}>
                    {money(c.value)}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">{c.note}</div>
                </>
              );
              return c.label === 'รายจ่าย' && total.expense > 0 ? (
                <button
                  key={c.label}
                  type="button"
                  onClick={() => openExpense(viewKey)}
                  className="saas-stat-card min-w-0 text-left transition-colors hover:border-sky-300 hover:bg-sky-50"
                >
                  {body}
                  <div className="mt-1 text-xs font-semibold text-sky-700">ดูแยกหมวด ›</div>
                </button>
              ) : (
                <div key={c.label} className="saas-stat-card min-w-0">
                  {body}
                </div>
              );
            })}
          </div>

          <section className="saas-card overflow-hidden" aria-label={`รายงาน${unitLabel}`}>
            <div className="report-head border-b border-slate-200 px-4 py-3">
              <h2 className="text-base font-bold text-slate-900">
                รายงาน{unitLabel} {title}
              </h2>
              <p className="text-xs text-slate-500">
                <span className="report-printed">ตรอ.สยามเซอร์วิส · </span>
                {branchName} · หน่วยเป็นบาท
                <span className="report-printed"> · พิมพ์เมื่อ {formatDateTimeThai(new Date())}</span>
              </p>
            </div>
            <table className="saas-table saas-table-stack">
              <thead>
                <tr>
                  <th>{UNIT_HEAD[unit]}</th>
                  <th className="text-right">บิล</th>
                  <th className="text-right">รายได้ของร้าน</th>
                  <th className="text-right">รายจ่าย</th>
                  <th className="text-right">คงเหลือ</th>
                  <th className="text-right">เก็บแทนลูกค้า</th>
                </tr>
              </thead>
              <tbody>
                {lines.every((l) => l.empty) && (
                  <tr className="md:hidden print:hidden">
                    <td>ไม่มีรายการในช่วงนี้</td>
                  </tr>
                )}
                {lines.map((l) => (
                  <tr key={l.k} className={l.empty ? 'max-md:hidden print:table-row' : undefined}>
                    <td className="whitespace-nowrap font-medium text-slate-900">
                      {unit === 'day' ? (
                        periodLabel(l.k)
                      ) : (
                        <button
                          type="button"
                          onClick={() => openLine(l.k)}
                          className="font-semibold text-sky-700 underline-offset-2 hover:underline max-md:min-h-11"
                        >
                          {periodLabel(l.k)}
                        </button>
                      )}
                    </td>
                    <td data-label="บิล" className="text-right tabular-nums"><span>{l.empty ? '–' : l.bills}</span></td>
                    <td data-label="รายได้" className="text-right tabular-nums"><span>{cell(l.shop, l.empty)}</span></td>
                    <td data-label="รายจ่าย" className="text-right tabular-nums">
                      {l.expense > 0 ? (
                        <button
                          type="button"
                          onClick={() => openExpense(l.k)}
                          aria-label={`ดูรายจ่าย ${periodLabel(l.k)}`}
                          className="font-semibold text-sky-700 underline-offset-2 hover:underline print:font-normal print:text-inherit max-md:min-h-11"
                        >
                          {money(l.expense)}
                        </button>
                      ) : (
                        <span>{cell(l.expense, l.empty)}</span>
                      )}
                    </td>
                    <td data-label="คงเหลือ" className={`text-right font-semibold tabular-nums ${l.left < 0 ? 'text-rose-700' : 'text-slate-900'}`}><span>{cell(l.left, l.empty)}</span></td>
                    <td data-label="เก็บแทน" className="text-right tabular-nums"><span>{cell(l.held, l.empty)}</span></td>
                  </tr>
                ))}
                <tr className="bg-slate-50 font-bold text-slate-900">
                  <td>รวม</td>
                  <td data-label="บิล" className="text-right tabular-nums"><span>{total.bills.toLocaleString('en-US')}</span></td>
                  <td data-label="รายได้" className="text-right tabular-nums"><span>{money(total.shop)}</span></td>
                  <td data-label="รายจ่าย" className="text-right tabular-nums"><span>{money(total.expense)}</span></td>
                  <td data-label="คงเหลือ" className={`text-right tabular-nums ${total.left < 0 ? 'text-rose-700' : ''}`}><span>{money(total.left)}</span></td>
                  <td data-label="เก็บแทน" className="text-right tabular-nums"><span>{money(total.held)}</span></td>
                </tr>
              </tbody>
            </table>
            <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-600">
              คิดจากวันที่เปิดบิล รวมบิลที่ลูกค้ายังค้างชำระ ไม่รวมบิลที่ยกเลิก<span className="no-print"> · กดยอดรายจ่ายเพื่อดูแยกหมวด</span>
            </p>
          </section>

          <MoneyAlerts
            from={viewRange[0]}
            to={viewRange[1]}
            label={title}
            branchId={branchId}
            branchName={branchName}
            refreshKey={refreshKey}
          />

          <InsCommission
            from={viewRange[0]}
            to={viewRange[1]}
            label={title}
            branchId={branchId}
            branchName={branchName}
            refreshKey={refreshKey}
            rates={settings.comm}
            onSaveRates={saveCommRates}
            readOnly={readOnly}
          />
        </>
      )}

      <ExpenseDetail target={expTarget} branchId={branchId} branchName={branchName} onClose={() => setExpTarget(null)} />
    </div>
  );
}
