import type {
  ApiError,
  ApiResponse,
  ChangesResult,
  PaymentInput,
  PingResult,
  QueryPayload,
  UserRole,
} from './types.ts';
import { QueryCache } from './cache.ts';
import { generateIdempotencyKey } from './format.ts';

const AUTH_STORAGE_KEY = 'siam-auth-cf';
const API_BASE = '/api/';
const READONLY_RPCS = new Set([
  'owner_overview',
  'money_report',
  'backup_list',
  'line_secret_status',
  'line_schedule',
]);

const READ_TIMEOUT_MS = 30_000;

// อ่านอย่างเดียว แต่ต้องถามใหม่ทุกครั้ง และไม่ต้องล้างข้อมูลหน้าอื่น
const LIVE_RPCS = new Set([
  'sms_recent',
  'sms_credit',
  'sms_secret_status',
  'line_code_for',
  'expense_breakdown',
  'money_alerts',
  'ins_commission',
  'books',
  'backup_get',
]);

const cache = new QueryCache();

/** ปุ่มรีเฟรช: ให้การโหลดครั้งถัดไปอ่านจากเซิร์ฟเวอร์จริง */
export function clearQueryCache(): void {
  cache.clear();
}

/** ออกจากระบบ: ล้างข้อมูลของผู้ใช้เดิมทั้งหมด */
export function resetQueryCache(): void {
  cache.reset();
}

/** เครื่องอื่นแก้ข้อมูล: แสดงของเดิมไว้ก่อน แล้วเช็กใหม่ */
export function markCacheStale(): void {
  cache.markStale();
}

/** เรียกเมื่อเช็กเบื้องหลังแล้วพบว่าข้อมูลเปลี่ยน */
export function setDataChangedHandler(cb: (() => void) | null): void {
  cache.onChanged = cb;
}

type UnauthorizedCallback = (thaiMessage: string) => void;

let unauthorizedHandler: UnauthorizedCallback | null = null;
let sessionExpiredNotified = false;
let currentRoleForErrors: UserRole | null = null;

/**
 * Registers a global callback invoked whenever an authenticated API request receives HTTP 401.
 * The callback receives a Thai message suitable for redirecting to the login screen.
 */
export function setUnauthorizedHandler(cb: UnauthorizedCallback | null): void {
  unauthorizedHandler = cb;
}

export function setCurrentUserRole(role: UserRole | null): void {
  currentRoleForErrors = role;
}

/**
 * Maps backend / network / HTTP errors into clear, friendly Thai messages.
 * Exact parity with v1-legacy `friendlyErr()`.
 */
export function friendlyErr(
  err: unknown,
  fallback = 'ดำเนินการไม่สำเร็จ กรุณาลองใหม่อีกครั้ง',
): string {
  const raw =
    typeof err === 'string'
      ? err
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : String(err ?? '');
  const m = raw.trim();

  if (/401|unauthorized|jwt|session|หมดอายุ/i.test(m)) {
    return 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่';
  }
  if (/fetch|network|load failed|timeout|อินเทอร์เน็ต|เชื่อมต่อเซิร์ฟเวอร์ไม่ได้/i.test(m)) {
    return 'เชื่อมต่อระบบไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่';
  }
  if (/permission|policy|403|forbidden|ไม่มีสิทธิ์/i.test(m)) {
    return 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้';
  }
  if (/duplicate|unique|23505/i.test(m)) {
    return 'มีข้อมูลนี้อยู่ในระบบแล้ว';
  }
  if (/ยังไม่ได้รัน\s+\d+[\w-]*\.sql/i.test(m)) {
    return currentRoleForErrors === 'owner'
      ? m
      : 'ระบบยังไม่ได้ตั้งค่าฟังก์ชันนี้ กรุณาแจ้งเจ้าของร้าน';
  }
  if (/^[\u0E00-\u0E7F]/.test(m) && !/ERROR:|SELECT |INSERT |UPDATE |DELETE |SQLITE|PGRST/i.test(m)) {
    return m;
  }
  return fallback;
}

