import { Injectable, signal } from '@angular/core';

/**
 * Why the auth modal opened. Drives contextual headline/subtitle copy so the
 * pitch matches the user's intent at the moment of the gate. See
 * AuthModalComponent.copy() for the mapping.
 */
export type AuthOpenReason =
  | 'default'           // Generic — top-nav tap, /login route
  | 'play-solo'         // Tapped Start on Solo Ranked
  | 'play-news'         // Tried to enter News quiz
  | 'play-online'       // Tried to enter an online game
  | 'save-score'        // Post-game prompt to save result
  | 'session-expired';  // 401 from API mid-session

@Injectable({ providedIn: 'root' })
export class AuthModalService {
  isOpen = signal(false);
  reason = signal<AuthOpenReason>('default');

  open(reason: AuthOpenReason = 'default'): void {
    this.reason.set(reason);
    this.isOpen.set(true);
  }

  close(): void { this.isOpen.set(false); }
}
