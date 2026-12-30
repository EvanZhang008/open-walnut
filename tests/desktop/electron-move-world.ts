/**
 * A made-up Mac for electron-move-histories.test.ts: the old app's store, this app's store, the
 * folder of the move, the server's drafts, another browser, and one person who types, sends and
 * clears in all three. The move is the real one (desktop/electron/src/move): its steps, files,
 * record and look at the server, and its page code as built for the browser, over a localStorage and
 * an IndexedDB of this process. The merges are the console's and the server's own. Any step of a
 * start can be its last. A power cut takes this app's store back to how it was after some write: what
 * was written later is gone, what was written before is there.
 */
import { buildSync } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { otherVersions, readMoveState } from '../../desktop/electron/src/move/file.js'
import { toTell, type Notice } from '../../desktop/electron/src/move/notice.js'
import { askServer, heldWords, type ServerDrafts } from '../../desktop/electron/src/move/server-check.js'
import { failedStart, runMove, type Host, type MovePage } from '../../desktop/electron/src/move/steps.js'
import { mergeDrafts } from '../../src/web/routes/drafts.js'
import { hasCredential, isDraftKey, planDraftMerge } from '../../web/src/utils/draft-merge.js'

const PAGE = buildSync({ entryPoints: [path.join(__dirname, '../../desktop/electron/src/move/page.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022' }).outputFiles[0]!.text
export const ORIGIN = 'http://localhost:3456'
const META = 'walnut-drafts-meta'
const FILES = 'walnut-file-drafts'
const STASH = 'walnut-file-draft-stash:'

/** A text box, a list, or the unsaved text of a file. `stamped`: the console keeps the time it was written. */
export interface Box { key: string; kind: 'text' | 'list' | 'file'; stamped: boolean; base?: boolean }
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
export const boxOf = (key: string): Box => BOXES.find((b) => b.key === key)!

/** One thing the person typed. The same words typed again are another. `exempt`: nothing is asked of it; `mayReturn`: it may be in its box after it was sent. */
export interface Typed { by: Who; text: string; box: string; /** Typed in this app, or seen here since. */ inNew: boolean; endedOld: boolean; endedNew: boolean; exempt: boolean; mayReturn: boolean }

export class Dead extends Error {}
export type Fault = 'crash' | 'page' | 'quit' | 'full'
/** `server`: none is there, so the person quits before a console opens; or it is, and does not say what drafts it has, or not to the console either. */
export interface Start { fault?: Fault; at?: number; exporter?: 'old app open' | 'failed'; unseen?: boolean; server?: 'away' | 'no answer' | 'no drafts' }
export type Who = 'old' | 'new' | 'other'
const NAMES: Record<Who, string> = { old: 'old', new: 'new', other: 'another browser' }

export class Local {
  map = new Map<string, string>()
  constructor(private step: (full?: boolean) => void = () => {}) {}
  get length(): number { return this.map.size }
  key(i: number): string | null { return [...this.map.keys()][i] ?? null }
  getItem(k: string): string | null { return this.map.get(k) ?? null }
  /** What takes no more room than before always fits. */
  setItem(k: string, v: string): void { this.step(v.length > (this.map.get(k)?.length ?? -1)); this.map.set(k, v) }
  removeItem(k: string): void { this.step(); this.map.delete(k) }
}

export interface App { local: Local; idb: IDBFactory }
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
  protected old: App = { local: new Local(), idb: new IDBFactory() }
  protected new: App = { local: new Local((longer) => this.pageStep(longer)), idb: new IDBFactory() }
  /** This app's localStorage after each write since this start: a power cut goes back to one of them. */
  protected disk: Array<Map<string, string>> = [new Map()]
  protected since: Array<{ at: number; undo(): unknown }> = []
  /** The other browser is on another device, and keeps nothing the move ever sees. */
  protected other: App = { local: new Local(), idb: new IDBFactory() }
  protected server: ServerDrafts = {}
  /** The server answers the consoles now. */
  online = true
  /** What was in a box of this app when a console of it had last run: from then on the console's own rule holds for it. */
  protected known = new Set<string>()
  /** All that was in one since this start began. */
  protected everKnown = new Set<string>()
  /** How many texts were wiped by the server's entry as the console first opened on them. */
  wiped = 0
  protected toldFiles = new Set<string>()
  protected saves = 0
  protected changed = false
  // The start that runs.
  protected steps = 0
  protected how: Start = {}
  protected dead = false
  protected stopped = false
  protected page: { gone: boolean; writing: boolean } | null = null

  constructor(readonly dir: string, protected pick: <T>(from: readonly T[]) => T) { this.old.local.setItem('open-walnut-theme', 'dark') }

  // ---- faults ----
  /** Every write to a file and every call of a page is a step. */
  protected step(): boolean {
    if (this.dead) throw new Dead('no process')
    this.steps++
    const due = this.how.fault !== undefined && this.steps >= this.how.at!
    if (due && this.how.fault === 'crash') { this.dead = true; return true }
    if (due && this.how.fault === 'quit') { if (this.page?.writing && !this.page.gone) this.nothingSaysSo(); this.stopped = true; if (this.page) this.page.gone = true }
    return false
  }
  /** It may be written, and no record says so: what has no time of its own may come back once (README, accepted). */
  private nothingSaysSo(): void { for (const t of this.typed) if (!(boxOf(t.box).stamped && boxOf(t.box).kind === 'text')) t.mayReturn = true }
  /** For the spies on node:fs. True: the process ends in the middle of this one. */
  fileStep(): boolean { return this.step() }
  protected pageStep(longer = false): void {
    if (!this.page) return // The console, not the move.
    if (this.step()) throw new Dead('no process')
    if (this.how.fault === 'page' && this.steps >= this.how.at! && !this.page.gone) {
      this.page.gone = true
      this.how = {}
      if (this.page.writing) this.nothingSaysSo()
    }
    if (this.page.gone) throw new Error('the page stopped')
    if (longer && this.how.fault === 'full' && this.page.writing && this.steps >= this.how.at!) { this.how = {}; throw new DOMException('full', 'QuotaExceededError') }
  }

  // ---- the move ----
  protected load(a: App): { walnutMove: Record<string, unknown> } {
    const scope = {} as { walnutMove: Record<string, unknown> }
    new Function('localStorage', 'indexedDB', 'location', 'globalThis', 'document', PAGE)(a.local, a.idb, { origin: ORIGIN }, scope, { hidden: true })
    return scope
  }
  /** The move into this app; into the other one it is electron-both-ways-world.ts. */
  protected host(into: App = this.new): Host {
    return {
      dir: this.dir, other: null, own: null, rebooted: () => false, from: 'swift', store: '/made-up', sign: () => String(this.saves), stopped: () => this.stopped, flush: () => {},
      log: (event, d) => {
        this.trace.push(`    ${event} ${JSON.stringify(d ?? {})}`)
      },
      openPage: async (): Promise<MovePage> => {
        if (this.stopped) throw new Error('stopped')
        const { walnutMove } = this.load(into)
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
    this.everKnown = new Set(this.known)
    let heading: Notice = null
    let begun = false
    const host = this.host()
    try { heading = await runMove(host, () => { begun = true }) } catch (err) {
      this.trace.push(`    stopped: ${String(err)}`)
      if (!this.dead && !this.stopped) try { heading = failedStart(host, begun) } catch (e) { if (!this.dead) throw e }
    }
    const held = await heldWords(host)
    // Moved again after a power cut, a box is held against the server again.
    for (const h of held) for (const b of BOXES) if (h.words[b.key] !== undefined) for (const t of this.typed) if (t.by === 'old' && t.box === b.key) this.known.delete(`${b.key} ${t.text}`)
    this.page = null
    this.disk.push(new Map(this.new.local.map))
    if (this.dead || this.stopped || how.server === 'away') return false
    try { await askServer(host, held, Number(new URL(ORIGIN).port), async () => (how.server ? null : structuredClone(this.server))) } catch (e) { if (!this.dead) throw e }
    if (this.dead || this.stopped) {
      // It ended in the instant between the server's answer and its console: what comes there before the next start wins, and no file says so (README).
      if (Object.keys(readMoveState(this.dir).unasked ?? {}).length === 0) await this.note()
      return false
    }
    const notice = toTell(host, heading)
    this.how = {}
    this.online = how.server !== 'no drafts'
    await this.openConsole('new')
    this.disk.push(new Map(this.new.local.map))
    await this.nothingCameBack(!how.fault && !how.exporter)
    await this.note()
    const files = fs.existsSync(otherVersions(this.dir)) ? fs.readdirSync(otherVersions(this.dir)).filter((f) => f.endsWith('.txt')) : []
    const words = notice ? `${notice.message}\n${notice.detail}` : ''
    const fresh = files.filter((f) => !this.toldFiles.has(f))
    const said = [...words.matchAll(/(\d+) unsent drafts? w/g)].reduce((n, m) => n + Number(m[1]), 0)
    if (fresh.length !== said) throw new Error(`${fresh.length} new files, and not said: ${words}`)
    if (!notice) return true
    this.trace.push(`    told: ${notice.kind}, ${notice.message}`)
    if (how.unseen) return false
    this.notices++
    if (/could not be moved\./.test(words)) this.gaveUp = true
    if (!notice.seen) return true
    for (const f of files) this.toldFiles.add(f)
    notice.seen()
    return true
  }

  /** The Mac loses its power: this app's store is as it was some writes ago. The move's own files were on the disk. */
  async powerCut(back: number): Promise<void> {
    const to = Math.max(0, this.disk.length - 1 - back)
    this.trace.push(`  power cut, back to ${to} of ${this.disk.length - 1}`)
    this.new.local.map = new Map(this.disk[to])
    for (const e of this.since.filter((x) => x.at > to).reverse()) await e.undo()
    this.known = await this.inBoxes(this.everKnown)
  }

  // ---- the person ----
  protected meta(a: App): Record<string, number> { return JSON.parse(a.local.getItem(META) ?? '{}') as Record<string, number> }
  protected stamp(a: App, key: string): void { const m = this.meta(a); m[key] = Math.max(this.now, (m[key] ?? 0) + 1); a.local.setItem(META, JSON.stringify(m)) }
  protected list(a: App, key: string): Array<Record<string, unknown>> { return JSON.parse(a.local.getItem(key) ?? '[]') as Array<Record<string, unknown>> }
  /** What the person sees in a box. */
  async shown(a: App, box: Box): Promise<string[]> {
    if (box.kind === 'file') { const r = await filed(a, (s) => s.get(box.key)) as { text: string } | undefined; return r ? [r.text] : [] }
    if (box.kind === 'list') return this.list(a, box.key).map((x) => String(x.words))
    const v = a.local.getItem(box.key)
    return v ? [v] : []
  }
  /** All that is in the boxes of this app; with `among`, of that only. */
  protected async inBoxes(among?: Set<string>): Promise<Set<string>> {
    const all = new Set<string>()
    for (const box of BOXES) for (const t of await this.shown(this.new, box)) if (!among || among.has(`${box.key} ${t}`)) all.add(`${box.key} ${t}`)
    return all
  }
  /** The console has these before it. */
  protected async note(): Promise<void> { this.known = await this.inBoxes(); for (const k of this.known) this.everKnown.add(k) }
  protected app(who: Who): App { return who === 'old' ? this.old : who === 'new' ? this.new : this.other }
  /** The unsaved text of a file, in the console's own database. */
  protected async file(who: Who, key: string, record?: unknown): Promise<void> {
    const a = this.app(who)
    const put = (v: unknown): Promise<unknown> => filed(a, (s) => (v === undefined ? s.delete(key) : s.put(v, key)) as IDBRequest<unknown>)
    const was = await filed(a, (s) => s.get(key)) as unknown
    await put(record)
    if (who === 'new') this.since.push({ at: this.disk.length, undo: () => put(was) })
  }
  /** The console takes up the text it stashed as it closed, and what the server has. */
  protected async openConsole(who: Who): Promise<void> {
    const a = this.app(who)
    for (const k of [...a.local.map.keys()].filter((x) => x.startsWith(STASH))) {
      const rec = JSON.parse(a.local.getItem(k)!) as { updatedAt: number }
      const cur = await filed(a, (s) => s.get(k.slice(STASH.length))) as { updatedAt: number } | undefined
      if (!cur || cur.updatedAt <= rec.updatedAt) await this.file(who, k.slice(STASH.length), rec)
      a.local.removeItem(k)
    }
    if (this.online) await this.pull(who)
  }
  /** As pull() of web/src/utils/draft-mirror.ts. */
  protected async pull(who: Who): Promise<void> {
    const { local } = this.app(who)
    const meta = this.meta(this.app(who))
    const plan = planDraftMerge(this.server, { get: (k) => local.getItem(k), ts: (k) => meta[k], keys: () => [...local.map.keys()] }, this.now)
    for (const [key, { v, ts }] of Object.entries(plan.adopt)) {
      const box = BOXES.find((b) => b.key === key)
      const before = box ? await this.shown(this.app(who), box) : []
      if (v === null) local.removeItem(key)
      else local.setItem(key, v)
      meta[key] = ts
      if (!box) continue
      this.trace.push(`  ${NAMES[who]}: the server brings ${key} = ${String(v)}`)
      await this.brought(who, box, before)
    }
    for (const [key, e] of Object.entries(plan.push)) meta[key] = e.ts
    this.server = mergeDrafts(this.server, plan.push, this.now)
    if (Object.keys(meta).length > 0) local.setItem(META, JSON.stringify(meta))
  }
  /** The server's entry took the place of what was in a box. */
  protected async brought(who: Who, box: Box, before: string[]): Promise<void> {
    const now = await this.shown(this.app(who), box)
    for (const t of this.typed.filter((x) => x.box === box.key)) {
      if (who === 'new' && now.includes(t.text)) t.inNew = true
      if (!before.includes(t.text) || now.includes(t.text)) continue
      // Dropped by the old app itself, before this one ever had it.
      if (who === 'old' && !t.inNew) t.exempt = true
      if (who !== 'new' || t.endedNew || t.endedOld || t.exempt) continue
      // A box this app's console had open before: the later writer wins there, as in any browser.
      if (this.known.has(`${box.key} ${t.text}`)) t.exempt = true
      else {
        this.wiped++
        if (!this.files().some((f) => f.includes(t.text))) throw new Error(`wiped by the server: ${t.text} of ${box.key}`)
      }
    }
    // The old app shows the files it kept beside words from elsewhere, and nothing in its store says that they were sent here (README).
    if (who === 'old' && now.length > 0) for (const t of this.typed) if (t.box === `walnut.attachments:${box.key}`) t.mayReturn = true
    // With no words beside them any more, files that were here before are no new message.
    if (who === 'old' && now.length === 0) for (const t of this.typed) if (t.box === `walnut.attachments:${box.key}` && this.typed.some((x) => x !== t && x.box === t.box && x.text === t.text && x.inNew)) t.exempt = true
  }
  /** A draft goes up as it is written; true: the server has it. */
  protected push(who: Who, key: string): boolean {
    if (!this.online || !isDraftKey(key)) return false
    const v = this.app(who).local.getItem(key)
    this.server = mergeDrafts(this.server, { [key]: { v: v !== null && hasCredential(v) ? null : v, ts: this.meta(this.app(who))[key]! } }, this.now)
    return true
  }
  async openOld(): Promise<void> { await this.openConsole('old'); this.changed = true }
  async openOther(): Promise<void> { await this.openConsole('other') }
  closeOld(): void { if (this.changed) this.saves++; this.changed = false }

  /** What they did here can be undone by a power cut. */
  protected did(who: Who, undo: () => void): void {
    if (who !== 'new') return
    this.disk.push(new Map(this.new.local.map))
    this.since.push({ at: this.disk.length - 1, undo })
  }
  protected end(who: Who, box: string, texts: string[]): Typed[] {
    const field = who === 'new' ? 'endedNew' : 'endedOld'
    const same = this.typed.filter((t) => t.box === box && texts.includes(t.text) && !t[field])
    // The same words typed in the old app too, and not seen to have come: nothing is asked of them.
    const those = same.filter((t) => t.inNew || who !== 'new')
    for (const t of same) if (!those.includes(t)) t.exempt = t.mayReturn = true
    for (const t of those) t[field] = true
    return those
  }
  /** A power cut undoes it here. What the server heard of stays sent, though the box may have it again until the console asks. */
  protected notEnded(ended: Typed[], heard: boolean): void { for (const t of ended) if (heard) t.mayReturn = true; else t.endedNew = false }
  /** In a file the other app reads: a power cut here takes these from this app only. */
  protected handed = new Set<Typed>()
  /** Everything of a list is written again when its stamp moves. */
  protected rewritten(who: Who, box: string, texts: string[]): void {
    for (const text of texts) this.typed.push({ by: who, text, box, inNew: who === 'new', endedOld: false, endedNew: false, exempt: this.typed.some((t) => t.box === box && t.text === text && t.exempt), mayReturn: false })
  }

  async type(who: Who, key: string, text: string, stash = false): Promise<void> {
    const a = this.app(who)
    const box = boxOf(key)
    this.now += 1000
    this.trace.push(`  ${NAMES[who]}: types ${text} in ${key}${stash ? ' as it closes' : ''}`)
    const before = await this.shown(a, box)
    const from = this.typed.length
    let ended: Typed[] = []
    if (box.kind === 'list') {
      const list = this.list(a, key)
      const id = key.startsWith('open-') ? 1 + Math.max(0, ...list.map((x) => x.id as number)) : text
      a.local.setItem(key, JSON.stringify([...list, { id, words: text }]))
      if (box.stamped) this.rewritten(who, key, before)
    } else {
      ended = this.end(who, key, before)
      const rec = { host: null, path: '/a.md', text, baseHash: 'x', updatedAt: this.now }
      if (box.kind === 'text') a.local.setItem(key, text)
      else if (stash) a.local.setItem(STASH + key, JSON.stringify(rec))
      else await this.file(who, key, rec)
      if (box.base) { a.local.setItem(`${key}:base`, `base of ${text}`); this.stamp(a, `${key}:base`); this.push(who, `${key}:base`) }
    }
    if (box.stamped && box.kind !== 'file') this.stamp(a, key)
    const heard = this.push(who, key)
    // The files beside a draft go with it.
    const files = `walnut.attachments:${key}`
    if (BOXES.some((b) => b.key === files)) this.rewritten(who, files, await this.shown(a, boxOf(files)))
    this.typed.push({ by: who, text, box: key, inNew: who === 'new', endedOld: false, endedNew: false, exempt: who === 'other', mayReturn: false })
    const made = this.typed.slice(from)
    this.did(who, () => { for (const t of made) if (!this.handed.has(t)) t.exempt = true; this.notEnded(ended, heard) })
    if (who === 'old') this.changed = true
    if (who === 'new') await this.note()
  }

  /** Sent, submitted, saved or cleared: the box is empty. */
  async send(who: Who, key: string): Promise<void> {
    const a = this.app(who)
    const box = boxOf(key)
    const words = await this.shown(a, box)
    if (words.length === 0) return
    this.now += 1000
    this.trace.push(`  ${NAMES[who]}: sends ${words.join(' ')} from ${key}`)
    const ended = this.end(who, key, words)
    if (box.kind === 'file') await this.file(who, key)
    else a.local.removeItem(key)
    if (box.base) { a.local.removeItem(`${key}:base`); this.stamp(a, `${key}:base`); this.push(who, `${key}:base`) }
    if (box.stamped && box.kind !== 'file') this.stamp(a, key)
    const heard = this.push(who, key)
    const files = `walnut.attachments:${key}`
    const beside = BOXES.some((b) => b.key === files) ? this.end(who, files, await this.shown(a, boxOf(files))) : []
    a.local.removeItem(files)
    this.did(who, () => { this.notEnded(ended, heard); this.notEnded(beside, false) })
    if (who === 'old') this.changed = true
    if (who === 'new') await this.note()
  }
  /** One of a list taken out of it. */
  async dropOne(who: Who, key: string): Promise<void> {
    const a = this.app(who)
    const list = this.list(a, key)
    if (list.length === 0 || boxOf(key).stamped) return
    const gone = this.pick(list)
    this.trace.push(`  ${NAMES[who]}: takes ${String(gone.words)} out of ${key}`)
    const ended = this.end(who, key, [String(gone.words)])
    const rest = list.filter((x) => x !== gone)
    if (rest.length > 0) a.local.setItem(key, JSON.stringify(rest))
    else a.local.removeItem(key)
    this.did(who, () => this.notEnded(ended, false))
    if (who === 'old') this.changed = true
    if (who === 'new') await this.note()
  }

  // ---- what must hold ----
  /** Nothing in a box was sent, cleared or typed over in this app before. */
  protected async nothingCameBack(whole: boolean): Promise<void> {
    for (const box of BOXES) {
      for (const text of await this.shown(this.new, box)) {
        if (!this.typed.some((t) => t.box === box.key && t.text === text && (!t.endedNew || t.mayReturn))) throw new Error(`back in ${box.key}: ${text}`)
        if (whole) for (const t of this.typed) if (t.box === box.key && t.text === text) t.inNew = true
        // The console drops such a note as it opens it. So it is in a file, or lost.
        if (box.base && this.new.local.getItem(`${box.key}:base`) !== `base of ${text}` && !this.files().some((f) => f.includes(text))) throw new Error(`${text} without its base`)
      }
    }
  }
  protected files(): string[] {
    const dir = otherVersions(this.dir)
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')) : []
  }
  /**
   * Every text never sent, cleared or typed over is in its box, or in a file the person was told of. Where
   * the move gave up, they were told that the old app has it still. Nothing is asked of what was sent
   * in the old app after it moved: it may be here still (README).
   */
  async nothingIsLost(): Promise<void> {
    const kept = this.toldTexts()
    for (const t of this.typed) {
      if (t.endedOld || t.endedNew || t.exempt) continue
      if ((await this.shown(this.new, boxOf(t.box))).includes(t.text) || kept.some((k) => k.includes(t.text))) continue
      if (this.gaveUp && (await this.shown(this.old, boxOf(t.box))).includes(t.text)) continue
      throw new Error(`lost: ${t.text} of ${t.box}`)
    }
  }
  protected toldTexts(): string[] { return [...this.toldFiles].map((f) => fs.readFileSync(path.join(otherVersions(this.dir), f), 'utf8')) }
  everything(): string { return JSON.stringify([...this.new.local.map]) }
}
