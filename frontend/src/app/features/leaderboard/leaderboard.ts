import { Component, inject, signal, computed, OnInit, OnDestroy, ChangeDetectionStrategy, HostListener, viewChild, ElementRef, effect } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { RefreshService } from '../../core/refresh.service';
import {
  LeaderboardApiService,
  LeaderboardEntry,
  LogoQuizLeaderboardEntry,
  LogoQuizHardcoreLeaderboardEntry,
  DuelLeaderboardEntry,
} from '../../core/leaderboard-api.service';
import { MatIconModule } from '@angular/material/icon';
import { ErrorStateComponent } from '../../shared/error-state/error-state';
import { SoTabStripComponent, SoTab } from '../../shared/ui/so-tab-strip/so-tab-strip';
import { LbSectionComponent } from './lb-section/lb-section';
import { toRows, meToRow, type LeaderboardRow } from './leaderboard-row';
import { nextTierThreshold, getEloTier, type EloTierId } from '../../core/elo-tier';

interface LegendTier {
  readonly id: EloTierId;
  readonly label: string;
  readonly range: string;
  readonly color: string;
  readonly icon: string;
}

type LeaderboardTab = 'solo' | 'logoQuiz' | 'duel';

const LEGEND_SEEN_KEY = 'leaderboard_legend_seen';

// Keep in sync with elo-tier.ts tier definitions
const LEGEND_TIERS: readonly LegendTier[] = [
  { id: 'goat',          label: 'GOAT',          range: '2400+',       color: '#e8ff7a', icon: '🐐' },
  { id: 'ballon_dor',    label: "Ballon d'Or",   range: '2000 – 2399', color: '#eab308', icon: '🥇' },
  { id: 'starting_xi',   label: 'Starting XI',   range: '1650 – 1999', color: '#2563eb', icon: '🎽' },
  { id: 'pro',           label: 'Pro',           range: '1300 – 1649', color: '#10b981', icon: '⚽' },
  { id: 'substitute',    label: 'Substitute',    range: '1000 – 1299', color: '#94a3b8', icon: '🪑' },
  { id: 'academy',       label: 'Academy',       range: '750 – 999',   color: '#b45309', icon: '🎒' },
  { id: 'sunday_league', label: 'Sunday League', range: '500 – 749',   color: '#6b7280', icon: '🥾' },
] as const;

// Duel parent tab now exclusively shows Logo Duel (standard duel only stores
// W-L and isn't ranked — its leaderboard was removed). The id stays 'duel' to
// avoid churning the LeaderboardTab type, only the user-facing label changes.
const MODE_TABS: SoTab[] = [
  { id: 'solo',     label: 'Solo',      color: '#10b981' },
  { id: 'logoQuiz', label: 'Logo',      color: '#a855f7' },
  { id: 'duel',     label: 'Logo Duel', color: '#a855f7' },
];

