/**
 * Organize, "Compact replies": every thread of the node that holds two or more replies he has not
 * seen gets them combined into one (thread-compact-run.ts compactNode, the asked threshold), written
 * from the prompt in force. Each compact is taken back on its own (the Compact routes' undo, named
 * by the `at` each `compacted` row carries, so an Undo of this run never takes off a newer record).
 * A run over the whole node is never his own ask for one thread: the replies of a compact he undid
 * stay a box each (`undone`), in the run and in the preview's count alike.
 *
 * With Compact not in force (experiment threads_compact, or the boxed card it draws on) the action
 * answers `{ off: 'threads_compact' }` and changes nothing.
 */
import { COMPACT_ASKED_MIN } from '../thread-compact.js';
import { COMPACT_PROMPT_DEFAULT, compactNode, compactOn, compactRunCounts, type CompactRun } from '../thread-compact-run.js';
import type { OrgThread } from '../threads-model.js';
import { guardWrite } from './guards.js';
import { NEVER_ALWAYS, type OrganizeAction } from './types.js';

export type CompactResult = CompactRun | { off: 'threads_compact' };

/**
 * What a run would combine now: the threads, and the replies in them, by the run's own rule
 * (thread-compact-run.ts compactRunCounts). A thread whose only replies to combine are ones he undid
 * is not counted, and the replies he undid are counted on no thread. Pure.
 */
export function compactCounts(threads: readonly OrgThread[], now: number): { threads: number; replies: number } {
  return compactRunCounts(threads, now, COMPACT_ASKED_MIN);
}

export const compactAction: OrganizeAction = {
  id: 'compact',
  name: 'Compact replies',
  line: 'Turn 2 or more replies you have not seen under one question into one card. It stays yours to acknowledge.',
  promptDefault: COMPACT_PROMPT_DEFAULT,
  never: [...NEVER_ALWAYS, 'Does not touch a reply you have seen.', 'Deletes no original reply.'],
  undo: 'each',
  counts: ['threads', 'replies'],
  async preview(_node, shared) {
    if (!(await compactOn())) return { threads: 0, replies: 0 };
    return compactCounts((await shared.file()).threads, shared.now);
  },
  async run(node, input): Promise<CompactResult> {
    if (!(await compactOn())) return { off: 'threads_compact' };
    const now = input.now ?? Date.now();
    // The three rules on each write, under the node's lock (a compact adds its record and nothing else).
    // No `own`: a compact he undid stays undone.
    return compactNode(node, { min: COMPACT_ASKED_MIN, by: input.by, prompt: input.prompt, now, guard: (before, after) => guardWrite(before, after, { now }) });
  },
};
