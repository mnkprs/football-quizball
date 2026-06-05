import { ChangeDetectionStrategy, Component } from '@angular/core';
import { EventQuizComponent } from '../event-quiz/event-quiz';
import { UCL_2026 } from './ucl-2026.config';

/**
 * TEMPORARY EVENT MODE — UEFA Champions League 2025-26.
 *
 * Thin wrapper over the reusable <app-event-quiz> engine. ALL gameplay lives in
 * the engine; this only supplies the UCL_2026 config. To add another event
 * (e.g. Mundial 2026) copy this 4-part recipe — a config + a dataset JSON + a
 * wrapper like this one + a route + a THEMED_QUIZZES catalog entry.
 *
 * TEARDOWN (remove just this event — the shared engine stays):
 *   1. the `{ path:'ucl2026', ... }` route in app.routes.ts
 *   2. the `UCL_2026` entry (and its import) in the themed-quiz catalog
 *      (features/quizzes/themed-quizzes.ts) — drops it from BOTH the home
 *      "Football Quizzes" section and the /quizzes page
 *   3. this folder (features/ucl-2026/) and the two public assets
 *      (public/ucl2026.webp, public/ucl2026-questions.json)
 *   4. the `ucl2026` entry in the backend EVENTS registry
 *      (backend/scripts/event-quiz.config.ts)
 */
@Component({
  selector: 'app-ucl-2026',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EventQuizComponent],
  // `display: contents` makes this wrapper transparent to layout, so the engine
  // host (:host.event-quiz-host { flex:1 }) stays a direct flex child of
  // shell-main and fills height. Every event wrapper needs this one host style.
  host: { style: 'display: contents' },
  template: `<app-event-quiz [config]="config" />`,
})
export class Ucl2026Component {
  readonly config = UCL_2026;
}
