import { calculateMonthlyInvoiceShares } from '../../pricing/monthly-recognition';
import { buildSettlementNotification } from '../../notifications/settlement-notification';
import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { FacilitySettlement } from '@prisma/client';
import { PrismaService } from '../../../../core/database/prisma.service';
import { serializable } from '../../../../core/database/prisma-transaction';
import {
  todayInVietnam,
  writeBusinessAudit,
} from '../../../../core/business/business-helpers';
import {
  FINANCE_INVOICE_INCLUDE,
  type IFinanceRepository,
  type FinanceSession,
  type RevenueFilter,
} from '../interfaces/finance.repository.interface';
@Injectable()
export class FinanceRepositoryImpl implements IFinanceRepository {
  constructor(private readonly prisma: PrismaService) {}
  transaction<T>(work: (session: FinanceSession) => Promise<T>) {
    return serializable(this.prisma, (tx) =>
      work(new PrismaFinanceSession(tx)),
    );
  }
}
class PrismaFinanceSession implements FinanceSession {
  constructor(private readonly tx: Prisma.TransactionClient) {}
  // Điểm sao phục vụ giám sát chất lượng, không tham gia công thức tiền chi trả.
  async getSatisfactionSummary(filter: RevenueFilter) {
    const groups = await this.tx.doctorReview.groupBy({
      by: ['doctorId'],
      where: {
        createdAt: { gte: filter.start, lt: filter.end },
        encounter: {
          contract: {
            facilityId: filter.facilityId,
            isDemo: filter.environment === 'TEST',
          },
        },
      },
      _avg: { ratingStars: true },
      _count: true,
    });
    const reviewCount = groups.reduce((sum, r) => sum + r._count, 0);
    return {
      reviewCount,
      averageStars: reviewCount
        ? groups.reduce(
            (sum, r) => sum + (r._avg.ratingStars ?? 0) * r._count,
            0,
          ) / reviewCount
        : null,
      affectsPayout: false as const,
      byDoctor: groups.map((r) => ({
        doctorId: r.doctorId,
        averageStars: r._avg.ratingStars,
        reviewCount: r._count,
      })),
    };
  }
  findFacilityForUser(userId: string) {
    return this.tx.healthcareFacility.findUnique({
      where: { userId },
      select: { id: true },
    });
  }
  async hasOperationalStaffingContract(facilityId: string): Promise<boolean> {
    const contract = await this.tx.b2bStaffingContract.findFirst({
      where: {
        facilityId,
        status: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] },
      },
      select: { id: true },
    });
    return Boolean(contract);
  }
  async getFacilityBusinessInputs(
    filter: RevenueFilter & { facilityId: string },
  ) {
    const now = new Date();
    const today = todayInVietnam(now);
    const contractScope = {
      facilityId: filter.facilityId,
      isDemo: filter.environment === 'TEST',
    };
    const [doctors, activeContracts, packageInvoices] = await Promise.all([
      this.tx.doctor.findMany({
        where: {
          facilityId: filter.facilityId,
          onboardingStatus: 'ACTIVE',
          user: { status: 'ACTIVE' },
        },
        select: { id: true, doctorName: true, specialty: true },
        orderBy: [{ doctorName: 'asc' }, { id: 'asc' }],
      }),
      this.tx.medicalContract.findMany({
        where: {
          ...contractScope,
          contractStatus: 'ACTIVE',
          startDate: { lte: today },
          endDate: { gt: today },
        },
        select: { id: true, familyId: true, doctorId: true },
      }),
      this.fetchFacilityPackageInvoices(filter, contractScope, now),
    ]);
    const paidInvoices = packageInvoices.filter(
      (invoice) =>
        invoice.paidAt !== null &&
        invoice.paidAt >= filter.start &&
        invoice.paidAt < filter.end &&
        invoice.paidAt <= now,
    );
    const staffingRates = await this.tx.b2bStaffingContract.findMany({
      where: {
        facilityId: filter.facilityId,
        status: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] },
      },
      select: {
        platformCommissionRate: true,
        startDate: true,
        endDate: true,
        status: true,
        createdAt: true,
      },
    });
    return {
      doctors,
      activeContracts,
      paidInvoices,
      packageInvoices,
      staffingRates,
    };
  }

  private fetchFacilityPackageInvoices(
    filter: RevenueFilter & { facilityId: string },
    contractScope: { facilityId: string; isDemo: boolean },
    now: Date,
  ) {
    return this.tx.invoice.findMany({
      // Mỗi hợp đồng chỉ có một hóa đơn gốc PAID. Phụ lục và ca khám không tính là mua gói.
      // Lấy cả gói mua trong kỳ và gói đã thanh toán trước đó nhưng còn phục vụ trong kỳ báo cáo.
      where: {
        environment: filter.environment,
        paymentStatus: 'PAID',
        addendumId: null,
        encounterId: null,
        paidAt: { lt: filter.end, lte: now },
        contract: contractScope,
        OR: [
          { paidAt: { gte: filter.start } },
          {
            contract: {
              is: {
                ...contractScope,
                contractStatus: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] },
                startDate: { lt: filter.end },
                endDate: { gt: filter.start },
              },
            },
          },
        ],
      },
      select: {
        id: true,
        invoiceCode: true,
        paidAt: true,
        totalPayable: true,
        addendumId: true,
        settlementItems: {
          select: {
            recognitionYear: true,
            recognitionMonth: true,
            recognitionBasis: true,
            grossAmount: true,
            vatAmount: true,
            netAmount: true,
            platformFeeAmount: true,
            facilityShareAmount: true,
            serviceFrom: true,
            serviceUntil: true,
          },
        },
        contract: {
          select: {
            id: true,
            contractNumber: true,
            contractStatus: true,
            startDate: true,
            endDate: true,
            terminatedAt: true,
            memberCount: true,
            familyId: true,
            familyUnit: {
              select: {
                representativeUser: { select: { fullName: true } },
              },
            },
            doctor: {
              select: { id: true, doctorName: true, specialty: true },
            },
            servicePackage: {
              select: {
                lineageCode: true,
                packageName: true,
                durationMonths: true,
              },
            },
            encounters: {
              where: { encounterStatus: { not: 'CANCELLED' } },
              select: {
                doctor: {
                  select: { id: true, doctorName: true, specialty: true },
                },
              },
            },
          },
        },
      },
      orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
    });
  }
  async findEligibleInvoices(filter: RevenueFilter) {
    const rows = await this.tx.invoice.findMany({
      where: {
        paymentStatus: 'PAID',
        paidAt: { lt: filter.end },
        environment: filter.environment,
        contract: {
          facilityId: filter.facilityId,
          isDemo: filter.environment === 'TEST',
          contractStatus: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] },
          startDate: { lt: filter.end },
          endDate: { gt: filter.start },
        },
        acceptedTransaction: {
          outcome: 'MATCHED',
          signatureVerified: true,
          transferType: 'in',
          environment: filter.environment,
        },
        // Hóa đơn đã quyết toán trọn theo cách cũ không được chia thêm lần nữa.
        ...(filter.onlyUnsettled
          ? {
              settlementItems: {
                none: {
                  OR: [
                    { recognitionBasis: 'LEGACY_CASH' },
                    {
                      recognitionYear: new Date(
                        filter.end.getTime() + 7 * 3600000 - 1,
                      ).getUTCFullYear(),
                      recognitionMonth:
                        new Date(
                          filter.end.getTime() + 7 * 3600000 - 1,
                        ).getUTCMonth() + 1,
                    },
                  ],
                },
              },
            }
          : {}),
      },
      include: FINANCE_INVOICE_INCLUDE,
      orderBy: { id: 'asc' },
      take: 1001,
    });
    if (rows.length > 1000)
      throw new ConflictException(
        'Vui lòng chọn một cơ sở hoặc rút ngắn kỳ báo cáo; yêu cầu này vượt quá 1000 hóa đơn',
      );
    // Phụ lục chưa cấp quyền thì chưa chia doanh thu, dù tiền đã được ghi nhận.
    return rows.filter(
      (r) =>
        (!r.addendumId || r.addendum?.status === 'ACTIVE') &&
        calculateMonthlyInvoiceShares(r, filter),
    );
  }
  countUnmatchedTransactions(filter: RevenueFilter) {
    return this.tx.paymentTransaction.count({
      where: {
        createdAt: { gte: filter.start, lt: filter.end },
        environment: filter.environment,
        outcome: 'REVIEW_REQUIRED',
      },
    });
  }
  findSettlements(filter: RevenueFilter, year: number, month: number) {
    return this.tx.facilitySettlement.findMany({
      where: {
        facilityId: filter.facilityId,
        environment: filter.environment,
        year,
        month,
      },
      include: { facility: { select: { id: true, facilityName: true } } },
      orderBy: { facilityId: 'asc' },
    });
  }
  async findSettlement(id: string) {
    await this.tx
      .$queryRaw`SELECT id FROM facility_settlements WHERE id=${id}::uuid FOR UPDATE`;
    return this.tx.facilitySettlement.findUnique({ where: { id } });
  }
  findPeriodSettlement(
    facilityId: string,
    year: number,
    month: number,
    environment: string,
  ) {
    return this.tx.facilitySettlement.findUnique({
      where: {
        facilityId_month_year_environment: {
          facilityId,
          month,
          year,
          environment,
        },
      },
    });
  }
  createSettlement(data: Prisma.FacilitySettlementUncheckedCreateInput) {
    return this.tx.facilitySettlement.create({ data });
  }
  async createSettlementItems(
    data: Prisma.FacilitySettlementItemCreateManyInput[],
  ) {
    await this.tx.facilitySettlementItem.createMany({ data });
  }
  updateSettlement(
    id: string,
    data: Prisma.FacilitySettlementUncheckedUpdateInput,
  ) {
    return this.tx.facilitySettlement.update({ where: { id }, data });
  }
  async recordFinanceEvent(
    actorId: string,
    settlement: FacilitySettlement,
    action: string,
  ) {
    await writeBusinessAudit(
      this.tx,
      actorId,
      action,
      'facility_settlements',
      settlement.id,
    );
    const facility = await this.tx.healthcareFacility.findUniqueOrThrow({
      where: { id: settlement.facilityId },
      select: { userId: true, facilityName: true },
    });
    const message = buildSettlementNotification(
      action,
      settlement,
      facility.facilityName,
    );
    // CSYT thao tác thì báo Admin; Admin thao tác thì báo CSYT. Không gửi lại cho chính người thao tác.
    const recipientIds =
      message.audience === 'ADMIN'
        ? (
            await this.tx.user.findMany({
              where: { role: 'ADMIN', status: 'ACTIVE' },
              select: { id: true },
            })
          ).map((admin) => admin.id)
        : [facility.userId];
    const data = recipientIds
      .filter((userId) => userId !== actorId)
      .map((userId) => ({
        userId,
        title: message.title,
        content: message.content,
        type: 'SETTLEMENT',
        referenceId: settlement.id,
      }));
    if (data.length) await this.tx.notification.createMany({ data });
  }
}
