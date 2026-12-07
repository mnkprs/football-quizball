import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useEffectEvent, useReducer, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { getDailyQuestions, loadDailyProgress, saveDailyProgress, submitDailyAnswer, utcDate } from '@/api/daily';
import { earningsWords, findRunEarnings, type RunEarnings } from '@/api/points';
import { getProfile } from '@/api/profile';
import { AnswerTiles } from '@/components/answer-tile';
import { art } from '@/components/art';
import { MainButton, ResultActions } from '@/components/button';
import { Card } from '@/components/card';
import { BurstRing, Confetti, Flash } from '@/components/celebration';
import { FloodlightTitle } from '@/components/floodlight-title';
import { Medallion } from '@/components/medallion';
import { MessageBlock } from '@/components/message-block';
import { NumberPlate } from '@/components/number-plate';
import { Pip, Pips } from '@/components/pips';
import { QuestionCard } from '@/components/question-card';
import { RewardCard } from '@/components/reward-card';
import { RunTopBar } from '@/components/run-top-bar';
import { Screen } from '@/components/screen';
import { StatCard, StatRow } from '@/components/stat-row';
import { VerdictPanel } from '@/components/verdict-panel';
import { track, trackFirstAnswer } from '@/lib/analytics';
import { failureText } from '@/lib/api';
import { dailyReducer, initialDaily, readCounted, type DailyAction, type DailyState, type QuestionResult } from '@/lib/daily-run';
import { useMoney } from '@/lib/money';
import { useMotion } from '@/lib/motion';
import { clearReminder } from '@/lib/reminder';
import { useSession } from '@/lib/session';
import { colors, edge, fonts, type } from '@/theme';

export { ErrorBoundary } from '@/components/route-error';

