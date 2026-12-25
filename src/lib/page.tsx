import { lazy, useState, type ComponentType } from 'react';

/**
 * หน้าที่โหลดโค้ดเมื่อใช้ ถ้าโค้ดมาแล้วแสดงทันที
 * lazy() เฉยๆ จะขึ้น "กำลังเปิดหน้าจอ" ค้างอย่างน้อย 0.3 วินาที แม้โค้ดโหลดไว้แล้ว
 */
export function page<P extends object>(load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | null = null;
  const preload = () => load().then((c) => (ready = c));
  const Lazy = lazy(() => preload().then((c) => ({ default: c }))) as unknown as ComponentType<P>;
  function Page(props: P) {
    const [Component] = useState<ComponentType<P>>(() => ready ?? Lazy);
    return <Component {...props} />;
  }
  return Object.assign(Page, { preload });
}
