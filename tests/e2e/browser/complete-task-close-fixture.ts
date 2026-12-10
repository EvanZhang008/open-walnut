/**
 * The completed task of thread-complete-task-closes.spec.ts (src/core/org/thread-complete-close.ts):
 * one task with Threads on, completed three days before the fixture booted (no route sets an older
 * completion time), and its stopped session, so its Threads pane opens beside the chat. It holds no
 * threads until the spec writes them. Invented garden data.
 */
import fs from 'node:fs/promises'
import path from 'node:path'

export const CT_TASK_ID = 'pw-task-done-allotment'
export const CT_SESSION_ID = 'pw-done-allotment-session'
export const CT_PROJECT = 'Allotment seed'
const DAY = 24 * 3600_000

export function completeCloseTask(agoIso: (msAgo: number) => string): Record<string, unknown> {
  return {
    id: CT_TASK_ID, title: 'Allotment beds for winter', status: 'done', phase: 'COMPLETE', priority: 'none', project: CT_PROJECT,
    source: 'local', threads_on: true, session_ids: [CT_SESSION_ID], active_session_ids: [], session_id: CT_SESSION_ID,
    session_status: { process_status: 'stopped', mode: 'bypass' }, created_at: agoIso(9 * DAY), updated_at: agoIso(3 * DAY),
    phase_changed_at: agoIso(3 * DAY), completed_at: agoIso(3 * DAY), description: '', summary: '', note: '', subtasks: [],
  }
}

export function completeCloseSessionRecord(now: number, cwd: string): Record<string, unknown> {
  return {
    claudeSessionId: CT_SESSION_ID, taskId: CT_TASK_ID, project: CT_PROJECT, process_status: 'stopped', mode: 'bypass',
    last_status_change: new Date(now - 3 * DAY).toISOString(), startedAt: new Date(now - 4 * DAY).toISOString(),
    lastActiveAt: new Date(now - 3 * DAY).toISOString(), messageCount: 2, cwd, title: 'Allotment beds for winter',
  }
}

export async function writeCompleteCloseTranscript(jsonlDir: string, now: number): Promise<void> {
  const ts = (s: number) => new Date(now - 4 * DAY + s * 1_000).toISOString()
  const base = { sessionId: CT_SESSION_ID, userType: 'external', entrypoint: 'sdk-cli', isSidechain: false }
  const rows = [
    { ...base, type: 'user', uuid: '0199ff21-0000-4aaa-8bbb-000000000001', parentUuid: null, timestamp: ts(0), message: { role: 'user', content: 'Get the allotment beds ready for winter.' } },
    { ...base, type: 'assistant', uuid: '0199ff21-0000-4aaa-8bbb-000000000002', parentUuid: '0199ff21-0000-4aaa-8bbb-000000000001', timestamp: ts(1),
      message: { id: 'msg_ct_1', role: 'assistant', content: [{ type: 'text', text: 'All six beds are mulched and covered.' }] } },
  ]
  await fs.mkdir(jsonlDir, { recursive: true })
  await fs.writeFile(path.join(jsonlDir, `${CT_SESSION_ID}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
}
