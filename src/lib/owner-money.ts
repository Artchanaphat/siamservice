import { round2 } from './format.ts';

/** แยกเงินของร้านออกจากเงินที่เก็บแทนลูกค้าแล้วต้องนำส่งต่อ (ภาษี พ.ร.บ. ประกัน ค่าปรับ) */
export function monthMoney(
  mtd: { total: number; pass: number; expense: number },
  remittedRaw: number | undefined,
) {
  const remitted = round2(Number(remittedRaw) || 0);
  const shop = round2(mtd.total - mtd.pass);
  const gap = round2(mtd.pass - remitted);
  return {
    total: round2(mtd.total),
    held: round2(mtd.pass),
    shop,
    expense: round2(mtd.expense),
    left: round2(shop - mtd.expense),
    remitted,
    toRemit: Math.max(0, gap),
    overRemit: Math.max(0, -gap),
  };
}
