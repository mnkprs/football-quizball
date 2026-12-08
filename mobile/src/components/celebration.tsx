import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { useMotion } from '@/lib/motion';
import { colors, radius } from '@/theme';

// DESIGN.md 7, the reward effects: burst rings, confetti (fly) and the flash. All decorative, all dropped under
// Reduce Motion, all start hidden and hold their last frame.

const confettiColours = [colors.green.main, colors.gold.main, colors.white];

/**
 * 16 to 24 slivers flying out from the centre of the parent, staggered over about 120ms from `delayFrom`.
 * `scale` 0.55 inside a tile.
 */
export function Confetti({
  count,
  delayFrom,
  scale = 1,
  upward = false,
}: {
  count: number;
  delayFrom: number;
  scale?: number;
  /** Fly across the upper half only, for a burst whose lower half would be clipped. */
  upward?: boolean;
}) {
  const motion = useMotion();
  if (motion.reduced) return null;
  return (
    <View style={[styles.centre, { transform: [{ scale }] }]} accessible={false} importantForAccessibility="no-hide-descendants">
      {Array.from({ length: count }, (_, i) => (
        <View
          key={i}
          style={[styles.arm, { transform: [{ rotate: `${upward ? (i * 180) / (count - 1) - 90 : (i * 360) / count}deg` }] }]}>
          <Animated.View
            style={[
              styles.sliver,
              { backgroundColor: confettiColours[i % 3] },
              motion.fly(delayFrom + ((i * 23) % 120), 780 + ((i * 37) % 470)),
            ]}
          />
        </View>
      ))}
    </View>
  );
}

/** A ring centred on its parent that grows from 0.5 to 2.2 and fades, at `at` ms. */
export function BurstRing({ size, colour, edge, at }: { size: number; colour: string; edge: number; at: number }) {
  const motion = useMotion();
  if (motion.reduced) return null;
  return (
    <Animated.View
      style={[
        styles.ring,
        { width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2, borderWidth: edge, borderColor: colour },
        motion.burst(at),
      ]}
    />
  );
}

/** The full-window green wash of a reward screen. Render it last, over the screen. */
export function Flash({ at, colour = 'rgba(46,232,138,0.22)' }: { at: number; colour?: string }) {
  const motion = useMotion();
  if (motion.reduced) return null;
  return <Animated.View style={[styles.flash, { backgroundColor: colour }, motion.flash(at)]} />;
}

const styles = StyleSheet.create({
  centre: { position: 'absolute', left: '50%', top: '50%', width: 0, height: 0, pointerEvents: 'none' },
  arm: { position: 'absolute', left: -3, top: -7 },
  sliver: { width: 6, height: 14, borderRadius: 1, opacity: 0 },
  ring: { position: 'absolute', left: '50%', top: '50%', borderRadius: radius.pill, opacity: 0, pointerEvents: 'none' },
  flash: { ...StyleSheet.absoluteFill, opacity: 0, pointerEvents: 'none' },
});
