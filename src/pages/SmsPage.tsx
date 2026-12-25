import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, RefreshCw, Search, Send, Settings } from 'lucide-react';
import { Modal } from '../components/Modal.tsx';
import { api, clearQueryCache, friendlyErr } from '../lib/api.ts';
import { daysUntil, formatDateThai, formatShopInfo, toIsoDate } from '../lib/format.ts';
import {
  creditOf,
  customerName,
  fillTemplate,
  pendingVehicles,
  sentKeys,
  SMS_BATCH,
  SMS_KINDS,
  smsMobile,
  smsParts,
  smsTemplate,
  type SmsCreditResult,
  type SmsKind,
  type SmsSendResult,
} from '../lib/sms.ts';
import type { AppSettings, AuthUser, Branch, Vehicle } from '../lib/types.ts';

interface SmsPageProps {
  user: AuthUser;
  branch: Branch | null;
  settings: AppSettings;
  refreshKey: number;
  onOpenSettings: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

interface Failure {
  vehicle: Vehicle;
  error: string;
}

const plus = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return toIsoDate(d);
};

const squash = (s: string): string => s.replace(/[\s-]/g, '').toLowerCase();

async function fetchSent(): Promise<Set<string>> {
  const res = await api.rpc<{ vehicle_id: number; kind: string }[]>('sms_recent');
  if (res.error) throw res.error;
  return sentKeys(res.data || []);
}

