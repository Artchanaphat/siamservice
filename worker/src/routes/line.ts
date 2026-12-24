import { Hono } from 'hono';
import type { AppEnv } from '../env.ts';
import { cron, lineWebhook } from '../lib/notify.ts';

export const lineRoute = new Hono<AppEnv>();

lineRoute.post('/line-webhook', async (c) => lineWebhook(c.env, c.req.raw));
lineRoute.all('/cron', async (c) => cron(c.env, c.req.raw));
