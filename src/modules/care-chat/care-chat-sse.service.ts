import { Injectable, MessageEvent } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';

export type CareChatSseEventType =
  | 'care_message_created'
  | 'care_conversation_read'
  | 'care_system_event'
  | 'heartbeat';

@Injectable()
export class CareChatSseService {
  private readonly userStreams = new Map<string, Set<Subject<MessageEvent>>>();
  private readonly heartbeatMs: number;

  constructor() {
    this.heartbeatMs = 25_000;
  }

  subscribe(userId: string): Observable<MessageEvent> {
    const subject = new Subject<MessageEvent>();
    let set = this.userStreams.get(userId);
    if (!set) {
      set = new Set<Subject<MessageEvent>>();
      this.userStreams.set(userId, set);
    }
    set.add(subject);

    return new Observable<MessageEvent>((observer) => {
      const sub = subject.subscribe(observer);
      const timer = setInterval(() => {
        subject.next({
          type: 'heartbeat',
          data: { ts: new Date().toISOString() },
        });
      }, this.heartbeatMs);

      return () => {
        clearInterval(timer);
        sub.unsubscribe();
        const current = this.userStreams.get(userId);
        if (current) {
          current.delete(subject);
          if (current.size === 0) {
            this.userStreams.delete(userId);
          }
        }
        subject.complete();
      };
    });
  }

  hasActiveConnections(userId: string): boolean {
    const set = this.userStreams.get(userId);
    return Boolean(set && set.size > 0);
  }

  emitToUser(
    userId: string,
    type: CareChatSseEventType,
    data: Record<string, unknown>,
  ): void {
    const set = this.userStreams.get(userId);
    if (!set || set.size === 0) return;

    const event: MessageEvent = { type, data };
    for (const subject of set) {
      subject.next(event);
    }
  }
}
