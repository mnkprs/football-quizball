// Mode-related types for the question chrome.

export type Difficulty = 'EASY' | 'MEDIUM' | 'HARD';

export type Palette = readonly [string, string];

export type AccentTone = 'accent' | 'ember' | 'warn' | 'success' | 'fg';

/**
 * The chrome itself takes only primitives — modes are composed by the caller
 * via content projection. This type is exported as a reference for parent
 * screen state shapes; the chrome does not consume it directly.
 */
export interface QuestionChromeInputs {
  modeLabel: string;
  difficulty?: Difficulty | null;
  timer: number;
  totalTime?: number;
}
