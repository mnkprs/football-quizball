# TDD Workflow

How to write tests in the RED → GREEN → REFACTOR loop, with project-specific patterns and conventions.

---

## RED → GREEN → REFACTOR

**The loop:** Write a failing test (RED), implement code to pass it (GREEN), then clean up both test and implementation (REFACTOR).

**Example walkthrough** using `backend/src/solo/elo.service.spec.ts`:

1. **RED** — Write a failing test for a new behavior:
   ```typescript
   // In elo.service.spec.ts
   it('returns MEDIUM for ELO 900-1299', () => {
     expect(service.getDifficultyForElo(900)).toBe('MEDIUM');
   });
   ```
   Run it. It fails because `getDifficultyForElo` doesn't exist yet.

2. **GREEN** — Implement the minimal code to pass:
   ```typescript
   // In elo.service.ts
   getDifficultyForElo(elo: number): string {
     if (elo < 900) return 'EASY';
     if (elo < 1300) return 'MEDIUM';
     // ... more branches
   }
   ```
   Run the test again. It passes.

3. **REFACTOR** — Extract magic numbers, improve names, remove duplication:
   ```typescript
   private readonly THRESHOLDS = { EASY: 900, MEDIUM: 1300, HARD: 1800 };
   
   getDifficultyForElo(elo: number): string {
     if (elo < this.THRESHOLDS.EASY) return 'EASY';
     // ...
   }
   ```
   Run tests to ensure refactoring didn't break anything. Both test and code are now clearer.

---

## Three concrete patterns for this codebase

### 1. JWT signing with real `jose`

**Link:** `backend/src/subscription/apple-jws-verifier.service.spec.ts`

**Pattern:** Do not mock the `jose` library. Sign tokens in your test setup with the same key your service validates against. This proves the key handling and algorithm are correct.

```typescript
import * as jose from 'jose';

describe('AppleJwsVerifierService', () => {
  let service: AppleJwsVerifierService;
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);

  beforeEach(() => {
    service = new AppleJwsVerifierService(configService);
  });

  it('validates a token signed with the same secret', async () => {
    // Arrange: Sign a token with our secret
    const token = await jose.SignJWT.new({ userId: 'u1' })
      .setProtectedHeader({ alg: 'HS256' })
      .sign(secret);

    // Act: Verify it
    const decoded = await service.verifyToken(token);

    // Assert
    expect(decoded.userId).toBe('u1');
  });

  it('rejects a token signed with a different secret', async () => {
    // Arrange: Sign with the wrong secret
    const wrongSecret = new TextEncoder().encode('wrong-secret');
    const badToken = await jose.SignJWT.new({ userId: 'u1' })
      .setProtectedHeader({ alg: 'HS256' })
      .sign(wrongSecret);

    // Act & Assert
    await expect(service.verifyToken(badToken)).rejects.toThrow();
  });
});
```

**Why:** Mocking `jose` hides bugs in key setup, algorithm mismatches, and token expiry handling. Real signing catches integration issues early.

---

### 2. Redis locks with the Map-backed mock

**Link:** `backend/src/subscription/subscription.service.spec.ts` (uses `makeRedisMock()`)

**Pattern:** Use the in-memory Map-backed `RedisService` mock from `backend/test/helpers/redis.mock.ts`. It honors `acquireLock` / `releaseLock` semantics, letting you test contention and idempotency.

