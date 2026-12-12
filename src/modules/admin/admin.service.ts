import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  buildActiveAndHeldWhere,
  MAX_PANEL_CAPACITY,
  MIN_PANEL_CAPACITY,
} from '../contracts/pricing/doctor-quota.helper';
import { Prisma } from '@prisma/client';
import {
  getVietnamMonthWindow,
  todayInVietnam,
} from '../../core/business/business-helpers';
import { PrismaService } from '../../core/database/prisma.service';
import { StorageService } from '../../core/services/storage.service';
import {
  cancelPendingProfileRevisions,
  deleteStoredFilesQuietly,
} from '../doctors/utils/profile-revision-cancel.util';
import {
  moneyToNumber,
  serializable,
} from '../../core/database/prisma-transaction';
import type { AuthenticatedUser } from '../../core/auth/authenticated-request';
import {
  AUTH_SERVICE_TOKEN,
  type IAuthService,
} from '../auth/services/interfaces/auth.service.interface';
import type {
  AdminAccountStatusDto,
  AdminAuditQuery,
  AdminComplaintsQuery,
  AdminFinanceReportQuery,
  AdminOverviewQuery,
  AdminUsersQuery,
} from './admin.dto';

const userFields = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  role: true,
  status: true,
  createdAt: true,
} as const;
const accountActions = ['ADMIN_SUSPEND_USER', 'ADMIN_RESTORE_USER'];
const complaintFields = {
  id: true,
  complaintCode: true,
  contractId: true,
  b2bContractId: true,
  encounterId: true,
  complaintCategory: true,
  description: true,
  evidenceAttachments: true,
  doctorResponse: true,
  doctorEvidenceAttachments: true,
  doctorRespondedAt: true,
  familyResponse: true,
  familyEvidenceAttachments: true,
  familyRespondedAt: true,
  status: true,
  createdAt: true,
  facilityReviewedAt: true,
  complainantUser: { select: { id: true, fullName: true, role: true } },
  _count: { select: { messages: true } },
  contract: {
    select: {
      contractNumber: true,
      careGroupName: true,
      facility: { select: { facilityName: true } },
      doctor: { select: { doctorName: true } },
      familyUnit: {
        select: {
          representativeUser: { select: { id: true, fullName: true } },
        },
      },
    },
  },
  b2bContract: {
    select: {
      id: true,
      contractCode: true,
      status: true,
      platformCommissionRate: true,
      facilityRevenueRate: true,
      startDate: true,
      endDate: true,
      facility: {
        select: {
          id: true,
          facilityName: true,
          facilityTier: true,
        },
      },
    },
  },
} satisfies Prisma.ComplaintSelect;

function windowInVietnam(period: AdminOverviewQuery['period']) {
  const now = new Date(Date.now() + 7 * 3600_000);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  if (period === 'weekly') {
    const monday = day - ((now.getUTCDay() + 6) % 7);
    return {
      start: new Date(Date.UTC(year, month, monday)),
      end: new Date(Date.UTC(year, month, monday + 7)),
      days: Array.from(
        { length: 7 },
        (_, i) => new Date(Date.UTC(year, month, monday + i)),
      ),
    };
  }
  if (period === 'yearly') {
    return {
      start: new Date(Date.UTC(year, 0, 1)),
      end: new Date(Date.UTC(year + 1, 0, 1)),
      days: Array.from(
        { length: 12 },
        (_, i) => new Date(Date.UTC(year, i, 1)),
      ),
    };
  }
  return {
    start: new Date(Date.UTC(year, month, 1)),
    end: new Date(Date.UTC(year, month + 1, 1)),
    days: Array.from(
      { length: new Date(Date.UTC(year, month + 1, 0)).getUTCDate() },
      (_, i) => new Date(Date.UTC(year, month, i + 1)),
    ),
  };
}

@Injectable()
export class AdminService {
  constructor(
    private readonly db: PrismaService,
    @Inject(AUTH_SERVICE_TOKEN) private readonly auth: IAuthService,
    private readonly storage?: StorageService,
  ) {}

