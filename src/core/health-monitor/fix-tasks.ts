/**
 * What an alarm in ALARM does about its fix: tell the task that owns the problem (reopened when it
 * closed), reuse its open fix task, reopen the one that fixed it before, or file a new one under the
 * daily caps. Every alarm kind goes through `take`: its owner first, the fix-task way only when it
 * has none or that task is gone (2026-12-16, Walnut VP: the disk alarm filed a fourth task about the
 * Mac's disk a minute after its owner task closed).
 *
 * One problem, one task (2026-12-15, the user's rule through Walnut VP: a host alarm that came back
 * after its fix task closed got a second task with the same title, and two tasks fixed one thing).
 * Every alarm kind reaches a new fix task only through `fixTask` below, and it first looks for the
 * task that fixed this alarm last (`StateFile.lastFix`, kept after the alarm itself is forgotten),
 * open or finished: an open one hears the new episode, a finished one is reopened and told it
 * recurred, with the reading when it was filed and the reading now. Only an alarm no task ever
 * fixed, or whose task is gone, gets a new one. A note of an alarm nobody could be told is kept the
 * same way (`fileUntold`). Ratchet: tests/core/health-monitor/fix-recurrence.test.ts.
 */

import { log } from '../../logging/index.js'
import { fixBrief, personClosedNote, recurredNote, ringAgainNote, type BriefInput } from './brief.js'
import { episodeStart } from './transitions.js'
import type { StateFile } from './store.js'
import type { AlarmActionRecord, AlarmDef, AlarmInstanceState, EngineDeps, FixMode, TaskState, TellTaskResult } from './types.js'

/** New fix tasks a day for the built-in alarms (disk, memory, host links, ...). */
export const FIX_TASKS_PER_DAY = 5
/**
 * New fix tasks a day for investigations: log alarms and Walnut Health's own errors. A pool
 * of their own, because they are open-ended and come in bursts: on 2026-11-20 five log
 * spikes filled one shared cap, and the disk alarm rang for 9.5 hours with no fix task.
 */
export const INVESTIGATION_FIX_TASKS_PER_DAY = 5
/** The share of the investigations Walnut Health's own errors may take (alarm `health.errors`, one per category). */
export const HEALTH_ERRORS_FIX_TASKS_PER_DAY = 3
const HEALTH_ERRORS_FIX_PREFIX = 'health.errors'
const LOG_ALARM_PREFIX = 'log.'

/** A `health.errors` instance (`health.errors{category=...}`), by its alarm id. */
const isHealthErrors = (alarmId: string): boolean => alarmId.startsWith(`${HEALTH_ERRORS_FIX_PREFIX}{`)

/** Is this alarm (instance or definition id) an investigation, counted in its own pool? */
export function isInvestigation(alarmId: string): boolean {
  return alarmId.startsWith(LOG_ALARM_PREFIX) || alarmId === HEALTH_ERRORS_FIX_PREFIX || isHealthErrors(alarmId)
}

/** A fix task that closed while its alarm stays on is reopened after this (its fix may take a while to show). */
const REOPEN_AFTER_MS = 6 * 3_600_000
/** A failed fix-task step is tried again after this. */
const RETRY_MS = 30 * 60_000
/** The alarms whose last fix task is remembered, newest kept. */
const LAST_FIX_MAX = 500

export type LastFix = NonNullable<StateFile['lastFix']>[string]

export class FixTasks {
  /** The filings under way, by alarm (oneAtATime). */
  private readonly filing = new Map<string, Promise<unknown>>()

  constructor(
    private readonly deps: EngineDeps,
    private readonly state: () => StateFile,
    private readonly briefInput: (def: AlarmDef, inst: AlarmInstanceState, reason: string, now: number) => BriefInput,
  ) {}

  record(inst: AlarmInstanceState, prev: AlarmActionRecord | undefined, r: Omit<AlarmActionRecord, 'at' | 'kind'>, now: number): void {
    // In place: the list itself is the episode (engine.ts autoFix tells a new one by a new list).
    const i = prev ? inst.actions.indexOf(prev) : -1
    if (i >= 0) inst.actions.splice(i, 1)
    inst.actions.push({ at: now, kind: 'fix-task', ...r })
    this.deps.onChange?.()
  }

  /** The one way an alarm reaches a task: its owner when it has one, else (or when that task is gone) the fix-task way. */
  async take(def: AlarmDef, inst: AlarmInstanceState, reason: string, now: number, owner: string | undefined): Promise<void> {
    if (owner && await this.toOwner(def, inst, owner, reason, now)) return
    await this.oneAtATime(inst.id, () => this.fixTask(def, inst, reason, now, owner))
  }

