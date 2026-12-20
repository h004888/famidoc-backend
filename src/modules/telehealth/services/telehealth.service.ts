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
} from '@nestjs/common';
import {
  EncounterStatus,
  EncounterType,
  TelehealthMessage,
  TelehealthSession,
} from '@prisma/client';
import { TelehealthErrorCode } from '../../../core/constants/error-codes.constant';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import {
  dispatchNotificationEmailsSafely,
  type MailerSenderLike,
} from '../../../core/mailer/notification-email.helper';
import { StorageService } from '../../../core/services/storage.service';
import { validateUploadedDocumentFile } from '../../../core/validation/document-file.validator';
import {
  TELEHEALTH_REPOSITORY_TOKEN,
  type ConsultNoteContent,
  type ConsultNoteRecord,
  type ITelehealthRepository,
  type TelehealthEncounterRecord,
} from '../repositories/interfaces/telehealth.repository.interface';
import { LivekitClientService } from './livekit-client.service';
import {
  CompleteTelehealthEncounterDto,
  ReportTelemetryDto,
  UpsertConsultNoteDto,
} from '../dto/telehealth.dto';

export interface TelehealthActor {
  id: string;
  role: string;
  fullName?: string;
  familyUnitId?: string | null;
}

const ALLOWED_ACTIVE_STATUSES: EncounterStatus[] = [
  EncounterStatus.CONFIRMED,
  EncounterStatus.IN_PROGRESS,
];

/** Trạng thái ca khám cho phép bác sĩ soạn / sửa ghi chú tư vấn. */
const NOTE_EDITABLE_STATUSES: EncounterStatus[] = [
  EncounterStatus.CONFIRMED,
  EncounterStatus.IN_PROGRESS,
  EncounterStatus.WRAP_UP,
];

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DEFAULT_JOIN_EARLY_MINUTES = 30;
const DEFAULT_JOIN_LATE_MINUTES = 120;
const DEFAULT_AUTO_CLOSE_MINUTES = 180;
const AUTO_CLOSE_EMPTY_GRACE_MS = 10 * 60 * 1000;

function readNonNegativeIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function formatVnDateTime(utcMs: number): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(utcMs));
}

