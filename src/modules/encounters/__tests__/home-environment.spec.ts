import { HttpStatus, NotFoundException, ValidationPipe } from '@nestjs/common';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { SaveHomeEnvironmentDto } from '../dtos/home-environment.dto';
import { MedicalBooksService } from '../services/medical-books.service';

const doctorActor = {
  id: 'doc-user-1',
  role: 'DOCTOR',
  familyUnitId: null,
} as any;

const patientId1 = '10000000-0000-4000-8000-000000000001';
const patientId2 = '10000000-0000-4000-8000-000000000002';

function makeHarness(overrides?: {
  visit?: any;
  previousEnv?: any;
  patients?: Array<{ id: string }>;
  existingParticipants?: Array<{ patientId: string; attendanceStatus: string }>;
}) {
  const defaultVisit = {
    id: 'enc-1',
    contractId: 'contract-1',
    encounterStatus: 'IN_PROGRESS',
    scheduledDate: new Date('2026-11-27T00:00:00.000Z'),
    scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
    contract: { familyId: 'fam-1' },
  };

  const tx: any = {
    encounter: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          overrides && 'visit' in overrides ? overrides.visit : defaultVisit,
        ),
    },
    encounterHomeEnvironment: {
      findFirst: jest.fn().mockResolvedValue(overrides?.previousEnv ?? null),
      upsert: jest.fn().mockImplementation(async ({ create, update }) => ({
        id: 'env-1',
        ...create,
        ...update,
      })),
    },
    patient: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          overrides?.patients ?? [{ id: patientId1 }, { id: patientId2 }],
        ),
    },
    encounterParticipant: {
      findMany: jest
        .fn()
        .mockResolvedValue(overrides?.existingParticipants ?? []),
      upsert: jest.fn().mockImplementation(async ({ create }) => ({
        id: 'part-1',
        ...create,
      })),
    },
  };

  const prisma: any = {
    $transaction: jest.fn((cb: (client: any) => Promise<any>) => cb(tx)),
    encounter: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'enc-1',
        homeEnvironment: {
          id: 'env-1',
          encounterId: 'enc-1',
          fallRisk: true,
          waterSource: 'Nước máy',
          pets: 'Mèo',
        },
        participants: [
          {
            patientId: patientId2,
            attendanceStatus: 'ABSENT',
            absenceReason: 'Đi học',
            patient: { id: patientId2, fullName: 'Bé An' },
          },
        ],
      }),
    },
  };

  const service = new MedicalBooksService(prisma, {} as any);
  return { service, prisma, tx };
}

