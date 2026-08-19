import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { HomeComponent } from './home';
import { AuthService } from '../../core/auth.service';
import { ProService } from '../../core/pro.service';
import { DuelQuotaService } from '../../core/duel-quota.service';
import { ProfileStore } from '../../core/profile-store.service';
import { AnalyticsService } from '../../core/analytics.service';
import { OnlineGameApiService } from '../../core/online-game-api.service';
import { QuizUnlockService } from '../../core/quiz-unlock.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { THEMED_QUIZZES } from '../quizzes/themed-quizzes';

// Stubbing ProfileStore / services severs the real DI chains (HttpClient, auth
// observables) so the component can be constructed in isolation.
function setup(opts?: { loggedIn?: boolean; unlocked?: boolean; savedGame?: boolean }) {
  const loggedIn = opts?.loggedIn ?? true;
  if (opts?.savedGame) {
    localStorage.setItem('quizball_game_id', 'game-123');
  } else {
    localStorage.removeItem('quizball_game_id');
  }

  const authStub = { isLoggedIn: vi.fn(() => loggedIn), sessionReady: Promise.resolve() };
  const proStub = { isPro: vi.fn(() => false), ensureLoaded: vi.fn() };
  const quotaStub = { dailyDuelsRemaining: vi.fn(() => 3) };
  const storeStub = {
    isQuizUnlocked: vi.fn(() => opts?.unlocked ?? false),
    elo: vi.fn(() => 1240),
    profile: vi.fn(() => ({ id: 'me' })),
    duelStats: vi.fn(() => ({ wins: 4, losses: 2 })),
    loadProfile: vi.fn(),
  };
  const analyticsStub = { track: vi.fn() };
  const routerMock = { navigate: vi.fn().mockResolvedValue(true) };
  const onlineApiStub = { getOnlineCount: vi.fn(() => of({ count: 0 })) };
  const quizUnlockStub = { open: vi.fn() };
  const authModalStub = { open: vi.fn() };

  TestBed.configureTestingModule({
    imports: [HomeComponent],
    providers: [provideRouter([])],
  });
  TestBed.overrideProvider(AuthService, { useValue: authStub });
  TestBed.overrideProvider(ProService, { useValue: proStub });
  TestBed.overrideProvider(DuelQuotaService, { useValue: quotaStub });
  TestBed.overrideProvider(ProfileStore, { useValue: storeStub });
  TestBed.overrideProvider(AnalyticsService, { useValue: analyticsStub });
  TestBed.overrideProvider(Router, { useValue: routerMock });
  TestBed.overrideProvider(OnlineGameApiService, { useValue: onlineApiStub });
  TestBed.overrideProvider(QuizUnlockService, { useValue: quizUnlockStub });
  TestBed.overrideProvider(AuthModalService, { useValue: authModalStub });

  const fixture = TestBed.createComponent(HomeComponent);
  return {
    fixture,
    component: fixture.componentInstance,
    routerMock,
    analyticsStub,
    quizUnlockStub,
    authModalStub,
    storeStub,
  };
}

