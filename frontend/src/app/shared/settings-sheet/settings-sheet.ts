import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  Injector,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { A11yModule } from '@angular/cdk/a11y';
import { AuthService } from '../../core/auth.service';
import { ProService } from '../../core/pro.service';
import { LanguageService } from '../../core/language.service';
import { SettingsSheetService } from '../../core/settings-sheet.service';
import { ConfirmModalComponent } from '../confirm-modal/confirm-modal';
import { environment } from '../../../environments/environment';
import { BUILD_INFO } from '../../core/build-info';
import { AdService, type AdDiagnostics } from '../../core/ad.service';
import * as Sentry from '@sentry/angular';

/** Taps on the build footer required to reveal the hidden ad-diagnostics panel. */
const DEBUG_TAP_THRESHOLD = 7;

/**
 * Full-screen settings sheet — canonical home for account-level actions.
 * Triggered globally via SettingsSheetService.open() (today: navbar cog).
 *
 * Owns: subscription mgmt, support link, legal & data (privacy / terms /
 * contact / data export), sign-out (with confirm + busy state), and account
 * deletion (with inline subtext + confirm + busy state).
 *
 * Also hosts a hidden ad-diagnostics panel (tap the build footer 7×) used to
 * triage "no ads" on TestFlight/Play builds where there's no Mac, Xcode, Web
 * Inspector, or Firebase DebugView to read native state from.
 *
 * Mounted once by <app-top-nav> so it's available on every shell route.
 */
