import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { pressed, useMotion } from '@/lib/motion';
import { bevels, colors, edge, glows, gradients, ledges, radius, type } from '@/theme';

import { Confetti } from './celebration';
import { Glyph } from './glyph';

// Dimmed-tile, removed-tile and rest-key colours from DESIGN.md 3 (dim set) and 5.14 that theme.ts does not name.
const dimFill = '#0b101f';
const dimKey = '#1c2438';
const restKey = 'rgba(255,255,255,0.14)';
const removedEdge = 'rgba(255,255,255,0.28)';
const removedKeyLine = '#4a546c';

type Look = 'rest' | 'waiting' | 'removed' | 'dimmed' | 'pickCorrect' | 'pickWrong' | 'shown';

/**
 * DESIGN.md 5.14, States. `mark` replaces the key tag with a disc after the answer.
 * Answered tiles cannot be pressed, so they carry no ledge (owner's rule: a ledge only on what can be pressed).
 */
const looks: Record<
  Look,
  {
    edge: string;
    fill: string;
    ink: string;
    shadow?: string;
    key?: { fill: string; ink: string; line?: string };
    mark?: { glyph: 'check' | 'cross'; size: number; ink: string; fill?: string };
    tag?: { word: string; ink: string; spoken: string };
  }
> = {
  rest: {
    edge: colors.line.tile,
    fill: gradients.tile,
    ink: colors.white,
    shadow: `${ledges.tile}, ${bevels.tile}`,
    key: { fill: restKey, ink: colors.white },
  },
  // Not drawn in the design: the pick stays held down (press position, white edge) until the server answers.
  waiting: {
    edge: colors.white,
    fill: gradients.tile,
    ink: colors.white,
    shadow: `${ledges.pressed}, ${bevels.tile}`,
    key: { fill: restKey, ink: colors.white },
  },
  // Taken away by a 50/50; stays so after the answer. Solid fills are written as gradients because the tile's fill
  // is drawn as a background image.
  removed: {
    edge: removedEdge,
    fill: `linear-gradient(${colors.plate}, ${colors.plate})`,
    ink: colors.dim,
    key: { fill: 'transparent', ink: colors.dim, line: removedKeyLine },
    tag: { word: 'Removed', ink: colors.dim, spoken: ', removed by 50/50' },
  },
  dimmed: { edge: colors.track, fill: `linear-gradient(${dimFill}, ${dimFill})`, ink: colors.dim, key: { fill: dimKey, ink: colors.dim } },
  pickCorrect: {
    edge: colors.green.top,
    fill: gradients.pickCorrect,
    ink: colors.white,
    shadow: `${glows.pickCorrect}, ${bevels.pickCorrect}`,
    mark: { glyph: 'check', size: 18, ink: colors.green.ink, fill: colors.green.top },
    tag: { word: 'Correct', ink: colors.green.tag, spoken: ', your answer, correct' },
  },
  pickWrong: {
    edge: colors.red.main,
    fill: gradients.pickWrong,
    ink: colors.white,
    shadow: bevels.pickWrong,
    mark: { glyph: 'cross', size: 16, ink: colors.red.ink, fill: colors.red.disc },
    tag: { word: 'Wrong', ink: colors.red.tag, spoken: ', your answer, wrong' },
  },
  shown: {
    edge: colors.green.main,
    fill: gradients.shownAnswer,
    ink: colors.white,
    mark: { glyph: 'check', size: 16, ink: colors.green.main },
    tag: { word: 'Correct', ink: colors.green.tagOnDark, spoken: ', correct answer' },
  },
};

function lookOf(option: string, pick: string | null, correct: string | null, removed: string[]): Look {
  if (removed.includes(option)) return 'removed';
  if (correct === null) return option === pick ? 'waiting' : 'rest';
  if (option === correct) return option === pick ? 'pickCorrect' : 'shown';
  return option === pick ? 'pickWrong' : 'dimmed';
}

// DESIGN.md 5.14 heights: before the answer a tile is at least `tall`, after it at least `min`
// (68 in the column: two label lines and the tag word need 64 inside the edge).
const sizes = {
  grid: { across: 2, gap: 10, tall: 112, min: 64 },
  column: { across: 1, gap: 12, tall: 88, min: 68 },
} as const;
const LEDGE = 3;

/**
 * DESIGN.md 5.14: the answers of one question. `grid` is Solo (two across), `column` is Daily (the server sends three).
 * `pick` is the player's choice (null until they choose, or on a timeout); `correct` is the server's answer
 * (null until it arrives); `removed` the options a 50/50 took away, which cannot be pressed. Before the answer the
 * group fills its parent. After it the group takes all the spare height under the verdict panel, so no empty band
 * opens; `minHeight` (not `flexBasis`, which Yoga ignores inside a ScrollView) keeps every tile at `min` or more,
 * and a column that no longer fits scrolls.
 * The group is remounted when the answer arrives (its `key`). React Native keeps a view's cached flex basis across
 * a style change, so tiles restyled in place kept the height their tall content needed and ran under "Next".
 * Only a rest tile can be pressed; every tile is disabled once a pick is made, and all while `disabled`.
 */
