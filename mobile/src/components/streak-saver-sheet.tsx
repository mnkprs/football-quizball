import { BottomSheet, Group, Host, RNHostView } from '@expo/ui/swift-ui';
import { interactiveDismissDisabled, presentationDragIndicator } from '@expo/ui/swift-ui/modifiers';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { StreakSaverOffer } from '@/api/logo-quiz';
import { useMoney } from '@/lib/money';
import { useMotion } from '@/lib/motion';
import type { PackId } from '@/lib/packs';
import { amount, saverOffer } from '@/lib/shop';
import { useStore } from '@/lib/store';
import { colors, edge, fonts, radius, type } from '@/theme';

import { art } from './art';
import { MainButton, SecondButton } from './button';
import { Glyph } from './glyph';
import { InnerLine } from './inner-line';
import { PricePlate } from './price-plate';

export type SaverState = {
  offer: StreakSaverOffer;
  /** Set while a 409 says the balance is short and the shared balance has not moved since. */
  shortAt?: number | null;
  saving: boolean;
  problem?: string;
};

/**
 * DESIGN.md 5.23: the Streak Saver offer in a system sheet (SwiftUI, so iOS draws the glass, grabber and dimmer).
 * Swiping it away lets the streak go. The balance comes from the shared Stepover Points (lib/money).
 * When the balance is short it offers the one pack that covers it (useStore); buying never saves by itself.
 * `state` is null when the sheet is closed.
 */
export function StreakSaverSheet({
  state,
  best,
  onSave,
  onDecline,
}: {
  state: SaverState | null;
  /** The player's best Run Streak, for the line shown when there is no percentile. */
  best: number | null;
  onSave: () => void;
  onDecline: () => void;
}) {
  const { refresh } = useMoney();
  // The App Store's dialog may sit over the sheet; the sheet stays until the purchase settles.
  const buying = useStore().packs.some((p) => p.state.kind === 'buying');
  const open = state !== null;
  // The balance may be behind the server (today's first play pays Stepover Points during a run).
  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);
  // Keeps the last offer on screen while the sheet slides away.
  const [shown, setShown] = useState(state);
  if (state && state !== shown) setShown(state);

  return (
    <Host matchContents>
      <BottomSheet
        isPresented={state !== null}
        onIsPresentedChange={(presented) => !presented && onDecline()}
        fitToContents>
        <Group modifiers={[presentationDragIndicator('visible'), interactiveDismissDisabled(!!state?.saving || buying)]}>
          <RNHostView matchContents={{ vertical: true }}>
            {shown ? <Offer state={shown} open={open} buying={buying} best={best} onSave={onSave} onDecline={onDecline} /> : <View />}
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  );
}