@Component({
  selector: 'app-settings-sheet',
  standalone: true,
  imports: [RouterLink, A11yModule, ConfirmModalComponent],
  templateUrl: './settings-sheet.html',
  styleUrl: './settings-sheet.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingsSheetComponent implements OnInit {
  auth = inject(AuthService);
  pro = inject(ProService);
  lang = inject(LanguageService);
  private router = inject(Router);
  private http = inject(HttpClient);
  private settings = inject(SettingsSheetService);
  private injector = inject(Injector);
  private adService = inject(AdService);

  readonly open = signal(false);
  readonly buyMeACoffeeUrl = environment.buyMeACoffeeUrl;
  readonly contactEmail = environment.reportEmail;
  readonly contactHref = computed(() =>
    this.contactEmail ? `mailto:${this.contactEmail}` : 'mailto:',
  );

  // Sign-out state
  readonly signingOut = signal(false);

  // Delete state
  readonly showDeleteConfirm = signal(false);
  readonly deleting = signal(false);
  readonly deleteError = signal<string | null>(null);

  // Export state
  readonly exporting = signal(false);
  readonly exportError = signal<string | null>(null);

  // Build info — public version (`environment.appVersion`, store-facing) and
  // internal build number (root /VERSION, regenerated each prebuild via
  // scripts/sync-build-info.js). `production: false` surfaces dev/TestFlight
  // builds in the footer so support tickets can be triaged at a glance.
  readonly appVersion = environment.appVersion;
  readonly buildNumber = BUILD_INFO.buildNumber;
  readonly isProduction = environment.production;

  // ── Hidden ad-diagnostics panel ──────────────────────────────────────
  private buildTaps = 0;
  readonly showDebug = signal(false);
  readonly diagnostics = signal<AdDiagnostics | null>(null);

  /**
   * Show the "Manage ad consent" entry only for EEA/UK users for whom UMP
   * privacy options are available (i.e. who have been through the consent flow).
   * Bound to AdService's signal so it reacts once consent info loads at startup.
   */
  readonly canManageAdConsent = this.adService.privacyOptionsAvailable;
  readonly adActionBusy = signal(false);
  readonly adActionResult = signal<string | null>(null);

  // ── Sentry self-test (debug panel) ───────────────────────────────────
  // Lets us confirm error reporting from a real device/build without a
  // console: the button reports whether the SDK initialised in THIS build
  // (DSN present) and whether an event actually flushed to Sentry.
  readonly sentryBusy = signal(false);
  readonly sentryStatus = signal<string | null>(null);

  /** Flattened, display-ready diagnostics rows for the panel. */
  readonly diagnosticsRows = computed<{ label: string; value: string }[]>(() => {
    const d = this.diagnostics();
    if (!d) return [];
    const fmt = (v: unknown): string => (v === null || v === undefined ? '—' : String(v));
    const bootInit =
      d.bootInitOk === null ? 'never finished (hung?)' : d.bootInitOk ? 'ok' : 'FAILED';
    return [
      { label: 'platform', value: fmt(d.platform) },
      { label: 'native', value: fmt(d.native) },
      { label: 'production', value: fmt(d.production) },
      { label: 'forceTestAds', value: fmt(d.forceTestAds) },
      { label: 'boot init', value: bootInit },
      { label: 'boot ATT', value: fmt(d.bootAttStatus) },
      { label: 'boot error', value: fmt(d.bootInitError) },
      { label: 'initialized (live)', value: fmt(d.initialized) },
      { label: 'adLoaded', value: fmt(d.adLoaded) },
      { label: 'ATT status (live)', value: fmt(d.attStatus) },
      { label: 'ad unit', value: fmt(d.adUnitId) },
      { label: 'init error', value: fmt(d.lastInitError) },
      { label: 'load error', value: fmt(d.lastLoadError) },
      { label: 'isPro', value: fmt(d.isPro) },
      { label: 'firstSession', value: fmt(d.firstSession) },
    ];
  });

  ngOnInit(): void {
    // React to global open requests. Skip the initial 0 emission.
    let lastSeen = this.settings.openTrigger();
    effect(() => {
      const t = this.settings.openTrigger();
      if (t !== lastSeen) {
        lastSeen = t;
        this.openSheet();
      }
    }, { injector: this.injector });
  }

  openSheet(): void {
    this.deleteError.set(null);
    this.exportError.set(null);
    this.open.set(true);
  }

  closeSheet(): void {
    if (this.deleting() || this.signingOut() || this.exporting()) return;
    this.open.set(false);
    this.showDeleteConfirm.set(false);
    // Re-arm the hidden debug gesture for next open.
    this.showDebug.set(false);
    this.buildTaps = 0;
    this.adActionResult.set(null);
    this.sentryStatus.set(null);
  }

  managePro(): void {
    this.pro.showUpgradeModal.set(true);
    this.closeSheet();
  }

  // ── Sign out ─────────────────────────────────────────────────────────
  async signOut(): Promise<void> {
    if (this.signingOut()) return;
    this.signingOut.set(true);
    try {
      await this.auth.signOut();
      this.open.set(false);
      this.router.navigate(['/']);
    } finally {
      this.signingOut.set(false);
    }
  }

  // ── Delete account ───────────────────────────────────────────────────
  requestDelete(): void {
    this.deleteError.set(null);
    this.showDeleteConfirm.set(true);
  }

  cancelDelete(): void {
    this.showDeleteConfirm.set(false);
  }

  async confirmDelete(): Promise<void> {
    this.deleting.set(true);
    this.deleteError.set(null);
    try {
      const token = this.auth.accessToken();
      await firstValueFrom(
        this.http.delete(`${environment.apiUrl}/api/profile/account`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      await this.auth.signOut();
      this.showDeleteConfirm.set(false);
      this.open.set(false);
      this.router.navigate(['/']);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete account. Please try again.';
      this.deleteError.set(msg);
    } finally {
      this.deleting.set(false);
    }
  }

  // ── Export data ──────────────────────────────────────────────────────
  async exportMyData(): Promise<void> {
    if (this.exporting()) return;
    this.exporting.set(true);
    this.exportError.set(null);
    try {
      const token = this.auth.accessToken();
      const data = await firstValueFrom(
        this.http.get<Record<string, unknown>>(`${environment.apiUrl}/api/profile/export`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const stamp = new Date().toISOString().slice(0, 10);
      a.download = `stepover-data-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      this.exportError.set(this.lang.t().settingsExportError);
    } finally {
      this.exporting.set(false);
    }
  }

  /** Re-open the UMP privacy options form so the user can change ad consent. */
  async manageAdConsent(): Promise<void> {
    await this.adService.showPrivacyOptions();
  }

  // ── Hidden ad-diagnostics panel ──────────────────────────────────────
  /** Count taps on the build footer; reveal the debug panel at the threshold. */
  onBuildTap(): void {
    if (this.showDebug()) return;
    this.buildTaps++;
    if (this.buildTaps >= DEBUG_TAP_THRESHOLD) {
      this.buildTaps = 0;
      this.showDebug.set(true);
      this.refreshDiagnostics();
    }
  }

  /** Snapshot the current ad diagnostics into the panel. */
  refreshDiagnostics(): void {
    this.diagnostics.set(this.adService.getDiagnostics());
  }

  /** Toggle the per-device force-test-ads override and refresh the snapshot. */
  async toggleForceTestAds(): Promise<void> {
    if (this.adActionBusy()) return;
    this.adActionBusy.set(true);
    this.adActionResult.set(null);
    try {
      const current = this.diagnostics()?.forceTestAds ?? false;
      await this.adService.setForceTestAds(!current);
      this.adActionResult.set(`Force test ads ${!current ? 'ON' : 'OFF'}`);
      this.refreshDiagnostics();
    } finally {
      this.adActionBusy.set(false);
    }
  }

  /** Force a gate-bypassing test interstitial — the deterministic pipeline check. */
  async runShowTestAd(): Promise<void> {
    if (this.adActionBusy()) return;
    this.adActionBusy.set(true);
    this.adActionResult.set('Loading test ad…');
    try {
      const r = await this.adService.showTestInterstitialNow();
      this.adActionResult.set(r.ok ? 'Test ad shown ✓' : `Failed: ${r.error}`);
      this.refreshDiagnostics();
    } finally {
      this.adActionBusy.set(false);
    }
  }

  /**
   * Fire a test error through Sentry and report exactly what happened.
   *
   * Three outcomes, each a distinct diagnosis:
   * - no client → SDK never initialised (empty DSN). Expected on dev/localhost;
   *   if seen on the deployed build, the prod DSN isn't reaching the bundle.
   * - flushed → event left the device. Search the returned id in Sentry.
   * - flush timed out → captured locally but the network POST didn't land
   *   (ad blocker, offline, or DSN region mismatch).
   *
   * We `captureException` (not a raw `throw`) so the event id and flush result
   * are observable in-panel; the throw → GlobalErrorHandler → Sentry path is
   * already wired, this verifies the SDK itself can reach Sentry.
   */
  async runSentryTest(): Promise<void> {
    if (this.sentryBusy()) return;
    this.sentryBusy.set(true);
    this.sentryStatus.set('Sending test event…');
    try {
      if (!Sentry.getClient()) {
        this.sentryStatus.set(
          'Not initialised — no DSN in this build. Expected on dev/localhost; test on the deployed build.',
        );
        return;
      }
      const env = this.isProduction ? 'production' : 'development';
      const eventId = Sentry.captureException(new Error('Sentry Test Error'));
      const flushed = await Sentry.flush(2000);
      this.sentryStatus.set(
        flushed
          ? `Sent ✓ — event ${eventId} (env: ${env}). Search this id in the stepovr-frontend project.`
          : `Captured ${eventId} but flush timed out — transport blocked (ad blocker / offline / region).`,
      );
    } finally {
      this.sentryBusy.set(false);
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.showDeleteConfirm()) return;
    if (this.open()) this.closeSheet();
  }
}
