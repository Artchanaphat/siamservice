import { useEffect, useMemo, useState } from 'react';
import { Download, Image as ImageIcon } from 'lucide-react';
import { api, friendlyErr } from '../lib/api.ts';
import { downloadCsv } from '../lib/csv.ts';
import { formatDateThai, money, round2 } from '../lib/format.ts';
import { changeText } from '../lib/report.ts';
import { Modal } from './Modal.tsx';

export interface ExpenseTarget {
  from: string;
  to: string;
  label: string;
  prev: { from: string; to: string; label: string; word: string } | null;
}

interface Cat {
  category: string;
  amt: number;
  n: number;
  prev: number;
  prev_n: number;
}

interface Item {
  id: number;
  exp_date: string;
  category: string;
  amount: number;
  note: string;
  by_name: string;
  paid_from: string;
  drawer_staff: string;
  br: string;
  has_photo: boolean;
  vendor?: string;
  receipt_no?: string;
  wht_rate?: number;
  wht_amount?: number;
}

interface Breakdown {
  cats: Cat[];
  has_prev: boolean;
  items: Item[];
  more: boolean;
}

const PAID_FROM: Record<string, string> = {
  drawer: 'เงินสดในลิ้นชัก',
  bank: 'โอนจากบัญชีร้าน',
  owner: 'เจ้าของจ่ายเอง',
};

const paidFrom = (i: Item) =>
  (PAID_FROM[i.paid_from] ?? '') + (i.paid_from === 'drawer' && i.drawer_staff ? ` (${i.drawer_staff})` : '');

const TONE = { up: 'text-rose-700', down: 'text-emerald-700', same: 'text-slate-500' } as const;

