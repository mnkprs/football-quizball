import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';

export interface StreakClaimResult {
  claimed: boolean;
  /** The base daily amount — what the "Claim +N" button promised. */
  points_awarded: number;
  /** Pro's +50% on top, credited server-side as its own ledger row (0 for free users). */
  pro_bonus?: number;
  remaining_points: number;
}

/** Thin client for the daily streak reward claim (POST /api/streak/claim). */
@Injectable({ providedIn: 'root' })
export class StreakApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);

  /** Collect today's streak Stepover Points. Rejects (409) if not yet playable
   *  or already claimed — the server is authoritative on both. */
  claimDaily(): Promise<StreakClaimResult> {
    const token = this.auth.accessToken();
    const headers: Record<string, string> = token
      ? { Authorization: `Bearer ${token}` }
      : {};
    return firstValueFrom(
      this.http.post<StreakClaimResult>(
        `${environment.apiUrl}/api/streak/claim`,
        {},
        { headers },
      ),
    );
  }
}
