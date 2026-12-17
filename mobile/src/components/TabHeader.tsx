import { TextDucat } from './TextDucat';
import { ScreenHeader } from './ui';

/** The title at the top of a tab, with Text Ducat at its right edge, the same on every one. */
export function TabHeader({ title }: { title: string }) {
  return <ScreenHeader title={title} right={<TextDucat />} />;
}
