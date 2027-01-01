/**
 * Rows a rule of the leader keeps off a host (host-private.ts: the files of tasks kept local, once other
 * people use the machine; the user's own left-out folders), taken off a copy that does not know they go on
 * purpose. A copy from this build on leaves them out of its half rule: the pictures and notes by their folders,
 * the rest by name, and only the names it says it holds (`goingByRule`), since the name of a file says what a
 * task is about and a machine other people use may never have had it. An older one counts them as lost: with most
 * of its rows going it refuses the list, every round, and the words stay on a machine other people use.
 *
 * So to an older one the removal goes in steps its own rule takes: the list with as many of the rows still
 * in it as leave half of the copy, until the list alone is no more than half. Rows that go and that no rule
 * names count in the first step as they always did: when they alone are over half, nothing is sent and the
 * refusal stands (the Settings row shows it and asks the user).
 */
import { BRIDGE_MAX_ENTRIES } from './manifest-moves.js'

/** Below this many rows a copy takes any list (host-replica-core.ts, attachment-copy-core.ts REMOVAL_FLOOR). */
const REMOVAL_FLOOR = 200

export interface LeftOutSteps<E extends { k: string }> {
  /** The copy's refusal (`manifest_removes_most_rows`), with what it holds and what would go. */
  refusal: Record<string, unknown>
  entries: readonly E[]
  /** The rows a rule leaves out that the copy may hold, none of them in `entries`. */
  off: readonly E[]
  /** `off` is what the copy was sent. Else it is every row the rule names, and goes only to a copy whose count says it holds them all. */
  sent: boolean
  /** Sends one whole list to the copy. */
  sync: (list: E[], step: 'part' | 'manifest') => Promise<Record<string, unknown>>
  say: (level: 'info' | 'warn', message: string, data: Record<string, unknown>) => void
}

/** Of the rows a rule leaves out (`off`), the keys a copy of this build refused to lose; null from a copy that cannot say. */
export function goingByRule(refusal: Record<string, unknown>, off: readonly { k: string }[]): string[] | null {
  const going = (refusal.detail as { going?: unknown } | null | undefined)?.going
  if (!Array.isArray(going)) return null
  const held = new Set(going)
  return off.filter((e) => held.has(e.k)).map((e) => e.k)
}

/** The last reply of the steps; null when the refusal stands: no rule explains it, or the copy knew the rule. */
export async function leaveOutInSteps<E extends { k: string }>(o: LeftOutSteps<E>): Promise<Record<string, unknown> | null> {
  const d = (o.refusal.detail && typeof o.refusal.detail === 'object' ? o.refusal.detail : {}) as { local?: unknown; removing?: unknown; unexplained?: unknown }
  if (o.off.length === 0 || d.unexplained !== undefined || typeof d.local !== 'number' || typeof d.removing !== 'number') return null
  if (!o.sent && d.removing < o.off.length) return null
  let local = d.local
  let others = Math.max(0, d.removing - o.off.length)
  let rest = [...o.off]
  for (let step = 1; local >= REMOVAL_FLOOR && (rest.length + others) * 2 > local; step++) {
    const drop = Math.floor(local / 2) - others
    if (drop <= 0) return null
    rest = rest.slice(0, Math.max(0, rest.length - drop))
    if (o.entries.length + rest.length > BRIDGE_MAX_ENTRIES) {
      o.say('warn', 'host replica: the rows kept off a host are too many to take off an older copy in steps', { entries: o.entries.length, rest: rest.length, max: BRIDGE_MAX_ENTRIES })
      return null
    }
    const reply = await o.sync([...o.entries, ...rest], 'part')
    if (reply.ok !== true) return reply
    o.say('info', 'host replica: an older copy takes the rows kept off it in steps', { step, left: rest.length, removed: reply.removed })
    local -= typeof reply.removed === 'number' ? reply.removed : 0
    others = 0
  }
  return o.sync([...o.entries], 'manifest')
}
