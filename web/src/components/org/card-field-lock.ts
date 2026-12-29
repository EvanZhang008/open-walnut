/**
 * What the words in a card's one reply field were begun for, from their first letter till a send of them is taken: one
 * hook for both kinds of card, the node's own (thread-card-field.tsx) and one of a task below (PoppedThreadCard.tsx).
 *
 * The lock (card-field-target.ts) and what he had before him as he began (words-begun.ts) are the WORDS', so they go
 * where the words go. At a send both leave the field with them, and what he types on is a new start with its own; a send
 * that failed brings them back. While a send is out the field may be drawn anew (its group folded and opened), stand in a
 * second copy of the card, or send again, so the words in it and the ones on their way are kept here by thread, never in
 * one drawing: a send that is taken only ever ends its own words.
 *
 * Both are kept beside the draft too, for a reload and for other windows: of the words in the field, else of the ones on
 * their way last, whose draft is stored till they are taken.
 * Guard: tests/web/card-field-lock.test.ts, tests/web/thread-below-card-field.test.ts.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { clearDraft, draftHolds, readDraftJson, shownDraft, subscribeDraft, writeDraftJson } from '@/utils/drafts';
import { lockOf, parsedLock, sameLock, sendTargetOf, type FieldLock, type OpenDecision } from './card-field-target';
import { cardDraftKey, cardTargetKey } from './thread-box-draft';
import { begunWith, forgetBegun, noteBegun, putBegun } from './words-begun';

/** Words of his: what they are for, what he had before him, and which were begun first (`n`). */
interface Words { lock: FieldLock; seen: ReturnType<typeof begunWith>; n: number }
/** One thread's field: the words in it (none: it is empty) and the ones on their way, oldest first. */
interface Field { now: Words | null; out: readonly Words[] }

const EMPTY: Field = { now: null, out: [] };
const fields = new Map<string, Field>();
/** The drawings of each field on the page, and which of them show words. */
const drawings = new Map<string, Map<object, boolean>>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
let serial = 0;

const storedLock = (id: string): FieldLock | null => parsedLock(readDraftJson<unknown>(cardTargetKey(id)));
/** The words kept in the drafts, with what they were begun for; `bare`: for words kept with no lock. */
const storedWords = (id: string, bare: FieldLock): Words | null =>
  (shownDraft(cardDraftKey(id)).trim() ? { lock: storedLock(id) ?? bare, seen: begunWith(cardDraftKey(id)), n: ++serial } : null);
/** The field now; drawn nowhere, its words are the stored ones. */
const fieldOf = (id: string): Field => {
  const f = fields.get(id) ?? EMPTY;
  return drawings.get(id)?.size ? f : { ...f, now: storedWords(id, lockOf(null)) };
};

function keepStored(id: string, f: Field): void {
  const w = f.now ?? f.out[f.out.length - 1], to = cardTargetKey(id), draft = cardDraftKey(id);
  if (!w) { if (readDraftJson<unknown>(to) !== undefined) clearDraft(to); forgetBegun(draft); return; }
  if (!sameLock(storedLock(id), w.lock)) writeDraftJson(to, w.lock);
  putBegun(draft, w.seen);
}
function put(id: string, f: Field): void {
  // Drawn nowhere, its words are the stored ones: none kept here for a drawing to come.
  const kept = drawings.get(id)?.size ? f : { ...f, now: null };
  if (kept.now || kept.out.length) fields.set(id, kept); else fields.delete(id);
  keepStored(id, f);
  for (const fn of [...listeners]) fn();
}

/** Whether the card's own field holds something of his (his last letters too, before the draft has them): it stays drawn beside the question `asked`, or he would not see it. Not words an earlier version kept here for that question: they go into its own field (thread-box-draft.ts wordsBackFrom). */
export function cardFieldHolds(id: string, asked: OpenDecision | null): boolean {
  const { now } = fieldOf(id), lock = now?.lock ?? parsedLock(readDraftJson<unknown>(cardTargetKey(id)));
  return (!!now || draftHolds(cardDraftKey(id))) && !(asked && lock && sameLock(lock, lockOf(asked)));
}

const answersOpen = (lock: FieldLock, open: OpenDecision | null): boolean => sendTargetOf(lock, open, { open: [] }).to === 'decision';
/** What words begun now are for: one answer to a question is on its way at a time, and what he types on follows it up. */
const beginsFor = (f: Field, open: OpenDecision | null): FieldLock => lockOf(open && f.out.some((w) => answersOpen(w.lock, open)) ? null : open);

/**
 * Words of a send that failed, joined with the ones in the field, whichever came back first: they are the answer when a
 * part of them is his answer to the question still open, or it would go as a reply and the question stay unanswered. Pure.
 */
export function joinedWords<W extends { lock: FieldLock; n: number }>(a: W, b: W, open: OpenDecision | null): W {
  const rank = (w: W) => (w.lock.to === 'reply' ? 0 : answersOpen(w.lock, open) ? 2 : 1);
  return rank(a) !== rank(b) ? (rank(a) > rank(b) ? a : b) : a.n < b.n ? a : b;
}

