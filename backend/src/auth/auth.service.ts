import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { VerifiedTokenCacheService } from './verified-token-cache.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly verifiedTokens: VerifiedTokenCacheService,
  ) {}

  async validateToken(token: string): Promise<{ id: string; email: string }> {
    let result: Awaited<ReturnType<typeof this.supabaseService.client.auth.getUser>>;
    try {
      result = await this.supabaseService.client.auth.getUser(token);
    } catch (err) {
      this.logger.warn(
        `Supabase auth.getUser failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new UnauthorizedException('Authentication service unavailable');
    }
    const { data, error } = result;
    if (error || !data.user) throw new UnauthorizedException('Invalid or expired token');
    // Graduate this token to a per-user rate-limit bucket (see
    // VerifiedTokenCacheService — only GoTrue-verified tokens may claim one).
    this.verifiedTokens.set(token, data.user.id);
    return { id: data.user.id, email: data.user.email ?? '' };
  }
}
