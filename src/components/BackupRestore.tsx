import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { api, friendlyErr } from '../lib/api.ts';
import { formatDateTimeThai } from '../lib/format.ts';
import { Modal } from './Modal.tsx';

export type RestoreRequest = { kind: 'file'; file: File } | { kind: 'snap'; id: number; created_at: string } | null;

interface BackupFile {
  app: string;
  created_at?: string;
  data: Record<string, unknown[]>;
}

export const TABLE_LABELS: Record<string, string> = {
  branches: 'สาขา',
  staff: 'พนักงาน',
  customers: 'ลูกค้า',
  vehicles: 'รถ',
  bills: 'บิล',
  payments: 'รายการรับเงิน',
  bill_edits: 'ประวัติแก้บิล',
  dlt_jobs: 'งานขนส่ง',
  bill_files: 'ไฟล์แนบบิล',
  bill_requests: 'คำขอยกเลิก/คืนเงิน',
  insp_queue: 'คิวตรวจสภาพ',
  cash_closes: 'ปิดยอด',
  expenses: 'รายจ่าย',
  remits: 'เงินนำส่ง',
  cash_outs: 'นำเงินสดออก',
  cash_ins: 'รับเงินอื่น',
  exp_requests: 'คำขอเบิก',
  close_acks: 'รับทราบปิดยอด',
  app_settings: 'ค่าตั้งค่า',
  news: 'ข่าวสาร',
  sms_sent: 'ประวัติส่ง SMS',
  line_reminders: 'ประวัติเตือนทาง LINE',
  ins_installments: 'งวดผ่อนประกัน',
  quotes: 'ใบเสนอราคา',
  renewal_logs: 'ติดตามต่ออายุ',
};

const MAX_FILE = 90 * 1024 * 1024;

function countsOf(p: BackupFile): Array<[string, number]> {
  return Object.entries(p.data)
    .filter(([, rows]) => Array.isArray(rows) && rows.length > 0)
    .map(([t, rows]) => [t, rows.length] as [string, number]);
}

