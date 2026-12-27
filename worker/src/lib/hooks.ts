// งานที่เคยเป็น trigger ใน Supabase: อัปเดตเวลาแก้ไข, ประวัติการใช้งาน (audit_log), ปิดยอด, ไฟล์แนบ, ซิงก์ข้ามเครื่อง
import type { AuthUser, Env } from '../env.ts';
import { canSee, fail, isMgr, now } from './auth.ts';
import { getAlertSettings, pushOwnerAlert } from './notify.ts';

const round2 = (n: number): number => Math.round(n * 100) / 100;
const fmtMoney = (n: number): string => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const TOUCH = ['customers', 'vehicles', 'dlt_jobs', 'cash_closes', 'insp_queue', 'app_settings', 'quotes', 'renewal_logs'];
const AUDIT = [
  'bills', 'payments', 'customers', 'vehicles', 'expenses', 'cash_closes', 'dlt_jobs',
  'insp_queue', 'staff', 'branches', 'app_settings', 'remits', 'cash_outs', 'cash_ins', 'ins_installments', 'quotes', 'renewal_logs', 'exp_requests', 'close_acks',
];
const SYNC = [
  'bills',
  'payments',
  'bill_edits',
  'dlt_jobs',
  'bill_files',
  'bill_requests',
  'vehicles',
  'customers',
  'insp_queue',
  'cash_closes',
  'close_acks',
  'expenses',
  'remits',
  'cash_outs',
  'cash_ins',
  'ins_installments',
  'quotes',
  'renewal_logs',
];

const LOCK_MSG = 'งวดบัญชีเดือนนี้ถูกล็อกแล้ว กรุณาให้เจ้าของร้านปลดล็อกที่หน้าบัญชีก่อน';
const LOCK_DATE_COL: Record<string, string> = {
  expenses: 'exp_date',
  remits: 'remit_date',
  cash_outs: 'out_date',
  cash_ins: 'in_date',
  cash_closes: 'close_date',
  close_acks: 'close_date',
};

