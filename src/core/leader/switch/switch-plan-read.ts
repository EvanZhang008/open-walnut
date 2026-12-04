/**
 * The readers behind switch-plan.ts for GET /api/leader-hosts: the plugins as this server runs them, its session rows,
 * and on the new leader the records of the switch that made it lead. Read only, from this server's own memory and
 * files (no host is dialled). The heavy parts (the plugins' places, a pass over the session store) are kept, and
 * shared while in flight: the confirm's per readiness check for a minute, the result's per switch for 20 s, so the
 * page's polls (every window, every 15 s) never stack them.
 */
import type { LeaderSwitchSettings } from './settings.js'
import type { ReadinessCheckState } from './readiness.js'
import { agentsOf, copyBackOf, pluginAfter, pluginBefore, sessionsOfSwitch, sessionsStaying, SWITCHED_SHOWN_MS, type PluginNow, type SessionRow, type SwitchedFacts, type SwitchPlanFacts } from './switch-plan.js'

const LOCAL = '__local__'
const PLAN_KEEP_MS = 60_000
const SWITCHED_KEEP_MS = 20_000

/** A plugin record as the plan reads it (plugin-manager.ts PluginLifecycleRecord). */
interface DownRecord { state: string; reason?: string; error?: string; missingDependencies?: Array<{ id: string; reason: string; note: string }>; missingConfig?: string[] }

/** Plugin states that are on but not running here (disabled and discovered are off: the person never turned them on). */
export const PLUGIN_DOWN_STATES: ReadonlySet<string> = new Set(['needs-dependency', 'needs-config', 'failed', 'quarantined', 'unsupported'])

/** One line, at most 160 characters, a leading capital lowered when it starts a plain word (it follows a colon). */
function clause(t: string): string {
  const line = t.split('\n')[0]!.trim().replace(/[.]+$/, '')
  const cut = line.length > 160 ? `${line.slice(0, 157)}...` : line
  return cut.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())
}

/**
 * A plugin that is on but not running here: why, in a plain clause; `names` gives a plugin's shown name by id. A
 * plugin it needs that is installed but not running reads "it needs the Mail plugin, which is not running here"; any
 * other missing one (absent, a wrong version, a cycle) is said in the dependency gate's own note.
 */
export function pluginDownWhy(r: DownRecord, names: (id: string) => string): string | undefined {
  if (!PLUGIN_DOWN_STATES.has(r.state)) return undefined
  if (r.state === 'needs-dependency') {
    const deps = r.missingDependencies ?? []
    const idle = deps.filter((d) => d.reason === 'inactive').map((d) => names(d.id))
    const parts = [
      ...(idle.length ? [`it needs the ${idle.length === 1 ? idle[0] : `${idle.slice(0, -1).join(', ')} and ${idle.at(-1)}`} plugin${idle.length > 1 ? 's, which are' : ', which is'} not running here`] : []),
      ...deps.filter((d) => d.reason !== 'inactive').map((d) => clause(d.note)),
    ]
    return parts.length ? parts.join('; ') : clause(r.reason || 'a plugin it needs is not running')
  }
  if (r.state === 'needs-config') return r.missingConfig?.length ? `it needs its settings: ${r.missingConfig.join(', ')}` : clause(r.reason || 'it needs its settings')
  if (r.state === 'failed') return clause(r.error || r.reason || 'it failed to start')
  if (r.state === 'quarantined') return clause(r.reason || 'it failed to start several times and is stopped')
  return clause(r.reason || 'it cannot run on this machine')
}