export function BackupRestore({
  request,
  onClear,
  onNotify,
  onDone,
}: {
  request: RestoreRequest;
  onClear: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  onDone: () => void;
}) {
  const [payload, setPayload] = useState<BackupFile | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ inserted: Record<string, number>; total: number } | null>(null);
  // อ่านไฟล์ใหม่เฉพาะตอนเลือกไฟล์/ชุดใหม่ ไม่ใช่ทุกครั้งที่หน้าหลักวาดใหม่
  const cb = useRef({ onClear, onNotify });
  cb.current = { onClear, onNotify };

  useEffect(() => {
    if (!request) return;
    let alive = true;
    setPayload(null);
    setLoading(true);
    (async () => {
      try {
        let p: BackupFile;
        if (request.kind === 'file') {
          if (request.file.size > MAX_FILE) throw new Error('ไฟล์ใหญ่เกินไป (เกิน 90 MB)');
          let parsed: unknown;
          try {
            parsed = JSON.parse(await request.file.text());
          } catch {
            throw new Error('เปิดไฟล์ไม่ได้ ไฟล์นี้ไม่ใช่ไฟล์สำรองของระบบ');
          }
          p = parsed as BackupFile;
        } else {
          const res = await api.rpc<Omit<BackupFile, 'app'>>('backup_get', { p_id: request.id });
          if (res.error || !res.data) throw new Error(res.error?.message || 'โหลดชุดสำรองไม่สำเร็จ');
          p = { app: 'siam-service-backup', ...res.data };
        }
        if (!p || p.app !== 'siam-service-backup' || !p.data || typeof p.data !== 'object') {
          throw new Error('ไฟล์นี้ไม่ใช่ไฟล์สำรองของระบบ กรุณาเลือกไฟล์ที่ดาวน์โหลดจากหน้านี้');
        }
        if (countsOf(p).length === 0) throw new Error('ไฟล์สำรองนี้ไม่มีข้อมูล');
        if (alive) setPayload(p);
      } catch (err) {
        if (!alive) return;
        cb.current.onNotify(friendlyErr(err, 'อ่านไฟล์สำรองไม่สำเร็จ'), 'error');
        cb.current.onClear();
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [request]);

  const close = () => {
    if (running) return;
    setPayload(null);
    onClear();
  };

  const run = async () => {
    if (!payload) return;
    setRunning(true);
    try {
      // สำรองข้อมูลปัจจุบันไว้ก่อน ถ้ากู้แล้วไม่ถูกใจยังย้อนกลับได้
      const bk = await api.rpc<number>('backup_now');
      if (bk.error) throw new Error('สำรองข้อมูลปัจจุบันก่อนกู้คืนไม่สำเร็จ จึงยังไม่ได้กู้คืน: ' + bk.error.message);
      const res = await api.rpc<{ inserted: Record<string, number>; total: number }>('restore_backup', { p: payload });
      if (res.error || !res.data) throw new Error(res.error?.message || '');
      setResult(res.data);
      setPayload(null);
      onClear();
      onDone();
    } catch (err) {
      onNotify(friendlyErr(err, 'กู้ข้อมูลไม่สำเร็จ ข้อมูลในระบบยังเหมือนเดิม'), 'error');
    } finally {
      setRunning(false);
    }
  };

  const counts = payload ? countsOf(payload) : [];
  const added = result ? Object.entries(result.inserted).filter(([, n]) => n > 0) : [];

  return (
    <>
      <Modal
        open={Boolean(request) && (loading || Boolean(payload))}
        onClose={close}
        closeOnBackdrop={!running}
        hideCloseButton={running}
        size="lg"
        title="กู้ข้อมูลจากไฟล์สำรอง"
        subtitle={
          payload?.created_at
            ? `ชุดสำรองวันที่ ${formatDateTimeThai(payload.created_at)}`
            : request?.kind === 'file'
              ? request.file.name
              : undefined
        }
        footer={
          payload && (
            <>
              <button type="button" disabled={running} onClick={close} className="saas-btn-secondary min-h-[42px]">
                ยกเลิก
              </button>
              <button type="button" disabled={running} onClick={() => void run()} className="saas-btn-primary min-h-[42px]">
                {running ? 'กำลังกู้ข้อมูล กรุณารอสักครู่...' : 'ยืนยันกู้ข้อมูล'}
              </button>
            </>
          )
        }
      >
        {!payload ? (
          <p className="py-6 text-center text-sm text-slate-500">กำลังอ่านไฟล์สำรอง...</p>
        ) : (
          <div className="space-y-4 text-sm text-slate-700">
            <div className="flex gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <ul className="list-disc space-y-1 pl-4">
                <li>ระบบจะเพิ่มเฉพาะรายการที่ไม่มีในระบบ รายการที่มีอยู่แล้วจะไม่ถูกแก้ไขหรือลบ</li>
                <li>ก่อนกู้ ระบบจะสำรองข้อมูลปัจจุบันให้อัตโนมัติ 1 ชุด</li>
                <li>พนักงานที่ถูกกู้คืนมาใหม่ ต้องตั้งรหัสผ่านใหม่ที่แท็บ "พนักงาน"</li>
              </ul>
            </div>
            <div>
              <p className="mb-2 font-semibold text-slate-900">ข้อมูลในไฟล์</p>
              <ul className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
                {counts.map(([t, n]) => (
                  <li key={t} className="flex justify-between gap-3 border-b border-slate-100 py-1">
                    <span>{TABLE_LABELS[t] ?? t}</span>
                    <span className="tabular-nums text-slate-900">{n.toLocaleString('en-US')} รายการ</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(result)}
        onClose={() => setResult(null)}
        size="md"
        title="กู้ข้อมูลเรียบร้อย"
        footer={
          <button type="button" onClick={() => setResult(null)} className="saas-btn-primary min-h-[42px]">
            ตกลง
          </button>
        }
      >
        {result && (
          <div className="space-y-3 text-sm text-slate-700">
            <p className="flex items-center gap-2 font-semibold text-emerald-700">
              <CheckCircle2 className="h-5 w-5" />
              {result.total > 0
                ? `เพิ่มข้อมูลที่หายไปกลับมา ${result.total.toLocaleString('en-US')} รายการ`
                : 'ข้อมูลในระบบครบอยู่แล้ว ไม่มีรายการที่ต้องเพิ่ม'}
            </p>
            {added.length > 0 && (
              <ul className="space-y-1">
                {added.map(([t, n]) => (
                  <li key={t} className="flex justify-between gap-3 border-b border-slate-100 py-1">
                    <span>{TABLE_LABELS[t] ?? t}</span>
                    <span className="tabular-nums text-slate-900">{n.toLocaleString('en-US')} รายการ</span>
                  </li>
                ))}
              </ul>
            )}
            {(result.inserted.staff ?? 0) > 0 && (
              <p className="rounded-lg bg-sky-50 p-3 text-sky-900">
                มีพนักงานถูกกู้คืน {result.inserted.staff} คน กรุณาตั้งรหัสผ่านใหม่ให้ที่แท็บ "พนักงาน"
              </p>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
