/**
 * Remembers, on this device, that someone setting up a company said they are coming from QuickBooks. The import
 * needs a bank's transactions first, so Home keeps offering it until it is done or put away.
 */
const key = (companyId: string) => `ducat.quickbooks.started.${companyId}`;

export const quickBooksStarted = (companyId: string): boolean => {
  try {
    return localStorage.getItem(key(companyId)) === '1';
  } catch {
    return false;
  }
};

export const setQuickBooksStarted = (companyId: string, started: boolean): void => {
  try {
    if (started) localStorage.setItem(key(companyId), '1');
    else localStorage.removeItem(key(companyId));
  } catch {
    // private browsing: the import is still offered on Accounts
  }
};

/** Whether the offer at the top of Accounts was put away on this device. */
const dismissedKey = (companyId: string) => `ducat.quickbooks.dismissed.${companyId}`;

export const quickBooksDismissed = (companyId: string): boolean => {
  try {
    return localStorage.getItem(dismissedKey(companyId)) === '1';
  } catch {
    return false;
  }
};

export const dismissQuickBooks = (companyId: string): void => {
  try {
    localStorage.setItem(dismissedKey(companyId), '1');
  } catch {
    // private browsing: it stays away until the page is opened again
  }
};
