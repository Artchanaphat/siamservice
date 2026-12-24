import { useCallback, useEffect, useRef, useState } from 'react';
import { CreditCard, Save, Send, Smartphone } from 'lucide-react';
import { api, friendlyErr } from '../lib/api.ts';
import { formatShopInfo, toIsoDate } from '../lib/format.ts';
import {
  creditOf,
  fillTemplate,
  SMS_KINDS,
  SMS_VARS,
  smsMobile,
  smsParts,
  smsSettingsError,
  smsTemplate,
  type SmsCreditResult,
  type SmsKind,
  type SmsSendResult,
} from '../lib/sms.ts';
import type { AppSettings, AuthUser, Branch, Vehicle } from '../lib/types.ts';
import { Modal } from './Modal.tsx';

interface SmsSettingsProps {
  user: AuthUser;
  branch: Branch | null;
  settings: AppSettings;
  onSettingsUpdated: (next: AppSettings) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

interface SecretStatus {
  key: string | null;
  secret: string | null;
}

const DAY_CHOICES = [7, 15, 30, 45, 60];

const draftFrom = (s: AppSettings) => ({
  sms_sender: s.sms_sender || '',
  sms_force: s.sms_force === 'corporate' ? 'corporate' : 'standard',
  sms_days: Number(s.sms_days) || 30,
  sms_tpl_reg: smsTemplate(s, 'reg'),
  sms_tpl_ins: smsTemplate(s, 'ins'),
});

function sampleVehicle(): Vehicle {
  const d = new Date();
  d.setDate(d.getDate() + 30);
  const exp = toIsoDate(d);
  return {
    plate: 'กก 1234',
    province: 'นราธิวาส',
    tax_exp: exp,
    ins_exp: exp,
    customers: { first_name: 'สมชาย', last_name: 'ใจดี' },
  } as Vehicle;
}

export function SmsSettings({ user, branch, settings, onSettingsUpdated, onNotify }: SmsSettingsProps) {
  const [status, setStatus] = useState<SecretStatus | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [draft, setDraft] = useState(() => draftFrom(settings));
  const [busy, setBusy] = useState<'save' | 'credit' | 'test' | null>(null);
  const [credit, setCredit] = useState<{ ok: boolean; text: string } | null>(null);
  const [testTo, setTestTo] = useState('');
  const [confirmTest, setConfirmTest] = useState(false);
  const testing = useRef(false);
  const areas = useRef<Partial<Record<SmsKind, HTMLTextAreaElement | null>>>({});

  const shop = formatShopInfo(branch);
  const dirty =
    Boolean(apiKey.trim() || apiSecret.trim()) ||
    JSON.stringify(draft) !== JSON.stringify(draftFrom(settings));
  const testMessage = fillTemplate(smsTemplate(settings, 'reg'), sampleVehicle(), 'reg', shop);

  useEffect(() => setDraft(draftFrom(settings)), [settings]);

  const loadStatus = useCallback(async () => {
    const res = await api.rpc<SecretStatus>('sms_secret_status');
    if (res.error) onNotify(friendlyErr(res.error, 'โหลดสถานะ SMS ไม่สำเร็จ'), 'error');
    else setStatus(res.data);
  }, [onNotify]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const bad = smsSettingsError(draft);
    if (bad) {
      onNotify(bad, 'error');
      return;
    }
    setBusy('save');
    try {
      if (apiKey.trim() || apiSecret.trim()) {
        const r = await api.rpc('set_sms_secrets', { p_key: apiKey.trim(), p_secret: apiSecret.trim() });
        if (r.error) throw r.error;
        setApiKey('');
        setApiSecret('');
        setCredit(null);
        await loadStatus();
      }
      const next: AppSettings = {
        ...settings,
        ...draft,
        sms_sender: draft.sms_sender.trim(),
        sms_tpl_reg: draft.sms_tpl_reg.trim(),
        sms_tpl_ins: draft.sms_tpl_ins.trim(),
      };
      const r = await api
        .from('app_settings')
        .upsert({ key: 'main', value: next, updated_by_name: user.name }, { onConflict: 'key' });
      if (r.error) throw r.error;
      onSettingsUpdated(next);
      onNotify('บันทึกการตั้งค่า SMS เรียบร้อย', 'success');
    } catch (err) {
      onNotify(friendlyErr(err, 'บันทึกการตั้งค่า SMS ไม่สำเร็จ'), 'error');
    } finally {
      setBusy(null);
    }
  };

  const showCredit = (raw: unknown) => {
    const n = creditOf(raw, settings.sms_force);
    setCredit({ ok: true, text: n == null ? 'เชื่อมต่อสำเร็จ' : `เครดิตคงเหลือ ${n.toLocaleString('th-TH')}` });
  };

  const handleCredit = async () => {
    setBusy('credit');
    setCredit(null);
    const r = await api.rpc<SmsCreditResult>('sms_credit');
    if (r.error) setCredit({ ok: false, text: friendlyErr(r.error, 'ตรวจสอบเครดิตไม่สำเร็จ') });
    else if (r.data?.ok) showCredit(r.data.credit);
    else setCredit({ ok: false, text: (r.data && !r.data.ok && r.data.error) || 'ตรวจสอบเครดิตไม่สำเร็จ' });
    setBusy(null);
  };

  const askTest = () => {
    if (!smsMobile(testTo)) onNotify('กรุณาใส่เบอร์มือถือ 10 หลัก ขึ้นต้น 06 08 หรือ 09', 'error');
    else if (dirty) onNotify('กรุณาบันทึกการตั้งค่าก่อนส่งทดสอบ', 'error');
    else if (!settings.sms_sender.trim()) onNotify('กรุณาใส่ชื่อผู้ส่งแล้วบันทึกก่อนส่งทดสอบ', 'error');
    else setConfirmTest(true);
  };

  const handleTest = async () => {
    if (testing.current) return;
    testing.current = true;
    setBusy('test');
    const r = await api.rpc<SmsSendResult>('sms_send', {
      p_items: [{ to: smsMobile(testTo), message: testMessage, kind: 'test', branch_id: branch?.id ?? null }],
    });
    const one = r.data?.results?.[0];
    if (one?.ok) {
      onNotify('ส่ง SMS ทดสอบสำเร็จ', 'success');
      if (r.data?.remaining != null) showCredit(r.data.remaining);
    } else {
      onNotify(r.error ? friendlyErr(r.error) : `ส่งไม่สำเร็จ: ${one?.error || 'ไม่ทราบสาเหตุ'}`, 'error');
    }
    testing.current = false;
    setConfirmTest(false);
    setBusy(null);
  };

  const insertVar = (kind: SmsKind, token: string) => {
    const key = kind === 'reg' ? 'sms_tpl_reg' : 'sms_tpl_ins';
    const el = areas.current[kind];
    const cur = draft[key];
    const from = el?.selectionStart ?? cur.length;
    const to = el?.selectionEnd ?? from;
    setDraft({ ...draft, [key]: cur.slice(0, from) + token + cur.slice(to) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(from + token.length, from + token.length);
    });
  };

  const secretField = (id: string, label: string, saved: string | null | undefined, value: string, set: (v: string) => void) => (
    <div>
      <label className="saas-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder={saved ? 'เว้นว่างหากไม่ต้องการเปลี่ยน' : `วาง ${label}`}
        className="saas-input"
      />
      <p className="mt-1 text-xs text-slate-500">{saved ? `ตั้งค่าแล้ว: ${saved}` : 'ยังไม่ได้ใส่'}</p>
    </div>
  );

  return (
    <form onSubmit={handleSave} className="saas-card overflow-hidden">
      <div className="saas-section-header">
        <div className="flex items-center gap-2">
          <Smartphone className="h-5 w-5 text-sky-600" />
          <h2 className="text-base font-bold text-slate-900">ตั้งค่า SMS (ThaiBulkSMS)</h2>
        </div>
      </div>

      <div className="space-y-5 p-5">
        <div>
          <p className="mb-3 text-sm text-slate-600">
            สร้าง API Key ที่ thaibulksms.com แล้วนำมาใส่ที่นี่ ระบบแสดงกลับเฉพาะ 4 ตัวท้าย
          </p>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {secretField('sms-key', 'API Key', status?.key, apiKey, setApiKey)}
            {secretField('sms-secret', 'API Secret', status?.secret, apiSecret, setApiSecret)}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleCredit()}
              disabled={busy !== null || !status?.key || !status?.secret}
              className="saas-btn-secondary"
            >
              <CreditCard className="h-4 w-4" />
              {busy === 'credit' ? 'กำลังตรวจสอบ...' : 'ตรวจสอบเครดิต'}
            </button>
            {credit && (
              <span role="status" className={`text-sm ${credit.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                {credit.text}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3.5 border-t border-slate-100 pt-4 sm:grid-cols-3">
          <div>
            <label className="saas-label" htmlFor="sms-sender">
              ชื่อผู้ส่ง (Sender name)
            </label>
            <input
              id="sms-sender"
              type="text"
              maxLength={11}
              autoComplete="off"
              spellCheck={false}
              value={draft.sms_sender}
              onChange={(e) => setDraft({ ...draft, sms_sender: e.target.value })}
              className="saas-input"
            />
            <p className="mt-1 text-xs text-slate-500">ต้องเป็นชื่อที่ ThaiBulkSMS อนุมัติแล้ว ไม่เกิน 11 ตัว</p>
          </div>
          <div>
            <label className="saas-label" htmlFor="sms-force">
              ประเภทเครดิต
            </label>
            <select
              id="sms-force"
              value={draft.sms_force}
              onChange={(e) => setDraft({ ...draft, sms_force: e.target.value })}
              className="saas-select"
            >
              <option value="standard">Standard</option>
              <option value="corporate">Corporate</option>
            </select>
            <p className="mt-1 text-xs text-slate-500">ต้องตรงกับแพ็กเกจที่ซื้อไว้</p>
          </div>
          <div>
            <label className="saas-label" htmlFor="sms-days">
              แสดงรถที่จะหมดอายุภายใน
            </label>
            <select
              id="sms-days"
              value={draft.sms_days}
              onChange={(e) => setDraft({ ...draft, sms_days: Number(e.target.value) })}
              className="saas-select"
            >
              {[...new Set([...DAY_CHOICES, draft.sms_days])].map((d) => (
                <option key={d} value={d}>
                  {d} วัน
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-4 border-t border-slate-100 pt-4">
          {(['reg', 'ins'] as const).map((kind) => {
            const key = kind === 'reg' ? 'sms_tpl_reg' : 'sms_tpl_ins';
            const preview = fillTemplate(draft[key], sampleVehicle(), kind, shop);
            return (
              <div key={kind}>
                <label className="saas-label" htmlFor={key}>
                  ข้อความแจ้งเตือน{SMS_KINDS[kind].label}
                </label>
                <textarea
                  id={key}
                  ref={(el) => {
                    areas.current[kind] = el;
                  }}
                  maxLength={300}
                  rows={3}
                  value={draft[key]}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                  className="saas-input h-auto py-2 leading-relaxed"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {SMS_VARS.map((token) => (
                    <button
                      key={token}
                      type="button"
                      onClick={() => insertVar(kind, token)}
                      className="saas-btn-secondary min-h-[40px] px-2.5 text-xs"
                    >
                      + {token.slice(1, -1)}
                    </button>
                  ))}
                </div>
                <p className="mt-2 break-words text-xs text-slate-600">
                  ตัวอย่าง: {preview}
                  <span className="block text-slate-500">
                    {[...preview].length} ตัวอักษร ใช้ {smsParts(preview)} เครดิตต่อหมายเลข
                  </span>
                </p>
              </div>
            );
          })}
        </div>

        <div className="flex justify-end">
          <button type="submit" disabled={busy !== null} className="saas-btn-primary">
            <Save className="h-4 w-4" />
            {busy === 'save' ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่า SMS'}
          </button>
        </div>

        <div className="border-t border-slate-100 pt-4">
          <label className="saas-label" htmlFor="sms-test-to">
            ส่งทดสอบไปที่เบอร์
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="sms-test-to"
              type="text"
              inputMode="tel"
              maxLength={12}
              autoComplete="off"
              value={testTo}
              onChange={(e) => setTestTo(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  askTest();
                }
              }}
              className="saas-input w-44"
            />
            <button type="button" onClick={askTest} disabled={busy !== null} className="saas-btn-secondary">
              <Send className="h-4 w-4" />
              ส่งทดสอบ
            </button>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            ใช้ {smsParts(testMessage)} เครดิต ส่งด้วยค่าที่บันทึกแล้ว
          </p>
        </div>
      </div>

      <Modal
        open={confirmTest}
        onClose={() => busy !== 'test' && setConfirmTest(false)}
        size="sm"
        title={`ส่ง SMS ทดสอบไปที่ ${smsMobile(testTo)}`}
        footer={
          <>
            <button
              type="button"
              onClick={() => setConfirmTest(false)}
              disabled={busy === 'test'}
              className="saas-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              onClick={() => void handleTest()}
              disabled={busy === 'test'}
              className="saas-btn-primary"
            >
              <Send className="h-4 w-4" />
              {busy === 'test' ? 'กำลังส่ง...' : 'ส่ง SMS'}
            </button>
          </>
        }
      >
        <p className="break-words text-sm text-slate-700">{testMessage}</p>
        <p className="mt-2 text-xs text-slate-500">ใช้ประมาณ {smsParts(testMessage)} เครดิต</p>
      </Modal>
    </form>
  );
}
