import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SessionStoreService } from '../session/session-store.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionPoolService } from '../questions/question-pool.service';
import { EloService } from './elo.service';
import { SoloQuestionGenerator } from './solo-question.generator';
import {
  SoloSession,
  SoloQuestion,
  SoloAnswerResult,
  TIME_LIMITS,
  MIN_THINK_MS,
  DIFFICULTY_ELO,
} from './solo.types';
import { AnswerValidator } from '../questions/validators/answer.validator';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { XpService } from '../xp/xp.service';
import { XP_VALUES } from '../xp/xp.constants';
import { AnomalyFlagService } from '../common/anti-cheat/anomaly-flag.service';
import { PowersService } from '../powers/powers.service';

const SESSION_TTL = 7200; // 2h

/**
 * Cap on simultaneously served-but-unanswered questions retained per session.
 * Normal play holds at most ~2 (the on-screen question plus one prefetched).
 * The cap bounds memory for clients that repeatedly fetch /next without
 * answering; the oldest entries are evicted first and only ever discard
 * questions the user has long since moved past.
 */
const MAX_SERVED_QUESTIONS = 8;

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
    @Optional() private readonly configService?: ConfigService,
  ) {}

  private sessionKey(id: string) {
    return `solo:${id}`;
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
  ): Promise<{ session_id: string; user_elo: number }> {
    const profile = await this.supabaseService.getProfile(userId);
    if (!profile) throw new NotFoundException('User profile not found');

    const sessionId = crypto.randomUUID();
    this.logger.debug(
      JSON.stringify({ event: 'session_start', userId, userElo: profile.elo }),
    );
    const session: SoloSession = {
      id: sessionId,
      userId,
      userElo: profile.elo,
      currentElo: profile.elo,
      servedQuestions: {},
      questionsAnswered: 0,
      correctAnswers: 0,
      consecutiveCorrect: 0,
      maxStreak: 0,
      profileQuestionsAnswered: profile.questions_answered ?? 0,
      eloChanges: [],
      drawnQuestionIds: [],
      createdAt: new Date(),
    };
    await this.sessionStore.set(
      this.sessionKey(sessionId),
      session,
      SESSION_TTL,
    );
    return { session_id: sessionId, user_elo: profile.elo };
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
  }> {
    const session = await this.getSession(sessionId);
    if (session.userId !== userId) throw new ForbiddenException();

    const difficulty = this.eloService.getDifficultyForElo(session.currentElo);
    const seenIds = await this.supabaseService
      .getSeenQuestionIds(userId)
      .catch(() => [] as string[]);
    const question = await this.generator.generate(
      difficulty,
      session.currentElo,
      seenIds,
    );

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
    };
  }

  async submitAnswer(
    sessionId: string,
    userId: string,
    answer: string,
    questionId?: string,
  ): Promise<SoloAnswerResult> {
    const session = await this.getSession(sessionId);
    if (session.userId !== userId) throw new ForbiddenException();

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
    const elapsedMs = Date.now() - new Date(servedAt).getTime();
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
    const effectiveQuestionElo =
      question.question_elo ?? DIFFICULTY_ELO[question.difficulty];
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

    // Per-answer power audit (Monetization v2 Phase 4): pop the 50/50 marker
    // (if the player used one on this question) so it lands on the history row
    // and the anomaly flagger can discount assisted accuracy.
    const powerUsed = await this.powersService.takeAnswerPowers(
      userId,
      questionPoolId,
    );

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
        power_used: powerUsed,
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
    const eloLoopEnabled =
      (this.configService?.get<string>('ENABLE_QUESTION_ELO_LOOP') ??
        process.env.ENABLE_QUESTION_ELO_LOOP) === 'true';
    if (eloLoopEnabled && questionPoolId) {
      void this.supabaseService.updateQuestionElo(
        questionPoolId,
        eloBefore,
        correct,
        timedOut,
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
  }> {
    const session = await this.getSession(sessionId);
    if (session.userId !== userId) throw new ForbiddenException();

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

    // Quiz-completion Points drip (Monetization v2 Phase 4): idempotent per
    // session, capped/day in grant_quiz_drip, doubled+consumed if the
    // double_points power is armed. ≥5 answered gates 1-question farm sessions.
    if (session.questionsAnswered >= 5) {
      void this.powersService
        .grantSessionDrip(userId, sessionId, 'solo')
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
    // pick this run up. Fire-and-forget: never break session end on failure.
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

    return {
      questions_answered: session.questionsAnswered,
      correct_answers: session.correctAnswers,
      elo_start: session.userElo,
      elo_end: session.currentElo,
      elo_delta: session.currentElo - session.userElo,
      newly_unlocked: newlyUnlocked,
    };
  }
}
