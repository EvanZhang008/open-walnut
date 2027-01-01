/**
 * The changes of older cards every install makes by itself, at a server's start: one ordered list (SHAPES), each step made through
 * the one change of the store and its way back (thread-one-shape-run.ts), so it has the same copy, numbers and checks as by hand.
 *
 *  - A step of the list is made once per install: its dry run, then at once its write. The write copies each node first
 *    (org/threads-before-wip), reads it back and counts it again: a node whose numbers do not add up is not written and keeps
 *    its copy (`refused`), as is one the dry run cannot read; every other node goes on. Those left are tried again at the next
 *    start, alone, never in a loop; one whose task has no threads any more is dropped from them. A node written and then
 *    counted otherwise than written is put back at once by the way back of that write, named, and tried again too.
 *  - A node one step leaves is passed by the steps after it in that start, and left for them too; every other node goes
 *    on through every step, so one task that cannot be written holds back no other.
 *  - A card whose messages have no number yet can take no message of a step: its node is left for that step alone, and tried again
 *    at the next start. The steps after it go on there, for a card beside it may have its numbers.
 *  - A card is changed only where it, each of its Requests, what is unread and what waits for him stand as before; any other stays as it
 *    is for good, and is counted (`kept_status`).
 *  - What is done is kept in STATE with the step's time, the nodes left and each run's numbers and node ids (no word of a
 *    card), so a start cut short goes on, a step done is never made twice, and what a run did can be read afterwards. A 409 of a run under way (one by hand, or the copies being packed) is no failure: the next start tries.
 *  - A step lands with its dry run only, by hand (thread-one-shape-v1.ts). It goes into SHAPES in a commit of its own once the lead
 *    has seen its numbers on his install; until then it waits in AWAITING_NOD and no install makes it by itself.
 *  - The read marks of older cards (thread-old-reads.ts) are number one of what every install makes by itself, and run before
 *    these, from the same start (thread-answers.ts).
 *
 * Only the primary, with Threads on. Ids and counts in the log, never a word.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { isFollower } from '../server-role.js';
import { threadsOnNow } from './keeps-threads.js';
import { ShapeRefused, runOneShape, takeOneShapeBack } from './thread-one-shape-run.js';
import type { ShapeCounts } from './thread-one-shape.js';
import { threadTaskIds } from './threads-store.js';
import type { ShapeStep } from './thread-one-shape-steps.js';

/** The steps every install makes by itself, in order. A step goes in only after the lead's nod on its dry run's numbers. */
export const SHAPES: readonly ShapeStep[] = [
  // Every card gets its Requests as records. The lead saw its dry run.
  'in_request',
  // A waiting decision stored with no id gets one, so a press on it is his pick (thread-ask-ids.ts). Before question_words, which leaves one with none.
  'ask_ids',
  // A waiting question gets the words its card shows over it in its own message (thread-question-words.ts).
  'question_words',
];
/*
 * The steps that are to follow, once the lead has nodded to their numbers on his install, and the order they need:
 *   old_texts, asks_filed, said_once, asked_time, earlier_notes, summary_reply, decision_pairs, message_ids.
 * `old_texts` is the first: it gives the messages of an older card their numbers by the rule an ordinary write gives them
 * (thread-requests-write.ts withNumbers), and every step that stores a message puts it under a number. Release 0.6.53 with Threads on alone
 * stored none, and there the steps after it found nothing to do (2027-01-01: 193 of 382 made-up cards kept a summary no message says).
 * None of them may go into a release before the one from which threads_request_response is on for every install: until then an install may
 * have no Requests, and a step made there counts as made for good. They come with that release or a later one.
 */
/** Steps that landed with their dry run only and wait for the lead's nod before they go into SHAPES, each with why it waits. */
export const AWAITING_NOD: Readonly<Partial<Record<ShapeStep, string>>> = {};

/** One start's run of a step, in numbers and node ids only: what the lead or anyone reads afterwards in STATE. */
interface Run {
  at: string; nodes: number; to_write: number; written: number; refused: string[];
  /** Written, read back otherwise than written, and so taken back (`back`), or left as written when that failed too. */
  unlike: string[]; back: string[]; /** Cards left as they are, for where they or a Request of theirs stand would be otherwise. */ kept_status?: number; before: ShapeCounts; after: ShapeCounts;
}
interface Made { at: string; left?: string[]; /** The last runs, oldest first. */ runs?: Run[] }
interface State { version: 1; made: Partial<Record<ShapeStep, Made>> }
const STATE = 'org/threads-shapes.json', stateFile = (): string => path.join(WALNUT_HOME, STATE);

let list: readonly ShapeStep[] = SHAPES;
/** Tests only: another list. */
export const _shapesForTesting = (steps: readonly ShapeStep[] | null): void => { list = steps ?? SHAPES; };

/** What one start did of each step: written nodes, refused ones, or why nothing ran. */
export type ShapesDone = Array<{ step: ShapeStep; written: number; refused: number; left: number } | { step: ShapeStep; waits: string }>;

