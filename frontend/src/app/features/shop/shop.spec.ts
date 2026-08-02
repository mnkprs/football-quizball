import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { ShopComponent } from './shop';
import { ProfileStore } from '../../core/profile-store.service';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { PowersStoreService } from '../../core/powers-store.service';
import { IapService, IAPProduct } from '../../core/iap.service';
import type { PowerBundle } from '../../core/powers-api.service';
import { ProService } from '../../core/pro.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ConfigApiService } from '../../core/config-api.service';

/**
 * /shop — the Shop Redesign. Wallet hero, membership, coin-cluster packs,
 * combined power bundles (server catalog), the singles collapse, the ≈$
 * transparency contract, and the reference-price rules.
 *
 * Reference-price rules under the redesign: bundle cards DO strike through
 * the à-la-carte total and claim "SAVE N%" — that reference is REAL (the 1×
 * prices are genuinely charged in-app), so it is lawful. The compliance test
 * therefore scopes the bans: no "was $" anywhere, and strikethrough / save-%
 * NOWHERE except the bundle-card elements whose struck value equals the
 * server-provided à-la-carte listPrice.
 *
 * PowersStoreService / ProfileStore / IapService are stubbed — the real ones
 * need auth observables + HttpClient at construction (CLAUDE.md gotcha).
 */
