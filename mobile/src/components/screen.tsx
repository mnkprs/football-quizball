import { Image } from 'expo-image';
import { useEffect, useRef, type ComponentRef, type ReactNode } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors, gradients, maxContentWidth, spacing } from '@/theme';

import { art } from './art';
import { FloodlightTitle } from './floodlight-title';

/** DESIGN.md 4: the stadium, stretched on a phone so both floodlight towers stay whole, cropped in a wide window; its one scrim. */
function Ground() {
  const { width, height } = useWindowDimensions();
  const wide = width > height * 0.6;
  return (
    <View style={[StyleSheet.absoluteFill, styles.ground]} accessible={false} importantForAccessibility="no-hide-descendants">
      <Image
        source={art.stadium}
        contentFit={wide ? 'cover' : 'fill'}
        contentPosition="top"
        style={wide ? StyleSheet.absoluteFill : { position: 'absolute', left: 0, top: -(height * 60) / 844, width, height: (height * 900) / 844 }}
      />
      <View style={[StyleSheet.absoluteFill, { backgroundImage: gradients.groundScrim }]} />
    </View>
  );
}

/**
 * Every screen's frame: the ground under the whole window, content inside the safe area (on a tab screen that
 * includes the system tab bar), 16 side margins, at most `maxContentWidth` wide and twice that tall (iPad).
 * `title` draws a page title in the floodlight row (tab screens); runs leave it out and draw their own top bar.
 * The content column scrolls only when it is taller than the phone (iPhone SE); otherwise children with
 * `flexGrow: 1` fill it to the bottom. `scroll={false}` for a screen that manages the keyboard itself.
 * `footer` stays pinned 12 under the column, so a main action ("Next") is never pushed below the screen. On a
 * short phone the column may no longer fit above it: the screen then scrolls to the column's end (the answers,
 * not the question) when the footer arrives, and back to the top when it leaves.
 */
export function Screen({
  title,
  scroll = true,
  footer,
  children,
}: {
  title?: string;
  scroll?: boolean;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const pinned = Boolean(footer);
  const toEnd = () => {
    if (pinned) scrollRef.current?.scrollToEnd({ animated: true });
  };
  useEffect(() => {
    if (!pinned) scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [pinned]);
  const column = (
    <View style={[styles.column, pinned && styles.aboveFooter]}>
      {title ? <FloodlightTitle text={title} /> : null}
      {children}
    </View>
  );
  // A window taller than any phone (iPad): the frame stops at twice its width, so cards that fill spare height stay
  // phone-shaped, and what a tab screen draws past its bottom edge to sit under the tab bar is cut off.
  const { width, height } = useWindowDimensions();
  const maxHeight = 2 * Math.min(width, maxContentWidth);
  const capped = height > maxHeight + 120;
  return (
    <View style={styles.root}>
      <Ground />
      <SafeAreaView style={styles.safe}>
        <View style={[styles.frame, capped && { maxHeight, overflow: 'hidden' }]}>
          {scroll ? (
            <ScrollView
              ref={scrollRef}
              // The footer arriving shrinks this view and may grow the content: either one can leave the end hidden.
              onLayout={toEnd}
              onContentSizeChange={toEnd}
              contentContainerStyle={styles.scroll}
              contentInsetAdjustmentBehavior="never"
              alwaysBounceVertical={false}
              keyboardShouldPersistTaps="handled">
              {column}
            </ScrollView>
          ) : (
            column
          )}
          {footer ? <View style={styles.footer}>{footer}</View> : null}
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.night },
  ground: { pointerEvents: 'none' },
  safe: { flex: 1 },
  frame: { flex: 1 },
  scroll: { flexGrow: 1 },
  column: {
    flexGrow: 1,
    width: '100%',
    maxWidth: maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: spacing.side,
  },
  // The gap is inside the scroll view, so a glow on the column's last part is not cut at its edge.
  aboveFooter: { paddingBottom: 12 },
  footer: { width: '100%', maxWidth: maxContentWidth, alignSelf: 'center', paddingHorizontal: spacing.side },
});
