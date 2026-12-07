import { Image } from 'expo-image';
import { StyleSheet, Text, View, type ImageStyle, type StyleProp } from 'react-native';

import type { BoardRow } from '@/api/board';
import { ordinal, runsWords } from '@/lib/board';
import { num } from '@/lib/format';
import { colors, edge, fonts, gradients, radius, type } from '@/theme';

import { art } from './art';
import { InnerLine } from './inner-line';
import { LetterDisc } from './letter-disc';

/** The Score star (score.png), decorative. Its cut-out has a soft rim, so each use pulls it in with negative margins. */
export function ScoreStar({ size, style }: { size: number; style: StyleProp<ImageStyle> }) {
  return <Image source={art.score} style={[{ width: size, height: size }, style]} contentFit="contain" accessible={false} />;
}

/** The white "YOU" pill on the player's own row and champion. */
export function YouTag() {
  return (
    <View style={styles.you}>
      <Text style={styles.youText} maxFontSizeMultiplier={1}>You</Text>
    </View>
  );
}

/** One VoiceOver label for a row or champion: "3rd, marios_10, you, Score 340, 4 runs, best 120". */
export function rowLabel(row: BoardRow, own: boolean) {
  return `${ordinal(row.place)}, ${row.username ?? ''}${own ? ', you' : ''}, Score ${num(row.score)}, ${runsWords(row.sessions, row.best_session).replace(' ·', ',')}`;
}

/** A Board row, places 2 to 10. Not pressable, so flat. The player's own row has the white edge and the YOU tag. */
export function BoardRowCard({ row, own }: { row: BoardRow; own: boolean }) {
  const name = row.username ?? '';
  return (
    <View accessible accessibilityLabel={rowLabel(row, own)} style={[styles.row, own && styles.own]}>
      <InnerLine radius={7} />
      <Text style={[type.keyL, styles.place]} maxFontSizeMultiplier={1.3}>{row.place}</Text>
      <LetterDisc name={name} size={34} />
      <View style={styles.column}>
        <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          {name}
        </Text>
        <View style={styles.small}>
          {own ? <YouTag /> : null}
          <Text style={styles.runs} numberOfLines={1} maxFontSizeMultiplier={1.3}>
            {runsWords(row.sessions, row.best_session)}
          </Text>
        </View>
      </View>
      <Text style={[type.numeralS, styles.score]} maxFontSizeMultiplier={1.3}>{num(row.score)}</Text>
    </View>
  );
}

export const ROW_HEIGHT = 52;
export const ROW_GAP = 6;

const styles = StyleSheet.create({
  you: { height: 16, paddingHorizontal: 6, borderRadius: radius.pill, backgroundColor: colors.white, justifyContent: 'center' },
  youText: { ...type.label, lineHeight: 16, color: colors.night },
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 8,
    paddingRight: 12,
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.line.card,
    backgroundColor: colors.plate,
  },
  own: { borderColor: colors.white, backgroundImage: gradients.power },
  place: { width: 30, textAlign: 'center', paddingRight: 2 },
  column: { flex: 1, minWidth: 0, gap: 1 },
  name: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 20, color: colors.white },
  small: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  runs: { ...type.note, color: colors.mist, flexShrink: 1 },
  score: { color: colors.violet.main, paddingRight: 3, minWidth: 44, textAlign: 'right' },
});
