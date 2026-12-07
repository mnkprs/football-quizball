import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useEffect, useEffectEvent, useReducer, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { earningsWords, findRunEarnings, type RunEarnings } from '@/api/points';
import { activatePower } from '@/api/powers';
import { endSoloRun, getSoloQuestion, startSoloRun, submitSoloAnswer, type SoloDifficulty, type SoloRunEndResult } from '@/api/solo';
import { AnswerTiles } from '@/components/answer-tile';
import { art } from '@/components/art';
import { MainButton, ResultActions } from '@/components/button';
import { PlateCard } from '@/components/card';
import { BurstRing } from '@/components/celebration';
import { Countdown } from '@/components/countdown';
import { FloodlightTitle } from '@/components/floodlight-title';
import { InfoChip } from '@/components/info-chip';
import { Medallion } from '@/components/medallion';
import { MessageBlock } from '@/components/message-block';
import { NumberPlate } from '@/components/number-plate';
import { beforeTimeUp, PowerSheet } from '@/components/power-sheet';
import { PowerToken } from '@/components/power-token';
import { QuestionCard } from '@/components/question-card';
import { RunTopBar } from '@/components/run-top-bar';
import { Screen } from '@/components/screen';
import { StatCard, StatRow } from '@/components/stat-row';
import { VerdictPanel } from '@/components/verdict-panel';
import { track, trackFirstAnswer } from '@/lib/analytics';
import { ApiError, failureText } from '@/lib/api';
import { num } from '@/lib/format';
import { useMoney } from '@/lib/money';
import { useMotion } from '@/lib/motion';
import { powerAbout, powerFace, spentFace, type AppPower, type PowerLook } from '@/lib/power-copy';
import { clearReminder } from '@/lib/reminder';
import { initialRun, runReducer, submitDelay, type Phase, type RunAction } from '@/lib/solo-run';
import { colors, edge, type } from '@/theme';

export { ErrorBoundary } from '@/components/route-error';

const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);

type Result = Extract<Phase, { name: 'feedback' }>['result'];

/** The verdict panel's extra line: a 2x that fired (score_change is already doubled) and the answers-in-a-row bonus. */
function extraLine(result: Result) {
  const bonus = result.score_streak_bonus ? `${signed(result.score_streak_bonus)} for answers in a row` : '';
  if (result.double_fired) return `Scored double with 2x${bonus ? `, including ${bonus}` : ''}`;
  return bonus ? `Includes ${bonus}` : undefined;
}

/** What VoiceOver says for an answer: the verdict, the right answer after a miss, and the Score change. */
function spoken(result: Result) {
  const verdict = result.correct ? 'Correct' : result.timed_out ? "Time's up" : 'Wrong';
  const answer = result.correct ? '' : ` The answer is ${result.correct_answer}.`;
  const score = result.score_change === undefined ? '' : ` ${signed(result.score_change)} Score.`;
  const extra = result.double_fired ? ' Scored double with 2x.' : '';
  return `${verdict}.${answer}${score}${extra}`;
}
const difficultyName: Record<SoloDifficulty, string> = { EASY: 'Easy', MEDIUM: 'Medium', HARD: 'Hard' };

/** Opens the Power sheet; `use` sends a charge it bought through the token's own use path, with what it cost. */
type OpenSheet = (power: AppPower, use: (cost: number) => void) => void;

function toFailure(e: unknown): RunAction {
  // The server sends this one as the message of a plain 503.
  if (e instanceof ApiError && e.message === 'no_mcq_questions_available') return { type: 'empty' };
  return { type: 'failed', message: failureText(e) };
}

