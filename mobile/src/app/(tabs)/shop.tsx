import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState, type ComponentRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppHeader } from '@/components/app-header';
import { SecondButton } from '@/components/button';
import { Card } from '@/components/card';
import { FloodlightTitle } from '@/components/floodlight-title';
import { Glyph } from '@/components/glyph';
import { PackRow } from '@/components/pack-row';
import { Screen } from '@/components/screen';
import { SectionTag } from '@/components/section-tag';
import { ShopPowerCard } from '@/components/shop-power-card';
import { ShopPowerSheet } from '@/components/shop-power-sheet';
import { StreakFreezeCard } from '@/components/streak-freeze-card';
import { track } from '@/lib/analytics';
import { useMoney } from '@/lib/money';
import { pressed } from '@/lib/motion';
import type { AppPower } from '@/lib/power-copy';
import { useSession } from '@/lib/session';
import { packShown, powerSections } from '@/lib/shop';
import { useStore } from '@/lib/store';
import { api } from '@/lib/supabase';
import { colors, edge, fonts, ledges, radius, spacing, type } from '@/theme';

export { ErrorBoundary } from '@/components/route-error';

/** DESIGN.md 6, Shop: the header stays pinned and the page scrolls under it. */
export default function Shop() {
  const { session, guest } = useSession();
  const money = useMoney();
  const { refresh } = money;
  const { packs, catalog, buy, reload } = useStore();
  const [name, setName] = useState<{ userId: string; username: string } | null>(null);
  const [sheet, setSheet] = useState<AppPower | null>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  // The tab bar's height: the tab's own safe-area inset.
  const { bottom } = useSafeAreaInsets();
  const userId = session?.user.id;

  // On every focus: a run elsewhere changes the balance, the charges and the Streak Freezes.
  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let live = true;
      track('offer_view', { offer: 'shop' });
      refresh();
      api<{ profile: { username: string } | null }>(`/api/solo/profile/${userId}`).then(
        (r) => live && r.profile && setName({ userId, username: r.profile.username }),
        () => {},
      );
      return () => {
        live = false;
      };
    }, [userId, refresh]),
  );

  const buying = packs.some((p) => p.state.kind === 'buying');
  const { catalog: powers, charges, freezes } = money;
  const sections = powers && charges && money.powersOn ? powerSections(powers) : [];

  return (
    <Screen scroll={false}>
      <AppHeader
        name={name && name.userId === userId ? name.username : null}
        // Already in the Shop: the chip brings the packs back into view.
        onPointsPress={() => scrollRef.current?.scrollTo({ y: 0, animated: true })}
      />

      {/* Runs under the tab bar; the last card still ends 70 above it. */}
      <ScrollView
        ref={scrollRef}
        style={[styles.scroll, { marginBottom: -bottom }]}
        contentContainerStyle={[styles.content, { paddingBottom: 70 + bottom }]}>
        <View style={styles.title}>
          <FloodlightTitle text="Shop" />
        </View>

        <SectionTag text="Stepover Points" gap={10} />
        {catalog === 'unavailable' ? (
          <Card style={styles.unavailable}>
            <Text style={[type.sub, styles.unavailableText]}>Could not reach the App Store.</Text>
            <View style={styles.tryAgain}>
              <SecondButton label="Try again" onPress={reload} />
            </View>
          </Card>
        ) : (
          <View style={styles.packs}>
            {packs
              .filter((p) => packShown(catalog, p.price))
              .map((p) => (
                <PackRow
                  key={p.id}
                  pack={p}
                  catalog={catalog}
                  othersBuying={buying && p.state.kind !== 'buying'}
                  onBuy={() => buy(p.id)}
                />
              ))}
          </View>
        )}
        {userId && guest ? <GuestLine /> : null}

        {charges
          ? sections.map(({ tag, powers: rack }, i) => (
              <View key={tag}>
                {/* 16 after the rack above and its 3 ledge. */}
                <SectionTag text={tag} gap={i ? 19 : 14} />
                <View style={styles.rack}>
                  {rack.map(({ power, price }) => (
                    <ShopPowerCard key={power} power={power} held={charges[power] ?? 0} price={price} onPress={() => setSheet(power)} />
                  ))}
                  {/* A card alone keeps its half of the row, left-aligned. */}
                  {rack.length === 1 ? <View style={styles.space} /> : null}
                </View>
              </View>
            ))
          : null}

        {freezes === null ? null : (
          <>
            {/* 16 after the rack's 3 ledge. */}
            <SectionTag text="Streak Freeze" gap={sections.length > 0 ? 19 : 14} />
            <View style={styles.freeze}>
              <StreakFreezeCard held={freezes} />
            </View>
          </>
        )}
      </ScrollView>
      <View style={[styles.fade, { bottom: -bottom }]} />

      <ShopPowerSheet power={sheet} onClose={() => setSheet(null)} />
    </Screen>
  );
}

const guestWords = 'Playing as Guest: sign in to keep what you buy if you change phone.';

/** KEEP 7: a Guest's bought Stepover Points stay on this phone until they sign in. Opens the Profile's sign-in block. */
function GuestLine() {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={guestWords}
      accessibilityHint="Opens your Profile"
      onPress={() => router.navigate('/profile')}
      style={({ pressed: down }) => [styles.guest, down && pressed]}>
      <Glyph name="person" size={20} color={colors.mist} />
      <Text style={styles.guestText}>
        <Text style={styles.guestLead}>Playing as Guest:</Text>
        {guestWords.slice('Playing as Guest:'.length)}
      </Text>
      <Glyph name="chevron" size={18} color={colors.mist} stroke={3} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  guest: {
    marginTop: 12,
    minHeight: 52,
    paddingTop: 8,
    paddingRight: 10,
    paddingBottom: 8,
    paddingLeft: 12,
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.line.control,
    backgroundColor: colors.control,
    boxShadow: ledges.control,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  guestText: { flex: 1, minWidth: 0, fontFamily: fonts.semiBold, fontSize: 13, lineHeight: 17, color: colors.body },
  guestLead: { fontFamily: fonts.bold, color: colors.white },
  // Full width, so the rack's badges and the ledges are not clipped at the column's edge.
  scroll: { flex: 1, marginHorizontal: -spacing.side },
  content: { paddingHorizontal: spacing.side },
  // The Profile and Shop recipe's bottom fade, from the window's bottom edge (insets ignore the column's padding).
  fade: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 104,
    pointerEvents: 'none',
    backgroundImage: 'linear-gradient(180deg, rgba(5,9,20,0) 8%, rgba(5,9,20,0.94) 55%, #050914 76%)',
  },
  title: { marginTop: 8 },
  packs: { marginTop: 8, gap: 8 },
  unavailable: { marginTop: 8 },
  unavailableText: { textAlign: 'center', color: colors.body },
  tryAgain: { marginTop: 12 },
  rack: { marginTop: 8, paddingTop: 8, flexDirection: 'row', gap: 10 },
  space: { flex: 1 },
  freeze: { marginTop: 8 },
});
