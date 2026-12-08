import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { getMyScore, type MyScore } from '@/api/board';
import { utcDate } from '@/api/daily';
import { getProfile, getStanding, type PlayerProfile, type Standing } from '@/api/profile';
import { AppHeader } from '@/components/app-header';
import { ProfileFailedCard } from '@/components/profile-failed-card';
import { PlayerCard, PlayerCardSkeleton } from '@/components/profile-player-card';
import { ScoreCard, ScoreCardSkeleton } from '@/components/profile-score-card';
import { Screen } from '@/components/screen';
import { GuestSignInBlock } from '@/components/sign-in-block';
import { StatTile, StatTileSkeleton } from '@/components/stat-tile';
import { yourPlace } from '@/lib/board';
import { liveDailyStreak } from '@/lib/daily-streak';
import { num } from '@/lib/format';
import { useMoney } from '@/lib/money';
import { useMotion } from '@/lib/motion';
import { logoAccuracy, playingSince } from '@/lib/profile';
import { useSession } from '@/lib/session';
import { spacing } from '@/theme';

export { ErrorBoundary } from '@/components/route-error';

/** null: still loading. Each read settles on its own. */
type Read<T> = T | 'failed' | null;
/** `userId`: whose reads these are, so a switch or sign-out never shows the last player's numbers. */
type Reads = { userId: string; standing: Read<Standing>; profile: Read<PlayerProfile>; mine: Read<MyScore> };

const got = <T,>(r: Read<T>): T | null => (r === null || r === 'failed' ? null : r);

const freezeNote = (n: number) => (n === 0 ? 'No Streak Freeze held' : `${n} Streak ${n === 1 ? 'Freeze' : 'Freezes'} held`);

