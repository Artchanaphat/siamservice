import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { Modal } from './Modal.tsx';

/** จังหวัดที่เจอบ่อยขึ้นก่อน ที่เหลือเรียงตามตัวอักษร (เบตงมีป้ายทะเบียนของตัวเอง) */
const COMMON = ['นราธิวาส', 'ปัตตานี', 'ยะลา', 'เบตง', 'สงขลา', 'กรุงเทพมหานคร', 'นครศรีธรรมราช', 'สุราษฎร์ธานี', 'ภูเก็ต', 'เชียงใหม่'];
const OTHERS = [
  'กระบี่', 'กาญจนบุรี', 'กาฬสินธุ์', 'กำแพงเพชร', 'ขอนแก่น', 'จันทบุรี', 'ฉะเชิงเทรา', 'ชลบุรี', 'ชัยนาท', 'ชัยภูมิ', 'ชุมพร',
  'เชียงราย', 'ตรัง', 'ตราด', 'ตาก', 'นครนายก', 'นครปฐม', 'นครพนม', 'นครราชสีมา', 'นครสวรรค์', 'นนทบุรี', 'น่าน', 'บึงกาฬ',
  'บุรีรัมย์', 'ปทุมธานี', 'ประจวบคีรีขันธ์', 'ปราจีนบุรี', 'พระนครศรีอยุธยา', 'พะเยา', 'พังงา', 'พัทลุง', 'พิจิตร', 'พิษณุโลก',
  'เพชรบุรี', 'เพชรบูรณ์', 'แพร่', 'มหาสารคาม', 'มุกดาหาร', 'แม่ฮ่องสอน', 'ยโสธร', 'ร้อยเอ็ด', 'ระนอง', 'ระยอง', 'ราชบุรี',
  'ลพบุรี', 'ลำปาง', 'ลำพูน', 'เลย', 'ศรีสะเกษ', 'สกลนคร', 'สตูล', 'สมุทรปราการ', 'สมุทรสงคราม', 'สมุทรสาคร', 'สระแก้ว',
  'สระบุรี', 'สิงห์บุรี', 'สุโขทัย', 'สุพรรณบุรี', 'สุรินทร์', 'หนองคาย', 'หนองบัวลำภู', 'อ่างทอง', 'อำนาจเจริญ', 'อุดรธานี',
  'อุตรดิตถ์', 'อุทัยธานี', 'อุบลราชธานี',
];
export const PROVINCES = [...COMMON, ...OTHERS];

interface Props {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}

function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 639px)').matches : false,
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return narrow;
}

/** ช่องจังหวัด: บนคอมเปิดรายการลงล่างพิมพ์กรองได้ บนมือถือเปิดหน้าต่างเลือกครบ 77 จังหวัด+เบตงไม่โดนแป้นพิมพ์บัง */
export default function ProvinceInput({ id, value, onChange, placeholder = 'เลือกจังหวัด', className = '' }: Props) {
  const isMobile = useIsNarrow();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [mobileQuery, setMobileQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const list = useMemo(() => {
    const q = (isMobile ? mobileQuery : value).trim();
    if (!q || (!isMobile && !typed)) return PROVINCES;
    return PROVINCES.filter((p) => p.includes(q));
  }, [isMobile, mobileQuery, value, typed]);

  const pick = (p: string) => {
    onChange(p);
    setOpen(false);
    setTyped(false);
    setMobileQuery('');
  };

  const openAtValue = () => {
    setOpen(true);
    setTyped(false);
    setMobileQuery('');
    setActive(Math.max(0, PROVINCES.indexOf(value)));
  };

  const move = (d: number) => {
    const n = Math.max(0, Math.min(list.length - 1, active + d));
    setActive(n);
    listRef.current?.children[n]?.scrollIntoView({ block: 'nearest' });
  };

  if (isMobile) {
    return (
      <div className="relative">
        <button
          id={id}
          type="button"
          onClick={openAtValue}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={`saas-input flex w-full items-center justify-between gap-2 text-left ${className}`}
        >
          <span className={value ? 'truncate text-slate-900' : 'truncate text-slate-400'}>
            {value || placeholder}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
        </button>

        <Modal
          open={open}
          onClose={() => {
            setOpen(false);
            setMobileQuery('');
          }}
          size="md"
          title="เลือกจังหวัด"
        >
          <div className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                autoComplete="off"
                value={mobileQuery}
                onChange={(e) => setMobileQuery(e.target.value)}
                placeholder="พิมพ์ชื่อจังหวัดเพื่อค้นหา"
                className="saas-input pl-9 pr-11"
              />
              {mobileQuery && (
                <button
                  type="button"
                  onClick={() => setMobileQuery('')}
                  aria-label="ล้างคำค้นหา"
                  className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {!mobileQuery.trim() && (
              <div>
                <p className="mb-1.5 text-xs font-semibold text-slate-500">จังหวัดที่ใช้บ่อย</p>
                <div className="flex flex-wrap gap-1.5">
                  {COMMON.map((p) => {
                    const selected = p === value;
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => pick(p)}
                        className={`min-h-[44px] rounded-lg border px-3 text-sm font-medium transition-colors ${
                          selected
                            ? 'border-sky-600 bg-sky-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-sky-300 hover:bg-sky-50'
                        }`}
                      >
                        {p}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <p className="mb-1.5 text-xs font-semibold text-slate-500">
                {mobileQuery.trim() ? `ผลการค้นหา (${list.length})` : `ทุกจังหวัด (${PROVINCES.length})`}
              </p>
              {list.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">ไม่พบจังหวัดที่ค้นหา</p>
              ) : (
                <ul className="max-h-[45vh] divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                  {list.map((p) => (
                    <li key={p}>
                      <button
                        type="button"
                        onClick={() => pick(p)}
                        className={`flex min-h-[44px] w-full items-center justify-between px-3.5 text-left text-sm ${
                          p === value ? 'bg-sky-50 font-semibold text-sky-800' : 'text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        <span>{p}</span>
                        {p === value && <span className="text-xs text-sky-700">เลือกอยู่</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Modal>
      </div>
    );
  }

  return (
    <div className="relative">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onFocus={openAtValue}
        onClick={() => !open && openAtValue()}
        onBlur={() => {
          setOpen(false);
          setTyped(false);
        }}
        onChange={(e) => {
          onChange(e.target.value);
          setTyped(true);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) openAtValue(); else move(1); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
          else if (e.key === 'Enter' && open && list[active]) { e.preventDefault(); pick(list[active]); }
          else if (e.key === 'Escape') setOpen(false);
        }}
        className={`saas-input pr-9 ${className}`}
      />
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      {open && list.length > 0 && (
        <ul
          ref={listRef}
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
        >
          {list.map((p, i) => (
            <li
              key={p}
              role="option"
              aria-selected={p === value}
              // กดก่อนช่องเสียโฟกัส
              onMouseDown={(e) => {
                e.preventDefault();
                pick(p);
              }}
              onMouseEnter={() => setActive(i)}
              className={`flex min-h-[44px] cursor-pointer items-center px-3 text-sm ${
                i === active ? 'bg-sky-50 text-sky-800' : 'text-slate-800'
              } ${p === value ? 'font-semibold' : ''} ${!typed && i === COMMON.length - 1 ? 'border-b border-slate-100' : ''}`}
            >
              {p}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
