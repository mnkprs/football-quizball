import {
  Controller,
  Patch,
  Delete,
  Get,
  Body,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { SupabaseService } from '../supabase/supabase.service';
import { rejectUsername } from './username-moderation';
import { isPostgresUniqueViolation } from './postgres-error';
import { validateOnboardingBody } from './onboarding-validation';
import type { OnboardingBody } from './onboarding-validation';

@Controller('api/profile')
export class ProfileController {
  constructor(private readonly supabaseService: SupabaseService) {}

  @Patch('username')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 5, ttl: 3600000 } })
  @HttpCode(HttpStatus.NO_CONTENT)
  async setUsername(
    @Body() body: { username: string },
    @Request() req: { user: { id: string } },
  ): Promise<void> {
    const { username } = body;

    if (!username || typeof username !== 'string') {
      throw new BadRequestException('Username is required');
    }

    const trimmed = username.trim();

    if (trimmed.length < 3 || trimmed.length > 20) {
      throw new BadRequestException('Username must be 3–20 characters');
    }

    if (!/^[a-zA-Z0-9_]+$/.test(trimmed)) {
      throw new BadRequestException(
        'Username may only contain letters, numbers, and underscores',
      );
    }

    const moderationError = rejectUsername(trimmed);
    if (moderationError) {
      throw new BadRequestException(moderationError);
    }

    try {
      await this.supabaseService.updateUsername(req.user.id, trimmed);
    } catch (err: unknown) {
      if (isPostgresUniqueViolation(err))
        throw new ConflictException('Username already taken');
      throw err;
    }
  }

  @Patch('onboarding-complete')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 5, ttl: 3600000 } })
  @HttpCode(HttpStatus.NO_CONTENT)
  async setOnboardingComplete(
    @Body() body: OnboardingBody,
    @Request() req: { user: { id: string } },
  ): Promise<void> {
    const { username, country_code, bio, leaderboard_consent } =
      validateOnboardingBody(body);
    try {
      await this.supabaseService.updateProfileSetup(req.user.id, {
        username,
        country_code,
        bio,
        leaderboard_consent,
      });
    } catch (err: unknown) {
      if (isPostgresUniqueViolation(err))
        throw new ConflictException('Username already taken');
      throw err;
    }
  }

  @Patch('country')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async setCountry(
    @Body() body: { country_code: string | null },
    @Request() req: { user: { id: string } },
  ): Promise<void> {
    const { country_code } = body;

    // Country is optional (guideline 5.1.1(v)): null/'' clears it.
    if (country_code === null || country_code === undefined || country_code === '') {
      await this.supabaseService.updateCountryCode(req.user.id, null);
      return;
    }

    if (typeof country_code !== 'string' || !/^[A-Z]{2}$/.test(country_code)) {
      throw new BadRequestException(
        'country_code must be a 2-character uppercase string (ISO 3166-1 alpha-2)',
      );
    }

    await this.supabaseService.updateCountryCode(req.user.id, country_code);
  }

  @Delete('account')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteAccount(@Request() req: { user: { id: string } }): Promise<void> {
    await this.supabaseService.deleteUser(req.user.id);
  }

  @Get('export')
  @UseGuards(AuthGuard)
  async exportData(
    @Request() req: { user: { id: string } },
  ): Promise<Record<string, unknown>> {
    return this.supabaseService.exportUserData(req.user.id);
  }
}
