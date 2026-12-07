import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { getAnalytics, logEvent, setUserId } from '@react-native-firebase/analytics';
import { AuthRetryableFetchError } from '@supabase/supabase-js';
import * as AppleAuthentication from 'expo-apple-authentication';

import { ApiError } from './api';
import { leftBehind, linkFailure, providerOf, sessionRestorer, tokenRefused } from './account';
import { deleteAccount, signIn, signOut, switchAccount } from './sign-in';
import { api, supabase } from './supabase';

jest.mock('./supabase', () => ({
  api: jest.fn(),
  supabase: {
    auth: {
      linkIdentity: jest.fn(),
      signInWithIdToken: jest.fn(),
      signOut: jest.fn(),
      refreshSession: jest.fn(),
      getUser: jest.fn(),
      getSession: jest.fn(),
    },
  },
}));
// lib/analytics keeps its once-per-install mark in AsyncStorage.
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
const auth = supabase.auth as unknown as Record<
  'linkIdentity' | 'signInWithIdToken' | 'signOut' | 'refreshSession' | 'getUser' | 'getSession',
  jest.Mock
>;
const mockApi = api as jest.Mock;
const apple = AppleAuthentication.signInAsync as jest.Mock;
const google = GoogleSignin.signIn as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  auth.signOut.mockResolvedValue({ error: null });
  // This phone's player is still the Guest unless a test says otherwise.
  auth.refreshSession.mockResolvedValue({ data: { user: { identities: [{ provider: 'anonymous' }], app_metadata: {} } }, error: null });
  auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'me' }, access_token: 'my-token' } }, error: null });
});

const identity = (provider: string) => ({ provider }) as never;

test('the provider comes from the identities, then app_metadata; a Guest has none', () => {
  expect(providerOf({ identities: [], app_metadata: {} })).toBeNull();
  expect(providerOf({ identities: [identity('anonymous')], app_metadata: { provider: 'anonymous' } })).toBeNull();
  expect(providerOf({ identities: [identity('apple')], app_metadata: {} })).toBe('apple');
  expect(providerOf({ identities: undefined, app_metadata: { providers: ['google'] } })).toBe('google');
  expect(providerOf(null)).toBeNull();
});

test('a link refused because the identity has a player is a conflict; anything else failed', () => {
  expect(linkFailure({ code: 'identity_already_exists' })).toBe('conflict');
  expect(linkFailure({ code: 'email_exists' })).toBe('conflict');
  expect(linkFailure({ code: 'manual_linking_disabled' })).toBe('failed');
  expect(linkFailure({})).toBe('failed');
  expect(linkFailure(null)).toBe('failed');
});

test('a refused token is a 4xx but 429', () => {
  expect(tokenRefused({ status: 400 })).toBe(true);
  expect(tokenRefused({ status: 422 })).toBe(true);
  expect(tokenRefused({ status: 429 })).toBe(false);
  expect(tokenRefused({ status: 0 })).toBe(false);
  expect(tokenRefused({ status: 503 })).toBe(false);
});

test('the switch question names only what is not zero, and is skipped when the Guest has nothing', () => {
  const lead = 'Switch to it? What you earned as a Guest on this phone stays behind';
  const none = { points: 0, score: 0, streak: 0, freezes: 0 };
  expect(leftBehind({ ...none, points: 120, score: 80, streak: 3 })).toBe(`${lead}: 120 Stepover Points, Score 80, Daily Streak 3.`);
  expect(leftBehind({ ...none, points: 2800 })).toBe(`${lead}: 2,800 Stepover Points.`);
  expect(leftBehind({ ...none, points: 1, streak: 1 })).toBe(`${lead}: 1 Stepover Point, Daily Streak 1.`);
  expect(leftBehind(none)).toBeNull();
  // A refunded pack can leave the balance below zero: nothing to lose.
  expect(leftBehind({ ...none, points: -50 })).toBeNull();
});

test('a Streak Freeze bought with the last Stepover Points still makes the screen ask', () => {
  const lead = 'Switch to it? What you earned as a Guest on this phone stays behind';
  const none = { points: 0, score: 0, streak: 0, freezes: 0 };
  expect(leftBehind({ ...none, freezes: 1 })).toBe(`${lead}.`);
  expect(leftBehind({ ...none, points: 30, freezes: 1 })).toBe(`${lead}: 30 Stepover Points.`);
});

