import { dispatchNotificationEmailsSafely } from '../mailer/notification-email.helper';

describe('dispatchNotificationEmailsSafely', () => {
  it('tra cứu email người nhận từ Prisma và gửi email thành công', async () => {
    const mailer = { sendMail: jest.fn().mockResolvedValue({ messageId: 'm1' }) };
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'fam-1',
            email: 'family@example.com',
            fullName: 'Nguyễn Văn A',
          },
          {
            id: 'doc-1',
            email: 'doctor@example.com',
            fullName: 'BS. Minh',
          },
        ]),
      },
    };

    const res = await dispatchNotificationEmailsSafely({
      mailer,
      prisma,
      items: [
        {
          userId: 'fam-1',
          title: 'Bác sĩ đã mở phòng Tư vấn Video',
          content: 'Vui lòng vào phòng ngay.',
          type: 'TELEHEALTH_ROOM_OPENED',
          referenceId: 'enc-1',
          actionPath: '/family/telemedicine?encounterId=enc-1',
        },
        {
          userId: 'doc-1',
          title: 'Nhắc lịch khám trước 24 giờ',
          content: 'Ngày mai có ca khám lúc 09:00.',
          type: 'ENCOUNTER_REMINDER_24H',
          referenceId: 'enc-1',
        },
      ],
    });

    expect(res).toEqual({ sent: 2, failed: 0 });
    expect(mailer.sendMail).toHaveBeenCalledTimes(2);
    expect(mailer.sendMail).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        to: 'family@example.com',
        subject: '[FamiDoc] Bác sĩ đã mở phòng Tư vấn Video',
        html: expect.stringContaining('/family/telemedicine?encounterId=enc-1'),
      }),
    );
  });

  it('không ném lỗi ra ngoài khi SMTP/JMAP gửi thất bại (non-blocking)', async () => {
    const mailer = {
      sendMail: jest.fn().mockRejectedValue(new Error('SMTP connection refused')),
    };
    const logger = { warn: jest.fn() };

    const res = await dispatchNotificationEmailsSafely({
      mailer,
      logger,
      items: [
        {
          userId: 'fam-1',
          email: 'family@example.com',
          title: 'Nhắc lịch quá giờ hẹn 30 phút',
          content: 'Ca khám đã quá 30 phút.',
          type: 'ENCOUNTER_START_OVERDUE_30M',
          referenceId: 'enc-2',
        },
      ],
    });

    expect(res).toEqual({ sent: 0, failed: 1 });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('SMTP connection refused'),
    );
  });
});
