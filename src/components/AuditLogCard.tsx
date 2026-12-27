import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Download, Eye, History, RotateCcw, Search } from 'lucide-react';
import type { Branch, StaffMember } from '../lib/types.ts';
import { api, clearQueryCache, friendlyErr } from '../lib/api.ts';
import { downloadCsv } from '../lib/csv.ts';
import { DAY_MS, formatDateTimeThai, toIsoDate } from '../lib/format.ts';
import { Modal } from './Modal.tsx';
import { RefreshNote } from './RefreshNote.tsx';
import { ThaiDateInput } from './ThaiDateInput.tsx';

export interface AuditLogRow {
  id: number;
  at: string;
  user_id: string | null;
  user_name: string;
  branch_id: number | null;
  tbl: string | null;
  action: string | null;
  row_id: string | null;
  old_data: Record<string, unknown> | string | null;
  new_data: Record<string, unknown> | string | null;
}

export interface AuditLogCardProps {
  branches: Branch[];
  refreshKey: number;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const PAGE_SIZE = 50;

const TABLE_LABELS: Record<string, string> = {
  bills: 'บิล',
  payments: 'รับเงิน/โอน/คืนเงิน',
  customers: 'ลูกค้า',
  vehicles: 'รถ',
  expenses: 'รายจ่าย',
  cash_closes: 'ปิดยอด',
  dlt_jobs: 'งานขนส่ง',
  insp_queue: 'คิวตรวจสภาพ',
  staff: 'พนักงาน',
  branches: 'สาขา',
  app_settings: 'ตั้งค่าระบบ',
  remits: 'เงินนำส่ง',
  cash_outs: 'นำเงินสดออก',
  exp_requests: 'คำขอเบิก',
  close_acks: 'รับรองปิดยอด',
};

const TABLE_OPTIONS = Object.entries(TABLE_LABELS);

const ACTION_META: Record<string, { label: string; badge: string }> = {
  insert: { label: 'เพิ่ม', badge: 'saas-badge saas-badge-emerald' },
  update: { label: 'แก้ไข', badge: 'saas-badge saas-badge-amber' },
  delete: { label: 'ลบ', badge: 'saas-badge saas-badge-rose' },
};

const FIELD_LABELS: Record<string, string> = {
  id: 'รหัส',
  branch_id: 'สาขา',
  bill_id: 'รหัสบิล',
  bill_no: 'เลขที่บิล',
  bill_at: 'วันเวลาออกบิล',
  customer_id: 'รหัสลูกค้า',
  vehicle_id: 'รหัสรถ',
  items: 'รายการบริการ',
  snapshot: 'ข้อมูล ณ วันออกบิล',
  ins_premium: 'เบี้ยประกัน',
  discount: 'ส่วนลด',
  total: 'ยอดรวม',
  refund_total: 'ยอดคืนเงิน',
  pick_date: 'วันนัดรับเล่ม',
  status: 'สถานะ',
  note: 'หมายเหตุ',
  created_by: 'ผู้สร้างรายการ',
  created_at: 'วันเวลาสร้าง',
  updated_at: 'วันเวลาแก้ไขล่าสุด',
  updated_by_name: 'ผู้แก้ไขล่าสุด',
  files_pending: 'เอกสารค้างส่ง',
  void_reason: 'เหตุผลยกเลิกบิล',
  void_by: 'ผู้ขอยกเลิก',
  void_approved_by: 'ผู้อนุมัติยกเลิก',
  void_at: 'วันเวลายกเลิก',
  delivered_at: 'วันเวลารับเล่ม',
  delivered_by: 'ผู้ส่งมอบเล่ม',
  insp_result: 'ผลตรวจสภาพ',
  insp_at: 'วันเวลาตรวจสภาพ',
  insp_by: 'ผู้ตรวจสภาพ',
  insp_reason: 'สาเหตุไม่ผ่านตรวจ',
  insp_retest: 'วันนัดตรวจซ้ำ',
  insp_note: 'หมายเหตุตรวจสภาพ',
  paid_at: 'วันเวลารับเงิน',
  amount: 'จำนวนเงิน',
  method: 'ช่องทางชำระ',
  by_name: 'ผู้บันทึก',
  verified: 'ยืนยันยอดแล้ว',
  verified_by: 'ผู้ยืนยันยอด',
  verified_at: 'วันเวลายืนยัน',
  rejected: 'ปฏิเสธรายการ',
  reject_reason: 'เหตุผลปฏิเสธ',
  rejected_by: 'ผู้ปฏิเสธ',
  rejected_at: 'วันเวลาปฏิเสธ',
  kind: 'ประเภท',
  request_id: 'รหัสคำขอ',
  prefix: 'คำนำหน้า',
  first_name: 'ชื่อ',
  last_name: 'นามสกุล',
  tel: 'เบอร์โทรศัพท์',
  id_card: 'เลขบัตรประชาชน',
  address: 'ที่อยู่',
  tumbol: 'ตำบล/แขวง',
  amphoe: 'อำเภอ/เขต',
  province: 'จังหวัด',
  zipcode: 'รหัสไปรษณีย์',
  short_note: 'บันทึกย่อ',
  line_user_id: 'LINE User ID',
  line_code: 'รหัสเชื่อม LINE',
  line_linked_at: 'วันเวลาเชื่อม LINE',
  plate: 'ทะเบียนรถ',
  car_type: 'ประเภทรถ',
  body: 'ลักษณะตัวถัง',
  brand: 'ยี่ห้อ',
  model: 'รุ่น',
  color: 'สีรถ',
  chassis_no: 'เลขตัวถัง',
  engine_no: 'เลขเครื่องยนต์',
  cc: 'ขนาดเครื่องยนต์ (CC)',
  weight_kg: 'น้ำหนักรถ (กก.)',
  reg_date: 'วันจดทะเบียน',
  tax_exp: 'วันหมดอายุภาษี',
  prb_exp: 'วันหมดอายุ พ.ร.บ.',
  ins_exp: 'วันหมดอายุประกัน',
  ins_company: 'บริษัทประกัน',
  prb_company: 'บริษัท พ.ร.บ.',
  k_exp: 'วันหมดอายุตรวจสภาพ',
  exp_date: 'วันที่จ่าย',
  category: 'หมวดรายจ่าย',
  paid_from: 'จ่ายจาก',
  drawer_staff: 'เจ้าของลิ้นชัก',
  photo: 'รูปหลักฐาน',
  close_date: 'วันที่ปิดยอด',
  staff_name: 'ชื่อพนักงาน',
  cash: 'เงินสดตามระบบ',
  transfer: 'เงินโอน',
  card: 'บัตรเครดิต',
  other: 'ช่องทางอื่น',
  float_cash: 'เงินทอนตั้งต้น',
  cash_out: 'เงินออกจากลิ้นชัก',
  counted_cash: 'เงินสดที่นับได้จริง',
  closed_by_name: 'ผู้ปิดยอด',
  ack_by: 'ผู้รับรองยอด',
  ack_note: 'หมายเหตุรับรองยอด',
  ack_at: 'วันเวลารับรองยอด',
  cert_no: 'เลขใบรับรอง',
  receipt_no: 'เลขใบเสร็จขนส่ง',
  submitted_at: 'วันเวลายื่นขนส่ง',
  plate_at: 'วันเวลาได้ป้าย/เล่ม',
  done_at: 'วันเวลาเสร็จสิ้น',
  cust_name: 'ชื่อลูกค้า',
  billed: 'เปิดบิลแล้ว',
  started_at: 'เวลาเริ่มตรวจ',
  finished_at: 'เวลาตรวจเสร็จ',
  retest_date: 'วันนัดตรวจซ้ำ',
  user_id: 'รหัสพนักงาน',
  username: 'ชื่อผู้ใช้',
  full_name: 'ชื่อ-นามสกุล',
  role: 'ตำแหน่ง',
  perm: 'สิทธิ์พิเศษ',
  active: 'สถานะใช้งาน',
  avatar_path: 'รูปโปรไฟล์',
  code: 'รหัสสาขา',
  name: 'ชื่อสาขา',
  phone: 'เบอร์โทรศัพท์',
  line_id: 'LINE ID',
  promptpay: 'พร้อมเพย์',
  sms_credit: 'เครดิต SMS',
  key: 'รหัสตั้งค่า',
  value: 'ค่าที่ตั้งไว้',
  remit_date: 'วันที่นำส่ง',
  payee: 'ผู้รับเงิน',
  comm_deduct: 'ค่าคอมมิชชันที่หัก',
  out_date: 'วันที่นำเงินออก',
  person: 'ผู้รับเงิน/ผู้เบิก',
  settled_ym: 'เดือนที่หักเคลียร์',
  settled_by: 'ผู้บันทึกเคลียร์',
  req_date: 'วันที่ขอเบิก',
  req_by: 'ผู้ขอเบิก',
  req_uid: 'รหัสผู้ขอเบิก',
  decided_by: 'ผู้พิจารณา',
  decided_at: 'วันเวลาพิจารณา',
  decide_note: 'หมายเหตุการพิจารณา',
  expense_id: 'รหัสรายจ่ายที่ผูก',
};

const SENSITIVE_KEY_RE = /pw_hash|password|secret|token/i;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

function defaultDateRange(): { from: string; to: string } {
  const now = new Date();
  const to = toIsoDate(now);
  const from = toIsoDate(new Date(now.getTime() - 7 * DAY_MS));
  return { from, to };
}

function toRecord(data: AuditLogRow['old_data']): Record<string, unknown> | null {
  if (!data) return null;
  if (typeof data === 'string') {
    try {
      const parsed: unknown = JSON.parse(data);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof data === 'object' && !Array.isArray(data)) {
    return data;
  }
  return null;
}

function sanitizeValue(key: string, val: unknown): unknown {
  if (isSensitiveKey(key)) return '•••••••• (ซ่อนเพื่อความปลอดภัย)';
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = sanitizeValue(k, v);
    }
    return out;
  }
  return val;
}

