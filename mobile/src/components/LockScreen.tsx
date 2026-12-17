import { useEffect, useRef } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Launch } from '@/components/Launch';
import { Button } from '@/components/ui';
import { useLock } from '@/lib/lock';
import { useSession } from '@/lib/session';
import { font, space } from '@/lib/theme';

const LIGHT = '#F7F7F5';

/**
 * Drawn over the whole app while it is locked: the launch picture, so opening a locked Ducat looks like opening
 * Ducat, and the phone's own Face ID prompt on top. If that is cancelled, a button asks again, and signing out is
 * the way out for someone who cannot unlock at all.
 */
export function LockScreen() {
  const insets = useSafeAreaInsets();
  const lock = useLock();
  const { locked, unlock } = lock;
  const { signOut } = useSession();
  // ask once each time the app is locked and in front; after a cancel, the button asks again
  const asked = useRef(false);

  useEffect(() => {
    if (!locked) {
      asked.current = false;
      return;
    }
    const ask = () => {
      if (asked.current || AppState.currentState !== 'active') return;
      asked.current = true;
      void unlock();
    };
    ask();
    const sub = AppState.addEventListener('change', (next) => {
      // back from the background: a fresh lock, a fresh prompt
      if (next === 'background') asked.current = false;
      if (next === 'active') ask();
    });
    return () => sub.remove();
  }, [locked, unlock]);

  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <Launch />
      {lock.locked ? (
        <View style={[styles.foot, { paddingBottom: insets.bottom + space.xl }]}>
          <View style={styles.inner}>
            <Button label={`Unlock with ${lock.method}`} variant="inverse" onPress={() => void lock.unlock()} />
            <Pressable accessibilityRole="button" onPress={() => void signOut()} hitSlop={8}>
              <Text style={styles.signOut}>Sign out</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // spans the screen and centers the column inside it: alignSelf is ignored on an absolute view that sets `left`
  foot: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: space.xxl, alignItems: 'center' },
  inner: { width: '100%', maxWidth: 420, gap: space.lg },
  signOut: { ...font('medium', 15, 20), color: LIGHT, textAlign: 'center', paddingVertical: space.sm },
});
