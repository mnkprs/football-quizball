/**
 * quizUnlockGuard — the deep-link fail-safe behind the card-tap gate. Mirrors
 * auth.guard.spec.ts. Covers the four branches: no quizKey → allow; logged-out
 * → redirect; logged-in owner → allow; logged-in non-owner → redirect.
 */
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, UrlTree } from '@angular/router';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { quizUnlockGuard } from './quiz-unlock.guard';
import { AuthService } from '../core/auth.service';
import { ProfileStore } from '../core/profile-store.service';

function buildAuthStub(loggedIn: boolean) {
  return {
    isLoggedIn: vi.fn(() => loggedIn),
    user: signal(loggedIn ? { id: 'user-1' } : null),
    accessToken: signal(loggedIn ? 'tok' : null),
    sessionReady: Promise.resolve(),
  };
}

function buildStoreStub(unlockedKeys: string[]) {
  return {
    loadProfile: vi.fn().mockResolvedValue(undefined),
    isQuizUnlocked: vi.fn((k: string) => unlockedKeys.includes(k)),
  };
}

function run(
  authStub: ReturnType<typeof buildAuthStub>,
  storeStub: ReturnType<typeof buildStoreStub>,
  data: Record<string, unknown>,
) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthService, useValue: authStub },
      { provide: ProfileStore, useValue: storeStub },
    ],
  });
  const router = TestBed.inject(Router);
  const result = TestBed.runInInjectionContext(() =>
    quizUnlockGuard({ data } as any, {} as any),
  ) as Promise<boolean | UrlTree>;
  return { result, router };
}

describe('quizUnlockGuard', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('allows a misconfigured route with no quizKey', async () => {
    const { result } = run(buildAuthStub(true), buildStoreStub([]), {});
    expect(await result).toBe(true);
  });

  it('redirects logged-out users to /quizzes', async () => {
    const { result, router } = run(buildAuthStub(false), buildStoreStub([]), {
      quizKey: 'ucl2026',
    });
    expect((await result).toString()).toBe(
      router.createUrlTree(['/quizzes']).toString(),
    );
  });

  it('allows a logged-in owner of the quiz', async () => {
    const store = buildStoreStub(['ucl2026']);
    const { result } = run(buildAuthStub(true), store, { quizKey: 'ucl2026' });
    expect(await result).toBe(true);
    expect(store.loadProfile).toHaveBeenCalled();
  });

  it('redirects a logged-in non-owner to /quizzes', async () => {
    const { result, router } = run(buildAuthStub(true), buildStoreStub([]), {
      quizKey: 'ucl2026',
    });
    expect((await result).toString()).toBe(
      router.createUrlTree(['/quizzes']).toString(),
    );
  });
});
