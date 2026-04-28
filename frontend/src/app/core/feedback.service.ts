import { Injectable } from '@angular/core';

/**
 * No-op feedback service.
 *
 * Sound effects (sprite-based SFX playback) were removed because the
 * `/assets/audio/sfx-sprite.webm` asset was never shipped, so every prewarm
 * triggered a 404. Haptics were also removed app-wide previously.
 *
 * The `tap*` methods are kept as no-ops so existing call sites in
 * `onboarding` and `game-question` continue to compile. Safe to delete those
 * call sites — and this service — when convenient.
 */
@Injectable({ providedIn: 'root' })
export class FeedbackService {
  tapLight(): void {}
  tapMedium(): void {}
  tapHeavy(): void {}
  tapError(): void {}
  tapSuccess(): void {}
  tapWarning(): void {}
}
