import Animated, { css } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

const spin = css.keyframes({ from: { transform: [{ rotate: '0deg' }] }, to: { transform: [{ rotate: '360deg' }] } });

/**
 * The busy spinner: an open ring (M12 3a9 9 0 1 0 9 9) turning every 800ms. 22 / stroke 3 on the sign-in buttons;
 * 24 / stroke 3.4 / green ink in a main button. It keeps turning under Reduce Motion: it says "working", like iOS's own.
 */
export function Spinner({ size, color, stroke }: { size: number; color: string; stroke: number }) {
  return (
    <Animated.View
      accessible={false}
      style={{
        width: size,
        height: size,
        animationName: spin,
        animationDuration: 800,
        animationTimingFunction: 'linear',
        animationIterationCount: 'infinite',
      }}>
      <Svg width={size} height={size} viewBox="0 0 24 24" pointerEvents="none">
        <Path d="M12 3a9 9 0 1 0 9 9" fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}
