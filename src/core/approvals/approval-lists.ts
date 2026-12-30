/**
 * The approvals the person sees on the leader: its own store's (store.ts) and, while it keeps
 * them, the mirrors of the asks the cloud companion keeps (led-mirrors.ts). One list for every
 * surface that shows what waits on him: `GET /api/v1/approvals` (the console, and the phone while
 * the Mac answers it) and the Needs you line (user-status-sync.ts).
 *
 * A mirror is listed, never decided here: an answer in the console is relayed to the companion
 * (web/routes/approvals-relay.ts). With the experiment off, or on a follower, this is the store's
 * own list, as before. On the cloud companion, the leader's asks it holds a copy of are listed beside
 * its own, for the person only (mac-asks-away.ts): `macAsks`, which the route sets for a caller that is them.
 */
import { ledAskFor } from './led-asks.js'
import { listLedMirrors } from './led-mirrors.js'
import { macAsksHere } from './mac-asks-away.js'
import { listApprovals } from './store.js'
import type { ApprovalView } from './types.js'

/**
 * `forHost`: the list goes to a caller on a host. A led ask is then its host view (led-asks.ts
 * hostViewOf), as everything of a led ask that reaches a host: the task's title, the asker context
 * and the summary of an ask the companion keeps never reach a host, through the leader (its
 * mirrors) or from the box that keeps the ask (its own). The leader's own asks are listed as before.
 */
export async function listApprovalsWithMirrors(opts: { status?: 'pending' | 'all'; limit?: number; viewer?: string; forHost?: boolean; macAsks?: boolean } = {}): Promise<ApprovalView[]> {
  const forHost = opts.forHost === true
  const [own, mirrors] = await Promise.all([listApprovals(opts), listLedMirrors({ status: opts.status, viewer: opts.viewer })])
  const leaders = opts.macAsks && !forHost ? await macAsksHere({ status: opts.status, viewer: opts.viewer }) : []
  const owned = forHost ? own.map((a) => ledAskFor(a, true)) : own
  if (!mirrors.length && !leaders.length) return owned
  const shown = forHost ? mirrors.map((m) => ledAskFor({ ...m, owner: 'companion' }, true)) : mirrors
  // Newest first, as the store lists its own.
  return [...owned, ...shown, ...leaders].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, opts.limit ?? 200)
}
