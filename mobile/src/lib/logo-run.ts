import type { CrestDifficulty, LogoAnswerResult, LogoQuestion, StreakSaverOffer, StreakSaverResult } from '@/api/logo-quiz';
import type { Clue, UsePowerResult } from '@/api/powers';
import { ApiError } from '@/lib/api';

/** The server rejects a typed answer sent sooner than this after the crest was served (MIN_THINK_MS in the backend). */
export const MIN_THINK_MS: Record<CrestDifficulty, number> = { EASY: 400, MEDIUM: 400, HARD: 600 };
/** Wait before resending an answer the server called too fast. */
const RESEND_MS = 300;
/** The backend sets no limit and trusts the client's `timed_out`; the current app uses 30 seconds. */
export const CREST_SECONDS = 30;
/** How long the server keeps a broken Run Streak for the Streak Saver (PARKED_TTL_SEC in the backend). */
export const SAVE_WINDOW_MS = 10 * 60_000;
const MAX_SUGGESTIONS = 8;

/** A letter Letter Reveal showed: its index in the club's name. */
export type Letter = NonNullable<UsePowerResult['revealed']>[number];

type Answered = {
  question: LogoQuestion;
  answer: string;
  result: LogoAnswerResult;
  /** Run Streak before this crest, for the reveal (the reply carries only the streak after it). */
  before: number;
};
type Offered = Answered & {
  offer: StreakSaverOffer;
  /** When the offer can no longer be saved (ms, device clock). */
  expiresAt: number;
  /** The balance when the server said it is short (null: unknown then). It holds until the shared balance moves. */
  shortAt?: number | null;
  problem?: string;
  /** A save went unanswered (network, 5xx): it may have landed, so a later "nothing to save" cannot say what was spent. */
  unsure?: boolean;
};

/** Each phase that talks to the server has one request; the screen sends it when the phase starts. */
export type Phase =
  | { name: 'starting' }
  | { name: 'loading' }
  /**
   * `revealed`: Letter Reveal's letters for this crest; `clue`: Clue's reply. Both stay until the crest is left.
   * `late`: the clock reached zero; `typed` is final and only the timeout sends it.
   */
  | { name: 'question'; question: LogoQuestion; shownAt: number; typed: string; revealed?: Letter[]; clue?: Clue; late?: true }
  | {
      name: 'submitting';
      question: LogoQuestion;
      shownAt: number;
      revealed?: Letter[];
      clue?: Clue;
      /** Typed text, or 'TIMEOUT' when the clock ran out with nothing typed. */
      answer: string;
      timedOut: boolean;
      resend: boolean;
    }
  | ({ name: 'feedback'; note?: string } & Answered)
  /** The Streak Saver is open; the next crest waits, because the next answer voids the parked streak. */
  | ({ name: 'offer' } & Offered)
  | ({ name: 'saving' } & Offered)
  | { name: 'ending' }
  | { name: 'result' }
  | { name: 'failed'; message: string; retry: Phase };

export type RunState = {
  runId: string | null;
  clubs: string[];
  answered: number;
  correct: number;
  streak: number;
  /** Longest Run Streak in this run. */
  runBest: number;
  /** The player's best Run Streak ever; null until the server reports it. */
  best: number | null;
  /** When the run started (ms), to find its Stepover Points in the ledger. */
  startedAt: number;
  phase: Phase;
};

export type RunAction =
  | { type: 'started'; runId: string; clubs: string[]; at: number }
  | { type: 'question'; question: LogoQuestion; at: number }
  | { type: 'type'; text: string }
  /** Sends the typed text. */
  | { type: 'submit' }
  /** Sends a suggested club name. */
  | { type: 'pick'; club: string }
  /** The clock reached zero: freezes what is typed for the timeout, which may wait for a Power use in flight. */
  | { type: 'zero' }
  | { type: 'timeout' }
  /** `at`: when the reply arrived (ms), which starts a Streak Saver offer's 10 minutes. */
  | { type: 'answered'; result: LogoAnswerResult; at: number }
  /** A Letter Reveal reply; it counts only while that crest is still being asked. */
  | { type: 'revealed'; questionId: string; letters: Letter[] }
  /** A Clue reply; it counts only while that crest is still being asked. */
  | { type: 'clued'; questionId: string; clue: Clue }
  | { type: 'save' }
  | { type: 'saved'; saved: StreakSaverResult }
  /** `balance`: the shared balance when the reply came, before any re-read. */
  | { type: 'saveFailed'; code?: string; message: string; balance: number | null }
  /** The shared balance is no longer the one a 409 was told at (a re-read, a pack credited): it decides again. */
  | { type: 'balanceMoved' }
  | { type: 'decline' }
  /** The offer's 10 minutes are over. */
  | { type: 'expired' }
  | { type: 'next' }
  | { type: 'end' }
  | { type: 'ended' }
  /** `lost`: the server no longer knows this crest (400), so retrying loads a new one. */
  | { type: 'failed'; message: string; lost?: boolean }
  | { type: 'retry' }
  | { type: 'restart'; runId: string; at: number };

