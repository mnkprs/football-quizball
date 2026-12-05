import type { ReactNode } from 'react';
import { StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors, spacing, type } from '@/theme';

/** Page frame shared by the tab screens: parchment canvas, large title, content below. */
export function Screen({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <Text style={type.headline} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.parchment, paddingHorizontal: spacing.lg, gap: spacing.lg },
});
