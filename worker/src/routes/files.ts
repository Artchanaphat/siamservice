import { Hono } from 'hono';
import type { AppEnv } from '../env.ts';
import { who } from '../lib/auth.ts';
import { files } from '../lib/files.ts';

export const filesRoute = new Hono<AppEnv>();

filesRoute.all('/*', async (c) => {
  const u = await who(c.env, c.req.raw);
  const url = new URL(c.req.url);
  const rest = url.pathname.replace(/^\/api\/files\/?/, '');
  const out = await files(c.env, u, c.req.raw, rest);
  if (out instanceof Response) return out;
  return c.json(out);
});
