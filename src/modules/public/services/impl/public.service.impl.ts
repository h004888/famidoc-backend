import {
  buildDoctorTierWhere,
  buildSpecialtyWhere,
} from '../../../pricing-policy/doctor-tier-where';
import { doctorPricingTierView } from '../../../pricing-policy/pricing-tiers';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../../core/database/prisma.service';
import { DoctorClinicalTier, type ServicePackage } from '@prisma/client';
import {
  computeQuotaMetrics,
  countActiveAndHeldMap,
} from '../../../contracts/pricing/doctor-quota.helper';
import { inferDoctorClinicalTier } from '../../../doctors/utils/doctor-clinical-tier.util';
import { IPublicService } from '../interfaces/public.service.interface';
import {
  PortalOverviewResponseDto,
  HeroBannerDto,
  CorePillarDto,
} from '../../dtos/portal-overview-response.dto';
import { SearchPublicPackagesDto } from '../../dtos/search-public-packages.dto';
import { PublicPackagesResponseDto } from '../../dtos/public-packages-response.dto';
import { PublicPackageDetailDto } from '../../dtos/public-package-detail.dto';
import { LookupHealthcareFacilitiesDto } from '../../dtos/lookup-facilities.dto';
import { PublicFacilitiesResponseDto } from '../../dtos/public-facilities-response.dto';
import { LookupDoctorDirectoryDto } from '../../dtos/lookup-doctors.dto';
import { PublicDoctorsResponseDto } from '../../dtos/public-doctors-response.dto';
import {
  PublicDoctorDetailDto,
  DoctorCareModelDto,
  PublicDoctorReviewPreviewItemDto,
} from '../../dtos/public-doctor-detail.dto';
import {
  LookupDoctorReviewsQueryDto,
  PublicDoctorReviewsResponseDto,
  PublicDoctorReviewItemDto,
} from '../../dtos/public-doctor-reviews.dto';
import { SubmitConsultationRequestDto } from '../../dtos/submit-consultation-request.dto';
import { ConsultationRequestResponseDto } from '../../dtos/consultation-request-response.dto';
import {
  PublicBankItemDto,
  PublicBanksResponseDto,
} from '../../dtos/public-banks-response.dto';

/** Ánh xạ gói dịch vụ sang dữ liệu công khai dùng chung cho danh sách và chi tiết gói. */
function toPublicPackageItem(pkg: ServicePackage) {
  return {
    id: pkg.id,
    packageCode: pkg.packageCode,
    packageName: pkg.packageName,
    durationMonths: pkg.durationMonths,
    basePrice: Number(pkg.basePrice),
    periodicVisitsQuota: pkg.periodicVisitsQuota,
    telehealthQuota: pkg.telehealthQuota,
    videoQuotaPolicy: pkg.videoQuotaPolicy,
    homeVisitUnitPriceVnd: pkg.homeVisitUnitPrice
      ? Number(pkg.homeVisitUnitPrice)
      : undefined,
    maxMembers: pkg.maxMembers,
    includedMembers: pkg.includedMembers,
    additionalMemberMonthlyPrice: Number(pkg.additionalMemberMonthlyPrice),
    quotaPeriod: pkg.quotaPeriod,
    description: pkg.description,
    publishedAt: pkg.publishedAt,
  };
}

const VIETQR_BANKS_API_URL = 'https://api.vietqr.io/v2/banks';
const VIETQR_BANKS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const VIETQR_BANKS_TIMEOUT_MS = 5000;

