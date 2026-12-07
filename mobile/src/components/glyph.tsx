import Svg, { Circle, Path } from 'react-native-svg';

// DESIGN.md 10: the design's stroke glyphs, 24 viewBox, round caps; stroke is in viewBox units like the screens' SVGs.
const paths = {
  cross: { d: 'M6 6l12 12M18 6L6 18', stroke: 3.6 },
  check: { d: 'M5 12.5l4.5 4.5L19 7.5', stroke: 3.6 },
  arrow: { d: 'M5 12h13M13 6l6 6-6 6', stroke: 3.4 },
  chevron: { d: 'M9 5l7 7-7 7', stroke: 3.4 },
  play: { d: 'M7 4.5v15l12.5-7.5z', stroke: 0 },
  plus: { d: 'M12 5v14M5 12h14', stroke: 4.5 },
  /** Settings' Back control. */
  back: { d: 'M15 5l-7 7 7 7', stroke: 3.4 },
  /** 50/50: a ring with its left half filled. */
  half: { d: 'M12 3.5a8.5 8.5 0 0 0 0 17z', stroke: 2.2, circle: { cy: 12, r: 8.5 } },
  /** Clue: a solid map pin with a round hole (evenodd), so what is behind it shows through. */
  pin: {
    d: 'M12 2.2c-4.2 0-7.6 3.3-7.6 7.5 0 5.5 7.6 12.1 7.6 12.1s7.6-6.6 7.6-12.1c0-4.2-3.4-7.5-7.6-7.5zM12 6.8a2.9 2.9 0 1 1 0 5.8 2.9 2.9 0 0 1 0-5.8z',
    stroke: 0,
  },
  cog: {
    d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
    stroke: 2,
    circle: { cy: 12, r: 3 },
  },
  /** The Board's reset chip (2.6 at 14). */
  clock: { d: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2', stroke: 2.2 },
  /** End mark of a row that leaves the app: a web page, Mail or iOS Settings. */
  outside: {
    d: 'M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10',
    stroke: 2.6,
  },
  /** The Profile's change-name control. */
  pencil: { d: 'M4.5 19.5l1-4.5L15.8 4.7a2.1 2.1 0 0 1 3 3L8.5 18zM13.8 6.7l3 3', stroke: 2.2 },
  /** Delete account. */
  trash: { d: 'M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5', stroke: 2.2 },
  /** Streak Freeze: the Profile's Daily Streak tile note, Home's held marker, the Shop's Streak Freeze card (stroke 1.9 at 40). */
  snowflake: {
    d: 'M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.6 3.9L12 6.3l2.4-2.4M17.8 5.9l-.9 3.25 3.3.85M20.2 14l-3.3.85.9 3.25M14.4 20.1L12 17.7l-2.4 2.4M6.2 18.1l.9-3.25-3.3-.85M3.8 10l3.3-.85-.9-3.25',
    stroke: 2.2,
  },
  /** The Shop's Guest line. */
  person: { d: 'M4 21c1-4.4 4.3-6.5 8-6.5s7 2.1 8 6.5', stroke: 2.2, circle: { cy: 8, r: 4 } },
} as const;

export type GlyphName = keyof typeof paths;

/**
 * A utility glyph (not art). Always decorative: the part it sits in carries the label.
 * `stroke` overrides the default width: 3 on End run and the suggestion chevron, 4 on badges, pips and the stat check,
 * 4.5 on the Power token badges, 3 on the list row chevron, 2.6 on the 14 clock.
 */
export function Glyph({ name, size, color, stroke }: { name: GlyphName; size: number; color: string; stroke?: number }) {
  const p = paths[name];
  const filled = name === 'play' || name === 'half' || name === 'pin';
  const ring = 'circle' in p ? p.circle : null;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false} importantForAccessibility="no" pointerEvents="none">
      {ring ? <Circle cx={12} cy={ring.cy} r={ring.r} fill="none" stroke={color} strokeWidth={stroke ?? p.stroke} /> : null}
      <Path
        d={p.d}
        fill={filled ? color : 'none'}
        fillRule={name === 'pin' ? 'evenodd' : undefined}
        stroke={filled ? 'none' : color}
        strokeWidth={stroke ?? p.stroke}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
