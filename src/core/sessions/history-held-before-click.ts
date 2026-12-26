/**
 * Has the page of a chat on another machine here before it is clicked.
 *
 * Such an open waited for its host each time, though this server often held the very rows: it had to
 * ask whether they were still the host's. Here that question is answered before the click. For the
 * few chats opened last, the read their open makes is made after each turn, and the transcript is
 * looked at once every HELD_CHECK_EVERY_MS (history.readyKeys: one stat a chat on its host, one
 * message a host). An open that finds both proofs standing (history-held-proof.ts) asks nobody.
 *
 * What is kept, and where:
 *   the list    the HELD_CHATS_DEFAULT chats a page opened last, within HELD_OPENED_WITHIN_MS, each with the name its
 *               host gave the file its page was read from and the version of each answer. On disk, as
 *               the server restarts many times a day.
 *   the rows    in the kept answers' own store and on its disk (host-history-kept.ts), under their
 *               budget: no copy is made here. The pages of the HELD_RESIDENT_CHATS opened last are not
 *               dropped for room while together they are at most HELD_RESIDENT_MAX_CHARS; the others
 *               are read back from disk at the click.
 *
 * After a restart nothing is read again as a whole: the list comes from disk, and once a host answers
 * reads its files are looked at in one message. A chat whose file is the one its page was read from
 * stands at once, its rows still on disk; only the others are fetched, from HELD_FETCH_AFTER_START_MS on.
 * A wake of this machine is as a start: every file is looked at, what changed is fetched that long after it.
 *
 * One fetch at a time with a gap between them, none while someone opens a chat on that host
 * (host-open-hold.ts), while a turn of the chat runs, or under memory pressure. Not for a fork (its
 * page joins other transcripts), a chat rewound in place, or an engine with a journal of its own.
 * Any failure leaves the chat without a proof, and its open asks its host as it always did.
 */
import path from 'node:path'
import fsp from 'node:fs/promises'
import { bus, type BusEvent } from '../event-bus.js'
import { log } from '../../logging/index.js'
import { HISTORY_CACHE_DIR } from '../../constants.js'
import { writeFileAtomic } from '../config-file-io.js'
import { memoryPressureShedding, onMemoryPressureChange } from '../memory-pressure.js'
import type { SessionRecord } from '../types.js'
import { INITIAL_HISTORY_TURNS } from '../../lib/history-turn-window.js'
import { HISTORY_READY_CAPABILITY, KEYS_BATCH, readyKeysBatch, readyKeysDeps, readyViewEligible, type ReadyKeysDeps } from '../history-ready-view.js'
import { waitForHostOpens } from '../host-open-hold.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { lastWokeAt } from '../../lib/sleep-ledger.js'
import { outsideCallerReads } from '../hosts/read-progress.js'
import type { HostHistoryRead } from '../session-channel/host-calls.js'
import { drawsHiddenParts } from './host-history-ask.js'
import { HISTORY_CHANGE_EVENTS, changesNow, historyChangeSeq, knowTurnState, knownIdle } from './host-history-inflight.js'
import { kept } from './host-history-kept.js'
import { hostsAnsweringReads, onHostAnswersReads, readGoesToHost } from './host-history-reads.js'
import { confirmHeldProof, dropHeldProof, gatherHeld, heldProofOf, setHeldProof, setHeldResident, type HeldProof, type HeldRead } from './history-held-proof.js'
import { providerHistoryOptions } from './history-copy-first.js'
import { dropAsksAhead } from './history-held-question.js'
import { openReadBounds, readOpenHistory } from './open-history-read.js'
import { readHostOf } from './session-row-owner.js'

/** The setting, in config.yaml by hand. Its type is here, not with Config: types.ts is built into every host's daemon. */
interface HeldChatsSetting { history?: { held_chats?: unknown } }
/** The chats whose pages are held, when the config says nothing (`history.held_chats`; 0: none, every open asks its host). */
export const HELD_CHATS_DEFAULT = 20
/** A chat no page opened for this long is let go. */
export const HELD_OPENED_WITHIN_MS = 3 * 24 * 60 * 60_000
/** Of them, the ones opened last whose rows stay in memory; a restart comes sooner than he opens more. */
export const HELD_RESIDENT_CHATS = 6
/** What those may hold together, of the kept answers' budget (session-history.ts); more goes by last use. */
export const HELD_RESIDENT_MAX_CHARS = 24 * 1024 * 1024
/** A page larger than this stays on disk only. */
export const HELD_RESIDENT_ONE_MAX_CHARS = 6 * 1024 * 1024
/** How often the held chats' files are looked at: twice within the time a look stands (HELD_STANDS_MS). */
export const HELD_CHECK_EVERY_MS = 45_000
/**
 * From a chat's last change to its fetch: a turn's last lines are written after its end is heard, and the
 * first-screen refresher (history-ready-refresh.ts) asks the same host for that chat's newest rows a second before.
 */
