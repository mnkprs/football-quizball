import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { PowersStoreService } from './powers-store.service';
import { PowersApiService } from './powers-api.service';
import { AdService } from './ad.service';
import { AuthService } from './auth.service';
import { ConfigApiService } from './config-api.service';
import { ProfileStore } from './profile-store.service';
import { AnalyticsService } from './analytics.service';

/**
 * powers-store.service.spec.ts — the adShowing seam.
 *
 * Hosts (solo, logo-quiz) freeze their question timer while adShowing is true:
 * the fullscreen rewarded creative covers the running question, so a clock
 * that keeps ticking guarantees a timeout behind the ad. These specs pin that
 * the signal brackets the ad display exactly — including on failure, where a
 * stuck-true signal would freeze the game forever.
 */
describe('PowersStoreService — adShowing', () => {
  function build(showImpl: () => Promise<boolean>) {
    const adStub = {
      isPowerRewardedAvailable: vi.fn().mockReturnValue(true),
      showRewardedAd: vi.fn(showImpl),
    };
    TestBed.configureTestingModule({
      providers: [
        PowersStoreService,
        { provide: PowersApiService, useValue: {} },
        { provide: AdService, useValue: adStub },
        { provide: AuthService, useValue: { user: signal(null), isLoggedIn: () => false } },
        { provide: ConfigApiService, useValue: { featureFlags: signal({}) } },
        { provide: ProfileStore, useValue: { stepOvrPoints: signal(0), refresh: vi.fn() } },
        { provide: AnalyticsService, useValue: { track: vi.fn() } },
      ],
    });
    return { store: TestBed.inject(PowersStoreService), adStub };
  }

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('is true exactly while the rewarded ad is on screen', async () => {
    // Arrange — hold the ad open under test control
    let release!: (v: boolean) => void;
    const { store } = build(() => new Promise<boolean>((resolve) => { release = resolve; }));
    expect(store.adShowing()).toBe(false);

    // Act — the flag flips before the (await-able) display begins
    const shown = store.showPowerRechargeAd('intent-1');
    expect(store.adShowing()).toBe(true);

    release(true);
    await expect(shown).resolves.toBe(true);

    // Assert — released the moment the ad closes
    expect(store.adShowing()).toBe(false);
  });

  it('resets to false when the ad pipeline rejects (never wedges the timer)', async () => {
    const { store } = build(() => Promise.reject(new Error('plugin died')));

    await expect(store.showPowerRechargeAd('intent-1')).rejects.toThrow('plugin died');

    expect(store.adShowing()).toBe(false);
  });

  it('resets to false on a no-fill/dismissed ad (showRewardedAd → false)', async () => {
    const { store } = build(() => Promise.resolve(false));

    await expect(store.showPowerRechargeAd('intent-1')).resolves.toBe(false);

    expect(store.adShowing()).toBe(false);
  });
});
