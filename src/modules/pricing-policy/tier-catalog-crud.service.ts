import { HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../../core/database/prisma.service';
import { PricingErrorCode } from '../../core/constants/error-codes.constant';
import { BaseApiException } from '../../core/exceptions/api.exception';
import type {
  CreateDoctorClinicalTierCatalogDto,
  CreateDoctorGroupMappedCatalogDto,
  CreateDoctorPricingGroupDto,
  CreateFacilityPricingTierDto,
  CreateFacilityTierCatalogDto,
  UpdateDoctorClinicalTierCatalogDto,
  UpdateDoctorGroupMappedCatalogDto,
  UpdateDoctorPricingGroupDto,
  UpdateFacilityPricingTierDto,
  UpdateFacilityTierCatalogDto,
} from './tier-catalog-crud.dto';

export type DeleteOrDeactivateResult =
  | { deleted: true; deactivated: false; id: string }
  | { deleted: false; deactivated: true; id: string; message: string };

@Injectable()
export class TierCatalogCrudService {
  constructor(private readonly prisma: PrismaService) {}

  private assertCodeUnchanged(
    incomingCode: string | undefined,
    currentCode: string,
  ): void {
    if (incomingCode !== undefined && incomingCode !== currentCode) {
      throw new BaseApiException({
        errorCode: PricingErrorCode.PRICING_TIER_CODE_IMMUTABLE,
        status: HttpStatus.BAD_REQUEST,
        message: 'Không thể thay đổi mã (code) sau khi đã tạo.',
      });
    }
  }

  private assertNotBaseAction(isBase: boolean, actionLabel: string): void {
    if (isBase) {
      throw new BaseApiException({
        errorCode: PricingErrorCode.PRICING_TIER_BASE_IMMUTABLE,
        status: HttpStatus.BAD_REQUEST,
        message: `Không thể ${actionLabel} bậc mức cơ bản mặc định (0 đ).`,
      });
    }
  }

  private throwNotFound(message: string): never {
    throw new BaseApiException({
      errorCode: PricingErrorCode.PRICING_TIER_NOT_FOUND,
      status: HttpStatus.NOT_FOUND,
      message,
    });
  }

  private throwDuplicateCode(code: string): never {
    throw new BaseApiException({
      errorCode: PricingErrorCode.PRICING_TIER_CODE_DUPLICATE,
      status: HttpStatus.CONFLICT,
      message: `Mã "${code}" đã tồn tại.`,
    });
  }

  private async countPricingPolicyKeyRefs(
    field: 'facilityTierSurcharges' | 'doctorGroupSurcharges',
    code: string,
  ): Promise<number> {
    const rows = await this.prisma.pricingPolicy.findMany({
      select: { [field]: true },
    });
    return rows.filter((row) => {
      const map = row[field] as Record<string, unknown> | null;
      return map !== null && typeof map === 'object' && code in map;
    }).length;
  }

  // ── 1. FacilityPricingTier ────────────────────────────────────────────────

  listFacilityPricingTiers(activeOnly = false) {
    return this.prisma.facilityPricingTier.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
  }

  async createFacilityPricingTier(dto: CreateFacilityPricingTierDto) {
    const existing = await this.prisma.facilityPricingTier.findUnique({
      where: { code: dto.code },
      select: { id: true },
    });
    if (existing) this.throwDuplicateCode(dto.code);

    return this.prisma.facilityPricingTier.create({
      data: {
        code: dto.code,
        nameVi: dto.nameVi,
        description: dto.description || null,
        sortOrder: dto.sortOrder ?? 0,
        isBase: false,
        isActive: true,
      },
    });
  }

  async updateFacilityPricingTier(id: string, dto: UpdateFacilityPricingTierDto) {
    const existing = await this.prisma.facilityPricingTier.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy bậc giá CSYT.');
    this.assertCodeUnchanged(dto.code, existing.code);
    if (dto.isActive === false) {
      this.assertNotBaseAction(existing.isBase, 'ngừng áp dụng');
    }

    return this.prisma.facilityPricingTier.update({
      where: { id },
      data: {
        ...(dto.nameVi !== undefined ? { nameVi: dto.nameVi } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description || null }
          : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
  }

  async deleteFacilityPricingTier(id: string): Promise<DeleteOrDeactivateResult> {
    const existing = await this.prisma.facilityPricingTier.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy bậc giá CSYT.');
    this.assertNotBaseAction(existing.isBase, 'xóa');

    const [facilities, catalogs, sessions, queues, policies] = await Promise.all([
      this.prisma.healthcareFacility.count({ where: { facilityTier: existing.code } }),
      this.prisma.facilityTierCatalog.count({ where: { pricingTier: existing.code } }),
      this.prisma.matchingSession.count({
        where: { requestedFacilityTier: existing.code },
      }),
      this.prisma.matchingQueueRequest.count({
        where: { requestedFacilityTier: existing.code },
      }),
      this.countPricingPolicyKeyRefs('facilityTierSurcharges', existing.code),
    ]);

    const refCount = facilities + catalogs + sessions + queues + policies;
    if (refCount > 0) {
      await this.prisma.facilityPricingTier.update({
        where: { id },
        data: { isActive: false },
      });
      return {
        deleted: false,
        deactivated: true,
        id,
        message:
          'Bậc giá CSYT đang được tham chiếu nên đã chuyển sang Ngừng áp dụng.',
      };
    }

    await this.prisma.facilityPricingTier.delete({ where: { id } });
    return { deleted: true, deactivated: false, id };
  }

  // ── 2. DoctorPricingGroup ─────────────────────────────────────────────────

  listDoctorPricingGroups(activeOnly = false) {
    return this.prisma.doctorPricingGroup.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ rankOrder: 'asc' }, { sortOrder: 'asc' }, { code: 'asc' }],
    });
  }

  async createDoctorPricingGroup(dto: CreateDoctorPricingGroupDto) {
    const existing = await this.prisma.doctorPricingGroup.findUnique({
      where: { code: dto.code },
      select: { id: true },
    });
    if (existing) this.throwDuplicateCode(dto.code);

    return this.prisma.doctorPricingGroup.create({
      data: {
        code: dto.code,
        nameVi: dto.nameVi,
        description: dto.description || null,
        rankOrder: dto.rankOrder,
        sortOrder: dto.sortOrder ?? dto.rankOrder,
        isBase: false,
        isActive: true,
      },
    });
  }

  async updateDoctorPricingGroup(id: string, dto: UpdateDoctorPricingGroupDto) {
    const existing = await this.prisma.doctorPricingGroup.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy nhóm giá bác sĩ.');
    this.assertCodeUnchanged(dto.code, existing.code);
    if (dto.isActive === false) {
      this.assertNotBaseAction(existing.isBase, 'ngừng áp dụng');
    }

    return this.prisma.doctorPricingGroup.update({
      where: { id },
      data: {
        ...(dto.nameVi !== undefined ? { nameVi: dto.nameVi } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description || null }
          : {}),
        ...(dto.rankOrder !== undefined ? { rankOrder: dto.rankOrder } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
  }

  async deleteDoctorPricingGroup(id: string): Promise<DeleteOrDeactivateResult> {
    const existing = await this.prisma.doctorPricingGroup.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy nhóm giá bác sĩ.');
    this.assertNotBaseAction(existing.isBase, 'xóa');

    const [degrees, titles, sessions, queues, policies] = await Promise.all([
      this.prisma.doctorDegreeCatalog.count({ where: { priceGroup: existing.code } }),
      this.prisma.doctorAcademicTitleCatalog.count({
        where: { priceGroup: existing.code },
      }),
      this.prisma.matchingSession.count({
        where: { requestedDoctorGroup: existing.code },
      }),
      this.prisma.matchingQueueRequest.count({
        where: { requestedDoctorGroup: existing.code },
      }),
      this.countPricingPolicyKeyRefs('doctorGroupSurcharges', existing.code),
    ]);

    const refCount = degrees + titles + sessions + queues + policies;
    if (refCount > 0) {
      await this.prisma.doctorPricingGroup.update({
        where: { id },
        data: { isActive: false },
      });
      return {
        deleted: false,
        deactivated: true,
        id,
        message:
          'Nhóm giá bác sĩ đang được tham chiếu nên đã chuyển sang Ngừng áp dụng.',
      };
    }

    await this.prisma.doctorPricingGroup.delete({ where: { id } });
    return { deleted: true, deactivated: false, id };
  }

  // ── 3. FacilityTierCatalog ────────────────────────────────────────────────

  listFacilityTierCatalogs(activeOnly = false) {
    return this.prisma.facilityTierCatalog.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
  }

  private async ensureActiveFacilityPricingTier(code: string) {
    const tier = await this.prisma.facilityPricingTier.findFirst({
      where: { code, isActive: true },
      select: { code: true },
    });
    if (!tier) {
      throw new BaseApiException({
        errorCode: PricingErrorCode.PRICING_TIER_NOT_FOUND,
        status: HttpStatus.BAD_REQUEST,
        message: `Bậc giá CSYT "${code}" không tồn tại hoặc đã ngừng áp dụng.`,
      });
    }
  }

  async createFacilityTierCatalog(dto: CreateFacilityTierCatalogDto) {
    const existing = await this.prisma.facilityTierCatalog.findUnique({
      where: { code: dto.code },
      select: { id: true },
    });
    if (existing) this.throwDuplicateCode(dto.code);
    await this.ensureActiveFacilityPricingTier(dto.pricingTier);

    return this.prisma.facilityTierCatalog.create({
      data: {
        code: dto.code,
        nameVi: dto.nameVi,
        hospitalGrade: dto.hospitalGrade,
        technicalLevel: dto.technicalLevel,
        facilityCategory: dto.facilityCategory,
        ownershipType: dto.ownershipType ?? 'ANY',
        pricingTier: dto.pricingTier,
        sortOrder: dto.sortOrder ?? 0,
        description: dto.description || null,
        isActive: true,
      },
    });
  }

  async updateFacilityTierCatalog(id: string, dto: UpdateFacilityTierCatalogDto) {
    const existing = await this.prisma.facilityTierCatalog.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy hạng CSYT chi tiết.');
    this.assertCodeUnchanged(dto.code, existing.code);
    if (dto.pricingTier !== undefined) {
      await this.ensureActiveFacilityPricingTier(dto.pricingTier);
    }

    return this.prisma.facilityTierCatalog.update({
      where: { id },
      data: {
        ...(dto.nameVi !== undefined ? { nameVi: dto.nameVi } : {}),
        ...(dto.hospitalGrade !== undefined
          ? { hospitalGrade: dto.hospitalGrade }
          : {}),
        ...(dto.technicalLevel !== undefined
          ? { technicalLevel: dto.technicalLevel }
          : {}),
        ...(dto.facilityCategory !== undefined
          ? { facilityCategory: dto.facilityCategory }
          : {}),
        ...(dto.ownershipType !== undefined
          ? { ownershipType: dto.ownershipType }
          : {}),
        ...(dto.pricingTier !== undefined ? { pricingTier: dto.pricingTier } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description || null }
          : {}),
      },
    });
  }

  async deleteFacilityTierCatalog(id: string): Promise<DeleteOrDeactivateResult> {
    const existing = await this.prisma.facilityTierCatalog.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy hạng CSYT chi tiết.');

    const refCount = await this.prisma.healthcareFacility.count({
      where: { facilityTierId: id },
    });
    if (refCount > 0) {
      await this.prisma.facilityTierCatalog.update({
        where: { id },
        data: { isActive: false },
      });
      return {
        deleted: false,
        deactivated: true,
        id,
        message: 'Hạng CSYT đã có cơ sở tham chiếu nên chuyển sang Ngừng áp dụng.',
      };
    }

    await this.prisma.facilityTierCatalog.delete({ where: { id } });
    return { deleted: true, deactivated: false, id };
  }

  // ── 4. DoctorDegreeCatalog & DoctorAcademicTitleCatalog ──────────────────

  private async ensureActiveDoctorPricingGroup(code: string) {
    const group = await this.prisma.doctorPricingGroup.findFirst({
      where: { code, isActive: true },
      select: { code: true },
    });
    if (!group) {
      throw new BaseApiException({
        errorCode: PricingErrorCode.PRICING_TIER_NOT_FOUND,
        status: HttpStatus.BAD_REQUEST,
        message: `Nhóm giá bác sĩ "${code}" không tồn tại hoặc đã ngừng áp dụng.`,
      });
    }
  }

  listDoctorDegrees(activeOnly = false) {
    return this.prisma.doctorDegreeCatalog.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
  }

  async createDoctorDegree(dto: CreateDoctorGroupMappedCatalogDto) {
    const existing = await this.prisma.doctorDegreeCatalog.findUnique({
      where: { code: dto.code },
      select: { id: true },
    });
    if (existing) this.throwDuplicateCode(dto.code);
    await this.ensureActiveDoctorPricingGroup(dto.priceGroup);

    return this.prisma.doctorDegreeCatalog.create({
      data: {
        code: dto.code,
        nameVi: dto.nameVi,
        shortName: dto.shortName || null,
        priceGroup: dto.priceGroup,
        sortOrder: dto.sortOrder ?? 0,
        description: dto.description || null,
        isActive: true,
      },
    });
  }

  async updateDoctorDegree(id: string, dto: UpdateDoctorGroupMappedCatalogDto) {
    const existing = await this.prisma.doctorDegreeCatalog.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy học vị bác sĩ.');
    this.assertCodeUnchanged(dto.code, existing.code);
    if (dto.priceGroup !== undefined) {
      await this.ensureActiveDoctorPricingGroup(dto.priceGroup);
    }

    return this.prisma.doctorDegreeCatalog.update({
      where: { id },
      data: {
        ...(dto.nameVi !== undefined ? { nameVi: dto.nameVi } : {}),
        ...(dto.shortName !== undefined
          ? { shortName: dto.shortName || null }
          : {}),
        ...(dto.priceGroup !== undefined ? { priceGroup: dto.priceGroup } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description || null }
          : {}),
      },
    });
  }

  async deleteDoctorDegree(id: string): Promise<DeleteOrDeactivateResult> {
    const existing = await this.prisma.doctorDegreeCatalog.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy học vị bác sĩ.');

    const refCount = await this.prisma.doctor.count({
      where: { degreeId: id },
    });
    if (refCount > 0) {
      await this.prisma.doctorDegreeCatalog.update({
        where: { id },
        data: { isActive: false },
      });
      return {
        deleted: false,
        deactivated: true,
        id,
        message: 'Học vị đã có bác sĩ sử dụng nên chuyển sang Ngừng áp dụng.',
      };
    }

    await this.prisma.doctorDegreeCatalog.delete({ where: { id } });
    return { deleted: true, deactivated: false, id };
  }

  listDoctorAcademicTitles(activeOnly = false) {
    return this.prisma.doctorAcademicTitleCatalog.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
  }

  async createDoctorAcademicTitle(dto: CreateDoctorGroupMappedCatalogDto) {
    const existing = await this.prisma.doctorAcademicTitleCatalog.findUnique({
      where: { code: dto.code },
      select: { id: true },
    });
    if (existing) this.throwDuplicateCode(dto.code);
    await this.ensureActiveDoctorPricingGroup(dto.priceGroup);

    return this.prisma.doctorAcademicTitleCatalog.create({
      data: {
        code: dto.code,
        nameVi: dto.nameVi,
        shortName: dto.shortName || null,
        priceGroup: dto.priceGroup,
        sortOrder: dto.sortOrder ?? 0,
        description: dto.description || null,
        isActive: true,
      },
    });
  }

  async updateDoctorAcademicTitle(
    id: string,
    dto: UpdateDoctorGroupMappedCatalogDto,
  ) {
    const existing = await this.prisma.doctorAcademicTitleCatalog.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy học hàm bác sĩ.');
    this.assertCodeUnchanged(dto.code, existing.code);
    if (dto.priceGroup !== undefined) {
      await this.ensureActiveDoctorPricingGroup(dto.priceGroup);
    }

    return this.prisma.doctorAcademicTitleCatalog.update({
      where: { id },
      data: {
        ...(dto.nameVi !== undefined ? { nameVi: dto.nameVi } : {}),
        ...(dto.shortName !== undefined
          ? { shortName: dto.shortName || null }
          : {}),
        ...(dto.priceGroup !== undefined ? { priceGroup: dto.priceGroup } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description || null }
          : {}),
      },
    });
  }

  async deleteDoctorAcademicTitle(id: string): Promise<DeleteOrDeactivateResult> {
    const existing = await this.prisma.doctorAcademicTitleCatalog.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy học hàm bác sĩ.');

    const refCount = await this.prisma.doctor.count({
      where: { academicTitleId: id },
    });
    if (refCount > 0) {
      await this.prisma.doctorAcademicTitleCatalog.update({
        where: { id },
        data: { isActive: false },
      });
      return {
        deleted: false,
        deactivated: true,
        id,
        message: 'Học hàm đã có bác sĩ sử dụng nên chuyển sang Ngừng áp dụng.',
      };
    }

    await this.prisma.doctorAcademicTitleCatalog.delete({ where: { id } });
    return { deleted: true, deactivated: false, id };
  }

  // ── 5. DoctorClinicalTierCatalog ──────────────────────────────────────────

  listDoctorClinicalTiers(activeOnly = false) {
    return this.prisma.doctorClinicalTierCatalog.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
  }

  async createDoctorClinicalTier(dto: CreateDoctorClinicalTierCatalogDto) {
    const existing = await this.prisma.doctorClinicalTierCatalog.findFirst({
      where: {
        OR: [{ code: dto.code }, { clinicalTier: dto.clinicalTier }],
      },
      select: { id: true, code: true },
    });
    if (existing) this.throwDuplicateCode(dto.code);

    return this.prisma.doctorClinicalTierCatalog.create({
      data: {
        code: dto.code,
        clinicalTier: dto.clinicalTier,
        nameVi: dto.nameVi,
        shortName: dto.shortName || null,
        sortOrder: dto.sortOrder ?? 0,
        description: dto.description || null,
        isActive: true,
      },
    });
  }

  async updateDoctorClinicalTier(
    id: string,
    dto: UpdateDoctorClinicalTierCatalogDto,
  ) {
    const existing = await this.prisma.doctorClinicalTierCatalog.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy hạng lâm sàng bác sĩ.');
    this.assertCodeUnchanged(dto.code, existing.code);

    return this.prisma.doctorClinicalTierCatalog.update({
      where: { id },
      data: {
        ...(dto.nameVi !== undefined ? { nameVi: dto.nameVi } : {}),
        ...(dto.shortName !== undefined
          ? { shortName: dto.shortName || null }
          : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description || null }
          : {}),
      },
    });
  }

  async deleteDoctorClinicalTier(id: string): Promise<DeleteOrDeactivateResult> {
    const existing = await this.prisma.doctorClinicalTierCatalog.findUnique({
      where: { id },
    });
    if (!existing) this.throwNotFound('Không tìm thấy hạng lâm sàng bác sĩ.');

    const refCount = await this.prisma.doctor.count({
      where: { clinicalTierId: id },
    });
    if (refCount > 0) {
      await this.prisma.doctorClinicalTierCatalog.update({
        where: { id },
        data: { isActive: false },
      });
      return {
        deleted: false,
        deactivated: true,
        id,
        message: 'Hạng lâm sàng đã có bác sĩ sử dụng nên chuyển sang Ngừng áp dụng.',
      };
    }

    await this.prisma.doctorClinicalTierCatalog.delete({ where: { id } });
    return { deleted: true, deactivated: false, id };
  }
}