```typescript
import { makeRedisMock } from '../../test/helpers/redis.mock';

describe('SubscriptionService', () => {
  let service: SubscriptionService;
  let redis: jest.Mocked<Partial<RedisService>>;

  beforeEach(() => {
    redis = makeRedisMock();
    service = new SubscriptionService(redis, supabase);
  });

  it('skips duplicate webhook if lock is already held (idempotent)', async () => {
    // Arrange: Simulate another request holding the lock
    const lockKey = 'webhook:apple:notif-123';
    redis.acquireLock.mockResolvedValueOnce(false); // Already locked

    // Act: Try to process the same notification
    const result = await service.handleAppleNotification({
      notificationUUID: 'notif-123',
      // ... notification data
    });

    // Assert: Service skipped processing
    expect(result.skipped).toBe(true);
    expect(supabase.setProStatus).not.toHaveBeenCalled();
  });

  it('processes webhook when lock is acquired', async () => {
    // Arrange
    redis.acquireLock.mockResolvedValueOnce(true); // Lock acquired
    redis.releaseLock.mockResolvedValueOnce(undefined);

    // Act
    const result = await service.handleAppleNotification({
      notificationUUID: 'notif-123',
      // ... notification data
    });

    // Assert
    expect(result.processed).toBe(true);
    expect(supabase.setProStatus).toHaveBeenCalled();
  });
});
```

**Why:** The Map-backed mock is fast, deterministic, and honors lock semantics. No Redis process needed; no flaky timeouts. You can test the happy path and contention in the same test suite.

---

### 3. Angular signal stores under Vitest

**Link:** `frontend/src/app/features/landing/landing.spec.ts`

**Pattern:** Use `TestBed` to set up the component, then interact with the DOM and watch signal state changes.

```typescript
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GameStore } from './game.store';
import { provideRouter } from '@angular/router';

describe('GameComponent with signal store', () => {
  let fixture: ComponentFixture<GameComponent>;
  let store: GameStore;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GameComponent],
      providers: [GameStore, provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(GameComponent);
    store = TestBed.inject(GameStore);
    fixture.detectChanges();
  });

  it('increments score when answer is correct', () => {
    // Arrange
    expect(store.score()).toBe(0);

    // Act: Emit a correct answer
    store.submitAnswer({ questionId: 'q1', selected: 0, correct: true });
    fixture.detectChanges();

    // Assert
    expect(store.score()).toBe(1);
  });

  it('advances to next question after submit', () => {
    // Arrange
    const initialQuestion = store.currentQuestion();

    // Act
    store.submitAnswer({ questionId: 'q1', selected: 0, correct: true });
    fixture.detectChanges();

    // Assert
    const nextQuestion = store.currentQuestion();
    expect(nextQuestion.id).not.toBe(initialQuestion.id);
  });

  it('displays score in the UI after correct answer', () => {
    // Arrange
    const scoreEl = fixture.nativeElement.querySelector('[data-test="score"]');

    // Act
    store.submitAnswer({ questionId: 'q1', selected: 0, correct: true });
    fixture.detectChanges();

    // Assert
    expect(scoreEl.textContent).toContain('Score: 1');
  });
});
```

**Why:** Signals are reactive by design. Testing with `TestBed` and `detectChanges()` proves that state changes propagate to the template. No need to mock the store—call its methods directly and assert both the signal value and the resulting DOM.

---

## When to skip TDD

TDD is the default, but not every file needs a unit test:

### UI scaffolding / pure visual styling
- Write HTML and CSS first.
- Verify visually on the design system / Storybook.
- Add a **Playwright visual regression spec** instead to lock in the expected appearance:
  ```typescript
  test('hero section renders correctly on desktop', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveScreenshot('hero-desktop.png');
  });
  ```
- Link that spec in `frontend/e2e/` so it's part of CI.

### Type-only changes (interface renames, type narrowing)
- Run `tsc --noEmit` to verify the build.
- No unit test needed — the type system is your test.

### Throwaway scripts under `backend/scripts/`
- Out of test coverage scope.
- Document the script in a comment if it's not obvious.

### One-line refactors that don't change behavior
- Add the test the next time someone touches the function.
- Don't hold up the PR to backfill a test for a purely internal reshape.

---

## Reading the codecov patch report on a PR

When codecov comments on your PR:

```
Coverage Report
Patch Coverage: 65%
⚠️ Patch coverage is below target of 70%
```

**Patch coverage** = % of **new lines** your PR introduced that are covered by tests. It's measured only on the lines you added or changed.

**How to respond:**

