import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  createHash,
  createHmac,
  createPublicKey,
  createVerify,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import bcrypt from 'bcryptjs';
import { JwtService } from '@nestjs/jwt';
import { isAllowedOrigin } from '../../../../core/config/cors-origins';
import { RegisterFamilyRepDto } from '../../dtos/register-family-rep.dto';
import { VerifyEmailOtpDto } from '../../dtos/verify-email-otp.dto';
import { ResendEmailOtpDto } from '../../dtos/resend-email-otp.dto';
import { LoginDto } from '../../dtos/login.dto';
import { RefreshTokenDto } from '../../dtos/refresh-token.dto';
import { ForgotPasswordDto } from '../../dtos/forgot-password.dto';
import { ResetPasswordDto } from '../../dtos/reset-password.dto';
import { ChangePasswordDto } from '../../dtos/change-password.dto';
import { GoogleTokenLoginDto } from '../../dtos/google-token-login.dto';
import {
  RegisterInitiateResponse,
  LoginSuccessResponse,
  ApiResponseMessage,
} from '../../dtos/auth-responses.dto';
import { BusinessConflictException } from '../../../../core/exceptions/api.exception';
import { AuthErrorCode } from '../../../../core/constants/error-codes.constant';
import {
  buildPasswordResetOtpEmail,
  buildRegistrationOtpEmail,
} from '../../templates/otp-email.template';

import {
  AuthEntity,
  AUTH_REPOSITORY_TOKEN,
  OtpChallengePurposeType,
  OtpChallengeRecord,
} from '../../repositories/interfaces/auth.repository.interface';
import type { IAuthRepository } from '../../repositories/interfaces/auth.repository.interface';
import type { IAuthService } from '../interfaces/auth.service.interface';
import { CreateAuthDto } from '../../dtos/create-auth.dto';
import { UpdateAuthDto } from '../../dtos/update-auth.dto';

const JWT_REMEMBER_EXPIRES_IN = '15m';
const JWT_SESSION_EXPIRES_IN = '15m';
const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const REFRESH_REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000;

@Injectable()
export class AuthServiceImpl implements IAuthService {
  private readonly logger = new Logger(AuthServiceImpl.name);

  constructor(
    @Inject(AUTH_REPOSITORY_TOKEN)
    private readonly authRepository: IAuthRepository,
    @Inject('MAILER_SERVICE')
    private readonly mailerService: any,
    private readonly jwtService: JwtService,
    @Optional()
    @Inject('REDIS_CLIENT')
    private readonly redisClient?: any,
  ) {}

  protected async hashPassword(password: string): Promise<string> {
    try {
      return await bcrypt.hash(password, 10);
    } catch {
      throw new InternalServerErrorException('Password hashing failed');
    }
  }

  protected async verifyPassword(
    plain: string,
    hash: string,
  ): Promise<boolean> {
    try {
      return await bcrypt.compare(plain, hash);
    } catch (err: any) {
      if (err instanceof InternalServerErrorException) throw err;
      throw new InternalServerErrorException('Password verification failed');
    }
  }

  async findAll(): Promise<AuthEntity[]> {
    return this.authRepository.findAll();
  }

  async findOne(id: string): Promise<AuthEntity> {
    const user = await this.authRepository.findById(id);
    if (!user) {
      throw new BadRequestException('User not found');
    }
    return user;
  }

  async create(dto: CreateAuthDto): Promise<AuthEntity> {
    return this.authRepository.create(dto);
  }

  async update(id: string, dto: UpdateAuthDto): Promise<AuthEntity> {
    return this.authRepository.update(id, dto);
  }

  async remove(id: string): Promise<AuthEntity> {
    return this.authRepository.delete(id);
  }

  private hashOtp(
    purpose: OtpChallengePurposeType,
    email: string,
    otp: string,
  ): string {
    const secret = process.env.OTP_HASH_SECRET || process.env.JWT_SECRET;
    if (!secret) {
      throw new InternalServerErrorException('OTP hash secret is not configured');
    }
    return createHmac('sha256', secret)
      .update(`${purpose}:${email}:${otp}`)
      .digest('hex');
  }

