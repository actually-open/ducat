import * as core from '@florin/core';

/**
 * The polling fallback. Webhooks make most syncs immediate; this catches
 * providers without webhooks and anything a webhook missed. One connection at
 * a time, so a slow bank never stacks up requests.
 */
export function startSyncLoop(
  db: core.Db,
  model: core.ModelSuggester | null,
  opts: { everyMs?: number; log?: (message: string) => void } = {},
): () => void {
  const everyMs = opts.everyMs ?? 5 * 60_000;
  const log = opts.log ?? ((m: string) => console.log(`[sync] ${m}`));
  let running = false;

  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const due = await db.query<{ id: string; company_id: string; display_name: string }>(
        `select id, company_id, display_name from connections
          where provider <> 'csv' and status in ('active', 'error')
            and (last_synced_at is null or last_synced_at < now() - ($1::int * interval '1 millisecond'))
          order by last_synced_at nulls first
          limit 50`,
        [everyMs],
      );
      for (const conn of due) {
        try {
          const outcome = await core.syncConnection(core.systemCtx(db, conn.company_id, 'Scheduled sync'), conn.id, { model });
          if (outcome.newTransactions > 0) log(`${conn.display_name}: ${outcome.newTransactions} new`);
        } catch (err) {
          // syncConnection has already recorded the error on the connection
          log(`${conn.display_name} failed: ${(err as Error).message}`);
        }
      }
    } catch (err) {
      log(`tick failed: ${(err as Error).message}`);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, Math.min(everyMs, 60_000));
  timer.unref?.();
  return () => clearInterval(timer);
}