1. **Identify the uncovered lines** — codecov shows them in red on the PR diff.
2. **Decide if they need a test:**
   - Unhappy paths, error conditions, edge cases → **add a test**.
   - NestJS `@Module` decorators, route definitions → **no test needed** (framework code).
   - Type guards that narrow to a single type → **no test needed** (TypeScript ensures it).
   - Empty `catch` blocks or unreachable code → **remove the code** or add a test.

3. **If you add the test, re-push.** Codecov re-runs automatically on the next commit.

**Example:**
```typescript
// Your new code:
if (user.isPro) {  // ← new line, covered ✓
  return await supabase.fetchProFeatures();  // ← new line, covered ✓
} else {
  throw new Error('Not a pro user');  // ← new line, NOT covered ✗
}
```
Add a test:
```typescript
it('throws when user is not pro', async () => {
  expect(() => service.getProFeatures(regularUser))
    .rejects.toThrow('Not a pro user');
});
```

**Bypass:** If your PR is a production hotfix and adding tests would delay shipping, add the `hotfix` label to skip the patch gate. Use sparingly — tests catch regressions.

---

## Per-slice threshold ratcheting

Coverage thresholds live in `backend/jest.config.ts` under `coverageThreshold`. The repo currently has **global thresholds at 0** — that's intentional. As we backfill tests, we raise per-directory thresholds to lock in progress.

### How to ratchet a directory

1. **Pick a directory** (e.g., `backend/src/auth/`).
2. **Measure the current coverage:**
   ```bash
   cd backend
   npm run test:cov -- src/auth/
   ```
   Output:
   ```
   ────────────────────────────────────
   File                      | % Stmt | % Branch | % Func | % Line |
   ────────────────────────────────────
   All files                 |   72.4 |     65.8 |   71.3 |   72.1 |
   auth/                     |   72.4 |     65.8 |   71.3 |   72.1 |
   ────────────────────────────────────
   ```
3. **Set the threshold to that level (or 5 points lower for headroom):**
   ```typescript
   // backend/jest.config.ts
   coverageThreshold: {
     global: {
       branches: 0,
       functions: 0,
       lines: 0,
       statements: 0,
     },
     'src/auth/': {
       branches: 65,
       functions: 71,
       lines: 72,
       statements: 72,
     },
   },
   ```
4. **Commit this change** in a separate PR with no other code changes (makes the intent clear).
5. **New PRs touching `src/auth/` must keep coverage ≥ those thresholds.** Codecov will block PRs that drop below.

### Example multi-directory config

```typescript
coverageThreshold: {
  global: {
    branches: 0,
    functions: 0,
    lines: 0,
    statements: 0,
  },
  'src/subscription/': {
    branches: 75,
    functions: 82,
    lines: 80,
    statements: 80,
  },
  'src/solo/': {
    branches: 88,
    functions: 90,
    lines: 90,
    statements: 90,
  },
  'src/questions/': {
    branches: 70,
    functions: 75,
    lines: 76,
    statements: 76,
  },
  'src/auth/': {
    branches: 65,
    functions: 71,
    lines: 72,
    statements: 72,
  },
},
```

### Never set a global 80% threshold on day one

Doing so forces all future PRs to hit 80% even in untested slices, which either:
- Blocks shipping (teams add meaningless tests to hit the number).
- Gets disabled (thresholds lose credibility).

Ratchet incrementally. Each directory reaches its threshold only after tests are backfilled.

---

## Running tests locally

**Backend (Jest):**
```bash
cd backend
npm test                    # all specs, watch mode
npm run test:cov            # coverage report
npm run test:ci              # CI mode (one-shot, strict)
```

**Frontend (Vitest):**
```bash
cd frontend
npm test                    # all specs, watch mode
npm run test:ci              # CI mode (one-shot, coverage)
npm run test:ui              # browser UI (helpful for debugging)
```

**Single spec:**
```bash
cd backend
npx jest --testPathPattern="solo/elo.service"

cd frontend
npx vitest run src/app/features/landing/landing.spec.ts
```
