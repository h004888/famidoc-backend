import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import type { PrismaService } from '../../../core/database/prisma.service';
import { TechnicalIssuesService } from '../services/technical-issues.service';
import {
  canTransitionTechnicalIssue,
  sanitizeTechnicalContext,
} from '../technical-issue-rules';

const family: AuthenticatedUser = { id: 'family', role: 'FAMILY_REP', familyUnitId: 'fu' };
const doctor: AuthenticatedUser = { id: 'doctor', role: 'DOCTOR', familyUnitId: null };
const admin: AuthenticatedUser = { id: 'admin', role: 'ADMIN', familyUnitId: null };
const encounterId = '99999999-9999-4999-8999-999999999999';

function build(mailer?: { sendMail: jest.Mock }) {
  const tx = {
    encounter: { findUnique: jest.fn() },
    technicalIssueReport: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      update: jest.fn(),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'a1', email: 'a1@famidoc.vn' },
        { id: 'a2', email: ' a2@famidoc.vn ' },
      ]),
    },
    notification: { createMany: jest.fn(), create: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  const prisma = {
    ...tx,
    $transaction: (work: (t: typeof tx) => unknown) => work(tx),
  } as unknown as PrismaService;
  return { tx, service: new TechnicalIssuesService(prisma, mailer as never) };
}

const contractParties = {
  contract: {
    familyUnit: { representativeUserId: 'family' },
    facility: { userId: 'facility' },
    doctor: { userId: 'doctor' },
  },
};
const base = {
  area: 'VIDEO_CALL' as const,
  issueType: 'NO_AUDIO',
  description: 'Gọi video nhưng không nghe được tiếng.',
};

