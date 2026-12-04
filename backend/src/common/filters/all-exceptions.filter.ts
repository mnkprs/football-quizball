import {
  ExceptionFilter,
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  Optional,
} from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { SentryExceptionCaptured } from '@sentry/nestjs';
import { Request, Response } from 'express';
import { ErrorLogService } from '../../admin/error-log.service';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(@Optional() private errorLogService?: ErrorLogService) {}

  // The decorator wraps `catch` so Sentry captures the exception before
  // our handler runs — no behavioral change, no second global filter.
  // No-op when Sentry.init was skipped (DSN unset).
  @SentryExceptionCaptured()
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const body =
      exception instanceof HttpException ? exception.getResponse() : undefined;
    const message =
      exception instanceof HttpException
        ? ((body as Record<string, unknown>)?.message ?? exception.message)
        : 'Internal server error';

    if (status >= 500) {
      this.logger.error(
        `[${request.method}] ${request.url} → ${status}`,
        exception instanceof Error ? exception.stack : String(exception),
      );

      if (this.errorLogService) {
        try {
          // bufferError is synchronous (array push only), so re-entrancy is impossible
          this.errorLogService.bufferError({
            level: 'error',
            context: AllExceptionsFilter.name,
            message: `[${request.method}] ${request.url} → ${status}`,
            stack:
              exception instanceof Error ? exception.stack : String(exception),
            metadata: {
              method: request.method,
              url: request.url,
              statusCode: status,
            },
          });
        } catch (e) {
          console.error('[AllExceptionsFilter] Failed to buffer error:', e);
        }
      }
    }

    // Object bodies carry client-facing codes ({ error: 'insufficient_points', available, ... }).
    response.status(status).json({
      ...(typeof body === 'object' ? body : {}),
      statusCode: status,
      message,
      timestamp: new Date().toISOString(),
    });
  }
}