function formatFieldValue(key: string, raw: unknown, branchMap: Map<number, string>): string {
  if (isSensitiveKey(key)) return '•••••••• (ซ่อนเพื่อความปลอดภัย)';
  if (raw === null || raw === undefined || raw === '') return '–';
  if (typeof raw === 'boolean') return raw ? 'ใช่' : 'ไม่ใช่';
  if (key === 'active' || key === 'verified' || key === 'rejected' || key === 'billed') {
    return raw === 1 || raw === '1' || raw === true ? 'ใช่' : 'ไม่ใช่';
  }
  if (key === 'branch_id') {
    const id = Number(raw);
    const name = branchMap.get(id);
    return name ? `${name} (#${id})` : String(raw);
  }
  if (typeof raw === 'number') {
    return raw.toLocaleString('th-TH', { maximumFractionDigits: 2 });
  }
  if (typeof raw === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
      return formatDateTimeThai(raw);
    }
    return raw;
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) return '–';
    if (key === 'items') {
      return raw
        .map((entry) => {
          if (Array.isArray(entry) && entry.length >= 2) {
            return `${String(entry[0])}: ${Number(entry[1] || 0).toLocaleString('th-TH')} บาท`;
          }
          return JSON.stringify(entry);
        })
        .join('\n');
    }
    if (raw.every((x) => typeof x === 'string' || typeof x === 'number')) {
      return raw.join(', ');
    }
    return JSON.stringify(raw, null, 2);
  }
  return JSON.stringify(sanitizeValue(key, raw), null, 2);
}

function isEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined || val === '') return true;
  if (Array.isArray(val) && val.length === 0) return true;
  if (typeof val === 'object' && !Array.isArray(val) && Object.keys(val as Record<string, unknown>).length === 0) {
    return true;
  }
  return false;
}

interface DiffEntry {
  key: string;
  label: string;
  before: string;
  after: string;
}

function buildDiffEntries(row: AuditLogRow, branchMap: Map<number, string>): DiffEntry[] {
  const oldObj = toRecord(row.old_data);
  const newObj = toRecord(row.new_data);
  const entries: DiffEntry[] = [];

  if (row.action === 'update') {
    const keys = Array.from(new Set([...Object.keys(oldObj || {}), ...Object.keys(newObj || {})]));
    for (const k of keys) {
      if (k === 'updated_at') continue;
      const ov = oldObj ? oldObj[k] : undefined;
      const nv = newObj ? newObj[k] : undefined;
      if (JSON.stringify(ov) === JSON.stringify(nv)) continue;
      entries.push({
        key: k,
        label: FIELD_LABELS[k] || k,
        before: formatFieldValue(k, ov, branchMap),
        after: formatFieldValue(k, nv, branchMap),
      });
    }
    return entries;
  }

  const source = row.action === 'delete' ? oldObj : newObj;
  if (!source) return entries;
  for (const [k, v] of Object.entries(source)) {
    if (isEmptyValue(v)) continue;
    const formatted = formatFieldValue(k, v, branchMap);
    entries.push({
      key: k,
      label: FIELD_LABELS[k] || k,
      before: row.action === 'delete' ? formatted : '–',
      after: row.action === 'delete' ? '–' : formatted,
    });
  }
  return entries;
}