describe('TechnicalIssuesService', () => {
  it('tạo báo lỗi, thông báo mọi Admin đang hoạt động và lọc ngữ cảnh', async () => {
    const { tx, service } = build();
    tx.technicalIssueReport.create.mockResolvedValue({
      id: 'r1',
      reportCode: 'LKT-ABCDEFGH',
      reporter: { fullName: 'Nguyễn Văn A' },
    });
    const res = await service.create(family, {
      ...base,
      context: { browser: 'Chrome', 'bad key!': 'x', nested: { a: 1 } },
    });
    expect(res.duplicate).toBe(false);
    expect(tx.technicalIssueReport.create.mock.calls[0][0].data.context).toEqual({
      browser: 'Chrome',
    });
    expect(tx.notification.createMany.mock.calls[0][0].data).toHaveLength(2);
    expect(tx.notification.createMany.mock.calls[0][0].data[0]).toMatchObject({
      userId: 'a1',
      type: 'TECHNICAL_ISSUE',
      referenceId: 'r1',
    });
  });

  describe('Email cho Admin', () => {
    const created = {
      id: 'r1',
      reportCode: 'LKT-ABCDEFGH',
      description: 'Gọi video nhưng <b>không</b> nghe được tiếng.',
      issueType: 'NO_AUDIO',
      reporter: { fullName: 'Nguyễn Văn A' },
    };

    it('lỗi gọi video: gửi thêm email cho mọi Admin và escape HTML', async () => {
      const mailer = { sendMail: jest.fn().mockResolvedValue(undefined) };
      const { tx, service } = build(mailer);
      tx.technicalIssueReport.create.mockResolvedValue(created);
      await service.create(family, base);
      expect(mailer.sendMail).toHaveBeenCalledTimes(1);
      const mail = mailer.sendMail.mock.calls[0][0];
      expect(mail.to).toEqual(['a1@famidoc.vn', 'a2@famidoc.vn']);
      expect(mail.subject).toContain('LKT-ABCDEFGH');
      expect(mail.html).toContain('&lt;b&gt;không&lt;/b&gt;');
      expect(mail.html).not.toContain('<b>không</b>');
    });

    it('khu vực khác (chat, hồ sơ) chỉ thông báo trong nền tảng, không gửi email', async () => {
      const mailer = { sendMail: jest.fn() };
      const { tx, service } = build(mailer);
      tx.technicalIssueReport.create.mockResolvedValue(created);
      await service.create(family, { area: 'CHAT', issueType: 'MESSAGE_NOT_SENT', description: base.description });
      expect(mailer.sendMail).not.toHaveBeenCalled();
    });

    it('báo trùng không gửi email lại; lỗi gửi mail không làm hỏng việc tạo báo lỗi', async () => {
      const mailer = { sendMail: jest.fn().mockRejectedValue(new Error('SMTP down')) };
      const { tx, service } = build(mailer);
      tx.technicalIssueReport.findFirst.mockResolvedValueOnce({ id: 'r0', reportCode: 'LKT-OLD' });
      await service.create(family, base);
      expect(mailer.sendMail).not.toHaveBeenCalled();

      tx.technicalIssueReport.create.mockResolvedValue(created);
      await expect(service.create(family, base)).resolves.toMatchObject({ duplicate: false });
      expect(mailer.sendMail).toHaveBeenCalledTimes(1);
    });
  });

  it('từ chối loại lỗi không thuộc khu vực', async () => {
    const { service } = build();
    await expect(
      service.create(family, { ...base, issueType: 'SAVE_FAILED' }),
    ).rejects.toMatchObject({
      errorCode: 'TECHNICAL_ISSUE_TYPE_INVALID',
      status: 400,
    });
  });

  it('gộp báo lỗi trùng trong 10 phút, không thông báo lại cho Admin', async () => {
    const { tx, service } = build();
    tx.technicalIssueReport.findFirst.mockResolvedValue({ id: 'r0', reportCode: 'LKT-OLD' });
    const res = await service.create(family, base);
    expect(res).toMatchObject({ id: 'r0', duplicate: true });
    expect(tx.technicalIssueReport.create).not.toHaveBeenCalled();
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });

  it('chỉ cho báo lỗi gắn ca khám mà mình là một bên của hợp đồng', async () => {
    const { tx, service } = build();
    tx.encounter.findUnique.mockResolvedValue(contractParties);
    tx.technicalIssueReport.create.mockResolvedValue({
      id: 'r1',
      reportCode: 'LKT-1',
      reporter: { fullName: 'BS' },
    });
    await expect(
      service.create(doctor, { ...base, encounterId }),
    ).resolves.toBeDefined();

    const stranger: AuthenticatedUser = { id: 'x', role: 'DOCTOR', familyUnitId: null };
    await expect(
      service.create(stranger, { ...base, encounterId }),
    ).rejects.toMatchObject({
      errorCode: 'TECHNICAL_ISSUE_ENCOUNTER_NOT_FOUND',
      status: 404,
    });
    tx.encounter.findUnique.mockResolvedValue(null);
    await expect(
      service.create(doctor, { ...base, encounterId }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('người báo chỉ xem báo lỗi của mình, Admin xem tất cả', async () => {
    const { tx, service } = build();
    await service.list(family, {});
    expect(tx.technicalIssueReport.findMany.mock.calls[0][0].where).toMatchObject({
      reporterUserId: 'family',
    });
    await service.list(admin, { status: 'OPEN' });
    const where = tx.technicalIssueReport.findMany.mock.calls[1][0].where;
    expect(where).toEqual({ status: 'OPEN' });

    tx.technicalIssueReport.findUnique.mockResolvedValue({ id: 'r1', reporterUserId: 'other' });
    await expect(service.detail(family, 'r1')).rejects.toMatchObject({ status: 404 });
    await expect(service.detail(admin, 'r1')).resolves.toBeDefined();
  });

  describe('Admin cập nhật trạng thái', () => {
    const existing = (status: string) => ({
      id: 'r1',
      reportCode: 'LKT-1',
      status,
      reporterUserId: 'family',
    });

    it('IN_REVIEW báo cho người gửi là nền tảng đang xử lý, không cần ghi chú', async () => {
      const { tx, service } = build();
      tx.technicalIssueReport.findUnique.mockResolvedValue(existing('OPEN'));
      tx.technicalIssueReport.update.mockResolvedValue({ id: 'r1' });
      await service.updateStatus(admin, 'r1', { status: 'IN_REVIEW' });
      expect(tx.notification.create.mock.calls[0][0].data).toMatchObject({
        userId: 'family',
        type: 'TECHNICAL_ISSUE',
        title: expect.stringContaining('đang xử lý'),
      });
      expect(tx.technicalIssueReport.update.mock.calls[0][0].data).toEqual({
        status: 'IN_REVIEW',
      });
    });

    it('RESOLVED bắt buộc ghi chú và gửi nội dung xử lý cho người báo', async () => {
      const { tx, service } = build();
      tx.technicalIssueReport.findUnique.mockResolvedValue(existing('IN_REVIEW'));
      tx.technicalIssueReport.update.mockResolvedValue({ id: 'r1' });
      await expect(
        service.updateStatus(admin, 'r1', { status: 'RESOLVED' }),
      ).rejects.toMatchObject({ errorCode: 'TECHNICAL_ISSUE_NOTE_REQUIRED' });
      await service.updateStatus(admin, 'r1', {
        status: 'RESOLVED',
        note: 'Đã sửa lỗi máy chủ video, vui lòng thử lại.',
      });
      expect(tx.notification.create.mock.calls[0][0].data.content).toContain(
        'Đã sửa lỗi máy chủ video',
      );
      expect(tx.technicalIssueReport.update.mock.calls[0][0].data).toMatchObject({
        status: 'RESOLVED',
        resolvedByUserId: 'admin',
      });
    });

    it('không cho chuyển ngược trạng thái đã đóng', async () => {
      const { tx, service } = build();
      tx.technicalIssueReport.findUnique.mockResolvedValue(existing('CLOSED'));
      await expect(
        service.updateStatus(admin, 'r1', { status: 'IN_REVIEW' }),
      ).rejects.toMatchObject({
        errorCode: 'TECHNICAL_ISSUE_INVALID_TRANSITION',
        status: 409,
      });
    });
  });

  it('quy tắc chuyển trạng thái và lọc ngữ cảnh', () => {
    expect(canTransitionTechnicalIssue('OPEN', 'RESOLVED')).toBe(true);
    expect(canTransitionTechnicalIssue('RESOLVED', 'IN_REVIEW')).toBe(false);
    const long = 'x'.repeat(500);
    expect(sanitizeTechnicalContext({ a: long }).a).toHaveLength(200);
    expect(sanitizeTechnicalContext(undefined)).toEqual({});
  });
});
