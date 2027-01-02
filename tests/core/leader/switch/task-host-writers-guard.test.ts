/**
 * Ratchet: every writer of a task field that carries a host (src/core/leader/switch/task-host-fields.ts)
 * is known, as every writer of the task's folder is (tests/core/sessions/task-cwd-host-guard.test.ts).
 * Each names hosts by the leader's names ('__local__' for its own machine), the names the leader
 * switch swaps (task-hosts.ts); a new writer fails here until it is checked to name hosts that way,
 * and a new host field fails the type ratchet (task-host-fields-ratchet.test.ts) until it is swapped.
 * The scan is tests/helpers/task-cwd-writes.ts: the task writers' patches, the variables and helpers
 * they are built from, spreads of takeoverPlace and nodeRecord.
 */
import { describe, expect, it } from 'vitest'
import { taskFieldWrites, taskFieldWritesIn } from '../../../helpers/task-cwd-writes'
import { TASK_HOST_FIELDS } from '../../../../src/core/leader/switch/task-host-fields.js'

/** The helpers whose spread writes a field (engine-switch-place.ts takeoverPlace, folder-record.ts nodeRecord). */
const HELPERS: Record<string, string[]> = { node_place: ['takeoverPlace', 'nodeRecord'], workspace: ['takeoverPlace'] }

/** Every writer today of each task field that holds a host, by file and call (the folder's are in its own guard). */
const KNOWN: Record<string, string[]> = {
  node_place: [
    'src/core/sessions/engine-switch-resume.ts updateTaskRaw',
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/quick-start.ts updateTaskRaw',
    'src/core/sessions/quick-start.ts updateTaskRaw',
    'src/core/sessions/task-start.ts updateTaskRaw via nodePlace',
    'src/core/transfer/move-unstarted.ts updateTaskRaw',
  ],
  workspace: [
    'src/core/sessions/engine-switch-resume.ts updateTaskRaw',
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/transfer/move-unstarted.ts updateTaskRaw',
    'src/core/workspaces/manager.ts updateTaskRaw',
    'src/core/workspaces/manager.ts updateTaskRaw',
  ],
  last_start: [
    // Says that a start the companion owed never was, or may have been: it names no host.
    'src/core/leader/start-late.ts updateTaskRaw',
    // The start of a session a host made while this leader was away: the host's key, as the leader drains it.
    'src/core/offline-merge/own-start-cut.ts updateTaskRaw',
    'src/core/routines/run-start-deps.ts updateTaskRaw',
    'src/core/sessions/start-queue.ts updateTaskRaw',
    'src/core/sessions/start-queue.ts updateTaskRaw',
    'src/core/sessions/task-start.ts updateTaskRaw',
    'src/core/sessions/task-start.ts updateTaskRaw',
    'src/core/sessions/task-start.ts updateTaskRaw',
  ],
  team_move: [
    'src/core/sessions/team-move.ts updateTaskRaw',
    'src/core/sessions/team-move.ts updateTaskRaw',
    'src/core/sessions/team-move.ts updateTaskRaw',
    'src/core/sessions/team-move.ts updateTaskRaw',
  ],
  owed_files: [
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/transfer/fetch-left-work.ts updateTaskRaw',
  ],
  start_move: [
    'src/core/sessions/team-move.ts updateTaskRaw',
    'src/core/transfer/move-unstarted.ts updateTaskRaw',
    'src/core/transfer/move-unstarted.ts updateTaskRaw',
    'src/core/transfer/move-unstarted.ts updateTaskRaw',
  ],
  // The host a start names in fixes_host, by the leader's names (host-relief.ts checkFixesHost).
  relief: [
    'src/core/sessions/host-relief.ts updateTaskRaw',
    'src/core/sessions/host-relief.ts updateTaskRaw',
    'src/core/sessions/host-relief.ts updateTaskRaw',
  ],
  start_host: [
    // The place a start named, by the leader's names (kept-start.ts normalizes it), and its end once the session is up.
    'src/core/sessions/kept-start.ts updateTaskRaw via keptStartFields() from src/core/sessions/task-start.ts',
    'src/core/sessions/kept-start.ts updateTaskRaw via usedUpStart() from src/core/offline-merge/own-start-cut.ts',
    'src/core/sessions/kept-start.ts updateTaskRaw via usedUpStart() from src/core/sessions/task-start.ts',
    'src/core/sessions/kept-start.ts updateTaskRaw via usedUpStart() from src/core/transfer/start-host.ts',
    'src/core/transfer/move-unstarted.ts updateTaskRaw',
  ],
  start_queue: [
    // Cleared: the task has the session its host made.
    'src/core/offline-merge/own-start-cut.ts updateTaskRaw',
    'src/core/routines/run-start-deps.ts updateTaskRaw',
    'src/core/routines/run-start-deps.ts updateTaskRaw',
    // A run this server's stop cut goes back in line: the entry this process took from the same store, as it stood.
    'src/core/routines/run-start-deps.ts updateTaskRaw',
    'src/core/sessions/mac-resume-hold.ts updateTaskRaw',
    // endOvertaken: a queued start whose words went to the session the task has now is cleared; no host is written.
    'src/core/sessions/start-queue.ts updateTaskRaw',
    // A start that waits says the machine it waits for now, as the companion's journal named it: nothing runs by it.
    'src/core/sessions/start-queue.ts updateTaskRaw',
    // drainNow: a wait asked during a restart gets its real reason; its hosts are the current row's own.
    'src/core/sessions/start-queue.ts updateTaskRaw',
    'src/core/sessions/start-queue.ts updateTaskRaw',
    'src/core/sessions/start-queue.ts updateTaskRaw',
    'src/core/sessions/start-queue.ts updateTaskRaw',
    'src/core/sessions/start-queue.ts updateTaskRaw',
    'src/core/sessions/task-start.ts updateTaskRaw',
    'src/core/transfer/move-unstarted.ts updateTaskRaw',
  ],
  engine_switch: [
    'src/core/sessions/engine-switch-records.ts updateTaskRaw',
    // noteMemoryLooked: the memory a done move had left was looked for once more; the record's hosts stay as they were.
    'src/core/sessions/engine-switch-records.ts updateTaskRaw',
    'src/core/sessions/engine-switch-restart.ts updateTaskRaw',
    'src/core/sessions/engine-switch-resume.ts updateTaskRaw',
    'src/core/sessions/engine-switch-resume.ts updateTaskRaw',
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    // resumeOne: a start the server died under is marked cut, and one whose stop is owed says why; the record's hosts stay as they were.
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    // callOff: a message handed to the current session leaves the cancelled switch once delivered, or the error says why not; no host is written.
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    // handOver: since when the new session is starting (starting_since), before it starts; no host is written.
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
  ],
  engine_fallback: [
    'src/core/offline-merge/apply-session.ts updateTaskRaw',
    'src/core/sessions/engine-switch-resume.ts updateTaskRaw',
    'src/core/sessions/engine-switch-watch.ts updateTaskRaw',
    'src/core/sessions/engine-switch.ts updateTaskRaw',
    'src/core/sessions/quick-start.ts updateTaskRaw via notes',
    'src/core/sessions/task-start.ts updateTaskRaw',
    'src/web/routes/engines.ts updateTaskRaw',
  ],
  routine_start: [
    'src/core/routines/run-start-deps.ts updateTaskRaw',
    'src/core/routines/run-start-deps.ts updateTaskRaw',
    'src/core/routines/run-start-deps.ts updateTaskRaw',
    'src/core/routines/run-start-deps.ts updateTaskRaw',
    // endOvertaken: the same write marks the current row's run started and drops `launch`, its one host.
    'src/core/sessions/start-queue.ts updateTaskRaw',
    'src/core/sessions/start-queue.ts updateTaskRaw via patch via droppedRoutine()',
  ],
  program_owner: [
    'src/web/routes/api-v1.ts addTaskIdempotently via createInput',
  ],
  // Written by an older version's Claude to Claude transfer only: read now, never written.
  transfer: [
  ],
}

