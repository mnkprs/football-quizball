import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { useMotion } from '@/lib/motion';
import { colors, edge, radius } from '@/theme';

import { art } from './art';
import { InnerLine } from './inner-line';

const variants = {
  daily: {
    minHeight: 264,
    art: art.modeDaily,
    artStyle: { left: 0, top: -70, width: '100%', aspectRatio: 1 },
    scrim: 'linear-gradient(180deg, rgba(5,9,20,0) 0%, rgba(5,9,20,0.15) 30%, rgba(5,9,20,0.82) 52%, rgba(5,9,20,0.92) 100%)',
    band: 'linear-gradient(90deg, rgba(255,255,255,0), rgba(255,255,255,0.2), rgba(255,255,255,0))',
    sweep: { delay: 800, mode: 'loop' },
  },
  correct: {
    minHeight: 360,
    art: art.correct,
    artStyle: { left: -64, top: -85, width: 520, height: 520 },
    scrim: 'linear-gradient(180deg, rgba(5,9,20,0) 0%, rgba(5,9,20,0.1) 58%, rgba(5,9,20,0.82) 78%, rgba(5,9,20,0.92) 100%)',
    band: 'linear-gradient(90deg, rgba(255,255,255,0), rgba(255,255,255,0.3), rgba(255,255,255,0))',
    sweep: { delay: 300, mode: 'once' },
  },
} as const;

/**
 * DESIGN.md 5.9: the flat card with mode art under a scrim, a light sweep, and an inner line on top.
 * "daily" is Home's Daily hero, "correct" the Logo Quiz correct hero. It grows to fill spare height
 * (min 264 / 360). Not pressable: `children` (title, sub line, button, crest) are laid out by the screen
 * over the whole card; give the title `accessibilityRole="header"`. `giveUp` lowers the minimum by the height
 * of a part shown above it, so nothing below moves (Home's notice strip, DESIGN.md 6).
 */
export function HeroCard({
  variant,
  giveUp = 0,
  children,
}: {
  variant: keyof typeof variants;
  giveUp?: number;
  children: ReactNode;
}) {
  const motion = useMotion();
  const v = variants[variant];
  return (
    <View style={[styles.card, { minHeight: v.minHeight - giveUp }]}>
      <Image source={v.art} style={[styles.art, v.artStyle]} contentFit="fill" accessible={false} />
      <View style={[StyleSheet.absoluteFill, { backgroundImage: v.scrim }]} />
      {motion.reduced ? null : (
        <Animated.View style={[styles.band, { backgroundImage: v.band }, motion.sweep(v.sweep.delay, v.sweep.mode)]} />
      )}
      <View style={styles.content}>{children}</View>
      <InnerLine radius={radius.card} inset={0} color="rgba(255,255,255,0.14)" />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexGrow: 1,
    borderRadius: radius.hero,
    borderWidth: edge.width,
    borderColor: 'rgba(46,232,138,0.75)',
    backgroundColor: colors.heroGround,
    overflow: 'hidden',
  },
  art: { position: 'absolute' },
  band: { position: 'absolute', top: -60, left: 0, width: 70, height: 400, transform: [{ translateX: -160 }, { rotate: '18deg' }] },
  content: { flex: 1 },
});
