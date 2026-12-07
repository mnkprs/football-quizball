import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { pressed } from '@/lib/motion';
import { colors, edge, ledges, radius, type } from '@/theme';

import { Glyph } from './glyph';

type EndRun = {
  onPress: () => void;
  /** Visible words; "End run" unless the screen says otherwise. */
  label?: string;
  /** Daily: "End run. Your progress is kept for today". */
  accessibilityLabel?: string;
  disabled?: boolean;
};

/**
 * DESIGN.md 5.1: one 52-high row, "End run" left, the mode name tag exactly centred, the mode's plate right.
 * Result screens pass neither `end` nor `plate` and show the centred tag only.
 */
export function RunTopBar({ mode, end, plate }: { mode: string; end?: EndRun; plate?: ReactNode }) {
  return (
    <View style={styles.bar}>
      <View style={[styles.side, styles.left]}>{end ? <EndRunButton {...end} /> : null}</View>
      <View style={styles.tag}>
        <Text accessibilityRole="header" style={type.tag} maxFontSizeMultiplier={1.3}>
          {mode}
        </Text>
      </View>
      <View style={[styles.side, styles.right]}>{plate}</View>
    </View>
  );
}

function EndRunButton({ onPress, label = 'End run', accessibilityLabel, disabled = false }: EndRun) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed: down }) => [styles.end, disabled && styles.disabled, down && pressed]}>
      <Glyph name="cross" size={14} color={colors.white} stroke={3} />
      <Text style={type.control} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: { height: 52, flexDirection: 'row', alignItems: 'center' },
  side: { flex: 1, flexDirection: 'row' },
  left: { justifyContent: 'flex-start' },
  right: { justifyContent: 'flex-end' },
  tag: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: radius.tag,
    backgroundColor: colors.backing,
    transform: [{ skewX: '-10deg' }],
  },
  end: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 12,
    paddingRight: 14,
    borderRadius: radius.control,
    backgroundColor: colors.control,
    borderWidth: edge.width,
    borderColor: colors.line.control,
    boxShadow: ledges.control,
  },
  disabled: { opacity: 0.5 },
});
