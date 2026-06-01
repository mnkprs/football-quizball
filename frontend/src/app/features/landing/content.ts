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
  tier: 'goat' | 'ballon_dor' | 'starting_xi' | 'pro' | 'substitute' | 'academy' | 'sunday_league';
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
  { id: 'battle-royale',    title: 'Battle Royale',     subtitle: '100 in. One walks out.',                image: `${ASSET_BASE}/modes/battle-royale.png`, badge: 'Soon' },
  { id: 'blitz',            title: 'Blitz',             subtitle: '60-second rapid fire.',                 image: `${ASSET_BASE}/modes/blitz.png`,         badge: 'Soon' },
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
  { num: '03', title: 'Climb the ladder',   description: 'Every match moves your ELO. Promote through tiers. Top players top the global ladder.' },
];

export const TIERS = [
  { tier: 'goat',          label: 'GOAT',          range: '2400+ ELO' },
  { tier: 'ballon_dor',    label: "Ballon d'Or",   range: '2000+' },
  { tier: 'starting_xi',   label: 'Starting XI',   range: '1650+' },
  { tier: 'pro',           label: 'Pro',           range: '1300+' },
  { tier: 'substitute',    label: 'Substitute',    range: '1000+' },
  { tier: 'academy',       label: 'Academy',       range: '750+' },
  { tier: 'sunday_league', label: 'Sunday League', range: '<750' },
] as const;

export const BOARD_ROWS: readonly BoardRow[] = [
  { rank: 1, initials: 'MK',  avatarBg: '#ef4444', name: 'Marco K.', sub: "Ballon d'Or · 87 streak", elo: '2,184', delta: '+12', deltaDir: 'up',   tier: 'ballon_dor' },
  { rank: 2, initials: 'JS',  avatarBg: '#3b82f6', name: 'Júlia S.', sub: "Ballon d'Or · 41 streak", elo: '2,103', delta: '+8',  deltaDir: 'up',   tier: 'ballon_dor' },
  { rank: 3, initials: 'OA',  avatarBg: '#22c55e', name: 'Omar A.',  sub: 'Starting XI · 12 streak', elo: '1,961', delta: '+24', deltaDir: 'up',   tier: 'starting_xi' },
  { rank: 4, initials: 'LB',  avatarBg: '#a855f7', name: 'Lucas B.', sub: 'Starting XI',             elo: '1,852', delta: '−3',  deltaDir: 'down', tier: 'starting_xi' },
  { rank: 5, initials: 'YOU', avatarBg: '#0066d6', name: 'You',      sub: 'Substitute · climbing',   elo: '1,247', delta: '+47', deltaDir: 'up',   tier: 'substitute', me: true },
];

export const TESTIMONIALS: readonly Testimonial[] = [
  { quote: 'My group chat is unrecognisable. We just send each other our ELO every Sunday now.', name: 'James M.', detail: 'Starting XI · UK',   initials: 'JM', avatarBg: '#3b82f6' },
  { quote: "Logo Quiz alone is worth the install. The Duel mode is dangerous — I've lost two evenings already.", name: 'Anya B.', detail: 'Pro · DE', initials: 'AB', avatarBg: '#22c55e' },
  { quote: 'Built like a proper game. ELO that means something, no nonsense. About time.', name: 'Rui O.', detail: "Ballon d'Or · PT", initials: 'RO', avatarBg: '#e6a800' },
];

export const FAQS: readonly FaqEntry[] = [
  { q: 'Is StepOver free?',
    a: 'Yes — free to play, with every mode and leaderboard included. The free version is ad-supported. A one-time $4.99 unlock removes ads and adds the full logo pool and unlimited duels — no subscription.',
    open: true },
  { q: 'How does the ELO ranking work?',
    a: 'The same way as chess. Beat someone above you, gain more. Lose to someone below, lose more. Climb seven tiers from Sunday League to GOAT.' },
  { q: 'Do I need internet to play?',
    a: 'Ranked modes (Duel, Battle Royale, Solo Ranked) need a connection. Logo Quiz and Pass & Play work offline once installed.' },
  { q: 'Which leagues are covered?',
    a: "All five major European leagues, Champions League, Europa League, World Cup & Euros history, women's football — and growing." },
  { q: 'Can I play with my friends?',
    a: 'Two ways: jump into an online Duel, or hand the phone around in local Pass & Play. More social features are on the way.' },
  { q: 'What devices is it on?',
    a: 'iPhone (iOS 15+) and Android (6.0+). Tablet layouts are in progress. No desktop version — yet.' },
];

export const TRUST_STRIP: readonly TrustStat[] = [
  { value: '50K+',    label: 'Active players' },
  { value: '4.8',     label: '2,400 App Store reviews' },
  { value: '2.1M',    label: 'Matches played' },
  { value: '90s',     label: 'Avg match length' },
];

export const HERO_QUOTE = {
  text: 'Finally a football quiz that takes itself seriously. The ELO system is properly addictive.',
  initials: 'JM',
  avatarBg: '#3b82f6',
  name: 'James M.',
  detail: 'Starting XI · 1,847 ELO',
};

export const HERO_STATS = [
  { value: '50K',  label: 'Active fans',       plus: '+', unit: ''  },
  { value: '2.1M', label: 'Matches played',    plus: '',  unit: ''  },
  { value: '4.8',  label: 'App store rating',  plus: '',  unit: '★' },
  { value: '90',   label: 'Avg match length',  plus: '',  unit: 's' },
] as const;

export const CONTACT_EMAIL = 'support@stepover.xyz';
export const FOOTER_TAGLINE = 'Football trivia, head-to-head.';
