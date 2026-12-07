import { Image } from 'expo-image';
import { Children, type ComponentProps, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colors, type, type Tone } from '@/theme';

import { art } from './art';
import { Card } from './card';
import { ChangeChip } from './change-chip';
import { Glyph } from './glyph';
import { PointsCoin } from './points-coin';
import { RollingNumeral } from './rolling-numeral';

const icons = {
  streak: { source: art.streak, style: { width: 40, height: 40, margin: -4 } },
  score: { source: art.score, style: { width: 32, height: 32 } },
} as const;

/** DESIGN.md 5.20: the card that holds stat rows, a divider between each. */
export function StatCard({ children }: { children: ReactNode }) {
  return (
    <Card style={styles.card}>
      {Children.toArray(children).map((row, i) => (
        <View key={i} style={i > 0 && styles.divided}>
          {row}
        </View>
      ))}
    </Card>
  );
}

/**
 * DESIGN.md 5.20: one stat, one accessible element (`accessibilityLabel` says it all, e.g. "Stepover Points.
 * Earned 5. Balance 125, was 120"). A number `value` rolls from `from`; a string ("4 of 6") is shown as is.
 * `change` pops before the value at `changeAt` ms and the value rolls 200 ms later. `compact` is the 48-high
 * row of the loss card.
 */
export function StatRow({
  icon,
  label,
  note,
  value,
  from,
  tone,
  change,
  changeAt = 0,
  compact = false,
  accessibilityLabel,
}: {
  /** Left out on the loss card's rows. */
  icon?: keyof typeof icons | 'points' | 'check';
  label: string;
  /** One line, or two joined by "\n" when the row sums two rewards; a long note wraps. */
  note?: string;
  value: number | string;
  from?: number;
  /** The colour of what it counts; plain counts stay white. */
  tone?: Tone;
  change?: { label: string; kind: ComponentProps<typeof ChangeChip>['kind'] };
  changeAt?: number;
  compact?: boolean;
  accessibilityLabel: string;
}) {
  const valueStyle = { ...type.numeralM, color: tone ? colors[tone].main : colors.white };
  return (
    <View accessible accessibilityLabel={accessibilityLabel} style={[styles.row, { minHeight: compact ? 48 : 56 }]}>
      {icon === 'check' ? (
        <View style={styles.check}>
          <Glyph name="check" size={16} color={colors.green.ink} stroke={4} />
        </View>
      ) : icon === 'points' ? (
        <View style={styles.coinSlot}>
          <PointsCoin size={28} />
        </View>
      ) : icon ? (
        <Image source={icons[icon].source} style={icons[icon].style} contentFit="contain" />
      ) : null}
      <View style={styles.text}>
        <Text style={[type.sub, styles.mist]} numberOfLines={1}>
          {label}
        </Text>
        {note ? (
          <Text style={[type.note, styles.mist]}>{note}</Text>
        ) : null}
      </View>
      {change ? <ChangeChip label={change.label} kind={change.kind} popAt={changeAt} /> : null}
      {typeof value === 'number' ? (
        <RollingNumeral value={value} from={from} delay={changeAt + 200} style={valueStyle} />
      ) : (
        <Text style={[valueStyle, styles.slant]}>{value}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingVertical: 2, paddingHorizontal: 14 },
  divided: { borderTopWidth: 1, borderTopColor: colors.line.divider },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  coinSlot: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  check: {
    width: 28,
    height: 28,
    marginHorizontal: 2,
    borderRadius: 14,
    backgroundColor: colors.green.main,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { flex: 1 },
  mist: { color: colors.mist },
  slant: { paddingRight: 3 },
});
