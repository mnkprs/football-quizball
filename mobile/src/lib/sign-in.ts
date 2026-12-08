import { GoogleSignin } from '@react-native-google-signin/google-signin';
import * as AppleAuthentication from 'expo-apple-authentication';

import { deletePlayer } from '../api/account';
import { linkFailure, providerOf, tokenRefused, type Provider } from './account';
import { identify, track } from './analytics';
import { ApiError } from './api';
import { supabase } from './supabase';

/** Signing in from Guest. A cancel in Apple's or Google's own dialog is `cancelled`, never an error. */
export type SignInResult =
  | { kind: 'linked' }
  | { kind: 'cancelled' }
  /** The identity already has a Stepover player. Pass `provider` and `token` to `switchAccount` so the player is not asked twice. */
  | { kind: 'conflict'; provider: Provider; token: string }
  | { kind: 'failed' };

/** `tokenRefused`: Supabase refused the token (spent or expired); trying again must start over with `signIn`. */
export type SwitchResult = { kind: 'switched' } | { kind: 'failed'; tokenRefused: boolean };

// The live app's public client ids (frontend capacitor.config.ts), so the token has the audience Supabase accepts.
const GOOGLE = {
  iosClientId: '215249721443-dldujn3efff1onlmft2u30ikih89q294.apps.googleusercontent.com',
  webClientId: '215249721443-drub176d1u1jha7pl9uvvuo596uspbo5.apps.googleusercontent.com',
};
let googleConfigured = false;

/** An id token from Apple or Google; null when the player cancelled. Throws on any other failure. */
async function idToken(provider: Provider): Promise<string | null> {
  if (provider === 'apple') {
    try {
      // No nonce, as the live app sends none.
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME, AppleAuthentication.AppleAuthenticationScope.EMAIL],
      });
      if (!credential.identityToken) throw new Error('Apple sent no identity token');
      return credential.identityToken;
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code === 'ERR_REQUEST_CANCELED') return null;
      throw e;
    }
  }
  if (!googleConfigured) {
    GoogleSignin.configure(GOOGLE);
    googleConfigured = true;
  }
  const result = await GoogleSignin.signIn();
  if (result.type === 'cancelled') return null;
  if (!result.data.idToken) throw new Error('Google sent no id token');
  return result.data.idToken;
}

/**
 * Attaches Apple or Google to this Guest (same user id, so everything stays and the name is unchanged). Nothing is
 * ever merged: an identity that already has a player comes back as `conflict` for the switch question.
 */
export async function signIn(provider: Provider): Promise<SignInResult> {
  let token: string | null;
  try {
    token = await idToken(provider);
  } catch {
    return { kind: 'failed' };
  }
  if (token === null) return { kind: 'cancelled' };
  try {
    const { error } = await supabase.auth.linkIdentity({ provider, token });
    if (error) {
      if (linkFailure(error) === 'failed') return { kind: 'failed' };
      // An earlier link whose reply was lost also answers "already exists": then this player has it, nothing to switch.
      const refreshed = await supabase.auth.refreshSession().catch(() => null);
      if (providerOf(refreshed?.data.user) !== provider) return { kind: 'conflict', provider, token };
    }
  } catch {
    return { kind: 'failed' };
  }
  track('login', { method: provider });
  return { kind: 'linked' };
}

/** Signs in as the player who owns the identity (a different user id). The Guest stays behind. Never retries by itself. */
export async function switchAccount(provider: Provider, token: string): Promise<SwitchResult> {
  try {
    const { data, error } = await supabase.auth.signInWithIdToken({ provider, token });
    if (error) return { kind: 'failed', tokenRefused: tokenRefused(error) };
    // The session's own identify runs only after React redraws: the login must not go to the Guest left behind.
    identify(data.user.id);
  } catch {
    return { kind: 'failed', tokenRefused: false };
  }
  track('login', { method: provider });
  return { kind: 'switched' };
}

/**
 * Signs out; `useSession()` then makes a new Guest by itself. Never offer it to a Guest (it throws the account away).
 * Also forgets the Google account, so the next sign-in can pick another. Failures are ignored.
 */
export async function signOut(): Promise<void> {
  try {
    await GoogleSignin.signOut();
  } catch {}
  try {
    // local: this phone's session goes even offline; the default (global) keeps it when the revoke request fails.
    await supabase.auth.signOut({ scope: 'local' });
  } catch {}
}

/**
 * Deletes `userId` for good, then ends the session (a new Guest follows). `failed`: nothing changed, the session is
 * kept; also when `userId` is no longer signed in, so a switch that landed after the confirmation opened deletes no one.
 */
export async function deleteAccount(userId: string | undefined): Promise<'deleted' | 'failed'> {
  const session = (await supabase.auth.getSession()).data.session;
  if (!session || session.user.id !== userId) return 'failed';
  try {
    await deletePlayer(session.access_token);
  } catch (e) {
    // A delete whose reply was lost (no reply, or a retry refused with 401: the player is gone) may have gone through. Ask Supabase.
    if (e instanceof ApiError && e.status !== 401) return 'failed';
    const { error } = await supabase.auth.getUser(session.access_token).catch(() => ({ error: null }));
    if (error?.code !== 'user_not_found') return 'failed';
  }
  // A sign-out while the reply was on its way already left a new Guest: that one is not signed out.
  if ((await supabase.auth.getSession()).data.session?.user.id === userId) await signOut();
  return 'deleted';
}
