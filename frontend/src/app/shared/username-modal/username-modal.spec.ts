/**
 * UsernameModalComponent unit tests — Step 6 of the onboarding-country-bio plan.
 *
 * Strategy:
 *   - All six injected services are stubbed with vi.fn() / signals.
 *   - ScrollLockService stub prevents DOM side-effects in jsdom.
 *   - Component properties (username, countryCode, bio) are set directly —
 *     no FormsModule event simulation needed for unit assertions.
 *   - Tests call methods directly on the component instance.
 *
 * Coverage targets:
 *   isValid()         — 7 cases
 *   submit()          — happy path + error paths
 *   onCountryChange() — clears countryError
 *   onBioInput()      — sets/clears bioError
 *   onInput()         — fieldError guard (needed for line coverage)
 *   submit() guard    — no-op when invalid or already loading
 *   countryError      — H1: set on submit with blank country
 *   aria-describedby  — H2: conditional binding on country select
 */

import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';
import { vi } from 'vitest';
import { UsernameModalComponent } from './username-modal';
import { UsernameModalService } from '../../core/username-modal.service';
import { ProfileApiService } from '../../core/profile-api.service';
import { ProfileStore } from '../../core/profile-store.service';
import { AuthService } from '../../core/auth.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ScrollLockService } from '../../core/scroll-lock.service';

// ---------------------------------------------------------------------------
// Stub factories
// ---------------------------------------------------------------------------

function makeModalServiceStub() {
  return { close: vi.fn() };
}

function makeProfileApiStub(resolvedValue: unknown = undefined, rejectedWith?: unknown) {
  const impl =
    rejectedWith !== undefined
      ? vi.fn().mockRejectedValue(rejectedWith)
      : vi.fn().mockResolvedValue(resolvedValue);
  return { setProfileSetup: impl };
}

function makeProfileStoreStub() {
  return { refresh: vi.fn().mockResolvedValue(undefined) };
}

function makeAuthStub() {
  return {
    refreshUserMetadata: vi.fn().mockResolvedValue(undefined),
    accessToken: signal<string | null>('test-token'),
  };
}

function makeAnalyticsStub() {
  return { track: vi.fn() };
}

function makeScrollLockStub() {
  return { acquireForLifetime: vi.fn() };
}

// ---------------------------------------------------------------------------
// TestBed builder
// ---------------------------------------------------------------------------

interface BuildOpts {
  apiReject?: unknown;
}

function buildComponent(opts: BuildOpts = {}) {
  const modalSvc = makeModalServiceStub();
  const profileApi = makeProfileApiStub(undefined, opts.apiReject);
  const profileStore = makeProfileStoreStub();
  const auth = makeAuthStub();
  const analytics = makeAnalyticsStub();
  const scrollLock = makeScrollLockStub();

  TestBed.configureTestingModule({
    imports: [UsernameModalComponent],
    providers: [
      provideRouter([]),
      { provide: UsernameModalService, useValue: modalSvc },
      { provide: ProfileApiService, useValue: profileApi },
      { provide: ProfileStore, useValue: profileStore },
      { provide: AuthService, useValue: auth },
      { provide: AnalyticsService, useValue: analytics },
      { provide: ScrollLockService, useValue: scrollLock },
    ],
  });

  const fixture = TestBed.createComponent(UsernameModalComponent);
  const component = fixture.componentInstance;
  // Leaderboard consent is a required gate (guideline 5.1.2). Default it to
  // checked so the pre-existing username/country/bio tests keep exercising
  // their own concern; the consent gate has dedicated tests below.
  component.consent = true;

  return { fixture, component, modalSvc, profileApi, profileStore, auth, analytics };
}

// ---------------------------------------------------------------------------
// isValid()
// ---------------------------------------------------------------------------

