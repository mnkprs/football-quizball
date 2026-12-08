import { Image } from 'expo-image';
import { StyleSheet } from 'react-native';
import Animated from 'react-native-reanimated';

import { useMotion } from '@/lib/motion';
import { colors, edge, radius } from '@/theme';

import { art } from './art';

/**
 * DESIGN.md 5.11: the trophy disc of a finished run or set, popping in at `popAt` ms. Decorative.
 * On a result screen it docks on the headline card: render it first, the card with `marginTop: -48`.
 */
export function Medallion({ size = 96, popAt = 0 }: { size?: 96 | 72; popAt?: number }) {
  const motion = useMotion();
  return (
    <Animated.View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.disc, { width: size, height: size }, motion.pop(popAt)]}>
      <Image source={art.trophy} style={StyleSheet.absoluteFill} contentFit="cover" />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  disc: {
    zIndex: 1,
    alignSelf: 'center',
    borderRadius: radius.pill,
    borderWidth: edge.medallion,
    borderColor: colors.gold.main,
    backgroundColor: colors.plate,
    overflow: 'hidden',
  },
});
