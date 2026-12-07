import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';

import { num } from '@/lib/format';
import { pressed, useMotion } from '@/lib/motion';
import { bevels, colors, edge, glows, gradients, ledges, radius, type } from '@/theme';

import { Glyph } from './glyph';
import { PointsCoin } from './points-coin';
import { Spinner } from './spinner';

/**
 * DESIGN.md 5.5: the green main button, the loudest thing, one per screen.
 * `icon`: "play" sits before the label ("Play Daily"), "arrow" after it ("Next").
 * `price` adds the Stepover Points line (Streak Saver, Power sheet); `storePrice` puts the App Store's price string in a
 * dark pill under the label (the Streak Saver's pack). A paid button never breathes.
 * `breatheFrom`: ms after mount when it starts breathing, for the one next step at rest; leave it out otherwise.
 */
export function MainButton({
  label,
  onPress,
  icon,
  price,
  storePrice,
  breatheFrom,
  disabled = false,
  busy = false,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  icon?: 'play' | 'arrow';
  price?: number;
  storePrice?: string;
  breatheFrom?: number;
  disabled?: boolean;
  busy?: boolean;
  accessibilityLabel?: string;
}) {
  const motion = useMotion();
  const priced = price !== undefined;
  const breathing = breatheFrom !== undefined && !priced && storePrice === undefined && !disabled && !busy;
  const a11yLabel =
    accessibilityLabel ?? (priced ? `${label}, ${num(price)} Stepover Points` : storePrice !== undefined ? `${label} for ${storePrice}` : label);

  return (
    <Animated.View style={breathing ? motion.breathe(breatheFrom) : null}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={a11yLabel}
        accessibilityState={{ disabled, busy }}
        disabled={disabled || busy}
        onPress={onPress}
        style={({ pressed: down }) => [styles.main, disabled && styles.disabled, down && [pressed, styles.mainPressed]]}>
        {busy ? (
          <Spinner size={24} color={colors.green.ink} stroke={3.4} />
        ) : storePrice !== undefined ? (
          <View style={styles.storeColumn}>
            <Text style={[type.buttonL, styles.mainInk, styles.pricedLabel]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
              {label}
            </Text>
            <View style={styles.pill}>
              <Text style={type.pillPrice} numberOfLines={1} maxFontSizeMultiplier={1.3}>
                {storePrice}
              </Text>
            </View>
          </View>
        ) : priced ? (
          <View style={styles.pricedColumn}>
            <Text style={[type.buttonL, styles.mainInk, styles.pricedLabel]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
              {label}
            </Text>
            <View style={styles.priceRow}>
              <PointsCoin size={18} />
              <Text style={[type.price, styles.mainInk]} maxFontSizeMultiplier={1.3}>{num(price)} Stepover Points</Text>
            </View>
          </View>
        ) : (
          <>
            {icon === 'play' ? <Glyph name="play" size={20} color={colors.green.ink} /> : null}
            <Text style={[type.buttonL, styles.mainInk]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
              {label}
            </Text>
            {icon === 'arrow' ? <Glyph name="arrow" size={24} color={colors.green.ink} /> : null}
          </>
        )}
      </Pressable>
    </Animated.View>
  );
}

/** DESIGN.md 5.6: the second button ("Let it go", "Done"), 15 under the main button. Never a text link. */
export function SecondButton({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed: down }) => [styles.second, disabled && styles.disabled, down && pressed]}>
      <Text style={type.buttonM} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * DESIGN.md 6, result screens: the main button, then the second button 15 under it, rising at `riseAt` and
 * 100ms later; the 3 under the second button is its ledge.
 */
export function ResultActions({
  main,
  second,
  riseAt,
  style,
}: {
  main: ComponentProps<typeof MainButton>;
  second: ComponentProps<typeof SecondButton>;
  riseAt: number;
  style?: StyleProp<ViewStyle>;
}) {
  const motion = useMotion();
  return (
    <View style={[styles.actions, style]}>
      <Animated.View style={motion.rise(riseAt)}>
        <MainButton {...main} />
      </Animated.View>
      <Animated.View style={motion.rise(riseAt + 100)}>
        <SecondButton {...second} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  main: {
    height: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 16,
    borderRadius: radius.button,
    backgroundImage: gradients.mainButton,
    boxShadow: [ledges.main, glows.main, bevels.main].join(', '),
  },
  // Pressed changes only the ledge; the glow and bevel stay (DESIGN.md 3).
  mainPressed: { boxShadow: [ledges.pressed, glows.main, bevels.main].join(', ') },
  mainInk: { color: colors.green.ink },
  pricedColumn: { alignItems: 'center', gap: 1 },
  pricedLabel: { fontSize: 26, lineHeight: 26 },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  storeColumn: { alignItems: 'center', gap: 2 },
  pill: { height: 20, paddingHorizontal: 9, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: colors.green.ink },
  second: {
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: radius.tile,
    backgroundColor: colors.second,
    borderWidth: edge.width,
    borderColor: colors.line.neutral,
    boxShadow: ledges.second,
  },
  disabled: { opacity: 0.5 },
  actions: { gap: 15, paddingBottom: 3 },
});