export interface ConsultNoteView {
  id: string;
  encounterId: string;
  patientId: string;
  patientName: string;
  relationshipToHead: string | null;
  doctorName: string | null;
  encounterDate: string | null;
  conditionSummary: string;
  medicationAdvice: string | null;
  dietAdvice: string | null;
  exerciseAdvice: string | null;
  warningSigns: string | null;
  followUpAdvice: string | null;
  sharedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class TelehealthService {
  private readonly logger = new Logger(TelehealthService.name);

  constructor(
    @Inject(TELEHEALTH_REPOSITORY_TOKEN)
    private readonly telehealthRepository: ITelehealthRepository,
    private readonly livekitClient: LivekitClientService,
    private readonly storageService: StorageService,
    @Optional()
    @Inject('MAILER_SERVICE')
    private readonly mailer?: MailerSenderLike,
  ) {}

  /** encounterId → thời điểm đầu tiên thấy phòng trống (cho quy tắc tự đóng ca treo). */
  private readonly roomEmptySince = new Map<string, number>();

  private buildRoomSid(encounterId: string): string {
    return `telehealth-${encounterId}`;
  }

  private async authorizeEncounterAccess(
    encounterId: string,
    actor: TelehealthActor,
  ): Promise<TelehealthEncounterRecord> {
    const encounter =
      await this.telehealthRepository.findEncounterForTelehealth(encounterId);
    if (!encounter) {
      throw new NotFoundException('Không tìm thấy buổi khám.');
    }

    const isFamilyRep =
      actor.role === 'FAMILY_REP' &&
      encounter.contract?.familyUnit?.representativeUserId === actor.id;
    const isAssignedDoctor =
      actor.role === 'DOCTOR' && encounter.doctor?.userId === actor.id;
    const isAdmin = actor.role === 'ADMIN';

    if (!isFamilyRep && !isAssignedDoctor && !isAdmin) {
      throw new ForbiddenException(
        'Bạn không có quyền truy cập phòng khám trực tuyến này.',
      );
    }

    return encounter;
  }

  private assertTelehealthJoinable(encounter: TelehealthEncounterRecord): void {
    if (encounter.encounterType !== EncounterType.TELEHEALTH) {
      throw new BadRequestException(
        'Buổi khám này không phải hình thức Telehealth.',
      );
    }
    if (
      encounter.contract?.contractStatus &&
      encounter.contract.contractStatus !== 'ACTIVE'
    ) {
      throw new ConflictException(
        'Hợp đồng chăm sóc không còn ở trạng thái hiệu lực (ACTIVE) để tham gia phòng khám Video.',
      );
    }
    if (!ALLOWED_ACTIVE_STATUSES.includes(encounter.encounterStatus)) {
      throw new ConflictException(
        `Không thể tham gia phòng khám khi buổi khám đang ở trạng thái ${encounter.encounterStatus}.`,
      );
    }
  }

  /**
   * Cửa sổ vào phòng tính theo giờ hẹn (giờ Việt Nam). Mặc định mở trước 30 phút
   * và cho vào trễ tối đa 120 phút; cấu hình qua `TELEHEALTH_JOIN_EARLY_MINUTES`
   * và `TELEHEALTH_JOIN_LATE_MINUTES` (đặt số lớn khi cần demo linh hoạt).
   * Khi ca đã IN_PROGRESS (đã có người vào), luôn cho phép vào lại.
   */
  private assertWithinJoinWindow(
    encounter: TelehealthEncounterRecord,
    now: Date,
  ): void {
    if (
      encounter.encounterStatus !== EncounterStatus.CONFIRMED ||
      !encounter.scheduledDate ||
      !encounter.scheduledTime
    ) {
      return;
    }

    const early = readNonNegativeIntEnv(
      'TELEHEALTH_JOIN_EARLY_MINUTES',
      DEFAULT_JOIN_EARLY_MINUTES,
    );
    const late = readNonNegativeIntEnv(
      'TELEHEALTH_JOIN_LATE_MINUTES',
      DEFAULT_JOIN_LATE_MINUTES,
    );

    const dateStr = encounter.scheduledDate.toISOString().slice(0, 10);
    const timeStr = encounter.scheduledTime.toISOString().slice(11, 19);
    const scheduledUtcMs =
      new Date(`${dateStr}T${timeStr}Z`).getTime() - VN_OFFSET_MS;
    const openAtMs = scheduledUtcMs - early * 60 * 1000;
    const closeAtMs = scheduledUtcMs + late * 60 * 1000;

    if (now.getTime() < openAtMs) {
      const message = `Phòng khám Video chưa mở. Phòng sẽ mở lúc ${formatVnDateTime(openAtMs)} (trước giờ hẹn ${early} phút).`;
      throw new BaseApiException({
        errorCode: TelehealthErrorCode.TELEHEALTH_ROOM_NOT_OPEN_YET,
        status: HttpStatus.CONFLICT,
        message,
        conditions: [
          {
            code: TelehealthErrorCode.TELEHEALTH_ROOM_NOT_OPEN_YET,
            condition: `Chỉ được vào phòng từ ${early} phút trước giờ hẹn`,
            message,
          },
        ],
      });
    }
    if (now.getTime() > closeAtMs) {
      const message = `Đã quá thời gian vào phòng (giờ hẹn ${formatVnDateTime(scheduledUtcMs)}, cho phép trễ tối đa ${late} phút). Vui lòng đặt lại lịch tư vấn.`;
      throw new BaseApiException({
        errorCode: TelehealthErrorCode.TELEHEALTH_ROOM_JOIN_WINDOW_CLOSED,
        status: HttpStatus.CONFLICT,
        message,
        conditions: [
          {
            code: TelehealthErrorCode.TELEHEALTH_ROOM_JOIN_WINDOW_CLOSED,
            condition: `Chỉ được vào phòng tối đa ${late} phút sau giờ hẹn`,
            message,
          },
        ],
      });
    }
  }

  private resolveDisplayName(
    encounter: TelehealthEncounterRecord,
    actor: TelehealthActor,
  ): string {
    const fromActor = actor.fullName?.trim();
    if (fromActor) return fromActor;
    if (actor.role === 'DOCTOR') {
      const name = encounter.doctor?.user?.fullName?.trim();
      return name ? `BS. ${name}` : 'Bác sĩ';
    }
    if (actor.role === 'FAMILY_REP') {
      return (
        encounter.contract?.familyUnit?.representativeUser?.fullName?.trim() ||
        'Đại diện gia đình'
      );
    }
    return actor.role === 'ADMIN' ? 'Quản trị viên' : actor.role;
  }

  async issueSessionToken(encounterId: string, actor: TelehealthActor) {
    const encounter = await this.authorizeEncounterAccess(encounterId, actor);
    this.assertTelehealthJoinable(encounter);

    const now = new Date();
    this.assertWithinJoinWindow(encounter, now);

    const hadDoctorJoined = Boolean(encounter.telehealthSession?.doctorJoinedAt);
    // Gia đình được vào phòng chờ trước (trong cửa sổ vào phòng) dù bác sĩ chưa mở cuộc gọi.
    // Chỉ khi bác sĩ thực sự lấy token thì ca mới chuyển CONFIRMED → IN_PROGRESS.

    const roomSid =
      encounter.telehealthSession?.roomSid ?? this.buildRoomSid(encounterId);

    const isDoctorOpeningCall = actor.role === 'DOCTOR' && !hadDoctorJoined;
    const session =
      await this.telehealthRepository.upsertSessionAndStartEncounter({
        encounterId,
        roomSid,
        startedAt: now,
        shouldStartEncounter:
          encounter.encounterStatus === EncounterStatus.CONFIRMED &&
          actor.role === 'DOCTOR',
        actorRole: actor.role,
        joinedAt: now,
      });

    const isFamilyFirstJoin =
      actor.role === 'FAMILY_REP' &&
      !hadDoctorJoined &&
      encounter.encounterStatus === EncounterStatus.CONFIRMED &&
      !encounter.telehealthSession?.familyJoinedAt;
    if (isFamilyFirstJoin) {
      const doctorUserId = encounter.doctor?.userId;
      if (doctorUserId) {
        await this.telehealthRepository.createNotification({
          userId: doctorUserId,
          title: 'Gia đình đã vào phòng chờ Tư vấn Video',
          content:
            'Gia đình đang chờ trong phòng gọi Video. Vui lòng mở phòng để bắt đầu buổi tư vấn.',
          type: 'TELEHEALTH_FAMILY_WAITING',
          referenceId: encounterId,
        });
      }
    }

    if (isDoctorOpeningCall) {
      const repUserId = encounter.contract?.familyUnit?.representativeUserId;
      const repUser = encounter.contract?.familyUnit?.representativeUser as
        | { email?: string | null; fullName?: string | null }
        | undefined;
      if (repUserId) {
        const doctorName =
          encounter.doctor?.user?.fullName?.trim() || 'Bác sĩ phụ trách';
        const roomOpenedTitle = 'Bác sĩ đã mở phòng Tư vấn Video';
        const roomOpenedContent = `${doctorName} đã mở phòng gọi Video. Vui lòng nhấn tham gia cuộc gọi ngay.`;
        await this.telehealthRepository.createNotification({
          userId: repUserId,
          title: roomOpenedTitle,
          content: roomOpenedContent,
          type: 'TELEHEALTH_ROOM_OPENED',
          referenceId: encounterId,
        });
        await dispatchNotificationEmailsSafely({
          mailer: this.mailer,
          logger: this.logger,
          items: [
            {
              userId: repUserId,
              email: repUser?.email ?? null,
              fullName: repUser?.fullName ?? null,
              title: roomOpenedTitle,
              content: roomOpenedContent,
              type: 'TELEHEALTH_ROOM_OPENED',
              referenceId: encounterId,
              actionPath: `/family/telemedicine?encounterId=${encodeURIComponent(encounterId)}`,
              actionLabel: 'Vào phòng Tư vấn Video',
            },
          ],
        });
      }
    }

    const participantIdentity = `${actor.role}:${actor.id}`;
    const displayName = this.resolveDisplayName(encounter, actor);

    const token = await this.livekitClient.createParticipantToken({
      roomName: roomSid,
      identity: participantIdentity,
      name: displayName,
      metadata: {
        role: actor.role,
        userId: actor.id,
        encounterId,
      },
    });

    return {
      token,
      url: this.livekitClient.getPublicUrl(),
      roomName: roomSid,
      participantIdentity,
      session,
    };
  }

  async reportTelemetry(
    encounterId: string,
    actor: TelehealthActor,
    dto: ReportTelemetryDto,
  ): Promise<TelehealthSession> {
    const encounter = await this.authorizeEncounterAccess(encounterId, actor);
    if (!encounter.telehealthSession) {
      throw new NotFoundException('Phiên khám trực tuyến chưa được khởi tạo.');
    }

    return this.telehealthRepository.updateSessionTelemetry({
      sessionId: encounter.telehealthSession.id,
      networkQualityScore: dto.networkQualityScore,
      isFallbackChat: dto.isFallbackChat,
    });
  }

  async endSession(
    encounterId: string,
    actor: TelehealthActor,
  ): Promise<TelehealthSession> {
    if (!['DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ Bác sĩ phụ trách mới có quyền kết thúc hẳn buổi Tư vấn Video.',
      );
    }
    const encounter = await this.authorizeEncounterAccess(encounterId, actor);
    if (!encounter.telehealthSession) {
      throw new NotFoundException('Phiên khám trực tuyến chưa được khởi tạo.');
    }

    return this.closeSession(encounter, actor.role);
  }

  private async closeSession(
    encounter: TelehealthEncounterRecord,
    closedByRole: string,
  ): Promise<TelehealthSession> {
    const session = encounter.telehealthSession!;
    // Phiên đã đóng nhưng ca vẫn IN_PROGRESS (dữ liệu cũ do webhook đóng phiên) → vẫn chuyển
    // WRAP_UP và chia sẻ ghi chú để ca không bị treo.
    if (
      session.endedAt &&
      encounter.encounterStatus !== EncounterStatus.IN_PROGRESS
    ) {
      return session;
    }

    const endedAt = session.endedAt ?? new Date();
    const startedAt = session.startedAt ?? endedAt;
    const durationSeconds = Math.max(
      0,
      Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000),
    );

    const ended = await this.telehealthRepository.endSessionIdempotent({
      sessionId: session.id,
      endedAt,
      durationSeconds,
      closedByRole,
      transitionToWrapUp: true,
    });

    // Ghi chú tư vấn được chia sẻ cho gia đình ngay khi buổi gọi kết thúc.
    const sharedCount = await this.telehealthRepository.shareConsultNotes(
      encounter.id,
      endedAt,
    );
    const familyUserId = encounter.contract?.familyUnit?.representativeUserId;
    if (sharedCount > 0 && familyUserId) {
      await this.telehealthRepository.createNotification({
        userId: familyUserId,
        title: 'Bác sĩ đã gửi ghi chú sau buổi Tư vấn Video',
        content:
          'Xem lại tình trạng bác sĩ ghi nhận, thuốc nên dùng, chế độ ăn uống và vận động trong mục Lời dặn của bác sĩ.',
        type: 'TELEHEALTH_CONSULT_NOTE_SHARED',
        referenceId: encounter.id,
      });
    }

    // Báo cho gia đình SAU khi ghi chú đã được chia sẻ, rồi mới đóng phòng.
    await this.livekitClient.sendRoomData(session.roomSid, {
      type: 'SESSION_ENDED',
      encounterId: encounter.id,
      closedByRole,
    });
    await this.livekitClient.deleteRoom(session.roomSid);

    return ended;
  }

