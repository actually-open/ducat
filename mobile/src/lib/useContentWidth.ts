import { useCallback, useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';

/** The tabs are all as wide as each other, so one that opens later starts from what the last one measured. */
let last = 0;

/** How wide a tab's page is, and the `onLayout` that measures it. 0 until the first one has been laid out. */
export function useContentWidth(): [number, (e: LayoutChangeEvent) => void] {
  const [width, setWidth] = useState(last);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    last = e.nativeEvent.layout.width;
    setWidth(last);
  }, []);
  return [width, onLayout];
}