  private verifyOtpHash(
    purpose: OtpChallengePurposeType,
    email: string,
    otp: string,
    storedHash: string,
  ): boolean {
    const expected = this.hashOtp(purpose, email, otp);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(storedHash || '', 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  private assertCooldownCleared(challenge: OtpChallengeRecord | null): void {
    if (!challenge?.cooldownUntil) return;
    const remainingMs =
      new Date(challenge.cooldownUntil).getTime() - Date.now();
    if (remainingMs > 0) {
      const cooldownSeconds = Math.ceil(remainingMs / 1000);
      throw new HttpException(
        `Please wait ${cooldownSeconds} seconds before requesting a new OTP`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async registerFamilyRepresentative(
    dto: RegisterFamilyRepDto,
  ): Promise<RegisterInitiateResponse> {
    const isTermsAccepted = dto.acceptTerms;
    if (!isTermsAccepted) {
      throw new BadRequestException('You must accept terms and privacy policy');
    }

    if (dto.confirmPassword !== undefined && dto.confirmPassword !== dto.password) {
      throw new BadRequestException('Confirm password does not match password');
    }

    const email = dto.email.trim().toLowerCase();
    const rawPhone = dto.phone.trim();
    const phone = rawPhone.startsWith('+84')
      ? `0${rawPhone.slice(3)}`
      : rawPhone;
    const fullName = dto.fullName.trim();
    let challengePersisted = false;

    try {
      const existingEmail = await this.authRepository.findByEmail(email);
      if (existingEmail) {
        throw new BusinessConflictException(
          AuthErrorCode.AUTH_EMAIL_ALREADY_EXISTS,
          'This email is already registered',
        );
      }

      const existingPhone = await this.authRepository.findByPhone(phone);
      if (existingPhone) {
        throw new BusinessConflictException(
          AuthErrorCode.AUTH_PHONE_ALREADY_EXISTS,
          'This phone is already registered',
        );
      }

      const existingChallenge = await this.authRepository.findOtpChallenge(
        'REGISTER_FAMILY_REP',
        email,
      );
      this.assertCooldownCleared(existingChallenge);

      const passwordHash = await this.hashPassword(dto.password);
      const otp = randomInt(100000, 1000000).toString();
      const now = Date.now();

      await this.authRepository.upsertOtpChallenge({
        purpose: 'REGISTER_FAMILY_REP',
        email,
        phone,
        payload: {
          fullName,
          passwordHash,
        },
        otpHash: this.hashOtp('REGISTER_FAMILY_REP', email, otp),
        expiresAt: new Date(now + 300 * 1000),
        cooldownUntil: new Date(now + 60 * 1000),
      });
      challengePersisted = true;

      const emailContent = buildRegistrationOtpEmail({
        fullName,
        otp,
        expiresInMinutes: 5,
      });

      await this.mailerService.sendMail({
        to: email,
        subject: emailContent.subject,
        text: emailContent.text,
        html: emailContent.html,
      });

      return {
        email,
        expiresInSeconds: 300,
        ...(process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}),
      };
    } catch (err: any) {
      if (challengePersisted) {
        await this.authRepository
          .deleteOtpChallenge('REGISTER_FAMILY_REP', email)
          .catch(() => undefined);
      }
      if (
        err instanceof ConflictException ||
        err instanceof BadRequestException ||
        err instanceof HttpException
      ) {
        throw err;
      }
      if (err?.code === 'P2002') {
        throw new BusinessConflictException(
          AuthErrorCode.AUTH_CONFLICT_ERROR,
          'This email/phone is already registered',
        );
      }
      throw new ServiceUnavailableException(
        'Service unavailable, please try again later',
      );
    }
  }

  async resendEmailOtp(dto: ResendEmailOtpDto): Promise<ApiResponseMessage> {
    const email = dto.email.trim().toLowerCase();
    const challenge = await this.authRepository.findOtpChallenge(
      'REGISTER_FAMILY_REP',
      email,
    );
    if (
      !challenge ||
      !challenge.payload ||
      new Date(challenge.expiresAt).getTime() <= Date.now()
    ) {
      if (challenge) {
        await this.authRepository
          .deleteOtpChallenge('REGISTER_FAMILY_REP', email)
          .catch(() => undefined);
      }
      throw new UnauthorizedException(
        'Registration expired; please register again',
      );
    }
    this.assertCooldownCleared(challenge);

    const newOtp = randomInt(100000, 1000000).toString();
    const now = Date.now();

    await this.authRepository.upsertOtpChallenge({
      purpose: 'REGISTER_FAMILY_REP',
      email,
      phone: challenge.phone ?? null,
      payload: challenge.payload,
      otpHash: this.hashOtp('REGISTER_FAMILY_REP', email, newOtp),
      expiresAt: new Date(now + 300 * 1000),
      cooldownUntil: new Date(now + 60 * 1000),
    });

    const fullName =
      typeof challenge.payload.fullName === 'string'
        ? challenge.payload.fullName
        : 'Quý khách';
    const emailContent = buildRegistrationOtpEmail({
      fullName,
      otp: newOtp,
      expiresInMinutes: 5,
    });

    try {
      await this.mailerService.sendMail({
        to: email,
        subject: emailContent.subject,
        text: emailContent.text,
        html: emailContent.html,
      });
    } catch (err: any) {
      await this.authRepository
        .upsertOtpChallenge({
          purpose: 'REGISTER_FAMILY_REP',
          email,
          phone: challenge.phone ?? null,
          payload: challenge.payload,
          otpHash: challenge.otpHash,
          expiresAt: challenge.expiresAt,
          cooldownUntil: challenge.cooldownUntil,
          attempts: challenge.attempts,
          maxAttempts: challenge.maxAttempts,
        })
        .catch(() => undefined);
      if (err instanceof HttpException) {
        throw err;
      }
      throw new ServiceUnavailableException(
        'Service unavailable, please try again later',
      );
    }

    return {
      message: 'Email sent successfully',
      success: true,
    };
  }

  async verifyEmailOtp(dto: VerifyEmailOtpDto): Promise<AuthEntity> {
    const email = dto.email.trim().toLowerCase();
    const challenge = await this.authRepository.findOtpChallenge(
      'REGISTER_FAMILY_REP',
      email,
    );

    if (!challenge || new Date(challenge.expiresAt).getTime() <= Date.now()) {
      if (challenge) {
        await this.authRepository
          .deleteOtpChallenge('REGISTER_FAMILY_REP', email)
          .catch(() => undefined);
      }
      throw new UnauthorizedException('Invalid or expired OTP');
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      throw new UnauthorizedException(
        'OTP verification attempts exceeded; please request a new OTP',
      );
    }

    if (
      !this.verifyOtpHash(
        'REGISTER_FAMILY_REP',
        email,
        dto.otp,
        challenge.otpHash,
      )
    ) {
      await this.authRepository.incrementOtpChallengeAttempts(challenge.id);
      throw new UnauthorizedException('Invalid or expired OTP');
    }

    const payload = (challenge.payload ?? {}) as {
      fullName?: string;
      passwordHash?: string;
      homeAddress?: string;
    };
    const phone = challenge.phone?.trim() ?? '';

    if (!payload.passwordHash || !phone) {
      throw new UnauthorizedException(
        'Registration expired; please register again',
      );
    }

    try {
      return await this.authRepository.completeFamilyRepRegistration(
        {
          email,
          phone,
          passwordHash: payload.passwordHash,
          fullName: payload.fullName || 'Chủ hộ',
          homeAddress: payload.homeAddress,
        },
        email,
      );
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new BusinessConflictException(
          AuthErrorCode.AUTH_CONFLICT_ERROR,
          'This email/phone is already registered',
        );
      }
      throw err;
    }
  }

  private hashRefreshToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  private generateRefreshToken(): string {
    return `rft_${randomBytes(48).toString('base64url')}`;
  }

  private buildAccessPayload(user: AuthEntity, sessionId?: string) {
    const payload: any = {
      sub: user.id,
      jti: randomUUID(),
      email: user.email,
      role: user.role,
      ...(sessionId ? { sid: sessionId } : {}),
    };
    if (user.role === 'DOCTOR' && user.status === 'PENDING') {
      payload.scope = 'ONBOARDING_ONLY';
    }
    return payload;
  }

  private toLoginUserDto(user: AuthEntity) {
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      fullName: user.fullName,
      role: user.role,
      status: user.status,
      avatarUrl: user.avatarUrl,
      mustChangePassword: Boolean(user.mustChangePassword),
    };
  }

  async login(
    dto: LoginDto,
    clientIp?: string,
    userAgent?: string,
  ): Promise<LoginSuccessResponse> {
    const email = (dto.email || '').trim().toLowerCase();
    if (!email) {
      throw new BadRequestException('Vui lòng cung cấp email đăng nhập');
    }
    try {
      const user: AuthEntity | null =
        await this.authRepository.findByEmail(email);

      if (!user) {
        throw new UnauthorizedException(
          'Thông tin tài khoản hoặc mật khẩu không chính xác. Vui lòng kiểm tra lại.',
        );
      }

      if (
        user.status === 'SUSPENDED' ||
        user.status === 'LOCKED' ||
        (user.lockedUntil && new Date(user.lockedUntil) > new Date()) ||
        (user.status === 'PENDING' && user.role !== 'DOCTOR')
      ) {
        throw new ForbiddenException(
          'Your account cannot be used to sign in. Please contact support.',
        );
      }

      if (!user.passwordHash) {
        throw new UnauthorizedException(
          'Tài khoản này chưa thiết lập mật khẩu. Vui lòng đăng nhập bằng Google.',
        );
      }

      const isValid = await this.verifyPassword(
        dto.password,
        user.passwordHash,
      );
      if (!isValid) {
        throw new UnauthorizedException(
          'Thông tin tài khoản hoặc mật khẩu không chính xác. Vui lòng kiểm tra lại.',
        );
      }

      const rememberMe = dto.rememberMe === true;
      const expiresIn = rememberMe
        ? JWT_REMEMBER_EXPIRES_IN
        : JWT_SESSION_EXPIRES_IN;
      const expiresInSeconds = ACCESS_TOKEN_TTL_SECONDS;
      const refreshTtlMs = rememberMe
        ? REFRESH_REMEMBER_TTL_MS
        : REFRESH_SESSION_TTL_MS;

      const rawRefreshToken = this.generateRefreshToken();
      const session = await this.authRepository.createAuthSession({
        userId: user.id,
        tokenHash: this.hashRefreshToken(rawRefreshToken),
        familyId: randomUUID(),
        rememberMe,
        clientIp: clientIp ?? null,
        userAgent: userAgent ?? null,
        expiresAt: new Date(Date.now() + refreshTtlMs),
      });

      const payload = this.buildAccessPayload(user, session.id);
      const accessToken = this.jwtService.sign(payload, { expiresIn });

      return {
        accessToken,
        refreshToken: rawRefreshToken,
        expiresInSeconds,
        role: user.role,
        user: this.toLoginUserDto(user),
      };
    } catch (err: any) {
      if (
        err instanceof ForbiddenException ||
        err instanceof UnauthorizedException ||
        err instanceof BadRequestException
      ) {
        throw err;
      }
      throw new ServiceUnavailableException(
        'Authentication service unavailable',
      );
    }
  }

  async refresh(
    dto: RefreshTokenDto,
    clientIp?: string,
    userAgent?: string,
  ): Promise<LoginSuccessResponse> {
    const rawToken = dto?.refreshToken?.trim();
    if (!rawToken) {
      throw new UnauthorizedException('Refresh token is required');
    }

    const tokenHash = this.hashRefreshToken(rawToken);
    const existing =
      await this.authRepository.findAuthSessionByTokenHash(tokenHash);
    if (!existing) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (existing.revokedAt) {
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    if (existing.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Refresh token has expired');
    }

    const user = await this.authRepository.findById(existing.userId);
    if (!user) {
      throw new UnauthorizedException('User account no longer exists');
    }

    if (user.status === 'SUSPENDED' || user.status === 'LOCKED') {
      throw new ForbiddenException('Account has been suspended');
    }
    if (user.status === 'PENDING' && user.role !== 'DOCTOR') {
      throw new ForbiddenException('Account is pending activation');
    }

    const nextRawRefreshToken = this.generateRefreshToken();
    const refreshTtlMs = existing.rememberMe
      ? REFRESH_REMEMBER_TTL_MS
      : REFRESH_SESSION_TTL_MS;
    const rotated = await this.authRepository.rotateAuthSession({
      currentSessionId: existing.id,
      familyId: existing.familyId,
      newSession: {
        userId: user.id,
        tokenHash: this.hashRefreshToken(nextRawRefreshToken),
        familyId: existing.familyId,
        rememberMe: existing.rememberMe,
        clientIp: clientIp ?? null,
        userAgent: userAgent ?? null,
        expiresAt: new Date(Date.now() + refreshTtlMs),
      },
    });

    if (!rotated.rotated || !rotated.session) {
      throw new UnauthorizedException(
        'Refresh token has been revoked or reused',
      );
    }

    const expiresIn = existing.rememberMe
      ? JWT_REMEMBER_EXPIRES_IN
      : JWT_SESSION_EXPIRES_IN;
    const expiresInSeconds = ACCESS_TOKEN_TTL_SECONDS;
    const accessToken = this.jwtService.sign(
      this.buildAccessPayload(user, rotated.session.id),
      { expiresIn },
    );

    return {
      accessToken,
      refreshToken: nextRawRefreshToken,
      expiresInSeconds,
      role: user.role,
      user: this.toLoginUserDto(user),
    };
  }

  async logout(
    _userId: string,
    token: string,
    refreshToken?: string,
  ): Promise<ApiResponseMessage> {
    const rawRefresh = refreshToken?.trim();
    if (rawRefresh) {
      await this.authRepository.revokeAuthSessionByTokenHash(
        this.hashRefreshToken(rawRefresh),
      );
    }

    const rawToken = token.replace(/^Bearer\s+/i, '').trim();
    if (rawToken) {
      const decoded: any = this.jwtService.decode(rawToken);
      if (decoded?.sid) {
        await this.authRepository.revokeAuthSessionById(decoded.sid);
      }

      if (this.redisClient) {
        const ttl = decoded?.exp
          ? Math.max(decoded.exp - Math.floor(Date.now() / 1000), 60)
          : 3600;

        if (decoded?.jti) {
          await this.redisClient.set?.(
            `blacklist:${decoded.jti}`,
            'revoked',
            'EX',
            ttl,
          );
        }
        await this.redisClient.set?.(
          `blacklist:${rawToken}`,
          'revoked',
          'EX',
          ttl,
        );
      }
    }

    return {
      message: 'Logged out successfully',
      success: true,
    };
  }

  async requestForgotPassword(
    dto: ForgotPasswordDto,
  ): Promise<ApiResponseMessage> {
    const email = dto.email.trim().toLowerCase();
    const existingChallenge = await this.authRepository.findOtpChallenge(
      'RESET_PASSWORD',
      email,
    );
    this.assertCooldownCleared(existingChallenge);

    const user = await this.authRepository.findByEmail(email);
    if (!user) {
      this.logger.warn(
        `[forgot_password] event=email_not_found email=${email}`,
      );
      return {
        message: `A confirmation email has been sent to ${email}`,
        success: true,
      };
    }

    const otp = randomInt(100000, 1000000).toString();
    const now = Date.now();
    await this.authRepository.upsertOtpChallenge({
      purpose: 'RESET_PASSWORD',
      email,
      otpHash: this.hashOtp('RESET_PASSWORD', email, otp),
      expiresAt: new Date(now + 600 * 1000),
      cooldownUntil: new Date(now + 60 * 1000),
    });

    const emailContent = buildPasswordResetOtpEmail({
      otp,
      expiresInMinutes: 10,
    });
    try {
      await this.mailerService.sendMail({
        to: email,
        subject: emailContent.subject,
        text: emailContent.text,
        html: emailContent.html,
      });
    } catch (err: any) {
      this.logger.error(
        `[forgot_password] event=mailer_error email=${email} reason=${err?.message || 'unknown'}`,
      );
      await this.authRepository
        .deleteOtpChallenge('RESET_PASSWORD', email)
        .catch(() => undefined);
      if (err instanceof HttpException) {
        throw err;
      }
      throw new ServiceUnavailableException(
        'Service unavailable, please try again later',
      );
    }

    return {
      message: `A confirmation email has been sent to ${email}`,
      success: true,
      ...(process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}),
    };
  }

  async forgotPassword(dto: ForgotPasswordDto): Promise<ApiResponseMessage> {
    return this.requestForgotPassword(dto);
  }

  private async validateResetOtpChallenge(
    email: string,
    otp: string,
    eventPrefix: string,
  ): Promise<OtpChallengeRecord> {
    const challenge = await this.authRepository.findOtpChallenge(
      'RESET_PASSWORD',
      email,
    );
    if (!challenge || new Date(challenge.expiresAt).getTime() <= Date.now()) {
      this.logger.warn(`[${eventPrefix}] event=otp_expired email=${email}`);
      throw new UnauthorizedException('Invalid or expired OTP');
    }
    if (challenge.attempts >= challenge.maxAttempts) {
      this.logger.warn(`[${eventPrefix}] event=otp_max_attempts email=${email}`);
      throw new UnauthorizedException('Invalid or expired OTP');
    }
    if (!this.verifyOtpHash('RESET_PASSWORD', email, otp, challenge.otpHash)) {
      this.logger.warn(`[${eventPrefix}] event=otp_invalid email=${email}`);
      await this.authRepository.incrementOtpChallengeAttempts(challenge.id);
      throw new UnauthorizedException('Invalid or expired OTP');
    }
    return challenge;
  }

  async verifyResetOtp(dto: VerifyEmailOtpDto): Promise<ApiResponseMessage> {
    const email = dto.email.trim().toLowerCase();
    await this.validateResetOtpChallenge(email, dto.otp, 'verify_reset_otp');
    this.logger.log(`[verify_reset_otp] event=otp_verified email=${email}`);
    return {
      message: 'OTP verified successfully',
      success: true,
    };
  }

  async resetPassword(dto: ResetPasswordDto): Promise<ApiResponseMessage> {
    const email = dto.email.trim().toLowerCase();
    await this.validateResetOtpChallenge(email, dto.otp, 'reset_password');

    const user = await this.authRepository.findByEmail(email);
    if (!user) {
      this.logger.warn(`[reset_password] event=user_not_found email=${email}`);
      throw new BadRequestException('User not found');
    }

    const newHash = await this.hashPassword(dto.newPassword);
    await this.authRepository.updatePassword(user.id, newHash);
    await this.authRepository.revokeAllUserAuthSessions(user.id);
    await this.authRepository.deleteOtpChallenge('RESET_PASSWORD', email);
    this.logger.log(`[reset_password] event=reset_password_success userId=${user.id}`);

    if (this.redisClient) {
      await this.redisClient.set?.(
        `token:revoked:${user.id}`,
        Math.floor(Date.now() / 1000).toString(),
        'EX',
        7 * 86400,
      );
      await this.redisClient.del?.(`otp:reset:${email}`);
      await this.redisClient.del?.(`otp:cooldown:reset:${email}`);
    }

    return {
      message: 'Update password successfully',
      success: true,
    };
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
  ): Promise<ApiResponseMessage> {
    if (dto.oldPassword === dto.newPassword) {
      throw new BadRequestException(
        'New password cannot be the same as current password',
      );
    }

    const user = await this.authRepository.findById(userId);
    if (!user) {
      throw new BadRequestException('User not found');
    }

    if (!user.passwordHash) {
      throw new BadRequestException(
        'Tài khoản Google chưa có mật khẩu. Vui lòng dùng chức năng quên mật khẩu để thiết lập.',
      );
    }

    let isMatch = false;
    try {
      isMatch = await this.verifyPassword(dto.oldPassword, user.passwordHash);
    } catch {
      throw new InternalServerErrorException('Password verification failed');
    }
    if (!isMatch) {
      throw new BadRequestException('Current password is not correct');
    }

    const newHash = await this.hashPassword(dto.newPassword);
    await this.authRepository.updatePassword(userId, newHash);
    await this.authRepository.revokeAllUserAuthSessions(userId);
    if (this.redisClient) {
      await this.redisClient.set?.(
        `token:revoked:${userId}`,
        Math.floor(Date.now() / 1000).toString(),
        'EX',
        7 * 86400,
      );
    }

    return {
      message: 'Update password successfully',
      success: true,
    };
  }

  private async issueSessionAndTokens(
    user: AuthEntity,
    rememberMe: boolean,
    clientIp?: string,
    userAgent?: string,
  ): Promise<LoginSuccessResponse> {
    const expiresIn = rememberMe
      ? JWT_REMEMBER_EXPIRES_IN
      : JWT_SESSION_EXPIRES_IN;
    const expiresInSeconds = ACCESS_TOKEN_TTL_SECONDS;
    const refreshTtlMs = rememberMe
      ? REFRESH_REMEMBER_TTL_MS
      : REFRESH_SESSION_TTL_MS;

    const rawRefreshToken = this.generateRefreshToken();
    const session = await this.authRepository.createAuthSession({
      userId: user.id,
      tokenHash: this.hashRefreshToken(rawRefreshToken),
      familyId: randomUUID(),
      rememberMe,
      clientIp: clientIp ?? null,
      userAgent: userAgent ?? null,
      expiresAt: new Date(Date.now() + refreshTtlMs),
    });

    const payload = this.buildAccessPayload(user, session.id);
    const accessToken = this.jwtService.sign(payload, { expiresIn });

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      expiresInSeconds,
      role: user.role,
      user: this.toLoginUserDto(user),
    };
  }

  async loginWithVerifiedGoogleProfile(
    profile: {
      sub: string;
      email: string;
      emailVerified: boolean;
      name?: string;
      picture?: string | null;
    },
    rememberMe = true,
    clientIp?: string,
    userAgent?: string,
  ): Promise<LoginSuccessResponse> {
    const email = (profile.email || '').trim().toLowerCase();
    if (!profile.sub || !email || !profile.emailVerified) {
      throw new UnauthorizedException(
        'Google account email is missing or not verified',
      );
    }

    let user = await this.authRepository.findByGoogleId(profile.sub);
    if (!user) {
      user = await this.authRepository.findByEmail(email);
    }

    if (user) {
      if (user.role !== 'FAMILY_REP') {
        throw new ForbiddenException(
          'Đăng nhập Google chỉ áp dụng cho cổng Khách hàng Gia đình.',
        );
      }
      if (
        user.status === 'SUSPENDED' ||
        user.status === 'LOCKED' ||
        (user.lockedUntil && new Date(user.lockedUntil) > new Date())
      ) {
        throw new ForbiddenException(
          'Your account cannot be used to sign in. Please contact support.',
        );
      }
      if (!user.googleId) {
        const provider = user.passwordHash ? 'BOTH' : 'GOOGLE';
        user = await this.authRepository.linkGoogleAccount(
          user.id,
          profile.sub,
          provider,
        );
      }
    } else {
      user = await this.authRepository.createGoogleFamilyRepWithProfile({
        email,
        googleId: profile.sub,
        fullName: (profile.name || email.split('@')[0] || 'Khách hàng').trim(),
        avatarUrl: profile.picture ?? null,
      });
    }

    return this.issueSessionAndTokens(user, rememberMe, clientIp, userAgent);
  }

  private static jwksCache: { keys: any[]; expiresAt: number } | null = null;

  private async getGoogleJwks(): Promise<any[]> {
    const now = Date.now();
    if (
      AuthServiceImpl.jwksCache &&
      AuthServiceImpl.jwksCache.expiresAt > now
    ) {
      return AuthServiceImpl.jwksCache.keys;
    }
    const resp = await fetch('https://www.googleapis.com/oauth2/v3/certs');
    if (!resp.ok) {
      throw new ServiceUnavailableException(
        'Unable to fetch Google public keys',
      );
    }
    const data = (await resp.json()) as { keys?: any[] };
    const keys = Array.isArray(data?.keys) ? data.keys : [];
    AuthServiceImpl.jwksCache = { keys, expiresAt: now + 3600 * 1000 };
    return keys;
  }

  async verifyGoogleIdToken(idToken: string): Promise<{
    sub: string;
    email: string;
    emailVerified: boolean;
    name?: string;
    picture?: string | null;
  }> {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const testSecret =
      process.env.NODE_ENV !== 'production'
        ? process.env.GOOGLE_TEST_ID_TOKEN_SECRET
        : undefined;

    if (!clientId && !testSecret) {
      throw new ServiceUnavailableException('Google OAuth is not configured');
    }

    const parts = (idToken || '').split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Invalid Google ID token format');
    }

    let header: any;
    let claims: any;
    try {
      header = JSON.parse(
        Buffer.from(parts[0], 'base64url').toString('utf8'),
      );
      claims = JSON.parse(
        Buffer.from(parts[1], 'base64url').toString('utf8'),
      );
    } catch {
      throw new UnauthorizedException('Malformed Google ID token');
    }

    const signingInput = `${parts[0]}.${parts[1]}`;
    if (testSecret && header?.alg === 'HS256') {
      const expectedSig = createHmac('sha256', testSecret)
        .update(signingInput)
        .digest();
      const actualSig = Buffer.from(parts[2], 'base64url');
      if (
        expectedSig.length !== actualSig.length ||
        !timingSafeEqual(expectedSig, actualSig)
      ) {
        throw new UnauthorizedException('Invalid test Google ID token signature');
      }
    } else {
      if (header?.alg !== 'RS256' || !header?.kid) {
        throw new UnauthorizedException('Unsupported Google ID token algorithm');
      }
      const keys = await this.getGoogleJwks();
      const jwk = keys.find((k) => k.kid === header.kid);
      if (!jwk) {
        throw new UnauthorizedException('Google signing key not found');
      }
      const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
      const verifier = createVerify('RSA-SHA256');
      verifier.update(signingInput);
      const validSig = verifier.verify(
        publicKey,
        Buffer.from(parts[2], 'base64url'),
      );
      if (!validSig) {
        throw new UnauthorizedException('Invalid Google ID token signature');
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (
      claims?.iss !== 'accounts.google.com' &&
      claims?.iss !== 'https://accounts.google.com'
    ) {
      throw new UnauthorizedException('Invalid Google token issuer');
    }
    if (clientId && claims?.aud !== clientId) {
      throw new UnauthorizedException('Google token client_id mismatch');
    }
    if (typeof claims?.exp !== 'number' || claims.exp <= nowSec) {
      throw new UnauthorizedException('Google ID token has expired');
    }
    if (claims?.email_verified !== true) {
      throw new UnauthorizedException('Google account email is not verified');
    }

    return {
      sub: String(claims.sub || ''),
      email: String(claims.email || ''),
      emailVerified: Boolean(claims.email_verified),
      name: typeof claims.name === 'string' ? claims.name : undefined,
      picture: typeof claims.picture === 'string' ? claims.picture : null,
    };
  }

  async loginWithGoogleIdToken(
    dto: GoogleTokenLoginDto,
    clientIp?: string,
    userAgent?: string,
  ): Promise<LoginSuccessResponse> {
    const profile = await this.verifyGoogleIdToken(dto.idToken);
    return this.loginWithVerifiedGoogleProfile(
      profile,
      dto.rememberMe ?? true,
      clientIp,
      userAgent,
    );
  }

  private getOAuthStateSecret(): string {
    const secret =
      process.env.OTP_HASH_SECRET || process.env.JWT_SECRET;
    if (!secret) {
      throw new InternalServerErrorException('OAuth state secret not configured');
    }
    return secret;
  }

  private signOAuthState(payload: Record<string, unknown>): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );
    const sig = createHmac('sha256', this.getOAuthStateSecret())
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  private verifyOAuthState(state: string): any {
    const [encoded, sig] = (state || '').split('.');
    if (!encoded || !sig) {
      throw new UnauthorizedException('Invalid OAuth state');
    }
    const expectedSig = createHmac('sha256', this.getOAuthStateSecret())
      .update(encoded)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid OAuth state signature');
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (typeof parsed?.exp !== 'number' || parsed.exp <= Date.now()) {
      throw new UnauthorizedException('OAuth state expired');
    }
    return parsed;
  }

  createGoogleAuthRedirect(params: {
    origin?: string;
    redirect?: string;
    rememberMe?: boolean;
  }): { url: string; stateCookieValue: string } {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const redirectUri =
      process.env.GOOGLE_CALLBACK_URL ||
      'http://localhost:4000/api/v1/auth/google/callback';
    if (!clientId) {
      throw new ServiceUnavailableException('Google OAuth is not configured');
    }
    const defaultOrigin = process.env.FRONTEND_URL || 'http://localhost:3000';
    const targetOrigin = params.origin?.trim() || defaultOrigin;
    if (!isAllowedOrigin(targetOrigin)) {
      throw new BadRequestException('Origin is not allowed');
    }
    const nonce = randomBytes(16).toString('hex');
    const statePayload = {
      nonce,
      origin: new URL(targetOrigin).origin,
      redirect: params.redirect || '/',
      rememberMe: params.rememberMe ?? true,
      exp: Date.now() + 10 * 60 * 1000,
    };
    const state = this.signOAuthState(statePayload);
    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('prompt', 'select_account');
    return { url: authUrl.toString(), stateCookieValue: nonce };
  }

  async handleGoogleOAuthCallback(params: {
    code?: string;
    state?: string;
    stateCookie?: string;
    error?: string;
    clientIp?: string;
    userAgent?: string;
  }): Promise<{
    login: LoginSuccessResponse;
    origin: string;
    redirect: string;
    rememberMe: boolean;
  }> {
    if (params.error) {
      throw new UnauthorizedException(`Google OAuth denied: ${params.error}`);
    }
    if (!params.code || !params.state || !params.stateCookie) {
      throw new UnauthorizedException('Missing OAuth code or CSRF state');
    }
    const parsedState = this.verifyOAuthState(params.state);
    if (parsedState.nonce !== params.stateCookie) {
      throw new UnauthorizedException('OAuth CSRF state mismatch');
    }

    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const redirectUri =
      process.env.GOOGLE_CALLBACK_URL ||
      'http://localhost:4000/api/v1/auth/google/callback';
    if (!clientId || !clientSecret) {
      throw new ServiceUnavailableException('Google OAuth is not configured');
    }

    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: params.code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenResp.ok) {
      throw new UnauthorizedException('Failed to exchange Google OAuth code');
    }
    const tokenJson = (await tokenResp.json()) as { id_token?: string };
    if (!tokenJson?.id_token) {
      throw new UnauthorizedException('Google token response missing id_token');
    }
    const profile = await this.verifyGoogleIdToken(tokenJson.id_token);
    const rememberMe = Boolean(parsedState.rememberMe);
    const login = await this.loginWithVerifiedGoogleProfile(
      profile,
      rememberMe,
      params.clientIp,
      params.userAgent,
    );
    const resolvedOrigin = String(parsedState.origin || 'http://localhost:3000');
    if (!isAllowedOrigin(resolvedOrigin)) {
      throw new BadRequestException('Origin is not allowed');
    }
    return {
      login,
      origin: new URL(resolvedOrigin).origin,
      redirect: String(parsedState.redirect || '/'),
      rememberMe,
    };
  }
}
