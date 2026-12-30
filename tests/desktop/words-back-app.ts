/**
 * The Swift app's half of WordsBack.swift, for tests: the script it carries, in a context with nothing in it but
 * `walnutHost`, as a JavaScriptCore context is. Files are Node's; the empty web view is `page`, or made up of a
 * localStorage and an IndexedDB of this process.
 */
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

/** Makes the script as the app's build does; returns its path. */
export function buildWordsBack(root: string, dir: string): string {
  const file = path.join(dir, 'words-back.js')
  execFileSync('bun', [path.join(root, 'desktop/build-words-back.mjs'), file], { stdio: 'pipe' })
  return file
}

export interface Said { after: string; holds: boolean; ports: number[]; settled: boolean; failed?: boolean; notice?: { id: number; message: string; detail: string; show?: string } }
type Done = (error: string | null, json?: string | null) => void
/** The web view: opens an empty page at an address, runs the page's script in it, and answers with JSON. */
export interface PageOf { open(origin: string, script: string): Promise<void>; call(code: string): Promise<string>; close(): void }
export interface AppOf { userData: string; store?: { map: Map<string, string> }; idb?: unknown; page?: PageOf }

const made = (a: AppOf): PageOf => {
  let scope: { walnutMove?: unknown } = {}
  return {
    open: async (origin, script) => { scope = {}; new Function('localStorage', 'indexedDB', 'location', 'globalThis', script)(a.store, a.idb, { origin }, scope) },
    call: async (code) => JSON.stringify(await new Function('walnutMove', `return ${code}`)(scope.walnutMove) ?? null),
    close: () => {},
  }
}

export async function runWordsBack(file: string, a: AppOf, how: { hangs?: boolean } = {}): Promise<{ said: Said; opened: number; log: string[]; beforeConsole(port: number, drafts: string | null): Promise<Said>; seen(id: number): Promise<Said> }> {
  const page = a.page ?? made(a)
  const log: string[] = []
  let opened = 0
  let waiting: Done | null = null
  let hear: (said: Said) => void = () => {}
  const answer = <T>(value: () => T): unknown => { try { return { value: value() ?? null } } catch (err) { return { error: String((err as Error).message), code: (err as NodeJS.ErrnoException).code } } }
  /** One answer for each thing asked, as the app gives it. */
  const reply = (done: Done, work: Promise<string | null>): void => {
    waiting = done
    const once = (error: string | null, json: string | null): void => { if (waiting !== done) return; waiting = null; done(error, json) }
    work.then((json) => once(null, json), (err: Error) => once(err.message, null))
  }
  const context = vm.createContext({})
  const host = {
    read: (p: string, latin1: boolean) => answer(() => fs.readFileSync(p, latin1 ? 'latin1' : 'utf8')),
    write: (p: string, text: string, append: boolean) => answer(() => { fs.writeFileSync(p, text, { flag: append ? 'a' : 'w', mode: 0o600 }) }),
    rename: (from: string, to: string) => answer(() => { fs.renameSync(from, to) }),
    remove: (p: string) => answer(() => { fs.rmSync(p) }),
    makeFolder: (p: string) => answer(() => { fs.mkdirSync(p, { recursive: true, mode: 0o700 }) }),
    list: (p: string) => answer(() => vm.runInContext(JSON.stringify(fs.readdirSync(p)), context) as string[]),
    facts: (p: string) => answer(() => { const s = fs.statSync(p); return { size: s.size, mtimeMs: s.mtimeMs } }),
    sha256: (text: string) => createHash('sha256').update(text, 'utf8').digest('hex'),
    uuid: () => randomUUID().toUpperCase(),
    open: (origin: string, done: Done) => { opened++; reply(done, how.hangs ? new Promise(() => {}) : page.open(origin, vm.runInContext('walnutPage', context) as string).then(() => null)) },
    call: (code: string, done: Done) => reply(done, page.call(code)),
    close: () => { page.close(); const done = waiting; waiting = null; done?.('the page was closed', null) },
    log: (event: string, json: string) => { log.push(`${event} ${json}`) },
    said: (json: string) => { hear(JSON.parse(json) as Said) },
  }
  vm.runInContext('globalThis', context).walnutHost = host
  vm.runInContext(fs.readFileSync(file, 'utf8'), context)
  const words = vm.runInContext('walnutWords', context) as { begin(userData: string): void; stop(): void; beforeConsole(port: number, drafts: string | null): void; seen(id: number): void }
  const ask = (what: () => void): Promise<Said> => new Promise((yes) => { hear = yes; what() })
  const begun = ask(() => words.begin(a.userData))
  if (how.hangs) setTimeout(() => words.stop(), 20)
  return { said: await begun, opened, log, beforeConsole: (port, drafts) => ask(() => words.beforeConsole(port, drafts)), seen: (id) => ask(() => words.seen(id)) }
}
