import { useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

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

/** ช่องจังหวัด: กดแล้วมีรายการให้เลือกเปิดลงล่าง พิมพ์เพื่อกรองได้ */
export default function ProvinceInput({ id, value, onChange, placeholder = 'เลือกจังหวัด', className = '' }: Props) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const list = useMemo(() => {
    const q = value.trim();
    if (!typed || !q) return PROVINCES;
    return PROVINCES.filter((p) => p.includes(q));
  }, [value, typed]);

  const pick = (p: string) => {
    onChange(p);
    setOpen(false);
    setTyped(false);
  };

  const openAtValue = () => {
    setOpen(true);
    setTyped(false);
    setActive(Math.max(0, PROVINCES.indexOf(value)));
  };

  const move = (d: number) => {
    const n = Math.max(0, Math.min(list.length - 1, active + d));
    setActive(n);
    listRef.current?.children[n]?.scrollIntoView({ block: 'nearest' });
  };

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
        onFocus={(e) => {
          e.target.select();
          openAtValue();
        }}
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
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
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
              className={`flex min-h-[40px] cursor-pointer items-center px-3 text-sm ${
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
