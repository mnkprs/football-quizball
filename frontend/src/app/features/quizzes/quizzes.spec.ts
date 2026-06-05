import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { signal } from '@angular/core';
import { QuizzesComponent } from './quizzes';
import { ShellUiService } from '../../core/shell-ui.service';
import { AnalyticsService } from '../../core/analytics.service';

function setup() {
  const shellUiStub = { showTopNavBar: signal(false), hideBottomNav: signal(false) };
  const analyticsStub = { track: vi.fn() };
  const routerMock = { navigate: vi.fn().mockResolvedValue(true) };

  TestBed.configureTestingModule({
    imports: [QuizzesComponent],
    providers: [provideRouter([])],
  });
  TestBed.overrideProvider(ShellUiService, { useValue: shellUiStub });
  TestBed.overrideProvider(AnalyticsService, { useValue: analyticsStub });
  TestBed.overrideProvider(Router, { useValue: routerMock });

  const fixture = TestBed.createComponent(QuizzesComponent);
  return { fixture, component: fixture.componentInstance, shellUiStub, analyticsStub, routerMock };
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

  it('navigates to the quiz route and tracks the selection on goQuiz', () => {
    const { component, routerMock, analyticsStub } = setup();
    const quiz = component.groups[0].quizzes[0];
    component.goQuiz(quiz);
    expect(routerMock.navigate).toHaveBeenCalledWith([quiz.route]);
    expect(analyticsStub.track).toHaveBeenCalledWith(
      'select_content',
      expect.objectContaining({ content_type: 'game_mode', item_id: quiz.config.id }),
    );
  });
});
