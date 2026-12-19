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
import { resolveAvatarUrl } from '../../../../shared/utils/avatar-url.util';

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
      throw new InternalServerErrorException('Mã hóa mật khẩu thất bại');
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
      throw new InternalServerErrorException('Xác thực mật khẩu thất bại');
    }
  }

  async findAll(): Promise<AuthEntity[]> {
    return this.authRepository.findAll();
  }

  async findOne(id: string): Promise<AuthEntity> {
    const user = await this.authRepository.findById(id);
    if (!user) {
      throw new BadRequestException('Không tìm thấy người dùng');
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
      throw new InternalServerErrorException('Chưa cấu hình khóa băm mã OTP');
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
        `Vui lòng đợi ${cooldownSeconds} giây trước khi yêu cầu mã OTP mới`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async registerFamilyRepresentative(
    dto: RegisterFamilyRepDto,
  ): Promise<RegisterInitiateResponse> {
    const isTermsAccepted = dto.acceptTerms;
    if (!isTermsAccepted) {
      throw new BadRequestException('Bạn phải đồng ý với điều khoản sử dụng và chính sách bảo mật');
    }

    if (dto.confirmPassword !== undefined && dto.confirmPassword !== dto.password) {
      throw new BadRequestException('Mật khẩu xác nhận không khớp với mật khẩu');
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
        'Dịch vụ hiện không khả dụng, vui lòng thử lại sau',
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
        'Phiên đăng ký đã hết hạn; vui lòng đăng ký lại',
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
        'Dịch vụ hiện không khả dụng, vui lòng thử lại sau',
      );
    }

    return {
      message: 'Gửi email thành công',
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
      throw new UnauthorizedException('Mã OTP không hợp lệ hoặc đã hết hạn');
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      throw new UnauthorizedException(
        'Đã vượt quá số lần xác thực OTP; vui lòng yêu cầu mã OTP mới',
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
      throw new UnauthorizedException('Mã OTP không hợp lệ hoặc đã hết hạn');
    }

    const payload = (challenge.payload ?? {}) as {
      fullName?: string;
      passwordHash?: string;
      homeAddress?: string;
    };
    const phone = challenge.phone?.trim() ?? '';

    if (!payload.passwordHash || !phone) {
      throw new UnauthorizedException(
        'Phiên đăng ký đã hết hạn; vui lòng đăng ký lại',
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
      avatarUrl: resolveAvatarUrl(user.avatarUrl, 'thumb'),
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
          'Tài khoản của bạn không thể dùng để đăng nhập. Vui lòng liên hệ bộ phận hỗ trợ.',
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
        'Dịch vụ xác thực hiện không khả dụng',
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
      throw new UnauthorizedException('Yêu cầu mã làm mới phiên đăng nhập');
    }

    const tokenHash = this.hashRefreshToken(rawToken);
    const existing =
      await this.authRepository.findAuthSessionByTokenHash(tokenHash);
    if (!existing) {
      throw new UnauthorizedException('Mã làm mới phiên đăng nhập không hợp lệ hoặc đã hết hạn');
    }

    if (existing.revokedAt) {
      throw new UnauthorizedException('Mã làm mới phiên đăng nhập đã bị thu hồi');
    }

    if (existing.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Mã làm mới phiên đăng nhập đã hết hạn');
    }

    const user = await this.authRepository.findById(existing.userId);
    if (!user) {
      throw new UnauthorizedException('Tài khoản người dùng không còn tồn tại');
    }

    if (user.status === 'SUSPENDED' || user.status === 'LOCKED') {
      throw new ForbiddenException('Tài khoản đã bị tạm khóa');
    }
    if (user.status === 'PENDING' && user.role !== 'DOCTOR') {
      throw new ForbiddenException('Tài khoản đang chờ kích hoạt');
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
        'Mã làm mới phiên đăng nhập đã bị thu hồi hoặc đã được dùng lại',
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
      message: 'Đăng xuất thành công',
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

    if (String(user.role).toUpperCase() === 'ADMIN') {
      this.logger.warn(
        `[forgot_password] event=admin_reset_blocked email=${email}`,
      );
      throw new ForbiddenException(
        'Tài khoản quản trị không hỗ trợ tự đặt lại mật khẩu.',
      );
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
        'Dịch vụ hiện không khả dụng, vui lòng thử lại sau',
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
      throw new UnauthorizedException('Mã OTP không hợp lệ hoặc đã hết hạn');
    }
    if (challenge.attempts >= challenge.maxAttempts) {
      this.logger.warn(`[${eventPrefix}] event=otp_max_attempts email=${email}`);
      throw new UnauthorizedException('Mã OTP không hợp lệ hoặc đã hết hạn');
    }
    if (!this.verifyOtpHash('RESET_PASSWORD', email, otp, challenge.otpHash)) {
      this.logger.warn(`[${eventPrefix}] event=otp_invalid email=${email}`);
      await this.authRepository.incrementOtpChallengeAttempts(challenge.id);
      throw new UnauthorizedException('Mã OTP không hợp lệ hoặc đã hết hạn');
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
      throw new BadRequestException('Không tìm thấy người dùng');
    }

    if (String(user.role).toUpperCase() === 'ADMIN') {
      this.logger.warn(`[reset_password] event=admin_reset_blocked email=${email}`);
      throw new ForbiddenException(
        'Tài khoản quản trị không hỗ trợ tự đặt lại mật khẩu.',
      );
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
      message: 'Cập nhật mật khẩu thành công',
      success: true,
    };
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
  ): Promise<ApiResponseMessage> {
    if (dto.oldPassword === dto.newPassword) {
      throw new BadRequestException(
        'Mật khẩu mới không được trùng với mật khẩu hiện tại',
      );
    }

    const user = await this.authRepository.findById(userId);
    if (!user) {
      throw new BadRequestException('Không tìm thấy người dùng');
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
      throw new InternalServerErrorException('Xác thực mật khẩu thất bại');
    }
    if (!isMatch) {
      throw new BadRequestException('Mật khẩu hiện tại không đúng');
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
      message: 'Cập nhật mật khẩu thành công',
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
        'Email tài khoản Google bị thiếu hoặc chưa được xác minh',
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
          'Tài khoản của bạn không thể dùng để đăng nhập. Vui lòng liên hệ bộ phận hỗ trợ.',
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
        'Không thể lấy khóa công khai của Google',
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
      throw new ServiceUnavailableException('Chưa cấu hình đăng nhập Google OAuth');
    }

    const parts = (idToken || '').split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Định dạng mã định danh Google không hợp lệ');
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
      throw new UnauthorizedException('Mã định danh Google bị sai cấu trúc');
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
        throw new UnauthorizedException('Chữ ký của mã định danh Google thử nghiệm không hợp lệ');
      }
    } else {
      if (header?.alg !== 'RS256' || !header?.kid) {
        throw new UnauthorizedException('Thuật toán của mã định danh Google không được hỗ trợ');
      }
      const keys = await this.getGoogleJwks();
      const jwk = keys.find((k) => k.kid === header.kid);
      if (!jwk) {
        throw new UnauthorizedException('Không tìm thấy khóa ký của Google');
      }
      const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
      const verifier = createVerify('RSA-SHA256');
      verifier.update(signingInput);
      const validSig = verifier.verify(
        publicKey,
        Buffer.from(parts[2], 'base64url'),
      );
      if (!validSig) {
        throw new UnauthorizedException('Chữ ký của mã định danh Google không hợp lệ');
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (
      claims?.iss !== 'accounts.google.com' &&
      claims?.iss !== 'https://accounts.google.com'
    ) {
      throw new UnauthorizedException('Đơn vị phát hành mã Google không hợp lệ');
    }
    if (clientId && claims?.aud !== clientId) {
      throw new UnauthorizedException('client_id trong mã Google không khớp');
    }
    if (typeof claims?.exp !== 'number' || claims.exp <= nowSec) {
      throw new UnauthorizedException('Mã định danh Google đã hết hạn');
    }
    if (claims?.email_verified !== true) {
      throw new UnauthorizedException('Email tài khoản Google chưa được xác minh');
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
      throw new InternalServerErrorException('Chưa cấu hình khóa bí mật cho trạng thái OAuth');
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
      throw new UnauthorizedException('Trạng thái OAuth không hợp lệ');
    }
    const expectedSig = createHmac('sha256', this.getOAuthStateSecret())
      .update(encoded)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Chữ ký trạng thái OAuth không hợp lệ');
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (typeof parsed?.exp !== 'number' || parsed.exp <= Date.now()) {
      throw new UnauthorizedException('Trạng thái OAuth đã hết hạn');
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
      throw new ServiceUnavailableException('Chưa cấu hình đăng nhập Google OAuth');
    }
    const defaultOrigin = process.env.FRONTEND_URL || 'http://localhost:3000';
    const targetOrigin = params.origin?.trim() || defaultOrigin;
    if (!isAllowedOrigin(targetOrigin)) {
      throw new BadRequestException('Nguồn truy cập không được phép');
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
      throw new UnauthorizedException(`Google từ chối đăng nhập: ${params.error}`);
    }
    if (!params.code || !params.state || !params.stateCookie) {
      throw new UnauthorizedException('Thiếu mã OAuth hoặc trạng thái CSRF');
    }
    const parsedState = this.verifyOAuthState(params.state);
    if (parsedState.nonce !== params.stateCookie) {
      throw new UnauthorizedException('Trạng thái CSRF của OAuth không khớp');
    }

    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const redirectUri =
      process.env.GOOGLE_CALLBACK_URL ||
      'http://localhost:4000/api/v1/auth/google/callback';
    if (!clientId || !clientSecret) {
      throw new ServiceUnavailableException('Chưa cấu hình đăng nhập Google OAuth');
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
      throw new UnauthorizedException('Không thể đổi mã OAuth của Google');
    }
    const tokenJson = (await tokenResp.json()) as { id_token?: string };
    if (!tokenJson?.id_token) {
      throw new UnauthorizedException('Phản hồi mã Google thiếu id_token');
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
      throw new BadRequestException('Nguồn truy cập không được phép');
    }
    return {
      login,
      origin: new URL(resolvedOrigin).origin,
      redirect: String(parsedState.redirect || '/'),
      rememberMe,
    };
  }
}