export const HELD_AFTER_CHANGE_MS = 4_000
/** No fetch before the server has run this long, but for a chat opened since: its start has work of its own. */
export const HELD_FETCH_AFTER_START_MS = 60_000
/** Between two fetches. */
export const HELD_PACE_MS = 500
/** A fetch that left no proof is tried again for the same file after this long. */
export const HELD_RETRY_AFTER_MS = 10 * 60_000
const SAVE_AFTER_MS = 5_000
const FORMAT = 1

export interface HeldDeps {
  now(): number
  getRecord(sid: string): Promise<SessionRecord | undefined | null>
  keysDeps(): Promise<ReadyKeysDeps>
  read(sid: string, record: SessionRecord): Promise<unknown>
  chats(): Promise<number>
  shedding(): boolean
  waitForOpens(host: string): Promise<void>
  file: string
  /** When this machine last woke (lib/sleep-ledger.ts). */
  wokeAt(): number | undefined
  times: { checkEvery: number; afterChange: number; afterStart: number; pace: number }
}

interface HeldChat { sid: string; host: string; openedAt: number }

const defaultDeps = (): HeldDeps => ({
  now: Date.now,
  getRecord: async (sid) => (await import('../session-tracker.js')).getSessionByClaudeId(sid),
  keysDeps: readyKeysDeps,
  // The read the web's open makes: a page's window of rows and turns.
  read: (sid, record) => readOpenHistory(sid, record, { tailed: true, turns: INITIAL_HISTORY_TURNS, background: true }),
  chats: async () => {
    const n = (await (await import('../config-manager.js')).getConfig() as HeldChatsSetting).history?.held_chats
    // Written by hand to turn it off, in any of these words.
    if (n === false || n === '0') return 0
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? Math.min(n, KEYS_BATCH) : HELD_CHATS_DEFAULT
  },
  shedding: memoryPressureShedding,
  waitForOpens: waitForHostOpens,
  wokeAt: lastWokeAt,
  file: path.join(HISTORY_CACHE_DIR, 'held', 'chats.json'),
  times: { checkEvery: HELD_CHECK_EVERY_MS, afterChange: HELD_AFTER_CHANGE_MS, afterStart: HELD_FETCH_AFTER_START_MS, pace: HELD_PACE_MS },
})

/** Runs `work` beside what started it: what fails in it is said, and is no one's failure (one while the server starts would end it). */
function beside(work: Promise<void>): void {
  work.catch((err: unknown) => { log.session.debug('work on the held chats failed', { error: err instanceof Error ? err.message : String(err) }) })
}

export class HeldBeforeClick {
  private readonly d: HeldDeps
  private readonly chats = new Map<string, HeldChat>()
  private readonly due = new Map<string, ReturnType<typeof setTimeout>>()
  /** The file a chat's last fetch left no proof of, and when: it is not tried again for the same file at each look. */
  private readonly missed = new Map<string, { fileKey: string; at: number }>()
  private queue: string[] = []
  private pumping = false
  private stopped = true
  private startedAt = 0
  private max = HELD_CHATS_DEFAULT
  private stops: Array<() => void> = []
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private saving: Promise<void> = Promise.resolve()

  constructor(deps: Partial<HeldDeps> = {}) { this.d = { ...defaultDeps(), ...deps } }

  async start(): Promise<void> {
    if (!this.stopped) return
    this.stopped = false
    this.startedAt = this.d.now()
    // Heard from the first moment: a change while the list loads is after it.
    changesNow()
    const id = 'history-held-before-click'
    bus.subscribe(id, (e: BusEvent) => {
      const sid = (e.data as { sessionId?: unknown } | null)?.sessionId
      if (typeof sid === 'string') this.changed(sid)
    }, { global: true, interest: HISTORY_CHANGE_EVENTS })
    this.stops.push(() => bus.unsubscribe(id), onHostAnswersReads((host) => {
      // A fetch its link dropped under is tried again.
      for (const c of this.chats.values()) if (c.host === host) this.missed.delete(c.sid)
      beside(this.look(host))
    }), onMemoryPressureChange(() => this.settleResident()))
    const tick = setInterval(() => { if (!homeWritesStopped()) beside(this.lookAll()) }, this.d.times.checkEvery)
    tick.unref?.()
    const quiet = setTimeout(() => { beside(this.pump()) }, this.d.times.afterStart)
    quiet.unref?.()
    this.stops.push(() => { clearInterval(tick); clearTimeout(quiet) })
    this.max = await this.d.chats().catch(() => HELD_CHATS_DEFAULT)
    if (this.max > 0) await this.load()
    else await fsp.rm(this.d.file, { force: true }).catch(() => {})
    // No start waits for a host: each says in its own time which files are the same.
    beside(this.lookAll())
  }

