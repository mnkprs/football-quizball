import {
  Component,
  ChangeDetectionStrategy,
  input,
  output,
  computed,
  signal,
  effect,
  ElementRef,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { LanguageService } from '../../core/language.service';
import { ParticleBurstService } from '../../core/particle-burst.service';
import { FeedbackService } from '../../core/feedback.service';
// QuestionRevealComponent is mounted by individual bodies, not the shell —
// each body's template imports it directly so the reveal renders inline
// alongside the body's own input/state.

import { GqFiftyFiftyCtaComponent } from './extras/gq-fifty-fifty-cta.component';
import { GqArmedBannerComponent } from './extras/gq-armed-banner.component';
import { GqReportFooterComponent } from './extras/gq-report-footer.component';
// gq-loading-body is shipped via the barrel for host-side use; the shell
// template doesn't render a full-screen loading body itself (per-body
// inline `submitting` states cover between-question disabling).

import { BodyMcComponent } from './bodies/body-mc/body-mc.component';
import { BodyClassicComponent } from './bodies/body-classic/body-classic.component';
import { BodyLogoComponent } from './bodies/body-logo/body-logo.component';
import { BodyHolComponent } from './bodies/body-hol/body-hol.component';
import { BodyPlayerIdComponent } from './bodies/body-player-id/body-player-id.component';
import { BodyGuessScoreComponent } from './bodies/body-guess-score/body-guess-score.component';
import { BodyTop5Component } from './bodies/body-top-5/body-top-5.component';

import type {
  CareerEntry,
  GameMode,
  HolMeta,
  InteractionMode,
  MatchMeta,
  PlayerInfo,
  QuestionCategory,
  QuestionData,
  QuestionDifficulty,
  ReportState,
  RevealResult,
  ScoreAnswer,
  ScoringMode,
  Top5State,
} from './game-question.types';

// Re-export so existing call sites importing types from this module keep working.
export type {
  CareerEntry,
  GameMode,
  HolMeta,
  InteractionMode,
  MatchMeta,
  PlayerInfo,
  QuestionCategory,
  QuestionData,
  QuestionDifficulty,
  ReportState,
  RevealResult,
  ScoreAnswer,
  ScoringMode,
  Top5State,
} from './game-question.types';

@Component({
  selector: 'app-game-question',
  standalone: true,
  imports: [
    CommonModule,
    GqFiftyFiftyCtaComponent,
    GqArmedBannerComponent,
    GqReportFooterComponent,
    BodyMcComponent,
    BodyClassicComponent,
    BodyLogoComponent,
    BodyHolComponent,
    BodyPlayerIdComponent,
    BodyGuessScoreComponent,
    BodyTop5Component,
  ],
  templateUrl: './game-question.html',
  styleUrl: './game-question.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GameQuestionComponent {
  lang = inject(LanguageService);
  private particles = inject(ParticleBurstService);
  private feedback = inject(FeedbackService);
  private elRef = inject(ElementRef);

  // Fire particles on correct reveal, vignette on wrong.
  // Side-effects deferred via rAF so the element's [data-correct]
  // attribute paints on the next frame BEFORE we run heavy work
  // (canvas alloc, large box-shadow vignette).
  //
  // Particle origin: bodies opt in by setting `data-correct="true"` on
  // the element the burst should originate from (the correct option,
  // the answer card, the winning hero, etc.). Single universal
  // selector — bodies own their internal class names without breaking
  // particle wiring.
  private revealEffect = effect(() => {
    const revealing = this.reveal();
    const result = this.revealResult();
    if (!revealing || !result) return;
    const correct = result.correct;
    requestAnimationFrame(() => {
      if (correct) {
        const el = this.elRef.nativeElement.querySelector('[data-correct="true"]');
        this.particles.burst(el ?? undefined);
      } else {
        this.flashVignette();
      }
    });
  });

  private flashVignette(): void {
    const v = document.createElement('div');
    v.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:9998;' +
      'box-shadow:inset 0 0 120px 40px rgba(147,0,10,0.4);' +
      'opacity:1;transition:opacity 500ms cubic-bezier(0.25,1,0.5,1)';
    document.body.appendChild(v);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => { v.style.opacity = '0'; });
    });
    setTimeout(() => v.remove(), 600);
  }

  // ─── INPUTS (public API — unchanged from prior shell) ────────
  mode = input.required<GameMode>();
  /**
   * Reveal delta unit for MC bodies — "ELO" by default; solo NORMAL passes
   * "SCORE" (its ±Score is not a rating and must never be labeled ELO — nor
   * "Points", which is reserved for the Stepover wallet currency).
   */
  deltaLabel = input<string>('ELO');
  question = input.required<QuestionData | null>();
  currentPlayer = input<PlayerInfo | null>(null);
  showPoints = input<boolean>(true);
  timeLeft = input<number | null>(null);
  totalTime = input<number>(35);
  progressPercent = input<number | null>(null);
  doubleArmed = input<boolean>(false);
  showLifeline = input<boolean>(false);
  fiftyFiftyOptions = input<string[] | null>(null);
  top5State = input<Top5State | null>(null);
  submitting = input<boolean>(false);
  reportDisabled = input<boolean>(false);
  interactionMode = input<InteractionMode>('standard');
  reveal = input<boolean>(false);
  revealResult = input<RevealResult | null>(null);
  /** Team names for LOGO_QUIZ searchable select. */
  teamNames = input<string[]>([]);
  /**
   * Hero-area-scoped loading state. Bodies that render a prominent hero
   * (currently LOGO_QUIZ) overlay a spinner on top of the hero asset when
   * this flips true — used by mid-session next-question fetches so the
   * surrounding chrome stays visually stable.
   */
  heroLoading = input<boolean>(false);

  // Chrome-dispatch inputs (all optional).
  opponent = input<PlayerInfo | null>(null);
  qIndex = input<number | null>(null);
  qTotal = input<number | null>(null);
  streak = input<number>(0);
  opponentFlash = input<boolean>(false);

  /**
   * When true, the host (e.g. <so-question-chrome>) provides its own header
   * + meta strip + close/report buttons. The shell suppresses its internal
   * chrome dispatcher and the legacy report footer.
   */
  hostsChrome = input<boolean>(false);

  // ─── OUTPUTS (public API — unchanged) ─────────────────────────
  answerSubmitted = output<string>();
  optionSelected = output<string>();
  nextClicked = output<void>();
  holAnswered = output<'higher' | 'lower'>();
  top5Guessed = output<string>();
  top5StopEarly = output<void>();
  lifelineUsed = output<void>();
  fiftyFiftySelected = output<string>();
  reportClicked = output<void>();
  /** ✕/← button on the new chrome — host can show a confirm dialog or pop. */
  closeClicked = output<void>();
  /**
   * Live typed-answer value bubbled from body-classic / body-logo /
   * body-player-id text inputs. Hosts use this to auto-submit the typed
   * text when the timer expires, instead of discarding it with a bare
   * `'TIMEOUT'` sentinel.
   */
  typedAnswerChanged = output<string>();

  // ─── LOCAL STATE ──────────────────────────────────────────────
  // Body components own their own input state; the shell only tracks
  // search-query state (so we can filter `teamNames` for body-logo's
  // [suggestions] / [showSuggestions] inputs).
  transitioning = signal(false);
  entering = signal(false);
  logoSearchQuery = signal('');
  logoDropdownOpen = signal(false);

  /** Filtered team names based on search query. */
  filteredTeams = computed(() => {
    const query = this.logoSearchQuery().toLowerCase().trim();
    const names = this.teamNames();
    if (!query || query.length < 2) return [];
    return names.filter((n) => n.toLowerCase().includes(query)).slice(0, 8);
  });

  // ─── COMPUTED ─────────────────────────────────────────────────
  questionCategory = computed(() => this.question()?.category ?? 'CLASSIC');

  is2Player = computed(
    () => this.mode() === '2p-local' || this.mode() === '2p-online',
  );

  /** Bridge legacy `elo_change` → new `score_change` for chrome's eloChange display. */
  eloChange = computed<number | null>(() => {
    const r = this.revealResult();
    if (!r) return null;
    return r.score_change ?? r.elo_change ?? null;
  });

  /**
   * Derived scoring suffix for the chrome's per-question delta label.
   * `2p-local` / `2p-online` / `mayhem` award POINTS, not ELO; everything
   * else (solo / duel / news / blitz / fallback) is ELO. Chrome variants
   * that don't render a per-question delta (chrome-duel, chrome-2p) ignore
   * this — only chrome-solo currently consumes it.
   */
  scoringMode = computed<ScoringMode>(() => {
    const m = this.mode();
    return m === '2p-local' || m === '2p-online' || m === 'mayhem'
      ? 'points'
      : 'elo';
  });

  /** Bridge legacy `reportDisabled` boolean → ReportState machine for the new footer. */
  reportState = computed<ReportState>(() =>
    this.reportDisabled() ? 'cooldown' : 'idle',
  );

  /**
   * Options to gray out in body-mc for 50/50 lifeline integration.
   * Currently always empty — the legacy inline 50-50 picker handles
   * lifeline selection. Once host call sites migrate to the new pattern
   * (host computes the 2 wrong options and passes them here), the inline
   * picker can be removed.
   */
  /** Options removed by the server-side 50/50 power (Monetization v2 Phase 5)
   *  — body-mc hides them. Distinct from the legacy fiftyFiftyOptions picker. */
  removedOptions = input<string[]>([]);
  hiddenOptions = computed<string[]>(() => this.removedOptions());

  /** Top-5 "stop early & bank" button shows when 4/5 are filled and not complete. */
  top5CanBank = computed<boolean>(() => {
    const s = this.top5State();
    return !!s && !s.complete && s.filledCount === 4;
  });

  /**
   * Mode-tinted accent surfaced as `--mode-color` on the shell root.
   * Returns CSS var() expressions so ops can override the per-mode tints
   * via tokens.css (e.g. `--gq-mode-color-default: var(--color-accent)`)
   * without a code change. Hex fallbacks preserve the canvas-mock visuals
   * when the override tokens are absent — see PRODUCT.md for the planned
   * shift to iOS Blue (#007AFF) as the single brand accent.
   */
  modeColor = computed(() => {
    switch (this.mode()) {
      case 'mayhem': return 'var(--gq-mode-color-mayhem, #ff6b2b)';
      default: return 'var(--gq-mode-color-default, #ccff00)';
    }
  });

  modeBadgeLabel = computed(() => {
    switch (this.mode()) {
      case 'solo': return 'SOLO';
      case 'duel': return 'DUEL';
      case 'mayhem': return 'MAYHEM';
      case 'news': return 'NEWS';
      case '2p-local': return '2P LOCAL';
      case '2p-online': return '2P ONLINE';
      default: return 'QUIZ';
    }
  });

  difficultyClass = computed(() => {
    const diff = this.question()?.difficulty?.toUpperCase();
    if (diff === 'EASY') return 'gq__difficulty--easy';
    return 'gq__difficulty--hard';
  });

  timerPercent = computed(() => {
    const left = this.timeLeft();
    const total = this.totalTime();
    if (left === null || total <= 0) return 100;
    return (left / total) * 100;
  });

  showReportButton = computed(() => {
    if (this.hostsChrome()) return false;
    return !!this.question() && this.mode() !== 'mayhem' && this.mode() !== 'news';
  });

  // ─── METHODS ──────────────────────────────────────────────────
  // Body components emit their own local state changes; the shell forwards
  // category-specific events upward, applying minimal adapter logic where
  // the body's API differs from the shell's public output shape.

  /** body-mc's `(optionTapped)` — re-emit as `optionSelected`. */
  onOptionTapped(option: string): void {
    if (this.reveal()) return;
    this.feedback.tapLight();
    this.optionSelected.emit(option);
  }

  /** body-{classic, logo, player-id}'s `(submit)` — re-emit as `answerSubmitted`. */
  onTextSubmit(value: string): void {
    this.answerSubmitted.emit(value);
  }

  /**
   * body-guess-score's `(submit)` emits a structured ScoreAnswer
   * `{home, away}`. Backwards-compat with the existing string-based
   * `answerSubmitted`: serialize as "H-A" so call sites that haven't
   * migrated still work.
   */
  onGuessScoreSubmit(score: ScoreAnswer): void {
    this.answerSubmitted.emit(`${score.home}-${score.away}`);
  }

  /** body-top-5's `(bank)` — re-emit as `top5StopEarly`. */
  onTop5Bank(): void {
    this.top5StopEarly.emit();
  }

  /** body-hol's `(pick)` — re-emit as `holAnswered`. */
  onHolPick(direction: 'higher' | 'lower'): void {
    this.holAnswered.emit(direction);
  }

  /** body-{logo, player-id}'s `(queryChange)` — drives the suggestion filter. */
  onLogoSearchInput(value: string): void {
    this.logoSearchQuery.set(value);
    this.logoDropdownOpen.set(value.trim().length >= 2);
    this.typedAnswerChanged.emit(value);
  }

  /** body-{classic, player-id}'s `(queryChange)` — bubbles typed value only. */
  onTypedAnswerChange(value: string): void {
    this.typedAnswerChanged.emit(value);
  }

  onNextClicked(): void {
    this.transitioning.set(true);
    setTimeout(() => {
      this.logoSearchQuery.set('');
      this.logoDropdownOpen.set(false);
      this.transitioning.set(false);
      this.entering.set(true);
      this.nextClicked.emit();
      setTimeout(() => this.entering.set(false), 300);
    }, 150);
  }

  onUseLifeline(): void {
    this.lifelineUsed.emit();
  }

  onSelectFiftyFifty(option: string): void {
    this.fiftyFiftySelected.emit(option);
  }

  onReport(): void {
    this.reportClicked.emit();
  }

  onClosed(): void {
    this.closeClicked.emit();
  }
}