test('unknown is not zero: the player is asked while anything is unknown', () => {
  const lead = 'Switch to it? What you earned as a Guest on this phone stays behind';
  const none = { points: 0, score: 0, streak: 0, freezes: 0 };
  expect(leftBehind({ ...none, points: null })).toBe(`${lead}.`);
  expect(leftBehind({ ...none, points: 40, score: null })).toBe(`${lead}: 40 Stepover Points.`);
  expect(leftBehind({ ...none, freezes: null })).toBe(`${lead}.`);
});

test('Apple: links this Guest with the identity token and logs the login', async () => {
  apple.mockResolvedValueOnce({ identityToken: 'apple-jwt' });
  auth.linkIdentity.mockResolvedValueOnce({ data: {}, error: null });
  await expect(signIn('apple')).resolves.toEqual({ kind: 'linked' });
  expect(apple).toHaveBeenCalledWith({ requestedScopes: [0, 1] });
  expect(auth.linkIdentity).toHaveBeenCalledWith({ provider: 'apple', token: 'apple-jwt' });
  expect(logEvent).toHaveBeenCalledWith(getAnalytics(), 'login', { method: 'apple' });
});

// The first Google call in this file: the module configures Google once for its lifetime.
test('Google: configured once with the live client ids, then links with the id token', async () => {
  google.mockResolvedValue({ type: 'success', data: { idToken: 'google-jwt' } });
  auth.linkIdentity.mockResolvedValue({ data: {}, error: null });
  await expect(signIn('google')).resolves.toEqual({ kind: 'linked' });
  await signIn('google');
  expect(GoogleSignin.configure).toHaveBeenCalledTimes(1);
  expect(GoogleSignin.configure).toHaveBeenCalledWith({
    iosClientId: '215249721443-dldujn3efff1onlmft2u30ikih89q294.apps.googleusercontent.com',
    webClientId: '215249721443-drub176d1u1jha7pl9uvvuo596uspbo5.apps.googleusercontent.com',
  });
  expect(auth.linkIdentity).toHaveBeenLastCalledWith({ provider: 'google', token: 'google-jwt' });
  google.mockReset();
  auth.linkIdentity.mockReset();
});

test('a cancel in either dialog is not an error and calls nothing', async () => {
  apple.mockRejectedValueOnce(Object.assign(new Error('canceled'), { code: 'ERR_REQUEST_CANCELED' }));
  await expect(signIn('apple')).resolves.toEqual({ kind: 'cancelled' });
  google.mockResolvedValueOnce({ type: 'cancelled', data: null });
  await expect(signIn('google')).resolves.toEqual({ kind: 'cancelled' });
  expect(auth.linkIdentity).not.toHaveBeenCalled();
  expect(logEvent).not.toHaveBeenCalled();
});

test('a dialog that fails, or gives no token, is failed', async () => {
  apple.mockRejectedValueOnce(Object.assign(new Error('failed'), { code: 'ERR_REQUEST_FAILED' }));
  await expect(signIn('apple')).resolves.toEqual({ kind: 'failed' });
  google.mockResolvedValueOnce({ type: 'success', data: { idToken: null } });
  await expect(signIn('google')).resolves.toEqual({ kind: 'failed' });
  google.mockRejectedValueOnce(new Error('IN_PROGRESS'));
  await expect(signIn('google')).resolves.toEqual({ kind: 'failed' });
  expect(auth.linkIdentity).not.toHaveBeenCalled();
});

