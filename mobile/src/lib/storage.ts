import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Small key-value store for the session token and a couple of preferences.
 * The keychain / keystore on a phone; localStorage on web, where SecureStore
 * does not exist. Failures read as "nothing stored" rather than crashing.
 */
const web = Platform.OS === 'web';

function local(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export async function getItem(key: string): Promise<string | null> {
  try {
    if (web) return local()?.getItem(key) ?? null;
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

export async function setItem(key: string, value: string): Promise<void> {
  try {
    if (web) local()?.setItem(key, value);
    else await SecureStore.setItemAsync(key, value);
  } catch {
    // the value still lives in memory for this run
  }
}

export async function removeItem(key: string): Promise<void> {
  try {
    if (web) local()?.removeItem(key);
    else await SecureStore.deleteItemAsync(key);
  } catch {
    // nothing to remove
  }
}

/** SecureStore keys may only contain letters, digits, '.', '-' and '_'. */
export const keys = {
  token: 'florin.token',
  companyId: 'florin.companyId',
  email: 'florin.email',
  lock: 'florin.lock',
} as const;
