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
});
