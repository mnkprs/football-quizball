import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAnalytics, logEvent, setUserId } from '@react-native-firebase/analytics';

type Mode = 'logo_quiz' | 'solo' | 'daily';

/**
 * The funnel, in the Firebase project the old app logs to (split reports on app_version 4 and up).
 * Install and the day-2 and day-7 return need no code: first_open and sessions are automatic.
 */
type Events = {
  /** The first answer ever given on this install: see `trackFirstAnswer`. */
  first_answer: { mode: Mode; correct: 0 | 1 };
  /** A run that reached its result with at least one answer. */
  run_end: { mode: Mode; answers: number; correct: number };
  /** An offer shown once: the Shop on focus, a sheet when it opens. */
  offer_view: { offer: 'shop' | 'power_sheet' | 'streak_saver'; mode?: Mode | 'shop'; power?: string };
  /**
   * A Stepover Points pack the server has just credited. Never for a replayed credit. No transaction id: crash reports
   * copy every event with its parameters, and that id is tied to the account on the server.
   */
  purchase: {
    value: number;
    currency: string;
    items: { item_id: string; item_name: string; price: number; quantity: 1 }[];
  };
  /** Stepover Points the server has taken: `item_name` is power_<key>, streak_saver or streak_freeze. */
  spend_virtual_currency: { virtual_currency_name: 'stepover_points'; value: number; item_name: string };
  /** A Guest who signed in, or a player who switched to their account. */
  login: { method: 'apple' | 'google' };
};

/** Logs one event. Analytics never breaks play: a failed log is dropped. */
export function track<E extends keyof Events>(event: E, params: Events[E]): void {
  try {
    logEvent(getAnalytics(), event as string, params);
  } catch {}
}

/** Ties events to the player (the Supabase user id, as the old app does). */
export function identify(userId: string | null): void {
  try {
    setUserId(getAnalytics(), userId).catch(() => {});
  } catch {}
}

const FIRST_ANSWER = 'analytics.first-answer';

/** `first_answer`, once per install. */
export async function trackFirstAnswer(mode: Mode, correct: boolean): Promise<void> {
  try {
    if (await AsyncStorage.getItem(FIRST_ANSWER)) return;
    await AsyncStorage.setItem(FIRST_ANSWER, '1');
    track('first_answer', { mode, correct: correct ? 1 : 0 });
  } catch {}
}
