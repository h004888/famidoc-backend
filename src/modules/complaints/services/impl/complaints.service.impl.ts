import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { getContractSignerRole } from '../../../../core/business/business-helpers';
import { EncounterRecordErrorCode } from '../../../../core/constants/error-codes.constant';
import { BaseApiException } from '../../../../core/exceptions/api.exception';
import { computeHomeVisitDeadlines } from '../../../encounters/utils/encounter-session-window.util';
import type { AuthenticatedUser } from '../../../../core/auth/authenticated-request';
import { StorageService } from '../../../../core/services/storage.service';
import { validateUploadedDocumentFile } from '../../../../core/validation/document-file.validator';
import {
  COMPLAINTS_REPOSITORY_TOKEN,
  type IComplaintsRepository,
  type ComplaintDetail,
  type ComplaintsSession,
} from '../../repositories/interfaces/complaints.repository.interface';
import { resolveDoctorAbsentEncounter } from '../../utils/doctor-absent-resolution';
import {
  buildComplaintCodePrefix,
  buildNextComplaintCode,
} from '../../utils/complaint-code';
import type { IComplaintsService } from '../interfaces/complaints.service.interface';
import type {
  ListComplaintsQueryDto,
  ResolveComplaintDto,
  SubmitIncidentComplaintDto,
} from '../../dtos/complaint.dto';

