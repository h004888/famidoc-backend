import type { Readable } from 'stream';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../../../core/auth/authenticated-request';
import { StorageService } from '../../../../core/services/storage.service';
import { validateUploadedDocumentFile } from '../../../../core/validation/document-file.validator';
import { buildMediaUrl } from '../../../../shared/utils/media-url.util';
import type { CreatePatientDto } from '../../dtos/create-patient.dto';
import type { UpdatePatientDto } from '../../dtos/update-patient.dto';
import type { VerifyPatientDto } from '../../dtos/verify-patient.dto';
import type { CreateAllergyDto } from '../../dtos/create-allergy.dto';
import type { CreateChronicConditionDto } from '../../dtos/create-chronic-condition.dto';
import type { UpdateChronicConditionDto } from '../../dtos/update-chronic-condition.dto';
import type { CreatePatientDocumentDto } from '../../dtos/create-patient-document.dto';
import type { CreateVitalSignDto } from '../../dtos/create-vital-sign.dto';
import type { UpdateVitalSignDto } from '../../dtos/update-vital-sign.dto';
import {
  PATIENTS_REPOSITORY_TOKEN,
  type DuplicatePatientConflict,
  type IPatientsRepository,
  type PatientDetail,
  type SerializedPatientDocument,
  type SerializedVitalSign,
} from '../../repositories/interfaces/patients.repository.interface';
import type { IPatientsService } from '../interfaces/patients.service.interface';
import type {
  Patient,
  PatientAllergy,
  PatientDocument,
  VitalSign,
} from '@prisma/client';
import {
  computeVitalAbnormalAlert,
  hasAnyVitalMetric,
} from '../../utils/vital-sign.util';
import {
  computeProfileCompleteness,
  isValidBloodType,
  isValidPatientFullName,
  isYoungerThan,
} from '../../utils/profile-completeness.util';

const DUPLICATE_CONFLICT_MESSAGES: Record<DuplicatePatientConflict, string> = {
  SELF: 'Hộ gia đình đã có hồ sơ chủ hộ (SELF) đang hoạt động',
  SAME_PERSON: 'Thành viên này đã tồn tại trong hộ gia đình (trùng họ tên và ngày sinh)',
};

const PRE_ACTIVATION_MAX_PATIENTS = 10;

@Injectable()
export class PatientsServiceImpl implements IPatientsService {
  constructor(
    @Inject(PATIENTS_REPOSITORY_TOKEN)
    private readonly repository: IPatientsRepository,
    @Optional()
    private readonly storage?: StorageService,
  ) {}

  private validateDateOfBirth(rawDate: string): void {
    const parsed = new Date(rawDate);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException('Ngày tháng năm sinh không hợp lệ');
    }

