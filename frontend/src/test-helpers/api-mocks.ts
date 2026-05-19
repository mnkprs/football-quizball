// Typed `Partial<>` factories for the 16 services in `src/app/core/` that
// proxy HTTP calls to the backend. Specs pull `makeFooApiMock()` and override
// only the method under test:
//
//   const solo = makeSoloApiMock({ startSession: vi.fn().mockReturnValue(of(s)) });
//   TestBed.configureTestingModule({ providers: [{ provide: SoloApiService, useValue: solo }] });

import { of } from 'rxjs';
import { vi } from 'vitest';

// Each factory below is intentionally untyped against the real service class
// to avoid coupling test infra to internal type churn. If a service contract
// changes, update only the relevant factory — not every spec.

export const makeSoloApiMock = () => ({
  startSession: vi.fn().mockReturnValue(of({})),
  nextQuestion: vi.fn().mockReturnValue(of({})),
  submitAnswer: vi.fn().mockReturnValue(of({})),
  endSession: vi.fn().mockReturnValue(of({})),
});

export const makeDuelApiMock = () => ({
  createDuel: vi.fn().mockReturnValue(of({})),
  joinDuel: vi.fn().mockReturnValue(of({})),
  joinQueue: vi.fn().mockReturnValue(of({})),
  leaveQueue: vi.fn().mockReturnValue(of({})),
  getDuel: vi.fn().mockReturnValue(of({})),
  submitAnswer: vi.fn().mockReturnValue(of({})),
});

export const makeProfileApiMock = () => ({
  getProfile: vi.fn().mockReturnValue(of(null)),
  getStats: vi.fn().mockReturnValue(of({})),
  updateAvatar: vi.fn().mockReturnValue(of({})),
});

export const makeLogoQuizApiMock = () => ({
  draw: vi.fn().mockReturnValue(of([])),
  submit: vi.fn().mockReturnValue(of({})),
});

export const makeLeaderboardApiMock = () => ({
  getLeaderboard: vi.fn().mockReturnValue(of([])),
  getRank: vi.fn().mockReturnValue(of(null)),
});

export const makeAchievementsApiMock = () => ({
  list: vi.fn().mockReturnValue(of([])),
  claim: vi.fn().mockReturnValue(of({})),
});

export const makeNotificationsApiMock = () => ({
  list: vi.fn().mockReturnValue(of([])),
  markRead: vi.fn().mockReturnValue(of({})),
});

export const makeOnlineGameApiMock = () => ({
  create: vi.fn().mockReturnValue(of({})),
  join: vi.fn().mockReturnValue(of({})),
  getById: vi.fn().mockReturnValue(of({})),
});

export const makeMatchHistoryApiMock = () => ({
  list: vi.fn().mockReturnValue(of([])),
  getById: vi.fn().mockReturnValue(of(null)),
});

export const makeNewsApiMock = () => ({
  getMetadata: vi.fn().mockReturnValue(of({})),
  drawRound: vi.fn().mockReturnValue(of({})),
});

export const makeConfigApiMock = () => ({
  getConfig: vi.fn().mockReturnValue(of({})),
});

export const makeDailyApiMock = () => ({
  getMetadata: vi.fn().mockReturnValue(of({})),
  drawRound: vi.fn().mockReturnValue(of({})),
});

export const makeGameApiMock = () => ({
  startGame: vi.fn().mockReturnValue(of({})),
  endGame: vi.fn().mockReturnValue(of({})),
});

export const makeAdminApiMock = () => ({
  list: vi.fn().mockReturnValue(of([])),
});

export const makeAnalyticsApiMock = () => ({
  track: vi.fn().mockReturnValue(of({})),
});

export const makeOnboardingApiMock = () => ({
  getState: vi.fn().mockReturnValue(of({})),
  setStep: vi.fn().mockReturnValue(of({})),
});
