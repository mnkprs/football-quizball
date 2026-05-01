import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { App as CapacitorApp } from '@capacitor/app';
import type { PluginListenerHandle } from '@capacitor/core';
import { PlatformService } from './platform.service';
import { AuthModalService } from './auth-modal.service';
import { UsernameModalService } from './username-modal.service';
import { DonateModalService } from './donate-modal.service';
import { AchievementUnlockService } from './achievement-unlock.service';

/**
 * System back-button handling for Android.
 *
 * iOS doesn't fire Capacitor's `backButton` event (no hardware back button,
 * and we disable WKWebView's edge-swipe-back in MainViewController.swift in
 * favour of the JS tab-swipe system). The `if (!this.platform.isNative)`
 * guard plus Capacitor's own platform routing means this listener is
 * effectively Android-only in practice.
 *
 * Cascade when the back button fires:
 *   1. If a global modal/overlay is open → close it.
 *   2. Else if Angular history can pop → window.history.back().
 *   3. Else (at the home/landing root) → exit the app.
 */
@Injectable({ providedIn: 'root' })
export class BackButtonService {
  private platform = inject(PlatformService);
  private router = inject(Router);
  private authModal = inject(AuthModalService);
  private usernameModal = inject(UsernameModalService);
  private donateModal = inject(DonateModalService);
  private achievementUnlock = inject(AchievementUnlockService);

  private handle?: PluginListenerHandle;

  async register(): Promise<void> {
    if (!this.platform.isNative) return;
    try {
      this.handle = await CapacitorApp.addListener('backButton', ({ canGoBack }) => {
        if (this.dismissOpenOverlay()) return;
        if (canGoBack && !this.isAtRoot()) {
          window.history.back();
          return;
        }
        void CapacitorApp.exitApp();
      });
    } catch {
      // Capacitor App plugin unavailable — no-op
    }
  }

  async unregister(): Promise<void> {
    try {
      await this.handle?.remove();
    } catch {
      /* no-op */
    }
    this.handle = undefined;
  }

  private dismissOpenOverlay(): boolean {
    if (this.achievementUnlock.showModal()) { this.achievementUnlock.dismiss(); return true; }
    if (this.usernameModal.isOpen())        { this.usernameModal.close();      return true; }
    if (this.authModal.isOpen())            { this.authModal.close();          return true; }
    if (this.donateModal.showModal())       { this.donateModal.dismiss();      return true; }
    return false;
  }

  private isAtRoot(): boolean {
    const url = this.router.url.split('?')[0].split('#')[0];
    return url === '/' || url === '' || url === '/home' || url === '/landing';
  }
}
