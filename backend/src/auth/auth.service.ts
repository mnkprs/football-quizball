import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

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
    return { id: data.user.id, email: data.user.email ?? '' };
  }
}
