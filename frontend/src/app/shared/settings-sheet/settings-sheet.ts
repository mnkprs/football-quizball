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

/**
 * Full-screen settings sheet — canonical home for account-level actions.
 * Triggered globally via SettingsSheetService.open() (today: navbar cog).
 *
 * Owns: subscription mgmt, support link, legal & data (privacy / terms /
 * contact / data export), sign-out (with confirm + busy state), and account
 * deletion (with inline subtext + confirm + busy state).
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

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.showDeleteConfirm()) return;
    if (this.open()) this.closeSheet();
  }
}
