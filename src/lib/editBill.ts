import type { Bill, BillSnapshot, Customer, Vehicle } from './types.ts';
import { carTypeLabel } from './format.ts';

/** ช่องที่แก้ได้ในบิลที่บันทึกแล้ว (ยอดเงินไม่อยู่ในนี้ เพราะแก้ไม่ได้) */
export interface EditForm {
  plate: string;
  province: string;
  carType: string;
  brand: string;
  model: string;
  color: string;
  cc: string;
  weightKg: string;
  regDate: string;
  body: string;
  chassisNo: string;
  engineNo: string;
  prefix: string;
  firstName: string;
  lastName: string;
  tel: string;
  idCard: string;
  address: string;
  shortNote: string;
  contactName: string;
  contactTel: string;
  note: string;
  pickDate: string;
}

const LABELS: Record<keyof EditForm, string> = {
  plate: 'ทะเบียน',
  province: 'จังหวัด',
  carType: 'ประเภทรถ',
  brand: 'ยี่ห้อ',
  model: 'รุ่น',
  color: 'สี',
  cc: 'CC',
  weightKg: 'น้ำหนักรถ',
  regDate: 'วันจดทะเบียน',
  body: 'ลักษณะรถ',
  chassisNo: 'เลขตัวถัง',
  engineNo: 'เลขเครื่อง',
  prefix: 'คำนำหน้า',
  firstName: 'ชื่อลูกค้า',
  lastName: 'นามสกุล',
  tel: 'เบอร์โทร',
  idCard: 'เลขที่บัตร',
  address: 'ที่อยู่',
  shortNote: 'Short Note',
  contactName: 'ผู้มาติดต่อ',
  contactTel: 'เบอร์ผู้มาติดต่อ',
  note: 'หมายเหตุ',
  pickDate: 'วันนัดรับ',
};

const str = (v: unknown): string => (v == null ? '' : String(v)).trim();
const join = (a: string, b: string): string => [a, b].filter(Boolean).join(' ');
const wholeNumber = (v: string): number | null => Math.round(parseFloat(v.replace(/,/g, ''))) || null;

/** แยกคำแรกกับที่เหลือ ใช้ค่าจากทะเบียนหลักก่อนถ้าตรงกับที่บิลแสดง */
function splitPair(shown: string, a: string, b: string): [string, string] {
  if (!shown || shown === join(a, b)) return [a, b];
  const i = shown.indexOf(' ');
  return i < 0 ? [shown, ''] : [shown.slice(0, i), shown.slice(i + 1).trim()];
}

/** ค่าเริ่มต้นของฟอร์ม: ยึดข้อมูลที่อยู่บนบิลก่อน แล้วเติมจากข้อมูลรถและลูกค้า */
export function editFormFrom(bill: Bill, veh: Vehicle | null, cust: Customer | null): EditForm {
  const s: BillSnapshot = bill.snapshot || {};
  const [firstName, lastName] = splitPair(str(s.name), str(cust?.first_name), str(cust?.last_name));
  const [brand, model] = splitPair(str(s.model), str(veh?.brand), str(veh?.model));
  return {
    plate: str(s.plate) || str(veh?.plate),
    province: str(s.prov) || str(veh?.province),
    carType: str(s.ctype) || str(veh?.car_type),
    brand,
    model,
    color: str(veh?.color),
    cc: veh ? str(veh.cc) : str(s.cc),
    weightKg: str(veh?.weight_kg),
    regDate: str(veh?.reg_date).slice(0, 10),
    body: str(veh?.body),
    chassisNo: str(veh?.chassis_no),
    engineNo: str(veh?.engine_no),
    prefix: str(s.prefix) || str(cust?.prefix),
    firstName,
    lastName,
    tel: str(s.tel) || str(cust?.tel),
    idCard: str(cust?.id_card),
    address: str(s.addr) || str(cust?.address),
    shortNote: str(s.note) || str(cust?.short_note),
    contactName: str(s.ctn),
    contactTel: str(s.ctt),
    note: str(bill.note),
    pickDate: str(bill.pick_date).slice(0, 10),
  };
}

/**
 * สร้างคำสั่ง edit_bill โดยส่งเฉพาะช่องที่แก้จริง
 * ข้อมูลลูกค้า/รถที่ใหม่กว่าบิลจึงไม่ถูกค่าเก่าในบิลเขียนทับ
 */
export function buildEdit(
  bill: Bill,
  veh: Vehicle | null,
  cust: Customer | null,
  form: EditForm,
): { payload: Record<string, unknown> | null; error?: string } {
  const base = editFormFrom(bill, veh, cust);
  const f = { ...form };
  const keys = Object.keys(LABELS) as (keyof EditForm)[];
  for (const k of keys) f[k] = str(f[k]);

  if (!f.plate) return { payload: null, error: 'กรุณากรอกทะเบียนรถ' };
  if (!f.firstName && base.firstName) return { payload: null, error: 'กรุณากรอกชื่อลูกค้า' };

  const changed = keys.filter((k) => f[k] !== base[k]);
  if (!changed.length) return { payload: null };
  const has = (...ks: (keyof EditForm)[]): boolean => ks.some((k) => changed.includes(k));

  const cc = wholeNumber(f.cc);
  const weight = wholeNumber(f.weightKg);
  const snapshot: BillSnapshot = { ...bill.snapshot };
  const v: Record<string, unknown> = {};
  const c: Record<string, unknown> = {};

  if (has('plate')) snapshot.plate = v.plate = f.plate;
  if (has('province')) snapshot.prov = v.province = f.province;
  if (has('carType')) {
    snapshot.ctype = v.car_type = f.carType;
    snapshot.type = carTypeLabel(f.carType);
  }
  if (has('brand', 'model')) {
    v.brand = f.brand;
    v.model = f.model;
    snapshot.model = join(f.brand, f.model);
  }
  if (has('cc')) v.cc = cc;
  if (has('weightKg')) v.weight_kg = weight;
  if (has('cc', 'weightKg')) snapshot.cc = str(cc ?? weight);
  if (has('color')) v.color = f.color;
  if (has('regDate')) v.reg_date = f.regDate || null;
  if (has('body')) v.body = f.body;
  if (has('chassisNo')) v.chassis_no = f.chassisNo;
  if (has('engineNo')) v.engine_no = f.engineNo;

  if (has('prefix')) snapshot.prefix = c.prefix = f.prefix;
  if (has('firstName', 'lastName')) {
    c.first_name = f.firstName;
    c.last_name = f.lastName;
    snapshot.name = join(f.firstName, f.lastName);
  }
  if (has('tel')) snapshot.tel = c.tel = f.tel;
  if (has('idCard')) c.id_card = f.idCard;
  if (has('address')) snapshot.addr = c.address = f.address;
  if (has('shortNote')) snapshot.note = c.short_note = f.shortNote;
  if (has('contactName')) snapshot.ctn = f.contactName;
  if (has('contactTel')) snapshot.ctt = f.contactTel;

  const vehId = veh && Object.keys(v).length ? veh.id : null;
  const custId = cust && Object.keys(c).length ? cust.id : null;
  return {
    payload: {
      bill_id: bill.id,
      what: 'แก้ไขข้อมูล: ' + changed.map((k) => LABELS[k]).join(', '),
      snapshot,
      note: f.note,
      ...(has('pickDate') ? { pick_date: f.pickDate || null } : {}),
      veh_id: vehId,
      veh: vehId ? v : null,
      cust_id: custId,
      cust: custId ? c : null,
    },
  };
}
