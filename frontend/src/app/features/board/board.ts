import { Component, inject, computed, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule, NgOptimizedImage } from '@angular/common';
import { GameStore } from '../../core/game.store';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { LanguageService } from '../../core/language.service';
import { ConfirmModalComponent } from '../../shared/confirm-modal/confirm-modal';

@Component({
  selector: 'app-board',
  standalone: true,
  imports: [CommonModule, ConfirmModalComponent, NgOptimizedImage],
  templateUrl: './board.html',
  styleUrl: './board.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BoardComponent {
  store = inject(GAME_STORE_TOKEN, { optional: true }) ?? inject(GameStore);
  lang = inject(LanguageService);
  players = this.store.players;
  currentPlayer = this.store.currentPlayer;

  private readonly categoryStyle: Record<string, { icon: string; bgImage?: string }> = {
    HISTORY:         { icon: '🏛️', bgImage: '/history.png' },
    PLAYER_ID:       { icon: '🕵️', bgImage: '/player_id.png' },
    LOGO_QUIZ:       { icon: '🛡️', bgImage: '/logo-quiz.png' },
    HIGHER_OR_LOWER: { icon: '📊', bgImage: '/higher-lower.png' },
    GUESS_SCORE:     { icon: '🎯', bgImage: '/guess-the-score.png' },
    GEOGRAPHY:       { icon: '🌍', bgImage: '/geography.png' },
    GOSSIP:          { icon: '💬', bgImage: '/gossip.png' },
    TOP_5:           { icon: '🏅', bgImage: '/top-5.png' },
    NEWS:            { icon: '📰' },
  };

  private readonly categoryLabelKey: Record<string, keyof ReturnType<typeof this.lang.t>> = {
    HISTORY: 'catHistory',
    PLAYER_ID: 'catPlayerId',
    LOGO_QUIZ: 'catLogoQuiz',
    HIGHER_OR_LOWER: 'catHigherLower',
    GUESS_SCORE: 'catGuessScore',
    GEOGRAPHY: 'catGeography',
    GOSSIP: 'catGossip',
    TOP_5: 'catTop5',
    NEWS: 'catNews',
  };

  categoryRows = computed(() => {
    const board = this.store.boardState();
    if (!board) return [];
    const t = this.lang.t();
    return board.categories.map((cat: { key: string; label: string }, i: number) => {
      const style = this.categoryStyle[cat.key] ?? { icon: '❓' };
      const labelKey = this.categoryLabelKey[cat.key];
      const label = labelKey ? (t[labelKey] as string) : cat.label;
      return {
        key: cat.key,
        style,
        label,
        cells: board.board[i] ?? [],
      };
    });
  });

  isActivePlayer(idx: number): boolean {
    return this.store.boardState()?.currentPlayerIndex === idx;
  }

  /** True when the slot at `idx` is controlled by the local user. */
  isLocalPlayer(idx: number): boolean {
    return this.store.isLocalPlayer?.(idx) ?? true;
  }

  /** Cells are only pickable when it's the local user's turn (always true for hot-seat). */
  canPickCells(): boolean {
    return this.isLocalPlayer(this.store.boardState()?.currentPlayerIndex ?? 0);
  }

  armDouble(): void {
    this.store.armDouble();
  }

  disarmDouble(): void {
    this.store.disarmDouble();
  }

  scoreCardClass(idx: number): string {
    return this.isActivePlayer(idx) ? 'active' : '';
  }

  async selectQuestion(cell: any): Promise<void> {
    if (cell.answered || !cell.question_id) return;
    await this.store.selectQuestion(cell.question_id);
  }

  showEndGameModal = signal(false);

  endGame(): void {
    this.showEndGameModal.set(true);
  }

  async onEndGameConfirm(): Promise<void> {
    this.showEndGameModal.set(false);
    await this.store.endGame();
  }
}
