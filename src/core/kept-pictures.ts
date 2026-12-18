/**
 * The picture store's upkeep (src/lib/kept-image-dir.ts says where the bytes are and why).
 *
 *   keepPictureStore()      at every server start, before it listens: the dir is made in the kept
 *                           place, what the temp dir still holds is moved in (a release before this
 *                           one wrote there, or the old release came back after a reboot), and
 *                           IMAGES_DIR is made a link to it. A name both places have keeps the
 *                           kept file; the temp one is left beside it under a name that says so.
 *                           Nothing is removed unless its bytes are in the kept dir (kept-logs.ts).
 *   startKeptPicturesUpkeep every 6 h: the same again (a link the system's temp cleanup took, a
 *                           real dir an older release made), the cache folders aged, and the cache
 *                           folders kept out of Time Machine.
 *   pictureStoreRelinked()  for a reader that found no picture: makes the link again if it is gone.
 *
 * Failure never stops the server and never loses a write: where the kept dir cannot be made or the
 * link cannot be placed, one warning says so and the real temp dir is used, as before.
 *
 * Only `remote/` and `mobile/` (mirrors and staging, fetched or saved again) are aged, by file time,
 * 7 days; the walk starts in those two folders, so a file directly in the dir, a picture a person
 * sent, is out of its reach. `drawings/` has its own sweep (core/drawings/render-file.ts).
 * Everything here is async: a folder of a year of pictures is never read on the event loop.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { IMAGES_DIR, KEPT_IMAGES_DIR } from '../constants.js'
import { log } from '../logging/index.js'
import { excludeFromTimeMachine, prepareKeptFolder } from './observability/kept-logs.js'

/** A mirror or a staged picture this old (file time) is fetched or saved again when it is needed. */
export const IMAGE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
/** The cache folders of the picture dir that the upkeep ages: nothing else in it is ever reached. */
export const IMAGE_CACHE_FOLDERS = ['remote', 'mobile'] as const
/** The folders of the picture dir kept out of Time Machine: caches, not what a person sent. */
const TIME_MACHINE_SKIPS = [...IMAGE_CACHE_FOLDERS, 'drawings'] as const
const UPKEEP_EVERY_MS = 6 * 60 * 60 * 1000
const RELINK_RETRY_MS = 30 * 1000
/** A folder this young may be a download's, made a moment before its file. */
const EMPTY_FOLDER_GRACE_MS = 60 * 60 * 1000
const MAX_DEPTH = 6
const YIELD_EVERY = 200

export interface PicturePlaces { images: string; kept: string }

const ownPlaces = (): PicturePlaces => ({ images: IMAGES_DIR, kept: KEPT_IMAGES_DIR })
const samePath = (a: string, b: string): boolean => path.resolve(a) === path.resolve(b)

let chain: Promise<unknown> = Promise.resolve()
let warned = false

/** Is `images` the link to `kept`? */
async function isLinked({ images, kept }: PicturePlaces): Promise<boolean> {
  const st = await fsp.lstat(images).catch(() => null)
  if (!st?.isSymbolicLink()) return false
  const [a, b] = await Promise.all([fsp.realpath(images).catch(() => null), fsp.realpath(kept).catch(() => null)])
  return a !== null && a === b
}

/**
 * Make the picture store as the file header says. Answers the dir pictures are written to, which is
 * `images` either way (the kept dir through its link, or the real temp dir when the link could not
 * be made). Never throws; runs one at a time.
 */
export function keepPictureStore(places: PicturePlaces = ownPlaces()): Promise<string> {
  const run = chain.then(() => keepNow(places), () => keepNow(places))
  chain = run.catch(() => {})
  return run
}

async function keepNow(places: PicturePlaces): Promise<string> {
  const { images, kept } = places
  try {
    if (samePath(images, kept)) {
      await fsp.mkdir(images, { recursive: true })
      return images
    }
    // What is left of the old cache folders is aged before it is moved: a week of mirrors is not carried in.
    if ((await fsp.lstat(images).catch(() => null))?.isDirectory()) await pruneImageCaches(images)
    const place = await prepareKeptFolder(images, kept, 'pictures')
    // Fell back to the temp dir with our link still there and its target gone: a link to nothing
    // fails every save, so it goes and the temp dir is real again, as before.
    if (samePath(place, images) && (await fsp.lstat(images).catch(() => null))?.isSymbolicLink() && !(await fsp.stat(images).catch(() => null))) {
      await fsp.unlink(images).catch(() => {})
      await fsp.mkdir(images, { recursive: true }).catch(() => {})
    }
    // prepareKeptFolder says itself that it fell back to the temp dir. A link that is not there with
    // the kept dir made is the other way it fails (a dir of another account, a file we cannot move).
    if (!samePath(place, images) && !(await isLinked(places))) {
      if (!warned) {
        warned = true
        log.web.warn('kept pictures: the picture dir could not be made a link to the kept dir; pictures stay in the temp dir until the next try', { images, kept })
      }
    }
  } catch (err) {
    if (!warned) {
      warned = true
      log.web.warn('kept pictures: could not keep the picture dir, pictures stay in the temp dir until the next try', { images, kept, error: String(err) })
    }
  }
  return images
}

