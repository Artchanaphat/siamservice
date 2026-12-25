import { useEffect, useState } from 'react';
import { AlertTriangle, BadgePercent, Ban, Banknote, Undo2 } from 'lucide-react';
import { api, friendlyErr } from '../lib/api.ts';
import { downloadCsv } from '../lib/csv.ts';
import { formatDateThai, formatDateTimeThai, money, round2 } from '../lib/format.ts';
import { Modal } from './Modal.tsx';

interface AlertRow {
  id: number;
  no?: string;
  br: string;
  at: string;
  amt: number;
  plate?: string | null;
  name?: string | null;
  reason?: string | null;
  who?: string;
  ok_by?: string;
  refunded?: number;
  gross?: number;
  how?: string;
  expected?: number;
  counted?: number;
  ack_note?: string;
}

interface Alerts {
  voids: AlertRow[];
  discounts: AlertRow[];
  refunds: AlertRow[];
  cash: AlertRow[];
}

type Kind = keyof Alerts;

const KINDS: Array<{ key: Kind; label: string; hint: string; icon: typeof Ban }> = [
  { key: 'voids', label: 'ยกเลิกบิล', hint: 'บิลที่อนุมัติยกเลิกแล้ว', icon: Ban },
  { key: 'discounts', label: 'ให้ส่วนลด', hint: 'บิลที่มีส่วนลด', icon: BadgePercent },
  { key: 'refunds', label: 'คืนเงิน', hint: 'คืนเงินบางส่วนให้ลูกค้า', icon: Undo2 },
  { key: 'cash', label: 'เงินสดนับไม่ตรง', hint: 'ปิดยอดแล้วเงินขาดหรือเกิน', icon: Banknote },
];

const sumOf = (k: Kind, rows: AlertRow[]) =>
  round2(rows.reduce((s, r) => s + (k === 'cash' ? Math.abs(Number(r.amt)) : Number(r.amt)), 0));

const car = (r: AlertRow) => [r.plate, r.name].filter(Boolean).join(' · ');

/** รายละเอียดแต่ละแถว: [หัวข้อ, ข้อความรอง, จำนวนเงิน, สีจำนวนเงิน] */
function describe(k: Kind, r: AlertRow): { title: string; sub: string[]; amount: string; tone: string } {
  switch (k) {
    case 'voids':
      return {
        title: `บิล ${r.no ?? ''} · ${car(r)}`,
        sub: [
          `ยกเลิกเมื่อ ${formatDateTimeThai(r.at)}`,
          `เหตุผล: ${r.reason || '–'}`,
          `ขอโดย ${r.who || '–'} · อนุมัติโดย ${r.ok_by || '–'}`,
          Number(r.refunded) > 0 ? `คืนเงินลูกค้า ${money(r.refunded)} บาท` : 'ไม่มีการคืนเงิน',
        ],
        amount: money(r.amt),
        tone: 'text-slate-900',
      };
    case 'discounts': {
      const pct = r.gross ? Math.round((Number(r.amt) / Number(r.gross)) * 100) : 0;
      return {
        title: `บิล ${r.no ?? ''} · ${car(r)}`,
        sub: [
          `เปิดบิลเมื่อ ${formatDateTimeThai(r.at)} โดย ${r.who || '–'}`,
          `ยอดก่อนลด ${money(r.gross)} บาท · ลด ${pct}%`,
        ],
        amount: money(r.amt),
        tone: 'text-slate-900',
      };
    }
    case 'refunds':
      return {
        title: `บิล ${r.no ?? ''} · ${car(r)}`,
        sub: [
          `คืนเมื่อ ${formatDateTimeThai(r.at)} · ${r.how || ''}`,
          `เหตุผล: ${r.reason || '–'}`,
          `ขอโดย ${r.who || '–'} · อนุมัติโดย ${r.ok_by || '–'}`,
        ],
        amount: money(r.amt),
        tone: 'text-slate-900',
      };
    case 'cash': {
      const short = Number(r.amt) < 0;
      return {
        title: `${r.name ?? ''} · ปิดยอดวันที่ ${formatDateThai(r.at)}`,
        sub: [
          `ควรมีเงินสด ${money(r.expected)} · นับได้ ${money(r.counted)}`,
          r.reason ? `หมายเหตุ: ${r.reason}` : '',
          `ปิดยอดโดย ${r.who || '–'}`,
          r.ok_by ? `รับทราบแล้วโดย ${r.ok_by}${r.ack_note ? ` (${r.ack_note})` : ''}` : 'ยังไม่มีผู้รับทราบ',
        ].filter(Boolean),
        amount: `${short ? 'ขาด' : 'เกิน'} ${money(Math.abs(Number(r.amt)))}`,
        tone: short ? 'text-rose-700' : 'text-amber-700',
      };
    }
  }
}

