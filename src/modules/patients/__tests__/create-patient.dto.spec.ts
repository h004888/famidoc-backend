import { ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreatePatientDto } from '../dtos/create-patient.dto';
import { Gender } from '@prisma/client';

describe('CreatePatientDto Validation', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  const basePayload = {
    fullName: 'Nguyễn Kiểm Thử Con',
    dateOfBirth: '2015-05-20',
    gender: Gender.FEMALE,
    bloodType: 'O+',
    chronicDiseases: 'Viêm mũi dị ứng',
  };

  it('chấp nhận payload chuẩn gửi relationshipToRepresentative cùng metadata y tế mới', async () => {
    const result = await pipe.transform(
      { ...basePayload, relationshipToRepresentative: 'CHILD' },
      { type: 'body', metatype: CreatePatientDto },
    );
    expect(result.relationshipToRepresentative).toBe('CHILD');
    expect(result.bloodType).toBe('O+');
    expect(result.chronicDiseases).toBe('Viêm mũi dị ứng');
  });

  it('chấp nhận client tương thích ngược chỉ gửi relationshipToHead', async () => {
    const result = await pipe.transform(
      { ...basePayload, relationshipToHead: 'CHILD' },
      { type: 'body', metatype: CreatePatientDto },
    );
    expect(result.relationshipToHead).toBe('CHILD');
  });

  it('từ chối khi thiếu cả relationshipToRepresentative lẫn relationshipToHead', async () => {
    await expect(
      pipe.transform(basePayload, { type: 'body', metatype: CreatePatientDto }),
    ).rejects.toThrow();
  });

  it('từ chối field lạ không nằm trong whitelist (ví dụ citizenId, healthInsuranceNumber, registeredHospital, identityCardNumber, phoneNumber)', async () => {
    await expect(
      pipe.transform(
        {
          ...basePayload,
          relationshipToRepresentative: 'CHILD',
          identityCardNumber: '123456',
        },
        { type: 'body', metatype: CreatePatientDto },
      ),
    ).rejects.toThrow();

    await expect(
      pipe.transform(
        {
          ...basePayload,
          relationshipToRepresentative: 'CHILD',
          citizenId: '001201500001',
        },
        { type: 'body', metatype: CreatePatientDto },
      ),
    ).rejects.toThrow();

    await expect(
      pipe.transform(
        {
          ...basePayload,
          relationshipToRepresentative: 'CHILD',
          healthInsuranceNumber: 'GD4790123899999',
        },
        { type: 'body', metatype: CreatePatientDto },
      ),
    ).rejects.toThrow();

    await expect(
      pipe.transform(
        {
          ...basePayload,
          relationshipToRepresentative: 'CHILD',
          registeredHospital: 'BV Test',
        },
        { type: 'body', metatype: CreatePatientDto },
      ),
    ).rejects.toThrow();

    await expect(
      pipe.transform(
        {
          ...basePayload,
          relationshipToRepresentative: 'CHILD',
          phoneNumber: '0987654321',
        },
        { type: 'body', metatype: CreatePatientDto },
      ),
    ).rejects.toThrow();
  });

  it('chấp nhận heightCm, weightKg và chronicConditions có cấu trúc hợp lệ', async () => {
    const result = await pipe.transform(
      {
        ...basePayload,
        relationshipToRepresentative: 'CHILD',
        heightCm: 168.5,
        weightKg: 62,
        chronicConditions: [
          {
            conditionName: 'Tăng huyết áp',
            icd10Code: 'I10',
            clinicalStatus: 'CONTROLLED',
            notes: 'Đang theo dõi định kỳ',
          },
        ],
      },
      { type: 'body', metatype: CreatePatientDto },
    );
    expect(result.heightCm).toBe(168.5);
    expect(result.weightKg).toBe(62);
    expect(result.chronicConditions).toHaveLength(1);
    expect(result.chronicConditions?.[0].conditionName).toBe('Tăng huyết áp');
  });

  it('từ chối heightCm hoặc weightKg ngoài ngưỡng hợp lệ', async () => {
    await expect(
      pipe.transform(
        { ...basePayload, relationshipToRepresentative: 'CHILD', heightCm: 10 },
        { type: 'body', metatype: CreatePatientDto },
      ),
    ).rejects.toThrow();

    await expect(
      pipe.transform(
        {
          ...basePayload,
          relationshipToRepresentative: 'CHILD',
          weightKg: 400,
        },
        { type: 'body', metatype: CreatePatientDto },
      ),
    ).rejects.toThrow();
  });

  it('từ chối khi thiếu dateOfBirth hoặc gender khi tạo thành viên mới', async () => {
    const dto = plainToInstance(CreatePatientDto, {
      fullName: 'Nguyễn Văn A',
      relationshipToHead: 'CHILD',
    });
    const errors = await validate(dto);
    const errorProps = errors.map((e) => e.property);
    expect(errorProps).toContain('dateOfBirth');
    expect(errorProps).toContain('gender');
  });

  it('từ chối họ tên toàn khoảng trắng hoặc chứa số/ký tự đặc biệt', async () => {
    const blankDto = plainToInstance(CreatePatientDto, {
      ...basePayload,
      fullName: '   ',
      relationshipToHead: 'CHILD',
    });
    expect((await validate(blankDto)).map((e) => e.property)).toContain('fullName');

    const numericDto = plainToInstance(CreatePatientDto, {
      ...basePayload,
      fullName: '123456',
      relationshipToHead: 'CHILD',
    });
    expect((await validate(numericDto)).map((e) => e.property)).toContain('fullName');

    const mixedDigitDto = plainToInstance(CreatePatientDto, {
      ...basePayload,
      fullName: 'Nguyen Van 1',
      relationshipToHead: 'CHILD',
    });
    expect((await validate(mixedDigitDto)).map((e) => e.property)).toContain('fullName');

    const shortDto = plainToInstance(CreatePatientDto, {
      ...basePayload,
      fullName: 'An B',
      relationshipToHead: 'CHILD',
    });
    expect((await validate(shortDto)).map((e) => e.property)).toContain('fullName');
  });

  it('chấp nhận nhóm máu tùy chỉnh hợp lệ và từ chối nhóm máu rác không có chữ cái hoặc quá ngắn', async () => {
    const validCustom = plainToInstance(CreatePatientDto, {
      ...basePayload,
      relationshipToHead: 'CHILD',
      bloodType: 'Rh null',
    });
    expect(await validate(validCustom)).toHaveLength(0);

    for (const invalidBlood of ['-', '123', 'X']) {
      const dto = plainToInstance(CreatePatientDto, {
        ...basePayload,
        relationshipToHead: 'CHILD',
        bloodType: invalidBlood,
      });
      expect((await validate(dto)).map((e) => e.property)).toContain('bloodType');
    }
  });

  it('từ chối dateOfBirth ở tương lai với thông báo tiếng Việt', async () => {
    const dto = plainToInstance(CreatePatientDto, {
      fullName: 'Nguyễn Văn A',
      relationshipToHead: 'CHILD',
      gender: Gender.MALE,
      dateOfBirth: '2099-01-01',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(1);
    expect(Object.values(errors[0].constraints ?? {})).toContain(
      'Ngày sinh không được ở tương lai.',
    );
  });

  it('từ chối dateOfBirth quá 120 tuổi với thông báo tiếng Việt', async () => {
    const dto = plainToInstance(CreatePatientDto, {
      fullName: 'Nguyễn Văn A',
      relationshipToHead: 'CHILD',
      gender: Gender.MALE,
      dateOfBirth: '1850-01-01',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(1);
    expect(Object.values(errors[0].constraints ?? {})).toContain(
      'Ngày sinh không hợp lệ (tuổi vượt quá 120 năm).',
    );
  });

  it('từ chối dateOfBirth sai định dạng với thông báo tiếng Việt', async () => {
    const dto = plainToInstance(CreatePatientDto, {
      fullName: 'Nguyễn Văn A',
      relationshipToHead: 'CHILD',
      gender: Gender.MALE,
      dateOfBirth: 'abc',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(1);
    expect(Object.values(errors[0].constraints ?? {})).toContain(
      'Ngày sinh không đúng định dạng YYYY-MM-DD.',
    );
  });
});
