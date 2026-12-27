import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Bike,
  Calculator,
  Car,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  FileCheck2,
  CreditCard,
  FileText,
  Paperclip,
  QrCode,
  RotateCcw,
  Search,
  Shield,
  Smartphone,
  Sparkles,
  Upload,
  User,
  X,
  Plus,
  Receipt,
} from 'lucide-react';
import type {
  AppSettings,
  AuthUser,
  Bill,
  BillFile,
  Branch,
  CarTypeCode,
  Customer,
  NavPage,
  PaymentMethodKey,
  PaymentMethodLabel,
  Vehicle,
} from '../lib/types.ts';
import { api, createIdempotencyKey, friendlyErr } from '../lib/api.ts';
import {
  CAR_TYPES,
  branchTone,
  buildPromptPayPayload,
  carTypeLabel,
  formatShopInfo,
  money,
  round2,
  toIsoDate,
} from '../lib/format.ts';
import { COMMON_PREFIXES, splitTitle } from '../lib/name.ts';
import { bkkDayRange } from '../lib/queries.ts';
import { buildPayments, followDue } from '../lib/pay.ts';
import { calculateTaxBreakdown, recalcBillSummary } from '../lib/tax.ts';
import { ReceiptPrintModal, makeQrSvg } from '../components/ReceiptPrint.tsx';
import { ThaiDateInput } from '../components/ThaiDateInput.tsx';
import { PickDateButtons } from '../components/PickDateButtons.tsx';
import ProvinceInput from '../components/ProvinceInput.tsx';

export interface NewBillPageProps {
  user: AuthUser;
  branch: Branch | null;
  settings: AppSettings;
  prefill?: {
    vehicle?: Partial<Vehicle>;
    customer?: Partial<Customer>;
    queueId?: number;
  } | null;
  onClearPrefill: () => void;
  /** ชื่อบิลที่กรอกค้าง (null = ฟอร์มว่าง) */
  onDraftChange?: (name: string | null) => void;
  onBillCreated: (billId: number) => void;
  onNavigate: (page: NavPage) => void;
}

type BillMode = 'full' | 'insp';

type OverrideField = 'tax' | 'insp' | 'late' | 'taxFee' | 'prb' | 'prbFee';

interface SearchResultItem {
  key: string;
  vehicle?: Vehicle;
  customer?: Customer | null;
  label: string;
  sublabel: string;
}

const PAY_METHODS: ReadonlyArray<{
  key: PaymentMethodKey;
  label: PaymentMethodLabel;
  display: string;
  icon: typeof Banknote;
}> = [
  { key: 'cash', label: 'เงินสด', display: 'เงินสด', icon: Banknote },
  { key: 'transfer', label: 'โอน', display: 'โอนเข้าบัญชี', icon: Smartphone },
  { key: 'card', label: 'บัตรเครดิต', display: 'บัตรเครดิต', icon: CreditCard },
];

type JobId = 'insp_car' | 'insp_moto' | 'full_all' | 'tax_insp' | 'tax_prb' | 'prb_only' | 'custom';

const JOBS: ReadonlyArray<{ id: JobId; label: string; icon: typeof Banknote }> = [
  { id: 'insp_car', label: 'ตรวจสภาพรถยนต์', icon: Car },
  { id: 'insp_moto', label: 'ตรวจสภาพ จยย.', icon: Bike },
  { id: 'full_all', label: 'ตรวจ + พ.ร.บ. + ภาษี', icon: ClipboardCheck },
  { id: 'tax_insp', label: 'ตรวจ + ภาษี', icon: FileCheck2 },
  { id: 'tax_prb', label: 'พ.ร.บ. + ภาษี', icon: Receipt },
  { id: 'prb_only', label: 'พ.ร.บ. อย่างเดียว', icon: Shield },
  { id: 'custom', label: 'งานอื่น / เลือกเอง', icon: FileText },
];

const isMotoType = (code: string) => /moto/.test(code);

const COMMON_PRB_COMPANIES = [
  'กลางคุ้มครองผู้ประสบภัยจากรถ',
  'วิริยะประกันภัย',
  'เมืองไทยประกันภัย',
  'ทิพยประกันภัย',
  'กรุงเทพประกันภัย',
  'ธนชาตประกันภัย',
  'สินมั่นคงประกันภัย',
];

const PRB_CO_STORAGE_KEY = 'siam-last-prb-co';

function loadLastPrbCoMap(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(PRB_CO_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
    return {};
  } catch {
    return {};
  }
}

