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

/** Every plugin that is on and runs a backend, as it runs now. */
async function pluginsNow(): Promise<PluginNow[]> {
  const [{ registry }, loader, places] = await Promise.all([
    import('../../integration-registry.js'), import('../../integration-loader.js'), import('../../plugins/backend-places.js'),
  ])
  const out: PluginNow[] = []
  for (const r of loader.getPluginLifecycleRecords(registry)) {
    if (r.state !== 'active' && !r.heldElsewhere) continue
    const facts = loader.pluginRunsOnFacts(registry, r.id)
    if (!facts?.hasBackend) continue
    const where = await places.whereBackendRuns(r.id)
    out.push({ id: r.id, name: r.name, requires: facts.requires, runsOn: where.runsOn, placedOn: where.placedOn, automatic: where.automatic, placeable: loader.pluginBackendPlaceable(registry, r.id, 'home') })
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
