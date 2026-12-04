/**
 * The two fields of `leader_switch.machines` that say which host row is which machine (a machine's id and its host_key),
 * read on their own: a leaf, with no import, so the one rule for "which host row is this machine" (own-host-row.ts) loads
 * nothing of the permit when the experiment is off, and a witness list that is wrong (settings.ts refuses the whole
 * section for it) does not hide the machines that are right.
 *
 * settings.ts reads the same fields through here, so there is one reading of them.
 */

/** A machine of `leader_switch.machines`, as far as host rows are concerned. */
export interface MachineRow { id: string; hostKey?: string }

/** The shape of a host_key: the name the other machine's leader gives this machine in its `hosts`. */
export const HOST_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** Whether `v` is a usable host_key. */
export function isHostKey(v: unknown): v is string {
  return typeof v === 'string' && HOST_KEY_RE.test(v)
}

/**
 * Every machine of a raw `leader_switch` section that has an id, with its host_key when it is a usable one. An entry that
 * is not an object, or has no id, is skipped; nothing else is judged here (the full parse, settings.ts, judges the section).
 */
export function machineRowsOf(raw: unknown): MachineRow[] {
  const machines = raw && typeof raw === 'object' ? (raw as { machines?: unknown }).machines : undefined
  if (!Array.isArray(machines)) return []
  const out: MachineRow[] = []
  for (const m of machines) {
    const x = m && typeof m === 'object' ? m as Record<string, unknown> : null
    if (!x || typeof x.id !== 'string' || !x.id) continue
    out.push({ id: x.id, ...(isHostKey(x.host_key) ? { hostKey: x.host_key } : {}) })
  }
  return out
}