describe('HomeComponent (shelf-first redesign)', () => {
  afterEach(() => {
    localStorage.removeItem('quizball_game_id');
    TestBed.resetTestingModule();
  });

  it('maps the themed-quiz catalog into shelf tiles (badge, tone, lock, cost)', () => {
    const { component } = setup({ unlocked: false });
    const items = component.shelfItems();
    expect(items.length).toBe(THEMED_QUIZZES.length);
    const first = items[0];
    const source = THEMED_QUIZZES[0];
    expect(first.id).toBe(source.config.id);
    expect(first.badge).toBe(source.config.badge); // 'LIMITED TIME'
    expect(first.tone).toBe('red'); // event category
    expect(first.locked).toBe(true);
    expect(first.cost).toBe(source.unlockCost);
  });

  it('keeps the scaling chrome dark below 5 catalog entries', () => {
    const { component } = setup();
    // Current catalog: 2 entries → no count, no chips, no Browse-all tile, no See-all.
    expect(component.showScaleChrome).toBe(false);
    expect(component.showChips).toBe(false);
    expect(component.quizCount).toBeNull();
    expect(component.hasMoreQuizzes).toBe(false);
  });

  it('filters shelf tiles by category chip and restores on "all"', () => {
    const { component } = setup();
    component.setChip('competition'); // no competition quizzes today → empty rail
    expect(component.shelfItems().length).toBe(0);
    component.setChip('event');
    expect(component.shelfItems().length).toBe(THEMED_QUIZZES.length);
    component.setChip('all');
    expect(component.shelfItems().length).toBe(THEMED_QUIZZES.length);
  });

  it('opens the Points unlock modal for a LOCKED shelf tile instead of navigating', () => {
    const { component, quizUnlockStub, routerMock } = setup({ unlocked: false });
    component.onShelfItem(component.shelfItems()[0]);
    expect(quizUnlockStub.open).toHaveBeenCalledWith(THEMED_QUIZZES[0]);
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('navigates straight into an UNLOCKED shelf tile', () => {
    const { component, quizUnlockStub, routerMock, analyticsStub } = setup({ unlocked: true });
    component.onShelfItem(component.shelfItems()[0]);
    expect(routerMock.navigate).toHaveBeenCalledWith([THEMED_QUIZZES[0].route]);
    expect(quizUnlockStub.open).not.toHaveBeenCalled();
    expect(analyticsStub.track).toHaveBeenCalledWith(
      'select_content',
      expect.objectContaining({ content_type: 'game_mode', item_id: THEMED_QUIZZES[0].config.id }),
    );
  });

  it('flips the 2-Player emphasis to Local + Resume when a saved game exists', () => {
    const { component } = setup({ savedGame: true });
    component.ngOnInit();
    expect(component.hasSavedLocalGame()).toBe(true);
    expect(component.mpEmphasis()).toBe('secondary');
    expect(component.localCta().label).toBe('Resume');
  });

  it('keeps Online emphasized with no saved game', () => {
    const { component } = setup({ savedGame: false });
    component.ngOnInit();
    expect(component.hasSavedLocalGame()).toBe(false);
    expect(component.mpEmphasis()).toBe('primary');
    expect(component.localCta().label).toBe('Local');
  });

  it('shows the guest banner only after the session check, and only logged out', async () => {
    const { component, authModalStub } = setup({ loggedIn: false });
    expect(component.showGuestBanner()).toBe(false); // session not checked yet
    component.ngOnInit();
    await Promise.resolve(); // sessionReady microtask
    expect(component.showGuestBanner()).toBe(true);
    component.openLogin();
    expect(authModalStub.open).toHaveBeenCalledWith('default');
  });

  it('never shows the guest banner while logged in', async () => {
    const { component } = setup({ loggedIn: true });
    component.ngOnInit();
    await Promise.resolve();
    expect(component.showGuestBanner()).toBe(false);
  });

  it('builds the Ranked shelf: Duel + Solo stat tiles, SOON tiles always last', () => {
    const { component } = setup({ loggedIn: true });
    const items = component.rankedItems();
    expect(items.map((i) => i.id)).toEqual(['duel', 'solo', 'battle_royale', 'blitz']);
    const [duel, solo, royale, blitz] = items;
    expect(duel.badge).toBe('Ranked');
    expect(duel.tone).toBe('red');
    expect(duel.stat).toBe('4W · 2L');
    expect(solo.tone).toBe('gold');
    expect(solo.stat).toBe('ELO 1240');
    for (const soon of [royale, blitz]) {
      expect(soon.disabled).toBe(true);
      expect(soon.tone).toBe('soon');
      expect(soon.badge).toBe('Coming soon');
      expect(soon.stat).toBeUndefined();
    }
  });

  it('hides Ranked stat chips when logged out', () => {
    const { component } = setup({ loggedIn: false });
    const [duel, solo] = component.rankedItems();
    expect(duel.stat).toBeUndefined();
    expect(solo.stat).toBeUndefined();
    expect(duel.subtitle).toBe('Ranked 1v1 · log in to play');
    expect(solo.subtitle).toBe('Weekly ladder · log in to track ELO');
  });

  it('routes Ranked shelf taps to the mode lobbies; SOON ids are inert', () => {
    const { component, routerMock } = setup({ loggedIn: true });
    const items = component.rankedItems();
    component.onRankedItem(items[0]);
    expect(routerMock.navigate).toHaveBeenCalledWith(['/duel']);
    component.onRankedItem(items[1]);
    expect(routerMock.navigate).toHaveBeenCalledWith(['/solo']);
    routerMock.navigate.mockClear();
    component.onRankedItem(items[2]);
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('uses logged-out copy for Ranked subs and the Online CTA', () => {
    const { component } = setup({ loggedIn: false });
    expect(component.duelHint()).toBe('Ranked 1v1 · log in to play');
    expect(component.soloSub()).toBe('Weekly ladder · log in to track ELO');
    expect(component.onlineSub()).toBe('Login required');
    expect(component.localSub()).toBe('No account needed');
  });

  it('shows quota copy and stat badges while logged in', () => {
    const { component } = setup({ loggedIn: true });
    expect(component.duelHint()).toBe('1v1 trivia · 3 free today');
    expect(component.duelBadge()).toBe('4W · 2L');
    expect(component.soloBadge()).toBe('ELO 1240');
  });
});
