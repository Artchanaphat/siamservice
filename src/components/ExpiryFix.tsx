import { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { api, clearQueryCache, friendlyErr } from '../lib/api.ts';
import { formatDateThai } from '../lib/format.ts';

interface Fix {
  id: number;
  plate: string;
  tax?: [string | null, string];
  prb?: [string | null, string];
}

const dt = (d: string | null) => (d ? formatDateThai(d) : 'ไม่มี');

/** เจ้าของ: รถที่ต่อภาษี/พ.ร.บ. ไปแล้ว แต่วันหมดอายุยังเป็นวันเดิม (บิลก่อนระบบเลื่อนวันให้เอง) */
export function ExpiryFix({ onNotify }: { onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void }) {
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<{ n: number; list: Fix[] } | null>(null);
  const [armed, setArmed] = useState(false);

  const check = async () => {
    setBusy(true);
    setArmed(false);
    const r = await api.rpc<{ n: number; list: Fix[] }>('fix_expiry', { p_apply: false });
    setBusy(false);
    if (r.error) return onNotify(friendlyErr(r.error), 'error');
    setFound(r.data);
  };

  const apply = async () => {
    if (!armed) return setArmed(true);
    setBusy(true);
    const r = await api.rpc<{ n: number }>('fix_expiry', { p_apply: true });
    setBusy(false);
    setArmed(false);
    if (r.error) return onNotify(friendlyErr(r.error), 'error');
    clearQueryCache();
    onNotify(`เลื่อนวันหมดอายุแล้ว ${r.data?.n ?? 0} คัน`, 'success');
    setFound({ n: 0, list: [] });
  };

  return (
    <div className="saas-card space-y-3 p-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <CalendarClock className="h-5 w-5 text-sky-600" />
            เลื่อนวันหมดอายุภาษี / พ.ร.บ. ตามบิลเดิม
          </h2>
          <p className="text-sm text-slate-600">
            รถที่ต่อภาษีหรือ พ.ร.บ. ก่อนระบบเลื่อนวันให้เอง ยังเก็บวันเดิมไว้ จึงยังขึ้นในรายการแจ้งเตือนและส่ง SMS
            กดตรวจก่อน ระบบจะแสดงรายการให้ดูก่อนเปลี่ยน
          </p>
        </div>
        <button type="button" disabled={busy} onClick={() => void check()} className="saas-btn-secondary shrink-0">
          {busy && !found ? 'กำลังตรวจ...' : 'ตรวจหารถที่ต้องเลื่อน'}
        </button>
      </div>

      {found && found.n === 0 && (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">
          ไม่มีรถที่ต้องเลื่อนวันหมดอายุ
        </p>
      )}

      {found && found.n > 0 && (
        <>
          <div className="overflow-hidden rounded-lg border border-slate-200">
            <div className="bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800">
              พบ {found.n} คัน{found.n > found.list.length ? ` (แสดง ${found.list.length} คันแรก)` : ''}
            </div>
            <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto text-sm">
              {found.list.map((f) => (
                <li key={f.id} className="px-3 py-2">
                  <div className="font-semibold text-slate-900">{f.plate}</div>
                  {f.tax && (
                    <div className="text-slate-600">
                      ภาษี: {dt(f.tax[0])} → <span className="font-semibold text-slate-900">{dt(f.tax[1])}</span>
                    </div>
                  )}
                  {f.prb && (
                    <div className="text-slate-600">
                      พ.ร.บ.: {dt(f.prb[0])} → <span className="font-semibold text-slate-900">{dt(f.prb[1])}</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {armed && <span className="text-sm font-medium text-amber-800">กดอีกครั้งเพื่อยืนยัน</span>}
            <button type="button" disabled={busy} onClick={() => void apply()} className="saas-btn-primary">
              {busy ? 'กำลังบันทึก...' : armed ? `ยืนยันเลื่อนวัน ${found.n} คัน` : `เลื่อนวันหมดอายุ ${found.n} คัน`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
