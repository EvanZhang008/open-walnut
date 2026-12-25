/**
 * Remove a folder (or a file) with everything in it, and be done only when it is gone.
 *
 * bun's recursive `rm` with `force` takes "no such file" from ANY entry of the tree for "the tree is
 * already gone": when another write renames or removes a file while the removal walks (an atomic
 * write's tmp file, a log rotation, a lock), it stops there and still resolves, with the rest in
 * place. `rm`, `rm` with a callback and `rmSync` share that code, and `maxRetries` does not help
 * (bun 1.4.4, `rm` in its node_fs.rs, read 2026-12-25; Node goes on or throws ENOTEMPTY). What
 * stayed was reported as removed: disk nobody frees, or private data somebody believes is deleted.
 *
 * So every recursive removal in src/ goes through here (tests/utils/remove-tree-guard.test.ts):
 * the removal runs again while the same folder still stands, and throws when it never goes.
 *
 * It removes exactly what the path named when the call began, never more: the folder is held open
 * meanwhile, so no other folder can get its inode, and before each further pass the path must still
 * be that inode. One that somebody makes at the same path (a lock taken by the next holder, a staging
 * folder made anew) is theirs and stays. Without the hold it is not told apart: ext4 gives a new
 * folder the inode just freed, with a birth time of the same clock tick.
 */

import fs from 'node:fs'

export interface RemoveTreeOptions {
  /** Throw ENOENT when nothing is at the path (a person's delete); by default that is done already. */
  mustExist?: boolean
  /** The file system of a core that is handed its own (transfer-core.ts, git-commit-core.ts). */
  fs?: TreeFs
}

interface TreeFs {
  promises: {
    lstat(p: string, opts?: { bigint: true }): Promise<unknown>
    rm(p: string, opts: { recursive: true; force: true }): Promise<void>
    /** A file system without it gets one pass: nothing tells a folder made anew from this one. */
    open?(p: string, flags: number): Promise<{ stat(opts: { bigint: true }): Promise<unknown>; close(): Promise<void> }>
  }
}

/** Each pass removes more of the tree, so this ends beside any writer that makes less than it removes. */
const PASSES = 40
const MAX_WAIT_MS = 100
/** The sync form holds the event loop: past this it gives up, whatever is left. */
const SYNC_MAX_MS = 500
const SYNC_MIN_PASSES = 3
/** Another write got in the way of this pass; any other error (EACCES, EROFS) is final at once. */
const MET_A_WRITER = new Set(['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EBUSY'])
/** The folder itself: a link put in its place meanwhile is not opened. */
const HOLD = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW

type Look = Pick<fs.BigIntStats, 'dev' | 'ino' | 'isDirectory'>

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code

/** EBUSY, not ENOTEMPTY: a caller tells a person "it is in use", never "it is not empty", of a delete that takes all. */
const stillStands = (target: string, cause: unknown): Error => Object.assign(
  new Error(`EBUSY: something keeps writing in it or part of it cannot be removed, so it is still there, rm '${target}'`, { cause }),
  { code: 'EBUSY', syscall: 'rm', path: target },
)

const notThere = (target: string): Error => Object.assign(
  new Error(`ENOENT: no such file or directory, rm '${target}'`), { code: 'ENOENT', syscall: 'rm', path: target },
)

/** Nothing at the path is an answer (null); any other error of a look is the caller's to hear. */
function goneOrThrow(err: unknown): null {
  if (codeOf(err) !== 'ENOENT') throw err
  return null
}

const meetsWriterOrThrow = (err: unknown): unknown => {
  if (!MET_A_WRITER.has(codeOf(err) ?? '')) throw err
  return err
}

/** Remove `target` and all it holds. Resolves only when it is gone; throws when it could not be. */
export async function removeTree(target: string, opts: RemoveTreeOptions = {}): Promise<void> {
  const on: TreeFs = opts.fs ?? fs
  const look = async (): Promise<Look | null> => await on.promises.lstat(target, { bigint: true }).catch(goneOrThrow) as Look | null
  const remove = (): Promise<void> => on.promises.rm(target, { recursive: true, force: true })
  const hold = await on.promises.open?.(target, HOLD).catch(() => null) ?? null
  try {
    const was = hold ? await hold.stat({ bigint: true }) as Look : await look()
    if (!was) {
      if (opts.mustExist) throw notThere(target)
      return
    }
    // A file or a link is one entry: it goes, or rm says why not.
    if (!was.isDirectory()) return await remove()
    let failed: unknown
    for (let pass = 1; ; pass++) {
      failed = await remove().then(() => undefined, meetsWriterOrThrow)
      if (pass > 1 && pass < PASSES) await new Promise((r) => setTimeout(r, Math.min(pass * 5, MAX_WAIT_MS)))
      // After the wait, right before the next pass: what stands there now is what that pass removes.
      const now = await look()
      if (!now || now.dev !== was.dev || now.ino !== was.ino) return
      if (!hold || pass >= PASSES) throw stillStands(target, failed)
    }
  } finally {
    await hold?.close().catch(() => {})
  }
}

/** removeTree for a caller that cannot wait. No sleep between passes: it holds the event loop. */
export function removeTreeSync(target: string, opts: Pick<RemoveTreeOptions, 'mustExist'> = {}): void {
  const lookNow = (): Look | null => { try { return fs.lstatSync(target, { bigint: true }) } catch (err) { return goneOrThrow(err) } }
  const removeNow = (): void => fs.rmSync(target, { recursive: true, force: true })
  let hold: number | null = null
  try { hold = fs.openSync(target, HOLD) } catch { /* no folder, or one that cannot be read: one pass */ }
  try {
    const was = hold === null ? lookNow() : fs.fstatSync(hold, { bigint: true })
    if (!was) {
      if (opts.mustExist) throw notThere(target)
      return
    }
    if (!was.isDirectory()) return removeNow()
    const began = performance.now()
    let failed: unknown
    for (let pass = 1; ; pass++) {
      failed = undefined
      try { removeNow() } catch (err) { failed = meetsWriterOrThrow(err) }
      const now = lookNow()
      if (!now || now.dev !== was.dev || now.ino !== was.ino) return
      const spent = pass >= PASSES || (pass >= SYNC_MIN_PASSES && performance.now() - began > SYNC_MAX_MS)
      if (hold === null || spent) throw stillStands(target, failed)
    }
  } finally {
    if (hold !== null) try { fs.closeSync(hold) } catch { /* closed */ }
  }
}
