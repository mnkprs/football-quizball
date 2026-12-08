import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useEffect, useEffectEvent, useReducer, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, KeyboardAvoidingView, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  endLogoQuizRun,
  getClubNames,
  getLogoQuestion,
  newLogoQuizRunId,
  saveRunStreak,
  submitLogoAnswer,
} from '@/api/logo-quiz';
import { earningsWords, findRunEarnings, type RunEarnings } from '@/api/points';
import { activatePower, offered, type UsePowerResult } from '@/api/powers';
import { art } from '@/components/art';
import { MainButton, ResultActions } from '@/components/button';
import { Card, PlateCard } from '@/components/card';
import { BurstRing, Confetti, Flash } from '@/components/celebration';
import { ClubField } from '@/components/club-field';
import { Countdown } from '@/components/countdown';
import { CrestPlate } from '@/components/crest-plate';
import { FloodlightTitle } from '@/components/floodlight-title';
import { HeroCard } from '@/components/hero-card';
import { Medallion } from '@/components/medallion';
import { MessageBlock } from '@/components/message-block';
import { NumberPlate } from '@/components/number-plate';
import { beforeTimeUp, PowerSheet } from '@/components/power-sheet';
import { PowerToken } from '@/components/power-token';
import { ProgressBar } from '@/components/progress-bar';
import { RewardCard } from '@/components/reward-card';
import { RollingNumeral } from '@/components/rolling-numeral';
import { RunTopBar } from '@/components/run-top-bar';
import { Screen } from '@/components/screen';
import { Spinner } from '@/components/spinner';
import { StatCard, StatRow } from '@/components/stat-row';
import { StreakSaverSheet } from '@/components/streak-saver-sheet';
import { track, trackFirstAnswer } from '@/lib/analytics';
import { ApiError, failureText } from '@/lib/api';
import {
  clueWords,
  CREST_SECONDS,
  initialRun,
  refusal,
  revealLabel,
  runReducer,
  submitDelay,
  suggestClubs,
  type Phase,
  type RunAction,
  type RunState,
} from '@/lib/logo-run';
import { useMoney, type MoneyUpdate } from '@/lib/money';
import { useMotion } from '@/lib/motion';
import { powerAbout, powerFace, spentFace, type AppPower } from '@/lib/power-copy';
import { clearReminder } from '@/lib/reminder';
import { colors, edge, textShadows, type } from '@/theme';

export { ErrorBoundary } from '@/components/route-error';

const message = failureText;

