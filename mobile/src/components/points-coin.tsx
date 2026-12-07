import { View } from 'react-native';
import Svg, { Circle, G, Path } from 'react-native-svg';

import { colors } from '@/theme';

// DESIGN.md 8, the coin: per drawn size, the rim and the top highlight in the disc, and the mark's side.
const sizes = {
  18: { rim: 1.5, shine: 1, mark: 13 },
  22: { rim: 1.5, shine: 1, mark: 16 },
  24: { rim: 2, shine: 1, mark: 17 },
  28: { rim: 2, shine: 1.5, mark: 20 },
  30: { rim: 2, shine: 1.5, mark: 21 },
  40: { rim: 3, shine: 1.5, mark: 28 },
  56: { rim: 4, shine: 2, mark: 40 },
} as const;

export type CoinSize = keyof typeof sizes;

/**
 * Stepover Points beside a number. Decorative: the parent's label says "Stepover Points". Never beside a
 * real-money price. `dim`: the short look (an offer the balance does not cover), with the numeral in `colors.dim`.
 */
export function PointsCoin({ size, dim = false }: { size: CoinSize; dim?: boolean }) {
  const { rim, shine, mark } = sizes[size];
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: size / 2,
        borderWidth: rim,
        borderColor: colors.gold.rim,
        backgroundColor: colors.gold.main,
        boxShadow: `inset 0 ${shine}px 0 ${colors.gold.shine}`,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: dim ? 0.4 : 1,
      }}>
      <Svg width={mark} height={mark} viewBox="0 0 24 24">
        {/* react-native-svg parses this string as a browser does: x' = x - tan(10deg) y + 2.1. */}
        <G transform="translate(2.1 0) skewX(-10)">
          <Path
            d="M17 6.6C16 4.8 14.3 3.8 12.2 3.8C9.4 3.8 7.5 5.5 7.5 7.8C7.5 10.4 9.9 11.2 12.4 12C15.1 12.8 17.2 13.9 17.2 16.5C17.2 18.6 15.8 20.1 13.6 20.5"
            fill="none"
            stroke={colors.gold.ink}
            strokeWidth={3.4}
            strokeLinecap="round"
          />
          <Circle cx={9.7} cy={18.9} r={3.5} fill={colors.gold.ink} stroke={colors.gold.main} strokeWidth={1.1} />
          <Path d="M9.7 17.4L11.13 18.44L10.58 20.11L8.82 20.11L8.27 18.44Z" fill={colors.gold.main} />
          <Path
            d="M9.7 17.4V15.6M11.13 18.44L12.84 17.88M10.58 20.11L11.64 21.57M8.82 20.11L7.76 21.57M8.27 18.44L6.56 17.88"
            stroke={colors.gold.main}
            strokeWidth={0.8}
          />
        </G>
      </Svg>
    </View>
  );
}
