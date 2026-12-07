import { BottomSheet, Group, Host, RNHostView } from '@expo/ui/swift-ui';
import { interactiveDismissDisabled, presentationDragIndicator } from '@expo/ui/swift-ui/modifiers';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';

import { insufficientPoints } from '@/api/points';
import { rechargePower, type PowerMode } from '@/api/powers';
import { track } from '@/lib/analytics';
import { num } from '@/lib/format';
import { useMoney } from '@/lib/money';
import { powerAbout, powerShop, type AppPower } from '@/lib/power-copy';
import { newRequestId } from '@/lib/request-id';
import { colors, type } from '@/theme';

import { MainButton, SecondButton } from './button';
import { Glyph } from './glyph';
import { PricePlate } from './price-plate';

const FAILED = 'That did not go through. Try again.';

/**
 * Whether a question whose clock reaches zero at `endsAt` (ms) is still running. A use path reads the clock itself:
 * the screen's time-up (and the answer it sends) follows zero by up to a tick of the countdown.
 */
export const beforeTimeUp = (endsAt: number) => Date.now() < endsAt;

/**
 * DESIGN.md 9: the sheet a no-charges Power token opens during a question. "Use" buys one charge and hands it to
 * `onBought` with its price; the screen then sends it through its own use path, which sends nothing once the
 * question is answered or its time is up (`beforeTimeUp`; the charge then stays for later). `power` is null when
 * closed: close it when the question ends. The clock keeps running behind it.
 */
export function PowerSheet({
  power,
  mode,
  onClose,
  onBought,
}: {
  power: AppPower | null;
  mode: PowerMode;
  onClose: () => void;
  onBought: (cost: number) => void;
}) {
  const { points, catalog, update, refresh } = useMoney();
  const [opened, setOpened] = useState(power);
  // Keeps the last Power on screen while the sheet slides away.
  const [shown, setShown] = useState(power);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Kept across a failure while the sheet is open, so retrying the same buy sends the same requestId.
  const attempt = useRef<{ power: AppPower; requestId: string } | null>(null);
  // Set before the busy state renders, so a second quick tap never buys a second charge.
  const inFlight = useRef(false);
  if (power !== opened) {
    setOpened(power);
    if (power) {
      setShown(power);
      setFailed(false);
    }
  }

  useEffect(() => {
    if (!power) return;
    attempt.current = null;
    track('offer_view', { offer: 'power_sheet', mode, power });
    // The balance may be behind the server (today's first play pays Stepover Points during a run).
    refresh();
  }, [power, mode, refresh]);

  const buy = (target: AppPower, cost: number) => {
    if (power !== target || inFlight.current) return;
    const a = attempt.current?.power === target ? attempt.current : { power: target, requestId: newRequestId() };
    attempt.current = a;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    rechargePower({ ...a, bundle: 1 }).then(
      (r) => {
        inFlight.current = false;
        if (attempt.current === a) attempt.current = null;
        setBusy(false);
        update({ points: r.remaining_points, charges: { [a.power]: r.charges } });
        track('spend_virtual_currency', { virtual_currency_name: 'stepover_points', value: cost, item_name: `power_${a.power}` });
        onBought(cost);
      },
      (e) => {
        inFlight.current = false;
        setBusy(false);
        const short = insufficientPoints(e);
        if (short) {
          // The server's balance: the sheet then shows how many more are needed.
          if (attempt.current === a) attempt.current = null;
          update({ points: short.available });
          // The focused button turns into "Play without it", which VoiceOver does not read out by itself.
          if (short.available < cost) AccessibilityInfo.announceForAccessibility(`You need ${num(cost - short.available)} more Stepover Points`);
        } else {
          setFailed(true);
          AccessibilityInfo.announceForAccessibility(FAILED);
          // The buy may have gone through before the reply was lost.
          refresh();
        }
      },
    );
  };

  return (
    <Host matchContents>
      <BottomSheet isPresented={power !== null} onIsPresentedChange={(presented) => !presented && onClose()} fitToContents>
        <Group modifiers={[presentationDragIndicator('visible'), interactiveDismissDisabled(busy)]}>
          <RNHostView matchContents={{ vertical: true }}>
            {shown ? (
              <Offer
                power={shown}
                mode={mode}
                price={catalog?.[shown]?.bundles[1] ?? null}
                balance={points}
                busy={busy}
                failed={failed}
                onUse={(cost) => buy(shown, cost)}
                onRetryPrice={refresh}
                onClose={onClose}
              />
            ) : (
              <View />
            )}
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  );
}

