import { Image } from 'expo-image';
import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colors, edge, gradients, radius, type } from '@/theme';

import { art } from './art';

/**
 * DESIGN.md 5.8: the question. "solo" has a violet edge and up to two `chips` (InfoChip) straddling its top
 * edge; "daily" has the Daily art band and no chips. A question that runs to four lines steps down to 18/24.
 */
export function QuestionCard({ variant, question, chips }: { variant: 'solo' | 'daily'; question: string; chips?: ReactNode }) {
  const [smallFor, setSmallFor] = useState<string | null>(null);
  const small = smallFor === question;
  const text = (
    <Text
      accessibilityRole="header"
      style={[type.question, small && styles.small]}
      onTextLayout={(e) => !small && e.nativeEvent.lines.length >= 4 && setSmallFor(question)}>
      {question}
    </Text>
  );

  if (variant === 'daily') {
    return (
      <View style={[styles.card, styles.daily]}>
        <View style={styles.band}>
          <Image source={art.modeDaily} style={styles.bandArt} contentFit="fill" accessible={false} />
          <View style={styles.bandFade} />
        </View>
        <View style={styles.dailyText}>{text}</View>
      </View>
    );
  }
  return (
    <View style={[styles.card, styles.solo]}>
      {chips ? <View style={styles.chips}>{chips}</View> : null}
      {text}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card, borderWidth: edge.width },
  solo: {
    paddingTop: 22,
    paddingHorizontal: 16,
    paddingBottom: 14,
    borderColor: colors.violet.main,
    backgroundImage: gradients.card,
  },
  chips: { position: 'absolute', left: 0, right: 0, top: -13, flexDirection: 'row', justifyContent: 'center', gap: 8 },
  daily: {
    minHeight: 150,
    borderColor: colors.line.tile,
    // DESIGN.md 10: a pixel stop; 48% of 150 if it misbehaves on device.
    backgroundImage: 'linear-gradient(180deg, #121a33 72px, #0a1024)',
  },
  band: {
    height: 72,
    borderTopLeftRadius: radius.button,
    borderTopRightRadius: radius.button,
    overflow: 'hidden',
  },
  bandArt: { position: 'absolute', left: 0, top: -80, width: '100%', aspectRatio: 1 },
  bandFade: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 36,
    backgroundImage: 'linear-gradient(180deg, rgba(18,26,51,0), #121a33)',
  },
  dailyText: { paddingTop: 8, paddingHorizontal: 16, paddingBottom: 15 },
  small: { fontSize: 18, lineHeight: 24 },
});
