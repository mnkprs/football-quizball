import { ApplicationConfig, EnvironmentProviders, ErrorHandler, inject, provideAppInitializer, provideBrowserGlobalErrorListeners, provideZoneChangeDetection, isDevMode } from '@angular/core';
import { provideRouter, Router } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { Capacitor } from '@capacitor/core';
import * as Sentry from '@sentry/angular';
import { routes } from './app.routes';
import { provideServiceWorker } from '@angular/service-worker';
import { errorInterceptor } from './core/error.interceptor';
import { authTokenInterceptor } from './core/auth-token.interceptor';
import { GlobalErrorHandler } from './core/global-error-handler';

const swProviders: EnvironmentProviders[] = Capacitor.isNativePlatform()
  ? []
  : [provideServiceWorker('ngsw-worker.js', {
      enabled: !isDevMode(),
      registrationStrategy: 'registerWhenStable:30000',
    })];

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes),
    provideHttpClient(withInterceptors([authTokenInterceptor, errorInterceptor])),
    provideAnimationsAsync(),
    { provide: ErrorHandler, useClass: GlobalErrorHandler },
    // Sentry router instrumentation — TraceService subscribes to Router
    // events on construction; provideAppInitializer forces it to instantiate
    // at bootstrap so navigation spans start from the first route.
    // No-op when Sentry.init was skipped (empty DSN).
    { provide: Sentry.TraceService, deps: [Router] },
    provideAppInitializer(() => {
      inject(Sentry.TraceService);
    }),
    ...swProviders,
  ]
};
