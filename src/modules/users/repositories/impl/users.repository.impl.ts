import { Injectable } from '@nestjs/common';
import type { AllergenType, Gender, Prisma } from '@prisma/client';
import { PrismaService } from '../../../../core/database/prisma.service';
import {
  profileSelect,
  type IUsersRepository,
  type UserProfile,
} from '../interfaces/users.repository.interface';
import type { UpdateProfileDto } from '../../dtos/update-profile.dto';

const profileWithFamilySelect = {
  ...profileSelect,
  familyUnit: {
    select: {
      id: true,
      homeAddress: true,
      patients: {
        where: { relationshipToHead: 'SELF', status: 'ACTIVE' as const },
        take: 1,
        select: {
          id: true,
          dateOfBirth: true,
          gender: true,
          bloodType: true,
          allergies: {
            orderBy: { createdAt: 'asc' as const },
            select: { allergenName: true },
          },
        },
      },
    },
  },
} as const;

type RawUserProfileWithFamily = Prisma.UserGetPayload<{
  select: typeof profileWithFamilySelect;
}>;

function inferAllergenType(name: string): AllergenType {
  const normalized = name.toLowerCase();
  if (
    /(hải sản|tôm|cua|cá|sữa|trứng|đậu phộng|lạc|thực phẩm|thức ăn|đồ ăn|gluten)/i.test(
      normalized,
    )
  ) {
    return 'FOOD';
  }
  if (/(phấn hoa|bụi|lông|thời tiết|môi trường)/i.test(normalized)) {
    return 'ENVIRONMENTAL';
  }
  return 'DRUG';
}

function formatUserProfile(raw: RawUserProfileWithFamily): UserProfile {
  const { familyUnit, ...base } = raw;
  const selfPatient = familyUnit?.patients?.[0];

  return {
    ...base,
    address: familyUnit?.homeAddress ?? null,
    birthDate: selfPatient?.dateOfBirth
      ? selfPatient.dateOfBirth.toISOString().slice(0, 10)
      : null,
    gender: selfPatient?.gender ?? null,
    bloodType: selfPatient?.bloodType ?? null,
    allergies: selfPatient?.allergies?.length
      ? selfPatient.allergies.map((a) => a.allergenName).join(', ')
      : '',
  };
}

@Injectable()
export class UsersRepositoryImpl implements IUsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findProfile(id: string): Promise<UserProfile | null> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: profileWithFamilySelect,
    });
    return user ? formatUserProfile(user) : null;
  }

  updateUserProfile(id: string, dto: UpdateProfileDto): Promise<UserProfile> {
    return this.prisma.$transaction(async (tx) => {
      const userData: Prisma.UserUpdateInput = {};
      if (dto.fullName !== undefined) userData.fullName = dto.fullName;
      if (dto.avatarUrl !== undefined) userData.avatarUrl = dto.avatarUrl;

      if (Object.keys(userData).length > 0) {
        await tx.user.update({
          where: { id },
          data: userData,
        });
      }

      const hasFamilyOrPatientFields =
        dto.address !== undefined ||
        dto.birthDate !== undefined ||
        dto.gender !== undefined ||
        dto.bloodType !== undefined ||
        dto.allergies !== undefined ||
        dto.fullName !== undefined;

      if (hasFamilyOrPatientFields) {
        const familyUnit = await tx.familyUnit.findUnique({
          where: { representativeUserId: id },
          select: { id: true },
        });

        if (familyUnit) {
          if (dto.address !== undefined) {
            await tx.familyUnit.update({
              where: { id: familyUnit.id },
              data: { homeAddress: dto.address },
            });
          }

          const selfPatient = await tx.patient.findFirst({
            where: {
              familyId: familyUnit.id,
              relationshipToHead: 'SELF',
              status: 'ACTIVE',
            },
            select: { id: true },
          });

          if (selfPatient) {
            const patientData: Prisma.PatientUpdateInput = {};
            if (dto.fullName !== undefined) patientData.fullName = dto.fullName;
            if (dto.birthDate !== undefined) {
              patientData.dateOfBirth = dto.birthDate
                ? new Date(`${dto.birthDate}T00:00:00.000Z`)
                : null;
            }
            if (dto.gender !== undefined) {
              patientData.gender = dto.gender as Gender;
            }
            if (dto.bloodType !== undefined) {
              patientData.bloodType = dto.bloodType || null;
            }

            if (Object.keys(patientData).length > 0) {
              await tx.patient.update({
                where: { id: selfPatient.id },
                data: patientData,
              });
            }

            if (dto.allergies !== undefined) {
              const nextNames = Array.from(
                new Set(
                  dto.allergies
                    .split(',')
                    .map((item) => item.trim())
                    .filter(Boolean),
                ),
              );
              const existing = await tx.patientAllergy.findMany({
                where: { patientId: selfPatient.id },
                select: { id: true, allergenName: true },
              });

              const nextLowerSet = new Set(
                nextNames.map((n) => n.toLowerCase()),
              );
              const toDeleteIds = existing
                .filter((row) => !nextLowerSet.has(row.allergenName.toLowerCase()))
                .map((row) => row.id);

              if (toDeleteIds.length > 0) {
                await tx.patientAllergy.deleteMany({
                  where: { id: { in: toDeleteIds } },
                });
              }

              const existingLowerSet = new Set(
                existing.map((row) => row.allergenName.toLowerCase()),
              );
              const toCreate = nextNames.filter(
                (name) => !existingLowerSet.has(name.toLowerCase()),
              );

              if (toCreate.length > 0) {
                await tx.patientAllergy.createMany({
                  data: toCreate.map((allergenName) => ({
                    patientId: selfPatient.id,
                    allergenType: inferAllergenType(allergenName),
                    allergenName: allergenName.slice(0, 150),
                    severity: 'MILD',
                  })),
                });
              }
            }
          }
        }
      }

      // Chỉ ghi loại thao tác và ID, không chép mật khẩu hay hồ sơ y tế vào audit log.
      await tx.auditLog.create({
        data: {
          actorUserId: id,
          action: 'UPDATE_OWN_PROFILE',
          resourceName: 'users',
          resourceId: id,
          clientIp: 'unknown',
        },
      });

      const updated = await tx.user.findUniqueOrThrow({
        where: { id },
        select: profileWithFamilySelect,
      });
      return formatUserProfile(updated);
    });
  }
}
