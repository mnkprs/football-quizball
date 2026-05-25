/**
 * LoginComponent — unit spec.
 *
 * The LoginComponent is a routing stub: its entire behaviour is a single
 * ngOnInit() that immediately redirects the browser to '/' with replaceUrl.
 * There is no login form, no validation, and no credential submission — the
 * actual auth UI lives in an auth modal/sheet triggered from elsewhere.
 *
 * Covered:
 *   1. Component instantiates without error
 *   2. ngOnInit() calls router.navigate(['/']), { replaceUrl: true }
 *   3. Navigation fires exactly once per lifecycle
 */

import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { LoginComponent } from './login';

// ---------------------------------------------------------------------------
// Setup helper
// ---------------------------------------------------------------------------

function setup() {
  const routerStub = { navigate: vi.fn() };

  TestBed.configureTestingModule({
    imports: [LoginComponent],
    providers: [
      { provide: Router, useValue: routerStub },
    ],
  });

  const fixture = TestBed.createComponent(LoginComponent);
  const component = fixture.componentInstance;

  return { fixture, component, routerStub };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LoginComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('instantiates without throwing', () => {
    const { component } = setup();
    expect(component).toBeTruthy();
  });

  it('navigates to "/" with replaceUrl on ngOnInit', () => {
    const { fixture, routerStub } = setup();

    fixture.detectChanges(); // triggers ngOnInit

    expect(routerStub.navigate).toHaveBeenCalledWith(['/'], { replaceUrl: true });
  });

  it('navigates exactly once per lifecycle', () => {
    const { fixture, routerStub } = setup();

    fixture.detectChanges(); // ngOnInit
    fixture.detectChanges(); // second change detection — should not re-navigate

    expect(routerStub.navigate).toHaveBeenCalledTimes(1);
  });
});
