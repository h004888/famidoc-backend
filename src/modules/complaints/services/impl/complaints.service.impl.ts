import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { getContractSignerRole } from '../../../../core/business/business-helpers';
import { PrismaService } from '../../../../core/database/prisma.service';
import {
  ComplaintErrorCode,
  EncounterRecordErrorCode,
} from '../../../../core/constants/error-codes.constant';
import { BaseApiException } from '../../../../core/exceptions/api.exception';
import {
  dispatchNotificationEmailsSafely,
  type MailerSenderLike,
  type NotificationEmailItem,
} from '../../../../core/mailer/notification-email.helper';
import {
  computeHomeVisitDeadlines,
  computeVideoSessionDeadlines,
} from '../../../encounters/utils/encounter-session-window.util';
import type { AuthenticatedUser } from '../../../../core/auth/authenticated-request';
import { StorageService } from '../../../../core/services/storage.service';
import { validateUploadedDocumentFile } from '../../../../core/validation/document-file.validator';
import {
  COMPLAINTS_REPOSITORY_TOKEN,
  type IComplaintsRepository,
  type ComplaintDetail,
  type ComplaintsSession,
} from '../../repositories/interfaces/complaints.repository.interface';
import {
  FACILITY_REVIEW_SLA_MS,
  allowedContractCategories,
  isHiddenPlatformComplaint,
  visiblePlatformComplaintFilter,
} from '../../utils/complaint-policy';
import { resolveDoctorAbsentEncounter } from '../../utils/doctor-absent-resolution';
import {
  buildComplaintCodePrefix,
  buildNextComplaintCode,
} from '../../utils/complaint-code';
import type { IComplaintsService } from '../interfaces/complaints.service.interface';
import {
  FACILITY_B2B_COMPLAINT_CATEGORIES,
  type ListComplaintsQueryDto,
  type PostComplaintMessageDto,
  type ResolveComplaintDto,
  type SubmitIncidentComplaintDto,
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
    @Optional()
    private readonly prisma?: PrismaService,
    @Optional()
    @Inject('MAILER_SERVICE')
    private readonly mailer?: MailerSenderLike,
  ) {}

  listComplaints(actor: AuthenticatedUser, query: ListComplaintsQueryDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;
    const where: Prisma.ComplaintWhereInput = query.status
      ? { status: query.status }
      : {};

    if (actor.role === 'FAMILY_REP') {
      where.contract = {
        familyUnit: { representativeUserId: actor.id },
        ...(query.contractId ? { id: query.contractId } : {}),
      };
    } else if (actor.role === 'DOCTOR') {
      where.contract = { doctor: { userId: actor.id } };
    } else if (actor.role === 'HEALTHCARE_FACILITY') {
      where.OR = [
        { contract: { facility: { userId: actor.id } } },
        { b2bContract: { facility: { userId: actor.id } } },
      ];
    } else if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Bạn không có quyền xem danh sách khiếu nại.',
      );
    }

    const platformFilter = visiblePlatformComplaintFilter(actor);
    if (platformFilter) {
      where.AND = [...(Array.isArray(where.AND) ? where.AND : []), platformFilter];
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
    if (
      !['FAMILY_REP', 'DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN'].includes(
        actor.role,
      )
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền tải tệp bằng chứng khiếu nại.',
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

  async submitIncidentComplaint(
    actor: AuthenticatedUser,
    dto: SubmitIncidentComplaintDto,
  ) {
    if (!['FAMILY_REP', 'DOCTOR', 'HEALTHCARE_FACILITY'].includes(actor.role))
      throw new ForbiddenException(
        'Chỉ đại diện hộ gia đình, bác sĩ phụ trách hoặc cơ sở y tế mới có thể gửi khiếu nại.',
      );
    if (dto.category === 'PLATFORM_SYSTEM_ERROR') {
      const msg =
        'Lỗi kỹ thuật của nền tảng (gọi video, nhắn tin, lưu hồ sơ) không gửi qua khiếu nại. Vui lòng dùng nút "Báo lỗi kỹ thuật" ngay tại màn hình gặp lỗi.';
      throw new BaseApiException({
        errorCode: ComplaintErrorCode.COMPLAINT_PLATFORM_ERROR_USE_TECHNICAL_ISSUE,
        status: HttpStatus.BAD_REQUEST,
        message: msg,
        detail: msg,
        conditions: [
          {
            code: ComplaintErrorCode.COMPLAINT_PLATFORM_ERROR_USE_TECHNICAL_ISSUE,
            condition: 'Lỗi nền tảng được báo qua chức năng báo lỗi kỹ thuật',
            message: msg,
          },
        ],
      });
    }
    const emailQueue: NotificationEmailItem[] = [];
    const created = await this.repository.transaction(async (session) => {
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
      if (keys.length > 0) {
        const evidenceExists = await Promise.all(
          keys.map((key) => this.storage.objectExists(key)),
        );
        if (evidenceExists.includes(false))
          throw new BadRequestException('Có tệp bằng chứng chưa được tải lên.');
      }

      // Nhánh riêng: Cơ sở y tế khiếu nại / thương lượng với Nền tảng về hợp đồng 2 bên B2B (hạng CSYT, giá tiền, sửa đổi điều khoản).
      if (actor.role === 'HEALTHCARE_FACILITY') {
        if (!dto.b2bContractId) {
          throw new BadRequestException(
            'Vui lòng chọn hợp đồng hợp tác 2 bên (B2B) cần khiếu nại / trao đổi.',
          );
        }
        if (
          !(FACILITY_B2B_COMPLAINT_CATEGORIES as readonly string[]).includes(
            dto.category,
          )
        ) {
          throw new BadRequestException(
            'Danh mục khiếu nại không áp dụng cho hợp đồng 2 bên của Cơ sở y tế.',
          );
        }
        const b2bContract = session.findB2bContract
          ? await session.findB2bContract(dto.b2bContractId)
          : null;
        if (!b2bContract) {
          throw new NotFoundException('Không tìm thấy hợp đồng 2 bên B2B.');
        }
        if (b2bContract.facility.userId !== actor.id) {
          throw new ForbiddenException(
            'Bạn chỉ được gửi khiếu nại cho hợp đồng 2 bên của chính cơ sở mình.',
          );
        }
        const facilityName = b2bContract.facility.facilityName;
        const codePrefix = buildComplaintCodePrefix(facilityName);
        const existingCodes = session.findComplaintCodesByPrefix
          ? await session.findComplaintCodesByPrefix(codePrefix)
          : [];
        const complaintCode = buildNextComplaintCode(
          facilityName,
          existingCodes,
        );
        const item = await session.createComplaint({
          complaintCode,
          b2bContractId: b2bContract.id,
          complainantUserId: actor.id,
          complaintCategory: dto.category,
          description: dto.description,
          evidenceAttachments: keys,
        });
        if (session.recordB2bComplaintEvent) {
          await session.recordB2bComplaintEvent(
            actor.id,
            item.id,
            'SUBMIT_B2B_COMPLAINT',
            b2bContract,
          );
        }
        const adminEmails = session.listActiveAdminEmails
          ? await session.listActiveAdminEmails()
          : [];
        if (adminEmails.length > 0 && this.mailer) {
          void this.sendFacilityComplaintToAdminsEmail({
            complaintCode: item.complaintCode,
            facilityName,
            contractCode: b2bContract.contractCode,
            description: dto.description,
            recipients: adminEmails,
          });
        }
        return item;
      }

      if (!allowedContractCategories(actor.role).includes(dto.category)) {
        const msg =
          actor.role === 'FAMILY_REP'
            ? 'Danh mục này không áp dụng cho khiếu nại của hộ gia đình. Vui lòng chọn danh mục về bác sĩ, dịch vụ hoặc lỗi nền tảng.'
            : 'Danh mục này không áp dụng cho phản ánh của bác sĩ. Vui lòng chọn danh mục về gia đình hoặc lỗi nền tảng.';
        throw new BaseApiException({
          errorCode: ComplaintErrorCode.COMPLAINT_CATEGORY_NOT_ALLOWED_FOR_ROLE,
          status: HttpStatus.BAD_REQUEST,
          message: msg,
          detail: msg,
          conditions: [
            {
              code: ComplaintErrorCode.COMPLAINT_CATEGORY_NOT_ALLOWED_FOR_ROLE,
              condition: 'Danh mục khiếu nại phải thuộc nhóm của vai trò người gửi',
              message: msg,
            },
          ],
        });
      }
      if (!dto.contractId) {
        throw new BadRequestException(
          'Vui lòng chọn hợp đồng dịch vụ y tế liên quan đến khiếu nại.',
        );
      }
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
      let checkedEncounter: any = null;
      if (
        dto.encounterId &&
        typeof session.findEncounterForNoShowCheck === 'function'
      ) {
        if (actor.role === 'FAMILY_REP' && dto.category === 'DOCTOR_ABSENT') {
          checkedEncounter = await this.assertDoctorAbsentComplaintEligible(
            session,
            dto.encounterId,
          );
        } else {
          checkedEncounter = await session.findEncounterForNoShowCheck(
            dto.encounterId,
          );
        }
      }
      if (!contract.doctor) {
        throw new BadRequestException('Hợp đồng chưa có bác sĩ phân công.');
      }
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
        dto.category === 'PLATFORM_SYSTEM_ERROR'
          ? { excludeFacilityAndDoctor: true }
          : undefined,
      );
      if (
        checkedEncounter?.encounterType === 'TELEHEALTH' ||
        dto.category === 'PLATFORM_SYSTEM_ERROR'
      ) {
        this.enqueueComplaintParticipantsEmail(
          emailQueue,
          contract,
          actor.id,
          item.id,
          'Có khiếu nại / sự cố Tư vấn Video mới',
          `Hồ sơ khiếu nại ${complaintCode} vừa được gửi trên hệ thống. Vui lòng kiểm tra chi tiết trên FamiDoc.`,
          'SUBMIT_INCIDENT_COMPLAINT',
        );
      }
      return item;
    });
    await dispatchNotificationEmailsSafely({
      mailer: this.mailer,
      prisma: this.prisma,
      logger: this.logger,
      items: emailQueue,
    });
    return created;
  }

  private async assertDoctorAbsentComplaintEligible(
    session: { findEncounterForNoShowCheck?: (id: string) => Promise<any> },
    encounterId: string,
  ): Promise<any> {
    const enc = await session.findEncounterForNoShowCheck!(encounterId);
    if (!enc) {
      return null;
    }
    if (enc.encounterType === 'TELEHEALTH') {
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
      if (enc.telehealthSession?.doctorJoinedAt) {
        const msg =
          'Bác sĩ đã mở phòng và tham gia buổi Tư vấn Video, không thể báo bác sĩ không đến.';
        throw new BaseApiException({
          errorCode: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
          status: HttpStatus.CONFLICT,
          message: msg,
          detail: msg,
        });
      }
      const deadlines = computeVideoSessionDeadlines({
        scheduledDate: enc.scheduledDate,
        scheduledTime: enc.scheduledTime,
        slotWindow: enc.slotWindow,
      });
      if (Date.now() <= deadlines.windowEndAt.getTime()) {
        const msg =
          'Chỉ có thể báo bác sĩ không đến Tư vấn Video sau khi đã quá thời hạn mở phòng của khung ca khám.';
        throw new BaseApiException({
          errorCode: EncounterRecordErrorCode.DOCTOR_ABSENT_BEFORE_SESSION_END,
          status: HttpStatus.BAD_REQUEST,
          message: msg,
          detail: msg,
          conditions: [
            {
              code: EncounterRecordErrorCode.DOCTOR_ABSENT_BEFORE_SESSION_END,
              condition:
                'Thời điểm hiện tại phải sau thời hạn mở phòng của khung ca Tư vấn Video',
              message: msg,
            },
          ],
        });
      }
      return enc;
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
      return enc;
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
      cancelReason: (enc as { cancelReason?: string | null }).cancelReason,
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
    return enc;
  }

  getComplaintDetail(actor: AuthenticatedUser, id: string) {
    return this.repository.transaction(async (session) => {
      const item = await session.findComplaint(id);
      this.assertComplaintAccess(item, actor);
      if (!item) throw new NotFoundException('Không tìm thấy khiếu nại.');
      const investigatedAt =
        item.status === 'INVESTIGATING' && session.findInvestigatedAt
          ? await session.findInvestigatedAt(id)
          : null;
      // Chỉ trả các trường hiển thị công khai của hợp đồng, không trả nguyên đối tượng contract nội bộ.
      const { contract, b2bContract, ...detail } = item;
      return {
        ...detail,
        investigatedAt,
        facilityReviewDueAt: investigatedAt
          ? new Date(investigatedAt.getTime() + FACILITY_REVIEW_SLA_MS)
          : null,
        facilityId: contract?.facilityId ?? b2bContract?.facilityId ?? null,
        doctorId: contract?.doctorId ?? null,
        contract: contract
          ? {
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
                          fullName:
                            contract.familyUnit.representativeUser.fullName,
                        }
                      : null,
                  }
                : null,
            }
          : null,
        b2bContract: b2bContract
          ? {
              id: b2bContract.id,
              contractCode: b2bContract.contractCode,
              status: b2bContract.status,
              platformCommissionRate: Number(
                b2bContract.platformCommissionRate,
              ),
              facilityRevenueRate: Number(b2bContract.facilityRevenueRate),
              startDate: b2bContract.startDate,
              endDate: b2bContract.endDate,
              revisionReason: b2bContract.revisionReason ?? null,
              facility: {
                id: b2bContract.facility.id,
                facilityName: b2bContract.facility.facilityName,
                facilityTier: b2bContract.facility.facilityTier,
              },
            }
          : null,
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
    const messageAttachments = Array.isArray(item.messages)
      ? item.messages.flatMap((msg) =>
          Array.isArray(msg.attachmentKeys)
            ? msg.attachmentKeys.filter(
                (entry): entry is string => typeof entry === 'string',
              )
            : [],
        )
      : [];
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
      ...messageAttachments,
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

  async resolveComplaint(
    actor: AuthenticatedUser,
    id: string,
    dto: ResolveComplaintDto,
  ) {
    const emailQueue: NotificationEmailItem[] = [];

    let investigateEmailContext: {
      direction: 'FAMILY_TO_PROVIDER' | 'DOCTOR_TO_FAMILY';
      complaintCode: string;
      category: string;
      description: string;
      contractNumber: string;
      familyName: string;
      doctorName: string;
      facilityName: string;
      recipients: string[];
    } | null = null;

    let b2bResolvedEmailContext: {
      complaintCode: string;
      facilityName: string;
      contractCode: string;
      resolutionNotes: string;
      recipients: string[];
    } | null = null;
    const result = await this.repository.transaction(async (session) => {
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
      const isFacilityB2bFiled =
        item.complainantUser?.role === 'HEALTHCARE_FACILITY' ||
        Boolean(item.b2bContractId);
      const isPlatformComplaint =
        item.complaintCategory === 'PLATFORM_SYSTEM_ERROR';

      const shouldNotifyVideoComplaintEmail =
        (item as { encounter?: { encounterType?: string | null } | null })
          .encounter?.encounterType === 'TELEHEALTH' || isPlatformComplaint;

      const recordEvent = async (action: string) => {
        if (item.b2bContract && session.recordB2bComplaintEvent) {
          await session.recordB2bComplaintEvent(
            actor.id,
            id,
            action,
            item.b2bContract,
          );
          return;
        }
        if (item.contract) {
          await session.recordComplaintEvent(
            actor.id,
            id,
            action,
            item.contract,
            isPlatformComplaint
              ? { excludeFacilityAndDoctor: true }
              : undefined,
          );
          if (shouldNotifyVideoComplaintEmail) {
            this.enqueueComplaintParticipantsEmail(
              emailQueue,
              item.contract,
              actor.id,
              id,
              `Cập nhật khiếu nại ${item.complaintCode ?? ''}`.trim(),
              dto.notes?.trim()
                ? `Hồ sơ khiếu nại ${item.complaintCode ?? ''} vừa được cập nhật (${action}): ${dto.notes.trim()}`
                : `Hồ sơ khiếu nại ${item.complaintCode ?? ''} vừa có cập nhật mới (${action}).`,
              action,
            );
          }
        }
      };

      if (dto.action === 'DOCTOR_RESPONSE') {
        if (actor.role !== 'DOCTOR')
          throw new ForbiddenException(
            'Chỉ bác sĩ phụ trách mới được gửi giải trình cho khiếu nại này.',
          );
        if (isPlatformComplaint || isFacilityB2bFiled)
          throw new ConflictException(
            'Khiếu nại này do Admin xử lý trực tiếp, bác sĩ không cần gửi giải trình.',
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
        await recordEvent('COMPLAINT_DOCTOR_RESPONSE');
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
        await recordEvent('COMPLAINT_FAMILY_RESPONSE');
        return updated;
      }
      if (dto.action === 'FACILITY_RESPONSE') {
        if (actor.role !== 'HEALTHCARE_FACILITY')
          throw new ForbiddenException(
            'Chỉ Cơ sở y tế phụ trách mới được gửi biên bản xác minh.',
          );
        if (isFacilityB2bFiled)
          throw new ConflictException(
            'Với khiếu nại hợp đồng 2 bên do Cơ sở y tế gửi lên nền tảng, vui lòng dùng khung trao đổi trực tiếp với Admin.',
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
        await recordEvent('COMPLAINT_FACILITY_RESPONSE');
        return updated;
      }
      if (dto.action === 'CLOSE') {
        const isComplainantConfirming =
          (actor.role === 'FAMILY_REP' && !isDoctorFiled && !isFacilityB2bFiled) ||
          (actor.role === 'DOCTOR' && isDoctorFiled) ||
          (actor.role === 'HEALTHCARE_FACILITY' && isFacilityB2bFiled);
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
          dto.recoveryMode,
          dto.makeupGraceDays,
          emailQueue,
        );
        await recordEvent(
          actor.role === 'FAMILY_REP'
            ? 'FAMILY_CONFIRM_CLOSE_COMPLAINT'
            : actor.role === 'DOCTOR'
              ? 'DOCTOR_CONFIRM_CLOSE_COMPLAINT'
              : actor.role === 'HEALTHCARE_FACILITY'
                ? 'FACILITY_CONFIRM_CLOSE_COMPLAINT'
                : 'CLOSE_COMPLAINT',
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
        await recordEvent('INVESTIGATE_COMPLAINT');

        // 1. Gia đình gửi phản ánh về bác sĩ/dịch vụ -> gửi mail cho CSYT và Bác sĩ (không gửi nếu là lỗi nền tảng).
        if (
          !isPlatformComplaint &&
          !isDoctorFiled &&
          !isFacilityB2bFiled &&
          item.contract
        ) {
          const facilityEmail =
            item.contract.facility?.contactEmail?.trim() ||
            item.contract.facility?.user?.email?.trim() ||
            '';
          const doctorEmail = item.contract.doctor?.user?.email?.trim() || '';
          const recipients = [
            ...new Set([facilityEmail, doctorEmail].filter(Boolean)),
          ];
          if (recipients.length > 0) {
            investigateEmailContext = {
              direction: 'FAMILY_TO_PROVIDER',
              complaintCode: item.complaintCode,
              category: item.complaintCategory,
              description: item.description,
              contractNumber: item.contract.contractNumber,
              familyName:
                item.contract.familyUnit?.representativeUser?.fullName?.trim() ||
                item.contract.careGroupName?.trim() ||
                'Hộ gia đình',
              doctorName:
                item.contract.doctor?.doctorName?.trim() || 'Bác sĩ phụ trách',
              facilityName:
                item.contract.facility?.facilityName?.trim() || 'Cơ sở y tế',
              recipients,
            };
          }
        }

        // 2. Bác sĩ gửi phản ánh về hộ gia đình -> gửi mail cho Gia đình mời vào giải trình trong 24h.
        if (!isPlatformComplaint && isDoctorFiled && item.contract) {
          const familyEmail =
            item.contract.familyUnit?.representativeUser?.email?.trim() || '';
          if (familyEmail) {
            investigateEmailContext = {
              direction: 'DOCTOR_TO_FAMILY',
              complaintCode: item.complaintCode,
              category: item.complaintCategory,
              description: item.description,
              contractNumber: item.contract.contractNumber,
              familyName:
                item.contract.familyUnit?.representativeUser?.fullName?.trim() ||
                item.contract.careGroupName?.trim() ||
                'Hộ gia đình',
              doctorName:
                item.contract.doctor?.doctorName?.trim() || 'Bác sĩ phụ trách',
              facilityName:
                item.contract.facility?.facilityName?.trim() || 'Cơ sở y tế',
              recipients: [familyEmail],
            };
          }
        }
        return updated;
      }
      // Khiếu nại khám chữa/dịch vụ từ Gia đình bắt buộc CSYT xác minh trước;
      // lỗi hệ thống/nền tảng (PLATFORM_SYSTEM_ERROR), phản ánh từ Bác sĩ, hoặc khiếu nại HĐ 2 bên từ CSYT do Admin giải quyết trực tiếp.
      if (item.status !== 'INVESTIGATING')
        throw new ConflictException(
          'Khiếu nại phải đang trong giai đoạn xác minh mới có thể giải quyết.',
        );
      if (
        dto.makeupGraceDays &&
        !(
          item.complaintCategory === 'DOCTOR_ABSENT' &&
          item.encounterId &&
          (dto.outcome === 'WARNING' ||
            dto.outcome === 'SERVICE_CORRECTION' ||
            dto.outcome === 'ACCEPTED_REASON')
        )
      ) {
        const msg =
          'Chỉ được gia hạn thời gian khám bù với khiếu nại "bác sĩ không đến" có kết quả Nhắc nhở, Khắc phục dịch vụ hoặc Lý do chính đáng (ca khám được hoàn lượt).';
        throw new BaseApiException({
          errorCode: ComplaintErrorCode.COMPLAINT_MAKEUP_GRACE_NOT_ALLOWED,
          status: HttpStatus.BAD_REQUEST,
          message: msg,
          detail: msg,
          conditions: [
            {
              code: ComplaintErrorCode.COMPLAINT_MAKEUP_GRACE_NOT_ALLOWED,
              condition:
                'Khiếu nại DOCTOR_ABSENT có ca khám và kết quả WARNING, SERVICE_CORRECTION hoặc ACCEPTED_REASON',
              message: msg,
            },
          ],
        });
      }
      const needsFacilityReview =
        !isDoctorFiled &&
        !isPlatformComplaint &&
        !isFacilityB2bFiled &&
        !item.facilityReviewedAt;
      let resolvedWithoutFacility = false;
      if (needsFacilityReview) {
        if (!dto.skipFacilityReview) {
          const msg =
            'Cần có biên bản xác minh từ Cơ sở y tế trước khi giải quyết khiếu nại. Nếu Cơ sở y tế không phản hồi sau 24 giờ, Admin có thể giải quyết theo hồ sơ hiện có.';
          throw new BaseApiException({
            errorCode: ComplaintErrorCode.COMPLAINT_FACILITY_REVIEW_REQUIRED,
            status: HttpStatus.CONFLICT,
            message: msg,
            detail: msg,
            conditions: [
              {
                code: ComplaintErrorCode.COMPLAINT_FACILITY_REVIEW_REQUIRED,
                condition: 'Cơ sở y tế đã gửi biên bản xác minh',
                message: msg,
              },
            ],
          });
        }
        const investigatedAt = session.findInvestigatedAt
          ? await session.findInvestigatedAt(id)
          : null;
        const dueAt = investigatedAt
          ? investigatedAt.getTime() + FACILITY_REVIEW_SLA_MS
          : null;
        if (dueAt === null || Date.now() < dueAt) {
          const msg = dueAt
            ? `Cơ sở y tế còn thời hạn gửi biên bản xác minh đến ${new Date(dueAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}. Chỉ được giải quyết khi chưa có biên bản sau thời hạn này.`
            : 'Không xác định được thời điểm Admin xác nhận khiếu nại nên chưa thể bỏ qua bước xác minh của Cơ sở y tế.';
          throw new BaseApiException({
            errorCode:
              ComplaintErrorCode.COMPLAINT_FACILITY_REVIEW_SLA_NOT_ELAPSED,
            status: HttpStatus.CONFLICT,
            message: msg,
            detail: msg,
            conditions: [
              {
                code: ComplaintErrorCode.COMPLAINT_FACILITY_REVIEW_SLA_NOT_ELAPSED,
                condition:
                  'Đã quá 24 giờ kể từ khi Admin xác nhận mà chưa có biên bản xác minh',
                message: msg,
              },
            ],
          });
        }
        resolvedWithoutFacility = true;
      }
      const updated = await session.updateComplaint(id, {
        status: 'RESOLVED',
        resolutionOutcome: dto.outcome,
        resolutionNotes: resolvedWithoutFacility
          ? `[Giải quyết theo hồ sơ hiện có: Cơ sở y tế chưa gửi biên bản xác minh sau 24 giờ] ${dto.notes ?? ''}`
          : dto.notes,
        resolvedAt: new Date(),
        resolvedByUserId: actor.id,
      });
      await this.releaseDoctorAbsentEncounter(
        session,
        item,
        dto.outcome,
        dto.recoveryMode,
        dto.makeupGraceDays,
        emailQueue,
      );
      await recordEvent('RESOLVE_COMPLAINT');

      if (isFacilityB2bFiled && item.b2bContract) {
        const facilityEmail =
          item.b2bContract.facility?.contactEmail?.trim() ||
          item.b2bContract.facility?.user?.email?.trim() ||
          '';
        if (facilityEmail) {
          b2bResolvedEmailContext = {
            complaintCode: item.complaintCode,
            facilityName: item.b2bContract.facility.facilityName,
            contractCode: item.b2bContract.contractCode,
            resolutionNotes: dto.notes ?? '',
            recipients: [facilityEmail],
          };
        }
      }
      return updated;
    });
    await dispatchNotificationEmailsSafely({
      mailer: this.mailer,
      prisma: this.prisma,
      logger: this.logger,
      items: emailQueue,
    });
    if (investigateEmailContext && this.mailer) {
      await this.sendComplaintForwardEmails(investigateEmailContext);
    }
    if (b2bResolvedEmailContext && this.mailer) {
      await this.sendB2bResolvedToFacilityEmail(b2bResolvedEmailContext);
    }
    return result;
  }

  private async sendComplaintForwardEmails(ctx: {
    direction: 'FAMILY_TO_PROVIDER' | 'DOCTOR_TO_FAMILY';
    complaintCode: string;
    category: string;
    description: string;
    contractNumber: string;
    familyName: string;
    doctorName: string;
    facilityName: string;
    recipients: string[];
  }) {
    if (!this.mailer || ctx.recipients.length === 0) return;
    const escapedDesc = ctx.description
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const slaNoticeText =
      'Lưu ý về thời hạn phản hồi (24 giờ): Vui lòng đăng nhập cổng FamiDoc để kiểm tra thông tin và gửi giải trình trong vòng 24 giờ kể từ khi nhận được email này. Nếu quá thời hạn 24 giờ mà hệ thống chưa ghi nhận phản hồi, Ban quản trị FamiDoc sẽ căn cứ vào hồ sơ và bằng chứng hiện có để đưa ra phương án xử lý cuối cùng, và các bên liên quan có trách nhiệm tuân thủ quyết định của nền tảng.';
    const slaNoticeHtml =
      '<p style="margin-top:12px;padding:12px;background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;color:#92400e;"><strong>Lưu ý về thời hạn phản hồi (24 giờ):</strong> Vui lòng đăng nhập cổng FamiDoc để kiểm tra thông tin và gửi giải trình trong vòng <strong>24 giờ</strong> kể từ khi nhận được email này. Nếu quá thời hạn 24 giờ mà hệ thống chưa ghi nhận phản hồi, Ban quản trị FamiDoc sẽ căn cứ vào hồ sơ và bằng chứng hiện có để đưa ra phương án xử lý cuối cùng, và các bên liên quan có trách nhiệm tuân thủ quyết định của nền tảng.</p>';

    const isDoctorToFamily = ctx.direction === 'DOCTOR_TO_FAMILY';
    const subject = isDoctorToFamily
      ? `[FamiDoc] Thông báo phản ánh ${ctx.complaintCode} — Vui lòng giải trình trong 24 giờ`
      : `[FamiDoc] Yêu cầu xác minh phản ánh ${ctx.complaintCode} (HĐ #${ctx.contractNumber}) — Thời hạn 24 giờ`;

    const greeting = isDoctorToFamily
      ? `Kính gửi Đại diện Hộ gia đình ${ctx.familyName},`
      : `Kính gửi ${ctx.facilityName} và ${ctx.doctorName},`;

    const intro = isDoctorToFamily
      ? `Ban quản trị FamiDoc đã tiếp nhận phản ánh từ bác sĩ ${ctx.doctorName} (${ctx.facilityName}) liên quan đến quá trình phối hợp khám chữa bệnh và mời Quý gia đình kiểm tra, gửi giải trình (nếu có):`
      : `Ban quản trị FamiDoc đã xác nhận phản ánh từ gia đình ${ctx.familyName} và chuyển tiếp để Quý Cơ sở Y tế và Bác sĩ kiểm tra, gửi giải trình và biên bản xác minh:`;

    const text = [
      greeting,
      '',
      intro,
      `- Mã hồ sơ: ${ctx.complaintCode}`,
      `- Hợp đồng: #${ctx.contractNumber}`,
      `- Nội dung phản ánh: ${ctx.description}`,
      '',
      slaNoticeText,
    ].join('\n');

    const html = `
      <div style="font-family:Arial,sans-serif;line-height:1.6;color:#1e293b;">
        <h3 style="color:#0037c1;margin-bottom:8px;">Thông báo phản ánh ${ctx.complaintCode}</h3>
        <p>${greeting}</p>
        <p>${intro}</p>
        <ul>
          <li><strong>Mã hồ sơ:</strong> ${ctx.complaintCode}</li>
          <li><strong>Hợp đồng:</strong> #${ctx.contractNumber}</li>
          <li><strong>Nội dung phản ánh:</strong> ${escapedDesc}</li>
        </ul>
        ${slaNoticeHtml}
      </div>
    `;
    try {
      await this.mailer.sendMail({
        to: ctx.recipients,
        subject,
        text,
        html,
      });
    } catch (err) {
      this.logger.warn(
        `Không thể gửi email thông báo phản ánh ${ctx.complaintCode}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async sendFacilityComplaintToAdminsEmail(ctx: {
    complaintCode: string;
    facilityName: string;
    contractCode: string;
    description: string;
    recipients: string[];
  }) {
    if (!this.mailer || ctx.recipients.length === 0) return;
    const escapedDesc = ctx.description
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const subject = `[FamiDoc] CSYT ${ctx.facilityName} gửi phản ánh mới (${ctx.complaintCode})`;
    const text = [
      'Kính gửi Ban quản trị FamiDoc,',
      '',
      `Cơ sở y tế ${ctx.facilityName} vừa gửi phản ánh mới tới hệ thống:`,
      `- Mã hồ sơ: ${ctx.complaintCode}`,
      `- Hợp đồng 2 bên: #${ctx.contractCode}`,
      `- Nội dung phản ánh: ${ctx.description}`,
      '',
      'Vui lòng đăng nhập cổng Quản trị FamiDoc để kiểm tra và phản hồi Cơ sở y tế trong vòng 24 giờ.',
    ].join('\n');
    const html = `
      <div style="font-family:Arial,sans-serif;line-height:1.6;color:#1e293b;">
        <h3 style="color:#0037c1;margin-bottom:8px;">Phản ánh mới từ Cơ sở y tế (${ctx.complaintCode})</h3>
        <p><strong>${ctx.facilityName}</strong> vừa gửi phản ánh mới tới nền tảng FamiDoc:</p>
        <ul>
          <li><strong>Mã hồ sơ:</strong> ${ctx.complaintCode}</li>
          <li><strong>Hợp đồng 2 bên:</strong> #${ctx.contractCode}</li>
          <li><strong>Nội dung:</strong> ${escapedDesc}</li>
        </ul>
        <p>Vui lòng đăng nhập cổng Quản trị FamiDoc để kiểm tra và phản hồi Cơ sở y tế trong vòng <strong>24 giờ</strong>.</p>
      </div>
    `;
    try {
      await this.mailer.sendMail({
        to: ctx.recipients,
        subject,
        text,
        html,
      });
    } catch (err) {
      this.logger.warn(
        `Không thể gửi email thông báo phản ánh CSYT ${ctx.complaintCode} tới Admin: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async sendB2bResolvedToFacilityEmail(ctx: {
    complaintCode: string;
    facilityName: string;
    contractCode: string;
    resolutionNotes: string;
    recipients: string[];
  }) {
    if (!this.mailer || ctx.recipients.length === 0) return;
    const escapedNotes = ctx.resolutionNotes
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const subject = `[FamiDoc] Kết quả xử lý phản ánh ${ctx.complaintCode}`;
    const text = [
      `Kính gửi ${ctx.facilityName},`,
      '',
      `Ban quản trị FamiDoc đã cập nhật kết quả giải quyết cho phản ánh ${ctx.complaintCode} (HĐ #${ctx.contractCode}):`,
      `- Nội dung giải quyết: ${ctx.resolutionNotes}`,
      '',
      'Vui lòng đăng nhập cổng Cơ sở y tế FamiDoc để xem chi tiết và xác nhận đóng hồ sơ trong vòng 24 giờ.',
    ].join('\n');
    const html = `
      <div style="font-family:Arial,sans-serif;line-height:1.6;color:#1e293b;">
        <h3 style="color:#0037c1;margin-bottom:8px;">Kết quả giải quyết phản ánh ${ctx.complaintCode}</h3>
        <p>Kính gửi <strong>${ctx.facilityName}</strong>,</p>
        <p>Ban quản trị FamiDoc đã cập nhật kết quả giải quyết cho phản ánh của Quý cơ sở (HĐ #${ctx.contractCode}):</p>
        <p style="padding:12px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;color:#065f46;">${escapedNotes}</p>
        <p>Vui lòng đăng nhập cổng Cơ sở y tế FamiDoc để xem chi tiết và xác nhận đóng hồ sơ trong vòng <strong>24 giờ</strong>.</p>
      </div>
    `;
    try {
      await this.mailer.sendMail({
        to: ctx.recipients,
        subject,
        text,
        html,
      });
    } catch (err) {
      this.logger.warn(
        `Không thể gửi email kết quả giải quyết ${ctx.complaintCode} tới CSYT: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  postComplaintMessage(
    actor: AuthenticatedUser,
    id: string,
    dto: PostComplaintMessageDto,
  ) {
    if (!['ADMIN', 'HEALTHCARE_FACILITY'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế và Quản trị viên mới được trao đổi trực tiếp trên hồ sơ khiếu nại hợp đồng 2 bên.',
      );
    }
    return this.repository.transaction(async (session) => {
      const item = await session.findComplaint(id);
      this.assertComplaintAccess(item, actor);
      if (!item) throw new NotFoundException('Không tìm thấy khiếu nại.');
      if (!item.b2bContractId || !item.b2bContract) {
        throw new ConflictException(
          'Kênh trao đổi 2 chiều chỉ áp dụng cho khiếu nại hợp đồng 2 bên giữa Cơ sở y tế và Nền tảng.',
        );
      }
      if (item.status === 'CLOSED') {
        throw new ConflictException(
          'Hồ sơ khiếu nại đã đóng, không thể gửi thêm tin nhắn trao đổi.',
        );
      }
      const keys = dto.evidenceKeys ?? [];
      if (
        keys.some(
          (key) =>
            !key.startsWith(`${actor.id}/complaints/`) ||
            key.includes('..') ||
            key.includes('://'),
        )
      ) {
        throw new BadRequestException(
          'Đường dẫn tệp đính kèm không thuộc vùng tải lên hợp lệ của bạn.',
        );
      }
      if (keys.length > 0) {
        const exists = await Promise.all(
          keys.map((key) => this.storage.objectExists(key)),
        );
        if (exists.includes(false)) {
          throw new BadRequestException(
            'Có tệp đính kèm chưa được tải lên hợp lệ.',
          );
        }
      }
      // Nếu Admin trả lời lần đầu khi hồ sơ còn SUBMITTED, tự động chuyển sang INVESTIGATING để đồng bộ luồng.
      if (actor.role === 'ADMIN' && item.status === 'SUBMITTED') {
        await session.updateComplaint(id, { status: 'INVESTIGATING' });
      }
      if (!session.createComplaintMessage) {
        throw new ServiceUnavailableException(
          'Tính năng trao đổi khiếu nại chưa sẵn sàng.',
        );
      }
      const created = await session.createComplaintMessage({
        complaintId: id,
        senderUserId: actor.id,
        senderRole: actor.role,
        body: dto.body,
        attachmentKeys: keys,
      });
      if (session.recordB2bComplaintEvent) {
        await session.recordB2bComplaintEvent(
          actor.id,
          id,
          'B2B_COMPLAINT_MESSAGE',
          item.b2bContract,
        );
      }
      return created;
    });
  }

  private enqueueComplaintParticipantsEmail(
    emailQueue: NotificationEmailItem[],
    contract: ComplaintDetail['contract'],
    excludeUserId: string,
    complaintId: string,
    title: string,
    content: string,
    type: string,
  ) {
    if (!contract) return;
    const repId = contract.familyUnit?.representativeUserId;
    if (repId && repId !== excludeUserId) {
      emailQueue.push({
        userId: repId,
        title,
        content,
        type,
        referenceId: complaintId,
        actionPath: `/family/feedback?tab=disputes&complaintId=${encodeURIComponent(complaintId)}`,
      });
    }
    const doctorUserId = contract.doctor?.userId;
    if (doctorUserId && doctorUserId !== excludeUserId && doctorUserId !== repId) {
      emailQueue.push({
        userId: doctorUserId,
        title,
        content,
        type,
        referenceId: complaintId,
        actionPath: `/doctor/complaints?complaintId=${encodeURIComponent(complaintId)}`,
      });
    }
  }

  private enqueueRecoveryCompensationEmails(
    emailQueue: NotificationEmailItem[],
    item: ComplaintDetail,
    encounterType: string,
    makeup: {
      makeupEncounterId: string;
      scheduledDate: Date;
      slotWindow: 'MORNING' | 'AFTERNOON' | 'EVENING';
    } | null,
  ) {
    const repId = item.contract?.familyUnit?.representativeUserId;
    const doctorUserId = item.contract?.doctor?.userId;
    const facilityUserId = item.contract?.facility?.userId;
    const typeLabel =
      encounterType === 'TELEHEALTH' ? 'Tư vấn Video' : 'Khám tại nhà';
    if (makeup) {
      const dateStr = makeup.scheduledDate.toISOString().slice(0, 10);
      const slotText =
        makeup.slotWindow === 'MORNING'
          ? 'khung Sáng'
          : makeup.slotWindow === 'EVENING'
            ? 'khung Tối'
            : 'khung Chiều';
      if (repId) {
        emailQueue.push({
          userId: repId,
          title: `Đã xếp lịch ${typeLabel} bù mới`,
          content: `Khiếu nại ${item.complaintCode}: Hệ thống đã hoàn lượt và tự động tạo lịch ${typeLabel} bù mới vào ${slotText} ngày ${dateStr}.`,
          type: 'ENCOUNTER_CONFIRMED',
          referenceId: makeup.makeupEncounterId,
          actionPath:
            encounterType === 'TELEHEALTH'
              ? `/family/telemedicine?encounterId=${encodeURIComponent(makeup.makeupEncounterId)}`
              : '/family/appointments',
        });
      }
      if (doctorUserId && doctorUserId !== repId) {
        emailQueue.push({
          userId: doctorUserId,
          title: `Lịch ${typeLabel} bù mới đã được xếp`,
          content: `Khiếu nại ${item.complaintCode}: Hệ thống đã xếp lịch ${typeLabel} bù mới vào ${slotText} ngày ${dateStr}.`,
          type: 'ENCOUNTER_CONFIRMED',
          referenceId: makeup.makeupEncounterId,
          actionPath:
            encounterType === 'TELEHEALTH'
              ? `/doctor/telemedicine?encounterId=${encodeURIComponent(makeup.makeupEncounterId)}`
              : '/doctor/timetable',
        });
      }
      if (facilityUserId && facilityUserId !== repId && facilityUserId !== doctorUserId) {
        emailQueue.push({
          userId: facilityUserId,
          title: `Lịch ${typeLabel} bù mới đã được xếp`,
          content: `Khiếu nại ${item.complaintCode}: Hệ thống đã xếp lịch ${typeLabel} bù mới cho hợp đồng của cơ sở vào ${slotText} ngày ${dateStr}.`,
          type: 'ENCOUNTER_CONFIRMED',
          referenceId: makeup.makeupEncounterId,
          actionPath: '/facility/coordination',
        });
      }
    } else if (repId) {
      emailQueue.push({
        userId: repId,
        title: `Đã hoàn +1 lượt ${typeLabel} vào hợp đồng`,
        content: `Khiếu nại ${item.complaintCode}: Hệ thống đã hoàn +1 lượt ${typeLabel} vào hợp đồng để gia đình chủ động đặt lịch mới.`,
        type: 'COMPLAINT',
        referenceId: item.id,
        actionPath: '/family/appointments',
      });
      if (facilityUserId && facilityUserId !== repId && facilityUserId !== doctorUserId) {
        emailQueue.push({
          userId: facilityUserId,
          title: `Đã hoàn +1 lượt ${typeLabel} vào hợp đồng`,
          content: `Khiếu nại ${item.complaintCode}: Hệ thống đã hoàn +1 lượt ${typeLabel} vào hợp đồng; vui lòng phối hợp bác sĩ và gia đình đặt lịch mới.`,
          type: 'COMPLAINT',
          referenceId: item.id,
          actionPath: '/facility/coordination',
        });
      }
    }
  }

  // Khiếu nại "bác sĩ không đến" hoặc "lỗi hệ thống/nền tảng" liên quan ca khám; phán quyết bồi hoàn sẽ giải phóng ca và hoàn lượt/tạo lịch bù.
  private async releaseDoctorAbsentEncounter(
    session: ComplaintsSession,
    item: ComplaintDetail,
    outcome: string | null | undefined,
    recoveryMode?: 'REFUND_ONLY' | 'RESCHEDULE_MAKEUP',
    makeupGraceDays?: number,
    emailQueue?: NotificationEmailItem[],
  ) {
    if (!item.encounterId) return;
    const isDoctorAbsent = item.complaintCategory === 'DOCTOR_ABSENT';
    const isPlatformError = item.complaintCategory === 'PLATFORM_SYSTEM_ERROR';
    if (!isDoctorAbsent && !isPlatformError) return;

    if (isPlatformError) {
      const shouldCompensate =
        outcome === 'SERVICE_CORRECTION' ||
        recoveryMode === 'REFUND_ONLY' ||
        recoveryMode === 'RESCHEDULE_MAKEUP';
      if (!shouldCompensate) return;
      const enc = session.findDisputedEncounter
        ? await session.findDisputedEncounter(item.encounterId)
        : null;
      if (!enc) return;

      const settleFn = session.settlePlatformErrorEncounter;
      const settled = settleFn
        ? await settleFn.call(session, enc.id, {
            contractId: enc.contractId,
            encounterType: enc.encounterType,
          })
        : session.settleDisputedEncounter
          ? await session.settleDisputedEncounter(enc.id, 'NO_SHOW', {
              contractId: enc.contractId,
              encounterType: enc.encounterType,
            })
          : false;
      if (!settled) return;

      let makeupResult: {
        makeupEncounterId: string;
        scheduledDate: Date;
        slotWindow: 'MORNING' | 'AFTERNOON' | 'EVENING';
      } | null = null;
      if (recoveryMode !== 'REFUND_ONLY' && session.scheduleMakeupEncounter) {
        makeupResult = await session.scheduleMakeupEncounter(enc.id, {
          complaintId: item.id,
          complaintCode: item.complaintCode,
        });
      }
      if (emailQueue && item.contract) {
        this.enqueueRecoveryCompensationEmails(
          emailQueue,
          item,
          enc.encounterType,
          makeupResult,
        );
      }
      return;
    }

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
    // Cấp hạn đặc cách trước khi xếp lịch bù để việc tìm ô trống được kéo dài qua endDate.
    if (
      settled &&
      next.refundQuota &&
      makeupGraceDays &&
      session.grantMakeupGrace
    ) {
      await session.grantMakeupGrace(encounter.contractId, makeupGraceDays, {
        complaintId: item.id,
        complaintCode: item.complaintCode,
      });
    }
    const shouldAutoScheduleMakeup =
      recoveryMode === 'RESCHEDULE_MAKEUP' ||
      (recoveryMode !== 'REFUND_ONLY' &&
        (outcome === 'SERVICE_CORRECTION' ||
          outcome === 'ACCEPTED_REASON' ||
          (outcome === 'WARNING' && encounter.encounterType === 'HOME_VISIT')));
    let makeupResult: {
      makeupEncounterId: string;
      scheduledDate: Date;
      slotWindow: 'MORNING' | 'AFTERNOON' | 'EVENING';
    } | null = null;
    if (
      settled &&
      shouldAutoScheduleMakeup &&
      session.scheduleMakeupEncounter
    ) {
      makeupResult = await session.scheduleMakeupEncounter(encounter.id, {
        complaintId: item.id,
        complaintCode: item.complaintCode,
      });
    }
    if (settled && next.refundQuota && emailQueue && item.contract) {
      this.enqueueRecoveryCompensationEmails(
        emailQueue,
        item,
        encounter.encounterType,
        makeupResult,
      );
    }
  }

  private assertComplaintAccess(
    item: ComplaintDetail | null,
    actor: AuthenticatedUser,
  ) {
    if (!item) throw new NotFoundException('Không tìm thấy khiếu nại.');
    if (isHiddenPlatformComplaint(item, actor))
      throw new NotFoundException('Không tìm thấy khiếu nại.');
    if (item.b2bContract && !item.contract) {
      if (
        actor.role === 'ADMIN' ||
        (actor.role === 'HEALTHCARE_FACILITY' &&
          item.b2bContract.facility.userId === actor.id)
      ) {
        return;
      }
      throw new NotFoundException('Không tìm thấy khiếu nại.');
    }
    if (!item.contract) {
      throw new NotFoundException('Không tìm thấy khiếu nại.');
    }
    try {
      getContractSignerRole(item.contract, actor);
    } catch {
      throw new NotFoundException('Không tìm thấy khiếu nại.');
    }
  }
}
