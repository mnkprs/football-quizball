import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { getBoard, getMyScore, type Board as BoardData, type MyScore } from '@/api/board';
import { getStanding, type Standing } from '@/api/profile';
import { AppHeader } from '@/components/app-header';
import { CompactChampion, EmptyCard, FailedCard, TallChampion } from '@/components/board-champion';
import { PlaceBlock } from '@/components/board-place';
import { BoardRowCard, ROW_GAP, ROW_HEIGHT } from '@/components/board-row';
import { BoardSkeleton, PlaceSkeleton } from '@/components/board-skeleton';
import { FloodlightTitle } from '@/components/floodlight-title';
import { Glyph } from '@/components/glyph';
import { InfoChip } from '@/components/info-chip';
import { Screen } from '@/components/screen';
import { nextReset, resetWords, yourPlace } from '@/lib/board';
import { useMotion } from '@/lib/motion';
import { useSession } from '@/lib/session';
import { colors, edge, radius, spacing, type } from '@/theme';

export { ErrorBoundary } from '@/components/route-error';

/** Title (8 + 52) and chips (10 + 24) and 10 more: where the champion starts, under the pinned header. */
const TOP = 104;
/** The place block sits this far above the tab bar. */
const BLOCK_BOTTOM = 10;
const TALL_MIN = 244;
const EMPTY_MIN = 300;
/** The loading skeleton: compact champion, 12, five rows. */
const SKELETON = 124 + 12 + 5 * ROW_HEIGHT + 4 * ROW_GAP;

/** A player's own read, tied to whose it is: a sign-out or switch must never show the last player's numbers. */
type Own<T> = { userId: string; value: T | 'failed' };

/**
 * The reset chip, counted on the phone to the next Monday 00:00 UTC, so it is real while the Board loads or fails.
 * Its text grows no more than 1.15x with Larger Text, so the countdown is never cut; the Solo Score chip shrinks instead.
 */
function ResetChip({ now }: { now: number }) {
  const words = resetWords(nextReset(now), now);
  return (
    <View accessible accessibilityRole="timer" accessibilityLabel={words} style={styles.resetChip}>
      <Glyph name="clock" size={14} color={colors.mist} stroke={2.6} />
      <Text style={type.smallCaps} numberOfLines={1} maxFontSizeMultiplier={1.15}>
        {words}
      </Text>
    </View>
  );
}

