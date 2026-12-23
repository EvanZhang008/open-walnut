/**
 * Several sessions of one machine stopped on the same error: ONE fault, told once, fixed once.
 *
 * 2026-12-22, 07:49 to 16:28 UTC: the Mac's settings moved to a model its Claude Code was too old for.
 * 32 sessions answered every message with the same 400, the lead among them, so nobody could write to
 * the user, and nothing did for nine hours. The health monitor rang after a few minutes and opened three
 * fix tasks, each on that same machine and model, where each stopped on its first turn.
 *
 *   a turn ends on an error ──► look at every session that stands on one (the records, never a count kept here)
 *        │
 *        ├─ 3 sessions of one machine, one error (machine-stop-model.ts), told at once when only a person
 *        │  or a fix ends it, after 15 minutes when it may pass by itself
 *        ▼
 *   one fix task (fix_tasks: start), on a machine and model family that ended a turn cleanly lately,
 *   never the ones that stopped; moved to the next such place when it stops the same way (3 at most)
 *        │
 *        ▼
 *   one letter: the machine, since when, how many, what to do, who works on it
 *        │
 *        ▼
 *   no session stands on it any more, or that machine and family ended a turn cleanly since: letter archived
 *
 * While a fault is open the health monitor opens no investigation of its own (its log alarms ring about
 * the same thing), and any other fix task starts where turns work (`fixPlace`).
 *
 * The open faults live in WALNUT_HOME/local (never synced), written before the letter goes out with the op
 * key the store dedupes on. Leader only: it holds every session's record.
 */
import { loopFailed, watchLoop, type WatchLoop } from '../watch-guard/loops.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import { readJsonFile, writeJsonFile } from '../../utils/fs.js'
import { bus, EventNames, type BusEvent } from '../event-bus.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { letterOpKey } from '../human-inbox/walnut-letters/kind.js'
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js'
import { MACHINE_STOPPED, MACHINE_STOPPED_DONE, MACHINE_STOPPED_JOINED_OVER } from '../human-inbox/walnut-letters/machine-stopped.js'
import { hostWords } from '../own-machine.js'
import type { SessionRecord } from '../types.js'
import {
  engineKey, failedAtOf, FORM_WINDOW_MS, graceOf, modelKey, nextModelOf, pickFixPlace, PROVEN_FOR_MS, ranModelOf, ranSince, SESSIONS_FOR_A_MACHINE, sessionErrorStop, stopSignature, switchedModel,
  type CleanRun, type FixPlace, type SessionErrorStop, type StopCause,
} from './machine-stop-model.js'
import { isInfraSessionError } from '../session-error-kind.js'
import { cliHostOf } from './session-row-owner.js'
import { turnCutShort } from './delivery-turns.js'
import { modelFamilyOf, type ModelRow } from './safeguard-stop.js'
import { readCliVersionRefusal } from '../hosts/claude-cli-outdated.js'

export { sessionErrorStop, type SessionErrorStop } from './machine-stop-model.js'

export const OWN_HOST = '__local__'
/** A look after an error, so a burst is one look. */
export const LOOK_DELAY_MS = 3_000
export const TICK_MS = 60_000
/** Nobody stands on it for this long: over (a message being tried again leaves the error for a moment). */
export const CLOSE_AFTER_MS = 2 * 60_000
/** The same error on the same machine again this soon after a letter about it sends no second one. */
export const TELL_AGAIN_MS = 6 * 60 * 60_000
/** A fault that came back is a flap only this long: standing longer, it is told and worked on like a new one. */
export const RETURN_TOLD_AFTER_MS = 15 * 60_000
/** Places a fix task is started on before Walnut leaves it to the user. */
export const MAX_FIX_PLACES = 3

export interface StuckRequest { id: string; fromTaskId?: string; toTaskId: string; title?: string }

export interface MachineStop {
  /** `<host>|<signature>` */
  key: string
  host: string
  cause: StopCause
  reason: string
  /** Epoch ms of the first session's stop. */
  since: number
  /** How many stood on it when it opened, and the most seen since. */
  sessions: number
  families: string[]
  openedAt: number
  opKey: string
  letterId?: string
  /** A letter about the same went out within TELL_AGAIN_MS: this one says nothing until it lasts RETURN_TOLD_AFTER_MS. */
  quiet?: true
  /** Sessions a request named (reportChain): they stand on it while they stand on an error, whatever the error. */
  named?: string[]
  fixTaskId?: string
  place?: FixPlace
  tried: FixPlace[]
  /** Requests between tasks that no working session could take (reportChainStopped). */
  requests: StuckRequest[]
  emptySince?: number
}