/** KEEP-SPEC 4: the player's own page. Stepover Points stay in the header chip only (DESIGN.md rule 4). */
export default function Profile() {
  const { session, guest, provider } = useSession();
  const money = useMoney();
  const { refresh } = money;
  const motion = useMotion();
  // The tab bar's height: the tab's own safe-area inset.
  const { bottom } = useSafeAreaInsets();
  const [reads, setReads] = useState<Reads | null>(null);
  const userId = session?.user.id;

  // The reads in flight; a new load, a blur or another player cancels them, so a late reply never lands.
  const cancel = useRef<() => void>(undefined);
  const load = useCallback(() => {
    cancel.current?.();
    if (!userId) return;
    let live = true;
    cancel.current = () => {
      live = false;
    };
    refresh();
    const put = (part: Partial<Reads>) =>
      live &&
      setReads((r) => ({ ...(r?.userId === userId ? r : { userId, standing: null, profile: null, mine: null }), ...part }));
    getStanding(userId).then(
      (standing) => put({ standing }),
      () => put({ standing: 'failed' }),
    );
    // No profile on the server is not a page of zeros: it is numbers that did not load.
    getProfile(userId).then(
      (profile) => put({ profile: profile ?? 'failed' }),
      () => put({ profile: 'failed' }),
    );
    getMyScore().then(
      (mine) => put({ mine }),
      () => put({ mine: 'failed' }),
    );
  }, [userId, refresh]);
  // On every focus: a run changes the numbers, and the name screen may have changed the name or joined the Board.
  useFocusEffect(
    useCallback(() => {
      load();
      return () => cancel.current?.();
    }, [load]),
  );

  const tryAgain = () => {
    const unloaded = (r: Read<unknown>) => r === 'failed';
    setReads((r) =>
      r && {
        ...r,
        standing: unloaded(r.standing) ? null : r.standing,
        profile: unloaded(r.profile) ? null : r.profile,
        mine: unloaded(r.mine) ? null : r.mine,
      },
    );
    load();
  };

  const mineReads = reads && reads.userId === userId ? reads : null;
  const standing = got(mineReads?.standing ?? null);
  const profile = got(mineReads?.profile ?? null);
  const mine = got(mineReads?.mine ?? null);
  const failed = mineReads !== null && [mineReads.standing, mineReads.profile, mineReads.mine].includes('failed');
  const name = standing?.username ?? profile?.username ?? null;
  const createdAt = standing?.created_at ?? session?.user.created_at;
  const how = guest ? 'Guest' : provider === 'google' ? 'Signed in with Google' : 'Signed in with Apple';

  const numbers = () => {
    if (failed) return <ProfileFailedCard short={guest} onRetry={tryAgain} />;
    if (!standing || !profile || !mine) {
      return (
        <View accessible accessibilityLabel="Profile loading" accessibilityState={{ busy: true }}>
          <ScoreCardSkeleton />
          <View style={styles.tiles}>
            <View style={styles.tileRow}>
              <StatTileSkeleton labelWidth={76} />
              <StatTileSkeleton labelWidth={96} />
            </View>
            <View style={styles.tileRow}>
              <StatTileSkeleton labelWidth={88} />
              <StatTileSkeleton labelWidth={64} />
            </View>
          </View>
        </View>
      );
    }
    // rows: [] so the place is the server's own rank; a place only for a joined, placed player.
    const place = yourPlace({ joined: standing.joined, mine, rows: [], userId: userId ?? null });
    const freezes = money.freezes;
    const today = utcDate();
    // A day missed: whether the streak lives depends on a Streak Freeze, so it is not known until they load.
    const streak =
      freezes === null && liveDailyStreak(profile, today, 0) !== liveDailyStreak(profile, today, 1)
        ? null
        : liveDailyStreak(profile, today, freezes);
    const named = profile.logo_quiz_normal_correct;
    const answered = profile.logo_quiz_games_played;
    const accuracy = logoAccuracy(named, answered);
    const accuracyWords = `Accuracy ${accuracy === null ? '–' : `${accuracy}%`}`;
    const tiles = [
      <StatTile
        key="daily"
        streak
        label="Daily Streak"
        value={streak}
        note={freezes === null ? undefined : freezeNote(freezes)}
        freeze={freezes !== null && freezes > 0}
        accessibilityLabel={`Daily Streak ${streak ?? 'not known right now'}${freezes === null ? '' : `. ${freezeNote(freezes)}`}`}
      />,
      <StatTile
        key="run"
        streak
        label="Best Run Streak"
        value={profile.logo_quiz_best_streak}
        note="Logo Quiz"
        accessibilityLabel={`Best Run Streak ${profile.logo_quiz_best_streak}, Logo Quiz`}
      />,
      <StatTile
        key="crests"
        label="Crests named"
        value={named}
        of={answered > 0 ? answered : undefined}
        note={accuracyWords}
        accessibilityLabel={
          answered > 0
            ? `Crests named ${num(named)} of ${num(answered)}. Logo Quiz accuracy ${accuracy}%`
            : `Crests named ${num(named)}. No crests answered yet`
        }
      />,
      <StatTile
        key="solo"
        label="Solo runs"
        value={profile.games_played}
        note="All time"
        accessibilityLabel={`Solo runs ${num(profile.games_played)}, all time`}
      />,
    ];
    return (
      <>
        <ScoreCard
          score={mine.week_score}
          place={place.kind === 'placed' ? place.place : null}
          sessions={mine.sessions}
          best={mine.best_session}
        />
        <View style={styles.tiles}>
          {[0, 2].map((row) => (
            <View key={row} style={styles.tileRow}>
              {tiles.slice(row, row + 2).map((tile, i) => (
                <Animated.View key={tile.key} style={[styles.tile, motion.rise(300 + (row + i) * 40, 300)]}>
                  {tile}
                </Animated.View>
              ))}
            </View>
          ))}
        </View>
      </>
    );
  };

  return (
    <Screen scroll={false}>
      <AppHeader name={name} />

      {/* Runs under the tab bar; the last tile still ends 70 above it. */}
      <ScrollView style={[styles.scroll, { marginBottom: -bottom }]} contentContainerStyle={[styles.content, { paddingBottom: 70 + bottom }]}>
        {name !== null ? (
          <PlayerCard
            name={name}
            how={how}
            since={createdAt ? playingSince(createdAt) : null}
            onRename={() => router.push('/name?mode=rename' as Href)}
          />
        ) : failed ? null : (
          <PlayerCardSkeleton />
        )}

        {guest ? (
          <View style={styles.gap}>
            <GuestSignInBlock />
          </View>
        ) : null}

        <View style={styles.gap}>{numbers()}</View>
      </ScrollView>
      <View style={[styles.fade, { bottom: -bottom }]} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  // Full width, so the pencil's ledge and the cards' edges are not clipped at the column's edge.
  scroll: { flex: 1, marginHorizontal: -spacing.side },
  content: { paddingHorizontal: spacing.side },
  // The Profile and Shop recipe's bottom fade, from the window's bottom edge (insets ignore the column's padding).
  fade: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 104,
    pointerEvents: 'none',
    backgroundImage: 'linear-gradient(180deg, rgba(5,9,20,0) 8%, rgba(5,9,20,0.94) 55%, #050914 76%)',
  },
  gap: { marginTop: 12 },
  tiles: { marginTop: 12, gap: 10 },
  tileRow: { flexDirection: 'row', gap: 10 },
  tile: { flex: 1 },
});
