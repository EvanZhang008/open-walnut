/**
 * One answer per version of a repository's `.git/config`, for reads that only
 * depend on it (its remotes and their URLs).
 *
 * Why (2026-11-28): every host link pushes its bridge config on connect and on a
 * 5-minute tick, and each push read the companion pairing with two `git` spawns
 * (`git remote`, `git remote get-url`). Seven hosts pushing together on a Mac at
 * load 400 queued fourteen spawns that each timed out at 30 s, so the pushes
 * failed, retried and failed again (log spike "bridge config push failed").
 * The pairing changes only when `.git/config` is rewritten, which git does by
 * writing a new file and renaming it over the old one: a new inode, mtime and
 * usually size. So the answer is kept until that file's stat changes, and
 * callers asking at the same time share one read.
 *
 * A read that failed is never kept, so the next caller reads again.
 */
import fs from 'node:fs'
import path from 'node:path'

/** A ceiling on top of the stat key, for config git reads from elsewhere (an include). */
const MAX_AGE_MS = 10 * 60_000
/** After a failed read answered from the old entry, the next read waits this long. */
const RETRY_AFTER_FAILURE_MS = 60_000

type Entry<T> = { key: string; at: number; value: T }

export interface GitConfigMemo<T> {
  /** The kept answer when `.git/config` is unchanged, else `read()` (one at a time per version). */
  get(read: () => Promise<T>): Promise<T>
  /** For sync readers: the current `.git/config`'s key, taken BEFORE the read, and its kept answer. */
  peek(): { key: string | null; kept?: { value: T } }
  /** Keep an answer a sync reader computed under `key` (from peek). */
  remember(key: string | null, value: T): void
  clear(): void
}

function configKey(repo: string): string | null {
  try {
    const st = fs.statSync(path.join(repo, '.git', 'config'))
    return `${repo}:${st.ino}:${st.mtimeMs}:${st.size}`
  } catch {
    return null
  }
}

async function configKeyAsync(repo: string): Promise<string | null> {
  try {
    const st = await fs.promises.stat(path.join(repo, '.git', 'config'))
    return `${repo}:${st.ino}:${st.mtimeMs}:${st.size}`
  } catch {
    return null
  }
}

export function gitConfigMemo<T>(repo: string, now: () => number = Date.now): GitConfigMemo<T> {
  let entry: Entry<T> | null = null
  let inFlight: { key: string; promise: Promise<T> } | null = null
  const fresh = (key: string | null): Entry<T> | null =>
    key && entry && entry.key === key && now() - entry.at < MAX_AGE_MS ? entry : null

  return {
    async get(read) {
      const key = await configKeyAsync(repo)
      // No config file to key on: nothing safe to keep, read every time.
      if (!key) return read()
      const hit = fresh(key)
      if (hit) return hit.value
      if (inFlight && inFlight.key === key) return inFlight.promise
      // Past the ceiling on an unchanged config, a read that fails (git timed out at
      // high load) answers what that same config said before instead of failing, for
      // strict callers too (the config it came from is the one on disk now), and the
      // next read waits a minute rather than each caller paying the timeout again.
      const stale = entry && entry.key === key ? entry : null
      const promise = read().then((value) => {
        entry = { key, at: now(), value }
        return value
      }, (err: unknown) => {
        if (!stale) throw err
        entry = { ...stale, at: now() - MAX_AGE_MS + RETRY_AFTER_FAILURE_MS }
        return stale.value
      })
      const mine = { key, promise }
      inFlight = mine
      // The settle clears the slot only if it is still ours, on success and failure alike.
      promise.then(() => { if (inFlight === mine) inFlight = null }, () => { if (inFlight === mine) inFlight = null })
      return promise
    },
    peek() {
      const key = configKey(repo)
      const hit = fresh(key)
      return hit ? { key, kept: { value: hit.value } } : { key }
    },
    remember(key, value) {
      if (key) entry = { key, at: now(), value }
    },
    clear() { entry = null; inFlight = null },
  }
}
