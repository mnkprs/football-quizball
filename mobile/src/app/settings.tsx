import Constants from 'expo-constants';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { getStanding } from '@/api/profile';
import { Card } from '@/components/card';
import { FloodlightTitle } from '@/components/floodlight-title';
import { Glyph } from '@/components/glyph';
import { InnerLine } from '@/components/inner-line';
import { ListRow } from '@/components/list-row';
import { Screen } from '@/components/screen';
import { SectionTag } from '@/components/section-tag';
import { GoogleG, SignInButtons } from '@/components/sign-in-block';
import { pressed } from '@/lib/motion';
import { changeReminder, reminderStatus, type ReminderStatus } from '@/lib/reminder';
import { useSession } from '@/lib/session';
import { deleteAccount, signOut } from '@/lib/sign-in';
import { colors, edge, fonts, ledges, radius, spacing, type } from '@/theme';

export { ErrorBoundary } from '@/components/route-error';

const SITE = 'https://stepover.xyz';
const PROVIDER_WORDS = { apple: 'Signed in with Apple', google: 'Signed in with Google' } as const;

const help = [
  { label: 'Support', url: `${SITE}/support`, opens: 'stepover.xyz' },
  { label: 'Privacy Policy', url: `${SITE}/privacy`, opens: 'stepover.xyz' },
  { label: 'Terms of Service', url: `${SITE}/terms`, opens: 'stepover.xyz' },
  { label: 'Contact us', url: 'mailto:admin@stepover.xyz', opens: 'Mail' },
];

/** Pushed over the tabs from the header's Settings button: Account, Reminder, Help, Delete account, the version. */
export default function Settings() {
  const { session, provider } = useSession();
  const userId = session?.user.id;
  const [name, setName] = useState<{ userId: string; username: string } | null>(null);

  // On focus: the name may have changed on the name screen.
  useFocusEffect(
    useCallback(() => {
      if (!userId || !provider) return;
      let live = true;
      getStanding(userId).then(
        (s) => live && setName({ userId, username: s.username }),
        () => {},
      );
      return () => {
        live = false;
      };
    }, [userId, provider]),
  );

  const askSignOut = () =>
    Alert.alert(
      'Sign out?',
      'You will play as a new Guest on this phone. Sign in again to get your Stepover Points and Score back.',
      [
        { text: 'Cancel', style: 'cancel' },
        // useSession makes the new Guest; this screen stays and redraws as a Guest.
        { text: 'Sign out', onPress: () => void signOut() },
      ],
    );

  const deleting = useRef(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const askDelete = () => {
    // The player this confirmation is shown for: a switch landing while it is open must not be the one deleted.
    const target = userId;
    Alert.alert(
      'Delete your account?',
      'This deletes your player for good: your name, your Stepover Points (bought ones too), your Score and your streaks. It cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete account',
          style: 'destructive',
          onPress: async () => {
            if (deleting.current) return;
            deleting.current = true;
            setDeleteBusy(true);
            const result = await deleteAccount(target);
            deleting.current = false;
            setDeleteBusy(false);
            // The new Guest arrives by itself.
            if (result === 'deleted') router.dismissTo('/');
            else Alert.alert('Could not delete your account.', 'Try again, or email admin@stepover.xyz.');
          },
        },
      ],
    );
  };

  const shownName = name && name.userId === userId ? name.username : null;

  return (
    <Screen scroll={false}>
      <View style={styles.bar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => router.back()}
          style={({ pressed: down }) => [styles.back, down && pressed]}>
          <Glyph name="back" size={16} color={colors.white} />
          <Text style={type.control}>Back</Text>
        </Pressable>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <View style={styles.title}>
          <FloodlightTitle text="Settings" />
        </View>

        <SectionTag text="Account" gap={10} />
        {provider ? (
          <>
            <View
              style={styles.plate}
              accessible
              accessibilityLabel={`${PROVIDER_WORDS[provider]}${shownName ? ` as ${shownName}` : ''}`}>
              <InnerLine radius={7} />
              {provider === 'apple' ? (
                <Text style={styles.appleMark}>{''}</Text>
              ) : (
                <View style={styles.googleMark}>
                  <GoogleG size={15} />
                </View>
              )}
              <Text style={styles.plateLabel} numberOfLines={1}>
                {PROVIDER_WORDS[provider]}
              </Text>
              <Text style={styles.plateName} numberOfLines={1}>
                {shownName ?? ''}
              </Text>
            </View>
            <View style={styles.gap8}>
              <ListRow label="Sign out" onPress={askSignOut} disabled={deleteBusy} />
            </View>
          </>
        ) : (
          <Card edgeColor={colors.line.neutral} style={styles.guest}>
            <InnerLine radius={10} inset={3} />
            <Text style={styles.guestText}>
              <Text style={styles.guestLead}>Playing as Guest.</Text> Your progress lives on this phone only.
            </Text>
            <View style={styles.signIn}>
              <SignInButtons />
            </View>
          </Card>
        )}

        {/* 16 after the row's 2 ledge; the Guest card has none. */}
        <SectionTag text="Reminder" gap={provider ? 18 : 16} />
        <Reminder />

        <SectionTag text="Help" gap={16} />
        {help.map((h) => (
          <View key={h.label} style={styles.gap8}>
            <ListRow
              label={h.label}
              end="outside"
              accessibilityLabel={`${h.label}, opens ${h.opens}`}
              onPress={() => void Linking.openURL(h.url).catch(() => {})}
            />
          </View>
        ))}

        {/* Apart from the rest: 24 after the ledge. White, never red; the system alert confirms. */}
        <View style={styles.delete}>
          <ListRow label="Delete account" lead="trash" onPress={askDelete} busy={deleteBusy} />
        </View>

        <View style={styles.version}>
          <Text style={styles.versionText}>Stepover {Constants.expoConfig?.version}</Text>
        </View>
      </ScrollView>
    </Screen>
  );
}