export default function Solo() {
  const [state, dispatch] = useReducer(runReducer, initialRun);
  const { phase, sessionId } = state;
  const endedRun = useRef<string | null>(null);
  // Answers that fired a 2x: a 2x reply sent before one of them is already spent.
  const fires = useRef(0);
  const motion = useMotion();
  // The no-charges Power sheet, tied to its question so it never reopens on the next one.
  const [sheet, setSheet] = useState<{ power: AppPower; questionId: string; use: (cost: number) => void } | null>(null);
  // run_end with the counts the result shows (the server's, else this screen's).
  const ended = useEffectEvent((end: SoloRunEndResult | null) => {
    const answers = end?.questions_answered ?? state.answered;
    if (answers > 0) track('run_end', { mode: 'solo', answers, correct: end?.correct_answers ?? state.correct });
  });

  // Sends the one request the current phase needs; a newer phase drops a stale reply.
  useEffect(() => {
    let live = true;
    const send = <T,>(call: () => Promise<T>, toAction: (value: T) => RunAction, delay = 0) => {
      const timer = setTimeout(
        () =>
          call()
            .then((v) => (live ? toAction(v) : null))
            // A reply handler that throws lands on the retry state too.
            .then((a) => live && a && dispatch(a), (e) => live && dispatch(toFailure(e))),
        delay,
      );
      return () => clearTimeout(timer);
    };
    let cancel = () => {};
    if (phase.name === 'starting') {
      cancel = send(startSoloRun, (run) => ({
        type: 'started',
        sessionId: run.session_id,
        doubleArmed: run.double_armed === true,
        at: Date.now(),
      }));
    } else if (phase.name === 'loading' && sessionId) {
      cancel = send(() => getSoloQuestion(sessionId), (question) => ({ type: 'question', question, at: Date.now() }));
    } else if (phase.name === 'submitting' && sessionId) {
      cancel = send(
        () => submitSoloAnswer(sessionId, phase.question.question_id, phase.choice),
        (result) => {
          if (result.double_fired) fires.current += 1;
          if (!result.rejected_too_fast && !result.already_answered) {
            trackFirstAnswer('solo', result.correct);
            clearReminder();
          }
          return { type: 'answered', result };
        },
        submitDelay(phase, Date.now()),
      );
    } else if (phase.name === 'ending' && sessionId) {
      // Set while the close is in flight, so leaving never sends a second one beside it; cleared when it fails.
      endedRun.current = sessionId;
      cancel = send(
        // A 404 means the server already closed the run (an earlier end whose reply was lost, or expiry).
        () =>
          endSoloRun(sessionId).catch((e) => {
            if (e instanceof ApiError && e.status === 404) return null;
            endedRun.current = null;
            return Promise.reject(e);
          }),
        (end) => {
          ended(end);
          return { type: 'ended', end };
        },
      );
    }
    return () => {
      live = false;
      cancel();
    };
  }, [phase, sessionId]);

  // Leaving without "End run" would lose the run's Score, so close it on the way out (best effort).
  useEffect(() => {
    if (!sessionId) return;
    return () => {
      if (endedRun.current !== sessionId) endSoloRun(sessionId).catch(() => {});
    };
  }, [sessionId]);

  useEffect(() => {
    if (phase.name === 'feedback') AccessibilityInfo.announceForAccessibility(spoken(phase.result));
  }, [phase]);

  const done = () => router.dismissTo('/');
  // After a failed close, "End run" leaves: the close is sent once more on the way out.
  const leaving = phase.name === 'failed' && phase.retry.name === 'ending';
  const endRun = () => (sessionId && !leaving ? dispatch({ type: 'end' }) : done());

  if (phase.name === 'result') {
    return (
      <RunResult
        end={phase.end}
        sessionId={sessionId}
        since={state.startedAt}
        score={state.score}
        correct={state.correct}
        answered={state.answered}
        onAgain={() => dispatch({ type: 'restart' })}
        onDone={done}
      />
    );
  }

  const asked = phase.name === 'question' ? phase.question.question_id : null;
  const opened = sheet && sheet.questionId === asked ? sheet : null;

  return (
    <View style={styles.root}>
      <Screen
        // Pinned under the question, so a long explanation never pushes it below the screen.
        footer={
          phase.name === 'feedback' ? (
            <Animated.View key={phase.question.question_id} style={[styles.next, motion.rise(300)]}>
              <MainButton label="Next" icon="arrow" breatheFrom={900} onPress={() => dispatch({ type: 'next' })} />
            </Animated.View>
          ) : undefined
        }>
        <RunTopBar
          mode="Solo"
          // Waits for an answer on its way, so the run's close counts its Score.
          end={{ onPress: endRun, disabled: phase.name === 'ending' || phase.name === 'submitting' }}
          plate={<NumberPlate job="score" value={state.score} rollAt={200} />}
        />
        {phase.name === 'question' || phase.name === 'submitting' || phase.name === 'feedback' ? (
          <Play
            key={phase.question.question_id}
            phase={phase}
            sessionId={sessionId}
            double={state.double}
            fires={fires}
            dispatch={dispatch}
            onSheet={(power, use) => setSheet({ power, questionId: phase.question.question_id, use })}
          />
        ) : (
          <View style={styles.message}>
            <Message phase={phase} dispatch={dispatch} onEnd={endRun} />
          </View>
        )}
      </Screen>
      {/* Closed when its question ends (time-up or answer); the clock keeps running behind it. */}
      <PowerSheet
        power={opened?.power ?? null}
        mode="solo"
        onClose={() => setSheet(null)}
        // `opened` is the sheet the tap was made on: a reply that comes after the player reopened it leaves the new one be.
        onBought={(cost) => {
          setSheet((s) => (s === opened ? null : s));
          opened?.use(cost);
        }}
      />
    </View>
  );
}

