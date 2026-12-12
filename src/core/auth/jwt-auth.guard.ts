import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../database/prisma.service';
import type { AuthenticatedRequest } from './authenticated-request';
import { ALLOW_ONBOARDING_KEY } from './allow-onboarding.decorator';

interface AccessClaims {
  sub: string;
  iat: number;
  exp: number;
  jti?: string;
  scope?: string;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    @Optional() private readonly reflector?: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const match = /^Bearer ([^\s]+)$/i.exec(
      request.headers.authorization ?? '',
    );
    if (!match) throw new UnauthorizedException('Yêu cầu mã truy cập Bearer');
    let claims: AccessClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessClaims>(match[1], {
        algorithms: ['HS256'],
      });
      if (
        !claims.sub ||
        !Number.isInteger(claims.iat) ||
        !Number.isInteger(claims.exp)
      )
        throw new Error('Invalid claims');
    } catch {
      throw new UnauthorizedException('Mã truy cập không hợp lệ hoặc đã hết hạn');
    }

    if (claims && typeof (claims as any).sid === 'string') {
      const session = await (this.prisma as any).authSession?.findUnique?.({
        where: { id: (claims as any).sid },
        select: { revokedAt: true, expiresAt: true },
      });
      if (!session || session.revokedAt || session.expiresAt <= new Date()) {
        throw new UnauthorizedException('Phiên đăng nhập đã bị thu hồi');
      }
    }

    const user = await this.prisma.user.findUnique({
      where: { id: claims.sub },
      include: {
        familyUnit: {
          select: { id: true },
        },
        healthcareFacility: {
          select: { id: true, verificationStatus: true },
        },
      },
    });
    if (!user) throw new UnauthorizedException('Tài khoản người dùng không còn tồn tại');
    if (user.status === 'SUSPENDED' || user.status === 'LOCKED')
      throw new ForbiddenException('Tài khoản đã bị tạm khóa');
    const allowOnboarding = this.reflector?.getAllAndOverride<boolean>(
      ALLOW_ONBOARDING_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (user.status === 'PENDING' && !allowOnboarding) {
      if (user.role === 'DOCTOR') {
        throw new ForbiddenException(
          'Tài khoản Bác sĩ chưa được thẩm định phê duyệt hồ sơ chuyên môn.',
        );
      }
      throw new ForbiddenException(
        'Tài khoản chưa hoàn tất kích hoạt onboarding.',
      );
    }
    if (
      user.role === 'HEALTHCARE_FACILITY' &&
      user.healthcareFacility?.verificationStatus !== 'ACTIVE' &&
      !allowOnboarding
    ) {
      throw new ForbiddenException(
        'Cơ sở y tế chưa hoàn tất thẩm định hồ sơ pháp lý (ACTIVE). Vui lòng nộp hồ sơ pháp lý để kích hoạt tài khoản.',
      );
    }
    request.user = {
      id: user.id,
      role: user.role,
      familyUnitId: user.familyUnit?.id ?? null,
    };
    return true;
  }
}
