/**
 * A second copy, in this browser's own storage, of the words the server has not taken: the page that
 * holds them can go (a crash, a closed window, the app quit) and they are still there.
 *
 * It is written while a person types on (hooks/useNoteContent.ts keepTyped), when a save fails, is refused
 * or meets another writer, when a text is held (hooks/useNoteGone.ts) and when an editor goes with words
 * unsaved (departed-note-save.ts), and goes when those words are in the note or beside it. While the page
 * lives nothing reads it; the next page brings back what a page that is gone left (recover-unsaved.ts).
 *
 * A page can go with its save out, so a copy may outlive the save that put its words in the note, by days.
 * It then says nothing new, and merged into a note that changed since it would put old text back. So it
 * names the saves its words went out in, and the one they go out in next, before that is sent: the page
 * that finds the copy asks the server about each before anything else.
 *
 * IndexedDB: a note can be larger than all of localStorage may hold. One record per owner (an editor, a
 * text on its way, a held text), so none of them ever takes another's away.
 *
 * A write to IndexedDB is answered later, and a page that is going gets no later. So as the page goes, or
 * is hidden (a phone ends a hidden page without another word), the editors keep what is typed
 * (`keepAsPageGoes`), and every copy IndexedDB has not confirmed is also written to localStorage, which takes
 * it in that very call. It is the same record under the same key: the next page reads both places and
 * takes the newer one, and whatever ends a copy ends it in both.
 */
import { createKeyedIdbStore, type KeyedIdbAdapter } from '@/cache/keyed-idb-store';
import { log } from '@/utils/log';
import { sameText, TEXT_NOT_KNOWN, type SaveId, type SentText } from './unsaved-words';

/** Words not in their note, and the version they were typed on. */
export interface UnsavedCopy {
  /** The note's path, or a field's own key. */
  path: string;
  md: string;
  base: string | null;
  hash: string | null;
  /** Other texts of this note held before this one (HeldDraft.older). */
  older?: string[];
  /** The saves whose answer the page did not have, oldest first. */
  sent?: SentCopy[];
  /** There were more of them than a copy names. */
  sentMore?: true;
  /**
   * `md` was read the quick way (quickMarkdown): its body is in the editor's spelling. This is what the
   * editor makes of `base`'s body untouched, so what the person changed can be told from what is only
   * spelled another way (wordsOf in recover-unsaved.ts).
   */
  loadedAs?: string;
  /** The note was being renamed to this path, and the answer was not in. */
  to?: string;
  updatedAt: number;
  /** Its key in storage. */
  key: string;
}

/** Saves that carried one text of the note. */
export interface SentCopy {
  saves: SaveId[];
  /** What the text was. Left out: it has every word of the copy. null: longer ago, and not kept. */
  text?: string | null;
  /** Another writer's lines went with it, so the note it made is not `text` alone. */
  merged?: true;
}

type Words = Pick<UnsavedCopy, 'md' | 'base' | 'hash' | 'older' | 'to' | 'loadedAs'> & {
  sent?: readonly SentText[];
  /** The id the next save of these words, or of them with more, goes out under. */
  next?: SaveId;
};

/**
 * In an outage each pause in the typing sends one more text, each as long as the note. Both limits are our
 * own choice, to keep a copy small: the first text (it may have landed before the server went) and the last
 * two, and the last 40 ids, about a minute of an outage. What is not named here can cost a note beside this
 * one, never words, and never puts old text back.
 */
const KEPT_TEXTS = 3;
const KEPT_IDS = 40;
function sentOf({ md, sent = [], next }: Words): Pick<UnsavedCopy, 'sent' | 'sentMore'> {
  const all = sent.map((s, i): SentCopy => ({
    saves: s.saves ?? [],
    ...(sameText(s.text, md) ? {} : { text: s.text !== TEXT_NOT_KNOWN && (i === 0 || i > sent.length - KEPT_TEXTS) ? s.text : null }),
    ...(s.text === s.landed ? {} : { merged: true }),
  }));
  if (next) all.push({ saves: [next] });
  let room = KEPT_IDS;
  let more = sent.some((s) => s.text === TEXT_NOT_KNOWN && !s.saves?.length);
  const kept = all.reverse().map((s) => {
    const saves = room > 0 ? s.saves.slice(-room) : [];
    room -= saves.length;
    more ||= saves.length < s.saves.length;
    return { ...s, saves };
  }).filter((s) => s.saves.length || typeof s.text === 'string').reverse();
  return { ...(kept.length ? { sent: kept } : {}), ...(more ? { sentMore: true } : {}) };
}

const store = createKeyedIdbStore<UnsavedCopy>({ dbName: 'walnut-unsaved-notes', storeName: 'copies', maxRecords: 200 });
const CHANNEL = 'walnut-unsaved-notes';
/** How long another page has to say it is alive. One that is frozen does not: its words are then saved twice over, never lost. */
const ANSWER_MS = 400;

