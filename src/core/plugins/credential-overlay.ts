/**
 * A placed plugin's credentials read from its machine's handed-over home, held in memory only (the
 * experiment plugin_backend_on_host): a host replica that runs the plugin's backend reads them there
 * (replica/handed-over-plugin-read.ts, every place of plugins/credential-places.ts) and never copies
 * them. The plugin's code reads each place the way it always does; the readers here answer this
 * server's own file first and the handed-over bytes when there is none, so the plugin's own write
 * (a refreshed token, a new sign-in) wins from then on, and stays in this server's own data dir.
 *
 *   - Secret store keys (`walnut.secrets`): seededSecrets, read by plugin-storage.ts PluginSecretStore.
 *   - Files and folders: readCredentialFile(Sync) and credentialFileNames, read by the token-file
 *     helpers (core/oauth/desktop-oauth.ts, google-grants.ts, backup/gdrive-oauth.ts) and ms-todo.
 *     A seeded file the plugin removes stays gone: its path (never its bytes) is kept in
 *     `secrets/plugins/<id>.removed-files.json` of this server's own dir.
 *   - Parts of config.yaml outside the plugin's settings (`core-config`): seededCoreConfig.
 *
 * pluginWroteCredential says whether the plugin wrote or removed any of them here, as another
 * value than the handed-over one (a renewal of the same sign-in is not): then the leader's copy is
 * the older one. With nothing seeded (every server but such a replica) each reader
 * is the plain file read it was.
 */
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { validatePluginId } from './ids.js'
import { credentialFilePlaces } from './credential-places.js'

/** What a replica read of one plugin's credentials in the handed-over home. */
export interface HandedOverCredentials {
  /** Its secret store's keys. */
  secrets: Readonly<Record<string, string>>
  /** Each credential file found, by its path relative to the data dir, with its time there. */
  files?: ReadonlyArray<{ rel: string; bytes: Buffer; mtimeMs?: number }>
  /** Each `core-config` part, as its place picks it. */
  coreConfig?: Readonly<Record<string, unknown>>
}

const secretSeeds = new Map<string, Readonly<Record<string, string>>>()
/** Seeded file bytes by data-dir-relative path, and the plugin they belong to. */
const fileSeeds = new Map<string, { pluginId: string; bytes: Buffer; mtimeMs: number }>()
const configSeeds = new Map<string, { pluginId: string; value: unknown }>()

const toRel = (file: string) => path.relative(WALNUT_HOME, path.resolve(file)).split(path.sep).join('/')

function forget(pluginId: string): void {
  secretSeeds.delete(pluginId)
  for (const [rel, s] of fileSeeds) if (s.pluginId === pluginId) fileSeeds.delete(rel)
  for (const [key, s] of configSeeds) if (s.pluginId === pluginId) configSeeds.delete(key)
}

/** Seed (or with null, forget) `pluginId`'s secret store keys read elsewhere. */
export function seedPluginSecrets(pluginId: string, values: Readonly<Record<string, string>> | null): void {
  validatePluginId(pluginId)
  if (values) secretSeeds.set(pluginId, { ...values })
  else secretSeeds.delete(pluginId)
}

/**
 * Seed (or with null, forget) every credential of `pluginId` read in the handed-over home. A file
 * this server's own dir says the plugin removed is not seeded again.
 */
export function seedPluginCredentials(pluginId: string, c: HandedOverCredentials | null, home: string = WALNUT_HOME): void {
  validatePluginId(pluginId)
  forget(pluginId)
  if (!c) return
  secretSeeds.set(pluginId, { ...c.secrets })
  const removed = readRemovedSync(pluginId, home)
  for (const f of c.files ?? []) if (!removed.has(f.rel)) fileSeeds.set(f.rel, { pluginId, bytes: Buffer.from(f.bytes), mtimeMs: f.mtimeMs ?? 0 })
  for (const [key, value] of Object.entries(c.coreConfig ?? {})) configSeeds.set(key, { pluginId, value: structuredClone(value) })
}

/** `pluginId`'s seeded secret store keys, if any. */
export function seededSecrets(pluginId: string): Readonly<Record<string, string>> | undefined {
  return secretSeeds.get(pluginId)
}

