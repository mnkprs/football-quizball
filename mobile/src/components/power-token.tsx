import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import type { AppPower, PowerLook } from '@/lib/power-copy';
import { pressed, useMotion } from '@/lib/motion';
import { colors, edge, gradients, ledges, radius, type } from '@/theme';

import { Glyph } from './glyph';

/**
 * DESIGN.md 9: a Power token. `ready` shows the charges; `on` (armed, or used on this question) cannot be pressed;
 * `empty` (no charges) stays pressable and keeps its ledge, to open the Power sheet. `busy`: a request is in flight.
 * Takes the width its container gives, at least 84; the badge hangs 8 above it, so leave 8 over the row.
 * `name`, `cost` and `accessibilityLabel` come from powerFace or spentFace (lib/power-copy).
 */
export function PowerToken({
  power,
  name,
  look,
  count,
  cost,
  accessibilityLabel,
  onPress,
  busy = false,
}: {
  power: AppPower;
  name: readonly string[];
  look: PowerLook;
  /** Charges held, shown on the ready badge. */
  count: number;
  /** "−40 Stepover Points" under "Used" (Solo), or "−25 Stepover\nPoints" alone (Logo Quiz), after the Power sheet bought the charge. */
  cost?: string;
  accessibilityLabel: string;
  onPress: () => void;
  busy?: boolean;
}) {
  const motion = useMotion();
  const on = look === 'on';
  const ink = look === 'empty' ? colors.power.emptyText : colors.white;
  return (
    <Pressable
      // The spent token reports what was paid; it is not a button (the clue recipes, "fix").
      role={cost ? 'status' : 'button'}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: on, busy }}
      disabled={on || busy}
      onPress={onPress}
      style={({ pressed: down }) => [styles.token, styles[look], down && pressed]}>
      {power === 'fifty_fifty' || power === 'league_clue' ? (
        <Glyph name={power === 'fifty_fifty' ? 'half' : 'pin'} size={24} color={ink} />
      ) : (
        <Text style={[type.powerGlyph, { color: ink }]} maxFontSizeMultiplier={1}>{power === 'letter_reveal' ? 'A_' : '2×'}</Text>
      )}
      {name.length ? (
        <Text
          style={[type.powerName, styles.name, { color: ink }]}
          numberOfLines={name.length}
          // Shrinks only when it does not fit: "Letter Reveal" on one line at large text sizes.
          adjustsFontSizeToFit
          minimumFontScale={0.85}
          maxFontSizeMultiplier={1}>
          {name.join('\n')}
        </Text>
      ) : null}
      {cost ? (
        <Text
          style={[type.powerName, styles.name, styles.cost]}
          numberOfLines={cost.split('\n').length}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          maxFontSizeMultiplier={1}>
          {cost}
        </Text>
      ) : null}
      {look === 'ready' ? (
        <View style={[styles.badge, styles.count]}>
          <Text style={[type.key, styles.countText]} maxFontSizeMultiplier={1}>×{count}</Text>
        </View>
      ) : (
        <Animated.View style={[styles.badge, styles.disc, on ? [styles.onDisc, motion.pop()] : styles.emptyDisc]}>
          <Glyph name={on ? 'check' : 'plus'} size={12} color={on ? colors.green.ink : colors.gold.ink} stroke={4.5} />
        </Animated.View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // flexGrow, not flex: in a column parent `flex: 1` would drop the 64 height (DESIGN.md 10, cached flex basis).
  token: {
    flexGrow: 1,
    minWidth: 84,
    height: 64,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    borderRadius: radius.tile,
    borderWidth: edge.width,
  },
  ready: { borderColor: colors.power.edge, backgroundImage: gradients.power, boxShadow: ledges.tile },
  // Lost its ledge, so drawn 3 lower (DESIGN.md 3).
  on: { borderColor: colors.white, backgroundColor: colors.power.onFill, transform: [{ translateY: 3 }] },
  empty: { borderColor: colors.power.emptyEdge, backgroundImage: gradients.powerEmpty, boxShadow: ledges.tile },
  name: { textAlign: 'center' },
  cost: { color: colors.gold.label },
  badge: {
    position: 'absolute',
    right: -6,
    top: -8,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: edge.medallion,
    borderColor: colors.night,
  },
  count: { minWidth: 28, paddingHorizontal: 5, backgroundColor: colors.white },
  countText: { fontSize: 16, lineHeight: 16, color: colors.night },
  disc: { width: 22 },
  onDisc: { backgroundColor: colors.green.main },
  emptyDisc: { backgroundColor: colors.gold.main },
});
