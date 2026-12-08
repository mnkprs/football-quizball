import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { BoardRow } from '@/api/board';
import { runsWords } from '@/lib/board';
import { num } from '@/lib/format';
import { colors, edge, fonts, gradients, radius, textShadows, type } from '@/theme';

import { art } from './art';
import { MainButton, SecondButton } from './button';
import { InnerLine } from './inner-line';
import { LetterDisc } from './letter-disc';
import { Medallion } from './medallion';
import { rowLabel, ScoreStar, YouTag } from './board-row';

/** First place when 5 or more are on the Board: 124 high, the trophy medallion with its "1" badge. */
export function CompactChampion({ row, own }: { row: BoardRow; own: boolean }) {
  const name = row.username ?? '';
  return (
    <View accessible accessibilityLabel={rowLabel(row, own)} style={[styles.compact, own && styles.own]}>
      <InnerLine radius={10} inset={3} />
      <View>
        <Medallion size={72} />
        <View style={[styles.badge, styles.badgeSmall]}>
          <Text style={[styles.badgeText, styles.badgeTextSmall]} maxFontSizeMultiplier={1.3}>1</Text>
        </View>
      </View>
      <View style={styles.compactColumn}>
        <View style={styles.compactName}>
          <LetterDisc name={name} size={34} />
          <Text style={styles.nameM} numberOfLines={1} maxFontSizeMultiplier={1.3}>
            {name}
          </Text>
        </View>
        <View style={styles.scoreLine}>
          <ScoreStar size={36} style={styles.star36} />
          <Text style={[type.numeralL, styles.violet, styles.pad3]} maxFontSizeMultiplier={1.3}>{num(row.score)}</Text>
          <View style={styles.compactSmall}>
            {own ? <YouTag /> : null}
            <Text style={styles.runsS} numberOfLines={1} maxFontSizeMultiplier={1.3}>
              {runsWords(row.sessions, row.best_session)}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

/**
 * The tall frame (champion for 1 to 4 players, the empty week, the failed Board): the trophy art at the card's width,
 * a scrim, and the content at the bottom. `height` is the room the screen gives it.
 */
function TallFrame({
  height,
  edgeColor,
  artTop,
  dim = false,
  scrim,
  label,
  children,
}: {
  height: number;
  edgeColor: string;
  artTop: number;
  dim?: boolean;
  scrim: 'champion' | 'empty' | 'failed';
  label?: string;
  children: ReactNode;
}) {
  return (
    <View style={[styles.tall, { height, borderColor: edgeColor }]} accessible={label !== undefined} accessibilityLabel={label}>
      <Image source={art.trophy} style={[styles.art, { top: artTop }, dim && styles.dim]} contentFit="cover" accessible={false} />
      <View style={styles[scrim]} />
      <View style={styles.tallLine} />
      {children}
    </View>
  );
}

/** A short card lifts the cup above the name. */
const championArtTop = (height: number) => Math.min(-14, Math.max(-36, height - 320));

/** First place when 1 to 4 are on the Board; it takes the height the rows leave. */
export function TallChampion({ row, own, height }: { row: BoardRow; own: boolean; height: number }) {
  const name = row.username ?? '';
  return (
    <TallFrame height={height} edgeColor={colors.violet.main} artTop={championArtTop(height)} scrim="champion" label={rowLabel(row, own)}>
      <View style={[styles.badge, styles.badgeTall]}>
        <Text style={[styles.badgeText, styles.badgeTextTall]} maxFontSizeMultiplier={1.3}>1</Text>
      </View>
      <View style={styles.bottom}>
        <View style={styles.tallName}>
          <LetterDisc name={name} size={44} />
          <Text style={styles.nameL} numberOfLines={1} maxFontSizeMultiplier={1.3}>
            {name}
          </Text>
        </View>
        <View style={styles.tallScore}>
          <ScoreStar size={56} style={styles.star56} />
          <Text style={[type.displayXL, styles.violet, styles.pad4]} maxFontSizeMultiplier={1.3}>{num(row.score)}</Text>
          <View style={styles.tallSmall}>
            {own ? <YouTag /> : null}
            <Text style={styles.runsM} numberOfLines={1} maxFontSizeMultiplier={1.3}>
              {runsWords(row.sessions, row.best_session)}
            </Text>
          </View>
        </View>
      </View>
    </TallFrame>
  );
}

/** The empty week. `onPlay` (a joined player with no run): the one Play Solo; otherwise the place block below asks. */
export function EmptyCard({ height, onPlay }: { height: number; onPlay?: () => void }) {
  return (
    <TallFrame height={height} edgeColor={colors.violet.main} artTop={-14} scrim={onPlay ? 'empty' : 'champion'}>
      <View style={[styles.bottom, styles.bottomCentred]}>
        <View accessible accessibilityLabel="No one is on the Board yet this week. Be the first." style={styles.centred}>
          <Text style={[type.title, textShadows.hero, styles.centredText]}>No one is on the Board yet this week.</Text>
          <Text style={[type.sub, styles.first]}>Be the first.</Text>
        </View>
        {onPlay ? (
          <View style={styles.emptyAction}>
            <MainButton label="Play Solo" icon="play" onPress={onPlay} breatheFrom={600} />
          </View>
        ) : null}
      </View>
    </TallFrame>
  );
}

/** The Board did not load: never an empty Board. */
export function FailedCard({ height, onRetry }: { height: number; onRetry: () => void }) {
  return (
    <TallFrame height={height} edgeColor={colors.line.neutral} artTop={-14} dim scrim="failed">
      <View style={[styles.bottom, styles.bottomCentred]}>
        <Text style={[type.title, textShadows.hero, styles.centredText]}>The Board did not load.</Text>
        <View style={styles.retry}>
          <SecondButton label="Try again" onPress={onRetry} />
        </View>
      </View>
    </TallFrame>
  );
}

const styles = StyleSheet.create({
  compact: {
    height: 124,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 14,
    borderRadius: radius.card,
    borderWidth: edge.width,
    borderColor: colors.violet.main,
    backgroundColor: colors.plate,
  },
  own: { backgroundImage: gradients.power },
  badge: {
    position: 'absolute',
    zIndex: 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: edge.medallion,
    borderColor: colors.night,
    backgroundColor: colors.white,
  },
  badgeSmall: { width: 28, height: 28, right: -5, bottom: -3 },
  badgeTall: { width: 36, height: 36, left: 14, top: 14 },
  badgeText: { ...type.key, color: colors.night },
  badgeTextSmall: { fontSize: 17, lineHeight: 18, paddingRight: 1 },
  badgeTextTall: { fontSize: 22, lineHeight: 22, paddingRight: 1 },
  compactColumn: { flex: 1, minWidth: 0, gap: 6 },
  compactName: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nameM: { flexShrink: 1, fontFamily: fonts.extraBold, fontSize: 17, lineHeight: 22, color: colors.white },
  nameL: { flexShrink: 1, fontFamily: fonts.extraBold, fontSize: 22, lineHeight: 26, color: colors.white },
  scoreLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  star36: { marginTop: -4, marginRight: -2, marginBottom: -4, marginLeft: -4 },
  star56: { marginTop: -6, marginRight: -2, marginBottom: -6, marginLeft: -6 },
  violet: { color: colors.violet.main },
  pad3: { paddingRight: 3 },
  pad4: { paddingRight: 4 },
  compactSmall: { flexShrink: 1, gap: 2, alignItems: 'flex-start' },
  runsS: { ...type.note, color: colors.mist },
  runsM: { fontFamily: fonts.semiBold, fontSize: 13, lineHeight: 16, color: colors.mist },
  tall: { borderRadius: radius.hero, borderWidth: edge.width, overflow: 'hidden', backgroundColor: colors.heroGround },
  art: { position: 'absolute', left: 0, width: '100%', aspectRatio: 1 },
  dim: { opacity: 0.35 },
  champion: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 190,
    backgroundImage: 'linear-gradient(180deg, rgba(6,16,26,0) 0%, rgba(6,16,26,0.86) 36.8%, #06101a 63.2%)',
  },
  empty: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 280,
    backgroundImage: 'linear-gradient(180deg, rgba(6,16,26,0) 0%, rgba(6,16,26,0.86) 29.3%, #06101a 44.3%)',
  },
  failed: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundImage: 'linear-gradient(180deg, rgba(6,16,26,0) 40%, rgba(6,16,26,0.86) 62%, #06101a 78%)',
  },
  tallLine: {
    position: 'absolute',
    top: 1.5,
    left: 1.5,
    right: 1.5,
    bottom: 1.5,
    borderRadius: 14,
    borderWidth: edge.thin,
    borderColor: 'rgba(255,255,255,0.14)',
    pointerEvents: 'none',
  },
  bottom: { position: 'absolute', left: 16, right: 16, bottom: 14, gap: 6 },
  tallName: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tallScore: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tallSmall: { flexShrink: 1, gap: 3, alignItems: 'flex-start' },
  bottomCentred: { alignItems: 'center', bottom: 17, gap: 0 },
  centred: { alignItems: 'center' },
  centredText: { textAlign: 'center' },
  first: { marginTop: 4, color: colors.body },
  emptyAction: { alignSelf: 'stretch', marginTop: 12 },
  retry: { alignSelf: 'stretch', marginTop: 14 },
});
