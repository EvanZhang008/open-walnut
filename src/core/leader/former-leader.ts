/**
 * The machine that led before the last switch into a home: the record the switch's machine-facts step
 * keeps for each switch between machines (switch/machine-facts.ts, `local/leader-switch/machine-facts-
 * <switch>.json`, machine data), the newest one that finished. Outside switch/ and importing nothing of
 * it, so a reader loads no switch code (tests/core/leader/switch/flag-off-imports.test.ts):
 *
 *   plugins-on-hosts.ts   a plugin the new leader cannot run belongs on that machine first (rowKey)
 *   leader-issue.ts       its door: the old machine dials this leader's door with the credential the old
 *                         leader minted for it before the handover (switch/host-follow.ts), under hostKey
 */
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'

export interface FormerLeader {
  /** Its host key as the switch named it (leader_switch.machines host_key): the key its door credential is bound to. */
  hostKey: string
  /** The key its row in this home's hosts has (found by its network id under another name), else hostKey. */
  rowKey: string
}

/** The record of switch `switchId`'s machine-facts step in `home`. */
export function machineFactsFile(home: string, switchId: string): string {
  return path.join(home, 'local', 'leader-switch', `machine-facts-${switchId}.json`)
}

/** The machine that led before the last switch into `home` (the newest finished record), or null. */
export function formerLeader(home: string = WALNUT_HOME): FormerLeader | null {
  const dir = path.join(home, 'local', 'leader-switch')
  let names: string[]
  try { names = fs.readdirSync(dir) } catch { return null }
  let best: { at: number; former: FormerLeader } | null = null
  for (const f of names) {
    if (!/^machine-facts-.+\.json$/.test(f)) continue
    const file = path.join(dir, f)
    try {
      const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as { done?: boolean; oldMachine?: unknown; oldHost?: unknown; at?: unknown }
      if (!rec.done || typeof rec.oldMachine !== 'string' || !rec.oldMachine) continue
      const rowKey = typeof rec.oldHost === 'string' && rec.oldHost ? rec.oldHost : rec.oldMachine
      // The step's own time; an older record has none, and its file's time stands in.
      const stamped = typeof rec.at === 'string' ? Date.parse(rec.at) : NaN
      const at = Number.isFinite(stamped) ? stamped : fs.statSync(file).mtimeMs
      if (!best || at > best.at) best = { at, former: { hostKey: rec.oldMachine, rowKey } }
    } catch { /* a record that does not read: the others still count */ }
  }
  return best?.former ?? null
}
