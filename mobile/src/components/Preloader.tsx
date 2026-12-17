import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useLive } from '@/lib/live';
import { queries } from '@/lib/queries';
import { useReview } from '@/lib/review';
import { useApi, useSession } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';

/**
 * Keeps what every tab opens on loaded and current, whichever tab is showing and while the app is still locked,
 * so going to one never waits. Draws nothing.
 */
export function Preloader() {
  const api = useApi();
  const { client } = useSession();
  const live = useLive();
  const { accounts, loadAccounts } = useReview();
  // the same versions the screens ask with, so each change is fetched once
  useLoad(queries.cash(api), live.ledgerVersion);
  useLoad(queries.profit(api), live.ledgerVersion);
  useLoad(queries.connections(api), live.booksVersion);
  useLoad(queries.transactions(api), live.booksVersion);
  useLoad(queries.proposals(api), live.proposalsVersion);
  useLoad(queries.me(client));
  useLoad(queries.security(client));
  const { refresh } = useLoad(queries.messaging(api));

  // returning from Messages can mean the phone just linked, or a preference changed by text
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => listener.remove();
  }, [refresh]);

  // the categories a transaction's sheet lists
  useEffect(() => {
    if (!accounts) loadAccounts();
    // once: the transaction screen asks again if this fails
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadAccounts]);

  return null;
}
