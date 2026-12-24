/**
 * What a session was told, when two servers tell it.
 *
 * A host's row is written by its host (session-row-owner.ts), and the told records of the notices
 * that ride its lines are host fields: `taskRoutingNoted` (instruction-notice.ts), `placeNoted`
 * (place-notice.ts), `outputModeHookAt` (hints/hint-send.ts) and `workspaceTold`
 * (workspaces/remake.ts). But the leader tells such a
 * session too: its queue, its compaction hook and its place notices. Its writes of those fields
 * were left out of the row (2026-11-24: 37 place records, 22 instruction records and 19 output mode
 * hook times in a day, and 18 workspace notices), so it told the same thing again at every line: one session got the same
 * folder move five times in 33 minutes, and the same rule change at 04:01, 07:18 and 13:00.
 *
 * So the leader keeps its own copy of each in a leader field (LEADER_TOLD_COPY), and a reader takes
 * what either copy says counts. The copy is written by renaming the field in the leader's write of a
 * host's row (session-tracker.ts applyUpdateToSession), so no writer needs to know whose row it is.
 * Every told record that rides a line has a copy here (tests/core/sessions/told-copies.test.ts).
 */
import type { SessionInstructionsNoted, SessionPlaceNoted, SessionRecord } from '../types.js'
import { HOOK_BOUNDARY_MS, answersBoundary, hintStateAtBoundary } from './hook-statement.js'

/** Each told record a host owns on its row, and the leader field the leader keeps its own copy in. */
export const LEADER_TOLD_COPY = {
  taskRoutingNoted: 'taskRoutingNotedByLeader',
  placeNoted: 'placeNotedByLeader',
  outputModeHookAt: 'outputModeHookAtByLeader',
  workspaceTold: 'workspaceToldByLeader',
} as const satisfies Partial<Record<keyof SessionRecord, keyof SessionRecord>>

export type ToldField = keyof typeof LEADER_TOLD_COPY

/**
 * Each host field that holds a told mark inside it (a `told` member of its type), the leader field
 * that keeps the leader's own mark of it, and what one mark is of (`id`: a newer record is told
 * again). 2026-12-13: the restart notice's `restartLoss.told`, written by the leader on a clouddev
 * row, was left out, so one reboot (12-12 22:27 UTC) was told again on every message for a day: 43
 * times in one session. A leader write of such a mark on a host's row is moved into its copy
 * (toldIntoLeaderCopies), so no writer needs to know whose row it is
 * (tests/core/sessions/told-copies.test.ts).
 */
export const LEADER_NESTED_TOLD = {
  restartLoss: { copy: 'restartToldByLeader', id: (v: NonNullable<SessionRecord['restartLoss']>) => v.at },
  // Told once per folder and reason, ever (org-own-folder.ts), whatever time a later failure stamps:
  // a success that clears the record leaves the mark, so the same conflict there is not said again.
  ownFolderMove: { copy: 'ownFolderMoveToldByLeader', id: (v: NonNullable<SessionRecord['ownFolderMove']>) => `${v.why}:${v.from}` },
} as const satisfies { [K in keyof SessionRecord]?: { copy: keyof SessionRecord; id: (v: NonNullable<SessionRecord[K]>) => string } }

type NestedToldField = keyof typeof LEADER_NESTED_TOLD

/** Whether the session was told of `row[field]`, by either server (its own mark, or the leader's copy). */
export function nestedToldOf(row: Partial<SessionRecord> | null | undefined, field: NestedToldField): boolean {
  const v = row?.[field] as ({ told?: boolean } & Record<string, unknown>) | undefined
  if (!v) return false
  if (v.told) return true
  const { copy, id } = LEADER_NESTED_TOLD[field]
  return (row as Record<string, unknown>)[copy] === (id as (x: unknown) => string)(v)
}

/** Whether the session was told of its restart loss, by either server (restart-notice.ts). */
export function restartToldOf(row: Partial<SessionRecord> | null | undefined): boolean {
  return nestedToldOf(row, 'restartLoss')
}

/** A write's told fields, and the told marks inside host fields, moved to the leader's copies (every other field as it was). */
export function toldIntoLeaderCopies<P extends Record<string, unknown>>(patch: P): P {
  let out: Record<string, unknown> | null = null
  for (const [field, copy] of Object.entries(LEADER_TOLD_COPY)) {
    if (!(field in patch)) continue
    out ??= { ...patch }
    out[copy] = out[field]
    delete out[field]
  }
  for (const [field, { copy, id }] of Object.entries(LEADER_NESTED_TOLD)) {
    const v = patch[field] as { told?: boolean } | undefined
    if (!v || v.told !== true) continue
    out ??= { ...patch }
    out[copy] = (id as (x: unknown) => string)(v)
    delete out[field]
  }
  return (out ?? patch) as P
}