/** The last fix task of a fault, by its key: a fault that comes back goes on in it while it is open. */
interface LastFix { taskId: string; place: FixPlace; at: number }
interface StateFile { version: 1; stops: MachineStop[]; told: Record<string, number>; clean: CleanRun[]; fixes?: Record<string, LastFix> }

export interface MachineStopDeps {
  now: () => number
  /** Every session whose record reads error. */
  errorSessions: () => Promise<SessionRecord[]>
  getSession: (sid: string) => Promise<SessionRecord | null>
  /** Its error is the session's own (its usage limit, a refused conversation, a full context). */
  ownError: (rec: SessionRecord) => Promise<boolean>
  taskSessions: (taskId: string) => Promise<SessionRecord[]>
  connected: () => Promise<string[]>
  menus: () => Promise<Record<string, ModelRow[]>>
  fixMode: () => Promise<'off' | 'record' | 'start'>
  openFixTask: (input: { title: string; brief: string; place: FixPlace }) => Promise<string>
  /** Put the fault that came back to its fix task; false when that one is closed. */
  tellFixTask: (taskId: string, text: string) => Promise<boolean>
  /** The fix task that stopped the same way is closed: another one took over (a task has one session, on one machine). */
  closeFixTask: (taskId: string, why: string) => Promise<void>
  send: (letter: { subject: string; markdown: string; opKey: string }) => Promise<string>
  archive: (ref: { letterId?: string; opKey: string }) => Promise<void>
  language: () => Promise<LetterLang>
  statePath: string
}

const familyOf = (rec: SessionRecord): string | null => modelFamilyOf(ranModelOf(rec))
/** How long an open fault keeps the health monitor from opening investigations of its own. */
export const HOLDS_INVESTIGATIONS_MS = 6 * 60 * 60_000
const message = (err: unknown): string => err instanceof Error ? err.message : String(err)

interface Standing { rec: SessionRecord; stop: SessionErrorStop; at: number }

export class MachineStops {
  private stops: MachineStop[] = []
  private told: Record<string, number> = {}
  private fixes: Record<string, LastFix> = {}
  private clean: CleanRun[] = []
  private chain: Promise<unknown> = Promise.resolve()
  private soon: ReturnType<typeof setTimeout> | null = null
  private tick: ReturnType<typeof setInterval> | null = null
  private beat: WatchLoop | null = null
  private readonly loaded: Promise<void>
  private dirty = false

  constructor(private readonly deps: MachineStopDeps) { this.loaded = this.load() }

  private async load(): Promise<void> {
    const raw = await readJsonFile<Partial<StateFile> | null>(this.deps.statePath, null).catch(() => null)
    this.stops = Array.isArray(raw?.stops) ? raw.stops.filter((s) => typeof s?.key === 'string' && typeof s.opKey === 'string') : []
    this.told = raw?.told && typeof raw.told === 'object' ? raw.told : {}
    this.clean = Array.isArray(raw?.clean) ? raw.clean : []
    this.fixes = raw?.fixes && typeof raw.fixes === 'object' ? raw.fixes : {}
  }

  private async save(): Promise<void> {
    this.dirty = false
    const now = this.deps.now()
    this.clean = this.clean.filter((c) => now - c.at < PROVEN_FOR_MS)
    for (const [k, at] of Object.entries(this.told)) if (now - at >= TELL_AGAIN_MS) delete this.told[k]
    for (const [k, f] of Object.entries(this.fixes)) if (now - f.at >= PROVEN_FOR_MS && !this.stops.some((s) => s.key === k)) delete this.fixes[k]
    if (!this.stops.length && !this.clean.length && !Object.keys(this.told).length && !Object.keys(this.fixes).length) { await fs.rm(this.deps.statePath, { force: true }); return }
    await writeJsonFile(this.deps.statePath, { version: 1, stops: this.stops, told: this.told, clean: this.clean, fixes: this.fixes } satisfies StateFile)
  }

