import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import {
  getContractSignerRole,
  writeBusinessAudit,
} from '../../../core/business/business-helpers';
import { TechnicalIssueErrorCode } from '../../../core/constants/error-codes.constant';
import { PrismaService } from '../../../core/database/prisma.service';
import { CoreMailerService } from '../../../core/mailer/core-mailer.service';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import type {
  CreateTechnicalIssueDto,
  ListTechnicalIssuesQueryDto,
  UpdateTechnicalIssueStatusDto,
} from '../dtos/technical-issue.dto';
import {
  OPEN_TECHNICAL_ISSUE_STATUSES,
  TECHNICAL_ISSUE_AREA_LABELS,
  TECHNICAL_ISSUE_DEDUPE_WINDOW_MS,
  TECHNICAL_ISSUE_TYPES,
  canTransitionTechnicalIssue,
  sanitizeTechnicalContext,
} from '../technical-issue-rules';

const ISSUE_INCLUDE = {
  reporter: { select: { id: true, fullName: true, role: true } },
  encounter: {
    select: {
      id: true,
      encounterType: true,
      scheduledDate: true,
      encounterStatus: true,
    },
  },
} satisfies Prisma.TechnicalIssueReportInclude;

function fail(
  errorCode: TechnicalIssueErrorCode,
  status: HttpStatus,
  message: string,
): never {
  throw new BaseApiException({
    errorCode,
    status,
    message,
    detail: message,
    conditions: [{ code: errorCode, condition: message, message }],
  });
}

@Injectable()
export class TechnicalIssuesService {
  private readonly logger = new Logger(TechnicalIssuesService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly mailer?: CoreMailerService,
  ) {}

