import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Request } from 'express';

/**
 * Horizontal privilege-escalation defense.
 *
 * If the request body carries a user_id (snake_case) or userId (camelCase),
 * this guard enforces that it equals the authenticated caller's id
 * (request.user.id, populated upstream by AuthGuard).
 *
 * Ordering REQUIREMENT — always chain after AuthGuard:
 *     @UseGuards(AuthGuard, UserIdMatchGuard)
 *
 * Why both casings: legacy endpoints use snake_case (matches DB column
 * convention), newer endpoints use camelCase (matches DTO conventions).
 * Either one being mismatched is treated as a forgery attempt; both must
 * agree with request.user.id when present.
 *
 * Permissive cases (intentionally allowed):
 *   - Body absent entirely (e.g. GET requests) — nothing to compare.
 *   - Field absent from body — endpoint derives user id from JWT instead.
 *   - Empty-string value — treated as absent. Server-side handlers must
 *     still fall back to request.user.id; passing '' is not a forgery.
 *
 * On mismatch:
 *   - Throws ForbiddenException('user_id mismatch').
 *   - Logger.warn records both ids for forensics.
 */
@Injectable()
export class UserIdMatchGuard implements CanActivate {
  private readonly logger = new Logger(UserIdMatchGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<
      Request & { user?: { id: string } }
    >();

    const authUserId = request.user?.id;
    const body = (request.body ?? {}) as Record<string, unknown>;

    const snake = body['user_id'];
    const camel = body['userId'];

    const snakePresent = typeof snake === 'string' && snake.length > 0;
    const camelPresent = typeof camel === 'string' && camel.length > 0;

    // No body claim → nothing to enforce.
    if (!snakePresent && !camelPresent) {
      return true;
    }

    // Strict on any mismatch. If snake matches but camel doesn't (or vice
    // versa), we still reject — defense-in-depth against a forged second
    // key sneaking through downstream code that reads the other casing.
    if (snakePresent && snake !== authUserId) {
      this.logger.warn(
        `user_id mismatch (snake): body.user_id=${String(snake)} auth.user.id=${String(
          authUserId,
        )}`,
      );
      throw new ForbiddenException('user_id mismatch');
    }

    if (camelPresent && camel !== authUserId) {
      this.logger.warn(
        `user_id mismatch (camel): body.userId=${String(camel)} auth.user.id=${String(
          authUserId,
        )}`,
      );
      throw new ForbiddenException('user_id mismatch');
    }

    return true;
  }
}