  start(): void {
    this.beat = watchLoop('machine-stop', TICK_MS)
    this.tick = setInterval(() => { if (homeWritesStopped()) return; this.beat?.tick(() => this.look()) }, TICK_MS)
    this.tick.unref?.()
  }

  stop(): void {
    if (this.soon) clearTimeout(this.soon)
    if (this.tick) clearInterval(this.tick)
    this.soon = this.tick = null
    this.beat?.stop()
  }

  handleEvent = (event: BusEvent): void => {
    if (event.name !== EventNames.SESSION_RESULT && event.name !== EventNames.SESSION_ERROR) return
    const d = event.data as { sessionId?: string; isError?: boolean; interrupted?: boolean; model?: string; stopReason?: string }
    if (!d.sessionId || d.interrupted || turnCutShort(d)) return
    if (event.name === EventNames.SESSION_RESULT && !d.isError) { void this.noteClean(d.sessionId, d.model, event.timestamp); return }
    this.soon ??= setTimeout(() => { this.soon = null; void this.look() }, LOOK_DELAY_MS)
    this.soon.unref?.()
  }

  /** A turn ended cleanly: its machine runs its model's family. */
  async noteClean(sid: string, model?: string, ranAt?: number): Promise<void> {
    try {
      await this.loaded
      const rec = await this.deps.getSession(sid)
      const ran = rec ? modelKey(model ?? ranModelOf(rec)) : undefined
      const family = modelFamilyOf(ran)
      const engine = rec ? engineKey(rec) : undefined
      // A model of no known family still tells of its own engine.
      if (!rec || !ran || (!family && !engine)) return
      const host = cliHostOf(rec)
      // When it ran, not when it was heard: a host's turn told late says nothing about the failures since.
      const at = Math.min(ranAt ?? this.deps.now(), this.deps.now())
      const known = this.clean.find((c) => c.host === host && c.model === ran && c.engine === engine)
      if (known) known.at = Math.max(known.at, at)
      else this.clean.push({ host, model: ran, family: family ?? '', at, ...(engine ? { engine } : {}) })
      this.dirty = true
    } catch (err) {
      log.session.debug('machine stop: a clean turn was not noted', { sessionId: sid, error: message(err) })
    }
  }

  /** The open faults of a machine. */
  async openOn(host: string): Promise<MachineStop[]> {
    await this.loaded
    return this.stops.filter((s) => s.host === host)
  }

  /**
   * The open fault this session's turns meet, or null: one that enough sessions of its machine share
   * (never one a single request opened, reportChain). A session on an error meets it when that error is
   * the fault's; any other, or one given another model since, when the very model its next turn runs
   * stands on it (every model, for an endpoint) and ended no turn cleanly there since the latest failure.
   * Only sessions of its own engine speak for it: another engine has its own endpoint and its own CLI.
   */
  async faultFor(rec: SessionRecord): Promise<MachineStop | null> {
    await this.loaded
    const host = cliHostOf(rec)
    const open = this.stops.filter((s) => s.host === host && s.sessions >= SESSIONS_FOR_A_MACHINE)
    if (!open.length) return null
    const keyOf = async (r: SessionRecord): Promise<{ key: string; at: number } | null> => {
      const one = await this.standing(r)
      const sig = one && stopSignature(one.stop, await this.deps.ownError(r))
      return one && sig ? { key: `${one.stop.host}|${sig}`, at: failedAtOf(r, one.stop) } : null
    }
    if (rec.process_status === 'error' && !switchedModel(rec)) {
      const own = await keyOf(rec)
      return own ? open.find((s) => s.key === own.key) ?? null : null
    }
    const model = modelKey(nextModelOf(rec))
    const engine = engineKey(rec)
    for (const s of open) {
      let latest = 0
      let mine = false
      for (const r of await this.deps.errorSessions()) {
        if (cliHostOf(r) !== host || engineKey(r) !== engine) continue
        const k = await keyOf(r)
        if (k?.key !== s.key) continue
        latest = Math.max(latest, k.at)
        if (s.cause === 'endpoint' || (model && modelKey(ranModelOf(r)) === model)) mine = true
      }
      if (latest && mine && !ranSince(this.clean, rec, nextModelOf(rec), latest)) return s
    }
    return null
  }

