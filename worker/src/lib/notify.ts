// LINE (สรุปประจำวัน, แจ้งเตือนลูกค้า, webhook ผูกลูกค้า) + SMS (ThaiBulkSMS) + งานตั้งเวลา
import type { AuthUser, Env } from '../env.ts';
import { canSee, fail } from './auth.ts';
import { bkkDate, dayRange } from './hooks.ts';
import { money } from '../routes/rpc_bills.ts';

const getS = async (env: Env, n: string): Promise<string> =>
  (await env.DB.prepare('select value from secrets where name=?').bind(n).first<string>('value')) || '';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const one = <T = any>(env: Env, sql: string, ...a: unknown[]): Promise<T | null> =>
  env.DB.prepare(sql).bind(...a).first<T>();
const be = (d: string): string => {
  const [y, m, dd] = d.split('-');
  return `${dd}/${m}/${+y + 543}`;
};
const addDays = (d: string, n: number): string => {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

export interface AlertSettings {
  enabled: boolean;
  void_refund: boolean;
  discount_min: number;
  cash_short_min: number;
}

export async function getAlertSettings(env: Env): Promise<AlertSettings> {
  const def: AlertSettings = { enabled: true, void_refund: true, discount_min: 100, cash_short_min: 50 };
  try {
    const row = await one<{ value?: string }>(env, `select value from app_settings where key='main'`);
    const a = (row?.value ? JSON.parse(row.value)?.alerts : null) as
      | { enabled?: boolean; void_refund?: boolean; discount_min?: number; cash_short_min?: number }
      | null
      | undefined;
    if (!a || typeof a !== 'object') return def;
    return {
      enabled: a.enabled !== false,
      void_refund: a.void_refund !== false,
      discount_min: a.discount_min != null && Number.isFinite(Number(a.discount_min)) ? Number(a.discount_min) : 100,
      cash_short_min: a.cash_short_min != null && Number.isFinite(Number(a.cash_short_min)) ? Number(a.cash_short_min) : 50,
    };
  } catch {
    return def;
  }
}

export async function pushOwnerAlert(env: Env, text: string): Promise<boolean> {
  try {
    const [tok, rawTo] = await Promise.all([getS(env, 'line_token'), getS(env, 'line_to')]);
    const tos = rawTo.split(/\s*,\s*/).filter(Boolean);
    if (!tok || !tos.length) return false;
    const bodyText = String(text).slice(0, 4900);
    let sent = 0;
    for (const to of tos) {
      try {
        const r = await fetch('https://api.line.me/v2/bot/message/push', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok },
          body: JSON.stringify({ to, messages: [{ type: 'text', text: bodyText }] }),
        });
        if (r.ok) sent++;
        else console.warn('owner_alert', r.status, await r.text());
      } catch (e) {
        console.warn('owner_alert', e);
      }
    }
    return sent > 0;
  } catch (e) {
    console.warn('owner_alert', e);
    return false;
  }
}

export async function lineSend(env: Env, to: string, text: string, reply?: string | null): Promise<string | null> {
  const tok = await getS(env, 'line_token');
  if (!tok) fail('ยังไม่ได้ใส่ Channel access token ในหน้าตั้งค่า');
  const r = await fetch('https://api.line.me/v2/bot/message/' + (reply ? 'reply' : 'push'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok },
    body: JSON.stringify({ ...(reply ? { replyToken: reply } : { to }), messages: [{ type: 'text', text: String(text).slice(0, 4900) }] }),
  });
  if (!r.ok) {
    const t = await r.text();
    console.warn('line', r.status, t);
    return t || 'HTTP ' + r.status;
  }
  return null;
}

