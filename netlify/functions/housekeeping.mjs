// Hourly cleanup: expired sessions and rate-limit counters, and batches idle past CARTBATCH_RETENTION_DAYS
// together with their receipt screenshots. Runs at minute 17 of every hour (UTC).
import { runtime } from '../runtime.mjs';

export default async () => {
  const { config, store } = runtime();
  const now = Date.now();
  const removed = await store.purge(now, config.retentionDays ? now - config.retentionDays * 86_400_000 : 0);
  console.log(`Housekeeping removed ${removed.sessions} expired session(s) and ${removed.batches} inactive batch(es).`);
};

export const config = { schedule: '17 * * * *' };
