import type { AppSettings, Bill, DltJob } from './types.ts';
import { confirmedDebt, pendingTransferTotal } from './format.ts';
import { failedInspectionDue, latestQueue } from './pay.ts';
import type { TrackFacts } from './track.ts';

// หน้าหลักกับหน้าติดตามงานนับงานจากที่เดียวกัน ตัวเลขจะได้ตรงกัน

export function getDltJob(bill: Bill): DltJob | null {
  if (!bill.dlt_jobs) return null;
  return Array.isArray(bill.dlt_jobs) ? (bill.dlt_jobs[0] ?? null) : bill.dlt_jobs;
}

export function isDltBill(bill: Bill, settings: AppSettings): boolean {
  if (getDltJob(bill)) return true;
  const dltNames = new Set([...(settings.dlt_items_tax || []), ...(settings.dlt_items_tr || [])]);
  return (bill.items || []).some(([label]) => dltNames.has(label));
}

/** งานขนส่งที่ยังไม่เสร็จ (เท่ากับ "ต้องทำต่อ" ในแท็บงานขนส่ง) */
export function isDltOpen(bill: Bill, settings: AppSettings): boolean {
  return isDltBill(bill, settings) && (getDltJob(bill)?.status || 'received') !== 'done';
}

export function hasInspectionItem(bill: Bill): boolean {
  return (
    (bill.items || []).some(([label]) => /ตรวจสภาพ/.test(label)) ||
    Boolean(bill.insp_result) ||
    Boolean(latestQueue(bill))
  );
}

export function trackFactsOf(bill: Bill, settings: AppSettings, isMgr: boolean): TrackFacts {
  const q = latestQueue(bill);
  return {
    needInsp: hasInspectionItem(bill),
    insp: q?.status === 'pass' || q?.status === 'fail' ? q.status : bill.insp_result || '',
    debt: confirmedDebt(bill),
    pending: pendingTransferTotal(bill),
    failDue: failedInspectionDue(bill).now,
    needDlt: isDltBill(bill, settings),
    dlt: getDltJob(bill)?.status || 'received',
    delivered: Boolean(bill.delivered_at),
    canRetest: isMgr,
  };
}
