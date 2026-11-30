/**
 * Which installed plugins' code this machine holds (`<data dir>/plugins/<id>/manifest.json`), for the
 * leader to read before it places an installed plugin here (the experiment `plugin_backend_on_host`):
 * a plugin whose code is not here cannot run here, so the leader never stops it elsewhere for it.
 * Only ids, never a byte of code. Read without blocking: the first call answers null (unknown) until
 * the folder was read once, then the list as of the last read, read again at most every 10 s.
 */
import fs from 'node:fs'
import path from 'node:path'

export function createInstalledCodeReader(home: () => string, now: () => number = Date.now): () => string[] | null {
  let ids: string[] | null = null
  let at = 0
  let reading = false
  async function read(): Promise<void> {
    const dir = path.join(home(), 'plugins')
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
    const found: string[] = []
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if ((await fs.promises.lstat(path.join(dir, e.name, 'manifest.json')).catch(() => null))?.isFile()) found.push(e.name)
    }
    ids = found.sort()
  }
  return () => {
    if (!reading && now() - at > 10_000) {
      reading = true
      at = now()
      void read().catch(() => {}).finally(() => { reading = false })
    }
    return ids
  }
}
