import { StyleSheet, View } from 'react-native';

import { colors, edge } from '@/theme';

/**
 * The 1px line inside every plate (DESIGN.md 3). Place it first inside a `position: relative` part.
 * `inset` 2 (3 on 124-high cards); `radius` is the part's radius minus about 3 (8 → 5, 10 → 7, 14 → 10).
 */
export function InnerLine({ radius, inset = 2, color = colors.line.inner }: { radius: number; inset?: number; color?: string }) {
  return (
    <View
      style={[styles.line, { top: inset, left: inset, right: inset, bottom: inset, borderRadius: radius, borderColor: color }]}
    />
  );
}

const styles = StyleSheet.create({
  line: { position: 'absolute', borderWidth: edge.thin, pointerEvents: 'none' },
});
