// บิล / รับเงิน / โอนรอตรวจ / แก้ไขบิล / ยกเลิก-คืนเงิน / ส่งมอบเอกสาร / ผลตรวจสภาพ
// ทุกงานที่ต้อง "สำเร็จทั้งหมดหรือไม่บันทึกเลย" ใช้ env.DB.batch() ซึ่งเป็นธุรกรรมเดียว
import type { AuthUser, Env } from '../env.ts';
import { canSee, fail, isMgr, now } from '../lib/auth.ts';
import { decode, type Row } from '../lib/db.ts';
import { assertUnlocked, bkkDate, log } from '../lib/hooks.ts';
import { expiryFixes, rollbackStmt } from '../lib/expiry.ts';
import { getAlertSettings, pushOwnerAlert } from '../lib/notify.ts';

export const money = (n: unknown): string =>
  (+(n as number) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const s = (v: unknown): string => (v == null ? '' : String(v));
const dOrNull = (v: unknown): string | null =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
const intOrNull = (v: unknown): number | null => (v === '' || v == null || isNaN(+Number(v)) ? null : Math.round(+Number(v)));

const getBill = async (env: Env, id: number): Promise<Row | null> =>
  decode('bills', await env.DB.prepare('select * from bills where id=?').bind(id).first<Row>());

const netPaid = async (env: Env, bid: number): Promise<number> =>
  Number(
    (await env.DB.prepare(
      `select coalesce(sum(case when kind='refund' then -amount else amount end),0) s from payments where bill_id=? and rejected=0`,
    )
      .bind(bid)
      .first<number>('s')) || 0,
  );

const edit = (env: Env, bid: number, what: string, who: string): D1PreparedStatement =>
  env.DB.prepare('insert into bill_edits (bill_id,what,by_name) values (?,?,?)').bind(bid, what, who);

// สถานะบิลหลังรับเงิน/คืนเงิน (แทน trigger payments_refresh)
const statusSql = `update bills set status=case when status='void' then 'void' when (select coalesce(sum(case when kind='refund' then -amount else amount end),0) from payments where bill_id=bills.id and rejected=0)>=total-refund_total-0.000001 then 'paid' else 'open' end where id=?`;

// บันทึก log หลังธุรกรรมสำเร็จ (ประวัติการใช้งาน + ซิงก์ข้ามเครื่อง)
async function logRows(
  env: Env,
  u: AuthUser,
  list: [string, string, Row | null, Row | null][],
): Promise<void> {
  for (const [t, op, old, row] of list) {
    try {
      await log(env, u, t, op, old, row);
    } catch (e) {
      console.warn('log', e);
    }
  }
}

interface PayInput {
  amount: number | string;
  method?: string;
  by_name?: string;
}

// คำสั่งเพิ่มรายการรับเงิน: ถ้ายอดรวมเกินยอดค้าง ระบบใส่จำนวน -1 ให้ชน CHECK(amount>0) แล้วยกเลิกทั้งธุรกรรม
function payStmts(
  env: Env,
  billSql: string,
  billArgs: unknown[],
  branch: number,
  pays: PayInput[],
  key: string | null,
  who: string,
): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  const total = pays.reduce((t, p) => t + (+p.amount || 0), 0);
  pays.forEach((p, i) => {
    const m = s(p.method).trim() || 'เงินสด';
    const w = /โอน/.test(m);
    const guard =
      i === 0
        ? `case when (select coalesce(sum(case when kind='refund' then -amount else amount end),0) from payments where bill_id=(${billSql}) and rejected=0)+?<=(select total-refund_total from bills where id=(${billSql}))+0.005 and (select status from bills where id=(${billSql}))<>'void' then ? else -1 end`
        : '?';
    const args = i === 0 ? [...billArgs, total, ...billArgs, ...billArgs, +p.amount] : [+p.amount];
    out.push(
      env.DB.prepare(
        `insert into payments (bill_id,branch_id,amount,method,by_name,verified,client_key) values ((${billSql}),?,${guard},?,?,?,?)`,
      ).bind(...billArgs, branch, ...args, m, s(p.by_name).trim() || who, w ? 0 : 1, key ? key + ':' + i : null),
    );
  });
  return out;
}