    const dobIso = parsed.toISOString().slice(0, 10);
    const todayVn = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
    }).format(new Date());

    if (dobIso > todayVn) {
      throw new BadRequestException(
        'Ngày sinh không thể là ngày trong tương lai',
      );
    }

    const minYear = Number(todayVn.slice(0, 4)) - 120;
    const minDobIso = `${String(minYear).padStart(4, '0')}${todayVn.slice(4)}`;
    if (dobIso < minDobIso) {
      throw new BadRequestException(
        'Ngày sinh không hợp lệ (tuổi vượt quá 120 năm)',
      );
    }
  }

  private async resolveFamilyId(
    user: AuthenticatedUser,
    familyIdFromDto?: string,
  ): Promise<string> {
    if (user.role === 'ADMIN') {
      if (!familyIdFromDto) {
        throw new BadRequestException(
          'Quản trị viên phải cung cấp familyId khi tạo hồ sơ người bệnh',
        );
      }
      return familyIdFromDto;
    }

    if (user.role === 'FAMILY_REP') {
      if (user.familyUnitId) {
        return user.familyUnitId;
      }
      const family = await this.repository.findFamilyUnitByRepresentativeUserId(
        user.id,
      );
      if (!family) {
        throw new ForbiddenException(
          'Không tìm thấy hộ gia đình của người đại diện',
        );
      }
      return family.id;
    }

    throw new ForbiddenException('Chỉ người đại diện gia đình và Quản trị viên mới được phép');
  }

  private async assertPatientAccess(
    user: AuthenticatedUser,
    patientId: string,
  ): Promise<PatientDetail> {
    const patient = await this.repository.findById(patientId);
    if (!patient) {
      throw new NotFoundException(`Không tìm thấy người bệnh có mã ${patientId}`);
    }

    if (user.role === 'ADMIN') {
      return patient;
    }

    if (user.role === 'FAMILY_REP') {
      let repFamilyId = user.familyUnitId;
      if (!repFamilyId) {
        const family =
          await this.repository.findFamilyUnitByRepresentativeUserId(user.id);
        repFamilyId = family?.id ?? null;
      }

      if (patient.familyId !== repFamilyId) {
        throw new ForbiddenException('Bạn không có quyền truy cập hồ sơ người bệnh này');
      }

      return patient;
    }

    throw new ForbiddenException('Bạn không có quyền truy cập');
  }

  private async assertPatientDocumentReadAccess(
    user: AuthenticatedUser,
    patientId: string,
  ): Promise<PatientDetail> {
    if (user.role === 'ADMIN' || user.role === 'FAMILY_REP') {
      return this.assertPatientAccess(user, patientId);
    }

    if (user.role === 'DOCTOR' || user.role === 'HEALTHCARE_FACILITY') {
      const patient = await this.repository.findById(patientId);
      if (!patient) {
        throw new NotFoundException(`Không tìm thấy người bệnh có mã ${patientId}`);
      }
      if (patient.status === 'INACTIVE') {
        throw new ForbiddenException(
          'Không có quyền truy cập tài liệu y tế của thành viên không còn hoạt động trong hợp đồng',
        );
      }
      const allowed = this.repository.hasContractAccessToFamily
        ? await this.repository.hasContractAccessToFamily(
            patient.familyId,
            {
              id: user.id,
              role: user.role,
            },
            patient.id,
          )
        : false;
      if (!allowed) {
        throw new ForbiddenException(
          'Không có quyền truy cập tài liệu y tế của bệnh nhân ngoài phạm vi hợp đồng phụ trách',
        );
      }
      return patient;
    }

    throw new ForbiddenException('Bạn không có quyền truy cập');
  }

  private async assertNoFallbackDuplicate(
    familyId: string,
    dto: {
      fullName?: string;
      dateOfBirth?: string | Date | null;
      relationshipToRepresentative?: string;
      relationshipToHead?: string;
    },
    excludePatientId?: string,
  ): Promise<void> {
    if (!this.repository.findActiveDuplicateByFamilyId) {
      return;
    }

    const normalizedRelationship = (
      dto.relationshipToRepresentative ||
      dto.relationshipToHead ||
      ''
    )
      .trim()
      .toUpperCase();

    const parsedDob =
      dto.dateOfBirth instanceof Date
        ? dto.dateOfBirth
        : typeof dto.dateOfBirth === 'string' && dto.dateOfBirth.trim()
          ? new Date(dto.dateOfBirth)
          : null;

    const conflict = await this.repository.findActiveDuplicateByFamilyId(
      familyId,
      {
        checkSelf: normalizedRelationship === 'SELF',
        fullName: dto.fullName?.trim() || undefined,
        dateOfBirth:
          parsedDob && !Number.isNaN(parsedDob.getTime()) ? parsedDob : null,
        excludePatientId,
      },
    );
    if (conflict) {
      throw new ConflictException(DUPLICATE_CONFLICT_MESSAGES[conflict]);
    }
  }

  /** Chủ hộ (SELF) là người đại diện ký hợp đồng nên phải đủ 18 tuổi. */
  private assertHouseholdHeadAdult(
    relationship: string | null | undefined,
    dateOfBirth: string | Date | null | undefined,
  ): void {
    if ((relationship || '').trim().toUpperCase() !== 'SELF') return;
    const raw =
      dateOfBirth instanceof Date ? dateOfBirth.toISOString() : dateOfBirth;
    if (typeof raw === 'string' && raw.trim() && isYoungerThan(raw, 18)) {
      throw new BadRequestException('Chủ hộ phải từ 18 tuổi trở lên.');
    }
  }

  private validateIdentityFields(fields: {
    fullName?: string;
    dateOfBirth?: string;
    bloodType?: string;
  }): void {
    if (
      fields.fullName !== undefined &&
      !isValidPatientFullName(fields.fullName)
    ) {
      throw new BadRequestException(
        'Họ và tên thành viên không hợp lệ (tối thiểu 2 chữ cái, không chứa số hoặc ký tự đặc biệt).',
      );
    }
    if (fields.dateOfBirth !== undefined && fields.dateOfBirth !== '') {
      this.validateDateOfBirth(fields.dateOfBirth);
    }
    if (fields.bloodType !== undefined && !isValidBloodType(fields.bloodType)) {
      throw new BadRequestException(
        'Nhóm máu không hợp lệ (chỉ chấp nhận A, B, AB, O kèm +/-).',
      );
    }
  }

  async createPatient(user: AuthenticatedUser, dto: CreatePatientDto): Promise<Patient> {
    this.validateIdentityFields({
      fullName: dto.fullName,
      dateOfBirth: dto.dateOfBirth,
      bloodType: dto.bloodType,
    });
    this.assertHouseholdHeadAdult(
      dto.relationshipToRepresentative ?? dto.relationshipToHead,
      dto.dateOfBirth,
    );
    const familyId = await this.resolveFamilyId(user, dto.familyId);

    if (this.repository.createWithActiveContractLock) {
      return this.repository.createWithActiveContractLock(familyId, dto);
    }

    if (this.repository.countUnassignedPatientsByFamilyId) {
      const unassignedCount =
        await this.repository.countUnassignedPatientsByFamilyId(familyId);
      if (unassignedCount >= PRE_ACTIVATION_MAX_PATIENTS) {
        throw new BadRequestException(
          `Hộ gia đình đã đạt giới hạn tối đa ${PRE_ACTIVATION_MAX_PATIENTS} hồ sơ thành viên khả dụng chưa gắn hợp đồng.`,
        );
      }
    } else if (this.repository.countPatientsByFamilyId) {
      const currentCount =
        await this.repository.countPatientsByFamilyId(familyId);
      if (currentCount >= PRE_ACTIVATION_MAX_PATIENTS) {
        throw new BadRequestException(
          `Hộ gia đình đã đạt giới hạn tối đa ${PRE_ACTIVATION_MAX_PATIENTS} hồ sơ thành viên khả dụng chưa gắn hợp đồng.`,
        );
      }
    }

    await this.assertNoFallbackDuplicate(familyId, dto);

    return this.repository.create(familyId, dto);
  }

  private serializePatient<T extends Patient>(patient: T): T {
    return {
      ...patient,
      heightCm:
        patient.heightCm != null
          ? (Number(patient.heightCm) as unknown as T['heightCm'])
          : null,
      weightKg:
        patient.weightKg != null
          ? (Number(patient.weightKg) as unknown as T['weightKg'])
          : null,
    };
  }

  private withCompleteness<T extends Patient>(patient: T) {
    return {
      ...patient,
      profileCompleteness: computeProfileCompleteness(patient),
    };
  }

  private resolveMembershipState(patient: PatientDetail) {
    const memberships = Array.isArray(patient.contractMembers)
      ? patient.contractMembers
      : [];
    const activeMembership = memberships.find(
      (m) => m.contract?.contractStatus === 'ACTIVE',
    );
    const chosen = activeMembership ?? memberships[0] ?? null;
    if (!chosen?.contract) {
      return {
        membershipStatus: 'AVAILABLE' as const,
        lockedContract: null,
      };
    }
    const status = chosen.contract.contractStatus;
    return {
      membershipStatus:
        status === 'ACTIVE'
          ? ('LOCKED_ACTIVE' as const)
          : ('LOCKED_PENDING' as const),
      lockedContract: {
        id: chosen.contract.id,
        contractNumber: chosen.contract.contractNumber,
        careGroupName: chosen.contract.careGroupName ?? null,
        doctorName: chosen.contract.doctor?.doctorName ?? null,
        status,
      },
    };
  }

  private serializePatientWithDocuments<T extends PatientDetail>(patient: T) {
    const { contractMembers: _contractMembers, ...rest } = patient;
    const serialized = this.withCompleteness(this.serializePatient(rest as T));
    const membership = this.resolveMembershipState(patient);
    return {
      ...serialized,
      ...membership,
      ...(serialized.documents
        ? {
            documents: serialized.documents.map((doc) =>
              this.serializeDocument(doc),
            ),
          }
        : {}),
    };
  }

  async listFamilyMembers(
    user: AuthenticatedUser,
    contractId?: string,
  ): Promise<Patient[]> {
    if (user.role === 'ADMIN') {
      const rows = await this.repository.findAll();
      return rows.map((p) => this.serializePatientWithDocuments(p));
    }

    if (user.role === 'FAMILY_REP') {
      const familyId = await this.resolveFamilyId(user);
      const rows = contractId
        ? await this.repository.findByFamilyId(familyId, contractId)
        : await this.repository.findByFamilyId(familyId);
      return rows.map((p) => this.serializePatientWithDocuments(p));
    }

    throw new ForbiddenException('Bạn không có quyền truy cập');
  }

  async getPatientById(
    user: AuthenticatedUser,
    id: string,
  ): Promise<PatientDetail> {
    const patient = await this.assertPatientAccess(user, id);
    return this.serializePatientWithDocuments(patient);
  }

  async updatePatient(
    user: AuthenticatedUser,
    id: string,
    dto: UpdatePatientDto,
  ): Promise<Patient> {
    const existing = await this.assertPatientAccess(user, id);

    // Chặn FAMILY_REP tự đổi status qua PUT (ngăn bypass khóa hợp đồng và bypass bảo vệ SELF)
    if (dto.status !== undefined && user.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Không được tự thay đổi trạng thái theo dõi qua cập nhật hồ sơ. Vui lòng dùng chức năng tách thành viên.',
      );
    }

    this.validateIdentityFields({
      fullName: dto.fullName,
      dateOfBirth: dto.dateOfBirth,
      bloodType: dto.bloodType,
    });

    const incomingRelationship = (
      dto.relationshipToRepresentative ?? dto.relationshipToHead
    )?.trim();
    const existingRelUpper = (existing.relationshipToHead || '')
      .trim()
      .toUpperCase();
    const incomingRelUpper = incomingRelationship?.toUpperCase();

    this.assertHouseholdHeadAdult(
      incomingRelUpper ?? existingRelUpper,
      dto.dateOfBirth !== undefined && dto.dateOfBirth !== ''
        ? dto.dateOfBirth
        : existing.dateOfBirth,
    );

    if (incomingRelationship !== undefined) {
      if (!incomingRelationship) {
        throw new BadRequestException(
          'Vui lòng cung cấp quan hệ với chủ hộ / đại diện gia đình',
        );
      }
      if (existingRelUpper === 'SELF' && incomingRelUpper !== 'SELF') {
        throw new BadRequestException(
          'Không thể thay đổi vai trò chủ hộ (SELF) sang quan hệ khác.',
        );
      }
      if (existingRelUpper !== 'SELF' && incomingRelUpper === 'SELF') {
        await this.assertNoFallbackDuplicate(
          existing.familyId,
          { relationshipToHead: 'SELF' },
          existing.id,
        );
      }
    }

    // Bảo vệ trạng thái SELF và thành viên đang thuộc hợp đồng mở không bị chuyển INACTIVE trực tiếp ngay cả với ADMIN
    if (dto.status === 'INACTIVE' && existing.status !== 'INACTIVE') {
      if (existingRelUpper === 'SELF') {
        throw new BadRequestException(
          'Không thể tách chủ hộ khỏi sổ hộ tịch gia đình',
        );
      }
      const openContract = this.repository.findOpenContractForPatient
        ? await this.repository.findOpenContractForPatient(id)
        : null;
      if (openContract) {
        const label = openContract.careGroupName
          ? `${openContract.careGroupName} (${openContract.contractNumber})`
          : openContract.contractNumber;
        throw new ConflictException(
          `Không thể ngưng hoạt động thành viên đang thuộc hợp đồng ${label} đang hiệu lực hoặc đang chờ xử lý`,
        );
      }
    }

    // Xác định các thay đổi định danh cốt lõi (họ tên, ngày sinh, giới tính, quan hệ)
    const existingDobIso = existing.dateOfBirth
      ? new Date(existing.dateOfBirth).toISOString().slice(0, 10)
      : null;
    const incomingDobIso = dto.dateOfBirth
      ? new Date(dto.dateOfBirth).toISOString().slice(0, 10)
      : null;
    const isIdentityChanged =
      (dto.fullName !== undefined &&
        dto.fullName.trim().toLowerCase() !==
          existing.fullName.trim().toLowerCase()) ||
      (incomingDobIso !== null && incomingDobIso !== existingDobIso) ||
      (dto.gender !== undefined && dto.gender !== existing.gender) ||
      (incomingRelUpper !== undefined && incomingRelUpper !== existingRelUpper);

    // Khóa sửa danh tính thành viên đã được bác sĩ/admin xác minh đối với FAMILY_REP
    if (
      user.role === 'FAMILY_REP' &&
      existing.verificationStatus === 'VERIFIED' &&
      isIdentityChanged
    ) {
      throw new ConflictException(
        'Thông tin định danh thành viên đã được bác sĩ xác minh, không thể tự ý thay đổi. Vui lòng liên hệ bác sĩ phụ trách hoặc quản trị viên.',
      );
    }

    // Kiểm tra trùng lặp (họ tên + ngày sinh) trong cùng hộ nếu đổi họ tên hoặc ngày sinh
    if (dto.fullName !== undefined || dto.dateOfBirth !== undefined) {
      const targetName = (dto.fullName ?? existing.fullName).trim();
      const targetDob = dto.dateOfBirth
        ? new Date(dto.dateOfBirth)
        : existing.dateOfBirth;
      if (targetDob) {
        await this.assertNoFallbackDuplicate(
          existing.familyId,
          { fullName: targetName, dateOfBirth: targetDob },
          existing.id,
        );
      }
    }

    const updatePayload =
      user.role === 'FAMILY_REP' &&
      existing.verificationStatus === 'NEEDS_CORRECTION' &&
      isIdentityChanged
        ? {
            ...dto,
            verificationStatus: 'UNVERIFIED' as const,
            verifiedByUserId: null,
            verifiedAt: null,
            verificationNote: null,
          }
        : dto;

    const updated = await this.repository.update(id, updatePayload);
    return this.withCompleteness(this.serializePatient(updated));
  }

  async verifyPatient(
    user: AuthenticatedUser,
    id: string,
    dto: VerifyPatientDto,
  ): Promise<Patient> {
    if (user.role !== 'DOCTOR' && user.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ bác sĩ phụ trách hợp đồng hoặc quản trị viên mới có quyền xác minh thông tin thành viên.',
      );
    }

    const patient = await this.repository.findById(id);
    if (!patient) {
      throw new NotFoundException(`Không tìm thấy người bệnh có mã ${id}`);
    }

    if (patient.status !== 'ACTIVE') {
      throw new BadRequestException(
        'Không thể xác minh thành viên đã ngừng theo dõi (INACTIVE).',
      );
    }

    if (user.role === 'DOCTOR') {
      const underCare = this.repository.isPatientUnderDoctorCare
        ? await this.repository.isPatientUnderDoctorCare(id, user.id)
        : false;
      if (!underCare) {
        throw new ForbiddenException(
          'Bạn không phụ trách hợp đồng chăm sóc của thành viên này.',
        );
      }
    }

    if (dto.verificationStatus === 'VERIFIED') {
      const completeness = computeProfileCompleteness(patient);
      if (
        !completeness.isComplete ||
        !isValidPatientFullName(patient.fullName) ||
        !(patient.relationshipToHead || '').trim()
      ) {
        throw new BadRequestException(
          'Hồ sơ thành viên chưa đầy đủ hoặc chưa hợp lệ (cần họ tên hợp lệ, ngày sinh, giới tính và quan hệ với chủ hộ) nên chưa thể xác minh.',
        );
      }
    }

    if (
      dto.verificationStatus === 'NEEDS_CORRECTION' &&
      !dto.verificationNote?.trim()
    ) {
      throw new BadRequestException(
        'Vui lòng nhập ghi chú lý do cần gia đình chỉnh sửa thông tin.',
      );
    }

    if (!this.repository.verifyPatient) {
      throw new BadRequestException(
        'Hệ thống chưa hỗ trợ lưu trạng thái xác minh.',
      );
    }

    const verified = await this.repository.verifyPatient(id, {
      verificationStatus: dto.verificationStatus,
      verifiedByUserId: user.id,
      verifiedAt: new Date(),
      verificationNote: dto.verificationNote?.trim() || null,
    });
    return this.withCompleteness(this.serializePatient(verified));
  }

  async detachPatient(user: AuthenticatedUser, id: string): Promise<Patient> {
    const patient = await this.assertPatientAccess(user, id);
    if ((patient.relationshipToHead || '').trim().toUpperCase() === 'SELF') {
      throw new BadRequestException(
        'Không thể tách chủ hộ khỏi sổ hộ tịch gia đình',
      );
    }
    if (patient.status === 'INACTIVE') {
      throw new BadRequestException(
        'Thành viên này đã được tách khỏi hộ gia đình',
      );
    }
    const openContract = this.repository.findOpenContractForPatient
      ? await this.repository.findOpenContractForPatient(id)
      : null;
    if (openContract) {
      const label = openContract.careGroupName
        ? `${openContract.careGroupName} (${openContract.contractNumber})`
        : openContract.contractNumber;
      throw new ConflictException(
        `Không thể tách thành viên đang thuộc hợp đồng ${label} đang hiệu lực hoặc đang chờ xử lý`,
      );
    }
    if (this.repository.softDeactivate) {
      return this.repository.softDeactivate(id);
    }
    return this.repository.update(id, { status: 'INACTIVE' });
  }

  async attachPatientToContract(
    user: AuthenticatedUser,
    patientId: string,
    contractId: string,
  ): Promise<{ patientId: string; contractId: string }> {
    const patient = await this.assertPatientAccess(user, patientId);
    if (patient.status === 'INACTIVE') {
      throw new BadRequestException(
        'Không thể gắn hồ sơ thành viên đã ngưng hoạt động vào hợp đồng',
      );
    }
    if (!this.repository.attachExistingPatientToContract) {
      throw new BadRequestException(
        'Tính năng gắn thành viên vào hợp đồng chưa khả dụng',
      );
    }
    await this.repository.attachExistingPatientToContract(
      patient.familyId,
      contractId,
      patientId,
    );
    return { patientId, contractId };
  }

  async addAllergy(
    user: AuthenticatedUser,
    patientId: string,
    dto: CreateAllergyDto,
  ): Promise<PatientAllergy> {
    await this.assertPatientAccess(user, patientId);
    return this.repository.addAllergy(patientId, dto);
  }

  async listAllergies(
    user: AuthenticatedUser,
    patientId: string,
  ): Promise<PatientAllergy[]> {
    await this.assertPatientAccess(user, patientId);
    return this.repository.findAllergiesByPatientId(patientId);
  }

  private serializeDocument(doc: PatientDocument): SerializedPatientDocument {
    const isExternal = /^https?:\/\//i.test(doc.fileUrl);
    const isImage = Boolean(
      doc.mimeType?.startsWith('image/') ||
      /\.(png|jpe?g|webp)$/i.test(doc.fileUrl),
    );
    const downloadPath = isExternal
      ? doc.fileUrl
      : `/api/v1/patients/${doc.patientId}/documents/${doc.id}/file`;

    let previewUrl: string | null = null;
    if (isImage) {
      if (isExternal) {
        previewUrl = doc.fileUrl;
      } else if (
        process.env.MEDIA_BASE_URL &&
        process.env.IMGPROXY_KEY &&
        process.env.IMGPROXY_SALT
      ) {
        previewUrl = buildMediaUrl(doc.fileUrl, {
          width: 900,
          height: 0,
          resizingType: 'fit',
          format: 'webp',
        });
      }
    }

    return {
      ...doc,
      previewUrl,
      downloadPath,
    };
  }

  async addDocument(
    user: AuthenticatedUser,
    patientId: string,
    dto: CreatePatientDocumentDto,
    file?: Express.Multer.File,
  ): Promise<SerializedPatientDocument> {
    await this.assertPatientAccess(user, patientId);

    let resolvedFileUrl = dto.fileUrl?.trim() || '';
    let resolvedMimeType = dto.mimeType?.trim() || null;
    let resolvedSizeKb = dto.fileSizeKb ?? 0;

    if (file) {
      const validated = validateUploadedDocumentFile(file, {
        label: 'Tài liệu y tế',
      });
      if (!this.storage) {
        throw new NotFoundException('Dịch vụ lưu trữ tài liệu chưa khả dụng');
      }
      resolvedFileUrl = await this.storage.uploadFile(
        {
          ...file,
          buffer: validated.buffer,
          mimetype: validated.contentType,
          originalname: `document.${validated.extension}`,
        },
        `patient-documents/${patientId}`,
      );
      resolvedMimeType = validated.contentType;
      resolvedSizeKb =
        dto.fileSizeKb !== undefined
          ? dto.fileSizeKb
          : Math.max(1, Math.round(validated.buffer.length / 1024));
    } else {
      if (!resolvedFileUrl || !/^https?:\/\//i.test(resolvedFileUrl)) {
        throw new BadRequestException(
          'Vui lòng tải lên tệp PDF/PNG/JPG hoặc cung cấp đường dẫn http(s) hợp lệ',
        );
      }
      if (
        !resolvedMimeType &&
        /\.(png|jpe?g|webp)(\?|$)/i.test(resolvedFileUrl)
      ) {
        resolvedMimeType = 'image/jpeg';
      } else if (!resolvedMimeType && /\.pdf(\?|$)/i.test(resolvedFileUrl)) {
        resolvedMimeType = 'application/pdf';
      }
    }

    const created = await this.repository.addDocument(patientId, {
      documentName: dto.documentName.trim(),
      documentType: dto.documentType,
      fileUrl: resolvedFileUrl,
      mimeType: resolvedMimeType,
      notes: dto.notes?.trim() || null,
      fileSizeKb: resolvedSizeKb,
      recordedDate: dto.recordedDate,
    });
    return this.serializeDocument(created);
  }

  async listDocuments(
    user: AuthenticatedUser,
    patientId: string,
  ): Promise<SerializedPatientDocument[]> {
    await this.assertPatientAccess(user, patientId);
    const docs = await this.repository.findDocumentsByPatientId(patientId);
    return docs.map((doc) => this.serializeDocument(doc));
  }

  private async resolveInternalDocument(
    user: AuthenticatedUser,
    patientId: string,
    documentId: string,
  ): Promise<{ storage: StorageService; document: PatientDocument }> {
    await this.assertPatientDocumentReadAccess(user, patientId);
    if (!this.repository.findDocumentById || !this.storage) {
      throw new NotFoundException('Chức năng tải tệp tài liệu chưa khả dụng');
    }
    const existing = await this.repository.findDocumentById(documentId);
    if (!existing || existing.patientId !== patientId) {
      throw new NotFoundException('Không tìm thấy tài liệu y tế');
    }
    if (/^https?:\/\//i.test(existing.fileUrl)) {
      throw new BadRequestException(
        'Tài liệu dùng đường dẫn ngoài, không lưu trữ nội bộ',
      );
    }
    return { storage: this.storage, document: existing };
  }

  async getDocumentFile(
    user: AuthenticatedUser,
    patientId: string,
    documentId: string,
  ): Promise<{ bytes: Buffer; contentType: string }> {
    const { storage, document } = await this.resolveInternalDocument(
      user,
      patientId,
      documentId,
    );
    const downloaded = await storage.downloadFile(document.fileUrl);
    return {
      bytes: downloaded.bytes,
      contentType: document.mimeType || downloaded.contentType,
    };
  }

  async getDocumentFileStream(
    user: AuthenticatedUser,
    patientId: string,
    documentId: string,
  ): Promise<{
    stream: Readable;
    contentType: string;
    contentLength?: number;
  }> {
    const { storage, document } = await this.resolveInternalDocument(
      user,
      patientId,
      documentId,
    );
    const downloaded = await storage.downloadFileStream(document.fileUrl);
    return {
      stream: downloaded.stream,
      contentType: document.mimeType || downloaded.contentType,
      contentLength: downloaded.contentLength,
    };
  }

  async deleteDocument(
    user: AuthenticatedUser,
    patientId: string,
    documentId: string,
  ): Promise<SerializedPatientDocument> {
    await this.assertPatientAccess(user, patientId);
    if (!this.repository.findDocumentById || !this.repository.deleteDocument) {
      throw new NotFoundException('Chức năng xóa tài liệu y tế chưa khả dụng');
    }
    const existing = await this.repository.findDocumentById(documentId);
    if (!existing || existing.patientId !== patientId) {
      throw new NotFoundException('Không tìm thấy tài liệu y tế');
    }
    const openContract = this.repository.findOpenContractForPatient
      ? await this.repository.findOpenContractForPatient(patientId)
      : null;
    if (openContract) {
      throw new ConflictException(
        'Không thể xóa tài liệu y tế của thành viên đang thuộc hợp đồng đang mở',
      );
    }
    const deleted = await this.repository.deleteDocument(documentId);
    if (this.storage && !/^https?:\/\//i.test(existing.fileUrl)) {
      await this.storage.deleteFile(existing.fileUrl);
    }
    return this.serializeDocument(deleted);
  }

  async addChronicCondition(
    user: AuthenticatedUser,
    patientId: string,
    dto: CreateChronicConditionDto,
  ) {
    await this.assertPatientAccess(user, patientId);
    if (!this.repository.addChronicCondition) {
      throw new BadRequestException('Chưa hỗ trợ thêm bệnh nền');
    }
    return this.repository.addChronicCondition(patientId, dto);
  }

  async listChronicConditions(user: AuthenticatedUser, patientId: string) {
    await this.assertPatientAccess(user, patientId);
    if (!this.repository.findChronicConditionsByPatientId) {
      return [];
    }
    return this.repository.findChronicConditionsByPatientId(patientId);
  }

  async updateChronicCondition(
    user: AuthenticatedUser,
    patientId: string,
    conditionId: string,
    dto: UpdateChronicConditionDto,
  ) {
    await this.assertPatientAccess(user, patientId);
    const existing = this.repository.findChronicConditionById
      ? await this.repository.findChronicConditionById(conditionId)
      : null;
    if (
      !existing ||
      existing.patientId !== patientId ||
      !this.repository.updateChronicCondition
    ) {
      throw new NotFoundException(`Không tìm thấy bệnh nền ID ${conditionId}`);
    }
    return this.repository.updateChronicCondition(conditionId, dto);
  }

  async deleteChronicCondition(
    user: AuthenticatedUser,
    patientId: string,
    conditionId: string,
  ) {
    await this.assertPatientAccess(user, patientId);
    const existing = this.repository.findChronicConditionById
      ? await this.repository.findChronicConditionById(conditionId)
      : null;
    if (
      !existing ||
      existing.patientId !== patientId ||
      !this.repository.deleteChronicCondition
    ) {
      throw new NotFoundException(`Không tìm thấy bệnh nền ID ${conditionId}`);
    }
    return this.repository.deleteChronicCondition(conditionId);
  }

  private serializeVitalSign(vital: VitalSign): SerializedVitalSign {
    return {
      ...vital,
      temperature:
        vital.temperature !== null && vital.temperature !== undefined
          ? Number(vital.temperature)
          : null,
      bloodGlucose:
        vital.bloodGlucose !== null && vital.bloodGlucose !== undefined
          ? Number(vital.bloodGlucose)
          : null,
    };
  }

  async deleteAllergy(
    user: AuthenticatedUser,
    patientId: string,
    allergyId: string,
  ): Promise<PatientAllergy> {
    await this.assertPatientAccess(user, patientId);
    if (!this.repository.findAllergyById || !this.repository.deleteAllergy) {
      throw new NotFoundException('Chức năng xóa dị ứng chưa khả dụng');
    }
    const existing = await this.repository.findAllergyById(allergyId);
    if (!existing || existing.patientId !== patientId) {
      throw new NotFoundException(
        'Không tìm thấy thông tin dị ứng của bệnh nhân',
      );
    }
    return this.repository.deleteAllergy(allergyId);
  }

  async addVitalSign(
    user: AuthenticatedUser,
    patientId: string,
    dto: CreateVitalSignDto,
  ): Promise<SerializedVitalSign> {
    await this.assertPatientAccess(user, patientId);
    if (!hasAnyVitalMetric(dto)) {
      throw new BadRequestException(
        'Vui lòng nhập ít nhất một chỉ số sinh tồn',
      );
    }
    if (!this.repository.addVitalSign) {
      throw new NotFoundException(
        'Chức năng lưu chỉ số sinh tồn chưa khả dụng',
      );
    }
    const isAbnormalAlert = computeVitalAbnormalAlert(dto);
    const created = await this.repository.addVitalSign(
      patientId,
      dto,
      isAbnormalAlert,
    );
    return this.serializeVitalSign(created);
  }

  async listVitalSigns(
    user: AuthenticatedUser,
    patientId: string,
    days = 30,
  ): Promise<SerializedVitalSign[]> {
    await this.assertPatientAccess(user, patientId);
    if (!this.repository.findVitalSignsByPatientId) {
      return [];
    }
    const clampedDays = Number.isFinite(days)
      ? Math.min(90, Math.max(1, Math.trunc(days)))
      : 30;
    const sinceDate = new Date(Date.now() - clampedDays * 86_400_000);
    const list = await this.repository.findVitalSignsByPatientId(
      patientId,
      sinceDate,
    );
    return list.map((item) => this.serializeVitalSign(item));
  }

  async updateVitalSign(
    user: AuthenticatedUser,
    patientId: string,
    vitalId: string,
    dto: UpdateVitalSignDto,
  ): Promise<SerializedVitalSign> {
    await this.assertPatientAccess(user, patientId);
    if (
      !this.repository.findVitalSignById ||
      !this.repository.updateVitalSign
    ) {
      throw new NotFoundException(
        'Chức năng cập nhật chỉ số sinh tồn chưa khả dụng',
      );
    }
    const existing = await this.repository.findVitalSignById(vitalId);
    if (!existing || existing.patientId !== patientId) {
      throw new NotFoundException('Không tìm thấy bản ghi chỉ số sinh tồn');
    }
    if (existing.emrId !== null) {
      throw new ForbiddenException(
        'Chỉ có thể chỉnh sửa chỉ số sinh tồn do gia đình tự ghi nhận',
      );
    }

    const merged = {
      systolicBp:
        dto.systolicBp !== undefined ? dto.systolicBp : existing.systolicBp,
      diastolicBp:
        dto.diastolicBp !== undefined ? dto.diastolicBp : existing.diastolicBp,
      heartRate:
        dto.heartRate !== undefined ? dto.heartRate : existing.heartRate,
      temperature:
        dto.temperature !== undefined
          ? dto.temperature
          : existing.temperature !== null
            ? Number(existing.temperature)
            : null,
      spo2: dto.spo2 !== undefined ? dto.spo2 : existing.spo2,
      respiratoryRate:
        dto.respiratoryRate !== undefined
          ? dto.respiratoryRate
          : existing.respiratoryRate,
      bloodGlucose:
        dto.bloodGlucose !== undefined
          ? dto.bloodGlucose
          : existing.bloodGlucose !== null
            ? Number(existing.bloodGlucose)
            : null,
    };

    if (!hasAnyVitalMetric(merged)) {
      throw new BadRequestException(
        'Vui lòng giữ lại ít nhất một chỉ số sinh tồn',
      );
    }

    const isAbnormalAlert = computeVitalAbnormalAlert(merged);
    const updated = await this.repository.updateVitalSign(
      vitalId,
      dto,
      isAbnormalAlert,
    );
    return this.serializeVitalSign(updated);
  }

  async deleteVitalSign(
    user: AuthenticatedUser,
    patientId: string,
    vitalId: string,
  ): Promise<SerializedVitalSign> {
    await this.assertPatientAccess(user, patientId);
    if (
      !this.repository.findVitalSignById ||
      !this.repository.deleteVitalSign
    ) {
      throw new NotFoundException(
        'Chức năng xóa chỉ số sinh tồn chưa khả dụng',
      );
    }
    const existing = await this.repository.findVitalSignById(vitalId);
    if (!existing || existing.patientId !== patientId) {
      throw new NotFoundException('Không tìm thấy bản ghi chỉ số sinh tồn');
    }
    if (existing.emrId !== null) {
      throw new ForbiddenException(
        'Không thể xóa chỉ số sinh tồn gắn với bệnh án của bác sĩ',
      );
    }
    const deleted = await this.repository.deleteVitalSign(vitalId);
    return this.serializeVitalSign(deleted);
  }
}
