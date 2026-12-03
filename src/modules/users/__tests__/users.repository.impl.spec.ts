import { UsersRepositoryImpl } from '../repositories/impl/users.repository.impl';
import type { PrismaService } from '../../../core/database/prisma.service';

describe('UsersRepositoryImpl', () => {
  let repository: UsersRepositoryImpl;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(),
      },
      familyUnit: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      patient: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      patientAllergy: {
        findMany: jest.fn(),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      },
      auditLog: {
        create: jest.fn(),
      },
      $transaction: jest.fn((cb: (tx: any) => Promise<any>) => cb(prisma)),
    };
    repository = new UsersRepositoryImpl(prisma as unknown as PrismaService);
  });

  it('findProfile returns flattened familyUnit address and SELF patient medical fields', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'vinh@n0ai.cloud',
      phone: '0912345678',
      fullName: 'Nguyen Van Vinh',
      avatarUrl: null,
      role: 'FAMILY_REP',
      status: 'ACTIVE',
      mustChangePassword: false,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      familyUnit: {
        id: 'fam-1',
        homeAddress: '123 Nguyễn Trãi, Q1',
        patients: [
          {
            id: 'pat-1',
            dateOfBirth: new Date('1990-08-20T00:00:00.000Z'),
            gender: 'MALE',
            bloodType: 'O+',
            allergies: [
              { allergenName: 'Penicillin' },
              { allergenName: 'Hải sản' },
            ],
          },
        ],
      },
    });

    const profile = await repository.findProfile('u-1');
    expect(profile).toEqual(
      expect.objectContaining({
        id: 'u-1',
        fullName: 'Nguyen Van Vinh',
        address: '123 Nguyễn Trãi, Q1',
        birthDate: '1990-08-20',
        gender: 'MALE',
        bloodType: 'O+',
        allergies: 'Penicillin, Hải sản',
      }),
    );
  });

  it('updateUserProfile persists user, familyUnit, SELF patient, and allergies in a transaction', async () => {
    prisma.familyUnit.findUnique.mockResolvedValue({ id: 'fam-1' });
    prisma.patient.findFirst.mockResolvedValue({ id: 'pat-1' });
    prisma.patientAllergy.findMany.mockResolvedValue([
      { id: 'alg-old', allergenName: 'Bụi' },
      { id: 'alg-keep', allergenName: 'Penicillin' },
    ]);
    prisma.user.findUniqueOrThrow.mockResolvedValue({
      id: 'u-1',
      email: 'vinh@n0ai.cloud',
      phone: '0912345678',
      fullName: 'Nguyễn Văn Vinh',
      avatarUrl: null,
      role: 'FAMILY_REP',
      status: 'ACTIVE',
      mustChangePassword: false,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      familyUnit: {
        id: 'fam-1',
        homeAddress: '456 Hai Bà Trưng, Q3',
        patients: [
          {
            id: 'pat-1',
            dateOfBirth: new Date('1990-08-20T00:00:00.000Z'),
            gender: 'MALE',
            bloodType: 'A+',
            allergies: [
              { allergenName: 'Penicillin' },
              { allergenName: 'Hải sản' },
            ],
          },
        ],
      },
    });

    const result = await repository.updateUserProfile('u-1', {
      fullName: 'Nguyễn Văn Vinh',
      address: '456 Hai Bà Trưng, Q3',
      birthDate: '1990-08-20',
      bloodType: 'A+',
      allergies: 'Penicillin, Hải sản',
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { fullName: 'Nguyễn Văn Vinh' },
    });
    expect(prisma.familyUnit.update).toHaveBeenCalledWith({
      where: { id: 'fam-1' },
      data: { homeAddress: '456 Hai Bà Trưng, Q3' },
    });
    expect(prisma.patient.update).toHaveBeenCalledWith({
      where: { id: 'pat-1' },
      data: expect.objectContaining({
        fullName: 'Nguyễn Văn Vinh',
        bloodType: 'A+',
      }),
    });
    expect(prisma.patientAllergy.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['alg-old'] } },
    });
    expect(prisma.patientAllergy.createMany).toHaveBeenCalledWith({
      data: [
        {
          patientId: 'pat-1',
          allergenType: 'FOOD',
          allergenName: 'Hải sản',
          severity: 'MILD',
        },
      ],
    });
    expect(prisma.auditLog.create).toHaveBeenCalled();
    expect(result.address).toBe('456 Hai Bà Trưng, Q3');
    expect(result.bloodType).toBe('A+');
  });
});
