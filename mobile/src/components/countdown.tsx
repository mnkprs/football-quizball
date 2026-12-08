import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedProps,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Path, Rect } from 'react-native-svg';

import { useMotion } from '@/lib/motion';
import { colors, edge, radius, type } from '@/theme';

const AnimatedPath = Animated.createAnimatedComponent(Path);

const TRACK = 'rgba(5,9,20,0.7)';

/** A rounded square path that starts at the top-left corner and runs clockwise (an SVG Rect's start is not portable). */
function ring(size: number, rx: number, stroke: number) {
  const x = 3;
  const w = size - 2 * x;
  const e = x + w;
  return {
    size,
    w,
    rx,
    stroke,
    perimeter: 4 * (w - 2 * rx) + 2 * Math.PI * rx,
    d:
      `M${x + rx} ${x}H${e - rx}A${rx} ${rx} 0 0 1 ${e} ${x + rx}V${e - rx}A${rx} ${rx} 0 0 1 ${e - rx} ${e}` +
      `H${x + rx}A${rx} ${rx} 0 0 1 ${x} ${e - rx}V${x + rx}A${rx} ${rx} 0 0 1 ${x + rx} ${x}Z`,
  };
}

// DESIGN.md 5.18: Solo clock 88 (rx 16, stroke 5, perimeter 300.5); crest ring 148 (rx 24, stroke 6, perimeter 526.8).
const rings = { clock: ring(88, 16, 5), crest: ring(148, 24, 6) } as const;

/**
 * DESIGN.md 5.18: whole seconds left, counting down from mount, drawn as a ring that drains clockwise.
 * Calls `onDone` once at zero. Remount (with a `key`) to restart.
 * `look`: "clock" is the Solo clock (numeral and SEC on a plate inside the ring); "crest" rings `children`
 * (the 124 crest plate) and hangs a seconds pill 12 below its 148 box.
 * `stopped` freezes the clock and turns it dim once the player has answered; it is one-way (remount to restart).
 * Mounted already stopped (a retried answer after a failed send), it never ran: the clock is left out, its space kept.
 */
export function Countdown({
  seconds,
  onDone,
  stopped = false,
  ...look
}: {
  seconds: number;
  onDone: () => void;
  stopped?: boolean;
} & ({ look?: 'clock' } | { look: 'crest'; children: ReactNode })) {
  const motion = useMotion();
  const [left, setLeft] = useState(seconds);
  const [startedLive] = useState(!stopped);
  const done = useEffectEvent(onDone);
  const progress = useSharedValue(1);

  useEffect(() => {
    if (stopped) return;
    const end = Date.now() + seconds * 1000;
    const id = setInterval(() => {
      const next = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(next);
      if (next === 0) {
        clearInterval(id);
        done();
      }
    }, 250);
    return () => clearInterval(id);
  }, [seconds, stopped]);

  // The drain is kept under Reduce Motion (DESIGN.md 7), so it opts out of Reanimated's system check.
  useEffect(() => {
    if (stopped) {
      cancelAnimation(progress);
      return;
    }
    progress.set(withTiming(0, { duration: seconds * 1000, easing: Easing.linear, reduceMotion: ReduceMotion.Never }));
  }, [seconds, stopped, progress]);

  const g = look.look === 'crest' ? rings.crest : rings.clock;
  const drain = useAnimatedProps(() => ({ strokeDashoffset: g.perimeter * (1 - progress.get()) }));

  const tint = stopped ? colors.dim : left <= 5 ? colors.red.main : colors.cyan.main;
  // The numeral bumps once a second in the last 5 (the key remounts it each second).
  const bump = !stopped && left > 0 && left <= 5 ? motion.bump(0, 300) : null;
  const label = `${stopped ? 'Stopped with ' : ''}${left} of ${seconds} seconds left`;

  const drawn = (
    <Svg width={g.size} height={g.size} style={styles.svg} pointerEvents="none">
      <Rect x={3} y={3} width={g.w} height={g.w} rx={g.rx} fill="none" stroke={TRACK} strokeWidth={g.stroke} />
      {left > 0 ? (
        <AnimatedPath
          d={g.d}
          fill="none"
          stroke={tint}
          strokeWidth={g.stroke}
          strokeLinecap="round"
          strokeDasharray={[g.perimeter, g.perimeter]}
          animatedProps={drain}
        />
      ) : null}
    </Svg>
  );

  if (!startedLive) {
    return look.look === 'crest' ? (
      <View style={styles.crest}>
        <View style={styles.crestSlot}>{look.children}</View>
      </View>
    ) : (
      <View style={styles.clock} />
    );
  }

  if (look.look === 'crest') {
    return (
      <View style={styles.crest}>
        {drawn}
        <View style={styles.crestSlot}>{look.children}</View>
        <View accessible accessibilityRole="timer" accessibilityLabel={label} style={[styles.pill, { borderColor: tint }]}>
          <Animated.Text key={left} style={[type.buttonM, { color: tint }, bump]} maxFontSizeMultiplier={1.3}>
            {left}
          </Animated.Text>
          <Text style={[type.label, styles.pillSec]} maxFontSizeMultiplier={1.3}>sec</Text>
        </View>
      </View>
    );
  }

  return (
    <View accessible accessibilityRole="timer" accessibilityLabel={label} style={styles.clock}>
      {drawn}
      <View style={styles.clockPlate}>
        <Animated.Text key={left} style={[type.numeralL, { color: tint }, bump]} maxFontSizeMultiplier={1.3}>
          {left}
        </Animated.Text>
        <Text style={[type.label, styles.clockSec]} maxFontSizeMultiplier={1.3}>sec</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  svg: { position: 'absolute', top: 0, left: 0 },
  clock: { width: rings.clock.size, height: rings.clock.size },
  clockPlate: {
    position: 'absolute',
    top: 10,
    left: 10,
    right: 10,
    bottom: 10,
    borderRadius: radius.tile,
    backgroundColor: colors.plate,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clockSec: { lineHeight: 12, letterSpacing: 0.88, color: colors.mist },
  crest: { width: rings.crest.size, height: rings.crest.size },
  crestSlot: { position: 'absolute', top: 12, left: 12 },
  pill: {
    position: 'absolute',
    left: 42,
    bottom: -12,
    width: 64,
    height: 30,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    borderRadius: radius.pill,
    borderWidth: edge.width,
    backgroundColor: colors.plate,
  },
  pillSec: { lineHeight: 14, color: colors.mist },
});
