import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { useMotion } from '@/lib/motion';
import { colors, edge, gradients, radius, type } from '@/theme';

import { art } from './art';
import { ChangeChip } from './change-chip';
import { Glyph } from './glyph';

const looks = {
  correct: {
    edge: colors.green.main,
    fill: gradients.correctPanel,
    text: colors.body,
    art: art.correct,
    artAt: { left: -58, top: -10 },
    glyph: { name: 'check', size: 22 },
  },
  wrong: {
    edge: colors.red.main,
    fill: gradients.wrongPanel,
    text: colors.red.panelText,
    art: art.wrong,
    artAt: { left: -47, top: -4 },
    glyph: { name: 'cross', size: 20 },
  },
} as const;

// DESIGN.md 7 start times (ms). Wrong and "Time's up" arrive later and without pop or stamp: the loss is a wince.
const timing = {
  solo: { correct: { panel: 200, length: 450, thumb: 260, word: 280, chip: 450 }, wrong: { panel: 300, length: 450, chip: 550 } },
  daily: { correct: { panel: 120, length: 300, thumb: 180, word: 200, chip: 450 }, wrong: { panel: 300, length: 450, chip: 550 } },
} as const;

/**
 * DESIGN.md 5.15: the verdict after a multiple-choice answer (Solo, Daily). "timeout" is drawn as wrong with
 * the word "Time's up". `change` is the Solo Score chip ("+5 Score" up, "-2 Score" down); `extra` a short line
 * under it (copy is the screen's); `explanation` the server's text. Read-only: the screen announces the verdict
 * and keeps it in an always-mounted region, so this panel is plain text to VoiceOver.
 */
export function VerdictPanel({
  mode,
  verdict,
  change,
  extra,
  explanation,
}: {
  mode: 'solo' | 'daily';
  verdict: 'correct' | 'wrong' | 'timeout';
  change?: { label: string; kind: 'up' | 'down' };
  extra?: string;
  explanation?: string;
}) {
  const motion = useMotion();
  const right = verdict === 'correct';
  const look = looks[right ? 'correct' : 'wrong'];
  const t = timing[mode];
  const word = right ? 'Correct' : verdict === 'timeout' ? "Time's up" : 'Wrong';

  return (
    <Animated.View
      style={[
        styles.panel,
        { borderColor: look.edge, backgroundImage: look.fill },
        right ? motion.rise(t.correct.panel, t.correct.length) : motion.rise(t.wrong.panel, t.wrong.length),
      ]}>
      <View style={styles.head}>
        <Animated.View style={[styles.thumb, { borderColor: look.edge }, right && motion.pop(t.correct.thumb)]}>
          <Image source={look.art} style={[styles.art, look.artAt]} accessible={false} />
        </Animated.View>
        <View style={styles.column}>
          <Animated.View style={[styles.word, right && motion.stamp(t.correct.word)]}>
            <Glyph name={look.glyph.name} size={look.glyph.size} color={look.edge} />
            <Text style={[styles.wordText, { color: look.edge }]} maxFontSizeMultiplier={1.3}>{word}</Text>
          </Animated.View>
          {change ? <ChangeChip label={change.label} kind={change.kind} popAt={right ? t.correct.chip : t.wrong.chip} /> : null}
          {extra ? <Text style={[type.sub, { color: look.text }]}>{extra}</Text> : null}
        </View>
      </View>
      {explanation ? <Text style={[type.body, styles.explanation, { color: look.text }]}>{explanation}</Text> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 12, borderRadius: radius.button, borderWidth: edge.width },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  thumb: {
    width: 64,
    height: 64,
    borderRadius: radius.control,
    borderWidth: edge.width,
    backgroundColor: colors.plate,
    overflow: 'hidden',
  },
  art: { position: 'absolute', width: 120, height: 120 },
  column: { flexShrink: 1, alignItems: 'flex-start', gap: 4 },
  word: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  wordText: { ...type.numeralM, lineHeight: 30 },
  explanation: { marginTop: 10 },
});
