import { Hono } from 'hono';
import type { AppEnv } from '../env.ts';
import { forget, need, who } from '../lib/auth.ts';
import { runSelect, runWrite, type SelectQuery, type WriteQuery } from '../lib/db.ts';

export const queryRoute = new Hono<AppEnv>();

queryRoute.post('/q', async (c) => {
  const u = need(await who(c.env, c.req.raw));
  const q = (await c.req.json()) as ({ op: 'select' } & SelectQuery) | WriteQuery;
  if (q.op === 'select') {
    return c.json({ data: await runSelect(c.env, u, q) });
  }
  const d = await runWrite(c.env, u, q);
  if (q.t === 'staff') forget();
  return c.json({ data: d });
});

// ซิงก์ข้ามเครื่อง: รายการที่เปลี่ยนหลังลำดับ since
queryRoute.all('/changes', async (c) => {
  const u = need(await who(c.env, c.req.raw));
  const since = +(c.req.query('since') || 0) || 0;
  if (!since) {
    const seq = await c.env.DB.prepare('select coalesce(max(seq),0) s from changes').first<number>('s');
    return c.json({ seq, rows: [] });
  }
  const r = await c.env.DB.prepare('select seq,tbl,row_id,branch_id,bill_id from changes where seq>? order by seq limit 500')
    .bind(since)
    .all<{ seq: number; tbl: string; row_id: string; branch_id: number | null; bill_id: number | null }>();
  const rows = r.results.filter((x) => u.role === 'owner' || u.role === 'acct' || x.branch_id == null || +x.branch_id === Number(u.branch));
  return c.json({ seq: r.results.length ? r.results[r.results.length - 1].seq : since, rows });
});
