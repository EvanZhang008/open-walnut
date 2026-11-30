/**
 * Which built-in plugins may run their backend on another machine, as far as their
 * writes to the person's accounts go (the experiment plugin_backend_on_host): only one whose every
 * outward write is one counted send (outward-send.ts withOutwardSend, under a stable send id). There
 * the sync door (doors.ts assertOutwardDoor) refuses every account write, because it cannot ask the
 * leader; a write that does not go through withOutwardSend would fail there every time.
 *
 * tests/core/plugins/placed-sends-ratchet.test.ts reads the source: every built-in plugin has an
 * entry here, and every outward write of a wired one sits inside a counted send. A plugin the person
 * installed reaches an account only through `walnut.http.fetch` (with a send id) or its own network
 * calls, which the guards count or refuse (copy-network-guard.ts, placed-code-guard.ts).
 */

import { clause } from '../../utils/format.js'

type Wiring = { wired: true; how: string } | { wired: false; why: string }

export const PLACED_SENDS: Readonly<Record<string, Wiring>> = {
  calendar: { wired: true, how: 'its event create, move and delete (CalendarService), each a counted send keyed by what it writes' },
  jira: { wired: true, how: 'every push of a task (autoPushTask): a create keyed by the Walnut task, an update by its revision' },
  'ms-todo': { wired: true, how: 'every push, delete, list rename and list delete of its sync, each keyed by its task, revision or list' },
  local: { wired: true, how: 'it writes to no account' },
  mail: { wired: true, how: 'its sends (each under its idempotency key), read marks, moves, unsubscribes and invite answers, each a counted send keyed by the action that asked for it (mail/counted-write.ts)' },
  'mail-imap': { wired: true, how: 'an account of the mail plugin: its connection is a read session, and every change it makes to the account is made by one of the mail plugin\'s counted writes' },
}

/**
 * Null when every outward write of `pluginId` can run on the machine that led before (it is counted
 * there through the leader), else the reason in plain words. A plugin that is not built in: null (its
 * ways out are guarded wherever its code runs).
 */
export function placedSendsWired(pluginId: string): string | null {
  const w = PLACED_SENDS[pluginId]
  if (!w || w.wired) return null
  return `Its writes to your accounts cannot run on another machine yet: ${clause(w.why)}.`
}

/**
 * Whether `pluginId` sends anything the leader counts when it runs on another machine (a write to the person's
 * accounts, each a counted send): everything but a plugin that writes to no account. A plugin that is not built in
 * counts its calls out through the same routes. Such a plugin is placed only while the leader can count (backend-leader-sends.ts).
 */
export function placedSendsCounted(pluginId: string): boolean {
  if (pluginId === 'local') return false
  return PLACED_SENDS[pluginId] ? PLACED_SENDS[pluginId]!.wired : true
}
