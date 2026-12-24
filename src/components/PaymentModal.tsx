import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  QrCode,
  Smartphone,
  XCircle,
} from 'lucide-react';
import type {
  Bill,
  Branch,
  Payment,
  PaymentInput,
  PaymentMethodKey,
  PaymentMethodLabel,
} from '../lib/types.ts';
import {
  activePayments,
  billSplit,
  buildPromptPayPayload,
  formatDateThai,
  formatShopInfo,
  formatTimeHM,
  isPaymentPending,
  money,
  round2,
} from '../lib/format.ts';
import { api, friendlyErr, idempotencyStore } from '../lib/api.ts';
import { Modal } from './Modal.tsx';
import { makeQrSvg } from './ReceiptPrint.tsx';

const METHOD_OPTIONS: ReadonlyArray<{
  key: PaymentMethodKey;
  label: PaymentMethodLabel;
  display: string;
  icon: typeof Banknote;
}> = [
  { key: 'cash', label: 'เงินสด', display: 'เงินสด', icon: Banknote },
  { key: 'transfer', label: 'โอน', display: 'โอนเข้าบัญชี', icon: Smartphone },
  { key: 'card', label: 'บัตรเครดิต', display: 'บัตรเครดิต', icon: CreditCard },
];

export interface PaymentModalProps {
  open: boolean;
  onClose: () => void;
  bill: Bill | null;
  branch?: Partial<Branch> | null;
  staffName: string;
  /** Called after payment submission or transfer verification/rejection succeeds so parent can reload bill. */
  onSuccess?: (result: {
    action: 'pay' | 'verify' | 'reject';
    paidAmount?: number;
    change?: number;
  }) => void | Promise<void>;
}

