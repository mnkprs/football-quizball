import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Linking } from 'react-native';

import { DAY_MS } from './daily-streak';

// shortcut: mirrors POINTS_VALUES.DAILY_LOGIN in backend/src/stepovr/stepovr.constants.ts (the first play of a day
// pays it), because no endpoint sends it. Read it from the server once one does.
export const FIRST_PLAY_POINTS = 10;

/** The reminder's hour in UTC: three hours before the Daily Streak resets at 00:00 UTC, as the server's own reminder. */
const REMINDER_HOUR_UTC = 21;
// One fixed id: scheduling it again replaces the pending one, so two quick syncs never leave two reminders.
const REMINDER_ID = 'daily-streak-reminder';
const ASKED = 'reminder.asked';
// The Settings switch: '0' when the player turned the reminder off in the app; anything else (unset) is on.
const SWITCH = 'reminder.on';

const switchedOn = async () => (await AsyncStorage.getItem(SWITCH)) !== '0';

/**
 * `profile`: Home's loaded profile (the stored Daily Streak and the UTC day of the last play). `freezes`: the
 * Streak Freezes held, null while unknown.
 */
export type ReminderInput = {
  profile: { current_daily_streak: number; last_active_date: string | null };
  freezes: number | null;
};

/**
 * When the one reminder fires, or null for none: 21:00 UTC on the last day a play still keeps the Daily Streak, while
 * that is ahead. As the server counts it (updateDailyStreak, UTC days), that day is the day after the last play, or two
 * days after with a Streak Freeze held (a gap of two missed days resets it however many are held). No streak, no reminder.
 */
export function reminderAt({ profile, freezes }: ReminderInput, now: Date): Date | null {
  if (!profile.last_active_date || profile.current_daily_streak < 1) return null;
  // An unknown count counts as none: the earlier reminder is the safe side. A keep day already past means the streak is gone.
  const at = new Date(Date.parse(`${profile.last_active_date}T${REMINDER_HOUR_UTC}:00:00Z`) + (freezes ? 2 : 1) * DAY_MS);
  return at > now ? at : null;
}

/** The words of the reminder (spec section 6). */
export function reminderWords(streak: number) {
  return {
    title: 'Keep your Daily Streak alive',
    body: `Your ${streak}-day Daily Streak resets soon. Play today to keep it and earn ${FIRST_PLAY_POINTS} Stepover Points.`,
  };
}

let syncing = Promise.resolve();
// Home's last input, so turning the Settings switch back on can set the reminder at once (Home may not refocus).
let last: ReminderInput | null = null;

/**
 * Sets the one reminder for what Home knows now, or cancels it when there is none. Does nothing while notifications
 * are not allowed; schedules nothing while the Settings switch is off. Local only: the app never registers for server push. A failure leaves things as they were.
 * Calls run one after another, so the last one called always wins (an earlier one cannot schedule after it cancels).
 */
export function syncReminder(input: ReminderInput, now = new Date()): Promise<void> {
  last = input;
  syncing = syncing.then(() => sync(input, now));
  return syncing;
}

/**
 * A run's graded answer: today is played, so a reminder for today is now wrong. Home sets tomorrow's on its next
 * focus. Also what Home calls when the player it loaded is no longer this phone's player.
 */
export const clearReminder = () => syncReminder({ profile: { current_daily_streak: 0, last_active_date: null }, freezes: 0 });

async function sync(input: ReminderInput, now: Date): Promise<void> {
  try {
    if (!(await Notifications.getPermissionsAsync()).granted) return;
    await Notifications.cancelAllScheduledNotificationsAsync();
    const date = reminderAt(input, now);
    if (!date || !(await switchedOn())) return;
    await Notifications.scheduleNotificationAsync({
      identifier: REMINDER_ID,
      // A reminder ahead means the streak is still alive, so the stored number is the live one.
      content: reminderWords(input.profile.current_daily_streak),
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date },
    });
  } catch {}
}

/** iOS's own dialog; remembered before it shows, so it is never asked twice. */
async function ask(): Promise<void> {
  await AsyncStorage.setItem(ASKED, '1');
  await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } });
}

let asking: Promise<void> | null = null;

/**
 * Home calls it once the player has played today: asks once ever. Someone who allowed notifications in the old app
 * sees no dialog (iOS answers at once). Resolves when it is settled, so the reminder can be set right after.
 */
export function askReminderOnce(): Promise<void> {
  asking ??= AsyncStorage.getItem(ASKED)
    .then((asked) => (asked ? undefined : ask()))
    .catch(() => {});
  return asking;
}

/**
 * The Settings row. 'on': switched on and allowed by iOS. 'switchedOff': the player turned it off in the app.
 * 'unasked': switched on, but iOS has never asked. 'off': iOS has notifications off for the app (only iOS Settings
 * can turn them back on), whatever the switch says.
 */
export type ReminderStatus = 'on' | 'switchedOff' | 'unasked' | 'off';

export async function reminderStatus(): Promise<ReminderStatus> {
  const p = await Notifications.getPermissionsAsync();
  if (!p.granted && !p.canAskAgain) return 'off';
  if (!(await switchedOn())) return 'switchedOff';
  return p.granted ? 'on' : 'unasked';
}

/**
 * Tapping the Settings row. 'on': switches it off and cancels the pending reminder. 'switchedOff' or 'unasked':
 * switches it on, asks with iOS's dialog if iOS never asked, and sets the reminder again from Home's last input. 'off':
 * opens the app's page in iOS Settings and resolves right away, so read reminderStatus() again when the app comes back.
 */
export async function changeReminder(): Promise<ReminderStatus> {
  const status = await reminderStatus();
  if (status === 'on') {
    await AsyncStorage.setItem(SWITCH, '0');
    // In the sync queue, so a sync already running cannot schedule after this cancel.
    syncing = syncing.then(() => Notifications.cancelAllScheduledNotificationsAsync()).catch(() => {});
    await syncing;
  } else if (status === 'off') {
    await Linking.openSettings();
  } else {
    await AsyncStorage.removeItem(SWITCH);
    if (!(await Notifications.getPermissionsAsync()).granted) await ask();
    if (last) await syncReminder(last);
  }
  return reminderStatus();
}