function Message({ phase, dispatch, onEnd }: { phase: Phase; dispatch: (a: RunAction) => void; onEnd: () => void }) {
  if (phase.name === 'empty') {
    return (
      <MessageBlock
        title="No questions right now"
        text="Try again in a little while. End the run to keep your Score."
        action={{ label: 'End run', onPress: onEnd }}
      />
    );
  }
  if (phase.name === 'failed') {
    return (
      <MessageBlock
        title="Could not reach Stepover"
        text={phase.message}
        action={{ label: 'Try again', onPress: () => dispatch({ type: 'retry' }) }}
      />
    );
  }
  return <MessageBlock loading />;
}

type PlayPhase = Extract<Phase, { name: 'question' | 'submitting' | 'feedback' }>;

/** One question, remounted per question (key) so the clock starts fresh. */
function Play({
  phase,
  sessionId,
  double,
  fires,
  dispatch,
  onSheet,
}: {
  phase: PlayPhase;
  sessionId: string | null;
  double: boolean;
  fires: RefObject<number>;
  dispatch: (a: RunAction) => void;
  onSheet: OpenSheet;
}) {
  const { question } = phase;
  const { charges, powersOn } = useMoney();
  // Decided once per question: a bar that mounted or left mid-question would move every tile under the thumb.
  const [withBar] = useState(() => powersOn && charges !== null);
  // Powers with a request in flight. The tiles wait for a 50/50: a use that reaches the server after the answer is still charged.
  const [busy, setBusy] = useState<Partial<Record<AppPower, boolean>>>({});
  // The clock reached zero: the timeout is sent once no Power use is in flight, so the server never sees a use after it.
  const [late, setLate] = useState(false);
  const waiting = !!busy.fifty_fifty || !!busy.double_points;
  useEffect(() => {
    if (late && !waiting) dispatch({ type: 'choose', choice: 'TIMEOUT' });
  }, [late, waiting, dispatch]);
  const result = phase.name === 'feedback' ? phase.result : null;
  const choice = phase.name === 'question' ? null : phase.choice;
  // The answered tiles are new views, so VoiceOver loses the tile it was on: move it to the verdict.
  const verdictRef = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (result && verdictRef.current) AccessibilityInfo.sendAccessibilityEvent(verdictRef.current, 'focus');
  }, [result]);

  return (
    <>
      <View style={styles.clock}>
        <Countdown
          seconds={question.time_limit}
          stopped={phase.name !== 'question'}
          onDone={() => setLate(true)}
        />
      </View>
      <View style={styles.card}>
        <QuestionCard
          variant="solo"
          question={question.question_text}
          chips={<InfoChip label={difficultyName[question.difficulty] ?? question.difficulty} />}
        />
      </View>
      {/* The verdict region is always mounted; closed it is the 12 gap between the card and the tiles. */}
      <View
        ref={verdictRef}
        accessible={result !== null}
        accessibilityLabel={result ? `${spoken(result)} ${result.explanation ?? ''}`.trim() : undefined}
        style={result ? styles.verdictOpen : styles.verdictClosed}>
        {result ? (
          <View>
            <VerdictPanel
              mode="solo"
              verdict={result.correct ? 'correct' : result.timed_out ? 'timeout' : 'wrong'}
              change={
                result.score_change === undefined
                  ? undefined
                  : { label: `${signed(result.score_change)} Score`, kind: result.score_change > 0 ? 'up' : 'down' }
              }
              extra={extraLine(result)}
              explanation={result.explanation || undefined}
            />
          </View>
        ) : null}
      </View>
      <AnswerTiles
        layout="grid"
        options={question.options}
        // 'TIMEOUT' matches no option, so on a timeout no tile is marked as the pick but all stay disabled.
        pick={choice}
        correct={result ? result.correct_answer : null}
        removed={phase.removed}
        disabled={!!busy.fifty_fifty || late}
        onPick={(option) => dispatch({ type: 'choose', choice: option })}
      />
      {/* The last child of the column, not the footer: a footer during the question would scroll short phones. */}
      {phase.name === 'feedback' || !withBar || !sessionId ? null : (
        <PowerBar
          phase={phase}
          sessionId={sessionId}
          double={double}
          fires={fires}
          busy={busy}
          setBusy={(power, on) => setBusy((b) => ({ ...b, [power]: on }))}
          dispatch={dispatch}
          onSheet={onSheet}
        />
      )}
    </>
  );
}

