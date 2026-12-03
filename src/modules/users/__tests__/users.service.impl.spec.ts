import { UsersServiceImpl } from '../services/impl/users.service.impl';
import type { IUsersRepository } from '../repositories/interfaces/users.repository.interface';
import { BaseApiException } from '../../../core/exceptions/api.exception';

describe('UsersServiceImpl', () => {
  let service: UsersServiceImpl;
  let repository: jest.Mocked<IUsersRepository>;

  beforeEach(() => {
    repository = {
      findProfile: jest.fn(),
      updateUserProfile: jest.fn(),
    };
    service = new UsersServiceImpl(repository);
  });

  it('throws BaseApiException when user is not found', async () => {
    repository.findProfile.mockResolvedValue(null);
    await expect(
      service.getCurrentUserProfile('missing-id'),
    ).rejects.toBeInstanceOf(BaseApiException);
  });

  it('throws BaseApiException when update payload has no fields', () => {
    expect(() => service.updateUserProfile('user-1', {})).toThrow(
      BaseApiException,
    );
  });

  it('delegates family/patient profile fields to repository', async () => {
    const dto = {
      fullName: 'Nguyen Van Vinh',
      address: '123 Lê Lợi, Quận 1, TP.HCM',
      birthDate: '1990-05-10',
      bloodType: 'O+',
      allergies: 'Penicillin, Hải sản',
    };
    const expected = {
      id: 'user-1',
      email: 'vinh@n0ai.cloud',
      phone: '0912345678',
      fullName: dto.fullName,
      avatarUrl: null,
      role: 'FAMILY_REP',
      status: 'ACTIVE',
      mustChangePassword: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      address: dto.address,
      birthDate: dto.birthDate,
      gender: 'MALE',
      bloodType: dto.bloodType,
      allergies: dto.allergies,
    } as any;

    repository.updateUserProfile.mockResolvedValue(expected);
    const result = await service.updateUserProfile('user-1', dto);

    expect(repository.updateUserProfile).toHaveBeenCalledWith('user-1', dto);
    expect(result).toBe(expected);
  });
});
