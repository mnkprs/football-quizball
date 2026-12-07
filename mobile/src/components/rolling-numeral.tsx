import { useState } from 'react';
import { StyleSheet, View, type TextStyle } from 'react-native';
import Animated from 'react-native-reanimated';

import { num } from '@/lib/format';
import { useMotion } from '@/lib/motion';

/**
 * DESIGN.md 7, roll up / roll down: a numeral that changes rolls inside a box one line high, as wide as the
 * wider of the old and new value. `from` rolls on mount (a result screen's "120 → 125"); later changes roll
 * from the previous value. `delay` is when the roll starts. Decorative: the part around it carries the label.
 */
export function RollingNumeral({
  value,
  from,
  delay = 0,
  style,
  slant = 3,
}: {
  value: number;
  from?: number;
  delay?: number;
  /** A type role with a numeric lineHeight (the box height) and the colour. */
  style: TextStyle;
  /** Room for the italic's last digit: 3, or 8 at Numeral XL. */
  slant?: number;
}) {
  const motion = useMotion();
  const [shown, setShown] = useState({ value, prev: from !== undefined && from !== value ? from : null });
  if (shown.value !== value) setShown({ value, prev: shown.value });

  const roll = shown.prev === null ? null : motion.roll(value > shown.prev ? 'up' : 'down', delay);
  return (
    <View
      style={[styles.box, { height: style.lineHeight, paddingRight: slant }]}
      accessible={false}
      importantForAccessibility="no-hide-descendants">
      {/* Keys remount both halves on each change so the CSS animation runs again. */}
      <Animated.Text key={`in-${value}-${shown.prev}`} style={[style, roll?.in]} maxFontSizeMultiplier={1}>
        {num(value)}
      </Animated.Text>
      {roll && shown.prev !== null ? (
        <Animated.Text key={`out-${shown.prev}-${value}`} style={[style, { marginTop: -(style.lineHeight ?? 0) }, roll.out]} maxFontSizeMultiplier={1}>
          {num(shown.prev)}
        </Animated.Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ box: { overflow: 'hidden' } });
