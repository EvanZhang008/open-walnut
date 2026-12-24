/**
 * Where the text of each part of the default instructions comes from, and so who says whether a change
 * of it changed a rule. Every block of the session context (prompt-blocks.ts) and every versioned block
 * kind (instruction-diff.ts BLOCK_KIND_IDS) is named here (tests/core/sessions/instruction-changes-guard.test.ts):
 *
 *  - `code`: Walnut's own text. Its sentences are in the snapshot the guard compares, and a rewording is
 *    marked in instruction-changes.ts.
 *  - `op`: text the user or an agent saves (USER.md, a role's instructions), marked at the save
 *    (`wording_only`, saved-wording.ts).
 *  - `setting`: the user's own switch or words in Settings. A change of one is always told: no mark.
 *  - `state`: what describes the task right now (`state` in prompt-blocks.ts), no instruction at all.
 */
export type InstructionSource = 'code' | 'op' | 'setting' | 'state';

export const INSTRUCTION_SOURCES: Readonly<Record<string, readonly InstructionSource[]>> = {
  'identity': ['code'],
  'task-state': ['state'],
  'own-notes': ['state'],
  'org-role': ['code'],
  'task-routing': ['code'],
  'core-instructions': ['code', 'op'],
  'tools': ['code'],
  'work-rules': ['code', 'setting'],
  'task-dir': ['state'],
  'where-work-lives': ['code'],
  'fleet': ['state'],
  'how-we-work': ['code'],
  'user-profile': ['code', 'op'],
  'demo': ['code'],
  'reply-language': ['code', 'setting'],
  'outward-language': ['code', 'setting'],
  'task-threads': ['code', 'setting'],
  'pure-leader': ['code', 'setting'],
};
