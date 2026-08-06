/**
 * Per-platform captions.
 *
 * Instagram rewards a longer caption plus a wide hashtag set; TikTok's caption
 * is short and 3–5 tags is the norm. Hook variants rotate deterministically off
 * the item id so consecutive posts don't read as the same template.
 */
import type { LogoCard, QuestionCard } from './templates';

export interface Captions {
  instagram: string;
  tiktok: string;
}

const IG_TAGS = [
  '#football', '#soccer', '#footballquiz', '#soccerquiz', '#footballtrivia',
  '#footyquiz', '#guesstheclub', '#footballfans', '#premierleague', '#laliga',
  '#seriea', '#bundesliga', '#championsleague', '#footballhistory', '#quiztime',
];

const TT_TAGS = ['#footballquiz', '#footytok', '#soccer', '#football', '#quiz'];

const QUESTION_HOOKS = [
  'Most people get this wrong.',
  "Real fans only. Let's see.",
  'Harder than it looks.',
  'You either know this or you don’t.',
  'Bet you can’t get this one.',
];

const LOGO_HOOKS = [
  'Name the club. No Googling.',
  'If you know, you know.',
  'Only real fans get this badge.',
  'This one splits the comments every time.',
  'Too easy? Prove it.',
];

/** Stable index into a variant list, keyed on the item's id. */
function variantIndex(key: string, length: number): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % length;
}

export function questionCaptions(card: QuestionCard): Captions {
  const hook = QUESTION_HOOKS[variantIndex(card.id, QUESTION_HOOKS.length)];
  const tags = IG_TAGS.join(' ');

  const instagram = [
    `${hook}`,
    '',
    card.questionText,
    '',
    'Answer in the comments — swipe for the reveal 👉',
    '',
    'More like this in Stepover, free on iOS & Android.',
    '',
    tags,
  ].join('\n');

  const tiktok = `${hook} ${card.questionText} 👇 ${TT_TAGS.join(' ')}`;

  return { instagram, tiktok };
}

export function logoCaptions(card: LogoCard): Captions {
  const hook = LOGO_HOOKS[variantIndex(card.slug, LOGO_HOOKS.length)];
  const tags = IG_TAGS.join(' ');

  const instagram = [
    hook,
    '',
    'Swipe for the answer 👉',
    '',
    'We’ve got 1,600+ badges in the Stepover logo quiz. Free on iOS & Android.',
    '',
    tags,
  ].join('\n');

  const tiktok = `${hook} 👇 ${TT_TAGS.join(' ')}`;

  return { instagram, tiktok };
}
