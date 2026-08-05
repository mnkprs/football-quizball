import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  computed,
  inject,
} from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { QuizUnlockService } from '../../core/quiz-unlock.service';
import { AuthModalService } from '../../core/auth-modal.service';

/**
 * Global Stepover Points unlock prompt. Mounted once by <app-shell>, driven by
 * QuizUnlockService.pending — opens when a locked themed-quiz card is tapped on
 * home or /quizzes. Shows cost vs balance and the right CTA for the user's state
 * (sign in / unlock / earn more), then delegates the actual spend to the service.
 */
@Component({
  selector: 'app-quiz-unlock-modal',
  standalone: true,
  imports: [A11yModule],
  templateUrl: './quiz-unlock-modal.html',
  styleUrl: './quiz-unlock-modal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuizUnlockModalComponent {
  readonly unlock = inject(QuizUnlockService);
  private authModal = inject(AuthModalService);

  /** The quiz being offered (null = modal closed). */
  readonly quiz = this.unlock.pending;

  /** Points still needed when the user can't yet afford the pending quiz. */
  readonly shortfall = computed(() => {
    const q = this.unlock.pending();
    return q ? Math.max(0, q.unlockCost - this.unlock.balance()) : 0;
  });

  signIn(): void {
    this.unlock.close();
    this.authModal.open();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.unlock.pending()) this.unlock.close();
  }
}
