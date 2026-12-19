import type { AuthenticatedUser } from '../../../../core/auth/authenticated-request';
import type { ProvisionDoctorDto } from '../../dtos/provision-doctor.dto';
import type { SubmitDoctorCredentialsDto } from '../../dtos/submit-credentials.dto';
import type {
  FacilityVerifyCredentialsDto,
  PlatformApproveCredentialsDto,
} from '../../dtos/verify-credentials.dto';
import type { DoctorResponseDto } from '../../dtos/doctor-response.dto';
import type { CreateFacilityDto } from '../../dtos/create-facility.dto';
import type { DeleteFacilityDto } from '../../dtos/delete-facility.dto';
import type {
  DeleteFacilityDoctorDto,
  SuspendFacilityDoctorDto,
} from '../../dtos/facility-doctor-lifecycle.dto';
import type { SubmitFacilityLegalProfileDto } from '../../dtos/submit-facility-legal-profile.dto';
import type { VerifyFacilityLegalDto } from '../../dtos/verify-facility-legal.dto';
import type { FacilityResponseDto } from '../../dtos/facility-response.dto';
import type { FacilityOverviewResponseDto } from '../../dtos/facility-overview-response.dto';
import type { ListDoctorsQueryDto } from '../../dtos/list-doctors-query.dto';
import type {
  ListAdminFacilitiesQueryDto,
  AdminFacilitySortOption,
} from '../../dtos/list-admin-facilities-query.dto';
import type { AdminFacilityListResponseDto } from '../../dtos/facility-response.dto';
import type {
  BulkImportDoctorsPreviewResponseDto,
  ConfirmBulkImportDoctorsDto,
  ConfirmBulkImportDoctorsResponseDto,
} from '../../dtos/bulk-import-doctors.dto';

export interface UploadedFacilityLegalFiles {
  operatingLicenseFile?: Express.Multer.File[];
  file?: Express.Multer.File[];
  businessLicenseFile?: Express.Multer.File[];
  operatingLicenseFiles?: Express.Multer.File[];
  businessLicenseFiles?: Express.Multer.File[];
  /** Ảnh đại diện (1 tệp) */
  avatar?: Express.Multer.File[];
}

export interface FacilityLegalDocumentEntry {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

export interface FacilityLegalDocumentDto extends FacilityLegalDocumentEntry {
  fileUrl: string;
}

export interface FacilityLegalDocumentsResponse {
  operating: FacilityLegalDocumentDto[];
  business: FacilityLegalDocumentDto[];
}

export type FacilityLegalDocumentType = 'operating' | 'business';

export interface UploadedDoctorCredentialFiles {
  /** Tối đa 5 tệp / giấy tờ */
  cchnFiles?: Express.Multer.File[];
  degreeFiles?: Express.Multer.File[];
  familyMedicineFiles?: Express.Multer.File[];
  /** Tên trường cũ (1 tệp) — vẫn hỗ trợ để tương thích */
  cchnFile?: Express.Multer.File[];
  practiceLicenseFile?: Express.Multer.File[];
  degreeFile?: Express.Multer.File[];
  familyMedicineFile?: Express.Multer.File[];
  familyMedicineCertFile?: Express.Multer.File[];
  files?: Express.Multer.File[];
  /** Ảnh đại diện (1 tệp) */
  avatar?: Express.Multer.File[];
}

export const DOCTORS_SERVICE_TOKEN = Symbol('IDoctorsService');

export type DoctorStatusCounts = {
  ALL: number;
  FACILITY_VERIFIED: number;
  PENDING_FACILITY_REVIEW: number;
  ACTIVE: number;
  PENDING_SUBMISSION: number;
  SUSPENDED: number;
};

export interface IDoctorsService {
  // Facility Onboarding
  createFacilityByAdmin(
    actor: AuthenticatedUser,
    dto: CreateFacilityDto,
    ip: string,
    idempotencyKey?: string,
  ): Promise<FacilityResponseDto>;

  resendFacilityCredentials(
    actor: AuthenticatedUser,
    facilityId: string,
    ip: string,
  ): Promise<{ emailDeliveryStatus: 'SENT' | 'FAILED' }>;

  deleteFacilityByAdmin(
    actor: AuthenticatedUser,
    facilityId: string,
    dto: DeleteFacilityDto,
    ip: string,
  ): Promise<{ id: string; deleted: boolean }>;

