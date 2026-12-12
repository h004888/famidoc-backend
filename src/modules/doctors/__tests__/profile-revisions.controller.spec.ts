import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { ValidationIssue } from '../../../core/constants/error-codes.constant';
import { ValidationException } from '../../../core/exceptions/api.exception';
import { StandardApiResponseFilter } from '../../../core/filters/standard-api-response.filter';
import { TransformResponseInterceptor } from '../../../core/interceptors/transform-response.interceptor';
import {
  AdminRevisionsController,
  DoctorRevisionsController,
  FacilityDoctorRevisionsController,
  FacilityRevisionsController,
  RevisionFilesController,
} from '../controllers/profile-revisions.controller';
import { ProfileRevisionService } from '../services/profile-revision.service';

const ID = '11111111-1111-4111-8111-111111111111';

describe('Profile revision endpoints (HTTP)', () => {
  let app: INestApplication;
  const service = {
    submitDoctor: jest.fn().mockResolvedValue({ id: ID }),
    submitFacility: jest.fn().mockResolvedValue({ id: ID }),
    getCurrent: jest.fn().mockResolvedValue(null),
    cancel: jest.fn().mockResolvedValue({ id: ID }),
    listForFacility: jest.fn().mockResolvedValue({ items: [], meta: {} }),
    listForAdmin: jest.fn().mockResolvedValue({ items: [], meta: {} }),
    getForAdmin: jest.fn().mockResolvedValue({ id: ID }),
    reviewByFacility: jest.fn().mockResolvedValue({ id: ID }),
    reviewByAdmin: jest.fn().mockResolvedValue({ id: ID }),
    getFile: jest.fn().mockResolvedValue({
      bytes: Buffer.from('%PDF-1.4'),
      contentType: 'application/pdf',
    }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        DoctorRevisionsController,
        FacilityRevisionsController,
        FacilityDoctorRevisionsController,
        AdminRevisionsController,
        RevisionFilesController,
      ],
      providers: [{ provide: ProfileRevisionService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();
          req.user = { id: 'u1', role: req.headers['x-role'] };
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
        exceptionFactory: (errors) =>
          new ValidationException(
            errors.map((e) => ({
              field: e.property,
              issue: ValidationIssue.INVALID_FORMAT,
              message: Object.values(e.constraints ?? {}).join(' '),
            })),
          ),
      }),
    );
    app.useGlobalInterceptors(new TransformResponseInterceptor());
    app.useGlobalFilters(new StandardApiResponseFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('phân quyền theo vai trò', async () => {
    await http()
      .get('/api/v1/doctors/me/profile-revisions/current')
      .set('x-role', 'FAMILY_REP')
      .expect(403);
    await http()
      .get('/api/v1/admin/profile-revisions')
      .set('x-role', 'DOCTOR')
      .expect(403);
    await http()
      .get('/api/v1/facilities/me/doctor-profile-revisions')
      .set('x-role', 'DOCTOR')
      .expect(403);
  });

  it('trả envelope chuẩn cho bản hiện tại', async () => {
    const res = await http()
      .get('/api/v1/doctors/me/profile-revisions/current')
      .set('x-role', 'DOCTOR')
      .expect(200);
    expect(res.body).toMatchObject({ success: true, data: null });
  });

  it('422 tiếng Việt khi bác sĩ gửi hạng lâm sàng hoặc CSYT gửi hạng cơ sở', async () => {
    for (const [path, role, field] of [
      ['/api/v1/doctors/me/profile-revisions', 'DOCTOR', 'clinicalTier'],
      [
        '/api/v1/facilities/me/profile-revisions',
        'HEALTHCARE_FACILITY',
        'facilityTier',
      ],
    ]) {
      const res = await http()
        .post(path)
        .set('x-role', role)
        .send({ [field]: 'SENIOR' })
        .expect(422);
      expect(res.body.error.invalidParams[0].field).toBe(field);
      expect(res.body.error.invalidParams[0].message).not.toContain(
        'should not exist',
      );
    }
    expect(service.submitDoctor).not.toHaveBeenCalled();
    expect(service.submitFacility).not.toHaveBeenCalled();
  });

  it('nhận multipart của bác sĩ và chuyển tệp vào service', async () => {
    await http()
      .post('/api/v1/doctors/me/profile-revisions')
      .set('x-role', 'DOCTOR')
      .field('academicTitle', 'BS.CKII')
      .attach('cchnFiles', Buffer.from('%PDF-1.4'), 'cchn.pdf')
      .expect(201);
    const [, dto, files] = service.submitDoctor.mock.calls[0];
    expect(dto.academicTitle).toBe('BS.CKII');
    expect(files.cchnFiles).toHaveLength(1);
  });

  it('duyệt, rút, liệt kê và xem tệp', async () => {
    await http()
      .post(`/api/v1/facilities/me/doctor-profile-revisions/${ID}/review`)
      .set('x-role', 'HEALTHCARE_FACILITY')
      .send({ approved: true })
      .expect(200);
    await http()
      .post(`/api/v1/admin/profile-revisions/${ID}/review`)
      .set('x-role', 'ADMIN')
      .send({ approved: false, rejectionReason: 'Thiếu dấu' })
      .expect(200);
    await http()
      .post(`/api/v1/facilities/me/profile-revisions/${ID}/cancel`)
      .set('x-role', 'HEALTHCARE_FACILITY')
      .expect(200);
    await http()
      .get('/api/v1/admin/profile-revisions?subjectType=DOCTOR&page=2')
      .set('x-role', 'ADMIN')
      .expect(200);
    expect(service.listForAdmin).toHaveBeenCalledWith(
      expect.objectContaining({ subjectType: 'DOCTOR', page: 2 }),
    );
    const file = await http()
      .get(`/api/v1/profile-revisions/${ID}/files/f1`)
      .set('x-role', 'ADMIN')
      .expect(200);
    expect(file.headers['content-type']).toContain('application/pdf');
  });
});
