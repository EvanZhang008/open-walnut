/**
 * Git's pack dir, from a round's second walk on (batch-round.ts): a repack while the round read
 * the store (git renames a new pack in, then deletes the loose objects and, for a full one, the
 * old packs it holds) is no reason to fail the round. Until the dir provably holds still, list it
 * again and hand each listing to the caller, which takes each pack file it has no copy of: one
 * that came after the moment is one more pack git ignores, and one that went has its copy in the
 * round already (batch-place.ts) or failed placement.
 *
 * It holds still when its stat equals the one read before the last listing and that stat's ctime
 * is older than the filesystem clock read before it (fsClock: a change in the same tick leaves the
 * ctime as it was, so only an older one proves no name came since). When the dir did not change
 * but its ctime is in the clock's tick, the round waits for the clock to pass it, then lists once
 * more: on a filesystem whose ctime ticks once a second, listing again at once would only list
 * inside the same tick. Fails the round when repacks change the dir more than PACK_CHANGES times,
 * after PACK_LISTS listings, when the clock does not pass the dir's ctime within TICK_WAIT_MS (a
 * clock set back), or when the dir goes or cannot be listed.
 */
import { RoundFailed } from './batch-run.js'

export const PACK_DIR = '.git/objects/pack'
/** Changes to the pack dir a round follows, at most, while repacks keep coming. */
export const PACK_CHANGES = 16
/** Listings of the pack dir a round takes, at most. */
export const PACK_LISTS = 64
/** How long a round waits, at most, for the filesystem clock to pass the pack dir's ctime. */
export const TICK_WAIT_MS = 3_000

/** The dir's identity and ctime, as a walk notes them before it lists the dir. */
export interface DirTime {
  i: number
  c: number
}

/** The pack dir as the round sees it (batch-round.ts gives the real one; a test gives its own clock). */
export interface PackDirIo {
  /** The filesystem's clock (batch-run.ts fsClock). */
  clock(): Promise<number>
  stat(): Promise<DirTime | null>
  /** The names of the files in the dir, or null when it cannot be listed. */
  list(): Promise<string[] | null>
  sleep(ms: number): Promise<void>
}

/**
 * From `seen`, the dir's stat read before the second walk listed it, and `seenClock`, the clock
 * read before that: returns once a listing provably holds every pack there is, each listing
 * handed to `take` (its file names). Returns how many listings it took.
 */
export async function settlePackDir(seen: DirTime, seenClock: number, io: PackDirIo, take: (names: string[]) => Promise<void>): Promise<number> {
  const gone = () => new RoundFailed(`${PACK_DIR}: the pack dir went or could not be listed while the batch read the object store`)
  const busy = () => new RoundFailed(`${PACK_DIR}: packs kept coming and going while the batch read the object store`)
  let clock = seenClock
  for (let changes = 0, lists = 0; ;) {
    const st = await io.stat()
    if (!st) throw gone()
    const same = st.i === seen.i && st.c === seen.c
    if (same && seen.c < clock) return lists
    if (!same && ++changes > PACK_CHANGES) throw busy()
    // Unchanged, but its ctime shares the clock's tick: a name that came since may share it too.
    if (same) await clockPast(io, seen.c)
    if (++lists > PACK_LISTS) throw busy()
    clock = await io.clock()
    const before = await io.stat()
    if (!before) throw gone()
    seen = before
    const names = await io.list()
    if (!names) throw gone()
    await take(names)
  }
}

/** Wait until the filesystem clock is past `ctime`, polling it a little less often each time. */
async function clockPast(io: PackDirIo, ctime: number): Promise<void> {
  let waited = 0
  for (let step = 10; (await io.clock()) <= ctime; step = Math.min(step * 2, 250)) {
    if (waited >= TICK_WAIT_MS) throw new RoundFailed(`${PACK_DIR}: the filesystem clock did not pass the pack dir's last change within ${TICK_WAIT_MS} ms`)
    await io.sleep(step)
    waited += step
  }
}
