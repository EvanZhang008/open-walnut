/**
 * What this machine keeps of a pod before its disk goes: every conversation with its subagents, and
 * the files its tasks delivered, under `pods-saved/<pod>/home/<path under the pod's home>`, with
 * `manifest.json` naming each with its size and SHA-256. The pod's own name is the folder's, so a
 * session or a file of a pod that is gone is found from its host name alone (savedTranscript,
 * savedFile): no list to keep in step.
 *
 * A file is kept only when the bytes here have the SHA-256 the pod gave for it, and nothing it
 * listed changed until the end. Anything else is a reason not to delete (savePod's `why`).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import zlib from 'node:zlib'
import { promisify } from 'node:util'
import { WALNUT_HOME } from '../../constants.js'
import { writeJsonFile } from '../../utils/fs.js'
import { POD_NAME_RE } from '../../pods/protocol.js'
import { FILES_SCRIPT } from './closing-scripts.js'

export const SAVED_DIR = 'pods-saved'
export const FILE_MAX_BYTES = 2 * 1024 ** 3
export const TOTAL_MAX_BYTES = 8 * 1024 ** 3
const NAMES_MAX = 4000
const NAMES_PER_RUN = 400
const PARALLEL = 4

export interface SavedEntry { path: string; bytes: number; sha256: string }
export interface SavedManifest { version: 1; pod: string; task: string; home: string; at: string; files: SavedEntry[] }
export type ScriptRunner = (host: string, script: string, args: string[], timeoutMs: number) => Promise<string>
export interface SaveIo {
  run: ScriptRunner
  relay(host: string, from: string, to: string): Promise<{ sha256: string }>
}
export type SaveResult = { ok: true; sessions: number; files: number; bytes: number } | { ok: false; why: string }

export function savedRoot(pod: string): string { return path.join(WALNUT_HOME, SAVED_DIR, pod) }
const localOf = (pod: string, rel: string) => path.join(savedRoot(pod), 'home', rel)

async function sha256File(file: string): Promise<string | null> {
  try {
    const h = crypto.createHash('sha256')
    for await (const c of fs.createReadStream(file)) h.update(c as Buffer)
    return h.digest('hex')
  } catch { return null }
}

/** `file` records of a FILES_SCRIPT run, or why it cannot be relied on. */
export function parseFiles(out: string): { home?: never; files: SavedEntry[] } | { why: string } {
  const lines = out.split('\n').filter(Boolean)
  if (lines.at(-1) !== 'done') return { why: 'the list of its files did not finish' }
  const files: SavedEntry[] = []
  for (const l of lines.slice(0, -1)) {
    const [kind, a, b, ...rest] = l.split('\t')
    if (kind !== 'file' || !/^[0-9a-f]{64}$/.test(a) || !/^\d+$/.test(b) || !rest[0]?.startsWith('/')) return { why: kind === 'bad' ? a : 'the list of its files could not be read' }
    files.push({ sha256: a, bytes: Number(b), path: rest[0] })
  }
  return { files }
}

const END_MARKS = /[.,;:!?'")\]}>*_]+$/

/** The paths under `home` a text names: written whole, or from `~` or `$HOME`; one in backticks may hold spaces. */
export function namedPathsIn(text: string, home: string): string[] {
  const out = new Set<string>()
  const root = home.replace(/\/+$/, '')
  const add = (raw: string) => {
    const p = raw.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/)/, () => root).replace(/(?::\d+)+$/, '')
    if (p.startsWith(`${root}/`) && !p.includes('/../') && !p.includes('\n')) out.add(p)
  }
  const esc = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const start = `(?:~|\\$HOME|\\$\\{HOME\\}|${esc})/`
  for (const m of text.matchAll(new RegExp('`(' + start + '[^`\\n]+)`', 'g'))) add(m[1])
  for (const m of text.matchAll(new RegExp(`(?<![\\w./-])${start}[^\\s"'\`<>|*?\\\\]+`, 'g'))) { add(m[0]); add(m[0].replace(END_MARKS, '')) }
  return [...out]
}

interface Block { type?: string; text?: string; name?: string; input?: Record<string, unknown> }