function Offer({
  state: { offer, shortAt, saving, problem },
  open,
  buying,
  best,
  onSave,
  onDecline,
}: {
  state: SaverState;
  /** False while it slides away: a later outcome is not announced from a closed sheet. */
  open: boolean;
  /** A pack purchase is in flight: "Let it go" waits for it, as the sheet's swipe does. */
  buying: boolean;
  best: number | null;
  onSave: () => void;
  onDecline: () => void;
}) {
  const motion = useMotion();
  const { bottom } = useSafeAreaInsets();
  const balance = useMoney().points;
  const { packs, catalog, buy } = useStore();
  // The pack bought from this offer: only its outcome is news here.
  const [mine, setMine] = useState<{ offer: StreakSaverOffer; id: PackId } | null>(null);
  const mineId = mine?.offer === offer ? mine.id : null;
  const { lost_streak: lost, cost, beats_percent: beats } = offer;
  // An unknown balance offers the save and lets the server decide.
  const short = shortAt !== undefined || (balance !== null && balance < cost);
  // Unknown while a 409 holds over a balance that looked enough: the re-read it started tells.
  const need = balance !== null && balance < cost ? cost - balance : null;
  // Only when the server's numbers say what is missing, and the App Store has a price for the pack that covers it.
  const sale = need === null ? null : saverOffer(packs, catalog, need, mineId);
  const bought = packs.find((p) => p.id === mineId)?.state;
  const added = bought?.kind === 'done' ? `${amount(bought.points)} Stepover Points added to your balance` : null;
  const refused = sale?.look.kind === 'price' ? sale.look.problem : null;
  const held = sale?.look.kind === 'note' ? sale.look : null;
  const news = refused ?? added ?? (held ? `${held.lead} ${held.text}` : null);
  useEffect(() => {
    if (open && news) AccessibilityInfo.announceForAccessibility(news);
  }, [open, news]);

  // Real data only: the percentile when the server has one, else the player's own best.
  const compare =
    beats !== null
      ? `A Run Streak of ${lost} beats the best of ${beats}% of players`
      : best === null
        ? null
        : lost >= best
          ? 'It is your best Run Streak yet'
          : `Your best Run Streak is ${best}`;
  const compareLine = compare ? <Text style={[type.sub, styles.line]}>{compare}</Text> : null;
  // DESIGN.md 5.23: the short sheet with the pack keeps the approved height by tightening its gaps.
  const tight = sale !== null;

  return (
    <View style={[styles.content, tight && bottom > 0 && styles.tightContent]}>
      <View style={styles.lostRow} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Image source={art.streakSaver} style={styles.glove} contentFit="contain" />
        <Animated.Text style={[type.numeralXL, styles.lost, motion.shake(700)]} maxFontSizeMultiplier={1.3}>{lost}</Animated.Text>
      </View>
      <Text style={[type.title, styles.title, tight && styles.flush]} accessibilityRole="header">
        Run Streak of {lost} lost
      </Text>
      {refused ? (
        <Text accessibilityRole="alert" style={[styles.strong, styles.line, styles.flush, styles.refused]}>
          {refused}
        </Text>
      ) : added ? (
        <Animated.View accessible accessibilityLabel={added} style={[styles.added, motion.rise(0, 300)]}>
          <Glyph name="check" size={14} color={colors.green.main} stroke={4} />
          <Text style={[styles.strong, styles.addedText]}>{added}</Text>
        </Animated.View>
      ) : short ? (
        <>
          {sale ? null : compareLine}
          <Text style={[type.sub, styles.line, tight && styles.flush]}>
            {need === null ? 'You do not have enough Stepover Points to save it.' : `You need ${amount(need)} more Stepover Points to save it`}
          </Text>
        </>
      ) : (
        compareLine
      )}
      <View style={[styles.plate, tight && styles.tightGap]}>
        <PricePlate price={cost} balance={balance ?? undefined} />
      </View>
      {problem ? <Text style={[type.sub, styles.line, styles.refused]}>Could not save it: {problem}</Text> : null}
      <View style={[styles.actions, tight && styles.tightGap]}>
        {!short ? (
          <>
            <MainButton label="Save streak" price={cost} onPress={onSave} busy={saving} />
            <SecondButton label="Let it go" onPress={onDecline} disabled={saving || buying} />
          </>
        ) : !sale ? (
          <MainButton label="Let it go" onPress={onDecline} />
        ) : (
          <>
            {held ? (
              // Not a button: the purchase is held, or may already be paid, so nothing offers paying again.
              <View accessible accessibilityLabel={`${held.lead} ${held.text}`} style={styles.held}>
                <InnerLine radius={radius.button - 3} />
                <Text style={styles.heldText}>
                  <Text style={styles.heldLead}>{held.lead}</Text>
                  {held.text ? ` ${held.text}` : ''}
                </Text>
              </View>
            ) : (
              <MainButton
                label={`Get ${amount(sale.pack.points)} Stepover Points`}
                storePrice={sale.pack.price ?? undefined}
                busy={sale.look.kind === 'buying'}
                disabled={sale.look.kind === 'price' && sale.look.locked}
                onPress={() => {
                  setMine({ offer, id: sale.pack.id });
                  buy(sale.pack.id);
                }}
              />
            )}
            <SecondButton label="Let it go" onPress={onDecline} disabled={buying} />
          </>
        )}
      </View>
      {sale ? <Text style={[type.note, styles.small]}>Your Run Streak can be saved for 10 minutes.</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 16, paddingHorizontal: 16, paddingBottom: 16 },
  // The board's short sheet ends on the home-indicator inset alone; a phone without one (375 x 667) keeps 16.
  tightContent: { paddingBottom: 4 },
  lostRow: { height: 84, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  glove: { width: 88, height: 88, marginVertical: -2 },
  lost: { color: colors.orange.main, paddingRight: 8 },
  title: { marginTop: 2, textAlign: 'center' },
  line: { marginTop: 2, textAlign: 'center', color: colors.mist },
  flush: { marginTop: 0 },
  strong: { ...type.sub, fontFamily: fonts.bold },
  refused: { color: colors.red.tag },
  added: { marginTop: 2, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  addedText: { flexShrink: 1, color: colors.green.tagOnDark },
  plate: { marginTop: 12 },
  // Main button 12 under the plate, the second button 15 under the main button.
  actions: { marginTop: 12, gap: 15 },
  tightGap: { marginTop: 10 },
  held: {
    minHeight: 64,
    paddingHorizontal: 14,
    paddingVertical: 8,
    justifyContent: 'center',
    borderRadius: radius.button,
    borderWidth: edge.width,
    borderColor: colors.gold.main,
    backgroundColor: colors.plate,
  },
  heldText: { ...type.price, fontFamily: fonts.semiBold, color: colors.body, textAlign: 'center' },
  heldLead: { fontFamily: fonts.extraBold, color: colors.white },
  small: { marginTop: 8, textAlign: 'center', color: colors.mist },
});