describe('Task 7: MedicalBooksService homeEnvironment & saveHomeEnvironment', () => {
  it('(a) lưu fallRisk và participant ABSENT hợp lệ -> upsert môi trường và thành viên', async () => {
    const { service, tx } = makeHarness();

    const result = await (service as any).saveHomeEnvironment(
      doctorActor,
      'enc-1',
      {
        fallRisk: true,
        participants: [
          {
            patientId: patientId2,
            attendanceStatus: 'ABSENT',
            absenceReason: 'Đi học',
          },
        ],
      },
    );

    expect(tx.encounterHomeEnvironment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { encounterId: 'enc-1' },
        create: expect.objectContaining({
          encounterId: 'enc-1',
          fallRisk: true,
        }),
        update: expect.objectContaining({
          fallRisk: true,
        }),
      }),
    );
    expect(tx.encounterParticipant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          encounterId_patientId: {
            encounterId: 'enc-1',
            patientId: patientId2,
          },
        },
        create: expect.objectContaining({
          encounterId: 'enc-1',
          patientId: patientId2,
          attendanceStatus: 'ABSENT',
          absenceReason: 'Đi học',
        }),
        update: expect.objectContaining({
          attendanceStatus: 'ABSENT',
          absenceReason: 'Đi học',
        }),
      }),
    );
    expect(result.homeEnvironment.fallRisk).toBe(true);
  });

  it('(b) ABSENT thiếu absenceReason -> 422 field participants[0].absenceReason', async () => {
    const { service } = makeHarness();

    await expect(
      (service as any).saveHomeEnvironment(doctorActor, 'enc-1', {
        participants: [
          {
            patientId: patientId2,
            attendanceStatus: 'ABSENT',
          },
        ],
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      invalidParams: [
        expect.objectContaining({
          field: 'participants[0].absenceReason',
          message: 'Vui lòng ghi lý do vắng mặt.',
        }),
      ],
    });
  });

  it('(c) copyFromPreviousVisit = true bị bỏ qua ở luồng ghi — không đọc ca trước và không tự điền', async () => {
    const { service, tx } = makeHarness({
      previousEnv: {
        visitAddress: '12 Lê Lợi',
        primaryInformantName: 'Bà Lan',
        housingNotes: 'Nhà 2 tầng',
        fallRisk: false,
        waterSource: 'Nước máy',
        smokingInHouse: false,
        pets: 'Chó',
        notes: 'Ghi chú cũ',
      },
    });

    await (service as any).saveHomeEnvironment(doctorActor, 'enc-1', {
      copyFromPreviousVisit: true,
      pets: 'Mèo',
      participants: [],
    });

    expect(tx.encounterHomeEnvironment.findFirst).not.toHaveBeenCalled();
    expect(tx.encounterHomeEnvironment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          encounterId: 'enc-1',
          pets: 'Mèo',
        }),
        update: expect.objectContaining({
          pets: 'Mèo',
        }),
      }),
    );
    const upsertCall = tx.encounterHomeEnvironment.upsert.mock.calls[0]?.[0];
    expect(upsertCall?.create?.waterSource).toBeUndefined();
  });

  it('(d) người đã EXAMINED chuyển về ABSENT -> 409 VISIT_RECORD_LOCKED', async () => {
    const { service } = makeHarness({
      existingParticipants: [
        { patientId: patientId2, attendanceStatus: 'EXAMINED' },
      ],
    });

    let caught: unknown;
    try {
      await (service as any).saveHomeEnvironment(doctorActor, 'enc-1', {
        participants: [
          {
            patientId: patientId2,
            attendanceStatus: 'ABSENT',
            absenceReason: 'Về quê đột xuất',
          },
        ],
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BaseApiException);
    expect(caught).toMatchObject({
      status: HttpStatus.CONFLICT,
      errorCode: 'VISIT_RECORD_LOCKED',
    });
  });

  it('(e) homeEnvironment trả về dữ liệu môi trường + thành viên và ném NotFoundException nếu ngoài phạm vi', async () => {
    const { service, prisma } = makeHarness();

    const ok = await (service as any).homeEnvironment(doctorActor, 'enc-1');
    expect(ok.homeEnvironment).toMatchObject({
      waterSource: 'Nước máy',
      pets: 'Mèo',
    });
    expect(ok.participants).toHaveLength(1);

    prisma.encounter.findFirst.mockResolvedValueOnce(null);
    await expect(
      (service as any).homeEnvironment(doctorActor, 'enc-other'),
    ).rejects.toThrow(NotFoundException);
  });

  it('(f) SaveHomeEnvironmentDto validate tiếng Việt với ValidationPipe', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    const valid = await pipe.transform(
      {
        fallRisk: true,
        participants: [
          {
            patientId: patientId1,
            attendanceStatus: 'PRESENT',
          },
          {
            patientId: patientId2,
            attendanceStatus: 'PLANNED',
          },
        ],
      },
      { type: 'body', metatype: SaveHomeEnvironmentDto },
    );
    expect(valid.fallRisk).toBe(true);
    expect(valid.participants?.[0]?.attendanceStatus).toBe('PRESENT');

    await expect(
      pipe.transform(
        {
          participants: [
            {
              patientId: patientId1,
              attendanceStatus: 'EXAMINED',
            },
          ],
        },
        { type: 'body', metatype: SaveHomeEnvironmentDto },
      ),
    ).rejects.toBeDefined();

    await expect(
      pipe.transform(
        {
          participants: [
            {
              patientId: 'not-a-uuid',
              attendanceStatus: 'INVALID',
            },
          ],
        },
        { type: 'body', metatype: SaveHomeEnvironmentDto },
      ),
    ).rejects.toBeDefined();
  });

  it('(h) saveHomeEnvironment chặn đổi thành viên đã EXAMINED sang PRESENT hoặc PLANNED với 409 VISIT_RECORD_LOCKED (R10)', async () => {
    for (const nextStatus of ['PRESENT', 'PLANNED'] as const) {
      const { service, tx } = makeHarness({
        existingParticipants: [
          { patientId: patientId2, attendanceStatus: 'EXAMINED' },
        ],
      });

      let caught: unknown;
      try {
        await (service as any).saveHomeEnvironment(doctorActor, 'enc-1', {
          participants: [
            { patientId: patientId1, attendanceStatus: 'PRESENT' },
            { patientId: patientId2, attendanceStatus: nextStatus },
          ],
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(BaseApiException);
      expect(caught).toMatchObject({
        status: HttpStatus.CONFLICT,
        errorCode: 'VISIT_RECORD_LOCKED',
      });
      const p2UpsertCalls = tx.encounterParticipant.upsert.mock.calls.filter(
        (c: any[]) =>
          c[0]?.where?.encounterId_patientId?.patientId === patientId2,
      );
      expect(p2UpsertCalls).toHaveLength(0);
    }
  });

  it('(h2) R7: homeEnvironment GET chặn HOME_VISIT chưa có familyConfirmedArrivalAt với 409 ARRIVAL_CONFIRMATION_REQUIRED', async () => {
    const { service, prisma } = makeHarness();
    prisma.encounter.findFirst.mockResolvedValueOnce({
      id: 'enc-locked',
      encounterType: 'HOME_VISIT',
      familyConfirmedArrivalAt: null,
      homeEnvironment: null,
      participants: [],
    });

    await expect(
      (service as any).homeEnvironment(doctorActor, 'enc-locked'),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      errorCode: 'ARRIVAL_CONFIRMATION_REQUIRED',
    });
  });

  it('(h3) R9: saveHomeEnvironment chặn ca đã COMPLETED hoặc DISPUTED/NO_SHOW/CANCELLED với BaseApiException VISIT_RECORD_LOCKED', async () => {
    for (const status of ['COMPLETED', 'DISPUTED', 'NO_SHOW', 'CANCELLED']) {
      const { service } = makeHarness({
        visit: {
          id: 'enc-1',
          contractId: 'contract-1',
          encounterType: 'HOME_VISIT',
          encounterStatus: status,
          familyConfirmedArrivalAt: new Date('2026-11-27T01:30:00.000Z'),
          scheduledDate: new Date('2026-11-27T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
          contract: { familyId: 'fam-1' },
        },
      });

      let caught: unknown;
      try {
        await (service as any).saveHomeEnvironment(doctorActor, 'enc-1', {
          fallRisk: true,
          participants: [],
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(BaseApiException);
      expect(caught).toMatchObject({
        status: HttpStatus.CONFLICT,
        errorCode: 'VISIT_RECORD_LOCKED',
      });
    }
  });

  it('(g1) CONFIRMED ngày khám = hôm nay (06:00 VN trước giờ hẹn 08:00) -> lưu thành công', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-28T23:00:00.000Z')); // 06:00 VN 29/11
    try {
      const { service, tx } = makeHarness({
        visit: {
          id: 'enc-today',
          contractId: 'contract-1',
          encounterStatus: 'CONFIRMED',
          scheduledDate: new Date('2026-11-29T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
          contract: { familyId: 'fam-1' },
        },
      });

      const res = await (service as any).saveHomeEnvironment(
        doctorActor,
        'enc-today',
        {
          fallRisk: true,
          participants: [],
        },
      );

      expect(tx.encounterHomeEnvironment.upsert).toHaveBeenCalled();
      expect(res.homeEnvironment.fallRisk).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('(g2) saveHomeEnvironment ngày khám ở tương lai (CONFIRMED) ném BaseApiException VISIT_NOT_STARTED kèm conditions; homeEnvironment vẫn đọc được theo doctor scope', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-28T23:00:00.000Z')); // 06:00 VN 29/11
    try {
      const { service, tx, prisma } = makeHarness({ visit: null });
      tx.encounter.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
        encounterStatus: 'CONFIRMED',
        scheduledDate: new Date('2026-11-30T00:00:00.000Z'),
      });

      await expect(
        (service as any).saveHomeEnvironment(doctorActor, 'enc-future', {
          participants: [],
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        errorCode: 'VISIT_NOT_STARTED',
        message:
          'Chưa đến ngày khám (30/11/2026), chưa thể ghi thông tin buổi khám.',
        conditions: [expect.objectContaining({ code: 'VISIT_NOT_STARTED' })],
      });

      prisma.encounter.findFirst.mockResolvedValueOnce({
        id: 'enc-future',
        homeEnvironment: null,
        participants: [],
      });
      const readRes = await (service as any).homeEnvironment(
        doctorActor,
        'enc-future',
      );
      expect(readRes).toEqual({
        encounterId: 'enc-future',
        homeEnvironment: null,
        participants: [],
      });
      const readWhere =
        prisma.encounter.findFirst.mock.calls.at(-1)?.[0]?.where;
      expect(readWhere).toHaveProperty('id', 'enc-future');
      expect(readWhere).toHaveProperty('doctor');
      expect(readWhere).not.toHaveProperty('AND');
    } finally {
      jest.useRealTimers();
    }
  });

  it('(i) previousHomeEnvironment trả 6 trường môi trường sống từ ca trước của cùng hợp đồng, trả null nếu chưa có, và ném NotFoundException nếu ngoài phạm vi', async () => {
    const { service, prisma, tx } = makeHarness();
    prisma.encounter.findFirst.mockResolvedValueOnce({
      id: 'E2',
      contractId: 'C',
      scheduledDate: new Date('2026-11-30T00:00:00.000Z'),
    });
    prisma.encounterHomeEnvironment = {
      findFirst: jest.fn().mockResolvedValueOnce({
        encounterId: 'E1',
        housingNotes: 'Nhà 3 tầng',
        waterSource: 'Nước máy',
        pets: 'Mèo',
        fallRisk: true,
        smokingInHouse: false,
        notes: 'x',
        encounter: {
          scheduledDate: new Date('2026-11-15T00:00:00.000Z'),
        },
      }),
    };

    const res = await (service as any).previousHomeEnvironment(
      doctorActor,
      'E2',
    );
    expect(res).toEqual({
      sourceEncounterId: 'E1',
      sourceDate: '2026-11-15',
      housingNotes: 'Nhà 3 tầng',
      waterSource: 'Nước máy',
      pets: 'Mèo',
      fallRisk: true,
      smokingInHouse: false,
      notes: 'x',
    });
    expect(prisma.encounterHomeEnvironment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          encounter: expect.objectContaining({
            contractId: 'C',
            id: { not: 'E2' },
            scheduledDate: { lt: new Date('2026-11-30T00:00:00.000Z') },
          }),
        }),
        orderBy: [
          { encounter: { scheduledDate: 'desc' } },
          { encounter: { scheduledTime: 'desc' } },
          { updatedAt: 'desc' },
        ],
      }),
    );
    expect(tx.encounterHomeEnvironment.upsert).not.toHaveBeenCalled();

    prisma.encounter.findFirst.mockResolvedValueOnce({
      id: 'E2',
      contractId: 'C',
      scheduledDate: new Date('2026-11-30T00:00:00.000Z'),
    });
    prisma.encounterHomeEnvironment.findFirst.mockResolvedValueOnce(null);
    await expect(
      (service as any).previousHomeEnvironment(doctorActor, 'E2'),
    ).resolves.toBeNull();

    prisma.encounter.findFirst.mockResolvedValueOnce(null);
    await expect(
      (service as any).previousHomeEnvironment(doctorActor, 'E-other'),
    ).rejects.toThrow(NotFoundException);
  });
});
