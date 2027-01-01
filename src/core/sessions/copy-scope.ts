/**
 * May a session's conversation be copied into another session? Said here once, for every door that
 * makes a copy: a fork to a task, a rewind into a copy, a side thread, a chat's copy, a move that
 * forks, the session runner's start of a fork, and an untouched fork forked again from its parent by
 * a send or a Restart (providers/untouched-fork.ts).
 *
 * A router keeps to itself (it reads outside content with only its router tools), so its
 * conversation is never copied: told by the session's own profile, else by its task. A scope nobody
 * could read withholds the copy.
 *
 *   no row of the source here      shared: nothing here says otherwise. Deliberate: a router's session
 *                                  runs on the leader, which holds its row and refuses before a hand-over
 *   its row carries an area        scoped
 *   its row names no task          shared (a router's session always names its task: router/history-write.ts)
 *   its task, read here            shared or scoped
 *   its task cannot be read here   the leader's word: what it read when it handed the start over
 *                                  (the start bundle's source scope), else asked over this host's link
 *                                  (HOST_COPY_SCOPE_ASK, copy-scope-door.ts): one session id out, one
 *                                  word back. On the leader itself: unreadable
 *   the leader does not say        unreadable (away, older than the ask, too slow)
 *
 * Why a host asks (2026-12-23): the copies of a shared one never hold a task
 * Walnut keeps local (replication/host-private.ts), every host's follow a new task by seconds (replication/task-replica.ts), and
 * its sessions run there all the same. Read as "scoped", a copy made seconds after its task was
 * refused; and with nobody to ask, a copy of a kept task's session could never be forked again.
 * A host's own read is sound without the areas file, which no copy carries: a router's task says so
 * in its own row (`org_role`), and that row is what a host holds.
 */
import { HOST_COPY_SCOPE_ASK } from '../../lib/plugin-backend-names.js'
import type { SessionRecord } from '../types.js'

export type CopySource = Pick<SessionRecord, 'claudeSessionId' | 'profile' | 'taskId' | 'lane'>

/**
 * `read`: who read the source (its row or its task): this server (`here`), or its leader for it,
 * in the word that came with the start (`handed`) or in its answer over the link (`asked`).
 * Absent: no row of the source here.
 */
export type CopyScope =
  | { scope: 'shared'; read?: 'here' | 'handed' | 'asked' }
  | { scope: 'scoped' }
  | { scope: 'unreadable'; why: string }

export interface CopyScopeAsk {
  sessionId: string
  /** The session that is to hold the copy, when it has a row already (an untouched fork forked again). */
  copy?: string
}

/** A copy is made in a start, a send or a Restart: none waits longer than this on the leader. */
export const COPY_SCOPE_WAIT_MS = 5_000

/** The leader's word, or why there is none. */
async function askLeader(ask: CopyScopeAsk): Promise<{ scope: 'shared' | 'scoped' } | { why: string }> {
  const { hostLeaderClient } = await import('../../replica/backend-leader-client.js')
  const client = hostLeaderClient()
  if (!client) return { why: 'no link to the leader' }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<{ why: string }>((r) => { timer = setTimeout(() => r({ why: 'no answer in time' }), COPY_SCOPE_WAIT_MS); timer.unref?.() })
  const said = client.call(HOST_COPY_SCOPE_ASK, { ...ask }, COPY_SCOPE_WAIT_MS).then(
    ({ status, json }): { scope: 'shared' | 'scoped' } | { why: string } => {
      if (status !== 200) return { why: `the leader answered ${status}` }
      return json.scope === 'shared' || json.scope === 'scoped' ? { scope: json.scope } : { why: 'the leader could not read it either' }
    },
    (err: unknown) => ({ why: err instanceof Error ? err.message : String(err) }),
  )
  return Promise.race([said, late]).finally(() => clearTimeout(timer))
}

/**
 * The scope of `source`'s conversation for a copy of it. `leaderSaid`: what the leader read when it
 * handed this server the start that makes the copy. `copy`: the session that is to hold the copy.
 * Never throws for a scope it cannot read: it says so, and the door that asked withholds the copy.
 */
export async function copyScopeOf(source: CopySource | null | undefined, o: { leaderSaid?: 'shared'; copy?: string } = {}): Promise<CopyScope> {
  if (!source) return { scope: 'shared' }
  if (source.profile?.areaId) return { scope: 'scoped' }
  if (!source.taskId) return { scope: 'shared', read: 'here' }
  const read = await (await import('../router/context-sharing.js')).taskContextSharing(source.taskId, undefined)
  if (read.sharing === 'shared') return { scope: 'shared', read: 'here' }
  if (read.sharing !== 'unreadable') return { scope: 'scoped' }
  if (o.leaderSaid === 'shared') return { scope: 'shared', read: 'handed' }
  const { isHostReplica } = await import('../server-role.js')
  if (!isHostReplica()) return { scope: 'unreadable', why: read.why }
  const said = await askLeader({ sessionId: source.claudeSessionId, ...(o.copy ? { copy: o.copy } : {}) })
  if ('scope' in said) return said.scope === 'shared' ? { scope: 'shared', read: 'asked' } : { scope: 'scoped' }
  return { scope: 'unreadable', why: `${read.why}; the leader did not say (${said.why})` }
}
