import { Injectable } from '@nestjs/common';
import { ComplaintStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../core/database/prisma.service';
import {
  CLINICAL_ENCOUNTER_SELECT,
  ClinicalAuditEntry,
  ClinicalEncounterRecord,
  DoctorActivityCounts,
  ENCOUNTER_DETAIL_SELECT,
  EncounterDetailRecord,
  EncounterFilter,
  IFacilityOversightRepository,
  OPERATIONAL_ENCOUNTER_SELECT,
  OperationalEncounterRecord,
} from './facility-oversight.repository.interface';

export const CLINICAL_ACCESS_AUDIT_ACTION = 'FACILITY_VIEW_CLINICAL_RECORD';
export const OPEN_COMPLAINT_STATUSES: ComplaintStatus[] = [
  ComplaintStatus.SUBMITTED,
  ComplaintStatus.INVESTIGATING,
];

const DOCTOR_SUMMARY_SELECT = { id: true, doctorName: true, academicTitle: true } as const;

function toWhere(filter: EncounterFilter): Prisma.EncounterWhereInput {
  return {
    // Chỉ bác sĩ thuộc CSYT đang đăng nhập và hợp đồng chưa kết thúc.
    doctor: { facilityId: filter.facilityId },
    contract: {
      contractStatus: { notIn: ['EXPIRED', 'CANCELLED', 'TERMINATED'] },
    },
    ...(filter.doctorId ? { doctorId: filter.doctorId } : {}),
    ...(filter.type ? { encounterType: filter.type } : {}),
    ...(filter.status ? { encounterStatus: filter.status } : {}),
    ...(filter.from || filter.to
      ? {
          scheduledDate: {
            ...(filter.from ? { gte: filter.from } : {}),
            ...(filter.to ? { lte: filter.to } : {}),
          },
        }
      : {}),
  };
}

@Injectable()
export class PrismaFacilityOversightRepository implements IFacilityOversightRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findFacilityIdByUserId(userId: string) {
    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { userId },
      select: { id: true },
    });
    return facility?.id ?? null;
  }

  async hasOperationalStaffingContract(facilityId: string): Promise<boolean> {
    const contract = await this.prisma.b2bStaffingContract.findFirst({
      where: {
        facilityId,
        status: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] },
      },
      select: { id: true },
    });
    return Boolean(contract);
  }

  listDoctors(facilityId: string) {
    return this.prisma.doctor.findMany({
      where: { facilityId },
      select: DOCTOR_SUMMARY_SELECT,
      orderBy: { doctorName: 'asc' },
    });
  }

  findDoctorInFacility(doctorId: string, facilityId: string) {
    return this.prisma.doctor.findFirst({
      where: { id: doctorId, facilityId },
      select: DOCTOR_SUMMARY_SELECT,
    });
  }

  listEncounters(
    filter: EncounterFilter,
    skip: number,
    take: number,
  ): Promise<[OperationalEncounterRecord[], number]> {
    const where = toWhere(filter);
    return this.prisma.$transaction([
      this.prisma.encounter.findMany({
        where,
        select: OPERATIONAL_ENCOUNTER_SELECT,
        orderBy: [{ scheduledDate: 'desc' }, { scheduledTime: 'desc' }],
        skip,
        take,
      }),
      this.prisma.encounter.count({ where }),
    ]);
  }

  async doctorActivityCounts(
    filter: EncounterFilter & { doctorId: string },
  ): Promise<DoctorActivityCounts> {
    const where = toWhere(filter);
    const [grouped, lateRecords, overdueRecords, rating, complaintsTotal, complaintsOpen, prescriptions] =
      await this.prisma.$transaction([
        this.prisma.encounter.groupBy({
          by: ['encounterType', 'encounterStatus'],
          where,
          orderBy: [{ encounterType: 'asc' }, { encounterStatus: 'asc' }],
          _count: { _all: true },
        }),
        this.prisma.encounter.count({
          where: { ...where, recordOverdueAt: { not: null }, doctorCompletedAt: { not: null } },
        }),
        this.prisma.encounter.count({
          where: { ...where, recordOverdueAt: { not: null }, doctorCompletedAt: null },
        }),
        this.prisma.doctorReview.aggregate({
          where: { doctorId: filter.doctorId, encounter: where },
          _avg: { ratingStars: true },
          _count: { _all: true },
        }),
        this.prisma.complaint.count({ where: { encounter: where } }),
        this.prisma.complaint.count({
          where: { encounter: where, status: { in: OPEN_COMPLAINT_STATUSES } },
        }),
        this.prisma.prescription.count({ where: { clinicalEmr: { encounter: where } } }),
      ]);

    return {
      byStatus: grouped.map((row) => ({
        encounterType: row.encounterType,
        encounterStatus: row.encounterStatus,
        count: typeof row._count === 'object' && row._count ? (row._count._all ?? 0) : 0,
      })),
      lateRecords,
      overdueRecords,
      ratingAverage: rating._avg.ratingStars ?? null,
      ratingCount: rating._count._all,
      complaintsTotal,
      complaintsOpen,
      prescriptions,
    };
  }

  findOperationalEncounter(encounterId: string) {
    return this.prisma.encounter.findUnique({
      where: { id: encounterId },
      select: OPERATIONAL_ENCOUNTER_SELECT,
    });
  }

  findEncounterDetail(encounterId: string): Promise<EncounterDetailRecord | null> {
    return this.prisma.encounter.findUnique({
      where: { id: encounterId },
      select: ENCOUNTER_DETAIL_SELECT,
    });
  }

  findClinicalRecord(encounterId: string): Promise<ClinicalEncounterRecord | null> {
    return this.prisma.encounter.findUnique({
      where: { id: encounterId },
      select: CLINICAL_ENCOUNTER_SELECT,
    });
  }

  async writeClinicalAudit(entry: ClinicalAuditEntry) {
    await this.prisma.auditLog.create({
      data: {
        actorUserId: entry.actorUserId,
        action: CLINICAL_ACCESS_AUDIT_ACTION,
        resourceName: 'encounters',
        resourceId: entry.encounterId,
        clientIp: entry.clientIp.slice(0, 45),
        userAgent: entry.userAgent?.slice(0, 255),
        details: entry.details,
      },
    });
  }

  listClinicalAccessLog(encounterId: string, facilityUserId: string) {
    return this.prisma.auditLog.findMany({
      where: {
        action: CLINICAL_ACCESS_AUDIT_ACTION,
        resourceName: 'encounters',
        resourceId: encounterId,
        actorUserId: facilityUserId,
      },
      orderBy: { timestamp: 'desc' },
      take: 10,
      select: { timestamp: true, details: true },
    });
  }
}
