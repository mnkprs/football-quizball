import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { of } from 'rxjs';
import { signal, computed } from '@angular/core';
import { DuelLobbyComponent } from './duel-lobby';
import { DuelApiService } from './duel-api.service';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { LeaderboardApiService } from '../../core/leaderboard-api.service';
import { MatchHistoryApiService } from '../../core/match-history-api.service';
import { ProService } from '../../core/pro.service';
import { DuelQuotaService } from '../../core/duel-quota.service';
import { AdService } from '../../core/ad.service';
import { ProfileStore } from '../../core/profile-store.service';
import { AnalyticsService } from '../../core/analytics.service';
import type { MatchHistoryEntry } from '../../core/match-history-api.service';

const USER_ID = 'user-1';

function makeMatch(partial: Partial<MatchHistoryEntry> & { match_mode: string; winner_id: string | null }): MatchHistoryEntry {
  return {
    id: partial.id ?? 'm-' + Math.random(),
    player1_id: partial.player1_id ?? USER_ID,
    player2_id: partial.player2_id ?? 'user-2',
    player1_username: 'me',
    player2_username: 'them',
    winner_id: partial.winner_id,
    player1_score: 5,
    player2_score: 3,
    match_mode: partial.match_mode,
    played_at: new Date().toISOString(),
    game_ref_id: null,
    game_ref_type: null,
  };
}

function setupLobby(opts: { modeParam: 'logo' | null; history: MatchHistoryEntry[]; duelMe: any; logoDuelMe: any }) {
  TestBed.configureTestingModule({
    imports: [DuelLobbyComponent],
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: (k: string) => k === 'mode' ? opts.modeParam : null } } } },
      { provide: DuelApiService, useValue: { listMyGames: () => of([]), purchaseBonus: () => of({ success: true, remaining_points: 0 }) } },
      { provide: AuthService, useValue: { user: () => ({ id: USER_ID }), isLoggedIn: () => true } },
      { provide: LanguageService, useValue: { t: () => ({}) } },
      { provide: LeaderboardApiService, useValue: { getMyLeaderboardEntries: () => of({ soloMe: null, blitzMe: null, logoQuizMe: null, logoQuizHardcoreMe: null, duelMe: opts.duelMe, logoDuelMe: opts.logoDuelMe }) } },
      { provide: MatchHistoryApiService, useValue: { getHistory: () => of(opts.history) } },
      {
        provide: ProService,
        useValue: {
          ensureLoaded: () => Promise.resolve(),
          refreshStatus: () => Promise.resolve(),
        },
      },
      {
        provide: ProfileStore,
        useValue: {
          stepOvrPoints: signal(0),
          awaitPointsIncrease: () => Promise.resolve(true),
          refresh: () => Promise.resolve(),
        },
      },
      {
        provide: DuelQuotaService,
        useValue: {
          // Default 1 (has a duel) → playButtonState resolves to 'play', the
          // current behaviour these tests assume.
          dailyDuelsRemaining: signal(1),
          isDuelQueueBlocked: signal(false),
          duelQueueRetryLabel: computed(() => null),
          applyDuelQueueBlockFromError: () => false,
        },
      },
      {
        provide: AdService,
        useValue: {
          warmRewardedAd: () => Promise.resolve(),
          isRewardedReady: () => false,
          showRewardedAd: () => Promise.resolve(false),
        },
      },
      { provide: AnalyticsService, useValue: { track: () => {} } },
    ],
  });
  const fixture: ComponentFixture<DuelLobbyComponent> = TestBed.createComponent(DuelLobbyComponent);
  return { fixture, component: fixture.componentInstance };
}

