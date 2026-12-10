import { useDocumentTitle } from '../lib/hooks';
import { ConnectionsSection } from './Settings';

/**
 * The banks, cards and processors Ducat reads from: what is linked, what each account holds, and
 * a button to link another. The books' own accounts are the chart of accounts, under More.
 */
export function BankAccounts() {
  useDocumentTitle('Accounts');
  return <ConnectionsSection page />;
}
