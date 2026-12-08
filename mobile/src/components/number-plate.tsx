import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';

import { num } from '@/lib/format';
import { colors, edge, radius, type } from '@/theme';

import { art } from './art';
import { InnerLine } from './inner-line';
import { RollingNumeral } from './rolling-numeral';

const jobs = {
  runStreak: { label: 'Run Streak', tone: colors.orange, icon: art.streak },
  dailyStreak: { label: 'Daily Streak', tone: colors.orange, icon: art.streak },
  score: { label: 'Score', tone: colors.violet, icon: art.score },
} as const;

export type PlateJob = keyof typeof jobs;

/**
 * DESIGN.md 5.2: the read-only plate at the right of the run top bar (Logo Quiz Run Streak, Solo Score,
 * Daily Daily Streak). The numeral rolls when `value` changes; `rollAt` is when (ms after the change).
 */
export function NumberPlate({ job, value, rollAt }: { job: PlateJob; value: number; rollAt?: number }) {
  const { label, tone, icon } = jobs[job];
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${label} ${num(value)}`}
      style={[styles.plate, { borderColor: tone.main }]}>
      <InnerLine radius={5} />
      <Image source={icon} style={styles.icon} contentFit="contain" />
      <View>
        <Text style={[type.label, { color: tone.label }]} maxFontSizeMultiplier={1.3}>{label}</Text>
        <RollingNumeral value={value} delay={rollAt} style={{ ...type.numeralM, color: tone.main }} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  plate: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingLeft: 6,
    paddingRight: 12,
    borderRadius: radius.control,
    borderWidth: edge.width,
    backgroundColor: colors.plate,
  },
  icon: { width: 36, height: 36, margin: -4 },
});