  async handleWebhookEvent(
    rawBody: string,
    authHeader?: string,
  ): Promise<{ received: boolean }> {
    const event = await this.livekitClient.receiveWebhook(rawBody, authHeader);
    const roomName = event.room?.name;
    if (!roomName) {
      return { received: true };
    }

    if (event.event === 'room_started') {
      await this.telehealthRepository.ensureSessionStartedByRoomSid(
        roomName,
        new Date(),
      );
    }
    // `room_finished` chỉ có nghĩa là phòng đang trống (ví dụ cả hai cùng rớt mạng hoặc
    // tạm thoát ứng dụng). KHÔNG đóng phiên ở đây: chỉ Bác sĩ (hoặc tiến trình tự đóng ca
    // treo) mới kết thúc buổi gọi, để hai bên luôn vào lại được phòng.

    return { received: true };
  }

  /**
   * Tự đóng các ca Video bị treo: phiên đã bắt đầu quá `TELEHEALTH_AUTO_CLOSE_MINUTES`
   * (mặc định 180 phút), ca vẫn IN_PROGRESS và phòng LiveKit đang trống. Ca chuyển WRAP_UP,
   * ghi chú tư vấn được gửi cho gia đình, bác sĩ nhận thông báo để hoàn tất hồ sơ.
   */
  async autoCloseStaleSessions(now: Date = new Date()): Promise<number> {
    const minutes = readNonNegativeIntEnv(
      'TELEHEALTH_AUTO_CLOSE_MINUTES',
      DEFAULT_AUTO_CLOSE_MINUTES,
    );
    const cutoff = new Date(now.getTime() - minutes * 60 * 1000);
    const ids =
      await this.telehealthRepository.findStaleInProgressTelehealthIds(cutoff);

    let closed = 0;
    for (const id of ids) {
      const encounter =
        await this.telehealthRepository.findEncounterForTelehealth(id);
      const session = encounter?.telehealthSession;
      if (
        !encounter ||
        !session ||
        encounter.encounterStatus !== EncounterStatus.IN_PROGRESS
      ) {
        continue;
      }
      // Chưa chắc phòng trống (null) hoặc còn người → để yên, lần quét sau kiểm tra lại.
      const participants = await this.livekitClient.countParticipants(
        session.roomSid,
      );
      if (participants !== 0) {
        this.roomEmptySince.delete(id);
        continue;
      }
      // Phải trống liên tục ít nhất AUTO_CLOSE_EMPTY_GRACE_MS (qua ≥ 2 lần quét) mới đóng,
      // để hai bên cùng rớt mạng vài giây không làm mất buổi gọi.
      const firstEmptyAt = this.roomEmptySince.get(id);
      if (firstEmptyAt === undefined) {
        this.roomEmptySince.set(id, now.getTime());
        continue;
      }
      if (now.getTime() - firstEmptyAt < AUTO_CLOSE_EMPTY_GRACE_MS) continue;
      this.roomEmptySince.delete(id);

      await this.closeSession(encounter, 'SYSTEM');
      closed++;

      const doctorUserId = encounter.doctor?.userId;
      if (doctorUserId) {
        await this.telehealthRepository.createNotification({
          userId: doctorUserId,
          title: 'Buổi Tư vấn Video đã được tự động đóng',
          content:
            'Phòng gọi đã trống từ lâu nhưng ca chưa được kết thúc. Hệ thống đã đóng phiên và gửi ghi chú tư vấn cho gia đình — vui lòng hoàn tất hồ sơ để chốt ca.',
          type: 'TELEHEALTH_SESSION_AUTO_CLOSED',
          referenceId: encounter.id,
        });
      }
    }
    return closed;
  }

