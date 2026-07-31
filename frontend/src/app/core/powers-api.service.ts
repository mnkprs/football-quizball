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
@Injectable({ providedIn: 'root' })
export class PowersApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private base = `${environment.apiUrl}/api/powers`;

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
}
