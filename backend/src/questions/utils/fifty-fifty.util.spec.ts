import { resolveFiftyFiftyDecoy } from './fifty-fifty.util';

describe('resolveFiftyFiftyDecoy', () => {
  it('returns the stored hint when it is a member of wrong_choices (valid MC-4 case)', () => {
    const decoy = resolveFiftyFiftyDecoy({
      correct_answer: 'Manchester United',
      fifty_fifty_hint: 'Arsenal',
      wrong_choices: ['Arsenal', 'Chelsea', 'Liverpool'],
    });
    expect(decoy).toBe('Arsenal');
  });

  it('returns the stored hint for free-text questions with no wrong_choices, as long as it differs from correct_answer', () => {
    const decoy = resolveFiftyFiftyDecoy({
      correct_answer: '2-1',
      fifty_fifty_hint: '3-1',
      wrong_choices: undefined,
    });
    expect(decoy).toBe('3-1');
  });

  it('falls back to a wrong_choices entry when the hint is not a member of wrong_choices (production regression: correct "5" / wrong_choices ["3","4","2"] / hint "6")', () => {
    const decoy = resolveFiftyFiftyDecoy({
      correct_answer: '5',
      fifty_fifty_hint: '6',
      wrong_choices: ['3', '4', '2'],
    });
    expect(decoy).not.toBe('6');
    expect(['3', '4', '2']).toContain(decoy);
  });

  it('falls back deterministically to the same wrong_choices entry across repeated calls', () => {
    const question = {
      correct_answer: '5',
      fifty_fifty_hint: '6',
      wrong_choices: ['3', '4', '2'],
    };
    const first = resolveFiftyFiftyDecoy(question);
    const second = resolveFiftyFiftyDecoy(question);
    const third = resolveFiftyFiftyDecoy(question);
    expect(first).toBe(second);
    expect(second).toBe(third);
  });

  it('falls back to a wrong_choices entry when the hint equals correct_answer (case-insensitive)', () => {
    const decoy = resolveFiftyFiftyDecoy({
      correct_answer: 'Messi',
      fifty_fifty_hint: 'messi',
      wrong_choices: ['Ronaldo', 'Neymar', 'Mbappe'],
    });
    expect(decoy).not.toBeNull();
    expect(decoy?.toLowerCase()).not.toBe('messi');
    expect(['Ronaldo', 'Neymar', 'Mbappe']).toContain(decoy);
  });

  it('falls back to a wrong_choices entry when the hint is missing', () => {
    const decoy = resolveFiftyFiftyDecoy({
      correct_answer: 'France',
      fifty_fifty_hint: null,
      wrong_choices: ['Brazil', 'Germany', 'Argentina'],
    });
    expect(['Brazil', 'Germany', 'Argentina']).toContain(decoy);
  });

  it('returns null when the hint is missing and there is no wrong_choices to fall back to', () => {
    const decoy = resolveFiftyFiftyDecoy({
      correct_answer: '2-1',
      fifty_fifty_hint: null,
      wrong_choices: undefined,
    });
    expect(decoy).toBeNull();
  });

  it('returns null when the hint equals correct_answer and wrong_choices is empty', () => {
    const decoy = resolveFiftyFiftyDecoy({
      correct_answer: 'higher',
      fifty_fifty_hint: 'higher',
      wrong_choices: [],
    });
    expect(decoy).toBeNull();
  });

  it('is case/whitespace-insensitive when matching the hint against wrong_choices', () => {
    const decoy = resolveFiftyFiftyDecoy({
      correct_answer: '5',
      fifty_fifty_hint: '  3 ',
      wrong_choices: ['3', '4', '2'],
    });
    expect(decoy).toBe('3');
  });

  it('skips a wrong_choices entry that equals correct_answer when computing the fallback', () => {
    // Malformed data where wrong_choices itself contains a correct_answer
    // duplicate — QuestionValidator rejects this at generation time, but the
    // serving path must not hand it out as a decoy if it ever slips through.
    const decoy = resolveFiftyFiftyDecoy({
      correct_answer: '5',
      fifty_fifty_hint: '9',
      wrong_choices: ['5', '4', '2'],
    });
    expect(decoy).not.toBe('5');
    expect(['4', '2']).toContain(decoy);
  });
});