  private async ensureSessionForChat(
    encounterId: string,
    actor: TelehealthActor,
  ): Promise<TelehealthSession> {
    const encounter = await this.authorizeEncounterAccess(encounterId, actor);
    if (encounter.telehealthSession) {
      return encounter.telehealthSession;
    }

    // Chỉ khởi tạo phòng để lưu tin nhắn; chưa gán startedAt vì chưa có người vào gọi Video.
    this.assertTelehealthJoinable(encounter);
    return this.telehealthRepository.upsertSessionAndStartEncounter({
      encounterId,
      roomSid: this.buildRoomSid(encounterId),
      startedAt: null,
      shouldStartEncounter: false,
    });
  }

  /**
   * Đọc tin nhắn KHÔNG tự tạo phiên: nếu chưa ai vào phòng thì trả danh sách rỗng.
   * (Trước đây hàm này cũng tạo phiên song song với /token, gây lỗi P2002.)
   */
  async listMessages(
    encounterId: string,
    actor: TelehealthActor,
    afterMessageId?: string,
  ): Promise<TelehealthMessage[]> {
    const encounter = await this.authorizeEncounterAccess(encounterId, actor);
    if (!encounter.telehealthSession) {
      return [];
    }
    return this.telehealthRepository.listMessages(
      encounter.telehealthSession.id,
      afterMessageId,
    );
  }

