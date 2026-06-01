import { Capacitor } from '@capacitor/core';
import { environment } from '../../environments/environment';

/**
 * Hostnames that serve the marketing landing ONLY — apex + www of the public
 * marketing domain. These are served by the SAME Vercel deployment (and the
 * same JS bundle) as the full web app at football-quizball.vercel.app, so the
 * landing/full-app split is decided at runtime by hostname, not at build time.
 */
export const LANDING_HOSTS: readonly string[] = ['stepover.xyz', 'www.stepover.xyz'];

export interface LandingContextInput {
  /** Capacitor.isNativePlatform() — true inside the iOS/Android shell. */
  readonly isNative: boolean;
  /** environment.landingMode — explicit build-time opt-in. */
  readonly landingMode: boolean;
  /** window.location.hostname (any case). */
  readonly hostname: string;
}

/**
 * Pure landing-context decision. Order is load-bearing:
 *
 *   1. Native shell is NEVER landing. The shipped iOS/Android apps build from
 *      the same environment.prod.ts as the web app and must always run the full
 *      app. This guard is FIRST so neither a stray hostname nor the env flag can
 *      ever neuter a native build.
 *   2. environment.landingMode — the explicit opt-in (false in every committed
 *      env today; preserved for back-compat and the native-launch landing
 *      toggle described in the env files).
 *   3. Marketing host — makes stepover.xyz inert while football-quizball.vercel.app
 *      keeps running the full app from the identical bundle.
 *
 * Kept pure (inputs in, boolean out) so the native-safety property above is
 * unit-testable without mocking the DOM's read-only `window.location`.
 */
export function computeLandingContext(input: LandingContextInput): boolean {
  if (input.isNative) return false;
  if (input.landingMode) return true;
  return LANDING_HOSTS.includes(input.hostname.toLowerCase());
}

/** Runtime wrapper — reads the live platform, env flag, and hostname. */
export function isLandingContext(): boolean {
  return computeLandingContext({
    isNative: Capacitor.isNativePlatform(),
    landingMode: environment.landingMode,
    hostname:
      typeof window !== 'undefined' && window.location ? window.location.hostname : '',
  });
}
