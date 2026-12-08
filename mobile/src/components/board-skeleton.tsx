import { StyleSheet, View, type DimensionValue } from 'react-native';

import { colors, edge, radius } from '@/theme';

import { ROW_GAP } from './board-row';

const Bar = ({ w, h, soft = false, round = true }: { w: DimensionValue; h: number; soft?: boolean; round?: boolean }) => (
  <View
    style={{
      width: w,
      height: h,
      borderRadius: round ? radius.pill : 4,
      backgroundColor: soft ? colors.skeleton.barSoft : colors.skeleton.bar,
    }}
  />
);

const Disc = ({ size }: { size: number }) => <View style={[styles.disc, { width: size, height: size }]} />;

const NAME_WIDTHS = [140, 104, 126, 92, 118];

/** The Board while it loads: the compact champion and five rows at their real sizes, flat (no shimmer). */
export function BoardSkeleton() {
  return (
    <View accessible accessibilityLabel="Board loading" accessibilityState={{ busy: true }}>
      <View style={[styles.part, styles.champion]}>
        <Disc size={72} />
        <View style={styles.championColumn}>
          <View style={styles.line}>
            <Disc size={34} />
            <Bar w={140} h={12} />
          </View>
          <View style={styles.line}>
            <Bar w={88} h={28} round={false} />
            <Bar w={84} h={8} soft />
          </View>
        </View>
      </View>
      <View style={styles.rows}>
        {NAME_WIDTHS.map((w) => (
          <View key={w} style={[styles.part, styles.row]}>
            <View style={styles.placeSlot}>
              <Bar w={14} h={16} round={false} />
            </View>
            <Disc size={34} />
            <View style={styles.rowColumn}>
              <Bar w={w} h={10} />
              <Bar w={84} h={8} soft />
            </View>
            <Bar w={40} h={16} round={false} />
          </View>
        ))}
      </View>
    </View>
  );
}

/** The "Your place" block while its reads run: the two halves. */
export function PlaceSkeleton() {
  return (
    <View accessible accessibilityLabel="Your place loading" accessibilityState={{ busy: true }} style={[styles.part, styles.place]}>
      <View style={styles.half}>
        <Bar w={74} h={8} />
        <Bar w={44} h={24} round={false} />
      </View>
      <View style={styles.split} />
      <View style={styles.half}>
        <Bar w={104} h={8} />
        <Bar w={76} h={24} round={false} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  part: { borderWidth: edge.width, borderColor: colors.skeleton.edge, backgroundColor: colors.plate },
  disc: { borderRadius: radius.pill, backgroundColor: colors.skeleton.bar },
  champion: { height: 124, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 14, borderRadius: radius.card },
  championColumn: { flex: 1, gap: 12 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rows: { marginTop: 12, gap: ROW_GAP },
  row: { height: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 8, paddingRight: 12, borderRadius: radius.tile },
  placeSlot: { width: 30, alignItems: 'center' },
  rowColumn: { flex: 1, gap: 8 },
  place: { height: 72, flexDirection: 'row', borderRadius: radius.tile },
  half: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  split: { width: 1, marginVertical: 10, backgroundColor: colors.line.hairline },
});
