import { StyleSheet, Text, View } from 'react-native';

import { colors, edge, radius, type, type Tone } from '@/theme';

/**
 * DESIGN.md 5.8: a read-only fact on a plate pill. A plain fact ("Medium", "8 questions") is white on a
 * neutral edge; a value ("+5 Score") passes its `tone` for the meaning edge and label-tint text.
 */
export function InfoChip({ label, tone }: { label: string; tone?: Tone }) {
  return (
    <View style={[styles.chip, tone && { borderColor: colors[tone].main }]}>
      <Text style={[type.smallCaps, tone && { color: colors[tone].label }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    // 24 at the default size (16 line + 2 + 2 + edges); Larger Text grows it instead of clipping the label.
    minHeight: 24,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 2,
    borderRadius: radius.pill,
    borderWidth: edge.thin,
    borderColor: colors.line.tile,
    backgroundColor: colors.plate,
  },
});
