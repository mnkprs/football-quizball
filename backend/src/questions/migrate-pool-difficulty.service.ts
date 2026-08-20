import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionsService } from './questions.service';
import { QuestionValidator } from './validators/question.validator';
import type { GeneratedQuestion, QuestionCategory } from './question.types';
import type { Difficulty } from './config';
import { GENERATION_VERSION } from './config/generation-version.config';
import {
  MATURE_ELO_GAMES,
  isEloRecalibratable,
} from './config/question-elo.config';
import {
  ThresholdConfigService,
  type ScoreThresholds,
} from './threshold-config.service';

const PAGE_SIZE = 1000;

/**
 * Local mirror of DIFFICULTY_ELO from solo/solo.types.ts (the source of truth).
 * Duplicated here intentionally to avoid a questions -> solo import cycle.
 * Used to seed the learned-difficulty Elo (question_elo) for trivia rows so the
 * seed always tracks the freshly-written difficulty band.
 */
const SEED_ELO: Record<string, number> = {
  EASY: 700,
  MEDIUM: 1100,
  HARD: 1550,
  EXPERT: 2100,
};

type PoolRow = {
  id: string;
  category: string;
  difficulty: string;
  raw_score?: number | null;
  allowed_difficulties?: string[] | null;
  generation_version?: string | null;
  question_elo?: number | null;
  elo_games?: number | null;
  question: GeneratedQuestion;
};

type SlotFilter = {
  category: QuestionCategory;
  difficulty?: Difficulty;
};

type RowRange = {
  start: number;
  endExclusive: number;
};

export interface MigratePoolDifficultyOptions {
  slot?: string;
  range?: string;
  apply?: boolean;
}

export interface MigratePoolDifficultyChange {
  id: string;
  question_text: string;
  change: string;
  question_version: string | null;
}

export interface MigratePoolDifficultyResult {
  scanned: number;
  updated: number;
  wouldUpdate: number;
  rejected: number;
  /** Rows whose question_elo would be (or was) seeded this run. Reported in both apply and dry-run modes. */
  seeded: number;
  /** Rows left untouched because their measured question_elo outranks the prediction. */
  eloCalibrated: number;
  changes: MigratePoolDifficultyChange[];
  generationVersion: string;
  thresholds: ScoreThresholds;
}

const RAW_SCORE_EPSILON = 1e-6;

function rawScoresEqual(
  a: number | null | undefined,
  b: number | null | undefined,
): boolean {
  const an = a ?? null;
  const bn = b ?? null;
  if (an === bn) return true;
  if (typeof an !== 'number' || typeof bn !== 'number') return false;
  return Math.abs(an - bn) < RAW_SCORE_EPSILON;
}

function hasRowChanged(row: PoolRow, scored: GeneratedQuestion): boolean {
  const difficultyChanged = row.difficulty !== scored.difficulty;
  const pointsChanged = row.question?.points !== scored.points;
  const rawChanged = !rawScoresEqual(row.raw_score, scored.raw_score ?? null);
  return difficultyChanged || pointsChanged || rawChanged;
}

function parseSlotFilter(raw: string | undefined): SlotFilter | null {
  if (!raw?.trim()) return null;

  const categoryMap: Record<string, QuestionCategory> = {
    HISTORY: 'HISTORY',
    PLAYER_ID: 'PLAYER_ID',
    HIGHER_OR_LOWER: 'HIGHER_OR_LOWER',
    GUESS_SCORE: 'GUESS_SCORE',
    GUESSTHESCORE: 'GUESS_SCORE',
    TOP5: 'TOP_5',
    TOP_5: 'TOP_5',
    CLUB_COMBO: 'CLUB_COMBO',
    GEOGRAPHY: 'GEOGRAPHY',
    GOSSIP: 'GOSSIP',
    NEWS: 'NEWS',
  };
  const difficultyMap: Record<string, Difficulty> = {
    EASY: 'EASY',
    MEDIUM: 'MEDIUM',
    HARD: 'HARD',
  };

  const [categoryRaw, difficultyRaw] = raw.toUpperCase().trim().split('/');
  const category = categoryMap[categoryRaw ?? ''];
  const difficulty = difficultyRaw ? difficultyMap[difficultyRaw] : undefined;

  if (!category) return null;
  if (difficultyRaw && !difficulty) return null;

  return { category, difficulty };
}

function formatChange(
  before: {
    difficulty: string;
    raw_score: number | null;
    allowed_difficulties: string[];
  },
  after: {
    difficulty: string;
    raw_score: number | null;
    allowed_difficulties: string[];
  },
): string {
  const parts: string[] = [];
  if (before.difficulty !== after.difficulty) {
    parts.push(`difficulty ${before.difficulty}→${after.difficulty}`);
  }
  const rawBefore =
    before.raw_score != null ? before.raw_score.toFixed(3) : 'null';
  const rawAfter =
    after.raw_score != null ? after.raw_score.toFixed(3) : 'null';
  if (rawBefore !== rawAfter) {
    parts.push(`raw_score ${rawBefore}→${rawAfter}`);
  }
  const allowedBefore = `[${(before.allowed_difficulties ?? []).join(',')}]`;
  const allowedAfter = `[${(after.allowed_difficulties ?? []).join(',')}]`;
  if (allowedBefore !== allowedAfter) {
    parts.push(`allowed_difficulties ${allowedBefore}→${allowedAfter}`);
  }
  return parts.length > 0 ? parts.join(', ') : 'no change';
}

