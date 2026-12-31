/**
 * Every host a task row names (Task in core/types.ts and the types it nests), for the leader
 * switch's task-hosts step (task-hosts.ts): each names a machine by the leader's names, '__local__'
 * (or '', 'local') for the leader's own machine, so a switch between machines swaps them. The
 * ratchet tests/core/leader/switch/task-host-fields-ratchet.test.ts reads the Task type and fails on
 * a property named like a host that is in neither list here, so a new host field cannot be missed.
 */

export interface TaskHostField {
  /** The object that holds the host, as a path in the task's payload. */
  at: string
  /** Its key there. */
  key: string
  /** The host is bound to a folder: one in the old data home follows the leader (stays `__local__`). */
  folder?: (obj: Record<string, unknown>) => unknown
  /** A `__local__` here carries the stamp of the machine that wrote it (`machine`, folder-record.ts). */
  stamped?: true
  /** No host in the object means this machine (it is moved like an explicit `__local__`). */
  absentIsLocal?: true
}

export const TASK_HOST_FIELDS: readonly TaskHostField[] = [
  // The task's recorded folder (sessions/folder-record.ts) and where a VP, lead or router itself runs.
  { at: 'cwd_place', key: 'host', folder: (o) => o.cwd, stamped: true },
  { at: 'node_place', key: 'host', stamped: true },
  // Its isolated workspace, the host it left it for, and who asked a start it holds.
  { at: 'workspace', key: 'host', folder: (o) => o.root ?? o.cwd },
  { at: 'workspace.left', key: 'to_host' },
  { at: 'workspace.pending_start.caller_job', key: 'host' },
  { at: 'workspace.pending_start.caller_program', key: 'host' },
  // Its starts: the last one, a queued one (its host, the host it asked for, its routine's, its asker's).
  { at: 'last_start', key: 'host' },
  { at: 'start_host', key: 'host', folder: (o) => o.cwd },
  { at: 'start_host.copy_of', key: 'host', folder: (o) => o.cwd },
  { at: 'start_move', key: 'host' },
  // The overloaded host it is to relieve.
  { at: 'relief', key: 'host' },
  { at: 'start_queue', key: 'host' },
  { at: 'start_queue.params', key: 'host' },
  { at: 'start_queue.routine', key: 'host' },
  { at: 'start_queue.caller_program', key: 'host' },
  { at: 'routine_start.launch', key: 'host' },
  // Its engine switch or move, and the fallback engine's note ("absent = this machine").
  { at: 'engine_switch', key: 'from_host' },
  { at: 'engine_switch.to', key: 'host' },
  // A team move's target, and the lost host that still holds files of it.
  { at: 'team_move', key: 'host' },
  { at: 'owed_files', key: 'from_host' },
  { at: 'engine_fallback', key: 'host', absentIsLocal: true },
  // The outside program that created it, and a transfer's transcript stage.
  { at: 'program_owner', key: 'host' },
  { at: 'transfer.stage', key: 'host' },
]

/** Properties named like a host that name no machine: never swapped, with why. */
export const TASK_HOST_NAMES_NOT_MACHINES: Readonly<Record<string, string>> = {
  'start_host': 'the object that holds the host (start_host.host above)',
  'engine_switch.from_host_lost': 'when and why the old host could not be reached: no host in it',
  'start_queue.wait_for_host': 'a flag: the start waits for a machine with a `@tag` (its host fields hold the selector)',
  'result_report.host': "'local' marks a report a person made on the leader, whichever machine leads",
  'status_report.source_host': "'local' marks a status a person set on the leader, whichever machine leads",
  'ask_answered.waited.ask.source_host': 'the same mark, on the report a question he answered had waited in',
  'asks_answered.waited.ask.source_host': 'the same mark, on the report a question he answered had waited in',
}

/** A field's id in the switch's record (`<at>.<key>`). */
export const fieldId = (f: TaskHostField): string => `${f.at}.${f.key}`
