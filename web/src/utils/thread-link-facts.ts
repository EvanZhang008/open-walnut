/**
 * What the renderer knows about thread ids written in text (experiment thread_id_links): whether
 * they link at all, and what an earlier click learned about each one. Nothing here asks the server:
 * an id is resolved only on a click (components/org/ThreadLinkOpener.tsx), so a chat that names a
 * hundred ids makes no request until one is clicked. A found id keeps its title (the link's hover)
 * and its holder. An id no thread has is drawn as plain text and asked again only after MISSING_MS
 * (a thread made a moment later, a lookup that ran on a replica: the fact says so itself when that
 * time is over, so the id is a link again without waiting for something else to draw it); one whose task was deleted is drawn
 * so until a later click finds it (a click on it still asks). A lookup that failed is never kept: the
 * next click asks again.
 *
 * What was learned about a missing or gone id survives a reload as the page's other view choices do
 * (2026-12-16, a walk on the deployed build: after a refresh a deleted task's thread was a normal link
 * again and took another click to say the same): the app hands in its memory (keepThreadLinkFacts,
 * utils/thread-link-memory.ts, the page's view memory), read once when it is handed in, never per link.
 *
 * Dependency-free but for the entity-label store (also dependency-free): the markdown test tier
 * runs this in a bare node env. What a render reads here is noted with the labels it read, so a
 * change tells the surfaces that drew that id and ends the cached renders that hold it
 * (stores/entity-label-store.ts LabelReads): one id's lookup draws no other chat's rows. The switch
 * is read by every render that holds a thread id (utils/id-links.ts asks it last), and tells those.
 */
import { noteLinkFactRead, noteLinkFactsChanged, noteLinkFactsResetForTesting } from '../stores/entity-label-store';

export interface ThreadFound { node: string; title?: string; closed?: boolean }

/** What a link to a thread whose task was deleted says: its hover, and the note of the click. */
export const THREAD_TASK_GONE = "This thread's task no longer exists";
/** What a link to a thread no task holds says at the pointer. */
export const THREAD_GONE_HINT = 'No task holds this thread any more';

export const MISSING_MS = 30_000;
/** The switch as a render reads it: no id is shaped like this. */
const SWITCH_KEY = 'thread-links:on';
let on = false;
const found = new Map<string, ThreadFound>();
/** What a lookup found nothing for the id said: when, and whether that was because its task is gone. */
export interface ThreadMissing { at: number; gone: boolean }
const missing = new Map<string, ThreadMissing>();
/** The end of each id's MISSING_MS, when its readers draw it as a link again. */
const ends = new Map<string, ReturnType<typeof setTimeout>>();

function endsLater(id: string, fact: ThreadMissing, now: number): void {
  const before = ends.get(id);
  if (before) clearTimeout(before);
  ends.delete(id);
  if (fact.gone) return;
  const timer = setTimeout(() => {
    ends.delete(id);
    if (missing.get(id) !== fact) return;
    // The wall clock was set back while this waited: the id still reads as missing, so its readers
    // are told when that is over, not now (told now they would draw it missing, and never again).
    const at = Date.now();
    if (holds(fact, at)) endsLater(id, fact, at);
    else noteLinkFactsChanged([id]);
  }, Math.max(0, fact.at + MISSING_MS - now));
  // In a bare node env (the markdown tests) a timer still waiting must not hold the process open.
  (timer as unknown as { unref?: () => void }).unref?.();
  ends.set(id, timer);
}

/** Where the missing ids are kept across a reload: the page's view memory, handed in by the app. */
export interface ThreadLinkMemory {
  /** Every id kept, with what was kept for it (checked here: an older build's or a bad value is passed over). */
  read(): ReadonlyArray<readonly [string, unknown]>;
  /** Keep `fact` for `id`; undefined forgets it. */
  write(id: string, fact: ThreadMissing | undefined): void;
}
let memory: ThreadLinkMemory | null = null;

export const isThreadMissing = (v: unknown): v is ThreadMissing =>
  !!v && typeof v === 'object' && typeof (v as ThreadMissing).at === 'number' && typeof (v as ThreadMissing).gone === 'boolean';

/** Whether a kept fact still holds: a deleted task's always, an id no thread has for MISSING_MS. */
const holds = (m: ThreadMissing | undefined, now: number): m is ThreadMissing => m !== undefined && (m.gone || now - m.at < MISSING_MS);

/** The switch (thread_id_links), set by the app (ThreadLinkOpener.tsx); off, no thread id links. */
export function setThreadLinksOn(next: boolean): void {
  if (on === next) return;
  on = next;
  noteLinkFactsChanged([SWITCH_KEY]);
}

export function threadLinksOn(): boolean {
  noteLinkFactRead(SWITCH_KEY);
  return on;
}

/** The memory what is learned goes to (null: this load only); what it holds is taken in now. */
export function keepThreadLinkFacts(next: ThreadLinkMemory | null, now = Date.now()): void {
  memory = next;
  if (!next) return;
  const changed: string[] = [];
  for (const [id, v] of next.read()) {
    // What this load learned already is newer than what the memory kept.
    if (!isThreadMissing(v) || !holds(v, now) || found.has(id) || missing.has(id)) continue;
    const fact = { at: v.at, gone: v.gone };
    missing.set(id, fact);
    endsLater(id, fact, now);
    changed.push(id);
  }
  if (changed.length) noteLinkFactsChanged(changed);
}

/** What a lookup said: the thread's holder, null for an id no thread has, 'gone' for one whose task was deleted. */
export function noteThreadLookup(id: string, hit: ThreadFound | null | 'gone', now = Date.now()): void {
  const before = found.get(id);
  if (hit && hit !== 'gone') {
    const wasMissing = missing.delete(id);
    if (wasMissing) memory?.write(id, undefined);
    found.set(id, hit);
    if (!wasMissing && before && before.title === hit.title && before.node === hit.node && before.closed === hit.closed) return;
  } else {
    const gone = hit === 'gone';
    const same = holds(missing.get(id), now) && missing.get(id)!.gone === gone;
    found.delete(id);
    const fact = { at: now, gone };
    missing.set(id, fact);
    endsLater(id, fact, now);
    memory?.write(id, fact);
    if (same) return;
  }
  noteLinkFactsChanged([id]);
}

export function threadFound(id: string): ThreadFound | undefined {
  noteLinkFactRead(id);
  return found.get(id);
}

/** An id a lookup found no thread for, a short while ago, or one whose task was deleted. */
export function threadIdMissing(id: string, now = Date.now()): boolean {
  noteLinkFactRead(id);
  return holds(missing.get(id), now);
}

/** A missing id whose thread was found on a task that was deleted since. */
export function threadIdGone(id: string, now = Date.now()): boolean {
  return threadIdMissing(id, now) && missing.get(id)!.gone;
}

export function resetThreadLinkFactsForTesting(): void {
  on = false;
  memory = null;
  found.clear();
  missing.clear();
  for (const timer of ends.values()) clearTimeout(timer);
  ends.clear();
  noteLinkFactsResetForTesting();
}
