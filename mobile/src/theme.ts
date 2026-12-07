import type { TextStyle } from 'react-native';

// Tokens from DESIGN.md (Night Match, older skin). Change DESIGN.md first; the publish-final screens win over both.

/** DESIGN.md 3, Colour. Each colour has one job. */
export const colors = {
  night: '#050914',
  plate: '#070b17',
  control: '#0a1022',
  second: '#1b2238',
  field: '#0a1124',
  tileArtFade: '#0b1226',
  heroGround: '#06101a',
  backing: 'rgba(5,9,20,0.72)',
  /** Small text straight on the crowd: notes under a list row, the name field's label and hint pills, the version. */
  backingNote: 'rgba(5,9,20,0.78)',
  ledge: '#02040a',
  /** Board and Profile while loading: parts at their real size, plate fill, this edge, flat bars (no shimmer). */
  skeleton: { edge: 'rgba(255,255,255,0.12)', bar: '#1c2438', barSoft: '#161d30' },
  /** Google's light sign-in button (its four-colour G is never recoloured). */
  google: { edge: '#747775', ink: '#1f1f1f' },

  white: '#ffffff',
  body: '#e6ecf7',
  mist: '#c9d3ea',
  dim: '#8a94ab',
  track: '#232b40',
  /** The dim set: a dimmed tile, and a short control (an offer the balance does not cover). Its text is `dim`. */
  dimSet: { line: '#232b40', fill: '#0b101f', key: '#1c2438', removedKey: '#4a546c' },
  /** The Home notice strip under the Daily Streak plate (DESIGN.md 5.30). */
  notice: { fill: '#0d1222', edge: '#ff8a1f', lead: '#ffd2a8', text: '#e6ecf7' },
  /** A pack's price slot while the App Store prices load (DESIGN.md 5.25); its bar is `line.hairline`. */
  placeholder: { line: 'rgba(255,255,255,0.12)', fill: 'rgba(255,255,255,0.04)' },

  /** Edges by part: `rgba(255,255,255,X)`. */
  line: {
    tile: 'rgba(255,255,255,0.3)',
    control: 'rgba(255,255,255,0.32)',
    neutral: 'rgba(255,255,255,0.45)',
    card: 'rgba(255,255,255,0.18)',
    divider: 'rgba(255,255,255,0.1)',
    hairline: 'rgba(255,255,255,0.16)',
    inner: 'rgba(255,255,255,0.08)',
  },

  /** Go and correct. */
  green: {
    main: '#2ee88a',
    top: '#6af7b0',
    bottom: '#22d47a',
    ledge: '#0d7a44',
    ink: '#04210f',
    deepLedge: '#063d22',
    tag: '#d7ffe9',
    tagOnDark: '#7df5b4',
  },
  /** Wrong and loss. */
  red: { main: '#ff5a6e', disc: '#ff8a9a', ink: '#2a0008', deepLedge: '#3a0710', titleShadow: '#b3243a', tag: '#ffd9de', panelText: '#f0e4e7' },
  /** Run Streak, Daily Streak. */
  orange: { main: '#ff8a1f', ledge: '#8a3f00', ink: '#1d0b00', label: '#ffd2a8' },
  /** Stepover Points. */
  gold: { main: '#ffcc33', ink: '#231800', label: '#ffe9a8', rim: '#b47a00', shine: 'rgba(255,255,255,0.55)' },
  /** The timer and the live text field only. */
  cyan: { main: '#2de2ff', suggestionEdge: 'rgba(45,226,255,0.5)', ledge: '#0b3a4a' },
  /** Score. */
  violet: { main: '#b98cff', ledge: '#4a2a86', ink: '#1a0b3a', label: '#ddc9ff' },
  /** Powers (DESIGN.md 9): white, a tool, not a score. */
  power: { edge: 'rgba(255,255,255,0.7)', onFill: '#2a3560', emptyEdge: 'rgba(255,255,255,0.28)', emptyText: '#aab4cb' },
} as const;

