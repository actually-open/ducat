import { NativeTabs } from 'expo-router/native-tabs';
import { Platform } from 'react-native';

import { useLive } from '@/lib/live';
import { font, useTheme } from '@/lib/theme';

/**
 * The system's own tab bar: on iOS 26 and later that is the floating glass bar, drawn by iOS, which is why
 * nothing here sets its background. Icons are SF Symbols on iOS and Material symbols on Android.
 */
export default function TabsLayout() {
  const t = useTheme();
  const { reviewCount, proposalCount } = useLive();
  const badge = (n: number) => (n > 0 ? (n > 99 ? '99+' : String(n)) : undefined);
  const reviewBadge = badge(reviewCount);
  const proposalBadge = badge(proposalCount);

  return (
    <NativeTabs
      tintColor={t.text}
      labelStyle={font('medium', 10)}
      // iOS always writes the count in white, which the brand gold cannot carry, so it gets a deeper gold there
      badgeBackgroundColor={Platform.OS === 'ios' ? '#8C7741' : t.gold}
      badgeTextColor={t.onGold}
      // Android and the web preview mark the selected tab with a pill behind it
      indicatorColor={t.hairline}
      minimizeBehavior="onScrollDown"
      // before iOS 26 there is no glass: a plain bar in the card colour
      backgroundColor={t.surface}
      shadowColor={t.hairline}
    >
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} md="home" />
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="review">
        <NativeTabs.Trigger.Icon sf={{ default: 'tray', selected: 'tray.fill' }} md="inbox" />
        <NativeTabs.Trigger.Label>Review</NativeTabs.Trigger.Label>
        {reviewBadge ? <NativeTabs.Trigger.Badge>{reviewBadge}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="proposals">
        <NativeTabs.Trigger.Icon sf={{ default: 'checkmark.seal', selected: 'checkmark.seal.fill' }} md="fact_check" />
        <NativeTabs.Trigger.Label>Proposals</NativeTabs.Trigger.Label>
        {proposalBadge ? <NativeTabs.Trigger.Badge>{proposalBadge}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Icon sf={{ default: 'person.crop.circle', selected: 'person.crop.circle.fill' }} md="person" />
        <NativeTabs.Trigger.Label>Settings</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
