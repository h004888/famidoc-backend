/**
 * E2-B: Backfill `billing_snapshot.pricing.totalPriceVnd` cho hợp đồng cũ thiếu tổng tiền,
 * lấy từ `medical_contracts.total_amount` (giá đã chốt trên hợp đồng).
 *
 * Chạy dry-run:  npx ts-node scripts/backfill-contract-snapshot-total.ts
 * Áp dụng thật:  npx ts-node scripts/backfill-contract-snapshot-total.ts --apply
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const apply = process.argv.includes('--apply');

  const rows = await prisma.$queryRaw<
    Array<{ id: string; contract_number: string; total_amount: unknown }>
  >`
    SELECT id, contract_number, total_amount
    FROM medical_contracts
    WHERE billing_snapshot IS NOT NULL
      AND billing_snapshot ? 'pricing'
      AND (billing_snapshot -> 'pricing' ->> 'totalPriceVnd') IS NULL
      AND total_amount > 0
    ORDER BY created_at ASC
  `;

  if (rows.length === 0) {
    console.log('Không có hợp đồng nào cần backfill.');
    return;
  }

  console.log(`Tìm thấy ${rows.length} hợp đồng cần backfill:`);
  for (const r of rows) {
    console.log(`  - ${r.contract_number} (total_amount=${String(r.total_amount)})`);
  }

  if (!apply) {
    console.log('DRY-RUN: thêm --apply để ghi dữ liệu.');
    return;
  }

  let updated = 0;
  for (const r of rows) {
    const amount = Number(r.total_amount);
    if (!Number.isSafeInteger(amount) || amount <= 0) continue;
    await prisma.$executeRaw`
      UPDATE medical_contracts
      SET billing_snapshot = jsonb_set(
        billing_snapshot,
        '{pricing,totalPriceVnd}',
        to_jsonb(${amount}::numeric),
        true
      )
      WHERE id = ${r.id}::uuid
        AND (billing_snapshot -> 'pricing' ->> 'totalPriceVnd') IS NULL
    `;
    updated += 1;
  }
  console.log(`Đã cập nhật ${updated}/${rows.length} hợp đồng.`);
}

main()
  .catch((error) => {
    console.error('Backfill thất bại:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
