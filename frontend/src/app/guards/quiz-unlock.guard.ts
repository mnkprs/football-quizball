import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../core/auth.service';
import { ProfileStore } from '../core/profile-store.service';

/**
 * Gate a themed-quiz route on Stepover Points ownership. The quiz key comes from
 * route.data.quizKey. This is the fail-safe behind the card-tap gate: it blocks
 * a deep link to a quiz the user hasn't unlocked (redirecting to /quizzes, where
 * they can unlock it). Logged-out users never own a quiz, so they're redirected
 * too. A misconfigured route (no quizKey) is allowed through rather than bricked.
 */
export const quizUnlockGuard: CanActivateFn = async (route) => {
  const auth = inject(AuthService);
  const store = inject(ProfileStore);
  const router = inject(Router);
  const key = route.data?.['quizKey'] as string | undefined;

  await auth.sessionReady;
  if (!key) return true;
  if (!auth.isLoggedIn()) return router.createUrlTree(['/quizzes']);
  await store.loadProfile();
  return store.isQuizUnlocked(key) ? true : router.createUrlTree(['/quizzes']);
};
