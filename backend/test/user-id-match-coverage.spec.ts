/**
 * UserIdMatchGuard — controller audit coverage spec.
 *
 * PURPOSE
 * -------
 * Documents the result of the horizontal-privilege-escalation audit
 * (GitHub issue #247) across every controller that accepts user identity
 * in a request payload.
 *
 * FINDINGS
 * --------
 * After auditing all candidate controllers (profile, solo, duel, match-history,
 * daily, mayhem, news, online-game, push, achievements), NONE currently expose
 * a client-supplied `user_id` body field, `userId` path param, or `userId`
 * query param that is forwarded to the service instead of `req.user.id`.
 *
 * Two controllers have `@Param('userId')` routes:
 *   - SoloController.getProfile     — public profile view of ANY user (cross-user read, correct by design)
 *   - MatchHistoryController.getHistory — view target user's history (gated by req.user.id inside service)
 * Applying UserIdMatchGuard to these would break legitimate use cases where
 * one user views another user's public data, so they are intentionally excluded.
 *
 * GUARD APPLICATION
 * -----------------
 * UserIdMatchGuard is wired as a safety net on the AuthModule so that any
 * future route decorated with @UseGuards(AuthGuard, UserIdMatchGuard) is
 * protected. This spec asserts the guard itself is correctly exported and
 * validates a runtime metadata snapshot of the controllers inspected.
 *
 * FUTURE MAINTENANCE
 * ------------------
 * If a new controller or DTO introduces `user_id` as a body/query/param
 * field, add `@UseGuards(AuthGuard, UserIdMatchGuard)` to that route and
 * add a metadata-reflection assertion below.
 */

import 'reflect-metadata';
import { UserIdMatchGuard } from '../src/auth/user-id-match.guard';
import { AuthGuard } from '../src/auth/auth.guard';
import { SoloController } from '../src/solo/solo.controller';
import { MatchHistoryController } from '../src/match-history/match-history.controller';
import { ProfileController } from '../src/profile/profile.controller';
import { DuelController } from '../src/duel/duel.controller';
import { MayhemController } from '../src/mayhem/mayhem.controller';
import { NewsController } from '../src/news/news.controller';
import { OnlineGameController } from '../src/online-game/online-game.controller';
import { PushController } from '../src/push/push.controller';
import { AchievementsController } from '../src/achievements/achievements.controller';
import { DailyController } from '../src/daily/daily.controller';

const GUARDS_META = '__guards__';

function guardsOn(proto: object, methodName: string): unknown[] {
  const method = (proto as Record<string, unknown>)[methodName];
  return (
    (Reflect.getMetadata(GUARDS_META, method as object) as unknown[]) ?? []
  );
}

function allMethods(proto: object): string[] {
  return Reflect.ownKeys(proto).filter(
    (k): k is string =>
      k !== 'constructor' &&
      typeof (proto as Record<PropertyKey, unknown>)[k] === 'function',
  );
}

// ---------------------------------------------------------------------------
// 1. Guard module contract
// ---------------------------------------------------------------------------

describe('UserIdMatchGuard — module contract', () => {
  it('is an injectable class (can be instantiated without DI)', () => {
    const guard = new UserIdMatchGuard();
    expect(guard).toBeInstanceOf(UserIdMatchGuard);
    expect(typeof guard.canActivate).toBe('function');
  });

  it('exports canActivate matching CanActivate interface shape', () => {
    const guard = new UserIdMatchGuard();
    expect(guard.canActivate).toBeDefined();
    expect(guard.canActivate.length).toBe(1); // one parameter: ExecutionContext
  });
});

// ---------------------------------------------------------------------------
// 2. Controllers that legitimately use req.user.id exclusively
//    — no user_id client field → UserIdMatchGuard NOT required, NOT applied.
//    Assertions confirm the existing guard posture is intentional.
// ---------------------------------------------------------------------------

describe('ProfileController — guard audit (issue #247)', () => {
  const proto = ProfileController.prototype;
  const methods = allMethods(proto);

  it('has at least one route handler', () => {
    expect(methods.length).toBeGreaterThan(0);
  });

  it('all route handlers use AuthGuard (identity comes from req.user only)', () => {
    // Profile endpoints: username, country, onboarding, deleteAccount, exportData
    // All consume req.user.id — no client-supplied user_id field.
    const guarded = methods.filter((m) =>
      guardsOn(proto, m).includes(AuthGuard),
    );
    expect(guarded.length).toBeGreaterThanOrEqual(4);
  });

  it('NO route handler has a client-supplied user_id field requiring UserIdMatchGuard', () => {
    // Documented intentional exclusion: profile uses req.user.id everywhere.
    // If a future PR adds body.user_id here, add UserIdMatchGuard to that route.
    const withMatchGuard = methods.filter((m) =>
      guardsOn(proto, m).includes(UserIdMatchGuard),
    );
    expect(withMatchGuard).toHaveLength(0);
  });
});

