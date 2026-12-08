import { StyleSheet, Text, View } from 'react-native';

import { colors, radius, type } from '@/theme';

/** A section's skewed tag (the Shop, Settings): the athletic lean (DESIGN.md 3), backing so it reads on the crowd. `gap`: its marginTop. */
export function SectionTag({ text, gap }: { text: string; gap: number }) {
  return (
    <View style={[styles.tag, { marginTop: gap }]}>
      <Text accessibilityRole="header" style={type.tag}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tag: {
    alignSelf: 'flex-start',
    marginLeft: 3,
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: radius.tag,
    backgroundColor: colors.backing,
    transform: [{ skewX: '-10deg' }],
  },
});