/** Each step of the list not made yet on this install, made now, one after another. It never throws. */
export async function makeShapes(): Promise<ShapesDone> {
  const out: ShapesDone = [];
  if (!list.length || !threadsOnNow() || isFollower()) return out;
  let state: State;
  try { state = await readJsonFile<State>(stateFile(), { version: 1, made: {} }, { readErrors: 'throw' }); }
  catch (err) { log.task.warn('org threads: the changes of older cards wait for the next start', { error: errorOf(err) }); return out; }
  // Nodes a step before left in this start: the steps after it pass them by, and keep them left for the next start.
  const held = new Set<string>();
  for (const step of list) {
    const was = state.made[step];
    if (was && !was.left?.length) continue;
    try {
      // A node left whose task has no threads any more is dropped: asked for, it would refuse the whole run at every start.
      const every = new Set(await threadTaskIds()), wanted = was?.left ? was.left.filter((n) => every.has(n)) : [...every];
      if (was?.left && was.left.length !== wanted.length) log.task.info('org threads: nodes left for a step are gone', { step, gone: was.left.length - wanted.length });
      const passed = wanted.filter((n) => held.has(n)).sort(), nodes = wanted.filter((n) => !held.has(n));
      if (!nodes.length) {
        state.made[step] = { at: was?.at ?? new Date().toISOString(), ...(passed.length ? { left: passed } : {}), ...(was?.runs ? { runs: was.runs } : {}) };
        await writeJsonFile(stateFile(), state, { durable: true });
        out.push({ step, written: 0, refused: 0, left: passed.length });
        continue;
      }
      const only = was?.left || passed.length ? { nodes } : {};
      const dry = await runOneShape({ dryRun: true, step, by: 'walnut', ...only });
      const wrote = dry.nodes.to_write ? await runOneShape({ dryRunAt: dry.at, step, by: 'walnut', ...only }) : dry;
      // Refused by the dry run (a file that cannot be read) or by the write (numbers that do not add up): both are tried again.
      const refused = [...new Set([...dry.refused_nodes, ...(wrote.dry_run ? [] : wrote.refused_nodes)])].sort();
      // Written and counted again otherwise than written: put back at once by the way back of this write, and tried again.
      const unlike = wrote.dry_run ? [] : [...wrote.unlike_nodes].sort(), back = unlike.length ? await takenBack(step, unlike, wrote.at) : [];
      // A card whose messages have no number yet is not done: the step is tried there again, and the steps after it go on.
      const unnumbered = [...new Set(wrote.unnumbered_nodes)].sort(), again = [...new Set([...refused, ...back, ...passed])];
      const left = [...new Set([...again, ...unnumbered])].sort();
      const written = (wrote.dry_run ? 0 : wrote.nodes.written) - back.length;
      const run: Run = { at: wrote.at, nodes: dry.nodes.all, to_write: dry.nodes.to_write, written, refused, unlike, back, ...(wrote.status_otherwise.count ? { kept_status: wrote.status_otherwise.count } : {}), before: wrote.before, after: wrote.after };
      state.made[step] = { at: wrote.at, ...(left.length ? { left } : {}), runs: runsKept([...(was?.runs ?? []), run]) };
      await writeJsonFile(stateFile(), state, { durable: true });
      out.push({ step, written, refused: again.length - passed.length, left: left.length });
      log.task.info('org threads: older cards changed by a step every install makes', { step, written, refused: refused.length, back: back.length, unlike: unlike.length, passed: passed.length, unnumbered: unnumbered.length });
      // One counted otherwise that could not be put back stays as written: the steps after it pass it by too.
      for (const n of [...again, ...unlike]) held.add(n);
    } catch (err) {
      const why = err instanceof ShapeRefused ? err.code : 'failed';
      out.push({ step, waits: why });
      log.task.warn('org threads: a step of older cards waits for the next start', { step, why, error: errorOf(err) });
      break;
    }
  }
  return out;
}

const RUNS_KEPT = 10;
/** The newest runs of a step; past the limit one that wrote nothing goes first, so a node tried at each start never pushes out what a run did. */
function runsKept(runs: readonly Run[]): Run[] {
  const out = [...runs];
  while (out.length > RUNS_KEPT) out.splice(Math.max(0, out.findIndex((r) => !r.written)), 1);
  return out;
}

/** The way back of one write, on the nodes named, dry run first as by hand; the nodes taken back, or none when it could not. */
async function takenBack(step: ShapeStep, nodes: string[], written: string): Promise<string[]> {
  try {
    const dry = await takeOneShapeBack(nodes, { dryRun: true, step, written, by: 'walnut' });
    await takeOneShapeBack(nodes, { dryRunAt: dry.at, step, written, by: 'walnut' });
    return nodes;
  } catch (err) {
    log.task.warn('org threads: nodes counted otherwise after a write stay as written', { step, nodes, error: errorOf(err) });
    return [];
  }
}

/** What went wrong, by kind: a refusal's own words (ids and counts), else only the error's name, as a parse error may quote a card. */
const errorOf = (err: unknown): string => (err instanceof ShapeRefused ? err.message : err instanceof Error ? err.name : typeof err);