const FALLBACK_VIETQR_BANKS: PublicBankItemDto[] = [
  {
    id: 43,
    name: 'Ngân hàng TMCP Ngoại thương Việt Nam',
    code: 'VCB',
    bin: '970436',
    shortName: 'Vietcombank',
    logo: 'https://api.vietqr.io/img/VCB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 17,
    name: 'Ngân hàng TMCP Công thương Việt Nam',
    code: 'ICB',
    bin: '970415',
    shortName: 'VietinBank',
    logo: 'https://api.vietqr.io/img/ICB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 4,
    name: 'Ngân hàng TMCP Đầu tư và Phát triển Việt Nam',
    code: 'BIDV',
    bin: '970418',
    shortName: 'BIDV',
    logo: 'https://api.vietqr.io/img/BIDV.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 42,
    name: 'Ngân hàng Nông nghiệp và Phát triển Nông thôn Việt Nam',
    code: 'VBA',
    bin: '970405',
    shortName: 'Agribank',
    logo: 'https://api.vietqr.io/img/VBA.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 38,
    name: 'Ngân hàng TMCP Kỹ thương Việt Nam',
    code: 'TCB',
    bin: '970407',
    shortName: 'Techcombank',
    logo: 'https://api.vietqr.io/img/TCB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 21,
    name: 'Ngân hàng TMCP Quân đội',
    code: 'MB',
    bin: '970422',
    shortName: 'MBBank',
    logo: 'https://api.vietqr.io/img/MB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 2,
    name: 'Ngân hàng TMCP Á Châu',
    code: 'ACB',
    bin: '970416',
    shortName: 'ACB',
    logo: 'https://api.vietqr.io/img/ACB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 47,
    name: 'Ngân hàng TMCP Việt Nam Thịnh Vượng',
    code: 'VPB',
    bin: '970432',
    shortName: 'VPBank',
    logo: 'https://api.vietqr.io/img/VPB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 39,
    name: 'Ngân hàng TMCP Tiên Phong',
    code: 'TPB',
    bin: '970423',
    shortName: 'TPBank',
    logo: 'https://api.vietqr.io/img/TPB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 36,
    name: 'Ngân hàng TMCP Sài Gòn Thương Tín',
    code: 'STB',
    bin: '970403',
    shortName: 'Sacombank',
    logo: 'https://api.vietqr.io/img/STB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 12,
    name: 'Ngân hàng TMCP Phát triển Thành phố Hồ Chí Minh',
    code: 'HDB',
    bin: '970437',
    shortName: 'HDBank',
    logo: 'https://api.vietqr.io/img/HDB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 45,
    name: 'Ngân hàng TMCP Quốc tế Việt Nam',
    code: 'VIB',
    bin: '970441',
    shortName: 'VIB',
    logo: 'https://api.vietqr.io/img/VIB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 35,
    name: 'Ngân hàng TMCP Sài Gòn - Hà Nội',
    code: 'SHB',
    bin: '970443',
    shortName: 'SHB',
    logo: 'https://api.vietqr.io/img/SHB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 22,
    name: 'Ngân hàng TMCP Hàng Hải Việt Nam',
    code: 'MSB',
    bin: '970426',
    shortName: 'MSB',
    logo: 'https://api.vietqr.io/img/MSB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
  {
    id: 26,
    name: 'Ngân hàng TMCP Phương Đông',
    code: 'OCB',
    bin: '970448',
    shortName: 'OCB',
    logo: 'https://api.vietqr.io/img/OCB.png',
    transferSupported: 1,
    lookupSupported: 1,
  },
];

@Injectable()
export class PublicServiceImpl implements IPublicService {
  private readonly logger = new Logger(PublicServiceImpl.name);
  private bankCache: {
    items: PublicBankItemDto[];
    fetchedAtMs: number;
  } | null = null;
  private bankFetchInFlight: Promise<PublicBankItemDto[]> | null = null;

  constructor(private readonly prisma: PrismaService) { }

  async getPublicPortalOverview(): Promise<PortalOverviewResponseDto> {
    const [
      totalFacilities,
      totalDoctors,
      totalPackages,
      totalFamilies,
      facilities,
      packages,
    ] = await Promise.all([
      this.prisma.healthcareFacility.count({
        where: { verificationStatus: 'ACTIVE' },
      }),
      this.prisma.doctor.count({
        where: { onboardingStatus: 'ACTIVE' },
      }),
      this.prisma.servicePackage.count({
        where: { status: 'ACTIVE', deletedAt: null },
      }),
      this.prisma.familyUnit.count({
        where: { status: 'ACTIVE' },
      }),
      this.prisma.healthcareFacility.findMany({
        where: { verificationStatus: 'ACTIVE' },
        take: 4,
        select: {
          id: true,
          facilityName: true,
          address: true,
          hotline: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.servicePackage.findMany({
        where: { status: 'ACTIVE', deletedAt: null },
        take: 4,
        select: {
          id: true,
          packageCode: true,
          packageName: true,
          durationMonths: true,
          basePrice: true,
          periodicVisitsQuota: true,
          telehealthQuota: true,
          maxMembers: true,
          description: true,
        },
        orderBy: { basePrice: 'asc' },
      }),
    ]);

    const heroBanners = this.buildPortalHeroBanners();
    const corePillars = this.buildPortalCorePillars();

    return {
      platformInfo: {
        platformName: 'FamiDoc',
        slogan: 'Nền tảng Bác sĩ Gia đình Toàn diện',
        description:
          'Chăm sóc sức khỏe y tế gia đình theo chuẩn Luật Khám bệnh, chữa bệnh 2023 và Nghị định 96/2023/NĐ-CP.',
        legalBasis:
          'Luật Khám bệnh, chữa bệnh số 15/2023/QH15, Nghị định 96/2023/NĐ-CP, Nghị định 13/2023/NĐ-CP',
        securityStandards:
          'ISO 27799:2016 (Bảo mật thông tin y tế), AES-256 GCM, TLS 1.3',
      },
      heroBanners,
      corePillars,
      metrics: {
        totalPartnerFacilities: totalFacilities,
        totalDoctors: totalDoctors,
        totalActivePackages: totalPackages,
        totalFamiliesServed: totalFamilies,
      },
      featuredFacilities: facilities,
      featuredPackages: packages.map((pkg) => ({
        ...pkg,
        basePrice: Number(pkg.basePrice),
      })),
    };
  }

  private buildPortalHeroBanners(): HeroBannerDto[] {
    return [
      {
        title: 'Bác Sĩ Gia Đình Cho Mọi Nhà',
        subtitle:
          'Chăm sóc sức khỏe toàn diện, liên tục và tận tâm ngay tại tổ ấm của bạn theo chuẩn Bộ Y tế.',
        ctaText: 'Đăng Ký Tư Vấn Ngay',
        ctaLink: '/consultation-request',
        imageUrl: 'https://cdn.famidoc.vn/banners/hero-family-doctor.webp',
        badge: 'Chuẩn Bộ Y Tế',
      },
      {
        title: 'Hồ Sơ Sức Khỏe Điện Tử Trọn Đời',
        subtitle:
          'Dữ liệu y tế bảo mật chuẩn ISO 27799, lưu trữ lịch sử thăm khám và đơn thuốc điện tử an toàn.',
        ctaText: 'Khám Phá Gói Dịch Vụ',
        ctaLink: '/packages',
        imageUrl: 'https://cdn.famidoc.vn/banners/hero-ehr.webp',
        badge: 'Bảo Mật ISO 27799',
      },
    ];
  }

  private buildPortalCorePillars(): CorePillarDto[] {
    return [
      {
        order: '01',
        title: 'Bác sĩ gia đình tận tâm',
        description:
          'Bác sĩ có chứng chỉ hành nghề (CCHN), đào tạo bài bản về Y học gia đình và quản lý sức khỏe ngoại trú.',
        icon: 'user-doctor',
      },
      {
        order: '02',
        title: 'Hồ sơ sức khỏe điện tử (EHR)',
        description:
          'Theo dõi diễn tiến sức khỏe liên tục, cảnh báo tiền sử dị ứng và lưu vết lâm sàng bảo mật trọn đời.',
        icon: 'file-medical',
      },
      {
        order: '03',
        title: 'Thăm khám tại nhà & Telehealth',
        description:
          'Kết hợp khám trực tiếp định kỳ tại nhà và tư vấn trực tuyến từ xa qua video mã hóa theo chuẩn bảo mật.',
        icon: 'video-camera',
      },
      {
        order: '04',
        title: 'Mạng lưới y tế đối tác chất lượng',
        description:
          'Liên kết chặt chẽ với các bệnh viện, phòng khám đa khoa uy tín để chuyển tuyến chuyên sâu thuận tiện.',
        icon: 'hospital',
      },
    ];
  }

  async searchPublicPackages(
    dto: SearchPublicPackagesDto,
  ): Promise<PublicPackagesResponseDto> {
    const page = Math.max(1, dto.page || 1);
    const limit = Math.min(50, Math.max(1, dto.limit || 10));
    const skip = (page - 1) * limit;

    const where: Record<string, any> = {
      status: 'ACTIVE',
      deletedAt: null,
    };

    if (dto.search?.trim()) {
      const keyword = dto.search.trim();
      where.OR = [
        { packageName: { contains: keyword, mode: 'insensitive' } },
        { packageCode: { contains: keyword, mode: 'insensitive' } },
        { description: { contains: keyword, mode: 'insensitive' } },
      ];
    }

    if (dto.durationMonths) {
      where.durationMonths = dto.durationMonths;
    }

    if (dto.minPrice !== undefined || dto.maxPrice !== undefined) {
      where.basePrice = {};
      if (dto.minPrice !== undefined) {
        where.basePrice.gte = dto.minPrice;
      }
      if (dto.maxPrice !== undefined) {
        where.basePrice.lte = dto.maxPrice;
      }
    }

    if (dto.maxMembers) {
      where.maxMembers = { gte: dto.maxMembers };
    }

    const orderBy = {
      [dto.sortBy || 'basePrice']: dto.sortOrder || 'asc',
    };

    const [total, packages] = await Promise.all([
      this.prisma.servicePackage.count({ where }),
      this.prisma.servicePackage.findMany({
        where,
        skip,
        take: limit,
        orderBy,
      }),
    ]);

    return {
      items: packages.map(toPublicPackageItem),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async getPublicPackageDetail(id: string): Promise<PublicPackageDetailDto> {
    const pkg = await this.prisma.servicePackage.findUnique({
      where: { id },
    });

    if (!pkg || pkg.status !== 'ACTIVE' || pkg.deletedAt !== null) {
      throw new NotFoundException('Không tìm thấy gói chăm sóc sức khỏe');
    }

    return {
      ...toPublicPackageItem(pkg),
      benefits: {
        periodicVisitsQuota: pkg.periodicVisitsQuota,
        telehealthQuota: pkg.telehealthQuota,
        clinicalServices: [
          'Khám lâm sàng tổng quát toàn diện định kỳ tại nhà',
          'Đo dấu hiệu sinh tồn chuẩn y tế (Huyết áp, Nhịp tim, SpO2, Thân nhiệt)',
          'Theo dõi chỉ số và tư vấn trong phạm vi chuyên môn; xét nghiệm ngoài gói',
          'Cập nhật và theo dõi Hồ sơ sức khỏe điện tử (EHR) liên tục',
          'Kê đơn thuốc điện tử chuẩn Thông tư 04/2022/TT-BYT',
        ],
        emergencySupport:
          'Theo lịch và giờ làm việc đã thống nhất; không phải dịch vụ cấp cứu 24/7',
      },
      sampleTerms: {
        rescheduleNoticeHours:
          'Chính sách đổi lịch hẹn: Thông báo trước tối thiểu 4 giờ (CFG-07) trước giờ khám dự kiến.',
        cancellationPolicy:
          'Chính sách chấm dứt hợp đồng: Được quyền yêu cầu hủy gói và hoàn tiền theo chính sách trọng tài và điều khoản hợp đồng dịch vụ y tế (UC-19, UC-38).',
        dataPrivacyPolicy:
          'Bảo mật y tế: Toàn bộ hồ sơ bệnh án điện tử và dữ liệu lâm sàng được bảo mật theo tiêu chuẩn ISO 27799:2016 và Nghị định 13/2023/NĐ-CP.',
      },
    };
  }

  async lookupHealthcareFacilities(
    dto: LookupHealthcareFacilitiesDto,
  ): Promise<PublicFacilitiesResponseDto> {
    const page = Math.max(1, dto.page || 1);
    const limit = Math.min(50, Math.max(1, dto.limit || 10));
    const skip = (page - 1) * limit;

    const where: Record<string, any> = {
      verificationStatus: 'ACTIVE',
    };

    const andClauses: Record<string, any>[] = [];

    if (dto.search?.trim()) {
      const keyword = dto.search.trim().replace(/\s+/g, ' ');
      where.facilityName = { contains: keyword, mode: 'insensitive' };
    }

    if (dto.city?.trim()) {
      const cityKeyword = dto.city.trim();
      const cityAliases: Record<string, string[]> = {
        'hà nội': ['Hà Nội', 'Ha Noi', 'Hanoi'],
        'ha noi': ['Hà Nội', 'Ha Noi', 'Hanoi'],
        'tp. hồ chí minh': [
          'TP. Hồ Chí Minh',
          'Hồ Chí Minh',
          'Ho Chi Minh',
          'TP.HCM',
          'TPHCM',
          'TP HCM',
        ],
        'hồ chí minh': [
          'Hồ Chí Minh',
          'Ho Chi Minh',
          'TP.HCM',
          'TPHCM',
          'TP HCM',
        ],
        'đà nẵng': ['Đà Nẵng', 'Da Nang'],
        'da nang': ['Đà Nẵng', 'Da Nang'],
        'cà mau': ['Cà Mau', 'Ca Mau'],
        'ca mau': ['Cà Mau', 'Ca Mau'],
      };
      const variants = cityAliases[cityKeyword.toLowerCase()];
      if (variants && variants.length > 1) {
        andClauses.push({
          OR: variants.map((v) => ({
            address: { contains: v, mode: 'insensitive' },
          })),
        });
      } else {
        where.address = { contains: cityKeyword, mode: 'insensitive' };
      }
    }

    if (dto.facilityTier) {
      where.facilityTier = dto.facilityTier;
    }

    if (dto.onlyWithDoctors === true) {
      where.doctors = {
        some: { onboardingStatus: 'ACTIVE' },
      };
    }

    if (andClauses.length > 0) {
      where.AND = andClauses;
    }

    const [total, facilities] = await Promise.all([
      this.prisma.healthcareFacility.count({ where }),
      this.prisma.healthcareFacility.findMany({
        where,
        skip,
        take: limit,
        select: {
          id: true,
          facilityName: true,
          licenseNumber: true,
          taxCode: true,
          address: true,
          hotline: true,
          facilityTier: true,
          technicalLevel: true,
          facilityTierCatalog: {
            select: {
              nameVi: true,
            },
          },
          doctors: {
            where: { onboardingStatus: 'ACTIVE' },
            select: { specialty: true },
          },
          _count: {
            select: {
              doctors: {
                where: { onboardingStatus: 'ACTIVE' },
              },
            },
          },
        },
        orderBy: { facilityName: 'asc' },
      }),
    ]);

    return {
      items: facilities.map((fac) => {
        const specialties = Array.from(
          new Set(
            (fac.doctors || [])
              .map((d) => d.specialty?.trim())
              .filter((s): s is string => Boolean(s)),
          ),
        ).sort((a, b) => a.localeCompare(b, 'vi', { sensitivity: 'base' }));

        return {
          id: fac.id,
          facilityName: fac.facilityName,
          licenseNumber: fac.licenseNumber,
          taxCode: fac.taxCode,
          address: fac.address,
          hotline: fac.hotline,
          facilityTier: fac.facilityTier,
          technicalLevel: fac.technicalLevel ?? null,
          facilityTierName: fac.facilityTierCatalog?.nameVi ?? null,
          totalActiveDoctors: fac._count.doctors,
          specialties,
        };
      }),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async lookupDoctorDirectory(
    dto: LookupDoctorDirectoryDto,
  ): Promise<PublicDoctorsResponseDto> {
    const page = Math.max(1, dto.page || 1);
    const limit = Math.min(50, Math.max(1, dto.limit || 10));
    const skip = (page - 1) * limit;

    const where = this.buildDoctorDirectoryWhere(dto);

    const sortBy = dto.sortBy || 'ratingAvg';
    const sortOrder: 'asc' | 'desc' = dto.sortOrder === 'asc' ? 'asc' : 'desc';
    const isSortByGivenName = sortBy === 'doctorName';
    const orderBy =
      sortBy === 'ratingAvg'
        ? [{ ratingAvg: sortOrder }, { totalReviews: 'desc' as const }, { experienceYears: 'desc' as const }]
        : sortBy === 'experienceYears'
          ? [{ experienceYears: sortOrder }, { ratingAvg: 'desc' as const }, { totalReviews: 'desc' as const }]
          : [{ [sortBy]: sortOrder }];

    const [total, doctors] = await Promise.all([
      this.prisma.doctor.count({ where }),
      this.prisma.doctor.findMany({
        where,
        skip: dto.onlyAvailable || isSortByGivenName ? 0 : skip,
        take: isSortByGivenName
          ? undefined
          : dto.onlyAvailable
            ? Math.max(limit * 3, 50)
            : limit,
        select: {
          id: true,
          doctorName: true,
          specialty: true,
          academicTitle: true,
          experienceYears: true,
          clinicalTier: true,
          doctorDegree: true,
          bio: true,
          ratingAvg: true,
          totalReviews: true,
          activePanelCount: true,
          maxPanelCapacity: true,
          facility: {
            select: {
              id: true,
              facilityName: true,
              address: true,
              hotline: true,
              facilityTier: true,
              facilityTierVerifiedAt: true,
            },
          },
          credentials: {
            where: { credentialType: 'DEGREE', platformApproved: true },
            select: { credentialType: true, platformApproved: true },
            take: 1,
          },
          user: {
            select: {
              avatarUrl: true,
            },
          },
        },
        orderBy,
      }),
    ]);

    const activeHeldMap =
      typeof this.prisma.medicalContract?.findMany === 'function'
        ? await countActiveAndHeldMap(
          this.prisma,
          doctors.map((d) => d.id),
        )
        : new Map<string, number>();

    let mappedItems = doctors.map((doc) =>
      this.mapPublicDoctorListItem(
        doc,
        activeHeldMap.get(doc.id) ?? doc.activePanelCount ?? 0,
      ),
    );

    if (isSortByGivenName) {
      mappedItems.sort((a, b) => {
        const cmp = this.compareVietnameseDoctorNames(a.doctorName, b.doctorName);
        return sortOrder === 'desc' ? -cmp : cmp;
      });
    }

    if (dto.onlyAvailable) {
      const available = mappedItems.filter((item) => !item.isQuotaFull);
      mappedItems = available.slice(skip, skip + limit);
      return {
        items: mappedItems,
        meta: {
          total: available.length,
          page,
          limit,
          totalPages: Math.ceil(available.length / limit) || 1,
        },
      };
    }

    if (isSortByGivenName) {
      mappedItems = mappedItems.slice(skip, skip + limit);
    }

    return {
      items: mappedItems,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  private extractVietnameseGivenName(fullName: string): {
    givenName: string;
    normalizedFullName: string;
  } {
    const cleaned = (fullName || '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const parts = cleaned.split(' ').filter(Boolean);
    const givenName = parts.length > 0 ? parts[parts.length - 1] : cleaned;
    return { givenName, normalizedFullName: cleaned };
  }

  private compareVietnameseDoctorNames(aName: string, bName: string): number {
    const a = this.extractVietnameseGivenName(aName);
    const b = this.extractVietnameseGivenName(bName);
    const byGivenName = a.givenName.localeCompare(b.givenName, 'vi', {
      sensitivity: 'base',
    });
    if (byGivenName !== 0) return byGivenName;
    return a.normalizedFullName.localeCompare(b.normalizedFullName, 'vi', {
      sensitivity: 'base',
    });
  }

  private buildDoctorDirectoryWhere(
    dto: LookupDoctorDirectoryDto,
  ): Record<string, any> {
    const where: Record<string, any> = {
      onboardingStatus: 'ACTIVE',
      acceptingNewContracts: true,
    };

    if (dto.search?.trim()) {
      const keyword = dto.search.trim();
      where.OR = [
        { doctorName: { contains: keyword, mode: 'insensitive' } },
        { academicTitle: { contains: keyword, mode: 'insensitive' } },
        { specialty: { contains: keyword, mode: 'insensitive' } },
        { bio: { contains: keyword, mode: 'insensitive' } },
        { facility: { facilityName: { contains: keyword, mode: 'insensitive' } } },
      ];
    }

    if (dto.facilityId) {
      where.facilityId = dto.facilityId;
    }

    const andClauses: Record<string, any>[] = [];

    if (dto.city?.trim()) {
      const cityKeyword = dto.city.trim();
      const cityAliases: Record<string, string[]> = {
        'hà nội': ['Hà Nội', 'Ha Noi'],
        'ha noi': ['Hà Nội', 'Ha Noi'],
        'tp. hồ chí minh': ['TP. Hồ Chí Minh', 'Hồ Chí Minh', 'Ho Chi Minh', 'TP.HCM', 'TPHCM'],
        'hồ chí minh': ['Hồ Chí Minh', 'Ho Chi Minh', 'TP.HCM', 'TPHCM'],
        'đà nẵng': ['Đà Nẵng', 'Da Nang'],
        'da nang': ['Đà Nẵng', 'Da Nang'],
        'cà mau': ['Cà Mau', 'Ca Mau'],
        'ca mau': ['Cà Mau', 'Ca Mau'],
      };
      const variants = cityAliases[cityKeyword.toLowerCase()];
      if (variants && variants.length > 1) {
        andClauses.push({
          OR: variants.map((v) => ({
            facility: { address: { contains: v, mode: 'insensitive' } },
          })),
        });
      } else {
        where.facility = {
          ...where.facility,
          address: { contains: cityKeyword, mode: 'insensitive' },
        };
      }
    }

    const specialtyWhere = buildSpecialtyWhere(dto.specialtyId, dto.specialty);
    if (specialtyWhere) {
      if (specialtyWhere.OR && where.OR) {
        andClauses.push(specialtyWhere);
      } else {
        Object.assign(where, specialtyWhere);
      }
    }

    if (dto.academicTitle?.trim()) {
      const titleKeyword = dto.academicTitle.trim();
      const titleAliases: Record<string, string[]> = {
        ths: ['ThS', 'Thạc sĩ'],
        ts: ['TS', 'Tiến sĩ'],
        pgs: ['PGS', 'Phó Giáo sư'],
        gs: ['GS', 'Giáo sư'],
        bsnt: ['BSNT', 'Bác sĩ nội trú'],
        bs: ['BS', 'Bác sĩ'],
      };
      const variants = titleAliases[titleKeyword.toLowerCase()];
      if (variants && variants.length > 1) {
        andClauses.push({
          OR: variants.map((v) => ({
            academicTitle: { contains: v, mode: 'insensitive' },
          })),
        });
      } else {
        where.academicTitle = {
          contains: titleKeyword,
          mode: 'insensitive',
        };
      }
    }

    if (dto.minExperienceYears !== undefined) {
      where.experienceYears = { gte: dto.minExperienceYears };
    }

    if (dto.clinicalTier) {
      where.clinicalTier = dto.clinicalTier;
    }

    const tierWhere = buildDoctorTierWhere(dto.facilityTier, dto.doctorGroup, {
      includeCatalog: true,
    });
    if (tierWhere.length > 0) {
      andClauses.push(...tierWhere);
    }

    if (andClauses.length > 0) {
      where.AND = andClauses;
    }

    return where;
  }

  async getPublicFacilityDetail(id: string): Promise<any> {
    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { id },
      select: {
        id: true,
        facilityName: true,
        licenseNumber: true,
        taxCode: true,
        address: true,
        hotline: true,
        contactEmail: true,
        verificationStatus: true,
        facilityTier: true,
        technicalLevel: true,
        facilityTierCatalog: {
          select: {
            nameVi: true,
            hospitalGrade: true,
            facilityCategory: true,
          },
        },
        createdAt: true,
        doctors: {
          where: { onboardingStatus: 'ACTIVE' },
          select: { specialty: true },
        },
        _count: {
          select: {
            doctors: {
              where: { onboardingStatus: 'ACTIVE' },
            },
          },
        },
      },
    });

    if (!facility || facility.verificationStatus !== 'ACTIVE') {
      throw new NotFoundException(
        'Không tìm thấy cơ sở y tế hoặc cơ sở y tế chưa được kích hoạt',
      );
    }

    const specialties = Array.from(
      new Set(
        (facility.doctors || [])
          .map((d) => d.specialty?.trim())
          .filter((s): s is string => Boolean(s)),
      ),
    ).sort((a, b) => a.localeCompare(b, 'vi', { sensitivity: 'base' }));

    return {
      id: facility.id,
      facilityName: facility.facilityName,
      licenseNumber: facility.licenseNumber,
      taxCode: facility.taxCode,
      address: facility.address,
      hotline: facility.hotline,
      email: facility.contactEmail ?? null,
      contactEmail: facility.contactEmail ?? null,
      verificationStatus: facility.verificationStatus,
      status: facility.verificationStatus,
      facilityTier: facility.facilityTier,
      technicalLevel: facility.technicalLevel ?? null,
      facilityTierName: facility.facilityTierCatalog?.nameVi ?? null,
      tier: facility.facilityTierCatalog?.nameVi || facility.facilityTier,
      hospitalGrade: facility.facilityTierCatalog?.hospitalGrade ?? null,
      facilityCategory: facility.facilityTierCatalog?.facilityCategory ?? null,
      totalActiveDoctors: facility._count.doctors,
      specialties,
      createdAt: facility.createdAt,
    };
  }

  async getPublicDoctorDetail(id: string): Promise<PublicDoctorDetailDto> {
    const [doctor, packages, careItems, reviewRows] =
      await this.fetchPublicDoctorDetailSources(id);

    if (!doctor || doctor.onboardingStatus !== 'ACTIVE') {
      throw new NotFoundException(
        'Không tìm thấy bác sĩ hoặc bác sĩ chưa được kích hoạt',
      );
    }

    const specialtyKey = this.resolveDoctorSpecialtyKey(doctor.specialty);
    const totalReviews = doctor.totalReviews ?? doctor._count?.reviews ?? 0;
    const ratingAvg = totalReviews > 0 ? Number(doctor.ratingAvg) : null;
    const formattedCarePackages = this.formatDoctorCarePackages(packages);
    const reviewItems = reviewRows
      .filter((row) => (row.reviewComment || '').trim().length > 0)
      .map((row) => this.mapReviewRow(row));

    const heldMap =
      typeof this.prisma.medicalContract?.findMany === 'function'
        ? await countActiveAndHeldMap(this.prisma, [doctor.id])
        : new Map<string, number>();
    const activeAndHeldCount =
      heldMap.get(doctor.id) ?? doctor.activePanelCount ?? 0;
    const quota = computeQuotaMetrics(
      doctor.maxPanelCapacity,
      activeAndHeldCount,
    );
    const clinicalTier: DoctorClinicalTier =
      (doctor as any).clinicalTier ??
      inferDoctorClinicalTier(doctor.experienceYears, doctor.academicTitle);
    const hasActiveFacility =
      Boolean(doctor.facility) &&
      (doctor.facility?.verificationStatus === undefined ||
        doctor.facility.verificationStatus === 'ACTIVE');

    let juniorAlternatives:
      | ReturnType<PublicServiceImpl['mapPublicDoctorListItem']>[]
      | undefined;
    let lowerPricePackages: typeof formattedCarePackages | undefined;

    if (quota.isQuotaFull) {
      lowerPricePackages = formattedCarePackages.slice(0, 3);
      juniorAlternatives = await this.fetchJuniorAlternatives(doctor);
    }

    return {
      id: doctor.id,
      doctorName: doctor.doctorName,
      academicTitle: doctor.academicTitle,
      specialty: doctor.specialty,
      specialtyKey,
      avatarUrl: doctor.user?.avatarUrl ?? null,
      bio: doctor.bio,
      isVerified:
        doctor.onboardingStatus === 'ACTIVE' && doctor.credentials.length > 0,
      isAvailable:
        !quota.isQuotaFull &&
        hasActiveFacility &&
        (doctor as any).acceptingNewContracts !== false,
      clinicalTier,
      ...doctorPricingTierView(doctor),
      remainingSlots: quota.remainingSlots,
      isQuotaFull: quota.isQuotaFull,
      panel: {
        activeCount: quota.activeAndHeldCount,
        maxCapacity: quota.maxCapacity,
      },
      ...(juniorAlternatives ? { juniorAlternatives } : {}),
      ...(lowerPricePackages ? { lowerPricePackages } : {}),
      stats: {
        experienceYears: doctor.experienceYears,
        ratingAvg,
        totalReviews,
        completedEncounters: doctor._count?.encounters ?? 0,
      },
      facility: doctor.facility
        ? {
          id: doctor.facility.id,
          facilityName: doctor.facility.facilityName,
          address: doctor.facility.address,
          verificationStatus: doctor.facility.verificationStatus,
        }
        : null,
      credentials: doctor.credentials.map((credential) => ({
        id: credential.id,
        type: credential.credentialType,
        typeLabel: this.credentialTypeLabel(credential.credentialType),
        issuingAuthority: credential.issuingAuthority,
        issueYear: credential.issueDate
          ? new Date(credential.issueDate).getFullYear()
          : 0,
        verified: credential.platformApproved,
      })),
      treatedCases: doctor.treatedCases.map((item) => ({
        id: item.id,
        summary: item.summary,
      })),
      careModel: this.buildCareModel(careItems),
      carePackages: formattedCarePackages,
      reviews: {
        ratingAvg,
        totalReviews,
        items: reviewItems,
      },
    };
  }

  private async fetchPublicDoctorDetailSources(id: string) {
    return Promise.all([
      this.prisma.doctor.findUnique({
        where: { id },
        select: {
          id: true,
          doctorName: true,
          academicTitle: true,
          specialty: true,
          experienceYears: true,
          clinicalTier: true,
          doctorDegree: true,
          bio: true,
          ratingAvg: true,
          totalReviews: true,
          activePanelCount: true,
          maxPanelCapacity: true,
          onboardingStatus: true,
          acceptingNewContracts: true,
          user: { select: { avatarUrl: true } },
          facility: {
            select: {
              id: true,
              facilityName: true,
              address: true,
              verificationStatus: true,
              facilityTier: true,
              facilityTierVerifiedAt: true,
            },
          },
          credentials: {
            where: { platformApproved: true },
            select: {
              id: true,
              credentialType: true,
              issuingAuthority: true,
              issueDate: true,
              platformApproved: true,
            },
          },
          treatedCases: {
            where: { status: 'APPROVED' },
            orderBy: [{ approvedAt: 'desc' }, { createdAt: 'desc' }],
            select: { id: true, summary: true },
          },
          _count: {
            select: {
              encounters: { where: { encounterStatus: 'COMPLETED' } },
              reviews: true,
            },
          },
        },
      }),
      this.prisma.servicePackage.findMany({
        where: {
          status: 'ACTIVE',
          deletedAt: null,
        },
        orderBy: {
          basePrice: 'asc',
        },
        take: 6,
      }),
      this.prisma.platformCareItem.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          category: true,
          title: true,
          description: true,
          icon: true,
          sortOrder: true,
        },
      }),
      this.prisma.doctorReview.findMany({
        where: { doctorId: id, reviewComment: { not: null } },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          ratingStars: true,
          reviewComment: true,
          createdAt: true,
          encounter: {
            select: {
              contract: {
                select: {
                  homeVisitAddress: true,
                  servicePackage: { select: { packageName: true } },
                },
              },
            },
          },
          familyUnit: {
            select: {
              homeAddress: true,
              representativeUser: { select: { fullName: true } },
            },
          },
        },
      }),
    ]);
  }

  private resolveDoctorSpecialtyKey(specialty: string | null | undefined): string {
    const specLower = (specialty || '').toLowerCase();
    if (specLower.includes('nhi') || specLower.includes('pediatric')) {
      return 'pediatric';
    }
    if (
      specLower.includes('tim') ||
      specLower.includes('lão') ||
      specLower.includes('geriatric')
    ) {
      return 'geriatric';
    }
    return 'general';
  }

  private formatDoctorCarePackages(packages: any[]) {
    return packages.map((pkg) => {
      const priceNum = Number(pkg.basePrice);
      const monthly = Math.round(priceNum / (pkg.durationMonths || 1));
      return {
        id: pkg.id,
        packageCode: pkg.packageCode,
        packageName: pkg.packageName,
        durationMonths: pkg.durationMonths,
        basePrice: priceNum,
        formattedPrice: `${priceNum.toLocaleString('vi-VN')}đ`,
        monthlyPrice: `${monthly.toLocaleString('vi-VN')}đ/tháng`,
        periodicVisitsQuota: pkg.periodicVisitsQuota,
        telehealthQuota: pkg.telehealthQuota,
        includedMembers: pkg.includedMembers,
        maxMembers: pkg.maxMembers,
        additionalMemberMonthlyPrice: Number(pkg.additionalMemberMonthlyPrice),
        highlight: pkg.description || undefined,
        features: [
          `${pkg.periodicVisitsQuota} lượt bác sĩ trực tiếp thăm khám tại nhà`,
          `${pkg.telehealthQuota} lượt tư vấn video Telehealth `,
          'Bác sĩ phụ trách chính & lập phác đồ điều trị gia đình',
          'Hồ sơ bệnh án điện tử (EHR) lưu trữ trọn đời',
        ],
      };
    });
  }

  private async fetchJuniorAlternatives(doctor: {
    id: string;
    specialty: string;
  }) {
    if (typeof this.prisma.doctor?.findMany !== 'function') {
      return [];
    }

    const juniorRows = await this.prisma.doctor.findMany({
      where: {
        id: { not: doctor.id },
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        clinicalTier: 'JUNIOR',
        facility: { verificationStatus: 'ACTIVE' },
      },
      select: {
        id: true,
        doctorName: true,
        specialty: true,
        academicTitle: true,
        experienceYears: true,
        clinicalTier: true,
        bio: true,
        ratingAvg: true,
        totalReviews: true,
        activePanelCount: true,
        maxPanelCapacity: true,
        facility: {
          select: {
            id: true,
            facilityName: true,
            address: true,
            hotline: true,
          },
        },
        user: {
          select: {
            avatarUrl: true,
          },
        },
      },
      orderBy: [{ ratingAvg: 'desc' }, { experienceYears: 'desc' }],
      take: 20,
    });

    const juniorHeldMap =
      typeof this.prisma.medicalContract?.findMany === 'function'
        ? await countActiveAndHeldMap(
          this.prisma,
          juniorRows.map((j) => j.id),
        )
        : new Map<string, number>();

    return juniorRows
      .map((j) =>
        this.mapPublicDoctorListItem(
          j,
          juniorHeldMap.get(j.id) ?? j.activePanelCount ?? 0,
        ),
      )
      .filter((j) => !j.isQuotaFull)
      .sort((a, b) => {
        const sameSpecA =
          a.specialty.toLowerCase() === doctor.specialty.toLowerCase() ? 1 : 0;
        const sameSpecB =
          b.specialty.toLowerCase() === doctor.specialty.toLowerCase() ? 1 : 0;
        if (sameSpecA !== sameSpecB) return sameSpecB - sameSpecA;
        return b.remainingSlots - a.remainingSlots;
      })
      .slice(0, 4);
  }

  async getPublicCareModel(): Promise<DoctorCareModelDto> {
    const items = await this.prisma.platformCareItem.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
      select: {
        id: true,
        category: true,
        title: true,
        description: true,
        icon: true,
        sortOrder: true,
      },
    });

    return this.buildCareModel(items);
  }

  private mapPublicDoctorListItem(doc: any, activeAndHeldCount: number) {
    const quota = computeQuotaMetrics(doc.maxPanelCapacity, activeAndHeldCount);
    const clinicalTier: DoctorClinicalTier =
      doc.clinicalTier ??
      inferDoctorClinicalTier(doc.experienceYears, doc.academicTitle);
    return {
      id: doc.id,
      doctorName: doc.doctorName,
      specialty: doc.specialty,
      academicTitle: doc.academicTitle,
      experienceYears: doc.experienceYears,
      clinicalTier,
      bio: doc.bio,
      ratingAvg: Number(doc.ratingAvg),
      totalReviews: doc.totalReviews,
      isAvailable: !quota.isQuotaFull,
      activePanelCount: quota.activeAndHeldCount,
      maxPanelCapacity: quota.maxCapacity,
      remainingSlots: quota.remainingSlots,
      isQuotaFull: quota.isQuotaFull,
      avatarUrl: doc.user?.avatarUrl || null,
      ...doctorPricingTierView(doc),
      facility: doc.facility
        ? {
          id: doc.facility.id,
          facilityName: doc.facility.facilityName,
          address: doc.facility.address,
          hotline: doc.facility.hotline,
        }
        : doc.facility,
    };
  }

  private buildCareModel(
    items: Array<{
      id: string;
      category: string;
      title: string;
      description: string;
      icon: string | null;
      sortOrder: number;
    }>,
  ): DoctorCareModelDto {
    const mapItem = (item: (typeof items)[number]) => ({
      id: item.id,
      category: item.category,
      title: item.title,
      description: item.description,
      icon: item.icon,
      sortOrder: item.sortOrder,
    });

    return {
      serviceModes: items
        .filter((item) => item.category === 'SERVICE_MODE')
        .map(mapItem),
      commitments: items
        .filter((item) => item.category === 'COMMITMENT')
        .map(mapItem),
    };
  }

  private credentialTypeLabel(type: string): string {
    switch (type) {
      case 'PRACTICE_LICENSE_CCHN':
        return 'Chứng chỉ hành nghề';
      case 'FAMILY_MEDICINE_CERT':
        return 'Chứng nhận Y học gia đình';
      case 'DEGREE':
        return 'Bằng cấp chuyên môn';
      default:
        return 'Chứng chỉ chuyên môn';
    }
  }

  private maskPatientName(fullName?: string | null): string {
    const trimmed = (fullName || '').trim();
    if (!trimmed) {
      return 'Hội viên gia đình';
    }

    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length === 1) {
      return `${tokens[0].charAt(0).toUpperCase()}.`;
    }

    const [first, ...rest] = tokens;
    const initials = rest
      .map((token) => `${token.charAt(0).toUpperCase()}.`)
      .join(' ');

    return `${first} ${initials}`.trim();
  }

  private extractDistrict(homeAddress?: string | null): string | null {
    if (!homeAddress) {
      return null;
    }

    const parts = homeAddress
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length === 0) {
      return null;
    }

    return parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  }

  private mapReviewRow(row: {
    id: string;
    ratingStars: number;
    reviewComment: string | null;
    createdAt: Date;
    encounter?: {
      contract?: {
        homeVisitAddress?: string | null;
        servicePackage?: { packageName: string } | null;
      } | null;
    } | null;
    familyUnit?: {
      homeAddress?: string | null;
      representativeUser?: { fullName?: string | null } | null;
    } | null;
  }): PublicDoctorReviewPreviewItemDto {
    return {
      id: row.id,
      patientDisplayName: this.maskPatientName(
        row.familyUnit?.representativeUser?.fullName,
      ),
      ratingStars: row.ratingStars,
      comment: row.reviewComment,
      packageName: row.encounter?.contract?.servicePackage?.packageName ?? null,
      district: this.extractDistrict(
        row.encounter?.contract?.homeVisitAddress ||
        row.familyUnit?.homeAddress,
      ),
      reviewedAt: row.createdAt,
    };
  }

  async submitConsultationRequest(
    dto: SubmitConsultationRequestDto,
    clientIp?: string,
    userAgent?: string,
  ): Promise<ConsultationRequestResponseDto> {
    if (dto.preferredPackageId) {
      const pkg = await this.prisma.servicePackage.findUnique({
        where: { id: dto.preferredPackageId },
      });
      if (!pkg || pkg.status !== 'ACTIVE' || pkg.deletedAt !== null) {
        throw new BadRequestException(
          'Gói chăm sóc sức khỏe được chọn không hợp lệ hoặc đã ngừng áp dụng',
        );
      }
    }

    const timestampPart = Date.now().toString(36).toUpperCase();
    const randomPart = Math.random().toString(36).substring(2, 6).toUpperCase();
    const ticketId = `CRQ-${timestampPart}-${randomPart}`;
    const submittedAt = new Date();

    await this.prisma.auditLog.create({
      data: {
        action: 'CONSULTATION_REQUEST_SUBMITTED',
        resourceName: 'ConsultationRequest',
        resourceId: ticketId,
        clientIp: clientIp || '127.0.0.1',
        userAgent: userAgent || 'PublicPortal',
        timestamp: submittedAt,
      },
    });

    return {
      ticketId,
      status: 'RECEIVED',
      message:
        'Yêu cầu tư vấn của bạn đã được tiếp nhận thành công. Đội ngũ bác sĩ và nhân viên y tế FamiDoc sẽ liên hệ tư vấn trong thời gian sớm nhất.',
      submittedAt,
    };
  }

  async getDoctorReviews(
    id: string,
    query: LookupDoctorReviewsQueryDto,
  ): Promise<PublicDoctorReviewsResponseDto> {
    const doctor = await this.prisma.doctor.findUnique({
      where: { id },
      select: {
        id: true,
        onboardingStatus: true,
      },
    });

    if (!doctor || doctor.onboardingStatus !== 'ACTIVE') {
      throw new NotFoundException(
        'Không tìm thấy bác sĩ hoặc bác sĩ chưa được kích hoạt',
      );
    }

    const page = Math.max(1, query.page || 1);
    const limit = Math.min(50, Math.max(1, query.limit || 5));
    const skip = (page - 1) * limit;

    const where: any = {
      doctorId: id,
    };

    if (query.rating) {
      where.ratingStars = query.rating;
    }

    const [total, reviews] = await Promise.all([
      this.prisma.doctorReview.count({ where }),
      this.prisma.doctorReview.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          ratingStars: true,
          reviewComment: true,
          createdAt: true,
          encounter: {
            select: {
              contract: {
                select: {
                  homeVisitAddress: true,
                  servicePackage: { select: { packageName: true } },
                },
              },
            },
          },
          familyUnit: {
            select: {
              homeAddress: true,
              representativeUser: { select: { fullName: true } },
            },
          },
        },
      }),
    ]);

    const items: PublicDoctorReviewItemDto[] = reviews.map((r) => ({
      id: r.id,
      patientDisplayName: this.maskPatientName(
        r.familyUnit?.representativeUser?.fullName,
      ),
      ratingStars: r.ratingStars,
      comment: r.reviewComment,
      packageName: r.encounter?.contract?.servicePackage?.packageName ?? null,
      district: this.extractDistrict(
        (r.encounter?.contract as { homeVisitAddress?: string | null } | null)
          ?.homeVisitAddress || r.familyUnit?.homeAddress,
      ),
      createdAt: r.createdAt,
    }));

    return {
      items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async getSupportedBanks(): Promise<PublicBanksResponseDto> {
    const now = Date.now();
    if (
      this.bankCache &&
      now - this.bankCache.fetchedAtMs < VIETQR_BANKS_CACHE_TTL_MS
    ) {
      return {
        source: 'cache',
        updatedAt: new Date(this.bankCache.fetchedAtMs).toISOString(),
        items: this.bankCache.items,
      };
    }

    try {
      const items = await this.fetchAndCacheBanks();
      return {
        source: 'vietqr',
        updatedAt: new Date(this.bankCache?.fetchedAtMs ?? now).toISOString(),
        items,
      };
    } catch (error) {
      this.logger.warn(
        `Không thể tải danh sách ngân hàng từ VietQR API: ${error instanceof Error ? error.message : String(error)
        }`,
      );
      if (this.bankCache) {
        return {
          source: 'cache',
          updatedAt: new Date(this.bankCache.fetchedAtMs).toISOString(),
          items: this.bankCache.items,
        };
      }
      return {
        source: 'fallback',
        updatedAt: new Date(now).toISOString(),
        items: FALLBACK_VIETQR_BANKS,
      };
    }
  }

  private async fetchAndCacheBanks(): Promise<PublicBankItemDto[]> {
    if (!this.bankFetchInFlight) {
      this.bankFetchInFlight = this.requestBanksFromVietQr().finally(() => {
        this.bankFetchInFlight = null;
      });
    }
    return this.bankFetchInFlight;
  }

  private async requestBanksFromVietQr(): Promise<PublicBankItemDto[]> {
    const response = await fetch(VIETQR_BANKS_API_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(VIETQR_BANKS_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = (await response.json()) as {
      code?: string;
      data?: Array<Record<string, unknown>>;
    };
    const rawItems = Array.isArray(payload?.data) ? payload.data : [];
    const normalized = rawItems
      .map((raw, index): PublicBankItemDto | null => {
        const bin = String(raw.bin ?? '').trim();
        const code = String(raw.code ?? '').trim();
        const name = String(raw.name ?? '').trim();
        if (!bin || !code || !name) return null;
        const shortName = String(
          raw.shortName ?? raw.short_name ?? code,
        ).trim();
        const logo = String(raw.logo ?? '').trim();
        return {
          id: Number(raw.id) || index + 1,
          name,
          code,
          bin,
          shortName: shortName || code,
          logo,
          transferSupported: Number(
            raw.transferSupported ?? raw.isTransfer ?? 1,
          ),
          lookupSupported: Number(raw.lookupSupported ?? 0),
        };
      })
      .filter((item): item is PublicBankItemDto => item !== null)
      .sort((a, b) => {
        if (a.transferSupported !== b.transferSupported) {
          return b.transferSupported - a.transferSupported;
        }
        return a.shortName.localeCompare(b.shortName, 'vi');
      });

    if (normalized.length === 0) {
      throw new Error('VietQR trả về danh sách ngân hàng rỗng');
    }

    this.bankCache = {
      items: normalized,
      fetchedAtMs: Date.now(),
    };
    return normalized;
  }
}
