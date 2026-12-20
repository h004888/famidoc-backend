import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  DoctorGroupSurchargesDto,
  FacilityTierSurchargesDto,
  PublishPricingPolicyDto,
} from '../pricing-policy.dto';

const MSG = {
  NOT_INT: 'Phụ thu phải là số nguyên.',
  MIN: 'Phụ thu không được nhỏ hơn 0 đ.',
  MAX: 'Phụ thu không được vượt quá 50.000.000 đ.',
  STEP: 'Phụ thu phải là bội số của 1.000 đ.',
  BASE: 'Dòng mức cơ bản phải bằng 0 đ.',
  NOTE: 'Ghi chú tối đa 500 ký tự.',
};

const baseZero = { homeVisitVnd: 0, videoVnd: 0 };

function validPayload(): PublishPricingPolicyDto {
  return {
    facilityTierSurcharges: {
      STANDARD_CLINIC: { ...baseZero },
      PREMIUM_PRIVATE: { homeVisitVnd: 50_000, videoVnd: 20_000 },
      PROVINCIAL: { homeVisitVnd: 100_000, videoVnd: 30_000 },
      CENTRAL: { homeVisitVnd: 200_000, videoVnd: 60_000 },
    },
    doctorGroupSurcharges: {
      BASIC: { ...baseZero },
      GROUP_1: { homeVisitVnd: 15_000, videoVnd: 10_000 },
      GROUP_2: { homeVisitVnd: 30_000, videoVnd: 20_000 },
      GROUP_3: { homeVisitVnd: 50_000, videoVnd: 40_000 },
    },
  } as unknown as PublishPricingPolicyDto;
}

function errorsFor(mutate: (dto: PublishPricingPolicyDto) => void) {
  const dto = validPayload();
  mutate(dto);
  const instance = plainToInstance(PublishPricingPolicyDto, dto, {
    exposeDefaultValues: true,
  });
  return validate(instance, { whitelist: true, forbidNonWhitelisted: false });
}

function messagesOf(errors: Awaited<ReturnType<typeof validate>>): string[] {
  const out: string[] = [];
  for (const err of errors) {
    if (err.constraints) out.push(...Object.values(err.constraints));
    if (err.children) out.push(...messagesOf(err.children));
  }
  return out;
}

describe('PublishPricingPolicyDto validation', () => {
  it('(a) chấp nhận payload hợp lệ: base = 0, còn lại bội số 1.000', async () => {
    const errors = await errorsFor(() => undefined);
    expect(errors).toHaveLength(0);
  });

  it('(b) từ chối 1.234 đ — không phải bội số 1.000', async () => {
    const errors = await errorsFor((dto) => {
      dto.facilityTierSurcharges.CENTRAL.homeVisitVnd = 1234;
    });
    expect(messagesOf(errors)).toContain(MSG.STEP);
  });

  it('(c) từ chối 50.000.001 đ — vượt trần', async () => {
    const errors = await errorsFor((dto) => {
      dto.doctorGroupSurcharges.GROUP_1.videoVnd = 50_000_001;
    });
    expect(messagesOf(errors)).toContain(MSG.MAX);
  });

  it('(d) từ chối −1 đ', async () => {
    const errors = await errorsFor((dto) => {
      dto.facilityTierSurcharges.PROVINCIAL.homeVisitVnd = -1;
    });
    expect(messagesOf(errors)).toContain(MSG.MIN);
  });

  it('(e) từ chối 1.5 — không phải số nguyên', async () => {
    const errors = await errorsFor((dto) => {
      dto.doctorGroupSurcharges.GROUP_2.videoVnd = 1.5;
    });
    expect(messagesOf(errors)).toContain(MSG.NOT_INT);
  });

  it('(f) chấp nhận STANDARD_CLINIC có phụ thu > 0 đ (bội số 1.000)', async () => {
    const errors = await errorsFor((dto) => {
      dto.facilityTierSurcharges.STANDARD_CLINIC.homeVisitVnd = 50_000;
    });
    expect(errors).toHaveLength(0);
  });

  it('(g) chấp nhận BASIC có phụ thu > 0 đ (bội số 1.000)', async () => {
    const errors = await errorsFor((dto) => {
      dto.doctorGroupSurcharges.BASIC.videoVnd = 20_000;
    });
    expect(errors).toHaveLength(0);
  });

  it('(h) note: trim rồi mới kiểm tra 500 ký tự', async () => {
    const trimmedOk = await errorsFor((dto) => {
      dto.note = '   ';
    });
    expect(trimmedOk).toHaveLength(0);

    const tooLong = await errorsFor((dto) => {
      dto.note = `   ${'a'.repeat(501)}   `;
    });
    expect(messagesOf(tooLong)).toContain(MSG.NOTE);
  });
});
