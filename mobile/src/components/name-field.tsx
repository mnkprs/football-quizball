import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { NAME_HINT } from '@/lib/board';
import { colors, edge, fonts, radius, type } from '@/theme';

import { ErrorLine } from './sign-in-block';

/**
 * The name screen's field (ClubField family): the label pill, the field, and a fixed 24-high slot under it that holds
 * the hint or, in its place, the error line, so nothing moves when an error arrives. Focused on mount (the keyboard is
 * up). Heights are minimums so the largest text sizes grow the parts instead of spilling over the next one.
 * `label` false hides the pill but keeps its row (changing the name of a player who is not on the Board).
 * `error`: the words to show in red; `busy`: the resting look and no caret. It stays editable (the screen ignores
 * edits while busy): on iOS a non-editable field gives up the keyboard, which would drop the action card.
 */
export function NameField({
  value,
  onChangeText,
  onSubmit,
  error,
  busy,
  label,
}: {
  value: string;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  error: string | null;
  busy: boolean;
  label: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const live = focused && !busy;
  return (
    <View>
      <View style={styles.labelRow}>
        {label ? (
          <Text style={styles.label} importantForAccessibility="no" accessibilityElementsHidden>
            Your name on the Board
          </Text>
        ) : null}
      </View>
      <TextInput
        style={[styles.field, error ? styles.error : live && styles.live]}
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        caretHidden={busy}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        maxLength={20}
        returnKeyType="done"
        submitBehavior="submit"
        placeholder="Type a name"
        placeholderTextColor={colors.dim}
        selectionColor={error ? colors.red.main : colors.cyan.main}
        keyboardAppearance="dark"
        accessibilityLabel={label ? 'Your name on the Board' : 'Your name'}
        accessibilityHint={error ? undefined : NAME_HINT}
      />
      <View style={styles.slot}>
        {error ? (
          <View style={[styles.pill, styles.errorPill]}>
            <ErrorLine text={error} />
          </View>
        ) : (
          <View style={styles.pill}>
            <Text style={styles.hint} importantForAccessibility="no" accessibilityElementsHidden>
              {NAME_HINT}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  labelRow: { minHeight: 24, flexDirection: 'row', alignItems: 'flex-end' },
  label: {
    ...type.control,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 1,
    paddingVertical: 1,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    overflow: 'hidden',
    backgroundColor: colors.backingNote,
  },
  field: {
    marginTop: 5,
    minHeight: 54,
    paddingHorizontal: 18,
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.line.control,
    backgroundColor: colors.field,
    fontFamily: fonts.bold,
    fontSize: 20,
    color: colors.white,
  },
  // Solid rings, not glows (DESIGN.md 3).
  live: { borderColor: colors.cyan.main, boxShadow: '0 0 0 3px rgba(45,226,255,0.16)' },
  error: { borderColor: colors.red.main, boxShadow: '0 0 0 3px rgba(255,90,110,0.16)' },
  slot: { marginTop: 8, minHeight: 24, flexDirection: 'row', alignItems: 'flex-start' },
  pill: { paddingVertical: 2, paddingHorizontal: 10, borderRadius: radius.pill, backgroundColor: colors.backingNote },
  errorPill: { paddingLeft: 3 },
  hint: { fontFamily: fonts.semiBold, fontSize: 13, lineHeight: 18, color: colors.mist },
});
