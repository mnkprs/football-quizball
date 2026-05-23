import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { from, switchMap, catchError, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

/**
 * Per-request Bearer injection for our backend API.
 *
 * Why this exists:
 * - Each feature service used to read `auth.accessToken()` (a signal snapshot)
 *   and synchronously stamp `Authorization: Bearer <token>`. That snapshot can
 *   be stale during a token refresh — the request goes out with an expired
 *   JWT, the backend's `auth.getUser(token)` rejects it, and the user sees a
 *   spurious "session expired" 401.
 * - On Capacitor (physical device), the proactive auto-refresh scheduler in
 *   supabase-js is unreliable because the app rarely fires browser-style
 *   `visibilitychange` events. Tokens then ride until expiry and 401.
 *
 * `auth.freshToken()` calls `supabase.auth.getSession()` which transparently
 * refreshes the JWT when it's near expiry, guaranteeing every outbound
 * request to our API carries a valid token.
 *
 * Scope: only stamps requests targeting `environment.apiUrl` so we don't
 * leak tokens to third-party hosts. Any `Authorization` header set upstream
 * by a service is overwritten — feature services still build a stale Bearer
 * from `auth.accessToken()` for legacy reasons; this interceptor is the
 * single source of truth for the JWT we send to our backend. (Admin endpoints
 * authenticate via `x-admin-key` instead of `Authorization`, so they aren't
 * affected.)
 *
 * 401 retry: when the backend returns 401, the interceptor calls freshToken()
 * once more to force a Supabase refresh, then retries the original request
 * with the new token. The `x-auth-retried` guard header prevents a second
 * retry if the refreshed token is also rejected.
 */

/** Sentinel header stamped on the retry request to prevent infinite 401 loops. */
const RETRY_HEADER = 'x-auth-retried';

function addToken(request: Parameters<HttpInterceptorFn>[0], token: string) {
  return request.clone({ setHeaders: { Authorization: `Bearer ${token}` } });
}

function markRetried(request: Parameters<HttpInterceptorFn>[0]) {
  return request.clone({ setHeaders: { [RETRY_HEADER]: 'true' } });
}

function isRetry(request: Parameters<HttpInterceptorFn>[0]): boolean {
  return request.headers.has(RETRY_HEADER);
}

export const authTokenInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);

  if (!req.url.startsWith(environment.apiUrl)) return next(req);

  return from(auth.freshToken()).pipe(
    switchMap(token => {
      const authedReq = token ? addToken(req, token) : req;
      return next(authedReq).pipe(
        catchError((err: unknown) => {
          if (
            err instanceof HttpErrorResponse &&
            err.status === 401 &&
            !isRetry(req)
          ) {
            return from(auth.freshToken()).pipe(
              switchMap(newToken => {
                if (!newToken) return throwError(() => err);
                return next(markRetried(addToken(req, newToken)));
              }),
            );
          }
          return throwError(() => err);
        }),
      );
    }),
  );
};
