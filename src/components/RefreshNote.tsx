import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';

const hm = (d: Date) => d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });

/**
 * ระบบอัปเดตเองทุก 15 วินาที จึงไม่ต้องมีปุ่มรีเฟรชใหญ่ทุกหน้า
 * แสดงเวลาที่อัปเดตล่าสุดแบบเบาๆ กดแล้วอัปเดตทันทีได้ถ้าต้องการ
 */
export function RefreshNote({ busy, onRefresh, className = '' }: { busy: boolean; onRefresh: () => void; className?: string }) {
  const [at, setAt] = useState(() => new Date());
  useEffect(() => {
    if (!busy) setAt(new Date());
  }, [busy]);
  return (
    <button
      type="button"
      onClick={onRefresh}
      disabled={busy}
      aria-label="อัปเดตข้อมูลตอนนี้"
      title="ระบบอัปเดตเองทุก 15 วินาที กดเพื่ออัปเดตทันที"
      className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:cursor-default ${className}`}
    >
      <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
      <span className="whitespace-nowrap tabular-nums">{busy ? 'กำลังอัปเดต...' : `อัปเดต ${hm(at)} น.`}</span>
    </button>
  );
}
