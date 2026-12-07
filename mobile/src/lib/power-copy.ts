import type { PowerMode } from '../api/powers';
import { num } from './format';

/** The four Powers the app offers: 50/50 and 2x on Solo, Letter Reveal and Clue on Logo Quiz. */
export type AppPower = 'fifty_fifty' | 'double_points' | 'letter_reveal' | 'league_clue';

/** A Power token's three looks (DESIGN.md 9). `on` is also "used on this question". */
export type PowerLook = 'ready' | 'on' | 'empty';

/** What a token says: its name lines (none or more), its accessibility label, and `cost` ("−40 Stepover Points") after a bought use. */
export type PowerFace = { name: readonly string[]; label: string; cost?: string };

type Copy = {
  /** The Power sheet's title. */
  title: string;
  /** One true line on what it does, for the Power sheet. */
  does: string;
  name: readonly string[];
  ready: (count: number) => string;
  on: (left: number) => PowerFace;
};

const charges = (n: number) => `${n} ${n === 1 ? 'charge' : 'charges'}`;

const used = (title: string, what: string) => (left: number) => ({
  name: [`Used, ${left} left`],
  label: `${title}, used on this ${what}. ${charges(left)} left`,
});

// 2x is Solo only (the owner, 2026-12-07). It doubles the next correct answer's Score (double_fired) and the finishing
// Stepover Points of the run that answer lands in. Finishing Points are paid for 3 runs a day (QUIZ_DRIP_DAILY_CAP).
const soloDouble =
  'Your next correct answer scores double. The run it lands in also earns double Stepover Points for finishing, if it reaches 5 answers (paid for up to 3 runs a day).';

const copy: Record<PowerMode, Partial<Record<AppPower, Copy>>> = {
  solo: {
    fifty_fifty: {
      title: '50/50',
      does: 'Removes two wrong answers from this question.',
      name: ['50/50'],
      ready: (n) => `50/50, ${charges(n)}`,
      on: used('50/50', 'question'),
    },
    double_points: {
      title: '2x Double Score',
      does: soloDouble,
      name: ['Double', 'Score'],
      ready: (n) => `2x: ${soloDouble} ${charges(n)}`,
      on: () => ({ name: ['Double', 'Score: on'], label: '2x: on. Your next correct answer scores double' }),
    },
  },
  logo_quiz: {
    letter_reveal: {
      title: 'Letter Reveal',
      does: "Shows the first letter of the club's name and one more.",
      // One line, so the "A_" and the pin line up across the ring.
      name: ['Letter Reveal'],
      ready: (n) => `Letter Reveal, ${charges(n)}`,
      on: used('Letter Reveal', 'crest'),
    },
    league_clue: {
      title: 'Clue',
      does: 'Shows where this club plays: its league or its country.',
      name: ['Clue'],
      ready: (n) => `Clue: shows where this club plays, its league or its country. ${charges(n)}`,
      on: used('Clue', 'crest'),
    },
  },
};

function find(power: AppPower, mode: PowerMode): Copy {
  const c = copy[mode][power];
  if (!c) throw new Error(`${power} is not offered on ${mode}`);
  return c;
}

/** One paragraph of a Power's Shop words: `lead` is the mode in Barlow-Bold white, `text` follows it in Sub mist. */
export type ShopLine = { lead: string; text: string };

/**
 * A Power in the Shop. `name`: the card's name line, also what its labels say. `head`: the heading of the Shop sheet
 * and the Power sheet (2×: its glyph). `mode`: the mode its card's label names. `about`: the Shop sheet's paragraph.
 * `use`: the main button of the Power sheet during a run, which buys one charge and uses it.
 */
type ShopCopy = { name: string; head: string; mode: string; about: ShopLine; use: string };

const shop: Record<AppPower, ShopCopy> = {
  fifty_fifty: {
    name: '50/50',
    head: '50/50',
    mode: 'Solo',
    about: { lead: 'Solo:', text: 'removes two wrong answers from the question.' },
    use: 'Use 50/50',
  },
  double_points: {
    name: 'Double Score',
    head: '2×',
    mode: 'Solo',
    // "lands in", not "is used in": an unfired arm carries to a later run (DESIGN.md 9).
    about: {
      lead: 'Solo:',
      text: 'your next correct answer scores double. The run it lands in also earns double Stepover Points for finishing, 10 instead of 5. A run needs 5 answers, and finishing pays for 3 runs a day.',
    },
    use: 'Use 2×',
  },
  letter_reveal: {
    name: 'Letter Reveal',
    head: 'Letter Reveal',
    mode: 'Logo Quiz',
    about: { lead: 'Logo Quiz:', text: "shows the first letter of the club's name and one more." },
    use: 'Use Letter Reveal',
  },
  league_clue: {
    name: 'Clue',
    head: 'Clue',
    mode: 'Logo Quiz',
    about: { lead: 'Logo Quiz:', text: 'shows where the club plays, its league or its country.' },
    use: 'Use Clue',
  },
};

/** The Shop's Power sections, each in token order (left, then right, as in a run). lib/shop draws what the catalog offers. */
export const shopSections: readonly { tag: string; mode: PowerMode; powers: readonly AppPower[] }[] = [
  { tag: 'Solo Powers', mode: 'solo', powers: ['fifty_fifty', 'double_points'] },
  { tag: 'Logo Quiz Powers', mode: 'logo_quiz', powers: ['letter_reveal', 'league_clue'] },
];

/** A Power's Shop words. */
export function powerShop(power: AppPower): ShopCopy {
  return shop[power];
}

/** The Power sheet's title, its one line on what the Power does, and its main-button label ("Use 50/50"). */
export function powerAbout(power: AppPower, mode: PowerMode): { title: string; does: string; use: string } {
  const { title, does } = find(power, mode);
  return { title, does, use: shop[power].use };
}

/** A token's name lines and accessibility label. `count`: charges held now (after the use, for `on`). */
export function powerFace(power: AppPower, mode: PowerMode, look: PowerLook, count: number): PowerFace {
  const c = find(power, mode);
  if (look === 'on') return c.on(count);
  if (look === 'empty') return { name: c.name, label: `${c.title}, no charges. Get more with Stepover Points` };
  return { name: c.name, label: c.ready(count) };
}

/**
 * The used token after the Power sheet's "Use" bought the charge, so the spend stays in view (DESIGN.md 9).
 * `balance`: the Stepover Points now, null when unknown. The 95-wide Logo Quiz token has no room for "Used": its
 * check badge says it, and the cost takes two lines.
 */
export function spentFace(power: AppPower, mode: PowerMode, cost: number, balance: number | null): PowerFace {
  const left = balance === null ? '' : `, ${num(balance)} left`;
  return {
    name: mode === 'solo' ? ['Used'] : [],
    cost: mode === 'solo' ? `−${num(cost)} Stepover Points` : `−${num(cost)} Stepover\nPoints`,
    label: `${find(power, mode).title} used. ${num(cost)} Stepover Points spent${left}`,
  };
}