export async function dailyText(env: Env, day?: string): Promise<string> {
  const d = day || bkkDate();
  const [t0, t1] = dayRange(d);
  const a400 = new Date(Date.now() - 400 * 864e5).toISOString();
  const st = JSON.parse((await one(env, `select value from app_settings where key='main'`) || {}).value || '{}');
  const lr = +st.dlt_late_received || 2;
  const ls = +st.dlt_late_submitted || 7;
  const lp = +st.dlt_late_plate || 14;
  const vItems = JSON.stringify([
    ...(st.dlt_items_tax || ['ค่าภาษีรถ', 'ค่าฝากต่อภาษี']),
    ...(st.dlt_items_tr || ['ค่าโอน', 'ค่าย้าย', 'ค่าโอนย้าย', 'ค่าเปลี่ยนสี', 'ค่าตรวจสภาพโอน', 'ค่าเรื่อง']),
  ]);
  let txt = '📊 สรุปประจำวัน ' + be(d);

  const branches = (await env.DB.prepare('select id,name from branches where active=1 order by id').all<{ id: number; name: string }>()).results;
  for (const b of branches) {
    const B = b.id;
    const bill = await one(env, `select count(*) n,coalesce(sum(total-refund_total),0) s from bills where branch_id=? and status<>'void' and bill_at>=? and bill_at<?`, B, t0, t1);
    const veh = (
      await env.DB.prepare(
        `select k,max(moto) moto from (select coalesce(json_extract(bi.snapshot,'$.plate'),'')||'|'||coalesce(json_extract(bi.snapshot,'$.prov'),'') k,max(instr(coalesce(json_extract(bi.snapshot,'$.type'),''),'จักรยานยนต์')>0 or instr(coalesce(json_extract(bi.snapshot,'$.type'),''),'จยย')>0 or instr(coalesce(json_extract(bi.snapshot,'$.ctype'),''),'moto')>0 or instr(coalesce(v.car_type,''),'moto')>0) moto from bills bi left join vehicles v on v.id=bi.vehicle_id where bi.branch_id=?1 and bi.status<>'void' and bi.bill_at>=?2 and bi.bill_at<?3 group by 1
        union all select plate||'|'||province,max(car_type in ('รย.12','รย.17') or instr(car_type,'moto')>0) from insp_queue q where branch_id=?1 and created_at>=?2 and created_at<?3 and billed=0
        and not exists (select 1 from bills x where x.branch_id=?1 and x.bill_at>=?2 and x.bill_at<?3 and json_extract(x.snapshot,'$.plate')=q.plate and json_extract(x.snapshot,'$.prov')=q.province) group by 1) group by k`,
      )
        .bind(B, t0, t1)
        .all<{ k: string; moto: number }>()
    ).results;
    const car = veh.filter((x) => !x.moto).length;
    const moto = veh.length - car;
    const pay = await one(
      env,
      `select coalesce(sum(case when instr(m,'สด')>0 then a end),0) cash,coalesce(sum(case when instr(m,'สด')=0 and instr(m,'โอน')>0 then a end),0) tr,coalesce(sum(case when instr(m,'สด')=0 and instr(m,'โอน')=0 and instr(m,'บัตร')>0 then a end),0) card,coalesce(sum(case when instr(m,'สด')=0 and instr(m,'โอน')=0 and instr(m,'บัตร')=0 then a end),0) oth
      from (select coalesce(method,'') m,case when kind='refund' then -amount else amount end a from payments where branch_id=? and paid_at>=? and paid_at<? and rejected=0 and (verified=1 or kind='refund'))`,
      B, t0, t1,
    );
    const ref = await one(env, `select count(*) n,coalesce(sum(amount),0) s from payments where branch_id=? and paid_at>=? and paid_at<? and kind='refund'`, B, t0, t1);
    const pend = await one(env, `select count(*) n,coalesce(sum(amount),0) s from payments where branch_id=? and paid_at>=? and paid_at<? and kind='pay' and verified=0 and rejected=0`, B, t0, t1);
    const pendAll = await one(env, `select count(*) n,coalesce(sum(amount),0) s from payments where branch_id=? and kind='pay' and verified=0 and rejected=0`, B);
    const debt = (
      await one(
        env,
        `select coalesce(sum(max(bi.total-bi.refund_total-coalesce(p.paid,0),0)),0) s from bills bi left join (select bill_id,sum(case when kind='refund' then -amount when verified=1 and rejected=0 then amount else 0 end) paid from payments group by bill_id) p on p.bill_id=bi.id where bi.branch_id=? and bi.status<>'void' and bi.bill_at>=?`,
        B, a400,
      )
    ).s;
    const nStaff = (
      await one(env, `select count(distinct by_name) n from payments where branch_id=? and paid_at>=? and paid_at<? and rejected=0 and (verified=1 or kind='refund')`, B, t0, t1)
    ).n;
    const cl = await one(
      env,
      `select count(*) n,coalesce(sum(case when counted_cash is not null then counted_cash-cash-float_cash+cash_out end),0) d,coalesce(sum(cash+transfer+card+other),0) s from cash_closes where branch_id=? and close_date=?`,
      B, d,
    );
    const ex = await one(env, `select count(*) n,coalesce(sum(amount),0) s,coalesce(sum(case when paid_from='drawer' then amount end),0) dr from expenses where branch_id=? and exp_date=?`, B, d);
    const rm = await one(env, 'select count(*) n,coalesce(sum(amount),0) s from remits where branch_id=? and remit_date=?', B, d);
    const co = await one(
      env,
      `select coalesce(sum(case when kind='owner' then amount end),0) ow,coalesce(sum(case when kind='bank' then amount end),0) bk,coalesce(sum(case when kind='advance' then amount end),0) adv,coalesce(sum(case when kind='other' then amount end),0) oth from cash_outs where branch_id=? and out_date=?`,
      B, d,
    );
    const req = await one(env, `select count(*) n,coalesce(sum(amount),0) s from exp_requests where branch_id=? and status='pending'`, B);
    const nInsp = (
      await one(
        env,
        `select count(*) n from bills bi where branch_id=? and status<>'void' and bill_at>=? and bill_at<? and exists (select 1 from json_each(bi.items) it where json_extract(it.value,'$[0]')='ค่าตรวจสภาพ')`,
        B, t0, t1,
      )
    ).n;
    const old = await one(
      env,
      `select count(distinct p.bill_id) n,coalesce(sum(p.amount),0) s from payments p join bills bi on bi.id=p.bill_id where p.branch_id=? and p.paid_at>=? and p.paid_at<? and p.kind='pay' and p.verified=1 and p.rejected=0 and bi.bill_at<?`,
      B, t0, t1, t0,
    );
    const q = await one(env, `select coalesce(sum(status='pass'),0) p,coalesce(sum(status='fail'),0) f from insp_queue where branch_id=? and created_at>=? and created_at<?`, B, t0, t1);
    const late = (
      await env.DB.prepare(
        `select bi.bill_at,j.status,j.submitted_at,j.plate_at from bills bi left join dlt_jobs j on j.bill_id=bi.id where bi.branch_id=? and bi.status<>'void' and bi.bill_at>=?
        and exists (select 1 from json_each(bi.items) it where json_extract(it.value,'$[0]') in (select value from json_each(?))) and coalesce(j.status,'received')<>'done'`,
      )
        .bind(B, a400, vItems)
        .all<{ bill_at: string; status: string | null; submitted_at: string | null; plate_at: string | null }>()
    ).results.filter((x) => {
      const s = x.status || 'received';
      const f = s === 'received' ? x.bill_at : s === 'submitted' ? x.submitted_at || x.bill_at : x.plate_at || x.bill_at;
      return Date.now() - new Date(f).getTime() > (s === 'received' ? lr : s === 'submitted' ? ls : lp) * 864e5;
    }).length;
    const recv = pay.cash + pay.tr + pay.card + pay.oth;
    txt +=
      `\n\n🏢 ${b.name}\n• รถเข้าวันนี้ ${car + moto} คัน (รถยนต์ ${car} / มอเตอร์ไซค์ ${moto})\n• บิลวันนี้ ${bill.n} ใบ ยอด ${money(bill.s)} บาท` +
      `\n• รับเงิน (ตรวจแล้ว): สด ${money(pay.cash)} / โอน ${money(pay.tr)}` +
      (pay.card ? ` / บัตร ${money(pay.card)}` : '') +
      (pay.oth ? ` / อื่นๆ ${money(pay.oth)}` : '') +
      `\n• รวมรับ ${money(recv)} บาท` +
      (ref.n > 0 ? ` (หักคืนเงินแล้ว ${money(ref.s)} บาท ${ref.n} รายการ)` : '') +
      (old.n > 0 ? `\n• รับชำระบิลวันก่อน ${old.n} ใบ ${money(old.s)} บาท (รวมในยอดรับแล้ว)` : '') +
      (pend.n > 0 ? `\n• ⏳ เงินโอนรอตรวจ ${pend.n} รายการ ${money(pend.s)} บาท (ยังไม่นับในยอดรับ)` : '') +
      (pendAll.n > pend.n ? `\n• ⏳ เงินโอนค้างตรวจจากวันก่อน ${pendAll.n - pend.n} รายการ ${money(pendAll.s - pend.s)} บาท` : '') +
      `\n• ยอดค้างชำระทั้งหมด ${money(debt)} บาท` +
      (ex.n > 0 ? `\n• รายจ่ายร้าน ${ex.n} รายการ ${money(ex.s)} บาท` + (ex.dr > 0 ? ` (จ่ายจากลิ้นชัก ${money(ex.dr)})` : '') : '') +
      (rm.n > 0 ? `\n• เงินนำส่ง ${rm.n} รายการ ${money(rm.s)} บาท` : '') +
      (co.ow > 0 ? `\n• เจ้าของเก็บเงินสด ${money(co.ow)} บาท` : '') +
      (co.bk > 0 ? `\n• นำเงินสดฝากธนาคาร ${money(co.bk)} บาท` : '') +
      (co.adv > 0 ? `\n• พนักงานเบิกล่วงหน้า ${money(co.adv)} บาท` : '') +
      (co.oth > 0 ? `\n• นำเงินสดออกอื่นๆ ${money(co.oth)} บาท` : '') +
      (req.n > 0 ? `\n• 📝 คำขอเบิกรออนุมัติ ${req.n} รายการ ${money(req.s)} บาท` : '') +
      '\n• ปิดยอด: ' +
      (nStaff === 0 && cl.n === 0
        ? 'ไม่มีการรับเงิน'
        : cl.n === 0
          ? '⚠️ ยังไม่ปิดยอด'
          : cl.n < nStaff
            ? `⚠️ ปิดแล้ว ${cl.n}/${nStaff} คน`
            : 'ปิดแล้ว') +
      (cl.n > 0 && cl.d < 0 ? ` (เงินสดขาด ${money(-cl.d)})` : cl.n > 0 && cl.d > 0 ? ` (เงินสดเกิน ${money(cl.d)})` : cl.n > 0 ? ' (เงินสดตรง)' : '') +
      (cl.n > 0 && Math.abs(cl.s - recv) > 0.004
        ? `\n• ⚠️ ยอดเปลี่ยนหลังปิดยอด (ตอนปิด ${money(cl.s)} / ตอนนี้ ${money(recv)}) กรุณาตรวจในหน้าปิดยอด`
        : '') +
      (nInsp + q.p + q.f > 0 ? `\n• ตรวจสภาพ ${nInsp} คัน` + (q.p + q.f > 0 ? ` (ลงผลในคิว: ผ่าน ${q.p} / ไม่ผ่าน ${q.f})` : '') : '') +
      (late > 0 ? `\n• ⚠️ งานขนส่งเกินกำหนด ${late} งาน` : '');
  }

  const n7 = await one(env, 'select coalesce(sum(tax_exp between ?1 and ?2),0) tax,coalesce(sum(prb_exp between ?1 and ?2),0) prb from vehicles', addDays(d, 1), addDays(d, 7));
  return txt + `\n\n📅 อีก 7 วันข้างหน้า: ภาษีหมด ${n7.tax} คัน · พ.ร.บ.หมด ${n7.prb} คัน`;
}

