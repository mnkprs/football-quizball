import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { from, switchMap } from 'rxjs';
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
 */
export const authTokenInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);

  if (!req.url.startsWith(environment.apiUrl)) return next(req);

  return from(auth.freshToken()).pipe(
    switchMap(token => {
      const authedReq = token
        ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
        : req;
      return next(authedReq);
    }),
  );
};
