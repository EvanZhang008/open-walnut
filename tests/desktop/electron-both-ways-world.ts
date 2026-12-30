/**
 * The made-up Mac of electron-move-world.ts with the way back: when the Electron app closes it leaves its
 * words in a file, and the Swift app takes them in before its console opens, with the same steps
 * (desktop/electron/src/move/swift/app.ts). So a person can change the app any number of times, in either
 * direction, and end up with one set of words. What must hold is asked of both apps.
 */
import fs from 'node:fs'
import path from 'node:path'
import { IDBFactory } from 'fake-indexeddb'
import { exportFile, otherVersions, type Address } from '../../desktop/electron/src/move/file.js'
import { addressesOf, keepFile } from '../../desktop/electron/src/move/kept-file.js'
import type { Kept } from '../../desktop/electron/src/move/page.js'
import { settled, Start as AppStart } from '../../desktop/electron/src/move/start.js'
import type { Host } from '../../desktop/electron/src/move/steps.js'
import { BOXES, boxOf, Local, World, type Box, type Start, type Typed, type Who } from './electron-move-world.js'

const MARK = 'walnut.moved-in'
/** The switch that shows the histories find what is wrong without it (electron-both-ways-histories.test.ts). */
export const off = { records: false, longerRecord: false }

export class BothWays extends World {
  readonly back: string
  imports = 0
  /** The Electron app went without leaving its words: the file is an older one. */
  stale = false
  private toldBack = new Set<string>()
  private knownOld = new Set<string>()
  constructor(home: string, pick: <T>(from: readonly T[]) => T) {
    super(path.join(home, 'moved-in'), pick)
    this.back = path.join(home, 'words-back')
    this.old = { local: new Local((longer) => this.pageStep(longer)), idb: new IDBFactory() }
    this.old.local.setItem('open-walnut-theme', 'dark')
  }

  protected override host(): Host { return { ...super.host(), other: off.records ? null : this.back, own: exportFile(this.back), rebooted: (setAside) => setAside < this.cut } }
  /** When the last power cut was, if no file was written since. */
  private cut = 0
  override async powerCut(back: number): Promise<void> {
    this.cut = Date.now() + 1
    await super.powerCut(back)
    // Sent, and the power went before a file said so: what has no time of its own may come back once (README, accepted).
    for (const t of this.typed) if (t.endedNew && !this.gone.has(t) && !(boxOf(t.box).stamped && boxOf(t.box).kind === 'text')) t.mayReturn = true
  }
  private backHost(): Host {
    return { ...super.host(this.old), dir: this.back, own: null, rebooted: () => false, other: off.records ? null : this.dir, from: 'chromium', store: null, sign: () => null, exportStore: () => Promise.reject(new Error('no store')) }
  }

