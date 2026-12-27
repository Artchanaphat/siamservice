/** acct = ฝ่ายบัญชี ดูหน้าบัญชีและรายงานได้อย่างเดียว (ในฐานข้อมูลเก็บเป็น staff.perm = 'acct') */
export type UserRole = 'owner' | 'head' | 'staff' | 'acct';

export const userRole = (st: { role: UserRole; perm?: string | null }): UserRole => (st.perm === 'acct' ? 'acct' : st.role);

export type CarTypeCode =
  | 'sedan'
  | 'van'
  | 'pickup'
  | 'moto'
  | 'moto_pub'
  | 'tractor'
  | 'trailer'
  | 'truck6'
  | 'truck10'
  | 'taxi'
  | 'ev'
  | 'ev_van'
  | 'ev_moto'
  | 'other';

export type NavPage =
  | 'home'
  | 'owner'
  | 'report'
  | 'books'
  | 'add'
  | 'queue'
  | 'track'
  | 'cust'
  | 'dlt'
  | 'docs'
  | 'close'
  | 'income'
  | 'remit'
  | 'inst'
  | 'expense'
  | 'dash'
  | 'bell'
  | 'calc'
  | 'backup'
  | 'settings'
  | 'audit';

export type PaymentMethodKey = 'cash' | 'transfer' | 'card';
export type PaymentMethodLabel = 'เงินสด' | 'โอน' | 'บัตรเครดิต';
export type BillStatus = 'open' | 'paid' | 'void';
export type DltStatus = 'received' | 'submitted' | 'plate' | 'done';
export type InspResult = 'pass' | 'fail' | '';
export type QueueStatus = 'wait' | 'check' | 'pass' | 'fail';

export interface AuthUser {
  uid: string;
  username: string;
  name: string;
  role: UserRole;
  branchId: number | null;
  avatarPath?: string | null;
}

export interface StaffMember {
  user_id: string;
  username: string;
  full_name: string;
  role: UserRole;
  branch_id: number | null;
  active: boolean | number;
  avatar_path?: string | null;
  created_at?: string;
  perm?: string | null;
}

export interface Branch {
  id: number;
  code: string;
  name: string;
  address: string;
  phone: string;
  line_id: string;
  sms_credit: number;
  active: boolean | number;
  promptpay: string;
  created_at?: string;
}

export interface ShopInfo {
  title: string;
  address: string;
  phone: string;
  promptpay: string;
}

