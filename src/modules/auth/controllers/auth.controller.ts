import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { AllowOnboarding } from '../../../core/auth/allow-onboarding.decorator';
import { ApiStandardResponse } from '../../../core/decorators/api-standard-response.decorator';
import { ResponseMessage } from '../../../core/decorators/response-message.decorator';
import {
  RegisterInitiateDataDto,
  LoginDataDto,
} from '../dtos/auth-responses.dto';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';

import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { RegisterFamilyRepDto } from '../dtos/register-family-rep.dto';
import { VerifyEmailOtpDto } from '../dtos/verify-email-otp.dto';
import { ResendEmailOtpDto } from '../dtos/resend-email-otp.dto';
import { LoginDto } from '../dtos/login.dto';
import { RefreshTokenDto } from '../dtos/refresh-token.dto';
import { LogoutDto } from '../dtos/logout.dto';
import { ForgotPasswordDto } from '../dtos/forgot-password.dto';
import { ResetPasswordDto } from '../dtos/reset-password.dto';
import { ChangePasswordDto } from '../dtos/change-password.dto';
import { GoogleTokenLoginDto } from '../dtos/google-token-login.dto';
import { AUTH_SERVICE_TOKEN } from '../services/interfaces/auth.service.interface';
import type { IAuthService } from '../services/interfaces/auth.service.interface';

@ApiTags('Auth')
@Controller('api/v1/auth')
export class AuthController {
  constructor(
    @Inject(AUTH_SERVICE_TOKEN)
    private readonly authService: IAuthService,
  ) {}

