/**
 * Fixture for session-history-archive.spec.ts: a stopped session from August
 * whose history the archive already compressed (transcript-archive.ts), so the
 * server boots with only `<sid>.jsonl.gz`, its subagent archive and the
 * manifest on disk. Opening the session must bring it back plain.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { archiveTranscripts } from '../../../src/providers/transcript-archive'

export const ARCHIVED_SESSION = 'pw-archived-session'
export const ARCHIVED_TASK = 'pw-task-archived-history'
export const ARCHIVED_TITLE = 'Archived history fixture task'
export const ARCHIVED_LAST_ANSWER = 'The header row is unchanged: seed id, date, name, quantity, garden bed, row.'

/** One archived fixture session; the remote history fixture makes a second one with its own ids. */
export interface ArchivedIds { sid: string; task: string; title: string; dir: string }
export const ARCHIVED_IDS: ArchivedIds = { sid: ARCHIVED_SESSION, task: ARCHIVED_TASK, title: ARCHIVED_TITLE, dir: 'archived-history' }

export function archivedHistoryCwd(tmpBase: string, ids: ArchivedIds = ARCHIVED_IDS): string {
  return path.join(tmpBase, 'projects', ids.dir)
}

const TURNS: Array<[string, string]> = [
  ['The seed list export drops the last item when a garden bed has more than 50 items. Can you find why?',
    'The export pages through items 50 at a time and stops when a page comes back full instead of short, so the 51st item starts a page that is never read.'],
  ['Fix it and add a test for 51 and 100 items.', 'Done. The loop now stops on a short page, and the new test covers 50, 51, 100 and 101 items.'],
  ['Does the CSV header still match what the garden planner imports?', ARCHIVED_LAST_ANSWER],
]

export async function writeArchivedHistory(tmpBase: string, ids: ArchivedIds = ARCHIVED_IDS): Promise<void> {
  const ARCHIVED_SESSION = ids.sid
  const cwd = archivedHistoryCwd(tmpBase, ids)
  await fs.mkdir(cwd, { recursive: true })
  const dir = path.join(tmpBase, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  await fs.mkdir(path.join(dir, ARCHIVED_SESSION, 'subagents'), { recursive: true })
  const start = Date.parse('2026-08-28T17:02:00.000Z')
  let n = 0
  const rows: Record<string, unknown>[] = []
  for (const [q, a] of TURNS) {
    rows.push({ type: 'user', sessionId: ARCHIVED_SESSION, uuid: `pw-arch-${n}`, timestamp: new Date(start + (n++) * 9000).toISOString(), cwd, message: { role: 'user', content: q } })
    rows.push({ type: 'assistant', sessionId: ARCHIVED_SESSION, uuid: `pw-arch-${n}`, timestamp: new Date(start + (n++) * 9000).toISOString(), cwd,
      message: { id: `msg_pw_arch_${n}`, role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: a }], stop_reason: 'end_turn' } })
  }
  // Bulk the archive can save on: a long table in a tool result.
  rows.splice(2, 0, { type: 'user', sessionId: ARCHIVED_SESSION, uuid: 'pw-arch-tool', timestamp: new Date(start + 4000).toISOString(), cwd,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_pw_arch', content: Array.from({ length: 300 }, (_, i) => `| ${i + 1} | SEED-${10000 + i * 7} | ${1 + (i % 5)} |`).join('\n') }] } })
  const main = path.join(dir, `${ARCHIVED_SESSION}.jsonl`)
  await fs.writeFile(main, rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
  await fs.writeFile(path.join(dir, ARCHIVED_SESSION, 'subagents', 'agent-pw1.jsonl'),
    Array.from({ length: 120 }, (_, i) => JSON.stringify({ type: 'assistant', sessionId: ARCHIVED_SESSION, uuid: `pw-sub-${i}`, message: { role: 'assistant', content: [{ type: 'text', text: `checked page ${i} ${'.'.repeat(80)}` }] } })).join('\n') + '\n')
  const old = start / 1000 + 60
  await fs.utimes(main, old, old)
  // A file's ctime cannot be set back, so the archive runs "61 days from now".
  // Both steps: compress and set the originals aside, then (the pass an hour later) remove them.
  const opts = { olderThanMs: 60 * 86_400_000, now: Date.now() + 61 * 86_400_000, isLive: (sid: string) => sid !== ARCHIVED_SESSION }
  const projects = path.join(tmpBase, '.claude', 'projects')
  const first = await archiveTranscripts([projects], opts)
  const second = await archiveTranscripts([projects], opts)
  if (first.sessions !== 1 || second.finalized !== 1) throw new Error(`archived history fixture: expected one archived session, got ${JSON.stringify({ first, second })}`)
}

export function archivedHistoryTask(nowIso: string, ids: ArchivedIds = ARCHIVED_IDS): Record<string, unknown> {
  const ARCHIVED_SESSION = ids.sid
  return {
    id: ids.task, title: ids.title, status: 'in_progress', phase: 'IN_PROGRESS', priority: 'none', project: 'Walnut', source: 'local',
    session_ids: [ARCHIVED_SESSION], active_session_ids: [], session_id: ARCHIVED_SESSION,
    session_status: { process_status: 'stopped', mode: 'bypass' },
    created_at: nowIso, updated_at: nowIso, description: '', summary: '', note: '', subtasks: [],
  }
}

export function archivedHistoryRecord(tmpBase: string, ids: ArchivedIds = ARCHIVED_IDS): Record<string, unknown> {
  return {
    claudeSessionId: ids.sid, taskId: ids.task, project: 'Walnut', process_status: 'stopped', mode: 'bypass',
    last_status_change: '2026-08-28T17:03:00.000Z', startedAt: '2026-08-28T17:02:00.000Z', lastActiveAt: '2026-08-28T17:03:00.000Z',
    messageCount: 6, cwd: archivedHistoryCwd(tmpBase, ids), title: `${ids.title} session`,
  }
}