export const initialRun: RunState = {
  runId: null,
  clubs: [],
  answered: 0,
  correct: 0,
  streak: 0,
  runBest: 0,
  best: null,
  startedAt: 0,
  phase: { name: 'starting' },
};

export function runReducer(state: RunState, action: RunAction): RunState {
  const { phase } = state;
  const send = (answer: string, timedOut: boolean): RunState =>
    phase.name === 'question' && (timedOut || !phase.late)
      ? {
          ...state,
          phase: {
            name: 'submitting',
            question: phase.question,
            shownAt: phase.shownAt,
            revealed: phase.revealed,
            clue: phase.clue,
            answer,
            timedOut,
            resend: false,
          },
        }
      : state;

  switch (action.type) {
    case 'started':
      if (phase.name !== 'starting') return state;
      return { ...state, runId: action.runId, clubs: action.clubs, startedAt: action.at, phase: { name: 'loading' } };
    case 'question':
      if (phase.name !== 'loading') return state;
      return { ...state, phase: { name: 'question', question: action.question, shownAt: action.at, typed: '' } };
    case 'type':
      return phase.name === 'question' && !phase.late ? { ...state, phase: { ...phase, typed: action.text } } : state;
    case 'submit':
      return phase.name === 'question' && phase.typed.trim() ? send(phase.typed.trim(), false) : state;
    case 'pick':
      return send(action.club, false);
    case 'zero':
      return phase.name === 'question' ? { ...state, phase: { ...phase, late: true } } : state;
    case 'timeout':
      // As the live app: a name typed at zero is graded on merit (the server's buzzer-beater rule).
      return phase.name === 'question' ? send(phase.typed.trim() || 'TIMEOUT', true) : state;
    case 'answered': {
      if (phase.name !== 'submitting') return state;
      const { result } = action;
      // Nothing was graded: send the same answer again (a new phase object re-runs the request).
      if (result.rejected_too_fast) return { ...state, phase: { ...phase, resend: true } };
      const answered = { question: phase.question, answer: phase.answer, result, before: state.streak };
      return {
        ...state,
        answered: state.answered + 1,
        correct: state.correct + (result.correct ? 1 : 0),
        streak: result.streak,
        runBest: Math.max(state.runBest, result.streak),
        best: result.best_streak,
        phase: result.streak_save
          ? { name: 'offer', ...answered, offer: result.streak_save, expiresAt: saveDeadline(result.streak_save, action.at) }
          : { name: 'feedback', ...answered },
      };
    }
    case 'revealed':
      return phase.name === 'question' && phase.question.id === action.questionId
        ? { ...state, phase: { ...phase, revealed: action.letters } }
        : state;
    case 'clued':
      return phase.name === 'question' && phase.question.id === action.questionId
        ? { ...state, phase: { ...phase, clue: action.clue } }
        : state;
    case 'save':
      return phase.name === 'offer' ? { ...state, phase: { ...phase, name: 'saving', problem: undefined, shortAt: undefined } } : state;
    case 'saved': {
      if (phase.name !== 'saving') return state;
      const { streak, points_balance } = action.saved;
      // Nothing came back restored: the offer had run out.
      if (!(streak > 0)) return { ...state, phase: { ...feedbackOf(phase), note: lapsedNote(phase) } };
      return {
        ...state,
        streak,
        runBest: Math.max(state.runBest, streak),
        phase: { ...feedbackOf(phase), note: `Run Streak of ${streak} saved. ${points_balance} Stepover Points left.` },
      };
    }
    case 'saveFailed':
      if (phase.name !== 'saving') return state;
      if (action.code === 'insufficient_points') return { ...state, phase: { ...phase, name: 'offer', shortAt: action.balance } };
      // The server spends nothing when nothing is parked: its 10 minutes ran out (or an unanswered save restored it).
      if (action.code === 'no_streak_to_save') return { ...state, phase: { ...feedbackOf(phase), note: lapsedNote(phase) } };
      return { ...state, phase: { ...phase, name: 'offer', problem: action.message, unsure: true } };
    case 'balanceMoved':
      return phase.name === 'offer' && phase.shortAt !== undefined ? { ...state, phase: { ...phase, shortAt: undefined } } : state;
    case 'decline':
      return phase.name === 'offer' ? { ...state, phase: feedbackOf(phase) } : state;
    // A save in flight settles on its own reply.
    case 'expired':
      return phase.name === 'offer' ? { ...state, phase: { ...feedbackOf(phase), note: lapsedNote(phase) } } : state;
    case 'next':
      return phase.name === 'feedback' ? { ...state, phase: { name: 'loading' } } : state;
    case 'end':
      if (!state.runId || phase.name === 'ending' || phase.name === 'result') return state;
      return { ...state, phase: { name: 'ending' } };
    case 'ended':
      return phase.name === 'ending' ? { ...state, phase: { name: 'result' } } : state;
    case 'failed':
      if (phase.name === 'failed' || phase.name === 'result') return state;
      return {
        ...state,
        phase: { name: 'failed', message: action.message, retry: action.lost ? { name: 'loading' } : phase },
      };
    case 'retry':
      return phase.name === 'failed' ? { ...state, phase: phase.retry } : state;
    case 'restart':
      // The club names do not change between runs.
      return { ...initialRun, runId: action.runId, clubs: state.clubs, startedAt: action.at, phase: { name: 'loading' } };
  }
}