/** The meaning colours that label a number (plates, chips, stat values). */
export type Tone = 'orange' | 'violet' | 'gold';

/** DESIGN.md 3, the fills that are gradients (`backgroundImage` strings). */
export const gradients = {
  card: 'linear-gradient(180deg, #121a33, #0a1024)',
  tile: 'linear-gradient(180deg, #18223f, #0c1226)',
  /** Also the pack price button, the green sheet option and "Get one": with `ledges.main` + `bevels.main`, no glow. */
  mainButton: 'linear-gradient(180deg, #6af7b0, #22d47a)',
  medallionCutout: 'linear-gradient(180deg, #1c2648, #070b17)',
  correctPanel: 'linear-gradient(180deg, #0f3324, #08180f)',
  wrongPanel: 'linear-gradient(180deg, #2a0b12, #16060a)',
  pickCorrect: 'linear-gradient(180deg, #127a46, #0b5a33)',
  pickWrong: 'linear-gradient(180deg, #8a1d2e, #5e1220)',
  shownAnswer: 'linear-gradient(180deg, #0e2a1f, #081a13)',
  suggestion: 'linear-gradient(180deg, #0f1c33, #0a1226)',
  power: 'linear-gradient(180deg, #1c2648, #0d1328)',
  powerEmpty: 'linear-gradient(180deg, #141a30, #0a0f20)',
  /** Bottom fade of a mode tile's art band. */
  tileArtFade: 'linear-gradient(180deg, rgba(11,18,38,0), #0b1226)',
  /** The one full-screen scrim over the stadium. */
  groundScrim: 'linear-gradient(180deg, rgba(5,9,20,0.5) 0%, rgba(5,9,20,0) 13%, rgba(5,9,20,0) 90%, rgba(5,9,20,0.9) 100%)',
} as const;

/** DESIGN.md 3, Ledge and bevel: a ledge means "you can press this". `boxShadow` strings. */
export const ledges = {
  main: '0 3px 0 #0d7a44',
  tile: '0 3px 0 #02040a',
  pickCorrect: '0 3px 0 #063d22',
  pickWrong: '0 3px 0 #3a0710',
  second: '0 3px 0 #05070e',
  logoQuizTile: '0 3px 0 #8a3f00',
  soloTile: '0 3px 0 #4a2a86',
  control: '0 2px 0 #02040a',
  suggestion: '0 2px 0 #0b3a4a',
  pressed: '0 1px 0 rgba(0,0,0,0.5)',
} as const;

export const bevels = {
  main: 'inset 0 1.5px 0 rgba(255,255,255,0.45)',
  tile: 'inset 0 1px 0 rgba(255,255,255,0.1)',
  pickCorrect: 'inset 0 1px 0 rgba(255,255,255,0.22)',
  pickWrong: 'inset 0 1px 0 rgba(255,255,255,0.18)',
} as const;

/** The two glows. Never a third. */
export const glows = {
  main: '0 12px 24px rgba(46,232,138,0.35)',
  pickCorrect: '0 0 18px rgba(46,232,138,0.55)',
} as const;

/** Hard text shadows, only for display text that sits straight on the photo or art. */
export const textShadows = {
  hero: { textShadowColor: '#000000', textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 0 },
  floodlight: (color: string) => ({ textShadowColor: color, textShadowOffset: { width: 0, height: 3 }, textShadowRadius: 0 }),
} as const;

/** DESIGN.md 3, Radius, named by what uses it most. */
export const radius = {
  tag: 5,
  innerSm: 7,
  control: 8,
  tile: 10,
  button: 12,
  card: 14,
  hero: 16,
  ring: 24,
  pill: 999,
} as const;

/** DESIGN.md 3, Spacing steps (keys are the values), plus the screen side margin. */
export const spacing = { 2: 2, 4: 4, 6: 6, 8: 8, 10: 10, 12: 12, 16: 16, 18: 18, 20: 20, side: 16 } as const;

