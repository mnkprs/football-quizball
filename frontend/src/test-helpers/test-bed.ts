// Shared `TestBed.configureTestingModule` wrapper. Every component spec drops
// its own provider/import boilerplate in favor of this helper so the harness
// is the single place where global stubs (Auth, Toast, Router) are wired.

import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { signal } from '@angular/core';

export interface ConfigureStandaloneOptions {
  imports?: unknown[];
  providers?: unknown[];
  declarations?: unknown[];
}

export function configureStandalone(
  opts: ConfigureStandaloneOptions = {},
): void {
  TestBed.configureTestingModule({
    imports: [NoopAnimationsModule, ...(opts.imports ?? [])],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([]),
      // Stub auth — signal-shaped to match AuthService's real surface.
      {
        provide: 'AuthService',
        useValue: {
          accessToken: signal<string | null>(null),
          user: signal<{ id: string } | null>(null),
          session: signal<unknown>(null),
        },
      },
      ...(opts.providers ?? []),
    ],
    declarations: opts.declarations ?? [],
  });
}