/** DESIGN 6 and the Keep recipes: this week's Solo Score. Three reads, each settling on its own. */
export default function Board() {
  const { session } = useSession();
  const motion = useMotion();
  const userId = session?.user.id ?? null;
  const [board, setBoard] = useState<BoardData | 'failed' | null>(null);
  const [mine, setMine] = useState<Own<MyScore> | null>(null);
  const [standing, setStanding] = useState<Own<Standing> | null>(null);
  const [now, setNow] = useState(Date.now);
  const [viewport, setViewport] = useState(0);
  const [blockH, setBlockH] = useState(0);

  // The reads in flight; a new load, a blur or another player cancels them, so a late reply never lands.
  const cancel = useRef<() => void>(undefined);
  const load = useCallback(() => {
    cancel.current?.();
    if (!userId) return;
    let live = true;
    cancel.current = () => {
      live = false;
    };
    getBoard().then(
      (b) => live && setBoard(b),
      () => live && setBoard('failed'),
    );
    getMyScore().then(
      (value) => live && setMine({ userId, value }),
      () => live && setMine({ userId, value: 'failed' }),
    );
    getStanding(userId).then(
      (value) => live && setStanding({ userId, value }),
      () => live && setStanding({ userId, value: 'failed' }),
    );
  }, [userId]);
  // On every focus: a Solo run, a join or a rename elsewhere changes all three. The reset chip, each minute while
  // focused; when the week turns over under it, the Board reads again (last week's places are not this week's).
  useFocusEffect(
    useCallback(() => {
      load();
      setNow(Date.now());
      let week = nextReset(Date.now());
      const timer = setInterval(() => {
        const t = Date.now();
        setNow(t);
        if (nextReset(t) !== week) {
          week = nextReset(t);
          load();
        }
      }, 60_000);
      return () => {
        clearInterval(timer);
        cancel.current?.();
      };
    }, [load]),
  );

  const retry = () => {
    setBoard(null);
    load();
  };

  const myScore = mine?.userId === userId && mine.value !== 'failed' ? mine.value : null;
  const myStanding = standing?.userId === userId && standing.value !== 'failed' ? standing.value : null;
  const ownFailed = (mine?.userId === userId && mine.value === 'failed') || (standing?.userId === userId && standing.value === 'failed');
  const rows = board && board !== 'failed' ? board.rows : null;
  const place = yourPlace({ joined: myStanding ? myStanding.joined : null, mine: myScore, rows, userId });
  // The own read is fresher than the Board's row (see yourPlace), which only stands in while it loads.
  const ownRow = userId === null ? undefined : rows?.find((r) => r.id === userId);
  const runs = myScore
    ? { sessions: myScore.sessions, best: myScore.best_session }
    : ownRow
      ? { sessions: ownRow.sessions, best: ownRow.best_session }
      : null;

  // A joined player with no run in an empty week: no block is drawn, and the empty card holds the one Play Solo
  // (also when the place cannot be known).
  const emptyJoined = rows?.length === 0 && place.kind === 'noRun';
  // A place that cannot be known (one of its reads failed) is left out rather than loading forever.
  const hasBlock = !emptyJoined && !(place.kind === 'unknown' && ownFailed);

  // The tall card takes the height the rows leave above the block (12 above it), so a small week fills the screen.
  const room = viewport - TOP - (hasBlock ? BLOCK_BOTTOM + blockH + 12 : BLOCK_BOTTOM);
  const below = rows && rows.length > 1 ? 12 + (rows.length - 1) * ROW_HEIGHT + (rows.length - 2) * ROW_GAP : 0;
  const tallMin = rows?.length === 0 ? EMPTY_MIN : TALL_MIN;
  const tallH = Math.max(tallMin, room - below);
  const compact = rows !== null && rows.length >= 5;
  // The list scrolls under the dock: then the last row ends 28 above the block, where the dock is solid.
  const scrolls = compact || (board === null ? SKELETON > room : room - below < tallMin);
  const fade = scrolls ? 28 : 12;

  const playSolo = () => router.push('/solo');
  const joinBoard = () => router.push('/name?mode=join' as Href);

  let content;
  if (board === null) {
    content = <BoardSkeleton />;
  } else if (board === 'failed') {
    content = <FailedCard height={tallH} onRetry={retry} />;
  } else if (board.rows.length === 0) {
    content = <EmptyCard height={tallH} onPlay={hasBlock ? undefined : playSolo} />;
  } else {
    const [first, ...rest] = board.rows;
    content = (
      <>
        <Animated.View style={motion.rise(100)}>
          {compact ? (
            <CompactChampion row={first} own={first.id === userId} />
          ) : (
            <TallChampion row={first} own={first.id === userId} height={tallH} />
          )}
        </Animated.View>
        {rest.length > 0 ? (
          <View style={styles.rows}>
            {rest.map((r, i) => (
              <Animated.View key={r.id} style={motion.rise(200 + i * 40, 300)}>
                <BoardRowCard row={r} own={r.id === userId} />
              </Animated.View>
            ))}
          </View>
        ) : null}
      </>
    );
  }

  return (
    <Screen scroll={false}>
      <AppHeader name={myStanding?.username ?? null} />

      <View style={styles.area} onLayout={(e) => setViewport(e.nativeEvent.layout.height)}>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[styles.content, { paddingBottom: hasBlock ? blockH + BLOCK_BOTTOM + fade : BLOCK_BOTTOM }]}
          alwaysBounceVertical={false}>
          <View style={styles.title}>
            <FloodlightTitle text="Board" />
          </View>
          <View style={styles.chips}>
            <View style={styles.shrink}>
              <InfoChip label="Solo Score, this week" tone="violet" />
            </View>
            <ResetChip now={now} />
          </View>
          <View style={styles.board}>{content}</View>
        </ScrollView>

        {hasBlock ? (
          <>
            {/* Rows fade out above the block and never show around it. */}
            <View style={[styles.dock, { top: viewport - BLOCK_BOTTOM - blockH - fade }]}>
              <View style={[styles.dockFade, { height: fade }]} />
              <View style={styles.dockSolid} />
            </View>
            <Animated.View
              style={[styles.block, motion.rise(250, 300)]}
              onLayout={(e) => setBlockH(e.nativeEvent.layout.height)}>
              {place.kind === 'unknown' ? (
                <PlaceSkeleton />
              ) : (
                <PlaceBlock place={place} runs={runs} onPlay={playSolo} onJoin={joinBoard} />
              )}
            </Animated.View>
          </>
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  // Full width, as the Shop's list, so nothing is clipped at the column's edge.
  area: { flex: 1, marginHorizontal: -spacing.side },
  scroll: { flex: 1 },
  content: { paddingHorizontal: spacing.side },
  title: { marginTop: 8 },
  chips: { marginTop: 10, flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  // With Larger Text on a 375-wide phone the label ends in an ellipsis rather than pushing the pair off the screen.
  shrink: { flexShrink: 1, minWidth: 0 },
  board: { marginTop: 10 },
  rows: { marginTop: 12, gap: ROW_GAP },
  resetChip: {
    height: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingLeft: 7,
    paddingRight: 10,
    borderRadius: radius.pill,
    borderWidth: edge.thin,
    borderColor: colors.line.tile,
    backgroundColor: colors.plate,
  },
  // shortcut: runs 200 past the area into the glass tab bar instead of measuring it; measure the bar if a taller one ever shows ground.
  dock: { position: 'absolute', left: 0, right: 0, bottom: -200, pointerEvents: 'none' },
  dockFade: { backgroundImage: `linear-gradient(180deg, rgba(5,9,20,0), ${colors.night})` },
  dockSolid: { flex: 1, backgroundColor: colors.night },
  block: { position: 'absolute', left: spacing.side, right: spacing.side, bottom: BLOCK_BOTTOM },
});
