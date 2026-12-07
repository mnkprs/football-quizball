import { css, cubicBezier, useReducedMotion, type CSSAnimationProperties } from 'react-native-reanimated';

import { ledges } from '@/theme';

// DESIGN.md 7, Motion, as Reanimated 4 CSS animations. Spread the result into an Animated.View / Animated.Text style.
// CSS animations ignore Reduce Motion, so every helper checks it: scale, shake and float drop out, entrances
// become a plain fade, numerals crossfade instead of rolling.

type Motion = CSSAnimationProperties | Record<string, never>;

const keyframes = {
  breathe: css.keyframes({ '0%, 100%': { transform: [{ scale: 1 }] }, '50%': { transform: [{ scale: 1.03 }] } }),
  float: css.keyframes({ '0%, 100%': { transform: [{ translateY: 0 }] }, '50%': { transform: [{ translateY: -5 }] } }),
  pop: css.keyframes({
    '0%': { transform: [{ scale: 0.4 }], opacity: 0 },
    '65%': { transform: [{ scale: 1.12 }], opacity: 1 },
    '100%': { transform: [{ scale: 1 }], opacity: 1 },
  }),
  stamp: css.keyframes({
    '0%': { transform: [{ scale: 1.6 }], opacity: 0 },
    '55%': { transform: [{ scale: 0.94 }], opacity: 1 },
    '100%': { transform: [{ scale: 1 }], opacity: 1 },
  }),
  rise: css.keyframes({
    '0%': { transform: [{ translateY: 18 }], opacity: 0 },
    '100%': { transform: [{ translateY: 0 }], opacity: 1 },
  }),
  bump: css.keyframes({
    '0%, 100%': { transform: [{ scale: 1 }] },
    '40%': { transform: [{ scale: 1.08 }] },
  }),
  shake: css.keyframes({
    '0%, 100%': { transform: [{ translateX: 0 }] },
    '20%': { transform: [{ translateX: -9 }] },
    '40%': { transform: [{ translateX: 8 }] },
    '60%': { transform: [{ translateX: -5 }] },
    '80%': { transform: [{ translateX: 3 }] },
  }),
  sweep: css.keyframes({
    '0%': { transform: [{ translateX: -160 }, { rotate: '18deg' }] },
    '55%, 100%': { transform: [{ translateX: 520 }, { rotate: '18deg' }] },
  }),
  fadeIn: css.keyframes({ '0%': { opacity: 0 }, '100%': { opacity: 1 } }),
  fadeOut: css.keyframes({ '0%': { opacity: 1 }, '100%': { opacity: 0 } }),
  rollInFromBelow: css.keyframes({ '0%': { transform: [{ translateY: '100%' }] }, '100%': { transform: [{ translateY: 0 }] } }),
  rollOutUp: css.keyframes({ '0%': { transform: [{ translateY: 0 }] }, '100%': { transform: [{ translateY: '-100%' }] } }),
  rollInFromAbove: css.keyframes({ '0%': { transform: [{ translateY: '-100%' }] }, '100%': { transform: [{ translateY: 0 }] } }),
  rollOutDown: css.keyframes({ '0%': { transform: [{ translateY: 0 }] }, '100%': { transform: [{ translateY: '100%' }] } }),
  burst: css.keyframes({
    '0%': { transform: [{ scale: 0.5 }], opacity: 1 },
    '100%': { transform: [{ scale: 2.2 }], opacity: 0 },
  }),
  fly: css.keyframes({
    '0%': { transform: [{ translateY: 0 }, { rotate: '0deg' }], opacity: 1 },
    '80%': { opacity: 1 },
    '100%': { transform: [{ translateY: -240 }, { rotate: '540deg' }], opacity: 0 },
  }),
  flash: css.keyframes({ '0%, 100%': { opacity: 0 }, '40%': { opacity: 1 } }),
};

const springy = cubicBezier(0.2, 1.6, 0.4, 1);

const once = (
  name: (typeof keyframes)[keyof typeof keyframes],
  duration: number,
  delay: number,
  easing: CSSAnimationProperties['animationTimingFunction'],
): CSSAnimationProperties => ({
  animationName: name,
  animationDuration: duration,
  animationDelay: delay,
  animationTimingFunction: easing,
  animationFillMode: 'both',
});

const loop = (name: (typeof keyframes)[keyof typeof keyframes], duration: number, delay: number): CSSAnimationProperties => ({
  animationName: name,
  animationDuration: duration,
  animationDelay: delay,
  animationTimingFunction: 'ease-in-out',
  animationIterationCount: 'infinite',
});

