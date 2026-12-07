import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';

import { num } from '@/lib/format';
import { colors, edge, fonts, type } from '@/theme';

import { art } from './art';
import { Glyph } from './glyph';
import { InnerLine } from './inner-line';

/**
 * The Profile's stat tile (flat, not pressable), two across: wrap each in a `flex: 1` View in a row with gap 10.
 * `streak` tiles are orange with the streak art; plain tiles are white on a neutral edge. `of` adds "of N" after the
 * numeral (Crests named), `freeze` puts the snowflake before the note. One element: `accessibilityLabel` says it all.
 */
export function StatTile({
  streak = false,
  label,
  value,
  of,
  note,
  freeze = false,
  accessibilityLabel,
}: {
  streak?: boolean;
  label: string;
  /** null: not known, shown as a dash. */
  value: number | null;
  of?: number;
  /** Left out while what it says is not known. */
  note?: string;
  freeze?: boolean;
  accessibilityLabel: string;
}) {
  return (
    <View
      accessible
      accessibilityLabel={accessibilityLabel}
      style={[styles.tile, { borderColor: streak ? colors.orange.main : colors.line.neutral }]}>
      <InnerLine radius={9} />
      <Text style={[styles.label, { color: streak ? colors.orange.label : colors.mist }]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {label}
      </Text>
      <View style={styles.numeralRow}>
        {streak ? <Image source={art.streak} style={styles.art} contentFit="contain" /> : null}
        <Text style={[type.numeralL, styles.numeral, streak && styles.orange]} maxFontSizeMultiplier={1.3}>{value === null ? '–' : num(value)}</Text>
        {of === undefined ? null : <Text style={styles.of} maxFontSizeMultiplier={1.3}>of {num(of)}</Text>}
      </View>
      <View style={styles.noteRow}>
        {freeze ? <Glyph name="snowflake" size={14} color={colors.white} /> : null}
        {note ? (
          <Text style={styles.note} numberOfLines={1} maxFontSizeMultiplier={1.3}>
            {note}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** The tile while loading: its real size, flat bars, no shimmer. `labelWidth` 64 to 96. */
export function StatTileSkeleton({ labelWidth }: { labelWidth: number }) {
  return (
    <View style={[styles.tile, styles.skeleton]}>
      <View style={[styles.bar, styles.soft, { width: labelWidth, height: 8 }]} />
      <View style={[styles.bar, styles.block, { width: 56, height: 28 }]} />
      <View style={[styles.bar, styles.soft, { width: 84, height: 8 }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    height: 104,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: edge.width,
    backgroundColor: colors.plate,
    justifyContent: 'space-between',
  },
  label: { ...type.label, lineHeight: 14 },
  numeralRow: { height: 40, flexDirection: 'row', alignItems: 'center', gap: 4 },
  art: { width: 40, height: 40, margin: -4 },
  numeral: { paddingRight: 2 },
  orange: { color: colors.orange.main },
  of: {
    fontFamily: fonts.display,
    fontSize: 22,
    lineHeight: 22,
    letterSpacing: 0.22,
    textTransform: 'uppercase',
    color: colors.mist,
    marginLeft: 2,
    alignSelf: 'flex-end',
    marginBottom: 4,
  },
  noteRow: { minHeight: 14, flexDirection: 'row', alignItems: 'center', gap: 5 },
  note: { fontFamily: fonts.semiBold, fontSize: 12, lineHeight: 14, color: colors.mist, flexShrink: 1 },
  skeleton: { flex: 1, paddingVertical: 13, borderColor: colors.skeleton.edge },
  bar: { borderRadius: 999, backgroundColor: colors.skeleton.bar },
  soft: { backgroundColor: colors.skeleton.barSoft },
  block: { borderRadius: 4 },
});