function parseRowRange(raw: string | undefined): RowRange | null {
  if (!raw?.trim()) return null;

  const match = raw.trim().match(/^(\d+)-(\d+)$/);
  if (!match) return null;

  const start = Number.parseInt(match[1], 10);
  const endExclusive = Number.parseInt(match[2], 10);
  if (endExclusive <= start) return null;

  return { start, endExclusive };
}

/**
 * Re-scores question_pool rows from their FROZEN generation-time LLM factors
 * (difficulty, allowed_difficulties, raw_score, question.points).
 *
 * PRECEDENCE — measurement beats prediction ONLY for the categories the elo
 * re-bander governs (isEloRecalibratable). A row in one of those categories
 * carrying mature learned evidence (question_elo NOT NULL and elo_games >=
 * MATURE_ELO_GAMES) was re-banded from real play by
 * scripts/recalibrate-question-elo-bands.ts and is skipped here: re-scoring
 * would revert the measured band to the predicted one, and the next recalibrate
 * run would move it straight back — the two writers flip-flopping over the same
 * rows forever.
 *
 * Rows the recalibrator refuses (LOGO_QUIZ, NEWS/MAYHEM, the
 * CATEGORY_FIXED_DIFFICULTY categories) keep being re-scored here no matter how
 * mature their elo is. They accumulate question_elo all the same — PLAYER_ID and
 * HIGHER_OR_LOWER are drawn by solo hardcore and duel — so treating that elo as
 * "already re-banded" would leave them with no maintainer at all: this pass is
 * the only writer their labels have.
 */
@Injectable()
export class MigratePoolDifficultyService {
  private readonly logger = new Logger(MigratePoolDifficultyService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly questionsService: QuestionsService,
    private readonly questionValidator: QuestionValidator,
    private readonly thresholdConfig: ThresholdConfigService,
  ) {}

  async migrate(
    options: MigratePoolDifficultyOptions = {},
  ): Promise<MigratePoolDifficultyResult> {
    const { slot, range, apply = false } = options;
    const slotFilter = parseSlotFilter(slot);
    const rowRange = parseRowRange(range);

    const rows = await this.fetchRows(slotFilter, rowRange);
    const { rejectedIds, eloCalibratedIds, updates } =
      this.collectUpdates(rows);

    if (apply && updates.length > 0) {
      await this.applyUpdates(updates);
    }

    const rowById = new Map(rows.map((r) => [r.id, r]));
    const changes: MigratePoolDifficultyChange[] = updates.map((u) => ({
      id: u.id,
      question_text: u.question.question_text ?? '',
      change: formatChange(u.before, {
        difficulty: u.difficulty,
        raw_score: u.raw_score,
        allowed_difficulties: u.allowed_difficulties,
      }),
      question_version: rowById.get(u.id)?.generation_version ?? null,
    }));

    const seeded = updates.filter((u) => u.question_elo != null).length;

    this.logger.debug(
      `[migrate-pool-difficulty] scanned=${rows.length} updates=${updates.length} rejected=${rejectedIds.length} seeded=${seeded} elo_calibrated=${eloCalibratedIds.length} apply=${apply}`,
    );
    if (eloCalibratedIds.length > 0) {
      this.logger.log(
        `[migrate-pool-difficulty] ${eloCalibratedIds.length} rows skipped: elo-calibrated ` +
          `(elo_games >= ${MATURE_ELO_GAMES} in a re-bandable category — measurement beats prediction)`,
      );
    }

    return {
      scanned: rows.length,
      updated: apply ? updates.length : 0,
      wouldUpdate: updates.length,
      rejected: rejectedIds.length,
      seeded,
      eloCalibrated: eloCalibratedIds.length,
      changes,
      generationVersion: GENERATION_VERSION,
      thresholds: this.thresholdConfig.getThresholds(),
    };
  }

  private buildRowQuery(slotFilter: SlotFilter | null) {
    let query = this.supabase.client
      .from('question_pool')
      .select(
        'id, category, difficulty, raw_score, allowed_difficulties, generation_version, question_elo, elo_games, question',
      )
      .order('id', { ascending: true });

    if (slotFilter?.category) {
      query = query.eq('category', slotFilter.category);
    }
    if (slotFilter?.difficulty) {
      query = query.eq('difficulty', slotFilter.difficulty);
    }

    return query;
  }