/** A seeded part of config.yaml outside a plugin's settings (`core-config`), or undefined. */
export function seededCoreConfig(key: string): unknown {
  const s = configSeeds.get(key)
  return s === undefined ? undefined : structuredClone(s.value)
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'

/** `file`'s bytes: this server's own, else the handed-over ones seeded for it, else null. */
export async function readCredentialFile(file: string): Promise<Buffer | null> {
  try {
    return await fs.promises.readFile(file)
  } catch (err) {
    if (!isMissing(err)) throw err
  }
  return fileSeeds.get(toRel(file))?.bytes ?? null
}

/** readCredentialFile for a synchronous reader (a small file read once). */
export function readCredentialFileSync(file: string): Buffer | null {
  try {
    return fs.readFileSync(file)
  } catch (err) {
    if (!isMissing(err)) throw err
  }
  return fileSeeds.get(toRel(file))?.bytes ?? null
}

/**
 * The handed-over bytes of `file` and their time there, when it is seeded and this server has no
 * file of its own there yet; else null (and with nothing seeded, without a file system call).
 */
export async function seededCredentialFile(file: string): Promise<{ bytes: Buffer; mtimeMs: number } | null> {
  const seed = fileSeeds.get(toRel(file))
  if (!seed) return null
  const own = await fs.promises.lstat(file).then(() => true, () => false)
  return own ? null : { bytes: seed.bytes, mtimeMs: seed.mtimeMs }
}

/** The names in `dir`: this server's own, and the seeded ones it has not removed. A missing folder is empty. */
export async function credentialFileNames(dir: string): Promise<string[]> {
  const own = await fs.promises.readdir(dir).catch((err: unknown) => { if (isMissing(err)) return [] as string[]; throw err })
  const prefix = `${toRel(dir)}/`
  const seeded = [...fileSeeds.keys()].filter((rel) => rel.startsWith(prefix) && !rel.slice(prefix.length).includes('/')).map((rel) => rel.slice(prefix.length))
  return seeded.length ? [...new Set([...own, ...seeded])].sort() : own
}

function removedFile(pluginId: string, home: string): string {
  return path.join(home, 'secrets', 'plugins', `${validatePluginId(pluginId)}.removed-files.json`)
}

function readRemovedSync(pluginId: string, home: string): Set<string> {
  try {
    const list = JSON.parse(fs.readFileSync(removedFile(pluginId, home), 'utf8')) as unknown
    return new Set(Array.isArray(list) ? list.filter((r): r is string => typeof r === 'string') : [])
  } catch {
    return new Set()
  }
}

/** The plugin removed `file`: a seeded copy of it stays gone (its path is kept, never its bytes). */
export async function noteCredentialFileRemoved(file: string, home: string = WALNUT_HOME): Promise<void> {
  const rel = toRel(file)
  const seed = fileSeeds.get(rel)
  if (!seed) return
  fileSeeds.delete(rel)
  const list = readRemovedSync(seed.pluginId, home)
  list.add(rel)
  const to = removedFile(seed.pluginId, home)
  await fs.promises.mkdir(path.dirname(to), { recursive: true, mode: 0o700 })
  const tmp = `${to}.${process.pid}.tmp`
  await fs.promises.writeFile(tmp, `${JSON.stringify([...list].sort())}\n`, { mode: 0o600 })
  await fs.promises.rename(tmp, to)
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.promises.readFile(file, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

/** Keys sorted at every level: two values that differ only in their order read the same. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'null'
}

/** What of a credential file's bytes is compared: its sign-in (signIn), else the whole value. */
function credentialValue(bytes: Buffer, signIn?: (json: unknown) => unknown): string {
  let json: unknown
  try { json = JSON.parse(bytes.toString('utf8')) } catch { return `bytes:${bytes.toString('base64')}` }
  return canonical(signIn ? signIn(json) : json)
}

/**
 * Whether `pluginId` wrote or removed a credential in this server's own dir that is another value
 * than the one read from the handed-over home (review round 2, N1): a secret store key of another
 * value, or a seeded one removed; a credential file whose sign-in differs from every seeded file of
 * that kind (credential-places.ts `signIn`: a renewal of the same sign-in rewrites its tokens and
 * is no new credential, another account or another client is); a seeded file removed. Then the
 * copy where it ran before is the older one. With nothing seeded for it here there is nothing to
 * compare with, and it says no (the leader keeps what an earlier report said).
 */
export async function pluginWroteCredential(pluginId: string, home: string = WALNUT_HOME): Promise<boolean> {
  const id = validatePluginId(pluginId)
  const seed = secretSeeds.get(id)
  if (!seed) return false
  const store = path.join(home, 'secrets', 'plugins')
  const own = await readJson(path.join(store, `${id}.json`))
  const ownKeys = own && typeof own === 'object' && !Array.isArray(own) ? (own as Record<string, unknown>) : {}
  for (const [key, value] of Object.entries(ownKeys)) if (!Object.prototype.hasOwnProperty.call(seed, key) || seed[key] !== value) return true
  const removed = await readJson(path.join(store, `${id}.removed.json`))
  if (Array.isArray(removed) && removed.some((k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(seed, k) && ownKeys[k] !== seed[k])) return true
  const removedFiles = await readJson(removedFile(id, home))
  if (Array.isArray(removedFiles) && removedFiles.length > 0) return true
  const places = credentialFilePlaces(id)
  for (const p of places) {
    if (!p.writes || p.rel === `secrets/plugins/${id}.json`) continue
    const names = p.kind === 'file' ? [p.rel] : (await fs.promises.readdir(path.join(home, ...p.rel.split('/'))).catch(() => [] as string[])).filter((n) => p.names.test(n)).map((n) => `${p.rel}/${n}`)
    // The seeded files read the way this place reads (an older Walnut's copy of the same cache too).
    const seeded = new Set<string>()
    for (const [rel, s] of fileSeeds) {
      if (s.pluginId !== id) continue
      const at = places.find((q) => (q.kind === 'file' ? q.rel === rel : rel.startsWith(`${q.rel}/`) && q.names.test(rel.slice(q.rel.length + 1))))
      if (at && at.signIn === p.signIn) seeded.add(credentialValue(s.bytes, p.signIn))
    }
    for (const rel of names) {
      const bytes = await fs.promises.readFile(path.join(home, ...rel.split('/'))).catch(() => null)
      if (bytes !== null && !seeded.has(credentialValue(bytes, p.signIn))) return true
    }
  }
  return false
}

/** Tests: forget every seed. */
export function _forgetCredentialSeedsForTesting(): void {
  secretSeeds.clear()
  fileSeeds.clear()
  configSeeds.clear()
}
