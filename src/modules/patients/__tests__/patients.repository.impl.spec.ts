import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { Gender } from '@prisma/client';
import { PatientsRepositoryImpl } from '../repositories/impl/patients.repository.impl';
import type { CreatePatientDto } from '../dtos/create-patient.dto';

describe('PatientsRepositoryImpl - atomic memberCount lock & metadata', () => {
  const familyId = '11111111-1111-4111-8111-111111111111';
  const dto: CreatePatientDto = {
    fullName: 'Nguyễn Kiểm Thử Con',
    dateOfBirth: '2015-05-20',
    gender: Gender.FEMALE,
    relationshipToHead: 'CHILD',
    bloodType: 'A+',
    chronicDiseases: 'Không',
  };

  it('khóa dòng family_units, kiểm tra trần hồ sơ khả dụng chưa gắn gói và tạo Patient ở trạng thái AVAILABLE (không tự gắn vào hợp đồng)', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: familyId }]),
      patient: {
        count: jest.fn().mockResolvedValue(1),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'pt-new', fullName: dto.fullName }),
      },
      contractMember: {
        create: jest.fn(),
        createMany: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as any;

    const repo = new PatientsRepositoryImpl(prisma);
    const created = await repo.createWithActiveContractLock(familyId, dto);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.patient.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          familyId,
          status: 'ACTIVE',
          contractMembers: expect.any(Object),
        }),
      }),
    );
    expect(tx.patient.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          familyId,
          relationshipToHead: 'CHILD',
          bloodType: 'A+',
          chronicDiseases: 'Không',
          status: 'ACTIVE',
        }),
      }),
    );
    expect(tx.contractMember.create).not.toHaveBeenCalled();
    expect(tx.contractMember.createMany).not.toHaveBeenCalled();
    expect(created.id).toBe('pt-new');
  });

  it('cho phép tạo bệnh nhân mới khi Gói 1 đã đủ suất và lưu đầy đủ tiền sử nền', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: familyId }]),
      patient: {
        count: jest.fn().mockResolvedValue(2),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'pt-pre-1',
          fullName: dto.fullName,
          currentMedications: 'Amlodipine 5mg',
          surgicalAndHospitalHistory: 'Mổ ruột thừa 2020',
        }),
      },
      contractMember: { create: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as any;

    const repo = new PatientsRepositoryImpl(prisma);
    const created = await repo.createWithActiveContractLock(familyId, {
      ...dto,
      currentMedications: 'Amlodipine 5mg',
      surgicalAndHospitalHistory: 'Mổ ruột thừa 2020',
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.patient.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          currentMedications: 'Amlodipine 5mg',
          surgicalAndHospitalHistory: 'Mổ ruột thừa 2020',
        }),
      }),
    );
    expect(tx.contractMember.create).not.toHaveBeenCalled();
    expect(created.id).toBe('pt-pre-1');
  });

  it('ném BadRequestException (400) khi số hồ sơ khả dụng chưa gắn gói vượt trần 10 người', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: familyId }]),
      patient: {
        count: jest.fn().mockResolvedValue(10),
        findFirst: jest.fn(),
        create: jest.fn(),
      },
      contractMember: { create: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as any;

    const repo = new PatientsRepositoryImpl(prisma);
    await expect(
      repo.createWithActiveContractLock(familyId, dto),
    ).rejects.toThrow(BadRequestException);
    expect(tx.patient.create).not.toHaveBeenCalled();
  });

  it('ném ConflictException (409) khi trùng chủ hộ SELF đang ACTIVE', async () => {
    const txSelf = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: familyId }]),
      patient: {
        count: jest.fn().mockResolvedValue(1),
        findFirst: jest.fn().mockResolvedValueOnce({ id: 'pt-head' }),
        create: jest.fn(),
      },
      contractMember: { create: jest.fn() },
    };
    const repoSelf = new PatientsRepositoryImpl({
      $transaction: jest.fn((cb: (t: typeof txSelf) => Promise<unknown>) =>
        cb(txSelf),
      ),
    } as any);
    await expect(
      repoSelf.createWithActiveContractLock(familyId, {
        ...dto,
        relationshipToHead: 'SELF',
      }),
    ).rejects.toThrow(ConflictException);
    expect(txSelf.patient.create).not.toHaveBeenCalled();
  });

  it('createAndAttachToContract chỉ gắn đúng thành viên mới, KHÔNG tự động chèn chủ hộ SELF và đồng bộ lịch khám sắp tới', async () => {
    const tx = {
      patient: {
        findFirst: jest.fn().mockResolvedValue({ id: 'pt-head' }),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'pt-new', fullName: dto.fullName }),
      },
      contractMember: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      encounter: {
        findMany: jest.fn().mockResolvedValue([{ id: 'enc-1' }]),
      },
      encounterParticipant: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as any;

    const repo = new PatientsRepositoryImpl(prisma);
    await repo.createAndAttachToContract(familyId, 'contract-1', dto);

    expect(tx.contractMember.createMany).toHaveBeenCalledWith({
      data: [{ contractId: 'contract-1', patientId: 'pt-new' }],
      skipDuplicates: true,
    });
    expect(tx.encounterParticipant.createMany).toHaveBeenCalledWith({
      data: [{ encounterId: 'enc-1', patientId: 'pt-new' }],
      skipDuplicates: true,
    });
    expect(tx.patient.findFirst).not.toHaveBeenCalled();
  });

  describe('findVitalSignsByPatientId', () => {
    it('lọc bỏ sinh hiệu gắn trang khám chưa chốt khỏi danh sách của gia đình', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const prisma = { vitalSign: { findMany } } as any;
      const repo = new PatientsRepositoryImpl(prisma);
      const since = new Date('2026-11-01T00:00:00.000Z');

      await repo.findVitalSignsByPatientId('pat-1', since);

      expect(findMany).toHaveBeenCalledWith({
        where: {
          patientId: 'pat-1',
          recordedAt: { gte: since },
          OR: [{ emrId: null }, { clinicalEmr: { isFinalized: true } }],
        },
        orderBy: { recordedAt: 'desc' },
      });
    });
  });

  describe('create without dateOfBirth and gender', () => {
    it('passes null dateOfBirth and gender to prisma.patient.create when omitted', async () => {
      const create = jest
        .fn()
        .mockResolvedValue({ id: 'pt-1', dateOfBirth: null, gender: null });
      const prisma = { patient: { create } } as any;
      const repo = new PatientsRepositoryImpl(prisma);

      await repo.create(familyId, {
        fullName: 'Nguyễn Văn B',
        relationshipToHead: 'CHILD',
      } as CreatePatientDto);

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            dateOfBirth: null,
            gender: null,
          }),
        }),
      );
    });

    it('converts dateOfBirth string to Date when provided', async () => {
      const create = jest.fn().mockResolvedValue({ id: 'pt-2' });
      const prisma = { patient: { create } } as any;
      const repo = new PatientsRepositoryImpl(prisma);

      await repo.create(familyId, {
        fullName: 'Nguyễn Văn C',
        relationshipToHead: 'CHILD',
        dateOfBirth: '2022-05-01',
      } as CreatePatientDto);

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            dateOfBirth: new Date('2022-05-01'),
            gender: null,
          }),
        }),
      );
    });
  });

  describe('hasContractAccessToFamily (continuity handover & member scope)', () => {
    it('cho phép bác sĩ ứng viên ở trạng thái PENDING_DOCTOR_ACCEPT đọc hồ sơ bệnh nhân thuộc hợp đồng, và chặn bệnh nhân INACTIVE hoặc ngoài hợp đồng', async () => {
      const prisma: any = {
        medicalContract: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
        doctorContinuityIncident: {
          findFirst: jest.fn(async ({ where }: any) => {
            if (where?.status === 'RESOLVED_REPLACED') return null;
            return null;
          }),
        },
      };
      const repo = new PatientsRepositoryImpl(prisma);

      prisma.doctorContinuityIncident.findFirst.mockImplementation(
        async ({ where }: any) => {
          if (where?.status === 'RESOLVED_REPLACED') return null;
          if (where?.status === 'PENDING_DOCTOR_ACCEPT') return { id: 'inc-1' };
          return null;
        },
      );
      const allowed = await repo.hasContractAccessToFamily(
        familyId,
        { id: 'doc-candidate-user', role: 'DOCTOR' },
        'pat-enrolled',
      );
      expect(allowed).toBe(true);
      expect(prisma.doctorContinuityIncident.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'PENDING_DOCTOR_ACCEPT',
            proposedDoctor: { userId: 'doc-candidate-user' },
          }),
        }),
      );

      prisma.doctorContinuityIncident.findFirst.mockResolvedValue(null);
      const denied = await repo.hasContractAccessToFamily(
        familyId,
        { id: 'doc-candidate-user', role: 'DOCTOR' },
        'pat-unenrolled-or-inactive',
      );
      expect(denied).toBe(false);
      expect(prisma.medicalContract.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            contractStatus: {
              in: expect.not.arrayContaining(['EXPIRED', 'CANCELLED', 'TERMINATED']),
            },
          }),
        }),
      );
    });

    it('update() chuyển bloodType rỗng về null trong DB để xóa nhóm máu đã lưu', async () => {
      const tx = {
        patient: {
          update: jest.fn().mockResolvedValue({ id: 'pt-1', bloodType: null }),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) =>
          cb(tx),
        ),
      };
      const repo = new PatientsRepositoryImpl(prisma);

      await repo.update('pt-1', { bloodType: '' });

      expect(tx.patient.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'pt-1' },
          data: expect.objectContaining({ bloodType: null }),
        }),
      );
    });
  });
});
