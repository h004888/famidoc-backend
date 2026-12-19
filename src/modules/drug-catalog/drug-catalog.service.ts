import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../../core/auth/authenticated-request';
import { DrugCatalogErrorCode } from '../../core/constants/error-codes.constant';
import { PrismaService } from '../../core/database/prisma.service';
import { BaseApiException } from '../../core/exceptions/api.exception';
import type { DavDrugRow } from './drug-catalog-import.util';
import type { SubmitManualDrugDto } from './dtos/submit-manual-drug.dto';
import type { UpdateDrugCatalogDto } from './dtos/update-drug-catalog.dto';

@Injectable()
export class DrugCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async search(q: string, actor: AuthenticatedUser) {
    const query = (q ?? '').trim();
    if (!query) return [];

    const isDoctorActor = !actor.role || actor.role === 'DOCTOR';
    const doctor = isDoctorActor
      ? await this.prisma.doctor.findUnique({
          where: { userId: actor.id },
          select: { id: true, facilityId: true },
        })
      : null;

    const visibilityOr: Array<Record<string, unknown>> = [{ status: 'ACTIVE' }];
    if (doctor?.facilityId) {
      visibilityOr.push({
        status: 'PENDING_REVIEW',
        facilityId: doctor.facilityId,
      });
    }