  /** Writes the list as it is; the rows are written by their own store at the server's stop. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    for (const stop of this.stops.splice(0)) stop()
    for (const t of this.due.values()) clearTimeout(t)
    this.due.clear()
    this.queue = []
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined; this.save() }
    await this.saving
    for (const sid of this.chats.keys()) dropHeldProof(sid)
    this.chats.clear()
    setHeldResident(new Set())
    dropAsksAhead()
  }

  /** A page opened this chat (the history route's whole read ended): its rows are in memory now, and counted. */
  async opened(record: SessionRecord & { host: string }): Promise<void> {
    if (this.stopped || this.max === 0) return
    const sid = record.claudeSessionId
    const openedAt = this.d.now()
    // A chat that could not be held takes no other's place: a fork, another engine's, one on a host that answers no reads.
    if (!this.chats.has(sid) && (!hostsAnsweringReads().includes(record.host) || !await this.eligible(record))) return
    if (this.stopped) return
    this.chats.delete(sid)
    this.chats.set(sid, { sid, host: record.host, openedAt })
    this.trim()
    this.settleResident()
    this.saveSoon()
    if (!this.standing(sid)) this.fetchAfter(sid)
  }

  /** The chat changed: what is held of it no longer stands (its proof's count says so), and is read again. */
  private changed(sid: string): void {
    if (this.stopped || !this.chats.has(sid)) return
    this.fetchAfter(sid)
  }

  private fetchAfter(sid: string): void {
    clearTimeout(this.due.get(sid))
    const t = setTimeout(() => {
      this.due.delete(sid)
      this.enqueue(sid)
      beside(this.pump())
    }, this.d.times.afterChange)
    t.unref?.()
    this.due.set(sid, t)
  }

  private enqueue(sid: string): void { if (!this.queue.includes(sid)) this.queue.push(sid) }

  private standing(sid: string): boolean {
    const p = heldProofOf(sid)
    return !!p && p.checkedAt > 0 && p.seq >= historyChangeSeq(sid, p.host)
  }

  private forget(sid: string): void {
    this.chats.delete(sid)
    this.missed.delete(sid)
    dropHeldProof(sid)
    clearTimeout(this.due.get(sid))
    this.due.delete(sid)
    this.saveSoon()
  }

  private trim(): void {
    const oldest = this.d.now() - HELD_OPENED_WITHIN_MS
    for (const c of [...this.chats.values()]) if (this.chats.size > this.max || c.openedAt < oldest) this.forget(c.sid)
  }

  /** Looks at every held chat's file, host by host; the count of chats is read again with it. */
  async lookAll(): Promise<void> {
    if (this.stopped) return
    const max = await this.d.chats().catch(() => this.max)
    if (this.stopped) return
    if (max === 0 && this.max > 0) for (const sid of [...this.chats.keys()]) this.forget(sid)
    this.max = max
    this.trim()
    this.settleResident()
    await Promise.all(hostsAnsweringReads().map((host) => this.look(host)))
  }

  /**
   * One look at the files of a host's held chats. A file still named as its page was read stands from
   * here; another is fetched again. A chat with a turn running, or that changed moments ago, is left:
   * its fetch is due after it.
   */
  private async look(host: string): Promise<void> {
    if (this.stopped || homeWritesStopped()) return
    const mine: SessionRecord[] = []
    // Of the list as it is now: an open meanwhile puts its chat at the end, to be met a second time.
    for (const c of [...this.chats.values()]) {
      if (c.host !== host || !this.chats.has(c.sid) || this.due.has(c.sid)) continue
      let record: SessionRecord | undefined | null
      // A row that could not be read now says nothing of the chat.
      try { record = await this.d.getRecord(c.sid) } catch { continue }
      if (!record || !await this.eligible(record)) { this.forget(c.sid); continue }
      await knowTurnState(c.sid)
      if (knownIdle(c.sid) && !this.due.has(c.sid)) mine.push(record)
    }
    if (mine.length === 0) return
    const seq = changesNow()
    const at = this.d.now()
    const [keys, asides] = await Promise.all([this.keysOf(host, mine), drawsHiddenParts()])
    if (!keys || this.stopped) return
    for (const r of mine) {
      const sid = r.claudeSessionId
      const now = keys[sid]
      if (now === undefined || !this.chats.has(sid)) continue
      // The host has no such file: nothing of it is held as current. What is kept of it stays with its
      // own store, which shows a chat whose file is gone, said to be old.
      if (now === null) { this.forget(sid); continue }
      const p = heldProofOf(sid)
      if (p && p.fileKey === now && p.asides === asides) { confirmHeldProof(sid, seq, at); continue }
      dropHeldProof(sid)
      const miss = this.missed.get(sid)
      if (miss?.fileKey === now && at - miss.at < HELD_RETRY_AFTER_MS) continue
      this.enqueue(sid)
    }
    this.settleResident()
    beside(this.pump())
  }

