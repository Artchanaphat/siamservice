import type { SettingsTab } from '../pages/SettingsPage.tsx';
import type { AuthUser, NavPage } from './types.ts';

/** หน้าที่เปิดอยู่เก็บไว้ท้ายที่อยู่เว็บ เช่น #close รีเฟรชแล้วจึงอยู่หน้าเดิม และปุ่มย้อนกลับใช้ได้ */
const PAGES: NavPage[] = [
  'home', 'add', 'queue', 'track', 'dlt', 'close', 'expense', 'remit', 'owner', 'report', 'books',
  'income', 'docs', 'inst', 'cust', 'bell', 'settings',
];
const TABS: SettingsTab[] = ['branch', 'staff', 'rates', 'sms', 'line', 'system', 'audit'];
const OWNER_PAGES: NavPage[] = ['owner', 'report', 'books', 'settings'];
const MGR_PAGES: NavPage[] = ['remit'];

export interface Route {
  page: NavPage;
  tab: SettingsTab;
}

export function hashFor(page: NavPage, tab: SettingsTab): string {
  if (page === 'settings' || page === 'backup' || page === 'audit') return `#settings/${tab}`;
  if (page === 'dash') return '#home';
  if (page === 'calc') return '#add';
  return `#${page}`;
}

export function routeFromHash(hash: string, role: AuthUser['role'] | undefined): Route {
  const [name, sub] = hash.replace(/^#/, '').split('/');
  const known = PAGES.find((p) => p === name) ?? 'home';
  const page =
    role === 'acct'
      ? known === 'report' ? 'report' : 'books'
      : OWNER_PAGES.includes(known) && role !== 'owner'
        ? 'home'
        : MGR_PAGES.includes(known) && role !== 'owner' && role !== 'head'
          ? 'close'
          : known;
  const tab = (page === 'settings' && TABS.find((t) => t === sub)) || 'branch';
  return { page, tab };
}
