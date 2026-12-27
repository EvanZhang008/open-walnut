/**
 * A second copy, in this browser's own storage, of the words the server has not taken: the page that
 * holds them can go (a crash, a closed window, the app quit) and they are still there.
 *
 * It is written when a save fails, is refused or meets another writer, when a text is held
 * (hooks/useNoteGone.ts) and when an editor goes with words unsaved (departed-note-save.ts), and goes
 * when those words are in the note or beside it. While the page lives nothing reads it; the next page
 * brings back what a page that is gone left (recover-unsaved.ts).
 *
 * IndexedDB: a note can be larger than all of localStorage may hold. One record per owner (an editor, a
 * text on its way, a held text), so none of them ever takes another's away.
 */
import { createKeyedIdbStore, type KeyedIdbAdapter } from '@/cache/keyed-idb-store';
import { log } from '@/utils/log';

/** Words not in their note, and the version they were typed on. */
export interface UnsavedCopy {
  /** The note's path, or a field's own key. */
  path: string;
  md: string;
  base: string | null;
  hash: string | null;
  /** Other texts of this note held before this one (HeldDraft.older). */
  older?: string[];
  updatedAt: number;
  /** Its key in storage. */
  key: string;
}

type Words = Pick<UnsavedCopy, 'md' | 'base' | 'hash' | 'older'>;

const store = createKeyedIdbStore<UnsavedCopy>({ dbName: 'walnut-unsaved-notes', storeName: 'copies', maxRecords: 200 });
const CHANNEL = 'walnut-unsaved-notes';
/** How long another page has to say it is alive. One that is frozen does not: its words are then saved twice over, never lost. */
const ANSWER_MS = 400;

let PAGE = Math.random().toString(36).slice(2, 12);
const keyOf = (owner: string): string => `${PAGE} ${owner}`;

/** The owners with a copy, so the usual save, which left none, touches no storage. */
const mine = new Set<string>();
/** Writes and removals run in the order they were asked for. */
let tail: Promise<unknown> = Promise.resolve();
const next = (step: () => Promise<unknown>): Promise<void> => {
  const run = tail.then(step).then(() => undefined, (err) => { log.warn('notes', 'the copy of unsaved words could not be written', { error: String(err) }); });
  tail = run;
  return run;
};

/** The last copy could not be written (no room): what a page that is gone left stays then. */
let refused = false;

let channel: BroadcastChannel | null = null;
/** Answer the pages that ask who is alive: only a page with a copy has anything to say. */
function answerWhoAsks(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (e: MessageEvent) => { if ((e.data as { ask?: boolean } | null)?.ask) channel?.postMessage({ alive: PAGE }); };
}

/** Keep `words` of the note at `path` for `owner`, in place of its earlier copy. */
export function keepCopy(owner: string, path: string, words: Words): void {
  notSlow(owner);
  mine.add(owner);
  answerWhoAsks();
  const key = keyOf(owner);
  const record: UnsavedCopy = {
    key, path, md: words.md, base: words.base, hash: words.hash, ...(words.older?.length ? { older: words.older } : {}), updatedAt: Date.now(),
  };
  void next(async () => {
    await store.housekeep();
    await store.put(key, record);
    // A storage that refuses a write says so to nobody else.
    refused = !(await store.keysWithPrefix(key)).length;
    if (refused) throw new Error('not in storage');
  });
}

/** How long a save may stay unanswered before its words have a copy: the page can go while it is out. */
const SLOW_MS = 1_000;
/** A copy of `words` once their save has been out for a second; call the answer when it is settled. */
export function keepCopyIfSlow(owner: string, path: string, words: Words): () => void {
  notSlow(owner);
  const t = setTimeout(() => keepCopy(owner, path, words), SLOW_MS);
  slow.set(owner, t);
  return () => { if (slow.get(owner) === t) notSlow(owner); };
}
/** One per owner, and it goes with the owner's copy: a copy written after the words changed hands is nobody's to drop, and would bring them back. */
const slow = new Map<string, ReturnType<typeof setTimeout>>();
function notSlow(owner: string): void { clearTimeout(slow.get(owner)); slow.delete(owner); }

/** The words `owner` had are in the note, beside it, let go, or another owner's (whose copy is written first). */
export function dropCopy(owner: string): void {
  notSlow(owner);
  if (mine.delete(owner)) void next(() => store.delete(keyOf(owner)));
}

/** The copies pages that are gone left, oldest first. */
export async function copiesLeft(): Promise<UnsavedCopy[]> {
  await tail;
  const keys = (await store.keysWithPrefix('')).filter((k) => !k.startsWith(`${PAGE} `));
  if (!keys.length) return [];
  const alive = new Set<string>();
  if (typeof BroadcastChannel !== 'undefined') {
    const ask = new BroadcastChannel(CHANNEL);
    ask.onmessage = (e: MessageEvent) => { const page = (e.data as { alive?: string } | null)?.alive; if (page) alive.add(page); };
    ask.postMessage({ ask: true });
    await new Promise((r) => { setTimeout(r, ANSWER_MS); });
    ask.close();
  }
  const found = await store.getMany(keys.filter((k) => !alive.has(k.slice(0, k.indexOf(' ')))));
  return found.filter((c): c is UnsavedCopy => c !== null).sort((a, b) => a.updatedAt - b.updatedAt);
}

/** `copy` has a new owner in this page (whose own copy, if it needs one, is written first). */
export function dropLeftCopy(copy: UnsavedCopy): Promise<void> {
  return next(async () => { if (!refused) await store.delete(copy.key); });
}

/** Test seam: another storage. */
export function setCopiesAdapterForTests(adapter: KeyedIdbAdapter<UnsavedCopy> | null): void {
  store.setAdapter(adapter);
}
/** Test seam: this page is gone, and what it left is another's from here on. */
export function newPageForTests(): void {
  mine.clear();
  for (const owner of [...slow.keys()]) notSlow(owner);
  PAGE = Math.random().toString(36).slice(2, 12);
}
/** Test seam: every write asked for so far is done. */
export const copiesSettled = (): Promise<unknown> => tail;
