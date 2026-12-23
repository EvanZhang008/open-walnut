/**
 * The leader's side of a host's ask for the current prompt of a session it runs (leader-prompt.ts): a route on the
 * door a host's own service reaches over its link (core/plugins/backend-leader-door.ts), so the caller is the host
 * that link belongs to, and it is answered about its own sessions only.
 *
 * Until 2026-12-23 this was an HTTP route the host called on its own server. A replica answers its own calls itself
 * and never forwards one (replica/dispatch.ts selfCall), so all 101 asks of a day came back 503 and no session moved.
 */
import { HOST_CURRENT_PROMPT_ASK } from '../../lib/plugin-backend-names.js';
import { oneDaemonNow } from '../session-channel/revoked-hosts.js';
import { registerBackendLeaderRoute, type BackendLeaderAnswer } from '../plugins/backend-leader-door.js';
import { answerLeaderPrompt, NO_PROMPT_MOVE, type LeaderPromptAsk } from './leader-prompt.js';

export async function answerHostPromptAsk(hostKey: string, body: Record<string, unknown>): Promise<BackendLeaderAnswer> {
  const { sessionId, ...ask } = body as Partial<LeaderPromptAsk> & { sessionId?: unknown };
  if (typeof sessionId !== 'string' || !sessionId || typeof ask.prompt !== 'string' || !ask.prompt) return { status: 400, json: { error: 'sessionId and prompt are required' } };
  const [{ getSessionByClaudeId }, { listTasksByIds }] = await Promise.all([import('../session-tracker.js'), import('../task-manager.js')]);
  const row = await getSessionByClaudeId(sessionId);
  // One machine may be linked under two names: only the tie this leader's own links prove (revoked-hosts.ts).
  if (row && !(row.host && oneDaemonNow(hostKey, row.host))) return { status: 403, json: { error: `the session does not run on ${hostKey}` } };
  const [task] = row?.taskId ? await listTasksByIds([row.taskId]) : [];
  return { status: 200, json: row && task ? await answerLeaderPrompt(row, task, ask as LeaderPromptAsk) : NO_PROMPT_MOVE };
}

/** Serve it for the leader's whole life; returns its removal. */
export function installHostPromptAsk(): () => void {
  return registerBackendLeaderRoute(HOST_CURRENT_PROMPT_ASK, ({ from, body }) => answerHostPromptAsk(from.hostKey, body), { ofHost: true });
}