export async function getLockedUntil(env: Env): Promise<string | null> {
  const row = await env.DB.prepare(`select value from app_settings where key='main'`).first<{ value?: string }>();
  if (!row?.value) return null;
  try {
    const v = JSON.parse(row.value)?.books?.locked_until;
    return typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

export async function assertUnlocked(env: Env, dates: (string | null | undefined)[]): Promise<void> {
  const yms = dates.map((d) => String(d || '').slice(0, 7)).filter((ym) => /^\d{4}-\d{2}$/.test(ym));
  if (!yms.length) return;
  const lockedUntil = await getLockedUntil(env);
  if (lockedUntil && yms.some((ym) => ym <= lockedUntil)) {
    fail(LOCK_MSG, 403);
  }
}

// วันที่ไทย (UTC+7) -> ช่วงเวลา UTC
export const dayRange = (d: string): [string, string] => [
  new Date(d + 'T00:00:00+07:00').toISOString(),
  new Date(new Date(d + 'T00:00:00+07:00').getTime() + 864e5).toISOString(),
];

export const bkkDate = (t: string | number | Date = new Date()): string =>
  new Date(new Date(t).getTime() + 7 * 36e5).toISOString().slice(0, 10);

export async function drawerOut(env: Env, b: number, d: string, staff: string | null): Promise<number> {
  const q = async (t: string, dc: string, m: string, mv: string): Promise<number> => {
    const binds: unknown[] = [b, d, mv];
    if (staff != null) binds.push(staff);
    const val = await env.DB.prepare(
      `select coalesce(sum(amount),0) s from ${t} where branch_id=? and ${dc}=? and ${m}=?` +
        (staff != null ? ' and drawer_staff=?' : ''),
    )
      .bind(...binds)
      .first<number>('s');
    return Number(val || 0);
  };
  return (
    (await q('expenses', 'exp_date', 'paid_from', 'drawer')) +
    (await q('remits', 'remit_date', 'method', 'drawer')) +
    (await q('cash_outs', 'out_date', 'paid_from', 'drawer'))
  );
}

type Row = Record<string, unknown>;

export async function beforeWrite(
  env: Env,
  u: AuthUser,
  t: string,
  op: string,
  old: Row | null,
  o: Row | null,
): Promise<Row | null> {
  if (op !== 'delete' && o && TOUCH.includes(t) && op === 'update') {
    o.updated_at = now();
  }
  const lockDateCol = LOCK_DATE_COL[t];
  if (lockDateCol) {
    await assertUnlocked(env, [
      old?.[lockDateCol] as string | undefined,
      o?.[lockDateCol] as string | undefined,
    ]);
  }
  // ตรวจสภาพไม่ผ่าน: ยื่นงานขนส่งไม่ได้จนกว่าจะตรวจซ้ำผ่าน (ผลจากคิวมาก่อนผลในบิล เหมือนหน้าเว็บ)
  if (t === 'dlt_jobs' && op !== 'delete' && o) {
    const r = { ...(old || {}), ...o };
    const st = String(r.status || '');
    const oldSt = old ? String(old.status || '') : '';
    if (
      ['submitted', 'plate', 'done'].includes(st) &&
      (!old || oldSt !== st) &&
      !(old && ['plate', 'done'].includes(oldSt))
    ) {
      const [q, b] = await Promise.all([
        env.DB.prepare('select status from insp_queue where bill_id=? order by id desc limit 1')
          .bind(r.bill_id)
          .first<{ status: string }>(),
        env.DB.prepare('select insp_result from bills where id=?')
          .bind(r.bill_id)
          .first<{ insp_result: string | null }>(),
      ]);
      if (q ? q.status === 'fail' : b && b.insp_result === 'fail') {
        fail('รถตรวจสภาพไม่ผ่าน ยื่นงานขนส่งไม่ได้จนกว่าจะตรวจซ้ำผ่าน');
      }
    }
  }
  if (
    t === 'staff' &&
    op === 'update' &&
    old &&
    o &&
    old.user_id === u.uid &&
    (('active' in o && !!o.active !== !!old.active) || ('role' in o && o.role !== old.role))
  ) {
    fail('แก้ตำแหน่งหรือปิดบัญชีของตัวเองไม่ได้');
  }
  if (t === 'bill_files' && op === 'insert' && o) {
    const b = await env.DB.prepare('select branch_id from bills where id=?')
      .bind(o.bill_id)
      .first<{ branch_id: number }>();
    if (!b || +b.branch_id !== +Number(o.branch_id) || !canSee(u, b.branch_id)) {
      fail('ไม่พบบิล หรือไม่มีสิทธิ์แนบไฟล์ให้บิลของสาขาอื่น', 403);
    }
  }
  if (t === 'cash_outs' && op !== 'delete' && o) {
    const r = { ...(old || {}), ...o };
    if (r.paid_from === 'drawer' && !String(r.drawer_staff || '').trim()) {
      fail('กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก');
    }
  }
  if (t === 'cash_ins' && op !== 'delete' && o) {
    const r = { ...(old || {}), ...o };
    if ((r.paid_to ?? 'drawer') === 'drawer' && !String(r.drawer_staff || '').trim()) {
      fail('กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก');
    }
  }
  if (t === 'remits' && op !== 'delete' && o) {
    const r = { ...(old || {}), ...o };
    if (r.method === 'drawer' && !String(r.drawer_staff || '').trim()) {
      fail('กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก');
    }
  }
  if (t === 'expenses' && op !== 'delete' && o) {
    const r = { ...(old || {}), ...o };
    if (r.paid_from === 'drawer' && !String(r.drawer_staff || '').trim()) {
      fail('กรุณาระบุชื่อพนักงานเจ้าของลิ้นชัก');
    }
  }
  if (t === 'cash_closes' && op !== 'delete' && o) {
    const r = { ...(old || {}), ...o };
    const closeDate = String(r.close_date || '');
    const branchId = Number(r.branch_id);
    const staffName = String(r.staff_name || '');
    const [t0, t1] = dayRange(closeDate);
    if (!isMgr(u)) {
      if (staffName.trim() !== String(u.name || '').trim()) {
        fail('พนักงานปิดยอดได้เฉพาะลิ้นชักของตัวเองเท่านั้น', 403);
      }
      if (
        op === 'update' ||
        (await env.DB.prepare(
          'select 1 from cash_closes where branch_id=? and close_date=? and staff_name=? limit 1',
        )
          .bind(branchId, closeDate, staffName)
          .first())
      ) {
        fail('วันนี้ปิดยอดไปแล้ว การแก้ไขยอดปิดทำได้เฉพาะเจ้าของร้าน/หัวหน้าสาขา');
      }
      const p = await env.DB.prepare(
        `select count(*) n,coalesce(sum(amount),0) s from payments where branch_id=? and paid_at>=? and paid_at<? and kind='pay' and verified=0 and rejected=0`,
      )
        .bind(branchId, t0, t1)
        .first<{ n: number; s: number }>();
      if (p && p.n > 0) {
        fail(
          `ยังมีเงินโอนรอตรวจสอบ ${p.n} รายการ (${(+p.s).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} บาท) กรุณาตรวจสอบเงินโอนก่อน หรือให้หัวหน้า/เจ้าของร้านเป็นผู้ปิดยอด`,
        );
      }
    }
    const ps = (
      await env.DB.prepare(
        `select method,case when kind='refund' then -amount else amount end a from payments where branch_id=? and paid_at>=? and paid_at<? and rejected=0 and (kind='refund' or verified=1) and coalesce(nullif(by_name,''),'ไม่ระบุ')=?`,
      )
        .bind(branchId, t0, t1, staffName)
        .all<{ method: string | null; a: number }>()
    ).results;
    let cash = 0;
    let tr = 0;
    let card = 0;
    let oth = 0;
    for (const x of ps) {
      const m = x.method || '';
      if (/สด/.test(m)) cash += x.a;
      else if (/โอน/.test(m)) tr += x.a;
      else if (/บัตร/.test(m)) card += x.a;
      else oth += x.a;
    }
    const floatCash = Number(r.float_cash || 0);
    const cashOut = await drawerOut(env, branchId, closeDate, staffName);
    if (r.counted_cash !== null && r.counted_cash !== undefined && r.counted_cash !== '') {
      const expected = round2(cash + floatCash - cashOut);
      const diff = round2(Number(r.counted_cash) - expected);
      if (Math.abs(diff) > 0.004 && !String(r.note || '').trim()) {
        fail('ยอดเงินสดไม่ตรง กรุณากรอกหมายเหตุแจ้งสาเหตุก่อนปิดยอด');
      }
    }
    Object.assign(o, {
      cash,
      transfer: tr,
      card,
      other: oth,
      cash_out: cashOut,
      closed_by_name: u.name || o.closed_by_name || '',
    });
  }
  return o;
}

const stripPhoto = (x: Row | null): Row | null => {
  if (!x || typeof x !== 'object' || !('photo' in x)) return x;
  const r: Row = { ...x };
  if (r.photo) r.photo = `[omitted:${String(r.photo).length}b]`;
  return r;
};

const stripPwHash = (t: string, x: Row | null): Row | null => {
  if (t !== 'staff' || !x || typeof x !== 'object' || !('pw_hash' in x)) return x;
  const r: Row = { ...x };
  delete r.pw_hash;
  return r;
};

export async function log(
  env: Env,
  u: AuthUser | null,
  t: string,
  op: string,
  old: Row | null,
  nw: Row | null,
): Promise<void> {
  const jobs: Promise<unknown>[] = [];
  if (AUDIT.includes(t)) {
    let o: Row | null = stripPwHash(t, old);
    let n: Row | null = stripPwHash(t, nw);
    if (op === 'update' && o && n) {
      const oDiff: Row = {};
      const nDiff: Row = {};
      for (const k of Object.keys(n)) {
        if (k !== 'updated_at' && JSON.stringify(o[k]) !== JSON.stringify(n[k])) {
          oDiff[k] = o[k];
          nDiff[k] = n[k];
        }
      }
      if (Object.keys(nDiff).length) {
        o = oDiff;
        n = nDiff;
      } else {
        o = null;
        n = null;
      }
    }
    if (op !== 'update' || n) {
      const r = nw || old || {};
      o = stripPhoto(stripPwHash(t, o));
      n = stripPhoto(stripPwHash(t, n));
      jobs.push(
        env.DB.prepare(
          'insert into audit_log (user_id,user_name,branch_id,tbl,action,row_id,old_data,new_data) values (?,?,?,?,?,?,?,?)',
        )
          .bind(
            u ? u.uid : null,
            u ? u.name : 'ระบบอัตโนมัติ',
            r.branch_id ?? null,
            t,
            op,
            String(r.id ?? r.bill_id ?? r.key ?? r.user_id ?? ''),
            o ? JSON.stringify(o) : null,
            n ? JSON.stringify(n) : null,
          )
          .run(),
      );
    }
  }
  if (SYNC.includes(t)) {
    const r = nw || old || {};
    jobs.push(
      env.DB.prepare('insert into changes (tbl,row_id,branch_id,bill_id) values (?,?,?,?)')
        .bind(t, String(r.id ?? r.bill_id ?? ''), r.branch_id ?? null, r.bill_id ?? (t === 'bills' ? r.id : null))
        .run(),
    );
  }
  await Promise.all(jobs);
}

export async function afterWrite(
  env: Env,
  u: AuthUser,
  t: string,
  op: string,
  old: Row | null,
  nw: Row | null,
): Promise<void> {
  if (t === 'bill_files' && op === 'insert' && nw) {
    const b = await env.DB.prepare('select files_pending from bills where id=?')
      .bind(nw.bill_id)
      .first<{ files_pending: string | null }>();
    if (b) {
      const L: string[] = JSON.parse(b.files_pending || '[]');
      const i = L.indexOf(String(nw.file_name || ''));
      if (i >= 0) {
        L.splice(i, 1);
        await env.DB.prepare('update bills set files_pending=? where id=?')
          .bind(JSON.stringify(L), nw.bill_id)
          .run();
      }
    }
  }
  await log(env, u, t, op, old, nw);
  if (t === 'cash_closes' && op !== 'delete' && nw && nw.counted_cash != null && nw.counted_cash !== '') {
    try {
      const alerts = await getAlertSettings(env);
      const expected = round2(Number(nw.cash || 0) + Number(nw.float_cash || 0) - Number(nw.cash_out || 0));
      const short = round2(expected - Number(nw.counted_cash));
      if (alerts.enabled && alerts.cash_short_min > 0 && short >= alerts.cash_short_min) {
        await pushOwnerAlert(
          env,
          `แจ้งเตือนปิดยอดเงินสดขาด: ${nw.staff_name} วันที่ ${nw.close_date} ขาด ${fmtMoney(short)} บาท หมายเหตุ: ${String(nw.note || '').trim() || '-'}`,
        );
      }
    } catch (e) {
      console.warn('cash_close_alert', e);
    }
  }
}