function saveLastPrbCo(carType: string, company: string): void {
  const trimmed = company.trim();
  if (!carType || !trimmed) return;
  try {
    const map = loadLastPrbCoMap();
    map[carType] = trimmed;
    window.localStorage.setItem(PRB_CO_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function numVal(v: string): number {
  const n = parseFloat((v || '').replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function fmtInput(n: number): string {
  if (!n || n <= 0) return '';
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

const MAX_BILL_FILE_BYTES = 10 * 1024 * 1024;

function safeFileName(name: string, index = 0): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
  const base =
    name
      .replace(/\.[^.]+$/, '')
      .replace(/[^A-Za-z0-9_-]/g, '_')
      .slice(0, 40) || 'file';
  const suffix = index > 0 ? `_${index}` : '';
  return `${Date.now()}${suffix}_${base}${ext.replace(/[^a-z0-9.]/g, '')}`;
}

function isAllowedBillFile(file: File): boolean {
  if (file.type) {
    return file.type.startsWith('image/') || file.type === 'application/pdf';
  }
  return /\.(jpe?g|png|gif|webp|heic|heif|bmp|pdf)$/i.test(file.name);
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function defaultPickDate(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + Math.max(0, days || 0));
  return toIsoDate(d);
}

export function NewBillPage({
  user,
  branch,
  settings,
  prefill,
  onClearPrefill,
  onDraftChange,
  onBillCreated,
  onNavigate,
}: NewBillPageProps) {
  const [mode, setMode] = useState<BillMode>('full');

  // Smart autocomplete search
  const [searchText, setSearchText] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  // Direct plate autocomplete on #nb-plate
  const [plateResults, setPlateResults] = useState<SearchResultItem[]>([]);
  const [plateSearching, setPlateSearching] = useState(false);
  const [plateOpen, setPlateOpen] = useState(false);

  // Linked IDs
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [queueId, setQueueId] = useState<number | null>(null);

  // Vehicle fields
  const [plate, setPlate] = useState('');
  const [province, setProvince] = useState('นราธิวาส');
  const [carType, setCarType] = useState<CarTypeCode>('sedan');
  const [cc, setCc] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [color, setColor] = useState('');
  const [regDate, setRegDate] = useState('');
  const [taxExp, setTaxExp] = useState('');
  const [prbExp, setPrbExp] = useState('');
  const [insExp, setInsExp] = useState('');
  // ไม่เติมบริษัทให้เอง แค่แนะนำบริษัทครั้งก่อน (ของรถคันนี้ หรือที่เลือกล่าสุดของประเภทรถนี้)
  const [prbCompany, setPrbCompany] = useState('');
  const [prbCoHint, setPrbCoHint] = useState(() => loadLastPrbCoMap().sedan || '');
  const [insCompany, setInsCompany] = useState('');
  const prbCoFromVehicleRef = useRef(false);

  // Customer fields
  const [prefix, setPrefix] = useState('คุณ');
  const [prefixOpen, setPrefixOpen] = useState(false);
  const [prefixTyped, setPrefixTyped] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [tel, setTel] = useState('');
  const [idCard, setIdCard] = useState('');
  const [address, setAddress] = useState('');

  // Collapsible sections
  const [showOptionalDetails, setShowOptionalDetails] = useState(false);
  const [showTransferSection, setShowTransferSection] = useState(false);
  const [showInsuranceSection, setShowInsuranceSection] = useState(false);
  const [showExtraSection, setShowExtraSection] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [mobileSummaryExpanded, setMobileSummaryExpanded] = useState(false);

  // Service toggles — เริ่มแบบยังไม่เลือกงาน พนักงานกดเลือกงานในข้อ 1 ก่อน
  const [jobPicked, setJobPicked] = useState(false);
  const [wantTax, setWantTax] = useState(false);
  const [wantInsp, setWantInsp] = useState<boolean | null>(false);
  const [wantPrb, setWantPrb] = useState(false);
  /** กด "งานอื่น / เลือกเอง" ไว้ ให้ติ๊กบริการเองทีละอย่าง */
  const [customJob, setCustomJob] = useState(false);

  // Fee fields + manual override tracking
  const [overrides, setOverrides] = useState<Set<OverrideField>>(() => new Set());
  const [taxAmt, setTaxAmt] = useState('');
  const [inspAmt, setInspAmt] = useState('');
  const [lateAmt, setLateAmt] = useState('');
  const [taxFeeAmt, setTaxFeeAmt] = useState('');
  const [prbAmt, setPrbAmt] = useState('');
  const [prbFeeAmt, setPrbFeeAmt] = useState('');

  // Transfer / other DLT fees
  const [transferFee, setTransferFee] = useState('');
  const [moveFee, setMoveFee] = useState('');
  const [colorChangeFee, setColorChangeFee] = useState('');
  const [transferInspFee, setTransferInspFee] = useState('');
  const [paperworkFee, setPaperworkFee] = useState('');
  const [stampDutyFee, setStampDutyFee] = useState('');
  const [serviceFee, setServiceFee] = useState('');

  // Voluntary Insurance
  const [insFull, setInsFull] = useState('');
  const [insDeposit, setInsDeposit] = useState('');

  // Extra & Discount & Note
  const [extra1Label, setExtra1Label] = useState('');
  const [extra1Amt, setExtra1Amt] = useState('');
  const [extra2Label, setExtra2Label] = useState('');
  const [extra2Amt, setExtra2Amt] = useState('');
  const [discountAmt, setDiscountAmt] = useState('');
  const [pickDate, setPickDate] = useState(() => defaultPickDate(settings.pick_days || 3));
  const [note, setNote] = useState('');

  // Payment fields
  const [selectedMethods, setSelectedMethods] = useState<Set<PaymentMethodKey>>(
    () => new Set(),
  );
  // ลูกค้ายังไม่จ่าย ต้องกดเลือกเอง ไม่ปล่อยให้บิลค้างโดยไม่ตั้งใจ
  const [payLater, setPayLater] = useState(false);
  const [payAmounts, setPayAmounts] = useState<Record<PaymentMethodKey, string>>({
    cash: '',
    transfer: '',
    card: '',
  });
  const [showQr, setShowQr] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);

  // Submission & Receipt modal
  const idempotencyKeyRef = useRef<string>(createIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [createdBill, setCreatedBill] = useState<Bill | null>(null);
  const [afterSaveInfo, setAfterSaveInfo] = useState<{ paid: number; change: number } | undefined>(
    undefined,
  );

  // Determine input mode for selected car type (cc vs kg)
  const carTypeMeta = useMemo(
    () => CAR_TYPES.find(([code]) => code === carType),
    [carType],
  );
  const [clearArmed, setClearArmed] = useState(false);
  const sizeKind = carTypeMeta?.[2] ?? 'none';

  // Live tax breakdown from src/lib/tax.ts
  const taxBreakdown = useMemo(
    () =>
      calculateTaxBreakdown({
        carType,
        cc: numVal(cc),
        weightKg: numVal(weightKg),
        regDate: regDate || null,
        taxExpDate: taxExp || null,
        inspOnly: mode === 'insp',
        wantInsp: mode === 'insp' ? true : wantInsp,
        wantTax: mode === 'insp' ? false : wantTax,
        wantPrb: mode === 'insp' ? false : wantPrb,
        settings: {
          fee_tax: settings.fee_tax,
          fee_prb_moto: settings.fee_prb_moto,
          fee_prb_car: settings.fee_prb_car,
          fee_tr_car: settings.fee_tr_car,
          fee_tr_moto: settings.fee_tr_moto,
          insp_car: settings.insp_car,
          insp_heavy: settings.insp_heavy,
          insp_moto: settings.insp_moto,
          insp_age_car: settings.insp_age_car,
          insp_age_moto: settings.insp_age_moto,
        },
      }),
    [carType, cc, weightKg, regDate, taxExp, mode, wantInsp, wantTax, wantPrb, settings],
  );

  /** อายุรถถึงเกณฑ์ต้องตรวจสภาพ ไม่ว่าจะเลือกงานไหนไว้ */
  const autoInspNeeded = useMemo(
    () =>
      calculateTaxBreakdown({
        carType,
        cc: numVal(cc),
        weightKg: numVal(weightKg),
        regDate: regDate || null,
        taxExpDate: taxExp || null,
        inspOnly: false,
        wantInsp: null,
        wantTax: true,
        wantPrb: true,
        settings,
      }).insp > 0,
    [carType, cc, weightKg, regDate, taxExp, settings],
  );

  // Sync non-overridden calculated values into form inputs
  useEffect(() => {
    if (!overrides.has('tax')) setTaxAmt(fmtInput(taxBreakdown.taxRounded));
    if (!overrides.has('insp')) setInspAmt(fmtInput(taxBreakdown.inspRounded));
    if (!overrides.has('late')) setLateAmt(fmtInput(taxBreakdown.latePenaltyRounded));
    if (!overrides.has('taxFee')) setTaxFeeAmt(fmtInput(taxBreakdown.taxServiceFee));
    if (!overrides.has('prb')) setPrbAmt(fmtInput(taxBreakdown.prbRounded));
    if (!overrides.has('prbFee')) setPrbFeeAmt(fmtInput(taxBreakdown.prbFee));
  }, [taxBreakdown, overrides]);

  // แจ้งว่ามีบิลกรอกค้าง หน้าอื่นจะได้ไม่ทำข้อมูลหาย
  const draftName =
    plate.trim() ||
    firstName.trim() ||
    ([lastName, tel, cc, weightKg, regDate, taxExp, idCard, address, brand, model, color, note].some((v) => v.trim())
      ? 'รถที่ยังไม่ใส่ทะเบียน'
      : null);
  useEffect(() => {
    // บันทึกแล้วไม่นับว่าค้าง แม้ใบเสร็จยังเปิดอยู่
    onDraftChange?.(createdBill ? null : draftName);
  }, [draftName, createdBill, onDraftChange]);

  // Apply prefill when provided
  useEffect(() => {
    if (!prefill) return;
    // เริ่มจากฟอร์มว่าง ไม่ให้ข้อมูลรถหรือลูกค้าคนก่อนปนมา
    resetForm();
    const v = prefill.vehicle;
    const c = prefill.customer;
    if (v) {
      if (v.plate) setPlate(v.plate);
      if (v.province) setProvince(v.province);
      if (v.car_type && CAR_TYPES.some(([code]) => code === v.car_type)) {
        setCarType(v.car_type as CarTypeCode);
      }
      if (v.cc != null) setCc(String(v.cc));
      if (v.weight_kg != null) setWeightKg(String(v.weight_kg));
      if (v.brand) setBrand(v.brand);
      if (v.model) setModel(v.model);
      if (v.color) setColor(v.color);
      if (v.reg_date) setRegDate(toIsoDate(v.reg_date));
      if (v.tax_exp) setTaxExp(toIsoDate(v.tax_exp));
      if (v.prb_exp) setPrbExp(toIsoDate(v.prb_exp));
      if (v.ins_exp) setInsExp(toIsoDate(v.ins_exp));
      if (v.prb_company) {
        prbCoFromVehicleRef.current = true;
        setPrbCoHint(v.prb_company);
      } else {
        prbCoFromVehicleRef.current = false;
      }
      setPrbCompany('');
      if (v.ins_company) setInsCompany(v.ins_company);
    }
    if (c) {
      if (c.id) setCustomerId(c.id);
      if (c.prefix) setPrefix(c.prefix);
      if (c.first_name) setFirstName(c.first_name);
      if (c.last_name) setLastName(c.last_name);
      if (c.tel) setTel(c.tel);
      if (c.id_card) setIdCard(c.id_card);
      if (c.address) setAddress(c.address);
    }
    if (prefill.queueId) {
      setQueueId(prefill.queueId);
      setMode('insp');
      setJobPicked(true);
    }
    setOverrides(new Set());
  }, [prefill]);

  // Debounced smart autocomplete search
  useEffect(() => {
    const q = searchText.trim();
    if (q.length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const pattern = `*${q}*`;
        const [vehRes, custRes] = await Promise.all([
          api
            .from<Vehicle>('vehicles')
            .select('*,customers(*)')
            .or(`plate.ilike.${pattern},brand.ilike.${pattern},model.ilike.${pattern}`)
            .order('updated_at', { ascending: false })
            .limit(8),
          api
            .from<Customer>('customers')
            .select('*')
            .or(`first_name.ilike.${pattern},last_name.ilike.${pattern},tel.ilike.${pattern}`)
            .order('updated_at', { ascending: false })
            .limit(6),
        ]);

        if (cancelled) return;

        const list: SearchResultItem[] = [];
        const seenCustIds = new Set<number>();

        for (const v of vehRes.data || []) {
          const c = v.customers ?? null;
          if (c?.id) seenCustIds.add(c.id);
          list.push({
            key: `v-${v.id}`,
            vehicle: v,
            customer: c,
            label: `${v.plate} ${v.province || ''}`.trim(),
            sublabel: [
              carTypeLabel(v.car_type),
              c ? `${c.prefix || 'คุณ'}${c.first_name} ${c.last_name || ''}`.trim() : null,
              c?.tel || null,
            ]
              .filter(Boolean)
              .join(' · '),
          });
        }

        for (const c of custRes.data || []) {
          if (seenCustIds.has(c.id)) continue;
          list.push({
            key: `c-${c.id}`,
            customer: c,
            label: `${c.prefix || 'คุณ'}${c.first_name} ${c.last_name || ''}`.trim(),
            sublabel: [c.tel ? `โทร ${c.tel}` : null, c.address || null]
              .filter(Boolean)
              .join(' · ') || 'ลูกค้าเดิมในระบบ',
          });
        }

        setSearchResults(list);
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchText]);

  // Debounced plate autocomplete directly on #nb-plate
  useEffect(() => {
    const q = plate.trim();
    if (!plateOpen || q.length < 2) {
      setPlateResults([]);
      setPlateSearching(false);
      return;
    }

    let cancelled = false;
    setPlateSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const pattern = `*${q}*`;
        const vehRes = await api
          .from<Vehicle>('vehicles')
          .select('*,customers(*)')
          .or(`plate.ilike.${pattern}`)
          .order('updated_at', { ascending: false })
          .limit(6);

        if (cancelled) return;

        const list: SearchResultItem[] = (vehRes.data || []).map((v) => {
          const c = v.customers ?? null;
          const custName = c && (c.first_name || c.last_name)
            ? `${c.prefix || 'คุณ'}${c.first_name || ''}${c.last_name ? ` ${c.last_name}` : ''}`.trim()
            : null;
          return {
            key: `pv-${v.id}`,
            vehicle: v,
            customer: c,
            label: `${v.plate} ${v.province || ''}`.trim(),
            sublabel: [
              custName,
              carTypeLabel(v.car_type),
              c?.tel || null,
            ]
              .filter(Boolean)
              .join(' · '),
          };
        });
        setPlateResults(list);
      } catch {
        if (!cancelled) setPlateResults([]);
      } finally {
        if (!cancelled) setPlateSearching(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [plate, plateOpen]);

  // ทะเบียนนี้เปิดบิลวันนี้ไปแล้วหรือยัง (กันเปิดบิลซ้ำ)
  const [sameDayBills, setSameDayBills] = useState<Array<{ bill_no: string | null; total: number }>>([]);
  useEffect(() => {
    const p = plate.trim();
    const prov = province.trim();
    setSameDayBills([]);
    if (p.length < 3 || !prov) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const v = await api.from<Vehicle>('vehicles').select('id').eq('plate', p).eq('province', prov).limit(1);
      const vid = v.data?.[0]?.id;
      if (!vid || cancelled) return;
      const [from] = bkkDayRange(toIsoDate(new Date()));
      const b = await api
        .from<{ bill_no: string | null; total: number }>('bills')
        .select('bill_no,total')
        .eq('vehicle_id', vid)
        .neq('status', 'void')
        .gte('bill_at', from)
        .limit(5);
      if (!cancelled) setSameDayBills(b.data || []);
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [plate, province]);

  const applySearchPick = (item: SearchResultItem) => {
    const v = item.vehicle;
    const c = item.customer;
    if (v) {
      setPlate(v.plate || '');
      if (v.province) setProvince(v.province);
      if (v.car_type && CAR_TYPES.some(([code]) => code === v.car_type)) {
        setCarType(v.car_type as CarTypeCode);
      }
      setCc(v.cc != null ? String(v.cc) : '');
      setWeightKg(v.weight_kg != null ? String(v.weight_kg) : '');
      setBrand(v.brand || '');
      setModel(v.model || '');
      setColor(v.color || '');
      setRegDate(v.reg_date ? toIsoDate(v.reg_date) : '');
      setTaxExp(v.tax_exp ? toIsoDate(v.tax_exp) : '');
      setPrbExp(v.prb_exp ? toIsoDate(v.prb_exp) : '');
      setInsExp(v.ins_exp ? toIsoDate(v.ins_exp) : '');
      setPrbCompany('');
      if (v.prb_company) {
        prbCoFromVehicleRef.current = true;
        setPrbCoHint(v.prb_company);
      } else {
        prbCoFromVehicleRef.current = false;
        const nextType =
          v.car_type && CAR_TYPES.some(([code]) => code === v.car_type)
            ? v.car_type
            : carType;
        setPrbCoHint(loadLastPrbCoMap()[nextType] || '');
      }
      setInsCompany(v.ins_company || '');
      setOverrides(new Set());
    }
    if (c) {
      setCustomerId(c.id);
      setPrefix(c.prefix || 'คุณ');
      setFirstName(c.first_name || '');
      setLastName(c.last_name || '');
      setTel(c.tel || '');
      setIdCard(c.id_card || '');
      setAddress(c.address || '');
    }
    setSearchText('');
    setSearchOpen(false);
    setPlateOpen(false);
    setPlateResults([]);
    setErrorMsg(null);
  };

  // Recalculate bill summary using src/lib/tax.ts
  const summary = useMemo(
    () =>
      recalcBillSummary({
        tax: mode === 'insp' ? 0 : numVal(taxAmt),
        insp: numVal(inspAmt),
        late: mode === 'insp' ? 0 : numVal(lateAmt),
        taxFee: mode === 'insp' ? 0 : numVal(taxFeeAmt),
        prb: mode === 'insp' ? 0 : numVal(prbAmt),
        prbFee: mode === 'insp' ? 0 : numVal(prbFeeAmt),
        transferFee: mode === 'insp' ? 0 : numVal(transferFee),
        moveFee: mode === 'insp' ? 0 : numVal(moveFee),
        colorChangeFee: mode === 'insp' ? 0 : numVal(colorChangeFee),
        transferInspFee: mode === 'insp' ? 0 : numVal(transferInspFee),
        paperworkFee: mode === 'insp' ? 0 : numVal(paperworkFee),
        stampDutyFee: mode === 'insp' ? 0 : numVal(stampDutyFee),
        serviceFee: mode === 'insp' ? 0 : numVal(serviceFee),
        insFull: mode === 'insp' ? 0 : numVal(insFull),
        insDeposit:
          mode === 'insp'
            ? 0
            : insDeposit.trim() !== ''
              ? numVal(insDeposit)
              : null,
        extra1Label,
        extra1: numVal(extra1Amt),
        extra2Label,
        extra2: numVal(extra2Amt),
        discount: numVal(discountAmt),
      }),
    [
      mode,
      taxAmt,
      inspAmt,
      lateAmt,
      taxFeeAmt,
      prbAmt,
      prbFeeAmt,
      transferFee,
      moveFee,
      colorChangeFee,
      transferInspFee,
      paperworkFee,
      stampDutyFee,
      serviceFee,
      insFull,
      insDeposit,
      extra1Label,
      extra1Amt,
      extra2Label,
      extra2Amt,
      discountAmt,
    ],
  );

  // Remembered PRB insurer per vehicle type when carType changes (unless overridden by prefill/picked vehicle)
  useEffect(() => {
    if (prbCoFromVehicleRef.current) return;
    setPrbCoHint(loadLastPrbCoMap()[carType] || '');
  }, [carType]);

  const handlePrbCompanyChange = (val: string) => {
    prbCoFromVehicleRef.current = false;
    setPrbCompany(val);
    if (val.trim()) {
      saveLastPrbCo(carType, val);
    }
  };

  // Payment calculations
  const parsePay = useCallback(
    (key: PaymentMethodKey): number => {
      if (!selectedMethods.has(key)) return 0;
      return round2(numVal(payAmounts[key]));
    },
    [selectedMethods, payAmounts],
  );

  const totalEnteredPay = round2(parsePay('cash') + parsePay('transfer') + parsePay('card'));
  const targetPay = summary.collectToday > 0 ? summary.collectToday : summary.total;
  const prevTargetRef = useRef(targetPay);
  useEffect(() => {
    const prev = prevTargetRef.current;
    prevTargetRef.current = targetPay;
    setPayAmounts((a) => followDue(a, selectedMethods, prev, targetPay));
  }, [targetPay, selectedMethods]);
  const remainingPay = round2(targetPay - totalEnteredPay);
  const changeAmt = remainingPay < -0.004 ? round2(-remainingPay) : 0;

  const shop = formatShopInfo(branch);
  const qrAmount = parsePay('transfer') || Math.max(0, round2(targetPay - parsePay('cash') - parsePay('card')));
  const qrSvg = useMemo(() => {
    if (!showQr || !shop.promptpay || qrAmount <= 0) return '';
    return makeQrSvg(buildPromptPayPayload(shop.promptpay, qrAmount));
  }, [showQr, shop.promptpay, qrAmount]);

  const setManualField = (field: OverrideField, setter: (v: string) => void, val: string) => {
    setOverrides((prev) => {
      const next = new Set(prev);
      next.add(field);
      return next;
    });
    setter(val);
  };

  const resetAutoCalc = () => {
    setOverrides(new Set());
  };

  const togglePayMethod = (key: PaymentMethodKey) => {
    setErrorMsg(null);
    setPayLater(false);
    setSelectedMethods((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
        setPayAmounts((a) => ({ ...a, [key]: '' }));
        if (key === 'transfer') setShowQr(false);
      } else {
        next.add(key);
        const already = Array.from(prev).reduce((sum, k) => sum + round2(numVal(payAmounts[k])), 0);
        const rem = Math.max(0, round2(targetPay - already));
        setPayAmounts((a) => ({ ...a, [key]: rem > 0 ? rem.toFixed(2) : a[key] }));
      }
      return next;
    });
  };

  const fillFullBalance = (key: PaymentMethodKey) => {
    const others = PAY_METHODS.reduce(
      (sum, m) => (m.key === key ? sum : sum + parsePay(m.key)),
      0,
    );
    const rem = Math.max(0, round2(targetPay - others));
    setSelectedMethods((prev) => new Set(prev).add(key));
    setPayAmounts((a) => ({ ...a, [key]: rem > 0 ? rem.toFixed(2) : '' }));
  };

  const resetForm = useCallback(() => {
    setCustomerId(null);
    setQueueId(null);
    setPlate('');
    setProvince('นราธิวาส');
    setCarType('sedan');
    setCc('');
    setWeightKg('');
    setBrand('');
    setModel('');
    setColor('');
    setRegDate('');
    setTaxExp('');
    setPrbExp('');
    setInsExp('');
    prbCoFromVehicleRef.current = false;
    setPrbCompany('');
    setPrbCoHint(loadLastPrbCoMap().sedan || '');
    setInsCompany('');
    setPrefix('คุณ');
    setFirstName('');
    setLastName('');
    setTel('');
    setIdCard('');
    setAddress('');
    setMode('full');
    setJobPicked(false);
    setWantTax(false);
    setWantInsp(false);
    setWantPrb(false);
    setCustomJob(false);
    setShowMore(false);
    setOverrides(new Set());
    setTransferFee('');
    setMoveFee('');
    setColorChangeFee('');
    setTransferInspFee('');
    setPaperworkFee('');
    setStampDutyFee('');
    setServiceFee('');
    setInsFull('');
    setInsDeposit('');
    setExtra1Label('');
    setExtra1Amt('');
    setExtra2Label('');
    setExtra2Amt('');
    setDiscountAmt('');
    setPickDate(defaultPickDate(settings.pick_days || 3));
    setNote('');
    setSelectedMethods(new Set());
    setPayLater(false);
    setPayAmounts({ cash: '', transfer: '', card: '' });
    setShowQr(false);
    setPendingFiles([]);
    setPlateOpen(false);
    setPlateResults([]);
    setErrorMsg(null);
    idempotencyKeyRef.current = createIdempotencyKey();
  }, [settings.pick_days]);

  const clearForm = () => {
    if (!clearArmed) {
      setClearArmed(true);
      return;
    }
    setClearArmed(false);
    if (prefill) onClearPrefill();
    resetForm();
  };

  const jumpToField = (fieldId: string) => {
    const el = document.getElementById(fieldId);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const target =
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLButtonElement ||
      el.hasAttribute('tabindex')
        ? el
        : (el.querySelector<HTMLElement>('input, select, button') ?? el);
    target.focus({ preventScroll: true });
  };

  const failAt = (msg: string, fieldId: string) => {
    setErrorMsg(msg);
    const el = document.getElementById(fieldId);
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  };

  // ช่องที่ระบบต้องใช้คิดยอด ขาดช่องไหนให้บอกชื่อช่อง (รถแต่ละประเภทใช้ไม่เหมือนกัน)
  const byWeight = sizeKind === 'kg' || sizeKind === 'ev';
  const sizeLabel = byWeight ? 'น้ำหนักรถ' : 'ขนาดเครื่อง (CC)';
  const taxAuto = mode === 'full' && wantTax && !overrides.has('tax');
  const motoPrbAuto = mode === 'full' && wantPrb && isMotoType(carType) && !overrides.has('prb');
  const needsSizeForAmount =
    motoPrbAuto || (taxAuto && taxBreakdown.supported && !isMotoType(carType));
  const missingForTax = [
    needsSizeForAmount && !(byWeight ? weightKg : cc).trim() ? sizeLabel : '',
    taxAuto && carType === 'sedan' && !regDate ? 'วันจดทะเบียน' : '',
    taxAuto && taxBreakdown.supported && !taxExp ? 'วันสิ้นอายุภาษีเดิม' : '',
  ].filter(Boolean);
  const taxMissing = taxAuto && numVal(taxAmt) <= 0;
  // ขาย พ.ร.บ. ต้องระบุบริษัท (ใช้คิดค่าคอมประกัน)
  const prbSold = summary.items.some(([label, amount]) => label === 'พ.ร.บ.' && amount > 0);
  const prbCoMissing = prbSold && !prbCompany.trim();
  const prbCoChoices = [
    ...new Set([...(prbCoHint ? [prbCoHint] : []), ...Object.keys(settings.comm?.co || {}), ...COMMON_PRB_COMPANIES]),
  ].slice(0, 6);

  const satangAmt = summary.total > 0 ? round2(summary.total - Math.floor(summary.total)) : 0;
  const canRoundDown = satangAmt > 0.004;
  const handleRoundDown = () => {
    if (!canRoundDown) return;
    const nextDisc = round2(numVal(discountAmt) + satangAmt);
    setDiscountAmt(nextDisc.toFixed(2));
  };

  const nextMissing = useMemo<{ label: string; fieldId: string } | null>(() => {
    if (!jobPicked && summary.total <= 0) {
      return { label: 'ยังขาด: เลือกงานในข้อ 1', fieldId: 'nb-job' };
    }
    if (!plate.trim()) {
      return { label: 'ยังขาด: ทะเบียนรถ', fieldId: 'nb-plate' };
    }
    if (!firstName.trim()) {
      return { label: 'ยังขาด: ชื่อลูกค้า', fieldId: 'nb-name' };
    }
    if (taxMissing) {
      const targetId = missingForTax.includes(sizeLabel)
        ? 'nb-size'
        : missingForTax.includes('วันจดทะเบียน')
          ? 'nb-regdate'
          : missingForTax.includes('วันสิ้นอายุภาษีเดิม')
            ? 'nb-taxexp'
            : 'nb-tax';
      return {
        label: missingForTax.length ? `ยังขาด: ${missingForTax[0]}` : 'ยังขาด: ค่าภาษีรถ',
        fieldId: targetId,
      };
    }
    if (prbCoMissing) {
      return { label: 'ยังขาด: บริษัท พ.ร.บ.', fieldId: 'nb-prbco' };
    }
    if (selectedMethods.size === 0 && !payLater) {
      return { label: 'ยังขาด: วิธีรับชำระเงิน', fieldId: 'nb-pay' };
    }
    return null;
  }, [
    jobPicked,
    summary.total,
    plate,
    firstName,
    taxMissing,
    missingForTax,
    sizeLabel,
    prbCoMissing,
    selectedMethods.size,
    payLater,
  ]);

  const mobilePayStatus = useMemo<{ text: string; tone: string } | null>(() => {
    if (summary.total <= 0) return null;
    if (payLater) {
      return { text: 'ค้างชำระ', tone: 'border-amber-200 bg-amber-50 text-amber-800' };
    }
    if (selectedMethods.size === 0) {
      return { text: 'ยังไม่เลือกจ่าย', tone: 'border-slate-200 bg-slate-100 text-slate-600' };
    }
    if (remainingPay > 0.004) {
      return { text: 'ค้างชำระ', tone: 'border-amber-200 bg-amber-50 text-amber-800' };
    }
    return { text: 'รับครบ', tone: 'border-emerald-200 bg-emerald-50 text-emerald-700' };
  }, [summary.total, payLater, selectedMethods.size, remainingPay]);

  const handlePickFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length === 0) return;

    const valid: File[] = [];
    const invalidTypeNames: string[] = [];
    const oversizedNames: string[] = [];

    for (const file of picked) {
      if (!isAllowedBillFile(file)) {
        invalidTypeNames.push(file.name);
      } else if (file.size > MAX_BILL_FILE_BYTES) {
        oversizedNames.push(file.name);
      } else {
        valid.push(file);
      }
    }

    if (valid.length > 0) {
      setPendingFiles((prev) => [...prev, ...valid]);
    }

    if (invalidTypeNames.length > 0 || oversizedNames.length > 0) {
      const reasons: string[] = [];
      if (invalidTypeNames.length > 0) {
        reasons.push(`ไฟล์ไม่รองรับ (รองรับเฉพาะรูปภาพและ PDF): ${invalidTypeNames.join(', ')}`);
      }
      if (oversizedNames.length > 0) {
        reasons.push(`ขนาดไฟล์เกิน 10 MB: ${oversizedNames.join(', ')}`);
      }
      setErrorMsg(reasons.join(' · '));
    } else {
      setErrorMsg(null);
    }
  };

  const handleRemovePendingFile = (index: number) => {
    setPendingFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSaveBill = async () => {
    setErrorMsg(null);

    if (!branch?.id) {
      setErrorMsg('กรุณาเลือกสาขาก่อนเปิดบิล');
      return;
    }
    if (!jobPicked && summary.total <= 0) {
      failAt('กรุณาเลือกงานในข้อ 1 ก่อนบันทึกบิล', 'nb-job');
      return;
    }
    if (!plate.trim()) {
      failAt('กรุณาระบุเลขทะเบียนรถ', 'nb-plate');
      return;
    }
    if (!firstName.trim()) {
      failAt('กรุณาระบุชื่อลูกค้า', 'nb-name');
      return;
    }
    if (taxMissing) {
      failAt(
        missingForTax.length
          ? `ยังไม่มีค่าภาษี กรุณากรอก${missingForTax.join(', ')} หรือพิมพ์ค่าภาษีเอง ถ้าไม่มีค่าภาษีให้พิมพ์ 0`
          : 'ยังไม่มีค่าภาษี กรุณาพิมพ์ค่าภาษีเอง ถ้าไม่มีค่าภาษีให้พิมพ์ 0',
        missingForTax.includes(sizeLabel) ? 'nb-size' : 'nb-tax',
      );
      return;
    }
    if (prbCoMissing) {
      failAt('กรุณาเลือกบริษัท พ.ร.บ. (ระบบใช้คิดค่าคอมประกัน)', 'nb-prbco');
      return;
    }
    if (summary.total <= 0) {
      setErrorMsg('ยอดรวมบิลต้องมากกว่า 0 บาท กรุณาตรวจสอบรายการค่าบริการ');
      return;
    }

    if (selectedMethods.size === 0 && !payLater) {
      failAt('กรุณาเลือกวิธีรับชำระเงิน ถ้าลูกค้ายังไม่จ่าย ให้เลือก "ยังไม่รับเงิน"', 'nb-pay');
      return;
    }
    const built = buildPayments(payAmounts, selectedMethods, targetPay);
    if (built.error) {
      setErrorMsg(built.error);
      return;
    }
    const pays = built.payments.map((p) => ({ ...p, by_name: user.name }));

    const who = splitTitle(prefix.trim() || 'คุณ', firstName.trim());
    const fullName = `${who.name}${lastName.trim() ? ` ${lastName.trim()}` : ''}`;
    const payload: Record<string, unknown> = {
      client_key: idempotencyKeyRef.current,
      branch_id: branch.id,
      cust_id: customerId,
      queue_id: queueId,
      cust: {
        prefix: who.prefix,
        first_name: who.name,
        last_name: lastName.trim(),
        tel: tel.trim(),
        id_card: idCard.trim(),
        address: address.trim(),
        tumbol: '',
        amphoe: '',
        province: '',
        zipcode: '',
        short_note: '',
        note: '',
      },
      veh: {
        plate: plate.trim(),
        province: province.trim() || 'นราธิวาส',
        car_type: carType,
        body: '',
        brand: brand.trim(),
        model: model.trim(),
        color: color.trim(),
        chassis_no: '',
        engine_no: '',
        cc: cc ? Math.round(numVal(cc)) : null,
        weight_kg: weightKg ? Math.round(numVal(weightKg)) : null,
        reg_date: regDate || null,
        tax_exp: taxExp || null,
        prb_exp: prbExp || null,
        ins_exp: insExp || null,
        ins_company: insCompany.trim(),
        prb_company: prbCompany.trim(),
        k_exp: null,
      },
      bill: {
        snapshot: {
          plate: plate.trim(),
          prov: province.trim() || 'นราธิวาส',
          prefix: who.prefix,
          name: fullName,
          tel: tel.trim(),
          addr: address.trim(),
          ctype: carType,
          type: carTypeLabel(carType),
          model: [brand.trim(), model.trim()].filter(Boolean).join(' '),
          cc: cc || weightKg || '',
          insCo: insCompany.trim(),
          prbCo: prbCompany.trim(),
        },
        items: summary.items,
        ins_premium: summary.insFull,
        discount: summary.discount,
        total: summary.total,
        pick_date: mode === 'insp' ? null : pickDate || null,
        note: note.trim(),
        files_pending: [],
      },
      pays,
    };

    setSubmitting(true);
    try {
      const res = await api.bills.create(payload);
      if (res.error || !res.data?.id) {
        setErrorMsg(
          `${friendlyErr(res.error)} — สามารถกดบันทึกซ้ำได้อย่างปลอดภัย (ระบบป้องกันบิลซ้ำอัตโนมัติ)`,
        );
        return;
      }

      const newBillId = res.data.id;

      // Auto-upload queued slips / documents (non-blocking if any file fails)
      const filesToUpload = [...pendingFiles];
      let uploadFailCount = 0;
      if (filesToUpload.length > 0) {
        for (let i = 0; i < filesToUpload.length; i++) {
          const file = filesToUpload[i];
          try {
            const path = `${branch.id}/${newBillId}/${safeFileName(file.name, i)}`;
            const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
            const upRes = await api.files.upload(
              'bill-files',
              path,
              file,
              file.type || (isPdf ? 'application/pdf' : 'image/jpeg'),
            );
            if (upRes.error) {
              uploadFailCount++;
              continue;
            }
            const kind: 'image' | 'pdf' = isPdf ? 'pdf' : 'image';
            const insRes = await api.from<BillFile>('bill_files').insert({
              bill_id: newBillId,
              branch_id: branch.id,
              kind,
              path,
              file_name: file.name,
              size_bytes: file.size,
              by_name: user.name,
            });
            if (insRes.error) {
              uploadFailCount++;
            }
          } catch {
            uploadFailCount++;
          }
        }
      }

      const fetched = await api
        .from<Bill>('bills')
        .select('*,payments(*)')
        .eq('id', newBillId)
        .single();

      const paidNow = round2(pays.reduce((s, p) => s + p.amount, 0));
      const fallbackBill: Bill = {
        id: newBillId,
        branch_id: branch.id,
        bill_no: res.data.bill_no,
        bill_at: new Date().toISOString(),
        customer_id: res.data.customer_id,
        vehicle_id: res.data.vehicle_id,
        snapshot: (payload.bill as { snapshot: Bill['snapshot'] }).snapshot,
        items: summary.items,
        ins_premium: summary.insFull,
        discount: summary.discount,
        total: summary.total,
        pick_date: mode === 'insp' ? null : pickDate || null,
        note: note.trim(),
        status: paidNow >= summary.total - 0.004 ? 'paid' : 'open',
        files_pending: [],
        refund_total: 0,
        payments: pays.map((p, i) => ({
          id: res.data?.pay_ids?.[i] ?? i + 1,
          bill_id: newBillId,
          branch_id: branch.id,
          paid_at: new Date().toISOString(),
          amount: p.amount,
          method: p.method,
          by_name: p.by_name || user.name,
          verified: p.wait ? 0 : 1,
          rejected: 0,
          kind: 'pay',
        })),
      };

      if (uploadFailCount > 0) {
        setErrorMsg(
          `บันทึกบิลเรียบร้อยแล้ว แต่อัปโหลดไฟล์แนบไม่สำเร็จ ${uploadFailCount} ไฟล์ สามารถแนบเพิ่มเติมได้ในหน้ารายละเอียดบิล`,
        );
      }

      setCreatedBill(fetched.data ?? fallbackBill);
      setAfterSaveInfo({ paid: totalEnteredPay, change: changeAmt });
      onClearPrefill();
    } catch (err) {
      setErrorMsg(
        `${friendlyErr(err)} — สามารถกดบันทึกซ้ำได้อย่างปลอดภัย (ระบบป้องกันบิลซ้ำอัตโนมัติ)`,
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseReceipt = () => {
    const savedId = createdBill?.id;
    setCreatedBill(null);
    setAfterSaveInfo(undefined);
    resetForm();
    if (prefill) onClearPrefill();
    if (savedId) onBillCreated(savedId);
  };

  // 1-click quick service presets (never wipe plate, province, customer name, or phone)
  const activePreset = useMemo<JobId | null>(() => {
    if (!jobPicked) return null;
    if (mode === 'insp') return isMotoType(carType) ? 'insp_moto' : 'insp_car';
    if (customJob) return 'custom';
    // ยังไม่ได้ระบุว่าตรวจหรือไม่ ใช้ผลที่ระบบคิดจากอายุรถ ให้ปุ่มตรงกับยอดเสมอ
    if (wantTax && wantPrb) return (wantInsp ?? taxBreakdown.insp > 0) ? 'full_all' : 'tax_prb';
    if (wantPrb && !wantTax && wantInsp === false) return 'prb_only';
    // ไม่ซื้อ พ.ร.บ.: ตรวจ + ภาษี
    if (wantTax && !wantPrb && (wantInsp ?? taxBreakdown.insp > 0)) return 'tax_insp';
    return 'custom';
  }, [jobPicked, mode, carType, customJob, wantTax, wantPrb, wantInsp, taxBreakdown.insp]);

  const applyPreset = (preset: JobId) => {
    setJobPicked(true);
    if (preset === activePreset) {
      if (preset === 'full_all' || preset === 'tax_insp') setWantInsp(true);
      return;
    }
    setErrorMsg(null);
    setCustomJob(preset === 'custom');
    if (preset === 'insp_car') {
      setMode('insp');
      // เลือกรถกระบะหรือรถตู้ไว้แล้ว ให้คงไว้
      if (isMotoType(carType)) setCarType('sedan');
    } else if (preset === 'insp_moto') {
      setMode('insp');
      if (!isMotoType(carType)) setCarType('moto');
    } else {
      setMode('full');
      const isTaxJob = preset === 'full_all' || preset === 'tax_prb' || preset === 'tax_insp';
      setWantPrb(preset !== 'custom' && preset !== 'tax_insp');
      setWantTax(isTaxJob);
      setWantInsp(preset === 'full_all' || preset === 'tax_insp');
      if (preset === 'prb_only') {
        setPickDate('');
      } else if (isTaxJob) {
        setPickDate((prev) => prev || defaultPickDate(settings.pick_days || 3));
      }
    }
    setOverrides(new Set());
  };

  // ซ่อนช่องของบริการที่ไม่ได้เลือก แต่ถ้ามียอดอยู่ต้องเห็นเสมอ
  const inspOn = wantInsp ?? taxBreakdown.insp > 0;
  const showTaxFees = wantTax || numVal(taxAmt) + numVal(lateAmt) + numVal(taxFeeAmt) > 0;
  const showInspFee = inspOn || numVal(inspAmt) > 0;
  const showPrbFees = wantPrb || numVal(prbAmt) + numVal(prbFeeAmt) > 0;
  const needSize = wantTax || inspOn || (wantPrb && isMotoType(carType));
  const needRegDate = wantTax || wantInsp !== false;

  // งานโอน ประกัน และรายการอื่น: ซ่อนไว้จนกว่าจะกดหรือมียอดอยู่แล้ว
  const hasTransferFees = [
    transferFee, moveFee, colorChangeFee, transferInspFee, paperworkFee, stampDutyFee, serviceFee,
  ].some((v) => numVal(v) > 0);
  const showPickDateInline = mode === 'full' && (wantTax || hasTransferFees);
  const hasMoreValues = hasTransferFees || [
    insFull, insDeposit, extra1Amt, extra2Amt, discountAmt,
  ].some((v) => numVal(v) > 0) || Boolean(note.trim());
  const moreOpen = showMore || hasMoreValues || activePreset === 'custom';
  const inspMissing = activePreset === 'tax_prb' && Boolean(regDate) && autoInspNeeded;

  return (
    <div className="pb-28 lg:pb-6">
      <div className="saas-page-header mb-3">
        <div>
          <h1 className="saas-page-title">เปิดบิลใหม่</h1>
          <div className="saas-page-subtitle mt-1 flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${branchTone(branch?.id).pill}`}
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${branchTone(branch?.id).dot}`}
                aria-hidden="true"
              />
              สาขา {branch?.name || 'ยังไม่เลือกสาขา'}
            </span>
            <span>· พนักงาน {user.name}</span>
          </div>
        </div>
      </div>

      {/* Prefill Notice */}
      {prefill && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50/80 px-4 py-2.5 text-sm text-sky-900">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-sky-600" />
            <span>
              ดึงข้อมูลอัตโนมัติ
              {prefill.queueId ? ` จากคิวตรวจสภาพ #${prefill.queueId}` : ''}
              {prefill.vehicle?.plate ? ` · ทะเบียน ${prefill.vehicle.plate}` : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              onClearPrefill();
              resetForm();
            }}
            className="saas-btn-secondary min-h-[40px] px-2.5 py-1 text-xs text-sky-700"
          >
            <X className="h-3.5 w-3.5" />
            ล้างข้อมูล
          </button>
        </div>
      )}

      {/* เลือกงาน: ช่องกรอกด้านล่างจะเหลือเฉพาะที่งานนั้นใช้ */}
      <fieldset id="nb-job" tabIndex={-1} className="saas-card mb-3 p-4 outline-none">
        <legend className="sr-only">เลือกงาน</legend>
        <div aria-hidden="true" className="mb-3 flex items-center gap-2.5 text-sm font-semibold text-slate-900">
          <span className="saas-step-badge">1</span>
          ลูกค้ามาทำอะไร
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 2xl:grid-cols-7">
          {JOBS.map((job) => {
            const Icon = job.icon;
            const active = activePreset === job.id;
            return (
              <button
                key={job.id}
                type="button"
                onClick={() => applyPreset(job.id)}
                aria-pressed={active}
                className={`flex min-h-[48px] items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-sm font-semibold transition-colors ${
                  job.id === 'custom' ? 'max-sm:col-span-2' : ''
                } ${
                  active
                    ? 'border-sky-600 bg-sky-600 text-white'
                    : 'border-slate-300/90 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50 active:bg-slate-100'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-white' : 'text-slate-500'}`} />
                <span className="min-w-0">{job.label}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {/* Main 2-Column POS Layout */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start xl:grid-cols-[minmax(0,1fr)_380px]">
        {/* Left: Form Sections */}
        <div className="min-w-0 space-y-4">
          {/* Card 1: Vehicle & Customer */}
          <section className="saas-card">
            <div className="saas-section-header">
              <div className="flex items-center gap-2.5">
                <span className="saas-step-badge">2</span>
                <h2 className="text-sm font-semibold text-slate-900">ข้อมูลรถและลูกค้า</h2>
              </div>
              {customerId && (
                <span className="saas-badge saas-badge-emerald">
                  <User className="h-3 w-3" />
                  ลูกค้าเดิม #{customerId}
                </span>
              )}
            </div>

            <div className="p-4 sm:p-5">
              {/* ลูกค้าเดิม: เลือกแล้วเติมช่องด้านล่างให้ครบ */}
              <div className="mb-4 rounded-xl border border-sky-200 bg-sky-50/50 p-3">
                <label htmlFor="nb-find" className="saas-label text-sky-900">เคยมาแล้ว ค้นหาได้เลย</label>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="nb-find"
                    type="text"
                    value={searchText}
                    onFocus={() => setSearchOpen(true)}
                    onBlur={() => window.setTimeout(() => setSearchOpen(false), 180)}
                    onChange={(e) => {
                      setSearchText(e.target.value);
                      setSearchOpen(true);
                    }}
                    placeholder="พิมพ์ทะเบียน ชื่อ หรือเบอร์โทร"
                    className="saas-input bg-white pl-10 pr-10"
                  />
                  {searchText && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchText('');
                        setSearchResults([]);
                      }}
                      aria-label="ล้างคำค้นหา"
                      className="absolute right-2.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}

                  {searchOpen && searchText.trim().length >= 2 && (
                    <div className="absolute left-0 z-30 mt-1.5 w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[var(--shadow-popover)]">
                      {searching ? (
                        <div className="px-4 py-3 text-xs text-slate-400">กำลังค้นหา...</div>
                      ) : searchResults.length === 0 ? (
                        <div className="px-4 py-3 text-xs text-slate-500">
                          ไม่พบข้อมูลเดิม — สามารถกรอกข้อมูลลูกค้า/รถใหม่ด้านล่างได้เลย
                        </div>
                      ) : (
                        <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
                          {searchResults.map((item) => (
                            <button
                              key={item.key}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                applySearchPick(item);
                              }}
                              className="flex min-h-[44px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-sky-50/70"
                            >
                              <div className="min-w-0">
                                <div className="truncate text-sm font-semibold text-slate-900">
                                  {item.label}
                                </div>
                                <div className="truncate text-xs text-slate-500">{item.sublabel}</div>
                              </div>
                              <span className="saas-badge saas-badge-sky shrink-0">เลือกใช้</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-x-2.5 gap-y-3 sm:gap-3.5 2xl:grid-cols-4">
                <div className="relative">
                  <label htmlFor="nb-plate" className="saas-label">
                    ทะเบียนรถ <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="nb-plate"
                    type="text"
                    autoComplete="off"
                    value={plate}
                    onFocus={() => setPlateOpen(true)}
                    onBlur={() => window.setTimeout(() => setPlateOpen(false), 180)}
                    onChange={(e) => {
                      setPlate(e.target.value);
                      setPlateOpen(true);
                    }}
                    placeholder=""
                    className="saas-input font-semibold"
                  />
                  {plateOpen && plate.trim().length >= 2 && (plateSearching || plateResults.length > 0) && (
                    <div className="absolute left-0 top-full z-30 mt-1 w-full min-w-[240px] max-w-[calc(100vw-3rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[var(--shadow-popover)]">
                      {plateSearching ? (
                        <div className="px-3.5 py-2.5 text-xs text-slate-500">กำลังค้นหาทะเบียน...</div>
                      ) : (
                        <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
                          {plateResults.map((item) => (
                            <button
                              key={item.key}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                applySearchPick(item);
                              }}
                              className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3.5 py-2 text-left transition-colors hover:bg-sky-50/70"
                            >
                              <div className="min-w-0">
                                <div className="truncate text-sm font-semibold text-slate-900">
                                  {item.label}
                                </div>
                                <div className="truncate text-xs text-slate-500">{item.sublabel}</div>
                              </div>
                              <span className="saas-badge saas-badge-sky shrink-0">เลือก</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <label className="saas-label">
                    จังหวัด <span className="text-rose-500">*</span>
                  </label>
                  <ProvinceInput value={province} onChange={setProvince} placeholder="นราธิวาส" />
                </div>

                {sameDayBills.length > 0 && (
                  <p role="alert" className="col-span-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 2xl:col-span-4">
                    ทะเบียนนี้เปิดบิลวันนี้ไปแล้ว:{' '}
                    {sameDayBills.map((b) => `${b.bill_no || 'บิล'} (${money(b.total)} บาท)`).join(', ')} · ตรวจให้แน่ใจว่าไม่ได้เปิดซ้ำ
                  </p>
                )}

                <div className="col-span-2">
                  <label className="saas-label">
                    ประเภทรถ <span className="text-rose-500">*</span>
                  </label>
                  <div className="mb-2 grid grid-cols-2 gap-2" role="group" aria-label="เลือกกลุ่มประเภทรถด่วน">
                    <button
                      type="button"
                      aria-pressed={!isMotoType(carType)}
                      onClick={() => {
                        if (isMotoType(carType)) {
                          prbCoFromVehicleRef.current = false;
                          setCarType('sedan');
                          setOverrides(new Set());
                        }
                      }}
                      className={`flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${
                        !isMotoType(carType)
                          ? 'border-sky-600 bg-sky-600 text-white'
                          : 'border-slate-300/90 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50 active:bg-slate-100'
                      }`}
                    >
                      <Car className={`h-4 w-4 shrink-0 ${!isMotoType(carType) ? 'text-white' : 'text-slate-500'}`} />
                      <span>รถยนต์</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={isMotoType(carType)}
                      onClick={() => {
                        if (!isMotoType(carType)) {
                          prbCoFromVehicleRef.current = false;
                          setCarType('moto');
                          setOverrides(new Set());
                        }
                      }}
                      className={`flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${
                        isMotoType(carType)
                          ? 'border-sky-600 bg-sky-600 text-white'
                          : 'border-slate-300/90 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50 active:bg-slate-100'
                      }`}
                    >
                      <Bike className={`h-4 w-4 shrink-0 ${isMotoType(carType) ? 'text-white' : 'text-slate-500'}`} />
                      <span>รถจักรยานยนต์</span>
                    </button>
                  </div>
                  <select
                    value={carType}
                    onChange={(e) => {
                      prbCoFromVehicleRef.current = false;
                      setCarType(e.target.value as CarTypeCode);
                      setOverrides(new Set());
                    }}
                    className="saas-select text-ellipsis"
                  >
                    {CAR_TYPES.map(([code, label]) => (
                      <option key={code} value={code}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Customer Name + Phone */}
                <div className="col-span-2 2xl:col-span-3">
                  <label className="saas-label">
                    ชื่อลูกค้า <span className="text-rose-500">*</span>
                  </label>
                  <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2 sm:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1fr)]">
                    <div className="relative">
                      <input
                        type="text"
                        role="combobox"
                        aria-label="คำนำหน้าหรือยศ"
                        aria-expanded={prefixOpen}
                        aria-autocomplete="list"
                        autoComplete="off"
                        value={prefix}
                        onFocus={() => {
                          setPrefixOpen(true);
                          setPrefixTyped(false);
                        }}
                        onClick={() => {
                          if (!prefixOpen) {
                            setPrefixOpen(true);
                            setPrefixTyped(false);
                          }
                        }}
                        onBlur={() => {
                          window.setTimeout(() => {
                            setPrefixOpen(false);
                            setPrefixTyped(false);
                          }, 150);
                        }}
                        onChange={(e) => {
                          setPrefix(e.target.value);
                          setPrefixTyped(true);
                          setPrefixOpen(true);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setPrefixOpen(false);
                        }}
                        className="saas-input pr-7"
                      />
                      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      {prefixOpen && (
                        <ul
                          role="listbox"
                          className="absolute left-0 top-full z-50 mt-1 max-h-60 min-w-[8.5rem] overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
                        >
                          {(prefixTyped && prefix.trim()
                            ? COMMON_PREFIXES.filter((p) => p.includes(prefix.trim()))
                            : COMMON_PREFIXES
                          ).map((p) => (
                            <li
                              key={p}
                              role="option"
                              aria-selected={prefix === p}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                setPrefix(p);
                                setPrefixOpen(false);
                                setPrefixTyped(false);
                              }}
                              className={`flex min-h-[44px] cursor-pointer items-center px-3 text-sm ${
                                prefix === p ? 'bg-sky-50 font-semibold text-sky-800' : 'text-slate-800 hover:bg-slate-50'
                              }`}
                            >
                              {p}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <input
                      type="text"
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      onBlur={() => {
                        const fixed = splitTitle(prefix, firstName);
                        setPrefix(fixed.prefix);
                        setFirstName(fixed.name);
                      }}
                      id="nb-name"
                      aria-label="ชื่อ"
                      placeholder="ชื่อ"
                      className="saas-input"
                    />
                    <input
                      type="text"
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      aria-label="นามสกุล"
                      placeholder="นามสกุล"
                      className="saas-input col-span-2 sm:col-span-1"
                    />
                  </div>
                </div>

                <div className={mode === 'full' && needSize && sizeKind !== 'none' ? '' : 'col-span-2 sm:col-span-1'}>
                  <label className="saas-label">เบอร์โทร</label>
                  <input
                    type="tel"
                    value={tel}
                    onChange={(e) => setTel(e.target.value)}
                    placeholder=""
                    className="saas-input"
                  />
                </div>

              {/* Full mode: CC/Weight + Reg Date + Tax Exp inline */}
              {mode === 'full' && (needSize || needRegDate) && (
                <>
                  {needSize && (sizeKind === 'cc' || sizeKind === 'moto' || sizeKind === 'evmoto') && (
                    <div>
                      <label className="saas-label">ขนาดเครื่อง (CC)</label>
                      <input
                        type="number"
                        id="nb-size"
                        inputMode="numeric"
                        value={cc}
                        onChange={(e) => setCc(e.target.value)}
                        placeholder=""
                        className="saas-input tabular-nums"
                      />
                    </div>
                  )}

                  {needSize && (sizeKind === 'kg' || sizeKind === 'ev') && (
                    <div>
                      <label className="saas-label">น้ำหนักรถ (กก.)</label>
                      <input
                        type="number"
                        id="nb-size"
                        inputMode="numeric"
                        value={weightKg}
                        onChange={(e) => setWeightKg(e.target.value)}
                        placeholder=""
                        className="saas-input tabular-nums"
                      />
                    </div>
                  )}

                  {needRegDate && (
                    <div id="nb-regdate" className="col-span-2 sm:col-span-1">
                      <label className="saas-label">วันจดทะเบียน</label>
                      <ThaiDateInput value={regDate} onChange={setRegDate} clearable />
                    </div>
                  )}

                  {wantTax && (
                    <div id="nb-taxexp" className="col-span-2 sm:col-span-1">
                      <label className="saas-label">วันสิ้นอายุภาษีเดิม</label>
                      <ThaiDateInput value={taxExp} onChange={setTaxExp} clearable />
                    </div>
                  )}
                </>
              )}
              </div>

              {/* Collapsible Optional Details Drawer */}
              <div className="mt-4 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => setShowOptionalDetails((s) => !s)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 text-left text-sm font-semibold text-slate-600 transition-colors hover:text-sky-700"
                >
                  {showOptionalDetails ? (
                    <ChevronUp className="h-4 w-4" />
                  ) : (
                    <ChevronDown className="h-4 w-4" />
                  )}
                  ข้อมูลเพิ่มเติม (ยี่ห้อ/รุ่น, ที่อยู่, เลขบัตร{mode === 'insp' ? ', วันจดทะเบียน' : ''})
                </button>

                {showOptionalDetails && (
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="saas-label">ยี่ห้อรถ</label>
                      <input
                        type="text"
                        value={brand}
                        onChange={(e) => setBrand(e.target.value)}
                        placeholder=""
                        className="saas-input"
                      />
                    </div>
                    <div>
                      <label className="saas-label">รุ่นรถ</label>
                      <input
                        type="text"
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        placeholder=""
                        className="saas-input"
                      />
                    </div>
                    <div>
                      <label className="saas-label">สีรถ</label>
                      <input
                        type="text"
                        value={color}
                        onChange={(e) => setColor(e.target.value)}
                        placeholder=""
                        className="saas-input"
                      />
                    </div>
                    {mode === 'insp' && (
                      <div>
                        <label className="saas-label">วันจดทะเบียน</label>
                        <ThaiDateInput value={regDate} onChange={setRegDate} clearable />
                      </div>
                    )}
                    <div>
                      <label className="saas-label">เลขบัตรประชาชน</label>
                      <input
                        type="text"
                        value={idCard}
                        onChange={(e) => setIdCard(e.target.value)}
                        placeholder="13 หลัก"
                        className="saas-input"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="saas-label">ที่อยู่ลูกค้า</label>
                      <input
                        type="text"
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        placeholder="บ้านเลขที่ ตำบล อำเภอ จังหวัด"
                        className="saas-input"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Card 2: Service Calculation */}
          <section className="saas-card overflow-hidden">
            <div className="saas-section-header">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="saas-step-badge">3</span>
                <h2 className="text-sm font-semibold text-slate-900">
                  {mode === 'insp' ? 'ค่าบริการ' : 'ค่าบริการ'}
                </h2>
                {taxBreakdown.note && missingForTax.length === 0 && (
                  <span className="inline-flex items-start gap-1.5 text-xs text-slate-600">
                    <Calculator className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                    {taxBreakdown.note}
                  </span>
                )}
                {overrides.size > 0 && (
                  <span className="saas-badge saas-badge-amber">แก้ไขยอดเอง</span>
                )}
              </div>

              {overrides.size > 0 && (
                <button
                  type="button"
                  onClick={resetAutoCalc}
                  className="saas-btn-ghost min-h-[40px] text-xs font-semibold text-sky-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  คำนวณอัตโนมัติใหม่
                </button>
              )}
            </div>

            <div className="p-4 sm:p-5">

              {!jobPicked && summary.total <= 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-4 py-6 text-center text-sm text-slate-600">
                  กรุณาเลือกงานที่ลูกค้ามาทำในข้อ 1 ด้านบน เพื่อแสดงรายการค่าบริการและคำนวณยอด
                </div>
              ) : mode === 'insp' ? (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <div>
                    <label className="saas-label">ค่าตรวจสภาพ (บาท)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={inspAmt}
                      onChange={(e) => setManualField('insp', setInspAmt, e.target.value)}
                      placeholder=""
                      className="saas-input h-11 text-right text-base font-bold tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="saas-label">หมายเหตุ</label>
                    <input
                      type="text"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder=""
                      className="saas-input h-11"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* ติ๊กเองเฉพาะ "งานอื่น" งานที่เลือกจากปุ่มด้านบนกำหนดให้แล้ว */}
                  {activePreset === 'custom' && (
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-slate-300/90 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50">
                      <input
                        type="checkbox"
                        checked={wantTax}
                        onChange={(e) => {
                          setWantTax(e.target.checked);
                          setOverrides((prev) => {
                            const next = new Set(prev);
                            next.delete('tax');
                            next.delete('late');
                            next.delete('taxFee');
                            return next;
                          });
                        }}
                        className="h-5 w-5 accent-sky-600"
                      />
                      ต่อภาษีประจำปี
                    </label>
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-slate-300/90 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50">
                      <input
                        type="checkbox"
                        checked={wantInsp ?? taxBreakdown.insp > 0}
                        onChange={(e) => {
                          setWantInsp(e.target.checked);
                          setOverrides((prev) => {
                            const next = new Set(prev);
                            next.delete('insp');
                            return next;
                          });
                        }}
                        className="h-5 w-5 accent-sky-600"
                      />
                      ตรวจสภาพ ตรอ.
                    </label>
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-slate-300/90 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50">
                      <input
                        type="checkbox"
                        checked={wantPrb}
                        onChange={(e) => {
                          setWantPrb(e.target.checked);
                          setOverrides((prev) => {
                            const next = new Set(prev);
                            next.delete('prb');
                            next.delete('prbFee');
                            return next;
                          });
                        }}
                        className="h-5 w-5 accent-sky-600"
                      />
                      พ.ร.บ.
                    </label>
                  </div>
                  )}

                  {inspMissing && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
                      <span>รถคันนี้ถึงเกณฑ์อายุที่ต้องตรวจสภาพ แต่ยังไม่มีค่าตรวจในบิล</span>
                      <button
                        type="button"
                        onClick={() => applyPreset('full_all')}
                        className="saas-btn-secondary"
                      >
                        เพิ่มค่าตรวจ
                      </button>
                    </div>
                  )}

                  {missingForTax.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-sm text-sky-900">
                      <span>
                        กรอก{missingForTax.join(', ')} ในข้อ 2 แล้วระบบจะคิดยอดให้ถูกต้อง
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const targetId = missingForTax.includes(sizeLabel)
                            ? 'nb-size'
                            : missingForTax.includes('วันจดทะเบียน')
                              ? 'nb-regdate'
                              : 'nb-taxexp';
                          jumpToField(targetId);
                        }}
                        className="saas-btn-secondary min-h-[44px] shrink-0 border-sky-300 bg-white px-3 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                      >
                        ไปกรอก
                      </button>
                    </div>
                  )}

                  {/* Primary Fee Grid */}
                  <div className="grid grid-cols-2 gap-3 empty:hidden sm:grid-cols-3">
                    {showTaxFees && (
                      <>
                    <div>
                      <label className="saas-label">ค่าภาษีรถ</label>
                      <input
                        type="text"
                        id="nb-tax"
                        inputMode="decimal"
                        value={taxAmt}
                        onChange={(e) => setManualField('tax', setTaxAmt, e.target.value)}
                        placeholder="0"
                        className="saas-input text-right font-semibold tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="saas-label">ค่าปรับล่าช้า</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={lateAmt}
                        onChange={(e) => setManualField('late', setLateAmt, e.target.value)}
                        placeholder="0"
                        className="saas-input text-right font-semibold tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="saas-label">ค่าฝากต่อภาษี</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={taxFeeAmt}
                        onChange={(e) => setManualField('taxFee', setTaxFeeAmt, e.target.value)}
                        placeholder="0"
                        className="saas-input text-right font-semibold tabular-nums"
                      />
                    </div>
                      </>
                    )}
                    {showInspFee && (
                      <>
                    <div>
                      <label className="saas-label">ค่าตรวจสภาพ</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={inspAmt}
                        onChange={(e) => setManualField('insp', setInspAmt, e.target.value)}
                        placeholder="0"
                        className="saas-input text-right font-semibold tabular-nums"
                      />
                    </div>
                      </>
                    )}
                    {showPrbFees && (
                      <>
                    <div>
                      <label className="saas-label">พ.ร.บ.</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={prbAmt}
                        onChange={(e) => setManualField('prb', setPrbAmt, e.target.value)}
                        placeholder="0"
                        className="saas-input text-right font-semibold tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="saas-label">ค่าต่อ พ.ร.บ.</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={prbFeeAmt}
                        onChange={(e) => setManualField('prbFee', setPrbFeeAmt, e.target.value)}
                        placeholder="0"
                        className="saas-input text-right font-semibold tabular-nums"
                      />
                    </div>
                      </>
                    )}
                  </div>

                  {(wantPrb || prbSold) && (
                    <div className="space-y-2">
                      <div className="sm:max-w-[calc(50%-0.375rem)]">
                        <label className="saas-label" htmlFor="nb-prbco">
                          บริษัท พ.ร.บ. {prbSold && <span className="text-rose-500">*</span>}
                        </label>
                        <input
                          id="nb-prbco"
                          type="text"
                          value={prbCompany}
                          onChange={(e) => handlePrbCompanyChange(e.target.value)}
                          placeholder="เลือกด้านล่าง หรือพิมพ์ชื่อบริษัท"
                          aria-invalid={prbCoMissing && Boolean(errorMsg)}
                          className={`saas-input ${prbCoMissing && errorMsg ? 'border-rose-400 ring-2 ring-rose-100' : ''}`}
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" role="group" aria-label="เลือกบริษัท พ.ร.บ.">
                        {prbCoChoices.map((co) => {
                          const on = prbCompany.trim() === co;
                          return (
                            <button
                              key={co}
                              type="button"
                              aria-pressed={on}
                              onClick={() => handlePrbCompanyChange(co)}
                              className={`min-h-[44px] rounded-lg border px-3 py-1.5 text-left text-sm leading-snug sm:text-center ${
                                on
                                  ? 'border-sky-500 bg-sky-50 font-semibold text-sky-800'
                                  : 'border-slate-200 bg-white text-slate-700 hover:border-sky-300'
                              }`}
                            >
                              {co}
                              {co === prbCoHint && <span className="ml-1 text-xs font-normal text-slate-500">(ครั้งก่อน)</span>}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {showPickDateInline && (
                    <div className="border-t border-slate-100 pt-3">
                      <PickDateButtons
                        id="nb-pick-label"
                        value={pickDate}
                        onChange={setPickDate}
                        defaultDays={settings.pick_days || 3}
                      />
                    </div>
                  )}

                  {!moreOpen && (
                    <button
                      type="button"
                      onClick={() => setShowMore(true)}
                      className="flex min-h-[44px] w-full items-center gap-2 border-t border-slate-100 pt-3 text-left text-sm font-semibold text-sky-700 hover:text-sky-900"
                    >
                      <Plus className="h-4 w-4 shrink-0" />
                      เพิ่มงานโอน ประกัน ส่วนลด หรือวันนัดรับ
                    </button>
                  )}
                  {moreOpen && (
                  <div className="space-y-2 border-t border-slate-100 pt-3">
                    {/* Transfer / Move / Color */}
                    <div className="overflow-hidden rounded-xl border border-slate-200/80">
                      <button
                        type="button"
                        onClick={() => setShowTransferSection((s) => !s)}
                        className="flex w-full items-center justify-between min-h-[44px] gap-2 px-3.5 py-2 text-left text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                      >
                        <span className="flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 text-sky-600" />
                          งานโอน / ย้าย / เปลี่ยนสี / งานทะเบียน
                        </span>
                        {showTransferSection ? (
                          <ChevronUp className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        )}
                      </button>
                      {showTransferSection && (
                        <div className="grid grid-cols-2 gap-3 border-t border-slate-100 bg-slate-50/40 p-3.5 sm:grid-cols-4">
                          {[
                            ['ค่าโอน', transferFee, setTransferFee],
                            ['ค่าย้าย', moveFee, setMoveFee],
                            ['ค่าเปลี่ยนสี', colorChangeFee, setColorChangeFee],
                            ['ค่าตรวจสภาพโอน', transferInspFee, setTransferInspFee],
                            ['ค่าเรื่อง', paperworkFee, setPaperworkFee],
                            ['ค่าอากรแสตมป์', stampDutyFee, setStampDutyFee],
                            ['ค่าบริการ', serviceFee, setServiceFee],
                          ].map(([lbl, val, setter]) => (
                            <div key={lbl as string}>
                              <label className="saas-label">{lbl as string}</label>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={val as string}
                                onChange={(e) => (setter as (v: string) => void)(e.target.value)}
                                placeholder="0"
                                className="saas-input text-right tabular-nums"
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Voluntary Insurance */}
                    <div className="overflow-hidden rounded-xl border border-slate-200/80">
                      <button
                        type="button"
                        onClick={() => setShowInsuranceSection((s) => !s)}
                        className="flex w-full items-center justify-between min-h-[44px] gap-2 px-3.5 py-2 text-left text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                      >
                        <span className="flex items-center gap-1.5">
                          <Shield className="h-3.5 w-3.5 text-violet-600" />
                          ประกันภาคสมัครใจ (ชั้น 1 / 2+ / 3+)
                        </span>
                        {showInsuranceSection ? (
                          <ChevronUp className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        )}
                      </button>
                      {showInsuranceSection && (
                        <div className="grid grid-cols-1 gap-3 border-t border-slate-100 bg-slate-50/40 p-3.5 sm:grid-cols-3">
                          <div>
                            <label className="saas-label">บริษัทประกัน</label>
                            <input
                              type="text"
                              value={insCompany}
                              onChange={(e) => setInsCompany(e.target.value)}
                              placeholder=""
                              className="saas-input"
                            />
                          </div>
                          <div>
                            <label className="saas-label">เบี้ยประกันเต็ม</label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={insFull}
                              onChange={(e) => setInsFull(e.target.value)}
                              placeholder="0"
                              className="saas-input text-right tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="saas-label">มัดจำ/เก็บวันนี้ (ว่าง = เต็ม)</label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={insDeposit}
                              onChange={(e) => setInsDeposit(e.target.value)}
                              placeholder="เก็บเต็ม"
                              className="saas-input text-right tabular-nums"
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Extra items / Discount / Pick date / Note */}
                    <div className="overflow-hidden rounded-xl border border-slate-200/80">
                      <button
                        type="button"
                        onClick={() => setShowExtraSection((s) => !s)}
                        className="flex w-full items-center justify-between min-h-[44px] gap-2 px-3.5 py-2 text-left text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                      >
                        <span>ค่าใช้จ่ายอื่นๆ · ส่วนลด · วันนัดรับ · หมายเหตุ</span>
                        {showExtraSection ? (
                          <ChevronUp className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        )}
                      </button>
                      {showExtraSection && (
                        <div className="space-y-3 border-t border-slate-100 bg-slate-50/40 p-3.5">
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={extra1Label}
                                onChange={(e) => setExtra1Label(e.target.value)}
                                placeholder="รายการอื่นๆ 1"
                                className="saas-input flex-1"
                              />
                              <input
                                type="text"
                                inputMode="decimal"
                                value={extra1Amt}
                                onChange={(e) => setExtra1Amt(e.target.value)}
                                placeholder="0"
                                className="saas-input w-28 text-right tabular-nums"
                              />
                            </div>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={extra2Label}
                                onChange={(e) => setExtra2Label(e.target.value)}
                                placeholder="รายการอื่นๆ 2"
                                className="saas-input flex-1"
                              />
                              <input
                                type="text"
                                inputMode="decimal"
                                value={extra2Amt}
                                onChange={(e) => setExtra2Amt(e.target.value)}
                                placeholder="0"
                                className="saas-input w-28 text-right tabular-nums"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="saas-label">ส่วนลด (บาท)</label>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={discountAmt}
                                onChange={(e) => setDiscountAmt(e.target.value)}
                                placeholder="0"
                                className="saas-input text-right tabular-nums"
                              />
                            </div>
                            <div>
                              <label className="saas-label">หมายเหตุบิล</label>
                              <input
                                type="text"
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder="หมายเหตุเพิ่มเติม"
                                className="saas-input"
                              />
                            </div>
                          </div>

                          {!showPickDateInline && (
                            <PickDateButtons
                              id="nb-pick-label"
                              value={pickDate}
                              onChange={setPickDate}
                              defaultDays={settings.pick_days || 3}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Card 3: Payment Section */}
          <section className="saas-card overflow-hidden">
            <div className="saas-section-header">
              <div className="flex items-center gap-2.5">
                <span className="saas-step-badge">4</span>
                <h2 className="text-sm font-semibold text-slate-900">รับชำระเงิน</h2>
              </div>
            </div>

            <div className="p-4 sm:p-5">
              <div id="nb-pay" tabIndex={-1} className="grid grid-cols-2 gap-2.5 outline-none 2xl:grid-cols-4">
                {PAY_METHODS.map((opt) => {
                  const Icon = opt.icon;
                  const active = selectedMethods.has(opt.key);
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => togglePayMethod(opt.key)}
                      aria-pressed={active}
                      className={`flex min-h-[52px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${
                        active
                          ? 'border-sky-600 bg-sky-50 text-sky-900 ring-1 ring-sky-600'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className={`h-4 w-4 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
                      <span>{opt.display}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setPayLater(true);
                    setSelectedMethods(new Set());
                    setPayAmounts({ cash: '', transfer: '', card: '' });
                    setShowQr(false);
                  }}
                  aria-pressed={payLater}
                  className={`flex min-h-[52px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${
                    payLater
                      ? 'border-amber-600 bg-amber-50 text-amber-900 ring-1 ring-amber-600'
                      : 'border-slate-300/90 bg-white text-slate-600 hover:border-slate-400 hover:bg-slate-50'
                  }`}
                >
                  <FileText className={`h-4 w-4 ${payLater ? 'text-amber-700' : 'text-slate-400'}`} />
                  <span>ยังไม่รับเงิน</span>
                </button>
              </div>

              {selectedMethods.size > 0 && (
                <div className="mt-3.5 space-y-2.5">
                  {PAY_METHODS.filter((m) => selectedMethods.has(m.key)).map((opt) => {
                    const Icon = opt.icon;
                    return (
                      <div key={opt.key} className="saas-card-muted p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex min-w-[110px] items-center gap-1.5 text-sm font-semibold text-slate-700">
                            <Icon className="h-4 w-4 text-sky-600" />
                            {opt.display}
                          </span>
                          <div className="relative min-w-[130px] flex-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={payAmounts[opt.key]}
                              onChange={(e) =>
                                setPayAmounts((prev) => ({ ...prev, [opt.key]: e.target.value }))
                              }
                              placeholder="0.00"
                              className="saas-input pr-11 text-right font-semibold tabular-nums"
                            />
                            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">
                              บาท
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => fillFullBalance(opt.key)}
                            className="saas-btn-secondary min-h-[44px] px-3 text-xs font-semibold text-sky-700"
                          >
                            เต็มยอด
                          </button>
                          {opt.key === 'transfer' && shop.promptpay && (
                            <button
                              type="button"
                              onClick={() => setShowQr((s) => !s)}
                              className="saas-btn-secondary min-h-[44px] border-sky-200 bg-sky-50 px-3 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                            >
                              <QrCode className="h-3.5 w-3.5" />
                              แสดง QR พร้อมเพย์
                            </button>
                          )}
                        </div>
                        {opt.key === 'cash' && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => fillFullBalance('cash')}
                              className="saas-btn-secondary min-h-[44px] px-3 text-xs font-semibold text-sky-700"
                            >
                              พอดี
                            </button>
                            {[500, 1000, 2000].map((amt) => (
                              <button
                                key={amt}
                                type="button"
                                onClick={() =>
                                  setPayAmounts((prev) => ({ ...prev, cash: String(amt) }))
                                }
                                className="saas-btn-secondary min-h-[44px] px-3 text-xs font-semibold tabular-nums text-slate-700"
                              >
                                {amt.toLocaleString('en-US')}
                              </button>
                            ))}
                          </div>
                        )}
                        {opt.key === 'transfer' && (
                          <p className="mt-1.5 text-xs text-amber-700">
                            ยอดโอนจะเข้าสถานะรอตรวจสอบ สามารถยืนยันเงินเข้าบัญชีได้ในหน้ารายการบิล
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {payLater && (
                <div className="mt-3.5 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-800 ring-1 ring-amber-200 sm:text-sm">
                  ออกเป็นใบแจ้งหนี้ บันทึกค้างชำระ{' '}
                  <b className="tabular-nums">{money(summary.total)}</b> บาท
                </div>
              )}

              {showQr && qrSvg && (
                <div className="mt-3.5 flex flex-col items-center rounded-2xl border border-sky-200 bg-white p-4 text-center">
                  <div className="text-xs font-semibold text-sky-700">พร้อมเพย์ PromptPay</div>
                  <div className="my-2 h-40 w-40" dangerouslySetInnerHTML={{ __html: qrSvg }} />
                  <div className="text-base font-bold tabular-nums text-slate-900">
                    {money(qrAmount)} บาท
                  </div>
                  <div className="text-xs text-slate-500">
                    {shop.title} · {shop.promptpay}
                  </div>
                </div>
              )}

              {totalEnteredPay > 0 && (
                <div
                  className={`mt-3.5 rounded-xl px-3.5 py-2.5 text-xs font-medium sm:text-sm ${
                    remainingPay > 0.004
                      ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                      : 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                  }`}
                >
                  {remainingPay > 0.004 ? (
                    <>
                      รับเงิน <b className="tabular-nums">{money(totalEnteredPay)}</b> บาท · ค้างชำระ{' '}
                      <b className="tabular-nums">{money(remainingPay)}</b> บาท
                    </>
                  ) : (
                    <>
                      รับเงินครบ <b className="tabular-nums">{money(totalEnteredPay)}</b> บาท
                      {changeAmt > 0 && (
                        <>
                          {' '}
                          · เงินทอน <b className="tabular-nums">{money(changeAmt)}</b> บาท
                        </>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Attach Slip / Document Photos (Optional) */}
              <div
                className={`mt-3.5 rounded-xl border p-3.5 transition-colors ${
                  selectedMethods.has('transfer')
                    ? 'border-sky-300 bg-sky-50/70'
                    : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                      <Paperclip
                        className={`h-4 w-4 shrink-0 ${
                          selectedMethods.has('transfer') ? 'text-sky-600' : 'text-slate-500'
                        }`}
                      />
                      <span>แนบสลิปโอน / รูปเอกสาร (ไม่บังคับ)</span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      รองรับรูปภาพและ PDF ขนาดไม่เกิน 10 MB ต่อไฟล์
                    </p>
                  </div>
                  <label
                    className={`saas-btn-secondary inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 px-3.5 text-xs font-semibold ${
                      selectedMethods.has('transfer')
                        ? 'border-sky-300 bg-white text-sky-700 hover:bg-sky-50'
                        : 'text-slate-700'
                    } ${submitting ? 'pointer-events-none opacity-60' : ''}`}
                  >
                    <input
                      type="file"
                      accept="image/*,application/pdf"
                      multiple
                      disabled={submitting}
                      onChange={handlePickFiles}
                      className="sr-only"
                    />
                    <Upload className="h-4 w-4 shrink-0 text-sky-600" />
                    <span>แนบสลิป / รูปเอกสาร</span>
                  </label>
                </div>

                {pendingFiles.length > 0 && (
                  <ul className="mt-3 space-y-2">
                    {pendingFiles.map((file, idx) => (
                      <li
                        key={`${file.name}-${file.size}-${file.lastModified}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white py-1 pl-3 pr-1"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          {file.type === 'application/pdf' || /\.pdf$/i.test(file.name) ? (
                            <FileText className="h-4 w-4 shrink-0 text-rose-500" />
                          ) : (
                            <Paperclip className="h-4 w-4 shrink-0 text-sky-600" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-slate-800">
                              {file.name}
                            </div>
                            <div className="text-[11px] tabular-nums text-slate-500">
                              {formatFileSize(file.size)}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => handleRemovePendingFile(idx)}
                          aria-label={`ลบไฟล์ ${file.name}`}
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>
        </div>

        {/* Right: Desktop Sticky Summary Card (Formal Receipt Preview) */}
        <aside className="hidden lg:sticky lg:top-20 lg:block">
          <div className="saas-card overflow-hidden">
            <div className="saas-section-header bg-slate-50/70">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">สรุปรายการบิล</h2>
                <p className="text-[13px] text-slate-500">
                  {plate.trim() ? `${plate.trim()} ${province.trim()}` : 'ตัวอย่างใบเสร็จก่อนบันทึก'}
                </p>
              </div>
              <span className="saas-badge saas-badge-slate">{summary.items.length} รายการ</span>
            </div>

            <div className="p-4 sm:p-5">
              {summary.displayLines.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">
                  {jobPicked
                    ? 'กรอกข้อมูลรถหรือเลือกรายการบริการเพื่อคำนวณยอด'
                    : 'เลือกงานในข้อ 1 ด้านบนเพื่อเริ่มคำนวณยอด'}
                </div>
              ) : (
                <div
                  className={`mb-4 space-y-2.5 text-sm ${
                    summary.displayLines.length > 10 ? 'max-h-[420px] overflow-y-auto pr-1.5' : ''
                  }`}
                >
                  {summary.displayLines.map(([lbl, amt], i) => (
                    <div key={`${lbl}-${i}`} className="flex items-center justify-between gap-2">
                      <span className="truncate text-slate-600">{lbl}</span>
                      <span
                        className={`shrink-0 font-semibold tabular-nums ${
                          amt < 0 ? 'text-rose-600' : 'text-slate-900'
                        }`}
                      >
                        {amt < 0 ? `-${money(Math.abs(amt))}` : money(amt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="saas-divider mb-3.5" />

              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-700">ยอดรวมสุทธิ</span>
                  <span className="text-2xl font-bold tracking-tight text-sky-600 tabular-nums">
                    {money(summary.total)} ฿
                  </span>
                </div>
                {canRoundDown && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleRoundDown}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-md border border-sky-600/25 bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-600 transition-colors hover:bg-sky-100 active:scale-[0.98]"
                    >
                      ปัดเศษลง (-{satangAmt.toFixed(2)} ฿)
                    </button>
                  </div>
                )}
                {summary.collectToday !== summary.total && (
                  <div className="flex items-baseline justify-between text-xs text-slate-500">
                    <span>เก็บเงินวันนี้ (รวมมัดจำประกัน)</span>
                    <span className="font-semibold text-slate-800 tabular-nums">
                      {money(summary.collectToday)} ฿
                    </span>
                  </div>
                )}
                <div className="flex items-baseline justify-between text-xs text-slate-500">
                  <span>รับเงินครั้งนี้</span>
                  <span className="font-semibold text-emerald-700 tabular-nums">
                    {money(totalEnteredPay)} ฿
                  </span>
                </div>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-3.5 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div className="mt-4 space-y-2">
                {!submitting && nextMissing && (
                  <button
                    type="button"
                    onClick={() => jumpToField(nextMissing.fieldId)}
                    className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-left text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100/80"
                  >
                    <span className="truncate">{nextMissing.label}</span>
                    <span className="shrink-0 text-amber-700 underline">ไปกรอก</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={submitting || summary.total <= 0}
                  onClick={handleSaveBill}
                  className="saas-btn-primary min-h-[44px] w-full"
                >
                  <Check className="h-4 w-4" />
                  {submitting ? 'กำลังบันทึกบิล...' : 'บันทึกบิลและพิมพ์ใบเสร็จ'}
                </button>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={clearForm}
                    onBlur={() => setClearArmed(false)}
                    className={`saas-btn-secondary min-h-[44px] flex-1 text-xs ${clearArmed ? 'border-rose-300 text-rose-700' : ''}`}
                  >
                    {clearArmed ? 'กดอีกครั้งเพื่อล้าง' : 'ล้างฟอร์ม'}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => onNavigate('income')}
                    className="saas-btn-secondary min-h-[44px] flex-1 text-xs"
                  >
                    ดูรายการบิล
                  </button>
                </div>
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* Tablet / Mobile Collapsible Sticky Bottom Summary Bar (<lg) */}
      <div className="fixed inset-x-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-30 border-t border-slate-200 bg-white/95 shadow-2xl backdrop-blur lg:hidden">
        {mobileSummaryExpanded && (
          <div className="max-h-64 overflow-y-auto border-b border-slate-100 px-4 py-3 text-xs">
            <div className="mb-2 font-semibold text-slate-700">
              รายละเอียด ({summary.items.length} รายการ)
            </div>
            {summary.displayLines.length === 0 ? (
              <div className="text-slate-400">ยังไม่มีรายการ</div>
            ) : (
              <div className="space-y-1.5">
                {summary.displayLines.map(([lbl, amt], i) => (
                  <div key={`${lbl}-${i}`} className="flex justify-between gap-2">
                    <span className="text-slate-600">{lbl}</span>
                    <span className="font-semibold tabular-nums text-slate-900">
                      {amt < 0 ? `-${money(Math.abs(amt))}` : money(amt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-2.5">
              {canRoundDown && (
                <button
                  type="button"
                  onClick={handleRoundDown}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1 rounded-lg border border-sky-600/25 bg-sky-50 px-3 text-xs font-semibold text-sky-600 transition-colors hover:bg-sky-100 active:scale-[0.98]"
                >
                  ปัดเศษลง (-{satangAmt.toFixed(2)} ฿)
                </button>
              )}
              <button
                type="button"
                disabled={submitting}
                onClick={clearForm}
                onBlur={() => setClearArmed(false)}
                className={`saas-btn-secondary min-h-[44px] flex-1 text-xs ${clearArmed ? 'border-rose-300 text-rose-700' : ''}`}
              >
                {clearArmed ? 'กดอีกครั้งเพื่อล้าง' : 'ล้างฟอร์ม'}
              </button>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
            {errorMsg}
          </div>
        )}

        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <button
            type="button"
            onClick={() => setMobileSummaryExpanded((s) => !s)}
            className="flex min-w-0 flex-col text-left"
          >
            <span className="inline-flex items-center gap-1 text-[13px] font-medium text-slate-500">
              ยอดรวม ({summary.items.length} รายการ)
              {mobileSummaryExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xl font-bold tracking-tight text-sky-700 tabular-nums">
                {money(summary.total)} ฿
              </span>
              {mobilePayStatus && (
                <span
                  className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${mobilePayStatus.tone}`}
                >
                  {mobilePayStatus.text}
                </span>
              )}
            </div>
          </button>

          <button
            type="button"
            disabled={submitting || summary.total <= 0}
            onClick={handleSaveBill}
            className="saas-btn-primary min-h-[44px] px-5"
          >
            <Check className="h-4 w-4" />
            {submitting ? 'กำลังบันทึก...' : 'บันทึกบิล'}
          </button>
        </div>
      </div>

      {/* Receipt Print Modal immediately after saving */}
      <ReceiptPrintModal
        open={Boolean(createdBill)}
        onClose={handleCloseReceipt}
        bill={createdBill}
        branch={branch}
        options={settings.rc}
        lineOaId={settings.line_oa}
        afterSave={afterSaveInfo}
      />
    </div>
  );
}