  async sendMessage(
    encounterId: string,
    actor: TelehealthActor,
    rawContent: string,
  ): Promise<TelehealthMessage> {
    const content = rawContent?.trim() ?? '';
    if (content.length < 1 || content.length > 2000) {
      throw new BadRequestException(
        'Nội dung tin nhắn phải từ 1 đến 2000 ký tự.',
      );
    }

    const session = await this.ensureSessionForChat(encounterId, actor);
    const senderName =
      actor.fullName?.trim() ||
      (actor.role === 'DOCTOR' ? 'Bác sĩ' : 'Gia đình');

    const message = await this.telehealthRepository.createMessage({
      sessionId: session.id,
      senderUserId: actor.id,
      senderRole: actor.role,
      senderName,
      content,
    });

    await this.livekitClient.sendRoomData(session.roomSid, {
      type: 'chat_message_created',
      message,
    });

    return message;
  }

  async uploadAttachment(
    encounterId: string,
    actor: TelehealthActor,
    file: Express.Multer.File | undefined,
    caption?: string,
  ): Promise<TelehealthMessage> {
    if (!file) {
      throw new BadRequestException('Vui lòng chọn tệp đính kèm.');
    }

    const validated = validateUploadedDocumentFile(file);
    const session = await this.ensureSessionForChat(encounterId, actor);
    const senderName =
      actor.fullName?.trim() ||
      (actor.role === 'DOCTOR' ? 'Bác sĩ' : 'Gia đình');

    const uploadedKey = await this.storageService.uploadFile(
      file,
      `telehealth-attachments/${encounterId}`,
    );

    const message = await this.telehealthRepository.createMessage({
      sessionId: session.id,
      senderUserId: actor.id,
      senderRole: actor.role,
      senderName,
      content: caption?.trim() || null,
      attachmentKey: uploadedKey,
      attachmentName: file.originalname,
      attachmentMimeType: validated.contentType,
      attachmentSizeBytes: file.size,
    });

    await this.livekitClient.sendRoomData(session.roomSid, {
      type: 'chat_message_created',
      message,
    });

    return message;
  }

  async downloadAttachment(
    encounterId: string,
    messageId: string,
    actor: TelehealthActor,
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    const encounter = await this.authorizeEncounterAccess(encounterId, actor);
    const session = encounter.telehealthSession;
    if (!session) {
      throw new NotFoundException('Phiên khám trực tuyến chưa được khởi tạo.');
    }

    const message = await this.telehealthRepository.findMessageById(messageId);
    if (
      !message ||
      message.sessionId !== session.id ||
      !message.attachmentKey
    ) {
      throw new NotFoundException(
        'Không tìm thấy tệp đính kèm trong phiên khám.',
      );
    }

    const downloaded = await this.storageService.downloadFile(
      message.attachmentKey,
    );
    return {
      buffer: downloaded.bytes,
      mimeType:
        message.attachmentMimeType ||
        downloaded.contentType ||
        'application/octet-stream',
      fileName: message.attachmentName || 'attachment',
    };
  }

  // ---------------------------------------------------------------------------
  // Thành viên trong ca khám (dùng cho ghi chú, snapshot, hoàn tất)
  // ---------------------------------------------------------------------------

