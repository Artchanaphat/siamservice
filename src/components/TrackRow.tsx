import { useState } from 'react';
import { ChevronDown, ChevronUp, MessageSquare } from 'lucide-react';
import type { Bill } from '../lib/types.ts';
import { formatDateThai, money, toIsoDate } from '../lib/format.ts';
import { pickDueText, remainingSteps, type TrackFacts, type TrackStep } from '../lib/track.ts';

export interface TrackRowProps {
  bill: Bill;
  facts: TrackFacts;
  step: TrackStep;
  dltLabel: string;
  /** ปุ่มเลื่อนงานขนส่งไปขั้นถัดไป ว่าง = เลื่อนไม่ได้ตอนนี้ */
  dltNextLabel: string;
  dltLateDays: number;
  isMgr: boolean;
  busy: boolean;
  onInspect: () => void;
  onPay: () => void;
  onDltNext: () => void;
  onDeliver: () => void;
  onOpenBill: () => void;
  onNotifyPickup?: (bill: Bill) => void;
  /** มีคำขอยกเลิกบิลรออนุมัติ */
  voidPending?: boolean;
}

const baht = (n: number) => `${money(n).replace(/\.00$/, '')} บาท`;

/** รถหนึ่งคันหนึ่งแถว: ตอนนี้อยู่ขั้นไหน และปุ่มเดียวที่ต้องทำต่อ */
export function TrackRow({
  bill,
  facts,
  step,
  dltLabel,
  dltNextLabel,
  dltLateDays,
  isMgr,
  busy,
  onInspect,
  onPay,
  onDltNext,
  onDeliver,
  onOpenBill,
  onNotifyPickup,
  voidPending,
}: TrackRowProps) {
  const [open, setOpen] = useState(false);
  const failed = facts.insp === 'fail';
  const unpaid = Math.max(0, facts.debt - facts.pending);
  const failNote = [
    bill.insp_reason,
    bill.insp_retest ? `นัดตรวจซ้ำ ${formatDateThai(bill.insp_retest)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const view: Record<TrackStep, { text: string; note?: string; badge: string; label?: string; act?: () => void }> = {
    insp: { text: 'รอผลตรวจสภาพ', badge: 'saas-badge-amber', label: 'ลงผลตรวจ', act: onInspect },
    retest: { text: 'ตรวจไม่ผ่าน รอตรวจซ้ำ', note: failNote, badge: 'saas-badge-rose', label: 'ลงผลตรวจซ้ำ', act: onInspect },
    wait_retest: {
      text: 'ตรวจไม่ผ่าน รอตรวจซ้ำ',
      note: [failNote, 'หัวหน้าหรือเจ้าของเป็นผู้ลงผลตรวจซ้ำ'].filter(Boolean).join(' · '),
      badge: 'saas-badge-rose',
    },
    pay: failed && facts.failDue > 0
      ? { text: `ตรวจไม่ผ่าน ค้างค่าตรวจ ${baht(facts.failDue)}`, note: failNote, badge: 'saas-badge-rose', label: 'รับเงินค่าตรวจ', act: onPay }
      : { text: `ค้างชำระ ${baht(unpaid)}`, badge: 'saas-badge-rose', label: 'รับเงิน', act: onPay },
    verify: { text: `เงินโอนรอตรวจ ${baht(facts.pending)}`, badge: 'saas-badge-amber', label: 'ตรวจเงินโอน', act: onPay },
    dlt: {
      text: `งานขนส่ง: ${dltLabel}`,
      note: dltLateDays > 0 ? `ช้ากว่ากำหนด ค้างมา ${dltLateDays} วัน` : undefined,
      badge: dltLateDays > 0 ? 'saas-badge-rose' : 'saas-badge-sky',
      label: dltNextLabel,
      act: onDltNext,
    },
    deliver: { text: 'งานครบแล้ว รอส่งมอบลูกค้า', badge: 'saas-badge-emerald', label: 'บันทึกส่งมอบ', act: onDeliver },
    done: { text: `เสร็จแล้ว ส่งมอบ ${formatDateThai(bill.delivered_at)}`, badge: 'saas-badge-emerald' },
  };
  const now =
    voidPending && step !== 'done'
      ? {
          text: 'มีคำขอยกเลิกบิล รออนุมัติ',
          note: 'พักงานไว้ก่อน ให้เจ้าของหรือหัวหน้าสาขาตัดสินในหน้าบิล',
          badge: 'saas-badge-rose',
          label: 'เปิดบิล',
          act: onOpenBill,
        }
      : view[step];
  // วันนัดรับ: แสดงเฉพาะที่ยังไม่ส่งมอบ
  const pick = bill.pick_date && !facts.delivered ? pickDueText(bill.pick_date, toIsoDate(new Date())) : null;
  const left = remainingSteps(facts);

  const details: Array<[string, string]> = [
    [
      'ตรวจสภาพ',
      !facts.needInsp
        ? 'ไม่ต้องตรวจ'
        : facts.insp === 'pass'
          ? 'ผ่าน'
          : failed
            ? 'ไม่ผ่าน'
            : 'ยังไม่มีผล',
    ],
    [
      'การเงิน',
      facts.debt <= 0.004
        ? 'ชำระครบแล้ว'
        : [
            unpaid > 0.004 ? `ค้าง ${baht(unpaid)}` : '',
            facts.pending > 0.004 ? `โอนรอตรวจ ${baht(facts.pending)}` : '',
          ]
            .filter(Boolean)
            .join(' · '),
    ],
    ['งานขนส่ง', facts.needDlt ? dltLabel : 'ไม่ต้องยื่น'],
    ['วันนัดรับ', bill.pick_date ? formatDateThai(bill.pick_date) : 'ไม่ได้นัด'],
    ['ส่งมอบ', facts.delivered ? formatDateThai(bill.delivered_at) : 'ยังไม่ส่งมอบ'],
    ['รายการ', bill.items.map(([label]) => label).join(', ') || '–'],
    ['ยอดสุทธิ', `${money(bill.total - bill.refund_total)} บาท`],
  ];

  const canEditInsp =
    facts.needInsp && step !== 'insp' && step !== 'retest' && (isMgr || facts.insp === '');
  const canNotifyPickup =
    Boolean(onNotifyPickup) &&
    facts.needDlt &&
    (facts.dlt === 'plate' || facts.dlt === 'done') &&
    !bill.delivered_at &&
    bill.status !== 'void' &&
    !voidPending;

  return (
    <li className="px-4 py-3 sm:px-5">
      <div className="grid gap-x-5 gap-y-2.5 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)_auto] lg:items-center">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-base font-bold text-slate-900">
              {bill.snapshot?.plate || 'ไม่ระบุทะเบียน'}
            </span>
            <span className="text-sm text-slate-600">{bill.snapshot?.prov}</span>
          </div>
          <div className="text-sm text-slate-600 [overflow-wrap:anywhere]">
            {bill.snapshot?.name || 'ลูกค้าทั่วไป'} ·{' '}
            <span className="whitespace-nowrap">{bill.bill_no || `#${bill.id}`}</span> ·{' '}
            <span className="whitespace-nowrap">{formatDateThai(bill.bill_at)}</span>
          </div>
          {pick && (
            <div
              className={`mt-1 inline-flex rounded-md px-2 py-0.5 text-sm font-semibold ${
                pick.tone === 'late' ? 'bg-rose-50 text-rose-700' : pick.tone === 'today' ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-700'
              }`}
            >
              {pick.text} · {formatDateThai(bill.pick_date)}
            </div>
          )}
        </div>

        <div className="min-w-0 text-sm">
          <div>
            <span className={`saas-badge ${now.badge} max-w-full whitespace-normal`}>
              {now.text}
            </span>
          </div>
          {now.note && <div className="mt-1 text-slate-700 [overflow-wrap:anywhere]">{now.note}</div>}
          {left.length > 0 && !voidPending && <div className="mt-1 text-slate-600">จากนั้น: {left.join(', ')}</div>}
        </div>

        <div className="flex flex-wrap items-center gap-2 lg:min-w-80 lg:flex-nowrap lg:justify-end">
          {now.label && now.act && (
            <button
              type="button"
              disabled={busy}
              onClick={now.act}
              className="saas-btn-primary min-h-[44px] flex-1 whitespace-nowrap lg:w-44 lg:flex-none"
            >
              {busy ? 'กำลังบันทึก...' : now.label}
            </button>
          )}
          {canNotifyPickup && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onNotifyPickup?.(bill)}
              className="saas-btn-secondary min-h-[44px] shrink-0 whitespace-nowrap"
            >
              <MessageSquare className="h-4 w-4" />
              แจ้งมารับ
            </button>
          )}
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? 'ซ่อน' : 'ดู'}รายละเอียด ${bill.snapshot?.plate || bill.bill_no || ''}`}
            onClick={() => setOpen((v) => !v)}
            className="saas-btn-secondary min-h-[44px] shrink-0 whitespace-nowrap"
          >
            รายละเอียด
            {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {open && (
        <div className="mt-3 border-t border-slate-200 pt-3">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {details.map(([k, v]) => (
              <div key={k} className="flex gap-2">
                <dt className="w-20 shrink-0 text-slate-600">{k}</dt>
                <dd className="min-w-0 font-medium text-slate-900 [overflow-wrap:anywhere]">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={onOpenBill} className="saas-btn-secondary">
              ดูบิล
            </button>
            {canEditInsp && (
              <button type="button" disabled={busy} onClick={onInspect} className="saas-btn-secondary">
                {facts.insp === '' ? 'ลงผลตรวจ' : 'แก้ผลตรวจ'}
              </button>
            )}
            {facts.debt > 0.004 && step !== 'pay' && step !== 'verify' && (
              <button type="button" disabled={busy} onClick={onPay} className="saas-btn-secondary">
                รับเงิน
              </button>
            )}
            {dltNextLabel && step !== 'dlt' && (
              <button type="button" disabled={busy} onClick={onDltNext} className="saas-btn-secondary">
                {dltNextLabel}
              </button>
            )}
            {!facts.delivered && step !== 'deliver' && (
              <button type="button" disabled={busy} onClick={onDeliver} className="saas-btn-secondary">
                ส่งมอบก่อนงานครบ
              </button>
            )}
            {facts.delivered && isMgr && (
              <button type="button" disabled={busy} onClick={onDeliver} className="saas-btn-secondary">
                ยกเลิกส่งมอบ
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