function resolveEvidenceExtension(file: Express.Multer.File): string {
  const mime = (file.mimetype || '').toLowerCase();
  const name = (file.originalname || '').toLowerCase();
  if (mime === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  if (mime === 'image/png' || name.endsWith('.png')) return 'png';
  if (
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    name.endsWith('.jpg') ||
    name.endsWith('.jpeg')
  ) {
    return 'jpg';
  }
  throw new BadRequestException(
    'Chỉ chấp nhận tệp bằng chứng định dạng PDF, PNG hoặc JPEG.',
  );
}

@Injectable()
export class ComplaintsServiceImpl implements IComplaintsService {
  private readonly logger = new Logger(ComplaintsServiceImpl.name);

  constructor(
    @Inject(COMPLAINTS_REPOSITORY_TOKEN)
    private readonly repository: IComplaintsRepository,
    private readonly storage: StorageService,
  ) {}

  listComplaints(actor: AuthenticatedUser, query: ListComplaintsQueryDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;
    const where: Prisma.ComplaintWhereInput = query.status
      ? { status: query.status }
      : {};

    if (actor.role === 'FAMILY_REP') {
      where.contract = { familyUnit: { representativeUserId: actor.id } };
    } else if (actor.role === 'DOCTOR') {
      where.contract = { doctor: { userId: actor.id } };
    } else if (actor.role === 'HEALTHCARE_FACILITY') {
      where.contract = { facility: { userId: actor.id } };
    } else if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Bạn không có quyền xem danh sách khiếu nại.',
      );
    }

    return this.repository.transaction(async (session) => {
      const { items, total } = await session.listComplaints(where, skip, limit);
      return { items, total, page, limit };
    });
  }

  async uploadComplaintEvidence(
    actor: AuthenticatedUser,
    file?: Express.Multer.File,
  ) {
    if (!['FAMILY_REP', 'DOCTOR'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ đại diện hộ gia đình hoặc bác sĩ mới được tải bằng chứng khiếu nại.',
      );
    }
    if (!file?.buffer?.length || file.buffer.length > 5 * 1024 * 1024) {
      throw new BadRequestException(
        'Tệp bằng chứng phải có dung lượng từ 1 byte đến 5 MB.',
      );
    }
    const extension = resolveEvidenceExtension(file);
    try {
      const evidenceKey = await this.storage.uploadFile(
        { ...file, originalname: `bang-chung.${extension}` },
        `${actor.id}/complaints`,
      );
      return { evidenceKey };
    } catch (error) {
      this.logger.error(
        `Tải tệp bằng chứng khiếu nại thất bại (user=${actor.id}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new ServiceUnavailableException(
        'Không tải được tệp bằng chứng lên kho lưu trữ. Vui lòng thử lại.',
      );
    }
  }

  submitIncidentComplaint(
    actor: AuthenticatedUser,
    dto: SubmitIncidentComplaintDto,
  ) {
    if (!['FAMILY_REP', 'DOCTOR'].includes(actor.role))
      throw new ForbiddenException(
        'Chỉ đại diện hộ gia đình hoặc bác sĩ phụ trách mới có thể gửi khiếu nại.',
      );
    return this.repository.transaction(async (session) => {
      const contract = await session.findContract(dto.contractId);
      if (!contract) throw new NotFoundException('Không tìm thấy hợp đồng.');
      getContractSignerRole(contract, actor);
      if (
        dto.encounterId &&
        !(await session.encounterBelongsToContract(
          dto.encounterId,
          contract.id,
        ))
      )
        throw new BadRequestException(
          'Lượt khám không thuộc hợp đồng đã chọn.',
        );
      if (
        actor.role === 'FAMILY_REP' &&
        dto.category === 'DOCTOR_ABSENT' &&
        dto.encounterId &&
        typeof session.findEncounterForNoShowCheck === 'function'
      ) {
        await this.assertDoctorAbsentComplaintEligible(session, dto.encounterId);
      }
      // Bằng chứng chỉ tham chiếu object đã tải trong vùng của người gửi, không nhận link tùy ý.
      const keys = dto.evidenceKeys ?? [];
      if (
        keys.some(
          (key) =>
            !key.startsWith(`${actor.id}/complaints/`) ||
            key.includes('..') ||
            key.includes('://'),
        )
      )
        throw new BadRequestException(
          'Đường dẫn tệp bằng chứng không thuộc vùng tải lên hợp lệ của bạn.',
        );
      if (!contract.doctor) {
        throw new BadRequestException('Hợp đồng chưa có bác sĩ phân công.');
      }
      const evidenceExists = await Promise.all(
        keys.map((key) => this.storage.objectExists(key)),
      );
      if (evidenceExists.includes(false))
        throw new BadRequestException('Có tệp bằng chứng chưa được tải lên.');
      const targetUserId =
        actor.role === 'DOCTOR'
          ? contract.familyUnit.representativeUserId
          : contract.doctor.userId;
      const familyName = (
        contract.familyUnit as {
          representativeUser?: { fullName?: string | null };
        }
      )?.representativeUser?.fullName;
      const codePrefix = buildComplaintCodePrefix(familyName);
      const existingCodes = session.findComplaintCodesByPrefix
        ? await session.findComplaintCodesByPrefix(codePrefix)
        : [];
      const complaintCode = buildNextComplaintCode(familyName, existingCodes);
      const item = await session.createComplaint({
        complaintCode,
        contractId: contract.id,
        encounterId: dto.encounterId,
        complainantUserId: actor.id,
        targetUserId,
        complaintCategory: dto.category,
        description: dto.description,
        evidenceAttachments: keys,
      });
      if (
        actor.role === 'FAMILY_REP' &&
        dto.category === 'DOCTOR_ABSENT' &&
        dto.encounterId
      ) {
        await session.markEncounterDisputed(dto.encounterId);
      }
      await session.recordComplaintEvent(
        actor.id,
        item.id,
        'SUBMIT_INCIDENT_COMPLAINT',
        contract,
      );
      return item;
    });
  }

  private async assertDoctorAbsentComplaintEligible(
    session: { findEncounterForNoShowCheck?: (id: string) => Promise<any> },
    encounterId: string,
  ): Promise<void> {
    const enc = await session.findEncounterForNoShowCheck!(encounterId);
    if (!enc) {
      return;
    }
    if (enc.encounterType !== 'HOME_VISIT') {
      if (!['CONFIRMED', 'IN_PROGRESS'].includes(enc.encounterStatus)) {
        const msg =
          'Chỉ có thể báo bác sĩ không đến cho ca tư vấn đã xác nhận hoặc đang diễn ra.';
        throw new BaseApiException({
          errorCode: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
          status: HttpStatus.CONFLICT,
          message: msg,
          detail: msg,
        });
      }
      return;
    }
    if (enc.familyConfirmedArrivalAt) {
      const msg =
        'Gia đình đã xác nhận bác sĩ có mặt, không thể báo bác sĩ không đến.';
      throw new BaseApiException({
        errorCode: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
        status: HttpStatus.CONFLICT,
        message: msg,
        detail: msg,
        conditions: [
          {
            code: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
            condition: 'Gia đình chưa xác nhận bác sĩ đến khám',
            message: msg,
          },
        ],
      });
    }
    if (enc.encounterStatus !== 'CONFIRMED') {
      const msg =
        'Ca khám không ở trạng thái đã xác nhận (CONFIRMED), không thể báo bác sĩ không đến.';
      throw new BaseApiException({
        errorCode: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
        status: HttpStatus.CONFLICT,
        message: msg,
        detail: msg,
        conditions: [
          {
            code: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
            condition:
              'Ca khám phải ở trạng thái CONFIRMED để báo bác sĩ không đến',
            message: msg,
          },
        ],
      });
    }
    const deadlines = computeHomeVisitDeadlines({
      scheduledDate: enc.scheduledDate,
      scheduledTime: enc.scheduledTime,
      slotWindow: enc.slotWindow,
    });
    if (Date.now() <= deadlines.sessionEndAt.getTime()) {
      const msg =
        'Chỉ có thể báo bác sĩ không đến thăm khám sau khi đã quá giờ kết thúc khung ca khám.';
      throw new BaseApiException({
        errorCode: EncounterRecordErrorCode.DOCTOR_ABSENT_BEFORE_SESSION_END,
        status: HttpStatus.BAD_REQUEST,
        message: msg,
        detail: msg,
        conditions: [
          {
            code: EncounterRecordErrorCode.DOCTOR_ABSENT_BEFORE_SESSION_END,
            condition:
              'Thời điểm hiện tại phải sau giờ kết thúc khung ca khám',
            message: msg,
          },
        ],
      });
    }
  }

  getComplaintDetail(actor: AuthenticatedUser, id: string) {
    return this.repository.transaction(async (session) => {
      const item = await session.findComplaint(id);
      this.assertComplaintAccess(item, actor);
      if (!item) throw new NotFoundException('Không tìm thấy khiếu nại.');
      // Chỉ trả các trường hiển thị công khai của hợp đồng, không trả nguyên đối tượng contract nội bộ.
      const { contract, ...detail } = item;
      return {
        ...detail,
        facilityId: contract.facilityId,
        doctorId: contract.doctorId,
        contract: {
          contractNumber: contract.contractNumber,
          careGroupName: contract.careGroupName ?? null,
          facility: { facilityName: contract.facility.facilityName },
          doctor: contract.doctor
            ? { doctorName: contract.doctor.doctorName }
            : null,
          familyUnit: contract.familyUnit
            ? {
                representativeUser: contract.familyUnit.representativeUser
                  ? {
                      id: contract.familyUnit.representativeUser.id,
                      fullName: contract.familyUnit.representativeUser.fullName,
                    }
                  : null,
              }
            : null,
        },
      };
    });
  }

  async downloadComplaintEvidence(
    actor: AuthenticatedUser,
    id: string,
    key: string,
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    const item = await this.repository.transaction((session) =>
      session.findComplaint(id),
    );
    this.assertComplaintAccess(item, actor);
    if (!item) throw new NotFoundException('Không tìm thấy khiếu nại.');

    const rawAttachments = item.evidenceAttachments;
    const rawDoctorAttachments = item.doctorEvidenceAttachments;
    const rawFamilyAttachments = item.familyEvidenceAttachments;
    const allowedKeys = [
      ...(Array.isArray(rawAttachments)
        ? rawAttachments.filter((entry): entry is string => typeof entry === 'string')
        : []),
      ...(Array.isArray(rawDoctorAttachments)
        ? rawDoctorAttachments.filter(
            (entry): entry is string => typeof entry === 'string',
          )
        : []),
      ...(Array.isArray(rawFamilyAttachments)
        ? rawFamilyAttachments.filter(
            (entry): entry is string => typeof entry === 'string',
          )
        : []),
    ];
    if (!allowedKeys.includes(key)) {
      throw new NotFoundException(
        'Không tìm thấy tệp bằng chứng trong hồ sơ khiếu nại này.',
      );
    }

    const downloaded = await this.storage.downloadFile(key);
    const fileName = key.split('/').pop() || 'bang-chung';
    const validated = validateUploadedDocumentFile(
      {
        buffer: downloaded.bytes,
        size: downloaded.bytes.length,
        originalname: fileName,
      },
      {
        label: 'Tệp bằng chứng',
        maxBytes: 5 * 1024 * 1024,
      },
    );
    return {
      buffer: validated.buffer,
      mimeType: validated.contentType,
      fileName,
    };
  }

  resolveComplaint(
    actor: AuthenticatedUser,
    id: string,
    dto: ResolveComplaintDto,
  ) {
    return this.repository.transaction(async (session) => {
      const item = await session.findComplaint(id);
      this.assertComplaintAccess(item, actor);
      if (!item) throw new NotFoundException('Không tìm thấy khiếu nại.');
      if (
        !['ADMIN', 'HEALTHCARE_FACILITY', 'DOCTOR', 'FAMILY_REP'].includes(
          actor.role,
        )
      )
        throw new ForbiddenException(
          'Bạn không có quyền xử lý hoặc phản hồi khiếu nại này.',
        );
      if (
        item.status === 'CLOSED' ||
        (item.status === 'RESOLVED' && dto.action !== 'CLOSE')
      )
        throw new ConflictException(
          'Khiếu nại này đã được giải quyết trước đó.',
        );
      const isDoctorFiled = item.complainantUser?.role === 'DOCTOR';
      const isPlatformComplaint =
        item.complaintCategory === 'PLATFORM_SYSTEM_ERROR';

      if (dto.action === 'DOCTOR_RESPONSE') {
        if (actor.role !== 'DOCTOR')
          throw new ForbiddenException(
            'Chỉ bác sĩ phụ trách mới được gửi giải trình cho khiếu nại này.',
          );
        if (isPlatformComplaint)
          throw new ConflictException(
            'Khiếu nại lỗi hệ thống/nền tảng do Admin xử lý trực tiếp, bác sĩ không cần gửi giải trình.',
          );
        if (isDoctorFiled)
          throw new ConflictException(
            'Hồ sơ này do chính bác sĩ gửi phản ánh, không cần gửi giải trình bác sĩ.',
          );
        if (item.status !== 'INVESTIGATING')
          throw new ConflictException(
            'Chỉ có thể gửi giải trình khi hồ sơ đang trong giai đoạn xác minh.',
          );
        if (item.doctorRespondedAt)
          throw new ConflictException(
            'Bác sĩ đã gửi giải trình cho hồ sơ khiếu nại này trước đó.',
          );
        const doctorKeys = dto.evidenceKeys ?? [];
        if (
          doctorKeys.some(
            (key) =>
              !key.startsWith(`${actor.id}/complaints/`) ||
              key.includes('..') ||
              key.includes('://'),
          )
        ) {
          throw new BadRequestException(
            'Đường dẫn tệp bằng chứng không thuộc vùng tải lên hợp lệ của bạn.',
          );
        }
        if (doctorKeys.length > 0) {
          const exists = await Promise.all(
            doctorKeys.map((key) => this.storage.objectExists(key)),
          );
          if (exists.includes(false)) {
            throw new BadRequestException(
              'Có tệp bằng chứng chưa được tải lên hợp lệ.',
            );
          }
        }
        const updated = await session.updateComplaint(id, {
          doctorResponse: dto.notes,
          doctorEvidenceAttachments: doctorKeys,
          doctorRespondedAt: new Date(),
        });
        await session.recordComplaintEvent(
          actor.id,
          id,
          'COMPLAINT_DOCTOR_RESPONSE',
          item.contract,
        );
        return updated;
      }
      if (dto.action === 'FAMILY_RESPONSE') {
        if (actor.role !== 'FAMILY_REP')
          throw new ForbiddenException(
            'Chỉ đại diện hộ gia đình mới được gửi giải trình cho phản ánh này.',
          );
        if (!isDoctorFiled)
          throw new ConflictException(
            'Hồ sơ này do hộ gia đình gửi khiếu nại, không dùng mục giải trình hộ gia đình.',
          );
        if (item.status !== 'INVESTIGATING')
          throw new ConflictException(
            'Chỉ có thể gửi giải trình khi hồ sơ đang trong giai đoạn Ban quản trị xem xét.',
          );
        if (item.familyRespondedAt)
          throw new ConflictException(
            'Gia đình đã gửi giải trình cho hồ sơ phản ánh này trước đó.',
          );
        const familyKeys = dto.evidenceKeys ?? [];
        if (
          familyKeys.some(
            (key) =>
              !key.startsWith(`${actor.id}/complaints/`) ||
              key.includes('..') ||
              key.includes('://'),
          )
        ) {
          throw new BadRequestException(
            'Đường dẫn tệp bằng chứng không thuộc vùng tải lên hợp lệ của bạn.',
          );
        }
        if (familyKeys.length > 0) {
          const exists = await Promise.all(
            familyKeys.map((key) => this.storage.objectExists(key)),
          );
          if (exists.includes(false)) {
            throw new BadRequestException(
              'Có tệp bằng chứng chưa được tải lên hợp lệ.',
            );
          }
        }
        const updated = await session.updateComplaint(id, {
          familyResponse: dto.notes,
          familyEvidenceAttachments: familyKeys,
          familyRespondedAt: new Date(),
        });
        await session.recordComplaintEvent(
          actor.id,
          id,
          'COMPLAINT_FAMILY_RESPONSE',
          item.contract,
        );
        return updated;
      }
      if (dto.action === 'FACILITY_RESPONSE') {
        if (actor.role !== 'HEALTHCARE_FACILITY')
          throw new ForbiddenException(
            'Chỉ Cơ sở y tế phụ trách mới được gửi biên bản xác minh.',
          );
        if (isPlatformComplaint)
          throw new ConflictException(
            'Khiếu nại lỗi hệ thống/nền tảng do Admin xử lý và gửi kết quả giải quyết trực tiếp cho gia đình.',
          );
        if (isDoctorFiled)
          throw new ConflictException(
            'Hồ sơ do bác sĩ phản ánh hộ gia đình được Admin xử lý trực tiếp; Cơ sở y tế chỉ nắm bắt thông tin theo dõi.',
          );
        if (item.status !== 'INVESTIGATING')
          throw new ConflictException(
            'Admin cần xác nhận khiếu nại trước khi Cơ sở y tế gửi xác minh.',
          );
        if (item.facilityReviewedAt)
          throw new ConflictException(
            'Cơ sở y tế đã gửi biên bản xác minh trước đó.',
          );
        const updated = await session.updateComplaint(id, {
          facilityResponse: dto.notes,
          facilityReviewedById: actor.id,
          facilityReviewedAt: new Date(),
        });
        await session.recordComplaintEvent(
          actor.id,
          id,
          'COMPLAINT_FACILITY_RESPONSE',
          item.contract,
        );
        return updated;
      }
      if (dto.action === 'CLOSE') {
        const isComplainantConfirming =
          (actor.role === 'FAMILY_REP' && !isDoctorFiled) ||
          (actor.role === 'DOCTOR' && isDoctorFiled);
        if (actor.role !== 'ADMIN' && !isComplainantConfirming)
          throw new ForbiddenException(
            'Chỉ Quản trị viên hoặc người gửi phản ánh mới có quyền xác nhận đóng hồ sơ.',
          );
        if (item.status !== 'RESOLVED')
          throw new ConflictException(
            'Cần gửi kết quả giải quyết trước khi đóng hồ sơ khiếu nại.',
          );
        const updated = await session.updateComplaint(id, { status: 'CLOSED' });
        // Dữ liệu cũ (kết quả giải quyết trước khi có bước này) vẫn được giải phóng khi đóng hồ sơ.
        await this.releaseDoctorAbsentEncounter(
          session,
          item,
          item.resolutionOutcome,
        );
        await session.recordComplaintEvent(
          actor.id,
          id,
          actor.role === 'FAMILY_REP'
            ? 'FAMILY_CONFIRM_CLOSE_COMPLAINT'
            : actor.role === 'DOCTOR'
              ? 'DOCTOR_CONFIRM_CLOSE_COMPLAINT'
              : 'CLOSE_COMPLAINT',
          item.contract,
        );
        return updated;
      }
      if (actor.role !== 'ADMIN')
        throw new ForbiddenException(
          'Chỉ Quản trị viên mới có quyền gửi kết quả giải quyết cuối cùng.',
        );
      if (dto.action === 'INVESTIGATE') {
        if (item.status !== 'SUBMITTED')
          throw new ConflictException(
            'Khiếu nại không ở trạng thái chờ Admin xác nhận.',
          );
        const updated = await session.updateComplaint(id, {
          status: 'INVESTIGATING',
        });
        await session.recordComplaintEvent(
          actor.id,
          id,
          'INVESTIGATE_COMPLAINT',
          item.contract,
        );
        return updated;
      }
      // Khiếu nại khám chữa/dịch vụ từ Gia đình bắt buộc CSYT xác minh trước;
      // lỗi hệ thống/nền tảng (PLATFORM_SYSTEM_ERROR) hoặc phản ánh từ Bác sĩ do Admin giải quyết trực tiếp.
      if (
        item.status !== 'INVESTIGATING' ||
        (!isDoctorFiled && !isPlatformComplaint && !item.facilityReviewedAt)
      )
        throw new ConflictException(
          'Cần có biên bản xác minh từ Cơ sở y tế trước khi giải quyết khiếu nại.',
        );
      const updated = await session.updateComplaint(id, {
        status: 'RESOLVED',
        resolutionOutcome: dto.outcome,
        resolutionNotes: dto.notes,
        resolvedAt: new Date(),
        resolvedByUserId: actor.id,
      });
      await this.releaseDoctorAbsentEncounter(session, item, dto.outcome);
      await session.recordComplaintEvent(
        actor.id,
        id,
        'RESOLVE_COMPLAINT',
        item.contract,
      );
      return updated;
    });
  }

  // Khiếu nại "bác sĩ không đến" đã đưa ca khám vào DISPUTED; phán quyết phải đưa ca ra khỏi trạng thái này.
  private async releaseDoctorAbsentEncounter(
    session: ComplaintsSession,
    item: ComplaintDetail,
    outcome: string | null | undefined,
  ) {
    if (item.complaintCategory !== 'DOCTOR_ABSENT' || !item.encounterId) return;
    if (!session.findDisputedEncounter || !session.settleDisputedEncounter)
      return;
    const encounter = await session.findDisputedEncounter(item.encounterId);
    if (!encounter || encounter.encounterStatus !== 'DISPUTED') return;
    const next = resolveDoctorAbsentEncounter(outcome, encounter);
    const settled = await session.settleDisputedEncounter(
      encounter.id,
      next.status,
      next.refundQuota
        ? {
            contractId: encounter.contractId,
            encounterType: encounter.encounterType,
          }
        : null,
    );
    const shouldAutoScheduleMakeup =
      outcome === 'SERVICE_CORRECTION' ||
      (outcome === 'WARNING' && encounter.encounterType === 'HOME_VISIT');
    if (
      settled &&
      shouldAutoScheduleMakeup &&
      session.scheduleMakeupEncounter
    ) {
      await session.scheduleMakeupEncounter(encounter.id, {
        complaintId: item.id,
        complaintCode: item.complaintCode,
      });
    }
  }

  private assertComplaintAccess(
    item: ComplaintDetail | null,
    actor: AuthenticatedUser,
  ) {
    if (!item) throw new NotFoundException('Không tìm thấy khiếu nại.');
    try {
      getContractSignerRole(item.contract, actor);
    } catch {
      throw new NotFoundException('Không tìm thấy khiếu nại.');
    }
  }
}
