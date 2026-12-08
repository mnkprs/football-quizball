import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated from 'react-native-reanimated';

import type { Clue } from '@/api/powers';
import { clueWords, revealLabel, revealPattern, type Letter } from '@/lib/logo-run';
import { pressed, useMotion } from '@/lib/motion';
import { colors, edge, fonts, gradients, ledges, radius, type } from '@/theme';

import { Glyph } from './glyph';

// DESIGN.md 5.22: three rows in view; the rest of suggestClubs' list scrolls under them.
const MAX_ROWS = 3;
// The label row's pills grow up from its bottom: past this text size a two-line clue would reach the seconds pill.
const CLUE_ROW_SCALE = 1.15;

// The same folding as suggestClubs (src/lib/logo-run.ts): lower case, accents dropped.
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Splits a club name around the typed letters, matched the way suggestClubs matches: [before, match, after]. */
export function splitMatch(club: string, typed: string): [string, string, string] {
  const query = fold(typed).trim();
  let folded = '';
  const at: number[] = []; // index in `club` of each folded character
  for (let i = 0; i < club.length; i++) {
    for (const c of fold(club[i])) {
      folded += c;
      at.push(i);
    }
  }
  const k = query ? folded.indexOf(query) : -1;
  if (k < 0) return [club, '', ''];
  const start = at[k];
  const end = at[k + query.length - 1] + 1;
  return [club.slice(0, start), club.slice(start, end), club.slice(end)];
}

/**
 * DESIGN.md 5.22: the Logo Quiz text field under its "Name this club" label, and the suggestion rows with
 * the typed letters picked out in cyan. Remount it with a `key` per crest (it focuses on mount).
 * `editable` is false while the answer is being checked. `revealed`: Letter Reveal's letters, in a pill beside the label.
 * `clue`: Clue's reply, in a pill that takes the label's place.
 */
