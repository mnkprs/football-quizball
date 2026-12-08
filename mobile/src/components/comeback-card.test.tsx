import { router } from 'expo-router';
import { act, type ReactNode } from 'react';
import { createRoot, type TestInstance } from 'test-renderer';

import Home from '@/app/(tabs)/index';
import { markComebackSeen, readComeback } from '@/lib/comeback';

// Home's wiring of the card: the Night look's art, native views and requests are stand-ins; the card itself is real.
const children = ({ children: c }: { children?: ReactNode }) => c;
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), navigate: jest.fn() },
  useFocusEffect: (load: () => void) => jest.requireActual('react').useEffect(load, [load]),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' } }));
jest.mock('@/lib/motion', () => ({ useMotion: () => ({ float: () => null }), pressed: {} }));
jest.mock('@/components/route-error', () => ({ ErrorBoundary: () => null }));
jest.mock('@/components/screen', () => ({ Screen: children }));
jest.mock('@/components/hero-card', () => ({ HeroCard: children }));
jest.mock('@/components/app-header', () => ({ AppHeader: () => null }));
jest.mock('@/components/art', () => ({ art: {} }));
jest.mock('@/components/button', () => ({ MainButton: () => null, SecondButton: () => null }));
jest.mock('@/components/daily-streak-block', () => ({ DailyStreakBlock: () => null, noticeHeight: 40 }));
jest.mock('@/components/info-chip', () => ({ InfoChip: () => null }));
jest.mock('@/components/message-block', () => ({ MessageBlock: () => null }));
jest.mock('@/components/mode-tile', () => ({ ModeTile: () => null }));
jest.mock('@/lib/reminder', () => ({ askReminderOnce: jest.fn(), clearReminder: jest.fn(), syncReminder: jest.fn() }));
jest.mock('@/api/daily', () => ({
  utcDate: () => '2026-12-08',
  getDailyMetadata: () => Promise.resolve({ count: 0 }),
  loadDailyProgress: () => Promise.resolve({ answered: 0, correct: 0 }),
}));
jest.mock('@/lib/supabase', () => ({
  api: (path: string) =>
    Promise.resolve(
      path === '/api/solo/score/me'
        ? { week_score: 0 }
        : { profile: { username: 'Ana', current_daily_streak: 0, last_active_date: null } },
    ),
}));
jest.mock('@/lib/comeback', () => ({
  ...jest.requireActual('@/lib/comeback'),
  readComeback: jest.fn(),
  markComebackSeen: jest.fn(() => Promise.resolve()),
}));
let mockGuest = true;
jest.mock('@/lib/session', () => ({
  useSession: () => ({ session: { user: { id: 'u1' } }, error: null, retry: () => {}, guest: mockGuest }),
}));
let mockFreezes: number | null = 0;
const mockRefresh = () => {};
jest.mock('@/lib/money', () => ({
  useMoney: () => ({ refresh: mockRefresh, freezes: mockFreezes, freezeUsedOn: null }),
}));

const label = (root: ReturnType<typeof createRoot>, name: string) =>
  root.container.queryAll((n: TestInstance) => n.props.accessibilityLabel === name)[0];
const card = (root: ReturnType<typeof createRoot>) => JSON.stringify(root.container.toJSON()).includes('Played Stepover before?');

async function home() {
  const root = createRoot();
  await act(async () => root.render(<Home />));
  return root;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGuest = true;
  mockFreezes = 0;
  jest.mocked(readComeback).mockResolvedValue({ oldApp: true, seen: false });
});

test('a Guest whose phone held the old app sees the card until Not now', async () => {
  const root = await home();
  expect(card(root)).toBe(true);
  await act(async () => label(root, 'Not now').props.onClick({}));
  expect(card(root)).toBe(false);
  expect(markComebackSeen).toHaveBeenCalledTimes(1);
});

test('Sign in hides the card and opens the Profile', async () => {
  const root = await home();
  await act(async () => label(root, 'Sign in').props.onClick({}));
  expect(card(root)).toBe(false);
  expect(markComebackSeen).toHaveBeenCalledTimes(1);
  expect(router.navigate).toHaveBeenCalledWith('/profile');
});

test('a signed-in player never sees it', async () => {
  mockGuest = false;
  expect(card(await home())).toBe(false);
});

test('it waits while the Streak Freezes are unread, since they could bring the notice strip', async () => {
  mockFreezes = null;
  expect(card(await home())).toBe(false);
});
