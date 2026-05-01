import { Component, inject, OnInit, OnDestroy, ChangeDetectionStrategy, effect, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { GameStore } from '../../core/game.store';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { LanguageService } from '../../core/language.service';
import { ThemeService } from '../../core/theme.service';
import { ShellUiService } from '../../core/shell-ui.service';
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

  showWalkOffModal = signal(false);

  constructor() {
    // Mirror logo-quiz/solo/blitz pattern: shell chrome (top-nav + bottom-nav)
    // visible during the lobby (setup phase), hidden during active gameplay
    // (loading/board/question/result/finished).
    effect(() => {
      const inLobby = this.store.phase() === 'setup';
      this.shellUi.hideBottomNav.set(!inLobby);
      this.shellUi.showTopNavBar.set(inLobby);
    });
  }

  ngOnInit(): void {}

  ngOnDestroy(): void {
    this.theme.resetToDark();
    this.shellUi.hideBottomNav.set(false);
    this.shellUi.showTopNavBar.set(false);
  }

  walkOff(): void {
    this.showWalkOffModal.set(true);
  }

  onWalkOffConfirm(): void {
    this.showWalkOffModal.set(false);
    // Direct route home — `Location.back()` exits the app entirely on deep-link entry.
    this.router.navigate(['/']);
  }
}
