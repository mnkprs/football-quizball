import { NativeTabs } from 'expo-router/native-tabs';

import { SessionProvider } from '@/lib/session';
import { colors } from '@/theme';

export default function RootLayout() {
  return (
    <SessionProvider>
      {/* The system tab bar: Liquid Glass comes from iOS, not from our code. */}
      <NativeTabs tintColor={colors.primary}>
        <NativeTabs.Trigger name="index">
          <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf="house.fill" />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="board">
          <NativeTabs.Trigger.Label>Board</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf="trophy.fill" />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="shop">
          <NativeTabs.Trigger.Label>Shop</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf="bag.fill" />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="profile">
          <NativeTabs.Trigger.Label>Profile</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf="person.fill" />
        </NativeTabs.Trigger>
      </NativeTabs>
    </SessionProvider>
  );
}
