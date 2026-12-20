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
      contract: {
        familyUnit: {
          medicalContracts: {
            some: expect.objectContaining({ contractStatus: 'ACTIVE' }),
          },
        },
      },
      OR: expect.arrayContaining([
        expect.objectContaining({
          clinicalEmrs: {
            some: expect.objectContaining({ isFinalized: true }),
          },
        }),
      ]),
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

  it('includes completed TELEHEALTH encounters with consultNote in family patientVisits and visitDetail', async () => {
    const completedAt = new Date('2026-12-09T06:13:07.997Z');
    const sharedAt = new Date('2026-12-09T06:12:00.362Z');
    const prisma = {
      patient: { findFirst: jest.fn().mockResolvedValue({ id: 'pat-1' }) },
      encounter: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'enc-tele-1',
            encounterType: 'TELEHEALTH',
            encounterStatus: 'COMPLETED',
            doctorCompletedAt: completedAt,
            scheduledDate: new Date('2026-12-09T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T13:05:00.000Z'),
            doctor: { doctorName: 'BS. Minh' },
            clinicalEmrs: [],
            consultNotes: [
              {
                conditionSummary: 'Ho khan nhẹ, không sốt',
                sharedAt,
              },
            ],
          },
        ]),
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-tele-1',
          encounterType: 'TELEHEALTH',
          encounterStatus: 'COMPLETED',
          doctorCompletedAt: completedAt,
          scheduledDate: new Date('2026-12-09T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T13:05:00.000Z'),
          visitScope: 'FAMILY',
          homeEnvironment: null,
          participants: [
            {
              patient: {
                id: 'pat-1',
                fullName: 'Trần Minh Tuấn',
                dateOfBirth: new Date('1985-01-01'),
                relationshipToHead: 'SELF',
                familyId: 'fam-1',
                gender: 'MALE',
              },
            },
          ],
          doctor: {
            userId: 'doc-user-1',
            doctorName: 'BS. Minh',
            facility: { facilityName: 'PK FamiDoc', address: 'HN' },
            user: { phone: '0900' },
          },
          contract: {
            familyId: 'fam-1',
            familyUnit: {
              representativeUser: {
                id: 'rep-1',
                fullName: 'Trần Minh Tuấn',
                role: 'FAMILY_REP',
                status: 'ACTIVE',
              },
            },
          },
          clinicalEmrs: [],
          consultNotes: [
            {
              id: 'note-1',
              patientId: 'pat-1',
              conditionSummary: 'Ho khan nhẹ, không sốt',
              medicationAdvice: 'Uống nhiều nước ấm',
              dietAdvice: 'Ăn thức ăn mềm',
              exerciseAdvice: null,
              warningSigns: 'Sốt cao > 38.5°C',
              followUpAdvice: 'Theo dõi 3 ngày',
              sharedAt,
              updatedAt: sharedAt,
            },
          ],
        }),
      },
      vitalSign: { findFirst: jest.fn().mockResolvedValue(null) },
      prescription: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new MedicalBooksService(prisma as any, {} as any);

    const listRes = await service.patientVisits(familyActor, 'fam-1', 'pat-1', 1);
    expect(listRes.items[0]).toMatchObject({
      id: 'enc-tele-1',
      encounterType: 'TELEHEALTH',
      isFinalized: true,
      diagnosis: 'Ho khan nhẹ, không sốt',
    });

    const detail = await service.visitDetail(familyActor, 'enc-tele-1', 'pat-1');
    expect(detail.isFinalized).toBe(true);
    expect(detail.finalizedAt).toEqual(completedAt);
    expect(detail.consultNote).toMatchObject({
      conditionSummary: 'Ho khan nhẹ, không sốt',
      medicationAdvice: 'Uống nhiều nước ấm',
    });
  });
});