// One-shot effects that start hidden (give the part opacity 0) and hold their last frame (DESIGN.md 7).
const effect = (
  name: (typeof keyframes)[keyof typeof keyframes],
  duration: number,
  delay: number,
  easing: CSSAnimationProperties['animationTimingFunction'],
): CSSAnimationProperties => ({ ...once(name, duration, delay, easing), animationFillMode: 'forwards' });

const none = {} as Record<string, never>;

/** The press state of every pressable part: down 2, ledge 1. Pass it to the Pressable style when `pressed`. */
export const pressed = { transform: [{ translateY: 2 }], boxShadow: ledges.pressed } as const;

/**
 * The motion vocabulary. Each helper takes the start time in ms (the sequences in DESIGN.md 7) and returns
 * animation props, or a Reduce Motion stand-in.
 */
export function useMotion() {
  const reduced = useReducedMotion();
  const fade = (delay = 0, duration = 300): Motion => once(keyframes.fadeIn, duration, delay, 'ease-out');
  return {
    reduced,
    /** opacity 0 to 1. Kept under Reduce Motion. */
    fade,
    /** Chips, badges, medallions, crest plate, verdict thumbnail. Never a full-width panel. */
    pop: (delay = 0): Motion => (reduced ? fade(delay) : once(keyframes.pop, 500, delay, springy)),
    /** "Correct" title and word, "Daily done". */
    stamp: (delay = 0): Motion => (reduced ? fade(delay) : once(keyframes.stamp, 480, delay, cubicBezier(0.3, 1.4, 0.5, 1))),
    /** Panels, cards, buttons arriving. 300ms where DESIGN.md says so. */
    rise: (delay = 0, duration = 450): Motion => (reduced ? fade(delay, duration) : once(keyframes.rise, duration, delay, 'ease-out')),
    /** Correct tile, green pip; 300ms on the countdown numeral. */
    bump: (delay = 0, duration = 520): Motion => (reduced ? none : once(keyframes.bump, duration, delay, springy)),
    /** Wrong pick, "Wrong" title, lost streak numeral. Once. */
    shake: (delay = 0): Motion => (reduced ? none : once(keyframes.shake, 480, delay, 'ease-in-out')),
    /** The one main action at rest; start it after its entrance. */
    breathe: (delay = 0): Motion => (reduced ? none : loop(keyframes.breathe, 2200, delay)),
    /** One art piece per screen. */
    float: (delay = 0): Motion => (reduced ? none : loop(keyframes.float, 3200, delay)),
    /** The light band across a hero card: looping on Home, once on the Logo Quiz correct hero. */
    sweep: (delay: number, mode: 'loop' | 'once'): Motion =>
      reduced
        ? none
        : mode === 'loop'
          ? loop(keyframes.sweep, 4800, delay)
          : once(keyframes.sweep, 900, delay, 'ease-in-out'),
    /** A ring behind a reward that grows and fades once. The part starts at opacity 0. */
    burst: (delay = 0): Motion => (reduced ? none : effect(keyframes.burst, 800, delay, 'ease-out')),
    /** One confetti sliver flying out (780 to 1250ms). The part starts at opacity 0. */
    fly: (delay: number, duration: number): Motion =>
      reduced ? none : effect(keyframes.fly, duration, delay, cubicBezier(0.1, 0.7, 0.3, 1)),
    /** The full-screen green wash on reward screens, 350ms. The part starts at opacity 0. */
    flash: (delay = 0): Motion => (reduced ? none : effect(keyframes.flash, 350, delay, 'ease-out')),
    /**
     * The two halves of a changing numeral inside a clipping box: `out` for the old value, `in` for the new.
     * Up rolls with a bounce, down without; Reduce Motion crossfades.
     */
    roll: (direction: 'up' | 'down', delay = 0): { out: Motion; in: Motion } => {
      if (reduced) {
        return { out: once(keyframes.fadeOut, 300, delay, 'ease-out'), in: fade(delay) };
      }
      return direction === 'up'
        ? {
            out: once(keyframes.rollOutUp, 550, delay, cubicBezier(0.5, 0, 0.6, 1)),
            in: once(keyframes.rollInFromBelow, 650, delay, cubicBezier(0.2, 1.5, 0.4, 1)),
          }
        : {
            out: once(keyframes.rollOutDown, 550, delay, 'ease-in-out'),
            in: once(keyframes.rollInFromAbove, 550, delay, 'ease-in-out'),
          };
    },
  };
}