/**
 * DESIGN.md 9: 50/50 and 2x under the tiles until the answer arrives. Shown only when Powers were on and the charges
 * known as the question arrived. Charges change only from server replies (the provider); a 50/50 reply that comes
 * back after the question ended changes nothing on screen (the reducer checks the question).
 */
function PowerBar({
  phase,
  sessionId,
  double,
  fires,
  busy,
  setBusy,
  dispatch,
  onSheet,
}: {
  phase: Extract<PlayPhase, { name: 'question' | 'submitting' }>;
  sessionId: string;
  double: boolean;
  fires: RefObject<number>;
  busy: Partial<Record<AppPower, boolean>>;
  setBusy: (power: AppPower, on: boolean) => void;
  dispatch: (a: RunAction) => void;
  onSheet: OpenSheet;
}) {
  const { charges, points, update, refresh } = useMoney();
  const open = useRef(true);
  // What a charge bought on the Power sheet cost, once it was used on this question.
  const [spent, setSpent] = useState<Partial<Record<AppPower, number>>>({});
  // "Try again" was said: the next tap sends the use, not the sheet (the server replays a landed use for free).
  const [retry, setRetry] = useState<Partial<Record<AppPower, boolean>>>({});
  useEffect(() => {
    open.current = phase.name === 'question';
    return () => {
      open.current = false;
    };
  }, [phase.name]);
  // Play shows the bar only once the charges are known; this narrows the type.
  if (!charges) return null;

  const questionId = phase.question.question_id;
  // The clock's zero: the clock starts a moment after `shownAt`, so this is never later than what it shows.
  const endsAt = phase.shownAt + phase.question.time_limit * 1000;
  // `cost`: the charge was just bought on the Power sheet. Once the question is answered or its time is up it is not
  // sent and stays for later.
  const use = (power: AppPower, cost?: number) => {
    if (!open.current || !beforeTimeUp(endsAt)) return;
    setBusy(power, true);
    const fired = fires.current;
    activatePower({ power, mode: 'solo', questionId: power === 'fifty_fifty' ? questionId : undefined }).then(
      (r) => {
        setBusy(power, false);
        setRetry((t) => ({ ...t, [power]: false }));
        // As it came: -1 (nothing spent, count unknown) makes the provider read the charges again.
        update({ charges: { [power]: r.charges } });
        if (power === 'fifty_fifty' && r.removed) dispatch({ type: 'removed', questionId, removed: r.removed });
        // An answer that fired a 2x after this use was sent has already spent it.
        if (power === 'double_points' && fires.current === fired) dispatch({ type: 'doubled', sessionId });
        // -1: nothing was spent, so the bought charge is still held.
        if (cost !== undefined && r.charges >= 0) {
          setSpent((s) => ({ ...s, [power]: cost }));
          // No balance: this closure's `points` is from before the purchase.
          AccessibilityInfo.announceForAccessibility(spentFace(power, 'solo', cost, null).label);
        }
      },
      (e) => {
        setBusy(power, false);
        const unknown = !(e instanceof ApiError && e.code === 'no_charges');
        setRetry((t) => ({ ...t, [power]: unknown }));
        if (!unknown) {
          // The provider's count was stale.
          refresh();
          openSheet(power);
        } else {
          // The use may have reached the server before the reply was lost.
          refresh();
          if (open.current) AccessibilityInfo.announceForAccessibility(`${powerAbout(power, 'solo').title} could not be used. Try again.`);
        }
      },
    );
  };

  const openSheet = (power: AppPower) => onSheet(power, (cost) => use(power, cost));

  const token = (power: AppPower, on: boolean) => {
    const count = charges[power] ?? 0;
    const look: PowerLook = on ? 'on' : count > 0 ? 'ready' : 'empty';
    const cost = spent[power];
    const face = on && cost !== undefined ? spentFace(power, 'solo', cost, points) : powerFace(power, 'solo', look, count);
    return (
      <View style={styles.slot}>
        <PowerToken
          power={power}
          name={face.name}
          look={look}
          count={count}
          cost={face.cost}
          accessibilityLabel={face.label}
          // Also while the answer is being sent.
          busy={!!busy[power] || phase.name !== 'question'}
          onPress={look === 'empty' && !retry[power] ? () => openSheet(power) : () => use(power)}
        />
      </View>
    );
  };

  return (
    <View role="group" accessibilityLabel="Powers" style={styles.powers}>
      {token('fifty_fifty', phase.removed.length > 0)}
      {token('double_points', double)}
    </View>
  );
}

