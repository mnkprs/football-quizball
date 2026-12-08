import AsyncStorage from '@react-native-async-storage/async-storage';

import { api } from '../lib/supabase';
import type { XpAward } from './solo';

/** One Daily question. The answer ships with it; the server still grades. */
export type DailyQuestion = {
  question_text: string;
  correct_answer: string;
  /** 3 options, reshuffled on every fetch. */
  choices: string[];
  explanation: string;
};

/** POST /api/daily/answer. */
export type DailyAnswerResult = {
  correct: boolean;
  correct_answer: string;
  explanation: string;
  /** Absent when this question was already answered by this player today. */
  xp?: XpAward;
};

/** GET /api/daily/metadata. Says nothing about the player. */
export type DailyMetadata = {
  /** Questions in today's set; 0 until it is generated. */
  count: number;
  /** The next 00:00 UTC, ISO. */
  resetsAt: string;
};

/** Today's (UTC) set. Empty when today's set is not generated yet. Public. */
export async function getDailyQuestions(): Promise<DailyQuestion[]> {
  return (await api<{ questions: DailyQuestion[] }>('/api/daily/questions')).questions;
}

/** Public, and unlike getDailyQuestions it never starts generating today's set. */
export function getDailyMetadata(): Promise<DailyMetadata> {
  return api('/api/daily/metadata');
}

/** Null when today's set or that index does not exist (or the UTC day rolled over mid-run). */
export function submitDailyAnswer(questionIndex: number, answer: string): Promise<DailyAnswerResult | null> {
  return api('/api/daily/answer', { body: { question_index: questionIndex, answer }, empty: true });
}

/** The Daily's day: the UTC date, as the server keys it. */
export const utcDate = (now = new Date()) => now.toISOString().slice(0, 10);

/**
 * Answers given so far today, counted from the first question (the set's order is fixed for the day). `pending`: the
 * choice sent for the next question whose verdict has not been saved; a later sitting sends that same choice again.
 */
export type DailyProgress = { answered: number; correct: number; pending?: { index: number; choice: string } };

const progressKey = (userId: string) => `daily-progress:${userId}`;

// The server records answers in user_daily_progress but no endpoint reads it back, so this device keeps the count.
// shortcut: progress is per device; a second device starts today's Daily again (re-answers earn nothing). Upgrade with a server progress endpoint.
export async function loadDailyProgress(userId: string, date: string): Promise<DailyProgress> {
  const saved = JSON.parse((await AsyncStorage.getItem(progressKey(userId))) ?? 'null');
  return saved?.date === date
    ? { answered: saved.answered, correct: saved.correct, ...(saved.pending ? { pending: saved.pending } : {}) }
    : { answered: 0, correct: 0 };
}

/** One key per player, overwritten each day. */
export function saveDailyProgress(userId: string, date: string, progress: DailyProgress): Promise<void> {
  return AsyncStorage.setItem(progressKey(userId), JSON.stringify({ date, ...progress }));
}
