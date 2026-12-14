import * as LocalAuthentication from 'expo-local-authentication';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { useSession } from './session';
import { getItem, keys, setItem } from './storage';

interface LockValue {
  /** The phone can check it is its owner: Face ID, Touch ID, a fingerprint or at least a passcode is set up. */
  supported: boolean;
  /** What the phone checks with, in its own words: "Face ID", "Touch ID", "Optic ID", "Fingerprint" or "Passcode". */
  method: string;
  /** The person asked for the app to be locked whenever it opens. */
  enabled: boolean;
  /** Ducat is covered until the owner is checked: at launch, after the app was in the background, or while it is in the app switcher. */
  covered: boolean;
  /** Whether that cover is the lock (needs an unlock) rather than only hiding the books from the app switcher. */
  locked: boolean;
  /** Ask the phone to check its owner, and uncover the app if it does. */
  unlock: () => Promise<void>;
  /** Turn the lock on or off, after the owner is checked. Resolves false if they cancelled or the check failed. */
  setEnabled: (on: boolean) => Promise<boolean>;
}

const LockContext = createContext<LockValue | null>(null);

export function useLock(): LockValue {
  const value = useContext(LockContext);
  if (!value) throw new Error('useLock must be used inside LockProvider');
  return value;
}

const native = Platform.OS !== 'web';

function describeMethod(level: LocalAuthentication.SecurityLevel, types: LocalAuthentication.AuthenticationType[]): string {
  if (level >= LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK) {
    const ios = Platform.OS === 'ios';
    if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) return ios ? 'Face ID' : 'Face unlock';
    if (types.includes(LocalAuthentication.AuthenticationType.IRIS)) return ios ? 'Optic ID' : 'Iris unlock';
    if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) return ios ? 'Touch ID' : 'Fingerprint';
  }
  return 'Passcode';
}

/**
 * Locks Ducat behind Face ID (or whatever the phone checks its owner with) when the person turns it on in Settings:
 * at launch, and every time the app comes back from the background. The phone's passcode is always accepted in its
 * place, so a face that is not recognised never locks the owner out. The choice is kept on this phone only.
 */
export function LockProvider({ children }: { children: ReactNode }) {
  const { status } = useSession();
  const [supported, setSupported] = useState(false);
  const [method, setMethod] = useState('Face ID');
  // null until read, so the books are never drawn before we know whether to lock them
  const [enabled, setEnabledState] = useState<boolean | null>(native ? null : false);
  const [locked, setLocked] = useState(native);
  const [appState, setAppState] = useState<AppStateStatus>((AppState.currentState as AppStateStatus | null) ?? 'active');
  // the system's own prompt makes the app inactive: that is not a reason to cover it
  const [prompting, setPrompting] = useState(false);

  useEffect(() => {
    if (!native) return;
    let cancelled = false;
    (async () => {
      const [stored, level, types] = await Promise.all([
        getItem(keys.lock),
        LocalAuthentication.getEnrolledLevelAsync().catch(() => LocalAuthentication.SecurityLevel.NONE),
        LocalAuthentication.supportedAuthenticationTypesAsync().catch(() => []),
      ]);
      if (cancelled) return;
      const can = level !== LocalAuthentication.SecurityLevel.NONE;
      setSupported(can);
      setMethod(describeMethod(level, types));
      // a lock the phone can no longer check (the passcode was removed) would shut the owner out for good
      const on = stored === 'on' && can;
      setEnabledState(on);
      setLocked(on);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      setAppState(next);
      if (next === 'background') setLocked(true);
    });
    return () => sub.remove();
  }, []);

  // signing in again by hand is proof enough; the next launch or trip to the background locks it again
  const [seenStatus, setSeenStatus] = useState(status);
  if (status !== seenStatus) {
    setSeenStatus(status);
    if (status === 'signedOut') setLocked(false);
  }

  const check = useCallback(
    async (promptMessage: string) => {
      if (!native) return true;
      setPrompting(true);
      try {
        const result = await LocalAuthentication.authenticateAsync({
          promptMessage,
          cancelLabel: 'Cancel',
          // the passcode always works, so the owner is never shut out by a face or finger the phone does not know
          disableDeviceFallback: false,
        });
        return result.success;
      } catch {
        return false;
      } finally {
        setPrompting(false);
      }
    },
    [],
  );

  const unlock = useCallback(async () => {
    if (await check('Unlock Ducat')) setLocked(false);
  }, [check]);

  const setEnabled = useCallback(
    async (on: boolean) => {
      if (!supported) return false;
      if (!(await check(on ? `Turn on ${method} for Ducat` : `Turn off ${method} for Ducat`))) return false;
      await setItem(keys.lock, on ? 'on' : 'off');
      setEnabledState(on);
      setLocked(false);
      return true;
    },
    [check, method, supported],
  );

  const signedIn = status === 'signedIn';
  const isLocked = signedIn && enabled === true && locked;
  // with the lock on, the app switcher's picture of Ducat shows the cover rather than the books
  const hidden = signedIn && enabled === true && appState !== 'active' && !prompting;
  // until the choice is read, cover the books without asking for anything
  const covered = isLocked || hidden || (signedIn && enabled === null);

  const value = useMemo<LockValue>(
    () => ({ supported, method, enabled: !!enabled, covered, locked: isLocked, unlock, setEnabled }),
    [supported, method, enabled, covered, isLocked, unlock, setEnabled],
  );

  return <LockContext.Provider value={value}>{children}</LockContext.Provider>;
}
