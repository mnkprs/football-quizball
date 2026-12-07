import { StyleSheet, Text, View } from 'react-native';

import { colors, radius, textShadows, type } from '@/theme';

import { Glyph } from './glyph';

const verdicts = {
  correct: { word: 'Correct', disc: colors.green.main, glyph: 'check', glyphSize: 24, glyphColor: colors.green.ink, ink: colors.green.main, shadow: colors.green.ink },
  wrong: { word: 'Wrong', disc: colors.red.main, glyph: 'cross', glyphSize: 22, glyphColor: colors.red.ink, ink: colors.white, shadow: colors.red.titleShadow },
} as const;

/**
 * DESIGN.md 5.12: the one centred line in the floodlight row, 52 high, 8 under the top bar.
 * With `verdict` it is the Logo Quiz "Correct" / "Wrong" tag (`word` replaces the word, e.g. the app's "Time's up");
 * with `text`, a result or page title.
 * Announcing the verdict stays with the screen.
 */
export function FloodlightTitle(props: { verdict: 'correct' | 'wrong'; word?: string } | { text: string }) {
  if ('text' in props) {
    const long = props.text.length > 8;
    return (
      <View style={styles.row}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={[long ? type.displayLLong : type.displayL, textShadows.floodlight('#000000')]}>
          {props.text}
        </Text>
      </View>
    );
  }
  const v = verdicts[props.verdict];
  return (
    <View style={styles.row}>
      <View style={styles.tag}>
        <View style={[styles.disc, { backgroundColor: v.disc }]}>
          <Glyph name={v.glyph} size={v.glyphSize} color={v.glyphColor} />
        </View>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          adjustsFontSizeToFit
          style={[type.displayL, styles.word, { color: v.ink }, textShadows.floodlight(v.shadow)]}>
          {props.word ?? v.word}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { height: 52, alignItems: 'center', justifyContent: 'center' },
  tag: {
    maxWidth: 254,
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 12,
    paddingRight: 14,
    borderRadius: radius.control,
    backgroundColor: colors.backing,
  },
  word: { flexShrink: 1 },
  disc: { width: 40, height: 40, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
});