  /** The Electron app closes, and leaves its words in the file. `at`: the process ends at that step of it. */
  async closeNew(at?: number): Promise<void> {
    this.trace.push(`  the new app closes${at ? `, killed at step ${at}` : ''}`)
    Object.assign(this, { steps: 0, how: at ? { fault: 'crash', at } : {}, dead: false, stopped: false, page: null })
    try {
      await this.keep(false)
      this.stale = false
    } catch (err) { if (!this.dead) throw err; this.stale = true }
    this.how = {}
    this.dead = false
  }
  /** As the Electron app leaves its words (keep-words.ts): only where something changed. */
  private async keep(calm: boolean): Promise<void> {
    const ask = (_origin: string, last: Address): Promise<Kept | null> => (this.load(this.new).walnutMove.keep as (last: Address, calm: boolean) => Promise<Kept | null>)(off.longerRecord && last.words === undefined ? addressesOf(exportFile(this.back))[_origin] ?? {} : last, calm)
    const wrote = await keepFile({ userData: path.dirname(this.back), here: 'http://localhost:3456', calm, left: new Set(), ask })
    if (wrote.wrote) this.cut = 0
    if (wrote.unread[0]) throw wrote.unread[0][1]
    // It is known outside from now on that these were sent: a power cut here does not take that back.
    for (const t of this.typed) if (t.endedNew) this.gone.add(t); else if (t.by === 'new') this.handed.add(t)
  }
  /** By itself, while the person works in it. */
  async keepByItself(): Promise<void> { this.trace.push('  the new app keeps its words'); await this.keep(true) }
  private gone = new Set<Typed>()
  /** Ended in the browser on another device: here once the server says so, and not before. */
  private elsewhere = new Set<Typed>()
  protected override end(who: Who, box: string, texts: string[]): Typed[] {
    const ended = super.end(who, box, texts)
    if (who === 'other') for (const t of ended) this.elsewhere.add(t)
    // Not one start could look at the file from before the power cut yet: the next one takes this for lost, once.
    if (who === 'new' && fs.existsSync(path.join(this.dir, 'own-before-start.jsonl'))) for (const t of ended) t.mayReturn = true
    return ended
  }
  /** Files that were sent or taken out before, and lay there still as newer words came beside them: they were not lost with those. */
  protected override rewritten(who: Who, box: string, texts: string[]): void {
    const were = this.typed.filter((t) => t.box === box && (t.endedOld || t.endedNew)).map((t) => t.text)
    const from = this.typed.length
    super.rewritten(who, box, texts)
    for (const t of this.typed.slice(from)) if (were.includes(t.text)) t.exempt = true
  }
  protected override notEnded(ended: Typed[], heard: boolean): void { for (const t of ended) super.notEnded([t], heard || this.gone.has(t)) }

  /** The Swift app opens: what the other one left comes in first. `quit` is its deadline here, after which the console opens all the same. */
  override async openOld(how: Start = {}): Promise<boolean> {
    this.trace.push(`  the Swift app takes words in ${JSON.stringify(how)}`)
    Object.assign(this, { steps: 0, how, dead: false, stopped: false, page: null })
    this.now += 1000
    let notice = null
    // The file as it was before it was read (WordsBackDecisions.swift).
    const signed = this.sign()
    if (fs.existsSync(this.back) && !(this.taken === signed && settled(this.back))) {
      this.imports++
      const start = new AppStart(this.backHost())
      notice = await start.run(new Promise<never>(() => {}), () => false)
      this.page = null
      if (!this.dead && start.holds) notice = await start.beforeConsole(3456, async () => (how.server || !this.online ? null : structuredClone(this.server)))
      if (this.dead) { this.dead = false; this.how = {}; this.changed = true; this.closeOld(); return false }
      if (settled(this.back)) this.taken = signed
    }
    const clean = !how.fault && !this.stale
    this.how = {}
    await super.openOld()
    await this.check('old', clean)
    this.knownOld = await this.boxesOf('old')
    const files = this.filesOf(this.back)
    const fresh = files.filter((f) => !this.toldBack.has(f))
    const words = notice ? `${notice.message}\n${notice.detail}` : ''
    const said = [...words.matchAll(/(\d+) unsent drafts? w/g)].reduce((n, m) => n + Number(m[1]), 0)
    if (fresh.length !== said) throw new Error(`${fresh.length} new files of the Swift app, and not said: ${words}`)
    if (notice) this.trace.push(`    told: ${notice.kind}, ${notice.message}`)
    if (/could not be moved\./.test(words)) this.gaveUp = true
    if (notice?.seen && !how.unseen) {
      for (const f of files) this.toldBack.add(f)
      notice.seen()
      if (settled(this.back)) this.taken = signed
    }
    return true
  }
  /** As the app has it: the file it is done with (desktop/WordsBackDecisions.swift). */
  private taken = ''
  private sign(): string { return fs.existsSync(exportFile(this.back)) ? fs.readFileSync(exportFile(this.back), 'latin1').slice(0, 120) : '' }

  override async start(how: Start = {}): Promise<boolean> {
    // Until the Swift app took something in, nothing says that its store is the one it was: what a start here wrote, and did not
    // live to record, may come back once (README).
    if (how.fault && this.old.local.getItem(MARK) === null) for (const t of this.typed) if (!(boxOf(t.box).stamped && boxOf(t.box).kind === 'text')) t.mayReturn = true
    const open = await super.start(how)
    // Not where no console opened: it is the console that takes a file's text out of its stash.
    if (open || (how.unseen && !this.dead && !this.stopped && how.server !== 'away')) await this.check('new', !how.fault && !how.exporter)
    return open
  }

