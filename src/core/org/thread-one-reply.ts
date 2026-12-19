/**
 * Walnut's own merges of his threads: the title a kept thread takes once other questions merged into
 * it (titledForAll), and the node's apart that no merge of Walnut's crosses (walnutMayMerge; review
 * 2026-12-16). Once also "one reply, one card" (threads_each_question: two cards of his questions that
 * one reply answered became one, mergeOneReply), removed with each question's own thread on 2026-12-19:
 * only the agent files his messages.
 */
import { THREAD_TITLE_MAX, type OrgThread, type ThreadsFile } from './threads-model.js';
import { keptApartPair } from './thread-one-matter.js';

const TITLE_JOIN = ' \u00b7 ';

/**
 * The kept thread's title once other questions merged into it: each question's title, in the order
 * he asked (review 2026-11-26: a card holding two unrelated questions read as the earliest alone).
 * It stays Walnut's stand-in unless the node wrote every one of them, so the status question still
 * asks the node for one title that covers the card. Titles that say the same are named once.
 * `all`: the threads as they were before the merge, the kept one first. Pure.
 */
export function titledForAll(file: ThreadsFile, all: ReadonlyArray<Pick<OrgThread, 'id' | 'title' | 'titled'>>): ThreadsFile {
  if (all.length < 2) return file;
  const seen = new Set<string>();
  const titles = all.map((t) => t.title.replace(/\s+/g, ' ').trim()).filter((t) => {
    const key = t.toLowerCase();
    if (!t || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (titles.length < 2) return file;
  const share = Math.floor((THREAD_TITLE_MAX - TITLE_JOIN.length * (titles.length - 1)) / titles.length);
  const cut = (t: string): string => (t.length <= share ? t : `${t.slice(0, Math.max(1, share - 1)).trimEnd()}\u2026`);
  const title = titles.map(cut).join(TITLE_JOIN).slice(0, THREAD_TITLE_MAX);
  const nodeWroteAll = all.every((t) => t.titled);
  return {
    ...file,
    threads: file.threads.map((t) => {
      if (t.id !== all[0].id) return t;
      // A title held for the kept question alone (titleHeld) names only that one: it goes with the old title.
      const { titled: _titled, titleHeld: _held, ...rest } = t;
      return { ...rest, title, ...(nodeWroteAll ? { titled: true } : {}) };
    }),
  };
}

/**
 * Whether Walnut, as its own writer, may merge `from` into `into`: never a pair the node kept apart
 * (either side's `apart.from` names the other), and never a thread on either side carrying an `apart`
 * the node or he wrote (a word that it is a subject of its own; an `apart` by 'agent', a model's
 * `different`, holds only for its pair). Every Walnut merge of his threads asks it
 * (tests/core/org/thread-followup-joins-doors-guard.test.ts). Pure.
 */
export function walnutMayMerge(from: Pick<OrgThread, 'id' | 'apart'>, into: Pick<OrgThread, 'id' | 'apart'>): boolean {
  if (keptApartPair(from, into)) return false;
  return ![from, into].some((t) => !!t.apart && t.apart.by !== 'agent');
}