export function ExpenseDetail({
  target,
  branchId,
  branchName,
  onClose,
}: {
  target: ExpenseTarget | null;
  branchId: number | null;
  branchName: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<Breakdown | null>(null);
  const [error, setError] = useState('');
  const [cat, setCat] = useState<string | null>(null);
  const [photo, setPhoto] = useState<{ item: Item; src: string } | null>(null);
  const [photoLoading, setPhotoLoading] = useState<number | null>(null);
  const [photoErr, setPhotoErr] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!target) return;
    let alive = true;
    setData(null);
    setError('');
    setCat(null);
    api
      .rpc<Breakdown>('expense_breakdown', {
        p_from: target.from,
        p_to: target.to,
        p_pfrom: target.prev?.from ?? null,
        p_pto: target.prev?.to ?? null,
        p_branch: branchId,
      })
      .then((res) => {
        if (!alive) return;
        if (res.error || !res.data) throw new Error(res.error?.message || '');
        setData(res.data);
      })
      .catch((err) => alive && setError(friendlyErr(err, 'โหลดรายละเอียดรายจ่ายไม่สำเร็จ')));
    return () => {
      alive = false;
    };
  }, [target, branchId, retry]);

  const cats = useMemo(() => (data ? data.cats : []), [data]);
  const total = round2(cats.reduce((s, c) => s + c.amt, 0));
  const prevTotal = round2(cats.reduce((s, c) => s + c.prev, 0));
  const items = useMemo(() => (data ? data.items.filter((i) => cat === null || i.category === cat) : []), [data, cat]);
  const itemsTotal = round2(items.reduce((s, i) => s + Number(i.amount), 0));
  const allWhtTotal = useMemo(
    () => round2((data?.items ?? []).reduce((s, i) => s + (Number(i.wht_amount) || 0), 0)),
    [data],
  );
  const itemsWhtTotal = useMemo(
    () => round2(items.reduce((s, i) => s + (Number(i.wht_amount) || 0), 0)),
    [items],
  );
  const showPrev = Boolean(target?.prev && data?.has_prev);
  const word = target?.prev?.word ?? '';

  const openPhoto = async (item: Item) => {
    setPhotoLoading(item.id);
    setPhotoErr('');
    try {
      const res = await api.from<{ photo: string }>('expenses').select('photo').eq('id', item.id).maybeSingle();
      if (res.error) throw new Error(res.error.message);
      const src = res.data?.photo || '';
      if (!/^data:image\//.test(src)) throw new Error('ไม่พบรูปของรายการนี้');
      setPhoto({ item, src });
    } catch (err) {
      setPhotoErr(friendlyErr(err, 'เปิดรูปไม่สำเร็จ'));
    } finally {
      setPhotoLoading(null);
    }
  };

  const exportCsv = () => {
    if (!target) return;
    downloadCsv(
      `siamservice-expenses-${target.from}-${target.to}.csv`,
      ['วันที่', 'หมวด', 'ผู้ขาย', 'เลขที่ใบเสร็จ', 'จำนวนเงิน', 'หัก ณ ที่จ่าย', 'สาขา', 'จ่ายจาก', 'หมายเหตุ', 'ผู้บันทึก'],
      items.map((i) => [
        formatDateThai(i.exp_date),
        i.category,
        i.vendor || '',
        i.receipt_no || '',
        i.amount,
        round2(Number(i.wht_amount) || 0),
        i.br,
        paidFrom(i),
        i.note,
        i.by_name,
      ]),
    );
  };

  return (
    <>
      <Modal
        open={Boolean(target)}
        onClose={onClose}
        size="xl"
        title={`รายจ่าย ${target?.label ?? ''}`}
        subtitle={`${branchName} · หน่วยเป็นบาท`}
        footer={
          <>
            <button type="button" disabled={!items.length} onClick={exportCsv} className="saas-btn-secondary min-h-[42px]">
              <Download className="h-4 w-4" />
              ไฟล์ Excel
            </button>
            <button type="button" onClick={onClose} className="saas-btn-primary min-h-[42px]">
              ปิด
            </button>
          </>
        }
      >
        {error ? (
          <div role="alert" className="saas-empty">
            <p>{error}</p>
            <button type="button" onClick={() => setRetry((n) => n + 1)} className="saas-btn-primary mt-3">
              ลองใหม่
            </button>
          </div>
        ) : !data ? (
          <p className="py-8 text-center text-sm text-slate-500">กำลังโหลดรายละเอียดรายจ่าย...</p>
        ) : cats.every((c) => c.n === 0) && cats.every((c) => c.prev_n === 0) ? (
          <p className="py-8 text-center text-sm text-slate-500">ไม่มีรายจ่ายในช่วงนี้</p>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="saas-stat-card min-w-0">
                <div className="saas-kpi-label">รวมรายจ่าย {target?.label}</div>
                <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">{money(total)}</div>
                {allWhtTotal > 0 && (
                  <div className="mt-1 text-xs font-medium tabular-nums text-slate-600">
                    หัก ณ ที่จ่ายรวม {money(allWhtTotal)} บาท
                  </div>
                )}
              </div>
              {showPrev && (
                <div className="saas-stat-card min-w-0">
                  <div className="saas-kpi-label">
                    {word} ({target?.prev?.label})
                  </div>
                  <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">{money(prevTotal)}</div>
                  <div className={`mt-1 text-sm font-semibold ${TONE[changeText(total, prevTotal).tone]}`}>
                    {changeText(total, prevTotal).text}
                  </div>
                </div>
              )}
            </div>

            <section aria-label="แยกตามหมวด">
              <h3 className="mb-2 text-sm font-bold text-slate-900">แยกตามหมวด (กดชื่อหมวดเพื่อดูเฉพาะหมวดนั้น)</h3>
              <table className="saas-table saas-table-stack text-sm">
                <thead>
                  <tr>
                    <th>หมวด</th>
                    <th className="text-right">ช่วงนี้</th>
                    {showPrev && <th className="text-right">{word}</th>}
                    {showPrev && <th className="text-right">เปลี่ยนแปลง</th>}
                  </tr>
                </thead>
                <tbody>
                  {cats.map((c) => {
                    const ch = changeText(c.amt, c.prev);
                    const on = cat === c.category;
                    return (
                      <tr key={c.category} className={on ? 'bg-sky-50' : undefined}>
                        <td>
                          <button
                            type="button"
                            aria-pressed={on}
                            disabled={c.n === 0}
                            onClick={() => setCat(on ? null : c.category)}
                            className="min-h-11 text-left font-semibold text-sky-700 underline-offset-2 hover:underline disabled:cursor-default disabled:text-slate-500 disabled:no-underline"
                          >
                            {c.category}
                            <span className="ml-1 text-xs font-normal text-slate-500">({c.n} รายการ)</span>
                          </button>
                        </td>
                        <td data-label="ช่วงนี้" className="text-right tabular-nums"><span>{money(c.amt)}</span></td>
                        {showPrev && <td data-label={word} className="text-right tabular-nums"><span>{money(c.prev)}</span></td>}
                        {showPrev && (
                          <td data-label="เปลี่ยนแปลง" className={`text-right tabular-nums ${TONE[ch.tone]}`}><span>{ch.text}</span></td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>

            <section aria-label="รายการรายจ่าย">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  {cat ? `รายการหมวด ${cat}` : 'ทุกรายการ'} ({items.length.toLocaleString('en-US')} รายการ รวม {money(itemsTotal)}
                  {itemsWhtTotal > 0 ? ` · หัก ณ ที่จ่าย ${money(itemsWhtTotal)}` : ''})
                </h3>
                {cat && (
                  <button type="button" onClick={() => setCat(null)} className="saas-btn-secondary min-h-[40px] px-3 text-xs">
                    แสดงทุกหมวด
                  </button>
                )}
              </div>
              {photoErr && (
                <p role="alert" className="mb-2 text-sm text-rose-700">
                  {photoErr}
                </p>
              )}
              {items.length === 0 ? (
                <p className="saas-empty text-sm">ไม่มีรายการในช่วงนี้</p>
              ) : (
                <table className="saas-table saas-table-stack text-sm">
                  <thead>
                    <tr>
                      <th>วันที่</th>
                      <th>หมวด</th>
                      <th className="text-right">จำนวนเงิน</th>
                      <th>รายละเอียด</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((i) => (
                      <tr key={i.id}>
                        <td className="whitespace-nowrap">{formatDateThai(i.exp_date)}</td>
                        <td data-label="หมวด"><span>{i.category}</span></td>
                        <td data-label="จำนวนเงิน" className="text-right font-semibold tabular-nums"><span>{money(i.amount)}</span></td>
                        <td data-label="รายละเอียด">
                          <span className="block min-w-0 text-slate-600 [overflow-wrap:anywhere]">
                            {[
                              branchId === null ? i.br : '',
                              i.vendor || '',
                              i.receipt_no ? `ใบเสร็จ ${i.receipt_no}` : '',
                              Number(i.wht_amount) > 0
                                ? `หัก ณ ที่จ่าย ${money(i.wht_amount)} บาท${i.wht_rate ? ` (${i.wht_rate}%)` : ''}`
                                : '',
                              paidFrom(i),
                              i.note,
                              i.by_name ? `บันทึกโดย ${i.by_name}` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                            {i.has_photo && (
                              <button
                                type="button"
                                disabled={photoLoading === i.id}
                                onClick={() => void openPhoto(i)}
                                className="ml-2 inline-flex min-h-9 items-center gap-1 font-semibold text-sky-700 hover:underline"
                              >
                                <ImageIcon className="h-4 w-4" />
                                {photoLoading === i.id ? 'กำลังเปิด...' : 'ดูรูป'}
                              </button>
                            )}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {data.more && (
                <p className="mt-2 text-xs text-slate-500">แสดง 1,000 รายการล่าสุด เลือกช่วงที่สั้นลงเพื่อดูรายการทั้งหมด</p>
              )}
            </section>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(photo)}
        onClose={() => setPhoto(null)}
        size="lg"
        title={photo ? `รูปหลักฐาน ${photo.item.category} ${money(photo.item.amount)} บาท` : ''}
        subtitle={photo ? formatDateThai(photo.item.exp_date) : undefined}
      >
        {photo && <img src={photo.src} alt="รูปหลักฐานรายจ่าย" className="mx-auto max-h-[70vh] max-w-full rounded-lg" />}
      </Modal>
    </>
  );
}