describe('ShopComponent', () => {
  const CATALOG = {
    fifty_fifty: { bundles: { '1': 40, '5': 170, '15': 420 }, available: true, modes: ['solo'] },
    double_points: { bundles: { '1': 50, '5': 210, '15': 525 }, available: true, modes: ['solo', 'logo_quiz', 'duel', 'duel_logo'] },
    letter_reveal: { bundles: { '1': 35, '5': 150, '15': 370 }, available: true, modes: ['logo_quiz', 'duel_logo'] },
    skip: { bundles: { '1': 60, '5': 255, '15': 630 }, available: true, modes: ['duel', 'duel_logo'] },
    time_plus: { bundles: { '1': 30, '5': 130, '15': 315 }, available: false, modes: [] },
    second_chance: { bundles: { '1': 75, '5': 320, '15': 790 }, available: false, modes: [] },
  };

  /** What GET /api/powers/bundles serves while powers.duel is OFF. */
  const LAUNCH_BUNDLES: PowerBundle[] = [
    {
      id: 'crest_collector',
      name: 'Crest Collector',
      tag: 'Logo Quiz',
      contents: [
        { power: 'letter_reveal', count: 5 },
        { power: 'double_points', count: 5 },
      ],
      listPrice: 425,
      price: 330,
      savePercent: 22,
    },
    {
      id: 'match_winner',
      name: 'Match Winner',
      tag: 'Solo',
      contents: [
        { power: 'fifty_fifty', count: 5 },
        { power: 'double_points', count: 5 },
      ],
      listPrice: 450,
      price: 350,
      savePercent: 22,
    },
  ];

  /** Flag-ON catalog: launch pair + the three duel bundles. */
  const ALL_BUNDLES: PowerBundle[] = [
    {
      id: 'first_touch',
      name: 'First Touch',
      tag: 'Starter',
      contents: [
        { power: 'fifty_fifty', count: 1 },
        { power: 'double_points', count: 1 },
        { power: 'skip', count: 1 },
      ],
      listPrice: 150,
      price: 120,
      savePercent: 20,
    },
    {
      id: 'derby_day',
      name: 'Derby Day',
      tag: 'Duels',
      contents: [
        { power: 'skip', count: 3 },
        { power: 'double_points', count: 3 },
      ],
      listPrice: 330,
      price: 250,
      savePercent: 24,
    },
    ...LAUNCH_BUNDLES,
    {
      id: 'full_kit',
      name: 'Full Kit',
      tag: 'Everything',
      contents: [
        { power: 'fifty_fifty', count: 10 },
        { power: 'double_points', count: 10 },
        { power: 'skip', count: 5 },
        { power: 'letter_reveal', count: 5 },
      ],
      listPrice: 1375,
      price: 950,
      savePercent: 31,
    },
  ];

  function makePackProducts(): IAPProduct[] {
    const pack = (id: string, price: string): IAPProduct => ({
      id,
      title: id,
      description: '',
      price,
      priceMicros: null,
      currency: 'USD',
      type: 'consumable',
    });
    return [
      pack('stepovr_points_100', '$0.99'),
      pack('stepovr_points_210', '$1.99'),
      pack('stepovr_points_550', '$4.99'),
      pack('stepovr_points_1200', '$9.99'),
      pack('stepovr_points_2800', '$19.99'),
    ];
  }

  function build(opts: {
    points?: number;
    products?: IAPProduct[];
    isPro?: boolean;
    loggedIn?: boolean;
    bundles?: PowerBundle[] | null;
    duelFlag?: boolean;
    charges?: Record<string, number>;
  } = {}) {
    // jsdom has no scrollIntoView — the shortfall CTA calls it on the packs section.
    Element.prototype.scrollIntoView = vi.fn();

    const profileStub = {
      stepOvrPoints: signal(opts.points ?? 1240),
      loadProfile: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
    };
    const chargesSig = signal<Record<string, number>>(opts.charges ?? {});
    const powersStub = {
      catalog: signal(CATALOG),
      charges: chargesSig,
      bundles: signal<PowerBundle[] | null>(
        opts.bundles === undefined ? LAUNCH_BUNDLES : opts.bundles,
      ),
      busy: signal(false),
      loaded: signal(true),
      chargesFor: (key: string) => chargesSig()[key] ?? 0,
      pointsBalance: profileStub.stepOvrPoints,
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
      loadBundles: vi.fn().mockResolvedValue(undefined),
      purchaseBundle: vi.fn().mockResolvedValue(true),
      recharge: vi.fn().mockResolvedValue(3),
      use: vi.fn().mockResolvedValue(null),
    };
    const iapStub = {
      products: signal(opts.products ?? makePackProducts()),
      initialized: signal(true),
      initialize: vi.fn().mockResolvedValue(undefined),
      purchasePointsPack: vi.fn().mockResolvedValue(undefined),
    };
    const proStub = {
      isPro: signal(opts.isPro ?? false),
      showUpgradeModal: signal(false),
      triggerContext: signal('general'),
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
    };
    const configStub = {
      featureFlags: signal({
        powers: { normal: true, ranked: true, duel: opts.duelFlag ?? false },
      }),
    };
    const analyticsStub = { track: vi.fn() };
    const authModalStub = { open: vi.fn() };

    TestBed.configureTestingModule({
      imports: [ShopComponent],
      providers: [
        // Cash surfaces are auth-gated: a store purchase without a session
        // charges money whose credit can never land. Default: signed in.
        { provide: AuthService, useValue: {
          isLoggedIn: signal(opts.loggedIn ?? true),
          user: signal(opts.loggedIn === false ? null : { id: 'user-1' }),
        } },
        { provide: AuthModalService, useValue: authModalStub },
        { provide: ProfileStore, useValue: profileStub },
        { provide: PowersStoreService, useValue: powersStub },
        { provide: IapService, useValue: iapStub },
        { provide: ProService, useValue: proStub },
        { provide: AnalyticsService, useValue: analyticsStub },
        { provide: ConfigApiService, useValue: configStub },
      ],
    });

    const fixture = TestBed.createComponent(ShopComponent);
    fixture.detectChanges();
    return {
      fixture,
      component: fixture.componentInstance,
      el: fixture.nativeElement as HTMLElement,
      profileStub,
      powersStub,
      iapStub,
      proStub,
      analyticsStub,
      authModalStub,
    };
  }

  function openSingles(ctx: ReturnType<typeof build>) {
    ctx.el.querySelector<HTMLButtonElement>('.shop-singles__toggle')!.click();
    ctx.fixture.detectChanges();
  }

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  // ── Wallet hero ──────────────────────────────────────────────────────────

  it('signed in: the formatted balance is the header, with the pts unit and tagline', () => {
    const { el } = build({ points: 1240 });
    const balance = el.querySelector('.shop-balance');
    expect(balance?.getAttribute('role')).toBe('status');
    expect(balance?.textContent).toContain('1,240');
    expect(balance?.textContent).toContain('pts');
    expect(el.querySelector('.shop-hero__tagline')?.textContent).toContain(
      'Packs buy Points. Points buy powers.',
    );
  });

  it('signed out: value-prop headline + Sign in CTA (opens the auth modal), no balance readout', () => {
    const { el, authModalStub } = build({ loggedIn: false });
    expect(el.querySelector('.shop-balance')).toBeNull();
    expect(el.querySelector('.shop-hero__headline')?.textContent).toContain('Packs buy Points.');
    const cta = el.querySelector<HTMLButtonElement>('.shop-hero__signin');
    expect(cta?.textContent).toContain('Sign in to start');
    cta!.click();
    expect(authModalStub.open).toHaveBeenCalledTimes(1);
  });

  // ── Layout: the redesign's section set ───────────────────────────────────

  it('renders membership, packs and powers sections — the old content/earn sections are gone', () => {
    const { el } = build();
    expect(el.querySelector('.shop-section--pro')).toBeTruthy();
    expect(el.querySelector('.shop-section--packs')).toBeTruthy();
    expect(el.querySelector('.shop-section--powers')).toBeTruthy();
    // Removed by the redesign: themed-quiz content + the earn row.
    expect(el.querySelector('.shop-section--content')).toBeNull();
    expect(el.querySelector('.shop-section--earn')).toBeNull();
    expect(el.querySelector('.shop-quiz')).toBeNull();
  });

  it('tracks shop_viewed and loads the bundle catalog on init', () => {
    const { analyticsStub, powersStub } = build();
    expect(analyticsStub.track).toHaveBeenCalledWith('shop_viewed', {});
    expect(powersStub.loadBundles).toHaveBeenCalled();
  });

  // ── ① Membership ─────────────────────────────────────────────────────────

  it('Pro card tap sets the upgrade-modal signal (purchase flow is reused, not rebuilt)', () => {
    const { el, proStub, analyticsStub } = build();
    const hero = el.querySelector<HTMLButtonElement>('.shop-pro');
    expect(hero).toBeTruthy();
    hero!.click();
    expect(proStub.showUpgradeModal()).toBe(true);
    expect(analyticsStub.track).toHaveBeenCalledWith('shop_section_tapped', { section: 'pro' });
  });

  it('shows the Founders framing for free users and an owned state for Pro users', () => {
    const free = build();
    expect(free.el.querySelector('.shop-pro')?.textContent).toContain('FOUNDERS PRICE');
    TestBed.resetTestingModule();
    const owned = build({ isPro: true });
    expect(owned.el.querySelector('.shop-pro--owned')?.textContent).toContain('PRO ACTIVE');
    // Owned card must not open the modal.
    owned.el.querySelector<HTMLElement>('.shop-pro')?.click();
    expect(owned.proStub.showUpgradeModal()).toBe(false);
  });

  // ── ② Points packs ───────────────────────────────────────────────────────

  it('renders pack rows price-ascending with growing coin clusters; MOST POPULAR on the featured $4.99 pack', () => {
    const { el, component } = build();
    const cards = component.packCards();
    expect(cards.map((c) => c.product.id)).toEqual([
      'stepovr_points_100',
      'stepovr_points_210',
      'stepovr_points_550',
      'stepovr_points_1200',
      'stepovr_points_2800',
    ]);
    expect(cards.map((c) => c.coins.length)).toEqual([1, 2, 3, 4, 5]);
    const featured = el.querySelector('.shop-pack--featured');
    expect(featured?.textContent).toContain('MOST POPULAR');
    expect(featured?.textContent).toContain('$4.99');
    // Bonus framing is additive ("500 + 50 bonus"), never a discount claim.
    expect(featured?.textContent).toContain('500 + 50 bonus');
    // BEST VALUE badge on the 1200 pack.
    const badges = Array.from(el.querySelectorAll('.shop-pack__badge')).map((b) =>
      b.textContent?.trim(),
    );
    expect(badges).toEqual(['MOST POPULAR', 'BEST VALUE']);
  });

  it('purchases a pack through IapService.purchasePointsPack', () => {
    const { el, iapStub, analyticsStub } = build();
    el.querySelector<HTMLButtonElement>('.shop-pack--featured')!.click();
    expect(iapStub.purchasePointsPack).toHaveBeenCalledWith('stepovr_points_550');
    expect(analyticsStub.track).toHaveBeenCalledWith('shop_section_tapped', {
      section: 'packs',
      item: 'stepovr_points_550',
    });
  });

  it('shows the purchase-in-flight state: dimmed disabled list + store spinner line', () => {
    const ctx = build();
    ctx.component.buyingPack.set(true);
    ctx.fixture.detectChanges();
    expect(ctx.el.querySelector('.shop-packs--busy')).toBeTruthy();
    expect(ctx.el.querySelector<HTMLButtonElement>('.shop-pack')?.disabled).toBe(true);
    expect(ctx.el.querySelector('.shop-buying')?.textContent).toContain(
      'Completing your purchase with',
    );
  });

  it('surfaces a pack failure as a role=alert error row', () => {
    const ctx = build();
    ctx.component.packError.set("Purchase didn't complete. Please try again.");
    ctx.fixture.detectChanges();
    const err = ctx.el.querySelector('.shop-error');
    expect(err?.getAttribute('role')).toBe('alert');
    expect(err?.textContent).toContain("didn't complete");
  });

  it('renders a hint instead of pack cards when store metadata is unavailable (web)', () => {
    const { el } = build({ products: [] });
    expect(el.querySelector('.shop-pack')).toBeNull();
    expect(el.querySelector('.shop-section--packs .shop-hint')?.textContent).toContain(
      'iOS and Android',
    );
  });

  it('signed out: no enabled buy surface anywhere — hints in both commerce sections', () => {
    const { el } = build({ loggedIn: false });
    expect(el.querySelector('.shop-pack')).toBeNull();
    expect(el.querySelector('.shop-bundle-card')).toBeNull();
    expect(el.querySelector('.shop-singles__toggle')).toBeNull();
    expect(el.querySelector('.shop-section--packs .shop-hint')?.textContent).toContain('Sign in');
    expect(el.querySelector('.shop-section--powers .shop-hint')?.textContent).toContain('Sign in');
  });

  // ── ③ Power bundles ──────────────────────────────────────────────────────

  it('renders the server-filtered bundle catalog with tag, contents chips and pricing', () => {
    const { el } = build({ bundles: LAUNCH_BUNDLES, points: 1240 });
    const cards = Array.from(el.querySelectorAll('.shop-bundle-card'));
    expect(cards).toHaveLength(2);
    const crest = cards[0];
    expect(crest.querySelector('.shop-bundle-card__name')?.textContent).toBe('Crest Collector');
    expect(crest.querySelector('.shop-bundle-card__tag')?.textContent).toBe('Logo Quiz');
    const chips = Array.from(crest.querySelectorAll('.shop-bundle-card__chip')).map((c) =>
      c.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(chips).toEqual(['5×Letter reveal', '5×Double']);
    expect(crest.querySelector('.shop-bundle-card__price')?.textContent).toBe('330');
    expect(crest.querySelector('.shop-bundle-card__save')?.textContent).toBe('SAVE 22%');
    expect(crest.querySelector('.shop-bundle-card__usd')?.textContent).toBe('≈ $3.30');
  });

  it('BEST VALUE appears on the Full Kit card only (flag-ON catalog)', () => {
    const { el } = build({ bundles: ALL_BUNDLES, points: 2000 });
    expect(el.querySelectorAll('.shop-bundle-card')).toHaveLength(5);
    const bests = el.querySelectorAll('.shop-bundle-card__best');
    expect(bests).toHaveLength(1);
    expect(bests[0].closest('.shop-bundle-card')?.textContent).toContain('Full Kit');
  });

  it('affordable bundle buys through PowersStore.purchaseBundle', async () => {
    const { el, powersStub, fixture, analyticsStub } = build({
      bundles: LAUNCH_BUNDLES,
      points: 1240,
    });
    el.querySelector<HTMLButtonElement>('.shop-bundle-card__buy')!.click();
    await fixture.whenStable();
    expect(powersStub.purchaseBundle).toHaveBeenCalledWith('crest_collector');
    expect(analyticsStub.track).toHaveBeenCalledWith('shop_section_tapped', {
      section: 'bundles',
      item: 'crest_collector',
    });
  });

  it('unaffordable bundle: exact shortfall + Get Points routing to the packs section — never a purchase call', () => {
    const { el, powersStub } = build({ bundles: LAUNCH_BUNDLES, points: 220 });
    // 330 − 220 = 110 short on Crest Collector.
    const short = el.querySelector<HTMLButtonElement>('.shop-bundle-card__short');
    expect(short?.textContent).toContain('Need 110 more');
    expect(short?.textContent).toContain('Get Points');
    short!.click();
    expect(powersStub.purchaseBundle).not.toHaveBeenCalled();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('surfaces a failed bundle purchase as a role=alert error row', async () => {
    const ctx = build({ bundles: LAUNCH_BUNDLES, points: 1240 });
    ctx.powersStub.purchaseBundle.mockResolvedValue(false);
    ctx.el.querySelector<HTMLButtonElement>('.shop-bundle-card__buy')!.click();
    await ctx.fixture.whenStable();
    ctx.fixture.detectChanges();
    const err = ctx.el.querySelector('.shop-error');
    expect(err?.getAttribute('role')).toBe('alert');
    expect(err?.textContent).toContain("Couldn't complete");
  });

  it("explains a server-side insufficient_points refusal (stale-high balance) and routes to packs", async () => {
    // Client thinks 1240 but the server refused for balance — the store
    // returns 'insufficient' after kicking off a profile refresh; the card
    // flips to the shortfall state once the refreshed balance lands.
    const ctx = build({ bundles: LAUNCH_BUNDLES, points: 1240 });
    ctx.powersStub.purchaseBundle.mockResolvedValue('insufficient');
    ctx.el.querySelector<HTMLButtonElement>('.shop-bundle-card__buy')!.click();
    await ctx.fixture.whenStable();
    ctx.fixture.detectChanges();
    expect(ctx.el.querySelector('.shop-error')?.textContent).toContain(
      'Not enough Points for this bundle',
    );
    // Simulate the refreshed (true) balance arriving: the Buy button is gone.
    ctx.profileStub.stepOvrPoints.set(200);
    ctx.fixture.detectChanges();
    const first = ctx.el.querySelector('.shop-bundle-card');
    expect(first?.querySelector('.shop-bundle-card__buy')).toBeNull();
    expect(first?.querySelector('.shop-bundle-card__short')?.textContent).toContain('Need 130 more');
  });

  // ── ③b Singles collapse ──────────────────────────────────────────────────

  it('singles are collapsed by default and expand from the toggle (aria-expanded tracks)', () => {
    const ctx = build();
    const toggle = ctx.el.querySelector<HTMLButtonElement>('.shop-singles__toggle');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(ctx.el.querySelector('.shop-power')).toBeNull();
    openSingles(ctx);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(ctx.el.querySelectorAll('.shop-power').length).toBeGreaterThan(0);
  });

  it('hides duel-only powers (skip) while powers.duel is OFF; shows them when ON', () => {
    const off = build({ duelFlag: false });
    expect(off.component.powerRows().map((r) => r.key)).toEqual([
      'fifty_fifty',
      'double_points',
      'letter_reveal',
    ]);
    TestBed.resetTestingModule();
    const on = build({ duelFlag: true });
    expect(on.component.powerRows().map((r) => r.key)).toEqual([
      'fifty_fifty',
      'double_points',
      'letter_reveal',
      'skip',
    ]);
  });

  it('renders owned pills and 1/5/15 rows per power', () => {
    const ctx = build({ charges: { fifty_fifty: 3 } });
    openSingles(ctx);
    const rows = ctx.el.querySelectorAll('.shop-power');
    expect(rows).toHaveLength(3);
    expect(rows[0].querySelector('.shop-power__owned')?.textContent).toBe('3 owned');
    expect(rows[0].querySelector('.shop-power__owned--some')).toBeTruthy();
    expect(rows[1].querySelector('.shop-power__owned')?.textContent).toBe('None owned');
    expect(rows[0].querySelectorAll('.shop-bundle')).toHaveLength(3);
  });

  it('recharges a single through PowersStore.recharge when the balance covers it', async () => {
    const ctx = build({ points: 500 });
    openSingles(ctx);
    ctx.el.querySelector<HTMLButtonElement>('.shop-bundle')!.click();
    await ctx.fixture.whenStable();
    expect(ctx.powersStub.recharge).toHaveBeenCalledWith('fifty_fifty', 1);
  });

  it('refuses an unaffordable single with an inline error and no recharge call', async () => {
    const ctx = build({ points: 10 });
    openSingles(ctx);
    ctx.el.querySelector<HTMLButtonElement>('.shop-bundle')!.click();
    await ctx.fixture.whenStable();
    expect(ctx.powersStub.recharge).not.toHaveBeenCalled();
    expect(ctx.component.powerError()).toContain('Not enough Points');
  });

  // ── ≈$ transparency ──────────────────────────────────────────────────────

  it('computes ≈$ equivalents at the 1pt = 1¢ base rate', () => {
    const { component } = build();
    expect(component.approxUsd(50)).toBe('≈ $0.50');
    expect(component.approxUsd(330)).toBe('≈ $3.30');
    expect(component.approxUsd(420)).toBe('≈ $4.20');
    expect(component.approxUsd(950)).toBe('≈ $9.50');
  });

  it('shows the ≈$ equivalent on every Points-priced item and ONE basis footnote', () => {
    const ctx = build({ bundles: LAUNCH_BUNDLES });
    openSingles(ctx);
    // Bundle cards: one ≈$ each.
    expect(ctx.el.querySelectorAll('.shop-bundle-card__usd')).toHaveLength(2);
    // Singles: 3 powers × 3 sizes.
    const singleUsd = Array.from(ctx.el.querySelectorAll('.shop-bundle__usd')).map((n) =>
      n.textContent?.trim(),
    );
    expect(singleUsd).toHaveLength(9);
    expect(singleUsd[0]).toBe('≈ $0.40'); // fifty_fifty ×1 = 40 pts
    expect(singleUsd[2]).toBe('≈ $4.20'); // fifty_fifty ×15 = 420 pts
    // Exactly one footnote disclosing both bases (≈$ rate + savings reference).
    const footnotes = ctx.el.querySelectorAll('.shop-footnote');
    expect(footnotes).toHaveLength(1);
    expect(footnotes[0].textContent).toContain('100 pts = $1 base rate');
    expect(footnotes[0].textContent).toContain('buying the same charges singly');
    // The rate line must never sit inside a pack card (bonus packs have a
    // different effective rate — printing the base rate there would lie).
    for (const pack of Array.from(ctx.el.querySelectorAll('.shop-pack'))) {
      expect(pack.textContent).not.toContain('≈ $');
      expect(pack.textContent).not.toContain('base rate');
    }
  });

  // ── Reference-price rules ────────────────────────────────────────────────

  it('allows ONLY the real à-la-carte reference on bundle cards — nothing fictitious anywhere', () => {
    const ctx = build({ bundles: ALL_BUNDLES, points: 2000 });
    openSingles(ctx);
    const text = ctx.el.textContent ?? '';
    // Never a "was $X" money reference — no pack or Pro price was ever higher.
    expect(text).not.toMatch(/\bwas\s*\$/i);
    // Strikethrough exists ONLY as the bundle cards' à-la-carte total, and
    // every struck value must be a REAL server-provided listPrice.
    const struck = Array.from(ctx.el.querySelectorAll('s, del, strike'));
    expect(struck.length).toBe(ALL_BUNDLES.length);
    const realListPrices = new Set(
      ALL_BUNDLES.map((b) => b.listPrice.toLocaleString('en-US')),
    );
    for (const s of struck) {
      expect(s.classList.contains('shop-bundle-card__list')).toBe(true);
      expect(realListPrices.has(s.textContent?.trim() ?? '')).toBe(true);
    }
    // "SAVE N%" claims live ONLY in the bundle-card save pill.
    const saveMatches = text.match(/save\s+\d+\s*%/gi) ?? [];
    const savePills = ctx.el.querySelectorAll('.shop-bundle-card__save');
    expect(saveMatches).toHaveLength(savePills.length);
    // Packs and the Pro card carry no discount claims at all.
    for (const node of Array.from(
      ctx.el.querySelectorAll('.shop-pack, .shop-pro'),
    )) {
      expect(node.textContent).not.toMatch(/\d+\s*%/);
      expect(node.querySelector('s, del, strike')).toBeNull();
    }
  });
});