const feedbackOf = ({ question, answer, result, before }: Offered): Extract<Phase, { name: 'feedback' }> => ({
  name: 'feedback',
  question,
  answer,
  result,
  before,
});

/** The unanswered save may have landed: then the server restored the streak and spent the cost. */
const lapsedNote = (phase: Offered) =>
  phase.unsure
    ? `Your last try may have saved this Run Streak for ${phase.offer.cost} Stepover Points. Your next correct answer shows it.`
    : 'The 10 minutes to save this Run Streak are over. No Stepover Points were spent.';

/**
 * When an offer stops: the server's `expires_at`, but never later than 10 minutes after the reply arrived, so a device
 * clock that runs behind cannot keep selling a pack for a save that is gone.
 */
export function saveDeadline(offer: StreakSaverOffer, at: number): number {
  const server = Date.parse(offer.expires_at ?? '');
  return Math.min(Number.isNaN(server) ? Infinity : server, at + SAVE_WINDOW_MS);
}

/** How long to hold a submit so the server never sees it before the minimum think time. */
export function submitDelay(phase: Extract<Phase, { name: 'submitting' }>, now: number): number {
  const early = MIN_THINK_MS[phase.question.difficulty] - (now - phase.shownAt);
  return Math.max(early, phase.resend ? RESEND_MS : 0, 0);
}

const inOrder = (letters: Letter[]) => [...letters].sort((a, b) => a.index - b.index);
/** Whether a revealed letter comes straight after the one before it (the first: whether it starts the name). */
const follows = (l: Letter, i: number, all: Letter[]) => l.index === (i ? all[i - 1].index + 1 : 0);

/**
 * Letter Reveal's pill text: the known letters in order, "…" for each unknown stretch and at the end. Not one mark
 * per place: the server's indexes count spaces too, so a gap's length would mislead. ("A" at 0, "a" at 2: "A…a…")
 */
export function revealPattern(letters: Letter[]): string {
  return `${inOrder(letters)
    .map((l, i, all) => (follows(l, i, all) ? '' : '…') + l.char)
    .join('')}…`;
}

/** What VoiceOver says for the revealed letters: "Letter Reveal: starts with R, then M later". */
export function revealLabel(letters: Letter[]): string {
  const parts = inOrder(letters).map((l, i, all) => {
    const c = l.char.toUpperCase();
    if (i === 0) return follows(l, i, all) ? `starts with ${c}` : `has ${c}`;
    return follows(l, i, all) ? `then ${c}` : `then ${c} later`;
  });
  return `Letter Reveal: ${parts.join(', ')}`;
}

/**
 * Clue's words, from the server's reply only: `lead` ("Plays in ") in mist, `text` in white, and `label` for VoiceOver,
 * with the middle dot spoken as ", in ". Null when the reply has nothing to say (the server never sends that).
 */
export function clueWords({ league, country, national }: Clue): { lead: string; text: string; label: string } | null {
  if (national) return { lead: '', text: 'National team', label: 'Clue: national team' };
  const where = [league, country].filter((w): w is string => !!w);
  if (!where.length) return null;
  return { lead: 'Plays in ', text: where.join(' · '), label: `Clue: plays in ${where.join(', in ')}` };
}

/**
 * What a Logo Quiz token does with a refused use (DESIGN.md 9): `sheet` (no charges: open the Power sheet),
 * `silent` (crest_not_open: answered or timed out first, nothing spent), `notApplicable` (Clue had nothing to say,
 * nothing spent; a 400's code arrives as its `message`), `retry` (anything else: the use may have landed).
 */
export function refusal(e: unknown, power: 'letter_reveal' | 'league_clue'): 'sheet' | 'silent' | 'notApplicable' | 'retry' {
  if (!(e instanceof ApiError)) return 'retry';
  if (e.code === 'no_charges') return 'sheet';
  if (e.code === 'crest_not_open') return 'silent';
  if (power === 'league_clue' && e.status === 400 && e.message === 'power_not_applicable') return 'notApplicable';
  return 'retry';
}

/** Lowercase without accents, like the server's matching, so "atletico" finds "Atlético". */
const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();

/** Club names containing the typed text, from 2 characters on (as the current app does). */
export function suggestClubs(clubs: string[], typed: string): string[] {
  const query = plain(typed);
  if (query.length < 2) return [];
  return clubs.filter((club) => plain(club).includes(query)).slice(0, MAX_SUGGESTIONS);
}
