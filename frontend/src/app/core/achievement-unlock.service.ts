import { Injectable, signal, computed } from '@angular/core';
import type { UnlockedAchievement } from './solo-api.service';

@Injectable({ providedIn: 'root' })
export class AchievementUnlockService {
  readonly achievements = signal<UnlockedAchievement[]>([]);
  readonly showModal = computed(() => this.achievements().length > 0);

  show(unlocked: UnlockedAchievement[]): void {
    if (unlocked.length === 0) return;
    // Dedup: if the currently-shown achievement set matches the incoming one
    // (same length and same ids in order), skip the set() to avoid emitting
    // a new signal value that would restart the modal animation.
    const current = this.achievements();
    if (
      current.length === unlocked.length &&
      current.every((a, i) => a.id === unlocked[i].id)
    ) {
      return;
    }
    this.achievements.set(unlocked);
  }

  dismiss(): void {
    this.achievements.set([]);
  }
}
