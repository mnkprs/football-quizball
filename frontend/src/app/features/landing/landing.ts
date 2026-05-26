import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  HostBinding,
  HostListener,
  OnDestroy,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { environment } from '../../../environments/environment';
import {
  BOARD_ROWS,
  CONTACT_EMAIL,
  FAQS,
  FOOTER_TAGLINE,
  HERO_QUOTE,
  HERO_STATS,
  HOW_STEPS,
  HeroVariant,
  MODES,
  NAV_LINKS,
  TESTIMONIALS,
  TIERS,
} from './content';
import { LandingWinScreenComponent } from './win-screen/win-screen';

/**
 * Marketing landing — three hero variants share the same DOM; the active
 * variant is selected via the `data-hero` attribute on :host. The sticky
 * mobile install bar slides in once the user scrolls past the first viewport.
 */
@Component({
  selector: 'app-landing',
  standalone: true,
  imports: [RouterLink, LandingWinScreenComponent],
  templateUrl: './landing.html',
  styleUrl: './landing.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LandingComponent implements AfterViewInit, OnDestroy {
  /** Default hero variant — 'A' = product-led. Change to 'B' or 'C' to A/B test. */
  @HostBinding('attr.data-hero') readonly heroVariant: HeroVariant = 'A';

  readonly navLinks = NAV_LINKS;
  readonly modes = MODES;
  readonly howSteps = HOW_STEPS;
  readonly tiers = TIERS;
  readonly boardRows = BOARD_ROWS;
  readonly testimonials = TESTIMONIALS;
  readonly faqs = FAQS;
  readonly heroQuote = HERO_QUOTE;
  readonly heroStats = HERO_STATS;
  readonly contactEmail = CONTACT_EMAIL;
  readonly footerTagline = FOOTER_TAGLINE;
  readonly stores = environment.stores;
  readonly year = new Date().getFullYear();

  /** Drives `.install-bar.is-shown` once the user scrolls past 60vh. */
  readonly showInstallBar = signal(false);

  ngAfterViewInit(): void {
    this.updateInstallBar();
  }

  ngOnDestroy(): void {
    // HostListener auto-unbinds on destroy — nothing manual to do.
  }

  @HostListener('window:scroll')
  onScroll(): void {
    this.updateInstallBar();
  }

  private updateInstallBar(): void {
    if (typeof window === 'undefined') return;
    const past = window.scrollY > window.innerHeight * 0.6;
    if (past !== this.showInstallBar()) this.showInstallBar.set(past);
  }
}
