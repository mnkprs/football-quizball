import { StyleSheet, Text, View } from 'react-native';

import { colors, type } from '@/theme';

import { MainButton } from './button';
import { Card } from './card';
import { Spinner } from './spinner';

/**
 * Loading, empty and failed states in the Night look: an opaque card (text never sits on the crowd).
 * `loading` shows the spinner instead of a button; `action` is the one way on ("Try again", "End run").
 * Copy is the screen's.
 */
export function MessageBlock({
  title,
  text,
  action,
  loading = false,
}: {
  title?: string;
  text?: string;
  action?: { label: string; onPress: () => void };
  loading?: boolean;
}) {
  return (
    <Card style={styles.card}>
      {title ? (
        <Text accessibilityRole="header" style={[type.title, styles.centred]}>
          {title}
        </Text>
      ) : null}
      {text ? <Text style={[type.body, styles.body, styles.centred]}>{text}</Text> : null}
      {loading ? (
        <View style={styles.spinner} accessible accessibilityLabel={title ?? 'Loading'}>
          <Spinner size={24} color={colors.white} stroke={3.4} />
        </View>
      ) : action ? (
        <View style={styles.action}>
          <MainButton label={action.label} onPress={action.onPress} />
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10 },
  centred: { textAlign: 'center' },
  body: { color: colors.body },
  action: { marginTop: 6 },
  spinner: { alignSelf: 'center' },
});
