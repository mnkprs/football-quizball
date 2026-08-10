import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { LbSectionComponent } from './lb-section';
import type { LeaderboardRow } from '../leaderboard-row';

function makeRow(rank: number, id: string, overrides: Partial<LeaderboardRow> = {}): LeaderboardRow {
  const score = 2000 - rank * 10;
  return {
    id,
    rank,
    username: `user-${rank}`,
    score,
    scoreDisplay: String(score),
    scoreLabel: 'ELO',
    tier: 'pro',
    meta: '',
    isMe: false,
    ...overrides,
  };
}

describe('LbSectionComponent — champion card + list split', () => {
  let fixture: ComponentFixture<LbSectionComponent>;
  let component: LbSectionComponent;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [LbSectionComponent],
      providers: [provideRouter([])],
    });
    fixture = TestBed.createComponent(LbSectionComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('emptyTitle', 'No players yet');
  });

  it('rank 1 becomes the champion; the list carries ranks 2+', () => {
    const rows = Array.from({ length: 10 }, (_, i) => makeRow(i + 1, `u${i + 1}`));
    fixture.componentRef.setInput('rows', rows);
    expect(component.champion()!.rank).toBe(1);
    expect(component.listRows().length).toBe(9);
    expect(component.listRows()[0].rank).toBe(2);
  });

  it('a single row still renders as a champion with an empty list', () => {
    fixture.componentRef.setInput('rows', [makeRow(1, 'u1')]);
    expect(component.champion()!.id).toBe('u1');
    expect(component.listRows().length).toBe(0);
  });

  it('champion is null with no rows (empty state)', () => {
    fixture.componentRef.setInput('rows', []);
    expect(component.champion()).toBeNull();
  });

  it('champion card tints from the tier color on ELO boards', () => {
    fixture.componentRef.setInput('rows', [makeRow(1, 'u1', { tier: 'pro' })]);
    // pro = #10b981; 0x1a = 10% alpha suffix
    expect(component.champTint()).toBe('#10b9811a');
    expect(component.champTier()!.label).toBe('Pro');
  });

  it('champion card falls back to gold on tierless boards', () => {
    fixture.componentRef.setInput('rows', [makeRow(1, 'u1', { tier: undefined })]);
    expect(component.champTint()).toBe('rgba(255, 215, 0, 0.08)');
    expect(component.champTier()).toBeNull();
  });
});
