/**
 * The handed-over home stays as it was handed over, even for a placed plugin's code that tries to
 * write it (the experiment plugin_backend_on_host; placed-code-guard.ts installs this beside its
 * other wraps on a host replica whose leader-counted sender is installed). The replica reads that
 * home only with plain reads (replica/handed-over-plugin-read.ts) and Walnut never writes it; a
 * placed plugin's own code could, so every file write of node:fs a plugin can reach refuses a path
 * under a protected home while the running code is a placed plugin's (its plugin scope):
 *
 *   writeFile, appendFile, open / openSync with a flag that writes, createWriteStream, rename (either
 *   side), rm, unlink, rmdir, mkdir, mkdtemp, copyFile and cp (the target), symlink and link (the new
 *   name), chmod, lchmod, chown, lchown, utimes, lutimes, truncate: the callback and Sync forms on
 *   node:fs, and node:fs/promises (the same object as fs.promises); on Bun also `Bun.write` and a
 *   BunFile's write, writer, delete and unlink.
 *
 * A path counts as under the home by its resolved name, and again by the real path of its nearest
 * folder that exists, so a link elsewhere that leads into the home is caught too. The homes are every
 * home this machine's console files name (core/handed-over-console.ts: one per Walnut that home led
 * before it was handed over), read when the guard is installed and again at most every 30 s while a
 * placed plugin writes, plus any a caller names (protectHandedOverHome).
 *
 * NOT covered (beside placed-code-guard.ts's list): on Bun, a named or namespace import of a
 * node:fs or node:fs/promises function (Bun binds those to its first functions); a function taken
 * from node:fs, fs/promises or Bun before the install (`const { writeFileSync } = fs`,
 * `const write = Bun.write` at a module's top); a write through a
 * file descriptor or FileHandle opened before the scope began, or through fs.write on an fd the
 * plugin got another way; a write by a child process or worker (refused to start by the other guard).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { consoleDir, readConsoleFile } from '../handed-over-console.js'
import { replicaSendPathInstalled } from '../leader/switch/doors.js'
import { currentPluginId } from './outward-send.js'

const named = new Set<string>()
let fromConsole: string[] = []
let consoleReadAt = 0
const CONSOLE_EVERY_MS = 30_000

/** Protect `home` (and its real path) from a placed plugin's writes, beside the console files' homes. */
export function protectHandedOverHome(home: string): void {
  for (const p of rootsOf(home)) named.add(p)
}

function rootsOf(home: string): string[] {
  const out = [path.resolve(home)]
  try { out.push(fs.realpathSync(home)) } catch { /* gone: its name alone */ }
  return out
}

/** The homes every console file of this machine names (sync: a few small files, read at most every 30 s). */
function readConsoleHomes(): string[] {
  const out: string[] = []
  let names: string[] = []
  try { names = fs.readdirSync(consoleDir()) } catch { return out }
  for (const n of names) {
    if (!n.endsWith('.json') || n.endsWith('.holder.json')) continue
    const c = readConsoleFile(n.slice(0, -'.json'.length))
    if (c) out.push(...rootsOf(c.home))
  }
  return out
}

function protectedRoots(): string[] {
  if (Date.now() - consoleReadAt > CONSOLE_EVERY_MS) {
    fromConsole = readConsoleHomes()
    consoleReadAt = Date.now()
  }
  return [...named, ...fromConsole]
}

function under(p: string, roots: string[]): boolean {
  return roots.some((r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep))
}

function pathOf(arg: unknown): string | null {
  if (typeof arg === 'string') return arg
  if (arg instanceof URL) return arg.protocol === 'file:' ? fileURLToPath(arg) : null
  if (Buffer.isBuffer(arg)) return arg.toString()
  if (arg && typeof arg === 'object' && typeof (arg as { name?: unknown }).name === 'string') return (arg as { name: string }).name // a BunFile
  return null
}

/** Whether `p` is a protected home or under one, by name or by the real path of its nearest existing folder. */
export function inHandedOverHome(p: string, roots: string[] = protectedRoots()): boolean {
  if (roots.length === 0) return false
  const abs = path.resolve(p)
  if (under(abs, roots)) return true
  let dir = abs
  const rest: string[] = []
  for (let i = 0; i < 64; i++) {
    try {
      return under(path.join(fs.realpathSync(dir), ...rest.reverse()), roots)
    } catch {
      const parent = path.dirname(dir)
      if (parent === dir) return false
      rest.push(path.basename(dir))
      dir = parent
    }
  }
  return false
}

