import { Pressable, StyleSheet, Text, View } from 'react-native';

import { pressed } from '@/lib/motion';
import { colors, edge, ledges, radius, type } from '@/theme';

import { InnerLine } from './inner-line';

/** What Home's Daily hero gives up while the card shows: its 81 (15 above, 56, 10 below) less the 70 of pitch it takes. */
export const comebackGiveUp = 11;

const lead = 'Played Stepover before?';
const line = 'Sign in to get your account back.';

/** DESIGN.md 5.41: Home's one-time card for a Guest whose phone held the old app. Flat; its two controls are pressable. */
export function ComebackCard({ onSignIn, onNotNow }: { onSignIn: () => void; onNotNow: () => void }) {
  return (
    <View style={styles.card}>
      <InnerLine radius={radius.innerSm} />
      <View accessible accessibilityRole="text" accessibilityLabel={`${lead} ${line}`} style={styles.words}>
        <Text style={[type.noticeLead, styles.lead]}>{lead}</Text>
        <Text style={[type.noticeLine, styles.line]}>{line}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Not now"
        onPress={onNotNow}
        style={({ pressed: down }) => [styles.control, down && pressed]}>
        <Text style={type.control} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          Not now
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Sign in"
        onPress={onSignIn}
        style={({ pressed: down }) => [styles.control, styles.signIn, down && pressed]}>
        <Text style={type.control} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          Sign in
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 15,
    marginBottom: 10,
    minHeight: 56,
    paddingLeft: 12,
    paddingRight: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.line.neutral,
    backgroundColor: colors.plate,
  },
  words: { flex: 1, minWidth: 0, marginRight: 2 },
  lead: { color: colors.white },
  line: { color: colors.body },
  control: {
    height: 44,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: radius.control,
    borderWidth: edge.width,
    borderColor: colors.line.control,
    backgroundColor: colors.control,
    boxShadow: ledges.control,
  },
  // The way in reads a step brighter than the way out: the second button's fill and edge, at control size.
  signIn: { borderColor: colors.line.neutral, backgroundColor: colors.second },
});