export async function sendDaily(env: Env, day?: string): Promise<number> {
  const tos = (await getS(env, 'line_to')).split(/\s*,\s*/).filter(Boolean);
  if (!(await getS(env, 'line_token')) || !tos.length) fail('ยังไม่ได้ใส่ Channel access token หรือ User ID ในหน้าตั้งค่า');
  const msg = (await dailyText(env, day)).slice(0, 4900);
  const errs: string[] = [];
  for (const u of tos) {
    const e = await lineSend(env, u, msg);
    if (e) errs.push(u.slice(0, 6) + '…: ' + e);
  }
  if (errs.length) fail('LINE ไม่รับข้อความ: ' + errs.join(' · ').replace(/"/g, '').slice(0, 300));
  return tos.length;
}

export async function sendReminders(env: Env, day?: string): Promise<number> {
  const d = day || bkkDate();
  const st = JSON.parse((await one(env, `select value from app_settings where key='main'`) || {}).value || '{}');
  const dd = (Array.isArray(st.line_days) && st.line_days.length ? st.line_days : [30, 7]).map(Number);
  let n = 0;
  const rows = (
    await env.DB.prepare(
      `select v.id,v.plate,v.province,c.first_name,c.line_user_id,v.tax_exp,v.prb_exp,v.ins_exp from vehicles v join customers c on c.id=v.customer_id where c.line_user_id is not null`,
    ).all<{
      id: number;
      plate: string;
      province: string;
      first_name: string;
      line_user_id: string;
      tax_exp: string | null;
      prb_exp: string | null;
      ins_exp: string | null;
    }>()
  ).results;
  for (const r of rows) {
    for (const [kind, exp] of [
      ['tax', r.tax_exp],
      ['prb', r.prb_exp],
      ['ins', r.ins_exp],
    ] as const) {
      if (!exp) continue;
      const left = Math.round((new Date(exp).getTime() - new Date(d).getTime()) / 864e5);
      if (!dd.includes(left)) continue;
      if (await one(env, 'select 1 from line_reminders where vehicle_id=? and kind=? and exp_date=? and days=?', r.id, kind, exp, left)) {
        continue;
      }
      const br =
        (await one<{ name?: string; phone?: string }>(
          env,
          'select name,phone from branches where id=coalesce((select branch_id from bills where vehicle_id=? order by bill_at desc limit 1),(select min(id) from branches where active=1))',
          r.id,
        )) || {};
      const err = await lineSend(
        env,
        r.line_user_id,
        `เรียนคุณ${r.first_name}\n${kind === 'tax' ? 'ภาษีรถ' : kind === 'prb' ? 'พ.ร.บ. ของรถ' : 'ประกันภัยรถ'} ทะเบียน ${r.plate} ${r.province} จะหมดอายุวันที่ ${be(exp)} (อีก ${left} วัน)\nต่อได้ที่ ตรอ.${br.name || 'สยามเซอร์วิส'}${br.phone ? ' โทร ' + br.phone : ''} ขอบคุณครับ`,
      );
      if (err) {
        console.error('line_remind', r.id, kind, err);
        continue;
      }
      await env.DB.prepare('insert or ignore into line_reminders (vehicle_id,kind,exp_date,days) values (?,?,?,?)')
        .bind(r.id, kind, exp, left)
        .run();
      n++;
    }
  }
  return n;
}

// LINE webhook: /api/line-webhook (ตั้งใน LINE Developers > Messaging API > Webhook URL)
export async function lineWebhook(env: Env, req: Request): Promise<Response> {
  const body = await req.text();
  const secret = await getS(env, 'line_channel_secret');
  const sig = req.headers.get('x-line-signature') || '';
  if (!secret) return new Response('no secret', { status: 401 });

  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(body)))));
  if (mac.length !== sig.length || [...mac].reduce((d, c, i) => d | (c.charCodeAt(0) ^ sig.charCodeAt(i)), 0)) {
    return new Response('bad signature', { status: 401 });
  }

  const parsed = JSON.parse(body) as {
    events?: { type: string; source?: { type?: string; userId?: string }; message?: { type?: string; text?: string }; replyToken?: string }[];
  };
  for (const e of parsed.events || []) {
    const u = e.source && e.source.userId;
    if (!u || e.source?.type !== 'user') continue;
    try {
      await lineEvent(env, u, e.type, e.message && e.message.type === 'text' ? e.message.text ?? null : null, e.replyToken || null);
    } catch (x) {
      console.error('line_event', x);
    }
  }
  return new Response('ok');
}

