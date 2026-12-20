import { of } from 'rxjs';
import { CareChatController } from '../care-chat.controller';
import type { CareChatService } from '../care-chat.service';
import type { CareChatSseService } from '../care-chat-sse.service';
import type { Response } from 'express';

describe('CareChatController', () => {
  let controller: CareChatController;
  let careChatService: jest.Mocked<CareChatService>;
  let sseService: jest.Mocked<CareChatSseService>;

  const actor = { id: 'user-1', role: 'FAMILY_REP', fullName: 'Nguyen Van A' };

  beforeEach(() => {
    careChatService = {
      getUnreadSummary: jest.fn(),
      listConversations: jest.fn(),
      listMessages: jest.fn(),
      sendMessage: jest.fn(),
      uploadAttachment: jest.fn(),
      downloadAttachment: jest.fn(),
      markAsRead: jest.fn(),
    } as unknown as jest.Mocked<CareChatService>;

    sseService = {
      subscribe: jest.fn(),
    } as unknown as jest.Mocked<CareChatSseService>;

    controller = new CareChatController(careChatService, sseService);
  });

  it('delegates SSE stream, unread summary, list, send, and markAsRead to services', async () => {
    const stream$ = of({ data: { ok: true } });
    sseService.subscribe.mockReturnValue(stream$);
    expect(controller.stream({ user: actor })).toBe(stream$);
    expect(sseService.subscribe).toHaveBeenCalledWith('user-1');

    careChatService.getUnreadSummary.mockResolvedValue({
      totalUnread: 2,
      unreadByContractId: { 'c-1': 2 },
    });
    expect(await controller.getUnreadSummary({ user: actor })).toEqual({
      totalUnread: 2,
      unreadByContractId: { 'c-1': 2 },
    });

    await controller.listConversations({ user: actor }, { filter: 'UNREAD' });
    expect(careChatService.listConversations).toHaveBeenCalledWith(actor, {
      filter: 'UNREAD',
    });

    await controller.listMessages('c-1', { user: actor }, { limit: 20 });
    expect(careChatService.listMessages).toHaveBeenCalledWith(
      'c-1',
      actor,
      undefined,
      20,
      undefined,
    );

    await controller.sendMessage('c-1', { user: actor }, { content: 'Hi' });
    expect(careChatService.sendMessage).toHaveBeenCalledWith(
      'c-1',
      actor,
      'Hi',
      undefined,
    );

    await controller.markAsRead(
      'c-1',
      { user: actor },
      { lastReadMessageId: 'm-1' },
    );
    expect(careChatService.markAsRead).toHaveBeenCalledWith(
      'c-1',
      actor,
      'm-1',
      undefined,
    );
  });

  it('sets Content-Type and Content-Disposition headers when downloading attachment', async () => {
    careChatService.downloadAttachment.mockResolvedValue({
      buffer: Buffer.from('pdf-bytes'),
      mimeType: 'application/pdf',
      fileName: 'ket-qua.pdf',
    });

    const res = {
      setHeader: jest.fn(),
      send: jest.fn(),
    } as unknown as Response;

    await controller.downloadAttachment('c-1', 'm-1', { user: actor }, res);

    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf');
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'inline; filename="ket-qua.pdf"',
    );
    expect(res.send).toHaveBeenCalledWith(Buffer.from('pdf-bytes'));
  });
});
