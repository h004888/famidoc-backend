import { NotFoundException } from '@nestjs/common';
import { MedicalBooksService } from '../services/medical-books.service';

describe('MedicalBooksService.patientVisits (characterization)', () => {
  const familyActor = { id: 'rep-1', role: 'FAMILY_REP' } as any;

  function makeService() {
    const prisma = {
      patient: { findFirst: jest.fn() },
      encounter: { findMany: jest.fn() },
    };
    const service = new MedicalBooksService(prisma as any, {} as any);
    return { service, prisma };
  }

  it('queries patient encounters with pagination, orderBy, and patient filter', async () => {
    const { service, prisma } = makeService();
    prisma.patient.findFirst.mockResolvedValue({ id: 'pat-1' });
    prisma.encounter.findMany.mockResolvedValue([]);

    await service.patientVisits(familyActor, 'fam-1', 'pat-1', 2);

    const call = prisma.encounter.findMany.mock.calls[0][0];
    expect(call.where.AND[1]).toEqual({
      contract: { familyId: 'fam-1' },
      OR: [
        { participants: { some: { patientId: 'pat-1' } } },
        { clinicalEmrs: { some: { patientId: 'pat-1' } } },
      ],
    });
    expect(call.skip).toBe(12);
    expect(call.take).toBe(13);
    expect(call.orderBy).toEqual([
      { scheduledDate: 'desc' },
      { scheduledTime: 'desc' },
      { id: 'desc' },
    ]);
  });

  it('slices to 12 items and sets hasNextPage when 13 rows returned', async () => {
    const { service, prisma } = makeService();
    prisma.patient.findFirst.mockResolvedValue({ id: 'pat-1' });
    prisma.encounter.findMany.mockResolvedValue(
      Array.from({ length: 13 }, (_, idx) => ({
        id: `enc-${idx}`,
        encounterType: 'HOME_VISIT',
        scheduledDate: new Date('2026-11-20T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
        doctor: { doctorName: 'BS. An' },
        clinicalEmrs: [{ isFinalized: true, icd10Diagnosis: 'Sốt' }],
      })),
    );

    const result = await service.patientVisits(
      familyActor,
      'fam-1',
      'pat-1',
      1,
    );

    expect(result.hasNextPage).toBe(true);
    expect(result.items).toHaveLength(12);
  });

  it('throws NotFoundException when patient is not found and skips encounter query', async () => {
    const { service, prisma } = makeService();
    prisma.patient.findFirst.mockResolvedValue(null);

    await expect(
      service.patientVisits(familyActor, 'fam-1', 'pat-1', 1),
    ).rejects.toThrow(NotFoundException);
    expect(prisma.encounter.findMany).not.toHaveBeenCalled();
  });

  it('allows replacement doctor on ACTIVE contract to list and open finalized past visits of prior doctor while preserving doctorName', async () => {
    const replacementDoctor = { id: 'doc-new-user', role: 'DOCTOR' } as any;
    const prisma = {
      patient: { findFirst: jest.fn().mockResolvedValue({ id: 'pat-1' }) },
      encounter: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'enc-old-1',
            encounterType: 'HOME_VISIT',
            scheduledDate: new Date('2026-11-10T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
            doctor: { doctorName: 'BS. Cũ' },
            clinicalEmrs: [
              { isFinalized: true, icd10Diagnosis: 'Tăng huyết áp' },
            ],
          },
        ]),
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-old-1',
          encounterType: 'HOME_VISIT',
          scheduledDate: new Date('2026-11-10T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
          visitScope: 'INDIVIDUAL',
          homeEnvironment: null,
          participants: [],
          doctor: {
            userId: 'doc-old-user',
            doctorName: 'BS. Cũ',
            facility: { facilityName: 'PK A', address: 'HN' },
            user: { phone: '0900' },
          },
          contract: {
            familyId: 'fam-1',
            familyUnit: {
              representativeUser: {
                id: 'rep-1',
                fullName: 'Gia đình A',
                role: 'FAMILY_REP',
                status: 'ACTIVE',
              },
            },
          },
          clinicalEmrs: [
            {
              id: 'emr-1',
              patientId: 'pat-1',
              patient: {
                id: 'pat-1',
                fullName: 'Ông A',
                dateOfBirth: null,
                relationshipToHead: 'HEAD',
                familyId: 'fam-1',
              },
              chiefComplaint: 'Đau đầu',
              clinicalFindings: 'HA 140/90',
              icd10Code: 'I10',
              icd10Diagnosis: 'Tăng huyết áp',
              treatmentPlan: 'Theo dõi HA',
              isFinalized: true,
              finalizedAt: new Date('2026-11-10T10:00:00.000Z'),
              diagnoses: [],
              homeMedications: [],
              vitalSigns: [],
              prescriptions: [],
            },
          ],
        }),
      },
      vitalSign: { findFirst: jest.fn().mockResolvedValue(null) },
      prescription: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const service = new MedicalBooksService(prisma as any, {} as any);

    const listRes = await service.patientVisits(
      replacementDoctor,
      'fam-1',
      'pat-1',
      1,
    );
    expect(listRes.items[0]).toMatchObject({
      id: 'enc-old-1',
      doctorName: 'BS. Cũ',
      isFinalized: true,
    });
    const listWhere = prisma.encounter.findMany.mock.calls[0][0].where.AND[0];
    expect(listWhere.OR).toHaveLength(2);
    expect(listWhere.OR[1]).toMatchObject({
      contract: { contractStatus: 'ACTIVE' },
      clinicalEmrs: { some: { isFinalized: true } },
    });

    const detail = await service.visitDetail(
      replacementDoctor,
      'enc-old-1',
      'pat-1',
    );
    expect(detail.doctorName).toBe('BS. Cũ');
    expect(detail.isFinalized).toBe(true);
    expect(detail.exam?.icd10Diagnosis).toBe('Tăng huyết áp');
  });

  it('rejects replacement doctor trying to open unfinalized draft of another doctor with 404', async () => {
    const replacementDoctor = { id: 'doc-new-user', role: 'DOCTOR' } as any;
    const prisma = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-draft-1',
          encounterType: 'HOME_VISIT',
          scheduledDate: new Date('2026-11-10T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
          visitScope: 'INDIVIDUAL',
          homeEnvironment: null,
          participants: [],
          doctor: {
            userId: 'doc-old-user',
            doctorName: 'BS. Cũ',
            facility: { facilityName: 'PK A', address: 'HN' },
            user: { phone: '0900' },
          },
          contract: {
            familyId: 'fam-1',
            familyUnit: {
              representativeUser: {
                id: 'rep-1',
                fullName: 'Gia đình A',
                role: 'FAMILY_REP',
                status: 'ACTIVE',
              },
            },
          },
          clinicalEmrs: [
            {
              id: 'emr-draft',
              patientId: 'pat-1',
              patient: {
                id: 'pat-1',
                fullName: 'Ông A',
                dateOfBirth: null,
                relationshipToHead: 'HEAD',
                familyId: 'fam-1',
              },
              isFinalized: false,
              prescriptions: [],
            },
          ],
        }),
      },
    };
    const service = new MedicalBooksService(prisma as any, {} as any);

    await expect(
      service.visitDetail(replacementDoctor, 'enc-draft-1', 'pat-1'),
    ).rejects.toThrow(NotFoundException);
  });
});
