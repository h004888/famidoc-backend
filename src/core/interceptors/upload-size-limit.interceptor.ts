import {
  CallHandler,
  ExecutionContext,
  mixin,
  NestInterceptor,
  PayloadTooLargeException,
  Type,
} from '@nestjs/common';
import { catchError, Observable, throwError } from 'rxjs';
import { ValidationException } from '../exceptions/api.exception';

/**
 * Multer chặn tệp quá lớn trước khi tới service và không cho biết giới hạn.
 * Đặt interceptor này TRƯỚC File(Fields)Interceptor để trả thông báo nêu rõ giới hạn.
 */
export function UploadSizeLimitMessage(
  field: string,
  message: string,
): Type<NestInterceptor> {
  class UploadSizeLimitMessageInterceptor implements NestInterceptor {
    intercept(_: ExecutionContext, next: CallHandler): Observable<unknown> {
      return next.handle().pipe(
        catchError((error: unknown) =>
          throwError(() =>
            error instanceof PayloadTooLargeException
              ? new ValidationException(
                  [{ field, issue: 'file_too_large', message }],
                  message,
                )
              : error,
          ),
        ),
      );
    }
  }
  return mixin(UploadSizeLimitMessageInterceptor);
}
