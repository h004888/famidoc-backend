import '../src/core/config/load-environment';
import { PrismaClient } from '@prisma/client';
import { inferUnit } from '../src/modules/drug-catalog/drug-catalog-import.util';

async function main() {
  const prisma = new PrismaClient();
  try {
    const items = await prisma.drugCatalogItem.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, dosageForm: true, packaging: true, unit: true },
    });

    let updated = 0;
    for (const item of items) {
      const nextUnit = inferUnit(item.dosageForm, item.packaging ?? undefined);
      if (nextUnit !== item.unit) {
        await prisma.drugCatalogItem.update({
          where: { id: item.id },
          data: { unit: nextUnit },
        });
        updated += 1;
      }
    }

    console.log(
      JSON.stringify({ totalActive: items.length, updated }, null, 2),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