  private async resolveEncounterMembers(encounter: TelehealthEncounterRecord) {
    const familyId = encounter.contract?.familyUnit?.id;
    const byId = new Map<
      string,
      {
        id: string;
        fullName: string;
        dateOfBirth: Date | null;
        gender: string | null;
        relationshipToHead: string;
        isParticipant: boolean;
      }
    >();

    for (const p of encounter.participants ?? []) {
      if (!p.patient || (familyId && p.patient.familyId !== familyId)) continue;
      byId.set(p.patient.id, {
        id: p.patient.id,
        fullName: p.patient.fullName,
        dateOfBirth: p.patient.dateOfBirth,
        gender: p.patient.gender,
        relationshipToHead: p.patient.relationshipToHead,
        isParticipant: true,
      });
    }

    const contractMembers =
      await this.telehealthRepository.findContractMemberPatients(
        encounter.contractId,
      );
    for (const m of contractMembers) {
      if (byId.has(m.id) || (familyId && m.familyId !== familyId)) continue;
      byId.set(m.id, {
        id: m.id,
        fullName: m.fullName,
        dateOfBirth: m.dateOfBirth,
        gender: m.gender,
        relationshipToHead: m.relationshipToHead,
        isParticipant: false,
      });
    }

    return Array.from(byId.values());
  }

  async listEncounterMembers(encounterId: string, actor: TelehealthActor) {
    const encounter = await this.authorizeEncounterAccess(encounterId, actor);
    return this.resolveEncounterMembers(encounter);
  }

  async getFamilyClinicalSnapshot(encounterId: string, actor: TelehealthActor) {
    const encounter = await this.authorizeEncounterAccess(encounterId, actor);
    const members = await this.resolveEncounterMembers(encounter);
    const ordered = [
      ...members.filter((m) => m.isParticipant),
      ...members.filter((m) => !m.isParticipant),
    ];
    const snapshots =
      await this.telehealthRepository.getClinicalSnapshotForPatients(
        ordered.map((m) => m.id),
      );
    const byId = new Map(snapshots.map((s) => [s.id, s]));

    return {
      encounterId,
      members: ordered
        .map((m) => {
          const s = byId.get(m.id);
          if (!s) return null;
          return {
            patientId: s.id,
            fullName: s.fullName,
            dateOfBirth: s.dateOfBirth,
            gender: s.gender,
            relationshipToHead: s.relationshipToHead,
            bloodType: s.bloodType,
            heightCm: s.heightCm !== null ? Number(s.heightCm) : null,
            weightKg: s.weightKg !== null ? Number(s.weightKg) : null,
            isParticipant: m.isParticipant,
            allergies: s.allergies,
            chronicConditions: s.chronicConditions,
            latestVitals: s.vitalSigns[0]
              ? {
                  ...s.vitalSigns[0],
                  temperature:
                    s.vitalSigns[0].temperature !== null
                      ? Number(s.vitalSigns[0].temperature)
                      : null,
                  bloodGlucose:
                    s.vitalSigns[0].bloodGlucose !== null
                      ? Number(s.vitalSigns[0].bloodGlucose)
                      : null,
                }
              : null,
          };
        })
        .filter((m): m is NonNullable<typeof m> => m !== null),
    };
  }

  // ---------------------------------------------------------------------------
  // Ghi chú tư vấn của bác sĩ
  // ---------------------------------------------------------------------------

  private toNoteView(note: ConsultNoteRecord): ConsultNoteView {
    const doctorName = note.encounter?.doctor?.user?.fullName ?? null;
    return {
      id: note.id,
      encounterId: note.encounterId,
      patientId: note.patientId,
      patientName: note.patient?.fullName ?? 'Thành viên gia đình',
      relationshipToHead: note.patient?.relationshipToHead ?? null,
      doctorName,
      encounterDate: note.encounter?.scheduledDate
        ? note.encounter.scheduledDate.toISOString().slice(0, 10)
        : null,
      conditionSummary: note.conditionSummary,
      medicationAdvice: note.medicationAdvice,
      dietAdvice: note.dietAdvice,
      exerciseAdvice: note.exerciseAdvice,
      warningSigns: note.warningSigns,
      followUpAdvice: note.followUpAdvice,
      sharedAt: note.sharedAt,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    };
  }

  async listConsultNotes(
    encounterId: string,
    actor: TelehealthActor,
  ): Promise<ConsultNoteView[]> {
    await this.authorizeEncounterAccess(encounterId, actor);
    const notes = await this.telehealthRepository.listConsultNotes(encounterId);
    const visible =
      actor.role === 'FAMILY_REP' ? notes.filter((n) => n.sharedAt) : notes;
    return visible.map((n) => this.toNoteView(n));
  }

