import { HttpStatus } from '@nestjs/common';
import {
  doctorVisitScope,
  PrescriptionsService,
} from '../services/prescriptions.service';
import { MedicalBooksService } from '../services/medical-books.service';

const doctorActor = {
  id: 'doc-user-1',
  role: 'DOCTOR',
  familyUnitId: null,
} as any;

describe('doctorVisitScope & same-day doctor recording (VĐ4)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('doctorVisitScope cho nhánh CONFIRMED dùng scheduledDate <= hôm nay (giờ VN) và KHÔNG khóa theo scheduledTime', () => {
    const vietnamNow = new Date('2026-11-29T06:00:00.000Z');
    const where = doctorVisitScope('doc-user-1', vietnamNow) as any;

    expect(where.contract).toEqual(
      expect.objectContaining({
        contractStatus: { notIn: ['EXPIRED', 'CANCELLED', 'TERMINATED'] },
        NOT: expect.objectContaining({
          AND: expect.arrayContaining([
            expect.objectContaining({
              continuityIncidents: {
                some: {
                  status: 'RESOLVED_REPLACED',
                  originalDoctor: { userId: 'doc-user-1' },
                },
              },
            }),
          ]),
        }),
      }),
    );
    expect(where.OR).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          encounterStatus: 'CONFIRMED',
          scheduledDate: { lte: new Date('2026-11-29T00:00:00.000Z') },
        }),
      ]),
    );
    const confirmedBranch = where.OR.find(
      (b: any) => b.encounterStatus === 'CONFIRMED',
    );
    expect(confirmedBranch).not.toHaveProperty('scheduledTime');
    expect(JSON.stringify(confirmedBranch)).not.toContain('scheduledTime');
  });

  it('PrescriptionsService.doctorVisits lúc 06:00 VN 29/11 truy vấn với scope ngày <= 29/11 (không lọc giờ)', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-28T23:00:00.000Z')); // 06:00 VN 29/11
    const prisma: any = {
      encounter: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const service = new PrescriptionsService(prisma, {} as any);

    await service.doctorVisits(doctorActor, 1);

    const where = prisma.encounter.findMany.mock.calls[0]?.[0]?.where;
    expect(JSON.stringify(where)).not.toContain('scheduledTime');
    expect(JSON.stringify(where)).toContain('2026-11-29T00:00:00.000Z');
  });

  it('MedicalBooksService.resolveDoctorVisit lúc 06:00 VN 29/11 cho phép ca CONFIRMED hôm nay giờ hẹn 08:00 và chặn ca ngày mai 30/11', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-28T23:00:00.000Z')); // 06:00 VN 29/11
    const prisma: any = {};
    const service = new MedicalBooksService(prisma, {} as any);

    const txToday: any = {
      encounter: {
        findFirst: jest.fn().mockResolvedValueOnce({
          id: 'enc-today',
          contractId: 'c-1',
          encounterStatus: 'CONFIRMED',
          scheduledDate: new Date('2026-11-29T00:00:00.000Z'),
          contract: { familyId: 'f-1' },
        }),
      },
    };
    const res = await (service as any).resolveDoctorVisit(
      txToday,
      doctorActor,
      'enc-today',
    );
    expect(res.id).toBe('enc-today');
    expect(
      JSON.stringify(txToday.encounter.findFirst.mock.calls[0]?.[0]?.where),
    ).not.toContain('scheduledTime');

    const txTomorrow: any = {
      encounter: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            encounterStatus: 'CONFIRMED',
            scheduledDate: new Date('2026-11-30T00:00:00.000Z'),
          }),
      },
    };
    await expect(
      (service as any).resolveDoctorVisit(
        txTomorrow,
        doctorActor,
        'enc-tomorrow',
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      errorCode: 'VISIT_NOT_STARTED',
      message:
        'Chưa đến ngày khám (30/11/2026), chưa thể ghi thông tin buổi khám.',
    });
  });

  it('PrescriptionsService.upsertVisitVitals lúc 06:00 VN 29/11 chặn ca CONFIRMED ngày mai 30/11 với VISIT_NOT_STARTED', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-28T23:00:00.000Z'));
    const tx: any = {
      encounter: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            encounterStatus: 'CONFIRMED',
            scheduledDate: new Date('2026-11-30T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
          }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((cb: (c: any) => Promise<any>) => cb(tx)),
    };
    const service = new PrescriptionsService(prisma, {} as any);

    await expect(
      service.saveVisitDraft(doctorActor, 'enc-tomorrow', {
        patientId: 'pat-1',
        exam: { chiefComplaint: 'Ho' },
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      errorCode: 'VISIT_NOT_STARTED',
      message:
        'Chưa đến ngày khám (30/11/2026), chưa thể ghi thông tin buổi khám.',
      conditions: [expect.objectContaining({ code: 'VISIT_NOT_STARTED' })],
    });
  });
});