export interface Customer {
  id: number;
  prefix: string;
  first_name: string;
  last_name: string;
  tel: string;
  id_card: string;
  address: string;
  tumbol: string;
  amphoe: string;
  province: string;
  zipcode: string;
  short_note: string;
  note: string;
  line_user_id?: string | null;
  line_code?: string | null;
  line_linked_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface Vehicle {
  id: number;
  customer_id: number | null;
  plate: string;
  province: string;
  car_type: CarTypeCode | string;
  body: string;
  brand: string;
  model: string;
  color: string;
  chassis_no: string;
  engine_no: string;
  cc: number | null;
  weight_kg: number | null;
  reg_date: string | null;
  tax_exp: string | null;
  prb_exp: string | null;
  ins_exp: string | null;
  ins_company: string;
  prb_company: string;
  k_exp: string | null;
  note: string;
  created_at?: string;
  updated_at?: string;
  customers?: Customer | null;
}

export type BillItem = [label: string, amount: number];

export interface BillSnapshot {
  plate?: string;
  prov?: string;
  name?: string;
  prefix?: string;
  tel?: string;
  addr?: string;
  note?: string;
  ctype?: CarTypeCode | string;
  type?: string;
  model?: string;
  cc?: number | string;
  doc?: string;
  insCo?: string;
  prbCo?: string;
  ctn?: string;
  ctt?: string;
}

export interface Payment {
  id: number;
  bill_id: number;
  branch_id: number;
  paid_at: string;
  amount: number;
  method: string;
  note?: string;
  created_by?: string | null;
  by_name: string;
  verified: boolean | number;
  verified_by?: string | null;
  verified_at?: string | null;
  client_key?: string | null;
  rejected: boolean | number;
  reject_reason?: string | null;
  rejected_by?: string | null;
  rejected_at?: string | null;
  kind: 'pay' | 'refund';
  request_id?: number | null;
}

export interface PaymentInput {
  amount: number;
  method: PaymentMethodLabel | string;
  by_name?: string;
  wait?: boolean;
}

export interface BillEdit {
  id: number;
  bill_id: number;
  edited_at: string;
  what: string;
  before?: unknown;
  after?: unknown;
  by_name: string;
}

export interface DltJob {
  bill_id: number;
  branch_id: number;
  status: DltStatus;
  cert_no: string;
  receipt_no: string;
  note: string;
  submitted_at?: string | null;
  plate_at?: string | null;
  done_at?: string | null;
  updated_by_name: string;
  updated_at: string;
}

export interface BillRequest {
  id: number;
  bill_id: number;
  branch_id: number;
  kind: 'void' | 'refund';
  amount: number;
  method: string;
  reason: string;
  requested_by: string;
  requested_uid?: string | null;
  requested_at: string;
  status: 'pending' | 'approved' | 'rejected';
  decided_by?: string | null;
  decided_at?: string | null;
  decide_note?: string | null;
}

export interface InspQueueItem {
  id: number;
  branch_id: number;
  plate: string;
  province: string;
  car_type: string;
  cust_name: string;
  tel: string;
  status: QueueStatus;
  note: string;
  billed: boolean | number;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  updated_by_name: string;
  updated_at: string;
  bill_id?: number | null;
  retest_date?: string | null;
}

export interface BillFile {
  id: number;
  bill_id: number;
  branch_id: number;
  kind: 'image' | 'pdf';
  path: string;
  file_name: string;
  size_bytes?: number | null;
  by_name?: string | null;
  created_at: string;
  url?: string;
}

export interface Bill {
  id: number;
  branch_id: number;
  bill_no: string | null;
  bill_at: string;
  customer_id: number | null;
  vehicle_id: number | null;
  snapshot: BillSnapshot;
  items: BillItem[];
  ins_premium: number;
  discount: number;
  total: number;
  pick_date?: string | null;
  note: string;
  status: BillStatus;
  created_by?: string | null;
  created_at?: string;
  client_key?: string | null;
  files_pending: string[];
  refund_total: number;
  void_reason?: string | null;
  void_by?: string | null;
  void_approved_by?: string | null;
  void_at?: string | null;
  delivered_at?: string | null;
  delivered_by?: string | null;
  insp_result?: InspResult | null;
  insp_at?: string | null;
  insp_by?: string | null;
  insp_reason?: string | null;
  insp_retest?: string | null;
  insp_note?: string | null;
  payments?: Payment[];
  bill_edits?: BillEdit[];
  dlt_jobs?: DltJob[] | DltJob | null;
  bill_requests?: BillRequest[];
  insp_queue?: InspQueueItem[] | InspQueueItem | null;
}

export interface Expense {
  id: number;
  branch_id: number;
  exp_date: string;
  category: string;
  amount: number;
  note: string;
  by_name: string;
  created_at: string;
  paid_from: string;
  drawer_staff: string;
  photo: string;
  vendor?: string;
  receipt_no?: string;
  wht_rate?: number;
  wht_amount?: number;
}

export interface InsInstallment {
  id: number;
  bill_id: number;
  branch_id: number;
  inst_no: number;
  due_date: string;
  amount: number;
  paid_amount: number;
  paid_at?: string | null;
  status: 'pending' | 'paid';
  note: string;
  created_at?: string;
}

export interface Remit {
  id: number;
  branch_id: number;
  remit_date: string;
  kind: 'tax' | 'prb' | 'ins' | 'other';
  payee: string;
  amount: number;
  comm_deduct?: number;
  method: string;
  note: string;
  by_name: string;
  created_at: string;
  drawer_staff: string;
  photo: string;
}

export interface CashOut {
  id: number;
  branch_id: number;
  out_date: string;
  kind: 'owner' | 'bank' | 'advance' | 'other';
  person: string;
  amount: number;
  paid_from: string;
  drawer_staff: string;
  note: string;
  by_name: string;
  settled_ym: string;
  settled_by: string;
  created_at: string;
}

export interface CashIn {
  id: number;
  branch_id: number;
  in_date: string;
  kind: 'float' | 'owner' | 'transfer' | 'commission' | 'advance_return' | 'other';
  person: string;
  amount: number;
  paid_to: 'drawer' | 'bank';
  drawer_staff: string;
  note: string;
  by_name: string;
  created_at?: string;
}

export interface CashClose {
  id: number;
  branch_id: number;
  close_date: string;
  staff_name: string;
  cash: number;
  transfer: number;
  card: number;
  other: number;
  counted_cash: number | null;
  note: string;
  closed_by_name: string;
  float_cash: number;
  cash_out: number;
  created_at?: string;
  updated_at?: string;
}

export interface CloseAck {
  branch_id: number;
  close_date: string;
  ack_by: string;
  ack_note: string;
  ack_at: string;
}

export interface ExpRequest {
  id: number;
  branch_id: number;
  req_date: string;
  category: string;
  amount: number;
  note: string;
  photo: string;
  req_by: string;
  req_uid?: string | null;
  status: 'pending' | 'approved' | 'rejected';
  decided_by: string;
  decided_at?: string | null;
  decide_note: string;
  expense_id?: number | null;
  created_at: string;
}

export interface QuotePlan {
  title: string;
  company: string;
  premium: number;
  detail: string;
}

export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'lost';

export interface Quote {
  id: number;
  branch_id: number;
  quote_no: string;
  customer_id: number | null;
  vehicle_id: number | null;
  snapshot: BillSnapshot;
  plans: QuotePlan[];
  note: string;
  status: QuoteStatus;
  bill_id?: number | null;
  by_name: string;
  created_at: string;
  updated_at?: string;
}

export type RenewalKind = 'tax' | 'prb' | 'ins';
export type RenewalStatus = 'todo' | 'called' | 'quoted' | 'promised' | 'renewed' | 'lost';

export interface RenewalLog {
  id: number;
  branch_id: number;
  vehicle_id: number;
  kind: RenewalKind;
  exp_date: string;
  status: RenewalStatus;
  note: string;
  next_follow?: string | null;
  by_name: string;
  updated_at: string;
}

export interface NewsItem {
  id: number;
  title: string;
  body: string;
  posted_by?: string | null;
  posted_at: string;
}

export interface AuditLogRow {
  id: number;
  at: string;
  user_id?: string | null;
  user_name: string;
  branch_id: number | null;
  tbl: string;
  action: string;
  row_id: string;
  old_data?: Record<string, unknown> | null;
  new_data?: Record<string, unknown> | null;
}

export interface PrbRates {
  car: number;
  pickup: number;
  van: number;
  m75: number;
  m125: number;
  m150: number;
  mbig: number;
}

export interface ReceiptOptions {
  a4: 'half' | 'full';
  slip: 'std' | 'compact';
  logo: boolean | number;
  pp: boolean | number;
  line: boolean | number;
  sign: boolean | number;
  shopQr: boolean | number;
  taxid: string;
  taxids?: Record<number, string>;
  foot: string;
  show_slip_button?: boolean | number;
}

export interface AppSettings {
  fee_tax: number;
  fee_prb_moto: number;
  fee_prb_car: number;
  fee_tr_car: number;
  fee_tr_moto: number;
  insp_car: number;
  insp_heavy: number;
  insp_moto: number;
  reg_min_year: number;
  exp_soon: number;
  dlt_late_received: number;
  dlt_late_submitted: number;
  dlt_late_plate: number;
  insp_age_car: number;
  insp_age_moto: number;
  pick_days: number;
  queue_off: number[];
  dlt_items_tax: string[];
  dlt_items_tr: string[];
  passthru: string[];
  exp_cats: string[];
  line_oa: string;
  line_days: number[];
  sms_sender: string;
  sms_force: string;
  sms_days: number;
  sms_tpl_reg: string;
  sms_tpl_ins: string;
  rc: ReceiptOptions;
  /** อัตราค่าคอมประกัน (รูปแบบเดียวกับระบบเดิม) */
  comm?: { basis?: 'net' | 'gross'; def: [number, number]; co: Record<string, [number | null, number | null]> };
  /** หน้าบัญชี: ยอดยกมาแยกสาขา (key = branch id), วันที่เริ่มนับยอดยกมา และยอด Statement สิ้นเดือน */
  books?: {
    open?: Record<string, { cash?: number; bank?: number }>;
    open_date?: string;
    locked_until?: string;
    stmt?: Record<string, Record<string, number>>;
  };
  /** การแจ้งเตือนผิดปกติเข้า LINE เจ้าของทันที */
  alerts?: {
    enabled?: boolean;
    void_refund?: boolean;
    discount_min?: number;
    cash_short_min?: number;
  };
}

export type QueryOp = 'select' | 'insert' | 'upsert' | 'update' | 'delete';

export interface QueryPayload {
  t: string;
  op: QueryOp;
  sel?: string;
  ret?: string;
  vals?: unknown;
  conflict?: string | null;
  f: Array<[string, string, unknown]>;
  or?: string;
  ord: Array<[string, boolean]>;
  lim?: number;
  rng?: [number, number];
}

export interface ApiError {
  message: string;
  status?: number;
}

export interface ApiResponse<T> {
  data: T | null;
  error: ApiError | null;
}

export interface PingResult {
  via: string;
  owner_ms: number | null;
  edge?: string;
  db_region: string | null;
  db_ms: number[];
  avg: number;
}

export interface ChangeRow {
  seq: number;
  tbl: string;
  row_id: string;
  branch_id: number | null;
  bill_id: number | null;
}

export interface ChangesResult {
  seq: number;
  rows: ChangeRow[];
}