/**
 * Persistent idempotency key store keyed by attempt identifier (e.g. `${billId}|${paid}`).
 * Ensures retries after transient network errors reuse the same key and never double-write.
 */
export class IdempotencyStore {
  private readonly keys = new Map<string, string>();

  getOrCreate(attemptKey: string): string {
    let existing = this.keys.get(attemptKey);
    if (!existing) {
      existing = generateIdempotencyKey();
      this.keys.set(attemptKey, existing);
    }
    return existing;
  }

  clear(attemptKey: string): void {
    this.keys.delete(attemptKey);
  }

  clearAll(): void {
    this.keys.clear();
  }
}

export const idempotencyStore = new IdempotencyStore();
export const createIdempotencyKey = generateIdempotencyKey;

function getStoredToken(): string | null {
  try {
    const raw =
      window.sessionStorage.getItem(AUTH_STORAGE_KEY) ||
      window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { token?: string };
    return parsed.token || null;
  } catch {
    return null;
  }
}

function saveToken(token: string, remember: boolean): void {
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
    window.sessionStorage.removeItem(AUTH_STORAGE_KEY);
    const target = remember ? window.localStorage : window.sessionStorage;
    target.setItem(AUTH_STORAGE_KEY, JSON.stringify({ token }));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStoredToken(): void {
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
    window.sessionStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function hasStoredToken(): boolean {
  return Boolean(getStoredToken());
}

function handleUnauthorized(): void {
  clearStoredToken();
  cache.reset();
  if (sessionExpiredNotified) return;
  sessionExpiredNotified = true;
  unauthorizedHandler?.('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
}

async function postJson<T>(
  path: string,
  body?: unknown,
  rawContentType?: string,
  timeoutMs = 0,
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {
    'content-type': rawContentType || 'application/json',
  };
  const token = getStoredToken();
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }

  let res: Response;
  // คำขออ่านอย่างเดียว: ตัดที่ timeoutMs แล้วบอกให้ลองใหม่ ไม่ให้หน้าจอหมุนค้างไม่จบ
  const ctl = timeoutMs > 0 ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : 0;
  try {
    res = await fetch(API_BASE + path, {
      method: 'POST',
      headers,
      body: rawContentType ? (body as BodyInit) : JSON.stringify(body ?? {}),
      signal: ctl?.signal,
    });
  } catch {
    clearTimeout(timer);
    if (ctl?.signal.aborted) {
      return { data: null, error: { message: 'ระบบตอบช้าเกินไป กรุณากดลองใหม่อีกครั้ง' } };
    }
    return {
      data: null,
      error: { message: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบอินเทอร์เน็ต' },
    };
  }

  let json: { data?: T; error?: ApiError } & Record<string, unknown>;
  try {
    json = (await res.json()) as { data?: T; error?: ApiError } & Record<string, unknown>;
    clearTimeout(timer);
  } catch {
    clearTimeout(timer);
    if (ctl?.signal.aborted) {
      return { data: null, error: { message: 'ระบบตอบช้าเกินไป กรุณากดลองใหม่อีกครั้ง' } };
    }
    if (res.status === 401 && path !== 'auth/login') {
      handleUnauthorized();
    }
    return {
      data: null,
      error: {
        status: res.status,
        message:
          res.status === 401
            ? 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่'
            : `เซิร์ฟเวอร์ตอบกลับผิดพลาด (${res.status})`,
      },
    };
  }

  if (res.status === 401 && path !== 'auth/login') {
    handleUnauthorized();
  }

  if (res.ok && path === 'auth/login') {
    sessionExpiredNotified = false;
  }

  if (json.error) {
    return {
      data: null,
      error: { message: json.error.message || 'เกิดข้อผิดพลาด', status: res.status },
    };
  }

  return {
    data: (json.data !== undefined ? json.data : (json as unknown as T)),
    error: null,
  };
}

/**
 * Unwraps an ApiResponse or throws a friendly Error.
 */
export function unwrap<T>(res: ApiResponse<T>): T {
  if (res.error) {
    throw new Error(res.error.message);
  }
  return res.data as T;
}

/**
 * Fluent typed query builder matching the `/api/q` wire contract.
 */
export class QueryBuilder<T = Record<string, unknown>> implements PromiseLike<ApiResponse<T>> {
  private readonly payload: QueryPayload;
  private mode: 'many' | 'single' | 'maybe' = 'many';
  private prefetch = false;

  constructor(table: string) {
    this.payload = { t: table, op: 'select', sel: '*', f: [], ord: [] };
  }

  select(columns = '*'): this {
    if (this.payload.op === 'select') this.payload.sel = columns;
    else this.payload.ret = columns;
    return this;
  }

  insert(values: Record<string, unknown> | Array<Record<string, unknown>>): this {
    this.payload.op = 'insert';
    this.payload.vals = values;
    return this;
  }

  upsert(
    values: Record<string, unknown> | Array<Record<string, unknown>>,
    opts?: { onConflict?: string },
  ): this {
    this.payload.op = 'upsert';
    this.payload.vals = values;
    this.payload.conflict = opts?.onConflict ?? null;
    return this;
  }

  update(values: Record<string, unknown>): this {
    this.payload.op = 'update';
    this.payload.vals = values;
    return this;
  }

  delete(): this {
    this.payload.op = 'delete';
    return this;
  }

  private addFilter(col: string, op: string, val: unknown): this {
    this.payload.f.push([col, op, val]);
    return this;
  }

  eq(col: string, val: unknown): this {
    return this.addFilter(col, 'eq', val);
  }

  neq(col: string, val: unknown): this {
    return this.addFilter(col, 'neq', val);
  }

  gt(col: string, val: unknown): this {
    return this.addFilter(col, 'gt', val);
  }

  gte(col: string, val: unknown): this {
    return this.addFilter(col, 'gte', val);
  }

  lt(col: string, val: unknown): this {
    return this.addFilter(col, 'lt', val);
  }

  lte(col: string, val: unknown): this {
    return this.addFilter(col, 'lte', val);
  }

  in(col: string, vals: unknown[]): this {
    return this.addFilter(col, 'in', vals);
  }

  is(col: string, val: null | boolean): this {
    return this.addFilter(col, 'is', val);
  }

  contains(col: string, val: unknown): this {
    return this.addFilter(col, 'cs', val);
  }

  filter(col: string, op: string, val: unknown): this {
    return this.addFilter(col, op, val);
  }

  or(expr: string): this {
    this.payload.or = expr;
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }): this {
    this.payload.ord.push([col, opts?.ascending !== false]);
    return this;
  }

  limit(n: number): this {
    this.payload.lim = n;
    return this;
  }

  range(from: number, to: number): this {
    this.payload.rng = [from, to];
    return this;
  }

  single(): QueryBuilder<T extends Array<infer U> ? U : T> {
    this.mode = 'single';
    return this as unknown as QueryBuilder<T extends Array<infer U> ? U : T>;
  }

  maybeSingle(): QueryBuilder<(T extends Array<infer U> ? U : T) | null> {
    this.mode = 'maybe';
    return this as unknown as QueryBuilder<(T extends Array<infer U> ? U : T) | null>;
  }

  /** โหลดรอไว้ ไม่นับว่าผู้ใช้เปิดหน้านั้น */
  background(): Promise<ApiResponse<T>> {
    this.prefetch = true;
    return this.run();
  }

  async run(): Promise<ApiResponse<T>> {
    const isSelect = this.payload.op === 'select';
    let res: ApiResponse<unknown>;
    if (isSelect) {
      const key = `q:${JSON.stringify(this.payload)}`;
      // อ่านทีละแถวเพื่อเอาไปแก้ ต้องได้ค่าล่าสุดเสมอ
      res = await cache.get(key, () => postJson<unknown>('q', this.payload), {
        allowStale: this.mode !== 'single',
        prefetch: this.prefetch,
      });
    } else {
      res = await postJson<unknown>('q', this.payload);
      if (!res.error) cache.afterWrite();
    }
    if (res.error || this.mode === 'many') {
      return res as ApiResponse<T>;
    }
    const rows = Array.isArray(res.data) ? res.data : res.data == null ? [] : [res.data];
    if (this.mode === 'single' && rows.length !== 1) {
      return {
        data: null,
        error: { message: rows.length ? 'พบข้อมูลมากกว่า 1 แถว' : 'ไม่พบข้อมูล' },
      };
    }
    return { data: (rows[0] ?? null) as T, error: null };
  }

  then<TResult1 = ApiResponse<T>, TResult2 = never>(
    onfulfilled?: ((value: ApiResponse<T>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.run().then(onfulfilled, onrejected);
  }
}

export const api = {
  from<T = Record<string, unknown>>(table: string): QueryBuilder<T[]> {
    return new QueryBuilder<T[]>(table);
  },

  async rpc<TRes = unknown>(
    fn: string,
    args: Record<string, unknown> = {},
    prefetch = false,
  ): Promise<ApiResponse<TRes>> {
    if (READONLY_RPCS.has(fn)) {
      const key = `rpc:${fn}:${JSON.stringify(args)}`;
      return cache.get(key, () => postJson<unknown>(`rpc/${fn}`, args, undefined, READ_TIMEOUT_MS), { prefetch }) as Promise<
        ApiResponse<TRes>
      >;
    }
    // อ่านอย่างเดียวตัดที่ 30 วินาที คำสั่งบันทึกไม่ตัด (ไม่ให้กดซ้ำแล้วบันทึกซ้อน)
    const res = await postJson<TRes>(`rpc/${fn}`, args, undefined, LIVE_RPCS.has(fn) && fn !== 'backup_get' ? READ_TIMEOUT_MS : 0);
    if (!res.error && !LIVE_RPCS.has(fn)) cache.afterWrite();
    return res;
  },

  auth: {
    async login(
      username: string,
      password: string,
      remember = true,
    ): Promise<ApiResponse<{ token: string; user: { id: string } }>> {
      const res = await postJson<{ token: string; user: { id: string } }>('auth/login', {
        username: username.trim().replace(/@siam\.app$/i, ''),
        password,
        remember,
      });
      if (!res.error && res.data?.token) {
        saveToken(res.data.token, remember);
      }
      return res;
    },

    async me(): Promise<ApiResponse<{ user: { id: string } | null }>> {
      if (!hasStoredToken()) return { data: { user: null }, error: null };
      return postJson<{ user: { id: string } | null }>('auth/me');
    },

    async logout(): Promise<ApiResponse<{ ok: boolean }>> {
      const res = hasStoredToken()
        ? await postJson<{ ok: boolean }>('auth/logout')
        : { data: { ok: true }, error: null };
      clearStoredToken();
      cache.reset();
      return res;
    },

    changePassword(password: string): Promise<ApiResponse<{ ok: boolean }>> {
      return postJson<{ ok: boolean }>('auth/password', { password });
    },
  },

  files: {
    upload(
      bucket: string,
      filePath: string,
      file: Blob | File,
      contentType?: string,
    ): Promise<ApiResponse<{ path: string }>> {
      return postJson<{ path: string }>(
        `files/upload/${bucket}/${filePath}`,
        file,
        contentType || file.type || 'application/octet-stream',
      );
    },

    async sign(bucket: string, filePath: string): Promise<ApiResponse<{ signedUrl: string }>> {
      const res = await postJson<Array<{ path: string; signedUrl: string }>>(`files/sign/${bucket}`, {
        paths: [filePath],
      });
      if (res.error) return { data: null, error: res.error };
      return { data: { signedUrl: res.data?.[0]?.signedUrl || '' }, error: null };
    },

    signMany(
      bucket: string,
      paths: string[],
    ): Promise<ApiResponse<Array<{ path: string; signedUrl: string }>>> {
      return postJson<Array<{ path: string; signedUrl: string }>>(`files/sign/${bucket}`, { paths });
    },

    remove(bucket: string, paths: string[]): Promise<ApiResponse<{ ok: boolean }>> {
      return postJson<{ ok: boolean }>(`files/remove/${bucket}`, { paths });
    },
  },

  async changes(since = 0): Promise<ApiResponse<ChangesResult>> {
    const token = getStoredToken();
    if (!token) return { data: null, error: { message: 'กรุณาเข้าสู่ระบบใหม่', status: 401 } };
    try {
      const res = await fetch(`${API_BASE}changes?since=${since}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const json = (await res.json()) as ChangesResult & { error?: ApiError };
      if (res.status === 401) handleUnauthorized();
      if (json.error) return { data: null, error: json.error };
      return { data: json, error: null };
    } catch {
      return { data: null, error: { message: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบอินเทอร์เน็ต' } };
    }
  },

  async ping(full = false): Promise<ApiResponse<PingResult>> {
    const headers: Record<string, string> = {};
    const token = getStoredToken();
    if (token) headers.authorization = `Bearer ${token}`;
    try {
      const res = await fetch(`${API_BASE}ping${full ? '?full=1' : ''}`, { headers });
      const json = (await res.json()) as PingResult & { error?: ApiError };
      if (json.error) return { data: null, error: json.error };
      return { data: json, error: null };
    } catch {
      return { data: null, error: { message: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบอินเทอร์เน็ต' } };
    }
  },

  bills: {
    create(payload: Record<string, unknown>) {
      return api.rpc<{
        id: number;
        bill_no: string;
        customer_id: number;
        vehicle_id: number;
        dup: boolean;
        pay_ids: number[];
      }>('create_bill', { p: payload });
    },

    addPayments(billId: number, payments: PaymentInput[], idempotencyKey: string) {
      return api.rpc<{ dup: boolean; pay_ids: number[] }>('add_payments', {
        p_bill: billId,
        p_pays: payments.map((p) => ({
          amount: p.amount,
          method: p.method,
          by_name: p.by_name || '',
          wait: Boolean(p.wait),
        })),
        p_key: idempotencyKey,
      });
    },

    verifyPayment(paymentId: number) {
      return api.rpc<{
        id: number;
        verified: boolean;
        verified_by: string;
        verified_at: string;
      }>('verify_payment', { p_id: paymentId });
    },

    rejectPayment(paymentId: number, reason: string) {
      return api.rpc<{
        id: number;
        rejected: boolean;
        rejected_by: string;
        rejected_at: string;
      }>('reject_payment', { p_id: paymentId, p_reason: reason });
    },

    edit(payload: Record<string, unknown>) {
      return api.rpc<{ ok: boolean; by: string }>('edit_bill', { p: payload });
    },

    markDelivered(billId: number, undo = false) {
      return api.rpc<{ delivered_at: string | null; delivered_by?: string }>('mark_delivered', {
        p_bill: billId,
        p_undo: undo,
      });
    },

    setInspResult(params: {
      billId: number;
      result: 'pass' | 'fail' | '';
      reason?: string;
      retest?: string;
      note?: string;
    }) {
      return api.rpc('set_insp_result', {
        p_bill: params.billId,
        p_result: params.result,
        p_reason: params.reason ?? null,
        p_retest: params.retest ?? null,
        p_note: params.note ?? null,
      });
    },

    requestAction(params: {
      billId: number;
      kind: 'void' | 'refund';
      amount: number;
      method: string;
      reason: string;
    }) {
      return api.rpc<{ id: number; status: string }>('request_bill_action', {
        p_bill: params.billId,
        p_kind: params.kind,
        p_amount: params.amount,
        p_method: params.method,
        p_reason: params.reason,
      });
    },

    decideAction(requestId: number, approve: boolean, note = '', drawer = '') {
      return api.rpc('decide_bill_action', {
        p_id: requestId,
        p_approve: approve,
        p_note: note,
        p_drawer: drawer,
      });
    },
  },
};