export default function LogoQuiz() {
  const [state, dispatch] = useReducer(runReducer, initialRun);
  const { phase, runId } = state;
  const { update, refresh, points } = useMoney();
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const endedRun = useRef<string | null>(null);
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  }, [state]);

  const tell = useEffectEvent((reply: MoneyUpdate | null) => (reply ? update(reply) : refresh()));
  const balance = useEffectEvent(() => points);

  // Sends the one request the current phase needs; a newer phase drops a stale reply.
  useEffect(() => {
    let live = true;
    const send = <T,>(
      call: () => Promise<T>,
      toAction: (value: T) => RunAction | null,
      onError: (e: unknown) => RunAction | null = (e) => ({ type: 'failed', message: message(e) }),
      delay = 0,
    ) => {
      const timer = setTimeout(() => {
        const settle = (action: RunAction | null) => live && action && dispatch(action);
        // A reply handler that throws lands on the retry state too.
        call()
          .then(toAction, onError)
          .then(settle, (e) => settle({ type: 'failed', message: message(e) }));
      }, delay);
      return () => clearTimeout(timer);
    };
    let cancel = () => {};
    if (phase.name === 'starting') {
      cancel = send(getClubNames, (clubs) => ({ type: 'started', runId: newLogoQuizRunId(), clubs, at: Date.now() }));
    } else if (phase.name === 'loading' && runId) {
      cancel = send(() => getLogoQuestion(runId), (question) => ({ type: 'question', question, at: Date.now() }));
    } else if (phase.name === 'submitting' && runId) {
      cancel = send(
        () => submitLogoAnswer(runId, phase.question.id, phase.answer, phase.timedOut),
        (result) => {
          if (!result.rejected_too_fast) {
            trackFirstAnswer('logo_quiz', result.correct);
            clearReminder();
          }
          // The reply that carries the offer opens the Streak Saver sheet, unless the player has left the run.
          if (live && result.streak_save) track('offer_view', { offer: 'streak_saver' });
          return { type: 'answered', result, at: Date.now() };
        },
        // A 400 means the server no longer knows this crest (answered already, or served too long ago).
        (e) =>
          e instanceof ApiError && e.status === 400
            ? { type: 'failed', message: 'This crest is no longer open. Try a new one.', lost: true }
            : { type: 'failed', message: message(e) },
        submitDelay(phase, Date.now()),
      );
    } else if (phase.name === 'saving' && runId) {
      cancel = send(
        () => saveRunStreak(runId),
        (saved) => {
          tell({ points: saved.points_balance });
          // The server charges once per run, and a reply that replays an unanswered save was never logged. The price is the offer's.
          if (saved.streak > 0) {
            track('spend_virtual_currency', { virtual_currency_name: 'stepover_points', value: phase.offer.cost, item_name: 'streak_saver' });
          }
          return { type: 'saved', saved };
        },
        (e) => {
          const code = e instanceof ApiError ? e.code : undefined;
          // The shared balance was wrong (short), or an earlier unanswered save may have spent (nothing to save): read it again.
          if (code === 'insufficient_points' || code === 'no_streak_to_save') tell(null);
          return { type: 'saveFailed', code, message: message(e), balance: balance() };
        },
      );
    } else if (phase.name === 'ending' && runId) {
      const { correct, answered } = latest.current;
      // The result shows these counts whatever the reply.
      const ended = (): RunAction => {
        endedRun.current = runId;
        if (live && answered) track('run_end', { mode: 'logo_quiz', answers: answered, correct });
        return { type: 'ended' };
      };
      // Grants the Points drip and records the run. A refusal is final; an unknown outcome is retried with the same run
      // id (the server's end effects are safe to repeat), and leaving sends it once more.
      cancel = send(
        () => (answered ? endLogoQuizRun(runId, correct, answered) : Promise.resolve(null)),
        ended,
        (e) => (e instanceof ApiError && e.status < 500 ? ended() : { type: 'failed', message: message(e) }),
      );
    }
    return () => {
      live = false;
      cancel();
    };
  }, [phase, runId]);

  // Leaving without "End run" would skip the Points drip, so end the run on the way out (best effort).
  useEffect(() => {
    if (!runId) return;
    return () => {
      const { correct, answered } = latest.current;
      if (endedRun.current !== runId && answered) endLogoQuizRun(runId, correct, answered).catch(() => {});
    };
  }, [runId]);

  const result = 'result' in phase ? phase.result : null;
  useEffect(() => {
    if (!result) return;
    const verdict = result.correct ? 'Correct' : result.timed_out ? "Time's up" : 'Wrong';
    const saver = result.streak_save
      ? ` Your Run Streak of ${result.streak_save.lost_streak} ended. Streak Saver: save it for ${result.streak_save.cost} Stepover Points.`
      : '';
    AccessibilityInfo.announceForAccessibility(
      `${verdict}. It was ${result.correct_answer}. Run Streak ${result.streak}.${saver}`,
    );
  }, [result]);

  const note = phase.name === 'feedback' ? phase.note : undefined;
  useEffect(() => {
    if (note) AccessibilityInfo.announceForAccessibility(note);
  }, [note]);

  // The open offer closes at its deadline; timers sleep in the background, so coming back checks it too.
  const expiresAt = phase.name === 'offer' ? phase.expiresAt : null;
  useEffect(() => {
    if (expiresAt === null) return;
    const check = () => Date.now() >= expiresAt && dispatch({ type: 'expired' });
    const timer = setTimeout(check, expiresAt - Date.now());
    const sub = AppState.addEventListener('change', (s) => s === 'active' && check());
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, [expiresAt]);

  const done = () => router.dismissTo('/');
  // After a failed close, "End run" leaves: the close is sent once more on the way out.
  const leaving = phase.name === 'failed' && phase.retry.name === 'ending';
  const endRun = () => (runId && !leaving ? dispatch({ type: 'end' }) : done());

  // Closes the Power sheet once its crest is answered, times out or is left (also a late "no charges" reply's).
  const asked = phase.name === 'question' ? phase.question.id : null;
  if (sheet && sheet.questionId !== asked) setSheet(null);

  if (phase.name === 'result') return <RunResult state={state} dispatch={dispatch} onDone={done} />;

  const offered = phase.name === 'offer' || phase.name === 'saving' ? phase : null;
  // A 409 marked the offer short at one balance; a re-read or a pack credited moves it, and the balance decides again.
  if (offered?.shortAt !== undefined && points !== offered.shortAt) dispatch({ type: 'balanceMoved' });
  const shown = 'result' in phase ? phase : null;
  const won = !!shown?.result.correct;

  return (
    <View style={styles.root}>
      <Screen scroll={false}>
        <RunTopBar
          mode="Logo Quiz"
          // Waits for an answer on its way, so the run's close counts it.
          end={{ onPress: endRun, disabled: phase.name === 'ending' || phase.name === 'submitting' }}
          // DESIGN.md 7: the plate rolls at 1200 in the reward sequence, at 200 in the loss sequence.
          plate={<NumberPlate job="runStreak" value={state.streak} rollAt={won ? 1200 : 200} />}
        />
        <Body state={state} dispatch={dispatch} onSheet={setSheet} />
      </Screen>
      {shown && won ? <Flash key={shown.question.id} at={100} /> : null}
      <StreakSaverSheet
        state={
          offered && {
            offer: offered.offer,
            shortAt: offered.shortAt,
            saving: offered.name === 'saving',
            problem: offered.problem,
          }
        }
        best={state.best}
        onSave={() => dispatch({ type: 'save' })}
        onDecline={() => dispatch({ type: 'decline' })}
      />
      <PowerSheet
        power={sheet?.power ?? null}
        mode="logo_quiz"
        onClose={() => setSheet(null)}
        // `sheet` is the one the tap was made on: a reply that comes after the player reopened it leaves the new one be.
        onBought={(cost) => {
          setSheet((s) => (s === sheet ? null : s));
          sheet?.use(cost);
        }}
      />
    </View>
  );
}

