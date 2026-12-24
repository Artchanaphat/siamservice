import { Hono } from 'hono';
import type { AppEnv } from '../env.ts';
import { fail, who } from '../lib/auth.ts';
import { RPC } from './rpc.ts';

export const pingRoute = new Hono<AppEnv>();

// วัดความเร็วฐานข้อมูล: เปิด /api/ping ในเบราว์เซอร์ได้เลย (ไม่มีข้อมูลร้าน)
pingRoute.all('/', async (c) => {
  const ms: number[] = [];
  let meta: Record<string, unknown> = {};
  for (let i = 0; i < 5; i++) {
    const t = Date.now();
    const r = await c.env.DB.prepare('select 1').all();
    ms.push(Date.now() - t);
    meta = (r.meta as Record<string, unknown>) || {};
  }
  const { duration: _d, rows_read: _rr, rows_written: _rw, changes: _ch, last_row_id: _lr, changed_db: _cd, size_after: _sa, ...where } = meta;

  let owner_ms: number | null = null;
  if (new URL(c.req.url).searchParams.has('full')) {
    const u = await who(c.env, c.req.raw);
    if (!u || u.role !== 'owner') fail('เฉพาะเจ้าของร้าน', 403);
    const t = Date.now();
    await RPC.owner_overview(c.env, u, { p_day: new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10), p_pass: [] });
    owner_ms = Date.now() - t;
  }

  const cf = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
  return c.json({
    via: c.env.ASSETS ? 'pages' : 'siam-api',
    owner_ms,
    edge: cf && cf.colo,
    db_region: (meta.served_by_region as string | undefined) || null,
    db: where,
    db_ms: ms,
    avg: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length),
  });
});