test('an identity that has a player hands the token back, and the switch reuses it without asking again', async () => {
  google.mockResolvedValueOnce({ type: 'success', data: { idToken: 'google-jwt' } });
  auth.linkIdentity.mockResolvedValueOnce({ data: {}, error: { code: 'identity_already_exists', status: 422 } });
  await expect(signIn('google')).resolves.toEqual({ kind: 'conflict', provider: 'google', token: 'google-jwt' });
  expect(logEvent).not.toHaveBeenCalled();

  auth.signInWithIdToken.mockResolvedValueOnce({ data: { user: { id: 'owner' } }, error: null });
  await expect(switchAccount('google', 'google-jwt')).resolves.toEqual({ kind: 'switched' });
  expect(auth.signInWithIdToken).toHaveBeenCalledWith({ provider: 'google', token: 'google-jwt' });
  expect(google).toHaveBeenCalledTimes(1);
  expect(logEvent).toHaveBeenCalledWith(getAnalytics(), 'login', { method: 'google' });
  // The login goes to the player switched to, not the Guest left behind.
  expect(setUserId).toHaveBeenCalledWith(getAnalytics(), 'owner');
  expect((setUserId as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan((logEvent as jest.Mock).mock.invocationCallOrder[0]);
});

test('an email that already has a player is a conflict too', async () => {
  apple.mockResolvedValueOnce({ identityToken: 'apple-jwt' });
  auth.linkIdentity.mockResolvedValueOnce({ data: {}, error: { code: 'email_exists', status: 400 } });
  await expect(signIn('apple')).resolves.toEqual({ kind: 'conflict', provider: 'apple', token: 'apple-jwt' });
});

test('a retry after a link whose reply was lost is linked, not a switch question', async () => {
  apple.mockResolvedValueOnce({ identityToken: 'apple-jwt' });
  auth.linkIdentity.mockResolvedValueOnce({ data: {}, error: { code: 'identity_already_exists', status: 422 } });
  auth.refreshSession.mockResolvedValueOnce({ data: { user: { identities: [identity('apple')], app_metadata: {} } }, error: null });
  await expect(signIn('apple')).resolves.toEqual({ kind: 'linked' });
  expect(logEvent).toHaveBeenCalledWith(getAnalytics(), 'login', { method: 'apple' });
});

test('a link refused for another reason, or a thrown one, is failed', async () => {
  apple.mockResolvedValue({ identityToken: 'apple-jwt' });
  auth.linkIdentity.mockResolvedValueOnce({ data: {}, error: { code: 'manual_linking_disabled', status: 422 } });
  await expect(signIn('apple')).resolves.toEqual({ kind: 'failed' });
  auth.linkIdentity.mockRejectedValueOnce(new TypeError('Network request failed'));
  await expect(signIn('apple')).resolves.toEqual({ kind: 'failed' });
  apple.mockReset();
});

test('a switch says whether the token itself was refused, and never retries', async () => {
  auth.signInWithIdToken.mockResolvedValueOnce({ data: {}, error: { status: 400, message: 'Bad ID token' } });
  await expect(switchAccount('apple', 'old')).resolves.toEqual({ kind: 'failed', tokenRefused: true });
  auth.signInWithIdToken.mockResolvedValueOnce({ data: {}, error: { status: 0, message: 'offline' } });
  await expect(switchAccount('apple', 'old')).resolves.toEqual({ kind: 'failed', tokenRefused: false });
  auth.signInWithIdToken.mockRejectedValueOnce(new Error('boom'));
  await expect(switchAccount('apple', 'old')).resolves.toEqual({ kind: 'failed', tokenRefused: false });
  expect(auth.signInWithIdToken).toHaveBeenCalledTimes(3);
  expect(logEvent).not.toHaveBeenCalled();
});

test('sign out forgets Google, ignoring its failure, then ends the session on this phone', async () => {
  (GoogleSignin.signOut as jest.Mock).mockRejectedValueOnce(new Error('not signed in'));
  await signOut();
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  const [google] = (GoogleSignin.signOut as jest.Mock).mock.invocationCallOrder;
  expect(google).toBeLessThan(auth.signOut.mock.invocationCallOrder[0]);
  auth.signOut.mockRejectedValueOnce(new Error('storage'));
  await expect(signOut()).resolves.toBeUndefined();
});

test('delete ends the session only after the server deleted the player', async () => {
  mockApi.mockResolvedValueOnce(null);
  await expect(deleteAccount('me')).resolves.toBe('deleted');
  expect(mockApi).toHaveBeenCalledWith('/api/profile/account', { method: 'DELETE', empty: true, token: 'my-token' });
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
});

test('a delete confirmed for a player who is no longer signed in sends nothing', async () => {
  // The Guest confirmed; a switch to an existing account landed before the delete read its session.
  await expect(deleteAccount('guest')).resolves.toBe('failed');
  await expect(deleteAccount(undefined)).resolves.toBe('failed');
  expect(mockApi).not.toHaveBeenCalled();
  expect(auth.signOut).not.toHaveBeenCalled();
});

test('a delete whose reply was lost is deleted once Supabase says the player is gone', async () => {
  const refused = new ApiError(401, undefined, 'Invalid or expired token');
  mockApi.mockRejectedValueOnce(refused);
  auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { code: 'user_not_found', status: 403 } });
  await expect(deleteAccount('me')).resolves.toBe('deleted');
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  // Asked about the deleted player's token, never whoever is signed in now.
  expect(auth.getUser).toHaveBeenCalledWith('my-token');
  // A 401 for a player who still exists is a failure like any other.
  mockApi.mockRejectedValueOnce(refused);
  auth.getUser.mockResolvedValueOnce({ data: { user: { id: 'me' } }, error: null });
  await expect(deleteAccount('me')).resolves.toBe('failed');
  expect(auth.signOut).toHaveBeenCalledTimes(1);
});

