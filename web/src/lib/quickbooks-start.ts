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
    // private browsing: the import is still under Transactions and Accounts
  }
};
