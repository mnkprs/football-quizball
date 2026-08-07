/**
 * HTML/CSS templates for the 2-slide social carousel.
 *
 * Colours and type roles mirror frontend/src/styles/tokens.css so posts read as
 * the same product as the app. Two content adapters share one shell:
 *   questionSlides() — question + 4 options  →  answer + explanation
 *   logoSlides()     — obscured crest        →  revealed crest
 */

export type Format = 'feed' | 'story';

export const DIMENSIONS: Record<Format, { width: number; height: number }> = {
  feed: { width: 1080, height: 1350 }, // Instagram 4:5 — max feed real estate
  story: { width: 1080, height: 1920 }, // Stories / Reels cover / TikTok photo
};

/** Design tokens lifted from the app's tokens.css. */
const T = {
  bg: '#131313',
  surfaceLow: '#1c1b1b',
  surface: '#201f1f',
  surfaceHigh: '#2a2a2a',
  fg: '#e5e2e1',
  muted: '#a8b3c4',
  accent: '#007AFF',
  accentLight: '#3395ff',
  win: '#22C55E',
  loss: '#ef4444',
  pro: '#e6a800',
};

export interface QuestionCard {
  id: string;
  category: string;
  difficulty: string;
  questionText: string;
  correctAnswer: string;
  wrongChoices: string[];
  explanation?: string | null;
  /** 0–1 share of players who answered correctly; omitted when sample is thin. */
  solveRate?: number | null;
}

export interface LogoCard {
  slug: string;
  teamName: string;
  league: string;
  country?: string;
  /** Obscured/eroded crest shown on slide 1. */
  obscuredUrl: string;
  /** True crest shown on slide 2. */
  realUrl: string;
  /** Which erasure level was chosen — for logging, not rendering. */
  tierUsed: 'easy' | 'hard';
}

const CATEGORY_LABELS: Record<string, string> = {
  HISTORY: 'Football History',
  GEOGRAPHY: 'Football Geography',
  GUESS_SCORE: 'Guess the Score',
  HIGHER_OR_LOWER: 'Higher or Lower',
  PLAYER_ID: 'Name the Player',
  GOSSIP: 'Transfer Gossip',
  TOP_5: 'Top 5',
  LOGO_QUIZ: 'Name the Club',
};

/** Stable index into a variant list, keyed on an item's id — same id, same pick. */
export function variantIndex(key: string, length: number): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % length;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Long questions need to step down or they overflow the card. */
function questionFontSize(text: string): number {
  if (text.length > 150) return 46;
  if (text.length > 110) return 52;
  if (text.length > 75) return 60;
  return 68;
}

function optionFontSize(options: string[]): number {
  const longest = Math.max(...options.map((o) => o.length));
  if (longest > 32) return 32;
  if (longest > 22) return 36;
  return 40;
}

