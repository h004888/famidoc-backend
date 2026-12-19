import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../../../core/database/prisma.service';
import {
  dispatchNotificationEmailsSafely,
  type MailerSenderLike,
  type NotificationEmailItem,
} from '../../../../core/mailer/notification-email.helper';
import {
  computeHomeVisitDeadlines,
  type HomeVisitDeadlines,
} from '../../utils/encounter-session-window.util';
import { SlotLedgerService } from '../../../scheduling/slot-ledger.service';

@Injectable()
export class EncounterRemindersService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger(EncounterRemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SlotLedgerService)
    private readonly slotLedger?: SlotLedgerService,
    @Optional()
    @Inject('MAILER_SERVICE')
    private readonly mailer?: MailerSenderLike,
  ) {}

  onApplicationBootstrap() {
    if (process.env.ENCOUNTER_REMINDERS_ENABLED === 'false') return;

    const run = () => {
      void this.runReminders().catch((err) =>
        this.logger.error('Failed to run encounter reminders job', err),
      );
    };

    run();
    // Run reminder check every 15 minutes (900,000 ms)
    this.timer = setInterval(run, 900_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async collectEncounterReminderNotifications(
    enc: any,
    now: Date,
    notificationsToCreate: Array<{
      userId: string;
      title: string;
      content: string;
      type: string;
      referenceId: string;
    }>,
    emailItems: NotificationEmailItem[],
  ): Promise<void> {
    // Calculate appointment exact timestamp (scheduledDate + scheduledTime are Vietnam UTC+7 wall clock)
    const VN_OFFSET_MS = 7 * 3600_000;
    const encDate = new Date(enc.scheduledDate);
    const encTime = new Date(enc.scheduledTime);
    const exactTime = new Date(
      Date.UTC(
        encDate.getUTCFullYear(),
        encDate.getUTCMonth(),
        encDate.getUTCDate(),
        encTime.getUTCHours(),
        encTime.getUTCMinutes(),
      ) - VN_OFFSET_MS,
    );

    const diffMs = exactTime.getTime() - now.getTime();
    const diffHours = diffMs / 3600_000;

    const timeStr = enc.scheduledTime.toISOString().slice(11, 16);
    const encounterTypeLabel =
      enc.encounterType === 'TELEHEALTH' ? 'Tư vấn Video' : 'Khám tại nhà';
    const participantLabel =
      enc.participants.length > 0
        ? enc.participants.map((p: any) => p.patient.fullName).join(', ')
        : `hộ gia đình ${enc.contract.familyUnit.representativeUser.fullName}`;
    const groupName =
      (enc.contract as { careGroupName?: string | null })?.careGroupName?.trim() ||
      '';
    const contractCode =
      (enc.contract as { contractNumber?: string | null })
        ?.contractNumber?.trim() || '';
    const careGroupLabel =
      groupName && contractCode
        ? `${groupName} · #${contractCode}`
        : groupName || contractCode;
    const contractPrefix = careGroupLabel ? `[${careGroupLabel}] ` : '';
    const visitAddress =
      (enc.contract as { homeVisitAddress?: string | null })
        ?.homeVisitAddress?.trim() || '';
    const addressSuffix =
      enc.encounterType === 'HOME_VISIT' && visitAddress
        ? ` Tại địa chỉ: ${visitAddress}.`
        : '';

    const famActionPath =
      enc.encounterType === 'TELEHEALTH'
        ? `/family/telemedicine?encounterId=${encodeURIComponent(enc.id)}`
        : '/family/appointments';
    const docActionPath =
      enc.encounterType === 'TELEHEALTH'
        ? `/doctor/telemedicine?encounterId=${encodeURIComponent(enc.id)}`
        : `/doctor/encounters?encounterId=${encodeURIComponent(enc.id)}`;
    const repUser = enc.contract.familyUnit?.representativeUser as
      | { email?: string | null; fullName?: string | null }
      | undefined;
    const docUser = enc.doctor?.user as
      | { id?: string; email?: string | null; fullName?: string | null }
      | undefined;

    const pushBoth = (params: {
      type: string;
      famTitle: string;
      famContent: string;
      docTitle: string;
      docContent: string;
    }) => {
      const famId = enc.contract.familyUnit.representativeUserId;
      notificationsToCreate.push({
        userId: famId,
        title: params.famTitle,
        content: params.famContent,
        type: params.type,
        referenceId: enc.id,
      });
      emailItems.push({
        userId: famId,
        email: repUser?.email ?? null,
        fullName: repUser?.fullName ?? null,
        title: params.famTitle,
        content: params.famContent,
        type: params.type,
        referenceId: enc.id,
        actionPath: famActionPath,
      });

      if (docUser?.id) {
        notificationsToCreate.push({
          userId: docUser.id,
          title: params.docTitle,
          content: params.docContent,
          type: params.type,
          referenceId: enc.id,
        });
        emailItems.push({
          userId: docUser.id,
          email: docUser.email ?? null,
          fullName: docUser.fullName ?? null,
          title: params.docTitle,
          content: params.docContent,
          type: params.type,
          referenceId: enc.id,
          actionPath: docActionPath,
        });
      }
    };

    // Check 24-hour reminder window (23.0h <= diff <= 25.0h)
    if (!enc.reminder24hSentAt && diffHours >= 23 && diffHours <= 25) {
      pushBoth({
        type: 'ENCOUNTER_REMINDER_24H',
        famTitle: 'Nhắc lịch khám trước 24 giờ',
        famContent: `${contractPrefix}Bạn có lịch ${encounterTypeLabel} cho ${participantLabel} vào ngày mai lúc ${timeStr}.${addressSuffix} Vui lòng kiểm tra lại thời gian.`,
        docTitle: 'Nhắc lịch khám bệnh nhân trước 24 giờ',
        docContent: `${contractPrefix}Bác sĩ có lịch ${encounterTypeLabel} cho ${participantLabel} vào ngày mai lúc ${timeStr}.${addressSuffix}`,
      });

      await this.prisma.encounter.update({
        where: { id: enc.id },
        data: { reminder24hSentAt: now },
      });
    }

    // Check 2-hour reminder window (1.75h <= diff <= 2.25h)
    if (!enc.reminder2hSentAt && diffHours >= 1.75 && diffHours <= 2.25) {
      pushBoth({
        type: 'ENCOUNTER_REMINDER_2H',
        famTitle: 'Nhắc lịch khám trước 2 giờ',
        famContent: `${contractPrefix}Lịch ${encounterTypeLabel} của bạn sẽ bắt đầu sau 2 giờ nữa (${timeStr}).${addressSuffix} Xin chuẩn bị sẵn sàng.`,
        docTitle: 'Nhắc ca khám sắp diễn ra trong 2 giờ',
        docContent: `${contractPrefix}Ca ${encounterTypeLabel} cho ${participantLabel} sẽ bắt đầu lúc ${timeStr}.${addressSuffix}`,
      });

      await this.prisma.encounter.update({
        where: { id: enc.id },
        data: { reminder2hSentAt: now },
      });
    }

    // Nhắc đến giờ mở cuộc gọi Video (cửa sổ -15 phút đến +5 phút quanh giờ hẹn) khi BS chưa mở phòng
    if (
      enc.encounterType === 'TELEHEALTH' &&
      !enc.telehealthSession?.doctorJoinedAt &&
      diffHours >= -5 / 60 &&
      diffHours <= 0.25
    ) {
      const existingDue = this.prisma.notification?.findFirst
        ? await this.prisma.notification.findFirst({
            where: { referenceId: enc.id, type: 'ENCOUNTER_VIDEO_DUE_NOW' },
            select: { id: true },
          })
        : null;
      if (!existingDue) {
        pushBoth({
          type: 'ENCOUNTER_VIDEO_DUE_NOW',
          famTitle: 'Đến giờ Tư vấn Video',
          famContent: `${contractPrefix}Lịch Tư vấn Video lúc ${timeStr} đã tới giờ. Vui lòng sẵn sàng, hệ thống sẽ tự động báo ngay khi bác sĩ mở phòng gọi.`,
          docTitle: 'Đến giờ mở phòng Tư vấn Video',
          docContent: `${contractPrefix}Ca Tư vấn Video lúc ${timeStr} cho ${participantLabel} đã đến giờ. Vui lòng mở cuộc gọi để hệ thống mời gia đình tham gia.`,
        });
      }
    }

    // Nhắc trễ +30 phút (+25p..+90p sau giờ hẹn) khi ca chưa bắt đầu (cả Video lẫn Tại nhà)
    const isUnstartedAtOverdue =
      enc.encounterType === 'TELEHEALTH'
        ? !enc.telehealthSession?.doctorJoinedAt
        : !enc.arrivedAt && !enc.familyConfirmedArrivalAt;
    if (
      !enc.reminder30mOverdueSentAt &&
      isUnstartedAtOverdue &&
      diffHours <= -25 / 60 &&
      diffHours >= -1.5
    ) {
      pushBoth({
        type: 'ENCOUNTER_START_OVERDUE_30M',
        famTitle: `Nhắc lịch ${encounterTypeLabel} quá giờ hẹn 30 phút`,
        famContent: `${contractPrefix}Lịch ${encounterTypeLabel} lúc ${timeStr} đã quá giờ hẹn khoảng 30 phút nhưng chưa ghi nhận bắt đầu.${addressSuffix} Vui lòng kiểm tra thông báo hoặc liên hệ bác sĩ phụ trách.`,
        docTitle: `Nhắc khẩn: Ca ${encounterTypeLabel} đã quá giờ hẹn 30 phút`,
        docContent: `${contractPrefix}Ca ${encounterTypeLabel} lúc ${timeStr} cho ${participantLabel} đã quá giờ hẹn khoảng 30 phút và chưa được bắt đầu.${addressSuffix} Vui lòng kiểm tra và thực hiện ngay.`,
      });

      await this.prisma.encounter.update({
        where: { id: enc.id },
        data: { reminder30mOverdueSentAt: now },
      });
    }
  }

  async runReminders(now: Date = new Date()) {
    const minDate = new Date(now.getTime() - 24 * 3600_000);
    const maxDate = new Date(now.getTime() + 3 * 86_400_000);

    const upcomingEncounters = await this.prisma.encounter.findMany({
      where: {
        encounterStatus: 'CONFIRMED',
        scheduledDate: {
          gte: minDate,
          lte: maxDate,
        },
      },
      include: {
        contract: {
          include: {
            familyUnit: {
              include: { representativeUser: true },
            },
          },
        },
        participants: {
          include: { patient: true },
        },
        doctor: {
          include: { user: true },
        },
        telehealthSession: {
          select: { doctorJoinedAt: true },
        },
      },
    });

    const notificationsToCreate: Array<{
      userId: string;
      title: string;
      content: string;
      type: string;
      referenceId: string;
    }> = [];
    const emailItems: NotificationEmailItem[] = [];

    for (const enc of upcomingEncounters) {
      await this.collectEncounterReminderNotifications(
        enc,
        now,
        notificationsToCreate,
        emailItems,
      );
    }

    if (notificationsToCreate.length > 0) {
      await this.prisma.notification.createMany({
        data: notificationsToCreate,
        skipDuplicates: true,
      });
      await dispatchNotificationEmailsSafely({
        mailer: this.mailer,
        prisma: this.prisma,
        logger: this.logger,
        items: emailItems,
      });
      this.logger.log(
        `Created ${notificationsToCreate.length} automated encounter reminders.`,
      );
    }

    const reconciledCount = await this.reconcilePostVisitEncounters(now);
    const referralReminderCount =
      await this.processReferralOrderReminders(now);

    return {
      processed:
        notificationsToCreate.length + reconciledCount + referralReminderCount,
    };
  }

  private async processReferralOrderReminders(now: Date): Promise<number> {
    if (
      typeof this.prisma.referralOrder?.findMany !== 'function' ||
      typeof this.prisma.referralOrder?.updateMany !== 'function'
    ) {
      return 0;
    }

    const fiveDaysAgo = new Date(now.getTime() - 5 * 86_400_000);
    const candidates =
      (await this.prisma.referralOrder.findMany({
        where: {
          status: 'ISSUED',
          patientProgress: 'PENDING',
          reminderSentAt: null,
          issuedAt: { lte: fiveDaysAgo },
          clinicalEmr: {
            encounter: {
              contract: {
                contractStatus: { notIn: ['CANCELLED', 'TERMINATED'] },
              },
            },
          },
        },
        include: {
          clinicalEmr: {
            select: {
              encounterId: true,
              patient: { select: { fullName: true } },
              encounter: {
                select: {
                  contract: {
                    select: {
                      contractStatus: true,
                      familyUnit: {
                        select: {
                          representativeUserId: true,
                          representativeUser: {
                            select: { id: true, email: true, fullName: true },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      })) ?? [];

    if (candidates.length === 0) {
      return 0;
    }

    const notificationsToCreate: Array<{
      userId: string;
      title: string;
      content: string;
      type: string;
      referenceId: string;
    }> = [];
    const emailItems: NotificationEmailItem[] = [];

    for (const ref of candidates) {
      const claimed = await this.prisma.referralOrder.updateMany({
        where: {
          id: ref.id,
          reminderSentAt: null,
          status: 'ISSUED',
          patientProgress: 'PENDING',
        },
        data: { reminderSentAt: now },
      });
      if (!claimed || claimed.count !== 1) {
        continue;
      }

      const encounterId: string = ref.clinicalEmr?.encounterId ?? ref.emrId;
      const patientName: string =
        ref.clinicalEmr?.patient?.fullName?.trim() || 'thành viên gia đình';
      const familyUnit = ref.clinicalEmr?.encounter?.contract?.familyUnit;
      const repUserId: string | undefined = familyUnit?.representativeUserId;
      if (!repUserId) {
        continue;
      }
      const repUser = familyUnit?.representativeUser as
        | { email?: string | null; fullName?: string | null }
        | undefined;

      const issuedDateVi = new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }).format(new Date(ref.issuedAt));

      const title = 'Nhắc cập nhật kết quả phiếu chỉ định khám thêm';
      const content =
        `Phiếu chỉ định khám thêm ${ref.referralCode} cho ${patientName} ` +
        `(ngày phát hành ${issuedDateVi}) tại ${ref.targetFacilityName} ` +
        `với lý do "${ref.reasonForReferral}" hiện chưa có kết quả cập nhật trên Sổ y bạ.\n\n` +
        `Nếu gia đình đã cho thành viên đi khám hoặc làm xét nghiệm, vui lòng tải kết quả lên Sổ y bạ ` +
        `để bác sĩ tiện theo dõi trong các lần thăm khám tiếp theo (hoặc cập nhật trạng thái nếu gia đình chưa đi khám được).`;

      notificationsToCreate.push({
        userId: repUserId,
        title,
        content,
        type: 'REFERRAL_ORDER_REMINDER_5D',
        referenceId: encounterId,
      });

      emailItems.push({
        userId: repUserId,
        email: repUser?.email ?? null,
        fullName: repUser?.fullName ?? null,
        title,
        content,
        type: 'REFERRAL_ORDER_REMINDER_5D',
        referenceId: encounterId,
        actionPath: '/family/medical-book',
        actionLabel: 'Mở Sổ y bạ gia đình',
      });
    }

    if (notificationsToCreate.length > 0) {
      await this.prisma.notification.createMany({
        data: notificationsToCreate,
        skipDuplicates: true,
      });
      await dispatchNotificationEmailsSafely({
        mailer: this.mailer,
        prisma: this.prisma,
        logger: this.logger,
        items: emailItems,
      });
      this.logger.log(
        `Sent ${notificationsToCreate.length} 5-day referral order reminders.`,
      );
    }

    return notificationsToCreate.length;
  }

  private async reconcilePostVisitEncounters(now: Date): Promise<number> {
    const candidates =
      (await this.prisma.encounter.findMany({
        where: {
          scheduledDate: { lte: now },
          OR: [
            {
              encounterType: 'HOME_VISIT',
              encounterStatus: { in: ['PENDING_RECORD', 'CONFIRMED'] },
            },
            // Ca Video chưa được bấm Hoàn tất cũng phải nộp hồ sơ trước 23:59 ngày khám.
            {
              encounterType: 'TELEHEALTH',
              encounterStatus: { in: ['IN_PROGRESS', 'WRAP_UP'] },
            },
          ],
        },
        include: {
          doctor: { include: { user: true, facility: true } },
          contract: { include: { familyUnit: true } },
          clinicalEmrs: { select: { id: true, isFinalized: true } },
        },
      })) ?? [];

    const notifications: Array<{
      userId: string;
      title: string;
      content: string;
      type: string;
      referenceId: string;
    }> = [];
    let updatedCount = 0;
    let cachedAdminIds: string[] | null = null;

    const getAdminIds = async () => {
      if (cachedAdminIds !== null) return cachedAdminIds;
      const admins =
        (await this.prisma.user?.findMany({
          where: { role: 'ADMIN', status: 'ACTIVE' },
          select: { id: true },
        })) ?? [];
      cachedAdminIds = admins.map((a) => a.id);
      return cachedAdminIds;
    };

    for (const enc of candidates) {
      if (
        enc.encounterStatus === 'DISPUTED' ||
        enc.encounterStatus === 'NO_SHOW'
      ) {
        continue;
      }

      const deadlines = computeHomeVisitDeadlines({
        scheduledDate: enc.scheduledDate,
        scheduledTime: enc.scheduledTime,
        slotWindow: enc.slotWindow,
        cancelReason: (enc as { cancelReason?: string | null }).cancelReason,
      });
      const patch: Record<string, unknown> = {};

      this.handle21hReminder(enc, deadlines, now, notifications, patch);
      this.handleOverdueMark(enc, deadlines, now, notifications, patch);
      // Leo thang dựa trên xác nhận có mặt của gia đình — chỉ áp dụng ca tại nhà.
      if (enc.encounterType === 'HOME_VISIT') {
        await this.handleEscalation(
          enc,
          deadlines,
          now,
          getAdminIds,
          notifications,
          patch,
        );
      }

      if (Object.keys(patch).length > 0) {
        await this.prisma.encounter.update({
          where: { id: enc.id },
          data: patch,
        });
        updatedCount += 1;
      }
    }

    if (notifications.length > 0) {
      await this.prisma.notification.createMany({
        data: notifications,
        skipDuplicates: true,
      });
    }

    return notifications.length + updatedCount;
  }

  private handle21hReminder(
    enc: any,
    deadlines: HomeVisitDeadlines,
    now: Date,
    notifications: Array<{
      userId: string;
      title: string;
      content: string;
      type: string;
      referenceId: string;
    }>,
    patch: Record<string, unknown>,
  ) {
    if (
      enc.doctorCompletedAt != null ||
      enc.reminder21hSentAt != null ||
      now.getTime() < deadlines.reminder21hAt.getTime() ||
      now.getTime() > deadlines.recordDeadlineAt.getTime()
    ) {
      return;
    }
    const visitLabel =
      enc.encounterType === 'TELEHEALTH' ? '[Tư vấn Video] ' : '[Khám tại nhà] ';
    const contractCode = (enc.contract as { contractNumber?: string | null })
      ?.contractNumber?.trim();
    const prefix = contractCode ? `[#${contractCode}] ${visitLabel}` : visitLabel;
    if (enc.doctor?.user?.id) {
      notifications.push({
        userId: enc.doctor.user.id,
        title: 'Nhắc hoàn tất hồ sơ khám trước 23:59',
        content: `${prefix}Ca khám hôm nay vẫn chưa được bấm Hoàn tất. Vui lòng chốt hồ sơ các thành viên và hoàn tất trước 23:59.`,
        type: 'ENCOUNTER_RECORD_DUE_SOON',
        referenceId: enc.id,
      });
    }
    patch.reminder21hSentAt = now;
  }

  private handleOverdueMark(
    enc: any,
    deadlines: HomeVisitDeadlines,
    now: Date,
    notifications: Array<{
      userId: string;
      title: string;
      content: string;
      type: string;
      referenceId: string;
    }>,
    patch: Record<string, unknown>,
  ) {
    if (
      enc.doctorCompletedAt != null ||
      enc.recordOverdueAt != null ||
      now.getTime() <= deadlines.recordDeadlineAt.getTime()
    ) {
      return;
    }
    patch.recordOverdueAt = now;
    const visitLabel =
      enc.encounterType === 'TELEHEALTH' ? '[Tư vấn Video] ' : '[Khám tại nhà] ';
    const contractCode = (enc.contract as { contractNumber?: string | null })
      ?.contractNumber?.trim();
    const prefix = contractCode ? `[#${contractCode}] ${visitLabel}` : visitLabel;
    if (enc.doctor?.user?.id) {
      notifications.push({
        userId: enc.doctor.user.id,
        title: 'Hồ sơ ca khám đã quá hạn (Mức 1)',
        content: `${prefix}Ca khám đã quá hạn nộp hồ sơ 23:59 ngày khám. Vui lòng hoàn tất và nhập lý do nộp trễ.`,
        type: 'ENCOUNTER_RECORD_OVERDUE',
        referenceId: enc.id,
      });
    }
    if (enc.doctor?.facility?.userId) {
      const encounterKindVi =
        enc.encounterType === 'TELEHEALTH' ? 'tư vấn video' : 'khám tại nhà';
      notifications.push({
        userId: enc.doctor.facility.userId,
        title: 'Cảnh báo bác sĩ quá hạn hồ sơ ca khám',
        content: `Một ca ${encounterKindVi} thuộc cơ sở đã quá hạn 23:59 ngày khám nhưng bác sĩ chưa hoàn tất hồ sơ.`,
        type: 'ENCOUNTER_RECORD_OVERDUE_ESCALATION',
        referenceId: enc.id,
      });
    }
  }

  private async handleEscalation(
    enc: any,
    deadlines: HomeVisitDeadlines,
    now: Date,
    getAdminIds: () => Promise<string[]>,
    notifications: Array<{
      userId: string;
      title: string;
      content: string;
      type: string;
      referenceId: string;
    }>,
    patch: Record<string, unknown>,
  ) {
    if (
      enc.doctorCompletedAt != null ||
      enc.overdueEscalatedAt != null ||
      now.getTime() <= deadlines.escalationAt.getTime()
    ) {
      return;
    }
    patch.overdueEscalatedAt = now;

    if (enc.familyConfirmedArrivalAt != null) {
      if (enc.doctor?.facility?.userId) {
        notifications.push({
          userId: enc.doctor.facility.userId,
          title: 'Leo thang quá hạn hồ sơ > 24 giờ',
          content:
            'Gia đình đã xác nhận bác sĩ có mặt nhưng hồ sơ ca khám vẫn chưa hoàn tất sau 24 giờ quá hạn.',
          type: 'ENCOUNTER_RECORD_OVERDUE_ESCALATION',
          referenceId: enc.id,
        });
      }
      const adminIds = await getAdminIds();
      for (const adminId of adminIds) {
        notifications.push({
          userId: adminId,
          title: 'Leo thang quá hạn hồ sơ > 24 giờ',
          content:
            'Ca khám tại nhà đã quá hạn hồ sơ trên 24 giờ sau khi gia đình xác nhận bác sĩ có mặt.',
          type: 'ENCOUNTER_RECORD_OVERDUE_ESCALATION',
          referenceId: enc.id,
        });
      }
    } else if (enc.contract?.familyUnit?.representativeUserId) {
      notifications.push({
        userId: enc.contract.familyUnit.representativeUserId,
        title: 'Xác nhận buổi khám tại nhà',
        content:
          'Vui lòng xác nhận 1 chạm buổi khám tại nhà đã diễn ra hay chưa để hệ thống hỗ trợ xử lý kịp thời.',
        type: 'ENCOUNTER_ATTENDANCE_CHECK',
        referenceId: enc.id,
      });
    }
  }
}
