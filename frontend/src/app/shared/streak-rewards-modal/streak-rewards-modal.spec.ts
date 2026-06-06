import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { StreakRewardsModalComponent } from './streak-rewards-modal';
import { ProfileStore } from '../../core/profile-store.service';
import { StreakApiService } from '../../core/streak-api.service';

function setup(
  streak = 0,
  points = 0,
  opts?: { claimable?: boolean; claimedToday?: boolean },
) {
  // Reset first so a test can call setup() several times (e.g. across streak values).
  TestBed.resetTestingModule();
  const navigate = vi.fn().mockResolvedValue(true);
  const refresh = vi.fn().mockResolvedValue(undefined);
  const claimDaily = vi.fn().mockResolvedValue({
    claimed: true,
    points_awarded: 10,
    remaining_points: 60,
  });
  const storeStub = {
    dailyStreak: signal(streak),
    stepOvrPoints: signal(points),
    streakRewardClaimable: signal(opts?.claimable ?? false),
    streakRewardClaimedToday: signal(opts?.claimedToday ?? false),
    refresh,
  };
  TestBed.configureTestingModule({
    providers: [
      StreakRewardsModalComponent,
      { provide: ProfileStore, useValue: storeStub },
      { provide: Router, useValue: { navigate } },
      { provide: StreakApiService, useValue: { claimDaily } },
    ],
  });
  return {
    cmp: TestBed.inject(StreakRewardsModalComponent),
    navigate,
    refresh,
    claimDaily,
  };
}

describe('StreakRewardsModalComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('points the headline at the first unreached milestone', () => {
    expect(setup(0).cmp.nextMilestone()?.name).toBe('Three-a-Day');
    expect(setup(5).cmp.nextMilestone()?.name).toBe('Weekly Warrior');
    expect(setup(10).cmp.nextMilestone()?.name).toBe('Monthly Devotee');
  });

  it('has no next milestone once the 30-day mark is reached', () => {
    expect(setup(30).cmp.nextMilestone()).toBeNull();
    expect(setup(99).cmp.nextMilestone()).toBeNull();
  });

  it('exposes streak and points from the store', () => {
    const { cmp } = setup(7, 120);
    expect(cmp.streak()).toBe(7);
    expect(cmp.points()).toBe(120);
  });

  it('goDaily emits close and navigates to /daily', () => {
    const { cmp, navigate } = setup(3);
    const close = vi.fn();
    cmp.close.subscribe(close);
    cmp.goDaily();
    expect(close).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/daily']);
  });

  it('goQuizzes emits close and navigates to /quizzes', () => {
    const { cmp, navigate } = setup(3);
    const close = vi.fn();
    cmp.close.subscribe(close);
    cmp.goQuizzes();
    expect(close).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/quizzes']);
  });

  // ── Claim ──────────────────────────────────────────────
  it('claim() POSTs, refreshes the profile, and flips justClaimed', async () => {
    const { cmp, claimDaily, refresh } = setup(3, 50, { claimable: true });
    await cmp.claim();
    expect(claimDaily).toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
    expect(cmp.justClaimed()).toBe(true);
    expect(cmp.claimError()).toBeNull();
  });

  it('claim() surfaces the server error message and does not flip justClaimed', async () => {
    const { cmp, claimDaily, refresh } = setup(3, 50, { claimable: true });
    claimDaily.mockRejectedValueOnce({
      error: { message: 'Play today to claim your streak reward.' },
    });
    await cmp.claim();
    expect(cmp.claimError()).toBe('Play today to claim your streak reward.');
    expect(cmp.justClaimed()).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('claim() is a no-op when the reward is not claimable', async () => {
    const { cmp, claimDaily } = setup(3, 50, { claimable: false });
    await cmp.claim();
    expect(claimDaily).not.toHaveBeenCalled();
  });
});
