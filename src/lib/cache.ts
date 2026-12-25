import type { ApiResponse } from './types.ts';

export const FRESH_MS = 60_000;
export const MAX_STALE_MS = 10 * 60_000;
const WARM_RECENT_MS = 5 * 60_000;
const WARM_DELAY_MS = 1_500;
const WARM_MAX = 12;

type Fetcher = () => Promise<ApiResponse<unknown>>;

interface Entry {
  data: unknown;
  ts: number;
  stale: boolean;
}

/**
 * แคชข้อมูลที่อ่านจากเซิร์ฟเวอร์ แสดงของเดิมทันทีแล้วเช็กของใหม่เบื้องหลัง
 * - ข้อมูลอายุไม่เกิน 1 นาที: ใช้ได้เลย
 * - เก่ากว่านั้น หรือเครื่องอื่นแก้ข้อมูล: คืนของเดิมทันที ถ้าของใหม่ต่างกันจะเรียก onChanged ครั้งเดียวเมื่อครบทุกชุด
 * - เครื่องนี้เพิ่งบันทึก: ทิ้งของเดิมทั้งหมด ไม่แสดงยอดก่อนบันทึก
 */
export class QueryCache {
  onChanged: (() => void) | null = null;
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<ApiResponse<unknown>>>();
  private readonly used = new Map<string, { at: number; fetcher: Fetcher }>();
  private readonly checking = new Set<string>();
  private changed = false;
  private warmTimer: ReturnType<typeof setTimeout> | null = null;

  get(
    key: string,
    fetcher: Fetcher,
    opts: { allowStale?: boolean; prefetch?: boolean } = {},
  ): Promise<ApiResponse<unknown>> {
    const now = Date.now();
    if (!opts.prefetch && opts.allowStale !== false) this.used.set(key, { at: now, fetcher });
    const hit = this.entries.get(key);
    const age = hit ? now - hit.ts : Infinity;
    if (hit && !hit.stale && age < FRESH_MS) return Promise.resolve({ data: hit.data, error: null });

    const running = this.inflight.get(key);
    if (hit && age < MAX_STALE_MS && opts.allowStale !== false) {
      if (!running) {
        this.checking.add(key);
        void this.fetch(key, fetcher);
      }
      return Promise.resolve({ data: hit.data, error: null });
    }
    return running ?? this.fetch(key, fetcher);
  }

  /** เครื่องอื่นแก้ข้อมูล: ของเดิมยังแสดงได้ระหว่างรอ แต่ต้องเช็กใหม่ */
  markStale(): void {
    for (const e of this.entries.values()) e.stale = true;
    this.dropRunning();
  }

  /** เครื่องนี้เพิ่งบันทึก: ทิ้งทั้งหมด แล้วโหลดชุดที่เพิ่งใช้กลับมารอไว้ */
  afterWrite(): void {
    this.entries.clear();
    this.dropRunning();
    if (this.warmTimer) clearTimeout(this.warmTimer);
    this.warmTimer = setTimeout(() => this.warm(), WARM_DELAY_MS);
  }

  /** ปุ่มรีเฟรช: บังคับอ่านจากเซิร์ฟเวอร์ */
  clear(): void {
    this.entries.clear();
    this.dropRunning();
  }

  /** ออกจากระบบ: ไม่ให้เหลือข้อมูลของคนก่อน */
  reset(): void {
    this.clear();
    this.used.clear();
    if (this.warmTimer) clearTimeout(this.warmTimer);
    this.warmTimer = null;
  }

  private dropRunning(): void {
    this.inflight.clear();
    this.checking.clear();
    this.changed = false;
  }

  private warm(): void {
    this.warmTimer = null;
    const now = Date.now();
    const recent = [...this.used].filter(([, u]) => now - u.at < WARM_RECENT_MS);
    this.used.clear();
    for (const [k, u] of recent) this.used.set(k, u);
    recent
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, WARM_MAX)
      .forEach(([k, u]) => void this.get(k, u.fetcher, { prefetch: true }));
  }

  private fetch(key: string, fetcher: Fetcher): Promise<ApiResponse<unknown>> {
    const p: Promise<ApiResponse<unknown>> = fetcher().then((res) => {
      // มีการบันทึกหรือออกจากระบบระหว่างรอ คำตอบนี้อาจเก่าแล้ว ห้ามเก็บ
      if (this.inflight.get(key) !== p) return res;
      this.inflight.delete(key);
      const old = this.entries.get(key);
      if (res.error) this.entries.delete(key);
      else this.entries.set(key, { data: res.data, ts: Date.now(), stale: false });
      if (this.checking.delete(key)) {
        if (res.error || JSON.stringify(old?.data) !== JSON.stringify(res.data)) this.changed = true;
        // รอครบทุกชุดก่อน หน้าปิดยอดจะได้ไม่คิดเงินจากของเก่าปนของใหม่
        if (this.checking.size === 0 && this.changed) {
          this.changed = false;
          this.onChanged?.();
        }
      }
      return res;
    });
    this.inflight.set(key, p);
    return p;
  }
}