  deleteFacilityDoctor(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: DeleteFacilityDoctorDto,
    ip: string,
  ): Promise<{ id: string; deleted: boolean }>;

  suspendFacilityDoctor(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: SuspendFacilityDoctorDto,
    ip: string,
  ): Promise<{ id: string; onboardingStatus: 'SUSPENDED' }>;

  submitFacilityLegalProfile(
    actor: AuthenticatedUser,
    dto: SubmitFacilityLegalProfileDto,
    ip: string,
    files?: Express.Multer.File | UploadedFacilityLegalFiles,
  ): Promise<FacilityResponseDto>;

  getFacilityLegalDocument(
    facilityId: string,
    actor?: AuthenticatedUser,
    docType?: FacilityLegalDocumentType,
  ): Promise<{ bytes: Buffer; contentType: string }>;

  listFacilityLegalDocuments(
    actor: AuthenticatedUser,
    facilityId?: string,
  ): Promise<FacilityLegalDocumentsResponse>;

  getFacilityLegalDocumentById(
    actor: AuthenticatedUser,
    documentId: string,
    facilityId?: string,
  ): Promise<{ bytes: Buffer; contentType: string; fileName: string }>;

  deleteFacilityLegalDocument(
    actor: AuthenticatedUser,
    documentId: string,
    ip: string,
  ): Promise<{ id: string; deleted: boolean }>;

  verifyFacilityLegal(
    actor: AuthenticatedUser,
    facilityId: string,
    dto: VerifyFacilityLegalDto,
    ip: string,
  ): Promise<FacilityResponseDto>;

  getMyFacility(actor: AuthenticatedUser): Promise<FacilityResponseDto>;

  getMyFacilityOverview(
    actor: AuthenticatedUser,
  ): Promise<FacilityOverviewResponseDto>;

  listFacilitiesForAdmin(
    actor: AuthenticatedUser,
    query?: ListAdminFacilitiesQueryDto,
  ): Promise<AdminFacilityListResponseDto>;

  getFacilityDetailForAdmin(
    actor: AuthenticatedUser,
    facilityId: string,
  ): Promise<FacilityResponseDto>;

  // Doctor Provisioning & Onboarding
  provisionDoctorAccount(
    actor: AuthenticatedUser,
    dto: ProvisionDoctorDto,
    ip: string,
  ): Promise<DoctorResponseDto>;

  generateDoctorImportTemplate(actor: AuthenticatedUser): Promise<Buffer>;

  previewDoctorsExcelImport(
    actor: AuthenticatedUser,
    file?: Express.Multer.File,
  ): Promise<BulkImportDoctorsPreviewResponseDto>;

  confirmDoctorsBulkImport(
    actor: AuthenticatedUser,
    dto: ConfirmBulkImportDoctorsDto,
    ip: string,
  ): Promise<ConfirmBulkImportDoctorsResponseDto>;

  submitDoctorCredentials(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: SubmitDoctorCredentialsDto,
    ip: string,
    uploadedFiles?: UploadedDoctorCredentialFiles,
  ): Promise<DoctorResponseDto>;

  getDoctorCredentialFile(
    actor: AuthenticatedUser,
    doctorId: string,
    credentialId: string,
    fileId?: string,
  ): Promise<{ bytes: Buffer; contentType: string }>;

  approveDoctorCredentialsByFacility(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: FacilityVerifyCredentialsDto,
    ip: string,
  ): Promise<DoctorResponseDto>;

  approveDoctorCredentialsByPlatform(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: PlatformApproveCredentialsDto,
    ip: string,
  ): Promise<DoctorResponseDto>;

  getDoctorProfile(
    actor: AuthenticatedUser,
    doctorId: string,
  ): Promise<DoctorResponseDto>;

  listDoctors(
    actor: AuthenticatedUser,
    query: ListDoctorsQueryDto,
  ): Promise<{
    items: DoctorResponseDto[];
    total: number;
    page: number;
    limit: number;
    statusCounts?: DoctorStatusCounts;
  }>;

  listFacilityDoctors(
    actor: AuthenticatedUser,
    query: ListDoctorsQueryDto,
  ): Promise<{
    items: DoctorResponseDto[];
    total: number;
    page: number;
    limit: number;
  }>;
}
