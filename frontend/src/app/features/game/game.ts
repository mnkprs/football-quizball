import { Component, effect, inject, OnInit, OnDestroy, ChangeDetectionStrategy, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { GameStore } from '../../core/game.store';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { LanguageService } from '../../core/language.service';
import { ThemeService } from '../../core/theme.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { AdService } from '../../core/ad.service';
import { ConfirmModalComponent } from '../../shared/confirm-modal/confirm-modal';
import { SetupComponent } from '../setup/setup';
import { LoadingComponent } from '../setup/loading';
import { BoardComponent } from '../board/board';
import { QuestionComponent } from '../question/question';
import { ResultComponent } from '../question/result';
import { ResultsComponent } from '../results/results';

@Component({
  selector: 'app-game',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: GAME_STORE_TOKEN, useExisting: GameStore }],
  imports: [
    CommonModule,
    ConfirmModalComponent,
    SetupComponent,
    LoadingComponent,
    BoardComponent,
    QuestionComponent,
    ResultComponent,
    ResultsComponent,
  ],
  templateUrl: './game.html',
  styleUrl: './game.css',
})
export class GameComponent implements OnInit, OnDestroy {
  store = inject(GameStore);
  lang = inject(LanguageService);
  private router = inject(Router);
  private theme = inject(ThemeService);
  private shellUi = inject(ShellUiService);
  private adService = inject(AdService);

  showLeaveModal = signal(false);
  showEndGameModal = signal(false);

  // Bottom-nav stays visible on the lobby (setup) so players can navigate
  // between modes without abandoning the form; hidden once they kick off so
  // the board, question, and results phases own the full safe-area.
  private readonly bottomNavEffect = effect(() => {
    this.shellUi.hideBottomNav.set(this.store.phase() !== 'setup');
  });

  // Top banner on the 2-player local lobby (setup phase). The native banner is
  // a single overlay shared with the end-screen banner, so it MUST be shown
  // only while on the lobby and torn down the instant the player leaves setup
  // (kick-off into loading/board, or navigating away) — otherwise it bleeds
  // over gameplay. showLobbyBanner()/hideBanner() are internally gated (Pro,
  // first session, web, not-initialized) and idempotent, so this effect can
  // call them on every phase change without extra guards.
  //
  private readonly lobbyBannerEffect = effect(() => {
    if (this.store.phase() === 'setup') {
      void this.adService.showLobbyBanner();
    } else {
      void this.adService.hideBanner();
    }
  });

  ngOnInit(): void {}

  ngOnDestroy(): void {
    // Final safety net: tear down the lobby banner overlay on any teardown path
    // (route change, app background) so it can never outlive this component.
    void this.adService.hideBanner();
    this.shellUi.hideBottomNav.set(false);
    this.theme.resetToDark();
  }

  /** Top-left pill — ABANDON the session and return home without saving. */
  leaveGame(): void {
    this.showLeaveModal.set(true);
  }

  onLeaveConfirm(): void {
    this.showLeaveModal.set(false);
    // Direct route home — `Location.back()` exits the app entirely on deep-link entry.
    this.router.navigate(['/']);
  }

  /** Top-right pill — finalize the game now and show final results. */
  endGame(): void {
    this.showEndGameModal.set(true);
  }

  async onEndGameConfirm(): Promise<void> {
    this.showEndGameModal.set(false);
    await this.store.endGame();
  }
}
