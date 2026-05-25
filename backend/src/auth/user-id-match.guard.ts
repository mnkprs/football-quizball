import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';

/**
 * UserIdMatchGuard — horizontal privilege escalation prevention.
 *
 * Must run AFTER AuthGuard (which populates req.user). Checks three
 * locations where a caller can supply a user identity:
 *   - req.body.user_id
 *   - req.params.userId
 *   - req.query.userId
 *
 * If any of those fields is present and does NOT equal the authenticated
 * user's id (req.user.id), the request is rejected with 403.
 *
 * Pass-through cases:
 *   - None of the three fields is present → guard is a no-op (some endpoints
 *     legitimately carry no user identity in the payload).
 *
 * Guard-ordering invariant:
 *   - If req.user is missing entirely, AuthGuard did not run (mis-ordering
 *     bug). Guard throws 401 rather than silently allowing the request.
 */
@Injectable()
export class UserIdMatchGuard implements CanActivate {
  private readonly logger = new Logger(UserIdMatchGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      user?: { id: string };
      body?: Record<string, unknown>;
      params?: Record<string, unknown>;
      query?: Record<string, unknown>;
    }>();

    if (!request.user?.id) {
      this.logger.error(
        'UserIdMatchGuard fired before AuthGuard — req.user is missing. Check guard ordering.',
      );
      throw new UnauthorizedException(
        'Authentication required before identity check',
      );
    }

    const authenticatedId = request.user.id;

    const candidates: Array<{ source: string; value: unknown }> = [
      { source: 'body.user_id', value: request.body?.['user_id'] },
      { source: 'params.userId', value: request.params?.['userId'] },
      { source: 'query.userId', value: request.query?.['userId'] },
    ];

    for (const { source, value } of candidates) {
      if (value === undefined || value === null) {
        continue;
      }

      if (value !== authenticatedId) {
        // Log the mismatch server-side with the attempted value — do NOT
        // echo either ID back in the HTTP response.
        this.logger.warn(
          `Horizontal privilege escalation attempt blocked. ` +
            `Source: ${source}. ` +
            `Authenticated user: ${authenticatedId}. ` +
            `Supplied value: ${String(value)}.`,
        );
        throw new ForbiddenException(
          'You are not authorised to act on behalf of another user',
        );
      }
    }

    return true;
  }
}