  /** The model its next turn runs ended a turn cleanly on its machine after `at`: what failed there by then is over. */
  async ranThereSince(rec: SessionRecord, at: number): Promise<boolean> {
    await this.loaded
    return ranSince(this.clean, rec, nextModelOf(rec), at)
  }

  /** Its error is the session's own (its conversation, its limit): nothing its machine runs since ends it. */
  async ownStop(rec: SessionRecord, stop: Pick<SessionErrorStop, 'reason' | 'cause'>): Promise<boolean> {
    return stopSignature(stop, await this.deps.ownError(rec)) === null
  }

  /** The fault that speaks for this machine's log alarms now. Not for good: one nobody ends within hours no longer does. */
  async holdsInvestigations(): Promise<MachineStop | null> {
    return (await this.openOn(OWN_HOST)).find((s) => this.deps.now() - s.openedAt < HOLDS_INVESTIGATIONS_MS) ?? null
  }

  /** Its state holds this letter (walnut-letters/alert-held.ts). Waits on the load only, never on a look. */
  async holdsLetter(ref: { id: string; op?: string }): Promise<boolean> {
    await this.loaded
    return this.stops.some((s) => s.letterId === ref.id || (!!ref.op && s.opKey === ref.op))
  }

  /**
   * Where a new fix task runs: undefined = its default place (no fault here, or one so old that no other
   * place turning up must not keep a disk alarm without its task), null = nowhere is known to work.
   */
  async fixPlace(tried: readonly FixPlace[] = []): Promise<FixPlace | null | undefined> {
    await this.loaded
    const here = this.stops.filter((s) => s.host === OWN_HOST)
    if (!here.length) return undefined
    return await this.place(tried) ?? (here.every((s) => this.deps.now() - s.openedAt >= HOLDS_INVESTIGATIONS_MS) ? undefined : null)
  }

  private async place(tried: readonly FixPlace[]): Promise<FixPlace | null> {
    const [connected, menus] = await Promise.all([this.deps.connected(), this.deps.menus()])
    const refused = this.stops.filter((s) => s.host === OWN_HOST).map((s) => readCliVersionRefusal(s.reason)?.have).find(Boolean)
    return pickFixPlace({
      own: OWN_HOST, now: this.deps.now(), clean: this.clean, tried, connected, menus,
      stopped: this.stops.map((s) => ({ host: s.host, families: s.families, all: s.cause === 'endpoint' })),
      ...(refused ? { installed: refused } : {}),
    })
  }

  look(): Promise<void> { return this.serial(() => this.lookNow(), undefined) }

