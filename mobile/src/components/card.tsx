import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';

import { colors, edge, gradients, radius } from '@/theme';

import { InnerLine } from './inner-line';

/**
 * DESIGN.md 5.7: the flat card (radius 14, card gradient, 1.5 edge). Padding 16 by default; pass `style` for
 * the others (stat rows `2 14`, the Logo Quiz answer card `12 16`). `edgeColor` for a meaning colour.
 */
export function Card({
  children,
  edgeColor = colors.line.card,
  style,
}: {
  children: ReactNode;
  edgeColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[styles.card, { borderColor: edgeColor }, style]}>{children}</View>;
}

/**
 * DESIGN.md 5.17: the plate recipe at card size (reward, loss and headline cards): flat, radius 14, plate fill,
 * 1.5 edge in the meaning colour, inner line inset 3 radius 10. No padding: each card sets its own.
 */
export function PlateCard({ edgeColor, style, children, ...rest }: ViewProps & { edgeColor: string }) {
  return (
    <View {...rest} style={[styles.plate, { borderColor: edgeColor }, style]}>
      <InnerLine radius={10} inset={3} />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 16,
    borderRadius: radius.card,
    borderWidth: edge.width,
    backgroundImage: gradients.card,
  },
  plate: {
    borderRadius: radius.card,
    borderWidth: edge.width,
    backgroundColor: colors.plate,
  },
});
