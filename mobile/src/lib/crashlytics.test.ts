import { getCrashlytics, recordError } from '@react-native-firebase/crashlytics';

import { ApiError } from './api';
import { reportError, startCrashReports } from './crashlytics';

jest.mock('react-native/Libraries/Core/ExceptionsManager', () => ({ unstable_setExceptionDecorator: jest.fn() }));

const recorded = () => jest.mocked(recordError).mock.calls.map(([, error]) => error.message);

beforeEach(() => jest.mocked(recordError).mockClear());

test('a report carries no ids, emails or server words, and keeps the stack frames', () => {
  const error = new Error('No row for 3f2a9c1e-0b4d-4c8e-9a7f-1d2e3f4a5b6c (sam@example.com)');
  reportError(error);
  reportError(new ApiError(404, undefined, 'Cannot GET /api/solo/profile/3f2a9c1e-0b4d-4c8e-9a7f-1d2e3f4a5b6c'));
  reportError(new ApiError(409, 'name_taken', 'The name samthefan is taken'));
  expect(recorded()).toEqual(['No row for <private> (<private>)', 'ApiError 404', 'ApiError 409 name_taken']);
  // The stack's head repeats the message, so it is rebuilt; the frames under it are the original ones.
  const frames = error.stack!.slice(error.stack!.indexOf('\n    at '));
  expect(jest.mocked(recordError).mock.calls.map(([, sent]) => sent.stack)).toEqual([
    `Error: No row for <private> (<private>)${frames}`,
    expect.stringMatching(/^Error: ApiError 404\n    at /),
    expect.stringMatching(/^Error: ApiError 409 name_taken\n    at /),
  ]);
});

test('a failing Crashlytics never throws into the caller', () => {
  jest.mocked(recordError).mockImplementationOnce(() => {
    throw new Error('native module missing');
  });
  expect(() => reportError(new Error('x'))).not.toThrow();
});

test('a Release build reports crashes, render crashes and unhandled rejections scrubbed', () => {
  const g = globalThis as Record<string, unknown>;
  const crashlyticsHandler = jest.fn();
  let installed: (error: unknown, fatal?: boolean) => void = () => {};
  let onUnhandled: (id: number, rejection: unknown) => void = () => {};
  const saved = { dev: g.__DEV__, errorUtils: g.ErrorUtils, hermes: g.HermesInternal };
  g.__DEV__ = false;
  g.ErrorUtils = { getGlobalHandler: () => crashlyticsHandler, setGlobalHandler: (h: typeof installed) => (installed = h) };
  g.HermesInternal = { enablePromiseRejectionTracker: (o: { onUnhandled: typeof onUnhandled }) => (onUnhandled = o.onUnhandled) };
  jest.mocked(getCrashlytics).mockClear();
  try {
    startCrashReports();
  } finally {
    Object.assign(g, { __DEV__: saved.dev, ErrorUtils: saved.errorUtils, HermesInternal: saved.hermes });
  }

  // Creating the instance is what installs Crashlytics's own handler, the one wrapped here.
  expect(getCrashlytics).toHaveBeenCalled();

  installed(new Error('Run 3f2a9c1e-0b4d-4c8e-9a7f-1d2e3f4a5b6c lost'), true);
  // A thrown string is reported scrubbed too, and an error that cannot be read still reaches the crash handler.
  installed('lost sam@example.com', true);
  installed(Object.create(null), true);
  expect(crashlyticsHandler.mock.calls.map(([error, fatal]) => [error.message, fatal])).toEqual([
    ['Run <private> lost', true],
    ['lost <private>', true],
    ['Unreadable error', true],
  ]);

  const { unstable_setExceptionDecorator } = jest.requireMock('react-native/Libraries/Core/ExceptionsManager');
  const decorate = unstable_setExceptionDecorator.mock.calls[0][0];
  const located = '\n\nThis error is located at: in Board';
  expect(decorate({ message: `Error: sam@example.com${located}`, originalMessage: 'sam@example.com', id: 1 })).toEqual({
    message: `Error: <private>${located}`,
    originalMessage: '<private>',
    id: 1,
  });
  expect(decorate({ message: 'Error: x', originalMessage: null }).originalMessage).toBeNull();

  onUnhandled(0, new ApiError(500, undefined, 'Internal server error'));
  onUnhandled(1, 'not an Error');
  expect(recorded()).toEqual(['ApiError 500']);
  expect(jest.mocked(recordError).mock.calls[0][2]).toBe('UnhandledPromiseRejection');
});