function baseCss(format: Format, fontFaceCss: string): string {
  const { width, height } = DIMENSIONS[format];
  return `
${fontFaceCss}
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: ${width}px; height: ${height}px; }
body {
  background: ${T.bg};
  color: ${T.fg};
  font-family: 'Inter', sans-serif;
  -webkit-font-smoothing: antialiased;
  overflow: hidden;
}
.card {
  position: relative;
  width: ${width}px;
  height: ${height}px;
  padding: 84px 72px 72px;
  display: flex;
  flex-direction: column;
  isolation: isolate;
}
/* Stadium-glow backdrop: accent bloom top, warm floor light bottom. */
.card::before {
  content: '';
  position: absolute; inset: 0; z-index: -2;
  background:
    radial-gradient(120% 65% at 50% -12%, rgba(0,122,255,0.28) 0%, rgba(0,122,255,0.06) 42%, transparent 68%),
    radial-gradient(90% 45% at 50% 112%, rgba(230,168,0,0.10) 0%, transparent 60%),
    ${T.bg};
}
/* Fine grid so flat areas aren't dead. */
.card::after {
  content: '';
  position: absolute; inset: 0; z-index: -1;
  background-image:
    linear-gradient(rgba(255,255,255,0.022) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255,255,255,0.022) 1px, transparent 1px);
  background-size: 54px 54px;
  mask-image: radial-gradient(75% 60% at 50% 40%, #000 0%, transparent 100%);
}

.eyebrow { display: flex; align-items: center; gap: 16px; }
.chip {
  font-family: 'Lexend', sans-serif;
  font-weight: 600;
  font-size: 24px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  padding: 12px 22px;
  border-radius: 9999px;
  background: rgba(0,122,255,0.15);
  color: ${T.accentLight};
  border: 1px solid rgba(0,122,255,0.30);
  white-space: nowrap;
}
.chip--hard  { background: rgba(239,68,68,0.13); color: #ff8080; border-color: rgba(239,68,68,0.30); }
.chip--medium{ background: rgba(230,168,0,0.13); color: ${T.pro};  border-color: rgba(230,168,0,0.30); }
.chip--easy  { background: rgba(34,197,94,0.13); color: #5ee08a;  border-color: rgba(34,197,94,0.30); }
.chip--ghost { background: rgba(255,255,255,0.05); color: ${T.muted}; border-color: rgba(255,255,255,0.10); }

.question {
  font-family: 'Lexend', sans-serif;
  font-weight: 800;
  line-height: 1.14;
  letter-spacing: -0.018em;
  margin-top: 44px;
}

.options { display: flex; flex-direction: column; gap: 20px; margin-top: 56px; }
.option {
  display: flex; align-items: center; gap: 26px;
  background: ${T.surfaceLow};
  border: 2px solid rgba(255,255,255,0.07);
  border-radius: 22px;
  padding: 26px 30px;
  font-family: 'Lexend', sans-serif;
  font-weight: 600;
  color: ${T.fg};
}
.option__letter {
  flex: 0 0 auto;
  width: 60px; height: 60px;
  display: grid; place-items: center;
  border-radius: 16px;
  background: ${T.surfaceHigh};
  color: ${T.muted};
  font-family: 'Space Grotesk', sans-serif;
  font-weight: 700;
  font-size: 32px;
}
.option__text { flex: 1 1 auto; }
.option__mark { flex: 0 0 auto; font-size: 40px; line-height: 1; }

.option--correct {
  background: rgba(34,197,94,0.14);
  border-color: ${T.win};
  box-shadow: 0 0 60px rgba(34,197,94,0.22);
}
.option--correct .option__letter { background: ${T.win}; color: #08240f; }
.option--correct .option__text   { color: #d8ffe4; }
.option--dim { opacity: 0.34; }

.explain {
  margin-top: 28px;
  background: ${T.surface};
  border: 1px solid rgba(255,255,255,0.07);
  border-left: 4px solid ${T.accent};
  border-radius: 18px;
  padding: 28px 32px;
  font-size: 28px;
  line-height: 1.45;
  color: ${T.muted};
}

/* Explanations vary a lot in length; centring the block stops short ones from
   leaving a dead zone between the text and the footer. */
.answer-body {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
/* Slide 3 leads with the answer itself, so it gets display type. */
.answer-name {
  font-family: 'Alfa Slab One', serif;
  font-size: 78px;
  line-height: 1.06;
  letter-spacing: 0.005em;
  margin-top: 48px;
  color: ${T.win};
}
.explain--lead {
  margin-top: 40px;
  font-size: 34px;
  color: ${T.fg};
}

.stat {
  display: inline-flex; align-items: baseline; gap: 12px;
  margin-top: 40px;
  font-family: 'Space Grotesk', sans-serif;
  font-weight: 700;
}
.stat__num { font-size: 76px; color: ${T.pro}; line-height: 1; }
.stat__label {
  font-family: 'Lexend', sans-serif; font-weight: 600;
  font-size: 26px; color: ${T.muted};
  text-transform: uppercase; letter-spacing: 0.10em;
}

.footer {
  margin-top: auto;
  padding-top: 32px;
  border-top: 1px solid rgba(255,255,255,0.09);
  display: flex; align-items: center; justify-content: space-between; gap: 24px;
}
.brand { display: flex; align-items: center; gap: 16px; }
.brand__mark { width: 56px; height: 56px; object-fit: contain; }
.brand__name {
  font-family: 'Alfa Slab One', serif;
  font-size: 34px;
  letter-spacing: 0.01em;
  color: ${T.fg};
}
.cta {
  font-family: 'Lexend', sans-serif; font-weight: 600;
  font-size: 26px; color: ${T.muted};
  text-align: right; line-height: 1.3;
}
.cta strong { color: ${T.accentLight}; font-weight: 800; }

/* ---- Logo-reveal specifics ----
   Both slides share one skeleton: eyebrow, a fixed-height headline slot, the
   crest, a fixed-height caption slot, footer. The slots are fixed so the badge
   lands on exactly the same pixels on slide 1 and slide 2 — otherwise a
   two-line headline shunts the crest down and the reveal appears to jump. */
.headline-slot {
  height: 176px;
  margin-top: 36px;
  display: flex;
  align-items: flex-start;
  overflow: hidden;
}
.headline {
  font-family: 'Alfa Slab One', serif;
  font-size: 78px;
  line-height: 1.06;
  letter-spacing: 0.005em;
}
.headline--reveal { color: ${T.win}; }
.caption-slot {
  height: 150px;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.crest-stage {
  flex: 1 1 auto;
  display: grid; place-items: center;
  position: relative;
  margin: 24px 0;
}
.crest-stage::before {
  content: '';
  position: absolute;
  width: 720px; height: 720px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(0,122,255,0.22) 0%, transparent 66%);
}
/* Crests are opaque 512px squares on white, so we frame them on a deliberate
   light plinth rather than letting a raw white box sit on the dark card. */
.crest-plinth {
  position: relative;
  width: 620px; height: 620px;
  border-radius: 48px;
  background: #ffffff;
  border: 1px solid rgba(255,255,255,0.18);
  box-shadow: 0 40px 90px rgba(0,0,0,0.65), 0 0 0 12px rgba(255,255,255,0.04);
  display: grid; place-items: center;
  overflow: hidden;
}
.crest {
  width: 520px; height: 520px;
  object-fit: contain;
}
.team-meta {
  font-family: 'Lexend', sans-serif; font-weight: 600;
  font-size: 32px; color: ${T.muted};
  letter-spacing: 0.04em;
}
.swipe {
  font-family: 'Lexend', sans-serif; font-weight: 800;
  font-size: 34px; color: ${T.accentLight};
  letter-spacing: 0.02em;
}
`;
}

