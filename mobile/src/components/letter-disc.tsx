import { StyleSheet, Text, View } from 'react-native';

import { colors, edge, gradients, type } from '@/theme';

/**
 * The disc's letter: the name's first letter or digit, uppercased (marios_10 → M, _9ine → 9); a name with neither
 * shows its first character. A letter is any character with a case, so "Ñandú" gives Ñ without a Unicode regex.
 */
export function discLetter(name: string): string {
  const chars = [...name];
  const first = chars.find((c) => /[0-9]/.test(c) || c.toLowerCase() !== c.toUpperCase()) ?? chars[0] ?? '';
  return first.toUpperCase();
}

const looks = {
  34: { ring: edge.width, text: type.key, nudge: 0 },
  44: { ring: edge.width, text: type.keyL, nudge: 0 },
  96: { ring: edge.medallion, text: type.displayXL, nudge: 3 },
} as const;

/**
 * The player's letter disc (no pictures, no colour per player): 34 in the header, Board rows, the compact champion
 * and the place block; 44 on the tall champion; 96 on the Profile. Decorative: the row or button says the name.
 */
export function LetterDisc({ name, size }: { name: string; size: 34 | 44 | 96 }) {
  const look = looks[size];
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.disc, { width: size, height: size, borderRadius: size / 2, borderWidth: look.ring }]}>
      {/* The italic's slant needs room on the right at 96. */}
      <Text style={[look.text, { paddingRight: look.nudge }]}>{discLetter(name)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  disc: {
    borderColor: colors.white,
    backgroundImage: gradients.tile,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