export function PaymentModal({
  open,
  onClose,
  bill,
  branch,
  staffName,
  onSuccess,
}: PaymentModalProps) {
  const [selected, setSelected] = useState<Set<PaymentMethodKey>>(() => new Set());
  const [amounts, setAmounts] = useState<Record<PaymentMethodKey, string>>({
    cash: '',
    transfer: '',
    card: '',
  });
  const [showQr, setShowQr] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyPaymentId, setBusyPaymentId] = useState<number | null>(null);
  const [rejectingId, setRejectingId] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState('ไม่พบยอดเงินเข้าบัญชี');

  const split = useMemo(
    () =>
      bill
        ? billSplit(bill)
        : {
            netTotal: 0,
            paid: 0,
            generalTotal: 0,
            generalPaid: 0,
            insurancePaid: 0,
            debt: 0,
            pendingTransfer: 0,
            confirmedPaid: 0,
            confirmedDebt: 0,
          },
    [bill],
  );

  const pendingTransfers = useMemo<Payment[]>(
    () => (bill ? activePayments(bill).filter(isPaymentPending) : []),
    [bill],
  );

  // Reset form state whenever modal opens for a bill
  useEffect(() => {
    if (!open || !bill) return;
    setSelected(new Set());
    setAmounts({ cash: '', transfer: '', card: '' });
    setShowQr(false);
    setErrorMsg(null);
    setRejectingId(null);
    setRejectReason('ไม่พบยอดเงินเข้าบัญชี');
  }, [open, bill?.id, split.paid]);

  const parseAmount = (key: PaymentMethodKey): number => {
    if (!selected.has(key)) return 0;
    const val = parseFloat((amounts[key] || '').replace(/,/g, ''));
    return val > 0 ? round2(val) : 0;
  };

  const totalEntered = round2(
    parseAmount('cash') + parseAmount('transfer') + parseAmount('card'),
  );
  const remainingAfter = round2(split.debt - totalEntered);
  const changeAmount = remainingAfter < -0.004 ? round2(-remainingAfter) : 0;

  const shop = formatShopInfo(branch);
  const qrAmount = parseAmount('transfer') || Math.max(0, round2(split.debt - parseAmount('cash') - parseAmount('card')));
  const qrSvg = useMemo(() => {
    if (!showQr || !shop.promptpay || qrAmount <= 0) return '';
    return makeQrSvg(buildPromptPayPayload(shop.promptpay, qrAmount));
  }, [showQr, shop.promptpay, qrAmount]);

  if (!bill) return null;

  const attemptKey = `pay:${bill.id}|${split.paid}`;
  const snap = bill.snapshot || {};

  // 1-click method chip: toggles method and auto-fills remaining balance immediately
  const toggleMethod = (key: PaymentMethodKey) => {
    setErrorMsg(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
        setAmounts((a) => ({ ...a, [key]: '' }));
        if (key === 'transfer') setShowQr(false);
      } else {
        next.add(key);
        const alreadyEntered = Array.from(prev).reduce((sum, k) => {
          const val = parseFloat((amounts[k] || '').replace(/,/g, ''));
          return sum + (val > 0 ? round2(val) : 0);
        }, 0);
        const rem = Math.max(0, round2(split.debt - alreadyEntered));
        setAmounts((a) => ({ ...a, [key]: rem > 0 ? rem.toFixed(2) : a[key] }));
      }
      return next;
    });
  };

  const fillRemaining = (key: PaymentMethodKey) => {
    const others = METHOD_OPTIONS.reduce(
      (sum, m) => (m.key === key ? sum : sum + parseAmount(m.key)),
      0,
    );
    const rem = Math.max(0, round2(split.debt - others));
    setAmounts((a) => ({ ...a, [key]: rem > 0 ? rem.toFixed(2) : '' }));
  };

  const handleSubmit = async () => {
    setErrorMsg(null);
    if (selected.size === 0) {
      setErrorMsg('กรุณาเลือกวิธีรับชำระเงิน (เงินสด / โอนเข้าบัญชี / บัตรเครดิต)');
      return;
    }

    for (const opt of METHOD_OPTIONS) {
      if (selected.has(opt.key) && parseAmount(opt.key) <= 0) {
        setErrorMsg(`กรุณากรอกจำนวนเงินที่รับเป็น${opt.display}`);
        return;
      }
    }

    const nonCash = round2(parseAmount('transfer') + parseAmount('card'));
    if (nonCash - split.debt > 0.004) {
      setErrorMsg(
        `ยอดโอนและบัตรรวมกัน ${money(nonCash)} บาท เกินยอดค้างชำระ ${money(split.debt)} บาท`,
      );
      return;
    }

    const payments: PaymentInput[] = [];
    const trAmt = parseAmount('transfer');
    const cardAmt = parseAmount('card');
    const cashAmt = round2(Math.min(parseAmount('cash'), Math.max(0, split.debt - nonCash)));

    if (trAmt > 0) payments.push({ amount: trAmt, method: 'โอน', by_name: staffName, wait: true });
    if (cardAmt > 0) payments.push({ amount: cardAmt, method: 'บัตรเครดิต', by_name: staffName });
    if (cashAmt > 0) payments.push({ amount: cashAmt, method: 'เงินสด', by_name: staffName });

    if (payments.length === 0) {
      setErrorMsg('กรุณากรอกจำนวนเงินให้ถูกต้อง');
      return;
    }

    const idempotencyKey = idempotencyStore.getOrCreate(attemptKey);
    setSubmitting(true);
    try {
      const res = await api.bills.addPayments(bill.id, payments, idempotencyKey);
      if (res.error) {
        setErrorMsg(
          `${friendlyErr(res.error)} — ยังไม่ได้รับเงินเข้าระบบ กดยืนยันอีกครั้งได้โดยไม่บันทึกซ้ำ`,
        );
        return;
      }
      idempotencyStore.clear(attemptKey);
      const paidNow = round2(payments.reduce((s, p) => s + p.amount, 0));
      await onSuccess?.({ action: 'pay', paidAmount: paidNow, change: changeAmount });
      onClose();
    } catch (err) {
      setErrorMsg(
        `${friendlyErr(err)} — ยังไม่ได้รับเงินเข้าระบบ กดยืนยันอีกครั้งได้โดยไม่บันทึกซ้ำ`,
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyTransfer = async (payment: Payment) => {
    setBusyPaymentId(payment.id);
    setErrorMsg(null);
    try {
      const res = await api.bills.verifyPayment(payment.id);
      if (res.error) {
        setErrorMsg(friendlyErr(res.error));
        return;
      }
      await onSuccess?.({ action: 'verify' });
    } catch (err) {
      setErrorMsg(friendlyErr(err));
    } finally {
      setBusyPaymentId(null);
    }
  };

  const handleRejectTransfer = async (payment: Payment) => {
    const reason = rejectReason.trim();
    if (!reason) {
      setErrorMsg('กรุณาระบุเหตุผลที่ปฏิเสธเงินโอน');
      return;
    }
    setBusyPaymentId(payment.id);
    setErrorMsg(null);
    try {
      const res = await api.bills.rejectPayment(payment.id, reason);
      if (res.error) {
        setErrorMsg(friendlyErr(res.error));
        return;
      }
      setRejectingId(null);
      await onSuccess?.({ action: 'reject' });
    } catch (err) {
      setErrorMsg(friendlyErr(err));
    } finally {
      setBusyPaymentId(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={submitting ? () => {} : onClose}
      title="รับชำระยอดค้าง"
      subtitle={`${snap.plate || '–'} ${snap.prov || ''} · ${snap.name || ''}`}
      size="md"
      closeOnBackdrop={!submitting}
      footer={
        split.debt > 0.004 ? (
          <div className="flex w-full items-center gap-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={submitting || selected.size === 0}
              onClick={handleSubmit}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              {submitting ? 'กำลังบันทึก...' : 'ยืนยันรับชำระเงิน'}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            ปิด
          </button>
        )
      }
    >
      <div className="space-y-4">
        {/* Remaining Balance Summary */}
        <div className="rounded-2xl border border-sky-100 bg-gradient-to-br from-sky-50 to-white p-4">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-sm font-medium text-slate-600">ยอดค้างชำระ</span>
            <span className="text-xs text-slate-500">
              ยอดบิล {money(split.netTotal)} · ชำระแล้ว {money(split.paid)}
            </span>
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-3xl font-bold tracking-tight text-sky-700 tabular-nums">
              {money(split.debt)}
            </span>
            <span className="text-sm font-medium text-slate-500">บาท</span>
          </div>
          {bill.ins_premium > 0 && (
            <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
              งานทั่วไปคงเหลือ {money(Math.max(0, split.generalTotal - split.generalPaid))} บาท ·
              ประกันคงเหลือ {money(Math.max(0, bill.ins_premium - split.insurancePaid))} บาท
            </div>
          )}
        </div>

        {/* Pending Transfers Verification */}
        {pendingTransfers.length > 0 && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-3.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
              <Clock className="h-4 w-4 text-amber-600" />
              เงินโอนรอตรวจสอบ ({money(split.pendingTransfer)} บาท)
            </div>
            <p className="mt-0.5 text-xs text-amber-800/80">
              ตรวจยอดเงินเข้าบัญชีในแอปธนาคารของร้านแล้วกดยืนยันหรือปฏิเสธ
            </p>
            <div className="mt-3 space-y-2.5">
              {pendingTransfers.map((p) => {
                const isBusy = busyPaymentId === p.id;
                const isRejecting = rejectingId === p.id;
                return (
                  <div
                    key={p.id}
                    className="rounded-xl border border-amber-200/80 bg-white p-3 text-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-900 tabular-nums">
                          {money(p.amount)} บาท
                        </div>
                        <div className="text-xs text-slate-500">
                          {formatDateThai(p.paid_at)} {formatTimeHM(p.paid_at)} · รับโดย{' '}
                          {p.by_name || '-'}
                        </div>
                      </div>
                      {!isRejecting && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleVerifyTransfer(p)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            เงินเข้าแล้ว
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setRejectingId(p.id)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            ไม่พบยอด
                          </button>
                        </div>
                      )}
                    </div>

                    {isRejecting && (
                      <div className="mt-2.5 space-y-2 border-t border-slate-100 pt-2.5">
                        <input
                          type="text"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="ระบุเหตุผลที่ปฏิเสธ"
                          className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs focus:border-rose-400 focus:outline-none"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setRejectingId(null)}
                            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                          >
                            ยกเลิก
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleRejectTransfer(p)}
                            className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                          >
                            {isBusy ? 'กำลังบันทึก...' : 'ยืนยันปฏิเสธยอด'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 1-Click Payment Method Chips */}
        {split.debt > 0.004 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-800">เลือกวิธีรับชำระ</span>
              <span className="text-xs text-slate-400">กดเลือกได้หลายวิธี · เติมยอดอัตโนมัติ</span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {METHOD_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = selected.has(opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => toggleMethod(opt.key)}
                    aria-pressed={active}
                    className={`flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2 text-xs font-semibold transition-all ${
                      active
                        ? 'border-sky-600 bg-sky-50 text-sky-700 ring-2 ring-sky-500/20'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className={`h-4 w-4 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
                    <span>{opt.display}</span>
                  </button>
                );
              })}
            </div>

            {/* Amount Inputs for Selected Methods */}
            <div className="space-y-2.5">
              {METHOD_OPTIONS.filter((opt) => selected.has(opt.key)).map((opt) => {
                const Icon = opt.icon;
                return (
                  <div
                    key={opt.key}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex min-w-[110px] items-center gap-1.5 text-sm font-medium text-slate-700">
                        <Icon className="h-4 w-4 text-sky-600" />
                        {opt.display}
                      </span>
                      <div className="relative flex-1 min-w-[130px]">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={amounts[opt.key]}
                          onChange={(e) =>
                            setAmounts((prev) => ({ ...prev, [opt.key]: e.target.value }))
                          }
                          placeholder="0.00"
                          className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-3 pr-10 text-right text-sm font-semibold text-slate-900 tabular-nums focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                        />
                        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">
                          บาท
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => fillRemaining(opt.key)}
                        className="h-10 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-sky-700 hover:bg-sky-50"
                      >
                        เต็มยอด
                      </button>
                      {opt.key === 'transfer' && shop.promptpay && (
                        <button
                          type="button"
                          onClick={() => setShowQr((s) => !s)}
                          className="inline-flex h-10 items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 text-xs font-medium text-sky-700 hover:bg-sky-100"
                        >
                          <QrCode className="h-3.5 w-3.5" />
                          QR
                        </button>
                      )}
                    </div>
                    {opt.key === 'transfer' && (
                      <div className="mt-1.5 text-xs text-amber-700">
                        ⏳ ยอดโอนจะเข้าสถานะรอตรวจสอบ สามารถยืนยันเงินเข้าบัญชีได้ทันทีหลังบันทึก
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Inline PromptPay QR Preview */}
            {showQr && qrSvg && (
              <div className="flex flex-col items-center rounded-2xl border border-sky-200 bg-white p-4 text-center">
                <div className="text-xs font-semibold text-sky-700">พร้อมเพย์ PromptPay</div>
                <div
                  className="my-2 h-44 w-44"
                  dangerouslySetInnerHTML={{ __html: qrSvg }}
                />
                <div className="text-lg font-bold text-slate-900 tabular-nums">
                  {money(qrAmount)} บาท
                </div>
                <div className="text-xs text-slate-500">
                  {shop.title} · {shop.promptpay}
                </div>
              </div>
            )}

            {/* Live Status Bar */}
            {selected.size > 0 && (
              <div
                className={`rounded-xl px-3.5 py-2.5 text-sm font-medium ${
                  remainingAfter > 0.004
                    ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                    : 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                }`}
              >
                {remainingAfter > 0.004 ? (
                  <>
                    รับแล้ว <b className="tabular-nums">{money(totalEntered)}</b> บาท · ค้างชำระ{' '}
                    <b className="tabular-nums">{money(remainingAfter)}</b> บาท
                  </>
                ) : (
                  <>
                    ✓ รับชำระครบ <b className="tabular-nums">{money(totalEntered)}</b> บาท
                    {changeAmount > 0 && (
                      <>
                        {' '}
                        · เงินทอน <b className="tabular-nums">{money(changeAmount)}</b> บาท
                      </>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