export function ClubField({
  value,
  editable,
  suggestions,
  onChangeText,
  onSubmit,
  onPick,
  revealed,
  clue,
}: {
  value: string;
  editable: boolean;
  suggestions: string[];
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  onPick: (club: string) => void;
  revealed?: Letter[];
  clue?: Clue;
}) {
  const [focused, setFocused] = useState(false);
  const motion = useMotion();
  const words = clue ? clueWords(clue) : null;

  return (
    <View style={styles.block}>
      {/* 24 high whatever it holds: a two-line clue grows up from its bottom, so the field never moves. */}
      <View style={styles.labelRow}>
        {words ? (
          <ClueLine words={words} />
        ) : (
          <Text style={styles.label} importantForAccessibility="no" accessibilityElementsHidden>
            Name this club
          </Text>
        )}
        {revealed ? (
          <Animated.View accessible accessibilityLabel={revealLabel(revealed)} style={[styles.reveal, motion.pop()]}>
            <Text style={styles.revealText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={CLUE_ROW_SCALE}>
              {revealPattern(revealed)}
            </Text>
          </Animated.View>
        ) : null}
      </View>
      <TextInput
        style={[styles.field, editable && styles.live, editable && focused && styles.focus]}
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        editable={editable}
        autoFocus
        autoCorrect={false}
        spellCheck={false}
        autoCapitalize="words"
        returnKeyType="send"
        submitBehavior="submit"
        clearButtonMode="while-editing"
        placeholder="Type the club's name"
        placeholderTextColor={colors.dim}
        selectionColor={colors.cyan.main}
        keyboardAppearance="dark"
        accessibilityLabel="Name this club"
        accessibilityHint="Pick a suggestion, or type the full name and press Send."
      />
      {suggestions.length ? (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.rows} style={styles.scroll}>
          {suggestions.map((club) => {
            const [before, match, after] = splitMatch(club, value);
            return (
              <Pressable
                key={club}
                accessibilityRole="button"
                accessibilityLabel={club}
                onPress={() => onPick(club)}
                style={({ pressed: down }) => [styles.row, down && pressed]}>
                <Text style={styles.rowText} numberOfLines={1}>
                  {before}
                  <Text style={styles.match}>{match}</Text>
                  {after}
                </Text>
                <Glyph name="chevron" size={18} color={colors.cyan.main} stroke={3} />
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );
}

/**
 * DESIGN.md 9: the clue, information not a control (no edge, no ledge). One line at 14, shrinking to 12; two lines of
 * 12/14 only when 12 does not fit, which a hidden copy of the text at 12 in the same width tells (it wraps).
 */
function ClueLine({ words }: { words: NonNullable<ReturnType<typeof clueWords>> }) {
  const motion = useMotion();
  const [two, setTwo] = useState(false);
  const text = (
    <>
      {words.lead ? <Text style={styles.clueLead}>{words.lead}</Text> : null}
      {words.text}
    </>
  );
  return (
    <Animated.View accessible accessibilityRole="text" accessibilityLabel={words.label} style={[styles.clue, two && styles.clueTwo, motion.fade()]}>
      <Glyph name="pin" size={14} color={colors.white} />
      <Text
        style={[styles.clueText, two && styles.clueTextTwo]}
        numberOfLines={two ? 2 : 1}
        adjustsFontSizeToFit={!two}
        minimumFontScale={0.857}
        maxFontSizeMultiplier={CLUE_ROW_SCALE}>
        {text}
      </Text>
      {/* shortcut: measures by wrapping at 12 instead of reading truncation from onTextLayout (not checked on a device). */}
      <Text
        style={[styles.clueText, styles.clueTextTwo, styles.clueMeasure]}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        maxFontSizeMultiplier={CLUE_ROW_SCALE}
        onTextLayout={(e) => setTwo(e.nativeEvent.lines.length > 1)}>
        {text}
      </Text>
    </Animated.View>
  );
}

const pillFill = 'rgba(5,9,20,0.78)';

const styles = StyleSheet.create({
  block: { flexShrink: 1 },
  labelRow: { height: 24, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 6, overflow: 'visible' },
  label: {
    ...type.control,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 1,
    paddingVertical: 1,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    overflow: 'hidden',
    backgroundColor: pillFill,
  },
  clue: {
    flexShrink: 1,
    minWidth: 0,
    minHeight: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingLeft: 8,
    paddingRight: 10,
    borderRadius: radius.pill,
    backgroundColor: pillFill,
  },
  clueTwo: { paddingVertical: 1, borderRadius: radius.tile },
  clueText: { ...type.control, fontSize: 14, lineHeight: 20, flexShrink: 1 },
  clueTextTwo: { fontSize: 12, lineHeight: 14 },
  clueLead: { fontFamily: fonts.semiBold, color: colors.mist },
  // The text's own slot: after the 8 padding, the 14 pin and the 5 gap; 10 padding on the right. Never seen.
  clueMeasure: { position: 'absolute', left: 8 + 14 + 5, right: 10, opacity: 0 },
  // DESIGN.md 9: 24 high, 1 white edge, Chip type at 0.22em.
  reveal: {
    height: 24,
    maxWidth: '100%',
    justifyContent: 'center',
    paddingLeft: 12,
    paddingRight: 8,
    borderRadius: radius.pill,
    borderWidth: edge.thin,
    borderColor: colors.power.edge,
    backgroundColor: colors.plate,
  },
  revealText: { ...type.chip, letterSpacing: 19 * 0.22 },
  field: {
    marginTop: 5,
    height: 54,
    paddingHorizontal: 18,
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.line.control,
    backgroundColor: colors.field,
    fontFamily: fonts.bold,
    fontSize: 20,
    color: colors.white,
  },
  live: { borderColor: colors.cyan.main },
  // A solid ring, not a glow (DESIGN.md 3).
  focus: { boxShadow: '0 0 0 3px rgba(45,226,255,0.16)' },
  // Three 44 rows, two 8 gaps and the last ledge; shrinks when the keyboard leaves less room.
  scroll: { marginTop: 8, maxHeight: MAX_ROWS * 44 + (MAX_ROWS - 1) * 8 + 2 },
  // Room for the last row's 2px ledge.
  rows: { gap: 8, paddingBottom: 2 },
  row: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 14,
    borderRadius: radius.control,
    borderWidth: edge.width,
    borderColor: colors.cyan.suggestionEdge,
    backgroundImage: gradients.suggestion,
    boxShadow: ledges.suggestion,
  },
  rowText: { ...type.option, lineHeight: 22, flexShrink: 1 },
  match: { fontFamily: fonts.extraBold, color: colors.cyan.main },
});
