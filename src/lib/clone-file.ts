/**
 * Copy a file as a clone that shares its blocks where the file system can (APFS, btrfs, xfs),
 * and as an ordinary copy where it cannot.
 *
 * Why not `copyFile(from, to, COPYFILE_FICLONE)`: measured 2026-12-18 on macOS, Bun clones a
 * file of about 1 MB or more whatever the flag, but copies a smaller file's bytes even with
 * COPYFILE_FICLONE (200 files of 100 KB: 19.5 MB written), and Node's COPYFILE_FICLONE never
 * clones on macOS. Only COPYFILE_FICLONE_FORCE clones every file, and it fails where the file
 * system cannot clone: then this copies. A web build's mirror is about 800 such small files (19 MB
 * written at each start of a new build, the copy the Mac's server made in its first minute).
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'

/** Errors that say the file system cannot clone this file (another volume, no clone support). */
const NO_CLONE = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EINVAL', 'EPERM', 'ENOTTY'])

/** `from` at `to` (replaced if there), shared blocks where the file system can: 'cloned' or 'copied'. */
export async function cloneOrCopyFile(from: string, to: string): Promise<'cloned' | 'copied'> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await fsp.copyFile(from, to, fs.constants.COPYFILE_FICLONE_FORCE)
      return 'cloned'
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? ''
      // A clone is never made over a file (macOS answers EEXIST): the file goes, and the clone is made again.
      if (code === 'EEXIST' && attempt === 0) { await fsp.rm(to, { force: true }); continue }
      if (!NO_CLONE.has(code)) throw err
      break
    }
  }
  await fsp.copyFile(from, to)
  return 'copied'
}
