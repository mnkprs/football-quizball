import { StyleSheet, Text, View } from 'react-native';

import { ordinal, runsWords, type YourPlace } from '@/lib/board';
import { num } from '@/lib/format';
import { colors, edge, fonts, radius, type } from '@/theme';

import { ScoreStar } from './board-row';
import { MainButton } from './button';
import { InnerLine } from './inner-line';

type Known = Exclude<YourPlace, { kind: 'unknown' }>;

const asks = {
  noRun: { sentence: 'You are not on the Board yet this week.', action: 'Play Solo' },
  noScore: { sentence: 'Play Solo to set a Score.', action: 'Play Solo' },
  join: { sentence: 'Join the Board to see your place.', action: 'Join the Board' },
} as const;

/**
 * The "Your place" block pinned above the tab bar, drawn only from `yourPlace(...)`. Placed: the two-half plate
 * ("#" + the place, never for a player who has not joined). Otherwise the sentence and the one main action.
 * `runs`: the player's runs and best this week, when known.
 */
export function PlaceBlock({
  place,
  runs,
  onPlay,
  onJoin,
}: {
  place: Known;
  runs: { sessions: number; best: number } | null;
  onPlay: () => void;
  onJoin: () => void;
}) {
  if (place.kind === 'placed') {
    const runsLine = runs ? runsWords(runs.sessions, runs.best) : null;
    return (
      <View style={styles.placed}>
        <InnerLine radius={7} />
        <View accessible accessibilityLabel={`Your place: ${place.place === null ? 'not known right now' : ordinal(place.place)}`} style={styles.half}>
          <Text style={[type.label, styles.mist]}>Your place</Text>
          <Text style={[type.numeralHalf, styles.pad3]}>{place.place === null ? '–' : `#${place.place}`}</Text>
        </View>
        <View style={styles.split} />
        <View
          accessible
          accessibilityLabel={`Score this week ${num(place.score)}${runsLine ? `, ${runsLine.replace(' ·', ',')}` : ''}`}
          style={styles.half}>
          <Text style={[type.label, styles.violetLabel]}>Score this week</Text>
          <View style={styles.scoreRow}>
            <ScoreStar size={32} style={styles.star32} />
            <Text style={[type.numeralHalf, styles.violet, styles.pad3]}>{num(place.score)}</Text>
          </View>
          {runsLine ? <Text style={type.unit}>{runsLine}</Text> : null}
        </View>
      </View>
    );
  }

  const ask = asks[place.kind];
  return (
    <View style={styles.ask}>
      <InnerLine radius={9} />
      <View style={styles.top}>
        {place.kind === 'join' ? (
          <>
            <View accessible accessibilityLabel={`Score this week ${num(place.score)}`}>
              <Text style={[type.label, styles.violetLabel]}>Score this week</Text>
              <View style={styles.scoreRow}>
                <ScoreStar size={32} style={styles.star32Lead} />
                <Text style={[type.numeralM, styles.violet, styles.pad3]}>{num(place.score)}</Text>
              </View>
            </View>
            <View style={styles.hairline} />
          </>
        ) : (
          <ScoreStar size={40} style={styles.star40} />
        )}
        <Text style={styles.sentence}>{ask.sentence}</Text>
      </View>
      <View style={styles.action}>
        {place.kind === 'join' ? (
          <MainButton label={ask.action} onPress={onJoin} />
        ) : (
          <MainButton label={ask.action} icon="play" onPress={onPlay} />
        )}
      </View>
    </View>
  );
}

const plate = {
  borderWidth: edge.width,
  borderColor: colors.white,
  backgroundColor: colors.plate,
} as const;

const styles = StyleSheet.create({
  // minHeight: Larger Text may need more; the Board measures the block.
  placed: { ...plate, minHeight: 72, flexDirection: 'row', borderRadius: radius.tile },
  half: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  split: { width: 1, marginVertical: 10, backgroundColor: colors.line.hairline },
  mist: { color: colors.mist },
  violetLabel: { color: colors.violet.label },
  violet: { color: colors.violet.main },
  pad3: { paddingRight: 3 },
  scoreRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  star32: { marginTop: -3, marginRight: -1, marginBottom: -3, marginLeft: -3 },
  star32Lead: { marginTop: -4, marginRight: -1, marginBottom: -4, marginLeft: -3 },
  star40: { marginTop: -4, marginRight: -2, marginBottom: -4, marginLeft: -4 },
  ask: { ...plate, borderRadius: radius.button, paddingTop: 12, paddingHorizontal: 12, paddingBottom: 15 },
  top: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 12 },
  hairline: { width: 1, alignSelf: 'stretch', backgroundColor: colors.line.hairline },
  sentence: { flex: 1, fontFamily: fonts.bold, fontSize: 15, lineHeight: 20, color: colors.white },
  action: { marginTop: 12 },
});
