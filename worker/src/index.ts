// siam-api: หลังบ้านบน Cloudflare Workers (Hono + TypeScript)
// ตัวแปร: env.DB = D1 (siam-db), env.FILES = R2 (siam-files)
import { Hono } from 'hono';
import type { AppEnv, Env } from './env.ts';
import { HttpError } from './lib/auth.ts';
import { runCron } from './lib/notify.ts';
import { migrate } from './lib/schema.ts';
import { authRoute } from './routes/auth.ts';
import { filesRoute } from './routes/files.ts';
import { lineRoute } from './routes/line.ts';
import { pingRoute } from './routes/ping.ts';
import { queryRoute } from './routes/query.ts';
import { rpcRoute } from './routes/rpc.ts';

export const app = new Hono<AppEnv>();

// ตรวจโครงฐานข้อมูล D1 อัตโนมัติ + ปิด cache สำหรับ JSON API
app.use('/api/*', async (c, next) => {
  await migrate(c.env);
  await next();
  if (!c.res.headers.has('cache-control')) {
    c.res.headers.set('cache-control', 'no-store');
  }
});

app.route('/api/ping', pingRoute);
app.route('/api/auth', authRoute);
app.route('/api/rpc', rpcRoute);
app.route('/api/files', filesRoute);
app.route('/api', lineRoute);
app.route('/api', queryRoute);

app.notFound((c) => {
  const path = new URL(c.req.url).pathname.replace(/^\/api\/?/, '');
  return c.json({ error: { message: 'ไม่พบเส้นทาง ' + path } }, 404, { 'cache-control': 'no-store' });
});

app.onError((e, c) => {
  const msgRaw = e.message || String(e);
  const status = e instanceof HttpError ? e.status : /constraint|UNIQUE|CHECK/i.test(msgRaw) ? 409 : 500;
  let msg = msgRaw;
  if (/UNIQUE constraint failed: vehicles\.plate/.test(msg)) msg = 'ทะเบียนรถนี้มีในระบบแล้ว';
  if (status === 500) console.error(c.req.path, e);
  return c.json({ error: { message: msg } }, status as 400 | 401 | 403 | 404 | 409 | 500, { 'cache-control': 'no-store' });
});

export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(
      (async () => {
        await migrate(env);
        await runCron(env);
      })(),
    );
  },
};