  private filesOf(dir: string): string[] { return fs.existsSync(otherVersions(dir)) ? fs.readdirSync(otherVersions(dir)).filter((f) => f.endsWith('.txt')) : [] }
  protected override files(): string[] { return [...super.files(), ...this.filesOf(this.back).map((f) => fs.readFileSync(path.join(otherVersions(this.back), f), 'utf8'))] }
  private async boxesOf(who: Who): Promise<Set<string>> {
    const all = new Set<string>()
    for (const b of BOXES) for (const t of await this.shown(this.app(who), b)) all.add(`${b.key} ${t}`)
    return all
  }

  /** What the console of the Swift app drops for the server's entry: later words won there, or a file has them. */
  protected override async brought(who: Who, box: Box, before: string[]): Promise<void> {
    await super.brought(who, box, before)
    // Files beside words from elsewhere may be part of a new message: either app keeps them, also when the other let them go (README).
    if (who === 'new' && (await this.shown(this.new, box)).length > 0) for (const t of this.typed) if (t.box === `walnut.attachments:${box.key}`) t.mayReturn = true
    if (who !== 'old') return
    const now = await this.shown(this.old, box)
    for (const t of this.typed) {
      if (t.box !== box.key || !before.includes(t.text) || now.includes(t.text) || t.endedNew || t.endedOld || t.exempt) continue
      // Its own console had them open: the later writer wins there, as in any browser.
      if (this.knownOld.has(`${box.key} ${t.text}`) || this.typed.some((x) => x.by === 'old' && x.box === t.box && x.text === t.text)) t.exempt = true
      // The time was up in the middle of it: they are still in the file, and the next start brings them (nothingIsLost asks for them at the end).
      else if (!settled(this.back) && fs.readFileSync(exportFile(this.back), 'latin1').includes(t.text)) continue
      else if (!this.files().some((f) => f.includes(t.text))) throw new Error(`wiped by the server in the Swift app: ${t.text} of ${box.key}`)
    }
  }

  /** Nothing sent, cleared or typed over in this app is in a box of it, and nothing that was in the other one, once this one heard of that. */
  private async check(who: 'old' | 'new', clean: boolean): Promise<void> {
    // Where the move gave up and said so, this app hears again once the other one's store changes.
    const heard = clean && !this.gaveUp && this.app(who === 'old' ? 'new' : 'old').local.getItem(MARK) !== null
    for (const box of BOXES) {
      // Files beside words may be part of a new message, whatever went over there (README).
      const beside = box.key.startsWith('walnut.attachments:') && !!this.app(who).local.getItem(box.key.slice('walnut.attachments:'.length))
      for (const text of await this.shown(this.app(who), box)) {
        const those = this.typed.filter((t) => t.box === box.key && t.text === text)
        if (those.some((t) => t.mayReturn || t.exempt || this.elsewhere.has(t))) continue
        const [here, there] = who === 'old' ? ['endedOld', 'endedNew'] as const : ['endedNew', 'endedOld'] as const
        if (!beside && !those.some((t) => !t[here])) throw new Error(`back in ${box.key} of the ${who} app: ${text}`)
        if (heard && !beside && !those.some((t) => !t[there])) throw new Error(`still in ${box.key} of the ${who} app, though it went in the other: ${text}`)
      }
    }
  }