  async upsertConsultNote(
    encounterId: string,
    actor: TelehealthActor,
    dto: UpsertConsultNoteDto,
  ): Promise<ConsultNoteView> {
    if (!['DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ bác sĩ phụ trách mới được ghi chú tư vấn cho bệnh nhân.',
      );
    }
    const encounter = await this.authorizeEncounterAccess(encounterId, actor);
    if (encounter.encounterType !== EncounterType.TELEHEALTH) {
      throw new BadRequestException(
        'Buổi khám này không phải hình thức Telehealth.',
      );
    }
    if (!NOTE_EDITABLE_STATUSES.includes(encounter.encounterStatus)) {
      const message =
        'Không thể sửa ghi chú khi buổi Tư vấn Video đã hoàn tất hoặc bị hủy.';
      throw new BaseApiException({
        errorCode: TelehealthErrorCode.TELEHEALTH_NOTE_LOCKED,
        status: HttpStatus.CONFLICT,
        message,
        conditions: [
          {
            code: TelehealthErrorCode.TELEHEALTH_NOTE_LOCKED,
            condition:
              'Ca khám phải ở trạng thái CONFIRMED, IN_PROGRESS hoặc WRAP_UP',
            message: `Trạng thái hiện tại là ${encounter.encounterStatus}.`,
          },
        ],
      });
    }

    const members = await this.resolveEncounterMembers(encounter);
    if (!members.some((m) => m.id === dto.patientId)) {
      const message =
        'Thành viên được ghi chú không thuộc hợp đồng của buổi khám này.';
      throw new BaseApiException({
        errorCode: TelehealthErrorCode.TELEHEALTH_NOTE_PATIENT_INVALID,
        status: HttpStatus.BAD_REQUEST,
        message,
        invalidParams: [
          { field: 'patientId', issue: 'NOT_IN_CONTRACT', message },
        ],
      });
    }

    const content: ConsultNoteContent = {};
    const keys = [
      'conditionSummary',
      'medicationAdvice',
      'dietAdvice',
      'exerciseAdvice',
      'warningSigns',
      'followUpAdvice',
    ] as const;
    for (const key of keys) {
      const value = dto[key];
      if (value === undefined) continue;
      if (key === 'conditionSummary') {
        content.conditionSummary = value;
      } else {
        content[key] = value.length > 0 ? value : null;
      }
    }

    if (dto.share) {
      const existing = (
        await this.telehealthRepository.listConsultNotes(encounterId)
      ).find((n) => n.patientId === dto.patientId);
      const summary =
        content.conditionSummary ?? existing?.conditionSummary ?? '';
      if (!summary.trim()) {
        const message =
          'Vui lòng nhập tình trạng / bệnh ghi nhận trước khi gửi ghi chú cho gia đình.';
        throw new BaseApiException({
          errorCode: TelehealthErrorCode.TELEHEALTH_NOTE_EMPTY,
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          message,
          invalidParams: [
            { field: 'conditionSummary', issue: 'REQUIRED', message },
          ],
        });
      }
    }

    // Chỉ báo vào chuông lần ĐẦU ghi chú được chia sẻ — sửa lại ghi chú đã gửi không spam gia đình.
    const wasShared = dto.share
      ? (await this.telehealthRepository.listConsultNotes(encounterId)).some(
          (n) => n.patientId === dto.patientId && n.sharedAt,
        )
      : true;

    const saved = await this.telehealthRepository.upsertConsultNote({
      encounterId,
      patientId: dto.patientId,
      authorUserId: actor.id,
      content,
      share: Boolean(dto.share),
    });

    if (dto.share && encounter.telehealthSession) {
      await this.livekitClient.sendRoomData(
        encounter.telehealthSession.roomSid,
        { type: 'CONSULT_NOTE_SHARED', encounterId, noteId: saved.id },
      );
    }

    // Gia đình có thể không ở trong phòng (DataChannel không tới) → luôn báo vào chuông thông báo.
    const familyUserId = encounter.contract?.familyUnit?.representativeUserId;
    if (dto.share && !wasShared && familyUserId) {
      const patientName =
        members.find((m) => m.id === dto.patientId)?.fullName?.trim() ||
        'thành viên gia đình';
      await this.telehealthRepository.createNotification({
        userId: familyUserId,
        title: `Bác sĩ đã gửi lời dặn cho ${patientName}`,
        content:
          'Xem tình trạng bác sĩ ghi nhận, thuốc nên dùng, chế độ ăn uống và vận động trong mục Lời dặn của bác sĩ.',
        type: 'TELEHEALTH_CONSULT_NOTE_SHARED',
        referenceId: encounterId,
      });
    }

    return this.toNoteView(saved);
  }

  async listFamilyConsultNotes(
    actor: TelehealthActor,
    params: { patientId?: string; encounterId?: string; contractId?: string },
  ): Promise<ConsultNoteView[]> {
    if (actor.role !== 'FAMILY_REP' || !actor.familyUnitId) {
      throw new ForbiddenException(
        'Chỉ đại diện gia đình mới xem được lời dặn của bác sĩ.',
      );
    }
    const notes =
      await this.telehealthRepository.listSharedConsultNotesForFamily({
        familyId: actor.familyUnitId,
        patientId: params.patientId,
        encounterId: params.encounterId,
        ...(params.contractId ? { contractId: params.contractId } : {}),
        take: 100,
      });
    return notes.map((n) => this.toNoteView(n));
  }

