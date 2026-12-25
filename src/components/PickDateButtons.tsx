import { TH_DAYS, formatDateThai, toIsoDate } from '../lib/format.ts';
import { ThaiDateInput } from './ThaiDateInput.tsx';

/** วันนัดรับเอกสาร: ปุ่มวันที่ใช้บ่อย + ช่องเลือกวันอื่น (ใช้ทั้งหน้าเปิดบิลและหน้าแก้บิล) */
export function PickDateButtons({
  id,
  value,
  onChange,
  defaultDays,
}: {
  id: string;
  value: string;
  onChange: (iso: string) => void;
  defaultDays: number;
}) {
  const at = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return { iso: toIsoDate(d), sub: `${TH_DAYS[d.getDay()]} ${formatDateThai(d)}` };
  };
  const days = [...new Set([0, 1, 3, Math.max(0, defaultDays || 3), 7])].sort((a, z) => a - z);
  const choices = [
    ...days.map((n) => ({ label: n === 0 ? 'วันนี้' : n === 1 ? 'พรุ่งนี้' : `อีก ${n} วัน`, ...at(n) })),
    { label: 'ไม่นัดรับ', iso: '', sub: '' },
  ];
  return (
    <div>
      <span className="saas-label" id={id}>
        วันนัดรับเอกสาร
      </span>
      <div className="flex flex-wrap gap-2" role="group" aria-labelledby={id}>
        {choices.map((c) => {
          const on = value === c.iso;
          return (
            <button
              key={c.label}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(c.iso)}
              className={`flex min-h-[48px] flex-col items-start justify-center rounded-lg border px-3 py-1 text-left text-sm ${
                on ? 'border-sky-500 bg-sky-50 font-semibold text-sky-800' : 'border-slate-200 bg-white text-slate-700 hover:border-sky-300'
              }`}
            >
              <span>{c.label}</span>
              {c.iso && <span className="text-xs font-normal text-slate-500">{c.sub}</span>}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600">
        <span>หรือเลือกวันอื่น</span>
        <ThaiDateInput value={value} onChange={onChange} clearable />
      </div>
    </div>
  );
}
