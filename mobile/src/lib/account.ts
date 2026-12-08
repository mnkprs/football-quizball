import { isAuthRetryableFetchError, type SupabaseClient, type User } from '@supabase/supabase-js';

import { failureText } from './api';
import { amount } from './shop';

/** The two ways to sign in. A Guest has neither. */
export type Provider = 'apple' | 'google';

/**
 * Apple or Google from the user's identities (or `app_metadata.providers` when the identities are missing); null for a
 * Guest. Not from `is_anonymous`: Supabase leaves it true after a link when Apple sends no email.
 */
export function providerOf(user: Pick<User, 'identities' | 'app_metadata'> | null | undefined): Provider | null {
  if (!user) return null;
  const names = [...(user.identities ?? []).map((i) => i.provider), ...(user.app_metadata?.providers ?? [])];
  return names.find((p): p is Provider => p === 'apple' || p === 'google') ?? null;
}

/**
 * A refused `linkIdentity`: `conflict` when the Apple or Google identity already has a Stepover player
 * (`identity_already_exists`, 422) or its email is another player's (`email_exists`, 400); anything else `failed`.
 */
export function linkFailure(error: { code?: string } | null | undefined): 'conflict' | 'failed' {
  return error?.code === 'identity_already_exists' || error?.code === 'email_exists' ? 'conflict' : 'failed';
}

/**
 * Whether a refused `signInWithIdToken` refused the token itself (spent, expired, wrong): any 4xx but 429. Then trying
 * again must ask Apple or Google for a new token; otherwise (offline, 5xx, 429) the same token can be sent again.
 */
export function tokenRefused(error: { status?: number } | null | undefined): boolean {
  const status = error?.status ?? 0;
  return status >= 400 && status < 500 && status !== 429;
}

/**
 * What a Guest holds, for the switch question. null: not known yet. `freezes`: Streak Freezes, which are only ever
 * bought, so one counts as something to leave behind.
 * shortcut: Power charges are not counted, because every player starts with free ones and the app cannot tell a bought
 * charge from a starter; count them once the server says which were bought.
 */
export type GuestHoldings = {
  points: number | null;
  score: number | null;
  streak: number | null;
  freezes: number | null;
};

/**
 * The switch question's message, naming only what the Guest would leave behind ("…: 120 Stepover Points, Score 80,
 * Daily Streak 3."). null when the Guest has nothing: the screen then switches without asking. Unknown is not zero:
 * while anything is unknown the player is asked. Streak Freezes are not named (the spec has no words for them) but
 * still make the screen ask.
 */
export function leftBehind({ points, score, streak, freezes }: GuestHoldings): string | null {
  const items = [
    points !== null && points > 0 ? `${amount(points)} Stepover ${points === 1 ? 'Point' : 'Points'}` : null,
    score !== null && score > 0 ? `Score ${amount(score)}` : null,
    streak !== null && streak > 0 ? `Daily Streak ${streak}` : null,
  ].filter((s) => s !== null);
  const unnamed = (freezes ?? 0) > 0;
  const unknown = points === null || score === null || streak === null || freezes === null;
  if (items.length === 0 && !unnamed && !unknown) return null;
  const lead = 'Switch to it? What you earned as a Guest on this phone stays behind';
  return items.length ? `${lead}: ${items.join(', ')}.` : `${lead}.`;
}

/**
 * Restores the saved session, or starts a Guest when there is none; `onError` gets the words for a failure, or null
 * once one went through. One runs at a time: a call made meanwhile (a SIGNED_OUT, a retry) runs once after it, so
 * two Guests are never made at once.
 */
export function sessionRestorer(
  auth: Pick<SupabaseClient['auth'], 'getSession' | 'signInAnonymously'>,
  onError: (message: string | null) => void,
): () => Promise<void> {
  let running = false;
  let again = false;
  const once = async () => {
    const { data, error } = await auth.getSession();
    if (data.session) return;
    // A refresh that failed for want of a connection keeps the saved session: a new Guest would overwrite it.
    if (isAuthRetryableFetchError(error)) throw error;
    const { error: signUpError } = await auth.signInAnonymously();
    if (signUpError) throw signUpError;
  };
  return async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    do {
      again = false;
      try {
        await once();
        onError(null);
      } catch (e) {
        onError(failureText(e));
      }
    } while (again);
    running = false;
  };
}
