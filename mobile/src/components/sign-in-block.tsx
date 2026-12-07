import * as AppleAuthentication from 'expo-apple-authentication';
import { useNetworkState, type NetworkState } from 'expo-network';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { getMyScore } from '@/api/board';
import { utcDate } from '@/api/daily';
import { getProfile, type PlayerProfile } from '@/api/profile';
import { leftBehind, type GuestHoldings, type Provider } from '@/lib/account';
import { liveDailyStreak } from '@/lib/daily-streak';
import { useMoney } from '@/lib/money';
import { useSession } from '@/lib/session';
import { signIn, switchAccount, type SignInResult, type SwitchResult } from '@/lib/sign-in';
import { colors, edge, type } from '@/theme';

import { Card } from './card';
import { Glyph } from './glyph';
import { InnerLine } from './inner-line';
import { Spinner } from './spinner';

/** A switch whose token is still good (it failed offline, on a 5xx or a 429): the next tap on that button sends it again. */
type Retry = { provider: Provider; token: string } | null;

export type SignInSteps = {
  signIn: (provider: Provider) => Promise<SignInResult>;
  switchAccount: (provider: Provider, token: string) => Promise<SwitchResult>;
  /** What the Guest would leave behind; anything that did not load is null. */
  holdings: () => Promise<GuestHoldings>;
  /** The switch question; true for "Switch". */
  ask: (message: string) => Promise<boolean>;
};

/**
 * One tap's whole sign-in. `failed`: show "Sign-in did not go through. Try again." `retry`: keep it for the next tap.
 * Linked, cancelled and "Stay as Guest" show nothing. A refused token is dropped, so trying again asks Apple or Google anew.
 */
export async function runSignIn(provider: Provider, retry: Retry, steps: SignInSteps): Promise<{ failed: boolean; retry: Retry }> {
  let token: string;
  if (retry?.provider === provider) {
    // The player already said Switch for this token.
    token = retry.token;
  } else {
    const result = await steps.signIn(provider);
    if (result.kind === 'linked' || result.kind === 'cancelled') return { failed: false, retry: null };
    if (result.kind === 'failed') return { failed: true, retry: null };
    const message = leftBehind(await steps.holdings());
    // null: the Guest has nothing to leave behind, so the switch is silent.
    if (message !== null && !(await steps.ask(message))) return { failed: false, retry: null };
    token = result.token;
  }
  const switched = await steps.switchAccount(provider, token);
  if (switched.kind === 'switched') return { failed: false, retry: null };
  return { failed: true, retry: switched.tokenRefused ? null : { provider, token } };
}

