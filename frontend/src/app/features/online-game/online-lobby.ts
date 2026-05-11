import {
  Component,
  inject,
  signal,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  HostListener,
  ElementRef,
  viewChild,
  DestroyRef,
} from '@angular/core';
import { CommonModule, Location, NgOptimizedImage } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, NavigationEnd } from '@angular/router';
import { A11yModule } from '@angular/cdk/a11y';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs/operators';
import { firstValueFrom } from 'rxjs';
import { OnlineGameApiService, OnlineGameSummary } from '../../core/online-game-api.service';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { EmptyStateComponent } from '../../shared/empty-state/empty-state';
import { LobbyHeaderComponent } from '../../shared/lobby-header/lobby-header';

/** Invite-code length is a server contract. If the server changes it, this changes. */
const INVITE_CODE_LENGTH = 6;
/** How often the lobby re-computes turn-deadline labels so "2m left" visibly ticks. */
const DEADLINE_TICK_MS = 30_000;

type PendingAction = 'create' | 'queue' | 'code' | null;

@Component({
  selector: 'app-online-lobby',
  standalone: true,
  imports: [CommonModule, FormsModule, NgOptimizedImage, A11yModule, EmptyStateComponent, LobbyHeaderComponent],
  templateUrl: './online-lobby.html',
  styleUrl: './online-lobby.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OnlineLobbyComponent implements OnInit, OnDestroy {
  private api = inject(OnlineGameApiService);
  private router = inject(Router);
  private location = inject(Location);
  private destroyRef = inject(DestroyRef);
  auth = inject(AuthService);
  lang = inject(LanguageService);
  private shellUi = inject(ShellUiService);

  readonly codeLength = INVITE_CODE_LENGTH;

  activeGames = signal<OnlineGameSummary[]>([]);
  hasLoaded = signal(false);
  loadError = signal<string | null>(null);
  error = signal<string | null>(null);
  inviteCode = '';
  gameCount = signal(0);
  isPro = signal(false);
  maxGames = signal(2);
  atLimit = signal(false);
  showPlaySheet = signal(false);
  pendingAction = signal<PendingAction>(null);
  /** Game id currently being deleted (waiting invite). Used to disable the row. */
  deletingGameId = signal<string | null>(null);
  /** Transient banner shown after deleting an invite or hitting a create error. */
  toast = signal<string | null>(null);
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  /** Seconds since epoch, updated on an interval so deadline labels re-render. */
  now = signal(Date.now());

  private tickHandle: ReturnType<typeof setInterval> | null = null;
  /** Set when a successful action triggers navigation — suppresses post-close focus restore. */
  private navigating = false;
  /** Epoch ms of the last successful refresh; debounces visibilitychange spam. */
  private lastRefreshAt = 0;

  /** Sheet trigger — used to restore focus when sheet closes. */
  playButton = viewChild<ElementRef<HTMLButtonElement>>('playButton');
  /** Sheet container — focused on open so iOS doesn't pop the soft keyboard
   *  by routing focus into the invite-code input. */
  sheetEl = viewChild<ElementRef<HTMLElement>>('sheetEl');

  /** Template helper: any action in flight. */
  loading = (): boolean => this.pendingAction() !== null;

  ngOnInit(): void {
    this.shellUi.showTopNavBar.set(true);
    if (!this.auth.isLoggedIn()) {
      this.hasLoaded.set(true);
      return;
    }
    this.refresh();

    this.tickHandle = setInterval(() => this.now.set(Date.now()), DEADLINE_TICK_MS);

    // Re-fetch when the user re-enters the lobby via router.
    // Match the exact lobby path (not child routes like /online-game/:id).
    this.router.events
      .pipe(
        filter((e): e is NavigationEnd => e instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((e) => {
        const path = e.urlAfterRedirects.split('?')[0].replace(/\/$/, '');
        if (path === '/online-game') this.refresh();
      });
  }

  ngOnDestroy(): void {
    if (this.tickHandle) clearInterval(this.tickHandle);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.shellUi.showTopNavBar.set(false);
  }

  /** Re-fetch when the tab becomes visible — opponent may have moved while we were away. */
  @HostListener('document:visibilitychange')
  onVisibility(): void {
    if (document.visibilityState !== 'visible') return;
    // Debounce rapid foreground/background toggles (min 15s between fetches).
    if (Date.now() - this.lastRefreshAt < 15_000) return;
    this.refresh();
  }

  private refresh(): void {
    this.lastRefreshAt = Date.now();
    this.loadGames();
    this.loadCount();
  }

  private async loadGames(): Promise<void> {
    try {
      const games = await firstValueFrom(this.api.listMyGames());
      this.activeGames.set(games);
      this.loadError.set(null);
    } catch {
      this.loadError.set("Couldn't load your games. Pull to retry.");
    } finally {
      this.hasLoaded.set(true);
    }
  }

  private async loadCount(): Promise<void> {
    try {
      const { count, isPro, max } = await firstValueFrom(this.api.getGameCount());
      this.gameCount.set(count);
      this.isPro.set(isPro);
      this.maxGames.set(max);
      this.atLimit.set(!isPro && max > 0 && count >= max);
    } catch {
      // Leave prior state; loadGames surfaces the user-facing error.
    }
  }

  retryLoad(): void {
    this.loadError.set(null);
    this.hasLoaded.set(false);
    this.refresh();
  }

  openPlaySheet(): void {
    this.error.set(null);
    // Blur whatever is currently focused (e.g. a prior input that left the
    // soft keyboard up) BEFORE the sheet renders, so iOS doesn't carry that
    // keyboard into the new dialog.
    this.blurActiveInput();
    this.showPlaySheet.set(true);
    // Move focus to the dialog container itself (not the first tabbable
    // input — that's what `cdkTrapFocusAutoCapture` was doing and it's why
    // the keyboard popped up on iOS). The container is `tabindex="-1"`.
    queueMicrotask(() => this.sheetEl()?.nativeElement.focus({ preventScroll: true }));
  }

  closePlaySheet(): void {
    this.showPlaySheet.set(false);
    this.error.set(null);
    // Backdrop tap / programmatic close should also drop the soft keyboard
    // if the user had focused the invite-code input.
    this.blurActiveInput();
    if (this.navigating) return;
    // Restore focus to the trigger only when the component is still active.
    queueMicrotask(() => this.playButton()?.nativeElement.focus());
  }

  /** Tap-anywhere-to-dismiss-keyboard inside the sheet. Mirrors the
   *  auth-modal pattern: taps that hit a non-input element blur the
   *  current focus, which collapses the iOS soft keyboard. Taps on
   *  inputs/buttons/links pass through untouched. */
  dismissKeyboardOnSheetTap(ev: MouseEvent): void {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('input, textarea, select, button, a, label, [contenteditable="true"]')) return;
    this.blurActiveInput();
  }

  private blurActiveInput(): void {
    const active = document.activeElement as HTMLElement | null;
    if (active && typeof active.blur === 'function' &&
        active.matches('input, textarea, [contenteditable="true"]')) {
      active.blur();
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.showPlaySheet()) this.closePlaySheet();
  }

  async createGame(): Promise<void> {
    if (this.loading()) return;
    this.pendingAction.set('create');
    this.error.set(null);
    try {
      const game = await firstValueFrom(this.api.createGame());
      this.navigating = true;
      this.showPlaySheet.set(false);
      this.router.navigate(['/online-game', game.id]);
    } catch (err: unknown) {
      this.error.set(this.mapError(err, 'Failed to create game.'));
    } finally {
      this.pendingAction.set(null);
    }
  }

  async joinQueue(): Promise<void> {
    if (this.loading()) return;
    this.pendingAction.set('queue');
    this.error.set(null);
    try {
      const game = await firstValueFrom(this.api.joinQueue());
      this.navigating = true;
      this.showPlaySheet.set(false);
      this.router.navigate(['/online-game', game.id]);
    } catch (err: unknown) {
      this.error.set(this.mapError(err, 'Failed to join queue.'));
    } finally {
      this.pendingAction.set(null);
    }
  }

  async joinByCode(): Promise<void> {
    if (this.loading()) return;
    // Strip anything that isn't alphanumeric (users paste "AB-12-CD" or "ab 12 cd").
    const code = this.inviteCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (code.length !== INVITE_CODE_LENGTH) return;
    this.inviteCode = code;
    this.pendingAction.set('code');
    this.error.set(null);
    try {
      const game = await firstValueFrom(this.api.joinByCode(code));
      this.navigating = true;
      this.showPlaySheet.set(false);
      this.router.navigate(['/online-game', game.id]);
    } catch (err: unknown) {
      this.error.set(this.mapError(err, 'Failed to join game.', true));
    } finally {
      this.pendingAction.set(null);
    }
  }

  private mapError(err: unknown, fallback: string, isCode = false): string {
    const msg = (err as { error?: { message?: string } })?.error?.message;
    if (msg === 'MAX_ONLINE_GAMES_REACHED') {
      const max = this.maxGames();
      return max > 0
        ? `You already have ${max} active games.`
        : 'You have too many active games.';
    }
    if (msg === 'MAX_ACTIVE_INVITE_CODES') {
      return 'You already have an active invite code. Delete it first.';
    }
    if (msg === 'POOL_MISSING_SLOTS') {
      return 'Question pool is being refreshed. Please try again in a moment.';
    }
    if (isCode && msg?.includes('not found')) {
      return 'Invite code not found. Check and try again.';
    }
    return fallback;
  }

  /** Keystroke-safe: invoked from (keyup) so the synchronous cursor doesn't fight Android IMEs. */
  onCodeKeyup(): void {
    const cleaned = this.inviteCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (cleaned !== this.inviteCode) this.inviteCode = cleaned;
  }

  canSubmitCode(): boolean {
    return this.inviteCode.replace(/[^A-Za-z0-9]/g, '').length === INVITE_CODE_LENGTH;
  }

  resumeGame(gameId: string): void {
    this.router.navigate(['/online-game', gameId]);
  }

  /** Show the delete affordance only for the user's own outstanding invite
   *  (waiting status + no guest yet). Active games are removed via the
   *  in-game abandon flow, not this lobby button. */
  canDeleteCode(game: OnlineGameSummary): boolean {
    return game.status === 'waiting' && game.myRole === 'host';
  }

  /**
   * Abandon a waiting invite from the lobby. Stops the click from also
   * triggering `resumeGame` on the parent button. Optimistically removes
   * the row so the user sees instant feedback; reloads on completion.
   */
  async deleteCode(event: Event, game: OnlineGameSummary): Promise<void> {
    event.stopPropagation();
    event.preventDefault();
    if (this.deletingGameId()) return;
    if (!this.canDeleteCode(game)) return;
    this.deletingGameId.set(game.id);
    try {
      await firstValueFrom(this.api.abandonGame(game.id));
      this.activeGames.update((games) => games.filter((g) => g.id !== game.id));
      this.showToast('Invite code deleted.', 2500);
      this.loadCount();
    } catch {
      this.showToast("Couldn't delete the invite. Try again.", 3000);
      this.refresh();
    } finally {
      this.deletingGameId.set(null);
    }
  }

  private showToast(text: string, durationMs: number): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toast.set(text);
    this.toastTimer = setTimeout(() => {
      this.toast.set(null);
      this.toastTimer = null;
    }, durationMs);
  }

  goBack(): void {
    this.location.back();
  }

  isExpired(game: OnlineGameSummary): boolean {
    if (!game.turnDeadline) return false;
    // Read `now()` so the template re-runs this on each tick.
    return new Date(game.turnDeadline).getTime() - this.now() <= 0;
  }

  turnBadgeClass(game: OnlineGameSummary): string {
    if (this.isExpired(game)) return 'online-active-game__badge--expired';
    if (game.isMyTurn) return 'online-active-game__badge--my-turn';
    if (game.status === 'waiting' || game.status === 'queued') return 'online-active-game__badge--waiting';
    return 'online-active-game__badge--their-turn';
  }

  turnBadgeLabel(game: OnlineGameSummary): string {
    if (this.isExpired(game)) return 'Expired';
    if (game.isMyTurn) return 'Your Turn';
    if (game.status === 'waiting') return 'Waiting';
    if (game.status === 'queued') return 'Queued';
    return 'Their Turn';
  }

  formatDeadline(iso: string): string {
    const ms = new Date(iso).getTime() - this.now();
    if (ms <= 0) return 'Expired';
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    if (h > 0) return `${h}h ${m}m left`;
    return `${m}m left`;
  }
}