function shell(format: Format, fontFaceCss: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss(
    format,
    fontFaceCss,
  )}</style></head><body>${body}</body></html>`;
}

function difficultyChipClass(difficulty: string): string {
  const d = difficulty.toLowerCase();
  if (d === 'hard') return 'chip chip--hard';
  if (d === 'medium') return 'chip chip--medium';
  if (d === 'easy') return 'chip chip--easy';
  return 'chip chip--ghost';
}

function brandFooter(ctaHtml: string, emblemDataUri: string): string {
  return `
<div class="footer">
  <div class="brand">
    <img class="brand__mark" src="${emblemDataUri}" alt="">
    <span class="brand__name">Stepover</span>
  </div>
  <div class="cta">${ctaHtml}</div>
</div>`;
}

export interface RenderContext {
  format: Format;
  fontFaceCss: string;
  emblemDataUri: string;
}

/**
 * Three slides: question → answer → why.
 *
 * Slides 1 and 2 are deliberately identical in layout — same question size,
 * same option rows, nothing added or removed. Only the highlight changes, so
 * swiping reads as the answer lighting up in place rather than the card
 * reflowing under you. That's why the explanation lives on slide 3 instead of
 * being appended to slide 2.
 *
 * Option order is deterministic per question id so a re-render is identical.
 */
export function questionSlides(
  card: QuestionCard,
  ctx: RenderContext,
): [string, string, string] {
  const options = orderedOptions(card);
  const qSize = questionFontSize(card.questionText);
  const oSize = optionFontSize(options);
  const letters = ['A', 'B', 'C', 'D'];
  const categoryLabel = CATEGORY_LABELS[card.category] ?? card.category.replace(/_/g, ' ');

  const head = `
<div class="eyebrow">
  <span class="chip">${escapeHtml(categoryLabel)}</span>
  <span class="${difficultyChipClass(card.difficulty)}">${escapeHtml(card.difficulty)}</span>
</div>
<div class="question" style="font-size:${qSize}px">${escapeHtml(card.questionText)}</div>`;

  const optionRows = (reveal: boolean) =>
    options
      .map((opt, i) => {
        const isCorrect = opt === card.correctAnswer;
        const cls = reveal
          ? isCorrect
            ? 'option option--correct'
            : 'option option--dim'
          : 'option';
        const mark = reveal ? (isCorrect ? '✅' : '') : '';
        return `<div class="${cls}" style="font-size:${oSize}px">
  <span class="option__letter">${letters[i]}</span>
  <span class="option__text">${escapeHtml(opt)}</span>
  <span class="option__mark">${mark}</span>
</div>`;
      })
      .join('\n');

  const slide1 = shell(
    ctx.format,
    ctx.fontFaceCss,
    `<div class="card">
  ${head}
  <div class="options">${optionRows(false)}</div>
  ${brandFooter('Answer<br><strong>in the comments 👇</strong>', ctx.emblemDataUri)}
</div>`,
  );

  // Same head, same question size, same rows — only the highlight differs.
  const slide2 = shell(
    ctx.format,
    ctx.fontFaceCss,
    `<div class="card">
  ${head}
  <div class="options">${optionRows(true)}</div>
  ${brandFooter('Swipe for<br><strong>why →</strong>', ctx.emblemDataUri)}