test('a failed delete keeps the session', async () => {
  mockApi.mockRejectedValueOnce(new ApiError(500, undefined, 'Request failed (500)'));
  await expect(deleteAccount('me')).resolves.toBe('failed');
  expect(auth.signOut).not.toHaveBeenCalled();
  expect(GoogleSignin.signOut).not.toHaveBeenCalled();
});

test('a delete with no reply is deleted once Supabase says the player is gone, and failed while it does not', async () => {
  mockApi.mockRejectedValueOnce(new TypeError('Network request failed'));
  auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { code: 'user_not_found', status: 403 } });
  await expect(deleteAccount('me')).resolves.toBe('deleted');
  expect(auth.signOut).toHaveBeenCalledTimes(1);
  mockApi.mockRejectedValueOnce(new TypeError('Network request failed'));
  auth.getUser.mockResolvedValueOnce({ data: { user: { id: 'me' } }, error: null });
  await expect(deleteAccount('me')).resolves.toBe('failed');
  expect(auth.signOut).toHaveBeenCalledTimes(1);
});

test('a late delete reply never signs out the Guest who came after a sign-out', async () => {
  auth.getSession
    .mockResolvedValueOnce({ data: { session: { user: { id: 'me' }, access_token: 'my-token' } }, error: null })
    .mockResolvedValueOnce({ data: { session: { user: { id: 'new-guest' } } }, error: null });
  mockApi.mockResolvedValueOnce(null);
  await expect(deleteAccount('me')).resolves.toBe('deleted');
  expect(auth.signOut).not.toHaveBeenCalled();
});

describe('restoring the session', () => {
  const guest = { data: { session: { user: { id: 'guest' } } }, error: null };
  const none = { data: { session: null }, error: null };
  const fakeAuth = () => ({ getSession: jest.fn(), signInAnonymously: jest.fn() });

  test('a refresh that failed offline keeps the saved session: no new Guest, an error to retry', async () => {
    const a = fakeAuth();
    a.getSession.mockResolvedValueOnce({ data: { session: null }, error: new AuthRetryableFetchError('Network request failed', 0) });
    const onError = jest.fn();
    await sessionRestorer(a as never, onError)();
    expect(a.signInAnonymously).not.toHaveBeenCalled();
    expect(onError).toHaveBeenLastCalledWith('Check your connection and try again.');
  });

  test('a second call while one runs makes no second Guest', async () => {
    const a = fakeAuth();
    let made = false;
    a.getSession.mockImplementation(async () => (made ? guest : none));
    a.signInAnonymously.mockImplementation(async () => {
      made = true;
      return { data: {}, error: null };
    });
    const restore = sessionRestorer(a as never, jest.fn());
    await Promise.all([restore(), restore()]);
    expect(a.signInAnonymously).toHaveBeenCalledTimes(1);
    // The second call still ran, after the first: it found the Guest.
    expect(a.getSession).toHaveBeenCalledTimes(2);
  });

  test('a session read or a Guest sign-up that throws reaches the error, so Home can offer a retry', async () => {
    const a = fakeAuth();
    const onError = jest.fn();
    const restore = sessionRestorer(a as never, onError);
    a.getSession.mockRejectedValueOnce(new Error('storage'));
    await restore();
    expect(onError).toHaveBeenLastCalledWith('Check your connection and try again.');
    a.getSession.mockResolvedValueOnce(none);
    a.signInAnonymously.mockRejectedValueOnce(new Error('disk full'));
    await restore();
    expect(onError).toHaveBeenLastCalledWith('Check your connection and try again.');
    a.getSession.mockResolvedValueOnce(guest);
    await restore();
    expect(onError).toHaveBeenLastCalledWith(null);
  });
});