@Component({
  selector: 'app-leaderboard',
  standalone: true,
  imports: [
    RouterLink,
    MatIconModule,
    ErrorStateComponent,
    SoTabStripComponent,
    LbSectionComponent,
  ],
  templateUrl: './leaderboard.html',
  styleUrl: './leaderboard.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LeaderboardComponent implements OnInit, OnDestroy {
  private leaderboardApi = inject(LeaderboardApiService);
  private shellUi = inject(ShellUiService);
  private refreshSvc = inject(RefreshService);
  auth = inject(AuthService);
  lang = inject(LanguageService);

  // Raw API data (stays as signals because the API returns tagged entries and we need per-tab "me" rows).
  // Hardcore Logo Quiz signals are kept dormant — the UI doesn't bind them
  // anymore (mode is unranked/casual), but the load() call still hydrates them
  // so re-enabling the leaderboard is a template-only change. The backend
  // continues to compute hardcore ELO regardless.
  private soloEntries              = signal<LeaderboardEntry[]>([]);
  private logoQuizEntries          = signal<LogoQuizLeaderboardEntry[]>([]);
  private logoQuizHardcoreEntries  = signal<LogoQuizHardcoreLeaderboardEntry[]>([]);
  private logoDuelEntries          = signal<DuelLeaderboardEntry[]>([]);

  private soloMeEntry              = signal<(LeaderboardEntry & { rank: number }) | null>(null);
  private logoQuizMeEntry          = signal<(LogoQuizLeaderboardEntry & { rank: number }) | null>(null);
  private logoQuizHardcoreMeEntry  = signal<(LogoQuizHardcoreLeaderboardEntry & { rank: number }) | null>(null);
  private logoDuelMeEntry          = signal<(DuelLeaderboardEntry & { rank: number }) | null>(null);

  private currentUserId = computed(() => this.auth.user()?.id ?? null);

  // Normalized rows, derived once per entries update.
  soloRows             = computed<LeaderboardRow[]>(() => toRows.solo(this.soloEntries(), this.currentUserId()));
  logoQuizRows         = computed<LeaderboardRow[]>(() => toRows.logoQuiz(this.logoQuizEntries(), this.currentUserId()));
  logoQuizHardcoreRows = computed<LeaderboardRow[]>(() => toRows.logoQuizHardcore(this.logoQuizHardcoreEntries(), this.currentUserId()));
  logoDuelRows         = computed<LeaderboardRow[]>(() => toRows.duel(this.logoDuelEntries(), this.currentUserId()));

  soloMeRow             = computed<LeaderboardRow | null>(() => meToRow.solo(this.soloMeEntry(), this.currentUserId()));
  logoQuizMeRow         = computed<LeaderboardRow | null>(() => meToRow.logoQuiz(this.logoQuizMeEntry(), this.currentUserId()));
  logoQuizHardcoreMeRow = computed<LeaderboardRow | null>(() => meToRow.logoQuizHardcore(this.logoQuizHardcoreMeEntry(), this.currentUserId()));
  logoDuelMeRow         = computed<LeaderboardRow | null>(() => meToRow.duel(this.logoDuelMeEntry(), this.currentUserId()));

  // Your-ranks strip visibility (any displayed mode ranked).
  hasAnyMyRank = computed(() =>
    !!(this.soloMeRow() || this.logoQuizMeRow() || this.logoDuelMeRow())
  );

  loading = signal(false);
  error = signal<string | null>(null);
  activeTab = signal<LeaderboardTab>('solo');
  showLegend = signal(false);

  // Native <dialog> reference — calling showModal() promotes the dialog into
  // the browser's top layer, which renders above ALL stacking contexts. This
  // sidesteps the .shell-main stacking context (created by view-transition-name)
  // that otherwise traps the overlay below the top-nav and bottom-nav.
  private legendDialog = viewChild<ElementRef<HTMLDialogElement>>('legendDialog');

  constructor() {
    effect(() => {
      const dlg = this.legendDialog()?.nativeElement;
      if (!dlg) return;
      const open = this.showLegend();
      if (open && !dlg.open) {
        dlg.showModal();
        // Centre the user's tier row after the cascade-in finishes so the
        // "you are here" marker is the first thing they see, not buried
        // halfway down the list.
        setTimeout(() => {
          const row = dlg.querySelector<HTMLElement>('.legend-tier-row[data-current="true"]');
          row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }, 280);
      } else if (!open && dlg.open) {
        dlg.close();
      }
    });
  }

  readonly legendTiers = LEGEND_TIERS;

  // Personalised footer status — uses solo ELO since that's the canonical
  // ranked mode. Returns null for logged-out users so we can fall back to a
  // generic line in the template.
  readonly currentUserTierId = computed<EloTierId | null>(() => this.soloMeRow()?.tier ?? null);
  readonly currentUserStatus = computed<{ elo: number; toNext: number | null; nextTierLabel: string | null } | null>(() => {
    const me = this.soloMeRow();
    if (!me) return null;
    const next = nextTierThreshold(me.score);
    if (next === null) {
      return { elo: me.score, toNext: null, nextTierLabel: null };
    }
    return { elo: me.score, toNext: next - me.score, nextTierLabel: getEloTier(next).label };
  });
  readonly modeTabs = MODE_TABS;

  openLegend(): void {
    this.showLegend.set(true);
  }

  closeLegend(): void {
    this.showLegend.set(false);
    try { localStorage.setItem(LEGEND_SEEN_KEY, 'true'); } catch { /* quota/security errors */ }
  }

  // Backdrop click: native <dialog> click events bubble from inner content too,
  // so we only close when the click target is the dialog element itself
  // (i.e., the ::backdrop area outside the legend card).
  onLegendBackdropClick(event: MouseEvent): void {
    if (event.target === this.legendDialog()?.nativeElement) {
      this.closeLegend();
    }
  }

  // Esc fires the native 'cancel' event; preventDefault stops the dialog
  // from closing imperatively so our signal-driven effect stays in charge.
  onLegendDialogCancel(event: Event): void {
    event.preventDefault();
    this.closeLegend();
  }

  // Sync signal back to false if the dialog was closed by any other means
  // (e.g., the form-method=dialog button or programmatic close).
  onLegendDialogClose(): void {
    if (this.showLegend()) {
      this.showLegend.set(false);
    }
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscapeKey(event: Event): void {
    if (this.showLegend()) {
      event.stopPropagation();
      this.closeLegend();
    }
  }

  ngOnInit(): void {
    this.shellUi.showTopNavBar.set(true);
    // Silent refresh — re-fetch in the background without re-rendering the
    // skeleton state. PTR is for "freshen the data," not "show me the
    // initial-load experience again."
    this.refreshSvc.register(() => this.load(true));
    this.load().then(() => {
      if (this.error() === null) {
        try {
          if (!localStorage.getItem(LEGEND_SEEN_KEY)) {
            this.showLegend.set(true);
          }
        } catch { /* localStorage unavailable */ }
      }
    });
  }

  ngOnDestroy(): void {
    this.shellUi.showTopNavBar.set(false);
    this.refreshSvc.unregister();
  }

  private static readonly VALID_TABS: ReadonlyArray<LeaderboardTab> = ['solo', 'logoQuiz', 'duel'];

  setActiveTab(tab: string): void {
    if (LeaderboardComponent.VALID_TABS.includes(tab as LeaderboardTab)) {
      this.activeTab.set(tab as LeaderboardTab);
    }
  }

  async load(silent = false): Promise<void> {
    if (!silent) this.loading.set(true);
    this.error.set(null);
    try {
      await this.auth.sessionReady;
      const isLoggedIn = this.auth.isLoggedIn();
      const emptyMe = { soloMe: null, blitzMe: null, logoQuizMe: null, logoQuizHardcoreMe: null, duelMe: null, logoDuelMe: null };
      const [leaderboardRes, meRes] = await Promise.all([
        firstValueFrom(this.leaderboardApi.getLeaderboard()),
        isLoggedIn
          ? firstValueFrom(this.leaderboardApi.getMyLeaderboardEntries()).catch(() => emptyMe)
          : Promise.resolve(emptyMe),
      ]);
      this.soloEntries.set(leaderboardRes.solo ?? []);
      this.logoQuizEntries.set(leaderboardRes.logoQuiz ?? []);
      // Hardcore entries hydrated but not displayed — see signal comment above.
      this.logoQuizHardcoreEntries.set(leaderboardRes.logoQuizHardcore ?? []);
      this.logoDuelEntries.set(leaderboardRes.logoDuel ?? []);
      this.soloMeEntry.set(meRes.soloMe ?? null);
      this.logoQuizMeEntry.set(meRes.logoQuizMe ?? null);
      this.logoQuizHardcoreMeEntry.set(meRes.logoQuizHardcoreMe ?? null);
      this.logoDuelMeEntry.set(meRes.logoDuelMe ?? null);
    } catch {
      this.error.set(this.lang.t().lbLoadFailed);
    } finally {
      if (!silent) this.loading.set(false);
    }
  }
}