async function lineEvent(env: Env, user: string, type: string, text: string | null, reply: string | null): Promise<unknown> {
  const linked = !!(await one(env, 'select 1 from customers where line_user_id=?', user));
  if (type === 'unfollow') {
    await env.DB.prepare('update customers set line_user_id=null,line_linked_at=null where line_user_id=?').bind(user).run();
    return;
  }
  if (type === 'follow') {
    return lineSend(
      env,
      user,
      'ขอบคุณที่เพิ่มเพื่อน ตรอ.สยามเซอร์วิส ครับ\nถ้าต้องการให้ร้านแจ้งเตือนก่อนภาษี / พ.ร.บ. หมดอายุ พิมพ์รหัส 6 หลักที่อยู่ใต้ QR บนใบเสร็จ ส่งมาในแชตนี้ได้เลยครับ',
      reply,
    );
  }
  if (type !== 'message') return;
  const t = String(text || '');
  if (['ไอดี', 'id', 'myid', 'userid'].includes(t.replace(/\s/g, '').toLowerCase())) {
    return lineSend(
      env,
      user,
      `User ID ของคุณคือ\n${user}\nคัดลอกไปใส่ในแอป › ตั้งค่าระบบ › ช่อง User ID (หลายคนคั่นด้วย ,)`,
      reply,
    );
  }
  const m = t.match(/(?:^|\D)(\d{6})(?:\D|$)/);
  const code = m && m[1];
  if (!code) {
    if (!linked) {
      await lineSend(env, user, 'พิมพ์รหัส 6 หลักจากใบเสร็จ เพื่อรับการแจ้งเตือนก่อนภาษี / พ.ร.บ. หมดอายุ ครับ', reply);
    }
    return;
  }
  const r = await env.DB.prepare(
    'update customers set line_user_id=?,line_linked_at=? where line_code=? and (line_user_id is null or line_user_id=?)',
  )
    .bind(user, new Date().toISOString(), code, user)
    .run();
  if (!r.meta.changes) {
    if (!linked) {
      await lineSend(env, user, `ไม่พบรหัส ${code} กรุณาตรวจรหัสบนใบเสร็จอีกครั้ง หรือโทรสอบถามร้านครับ`, reply);
    }
    return;
  }
  const cars = await env.DB.prepare(
    `select group_concat(v.plate||' '||v.province,', ') c from vehicles v join customers c on c.id=v.customer_id where c.line_code=?`,
  )
    .bind(code)
    .first<string>('c');
  await lineSend(
    env,
    user,
    '✅ ผูกบัญชีเรียบร้อย ร้านจะแจ้งเตือนก่อนภาษี / พ.ร.บ. หมดอายุ' +
      (cars ? '\nรถของคุณ: ' + cars : '') +
      '\n(อย่าบล็อกหรือลบเพื่อน ไม่อย่างนั้นจะไม่ได้รับข้อความ)',
    reply,
  );
}

