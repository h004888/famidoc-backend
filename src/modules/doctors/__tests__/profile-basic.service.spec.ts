import { ValidationPipe } from '@nestjs/common';
import {
  UpdateDoctorBasicProfileDto,
  UpdateFacilityBasicProfileDto,
} from '../dtos/basic-profile.dto';
import { ProfileBasicService } from '../services/profile-basic.service';

const actor = { id: 'user-1', role: 'DOCTOR' } as any;
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const validate = (metatype: any, body: object) =>
  pipe.transform(body, { type: 'body', metatype });

describe('ProfileBasicService', () => {
  let prisma: any;
  let doctors: any;
  let service: ProfileBasicService;

  beforeEach(() => {
    prisma = {
      doctor: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'doc-1', onboardingStatus: 'ACTIVE' }),
        update: jest.fn(),
      },
      healthcareFacility: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'fac-1', verificationStatus: 'ACTIVE' }),
        update: jest.fn(),
      },
      auditLog: { create: jest.fn() },
      $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
    };
    doctors = {
      getDoctorProfile: jest.fn().mockResolvedValue({ id: 'doc-1' }),
      getMyFacility: jest.fn().mockResolvedValue({ id: 'fac-1' }),
    };
    service = new ProfileBasicService(prisma, doctors);
  });

  it('lưu ngay giới thiệu và kinh nghiệm, không đổi trạng thái', async () => {
    await service.updateDoctor(actor, { bio: 'Giới thiệu mới', experienceYears: 12 });

    expect(prisma.doctor.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { bio: 'Giới thiệu mới', experienceYears: 12 },
    });
  });

  it('lưu hotline và email của CSYT', async () => {
    await service.updateFacility(actor, {
      hotline: '19001234',
      contactEmail: 'a@b.vn',
    });

    expect(prisma.healthcareFacility.update).toHaveBeenCalledWith({
      where: { id: 'fac-1' },
      data: { hotline: '19001234', contactEmail: 'a@b.vn' },
    });
  });

  it.each(['PENDING_SUBMISSION', 'FACILITY_VERIFIED', 'SUSPENDED'])(
    'từ chối bác sĩ %s bằng lỗi nghiệp vụ có conditions',
    async (onboardingStatus) => {
      prisma.doctor.findUnique.mockResolvedValue({ id: 'doc-1', onboardingStatus });

      await expect(service.updateDoctor(actor, { bio: 'x' })).rejects.toMatchObject({
        conditions: [expect.objectContaining({ message: expect.any(String) })],
      });
      expect(prisma.doctor.update).not.toHaveBeenCalled();
    },
  );

  it('từ chối CSYT chưa ACTIVE', async () => {
    prisma.healthcareFacility.findUnique.mockResolvedValue({
      id: 'fac-1',
      verificationStatus: 'PENDING',
    });
    await expect(
      service.updateFacility(actor, { hotline: '19001234' }),
    ).rejects.toThrow('form hồ sơ onboarding');
  });

  it('DTO từ chối trường ngoài nhóm cơ bản', async () => {
    await expect(
      validate(UpdateDoctorBasicProfileDto, { specialty: 'Nhi' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      validate(UpdateFacilityBasicProfileDto, { bankAccountNumber: '123456' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('DTO kiểm tra giới hạn và định dạng', async () => {
    await expect(
      validate(UpdateDoctorBasicProfileDto, { experienceYears: -1 }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      validate(UpdateFacilityBasicProfileDto, { contactEmail: 'khong-phai-email' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      validate(UpdateFacilityBasicProfileDto, { hotline: '1900 1234' }),
    ).resolves.toMatchObject({ hotline: '19001234' });
  });
});
