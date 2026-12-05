import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Screen } from '@/components/screen';
import { useSession } from '@/lib/session';
import { api } from '@/lib/supabase';
import { colors, radius, spacing, type } from '@/theme';

type Profile = { username: string; stepovr_points: number; current_daily_streak: number };

export default function Home() {
  const { session, error: sessionError, retry } = useSession();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const userId = session?.user.id;

  useEffect(() => {
    if (!userId) return;
    api<{ profile: Profile | null }>(`/api/solo/profile/${userId}`)
      .then((res) => {
        setProfile(res.profile);
        setLoadError(res.profile ? null : 'Your profile is not ready yet.');
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [userId, reload]);

  const error = sessionError ?? loadError;
  const tryAgain = () => {
    retry();
    setReload((n) => n + 1);
  };

  return (
    <Screen title="Stepover">
      {error ? (
        <View style={styles.card}>
          <Text style={type.bodyStrong}>Could not start</Text>
          <Text style={type.body}>{error}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={tryAgain}
            style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
            <Text style={[type.body, { color: colors.onPrimary }]}>Try again</Text>
          </Pressable>
        </View>
      ) : profile ? (
        <View style={styles.card}>
          <Text style={type.tagline}>{profile.username}</Text>
          <Text style={type.body}>{profile.stepovr_points} Stepover Points</Text>
          <Text style={type.body}>Daily Streak: {profile.current_daily_streak}</Text>
          {session?.user.is_anonymous ? <Text style={type.caption}>Playing as a guest</Text> : null}
        </View>
      ) : (
        <Text style={type.caption}>Loading…</Text>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.canvas,
    borderColor: colors.hairline,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  button: {
    alignSelf: 'flex-start',
    backgroundColor: colors.primary,
    borderRadius: radius.pill,
    paddingVertical: 11,
    paddingHorizontal: 22,
    marginTop: spacing.sm,
  },
  pressed: { transform: [{ scale: 0.95 }] },
});
