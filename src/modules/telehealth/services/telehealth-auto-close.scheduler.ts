import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { TelehealthService } from './telehealth.service';

/** Quét 5 phút/lần để đóng các ca Video bị treo (không ai bấm "Kết thúc ca khám"). */
@Injectable()
export class TelehealthAutoCloseScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(TelehealthAutoCloseScheduler.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly telehealthService: TelehealthService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep(), 5 * 60 * 1000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async sweep(now: Date = new Date()): Promise<number> {
    try {
      const closed = await this.telehealthService.autoCloseStaleSessions(now);
      if (closed > 0) {
        this.logger.log(`Đã tự đóng ${closed} buổi Tư vấn Video bị treo.`);
      }
      return closed;
    } catch (err) {
      this.logger.warn(
        `Quét đóng ca Video thất bại: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 0;
    }
  }
}