/** The refusal of a placed plugin's `op` on these path arguments, or null. */
function homeWriteRefusal(op: string, args: unknown[]): Error | null {
  if (!replicaSendPathInstalled()) return null
  const pluginId = currentPluginId()
  if (!pluginId) return null
  for (const a of args) {
    const p = pathOf(a)
    if (p !== null && inHandedOverHome(p)) {
      return Object.assign(new Error(`${pluginId} wrote into the handed-over home (${op} ${p}): that home stays as it was handed over, so nothing was written; a plugin keeps its own files in this machine's own data dir.`), { code: 'placed_plugin_refused' })
    }
  }
  return null
}

/** Whether an open flag (a string such as 'w' or 'r+', or a number of O_ bits) may write. */
export function flagWrites(flag: unknown): boolean {
  if (flag === undefined || flag === null) return false
  if (typeof flag === 'string') return /[wa+]/.test(flag)
  if (typeof flag === 'number') {
    const c = fs.constants
    return (flag & (c.O_WRONLY | c.O_RDWR | c.O_CREAT | c.O_TRUNC | c.O_APPEND)) !== 0
  }
  return false
}

type AnyFn = (this: unknown, ...a: unknown[]) => unknown

/** `obj[key]`, its path arguments (`at` indexes; -1 for all) judged first: thrown, or rejected for a promise API. */
function guard(obj: object, key: string, at: number[], promise: boolean, when?: (args: unknown[]) => boolean): void {
  const real = (obj as Record<string, unknown>)[key]
  if (typeof real !== 'function') return
  const fn = real as AnyFn
  const wrapper = function (this: unknown, ...args: unknown[]) {
    if (!when || when(args)) {
      const refused = homeWriteRefusal(key, at.map((i) => (i === -1 ? this : args[i])))
      if (refused) { if (promise) return Promise.reject(refused); throw refused }
    }
    return fn.apply(this, args)
  }
  Object.defineProperty(wrapper, 'name', { value: fn.name })
  Object.defineProperty(wrapper, 'length', { value: fn.length })
  ;(obj as Record<string, unknown>)[key] = wrapper
}

/** Each write entry point and which of its arguments are paths it writes. */
const WRITES: ReadonlyArray<[string, number[]]> = [
  ['writeFile', [0]], ['appendFile', [0]], ['rename', [0, 1]], ['rm', [0]], ['unlink', [0]], ['rmdir', [0]],
  ['mkdir', [0]], ['mkdtemp', [0]], ['copyFile', [1]], ['cp', [1]], ['symlink', [1]], ['link', [1]],
  ['chmod', [0]], ['lchmod', [0]], ['chown', [0]], ['lchown', [0]], ['utimes', [0]], ['lutimes', [0]], ['truncate', [0]],
]

let installed = false

/** Install the file-write wraps once for the life of the process; each asks at call time. */
export function guardHandedOverHomeWrites(): void {
  if (installed) return
  installed = true
  fromConsole = readConsoleHomes()
  consoleReadAt = Date.now()
  const opens = (args: unknown[]) => flagWrites(args[1])
  for (const [name, at] of WRITES) {
    guard(fs, name, at, false)
    guard(fs, `${name}Sync`, at, false)
    guard(fs.promises, name, at, true)
  }
  guard(fs, 'open', [0], false, opens)
  guard(fs, 'openSync', [0], false, opens)
  guard(fs.promises, 'open', [0], true, opens)
  guard(fs, 'createWriteStream', [0], false)

  const bun = (globalThis as { Bun?: Record<string, unknown> & { file?: (p: string) => object } }).Bun
  if (bun) {
    guard(bun, 'write', [0], true)
    try {
      const proto = Object.getPrototypeOf(bun.file!('/'))
      for (const name of ['write', 'writer', 'delete', 'unlink']) guard(proto, name, [-1], name !== 'writer')
    } catch { /* an older Bun: Bun.write alone */ }
  }
}

/** Tests: forget the homes named and read. */
export function _forgetProtectedHomesForTesting(): void {
  named.clear()
  fromConsole = []
  consoleReadAt = Date.now()
}