  private serial<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    const next = this.chain.then(() => this.loaded).then(fn).catch((err: unknown) => {
      loopFailed('machine-stop', err)
      log.session.warn('machine stop: a check failed', { error: message(err) })
      return fallback
    })
    this.chain = next
    return next
  }

  private async lookNow(): Promise<void> {
    // A switch of the leader began (lib/leader-clocks.ts): the next leader's look tells and files.
    if (homeWritesStopped()) return
    const now = this.deps.now()
    const groups = new Map<string, Standing[]>()
    /** Faults whose sessions all wait for nothing any more: their model runs there again. */
    const over = new Set<string>()
    for (const rec of await this.deps.errorSessions()) {
      const stop = sessionErrorStop(rec)
      const sig = stop && stopSignature(stop, await this.deps.ownError(rec))
      // A message is being written to it: whether it still stands on that error is about to show, and what
      // told its own errors apart (its usage limit) is cleared with the text.
      if (!stop || !sig || stop.starting) continue
      if (ranSince(this.clean, rec, ranModelOf(rec), failedAtOf(rec, stop))) { over.add(`${stop.host}|${sig}`); continue }
      const key = `${stop.host}|${sig}`
      groups.set(key, [...(groups.get(key) ?? []), { rec, stop, at: Date.parse(stop.since) || 0 }])
    }
    for (const s of this.stops) {
      const has = groups.get(s.key) ?? []
      for (const sid of s.named ?? []) {
        if (has.some((x) => x.rec.claudeSessionId === sid)) continue
        const one = await this.standing(await this.deps.getSession(sid))
        if (one) groups.set(s.key, [...(groups.get(s.key) ?? []), one])
      }
    }
    for (const s of [...this.stops]) await this.follow(s, groups.get(s.key) ?? [], over.has(s.key), now)
    for (const [key, all] of groups) {
      if (this.stops.some((s) => s.key === key)) continue
      const group = together(all, now)
      if (!group || now - group[0]!.at < graceOf(group[0]!.stop)) continue
      await this.open(key, group, now)
    }
    if (this.dirty) await this.save()
  }

  /**
   * This session stands on an error. A machine's error is over once its model ran there since; an error
   * of the session's own (a full context, a refusal) is not answered by another session's turn.
   */
  private async standing(rec: SessionRecord | null): Promise<Standing | null> {
    const stop = sessionErrorStop(rec)
    if (!rec || !stop) return null
    const machines = stopSignature(stop, await this.deps.ownError(rec)) !== null
    if (machines && ranSince(this.clean, rec, ranModelOf(rec), failedAtOf(rec, stop))) return null
    return { rec, stop, at: Date.parse(stop.since) || 0 }
  }

  private async follow(s: MachineStop, standing: Standing[], ran: boolean, now: number): Promise<void> {
    s.sessions = Math.max(s.sessions, standing.length)
    for (const { rec } of standing) { const f = familyOf(rec); if (f && !s.families.includes(f)) s.families.push(f) }
    const works = !standing.length && ran
    if (standing.length) delete s.emptySince
    else s.emptySince ??= now
    if (works || (s.emptySince !== undefined && now - s.emptySince >= CLOSE_AFTER_MS)) { await this.close(s, works ? 'a turn ran there again' : 'no session stands on it'); return }
    this.dirty = true
    if (s.quiet && standing.length && now - s.openedAt >= RETURN_TOLD_AFTER_MS) { delete s.quiet; await this.openFix(s) }
    // A place may work only later (another machine connected, a model ran again).
    if (!s.fixTaskId && !s.tried.length) await this.openFix(s, false)
    else await this.moveFix(s)
    // A send that failed goes again under the same op key.
    if (!s.letterId && !s.quiet) await this.tell(s)
  }

  private async open(key: string, group: Standing[], now: number, request?: StuckRequest): Promise<MachineStop> {
    const flaps = !request && this.told[key] !== undefined && now - this.told[key]! < TELL_AGAIN_MS
    const first = group[0]!
    const s: MachineStop = {
      key, host: first.stop.host, cause: first.stop.cause, reason: first.stop.reason.slice(0, 400), since: first.at || now,
      sessions: group.length, families: [...new Set(group.flatMap(({ rec }) => familyOf(rec) ?? []))], openedAt: now,
      opKey: letterOpKey(MACHINE_STOPPED.id, `${now.toString(36)}-${this.stops.length}`), tried: [], requests: request ? [request] : [],
      ...(request ? { named: group.map((g) => g.rec.claudeSessionId) } : {}), ...(flaps ? { quiet: true as const } : {}),
    }
    this.stops.push(s)
    await this.save()
    log.session.warn('machine stop: sessions of one machine stand on the same error', {
      host: s.host, cause: s.cause, sessions: s.sessions, since: new Date(s.since).toISOString(), families: s.families, error: s.reason.slice(0, 200),
    })
    await this.openFix(s)
    if (!s.quiet) await this.tell(s)
    return s
  }

  /** One task works on it, started where turns still end cleanly. */
  private async openFix(s: MachineStop, say = true): Promise<void> {
    // The same fault back within hours has had its task (`quiet`): never one more each time it flaps.
    if (s.fixTaskId || s.quiet || (await this.deps.fixMode()) !== 'start') return
    if (!s.tried.length && await this.goOnInLast(s)) return
    const place = await this.place(s.tried)
    if (!place) { if (say) log.session.warn('machine stop: no machine and model is known to work, so no fix task was started', { host: s.host }); return }
    s.place = place
    s.tried.push(place)
    try {
      s.fixTaskId = await this.deps.openFixTask({ title: `Fix: sessions on ${hostWords(s.host)} stop on one error`, brief: fixBrief(s), place })
      this.fixes[s.key] = { taskId: s.fixTaskId, place, at: this.deps.now() }
      log.session.info('machine stop: fix task started where turns work', { taskId: s.fixTaskId, ...place })
    } catch (err) {
      delete s.place
      log.session.warn('machine stop: the fix task could not be started', { host: s.host, error: message(err) })
    }
    await this.save()
  }

  /** The fault's last fix task takes it again while it is open and its place still works; true = no new one now. */
  private async goOnInLast(s: MachineStop): Promise<boolean> {
    const last = this.fixes[s.key]
    if (!last) return false
    const family = modelFamilyOf(modelKey(last.place.model))
    if (this.stops.some((x) => x.host === last.place.host && (x.cause === 'endpoint' || !family || x.families.includes(family)))) return false
    try {
      if (!(await this.deps.tellFixTask(last.taskId, fixBrief(s)))) return false
      Object.assign(s, { fixTaskId: last.taskId, place: last.place, tried: [last.place] })
      last.at = this.deps.now()
      log.session.info('machine stop: the fault came back, its open fix task goes on', { taskId: last.taskId, host: s.host })
    } catch (err) {
      // Unknown is no reason for a second task: the next check asks again.
      log.session.warn('machine stop: its fix task could not be told', { taskId: last.taskId, error: message(err) })
    }
    await this.save()
    return true
  }

  /** Its fix task stopped on an error itself: on to the next place that works. */
  private async moveFix(s: MachineStop): Promise<void> {
    if (!s.fixTaskId || !s.place || s.tried.length >= MAX_FIX_PLACES) return
    const its = (await this.deps.taskSessions(s.fixTaskId)).filter((r) => !r.archived)
    // Only on this fault or another machine's open one: an error of its own is its own to retry.
    const same = (r: SessionRecord): boolean => {
      const stop = sessionErrorStop(r)
      const sig = stop && stopSignature(stop, false)
      return !!stop && !!sig && (s.key.endsWith(`|${sig}`) || this.stops.some((x) => x.key === `${stop.host}|${sig}`))
    }
    if (!its.length || !its.every(same)) return
    const stopped = s.fixTaskId
    if (!(await this.place(s.tried))) return
    delete s.fixTaskId
    await this.openFix(s)
    // Not started: the one that stopped stays the fault's task, and the next check tries again.
    if (!s.fixTaskId) { s.fixTaskId = stopped; s.place = s.tried.at(-1); return }
    await this.deps.closeFixTask(stopped, `This task's session stopped on the same error it was started to fix. Task ${s.fixTaskId} took over, on a machine and model that still work.`)
      .catch((err) => log.session.warn('machine stop: the fix task that stopped could not be closed', { taskId: stopped, error: message(err) }))
  }

  private async tell(s: MachineStop): Promise<void> {
    const lang = await this.deps.language().catch(() => 'en' as const)
    const refusal = s.cause === 'cli_outdated' ? readCliVersionRefusal(s.reason) : null
    const { subject, markdown } = MACHINE_STOPPED.render(lang, {
      host: s.host, since: s.since, sessions: s.sessions, cause: s.cause, error: s.reason,
      ...(refusal ? { needs: refusal.need, ...(refusal.have ? { has: refusal.have } : {}) } : {}),
      ...(s.fixTaskId && s.place ? { fix: { taskId: s.fixTaskId, host: s.place.host, ...(s.place.model ? { model: s.place.label ?? s.place.model } : {}) } } : {}),
      ...(s.requests.length ? { requests: s.requests.length } : {}),
    })
    try {
      s.letterId = await this.deps.send({ subject, markdown, opKey: s.opKey })
      this.told[s.key] = this.deps.now()
    } catch (err) {
      log.session.warn('machine stop: the letter could not be sent; trying at the next check', { error: message(err) })
    }
    await this.save()
  }

  private async close(s: MachineStop, why: string): Promise<void> {
    if (s.letterId || !s.quiet) {
      try { await this.deps.archive({ ...(s.letterId ? { letterId: s.letterId } : {}), opKey: s.opKey }) } catch (err) {
        log.session.warn('machine stop: its letter could not be archived; trying at the next check', { letterId: s.letterId, error: message(err) })
        return
      }
    }
    this.stops = this.stops.filter((x) => x !== s)
    await this.save()
    log.session.info('machine stop: over', { host: s.host, cause: s.cause, sessions: s.sessions, minutes: Math.round((this.deps.now() - s.since) / 60_000), why })
  }

  /** No session up the line could take this request: the user hears of the fault now, however few stand on it. */
  reportChain(input: { sessionIds: string[]; request: StuckRequest }): Promise<{ told: boolean; stopIds: string[] }> {
    return this.serial(async () => {
      if (homeWritesStopped()) return { told: false, stopIds: [] }
      const now = this.deps.now()
      const byKey = new Map<string, Standing[]>()
      for (const sid of new Set(input.sessionIds)) {
        const rec = await this.deps.getSession(sid)
        const one = await this.standing(rec)
        if (!one) {
          // Not on an error yet, but its next turn meets an open fault: the request waits on that one.
          const met = rec && await this.faultFor(rec)
          if (met && !byKey.has(met.key)) byKey.set(met.key, [])
          continue
        }
        const { stop } = one
        // Its own error too (a limit, a refusal): the line still has nobody who can answer.
        const key = `${stop.host}|${stopSignature(stop, false) ?? `error:${stop.reason.slice(0, 120)}`}`
        byKey.set(key, [...(byKey.get(key) ?? []), one])
      }
      const ids: string[] = []
      for (const [key, group] of byKey) {
        const open = this.stops.find((s) => s.key === key)
        if (open) {
          if (!open.requests.some((r) => r.id === input.request.id)) open.requests.push(input.request)
          open.named = [...new Set([...(open.named ?? []), ...group.map((g) => g.rec.claudeSessionId)])]
          delete open.quiet
          if (!open.letterId) await this.tell(open)
          else await this.save()
          ids.push(open.opKey)
        } else ids.push((await this.open(key, group.sort((a, b) => a.at - b.at), now, input.request)).opKey)
      }
      // Told means a letter is really out: one the store refused goes again at the next look, not as told.
      return { told: ids.length > 0 && this.stops.filter((s) => ids.includes(s.opKey)).every((s) => !!s.letterId), stopIds: ids }
    }, { told: false, stopIds: [] })
  }
}

