import { Injectable, signal } from '@angular/core';

/**
 * Coordinates the single Settings sheet rendered by <app-top-nav>.
 * Any surface that needs to open settings (navbar cog today; potentially
 * other entry points later) calls open() — the sheet reacts via effect().
 *
 * Counter-signal pattern mirrors ProfileEditService: reading openTrigger()
 * inside an effect re-runs it every time open() increments.
 */
@Injectable({ providedIn: 'root' })
export class SettingsSheetService {
  private _trigger = signal(0);
  readonly openTrigger = this._trigger.asReadonly();

  open(): void {
    this._trigger.update(n => n + 1);
  }
}
