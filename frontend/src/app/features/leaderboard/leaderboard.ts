import { Component, inject, signal, computed, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { LanguageService } from '../../core/language.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { RefreshService } from '../../core/refresh.service';
import {
  LeaderboardApiService,
  LeaderboardEntry,
  SoloWeeklyLeaderboardEntry,
  LogoQuizLeaderboardEntry,
  LogoQuizHardcoreLeaderboardEntry,
  DuelLeaderboardEntry,
} from '../../core/leaderboard-api.service';
import { LbSectionComponent } from './lb-section/lb-section';
import { toRows, meToRow, type LeaderboardRow } from './leaderboard-row';
import { getEloTier, getTierMeta, nextTierThreshold, tierProgress, type EloTierId } from '../../core/elo-tier';

/**
 * Board tab — two-level nav over six boards (2026-08 redesign, per the
 * "Board Tab" claude-design contract):
 *
 *   Solo      → Normal (weekly Score, resets UTC Monday) | Hardcore (all-time ELO)
 *   Logo Quiz → Solo | Hardcore (all-time ELO)           | Duel (win %)
 *   Duel      → trivia duels (win %, no sub-modes)
 *
 * plus the detached Pyramid tab (tier ladder — replaces the old legend modal).
 * The sticky me-bar is the single home for personal rank; the old "Your
 * Rankings" strip and the me-row-below-separator are gone.
 */
type BoardCategory = 'solo' | 'logo' | 'duel' | 'pyramid';
type SoloSub = 'normal' | 'hardcore';
type LogoSub = 'solo' | 'hardcore' | 'duel';
type BoardKey = 'soloNormal' | 'soloHC' | 'logoSolo' | 'logoHC' | 'logoDuel' | 'duelTrivia';

interface CatTab {
  readonly id: Exclude<BoardCategory, 'pyramid'>;
  readonly label: string;
  readonly color: string;
}

interface SubPill {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
}

interface EmptyConfig {
  readonly icon: string;
  readonly title: string;
  readonly ctaLabel: string;
  readonly ctaLink: string;
}

interface PyramidTierView {
  readonly id: EloTierId;
  readonly label: string;
  readonly icon: string;
  readonly color: string;
  readonly range: string;
  readonly bg: string;
  readonly ring: string;
  readonly iconBg: string;
  readonly iconRing: string;
  readonly isYou: boolean;
  readonly delay: string;
}

const CAT_TABS: readonly CatTab[] = [
  { id: 'solo', label: 'Solo', color: '#10b981' },
  { id: 'logo', label: 'Logo Quiz', color: '#a855f7' },
  { id: 'duel', label: 'Duel', color: '#007AFF' },
];

// Displayed high → low on the Pyramid tab. Visual metadata comes from
// elo-tier.ts (single source of truth); only the range strings live here.
const TIER_ORDER: readonly EloTierId[] = [
  'goat', 'ballon_dor', 'starting_xi', 'pro', 'substitute', 'academy', 'sunday_league',
];
const TIER_RANGES: Record<EloTierId, string> = {
  goat: '2400+',
  ballon_dor: '2000–2399',
  starting_xi: '1650–1999',
  pro: '1300–1649',
  substitute: '1000–1299',
  academy: '750–999',
  sunday_league: '500–749',
};

// Board key → the /api/leaderboard payload key its rows come from.
const BOARD_PAYLOAD_KEY: Record<BoardKey, string> = {
  soloNormal: 'soloWeekly',
  soloHC: 'solo',
  logoSolo: 'logoQuiz',
  logoHC: 'logoQuizHardcore',
  logoDuel: 'logoDuel',
  duelTrivia: 'duel',
};

const hexA = (hex: string, alpha: number): string =>
  hex + Math.round(alpha * 255).toString(16).padStart(2, '0');

const fmt = (n: number): string => n.toLocaleString('en-US');

@Component({
  selector: 'app-leaderboard',
  standalone: true,
  imports: [RouterLink, LbSectionComponent],
  templateUrl: './leaderboard.html',
  styleUrl: './leaderboard.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LeaderboardComponent implements OnInit, OnDestroy {
  private leaderboardApi = inject(LeaderboardApiService);
  private shellUi = inject(ShellUiService);
  private refreshSvc = inject(RefreshService);
  private authModal = inject(AuthModalService);
  auth = inject(AuthService);
  lang = inject(LanguageService);

  // Raw API data (blitz stays in the payload for legacy clients but is never
  // displayed here).
  private soloEntries       = signal<LeaderboardEntry[]>([]);
  private soloWeeklyEntries = signal<SoloWeeklyLeaderboardEntry[]>([]);
  private logoQuizEntries   = signal<LogoQuizLeaderboardEntry[]>([]);
  private logoHCEntries     = signal<LogoQuizHardcoreLeaderboardEntry[]>([]);
  private logoDuelEntries   = signal<DuelLeaderboardEntry[]>([]);
  private duelEntries       = signal<DuelLeaderboardEntry[]>([]);

  private soloMeEntry       = signal<(LeaderboardEntry & { rank: number }) | null>(null);
  private soloWeeklyMeEntry = signal<(SoloWeeklyLeaderboardEntry & { rank: number }) | null>(null);
  private logoQuizMeEntry   = signal<(LogoQuizLeaderboardEntry & { rank: number }) | null>(null);
  private logoHCMeEntry     = signal<(LogoQuizHardcoreLeaderboardEntry & { rank: number }) | null>(null);
  private logoDuelMeEntry   = signal<(DuelLeaderboardEntry & { rank: number }) | null>(null);
  private duelMeEntry       = signal<(DuelLeaderboardEntry & { rank: number }) | null>(null);

  private soloWeeklyResetsAt = signal<string | null>(null);
  // Boards the backend marked as failed — their arrays are placeholders, so
  // render a per-board error instead of a confident empty board.
  private failedBoards = signal<string[]>([]);

  private currentUserId = computed(() => this.auth.user()?.id ?? null);

  // Normalized rows, derived once per entries update.
  private soloHCRows     = computed(() => toRows.solo(this.soloEntries(), this.currentUserId()));
  private soloWeeklyRows = computed(() => toRows.soloWeekly(this.soloWeeklyEntries(), this.currentUserId()));
  private logoSoloRows   = computed(() => toRows.logoQuiz(this.logoQuizEntries(), this.currentUserId()));
  private logoHCRows     = computed(() => toRows.logoQuizHardcore(this.logoHCEntries(), this.currentUserId()));
  private logoDuelRows   = computed(() => toRows.duel(this.logoDuelEntries(), this.currentUserId()));
  private duelRows       = computed(() => toRows.duel(this.duelEntries(), this.currentUserId()));

  private soloHCMeRow     = computed(() => meToRow.solo(this.soloMeEntry(), this.currentUserId()));
  private soloWeeklyMeRow = computed(() => meToRow.soloWeekly(this.soloWeeklyMeEntry(), this.currentUserId()));
  private logoSoloMeRow   = computed(() => meToRow.logoQuiz(this.logoQuizMeEntry(), this.currentUserId()));
  private logoHCMeRow     = computed(() => meToRow.logoQuizHardcore(this.logoHCMeEntry(), this.currentUserId()));
  private logoDuelMeRow   = computed(() => meToRow.duel(this.logoDuelMeEntry(), this.currentUserId()));
  private duelMeRow       = computed(() => meToRow.duel(this.duelMeEntry(), this.currentUserId()));

  loading  = signal(false);
  error    = signal<string | null>(null);
  category = signal<BoardCategory>('solo');
  soloSub  = signal<SoloSub>('normal');
  logoSub  = signal<LogoSub>('solo');

  readonly catTabs = CAT_TABS;

  boardKey = computed<BoardKey | null>(() => {
    switch (this.category()) {
      case 'pyramid': return null;
      case 'solo': return this.soloSub() === 'hardcore' ? 'soloHC' : 'soloNormal';
      case 'logo':
        return this.logoSub() === 'hardcore' ? 'logoHC'
          : this.logoSub() === 'duel' ? 'logoDuel'
          : 'logoSolo';
      case 'duel': return 'duelTrivia';
    }
  });

  catColor = computed(() => CAT_TABS.find(t => t.id === this.category())?.color ?? CAT_TABS[0].color);

  subTabs = computed<SubPill[]>(() => {
    const t = this.lang.t();
    switch (this.category()) {
      case 'solo':
        return [
          { id: 'normal', label: t.lbSubNormal, active: this.soloSub() === 'normal' },
          { id: 'hardcore', label: t.lbSubHardcore, active: this.soloSub() === 'hardcore' },
        ];
      case 'logo':
        return [
          { id: 'solo', label: t.lbSubSolo, active: this.logoSub() === 'solo' },
          { id: 'hardcore', label: t.lbSubHardcore, active: this.logoSub() === 'hardcore' },
          { id: 'duel', label: t.lbSubDuel, active: this.logoSub() === 'duel' },
        ];
      default:
        return [];
    }
  });

  activeRows = computed<LeaderboardRow[]>(() => {
    switch (this.boardKey()) {
      case 'soloNormal': return this.soloWeeklyRows();
      case 'soloHC':     return this.soloHCRows();
      case 'logoSolo':   return this.logoSoloRows();
      case 'logoHC':     return this.logoHCRows();
      case 'logoDuel':   return this.logoDuelRows();
      case 'duelTrivia': return this.duelRows();
      default:           return [];
    }
  });

  activeMeRow = computed<LeaderboardRow | null>(() => {
    switch (this.boardKey()) {
      case 'soloNormal': return this.soloWeeklyMeRow();
      case 'soloHC':     return this.soloHCMeRow();
      case 'logoSolo':   return this.logoSoloMeRow();
      case 'logoHC':     return this.logoHCMeRow();
      case 'logoDuel':   return this.logoDuelMeRow();
      case 'duelTrivia': return this.duelMeRow();
      default:           return null;
    }
  });

  activeBoardFailed = computed(() => {
    const key = this.boardKey();
    return key !== null && this.failedBoards().includes(BOARD_PAYLOAD_KEY[key]);
  });

  showSkeleton = computed(() => this.boardKey() !== null && this.loading() && this.activeRows().length === 0);
  showBoard    = computed(() => this.boardKey() !== null && !this.error() && !this.activeBoardFailed() && !this.showSkeleton());
  showBoardError = computed(() => (!!this.error() || this.activeBoardFailed()) && !this.loading());
  showSignin   = computed(() => !this.auth.isLoggedIn() && this.boardKey() !== null && !this.loading() && !this.error());
  // Sparse boards are the launch reality — render them as full boards + nudge.
  showInvite   = computed(() => this.showBoard() && this.activeRows().length < 5);

  // The me-bar is the single home for personal rank — shown only when the
  // user is ranked but not visible in the list ("outside-only").
  showMeBar = computed(() => {
    if (!this.showBoard()) return false;
    const me = this.activeMeRow();
    return !!me && !this.activeRows().some(r => r.isMe);
  });

  meBarKind = computed<'elo' | 'pts' | 'ratio'>(() => {
    switch (this.boardKey()) {
      case 'soloNormal': return 'pts';
      case 'logoDuel':
      case 'duelTrivia': return 'ratio';
      default:           return 'elo';
    }
  });

  meBarPct = computed(() => {
    const me = this.activeMeRow();
    return me ? tierProgress(me.score) : 0;
  });

  meBarNextText = computed(() => {
    const me = this.activeMeRow();
    if (!me) return '';
    const next = nextTierThreshold(me.score);
    return next === null
      ? this.lang.t().lbPyramidTop
      : `${fmt(next - me.score)} from ${getEloTier(next).label}`;
  });

  meBarMeta = computed(() => {
    const me = this.activeMeRow();
    if (!me) return '';
    return this.meBarKind() === 'pts'
      ? `This week — ${this.weeklyResetText()}`
      : `${me.meta} — all-time`;
  });

  boardNote = computed<{ icon: string; text: string } | null>(() => {
    const key = this.boardKey();
    if (!key || this.error() || this.activeBoardFailed()) return null;
    const t = this.lang.t();
    if (key === 'soloNormal') return { icon: 'update', text: `${t.lbNoteWeekly} ${this.weeklyResetText()}` };
    if (key === 'logoDuel' || key === 'duelTrivia') return { icon: 'all_inclusive', text: t.lbNoteAllTime };
    return { icon: 'all_inclusive', text: t.lbNoteAllTimeElo };
  });

  weeklyResetText = computed<string>(() => {
    const iso = this.soloWeeklyResetsAt();
    if (!iso) return 'resets Monday 00:00 UTC';
    const ms = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return 'resets soon';
    const d = Math.floor(ms / 86_400_000);
    const h = Math.floor((ms % 86_400_000) / 3_600_000);
    if (d > 0) return `resets in ${d}d ${h}h`;
    const m = Math.floor((ms % 3_600_000) / 60_000);
    return h > 0 ? `resets in ${h}h ${m}m` : `resets in ${Math.max(1, m)}m`;
  });

  emptyConfig = computed<EmptyConfig>(() => {
    const t = this.lang.t();
    switch (this.boardKey()) {
      case 'soloNormal': return { icon: 'trophy', title: t.lbEmptyWeeklyTitle, ctaLabel: t.lbEmptyWeeklyCta, ctaLink: '/solo' };
      case 'soloHC':     return { icon: 'skull', title: t.lbEmptyHardcoreTitle, ctaLabel: t.lbEmptyHardcoreCta, ctaLink: '/solo' };
      case 'logoSolo':   return { icon: 'extension', title: t.lbEmptyLogoTitle, ctaLabel: t.lbEmptyLogoCta, ctaLink: '/logo-quiz' };
      case 'logoHC':     return { icon: 'skull', title: t.lbEmptyHardcoreTitle, ctaLabel: t.lbEmptyHardcoreCta, ctaLink: '/logo-quiz' };
      case 'logoDuel':   return { icon: 'swords', title: t.lbEmptyLogoDuelTitle, ctaLabel: t.lbEmptyDuelCta, ctaLink: '/logo-quiz' };
      default:           return { icon: 'swords', title: t.lbEmptyDuelTitle, ctaLabel: t.lbEmptyDuelCta, ctaLink: '/duel' };
    }
  });

  // ---- Pyramid tab ----------------------------------------------------------

  // Which ELO drives the YOU marker when a user is ranked on several ELO
  // boards is an open product call — highest is the current interpretation.
  private myBestElo = computed<number | null>(() => {
    const values = [this.soloHCMeRow(), this.logoSoloMeRow(), this.logoHCMeRow()]
      .map(r => r?.score)
      .filter((v): v is number => typeof v === 'number');
    return values.length ? Math.max(...values) : null;
  });

  private myTierId = computed<EloTierId | null>(() => {
    const elo = this.myBestElo();
    return elo === null ? null : getEloTier(elo).tier;
  });

  pyramidTiers = computed<PyramidTierView[]>(() =>
    TIER_ORDER.map((id, i) => {
      const meta = getTierMeta(id);
      const isYou = id === this.myTierId();
      return {
        id,
        label: meta.label,
        icon: meta.icon,
        color: meta.color,
        range: TIER_RANGES[id],
        bg: hexA(meta.color, isYou ? 0.14 : 0.06),
        ring: hexA(meta.color, isYou ? 0.45 : 0.15),
        iconBg: hexA(meta.color, 0.22),
        iconRing: hexA(meta.color, 0.35),
        isYou,
        delay: `${60 + i * 30}ms`,
      };
    }),
  );

  pyramidPct = computed(() => {
    const elo = this.myBestElo();
    return elo === null ? 0 : tierProgress(elo);
  });

  pyramidNextText = computed(() => {
    const elo = this.myBestElo();
    if (elo === null) return '';
    const next = nextTierThreshold(elo);
    return next === null
      ? this.lang.t().lbPyramidTop
      : `${fmt(next - elo)} from ${getEloTier(next).label}`;
  });

  pyramidFooter = computed(() => {
    const t = this.lang.t();
    const elo = this.myBestElo();
    if (elo === null) return t.lbPyramidStart;
    const next = nextTierThreshold(elo);
    return next === null
      ? `${fmt(elo)} ELO · GOAT — top of the pyramid`
      : `${fmt(elo)} ELO · ${fmt(next - elo)} from ${getEloTier(next).label}`;
  });

  // ---- Actions --------------------------------------------------------------

  setCategory(id: BoardCategory): void {
    this.category.set(id);
  }

  setSub(id: string): void {
    if (this.category() === 'solo') this.soloSub.set(id as SoloSub);
    else if (this.category() === 'logo') this.logoSub.set(id as LogoSub);
  }

  openAuth(): void {
    this.authModal.open('default');
  }

  ngOnInit(): void {
    this.shellUi.showTopNavBar.set(true);
    // Silent refresh — re-fetch in the background without re-rendering the
    // skeleton state. PTR is for "freshen the data," not "show me the
    // initial-load experience again."
    this.refreshSvc.register(() => this.load(true));
    this.load();
  }

  ngOnDestroy(): void {
    this.shellUi.showTopNavBar.set(false);
    this.refreshSvc.unregister();
  }

  async load(silent = false): Promise<void> {
    if (!silent) this.loading.set(true);
    this.error.set(null);
    try {
      await this.auth.sessionReady;
      const isLoggedIn = this.auth.isLoggedIn();
      const emptyMe = {
        soloMe: null, soloWeeklyMe: null, blitzMe: null, logoQuizMe: null,
        logoQuizHardcoreMe: null, duelMe: null, logoDuelMe: null,
      };
      const [leaderboardRes, meRes] = await Promise.all([
        firstValueFrom(this.leaderboardApi.getLeaderboard()),
        isLoggedIn
          ? firstValueFrom(this.leaderboardApi.getMyLeaderboardEntries()).catch(() => emptyMe)
          : Promise.resolve(emptyMe),
      ]);
      this.soloEntries.set(leaderboardRes.solo ?? []);
      this.soloWeeklyEntries.set(leaderboardRes.soloWeekly ?? []);
      this.logoQuizEntries.set(leaderboardRes.logoQuiz ?? []);
      this.logoHCEntries.set(leaderboardRes.logoQuizHardcore ?? []);
      this.logoDuelEntries.set(leaderboardRes.logoDuel ?? []);
      this.duelEntries.set(leaderboardRes.duel ?? []);
      this.soloWeeklyResetsAt.set(leaderboardRes.soloWeeklyResetsAt ?? null);
      this.failedBoards.set(leaderboardRes.failedBoards ?? []);
      this.soloMeEntry.set(meRes.soloMe ?? null);
      this.soloWeeklyMeEntry.set(meRes.soloWeeklyMe ?? null);
      this.logoQuizMeEntry.set(meRes.logoQuizMe ?? null);
      this.logoHCMeEntry.set(meRes.logoQuizHardcoreMe ?? null);
      this.logoDuelMeEntry.set(meRes.logoDuelMe ?? null);
      this.duelMeEntry.set(meRes.duelMe ?? null);
    } catch {
      this.error.set(this.lang.t().lbLoadFailed);
    } finally {
      if (!silent) this.loading.set(false);
    }
  }
}
