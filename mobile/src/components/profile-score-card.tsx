import { Image } from 'expo-image';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { num } from '@/lib/format';
import { useMotion } from '@/lib/motion';
import { colors, type } from '@/theme';

import { art } from './art';
import { PlateCard } from './card';

/** "1st", "2nd", "3rd", "11th", "21st". */
export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

/**
 * The Score card's right column and its label. `place` only for a player who joined and is placed (yourPlace says
 * placed with a number); otherwise the runs and best, with a dash for the best when there is no run yet.
 */
export function scoreSide(p: { score: number; place: number | null; sessions: number; best: number }) {
  const score = num(p.score);
  if (p.place !== null) {
    return { top: `#${p.place}`, bottom: 'On the Board', placed: true, label: `Score this week ${score}, ${ordinal(p.place)} on the Board` };
  }
  const runs = `${p.sessions} ${p.sessions === 1 ? 'run' : 'runs'}`;
  if (p.sessions === 0) return { top: runs, bottom: 'Best –', placed: false, label: `Score this week ${score}, no runs yet` };
  const best = num(p.best);
  return { top: runs, bottom: `Best ${best}`, placed: false, label: `Score this week ${score}, ${runs}, best ${best}` };
}

/** The Profile's Score card: the reward-card plate in violet, the week's Score, then the place or the runs. */
export function ScoreCard(p: { score: number; place: number | null; sessions: number; best: number }) {
  const motion = useMotion();
  const { width } = useWindowDimensions();
  const side = scoreSide(p);
  return (
    <Animated.View style={motion.rise(200)}>
      <PlateCard accessible accessibilityLabel={side.label} edgeColor={colors.violet.main} style={styles.card}>
        <Animated.View style={motion.float()}>
          <Image source={art.score} style={styles.art} contentFit="contain" />
        </Animated.View>
        <View style={styles.middle}>
          <Text style={[type.cardLabel, styles.label]} maxFontSizeMultiplier={1.3}>Score this week</Text>
          <Text
            style={[width >= 390 ? type.numeralXL : styles.numeralSmall, styles.numeral]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.75}
            maxFontSizeMultiplier={1.3}>
            {num(p.score)}
          </Text>
        </View>
        <View style={styles.side}>
          {side.placed ? (
            <>
              <Text style={[type.numeralHalf, styles.place]} maxFontSizeMultiplier={1.3}>{side.top}</Text>
              <Text style={[type.label, styles.mist]} maxFontSizeMultiplier={1.3}>{side.bottom}</Text>
            </>
          ) : (
            <View style={styles.runs}>
              <Text style={[type.smallCaps, styles.mist]} maxFontSizeMultiplier={1.3}>{side.top}</Text>
              <Text style={[type.smallCaps, styles.mist]} maxFontSizeMultiplier={1.3}>{side.bottom}</Text>
            </View>
          )}
        </View>
      </PlateCard>
    </Animated.View>
  );
}

/** The Score card while loading: its real size, flat bars, no shimmer. */
export function ScoreCardSkeleton() {
  return (
    <View style={styles.skeleton}>
      <View style={[styles.bar, { width: 72, height: 72, borderRadius: 36 }]} />
      <View style={styles.skeletonMiddle}>
        <View style={[styles.bar, styles.soft, { width: 120, height: 10 }]} />
        <View style={[styles.bar, styles.block, { width: 112, height: 56 }]} />
      </View>
      <View style={styles.skeletonSide}>
        <View style={[styles.bar, styles.block, { width: 36, height: 24 }]} />
        <View style={[styles.bar, styles.soft, { width: 72, height: 8 }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { height: 124, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 6, paddingRight: 16 },
  art: { width: 96, height: 96, margin: -4 },
  middle: { flex: 1, minWidth: 0 },
  label: { color: colors.violet.label },
  numeral: { color: colors.violet.main, paddingRight: 8, alignSelf: 'flex-start' },
  // Below 390 wide the numeral steps down so "340" still fits beside the place.
  numeralSmall: { ...type.numeralXL, fontSize: 80, lineHeight: 74, letterSpacing: 0.8 },
  side: { alignItems: 'flex-end', gap: 2, paddingTop: 14 },
  place: { paddingRight: 3 },
  runs: { alignItems: 'flex-end', gap: 4 },
  mist: { color: colors.mist },
  skeleton: {
    height: 124,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingLeft: 14,
    paddingRight: 16,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: colors.skeleton.edge,
    backgroundColor: colors.plate,
  },
  skeletonMiddle: { flex: 1, gap: 12 },
  skeletonSide: { alignItems: 'flex-end', gap: 12 },
  bar: { borderRadius: 999, backgroundColor: colors.skeleton.bar },
  soft: { backgroundColor: colors.skeleton.barSoft },
  block: { borderRadius: 4 },
});
