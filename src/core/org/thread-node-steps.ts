/**
 * A change this version makes of older cards by itself, node by node, after a server's start (thread-old-reads.ts, and the messages a card's words are:
 * which-message-name.ts). One step (`overNodes`) is:
 *
 *  - No node is read or written before its change is made: each door of the store waits for it (threads-store.ts oldReadsFirst), so nothing
 *    is unread on the way, and no write settles or reopens a card by what is not stored yet. The server goes through the other nodes itself.
 *  - The nodes' changes run one after another, each from a new turn of the loop, one somebody asks for before those nobody did.
 *  - With `keptIn` it is made once per home: that file is kept before the first card is changed, with the time and the nodes to do, and again at the
 *    end with those that failed. Cut short, the next start goes on, and finds nothing to do on a node that was done. A node made later is in no list.
 *    Where the nodes cannot be listed, the time alone is kept, and the next start lists them.
 *  - Without, it is made at every start, for what an older version wrote in between. Every card is looked at then: one the change left nothing to do on is
 *    told from what it stores, without comparing its words. One from before Requests had numbers stores no message to name, so it is gone through each time,
 *    in work that grows with its length alone, till its next write numbers it.
 *
 * Ids and counts in the log, never a word.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { oldReadsStart } from './threads-boot-arm.js';
import type { OrgThread } from './threads-model.js';

/** How the store reads and writes a node beside its own doors, which wait for the change. `write`: each thread of `ids` put as `put` gives it, on what is stored at that moment. */
export interface StepStore { nodes: () => Promise<string[]>; read: (node: string) => Promise<readonly OrgThread[]>; write: (node: string, ids: readonly string[], put: (t: OrgThread) => OrgThread) => Promise<void> }
interface State { since: string; left?: string[] }
type Begun = { since: string; left: Set<string> };
export interface NodeStep { given: (node: string, store: StepStore) => Promise<void> | undefined; all: (store: StepStore) => Promise<void>; /** The change of one card that comes back after its node had it (thread-swept-back.ts); none where the step is still to come, for it takes the card along. */ one: () => Promise<(t: OrgThread, now: number) => OrgThread> }
/** The loop is let go after this long, between two cards. */
const SLICE_MS = 10;
/** The end of the last change asked for, of any step: many nodes asked for at once never add their slices up in one turn of the loop. */
let line: Promise<void> = Promise.resolve();

/** `changeOf`: what makes a card of before the one it is to be, or null for a card that needs nothing. `what` says the change in the log. */
export function overNodes(x: { keptIn?: string; what: string; changeOf: (t: OrgThread, since: string, now: number) => ((t: OrgThread) => OrgThread) | null }): NodeStep {
  const stateFile = (): string => path.join(WALNUT_HOME, x.keptIn!);
  let begun: Promise<Begun | null> | null = null, start = 0, over = 0;
  const runs = new Map<string, Promise<void>>();
  /** A server's start asked for the change (threads-boot-arm.ts armOldReads), and it is not over. No other process makes it. */
  const armed = (): boolean => {
    const s = oldReadsStart();
    if (!s || s === over) return false;
    if (s !== start) { start = s; begun = null; runs.clear(); }
    return true;
  };
  const begin = async (store: StepStore): Promise<Begun | null> => {
    try {
      const kept = x.keptIn ? await readJsonFile<State | null>(stateFile(), null, { readErrors: 'throw' }) : null, since = kept?.since ?? new Date().toISOString();
      let left = kept?.left;
      if (!left) try { left = await store.nodes(); } finally { if (x.keptIn) await writeJsonFile(stateFile(), { since, left } satisfies State, { durable: true }); }
      if (!left.length) over = start;
      return { since, left: new Set(left) };
    } catch (err) {
      over = start;
      log.task.warn('org threads: a step over older cards waits for the next start', { step: x.what, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  };
  const change = async (node: string, since: string, store: StepStore): Promise<boolean> => {
    try {
      await yieldLoopTurn();
      const made = new Map<string, (t: OrgThread) => OrgThread>(), now = Date.now();
      let from = performance.now();
      for (const t of await store.read(node)) {
        if (performance.now() - from > SLICE_MS) { await yieldLoopTurn(); from = performance.now(); }
        const put = x.changeOf(t, since, now);
        if (put) made.set(t.id, put);
      }
      if (homeWritesStopped()) throw new Error('this server is stopping');
      if (made.size) await store.write(node, [...made.keys()], (t) => made.get(t.id)?.(t) ?? t);
      if (made.size) log.task.info(`org threads: older cards ${x.what}`, { node, cards: made.size });
      return true;
    } catch (err) {
      log.task.warn('org threads: a node keeps its older cards as they are until the next start', { step: x.what, node, error: err instanceof Error ? err.message : String(err) });
      return false;
    }
  };
  /** The change of `node`, made after the one before it in line or waited for; undefined for a node that has it. */
  const give = (node: string, s: Begun, store: StepStore): Promise<void> | undefined => {
    if (!s.left.has(node)) return undefined;
    let run = runs.get(node);
    if (!run) runs.set(node, line = run = line.then(() => change(node, s.since, store)).then((ok) => { if (ok) s.left.delete(node); }));
    return run;
  };
  return {
    one: async () => {
      const since = x.keptIn ? (await readJsonFile<State | null>(stateFile(), null, { readErrors: 'throw' }))?.since : new Date().toISOString();
      return (t, now) => (since && x.changeOf(t, since, now)?.(t)) || t;
    },
    given: (node, store) => (armed() ? (begun ??= begin(store)).then((s) => (s ? give(node, s, store) : undefined)) : undefined),
    all: async (store) => {
      if (!armed()) return;
      const s = await (begun ??= begin(store));
      // None left here may be the readers' doing: that it is done is still to be kept.
      if (!s || over === start) return;
      for (const node of [...s.left]) {
        // Only once nobody waits for another, so one asked for has at most the change under way before it.
        for (let last; last !== line;) await (last = line);
        await give(node, s, store);
      }
      if (x.keptIn) await writeJsonFile(stateFile(), { since: s.since, left: [...s.left] } satisfies State, { durable: true });
      if (!s.left.size) over = start;
    },
  };
}
