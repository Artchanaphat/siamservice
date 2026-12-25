/** เงินทอนตั้งต้นที่ใช้ครั้งล่าสุดของพนักงานแต่ละคน ให้ไม่ต้องพิมพ์ใหม่ทุกวัน */
export function lastFloats(
  rows: Array<{ staff_name: string; close_date: string; float_cash: number }>,
): Map<string, { amount: number; date: string }> {
  const out = new Map<string, { amount: number; date: string }>();
  for (const r of rows) {
    const cur = out.get(r.staff_name);
    if (!cur || r.close_date > cur.date) {
      out.set(r.staff_name, { amount: Number(r.float_cash) || 0, date: r.close_date });
    }
  }
  return out;
}

/** ลิ้นชักที่ควรมีเงินสดต้องกรอกยอดที่นับได้ก่อน (กรอก 0 ได้) */
export function needsCount(expectedCash: number, counted: string): boolean {
  return Math.abs(expectedCash) > 0.004 && counted.trim() === '';
}

/** มีเงินสดเข้าหรือออกหลังปิดยอดไปแล้ว ยอดที่นับไว้จึงเทียบกับยอดปัจจุบันไม่ได้ */
export function closeChanged(
  closed: { cash: number; cash_out: number },
  cashNow: number,
  outNow: number,
): boolean {
  return (
    Math.abs((Number(closed.cash) || 0) - cashNow) > 0.004 ||
    Math.abs((Number(closed.cash_out) || 0) - outNow) > 0.004
  );
}

/** แยกคิวเป็นคันที่ต้องทำต่อ กับคันที่ตรวจเสร็จแล้ว */
export function splitQueue<
  T extends { status: string; created_at: string; finished_at?: string | null },
>(items: T[]): { active: T[]; done: T[] } {
  const time = (s?: string | null) => (s ? new Date(s).getTime() : 0);
  const isDone = (q: T) => q.status === 'pass' || q.status === 'fail';
  return {
    active: items
      .filter((q) => !isDone(q))
      .sort(
        (a, b) =>
          Number(b.status === 'check') - Number(a.status === 'check') ||
          time(a.created_at) - time(b.created_at),
      ),
    done: items
      .filter(isDone)
      .sort((a, b) => time(b.finished_at || b.created_at) - time(a.finished_at || a.created_at)),
  };
}

/** สาขานี้เปิดใช้คิวตรวจสภาพหรือไม่ (ดูทุกสาขา = ปิดเมื่อปิดครบทุกสาขา) */
export function queueOn(
  off: number[] | undefined,
  branchId: number | null,
  allBranchIds: number[],
): boolean {
  const closed = new Set(off || []);
  if (branchId !== null) return !closed.has(branchId);
  return allBranchIds.length === 0 || allBranchIds.some((id) => !closed.has(id));
}

/** ปิดคิวแล้ว ทุกทางที่พาไปหน้าคิวให้ไปหน้าติดตามงานแทน */
export function visiblePage<P extends string>(page: P, queueEnabled: boolean): P | 'track' {
  return page === 'queue' && !queueEnabled ? 'track' : page;
}

/** โหลดข้อมูลใหม่โดยไม่ล้างยอดที่กำลังพิมพ์อยู่ (scope = สาขาและวันที่ของฟอร์ม) */
export function keepTyped<
  T extends {
    staffName: string;
    floatCash: string;
    countedCash: string;
    note: string;
    closedRow: { updated_at?: string } | null;
    typedFor?: string;
  },
>(prev: T[], next: T[], scope: string): T[] {
  const typed = new Map(prev.filter((d) => d.typedFor === scope).map((d) => [d.staffName, d]));
  const merged = next.map((d) => {
    const t = typed.get(d.staffName);
    typed.delete(d.staffName);
    if (!t || t.closedRow?.updated_at !== d.closedRow?.updated_at) return d;
    return { ...d, floatCash: t.floatCash, countedCash: t.countedCash, note: t.note, typedFor: scope };
  });
  return [...merged, ...[...typed.values()].filter((d) => !d.closedRow)];
}
