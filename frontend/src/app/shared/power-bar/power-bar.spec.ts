import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { PowerBarComponent } from './power-bar';
import { PowersStoreService } from '../../core/powers-store.service';
import { IapService } from '../../core/iap.service';

/**
 * <so-power-bar> — flag gating, hardcore badge precedence, charge-gated
 * use-vs-recharge routing, and effect relay to the host.
 */
describe('PowerBarComponent', () => {
  function build(opts: {
    enabled?: boolean;
    charges?: Record<string, number>;
    points?: number;
    useResult?: unknown;
    adReady?: boolean;
    adRemaining?: number | null;
    adIntent?: unknown;
    adWatched?: boolean;
    chargeLanded?: boolean;
  } = {}) {
    const storeStub = {
      powersEnabledFor: vi.fn().mockReturnValue(opts.enabled ?? true),
      charges: signal(opts.charges ?? {}),
      catalog: signal({
        fifty_fifty: { bundles: { '1': 40, '5': 170, '15': 420 }, available: true, modes: ['solo'] },
        double_points: { bundles: { '1': 50, '5': 210, '15': 525 }, available: true, modes: ['solo', 'logo_quiz'] },
        letter_reveal: { bundles: { '1': 35, '5': 150, '15': 370 }, available: true, modes: ['logo_quiz'] },
        time_plus: { bundles: { '1': 30, '5': 130, '15': 315 }, available: false, modes: [] },
        skip: { bundles: { '1': 60, '5': 255, '15': 630 }, available: false, modes: [] },
        second_chance: { bundles: { '1': 75, '5': 320, '15': 790 }, available: false, modes: [] },
      }),
      loaded: signal(true),
      busy: signal(false),
      chargesFor(power: string) {
        return (this.charges() as Record<string, number>)[power] ?? 0;
      },
      pointsBalance: signal(opts.points ?? 100),
      use: vi.fn().mockResolvedValue(opts.useResult ?? null),
      recharge: vi.fn().mockResolvedValue(3),
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
      // Watch-ad-for-a-charge (v3 Phase 3) — all AdMob/HTTP traffic lives in
      // the store so the component (and every host spec) stays stubbable.
      adRechargeReady: vi.fn().mockReturnValue(opts.adReady ?? true),
      fetchPowerAdRemaining: vi
        .fn()
        .mockResolvedValue(opts.adRemaining === undefined ? 2 : opts.adRemaining),
      requestPowerAdIntent: vi
        .fn()
        .mockResolvedValue(
          opts.adIntent === undefined
            ? { intentId: 'intent-1', remainingToday: 2 }
            : opts.adIntent,
        ),
      showPowerRechargeAd: vi.fn().mockResolvedValue(opts.adWatched ?? true),
      awaitChargeIncrease: vi.fn().mockResolvedValue(opts.chargeLanded ?? true),
    };

    TestBed.configureTestingModule({
      imports: [PowerBarComponent],
      providers: [
        { provide: PowersStoreService, useValue: storeStub },
        { provide: IapService, useValue: { products: signal([]), purchasePointsPack: vi.fn().mockResolvedValue(undefined) } },
      ],
    });
    const fixture = TestBed.createComponent(PowerBarComponent);
    return { fixture, component: fixture.componentInstance, storeStub };
  }

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('is hidden when the flag gate is off (and not hardcore)', () => {
    const { fixture, component } = build({ enabled: false });
    fixture.componentRef.setInput('mode', 'solo');
    fixture.detectChanges();
    expect(component.visible()).toBe(false);
  });

  it('shows the powers-free badge for hardcore even when the flag is off', () => {
    const { fixture, component } = build({ enabled: false });
    fixture.componentRef.setInput('mode', 'logo_quiz_hardcore');
    fixture.componentRef.setInput('hardcoreBadge', true);
    fixture.detectChanges();
    expect(component.visible()).toBe(true);
    expect(component.chips()).toEqual([]); // badge, never buttons
  });

  it('filters chips to the mode (solo gets 50:50 + 2x, not letter reveal)', () => {
    const { fixture, component } = build();
    fixture.componentRef.setInput('mode', 'solo');
    fixture.detectChanges();
    expect(component.chips().map((c) => c.key)).toEqual(['fifty_fifty', 'double_points']);
  });

  it('uses the power when charges exist and relays the removed options', async () => {
    const removed = ['B', 'C'];
    const { fixture, component, storeStub } = build({
      charges: { fifty_fifty: 2 },
      useResult: { power: 'fifty_fifty', charges: 1, removed },
    });
    fixture.componentRef.setInput('mode', 'solo');
    fixture.componentRef.setInput('questionId', 'q1');
    fixture.detectChanges();
    const emitted: string[][] = [];
    component.removed.subscribe((v) => emitted.push(v));

    await component.onChip('fifty_fifty');

    expect(storeStub.use).toHaveBeenCalledWith('fifty_fifty', 'solo', 'q1');
    expect(emitted).toEqual([removed]);
  });

  it('opens the recharge sheet instead of using when charges are 0', async () => {
    const { fixture, component, storeStub } = build({ charges: {} });
    fixture.componentRef.setInput('mode', 'solo');
    fixture.detectChanges();

    await component.onChip('fifty_fifty');

    expect(storeStub.use).not.toHaveBeenCalled();
    expect(component.rechargeFor()).toBe('fifty_fifty');
  });

  it('refuses a recharge the balance cannot cover with buy-flow copy', async () => {
    const { fixture, component, storeStub } = build({ charges: {}, points: 10 });
    fixture.componentRef.setInput('mode', 'solo');
    fixture.detectChanges();
    component.rechargeFor.set('fifty_fifty');

    await component.onRecharge(5); // costs 170 > 10

    expect(storeStub.recharge).not.toHaveBeenCalled();
    expect(component.rechargeError()).toContain('Not enough Points');
  });

  it('recharges and closes the sheet on success', async () => {
    const { fixture, component, storeStub } = build({ charges: {}, points: 500 });
    fixture.componentRef.setInput('mode', 'solo');
    fixture.detectChanges();
    component.rechargeFor.set('fifty_fifty');

    await component.onRecharge(5);

    expect(storeStub.recharge).toHaveBeenCalledWith('fifty_fifty', 5);
    expect(component.rechargeFor()).toBeNull();
  });

  /**
   * Watch-ad-for-a-charge row (Monetization v3 Phase 3, advisory §4): the
   * intent-token flow, the pending/timeout SSV states, the cap state, and the
   * hidden states (duel / no-fill). The remaining count is fetched lazily on
   * sheet open; the intent POST fires only on tap.
   */
  describe('watch-ad-for-a-charge', () => {
    async function openSheet(built: ReturnType<typeof build>) {
      built.fixture.componentRef.setInput('mode', 'solo');
      built.fixture.detectChanges();
      await built.component.onChip('fifty_fifty'); // 0 charges → opens sheet
      await built.fixture.whenStable();
    }

    it('shows the ad row with the lazily-fetched remaining count on sheet open', async () => {
      const built = build({ charges: {}, adRemaining: 2 });
      await openSheet(built);
      expect(built.component.adAvailable()).toBe(true);
      expect(built.component.adRemaining()).toBe(2);
      expect(built.storeStub.fetchPowerAdRemaining).toHaveBeenCalled();
      // Opening the sheet must NOT register an intent — only a tap does.
      expect(built.storeStub.requestPowerAdIntent).not.toHaveBeenCalled();
    });

    it('hides the ad row inside a duel', async () => {
      const built = build({ charges: {} });
      built.fixture.componentRef.setInput('inDuel', true);
      await openSheet(built);
      expect(built.component.adAvailable()).toBe(false);
      expect(built.storeStub.fetchPowerAdRemaining).not.toHaveBeenCalled();
    });

    it('hides the ad row when no rewarded ad is preloaded (no dead buttons)', async () => {
      const built = build({ charges: {}, adReady: false });
      await openSheet(built);
      expect(built.component.adAvailable()).toBe(false);
    });

    it('hides the ad row when the remaining count cannot be fetched', async () => {
      const built = build({ charges: {}, adRemaining: null });
      await openSheet(built);
      expect(built.component.adAvailable()).toBe(false);
    });

    it('full happy path: intent → ad → verification poll → sheet closes', async () => {
      const built = build({ charges: {} });
      await openSheet(built);

      await built.component.onWatchAd();

      expect(built.storeStub.requestPowerAdIntent).toHaveBeenCalledWith('fifty_fifty');
      expect(built.storeStub.showPowerRechargeAd).toHaveBeenCalledWith('intent-1');
      expect(built.storeStub.awaitChargeIncrease).toHaveBeenCalledWith('fifty_fifty');
      expect(built.component.rechargeFor()).toBeNull(); // sheet closed
      expect(built.component.adPhase()).toBe('idle');
    });

    it('spam-tapping while the flow is starting registers exactly ONE intent', async () => {
      const built = build({ charges: {} });
      // Hold the intent POST open so the extra taps land mid-flight — each
      // tap that got past the guard would mint (and burn) a daily intent.
      let release!: (v: { intentId: string; remainingToday: number }) => void;
      built.storeStub.requestPowerAdIntent.mockReturnValue(
        new Promise((resolve) => { release = resolve; }),
      );
      await openSheet(built);

      const first = built.component.onWatchAd();
      expect(built.component.adPhase()).toBe('starting'); // claimed before any await
      const second = built.component.onWatchAd();
      const third = built.component.onWatchAd();
      release({ intentId: 'intent-1', remainingToday: 2 });
      await Promise.all([first, second, third]);

      expect(built.storeStub.requestPowerAdIntent).toHaveBeenCalledTimes(1);
      expect(built.storeStub.showPowerRechargeAd).toHaveBeenCalledTimes(1);
    });

    it('a failed intent POST re-opens the flow for a retry tap', async () => {
      const built = build({ charges: {}, adIntent: null });
      await openSheet(built);

      await built.component.onWatchAd();

      expect(built.component.adPhase()).toBe('idle'); // guard released
      expect(built.component.rechargeError()).toContain("Couldn't start");
    });

    it('cap_reached from the intent POST flips the row to the disabled cap state', async () => {
      const built = build({ charges: {}, adIntent: 'cap_reached' });
      await openSheet(built);

      await built.component.onWatchAd();

      expect(built.component.adRemaining()).toBe(0);
      expect(built.storeStub.showPowerRechargeAd).not.toHaveBeenCalled();
    });

    it('refuses to tap at 0 remaining without registering an intent', async () => {
      const built = build({ charges: {}, adRemaining: 0 });
      await openSheet(built);

      await built.component.onWatchAd();

      expect(built.storeStub.requestPowerAdIntent).not.toHaveBeenCalled();
    });

    it('an unwatched ad (no fill / dismissed) errors without a verification poll', async () => {
      const built = build({ charges: {}, adWatched: false });
      await openSheet(built);

      await built.component.onWatchAd();

      expect(built.component.rechargeError()).toContain('No ad available');
      expect(built.storeStub.awaitChargeIncrease).not.toHaveBeenCalled();
      expect(built.component.adPhase()).toBe('idle');
    });

    it('poll timeout shows the honest "will appear automatically" state, sheet stays', async () => {
      const built = build({ charges: {}, chargeLanded: false });
      await openSheet(built);

      await built.component.onWatchAd();

      expect(built.component.adPhase()).toBe('timeout');
      expect(built.component.rechargeFor()).toBe('fifty_fifty'); // dismissible, not auto-closed
      expect(built.component.adRemaining()).toBe(1); // 2 → 1 after the watched ad
    });
  });
});
