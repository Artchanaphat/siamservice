const TITLES: Array<[RegExp, string]> = [
  [/^(?:นางสาว|น\.\s?ส\.)\s*(.+)$/, 'น.ส.'],
  [/^นาง\s*(.+)$/, 'นาง'],
  [/^นาย\s*(.+)$/, 'นาย'],
  [/^คุณ\s*(.+)$/, 'คุณ'],
  [/^บริษัท\s*(.+?)\s*จำกัด$/, 'บจก.'],
  [/^บจก\.\s*(.+)$/, 'บจก.'],
  [/^(?:ห้างหุ้นส่วนจำกัด|หจก\.)\s*(.+)$/, 'หจก.'],
];
/** สระหรือวรรณยุกต์ที่ขึ้นต้นคำไม่ได้ แปลว่าตัดกลางชื่อจริง เช่น คุณากร นายิกา */
const MID_WORD = /^[\u0E30-\u0E3A\u0E45-\u0E4E]/;

/** พิมพ์คำนำหน้าติดมากับชื่อ ให้ย้ายไปช่องคำนำหน้า (เฉพาะตอนที่ยังไม่ได้เลือกคำนำหน้าเอง) */
export function splitTitle(prefix: string, name: string): { prefix: string; name: string } {
  if (prefix !== 'คุณ') return { prefix, name };
  const text = name.trim();
  for (const [re, title] of TITLES) {
    const rest = text.match(re)?.[1];
    if (rest && !MID_WORD.test(rest)) return { prefix: title, name: rest };
  }
  return { prefix, name };
}
