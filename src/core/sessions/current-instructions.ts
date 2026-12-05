/**
 * The parsed default instructions a session is measured against (session-context.ts
 * defaultInstructions, parsed by instruction-diff.ts), for the notice diff (instruction-notice.ts).
 */
import { parseInstructions, type Parsed } from './instruction-diff.js'
import { defaultInstructions, type InstructionTask } from './session-context.js'
import { promptInputsKey } from './prompt-inputs.js'

/**
 * Worked out once per task row while neither the row nor any other input of the prompt
 * (prompt-inputs.ts promptInputsKey: the switches, the user's profile, the languages) changed. The
 * host slice asks for every active session's task at every build, and building and hashing that
 * text, about 27 KB per session, was most of a build's garbage (2026-12-05: 17 of 35 MB per build
 * for 105 sessions). Only for a row the caller never edits (the store's own: a write replaces a
 * row, never edits one), as the slice's other per-row memos (host-slice.ts heavyOf).
 */
const memo = new WeakMap<InstructionTask, { key: string; parsed: Parsed }>()
/** Prompts built and parsed (memo misses), for tests: a build of an unchanged slice builds none. */
let built = 0
export function _currentInstructionsBuiltForTesting(): number { return built }

export function currentInstructionsOf(task: InstructionTask, rowIsReadOnly: boolean): Parsed {
  if (!rowIsReadOnly) return parseInstructions(defaultInstructions(task), true)
  const key = promptInputsKey()
  const hit = memo.get(task)
  if (hit?.key === key) return hit.parsed
  built += 1
  const parsed = parseInstructions(defaultInstructions(task), true)
  memo.set(task, { key, parsed })
  return parsed
}