const overpay = (e: unknown): boolean => /CHECK constraint failed/i.test(String((e as Error)?.message || e));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const BILL: Record<string, (env: Env, u: AuthUser, args: any) => Promise<unknown>> = {
  async create_bill(env, u, { p }) {
    p = p || {};
    const k = s(p.client_key);
    const br = +p.branch_id;
    const c = (p.cust || {}) as Record<string, unknown>;
    const v = (p.veh || {}) as Record<string, unknown>;
    const b = (p.bill || {}) as Record<string, unknown>;
    const qid = p.queue_id ? +p.queue_id : null;
    let cid: number | null = p.cust_id ? +p.cust_id : null;

    if (!k) fail('ไม่มีรหัสอ้างอิงบิล');
    if (!canSee(u, br)) fail('ไม่มีสิทธิ์เปิดบิลของสาขานี้', 403);

    const dup = async () => {
      const ex = await env.DB.prepare('select id,bill_no,customer_id,vehicle_id from bills where client_key=?')
        .bind(k)
        .first<{ id: number; bill_no: string; customer_id: number; vehicle_id: number }>();
      if (!ex) return null;
      const ids = (await env.DB.prepare('select id from payments where bill_id=? order by id').bind(ex.id).all<{ id: number }>())
        .results.map((x) => x.id);
      return { id: ex.id, bill_no: ex.bill_no, customer_id: ex.customer_id, vehicle_id: ex.vehicle_id, dup: true, pay_ids: ids };
    };
    const d0 = await dup();
    if (d0) return d0;

    if (qid) {
      const q = await env.DB.prepare('select bill_id from insp_queue where id=?').bind(qid).first<{ bill_id: number | null }>();
      if (q && q.bill_id) {
        const bn = await env.DB.prepare('select bill_no from bills where id=?').bind(q.bill_id).first<string>('bill_no');
        fail(`คิวนี้เปิดบิลไปแล้ว (เลขที่ ${bn})`);
      }
    }
    if (!s(c.first_name).trim()) fail('กรุณาระบุชื่อลูกค้า');
    if (!s(v.plate).trim()) fail('กรุณาระบุทะเบียนรถ');

    const total = +(b.total as number) || 0;
    const disc = +(b.discount as number) || 0;
    const items = Array.isArray(b.items) ? b.items : [];
    if (total < 0) fail('ยอดรวมบิลติดลบ กรุณาตรวจส่วนลด');
    if (disc < 0) fail('ส่วนลดต้องไม่ติดลบ');
    if (total <= 0) fail('ยอดรวมบิลเป็น 0 บาท กรุณาตรวจว่าใส่ราคาของแต่ละรายการครบแล้ว');
    if (items.length) {
      const itemSum = items.reduce((acc: number, it: unknown) => {
        const amt = Array.isArray(it) ? it[1] : it && typeof it === 'object' ? (it as Record<string, unknown>).amount : 0;
        return acc + (+(amt as number) || 0);
      }, 0);
      if (Math.abs(itemSum - disc - total) > 0.01) {
        fail(`ยอดรวมบิล (${money(total)}) ไม่ตรงกับผลรวมรายการหักส่วนลด (${money(itemSum - disc)})`);
      }
    }

    const brow = await env.DB.prepare('select code from branches where id=?').bind(br).first<{ code: string }>();
    if (!brow) fail('ไม่พบสาขา');
    if (cid && !(await env.DB.prepare('select 1 from customers where id=?').bind(cid).first())) cid = null;

    const CF = ['prefix', 'first_name', 'last_name', 'tel', 'id_card', 'address', 'tumbol', 'amphoe', 'province', 'zipcode', 'short_note', 'note'];
    const cv = CF.map((f) => s(c[f]).trim());
    const at = now();
    const y = +bkkDate(at).slice(0, 4) + 543;
    const st: D1PreparedStatement[] = [];
    const cidSql = cid ? '?' : '(select max(id) from customers)';
    const cidArg: unknown[] = cid ? [cid] : [];

    if (cid) {
      st.push(env.DB.prepare(`update customers set ${CF.map((f) => f + '=?').join(',')},updated_at=? where id=?`).bind(...cv, at, cid));
    } else {
      st.push(env.DB.prepare(`insert into customers (${CF.join(',')}) values (${CF.map(() => '?').join(',')})`).bind(...cv));
    }

    const VF = ['plate', 'province', 'car_type', 'body', 'brand', 'model', 'color', 'chassis_no', 'engine_no', 'ins_company', 'prb_company'];
    const vv = VF.map((f) => s(v[f]));
    const vd = [intOrNull(v.cc), intOrNull(v.weight_kg), dOrNull(v.reg_date), dOrNull(v.tax_exp), dOrNull(v.prb_exp), dOrNull(v.ins_exp), dOrNull(v.k_exp)];
    const VA = [...VF, 'cc', 'weight_kg', 'reg_date', 'tax_exp', 'prb_exp', 'ins_exp', 'k_exp'];
    st.push(
      env.DB.prepare(
        `insert into vehicles (customer_id,${VA.join(',')}) values (${cidSql},${VA.map(() => '?').join(',')}) on conflict(plate,province) do update set customer_id=excluded.customer_id,` +
          VA.filter((f) => f !== 'plate' && f !== 'province')
            .map((f) => `${f}=coalesce(nullif(excluded.${f},''),vehicles.${f})`)
            .join(',') +
          `,updated_at=?`,
      ).bind(...cidArg, ...vv, ...vd, at),
    );

    const vidSql = '(select id from vehicles where plate=? and province=?)';
    const vidArg = [s(v.plate), s(v.province)];
    st.push(
      env.DB.prepare('insert into bill_counters (branch_id,be_year,last_no) values (?,?,1) on conflict(branch_id,be_year) do update set last_no=last_no+1').bind(
        br,
        y,
      ),
    );
    st.push(
      env.DB.prepare(
        `insert into bills (branch_id,bill_no,bill_at,customer_id,vehicle_id,snapshot,items,ins_premium,discount,total,pick_date,note,client_key,files_pending,created_by,status)
        values (?,printf('%s-%02d%04d',?,?%100,(select last_no from bill_counters where branch_id=? and be_year=?)),?,${cidSql},${vidSql},?,?,?,?,?,?,?,?,?,?,'open')`,
      ).bind(
        br,
        brow.code,
        y,
        br,
        y,
        at,
        ...cidArg,
        ...vidArg,
        JSON.stringify(b.snapshot || {}),
        JSON.stringify(b.items || []),
        +(b.ins_premium as number) || 0,
        disc,
        total,
        dOrNull(b.pick_date),
        s(b.note),
        k,
        JSON.stringify(b.files_pending || []),
        u.uid,
      ),
    );

    // ขายภาษี/พ.ร.บ. แล้ว วันสิ้นอายุของรถต้องเลื่อนไปอีกปี ไม่งั้นรถจะค้างในรายการแจ้งเตือน
    const sold = (label: string) =>
      items.some((it: unknown) => Array.isArray(it) && it[0] === label && +(it[1] as number) > 0);
    if (sold('ค่าภาษีรถ') || sold('พ.ร.บ.')) {
      const today = bkkDate(at);
      st.push(
        env.DB.prepare(
          `update vehicles set tax_exp=case when ? and tax_exp is not null then date(tax_exp,'+1 year') else tax_exp end,
          prb_exp=case when ? then date(case when prb_exp>=? then prb_exp else ? end,'+1 year') else prb_exp end where plate=? and province=?`,
        ).bind(sold('ค่าภาษีรถ') ? 1 : 0, sold('พ.ร.บ.') ? 1 : 0, today, today, ...vidArg),
      );
    }

    const bidSql = 'select id from bills where client_key=?';
    const pays: PayInput[] = Array.isArray(p.pays) ? p.pays : [];
    for (const x of pays) if (!(+x.amount > 0)) fail('จำนวนเงินต้องมากกว่า 0');
    st.push(...payStmts(env, bidSql, [k], br, pays, k, u.name));
    st.push(env.DB.prepare(statusSql.replace('where id=?', `where id=(${bidSql})`)).bind(k));

    if (qid) {
      st.push(
        env.DB.prepare(
          `update insp_queue set bill_id=case when bill_id is null then (${bidSql}) else bill_id end,billed=case when bill_id is null then 1 else billed end,status=case when bill_id is null then status else 'DUP_Q' end,updated_by_name=?,updated_at=? where id=?` +
            (u.role === 'owner' ? '' : ' and branch_id=?'),
        ).bind(k, u.name, at, qid, ...(u.role === 'owner' ? [] : [u.branch])),
      );
    }

    try {
      await env.DB.batch(st);
    } catch (e) {
      const msg = String((e as Error)?.message || e);
      if (/UNIQUE constraint failed: bills\.client_key/.test(msg)) {
        const d = await dup();
        if (d) return d;
      }
      if (qid && overpay(e)) {
        const q = await env.DB.prepare('select bill_id from insp_queue where id=?').bind(qid).first<{ bill_id: number | null }>();
        if (q && q.bill_id) {
          const bn = await env.DB.prepare('select bill_no from bills where id=?').bind(q.bill_id).first<string>('bill_no');
          fail(`คิวนี้เปิดบิลไปแล้ว (เลขที่ ${bn})`);
        }
      }
      if (overpay(e)) {
        fail(`ยอดรับเงิน ${money(pays.reduce((t, x) => t + +x.amount, 0))} บาท เกินยอดค้างชำระ ${money(total)} บาท`);
      }
      throw e;
    }

    const nb = (await env.DB.prepare('select * from bills where client_key=?').bind(k).first<Row>())!;
    const pr = (await env.DB.prepare('select * from payments where bill_id=? order by id').bind(nb.id).all<Row>()).results;
    const logs: [string, string, Row | null, Row | null][] = [
      ['customers', cid ? 'update' : 'insert', null, { id: nb.customer_id }],
      ['vehicles', 'upsert', null, { id: nb.vehicle_id }],
      ['bills', 'insert', null, decode('bills', nb)],
      ...pr.map((x): [string, string, Row | null, Row | null] => ['payments', 'insert', null, decode('payments', x)]),
    ];
    if (qid) logs.push(['insp_queue', 'update', {}, { id: qid, branch_id: br, bill_id: nb.id }]);
    await logRows(env, u, logs);
    const alerts = await getAlertSettings(env);
    if (alerts.enabled && alerts.discount_min > 0 && disc >= alerts.discount_min) {
      await pushOwnerAlert(env, `แจ้งเตือนส่วนลด: บิล ${nb.bill_no} ส่วนลด ${money(disc)} บาท โดย ${u.name}`);
    }
    return { id: nb.id, bill_no: nb.bill_no, customer_id: nb.customer_id, vehicle_id: nb.vehicle_id, dup: false, pay_ids: pr.map((x) => x.id) };
  },

  async add_payments(env, u, { p_bill, p_pays, p_key }) {
    if (!p_key) fail('ไม่มีรหัสอ้างอิงการรับเงิน');
    const b = await getBill(env, p_bill);
    if (!b || !canSee(u, b.branch_id as number)) fail('ไม่พบบิล หรือไม่มีสิทธิ์รับเงินบิลนี้');
    const ex = async () =>
      (await env.DB.prepare('select id from payments where client_key like ? order by id').bind(p_key + ':%').all<{ id: number }>()).results.map(
        (x) => x.id,
      );
    let ids = await ex();
    if (ids.length) return { dup: true, pay_ids: ids };
    if (b.status === 'void') fail('บิลนี้ถูกยกเลิกแล้ว รับเงินไม่ได้');

    const pays: PayInput[] = Array.isArray(p_pays) ? p_pays : [];
    for (const x of pays) if (!(+x.amount > 0)) fail('จำนวนเงินต้องมากกว่า 0');
    const add = pays.reduce((t, x) => t + +x.amount, 0);
    const paid = await netPaid(env, b.id as number);
    const tot = Number(b.total) - Number(b.refund_total);
    if (paid + add > tot + 0.005) fail(`ยอดรับเงิน ${money(add)} บาท เกินยอดค้างชำระ ${money(Math.max(tot - paid, 0))} บาท`);

    try {
      await env.DB.batch([...payStmts(env, '?', [b.id], b.branch_id as number, pays, p_key, u.name), env.DB.prepare(statusSql).bind(b.id)]);
    } catch (e) {
      if (/UNIQUE constraint failed: payments\.client_key/.test(String((e as Error)?.message || e))) {
        return { dup: true, pay_ids: await ex() };
      }
      if (overpay(e)) fail('ยอดรับเงินเกินยอดค้างชำระ (มีการรับเงินบิลนี้จากเครื่องอื่นพร้อมกัน) กรุณาโหลดบิลใหม่');
      throw e;
    }

    ids = await ex();
    const rows = (
      await env.DB.prepare(`select * from payments where id in (${ids.map(() => '?').join(',')})`).bind(...ids).all<Row>()
    ).results;
    await logRows(
      env,
      u,
      rows
        .map((x): [string, string, Row | null, Row | null] => ['payments', 'insert', null, decode('payments', x)])
        .concat([['bills', 'update', {}, { id: b.id, branch_id: b.branch_id }]]),
    );
    return { dup: false, pay_ids: ids };
  },

  async verify_payment(env, u, { p_id }) {
    const r = decode('payments', await env.DB.prepare('select * from payments where id=?').bind(p_id).first<Row>());
    if (!r) fail('ไม่พบรายการรับเงิน');
    if (!canSee(u, r.branch_id as number)) fail('ไม่มีสิทธิ์ยืนยันรายการของสาขาอื่น', 403);
    if (r.rejected) fail(`รายการนี้ถูกปฏิเสธไปแล้ว โดย ${r.rejected_by || '-'} ยืนยันซ้ำไม่ได้`);
    if (r.verified) return { id: r.id, verified: true, verified_by: r.verified_by, verified_at: r.verified_at };

    const at = now();
    const n = await env.DB.prepare(
      'update payments set verified=1,verified_by=?,verified_at=? where id=? and verified=0 and rejected=0 returning *',
    )
      .bind(u.name, at, p_id)
      .first<Row>();
    if (!n) return BILL.verify_payment(env, u, { p_id });
    await env.DB.prepare(statusSql).bind(r.bill_id).run();
    await logRows(env, u, [['payments', 'update', r, decode('payments', n)]]);
    return { id: r.id, verified: true, verified_by: u.name, verified_at: at };
  },

  async reject_payment(env, u, { p_id, p_reason }) {
    if (!s(p_reason).trim()) fail('กรุณาระบุเหตุผลที่ปฏิเสธ');
    const r = decode('payments', await env.DB.prepare('select * from payments where id=?').bind(p_id).first<Row>());
    if (!r) fail('ไม่พบรายการรับเงิน');
    if (!canSee(u, r.branch_id as number)) fail('ไม่มีสิทธิ์ตรวจรายการของสาขาอื่น', 403);
    if (r.verified) fail('รายการนี้ยืนยันแล้ว ปฏิเสธไม่ได้ (ถ้าผิดให้ทำรายการคืนเงิน)');
    if (r.rejected) return { id: r.id, rejected: true, rejected_by: r.rejected_by, rejected_at: r.rejected_at };

    const at = now();
    const n = await env.DB.prepare(
      'update payments set rejected=1,reject_reason=?,rejected_by=?,rejected_at=? where id=? and verified=0 and rejected=0 returning *',
    )
      .bind(s(p_reason).trim(), u.name, at, p_id)
      .first<Row>();
    if (!n) return BILL.reject_payment(env, u, { p_id, p_reason });
    await env.DB.prepare(statusSql).bind(r.bill_id).run();
    await logRows(env, u, [['payments', 'update', r, decode('payments', n)]]);
    return { id: r.id, rejected: true, rejected_by: u.name, rejected_at: at };
  },

  async edit_bill(env, u, { p }) {
    p = p || {};
    if (!isMgr(u)) fail('บัญชีนี้ไม่มีสิทธิ์แก้ไขบิล (เฉพาะเจ้าของร้าน/หัวหน้าสาขา)', 403);
    const b = await getBill(env, +p.bill_id);
    if (!b || !canSee(u, b.branch_id as number)) fail('ไม่พบบิล หรือไม่มีสิทธิ์แก้ไขบิลนี้');
    if (b.status === 'void') fail('บิลนี้ถูกยกเลิกแล้ว แก้ไขไม่ได้');
    await assertUnlocked(env, [bkkDate(b.bill_at as string)]);

    const st: D1PreparedStatement[] = [
      // วันนัดรับเปลี่ยนเฉพาะเมื่อส่ง pick_date มา (null = ไม่นัดรับ)
      env.DB.prepare('update bills set snapshot=?,note=?,pick_date=? where id=?').bind(
        JSON.stringify(p.snapshot ?? b.snapshot),
        p.note ?? b.note,
        'pick_date' in p ? (/^\d{4}-\d{2}-\d{2}$/.test(String(p.pick_date)) ? String(p.pick_date) : null) : (b.pick_date ?? null),
        b.id,
      ),
      env.DB.prepare('insert into bill_edits (bill_id,what,after,by_name) values (?,?,?,?)').bind(
        b.id,
        s(p.what).trim() || 'แก้ไขข้อมูล',
        p.snapshot == null ? null : JSON.stringify(p.snapshot),
        u.name,
      ),
    ];

    const vid = p.veh_id ? +p.veh_id : null;
    const cid = p.cust_id ? +p.cust_id : null;
    const at = now();
    let vcust: number | null = null;

    if (vid) {
      if (vid !== b.vehicle_id) fail('รถไม่ตรงกับบิลนี้');
      const VK = ['plate', 'province', 'car_type', 'brand', 'model', 'cc', 'body', 'color', 'chassis_no', 'engine_no', 'weight_kg', 'reg_date'];
      const v = (p.veh || {}) as Record<string, unknown>;
      const ks = VK.filter((k) => k in v);
      vcust = await env.DB.prepare('select customer_id from vehicles where id=?').bind(vid).first<number>('customer_id');
      if (ks.length) {
        st.push(
          env.DB.prepare(`update vehicles set ${ks.map((k) => k + '=?').join(',')},updated_at=? where id=?`).bind(
            ...ks.map((k) => (k === 'cc' || k === 'weight_kg' ? intOrNull(v[k]) : k === 'reg_date' ? dOrNull(v[k]) : s(v[k]))),
            at,
            vid,
          ),
        );
      }
    }
    if (cid) {
      const vc =
        vcust ?? (await env.DB.prepare('select customer_id from vehicles where id=?').bind(b.vehicle_id).first<number>('customer_id'));
      if (cid !== b.customer_id && cid !== vc) fail('ลูกค้าไม่ตรงกับบิลนี้');
      const CK = ['prefix', 'first_name', 'last_name', 'tel', 'short_note', 'id_card', 'address', 'tumbol', 'amphoe', 'province', 'zipcode'];
      const c = (p.cust || {}) as Record<string, unknown>;
      const ks = CK.filter((k) => k in c);
      if (ks.length) {
        st.push(
          env.DB.prepare(`update customers set ${ks.map((k) => k + '=?').join(',')},updated_at=? where id=?`).bind(
            ...ks.map((k) => s(c[k])),
            at,
            cid,
          ),
        );
      }
    }

    await env.DB.batch(st);
    const logs: [string, string, Row | null, Row | null][] = [['bills', 'update', b, await getBill(env, b.id as number)]];
    if (vid) logs.push(['vehicles', 'update', {}, { id: vid }]);
    if (cid) logs.push(['customers', 'update', {}, { id: cid }]);
    await logRows(env, u, logs);
    return { ok: true, by: u.name };
  },

  async clear_files_pending(env, u, { p_bill }) {
    if (!isMgr(u)) fail('เฉพาะเจ้าของร้าน/หัวหน้าสาขา', 403);
    const b = await getBill(env, p_bill);
    if (!b || !canSee(u, b.branch_id as number)) fail('ไม่พบบิล');
    await env.DB.batch([
      env.DB.prepare(`update bills set files_pending='[]' where id=?`).bind(b.id),
      edit(env, b.id as number, 'ยืนยันว่าเอกสารครบ ไม่ต้องแนบเพิ่ม', u.name),
    ]);
    await logRows(env, u, [['bills', 'update', b, await getBill(env, b.id as number)]]);
    return null;
  },

  async mark_delivered(env, u, { p_bill, p_undo }) {
    const b = await getBill(env, p_bill);
    if (!b || !canSee(u, b.branch_id as number)) fail('ไม่พบบิล');
    if (p_undo) {
      if (!isMgr(u)) fail('ยกเลิกการส่งมอบได้เฉพาะเจ้าของร้าน/หัวหน้าสาขา', 403);
      await env.DB.batch([
        env.DB.prepare('update bills set delivered_at=null,delivered_by=null where id=?').bind(b.id),
        edit(env, b.id as number, 'ยกเลิกสถานะส่งมอบเอกสาร', u.name),
      ]);
      await logRows(env, u, [['bills', 'update', b, await getBill(env, b.id as number)]]);
      return { delivered_at: null };
    }
    await env.DB.batch([
      env.DB.prepare('update bills set delivered_at=coalesce(delivered_at,?),delivered_by=coalesce(delivered_by,?) where id=?').bind(
        now(),
        u.name,
        b.id,
      ),
      edit(env, b.id as number, 'ส่งมอบเอกสารให้ลูกค้าแล้ว', u.name),
    ]);
    const n = (await getBill(env, b.id as number))!;
    await logRows(env, u, [['bills', 'update', b, n]]);
    return { delivered_at: n.delivered_at, delivered_by: n.delivered_by };
  },

  async set_insp_result(env, u, { p_bill, p_result, p_reason, p_retest, p_note }) {
    const r = s(p_result).trim() || null;
    const rs = s(p_reason).trim() || null;
    const nt = s(p_note).trim() || null;
    const rt = dOrNull(p_retest);
    if (r && !['pass', 'fail'].includes(r)) fail('ผลตรวจไม่ถูกต้อง');
    if (r === 'fail' && !rs && p_reason != null) fail('กรุณาระบุสาเหตุที่ตรวจไม่ผ่าน');
    const b = await getBill(env, p_bill);
    if (!b || !canSee(u, b.branch_id as number)) fail('ไม่พบบิล');
    if (b.status === 'void') fail('บิลนี้ถูกยกเลิกแล้ว');
    if (b.insp_result && !isMgr(u)) fail('บันทึกผลตรวจไปแล้ว การเปลี่ยนผลทำได้เฉพาะเจ้าของร้าน/หัวหน้าสาขา', 403);

    const be = (d: string) => {
      const [y, m, dd] = d.split('-');
      return `${dd}/${m}/${+y + 543}`;
    };
    const what =
      (r === 'pass'
        ? 'บันทึกผลตรวจสภาพ: ผ่าน'
        : r === 'fail'
          ? 'บันทึกผลตรวจสภาพ: ไม่ผ่าน' + (rs ? ' · สาเหตุ: ' + rs : '') + (rt ? ' · นัดตรวจซ้ำ ' + be(rt) : '') + (nt ? ' · ' + nt : '')
          : 'ล้างผลตรวจสภาพ') + (b.insp_result ? ` (เดิม: ${b.insp_result === 'pass' ? 'ผ่าน' : 'ไม่ผ่าน'})` : '');
    const at = r ? now() : null;
    const f = r === 'fail';
    await env.DB.batch([
      env.DB.prepare('update bills set insp_result=?,insp_at=?,insp_by=?,insp_reason=?,insp_retest=?,insp_note=? where id=?').bind(
        r,
        at,
        r ? u.name : null,
        f ? rs : null,
        f ? rt : null,
        f ? nt : null,
        b.id,
      ),
      edit(env, b.id as number, what, u.name),
    ]);
    const n = (await getBill(env, b.id as number))!;
    await logRows(env, u, [['bills', 'update', b, n]]);
    return {
      insp_result: n.insp_result,
      insp_at: n.insp_at,
      insp_by: n.insp_by,
      insp_reason: n.insp_reason,
      insp_retest: n.insp_retest,
      insp_note: n.insp_note,
    };
  },

  async request_bill_action(env, u, { p_bill, p_kind, p_amount, p_method, p_reason }) {
    if (!['void', 'refund'].includes(p_kind)) fail('ประเภทคำขอไม่ถูกต้อง');
    if (!s(p_reason).trim()) fail('กรุณาระบุเหตุผล');
    const b = await getBill(env, p_bill);
    if (!b || !canSee(u, b.branch_id as number)) fail('ไม่พบบิล หรือไม่มีสิทธิ์');
    if (b.status === 'void') fail('บิลนี้ถูกยกเลิกไปแล้ว');
    if (await env.DB.prepare(`select 1 from bill_requests where bill_id=? and status='pending'`).bind(b.id).first()) {
      fail('บิลนี้มีคำขอที่รออนุมัติอยู่แล้ว');
    }
    if (await env.DB.prepare(`select 1 from payments where bill_id=? and kind='pay' and verified=0 and rejected=0`).bind(b.id).first()) {
      fail('บิลนี้มีเงินโอนรอตรวจสอบ กรุณายืนยันหรือปฏิเสธเงินโอนก่อน');
    }

    const paid = await netPaid(env, b.id as number);
    const amt = +p_amount || 0;
    if (p_kind === 'refund') {
      if (amt <= 0) fail('จำนวนเงินที่คืนต้องมากกว่า 0');
      if (amt > paid + 0.005) fail(`คืนเงินได้ไม่เกินยอดที่รับไว้ ${paid} บาท`);
    }
    const why = s(p_reason).trim();
    try {
      await env.DB.batch([
        env.DB.prepare(
          'insert into bill_requests (bill_id,branch_id,kind,amount,method,reason,requested_by,requested_uid) values (?,?,?,?,?,?,?,?)',
        ).bind(b.id, b.branch_id, p_kind, p_kind === 'void' ? paid : amt, s(p_method) || 'เงินสด', why, u.name, u.uid),
        edit(env, b.id as number, (p_kind === 'void' ? 'ขอยกเลิกบิล' : `ขอคืนเงิน ${money(amt)} บาท`) + ' เหตุผล: ' + why, u.name),
      ]);
    } catch (e) {
      if (/UNIQUE/.test(String((e as Error)?.message || e))) fail('บิลนี้มีคำขอที่รออนุมัติอยู่แล้ว');
      throw e;
    }

    const r = (await env.DB.prepare(`select * from bill_requests where bill_id=? and status='pending'`).bind(b.id).first<Row>())!;
    await logRows(env, u, [['bill_requests', 'insert', null, r]]);
    return { id: r.id, status: 'pending' };
  },

  async decide_bill_action(env, u, { p_id, p_approve, p_note, p_drawer }) {
    if (!isMgr(u)) fail('อนุมัติได้เฉพาะเจ้าของร้าน/หัวหน้าสาขา', 403);
    const r = await env.DB.prepare('select * from bill_requests where id=?').bind(p_id).first<Row>();
    if (!r || !canSee(u, r.branch_id as number)) fail('ไม่พบคำขอ');
    if (r.status !== 'pending') fail(`คำขอนี้ดำเนินการไปแล้ว (${r.status})`);
    if (u.role === 'head' && r.requested_uid === u.uid) fail('หัวหน้าสาขาอนุมัติคำขอของตัวเองไม่ได้ ให้ผู้อื่นอนุมัติ');
    const b = await getBill(env, r.bill_id as number);
    if (!b) fail('ไม่พบบิล');
    await assertUnlocked(env, [bkkDate(b.bill_at as string)]);

    const note = s(p_note).trim() || null;
    const at = now();
    const kindTh = r.kind === 'void' ? 'ยกเลิกบิล' : 'คืนเงิน';

    // เงื่อนไข status='pending' ในคำสั่ง update กันการอนุมัติ/ปฏิเสธซ้ำพร้อมกันสองเครื่อง
    if (!p_approve) {
      try {
        await env.DB.batch([
          env.DB.prepare(
            `update bill_requests set status=case when status='pending' then 'rejected' else 'x' end,decided_by=?,decided_at=?,decide_note=? where id=?`,
          ).bind(u.name, at, note, p_id),
          edit(env, r.bill_id as number, 'ไม่อนุมัติคำขอ' + kindTh + (note ? ' : ' + note : ''), u.name),
        ]);
      } catch (e) {
        if (/CHECK/.test(String((e as Error)?.message || e))) fail('คำขอนี้ดำเนินการไปแล้ว');
        throw e;
      }
      await logRows(env, u, [['bill_requests', 'update', r, { ...r, status: 'rejected' }]]);
      return { id: p_id, status: 'rejected' };
    }

    if (b.status === 'void') fail('บิลนี้ถูกยกเลิกไปแล้ว');
    const w = (await env.DB.prepare(
      `select count(*) n,coalesce(sum(amount),0) s from payments where bill_id=? and kind='pay' and verified=0 and rejected=0`,
    )
      .bind(b.id)
      .first<{ n: number; s: number }>())!;
    if (w.n > 0) fail(`บิลนี้ยังมีเงินโอนรอตรวจสอบ ${w.n} รายการ (${money(w.s)} บาท) กรุณายืนยันหรือปฏิเสธก่อนอนุมัติ`);

    const paid = Number(
      (await env.DB.prepare(
        `select coalesce(sum(case when kind='refund' then -amount else amount end),0) s from payments where bill_id=? and rejected=0 and (kind='refund' or verified=1)`,
      )
        .bind(b.id)
        .first<number>('s')) || 0,
    );
    const amt = r.kind === 'void' ? Math.max(paid, 0) : Number(r.amount);
    if (amt > paid + 0.005) fail(`ยอดที่รับไว้ (ยืนยันแล้ว) ตอนนี้ ${money(paid)} บาท น้อยกว่ายอดที่ขอคืน`);

    // คำสั่งแรกเปลี่ยนสถานะคำขอ ถ้าถูกอนุมัติไปแล้วจากอีกเครื่อง จะใส่ค่าไม่ถูกต้องให้ชน CHECK แล้วยกเลิกทั้งชุด
    const st: D1PreparedStatement[] = [
      env.DB.prepare(
        `update bill_requests set status=case when status='pending' then 'approved' else 'x' end,amount=?,decided_by=?,decided_at=?,decide_note=? where id=?`,
      ).bind(amt, u.name, at, note, p_id),
    ];
    if (amt > 0) {
      st.push(
        env.DB.prepare(
          `insert into payments (bill_id,branch_id,amount,method,by_name,verified,verified_by,verified_at,kind,request_id,note) values (?,?,?,?,?,1,?,?,'refund',?,?)`,
        ).bind(b.id, b.branch_id, amt, r.method, (r.method === 'เงินสด' && s(p_drawer).trim()) || r.requested_by || u.name, u.name, at, r.id, r.reason),
      );
    }
    if (r.kind === 'void') {
      st.push(
        env.DB.prepare(`update bills set status='void',void_reason=?,void_by=?,void_approved_by=?,void_at=? where id=?`).bind(
          r.reason,
          r.requested_by,
          u.name,
          at,
          b.id,
        ),
      );
      st.push(env.DB.prepare('update insp_queue set billed=0,bill_id=null where bill_id=?').bind(b.id));
      // ยกเลิกบิลภาษี/พ.ร.บ.: วันหมดอายุของรถกลับเป็นวันเดิม
      const back = await rollbackStmt(env, b);
      if (back) st.push(back);
    } else {
      st.push(env.DB.prepare('update bills set refund_total=refund_total+? where id=?').bind(amt, b.id));
      st.push(env.DB.prepare(statusSql).bind(b.id));
    }
    st.push(
      edit(
        env,
        b.id as number,
        (r.kind === 'void' ? 'อนุมัติยกเลิกบิล' + (amt > 0 ? ` คืนเงิน ${money(amt)} บาท` : '') : `อนุมัติคืนเงิน ${money(amt)} บาท`) +
          ` (ขอโดย ${r.requested_by})`,
        u.name,
      ),
    );

    try {
      await env.DB.batch(st);
    } catch (e) {
      if (/CHECK/.test(String((e as Error)?.message || e))) fail('คำขอนี้ดำเนินการไปแล้ว');
      throw e;
    }

    await logRows(env, u, [
      ['bill_requests', 'update', r, { ...r, status: 'approved' }],
      ['bills', 'update', b, await getBill(env, b.id as number)],
    ]);
    const alerts = await getAlertSettings(env);
    if (alerts.enabled && alerts.void_refund) {
      await pushOwnerAlert(
        env,
        `แจ้งเตือน${kindTh}: บิล ${b.bill_no} ยอด ${money(amt)} บาท อนุมัติโดย ${u.name} เหตุผล: ${s(r.reason).trim() || '-'}`,
      );
    }
    return { id: p_id, status: 'approved', amount: amt };
  },

  /** เจ้าของ: เลื่อนวันหมดอายุของรถที่ต่อภาษี/พ.ร.บ. ไปแล้วก่อนระบบเลื่อนให้เอง (p_apply=false ดูรายการก่อน) */
  async fix_expiry(env, u, { p_apply }) {
    if (u.role !== 'owner') fail('เฉพาะเจ้าของร้าน', 403);
    const list = await expiryFixes(env);
    if (!p_apply) return { n: list.length, list: list.slice(0, 50) };
    const at = now();
    const st = list.map((f) =>
      env.DB.prepare(
        `update vehicles set tax_exp=case when ? then ? else tax_exp end,prb_exp=case when ? then ? else prb_exp end,updated_at=? where id=?`,
      ).bind(f.tax ? 1 : 0, f.tax?.[1] ?? null, f.prb ? 1 : 0, f.prb?.[1] ?? null, at, f.id),
    );
    for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
    await logRows(env, u, [['vehicles', 'update', null, { id: 0, note: `เลื่อนวันหมดอายุตามบิลเดิม ${list.length} คัน` } as Row]]);
    return { n: list.length };
  },
};