</div>`,
  );

  const statHtml =
    card.solveRate != null
      ? `<div class="stat">
  <span class="stat__num">${Math.round(card.solveRate * 100)}%</span>
  <span class="stat__label">of players got it right</span>
</div>`
      : '';

  const explainHtml = card.explanation
    ? `<div class="explain explain--lead">${escapeHtml(card.explanation)}</div>`
    : '';

  const slide3 = shell(
    ctx.format,
    ctx.fontFaceCss,
    `<div class="card">
  <div class="eyebrow">
    <span class="chip chip--easy">Answer</span>
    <span class="${difficultyChipClass(card.difficulty)}">${escapeHtml(card.difficulty)}</span>
  </div>
  <div class="answer-body">
    <div class="answer-name">${escapeHtml(card.correctAnswer)}</div>
    ${explainHtml}
    ${statHtml}
  </div>
  ${brandFooter('2,500+ more questions<br><strong>in Stepover</strong>', ctx.emblemDataUri)}
</div>`,
  );

  return [slide1, slide2, slide3];
}

/**
 * Deterministic shuffle keyed on the question id — the same question always
 * renders with the answer in the same slot, so re-runs are byte-identical.
 */
function orderedOptions(card: QuestionCard): string[] {
  const all = [card.correctAnswer, ...card.wrongChoices];
  let seed = 0;
  for (const ch of card.id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;

  const out = [...all];
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * `league` is sometimes a comma-joined list like "Champions League, Bundesliga".
 * The continental competition is noise as a hint — nearly every big club is in
 * one — so prefer the domestic league, which is what actually narrows a guess.
 */
function leagueLabel(league: string): string {
  const parts = league
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const domestic = parts.filter((p) => !/champions league|europa|conference/i.test(p));
  return (domestic[0] ?? parts[0]) ?? '';
}

/**
 * The chip already says "Name the club" and a stripped crest makes the task
 * obvious, so the headline carries the stake rather than repeating the
 * instruction. Variants rotate per slug so a feed of these doesn't read as one
 * template. Voice per PRODUCT.md: confident, concise, never cute.
 */
const LOGO_HEADLINES = [
  'NO<br>GOOGLING.',
  'THE BADGE<br>IS ENOUGH.',
  'KNOW IT<br>OR DON’T.',
  'ONE LOOK.<br>THAT’S ALL.',
  'HALF A CREST.<br>GO ON.',
];

/** Club names vary a lot in length but must stay inside the two-line slot. */
function teamNameSize(name: string): number {
  if (name.length > 22) return 46;
  if (name.length > 16) return 56;
  if (name.length > 11) return 66;
  return 78;
}

/** Slide 1: obscured crest. Slide 2: the real badge + club name. */
export function logoSlides(card: LogoCard, ctx: RenderContext): [string, string] {
  const label = leagueLabel(card.league);
  const leagueChip = label ? `<span class="chip chip--ghost">${escapeHtml(label)}</span>` : '';
  const headline = LOGO_HEADLINES[variantIndex(card.slug, LOGO_HEADLINES.length)];

  const slide1 = shell(
    ctx.format,
    ctx.fontFaceCss,
    `<div class="card">
  <div class="eyebrow">
    <span class="chip">Name the Club</span>
    ${leagueChip}
  </div>
  <div class="headline-slot"><div class="headline">${headline}</div></div>
  <div class="crest-stage">
    <div class="crest-plinth"><img class="crest" src="${escapeHtml(card.obscuredUrl)}" alt=""></div>
  </div>
  <div class="caption-slot"><div class="swipe">Guess, then swipe →</div></div>
  ${brandFooter('Answer<br><strong>in the comments 👇</strong>', ctx.emblemDataUri)}
</div>`,
  );

  const meta = [label, card.country].filter(Boolean).join(' · ');

  const slide2 = shell(
    ctx.format,
    ctx.fontFaceCss,
    `<div class="card">
  <div class="eyebrow">
    <span class="chip chip--easy">Answer</span>
    ${leagueChip}
  </div>
  <div class="headline-slot">
    <div class="headline headline--reveal" style="font-size:${teamNameSize(
      card.teamName,
    )}px">${escapeHtml(card.teamName)}</div>
  </div>
  <div class="crest-stage">
    <div class="crest-plinth"><img class="crest" src="${escapeHtml(card.realUrl)}" alt=""></div>
  </div>
  <div class="caption-slot">${meta ? `<div class="team-meta">${escapeHtml(meta)}</div>` : ''}</div>
  ${brandFooter(
    '1,600+ more badges<br><strong>in Stepover</strong>',
    ctx.emblemDataUri,
  )}
</div>`,
  );

  return [slide1, slide2];
}
