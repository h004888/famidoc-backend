import { ValidationIssue } from '../../../core/constants/error-codes.constant';
import { ValidationException } from '../../../core/exceptions/api.exception';
import type { VietnamAddressService } from '../../../core/services/vietnam-address.service';

const ADDRESS_MAX_LENGTH = 500;

export interface FacilityAddressParts {
  address?: string | null;
  provinceName?: string | null;
  wardName?: string | null;
}

export interface ResolvedFacilityAddress {
  address: string;
  provinceName: string;
  wardName: string;
}

/** "Số nhà, đường" + Phường/Xã + Tỉnh/Thành; không ghép lặp nếu đã đủ đuôi. */
export function composeFacilityFullAddress(
  streetAddress: string,
  wardName: string,
  provinceName: string,
): string {
  const street = streetAddress.trim().replace(/,+$/, '').trim();
  const suffix = `${wardName.trim()}, ${provinceName.trim()}`;
  if (street.toLowerCase().endsWith(suffix.toLowerCase())) return street;
  return `${street}, ${suffix}`;
}

/** Phần "số nhà, đường" của địa chỉ đầy đủ đang lưu. */
export function facilityStreetAddress({
  address,
  provinceName,
  wardName,
}: FacilityAddressParts): string {
  const full = (address ?? '').trim();
  if (!provinceName || !wardName) return full;
  const suffix = `, ${wardName}, ${provinceName}`;
  return full.toLowerCase().endsWith(suffix.toLowerCase())
    ? full.slice(0, -suffix.length)
    : full;
}

function addressError(
  field: 'address' | 'provinceName' | 'wardName',
  issue: ValidationIssue,
  message: string,
) {
  return new ValidationException([{ field, issue, message }], message);
}

/**
 * Địa chỉ, Tỉnh/Thành và Phường/Xã luôn đổi cùng nhau để không lệch dữ liệu
 * tìm kiếm theo khu vực. Trả `null` khi client không đổi gì về địa chỉ.
 */
export async function resolveFacilityAddress(
  addressService: VietnamAddressService,
  input: FacilityAddressParts,
  current: FacilityAddressParts,
): Promise<ResolvedFacilityAddress | null> {
  const street = input.address?.trim() ?? '';
  const provinceName = input.provinceName?.trim() ?? '';
  const wardName = input.wardName?.trim() ?? '';

  if (!provinceName && !wardName) {
    if (!street || street === (current.address ?? '').trim()) return null;
    throw addressError(
      'provinceName',
      ValidationIssue.REQUIRED,
      'Vui lòng chọn Tỉnh/Thành phố và Phường/Xã khi thay đổi địa chỉ',
    );
  }
  if (!provinceName) {
    throw addressError(
      'provinceName',
      ValidationIssue.REQUIRED,
      'Vui lòng chọn Tỉnh/Thành phố',
    );
  }
  if (!wardName) {
    throw addressError(
      'wardName',
      ValidationIssue.REQUIRED,
      'Vui lòng chọn Phường/Xã',
    );
  }
  if (!(await addressService.validateProvinceWard(provinceName, wardName))) {
    throw addressError(
      'provinceName',
      ValidationIssue.INVALID_FORMAT,
      'Tỉnh/Thành phố hoặc Phường/Xã không hợp lệ theo danh mục hành chính',
    );
  }

  const address = composeFacilityFullAddress(
    street || facilityStreetAddress(current),
    wardName,
    provinceName,
  );
  if (address.length > ADDRESS_MAX_LENGTH) {
    throw addressError(
      'address',
      ValidationIssue.MAX_LENGTH,
      `Địa chỉ đầy đủ tối đa ${ADDRESS_MAX_LENGTH} ký tự`,
    );
  }
  return { address, provinceName, wardName };
}
