import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { num } from '@/lib/format';
import { pressed, useMotion } from '@/lib/motion';
import type { OptionLook } from '@/lib/shop';
import { bevels, colors, edge, fonts, gradients, ledges, radius, type } from '@/theme';

import { Glyph } from './glyph';
import { PointsCoin } from './points-coin';
import { Spinner } from './spinner';

/**
 * DESIGN.md 5.28: one option on a sheet ("5 charges" and its price in Stepover Points). `look` from optionLook
 * (one green at most). `busy`: this option's request is in flight. `bought`: the ~2 s after it went through.
 * `disabled`: another option is busy.
 */
export function OptionButton({
  title,
  price,
  look,
  busy,
  bought,
  disabled,
  accessibilityLabel,
  onPress,
}: {
  title: string;
  price: number;
  look: OptionLook;
  busy: boolean;
  bought: boolean;
  disabled: boolean;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const motion = useMotion();
  const short = look.kind === 'short';
  const green = look.kind === 'main';

  if (bought) {
    return (
      <View accessible accessibilityRole="alert" accessibilityLabel={accessibilityLabel} style={[styles.option, styles.bought]}>
        <Text style={type.buttonM} maxFontSizeMultiplier={1.3}>{title}</Text>
        <View style={styles.right}>
          <Animated.View style={[styles.check, motion.pop()]}>
            <Glyph name="check" size={14} color={colors.green.ink} stroke={4} />
          </Animated.View>
          <Text style={[type.buttonM, styles.added]} maxFontSizeMultiplier={1.3}>Added</Text>
          <Text style={styles.dot} maxFontSizeMultiplier={1.3}>·</Text>
          <PointsCoin size={22} />
          <Text style={[type.numeralS, styles.numeral, styles.gold]} maxFontSizeMultiplier={1.3}>{num(price)}</Text>
        </View>
      </View>
    );
  }

  const ink = green ? colors.green.ink : short ? colors.dim : colors.white;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: short || disabled, busy }}
      disabled={short || disabled || busy}
      onPress={onPress}
      style={({ pressed: down }) => [styles.option, styles[look.kind], down && pressed]}>
      <View style={styles.left}>
        <Text style={[type.buttonM, { color: ink }]} maxFontSizeMultiplier={1.3}>{title}</Text>
        {look.kind === 'short' ? <Text style={[type.unit, styles.mist]} maxFontSizeMultiplier={1.3}>You need {num(look.need)} more</Text> : null}
      </View>
      {busy ? (
        <View style={styles.spinner}>
          <Spinner size={24} color={ink} stroke={3.4} />
        </View>
      ) : (
        <View style={styles.right}>
          <PointsCoin size={22} dim={short} />
          <Text style={[type.numeralS, styles.numeral, { color: green ? colors.green.ink : short ? colors.dim : colors.gold.main }]} maxFontSizeMultiplier={1.3}>
            {num(price)}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  option: {
    height: 56,
    paddingLeft: 16,
    paddingRight: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: 'transparent',
  },
  main: { backgroundImage: gradients.mainButton, boxShadow: [ledges.main, bevels.main].join(', ') },
  second: { backgroundColor: colors.second, borderColor: colors.line.neutral, boxShadow: ledges.second },
  // Lost its ledge, so drawn 3 lower (DESIGN.md 3).
  short: { backgroundColor: colors.dimSet.fill, borderColor: colors.dimSet.line, transform: [{ translateY: 3 }] },
  bought: { backgroundImage: gradients.correctPanel, borderColor: colors.green.main, transform: [{ translateY: 3 }] },
  left: { gap: 2 },
  right: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  mist: { color: colors.mist },
  numeral: { paddingRight: 3 },
  gold: { color: colors.gold.main },
  added: { color: colors.green.tagOnDark },
  dot: { ...type.control, fontFamily: fonts.extraBold, marginHorizontal: 2, color: colors.green.tagOnDark },
  check: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: colors.green.main,
  },
  spinner: { marginRight: 8 },
});
