import { StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { useMotion } from '@/lib/motion';
import { colors, edge, radius, type } from '@/theme';

import { Glyph } from './glyph';

/**
 * What is known about one Daily question. "answered": answered in an earlier sitting, whose result this
 * device no longer knows (it keeps only today's counts).
 */
export type PipResult = 'correct' | 'wrong' | 'answered';

const spoken = { correct: 'correct', wrong: 'wrong', answered: 'answered' } as const;

/**
 * DESIGN.md 5.19: one Daily pip. `result` once answered; `current` adds the ring (and the number while it
 * is unanswered). The current pip bumps when it turns correct. Decorative: the row carries the label.
 */
export function Pip({ index, result, current = false }: { index: number; result?: PipResult; current?: boolean }) {
  const motion = useMotion();
  const ring = current && styles.ring;
  if (result === 'correct') {
    return (
      <Animated.View style={[styles.pip, styles.correct, ring, current && motion.bump(0)]}>
        <Glyph name="check" size={14} color={colors.green.ink} stroke={4} />
      </Animated.View>
    );
  }
  if (result === 'wrong') {
    return (
      <View style={[styles.pip, styles.wrong, ring]}>
        <Glyph name="cross" size={12} color={colors.red.ink} stroke={4} />
      </View>
    );
  }
  if (result === 'answered') return <View style={[styles.pip, styles.answered, ring]} />;
  if (current) {
    return (
      <View style={[styles.pip, styles.now, styles.ring]}>
        <Text style={styles.number}>{index + 1}</Text>
      </View>
    );
  }
  return <View style={[styles.pip, styles.toCome]} />;
}

/**
 * DESIGN.md 5.19: the Daily progress row on its backing pill, 8 under the top bar. `results[i]` is question
 * i's result, absent until answered; `current` is the question on screen. One VoiceOver element: the label
 * says where the player is, the value reads every pip.
 */
export function Pips({ results, current, total }: { results: (PipResult | undefined)[]; current: number; total: number }) {
  const each = Array.from({ length: total }, (_, i) => {
    const result = results[i];
    return `Question ${i + 1}, ${result ? spoken[result] : i === current ? 'now' : 'to come'}`;
  });
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`Daily progress: question ${current + 1} of ${total}`}
      accessibilityValue={{ text: each.join('. ') }}
      style={styles.row}>
      {each.map((_, i) => (
        <Pip key={i} index={i} result={results[i]} current={i === current} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignSelf: 'center',
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.backing,
  },
  pip: { width: 24, height: 24, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  correct: { backgroundColor: colors.green.main },
  wrong: { backgroundColor: colors.red.main },
  // Not drawn in the design: a solid dim disc, filled (done) against the hollow pips still to come.
  answered: { backgroundColor: colors.dim },
  now: { backgroundColor: colors.white },
  ring: { boxShadow: '0 0 0 3px rgba(255,255,255,0.3)' },
  toCome: { borderWidth: edge.width, borderColor: colors.line.neutral },
  number: { ...type.key, fontSize: 17, lineHeight: 18, color: colors.night },
});
