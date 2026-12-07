import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { pressed, useMotion } from '@/lib/motion';
import { colors, edge, fonts, gradients, ledges, radius } from '@/theme';

import { Glyph } from './glyph';
import { InfoChip } from './info-chip';
import { InnerLine } from './inner-line';
import { LetterDisc } from './letter-disc';

/**
 * The Profile's player card: the 96 letter disc docked over the card's top edge, the name, the sign-in chip
 * ("Signed in with Apple" / "Signed in with Google" / "Guest") and "Playing since …". The pencil opens the name screen.
 */
export function PlayerCard({
  name,
  how,
  since,
  onRename,
}: {
  name: string;
  how: string;
  /** null when the date could not be read: the line is left out. */
  since: string | null;
  onRename: () => void;
}) {
  const motion = useMotion();
  return (
    <View>
      <Animated.View style={[styles.disc, motion.pop(100)]}>
        <LetterDisc name={name} size={96} />
      </Animated.View>
      <Animated.View style={[styles.card, motion.rise(100)]}>
        <InnerLine radius={10} inset={3} />
        <View accessible accessibilityLabel={[name, how, since].filter(Boolean).join('. ')} style={styles.column}>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          <View style={styles.chip}>
            <InfoChip label={how} />
          </View>
          {since ? <Text style={styles.since}>{since}</Text> : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Change name"
          onPress={onRename}
          style={({ pressed: down }) => [styles.pencil, down && pressed]}>
          <Glyph name="pencil" size={20} color={colors.white} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

/** The player card while the name loads: its real size, flat bars, no shimmer. */
export function PlayerCardSkeleton() {
  return (
    <View>
      <View style={[styles.disc, styles.skeletonDisc]}>
        <View style={[styles.block, { width: 36, height: 44 }]} />
      </View>
      <View style={styles.card}>
        <InnerLine radius={10} inset={3} />
        <View style={[styles.column, styles.skeletonColumn]}>
          <View style={[styles.bar, { width: 170, height: 16 }]} />
          <View style={[styles.bar, styles.soft, { width: 128, height: 16 }]} />
          <View style={[styles.bar, styles.soft, { width: 180, height: 10 }]} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  disc: { alignSelf: 'center', marginTop: 8, zIndex: 1 },
  card: {
    // The result screens' medallion dock: the disc's lower half sits on the card.
    marginTop: -48,
    paddingTop: 56,
    paddingHorizontal: 16,
    paddingBottom: 16,
    borderRadius: radius.card,
    borderWidth: edge.width,
    borderColor: colors.line.neutral,
    backgroundImage: gradients.card,
  },
  column: { alignItems: 'center' },
  name: { fontFamily: fonts.extraBold, fontSize: 26, lineHeight: 30, color: colors.white },
  chip: { marginTop: 8 },
  since: { marginTop: 6, fontFamily: fonts.semiBold, fontSize: 15, lineHeight: 20, color: colors.mist },
  pencil: {
    position: 'absolute',
    right: 10,
    top: 10,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    backgroundColor: colors.control,
    borderWidth: edge.width,
    borderColor: colors.line.control,
    boxShadow: ledges.control,
  },
  skeletonDisc: {
    width: 96,
    height: 96,
    borderRadius: 48,
    borderWidth: edge.width,
    borderColor: colors.skeleton.edge,
    backgroundColor: colors.plate,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // The real column's height (name 30, chip 8 + 24, line 6 + 20), so the card keeps its size.
  skeletonColumn: { height: 88, justifyContent: 'center', gap: 12 },
  bar: { borderRadius: 999, backgroundColor: colors.skeleton.bar },
  soft: { backgroundColor: colors.skeleton.barSoft },
  block: { borderRadius: 4, backgroundColor: colors.skeleton.bar },
});
