/**
 * The turn-end reply-language rewrite's fixture (reply-language-hidden.spec.ts): one task and one
 * session whose transcript has the shape a real Claude Code 2.1.322 run wrote on 2026-11-30 when the
 * Stop hook held an all-English reply: the English reply, the hook's reason as an injected user line
 * ("Stop hook feedback:" and the note, src/core/sessions/reply-language-stop.ts), the CLI's
 * hook_blocking_error attachment carrying it again, then the rewrite. The note text is the
 * production builder's. Imported by test-server.ts after it set its own home (the builder loads the
 * logger, which reads the home).
 */
import fs from 'node:fs/promises'
import path from 'node:path'

export const RL_TASK_ID = 'pw-task-reply-language'
export const RL_SESSION_ID = 'pw-reply-language-session'
export const RL_ORIGINAL = 'RL_ORIGINAL Git rebase replays the commits of your branch on top of another branch, so the history reads as one straight line.'
// Test data in the user's language, as escapes: "As you asked, here is the answer in English:".
export const RL_REWRITE = `\u6309\u4f60\u7684\u8981\u6c42\uff0c\u4e0b\u9762\u662f\u82f1\u6587\u56de\u7b54\uff1a\n\nRL_REWRITE ${RL_ORIGINAL.replace('RL_ORIGINAL ', '')}`

export function replyLanguageTask(): Record<string, unknown> {
  const at = new Date().toISOString()
  return {
    id: RL_TASK_ID, title: 'Reply language rewrite fixture task', status: 'in_progress', phase: 'IN_PROGRESS',
    priority: 'none', project: 'Walnut', source: 'local', session_ids: [RL_SESSION_ID], active_session_ids: [],
    session_id: RL_SESSION_ID, session_status: { process_status: 'stopped', mode: 'bypass' },
    created_at: at, updated_at: at, description: '', summary: '', note: '', subtasks: [],
  }
}

export function replyLanguageSessionRecord(now: number, cwd: string): Record<string, unknown> {
  return {
    claudeSessionId: RL_SESSION_ID, taskId: RL_TASK_ID, project: 'Walnut', process_status: 'stopped', mode: 'bypass',
    last_status_change: new Date(now - 50_000).toISOString(), startedAt: new Date(now - 60_000).toISOString(),
    lastActiveAt: new Date(now - 50_000).toISOString(), messageCount: 2, cwd, title: 'Reply language: a held reply written again',
  }
}

export async function writeReplyLanguageTranscript(jsonlDir: string, now: number): Promise<void> {
  const { replyLanguageStopReason } = await import('../../../src/core/sessions/reply-language-stop.js')
  const reason = replyLanguageStopReason('Talk to the user in Chinese.')
  const ts = (s: number) => new Date(now - 60_000 + s * 1_000).toISOString()
  const base = { sessionId: RL_SESSION_ID, userType: 'external', entrypoint: 'sdk-cli', isSidechain: false }
  const rows = [
    { ...base, type: 'user', uuid: '0199ff01-0000-4aaa-8bbb-000000000001', parentUuid: null, timestamp: ts(0),
      message: { role: 'user', content: 'RL_ASK Explain what git rebase does. Answer in English.' } },
    { ...base, type: 'assistant', uuid: '0199ff01-0000-4aaa-8bbb-000000000002', parentUuid: '0199ff01-0000-4aaa-8bbb-000000000001', timestamp: ts(1),
      message: { id: 'msg_rl_1', role: 'assistant', content: [{ type: 'text', text: RL_ORIGINAL }] } },
    { ...base, type: 'user', isMeta: true, uuid: '0199ff01-0000-4aaa-8bbb-000000000003', parentUuid: '0199ff01-0000-4aaa-8bbb-000000000002', timestamp: ts(2),
      message: { role: 'user', content: `Stop hook feedback:\n${reason}` } },
    { ...base, type: 'attachment', uuid: '0199ff01-0000-4aaa-8bbb-000000000004', parentUuid: '0199ff01-0000-4aaa-8bbb-000000000003', timestamp: ts(2),
      rendered: [{ content: `<system-reminder>\nStop hook blocking error from command: "walnut tools call open_items": ${reason}\n</system-reminder>` }],
      attachment: { type: 'hook_blocking_error', hookName: 'Stop', toolUseID: 'rl-hook-1', hookEvent: 'Stop', blockingError: { blockingError: reason, command: 'walnut tools call open_items' } } },
    { ...base, type: 'assistant', uuid: '0199ff01-0000-4aaa-8bbb-000000000005', parentUuid: '0199ff01-0000-4aaa-8bbb-000000000004', timestamp: ts(3),
      message: { id: 'msg_rl_2', role: 'assistant', content: [{ type: 'text', text: RL_REWRITE }] } },
  ]
  await fs.mkdir(jsonlDir, { recursive: true })
  await fs.writeFile(path.join(jsonlDir, `${RL_SESSION_ID}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
}
