import { ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { ValidationException } from '../../../core/exceptions/api.exception';
import { validate } from 'class-validator';
import {
  ReportDoctorIncidentDto,
  UpdateDoctorAvailabilityDto,
} from '../dtos/report-doctor-incident.dto';
import {
  DoctorHandoverDecisionDto,
  EscalateIncidentDto,
  FamilyIncidentChoiceDto,
  FamilyReplacementDecisionDto,
  ProposeReplacementDoctorDto,
} from '../dtos/doctor-continuity-decision.dto';
import {
  DOCTOR_INCIDENT_STATUSES,
  ListDoctorIncidentsQueryDto,
} from '../dtos/list-doctor-incidents-query.dto';
import {
  CreateRefundRequestDto,
  RejectEscrowContractDto,
  ReplaceDoctorWithCreditDto,
} from '../dtos/create-medical-contract.dto';
import { CreatePatientDto } from '../../patients/dtos/create-patient.dto';

const VALID_UUID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const VALID_HASH =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

describe('Doctor continuity DTO validations', () => {
  it('chấp nhận ReportDoctorIncidentDto hợp lệ và từ chối reasonDetail quá ngắn', async () => {
    const validDto = plainToInstance(ReportDoctorIncidentDto, {
      doctorId: VALID_UUID,
      reasonCategory: 'ILLNESS',
      reasonDetail: 'Bác sĩ bị ốm nặng phải nhập viện điều trị nội trú',
      slaHours: 48,
    });
    expect(await validate(validDto)).toHaveLength(0);

    const invalidDto = plainToInstance(ReportDoctorIncidentDto, {
      reasonCategory: 'INVALID_REASON',
      reasonDetail: 'ngắn',
    });
    const errors = await validate(invalidDto);
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });

  it('kiểm tra điều kiện bắt buộc note khi REJECT trên DoctorHandoverDecisionDto', async () => {
    const acceptDto = plainToInstance(DoctorHandoverDecisionDto, {
      decision: 'ACCEPT',
    });
    expect(await validate(acceptDto)).toHaveLength(0);

    const rejectMissingNote = plainToInstance(DoctorHandoverDecisionDto, {
      decision: 'REJECT',
    });
    expect((await validate(rejectMissingNote)).length).toBeGreaterThan(0);

    const rejectWithNote = plainToInstance(DoctorHandoverDecisionDto, {
      decision: 'REJECT',
      note: 'Không phù hợp chuyên khoa điều trị bệnh nền của hộ gia đình',
    });
    expect(await validate(rejectWithNote)).toHaveLength(0);
  });

  it('kiểm tra termsHash khi APPROVE và reason khi REJECT trên FamilyReplacementDecisionDto', async () => {
    const approveValid = plainToInstance(FamilyReplacementDecisionDto, {
      decision: 'APPROVE',
      termsHash: VALID_HASH,
    });
    expect(await validate(approveValid)).toHaveLength(0);

    const approveBadHash = plainToInstance(FamilyReplacementDecisionDto, {
      decision: 'APPROVE',
      termsHash: 'not-a-hash',
    });
    expect((await validate(approveBadHash)).length).toBeGreaterThan(0);

    const rejectValid = plainToInstance(FamilyReplacementDecisionDto, {
      decision: 'REJECT',
      reason: 'Gia đình muốn chọn bác sĩ khác có kinh nghiệm lão khoa',
      rejectAction: 'WAIT_ANOTHER',
    });
    expect(await validate(rejectValid)).toHaveLength(0);
  });

  it('family-decision: REJECT thiếu rejectAction hoặc TERMINATE thiếu lý do -> 422', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      exceptionFactory: (errors) =>
        new ValidationException(
          errors.map((error) => ({
            name: error.property,
            message: Object.values(error.constraints ?? {}).join(' '),
          })) as any,
        ),
    });
    const run = (body: Record<string, unknown>) =>
      pipe.transform(body, {
        type: 'body',
        metatype: FamilyReplacementDecisionDto,
      });

    await expect(run({ decision: 'REJECT' })).rejects.toMatchObject({
      status: 422,
    });
    await expect(
      run({ decision: 'REJECT', rejectAction: 'TERMINATE' }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      run({ decision: 'REJECT', rejectAction: 'TERMINATE', reason: 'ngắn' }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      run({ decision: 'REJECT', requestAnotherDoctor: true }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      run({ decision: 'REJECT', rejectAction: 'WAIT_ANOTHER' }),
    ).resolves.toBeDefined();
  });

  it('kiểm tra ProposeReplacementDoctorDto, EscalateIncidentDto, UpdateDoctorAvailabilityDto và ListDoctorIncidentsQueryDto', async () => {
    expect(
      await validate(
        plainToInstance(ProposeReplacementDoctorDto, { doctorId: VALID_UUID }),
      ),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(EscalateIncidentDto, {
          reason: 'Cơ sở y tế hiện không còn bác sĩ nào còn slot trống',
        }),
      ),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(UpdateDoctorAvailabilityDto, {
          acceptingNewContracts: true,
        }),
      ),
    ).toHaveLength(0);

    const query = plainToInstance(ListDoctorIncidentsQueryDto, {
      status: 'OPEN',
      overdueOnly: 'true',
      page: '2',
      limit: '10',
    });
    expect(await validate(query)).toHaveLength(0);
    expect(query.overdueOnly).toBe(true);
    expect(query.page).toBe(2);
  });

  it('chặn các lỗ hổng validation: non-string reason khi APPROVE, contractIds rỗng, page quá lớn, và cho phép note ngắn khi ACCEPT', async () => {
    const acceptShortNote = plainToInstance(DoctorHandoverDecisionDto, {
      decision: 'ACCEPT',
      note: 'OK',
    });
    expect(await validate(acceptShortNote)).toHaveLength(0);

    const approveNonStringReason = plainToInstance(
      FamilyReplacementDecisionDto,
      {
        decision: 'APPROVE',
        termsHash: VALID_HASH.toUpperCase(),
        reason: 12345 as any,
      },
    );
    expect((await validate(approveNonStringReason)).length).toBeGreaterThan(0);

    const approveUpperHash = plainToInstance(FamilyReplacementDecisionDto, {
      decision: 'APPROVE',
      termsHash: VALID_HASH.toUpperCase(),
      reason: 'Đồng ý bàn giao',
    });
    expect(await validate(approveUpperHash)).toHaveLength(0);
    expect(approveUpperHash.termsHash).toBe(VALID_HASH);

    const emptyContracts = plainToInstance(ReportDoctorIncidentDto, {
      reasonCategory: 'ILLNESS',
      reasonDetail: 'Bác sĩ bị ốm nặng phải nhập viện điều trị nội trú',
      contractIds: [],
    });
    expect((await validate(emptyContracts)).length).toBeGreaterThan(0);

    const hugePage = plainToInstance(ListDoctorIncidentsQueryDto, {
      page: '200000000',
    });
    expect((await validate(hugePage)).length).toBeGreaterThan(0);

    expect(
      (
        await validate(
          plainToInstance(RejectEscrowContractDto, { reason: 123 as any }),
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await validate(
          plainToInstance(ReplaceDoctorWithCreditDto, { doctorId: 'bad-id' }),
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await validate(
          plainToInstance(CreateRefundRequestDto, {
            bankName: '   ',
            accountNumber: '12',
            accountHolder: 'A',
          }),
        )
      ).length,
    ).toBeGreaterThan(0);

    const longChronicPatient = plainToInstance(CreatePatientDto, {
      fullName: '   ',
      relationshipToHead: 'CON',
      chronicDiseases: 'A'.repeat(160),
      bloodType: '123!',
    });
    const patientErrors = await validate(longChronicPatient);
    expect(patientErrors.map((e) => e.property)).toEqual(
      expect.arrayContaining(['fullName', 'chronicDiseases', 'bloodType']),
    );
  });

  it('bao gồm AWAITING_FAMILY_CHOICE trong DOCTOR_INCIDENT_STATUSES và validate FamilyIncidentChoiceDto', async () => {
    expect(DOCTOR_INCIDENT_STATUSES).toContain('AWAITING_FAMILY_CHOICE');

    const query = plainToInstance(ListDoctorIncidentsQueryDto, {
      status: 'AWAITING_FAMILY_CHOICE',
    });
    expect(await validate(query)).toHaveLength(0);

    const waitDto = plainToInstance(FamilyIncidentChoiceDto, {
      choice: 'WAIT_FACILITY',
    });
    expect(await validate(waitDto)).toHaveLength(0);

    const terminateMissingReason = plainToInstance(FamilyIncidentChoiceDto, {
      choice: 'TERMINATE',
    });
    expect((await validate(terminateMissingReason)).length).toBeGreaterThan(0);

    const terminateShortReason = plainToInstance(FamilyIncidentChoiceDto, {
      choice: 'TERMINATE',
      reason: 'ngắn',
    });
    expect((await validate(terminateShortReason)).length).toBeGreaterThan(0);

    const terminateValid = plainToInstance(FamilyIncidentChoiceDto, {
      choice: 'TERMINATE',
      reason: 'Gia đình không muốn tiếp tục chờ bác sĩ thay thế nữa',
    });
    expect(await validate(terminateValid)).toHaveLength(0);

    const invalidChoice = plainToInstance(FamilyIncidentChoiceDto, {
      choice: 'UNKNOWN',
    });
    expect((await validate(invalidChoice)).length).toBeGreaterThan(0);
  });
});
