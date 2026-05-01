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

/**
 * Optional payload threaded through with the open() call. Used by the modal to
 * render a concrete preview of what the user is about to lock in (score, verdict)
 * — loss-aversion framing for save-score / play-solo gates after the warm-up quiz.
 */
export interface AuthOpenContext {
  score?: number;
  total?: number;
  verdict?: string;
}

@Injectable({ providedIn: 'root' })
export class AuthModalService {
  isOpen = signal(false);
  reason = signal<AuthOpenReason>('default');
  /** Cleared on every open() call that omits context, and on close(). Stops
   *  stale score previews from bleeding across unrelated modal opens. */
  context = signal<AuthOpenContext | null>(null);

  open(reason: AuthOpenReason = 'default', context: AuthOpenContext | null = null): void {
    this.reason.set(reason);
    this.context.set(context);
    this.isOpen.set(true);
  }

  close(): void {
    this.isOpen.set(false);
    this.context.set(null);
  }
}
