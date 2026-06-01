import { EloService } from './elo.service';

describe('EloService', () => {
  let service: EloService;

  beforeEach(() => {
    service = new EloService();
  });

  describe('getDifficultyForElo', () => {
    it('returns EASY for ELO below 900', () => {
      expect(service.getDifficultyForElo(500)).toBe('EASY');
      expect(service.getDifficultyForElo(899)).toBe('EASY');
    });

    it('returns MEDIUM for ELO 900-1299', () => {
      expect(service.getDifficultyForElo(900)).toBe('MEDIUM');
      expect(service.getDifficultyForElo(1299)).toBe('MEDIUM');
    });

    it('returns HARD for ELO 1300-1799', () => {
      expect(service.getDifficultyForElo(1300)).toBe('HARD');
      expect(service.getDifficultyForElo(1799)).toBe('HARD');
    });

    it('returns EXPERT for ELO 1800+', () => {
      expect(service.getDifficultyForElo(1800)).toBe('EXPERT');
      expect(service.getDifficultyForElo(2500)).toBe('EXPERT');
    });
  });

  describe('applyChange', () => {
    it('applies positive change', () => {
      expect(service.applyChange(1000, 16)).toBe(1016);
    });

    it('floors at 500', () => {
      expect(service.applyChange(510, -20)).toBe(500);
      expect(service.applyChange(500, -100)).toBe(500);
    });

    it('stays at floor when ELO is exactly 500 and change is 0', () => {
      expect(service.applyChange(500, 0)).toBe(500);
    });

    it('does not go below 500 with a large negative change', () => {
      expect(service.applyChange(600, -999)).toBe(500);
    });

    it('handles large positive changes', () => {
      expect(service.applyChange(2000, 500)).toBe(2500);
    });
  });

  describe('getK (via calculate)', () => {
    it('produces larger changes at low ELO (K=40)', () => {
      const change = service.calculate(600, 'EASY', true, false, 100);
      // K=40, expected ~0.36 for 600 vs 700 question => change ~ +26
      expect(change).toBeGreaterThan(20);
    });

    it('produces smaller changes at high ELO (K=16)', () => {
      const change = service.calculate(2000, 'EXPERT', true, false, 100);
      // K=16, expected ~0.36 for 2000 vs 2100 => change ~ +10
      expect(change).toBeLessThan(15);
    });
  });

  describe('provisional multiplier', () => {
    it('applies 1.5x for < 30 questions', () => {
      const provisionalChange = service.calculate(
        1000,
        'MEDIUM',
        true,
        false,
        10,
      );
      const settledChange = service.calculate(1000, 'MEDIUM', true, false, 200);
      expect(provisionalChange).toBeGreaterThan(settledChange);
    });

    it('applies 1.25x for 30-99 questions', () => {
      const midChange = service.calculate(1000, 'MEDIUM', true, false, 50);
      const settledChange = service.calculate(1000, 'MEDIUM', true, false, 200);
      expect(midChange).toBeGreaterThan(settledChange);
    });

    it('applies 1.0x for 100+ questions', () => {
      const a = service.calculate(1000, 'MEDIUM', true, false, 100);
      const b = service.calculate(1000, 'MEDIUM', true, false, 500);
      expect(a).toBe(b);
    });
  });

  describe('timeout penalty', () => {
    it('subtracts 5 on timeout', () => {
      const normal = service.calculate(1000, 'MEDIUM', false, false, 100);
      const timedOut = service.calculate(1000, 'MEDIUM', false, true, 100);
      expect(timedOut).toBe(normal - 5);
    });
  });

  describe('calculateWithQuestionElo — exact math verification', () => {
    it.each([
      {
        label: 'player 1000 vs question 1100, correct, settled',
        playerElo: 1000,
        questionElo: 1100,
        correct: true,
        timedOut: false,
        totalQuestionsAnswered: 100,
        // K = 32 (1000 is in 900-1299 bracket), multiplier 1.0 (100+ questions)
        // expected = 1 / (1 + 10^((1100-1000)/400)) = 1 / (1 + 10^0.25) ≈ 1 / (1 + 1.7783) ≈ 0.3599
        // change = round(32 * (1 - 0.3599)) = round(32 * 0.6401) = round(20.48) = 20
        expectedChange: 20,
      },
      {
        label: 'player 1000 vs question 1100, wrong, settled',
        playerElo: 1000,
        questionElo: 1100,
        correct: false,
        timedOut: false,
        totalQuestionsAnswered: 100,
        // change = round(32 * (0 - 0.3599)) = round(-11.52) = -12
        expectedChange: -12,
      },
      {
        label: 'player 2000 vs question 700, correct — high expected',
        playerElo: 2000,
        questionElo: 700,
        correct: true,
        timedOut: false,
        totalQuestionsAnswered: 100,
        // K = 16 (2000 >= 1800), multiplier 1.0
        // expected = 1 / (1 + 10^((700-2000)/400)) = 1 / (1 + 10^(-3.25)) ≈ 1 / (1 + 0.000562) ≈ 0.9994
        // change = round(16 * (1 - 0.9994)) = round(16 * 0.0006) = round(0.009) = 0
        expectedChange: 0,
      },
      {
        label: 'player 500 vs question 2100, correct, provisional',
        playerElo: 500,
        questionElo: 2100,
        correct: true,
        timedOut: false,
        totalQuestionsAnswered: 10,
        // K = 40 (500 < 900), multiplier 1.5 (<30 questions) => effective K = 60
        // expected = 1 / (1 + 10^((2100-500)/400)) = 1 / (1 + 10^4) ≈ 1 / 10001 ≈ 0.0001
        // change = round(60 * (1 - 0.0001)) = round(59.994) = 60
        expectedChange: 60,
      },
    ])(
      '$label → change = $expectedChange',
      ({
        playerElo,
        questionElo,
        correct,
        timedOut,
        totalQuestionsAnswered,
        expectedChange,
      }) => {
        const change = service.calculateWithQuestionElo(
          playerElo,
          questionElo,
          correct,
          timedOut,
          totalQuestionsAnswered,
        );
        expect(change).toBe(expectedChange);
      },
    );
  });

  describe('calculate — difficulty-to-questionElo mapping', () => {
    it.each([
      { difficulty: 'EASY' as const, questionElo: 700 },
      { difficulty: 'MEDIUM' as const, questionElo: 1100 },
      { difficulty: 'HARD' as const, questionElo: 1550 },
      { difficulty: 'EXPERT' as const, questionElo: 2100 },
    ])(
      'calculate with $difficulty uses questionElo $questionElo',
      ({ difficulty, questionElo }) => {
        const playerElo = 1200;
        const totalQ = 100;

        const viaCalculate = service.calculate(
          playerElo,
          difficulty,
          true,
          false,
          totalQ,
        );
        const viaQuestionElo = service.calculateWithQuestionElo(
          playerElo,
          questionElo,
          true,
          false,
          totalQ,
        );

        expect(viaCalculate).toBe(viaQuestionElo);
      },
    );
  });

  describe('K-factor boundary values', () => {
    it.each([
      { elo: 899, expectedK: 40, label: 'just below 900 → K base 40' },
      { elo: 900, expectedK: 32, label: 'exactly 900 → K base 32' },
      { elo: 1299, expectedK: 32, label: 'just below 1300 → K base 32' },
      { elo: 1300, expectedK: 24, label: 'exactly 1300 → K base 24' },
      { elo: 1799, expectedK: 24, label: 'just below 1800 → K base 24' },
      { elo: 1800, expectedK: 16, label: 'exactly 1800 → K base 16' },
    ])('$label', ({ elo, expectedK }) => {
      // Use a fixed questionElo equal to playerElo so expected = 0.5
      // With correct=true: change = round(K * (1 - 0.5)) = round(K * 0.5)
      // With totalQuestionsAnswered=100 so multiplier is 1.0
      const change = service.calculateWithQuestionElo(
        elo,
        elo,
        true,
        false,
        100,
      );
      expect(change).toBe(Math.round(expectedK * 0.5));
    });
  });

  describe('timeout + wrong answer combo', () => {
    it('timeout penalty stacks on top of wrong answer loss', () => {
      const wrongNoTimeout = service.calculateWithQuestionElo(
        1000,
        1100,
        false,
        false,
        100,
      );
      const wrongWithTimeout = service.calculateWithQuestionElo(
        1000,
        1100,
        false,
        true,
        100,
      );

      // wrong + timeout should be exactly 5 worse than wrong alone
      expect(wrongWithTimeout).toBe(wrongNoTimeout - 5);
      // both should be negative
      expect(wrongNoTimeout).toBeLessThan(0);
      expect(wrongWithTimeout).toBeLessThan(wrongNoTimeout);
    });
  });

  describe('symmetry — correct vs wrong with same params', () => {
    it.each([
      { playerElo: 1000, questionElo: 1000, totalQ: 100, label: 'equal ELOs' },
      {
        playerElo: 800,
        questionElo: 1200,
        totalQ: 50,
        label: 'player below question',
      },
      {
        playerElo: 1500,
        questionElo: 900,
        totalQ: 150,
        label: 'player above question',
      },
    ])(
      'correct gives positive, wrong gives negative ($label)',
      ({ playerElo, questionElo, totalQ }) => {
        const correctChange = service.calculateWithQuestionElo(
          playerElo,
          questionElo,
          true,
          false,
          totalQ,
        );
        const wrongChange = service.calculateWithQuestionElo(
          playerElo,
          questionElo,
          false,
          false,
          totalQ,
        );

        expect(correctChange).toBeGreaterThan(0);
        expect(wrongChange).toBeLessThan(0);
      },
    );
  });

  describe('getKQuestion — question-side K decay (A3)', () => {
    it.each([
      { eloGames: 0, expectedK: 32, label: 'fresh question (0 games) → K 32' },
      { eloGames: 29, expectedK: 32, label: 'just below 30 → K 32' },
      { eloGames: 30, expectedK: 16, label: 'exactly 30 → K 16' },
      { eloGames: 99, expectedK: 16, label: 'just below 100 → K 16' },
      { eloGames: 100, expectedK: 8, label: 'exactly 100 → K 8' },
      { eloGames: 5000, expectedK: 8, label: 'far past 100 → K stays 8' },
    ])('$label', ({ eloGames, expectedK }) => {
      expect(service.getKQuestion(eloGames)).toBe(expectedK);
    });
  });

  describe('calculateQuestionEloDelta — learned question difficulty (A3)', () => {
    it('a higher-ELO player answering CORRECTLY yields a NEGATIVE delta (question gets easier)', () => {
      // Player 1100 beats a question seeded at 1000 → the question "loses",
      // so its ELO should drop (negative delta).
      const delta = service.calculateQuestionEloDelta(1000, 0, 1100, true);
      expect(delta).toBeLessThan(0);
      expect(delta).toBe(-12);
    });

    it('a lower-ELO player answering WRONG yields a POSITIVE delta (question gets harder)', () => {
      // Player 1000 fails a question seeded at 1100 → the question "wins",
      // so its ELO should rise (positive delta).
      const delta = service.calculateQuestionEloDelta(1100, 0, 1000, false);
      expect(delta).toBeGreaterThan(0);
      expect(delta).toBe(12);
    });

    it('delta magnitude shrinks as eloGames grows for the same matchup (K decay)', () => {
      // Same matchup (question 1000, player 1100, wrong answer); only eloGames varies.
      const young = service.calculateQuestionEloDelta(1000, 0, 1100, false); // K=32
      const mid = service.calculateQuestionEloDelta(1000, 30, 1100, false); // K=16
      const old = service.calculateQuestionEloDelta(1000, 100, 1100, false); // K=8

      // 20 → 10 → 5: each step strictly smaller in magnitude.
      expect(Math.abs(young)).toBeGreaterThan(Math.abs(mid));
      expect(Math.abs(mid)).toBeGreaterThan(Math.abs(old));
      expect([young, mid, old]).toEqual([20, 10, 5]);
    });

    it('has NO timeout penalty on the question side (a wrong answer == a timed-out non-answer)', () => {
      // The question-side delta takes no timedOut argument; a missed/timed-out
      // question is scored identically to a plain wrong answer (actualQ = 1).
      const wrong = service.calculateQuestionEloDelta(1100, 0, 1000, false);
      expect(wrong).toBe(12);
    });

    it('is the inverse of the player side: a correct answer is a question "loss"', () => {
      // Equal ELOs, fresh question: expectedQ = 0.5, correct → actualQ = 0,
      // delta = round(32 * (0 - 0.5)) = -16. Wrong → +16. Symmetric.
      expect(service.calculateQuestionEloDelta(1000, 0, 1000, true)).toBe(-16);
      expect(service.calculateQuestionEloDelta(1000, 0, 1000, false)).toBe(16);
    });
  });

  describe('MAX rating clamp — current behavior (Step 8 audit)', () => {
    it('permits unbounded upward growth — no ceiling enforced (no overflow at realistic ELO ranges)', () => {
      // applyChange only floors at MIN (500); there is no upper MAX bound.
      // This test documents the current contract so that any future attempt
      // to add a ceiling will be caught: the test must be updated to reflect
      // the new contract rather than silently breaking callers.
      expect(service.applyChange(3000, 100)).toBe(3100);
      expect(service.applyChange(5000, 50)).toBe(5050);
      // JS integers do not wrap at these ranges — growth is purely arithmetic
      expect(service.applyChange(10_000, 1)).toBe(10_001);
    });
  });
});