/** The next 00:00 UTC in the player's local time, e.g. "tomorrow at 1:00 AM". */
function nextDaily(now = new Date()) {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  const day = next.toDateString() === now.toDateString() ? 'today' : 'tomorrow';
  return `${day} at ${next.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

// DESIGN.md 6, Daily play: at least 12 above and below the verdict panel.
const GAP = 12;

export default function Daily() {
  const [state, dispatch] = useReducer(dailyReducer, initialDaily);
  const { phase, date, answered, correct } = state;
  const userId = useSession().session?.user.id;
  const motion = useMotion();
  // Home's Daily Streak, for the top bar only: it may be out of date, so the result never uses it as a "was".
  const homeStreak = Number(useLocalSearchParams<{ streak?: string }>().streak ?? NaN);
  // When this sitting began (ms): the first-play Stepover Points count only when the ledger wrote them after it.
  const [since] = useState(Date.now);
  // run_end with the counts the result shows; not when the result only reopens a Daily finished in an earlier sitting.
  const ended = useEffectEvent(() => {
    if (state.results.some((r) => r !== 'answered')) track('run_end', { mode: 'daily', answers: answered, correct });
  });

  // Sends the one request the current phase needs; a newer phase drops a stale reply.
  useEffect(() => {
    if (!userId) return;
    let live = true;
    const send = <T,>(call: () => Promise<T>, toAction: (value: T) => DailyAction) =>
      call()
        .then((v) => (live ? toAction(v) : null))
        // A reply handler that throws lands on the retry state too.
        .then(
          (a) => live && a && dispatch(a),
          (e) => live && dispatch({ type: 'failed', message: failureText(e) }),
        );
    if (phase.name === 'loading') {
      const today = utcDate();
      send(
        // The profile before any answer, for the result's "Was"; a failed read only leaves that out.
        () => Promise.all([getDailyQuestions(), loadDailyProgress(userId, today), getProfile(userId).catch(() => null)]),
        ([questions, progress, before]) => ({ type: 'loaded', date: today, questions, progress, before }),
      );
    } else if (phase.name === 'submitting') {
      // After 00:00 UTC the server grades by index against the new day's set, so reload instead of answering.
      // The choice is stored before it is sent: if this sitting ends before the verdict is saved, the next one sends the
      // same choice again (the server keeps its first verdict, and grades the choice it is sent).
      const pending = { answered, correct, pending: { index: phase.index, choice: phase.choice } };
      send(
        () =>
          utcDate() === date
            ? saveDailyProgress(userId, date, pending)
                .catch(() => {})
                .then(() => submitDailyAnswer(phase.index, phase.choice))
            : Promise.resolve(null),
        (result) => {
          if (result) {
            trackFirstAnswer('daily', result.correct);
            clearReminder();
          }
          return { type: 'answered', result };
        },
      );
    } else if (phase.name === 'finishing') {
      send(
        () => readCounted(() => getProfile(userId), date),
        (after) => {
          ended();
          return { type: 'finished', after };
        },
      );
    }
    return () => {
      live = false;
    };
  }, [phase, userId, date, answered, correct]);

  useEffect(() => {
    if (phase.name !== 'feedback' || !userId) return;
    // Best effort: if the write fails, the player is asked this question again next time, and a re-answer earns nothing.
    saveDailyProgress(userId, date, { answered, correct }).catch(() => {});
    AccessibilityInfo.announceForAccessibility(spoken(phase.result));
  }, [phase, userId, date, answered, correct]);

  const done = () => router.dismissTo('/');

  if (phase.name === 'result') return <Result state={state} streak={phase.streak} was={phase.was} since={since} onDone={done} />;

  const index = 'index' in phase ? phase.index : null;
  return (
    <Screen
      // Pinned under the question, so a long explanation never pushes it below the screen.
      footer={
        phase.name === 'feedback' ? (
          <Animated.View key={phase.index} style={[styles.next, motion.rise(300)]}>
            <MainButton label="Next" icon="arrow" breatheFrom={900} onPress={() => dispatch({ type: 'next' })} />
          </Animated.View>
        ) : undefined
      }>
      <RunTopBar
        mode="Daily"
        end={{ onPress: done, accessibilityLabel: 'End run. Your progress is kept for today' }}
        plate={Number.isInteger(homeStreak) ? <NumberPlate job="dailyStreak" value={homeStreak} /> : undefined}
      />
      {index !== null ? (
        <View style={styles.pips}>
          <Pips results={state.results} current={index} total={state.questions.length} />
        </View>
      ) : null}
      <Body state={state} dispatch={dispatch} />
    </Screen>
  );
}

/** What VoiceOver says for an answer: the verdict, and the right answer after a miss. */
const spoken = (result: { correct: boolean; correct_answer: string }) =>
  result.correct ? 'Correct.' : `Wrong. The answer is ${result.correct_answer}.`;

function Body({ state, dispatch }: { state: DailyState; dispatch: (a: DailyAction) => void }) {
  const { phase } = state;
  const result = phase.name === 'feedback' ? phase.result : null;
  // The answered tiles are new views, so VoiceOver loses the tile it was on: move it to the verdict.
  const verdictRef = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (result && verdictRef.current) AccessibilityInfo.sendAccessibilityEvent(verdictRef.current, 'focus');
  }, [result]);

  switch (phase.name) {
    case 'loading':
    case 'finishing':
    case 'result':
      return (
        <View style={styles.message}>
          <MessageBlock loading />
        </View>
      );
    case 'empty':
      return (
        <View style={styles.message}>
          <MessageBlock
            title="Today's Daily is not ready yet"
            text="Check again in a few minutes."
            action={{ label: 'Try again', onPress: () => dispatch({ type: 'retry' }) }}
          />
        </View>
      );
    case 'failed':
      return (
        <View style={styles.message}>
          <MessageBlock
            title="Could not reach Stepover"
            text={phase.message}
            action={{ label: 'Try again', onPress: () => dispatch({ type: 'retry' }) }}
          />
        </View>
      );
  }

  const question = state.questions[phase.index];
  const pick = phase.name === 'question' ? null : phase.choice;
  return (
    <>
      <View style={styles.question}>
        <QuestionCard variant="daily" question={question.question_text} />
      </View>
      {/* The verdict region is always mounted; before the answer it is the 12 gap above the tiles. */}
      <View
        ref={verdictRef}
        accessible={result !== null}
        accessibilityLabel={result ? `${spoken(result)} ${result.explanation ?? ''}`.trim() : undefined}
        style={result ? styles.verdictOpen : styles.verdictClosed}>
        {result ? (
          <VerdictPanel
            key={phase.index}
            mode="daily"
            verdict={result.correct ? 'correct' : 'wrong'}
            explanation={result.explanation || undefined}
          />
        ) : null}
      </View>
      <AnswerTiles
        key={phase.index}
        layout="column"
        options={question.choices}
        pick={pick}
        correct={result?.correct_answer ?? null}
        onPick={(choice) => dispatch({ type: 'choose', choice })}
      />
    </>
  );
}

// DESIGN.md 7, Daily result.
const at = {
  flash: 100,
  title: 100,
  reward: 250,
  card: 500,
  medallion: 650,
  nextDaily: 600,
  points: 1400,
  bursts: [1000, 1200],
  play: 900,
  breathe: 1400,
};

const spokenResult = { correct: 'correct', wrong: 'wrong', answered: 'answered earlier' } as const;

function Result({
  state,
  streak,
  was,
  since,
  onDone,
}: {
  state: DailyState;
  streak: number | null;
  was: number | null;
  since: number;
  onDone: () => void;
}) {
  const motion = useMotion();
  const total = state.questions.length;
  const results: (QuestionResult | undefined)[] = Array.from({ length: total }, (_, i) => state.results[i]);
  // Only an answer given in this sitting can have paid the day's first play; a reopened Daily never did.
  const played = state.results.some((r) => r !== 'answered');
  const { update } = useMoney();
  const [shownAt] = useState(Date.now);
  // The first-play reward, as the ledger shows it; null when it did not pay (or the read failed), so the card stays as it was.
  const [earned, setEarned] = useState<{ earnings: RunEarnings; changeAt: number } | null>(null);
  const found = useEffectEvent((earnings: RunEarnings | null) => {
    if (!earnings) return;
    // "+10" pops at 1400 after the result shows (DESIGN-RECIPES), or 300 after a late ledger read.
    setEarned({ earnings, changeAt: Math.max(300, at.points - (Date.now() - shownAt)) });
    update({ points: earnings.balance });
  });
  useEffect(() => {
    if (!played) return;
    let live = true;
    findRunEarnings(since).then((e) => live && found(e));
    return () => {
      live = false;
    };
  }, [played, since]);

  return (
    <View style={styles.root}>
      <Screen>
        <RunTopBar mode="Daily" />
        <Animated.View style={[styles.title, motion.stamp(at.title)]}>
          <FloodlightTitle text="Daily done" />
        </Animated.View>

        <Animated.View style={[styles.reward, motion.rise(at.reward)]}>
          {/* "+1" and "Was" only when this sitting's play raised it; otherwise just today's Daily Streak. None while the
              profile does not count today: its number would be from before today. */}
          {streak === null ? null : (
            <>
              <RewardCard streak="daily" value={streak} from={was ?? undefined} note={was === null ? undefined : `Was ${was}`} />
              <Celebration />
            </>
          )}
        </Animated.View>

        <Animated.View style={[styles.below, motion.rise(at.card)]}>
          {/* One element: the count, then every question's result. */}
          <View
            accessible
            accessibilityRole="text"
            accessibilityLabel={`Correct answers: ${state.correct} of ${total}`}
            accessibilityValue={{
              text: results.map((r, i) => `Question ${i + 1}, ${r ? spokenResult[r] : 'not answered'}`).join('. '),
            }}>
            <Card style={styles.answersCard}>
              <View style={styles.answersHead}>
                <Medallion popAt={at.medallion} />
                <View>
                  <Text style={[type.cardLabel, styles.mist]}>Correct answers</Text>
                  <View style={styles.count}>
                    <Text style={type.numeralPlate}>{state.correct}</Text>
                    <Text style={styles.ofTotal}>of {total}</Text>
                  </View>
                </View>
              </View>
              <View style={styles.resultPips}>
                {results.map((r, i) => (
                  <Pip key={i} index={i} result={r} />
                ))}
              </View>
            </Card>
          </View>
        </Animated.View>

        <Animated.View style={[styles.below, motion.rise(at.nextDaily)]}>
          {earned ? (
            <StatCard>
              <PointsRow earned={earned.earnings} changeAt={earned.changeAt} />
              <NextDaily inStatCard />
            </StatCard>
          ) : (
            <NextDaily />
          )}
        </Animated.View>

        <View style={styles.spacer} />
        <ResultActions
          riseAt={at.play}
          main={{ label: 'Play Logo Quiz', icon: 'play', breatheFrom: at.breathe, onPress: () => router.replace('/logo-quiz') }}
          second={{ label: 'Done', onPress: onDone }}
        />
      </Screen>
      {/* Night-DailyResult draws this flash at 0.35; the Logo Quiz one is 0.22. */}
      <Flash at={at.flash} colour="rgba(46,232,138,0.35)" />
    </View>
  );
}

/** The Next Daily card; `inStatCard`: its 56-high row under the Stepover Points row, the art in the 32 slot. */
function NextDaily({ inStatCard = false }: { inStatCard?: boolean }) {
  const when = nextDaily();
  const keep = 'Play it to keep your Daily Streak going';
  const content = (
    <>
      <Image source={art.daily} style={inStatCard ? styles.rowArt : styles.nextDailyArt} contentFit="contain" />
      <View style={styles.nextDailyText}>
        <Text style={styles.nextDailyLine}>
          Next Daily: <Text style={styles.nextDailyTime}>{when}</Text>
        </Text>
        <Text style={[type.sub, styles.mist]}>{keep}</Text>
      </View>
    </>
  );
  return (
    <View accessible accessibilityRole="text" accessibilityLabel={`Next Daily: ${when}. ${keep}`} style={inStatCard && styles.nextRow}>
      {inStatCard ? content : <Card style={styles.nextDaily}>{content}</Card>}
    </View>
  );
}

/** DESIGN.md 5.20, as on the Solo and Logo Quiz results: the first-play Stepover Points, as the ledger says. */
function PointsRow({ earned, changeAt }: { earned: RunEarnings; changeAt: number }) {
  const motion = useMotion();
  const total = earned.drip + earned.streak;
  const { note, label } = earningsWords(earned);
  return (
    <Animated.View style={motion.rise(0, 300)}>
      <StatRow
        icon="points"
        label="Stepover Points"
        note={note}
        value={earned.balance}
        from={earned.balance - total}
        tone="gold"
        change={{ label: `+${total}`, kind: 'points' }}
        changeAt={changeAt}
        accessibilityLabel={label}
      />
    </Animated.View>
  );
}

/** The Daily result's reward burst over the reward card: two rings around its art (orange, gold) and confetti. */
function Celebration() {
  return (
    <View style={styles.celebration} accessible={false} importantForAccessibility="no-hide-descendants">
      <View style={styles.art}>
        <BurstRing size={96} colour={colors.orange.main} edge={edge.medallion} at={at.bursts[0]} />
        <BurstRing size={96} colour={colors.gold.main} edge={edge.medallion} at={at.bursts[1]} />
      </View>
      <View style={styles.confetti}>
        <Confetti count={20} delayFrom={950} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // Play
  pips: { marginTop: 8 },
  question: { marginTop: 16 },
  message: { flexGrow: 1, justifyContent: 'center', paddingVertical: 16 },
  verdictClosed: { height: GAP },
  verdictOpen: { paddingVertical: GAP },
  // The 3 below the pinned button is its ledge (Screen keeps the 12 above it).
  next: { marginBottom: 3 },
  // Result
  title: { marginTop: 8 },
  reward: { marginTop: 18, zIndex: 1 },
  below: { marginTop: 16 },
  answersCard: { paddingTop: 14, paddingHorizontal: 14, paddingBottom: 2 },
  answersHead: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  mist: { color: colors.mist },
  count: { marginTop: 2, flexDirection: 'row', alignItems: 'baseline', gap: 7 },
  ofTotal: { ...type.numeralL, fontSize: 34, lineHeight: 32, letterSpacing: 0.34, paddingRight: 3, color: colors.mist },
  resultPips: {
    marginTop: 12,
    height: 48,
    paddingHorizontal: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: edge.thin,
    borderTopColor: colors.line.divider,
  },
  nextDaily: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  nextDailyArt: { width: 56, height: 56 },
  nextDailyText: { flexShrink: 1, gap: 2 },
  // Inside the stat card: a stat row's height, the 40 art in the 32 slot (as streak art in a stat row).
  nextRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowArt: { width: 40, height: 40, margin: -4 },
  nextDailyLine: { ...type.option, lineHeight: 22, color: colors.mist },
  nextDailyTime: { fontFamily: fonts.extraBold, color: colors.white },
  // Breathing pitch above the buttons (about 60 at 844); the buttons sit at the bottom.
  spacer: { flexGrow: 1, minHeight: 24 },
  // Over the reward card: the rings centre on its 104 art (card padding 8 + edge 1.5), confetti from x 146.
  celebration: { ...StyleSheet.absoluteFill, pointerEvents: 'none' },
  art: { position: 'absolute', left: 13.5, top: 13.5, width: 96, height: 96 },
  confetti: { position: 'absolute', left: 146, top: 62, width: 0, height: 0 },
});