export function MoneyAlerts({
  from,
  to,
  label,
  branchId,
  branchName,
  refreshKey,
}: {
  from: string;
  to: string;
  label: string;
  branchId: number | null;
  branchName: string;
  refreshKey: number;
}) {
  const [data, setData] = useState<{ key: string; alerts: Alerts } | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Kind | null>(null);
  const [retry, setRetry] = useState(0);
  const key = `${from}|${to}|${branchId}`;

  useEffect(() => {
    let alive = true;
    setError('');
    api
      .rpc<Alerts>('money_alerts', { p_from: from, p_to: to, p_branch: branchId })
      .then((res) => {
        if (!alive) return;
        if (res.error || !res.data) throw new Error(res.error?.message || '');
        setData({ key, alerts: res.data });
      })
      .catch((err) => alive && setError(friendlyErr(err, 'โหลดรายการที่ควรตรวจสอบไม่สำเร็จ')));
    return () => {
      alive = false;
    };
  }, [from, to, branchId, key, refreshKey, retry]);

  const alerts = data?.key === key ? data.alerts : null;
  const kind = KINDS.find((k) => k.key === open);
  const rows = alerts && open ? alerts[open] : [];

  const exportCsv = () => {
    if (!open || !kind) return;
    downloadCsv(
      `siamservice-${open}-${from}-${to}.csv`,
      ['สาขา', 'รายการ', 'รายละเอียด', 'จำนวนเงิน'],
      rows.map((r) => {
        const d = describe(open, r);
        return [r.br, d.title, d.sub.join(' / '), Number(r.amt)];
      }),
    );
  };

  return (
    <section className="saas-card no-print overflow-hidden" aria-label="รายการที่ควรตรวจสอบ">
      <div className="border-b border-slate-200 px-4 py-3">
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
          <AlertTriangle className="h-5 w-5 text-amber-600" />
          รายการที่ควรตรวจสอบ {label}
        </h2>
        <p className="text-xs text-slate-500">{branchName} · กดแต่ละช่องเพื่อดูรายการ</p>
      </div>
      {error ? (
        <div role="alert" className="saas-empty">
          <p>{error}</p>
          <button type="button" onClick={() => setRetry((n) => n + 1)} className="saas-btn-primary mt-3">
            ลองใหม่
          </button>
        </div>
      ) : !alerts ? (
        <p className="saas-empty text-sm">กำลังโหลด...</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
          {KINDS.map((k) => {
            const list = alerts[k.key];
            const Icon = k.icon;
            const has = list.length > 0;
            return (
              <button
                key={k.key}
                type="button"
                disabled={!has}
                onClick={() => setOpen(k.key)}
                className={`flex min-h-[84px] items-start gap-3 rounded-lg border p-3 text-left transition-colors ${
                  has ? 'border-amber-200 bg-amber-50 hover:bg-amber-100' : 'cursor-default border-slate-200 bg-white'
                }`}
              >
                <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${has ? 'text-amber-700' : 'text-slate-400'}`} />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-slate-900">{k.label}</span>
                  <span className="block text-lg font-bold tabular-nums text-slate-900">
                    {list.length.toLocaleString('en-US')} รายการ
                  </span>
                  <span className="block text-xs text-slate-600">
                    {has ? `รวม ${money(sumOf(k.key, list))} บาท` : `ไม่มี${k.hint}`}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(open)}
        onClose={() => setOpen(null)}
        size="lg"
        title={kind ? `${kind.label} ${label}` : ''}
        subtitle={`${branchName} · ${rows.length.toLocaleString('en-US')} รายการ${
          open ? ` · รวม ${money(sumOf(open, rows))} บาท` : ''
        }`}
        footer={
          <>
            <button type="button" disabled={!rows.length} onClick={exportCsv} className="saas-btn-secondary min-h-[42px]">
              ไฟล์ Excel
            </button>
            <button type="button" onClick={() => setOpen(null)} className="saas-btn-primary min-h-[42px]">
              ปิด
            </button>
          </>
        }
      >
        <ul className="divide-y divide-slate-200">
          {open &&
            rows.map((r) => {
              const d = describe(open, r);
              return (
                <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 py-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 [overflow-wrap:anywhere]">{d.title}</p>
                    {branchId === null && <p className="text-xs text-slate-500">{r.br}</p>}
                    {d.sub.map((t) => (
                      <p key={t} className="text-sm text-slate-600 [overflow-wrap:anywhere]">
                        {t}
                      </p>
                    ))}
                  </div>
                  <p className={`whitespace-nowrap text-right font-bold tabular-nums ${d.tone}`}>{d.amount}</p>
                </li>
              );
            })}
        </ul>
        {rows.length >= 500 && <p className="mt-2 text-xs text-slate-500">แสดง 500 รายการแรก</p>}
      </Modal>
    </section>
  );
}
