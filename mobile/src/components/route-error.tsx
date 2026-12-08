import { router, type ErrorBoundaryProps } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';

import { reportError } from '@/lib/crashlytics';

import { MessageBlock } from './message-block';
import { Screen } from './screen';

/**
 * A screen that threw while rendering. Every route exports it, so only that screen is replaced and the navigator
 * stays up. "Try again" leaves the screen first (back to the tabs): a retry in place would render it broken again.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  // A caught render error never reaches the global crash handler, so it is sent here, once per error.
  useEffect(() => reportError(error), [error]);
  const leave = () => {
    if (router.canDismiss()) router.dismissAll();
    else router.replace('/');
    retry();
  };
  return (
    <Screen>
      <View style={styles.message}>
        <MessageBlock title="Something went wrong" action={{ label: 'Try again', onPress: leave }} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  message: { flexGrow: 1, justifyContent: 'center' },
});
