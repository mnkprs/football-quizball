import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';
import { ProfileStore } from './profile-store.service';
import type { ThemedQuiz } from '../features/quizzes/themed-quizzes';

type UnlockState = 'confirming' | 'unlocking' | 'error';

/**
 * Coordinates the single Stepover Points unlock modal rendered by <app-shell>.
 * Home and /quizzes both call open() when a locked quiz card is tapped; the
 * modal (QuizUnlockModalComponent) reacts to `pending`. Mirrors the global
 * modal-coordination pattern used by ProService.showUpgradeModal.
 *
 * The spend is server-authoritative: the backend reads the cost from its
 * registry and atomically debits points, so the client only triggers it and
 * refreshes. On success the profile is refreshed (balance + unlock state) and
 * we navigate into the now-unlocked quiz.
 */
@Injectable({ providedIn: 'root' })
export class QuizUnlockService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private store = inject(ProfileStore);
  private router = inject(Router);

  /** The quiz being offered for unlock, or null when the modal is closed. */
  readonly pending = signal<ThemedQuiz | null>(null);
  readonly state = signal<UnlockState>('confirming');
  readonly error = signal<string | null>(null);

  /** Live Stepover Points balance (mirrors the store) for the modal. */
  readonly balance = computed(() => this.store.stepOvrPoints());
  readonly isLoggedIn = computed(() => this.auth.isLoggedIn());
  /** True once the user can afford the pending quiz. */
  readonly canAfford = computed(() => {
    const q = this.pending();
    return q ? this.balance() >= q.unlockCost : false;
  });

  /** Open the unlock prompt for a locked quiz. */
  open(quiz: ThemedQuiz): void {
    this.pending.set(quiz);
    this.state.set('confirming');
    this.error.set(null);
  }

  close(): void {
    this.pending.set(null);
    this.state.set('confirming');
    this.error.set(null);
  }

  /**
   * Spend points to unlock the pending quiz. On success refreshes the profile
   * (so balance + unlock state update everywhere) then routes into the quiz.
   * A 409 means the server says the balance is short; any other failure is a
   * generic retry message. Cost/balance truth lives on the server.
   */
  async confirm(): Promise<void> {
    const quiz = this.pending();
    if (!quiz) return;
    this.state.set('unlocking');
    this.error.set(null);
    const token = this.auth.accessToken();
    const headers: Record<string, string> = token
      ? { Authorization: `Bearer ${token}` }
      : {};
    try {
      await firstValueFrom(
        this.http.post(
          `${environment.apiUrl}/api/event-quiz/${quiz.quizKey}/unlock`,
          {},
          { headers },
        ),
      );
      await this.store.refresh();
      const route = quiz.route;
      this.close();
      void this.router.navigate([route]);
    } catch (err: any) {
      const msg =
        err?.error?.message ??
        (err?.status === 409
          ? 'Not enough Stepover Points yet.'
          : 'Could not unlock this quiz. Please try again.');
      this.error.set(msg);
      this.state.set('error');
    }
  }
}
