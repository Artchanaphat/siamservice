import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { TH_MONTHS_SHORT, toIsoDate } from '../lib/format.ts';

export interface ThaiDateInputProps {
  value: string; // ISO 'YYYY-MM-DD' or ''
  onChange: (iso: string) => void;
  id?: string;
  disabled?: boolean;
  minYearBE?: number; // default 2490
  maxYearBE?: number; // default currentYearBE + 10
  showToday?: boolean;
  clearable?: boolean;
  className?: string;
}

function parseIsoParts(iso: string): { day: string; month: string; yearBE: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  if (!m) return { day: '', month: '', yearBE: '' };
  const yAD = Number(m[1]);
  const mon = Number(m[2]);
  const day = Number(m[3]);
  if (!yAD || mon < 1 || mon > 12 || day < 1 || day > 31) {
    return { day: '', month: '', yearBE: '' };
  }
  return {
    day: String(day),
    month: String(mon),
    yearBE: String(yAD + 543),
  };
}

function maxDaysInMonth(yearBE: number, month: number): number {
  if (!month || month < 1 || month > 12) return 31;
  const yAD = yearBE ? yearBE - 543 : 2024; // leap-year safe fallback when year not picked yet
  return new Date(yAD, month, 0).getDate();
}

export function ThaiDateInput({
  value,
  onChange,
  id,
  disabled = false,
  minYearBE = 2490,
  maxYearBE,
  showToday = false,
  clearable = false,
  className = '',
}: ThaiDateInputProps) {
  const currentYearBE = new Date().getFullYear() + 543;
  const resolvedMaxYear = maxYearBE ?? currentYearBE + 10;

  const parsed = useMemo(() => parseIsoParts(value), [value]);
  const [day, setDay] = useState(parsed.day);
  const [month, setMonth] = useState(parsed.month);
  const [yearBE, setYearBE] = useState(parsed.yearBE);

  useEffect(() => {
    setDay(parsed.day);
    setMonth(parsed.month);
    setYearBE(parsed.yearBE);
  }, [parsed.day, parsed.month, parsed.yearBE]);

  const years = useMemo(() => {
    const start = Math.max(resolvedMaxYear, Number(yearBE) || 0);
    const end = Math.min(minYearBE, Number(yearBE) || minYearBE);
    const list: number[] = [];
    for (let y = start; y >= end; y--) list.push(y);
    return list;
  }, [minYearBE, resolvedMaxYear, yearBE]);

  const maxDay = useMemo(
    () => maxDaysInMonth(Number(yearBE) || 0, Number(month) || 0),
    [yearBE, month],
  );

  const days = useMemo(() => {
    const list: number[] = [];
    for (let d = 1; d <= maxDay; d++) list.push(d);
    return list;
  }, [maxDay]);

  const commit = (nextDay: string, nextMonth: string, nextYearBE: string) => {
    const dNum = Number(nextDay);
    const mNum = Number(nextMonth);
    const yBENum = Number(nextYearBE);
    const clampedDay =
      dNum && mNum ? Math.min(dNum, maxDaysInMonth(yBENum, mNum)) : dNum;
    const finalDayStr = clampedDay ? String(clampedDay) : '';

    setDay(finalDayStr);
    setMonth(nextMonth);
    setYearBE(nextYearBE);

    if (clampedDay && mNum && yBENum) {
      const yAD = yBENum - 543;
      const iso = `${String(yAD).padStart(4, '0')}-${String(mNum).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
      onChange(iso);
    } else if (!finalDayStr && !nextMonth && !nextYearBE) {
      onChange('');
    }
  };

  const handleToday = () => {
    onChange(toIsoDate(new Date()));
  };

  const handleClear = () => {
    setDay('');
    setMonth('');
    setYearBE('');
    onChange('');
  };

  const selectCls =
    'h-full min-w-0 cursor-pointer appearance-none bg-transparent text-xs font-medium text-slate-900 focus:outline-none disabled:cursor-not-allowed disabled:text-slate-400 tabular-nums sm:text-sm';

  return (
    <div
      className={`inline-flex h-10 max-w-full items-center rounded-lg border border-slate-300/90 bg-white px-2 transition-colors hover:border-slate-400/90 focus-within:border-[#0284C7] focus-within:ring-2 focus-within:ring-[#0284C7]/20 ${
        disabled ? 'bg-slate-50 opacity-75' : ''
      } ${className}`}
    >
      <select
        id={id}
        disabled={disabled}
        aria-label="วัน"
        value={day}
        onChange={(e) => commit(e.target.value, month, yearBE)}
        style={{ WebkitAppearance: 'none', MozAppearance: 'none', appearance: 'none' }}
        className={`${selectCls} w-11 text-center`}
      >
        <option value="">วัน</option>
        {days.map((d) => (
          <option key={d} value={String(d)}>
            {d}
          </option>
        ))}
      </select>

      <span className="px-0.5 text-xs text-slate-300 select-none">/</span>

      <select
        disabled={disabled}
        aria-label="เดือน"
        value={month}
        onChange={(e) => commit(day, e.target.value, yearBE)}
        style={{ WebkitAppearance: 'none', MozAppearance: 'none', appearance: 'none' }}
        className={`${selectCls} w-[4.25rem] text-center`}
      >
        <option value="">เดือน</option>
        {TH_MONTHS_SHORT.map((label, i) => (
          <option key={label} value={String(i + 1)}>
            {label}
          </option>
        ))}
      </select>

      <span className="px-0.5 text-xs text-slate-300 select-none">/</span>

      <select
        disabled={disabled}
        aria-label="ปี พ.ศ."
        value={yearBE}
        onChange={(e) => commit(day, month, e.target.value)}
        style={{ WebkitAppearance: 'none', MozAppearance: 'none', appearance: 'none' }}
        className={`${selectCls} w-[4rem] text-center`}
      >
        <option value="">พ.ศ.</option>
        {years.map((y) => (
          <option key={y} value={String(y)}>
            {y}
          </option>
        ))}
      </select>

      {showToday && !disabled && (
        <button
          type="button"
          onClick={handleToday}
          className="ml-1 shrink-0 rounded-md border border-sky-200/80 bg-sky-50/80 px-2.5 py-1.5 text-[13px] font-semibold text-[#0369A1] transition-colors hover:bg-sky-100"
        >
          วันนี้
        </button>
      )}

      {clearable && !disabled && (value || day || month || yearBE) && (
        <button
          type="button"
          onClick={handleClear}
          aria-label="ล้างวันที่"
          className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
