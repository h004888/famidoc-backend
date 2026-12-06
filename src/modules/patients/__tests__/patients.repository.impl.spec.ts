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

  it('khóa dòng hợp đồng ACTIVE bằng FOR UPDATE, đếm ACTIVE, tạo Patient và ContractMember trong 1 transaction', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ id: 'contract-1', member_count: 2 }]),
      patient: {
        count: jest.fn().mockResolvedValue(1),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'pt-new', fullName: dto.fullName }),
      },
      contractMember: {
        create: jest.fn().mockResolvedValue({ id: 'cm-new' }),
      },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as any;

    const repo = new PatientsRepositoryImpl(prisma);
    const created = await repo.createWithActiveContractLock(familyId, dto);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.patient.count).toHaveBeenCalledWith({
      where: { familyId, status: 'ACTIVE' },
    });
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
    expect(tx.contractMember.create).toHaveBeenCalledWith({
      data: { contractId: 'contract-1', patientId: 'pt-new' },
    });
    expect(created.id).toBe('pt-new');
  });

  it('cho phép tạo bệnh nhân tiền-hợp-đồng (khóa family_units) khi chưa có hợp đồng ACTIVE và lưu tiền sử nền', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: familyId }]),
      patient: {
        count: jest.fn().mockResolvedValue(1),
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

    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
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

  it('ném BadRequestException (400) khi tạo bệnh nhân tiền-hợp-đồng vượt trần 10 người', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: familyId }]),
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

  it('ném BadRequestException (400) nếu số thành viên ACTIVE đạt trần memberCount', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ id: 'contract-1', member_count: 2 }]),
      patient: {
        count: jest.fn().mockResolvedValue(2),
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
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ id: 'contract-1', member_count: 4 }]),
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

  it('tự động đồng bộ thành viên mới vào encounter_participants của các buổi khám PERIODIC_ROUTINE sắp tới', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ id: 'contract-1', member_count: 3 }]),
      patient: {
        count: jest.fn().mockResolvedValue(1),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'pt-new', fullName: dto.fullName }),
      },
      contractMember: {
        create: jest.fn().mockResolvedValue({ id: 'cm-new' }),
      },
      encounter: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'enc-1' }, { id: 'enc-2' }]),
      },
      encounterParticipant: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as any;

    const repo = new PatientsRepositoryImpl(prisma);
    await repo.createWithActiveContractLock(familyId, dto);

    expect(tx.encounter.findMany).toHaveBeenCalledWith({
      where: {
        contractId: 'contract-1',
        category: 'PERIODIC_ROUTINE',
        visitScope: 'FAMILY',
        encounterStatus: { in: ['REQUESTED', 'CONFIRMED'] },
      },
      select: { id: true },
    });
    expect(tx.encounterParticipant.createMany).toHaveBeenCalledWith({
      data: [
        { encounterId: 'enc-1', patientId: 'pt-new' },
        { encounterId: 'enc-2', patientId: 'pt-new' },
      ],
      skipDuplicates: true,
    });
  });

  it('gắn cả chủ hộ SELF hiện có lẫn thành viên mới vào contract_members (skipDuplicates) và đồng bộ lịch khám sắp tới', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ id: 'contract-1', member_count: 3 }]),
      patient: {
        count: jest.fn().mockResolvedValue(1),
        findFirst: jest.fn().mockResolvedValue({ id: 'pt-head' }),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'pt-new', fullName: dto.fullName }),
      },
      contractMember: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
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
    await repo.createWithActiveContractLock(familyId, dto);

    expect(tx.contractMember.createMany).toHaveBeenCalledWith({
      data: [
        { contractId: 'contract-1', patientId: 'pt-head' },
        { contractId: 'contract-1', patientId: 'pt-new' },
      ],
      skipDuplicates: true,
    });
    expect(tx.encounterParticipant.createMany).toHaveBeenCalledWith({
      data: [{ encounterId: 'enc-1', patientId: 'pt-head' }],
      skipDuplicates: true,
    });
    expect(tx.encounterParticipant.createMany).toHaveBeenCalledWith({
      data: [{ encounterId: 'enc-1', patientId: 'pt-new' }],
      skipDuplicates: true,
    });
  });

  it('createAndAttachToContract gắn cả chủ hộ SELF hiện có lẫn thành viên mới vào contract_members với skipDuplicates', async () => {
    const tx = {
      patient: {
        findFirst: jest.fn().mockResolvedValue({ id: 'pt-head' }),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'pt-new', fullName: dto.fullName }),
      },
      contractMember: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      encounter: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      encounterParticipant: {
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as any;

    const repo = new PatientsRepositoryImpl(prisma);
    await repo.createAndAttachToContract(familyId, 'contract-1', dto);

    expect(tx.contractMember.createMany).toHaveBeenCalledWith({
      data: [
        { contractId: 'contract-1', patientId: 'pt-head' },
        { contractId: 'contract-1', patientId: 'pt-new' },
      ],
      skipDuplicates: true,
    });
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
      });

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
      });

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
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({ id: 'inc-1' })
            .mockResolvedValueOnce(null),
        },
      };
      const repo = new PatientsRepositoryImpl(prisma);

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

      const denied = await repo.hasContractAccessToFamily(
        familyId,
        { id: 'doc-candidate-user', role: 'DOCTOR' },
        'pat-unenrolled-or-inactive',
      );
      expect(denied).toBe(false);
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