function RunResult({
  end,
  sessionId,
  since,
  score,
  correct,
  answered,
  onAgain,
  onDone,
}: {
  /** null when the server had already closed the run: fall back to what this screen counted. */
  end: SoloRunEndResult | null;
  sessionId: string | null;
  /** When the run started (ms), to find its credits in the ledger. */
  since: number;
  score: number;
  correct: number;
  answered: number;
  onAgain: () => void;
  onDone: () => void;
}) {
  const motion = useMotion();
  const runScore = end?.session_score ?? score;
  const right = end?.correct_answers ?? correct;
  const total = end?.questions_answered ?? answered;
  const week = end?.week_score;
  // The weekly ladder adds this run's Score to the week (commit_solo_normal_session), so the week was week - run.
  const gained = week !== undefined && runScore > 0 && week >= runScore;
  const inScore = motion.roll('up', 700).in;
  const { update } = useMoney();
  // The server writes the run's Stepover Points after its end reply, so they come from the ledger a moment later.
  // undefined while the ledger is read: the row's space is held, so the cards above do not jump when it arrives.
  const [earned, setEarned] = useState<RunEarnings | null | undefined>(sessionId ? undefined : null);
  const found = useEffectEvent((e: RunEarnings | null) => {
    setEarned(e);
    if (e) update({ points: e.balance });
  });
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    findRunEarnings(since, sessionId).then((e) => live && found(e));
    return () => {
      live = false;
    };
  }, [sessionId, since]);

  return (
    <Screen>
      <RunTopBar mode="Solo" />
      <Animated.View style={[styles.title, motion.rise(100)]}>
        <FloodlightTitle text="Run over" />
      </Animated.View>
      <View style={styles.medallion}>
        <BurstRing size={96} colour={colors.gold.main} edge={edge.medallion} at={550} />
        <BurstRing size={96} colour={colors.white} edge={edge.medallion} at={750} />
        <Medallion popAt={450} />
      </View>
      <Animated.View style={[styles.scoreWrap, motion.rise(250)]}>
        <PlateCard
          accessible
          accessibilityRole="text"
          accessibilityLabel={`Score this run ${num(runScore)}`}
          edgeColor={colors.violet.main}
          style={styles.scoreCard}>
          <Animated.View style={motion.float()}>
            <Image source={art.score} style={styles.scoreArt} contentFit="contain" />
          </Animated.View>
          <View importantForAccessibility="no-hide-descendants">
            <Text style={[type.cardLabel, { color: colors.violet.label }]}>Score this run</Text>
            {/* The run's Score rolls in from below at 700 (DESIGN.md 7); nothing rolls out. */}
            <View style={styles.scoreBox}>
              <Animated.Text style={[type.numeralXL, { color: colors.violet.main }, inScore]}>{num(runScore)}</Animated.Text>
            </View>
          </View>
        </PlateCard>
      </Animated.View>
      <Animated.View style={[styles.stats, motion.rise(650)]}>
        <StatCard>
          {week !== undefined ? (
            <StatRow
              icon="score"
              label="Score this week"
              value={week}
              from={gained ? week - runScore : undefined}
              tone="violet"
              change={gained ? { label: `+${num(runScore)}`, kind: 'score' } : undefined}
              changeAt={1000}
              accessibilityLabel={`Score this week ${num(week)}${gained ? `, was ${num(week - runScore)}` : ''}`}
            />
          ) : null}
          <StatRow
            icon="check"
            label="Correct answers"
            value={`${right} of ${total}`}
            accessibilityLabel={`Correct answers ${right} of ${total}`}
          />
          {earned === undefined ? <View style={styles.rowSpace} /> : earned ? <PointsRow earned={earned} /> : null}
        </StatCard>
      </Animated.View>
      <ResultActions
        style={styles.again}
        riseAt={1100}
        main={{ label: 'Play again', icon: 'play', breatheFrom: 2300, onPress: onAgain }}
        second={{ label: 'Done', onPress: onDone }}
      />
    </Screen>
  );
}