describe('every write of a task field that carries a host is known', () => {
  it('the list covers each host field\'s task key (the folder\'s has its own guard)', () => {
    const tops = [...new Set(TASK_HOST_FIELDS.map((f) => f.at.split('.')[0]))].filter((k) => k !== 'cwd_place').sort()
    expect(Object.keys(KNOWN).sort()).toEqual(tops)
  })

  for (const [key, known] of Object.entries(KNOWN)) {
    it(`finds exactly the known writers of ${key}`, { timeout: 120_000 }, () => {
      expect(taskFieldWrites(key, HELPERS[key]).map((w) => `${w.file} ${w.fn}`).sort()).toEqual([...known].sort())
    })
  }

  it('catches a planted writer, through a variable or a helper too', () => {
    const planted = (key: string, code: string) => taskFieldWritesIn(key, 'src/core/planted.ts', code, HELPERS[key])
    expect(planted('last_start', "await updateTaskRaw(id, { last_start: { id: 'x', at, state: 'starting', host } })")).toHaveLength(1)
    expect(planted('start_queue', 'const patch = { start_queue: entry };\nawait updateTaskRaw(id, patch);')).toHaveLength(1)
    expect(planted('node_place', "await updateTaskRaw(id, { ...nodeRecord('cloud') })")).toHaveLength(1)
    expect(planted('workspace', 'await updateTaskRaw(id, (cur) => ({ ...takeoverPlace(cur, state, a, b) }))')).toHaveLength(1)
    // Another field's write is no write of this one.
    expect(planted('engine_switch', "await updateTaskRaw(id, { last_start: null, note: 'engine_switch' })")).toEqual([])
  })
})
