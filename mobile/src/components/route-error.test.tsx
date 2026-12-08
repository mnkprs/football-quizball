import { recordError } from '@react-native-firebase/crashlytics';
import { act, type ReactNode } from 'react';
import { createRoot } from 'test-renderer';

import { ErrorBoundary } from './route-error';

// Only the report is tested here: the Night look's art and native views do not load under jest.
jest.mock('./screen', () => ({ Screen: ({ children }: { children: ReactNode }) => children }));
jest.mock('./message-block', () => ({ MessageBlock: () => null }));

test('the error screen records the error it caught once, however often it draws', async () => {
  const root = createRoot();
  const retry = () => Promise.resolve();
  const error = new Error('Board row had no player');
  await act(async () => root.render(<ErrorBoundary error={error} retry={retry} />));
  await act(async () => root.render(<ErrorBoundary error={error} retry={retry} />));
  expect(recordError).toHaveBeenCalledTimes(1);
  expect(jest.mocked(recordError).mock.calls[0][1].message).toBe('Board row had no player');

  await act(async () => root.render(<ErrorBoundary error={new Error('Another')} retry={retry} />));
  expect(recordError).toHaveBeenCalledTimes(2);
});
