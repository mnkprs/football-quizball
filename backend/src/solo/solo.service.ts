import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SessionStoreService } from '../session/session-store.service';
import { RedisService } from '../redis/redis.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionPoolService } from '../questions/question-pool.service';
import { EloService } from './elo.service';
import { SoloQuestionGenerator } from './solo-question.generator';
import {
  SoloSession,
  SoloQuestion,
  SoloAnswerResult,
  SoloMode,
  CareerEntry,
  SoloMatchMeta,
  TIME_LIMITS,
  MIN_THINK_MS,
  DIFFICULTY_ELO,
  SCORE_GAINS,
  SCORE_LOSS,
  SCORE_STREAK_BONUS,
  NORMAL_DIFFICULTIES,
  DIFFICULTY_FALLBACK_ORDER,
} from './solo.types';
import {
  HARDCORE_DRIP_POINTS,
  QUIZ_DRIP_POINTS,
} from '../powers/powers.constants';
import { AnswerValidator } from '../questions/validators/answer.validator';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { XpService } from '../xp/xp.service';
import { XP_VALUES } from '../xp/xp.constants';
import { AnomalyFlagService } from '../common/anti-cheat/anomaly-flag.service';
import { PowersService } from '../powers/powers.service';
import { shrinkProvisionalQuestionElo } from '../questions/config';

/**
 * ENABLE_QUESTION_ELO_LOOP gates BOTH directions of the question-Elo loop
 * (adversarial-sweep fix, PR #358 finding 2): the write-back AND the
 * learned-rating read path. While the loop ships dark, half-written
 * provisional ratings must not steer player ELO. The draw payload carries
 * elo_games (20260811020000) so the flag-ON read can additionally shrink
 * immature ratings toward the band seed — see shrinkProvisionalQuestionElo.
 */
function questionEloLoopEnabled(configService?: {
  get<T>(key: string): T | undefined;
}): boolean {
  return (
    (configService?.get<string>('ENABLE_QUESTION_ELO_LOOP') ??
      process.env.ENABLE_QUESTION_ELO_LOOP) === 'true'
  );
}

const SESSION_TTL = 7200; // 2h

/**
 * Cap on simultaneously served-but-unanswered questions retained per session.
 * Normal play holds at most ~2 (the on-screen question plus one prefetched).
 * The cap bounds memory for clients that repeatedly fetch /next without
 * answering; the oldest entries are evicted first and only ever discard
 * questions the user has long since moved past.
 */
const MAX_SERVED_QUESTIONS = 8;

/** Per-session lock: covers one answer/end request (LLM grading included). */
const SESSION_LOCK_TTL = 30;
const SESSION_LOCK_WAIT_MS = 5_000;

@Injectable()
export class SoloService {
  private readonly logger = new Logger(SoloService.name);

