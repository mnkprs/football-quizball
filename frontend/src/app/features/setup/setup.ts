import { Component, inject, ChangeDetectionStrategy, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { GameStore } from '../../core/game.store';
import { LanguageService } from '../../core/language.service';

const LAST_PLAYERS_KEY = 'stepover_last_players';
const NAME_MAX_LEN = 20;

interface LastPlayers {
  p1?: string;
  p2?: string;
}

@Component({
  selector: 'app-setup',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './setup.html',
  styleUrl: './setup.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SetupComponent implements OnInit {
  store = inject(GameStore);
  lang = inject(LanguageService);
  player1Name = '';
  player2Name = '';

  restoredFromStorage = signal(false);
  hasFiredReady = signal(false);

  ngOnInit(): void {
    try {
      const raw = localStorage.getItem(LAST_PLAYERS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as LastPlayers;
      let didRestore = false;
      // Slice on read so legacy entries written before the 20-char cap
      // can't blow past the input's maxlength.
      if (typeof parsed?.p1 === 'string' && parsed.p1.length > 0) {
        this.player1Name = parsed.p1.slice(0, NAME_MAX_LEN);
        didRestore = true;
      }
      if (typeof parsed?.p2 === 'string' && parsed.p2.length > 0) {
        this.player2Name = parsed.p2.slice(0, NAME_MAX_LEN);
        didRestore = true;
      }
      if (didRestore) this.restoredFromStorage.set(true);
    } catch {
      // Corrupt or unavailable storage — fall through with empty names.
    }
  }

  canStart(): boolean {
    const p1 = this.player1Name.trim();
    const p2 = this.player2Name.trim();
    if (p1.length < 2 || p2.length < 2) return false;
    // Two players with the same name read as one player in the gameplay UI.
    return p1.toLowerCase() !== p2.toLowerCase();
  }

  hintText(): string {
    const p1 = this.player1Name.trim();
    const p2 = this.player2Name.trim();
    if (p1.length >= 2 && p2.length >= 2 && p1.toLowerCase() === p2.toLowerCase()) {
      return this.lang.t().namesMustDiffer;
    }
    return this.lang.t().minCharsHint;
  }

  onNameChange(): void {
    // Fire the ready pulse once when both inputs first reach validity.
    if (!this.hasFiredReady() && this.canStart()) {
      this.hasFiredReady.set(true);
    }
  }

  clearNames(): void {
    this.player1Name = '';
    this.player2Name = '';
    this.restoredFromStorage.set(false);
    this.hasFiredReady.set(false);
    try {
      localStorage.removeItem(LAST_PLAYERS_KEY);
    } catch {
      // Storage failure shouldn't block clearing the local state.
    }
  }

  async startGame(): Promise<void> {
    if (!this.canStart() || this.store.loading()) return;
    const p1 = this.player1Name.trim();
    const p2 = this.player2Name.trim();
    try {
      localStorage.setItem(LAST_PLAYERS_KEY, JSON.stringify({ p1, p2 }));
    } catch {
      // Storage failure shouldn't block gameplay.
    }
    await this.store.startGame(p1, p2);
  }
}
