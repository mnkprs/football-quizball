import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { Router } from '@angular/router';
import { ProfileStore } from '../../core/profile-store.service';
import { StreakApiService } from '../../core/streak-api.service';

interface StreakMilestone {
  readonly days: number;
  readonly name: string;
  /** material-icons glyph */
  readonly icon: string;
}

/**
 * Streak & rewards sheet — opened by tapping the top-nav streak chip (instead of
 * navigating straight to the daily). Surfaces the streak itself, what each day
 * earns (XP + Stepover Points), the current points balance, and the consistency
 * milestones. Read-only: everything comes from ProfileStore signals the user
 * already has, so there's no new endpoint and nothing to "claim" — rewards are
 * auto-granted on play.
 */
@Component({
  selector: 'app-streak-rewards-modal',
  standalone: true,
  imports: [A11yModule],
  templateUrl: './streak-rewards-modal.html',
  styleUrl: './streak-rewards-modal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StreakRewardsModalComponent {
  private store = inject(ProfileStore);
  private router = inject(Router);
  private streakApi = inject(StreakApiService);

  readonly close = output<void>();

  readonly streak = computed(() => this.store.dailyStreak());
  readonly points = computed(() => this.store.stepOvrPoints());

  // ── Daily reward claim ──────────────────────────────────
  readonly claimable = computed(() => this.store.streakRewardClaimable());
  readonly claimedToday = computed(() => this.store.streakRewardClaimedToday());
  readonly claiming = signal(false);
  readonly justClaimed = signal(false);
  readonly claimError = signal<string | null>(null);

  /** Claim today's Stepover Points. Server is authoritative (once/day + play-gated);
   *  on success we refresh so the balance + claimed state update everywhere. */
  async claim(): Promise<void> {
    if (this.claiming() || !this.claimable()) return;
    this.claiming.set(true);
    this.claimError.set(null);
    try {
      await this.streakApi.claimDaily();
      await this.store.refresh();
      this.justClaimed.set(true);
    } catch (err: any) {
      this.claimError.set(
        err?.error?.message ?? 'Could not claim right now. Try again.',
      );
    } finally {
      this.claiming.set(false);
    }
  }

  /** Daily reward values — mirror the backend (XP_VALUES.DAILY_STREAK /
   *  POINTS_VALUES.DAILY_LOGIN). Display only. */
  readonly dailyXp = 25;
  readonly dailyPoints = 10;

  /** Consistency milestones — mirror the daily_3 / daily_7 / daily_30 achievements. */
  readonly milestones: readonly StreakMilestone[] = [
    { days: 3, name: 'Three-a-Day', icon: 'calendar_today' },
    { days: 7, name: 'Weekly Warrior', icon: 'date_range' },
    { days: 30, name: 'Monthly Devotee', icon: 'emoji_events' },
  ];

  /** The next milestone not yet reached, for the headline nudge (null = all done). */
  readonly nextMilestone = computed(
    () => this.milestones.find((m) => this.streak() < m.days) ?? null,
  );

  goDaily(): void {
    this.close.emit();
    void this.router.navigate(['/daily']);
  }

  goQuizzes(): void {
    this.close.emit();
    void this.router.navigate(['/quizzes']);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.close.emit();
  }
}
