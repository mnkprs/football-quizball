import { powerAbout, powerFace, powerShop, shopSections, spentFace } from './power-copy';

test('ready, on and empty tokens say what each Power does on its mode', () => {
  expect(powerFace('fifty_fifty', 'solo', 'ready', 2)).toEqual({ name: ['50/50'], label: '50/50, 2 charges' });
  expect(powerFace('fifty_fifty', 'solo', 'on', 1)).toEqual({
    name: ['Used, 1 left'],
    label: '50/50, used on this question. 1 charge left',
  });
  expect(powerFace('letter_reveal', 'logo_quiz', 'on', 0).label).toBe('Letter Reveal, used on this crest. 0 charges left');
  expect(powerFace('letter_reveal', 'logo_quiz', 'empty', 0)).toEqual({
    name: ['Letter Reveal'],
    label: 'Letter Reveal, no charges. Get more with Stepover Points',
  });
});

test('Clue: ready, used and no charges', () => {
  expect(powerFace('league_clue', 'logo_quiz', 'ready', 2)).toEqual({
    name: ['Clue'],
    label: 'Clue: shows where this club plays, its league or its country. 2 charges',
  });
  expect(powerFace('league_clue', 'logo_quiz', 'on', 1)).toEqual({
    name: ['Used, 1 left'],
    label: 'Clue, used on this crest. 1 charge left',
  });
  expect(powerFace('league_clue', 'logo_quiz', 'empty', 0)).toEqual({
    name: ['Clue'],
    label: 'Clue, no charges. Get more with Stepover Points',
  });
  expect(powerAbout('league_clue', 'logo_quiz')).toEqual({
    title: 'Clue',
    does: 'Shows where this club plays: its league or its country.',
    use: 'Use Clue',
  });
});

test('2x is Solo only, and says what it does there', () => {
  expect(powerFace('double_points', 'solo', 'ready', 1)).toEqual({
    name: ['Double', 'Score'],
    label:
      '2x: Your next correct answer scores double. The run it lands in also earns double Stepover Points for finishing, if it reaches 5 answers (paid for up to 3 runs a day). 1 charge',
  });
  expect(powerFace('double_points', 'solo', 'on', 0).label).toBe('2x: on. Your next correct answer scores double');
  expect(() => powerFace('double_points', 'logo_quiz', 'ready', 1)).toThrow();
});

test('a bought and used token keeps its cost in view: "Used" over it on Solo, two lines of cost on Logo Quiz', () => {
  expect(spentFace('fifty_fifty', 'solo', 40, 80)).toEqual({
    name: ['Used'],
    cost: '−40 Stepover Points',
    label: '50/50 used. 40 Stepover Points spent, 80 left',
  });
  expect(spentFace('league_clue', 'logo_quiz', 25, 95)).toEqual({
    name: [],
    cost: '−25 Stepover\nPoints',
    label: 'Clue used. 25 Stepover Points spent, 95 left',
  });
  expect(spentFace('letter_reveal', 'logo_quiz', 35, null).label).toBe('Letter Reveal used. 35 Stepover Points spent');
  expect(spentFace('fifty_fifty', 'solo', 1200, 2800)).toMatchObject({ cost: '−1,200 Stepover Points', label: '50/50 used. 1,200 Stepover Points spent, 2,800 left' });
});

test('a Power is not offered on the other mode', () => {
  expect(() => powerFace('fifty_fifty', 'logo_quiz', 'ready', 1)).toThrow();
  expect(() => powerAbout('letter_reveal', 'solo')).toThrow();
  expect(() => powerAbout('league_clue', 'solo')).toThrow();
});

test('the Shop words and the in-run main button name each Power the same way', () => {
  expect(shopSections.map((s) => [s.tag, s.powers.map((p) => powerShop(p).name)])).toEqual([
    ['Solo Powers', ['50/50', 'Double Score']],
    ['Logo Quiz Powers', ['Letter Reveal', 'Clue']],
  ]);
  expect(shopSections.flatMap((s) => s.powers.map((p) => powerShop(p).head))).toEqual(['50/50', '2×', 'Letter Reveal', 'Clue']);
  expect(powerAbout('fifty_fifty', 'solo').use).toBe('Use 50/50');
  expect(powerAbout('letter_reveal', 'logo_quiz').use).toBe('Use Letter Reveal');
  expect(powerAbout('double_points', 'solo').use).toBe('Use 2×');
  const about = (p: Parameters<typeof powerShop>[0]) => `${powerShop(p).about.lead} ${powerShop(p).about.text}`;
  expect(about('double_points')).toBe(
    'Solo: your next correct answer scores double. The run it lands in also earns double Stepover Points for finishing, 10 instead of 5. A run needs 5 answers, and finishing pays for 3 runs a day.',
  );
  expect(about('league_clue')).toBe('Logo Quiz: shows where the club plays, its league or its country.');
  const words = shopSections.flatMap((s) => s.powers.map(about)).join(' ');
  expect(words).not.toMatch(/coin|gem|power-up|booster|\bPro\b|continue|revive/i);
});
