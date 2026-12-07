import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { num } from '@/lib/format';
import { useMotion } from '@/lib/motion';
import { colors, type } from '@/theme';

import { art } from './art';
import { PlateCard } from './card';
import { ChangeChip } from './change-chip';
import { RollingNumeral } from './rolling-numeral';

// DESIGN.md 7: in both reward sequences the numeral rolls at 800 and the "+1" pops at 1200.
const ROLL_AT = 800;
const CHIP_AT = 1200;

/**
 * DESIGN.md 5.17: the streak reward card (Logo Quiz correct: Run Streak; Daily result: Daily Streak).
 * The numeral rolls from `from` to `value`; a gain shows its "+N" chip. `note` is the second line the
 * screen has real data for ("Best 14", "Was 4"); leave it out when there is none.
 */
export function RewardCard({
  streak,
  value,
  from,
  note,
}: {
  streak: 'run' | 'daily';
  value: number;
  from?: number;
  note?: string;
}) {
  const motion = useMotion();
  const label = streak === 'run' ? 'Run Streak' : 'Daily Streak';
  const gain = from !== undefined && value > from ? value - from : 0;

  return (
    <PlateCard
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${label} ${num(value)}${note ? `, ${note}` : ''}`}
      edgeColor={colors.orange.main}
      style={styles.card}>
      <Animated.View style={motion.float()}>
        <Image source={art.streak} style={styles.art} contentFit="contain" />
      </Animated.View>
      <View>
        <Text style={[type.cardLabel, styles.label]} maxFontSizeMultiplier={1.3}>{label}</Text>
        <RollingNumeral value={value} from={from} delay={ROLL_AT} style={styles.numeral} slant={8} />
      </View>
      <View style={styles.side}>
        {gain ? <ChangeChip label={`+${num(gain)}`} kind="streak" popAt={CHIP_AT} /> : null}
        {note ? <Text style={[type.smallCaps, styles.note]} maxFontSizeMultiplier={1.3}>{note}</Text> : null}
      </View>
    </PlateCard>
  );
}

const styles = StyleSheet.create({
  card: {
    height: 124,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 8,
    paddingRight: 16,
  },
  art: { width: 104, height: 104 },
  label: { color: colors.orange.label },
  numeral: { ...type.numeralXL, color: colors.orange.main },
  side: { flex: 1, alignItems: 'flex-end', gap: 10 },
  note: { color: colors.mist },
});
