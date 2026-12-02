/**
 * The leader's state for a plugin whose handover must never overlap (the experiment
 * `plugin_backend_on_host`; backend-handover.ts has the rule): which machines each such plugin was
 * named to, when the spec that dropped it was delivered, and where each handover stands. The runner
 * (backend-runner.ts) asks `gate` for the placements it may act on now, and `stepOf` for what a
 * plugin waits for.
 */
import { BACKEND_REPORT_FRESH_MS, backendReportStands, codeHeldOn, codeMissingWords, type BackendHostView, type PluginBackendReport } from './backend-placement.js'
import { INSTALLED_PLUGIN_LEASE_MS, INSTALLED_PLUGIN_LEASE_SLACK_MS } from '../../lib/plugin-backend-names.js'
import { backendNamedUnconfirmed, noteBackendNamed, noteBackendStopConfirmed } from './backend-record.js'
import { AFTER_CLOSE_WORDS, LEASE_WORDS, handoverStep, stopConfirmed, type HandoverStep, type SilenceHeld } from './backend-handover.js'

/** A host's view that is a fresh report of its replica (whatever it says of each plugin). */
export function reported(view: BackendHostView | undefined, now: number): boolean {
  return !!view && backendReportStands(view, now) && view.program === 'replica'
}

export interface HandoverGateDeps {
  strict?(pluginId: string): boolean
  view(hostKey: string): BackendHostView | undefined
  now(): number
  home?: string
  respec?(hostKey: string): Promise<void>
  labelOf?(hostKey: string): string
  /** The ids `hostKey`'s spec was last asked to name, comma separated. */
  specNamed(hostKey: string): string
  /** Whether the leader no longer runs the plugin (held here, settled). */
  away(pluginId: string): boolean
  /** Look again soon. */
  look(): void
  log?(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
  /**
   * This leader's session link to `hostKey`'s daemon (DaemonConnection.sessionWriteBound): up, or down since when; null when
   * none ever came up in this process. What that machine heard last from this leader, it heard on that link.
   */
  linkOf?(hostKey: string): SessionLink | null
}

/** A session link's state: up or down since when, and which connection of it (`epoch`, one more at each up or down). */
export type SessionLink = { open: true; epoch?: number } | { open: false; downSince: number; epoch?: number }

/**
 * Whether `view` holds its daemon's answer that the server there does not run or is not ready, or says this leader runs
 * no server there: then a silence counts while the link is up (a server that is not running runs nothing). Any other view
 * on an up link (a status poll with no answer, a look at the host still going on, a setup that failed after a reconnect
 * with polls not started again) lets that machine hear this leader still, and so does an answer that came on an earlier
 * connection of the link (`current` false): the server may have been started again since (review round 1, finding 2).
 */
function answeredNotRunning(view: BackendHostView | undefined, current: boolean): boolean {
  if (!view || view.phase === 'off' || view.phase === 'unsupported' || view.phase === 'not-eligible') return true
  if (!current) return false
  const state = (view.daemon as { state?: unknown } | null | undefined)?.state
  // An answer that its server is down; one that it runs but has not reported (not ready) reads 'starting'.
  if (view.phase === 'error') return state === 'off' || state === 'retrying'
  return view.phase === 'starting' && view.daemon != null
}

export type HandoverState = HandoverStep & { target: string | null }

/** Why a pick fell back to this machine: its code is not there, it could not load it, or it did not answer for the lease. */
export type FellBackKind = 'code' | 'load' | 'silent'

export function createHandoverGate(d: HandoverGateDeps) {
  const handover = new Map<string, HandoverState>()
  /** The machines each plugin was named to that have not confirmed it stopped. */
  const told = new Map<string, Set<string>>()
  // Read back from the durable record: a restart (or a runner started again) mid-handover still waits for
  // the machines that were named the plugin and never confirmed a stop; none of them is told twice by it.
  for (const [id, hosts] of backendNamedUnconfirmed(d.home)) told.set(id, new Set(hosts))
  /** When the spec that dropped `host\0plugin` was delivered (the leader's clock). */
  const droppedAt = new Map<string, number>()
  /** When `host\0plugin` was named to that machine. */
  const namedAt = new Map<string, number>()
  const asking = new Set<string>()
  /** What a wait last said, so a log line is written when it changes and not at every look. */
  const waitSaid = new Map<string, string>()
  /**
   * An installed plugin picked on a machine that cannot run it: its report says it will not load there
   * (code missing, a load error), or the machine did not answer for the lease. It runs here instead,
   * after that machine confirms it stopped (or the lease says it did), until the plugin is picked again
   * (another machine, or `retry`), its code appears there, or this server restarts.
   */
  const fellBack = new Map<string, { host: string; why: string; code: boolean; kind: FellBackKind; detail?: string }>()
  /** The plugins whose pick was tried again (`retry`) and have no confirmed state since: it runs there, or it fell back again. */
  const trying = new Map<string, string>()
  /** Since when a machine has had no standing report of its replica (the leader's clock). */
  const silentSince = new Map<string, number>()
  /**
   * The earliest its silence counts from by this leader's link to it, while no report stands: the machine's lease counts
   * from the last frame it heard from this leader, which is never later than this leader's last write to that link. A
   * poll whose answer is lost (a cut of only the way back: that machine still hears this leader) keeps it at now while the
   * link is up; once the link is down, the moment it went down.
   */
  const floor = new Map<string, number>()
  /** The connection of each host's link this gate last looked at, and the connection each daemon answer was first seen on. */
  const seenEpoch = new Map<string, number>()
  const answerEpoch = new WeakMap<object, number>()
  /**
   * Whether the daemon answer `view` holds came on the link's connection now. The view keeps the last answer across a drop
   * and a reconnect, so an answer is taken as this connection's only when it first appears at a look after this gate had
   * already seen the connection up: one there at the first look of a connection may be the one before's.
   */
  function onThisLink(host: string, view: BackendHostView | undefined, link: SessionLink | null): boolean {
    if (!link || link.epoch === undefined) return true
    const known = seenEpoch.get(host) === link.epoch
    seenEpoch.set(host, link.epoch)
    const answer = view?.daemon
    if (!answer || typeof answer !== 'object') return true
    if (!answerEpoch.has(answer)) answerEpoch.set(answer, known ? link.epoch : -1)
    return answerEpoch.get(answer) === link.epoch
  }
  /** The machines whose silence does not count now although no report of theirs stands (their link is up), and why. */
  const held = new Map<string, SilenceHeld>()
  const leaseMs = INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS
  function watch(host: string): void {
    const view = d.view(host)
    const now = d.now()
    const link = d.linkOf?.(host) ?? null
    const current = onThisLink(host, view, link)
    if (reported(view, now)) { silentSince.delete(host); floor.delete(host); held.delete(host); return }
    if (!silentSince.has(host)) silentSince.set(host, now)
    const up = !!link && link.open && !answeredNotRunning(view, current)
    if (up) held.set(host, view?.phase === 'installing' ? 'updating' : 'link-up')
    else held.delete(host)
    const at = !link ? null : !link.open ? link.downSince : up ? now : null
    if (at !== null) floor.set(host, Math.max(floor.get(host) ?? at, at))
  }
  /** The machine has been silent for the lease and the margin, counted from its link's floor: whatever it ran there has stopped itself. */
  const leaseOver = (host: string): boolean => {
    const at = silentSince.get(host)
    return at !== undefined && d.now() - Math.max(at, floor.get(host) ?? at) >= leaseMs
  }

  /** The machine reports but sends no applied list a while after it was named the plugin: its Walnut is too old to run it with its own sign-in. */
  function tooOld(id: string, host: string, view: BackendHostView | undefined): boolean {
    const at = namedAt.get(`${host}\0${id}`)
    const applied = (view as { server?: { pluginBackendsApplied?: unknown } | null } | undefined)?.server?.pluginBackendsApplied
    return reported(view, d.now()) && !Array.isArray(applied) && at !== undefined && d.now() - at > BACKEND_REPORT_FRESH_MS
  }

  return {
    /** A host's spec now names `named` (it named `before`). */
    named(host: string, named: ReadonlySet<string>, _before: ReadonlySet<string>): void {
      for (const id of named) {
        if (!d.strict?.(id)) continue
        told.set(id, (told.get(id) ?? new Set()).add(host))
        noteBackendNamed(id, host, d.home)
        droppedAt.delete(`${host}\0${id}`)
        if (!namedAt.has(`${host}\0${id}`)) namedAt.set(`${host}\0${id}`, d.now())
      }
      for (const id of _before) if (!named.has(id)) namedAt.delete(`${host}\0${id}`)
    },

    /** The spec that named `named` was delivered: the plugins it dropped are dropped from that moment. */
    sent(host: string, named: ReadonlySet<string>, before: ReadonlySet<string>): void {
      for (const id of before) {
        if (named.has(id) || !d.strict?.(id)) continue
        droppedAt.set(`${host}\0${id}`, d.now())
        d.log?.('info', 'plugin backend: a spec that drops the plugin was delivered', { pluginId: id, host })
      }
    },

    /**
     * The handover rule applied to where plugins are told to run (`raw`): a plugin placed on a host is
     * named in that host's spec only once the leader stopped running it and every other machine it was
     * named to confirmed it stopped; one placed here runs here only once every machine confirmed. What
     * it may name now is the returned set.
     */
    gate(raw: ReadonlyMap<string, string>): Map<string, string> {
      handover.clear()
      if (!d.strict) return new Map(raw)
      const out = new Map(raw)
      for (const id of new Set([...raw.keys(), ...told.keys()])) {
        if (!d.strict(id)) continue
        let target = raw.get(id) ?? null
        if (!target) trying.delete(id)
        if (target) watch(target)
        // Picked on a machine that cannot run it: the pick stays, and it runs here meanwhile.
        const fell = fellBack.get(id)
        if (fell && (target !== fell.host || (fell.code && codeHeldOn(d.view(fell.host), id, d.now()) === true))) fellBack.delete(id)
        else if (fell) { target = null; out.delete(id) }
        else if (target) {
          const view = d.view(target)
          const entry = (view?.server?.pluginBackends as Record<string, PluginBackendReport | undefined> | undefined)?.[id]
          const label = d.labelOf?.(target) ?? target
          const named = d.specNamed(target).split(',').includes(id)
          if (reported(view, d.now()) && entry?.state === 'live') trying.delete(id)
          if (reported(view, d.now()) && named && entry?.state === 'not-loaded' && entry.blocked) {
            const code = codeHeldOn(view, id, d.now()) === false || /code is not installed/.test(entry.why ?? '')
            const why = code ? codeMissingWords(label) : `${label} could not load it${entry.why ? `: ${entry.why.replace(/\.$/, '')}` : ''}`
            trying.delete(id)
            fellBack.set(id, { host: target, why, code, kind: code ? 'code' : 'load', ...(!code && entry.why ? { detail: entry.why.replace(/\.$/, '') } : {}) })
            d.log?.('info', 'plugin backend: a machine cannot run the plugin, it runs here instead', { pluginId: id, host: target, why })
          } else if (leaseOver(target)) {
            const why = `${label} did not answer for ${LEASE_WORDS}`
            trying.delete(id)
            fellBack.set(id, { host: target, why, code: false, kind: 'silent' })
            d.log?.('info', 'plugin backend: a machine did not answer for the lease, the plugin runs here instead', { pluginId: id, host: target })
          }
          if (fellBack.has(id)) { target = null; out.delete(id) }
        }
        const unconfirmed: Array<{ host: string; label: string }> = []
        for (const host of [...(told.get(id) ?? [])]) {
          if (host === target) continue
          const key = `${host}\0${id}`
          watch(host)
          if (stopConfirmed(d.view(host), id, droppedAt.get(key), (v) => reported(v, d.now()))) { told.get(id)!.delete(host); noteBackendStopConfirmed(id, host, d.home, { forget: true }); continue }
          // Out of reach for the lease and the margin: it stopped the plugin by itself (replica/plugin-backends.ts), and a
          // machine that comes back finds its spec no longer names it.
          if (leaseOver(host)) { told.get(id)!.delete(host); noteBackendStopConfirmed(id, host, d.home); d.log?.('info', 'plugin backend: a machine did not answer for the lease, its plugin counts as stopped', { pluginId: id, host }); continue }
          // Told once (before a restart), and its spec was never dropped by this runner: send it again
          // (it no longer names the plugin), and a report after that confirms.
          if (!droppedAt.has(key) && !asking.has(key) && d.respec && !d.specNamed(host).split(',').includes(id)) {
            asking.add(key)
            void d.respec(host).then(() => { droppedAt.set(key, d.now()); d.look() }, () => {}).finally(() => asking.delete(key))
          }
          const wait = held.get(host)
          unconfirmed.push({ host, label: d.labelOf?.(host) ?? host, ...(wait ? { held: wait } : {}) })
          const v = d.view(host)
          const state = `${droppedAt.get(key) ?? 'never'}|${v?.lastReportAt ?? 'none'}|${v?.phase ?? 'no view'}|${v?.program ?? ''}`
          if (waitSaid.get(key) !== state) {
            waitSaid.set(key, state)
            d.log?.('info', 'plugin backend: waiting for a machine to confirm it stopped the plugin', { pluginId: id, host, spec_delivered_at: droppedAt.get(key) ?? null, last_report_at: v?.lastReportAt ?? null, phase: v?.phase ?? null, program: v?.program ?? null })
          }
        }
        const step = handoverStep({ target, leaderStopped: d.away(id), unconfirmed, ...(target ? { targetLabel: d.labelOf?.(target) ?? target } : {}) })
        handover.set(id, { ...step, target })
        if (target && !step.may) out.delete(id)
      }
      return out
    },

    /**
     * The machine asked this leader (the placement ask) and is told a plugin is placed on it: it is heard now, so its
     * silence starts again from now (it may start the plugin on that word, and its lease counts from it).
     */
    heard(host: string): void {
      const now = d.now()
      silentSince.delete(host)
      floor.set(host, Math.max(floor.get(host) ?? now, now))
    },

    /** Whether any handover waits for a machine (as of the last `gate`). */
    pending: (): boolean => [...handover.values()].some((step) => !step.may),
    fellBack: (id: string): { host: string; why: string; kind: FellBackKind; detail?: string } | null => { const f = fellBack.get(id); return f ? { host: f.host, why: f.why, kind: f.kind, ...(f.detail ? { detail: f.detail } : {}) } : null },
    /** Where a blocked handover stands for the row, with whether a machine it waits for has gone silent; null when nothing blocks it. */
    stageOf: (id: string): { stage: 'stopping-here' | 'confirming'; waitingOn: string[]; silent: boolean } | null => {
      const step = handover.get(id)
      if (!step || step.may || step.stage === 'go') return null
      // Silent: a timeout follows. Not while a machine's link is up (it may hear this leader still): then none ends the wait.
      const waits = [...(told.get(id) ?? [])].filter((host) => host !== step.target)
      const silent = step.stage === 'confirming' && waits.some((host) => silentSince.has(host)) && !waits.some((host) => held.has(host))
      return { stage: step.stage, waitingOn: step.waitingOn, silent }
    },
    /** Whether `id` is named to `host` (its target) whose Walnut is too old to run it: it stays stopped here and starts nowhere. */
    tooOldOn: (id: string, view: (host: string) => BackendHostView | undefined): string | null => {
      const step = handover.get(id)
      return step?.may && step.target && tooOld(id, step.target, view(step.target)) ? step.target : null
    },
    /** Why `host`'s silence does not count now although no report of it stands (its link is up), or null. */
    silenceHeld: (host: string): SilenceHeld | null => held.get(host) ?? null,
    /** The plugin is picked again: it is tried on its machine once more. */
    retry: (id: string): void => { const fell = fellBack.get(id); if (fell && fellBack.delete(id)) trying.set(id, fell.host) },
    /** The machine `id` is being tried on again after a retry, with nothing confirmed since; null otherwise. */
    tryingOn: (id: string): string | null => trying.get(id) ?? null,
    stepOf: (id: string): HandoverState | undefined => handover.get(id),
    ids: (): string[] => [...handover.keys()],
    /** Whether `hostKey`'s spec may name `pluginId` now. */
    namesOn: (id: string, host: string): boolean => { const step = handover.get(id); return !step || (step.may && step.target === host) },

    /**
     * The words for a plugin named to `host` that does not run it yet. A machine whose Walnut is too old
     * to run a plugin with its own sign-in (it reports, sends no applied list, a while after it was
     * named) never will: say so, and the plugin stays stopped here (nothing counts what it sends).
     */
    waitWords(id: string, host: string, view: BackendHostView | undefined): string {
      const label = d.labelOf?.(host) ?? host
      if (tooOld(id, host, view)) {
        return `Placed on ${label}, but Walnut there is too old to run a plugin with its own sign-in: update Walnut on ${label}. It is not run here meanwhile (nothing counts what it sends).`
      }
      const wait = held.get(host)
      const then = wait === 'updating' ? `While Walnut on ${label} updates, it stays there.`
        : wait === 'link-up' ? `If the link to ${label} closes, it runs here about ${AFTER_CLOSE_WORDS} later.`
          : `If ${label} does not answer, it runs here after about ${LEASE_WORDS}.`
      return `Placed on ${label}: it waits for that machine to start it, and is not run here meanwhile (nothing counts what it sends). ${then}`
    },
  }
}