  private async eligible(record: SessionRecord): Promise<boolean> {
    const deps = await this.d.keysDeps()
    // The name its files are read by (readHostOf): none for a chat of this machine, which is never held.
    const host = readHostOf(record)
    if (!host || !readyViewEligible(record, deps.isAcpJournal(record)) || record.inPlaceRewinds?.length) return false
    // Only a chat its host reads: one read here would be parsed here, each time.
    return readGoesToHost(record.claudeSessionId, host, [providerHistoryOptions(true, openReadBounds(true))])
  }

  /** The host's name for each file now; null when it did not say (away, or without the capability). */
  private async keysOf(host: string, records: readonly SessionRecord[]): Promise<Record<string, string | null> | null> {
    const conn = (await this.d.keysDeps()).connectionFor(host)
    if (!conn || !conn.hasCapability(HISTORY_READY_CAPABILITY)) return null
    return outsideCallerReads(() => readyKeysBatch(conn, records))
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.stopped) return
    this.pumping = true
    try {
      for (;;) {
        // The ones opened since this server's start, or this machine's wake, first: his next click may be a
        // return to one of them. The others wait the quiet after it.
        const since = Math.max(this.startedAt, this.d.wokeAt() ?? 0)
        const i = this.queue.findIndex((sid) => (this.chats.get(sid)?.openedAt ?? 0) >= since)
        if (this.stopped || this.queue.length === 0 || (i < 0 && this.d.now() - since < this.d.times.afterStart)) break
        const [next] = this.queue.splice(Math.max(0, i), 1)
        try { await this.fetchOne(next!) } catch (err) {
          log.session.debug('a page to hold was not read', { sessionId: next!, error: err instanceof Error ? err.message : String(err) })
        }
        if (this.queue.length > 0) await new Promise<void>((r) => { setTimeout(r, this.d.times.pace).unref?.() })
      }
    } finally { this.pumping = false }
    // What waits for the quiet after a start or a wake is taken up by the first look after it.
  }

  /** Reads a chat's page as its open would, between two looks at its file: held only when both name the same file. */
  private async fetchOne(sid: string): Promise<void> {
    const chat = this.chats.get(sid)
    if (!chat || this.d.shedding() || homeWritesStopped()) return
    await this.d.waitForOpens(chat.host)
    const record = await this.d.getRecord(sid)
    if (this.stopped || !record || !this.chats.has(sid) || !hostsAnsweringReads().includes(chat.host)) return
    if (record.host !== chat.host || !await this.eligible(record)) { this.forget(sid); return }
    await knowTurnState(sid)
    // Its end is a change: it is fetched then.
    if (!knownIdle(sid)) return
    const seq = changesNow()
    const looked = this.d.now()
    const before = (await this.keysOf(chat.host, [record]))?.[sid]
    if (!before || this.stopped) return
    const asides = await drawsHiddenParts()
    const p = heldProofOf(sid)
    // The file its page was read from already (it was opened again, or its host came back).
    if (p?.fileKey === before && p.asides === asides) { confirmHeldProof(sid, seq, looked); return }
    this.missed.set(sid, { fileKey: before, at: looked })
    const { reads } = await outsideCallerReads(() => gatherHeld(sid, () => this.d.read(sid, record)))
    const at = this.d.now()
    const after = reads.size > 0 ? (await this.keysOf(chat.host, [record]))?.[sid] : undefined
    if (this.stopped || !this.chats.has(sid) || after !== before || asides !== await drawsHiddenParts()) return
    this.missed.delete(sid)
    setHeldProof(sid, { host: chat.host, fileKey: before, asides, reads, seq, checkedAt: at })
    this.settleResident()
    this.saveSoon()
  }

  /**
   * Which kept answers are not dropped for room: the pages of the chats opened last, within their bounds.
   * Only rows in memory, whose size is known: a page still on disk alone is named once its open loaded it.
   */
  private settleResident(): void {
    const keys = new Set<string>()
    if (!this.stopped && !this.d.shedding()) {
      let room = HELD_RESIDENT_MAX_CHARS
      for (const c of [...this.chats.values()].reverse().slice(0, HELD_RESIDENT_CHATS)) {
        const reads = [...heldProofOf(c.sid)?.reads.keys() ?? []].filter((k) => kept.has(k))
        const chars = reads.reduce((n, k) => n + (kept.peek(k)?.chars ?? 0), 0)
        if (chars > HELD_RESIDENT_ONE_MAX_CHARS || chars > room) continue
        room -= chars
        for (const k of reads) keys.add(k)
      }
    }
    setHeldResident(keys)
  }

  private saveSoon(): void {
    if (this.stopped || this.saveTimer) return
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; this.save() }, SAVE_AFTER_MS)
    this.saveTimer.unref?.()
  }

  private save(): void {
    if (homeWritesStopped()) return
    const body = JSON.stringify({ v: FORMAT, chats: [...this.chats.values()].map((c) => {
      const p = heldProofOf(c.sid)
      return { ...c, ...(p ? { proof: { fileKey: p.fileKey, asides: p.asides, reads: [...p.reads].map(([key, r]) => [key, r.member, r.version]) } } : {}) }
    }) })
    this.saving = this.saving.then(async () => {
      await fsp.mkdir(path.dirname(this.d.file), { recursive: true })
      await writeFileAtomic(this.d.file, body, 0o600)
    }).catch((err: unknown) => { log.session.debug('the list of held chats was not written', { error: err instanceof Error ? err.message : String(err) }) })
  }

  /** The list as the last run left it: its proofs stand only once this run looked at the files. */
  private async load(): Promise<void> {
    let list: unknown
    try {
      const got = JSON.parse(await fsp.readFile(this.d.file, 'utf8')) as { v?: unknown; chats?: unknown }
      list = got.v === FORMAT ? got.chats : undefined
    } catch { return }
    if (this.stopped || !Array.isArray(list)) return
    const opened = [...this.chats.values()]
    this.chats.clear()
    for (const c of list as Array<Partial<HeldChat> & { proof?: { fileKey?: unknown; asides?: unknown; reads?: unknown } }>) {
      if (typeof c?.sid !== 'string' || typeof c.host !== 'string' || typeof c.openedAt !== 'number') continue
      this.chats.set(c.sid, { sid: c.sid, host: c.host, openedAt: c.openedAt })
      const reads = readsFrom(c.sid, c.proof?.reads)
      if (typeof c.proof?.fileKey === 'string' && reads && !heldProofOf(c.sid)) {
        setHeldProof(c.sid, { host: c.host, fileKey: c.proof.fileKey, asides: c.proof.asides === true, reads, seq: -1, checkedAt: 0 } satisfies HeldProof)
      }
    }
    // Opened while the list loaded: the newest.
    for (const c of opened) { this.chats.delete(c.sid); this.chats.set(c.sid, c) }
    this.trim()
  }

  /** Tests. */
  _state(): { chats: string[]; busy: boolean } {
    return { chats: [...this.chats.keys()], busy: this.pumping || this.due.size > 0 }
  }
}

/** The reads of a saved proof; undefined for one that names no read, or a read of another chat. */
function readsFrom(sid: string, value: unknown): Map<string, HeldRead> | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const reads = new Map<string, HeldRead>()
  for (const r of value) {
    if (!Array.isArray(r) || typeof r[0] !== 'string' || typeof r[1] !== 'string' || typeof r[2] !== 'string' || !r[0].startsWith(`${sid}\u0000`)) return undefined
    reads.set(r[0], { member: r[1] as HostHistoryRead, version: r[2] })
  }
  return reads
}

let running: HeldBeforeClick | undefined

/** Starts it on this server; one runs at a time. */
export async function startHeldBeforeClick(deps: Partial<HeldDeps> = {}): Promise<HeldBeforeClick> {
  await running?.stop()
  const held = running = new HeldBeforeClick(deps)
  await held.start()
  return held
}

/** The history route: a page was given this chat's whole history. */
export function noteHeldOpened(record: SessionRecord): void {
  if (record.host) void running?.opened({ ...record, host: record.host }).catch(() => {})
}