/** An open Power sheet; `use` sends a charge it bought through the token's own use path, with what it cost. */
type Sheet = { power: AppPower; questionId: string; use: (cost: number) => void };
type OpenSheet = (sheet: Sheet) => void;

function Body({ state, dispatch, onSheet }: { state: RunState; dispatch: (a: RunAction) => void; onSheet: OpenSheet }) {
  const { phase } = state;
  switch (phase.name) {
    case 'starting':
    case 'loading':
    case 'ending':
    case 'result':
      return (
        <View style={styles.message}>
          <MessageBlock loading />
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
    case 'question':
    case 'submitting':
      return <Guess phase={phase} state={state} dispatch={dispatch} onSheet={onSheet} />;
    case 'feedback':
    case 'offer':
    case 'saving':
      return phase.result.correct ? (
        <Won phase={phase} streak={state.streak} best={state.best} dispatch={dispatch} />
      ) : (
        <Lost phase={phase} streak={state.streak} best={state.best} dispatch={dispatch} />
      );
  }
}

function Guess({
  phase,
  state: { clubs },
  dispatch,
  onSheet,
}: {
  phase: Extract<Phase, { name: 'question' | 'submitting' }>;
  state: RunState;
  dispatch: (a: RunAction) => void;
  onSheet: OpenSheet;
}) {
  const asking = phase.name === 'question';
  const questionId = phase.question.id;
  // The clock's zero: the ring starts a moment after `shownAt`, so this is never later than what it shows.
  const endsAt = phase.shownAt + CREST_SECONDS * 1000;
  // The avoiding view measures itself against its parent, which starts under the top safe-area inset.
  const insets = useSafeAreaInsets();
  const { revealed, clue } = phase;
  // The answer waits for a Letter Reveal or a Clue in flight: a use that reaches the server after the answer is still charged.
  const [revealing, setRevealing] = useState(false);
  const [clueing, setClueing] = useState(false);
  const waiting = revealing || clueing;
  // The clock reached zero: the timeout is sent once no Power use is in flight, so the server never sees a use after it.
  const late = phase.name === 'question' && !!phase.late;
  useEffect(() => {
    if (late && !waiting) dispatch({ type: 'timeout' });
  }, [late, waiting, dispatch]);
  // Said when it arrives, which is only while asking: a remount after "Try again" on a failed answer says nothing.
  useEffect(() => {
    if (revealed && asking) AccessibilityInfo.announceForAccessibility(revealLabel(revealed));
  }, [revealed, asking]);
  useEffect(() => {
    const words = clue && clueWords(clue);
    if (words && asking) AccessibilityInfo.announceForAccessibility(words.label);
  }, [clue, asking]);

  return (
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={insets.top} style={styles.fill}>
      <View style={styles.ring}>
        <View style={styles.powerSlot}>
          <LogoPower
            power="letter_reveal"
            on={!!revealed}
            asking={asking}
            questionId={questionId}
            endsAt={endsAt}
            onBusy={setRevealing}
            onEmpty={(use) => onSheet({ power: 'letter_reveal', questionId, use })}
            onUsed={(r) => r.revealed?.length && dispatch({ type: 'revealed', questionId, letters: r.revealed })}
          />
        </View>
        {/* Stays mounted while the answer is checked: the ring stops and turns dim. */}
        <Countdown
          key={phase.question.id}
          look="crest"
          seconds={CREST_SECONDS}
          stopped={!asking}
          onDone={() => dispatch({ type: 'zero' })}>
          <CrestPlate uri={phase.question.image_url} state="question" />
        </Countdown>
        <View style={styles.powerSlot}>
          <LogoPower
            power="league_clue"
            on={!!clue}
            asking={asking}
            questionId={questionId}
            endsAt={endsAt}
            onBusy={setClueing}
            onEmpty={(use) => onSheet({ power: 'league_clue', questionId, use })}
            onUsed={(r) => r.clue && dispatch({ type: 'clued', questionId, clue: r.clue })}
          />
        </View>
      </View>
      <View style={styles.field}>
        <ClubField
          key={phase.question.id}
          value={asking ? phase.typed : phase.answer === 'TIMEOUT' ? '' : phase.answer}
          editable={asking && !late}
          suggestions={asking ? suggestClubs(clubs, phase.typed) : []}
          onChangeText={(text) => dispatch({ type: 'type', text })}
          onSubmit={() => !waiting && !late && dispatch({ type: 'submit' })}
          onPick={(club) => !waiting && !late && dispatch({ type: 'pick', club })}
          revealed={revealed}
          clue={clue}
        />
        {asking ? null : (
          <View style={styles.checking} accessible accessibilityLabel="Checking your answer">
            <Spinner size={22} color={colors.white} stroke={3} />
          </View>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

/**
 * DESIGN.md 9: one Power token beside the ring. Shows nothing while Powers are off, the charges unknown, or the
 * catalog does not offer it (a server from before Clue). Not pressable while its request is in flight or the answer
 * is being checked.
 */
function LogoPower({
  power,
  on,
  asking,
  questionId,
  endsAt,
  onBusy,
  onEmpty,
  onUsed,
}: {
  power: 'letter_reveal' | 'league_clue';
  /** Used on this crest. */
  on: boolean;
  asking: boolean;
  questionId: string;
  /** When the crest's time is up (ms). */
  endsAt: number;
  /** Told when its request starts and settles. */
  onBusy?: (busy: boolean) => void;
  /** Opens the Power sheet, handing it the use path for a charge it buys. */
  onEmpty: (use: (cost: number) => void) => void;
  onUsed: (reply: UsePowerResult) => void;
}) {
  const { charges, catalog, points, powersOn, update, refresh } = useMoney();
  const [busy, setBusy] = useState(false);
  // What a charge bought on the Power sheet cost, once it was used on this crest.
  const [spent, setSpent] = useState<number | null>(null);
  // "Try again" was said: the next tap sends the use, not the sheet (a lost reply's charge is replayed free or refused).
  const [retry, setRetry] = useState(false);
  const open = useRef(asking);
  useEffect(() => {
    open.current = asking;
    return () => {
      open.current = false;
    };
  }, [asking]);
  if (!powersOn || !charges || !offered(catalog, power, 'logo_quiz')) return null;

  const count = charges[power] ?? 0;
  const look = on ? 'on' : count > 0 ? 'ready' : 'empty';
  const face = on && spent !== null ? spentFace(power, 'logo_quiz', spent, points) : powerFace(power, 'logo_quiz', look, count);
  // `cost`: the charge was just bought on the Power sheet. Once the crest is answered or its time is up it is not
  // sent and stays for later.
  const use = (cost?: number) => {
    if (!open.current || !beforeTimeUp(endsAt)) return;
    setBusy(true);
    onBusy?.(true);
    activatePower({ power, mode: 'logo_quiz', questionId })
      .then(
        (r) => {
          // As it came: a count of -1 makes the provider read the charges again.
          update({ charges: { [power]: r.charges } });
          onUsed(r);
          // -1: nothing was spent, so the bought charge is still held.
          if (cost !== undefined && r.charges >= 0) setSpent(cost);
        },
        (e) => {
          const outcome = refusal(e, power);
          // The crest has gone: no token is left to offer or to try again, so read the charges and say nothing.
          if (!open.current) return void refresh();
          // A retry sends the use again even with no charges shown: a lost reply may have spent the last one on a clue the server replays free.
          setRetry(outcome === 'retry');
          if (outcome === 'sheet') {
            refresh();
            openSheet();
          } else if (outcome === 'silent') {
            // Answered or timed out first: nothing was spent, and there is nothing to say.
            refresh();
          } else if (outcome === 'notApplicable') {
            // shortcut: no live crest has nothing to say today, so this has no drawn state; the token stays ready.
            AccessibilityInfo.announceForAccessibility('No clue for this crest. No charge was used.');
          } else {
            // The use may have reached the server before the reply was lost.
            refresh();
            AccessibilityInfo.announceForAccessibility(`${powerAbout(power, 'logo_quiz').title} did not go through. Try again.`);
          }
        },
      )
      .finally(() => {
        setBusy(false);
        onBusy?.(false);
      });
  };

  const openSheet = () => onEmpty((cost) => use(cost));

  return (
    <PowerToken
      power={power}
      name={face.name}
      look={look}
      count={count}
      cost={face.cost}
      accessibilityLabel={face.label}
      busy={busy || !asking}
      onPress={look === 'empty' && !retry ? openSheet : () => use()}
    />
  );
}

type Revealed = Extract<Phase, { name: 'feedback' | 'offer' | 'saving' }>;
type RevealProps = { phase: Revealed; streak: number; best: number | null; dispatch: (a: RunAction) => void };

/** "Next" waits while the Streak Saver is open: the next answer would void the parked streak. */
function Next({ phase, dispatch, riseAt, breatheFrom }: Pick<RevealProps, 'phase' | 'dispatch'> & { riseAt: number; breatheFrom: number }) {
  const motion = useMotion();
  return (
    <Animated.View style={[styles.next, motion.rise(riseAt, 300)]}>
      <MainButton
        label="Next"
        icon="arrow"
        breatheFrom={breatheFrom}
        onPress={() => dispatch({ type: 'next' })}
        disabled={phase.name !== 'feedback'}
      />
    </Animated.View>
  );
}

/** DESIGN.md 6, Logo Quiz correct, with the reward sequence of DESIGN.md 7. */
function Won({ phase, streak, best, dispatch }: RevealProps) {
  const motion = useMotion();
  const { result, question } = phase;

  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.reveal} alwaysBounceVertical={false}>
      <Animated.View style={[styles.title, motion.stamp(100)]}>
        <FloodlightTitle verdict="correct" />
      </Animated.View>
      <View style={styles.hero}>
        <HeroCard variant="correct">
          <View style={styles.heroContent}>
            <View style={styles.anchor}>
              <BurstRing size={186} colour={colors.green.main} edge={3} at={250} />
              <BurstRing size={186} colour={colors.gold.main} edge={3} at={450} />
            </View>
            <Animated.View style={motion.pop(150)}>
              <CrestPlate uri={result.original_image_url || question.image_url} state="correct" club={result.correct_answer} badgeAt={600} />
            </Animated.View>
            <Animated.Text
              accessibilityRole="header"
              numberOfLines={2}
              adjustsFontSizeToFit
              minimumFontScale={0.5}
              style={[type.displayXL, styles.club, motion.rise(500)]}>
              {result.correct_answer}
            </Animated.Text>
          </View>
        </HeroCard>
        {/* Outside the hero so its clip does not cut the confetti. */}
        <View style={styles.anchor}>
          <Confetti count={24} delayFrom={220} />
        </View>
      </View>
      <Animated.View style={[styles.reward, motion.rise(650)]}>
        <RewardCard streak="run" value={streak} from={phase.before} note={best === null ? undefined : `Best ${best}`} />
      </Animated.View>
      <View style={styles.pitch} />
      <Next phase={phase} dispatch={dispatch} riseAt={300} breatheFrom={1400} />
    </ScrollView>
  );
}

/** DESIGN.md 6, Logo Quiz wrong, with the loss sequence of DESIGN.md 7. The Streak Saver sheet opens over it. */
function Lost({ phase, streak, best, dispatch }: RevealProps) {
  const motion = useMotion();
  const { result, question, answer } = phase;
  const typed = answer !== 'TIMEOUT' ? `You typed ${answer}` : null;
  const note = phase.name === 'feedback' ? phase.note : undefined;
  const lossLabel = `Run Streak ${streak}. It was ${phase.before} before this crest.${best === null ? '' : ` Your best Run Streak is ${best}.`}`;

  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.reveal} alwaysBounceVertical={false}>
      <Animated.View style={[styles.title, motion.shake(100)]}>
        <FloodlightTitle verdict="wrong" word={result.timed_out ? "Time's up" : undefined} />
      </Animated.View>
      <View style={styles.lostCrest}>
        <CrestPlate uri={result.original_image_url || question.image_url} state="wrong" club={result.correct_answer} badgeAt={250} />
      </View>
      <Animated.View
        // One element: the answer, what was typed, and the note after a save.
        accessible
        accessibilityLabel={[`It was ${result.correct_answer}`, typed, note].filter(Boolean).join('. ')}
        style={[styles.answerGap, motion.rise(300)]}>
        <Card style={styles.answer}>
          <Text style={[type.title, styles.centred]} numberOfLines={2}>
            It was {result.correct_answer}
          </Text>
          {typed ? (
            <Text style={[type.sub, styles.mist, styles.centred]} numberOfLines={1}>
              {typed}
            </Text>
          ) : null}
          {note ? <Text style={[type.sub, styles.noteText, styles.centred]}>{note}</Text> : null}
        </Card>
      </Animated.View>
      <View style={styles.pitch} />
      <Animated.View style={[styles.lossWrap, { maxHeight: best === null ? 204 : 253 }, motion.rise(420)]}>
        <PlateCard accessible accessibilityRole="text" accessibilityLabel={lossLabel} edgeColor={colors.orange.main} style={styles.loss}>
          <View style={styles.lossHead}>
            <Image source={art.streak} style={styles.lossArt} contentFit="contain" />
            <View>
              <Text style={[type.cardLabel, styles.orangeLabel]}>Run Streak</Text>
              <RollingNumeral value={streak} from={phase.before} delay={700} style={styles.lossNumeral} slant={8} />
            </View>
          </View>
          <View style={styles.divided}>
            <StatRow
              compact
              tone="orange"
              label="Run Streak before this crest"
              value={phase.before}
              accessibilityLabel={`Run Streak before this crest ${phase.before}`}
            />
          </View>
          {best === null ? null : (
            <View style={styles.divided}>
              <StatRow compact tone="orange" label="Your best Run Streak" value={best} accessibilityLabel={`Your best Run Streak ${best}`} />
            </View>
          )}
        </PlateCard>
      </Animated.View>
      <View style={styles.pitch} />
      <Next phase={phase} dispatch={dispatch} riseAt={300} breatheFrom={900} />
    </ScrollView>
  );
}

function RunResult({ state, dispatch, onDone }: { state: RunState; dispatch: (a: RunAction) => void; onDone: () => void }) {
  const motion = useMotion();
  const { correct, answered, runBest, best, runId, startedAt } = state;
  const { update } = useMoney();
  // undefined while the ledger is read: the row's space is held, so the cards above do not jump when it arrives.
  const [earned, setEarned] = useState<RunEarnings | null | undefined>(runId && answered ? undefined : null);
  const found = useEffectEvent((e: RunEarnings | null) => {
    setEarned(e);
    if (e) update({ points: e.balance });
  });
  // Only what the ledger shows this run paid: the server writes it after its reply, so it can take a few seconds.
  useEffect(() => {
    if (!runId || !answered) return;
    let live = true;
    findRunEarnings(startedAt, runId).then((e) => live && found(e));
    return () => {
      live = false;
    };
  }, [runId, startedAt, answered]);

  return (
    <Screen>
      <RunTopBar mode="Logo Quiz" />
      <Animated.View style={[styles.title, motion.rise(100)]}>
        <FloodlightTitle text="Run over" />
      </Animated.View>
      <View style={styles.medallion}>
        <Medallion popAt={450} />
      </View>
      <Animated.View style={[styles.headlineWrap, motion.rise(250)]}>
        <PlateCard
          accessible
          accessibilityRole="text"
          accessibilityLabel={`${correct} of ${answered} crests named`}
          edgeColor={colors.line.neutral}
          style={styles.headline}>
          <Text style={[type.cardLabel, styles.mist]}>Crests named</Text>
          <View style={styles.score}>
            <Text style={[type.numeralXL, styles.slantXL]}>{correct}</Text>
            <Text style={[type.displayL, styles.mist]}>of {answered}</Text>
          </View>
          <View style={styles.bar}>
            <ProgressBar share={answered ? correct / answered : 0} />
          </View>
        </PlateCard>
      </Animated.View>
      <Animated.View style={[styles.stats, motion.rise(400)]}>
        <StatCard>
          <StatRow
            icon="streak"
            label="Longest Run Streak this run"
            value={runBest}
            tone="orange"
            accessibilityLabel={`Longest Run Streak this run ${runBest}`}
          />
          {best === null ? null : (
            <StatRow icon="streak" label="Your best Run Streak" value={best} tone="orange" accessibilityLabel={`Your best Run Streak ${best}`} />
          )}
          {earned === undefined ? <View style={styles.rowSpace} /> : earned ? <EarnedRow earned={earned} /> : null}
        </StatCard>
      </Animated.View>
      <View style={styles.pitch} />
      <ResultActions
        style={styles.buttons}
        riseAt={600}
        main={{
          label: 'Play again',
          icon: 'play',
          breatheFrom: 1800,
          onPress: () => dispatch({ type: 'restart', runId: newLogoQuizRunId(), at: Date.now() }),
        }}
        second={{ label: 'Done', onPress: onDone }}
      />
    </Screen>
  );
}

/** DESIGN.md 5.20: the Stepover Points row, saying what they were for. It arrives after the ledger read, so it rises in. */
function EarnedRow({ earned }: { earned: RunEarnings }) {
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
  fill: { flex: 1 },
  message: { flex: 1, justifyContent: 'center', paddingBottom: 52 },

  // Question (DESIGN.md 6): ring 6 under the top bar, the field label 23 under the ring.
  // Letter Reveal, the ring, Clue: each token 95 wide, 84 down the 148-high ring block (338 of the 343 at 375 wide).
  // An empty slot keeps its width, so the crest stays centred.
  ring: { marginTop: 6, height: 148, flexDirection: 'row', justifyContent: 'space-between' },
  powerSlot: { width: 95, height: 64, marginTop: 84 },
  field: { flexShrink: 1, marginTop: 23 },
  checking: { marginTop: 16, alignSelf: 'center' },

  // Reveals: the hero (correct) or the loss-card gaps (wrong) take the spare height; `pitch` stays at most 60.
  reveal: { flexGrow: 1 },
  title: { marginTop: 8 },
  hero: { flexGrow: 1, marginTop: 12 },
  heroContent: { flex: 1, alignItems: 'center', paddingTop: 30, paddingHorizontal: 14, paddingBottom: 16, justifyContent: 'space-between' },
  club: { alignSelf: 'stretch', textAlign: 'center', ...textShadows.hero },
  reward: { marginTop: 16 },
  pitch: { flexGrow: 100, minHeight: 16, maxHeight: 60 },
  next: { marginTop: 'auto', paddingBottom: 3 },

  lostCrest: { marginTop: 12, alignSelf: 'center' },
  answerGap: { marginTop: 10 },
  answer: { paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center' },
  centred: { textAlign: 'center' },
  mist: { color: colors.mist },
  noteText: { marginTop: 4, color: colors.body },
  // maxHeight (inline): the natural height (each row 48 + its 1 divider) plus the 26 the head may grow.
  lossWrap: { flexGrow: 1 },
  loss: { flexGrow: 1, paddingHorizontal: 16, paddingBottom: 2 },
  // Flexes from 124 to 150 so the gaps around the card stay near 60 (DESIGN.md 6).
  lossHead: { flexGrow: 1, minHeight: 124, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  lossArt: { width: 88, height: 88, opacity: 0.4 },
  orangeLabel: { color: colors.orange.label },
  lossNumeral: { ...type.numeralXL, color: colors.orange.main },
  divided: { borderTopWidth: edge.thin, borderTopColor: colors.line.divider },

  // Centre of the 176 crest plate, 30 from the hero's top.
  anchor: { position: 'absolute', left: '50%', top: 30 + 88, width: 0, height: 0, pointerEvents: 'none' },

  // Result (DESIGN.md 6): medallion 14 under the title, docked on the headline card.
  medallion: { marginTop: 14, zIndex: 1 },
  headlineWrap: { flexGrow: 1, marginTop: -48 },
  headline: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', paddingTop: 56, paddingHorizontal: 16, paddingBottom: 16 },
  score: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  slantXL: { paddingRight: 8 },
  bar: { alignSelf: 'stretch', marginTop: 10 },
  stats: { marginTop: 12 },
  // A stat row's height (DESIGN.md 5.20).
  rowSpace: { height: 56 },
  buttons: { marginTop: 'auto' },
});

