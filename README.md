# ตรอ.สยามเซอร์วิส

ระบบหลังร้านสถานตรวจสภาพรถเอกชน (เว็บแอปไฟล์เดียว `index.html`) ทำงานบน **Cloudflare Pages + Worker + D1 + R2**

- `index.html` — ตัวแอปทั้งหมด (HTML/CSS/JS) เสิร์ฟตรงผ่าน Cloudflare Pages (`https://siamservice.pages.dev`)
- `cf/` — API backend และ RPC หลัก (เชื่อมต่อ D1 และ R2)
- `worker/` — Cloudflare Worker (`siam-api`) + Cron งานอัตโนมัติ (LINE สรุปประจำวัน, เตือนลูกค้า, สำรองข้อมูล)
- `functions/` — Cloudflare Pages Functions proxy ไปยัง Worker
- `tools/` — เครื่องมือตรวจ CSS (`css-audit.js`, `css-fp.js`, `css-clean.js`)
- `db/` — สคริปต์ SQL เดิมสำหรับ Supabase (โหมดย้อนหลัง `?cf=0`)
- `HANDOFF.md` — คู่มือโครงสร้างระบบและประวัติการพัฒนา