export function AnswerTiles({
  layout,
  options,
  pick,
  correct,
  removed = [],
  disabled = false,
  onPick,
}: {
  layout: 'grid' | 'column';
  options: string[];
  pick: string | null;
  correct: string | null;
  removed?: string[];
  disabled?: boolean;
  onPick: (option: string) => void;
}) {
  const answered = correct !== null;
  const { across, gap, tall, min } = sizes[layout];
  const rows: string[][] = [];
  for (let i = 0; i < options.length; i += across) rows.push(options.slice(i, i + across));
  const span = (height: number) => rows.length * height + (rows.length - 1) * gap + LEDGE;
  return (
    <View
      key={answered ? 'answered' : 'open'}
      style={[
        styles.group,
        { gap },
        answered ? { flexGrow: 1, minHeight: span(min) } : [styles.fill, { minHeight: span(tall) }],
      ]}>
      {rows.map((row, r) => (
        // The row holding the correct pick draws above the others, so its glow and confetti are not covered.
        <View key={r} style={[styles.row, { gap }, pick !== null && pick === correct && row.includes(pick) && styles.above]}>
          {row.map((option, c) => {
            const look = lookOf(option, pick, correct, removed);
            return (
              <View key={option} style={[styles.fill, look === 'pickCorrect' && styles.above]}>
                <AnswerTile
                  letter={String.fromCharCode(65 + r * across + c)}
                  label={option}
                  look={look}
                  shape={`${answered ? 'compact' : 'tall'}-${layout}`}
                  confettiScale={layout === 'grid' ? 0.55 : 1}
                  // The scroll view clips just under the last row, so its confetti flies upward only.
                  confettiUp={r === rows.length - 1}
                  disabled={disabled || pick !== null || answered || look === 'removed'}
                  onPress={() => onPick(option)}
                />
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

type Shape = 'tall-grid' | 'tall-column' | 'compact-grid' | 'compact-column';

function AnswerTile({
  letter,
  label,
  look,
  shape,
  confettiScale,
  confettiUp,
  disabled,
  onPress,
}: {
  letter: string;
  label: string;
  look: Look;
  shape: Shape;
  confettiScale: number;
  confettiUp: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const motion = useMotion();
  const l = looks[look];
  // DESIGN.md 7: the correct pick bumps at once, the shown answer at 300 (loss sequence), a wrong pick shakes.
  const arrival =
    look === 'pickCorrect' ? motion.bump(0) : look === 'shown' ? motion.bump(300) : look === 'pickWrong' ? motion.shake(0) : {};
  const labelType = shape === 'compact-grid' ? type.option : shape === 'compact-column' ? type.optionM : type.optionL;
  const spoken = l.tag?.spoken ?? '';

  return (
    <Animated.View style={[styles.fill, arrival]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${letter}, ${label}${spoken}`}
        accessibilityState={{ disabled, selected: look === 'waiting' || look === 'pickCorrect' || look === 'pickWrong', busy: look === 'waiting' }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed: down }) => [
          styles.tile,
          styles[shape],
          { borderColor: l.edge, backgroundImage: l.fill, boxShadow: l.shadow },
          look === 'waiting' && styles.held,
          look === 'removed' && styles.removed,
          down && pressed,
          down && { boxShadow: `${ledges.pressed}, ${bevels.tile}` },
        ]}>
        {l.mark ? (
          <View
            style={[
              styles.disc,
              l.mark.fill ? { backgroundColor: l.mark.fill } : { borderWidth: edge.width, borderColor: l.mark.ink },
            ]}>
            <Glyph name={l.mark.glyph} size={l.mark.size} color={l.mark.ink} />
          </View>
        ) : (
          <View
            style={[
              styles.key,
              { backgroundColor: l.key?.fill },
              l.key?.line && { borderWidth: edge.width, borderColor: l.key.line },
            ]}>
            <Text style={[type.key, { color: l.key?.ink }]} maxFontSizeMultiplier={1}>{letter}</Text>
          </View>
        )}
        <View style={shape === 'tall-column' ? styles.labelCentred : styles.labelBlock}>
          {/* Long names step down towards 17/21 (DESIGN.md 5.14) instead of clipping. */}
          <Text
            style={[labelType, { color: l.ink }, shape === 'tall-column' && styles.centred, look === 'removed' && styles.struck]}
            numberOfLines={shape.startsWith('tall') ? 3 : 2}
            adjustsFontSizeToFit
            minimumFontScale={17 / 22}>
            {label}
          </Text>
          {l.tag ? <Text style={[styles.tag, { color: l.tag.ink }]}>{l.tag.word}</Text> : null}
        </View>
        {/* DESIGN.md 7: a small burst from the tile centre, from 120 (0.55 in the Solo grid). */}
        {look === 'pickCorrect' ? <Confetti count={16} delayFrom={120} scale={confettiScale} upward={confettiUp} /> : null}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // paddingBottom: the last row's ledge sits inside the space the group fills.
  group: { paddingBottom: LEDGE },
  row: { flex: 1, flexDirection: 'row' },
  fill: { flex: 1 },
  above: { zIndex: 1 },
  tile: { flex: 1, borderWidth: edge.width, borderRadius: radius.tile },
  'tall-grid': { paddingTop: 14, paddingHorizontal: 14, paddingBottom: 16, justifyContent: 'space-between', alignItems: 'flex-start' },
  'tall-column': { paddingHorizontal: 14, justifyContent: 'center', alignItems: 'center', gap: 8 },
  'compact-grid': { paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 10 },
  'compact-column': { paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  held: { transform: [{ translateY: 2 }] },
  // No ledge, so drawn 3 lower (DESIGN.md 3).
  removed: { borderStyle: 'dashed', transform: [{ translateY: 3 }] },
  struck: { textDecorationLine: 'line-through' },
  key: {
    width: 30,
    height: 30,
    borderRadius: radius.tag,
    alignItems: 'center',
    justifyContent: 'center',
    transform: [{ skewX: '-10deg' }],
  },
  disc: { width: 30, height: 30, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  labelBlock: { flexShrink: 1 },
  labelCentred: { alignSelf: 'stretch', alignItems: 'center' },
  centred: { textAlign: 'center' },
  tag: { ...type.label, lineHeight: 14, marginTop: 2 },
});
