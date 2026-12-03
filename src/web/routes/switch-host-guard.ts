/**
 * The routes' half of what a running leader switch needs of the hosts (core/leader/switch/switch-host-needs.ts): a
 * write that would change, turn off or remove a host the switch needs answers 409 switch_needs_host until the switch
 * ends. With the experiment switchable_leader off nothing of the switch loads and nothing is refused.
 */
import { WALNUT_HOME } from '../../constants.js'

export interface HostCutRefusal { code: 'switch_needs_host'; error: string; field: string }

type Rows = Record<string, { hostname?: unknown } | null | undefined>

async function needsNow(hosts?: Rows) {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
  const config = await getConfig()
  if (!experimentalEnabled(config.experimental, 'switchable_leader')) return null
  const m = await import('../../core/leader/switch/switch-host-needs.js')
  const now = await m.switchHostNeedsNow(WALNUT_HOME, hosts ?? (config.hosts ?? {}) as Rows, config.experimental)
  return now ? { m, now } : null
}

/** Turning off or removing host `alias` (its row, or the Walnut it runs there) while a running switch needs it. */
export async function hostCutRefusal(alias: string): Promise<HostCutRefusal | null> {
  const n = await needsNow()
  const why = n ? n.m.switchNeedsRefusal(n.now, alias) : null
  return why ? { code: 'switch_needs_host', error: why, field: `hosts.${alias}` } : null
}

/**
 * A `hosts` write that changes or drops a row a running switch needs: `current` the section as stored, `next` as the
 * write would leave it. A row sent back as it is passes.
 */
export async function hostsWriteRefusal(current: Rows, next: Rows): Promise<HostCutRefusal | null> {
  const n = await needsNow(current)
  if (!n) return null
  for (const alias of Object.keys(n.now.needs)) {
    if (n.m.sameHostRow(current[alias], next[alias])) continue
    const why = n.m.switchNeedsRefusal(n.now, alias)
    if (why) return { code: 'switch_needs_host', error: why, field: `hosts.${alias}` }
  }
  return null
}
