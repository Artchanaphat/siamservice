import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import qrcode from 'qrcode-generator';
import { Printer, Receipt, FileText, QrCode } from 'lucide-react';
import type { Bill, Branch, ReceiptOptions } from '../lib/types.ts';
import {
  activePayments,
  bahtText,
  billNetTotal,
  billPaidTotal,
  buildPromptPayPayload,
  formatDateFullBE,
  formatShopInfo,
  formatTimeHM,
  money,
  receiptNumber,
  receiptTitle,
  round2,
} from '../lib/format.ts';
import { api } from '../lib/api.ts';
import { Modal } from './Modal.tsx';

export const DEFAULT_RECEIPT_OPTIONS: ReceiptOptions = {
  a4: 'half',
  slip: 'std',
  logo: true,
  pp: true,
  line: true,
  sign: true,
  shopQr: false,
  taxid: '',
  foot: 'ขอบคุณที่ใช้บริการ',
  show_slip_button: false,
};

export function makeQrSvg(text: string): string {
  if (!text) return '';
  try {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
  } catch {
    return '';
  }
}

/** รายการเยอะจนล้นหน้า: ลดขนาดตัวอักษรทีละนิดจนพอดี (เหมือน rcShrink ของ v1) */
function shrinkToFit(sheet: HTMLElement): void {
  sheet.querySelectorAll<HTMLElement>('.rcx-copy').forEach((c) => {
    const full = c.classList.contains('full');
    let size = full ? 11 : 9.5;
    const over = () => c.scrollHeight > c.clientHeight + 1;
    c.classList.remove('dense');
    Object.assign(c.style, { fontSize: `${size}pt`, zoom: '', width: '', height: '' });
    if (!over()) return;
    c.classList.add('dense');
    while (over() && size > 7.5) {
      size -= 0.25;
      c.style.fontSize = `${size}pt`;
    }
    if (over()) {
      const zoom = Math.floor((c.clientHeight / c.scrollHeight) * 100) / 100;
      Object.assign(c.style, {
        zoom: String(zoom),
        width: `${210 / zoom}mm`,
        height: `${(full ? 297 : 148.5) / zoom}mm`,
      });
    }
  });
}

export interface ReceiptPrintProps {
  bill: Bill;
  branch?: Partial<Branch> | null;
  options?: Partial<ReceiptOptions>;
  mode?: 'a4' | 'slip';
  lineOaId?: string;
  lineCode?: string | null;
  customerLinkedLine?: boolean;
  /** Scales the 210mm A4 sheet to fit its container width on screen. */
  fitPreview?: boolean;
}

interface ReceiptCopyProps {
  bill: Bill;
  branch?: Partial<Branch> | null;
  opts: ReceiptOptions;
  label: string;
  isShop: boolean;
  fullPage: boolean;
  ppSvg: string;
  lineSvg: string;
  lineCode?: string | null;
  debt: number;
}

