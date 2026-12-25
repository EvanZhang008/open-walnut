/**
 * What a host replica reads of its machine's handed-over home to run a plugin's backend there
 * (capabilities/plugin-backends.ts). That home is the copy a leader switch would fall back to and
 * stays byte for byte as it was handed over, so it is only ever read here, and only with plain
 * file reads (fs.promises.readFile, readdir, lstat): never through the config, secrets or plugin
 * loaders, whose migrations, defaults, locks and backups write. Nothing is written under it; what is
 * read goes into memory, and the plugin's own state into this server's own data dir.
 *
 * All reads are async: nothing here holds the event loop. The one parse, the home's config.yaml,
 * runs once per load (never on the 30 s look, which reads only the console file and the marker).
 *
 * Fail closed: a home counts only when this machine's console file for this Walnut names it
 * (core/handed-over-console.ts) and the home's own marker (lib/leader-home-gate.ts readHandOverStrict)
 * says it handed the leader over in that same switch. A torn marker, a switch still under way, a
 * cancelled or later switch, or any failure reading them means there is no home to read.
 */
import fs from 'node:fs'
import path from 'node:path'
import yaml from 'js-yaml'
import { consoleDir, readConsoleFileAsync } from '../core/handed-over-console.js'
import { readHandOverStrict } from '../lib/leader-home-gate.js'
import { validatePluginId } from '../core/plugins/ids.js'
import { credentialFilePlaces, credentialPlacesOf } from '../core/plugins/credential-places.js'
import { removeTree } from '../utils/remove-tree.js'

export type HandedOverHome = { home: string } | { why: string }

/** This machine's handed-over home of Walnut `walnutId`, or why there is none. */
export async function handedOverHomeOf(walnutId: string, dir: string = consoleDir()): Promise<HandedOverHome> {
  try {
    const c = await readConsoleFileAsync(walnutId, dir)
    if (!c) return { why: 'this machine keeps no handed-over home of this Walnut' }
    const m = await readHandOverStrict(c.home)
    if (m.state === 'none') return { why: `${c.home} carries no handed-over marker` }
    if (m.state === 'torn') return { why: `${c.home}'s handed-over marker does not read` }
    if (m.state !== 'handed-over') return { why: `the switch from ${c.home} has not committed` }
    if (m.switchId !== c.switchId) return { why: `${c.home} was handed over by another switch` }
    return { home: c.home }
  } catch (err) {
    return { why: `this machine's handed-over home does not read (${err instanceof Error ? err.message : String(err)})` }
  }
}

export type HandedOverPlugin =
  | {
    config: Record<string, unknown>
    secrets: Record<string, string>
    /** Every credential file of the plugin's other places (core/plugins/credential-places.ts), as read. */
    files: Array<{ rel: string; bytes: Buffer; mtimeMs: number }>
    /** Every `core-config` place, as its place picks it. */
    coreConfig: Record<string, unknown>
  }
  | { why: string }