/** The sessions of one error that make it the machine's: enough of them, stopped near each other, lately. */
function together(all: Standing[], now: number): Standing[] | null {
  const sorted = [...all].sort((a, b) => a.at - b.at)
  const lately = sorted.filter((s) => now - failedAtOf(s.rec, s.stop) < FORM_WINDOW_MS)
  return lately.length >= SESSIONS_FOR_A_MACHINE ? lately : null
}

function fixBrief(s: MachineStop): string {
  const where = hostWords(s.host)
  const refusal = s.cause === 'cli_outdated' ? readCliVersionRefusal(s.reason) : null
  return [
    `At least ${s.sessions} sessions on ${where} (host ${s.host}) stopped on the same error since ${new Date(s.since).toISOString()}, so Walnut counts it as one fault of that machine and started this one task for it.`,
    `The error: ${s.reason}`,
    ...(refusal ? [`Claude Code on ${where} is too old for the model its sessions run: it needs ${refusal.need} or newer. Update it there the way it was installed (\`claude update\` for the native build) and check \`claude --version\`. Then leave the sessions alone: Walnut restarts each one on the new version and continues the turn that was refused.`]
      : [`Find what they share (the model, the engine's version, the model endpoint, a sign-in, a setting that changed just before) and fix it there.`]),
    ...(s.place ? [`You run on ${hostWords(s.place.host)}${s.place.model ? ` with the model ${s.place.model}` : ''}, because turns still end cleanly there. Do not switch to ${s.families.join(', ') || 'the model that stopped'} on ${where} until this is fixed.`] : []),
    'Done means: a turn of one of those sessions ends cleanly. The user was told by letter; it archives itself then.',
  ].join('\n\n')
}