  /** Lỗi gọi video xảy ra giữa buổi khám nên cần Admin biết ngay: gửi thêm email (không chặn luồng chính). */
  private async emailAdminsAboutUrgentIssue(
    issue: { reportCode: string; description: string; issueType: string },
    reporter: { fullName: string },
    role: string,
    adminEmails: string[],
  ) {
    if (!this.mailer || adminEmails.length === 0) return;
    const escape = (v: string) =>
      v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const subject = `[FamiDoc] Lỗi gọi video cần xử lý gấp (${issue.reportCode})`;
    const text = [
      'Kính gửi Ban quản trị FamiDoc,',
      '',
      `${reporter.fullName} (${role}) vừa báo lỗi gọi video:`,
      `- Mã báo lỗi: ${issue.reportCode}`,
      `- Nội dung: ${issue.description}`,
      '',
      'Vui lòng đăng nhập Quản trị > Tranh chấp > Lỗi kỹ thuật để kiểm tra và xử lý.',
    ].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#1e293b;">
      <h3 style="color:#0037c1;">Lỗi gọi video cần xử lý gấp (${escape(issue.reportCode)})</h3>
      <p><strong>${escape(reporter.fullName)}</strong> (${escape(role)}) vừa báo lỗi gọi video:</p>
      <p style="padding:12px;background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;">${escape(issue.description)}</p>
      <p>Vui lòng đăng nhập Quản trị &gt; Tranh chấp &gt; <strong>Lỗi kỹ thuật</strong> để kiểm tra và xử lý.</p></div>`;
    try {
      await this.mailer.sendMail({ to: adminEmails, subject, text, html });
    } catch (err) {
      this.logger.warn(
        `Không gửi được email báo lỗi ${issue.reportCode} cho Admin: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async create(actor: AuthenticatedUser, dto: CreateTechnicalIssueDto) {
    if (!TECHNICAL_ISSUE_TYPES[dto.area].includes(dto.issueType)) {
      fail(
        TechnicalIssueErrorCode.TECHNICAL_ISSUE_TYPE_INVALID,
        HttpStatus.BAD_REQUEST,
        'Loại lỗi không thuộc khu vực đã chọn.',
      );
    }
    const context = sanitizeTechnicalContext(dto.context);
    let adminEmails: string[] = [];

    const result = await this.prisma.$transaction(async (tx) => {
      if (dto.encounterId) {
        const encounter = await tx.encounter.findUnique({
          where: { id: dto.encounterId },
          select: {
            contract: {
              select: {
                familyUnit: { select: { representativeUserId: true } },
                facility: { select: { userId: true } },
                doctor: { select: { userId: true } },
              },
            },
          },
        });
        let allowed = false;
        if (encounter?.contract) {
          try {
            getContractSignerRole(encounter.contract as never, actor);
            allowed = true;
          } catch {
            allowed = false;
          }
        }
        if (!allowed) {
          fail(
            TechnicalIssueErrorCode.TECHNICAL_ISSUE_ENCOUNTER_NOT_FOUND,
            HttpStatus.NOT_FOUND,
            'Không tìm thấy lượt khám để gắn báo lỗi.',
          );
        }
      }

      // Cùng người báo lại cùng lỗi trong thời gian ngắn thì gộp, tránh làm ngập Admin.
      const duplicate = await tx.technicalIssueReport.findFirst({
        where: {
          reporterUserId: actor.id,
          area: dto.area,
          encounterId: dto.encounterId ?? null,
          status: { in: OPEN_TECHNICAL_ISSUE_STATUSES },
          createdAt: {
            gte: new Date(Date.now() - TECHNICAL_ISSUE_DEDUPE_WINDOW_MS),
          },
        },
        include: ISSUE_INCLUDE,
        orderBy: { createdAt: 'desc' },
      });
      if (duplicate) return { ...duplicate, duplicate: true };

      const created = await tx.technicalIssueReport.create({
        data: {
          reportCode: `LKT-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
          reporterUserId: actor.id,
          reporterRole: actor.role,
          encounterId: dto.encounterId ?? null,
          area: dto.area,
          issueType: dto.issueType,
          description: dto.description,
          context,
        },
        include: ISSUE_INCLUDE,
      });
      await writeBusinessAudit(
        tx,
        actor.id,
        'SUBMIT_TECHNICAL_ISSUE',
        'technical_issues',
        created.id,
      );

      const admins = await tx.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true, email: true },
      });
      adminEmails = admins
        .map((admin) => admin.email?.trim() ?? '')
        .filter(Boolean);
      if (admins.length > 0) {
        await tx.notification.createMany({
          data: admins.map((admin) => ({
            userId: admin.id,
            title: `Báo lỗi kỹ thuật mới (${created.reportCode})`,
            content: `${created.reporter.fullName} (${actor.role}) báo lỗi "${TECHNICAL_ISSUE_AREA_LABELS[dto.area]}". Vui lòng kiểm tra và xử lý.`,
            type: 'TECHNICAL_ISSUE',
            referenceId: created.id,
          })),
        });
      }
      return { ...created, duplicate: false };
    });
    if (dto.area === 'VIDEO_CALL' && !result.duplicate) {
      await this.emailAdminsAboutUrgentIssue(
        result,
        result.reporter,
        actor.role,
        adminEmails,
      );
    }
    return result;
  }

  async list(actor: AuthenticatedUser, query: ListTechnicalIssuesQueryDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 20));
    const where: Prisma.TechnicalIssueReportWhereInput = {
      ...(actor.role === 'ADMIN' ? {} : { reporterUserId: actor.id }),
      ...(query.status ? { status: query.status } : {}),
      ...(query.area ? { area: query.area } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.technicalIssueReport.findMany({
        where,
        include: ISSUE_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.technicalIssueReport.count({ where }),
    ]);
    return { items, total, page, limit };
  }

  async detail(actor: AuthenticatedUser, id: string) {
    const item = await this.prisma.technicalIssueReport.findUnique({
      where: { id },
      include: ISSUE_INCLUDE,
    });
    if (!item || (actor.role !== 'ADMIN' && item.reporterUserId !== actor.id)) {
      fail(
        TechnicalIssueErrorCode.TECHNICAL_ISSUE_NOT_FOUND,
        HttpStatus.NOT_FOUND,
        'Không tìm thấy báo lỗi kỹ thuật.',
      );
    }
    return item;
  }

  async updateStatus(
    actor: AuthenticatedUser,
    id: string,
    dto: UpdateTechnicalIssueStatusDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.technicalIssueReport.findUnique({
        where: { id },
        select: {
          id: true,
          reportCode: true,
          status: true,
          reporterUserId: true,
        },
      });
      if (!existing) {
        fail(
          TechnicalIssueErrorCode.TECHNICAL_ISSUE_NOT_FOUND,
          HttpStatus.NOT_FOUND,
          'Không tìm thấy báo lỗi kỹ thuật.',
        );
      }
      if (!canTransitionTechnicalIssue(existing.status, dto.status)) {
        fail(
          TechnicalIssueErrorCode.TECHNICAL_ISSUE_INVALID_TRANSITION,
          HttpStatus.CONFLICT,
          'Không thể chuyển báo lỗi sang trạng thái này từ trạng thái hiện tại.',
        );
      }
      if (dto.status !== 'IN_REVIEW' && !dto.note) {
        fail(
          TechnicalIssueErrorCode.TECHNICAL_ISSUE_NOTE_REQUIRED,
          HttpStatus.BAD_REQUEST,
          'Vui lòng nhập nội dung đã xử lý để gửi lại cho người báo lỗi.',
        );
      }
      const finished = dto.status !== 'IN_REVIEW';
      const updated = await tx.technicalIssueReport.update({
        where: { id },
        data: {
          status: dto.status,
          ...(finished
            ? {
                resolutionNote: dto.note,
                resolvedByUserId: actor.id,
                resolvedAt: new Date(),
              }
            : {}),
        },
        include: ISSUE_INCLUDE,
      });
      await writeBusinessAudit(
        tx,
        actor.id,
        `TECHNICAL_ISSUE_${dto.status}`,
        'technical_issues',
        id,
      );
      await tx.notification.create({
        data: {
          userId: existing.reporterUserId,
          title:
            dto.status === 'IN_REVIEW'
              ? `Nền tảng đang xử lý lỗi bạn báo (${existing.reportCode})`
              : `Nền tảng đã xử lý lỗi bạn báo (${existing.reportCode})`,
          content:
            dto.status === 'IN_REVIEW'
              ? 'Ban quản trị FamiDoc đã tiếp nhận và đang khắc phục lỗi kỹ thuật bạn báo. Chúng tôi sẽ thông báo khi xong.'
              : dto.note!.slice(0, 300),
          type: 'TECHNICAL_ISSUE',
          referenceId: id,
        },
      });
      return updated;
    });
  }
}
