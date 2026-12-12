import { HttpStatus } from '@nestjs/common';
import { DoctorErrorCode } from '../../../core/constants/error-codes.constant';
import { BaseApiException } from '../../../core/exceptions/api.exception';

/** Lỗi nghiệp vụ 400/409 kèm `conditions` tiếng Việt theo chuẩn API chung. */
export function profileRuleError(
  errorCode: DoctorErrorCode,
  condition: string,
  message: string,
  status: HttpStatus = HttpStatus.BAD_REQUEST,
): BaseApiException {
  return new BaseApiException({
    status,
    errorCode,
    message,
    conditions: [{ code: errorCode, condition, message }],
  });
}

/** Luồng tự sửa hồ sơ chỉ dành cho bác sĩ/CSYT đang ACTIVE. */
export function assertProfileIsActive(
  status: string,
  subject: 'doctor' | 'facility',
): void {
  if (status === 'ACTIVE') return;
  const label = subject === 'doctor' ? 'Bác sĩ' : 'Cơ sở y tế';
  if (status === 'SUSPENDED') {
    throw profileRuleError(
      DoctorErrorCode.PROFILE_SUSPENDED,
      'PROFILE_NOT_SUSPENDED',
      `${label} đang bị tạm đình chỉ, không thể chỉnh sửa hồ sơ.`,
    );
  }
  throw profileRuleError(
    DoctorErrorCode.PROFILE_NOT_ACTIVE,
    'PROFILE_ACTIVE',
    `${label} chưa được kích hoạt. Vui lòng cập nhật thông tin qua form hồ sơ onboarding.`,
  );
}
