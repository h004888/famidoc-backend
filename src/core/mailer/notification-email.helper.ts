import type { Logger } from '@nestjs/common';
import type { SendMailOptions } from './core-mailer.service';

export interface MailerSenderLike {
  sendMail(options: SendMailOptions): Promise<unknown>;
}

export interface NotificationEmailPrismaLike {
  user?: {
    findMany?: (args: {
      where: { id: { in: string[] } };
      select: { id: true; email: true; fullName: true };
    }) => Promise<Array<{ id: string; email?: string | null; fullName?: string | null }>>;
  };
}

export interface NotificationEmailItem {
  userId: string;
  title: string;
  content: string;
  type?: string;
  referenceId?: string | null;
  email?: string | null;
  fullName?: string | null;
  actionPath?: string | null;
  actionLabel?: string | null;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function resolveFrontendBaseUrl(): string {
  const raw =
    process.env.FRONTEND_APP_URL?.trim() ||
    process.env.APP_URL?.trim() ||
    process.env.CORS_ORIGIN?.split(',')[0]?.trim() ||
    'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function buildNotificationEmailContent(item: NotificationEmailItem): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = `[FamiDoc] ${item.title}`;
  const greetingName = item.fullName?.trim();
  const greeting = greetingName ? `Xin chào ${greetingName},` : 'Xin chào,';
  const baseUrl = resolveFrontendBaseUrl();
  const actionUrl = item.actionPath
    ? item.actionPath.startsWith('http')
      ? item.actionPath
      : `${baseUrl}${item.actionPath.startsWith('/') ? '' : '/'}${item.actionPath}`
    : null;
  const actionLabel = item.actionLabel?.trim() || 'Mở trên FamiDoc';

  const textParts = [greeting, '', item.content];
  if (actionUrl) {
    textParts.push('', `${actionLabel}: ${actionUrl}`);
  }
  textParts.push('', 'Trân trọng,', 'Hệ thống FamiDoc');

  const html = [
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#0f172a;line-height:1.6;">',
    `<p style="margin:0 0 12px;">${escapeHtml(greeting)}</p>`,
    `<h2 style="margin:0 0 12px;font-size:17px;color:#0f172a;">${escapeHtml(item.title)}</h2>`,
    `<p style="margin:0 0 16px;white-space:pre-line;">${escapeHtml(item.content)}</p>`,
    actionUrl
      ? `<p style="margin:16px 0;"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:#0f766e;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">${escapeHtml(actionLabel)}</a></p>`
      : '',
    '<p style="margin:20px 0 0;font-size:12px;color:#64748b;">Trân trọng,<br/>Hệ thống Chăm sóc Sức khỏe Gia đình FamiDoc</p>',
    '</div>',
  ]
    .filter(Boolean)
    .join('');

  return {
    subject,
    text: textParts.join('\n'),
    html,
  };
}

/**
 * Gửi email song song với thông báo nền tảng một cách non-blocking:
 * không bao giờ ném lỗi SMTP/JMAP làm hỏng giao dịch database chính.
 */
export async function dispatchNotificationEmailsSafely(params: {
  mailer?: MailerSenderLike | null;
  prisma?: NotificationEmailPrismaLike | null;
  logger?: Pick<Logger, 'warn'>;
  items: NotificationEmailItem[];
}): Promise<{ sent: number; failed: number }> {
  const { mailer, prisma, logger, items } = params;
  if (!mailer || items.length === 0) {
    return { sent: 0, failed: 0 };
  }

  const missingUserIds = Array.from(
    new Set(
      items
        .filter((it) => !it.email?.trim() && Boolean(it.userId))
        .map((it) => it.userId),
    ),
  );

  const userById = new Map<
    string,
    { email?: string | null; fullName?: string | null }
  >();
  if (missingUserIds.length > 0 && typeof prisma?.user?.findMany === 'function') {
    try {
      const users = await prisma.user.findMany({
        where: { id: { in: missingUserIds } },
        select: { id: true, email: true, fullName: true },
      });
      for (const u of users) {
        userById.set(u.id, { email: u.email, fullName: u.fullName });
      }
    } catch (err) {
      logger?.warn(
        `Không truy vấn được email người nhận thông báo: ${(err as Error)?.message ?? String(err)}`,
      );
    }
  }

  let sent = 0;
  let failed = 0;
  const dedupeKey = new Set<string>();

  for (const item of items) {
    const resolvedUser = userById.get(item.userId);
    const to = item.email?.trim() || resolvedUser?.email?.trim() || '';
    if (!to) continue;

    const key = `${to.toLowerCase()}::${item.type ?? ''}::${item.referenceId ?? ''}::${item.title}`;
    if (dedupeKey.has(key)) continue;
    dedupeKey.add(key);

    const payload = buildNotificationEmailContent({
      ...item,
      fullName: item.fullName ?? resolvedUser?.fullName ?? null,
    });

    try {
      await mailer.sendMail({
        to,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
      });
      sent++;
    } catch (err) {
      failed++;
      logger?.warn(
        `Gửi email thông báo (${item.type ?? 'GENERAL'}) tới ${to} thất bại (không rollback DB): ${(err as Error)?.message ?? String(err)}`,
      );
    }
  }

  return { sent, failed };
}