function summarizeChangeForCsv(row: AuditLogRow, branchMap: Map<number, string>): string {
  const diffs = buildDiffEntries(row, branchMap);
  if (diffs.length === 0) return '–';
  if (row.action === 'update') {
    return diffs
      .map((d) => `${d.label}: ${d.before.replace(/\s+/g, ' ')} -> ${d.after.replace(/\s+/g, ' ')}`)
      .join(' | ');
  }
  return diffs
    .map((d) => `${d.label}: ${(row.action === 'delete' ? d.before : d.after).replace(/\s+/g, ' ')}`)
    .join(' | ');
}

export function AuditLogCard({ branches, refreshKey, onNotify }: AuditLogCardProps) {
  const initialRange = useMemo(() => defaultDateRange(), []);
  const [fromDate, setFromDate] = useState(initialRange.from);
  const [toDate, setToDate] = useState(initialRange.to);
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [tableFilter, setTableFilter] = useState<string>('all');
  const [staffFilter, setStaffFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState('');

  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [selectedRow, setSelectedRow] = useState<AuditLogRow | null>(null);

  const branchMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const b of branches) map.set(b.id, b.name);
    return map;
  }, [branches]);

  useEffect(() => {
    let active = true;
    void api
      .from<StaffMember>('staff')
      .select('user_id,full_name,username')
      .order('full_name', { ascending: true })
      .then((res) => {
        if (!active || res.error || !res.data) return;
        setStaffList(res.data);
      });
    return () => {
      active = false;
    };
  }, []);

  const staffOptions = useMemo(() => {
    const names = new Set<string>();
    for (const s of staffList) {
      if (s.full_name?.trim()) names.add(s.full_name.trim());
    }
    for (const r of rows) {
      if (r.user_name?.trim()) names.add(r.user_name.trim());
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'th'));
  }, [staffList, rows]);

  const fetchPage = useCallback(
    async (offset: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        let q = api
          .from<AuditLogRow>('audit_log')
          .select('*')
          .order('at', { ascending: false })
          .order('id', { ascending: false });

        if (fromDate) {
          q = q.gte('at', new Date(`${fromDate}T00:00:00+07:00`).toISOString());
        }
        if (toDate) {
          const endIso = new Date(new Date(`${toDate}T00:00:00+07:00`).getTime() + DAY_MS).toISOString();
          q = q.lt('at', endIso);
        }
        if (branchFilter !== 'all') {
          q = q.eq('branch_id', Number(branchFilter));
        }
        if (tableFilter !== 'all') {
          q = q.eq('tbl', tableFilter);
        }
        if (staffFilter !== 'all') {
          q = q.eq('user_name', staffFilter);
        }

        const res = await q.range(offset, offset + PAGE_SIZE);
        if (res.error) throw new Error(res.error.message);
        const fetched = res.data || [];
        const more = fetched.length > PAGE_SIZE;
        const pageRows = more ? fetched.slice(0, PAGE_SIZE) : fetched;
        setHasMore(more);
        setRows((prev) => (append ? [...prev, ...pageRows] : pageRows));
      } catch (err) {
        onNotify(friendlyErr(err, 'โหลดประวัติการใช้งานไม่สำเร็จ'), 'error');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [fromDate, toDate, branchFilter, tableFilter, staffFilter, onNotify],
  );

  useEffect(() => {
    void fetchPage(0, false);
  }, [fetchPage, refreshKey]);

  const filteredRows = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => {
      const tblLabel = (row.tbl && TABLE_LABELS[row.tbl]) || row.tbl || '';
      const actLabel = (row.action && ACTION_META[row.action]?.label) || row.action || '';
      const brName = row.branch_id != null ? branchMap.get(row.branch_id) || '' : 'ส่วนกลาง';
      const oldStr = row.old_data ? JSON.stringify(row.old_data) : '';
      const newStr = row.new_data ? JSON.stringify(row.new_data) : '';
      const hay = `${row.user_name || ''} ${brName} ${tblLabel} ${row.tbl || ''} ${actLabel} ${row.row_id || ''} ${oldStr} ${newStr}`.toLowerCase();
      return hay.includes(q);
    });
  }, [rows, searchText, branchMap]);

  const handleResetFilters = () => {
    const def = defaultDateRange();
    setFromDate(def.from);
    setToDate(def.to);
    setBranchFilter('all');
    setTableFilter('all');
    setStaffFilter('all');
    setSearchText('');
  };

  const handleExportCsv = () => {
    if (filteredRows.length === 0) {
      onNotify('ไม่พบรายการสำหรับส่งออก', 'info');
      return;
    }
    const headers = [
      'วันเวลา',
      'ผู้ทำรายการ',
      'สาขา',
      'การกระทำ',
      'หมวดข้อมูล',
      'รหัสอ้างอิง',
      'รายละเอียดการเปลี่ยนแปลง',
    ];
    const csvRows = filteredRows.map((row) => [
      formatDateTimeThai(row.at),
      row.user_name || 'ระบบอัตโนมัติ',
      row.branch_id != null ? branchMap.get(row.branch_id) || `สาขา #${row.branch_id}` : 'ส่วนกลาง',
      (row.action && ACTION_META[row.action]?.label) || row.action || '–',
      (row.tbl && TABLE_LABELS[row.tbl]) || row.tbl || '–',
      row.row_id || '–',
      summarizeChangeForCsv(row, branchMap),
    ]);
    downloadCsv(
      `ประวัติการใช้งาน-${fromDate || 'all'}-ถึง-${toDate || 'all'}.csv`,
      headers,
      csvRows,
    );
    onNotify(`ส่งออกประวัติการใช้งาน ${filteredRows.length} รายการเรียบร้อย`, 'success');
  };

  const selectedDiffs = useMemo(
    () => (selectedRow ? buildDiffEntries(selectedRow, branchMap) : []),
    [selectedRow, branchMap],
  );

  return (
    <div className="space-y-4">
      {/* Header & Actions */}
      <div className="saas-card overflow-hidden">
        <div className="saas-section-header flex-wrap gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <History className="h-5 w-5 shrink-0 text-sky-600" />
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900">ประวัติการใช้งานระบบ</h2>
              <p className="text-xs text-slate-500">
                บันทึกการเพิ่ม แก้ไข และลบข้อมูลสำคัญทั้งหมด (เฉพาะเจ้าของร้าน)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <RefreshNote
              busy={loading}
              onRefresh={() => {
                clearQueryCache();
                void fetchPage(0, false);
              }}
            />
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredRows.length === 0}
              className="saas-btn-secondary min-h-[44px] px-3 text-xs sm:text-sm"
            >
              <Download className="h-4 w-4" />
              ส่งออก Excel
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="space-y-3 border-t border-slate-100 p-4 sm:p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0">
              <label className="saas-label">ตั้งแต่วันที่</label>
              <ThaiDateInput
                value={fromDate}
                onChange={setFromDate}
                showToday
                clearable
                className="w-full"
              />
            </div>

            <div className="min-w-0">
              <label className="saas-label">ถึงวันที่</label>
              <ThaiDateInput
                value={toDate}
                onChange={setToDate}
                showToday
                clearable
                className="w-full"
              />
            </div>

            <div className="min-w-0">
              <label className="saas-label">สาขา</label>
              <select
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                className="saas-select w-full"
              >
                <option value="all">ทุกสาขา</option>
                {branches.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label className="saas-label">หมวดข้อมูล</label>
              <select
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                className="saas-select w-full"
              >
                <option value="all">ทุกหมวดข้อมูล</option>
                {TABLE_OPTIONS.map(([tbl, label]) => (
                  <option key={tbl} value={tbl}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0">
              <label className="saas-label">ผู้ทำรายการ</label>
              <select
                value={staffFilter}
                onChange={(e) => setStaffFilter(e.target.value)}
                className="saas-select w-full"
              >
                <option value="all">ทุกคน</option>
                {staffOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 sm:col-span-1 lg:col-span-2">
              <label className="saas-label">ค้นหาเพิ่มเติม</label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  aria-label="ค้นหาประวัติการใช้งาน"
                  className="saas-input pl-9"
                />
              </div>
            </div>

            <div className="flex items-end">
              <button
                type="button"
                onClick={handleResetFilters}
                className="saas-btn-secondary min-h-[44px] w-full text-xs sm:text-sm"
              >
                <RotateCcw className="h-4 w-4" />
                ล้างตัวกรอง
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-500">
            <span className="tabular-nums">
              แสดง <strong className="text-slate-800">{filteredRows.length}</strong> รายการ
              {searchText.trim() && rows.length !== filteredRows.length
                ? ` (กรองจากที่โหลดแล้ว ${rows.length} รายการ)`
                : ''}
            </span>
            {hasMore && <span>ยังมีรายการก่อนหน้าเพิ่มเติมด้านล่าง</span>}
          </div>
        </div>
      </div>

      {/* Results */}
      {loading && rows.length === 0 ? (
        <div className="saas-card p-8 text-center text-sm text-slate-500">
          กำลังโหลดประวัติการใช้งาน...
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="saas-card p-8 text-center text-sm text-slate-500">
          ไม่พบประวัติการใช้งานในช่วงเวลาหรือเงื่อนไขที่เลือก
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block">
            <div className="saas-table-wrap">
              <table className="saas-table">
                <thead>
                  <tr>
                    <th>วันเวลา</th>
                    <th>ผู้ทำรายการ</th>
                    <th>สาขา</th>
                    <th>การกระทำ</th>
                    <th>หมวดข้อมูล / รหัส</th>
                    <th className="text-right">รายละเอียด</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row) => {
                    const act = (row.action && ACTION_META[row.action]) || {
                      label: row.action || '–',
                      badge: 'saas-badge saas-badge-slate',
                    };
                    const tblLabel = (row.tbl && TABLE_LABELS[row.tbl]) || row.tbl || '–';
                    const brName =
                      row.branch_id != null
                        ? branchMap.get(row.branch_id) || `สาขา #${row.branch_id}`
                        : 'ส่วนกลาง';

                    return (
                      <tr key={row.id}>
                        <td className="whitespace-nowrap text-slate-700 tabular-nums">
                          {formatDateTimeThai(row.at)}
                        </td>
                        <td className="font-medium text-slate-900">
                          {row.user_name || 'ระบบอัตโนมัติ'}
                        </td>
                        <td className="text-slate-600">{brName}</td>
                        <td>
                          <span className={act.badge}>{act.label}</span>
                        </td>
                        <td>
                          <span className="font-medium text-slate-900">{tblLabel}</span>
                          {row.row_id ? (
                            <span className="ml-1.5 text-xs text-slate-500 tabular-nums">
                              #{row.row_id}
                            </span>
                          ) : null}
                        </td>
                        <td className="text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedRow(row)}
                            className="saas-btn-secondary min-h-[44px] px-3 text-xs"
                          >
                            <Eye className="h-4 w-4" />
                            ดูรายละเอียด
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Cards (390px safe, 0px horizontal overflow) */}
          <div className="space-y-2.5 md:hidden">
            {filteredRows.map((row) => {
              const act = (row.action && ACTION_META[row.action]) || {
                label: row.action || '–',
                badge: 'saas-badge saas-badge-slate',
              };
              const tblLabel = (row.tbl && TABLE_LABELS[row.tbl]) || row.tbl || '–';
              const brName =
                row.branch_id != null
                  ? branchMap.get(row.branch_id) || `สาขา #${row.branch_id}`
                  : 'ส่วนกลาง';

              return (
                <div
                  key={row.id}
                  className="saas-card space-y-2.5 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className={act.badge}>{act.label}</span>
                      <span className="text-sm font-semibold text-slate-900 [overflow-wrap:anywhere]">
                        {tblLabel}
                      </span>
                      {row.row_id ? (
                        <span className="text-xs text-slate-500 tabular-nums [overflow-wrap:anywhere]">
                          #{row.row_id}
                        </span>
                      ) : null}
                    </div>
                    <span className="text-xs text-slate-500 tabular-nums">
                      {formatDateTimeThai(row.at)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                    <span className="font-medium text-slate-800 [overflow-wrap:anywhere]">
                      {row.user_name || 'ระบบอัตโนมัติ'}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="[overflow-wrap:anywhere]">{brName}</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => setSelectedRow(row)}
                    className="saas-btn-secondary min-h-[44px] w-full text-xs"
                  >
                    <Eye className="h-4 w-4" />
                    ดูรายละเอียด
                  </button>
                </div>
              );
            })}
          </div>

          {hasMore && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void fetchPage(rows.length, true)}
                className="saas-btn-secondary min-h-[44px] px-6 text-sm"
              >
                {loadingMore ? 'กำลังโหลดเพิ่มเติม...' : 'แสดงเพิ่มเติม'}
              </button>
            </div>
          )}
        </>
      )}

      {/* Detail Modal */}
      <Modal
        open={Boolean(selectedRow)}
        onClose={() => setSelectedRow(null)}
        title="รายละเอียดประวัติการใช้งาน"
        subtitle={
          selectedRow
            ? `${(selectedRow.tbl && TABLE_LABELS[selectedRow.tbl]) || selectedRow.tbl || '–'}${
                selectedRow.row_id ? ` #${selectedRow.row_id}` : ''
              } · ${formatDateTimeThai(selectedRow.at)}`
            : undefined
        }
        size="lg"
        footer={
          <button
            type="button"
            onClick={() => setSelectedRow(null)}
            className="saas-btn-secondary min-h-[44px]"
          >
            ปิดหน้าต่าง
          </button>
        }
      >
        {selectedRow && (
          <div className="space-y-4">
            {/* Summary metadata */}
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3.5 text-sm sm:grid-cols-4">
              <div className="min-w-0">
                <div className="text-xs text-slate-500">ผู้ทำรายการ</div>
                <div className="mt-0.5 font-semibold text-slate-900 [overflow-wrap:anywhere]">
                  {selectedRow.user_name || 'ระบบอัตโนมัติ'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-xs text-slate-500">สาขา</div>
                <div className="mt-0.5 font-semibold text-slate-900 [overflow-wrap:anywhere]">
                  {selectedRow.branch_id != null
                    ? branchMap.get(selectedRow.branch_id) || `สาขา #${selectedRow.branch_id}`
                    : 'ส่วนกลาง'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-xs text-slate-500">การกระทำ</div>
                <div className="mt-1">
                  <span
                    className={
                      (selectedRow.action && ACTION_META[selectedRow.action]?.badge) ||
                      'saas-badge saas-badge-slate'
                    }
                  >
                    {(selectedRow.action && ACTION_META[selectedRow.action]?.label) ||
                      selectedRow.action ||
                      '–'}
                  </span>
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-xs text-slate-500">หมวดข้อมูล</div>
                <div className="mt-0.5 font-semibold text-slate-900 [overflow-wrap:anywhere]">
                  {(selectedRow.tbl && TABLE_LABELS[selectedRow.tbl]) || selectedRow.tbl || '–'}
                </div>
              </div>
            </div>

            {/* Diff content */}
            {selectedDiffs.length === 0 ? (
              <div className="rounded-xl border border-slate-200/80 p-6 text-center text-sm text-slate-500">
                ไม่มีข้อมูลรายละเอียดเพิ่มเติมสำหรับรายการนี้
              </div>
            ) : selectedRow.action === 'update' ? (
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-slate-600">
                  รายการที่เปลี่ยนแปลง ({selectedDiffs.length} ช่อง)
                </div>
                <div className="divide-y divide-slate-200/80 rounded-xl border border-slate-200/80">
                  {selectedDiffs.map((entry) => (
                    <div key={entry.key} className="space-y-2 p-3.5">
                      <div className="text-xs font-semibold text-slate-700">{entry.label}</div>
                      <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[1fr_auto_1fr]">
                        <div className="min-w-0 rounded-lg border border-rose-200/70 bg-rose-50/60 px-3 py-2">
                          <div className="mb-0.5 text-[11px] font-medium text-rose-700">ก่อนแก้</div>
                          <div className="whitespace-pre-wrap text-sm text-slate-800 [overflow-wrap:anywhere]">
                            {entry.before}
                          </div>
                        </div>
                        <div className="hidden items-center justify-center pt-5 text-slate-400 sm:flex">
                          <ArrowRight className="h-4 w-4" />
                        </div>
                        <div className="min-w-0 rounded-lg border border-emerald-200/70 bg-emerald-50/60 px-3 py-2">
                          <div className="mb-0.5 text-[11px] font-medium text-emerald-700">หลังแก้</div>
                          <div className="whitespace-pre-wrap text-sm text-slate-900 [overflow-wrap:anywhere]">
                            {entry.after}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-slate-600">
                  {selectedRow.action === 'delete'
                    ? `ข้อมูลก่อนลบ (${selectedDiffs.length} ช่อง)`
                    : `ข้อมูลที่บันทึก (${selectedDiffs.length} ช่อง)`}
                </div>
                <div className="divide-y divide-slate-200/80 rounded-xl border border-slate-200/80">
                  {selectedDiffs.map((entry) => (
                    <div
                      key={entry.key}
                      className="grid grid-cols-1 gap-1 px-3.5 py-2.5 sm:grid-cols-3 sm:gap-3"
                    >
                      <div className="text-xs font-semibold text-slate-600">{entry.label}</div>
                      <div className="whitespace-pre-wrap text-sm text-slate-900 [overflow-wrap:anywhere] sm:col-span-2">
                        {selectedRow.action === 'delete' ? entry.before : entry.after}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
