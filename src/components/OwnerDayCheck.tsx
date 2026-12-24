import { useState } from 'react';
import { Check, FileText, X } from 'lucide-react';
import type { BillFile } from '../lib/types.ts';
import { api, friendlyErr } from '../lib/api.ts';
import { formatDateThai, formatDateTimeThai, money, toIsoDate } from '../lib/format.ts';
import {
  ackState,
  checkDay,
  drawerRows,
  type CloseRow,
  type DrawerRow,
  type LiveRow,
} from '../lib/owner-check.ts';

export interface PendingTransfer {
  id: number;
  bill_id: number;
  bill_no: string;
  plate: string | null;
  name: string | null;
  amt: number;
  by: string;
  at: string;
  note: string;
  files: number;
}

export interface OwnerDayCheckProps {
  branch: { id: number; code: string; name: string };
  day: string;
  rows: CloseRow[];
  live?: LiveRow[];
  ack: { by: string; note: string; at: string } | null;
  transfers: PendingTransfer[];
  /** วันก่อนหน้าที่มีเงินเข้าแต่ยังไม่มีใครปิดยอด */
  unclosed: string[];
  onPickDay: (iso: string) => void;
  onChanged: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const STATUS: Record<DrawerRow['status'], { label: string; tone: string }> = {
  open: { label: 'ยังไม่ปิดยอด', tone: 'saas-badge-amber' },
  changed: { label: 'ยอดเปลี่ยนหลังปิด', tone: 'saas-badge-amber' },
  uncounted: { label: 'ยังไม่ได้นับเงิน', tone: 'saas-badge-amber' },
  short: { label: 'เงินขาด', tone: 'saas-badge-rose' },
  over: { label: 'เงินเกิน', tone: 'saas-badge-sky' },
  ok: { label: 'ตรง', tone: 'saas-badge-emerald' },
};

function diffText(r: DrawerRow): string {
  if (r.status === 'open' || r.status === 'changed' || r.diff === null) return '–';
  if (r.status === 'ok') return '0.00';
  return `${r.diff > 0 ? '+' : '-'}${money(Math.abs(r.diff))}`;
}

/** ตรวจเงินของหนึ่งสาขาในหนึ่งวัน: ลิ้นชักรายคน เงินโอนรอตรวจ และปุ่มรับรอง */
export function OwnerDayCheck({
  branch,
  day,
  rows: closes,
  live,
  ack,
  transfers,
  unclosed,
  onPickDay,
  onChanged,
  onNotify,
}: OwnerDayCheckProps) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [slips, setSlips] = useState<Record<number, BillFile[]>>({});

  const rows = drawerRows(closes, live);
  const pendingToday = transfers.filter((t) => toIsoDate(new Date(t.at)) === day).length;
  const sum = checkDay(rows, pendingToday);
  const state = ackState(ack, rows);
  const otherDays = unclosed.filter((d) => d !== day);

