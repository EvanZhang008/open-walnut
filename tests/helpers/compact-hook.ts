import { collectOpenItems, type OpenItems } from '../../src/core/sessions/open-items.js'

/** The main compaction hook, served as the route serves it: what it gave counts as told once the answer went out. */
export async function servedCompactHook(sid: string, now = Date.now()): Promise<OpenItems> {
  const items = await collectOpenItems(sid, now, { afterCompaction: true })
  await items.delivered?.()
  return items
}
