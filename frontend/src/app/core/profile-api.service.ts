import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

@Injectable({ providedIn: 'root' })
export class ProfileApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);

  async setUsername(username: string): Promise<void> {
    const token = this.auth.accessToken();
    if (!token) throw new Error('Not authenticated');

    await firstValueFrom(
      this.http.patch(
        `${environment.apiUrl}/api/profile/username`,
        { username },
        { headers: new HttpHeaders({ Authorization: `Bearer ${token}` }) },
      ),
    );
  }

  async setProfileSetup({
    username,
    country_code,
    bio,
    leaderboard_consent,
  }: {
    username: string;
    /** Optional (guideline 5.1.1(v)) — null when the user skipped it. */
    country_code: string | null;
    bio: string | null;
    /** Explicit leaderboard-publication opt-in (guideline 5.1.2). */
    leaderboard_consent: boolean;
  }): Promise<void> {
    const token = this.auth.accessToken();
    if (!token) throw new Error('Not authenticated');

    await firstValueFrom(
      this.http.patch(
        `${environment.apiUrl}/api/profile/onboarding-complete`,
        { username, country_code, bio, leaderboard_consent },
        { headers: new HttpHeaders({ Authorization: `Bearer ${token}` }) },
      ),
    );
  }
}