    return this.prisma.drugCatalogItem.findMany({
      where: {
        AND: [
          { OR: visibilityOr },
          {
            OR: [
              { brandName: { contains: query, mode: 'insensitive' } },
              { activeIngredient: { contains: query, mode: 'insensitive' } },
              { registrationNumber: { contains: query, mode: 'insensitive' } },
            ],
          },
        ],
      },
      take: 20,
      orderBy: [{ status: 'asc' }, { brandName: 'asc' }],
    });
  }

  async importRows(rows: DavDrugRow[]) {
    let created = 0;
    let updated = 0;
    const errors: Array<{ row: number; message: string }> = [];

    for (const row of rows) {
      const existing = await this.prisma.drugCatalogItem.findUnique({
        where: { registrationNumber: row.registrationNumber },
        select: { id: true, status: true },
      });
      if (existing?.status === 'PENDING_REVIEW') {
        continue;
      }

      await this.prisma.drugCatalogItem.upsert({
        where: { registrationNumber: row.registrationNumber },
        create: {
          registrationNumber: row.registrationNumber,
          brandName: row.brandName,
          activeIngredient: row.activeIngredient,
          strength: row.strength,
          dosageForm: row.dosageForm,
          packaging: row.packaging,
          manufacturer: row.manufacturer,
          unit: row.unit,
          status: 'ACTIVE',
        },
        update: {
          brandName: row.brandName,
          activeIngredient: row.activeIngredient,
          strength: row.strength,
          dosageForm: row.dosageForm,
          packaging: row.packaging,
          manufacturer: row.manufacturer,
          unit: row.unit,
          status: 'ACTIVE',
        },
      });

      if (existing) updated += 1;
      else created += 1;
    }

    return { created, updated, errors };
  }

  async submitManual(actor: AuthenticatedUser, dto: SubmitManualDrugDto) {
    const existingActive = await this.prisma.drugCatalogItem.findFirst({
      where: {
        status: 'ACTIVE',
        brandName: { equals: dto.brandName.trim(), mode: 'insensitive' },
        strength: { equals: dto.strength.trim(), mode: 'insensitive' },
      },
    });
    if (existingActive) return existingActive;

    const isDoctorActor = !actor.role || actor.role === 'DOCTOR';
    const doctor = isDoctorActor
      ? await this.prisma.doctor.findUnique({
          where: { userId: actor.id },
          select: { id: true, facilityId: true },
        })
      : null;

    return this.prisma.drugCatalogItem.create({
      data: {
        registrationNumber:
          dto.registrationNumber?.trim().toUpperCase() || null,
        brandName: dto.brandName.trim(),
        activeIngredient: dto.activeIngredient.trim(),
        strength: dto.strength.trim(),
        dosageForm: dto.dosageForm.trim(),
        unit: dto.unit.trim(),
        status: 'PENDING_REVIEW',
        createdByDoctorId: doctor?.id ?? null,
        facilityId: doctor?.facilityId ?? null,
      },
    });
  }

  async createActive(dto: SubmitManualDrugDto) {
    const reg = dto.registrationNumber?.trim().toUpperCase();
    if (reg) {
      return this.prisma.drugCatalogItem.upsert({
        where: { registrationNumber: reg },
        create: {
          registrationNumber: reg,
          brandName: dto.brandName.trim(),
          activeIngredient: dto.activeIngredient.trim(),
          strength: dto.strength.trim(),
          dosageForm: dto.dosageForm.trim(),
          unit: dto.unit.trim(),
          status: 'ACTIVE',
        },
        update: {
          brandName: dto.brandName.trim(),
          activeIngredient: dto.activeIngredient.trim(),
          strength: dto.strength.trim(),
          dosageForm: dto.dosageForm.trim(),
          unit: dto.unit.trim(),
          status: 'ACTIVE',
        },
      });
    }
    return this.prisma.drugCatalogItem.create({
      data: {
        brandName: dto.brandName.trim(),
        activeIngredient: dto.activeIngredient.trim(),
        strength: dto.strength.trim(),
        dosageForm: dto.dosageForm.trim(),
        unit: dto.unit.trim(),
        status: 'ACTIVE',
      },
    });
  }

  async listPending() {
    return this.prisma.drugCatalogItem.findMany({
      where: { status: 'PENDING_REVIEW' },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listCatalog(q = '') {
    const query = (q ?? '').trim();
    return this.prisma.drugCatalogItem.findMany({
      where: {
        status: 'ACTIVE',
        ...(query
          ? {
              OR: [
                { brandName: { contains: query, mode: 'insensitive' } },
                { activeIngredient: { contains: query, mode: 'insensitive' } },
                {
                  registrationNumber: { contains: query, mode: 'insensitive' },
                },
                { strength: { contains: query, mode: 'insensitive' } },
                { dosageForm: { contains: query, mode: 'insensitive' } },
                { manufacturer: { contains: query, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      take: 50,
      orderBy: { brandName: 'asc' },
    });
  }

  private async findOrThrow(id: string) {
    const item = await this.prisma.drugCatalogItem.findUnique({
      where: { id },
    });
    if (!item) {
      throw new BaseApiException({
        errorCode: DrugCatalogErrorCode.DRUG_NOT_FOUND,
        status: HttpStatus.NOT_FOUND,
        message: 'Không tìm thấy thuốc trong danh mục.',
        detail: 'Không tìm thấy thuốc trong danh mục.',
      });
    }
    return item;
  }

  private assertPending(item: { status: string }) {
    if (item.status !== 'PENDING_REVIEW') {
      throw new BaseApiException({
        errorCode: DrugCatalogErrorCode.DRUG_ALREADY_REVIEWED,
        status: HttpStatus.CONFLICT,
        message: 'Thuốc này đã được xử lý trước đó.',
        detail: 'Thuốc này đã được xử lý trước đó.',
      });
    }
  }

  async update(id: string, dto: UpdateDrugCatalogDto) {
    await this.findOrThrow(id);
    const data: Record<string, string | null> = {};

    if (dto.registrationNumber !== undefined) {
      const normalized = dto.registrationNumber.trim().toUpperCase();
      data.registrationNumber = normalized || null;
    }
    if (dto.brandName !== undefined) {
      data.brandName = dto.brandName.trim();
    }
    if (dto.activeIngredient !== undefined) {
      data.activeIngredient = dto.activeIngredient.trim();
    }
    if (dto.strength !== undefined) {
      data.strength = dto.strength.trim();
    }
    if (dto.dosageForm !== undefined) {
      data.dosageForm = dto.dosageForm.trim();
    }
    if (dto.unit !== undefined) {
      data.unit = dto.unit.trim();
    }

    return this.prisma.drugCatalogItem.update({
      where: { id },
      data,
    });
  }

  async remove(id: string) {
    const item = await this.findOrThrow(id);
    const prescriptionReferenceCount =
      await this.prisma.prescriptionDetail.count({
        where: { drugCatalogItemId: id },
      });

    if (prescriptionReferenceCount > 0) {
      const updated = await this.prisma.drugCatalogItem.update({
        where: { id },
        data: { status: 'INACTIVE' },
      });
      return {
        id: updated.id,
        deleted: true,
        mode: 'SOFT_DELETED' as const,
        status: updated.status,
        prescriptionReferenceCount,
      };
    }

    await this.prisma.drugCatalogItem.delete({
      where: { id },
    });
    return {
      id: item.id,
      deleted: true,
      mode: 'HARD_DELETED' as const,
      status: null,
      prescriptionReferenceCount: 0,
    };
  }

  async approve(id: string) {
    const item = await this.findOrThrow(id);
    this.assertPending(item);
    return this.prisma.drugCatalogItem.update({
      where: { id },
      data: { status: 'ACTIVE' },
    });
  }

  async reject(id: string, _reason?: string) {
    const item = await this.findOrThrow(id);
    this.assertPending(item);
    return this.prisma.drugCatalogItem.update({
      where: { id },
      data: { status: 'REJECTED' },
    });
  }

  async merge(id: string, targetId: string) {
    const pending = await this.findOrThrow(id);
    this.assertPending(pending);
    await this.findOrThrow(targetId);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.drugCatalogItem.update({
        where: { id },
        data: { status: 'REJECTED', mergedIntoId: targetId },
      });
      await tx.prescriptionDetail.updateMany({
        where: { drugCatalogItemId: id },
        data: { drugCatalogItemId: targetId },
      });
      return updated;
    });
  }
}
