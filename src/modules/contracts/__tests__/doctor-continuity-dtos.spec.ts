import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ReportDoctorIncidentDto,
  UpdateDoctorAvailabilityDto,
} from '../dtos/report-doctor-incident.dto';
import {
  DoctorHandoverDecisionDto,
  EscalateIncidentDto,
  FamilyReplacementDecisionDto,
  ProposeReplacementDoctorDto,
} from '../dtos/doctor-continuity-decision.dto';
import { ListDoctorIncidentsQueryDto } from '../dtos/list-doctor-incidents-query.dto';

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
      requestAnotherDoctor: true,
    });
    expect(await validate(rejectValid)).toHaveLength(0);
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
});