export function SmsPage({ user, branch, settings, refreshKey, onOpenSettings, onNotify }: SmsPageProps) {
  const isOwner = user.role === 'owner';
  const days = Number(settings.sms_days) || 30;
  const ready = Boolean(settings.sms_sender?.trim());

  const [kind, setKind] = useState<SmsKind>('reg');
  const [vehicles, setVehicles] = useState<Record<SmsKind, Vehicle[]>>({ reg: [], ins: [] });
  const [sent, setSent] = useState<Set<string>>(new Set());
  const [unselected, setUnselected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [credit, setCredit] = useState<number | null>(null);
  const [creditError, setCreditError] = useState('');
  const [query, setQuery] = useState('');
  const [toSend, setToSend] = useState<Vehicle[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  // กันกดยืนยันซ้ำก่อนหน้าจอเปลี่ยน ไม่ให้ลูกค้าได้ข้อความซ้ำ
  const sending = useRef(false);
  const [failures, setFailures] = useState<Failure[]>([]);

  const loadList = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const byKind = (k: SmsKind) =>
        api
          .from<Vehicle>('vehicles')
          .select('*,customers(*)')
          .gte(SMS_KINDS[k].field, plus(1))
          .lte(SMS_KINDS[k].field, plus(days))
          .order(SMS_KINDS[k].field);
      const [reg, ins, keys] = await Promise.all([byKind('reg'), byKind('ins'), fetchSent()]);
      if (reg.error) throw reg.error;
      if (ins.error) throw ins.error;
      setVehicles({ reg: reg.data || [], ins: ins.data || [] });
      setSent(keys);
    } catch (err) {
      setLoadError(friendlyErr(err, 'โหลดรายการไม่สำเร็จ'));
    } finally {
      setLoading(false);
    }
  }, [days]);

  const loadCredit = useCallback(async () => {
    const res = await api.rpc<SmsCreditResult>('sms_credit');
    if (res.data?.ok) {
      setCredit(creditOf(res.data.credit, settings.sms_force));
      setCreditError('');
    } else {
      setCredit(null);
      setCreditError(
        res.error ? friendlyErr(res.error) : (res.data && !res.data.ok && res.data.error) || 'ตรวจสอบเครดิตไม่สำเร็จ',
      );
    }
  }, [settings.sms_force]);

  useEffect(() => {
    void loadList();
  }, [loadList, refreshKey]);

  useEffect(() => {
    void loadCredit();
  }, [loadCredit]);

  const pending = useMemo(
    () => ({
      reg: pendingVehicles(vehicles.reg, 'reg', days, sent),
      ins: pendingVehicles(vehicles.ins, 'ins', days, sent),
    }),
    [vehicles, days, sent],
  );
  const list = pending[kind];
  const shop = formatShopInfo(branch);
  const template = smsTemplate(settings, kind);
  const messageFor = (v: Vehicle): string => fillTemplate(template, v, kind, shop);
  const costOf = (vs: Vehicle[]): number => vs.reduce((sum, v) => sum + smsParts(messageFor(v)), 0);

  const keyOf = (v: Vehicle): string => `${kind}:${v.id}`;
  const isSelected = (v: Vehicle): boolean => !unselected.has(keyOf(v));
  const selected = list.filter(isSelected);
  const q = squash(query);
  const rows = q
    ? list.filter((v) => squash(`${v.plate}${v.province}${v.customers?.tel ?? ''}${customerName(v)}`).includes(q))
    : list;
  const allRowsSelected = rows.length > 0 && rows.every(isSelected);
  const busy = progress !== null;

  const toggle = (vs: Vehicle[], on: boolean) =>
    setUnselected((cur) => {
      const next = new Set(cur);
      for (const v of vs) {
        if (on) next.delete(keyOf(v));
        else next.add(keyOf(v));
      }
      return next;
    });

  const send = async (chosen: Vehicle[]) => {
    if (sending.current) return;
    sending.current = true;
    setToSend(null);
    setFailures([]);
    setProgress({ done: 0, total: chosen.length });
    const failed: Failure[] = [];
    let ok = 0;
    let skipped = 0;
    try {
      // เครื่องหรือสาขาอื่นอาจเพิ่งส่งไป เช็คอีกครั้งก่อนเสียเครดิต
      const already = await fetchSent();
      const items = chosen.filter((v) => !already.has(keyOf(v)));
      skipped = chosen.length - items.length;

      for (let i = 0; i < items.length; i += SMS_BATCH) {
        const part = items.slice(i, i + SMS_BATCH);
        const res = await api.rpc<SmsSendResult>('sms_send', {
          p_items: part.map((v) => ({
            to: smsMobile(v.customers?.tel),
            message: messageFor(v),
            kind,
            vehicle_id: v.id,
            branch_id: branch?.id ?? null,
          })),
        });
        if (res.error) {
          // ไม่รู้แน่ว่าชุดนี้ส่งถึงไหน หยุดไว้ก่อน รายการที่ส่งแล้วจะหายไปเองตอนโหลดใหม่
          const msg = friendlyErr(res.error, 'ส่งไม่สำเร็จ');
          part.forEach((vehicle) => failed.push({ vehicle, error: `${msg} (ตรวจรายการอีกครั้งก่อนส่งใหม่)` }));
          items.slice(i + part.length).forEach((vehicle) => failed.push({ vehicle, error: 'ยังไม่ได้ส่ง' }));
          break;
        }
        const results = res.data?.results || [];
        part.forEach((vehicle, n) => {
          const r = results[n];
          if (r?.ok) ok++;
          else failed.push({ vehicle, error: r?.error || 'ยังไม่ได้ส่ง' });
        });
        const left = creditOf(res.data?.remaining, settings.sms_force);
        if (left != null) setCredit(left);
        setProgress({ done: Math.min(i + SMS_BATCH, items.length), total: items.length });
        if (results.length < part.length) {
          items.slice(i + part.length).forEach((vehicle) => failed.push({ vehicle, error: 'ยังไม่ได้ส่ง' }));
          break;
        }
      }
      const parts = [
        `ส่ง SMS สำเร็จ ${ok} รายการ`,
        failed.length ? `ไม่สำเร็จ ${failed.length}` : '',
        skipped ? `ข้าม ${skipped} รายการที่เครื่องอื่นส่งแล้ว` : '',
      ];
      onNotify(parts.filter(Boolean).join(' · '), failed.length ? 'error' : ok ? 'success' : 'info');
    } catch (err) {
      onNotify(friendlyErr(err, 'ส่ง SMS ไม่สำเร็จ'), 'error');
    } finally {
      sending.current = false;
      setFailures(failed);
      setProgress(null);
      void loadList();
      void loadCredit();
    }
  };

  const need = toSend ? costOf(toSend) : 0;
  const notEnough = credit != null && need > credit;
  const sample = list[0];

  return (
    <div className="space-y-5">
      <div className="saas-page-header">
        <div>
          <h1 className="saas-page-title">ส่ง SMS แจ้งเตือน</h1>
          <p className="saas-page-subtitle">รถที่จะหมดอายุภายใน {days} วัน และมีเบอร์มือถือ</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              clearQueryCache();
              void loadList();
              void loadCredit();
            }}
            disabled={loading || busy}
            className="saas-btn-secondary"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            รีเฟรช
          </button>
          {isOwner && (
            <button type="button" onClick={onOpenSettings} className="saas-btn-secondary">
              <Settings className="h-4 w-4" />
              ตั้งค่า SMS
            </button>
          )}
        </div>
      </div>

      {(!ready || creditError) && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {[!ready && 'ยังไม่ได้ตั้งชื่อผู้ส่ง', creditError].filter(Boolean).join(' · ')}
            {!isOwner && ' กรุณาแจ้งเจ้าของร้าน'}
          </span>
        </div>
      )}
      {loadError && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {loadError}
        </div>
      )}
      {failures.length > 0 && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <b>ส่งไม่สำเร็จ {failures.length} รายการ</b>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {failures.slice(0, 30).map((f) => (
              <li key={f.vehicle.id}>
                {f.vehicle.plate} {f.vehicle.customers?.tel} · {f.error}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="saas-card space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="saas-tabs flex-wrap">
            {(['reg', 'ins'] as const).map((k) => (
              <button
                key={k}
                type="button"
                disabled={busy}
                onClick={() => setKind(k)}
                className={`saas-tab ${kind === k ? 'saas-tab-active text-sky-700' : ''}`}
              >
                {SMS_KINDS[k].label} ({pending[k].length})
              </button>
            ))}
          </div>
          <div className="text-sm text-slate-600">
            เครดิตคงเหลือ{' '}
            <b className="tabular-nums text-slate-900">{credit == null ? '–' : credit.toLocaleString('th-TH')}</b>
          </div>
        </div>

        {sample && (
          <div className="saas-card-muted p-4">
            <p className="break-words text-sm text-slate-800">{messageFor(sample)}</p>
            <p className="mt-1 text-xs text-slate-500">
              ตัวอย่างข้อความ ใช้ {smsParts(messageFor(sample))} เครดิตต่อหมายเลข
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ค้นหาทะเบียน ชื่อ หรือเบอร์โทร"
              className="saas-input pl-10"
            />
          </div>
          <button
            type="button"
            disabled={busy || loading || !ready || selected.length === 0}
            onClick={() => setToSend(selected)}
            className="saas-btn-primary"
          >
            <Send className="h-4 w-4" />
            {progress ? `กำลังส่ง ${progress.done}/${progress.total}` : `ส่ง SMS ที่เลือก (${selected.length})`}
          </button>
        </div>

        {rows.length > 0 && (
          <label className="flex min-h-[40px] items-center gap-2.5 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={allRowsSelected}
              disabled={busy}
              onChange={(e) => toggle(rows, e.target.checked)}
              className="h-4 w-4"
            />
            เลือกทั้งหมด{q ? 'ที่ค้นหาเจอ' : ''}
          </label>
        )}

        {rows.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            {loading ? 'กำลังโหลดรายการ...' : q ? 'ไม่พบรายการที่ค้นหา' : `ไม่มีรายการรอส่งในช่วง ${days} วันนี้`}
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {rows.map((v) => {
              const exp = v[SMS_KINDS[kind].field];
              const left = daysUntil(exp) ?? 0;
              return (
                <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <label className="flex min-w-[180px] flex-1 items-center gap-3">
                    <input
                      type="checkbox"
                      checked={isSelected(v)}
                      disabled={busy}
                      onChange={(e) => toggle([v], e.target.checked)}
                      className="h-4 w-4 shrink-0"
                    />
                    <span className="min-w-0">
                      <span className="block font-semibold text-slate-900">
                        {v.plate} {v.province}
                      </span>
                      <span className="block break-words text-xs text-slate-500">
                        {customerName(v) || 'ไม่ระบุชื่อ'} · <span className="tabular-nums">{v.customers?.tel}</span>
                      </span>
                    </span>
                  </label>
                  <span
                    className={`saas-badge ${left <= 7 ? 'saas-badge-rose' : left <= 15 ? 'saas-badge-amber' : 'saas-badge-sky'}`}
                  >
                    {formatDateThai(exp)} · อีก {left} วัน
                  </span>
                  {v.customers?.line_user_id && (
                    <span className="saas-badge saas-badge-emerald" title="ระบบเตือนทาง LINE ให้อัตโนมัติอยู่แล้ว">
                      LINE อัตโนมัติ
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={busy || loading || !ready}
                    onClick={() => setToSend([v])}
                    aria-label={`ส่ง SMS ${v.plate}`}
                    className="saas-btn-secondary min-h-[40px] px-3 text-xs"
                  >
                    <Send className="h-3.5 w-3.5" />
                    ส่ง
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Modal
        open={toSend !== null}
        onClose={() => setToSend(null)}
        size="sm"
        title={`ส่ง SMS ${toSend?.length ?? 0} หมายเลข`}
        footer={
          <>
            <button type="button" onClick={() => setToSend(null)} className="saas-btn-secondary">
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={notEnough}
              onClick={() => toSend && void send(toSend)}
              className="saas-btn-primary"
            >
              <Send className="h-4 w-4" />
              ส่ง SMS
            </button>
          </>
        }
      >
        <div className="space-y-2 text-sm text-slate-700">
          <p>
            ใช้ประมาณ <b className="tabular-nums">{need}</b> เครดิต
            {credit != null && ` คงเหลือ ${credit.toLocaleString('th-TH')}`}
          </p>
          {notEnough && <p className="text-rose-700">เครดิตไม่พอ กรุณาเติมที่เว็บไซต์ ThaiBulkSMS หรือเลือกน้อยลง</p>}
          {toSend?.length === 1 && <p className="saas-card-muted break-words p-3">{messageFor(toSend[0])}</p>}
          <p className="text-xs text-slate-500">ส่งแล้วยกเลิกไม่ได้</p>
        </div>
      </Modal>
    </div>
  );
}
