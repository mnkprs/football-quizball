import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { insufficientPoints } from '@/api/points';
import { purchaseFreeze } from '@/api/streak';
import { track } from '@/lib/analytics';
import { useMoney } from '@/lib/money';
import { pressed, useMotion } from '@/lib/motion';
import { newRequestId } from '@/lib/request-id';
import { BOUGHT_MS, STREAK_FREEZE_COST, STREAK_FREEZE_MAX, bankFull, freezeLook } from '@/lib/shop';
import { bevels, colors, edge, gradients, ledges, radius, type } from '@/theme';

import { Card } from './card';
import { Glyph } from './glyph';
import { InnerLine } from './inner-line';
import { PointsCoin } from './points-coin';
import { RollingNumeral } from './rolling-numeral';
import { Spinner } from './spinner';

/** DESIGN.md 5.29: the Streak Freezes held and the one way to get another. `held` is the known count (never drawn unknown). */
export function StreakFreezeCard({ held }: { held: number }) {
  const motion = useMotion();
  const { points, update, refresh } = useMoney();
  // Kept across a failure, so a retry resends the same requestId. The server replays a used one forever, so the
  // attempt ends once a re-read shows the buy went through, or the Shop is left: a later tap is a new purchase.
  const [requestId, setRequestId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bought, setBought] = useState(false);
  // The count held when a buy failed without an answer; null when nothing failed.
  const [failed, setFailed] = useState<number | null>(null);
  if (failed !== null && held !== failed) {
    setFailed(null);
    setRequestId(null);
  }
  useFocusEffect(
    useCallback(
      () => () => {
        setFailed(null);
        setRequestId(null);
      },
      [],
    ),
  );

  useEffect(() => {
    if (!bought) return;
    const timer = setTimeout(() => setBought(false), BOUGHT_MS);
    return () => clearTimeout(timer);
  }, [bought]);

  const buy = () => {
    const id = requestId ?? newRequestId();
    setRequestId(id);
    setBusy(true);
    setFailed(null);
    purchaseFreeze(id).then(
      (r) => {
        update({ points: r.remaining_points, freezes: r.banked });
        // The reply carries no price: the cost is lib/shop's mirror of the server's.
        track('spend_virtual_currency', { virtual_currency_name: 'stepover_points', value: STREAK_FREEZE_COST, item_name: 'streak_freeze' });
        setRequestId(null);
        setBusy(false);
        setBought(true);
        AccessibilityInfo.announceForAccessibility(
          `One Streak Freeze added for ${STREAK_FREEZE_COST} Stepover Points. You hold ${r.banked} of ${STREAK_FREEZE_MAX}`,
        );
      },
      (e) => {
        setBusy(false);
        const full = bankFull(e);
        const short = insufficientPoints(e);
        if (full !== null) {
          update({ freezes: full });
          AccessibilityInfo.announceForAccessibility('You hold the most Streak Freezes');
        } else if (short) {
          update({ points: short.available });
          if (short.available < STREAK_FREEZE_COST)
            AccessibilityInfo.announceForAccessibility(`You need ${STREAK_FREEZE_COST - short.available} more Stepover Points`);
        } else {
          setFailed(held);
          AccessibilityInfo.announceForAccessibility('That did not go through. Try again.');
          // The buy may have gone through before the reply was lost.
          return refresh();
        }
        setRequestId(null);
      },
    );
  };

  const look = freezeLook(held, points, busy ? 'busy' : bought ? 'bought' : 'rest');
  const heldLabel = `Streak Freeze. ${held} of ${STREAK_FREEZE_MAX} held${look.kind === 'full' ? ', the most you can hold' : ''}`;

  return (
    <Card style={styles.card}>
      <View style={styles.top}>
        <View style={styles.plate}>
          <InnerLine radius={radius.innerSm} />
          {/* DESIGN.md 5.29: a drawn glyph; there is no Streak Freeze art. */}
          <Glyph name="snowflake" size={40} color={colors.white} stroke={1.9} />
        </View>
        <View accessible accessibilityLabel={heldLabel} style={styles.held}>
          <Text style={[type.label, styles.mist]} maxFontSizeMultiplier={1.3}>Held</Text>
          <View style={styles.count}>
            <RollingNumeral value={held} delay={200} style={type.numeralL} slant={2} />
            <Text style={styles.of} maxFontSizeMultiplier={1.3}>of {STREAK_FREEZE_MAX}</Text>
          </View>
        </View>
        {look.kind === 'full' ? (
          // Said by the held label.
          <View style={[styles.control, styles.full]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text style={[type.label, styles.mist]} maxFontSizeMultiplier={1.3}>You hold</Text>
            <Text style={[styles.of, styles.mostText]} maxFontSizeMultiplier={1.3}>The most</Text>
          </View>
        ) : look.kind === 'bought' ? (
          <View
            accessible
            accessibilityRole="alert"
            accessibilityLabel={`One Streak Freeze added for ${STREAK_FREEZE_COST} Stepover Points. You hold ${held} of ${STREAK_FREEZE_MAX}`}
            style={[styles.control, styles.bought]}>
            <Animated.View style={[styles.line, motion.pop()]}>
              <Glyph name="check" size={12} color={colors.green.main} stroke={4} />
              <Text style={[type.label, styles.added]} maxFontSizeMultiplier={1.3}>Added</Text>
            </Animated.View>
            <View style={styles.line}>
              <PointsCoin size={18} />
              <Text style={[styles.price, styles.gold]} maxFontSizeMultiplier={1.3}>{STREAK_FREEZE_COST}</Text>
            </View>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              look.kind === 'busy'
                ? 'Getting one Streak Freeze'
                : look.kind === 'short'
                  ? `A Streak Freeze costs ${STREAK_FREEZE_COST} Stepover Points. You need ${look.need} more`
                  : `Get one Streak Freeze for ${STREAK_FREEZE_COST} Stepover Points`
            }
            accessibilityState={{ disabled: look.kind === 'short', busy: look.kind === 'busy' }}
            disabled={look.kind !== 'get'}
            onPress={buy}
            style={({ pressed: down }) => [styles.control, look.kind === 'short' ? styles.short : styles.get, down && pressed]}>
            {look.kind === 'busy' ? (
              <Spinner size={24} color={colors.green.ink} stroke={3.4} />
            ) : look.kind === 'short' ? (
              <>
                <View style={styles.line}>
                  <PointsCoin size={18} dim />
                  <Text style={[styles.price, styles.dim]} maxFontSizeMultiplier={1.3}>{STREAK_FREEZE_COST}</Text>
                </View>
                <Text style={[type.unit, styles.mist]} maxFontSizeMultiplier={1}>You need {look.need} more</Text>
              </>
            ) : (
              <>
                <Text style={[type.label, styles.ink]} maxFontSizeMultiplier={1.3}>Get one</Text>
                <View style={styles.line}>
                  <PointsCoin size={18} />
                  <Text style={[styles.price, styles.ink]} maxFontSizeMultiplier={1.3}>{STREAK_FREEZE_COST}</Text>
                </View>
              </>
            )}
          </Pressable>
        )}
      </View>
      <Text style={[type.sub, styles.sentence]}>
        Miss one day and it is used automatically, so your Daily Streak carries on. Missing two days in a row still resets it.
      </Text>
      {failed !== null ? <Text style={[type.sub, styles.problem]}>That did not go through. Try again.</Text> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { paddingTop: 12, paddingHorizontal: 12, paddingBottom: 13 },
  top: { height: 64, flexDirection: 'row', alignItems: 'center', gap: 12 },
  plate: {
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.line.neutral,
    backgroundColor: colors.plate,
  },
  held: { flex: 1 },
  count: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  of: { ...type.buttonM, fontSize: 22, lineHeight: 22, letterSpacing: 0.22, color: colors.mist },
  mostText: { paddingRight: 2 },
  control: { width: 132, height: 52, alignItems: 'center', justifyContent: 'center', gap: 1, borderRadius: radius.tile },
  get: { backgroundImage: gradients.mainButton, boxShadow: [ledges.main, bevels.main].join(', ') },
  // Lost their ledge, so drawn 3 lower (DESIGN.md 3).
  short: { backgroundColor: colors.dimSet.fill, borderWidth: edge.width, borderColor: colors.dimSet.line, transform: [{ translateY: 3 }] },
  bought: {
    backgroundImage: gradients.correctPanel,
    borderWidth: edge.width,
    borderColor: colors.green.main,
    transform: [{ translateY: 3 }],
  },
  full: { backgroundColor: colors.dimSet.fill, borderWidth: edge.width, borderColor: colors.dimSet.line },
  line: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  price: { ...type.buttonM, fontSize: 26, lineHeight: 24, letterSpacing: 0.26, paddingRight: 3 },
  ink: { color: colors.green.ink },
  gold: { color: colors.gold.main },
  dim: { color: colors.dim },
  mist: { color: colors.mist },
  added: { color: colors.green.tagOnDark },
  sentence: { marginTop: 10, color: colors.mist },
  problem: { marginTop: 6, color: colors.red.tag },
});
