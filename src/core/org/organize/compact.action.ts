/**
 * Organize, "Compact replies": the threads that hold two or more replies he has not seen, whose agent is
 * asked to write the one reply that says them all (thread_compact with its own text). Until it answers,
 * and for good when it leaves a card, each reply stays a box of its own. Replies of a compact he undid
 * are left out (thread-compact.ts compactPlan), unless he presses Compact on that very card (`own`). With Compact not in force (experiment threads_compact,
 * or the boxed card it draws on) there is nothing to ask.
 */
import { compactOn } from '../thread-compact-run.js';
import { COMPACT_ASKED_MIN, compactPlan } from '../thread-compact.js';
import { sharedAnswers } from '../thread-view.js';
import { NEVER_ALWAYS, type OrganizeAction } from './types.js';

export const COMPACT_PROMPT_DEFAULT = [
  'He has two or more unread replies of yours on each card below, and wants one to read instead of them.',
  'Write that one: where it stands now first, then what changed on the way.',
  'Keep every number, path, link and decision of the newest reply. Leave a card whose replies say separate things.',
].join(' ');

export const compactAction: OrganizeAction = {
  id: 'compact',
  name: 'Compact replies',
  line: 'Ask each agent to write one reply in place of 2 or more you have not seen on one card.',
  promptDefault: COMPACT_PROMPT_DEFAULT,
  how: 'Call: thread_compact {"thread":"<th-...>","keep":"combined","text":"<your one reply>"}.',
  never: [...NEVER_ALWAYS, 'No reply is deleted: the earlier ones stay in the card, with an Undo, and all of it is still yours to read.'],
  on: compactOn,
  cards(file, ctx) {
    const shared = sharedAnswers(file.threads);
    return file.threads.filter((t) => !t.closed && !t.movedTo && !compactPlan(t, shared, ctx.now, COMPACT_ASKED_MIN, t.id === ctx.own).why);
  },
};