  const run = async (
    key: string,
    call: () => Promise<{ error: { message: string } | null }>,
    ok: string,
    failMsg: string,
  ) => {
    setBusy(key);
    try {
      const res = await call();
      if (res.error) throw new Error(res.error.message);
      onNotify(ok, 'success');
      onChanged();
      return true;
    } catch (err) {
      onNotify(friendlyErr(err, failMsg), 'error');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const handleAck = async () => {
    const done = await run(
      'ack',
      () => api.rpc('ack_close', { p_branch: branch.id, p_day: day, p_note: note.trim() }),
      `รับรองยอดสาขา ${branch.name} แล้ว`,
      'รับรองยอดไม่สำเร็จ',
    );
    if (done) setNote('');
  };

  const handleReject = async (id: number) => {
    if (!reason.trim()) {
      onNotify('กรุณาระบุเหตุผลที่ไม่รับยอดโอน', 'error');
      document.getElementById(`reject-${id}`)?.focus();
      return;
    }
    const done = await run(
      `t${id}`,
      () => api.bills.rejectPayment(id, reason.trim()),
      'บันทึกว่าเงินไม่เข้าแล้ว',
      'บันทึกไม่สำเร็จ',
    );
    if (done) {
      setRejectId(null);
      setReason('');
    }
  };

  const toggleSlips = async (t: PendingTransfer) => {
    if (slips[t.id]) {
      setSlips(({ [t.id]: _closed, ...rest }) => rest);
      return;
    }
    setBusy(`s${t.id}`);
    try {
      const res = await api.from<BillFile>('bill_files').select('*').eq('bill_id', t.bill_id);
      if (res.error) throw new Error(res.error.message);
      const files = res.data || [];
      const signed = await api.files.signMany('bill-files', files.map((f) => f.path));
      if (signed.error) throw new Error(signed.error.message);
      const urls = new Map((signed.data || []).map((s) => [s.path, s.signedUrl]));
      setSlips((cur) => ({
        ...cur,
        [t.id]: files.map((f) => ({ ...f, url: urls.get(f.path) || '' })),
      }));
    } catch (err) {
      onNotify(friendlyErr(err, 'เปิดไฟล์แนบไม่สำเร็จ'), 'error');
    } finally {
      setBusy(null);
    }
  };

  const headline =
    rows.length === 0
      ? { text: 'ไม่มีรายการเงิน', tone: 'saas-badge-slate' }
      : state === 'done'
        ? { text: 'รับรองแล้ว', tone: 'saas-badge-emerald' }
        : state === 'stale'
          ? { text: 'ยอดเปลี่ยนหลังรับรอง', tone: 'saas-badge-amber' }
          : sum.canAck
            ? { text: 'รอรับรอง', tone: 'saas-badge-sky' }
            : { text: 'ยังรับรองไม่ได้', tone: 'saas-badge-amber' };

  return (
    <section className="saas-card overflow-hidden" aria-label={`ตรวจเงินสาขา ${branch.name}`}>
      <div className="saas-section-header">
        <div>
          <h3 className="text-base font-bold text-slate-900">
            สาขา {branch.name} ({branch.code})
          </h3>
          {(sum.short > 0 || sum.over > 0) && (
            <p className="mt-0.5 flex flex-wrap gap-x-4 text-sm font-semibold tabular-nums">
              {sum.short > 0 && (
                <span className="text-rose-700">เงินขาดรวม {money(sum.short)} บาท</span>
              )}
              {sum.over > 0 && (
                <span className="text-sky-700">เงินเกินรวม {money(sum.over)} บาท</span>
              )}
            </p>
          )}
        </div>
        <span className={`saas-badge ${headline.tone}`}>{headline.text}</span>
      </div>

      {otherDays.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          <span>วันที่ยังไม่มีใครปิดยอด:</span>
          {otherDays.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => onPickDay(d)}
              className="saas-btn-secondary"
            >
              ดูวันที่ {formatDateThai(d)}
            </button>
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-600">
          วันที่ {formatDateThai(day)} ไม่มีเงินเข้าออกและไม่มีการปิดยอด
        </p>
      ) : (
        <table className="saas-table saas-table-stack md:table-fixed md:[&_td:first-child]:pl-5 md:[&_th:first-child]:pl-5">
          <thead>
            <tr>
              <th className="md:w-[34%]">พนักงาน</th>
              <th className="text-right">เงินสดที่ควรมี</th>
              <th className="text-right">นับได้จริง</th>
              <th className="text-right">ขาด / เกิน</th>
              <th>ผล</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.staff}>
                <td className="text-sm font-semibold text-slate-900">
                  {r.staff}
                  {r.note && (
                    <div className="mt-0.5 text-sm font-normal text-slate-600">
                      หมายเหตุ: {r.note}
                    </div>
                  )}
                </td>
                <td data-label="ควรมี" className="text-right text-sm tabular-nums">
                  <span>
                    {money(r.expected)}
                    {r.status === 'open' && (
                      <span className="block text-xs text-slate-600">ยังไม่รวมเงินทอน</span>
                    )}
                  </span>
                </td>
                <td data-label="นับได้" className="text-right text-sm tabular-nums">
                  <span>{r.counted === null ? '–' : money(r.counted)}</span>
                </td>
                <td
                  data-label="ขาด / เกิน"
                  className={`text-right text-sm font-bold tabular-nums ${
                    r.status === 'short'
                      ? 'text-rose-700'
                      : r.status === 'over'
                        ? 'text-sky-700'
                        : 'text-slate-900'
                  }`}
                >
                  <span>{diffText(r)}</span>
                </td>
                <td data-label="ผล">
                  <span className={`saas-badge ${STATUS[r.status].tone}`}>
                    {STATUS[r.status].label}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {transfers.length > 0 && (
        <div className="border-t border-slate-200">
          <h4 className="px-5 pt-4 pb-1 text-sm font-bold text-slate-900">
            เงินโอนรอตรวจ {transfers.length} รายการ
          </h4>
          <ul className="divide-y divide-slate-100">
            {transfers.map((t) => (
              <li key={t.id} className="px-5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 text-sm">
                    <div className="font-bold text-slate-900 tabular-nums">{money(t.amt)} บาท</div>
                    <div className="text-slate-600 [overflow-wrap:anywhere]">
                      {[t.plate, t.name, `บิล ${t.bill_no}`].filter(Boolean).join(' · ')}
                    </div>
                    <div className="text-slate-600">
                      รับโดย {t.by || 'ไม่ระบุ'} · {formatDateTimeThai(t.at)}
                      {t.note ? ` · ${t.note}` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {t.files > 0 && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        aria-expanded={Boolean(slips[t.id])}
                        onClick={() => void toggleSlips(t)}
                        className="saas-btn-secondary"
                      >
                        <FileText className="h-4 w-4" />
                        {slips[t.id] ? 'ซ่อนไฟล์แนบ' : `ดูไฟล์แนบ (${t.files})`}
                      </button>
                    )}
                    {rejectId !== t.id && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => {
                          setRejectId(t.id);
                          setReason('');
                        }}
                        className="saas-btn-secondary"
                      >
                        <X className="h-4 w-4" />
                        เงินไม่เข้า
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          `t${t.id}`,
                          () => api.bills.verifyPayment(t.id),
                          `ยืนยันเงินโอน ${money(t.amt)} บาทแล้ว`,
                          'ยืนยันเงินโอนไม่สำเร็จ',
                        )
                      }
                      className="saas-btn-success"
                    >
                      <Check className="h-4 w-4" />
                      เงินเข้าแล้ว
                    </button>
                  </div>
                </div>

                {slips[t.id] && (
                  <div className="mt-3 flex flex-wrap gap-3">
                    {slips[t.id].map((f) => (
                      <a
                        key={f.id}
                        href={f.url}
                        target="_blank"
                        rel="noreferrer"
                        className="block rounded-lg border border-slate-200 p-2 text-sm text-sky-700 underline-offset-2 hover:underline"
                      >
                        {f.kind === 'image' ? (
                          <img
                            src={f.url}
                            alt={f.file_name || 'ไฟล์แนบ'}
                            className="max-h-72 max-w-full object-contain"
                          />
                        ) : (
                          f.file_name || 'เปิดไฟล์ PDF'
                        )}
                      </a>
                    ))}
                  </div>
                )}

                {rejectId === t.id && (
                  <div className="mt-3 flex flex-wrap items-end gap-2">
                    <div className="min-w-0 flex-1 basis-60">
                      <label htmlFor={`reject-${t.id}`} className="saas-label">
                        เหตุผลที่ไม่รับยอดโอน
                      </label>
                      <input
                        id={`reject-${t.id}`}
                        type="text"
                        autoFocus
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        className="saas-input"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setRejectId(null)}
                      className="saas-btn-secondary"
                    >
                      ยกเลิก
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleReject(t.id)}
                      className="saas-btn-danger"
                    >
                      บันทึกว่าเงินไม่เข้า
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {rows.length > 0 && (
        <div className="border-t border-slate-200 bg-slate-50 px-5 py-4">
          {ack && (
            <p className="text-sm text-slate-700">
              {ack.by} รับรองเมื่อ {formatDateTimeThai(ack.at)}
              {ack.note ? ` · หมายเหตุ: ${ack.note}` : ''}
              {state === 'stale' ? ' แต่ยอดเปลี่ยนหลังจากนั้น กรุณาตรวจอีกครั้ง' : ''}
            </p>
          )}
          {!sum.canAck && (
            <div className={`text-sm text-slate-800 ${ack ? 'mt-2' : ''}`}>
              <p className="font-semibold">ต้องทำให้ครบก่อนรับรองยอด</p>
              <ul className="mt-1 list-disc pl-5">
                {sum.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          )}
          {sum.canAck && state !== 'done' && (
            <div className={`flex flex-wrap items-end gap-3 ${ack ? 'mt-3' : ''}`}>
              <div className="min-w-0 flex-1 basis-60">
                <label htmlFor={`ack-note-${branch.id}`} className="saas-label">
                  หมายเหตุ (ไม่บังคับ)
                </label>
                <input
                  id={`ack-note-${branch.id}`}
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="saas-input"
                />
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleAck()}
                className="saas-btn-success w-full sm:w-auto"
              >
                <Check className="h-4 w-4" />
                {busy === 'ack'
                  ? 'กำลังบันทึก...'
                  : sum.short > 0
                    ? `รับรองยอด (ขาด ${money(sum.short)} บาท)`
                    : 'รับรองยอดถูกต้อง'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
