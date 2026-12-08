import { StyleSheet } from 'react-native';
import Animated from 'react-native-reanimated';

import { useMotion } from '@/lib/motion';
import { colors, radius, type } from '@/theme';

const fills = {
  up: { fill: colors.green.main, ink: colors.green.ink },
  down: { fill: colors.red.main, ink: colors.red.ink },
  score: { fill: colors.violet.main, ink: colors.violet.ink },
  streak: { fill: colors.orange.main, ink: colors.orange.ink },
  points: { fill: colors.gold.main, ink: colors.gold.ink },
} as const;

/**
 * DESIGN.md 5.16: a change, popping in at `popAt` ms. `kind`: "up" / "down" for a Score change in a verdict
 * ("+5 Score", "-2 Score"); "score" (Score this week), "streak" (Run or Daily Streak) and "points" (Stepover
 * Points earned) for the bare "+19" beside the plate or row that names it. Copy is the screen's.
 */
export function ChangeChip({ label, kind, popAt = 0 }: { label: string; kind: keyof typeof fills; popAt?: number }) {
  const motion = useMotion();
  const { fill, ink } = fills[kind];
  return (
    <Animated.View style={[styles.chip, { backgroundColor: fill }, motion.pop(popAt)]}>
      <Animated.Text style={[type.chip, { color: ink }]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {label}
      </Animated.Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  chip: { height: 28, justifyContent: 'center', paddingHorizontal: 12, borderRadius: radius.pill },
});
