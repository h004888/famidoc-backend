import 'dotenv/config';
import { PrismaClient, type Prisma } from '@prisma/client';
import { normalizeUploadedFilename } from '../src/core/utils/filename-encoding.util';

interface LegalDocEntry {
  fileName?: string;
  [key: string]: unknown;
}

function fixDocArray(raw: Prisma.JsonValue | null): {
  changed: boolean;
  items: Prisma.InputJsonValue | undefined;
} {
  if (!Array.isArray(raw)) {
    return { changed: false, items: undefined };
  }
  let changed = false;
  const next = raw.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const entry = item as LegalDocEntry;
    if (typeof entry.fileName !== 'string') return entry;
    const fixed = normalizeUploadedFilename(entry.fileName);
    if (fixed && fixed !== entry.fileName) {
      changed = true;
      return { ...entry, fileName: fixed };
    }
    return entry;
  });
  return { changed, items: next as Prisma.InputJsonValue };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();

  try {
    const facilities = await prisma.healthcareFacility.findMany({
      select: {
        id: true,
        facilityName: true,
        legalDocumentFiles: true,
        businessLicenseFiles: true,
      },
    });

    let updatedCount = 0;
    for (const facility of facilities) {
      const op = fixDocArray(facility.legalDocumentFiles);
      const biz = fixDocArray(facility.businessLicenseFiles);
      if (!op.changed && !biz.changed) continue;

      updatedCount += 1;
      console.log(
        `[${apply ? 'APPLY' : 'DRY-RUN'}] Facility ${facility.id} (${facility.facilityName})`,
      );
      if (apply) {
        await prisma.healthcareFacility.update({
          where: { id: facility.id },
          data: {
            ...(op.changed && op.items ? { legalDocumentFiles: op.items } : {}),
            ...(biz.changed && biz.items ? { businessLicenseFiles: biz.items } : {}),
          },
        });
      }
    }

    console.log(
      `Done. ${updatedCount} facility record(s) ${apply ? 'updated' : 'need update'}.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main();