/**
 * The leader's copies count only while a host judges the row: once it is the leader's own again
 * (session-tracker.ts takeSeedBack) the leader writes the row's own fields, and a copy from before
 * would stand for what it no longer holds.
 */
const copiesCount = (row: { judge?: SessionRecord['judge'] }) => row.judge === 'host'

type InstructionCopies = Partial<Pick<SessionRecord, 'taskRoutingNoted' | 'taskRoutingNotedByLeader' | 'judge'>>
type PlaceCopies = Partial<Pick<SessionRecord, 'placeNoted' | 'placeNotedByLeader' | 'judge'>>

/** The instruction records of a row: its own, then the leader's copy. */
export function instructionsToldCopies(row: InstructionCopies): SessionInstructionsNoted[] {
  return [row.taskRoutingNoted, copiesCount(row) ? row.taskRoutingNotedByLeader : undefined].filter((n): n is SessionInstructionsNoted => !!n)
}

/** The place records of a row, the leader's copy first: the leader is the one that tells a place (place-notice.ts). */
export function placeToldCopies(row: PlaceCopies): SessionPlaceNoted[] {
  return [copiesCount(row) ? row.placeNotedByLeader : undefined, row.placeNoted].filter((n): n is SessionPlaceNoted => !!n)
}

/** When a compaction hook last restated the output mode on this row, by either server. */
export function outputModeHookAtOf(row: Partial<Pick<SessionRecord, 'outputModeHookAt' | 'outputModeHookAtByLeader' | 'judge'>>): string | undefined {
  const times = [row.outputModeHookAt, copiesCount(row) ? row.outputModeHookAtByLeader : undefined].filter((t): t is string => !!t)
  return times.sort((a, b) => (Date.parse(b) || 0) - (Date.parse(a) || 0))[0]
}

/** Whether the session was told the workspace notice under `key`, by either server (workspaces/remake.ts). */
export function workspaceToldOf(row: Partial<Pick<SessionRecord, 'workspaceTold' | 'workspaceToldByLeader' | 'judge'>>, key: string): boolean {
  return row.workspaceTold === key || (copiesCount(row) && row.workspaceToldByLeader === key)
}

/**
 * The leader's own told state of a host's row once the host read a new compaction boundary (its
 * row change moved `lastCompactUuid`), applied to `next` where the leader writes that change
 * (session-tracker.ts applyHostChannelBatch). The host does this for a row it runs (place-notice.ts
 * notePlaceCompaction), but its writes of leader fields were left out, and it never sees the
 * leader's copies (2026-11-24: 24 rich-output resets and 3 hint states in a day): the summary
 * dropped the rich-output instruction and it was never sent again. As there:
 * - the output mode is "never told" again unless the compaction hook restated it for this boundary;
 * - a hint, the changed instructions or the place the hook stated for this boundary (made after the
 *   boundary before it, and close to this one) are carried onto it, so they are not told again.
 */
export function leaderToldAtBoundary(before: SessionRecord, next: SessionRecord, now = Date.now()): void {
  const boundary = next.lastCompactUuid
  if (!boundary || boundary === before.lastCompactUuid) return
  // An older boundary replayed after a newer one: nothing of it applies any more.
  if (before.lastCompactAt && next.lastCompactAt && Date.parse(next.lastCompactAt) <= Date.parse(before.lastCompactAt)) return
  // Measured from when the host read the boundary: its change may reach the leader much later (a replay).
  const readAt = Date.parse(next.lastCompactAt ?? '') || now
  // Close to that read either side (a hook may run just before or after it), and after the boundary before.
  const answered = (at: number, onLaunch = false) => answersBoundary(at, before.lastCompactAt, readAt, onLaunch) && Math.abs(readAt - at) < HOOK_BOUNDARY_MS
  const modeHookAt = outputModeHookAtOf(before)
  if (!answered(modeHookAt ? Date.parse(modeHookAt) : NaN)) delete (next as Partial<SessionRecord>).output_mode_injected
  const hintState = hintStateAtBoundary(before.hintState, boundary, (at) => answered(at))
  if (hintState) next.hintState = hintState
  for (const field of ['taskRoutingNotedByLeader', 'placeNotedByLeader'] as const) {
    const stated = before[field]
    if (!stated?.byHookAt || !answered(Date.parse(stated.byHookAt), stated.onLaunch)) continue
    const { prior: _prior, ...rest } = stated
    ;(next as unknown as Record<string, unknown>)[field] = { ...rest, compactUuid: boundary }
  }
}