  private setRefreshCookie(res: Response | undefined, refreshToken: string | undefined, rememberMe?: boolean) {
    if (!res?.cookie || !refreshToken) return;
    res.cookie('famidoc_refresh_token', refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/api/v1/auth',
      ...(rememberMe ? { maxAge: 30 * 24 * 60 * 60 * 1000 } : {}),
    });
  }

  @Post('register-representative')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Đăng ký tài khoản Người đại diện gia đình (Family Representative)',
  })
  @ApiBody({ type: RegisterFamilyRepDto })
  @ApiStandardResponse({
    type: RegisterInitiateDataDto,
    status: 201,
    description: 'Khởi tạo đăng ký thành công, gửi mã OTP đến email',
  })
  async registerFamilyRepresentative(@Body() dto: RegisterFamilyRepDto) {
    return this.authService.registerFamilyRepresentative(dto);
  }

  @Post('verify-email-otp')
  @ApiOperation({ summary: 'Xác thực OTP đăng ký tài khoản qua email' })
  @ApiBody({ type: VerifyEmailOtpDto })
  @ApiResponse({
    status: 201,
    description: 'Xác thực OTP thành công, tài khoản đã được kích hoạt',
  })
  @ApiResponse({ status: 401, description: 'OTP không hợp lệ hoặc đã hết hạn' })
  async verifyEmailOtp(@Body() dto: VerifyEmailOtpDto) {
    const { passwordHash: _hash, ...user } =
      await this.authService.verifyEmailOtp(dto);
    return user;
  }

  @Post('resend-email-otp')
  @ApiOperation({ summary: 'Gửi lại OTP qua email (có cooldown 60s)' })
  @ApiBody({ type: ResendEmailOtpDto })
  @ApiResponse({ status: 201, description: 'Đã gửi lại mã OTP thành công' })
  @ApiResponse({
    status: 429,
    description: 'Vui lòng chờ hết thời gian giãn cách trước khi gửi lại',
  })
  resendEmailOtp(@Body() dto: ResendEmailOtpDto) {
    return this.authService.resendEmailOtp(dto);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đăng nhập hệ thống (Email và mật khẩu)' })
  @ApiBody({ type: LoginDto })
  @ResponseMessage('Đăng nhập thành công')
  @ApiStandardResponse({
    type: LoginDataDto,
    status: HttpStatus.OK,
    description: 'Đăng nhập thành công, trả về JWT Access Token',
  })
  @ApiResponse({ status: 401, description: 'Sai tên đăng nhập hoặc mật khẩu' })
  async login(
    @Body() dto: LoginDto,
    @Req() req: any,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const result = await this.authService.login(
      dto,
      req?.ip,
      req?.headers?.['user-agent'],
    );
    this.setRefreshCookie(res, result.refreshToken, dto.rememberMe);
    return result;
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Gia hạn cặp Access/Refresh Token từ PostgreSQL' })
  @ApiBody({ type: RefreshTokenDto })
  @ResponseMessage('Gia hạn phiên đăng nhập thành công')
  @ApiStandardResponse({
    type: LoginDataDto,
    status: HttpStatus.OK,
    description: 'Cấp mới cặp Access Token & Refresh Token',
  })
  @ApiResponse({
    status: 401,
    description: 'Refresh token không hợp lệ hoặc đã thu hồi',
  })
  async refresh(
    @Body() dto: RefreshTokenDto,
    @Req() req: any,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const result = await this.authService.refresh(
      dto,
      req?.ip,
      req?.headers?.['user-agent'],
    );
    this.setRefreshCookie(res, result.refreshToken, true);
    return result;
  }

  @UseGuards(JwtAuthGuard)
  @AllowOnboarding()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Đăng xuất và thu hồi Access Token' })
  @ApiResponse({ status: 200, description: 'Đăng xuất thành công' })
  @ApiResponse({
    status: 204,
    description: 'Đăng xuất thành công (No Content)',
  })
  @ApiResponse({
    status: 401,
    description: 'Chưa xác thực hoặc token không hợp lệ',
  })
  async logout(
    @Req() req: any,
    @Body() dto?: LogoutDto,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const authHeader = req?.headers?.authorization || '';
    const result = await this.authService.logout(
      req?.user?.id,
      authHeader,
      dto?.refreshToken,
    );
    res?.clearCookie?.('famidoc_refresh_token', { path: '/api/v1/auth' });
    return result;
  }

  @Post('forgot-password')
  @ApiOperation({ summary: 'Yêu cầu OTP đặt lại mật khẩu' })
  @ApiBody({ type: ForgotPasswordDto })
  @ApiResponse({
    status: 201,
    description: 'Đã gửi OTP khôi phục mật khẩu nếu email tồn tại',
  })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.requestForgotPassword(dto);
  }

  @Post('verify-reset-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Xác thực mã OTP đặt lại mật khẩu trước khi nhập mật khẩu mới' })
  @ApiBody({ type: VerifyEmailOtpDto })
  @ApiResponse({ status: 200, description: 'Mã OTP hợp lệ' })
  @ApiResponse({ status: 401, description: 'OTP không hợp lệ hoặc đã hết hạn' })
  verifyResetOtp(@Body() dto: VerifyEmailOtpDto) {
    return this.authService.verifyResetOtp(dto);
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đặt lại mật khẩu mới bằng OTP' })
  @ApiBody({ type: ResetPasswordDto })
  @ApiResponse({ status: 200, description: 'Đặt lại mật khẩu thành công' })
  @ApiResponse({
    status: 400,
    description: 'Dữ liệu không hợp lệ hoặc không tìm thấy người dùng',
  })
  @ApiResponse({ status: 401, description: 'OTP không hợp lệ hoặc đã hết hạn' })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  @UseGuards(JwtAuthGuard)
  @AllowOnboarding()
  @Patch('change-password')
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Đổi mật khẩu cho người dùng hiện tại' })
  @ApiBody({ type: ChangePasswordDto })
  @ApiResponse({ status: 200, description: 'Đổi mật khẩu thành công' })
  @ApiResponse({
    status: 400,
    description: 'Mật khẩu hiện tại không đúng hoặc trùng mật khẩu cũ',
  })
  @ApiResponse({ status: 401, description: 'Chưa xác thực' })
  changePassword(@Req() req: any, @Body() dto: ChangePasswordDto) {
    return this.authService.changePassword(req?.user?.id, dto);
  }

  @Post('google/token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đăng nhập bằng Google ID Token (Google Identity Services)' })
  @ApiBody({ type: GoogleTokenLoginDto })
  @ResponseMessage('Đăng nhập Google thành công')
  @ApiStandardResponse({
    type: LoginDataDto,
    status: HttpStatus.OK,
    description: 'Xác thực Google ID Token thành công, trả về JWT Access Token',
  })
  async googleTokenLogin(
    @Body() dto: GoogleTokenLoginDto,
    @Req() req: any,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const result = await this.authService.loginWithGoogleIdToken(
      dto,
      req?.ip,
      req?.headers?.['user-agent'],
    );
    this.setRefreshCookie(res, result.refreshToken, dto.rememberMe ?? true);
    return result;
  }

  @Get('google')
  @ApiOperation({ summary: 'Khởi tạo luồng Google OAuth Authorization Code' })
  googleAuthStart(
    @Query('origin') origin?: string,
    @Query('redirect') redirect?: string,
    @Query('rememberMe') rememberMe?: string,
    @Res() res?: Response,
  ) {
    const { url, stateCookieValue } = this.authService.createGoogleAuthRedirect({
      origin,
      redirect,
      rememberMe: rememberMe !== 'false',
    });
    res?.cookie?.('famidoc_oauth_state', stateCookieValue, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/api/v1/auth/google',
      maxAge: 10 * 60 * 1000,
    });
    return res?.redirect(url);
  }

  @Get('google/callback')
  @ApiOperation({ summary: 'Callback nhận Authorization Code từ Google OAuth' })
  async googleAuthCallback(
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
    @Req() req?: any,
    @Res() res?: Response,
  ) {
    const cookieHeader = String(req?.headers?.cookie || '');
    const stateMatch = cookieHeader.match(/(?:^|;\s*)famidoc_oauth_state=([^;]+)/);
    const stateCookie = stateMatch ? decodeURIComponent(stateMatch[1]) : undefined;

    const { login, origin, redirect, rememberMe } =
      await this.authService.handleGoogleOAuthCallback({
        code,
        state,
        stateCookie,
        error,
        clientIp: req?.ip,
        userAgent: req?.headers?.['user-agent'],
      });

    res?.clearCookie?.('famidoc_oauth_state', { path: '/api/v1/auth/google' });
    this.setRefreshCookie(res, login.refreshToken, rememberMe);

    const callbackUrl = new URL('/auth/google/callback', origin);
    const fragment = new URLSearchParams({
      accessToken: login.accessToken,
      refreshToken: login.refreshToken || '',
      role: login.role,
      user: JSON.stringify(login.user),
      redirect,
    });
    callbackUrl.hash = fragment.toString();
    return res?.redirect(callbackUrl.toString());
  }
}