describe('DuelLobbyComponent', () => {
  describe('loadWinStats filters by current mode', () => {
    const history = [
      makeMatch({ match_mode: 'duel', winner_id: USER_ID }),
      makeMatch({ match_mode: 'duel', winner_id: USER_ID }),
      makeMatch({ match_mode: 'duel', winner_id: 'user-2' }),
      makeMatch({ match_mode: 'logo_duel', winner_id: USER_ID }),
      makeMatch({ match_mode: 'logo_duel', winner_id: USER_ID }),
      makeMatch({ match_mode: 'logo_duel', winner_id: USER_ID }),
      makeMatch({ match_mode: 'battle_royale', winner_id: USER_ID }),
      makeMatch({ match_mode: 'online', winner_id: USER_ID }),
    ];

    it('standard lobby (no ?mode=logo) counts only match_mode === "duel"', async () => {
      const { fixture, component } = setupLobby({ modeParam: null, history, duelMe: null, logoDuelMe: null });
      fixture.detectChanges(); // fires ngOnInit
      await fixture.whenStable();
      expect(component.wins()).toBe(2);
      expect(component.losses()).toBe(1);
      expect(component.draws()).toBe(0);
    });

    it('logo lobby (?mode=logo) counts only match_mode === "logo_duel"', async () => {
      const { fixture, component } = setupLobby({ modeParam: 'logo', history, duelMe: null, logoDuelMe: null });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.wins()).toBe(3);
      expect(component.losses()).toBe(0);
      expect(component.draws()).toBe(0);
    });

    // Tests above already prove mode isolation: standard lobby only counts
    // match_mode==='duel' (2+1=3 games out of 8 in history), logo lobby only
    // counts match_mode==='logo_duel' (3 games). Unrelated modes (BR, online)
    // are excluded in both cases by construction.
  });

  describe('loadRank reads the right leaderboard entry', () => {
    it('standard lobby reads duelMe.rank', async () => {
      const { fixture, component } = setupLobby({
        modeParam: null,
        history: [],
        duelMe: { rank: 7, wins: 10, losses: 3, games_played: 13, user_id: USER_ID, username: 'me' },
        logoDuelMe: { rank: 99, wins: 1, losses: 0, games_played: 1, user_id: USER_ID, username: 'me' },
      });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.myRank()).toBe(7);
    });

    it('logo lobby reads logoDuelMe.rank', async () => {
      const { fixture, component } = setupLobby({
        modeParam: 'logo',
        history: [],
        duelMe: { rank: 7, wins: 10, losses: 3, games_played: 13, user_id: USER_ID, username: 'me' },
        logoDuelMe: { rank: 3, wins: 5, losses: 1, games_played: 6, user_id: USER_ID, username: 'me' },
      });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.myRank()).toBe(3);
    });

    it('null when no leaderboard entry exists for current mode', async () => {
      const { fixture, component } = setupLobby({ modeParam: 'logo', history: [], duelMe: null, logoDuelMe: null });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.myRank()).toBeNull();
    });
  });

  // --- Rewarded "+1 duel" play-button state machine -----------------------
  describe('playButtonState', () => {
    /** Build a lobby with controllable quota / ad-readiness / auth. */
    function setupButton(opts: {
      remaining: number;
      isLoggedIn?: boolean;
      rewardedReady?: boolean;
      isPro?: boolean;
      points?: number;
    }) {
      const remaining = signal(opts.remaining);
      const adStub = {
        warmRewardedAd: () => Promise.resolve(),
        isRewardedReady: () => opts.rewardedReady ?? false,
        showRewardedAd: vi.fn().mockResolvedValue(true),
      };
      TestBed.configureTestingModule({
        imports: [DuelLobbyComponent],
        providers: [
          provideRouter([]),
          { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
          { provide: DuelApiService, useValue: { listMyGames: () => of([]), purchaseBonus: vi.fn().mockReturnValue(of({ success: true, remaining_points: 0 })) } },
          { provide: AuthService, useValue: { user: () => ({ id: USER_ID }), isLoggedIn: () => opts.isLoggedIn ?? true } },
          { provide: LanguageService, useValue: { t: () => ({}) } },
          { provide: LeaderboardApiService, useValue: { getMyLeaderboardEntries: () => of({ duelMe: null, logoDuelMe: null }) } },
          { provide: MatchHistoryApiService, useValue: { getHistory: () => of([]) } },
          { provide: ProService, useValue: { ensureLoaded: () => Promise.resolve(), refreshStatus: () => Promise.resolve(), isPro: signal(opts.isPro ?? false) } },
          {
            provide: ProfileStore,
            useValue: {
              stepOvrPoints: signal(opts.points ?? 0),
              awaitPointsIncrease: vi.fn().mockResolvedValue(true),
              refresh: () => Promise.resolve(),
            },
          },
          {
            provide: DuelQuotaService,
            useValue: {
              dailyDuelsRemaining: remaining,
              isDuelQueueBlocked: signal(false),
              duelQueueRetryLabel: computed(() => null),
              applyDuelQueueBlockFromError: () => false,
            },
          },
          { provide: AdService, useValue: adStub },
          { provide: AnalyticsService, useValue: { track: () => {} } },
        ],
      });
      const fixture: ComponentFixture<DuelLobbyComponent> = TestBed.createComponent(DuelLobbyComponent);
      return { fixture, component: fixture.componentInstance, remaining, adStub };
    }

    it("shows PLAY when the user has duels remaining (after quota loads)", async () => {
      const { fixture, component } = setupButton({ remaining: 1 });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.playButtonState()).toBe('play');
    });

    it("shows PLAY for a Pro user even at remaining=-1 (unlimited)", async () => {
      const { fixture, component } = setupButton({ remaining: -1, isPro: true });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.playButtonState()).toBe('play');
    });

    it("shows 'watch-ad' at 0 duels when a rewarded ad is ready", async () => {
      const { fixture, component } = setupButton({ remaining: 0, rewardedReady: true });
      fixture.detectChanges();
      await fixture.whenStable();
      // ensureLoaded().then(maybeWarmRewarded) adds extra microtask hops (the
      // awaited warmRewardedAd) before rewardedReady is set — flush them.
      await new Promise((r) => setTimeout(r, 0));
      expect(component.playButtonState()).toBe('watch-ad');
    });

    it("shows 'exhausted' at 0 duels once the probe finds no ad available", async () => {
      const { fixture, component } = setupButton({ remaining: 0, rewardedReady: false });
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((r) => setTimeout(r, 0)); // let the readiness probe resolve
      expect(component.rewardedProbed()).toBe(true);
      expect(component.playButtonState()).toBe('exhausted');
    });

    it("shows 'checking' (not 'exhausted') at 0 duels while the ad probe is in flight", async () => {
      // A slow warmRewardedAd keeps rewardedProbed=false → button must show the
      // neutral 'checking' state, NOT flash 'come back tomorrow'.
      const remaining = signal(0);
      let resolveWarm!: () => void;
      const adStub = {
        warmRewardedAd: () => new Promise<void>((r) => { resolveWarm = r; }),
        isRewardedReady: () => false,
        showRewardedAd: vi.fn().mockResolvedValue(true),
      };
      TestBed.configureTestingModule({
        imports: [DuelLobbyComponent],
        providers: [
          provideRouter([]),
          { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
          { provide: DuelApiService, useValue: { listMyGames: () => of([]), purchaseBonus: () => of({ success: true, remaining_points: 0 }) } },
          { provide: AuthService, useValue: { user: () => ({ id: USER_ID }), isLoggedIn: () => true } },
          { provide: LanguageService, useValue: { t: () => ({}) } },
          { provide: LeaderboardApiService, useValue: { getMyLeaderboardEntries: () => of({ duelMe: null, logoDuelMe: null }) } },
          { provide: MatchHistoryApiService, useValue: { getHistory: () => of([]) } },
          { provide: ProService, useValue: { ensureLoaded: () => Promise.resolve(), refreshStatus: () => Promise.resolve(), isPro: signal(false) } },
          {
            provide: ProfileStore,
            useValue: {
              stepOvrPoints: signal(0),
              awaitPointsIncrease: () => Promise.resolve(true),
              refresh: () => Promise.resolve(),
            },
          },
          {
            provide: DuelQuotaService,
            useValue: {
              dailyDuelsRemaining: remaining,
              isDuelQueueBlocked: signal(false),
              duelQueueRetryLabel: computed(() => null),
              applyDuelQueueBlockFromError: () => false,
            },
          },
          { provide: AdService, useValue: adStub },
          { provide: AnalyticsService, useValue: { track: () => {} } },
        ],
      });
      const fixture = TestBed.createComponent(DuelLobbyComponent);
      const component = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((r) => setTimeout(r, 0)); // quotaLoaded resolved; warm still pending
      // Probe still in flight → 'checking', not 'exhausted'.
      expect(component.rewardedProbed()).toBe(false);
      expect(component.playButtonState()).toBe('checking');
      // Probe resolves → settles to 'exhausted' (no ad).
      resolveWarm();
      await new Promise((r) => setTimeout(r, 0));
      expect(component.rewardedProbed()).toBe(true);
      expect(component.playButtonState()).toBe('exhausted');
    });

    it("stays on 'play' before quota loads even if remaining is 0 (no flash)", () => {
      const { fixture, component } = setupButton({ remaining: 0, rewardedReady: true });
      // Do NOT detectChanges/whenStable — quotaLoaded is still false here.
      expect(component.quotaLoaded()).toBe(false);
      expect(component.playButtonState()).toBe('play');
    });

    it("shows 'login' when signed out", async () => {
      const { fixture, component } = setupButton({ remaining: 0, isLoggedIn: false });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.playButtonState()).toBe('login');
    });

    it("watchForExtraDuel with a short balance earns Points via ad then purchases (+flips back to play)", async () => {
      const { fixture, component, remaining, adStub } = setupButton({ remaining: 0, rewardedReady: true, points: 0 });
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((r) => setTimeout(r, 0)); // flush probe → rewardedProbed=true
      expect(component.rewardedProbed()).toBe(true);
      expect(component.playButtonState()).toBe('watch-ad');

      // Balance 0 → the ad path runs first (SSV credits Points async, the
      // stubbed awaitPointsIncrease observes it), then the purchase applies and
      // the quota signal rises (DuelQuotaService would update from /status).
      adStub.showRewardedAd.mockImplementation(async () => {
        return true;
      });
      const p = component.watchForExtraDuel();
      remaining.set(1); // credit landed
      await p;

      expect(adStub.showRewardedAd).toHaveBeenCalledWith('points_topup', { ssvUserId: USER_ID });
      expect(component.playButtonState()).toBe('play');
    });

    it('watchForExtraDuel with sufficient Points purchases directly — no ad shown', async () => {
      const { fixture, component, remaining, adStub } = setupButton({ remaining: 0, rewardedReady: true, points: 20 });
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((r) => setTimeout(r, 0));

      const p = component.watchForExtraDuel();
      remaining.set(1);
      await p;

      expect(adStub.showRewardedAd).not.toHaveBeenCalled();
      expect(component.playButtonState()).toBe('play');
    });
  });
});