  constructor(
    private readonly sessionStore: SessionStoreService,
    private readonly supabaseService: SupabaseService,
    private readonly questionPoolService: QuestionPoolService,
    private readonly eloService: EloService,
    private readonly generator: SoloQuestionGenerator,
    private readonly answerValidator: AnswerValidator,
    private readonly achievementsService: AchievementsService,
    private readonly notificationsService: NotificationsService,
    private readonly xpService: XpService,
    private readonly anomalyFlagService: AnomalyFlagService,
    private readonly powersService: PowersService,
    private readonly redisService: RedisService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  private sessionKey(id: string) {
    return `solo:${id}`;
  }

  /**
   * Runs `fn` while holding the session's lock, so answer / end never
   * read-modify-write the same session blob at once (a retried answer racing
   * the original could otherwise grade twice and save the lower Score last).
   * A second request waits for the first; it is never refused — past the wait
   * it runs unlocked, as it did before the lock existed.
   */
  private async withSessionLock<T>(
    sessionId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const lockKey = `solo:lock:${sessionId}`;
    const deadline = Date.now() + SESSION_LOCK_WAIT_MS;
    let token = await this.redisService.acquireLockToken(
      lockKey,
      SESSION_LOCK_TTL,
    );
    while (!token && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      token = await this.redisService.acquireLockToken(
        lockKey,
        SESSION_LOCK_TTL,
      );
    }
    try {
      return await fn();
    } finally {
      if (token)
        await this.redisService
          .releaseLockToken(lockKey, token)
          .catch(() => undefined);
    }
  }

  private answerResultKey(sessionId: string, questionId: string) {
    return `solo:${sessionId}:answer:${questionId}`;
  }

  private async checkLeaderboardDisplacement(
    userId: string,
    oldElo: number,
    newElo: number,
  ): Promise<void> {
    // Only check if ELO actually increased
    if (newElo <= oldElo) return;

    const top10 = await this.supabaseService.getLeaderboard(10);

    // Find the user directly displaced: highest ELO in top 10 that is
    // below newElo but was above oldElo (i.e., someone we actually passed)
    const displaced = top10.find(
      (entry) =>
        entry.id !== userId && entry.elo < newElo && entry.elo >= oldElo,
    );

    if (!displaced) return;

    // Dedup: check if we already notified this user about being displaced by us recently
    const existing = await this.supabaseService.client
      .from('notifications')
      .select('id')
      .eq('user_id', displaced.id)
      .eq('type', 'leaderboard_displaced')
      .gte('created_at', new Date(Date.now() - 24 * 3600000).toISOString())
      .limit(1);

    if (existing.data && existing.data.length > 0) return;

    const profile = await this.supabaseService.getProfile(userId);
    const username = profile?.username ?? 'Someone';

    await this.notificationsService.create({
      userId: displaced.id,
      type: 'leaderboard_displaced',
      title: `You were overtaken on Solo!`,
      body: `${username} passed you with ${newElo} ELO`,
      icon: '🏆',
      route: '/leaderboard',
      metadata: { displacedBy: userId, displacedByName: username, newElo },
    });
  }

  private async getSession(sessionId: string): Promise<SoloSession> {
    const session = await this.sessionStore.get<SoloSession>(
      this.sessionKey(sessionId),
    );
    if (!session)
      throw new NotFoundException('Solo session not found or expired');
    return this.normalizeServedQuestions(session);
  }

  /**
   * Backfills {@link SoloSession.servedQuestions} for sessions created before
   * the single-slot → keyed-map migration. Folds any legacy `currentQuestion`
   * into the map and clears the deprecated fields, so all downstream code deals
   * only with `servedQuestions`. In-memory only; persisted on the next write.
   */
  private normalizeServedQuestions(session: SoloSession): SoloSession {
    if (!session.servedQuestions) session.servedQuestions = {};
    if (
      session.currentQuestion?.id &&
      !session.servedQuestions[session.currentQuestion.id]
    ) {
      session.servedQuestions[session.currentQuestion.id] = {
        question: session.currentQuestion,
        servedAt: session.servedAt
          ? new Date(session.servedAt).toISOString()
          : new Date().toISOString(),
      };
    }
    session.currentQuestion = null;
    session.servedAt = null;
    return session;
  }

  /**
   * Records a freshly served question in the session, keyed by id, evicting the
   * oldest beyond {@link MAX_SERVED_QUESTIONS}. Crucially it does NOT remove
   * other served-but-unanswered questions, so prefetching the next question
   * leaves the question currently on screen answerable.
   */
  private recordServedQuestion(
    session: SoloSession,
    question: SoloQuestion,
  ): void {
    if (!session.servedQuestions) session.servedQuestions = {};
    session.servedQuestions[question.id] = {
      question,
      servedAt: new Date().toISOString(),
    };
    const ids = Object.keys(session.servedQuestions);
    if (ids.length > MAX_SERVED_QUESTIONS) {
      ids
        .sort(
          (a, b) =>
            new Date(session.servedQuestions[a].servedAt).getTime() -
            new Date(session.servedQuestions[b].servedAt).getTime(),
        )
        .slice(0, ids.length - MAX_SERVED_QUESTIONS)
        .forEach((id) => delete session.servedQuestions[id]);
    }
  }

  /**
   * Finds the served question a submission targets. With an explicit
   * `questionId`, returns that exact served entry (or null if it was already
   * answered / never served). Without one (legacy/old client), returns the
   * most-recently-served unanswered question to preserve single-slot behavior.
   */
  private resolveServedQuestion(
    session: SoloSession,
    questionId?: string,
  ): { id: string; question: SoloQuestion; servedAt: string } | null {
    const map = session.servedQuestions ?? {};
    if (questionId) {
      const entry = map[questionId];
      return entry
        ? { id: questionId, question: entry.question, servedAt: entry.servedAt }
        : null;
    }
    let latest: {
      id: string;
      question: SoloQuestion;
      servedAt: string;
    } | null = null;
    for (const [id, entry] of Object.entries(map)) {
      if (
        !latest ||
        new Date(entry.servedAt).getTime() > new Date(latest.servedAt).getTime()
      ) {
        latest = { id, question: entry.question, servedAt: entry.servedAt };
      }
    }
    return latest;
  }

  /** Benign no-op result for a duplicate/stale submit (no ELO, no consumption). */
  private alreadyAnsweredResult(session: SoloSession): SoloAnswerResult {
    return {
      correct: false,
      timed_out: false,
      correct_answer: '',
      explanation: '',
      elo_before: session.currentElo,
      elo_after: session.currentElo,
      elo_change: 0,
      questions_answered: session.questionsAnswered,
      correct_answers: session.correctAnswers,
      already_answered: true,
    };
  }

  async startSession(
    userId: string,
    mode: SoloMode = 'hardcore',
  ): Promise<{
    session_id: string;
    user_elo: number;
    mode: SoloMode;
    /** Normal mode: an unfired 2x reserved in a PREVIOUS session is still
     *  armed and will fire on this session's first correct answer — the
     *  client needs this to render the armed banner truthfully. */
    double_armed?: boolean;
  }> {
    const profile = await this.supabaseService.getProfile(userId);
    if (!profile) throw new NotFoundException('User profile not found');

    const sessionId = crypto.randomUUID();
    this.logger.debug(
      JSON.stringify({
        event: 'session_start',
        userId,
        userElo: profile.elo,
        mode,
      }),
    );
    const session: SoloSession = {
      id: sessionId,
      userId,
      mode,
      userElo: profile.elo,
      currentElo: profile.elo,
      sessionScore: 0,
      servedQuestions: {},
      questionsAnswered: 0,
      correctAnswers: 0,
      consecutiveCorrect: 0,
      maxStreak: 0,
      profileQuestionsAnswered: profile.questions_answered ?? 0,
      eloChanges: [],
      drawnQuestionIds: [],
      answersAudit: mode === 'normal' ? [] : undefined,
      createdAt: new Date(),
    };
    await this.sessionStore.set(
      this.sessionKey(sessionId),
      session,
      SESSION_TTL,
    );
    const doubleArmed =
      mode === 'normal'
        ? await this.powersService.isDoubleArmed(userId).catch(() => false)
        : false;
    return {
      session_id: sessionId,
      user_elo: profile.elo,
      mode,
      ...(mode === 'normal' ? { double_armed: doubleArmed } : {}),
    };
  }

  /** Pre-split sessions carry no mode — they ARE the ELO mode. */
  private modeOf(session: SoloSession): SoloMode {
    return session.mode ?? 'hardcore';
  }

  async getNextQuestion(
    sessionId: string,
    userId: string,
  ): Promise<{
    question_id: string;
    question_text: string;
    category: string;
    difficulty: string;
    points: number;
    time_limit: number;
    questions_answered: number;
    current_elo: number;
    /** Normal mode only: the 4 shuffled options. */
    options?: string[];
    /** Normal mode only: running session Score. */
    session_score?: number;
    /** LOGO_QUIZ crest / PLAYER_ID portrait. */
    image_url?: string;
    /** PLAYER_ID — the club career rail the body renders instead of text. */
    career_path?: CareerEntry[];
    /** GUESS_SCORE — match card teams + competition/date (never the score). */
    match_meta?: SoloMatchMeta;
  }> {
    const session = await this.getSession(sessionId);
    if (session.userId !== userId) throw new ForbiddenException();
    const mode = this.modeOf(session);

    const seenIds = await this.supabaseService
      .getSeenQuestionIds(userId)
      .catch(() => [] as string[]);

    let question: SoloQuestion;
    if (mode === 'normal') {
      question = await this.drawNormalQuestion(session, seenIds);
    } else {
      const difficulty = this.eloService.getDifficultyForElo(
        session.currentElo,
      );
      question = await this.generator.generate(
        difficulty,
        session.currentElo,
        seenIds,
      );
      // Serve-time sidecar BEFORE the question reaches the client: a question
      // served into a hardcore run can never be 50/50'd or letter-revealed,
      // even via a forged mode param (advisory §1 — the guard the logo quiz
      // has and solo previously lacked).
      await this.powersService.markServedHardcoreSolo(userId, question.id);
    }

    this.recordServedQuestion(session, question);
    session.drawnQuestionIds.push(question.id);
    await this.sessionStore.set(
      this.sessionKey(sessionId),
      session,
      SESSION_TTL,
    );

    // Fire-and-forget: record this question as seen for user dedup
    void this.supabaseService
      .recordSeenQuestion(userId, question.id)
      .catch((err) =>
        this.logger.warn(
          `[getNextQuestion] recordSeenQuestion failed: ${err?.message}`,
        ),
      );

    return {
      question_id: question.id,
      question_text: question.question_text,
      category: question.category,
      difficulty: question.difficulty,
      points: question.points,
      time_limit: TIME_LIMITS[question.difficulty],
      questions_answered: session.questionsAnswered,
      current_elo: session.currentElo,
      ...(mode === 'normal'
        ? {
            options: question.options,
            session_score: session.sessionScore ?? 0,
          }
        : {}),
      ...this.publicQuestionMeta(question),
    };
  }

  /**
   * Renderable slice of a served question's payload.
   *
   * Hardcore draws walk SOLO_DRAW_CATEGORY_ORDER past HISTORY into PLAYER_ID /
   * LOGO_QUIZ / GUESS_SCORE whenever a difficulty tier is dry, and those
   * bodies render from `meta` + the crest rather than from `question_text`.
   * The response previously carried neither, so a PLAYER_ID draw arrived with
   * an empty career rail and a LOGO_QUIZ draw with no crest.
   *
   * Whitelisted field-by-field, never spread: the raw pool `meta` also holds
   * GUESS_SCORE's `home_score`/`away_score` — the answer — plus PLAYER_ID's
   * `position`/`nationality` hints the body doesn't show.
   */
  private publicQuestionMeta(question: SoloQuestion): {
    image_url?: string;
    career_path?: CareerEntry[];
    match_meta?: SoloMatchMeta;
  } {
    const meta = question.meta;
    const career = Array.isArray(meta?.['career'])
      ? (meta['career'] as CareerEntry[])
      : undefined;
    const matchMeta = meta?.['home_team']
      ? {
          home_team: meta['home_team'] as string,
          away_team: meta['away_team'] as string,
          competition: meta['competition'] as string,
          date: meta['date'] as string,
        }
      : undefined;
    return {
      ...(question.image_url ? { image_url: question.image_url } : {}),
      ...(career?.length ? { career_path: career } : {}),
      ...(matchMeta ? { match_meta: matchMeta } : {}),
    };
  }

  /**
   * Normal mode's draw: difficulty picked uniformly at random (deliberately
   * NOT ELO-adaptive), pool-only, and must be MCQ-shaped (correct_answer +
   * ≥3 wrong_choices) to serve 4 options. Non-MCQ draws are skipped but kept
   * in drawnQuestionIds so endSession returns them to the pool.
   *
   * A rolled difficulty NEVER dead-ends: if its tier is dry we walk DOWN the
   * ladder within the same attempt and score by the difficulty actually
   * served. EXPERT in particular has no seeding slot for the MC categories
   * (CATEGORY_DIFFICULTY_SLOTS stops at HARD), so without the walk-down a
   * quarter of all rolls would come back empty and a run of them would 503
   * mid-session — with no LLM fallback to rescue it (unlike the hardcore
   * path, whose generator falls back when the pool is empty).
   */
  private async drawNormalQuestion(
    session: SoloSession,
    seenIds: string[],
  ): Promise<SoloQuestion> {
    const exclude = [...seenIds];
    // Ids drawn (and thus marked used) but rejected as non-MCQ. Tracked
    // locally as well as on the session because the session mutation is
    // DISCARDED on the throw path below — the caller persists it only on
    // success — which would strand those rows as used=true forever.
    const skipped: string[] = [];
    for (let attempt = 0; attempt < 5; attempt++) {
      const rolled =
        NORMAL_DIFFICULTIES[
          Math.floor(Math.random() * NORMAL_DIFFICULTIES.length)
        ];
      let drawn: Awaited<
        ReturnType<typeof this.questionPoolService.drawOneForSoloMc>
      > = null;
      let difficulty = rolled;
      for (const tier of DIFFICULTY_FALLBACK_ORDER.slice(
        DIFFICULTY_FALLBACK_ORDER.indexOf(rolled),
      )) {
        drawn = await this.questionPoolService.drawOneForSoloMc(tier, exclude);
        if (drawn) {
          difficulty = tier;
          break;
        }
      }
      if (!drawn) continue;
      const wrongChoices = drawn.wrong_choices ?? [];
      if (wrongChoices.length < 3 || !drawn.correct_answer) {
        // Not MCQ-shaped — return it to the pool at session end and redraw.
        skipped.push(drawn.id);
        session.drawnQuestionIds.push(drawn.id);
        exclude.push(drawn.id);
        continue;
      }
      const options = this.shuffle([
        drawn.correct_answer,
        ...wrongChoices.slice(0, 3),
      ]);
      return {
        id: drawn.id,
        question_text: drawn.question_text,
        correct_answer: drawn.correct_answer,
        explanation: drawn.explanation ?? '',
        difficulty,
        difficulty_factor: 0.5,
        category: drawn.category,
        points: drawn.points,
        question_elo: drawn.question_elo,
        elo_games: drawn.elo_games,
        wrong_choices: wrongChoices.slice(0, 3),
        options,
      };
    }
    // Give the rejected rows back before bailing — the session mutation that
    // would have returned them at endSession dies with this request.
    if (skipped.length > 0) {
      await this.questionPoolService
        .returnUnansweredToPool(skipped)
        .catch((err) =>
          this.logger.warn(
            `[drawNormalQuestion] returnUnansweredToPool failed: ${err?.message}`,
          ),
        );
    }
    throw new ServiceUnavailableException('no_mcq_questions_available');
  }

  private shuffle<T>(arr: T[]): T[] {
    const out = [...arr];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  async submitAnswer(
    sessionId: string,
    userId: string,
    answer: string,
    questionId?: string,
  ): Promise<SoloAnswerResult> {
    // Timed from arrival, so waiting behind the lock never makes an answer late.
    const receivedAt = Date.now();
    return this.withSessionLock(sessionId, async () => {
      const session = await this.getSession(sessionId);
      if (session.userId !== userId) throw new ForbiddenException();
      // A repeat of an already-graded question (e.g. a retry after a dropped
      // connection) gets the first grade back instead of being graded again.
      // A question that is served right now is always graded fresh.
      const resultKey = questionId
        ? this.answerResultKey(sessionId, questionId)
        : null;
      if (resultKey && !session.servedQuestions[questionId!]) {
        const prior = await this.redisService.get<SoloAnswerResult>(resultKey);
        if (prior) return prior;
      }
      const result = await this.gradeAnswer(
        session,
        sessionId,
        userId,
        answer,
        receivedAt,
        questionId,
      );
      if (resultKey && !result.rejected_too_fast && !result.already_answered) {
        await this.redisService.set(resultKey, result, SESSION_TTL);
      }
      return result;
    });
  }

  private async gradeAnswer(
    session: SoloSession,
    sessionId: string,
    userId: string,
    answer: string,
    receivedAt: number,
    questionId?: string,
  ): Promise<SoloAnswerResult> {

    // Resolve which served question this submission targets. New clients send
    // the question_id they are answering, so prefetching the next question can
    // never misdirect the grade. Old app versions omit it — fall back to the
    // most-recently-served question (the legacy single-slot semantics).
    const served = this.resolveServedQuestion(session, questionId);
    if (!served) {
      // New client whose question_id is no longer served → an already-answered
      // duplicate/stale submit: a benign no-op, not a user-facing error. Old
      // client (no id) with nothing served → genuinely empty session.
      if (questionId) return this.alreadyAnsweredResult(session);
      throw new BadRequestException('No active question');
    }
    const { id: servedId, question, servedAt } = served;

    const timeLimit = TIME_LIMITS[question.difficulty];
    const elapsedMs = receivedAt - new Date(servedAt).getTime();
    const elapsed = elapsedMs / 1000;
    // 3s grace absorbs mobile cellular jitter on otherwise on-time submissions.
    const timedOut = answer === 'TIMEOUT' || elapsed > timeLimit + 3;

    // Anti-bot: reject submissions below the per-difficulty minimum think time.
    // The question stays served (its servedQuestions entry is left intact), no DB
    // writes happen, and no ELO changes — the client is expected to retry at
    // human speed. We still log the event so the anomaly flagger sees the
    // pattern for this user.
    const minThinkMs = MIN_THINK_MS[question.difficulty];
    if (!timedOut && answer !== 'TIMEOUT' && elapsedMs < minThinkMs) {
      this.logger.warn(
        JSON.stringify({
          event: 'answer_too_fast',
          userId,
          difficulty: question.difficulty,
          elapsedMs,
          minThinkMs,
        }),
      );
      return {
        correct: false,
        timed_out: false,
        correct_answer: '', // deliberately withheld — don't hand the bot the answer
        explanation: '',
        elo_before: session.currentElo,
        elo_after: session.currentElo,
        elo_change: 0,
        questions_answered: session.questionsAnswered,
        correct_answers: session.correctAnswers,
        rejected_too_fast: true,
      };
    }

    // Normal mode: ±Score, no ELO, exact-match grading against the served
    // options. Hardcore continues below on the pre-split ELO path.
    if (this.modeOf(session) === 'normal') {
      return this.scoreNormalAnswer(
        session,
        sessionId,
        userId,
        servedId,
        question,
        answer,
        timedOut,
        elapsed,
      );
    }

    let correct = false;
    if (!timedOut) {
      correct = await this.answerValidator.validateAsync(
        {
          correct_answer: question.correct_answer,
          category: question.category,
        } as any,
        answer,
      );
    }

    const eloBefore = session.currentElo;
    const totalQuestionsAnswered =
      session.profileQuestionsAnswered + session.questionsAnswered;
    // Learned ratings apply only when the loop flag is ON — see
    // questionEloLoopEnabled — and are maturity-shrunk before they steer
    // player ELO: effective = bandSeed + (learned − bandSeed) ×
    // min(1, elo_games / MATURE_ELO_GAMES), so a provisional rating walks in
    // from the flat band seed as rated games accumulate (formula owned by
    // shrinkProvisionalQuestionElo). Missing elo_games (LLM-fallback ids,
    // pre-20260811020000 draws, old serialized sessions) counts as 0 —
    // i.e. the band seed, the safe prior.
    const bandSeed = DIFFICULTY_ELO[question.difficulty];
    const effectiveQuestionElo =
      questionEloLoopEnabled(this.configService) &&
      question.question_elo != null
        ? shrinkProvisionalQuestionElo(
            bandSeed,
            question.question_elo,
            question.elo_games,
          )
        : bandSeed;
    const eloChange = this.eloService.calculateWithQuestionElo(
      eloBefore,
      effectiveQuestionElo,
      correct,
      timedOut,
      totalQuestionsAnswered,
    );
    const eloAfter = this.eloService.applyChange(eloBefore, eloChange);

    session.currentElo = eloAfter;
    session.questionsAnswered += 1;
    if (correct) {
      session.correctAnswers += 1;
      session.consecutiveCorrect += 1;
      if (session.consecutiveCorrect > session.maxStreak) {
        session.maxStreak = session.consecutiveCorrect;
      }
    } else {
      session.consecutiveCorrect = 0;
    }
    session.eloChanges.push(eloChange);
    delete session.servedQuestions[servedId];

    // Pool questions have UUID ids; LLM-fallback questions have synthetic ids starting with 'solo-'.
    // Only pass pool UUIDs to avoid FK violations on elo_history.question_id.
    const questionPoolId = question.id?.startsWith('solo-')
      ? null
      : (question.id ?? null);

    // Hardcore is the powers-free ELO mode (advisory §1): the serve-time
    // sidecar blocks every per-question power server-side, so no marker can
    // exist — and the commit unconditionally records power_used = NULL.
    // (Powers audit for normal mode lives in solo_normal_sessions.answers.)

    // Atomic DB write: updates elo + inserts history in a single transaction
    await Promise.all([
      this.sessionStore.set(this.sessionKey(sessionId), session, SESSION_TTL),
      this.supabaseService.commitSoloAnswer({
        user_id: userId,
        elo_before: eloBefore,
        elo_after: eloAfter,
        elo_change: eloChange,
        difficulty: question.difficulty,
        correct,
        timed_out: timedOut,
        question_id: questionPoolId,
        power_used: null,
      }),
    ]);

    // Fire-and-forget per-question outcome counter bump.
    void this.supabaseService
      .recordAnswerOutcome(
        questionPoolId,
        correct,
        timedOut,
        Math.round(elapsed * 1000),
      )
      .catch(() => {});

    // Fire-and-forget question-side ELO write-back (flag-gated, default off).
    // Uses eloBefore — the answerer's ELO before this answer. Pool questions
    // only (synthetic 'solo-' ids resolve to null questionPoolId).
    //
    // Timeout evidence semantics (PR #358 review): an ENGAGED timeout — a real
    // answer was typed and submitted, just past the deadline (never the
    // client's no-answer 'TIMEOUT' sentinel) — is difficulty signal, and the
    // RPC scores it as a weighted question win (0.5). AFK/no-answer timeouts
    // carry none and stay out; the RPC's own guard is authoritative, this
    // skip just saves the round trip.
    const eloLoopEnabled = questionEloLoopEnabled(this.configService);
    const engagedTimeout =
      timedOut && answer !== 'TIMEOUT' && answer.trim().length > 0;
    if (eloLoopEnabled && questionPoolId && (!timedOut || engagedTimeout)) {
      void this.supabaseService.updateQuestionElo(
        questionPoolId,
        eloBefore,
        correct,
        timedOut,
        engagedTimeout,
      );
    }

    // Fire-and-forget anomaly check — only runs for HARD/EXPERT answers (the
    // flagger short-circuits below that). Gameplay is never blocked even if
    // the flagger throws.
    if (question.difficulty === 'HARD' || question.difficulty === 'EXPERT') {
      void this.anomalyFlagService.checkSustainedAccuracy(userId, 'solo');
    }

    // Award XP for the answer (and streak bonus on correct). Non-critical: failures fall through with zeros.
    const xpResult = await this.xpService.awardForAnswer(
      userId,
      correct,
      'solo',
    );
    let streakBonusAmount: number | undefined;
    if (correct) {
      const streakResult = await this.xpService.awardStreakBonus(
        userId,
        session.consecutiveCorrect,
        'solo',
      );
      if (streakResult) {
        streakBonusAmount = streakResult.xp_gained;
        xpResult.total_xp = streakResult.total_xp;
        xpResult.level = streakResult.level;
        xpResult.leveled_up = xpResult.leveled_up || streakResult.leveled_up;
      }
    }

    this.logger.debug(
      JSON.stringify({
        event: 'answer_submitted',
        userId,
        correct,
        timedOut,
        difficulty: question.difficulty,
        elo_change: eloChange,
        elo_after: eloAfter,
      }),
    );

    return {
      correct,
      timed_out: timedOut,
      correct_answer: question.correct_answer,
      explanation: question.explanation,
      elo_before: eloBefore,
      elo_after: eloAfter,
      elo_change: eloChange,
      questions_answered: session.questionsAnswered,
      correct_answers: session.correctAnswers,
      xp: {
        xp_gained: xpResult.xp_gained + (streakBonusAmount ?? 0),
        total_xp: xpResult.total_xp,
        level: xpResult.level,
        leveled_up: xpResult.leveled_up,
        ...(streakBonusAmount ? { streak_bonus: streakBonusAmount } : {}),
      },
    };
  }

  /**
   * Normal mode's ±Score answer path (advisory §1). Grading is exact-match
   * against the served options (they're server-authored strings, so string
   * equality IS correctness — no LLM validation). Gains are difficulty-scaled
   * (+2/+4/+7/+10) plus one-time streak bonuses; losses are a flat −2 with the
   * session floored at 0. A pending 2x arm fires on the first correct answer,
   * doubling that answer's whole gain — losses are never doubled. Nothing here
   * touches ELO, elo_history, or the anomaly flagger: the weekly ladder is a
   * non-rating with cosmetic prizes, and its audit trail (incl. power_used)
   * is persisted per-session by commit_solo_normal_session.
   */
  private async scoreNormalAnswer(
    session: SoloSession,
    sessionId: string,
    userId: string,
    servedId: string,
    question: SoloQuestion,
    answer: string,
    timedOut: boolean,
    elapsed: number,
  ): Promise<SoloAnswerResult> {
    const correct =
      !timedOut && answer.trim() === question.correct_answer.trim();

    session.questionsAnswered += 1;
    let streakBonus = 0;
    if (correct) {
      session.correctAnswers += 1;
      session.consecutiveCorrect += 1;
      if (session.consecutiveCorrect > session.maxStreak) {
        session.maxStreak = session.consecutiveCorrect;
      }
      streakBonus = SCORE_STREAK_BONUS[session.consecutiveCorrect] ?? 0;
    } else {
      session.consecutiveCorrect = 0;
    }

    let doubleFiredNow = false;
    let delta: number;
    if (correct) {
      let gain = SCORE_GAINS[question.difficulty] + streakBonus;
      doubleFiredNow = await this.powersService.fireDoubleIfArmed(userId);
      if (doubleFiredNow) {
        gain *= 2;
        session.doubleFired = true;
      }
      delta = gain;
    } else {
      delta = -SCORE_LOSS;
    }

    const scoreBefore = session.sessionScore ?? 0;
    const scoreAfter = Math.max(0, scoreBefore + delta);
    const applied = scoreAfter - scoreBefore;
    session.sessionScore = scoreAfter;
    delete session.servedQuestions[servedId];

    const questionPoolId = question.id?.startsWith('solo-')
      ? null
      : (question.id ?? null);

    // Per-answer power audit — normal answers never write elo_history, so the
    // 50/50 marker (and a fired 2x) land in the session audit instead.
    const powerUsed = await this.powersService.takeAnswerPowers(
      userId,
      questionPoolId,
    );
    const auditPowers = [
      ...(powerUsed ?? []),
      ...(doubleFiredNow ? ['double_points'] : []),
    ];
    session.answersAudit = [
      ...(session.answersAudit ?? []),
      {
        question_id: questionPoolId,
        difficulty: question.difficulty,
        correct,
        timed_out: timedOut,
        score_change: applied,
        ...(auditPowers.length ? { power_used: auditPowers } : {}),
      },
    ];

    await this.sessionStore.set(
      this.sessionKey(sessionId),
      session,
      SESSION_TTL,
    );

    // Fire-and-forget per-question outcome counter bump (mode-agnostic stats).
    void this.supabaseService
      .recordAnswerOutcome(
        questionPoolId,
        correct,
        timedOut,
        Math.round(elapsed * 1000),
      )
      .catch(() => {});

    // XP mirrors the hardcore path — engagement rewards are mode-agnostic.
    const xpResult = await this.xpService.awardForAnswer(
      userId,
      correct,
      'solo',
    );
    let streakBonusXp: number | undefined;
    if (correct) {
      const streakResult = await this.xpService.awardStreakBonus(
        userId,
        session.consecutiveCorrect,
        'solo',
      );
      if (streakResult) {
        streakBonusXp = streakResult.xp_gained;
        xpResult.total_xp = streakResult.total_xp;
        xpResult.level = streakResult.level;
        xpResult.leveled_up = xpResult.leveled_up || streakResult.leveled_up;
      }
    }

    this.logger.debug(
      JSON.stringify({
        event: 'answer_submitted',
        userId,
        mode: 'normal',
        correct,
        timedOut,
        difficulty: question.difficulty,
        score_change: applied,
        session_score: scoreAfter,
        double_fired: doubleFiredNow,
      }),
    );

    return {
      correct,
      timed_out: timedOut,
      correct_answer: question.correct_answer,
      explanation: question.explanation,
      elo_before: session.currentElo,
      elo_after: session.currentElo,
      elo_change: 0,
      questions_answered: session.questionsAnswered,
      correct_answers: session.correctAnswers,
      score_change: applied,
      session_score: scoreAfter,
      ...(streakBonus ? { score_streak_bonus: streakBonus } : {}),
      ...(doubleFiredNow ? { double_fired: true } : {}),
      xp: {
        xp_gained: xpResult.xp_gained + (streakBonusXp ?? 0),
        total_xp: xpResult.total_xp,
        level: xpResult.level,
        leveled_up: xpResult.leveled_up,
        ...(streakBonusXp ? { streak_bonus: streakBonusXp } : {}),
      },
    };
  }

  async endSession(
    sessionId: string,
    userId: string,
  ): Promise<{
    questions_answered: number;
    correct_answers: number;
    elo_start: number;
    elo_end: number;
    elo_delta: number;
    newly_unlocked: Array<{
      id: string;
      name: string;
      description: string;
      icon: string;
      category: string;
    }>;
    /** Normal mode only. */
    session_score?: number;
    week_score?: number;
    mode?: SoloMode;
  }> {
    // Locked: an in-flight answer saves its Score before the weekly commit reads it.
    return this.withSessionLock(sessionId, () =>
      this.finishSession(sessionId, userId),
    );
  }

  private async finishSession(sessionId: string, userId: string) {
    const session = await this.getSession(sessionId);
    if (session.userId !== userId) throw new ForbiddenException();
    const mode = this.modeOf(session);

    // Normal mode: persist the session + accumulate the weekly ladder (the
    // RPC is idempotent per session id). Awaited — the end screen shows the
    // weekly total. Runs first and a failure keeps the session, so a retried
    // End can still commit without repeating the side effects below.
    let weekScore: number | undefined;
    if (mode === 'normal') {
      // Three tries: a client that never repeats End (the released web app)
      // would otherwise lose the whole run to one blip.
      for (let attempt = 1; ; attempt++) {
        try {
          const committed = await this.supabaseService.commitSoloNormalSession({
            user_id: userId,
            session_id: sessionId,
            score: session.sessionScore ?? 0,
            questions_answered: session.questionsAnswered,
            correct_answers: session.correctAnswers,
            max_streak: session.maxStreak,
            answers: session.answersAudit ?? [],
          });
          weekScore = committed.week_score;
          break;
        } catch (err) {
          this.logger.error(
            `[endSession] commitSoloNormalSession failed (try ${attempt} of 3): ${(err as Error)?.message}`,
          );
          if (attempt === 3) throw err;
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
    }

    // Return drawn questions to pool so they can be reused in future sessions
    if (session.drawnQuestionIds.length > 0) {
      const returned = await this.questionPoolService.returnUnansweredToPool(
        session.drawnQuestionIds,
      );
      if (returned > 0) {
        this.logger.debug(
          `[endSession] Returned ${returned} questions to pool for reuse`,
        );
      }
    }

    // Increment games_played
    await this.supabaseService.incrementGamesPlayed(
      userId,
      session.questionsAnswered,
      session.correctAnswers,
    );

    // Award XP for completing a solo session
    await this.xpService.award(
      userId,
      'solo_complete',
      XP_VALUES.SOLO_COMPLETE,
      { mode: 'solo' },
    );

    // Quiz-completion Points drip (idempotent per session, shared daily cap in
    // grant_quiz_drip). Normal: +5, gated on ≥5 ANSWERED, doubled only if a 2x
    // FIRED this session (the arm itself carries across sessions). Hardcore:
    // +8 no-powers compensation, gated on ≥5 CORRECT — free text accepts any
    // string, so an answered-count gate would be farmable with garbage
    // submissions (advisory §1).
    if (mode === 'normal') {
      if (session.questionsAnswered >= 5) {
        void this.powersService
          .grantSessionDrip(userId, sessionId, 'solo', {
            amount: QUIZ_DRIP_POINTS,
            doubled: session.doubleFired === true,
          })
          .catch(() => {});
      }
    } else if (session.correctAnswers >= 5) {
      void this.powersService
        .grantSessionDrip(userId, sessionId, 'solo_hardcore', {
          amount: HARDCORE_DRIP_POINTS,
        })
        .catch(() => {});
    }

    await this.sessionStore.del(this.sessionKey(sessionId));

    // Check achievements
    let newlyUnlocked: Array<{
      id: string;
      name: string;
      description: string;
      icon: string;
      category: string;
    }> = [];
    try {
      const profile = await this.supabaseService.getProfile(userId);
      if (profile) {
        const accuracy =
          session.questionsAnswered > 0
            ? Math.round(
                (session.correctAnswers / session.questionsAnswered) * 100,
              )
            : 0;

        const { current_daily_streak: dailyStreak } =
          await this.supabaseService.updateDailyStreak(userId);
        // Daily streak XP is awarded centrally inside updateDailyStreak (once/day, any mode)
        const totalQuestions =
          await this.supabaseService.incrementTotalQuestions(
            userId,
            session.questionsAnswered,
          );
        const currentStreak =
          await this.supabaseService.getCorrectStreak(userId);
        await this.supabaseService.updateMaxCorrectStreak(
          userId,
          currentStreak,
        );
        const modesPlayed = await this.supabaseService.addModePlayed(
          userId,
          'solo',
        );
        const perfectSession =
          session.questionsAnswered >= 5 &&
          session.correctAnswers === session.questionsAnswered;

        const awardedIds = await this.achievementsService.checkAndAward(
          userId,
          {
            currentElo: session.currentElo,
            soloGamesPlayed: profile.games_played,
            soloAccuracy: accuracy,
            currentStreak,
            maxCorrectStreak: currentStreak,
            dailyStreak,
            totalQuestionsAllModes: totalQuestions,
            modesPlayed,
            perfectSoloSession: perfectSession,
          },
        );
        newlyUnlocked = await this.achievementsService.getByIds(awardedIds);

        // Fire-and-forget: send achievement notifications
        for (const ach of newlyUnlocked) {
          void this.notificationsService
            .create({
              userId,
              type: 'achievement_unlocked',
              title: 'Achievement unlocked!',
              body: `${ach.name} — ${ach.description}`,
              icon: ach.icon || '🏅',
              route: '/profile',
              metadata: { achievementId: ach.id, achievementName: ach.name },
              skipPush: true,
            })
            .catch((err) =>
              this.logger.warn(
                `[endSession] achievement notification failed: ${err?.message}`,
              ),
            );
        }
      }
    } catch {
      /* don't break session end if achievements fail */
    }

    // Fire-and-forget: check leaderboard displacement (once per session, not per answer)
    if (session.currentElo !== session.userElo) {
      void this.checkLeaderboardDisplacement(
        userId,
        session.userElo,
        session.currentElo,
      ).catch((err) =>
        this.logger.warn(
          `[endSession] leaderboard displacement check failed: ${err?.message}`,
        ),
      );
    }

    this.logger.debug(
      JSON.stringify({
        event: 'session_end',
        userId,
        questionsAnswered: session.questionsAnswered,
        correctAnswers: session.correctAnswers,
        elo_start: session.userElo,
        elo_end: session.currentElo,
        elo_delta: session.currentElo - session.userElo,
      }),
    );

    // Append to solo_session_summaries so the Daily Records matview can
    // pick this run up. Hardcore (ELO) sessions only — normal sessions are
    // recorded in solo_normal_sessions by the weekly commit instead.
    if (mode !== 'normal') {
      void this.supabaseService
        .insertSoloSessionSummary({
          user_id: userId,
          mode: 'solo',
          questions_answered: session.questionsAnswered,
          correct_count: session.correctAnswers,
          max_streak: session.maxStreak,
          elo_delta: session.currentElo - session.userElo,
        })
        .catch((err) =>
          this.logger.warn(
            `[endSession] solo_session_summaries insert failed: ${err?.message}`,
          ),
        );
    }

    return {
      questions_answered: session.questionsAnswered,
      correct_answers: session.correctAnswers,
      elo_start: session.userElo,
      elo_end: session.currentElo,
      elo_delta: session.currentElo - session.userElo,
      newly_unlocked: newlyUnlocked,
      ...(mode === 'normal'
        ? {
            mode,
            session_score: session.sessionScore ?? 0,
            ...(weekScore !== undefined ? { week_score: weekScore } : {}),
          }
        : {}),
    };
  }
}
