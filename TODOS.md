# TODOS

Deferred work tracked for future PRs. Each item lists the trigger condition that should re-prioritize it.

---

## [PENDING] Forfeit rate-limiting / anti-griefing

**Source:** `/plan-eng-review` 2026-04-26 (outside voice finding #10, T2)
**Trigger:** Daily logo-duel queue volume crosses ~500 matches OR support ticket about repeated forfeits.

### What
Detect repeated reservation forfeits per user. Apply temporary queue ban (e.g., >3 forfeits in 1 hour = 15-min queue cooldown). Surface the cooldown clearly in the widget when it triggers.

### Why
OV1=B locked -5 ELO per forfeit. A determined troll can forfeit 100 times in a row, hit the ELO floor (500), and continue griefing matched opponents from there with no escalating consequence. Each forfeit wastes another player's 10s reservation window. At low scale this is noise; at moderate scale it degrades matchmaking quality.

### Pros
- Defends queue quality from clearly abusive patterns
- Only kicks in for repeated forfeits, not one-offs
- Existing `elo_history` writes give us the data source for free

### Cons
- New service surface (`ForfeitRateLimitService`)
- False-positive risk: a player having a bad day (3 phone-died scenarios in an hour) gets banned
- Temp-ban UX in the widget is new design surface

### Context
Forfeit detection is a server-side concern — the cron sweep already counts forfeits. Add a query: `SELECT user_id, COUNT(*) FROM elo_history WHERE elo_change = -5 AND reason = 'reservation_forfeit' AND created_at > NOW() - INTERVAL '1 hour' GROUP BY user_id HAVING COUNT(*) >= 3`. Cooldown stored in a new `queue_cooldowns` table or as a column on `profiles`.

### Depends on
- Queue widget PR shipped
- Production telemetry on forfeit rate per user

---

## [TRIGGER FIRED] Configure Firebase service account for production push delivery

**Source:** `/review` 2026-04-26 (R1=A on the queue widget branch)
**Trigger:** ⚠️ FIRED — queue widget shipped to main in PR #156 (504fdd5, 2026-05-07). Backgrounded users currently lose ELO without push notification. Manual env-var configuration step is now overdue.

### What
1. In Firebase Console → Project Settings → Service accounts → Generate new private key. Downloads a JSON.
2. Set `FIREBASE_SERVICE_ACCOUNT_JSON` env var in Railway production environment to the entire JSON contents (single-line, no surrounding quotes).
3. Verify after deploy: `curl https://football-quizball-production.up.railway.app/api/health` then check Railway logs for `[PushService] Firebase Admin SDK initialized` (success) or the warning about missing env var (failure).
4. iOS-side: ensure Push Notifications capability is enabled in Xcode (`frontend/ios/App/App.xcodeproj` → Signing & Capabilities → +Capability → Push Notifications). Verify `aps-environment` entitlement is set to `production` for App Store builds (`development` for TestFlight is fine).
5. Android-side: confirm `google-services.json` is present in `frontend/android/app/` and Firebase Cloud Messaging is enabled in Firebase Console for the Android app.

### Why
The push code is fully wired and fail-open — backend logs a warning if `FIREBASE_SERVICE_ACCOUNT_JSON` is missing and quietly skips push delivery. So the queue widget will ship and work, but backgrounded users won't get the reservation push until this env var is set. The longer that stays unconfigured, the more support tickets we'll get from "I lost ELO without seeing a match-found prompt."

### Pros
- Honors plan decision OV3=A — backgrounded players get the experience the design promised
- Unlocks every future push notification feature in the app (achievements, daily challenges, friend invites)

### Cons
- Manual step — credential rotation needs care; service account JSON is sensitive
- iOS APNs setup has historically been fiddly (provisioning profiles, entitlements)

### Context
- Backend code: `backend/src/push/push.service.ts` (`onModuleInit` reads env, `sendPush` uses Firebase Admin SDK)
- Frontend code: `frontend/src/app/core/push-notifications.service.ts` (Capacitor PushNotifications + @capacitor-firebase/messaging)
- Wired into shell at `frontend/src/app/layout/shell/shell.ts:ngOnInit`
- Notifications fan out automatically via `NotificationsService.create` → `PushService.sendPush`
- Failure mode without env: backend logs warn-once on boot, every `sendPush` call is silent no-op, in-app notifications still work normally

### Depends on
- Access to the Stepover Firebase Console (project owner permissions)
- Railway env var update permissions

---

## [PENDING] Action-button toasts (extend ToastService)

**Source:** `/plan-design-review` 2026-04-26 (D4 design spec) + Day 4 queue widget polish
**Trigger:** Next time a feature needs an actionable toast (queue widget would benefit, but didn't block v1).

### What
Extend `frontend/src/app/core/toast.service.ts` to support an optional action button per toast: `show(message, type, durationMs, action?: { label: string, handler: () => void })`. Update `app-toast` template to render the action button when present.

### Why
The queue widget design spec called for action buttons on three toasts:
- Match expired → [Queue again] (re-trigger `QueueStateService.startQueue('logo')`)
- Lonely-hours hint → [Try Solo] (navigate to `/logo-quiz?tab=solo`)
- Standard-duel rejection → already explain-only per D3=A, no button needed

Day 4 shipped these as text-only toasts (the copy explains the action; user navigates manually). Action buttons would close the loop in one tap.

### Pros
- Better UX for the queue widget toasts AND any future actionable notification
- Single shared component, used everywhere

### Cons
- Touches a global component (every existing caller still works, but the API expands)
- Need to handle accessibility (action button should be focusable, keyboard-activatable)

### Context
Look at `frontend/src/app/shared/toast/toast.html` for current rendering. Action buttons should appear inline with the message, distinguishable from the dismiss affordance.

### Depends on
- Nothing — pure design system enhancement.

---

## [PENDING] Playwright multi-player E2E fixtures

**Source:** `/plan-eng-review` 2026-04-26 (decision 3A=A) + Day 5 ship prep
**Trigger:** First production bug related to multi-player matchmaking that the visual-contract tests didn't catch.

### What
Build the test infrastructure to enable the 7 skipped multi-player E2E flows in `frontend/e2e/queue-widget.spec.ts`:
- Two seeded test users in Supabase (e.g., `qa-host@stepover.test` and `qa-guest@stepover.test`)
- `frontend/e2e/fixtures/auth.ts` helper that logs in a context as a specific test user
- `frontend/e2e/fixtures/duel.ts` helper that resets a user's duel queue state between tests
- `frontend/e2e/fixtures/two-player.ts` helper that spins up two contexts and authenticates each

Then flip the 7 `test.skip` cases to `test` and flesh out the bodies.

### Why
The 4 visual-contract tests shipped today cover what regresses on design-system refactors. They don't cover:
- Two-tab state divergence (queue widget on tab A vs tab B)
- Match-found ELO penalty actually being -5
- Boot probe rehydrating a real reserved game
- Cross-mode exclusivity rejection
- Hard-refresh restore

These are exactly the bugs that escape unit tests. Fixtures unlock them.

### Pros
- Locks in the most consequential matchmaking behaviors against regression
- Same fixture pattern unlocks future E2E coverage for any duel feature

### Cons
- Test users in production-shape Supabase need careful cleanup (or use a seeded preview branch)
- ~1-2 days to build the fixture layer + flesh out 7 tests

### Context
The skeletons in `frontend/e2e/queue-widget.spec.ts` (under `test.describe.skip`) document exactly what each test should assert. Pick them up one at a time.

### Depends on
- Decision on test-data isolation: dedicated Supabase preview branch (cleanest) vs prod-DB test-user prefix (cheaper)

---

## [PENDING] Reopen bot fallback decision

**Source:** `/plan-eng-review` 2026-04-26 (decision S0=B, T3)
**Trigger:** Logo duel retention telemetry shows off-peak queue abandonment > 40% OR product team identifies "lonely hours" as a growth blocker.

### What
Run `/office-hours` session on "should bots return for matchmaking, in what form?" Re-evaluate the bot-purge decision (migrations 20260503000000 + 20260503300000) against the floating queue widget UX.

### Why
S0=B shipped the widget without bots. Lonely-hours queues sit indefinitely with "still searching" copy. Outside voice flagged this as a "feature partly DOA" framing. The bot-purge was deliberate — but the new widget UX changes the cost-benefit calculation. Off-peak players who join queue and walk away may never return.

### Pros
- Forces clean product re-evaluation rather than silent drift
- Considers narrower bot scope (e.g., bot fallback after 60s only, never as primary opponent)
- Captures the original purge reasoning before re-litigating

### Cons
- A real session of work, not a 30-min tweak
- Re-opens a decision that was made deliberately and may be re-affirmed

### Context
Bot-purge migrations:
- `supabase/migrations/20260503000000_purge_bot_activity.sql`
- `supabase/migrations/20260503300000_remove_bots_from_profiles.sql`

Read these before reopening to understand what was removed and why.

### Depends on
- Production telemetry on logo duel retention by hour-of-day
- 4+ weeks of widget data

---

## [PENDING] Top-5 turn_state lost-update race in submitTop5Guess

**Source:** `/review` 2026-05-01 (surfaced while reviewing the proximity-filter fix that touched this same function)
**Trigger:** Any user-reported "lost a wrong-guess" or "wrongCount disagreed with the chip list" support ticket; or before any feature that lets two clients write `top5Progress` concurrently (e.g. shared spectator input, mid-question observer-to-player promotion).

### What
`backend/src/online-game/online-game.service.ts:761-769` writes `turn_state.top5Progress` back to Postgres without any optimistic-lock guard. Compare to the answer-submission CAS at line 645 (`.eq('current_player_index', myIndex)`) — that one is protected. Two concurrent guesses from the same user (double-tap, network retry, lost ack) read the same `progress` snapshot, both compute their fill/wrong-guess append, and the second write silently overwrites the first.

### Why
Pre-existing pattern, not introduced by the proximity-filter PR — but the diff modified this exact function so it's now in the line of sight. Same-user double-submit is the realistic failure mode (concurrent writes from different users are blocked by `assertMyTurn`). Symptom: a wrong guess that should have counted toward the 2-strike limit gets dropped, or a correct fill is silently overwritten by a later wrong guess.

### Recommended fix
Add `.eq('updated_at', row.updated_at)` to the `update().eq('id', gameId)` chain at line 761-769, then on `error || !data` retry by re-fetching the row and re-applying the matcher. The matcher is pure — re-running it against the updated `filledSlots` produces the right answer (the new skip-filled fallback handles the "Inter Milan was just filled by my own previous request" case correctly).

### Why not now
Out-of-scope for the game-question component refactor branch. Race window is narrow (single user, request retry collision). Fixing requires retry-loop scaffolding the matcher itself doesn't need.

### Depends on
- Nothing structural. Can ship anytime.

---

## [TRIGGER FIRED] H1 audit on detail routes (post top-nav refactor)

**Source:** `/plan-design-review` 2026-05-02 (top-nav Quiet Utility, Pass 1 + Pass 7 deferral)
**Trigger:** ⚠️ FIRED — Top-nav Quiet Utility shipped in PR #148 (e0c3d04, v0.10.0.48). Runnable during pre-launch QA.

### What
Audit each detail/sub-route to confirm a strong, scannable H1 in the first viewport. Add or strengthen H1s where missing. Routes to verify:
- `/match-detail`
- `/profile-history`
- `/profile-achievements`
- `/notifications` (and `/notifications/:id` if it exists)
- `/results`

### Why
The Quiet Utility top-nav drops route titles from chrome — the centered `STEPOVR.` watermark stays on every route, but no route name appears in the bar. The user chose this on the explicit understanding that page H1s carry orientation. This works as long as every detail route HAS a strong H1. `/match-detail` in particular is suspected to lack one (the match-score header is large but visually reads as a result, not an H1).

### Pros
- Restores orientation on detail routes without re-introducing chrome complexity
- Improves SEO/accessibility for the companion web build (small but free win)
- Forces a quick consistency pass across detail routes that probably need it anyway

### Cons
- Touches 5 unrelated route templates
- Some "fix" may be just confirming the existing markup IS an H1 with the right semantic role

### Context
Variant C of the top-nav (chosen direction) replaces the previous identity cluster (avatar + username + Lv) with a single avatar pill, and adds a centered brand watermark. It does NOT add a route-title slot. The decision in Pass 1 (option B "Watermark always, no route title") was made on the explicit assumption that page H1s carry orientation. Verifying that assumption is this TODO.

Tier color contrast on Diamond and Challenger tiers should also be sanity-checked at the same time (Pass 6 flagged Iron + Gold as confirmed AA, but didn't have time to verify the higher tiers).

### Depends on
- ✅ Top-nav Quiet Utility refactor merged to main (PR #148)
- Pre-launch QA cycle

---

## [PENDING] Tier-promotion body-side celebration screen

**Source:** `/plan-design-review` 2026-05-02 (top-nav Quiet Utility, Pass 3 decision: silent chrome)
**Trigger:** ⚠️ PARTIALLY FIRED — Top-nav Quiet Utility shipped in PR #148 (e0c3d04). Still awaiting product-side confirmation that the existing post-result ELO card is insufficient signal for tier crossings (Iron→Bronze, Bronze→Silver, ..., Diamond→Challenger).

### What
Verify (and if missing, build) a fullscreen post-result celebration moment specifically for tier promotions, distinct from the routine ELO change card. Triggered when a user crosses a tier boundary (e.g. Gold III → Platinum I) at the end of a duel/solo/daily. Should feel like a tier-up moment in a competitive game — broadcast register, tier color bloom, single hero number.

### Why
The Quiet Utility top-nav explicitly chose silent chrome — no celebration in the bar when tier color swaps. The trade was: chrome stays calm, body owns peak moments. That trade only holds if a tier-promo celebration ACTUALLY exists in the body. PRODUCT.md's success criteria include "The user actually cares which ELO tier they're in" — which only happens if tier crossings are felt, not silently logged.

### Pros
- Honors the body-side commitment made in the top-nav design decision
- Creates a peak emotional moment in a product whose entire purpose is competitive progression
- Tier crossings are rare enough (once every N sessions) that the celebration won't fatigue
- Reinforces the loop PRODUCT.md says drives the product

### Cons
- Requires design + implementation work in a NEW route or modal slot (not the existing `/results` page)
- Risk of feeling out-of-place if the existing ELO card already does enough heavy lifting
- Adds a session-end branch the QA matrix has to cover (regular game-end vs. tier-crossing game-end)

### Context
Today's post-result UX (verified during this review at the spec level, not the code level) shows an ELO change card with the new ELO number and a delta. Whether it differentiates tier crossings is unclear — first action on this TODO is a 30-min spelunk through `/results` and any duel-end/solo-end components to see what already fires when `tierBefore !== tierAfter`. If a tier-promo screen already exists, this TODO collapses to "verify it works and the user-test feels right". If it doesn't exist, this becomes a small design + build effort (~1-2 days).

### Depends on
- ✅ Top-nav Quiet Utility refactor merged (PR #148 — chrome-silent contract is in place)
- Product confirmation that the current ELO card is insufficient for tier crossings (or a quick user-test that confirms it)

---

## [TRIGGER FIRED] Top-nav PR2 — showBar inversion + shell-routing refactor

**Source:** `/plan-eng-review` 2026-05-02 (top-nav PR1 split decision, D1 + design-review Pass 7 deferred direction)
**Trigger:** ⚠️ FIRED — Top-nav Quiet Utility PR1 merged via PR #148 (e0c3d04, 2026-05-04). Soak time has elapsed; ready to pick up.

### What
Invert the `shellUi.showTopNavBar` default from `signal(false)` to default-on, and refactor the ~10 callers that opt in/out today. Files to touch:
- `frontend/src/app/core/shell-ui.service.ts` — flip default
- `frontend/src/app/layout/shell/shell.ts` + `shell.html` — replace `[showBar]="isHome() || shellUi.showTopNavBar()"` with the new pattern (TBD: route-data, hardcoded hide-list, or hybrid)
- 10 callers of `setShowTopNavBar`: `today.ts`, `blitz.ts` (out of scope per CLAUDE.md but still in code), `logo-quiz.ts`, `leaderboard.ts`, `game.ts`, `daily.ts`, `online-lobby.ts`, `battle-royale-lobby.ts` (out of scope)

### Why
The design review's Pass 7 chose to invert the default — every new route should get chrome by default, and only gameplay screens should opt out. PR1 deferred this because: (a) the eng review found that several "routes" toggle the bar based on internal lobby/play state, not URL alone (`game.ts:51` does `set(inLobby)`); and (b) bundling 10+ unrelated files into a visual refactor PR creates a 17-file diff that hides regressions. Splitting this to its own PR lets the architectural pattern get its own discovery without holding the visual win hostage.

### Pros
- Closes the maintainability concern: new routes get chrome by default, no per-route opt-in bookkeeping
- Lets us pick the *right* pattern (Angular Route `data:` is the documented idiom)
- Cleaner shell.ts; ~10 fewer `setShowTopNavBar(true)` calls scattered across the codebase

### Cons
- Touches `game.ts`, `daily.ts`, `logo-quiz.ts`, `online-lobby.ts` — feature components on a heavy-traffic surface; regression risk on chrome visibility during gameplay
- Requires picking a pattern (route-data vs hardcoded const vs hybrid) before implementing — first 30-60 min is design discovery
- Out-of-scope game-mode files (`blitz.ts`, `battle-royale-lobby.ts` per CLAUDE.md "Out of scope") still call `setShowTopNavBar`. Either refactor them too (touching out-of-scope code) or keep the API back-compat so they keep working

### Context
PR1's eng review (`/plan-eng-review` 2026-05-02) mapped the actual caller surface and found:
- **Static routes** (today.ts, leaderboard.ts, online-lobby.ts) just call `set(true)` in `ngOnInit` and `set(false)` in `ngOnDestroy` — these would simplify to "default-on" and the calls disappear.
- **Dynamic routes** (game.ts:51, blitz.ts:47, logo-quiz.ts:326, daily.ts:98) call `set(inLobby)` based on internal state — chrome shows in lobby, hides during active gameplay. These CANNOT use a URL-based hide-list; they need either dynamic toggling (today's pattern) or a more sophisticated route-data + computed approach.

First action when picked up: 30-min spelunk through each caller to confirm which class they fall into. Then choose pattern. Likely outcome: hybrid — Angular route-data for static routes (gets default chrome via routing), service signal kept for dynamic in-lobby/in-play toggling.

PR1 plan reference: `docs/superpowers/specs/2026-05-02-top-nav-quiet-utility-design.md` "Scope split" section.

### Depends on
- ✅ PR1 (`feat/top-nav-quiet-utility`) merged to main (PR #148)
- ✅ Soak time elapsed (PR1 merged 2026-05-04, no chrome regressions reported)
- 30-min discovery to pick the right pattern (route-data vs hybrid)

---

## [PENDING] Online invite-code limit — fail-closed + unique partial index

**Source:** `/review` 2026-05-12 (post-hoc audit, PRs #170–#179, MEDIUM × 2 on PR #171)
**Trigger:** Any support ticket about "I have N open invites" / lobby duplicate-invite confusion; or before opening invite-code surface to higher-traffic flows (push deep-links, share sheet).

### What
Two coupled fixes in `backend/src/online-game/online-game.service.ts`:

1. **Convert `assertNoActiveInviteCode` to fail-closed.** Today it logs and `return`s on Supabase errors — the user can then create N invites silently when Supabase has a transient outage. Throw `ServiceUnavailableException` (or similar) so the lobby surfaces a retry-style toast.
2. **Add a unique partial index** so the rule is a hard DB constraint, not check-then-create:
   ```sql
   CREATE UNIQUE INDEX online_games_one_open_invite_per_host
     ON online_games(host_id)
     WHERE status = 'waiting' AND guest_id IS NULL;
   ```
   Then catch the unique-violation inside `createGame` and translate to `MAX_ACTIVE_INVITE_CODES`. A double-tap of "Create invite" currently races past `assertNoActiveInviteCode`.
3. **Add a 5-line backend spec** exercising happy path + duplicate-invite path so matchmaker refactors can't regress it.

### Why
The two issues compose: today's rule is best-effort UX, not enforced. Concurrent requests (double-tap, retry storm, reconnect-with-stale-token) all bypass the check. A Supabase blip widens the bypass to anyone. A unique partial index gives us atomic enforcement; fail-closed handling keeps the UX consistent under DB failure.

### Pros
- Hard constraint at the DB layer — no future matchmaker change can silently regress it.
- Fail-closed surfaces the failure to the user instead of letting them generate orphan invites.
- 5-line spec is cheap insurance.

### Cons
- Migration on a live table — needs `CREATE INDEX CONCURRENTLY` if `online_games` is hot.
- Fail-closed changes user-visible behavior under DB blips (toast where today it silently succeeded). Acceptable trade — the silent success was the bug.
- Translating unique-violation back to a domain error needs a thin try/catch wrapper around the insert.

### Context
- Service: `backend/src/online-game/online-game.service.ts` (`assertNoActiveInviteCode`, `createGame`)
- Migration: new file under `supabase/migrations/`, apply via `supabase db push` per project rule (never via Dashboard SQL editor).
- Same fail-open pattern exists in `assertUnderCap` — fold it into the same audit so we don't leave the sibling rule fail-open.

### Depends on
- Nothing structural. Can ship anytime.

---

## [PENDING] Gate IAP `onApproved` transaction log behind production check

**Source:** `/review` 2026-05-12 (post-hoc audit, PR #170, MEDIUM)
**Trigger:** Any privacy/log-retention pass on the iOS build; or first time a user reports verbose console output in TestFlight.

### What
In `frontend/src/app/core/iap.service.ts`, the `onApproved()` handler logs the full transaction shape on every purchase:

```ts
console.log('IapService.onApproved tx shape:', {
  platform, productId, body: { ...body, receipt: body.receipt ? `<${body.receipt.length} chars>` : undefined },
  nativeKeys: Object.keys(native), parentKeys: Object.keys(parent), txKeys: Object.keys(transaction),
});
```

Gate behind `if (!environment.production)` or downgrade to `console.debug`. While there, initialize `let productId;` to `''` with an explicit `string` annotation (catch path passes potentially-undefined into `pendingApproval.get(productId)` — safe at runtime, muddy in types).

### Why
The backend's `/validate-receipt` diag is already gated by `NODE_ENV !== 'production'`. The frontend isn't, so prod builds emit per-purchase transaction shape into device logs that ship with crash reports / Apple App Privacy review traces. Low risk individually, but it's the kind of thing that surfaces during App Store review or a SOC pass.

### Pros
- Matches the backend gating — same rule, both layers.
- Removes one line of "why is this in prod logs?" friction at App Store / privacy review time.
- Trivial diff.

### Cons
- Loses the log on TestFlight production-mode builds (where this would actually be useful for sandbox diagnostics). Mitigation: keep `console.debug` so Safari Web Inspector can opt in.

### Context
- File: `frontend/src/app/core/iap.service.ts` (`onApproved` handler)
- Companion: also document the 60s approval-timeout reject behavior on the timeout `setTimeout` — a future reader could conclude "purchase lost" when in fact `pro.refreshStatus()` foreground polling covers state convergence.

### Depends on
- Nothing.

---

## [PENDING] Delete dead logo-search code from `duel-play.ts`

**Source:** `/review` 2026-05-12 (post-hoc audit, PR #178, MEDIUM)
**Trigger:** Any future touch to `duel-play.ts`; or part of a broader "redesign-cleanup" PR (see entry below).

### What
Delete confirmed-dead symbols in `frontend/src/app/features/duel-play/duel-play.ts`:

- `logoSearchQuery` (signal)
- `logoDropdownOpen` (signal)
- `filteredTeams` (computed)
- `onLogoSearchInput()` (method — its only caller was the now-deleted inline logo-quiz template branch)

The PR #178 changelog explicitly kept them "to minimize blast radius." That justification dies with this entry.

### Why
`~/.claude/CLAUDE.md` rule: *"If you are certain that something is unused, you can delete it completely."* Dead code under a signal/computed surface ages especially fast — the next refactorer either spends time understanding it or accidentally builds on top of it.

### Pros
- Strict net-negative LoC.
- Removes a hidden coupling: anyone reading `duel-play.ts` today has to evaluate whether the search signals are still load-bearing for some logo-duel sub-mode.

### Cons
- None — fully unused.

### Context
- File: `frontend/src/app/features/duel-play/duel-play.ts`
- Verify with `grep -n 'logoSearchQuery\|logoDropdownOpen\|filteredTeams\|onLogoSearchInput' frontend/src/app/features/duel-play/` before deletion (should only return the definitions themselves).

### Depends on
- Nothing.

---

## [PENDING] Redesign-cleanup PR — stale `gq-chrome-*` refs + `chromeMode` simplification + `wrongFeedback` setTimeout tracking

**Source:** `/review` 2026-05-12 (post-hoc audit, PRs #176 + #179, LOW × 3 grouped)
**Trigger:** Any future touch to `game-question`, `question.ts`, or `online-play.ts`; or a quiet sprint where someone wants a satisfying net-negative-LoC PR.

### What
Bundle three small cleanups from the post-#179 codebase:

1. **Retire stale `gq-chrome-*` references** in comments and example imports:
   - `frontend/src/app/features/question/question.ts:144` — "Avatar palettes matching the legacy gq-chrome-2p P1…"
   - `frontend/src/app/features/question/question.ts` — "Map the OTHER player → opponent (required by `<gq-chrome-2p>`)."
   - `frontend/src/app/shared/game-question/index.ts` — example import block still names `GqChromeSoloComponent`.
2. **Simplify `chromeMode`** in `game-question.ts` from `computed<'none' | null>(...)` (boolean-equivalent now that solo/duel/2p branches are gone) to `hostsChrome() ? 'none' : null`. Drop the `@switch` in `game-question.html` once the inline-fallback header for mayhem/news/blitz is also retired.
3. **Track the `wrongFeedback` setTimeout** in `frontend/src/app/features/online-play/online-play.ts::onAnswerSubmitted` — store the handle and clear it in `ngOnDestroy` for symmetry with the rest of the file's cleanup. Today it's a noop on a destroyed component (no crash), but it's a stranded handle.

### Why
All three are debt left behind by the 7-PR redesign arc (PRs #172–#179). Per `~/.claude/CLAUDE.md`: *"don't reference the current task… those rot as the codebase evolves."* The references are already wrong — they name components that no longer exist.

### Pros
- Single grouped PR — one review surface for three trivially-correct cleanups.
- Removes the last bookkeeping debt from the cross-mode unification work.
- Sets up the chrome-system for the next consumer (spectating-phase migration, see below) on a cleaner base.

### Cons
- Touches three feature surfaces (`question.ts`, `game-question.ts/html`, `online-play.ts`). Coordinate with anyone mid-flight in those files.

### Context
- Companion entry: "Migrate online-play `spectating` phase onto shared shell" (below) — these two PRs are good back-to-back.
- Verify dead-class deletions don't break `frontend/src/app/shared/game-question/index.ts` consumers via the production build before merging.

### Depends on
- Nothing.

---

## [PENDING] Migrate online-play `spectating` phase onto shared question shell

**Source:** `/review` 2026-05-12 (post-hoc audit, PR #179, LOW)
**Trigger:** Reopening the question redesign arc (e.g., new question body type, accessibility pass on question phase, or any feature that lands on `<app-game-question>` and forces a parity audit).

### What
`frontend/src/app/features/online-play/online-play.ts` currently keeps the `'spectating'` phase on bespoke UI — intentional, documented at #179 merge. Migrate it onto `<app-game-question>` + `<so-question-chrome>` (read-only / spectator variant), matching the pattern used for `'question'` in PR #179.

### Why
It's the last bespoke surface in the question pipeline. Every other mode (solo, logo-quiz, news, duel, online-play question) now shares the chrome + shell. Closing this gap means future visual / token / accessibility changes only need to land in one place.

### Pros
- Single source of truth for question rendering across every mode and every phase.
- Removes the impedance-match between spectator-only visual state and player-active visual state — they become two configurations of the same shell.
- Sets up future spectator-only affordances (reactions, predict-the-answer poll) on the shared chrome.

### Cons
- Spectator state has read-only semantics that the shell wasn't originally designed for. Likely needs a `readonly` / `interactive=false` input on `<so-question-chrome>` or its child bodies.
- The shell's `(answerSubmitted)` etc. outputs are no-ops for spectators — needs an explicit "no input events fire while spectating" contract documented in the shell.

### Context
- File: `frontend/src/app/features/online-play/online-play.ts` (look for `@case ('spectating')`)
- Shell: `frontend/src/app/shared/game-question/game-question.ts` + `<so-question-chrome>`
- Reference migration: PR #179 (online-play `'question'` phase) — same template surface, slightly different store wiring.

### Depends on
- ✅ PR #179 merged (online-play `'question'` phase already on the shell).
- Probably depends on the "Redesign-cleanup PR" above so `chromeMode` is already simplified before adding another consumer.

