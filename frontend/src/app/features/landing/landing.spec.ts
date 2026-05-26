import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { LandingComponent } from './landing';
import { MODES, FAQS, HOW_STEPS, BOARD_ROWS } from './content';

describe('LandingComponent', () => {
  let fixture: ComponentFixture<LandingComponent>;
  let el: HTMLElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LandingComponent],
      providers: [provideRouter([])],
    }).compileComponents();
    fixture = TestBed.createComponent(LandingComponent);
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
  });

  it('renders all three hero variants in the DOM', () => {
    expect(el.querySelector('[data-test="hero-a"]')).toBeTruthy();
    expect(el.querySelector('[data-test="hero-b"]')).toBeTruthy();
    expect(el.querySelector('[data-test="hero-c"]')).toBeTruthy();
  });

  it('sets data-hero="A" on the host by default', () => {
    expect(el.getAttribute('data-hero')).toBe('A');
  });

  it('uses the App Store URL from environment.stores', () => {
    const ios = el.querySelector('[data-test="store-apple"]') as HTMLAnchorElement;
    expect(ios).toBeTruthy();
    expect(ios.href).toContain('apps.apple.com');
  });

  it('uses the Play Store URL from environment.stores', () => {
    const android = el.querySelector('[data-test="store-google"]') as HTMLAnchorElement;
    expect(android).toBeTruthy();
    expect(android.href).toContain('play.google.com');
  });

  it('renders one mode-card per MODES entry (plus a coming-soon tile)', () => {
    const cards = el.querySelectorAll('[data-test="mode-card"]');
    expect(cards.length).toBe(MODES.length);
    expect(el.querySelector('.mode-card--ghost')).toBeTruthy();
  });

  it('renders the how-it-works section with all steps', () => {
    const steps = el.querySelectorAll('[data-test="how-step"]');
    expect(steps.length).toBe(HOW_STEPS.length);
  });

  it('renders the leaderboard with all board rows', () => {
    const rows = el.querySelectorAll('.board-row');
    expect(rows.length).toBe(BOARD_ROWS.length);
    expect(el.querySelector('.board-row--me')).toBeTruthy();
  });

  it('renders the FAQ with all entries', () => {
    const items = el.querySelectorAll('.faq-item');
    expect(items.length).toBe(FAQS.length);
  });

  it('renders the footer with terms and privacy links', () => {
    const footer = el.querySelector('[data-test="footer"]');
    expect(footer).toBeTruthy();
    expect(footer!.querySelector('a[href="/terms"]')).toBeTruthy();
    expect(footer!.querySelector('a[href="/privacy"]')).toBeTruthy();
  });

  it('renders the install bar (hidden initially)', () => {
    const bar = el.querySelector('.install-bar');
    expect(bar).toBeTruthy();
    expect(bar!.classList.contains('is-shown')).toBe(false);
  });
});
