import { StyleSheet, View } from 'react-native';

import { colors, radius } from '@/theme';

/** DESIGN.md 5.21: `share` from 0 to 1 of the card's width. Decorative; the card's label carries the number. */
export function ProgressBar({ share }: { share: number }) {
  const width = `${Math.round(Math.min(1, Math.max(0, share)) * 100)}%` as const;
  return (
    <View style={styles.track} accessible={false} importantForAccessibility="no-hide-descendants">
      <View style={[styles.fill, { width }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: 8, borderRadius: radius.pill, backgroundColor: colors.track, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: radius.pill, backgroundColor: colors.green.main },
});
