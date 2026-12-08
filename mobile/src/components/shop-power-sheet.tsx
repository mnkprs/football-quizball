import { BottomSheet, Group, Host, RNHostView } from '@expo/ui/swift-ui';
import { interactiveDismissDisabled, presentationDragIndicator } from '@expo/ui/swift-ui/modifiers';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';

import { insufficientPoints } from '@/api/points';
import { rechargePower, type RechargeBundle } from '@/api/powers';
import { track } from '@/lib/analytics';
import { num } from '@/lib/format';
import { useMoney } from '@/lib/money';
import { powerShop, type AppPower } from '@/lib/power-copy';
import { newRequestId } from '@/lib/request-id';
import { BOUGHT_MS, optionLook } from '@/lib/shop';
import { colors, edge, fonts, radius, type } from '@/theme';

import { SecondButton } from './button';
import { InnerLine } from './inner-line';
import { OptionButton } from './option-button';
import { PointsCoin } from './points-coin';
import { RollingNumeral } from './rolling-numeral';
import { ShopPowerGlyph } from './shop-power-card';

type Attempt = { power: AppPower; bundle: RechargeBundle; requestId: string };

const BUNDLES: readonly RechargeBundle[] = [1, 5, 15];
const charges = (n: number) => `${n} ${n === 1 ? 'charge' : 'charges'}`;
// What VoiceOver reads for the Power: its card name ("Double Score", not the glyph).
const spoken = (power: AppPower) => powerShop(power).name;

/**
 * DESIGN.md 6, Shop Power sheet: buy 1, 5 or 15 charges of one Power with Stepover Points. `power` is null when
 * closed. It stays open after a buy; the counts it shows are the server's (lib/money).
 */
export function ShopPowerSheet({ power, onClose }: { power: AppPower | null; onClose: () => void }) {
  const { points, charges: held, catalog, update, refresh } = useMoney();
  // Keeps the last Power on screen while the sheet slides away.
  const [shown, setShown] = useState(power);
  if (power && power !== shown) setShown(power);
  // Kept across a failure, so tapping the same option again resends the same requestId. The server replays a used
  // one forever, so the attempt ends when the sheet closes or a re-read shows the buy went through.
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [busy, setBusy] = useState<RechargeBundle | null>(null);
  const [bought, setBought] = useState<{ power: AppPower; bundle: RechargeBundle; cost: number } | null>(null);
  // A buy failed without an answer; `held`: that Power's charges at the tap, null when unknown.
  const [failed, setFailed] = useState<{ held: number | null } | null>(null);
  const heldNow = attempt && held ? (held[attempt.power] ?? 0) : null;
  if (failed && failed.held !== null && heldNow !== null && heldNow !== failed.held) {
    setFailed(null);
    setAttempt(null);
  }

  useEffect(() => {
    if (!bought) return;
    const timer = setTimeout(() => setBought(null), BOUGHT_MS);
    return () => clearTimeout(timer);
  }, [bought]);

  const buy = (target: AppPower, bundle: RechargeBundle, cost: number) => {
    const a = attempt?.power === target && attempt.bundle === bundle ? attempt : { power: target, bundle, requestId: newRequestId() };
    setAttempt(a);
    const before = held ? (held[target] ?? 0) : null;
    setBusy(bundle);
    setFailed(null);
    setBought(null);
    rechargePower(a).then(
      (r) => {
        update({ points: r.remaining_points, charges: { [a.power]: r.charges } });
        track('spend_virtual_currency', { virtual_currency_name: 'stepover_points', value: cost, item_name: `power_${a.power}` });
        setAttempt(null);
        setBusy(null);
        setBought({ power: a.power, bundle, cost });
        AccessibilityInfo.announceForAccessibility(`${charges(bundle)} of ${spoken(a.power)} added. You hold ${r.charges}`);
      },
      (e) => {
        setBusy(null);
        const short = insufficientPoints(e);
        if (short) {
          // The server's balance: the options redraw as short.
          update({ points: short.available });
          setAttempt(null);
          if (short.available < cost) AccessibilityInfo.announceForAccessibility(`You need ${num(cost - short.available)} more Stepover Points`);
        } else {
          setFailed({ held: before });
          AccessibilityInfo.announceForAccessibility('That did not go through. Try again.');
          // The buy may have gone through before the reply was lost.
          refresh();
        }
      },
    );
  };

  const close = () => {
    setFailed(null);
    setAttempt(null);
    onClose();
  };

  const prices = shown ? catalog?.[shown]?.bundles : undefined;
  return (
    <Host matchContents>
      <BottomSheet isPresented={power !== null} onIsPresentedChange={(presented) => !presented && close()} fitToContents>
        <Group modifiers={[presentationDragIndicator('visible'), interactiveDismissDisabled(busy !== null)]}>
          <RNHostView matchContents={{ vertical: true }}>
            {shown && prices ? (
              <View style={styles.content}>
                <Head power={shown} />
                <Text style={[type.sub, styles.about]}>
                  <Text style={styles.lead}>{powerShop(shown).about.lead}</Text> {powerShop(shown).about.text}
                </Text>
                <View style={styles.plate}>
                  <Plate power={shown} held={held ? (held[shown] ?? 0) : null} balance={points} />
                </View>
                <View style={styles.options}>
                  {BUNDLES.filter((b) => typeof prices[b] === 'number').map((bundle) => {
                    const price = prices[bundle];
                    const look = optionLook(bundle, price, points);
                    const what = `${charges(bundle)} of ${spoken(shown)}`;
                    const isBought = bought?.power === shown && bought.bundle === bundle;
                    return (
                      <OptionButton
                        key={bundle}
                        title={charges(bundle)}
                        price={isBought ? bought.cost : price}
                        look={look}
                        busy={busy === bundle}
                        bought={isBought}
                        disabled={busy !== null}
                        accessibilityLabel={
                          isBought
                            ? `${what} added for ${num(bought.cost)} Stepover Points.${held ? ` You hold ${held[shown] ?? 0}` : ''}`
                            : look.kind === 'short'
                              ? `${what} cost ${num(price)} Stepover Points. You need ${num(look.need)} more`
                              : `${what} for ${num(price)} Stepover Points`
                        }
                        onPress={() => buy(shown, bundle, price)}
                      />
                    );
                  })}
                </View>
                {failed ? <Text style={[type.sub, styles.problem]}>That did not go through. Try again.</Text> : null}
                <View style={styles.done}>
                  <SecondButton label="Done" onPress={close} disabled={busy !== null} />
                </View>
              </View>
            ) : (
              <View />
            )}
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  );
}