/** DESIGN.md 5.20: what the run earned, as the ledger says it. It arrives after the ledger read, so it rises in. */
function PointsRow({ earned }: { earned: RunEarnings }) {
  const motion = useMotion();
  const { drip, streak, balance } = earned;
  const total = drip + streak;
  const { note, label } = earningsWords(earned);
  return (
    <Animated.View style={motion.rise(0, 300)}>
      <StatRow
        icon="points"
        label="Stepover Points"
        note={note}
        value={balance}
        from={balance - total}
        tone="gold"
        change={{ label: `+${total}`, kind: 'points' }}
        changeAt={300}
        accessibilityLabel={label}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  message: { flexGrow: 1, justifyContent: 'center', paddingVertical: 16 },
  clock: { marginTop: 8, alignSelf: 'center' },
  // 16 under the clock; the chips straddle the card's top edge from 13 above it.
  card: { marginTop: 16 },
  verdictClosed: { height: 12 },
  verdictOpen: { paddingVertical: 12 },
  // The 3 below the pinned button is its ledge (Screen keeps the 12 above it).
  next: { marginBottom: 3 },
  // 10 under the tiles; 8 above for the badges, 3 below for the ledges.
  powers: { flexDirection: 'row', gap: 10, marginTop: 10, paddingTop: 8, paddingBottom: 3 },
  // Equal halves whatever the names say (in a row, so its width is known: not the ScrollView flex-basis trap).
  slot: { flex: 1 },
  title: { marginTop: 8 },
  medallion: { marginTop: 26, width: 96, height: 96, alignSelf: 'center', zIndex: 1 },
  // Flexes (min 193 at 844) so the pitch above "Play again" stays small on taller phones.
  scoreWrap: { marginTop: -48, flexGrow: 1 },
  scoreCard: {
    minHeight: 193,
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingTop: 52,
    paddingRight: 16,
    paddingBottom: 6,
    paddingLeft: 8,
  },
  scoreArt: { width: 104, height: 104 },
  scoreBox: { height: type.numeralXL.lineHeight, paddingRight: 8, overflow: 'hidden' },
  stats: { marginTop: 12 },
  // A stat row's height (DESIGN.md 5.20).
  rowSpace: { height: 56 },
  again: { marginTop: 40 },
});
