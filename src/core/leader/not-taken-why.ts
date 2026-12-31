/**
 * Why the cloud companion took nothing of a host's call, as a code in the answer's `detail.why`
 * (backup-gateway.ts). The daemon that asked logs it beside what it did with the call, held or refused
 * (`takenNot`, follower-gateway-core.ts takenNotOf), and the companion's own line carries it too: the
 * cause was only in the message's words, which no log keeps (2026-12: 14 held sends of one morning
 * could not be told apart).
 *
 * A closed list: every needsPrimary() and every other "took nothing" answer names one
 * (tests/core/leader/not-taken-why.test.ts). A code says the kind of cause, never whose call it was or
 * what it said; `detail.fields` holds argument NAMES (SEND_FIELDS_FOR_PRIMARY), never their values, and
 * `detail.targetHost` the name of the host that could not be reached.
 * Each code also says how its cause passes (`passes`), and the host that asked waits by that alone
 * (follower-gateway-core.ts refusalPasses, never a code named there):
 *   'no'      nothing changes it while the primary is away: the call is held or refused at once.
 *   'soon'    a link or a lead of another host that is back in seconds, and nothing tells the asking
 *             host when: it asks again every few seconds within the call's own time.
 *   'leader'  over once a leader speaks to the asking host, which wakes what waits there.
 * A code the host does not know (a newer companion's), or none, waits as 'leader'. The host's process
 * manager is built with this file, so it stays free of imports.
 */
export type RefusalPasses = 'no' | 'soon' | 'leader'

export const NOT_TAKEN_WHY = {
  answer_not_held: { passes: 'no', says: 'an answer to a request the asking host holds no record of; this box holds none either' },
  primary_fields: { passes: 'no', says: 'a message or a task write with fields only the primary takes (detail.fields names them)' },
  no_running_session: { passes: 'no', says: 'the target of the message has no running session, and its host starts none for this box' },
  target_not_started: { passes: 'no', says: 'the target is stopped and its host did not start it for the message now (its limits, its rules)' },
  target_on_primary: { passes: 'no', says: 'the target runs on the primary\'s own machine, which is away' },
  target_host_unreachable: { passes: 'soon', says: 'the target\'s host is not linked to this box, or the link failed before anything was sent' },
  target_host_judged: { passes: 'soon', says: 'the target is run by its own host, which this box cannot reach for it now' },
  target_lead_lost: { passes: 'soon', says: 'the target\'s host did not take this box as its leader just now' },
  not_leading: { passes: 'leader', says: 'this box does not lead the asking host, or not with the epoch the host named' },
  capability: { passes: 'no', says: 'a gateway capability this box does not answer' },
  args_in_file: { passes: 'no', says: 'the arguments ride in a file on the asking host' },
  start: { passes: 'no', says: 'a start of a task this box did not make: it runs no sessions' },
  led_ask: { passes: 'no', says: 'an ask for the user\'s yes that this box does not keep, or may not make for that caller' },
  led_ask_not_now: { passes: 'soon', says: 'an ask for the user\'s yes this box could not make at that moment: too many open, or its store was not ready' },
  op: { passes: 'no', says: 'an op this box does not run for a host' },
  companion_field: { passes: 'no', says: 'a field this box writes only when the primary merges it, or a task it may not tell of' },
  own_machine: { passes: 'no', says: 'a call of this box\'s own machine that its route leaves to the primary, or about a task kept off it' },
  own_close: { passes: 'no', says: 'a session\'s close of its own task: the primary\'s, with the checks it makes' },
} as const satisfies Record<string, { passes: RefusalPasses; says: string }>

export type NotTakenWhy = keyof typeof NOT_TAKEN_WHY

export function isNotTakenWhy(v: unknown): v is NotTakenWhy {
  return typeof v === 'string' && Object.hasOwn(NOT_TAKEN_WHY, v)
}

/** What the companion's own log line says of a refusal: the listed code, field names and the target's host, or nothing. */
export function notTakenForLog(detail: unknown): { why?: NotTakenWhy; fields?: string[]; targetHost?: string } {
  const d = detail && typeof detail === 'object' ? detail as { why?: unknown; fields?: unknown; targetHost?: unknown } : {}
  if (!isNotTakenWhy(d.why)) return {}
  return { why: d.why, ...(Array.isArray(d.fields) ? { fields: d.fields.map(String) } : {}), ...(typeof d.targetHost === 'string' ? { targetHost: d.targetHost } : {}) }
}