/** What one transcript line hands over: the assistant's words, a file it wrote, a message it sent through Walnut. */
function handedOver(line: string): string {
  let row: { type?: string; message?: { content?: unknown } }
  try { row = JSON.parse(line) as typeof row } catch { return '' }
  const content = row?.type === 'assistant' ? row.message?.content : undefined
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return (content as Block[]).map((b) => {
    if (b?.type === 'text') return b.text ?? ''
    if (b?.type !== 'tool_use') return ''
    const file = b.input?.file_path ?? b.input?.notebook_path
    if (typeof file === 'string') return `\`${file}\``
    const command = b.input?.command
    if (/walnut/i.test(b.name ?? '') || (typeof command === 'string' && /\bwalnut\b/.test(command))) {
      return Object.values(b.input ?? {}).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join('\n')
    }
    return ''
  }).join('\n')
}

async function namesIn(files: string[], home: string, extra: string): Promise<string[]> {
  const out = new Set(namedPathsIn(extra, home))
  for (const f of files) {
    const raw = fs.createReadStream(f)
    // A conversation archived on the pod is gzipped: read through, as it is.
    for await (const line of readline.createInterface({ input: f.endsWith('.gz') ? raw.pipe(zlib.createGunzip()) : raw, crlfDelay: Infinity })) {
      if (line.includes('"assistant"')) for (const p of namedPathsIn(handedOver(line), home)) out.add(p)
    }
  }
  return [...out]
}

/**
 * Bring everything to keep over and check it. `sessions`: ids whose conversation must be among it;
 * `words`: the tasks' own notes, for the files they name.
 */
export async function savePod(pod: string, taskId: string, home: string, o: { sessions: string[]; words: string }, io: SaveIo): Promise<SaveResult> {
  if (!POD_NAME_RE.test(pod)) return { ok: false, why: 'its name is not a pod\'s' }
  const list = async (all: boolean, names: string[]): Promise<{ files: SavedEntry[] } | { why: string }> => {
    const files = new Map<string, SavedEntry>()
    for (let i = 0; i === 0 || i < names.length; i += NAMES_PER_RUN) {
      const got = parseFiles(await io.run(pod, FILES_SCRIPT, [all && i === 0 ? 'all' : 'named', ...names.slice(i, i + NAMES_PER_RUN)], 10 * 60_000))
      if ('why' in got) return got
      for (const f of got.files) files.set(f.path, f)
    }
    return { files: [...files.values()] }
  }
  const rel = (p: string): string | null => {
    const r = path.posix.relative(home, p)
    return r && !r.startsWith('..') && !path.posix.isAbsolute(r) ? r : null
  }
  const bring = async (files: SavedEntry[]): Promise<string | null> => {
    const big = files.find((f) => f.bytes > FILE_MAX_BYTES)
    if (big) return `${big.path} is larger than 2 GB`
    if (files.reduce((n, f) => n + f.bytes, 0) > TOTAL_MAX_BYTES) return 'its files to keep are more than 8 GB'
    let next = 0
    let why: string | null = null
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (next < files.length && !why) {
        const f = files[next++]
        const r = rel(f.path)
        if (!r) { why = `${f.path} is outside its home`; return }
        const to = localOf(pod, r)
        if (await sha256File(to) === f.sha256) continue
        try {
          await fsp.mkdir(path.dirname(to), { recursive: true, mode: 0o700 })
          const got = await io.relay(pod, f.path, to)
          if (got.sha256 !== f.sha256 || await sha256File(to) !== f.sha256) why = `${f.path} changed while it was copied`
        } catch (err) { why = `${f.path} could not be copied (${(err as Error).message.slice(0, 160)})` }
      }
    }))
    return why
  }

  const first = await list(true, [])
  if ('why' in first) return { ok: false, why: first.why }
  let why = await bring(first.files)
  if (why) return { ok: false, why }
  const lacking = o.sessions.find((sid) => !first.files.some((f) => path.posix.basename(f.path).includes(sid)))
  if (lacking) return { ok: false, why: `the conversation of session ${lacking} was not found on it` }
  const talks = first.files.filter((f) => /\.jsonl(?:\.gz)?$/.test(f.path)).map((f) => localOf(pod, rel(f.path)!))
  const names = await namesIn(talks, home, o.words)
  if (names.length > NAMES_MAX) return { ok: false, why: `its conversations name more than ${NAMES_MAX} files` }
  // Listed again whole: a file that changed or came since the first look is brought too, and once more to be sure.
  const second = await list(true, names)
  if ('why' in second) return { ok: false, why: second.why }
  why = await bring(second.files)
  if (why) return { ok: false, why }
  const last = await list(true, names)
  if ('why' in last) return { ok: false, why: last.why }
  const key = (l: SavedEntry[]) => l.map((f) => `${f.sha256} ${f.path}`).sort().join('\n')
  if (key(last.files) !== key(second.files)) return { ok: false, why: 'its files were still changing' }

  const files = second.files.map((f) => ({ ...f, path: rel(f.path)! }))
  // A task that had a pod before keeps what that one left.
  const before = await readManifest(pod)
  const mine = new Set(files.map((f) => f.path))
  const all = [...files, ...(before?.files ?? []).filter((f) => !mine.has(f.path))].sort((a, b) => a.path.localeCompare(b.path))
  const manifest: SavedManifest = { version: 1, pod, task: taskId, home, at: new Date().toISOString(), files: all }
  const file = path.join(savedRoot(pod), 'manifest.json')
  // On the disk before it answers: what it names is all that is left once the pod's own disk is deleted.
  await writeJsonFile(file, manifest, { mode: 0o600, durable: true })
  return { ok: true, sessions: o.sessions.length, files: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0) }
}

