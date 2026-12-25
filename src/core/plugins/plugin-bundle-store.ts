/**
 * The files of each plugin's last server bundle, kept so the next load writes only the ones that
 * changed (integration-loader.ts bundleExternalPlugin).
 *
 * Why (2026-12-22): every start bundles each .ts plugin onto Walnut's source again, into the new
 * deploy's folder: for one plugin that imports the task manager, about 3,450 files and 32 MB,
 * written at each of 31 starts a day while its source had not changed or a few modules of it had.
 * With names and paths that follow the source alone (lib/bundle-names.ts) those files are the last
 * bundle's, byte for byte.
 *
 * `<data dir>/cache/plugin-bundle-files/<plugin>/` holds a hard link to each file of the plugin's
 * last bundle. A new bundle's file is linked from there when it holds the same bytes, which are
 * compared after the link is made, never trusted; else it is written, and the store then links to
 * it. A link writes no data and shares the file's blocks. A bundle's file is never written in place,
 * and removing it, or the store's, leaves the other. Rebuildable: a folder on another volume, or a
 * file system with no hard links, costs the writes there were before, and nothing else.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { WALNUT_HOME } from '../../constants.js'
import { noteDiskWrite, noteDiskWriteSkipped } from '../observability/disk-writes.js'
import { removeTree } from '../../utils/remove-tree.js'

/** A plugin that was not bundled for this long gives its files back. */
export const BUNDLE_STORE_STALE_MS = 14 * 24 * 60 * 60_000

export interface BundleStore {
  /** `code` at `file` (no file there yet), linked from the last bundle when that holds the same bytes. */
  write(file: string, code: string): Promise<void>
  /** The bundle is whole: the store keeps its files and no others. Never throws. */
  finish(): Promise<void>
}

export function openBundleStore(plugin: string, root = path.join(WALNUT_HOME, 'cache', 'plugin-bundle-files')): BundleStore {
  const dir = path.join(root, plugin)
  const names = new Set<string>()
  /** False once the store cannot link to a bundle's file: then this bundle is only written. */
  let links = true
  let made: Promise<unknown> | null = null

  async function linkedFrom(kept: string, file: string, data: Buffer): Promise<boolean> {
    try { await fsp.link(kept, file) } catch { return false }
    // Compared once it is this bundle's own link: a newer bundle may replace the store's meanwhile.
    if ((await fsp.readFile(file).catch(() => null))?.equals(data)) return true
    await fsp.rm(file, { force: true })
    return false
  }

  async function keep(file: string, kept: string): Promise<void> {
    if (!links) return
    const tmp = `${kept}.${process.pid}.${randomUUID()}.tmp`
    try {
      await (made ??= fsp.mkdir(dir, { recursive: true, mode: 0o700 }))
      await fsp.link(file, tmp)
      await fsp.rename(tmp, kept)
    } catch {
      links = false
      await fsp.rm(tmp, { force: true }).catch(() => undefined)
    }
  }

  return {
    async write(file, code) {
      const data = Buffer.from(code)
      const name = path.basename(file)
      const kept = path.join(dir, name)
      names.add(name)
      if (await linkedFrom(kept, file, data)) { noteDiskWriteSkipped(data.length); return }
      await fsp.writeFile(file, data)
      noteDiskWrite(dir, data.length)
      await keep(file, kept)
    },
    async finish() {
      try {
        for (const name of await fsp.readdir(dir)) if (!names.has(name)) await fsp.rm(path.join(dir, name), { force: true })
        const now = new Date()
        await fsp.utimes(dir, now, now)
        for (const other of await fsp.readdir(root)) {
          const at = path.join(root, other)
          if (now.getTime() - (await fsp.stat(at)).mtimeMs > BUNDLE_STORE_STALE_MS) await removeTree(at)
        }
      } catch { /* no store, or another process at work in it: the next bundle tidies */ }
    },
  }
}
