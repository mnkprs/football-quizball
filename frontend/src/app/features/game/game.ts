import { Component, inject, OnInit, OnDestroy, ChangeDetectionStrategy, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { GameStore } from '../../core/game.store';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { LanguageService } from '../../core/language.service';
import { ThemeService } from '../../core/theme.service';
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

  showLeaveModal = signal(false);
  showEndGameModal = signal(false);

  ngOnInit(): void {}

  ngOnDestroy(): void {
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
