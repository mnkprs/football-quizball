import type { TextStyle } from 'react-native';

// Tokens from DESIGN.md (Apple design + Stepover Adaptation). Change DESIGN.md first.
// Light only for now, so the on-dark tokens are left out.

export const colors = {
  primary: '#0066cc',
  primaryFocus: '#0071e3',
  onPrimary: '#ffffff',
  ink: '#1d1d1f',
  inkMuted80: '#333333',
  inkMuted48: '#7a7a7a',
  hairline: '#e0e0e0',
  canvas: '#ffffff',
  parchment: '#f5f5f7',
  pearl: '#fafafc',
} as const;

export const spacing = { xxs: 4, xs: 8, sm: 12, md: 17, lg: 24, xl: 32, xxl: 48 } as const;

export const radius = { sm: 8, md: 11, lg: 18, pill: 9999 } as const;

// The system font on iOS is SF Pro, so no fontFamily is set.
export const type = {
  headline: { fontSize: 34, fontWeight: '600', lineHeight: 41, letterSpacing: -0.374, color: colors.ink },
  tagline: { fontSize: 21, fontWeight: '600', lineHeight: 25, letterSpacing: 0.231, color: colors.ink },
  bodyStrong: { fontSize: 17, fontWeight: '600', lineHeight: 21, letterSpacing: -0.374, color: colors.ink },
  body: { fontSize: 17, fontWeight: '400', lineHeight: 25, letterSpacing: -0.374, color: colors.ink },
  caption: { fontSize: 14, fontWeight: '400', lineHeight: 20, letterSpacing: -0.224, color: colors.inkMuted48 },
} as const satisfies Record<string, TextStyle>;
