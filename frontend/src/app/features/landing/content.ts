/**
 * Landing-page copy and data. Marketing-only — leaderboard rows and trust
 * counters are illustrative and not wired to any live source.
 */

export type HeroVariant = 'A' | 'B' | 'C';

export interface ModeCard {
  /** machine name — used for data-mode attr + asset filename */
  id: string;
  title: string;
  subtitle: string;
  image: string;
  featured?: boolean;
  badge?: string;
}

export interface HowStep {
  num: string;
  title: string;
  description: string;
}

export interface BoardRow {
  rank: number;
  initials: string;
  avatarBg: string;
  name: string;
  sub: string;
  elo: string;
  delta: string;
  deltaDir: 'up' | 'down';
  tier: 'legend' | 'elite' | 'challenger' | 'contender' | 'grassroots';
  me?: boolean;
}

export interface Testimonial {
  quote: string;
  name: string;
  detail: string;
  initials: string;
  avatarBg: string;
}

export interface FaqEntry {
  q: string;
  a: string;
  open?: boolean;
}

export interface TrustStat {
  label: string;
  value: string;
}

const ASSET_BASE = 'assets/landing-new';

export const NAV_LINKS = [
  { href: '#modes', label: 'Game modes' },
  { href: '#how', label: 'How it works' },
  { href: '#proof', label: 'Leaderboard' },
  { href: '#faq', label: 'FAQ' },
] as const;

export const MODES: readonly ModeCard[] = [
  { id: 'duel',             title: 'Duel',              subtitle: 'Head-to-head ranked ELO. Best of 12.', image: `${ASSET_BASE}/modes/duel.png`,            featured: true, badge: 'Most played' },
  { id: 'battle-royale',    title: 'Battle Royale',     subtitle: '100 in. One walks out.',                image: `${ASSET_BASE}/modes/battle-royale.png` },
  { id: 'blitz',            title: 'Blitz',             subtitle: '60-second rapid fire.',                 image: `${ASSET_BASE}/modes/blitz.png` },
  { id: 'logo-quiz',        title: 'Logo Quiz',         subtitle: 'Guess the club from the crest.',        image: `${ASSET_BASE}/modes/logo-quiz.png` },
  { id: 'player-id',        title: 'Player ID',         subtitle: 'Career path. Two clues. One name.',     image: `${ASSET_BASE}/modes/player-id.png` },
  { id: 'solo',             title: 'Solo Ranked',       subtitle: 'Climb the ladder alone.',               image: `${ASSET_BASE}/modes/solo.png` },
  { id: 'mayhem',           title: 'Mayhem',            subtitle: 'Every round, new rules.',               image: `${ASSET_BASE}/modes/mayhem.png` },
  { id: 'two-player',       title: 'Pass & Play',       subtitle: 'One phone, two fans, no excuses.',      image: `${ASSET_BASE}/modes/two-player.png` },
  { id: 'higher-lower',     title: 'Higher / Lower',    subtitle: 'Transfer fees, goals, caps.',           image: `${ASSET_BASE}/modes/higher-lower.png` },
  { id: 'guess-the-score',  title: 'Guess the Score',   subtitle: 'Classic finishes, your call.',          image: `${ASSET_BASE}/modes/guess-the-score.png` },
  { id: 'geography',        title: 'Geography',         subtitle: 'Stadiums, leagues, cities.',            image: `${ASSET_BASE}/modes/geography.png` },
];

export const HOW_STEPS: readonly HowStep[] = [
  { num: '01', title: 'Download & sign in', description: 'Free on App Store and Play Store. Sign in with Apple, Google or email — under ten seconds.' },
  { num: '02', title: 'Pick a mode',        description: "Quick Duel for ranked. Pass & Play with mates next to you. Solo when you're on the train." },
  { num: '03', title: 'Climb the ladder',   description: 'Every match moves your ELO. Promote through tiers. Top players make the weekly leaderboard.' },
];

export const TIERS = [
  { tier: 'legend',     label: 'Legend',     range: '2000+ ELO' },
  { tier: 'elite',      label: 'Elite',      range: '1700+' },
  { tier: 'challenger', label: 'Challenger', range: '1400+' },
  { tier: 'contender',  label: 'Contender',  range: '1100+' },
  { tier: 'grassroots', label: 'Grassroots', range: '<1100' },
] as const;