let PAGE = Math.random().toString(36).slice(2, 12);
/** The page this tab had before this one: a reload, or null. */
let pageBefore: string | null = null;
try {
  pageBefore = sessionStorage.getItem(CHANNEL);
  sessionStorage.setItem(CHANNEL, PAGE);
} catch { /* no storage: every copy is another tab's */ }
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

// ── The page goes ──
const LEAVING = 'walnut-unsaved-notes-leaving:';
/** A copy in localStorage. `gone`: written as its page ended for good, so nobody need be asked whether it is alive. */
type LeavingCopy = UnsavedCopy & { gone?: true };
/** Each owner's newest copy, until IndexedDB has it. */
const unconfirmed = new Map<string, UnsavedCopy>();
let endedForGood = false;

/** Written when this returns; false: there is no room, or no storage. */
function writeLeaving(copy: UnsavedCopy): boolean {
  // The words are what must fit. Without the texts sent, or the one they were typed on (an empty one takes
  // no room), they may go beside the note instead of into it.
  const lean = { ...copy, ...(copy.sent ? { sent: copy.sent.map((s) => (s.text ? { ...s, text: null } : s)) } : {}) };
  for (const c of [copy, lean, { ...lean, base: copy.base && null, ...(copy.loadedAs === undefined ? {} : { loadedAs: '' }) }]) {
    try {
      const text = JSON.stringify({ ...c, ...(endedForGood ? { gone: true } : {}) } satisfies LeavingCopy);
      localStorage.setItem(LEAVING + copy.key, text);
      if (localStorage.getItem(LEAVING + copy.key) === text) return true;
    } catch { /* no room for all of it */ }
  }
  return false;
}
function dropLeaving(key: string): void {
  try { localStorage.removeItem(LEAVING + key); } catch { /* no storage, so nothing in it */ }
}
function leavingCopies(): Map<string, LeavingCopy> {
  const out = new Map<string, LeavingCopy>();
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i) ?? '');
  } catch { /* no storage */ }
  for (const k of keys) {
    if (!k.startsWith(LEAVING)) continue;
    try {
      const copy = JSON.parse(localStorage.getItem(k) ?? 'null') as LeavingCopy | null;
      if (typeof copy?.md === 'string' && typeof copy.path === 'string') out.set(k.slice(LEAVING.length), copy);
    } catch { /* this one cannot be read, the others can */ }
  }
  return out;
}

const editors = new Set<() => void>();
/** `keep` runs as the page goes or is hidden: it keeps (keepCopy) what its editor holds unsaved, before it returns. */
export function keepAsPageGoes(keep: () => void): () => void {
  listenForTheEnd();
  editors.add(keep);
  return () => { editors.delete(keep); };
}
function pageGoes(): void {
  for (const keep of editors) {
    try { keep(); } catch (err) { log.warn('notes', 'the words of an editor could not be kept as the page goes', { error: String(err) }); }
  }
  for (const copy of unconfirmed.values()) {
    if (!writeLeaving(copy)) log.warn('notes', 'unsaved words could not be kept as the page goes', { path: copy.path, length: copy.md.length });
  }
}
let listening = false;
function listenForTheEnd(): void {
  if (listening || typeof window === 'undefined' || typeof window.addEventListener !== 'function' || typeof document === 'undefined') return;
  listening = true;
  window.addEventListener('pagehide', (e) => { endedForGood = !e.persisted; pageGoes(); });
  window.addEventListener('pageshow', () => { endedForGood = false; });
  // A page that ends is hidden right after its `pagehide`: nothing was typed in between.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && !endedForGood) pageGoes(); });
}

let channel: BroadcastChannel | null = null;
/** Answer the pages that ask who is alive: only a page with a copy has anything to say. */
function answerWhoAsks(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (e: MessageEvent) => { if ((e.data as { ask?: boolean } | null)?.ask) channel?.postMessage({ alive: PAGE }); };
}

/** The time of the last copy, never the same twice: it tells one copy of an owner from the next. */
let wroteAt = 0;

/** Keep `words` of the note at `path` for `owner`, in place of its earlier copy. */
export function keepCopy(owner: string, path: string, words: Words): void {
  notSlow(owner);
  mine.add(owner);
  answerWhoAsks();
  listenForTheEnd();
  const key = keyOf(owner);
  wroteAt = Math.max(Date.now(), wroteAt + 1);
  const record: UnsavedCopy = {
    key, path, md: words.md, base: words.base, hash: words.hash, updatedAt: wroteAt, ...sentOf(words),
    ...(words.older?.length ? { older: words.older } : {}), ...(words.to ? { to: words.to } : {}),
    ...(words.loadedAs !== undefined ? { loadedAs: words.loadedAs } : {}),
  };
  void write(owner, record);
}

