import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';

import { colors, edge, radius, textShadows, type } from '@/theme';

import { art } from './art';
import { SecondButton } from './button';
import { InnerLine } from './inner-line';

const looks = {
  // Under the player card alone: the Board's failed frame with the cup showing.
  tall: { height: 354, scrim: 'linear-gradient(180deg, rgba(6,16,26,0) 34%, rgba(6,16,26,0.86) 58%, #06101a 74%)' },
  // A Guest's, under the sign-in block: short, so "Try again" stays above the tab bar.
  short: { height: 160, scrim: 'linear-gradient(180deg, rgba(6,16,26,0.5) 0%, rgba(6,16,26,0.86) 30%, #06101a 60%)' },
} as const;

/** "Your numbers did not load." with "Try again", in place of the Score card and the tiles. */
export function ProfileFailedCard({ short, onRetry }: { short: boolean; onRetry: () => void }) {
  const look = looks[short ? 'short' : 'tall'];
  return (
    <View style={[styles.card, { height: look.height }]}>
      <Image source={art.trophy} style={styles.art} contentFit="cover" accessible={false} />
      <View style={[StyleSheet.absoluteFill, { backgroundImage: look.scrim }]} />
      <InnerLine radius={14} inset={1.5} color="rgba(255,255,255,0.14)" />
      <View style={styles.bottom}>
        <Text accessibilityRole="header" style={[type.title, textShadows.hero, styles.title]}>
          Your numbers did not load.
        </Text>
        <View style={styles.retry}>
          <SecondButton label="Try again" onPress={onRetry} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.hero,
    borderWidth: edge.width,
    borderColor: colors.line.neutral,
    backgroundColor: colors.heroGround,
    overflow: 'hidden',
  },
  art: { position: 'absolute', left: 0, right: 0, top: -40, aspectRatio: 1, opacity: 0.35 },
  bottom: { position: 'absolute', left: 16, right: 16, bottom: 17 },
  title: { textAlign: 'center' },
  retry: { marginTop: 14 },
});