/** Every plugin that is on and runs a backend, as it runs now (one that is on but does not run here, with why). */
async function pluginsNow(): Promise<PluginNow[]> {
  const [{ registry }, loader, places, { getConfig }] = await Promise.all([
    import('../../integration-registry.js'), import('../../integration-loader.js'), import('../../plugins/backend-places.js'), import('../../config-manager.js'),
  ])
  const out: PluginNow[] = []
  const records = loader.getPluginLifecycleRecords(registry)
  // The loader checks a plugin's dependencies and platform before its switch: one the person turned off reads as off.
  // A built-in waiting for settings nobody gave it was never set up: it counts only once the person turned it on.
  const configured = Object.entries((await getConfig()).plugins ?? {}) as Array<[string, { enabled?: unknown } | undefined]>
  const off = new Set(configured.filter(([, v]) => v?.enabled === false).map(([id]) => id))
  const turnedOn = new Set(configured.filter(([, v]) => v?.enabled === true).map(([id]) => id))
  const names = (id: string) => records.find((x) => x.id === id)?.name ?? id
  for (const r of records) {
    const on = r.state === 'active' || r.state === 'activating' || !!r.heldElsewhere
    if (!on && (off.has(r.id) || !PLUGIN_DOWN_STATES.has(r.state) || (r.state === 'needs-config' && !turnedOn.has(r.id)))) continue
    const facts = loader.pluginRunsOnFacts(registry, r.id)
    if (!facts?.hasBackend) continue
    const where = await places.whereBackendRuns(r.id)
    const down = on ? undefined : pluginDownWhy(r, names)
    out.push({ id: r.id, name: r.name, requires: facts.requires, runsOn: where.runsOn, placedOn: where.placedOn, automatic: where.automatic, placeable: loader.pluginBackendPlaceable(registry, r.id, 'home'), ...(down ? { down } : {}) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * This server's session rows as the plan reads them: only the live ones and those a switch stamped, built in one
 * synchronous pass over the store's own view (no copy of the whole store: session-tracker.ts sessionStoreView).
 */
async function sessionRows(home: string): Promise<SessionRow[]> {
  const [{ sessionStoreView }, { execHostOf }, { homeSpellings, relInHome }] = await Promise.all([
    import('../../session-tracker.js'), import('../../sessions/session-row-owner.js'), import('./home-sessions.js'),
  ])
  const spell = homeSpellings(home)
  const view = await sessionStoreView()
  const out: SessionRow[] = []
  for (const r of view) {
    const live = !r.archived && (r.process_status === 'running' || r.process_status === 'idle')
    if (!live && !r.leaderSwitch) continue
    const host = execHostOf(r)
    out.push({
      ...(r.title ? { title: r.title } : {}), ...(r.archived ? { archived: true } : {}), ...(r.process_status ? { process_status: r.process_status } : {}),
      ...(host ? { execHost: host } : {}), inHome: relInHome(r.cwd, spell) !== null,
      ...(r.leaderSwitch ? { leaderSwitch: { switchId: r.leaderSwitch.switchId, plan: r.leaderSwitch.plan, ...(r.leaderSwitch.why ? { why: r.leaderSwitch.why } : {}) } } : {}),
    })
  }
  return out
}

/** A read kept for `ms` and shared while in flight; a failed one is not kept. */
function keeper<K, V>(ms: number) {
  let kept: { key: K; at: number; value: Promise<V> } | null = null
  return {
    get(key: K, now: number, read: () => Promise<V>): Promise<V> {
      if (kept && kept.key === key && now - kept.at < ms) return kept.value
      const value = read()
      const mine = { key, at: now, value }
      kept = mine
      value.catch(() => { if (kept === mine) kept = null })
      return value
    },
    reset() { kept = null },
  }
}

const planKept = keeper<string, SwitchPlanFacts>(PLAN_KEEP_MS)
const switchedKept = keeper<string, { rows: SessionRow[]; plugins: PluginNow[] }>(SWITCHED_KEEP_MS)

/** The confirm's lists for the host the last readiness check was of (once it found the way back), or null. */
export async function switchPlanOf(o: { home: string; check: ReadinessCheckState | null; experiment: (name: 'plugin_backend_on_host') => boolean; now?: number }): Promise<SwitchPlanFacts | null> {
  const c = o.check
  // The confirm opens only on a check that found the way back.
  if (!c?.finishedAt || c.verdict !== 'ready') return null
  return planKept.get(c.id, o.now ?? Date.now(), async () => {
    const [{ readHostCapabilities }, { ownCapabilityWords }, { placePlugin }] = await Promise.all([
      import('../../hosts/capability-reader.js'), import('../../plugins/backend-places.js'), import('../../plugins/plugin-placement.js'),
    ])
    const [target, here] = await Promise.all([readHostCapabilities(c.host).catch(() => null), readHostCapabilities(LOCAL).catch(() => null)])
    const auto = { on: o.experiment('plugin_backend_on_host'), target: { host: c.host, tags: target?.tags ?? [], unknown: target?.unknown ?? ['*'] }, here: ownCapabilityWords(here) }
    return {
      host: c.host, checkId: c.id,
      plugins: (await pluginsNow()).map((p) => pluginBefore(p, auto, placePlugin)),
      sessions: sessionsStaying(await sessionRows(o.home)),
    }
  })
}

/**
 * The switch by hand that made this machine lead, while it is the last change of leader and under SWITCHED_SHOWN_MS
 * old; null otherwise (a takeover is `takenOver`'s). `copy`: this server's standby copy (the copy back), or null.
 */
export async function switchedOf(o: { home: string; machine: string | null; settings: LeaderSwitchSettings | null; copy: { host: string | null; held?: { takenAt?: string } | null; underWay?: unknown; unreachable?: boolean } | null; ownRow?: string | null; now?: number }): Promise<SwitchedFacts | null> {
  const [{ readHistory, readPromoted }, { readTargetState }, { machineById }, { readFollow }, fsp, path, { takeoverDir }] = await Promise.all([
    import('./records.js'), import('./flow.js'), import('./settings.js'), import('../../org/agents-follow.js'), import('node:fs/promises'), import('node:path'), import('./takeover-job.js'),
  ])
  const last = readHistory(o.home).at(-1)
  if (!last || !o.machine || last.to !== o.machine || !o.settings) return null
  // A takeover has its own record and its own line (hosts-view.ts takenOverOf).
  if (await fsp.access(path.join(takeoverDir(o.home, last.switchId), 'takeover.json')).then(() => true, () => false)) return null
  const me = machineById(o.settings, o.machine)
  const t = me ? readTargetState(me.standbyDir, last.switchId) : null
  const ledAt = t?.readyAt ?? last.committedAt
  const now = o.now ?? Date.now()
  if (!(now - Date.parse(ledAt) < SWITCHED_SHOWN_MS)) return null
  const promoted = readPromoted(o.home)
  const { rows, plugins } = await switchedKept.get(last.switchId, now, async () => ({ rows: await sessionRows(o.home), plugins: await pluginsNow() }))
  const own = sessionsOfSwitch(rows, last.switchId)
  return {
    id: last.switchId, from: last.from,
    fromHost: promoted?.switchId === last.switchId ? promoted.oldMachineHost ?? null : null,
    ledAt, downtimeMs: t?.downtimeMs ?? null,
    sessions: { ...own, hosts: sessionsStaying(rows).hosts },
    agents: agentsOf(readFollow(o.home), last.switchId),
    plugins: plugins.map((p) => pluginAfter(p, o.ownRow ?? null)),
    copyBack: copyBackOf(o.copy, ledAt),
  }
}

/** Tests: forget the kept reads. */
export function resetSwitchPlanForTests(): void {
  planKept.reset()
  switchedKept.reset()
}