describe('UsernameModalComponent — isValid()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('returns false when username is invalid even if country is GR', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'ab'; // too short (< 3 chars)
    component.countryCode = 'GR';
    component.bio = '';

    // Assert
    expect(component.isValid()).toBe(false);
  });

  it('returns false when username is valid but country is empty', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'validuser';
    component.countryCode = '';
    component.bio = '';

    // Assert
    expect(component.isValid()).toBe(false);
  });

  it('returns false when country is lowercase (gr)', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'validuser';
    component.countryCode = 'gr';
    component.bio = '';

    // Assert
    expect(component.isValid()).toBe(false);
  });

  it('returns false when country is 3 chars (GBR)', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'validuser';
    component.countryCode = 'GBR';
    component.bio = '';

    // Assert
    expect(component.isValid()).toBe(false);
  });

  it('returns false when bio.trim().length > 160', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'validuser';
    component.countryCode = 'GR';
    component.bio = 'x'.repeat(161);

    // Assert
    expect(component.isValid()).toBe(false);
  });

  it('returns true when username valid AND country matches /^[A-Z]{2}$/ AND bio is empty', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'validuser';
    component.countryCode = 'GR';
    component.bio = '';

    // Assert
    expect(component.isValid()).toBe(true);
  });

  it('returns true when username valid AND country valid AND bio is exactly 160 chars', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'validuser';
    component.countryCode = 'US';
    component.bio = 'x'.repeat(160);

    // Assert
    expect(component.isValid()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// submit() — happy path
// ---------------------------------------------------------------------------

describe('UsernameModalComponent — submit() happy path', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('calls profileApi.setProfileSetup with trimmed username, country_code, and trimmed bio', async () => {
    // Arrange
    const { component, profileApi } = buildComponent();
    component.username = '  alice  ';
    component.countryCode = 'GR';
    component.bio = '  My bio  ';

    // Act
    await component.submit();

    // Assert
    expect(profileApi.setProfileSetup).toHaveBeenCalledWith({
      username: 'alice',
      country_code: 'GR',
      bio: 'My bio',
      leaderboard_consent: true,
    });
  });

  // Guideline 5.1.2: the ticked consent must actually reach the server — it is
  // what stamps profiles.leaderboard_consent_at, and every public leaderboard
  // query filters on that stamp. A submit that dropped the flag would leave the
  // gate client-side only, which is exactly what App Review rejected.
  it('sends leaderboard_consent so the server can authorise publication', async () => {
    const { component, profileApi } = buildComponent();
    component.username = 'alice';
    component.countryCode = 'GR';

    await component.submit();

    expect(profileApi.setProfileSetup).toHaveBeenCalledWith(
      expect.objectContaining({ leaderboard_consent: true }),
    );
  });

  it('passes null for bio when bio is empty string', async () => {
    // Arrange
    const { component, profileApi } = buildComponent();
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(profileApi.setProfileSetup).toHaveBeenCalledWith(expect.objectContaining({ bio: null }));
  });

  it('passes null for bio when bio is whitespace-only', async () => {
    // Arrange
    const { component, profileApi } = buildComponent();
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '   ';

    // Act
    await component.submit();

    // Assert
    expect(profileApi.setProfileSetup).toHaveBeenCalledWith(expect.objectContaining({ bio: null }));
  });

  it('tracks analytics.track("username_set") with has_bio true when bio is provided', async () => {
    // Arrange
    const { component, analytics } = buildComponent();
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = 'footballer from athens';

    // Act
    await component.submit();

    // Assert
    expect(analytics.track).toHaveBeenCalledWith('username_set', {
      has_bio: true,
      country: 'GR',
    });
  });

  it('tracks analytics.track("username_set") with has_bio false when bio is empty', async () => {
    // Arrange
    const { component, analytics } = buildComponent();
    component.username = 'alice';
    component.countryCode = 'US';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(analytics.track).toHaveBeenCalledWith('username_set', {
      has_bio: false,
      country: 'US',
    });
  });

  it('calls profileStore.refresh() after successful submit', async () => {
    // Arrange
    const { component, profileStore } = buildComponent();
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(profileStore.refresh).toHaveBeenCalled();
  });

  it('calls auth.refreshUserMetadata with trimmed username after success', async () => {
    // Arrange
    const { component, auth } = buildComponent();
    component.username = '  bob_1  ';
    component.countryCode = 'GB';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(auth.refreshUserMetadata).toHaveBeenCalledWith({ username: 'bob_1' });
  });

  it('calls modalService.close() after successful submit', async () => {
    // Arrange
    const { component, modalSvc } = buildComponent();
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(modalSvc.close).toHaveBeenCalled();
  });

  it('loading() returns false after successful submit', async () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(component.loading()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// submit() — error paths
// ---------------------------------------------------------------------------

describe('UsernameModalComponent — submit() error paths', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets serverError to "Username already taken" on 409', async () => {
    // Arrange
    const { component } = buildComponent({ apiReject: { status: 409 } });
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(component.serverError()).toBe('Username already taken — try another');
  });

  it("sets serverError containing \"Couldn't save username\" on network error", async () => {
    // Arrange
    const { component } = buildComponent({ apiReject: new Error('Network failure') });
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(component.serverError()).toContain('save username');
  });

  it('loading() returns false after error', async () => {
    // Arrange
    const { component } = buildComponent({ apiReject: { status: 500 } });
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(component.loading()).toBe(false);
  });

  it('does not call modalService.close() on error', async () => {
    // Arrange
    const { component, modalSvc } = buildComponent({ apiReject: { status: 409 } });
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(modalSvc.close).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// submit() — no-op guard
// ---------------------------------------------------------------------------

describe('UsernameModalComponent — submit() guard', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('does not call profileApi when form is invalid', async () => {
    // Arrange
    const { component, profileApi } = buildComponent();
    component.username = 'ab'; // too short
    component.countryCode = 'GR';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(profileApi.setProfileSetup).not.toHaveBeenCalled();
  });

  it('does not call profileApi when already loading', async () => {
    // Arrange
    const { component, profileApi } = buildComponent();
    component.username = 'alice';
    component.countryCode = 'GR';
    component.bio = '';
    component.loading.set(true);

    // Act
    await component.submit();

    // Assert
    expect(profileApi.setProfileSetup).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Validation handlers
// ---------------------------------------------------------------------------

describe('UsernameModalComponent — onCountryChange()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('clears countryError', () => {
    // Arrange
    const { component } = buildComponent();
    component.countryError.set('Please select a country');

    // Act
    component.onCountryChange();

    // Assert
    expect(component.countryError()).toBeNull();
  });
});

describe('UsernameModalComponent — onBioInput()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets bioError when bio exceeds 160 chars', () => {
    // Arrange
    const { component } = buildComponent();
    component.bio = 'x'.repeat(161);

    // Act
    component.onBioInput();

    // Assert
    expect(component.bioError()).toBeTruthy();
    expect(component.bioError()).toContain('160');
  });

  it('clears bioError when bio is back under 160 chars', () => {
    // Arrange
    const { component } = buildComponent();
    component.bio = 'x'.repeat(161);
    component.onBioInput();
    expect(component.bioError()).not.toBeNull();

    component.bio = 'x'.repeat(160);

    // Act
    component.onBioInput();

    // Assert
    expect(component.bioError()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// onInput() — line coverage for fieldError branches
// ---------------------------------------------------------------------------

describe('UsernameModalComponent — onInput()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets fieldError when username is non-empty but shorter than 3 chars', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'ab';

    // Act
    component.onInput();

    // Assert
    expect(component.fieldError()).toContain('3');
  });

  it('sets fieldError when username contains invalid characters', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'alice!';

    // Act
    component.onInput();

    // Assert
    expect(component.fieldError()).toBeTruthy();
  });

  it('clears fieldError when username is valid', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'valid_user';

    // Act
    component.onInput();

    // Assert
    expect(component.fieldError()).toBeNull();
  });

  it('clears serverError when onInput is called', () => {
    // Arrange
    const { component } = buildComponent();
    component.serverError.set('Some server error');
    component.username = 'alice';

    // Act
    component.onInput();

    // Assert
    expect(component.serverError()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// H1: countryError signal is set on submit with blank countryCode
// ---------------------------------------------------------------------------

describe('UsernameModalComponent — countryError on submit', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets countryError when submit is attempted with blank countryCode', async () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'validuser';
    component.countryCode = '';
    component.bio = '';

    // Act
    await component.submit();

    // Assert
    expect(component.countryError()).not.toBeNull();
    expect(component.countryError()).toMatch(/country/i);
  });

  it('clears countryError when a country is subsequently selected', async () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'validuser';
    component.countryCode = '';
    component.bio = '';
    await component.submit();
    expect(component.countryError()).not.toBeNull(); // pre-condition

    // Act
    component.countryCode = 'GR';
    component.onCountryChange();

    // Assert
    expect(component.countryError()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// H2: aria-describedby on country select is conditional
// ---------------------------------------------------------------------------

describe('UsernameModalComponent — aria-describedby on country select', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('aria-describedby is null when countryError is null', () => {
    // Arrange
    const { fixture, component } = buildComponent();
    component.countryError.set(null);
    fixture.detectChanges();

    // Act
    const select = fixture.debugElement.query(By.css('#um-country'))
      ?.nativeElement as HTMLSelectElement | null;

    // Assert
    expect(select).not.toBeNull();
    expect(select!.getAttribute('aria-describedby')).toBeNull();
  });

  it('aria-describedby is "um-country-hint" when countryError is set', () => {
    // Arrange
    const { fixture, component } = buildComponent();
    fixture.detectChanges();

    // Act
    component.countryError.set('Please select a country');
    fixture.detectChanges();

    // Assert
    const select = fixture.debugElement.query(By.css('#um-country'))
      ?.nativeElement as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    expect(select!.getAttribute('aria-describedby')).toBe('um-country-hint');
  });

  it('country hint paragraph is absent when countryError is null', () => {
    // Arrange
    const { fixture, component } = buildComponent();
    component.countryError.set(null);
    fixture.detectChanges();

    // Assert
    const hint = fixture.debugElement.query(By.css('[id="um-country-hint"]'));
    expect(hint).toBeNull();
  });

  it('country hint paragraph is present when countryError is non-null', () => {
    // Arrange
    const { fixture, component } = buildComponent();
    fixture.detectChanges();

    // Act
    component.countryError.set('Please select a country');
    fixture.detectChanges();

    // Assert
    const hint = fixture.debugElement.query(By.css('[id="um-country-hint"]'));
    expect(hint).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Consent gate (App Store guideline 5.1.2)
// ---------------------------------------------------------------------------

describe('UsernameModalComponent — consent gate (guideline 5.1.2)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('isValid() returns false when consent is unchecked, even if all else is valid', () => {
    // Arrange
    const { component } = buildComponent();
    component.username = 'validuser';
    component.countryCode = 'GR';
    component.bio = '';
    component.consent = false;

    // Assert
    expect(component.isValid()).toBe(false);
  });

  it('submit() sets consentError and does not call profileApi when consent is unchecked', async () => {
    // Arrange
    const { component, profileApi } = buildComponent();
    component.username = 'validuser';
    component.countryCode = 'GR';
    component.bio = '';
    component.consent = false;

    // Act
    await component.submit();

    // Assert
    expect(component.consentError()).not.toBeNull();
    expect(profileApi.setProfileSetup).not.toHaveBeenCalled();
  });

  it('onConsentChange() clears consentError once the box is checked', () => {
    // Arrange
    const { component } = buildComponent();
    component.consentError.set('Please agree before joining the leaderboard');
    component.consent = true;

    // Act
    component.onConsentChange();

    // Assert
    expect(component.consentError()).toBeNull();
  });

  it('renders the required consent checkbox in the template', () => {
    // Arrange
    const { fixture } = buildComponent();
    fixture.detectChanges();

    // Assert
    const checkbox = fixture.debugElement.query(By.css('#um-consent'));
    expect(checkbox).not.toBeNull();
  });
});
