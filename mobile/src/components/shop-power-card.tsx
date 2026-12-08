import { Pressable, StyleSheet, Text, View } from 'react-native';

import { num } from '@/lib/format';
import { pressed } from '@/lib/motion';
import { powerShop, type AppPower } from '@/lib/power-copy';
import { bevels, colors, edge, gradients, ledges, radius, type } from '@/theme';

import { Glyph } from './glyph';
import { PointsCoin } from './points-coin';

/** The glyph a Power is drawn with in the Shop (card 44 for the half disc and the pin, sheet 48). */
export function ShopPowerGlyph({ power, size }: { power: AppPower; size: 44 | 48 }) {
  if (power === 'fifty_fifty') return <Glyph name="half" size={size} color={colors.white} />;
  if (power === 'league_clue') return <Glyph name="pin" size={size} color={colors.white} />;
  return <Text style={styles.glyph} maxFontSizeMultiplier={1}>{power === 'letter_reveal' ? 'A_' : '2×'}</Text>;
}

/**
 * DESIGN.md 5.27: a Power in the Shop rack, two across (`flex: 1`; a card alone sits beside an empty space).
 * `held`: charges held; `price`: its 1-charge price. Opens the Shop Power sheet. The badge hangs 8 above the card:
 * leave 8 over the rack.
 */
export function ShopPowerCard({
  power,
  held,
  price,
  onPress,
}: {
  power: AppPower;
  held: number;
  price: number;
  onPress: () => void;
}) {
  const { name, mode } = powerShop(power);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}. ${mode}. You hold ${held || 'none'}. From ${num(price)} Stepover Points`}
      onPress={onPress}
      style={({ pressed: down }) => [styles.card, down && pressed]}>
      <View style={styles.glyphSlot}>
        <ShopPowerGlyph power={power} size={44} />
      </View>
      <Text style={[type.control, styles.name]} numberOfLines={1} maxFontSizeMultiplier={1}>
        {name}
      </Text>
      <View style={styles.grow} />
      <View style={styles.priceLine}>
        <Text style={[type.label, styles.mist]} maxFontSizeMultiplier={1.3}>From</Text>
        <PointsCoin size={22} />
        <Text style={styles.price} maxFontSizeMultiplier={1.3}>{num(price)}</Text>
      </View>
      <View style={[styles.badge, held === 0 && styles.badgeNone]}>
        <Text style={[type.key, styles.badgeText, held === 0 && styles.mist]} maxFontSizeMultiplier={1}>×{held}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    height: 136,
    paddingTop: 14,
    paddingHorizontal: 4,
    paddingBottom: 12,
    alignItems: 'center',
    borderRadius: radius.card,
    borderWidth: edge.width,
    borderColor: colors.line.tile,
    backgroundImage: gradients.card,
    boxShadow: [ledges.tile, bevels.tile].join(', '),
  },
  glyphSlot: { height: 48, justifyContent: 'center' },
  glyph: { ...type.displayLLong, fontSize: 50, lineHeight: 48, letterSpacing: 0.5, paddingRight: 3 },
  name: { height: 18, marginTop: 8, textAlign: 'center' },
  grow: { flex: 1 },
  priceLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  mist: { color: colors.mist },
  price: { ...type.buttonM, fontSize: 26, lineHeight: 24, letterSpacing: 0.26, paddingRight: 3, color: colors.gold.main },
  badge: {
    position: 'absolute',
    right: -6,
    top: -8,
    height: 22,
    minWidth: 28,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: edge.medallion,
    borderColor: colors.night,
    backgroundColor: colors.white,
  },
  badgeNone: { backgroundColor: colors.track },
  badgeText: { fontSize: 16, lineHeight: 16, color: colors.night },
});
