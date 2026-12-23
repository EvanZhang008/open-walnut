/**
 * What a page reads of where a plugin's backend runs (backend-placement.ts decides it).
 */

/** Where a plugin placed on another machine stands now, as its host's last report says it (backend-runner.ts). */
export type PlacedNow = 'running' | 'starting' | 'away'

/** What the leader reads of a host's replica (a host server view, manager-types.ts). */
export interface BackendHostView {
  phase: string
  program?: string
  server?: { pluginBackends?: unknown; installedPlugins?: unknown; pluginBackendsLeasesBuiltins?: unknown; pluginBackendsAsksPlacement?: unknown } | null
  /** When its replica last reported (ms since the epoch). */
  lastReportAt?: number
  /** Its daemon's answer to the last status poll (host-server/manager.ts refreshStatus); absent when that poll got none. */
  daemon?: unknown
  /** The connection of the link that answer was asked on (host-server/manager.ts daemonEpoch). */
  daemonEpoch?: number
}
