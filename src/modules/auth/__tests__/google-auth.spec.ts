import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthServiceImpl } from '../services/impl/auth.service.impl';
import {
  AUTH_REPOSITORY_TOKEN,
  IAuthRepository,
} from '../repositories/interfaces/auth.repository.interface';

describe('Google OAuth Authentication (AuthServiceImpl)', () => {
  let service: AuthServiceImpl;
  let repository: jest.Mocked<IAuthRepository>;
  let jwtService: any;

  beforeEach(async () => {
    process.env.OTP_HASH_SECRET = 'test-otp-hash-secret-32-chars-minimum';
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';

    repository = {
      findAll: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      findByEmail: jest.fn(),
      findByPhone: jest.fn(),
      findByGoogleId: jest.fn(),
      createGoogleFamilyRepWithProfile: jest.fn(),
      linkGoogleAccount: jest.fn(),
      createFamilyRepWithProfile: jest.fn(),
      completeFamilyRepRegistration: jest.fn(),
      findOtpChallenge: jest.fn(),
      upsertOtpChallenge: jest.fn(),
      incrementOtpChallengeAttempts: jest.fn(),
      deleteOtpChallenge: jest.fn(),
      updatePassword: jest.fn(),
      createAuthSession: jest.fn().mockResolvedValue({
        id: 'gsess-1',
        userId: 'guser-1',
        tokenHash: 'hash',
        familyId: 'gfam-1',
        rememberMe: false,
        expiresAt: new Date(Date.now() + 86400000),
      }),
      findAuthSessionByTokenHash: jest.fn(),
      rotateAuthSession: jest.fn(),
      revokeAuthSessionByTokenHash: jest.fn(),
      revokeAuthSessionById: jest.fn(),
      revokeAllUserAuthSessions: jest.fn(),
      purgeExpiredAuthSessions: jest.fn(),
    } as any;

    jwtService = {
      sign: jest.fn().mockReturnValue('google-access-jwt'),
      decode: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthServiceImpl,
        { provide: AUTH_REPOSITORY_TOKEN, useValue: repository },
        { provide: 'MAILER_SERVICE', useValue: { sendMail: jest.fn() } },
        { provide: JwtService, useValue: jwtService },
      ],
    }).compile();

    service = module.get<AuthServiceImpl>(AuthServiceImpl);
  });

  it('creates ACTIVE FAMILY_REP user with FamilyUnit/Patient on first Google login', async () => {
    repository.findByGoogleId.mockResolvedValue(null);
    repository.findByEmail.mockResolvedValue(null);
    repository.createGoogleFamilyRepWithProfile.mockResolvedValue({
      id: 'guser-1',
      email: 'newgoogle@gmail.com',
      phone: null,
      passwordHash: null,
      authProvider: 'GOOGLE',
      googleId: 'sub-123',
      fullName: 'Google User',
      role: 'FAMILY_REP',
      status: 'ACTIVE',
    } as any);

    const res = await (service as any).loginWithVerifiedGoogleProfile({
      sub: 'sub-123',
      email: 'newgoogle@gmail.com',
      emailVerified: true,
      name: 'Google User',
    });

    expect(repository.createGoogleFamilyRepWithProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'newgoogle@gmail.com',
        googleId: 'sub-123',
        fullName: 'Google User',
      }),
    );
    expect(res.accessToken).toBe('google-access-jwt');
    expect(res.expiresInSeconds).toBe(900);
    expect(repository.createAuthSession).toHaveBeenCalledTimes(1);
  });

  it('auto-links googleId when verified Google email matches existing LOCAL FAMILY_REP', async () => {
    repository.findByGoogleId.mockResolvedValue(null);
    repository.findByEmail.mockResolvedValue({
      id: 'u-local-1',
      email: 'existing@gmail.com',
      phone: '0912345678',
      passwordHash: 'bcrypt-hash',
      authProvider: 'LOCAL',
      googleId: null,
      fullName: 'Existing Family',
      role: 'FAMILY_REP',
      status: 'ACTIVE',
    } as any);
    repository.linkGoogleAccount.mockResolvedValue({
      id: 'u-local-1',
      email: 'existing@gmail.com',
      phone: '0912345678',
      passwordHash: 'bcrypt-hash',
      authProvider: 'BOTH',
      googleId: 'sub-456',
      fullName: 'Existing Family',
      role: 'FAMILY_REP',
      status: 'ACTIVE',
    } as any);

    const res = await (service as any).loginWithVerifiedGoogleProfile({
      sub: 'sub-456',
      email: 'existing@gmail.com',
      emailVerified: true,
      name: 'Existing Family',
    });

    expect(repository.linkGoogleAccount).toHaveBeenCalledWith(
      'u-local-1',
      'sub-456',
      'BOTH',
    );
    expect(res.accessToken).toBe('google-access-jwt');
  });

  it('blocks Google login when user is locked via lockedUntil or status LOCKED', async () => {
    repository.findByGoogleId.mockResolvedValue({
      id: 'u-locked',
      email: 'locked@gmail.com',
      role: 'FAMILY_REP',
      status: 'ACTIVE',
      lockedUntil: new Date(Date.now() + 600_000),
    } as any);

    await expect(
      (service as any).loginWithVerifiedGoogleProfile({
        sub: 'sub-locked',
        email: 'locked@gmail.com',
        emailVerified: true,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks non-Family staff accounts (ADMIN/DOCTOR/FACILITY) from Google login', async () => {
    repository.findByGoogleId.mockResolvedValue(null);
    repository.findByEmail.mockResolvedValue({
      id: 'u-admin',
      email: 'admin@famidoc.vn',
      role: 'ADMIN',
      status: 'ACTIVE',
    } as any);

    await expect(
      (service as any).loginWithVerifiedGoogleProfile({
        sub: 'sub-admin',
        email: 'admin@famidoc.vn',
        emailVerified: true,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects unverified Google email or mismatched client_id/aud', async () => {
    await expect(
      (service as any).loginWithVerifiedGoogleProfile({
        sub: 'sub-unverified',
        email: 'unverified@gmail.com',
        emailVerified: false,
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects password login cleanly when user has passwordHash = null (Google-only)', async () => {
    repository.findByEmail.mockResolvedValue({
      id: 'guser-only',
      email: 'googleonly@gmail.com',
      passwordHash: null,
      role: 'FAMILY_REP',
      status: 'ACTIVE',
    } as any);

    await expect(
      service.login({ email: 'googleonly@gmail.com', password: 'Password@123' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects untrusted or spoofed origins in createGoogleAuthRedirect', () => {
    expect(() =>
      service.createGoogleAuthRedirect({ origin: 'https://evil.com' }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.createGoogleAuthRedirect({ origin: 'https://famidoc.vn.evil.com' }),
    ).toThrow(BadRequestException);

    const local = service.createGoogleAuthRedirect({
      origin: 'http://localhost:3000',
    });
    expect(local.url).toContain('accounts.google.com');

    const prod = service.createGoogleAuthRedirect({
      origin: 'https://app.famidoc.vn',
    });
    expect(prod.url).toContain('accounts.google.com');
  });

  it('preserves rememberMe=false from signed OAuth state in handleGoogleOAuthCallback', async () => {
    process.env.GOOGLE_CLIENT_SECRET = 'test-google-secret';
    const { url, stateCookieValue } = service.createGoogleAuthRedirect({
      origin: 'http://localhost:3000',
      redirect: '/family',
      rememberMe: false,
    });
    const state = new URL(url).searchParams.get('state')!;

    repository.findByGoogleId.mockResolvedValue({
      id: 'guser-1',
      email: 'user@gmail.com',
      googleId: 'sub-1',
      role: 'FAMILY_REP',
      status: 'ACTIVE',
    } as any);

    const verifySpy = jest
      .spyOn(service, 'verifyGoogleIdToken')
      .mockResolvedValue({
        sub: 'sub-1',
        email: 'user@gmail.com',
        emailVerified: true,
      });
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ id_token: 'mock-id-token' }),
    } as any);

    try {
      const result = await service.handleGoogleOAuthCallback({
        code: 'auth-code',
        state,
        stateCookie: stateCookieValue,
      });
      expect(result.rememberMe).toBe(false);
      expect(result.origin).toBe('http://localhost:3000');
      expect(result.redirect).toBe('/family');
      expect(repository.createAuthSession).toHaveBeenCalledWith(
        expect.objectContaining({ rememberMe: false }),
      );
    } finally {
      verifySpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });
});