function write(owner: string, record: UnsavedCopy): Promise<void> {
  const { key } = record;
  unconfirmed.set(owner, record);
  return next(async () => {
    await store.housekeep();
    await store.put(key, record);
    // A storage that refuses a write says so to nobody else, and still has the copy before this one.
    const inStore = (await store.getMany([key]))[0]?.updatedAt === record.updatedAt;
    if (unconfirmed.get(owner) !== record) return; // a newer one follows, or it was let go
    refused = !inStore && !writeLeaving(record);
    if (refused) throw new Error('not in storage');
    if (inStore) { unconfirmed.delete(owner); dropLeaving(key); }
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
  if (!mine.delete(owner)) return;
  unconfirmed.delete(owner);
  dropLeaving(keyOf(owner));
  void next(() => store.delete(keyOf(owner)));
}

/** The copies pages that are gone left, oldest first. */
export async function copiesLeft(): Promise<UnsavedCopy[]> {
  await tail;
  const leaving = leavingCopies();
  const pageOf = (key: string): string => key.slice(0, key.indexOf(' '));
  const keys = [...new Set([...await store.keysWithPrefix(''), ...leaving.keys()])].filter((k) => pageOf(k) !== PAGE);
  if (!keys.length) return [];
  const gone = new Set([...leaving].filter(([, c]) => c.gone).map(([k]) => pageOf(k)));
  const alive = new Set<string>();
  // Nobody to wait for after a reload: the words are back before the person types on.
  if (typeof BroadcastChannel !== 'undefined' && keys.some((k) => !gone.has(pageOf(k)))) {
    const ask = new BroadcastChannel(CHANNEL);
    ask.onmessage = (e: MessageEvent) => { const page = (e.data as { alive?: string } | null)?.alive; if (page) alive.add(page); };
    ask.postMessage({ ask: true });
    await new Promise((r) => { setTimeout(r, ANSWER_MS); });
    ask.close();
  }
  return (await newest(keys.filter((k) => gone.has(pageOf(k)) || !alive.has(pageOf(k))))).sort((a, b) => a.updatedAt - b.updatedAt);
}
/** The copies under `keys` as they are now, each from the place that has the newer one. */
async function newest(keys: string[]): Promise<UnsavedCopy[]> {
  const leaving = leavingCopies();
  const stored = await store.getMany(keys);
  return keys.map((k, i): UnsavedCopy | null => {
    const [a, b] = [stored[i] ?? null, leaving.get(k) ?? null];
    return a && b ? (b.updatedAt >= a.updatedAt ? b : a) : a ?? b;
  }).filter((c) => c !== null);
}
/** Is `copy` still there? Another page may have brought it back since it was read. */
export const isLeft = async (copy: UnsavedCopy): Promise<boolean> => (await newest([copy.key])).some((c) => c.updatedAt === copy.updatedAt);

/** Was `copy` left a moment ago by another tab? That one may be loading again too, and its person goes on typing there. */
export const leftByAnotherTab = (copy: UnsavedCopy): boolean => !copy.key.startsWith(`${pageBefore} `) && Date.now() - copy.updatedAt < 5_000;

let taken = 0;
/** This page has `copy` from here on, and says so when others look for copies. The copy as it is kept now: the same one when there is no room for it. */
export async function takeOver(copy: UnsavedCopy): Promise<UnsavedCopy> {
  const owner = `back:${++taken}`;
  const record = { ...copy, key: keyOf(owner) };
  mine.add(owner);
  answerWhoAsks();
  listenForTheEnd();
  await write(owner, record);
  if (refused) { forgetOwner(record.key); return copy; }
  await dropLeftCopy(copy);
  return record;
}
/** The copy under `key` is nobody's in this page any more. */
function forgetOwner(key: string): void {
  for (const owner of mine) if (keyOf(owner) === key) { mine.delete(owner); unconfirmed.delete(owner); }
}

/** One page at a time takes copies over, where pages can agree on it (https and localhost): two would put the same words in twice. */
export async function oneAtATime(run: () => Promise<void>): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.locks) await run();
  else await navigator.locks.request(CHANNEL, run);
}

/**
 * `copy` has a new owner in this page (whose own copy, if it needs one, is written first). When that one
 * found no room the old copy stays, until the words are where they belong: `settled`.
 */
export function dropLeftCopy(copy: UnsavedCopy, settled = false): Promise<void> {
  return next(async () => {
    if (refused && !settled) return;
    forgetOwner(copy.key);
    dropLeaving(copy.key);
    await store.delete(copy.key);
  });
}

/** Test seam: another storage. */
export function setCopiesAdapterForTests(adapter: KeyedIdbAdapter<UnsavedCopy> | null): void {
  store.setAdapter(adapter);
}
/** Test seam: this page is gone, and what it left is another's from here on. */
export function newPageForTests(): void {
  mine.clear();
  unconfirmed.clear();
  editors.clear();
  endedForGood = false;
  refused = false;
  wroteAt = 0;
  pageBefore = PAGE;
  for (const owner of [...slow.keys()]) notSlow(owner);
  PAGE = Math.random().toString(36).slice(2, 12);
}
/** Test seam: every write asked for so far is done. */
export const copiesSettled = (): Promise<unknown> => tail;