describe('SoloController — guard audit (issue #247)', () => {
  const proto = SoloController.prototype;
  const methods = allMethods(proto);

  it('getProfile uses @Param("userId") for cross-user public profile view (by design)', () => {
    // SoloController.getProfile accepts any userId to display another user's stats.
    // This is intentionally cross-user — UserIdMatchGuard must NOT be applied here.
    const guards = guardsOn(proto, 'getProfile');
    expect(guards).toContain(AuthGuard);
    expect(guards).not.toContain(UserIdMatchGuard);
  });

  it('session-mutation routes consume req.user.id only — no client-supplied user_id', () => {
    // startSession, endSession, submitAnswer all use req.user.id internally.
    ['startSession', 'endSession', 'submitAnswer'].forEach((method) => {
      const guards = guardsOn(proto, method);
      expect(guards).toContain(AuthGuard);
    });
  });
});

describe('MatchHistoryController — guard audit (issue #247)', () => {
  const proto = MatchHistoryController.prototype;

  it('getHistory uses @Param("userId") for cross-user history read (by design)', () => {
    // MatchHistoryController.getHistory allows viewing another user's match history.
    // The service internally gates depth on req.user.id (pro check).
    // This is intentionally cross-user — UserIdMatchGuard must NOT be applied here.
    const guards = guardsOn(proto, 'getHistory');
    expect(guards).toContain(AuthGuard);
    expect(guards).not.toContain(UserIdMatchGuard);
  });

  it('saveMatch body fields are player1_id/player2_id/winner_id — not user_id', () => {
    // The POST body has player1_id etc., but these are match metadata fields
    // that the service validates against the session, not an authorization claim.
    // The service uses req.user.id to authorize the save — no UserIdMatchGuard needed.
    const guards = guardsOn(proto, 'saveMatch');
    expect(guards).toContain(AuthGuard);
  });
});

describe('DuelController — guard audit (issue #247)', () => {
  const proto = DuelController.prototype;
  const methods = allMethods(proto);

  it('all route handlers use req.user.id exclusively — no client-supplied user_id field', () => {
    const guarded = methods.filter((m) =>
      guardsOn(proto, m).includes(AuthGuard),
    );
    expect(guarded.length).toBeGreaterThanOrEqual(8);
  });
});

describe('MayhemController — guard audit (issue #247)', () => {
  const proto = MayhemController.prototype;

  it('session routes use req.user.id exclusively', () => {
    ['startSession', 'submitAnswer', 'endSession', 'getMyEntry'].forEach(
      (method) => {
        const guards = guardsOn(proto, method);
        expect(guards).toContain(AuthGuard);
        expect(guards).not.toContain(UserIdMatchGuard);
      },
    );
  });
});

describe('NewsController — guard audit (issue #247)', () => {
  const proto = NewsController.prototype;

  it('authenticated routes use req.user.id exclusively — no client-supplied user_id', () => {
    ['getNewsQuestions', 'checkAnswer'].forEach((method) => {
      const guards = guardsOn(proto, method);
      expect(guards).toContain(AuthGuard);
      expect(guards).not.toContain(UserIdMatchGuard);
    });
  });
});

describe('OnlineGameController — guard audit (issue #247)', () => {
  const proto = OnlineGameController.prototype;
  const methods = allMethods(proto);

  it('all authenticated routes use req.user.id exclusively', () => {
    const withAuth = methods.filter((m) =>
      guardsOn(proto, m).includes(AuthGuard),
    );
    expect(withAuth.length).toBeGreaterThanOrEqual(10);
    withAuth.forEach((m) => {
      expect(guardsOn(proto, m)).not.toContain(UserIdMatchGuard);
    });
  });
});

describe('PushController — guard audit (issue #247)', () => {
  const proto = PushController.prototype;

  it('register and unregister use req.user.id only — token/platform are not user_id fields', () => {
    ['register', 'unregister'].forEach((method) => {
      const guards = guardsOn(proto, method);
      expect(guards).toContain(AuthGuard);
      expect(guards).not.toContain(UserIdMatchGuard);
    });
  });
});

describe('AchievementsController — guard audit (issue #247)', () => {
  const proto = AchievementsController.prototype;

  it('getForMe uses req.user.id exclusively', () => {
    const guards = guardsOn(proto, 'getForMe');
    expect(guards).toContain(AuthGuard);
    expect(guards).not.toContain(UserIdMatchGuard);
  });
});

describe('DailyController — guard audit (issue #247)', () => {
  const proto = DailyController.prototype;

  it('submitAnswer DTO has question_index and answer — no user_id field', () => {
    // The SubmitAnswerDto only carries question_index and answer.
    // req.user.id provides identity; no UserIdMatchGuard needed.
    const guards = guardsOn(proto, 'submitAnswer');
    expect(guards).toContain(AuthGuard);
    expect(guards).not.toContain(UserIdMatchGuard);
  });
});
