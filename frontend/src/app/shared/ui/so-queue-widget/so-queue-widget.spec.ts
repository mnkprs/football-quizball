/**
 * SoQueueWidgetComponent — spec (Step 3, queue widget).
 *
 * Covers:
 *  - displayState='hidden' → root element not rendered
 *  - displayState='searching' → searching subtree present (label, Leave button)
 *  - displayState='reserved' → reserved subtree (opponent, countdown, Tap to Play)
 *  - iAccepted=true → "Waiting for opponent" copy shown instead of Tap to Play
 *  - Tap-to-Play click calls QueueStateService.acceptMatch()
 *  - Leave click calls QueueStateService.leaveQueue()
 *  - Widget root has aria-live="polite" in searching state
 *  - Widget root has aria-live="assertive" in reserved state
 *  - Collapse button has an accessible name
 */

import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { signal, computed } from '@angular/core';
import { Router, NavigationEnd } from '@angular/router';
import { of, Subject } from 'rxjs';
import { SoQueueWidgetComponent } from './so-queue-widget';
import { QueueStateService } from '../../../core/queue-state.service';
import { ShellUiService } from '../../../core/shell-ui.service';
import type { QueueWidgetState, ActiveQueue } from '../../../core/queue-state.service';

// ---------------------------------------------------------------------------
// Helpers — minimal QueueStateService mock
// ---------------------------------------------------------------------------

interface MockQueueState {
  /** Writable signal used to drive displayState from tests */
  _displayState: ReturnType<typeof signal<QueueWidgetState>>;
  displayState: ReturnType<typeof computed<QueueWidgetState>>;
  widgetState: ReturnType<typeof signal<QueueWidgetState>>;
  activeQueue: ReturnType<typeof signal<ActiveQueue | null>>;
  opponentUsername: ReturnType<typeof signal<string | null>>;
  countdownSeconds: ReturnType<typeof signal<number>>;
  elapsedSeconds: ReturnType<typeof signal<number>>;
  elapsedLabel: ReturnType<typeof computed<string>>;
  iAccepted: ReturnType<typeof signal<boolean>>;
  leaveQueue: ReturnType<typeof vi.fn>;
  acceptMatch: ReturnType<typeof vi.fn>;
}

function buildMockQueue(): MockQueueState {
  const _displayState = signal<QueueWidgetState>('hidden');
  return {
    _displayState,
    displayState: computed(() => _displayState()),
    widgetState: signal<QueueWidgetState>('hidden'),
    activeQueue: signal<ActiveQueue | null>(null),
    opponentUsername: signal<string | null>(null),
    countdownSeconds: signal(10),
    elapsedSeconds: signal(0),
    elapsedLabel: computed(() => '0:00'),
    iAccepted: signal(false),
    leaveQueue: vi.fn().mockResolvedValue(undefined),
    acceptMatch: vi.fn().mockResolvedValue(undefined),
  };
}

// ---------------------------------------------------------------------------
// Component setup
// ---------------------------------------------------------------------------

interface SetupResult {
  fixture: ComponentFixture<SoQueueWidgetComponent>;
  component: SoQueueWidgetComponent;
  mockQueue: MockQueueState;
}

/**
 * Creates a TestBed for SoQueueWidgetComponent with a fully mocked
 * QueueStateService. Pass `hintShown: true` to suppress the first-time
 * hint effect (which schedules window.setTimeout and interferes with tests).
 */
