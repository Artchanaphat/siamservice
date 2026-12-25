import { useEffect, useMemo, useState } from 'react';
import { Download, ShieldCheck } from 'lucide-react';
import { api, friendlyErr } from '../lib/api.ts';
import { downloadCsv } from '../lib/csv.ts';
import { formatDateThai, money, round2 } from '../lib/format.ts';
import {
  NO_COMPANY,
  commLines,
  commTotals,
  netOf,
  normRates,
  rateFor,
  type CommBill,
  type CommKind,
  type CommLine,
} from '../lib/commission.ts';
import { Modal } from './Modal.tsx';

const KIND: Record<CommKind, string> = { prb: 'พ.ร.บ.', ins: 'ประกันภาคสมัครใจ' };
const pct = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
const coName = (c: string) => c || NO_COMPANY;


export function InsCommission({
  from,
  to,
  label,
  branchId,
  branchName,
  refreshKey,
  rates: rawRates,
  readOnly = false,
}: {
  from: string;
  to: string;
  label: string;
  branchId: number | null;
  branchName: string;
  refreshKey: number;
  rates: unknown;
  readOnly?: boolean;
}) {
  const rates = useMemo(() => normRates(rawRates), [rawRates]);
  const [data, setData] = useState<{ key: string; rows: CommBill[]; more: boolean } | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [open, setOpen] = useState<CommLine | null>(null);
  const key = `${from}|${to}|${branchId}`;

  useEffect(() => {
    let alive = true;
    setError('');
    api
      .rpc<{ rows: CommBill[]; more: boolean }>('ins_commission', { p_from: from, p_to: to, p_branch: branchId })
      .then((res) => {
        if (!alive) return;
        if (res.error || !res.data) throw new Error(res.error?.message || '');
        setData({ key, rows: res.data.rows, more: res.data.more });
      })
      .catch((err) => alive && setError(friendlyErr(err, 'โหลดค่าคอมประกันไม่สำเร็จ')));
    return () => {
      alive = false;
    };
  }, [from, to, branchId, key, refreshKey, retry]);

  const rows = useMemo(() => (data?.key === key ? data.rows : null), [data, key]);
  const lines = useMemo(() => (rows ? commLines(rows, rates) : []), [rows, rates]);
  const tot = commTotals(lines);
  const noRates = rates.def[0] === 0 && rates.def[1] === 0 && Object.keys(rates.co).length === 0;


  const billsOf = (l: CommLine) =>
    (rows || []).filter((b) => Number(b[l.kind]) > 0 && ((l.kind === 'prb' ? b.prb_co : b.ins_co)?.trim() || '') === l.company);

  const exportCsv = () =>
    downloadCsv(
      `siamservice-commission-${from}-${to}.csv`,
      ['บริษัท', 'ประเภท', 'จำนวนฉบับ', 'เบี้ยรวม', 'เบี้ยสุทธิ', 'อัตรา %', 'ค่าคอม'],
      lines.map((l) => [coName(l.company), KIND[l.kind], l.n, l.gross, l.net, l.rate, l.comm]),
    );

  const openBills = open ? billsOf(open) : [];

  return (
    <section className="saas-card no-print overflow-hidden" aria-label="ค่าคอมประกัน">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <ShieldCheck className="h-5 w-5 text-sky-600" />
            ค่าคอมประกัน {label}
          </h2>
          <p className="text-xs text-slate-500">
            {branchName} · คิดจากเบี้ยสุทธิ (เบี้ยรวม ÷ 1.07428) × อัตราของแต่ละบริษัท · ไม่รวมบิลที่ยกเลิก
            {!readOnly && ' · แก้อัตราได้ที่ ตั้งค่าระบบ › ราคาและรายการ'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!lines.length} onClick={exportCsv} className="saas-btn-secondary min-h-[40px] px-3 text-xs">
            <Download className="h-3.5 w-3.5" />
            ไฟล์ Excel
          </button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="saas-empty">
          <p>{error}</p>
          <button type="button" onClick={() => setRetry((n) => n + 1)} className="saas-btn-primary mt-3">
            ลองใหม่
          </button>
        </div>
      ) : !rows ? (
        <p className="saas-empty text-sm">กำลังโหลด...</p>
      ) : (
        <div className="space-y-4 p-4">
          {noRates && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              {readOnly
                ? 'ยังไม่ได้ตั้งอัตราค่าคอม ค่าคอมจึงเป็น 0 เจ้าของร้านตั้งอัตราได้ที่ ตั้งค่าระบบ › ราคาและรายการ'
                : 'ยังไม่ได้ตั้งอัตราค่าคอม ค่าคอมจึงเป็น 0 ตั้ง % ที่ได้จากแต่ละบริษัทได้ที่ ตั้งค่าระบบ › ราคาและรายการ'}
            </p>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              { t: 'ค่าคอม พ.ร.บ.', v: tot.prb.comm, n: `${tot.prb.n} ฉบับ · เบี้ยรวม ${money(tot.prb.gross)}` },
              { t: 'ค่าคอมประกันภาคสมัครใจ', v: tot.ins.comm, n: `${tot.ins.n} ฉบับ · เบี้ยรวม ${money(tot.ins.gross)}` },
              { t: 'รวมค่าคอม', v: tot.comm, n: 'ยอดที่ร้านควรได้รับ' },
            ].map((c) => (
              <div key={c.t} className="saas-stat-card min-w-0">
                <div className="saas-kpi-label">{c.t}</div>
                <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">{money(c.v)}</div>
                <div className="mt-1 text-xs text-slate-500">{c.n}</div>
              </div>
            ))}
          </div>

          {lines.length === 0 ? (
            <p className="saas-empty text-sm">ไม่มีบิลที่ขาย พ.ร.บ. หรือประกันในช่วงนี้</p>
          ) : (
            <table className="saas-table saas-table-stack text-sm">
              <thead>
                <tr>
                  <th>บริษัท</th>
                  <th className="text-right">ฉบับ</th>
                  <th className="text-right">เบี้ยรวม</th>
                  <th className="text-right">เบี้ยสุทธิ</th>
                  <th className="text-right">อัตรา</th>
                  <th className="text-right">ค่าคอม</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={`${l.kind}|${l.company}`}>
                    <td>
                      <button
                        type="button"
                        onClick={() => setOpen(l)}
                        className="min-h-11 text-left font-semibold text-sky-700 underline-offset-2 hover:underline"
                      >
                        {coName(l.company)}
                        <span className="ml-1 text-xs font-normal text-slate-500">{KIND[l.kind]}</span>
                      </button>
                    </td>
                    <td data-label="ฉบับ" className="text-right tabular-nums"><span>{l.n}</span></td>
                    <td data-label="เบี้ยรวม" className="text-right tabular-nums"><span>{money(l.gross)}</span></td>
                    <td data-label="เบี้ยสุทธิ" className="text-right tabular-nums"><span>{money(l.net)}</span></td>
                    <td data-label="อัตรา" className="text-right tabular-nums">
                      <span>
                        {pct(l.rate)}
                        {!l.custom && <span className="ml-1 text-xs text-slate-500">(ค่าเริ่มต้น)</span>}
                      </span>
                    </td>
                    <td data-label="ค่าคอม" className="text-right font-semibold tabular-nums"><span>{money(l.comm)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data?.more && <p className="text-xs text-slate-500">ข้อมูลเกิน 5,000 บิล คิดเฉพาะ 5,000 บิลแรก เลือกช่วงที่สั้นลง</p>}
        </div>
      )}

      <Modal
        open={Boolean(open)}
        onClose={() => setOpen(null)}
        size="lg"
        title={open ? `${coName(open.company)} · ${KIND[open.kind]}` : ''}
        subtitle={open ? `${label} · ${open.n} ฉบับ · อัตรา ${pct(open.rate)} · ค่าคอม ${money(open.comm)} บาท` : undefined}
        footer={
          <button type="button" onClick={() => setOpen(null)} className="saas-btn-primary min-h-[42px]">
            ปิด
          </button>
        }
      >
        <ul className="divide-y divide-slate-200">
          {open &&
            openBills.map((b) => {
              const g = Number(b[open.kind]);
              return (
                <li key={b.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 py-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 [overflow-wrap:anywhere]">
                      บิล {b.no} · {[b.plate, b.name].filter(Boolean).join(' · ')}
                    </p>
                    <p className="text-sm text-slate-600">
                      {formatDateThai(b.at)}
                      {branchId === null ? ` · ${b.br}` : ''} · เบี้ยรวม {money(g)}
                    </p>
                  </div>
                  <p className="whitespace-nowrap text-right font-bold tabular-nums text-slate-900">
                    {money(round2((netOf(g) * rateFor(rates, open.company, open.kind).rate) / 100))}
                  </p>
                </li>
              );
            })}
        </ul>
      </Modal>

    </section>
  );
}