  private async fetchRows(
    slotFilter: SlotFilter | null,
    rowRange: RowRange | null,
  ): Promise<PoolRow[]> {
    const rows: PoolRow[] = [];
    const rangeStart = rowRange?.start ?? 0;
    const rangeEndExclusive = rowRange?.endExclusive;

    for (let offset = rangeStart; ; offset += PAGE_SIZE) {
      const pageEndExclusive = rangeEndExclusive
        ? Math.min(offset + PAGE_SIZE, rangeEndExclusive)
        : offset + PAGE_SIZE;
      if (pageEndExclusive <= offset) break;

      const query = this.buildRowQuery(slotFilter);
      const { data, error } = await query.range(offset, pageEndExclusive - 1);
      if (error) {
        throw new Error(
          `question_pool fetch error at offset ${offset}: ${error.message}`,
        );
      }

      const batch = (data ?? []) as PoolRow[];
      rows.push(...batch);
      if (
        batch.length < PAGE_SIZE ||
        (rangeEndExclusive !== undefined &&
          pageEndExclusive >= rangeEndExclusive)
      ) {
        break;
      }
    }

    return rows;
  }

  private collectUpdates(rows: PoolRow[]): {
    rejectedIds: string[];
    eloCalibratedIds: string[];
    updates: Array<{
      id: string;
      difficulty: string;
      allowed_difficulties: string[];
      raw_score: number | null;
      question_elo?: number;
      question: GeneratedQuestion;
      before: {
        difficulty: string;
        raw_score: number | null;
        allowed_difficulties: string[];
      };
    }>;
  } {
    const rejectedIds: string[] = [];
    const eloCalibratedIds: string[] = [];
    const updates: Array<{
      id: string;
      difficulty: string;
      allowed_difficulties: string[];
      raw_score: number | null;
      question_elo?: number;
      question: GeneratedQuestion;
      before: {
        difficulty: string;
        raw_score: number | null;
        allowed_difficulties: string[];
      };
    }> = [];

    for (const row of rows) {
      // Measurement beats prediction, but only where a measurement is actually
      // written back to the label: a mature learned Elo in a recalibrator-owned
      // category means the band came from real play, not from these frozen
      // factors, and re-scoring would revert that write for the recalibrator to
      // re-apply next run. Categories it refuses stay with this pass (class doc).
      if (
        isEloRecalibratable(row.category) &&
        row.question_elo != null &&
        (row.elo_games ?? 0) >= MATURE_ELO_GAMES
      ) {
        eloCalibratedIds.push(row.id);
        continue;
      }

      const { scored, rejectReason } =
        this.questionsService.scoreQuestionWithDetails(row.question, {
          categoryOverride: row.category as QuestionCategory,
        });

      if (!scored) {
        rejectedIds.push(row.id);
        continue;
      }

      if (!hasRowChanged(row, scored)) continue;
      const { raw_score, allowedDifficulties, ...questionWithoutRaw } = scored;
      const safeRaw =
        typeof raw_score === 'number' && Number.isFinite(raw_score)
          ? raw_score
          : null;
      const allowed = allowedDifficulties ?? [scored.difficulty];
      const beforeAllowed =
        row.allowed_difficulties ?? (row.difficulty ? [row.difficulty] : []);
      // Seed question_elo ONLY for trivia rows that have no learned value yet.
      // Guard: category != LOGO_QUIZ (LOGO_QUIZ uses question_elo as a free-pool
      // gate — never write it) AND existing question_elo IS NULL (== null catches
      // null/undefined; a stored 0 or any learned value is preserved). Idempotent:
      // a row with an existing value never gets the key, so re-runs cannot wipe it.
      const seedElo =
        row.category !== 'LOGO_QUIZ' && row.question_elo == null
          ? SEED_ELO[scored.difficulty]
          : undefined;
      updates.push({
        id: row.id,
        difficulty: scored.difficulty,
        allowed_difficulties: allowed,
        raw_score: safeRaw,
        ...(seedElo != null ? { question_elo: seedElo } : {}),
        question: questionWithoutRaw,
        before: {
          difficulty: row.difficulty,
          raw_score: row.raw_score ?? null,
          allowed_difficulties: beforeAllowed,
        },
      });
    }

    return { rejectedIds, eloCalibratedIds, updates };
  }

  private async applyUpdates(
    updates: Array<{
      id: string;
      difficulty: string;
      allowed_difficulties: string[];
      raw_score: number | null;
      question_elo?: number;
      question: GeneratedQuestion;
    }>,
  ): Promise<void> {
    for (const update of updates) {
      const { error } = await this.supabase.client
        .from('question_pool')
        .update({
          difficulty: update.difficulty,
          allowed_difficulties: update.allowed_difficulties,
          raw_score: update.raw_score,
          question: update.question,
          // Conditionally seed question_elo (immutable spread — never overwrite a
          // learned value; key is absent unless collectUpdates flagged this row).
          ...(update.question_elo != null
            ? { question_elo: update.question_elo }
            : {}),
        })
        .eq('id', update.id);

      if (error) {
        this.logger.error(
          `[migrate-pool-difficulty] Update failed for ${update.id}: ${error.message}`,
        );
      }
    }
  }
}