// ---------- SMS ----------
async function sms(env: Env, method: string, path: string, form?: string): Promise<{ status: number; body: string }> {
  const k = await getS(env, 'sms_api_key');
  const s = await getS(env, 'sms_api_secret');
  if (!k || !s) fail('ยังไม่ได้ใส่ API Key / Secret ของ SMS ในหน้าตั้งค่า');
  try {
    const r = await fetch('https://api-v2.thaibulksms.com' + path, {
      method,
      headers: {
        authorization: 'Basic ' + btoa(k + ':' + s),
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        accept: 'application/json',
      },
      body: form || undefined,
    });
    return { status: r.status, body: await r.text() };
  } catch (e) {
    return { status: 0, body: String((e as Error)?.message || e) };
  }
}

function smsErr(st: number, bd: string): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let j: any = null;
  try {
    j = JSON.parse(bd);
  } catch {
    // ignore
  }
  const m = (j && ((j.error && (j.error.description || j.error.name)) || j.message || j.error)) || String(bd).slice(0, 200);
  return st === 401 || st === 403
    ? `API Key / Secret ไม่ถูกต้อง (${m || ''})`
    : st === 0
      ? 'เชื่อมต่อ ThaiBulkSMS ไม่ได้: ' + (m || '')
      : m || 'HTTP ' + st;
}

