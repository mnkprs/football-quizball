import { Image } from 'expo-image';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { getDailyMetadata, loadDailyProgress, utcDate, type DailyProgress } from '@/api/daily';
import { AppHeader } from '@/components/app-header';
import { art } from '@/components/art';
import { MainButton, SecondButton } from '@/components/button';
import { ComebackCard, comebackGiveUp } from '@/components/comeback-card';
import { DailyStreakBlock, noticeHeight } from '@/components/daily-streak-block';
import { HeroCard } from '@/components/hero-card';
import { InfoChip } from '@/components/info-chip';
import { MessageBlock } from '@/components/message-block';
import { ModeTile } from '@/components/mode-tile';
import { Screen } from '@/components/screen';
import { failureText } from '@/lib/api';
import { markComebackSeen, readComeback, showComeback, type ComebackPhone } from '@/lib/comeback';
import { liveDailyStreak, streakNotice } from '@/lib/daily-streak';
import { useMoney } from '@/lib/money';
import { useMotion } from '@/lib/motion';
import { askReminderOnce, clearReminder, syncReminder } from '@/lib/reminder';
import { useSession } from '@/lib/session';
import { api } from '@/lib/supabase';
import { colors, textShadows, type } from '@/theme';

export { ErrorBoundary } from '@/components/route-error';

type Profile = {
  username: string;
  current_daily_streak: number;
  /** UTC date of the last play. */
  last_active_date: string | null;
  /** Best Logo Quiz Run Streak (normal mode); missing on a backend without the streak migration. */
  logo_quiz_best_streak?: number;
};
/** `userId`: whose data this is. Home stays mounted under Settings, so a sign-out can change the player before Home reloads. */
type HomeData = { userId: string; profile: Profile; dailyCount: number; daily: DailyProgress; weekScore: number | null };

/** What Home says about today's Daily, and what its button does. */
function dailyCard({ dailyCount: count, daily }: HomeData) {
  if (count === 0) return { status: "Today's questions are not ready yet", action: 'Open Daily', toPlay: false };
  if (daily.answered >= count) return { status: 'Done for today', action: 'See result', toPlay: false };
  if (daily.answered > 0) return { status: `${daily.answered} of ${count} answered`, action: 'Continue Daily', toPlay: true };
  return { status: 'Not played yet today', action: 'Play Daily', toPlay: true };
}

