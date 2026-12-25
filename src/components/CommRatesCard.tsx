import { useEffect, useMemo, useState } from 'react';
import { Percent } from 'lucide-react';
import { api, friendlyErr } from '../lib/api.ts';
import { normRates, type CommBill, type CommRates } from '../lib/commission.ts';

type Row = { name: string; prb: string; ins: string };

const bkkToday = () => new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
const yearAgo = () => new Date(Date.now() + 7 * 36e5 - 365 * 864e5).toISOString().slice(0, 10);

/** ตั้งค่าระบบ › ราคา: อัตราค่าคอมประกัน (%) ของแต่ละบริษัท (ย้ายมาจากหน้ารายงาน ให้ตั้งค่าอยู่ที่เดียว) */
export function CommRatesCard({
  rates: rawRates,
  onSave,
  onNotify,
}: {
  rates: unknown;
  onSave: (next: CommRates) => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const rates = useMemo(() => normRates(rawRates), [rawRates]);
  const [names, setNames] = useState<string[] | null>(null);
  const [def, setDef] = useState<[string, string]>(['', '']);
  const [rows, setRows] = useState<Row[]>([]);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);

  // ชื่อบริษัท: ที่ตั้งอัตราไว้แล้ว + ที่ขายจริงในบิล 1 ปีล่าสุด
  useEffect(() => {
    let alive = true;
    void api
      .rpc<{ rows: CommBill[] }>('ins_commission', { p_from: yearAgo(), p_to: bkkToday(), p_branch: null })
      .then((res) => {
        if (!alive) return;
        const s = new Set<string>();
        for (const b of res.data?.rows || []) {
          if (Number(b.prb) > 0 && b.prb_co?.trim()) s.add(b.prb_co.trim());
          if (Number(b.ins) > 0 && b.ins_co?.trim()) s.add(b.ins_co.trim());
        }
        setNames([...s]);
      });
    return () => {
      alive = false;
    };
  }, []);

  // ค่าในฟอร์มตามอัตราที่บันทึกไว้ (โหลดใหม่หลังบันทึก)
  useEffect(() => {
    const s = (v: number | null | undefined) => (v == null ? '' : String(v));
    setDef([s(rates.def[0] || null), s(rates.def[1] || null)]);
    const all = new Set<string>([...Object.keys(rates.co), ...(names || [])]);
    setRows(
      [...all]
        .sort((a, b) => a.localeCompare(b, 'th'))
        .map((name) => ({ name, prb: s(rates.co[name]?.[0]), ins: s(rates.co[name]?.[1]) })),
    );
  }, [rates, names]);

  const save = async () => {
    setErr('');
    const parse = (v: string, blank: number | null) => {
      const t = v.trim();
      if (!t) return blank;
      const n = Number(t);
      return Number.isFinite(n) && n >= 0 && n <= 100 ? n : NaN;
    };
    const d: [number, number] = [parse(def[0], 0)!, parse(def[1], 0)!];
    if (d.some((x) => Number.isNaN(x))) return setErr('อัตราเริ่มต้นต้องเป็นตัวเลข 0–100');
    const co: CommRates['co'] = {};
    for (const c of rows) {
      const v: [number | null, number | null] = [parse(c.prb, null), parse(c.ins, null)];
      if (v.some((x) => Number.isNaN(x))) return setErr(`อัตราของ ${c.name} ต้องเป็นตัวเลข 0–100`);
      if (v[0] != null || v[1] != null) co[c.name] = v;
    }
    setSaving(true);
    try {
      await onSave({ basis: 'net', def: d, co });
      onNotify('บันทึกอัตราค่าคอมเรียบร้อย', 'success');
    } catch (e) {
      setErr(friendlyErr(e, 'บันทึกอัตราค่าคอมไม่สำเร็จ'));
    } finally {
      setSaving(false);
    }
  };

  const grid = 'grid grid-cols-[minmax(0,1fr)_5.5rem_5.5rem] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_8rem]';

  return (
    <section className="saas-card overflow-hidden" aria-label="อัตราค่าคอมประกัน">
      <div className="saas-section-header">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <Percent className="h-5 w-5 text-sky-600" />
            อัตราค่าคอมประกัน (%)
          </h2>
          <p className="text-xs text-slate-500">
            % ที่ร้านได้จากแต่ละบริษัท คิดจากเบี้ยสุทธิ บริษัทที่เว้นว่างจะใช้อัตราเริ่มต้น · ยอดค่าคอมดูได้ที่หน้ารายงาน
          </p>
        </div>
      </div>
      <div className="space-y-3 p-4 text-sm sm:p-5">
        {err && (
          <p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-700">
            {err}
          </p>
        )}
        <div className={`${grid} font-semibold text-slate-600`}>
          <span>บริษัท</span>
          <span className="text-right">พ.ร.บ. %</span>
          <span className="text-right">ประกัน %</span>
        </div>
        <div className={`${grid} rounded-lg bg-slate-50 p-2 font-semibold`}>
          <span className="min-w-0">อัตราเริ่มต้น (ทุกบริษัท)</span>
          {([0, 1] as const).map((j) => (
            <input
              key={j}
              inputMode="decimal"
              aria-label={`อัตราเริ่มต้น ${j === 0 ? 'พ.ร.บ.' : 'ประกัน'} %`}
              value={def[j]}
              placeholder="0"
              onChange={(e) => setDef((d) => (j === 0 ? [e.target.value, d[1]] : [d[0], e.target.value]))}
              className="saas-input h-11 text-right tabular-nums"
            />
          ))}
        </div>
        {rows.map((c, i) => (
          <div key={c.name} className={`${grid} px-2`}>
            <span className="min-w-0 [overflow-wrap:anywhere]">{c.name}</span>
            {(['prb', 'ins'] as const).map((k, j) => (
              <input
                key={k}
                inputMode="decimal"
                aria-label={`${c.name} ${k === 'prb' ? 'พ.ร.บ.' : 'ประกัน'} %`}
                value={c[k]}
                placeholder={def[j] || '0'}
                onChange={(e) => setRows((rs) => rs.map((x, xi) => (xi === i ? { ...x, [k]: e.target.value } : x)))}
                className="saas-input h-11 text-right tabular-nums"
              />
            ))}
          </div>
        ))}
        {names !== null && rows.length === 0 && (
          <p className="text-slate-500">ยังไม่มีบิลที่ขาย พ.ร.บ. หรือประกัน ตั้งเฉพาะอัตราเริ่มต้นได้ ชื่อบริษัทจะขึ้นเองเมื่อมีบิล</p>
        )}
        <div className="flex justify-end pt-1">
          <button type="button" disabled={saving} onClick={() => void save()} className="saas-btn-primary min-h-[44px]">
            {saving ? 'กำลังบันทึก...' : 'บันทึกอัตราค่าคอม'}
          </button>
        </div>
      </div>
    </section>
  );
}
