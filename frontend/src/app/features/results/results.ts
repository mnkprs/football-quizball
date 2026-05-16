import { Component, inject, computed, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { GameStore } from '../../core/game.store';
import { LanguageService } from '../../core/language.service';
import { ProService } from '../../core/pro.service';
import { AuthService } from '../../core/auth.service';
import { MatchHistoryApiService } from '../../core/match-history-api.service';
import { EndscreenScoreboardComponent } from '../../shared/endscreen-scoreboard/endscreen-scoreboard';
import type {
  EndscreenConfig,
  EndscreenOutcome,
} from '../../shared/endscreen-scoreboard/endscreen-scoreboard.types';
import { getEloTier } from '../../core/elo-tier';
import { ToastService } from '../../core/toast.service';

/** Local 2-player has no ranked ELO; this neutral default colors the avatar
 *  rings in the scoreboard component without misrepresenting rank. */
const LOCAL_2P_TIER_DEFAULT = 1000;
/** Max points per category square — used by the scoreboard's category bars to
 *  normalise the visual width. Mirrors the board's per-cell point ceiling. */
const CATEGORY_MAX_POINTS = 40;

@Component({
  selector: 'app-results',
  standalone: true,
  imports: [CommonModule, EndscreenScoreboardComponent],
  templateUrl: './results.html',
  styleUrl: './results.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResultsComponent implements OnInit {
  store = inject(GameStore);
  lang = inject(LanguageService);
  private pro = inject(ProService);
  private router = inject(Router);
  private auth = inject(AuthService);
  private matchHistoryApi = inject(MatchHistoryApiService);
  players = this.store.players;

  ngOnInit(): void {
    this.saveMatchResult();
  }

  private saveMatchResult(): void {
    const userId = this.auth.user()?.id;
    if (!userId) return; // not logged in, skip
    const ps = this.store.players();
    if (!ps || ps.length < 2) return;

    const p1 = ps[0];
    const p2 = ps[1];

    const gameId = this.store.gameId();
    firstValueFrom(this.matchHistoryApi.saveMatch({
      player1_id: userId,
      player2_id: null, // local game, p2 is a guest
      player1_username: p1.name,
      player2_username: p2.name,
      winner_id: p1.score > p2.score ? userId : null,
      player1_score: p1.score,
      player2_score: p2.score,
      match_mode: 'local',
      game_ref_id: gameId ?? undefined,
      game_ref_type: gameId ? 'local' : undefined,
    })).catch(() => {}); // fire and forget
  }

  winner = computed(() => {
    const ps = this.store.players();
    if (!ps || ps.length < 2) return null;
    if (ps[0].score > ps[1].score) return ps[0].name;
    if (ps[1].score > ps[0].score) return ps[1].name;
    return 'Draw';
  });

  playerCardClass(idx: number): string {
    const ps = this.store.players();
    if (!ps || ps.length < 2) return 'finals-player-card--p1';
    const isWinner = ps[idx].score > ps[1 - idx].score;
    const baseClass = idx === 0 ? 'finals-player-card--p1' : 'finals-player-card--p2';
    return isWinner ? `${baseClass} winner` : baseClass;
  }

  isWinner(idx: number): boolean {
    const ps = this.store.players();
    if (!ps || ps.length < 2) return false;
    return ps[idx].score > ps[1 - idx].score;
  }

  categoryBreakdown = computed(() => {
    const board = this.store.boardState();
    const ps = this.store.players();
    if (!board || !ps) return [];

    const categories = board.categories;
    return categories.map((cat, catIdx) => {
      const cells = board.board[catIdx] ?? [];
      const p1pts = cells
        .filter((c) => c.answered_by === ps[0]?.name)
        .reduce((sum, c) => sum + (c.points || 0), 0);
      const p2pts = cells
        .filter((c) => c.answered_by === ps[1]?.name)
        .reduce((sum, c) => sum + (c.points || 0), 0);
      return { category: cat.label, p1pts, p2pts };
    });
  });

  playAgain(): void {
    this.store.resetGame();
  }

  goHome(): void {
    this.store.resetGame();
    this.router.navigate(['/']);
  }

  // ── Endscreen scoreboard inputs ─────────────────────────────────────────
  private toast = inject(ToastService);

  deriveTwoPOutcome = computed<EndscreenOutcome>(() => {
    const ps = this.store.players();
    if (!ps || ps.length < 2) return 'draw';
    if (ps[0].score > ps[1].score) return 'win';
    if (ps[0].score < ps[1].score) return 'loss';
    return 'draw';
  });

  endConfig = computed<EndscreenConfig | null>(() => {
    const ps = this.store.players();
    if (!ps || ps.length < 2) return null;
    return {
      mode: 'two-player',
      outcome: this.deriveTwoPOutcome(),
      players: [
        {
          name: ps[0].name,
          score: ps[0].score,
          tier: getEloTier(LOCAL_2P_TIER_DEFAULT),
        },
        {
          name: ps[1].name,
          score: ps[1].score,
          tier: getEloTier(LOCAL_2P_TIER_DEFAULT),
        },
      ],
      categories: this.categoryBreakdown().map(c => ({
        label: c.category,
        p1: c.p1pts,
        p2: c.p2pts,
        max: CATEGORY_MAX_POINTS,
      })),
      contextLabel: '2-Player · Local',
      feature: { kind: 'none' },
    };
  });

  async shareMatch(): Promise<void> {
    const ps = this.store.players();
    if (!ps || ps.length < 2) return;
    const text = `${ps[0].name} ${ps[0].score}–${ps[1].score} ${ps[1].name} · StepOver 2-Player`;
    try {
      if (navigator.share) {
        await navigator.share({ text });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        this.toast.show('Copied to clipboard', 'success');
      }
    } catch {
      /* user cancelled / unsupported */
    }
  }
}