  /** An alarm's look for its last fix task and the task filed after it, never two at once: both would find none. */
  private oneAtATime<T>(alarmId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.filing.get(alarmId) ?? Promise.resolve()).then(work)
    const settled = next.then(() => undefined, () => undefined).then(() => { if (this.filing.get(alarmId) === settled) this.filing.delete(alarmId) })
    this.filing.set(alarmId, settled)
    return next
  }

  /**
   * True once the owner task has it (told now or earlier this episode, reopened when it closed, or
   * waiting to be); false only when fix tasks are off or the owner is gone: the fix-task way then.
   */
  async toOwner(def: AlarmDef, inst: AlarmInstanceState, owner: string, reason: string, now: number): Promise<boolean> {
    const done = inst.actions.find((a) => a.kind === 'fix-task' && a.taskId === owner)
    const st = await this.taskState(owner).catch(() => null)
    // A read that fails proves nothing: never a fix task beside the owner on a guess.
    if (!st) {
      if (!done) this.record(inst, done, { ok: false, unread: true, detail: 'could not read its owner task; tries again at the next check', taskId: owner }, now)
      return true
    }
    if (st.state === 'gone') return false
    // A step before that only failed to read stands for nothing now.
    const prior = done?.unread ? undefined : done
    // The person closed it: never reopened over that; its lead decides (2026-12-16, Walnut VP).
    if (st.state === 'closed' && st.byPerson) return this.askLead(def, inst, owner, done, prior, st.closedAt, reason, now)
    // A closed owner takes the problem up again: one problem, one task.
    if (st.state === 'closed') return this.reopenOwner(def, inst, owner, done, prior, st.closedAt, reason, now)
    if (prior?.ok) return true
    if (prior && now - prior.at < RETRY_MS) return true
    const mode = await this.deps.fixMode()
    if (mode === 'off') return false
    const r = await this.deps.tellTask({ taskId: owner, text: ringAgainNote(this.briefInput(def, inst, reason, now), true), start: mode === 'start' })
      .catch((err) => ({ delivered: false, started: false, detail: `could not reach its owner task: ${err instanceof Error ? err.message : String(err)}` }))
    inst.fixTaskId = owner
    inst.fixTaskIsOwner = true
    this.record(inst, done, { ok: r.delivered || r.started, detail: r.detail, taskId: owner, started: r.delivered || r.started, value: inst.value }, now)
    log.obs.info('health monitor: sent to its owner task', { alarm: inst.id, taskId: owner, delivered: r.delivered, started: r.started })
    return true
  }

  /** Open, closed (since when) or gone; without the host's taskState, read through isTaskOpen (never gone). */
  private async taskState(id: string): Promise<TaskState> {
    if (this.deps.taskState) return this.deps.taskState(id)
    return (await this.deps.isTaskOpen(id)) ? { state: 'open' } : { state: 'closed' }
  }

  /**
   * Its owner is closed: it is reopened and told. Closed while this episode rang, it first gets the
   * wait a closed fix task gets (its fix may take a while to show), from when it closed; closed
   * before the alarm rang again, at once. An owner's reopen uses no daily fix-task room: no task
   * is added. False when the owner turns out gone or fix tasks are off.
   */
  private async reopenOwner(
    def: AlarmDef, inst: AlarmInstanceState, owner: string, done: AlarmActionRecord | undefined, prior: AlarmActionRecord | undefined,
    closedAt: number | undefined, reason: string, now: number,
  ): Promise<boolean> {
    if (prior && !prior.ok) {
      // A failed reopen put it back closed a moment ago: tried again after RETRY_MS, never the long wait.
      if (now - prior.at < RETRY_MS) return true
    } else {
      const closedThisEpisode = closedAt !== undefined ? closedAt >= episodeStart(inst) : !!prior?.ok
      const since = closedAt ?? prior?.at
      if (closedThisEpisode && since !== undefined && now - since < REOPEN_AFTER_MS) return true
    }
    const mode = await this.deps.fixMode()
    if (mode === 'off') return false
    const told = !!prior?.ok
    // A tell recorded by a release that kept no reading quotes the last ring's instead.
    const last = told ? { at: prior!.at, value: prior!.value !== undefined ? prior!.value : earlierRing(inst).value } : earlierRing(inst)
    const r = await this.reopenTask(inst, done, owner, recurredNote(this.briefInput(def, inst, reason, now), last, { told }), now, mode, 'its owner task')
    if (r === 'gone') return false
    if (r === 'failed') return true
    inst.fixTaskId = owner
    inst.fixTaskIsOwner = true
    this.record(inst, done, { ok: true, detail: r.detail, taskId: owner, started: r.delivered || r.started, value: inst.value }, now)
    log.obs.info('health monitor: owner task reopened', { alarm: inst.id, taskId: owner, started: r.started, delivered: r.delivered })
    return true
  }

  /**
   * Its owner was closed by the person and the alarm rings: the owner's lead is asked, once per
   * close (with the alarm, its reading and when the person closed it); with no lead, the person's
   * notification card. Nothing is reopened or filed meanwhile. False only when fix tasks are off.
   */
  private async askLead(
    def: AlarmDef, inst: AlarmInstanceState, owner: string, done: AlarmActionRecord | undefined, prior: AlarmActionRecord | undefined,
    closedAt: number | undefined, reason: string, now: number,
  ): Promise<boolean> {
    const close = closedAt ?? 0
    if (prior?.askedLead === close && (prior.ok || now - prior.at < RETRY_MS)) return true
    const mode = await this.deps.fixMode()
    if (mode === 'off') return false
    const text = personClosedNote(this.briefInput(def, inst, reason, now), owner, closedAt)
    const r: TellTaskResult & { leadId?: string } = this.deps.tellLead
      ? await this.deps.tellLead({ taskId: owner, text, start: mode === 'start' })
        .catch((err) => ({ delivered: false, started: false, detail: `could not reach its lead: ${err instanceof Error ? err.message : String(err)}` }))
      : { delivered: false, started: false, detail: 'its owner task has no lead' }
    let ok = r.delivered || r.started
    let detail = ok ? `its owner task was closed by you; asked its lead ${r.leadId ?? ''} what to do`.trim() : r.detail
    // No lead, or one it could not reach (closed, no running session): the person's own card.
    if (!ok && this.deps.notify) {
      this.deps.notify(inst.id, def.title, text)
      if (!inst.actions.some((a) => a.kind === 'notify')) inst.actions.push({ at: now, kind: 'notify', ok: true, detail: 'told you in the notification center' })
      ok = true
      detail = `its owner task was closed by you; ${r.detail}, so told you in the notification center`
    }
    inst.fixTaskId = owner
    inst.fixTaskIsOwner = true
    this.record(inst, done, { ok, detail, taskId: owner, askedLead: close, value: inst.value }, now)
    log.obs.info('health monitor: owner closed by the person, lead asked', { alarm: inst.id, taskId: owner, lead: r.leadId, ok })
    return true
  }

  /** A closed task takes the alarm up again (fix-task.ts reopenFixTask); a failure is recorded on the alarm. */
  private async reopenTask(
    inst: AlarmInstanceState, done: AlarmActionRecord | undefined, taskId: string, text: string, now: number, mode: FixMode, what: string,
  ): Promise<TellTaskResult | 'gone' | 'failed'> {
    try {
      const r = await this.deps.reopenFixTask({ taskId, text, start: mode === 'start' })
      return r.gone ? 'gone' : r
    } catch (err) {
      this.record(inst, done, { ok: false, detail: `${what} is closed; reopening it failed: ${err instanceof Error ? err.message : String(err)}`, taskId }, now)
      return 'failed'
    }
  }

  /** The task that fixed this alarm last, open or finished; never the task that owns it (toOwner tells or reopens that one). */
  lastFixOf(inst: AlarmInstanceState, owner: string | undefined): LastFix | undefined {
    const kept = this.state().lastFix?.[inst.id]
    // The task on the instance wins when the two differ (a fix filed before lastFix was kept, or by a
    // release that does not keep it), unless it is an owner that was told: never a fix task.
    const onInst = inst.fixTaskId && !inst.fixTaskIsOwner ? inst.fixTaskId : undefined
    const last = onInst && onInst !== kept?.taskId ? { taskId: onInst, ...earlierRing(inst) } : kept
    return last && last.taskId !== owner ? last : undefined
  }

  /**
   * Keeps the note of an alarm nobody could be told (usage-watch/route.ts): on the task that fixed the
   * alarm last, reopened when it closed, else on a new one; its id. It starts nothing, so it uses no
   * daily room, and it goes with fix tasks off too, being the alarm's last trace. A read or write that
   * fails throws: never a second task on a guess.
   */
  fileUntold(note: { alarmId: string; title: string; brief: string }, now: number): Promise<string> {
    return this.oneAtATime(note.alarmId, async () => {
      const inst = this.state().alarms[note.alarmId]
      const last = inst ? this.lastFixOf(inst, undefined) : this.state().lastFix?.[note.alarmId]
      const kept = !!last && !(await this.deps.reopenFixTask({ taskId: last.taskId, text: note.brief, start: false })).gone
      const taskId = kept ? last.taskId : (await this.deps.openFixTask({ ...note, mode: 'record' })).taskId
      if (inst) this.adopt(inst, taskId, now)
      else this.remember(note.alarmId, kept ? last.value : null, taskId, now)
      log.obs.info('health monitor: a note nobody could be told is kept on a task', { alarm: note.alarmId, taskId, filed: !kept })
      return taskId
    })
  }

  /** This alarm's fix task from now on: on the instance, and kept in lastFix for when it comes back. */
  private adopt(inst: AlarmInstanceState, taskId: string, now: number): void {
    inst.fixTaskId = taskId
    delete inst.fixTaskIsOwner
    this.remember(inst.id, inst.value, taskId, now)
  }

  private remember(alarmId: string, value: number | null, taskId: string, now: number): void {
    const s = this.state()
    const all = (s.lastFix ??= {})
    all[alarmId] = { taskId, at: now, value }
    const ids = Object.keys(all)
    if (ids.length > LAST_FIX_MAX) {
      ids.sort((a, b) => all[a]!.at - all[b]!.at)
      for (const id of ids.slice(0, ids.length - LAST_FIX_MAX)) delete all[id]
    }
  }

  private async fixTask(def: AlarmDef, inst: AlarmInstanceState, reason: string, now: number, owner?: string): Promise<void> {
    // Its own step: an owner's record (told, or a deleted owner's) is no fix task of its own.
    const done = inst.actions.find((a) => a.kind === 'fix-task' && (!owner || a.taskId !== owner))
    const open = async (id: string) => this.deps.isTaskOpen(id).catch(() => true)
    if (done?.ok && done.taskId) {
      // Filed while fix tasks only recorded, and they start now: start it (once).
      if (!done.started && await open(done.taskId) && (await this.deps.fixMode()) === 'start') {
        await this.tellReused(def, inst, done, done.taskId, reason, now, 'start')
        return
      }
      // Its task closed and the alarm is still on hours later: the fix did not hold, so it is reopened below.
      if (now - done.at < REOPEN_AFTER_MS || await open(done.taskId)) return
    } else if (done && now - done.at < RETRY_MS) {
      // A failed try (over the cap, a launch error, fix tasks off) is tried again at most every 30 minutes.
      return
    }
    const mode = await this.deps.fixMode()
    // Not a done action: switching fix tasks back on files one at the next retry.
    if (mode === 'off') { this.record(inst, done, { ok: false, detail: 'fix tasks are off (health_monitor.fix_tasks)' }, now); return }
    // This machine's sessions all stopped on one error: that fault has its one fix task, and the log lines
    // it writes ring here too (2026-12-22: three investigations of one fault). Asked again after RETRY_MS.
    const fault = isInvestigation(inst.id) ? await this.deps.machineStop?.().catch(() => null) : null
    if (fault) {
      this.record(inst, done, {
        ok: false, detail: `waiting: sessions of this machine are stopped on one error, which ${fault.taskId ? 'has its own fix task' : 'the user was told about'}`,
        ...(fault.taskId ? { taskId: fault.taskId } : {}),
      }, now)
      return
    }
    const last = this.lastFixOf(inst, owner)
    // A read that fails proves nothing: never a second task on a guess, tried again after RETRY_MS.
    const lastOpen = last ? await this.deps.isTaskOpen(last.taskId).catch(() => null) : false
    if (last && lastOpen === null) {
      this.record(inst, done, { ok: false, detail: 'could not read its earlier fix task; tries again in 30 minutes', taskId: last.taskId }, now)
      return
    }
    if (last && lastOpen) {
      this.adopt(inst, last.taskId, now)
      await this.tellReused(def, inst, done, last.taskId, reason, now, mode)
      return
    }
    const full = this.capFull(inst, now)
    if (full) { this.record(inst, done, { ok: false, detail: full }, now); return }
    if (last && await this.reopen(def, inst, done, last, reason, now, mode)) return
    try {
      const { taskId, started } = await this.deps.openFixTask({
        alarmId: inst.id, title: fixTitle(def, inst), brief: fixBrief(this.briefInput(def, inst, reason, now)), mode,
      })
      this.state().fixes.push({ at: now, alarmId: inst.id, taskId })
      this.adopt(inst, taskId, now)
      this.record(inst, done, { ok: true, detail: started ? 'opened a fix task and started it' : 'filed a fix task', taskId, started }, now)
      log.obs.info('health monitor: fix task opened', { alarm: inst.id, taskId, started })
    } catch (err) {
      this.record(inst, done, { ok: false, detail: `could not open a fix task: ${err instanceof Error ? err.message : String(err)}` }, now)
    }
  }

  /** Why no fix task may start now (the daily caps), or null. A reopen counts like a new one: it starts work again. */
  private capFull(inst: AlarmInstanceState, now: number): string | null {
    const s = this.state()
    s.fixes = s.fixes.filter((f) => f.at > now - 86_400_000)
    // A task counts once however often it was reopened: one flapping alarm reopening its own task
    // never uses up a pool the disk alarm needs.
    const tasks = (keep: (alarmId: string) => boolean) => new Set(s.fixes.filter((f) => keep(f.alarmId)).map((f) => f.taskId ?? `${f.alarmId}@${f.at}`)).size
    // Walnut Health's own errors take at most a share of the day's fix tasks, so a burst of
    // categories never leaves the disk or a restart alarm without one.
    const background = tasks(isHealthErrors)
    if (inst.defId === HEALTH_ERRORS_FIX_PREFIX && background >= HEALTH_ERRORS_FIX_TASKS_PER_DAY) {
      return `waiting: ${HEALTH_ERRORS_FIX_TASKS_PER_DAY} background error investigations were already opened in the last 24 hours`
    }
    // Each pool is counted on its own: investigations never use up the built-in alarms' room.
    const investigation = isInvestigation(inst.id)
    const cap = investigation ? INVESTIGATION_FIX_TASKS_PER_DAY : FIX_TASKS_PER_DAY
    if (tasks((id) => isInvestigation(id) === investigation) >= cap) {
      const what = investigation ? 'investigations of log alarms and background errors' : 'fix tasks for built-in alarms'
      return `waiting: ${cap} ${what} were already opened in the last 24 hours`
    }
    return null
  }

  /** The finished task that fixed it last takes it up again. False when that task is gone (a new one is filed). */
  private async reopen(
    def: AlarmDef, inst: AlarmInstanceState, done: AlarmActionRecord | undefined, last: LastFix, reason: string, now: number, mode: FixMode,
  ): Promise<boolean> {
    const r = await this.reopenTask(inst, done, last.taskId, recurredNote(this.briefInput(def, inst, reason, now), last), now, mode, 'its earlier fix task')
    if (r === 'gone') return false
    if (r === 'failed') return true
    this.state().fixes.push({ at: now, alarmId: inst.id, taskId: last.taskId })
    this.adopt(inst, last.taskId, now)
    this.record(inst, done, { ok: true, detail: r.detail, taskId: last.taskId, started: r.delivered || r.started }, now)
    log.obs.info('health monitor: fix task reopened', { alarm: inst.id, taskId: last.taskId, started: r.started, delivered: r.delivered })
    return true
  }

  /** Its open fix task gets the new episode (and a session, when fix tasks start). */
  async tellReused(
    def: AlarmDef, inst: AlarmInstanceState, done: AlarmActionRecord | undefined, taskId: string, reason: string, now: number, mode: FixMode,
  ): Promise<void> {
    let r: TellTaskResult
    try {
      r = await this.deps.tellTask({ taskId, text: ringAgainNote(this.briefInput(def, inst, reason, now), false), start: mode === 'start' })
    } catch (err) {
      // A failed send or start (a full host, say) is tried again after RETRY_MS, never every minute.
      this.record(inst, done, { ok: false, detail: `its fix task is open; telling it failed: ${err instanceof Error ? err.message : String(err)}`, taskId }, now)
      return
    }
    this.record(inst, done, { ok: true, detail: r.delivered || r.started ? r.detail : 'its fix task is still open', taskId, started: r.delivered || r.started }, now)
  }
}

/** When this alarm last rang before the current episode, and its reading then (its history). */
function earlierRing(inst: AlarmInstanceState): { at: number; value: number | null } {
  const start = episodeStart(inst)
  for (let i = inst.history.length - 1; i >= 0; i--) {
    const h = inst.history[i]!
    if (h.to === 'ALARM' && h.at < start) return { at: h.at, value: h.value }
  }
  return { at: 0, value: null }
}

export function fixTitle(def: AlarmDef, inst: AlarmInstanceState): string {
  const what = inst.signature ? `${def.id === 'log.spike' ? 'spike of' : 'constant'} "${inst.signature}"` : def.title
  const host = inst.labels?.host ? ` (${inst.labels.host})` : ''
  const t = `Fix: ${what}${host}`
  return t.length > 80 ? t.slice(0, 79) + '…' : t
}
