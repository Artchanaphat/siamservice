import { api, type QueryBuilder } from './api.ts';
import { DAY_MS, toIsoDate } from './format.ts';
import { reportRange, type MoneyReport, type ReportUnit } from './report.ts';
import type { OwnerOverviewData } from '../pages/FinancePage.tsx';
import type {
  Bill,
  CashClose,
  CashOut,
  CloseAck,
  Expense,
  InspQueueItem,
  Payment,
  Remit,
  StaffMember,
  Vehicle,
} from './types.ts';

// คำถามที่หลายหน้าใช้ร่วมกัน ต้องเหมือนกันทุกตัวอักษร ถึงจะใช้ข้อมูลที่โหลดล่วงหน้าไว้ได้
type Q<T> = QueryBuilder<T>;

/** ช่วงเวลา UTC ของวันไทย */
export function bkkDayRange(isoDate: string): [string, string] {
  const start = new Date(`${isoDate}T00:00:00+07:00`);
  return [start.toISOString(), new Date(start.getTime() + DAY_MS).toISOString()];
}

export const BILL_SELECT =
  '*,payments(*),dlt_jobs(*),insp_queue(*),bill_requests(*),bill_edits(*)';

export function billList(branchId?: number): Q<Bill[]> {
  const q = api
    .from<Bill>('bills')
    .select(BILL_SELECT)
    .order('bill_at', { ascending: false })
    .limit(400);
  return branchId ? q.eq('branch_id', branchId) : q;
}

export function trackBills(branchId: number): Q<Bill[]> {
  // ตัดที่ต้นวัน ถ้าใช้เวลาปัจจุบันคำถามจะไม่ซ้ำเดิมเลย และต้องโหลดใหม่ทุกครั้ง
  const [from] = bkkDayRange(toIsoDate(new Date(Date.now() - 180 * DAY_MS)));
  return api
    .from<Bill>('bills')
    .select('*,payments(*),dlt_jobs(*),insp_queue(*)')
    .eq('branch_id', branchId)
    .neq('status', 'void')
    .gte('bill_at', from)
    .order('bill_at', { ascending: false })
    .limit(250);
}

export function queueOfDay(branchId: number | undefined, isoDate: string): Q<InspQueueItem[]> {
  const [t0, t1] = bkkDayRange(isoDate);
  const q = api
    .from<InspQueueItem>('insp_queue')
    .select('*')
    .gte('created_at', t0)
    .lt('created_at', t1)
    .order('created_at', { ascending: false })
    .limit(300);
  return branchId ? q.eq('branch_id', branchId) : q;
}

export function vehicleList(): Q<Vehicle[]> {
  return api
    .from<Vehicle>('vehicles')
    .select('*,customers(*)')
    .order('updated_at', { ascending: false })
    .limit(600);
}

export function activeStaff(): Q<StaffMember[]> {
  return api
    .from<StaffMember>('staff')
    .select('user_id,username,full_name,role,branch_id,active')
    .eq('active', 1)
    .order('full_name');
}

export function closeDay(branchId: number, closeDate: string) {
  const [t0, t1] = bkkDayRange(closeDate);
  return [
    api
      .from<Payment>('payments')
      .select('*')
      .eq('branch_id', branchId)
      .eq('rejected', 0)
      .gte('paid_at', t0)
      .lt('paid_at', t1)
      .limit(500),
    api
      .from<CashClose>('cash_closes')
      .select('*')
      .eq('branch_id', branchId)
      .eq('close_date', closeDate)
      .order('staff_name'),
    api
      .from<CloseAck>('close_acks')
      .select('*')
      .eq('branch_id', branchId)
      .eq('close_date', closeDate)
      .maybeSingle(),
    api
      .from<Expense>('expenses')
      .select('*')
      .eq('branch_id', branchId)
      .eq('exp_date', closeDate)
      .eq('paid_from', 'drawer'),
    api
      .from<Remit>('remits')
      .select('*')
      .eq('branch_id', branchId)
      .eq('remit_date', closeDate)
      .eq('method', 'drawer'),
    api
      .from<CashOut>('cash_outs')
      .select('*')
      .eq('branch_id', branchId)
      .eq('out_date', closeDate)
      .eq('paid_from', 'drawer'),
    api
      .from<CashClose>('cash_closes')
      .select('staff_name,close_date,float_cash')
      .eq('branch_id', branchId)
      .lt('close_date', closeDate)
      .order('close_date', { ascending: false })
      .limit(60),
  ] as const;
}

export function ownerOverview(day: string, passthru: string[], prefetch = false) {
  return api.rpc<OwnerOverviewData>('owner_overview', { p_day: day, p_pass: passthru }, prefetch);
}

/** ยอดรายวัน รายเดือน หรือรายปี (branchId ว่าง = ทุกสาขา) */
export function moneyReport(unit: ReportUnit, ym: string, branchId: number | null, passthru: string[]) {
  const [from, to] = reportRange(unit, ym, toIsoDate(new Date()));
  return api.rpc<MoneyReport>('money_report', {
    p_unit: unit,
    p_from: from,
    p_to: to,
    p_branch: branchId,
    p_pass: passthru,
  });
}

/** โหลดชุดที่แต่ละหน้าใช้รอไว้เงียบๆ เปิดครั้งแรกก็ไม่ต้องรอ */
export async function prefetchPages(
  branchId: number,
  opts: { queue: boolean; owner: boolean; passthru: string[] },
): Promise<void> {
  const today = toIsoDate(new Date());
  await Promise.all([
    billList(branchId).background(),
    trackBills(branchId).background(),
    ...(opts.queue ? [queueOfDay(branchId, today).background()] : []),
  ]);
  await Promise.all([
    ...closeDay(branchId, today).map((q) => (q as Q<unknown>).background()),
    activeStaff().background(),
    vehicleList().background(),
    ...(opts.owner ? [ownerOverview(today, opts.passthru, true)] : []),
  ]);
}
