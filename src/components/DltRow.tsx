import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, MessageSquare } from 'lucide-react';
import type { Bill, DltJob } from '../lib/types.ts';
import { formatDateThai, formatDateTimeThai, money } from '../lib/format.ts';

export interface DltRowProps {
  bill: Bill;
  job: DltJob | null;
  label: string;
  /** ปุ่มเลื่อนไปขั้นถัดไป ว่าง = เลื่อนไม่ได้ตอนนี้ */
  nextLabel: string;
  done: boolean;
  held: boolean;
  lateDays: number;
  /** ยอดในบิล ลบ ยอดที่จ่ายขนส่งจริง (null = ยังไม่ได้กรอก) */
  variance: number | null;
  note: string;
  selected: boolean;
  busy: boolean;
  onToggle: () => void;
  onNext: () => void;
  onEdit: () => void;
  onOpenBill: () => void;
  onNotifyPickup?: (bill: Bill) => void;
  onDeliver?: (bill: Bill) => void;
  /** มีคำขอยกเลิกบิลรออนุมัติ (held จะเป็นจริงด้วย) */
  voidPending?: boolean;
}

const baht = (n: number) => `${money(Math.abs(n)).replace(/\.00$/, '')} บาท`;

/** งานขนส่งหนึ่งคันหนึ่งแถว: อยู่ขั้นไหน และปุ่มเดียวที่ต้องทำต่อ */
export function DltRow({
  bill,
  job,
  label,
  nextLabel,
  done,
  held,
  voidPending,
  lateDays,
  variance,
  note,
  selected,
  busy,
  onToggle,
  onNext,
  onEdit,
  onOpenBill,
  onNotifyPickup,
  onDeliver,
}: DltRowProps) {
  const [open, setOpen] = useState(false);
  const name = bill.snapshot?.plate || bill.bill_no || `#${bill.id}`;
  const dltStatus = job?.status || 'received';
  const readyForPickup =
    (dltStatus === 'plate' || dltStatus === 'done') &&
    !bill.delivered_at &&
    bill.status !== 'void' &&
    !voidPending;
  const canNotifyPickup = Boolean(onNotifyPickup) && readyForPickup;
  const canDeliver = Boolean(onDeliver) && readyForPickup;
  const needsInspNotice =
    (bill.items || []).some(([l, a]) => l === 'ค่าตรวจสภาพ' && Number(a) > 0) &&
    !bill.insp_result;
  const items = bill.items.map(([lbl]) => lbl).join(', ') || '–';
  const statusText = held
    ? voidPending
      ? 'มีคำขอยกเลิกบิล พักงานไว้'
      : 'ตรวจไม่ผ่าน พักงานขนส่งไว้'
    : label;
  const badgeTone =
    held || lateDays > 0
      ? 'saas-badge-rose'
      : done
        ? 'saas-badge-emerald'
        : label === 'ยื่นขนส่ง' || label === 'ได้ป้าย-เล่มแล้ว'
          ? 'saas-badge-sky'
          : 'saas-badge-slate';

  const details: Array<[string, string]> = [
    ['เลขใบรับรอง', job?.cert_no || '–'],
    ['ใบเสร็จขนส่ง', job?.receipt_no || '–'],
    [
      'จ่ายจริง',
      variance === null
        ? 'ยังไม่ได้กรอก'
        : Math.abs(variance) < 0.005
          ? 'พอดีกับที่เก็บ'
          : `${variance > 0 ? 'เก็บเกิน' : 'เก็บขาด'} ${baht(variance)}`,
    ],
    ['เบอร์โทร', bill.snapshot?.tel || '–'],
    ['หมายเหตุ', note || '–'],
    ['อัปเดต', job?.updated_at ? formatDateTimeThai(job.updated_at) : '–'],
  ];

  return (
    <li className={`px-4 py-3 sm:px-5 ${selected ? 'bg-sky-50' : ''}`}>
      <div className="grid gap-x-5 gap-y-2.5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)_auto] lg:items-center">
        <div className="flex min-w-0 items-start gap-3">
          <input
            type="checkbox"
            checked={selected}
            disabled={held}
            onChange={onToggle}
            aria-label={`เลือก ${name}`}
            className="mt-1 h-5 w-5 shrink-0"
          />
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
          </div>
        </div>

        <div className="min-w-0 text-sm max-lg:pl-8">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`saas-badge ${badgeTone} max-w-full whitespace-normal`}>
              {statusText}
            </span>
            {needsInspNotice && (
              <span className="saas-badge saas-badge-amber max-w-full whitespace-normal">
                ยังไม่ลงผลตรวจสภาพ
              </span>
            )}
          </div>
          {lateDays > 0 && (
            <div className="mt-1 text-rose-700">ช้ากว่ากำหนด ค้างมา {lateDays} วัน</div>
          )}
          <div className="mt-1 text-slate-600 [overflow-wrap:anywhere]">{items}</div>
        </div>

        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          {nextLabel && (
            <button
              type="button"
              disabled={busy}
              onClick={onNext}
              className="saas-btn-primary min-h-[44px] flex-1 whitespace-nowrap lg:w-44 lg:flex-none"
            >
              {busy ? 'กำลังบันทึก...' : nextLabel}
            </button>
          )}
          {canDeliver && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onDeliver?.(bill)}
              className="saas-btn-success min-h-[44px] shrink-0 whitespace-nowrap"
            >
              <CheckCircle2 className="h-4 w-4" />
              บันทึกส่งมอบ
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
            aria-label={`${open ? 'ซ่อน' : 'ดู'}รายละเอียด ${name}`}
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
                <dt className="w-24 shrink-0 text-slate-600">{k}</dt>
                <dd className="min-w-0 font-medium text-slate-900 [overflow-wrap:anywhere]">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={onEdit} className="saas-btn-secondary">
              กรอกเลขเอกสาร / แก้สถานะ
            </button>
            <button type="button" onClick={onOpenBill} className="saas-btn-secondary">
              ดูบิล
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
