/**
 * The leader's side of a host's ask whether a session's conversation may be copied (copy-scope.ts): a
 * route on the door a host's own service reaches over its link (core/plugins/backend-leader-door.ts),
 * so the caller is the host that link belongs to. It is told one word, and only of a session it runs
 * itself, or one that a session it runs is a copy of: the conversation it is about to copy is there
 * already, and the word says only whether it may be copied again.
 */
import { HOST_COPY_SCOPE_ASK } from '../../lib/plugin-backend-names.js'
import { registerBackendLeaderRoute, type BackendLeaderAnswer } from '../plugins/backend-leader-door.js'
import { oneDaemonNow } from '../session-channel/revoked-hosts.js'
import type { SessionRecord } from '../types.js'
import { copyScopeOf, type CopyScopeAsk } from './copy-scope.js'
// Loaded with this door, never inside an answer: the host that asks waits 5 s for it
// (COPY_SCOPE_WAIT_MS), and the first ask about a copy paid for this module's first load.
import { forkAncestorsOf } from './fork-prefix.js'
import { execHostOf } from './session-row-owner.js'

export async function answerHostCopyScope(hostKey: string, body: Partial<Record<keyof CopyScopeAsk, unknown>>): Promise<BackendLeaderAnswer> {
  const { sessionId, copy } = body
  if (typeof sessionId !== 'string' || !sessionId) return { status: 400, json: { error: 'sessionId is required' } }
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const source = await getSessionByClaudeId(sessionId)
  if (!source) return { status: 404, json: { error: 'no such session' } }
  // One machine may be linked under two names: only the tie this leader's own links prove (revoked-hosts.ts).
  const runsThere = (s: SessionRecord): boolean => {
    const host = execHostOf(s)
    return host !== undefined && oneDaemonNow(hostKey, host)
  }
  let theirs = runsThere(source)
  if (!theirs && typeof copy === 'string' && copy) {
    const made = await getSessionByClaudeId(copy)
    if (made && runsThere(made)) {
      theirs = (await forkAncestorsOf(made, copy)).some((a) => a.claudeSessionId === sessionId)
    }
  }
  if (!theirs) return { status: 403, json: { error: `neither that session nor a copy of it runs on ${hostKey}` } }
  // This server's own read: the tasks and the areas are its stores.
  return { status: 200, json: { scope: (await copyScopeOf(source)).scope } }
}

/** Serve it for the leader's whole life; returns its removal. */
export function installHostCopyScopeAsk(): () => void {
  return registerBackendLeaderRoute(HOST_COPY_SCOPE_ASK, ({ from, body }) => answerHostCopyScope(from.hostKey, body), { ofHost: true })
}
