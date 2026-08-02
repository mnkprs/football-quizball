import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';

export type PowerKey =
  | 'fifty_fifty'
  | 'double_points'
  | 'letter_reveal'
  | 'time_plus'
  | 'skip'
  | 'second_chance';

/** 'solo' = solo NORMAL (the ±Score mode). Hardcore modes exist only to be
 *  rejected server-side — hardcore is the powers-free tier. Duel modes are
 *  spent through the duel endpoint, never the generic /api/powers/use. */
export type PowerMode =
  | 'solo'
  | 'solo_hardcore'
  | 'logo_quiz'
  | 'logo_quiz_hardcore'
  | 'duel'
  | 'duel_logo';

export interface PowerDef {
  bundles: Record<'1' | '5' | '15', number>;
  available: boolean;
  modes: ReadonlyArray<'solo' | 'logo_quiz' | 'duel' | 'duel_logo'>;
  /** Max uses per duel, per player. Absent = not usable in duels. */
  duelCap?: number;
}

export interface PowersInventory {
  charges: Record<string, number>;
  catalog: Record<PowerKey, PowerDef>;
}

/** One charge line of a combined bundle ("5× fifty_fifty"). */
export interface PowerBundleContent {
  power: PowerKey;
  count: number;
}

/**
 * A combined power bundle from the server-authoritative catalog
 * (backend POWER_BUNDLES). listPrice is the real à-la-carte sum of the
 * contents at 1× prices — the ONLY lawful reference for the save-% claim.
 * The server pre-filters duel bundles while powers.duel is dark.
 */
export interface PowerBundle {
  id: string;
  name: string;
  tag: string;
  contents: PowerBundleContent[];
  listPrice: number;
  price: number;
  savePercent: number;
}

export interface UsePowerResult {
  power: PowerKey;
  /** −1 = idempotent replay (no charge consumed). */
  charges: number;
  removed?: string[];
  /** fifty_fifty for typed-answer hosts: the two standing candidates
   *  (correct + one wrong, shuffled) — rendered as a pick-one UI. */
  choices?: string[];
  revealed?: Array<{ index: number; char: string }>;
  doubleActive?: boolean;
}

/**
 * Powers API (Monetization v2 Phase 5). All effects are applied server-side —
 * this client only reports inventory and relays the applied effect (removed
 * options / revealed letters / 2x armed) back to the host component.
 */
export interface PowerAdIntent {
  intent_id: string;
  remaining_today: number;
}

@Injectable({ providedIn: 'root' })
export class PowersApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private base = `${environment.apiUrl}/api/powers`;
  private adsBase = `${environment.apiUrl}/api/ads`;

  private headers(): HttpHeaders {
    const token = this.auth.accessToken();
    return token
      ? new HttpHeaders({ Authorization: `Bearer ${token}` })
      : new HttpHeaders();
  }

  getInventory(): Observable<PowersInventory> {
    return this.http.get<PowersInventory>(this.base, {
      headers: this.headers(),
    });
  }

  recharge(
    power: PowerKey,
    bundle: 1 | 5 | 15,
    requestId: string,
  ): Observable<{ charges: number; remaining_points: number }> {
    return this.http.post<{ charges: number; remaining_points: number }>(
      `${this.base}/recharge`,
      { power, bundle, requestId },
      { headers: this.headers() },
    );
  }

  use(
    power: PowerKey,
    mode: PowerMode,
    questionId?: string,
  ): Observable<UsePowerResult> {
    return this.http.post<UsePowerResult>(
      `${this.base}/use`,
      { power, mode, questionId },
      { headers: this.headers() },
    );
  }

  /** Combined-bundle catalog, already filtered by the powers.duel flag
   *  server-side (duel bundles never reach a client while the flag is off). */
  getBundles(): Observable<{ bundles: PowerBundle[] }> {
    return this.http.get<{ bundles: PowerBundle[] }>(`${this.base}/bundles`, {
      headers: this.headers(),
    });
  }

  /**
   * Buy a combined bundle. The client names ONLY the bundle id — price and
   * contents are server-authoritative; the spend is one idempotent ledger row
   * keyed on requestId with every charge line granted in the same transaction.
   */
  purchaseBundle(
    userId: string,
    bundleId: string,
    requestId: string,
  ): Observable<{
    success: boolean;
    newBalance: number;
    granted: PowerBundleContent[];
    /** New per-power charge TOTALS for the bundle's powers (not deltas). */
    charges?: Record<string, number>;
  }> {
    return this.http.post<{
      success: boolean;
      newBalance: number;
      granted: PowerBundleContent[];
      charges?: Record<string, number>;
    }>(
      `${this.base}/bundles/purchase`,
      { userId, bundleId, requestId },
      { headers: this.headers() },
    );
  }

  /**
   * Register a watch-ad-for-a-charge INTENT before the ad is shown
   * (Monetization v3 Phase 3). Grants nothing — the +1 charge arrives only
   * via AdMob's server-verified SSV callback. 409 {error:'cap_reached'} when
   * today's allowance is exhausted.
   */
  requestPowerAdIntent(power: PowerKey): Observable<PowerAdIntent> {
    return this.http.post<PowerAdIntent>(
      `${this.adsBase}/power-intent`,
      { power },
      { headers: this.headers() },
    );
  }

  /** Read-only "(N left today)" count for the 0-charge sheet's ad row. */
  getPowerAdRemaining(): Observable<{ remaining_today: number }> {
    return this.http.get<{ remaining_today: number }>(
      `${this.adsBase}/power-intent/remaining`,
      { headers: this.headers() },
    );
  }
}
