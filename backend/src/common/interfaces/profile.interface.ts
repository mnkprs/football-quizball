export interface Profile {
  id: string;
  username: string;
  elo: number;
  logo_quiz_elo: number;
  logo_quiz_hardcore_elo: number;
  logo_quiz_games_played: number;
  logo_quiz_hardcore_games_played: number;
  games_played: number;
  questions_answered: number;
  correct_answers: number;
  country_code: string | null;
  bio: string | null;
  max_correct_streak: number;
  logo_quiz_correct: number;
  logo_quiz_best_streak: number;
  logo_quiz_hardcore_best_streak: number;
  logo_quiz_normal_correct: number;
  logo_quiz_hardcore_correct: number;
  duel_wins: number;
  logo_duel_wins: number;
  br_wins: number;
  last_active_date: string | null;
  current_daily_streak: number;
  total_questions_all_modes: number;
  modes_played: string[];
  xp: number;
  level: number;
  /** Cumulative bonus free logos unlocked via rewarded ads (widens the free pool). */
  logo_bonus_count: number;
  /** Stepover Points balance — soft currency earned by streaking, spent to unlock themed quizzes. */
  stepovr_points: number;
}

export interface ProStatus {
  is_pro: boolean;
  trial_battle_royale_used: number;
  purchase_type: string | null;
  pro_lifetime_owned: boolean;
  subscription_expires_at: string | null;
  daily_duels_played: number;
  daily_duels_reset_at: string | null;
}

export interface SetProParams {
  isPro: boolean;
  /** Source of the Pro grant. Pass `null` to clear `purchase_type` (admin revoke / full entitlement clear). */
  proSource?: 'subscription' | 'lifetime' | 'admin_grant' | null;
  proLifetimeOwned?: boolean;
  proExpiresAt?: string | null;
  iapPlatform?: 'ios' | 'android';
  iapOriginalTransactionId?: string;
}