/**
 * `open`: the decision open on the card now. `had`: what he has before him now (words-begun.ts noteBegun).
 * `bare`: what words an earlier version kept with no lock were for.
 */
export function useFieldLock(id: string, open: OpenDecision | null, had: () => { box: Parameters<typeof noteBegun>[2]; card?: Parameters<typeof noteBegun>[3]; drewTo?: string | undefined }, bare: FieldLock) {
  const me = useRef({}).current;
  const now = useRef({ open, had });
  now.current = { open, had };
  // Words kept from before this drawing: the field has them as it is first drawn.
  const [showing, setShowing] = useState(() => {
    const kept = shownDraft(cardDraftKey(id)).trim() ? storedWords(id, bare) : null;
    if (kept && !fields.get(id)?.now) fields.set(id, { now: kept, out: fields.get(id)?.out ?? [] });
    return !!kept;
  });
  const shows = useRef(showing);
  const snapshot = () => fields.get(id) ?? EMPTY;
  const f = useSyncExternalStore(subscribe, snapshot, snapshot);
  // Before its composer first says its words (onWords), an effect of a child.
  useLayoutEffect(() => {
    const all = drawings.get(id) ?? new Map<object, boolean>();
    drawings.set(id, all.set(me, shows.current));
    return () => {
      all.delete(me);
      // Drawn anew in the same moment, it is the same field; drawn nowhere, its words are the stored ones.
      setTimeout(() => { if (all.size) return; const was = fields.get(id); if (was?.out.length) fields.set(id, { ...was, now: null }); else fields.delete(id); }, 0);
    };
  }, [id, me]);
  useEffect(() => {
    const at = fields.get(id) ?? EMPTY;
    // The stored lock agrees with the field: none beside an empty one.
    if (at.now || (!at.out.length && !shownDraft(cardDraftKey(id)).trim())) keepStored(id, at);
  }, [id]);
  // Written in another tab, window or device: the field follows it while it has words. Taken away there: words here keep theirs.
  useEffect(() => subscribeDraft(cardTargetKey(id), () => {
    const at = fields.get(id);
    if (!at?.now || at.out.length) return;
    const lock = storedLock(id);
    if (!lock) keepStored(id, at);
    else if (!sameLock(lock, at.now.lock)) { fields.set(id, { ...at, now: { ...at.now, lock } }); for (const fn of [...listeners]) fn(); }
  }), [id]);
  const last = f.now ?? f.out[f.out.length - 1];
  return {
    /** The draft key of the field. */
    key: cardDraftKey(id),
    /** What the words in the field are for, or, none in it, the ones on their way last. */
    lock: last?.lock ?? null,
    /** What the words in the field now are for; none in it: null. */
    begun: f.now?.lock ?? null,
    /** The field has words, or some are on their way. */
    words: !!last,
    /** This drawing's field shows words, any way they came. */
    showing,
    /** What a send, or an option pressed beside the field, is for as he presses. */
    at: (): FieldLock => { const g = fieldOf(id); return g.now?.lock ?? beginsFor(g, now.current.open); },
    /** He has typed on. */
    typing: () => !!fieldOf(id).now,
    /** The field shows `value` now, any way it came: his keys, dictation, another window, a send that failed. */
    onWords: (value: string) => {
      const has = !!value.trim(), all = drawings.get(id), was = shows.current;
      shows.current = has;
      all?.set(me, has);
      setShowing(has);
      const g = fields.get(id) ?? EMPTY;
      // Emptied: free again. Another drawing that empties late, or starts empty, ends no words of this one.
      if (!has) { if (was && g.now && ![...(all?.values() ?? [])].some(Boolean)) put(id, { ...g, now: null }); return; }
      if (g.now) return;
      const { box, card, drewTo } = now.current.had(), draft = cardDraftKey(id);
      // Beside words on their way what is stored is theirs.
      const lock = (g.out.length ? null : storedLock(id)) ?? beginsFor(g, now.current.open);
      if (g.out.length) forgetBegun(draft);
      noteBegun(draft, value, box, card, drewTo);
      put(id, { ...g, now: { lock, seen: begunWith(draft), n: ++serial } });
    },
    /** Sends the words in the field: they are on their way till `run` says whether they were taken. Not taken, they are the field's again. */
    send: async (run: () => Promise<boolean>): Promise<boolean> => {
      const g = fieldOf(id), mine: Words = g.now ?? { lock: beginsFor(g, now.current.open), seen: null, n: ++serial };
      put(id, { now: null, out: [...g.out, mine] });
      let ok = false;
      try { ok = await run(); return ok; } finally {
        const at = fieldOf(id);
        put(id, { now: ok ? at.now : at.now ? joinedWords(at.now, mine, now.current.open) : mine, out: at.out.filter((w) => w !== mine) });
      }
    },
  };
}
