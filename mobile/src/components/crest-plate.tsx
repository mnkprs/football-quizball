import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { useMotion } from '@/lib/motion';
import { colors, edge, radius } from '@/theme';

import { Glyph } from './glyph';

// DESIGN.md 5.13: the plate's size, padding, ring and badge follow the state.
const looks = {
  question: { size: 124, pad: 14, ring: null, badge: null },
  correct: {
    size: 176,
    pad: 18,
    ring: colors.green.main,
    badge: { right: -12, bottom: -12, fill: colors.green.main, glyph: 'check', glyphSize: 22, ink: colors.green.ink },
  },
  wrong: {
    size: 132,
    pad: 15,
    ring: colors.red.main,
    badge: { right: -14, bottom: -8, fill: colors.red.main, glyph: 'cross', glyphSize: 20, ink: colors.red.ink },
  },
} as const;

/**
 * DESIGN.md 5.13: a crest from the API on its white rounded plate, never a circle, never dark.
 * "question" is the 124 plate inside the Logo Quiz countdown ring; "correct" (176, on the hero card) and
 * "wrong" (132) add the green or red ring and the badge, which pops at `badgeAt` ms.
 * `club` names the crest once answered.
 */
export function CrestPlate(
  props: { uri: string; state: 'question' } | { uri: string; state: 'correct' | 'wrong'; club: string; badgeAt?: number },
) {
  const motion = useMotion();
  const { size, pad, ring, badge } = looks[props.state];
  const label = props.state === 'question' ? 'Club crest to name, partly hidden' : `${props.club} crest`;

  return (
    <View style={{ width: size, height: size }}>
      <View
        style={[
          styles.plate,
          { width: size, height: size, padding: pad },
          ring ? { boxShadow: `0 0 0 3px ${ring}` } : null,
        ]}>
        <Image
          source={{ uri: props.uri }}
          style={styles.crest}
          contentFit="contain"
          transition={150}
          accessible
          accessibilityRole="image"
          accessibilityLabel={label}
        />
      </View>
      {badge && props.state !== 'question' ? (
        <Animated.View
          style={[styles.badge, { right: badge.right, bottom: badge.bottom, backgroundColor: badge.fill }, motion.pop(props.badgeAt)]}>
          <Glyph name={badge.glyph} size={badge.glyphSize} color={badge.ink} stroke={4} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  plate: { borderRadius: radius.hero, backgroundColor: colors.white },
  crest: { flex: 1 },
  badge: {
    position: 'absolute',
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: edge.medallion,
    borderColor: colors.night,
  },
});