function ReceiptCopy({
  bill,
  branch,
  opts,
  label,
  isShop,
  fullPage,
  ppSvg,
  lineSvg,
  lineCode,
  debt,
}: ReceiptCopyProps) {
  const shop = formatShopInfo(branch);
  const snap = bill.snapshot || {};
  const customerName = `${snap.prefix || 'คุณ'}${snap.name || ''}`.trim();
  const netTotal = billNetTotal(bill);
  const title = receiptTitle(bill);
  const billNo = receiptNumber(bill);
  const dateStr = formatDateFullBE(bill.bill_at);
  const timeStr = formatTimeHM(bill.bill_at);

  const taxId =
    branch?.id && opts.taxids && branch.id in opts.taxids
      ? opts.taxids[branch.id]
      : opts.taxid || '';

  const paysByMethod = useMemo(() => {
    const acc: Record<string, number> = {};
    for (const p of activePayments(bill)) {
      const m = p.method || 'เงินสด';
      const amt = p.kind === 'refund' ? -Math.abs(Number(p.amount) || 0) : Number(p.amount) || 0;
      acc[m] = round2((acc[m] || 0) + amt);
    }
    return Object.entries(acc);
  }, [bill]);

  const showQr = !isShop || Boolean(opts.shopQr);
  const items = bill.items || [];

  return (
    <section className={`rcx-copy${fullPage ? ' full' : ''}`}>
      <header className="rcx-h">
        {Boolean(opts.logo) && (
          <div className="rcx-logo" style={{ background: '#fff', border: 'none', padding: 0, overflow: 'hidden' }}>
            <img
              src="/logo.png"
              alt="ตรอ."
              style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
            />
          </div>
        )}
        <div className="rcx-shop">
          <b>{shop.title}</b>
          {shop.address && <div>{shop.address}</div>}
          <div>
            {[shop.phone && `โทร ${shop.phone}`, taxId && `เลขประจำตัวผู้เสียภาษี ${taxId}`]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        <div className="rcx-doc">
          <div className="rcx-t">{title}</div>
          <span className={`rcx-lbl${isShop ? ' shop' : ''}`}>{label}</span>
          <table>
            <tbody>
              <tr>
                <th>เลขที่</th>
                <td>{billNo}</td>
              </tr>
              <tr>
                <th>วันที่</th>
                <td>
                  {dateStr}
                  {timeStr ? ` ${timeStr} น.` : ''}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </header>

      <div className="rcx-info">
        <div>
          <span>ลูกค้า</span>
          <b>{customerName || '–'}</b>
          {snap.tel && <em>โทร {snap.tel}</em>}
          {snap.addr && <em>{snap.addr}</em>}
        </div>
        <div>
          <span>ข้อมูลรถ</span>
          <b>
            {snap.plate || '–'} {snap.prov || ''}
          </b>
          <em>{[snap.type, snap.model].filter(Boolean).join(' · ') || '–'}</em>
        </div>
      </div>

      <table className="rcx-tbl">
        <thead>
          <tr>
            <th className="c">ลำดับ</th>
            <th>รายการ</th>
            <th className="r">จำนวนเงิน (บาท)</th>
          </tr>
        </thead>
        <tbody>
          {items.map(([itemLabel, amount], idx) => (
            <tr key={`${itemLabel}-${idx}`}>
              <td className="c">{idx + 1}</td>
              <td>{itemLabel}</td>
              <td className="r">{money(amount)}</td>
            </tr>
          ))}
          {bill.discount > 0 && (
            <tr>
              <td />
              <td>ส่วนลด</td>
              <td className="r">-{money(bill.discount)}</td>
            </tr>
          )}
          {bill.refund_total > 0 && (
            <tr>
              <td />
              <td>คืนเงิน / ปรับลดยอด</td>
              <td className="r">-{money(bill.refund_total)}</td>
            </tr>
          )}
        </tbody>
        {bill.note && (
          <tbody className="rcx-note">
            <tr>
              <td colSpan={3}>
                <span>หมายเหตุ</span> {bill.note}
              </td>
            </tr>
          </tbody>
        )}
        <tfoot>
          <tr>
            <td colSpan={2} className="rcx-words">
              ({bahtText(netTotal)})
            </td>
            <td className="r">
              <span>รวมสุทธิ</span>
              <b>{money(netTotal)}</b>
            </td>
          </tr>
        </tfoot>
      </table>

      <div className="rcx-bot">
        <div className="rcx-pay">
          {paysByMethod.length > 0 ? (
            paysByMethod.map(([method, amount]) => (
              <div key={method}>
                <span>ชำระ{method}</span>
                <b>{money(amount)}</b>
              </div>
            ))
          ) : (
            <div>
              <span>ชำระแล้ว</span>
              <b>0.00</b>
            </div>
          )}
          {debt > 0.004 ? (
            <div className="due">
              <span>ค้างชำระ</span>
              <b>{money(debt)}</b>
            </div>
          ) : (
            <div className="ok">
              <span>สถานะ</span>
              <b>ชำระครบแล้ว</b>
            </div>
          )}
        </div>

        {showQr && ppSvg && (
          <div className="rcx-qr">
            <div className="q" dangerouslySetInnerHTML={{ __html: ppSvg }} />
            <small>
              สแกนจ่ายยอดค้าง
              <br />
              {money(debt)} บาท
            </small>
          </div>
        )}

        {showQr && lineSvg && lineCode && (
          <div className="rcx-qr">
            <div className="q" dangerouslySetInnerHTML={{ __html: lineSvg }} />
            <small>
              รับแจ้งเตือนทาง LINE
              <br />
              รหัส <b>{lineCode}</b>
            </small>
          </div>
        )}

        {Boolean(opts.sign) && (
          <div className="rcx-sign">
            <div>
              <i />
              <span>ผู้รับเงิน</span>
            </div>
            <div>
              <i />
              <span>ผู้ชำระเงิน</span>
            </div>
          </div>
        )}
      </div>

      {opts.foot && <div className="rcx-foot">{opts.foot}</div>}
    </section>
  );
}

/**
 * Exact A4 half-page split receipt (ต้นฉบับลูกค้า / สำเนาสำหรับร้าน + เส้นปะให้ฉีก + PromptPay QR)
 * plus full A4 and 80mm thermal slip modes.
 */
export function ReceiptPrint({
  bill,
  branch,
  options,
  mode = 'a4',
  lineOaId,
  lineCode,
  customerLinkedLine = false,
  fitPreview = true,
}: ReceiptPrintProps) {
  const opts: ReceiptOptions = { ...DEFAULT_RECEIPT_OPTIONS, ...options };
  const shop = formatShopInfo(branch);
  const netTotal = billNetTotal(bill);
  const paid = billPaidTotal(bill);
  const debt = Math.max(0, round2(netTotal - paid));

  const ppSvg = useMemo(() => {
    if (!opts.pp || debt <= 0.004 || !shop.promptpay) return '';
    return makeQrSvg(buildPromptPayPayload(shop.promptpay, debt));
  }, [opts.pp, debt, shop.promptpay]);

  const lineSvg = useMemo(() => {
    if (!opts.line || customerLinkedLine || !lineOaId?.trim() || !lineCode) return '';
    const oa = lineOaId.trim().startsWith('@') ? lineOaId.trim() : `@${lineOaId.trim()}`;
    const url = `https://line.me/R/oaMessage/${encodeURIComponent(oa)}/?${encodeURIComponent(`รหัส ${lineCode}`)}`;
    return makeQrSvg(url);
  }, [opts.line, customerLinkedLine, lineOaId, lineCode]);

  const wrapRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [scaledHeight, setScaledHeight] = useState<number | undefined>(undefined);

  // ทุกครั้งที่เนื้อหาเปลี่ยน และอีกครั้งเมื่อฟอนต์โหลดเสร็จ
  useLayoutEffect(() => {
    if (sheetRef.current) shrinkToFit(sheetRef.current);
  });
  useEffect(() => {
    let alive = true;
    void document.fonts?.ready.then(() => {
      if (alive && sheetRef.current) shrinkToFit(sheetRef.current);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (mode !== 'a4' || !fitPreview) {
      setScale(1);
      setScaledHeight(undefined);
      return;
    }
    const update = () => {
      const wrap = wrapRef.current;
      const sheet = sheetRef.current;
      if (!wrap || !sheet) return;
      const w = sheet.offsetWidth;
      const h = sheet.offsetHeight;
      if (!w || !h) return;
      const s = Math.min(1, wrap.clientWidth / w);
      setScale(s);
      setScaledHeight(Math.ceil(h * s));
    };
    update();
    const ro = new ResizeObserver(update);
    if (wrapRef.current) ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, [mode, fitPreview, opts.a4]);

  if (mode === 'slip') {
    const snap = bill.snapshot || {};
    return (
      <div className="rcx-slip">
        <div className="text-center">
          <div className="font-bold text-slate-900">{shop.title}</div>
          {shop.address && <div className="text-[11px] text-slate-600">{shop.address}</div>}
          {shop.phone && <div className="text-[11px] text-slate-600">โทร {shop.phone}</div>}
        </div>
        <div className="my-2 border-y border-dashed border-slate-300 py-1 text-center font-bold text-slate-900">
          {receiptTitle(bill)}
        </div>
        <div className="flex justify-between text-[11px] text-slate-600">
          <span>เลขที่ {receiptNumber(bill)}</span>
          <span>
            {formatDateFullBE(bill.bill_at)} {formatTimeHM(bill.bill_at)}
          </span>
        </div>
        <div className="mt-1 text-[11px] text-slate-700">
          ทะเบียน {snap.plate || '–'} {snap.prov || ''} · {(snap.prefix || 'คุณ') + (snap.name || '')}
        </div>
        <div className="my-2 space-y-1 border-y border-dashed border-slate-300 py-2 text-xs">
          {(bill.items || []).map(([itemLabel, amount], idx) => (
            <div key={`${itemLabel}-${idx}`} className="flex justify-between gap-2">
              <span>{itemLabel}</span>
              <span className="tabular-nums">{money(amount)}</span>
            </div>
          ))}
          {bill.discount > 0 && (
            <div className="flex justify-between gap-2">
              <span>ส่วนลด</span>
              <span className="tabular-nums">-{money(bill.discount)}</span>
            </div>
          )}
          {bill.refund_total > 0 && (
            <div className="flex justify-between gap-2">
              <span>คืนเงิน</span>
              <span className="tabular-nums">-{money(bill.refund_total)}</span>
            </div>
          )}
        </div>
        <div className="flex justify-between text-sm font-bold">
          <span>รวมสุทธิ</span>
          <span className="tabular-nums">{money(netTotal)}</span>
        </div>
        <div className="text-right text-[10px] text-slate-500">({bahtText(netTotal)})</div>
        <div className="mt-1 flex justify-between text-xs text-slate-600">
          <span>รับเงินแล้ว</span>
          <span className="tabular-nums">{money(paid)}</span>
        </div>
        {debt > 0.004 && (
          <div className="flex justify-between text-xs font-semibold text-rose-700">
            <span>ค้างชำระ</span>
            <span className="tabular-nums">{money(debt)}</span>
          </div>
        )}
        {ppSvg && (
          <div className="mt-2 flex flex-col items-center">
            <div className="h-28 w-28" dangerouslySetInnerHTML={{ __html: ppSvg }} />
            <div className="text-[10px] text-slate-600">สแกนจ่ายยอดค้าง {money(debt)} บาท</div>
          </div>
        )}
        {opts.foot && <div className="mt-3 text-center text-[11px] text-slate-500">{opts.foot}</div>}
      </div>
    );
  }

  const sheet = (
    <div
      ref={sheetRef}
      className="rcx-a4"
      style={fitPreview ? { transform: `scale(${scale})` } : undefined}
    >
      {opts.a4 === 'full' ? (
        <ReceiptCopy
          bill={bill}
          branch={branch}
          opts={opts}
          label="ต้นฉบับ"
          isShop={false}
          fullPage
          ppSvg={ppSvg}
          lineSvg={lineSvg}
          lineCode={lineCode}
          debt={debt}
        />
      ) : (
        <>
          <ReceiptCopy
            bill={bill}
            branch={branch}
            opts={opts}
            label="สำหรับลูกค้า"
            isShop={false}
            fullPage={false}
            ppSvg={ppSvg}
            lineSvg={lineSvg}
            lineCode={lineCode}
            debt={debt}
          />
          <div className="rcx-cut">
            <span>✂ ฉีกตามรอยปะ</span>
          </div>
          <ReceiptCopy
            bill={bill}
            branch={branch}
            opts={opts}
            label="สำหรับร้าน (สำเนา)"
            isShop
            fullPage={false}
            ppSvg={ppSvg}
            lineSvg={lineSvg}
            lineCode={lineCode}
            debt={debt}
          />
        </>
      )}
    </div>
  );

  if (!fitPreview) return sheet;

  return (
    <div ref={wrapRef} className="rcx-wrap" style={{ height: scaledHeight }}>
      {sheet}
    </div>
  );
}

export interface ReceiptPrintModalProps {
  open: boolean;
  onClose: () => void;
  bill: Bill | null;
  branch?: Partial<Branch> | null;
  options?: Partial<ReceiptOptions>;
  lineOaId?: string;
  /** Optional post-save summary banner (change & paid amount). */
  afterSave?: { paid: number; change: number };
}

/**
 * Interactive receipt preview & A4 print modal.
 * Uses a dedicated print portal on `document.body` so `window.print()` prints ONLY the crisp A4 receipt.
 */
export function ReceiptPrintModal({
  open,
  onClose,
  bill,
  branch,
  options,
  lineOaId,
  afterSave,
}: ReceiptPrintModalProps) {
  const [mode, setMode] = useState<'a4' | 'slip'>('a4');
  const [printing, setPrinting] = useState(false);
  const [lineLink, setLineLink] = useState<{ code: string | null; linked: boolean }>({
    code: null,
    linked: false,
  });
  const [lineLoading, setLineLoading] = useState(false);

  // รหัสผูก LINE ของลูกค้าในบิลนี้ (ไม่ขึ้นถ้าผูกไว้แล้ว)
  const customerId = bill?.customer_id ?? null;
  const wantLine = open && options?.line !== false && Boolean(lineOaId?.trim()) && customerId !== null;
  useEffect(() => {
    setLineLink({ code: null, linked: false });
    if (!wantLine) return;
    let alive = true;
    setLineLoading(true);
    void (async () => {
      try {
        const cust = await api
          .from<{ line_user_id: string | null }>('customers')
          .select('line_user_id')
          .eq('id', customerId)
          .single();
        if (cust.error || !alive) return;
        if (cust.data?.line_user_id) {
          setLineLink({ code: null, linked: true });
          return;
        }
        const res = await api.rpc<string>('line_code_for', { p_customer: customerId });
        if (alive && !res.error) setLineLink({ code: res.data, linked: false });
      } finally {
        if (alive) setLineLoading(false);
      }
    })();
    return () => {
      alive = false;
      setLineLoading(false);
    };
  }, [wantLine, customerId]);

  const handlePrint = () => {
    setPrinting(true);
    document.body.classList.add('printing-receipt');
    window.setTimeout(() => {
      try {
        window.print();
      } finally {
        document.body.classList.remove('printing-receipt');
        setPrinting(false);
      }
    }, 80);
  };

  if (!bill) return null;

  const opts: ReceiptOptions = { ...DEFAULT_RECEIPT_OPTIONS, ...options };
  const netTotal = billNetTotal(bill);
  const debt = Math.max(0, round2(netTotal - billPaidTotal(bill)));
  const shop = formatShopInfo(branch);

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        size={mode === 'a4' ? 'a4' : 'sm'}
        title={
          <span className="flex items-center gap-2">
            <Receipt className="h-5 w-5 text-sky-600" />
            {afterSave ? 'บันทึกบิลแล้ว · ' : ''}
            {receiptTitle(bill)} {mode === 'a4' ? 'แบบ A4' : 'แบบม้วน 80 มม.'}
          </span>
        }
        subtitle={
          mode === 'a4' && opts.a4 === 'half'
            ? 'แบ่งครึ่งหน้ากระดาษ A4 (ครึ่งบนลูกค้า · ครึ่งล่างสำเนาสำหรับร้าน)'
            : undefined
        }
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMode((m) => (m === 'a4' ? 'slip' : 'a4'))}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <FileText className="h-4 w-4 text-slate-500" />
                {mode === 'a4' ? 'สลับเป็นแบบม้วน' : 'สลับเป็น A4'}
              </button>
              {debt > 0.004 && !shop.promptpay && (
                <span className="inline-flex items-center gap-1 text-xs text-amber-700">
                  <QrCode className="h-3.5 w-3.5" />
                  ยังไม่ได้ตั้งค่าเบอร์พร้อมเพย์ของสาขา
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                ปิด
              </button>
              <button
                type="button"
                onClick={handlePrint}
                disabled={lineLoading}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-sky-700"
              >
                <Printer className="h-4 w-4" />
                พิมพ์{mode === 'a4' ? ' (A4)' : ''}
              </button>
            </div>
          </div>
        }
      >
        {bill.status === 'void' ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            บิลนี้ถูกยกเลิกแล้ว ไม่สามารถพิมพ์ใบเสร็จได้
            {bill.void_reason && <div className="mt-1">เหตุผล: {bill.void_reason}</div>}
          </div>
        ) : (
          <div className="space-y-3">
            {afterSave && (
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
                <span>
                  เลขที่ <b>{receiptNumber(bill)}</b>
                </span>
                <span>
                  ยอดรวม <b className="tabular-nums">{money(netTotal)}</b> บาท
                </span>
                {afterSave.paid > 0 && (
                  <>
                    <span>
                      รับเงิน <b className="tabular-nums">{money(afterSave.paid)}</b> บาท
                    </span>
                    <span className="text-emerald-700">
                      เงินทอน <b className="text-base tabular-nums">{money(afterSave.change)}</b> บาท
                    </span>
                  </>
                )}
              </div>
            )}

            <ReceiptPrint
              bill={bill}
              branch={branch}
              options={opts}
              mode={mode}
              lineOaId={lineOaId}
              lineCode={lineLink.code}
              customerLinkedLine={lineLink.linked}
              fitPreview
            />
          </div>
        )}
      </Modal>

      {printing &&
        createPortal(
          <div className="rcx-print-root">
            <ReceiptPrint
              bill={bill}
              branch={branch}
              options={opts}
              mode={mode}
              lineOaId={lineOaId}
              lineCode={lineLink.code}
              customerLinkedLine={lineLink.linked}
              fitPreview={false}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