/** The reminder switch and its note. Read on mount and whenever the app comes back (iOS Settings may have changed it). */
function Reminder() {
  const [status, setStatus] = useState<ReminderStatus | null>(null);
  const changing = useRef(false);

  useEffect(() => {
    let live = true;
    const read = () =>
      reminderStatus().then(
        (s) => live && setStatus(s),
        () => {},
      );
    read();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && read());
    return () => {
      live = false;
      sub.remove();
    };
  }, []);

  const change = async () => {
    if (changing.current) return;
    changing.current = true;
    const next = await changeReminder().catch(() => null);
    if (next) setStatus(next);
    changing.current = false;
  };

  const denied = status === 'off';
  return (
    <>
      <View style={styles.gap8}>
        {denied ? (
          <ListRow
            label="Daily Streak reminder"
            value={false}
            end="outside"
            accessibilityLabel="Daily Streak reminder, Off, opens Settings"
            onPress={change}
          />
        ) : (
          <ListRow
            label="Daily Streak reminder"
            // Not drawn until it is known: never a guessed On or Off.
            value={status === null ? undefined : status === 'on'}
            toggle
            disabled={status === null}
            onPress={change}
          />
        )}
      </View>
      <View style={styles.note}>
        <Text style={styles.noteText}>
          {denied ? <Text style={styles.noteLead}>Notifications for Stepover are off in iOS Settings. </Text> : null}
          One notification on a day your Daily Streak is about to reset. Nothing else.
        </Text>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  bar: { height: 52, flexDirection: 'row', alignItems: 'center' },
  back: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 10,
    paddingRight: 16,
    borderRadius: radius.control,
    backgroundColor: colors.control,
    borderWidth: edge.width,
    borderColor: colors.line.control,
    boxShadow: ledges.control,
  },
  // Full width, so the rows' ledges are not clipped at the column's edge.
  scroll: { flex: 1, marginHorizontal: -spacing.side },
  // No tab bar here: the content ends 12 above the home indicator.
  content: { paddingHorizontal: spacing.side, paddingBottom: 12 },
  title: { marginTop: 8 },
  plate: {
    marginTop: 8,
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    borderRadius: radius.tile,
    backgroundColor: colors.plate,
    borderWidth: edge.width,
    borderColor: colors.line.card,
  },
  // Apple's logo from the system font (U+F8FF), as Apple's own button draws it.
  appleMark: { fontSize: 20, lineHeight: 22, marginTop: -3, color: colors.white },
  googleMark: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
  plateLabel: { ...type.option },
  plateName: { ...type.sub, color: colors.mist, flex: 1, minWidth: 0, textAlign: 'right' },
  gap8: { marginTop: 8 },
  guest: { marginTop: 8, paddingTop: 14, paddingHorizontal: 14, paddingBottom: 16 },
  guestText: { ...type.sub, color: colors.body },
  guestLead: { fontFamily: fonts.bold, color: colors.white },
  signIn: { marginTop: 14 },
  note: { marginTop: 8, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8, backgroundColor: colors.backingNote },
  noteText: { fontFamily: fonts.semiBold, fontSize: 13, lineHeight: 17, color: colors.mist },
  noteLead: { fontFamily: fonts.bold, color: colors.white },
  delete: { marginTop: 26 },
  version: {
    marginTop: 16,
    alignSelf: 'center',
    paddingVertical: 3,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.backingNote,
  },
  versionText: { fontFamily: fonts.semiBold, fontSize: 12, lineHeight: 14, color: colors.mist },
});
