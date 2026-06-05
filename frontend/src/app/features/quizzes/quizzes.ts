import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Router } from '@angular/router';
import { ShellUiService } from '../../core/shell-ui.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ProfileStore } from '../../core/profile-store.service';
import { QuizUnlockService } from '../../core/quiz-unlock.service';
import { SoModeCardComponent, SoSectionHeaderComponent } from '@app/shared/ui';
import {
  THEMED_QUIZZES,
  QUIZ_CATEGORY_ORDER,
  QUIZ_CATEGORY_LABELS,
  type ThemedQuiz,
  type QuizCategory,
} from './themed-quizzes';

interface QuizGroup {
  readonly category: QuizCategory;
  readonly label: string;
  readonly quizzes: readonly ThemedQuiz[];
}

/**
 * /quizzes — the "See all" target for the home "Football Quizzes" section.
 * A static catalog page: lists every themed quiz grouped by category. No data
 * fetching, no AdService — it's a pure navigation surface over THEMED_QUIZZES.
 */
@Component({
  selector: 'app-quizzes',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SoModeCardComponent, SoSectionHeaderComponent],
  templateUrl: './quizzes.html',
  styleUrl: './quizzes.css',
})
export class QuizzesComponent implements OnInit, OnDestroy {
  private router = inject(Router);
  private shellUi = inject(ShellUiService);
  private analytics = inject(AnalyticsService);
  store = inject(ProfileStore);
  private quizUnlock = inject(QuizUnlockService);

  /** Themed quizzes grouped by category; empty groups are dropped. */
  readonly groups: readonly QuizGroup[] = QUIZ_CATEGORY_ORDER
    .map((category) => ({
      category,
      label: QUIZ_CATEGORY_LABELS[category],
      quizzes: THEMED_QUIZZES.filter((q) => q.category === category),
    }))
    .filter((group) => group.quizzes.length > 0);

  ngOnInit(): void {
    // Opt this feature page into the shell top-nav bar (otherwise home-only).
    this.shellUi.showTopNavBar.set(true);
  }

  ngOnDestroy(): void {
    // MANDATORY reset — see ShellUiService.showTopNavBar doc-comment.
    this.shellUi.showTopNavBar.set(false);
  }

  goQuiz(quiz: ThemedQuiz): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: quiz.config.id });
    if (this.store.isQuizUnlocked(quiz.quizKey)) {
      this.router.navigate([quiz.route]);
    } else {
      this.quizUnlock.open(quiz);
    }
  }
}
