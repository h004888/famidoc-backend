import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  DoctorErrorCode,
  ValidationErrorCode,
} from '../../../core/constants/error-codes.constant';
import { PrismaService } from '../../../core/database/prisma.service';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import type {
  UpdateDoctorBasicProfileDto,
  UpdateFacilityBasicProfileDto,
} from '../dtos/basic-profile.dto';
import {
  DOCTORS_SERVICE_TOKEN,
  type IDoctorsService,
} from './interfaces/doctors.service.interface';
import { assertProfileIsActive } from './profile-state';

function assertHasChanges(dto: object): void {
  if (Object.values(dto).some((value) => value !== undefined)) return;
  throw new BaseApiException({
    status: HttpStatus.BAD_REQUEST,
    errorCode: ValidationErrorCode.VALIDATION_FAILED,
    message: 'Vui lòng cung cấp ít nhất một trường thông tin cần cập nhật.',
  });
}

/** Sửa nhóm thông tin cơ bản: lưu ngay, không đổi trạng thái tài khoản. */
@Injectable()
export class ProfileBasicService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(DOCTORS_SERVICE_TOKEN)
    private readonly doctors: IDoctorsService,
  ) {}

  async updateDoctor(
    actor: AuthenticatedUser,
    dto: UpdateDoctorBasicProfileDto,
    ip = 'unknown',
  ) {
    const doctor = await this.prisma.doctor.findUnique({
      where: { userId: actor.id },
      select: { id: true, onboardingStatus: true },
    });
    if (!doctor) {
      throw new BaseApiException({
        status: HttpStatus.NOT_FOUND,
        errorCode: DoctorErrorCode.DOCTOR_NOT_FOUND,
        message: 'Không tìm thấy thông tin bác sĩ',
      });
    }
    assertProfileIsActive(doctor.onboardingStatus, 'doctor');
    assertHasChanges(dto);

    await this.prisma.$transaction([
      this.prisma.doctor.update({
        where: { id: doctor.id },
        data: {
          ...(dto.bio !== undefined ? { bio: dto.bio || null } : {}),
          ...(dto.experienceYears !== undefined
            ? { experienceYears: dto.experienceYears }
            : {}),
        },
      }),
      this.prisma.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'DOCTOR_BASIC_PROFILE_UPDATED',
          resourceName: 'Doctor',
          resourceId: doctor.id,
          clientIp: ip.slice(0, 45),
        },
      }),
    ]);
    return this.doctors.getDoctorProfile(actor, 'me');
  }

  async updateFacility(
    actor: AuthenticatedUser,
    dto: UpdateFacilityBasicProfileDto,
    ip = 'unknown',
  ) {
    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { userId: actor.id },
      select: { id: true, verificationStatus: true },
    });
    if (!facility) {
      throw new BaseApiException({
        status: HttpStatus.NOT_FOUND,
        errorCode: DoctorErrorCode.FACILITY_NOT_FOUND,
        message: 'Không tìm thấy thông tin cơ sở y tế liên kết với tài khoản này',
      });
    }
    assertProfileIsActive(facility.verificationStatus, 'facility');
    assertHasChanges(dto);

    await this.prisma.$transaction([
      this.prisma.healthcareFacility.update({
        where: { id: facility.id },
        data: {
          ...(dto.hotline !== undefined ? { hotline: dto.hotline } : {}),
          ...(dto.contactEmail !== undefined
            ? { contactEmail: dto.contactEmail }
            : {}),
        },
      }),
      this.prisma.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'FACILITY_BASIC_PROFILE_UPDATED',
          resourceName: 'HealthcareFacility',
          resourceId: facility.id,
          clientIp: ip.slice(0, 45),
        },
      }),
    ]);
    return this.doctors.getMyFacility(actor);
  }
}
