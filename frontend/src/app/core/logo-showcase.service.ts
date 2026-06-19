import { Injectable, signal } from '@angular/core';
import type { LogoAnonPoolEntry } from './logo-quiz-api.service';

/**
 * Hand-off channel for the rewarded-ad logo showcase.
 *
 * When a user watches a rewarded ad to unlock +N logos, the upgrade modal (a
 * global overlay) sets `pendingShowcasePool` to the just-unlocked logos and
 * closes itself. `LogoQuizComponent` watches this signal and auto-launches a
 * one-shot, UNRANKED showcase session of exactly those logos, then clears it.
 *
 * Kept as a tiny dedicated service (not on ProService/AdService) because the
 * producer and consumer live in different component trees and only need to share
 * this single transient value.
 */
@Injectable({ providedIn: 'root' })
export class LogoShowcaseService {
  /**
   * Logos just unlocked via a rewarded ad, queued for an auto-launched showcase.
   * `null` = nothing pending. Set by UpgradeModalComponent; consumed (and reset
   * to `null`) by LogoQuizComponent's launch effect.
   */
  readonly pendingShowcasePool = signal<LogoAnonPoolEntry[] | null>(null);
}
