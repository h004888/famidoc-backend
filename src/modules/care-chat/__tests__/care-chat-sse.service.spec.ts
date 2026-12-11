import { firstValueFrom, take } from 'rxjs';
import { CareChatSseService } from '../care-chat-sse.service';

describe('CareChatSseService', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('tracks active connections and cleans up on unsubscribe', async () => {
    jest.useFakeTimers();
    const service = new CareChatSseService();
    expect(service.hasActiveConnections('user-1')).toBe(false);

    const stream$ = service.subscribe('user-1');
    const receivedPromise = firstValueFrom(stream$.pipe(take(1)));

    expect(service.hasActiveConnections('user-1')).toBe(true);
    service.emitToUser('user-1', 'care_message_created', { contractId: 'c1' });

    const event = await receivedPromise;
    expect(event.type).toBe('care_message_created');
    expect(event.data).toEqual({ contractId: 'c1' });
    expect(service.hasActiveConnections('user-1')).toBe(false);
  });
});