// ── Wiring ──

let running: MachineStops | null = null
export function runningMachineStops(): MachineStops | null { return running }

/** Tests: the watcher "running" in this process. */
export function __setMachineStopsForTesting(m: MachineStops | null): void { running = m }

/**
 * No session a request could go to can answer, up its whole line: tell the user (docs/reference/org-and-inbox.md).
 * `told` false: none of these sessions stands on an error any more (deliver as usual), or this server keeps no watch.
 */
export async function reportChainStopped(input: { sessionIds: string[]; request: StuckRequest }): Promise<{ told: boolean; stopIds: string[] }> {
  return running ? running.reportChain(input) : { told: false, stopIds: [] }
}

/** The one fix task of a fault open on this server's own machine, for the health monitor: it opens no investigation beside it. */
export async function ownMachineStop(): Promise<{ taskId?: string; since: number } | null> {
  const s = await running?.holdsInvestigations()
  return s ? { since: s.since, ...(s.fixTaskId ? { taskId: s.fixTaskId } : {}) } : null
}

/** Where a fix task may start now (MachineStops.fixPlace); undefined when nothing is known against the default. */
export async function placeForFix(): Promise<FixPlace | null | undefined> { return running?.fixPlace() }

function defaultDeps(): MachineStopDeps {
  return {
    now: () => Date.now(),
    errorSessions: async () => (await import('../session-tracker.js')).listSessionsWhere((s) => s.process_status === 'error' && !s.archived),
    getSession: async (sid) => (await import('../session-tracker.js')).getSessionByClaudeId(sid),
    ownError: async (rec) => {
      // A host or a process that went away: its own alarm and its own recovery (session-error-kind.ts).
      if (isInfraSessionError(rec)) return true
      const { turnRunOf } = await import('./turn-run.js')
      const run = await turnRunOf(rec)
      return [...run.waits, ...run.stops].some((w) => w.reason === 'usage_limit' || w.reason === 'safeguard_switch' || w.reason === 'context_recovery')
    },
    taskSessions: async (taskId) => (await import('../session-tracker.js')).getSessionsForTask(taskId),
    connected: async () => {
      const { getDaemonPoolStatus, isDaemonConnected } = await import('../../providers/daemon-connection.js')
      return getDaemonPoolStatus().map((s) => s.host).filter((h) => h !== OWN_HOST && isDaemonConnected(h))
    },
    menus: async () => {
      const all = await (await import('../host-model-catalog.js')).listHostModelCatalogs()
      return Object.fromEntries(Object.entries(all).map(([host, c]) => [host, c.models.filter((m) => !m.disabled)
        .map((m) => ({ id: m.value, label: m.displayName, ...(m.resolvedModel ? { resolvedModel: m.resolvedModel } : {}) }))]))
    },
    fixMode: async () => {
      const v = (await (await import('../config-manager.js')).getConfig()).health_monitor?.fix_tasks
      return v === 'start' || v === 'off' ? v : 'record'
    },
    openFixTask: async ({ title, brief, place }) => (await (await import('../health-monitor/fix-task.js')).openFixTask({ alarmId: 'machine-stop', title, brief, mode: 'start' }, place)).taskId,
    tellFixTask: async (taskId, text) => {
      const r = await (await import('../health-monitor/fix-task.js')).tellTask({ taskId, text, start: true })
      return r.delivered || r.started
    },
    closeFixTask: async (taskId, why) => (await import('../health-monitor/fix-task.js')).closeStoppedFixTask(taskId, why),
    send: async ({ subject, markdown, opKey }) => {
      const { sendLetterOnce } = await import('../human-inbox/store.js')
      return (await sendLetterOnce({ subject, type: 'review', markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey })).letter.id
    },
    archive: async ({ letterId, opKey }) => {
      const [{ archiveAlertLetter }, { walnutLetterLanguage }] = await Promise.all([import('../human-inbox/store.js'), import('../human-inbox/walnut-letters/languages.js')])
      const lang = await walnutLetterLanguage()
      await archiveAlertLetter({ ...(letterId ? { letterId } : {}), opKey }, { reason: MACHINE_STOPPED_DONE[lang], joinedNote: MACHINE_STOPPED_JOINED_OVER[lang] })
    },
    language: async () => (await import('../human-inbox/walnut-letters/languages.js')).walnutLetterLanguage(),
    statePath: path.join(WALNUT_HOME, 'local', 'machine-stops.json'),
  }
}

/** Watch for machines whose sessions all stop (leader only; off on an isolated server unless WALNUT_MACHINE_STOP=1). */
export async function startMachineStops(opts: { deps?: Partial<MachineStopDeps>; isolated?: boolean } = {}): Promise<() => void> {
  const isolated = opts.isolated ?? !(await (await import('../search/semantic-default.js')).isRealInstall())
  const flag = process.env.WALNUT_MACHINE_STOP
  if (flag === '0' || (isolated && flag !== '1')) return () => {}
  const watch = new MachineStops({ ...defaultDeps(), ...opts.deps })
  running = watch
  bus.subscribe('machine-stops', watch.handleEvent, { global: true, interest: ['session:result', 'session:error'] })
  watch.start()
  return () => {
    bus.unsubscribe('machine-stops')
    watch.stop()
    if (running === watch) running = null
  }
}
