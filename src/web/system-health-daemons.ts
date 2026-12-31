/**
 * The remote hosts a system:health answer lists: GET /api/system/health and every
 * system:health push, read from the config and the daemon pool at the moment of the answer.
 *
 * A push used to carry the list the last connect edge of a daemon stored (server.ts), while
 * GET read it afresh. The web app takes each push whole (web/src/hooks/useSystemHealth.ts), so
 * a push after a host joined Settings with no connect edge (a host that fails to connect, the
 * browser specs' host fixture) took that host off the bell's problem rows until a reload, and
 * a push after one left Settings put it back (2026-12-16: host-problems-settings.spec.ts C7,
 * the bell empty after a draft's re-check of this machine's Claude Code pushed the list of
 * the server's start). Guard: tests/web/system-health-daemons.test.ts.
 */
import { getConfig } from '../core/config-manager.js'
import { withoutOwnRows } from '../core/hosts/this-machine-row.js'
import { isPodRow } from '../core/pods/rows.js'
import { getDaemonPoolStatus } from '../providers/daemon-connection.js'

export interface DaemonHealthRow {
  host: string
  label: string
  connected: boolean
  /** null = unknown / no cloud bridge configured for this host. */
  bridgeConnected: boolean | null
}

/** Every configured host but the leading machine's own row (hosts/this-machine-row.ts) and pods, which sleep (core/pods/rows.ts), with its link now. */
export async function daemonHealthRows(): Promise<DaemonHealthRow[]> {
  const config = await getConfig({ view: true })
  const hosts = config.hosts ?? {}
  let active = new Map<string, { connected: boolean; bridgeConnected?: boolean | null }>()
  try {
    active = new Map(getDaemonPoolStatus().map((d) => [d.host, d]))
  } catch { /* pool not ready */ }
  return withoutOwnRows(config, Object.entries(hosts)).filter(([, def]) => !isPodRow(def)).map(([key, def]) => ({
    host: key,
    label: def.label ?? def.hostname,
    connected: active.get(key)?.connected ?? false,
    bridgeConnected: active.get(key)?.bridgeConnected ?? null,
  }))
}
