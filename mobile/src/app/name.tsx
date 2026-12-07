import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { getStanding, joinBoard, rename, type Standing } from '@/api/profile';
import { MainButton } from '@/components/button';
import { Glyph } from '@/components/glyph';
import { InnerLine } from '@/components/inner-line';
import { MessageBlock } from '@/components/message-block';
import { NameField } from '@/components/name-field';
import { Screen } from '@/components/screen';
import { nameError, nameProblem } from '@/lib/board';
import { pressed } from '@/lib/motion';
import { useSession } from '@/lib/session';
import { colors, edge, fonts, ledges, radius, spacing, textShadows, type } from '@/theme';

export { ErrorBoundary } from '@/components/route-error';

// Under this the column cannot hold the floodlight title too (375 x 667 with the keyboard): the title moves into the bar.
const COMPACT_BELOW = 414;

type Load = { userId: string; standing: Standing } | 'failed' | null;

/**
 * Join the Board (/name?mode=join) or change the name (/name?mode=rename), over the tabs with the keyboard up.
 * Success goes back; the screen under it reloads on focus.
 */
export default function NameScreen() {
  const join = useLocalSearchParams<{ mode?: string }>().mode !== 'rename';
  const { session } = useSession();
  const userId = session?.user.id;
  const [load, setLoad] = useState<Load>(null);
  const [attempt, setAttempt] = useState(0);
  // The avoiding view measures itself against its parent, which starts under the top safe-area inset.
  const insets = useSafeAreaInsets();
  const [room, setRoom] = useState<number | null>(null);

  useEffect(() => {
    if (!userId) return;
    let live = true;
    getStanding(userId).then(
      (standing) => live && setLoad({ userId, standing }),
      () => live && setLoad('failed'),
    );
    return () => {
      live = false;
    };
  }, [userId, attempt]);

  const [busy, setBusy] = useState(false);
  const compact = room !== null && room < COMPACT_BELOW;
  const title = join ? 'Join the Board' : 'Your name';
  const ready = load && load !== 'failed' && load.userId === userId ? load : null;

  return (
    <Screen scroll={false}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={insets.top} style={styles.fill}>
        <View style={styles.column} onLayout={(e) => setRoom(e.nativeEvent.layout.height)}>
          <View style={styles.bar}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={join ? 'Not now' : 'Cancel'}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => router.back()}
              style={({ pressed: down }) => [styles.out, busy && styles.dim, down && pressed]}>
              <Glyph name="cross" size={14} color={colors.white} stroke={3} />
              <Text style={type.control}>{join ? 'Not now' : 'Cancel'}</Text>
            </Pressable>
            {compact ? (
              <View style={styles.barTitle}>
                <Text accessibilityRole="header" numberOfLines={1} style={[type.title, textShadows.hero]}>
                  {title}
                </Text>
              </View>
            ) : null}
          </View>
          {compact ? null : (
            <View style={styles.titleRow}>
              <Text
                accessibilityRole="header"
                numberOfLines={1}
                style={[join ? styles.joinTitle : type.displayLLong, textShadows.floodlight('#000000')]}>
                {title}
              </Text>
            </View>
          )}

          {/* At the largest text sizes the form outgrows the room over the keyboard: it scrolls, so the field, its error
              line and the button stay reachable. At the usual sizes it fits and nothing moves. */}
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.form}
            alwaysBounceVertical={false}
            keyboardShouldPersistTaps="handled">
            {ready ? (
              <NameForm key={ready.userId} userId={ready.userId} join={join} standing={ready.standing} busy={busy} onBusy={setBusy} />
            ) : load === 'failed' ? (
              <View style={styles.message}>
                <MessageBlock
                  title="Your name did not load."
                  action={{
                    label: 'Try again',
                    onPress: () => {
                      setLoad(null);
                      setAttempt((n) => n + 1);
                    },
                  }}
                />
              </View>
            ) : (
              <View style={styles.message}>
                <MessageBlock loading />
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

/** The field and the action under it. Errors keep what was typed; an edit clears a server error. */
function NameForm({
  userId,
  join,
  standing,
  busy,
  onBusy,
}: {
  /** Whose form this is: the call is refused if another player is signed in by then. */
  userId: string;
  join: boolean;
  standing: Standing;
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  // A Guest's generated name is not offered for the Board; changing the name starts from the current one.
  const [text, setText] = useState(join && !standing.nameChosen ? '' : standing.username);
  const [serverError, setServerError] = useState<string | null>(null);
  const problem = nameProblem(text);
  // The phone's own check shows once something is typed; an empty field keeps the hint.
  const error = serverError ?? (text && problem);
  const onBoard = join || standing.joined;

  const submit = async () => {
    if (busy || problem) return;
    const name = text.trim();
    // Saving the unchanged name simply closes.
    if (!join && name === standing.username) return router.back();
    onBusy(true);
    setServerError(null);
    try {
      await (join ? joinBoard(userId, name, standing) : rename(userId, name));
      router.back();
    } catch (e) {
      setServerError(nameError(e).words);
      onBusy(false);
    }
  };

  const button = (
    <MainButton
      label={join ? 'Join the Board' : 'Save'}
      onPress={submit}
      disabled={problem !== null}
      busy={busy}
      breatheFrom={600}
      accessibilityLabel={busy ? (join ? 'Joining the Board' : 'Saving your name') : undefined}
    />
  );

  return (
    <>
      <View style={styles.fieldBlock}>
        <NameField
          value={text}
          onChangeText={(t) => {
            // While sending, the field keeps what was sent (it stays editable only to keep the keyboard up).
            if (busy) return;
            setText(t);
            setServerError(null);
          }}
          onSubmit={submit}
          error={error || null}
          busy={busy}
          label={onBoard}
        />
      </View>
      {!join && !standing.joined ? (
        <View style={styles.alone}>{button}</View>
      ) : (
        <View style={styles.card}>
          <InnerLine radius={9} />
          <Text style={styles.sentence}>
            {join ? 'Your name and your Score will be shown on the Board to everyone.' : 'This name is shown on the Board.'}
          </Text>
          {join ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="Privacy Policy, opens stepover.xyz"
              hitSlop={6}
              onPress={() => void Linking.openURL('https://stepover.xyz/privacy').catch(() => {})}
              style={styles.link}>
              <View>
                <Text style={styles.sentence}>Privacy Policy</Text>
                <View style={styles.underline} />
              </View>
              <Glyph name="outside" size={14} color={colors.mist} />
            </Pressable>
          ) : null}
          <View style={join ? styles.joinButton : styles.renameButton}>{button}</View>
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { flex: 1 },
  // Full width with the gaps inside, so the card's edges and the button's ledge and glow are not cut at the scroll edge.
  scroll: { flex: 1, marginHorizontal: -spacing.side },
  form: { flexGrow: 1, paddingHorizontal: spacing.side, paddingBottom: 12 },
  bar: { height: 52, flexDirection: 'row', alignItems: 'center', gap: 8 },
  out: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 12,
    paddingRight: 14,
    borderRadius: radius.control,
    backgroundColor: colors.control,
    borderWidth: edge.width,
    borderColor: colors.line.control,
    boxShadow: ledges.control,
  },
  dim: { opacity: 0.5 },
  barTitle: { flex: 1, alignItems: 'center' },
  titleRow: { marginTop: 8, height: 52, alignItems: 'center', justifyContent: 'center' },
  // 54 and 46 are wider than the floodlight row; at 40 it fits.
  joinTitle: { ...type.displayLLong, fontSize: 40, lineHeight: 40, letterSpacing: 0.4 },
  // The spare room splits above and below the field, never one hole.
  fieldBlock: { flex: 1, justifyContent: 'center' },
  message: { flex: 1, justifyContent: 'center' },
  card: {
    paddingTop: 12,
    paddingHorizontal: 12,
    paddingBottom: 15,
    borderRadius: radius.button,
    backgroundColor: colors.plate,
    borderWidth: edge.width,
    borderColor: colors.white,
  },
  sentence: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 20, color: colors.white },
  link: { marginTop: 2, height: 32, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 5 },
  underline: { position: 'absolute', top: 23, left: 0, right: 0, height: 1.5, backgroundColor: colors.white },
  joinButton: { marginTop: 10 },
  renameButton: { marginTop: 12 },
  // The main button's 3 ledge.
  alone: { marginBottom: 3 },
});