// ---------- งานตั้งเวลา: รันจาก Worker scheduled() ทุก 10 นาที (หรือเรียก /api/cron) ----------
function eqConst(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function runCron(env: Env): Promise<{ ok: boolean; at: string; done: string[] }> {
  const nowB = new Date(Date.now() + 7 * 36e5);
  const hm = nowB.toISOString().slice(11, 16);
  const today = nowB.toISOString().slice(0, 10);
  const done: string[] = [];

  const isDue = async (name: string, at: string): Promise<boolean> => hm >= at && (await getS(env, 'last_' + name)) !== today;
  const markDone = (name: string) =>
    env.DB.prepare(`insert into secrets (name,value) values (?,?) on conflict(name) do update set value=excluded.value`)
      .bind('last_' + name, today)
      .run();

  try {
    await env.DB.prepare(`delete from changes where at < datetime('now','-7 days')`).run();
  } catch (e) {
    console.error('cron prune_changes', e);
  }

  // บันทึกว่าทำแล้วเฉพาะเมื่อสำเร็จ เพื่อให้รอบถัดไป (10 นาที) ลองใหม่ได้ถ้าเกิดข้อผิดพลาดชั่วคราว
  if (await isDue('backup', '02:00')) {
    try {
      const { makeBackup } = await import('../routes/rpc_misc.ts');
      await makeBackup(env, 'auto');
      await markDone('backup');
      done.push('backup');
    } catch (e) {
      console.error('cron backup', e);
      done.push('backup:' + (e as Error).message);
    }
  }
  const dAt = (await getS(env, 'sched_daily')) || '20:00';
  if (await isDue('daily', dAt)) {
    try {
      await sendDaily(env, dAt < '12:00' ? addDays(today, -1) : today);
      await markDone('daily');
      done.push('daily');
    } catch (e) {
      console.error('cron daily', e);
      done.push('daily:' + (e as Error).message);
    }
  }
  const rAt = (await getS(env, 'sched_remind')) || '09:00';
  if (await isDue('remind', rAt)) {
    try {
      const n = await sendReminders(env, today);
      await markDone('remind');
      done.push('remind:' + n);
    } catch (e) {
      console.error('cron remind', e);
      done.push('remind:' + (e as Error).message);
    }
  }
  return { ok: true, at: hm, done };
}

export async function cron(env: Env, req: Request): Promise<Response> {
  const key = await getS(env, 'cron_key');
  if (!key || !eqConst(req.headers.get('x-cron-key') || '', key)) return new Response('forbidden', { status: 403 });
  return new Response(JSON.stringify(await runCron(env)), { headers: { 'content-type': 'application/json' } });
}

const owner = (u: AuthUser): void => {
  if (u.role !== 'owner') fail('เฉพาะเจ้าของร้านเท่านั้น', 403);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const NOTIFY: Record<string, (env: Env, u: AuthUser, args: any) => Promise<unknown>> = {
  async line_preview(env, u) {
    owner(u);
    return dailyText(env);
  },
  async line_test(env, u) {
    owner(u);
    return sendDaily(env);
  },
  async sms_credit(env) {
    const { status, body } = await sms(env, 'GET', '/credit');
    if (status < 200 || status > 299) return { ok: false, error: smsErr(status, body) };
    let j: unknown;
    try {
      j = JSON.parse(body);
    } catch {
      j = body;
    }
    return { ok: true, credit: j };
  },
  async sms_send(env, u, { p_items }) {
    if (!Array.isArray(p_items) || !p_items.length) fail('ไม่มีรายการที่จะส่ง');
    if (p_items.length > 100) fail('ส่งได้ครั้งละไม่เกิน 100 รายการ');
    const st = JSON.parse((await one(env, `select value from app_settings where key='main'`) || {}).value || '{}');
    const snd = String(st.sms_sender || '').trim();
    const frc = st.sms_force || 'standard';
    if (!snd) fail('ยังไม่ได้ตั้งชื่อผู้ส่ง (Sender name) ในหน้าตั้งค่าระบบ');

    let ok = 0;
    let bad = 0;
    let rem: unknown = null;
    const res: unknown[] = [];
    const logRow = (br: number | null, it: Record<string, unknown>, num: string, msg: string, okv: boolean, credit: number | null, detail: string | null) =>
      env.DB.prepare('insert into sms_sent (branch_id,vehicle_id,kind,msisdn,message,ok,credit,detail,by_name) values (?,?,?,?,?,?,?,?,?)')
        .bind(br, it.vehicle_id || null, it.kind || 'other', num, msg, okv ? 1 : 0, credit, detail, u.name)
        .run();

    for (const it of p_items) {
      const rawNum = String(it.to || '').replace(/\D/g, '');
      const msg = String(it.message || '').trim().slice(0, 670);
      const br = it.branch_id ? +it.branch_id : u.branch;
      if (br != null && !canSee(u, br)) fail('ไม่มีสิทธิ์ส่ง SMS ในนามสาขานี้');
      const num = /^0[689]\d{8}$/.test(rawNum) ? '+66' + rawNum.slice(1) : /^66[689]\d{8}$/.test(rawNum) ? '+' + rawNum : null;
      if (!num || !msg) {
        const e = !msg ? 'ไม่มีข้อความ' : 'เบอร์มือถือไม่ถูกต้อง';
        bad++;
        await logRow(br, it, it.to || '', msg, false, null, e);
        res.push({ to: it.to, vehicle_id: it.vehicle_id, ok: false, error: e });
        continue;
      }
      const r = await sms(env, 'POST', '/sms', new URLSearchParams({ msisdn: num, message: msg, sender: snd, force: frc }).toString());
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let j: any = null;
      try {
        j = JSON.parse(r.body);
      } catch {
        // ignore
      }
      if (r.status >= 200 && r.status < 300) {
        ok++;
        rem = j && j.remaining_credit != null ? j.remaining_credit : rem;
        await logRow(
          br,
          it,
          num,
          msg,
          true,
          j && j.total_use_credit != null ? +j.total_use_credit : null,
          (j && j.phone_number_list && j.phone_number_list[0] && j.phone_number_list[0].message_id) || null,
        );
        res.push({ to: it.to, vehicle_id: it.vehicle_id, ok: true });
      } else {
        const e = smsErr(r.status, r.body);
        bad++;
        await logRow(br, it, num, msg, false, null, e);
        res.push({ to: it.to, vehicle_id: it.vehicle_id, ok: false, error: e });
        if ([0, 401, 403].includes(r.status)) break;
      }
    }
    return { sent: ok, failed: bad, remaining: rem, results: res };
  },
};
