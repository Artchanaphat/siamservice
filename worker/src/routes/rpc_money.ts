// เงิน: ภาพรวมเจ้าของ / รายละเอียด / สรุปรายเดือน / รับทราบปิดยอด / อนุมัติขอเบิก
import type { AuthUser, Env } from '../env.ts';
import { canSee, fail, isMgr, now } from '../lib/auth.ts';
import type { Row } from '../lib/db.ts';
import { bkkDate, dayRange, drawerOut, log } from '../lib/hooks.ts';
import { money } from './rpc_bills.ts';

const CASH = `instr(M,'สด')>0`;
const TR = `instr(M,'สด')=0 and instr(M,'โอน')>0`;
const CARD = `instr(M,'สด')=0 and instr(M,'โอน')=0 and instr(M,'บัตร')>0`;
const OTH = `instr(M,'สด')=0 and instr(M,'โอน')=0 and instr(M,'บัตร')=0`;
const m = (s: string, col: string): string => s.replace(/M/g, col);
const PASS = `(select coalesce(sum(json_extract(it.value,'$[1]')),0) from json_each(bi.items) it where json_extract(it.value,'$[0]') in (select value from json_each(?)))`;
const HAS_ITEM = (n: string): string => `exists (select 1 from json_each(bi.items) it where json_extract(it.value,'$[0]')=${n})`;
const ago = (d: number): string => new Date(Date.now() - d * 864e5).toISOString();
const addDays = (d: string, n: number): string => {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const one = <T = any>(env: Env, sql: string, ...a: unknown[]): Promise<T | null> =>
  env.DB.prepare(sql).bind(...a).first<T>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const all = async <T = any>(env: Env, sql: string, ...a: unknown[]): Promise<T[]> =>
  (await env.DB.prepare(sql).bind(...a).all<T>()).results;
const owner = (u: AuthUser): void => {
  if (u.role !== 'owner') fail('ใช้ได้เฉพาะเจ้าของร้าน', 403);
};
// รายงานที่ฝ่ายบัญชีเปิดดูได้ด้วย (อ่านอย่างเดียว)
const viewer = (u: AuthUser): void => {
  if (u.role !== 'owner' && u.role !== 'acct') fail('ใช้ได้เฉพาะเจ้าของร้านหรือฝ่ายบัญชี', 403);
};
const isDay = (d: unknown): boolean => /^\d{4}-\d{2}-\d{2}$/.test(String(d)) && !Number.isNaN(Date.parse(String(d)));
const pj = (a: unknown): string => JSON.stringify(Array.isArray(a) ? a : []);

async function monthPart(env: Env, br: number, from: string, to: string, pass: unknown) {
  const [t0] = dayRange(from);
  const [, t1] = dayRange(to);
  const [r, expense, recv] = await Promise.all([
    one(
      env,
      `select count(*) bills,count(distinct coalesce(json_extract(bi.snapshot,'$.plate'),'')||'|'||coalesce(json_extract(bi.snapshot,'$.prov'),'')) cars,
      coalesce(sum(bi.total-bi.refund_total),0) total,coalesce(sum(${PASS}),0) pass from bills bi where bi.branch_id=? and bi.status<>'void' and bi.bill_at>=? and bi.bill_at<?`,
      pj(pass),
      br,
      t0,
      t1,
    ),
    one(env, 'select coalesce(sum(amount),0) s from expenses where branch_id=? and exp_date between ? and ?', br, from, to).then(
      (x) => x.s,
    ),
    one(
      env,
      `select coalesce(sum(case when kind='refund' then -amount else amount end),0) s from payments where branch_id=? and rejected=0 and (verified=1 or kind='refund') and paid_at>=? and paid_at<?`,
      br,
      t0,
      t1,
    ).then((x) => x.s),
  ]);
  return { ...r, expense, recv };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const MONEY: Record<string, (env: Env, u: AuthUser, args: any) => Promise<unknown>> = {
  async ack_close(env, u, { p_branch, p_day, p_note }) {
    owner(u);
    await env.DB.prepare(
      `insert into close_acks (branch_id,close_date,ack_by,ack_note,ack_at) values (?,?,?,?,?) on conflict(branch_id,close_date) do update set ack_by=excluded.ack_by,ack_note=excluded.ack_note,ack_at=excluded.ack_at`,
    )
      .bind(p_branch, p_day, u.name, p_note || '', now())
      .run();
    await log(env, u, 'close_acks', 'insert', null, { branch_id: p_branch, close_date: p_day, ack_note: p_note || '' });
    return { ok: true };
  },

  async decide_exp_request(env, u, { p_id, p_approve, p_paid_from = 'drawer', p_drawer = '', p_note = '' }) {
    const r = await one<Row>(env, 'select * from exp_requests where id=?', p_id);
    if (!r) fail('ไม่พบคำขอเบิก');
    if (!isMgr(u) || !canSee(u, r.branch_id as number)) fail('อนุมัติได้เฉพาะเจ้าของร้าน/หัวหน้าสาขา', 403);
    if (r.status !== 'pending') fail('คำขอนี้ถูกพิจารณาไปแล้ว');
    if (u.role === 'head' && r.req_uid === u.uid) fail('หัวหน้าสาขาอนุมัติคำขอของตัวเองไม่ได้ ให้เจ้าของร้านอนุมัติ');
    if (p_approve && !['drawer', 'bank', 'owner'].includes(p_paid_from || '')) fail('กรุณาเลือกว่าจ่ายด้วยอะไร');

    const at = now();
    const st: D1PreparedStatement[] = [];
    if (p_approve) {
      st.push(
        env.DB.prepare(
          `insert into expenses (branch_id,exp_date,category,amount,note,by_name,paid_from,drawer_staff,photo) values (?,?,?,?,?,?,?,?,?)`,
        ).bind(
          r.branch_id,
          bkkDate(),
          r.category,
          r.amount,
          (String(r.note || '') + (r.req_by ? ` (ขอเบิกโดย ${r.req_by})` : '')).trim(),
          u.name,
          p_paid_from,
          p_paid_from === 'drawer' ? p_drawer || u.name : '',
          r.photo,
        ),
      );
    }
    st.push(
      env.DB.prepare(
        `update exp_requests set status=case when status='pending' then ? else 'x' end,decided_by=?,decided_at=?,decide_note=?,expense_id=${p_approve ? '(select max(id) from expenses)' : 'null'} where id=?`,
      ).bind(p_approve ? 'approved' : 'rejected', u.name, at, p_note || '', p_id),
    );
    try {
      await env.DB.batch(st);
    } catch (e) {
      if (/CHECK/.test(String((e as Error)?.message || e))) fail('คำขอนี้ถูกพิจารณาไปแล้ว');
      throw e;
    }
    const n = (await one<Row>(env, 'select * from exp_requests where id=?', p_id))!;
    await log(env, u, 'exp_requests', 'update', r, n);
    if (n.expense_id) await log(env, u, 'expenses', 'insert', null, await one<Row>(env, 'select * from expenses where id=?', n.expense_id));
    return { status: n.status, expense_id: n.expense_id };
  },

  async monthly_stats(env, u, { p_from, p_pass }) {
    const [t0] = dayRange(p_from);
    const brw = u.role === 'owner' ? '' : ' and bi.branch_id=' + Number(u.branch);
    const erw = u.role === 'owner' ? '' : ' and branch_id=' + Number(u.branch);
    const bm = await all(
      env,
      `select bi.branch_id,strftime('%Y-%m',bi.bill_at,'+7 hours') ym,count(*) bills,count(distinct coalesce(json_extract(bi.snapshot,'$.plate'),'')||'|'||coalesce(json_extract(bi.snapshot,'$.prov'),'')) cars,
      sum(bi.total-bi.refund_total) total,sum(${PASS}) passthru from bills bi where bi.status<>'void' and bi.bill_at>=?${brw} group by 1,2`,
      pj(p_pass),
      t0,
    );
    const em = await all(
      env,
      `select branch_id,substr(exp_date,1,7) ym,sum(amount) expense from expenses where exp_date>=?${erw} group by 1,2`,
      p_from,
    );
    const k = (x: { branch_id: number; ym: string }) => x.branch_id + '|' + x.ym;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const M = new Map<string, any>();
    for (const x of bm) M.set(k(x), { ...x, expense: 0 });
    for (const x of em) {
      const o = M.get(k(x));
      if (o) o.expense = x.expense;
      else M.set(k(x), { branch_id: x.branch_id, ym: x.ym, bills: 0, cars: 0, total: 0, passthru: 0, expense: x.expense });
    }
    return [...M.values()].sort((a, z) => a.ym.localeCompare(z.ym) || a.branch_id - z.branch_id);
  },

  // รายงานรายวัน / รายเดือน / รายปี: นิยามยอดเดียวกับ monthPart ที่หน้าตรวจเงินใช้
  async money_report(env, u, { p_unit, p_from, p_to, p_branch, p_pass }) {
    viewer(u);
    const len = ({ day: 10, month: 7, year: 4 } as Record<string, number>)[p_unit];
    if (!len || !isDay(p_from) || !isDay(p_to)) fail('ช่วงเวลาของรายงานไม่ถูกต้อง');
    const [t0] = dayRange(p_from);
    const [, t1] = dayRange(p_to);
    const br = p_branch == null ? null : +p_branch;
    const [bills, exps, first] = await Promise.all([
      all(
        env,
        `select substr(date(bi.bill_at,'+7 hours'),1,${len}) k,count(*) bills,sum(bi.total-bi.refund_total) total,sum(${PASS}) pass
        from bills bi where bi.branch_id in (select id from branches where ? is null or id=?) and bi.status<>'void' and bi.bill_at>=? and bi.bill_at<? group by 1`,
        pj(p_pass), br, br, t0, t1,
      ),
      all(
        env,
        `select substr(exp_date,1,${len}) k,sum(amount) expense from expenses where branch_id in (select id from branches where ? is null or id=?) and exp_date between ? and ? group by 1`,
        br, br, p_from, p_to,
      ),
      one(
        env,
        `select min(d) d from (select date(min(bill_at),'+7 hours') d from bills where status<>'void' union all select min(exp_date) from expenses)`,
      ),
    ]);
    const rows = new Map<string, { k: string; bills: number; total: number; pass: number; expense: number }>();
    for (const b of bills) rows.set(b.k, { ...b, expense: 0 });
    for (const e of exps) rows.set(e.k, { ...(rows.get(e.k) ?? { k: e.k, bills: 0, total: 0, pass: 0 }), expense: e.expense });
    return { first: first?.d ?? null, rows: [...rows.values()].sort((a, z) => a.k.localeCompare(z.k)) };
  },

  // รายจ่ายแยกหมวด เทียบช่วงก่อน + รายการทีละรายการ (ไม่ส่งรูปมาด้วย)
  async expense_breakdown(env, u, { p_from, p_to, p_pfrom, p_pto, p_branch }) {
    viewer(u);
    const hasPrev = p_pfrom != null && p_pto != null;
    if (![p_from, p_to, ...(hasPrev ? [p_pfrom, p_pto] : [])].every(isDay)) fail('ช่วงเวลาไม่ถูกต้อง');
    const br = p_branch == null ? null : +p_branch;
    const where = `branch_id in (select id from branches where ? is null or id=?) and exp_date between ? and ?`;
    const sum = (a: string, z: string) =>
      all<{ category: string; amt: number; n: number }>(
        env,
        `select category,sum(amount) amt,count(*) n from expenses where ${where} group by category`,
        br, br, a, z,
      );
    const [cur, prev, items] = await Promise.all([
      sum(p_from, p_to),
      hasPrev ? sum(p_pfrom, p_pto) : Promise.resolve([]),
      all(
        env,
        `select e.id,e.exp_date,e.category,e.amount,e.note,e.by_name,e.paid_from,e.drawer_staff,e.vendor,e.receipt_no,e.wht_rate,e.wht_amount,br.name br,length(e.photo)>0 has_photo
        from expenses e join branches br on br.id=e.branch_id where e.branch_id in (select id from branches where ? is null or id=?) and e.exp_date between ? and ? order by e.exp_date desc,e.id desc limit 1001`,
        br, br, p_from, p_to,
      ),
    ]);
    const cats = new Map<string, { category: string; amt: number; n: number; prev: number; prev_n: number }>();
    for (const c of cur) cats.set(c.category, { ...c, prev: 0, prev_n: 0 });
    for (const c of prev) {
      const x = cats.get(c.category) ?? { category: c.category, amt: 0, n: 0, prev: 0, prev_n: 0 };
      cats.set(c.category, { ...x, prev: c.amt, prev_n: c.n });
    }
    return {
      cats: [...cats.values()].sort((a, z) => z.amt - a.amt || z.prev - a.prev),
      has_prev: hasPrev,
      items: items.slice(0, 1000).map((x) => ({ ...x, has_photo: !!x.has_photo })),
      more: items.length > 1000,
    };
  },

  // เบี้ย พ.ร.บ./ประกันของแต่ละบิล พร้อมชื่อบริษัท (หน้าเว็บคิดค่าคอมตามอัตราในตั้งค่า)
  async ins_commission(env, u, { p_from, p_to, p_branch }) {
    viewer(u);
    if (!isDay(p_from) || !isDay(p_to)) fail('ช่วงเวลาไม่ถูกต้อง');
    const [t0] = dayRange(p_from);
    const [, t1] = dayRange(p_to);
    const br = p_branch == null ? null : +p_branch;
    const amt = (label: string) =>
      `(select coalesce(sum(json_extract(it.value,'$[1]')),0) from json_each(bi.items) it where json_extract(it.value,'$[0]')='${label}')`;
    const rows = await all(
      env,
      `select * from (select bi.id,bi.bill_no no,br.name br,bi.bill_at at,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,
      trim(coalesce(nullif(json_extract(bi.snapshot,'$.prbCo'),''),v.prb_company,'')) prb_co,${amt('พ.ร.บ.')} prb,
      trim(coalesce(nullif(json_extract(bi.snapshot,'$.insCo'),''),v.ins_company,'')) ins_co,${amt('ประกันภาคสมัครใจ')} ins
      from bills bi join branches br on br.id=bi.branch_id left join vehicles v on v.id=bi.vehicle_id
      where bi.branch_id in (select id from branches where ? is null or id=?) and bi.status<>'void' and bi.bill_at>=? and bi.bill_at<?)
      where prb>0 or ins>0 order by at limit 5001`,
      br, br, t0, t1,
    );
    return { rows: rows.slice(0, 5000), more: rows.length > 5000 };
  },

  // หน้าบัญชี: กำไรขาดทุน เงินเข้าออก/คงเหลือ ยอดค้างนำส่ง ลูกหนี้ ตรวจยอดรายวัน และสมุดรายการให้นักบัญชี
  // p_ledger=false: ไม่ส่งสมุดรายการ (หน้าจอไม่ใช้ ขอแยกตอนกดดาวน์โหลด) ข้อมูลจะเล็กและเร็วขึ้น
  async books(env, u, { p_from, p_to, p_pfrom, p_pto, p_branch, p_pass, p_ledger }) {
    viewer(u);
    if (![p_from, p_to, p_pfrom, p_pto].every(isDay) || p_from > p_to) fail('ช่วงเวลาไม่ถูกต้อง');
    const [t0] = dayRange(p_from);
    const [, t1] = dayRange(p_to);
    const [pt0] = dayRange(p_pfrom);
    const [, pt1] = dayRange(p_pto);
    const br = p_branch == null ? null : +p_branch;
    const pass = pj(Array.isArray(p_pass) ? p_pass : []);
    const stRow = await one<{ value?: string }>(env, `select value from app_settings where key='main'`);
    const st = JSON.parse((stRow || {}).value || '{}');
    const rawOpenDate = st.books?.open_date;
    const openDate = isDay(rawOpenDate) ? String(rawOpenDate) : null;
    const openUtc = openDate ? dayRange(openDate)[0] : null;
    const rawLockedUntil = st.books?.locked_until;
    const lockedUntil =
      typeof rawLockedUntil === 'string' && /^\d{4}-\d{2}$/.test(rawLockedUntil) ? rawLockedUntil : null;
    const BR = `branch_id in (select id from branches where ? is null or id=?)`;
    const BBR = `bi.${BR}`;
    const IT = `json_extract(it.value,'$[0]')`;
    const IA = `json_extract(it.value,'$[1]')`;
    const PD = `left join (select bill_id,sum(case when kind='refund' then -amount when verified=1 and rejected=0 then amount else 0 end) paid from payments where paid_at<? group by bill_id) p on p.bill_id=bi.id`;
    const PAYOK = `(kind='refund' or (verified=1 and rejected=0))`;
    const itemsOf = (a: string, z: string) =>
      all(env, `select ${IT} label,sum(${IA}) amt from bills bi,json_each(bi.items) it where ${BBR} and bi.status<>'void' and bi.bill_at>=? and bi.bill_at<? and ${IA}>0 group by 1`, br, br, a, z);
    const billsOf = (a: string, z: string) =>
      one(env, `select count(*) n,coalesce(sum(discount),0) disc,coalesce(sum(refund_total),0) refund,coalesce(sum(total-refund_total),0) net from bills bi where ${BBR} and status<>'void' and bill_at>=? and bill_at<?`, br, br, a, z);
    const expOf = (a: string, z: string) =>
      all(env, `select category,sum(amount) amt,count(*) n from expenses where ${BR} and exp_date between ? and ? group by 1`, br, br, a, z);
    const [
      items, pitems, bills, pbills, exps, pexps, pays, pend, expPaid, remits, outs, cashIns, passIn, passByCo, remitsByCo,
      debt, debtSum, sales, recv, closes, acks, ledger, brs,
    ] =
      await Promise.all([
        itemsOf(t0, t1),
        itemsOf(pt0, pt1),
        billsOf(t0, t1),
        billsOf(pt0, pt1),
        expOf(p_from, p_to),
        expOf(p_pfrom, p_pto),
        // ยอดสะสมถึงสิ้นงวด (upto, นับตั้งแต่ open_date ถ้าระบุ) และเฉพาะงวด (per) ใช้คิดทั้งเงินคงเหลือและเงินเข้าออก
        all(env, `select branch_id b,method,kind,sum(case when ? is null or paid_at>=? then amount else 0 end) upto,sum(case when paid_at>=? then amount else 0 end) per from payments where ${BR} and ${PAYOK} and paid_at<? group by 1,2,3`, openUtc, openUtc, t0, br, br, t1),
        one(env, `select count(*) n,coalesce(sum(amount),0) amt from payments where ${BR} and kind='pay' and verified=0 and rejected=0 and paid_at<?`, br, br, t1),
        all(env, `select branch_id b,paid_from src,sum(case when ? is null or exp_date>=? then amount else 0 end) upto,sum(case when exp_date>=? then amount else 0 end) per from expenses where ${BR} and exp_date<=? group by 1,2`, openDate, openDate, p_from, br, br, p_to),
        all(env, `select branch_id b,kind,method src,sum(case when ? is null or remit_date>=? then amount else 0 end) upto,sum(case when remit_date>=? then amount else 0 end) per,sum(amount+coalesce(comm_deduct,0)) settleUp,sum(case when remit_date>=? then amount+coalesce(comm_deduct,0) else 0 end) settleIn from remits where ${BR} and remit_date<=? group by 1,2,3`, openDate, openDate, p_from, p_from, br, br, p_to),
        all(env, `select branch_id b,kind,paid_from src,sum(case when ? is null or out_date>=? then amount else 0 end) upto,sum(case when out_date>=? then amount else 0 end) per from cash_outs where ${BR} and out_date<=? group by 1,2,3`, openDate, openDate, p_from, br, br, p_to),
        all(env, `select branch_id b,kind,paid_to src,sum(case when ? is null or in_date>=? then amount else 0 end) upto,sum(case when in_date>=? then amount else 0 end) per from cash_ins where ${BR} and in_date<=? group by 1,2,3`, openDate, openDate, p_from, br, br, p_to),
        all(env, `select bi.branch_id b,${IT} label,sum(${IA}) upto,sum(case when bi.bill_at>=? then ${IA} else 0 end) per from bills bi,json_each(bi.items) it
          where ${BBR} and bi.status<>'void' and bi.bill_at<? and ${IT} in (select value from json_each(?)) group by 1,2`, t0, br, br, t1, pass),
        all(env, `select bi.branch_id b,case when ${IT}='พ.ร.บ.' then 'prb' else 'ins' end kind,
          coalesce(nullif(trim(case when ${IT}='พ.ร.บ.'
            then coalesce(nullif(trim(coalesce(json_extract(bi.snapshot,'$.prbCo'),'')),''),v.prb_company,'')
            else coalesce(nullif(trim(coalesce(json_extract(bi.snapshot,'$.insCo'),'')),''),v.ins_company,'')
          end),''),'ไม่ระบุบริษัท') co,
          sum(${IA}) upto,sum(case when bi.bill_at>=? then ${IA} else 0 end) per
          from bills bi left join vehicles v on v.id=bi.vehicle_id,json_each(bi.items) it
          where ${BBR} and bi.status<>'void' and bi.bill_at<? and ${IT} in ('พ.ร.บ.','ประกันภาคสมัครใจ') and ${IA}>0 group by 1,2,3`, t0, br, br, t1),
        all(env, `select branch_id b,kind,coalesce(nullif(trim(payee),''),'ไม่ระบุบริษัท') co,
          sum(amount+coalesce(comm_deduct,0)) upto,sum(case when remit_date>=? then amount+coalesce(comm_deduct,0) else 0 end) per
          from remits where ${BR} and kind in ('prb','ins') and remit_date<=? group by 1,2,3`, p_from, br, br, p_to),
        all(env, `select bi.id,bi.bill_no no,bi.branch_id b,br.name br,bi.bill_at at,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,
          json_extract(bi.snapshot,'$.tel') tel,bi.total-bi.refund_total amt,coalesce(p.paid,0) paid from bills bi ${PD} join branches br on br.id=bi.branch_id
          where ${BBR} and bi.status<>'void' and bi.bill_at<? and bi.total-bi.refund_total-coalesce(p.paid,0)>0.004 order by bi.bill_at limit 300`, t1, br, br, t1),
        one(env, `select count(*) n,coalesce(sum(bi.total-bi.refund_total-coalesce(p.paid,0)),0) amt from bills bi ${PD}
          where ${BBR} and bi.status<>'void' and bi.bill_at<? and bi.total-bi.refund_total-coalesce(p.paid,0)>0.004`, t1, br, br, t1),
        all(env, `select date(bill_at,'+7 hours') d,branch_id b,count(*) n,sum(total-refund_total) amt from bills where ${BR} and status<>'void' and bill_at>=? and bill_at<? group by 1,2`, br, br, t0, t1),
        all(env, `select date(paid_at,'+7 hours') d,branch_id b,sum(case when kind='refund' then -amount else amount end) amt,count(distinct coalesce(nullif(by_name,''),'ไม่ระบุ')) ppl from payments where ${BR} and ${PAYOK} and paid_at>=? and paid_at<? group by 1,2`, br, br, t0, t1),
        all(env, `select close_date d,branch_id b,count(*) n,sum(cash+transfer+card+other) amt,sum(case when counted_cash is null then 0 else counted_cash-(cash+float_cash-cash_out) end) diff,
          sum(counted_cash is null) uncounted from cash_closes where ${BR} and close_date between ? and ? group by 1,2`, br, br, p_from, p_to),
        all(env, `select close_date d,branch_id b,ack_by from close_acks where ${BR} and close_date between ? and ?`, br, br, p_from, p_to),
        // สมุดรายการเงินเข้าออกของงวด (ส่งนักบัญชี)
        p_ledger === false ? Promise.resolve([]) : all(env, `select * from (
          select date(p.paid_at,'+7 hours') d,p.paid_at t,p.branch_id b,case when p.kind='refund' then 'คืนเงินลูกค้า' else 'รับเงินค่าบริการ' end type,coalesce(bi.bill_no,'') doc,
            trim(coalesce(json_extract(bi.snapshot,'$.plate'),'')||' '||coalesce(json_extract(bi.snapshot,'$.name'),'')) memo,
            case when p.kind='refund' then 0 else p.amount end inn,case when p.kind='refund' then p.amount else 0 end outt,p.method chan
            from payments p left join bills bi on bi.id=p.bill_id where p.${BR} and (p.kind='refund' or (p.verified=1 and p.rejected=0)) and p.paid_at>=? and p.paid_at<?
          union all select exp_date,created_at,branch_id,'รายจ่าย: '||category,'',note,0,amount,paid_from from expenses where ${BR} and exp_date between ? and ?
          union all select remit_date,created_at,branch_id,'นำส่ง: '||kind,'',trim(payee||' '||note),0,amount,method from remits where ${BR} and remit_date between ? and ?
          union all select out_date,created_at,branch_id,case when kind='bank' then 'นำฝากธนาคาร (ออกจากลิ้นชัก)' else 'นำเงินออก: '||kind end,'',trim(person||' '||note),0,amount,paid_from from cash_outs where ${BR} and out_date between ? and ?
          union all select out_date,created_at,branch_id,'นำฝากธนาคาร (เข้าบัญชีร้าน)','',trim(person||' '||note),amount,0,'bank' from cash_outs where ${BR} and kind='bank' and paid_from='drawer' and out_date between ? and ?
          union all select in_date,created_at,branch_id,'รับเงินอื่น: '||kind,'',trim(person||' '||note),amount,0,paid_to from cash_ins where ${BR} and in_date between ? and ?
        ) order by d,t limit 20001`, br, br, t0, t1, br, br, p_from, p_to, br, br, p_from, p_to, br, br, p_from, p_to, br, br, p_from, p_to, br, br, p_from, p_to),
        all(env, 'select id,name from branches order by id'),
      ]);
    return {
      items, pitems, bills, pbills, exps, pexps, pays, pend, expPaid, remits, outs, cashIns, passIn, passByCo, remitsByCo,
      debt, debtSum, sales, recv, closes, acks,
      ledger: ledger.slice(0, 20000), ledgerMore: ledger.length > 20000,
      open: st.books?.open ?? {},
      open_date: openDate || null,
      locked_until: lockedUntil || null,
      branches: brs,
    };
  },

  // รายการเงินที่ควรตรวจ: ยกเลิกบิล ส่วนลด คืนเงิน เงินสดนับไม่ตรง
  async money_alerts(env, u, { p_from, p_to, p_branch }) {
    viewer(u);
    if (!isDay(p_from) || !isDay(p_to)) fail('ช่วงเวลาไม่ถูกต้อง');
    const [t0] = dayRange(p_from);
    const [, t1] = dayRange(p_to);
    const br = p_branch == null ? null : +p_branch;
    const inBr = (c: string) => `${c} in (select id from branches where ? is null or id=?)`;
    const [voids, discounts, refunds, cash] = await Promise.all([
      all(
        env,
        `select bi.id,bi.bill_no no,br.name br,coalesce(bi.void_at,bi.bill_at) at,bi.bill_at,bi.total amt,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,
        coalesce(bi.void_reason,'') reason,coalesce(bi.void_by,'') who,coalesce(bi.void_approved_by,'') ok_by,
        coalesce((select sum(p.amount) from payments p where p.bill_id=bi.id and p.kind='refund'),0) refunded
        from bills bi join branches br on br.id=bi.branch_id where ${inBr('bi.branch_id')} and bi.status='void' and coalesce(bi.void_at,bi.bill_at)>=? and coalesce(bi.void_at,bi.bill_at)<?
        order by at desc limit 500`,
        br, br, t0, t1,
      ),
      all(
        env,
        `select bi.id,bi.bill_no no,br.name br,bi.bill_at at,bi.discount amt,bi.total+bi.discount gross,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,
        coalesce(s.full_name,'') who from bills bi join branches br on br.id=bi.branch_id left join staff s on s.user_id=bi.created_by
        where ${inBr('bi.branch_id')} and bi.status<>'void' and bi.discount>0 and bi.bill_at>=? and bi.bill_at<? order by bi.discount desc,bi.bill_at desc limit 500`,
        br, br, t0, t1,
      ),
      all(
        env,
        `select p.id,bi.id bill_id,bi.bill_no no,br.name br,p.paid_at at,p.amount amt,p.method how,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,
        coalesce(r.reason,p.note,'') reason,coalesce(r.requested_by,p.by_name,'') who,coalesce(r.decided_by,p.verified_by,'') ok_by
        from payments p join bills bi on bi.id=p.bill_id join branches br on br.id=p.branch_id left join bill_requests r on r.id=p.request_id
        where ${inBr('p.branch_id')} and p.kind='refund' and coalesce(r.kind,'refund')='refund' and p.paid_at>=? and p.paid_at<? order by p.paid_at desc limit 500`,
        br, br, t0, t1,
      ),
      all(
        env,
        `select c.id,br.name br,c.branch_id,c.close_date at,c.staff_name name,c.cash+c.float_cash-c.cash_out expected,c.counted_cash counted,
        round(c.counted_cash-(c.cash+c.float_cash-c.cash_out),2) amt,c.note reason,c.closed_by_name who,coalesce(a.ack_by,'') ok_by,coalesce(a.ack_note,'') ack_note
        from cash_closes c join branches br on br.id=c.branch_id left join close_acks a on a.branch_id=c.branch_id and a.close_date=c.close_date
        where ${inBr('c.branch_id')} and c.close_date between ? and ? and c.counted_cash is not null and abs(c.counted_cash-(c.cash+c.float_cash-c.cash_out))>=0.005
        order by c.close_date desc,abs(c.counted_cash-(c.cash+c.float_cash-c.cash_out)) desc limit 500`,
        br, br, p_from, p_to,
      ),
    ]);
    return { voids, discounts, refunds, cash };
  },

  async owner_overview(env, u, { p_day, p_pass }) {
    owner(u);
    const d: string = p_day;
    const [t0, t1] = dayRange(d);
    const m0 = d.slice(0, 8) + '01';
    const pm0 = addDays(m0, -1).slice(0, 8) + '01';
    const pmEnd = addDays(m0, -1);
    const off = (new Date(d).getTime() - new Date(m0).getTime()) / 864e5;
    const pm1 = addDays(pm0, off) < pmEnd ? addDays(pm0, off) : pmEnd;
    const a400 = ago(400);
    const a30 = ago(30);

    const [stRow, brs] = await Promise.all([
      one(env, `select value from app_settings where key='main'`),
      all<{ id: number; code: string; name: string }>(env, 'select id,code,name from branches where active=1 order by id'),
    ]);
    const st = JSON.parse((stRow || {}).value || '{}');
    const lr = +st.dlt_late_received || 2;
    const ls = +st.dlt_late_submitted || 7;
    const lp = +st.dlt_late_plate || 14;
    const vItems = [
      ...(st.dlt_items_tax || ['ค่าภาษีรถ', 'ค่าฝากต่อภาษี']),
      ...(st.dlt_items_tr || ['ค่าโอน', 'ค่าย้าย', 'ค่าโอนย้าย', 'ค่าเปลี่ยนสี', 'ค่าตรวจสภาพโอน', 'ค่าเรื่อง']),
    ];

    const out = await Promise.all(
      brs.map(async (b) => {
        const B = b.id;
        const [today, close, qx, outx, todo, follow, [mtd, prev]] = await Promise.all([
          (async () => {
            const [veh, ...parts] = await Promise.all([
              all(
                env,
                `select k,max(moto) moto from (
                  select coalesce(json_extract(snapshot,'$.plate'),'')||'|'||coalesce(json_extract(snapshot,'$.prov'),'') k,max(instr(coalesce(json_extract(snapshot,'$.type'),''),'จักรยานยนต์')>0) moto from bills where branch_id=? and status<>'void' and bill_at>=? and bill_at<? group by 1
                  union all select plate||'|'||province,max(car_type in ('รย.12','รย.17')) from insp_queue q where branch_id=? and created_at>=? and created_at<? and billed=0
                    and not exists (select 1 from bills x where x.branch_id=? and x.bill_at>=? and x.bill_at<? and json_extract(x.snapshot,'$.plate')=q.plate and json_extract(x.snapshot,'$.prov')=q.province) group by 1) group by k`,
                B, t0, t1, B, t0, t1, B, t0, t1,
              ),
              one(
                env,
                `select count(*) bills,coalesce(sum(total-refund_total),0) bill_sum,sum(${HAS_ITEM("'ค่าตรวจสภาพ'")}) insp from bills bi where branch_id=? and status<>'void' and bill_at>=? and bill_at<?`,
                B, t0, t1,
              ),
              one(
                env,
                `select coalesce(sum(status='pass'),0) pass,coalesce(sum(status='fail'),0) fail,coalesce(sum(status in ('wait','check')),0) wait from insp_queue where branch_id=? and created_at>=? and created_at<?`,
                B, t0, t1,
              ),
              one(
                env,
                `select coalesce(sum(case when ${m(CASH, 'm')} then a end),0) cash,coalesce(sum(case when ${m(TR, 'm')} then a end),0) tr,coalesce(sum(case when ${m(CARD, 'm')} then a end),0) card,
                  coalesce(sum(case when ${m(OTH, 'm')} then a end),0) other,coalesce(sum(k='refund'),0) ref_n,coalesce(-sum(case when k='refund' then a end),0) ref_sum
                from (select coalesce(method,'') m,kind k,case when kind='refund' then -amount else amount end a from payments where branch_id=? and paid_at>=? and paid_at<? and rejected=0 and (verified=1 or kind='refund'))`,
                B, t0, t1,
              ),
              one(
                env,
                `select count(*) pend_n,coalesce(sum(amount),0) pend_sum from payments where branch_id=? and paid_at>=? and paid_at<? and kind='pay' and verified=0 and rejected=0`,
                B, t0, t1,
              ),
            ]);
            const res = Object.assign(
              { car: veh.filter((x) => !x.moto).length, moto: veh.filter((x) => x.moto).length },
              ...parts,
            );
            res.insp = res.insp || 0;
            return res;
          })(),
          (async () => {
            const [cc, sn, ack, live] = await Promise.all([
              all(env, 'select * from cash_closes where branch_id=? and close_date=? order by staff_name', B, d),
              one(
                env,
                `select count(distinct coalesce(nullif(by_name,''),'ไม่ระบุ')) n from payments where branch_id=? and paid_at>=? and paid_at<? and rejected=0 and (verified=1 or kind='refund')`,
                B, t0, t1,
              ),
              one(env, 'select ack_by by_,ack_note note,ack_at at from close_acks where branch_id=? and close_date=?', B, d),
              // ยอดจริงตอนนี้รายพนักงาน ใช้บอกว่าใครยังไม่ปิดยอด หรือมีเงินเข้าออกหลังปิดไปแล้ว
              all(
                env,
                `select staff,round(sum(cash),2) cash,round(sum(other),2) other,round(sum(o),2) out from (
                  select coalesce(nullif(by_name,''),'ไม่ระบุ') staff,case when instr(coalesce(method,''),'สด')>0 then a else 0 end cash,case when instr(coalesce(method,''),'สด')>0 then 0 else a end other,0 o
                    from (select by_name,method,case when kind='refund' then -amount else amount end a from payments where branch_id=? and paid_at>=? and paid_at<? and rejected=0 and (verified=1 or kind='refund'))
                  union all select drawer_staff,0,0,amount from expenses where branch_id=? and exp_date=? and paid_from='drawer'
                  union all select drawer_staff,0,0,amount from remits where branch_id=? and remit_date=? and method='drawer'
                  union all select drawer_staff,0,0,amount from cash_outs where branch_id=? and out_date=? and paid_from='drawer'
                ) where staff<>'' group by staff order by staff`,
                B, t0, t1, B, d, B, d, B, d,
              ),
            ]);
            return {
              staff_n: sn.n,
              close_n: cc.length,
              counted_n: cc.filter((x) => x.counted_cash != null).length,
              diff: cc
                .filter((x) => x.counted_cash != null)
                .reduce((t, x) => t + x.counted_cash - x.cash - x.float_cash + x.cash_out, 0),
              float: cc.reduce((t, x) => t + x.float_cash, 0),
              cash_out: cc.reduce((t, x) => t + x.cash_out, 0),
              by: cc.length ? cc.map((x) => x.closed_by_name).sort().pop() : null,
              at: cc.length ? cc.map((x) => x.updated_at || x.created_at).sort().pop() : null,
              sum: cc.reduce((t, x) => t + x.cash + x.transfer + x.card + x.other, 0),
              rows: cc.map((x) => ({
                staff: x.staff_name,
                cash: x.cash,
                float: x.float_cash,
                out: x.cash_out,
                counted: x.counted_cash,
                diff: x.counted_cash == null ? null : x.counted_cash - x.cash - x.float_cash + x.cash_out,
                note: x.note || '',
                at: x.updated_at || x.created_at,
              })),
              live,
              ack: ack ? { by: ack.by_, note: ack.note, at: ack.at } : null,
            };
          })(),
          (async () => {
            const n = (q: string) => one(env, q, B, t0, t1).then((r) => r.n);
            const x = (q: string, ...v: unknown[]) => one(env, q, ...v).then((r) => r.x);
            const [q_all, q_wait, q_check, docs_wait, l1, l2, l3] = await Promise.all([
              n('select count(*) n from insp_queue where branch_id=? and created_at>=? and created_at<?'),
              n(`select count(*) n from insp_queue where branch_id=? and created_at>=? and created_at<? and status='wait'`),
              n(`select count(*) n from insp_queue where branch_id=? and created_at>=? and created_at<? and status='check'`),
              one(
                env,
                `select count(*) n from dlt_jobs j join bills bi on bi.id=j.bill_id where bi.branch_id=? and bi.status<>'void' and j.status<>'done' and bi.bill_at>=?`,
                B, a400,
              ).then((r) => r.n),
              x('select max(created_at) x from bills where branch_id=? and bill_at>=? and bill_at<?', B, t0, t1),
              x('select max(paid_at) x from payments where branch_id=? and paid_at>=? and paid_at<?', B, t0, t1),
              x('select max(coalesce(updated_at,created_at)) x from insp_queue where branch_id=? and created_at>=? and created_at<?', B, t0, t1),
            ]);
            return { q_all, q_wait, q_check, docs_wait, last: [l1, l2, l3].filter(Boolean).sort().pop() || null };
          })(),
          (async () => {
            const sm = async (t: string, dc: string, ex = '') =>
              (await one(env, `select coalesce(sum(amount),0) s from ${t} where branch_id=? and ${dc}=?${ex}`, B, d)).s;
            const [exp, exp_n, remit, owner_, bank, advance, other, drawer] = await Promise.all([
              sm('expenses', 'exp_date'),
              one(env, 'select count(*) n from expenses where branch_id=? and exp_date=?', B, d).then((r) => r.n),
              sm('remits', 'remit_date'),
              sm('cash_outs', 'out_date', " and kind='owner'"),
              sm('cash_outs', 'out_date', " and kind='bank'"),
              sm('cash_outs', 'out_date', " and kind='advance'"),
              sm('cash_outs', 'out_date', " and kind='other'"),
              drawerOut(env, B, d, null),
            ]);
            return { exp, exp_n, remit, owner: owner_, bank, advance, other, drawer };
          })(),
          (async () => {
            const [tr, brq, erq, unc] = await Promise.all([
              all(
                env,
                `select p.id,p.bill_id,bi.bill_no,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,p.amount amt,p.by_name by_,p.paid_at at,coalesce(p.note,'') note,(select count(*) from bill_files f where f.bill_id=p.bill_id) files
                from payments p join bills bi on bi.id=p.bill_id where p.branch_id=? and p.kind='pay' and p.verified=0 and p.rejected=0 order by p.paid_at`,
                B,
              ),
              all(
                env,
                `select r.id,r.bill_id,bi.bill_no,json_extract(bi.snapshot,'$.plate') plate,r.kind,r.amount amt,r.reason,r.requested_by by_,r.requested_at at,bi.total-bi.refund_total total from bill_requests r join bills bi on bi.id=r.bill_id where r.branch_id=? and r.status='pending' order by r.requested_at`,
                B,
              ),
              all(
                env,
                `select id,category cat,amount amt,note,req_by by_,req_date d,photo<>'' photo from exp_requests where branch_id=? and status='pending' order by created_at`,
                B,
              ),
              all(
                env,
                `select distinct date(p.paid_at,'+7 hours') d from payments p where p.branch_id=? and p.paid_at>=? and p.paid_at<? and p.rejected=0 and (p.verified=1 or p.kind='refund')
                and not exists (select 1 from cash_closes c where c.branch_id=? and c.close_date=date(p.paid_at,'+7 hours') and c.staff_name=coalesce(nullif(p.by_name,''),'ไม่ระบุ')) order by d`,
                B,
                new Date(new Date(t0).getTime() - 7 * 864e5).toISOString(),
                t1,
                B,
              ),
            ]);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const fx = ({ by_, ...x }: any) => ({ ...x, by: by_ });
            return {
              transfers: tr.map(fx),
              bill_reqs: brq.map(fx),
              exp_reqs: erq.map((x) => ({ ...fx(x), photo: !!x.photo })),
              unclosed: unc.map((x) => x.d),
            };
          })(),
          (async () => {
            const PD = `left join (select bill_id,sum(case when kind='refund' then -amount when verified=1 and rejected=0 then amount else 0 end) paid from payments group by bill_id) p on p.bill_id=bi.id`;
            const [follow, late, dw, adv, rp] = await Promise.all([
              one(
                env,
                `select coalesce(sum(max(bi.total-bi.refund_total-coalesce(p.paid,0),0)),0) debt,coalesce(sum(bi.total-bi.refund_total-coalesce(p.paid,0)>0.004),0) debt_n,
                coalesce(sum(case when bi.bill_at<? then max(bi.total-bi.refund_total-coalesce(p.paid,0),0) else 0 end),0) debt_old from bills bi ${PD} where bi.branch_id=? and bi.status<>'void' and bi.bill_at>=?`,
                a30, B, a400,
              ),
              all(
                env,
                `select bi.bill_at,j.status,j.submitted_at,j.plate_at from bills bi left join dlt_jobs j on j.bill_id=bi.id where bi.branch_id=? and bi.status<>'void' and bi.bill_at>=?
                and exists (select 1 from json_each(bi.items) it where json_extract(it.value,'$[0]') in (select value from json_each(?))) and coalesce(j.status,'received')<>'done'`,
                B, a400, JSON.stringify(vItems),
              ),
              one(
                env,
                `select count(*) n from dlt_jobs j join bills bi on bi.id=j.bill_id where bi.branch_id=? and bi.status<>'void' and j.status='plate'`,
                B,
              ),
              one(
                env,
                `select coalesce(sum(amount),0) adv,count(distinct person) adv_n from cash_outs where branch_id=? and kind='advance' and settled_ym=''`,
                B,
              ),
              one(env, 'select coalesce(sum(amount),0) s from remits where branch_id=? and remit_date>=? and remit_date<=?', B, m0, d),
            ]);
            follow.dlt_late = late.filter((x) => {
              const s = x.status || 'received';
              const from = s === 'received' ? x.bill_at : s === 'submitted' ? x.submitted_at || x.bill_at : x.plate_at || x.bill_at;
              return Date.now() - new Date(from).getTime() > (s === 'received' ? lr : s === 'submitted' ? ls : lp) * 864e5;
            }).length;
            follow.dlt_wait = dw.n;
            Object.assign(follow, adv);
            follow.remit_paid_mtd = rp.s;
            return follow;
          })(),
          Promise.all([monthPart(env, B, m0, d, p_pass), monthPart(env, B, pm0, pm1, p_pass)]),
        ]);
        Object.assign(today, qx);
        return { id: B, code: b.code, name: b.name, today, close, out: outx, mtd, prev, todo, follow };
      }),
    );
    return { day: d, prev_from: pm0, prev_to: pm1, branches: out };
  },

  async owner_detail(env, u, { p_kind, p_sub, p_branch, p_from, p_to, p_pass }) {
    owner(u);
    const [t0] = dayRange(p_from);
    const [, t1] = dayRange(p_to);
    const sub = p_sub || 'all';
    const bw = (c: string) => (p_branch == null ? '1=1' : `${c}=${+p_branch}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fix = (r: any[]) => r.map(({ by_, ...x }) => ({ ...x, by: by_ ?? x.by }));
    const pmeth = `(case when p.kind='refund' then p.method||' (คืนเงิน)' else p.method end)`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let r: any[];
    switch (p_kind) {
      case 'pay': {
        const f =
          sub === 'cash'
            ? m(CASH, 'p.method')
            : sub === 'tr'
              ? m(TR, 'p.method')
              : sub === 'card'
                ? `instr(p.method,'สด')=0 and instr(p.method,'โอน')=0`
                : '1=1';
        r = await all(
          env,
          `select br.name br,p.paid_at at,bi.bill_no no,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,p.by_name by_,${pmeth} how,case when p.kind='refund' then -p.amount else p.amount end amt,
          trim(coalesce(nullif(p.note,''),'')||case when p.verified_by is not null and instr(p.method,'โอน')>0 then case when coalesce(p.note,'')<>'' then ' · ' else '' end||'ตรวจโดย '||p.verified_by else '' end) note
          from payments p join bills bi on bi.id=p.bill_id join branches br on br.id=p.branch_id where ${bw('p.branch_id')} and p.paid_at>=? and p.paid_at<? and p.rejected=0 and (p.verified=1 or p.kind='refund') and ${f} order by p.paid_at limit 500`,
          t0, t1,
        );
        break;
      }
      case 'pend':
        r = await all(
          env,
          `select br.name br,p.paid_at at,bi.bill_no no,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,p.by_name by_,p.method how,p.amount amt,coalesce(p.note,'') note
          from payments p join bills bi on bi.id=p.bill_id join branches br on br.id=p.branch_id where ${bw('p.branch_id')} and p.kind='pay' and p.verified=0 and p.rejected=0 and (?='all' or (p.paid_at>=? and p.paid_at<?)) order by p.paid_at limit 500`,
          sub, t0, t1,
        );
        break;
      case 'bills':
        r = await all(
          env,
          `select br.name br,bi.bill_at at,bi.bill_no no,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,coalesce(s.full_name,'') by_,bi.total-bi.refund_total amt,${PASS} pass,
          (select group_concat(json_extract(it.value,'$[0]'),', ') from json_each(bi.items) it) note from bills bi join branches br on br.id=bi.branch_id left join staff s on s.user_id=bi.created_by
          where ${bw('bi.branch_id')} and bi.status<>'void' and bi.bill_at>=? and bi.bill_at<? and (?='all' or (?='insp' and ${HAS_ITEM("'ค่าตรวจสภาพ'")})) order by bi.bill_at limit 500`,
          pj(p_pass), t0, t1, sub, sub,
        );
        break;
      case 'exp':
        r = await all(
          env,
          `select br.name br,e.exp_date at,e.category name,e.by_name by_,e.amount amt,case e.paid_from when 'drawer' then 'เงินสดในลิ้นชัก '||e.drawer_staff when 'bank' then 'โอนจากบัญชีร้าน' when 'owner' then 'เจ้าของจ่ายเอง' else '' end how,e.note
          from expenses e join branches br on br.id=e.branch_id where ${bw('e.branch_id')} and e.exp_date between ? and ? order by e.exp_date limit 500`,
          p_from, p_to,
        );
        break;
      case 'remit':
        r = await all(
          env,
          `select br.name br,x.remit_date at,x.payee name,x.by_name by_,x.amount amt,case x.method when 'drawer' then 'เงินสดในลิ้นชัก '||x.drawer_staff when 'bank' then 'โอนจากบัญชีร้าน' when 'owner' then 'เจ้าของจ่ายเอง' else x.method end how,x.note
          from remits x join branches br on br.id=x.branch_id where ${bw('x.branch_id')} and x.remit_date between ? and ? order by x.remit_date limit 500`,
          p_from, p_to,
        );
        break;
      case 'cashout':
      case 'adv':
        r = await all(
          env,
          `select br.name br,o.out_date at,o.person name,o.by_name by_,o.amount amt,case o.kind when 'owner' then 'เจ้าของเก็บเงินสด' when 'bank' then 'ฝากธนาคาร' when 'advance' then 'เบิกล่วงหน้า' else 'อื่นๆ' end
          ||case when o.paid_from='drawer' then ' (ลิ้นชัก '||o.drawer_staff||')' else '' end how,o.note from cash_outs o join branches br on br.id=o.branch_id where ${bw('o.branch_id')} and ` +
            (p_kind === 'adv' ? `o.kind='advance' and o.settled_ym=''` : `o.out_date between ? and ? and (?='all' or o.kind=?)`) +
            ' order by o.out_date limit 500',
          ...(p_kind === 'adv' ? [] : [p_from, p_to, sub, sub]),
        );
        break;
      case 'drawer':
        r = await all(
          env,
          `select * from (select br.name br,e.exp_date at,'รายจ่าย: '||e.category name,e.drawer_staff by_,e.amount amt,e.note from expenses e join branches br on br.id=e.branch_id where ${bw('e.branch_id')} and e.exp_date between ?1 and ?2 and e.paid_from='drawer'
          union all select br.name,x.remit_date,'เงินนำส่ง: '||x.payee,x.drawer_staff,x.amount,x.note from remits x join branches br on br.id=x.branch_id where ${bw('x.branch_id')} and x.remit_date between ?1 and ?2 and x.method='drawer'
          union all select br.name,o.out_date,'นำเงินสดออก: '||o.person,o.drawer_staff,o.amount,o.note from cash_outs o join branches br on br.id=o.branch_id where ${bw('o.branch_id')} and o.out_date between ?1 and ?2 and o.paid_from='drawer') order by at`,
          p_from, p_to,
        );
        break;
      case 'debt':
        r = (
          await all(
            env,
            `select br.name br,bi.bill_at at,bi.bill_no no,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,coalesce(s.full_name,'') by_,bi.total-bi.refund_total-coalesce(p.paid,0) amt,bi.total-bi.refund_total t
          from bills bi join branches br on br.id=bi.branch_id left join staff s on s.user_id=bi.created_by left join (select bill_id,sum(case when kind='refund' then -amount when verified=1 and rejected=0 then amount else 0 end) paid from payments group by bill_id) p on p.bill_id=bi.id
          where ${bw('bi.branch_id')} and bi.status<>'void' and bi.bill_at>=? and bi.total-bi.refund_total-coalesce(p.paid,0)>0.004 and (?='all' or (?='old' and bi.bill_at<?)) order by bi.bill_at limit 500`,
            ago(400), sub, sub, ago(30),
          )
        ).map(({ t, ...x }) => ({ ...x, note: 'ยอดบิล ' + money(t) }));
        break;
      case 'docs':
        r = await all(
          env,
          `select br.name br,bi.bill_at at,bi.bill_no no,json_extract(bi.snapshot,'$.plate') plate,json_extract(bi.snapshot,'$.name') name,coalesce(j.updated_by_name,'') by_,
          case j.status when 'received' then 'รอยื่นขนส่ง' when 'submitted' then 'ยื่นแล้ว รอป้าย/เล่ม' when 'plate' then 'ได้แล้ว รอลูกค้ารับ' else j.status end how,coalesce(j.note,'') note
          from dlt_jobs j join bills bi on bi.id=j.bill_id join branches br on br.id=bi.branch_id where ${bw('bi.branch_id')} and bi.status<>'void' and j.status<>'done' and bi.bill_at>=? and (?='all' or j.status=?) order by bi.bill_at limit 500`,
          ago(400), sub, sub,
        );
        break;
      case 'queue':
        r = await all(
          env,
          `select br.name br,q.created_at at,q.plate,q.cust_name name,coalesce(q.updated_by_name,'') by_,case q.status when 'wait' then 'รอตรวจ' when 'check' then 'กำลังตรวจ' when 'pass' then 'ผ่าน' when 'fail' then 'ไม่ผ่าน' else q.status end how,coalesce(q.note,'') note
          from insp_queue q join branches br on br.id=q.branch_id where ${bw('q.branch_id')} and q.created_at>=? and q.created_at<? and (?='all' or q.status=? or (?='done' and q.status in ('pass','fail'))) order by q.created_at limit 500`,
          t0, t1, sub, sub, sub,
        );
        break;
      default:
        fail('ไม่รู้จักรายการ ' + p_kind);
    }
    return fix(r);
  },
};
