import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Calculator,
  Car,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  CreditCard,
  FileText,
  QrCode,
  RotateCcw,
  Search,
  Shield,
  Smartphone,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  AuthUser,
  Bill,
  Branch,
  CarTypeCode,
  Customer,
  NavPage,
  PaymentInput,
  PaymentMethodKey,
  PaymentMethodLabel,
  Vehicle,
} from '../lib/types.ts';
import { api, createIdempotencyKey, friendlyErr } from '../lib/api.ts';
import {
  CAR_TYPES,
  buildPromptPayPayload,
  carTypeLabel,
  formatShopInfo,
  money,
  round2,
  toIsoDate,
} from '../lib/format.ts';
import { calculateTaxBreakdown, recalcBillSummary } from '../lib/tax.ts';
import { ReceiptPrintModal, makeQrSvg } from '../components/ReceiptPrint.tsx';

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

const COMMON_PROVINCES = [
  'นราธิวาส',
  'ปัตตานี',
  'ยะลา',
  'สงขลา',
  'กรุงเทพมหานคร',
  'นครศรีธรรมราช',
  'สุราษฎร์ธานี',
  'ภูเก็ต',
  'เชียงใหม่',
];

function numVal(v: string): number {
  const n = parseFloat((v || '').replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function fmtInput(n: number): string {
  if (!n || n <= 0) return '';
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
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
  onBillCreated,
  onNavigate,
}: NewBillPageProps) {
  const [mode, setMode] = useState<BillMode>('full');

  // Smart autocomplete search
  const [searchText, setSearchText] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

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
  const [prbCompany, setPrbCompany] = useState('');
  const [insCompany, setInsCompany] = useState('');

  // Customer fields
  const [prefix, setPrefix] = useState('คุณ');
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
  const [mobileSummaryExpanded, setMobileSummaryExpanded] = useState(false);

  // Service toggles
  const [wantTax, setWantTax] = useState(true);
  const [wantInsp, setWantInsp] = useState<boolean | null>(null);
  const [wantPrb, setWantPrb] = useState(true);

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
    () => new Set(['cash']),
  );
  const [payAmounts, setPayAmounts] = useState<Record<PaymentMethodKey, string>>({
    cash: '',
    transfer: '',
    card: '',
  });
  const [showQr, setShowQr] = useState(false);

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

  // Sync non-overridden calculated values into form inputs
  useEffect(() => {
    if (!overrides.has('tax')) setTaxAmt(fmtInput(taxBreakdown.taxRounded));
    if (!overrides.has('insp')) setInspAmt(fmtInput(taxBreakdown.inspRounded));
    if (!overrides.has('late')) setLateAmt(fmtInput(taxBreakdown.latePenaltyRounded));
    if (!overrides.has('taxFee')) setTaxFeeAmt(fmtInput(taxBreakdown.taxServiceFee));
    if (!overrides.has('prb')) setPrbAmt(fmtInput(taxBreakdown.prbRounded));
    if (!overrides.has('prbFee')) setPrbFeeAmt(fmtInput(taxBreakdown.prbFee));
  }, [taxBreakdown, overrides]);

  // Apply prefill when provided
  useEffect(() => {
    if (!prefill) return;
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
      if (v.prb_company) setPrbCompany(v.prb_company);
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
      setPrbCompany(v.prb_company || '');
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
    setPrbCompany('');
    setInsCompany('');
    setPrefix('คุณ');
    setFirstName('');
    setLastName('');
    setTel('');
    setIdCard('');
    setAddress('');
    setWantTax(true);
    setWantInsp(null);
    setWantPrb(true);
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
    setSelectedMethods(new Set(['cash']));
    setPayAmounts({ cash: '', transfer: '', card: '' });
    setShowQr(false);
    setErrorMsg(null);
    idempotencyKeyRef.current = createIdempotencyKey();
  }, [settings.pick_days]);

  const handleSaveBill = async () => {
    setErrorMsg(null);

    if (!branch?.id) {
      setErrorMsg('กรุณาเลือกสาขาก่อนเปิดบิล');
      return;
    }
    if (!plate.trim()) {
      setErrorMsg('กรุณาระบุเลขทะเบียนรถ');
      return;
    }
    if (!firstName.trim()) {
      setErrorMsg('กรุณาระบุชื่อลูกค้า');
      return;
    }
    if (summary.total <= 0) {
      setErrorMsg('ยอดรวมบิลต้องมากกว่า 0 บาท กรุณาตรวจสอบรายการค่าบริการ');
      return;
    }

    const nonCash = round2(parsePay('transfer') + parsePay('card'));
    if (nonCash - summary.total > 0.004) {
      setErrorMsg(
        `ยอดโอนและบัตรรวมกัน ${money(nonCash)} บาท เกินยอดรวมบิล ${money(summary.total)} บาท`,
      );
      return;
    }

    const pays: PaymentInput[] = [];
    const trAmt = parsePay('transfer');
    const cardAmt = parsePay('card');
    const cashAmt = round2(Math.min(parsePay('cash'), Math.max(0, summary.total - nonCash)));

    if (trAmt > 0) pays.push({ amount: trAmt, method: 'โอน', by_name: user.name, wait: true });
    if (cardAmt > 0) pays.push({ amount: cardAmt, method: 'บัตรเครดิต', by_name: user.name });
    if (cashAmt > 0) pays.push({ amount: cashAmt, method: 'เงินสด', by_name: user.name });

    const fullName = `${firstName.trim()}${lastName.trim() ? ` ${lastName.trim()}` : ''}`;
    const payload: Record<string, unknown> = {
      client_key: idempotencyKeyRef.current,
      branch_id: branch.id,
      cust_id: customerId,
      queue_id: queueId,
      cust: {
        prefix: prefix.trim() || 'คุณ',
        first_name: firstName.trim(),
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
          prefix: prefix.trim() || 'คุณ',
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

      setCreatedBill(fetched.data ?? fallbackBill);
      setAfterSaveInfo({ paid: totalEnteredPay, change: changeAmt });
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

  return (
    <div className="pb-28 lg:pb-8">
      {/* Top Mode Toggle & Page Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">เปิดบิลใหม่</h1>
          <p className="text-xs text-slate-500">
            สาขา {branch?.name || 'ยังไม่เลือกสาขา'} · พนักงาน {user.name}
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-1">
          <button
            type="button"
            onClick={() => {
              setMode('full');
              setOverrides(new Set());
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-all sm:text-sm ${
              mode === 'full'
                ? 'bg-white text-sky-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="h-4 w-4" />
            บริการครบวงจร (ภาษี / พ.ร.บ. / ตรอ. / ประกัน)
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('insp');
              setOverrides(new Set());
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-all sm:text-sm ${
              mode === 'insp'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ClipboardCheck className="h-4 w-4" />
            ตรวจสภาพอย่างเดียว (ด่วน)
          </button>
        </div>
      </div>

      {/* Prefill Notice */}
      {prefill && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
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
            className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-sky-700 ring-1 ring-sky-200 hover:bg-sky-100"
          >
            <X className="h-3.5 w-3.5" />
            ล้างข้อมูล
          </button>
        </div>
      )}

      {/* Smart Autocomplete Search Box */}
      <div className="relative mb-5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchText}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => window.setTimeout(() => setSearchOpen(false), 180)}
            onChange={(e) => {
              setSearchText(e.target.value);
              setSearchOpen(true);
            }}
            placeholder="ค้นหารถหรือลูกค้าเดิม (พิมพ์ทะเบียน, ชื่อ, หรือเบอร์โทร) เพื่อเติมข้อมูลอัตโนมัติ..."
            className="h-11 w-full rounded-2xl border border-slate-200 bg-white pl-10 pr-10 text-sm text-slate-900 shadow-xs placeholder:text-slate-400 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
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
        </div>

        {searchOpen && searchText.trim().length >= 2 && (
          <div className="absolute z-30 mt-1.5 w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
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
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-sky-50"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-slate-900">
                        {item.label}
                      </div>
                      <div className="truncate text-xs text-slate-500">{item.sublabel}</div>
                    </div>
                    <span className="shrink-0 rounded-lg bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-700">
                      เลือกใช้
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main 2-Column POS Layout */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
        {/* Left: Form Inputs */}
        <div className="space-y-5 lg:col-span-8">
          {/* Card 1: Vehicle & Customer */}
          <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Car className="h-4 w-4 text-sky-600" />
                <h2 className="text-sm font-semibold text-slate-900">
                  ข้อมูลรถและลูกค้า
                </h2>
              </div>
              {customerId && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                  <User className="h-3 w-3" />
                  ลูกค้าเดิม #{customerId}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  ทะเบียนรถ <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={plate}
                  onChange={(e) => setPlate(e.target.value)}
                  placeholder="เช่น กข 1234"
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  จังหวัด <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  list="siam-province-list"
                  value={province}
                  onChange={(e) => setProvince(e.target.value)}
                  placeholder="นราธิวาส"
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                />
                <datalist id="siam-province-list">
                  {COMMON_PROVINCES.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </div>

              <div className="sm:col-span-2 lg:col-span-1">
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  ประเภทรถ <span className="text-rose-500">*</span>
                </label>
                <select
                  value={carType}
                  onChange={(e) => {
                    setCarType(e.target.value as CarTypeCode);
                    setOverrides(new Set());
                  }}
                  className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                >
                  {CAR_TYPES.map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Customer Name + Phone */}
              <div className="sm:col-span-2 lg:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  ชื่อลูกค้า <span className="text-rose-500">*</span>
                </label>
                <div className="flex gap-2">
                  <select
                    value={prefix}
                    onChange={(e) => setPrefix(e.target.value)}
                    className="h-10 w-24 shrink-0 rounded-xl border border-slate-200 bg-white px-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  >
                    <option value="คุณ">คุณ</option>
                    <option value="นาย">นาย</option>
                    <option value="นาง">นาง</option>
                    <option value="น.ส.">น.ส.</option>
                    <option value="หจก.">หจก.</option>
                    <option value="บจก.">บจก.</option>
                  </select>
                  <input
                    type="text"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="ชื่อ"
                    className="h-10 flex-1 rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                  <input
                    type="text"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="นามสกุล (ไม่บังคับ)"
                    className="hidden h-10 flex-1 rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 sm:block"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">เบอร์โทร</label>
                <input
                  type="tel"
                  value={tel}
                  onChange={(e) => setTel(e.target.value)}
                  placeholder="08x-xxx-xxxx"
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                />
              </div>
            </div>

            {/* Full mode: CC/Weight + Reg Date + Tax Exp inline */}
            {mode === 'full' && (
              <div className="mt-3.5 grid grid-cols-1 gap-3.5 border-t border-slate-100 pt-3.5 sm:grid-cols-3">
                {(sizeKind === 'cc' || sizeKind === 'moto' || sizeKind === 'evmoto') && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      ขนาดเครื่องยนต์ (CC)
                    </label>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={cc}
                      onChange={(e) => setCc(e.target.value)}
                      placeholder={sizeKind === 'moto' ? 'เช่น 125' : 'เช่น 1500'}
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                    />
                  </div>
                )}

                {(sizeKind === 'kg' || sizeKind === 'ev') && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      น้ำหนักรถ (กก.)
                    </label>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={weightKg}
                      onChange={(e) => setWeightKg(e.target.value)}
                      placeholder="เช่น 1650"
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm tabular-nums text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    วันจดทะเบียน
                  </label>
                  <input
                    type="date"
                    value={regDate}
                    onChange={(e) => setRegDate(e.target.value)}
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    วันสิ้นอายุภาษีเดิม
                  </label>
                  <input
                    type="date"
                    value={taxExp}
                    onChange={(e) => setTaxExp(e.target.value)}
                    className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {/* Collapsible Optional Details Drawer */}
            <div className="mt-3.5 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setShowOptionalDetails((s) => !s)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-sky-700"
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
                    <label className="mb-1 block text-xs text-slate-600">ยี่ห้อรถ</label>
                    <input
                      type="text"
                      value={brand}
                      onChange={(e) => setBrand(e.target.value)}
                      placeholder="เช่น Toyota, Honda"
                      className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-600">รุ่นรถ</label>
                    <input
                      type="text"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      placeholder="เช่น Revo, Click"
                      className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-600">สีรถ</label>
                    <input
                      type="text"
                      value={color}
                      onChange={(e) => setColor(e.target.value)}
                      placeholder="เช่น ขาว, เทา"
                      className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                    />
                  </div>
                  {mode === 'insp' && (
                    <div>
                      <label className="mb-1 block text-xs text-slate-600">วันจดทะเบียน</label>
                      <input
                        type="date"
                        value={regDate}
                        onChange={(e) => setRegDate(e.target.value)}
                        className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                      />
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-xs text-slate-600">เลขบัตรประชาชน</label>
                    <input
                      type="text"
                      value={idCard}
                      onChange={(e) => setIdCard(e.target.value)}
                      placeholder="13 หลัก"
                      className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs text-slate-600">ที่อยู่ลูกค้า</label>
                    <input
                      type="text"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="บ้านเลขที่ ตำบล อำเภอ จังหวัด"
                      className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm"
                    />
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Card 2: Service Calculation */}
          <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calculator className="h-4 w-4 text-sky-600" />
                <h2 className="text-sm font-semibold text-slate-900">
                  {mode === 'insp' ? 'ค่าตรวจสภาพรถ (ตรอ.)' : 'คำนวณภาษี · พ.ร.บ. · ตรวจสภาพ'}
                </h2>
              </div>

              {overrides.size > 0 && (
                <button
                  type="button"
                  onClick={resetAutoCalc}
                  className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-700 hover:bg-sky-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  คำนวณอัตโนมัติใหม่
                </button>
              )}
            </div>

            {taxBreakdown.note && (
              <div className="mb-4 rounded-xl bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
                {taxBreakdown.note}
                {overrides.size > 0 && (
                  <span className="ml-2 font-medium text-amber-700">(มีการแก้ไขยอดเอง)</span>
                )}
              </div>
            )}

            {mode === 'insp' ? (
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    ค่าตรวจสภาพ (บาท)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={inspAmt}
                    onChange={(e) => setManualField('insp', setInspAmt, e.target.value)}
                    placeholder="200"
                    className="h-11 w-full rounded-xl border border-slate-200 px-3 text-right text-base font-bold tabular-nums text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">หมายเหตุ</label>
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="เช่น ตรวจสภาพอย่างเดียว"
                    className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Service Checkboxes */}
                <div className="flex flex-wrap gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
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
                      className="h-4 w-4 rounded border-slate-300 text-sky-600"
                    />
                    ต่อภาษีประจำปี
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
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
                      className="h-4 w-4 rounded border-slate-300 text-sky-600"
                    />
                    ตรวจสภาพ ตรอ.
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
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
                      className="h-4 w-4 rounded border-slate-300 text-sky-600"
                    />
                    พ.ร.บ.
                  </label>
                </div>

                {/* Primary Fee Grid */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      ค่าภาษีรถ
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={taxAmt}
                      onChange={(e) => setManualField('tax', setTaxAmt, e.target.value)}
                      placeholder="0"
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-right text-sm font-semibold tabular-nums focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      ค่าปรับล่าช้า
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={lateAmt}
                      onChange={(e) => setManualField('late', setLateAmt, e.target.value)}
                      placeholder="0"
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-right text-sm font-semibold tabular-nums focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      ค่าฝากต่อภาษี
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={taxFeeAmt}
                      onChange={(e) => setManualField('taxFee', setTaxFeeAmt, e.target.value)}
                      placeholder="0"
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-right text-sm font-semibold tabular-nums focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      ค่าตรวจสภาพ
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={inspAmt}
                      onChange={(e) => setManualField('insp', setInspAmt, e.target.value)}
                      placeholder="0"
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-right text-sm font-semibold tabular-nums focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      พ.ร.บ.
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={prbAmt}
                      onChange={(e) => setManualField('prb', setPrbAmt, e.target.value)}
                      placeholder="0"
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-right text-sm font-semibold tabular-nums focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      ค่าต่อ พ.ร.บ.
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={prbFeeAmt}
                      onChange={(e) => setManualField('prbFee', setPrbFeeAmt, e.target.value)}
                      placeholder="0"
                      className="h-10 w-full rounded-xl border border-slate-200 px-3 text-right text-sm font-semibold tabular-nums focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Expandable Sub-sections: Transfer/DLT, Voluntary Insurance, Extra/Discount */}
                <div className="space-y-2 border-t border-slate-100 pt-3">
                  {/* Transfer / Move / Color */}
                  <div className="rounded-xl border border-slate-200/80">
                    <button
                      type="button"
                      onClick={() => setShowTransferSection((s) => !s)}
                      className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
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
                      <div className="grid grid-cols-2 gap-3 border-t border-slate-100 p-3.5 sm:grid-cols-4">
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
                            <label className="mb-1 block text-xs text-slate-600">
                              {lbl as string}
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={val as string}
                              onChange={(e) => (setter as (v: string) => void)(e.target.value)}
                              placeholder="0"
                              className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-right text-sm tabular-nums"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Voluntary Insurance */}
                  <div className="rounded-xl border border-slate-200/80">
                    <button
                      type="button"
                      onClick={() => setShowInsuranceSection((s) => !s)}
                      className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <span className="flex items-center gap-1.5">
                        <Shield className="h-3.5 w-3.5 text-indigo-600" />
                        ประกันภาคสมัครใจ (ชั้น 1 / 2+ / 3+)
                      </span>
                      {showInsuranceSection ? (
                        <ChevronUp className="h-4 w-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-slate-400" />
                      )}
                    </button>
                    {showInsuranceSection && (
                      <div className="grid grid-cols-1 gap-3 border-t border-slate-100 p-3.5 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-xs text-slate-600">บริษัทประกัน</label>
                          <input
                            type="text"
                            value={insCompany}
                            onChange={(e) => setInsCompany(e.target.value)}
                            placeholder="เช่น วิริยะ, เมืองไทย"
                            className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-sm"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs text-slate-600">เบี้ยประกันเต็ม</label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={insFull}
                            onChange={(e) => setInsFull(e.target.value)}
                            placeholder="0"
                            className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-right text-sm tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs text-slate-600">
                            มัดจำ/เก็บวันนี้ (ว่าง = เต็ม)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={insDeposit}
                            onChange={(e) => setInsDeposit(e.target.value)}
                            placeholder="เก็บเต็ม"
                            className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-right text-sm tabular-nums"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Extra items / Discount / Pick date / Note */}
                  <div className="rounded-xl border border-slate-200/80">
                    <button
                      type="button"
                      onClick={() => setShowExtraSection((s) => !s)}
                      className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <span>ค่าใช้จ่ายอื่นๆ · ส่วนลด · วันนัดรับ · หมายเหตุ</span>
                      {showExtraSection ? (
                        <ChevronUp className="h-4 w-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-slate-400" />
                      )}
                    </button>
                    {showExtraSection && (
                      <div className="space-y-3 border-t border-slate-100 p-3.5">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={extra1Label}
                              onChange={(e) => setExtra1Label(e.target.value)}
                              placeholder="รายการอื่นๆ 1"
                              className="h-9 flex-1 rounded-lg border border-slate-200 px-2.5 text-sm"
                            />
                            <input
                              type="text"
                              inputMode="decimal"
                              value={extra1Amt}
                              onChange={(e) => setExtra1Amt(e.target.value)}
                              placeholder="0"
                              className="h-9 w-28 rounded-lg border border-slate-200 px-2.5 text-right text-sm tabular-nums"
                            />
                          </div>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={extra2Label}
                              onChange={(e) => setExtra2Label(e.target.value)}
                              placeholder="รายการอื่นๆ 2"
                              className="h-9 flex-1 rounded-lg border border-slate-200 px-2.5 text-sm"
                            />
                            <input
                              type="text"
                              inputMode="decimal"
                              value={extra2Amt}
                              onChange={(e) => setExtra2Amt(e.target.value)}
                              placeholder="0"
                              className="h-9 w-28 rounded-lg border border-slate-200 px-2.5 text-right text-sm tabular-nums"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <label className="mb-1 block text-xs text-slate-600">ส่วนลด (บาท)</label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={discountAmt}
                              onChange={(e) => setDiscountAmt(e.target.value)}
                              placeholder="0"
                              className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-right text-sm tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-xs text-slate-600">วันนัดรับเอกสาร</label>
                            <input
                              type="date"
                              value={pickDate}
                              onChange={(e) => setPickDate(e.target.value)}
                              className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-sm"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-xs text-slate-600">หมายเหตุบิล</label>
                            <input
                              type="text"
                              value={note}
                              onChange={(e) => setNote(e.target.value)}
                              placeholder="หมายเหตุเพิ่มเติม"
                              className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-sm"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Card 3: Payment Section */}
          <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Banknote className="h-4 w-4 text-emerald-600" />
                <h2 className="text-sm font-semibold text-slate-900">รับชำระเงิน</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedMethods(new Set());
                  setPayAmounts({ cash: '', transfer: '', card: '' });
                  setShowQr(false);
                }}
                className="text-xs font-medium text-slate-500 hover:text-slate-800"
              >
                ยังไม่รับเงิน (ออกใบแจ้งหนี้)
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {PAY_METHODS.map((opt) => {
                const Icon = opt.icon;
                const active = selectedMethods.has(opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => togglePayMethod(opt.key)}
                    aria-pressed={active}
                    className={`flex min-h-[50px] items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-all sm:text-sm ${
                      active
                        ? 'border-sky-600 bg-sky-50 text-sky-700 ring-2 ring-sky-500/20'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className={`h-4 w-4 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
                    <span>{opt.display}</span>
                  </button>
                );
              })}
            </div>

            {selectedMethods.size > 0 && (
              <div className="mt-3 space-y-2.5">
                {PAY_METHODS.filter((m) => selectedMethods.has(m.key)).map((opt) => {
                  const Icon = opt.icon;
                  return (
                    <div
                      key={opt.key}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex min-w-[110px] items-center gap-1.5 text-sm font-medium text-slate-700">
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
                            className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-3 pr-10 text-right text-sm font-semibold tabular-nums text-slate-900 focus:border-sky-500 focus:outline-none"
                          />
                          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">
                            บาท
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => fillFullBalance(opt.key)}
                          className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-sky-700 hover:bg-sky-50"
                        >
                          เต็มยอด
                        </button>
                        {opt.key === 'transfer' && shop.promptpay && (
                          <button
                            type="button"
                            onClick={() => setShowQr((s) => !s)}
                            className="inline-flex h-10 items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-3 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                          >
                            <QrCode className="h-3.5 w-3.5" />
                            QR
                          </button>
                        )}
                      </div>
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

            {showQr && qrSvg && (
              <div className="mt-3 flex flex-col items-center rounded-2xl border border-sky-200 bg-white p-4 text-center">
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
                className={`mt-3 rounded-xl px-3.5 py-2.5 text-xs font-medium sm:text-sm ${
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
          </section>
        </div>

        {/* Right: Desktop Sticky Summary Panel */}
        <aside className="hidden lg:col-span-4 lg:sticky lg:top-20 lg:block">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-sm font-semibold text-slate-900">สรุปรายการบิล</h2>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                {summary.items.length} รายการ
              </span>
            </div>

            {summary.displayLines.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                กรอกข้อมูลรถหรือเลือกรายการบริการเพื่อคำนวณยอด
              </div>
            ) : (
              <div className="my-3 max-h-64 space-y-2 overflow-y-auto pr-1 text-sm">
                {summary.displayLines.map(([lbl, amt], i) => (
                  <div key={`${lbl}-${i}`} className="flex items-center justify-between gap-2">
                    <span className="truncate text-slate-600">{lbl}</span>
                    <span
                      className={`shrink-0 font-medium tabular-nums ${
                        amt < 0 ? 'text-rose-600' : 'text-slate-900'
                      }`}
                    >
                      {amt < 0 ? `-${money(Math.abs(amt))}` : money(amt)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5 border-t border-slate-100 pt-3">
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-semibold text-slate-700">ยอดรวมสุทธิ</span>
                <span className="text-2xl font-bold tracking-tight text-sky-700 tabular-nums">
                  {money(summary.total)} ฿
                </span>
              </div>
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
                className="mt-3 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="mt-4 space-y-2">
              <button
                type="button"
                disabled={submitting || summary.total <= 0}
                onClick={handleSaveBill}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm shadow-sky-600/20 transition-all hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {submitting ? 'กำลังบันทึกบิล...' : 'บันทึกบิลและพิมพ์ใบเสร็จ'}
              </button>

              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={resetForm}
                  className="flex-1 rounded-xl border border-slate-200 bg-white py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  ล้างฟอร์ม
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => onNavigate('track')}
                  className="flex-1 rounded-xl border border-slate-200 bg-white py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  ดูรายการบิล
                </button>
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* Tablet / Mobile Collapsible Sticky Bottom Summary Bar (<lg) */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 shadow-2xl backdrop-blur lg:hidden">
        {mobileSummaryExpanded && (
          <div className="max-h-56 overflow-y-auto border-b border-slate-100 px-4 py-3 text-xs">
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
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
              ยอดรวม ({summary.items.length} รายการ)
              {mobileSummaryExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
            </span>
            <span className="text-xl font-bold tracking-tight text-sky-700 tabular-nums">
              {money(summary.total)} ฿
            </span>
          </button>

          <button
            type="button"
            disabled={submitting || summary.total <= 0}
            onClick={handleSaveBill}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-sky-700 disabled:opacity-50"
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
