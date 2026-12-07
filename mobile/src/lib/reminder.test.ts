import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Linking } from 'react-native';

import {
  askReminderOnce,
  changeReminder,
  clearReminder,
  reminderAt,
  reminderStatus,
  reminderWords,
  syncReminder,
} from './reminder';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
// Stand-in for the native module: permission is a test's to set.
jest.mock('expo-notifications', () => ({
  SchedulableTriggerInputTypes: { DATE: 'date' },
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  cancelAllScheduledNotificationsAsync: jest.fn(async () => {}),
  scheduleNotificationAsync: jest.fn(async () => 'id'),
}));
const N = Notifications as jest.Mocked<typeof Notifications>;
const allow = (granted: boolean, canAskAgain = !granted) =>
  N.getPermissionsAsync.mockResolvedValue({ granted, canAskAgain } as Notifications.NotificationPermissionsStatus);

beforeEach(() => jest.clearAllMocks());

// A profile whose last play was on `last` (UTC), with `held` Streak Freezes (null: not known yet).
const input = (streak: number, last: string | null, held: number | null = 0) => ({
  profile: { current_daily_streak: streak, last_active_date: last },
  freezes: held,
});

describe('reminderAt', () => {
  const at = (iso: string) => new Date(iso);

  test('after a play today: 21:00 UTC tomorrow, whatever the hour now', () => {
    expect(reminderAt(input(5, '2026-12-07'), at('2026-12-07T08:00:00Z'))).toEqual(at('2026-12-08T21:00:00Z'));
    expect(reminderAt(input(1, '2026-12-07'), at('2026-12-07T23:59:00Z'))).toEqual(at('2026-12-08T21:00:00Z'));
    // Across a month and a year.
    expect(reminderAt(input(2, '2026-12-31'), at('2026-12-31T10:00:00Z'))).toEqual(at('2027-01-01T21:00:00Z'));
  });

  test('last play yesterday: 21:00 UTC today while it is ahead, then none', () => {
    expect(reminderAt(input(3, '2026-12-06'), at('2026-12-07T20:59:00Z'))).toEqual(at('2026-12-07T21:00:00Z'));
    expect(reminderAt(input(3, '2026-12-06'), at('2026-12-07T21:00:00Z'))).toBeNull();
    expect(reminderAt(input(3, '2026-12-06'), at('2026-12-07T22:30:00Z'))).toBeNull();
  });

  test('with a Streak Freeze held, a day later: the streak is not about to reset the day after a play', () => {
    expect(reminderAt(input(5, '2026-12-07', 1), at('2026-12-07T08:00:00Z'))).toEqual(at('2026-12-09T21:00:00Z'));
    expect(reminderAt(input(5, '2026-12-06', 2), at('2026-12-07T08:00:00Z'))).toEqual(at('2026-12-08T21:00:00Z'));
    // Yesterday missed: today is the last day the Streak Freeze can cover.
    expect(reminderAt(input(5, '2026-12-05', 1), at('2026-12-07T08:00:00Z'))).toEqual(at('2026-12-07T21:00:00Z'));
  });

  test('two missed days reset it, however many are held', () => {
    expect(reminderAt(input(5, '2026-12-04', 2), at('2026-12-07T08:00:00Z'))).toBeNull();
    expect(reminderAt(input(5, '2026-12-05', 0), at('2026-12-07T08:00:00Z'))).toBeNull();
  });

  test('an unknown count counts as none: the earlier reminder', () => {
    expect(reminderAt(input(5, '2026-12-07', null), at('2026-12-07T08:00:00Z'))).toEqual(at('2026-12-08T21:00:00Z'));
    expect(reminderAt(input(5, '2026-12-05', null), at('2026-12-07T08:00:00Z'))).toBeNull();
  });

  test('the day is the UTC day, not the phone’s', () => {
    // 23:30 in New York on the 6th is already the 7th in UTC, the day of the last play: the next is the 8th.
    expect(reminderAt(input(4, '2026-12-07'), at('2026-12-06T23:30:00-05:00'))).toEqual(at('2026-12-08T21:00:00Z'));
  });

  test('no Daily Streak, no reminder', () => {
    expect(reminderAt(input(0, '2026-12-07'), at('2026-12-07T08:00:00Z'))).toBeNull();
    expect(reminderAt(input(0, null, 2), at('2026-12-07T08:00:00Z'))).toBeNull();
  });
});

test('the words carry the streak and the first-play reward', () => {
  expect(reminderWords(5)).toEqual({
    title: 'Keep your Daily Streak alive',
    body: 'Your 5-day Daily Streak resets soon. Play today to keep it and earn 10 Stepover Points.',
  });
  expect(reminderWords(1).body).toBe('Your 1-day Daily Streak resets soon. Play today to keep it and earn 10 Stepover Points.');
});