/**
 * For a reader that found no picture it was asked for: the link may have been taken (the system's
 * temp cleanup). Makes it again and answers true when it was gone and is there now, so the reader
 * looks once more. At most one try in RELINK_RETRY_MS.
 */
let lastRelinkTry = 0
export async function pictureStoreRelinked(given?: PicturePlaces): Promise<boolean> {
  let places: PicturePlaces
  // A reader's miss is never made worse by this: places it cannot name (a test's partial constants) are no link to make.
  try { places = given ?? ownPlaces() } catch { return false }
  if (samePath(places.images, places.kept) || Date.now() - lastRelinkTry < RELINK_RETRY_MS) return false
  lastRelinkTry = Date.now()
  if ((await fsp.lstat(places.images).catch(() => null))?.isSymbolicLink()) return false
  await keepPictureStore(places)
  return isLinked(places)
}

/**
 * Age the cache folders of `imagesDir`: a file there not written for `maxAgeMs` goes, then each
 * folder that is empty (and not just made). It walks only IMAGE_CACHE_FOLDERS, never follows a
 * link, and never looks at a file directly in `imagesDir`. Answers how many files it removed.
 */
export async function pruneImageCaches(imagesDir: string, now: number = Date.now(), maxAgeMs: number = IMAGE_CACHE_MAX_AGE_MS): Promise<number> {
  let removed = 0
  let seen = 0
  const walk = async (dir: string, depth: number, isRoot: boolean): Promise<boolean> => {
    // Its time before the files go: unlinking them renews it, and a folder they emptied is not "just made".
    const before = await fsp.lstat(dir).catch(() => null)
    let entries: import('node:fs').Dirent[]
    try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return false }
    let left = 0
    for (const e of entries) {
      if (++seen % YIELD_EVERY === 0) await new Promise<void>((r) => setImmediate(r))
      const p = path.join(dir, e.name)
      if (e.isDirectory() && depth < MAX_DEPTH) {
        if (await walk(p, depth + 1, false)) continue
        left++
      } else if (e.isFile()) {
        const st = await fsp.lstat(p).catch(() => null)
        if (st?.isFile() && now - st.mtimeMs > maxAgeMs) {
          try { await fsp.unlink(p); removed++; continue } catch { /* gone, or not ours: left */ }
        }
        left++
      } else {
        left++ // a link, a socket, a folder too deep: not ours to remove
      }
    }
    if (left > 0 || isRoot) return false
    if (!before?.isDirectory() || now - before.mtimeMs < EMPTY_FOLDER_GRACE_MS) return false
    return fsp.rmdir(dir).then(() => true, () => false)
  }
  for (const name of IMAGE_CACHE_FOLDERS) {
    const root = path.join(imagesDir, name)
    if ((await fsp.lstat(root).catch(() => null))?.isDirectory()) await walk(root, 0, true)
  }
  return removed
}

let upkeepTimer: NodeJS.Timeout | null = null

/** One round: the store kept again, the caches aged and kept out of Time Machine. */
export async function keptPicturesUpkeepOnce(places: PicturePlaces = ownPlaces()): Promise<void> {
  await keepPictureStore(places)
  if (samePath(places.images, places.kept)) return
  const gone = await pruneImageCaches(places.kept)
  if (gone > 0) log.web.info('kept pictures: old mirrors and staged pictures removed', { files: gone })
  for (const name of TIME_MACHINE_SKIPS) {
    const dir = path.join(places.kept, name)
    if ((await fsp.lstat(dir).catch(() => null))?.isDirectory()) await excludeFromTimeMachine(dir)
  }
}

/** The round every 6 h. Idempotent; the first one is the start's own keepPictureStore. */
export function startKeptPicturesUpkeep(): void {
  if (upkeepTimer) return
  const run = () => {
    upkeepTimer = setTimeout(() => {
      void keptPicturesUpkeepOnce()
        .catch((err) => log.web.warn('kept pictures: upkeep failed', { error: String(err) }))
        .finally(run)
    }, UPKEEP_EVERY_MS)
    upkeepTimer.unref?.()
  }
  run()
  void keptPicturesUpkeepOnce().catch((err) => log.web.warn('kept pictures: upkeep failed', { error: String(err) }))
}

/** Test seam: the pause between two relink tries. */
export function resetRelinkThrottleForTest(): void {
  lastRelinkTry = 0
}

/** Test seam: stop the timer a test started. */
export function stopKeptPicturesUpkeep(): void {
  if (upkeepTimer) clearTimeout(upkeepTimer)
  upkeepTimer = null
}
