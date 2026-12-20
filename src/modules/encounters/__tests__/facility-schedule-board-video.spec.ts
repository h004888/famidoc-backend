import { HttpStatus } from '@nestjs/common';
import { EncounterCategory, EncounterStatus, EncounterType } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import type {
  EncountersSession,
  IEncountersRepository,
} from '../repositories/interfaces/encounters.repository.interface';
import { EncountersServiceImpl } from '../services/impl/encounters.service.impl';

describe('EncountersServiceImpl.getFacilityScheduleBoard (Video / encounterType support)', () => {
  let service: EncountersServiceImpl;
  let mockSession: Partial<jest.Mocked<EncountersSession>>;
  let mockRepository: jest.Mocked<IEncountersRepository>;

  const facilityActor: AuthenticatedUser = {
    id: 'user-facility-1',
    role: 'HEALTHCARE_FACILITY',
    familyUnitId: null,
  };

  const sampleHomeEncounter = {
    id: 'enc-home-1',
    contractId: 'contract-1',
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    encounterType: EncounterType.HOME_VISIT,
    category: EncounterCategory.PERIODIC_ROUTINE,
    scheduledDate: new Date('2026-12-21T00:00:00.000Z'),
    scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
    encounterStatus: EncounterStatus.CONFIRMED,
    rescheduleCount: 0,
    contract: {
      id: 'contract-1',
      familyId: 'fam-1',
      facilityId: 'facility-1',
      familyUnit: {
        representativeUserId: 'user-family-1',
        representativeUser: { fullName: 'Phạm Xuân Hùng' },
      },
    },
    participants: [{ patient: { id: 'patient-1', fullName: 'Phạm Xuân Hùng' } }],
    doctor: { id: 'doctor-1', doctorName: 'Trần Hoàng Thành' },
  };

  const sampleVideoEncounter = {
    ...sampleHomeEncounter,
    id: 'enc-video-1',
    encounterType: EncounterType.TELEHEALTH,
    category: EncounterCategory.AD_HOC_ON_DEMAND,
    scheduledTime: new Date('1970-01-01T14:00:00.000Z'),
  };

  beforeEach(() => {
    mockSession = {
      findFacilityByUserId: jest.fn().mockResolvedValue({ id: 'facility-1' } as any),
      hasOperationalStaffingContract: jest.fn().mockResolvedValue(true),
      findEncounters: jest
        .fn()
        .mockResolvedValue([[sampleHomeEncounter as any, sampleVideoEncounter as any], 2]),
      findPendingRescheduleRequests: jest.fn().mockResolvedValue([]),
    };

    mockRepository = {
      transaction: jest.fn().mockImplementation((work) => work(mockSession as any)),
    };

    service = new EncountersServiceImpl(mockRepository);
  });

  it('returns both HOME_VISIT and TELEHEALTH without encounterType filter and uses take=200', async () => {
    const result = await service.getFacilityScheduleBoard(facilityActor);

    expect(mockSession.findEncounters).toHaveBeenCalledWith(
      expect.objectContaining({
        doctor: { facilityId: 'facility-1' },
      }),
      0,
      200,
    );
    const whereArg = (mockSession.findEncounters as jest.Mock).mock.calls[0][0];
    expect(whereArg.encounterType).toBeUndefined();
    expect(result.encounters).toHaveLength(2);
    expect(result.encounters.map((e: any) => e.encounterType)).toEqual([
      EncounterType.HOME_VISIT,
      EncounterType.TELEHEALTH,
    ]);
  });

  it('filters by encounterType=TELEHEALTH when provided', async () => {
    (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([[sampleVideoEncounter], 1]);

    const result = await (service.getFacilityScheduleBoard as any)(
      facilityActor,
      undefined,
      undefined,
      undefined,
      'TELEHEALTH',
    );

    expect(mockSession.findEncounters).toHaveBeenCalledWith(
      expect.objectContaining({
        doctor: { facilityId: 'facility-1' },
        encounterType: EncounterType.TELEHEALTH,
      }),
      0,
      200,
    );
    expect(result.encounters).toHaveLength(1);
    expect(result.encounters[0].id).toBe('enc-video-1');
  });

  it('throws 422 UNPROCESSABLE_ENTITY when encounterType is invalid', async () => {
    await expect(
      (service.getFacilityScheduleBoard as any)(
        facilityActor,
        undefined,
        undefined,
        undefined,
        'INVALID_TYPE',
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.UNPROCESSABLE_ENTITY,
    });
    await expect(
      (service.getFacilityScheduleBoard as any)(
        facilityActor,
        undefined,
        undefined,
        undefined,
        'INVALID_TYPE',
      ),
    ).rejects.toBeInstanceOf(BaseApiException);
  });
});
