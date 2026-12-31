/**
 * Which hosts the health monitor's series name are gone from this Walnut's settings for good.
 *
 * An alarm of a removed host has nobody to report for it: its gauge never comes again, so it stands
 * at "no data" forever, and what it asks a task to repair no longer exists. A pod is a host that lives
 * for one task, so without this every pod ever opened leaves its alarms and gauges behind
 * (2026-12-31: 480 of 1,040 alarms were for deleted pods, each gauge written to every minute's row).
 *
 * Gone means no row at all, in the merged list and in config.yaml itself: a host turned off or a pod
 * asleep keeps its row. A list that cannot be read decides nothing.
 */
import { endsLinkWhenLeft } from '../hosts/host-link-end.js'

/** The host a series is about, or null: `host=<alias>`, or a copy target `target=host:<alias>`. */
export function hostOfLabels(labels: Readonly<Record<string, string>> | undefined): string | null {
  const name = labels?.host ?? (labels?.target?.startsWith('host:') ? labels.target.slice(5) : undefined)
  // host.busy names a route ("/host-copy") where the call names no one host.
  return name && /^\w/.test(name) && endsLinkWhenLeft(name) ? name : null
}

export interface HostRows {
  merged: () => Promise<Readonly<Record<string, unknown>>>
  stored: () => Promise<Readonly<Record<string, unknown>> | null>
}

const ROWS: HostRows = {
  merged: async () => (await (await import('../config-manager.js')).getConfig()).hosts ?? {},
  stored: async () => {
    const doc = await (await import('../config-manager.js')).readStoredConfig()
    return doc ? doc.hosts ?? {} : null
  },
}

export async function goneHosts(names: readonly string[], rows: HostRows = ROWS): Promise<Set<string>> {
  if (!names.length) return new Set()
  try {
    const merged = await rows.merged()
    const left = names.filter((n) => !Object.hasOwn(merged, n))
    if (!left.length) return new Set()
    const stored = await rows.stored()
    return new Set(stored ? left.filter((n) => !Object.hasOwn(stored, n)) : [])
  } catch { return new Set() }
}
