import { TabList, TabSlot, TabTrigger, Tabs } from 'expo-router/ui';

import { TabBar, tabs } from '@/components/TabBar';

/**
 * The tabs, with Florin's own bar (see TabBar) instead of the system's: the system bar is always a capsule,
 * and this one is a rounded rectangle of the same glass. The hidden list is how the router learns the tabs;
 * the bar itself is drawn by TabBar.
 */
export default function TabsLayout() {
  return (
    <Tabs style={{ flex: 1 }}>
      <TabSlot />
      <TabBar />
      <TabList style={{ display: 'none' }}>
        {tabs.map((tab) => (
          <TabTrigger key={tab.name} name={tab.name} href={tab.href} />
        ))}
      </TabList>
    </Tabs>
  );
}