function Offer({
  power,
  mode,
  price,
  balance,
  busy,
  failed,
  onUse,
  onRetryPrice,
  onClose,
}: {
  power: AppPower;
  mode: PowerMode;
  /** One charge, in Stepover Points; null while the catalog is unknown. */
  price: number | null;
  balance: number | null;
  busy: boolean;
  failed: boolean;
  onUse: (cost: number) => void;
  onRetryPrice: () => void;
  onClose: () => void;
}) {
  const { title, does, use } = powerAbout(power, mode);
  // 2x has no glyph: "2×" is its heading.
  const name = powerShop(power).head;
  // Unknown balance: offer the use and let the server decide (a 409 then fills the balance in).
  const short = price !== null && balance !== null && balance < price ? price - balance : 0;
  const line = failed
    ? FAILED
    : price === null
      ? 'Could not load the price.'
      : short
        ? `You need ${num(short)} more Stepover Points`
        : does;

  return (
    <View style={styles.content}>
      <View style={styles.head} accessible accessibilityRole="header" accessibilityLabel={title}>
        {power === 'fifty_fifty' || power === 'league_clue' ? (
          <Glyph name={power === 'fifty_fifty' ? 'half' : 'pin'} size={48} color={colors.white} />
        ) : null}
        {power === 'letter_reveal' ? <Text style={[type.displayLLong, styles.slant]} maxFontSizeMultiplier={1}>A_</Text> : null}
        <Text
          style={[power === 'letter_reveal' ? type.displayLLong : type.displayXL, styles.slant, styles.name]}
          numberOfLines={1}
          adjustsFontSizeToFit
          maxFontSizeMultiplier={1}>
          {name}
        </Text>
      </View>
      <Text style={[type.title, styles.centred]}>No charges left</Text>
      <Text style={[type.sub, styles.line, failed && styles.problem]}>{line}</Text>
      {price === null ? null : (
        <View style={styles.plate}>
          <PricePlate label="1 charge" spoken={`1 charge of ${powerShop(power).name}`} price={price} balance={balance ?? undefined} />
        </View>
      )}
      <View style={styles.actions}>
        {price === null ? (
          <>
            <MainButton label="Try again" onPress={onRetryPrice} />
            <SecondButton label="Play without it" onPress={onClose} />
          </>
        ) : short ? (
          <>
            <MainButton label="Play without it" onPress={onClose} />
            {/* Plain text, not a link: nothing pulls the player away while the clock runs. */}
            <Text style={[type.sub, styles.quiet]}>Stepover Points are in the Shop, after this run.</Text>
          </>
        ) : (
          <>
            <MainButton
              label={use}
              price={price}
              accessibilityLabel={`${use} for ${num(price)} Stepover Points`}
              onPress={() => onUse(price)}
              busy={busy}
            />
            <SecondButton label="Play without it" onPress={onClose} disabled={busy} />
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 8, paddingHorizontal: 16, paddingBottom: 43 },
  head: { height: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  slant: { paddingRight: 3 },
  // Lets "Letter Reveal" shrink to fit beside its glyph on a narrow phone.
  name: { flexShrink: 1, paddingRight: 4 },
  centred: { marginTop: 2, textAlign: 'center' },
  line: { marginTop: 2, textAlign: 'center', color: colors.mist },
  problem: { color: colors.red.tag },
  plate: { marginTop: 12 },
  // Main button 12 under the plate; the second button or the quiet line 15 under it.
  actions: { marginTop: 12, gap: 15 },
  quiet: { textAlign: 'center', color: colors.mist },
});