export default function Home() {
  const { session, error: sessionError, retry, guest } = useSession();
  const motion = useMotion();
  const money = useMoney();
  const { refresh } = money;
  const [data, setData] = useState<HomeData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const userId = session?.user.id;
  // The comeback card's two facts; null until read, and on a failed read (no card then).
  const [phone, setPhone] = useState<ComebackPhone | null>(null);
  useEffect(() => {
    readComeback().then(setPhone, () => {});
  }, []);

  const load = useCallback(() => {
    if (!userId) return;
    let live = true;
    refresh();
    Promise.all([
      api<{ profile: Profile | null }>(`/api/solo/profile/${userId}`),
      getDailyMetadata(),
      loadDailyProgress(userId, utcDate()),
      // The Solo tile's number. Caught on its own, so Home never waits on it or fails with it.
      api<{ week_score: number }>('/api/solo/score/me').then((r) => r.week_score, () => null),
    ])
      .then(([res, meta, daily, weekScore]) => {
        if (!live) return;
        setData(res.profile ? { userId, profile: res.profile, dailyCount: meta.count, daily, weekScore } : null);
        setLoadError(res.profile ? null : 'Your profile is not ready yet.');
      })
      .catch((e: unknown) => live && setLoadError(failureText(e)));
    return () => {
      live = false;
    };
  }, [userId, refresh]);
  // On every focus, because a run changes the Points, the Daily Streak, the Streak Freezes (the notice), today's progress and the tile numbers.
  useFocusEffect(load);

  // The reminder follows what Home shows: set again after each focus's load, and when the Streak Freezes arrive.
  // iOS asks once, the first time Home sees a day already played.
  const freezes = money.freezes;
  useEffect(() => {
    if (!data) return;
    // Another player's streak must never be scheduled for this one (sign-out, delete, switch).
    if (data.userId !== userId) {
      clearReminder();
      return;
    }
    const input = { profile: data.profile, freezes };
    (data.profile.last_active_date === utcDate() ? askReminderOnce() : Promise.resolve()).then(() => syncReminder(input));
  }, [data, freezes, userId]);

  const error = sessionError ?? loadError;
  const tryAgain = () => {
    retry();
    load();
  };

  // Another player's data (after a sign-out, delete or switch) is not loaded yet for this one.
  if (error || !data || data.userId !== userId) {
    return (
      <Screen>
        <View style={styles.message}>
          {error ? (
            <MessageBlock title="Could not start" text={error} action={{ label: 'Try again', onPress: tryAgain }} />
          ) : (
            <MessageBlock loading />
          )}
        </View>
      </Screen>
    );
  }

  const { profile, dailyCount, weekScore } = data;
  const daily = dailyCard(data);
  const today = utcDate();
  // A day missed: whether the streak lives depends on a Streak Freeze, so no number until the count loads (as the Profile).
  const streak =
    money.freezes === null && liveDailyStreak(profile, today, 0) !== liveDailyStreak(profile, today, 1)
      ? null
      : liveDailyStreak(profile, today, money.freezes);
  const notice = streakNotice(profile, today, money.freezes, money.freezeUsedOn);
  const go = (href: Href) => () => router.push(href);
  // The Daily top bar shows the Daily Streak Home already knows (no new request); the result still reads its own.
  const openDaily = go(streak === null ? '/daily' : { pathname: '/daily', params: { streak: String(streak) } });
  // The main action is the next thing to do: today's Daily while it is playable, otherwise Logo Quiz.
  const main = daily.toPlay
    ? { label: daily.action, onPress: openDaily }
    : { label: 'Play Logo Quiz', onPress: go('/logo-quiz') };
  const best = profile.logo_quiz_best_streak;
  // Unread Streak Freezes could still bring the notice strip, so the card waits for them rather than swap out.
  const comeback = money.freezes !== null && showComeback(guest, phone, notice);
  const leaveComeback = () => {
    setPhone({ oldApp: true, seen: true });
    markComebackSeen().catch(() => {});
  };

  return (
    <Screen>
      <AppHeader name={profile.username} />

      <View style={styles.plate}>
        <DailyStreakBlock days={streak} held={money.freezes} notice={notice} />
      </View>

      <View style={styles.hero}>
        <HeroCard variant="daily" giveUp={notice ? noticeHeight : comeback ? comebackGiveUp : 0}>
          <View style={styles.heroFill}>
            <Animated.View style={[styles.calendar, notice ? styles.calendarRaised : null, motion.float()]} accessible={false}>
              <Image source={art.daily} style={styles.calendarArt} contentFit="contain" />
            </Animated.View>
            {dailyCount > 0 ? (
              <View style={styles.chip}>
                <InfoChip label={`${dailyCount} questions`} />
              </View>
            ) : null}
            <View style={styles.grow} />
            <Text accessibilityRole="header" style={[type.displayXL, textShadows.hero]}>
              Daily
            </Text>
            <Text style={[type.sub, styles.status]}>{daily.status}</Text>
            <View style={styles.mainAction}>
              <MainButton label={main.label} icon="play" onPress={main.onPress} breatheFrom={0} />
            </View>
            {daily.toPlay ? null : (
              <View style={styles.secondAction}>
                <SecondButton label={daily.action} onPress={openDaily} />
              </View>
            )}
          </View>
        </HeroCard>
      </View>

      <View style={styles.tiles}>
        <View style={styles.tile}>
          <ModeTile
            mode="logoQuiz"
            stat={typeof best === 'number' ? { label: 'Best Run Streak', value: best } : undefined}
            onPress={go('/logo-quiz')}
          />
        </View>
        <View style={styles.tile}>
          <ModeTile
            mode="solo"
            stat={weekScore === null ? undefined : { label: 'Score this week', value: weekScore }}
            onPress={go('/solo')}
          />
        </View>
      </View>

      {/* The open pitch above the tab bar (about 70 at 844); the hero takes anything more. The comeback card replaces it. */}
      {comeback ? (
        <ComebackCard
          onSignIn={() => {
            leaveComeback();
            router.navigate('/profile');
          }}
          onNotNow={leaveComeback}
        />
      ) : (
        <View style={styles.pitch} />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  message: { flexGrow: 1, justifyContent: 'center' },
  plate: { marginTop: 8 },
  hero: { flexGrow: 1, marginTop: 18 },
  heroFill: { flex: 1, paddingTop: 14, paddingHorizontal: 14, paddingBottom: 18 },
  calendar: { position: 'absolute', right: 14, top: 34 },
  // With the notice strip the hero is 40 shorter; the art keeps its size and ends 9 above the main button.
  calendarRaised: { top: 18 },
  calendarArt: { width: 112, height: 112 },
  chip: { flexDirection: 'row' },
  grow: { flexGrow: 1 },
  status: { color: colors.body },
  mainAction: { marginTop: 12 },
  secondAction: { marginTop: 15 },
  tiles: { marginTop: 18, flexDirection: 'row', gap: 10 },
  tile: { flex: 1 },
  pitch: { height: 70 },
});