function Head({ power }: { power: AppPower }) {
  const { name, head } = powerShop(power);
  return (
    <View style={styles.head}>
      {/* 2×: its glyph is its heading. */}
      {power === 'double_points' ? null : <ShopPowerGlyph power={power} size={48} />}
      <Text
        accessibilityRole="header"
        accessibilityLabel={name}
        numberOfLines={1}
        adjustsFontSizeToFit
        maxFontSizeMultiplier={1}
        style={power === 'letter_reveal' ? styles.nameLong : styles.name}>
        {head}
      </Text>
    </View>
  );
}

/** DESIGN.md 5.27, the Shop sheet plate: Held | Your balance, neutral edge because the halves count different things. */
function Plate({ power, held, balance }: { power: AppPower; held: number | null; balance: number | null }) {
  // An unknown count is never drawn as 0: its half is left out.
  return (
    <View style={styles.plateBox}>
      <InnerLine radius={radius.innerSm} />
      {held === null ? null : (
        <View accessible accessibilityLabel={`Held: ${charges(held)} of ${spoken(power)}`} style={styles.half}>
          <Text style={[type.label, styles.mist]}>Held</Text>
          <RollingNumeral value={held} delay={200} style={type.numeralHalf} />
          <Text style={type.unit}>{held === 1 ? 'charge' : 'charges'}</Text>
        </View>
      )}
      {held === null || balance === null ? null : <View style={styles.hairline} />}
      {balance === null ? null : (
        <View accessible accessibilityLabel={`Your balance: ${num(balance)} Stepover Points`} style={styles.half}>
          <Text style={[type.label, styles.goldLabel]}>Your balance</Text>
          <View style={styles.amount}>
            <PointsCoin size={30} />
            <RollingNumeral value={balance} delay={200} style={{ ...type.numeralHalf, color: colors.gold.main }} />
          </View>
          <Text style={type.unit}>Stepover Points</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 8, paddingHorizontal: 16, paddingBottom: 43 },
  head: { height: 56, marginTop: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  name: { ...type.displayXL, fontSize: 56, lineHeight: 52, letterSpacing: 0.56, paddingRight: 4, flexShrink: 1 },
  nameLong: { ...type.displayLLong, paddingRight: 4, flexShrink: 1 },
  about: { marginTop: 4, textAlign: 'center', color: colors.mist },
  lead: { fontFamily: fonts.bold, color: colors.white },
  plate: { marginTop: 14 },
  plateBox: {
    height: 72,
    flexDirection: 'row',
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.line.neutral,
    backgroundColor: colors.plate,
  },
  hairline: { width: edge.thin, marginVertical: 10, backgroundColor: colors.line.hairline },
  half: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  mist: { color: colors.mist },
  goldLabel: { color: colors.gold.label },
  amount: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  options: { marginTop: 12, gap: 10 },
  problem: { marginTop: 12, textAlign: 'center', color: colors.red.tag },
  done: { marginTop: 15 },
});
