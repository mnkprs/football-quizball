import { useEffect, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { pressed, useMotion } from '@/lib/motion';
import type { PackState } from '@/lib/packs';
import { BOUGHT_MS, WAITING, amount, bonusLine, packLook } from '@/lib/shop';
import type { useStore } from '@/lib/store';
import { bevels, colors, edge, fonts, gradients, ledges, radius, type } from '@/theme';

import { ChangeChip } from './change-chip';
import { Glyph } from './glyph';
import { InnerLine } from './inner-line';
import { PointsCoin } from './points-coin';
import { Spinner } from './spinner';

type StorePack = ReturnType<typeof useStore>['packs'][number];

/**
 * DESIGN.md 5.25 and 5.26: one Stepover Points pack and its App Store price button. Not pressable itself.
 * `othersBuying`: another pack's purchase is in progress, so this price button is flat and disabled.
 */
export function PackRow({
  pack,
  catalog,
  othersBuying,
  onBuy,
}: {
  pack: StorePack;
  catalog: 'loading' | 'ready' | 'unavailable';
  othersBuying: boolean;
  onBuy: () => void;
}) {
  const motion = useMotion();
  const { state, price } = pack;
  // The `done` this row has already shown for its ~2 s (the store keeps `done` until the next purchase).
  const [over, setOver] = useState<PackState | null>(null);
  useEffect(() => {
    if (state.kind === 'failed') AccessibilityInfo.announceForAccessibility(state.reason);
    if (state.kind === 'waiting') AccessibilityInfo.announceForAccessibility(`${WAITING.lead} ${WAITING.text}`);
    if (state.kind !== 'done') return;
    AccessibilityInfo.announceForAccessibility(`${amount(state.points)} Stepover Points added to your balance`);
    const timer = setTimeout(() => setOver(state), BOUGHT_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const look = packLook(catalog, state, othersBuying, over === state);
  const points = amount(pack.points);
  const bonus = bonusLine(pack);
  const best = pack.id === 'stepovr_points_2800';
  const offer = `${points} Stepover Points for ${price}${bonus ? `, ${bonus}` : ''}`;

  const label =
    look.kind === 'loading'
      ? `${points} Stepover Points. Price loading`
      : look.kind === 'buying'
        ? `${points} Stepover Points. Completing your purchase with the App Store`
        : look.kind === 'note'
          ? `${points} Stepover Points. ${look.lead} ${look.text}`
          : look.kind === 'done'
            ? `${amount(look.points)} Stepover Points added to your balance`
            : `${offer}${look.locked ? '. Unavailable while another purchase completes' : ''}${look.problem ? `. ${look.problem}` : ''}`;
  // With a price button the button carries the label; otherwise the row is one element.
  const button = (look.kind === 'price' || look.kind === 'buying') && price !== null;

  const amountText = <Text style={[type.numeralM, styles.amount]}>{points}</Text>;

  return (
    <View
      accessible={!button}
      accessibilityRole={look.kind === 'done' ? 'alert' : undefined}
      accessibilityLabel={button ? undefined : label}
      style={[styles.row, best && styles.best, look.kind === 'done' && styles.doneEdge, look.kind === 'note' && styles.noteRow]}>
      <InnerLine radius={radius.innerSm} />
      <PointsCoin size={40} />
      <View style={styles.text} accessibilityElementsHidden={button} importantForAccessibility={button ? 'no-hide-descendants' : 'auto'}>
        {look.kind === 'buying' ? (
          <View style={styles.buyingLine}>
            {amountText}
            <Text style={[type.unit, styles.buyingText]}>Completing your purchase with the App Store…</Text>
          </View>
        ) : (
          <>
            <View style={styles.firstLine}>
              {amountText}
              <Text style={type.unit}>Stepover Points</Text>
            </View>
            {look.kind === 'note' ? (
              <Text style={styles.note}>
                <Text style={styles.noteLead}>{look.lead}</Text>
                {look.text ? ` ${look.text}` : ''}
              </Text>
            ) : look.kind === 'done' ? (
              <Animated.View style={[styles.added, motion.rise(0, 300)]}>
                <Glyph name="check" size={13} color={colors.green.main} stroke={4} />
                <Text style={[type.unit, styles.addedText]}>Added to your balance</Text>
              </Animated.View>
            ) : look.kind === 'price' && look.problem ? (
              <Text style={[type.price, styles.problem]}>{look.problem}</Text>
            ) : bonus ? (
              <Text style={[type.note, styles.bonus]}>{bonus}</Text>
            ) : null}
          </>
        )}
      </View>
      {look.kind === 'loading' ? (
        <View style={styles.placeholder}>
          <View style={styles.placeholderBar} />
        </View>
      ) : look.kind === 'done' ? (
        <View style={styles.chipSlot}>
          <ChangeChip label={`+${amount(look.points)}`} kind="points" popAt={300} />
        </View>
      ) : button ? (
        <PriceButton
          price={price}
          busy={look.kind === 'buying'}
          locked={look.kind === 'price' && look.locked}
          label={label}
          onPress={onBuy}
        />
      ) : null}
      {best ? (
        <View style={styles.bestPill} accessible={false}>
          <Text style={[type.label, styles.bestText]} maxFontSizeMultiplier={1.3}>Best value</Text>
        </View>
      ) : null}
    </View>
  );
}

/** DESIGN.md 5.26: the App Store's price string as sent; it grows with the string. No coin, no gold. */
function PriceButton({
  price,
  busy,
  locked,
  label,
  onPress,
}: {
  price: string;
  busy: boolean;
  locked: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: locked, busy }}
      disabled={locked || busy}
      onPress={onPress}
      style={({ pressed: down }) => [styles.price, locked && styles.locked, down && pressed]}>
      {/* Kept (hidden) while busy, so the button keeps its width. */}
      <Text style={[type.packPrice, styles.ink, busy && styles.hidden]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {price}
      </Text>
      {busy ? (
        <View style={[StyleSheet.absoluteFill, styles.spinner]}>
          <Spinner size={24} color={colors.green.ink} stroke={3.4} />
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 64,
    paddingVertical: 6,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.gold.main,
    backgroundColor: colors.plate,
  },
  // Room for the Best value pill: 18 above this row instead of 8.
  best: { marginTop: 10 },
  doneEdge: { borderColor: colors.green.main },
  noteRow: { paddingTop: 9, paddingBottom: 10, paddingRight: 12 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  firstLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 6 },
  amount: { color: colors.gold.main, paddingRight: 3 },
  buyingLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  buyingText: { flex: 1 },
  bonus: { color: colors.gold.label },
  note: { ...type.price, fontFamily: fonts.semiBold, color: colors.body },
  noteLead: { fontFamily: fonts.extraBold, color: colors.white },
  problem: { color: colors.red.tag },
  added: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  addedText: { color: colors.green.tagOnDark },
  placeholder: {
    width: 92,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.placeholder.line,
    backgroundColor: colors.placeholder.fill,
  },
  placeholderBar: { width: 40, height: 8, borderRadius: radius.pill, backgroundColor: colors.line.hairline },
  chipSlot: { minWidth: 92, alignItems: 'center' },
  price: {
    flexShrink: 0,
    minWidth: 92,
    height: 44,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.tile,
    backgroundImage: gradients.mainButton,
    boxShadow: [ledges.main, bevels.main].join(', '),
  },
  // Lost its ledge and bevel, so drawn 3 lower (DESIGN.md 3).
  locked: { boxShadow: 'none', opacity: 0.5, transform: [{ translateY: 3 }] },
  ink: { color: colors.green.ink },
  hidden: { opacity: 0 },
  spinner: { alignItems: 'center', justifyContent: 'center' },
  bestPill: {
    position: 'absolute',
    left: 12,
    top: -13,
    height: 22,
    paddingHorizontal: 9,
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: edge.thin,
    borderColor: colors.gold.main,
    backgroundColor: colors.plate,
  },
  bestText: { lineHeight: 14, color: colors.gold.label },
});
