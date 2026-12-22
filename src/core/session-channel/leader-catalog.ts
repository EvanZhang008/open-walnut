/**
 * The model menu a host's session read, as this leader takes it (leader-boot.ts sayHostFact).
 *
 * A session its host runs reads the menu on that host, whose own store files it under
 * '__local__' and whose event names no host. Left as it came, the menu of a remote host reached every
 * page as this machine's, and this leader's store, which the new-task menu of that host is drawn from,
 * never heard of it: 2026-12-22 a host two model versions ahead was still offered with the old one.
 */
import { saveHostModelCatalog } from '../host-model-catalog.js'
import { log } from '../../logging/index.js'
import type { SessionModelCatalogEvent } from '../event-types.js'

/** Keep the menu under `host`, then say the event with that name on it. One decision, as for a session
 *  here (claude-code-session.ts getModelCatalog): a menu the store refuses (older than the one it holds)
 *  is not said either, or the pages would show what the next read of the store takes back. */
export function takeHostCatalog(data: unknown, host: string, say: (data: unknown) => void): void {
  const d = data as Partial<SessionModelCatalogEvent> | null
  if (!d || typeof d !== 'object' || !Array.isArray(d.models)) return
  void saveHostModelCatalog(host, d.models, undefined, d.sourceSpawnTs)
    .then((kept) => { if (kept) say({ ...d, host }) })
    .catch((err: unknown) => {
      log.session.warn('session channel: keeping a host\'s model menu failed', { host, sessionId: d.sessionId, error: err instanceof Error ? err.message : String(err) })
    })
}
