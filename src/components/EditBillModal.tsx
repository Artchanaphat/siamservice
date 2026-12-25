import { useEffect, useState, type ReactNode } from 'react';
import { AlertCircle, Lock, Save } from 'lucide-react';
import { api, friendlyErr } from '../lib/api.ts';
import { buildEdit, editFormFrom, type EditForm } from '../lib/editBill.ts';
import { CAR_TYPES, money, receiptNumber } from '../lib/format.ts';
import type { Bill, Customer, Vehicle } from '../lib/types.ts';
import { Modal } from './Modal.tsx';
import { ThaiDateInput } from './ThaiDateInput.tsx';
import ProvinceInput from './ProvinceInput.tsx';
import { PickDateButtons } from './PickDateButtons.tsx';

interface EditBillModalProps {
  bill: Bill;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  /** จำนวนวันนัดรับมาตรฐานจากตั้งค่า (มีปุ่มให้กด) */
  pickDays?: number;
}

const PREFIXES = ['คุณ', 'นาย', 'นาง', 'น.ส.'];

export function EditBillModal({ bill, onClose, onSaved, pickDays = 3 }: EditBillModalProps) {
  const [veh, setVeh] = useState<Vehicle | null>(null);
  const [cust, setCust] = useState<Customer | null>(null);
  const [form, setForm] = useState<EditForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    const one = async <T,>(table: string, id: number | null): Promise<T | null> => {
      if (!id) return null;
      const res = await api.from<T>(table).select('*').eq('id', id).single();
      if (res.error) throw res.error;
      return res.data;
    };
    Promise.all([one<Vehicle>('vehicles', bill.vehicle_id), one<Customer>('customers', bill.customer_id)])
      .then(([v, c]) => {
        if (!alive) return;
        setVeh(v);
        setCust(c);
        setForm(editFormFrom(bill, v, c));
      })
      .catch((err) => alive && setError(friendlyErr(err, 'โหลดข้อมูลรถและลูกค้าไม่สำเร็จ')));
    return () => {
      alive = false;
    };
    // โหลดครั้งเดียวต่อบิล ไม่ให้ค่าที่กำลังพิมพ์ถูกทับ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill.id]);

  const handleSave = async () => {
    if (!form || saving) return;
    const { payload, error: invalid } = buildEdit(bill, veh, cust, form);
    if (invalid) {
      setError(invalid);
      return;
    }
    if (!payload) {
      setError('ยังไม่มีข้อมูลที่เปลี่ยน');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await api.bills.edit(payload);
      if (res.error) {
        setError(`${friendlyErr(res.error, 'บันทึกการแก้ไขไม่สำเร็จ')} ข้อมูลที่กรอกยังอยู่ในฟอร์ม`);
        return;
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(friendlyErr(err, 'บันทึกการแก้ไขไม่สำเร็จ'));
    } finally {
      setSaving(false);
    }
  };

  const field = (
    key: keyof EditForm,
    label: string,
    opts: { required?: boolean; mode?: 'numeric' | 'tel'; wide?: boolean } = {},
  ): ReactNode => (
    <div className={opts.wide ? 'sm:col-span-2' : undefined}>
      <label className="saas-label" htmlFor={`edit-${key}`}>
        {label} {opts.required && <span className="text-rose-500">*</span>}
      </label>
      {key === 'province' ? (
        <ProvinceInput id="edit-province" value={form!.province} onChange={(v) => setForm({ ...form!, province: v })} />
      ) : (
        <input
          id={`edit-${key}`}
          type="text"
          inputMode={opts.mode}
          value={form![key]}
          onChange={(e) => setForm({ ...form!, [key]: e.target.value })}
          className="saas-input"
        />
      )}
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      closeOnBackdrop={false}
      size="lg"
      title={`แก้ไขบิล ${receiptNumber(bill)}`}
      subtitle="ใช้เมื่อข้อมูลผิดเท่านั้น ไม่ใช่การเปิดบิลใหม่"
      footer={
        <>
          {error && (
            <div role="alert" className="mr-auto flex items-start gap-2 text-sm text-rose-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          <button type="button" onClick={onClose} disabled={saving} className="saas-btn-secondary">
            ยกเลิก
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!form || saving}
            className="saas-btn-primary"
          >
            <Save className="h-4 w-4" />
            {saving ? 'กำลังบันทึก...' : 'บันทึกการแก้ไข'}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            ยอดบิล {money(bill.total)} บาท แก้ไม่ได้ และการแก้ข้อมูลไม่นับเป็นรายได้ใหม่
            ข้อมูลรถและลูกค้าที่แก้จะเปลี่ยนในทะเบียนลูกค้าด้วย
          </span>
        </div>

        {!form && !error && <div className="py-8 text-center text-sm text-slate-400">กำลังโหลดข้อมูล...</div>}

        {form && (
          <>
            <section>
              <h3 className="mb-3 text-sm font-semibold text-slate-900">ข้อมูลลูกค้า</h3>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="saas-label" htmlFor="edit-prefix">
                    คำนำหน้า
                  </label>
                  <select
                    id="edit-prefix"
                    value={form.prefix}
                    onChange={(e) => setForm({ ...form, prefix: e.target.value })}
                    className="saas-select"
                  >
                    {[...new Set([form.prefix, ...PREFIXES])].map((p) => (
                      <option key={p} value={p}>
                        {p || 'ไม่ระบุ'}
                      </option>
                    ))}
                  </select>
                </div>
                {field('tel', 'เบอร์โทร', { mode: 'tel' })}
                {field('firstName', 'ชื่อ', { required: true })}
                {field('lastName', 'นามสกุล')}
                {field('address', 'ที่อยู่', { wide: true })}
                {field('idCard', 'เลขที่บัตร', { mode: 'numeric' })}
                {field('shortNote', 'Short Note')}
                {field('contactName', 'ผู้มาติดต่อ')}
                {field('contactTel', 'เบอร์ผู้มาติดต่อ', { mode: 'tel' })}
              </div>
            </section>

            <section className="border-t border-slate-100 pt-4">
              <h3 className="mb-3 text-sm font-semibold text-slate-900">ข้อมูลรถ</h3>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                {field('plate', 'ทะเบียนรถ', { required: true })}
                {field('province', 'จังหวัด')}
                <div className="sm:col-span-2">
                  <label className="saas-label" htmlFor="edit-carType">
                    ประเภทรถ
                  </label>
                  <select
                    id="edit-carType"
                    value={form.carType}
                    onChange={(e) => setForm({ ...form, carType: e.target.value })}
                    className="saas-select truncate"
                  >
                    {!CAR_TYPES.some(([code]) => code === form.carType) && (
                      <option value={form.carType}>{form.carType || 'ไม่ระบุ'}</option>
                    )}
                    {CAR_TYPES.map(([code, label]) => (
                      <option key={code} value={code}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                {field('brand', 'ยี่ห้อ')}
                {field('model', 'รุ่น')}
                {field('color', 'สี')}
                {field('body', 'ลักษณะรถ')}
                {field('cc', 'CC', { mode: 'numeric' })}
                {field('weightKg', 'น้ำหนักรถ (กก.)', { mode: 'numeric' })}
                {field('chassisNo', 'เลขตัวถัง')}
                {field('engineNo', 'เลขเครื่อง')}
                <div className="sm:col-span-2">
                  <label className="saas-label">วันจดทะเบียน</label>
                  <ThaiDateInput
                    value={form.regDate}
                    onChange={(regDate) => setForm((cur) => (cur ? { ...cur, regDate } : cur))}
                    clearable
                  />
                </div>
              </div>
            </section>

            <section className="space-y-4 border-t border-slate-100 pt-4">
              <PickDateButtons
                id="edit-pick-label"
                value={form.pickDate}
                onChange={(pickDate) => setForm((cur) => (cur ? { ...cur, pickDate } : cur))}
                defaultDays={pickDays}
              />
              <div className="grid grid-cols-1">{field('note', 'หมายเหตุในบิล')}</div>
            </section>
          </>
        )}
      </div>
    </Modal>
  );
}