  // ---------------------------------------------------------------------------
  // Hoàn tất ca Video: WRAP_UP → COMPLETED
  // ---------------------------------------------------------------------------

  async completeEncounter(
    encounterId: string,
    actor: TelehealthActor,
    dto: CompleteTelehealthEncounterDto,
  ) {
    if (!['DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ bác sĩ phụ trách mới có thể hoàn tất buổi Tư vấn Video.',
      );
    }
    let encounter = await this.authorizeEncounterAccess(encounterId, actor);
    if (encounter.encounterType !== EncounterType.TELEHEALTH) {
      throw new BadRequestException(
        'Buổi khám này không phải hình thức Telehealth.',
      );
    }
    if (
      encounter.encounterStatus !== EncounterStatus.IN_PROGRESS &&
      encounter.encounterStatus !== EncounterStatus.WRAP_UP &&
      encounter.encounterStatus !== EncounterStatus.CONFIRMED
    ) {
      const message = `Không thể hoàn tất buổi Tư vấn Video khi đang ở trạng thái ${encounter.encounterStatus}.`;
      throw new BaseApiException({
        errorCode: TelehealthErrorCode.TELEHEALTH_COMPLETE_INVALID_STATUS,
        status: HttpStatus.CONFLICT,
        message,
        conditions: [
          {
            code: TelehealthErrorCode.TELEHEALTH_COMPLETE_INVALID_STATUS,
            condition: 'Ca khám phải ở trạng thái CONFIRMED (đã đến giờ mở phòng), IN_PROGRESS hoặc WRAP_UP',
            message,
          },
        ],
      });
    }
    if (
      encounter.encounterStatus === EncounterStatus.CONFIRMED &&
      encounter.scheduledDate &&
      encounter.scheduledTime
    ) {
      const early = readNonNegativeIntEnv(
        'TELEHEALTH_JOIN_EARLY_MINUTES',
        DEFAULT_JOIN_EARLY_MINUTES,
      );
      const dateStr = encounter.scheduledDate.toISOString().slice(0, 10);
      const timeStr = encounter.scheduledTime.toISOString().slice(11, 19);
      const scheduledUtcMs =
        new Date(`${dateStr}T${timeStr}Z`).getTime() - VN_OFFSET_MS;
      const openAtMs = scheduledUtcMs - early * 60 * 1000;
      if (Date.now() < openAtMs) {
        const message = `Chưa đến thời gian mở phòng Tư vấn Video (${formatVnDateTime(openAtMs)}), chưa thể hoàn tất ca khám.`;
        throw new BaseApiException({
          errorCode: TelehealthErrorCode.TELEHEALTH_COMPLETE_INVALID_STATUS,
          status: HttpStatus.CONFLICT,
          message,
          conditions: [
            {
              code: TelehealthErrorCode.TELEHEALTH_COMPLETE_INVALID_STATUS,
              condition: 'Ca khám CONFIRMED phải đến giờ mở phòng mới được hoàn tất',
              message,
            },
          ],
        });
      }
    }

    const members = await this.resolveEncounterMembers(encounter);
    const memberIds = new Set(members.map((m) => m.id));
    const attended = Array.from(new Set(dto.attendedPatientIds));
    const invalid = attended.filter((id) => !memberIds.has(id));
    if (attended.length === 0 || invalid.length > 0) {
      const message =
        attended.length === 0
          ? 'Vui lòng chọn ít nhất 1 thành viên đã được tư vấn.'
          : 'Có thành viên không thuộc hợp đồng của buổi khám này.';
      throw new BaseApiException({
        errorCode: TelehealthErrorCode.TELEHEALTH_COMPLETE_MEMBERS_REQUIRED,
        status: HttpStatus.BAD_REQUEST,
        message,
        invalidParams: [
          { field: 'attendedPatientIds', issue: 'INVALID_MEMBER', message },
        ],
      });
    }

    // Nếu bác sĩ chưa bấm "Kết thúc" trong phòng, đóng phiên trước khi hoàn tất.
    if (encounter.telehealthSession && !encounter.telehealthSession.endedAt) {
      await this.closeSession(encounter, actor.role);
      encounter = await this.authorizeEncounterAccess(encounterId, actor);
    }

    const result = await this.telehealthRepository.completeTelehealthEncounter({
      encounterId,
      completedAt: new Date(),
      attendedPatientIds: attended,
      notifyUserId: encounter.contract.familyUnit.representativeUserId,
      notificationContent:
        'Bác sĩ đã hoàn tất buổi Tư vấn Video. Bạn có thể xem lời dặn của bác sĩ (thuốc, ăn uống, vận động) và gửi đánh giá.',
    });

    const notes = await this.listConsultNotes(encounterId, actor);
    return { ...result, notes };
  }
}
