import { BarChart3, BookOpen } from 'lucide-react';
import type { NavPage } from '../lib/types.ts';

/** เมนู "บัญชีและรายงาน": สลับหน้าบัญชีรายเดือนกับรายงานรายวัน/เดือน/ปี */
export function AcctTabs({ active, onChange }: { active: 'books' | 'report'; onChange: (p: NavPage) => void }) {
  const tabs = [
    { key: 'books' as const, label: 'บัญชีรายเดือน', icon: BookOpen },
    { key: 'report' as const, label: 'รายงานรายวัน / เดือน / ปี', icon: BarChart3 },
  ];
  return (
    <div className="saas-tabs no-print flex-wrap" role="tablist" aria-label="บัญชีและรายงาน">
      {tabs.map((t) => {
        const on = active === t.key;
        const Icon = t.icon;
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(t.key)}
            className={`saas-tab px-3 py-2 sm:text-sm ${on ? 'saas-tab-active' : ''}`}
          >
            <Icon className={`h-4 w-4 ${on ? 'text-sky-600' : 'text-slate-400'}`} />
            <span>{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}
