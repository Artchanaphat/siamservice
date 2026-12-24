import { round2 } from './format.ts';

/** ยอดที่พนักงานปิดไว้ (จาก owner_overview) */
export interface CloseRow {
  staff: string;
  cash: number;
  float: number;
  out: number;
  counted: number | null;
  note: string;
  at?: string;
}

/** ยอดปัจจุบันของพนักงานแต่ละคนจากรายการเงินจริงของวันนั้น */
export interface LiveRow {
  staff: string;
  cash: number;
  other: number;
  out: number;
}

export type DrawerStatus = 'open' | 'changed' | 'uncounted' | 'short' | 'over' | 'ok';

export interface DrawerRow {
  staff: string;
  expected: number;
  counted: number | null;
  diff: number | null;
  status: DrawerStatus;
  note: string;
  at: string;
}

const EPS = 0.004;
const ORDER: DrawerStatus[] = ['open', 'changed', 'uncounted', 'short', 'over', 'ok'];
/** สถานะที่ยังสรุปยอดของวันไม่ได้ ต้องให้พนักงานปิดยอดก่อน */
const UNSETTLED: DrawerStatus[] = ['open', 'changed', 'uncounted'];

function closedStatus(c: CloseRow, live: LiveRow | undefined, checkLive: boolean, expected: number): DrawerStatus {
  if (
    checkLive &&
    (Math.abs((live?.cash ?? 0) - c.cash) > EPS || Math.abs((live?.out ?? 0) - c.out) > EPS)
  ) {
    return 'changed';
  }
  if (c.counted === null) return Math.abs(expected) > EPS ? 'uncounted' : 'ok';
  const diff = round2(c.counted - expected);
  if (Math.abs(diff) <= EPS) return 'ok';
  return diff < 0 ? 'short' : 'over';
}

/** รวมยอดที่ปิดไว้กับยอดจริง เป็นหนึ่งแถวต่อพนักงาน คนที่ต้องดูก่อนอยู่บนสุด */
export function drawerRows(closes: CloseRow[], live: LiveRow[] | undefined): DrawerRow[] {
  const liveBy = new Map((live || []).map((l) => [l.staff, l]));
  const closed = new Set(closes.map((c) => c.staff));
  const rows: DrawerRow[] = closes.map((c) => {
    const expected = round2(c.cash + c.float - c.out);
    return {
      staff: c.staff,
      expected,
      counted: c.counted,
      diff: c.counted === null ? null : round2(c.counted - expected),
      status: closedStatus(c, liveBy.get(c.staff), live !== undefined, expected),
      note: c.note,
      at: c.at || '',
    };
  });
  for (const l of live || []) {
    if (closed.has(l.staff)) continue;
    rows.push({
      staff: l.staff,
      expected: round2(l.cash - l.out),
      counted: null,
      diff: null,
      status: 'open',
      note: '',
      at: '',
    });
  }
  return rows.sort(
    (a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.staff.localeCompare(b.staff, 'th'),
  );
}

/** สรุปทั้งวันของสาขา: ขาดรวม เกินรวม (ไม่หักล้างกัน) และสิ่งที่ค้างก่อนรับรองได้ */
export function checkDay(rows: DrawerRow[], pendingTransfers: number) {
  const settled = rows.filter((r) => !UNSETTLED.includes(r.status));
  const sum = (s: DrawerStatus) =>
    round2(settled.filter((r) => r.status === s).reduce((t, r) => t + Math.abs(r.diff || 0), 0));
  const names = (s: DrawerStatus) =>
    rows.filter((r) => r.status === s).map((r) => r.staff).join(', ');
  const blockers: string[] = [];
  if (names('open')) blockers.push(`ยังไม่ปิดยอด: ${names('open')}`);
  if (names('changed')) blockers.push(`ต้องบันทึกปิดยอดใหม่: ${names('changed')}`);
  if (names('uncounted')) blockers.push(`ยังไม่ได้นับเงินสด: ${names('uncounted')}`);
  if (pendingTransfers > 0) blockers.push(`เงินโอนของวันนี้รอตรวจ ${pendingTransfers} รายการ`);
  return {
    short: sum('short'),
    over: sum('over'),
    blockers,
    canAck: rows.length > 0 && blockers.length === 0,
  };
}

/** รับรองแล้วหรือยัง ถ้ายอดถูกแก้หรือมีเงินเพิ่มหลังรับรอง ให้รับรองใหม่ */
export function ackState(ack: { at: string } | null, rows: DrawerRow[]): 'none' | 'done' | 'stale' {
  if (!ack) return 'none';
  const t = new Date(ack.at).getTime();
  const stale = rows.some(
    (r) => UNSETTLED.includes(r.status) || (r.at !== '' && new Date(r.at).getTime() > t),
  );
  return stale ? 'stale' : 'done';
}
