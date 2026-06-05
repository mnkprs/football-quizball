import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { signal } from '@angular/core';
import { QuizzesComponent } from './quizzes';
import { ShellUiService } from '../../core/shell-ui.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ProfileStore } from '../../core/profile-store.service';
import { QuizUnlockService } from '../../core/quiz-unlock.service';

// Stubbing ProfileStore + QuizUnlockService also severs the real DI chain
// (ProfileStore → SoloApiService → HttpClient) so no HttpClient provider is needed.
function setup(opts?: { unlocked?: boolean }) {
  const shellUiStub = { showTopNavBar: signal(false), hideBottomNav: signal(false) };
  const analyticsStub = { track: vi.fn() };
  const routerMock = { navigate: vi.fn().mockResolvedValue(true) };
  const storeStub = { isQuizUnlocked: vi.fn(() => opts?.unlocked ?? true) };
  const quizUnlockStub = { open: vi.fn() };

  TestBed.configureTestingModule({
    imports: [QuizzesComponent],
    providers: [provideRouter([])],
  });
  TestBed.overrideProvider(ShellUiService, { useValue: shellUiStub });
  TestBed.overrideProvider(AnalyticsService, { useValue: analyticsStub });
  TestBed.overrideProvider(Router, { useValue: routerMock });
  TestBed.overrideProvider(ProfileStore, { useValue: storeStub });
  TestBed.overrideProvider(QuizUnlockService, { useValue: quizUnlockStub });

  const fixture = TestBed.createComponent(QuizzesComponent);
  return {
    fixture,
    component: fixture.componentInstance,
    shellUiStub,
    analyticsStub,
    routerMock,
    storeStub,
    quizUnlockStub,
  };
}

describe('QuizzesComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('groups themed quizzes by category and drops empty groups', () => {
    const { component } = setup();
    expect(component.groups.length).toBeGreaterThan(0);
    for (const group of component.groups) {
      expect(group.quizzes.length).toBeGreaterThan(0);
      expect(group.quizzes.every((q) => q.category === group.category)).toBe(true);
    }
  });

  it('shows the top-nav bar on init and resets it on destroy', () => {
    const { component, shellUiStub } = setup();
    component.ngOnInit();
    expect(shellUiStub.showTopNavBar()).toBe(true);
    component.ngOnDestroy();
    expect(shellUiStub.showTopNavBar()).toBe(false);
  });

  it('navigates straight into an UNLOCKED quiz (no unlock modal)', () => {
    const { component, routerMock, analyticsStub, quizUnlockStub } = setup({ unlocked: true });
    const quiz = component.groups[0].quizzes[0];
    component.goQuiz(quiz);
    expect(routerMock.navigate).toHaveBeenCalledWith([quiz.route]);
    expect(quizUnlockStub.open).not.toHaveBeenCalled();
    expect(analyticsStub.track).toHaveBeenCalledWith(
      'select_content',
      expect.objectContaining({ content_type: 'game_mode', item_id: quiz.config.id }),
    );
  });

  it('opens the unlock modal for a LOCKED quiz instead of navigating', () => {
    const { component, routerMock, quizUnlockStub } = setup({ unlocked: false });
    const quiz = component.groups[0].quizzes[0];
    component.goQuiz(quiz);
    expect(quizUnlockStub.open).toHaveBeenCalledWith(quiz);
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });
});
