/**
 * A made-up Mac for electron-move-histories.test.ts: the old app's store, this app's store, the
 * folder of the move, and one person who types, sends and clears in either. The move is the real one
 * (desktop/electron/src/move): its steps, files and record, and its page code as built for the
 * browser, over a localStorage and an IndexedDB of this process. Any step of a start can be its last.
 */
import { buildSync } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { otherVersions } from '../../desktop/electron/src/move/file.js'
import { failedStart, runMove, type Host, type MovePage, type Notice } from '../../desktop/electron/src/move/steps.js'

const PAGE = buildSync({ entryPoints: [path.join(__dirname, '../../desktop/electron/src/move/page.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022' }).outputFiles[0]!.text
const ORIGIN = 'http://localhost:3456'
const META = 'walnut-drafts-meta'
const FILES = 'walnut-file-drafts'
const STASH = 'walnut-file-draft-stash:'

/** A text box, a list, or the unsaved text of a file. `stamped`: the console keeps the time it was written. */
interface Box { key: string; kind: 'text' | 'list' | 'file'; stamped: boolean; base?: boolean }
export const BOXES: Box[] = [
  { key: 'draft:a', kind: 'text', stamped: true },
  { key: 'draft:b', kind: 'text', stamped: true },
  { key: 'draft:board-mark:t:m', kind: 'text', stamped: true, base: true },
  { key: 'walnut:thread-question-unsaved.v1:q', kind: 'text', stamped: false },
  { key: 'walnut.attachments:draft:a', kind: 'list', stamped: false },
  { key: 'draft:ask-pages:s', kind: 'list', stamped: true },
  { key: 'open-walnut-diff-review:s', kind: 'list', stamped: false },
  { key: 'local /a.md', kind: 'file', stamped: true },
]
const boxOf = (key: string): Box => BOXES.find((b) => b.key === key)!

/** One thing the person typed. The same words typed again are another. */
interface Typed { text: string; box: string; /** Typed in this app, or seen here since. */ inNew: boolean; endedOld: boolean; endedNew: boolean; exempt: boolean; mayReturn: boolean }

class Dead extends Error {}
export type Fault = 'crash' | 'page' | 'quit' | 'full'
export interface Start { fault?: Fault; at?: number; exporter?: 'old app open' | 'failed'; unseen?: boolean }

class Local {
  map = new Map<string, string>()
  constructor(private step: (full?: boolean) => void = () => {}) {}
  get length(): number { return this.map.size }
  key(i: number): string | null { return [...this.map.keys()][i] ?? null }
  getItem(k: string): string | null { return this.map.get(k) ?? null }
  /** What takes no more room than before always fits. */
  setItem(k: string, v: string): void { this.step(v.length > (this.map.get(k)?.length ?? -1)); this.map.set(k, v) }
  removeItem(k: string): void { this.step(); this.map.delete(k) }
}

interface App { local: Local; idb: IDBFactory }
const done = <T>(r: IDBRequest<T>): Promise<T> => new Promise((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error) })
async function filed<T>(a: App, use: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const r = a.idb.open(FILES, 1)
  r.onupgradeneeded = () => { r.result.createObjectStore('drafts').createIndex('updatedAt', 'updatedAt') }
  const db = await done(r)
  try { return await done(use(db.transaction('drafts', 'readwrite').objectStore('drafts'))) } finally { db.close() }
}

export class World {
  now = 1_000_000
  typed: Typed[] = []
  trace: string[] = []
  gaveUp = false
  exports = 0
  notices = 0
  private old: App = { local: new Local(), idb: new IDBFactory() }
  private new: App = { local: new Local((longer) => this.pageStep(longer)), idb: new IDBFactory() }
  /** This app's localStorage after each write since this start: a power cut goes back to one of them. */
  private disk: Array<Map<string, string>> = [new Map()]
  private since: Array<{ at: number; undo(): void }> = []
  private toldFiles = new Set<string>()
  private saves = 0
  private changed = false
  // The start that runs.
  private steps = 0
  private how: Start = {}
  private dead = false
  private stopped = false
  private page: { gone: boolean; writing: boolean } | null = null

  constructor(readonly dir: string, private pick: <T>(from: readonly T[]) => T) { this.old.local.setItem('open-walnut-theme', 'dark') }

  // ---- faults ----
  /** Every write to a file and every call of a page is a step. */
  private step(): boolean {
    if (this.dead) throw new Dead('no process')
    this.steps++
    const due = this.how.fault !== undefined && this.steps >= this.how.at!
    if (due && this.how.fault === 'crash') { this.dead = true; return true }
    if (due && this.how.fault === 'quit') { this.stopped = true; if (this.page) this.page.gone = true }
    return false
  }
  /** For the spies on node:fs. True: the process ends in the middle of this one. */
  fileStep(): boolean { return this.step() }
  private pageStep(longer = false): void {
    if (!this.page) return // The console, not the move.
    if (this.step()) throw new Dead('no process')
    if (this.how.fault === 'page' && this.steps >= this.how.at! && !this.page.gone) {
      this.page.gone = true
      this.how = {}
      // Written, and nothing says so: what has no time of its own may come back once (README, accepted).
      if (this.page.writing) for (const t of this.typed) if (!(boxOf(t.box).stamped && boxOf(t.box).kind === 'text')) t.mayReturn = true
    }
    if (this.page.gone) throw new Error('the page stopped')
    if (longer && this.how.fault === 'full' && this.page.writing && this.steps >= this.how.at!) { this.how = {}; throw new DOMException('full', 'QuotaExceededError') }
  }

  // ---- the move ----
  private load(a: App): { walnutMove: Record<string, unknown> } {
    const scope = {} as { walnutMove: Record<string, unknown> }
    new Function('localStorage', 'indexedDB', 'location', 'globalThis', PAGE)(a.local, a.idb, { origin: ORIGIN }, scope)
    return scope
  }
  private host(): Host {
    return {
      dir: this.dir, store: '/made-up', sign: () => String(this.saves), stopped: () => this.stopped, flush: () => {},
      log: (event, d) => { this.trace.push(`    ${event} ${JSON.stringify(d ?? {})}`) },
      openPage: async (): Promise<MovePage> => {
        if (this.stopped) throw new Error('stopped')
        const { walnutMove } = this.load(this.new)
        const page = { gone: false, writing: false }
        this.page = page
        return {
          close: () => { page.gone = true; this.page = null },
          call: async <T>(js: string) => {
            this.pageStep()
            page.writing = js.startsWith('walnutMove.moveIn(true')
            const r = await new Function('walnutMove', `return ${js}`)(walnutMove) as T
            this.page = page
            this.pageStep()
            page.writing = false
            return r
          },
        }
      },
      exportStore: async () => {
        this.exports++
        if (this.how.exporter) return { result: this.how.exporter, report: '' }
        const lines: string[] = []
        await (this.load(this.old).walnutMove.send as (post: (t: string) => void) => Promise<unknown>)((t) => { lines.push(t) })
        if (lines.length === 0) return { result: 'nothing', report: '' }
        const body = [JSON.stringify({ walnutStore: 1, id: `export-${this.exports}` }), ...lines].join('\n') + '\n'
        fs.mkdirSync(this.dir, { recursive: true })
        fs.writeFileSync(path.join(this.dir, 'export.part'), body + JSON.stringify({ end: true, sha256: createHash('sha256').update(body, 'latin1').digest('hex') }) + '\n')
        fs.renameSync(path.join(this.dir, 'export.part'), path.join(this.dir, 'export.jsonl'))
        return { result: 'written', report: '' }
      },
    }
  }

  /** The new app opens, and its console, if it comes to that. What it shows is checked at once. True: the person has it before them. */
  async start(how: Start = {}): Promise<boolean> {
    this.trace.push(`  the new app opens ${JSON.stringify(how)}`)
    Object.assign(this, { steps: 0, how, dead: false, stopped: false, page: null })
    this.now += 1000
    this.disk = [new Map(this.new.local.map)]
    this.since = []
    let notice: Notice = null
    let begun = false
    const host = this.host()
    try { notice = await runMove(host, () => { begun = true }) } catch (err) {
      this.trace.push(`    stopped: ${String(err)}`)
      if (!this.dead && !this.stopped) try { notice = failedStart(host, begun) } catch (e) { if (!this.dead) throw e }
    }
    this.page = null
    this.disk.push(new Map(this.new.local.map))
    if (this.dead || this.stopped) return false
    this.how = {}
    await this.openConsole(this.new)
    this.disk.push(new Map(this.new.local.map))
    await this.nothingCameBack(!how.fault && !how.exporter)
    if (!notice) return true
    this.trace.push(`    told: ${notice.kind}, ${notice.message}`)
    if (how.unseen) return false
    this.notices++
    if (notice.kind === 'gave-up' || notice.kind === 'left-behind') this.gaveUp = true
    if (!notice.seen) return true
    const files = fs.existsSync(otherVersions(this.dir)) ? fs.readdirSync(otherVersions(this.dir)).filter((f) => f.endsWith('.txt')) : []
    const fresh = files.filter((f) => !this.toldFiles.has(f))
    if (fresh.length > 0 && !`${notice.message}\n${notice.detail}`.includes(`${fresh.length} unsent`)) throw new Error(`${fresh.length} new files, and not said: ${notice.message} ${notice.detail}`)
    for (const f of files) this.toldFiles.add(f)
    notice.seen()
    return true
  }

  /** The Mac loses its power: this app's localStorage is as it was some writes ago. The move's own files were on the disk. */
  powerCut(back: number): void {
    const to = Math.max(0, this.disk.length - 1 - back)
    this.trace.push(`  power cut, back to ${to} of ${this.disk.length - 1}`)
    this.new.local.map = new Map(this.disk[to])
    for (const e of this.since.filter((x) => x.at > to).reverse()) e.undo()
    if (to < this.disk.length - 1) for (const t of this.typed) if (boxOf(t.box).kind === 'file') t.exempt = t.mayReturn = true
  }

  // ---- the person ----
  private meta(a: App): Record<string, number> { return JSON.parse(a.local.getItem(META) ?? '{}') as Record<string, number> }
  private stamp(a: App, key: string): void { const m = this.meta(a); m[key] = Math.max(this.now, (m[key] ?? 0) + 1); a.local.setItem(META, JSON.stringify(m)) }
  private list(a: App, key: string): Array<Record<string, unknown>> { return JSON.parse(a.local.getItem(key) ?? '[]') as Array<Record<string, unknown>> }
  /** What the person sees in a box. */
  async shown(a: App, box: Box): Promise<string[]> {
    if (box.kind === 'file') { const r = await filed(a, (s) => s.get(box.key)) as { text: string } | undefined; return r ? [r.text] : [] }
    if (box.kind === 'list') return this.list(a, box.key).map((x) => String(x.words))
    const v = a.local.getItem(box.key)
    return v ? [v] : []
  }
  /** The console takes up the text it stashed as it closed. */
  private async openConsole(a: App): Promise<void> {
    for (const k of [...a.local.map.keys()].filter((x) => x.startsWith(STASH))) {
      const rec = JSON.parse(a.local.getItem(k)!) as { updatedAt: number }
      const cur = await filed(a, (s) => s.get(k.slice(STASH.length))) as { updatedAt: number } | undefined
      if (!cur || cur.updatedAt <= rec.updatedAt) await filed(a, (s) => s.put(rec, k.slice(STASH.length)))
      a.local.removeItem(k)
    }
  }
  async openOld(): Promise<void> { await this.openConsole(this.old); this.changed = true }
  closeOld(): void { if (this.changed) this.saves++; this.changed = false }

  /** What they did here can be undone by a power cut. */
  private did(isNew: boolean, undo: () => void): void {
    if (!isNew) return
    this.disk.push(new Map(this.new.local.map))
    this.since.push({ at: this.disk.length - 1, undo })
  }
  private end(isNew: boolean, box: string, texts: string[]): Typed[] {
    const field = isNew ? 'endedNew' : 'endedOld'
    const same = this.typed.filter((t) => t.box === box && texts.includes(t.text) && !t[field])
    // The same words typed in the old app too, and not seen to have come: nothing is asked of them.
    const those = same.filter((t) => t.inNew || !isNew)
    for (const t of same) if (!those.includes(t)) t.exempt = t.mayReturn = true
    for (const t of those) t[field] = true
    return those
  }
  /** Everything of a list is written again when its stamp moves. */
  private rewritten(isNew: boolean, box: string, texts: string[]): void {
    for (const text of texts) this.typed.push({ text, box, inNew: isNew, endedOld: false, endedNew: false, exempt: this.typed.some((t) => t.box === box && t.text === text && t.exempt), mayReturn: false })
  }

  async type(isNew: boolean, key: string, text: string, stash = false): Promise<void> {
    const a = isNew ? this.new : this.old
    const box = boxOf(key)
    this.now += 1000
    this.trace.push(`  ${isNew ? 'new' : 'old'}: types ${text} in ${key}${stash ? ' as it closes' : ''}`)
    const before = await this.shown(a, box)
    const from = this.typed.length
    let ended: Typed[] = []
    if (box.kind === 'list') {
      const list = this.list(a, key)
      const id = key.startsWith('open-') ? 1 + Math.max(0, ...list.map((x) => x.id as number)) : text
      a.local.setItem(key, JSON.stringify([...list, { id, words: text }]))
      if (box.stamped) this.rewritten(isNew, key, before)
    } else {
      ended = this.end(isNew, key, before)
      const rec = { host: null, path: '/a.md', text, baseHash: 'x', updatedAt: this.now }
      if (box.kind === 'text') a.local.setItem(key, text)
      else if (stash) a.local.setItem(STASH + key, JSON.stringify(rec))
      else await filed(a, (s) => s.put(rec, key))
      if (box.base) { a.local.setItem(`${key}:base`, `base of ${text}`); this.stamp(a, `${key}:base`) }
    }
    if (box.stamped && box.kind !== 'file') this.stamp(a, key)
    // The files beside a draft go with it.
    const files = `walnut.attachments:${key}`
    if (BOXES.some((b) => b.key === files)) this.rewritten(isNew, files, await this.shown(a, boxOf(files)))
    this.typed.push({ text, box: key, inNew: isNew, endedOld: false, endedNew: false, exempt: false, mayReturn: false })
    const made = this.typed.slice(from)
    this.did(isNew, () => { for (const t of made) t.exempt = true; for (const t of ended) t.endedNew = false })
    if (!isNew) this.changed = true
  }

  /** Sent, submitted, saved or cleared: the box is empty. */
  async send(isNew: boolean, key: string): Promise<void> {
    const a = isNew ? this.new : this.old
    const box = boxOf(key)
    const words = await this.shown(a, box)
    if (words.length === 0) return
    this.now += 1000
    this.trace.push(`  ${isNew ? 'new' : 'old'}: sends ${words.join(' ')} from ${key}`)
    const ended = this.end(isNew, key, words)
    if (box.kind === 'file') await filed(a, (s) => s.delete(key))
    else a.local.removeItem(key)
    if (box.base) { a.local.removeItem(`${key}:base`); this.stamp(a, `${key}:base`) }
    if (box.stamped && box.kind !== 'file') this.stamp(a, key)
    const files = `walnut.attachments:${key}`
    if (BOXES.some((b) => b.key === files)) { ended.push(...this.end(isNew, files, await this.shown(a, boxOf(files)))); a.local.removeItem(files) }
    this.did(isNew, () => { for (const t of ended) t.endedNew = false })
    if (!isNew) this.changed = true
  }
  /** One of a list taken out of it. */
  dropOne(isNew: boolean, key: string): void {
    const a = isNew ? this.new : this.old
    const list = this.list(a, key)
    if (list.length === 0 || boxOf(key).stamped) return
    const gone = this.pick(list)
    this.trace.push(`  ${isNew ? 'new' : 'old'}: takes ${String(gone.words)} out of ${key}`)
    const ended = this.end(isNew, key, [String(gone.words)])
    const rest = list.filter((x) => x !== gone)
    if (rest.length > 0) a.local.setItem(key, JSON.stringify(rest))
    else a.local.removeItem(key)
    this.did(isNew, () => { for (const t of ended) t.endedNew = false })
    if (!isNew) this.changed = true
  }

  // ---- what must hold ----
  /** Nothing in a box was sent, cleared or typed over in this app before. */
  private async nothingCameBack(whole: boolean): Promise<void> {
    for (const box of BOXES) {
      for (const text of await this.shown(this.new, box)) {
        if (!this.typed.some((t) => t.box === box.key && t.text === text && (!t.endedNew || t.mayReturn))) throw new Error(`back in ${box.key}: ${text}`)
        if (whole) for (const t of this.typed) if (t.box === box.key && t.text === text) t.inNew = true
        // The console drops such a note as it opens it. So it is in a file, or lost.
        if (box.base && this.new.local.getItem(`${box.key}:base`) !== `base of ${text}` && !this.files().some((f) => f.includes(text))) throw new Error(`${text} without its base`)
      }
    }
  }
  private files(): string[] {
    const dir = otherVersions(this.dir)
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')) : []
  }
  /** Every text never sent, cleared or typed over is in its box, or in a file the person was told of. */
  async nothingIsLost(): Promise<void> {
    const kept = [...this.toldFiles].map((f) => fs.readFileSync(path.join(otherVersions(this.dir), f), 'utf8'))
    for (const t of this.typed) {
      if (t.endedOld || t.endedNew || t.exempt) continue
      if ((await this.shown(this.new, boxOf(t.box))).includes(t.text) || kept.some((k) => k.includes(t.text))) continue
      throw new Error(`lost: ${t.text} of ${t.box}`)
    }
  }
  everything(): string { return JSON.stringify([...this.new.local.map]) }
}
