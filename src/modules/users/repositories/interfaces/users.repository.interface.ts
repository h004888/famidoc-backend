import type { Prisma } from '@prisma/client';
import type { UpdateProfileDto } from '../../dtos/update-profile.dto';
// Select tường minh để passwordHash/lock state không bao giờ lọt vào JSON phản hồi.
export const profileSelect = {
  id: true,
  email: true,
  phone: true,
  fullName: true,
  avatarUrl: true,
  role: true,
  status: true,
  mustChangePassword: true,
  createdAt: true,
  updatedAt: true,
} as const;
export type BaseUserProfile = Prisma.UserGetPayload<{
  select: typeof profileSelect;
}>;
export type UserProfile = BaseUserProfile & {
  address?: string | null;
  birthDate?: string | null;
  gender?: string | null;
  bloodType?: string | null;
  allergies?: string | null;
};
export const USERS_REPOSITORY_TOKEN = Symbol('USERS_REPOSITORY');
export interface IUsersRepository {
  findProfile(id: string): Promise<UserProfile | null>;
  updateUserProfile(id: string, dto: UpdateProfileDto): Promise<UserProfile>;
}
