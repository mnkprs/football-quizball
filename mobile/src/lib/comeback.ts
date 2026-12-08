import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, Paths } from 'expo-file-system';

import type { streakNotice } from './daily-streak';

// '1' once the player pressed either control on the comeback card; unset before.
const SEEN = 'comeback.seen';

/** What the phone says. `oldApp`: the old Stepover app left its data here. `seen`: either control was pressed. */
export type ComebackPhone = { oldApp: boolean; seen: boolean };

/**
 * Reads both. The old app ran in a web view, which leaves `Library/WebKit` in the app's data container; this app has
 * no web view, so a fresh install has none. Rejects when the seen flag cannot be read.
 */
export async function readComeback(): Promise<ComebackPhone> {
  const seen = (await AsyncStorage.getItem(SEEN)) === '1';
  return { seen, oldApp: !seen && new Directory(Paths.document.parentDirectory, 'Library', 'WebKit').exists };
}

export const markComebackSeen = () => AsyncStorage.setItem(SEEN, '1');

/**
 * DESIGN.md 5.41: Home shows the card to a Guest whose phone held the old app, until either control is pressed.
 * Unknown (`phone` null: not read yet, or the read failed) shows nothing. On a visit with the notice strip the card
 * waits: the strip is about today's Daily Streak, the card keeps until a later visit.
 */
export function showComeback(guest: boolean, phone: ComebackPhone | null, notice: ReturnType<typeof streakNotice>): boolean {
  return guest && phone !== null && phone.oldApp && !phone.seen && notice === null;
}