/** Every edge is 1.5; inner lines, info chips, dividers and hairlines are 1; medallions 2. */
export const edge = { width: 1.5, thin: 1, medallion: 2 } as const;

/** The widest iPhone. On iPad the content keeps a phone's width, so art sized for a phone still fills its card. */
export const maxContentWidth = 440;

/** The six loaded font files; the family picks the file, so never set fontWeight or fontStyle. */
export const fonts = {
  display: 'BarlowCondensed-ExtraBoldItalic',
  medium: 'Barlow-Medium',
  semiBold: 'Barlow-SemiBold',
  bold: 'Barlow-Bold',
  extraBold: 'Barlow-ExtraBold',
} as const;

// letterSpacing in RN is points: em times the font size.
const display = (size: number, line: number, em = 0.01): TextStyle => ({
  fontFamily: fonts.display,
  fontSize: size,
  lineHeight: line,
  letterSpacing: +(size * em).toFixed(2),
  textTransform: 'uppercase',
  color: colors.white,
});
const text = (family: string, size: number, line: number): TextStyle => ({
  fontFamily: family,
  fontSize: size,
  lineHeight: line,
  color: colors.white,
});
const caps = (size: number, line: number, em: number): TextStyle => ({
  ...text(fonts.extraBold, size, line),
  letterSpacing: +(size * em).toFixed(2),
  textTransform: 'uppercase',
});

/**
 * DESIGN.md 3, Type: one ready text style per role, white by default. Variants are noted in DESIGN.md.
 * Display line heights stay at least 0.92 x the size: shorter, iOS clips the tops of Barlow's capitals (DESIGN.md 10).
 */
export const type = {
  numeralXL: display(96, 90),
  displayXL: display(60, 56),
  displayL: display(54, 52),
  displayLLong: display(46, 48),
  numeralPlate: display(54, 50),
  numeralL: display(40, 37),
  numeralM: display(32, 30),
  /** Two-half plate numerals (Price | Your balance, Held | Your balance). */
  numeralHalf: display(36, 34),
  /** Header Stepover Points chip; the price on a sheet option. */
  numeralS: display(28, 26),
  buttonL: display(30, 30),
  title: display(30, 30),
  buttonM: display(24, 24),
  chip: display(19, 20, 0.03),
  tag: display(18, 20, 0.03),
  key: display(20, 20, 0),
  /** The 44 letter disc's initial; a Board row's place numeral. */
  keyL: display(26, 24, 0),
  /** DESIGN.md 9: "A_" and "2×" on a Power token. */
  powerGlyph: display(26, 24),
  powerName: text(fonts.bold, 12, 14),
  question: text(fonts.bold, 20, 26),
  optionL: text(fonts.bold, 22, 26),
  optionM: text(fonts.bold, 20, 24),
  option: text(fonts.bold, 17, 21),
  body: text(fonts.medium, 15, 21),
  sub: text(fonts.semiBold, 15, 20),
  control: text(fonts.bold, 15, 18),
  price: text(fonts.bold, 13, 16),
  /** The App Store's price on a pack price button (DESIGN.md 5.26): upright, as sent. */
  packPrice: text(fonts.extraBold, 18, 22),
  /** The App Store's price in the main button's dark pill (DESIGN.md 5.5): upright, as sent. */
  pillPrice: text(fonts.extraBold, 14, 20),
  /** Unit lines ("Stepover Points" on a plate or pack row) and "You need 50 more" on a short control. */
  unit: text(fonts.bold, 12, 14),
  note: text(fonts.medium, 12, 14),
  /** The Home notice strip's two lines (DESIGN.md 5.30). */
  noticeLead: text(fonts.extraBold, 12, 14),
  noticeLine: text(fonts.semiBold, 12, 14),
  smallCaps: caps(12, 16, 0.06),
  label: caps(11, 13, 0.06),
  cardLabel: caps(13, 16, 0.08),
} as const satisfies Record<string, TextStyle>;