async function readIfThere(file: string): Promise<string | null> {
  try {
    return await fs.promises.readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** The most one credential file may hold, and how many one folder of them may: past it, it is left out. */
const MAX_CREDENTIAL_FILE_BYTES = 1024 * 1024
const MAX_CREDENTIAL_FILES = 200

/** One credential file of the home, a plain file only (a link is never followed), with its place's pick. */
async function readCredentialFileOf(home: string, rel: string, pick?: (json: unknown) => unknown): Promise<{ rel: string; bytes: Buffer; mtimeMs: number } | null> {
  const file = path.join(home, ...rel.split('/'))
  const st = await fs.promises.lstat(file).catch(() => null)
  if (!st?.isFile() || st.size > MAX_CREDENTIAL_FILE_BYTES) return null
  let bytes = await fs.promises.readFile(file)
  if (pick) {
    let picked: unknown
    try { picked = pick(JSON.parse(bytes.toString('utf8'))) } catch { return null }
    if (picked === undefined) return null
    bytes = Buffer.from(JSON.stringify(picked))
  }
  return { rel, bytes, mtimeMs: st.mtimeMs }
}

/** Every file of `pluginId`'s credential places in `home` but its secret store (read as `secrets`). */
async function credentialFilesIn(home: string, pluginId: string): Promise<{ files: Array<{ rel: string; bytes: Buffer; mtimeMs: number }>; own: boolean }> {
  const files: Array<{ rel: string; bytes: Buffer; mtimeMs: number }> = []
  let own = false
  for (const place of credentialFilePlaces(pluginId)) {
    if (place.rel === `secrets/plugins/${pluginId}.json`) continue
    const found: Array<{ rel: string; bytes: Buffer; mtimeMs: number }> = []
    if (place.kind === 'file') {
      const f = await readCredentialFileOf(home, place.rel, place.pick)
      if (f) found.push(f)
    } else {
      const dir = path.join(home, ...place.rel.split('/'))
      const st = await fs.promises.lstat(dir).catch(() => null)
      if (!st?.isDirectory()) continue
      const names = (await fs.promises.readdir(dir)).filter((n) => place.names.test(n)).sort().slice(0, MAX_CREDENTIAL_FILES)
      for (const name of names) {
        const f = await readCredentialFileOf(home, `${place.rel}/${name}`)
        if (f) found.push(f)
      }
    }
    files.push(...found)
    if (found.length && !(place.kind === 'file' && place.shared)) own = true
  }
  return { files, own }
}

/**
 * `pluginId`'s settings (`plugins.<id>` of the home's config.yaml, `enabled` taken out: the leader
 * says whether it is on) and every credential it keeps there (its secret store, and the files and
 * config parts credential-places.ts names), read as they are, or why they cannot be used. Settings
 * the home does not hold read as none, so long as it holds a credential of the plugin; with neither,
 * the plugin never ran there.
 */
export async function readHandedOverPlugin(home: string, pluginId: string): Promise<HandedOverPlugin> {
  let id: string
  try { id = validatePluginId(pluginId) } catch { return { why: 'it is not a plugin id' } }
  let doc: unknown
  try {
    const text = await readIfThere(path.join(home, 'config.yaml'))
    if (text === null) return { why: 'the handed-over home has no config.yaml' }
    doc = yaml.load(text)
  } catch (err) {
    return { why: `the handed-over home's config.yaml does not read (${err instanceof Error ? err.message : String(err)})` }
  }
  const plugins = doc && typeof doc === 'object' ? (doc as { plugins?: unknown }).plugins : undefined
  const entry = plugins && typeof plugins === 'object' && !Array.isArray(plugins) ? (plugins as Record<string, unknown>)[id] : undefined
  const hasEntry = !!entry && typeof entry === 'object' && !Array.isArray(entry)
  // Whether it is on is the leader's to say (it places a plugin turned off there nowhere).
  const { enabled: _enabled, ...config } = hasEntry ? entry as Record<string, unknown> : {}
  let secrets: Record<string, string> = {}
  try {
    const text = await readIfThere(path.join(home, 'secrets', 'plugins', `${id}.json`))
    if (text !== null) {
      const parsed = JSON.parse(text) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { why: 'its credentials in the handed-over home do not read' }
      secrets = Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
    }
  } catch {
    return { why: 'its credentials in the handed-over home do not read' }
  }
  let files: Array<{ rel: string; bytes: Buffer; mtimeMs: number }>
  let ownFiles: boolean
  try {
    ({ files, own: ownFiles } = await credentialFilesIn(home, id))
  } catch {
    return { why: 'its credentials in the handed-over home do not read' }
  }
  const coreConfig: Record<string, unknown> = {}
  for (const place of credentialPlacesOf(id) ?? []) {
    if (place.kind !== 'core-config') continue
    const picked = place.pick(doc && typeof doc === 'object' ? (doc as Record<string, unknown>)[place.key] : undefined)
    if (picked !== undefined) coreConfig[place.key] = picked
  }
  // Neither settings nor a credential here (in any of its places): it never ran on this machine.
  if (!hasEntry && Object.keys(secrets).length === 0 && !ownFiles) return { why: 'no settings for it in the handed-over home' }
  return { config, secrets, files, coreConfig }
}

/** The most a plugin's carried state may hold: past it nothing is carried and the plugin starts empty. */
export const MAX_CARRIED_PLUGIN_DATA_BYTES = 64 * 1024 * 1024
const MAX_CARRIED_FILES = 5_000

/**
 * The plugin's own state of the handed-over home (`plugin-data/<id>`) into `to` (this server's own
 * `plugin-data/<id>`), so it goes on where it was (a sync cursor, a cache), read with plain reads
 * and never written back. Only when `to` does not exist yet: once the plugin ran here, its state
 * here is the newer one. Plain files and folders only (a link is left out, never followed); past
 * the size or file bound nothing is carried. Written beside `to` and renamed into place, so a crash
 * leaves no half copy. Returns what was done, for the log.
 */
export async function carryPluginData(home: string, pluginId: string, to: string): Promise<{ carried: number; bytes: number } | { skipped: string }> {
  const id = validatePluginId(pluginId)
  const from = path.join(home, 'plugin-data', id)
  if (await fs.promises.lstat(to).then(() => true, () => false)) return { skipped: 'this machine has its own state of it already' }
  const top = await fs.promises.lstat(from).catch(() => null)
  if (!top?.isDirectory()) return { skipped: 'the handed-over home keeps no state of it' }
  const files: Array<{ rel: string; data: Buffer }> = []
  const dirs: string[] = []
  let bytes = 0
  async function walk(rel: string): Promise<string | null> {
    for (const name of (await fs.promises.readdir(path.join(from, rel))).sort()) {
      const r = path.join(rel, name)
      const st = await fs.promises.lstat(path.join(from, r))
      if (st.isDirectory()) { dirs.push(r); const why = await walk(r); if (why) return why; continue }
      if (!st.isFile()) continue
      bytes += st.size
      if (bytes > MAX_CARRIED_PLUGIN_DATA_BYTES) return `its state is larger than ${MAX_CARRIED_PLUGIN_DATA_BYTES / 1024 / 1024} MB`
      if (files.length >= MAX_CARRIED_FILES) return `its state holds more than ${MAX_CARRIED_FILES} files`
      files.push({ rel: r, data: await fs.promises.readFile(path.join(from, r)) })
    }
    return null
  }
  const tooBig = await walk('')
  if (tooBig) return { skipped: tooBig }
  const tmp = `${to}.carry-${process.pid}-${Date.now()}`
  await fs.promises.mkdir(tmp, { recursive: true })
  try {
    for (const d of dirs) await fs.promises.mkdir(path.join(tmp, d), { recursive: true })
    for (const f of files) await fs.promises.writeFile(path.join(tmp, f.rel), f.data, { mode: 0o600 })
    await fs.promises.mkdir(path.dirname(to), { recursive: true })
    await fs.promises.rename(tmp, to)
  } catch (err) {
    await removeTree(tmp).catch(() => {})
    throw err
  }
  return { carried: files.length, bytes }
}
