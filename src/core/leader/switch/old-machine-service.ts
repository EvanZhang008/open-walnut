/**
 * Before a switch starts: would the new leader turn off the host service its handover leaves on this machine?
 * The switch's preflight asks it (the old leader's begin, and again at its handover: web/routes/leader-switch.ts,
 * through handover-host-steps.ts), beside host-follow-ready.ts, so the switch is refused before anything changes.
 *
 * The handover sets this machine up as the new leader's host: its own daemon runs this Walnut's host service under the
 * new leader's data dir (host-follow.ts configureOldMachineHostService). The new leader's host-server manager manages
 * that home there, through the row its config holds for this machine (this config as the switch copies it). A row
 * whose Walnut that manager reads as off (the person's Run Walnut switch off, the host turned off, or a found host not
 * connected yet) has it stop that service seconds after the commit (host-server/manager.ts offNow), its leader relay
 * socket with it: no switch could start from this machine again (only from the new leader) and its sessions never
 * reach the new leader. One machine may have several rows (old-machine-rows.ts); the manager acts through one of them,
 * so the keeper, or a row that could become it, with Walnut off refuses; a duplicate row the person turned off as a host
 * can never become it, so it does not. The rows are the person's own settings, so the switch does not change them: it
 * says so, with the words of the screen that turns them on (Settings > Remote Hosts), never a config path (the log).
 *
 * No row (the switch writes one, on by default), rows on, or an older config with no `server` field: no refusal.
 */
import { clause } from '../../../utils/format.js'

/** One row the new leader will hold for this machine. */
export interface OldMachineServiceRow {
  key: string
  /** The name Settings > Remote Hosts shows for it (its label, else its key). */
  label: string
  /** The row as the config holds it. */
  row: unknown
  /** Does the new leader's manager read its Walnut as on (host-server/index.ts hostServerSettingsOf)? */
  serverOn: boolean
}

export interface OldMachineService {
  /** This machine, as leader_switch.machines names it. */
  machine: string
  /** The machine the lead goes to. */
  to: string
  /** Every row the new leader will hold for this machine, the one its manager acts through first; none: the switch writes one. */
  rows: OldMachineServiceRow[]
}

/** What turns a row's Walnut off, and how to turn it on, in the words of Settings > Remote Hosts. */
function offWords(r: OldMachineServiceRow): { what: string; fix: string; config: string } {
  const row = (r.row && typeof r.row === 'object' ? r.row : {}) as { enabled?: unknown; discovered?: unknown; server?: { enabled?: unknown } | null }
  if (row.server?.enabled === false) return { what: `Run Walnut on ${r.label} is off`, fix: `turn on Run Walnut on ${r.label}`, config: `hosts.${r.key}.server.enabled: false` }
  if (row.enabled === false) return { what: `the host ${r.label} is turned off`, fix: `press Turn on for ${r.label}`, config: `hosts.${r.key}.enabled: false` }
  if (row.discovered === true) return { what: `Walnut found ${r.label} in ~/.ssh/config and does not connect to it yet`, fix: `press Connect now for ${r.label}`, config: `hosts.${r.key}: found, not connected yet` }
  return { what: `Run Walnut on ${r.label} is off by default`, fix: `turn on Run Walnut on ${r.label}`, config: `hosts.${r.key}: off by default` }
}

/** The rows that refuse the switch, with the config words of each for the log; empty: none. */
export function oldMachineServiceOff(o: OldMachineService): Array<OldMachineServiceRow & { config: string }> {
  return o.rows.filter((r) => !r.serverOn).map((r) => ({ ...r, config: offWords(r).config }))
}

/** Why the switch is refused (this machine would be left with no Walnut running there), else null. */
export function oldMachineServiceLine(o: OldMachineService): string | null {
  const off = o.rows.filter((r) => !r.serverOn)
  if (off.length === 0) return null
  const w = off.map(offWords)
  const what = w.length === 1 ? w[0]!.what : `${w.slice(0, -1).map((x) => x.what).join(', ')} and ${w.at(-1)!.what} (rows of this one machine)`
  const why = `in Settings > Remote Hosts ${what}, and ${o.to} would stop the Walnut this switch leaves running on ${o.machine} seconds after the commit`
  const fix = w.map((x) => x.fix).join(' and ')
  return `${o.machine} would be left with no Walnut running there for ${o.to}: ${clause(why)}. `
    + `So ${o.machine} could not switch back from there or reach its sessions, and the switch leaves that setting as it is: ${fix} in Settings > Remote Hosts before you switch`
}

/** The rows of this machine (its host key `hostKey`) as the new leader `to` will hold them, read on this server now. */
export async function oldMachineServiceNow(o: { machine: string; hostKey: string; to: string }): Promise<OldMachineService> {
  const [{ oldMachineRowsNow }, { hostServerSettingsOf }, { rowLabel }] = await Promise.all([
    import('./old-machine-rows.js'), import('../../host-server/index.js'), import('../../hosts/daemon-twins.js'),
  ])
  const { rows, hosts, config } = await oldMachineRowsNow(o.hostKey)
  // The tunnel provider not registered yet: the manager leaves such a host as it is, so it stops nothing.
  const on = (key: string) => { const s = hostServerSettingsOf(key, config); return !s || s.enabled || !!s.keepAsConfigured }
  // Only the rows the manager may act through: one the person turned off as a host never stops anything.
  return { machine: o.machine, to: o.to, rows: (rows?.candidates ?? []).map((key) => ({ key, label: rowLabel(hosts as never, key), row: hosts[key], serverOn: on(key) })) }
}
