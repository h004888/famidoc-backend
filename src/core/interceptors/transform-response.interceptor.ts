import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { BYPASS_TRANSFORM_KEY } from '../decorators/bypass-transform.decorator';
import { RESPONSE_MESSAGE_KEY } from '../decorators/response-message.decorator';
import { ApiSuccessResponse } from '../types/api-response.interface';
import { resolveNestedAvatarUrls } from '../../shared/utils/avatar-url.util';

@Injectable()
export class TransformResponseInterceptor<T> implements NestInterceptor<
  T,
  any
> {
  constructor(private readonly reflector: Reflector = new Reflector()) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const isBypass = this.reflector.getAllAndOverride<boolean>(
      BYPASS_TRANSFORM_KEY,
      [context.getHandler(), context.getClass()],
    );

    const ctx = context.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    const url = request?.originalUrl || request?.url || '';
    if (isBypass || this.isWebhookOrExternalPath(url)) {
      return next.handle();
    }

    const customMessage = this.reflector.getAllAndOverride<string>(
      RESPONSE_MESSAGE_KEY,
      [context.getHandler(), context.getClass()],
    );

    const rawRequestId = this.resolveRequestId(request, response);

    return next.handle().pipe(
      map((data) =>
        this.transformResponseData(
          resolveNestedAvatarUrls(data),
          response?.statusCode || 200,
          rawRequestId,
          customMessage,
        ),
      ),
    );
  }

  private resolveRequestId(request: Request, response: Response): string {
    const rawRequestId =
      (request?.headers?.['x-request-id'] as string) ||
      (request?.headers?.['x-correlation-id'] as string) ||
      (response?.getHeader?.('x-request-id') as string) ||
      (request as any)?.requestId ||
      randomUUID();

    if (request) {
      (request as any).requestId = rawRequestId;
    }

    if (response?.setHeader && !response.getHeader?.('x-request-id')) {
      response.setHeader('X-Request-Id', rawRequestId);
    }

    return rawRequestId;
  }

  private transformResponseData(
    data: any,
    statusCode: number,
    rawRequestId: string,
    customMessage?: string,
  ): any {
    // Không đóng gói luồng tệp nhị phân (StreamableFile / Buffer) sang JSON envelope
    if (data instanceof StreamableFile || Buffer.isBuffer(data)) {
      return data;
    }

    // Idempotency: nếu response đã có cấu trúc Unified Envelope thì giữ nguyên
    if (
      data &&
      typeof data === 'object' &&
      data.success === true &&
      typeof data.code === 'number' &&
      'data' in data
    ) {
      if (!data.requestId) {
        data.requestId = rawRequestId;
      }
      if (!data.timestamp) {
        data.timestamp = new Date().toISOString();
      }
      if (customMessage && (!data.message || data.message === 'Success')) {
        data.message = customMessage;
      }
      return data;
    }

    const defaultMessage = customMessage || 'Success';

    // Nếu data trả về từ service/controller có phân tách data/items và meta (như phân trang)
    if (
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      ('data' in data || 'items' in data) &&
      'meta' in data
    ) {
      const listData =
        'data' in data ? (data as any).data : (data as any).items;
      const formattedMeta = this.formatPaginationMeta((data as any).meta);

      const res: ApiSuccessResponse<any> = {
        success: true,
        code: statusCode,
        message: (data as any).message ?? defaultMessage,
        data: listData,
        meta: formattedMeta ?? null,
        timestamp: new Date().toISOString(),
        requestId: rawRequestId,
      };
      return res;
    }

    // Trường hợp single resource hoặc array thông thường
    const res: ApiSuccessResponse<any> = {
      success: true,
      code: statusCode,
      message:
        data &&
        typeof data === 'object' &&
        'message' in data &&
        typeof (data as any).message === 'string'
          ? (data as any).message
          : defaultMessage,
      data: data ?? null,
      meta: null,
      timestamp: new Date().toISOString(),
      requestId: rawRequestId,
    };
    return res;
  }

  private formatPaginationMeta(rawMeta: any): any {
    if (
      !rawMeta ||
      rawMeta.pagination ||
      typeof rawMeta.total !== 'number'
    ) {
      return rawMeta;
    }

    const page = rawMeta.page ?? 1;
    const pageSize = rawMeta.limit ?? rawMeta.pageSize ?? 20;
    const totalRecords = rawMeta.total;
    const totalPages =
      rawMeta.totalPages ??
      (totalRecords > 0 ? Math.ceil(totalRecords / pageSize) : 0);

    return {
      pagination: {
        page,
        pageSize,
        totalRecords,
        totalPages,
        hasNextPage: totalPages > 0 && page < totalPages,
        hasPreviousPage:
          page > 1 && totalPages > 0 && page <= totalPages + 1,
      },
    };
  }

  private isWebhookOrExternalPath(url: string): boolean {
    if (!url) return false;
    const lower = url.toLowerCase();
    return (
      lower.includes('/webhook/') ||
      lower.includes('/webhooks/') ||
      lower.startsWith('webhooks/') ||
      lower.startsWith('webhook/')
    );
  }
}
