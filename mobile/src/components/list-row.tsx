import { Pressable, StyleSheet, Text, type AccessibilityRole } from 'react-native';

import { pressed } from '@/lib/motion';
import { colors, edge, fonts, ledges, radius, type } from '@/theme';

import { Glyph } from './glyph';
import { Spinner } from './spinner';

/**
 * The Settings list row (the control family): one plate per row, 52 high, label left.
 * `value`: "On" (white) or "Off" (mist) before the end mark. `end`: the chevron for a screen in the app, "outside"
 * for a web page, Mail or iOS Settings, none for an action the system alert confirms. `lead`: the trash glyph
 * before the label (Delete account). `toggle`: the reminder switch, read by VoiceOver as a switch with its state.
 * `busy`: its request is in flight (Delete account): the spinner 20 at its end, not pressable.
 */
export function ListRow({
  label,
  onPress,
  value,
  end,
  lead,
  toggle = false,
  accessibilityLabel,
  disabled = false,
  busy = false,
}: {
  label: string;
  onPress: () => void;
  value?: boolean;
  end?: 'chevron' | 'outside';
  lead?: 'trash';
  toggle?: boolean;
  accessibilityLabel?: string;
  disabled?: boolean;
  busy?: boolean;
}) {
  const role: AccessibilityRole = toggle ? 'switch' : end === 'outside' ? 'link' : 'button';
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={toggle ? { checked: value === true, disabled } : { disabled, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed: down }) => [styles.row, !end && styles.noEnd, down && pressed]}>
      {lead ? <Glyph name={lead} size={20} color={colors.white} /> : null}
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      {value === undefined ? null : <Text style={value ? styles.on : styles.off}>{value ? 'On' : 'Off'}</Text>}
      {end ? <Glyph name={end} size={18} color={colors.mist} stroke={end === 'chevron' ? 3 : undefined} /> : null}
      {busy ? <Spinner size={20} color={colors.white} stroke={3} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 14,
    paddingRight: 12,
    borderRadius: radius.tile,
    backgroundColor: colors.control,
    borderWidth: edge.width,
    borderColor: colors.line.control,
    boxShadow: ledges.control,
  },
  noEnd: { paddingRight: 14 },
  label: { ...type.option, flex: 1 },
  on: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 20, color: colors.white },
  off: { ...type.sub, color: colors.mist },
});
