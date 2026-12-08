import { Image } from 'expo-image';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { pressed } from '@/lib/motion';
import { colors, edge, gradients, ledges, radius, type } from '@/theme';

import { art } from './art';
import { Glyph } from './glyph';

const modes = {
  logoQuiz: {
    name: 'Logo Quiz',
    tone: colors.orange,
    ledge: ledges.logoQuizTile,
    art: art.modeLogoQuiz,
    artStyle: { left: -10, top: -44, width: 190, height: 190 },
    icon: art.streak,
    iconStyle: { width: 40, height: 40, margin: -4 },
  },
  solo: {
    name: 'Solo',
    tone: colors.violet,
    ledge: ledges.soloTile,
    art: art.modeSolo,
    artStyle: { left: 0, top: -24, width: 172, height: 172 },
    icon: art.score,
    iconStyle: { width: 42, height: 42, marginVertical: -5, marginLeft: -3, marginRight: -2 },
  },
} as const;

/**
 * DESIGN.md 5.10: a Home mode tile, two across (give each `flex: 1` in a row with gap 10).
 * `stat` is the tile's number ("Best Run Streak" 14) when the app has one; without it the tile shows only the name.
 */
export function ModeTile({
  mode,
  stat,
  onPress,
}: {
  mode: keyof typeof modes;
  stat?: { label: string; value: number };
  onPress: () => void;
}) {
  const m = modes[mode];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={stat ? `${m.name}. ${stat.label} ${stat.value}` : m.name}
      onPress={onPress}
      style={({ pressed: down }) => [styles.tile, { borderColor: m.tone.main, boxShadow: m.ledge }, down && pressed]}>
      <View style={styles.clip}>
        <View style={styles.band}>
          <Image source={m.art} style={[styles.art, m.artStyle]} contentFit="fill" />
          <View style={styles.fade} />
        </View>
        <View style={styles.text}>
          <Text style={[type.title, styles.name]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
            {m.name}
          </Text>
          {stat ? (
            <>
              <Text style={[type.label, styles.label]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
                {stat.label}
              </Text>
              <View style={styles.stat}>
                <Image source={m.icon} style={m.iconStyle} contentFit="contain" />
                <Text style={[type.numeralL, styles.numeral, { color: m.tone.main }]} maxFontSizeMultiplier={1.3}>{stat.value}</Text>
              </View>
            </>
          ) : null}
        </View>
        <View style={[styles.chevron, { backgroundColor: m.tone.main }]}>
          <Glyph name="chevron" size={16} color={m.tone.ink} />
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tile: {
    height: 186,
    borderRadius: radius.button,
    borderWidth: edge.width,
    backgroundColor: colors.tileArtFade,
  },
  // Clipping on an inner view keeps the ledge (an outer shadow) outside the clip.
  clip: { flex: 1, borderRadius: radius.button - edge.width, overflow: 'hidden' },
  band: { height: 90 },
  art: { position: 'absolute' },
  fade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 36, backgroundImage: gradients.tileArtFade },
  text: { paddingTop: 2, paddingHorizontal: 12 },
  name: { fontSize: 26, lineHeight: 26, letterSpacing: 0.26 },
  label: { marginTop: 2, lineHeight: 14, color: colors.mist },
  stat: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  numeral: { paddingRight: 3 },
  chevron: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    width: 30,
    height: 30,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