export const BOARD_ROWS: readonly BoardRow[] = [
  { rank: 1, initials: 'MK',  avatarBg: '#ef4444', name: 'Marco K.', sub: 'Legend · 87 streak',     elo: '2,184', delta: '+12', deltaDir: 'up',   tier: 'legend' },
  { rank: 2, initials: 'JS',  avatarBg: '#3b82f6', name: 'Júlia S.', sub: 'Legend · 41 streak',     elo: '2,103', delta: '+8',  deltaDir: 'up',   tier: 'legend' },
  { rank: 3, initials: 'OA',  avatarBg: '#22c55e', name: 'Omar A.',  sub: 'Elite · 12 streak',      elo: '1,961', delta: '+24', deltaDir: 'up',   tier: 'elite' },
  { rank: 4, initials: 'LB',  avatarBg: '#a855f7', name: 'Lucas B.', sub: 'Elite',                  elo: '1,852', delta: '−3',  deltaDir: 'down', tier: 'elite' },
  { rank: 5, initials: 'YOU', avatarBg: '#0066d6', name: 'You',      sub: 'Contender · climbing',   elo: '1,247', delta: '+47', deltaDir: 'up',   tier: 'contender', me: true },
];

export const TESTIMONIALS: readonly Testimonial[] = [
  { quote: 'My group chat is unrecognisable. We just send each other our ELO every Sunday now.', name: 'James M.', detail: 'Elite tier · UK',   initials: 'JM', avatarBg: '#3b82f6' },
  { quote: "Logo Quiz alone is worth the install. The Duel mode is dangerous — I've lost two evenings already.", name: 'Anya B.', detail: 'Challenger · DE', initials: 'AB', avatarBg: '#22c55e' },
  { quote: 'Built like a proper game. ELO that means something, no nonsense, no ads. About time.', name: 'Rui O.', detail: 'Legend · PT', initials: 'RO', avatarBg: '#e6a800' },
];

export const FAQS: readonly FaqEntry[] = [
  { q: 'Is StepOver free?',
    a: 'Yes. Every mode, every match, every leaderboard. No ads, no paywalls on core gameplay. We offer an optional Pro tier later this year for fans who want extra stats and themes.',
    open: true },
  { q: 'How does the ELO ranking work?',
    a: 'The same way as chess. Beat someone above you, gain more. Lose to someone below, lose more. Seasons reset partially every two weeks so the ladder stays alive.' },
  { q: 'Do I need internet to play?',
    a: 'Ranked modes (Duel, Battle Royale, Solo Ranked) need a connection. Logo Quiz and Pass & Play work offline once installed.' },
  { q: 'Which leagues are covered?',
    a: "All five major European leagues, Champions League, Europa League, World Cup & Euros history, women's football, and growing. New question packs added every Friday." },
  { q: 'Can I play with my friends?',
    a: 'Three ways: Duel a friend directly, share an invite link to a Battle Royale lobby, or hand the phone around in Pass & Play. Friends list syncs across devices.' },
  { q: 'What devices is it on?',
    a: 'iPhone (iOS 15+) and Android (10+). Tablet layouts ship next month. No desktop version — yet.' },
];

export const TRUST_STRIP: readonly TrustStat[] = [
  { value: '50K+',    label: 'Active players' },
  { value: '4.8',     label: '2,400 App Store reviews' },
  { value: '2.1M',    label: 'Matches played this season' },
  { value: '90s',     label: 'Avg match length' },
];

export const HERO_QUOTE = {
  text: 'Finally a football quiz that takes itself seriously. The ELO system is properly addictive.',
  initials: 'JM',
  avatarBg: '#3b82f6',
  name: 'James M.',
  detail: 'Elite tier · 1,847 ELO',
};

export const HERO_STATS = [
  { value: '50K',  label: 'Active fans',       plus: '+', unit: ''  },
  { value: '2.1M', label: 'Matches played',    plus: '',  unit: ''  },
  { value: '4.8',  label: 'App store rating',  plus: '',  unit: '★' },
  { value: '90',   label: 'Avg match length',  plus: '',  unit: 's' },
] as const;

export const CONTACT_EMAIL = 'support@stepover.app';
export const FOOTER_TAGLINE = 'Football trivia, head-to-head.';