const askSwitch = (message: string) =>
  new Promise<boolean>((resolve) =>
    Alert.alert('This account already has a Stepover player', message, [
      { text: 'Stay as Guest', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Switch', onPress: () => resolve(true) },
    ]),
  );

/** One sign-in at a time across the app: Profile and Settings both show the buttons, and two runs would cross. */
const running = { current: false };

/** A day missed: whether the streak lives depends on a Streak Freeze, so it is unknown until they load (as the Profile). */
export function guestStreak(profile: PlayerProfile, freezes: number | null, today = utcDate()): number | null {
  return freezes === null && liveDailyStreak(profile, today, 0) !== liveDailyStreak(profile, today, 1)
    ? null
    : liveDailyStreak(profile, today, freezes);
}

/** Runs the sign-in for a Guest. A tap while one is running (busy, or the switch question open) does nothing. */
function useSignIn() {
  const { session } = useSession();
  const { points, freezes } = useMoney();
  const [busy, setBusy] = useState<Provider | null>(null);
  const [failed, setFailed] = useState(false);
  const retry = useRef<Retry>(null);
  const userId = session?.user.id;

  const holdings = async (): Promise<GuestHoldings> => {
    const [score, streak] = await Promise.all([
      getMyScore().then((r) => r.week_score, () => null),
      userId ? getProfile(userId).then((p) => (p ? guestStreak(p, freezes) : null), () => null) : Promise.resolve(null),
    ]);
    return { points, score, streak, freezes };
  };

  const start = async (provider: Provider) => {
    if (running.current) return;
    running.current = true;
    setBusy(provider);
    setFailed(false);
    const out = await runSignIn(provider, retry.current, { signIn, switchAccount, holdings, ask: askSwitch }).catch(() => ({
      failed: true,
      retry: null,
    }));
    retry.current = out.retry;
    setFailed(out.failed);
    setBusy(null);
    running.current = false;
  };

  return { busy, failed, start };
}

/** No connection only when the phone says so: an unknown state counts as connected, so a guess never disables sign-in. */
export const offline = (network: NetworkState) => network.isConnected === false;

/**
 * The two sign-in buttons for a Guest, Apple first, 12 apart, with the whole flow behind them (busy, the switch
 * question, the failed line 12 under them). Full width; put it inside the screen's own card.
 * With no connection both are at 0.5 and not pressable.
 */
export function SignInButtons() {
  const { busy, failed, start } = useSignIn();
  const noConnection = offline(useNetworkState());
  const appleOff = busy === 'google' || noConnection;
  const googleOff = busy === 'apple' || noConnection;
  const appleCovered = busy !== null || noConnection;
  return (
    <View>
      <View style={styles.buttons}>
        <View style={[styles.box, appleOff && [styles.disabled, styles.untouchable]]}>
          <AppleAuthentication.AppleAuthenticationButton
            buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
            buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.WHITE}
            cornerRadius={10}
            style={styles.apple}
            accessibilityElementsHidden={appleCovered}
            onPress={() => start('apple')}
          />
          {appleCovered ? (
            // The native button takes no children and no disabled prop: a View over it carries its busy (white, with
            // the spinner) or disabled (clear) state for VoiceOver and takes the taps.
            <View
              style={[StyleSheet.absoluteFill, busy === 'apple' && styles.appleBusy]}
              accessible
              accessibilityRole="button"
              accessibilityLabel="Continue with Apple"
              accessibilityState={{ busy: busy === 'apple', disabled: appleOff }}>
              {busy === 'apple' ? <Spinner size={22} color="#000000" stroke={3} /> : null}
            </View>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Continue with Google"
          accessibilityState={{ busy: busy === 'google', disabled: googleOff }}
          disabled={busy !== null || noConnection}
          onPress={() => start('google')}
          style={({ pressed: down }) => [styles.box, styles.google, googleOff && styles.disabled, down && styles.googleDown]}>
          {busy === 'google' ? (
            <Spinner size={22} color={colors.google.ink} stroke={3} />
          ) : (
            <>
              <GoogleG size={20} />
              <Text style={styles.googleLabel}>Continue with Google</Text>
            </>
          )}
        </Pressable>
      </View>
      {failed ? (
        <View style={styles.failed}>
          <ErrorLine text="Sign-in did not go through. Try again." />
        </View>
      ) : null}
    </View>
  );
}

/** The Profile's Guest card: "Keep your progress", the line under it and the sign-in buttons. */
export function GuestSignInBlock() {
  return (
    <Card edgeColor={colors.line.neutral}>
      <InnerLine radius={10} inset={3} />
      <Text accessibilityRole="header" style={type.title}>
        Keep your progress
      </Text>
      <Text style={[type.body, styles.body]}>Sign in and your Stepover Points, Score and streaks follow you to a new phone.</Text>
      <View style={styles.blockButtons}>
        <SignInButtons />
      </View>
    </Card>
  );
}

/** The red disc with the cross, then the message (Barlow-Bold 14/20). Announced when it appears; never colour alone. */
export function ErrorLine({ text }: { text: string }) {
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(text);
  }, [text]);
  return (
    <View style={styles.errorLine} accessible accessibilityRole="alert" accessibilityLabel={text}>
      <View style={styles.errorDisc}>
        <Glyph name="cross" size={10} color={colors.red.ink} stroke={4.5} />
      </View>
      <Text style={styles.errorText}>{text}</Text>
    </View>
  );
}

/** Google's four-colour G (viewBox 48, never recoloured). Decorative. */
export function GoogleG({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" accessible={false} pointerEvents="none">
      <Path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <Path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <Path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <Path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  buttons: { gap: 12 },
  box: { height: 50, borderRadius: 10 },
  disabled: { opacity: 0.5 },
  untouchable: { pointerEvents: 'none' },
  apple: { width: '100%', height: 50 },
  appleBusy: { borderRadius: 10, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
  google: {
    borderWidth: edge.thin,
    borderColor: colors.google.edge,
    backgroundColor: colors.white,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  googleDown: { opacity: 0.85 },
  // The system font, as Apple's button draws its label (Google's button is not a Night part).
  googleLabel: { fontSize: 19, lineHeight: 24, fontWeight: '600', color: colors.google.ink },
  failed: { marginTop: 12 },
  body: { marginTop: 6, color: colors.body },
  blockButtons: { marginTop: 14 },
  errorLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  errorDisc: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.red.main,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorText: { ...type.control, fontSize: 14, lineHeight: 20, color: colors.red.tag, flexShrink: 1 },
});