  /** Every text never sent, cleared or typed over is in its box in both apps, or in a file the person was told of. */
  override async nothingIsLost(): Promise<void> {
    await super.nothingIsLost()
    const kept = this.toldTexts()
    for (const t of this.typed) {
      if (t.endedOld || t.endedNew || t.exempt || this.gaveUp) continue
      if (!(await this.shown(this.old, boxOf(t.box))).includes(t.text) && !kept.some((k) => k.includes(t.text))) throw new Error(`not in the Swift app: ${t.text} of ${t.box}`)
    }
  }
  protected override toldTexts(): string[] { return [...super.toldTexts(), ...[...this.toldBack].map((f) => fs.readFileSync(path.join(otherVersions(this.back), f), 'utf8'))] }
  /** What is in each box of both apps, with its time, for a trace. */
  async stores(): Promise<string> {
    const one = async (a: 'old' | 'new'): Promise<string> => {
      const app = this.app(a)
      const at = this.meta(app)
      const out: string[] = []
      // A look must not make the database it looks into.
      const files = (await app.idb.databases()).length > 0
      for (const b of BOXES) for (const t of [b.kind === 'file' && !files ? '' : (await this.shown(app, b)).join(' ')]) if (t || at[b.key]) out.push(`${b.key}=${t.replace(/<words (\d+)>( \?token=made-up-1)?/g, '$1')}@${at[b.key] === undefined ? '' : at[b.key]! % 1_000_000}`)
      return `${a}{${out.join(' ')}}`
    }
    return `${await one('old')} ${await one('new')} ${JSON.stringify(Object.fromEntries(Object.entries(this.server).map(([k, e]) => [k, [e.v, e.ts % 1_000_000]])))}`
  }
  bothStores(): string { return JSON.stringify([[...this.new.local.map], [...this.old.local.map]]) }
}

/** One history. `numbers` gives the same ones for the same seed. */
export async function bothWaysHistory(w: BothWays, random: () => number): Promise<void> {
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!
  const chance = (p: number): boolean => random() < p
  const boxes = [pick(BOXES), pick(BOXES), pick(BOXES)]
  if (chance(0.3)) boxes.splice(0, 2, BOXES[0]!, boxOf(`walnut.attachments:${BOXES[0]!.key}`))
  let n = 0
  const acts = async (who: Who): Promise<void> => {
    const mine = who === 'other' ? boxes.filter((b) => b.key.startsWith('draft:') && b.kind === 'text') : boxes
    for (let i = mine.length && Math.floor(random() * 4); i > 0; i--) {
      const box = pick(mine)
      const p = random()
      if (p < 0.35) await w.send(who, box.key)
      else if (p < 0.45 && box.kind === 'list') await w.dropOne(who, box.key)
      else await w.type(who, box.key, `<words ${++n}>${chance(0.2) ? ' ?token=made-up-1' : ''}`, who === 'old' && i === 1 && box.kind === 'file' && chance(0.5))
    }
  }
  const fault = (): Pick<Start, 'fault' | 'at'> => (chance(0.4) ? { fault: pick(['crash', 'crash', 'page', 'quit', 'full'] as const), at: 1 + Math.floor(random() * 55) } : {})
  for (let i = 3 + Math.floor(random() * 7); i > 0; i--) {
    if (chance(0.7)) {
      w.online = chance(0.75)
      if (await w.openOld({ ...fault(), unseen: chance(0.1), server: chance(0.1) ? 'no answer' : undefined })) { await acts('old'); w.closeOld() }
    }
    if (chance(0.2)) { w.online = true; await w.openOther(); await acts('other') }
    if (!chance(0.7)) continue
    const how: Start = { ...fault(), exporter: chance(0.1) ? pick(['old app open', 'failed'] as const) : undefined, unseen: chance(0.1), server: chance(0.2) ? pick(['away', 'no answer', 'no drafts'] as const) : undefined }
    const open = await w.start(how)
    if (open) { await acts('new'); if (chance(0.3)) { await w.keepByItself(); await acts('new') } await w.closeNew(chance(0.15) ? 1 + Math.floor(random() * 3) : undefined) }
    if (chance(0.15)) await w.powerCut(Math.floor(random() * 14))
  }
  // All goes well from here on.
  w.online = true
  for (let i = 0; i < 4; i++) { await w.start(); await w.closeNew(); await w.openOld(); w.closeOld() }
  await w.nothingIsLost()
  const before = [w.bothStores(), w.imports]
  await w.openOld()
  w.closeOld()
  const after = [w.bothStores(), w.imports]
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('a start with nothing to take in did something')
}