function setupWidget(opts: { hintShown?: boolean } = {}): SetupResult {
  // Seed localStorage so the hint-shown effect early-returns in the constructor.
  if (opts.hintShown !== false) {
    localStorage.setItem(
      'so-queue-widget:state',
      JSON.stringify({ expandedPos: { x: 0, y: 0 }, collapsedPos: { x: 0, y: 0 }, isCollapsed: false, hintShown: true }),
    );
  }

  const mockQueue = buildMockQueue();
  const routerEvents$ = new Subject<unknown>();

  TestBed.configureTestingModule({
    imports: [SoQueueWidgetComponent],
    providers: [
      {
        provide: QueueStateService,
        useValue: mockQueue,
      },
      {
        provide: ShellUiService,
        useValue: {
          showTopNavBar: signal(false),
        },
      },
      {
        provide: Router,
        useValue: {
          url: '/',
          events: routerEvents$.asObservable(),
        },
      },
    ],
  });

  const fixture = TestBed.createComponent(SoQueueWidgetComponent);
  const component = fixture.componentInstance;
  return { fixture, component, mockQueue };
}

// ---------------------------------------------------------------------------
// displayState='hidden'
// ---------------------------------------------------------------------------

describe('SoQueueWidgetComponent — displayState="hidden"', () => {
  afterEach(() => {
    localStorage.removeItem('so-queue-widget:state');
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('does not render the widget root element', () => {
    const { fixture } = setupWidget();
    fixture.detectChanges();

    const root = fixture.nativeElement.querySelector('.so-queue-widget');
    expect(root).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// displayState='searching'
// ---------------------------------------------------------------------------

describe('SoQueueWidgetComponent — displayState="searching"', () => {
  afterEach(() => {
    localStorage.removeItem('so-queue-widget:state');
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  function setupSearching(): SetupResult {
    const result = setupWidget();
    const { mockQueue, fixture } = result;

    mockQueue._displayState.set('searching');
    mockQueue.widgetState.set('searching');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });

    fixture.detectChanges();
    return result;
  }

  it('renders the widget root element', () => {
    const { fixture } = setupSearching();
    const root = fixture.nativeElement.querySelector('.so-queue-widget');
    expect(root).not.toBeNull();
  });

  it('renders the searching label with elapsed time', () => {
    const { fixture } = setupSearching();
    const label = fixture.nativeElement.querySelector('.so-queue-widget__label');
    expect(label).not.toBeNull();
    expect(label.textContent).toContain('queue');
    expect(label.textContent).toMatch(/\d:\d{2}/);
  });

  it('renders a Leave button in the expanded strip', () => {
    const { fixture } = setupSearching();
    // Leave is rendered inside so-button which renders a native button
    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
    const leaveBtn = buttons.find(b => b.textContent?.trim() === 'Leave');
    expect(leaveBtn).not.toBeUndefined();
  });

  it('widget root has aria-live="polite" in searching state', () => {
    const { fixture } = setupSearching();
    const root = fixture.nativeElement.querySelector('.so-queue-widget');
    expect(root.getAttribute('aria-live')).toBe('polite');
  });
});

// ---------------------------------------------------------------------------
// displayState='reserved'
// ---------------------------------------------------------------------------

describe('SoQueueWidgetComponent — displayState="reserved"', () => {
  afterEach(() => {
    localStorage.removeItem('so-queue-widget:state');
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  function setupReserved(iAccepted = false): SetupResult {
    const result = setupWidget();
    const { mockQueue, fixture } = result;

    mockQueue._displayState.set('reserved');
    mockQueue.widgetState.set('reserved');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });
    mockQueue.opponentUsername.set('Rival_99');
    mockQueue.countdownSeconds.set(7);
    mockQueue.iAccepted.set(iAccepted);

    fixture.detectChanges();
    return result;
  }

  it('renders the opponent name in the reserved strip', () => {
    const { fixture } = setupReserved();
    const opponent = fixture.nativeElement.querySelector('.so-queue-widget__opponent');
    expect(opponent).not.toBeNull();
    expect(opponent.textContent).toContain('Rival_99');
  });

  it('renders the countdown in the reserved strip', () => {
    const { fixture } = setupReserved();
    const countdown = fixture.nativeElement.querySelector('.so-queue-widget__countdown');
    expect(countdown).not.toBeNull();
    expect(countdown.textContent).toContain('7');
  });

  it('renders Tap to Play button when iAccepted is false', () => {
    const { fixture } = setupReserved(false);
    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
    const tapBtn = buttons.find(b => b.textContent?.toLowerCase().includes('tap'));
    expect(tapBtn).not.toBeUndefined();
  });

  it('shows "Waiting for opponent" copy when iAccepted is true', () => {
    const { fixture } = setupReserved(true);
    const statusEl = fixture.nativeElement.querySelector('.so-queue-widget__status');
    expect(statusEl).not.toBeNull();
    expect(statusEl.textContent?.toLowerCase()).toContain('waiting');
  });

  it('does NOT show Tap to Play button when iAccepted is true', () => {
    const { fixture } = setupReserved(true);
    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
    const tapBtn = buttons.find(b => b.textContent?.toLowerCase().includes('tap'));
    expect(tapBtn).toBeUndefined();
  });

  it('widget root has aria-live="assertive" in reserved state', () => {
    const { fixture } = setupReserved();
    const root = fixture.nativeElement.querySelector('.so-queue-widget');
    expect(root.getAttribute('aria-live')).toBe('assertive');
  });
});

// ---------------------------------------------------------------------------
// Click interactions
// ---------------------------------------------------------------------------

describe('SoQueueWidgetComponent — click interactions', () => {
  afterEach(() => {
    localStorage.removeItem('so-queue-widget:state');
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('onAccept() calls QueueStateService.acceptMatch()', () => {
    const { component, mockQueue } = setupWidget();
    component.onAccept();
    expect(mockQueue.acceptMatch).toHaveBeenCalledTimes(1);
  });

  it('onLeave() calls QueueStateService.leaveQueue()', () => {
    const { component, mockQueue } = setupWidget();
    component.onLeave();
    expect(mockQueue.leaveQueue).toHaveBeenCalledTimes(1);
  });

  it('clicking the Leave button in the DOM calls QueueStateService.leaveQueue()', () => {
    const result = setupWidget();
    const { mockQueue, fixture } = result;

    mockQueue._displayState.set('searching');
    mockQueue.widgetState.set('searching');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });
    fixture.detectChanges();

    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
    const leaveBtn = buttons.find(b => b.textContent?.trim() === 'Leave');
    expect(leaveBtn).not.toBeUndefined();
    leaveBtn!.click();
    expect(mockQueue.leaveQueue).toHaveBeenCalled();
  });

  it('clicking the Accept button in the DOM calls QueueStateService.acceptMatch()', () => {
    const result = setupWidget();
    const { mockQueue, fixture } = result;

    mockQueue._displayState.set('reserved');
    mockQueue.widgetState.set('reserved');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });
    mockQueue.opponentUsername.set('Rival_99');
    mockQueue.countdownSeconds.set(7);
    mockQueue.iAccepted.set(false);
    fixture.detectChanges();

    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
    const acceptBtn = buttons.find(b => b.textContent?.toLowerCase().includes('tap'));
    expect(acceptBtn).not.toBeUndefined();
    acceptBtn!.click();
    expect(mockQueue.acceptMatch).toHaveBeenCalled();
  });

  it('collapse button in expanded mode has a non-empty aria-label', () => {
    const result = setupWidget();
    const { mockQueue, fixture } = result;

    mockQueue._displayState.set('searching');
    mockQueue.widgetState.set('searching');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });

    fixture.detectChanges();

    const collapseBtn: HTMLButtonElement | null =
      fixture.nativeElement.querySelector('.so-queue-widget__collapse-btn');
    expect(collapseBtn).not.toBeNull();
    const label = collapseBtn!.getAttribute('aria-label') ?? collapseBtn!.textContent?.trim() ?? '';
    expect(label.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Accessibility
// ---------------------------------------------------------------------------

describe('SoQueueWidgetComponent — accessibility', () => {
  afterEach(() => {
    localStorage.removeItem('so-queue-widget:state');
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('widget root carries role="status" attribute', () => {
    const result = setupWidget();
    const { mockQueue, fixture } = result;

    mockQueue._displayState.set('searching');
    mockQueue.widgetState.set('searching');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });
    fixture.detectChanges();

    const root = fixture.nativeElement.querySelector('.so-queue-widget');
    expect(root.getAttribute('role')).toBe('status');
  });

  it('widget root has a non-empty aria-label in searching state', () => {
    const result = setupWidget();
    const { mockQueue, fixture } = result;

    mockQueue._displayState.set('searching');
    mockQueue.widgetState.set('searching');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });
    fixture.detectChanges();

    const root = fixture.nativeElement.querySelector('.so-queue-widget');
    const ariaLabel = root.getAttribute('aria-label') ?? '';
    expect(ariaLabel.length).toBeGreaterThan(0);
  });

  it('widget root has a non-empty aria-label in reserved state', () => {
    const result = setupWidget();
    const { mockQueue, fixture } = result;

    mockQueue._displayState.set('reserved');
    mockQueue.widgetState.set('reserved');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });
    mockQueue.opponentUsername.set('Rival_99');
    mockQueue.countdownSeconds.set(7);
    fixture.detectChanges();

    const root = fixture.nativeElement.querySelector('.so-queue-widget');
    const ariaLabel = root.getAttribute('aria-label') ?? '';
    expect(ariaLabel.length).toBeGreaterThan(0);
    expect(ariaLabel.toLowerCase()).toContain('rival_99');
  });

  it('countdown span in expanded reserved mode has aria-hidden="true"', () => {
    const result = setupWidget();
    const { mockQueue, fixture } = result;

    mockQueue._displayState.set('reserved');
    mockQueue.widgetState.set('reserved');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });
    mockQueue.opponentUsername.set('Rival_99');
    mockQueue.countdownSeconds.set(7);
    fixture.detectChanges();

    const countdown = fixture.nativeElement.querySelector('.so-queue-widget__countdown');
    // The countdown is aria-hidden because the root element carries the live region
    expect(countdown.getAttribute('aria-hidden')).toBe('true');
  });
});

// ---------------------------------------------------------------------------
// toggleCollapsed
// ---------------------------------------------------------------------------

describe('SoQueueWidgetComponent — collapse/expand', () => {
  afterEach(() => {
    localStorage.removeItem('so-queue-widget:state');
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('isCollapsed() starts as false (defaults from localStorage state)', () => {
    const { component, fixture } = setupWidget();
    fixture.detectChanges();
    expect(component.isCollapsed()).toBe(false);
  });

  it('toggleCollapsed() flips isCollapsed to true', () => {
    const { component, fixture } = setupWidget();
    fixture.detectChanges();

    component.toggleCollapsed();
    expect(component.isCollapsed()).toBe(true);
  });

  it('toggleCollapsed() twice returns to expanded (false)', () => {
    const { component, fixture } = setupWidget();
    fixture.detectChanges();

    component.toggleCollapsed();
    component.toggleCollapsed();
    expect(component.isCollapsed()).toBe(false);
  });

  it('collapsed badge button has a non-empty aria-label in searching state', () => {
    const result = setupWidget();
    const { mockQueue, component, fixture } = result;

    mockQueue._displayState.set('searching');
    mockQueue.widgetState.set('searching');
    mockQueue.activeQueue.set({ gameId: 'g-1', gameType: 'logo', joinedAt: Date.now() });
    component.toggleCollapsed(); // collapse first
    fixture.detectChanges();

    const badgeBtn: HTMLButtonElement | null =
      fixture.nativeElement.querySelector('.so-queue-widget__badge-btn');
    expect(badgeBtn).not.toBeNull();
    const label = badgeBtn!.getAttribute('aria-label') ?? '';
    expect(label.length).toBeGreaterThan(0);
  });
});
