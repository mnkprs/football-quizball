import { router, type Href } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { num } from '@/lib/format';
import { useMoney } from '@/lib/money';
import { pressed } from '@/lib/motion';
import { useSession } from '@/lib/session';
import { colors, edge, ledges, radius, type } from '@/theme';

import { Glyph } from './glyph';
import { InnerLine } from './inner-line';
import { LetterDisc } from './letter-disc';
import { PointsCoin } from './points-coin';
import { RollingNumeral } from './rolling-numeral';

/**
 * DESIGN.md 5.3: the app header row of the tab screens (never in a run): 52 high, the profile button left, the
 * Stepover Points chip and Settings right. `name`: the player's name, null while unknown (no profile button then).
 * The chip opens the Shop unless `onPointsPress` says otherwise; it shows once the balance is known.
 */
export function AppHeader({ name, onPointsPress }: { name: string | null; onPointsPress?: () => void }) {
  const { guest } = useSession();
  const { points } = useMoney();
  return (
    <View style={styles.header}>
      {name === null ? <View /> : <ProfileButton name={name} guest={guest} />}
      <View style={styles.headerEnd}>
        {points === null ? null : <PointsChip points={points} onPress={onPointsPress ?? (() => router.navigate('/shop'))} />}
        {/* shortcut: '/settings' is missing from the generated .expo/types until the next `expo start`; drop the cast then. */}
        <SettingsButton onPress={() => router.push('/settings' as Href)} />
      </View>
    </View>
  );
}

/** The letter disc and the name; a Guest also gets "Guest" over the name. Opens the Profile. */
function ProfileButton({ name, guest }: { name: string; guest: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={guest ? `Profile. Guest, ${name}` : `Profile, ${name}`}
      onPress={() => router.navigate('/profile')}
      style={({ pressed: down }) => [styles.profile, !guest && styles.profileSignedIn, down && pressed]}>
      <LetterDisc name={name} size={34} />
      <View style={styles.names}>
        {guest ? <Text style={[type.label, styles.mist]} maxFontSizeMultiplier={1.3}>Guest</Text> : null}
        <Text style={guest ? styles.guestName : type.control} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={1.3}>
          {name}
        </Text>
      </View>
    </Pressable>
  );
}

/** The player's Stepover Points (coin and number, no label). */
function PointsChip({ points, onPress }: { points: number; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${num(points)} Stepover Points`}
      onPress={onPress}
      style={({ pressed: down }) => [styles.points, down && pressed]}>
      <InnerLine radius={5} />
      <PointsCoin size={24} />
      <RollingNumeral value={points} delay={200} style={styles.pointsNumeral} slant={2} />
    </Pressable>
  );
}

function SettingsButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Settings"
      onPress={onPress}
      style={({ pressed: down }) => [styles.settings, down && pressed]}>
      <Glyph name="cog" size={22} color={colors.white} />
    </Pressable>
  );
}

const control = {
  height: 44,
  borderWidth: edge.width,
  borderColor: colors.line.control,
  backgroundColor: colors.control,
  boxShadow: ledges.control,
} as const;

const styles = StyleSheet.create({
  header: { height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  headerEnd: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  profile: {
    ...control,
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 4,
    paddingRight: 14,
    borderRadius: radius.pill,
  },
  profileSignedIn: { paddingRight: 16 },
  names: { flexShrink: 1, minWidth: 0 },
  mist: { color: colors.mist },
  guestName: { ...type.control, fontSize: 14, lineHeight: 18 },
  points: {
    ...control,
    borderColor: colors.gold.main,
    backgroundColor: colors.plate,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 9,
    paddingRight: 12,
    borderRadius: radius.control,
  },
  pointsNumeral: { ...type.numeralS, color: colors.gold.main },
  settings: { ...control, width: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.control },
});
