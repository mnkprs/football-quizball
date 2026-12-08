import { getCrashlytics, recordError } from '@react-native-firebase/crashlytics';
// @ts-expect-error react-native ships no types for this deep import.
import ExceptionsManager from 'react-native/Libraries/Core/ExceptionsManager';

import { ApiError } from './api';

// Account, session and run ids are UUIDs (some request paths carry them), and a quoted email is the other identifier.
const PRIVATE = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|[^\s@"'()<>]+@[^\s@"'()<>]+/gi;

type ExceptionData = { message: string; originalMessage: string | null };

type RejectionTracker = (options: { allRejections: boolean; onUnhandled: (id: number, rejection: unknown) => void }) => void;

/**
 * The copy that is sent, for anything thrown: never the server's own words (they can name a player), and no ids or
 * emails. The stack keeps its frames; its head, which repeats the message, is rebuilt from the copy's words.
 * Never throws: the crash handler calls it, and a throw there would swallow the crash.
 */
function scrubbed(thrown: unknown): Error {
  try {
    const error = thrown instanceof Error ? thrown : new Error(String(thrown));
    const message = String(error.message);
    const words = error instanceof ApiError ? `ApiError ${error.status} ${error.code ?? ''}`.trim() : message;
    const copy = new Error(words.replace(PRIVATE, '<private>'));
    copy.name = error.name;
    const stack = String(error.stack ?? '');
    const head = stack.indexOf(message);
    copy.stack = `${copy.name}: ${copy.message}${head < 0 ? `\n${stack}` : stack.slice(head + message.length)}`;
    return copy;
  } catch {
    return new Error('Unreadable error');
  }
}

/** A caught error (a screen that failed to draw) as a non-fatal report. Never throws: the error screen calls it. */
export function reportError(error: Error, jsErrorName?: string): void {
  try {
    recordError(getCrashlytics(), scrubbed(error), jsErrorName);
  } catch {}
}

/**
 * Called once, as the root layout loads. Creating the Crashlytics instance installs its handler for JS crashes. Its
 * rejection handler hooks the `promise` package, which Hermes's own Promise never calls, so Hermes's tracker is used.
 */
export function startCrashReports(): void {
  try {
    getCrashlytics();
    // Debug builds send nothing, and there LogBox owns Hermes's rejection tracker.
    if (__DEV__) return;
    const handler = ErrorUtils.getGlobalHandler();
    ErrorUtils.setGlobalHandler((error, fatal) => handler(scrubbed(error), fatal));
    // React sends an uncaught render error straight to the ExceptionsManager, past the global handler, into the native crash.
    ExceptionsManager.unstable_setExceptionDecorator((data: ExceptionData) => ({
      ...data,
      message: data.message.replace(PRIVATE, '<private>'),
      originalMessage: data.originalMessage?.replace(PRIVATE, '<private>') ?? null,
    }));
    const hermes = (globalThis as { HermesInternal?: { enablePromiseRejectionTracker?: RejectionTracker } }).HermesInternal;
    hermes?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id, rejection) => rejection instanceof Error && reportError(rejection, 'UnhandledPromiseRejection'),
    });
  } catch {}
}
