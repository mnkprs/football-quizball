import { StyleSheet, Text, View } from 'react-native';

import { num } from '@/lib/format';
import { colors, edge, radius, type } from '@/theme';

import { InnerLine } from './inner-line';
import { PointsCoin } from './points-coin';

/**
 * DESIGN.md 5.23: the two-half plate on the Streak Saver and the Power sheet, price and balance, both in Stepover
 * Points. `label` names the price half ("Price", "1 charge"); `spoken` is what VoiceOver reads for it.
 * Without a known balance only the price half shows.
 */
export function PricePlate({
  price,
  balance,
  label = 'Price',
  spoken = label,
}: {
  price: number;
  balance?: number;
  label?: string;
  spoken?: string;
}) {
  return (
    <View style={styles.plate}>
      <InnerLine radius={radius.innerSm} />
      <Half label={label} spoken={spoken} points={price} />
      {balance === undefined ? null : (
        <>
          <View style={styles.hairline} />
          <Half label="Your balance" spoken="Your balance" points={balance} />
        </>
      )}
    </View>
  );
}

function Half({ label, spoken, points }: { label: string; spoken: string; points: number }) {
  return (
    <View accessible accessibilityLabel={`${spoken}: ${num(points)} Stepover Points`} style={styles.half}>
      <Text style={[type.label, styles.label]} maxFontSizeMultiplier={1.3}>{label}</Text>
      <View style={styles.amount}>
        <PointsCoin size={30} />
        <Text style={[type.numeralHalf, styles.numeral]} maxFontSizeMultiplier={1}>{num(points)}</Text>
      </View>
      <Text style={type.unit} maxFontSizeMultiplier={1.3}>Stepover Points</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  plate: {
    height: 72,
    flexDirection: 'row',
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.gold.main,
    backgroundColor: colors.plate,
  },
  hairline: { width: edge.thin, marginVertical: 10, backgroundColor: colors.line.hairline },
  half: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  label: { color: colors.gold.label },
  amount: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  numeral: { color: colors.gold.main, paddingRight: 3 },
});
