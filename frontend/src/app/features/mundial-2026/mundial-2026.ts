import { ChangeDetectionStrategy, Component } from '@angular/core';
import { EventQuizComponent } from '../event-quiz/event-quiz';
import { MUNDIAL_2026 } from './mundial-2026.config';

/**
 * TEMPORARY EVENT MODE — FIFA World Cup 2026.
 *
 * Thin wrapper over the reusable <app-event-quiz> engine. ALL gameplay lives in
 * the engine; this only supplies the MUNDIAL_2026 config.
 *
 * TEARDOWN (remove just this event — the shared engine stays):
 *   1. the `{ path:'mundial2026', ... }` route in app.routes.ts
 *   2. the `MUNDIAL_2026` entry (and its import) in the themed-quiz catalog
 *      (features/quizzes/themed-quizzes.ts) — drops it from BOTH the home
 *      "Football Quizzes" section and the /quizzes page
 *   3. this folder (features/mundial-2026/) and public/mundial2026.webp
 *   4. the `mundial2026` entry in backend EVENT_QUIZZES
 *      (backend/src/event-quiz/event-quiz.registry.ts) and
 *      backend/seed-data/event-quiz/mundial2026.json
 *   5. `DELETE FROM question_pool WHERE generation_version = 'mundial2026-v1';`
 */
@Component({
  selector: 'app-mundial-2026',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EventQuizComponent],
  // `display: contents` makes this wrapper transparent to layout, so the engine
  // host (:host.event-quiz-host { flex:1 }) stays a direct flex child of
  // shell-main and fills height. Every event wrapper needs this one host style.
  host: { style: 'display: contents' },
  template: `<app-event-quiz [config]="config" />`,
})
export class Mundial2026Component {
  readonly config = MUNDIAL_2026;
}
