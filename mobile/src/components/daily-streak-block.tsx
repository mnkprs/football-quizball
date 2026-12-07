import { Image } from 'expo-image';
import { useEffect } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import type { streakNotice } from '@/lib/daily-streak';
import { useMotion } from '@/lib/motion';
import { colors, edge, radius, type } from '@/theme';

import { art } from './art';
import { Glyph } from './glyph';

/** The notice strip's height: Home's Daily hero gives up exactly this while it shows. */
export const noticeHeight = 40;

const words = {
  play: { lead: 'Play today to keep your Daily Streak', line: 'A Streak Freeze will cover yesterday' },
  used: { lead: 'Streak Freeze used', line: 'It covered the day you missed yesterday' },
} as const;

/**
 * DESIGN.md 5.4 and 5.30: Home's Daily Streak plate, with the held marker when 1 or 2 Streak Freezes are held
 * (`held` null is unknown: no marker) and the notice strip docked under it.
 */
export function DailyStreakBlock({
  days,
  held,
  notice,
}: {
  /** null: not known yet, shown as a dash. */
  days: number | null;
  held: number | null;
  notice: ReturnType<typeof streakNotice>;
}) {
  const marker = held !== null && held > 0;
  const label = `Daily Streak ${days ?? 'not known right now'}${marker ? `. ${held} Streak Freeze${held === 1 ? '' : 's'} held` : ''}`;
  return (
    <View style={styles.block}>
      <View
        accessible
        accessibilityRole="text"
        accessibilityLabel={label}
        style={[styles.plate, marker && styles.plateWithMarker, notice && styles.plateDocked]}>
        <View style={[styles.innerLine, notice && styles.innerLineDocked]} />
        <Image source={art.streak} style={styles.icon} contentFit="contain" />
        <Text style={[type.numeralPlate, styles.numeral]} maxFontSizeMultiplier={1.3}>{days ?? '–'}</Text>
        <View>
          <Text style={[type.smallCaps, styles.label]} maxFontSizeMultiplier={1.3}>Daily</Text>
          <Text style={[type.smallCaps, styles.label]} maxFontSizeMultiplier={1.3}>Streak</Text>
        </View>
        {marker ? (
          <View style={styles.marker}>
            <View style={styles.hairline} />
            <Glyph name="snowflake" size={22} color={colors.white} />
            <View style={styles.held}>
              <Text style={[type.numeralS, styles.heldNumeral]} maxFontSizeMultiplier={1.3}>{held}</Text>
              <Text style={[type.label, styles.heldLabel]} maxFontSizeMultiplier={1.3}>Held</Text>
            </View>
          </View>
        ) : null}
      </View>
      {notice ? <Strip key={notice} {...words[notice]} /> : null}
    </View>
  );
}

function Strip({ lead, line }: { lead: string; line: string }) {
  const motion = useMotion();
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${lead}. ${line}`);
  }, [lead, line]);
  return (
    <Animated.View accessible accessibilityLabel={`${lead}. ${line}`} style={[styles.strip, motion.fade(300, 400)]}>
      <Text style={[type.noticeLead, styles.lead]}>{lead}</Text>
      <Text style={[type.noticeLine, styles.line]}>{line}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  block: { alignSelf: 'center', alignItems: 'stretch' },
  plate: {
    height: 68,
    flexDirection: 'row',
    alignItems: 'center',
    // With 0 held and the strip, the plate stretches to the strip's width and its content stays centred.
    justifyContent: 'center',
    gap: 8,
    paddingLeft: 12,
    paddingRight: 22,
    borderRadius: radius.tile,
    borderWidth: edge.width,
    borderColor: colors.orange.main,
    backgroundColor: colors.plate,
  },
  plateWithMarker: { paddingRight: 12 },
  plateDocked: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  innerLine: {
    position: 'absolute',
    top: 2,
    left: 2,
    right: 2,
    bottom: 2,
    borderRadius: radius.innerSm,
    borderWidth: edge.thin,
    borderColor: colors.line.inner,
    pointerEvents: 'none',
  },
  innerLineDocked: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  icon: { width: 56, height: 56, margin: -4 },
  numeral: { color: colors.orange.main, paddingRight: 2 },
  label: { lineHeight: 15, color: colors.orange.label },
  marker: { alignSelf: 'stretch', marginLeft: -2, flexDirection: 'row', alignItems: 'center', gap: 6 },
  hairline: { alignSelf: 'stretch', width: edge.thin, marginVertical: 14, backgroundColor: colors.line.hairline },
  held: { marginLeft: -2, alignItems: 'center' },
  heldNumeral: { paddingRight: 2 },
  heldLabel: { color: colors.mist },
  strip: {
    height: noticeHeight,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: edge.width,
    borderTopWidth: 0,
    borderBottomLeftRadius: radius.tile,
    borderBottomRightRadius: radius.tile,
    borderColor: colors.notice.edge,
    backgroundColor: colors.notice.fill,
  },
  lead: { color: colors.notice.lead },
  line: { color: colors.notice.text },
});