describe('syncReminder', () => {
  const now = new Date('2026-12-07T08:00:00Z');

  test('replaces the reminder with one at the new time', async () => {
    allow(true);
    await syncReminder(input(5, '2026-12-07'), now);
    expect(N.cancelAllScheduledNotificationsAsync).toHaveBeenCalled();
    expect(N.scheduleNotificationAsync).toHaveBeenCalledWith({
      identifier: 'daily-streak-reminder',
      content: reminderWords(5),
      trigger: { type: 'date', date: new Date('2026-12-08T21:00:00Z') },
    });
  });

  test('cancels when there is no time', async () => {
    allow(true);
    await syncReminder(input(0, null), now);
    expect(N.cancelAllScheduledNotificationsAsync).toHaveBeenCalled();
    expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  test('the last call wins, even when an earlier one is slower', async () => {
    let grant: (v: Notifications.NotificationPermissionsStatus) => void = () => {};
    N.getPermissionsAsync.mockReturnValueOnce(new Promise((r) => (grant = r)));
    allow(true);
    const first = syncReminder(input(5, '2026-12-06'), now);
    const second = clearReminder();
    grant({ granted: true } as Notifications.NotificationPermissionsStatus);
    await Promise.all([first, second]);
    const [scheduled] = N.scheduleNotificationAsync.mock.invocationCallOrder;
    const cancels = N.cancelAllScheduledNotificationsAsync.mock.invocationCallOrder;
    expect(cancels).toHaveLength(2);
    expect(scheduled).toBeLessThan(cancels[1]);
  });

  test('does nothing while notifications are not allowed', async () => {
    allow(false);
    await syncReminder(input(5, '2026-12-07'), now);
    expect(N.cancelAllScheduledNotificationsAsync).not.toHaveBeenCalled();
    expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
});

test('the reminder row reads on, off, or not asked yet', async () => {
  allow(true);
  await expect(reminderStatus()).resolves.toBe('on');
  allow(false, false);
  await expect(reminderStatus()).resolves.toBe('off');
  allow(false, true);
  await expect(reminderStatus()).resolves.toBe('unasked');
});

describe('the Settings switch', () => {
  const now = new Date('2026-12-07T08:00:00Z');
  // The dialog here writes the asked flag: leave none behind for the ask-once tests below.
  const forget = () => AsyncStorage.multiRemove(['reminder.on', 'reminder.asked']);
  beforeEach(forget);
  afterAll(forget);

  test('is on by default; off in iOS wins over it', async () => {
    allow(true);
    await expect(reminderStatus()).resolves.toBe('on');
    await AsyncStorage.setItem('reminder.on', '0');
    await expect(reminderStatus()).resolves.toBe('switchedOff');
    allow(false, false);
    await expect(reminderStatus()).resolves.toBe('off');
  });

  test('tapping On turns it off and cancels the pending reminder', async () => {
    allow(true);
    await expect(changeReminder()).resolves.toBe('switchedOff');
    expect(N.cancelAllScheduledNotificationsAsync).toHaveBeenCalled();
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  test('while off, a sync schedules nothing and clears what is pending', async () => {
    allow(true);
    await AsyncStorage.setItem('reminder.on', '0');
    await syncReminder(input(5, '2026-12-07'), now);
    expect(N.cancelAllScheduledNotificationsAsync).toHaveBeenCalled();
    expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  test('tapping Off turns it back on without a dialog when iOS allows it', async () => {
    allow(true);
    await AsyncStorage.setItem('reminder.on', '0');
    await expect(changeReminder()).resolves.toBe('on');
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
    await syncReminder(input(5, '2026-12-07'), now);
    expect(N.scheduleNotificationAsync).toHaveBeenCalled();
  });

  test('turning it back on sets the last reminder again at once, without waiting for Home', async () => {
    allow(true);
    await syncReminder(input(4, '2026-12-07'), now);
    await changeReminder();
    N.scheduleNotificationAsync.mockClear();
    await expect(changeReminder()).resolves.toBe('on');
    expect(N.scheduleNotificationAsync).toHaveBeenCalledWith(expect.objectContaining({ content: reminderWords(4) }));
  });

  test('turning it on when iOS never asked shows the dialog', async () => {
    allow(false, true);
    await changeReminder();
    expect(N.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  test('when iOS has it off, the tap opens iOS Settings and changes nothing else', async () => {
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    allow(false, false);
    await expect(changeReminder()).resolves.toBe('off');
    expect(open).toHaveBeenCalled();
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
    await expect(AsyncStorage.getItem('reminder.on')).resolves.toBeNull();
  });
});

test('iOS is asked once, ever', async () => {
  await askReminderOnce();
  await askReminderOnce();
  expect(N.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  await expect(AsyncStorage.getItem('reminder.asked')).resolves.toBe('1');
});

test('a later launch remembers it was asked', async () => {
  // A fresh module, as on the next launch: only the stored flag can stop the dialog.
  await jest.isolateModulesAsync(async () => {
    /* eslint-disable @typescript-eslint/no-require-imports -- a fresh copy of each module needs require */
    const store: typeof AsyncStorage = require('@react-native-async-storage/async-storage');
    const notifications: jest.Mocked<typeof Notifications> = require('expo-notifications');
    const { askReminderOnce: ask }: typeof import('./reminder') = require('./reminder');
    /* eslint-enable @typescript-eslint/no-require-imports */
    await store.setItem('reminder.asked', '1');
    await ask();
    expect(notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});
