/**
 * The last look at each node's JSON file (threads-sync.ts syncFromJson) and at the folder of them
 * (dbThreadNodes), taken again by a READ for LOOK_FRESH_MS. A write of a node always looks.
 *
 * Why (2026-12-15, the Mac after a wake): the passes that read every node (the owed waits, the
 * threads above, the follow pass, the status passes) looked at each node's file on every read:
 * 143,526 row reads of thread_nodes, as many stats and 472 reads of the folder in ten minutes,
 * about 250 nodes read once a second, for files nothing had touched. Only an older build, a sync
 * pull or a hand edit changes them (the database is what this server reads and writes), and such a
 * change is taken in this much later at most. Off in tests, whose files change between two reads;
 * a test of the window sets it.
 */

const LOOK_FRESH_MS = 5_000
const TEST_PROCESS = !!(process.env.VITEST || process.env.VITEST_WORKER_ID || process.env.NODE_ENV === 'test')
/**
 * WALNUT_THREADS_LOOK_FRESH_MS: the window in ms for a server whose files are written by others
 * between two reads on purpose (0: off). The browser specs' fixture server sets 0: about 80 specs
 * write a node's threads file straight to disk and expect it within a 5 s wait. Leaked into
 * another server it only turns the saving off.
 */
const envMs = (): number | undefined => {
  const raw = process.env.WALNUT_THREADS_LOOK_FRESH_MS
  const n = raw === undefined || raw === '' ? NaN : Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}
let override: number | undefined
const lookFreshMs = (): number => override ?? envMs() ?? (TEST_PROCESS ? 0 : LOOK_FRESH_MS)

/** When each node's file was last found as the database holds it (unchanged, or read back in). */
const lookedAt = new Map<string, number>()
let listed: { at: number; nodes: string[] } | null = null
const stats = { looked: 0, recent: 0 }

/** recentLook's answer without counting it: a read's prefetch asking which files it need not stat (threads-sync.ts). */
export function lookIsRecent(node: string, now = Date.now()): boolean {
  const at = lookedAt.get(node)
  const window = lookFreshMs()
  return at !== undefined && window > 0 && now - at >= 0 && now - at < window
}

/** A look at `node`'s file made recently enough for a read to take it (counted either way). */
export function recentLook(node: string, now = Date.now()): boolean {
  const recent = lookIsRecent(node, now)
  if (recent) stats.recent++
  else stats.looked++
  return recent
}

/** `node`'s file was found as the database holds it, by a look that started at `at`. */
export function noteLook(node: string, at: number): void {
  lookedAt.set(node, at)
}

/** The folder's node files from a recent listing, else null (list it and noteListed). */
export function recentListing(now = Date.now()): string[] | null {
  const window = lookFreshMs()
  return listed && window > 0 && now - listed.at >= 0 && now - listed.at < window ? listed.nodes : null
}

export function noteListed(at: number, nodes: string[]): void {
  listed = { at, nodes }
}

/** Every look forgotten (the database was opened again). */
export function forgetLooks(): void {
  lookedAt.clear()
  listed = null
}

/** For tests: how many reads looked at a node's file, and how many took a recent look instead. */
export const _threadFileLooksForTesting = (): Readonly<typeof stats> => ({ ...stats })
/** For tests: the window (undefined: the default, off in tests); every look forgotten. */
export function _setThreadFileLookFreshForTesting(ms?: number): void {
  override = ms
  forgetLooks()
}
