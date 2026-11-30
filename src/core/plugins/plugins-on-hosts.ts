/**
 * Which plugins run on which machine, for a machine's description (host_profile_get, the profile
 * route): the plugins whose backend this server runs (all of them, on the leader's own machine),
 * the ones whose background jobs a host runs (`plugin_jobs.<id>.run_on`), and where each belongs by
 * what it needs of the machine (plugin-placement.ts): a plugin that needs macOS on a Linux leader
 * says so and names the machine it belongs on. Read from what this process already holds (the
 * plugin registry, the config, the last fleet read); never dials a host.
 */
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { placePlugin, type PlacementHost, type PluginPlacement } from './plugin-placement.js'

const LOCAL = '__local__'

export interface PluginOnHosts {
  id: string
  name: string
  /** Its background jobs' machine, when the person moved them (plugin_jobs.<id>.run_on). */
  jobsOn?: string
  placement: PluginPlacement
}

/**
 * The machine that led before the last switch into this home (machine-facts.ts's record of it),
 * or null: a plugin the new leader cannot run belongs there first.
 */
export function formerLeaderHost(home: string = WALNUT_HOME): string | null {
  return formerLeaderHosts(home)[0] ?? null
}

/**
 * Every machine that led before a switch into this home, newest first: each keeps the home that was handed
 * over when Walnut moved off it (the sign-ins of every account), so code a person installed is refused on
 * all of them, not only the newest (backend-places.ts, runs-on-view.ts).
 */
export function formerLeaderHosts(home: string = WALNUT_HOME): string[] {
  const dir = path.join(home, 'local', 'leader-switch')
  try {
    return formerLeadersOf(fs.readdirSync(dir).filter(isFactsFile).map((f) => {
      const file = path.join(dir, f)
      return { text: fs.readFileSync(file, 'utf8'), mtime: () => fs.statSync(file).mtimeMs }
    }))
  } catch { return [] /* no switch here */ }
}

/** formerLeaderHosts, read without blocking the event loop (a page's read, the runner's looks). */
export async function readFormerLeaderHosts(home: string = WALNUT_HOME): Promise<string[]> {
  const dir = path.join(home, 'local', 'leader-switch')
  try {
    const files = (await fs.promises.readdir(dir)).filter(isFactsFile).map((f) => path.join(dir, f))
    const read = await Promise.all(files.map(async (file) => {
      const [text, stat] = await Promise.all([fs.promises.readFile(file, 'utf8'), fs.promises.stat(file)])
      return { text, mtime: () => stat.mtimeMs }
    }))
    return formerLeadersOf(read)
  } catch { return [] /* no switch here */ }
}

/** formerLeaderHost, read without blocking the event loop (a page's read: plugin-runs-on-route.ts). */
export async function readFormerLeaderHost(home: string = WALNUT_HOME): Promise<string | null> {
  return (await readFormerLeaderHosts(home))[0] ?? null
}

const isFactsFile = (f: string) => /^machine-facts-.+\.json$/.test(f)

/** The finished switches' machines, newest first, from their records (a bad record ends the read there, as it always did). */
function formerLeadersOf(records: { text: string; mtime: () => number }[]): string[] {
  const found: { at: number; host: string }[] = []
  try { for (const r of records) {
    const rec = JSON.parse(r.text) as { done?: boolean; oldMachine?: unknown; oldHost?: unknown; at?: unknown }
    if (!rec.done || typeof rec.oldMachine !== 'string') continue
    // The key its row has (found by its network id under another name), else its host key.
    const host = typeof rec.oldHost === 'string' ? rec.oldHost : rec.oldMachine
    // The step's own time; an older record has none, and its file's time stands in.
    const stamped = typeof rec.at === 'string' ? Date.parse(rec.at) : NaN
    const at = Number.isFinite(stamped) ? stamped : r.mtime()
    found.push({ at, host })
  } } catch { /* a record that cannot be read */ }
  found.sort((x, y) => y.at - x.at)
  return [...new Set(found.map((f) => f.host))]
}

/** The machines as the last fleet read saw them (none read yet: this machine alone, its tags unknown). */
async function placementHosts(): Promise<PlacementHost[]> {
  const { lastFleetRead } = await import('../hosts/fleet.js')
  const last = lastFleetRead()
  if (!last) return [{ host: LOCAL, local: true, tags: [], unknown: ['*'] }]
  return last.cards.filter((c) => c.connection.kind !== 'bridge')
    .map((c) => ({ host: c.local ? LOCAL : c.host, label: c.label, local: c.local, tags: c.capabilities?.tags ?? [], unknown: c.capabilities?.unknown ?? [] }))
}

export async function pluginsOnHosts(): Promise<PluginOnHosts[]> {
  const [{ registry }, { getConfig }] = await Promise.all([import('../integration-registry.js'), import('../config-manager.js')])
  const config = await getConfig()
  const hosts = await placementHosts()
  const former = formerLeaderHost()
  return registry.getAll().filter((p) => p.id !== 'local').map((p) => {
    const jobsOn = config.plugin_jobs?.[p.id]?.run_on?.trim()
    return {
      id: p.id, name: p.name,
      ...(jobsOn && jobsOn !== LOCAL ? { jobsOn } : {}),
      placement: placePlugin({ id: p.id, ...(p.requires ? { requires: p.requires } : {}) }, jobsOn, hosts, { formerLeader: former }),
    }
  })
}

/** The lines a machine's description gets about its plugins (none: no line). */
export function pluginLinesFor(host: string, plugins: readonly PluginOnHosts[]): string[] {
  const key = !host || host === 'local' ? LOCAL : host
  const lines: string[] = []
  if (key === LOCAL) {
    // "Lacks" only for words this machine is known to lack: a person's choice of another machine,
    // or a machine that has not reported its system yet, is no lack.
    const here = plugins.map((p) => (p.placement.missingHere.length ? `${p.name} (${p.placement.why.replace(/\.$/, '')})`
      : p.jobsOn ? `${p.name} (its background jobs run on ${p.jobsOn})` : p.name))
    if (here.length) lines.push(`Plugins whose backend this server runs here: ${here.join('; ')}.`)
  } else {
    const jobs = plugins.filter((p) => p.jobsOn === key).map((p) => p.name)
    if (jobs.length) lines.push(`Plugins whose background jobs run here: ${jobs.join(', ')}.`)
    const belongs = plugins.filter((p) => p.placement.placeOn === key && p.jobsOn !== key).map((p) => p.name)
    if (belongs.length) lines.push(`Plugins that belong on this machine by what they need (their backend still runs on the leader): ${belongs.join(', ')}.`)
  }
  return lines
}