// ── Reading it back ──

export async function readManifest(pod: string): Promise<SavedManifest | null> {
  if (!POD_NAME_RE.test(pod)) return null
  try {
    const m = JSON.parse(await fsp.readFile(path.join(savedRoot(pod), 'manifest.json'), 'utf8')) as SavedManifest
    return Array.isArray(m.files) ? m : null
  } catch { return null }
}

/** Put back on a pod opened again what was kept of the one before, but nothing into `copy`, its new checkout. */
export async function restoreSaved(pod: string, copy: string, relay: (from: string, to: string) => Promise<{ sha256: string }>): Promise<number> {
  const m = await readManifest(pod)
  if (!m) return 0
  const files = m.files.filter((f) => { const at = path.posix.join(m.home, f.path); return at !== copy && !at.startsWith(`${copy}/`) })
  for (const f of files) {
    const got = await relay(localOf(pod, f.path), path.posix.join(m.home, f.path))
    if (got.sha256 !== f.sha256) throw new Error(`${f.path} did not arrive whole`)
  }
  return files.length
}

const gunzip = promisify(zlib.gunzip)

/**
 * The manifest of a pod that is gone; null while the pod is still a host, awake or asleep. The three
 * readers below all ask this: a pod checked and kept, or opened again, has gone on since its copy was
 * made, and the copy would read as its conversation now (and replace the newer rows cached here).
 */
async function goneManifest(host: string | undefined): Promise<SavedManifest | null> {
  if (!host || !POD_NAME_RE.test(host)) return null
  const { getConfig } = await import('../config-manager.js')
  return Object.hasOwn((await getConfig()).hosts ?? {}, host) ? null : readManifest(host)
}

/** A session's conversation as kept from its pod that is gone, or null. */
export async function savedTranscript(host: string | undefined, sessionId: string): Promise<string | null> {
  const m = await goneManifest(host)
  const hit = m?.files.filter((f) => [`${sessionId}.jsonl`, `${sessionId}.jsonl.gz`].includes(path.posix.basename(f.path))).sort((a, b) => b.bytes - a.bytes)[0]
  if (!hit) return null
  const raw = await fsp.readFile(localOf(host!, hit.path)).catch(() => null)
  return raw ? (hit.path.endsWith('.gz') ? await gunzip(raw) : raw).toString('utf8') : null
}

/** Its subagents' conversations as kept, by agent id. */
export async function savedSubagents(host: string | undefined, sessionId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const m = await goneManifest(host)
  for (const f of m?.files ?? []) {
    const at = f.path.indexOf(`/${sessionId}/subagents/agent-`)
    const id = at < 0 ? undefined : /^(.+)\.jsonl(?:\.gz)?$/.exec(f.path.slice(at + `/${sessionId}/subagents/agent-`.length))?.[1]
    const raw = id ? await fsp.readFile(localOf(host!, f.path)).catch(() => null) : null
    if (id && raw?.length) out.set(id, (f.path.endsWith('.gz') ? await gunzip(raw) : raw).toString('utf8'))
  }
  return out
}

/** Where a file of a pod that is gone is on this machine, or null (the pod is still a host, or it was not kept). */
export async function savedFile(host: string | undefined, file: string): Promise<string | null> {
  const m = await goneManifest(host)
  if (!m) return null
  const rel = file.startsWith('~/') ? file.slice(2) : file.startsWith(`${m.home}/`) ? file.slice(m.home.length + 1) : null
  return rel && m.files.some((f) => f.path === rel) ? localOf(host!, rel) : null
}