  async resendFacilityInvite(
    actor: AuthenticatedUser,
    id: string,
    ip?: string,
  ) {
    if (actor.role !== 'ADMIN')
      throw new ForbiddenException(
        'Chỉ Admin được gửi lại mã thiết lập mật khẩu.',
      );
    const facility = await this.db.healthcareFacility.findUnique({
      where: { id },
      select: {
        verificationStatus: true,
        user: { select: { status: true, email: true } },
      },
    });
    if (!facility) throw new NotFoundException('Không tìm thấy cơ sở y tế.');
    if (
      facility.user.status !== 'ACTIVE' ||
      facility.verificationStatus !== 'PENDING'
    )
      throw new ConflictException(
        'Chỉ gửi lại mã cho CSYT đã được cấp tài khoản và đang hoàn thiện hồ sơ.',
      );
    await this.auth.requestForgotPassword({ email: facility.user.email });
    await this.db.auditLog.create({
      data: {
        actorUserId: actor.id,
        action: 'FACILITY_INVITE_RESENT',
        resourceName: 'HealthcareFacility',
        resourceId: id,
        clientIp: ip?.slice(0, 45) ?? 'unknown',
      },
    });
    return { message: 'Đã gửi mã thiết lập lại mật khẩu qua email.' };
  }

  async listUsers(query: AdminUsersQuery) {
    const { q, role, page, limit } = query;
    const where: Prisma.UserWhereInput = {
      role,
      ...(q
        ? {
            OR: [
              { fullName: { contains: q, mode: 'insensitive' } },
              { email: { contains: q, mode: 'insensitive' } },
              { phone: { contains: q } },
            ],
          }
        : {}),
    };
    const [users, total] = await Promise.all([
      this.db.user.findMany({
        where,
        select: {
          ...userFields,
          healthcareFacility: { select: { verificationStatus: true } },
          doctor: { select: { onboardingStatus: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.user.count({ where }),
    ]);
    const suspended = users
      .filter((user) => user.status === 'SUSPENDED')
      .map((user) => user.id);
    const events = suspended.length
      ? await this.db.auditLog.findMany({
          where: {
            resourceName: 'users',
            resourceId: { in: suspended },
            action: { in: accountActions },
          },
          orderBy: { id: 'desc' },
          distinct: ['resourceId'],
          select: { resourceId: true, action: true },
        })
      : [];
    const eligible = new Set(
      events
        .filter((event) => event.action === accountActions[0])
        .map((event) => event.resourceId),
    );
    return {
      items: users.map(({ healthcareFacility, doctor, ...user }) => ({
        ...user,
        canRestore:
          user.role !== 'ADMIN' &&
          eligible.has(user.id) &&
          healthcareFacility?.verificationStatus !== 'SUSPENDED' &&
          doctor?.onboardingStatus !== 'SUSPENDED',
      })),
      total,
      page,
      limit,
    };
  }

  async changeStatus(
    actor: AuthenticatedUser,
    id: string,
    dto: AdminAccountStatusDto,
    ip?: string,
  ) {
    if (actor.role !== 'ADMIN' || id === actor.id)
      throw new ForbiddenException(
        'Tài khoản này không thể thay đổi trạng thái tại đây.',
      );
    let cancelledFiles: string[] = [];
    const result = await serializable(this.db, async (tx) => {
      const user = await tx.user.findUnique({
        where: { id },
        select: {
          ...userFields,
          healthcareFacility: { select: { verificationStatus: true } },
          doctor: { select: { onboardingStatus: true } },
        },
      });
      if (!user) throw new NotFoundException('Không tìm thấy tài khoản.');
      if (user.role === 'ADMIN')
        throw new ForbiddenException(
          'Tài khoản Admin không thể thay đổi trạng thái tại đây.',
        );
      const expected = dto.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED';
      if (user.status !== expected)
        throw new ConflictException(
          'Trạng thái tài khoản đã thay đổi. Hãy tải lại danh sách.',
        );
      if (dto.status === 'ACTIVE') {
        const lastAction = await tx.auditLog.findFirst({
          where: {
            resourceName: 'users',
            resourceId: id,
            action: { in: accountActions },
          },
          orderBy: { id: 'desc' },
        });
        if (
          lastAction?.action !== accountActions[0] ||
          user.healthcareFacility?.verificationStatus === 'SUSPENDED' ||
          user.doctor?.onboardingStatus === 'SUSPENDED'
        ) {
          throw new ConflictException(
            'Tài khoản cần được xử lý qua quy trình thẩm định tương ứng.',
          );
        }
      }
      const updated = await tx.user.update({
        where: { id },
        data: { status: dto.status },
        select: userFields,
      });
      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          resourceName: 'users',
          resourceId: id,
          clientIp: ip?.slice(0, 45) ?? 'unknown',
          action:
            dto.status === 'SUSPENDED' ? accountActions[0] : accountActions[1],
          details: {
            previousStatus: user.status,
            status: dto.status,
            reason: dto.reason,
          },
        },
      });
      // Đình chỉ tài khoản thì bản chỉnh sửa hồ sơ đang chờ cũng hết hiệu lực.
      cancelledFiles =
        dto.status === 'SUSPENDED'
          ? await cancelPendingProfileRevisions(
              tx,
              { userId: id },
              'Hệ thống tự hủy do tài khoản bị tạm đình chỉ.',
            )
          : [];
      return updated;
    });
    await deleteStoredFilesQuietly(this.storage, cancelledFiles);
    return result;
  }

  async auditLogs({
    resourceName,
    resourceId,
    action,
    q,
    page,
    limit,
  }: AdminAuditQuery) {
    const where: Prisma.AuditLogWhereInput = {
      ...(resourceName ? { resourceName } : {}),
      ...(resourceId ? { resourceId } : {}),
      ...(action ? { action } : {}),
      ...(q
        ? {
            OR: [
              { action: { contains: q, mode: 'insensitive' } },
              { resourceName: { contains: q, mode: 'insensitive' } },
              { resourceId: { contains: q, mode: 'insensitive' } },
              { clientIp: { contains: q } },
              { actorUser: { fullName: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [records, total] = await Promise.all([
      this.db.auditLog.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          timestamp: true,
          action: true,
          resourceName: true,
          resourceId: true,
          clientIp: true,
          details: true,
          actorUser: { select: { fullName: true, role: true } },
        },
      }),
      this.db.auditLog.count({ where }),
    ]);
    return {
      items: records.map((record) => ({ ...record, id: record.id.toString() })),
      total,
      page,
      limit,
    };
  }

  async complaints(
    { status, page, limit, complainantRole, sort, q }: AdminComplaintsQuery,
    facilityUserId?: string,
  ) {
    const keyword = q?.trim();
    const facilityOr: Prisma.ComplaintWhereInput[] | null = facilityUserId
      ? [
          { contract: { facility: { userId: facilityUserId } } },
          { b2bContract: { facility: { userId: facilityUserId } } },
        ]
      : null;
    // Lỗi nền tảng do gia đình/bác sĩ gửi không hiển thị cho CSYT (chỉ khiếu nại CSYT tự gửi).
    const hiddenForFacility: Prisma.ComplaintWhereInput | null = facilityUserId
      ? {
          NOT: {
            complaintCategory: 'PLATFORM_SYSTEM_ERROR',
            complainantUserId: { not: facilityUserId },
          },
        }
      : null;
    const keywordOr: Prisma.ComplaintWhereInput[] | null = keyword
      ? [
          { complaintCode: { contains: keyword, mode: 'insensitive' } },
          {
            complainantUser: {
              fullName: { contains: keyword, mode: 'insensitive' },
            },
          },
          {
            contract: {
              familyUnit: {
                representativeUser: {
                  fullName: { contains: keyword, mode: 'insensitive' },
                },
              },
            },
          },
          {
            b2bContract: {
              contractCode: { contains: keyword, mode: 'insensitive' },
            },
          },
          {
            b2bContract: {
              facility: {
                facilityName: { contains: keyword, mode: 'insensitive' },
              },
            },
          },
        ]
      : null;
    const where: Prisma.ComplaintWhereInput = {
      status,
      ...(hiddenForFacility ? { NOT: hiddenForFacility.NOT } : {}),
      ...(complainantRole
        ? { complainantUser: { role: complainantRole } }
        : {}),
      ...(facilityOr && keywordOr
        ? { AND: [{ OR: facilityOr }, { OR: keywordOr }] }
        : facilityOr
          ? { OR: facilityOr }
          : keywordOr
            ? { OR: keywordOr }
            : {}),
    };
    const orderBy: Prisma.ComplaintOrderByWithRelationInput[] =
      sort === 'oldest'
        ? [{ createdAt: 'asc' }, { id: 'asc' }]
        : sort === 'code_asc'
          ? [{ complaintCode: 'asc' }, { createdAt: 'desc' }]
          : sort === 'code_desc'
            ? [{ complaintCode: 'desc' }, { createdAt: 'desc' }]
            : sort === 'status'
              ? [{ status: 'asc' }, { createdAt: 'desc' }]
              : [{ createdAt: 'desc' }, { id: 'asc' }];
    const [items, total] = await Promise.all([
      this.db.complaint.findMany({
        where,
        select: complaintFields,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.complaint.count({ where }),
    ]);
    return { items, total, page, limit };
  }

  async financeReport({ year, environment }: AdminFinanceReportQuery) {
    const now = new Date();
    const reportYear = year ?? todayInVietnam(now).getUTCFullYear();
    const { start } = getVietnamMonthWindow(reportYear, 1);
    const { start: end } = getVietnamMonthWindow(reportYear + 1, 1);

    const rows = await this.db.$queryRaw<
      {
        month: number | null;
        receivedVnd: Prisma.Decimal;
        paidVnd: Prisma.Decimal;
        purchasingFamilies: number;
      }[]
    >`
      WITH cash_movements AS (
        SELECT invoice.paid_at AS occurred_at, invoice.total_payable AS amount,
          TRUE AS is_income, contract.family_id AS purchasing_family_id
        FROM invoices AS invoice
        LEFT JOIN medical_contracts AS contract
          ON contract.id = invoice.contract_id
          AND invoice.addendum_id IS NULL AND invoice.encounter_id IS NULL
        WHERE invoice.environment = ${environment} AND invoice.payment_status = 'PAID'
          AND invoice.paid_at >= ${start} AND invoice.paid_at < ${end} AND invoice.paid_at <= ${now}
        UNION ALL
        SELECT settled_at, facility_payout_amount, FALSE, NULL::uuid
        FROM facility_settlements
        WHERE environment = ${environment} AND disbursement_status = 'SETTLED'
          AND settled_at >= ${start} AND settled_at < ${end} AND settled_at <= ${now}
      )
      SELECT month,
        COALESCE(SUM(amount) FILTER (WHERE is_income), 0) AS "receivedVnd",
        COALESCE(SUM(amount) FILTER (WHERE NOT is_income), 0) AS "paidVnd",
        COUNT(DISTINCT purchasing_family_id)::integer AS "purchasingFamilies"
      FROM (
        SELECT EXTRACT(MONTH FROM occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::integer AS month,
          amount, is_income, purchasing_family_id
        FROM cash_movements
      ) AS monthly_cash_movements
      GROUP BY GROUPING SETS ((month), ())
    `;

    const byMonth = new Map(rows.map((row) => [row.month, row]));
    const months = Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const row = byMonth.get(month);
      return {
        month,
        receivedVnd: row ? moneyToNumber(row.receivedVnd) : 0,
        paidVnd: row ? moneyToNumber(row.paidVnd) : 0,
      };
    });
    // Dòng tổng đếm hộ theo cả năm vì một hộ có thể mua gói ở nhiều tháng.
    const yearly = byMonth.get(null);

    return {
      year: reportYear,
      environment,
      totals: {
        purchasingFamilies: yearly?.purchasingFamilies ?? 0,
        receivedVnd: yearly ? moneyToNumber(yearly.receivedVnd) : 0,
        paidVnd: yearly ? moneyToNumber(yearly.paidVnd) : 0,
        netVnd: yearly
          ? moneyToNumber(yearly.receivedVnd.minus(yearly.paidVnd))
          : 0,
      },
      months,
    };
  }

  async overview(
    period: AdminOverviewQuery['period'],
    environment: AdminOverviewQuery['environment'] = 'LIVE',
  ) {
    const { start, end, days } = windowInVietnam(period);
    const currentYear = new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
    const isDemo = environment === 'TEST';
    const demoEmail = { endsWith: '@demo.famidoc.invalid' };
    const user = {
      status: 'ACTIVE',
      ...(isDemo ? { email: demoEmail } : { NOT: { email: demoEmail } }),
    } satisfies Prisma.UserWhereInput;
    const open = {
      status: { in: ['SUBMITTED', 'INVESTIGATING'] },
      contract: { isDemo },
    } satisfies Prisma.ComplaintWhereInput;
    const [
      paid,
      activeContracts,
      doctors,
      facilities,
      openComplaints,
      queue,
      rows,
    ] = await Promise.all([
      this.db.invoice.aggregate({
        where: {
          environment,
          paymentStatus: 'PAID',
          paidAt: {
            gte: new Date(Date.UTC(currentYear, 0, 1) - 7 * 3600_000),
            lte: new Date(),
          },
        },
        _sum: { totalPayable: true },
      }),
      this.db.medicalContract.count({
        where: { contractStatus: 'ACTIVE', isDemo },
      }),
      this.db.doctor.count({ where: { onboardingStatus: 'ACTIVE', user } }),
      this.db.healthcareFacility.count({
        where: { verificationStatus: 'ACTIVE', user },
      }),
      this.db.complaint.count({ where: open }),
      this.db.complaint.findMany({
        where: open,
        select: complaintFields,
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      this.db.encounter.groupBy({
        by: ['scheduledDate', 'encounterType', 'encounterStatus'],
        where: { scheduledDate: { gte: start, lt: end }, contract: { isDemo } },
        _count: { _all: true },
      }),
    ]);
    const buckets = new Map(
      days.map((date) => {
        const key = date.toISOString().slice(0, period === 'yearly' ? 7 : 10);
        return [
          key,
          {
            label:
              period === 'yearly'
                ? `T${date.getUTCMonth() + 1}`
                : `${date.getUTCDate()}/${date.getUTCMonth() + 1}`,
            HOME_VISIT: 0,
            TELEHEALTH: 0,
            FACILITY_VISIT: 0,
          },
        ];
      }),
    );
    const counts = { total: 0, completed: 0, pending: 0, cancelled: 0 };
    for (const row of rows) {
      const n = row._count._all;
      const bucket = buckets.get(
        row.scheduledDate.toISOString().slice(0, period === 'yearly' ? 7 : 10),
      );
      if (bucket) bucket[row.encounterType] += n;
      counts.total += n;
      if (row.encounterStatus === 'COMPLETED') counts.completed += n;
      else if (row.encounterStatus === 'CANCELLED') counts.cancelled += n;
      else counts.pending += n;
    }
    return {
      gmvVnd: paid._sum.totalPayable
        ? moneyToNumber(paid._sum.totalPayable)
        : 0,
      activeContracts,
      doctors,
      facilities,
      openComplaints,
      queue,
      counts,
      series: [...buckets.values()],
    };
  }

  async getRevenueConfig() {
    const rows = await this.db.systemConfiguration.findMany({
      where: { configKey: { in: [...REVENUE_CONFIG_KEYS] } },
      select: { configKey: true, configValue: true, updatedAt: true },
    });
    return toRevenueConfig(rows);
  }

  async updateRevenueConfig(
    actor: AuthenticatedUser,
    dto: { facilityRevenueRate: number; platformCommissionRate: number },
    ip?: string,
  ) {
    if (dto.facilityRevenueRate + dto.platformCommissionRate !== 100) {
      throw new BadRequestException(
        'Tổng tỷ lệ doanh thu cơ sở y tế và hoa hồng nền tảng phải đúng bằng 100%',
      );
    }
    return this.db.$transaction(async (tx) => {
      const before = toRevenueConfig(
        await tx.systemConfiguration.findMany({
          where: { configKey: { in: [...REVENUE_CONFIG_KEYS] } },
          select: { configKey: true, configValue: true, updatedAt: true },
        }),
      );
      const values = {
        FACILITY_REVENUE_RATE: dto.facilityRevenueRate,
        PLATFORM_COMMISSION_RATE: dto.platformCommissionRate,
      } as const;
      for (const key of REVENUE_CONFIG_KEYS) {
        await tx.systemConfiguration.upsert({
          where: { configKey: key },
          create: {
            configKey: key,
            configValue: String(values[key]),
            description: REVENUE_CONFIG_DESCRIPTIONS[key],
            updatedBy: actor.id,
          },
          update: { configValue: String(values[key]), updatedBy: actor.id },
        });
      }
      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'ADMIN_UPDATE_REVENUE_CONFIG',
          resourceName: 'system_configurations',
          resourceId: 'REVENUE_RATES',
          clientIp: (ip ?? 'unknown').slice(0, 45),
          details: {
            previous: {
              facilityRevenueRate: before.facilityRevenueRate,
              platformCommissionRate: before.platformCommissionRate,
            },
            next: values,
          },
        },
      });
      return toRevenueConfig(
        await tx.systemConfiguration.findMany({
          where: { configKey: { in: [...REVENUE_CONFIG_KEYS] } },
          select: { configKey: true, configValue: true, updatedAt: true },
        }),
      );
    });
  }

  async updateDoctorPanelCapacity(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: { maxPanelCapacity: number; reason: string },
    ip?: string,
  ) {
    if (
      !Number.isInteger(dto.maxPanelCapacity) ||
      dto.maxPanelCapacity < MIN_PANEL_CAPACITY ||
      dto.maxPanelCapacity > MAX_PANEL_CAPACITY
    ) {
      throw new BadRequestException(
        `Hạn mức hộ gia đình của bác sĩ phải là số nguyên từ ${MIN_PANEL_CAPACITY} đến ${MAX_PANEL_CAPACITY} hộ`,
      );
    }

    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM doctors WHERE id = ${doctorId}::uuid FOR UPDATE`;
      const doctor = await tx.doctor.findUnique({
        where: { id: doctorId },
        select: { id: true, doctorName: true, maxPanelCapacity: true },
      });
      if (!doctor) {
        throw new NotFoundException('Không tìm thấy bác sĩ');
      }

      const activeAndHeldCount = await tx.medicalContract.count({
        where: buildActiveAndHeldWhere(doctor.id),
      });
      if (dto.maxPanelCapacity < activeAndHeldCount) {
        throw new ConflictException(
          `Hạn mức mới (${dto.maxPanelCapacity}) không được thấp hơn số hộ gia đình đang hiệu lực/giữ chỗ (${activeAndHeldCount})`,
        );
      }

      const updated = await tx.doctor.update({
        where: { id: doctor.id },
        data: { maxPanelCapacity: dto.maxPanelCapacity },
        select: {
          id: true,
          doctorName: true,
          maxPanelCapacity: true,
          activePanelCount: true,
        },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'ADMIN_UPDATE_DOCTOR_PANEL_CAPACITY',
          resourceName: 'Doctor',
          resourceId: doctor.id,
          clientIp: (ip ?? 'unknown').slice(0, 45),
          details: {
            previousMaxPanel: doctor.maxPanelCapacity,
            newMaxPanel: dto.maxPanelCapacity,
            reason: dto.reason.trim(),
          },
        },
      });

      return updated;
    });
  }

  async listFamilies(q?: string) {
    const trimmed = q?.trim();
    const families = await this.db.familyUnit.findMany({
      where: {
        representativeUser: {
          status: 'ACTIVE',
          ...(trimmed
            ? {
                OR: [
                  { fullName: { contains: trimmed, mode: 'insensitive' } },
                  { phone: { contains: trimmed, mode: 'insensitive' } },
                  { email: { contains: trimmed, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
      },
      select: {
        id: true,
        homeAddress: true,
        representativeUser: {
          select: {
            id: true,
            fullName: true,
            phone: true,
            email: true,
          },
        },
        patients: {
          where: { status: 'ACTIVE' },
          select: {
            id: true,
            fullName: true,
            relationshipToHead: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return {
      items: families.map((family) => ({
        id: family.id,
        homeAddress: family.homeAddress,
        representativeName: family.representativeUser.fullName,
        representativePhone: family.representativeUser.phone,
        representativeEmail: family.representativeUser.email,
        patients: family.patients.map((patient) => ({
          id: patient.id,
          fullName: patient.fullName,
          relationship: patient.relationshipToHead,
        })),
      })),
    };
  }
}

const REVENUE_CONFIG_KEYS = [
  'FACILITY_REVENUE_RATE',
  'PLATFORM_COMMISSION_RATE',
] as const;
const REVENUE_CONFIG_DESCRIPTIONS = {
  FACILITY_REVENUE_RATE:
    'Tỷ lệ % doanh thu mặc định thuộc cơ sở y tế khi lập hợp đồng B2B mới',
  PLATFORM_COMMISSION_RATE:
    'Tỷ lệ % hoa hồng nền tảng mặc định khi lập hợp đồng B2B mới',
} as const;

// Giá trị thiếu hoặc hỏng trong DB quay về mặc định 85/15.
function toRevenueConfig(
  rows: { configKey: string; configValue: string; updatedAt: Date }[],
) {
  const read = (key: string, fallback: number) => {
    const value = Number(
      rows.find((row) => row.configKey === key)?.configValue,
    );
    return Number.isInteger(value) ? value : fallback;
  };
  const facilityRevenueRate = read('FACILITY_REVENUE_RATE', 85);
  const platformCommissionRate = read('PLATFORM_COMMISSION_RATE', 15);
  const valid = facilityRevenueRate + platformCommissionRate === 100;
  const updatedAt = rows.reduce<Date | null>(
    (latest, row) =>
      !latest || row.updatedAt > latest ? row.updatedAt : latest,
    null,
  );
  return {
    facilityRevenueRate: valid ? facilityRevenueRate : 85,
    platformCommissionRate: valid ? platformCommissionRate : 15,
    updatedAt: updatedAt?.toISOString() ?? null,
  };
}
