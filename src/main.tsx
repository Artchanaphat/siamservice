import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App.tsx';

// Auto-recover once if a lazy chunk fails to load right after a new Cloudflare Pages deploy
const CHUNK_RELOAD_KEY = 'siam-chunk-reloaded';

function isChunkLoadError(err: unknown): boolean {
  const msg = String((err as { message?: string } | null)?.message || err || '');
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('Loading chunk') ||
    msg.includes('error loading dynamically imported module')
  );
}

function reloadOnceForNewVersion(): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
    if (Date.now() - last < 15_000) return false;
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  reloadOnceForNewVersion();
});

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  state = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'เกิดข้อผิดพลาดที่ไม่คาดคิด' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (isChunkLoadError(error) && reloadOnceForNewVersion()) return;
    console.error('[SiamService ErrorBoundary]', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#F6F8FB] p-6">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
            <img
              src="/logo.png"
              alt="ตรอ.สยามเซอร์วิส"
              className="mx-auto h-12 w-12 rounded-full bg-white p-0.5 shadow-sm ring-1 ring-slate-200"
            />
            <h1 className="mt-4 text-lg font-bold text-slate-900">
              ระบบเพิ่งอัปเดตเวอร์ชันใหม่
            </h1>
            <p className="mt-1.5 text-sm text-slate-500">
              กรุณากดโหลดหน้าใหม่เพื่อให้ระบบทำงานต่อเนื่องได้ทันที
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="saas-btn-primary mt-5 w-full"
            >
              โหลดหน้าใหม่
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
