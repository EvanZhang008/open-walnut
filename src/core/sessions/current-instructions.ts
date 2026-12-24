/**
 * The parsed default instructions a session is measured against (session-context.ts
 * defaultInstructions, parsed by instruction-diff.ts), for the notice diff (instruction-notice.ts).
 */
import { parseInstructions, type Parsed } from './instruction-diff.js'
import { defaultInstructions, INSTRUCTION_TASK_FIELDS, type InstructionTask } from './session-context.js'
import { promptInputsKey } from './prompt-inputs.js'
import { currentUserProfile } from './user-profile-context.js'
import { readMark } from './instruction-wording.js'
import type { WordingMark } from './instruction-changes.js'

/** The marks kept with the user's own text a task's instructions carry: USER.md's and its role's instructions' (saved-wording.ts). */
export function savedWordingFor(task: InstructionTask): WordingMark[] {
  const role = (task.org_instructions?.wording ?? []).map(readMark).filter((m): m is WordingMark => !!m)
  return [...(currentUserProfile().wording ?? []), ...role]
}

/**
 * Worked out once per task row while neither the row nor any other input of the prompt
 * (prompt-inputs.ts promptInputsKey: the switches, the user's profile, the languages) changed. The
 * host slice asks for every active session's task at every build, and building and hashing that
 * text, about 27 KB per session, was most of a build's garbage (2026-12-05: 17 of 35 MB per build
 * for 105 sessions). Only for a row the caller never edits (the store's own: a write replaces a
 * row, never edits one), as the slice's other per-row memos (host-slice.ts heavyOf).
 */
const memo = new WeakMap<InstructionTask, { key: string; stamp: Stamp; parsed: Parsed }>()
/** Prompts built and parsed (memo misses), for tests: a build of an unchanged slice builds none. */
let built = 0
export function _currentInstructionsBuiltForTesting(): number { return built }

/**
 * The values of some fields of a row, to find that a row a memo trusted nobody edits was edited in
 * place after all: the memo is then not used (a nested value is compared by identity: a write replaces it).
 */
export type Stamp = readonly unknown[]
export const stampOf = <T extends object>(row: T, fields: readonly (keyof T)[]): Stamp => fields.map((f) => row[f])
export const sameStamp = (a: Stamp, b: Stamp): boolean => a.length === b.length && a.every((v, i) => v === b[i])

/**
 * `rowIsReadOnly`: `task` is a row nobody edits. Trusted only so far as its fields still read as they did.
 */
export function currentInstructionsOf(task: InstructionTask, rowIsReadOnly: boolean): Parsed {
  if (!rowIsReadOnly) return parseInstructions(defaultInstructions(task), true)
  const key = promptInputsKey()
  const stamp = stampOf(task, INSTRUCTION_TASK_FIELDS)
  const hit = memo.get(task)
  if (hit && hit.key === key && sameStamp(hit.stamp, stamp)) return hit.parsed
  built += 1
  const parsed = parseInstructions(defaultInstructions(task), true)
  memo.set(task, { key, stamp, parsed })
  return parsed
}
