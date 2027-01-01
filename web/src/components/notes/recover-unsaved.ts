/**
 * Bring back the words a page that is gone left unsaved (unsaved-copies.ts): each text goes into its
 * note as it would have from the page itself (departed-note-save.ts): merged with the note as it is
 * now, or beside it when the same lines changed. What cannot be saved is held for when the note is
 * opened. A field's text goes to the field, open or not (useNoteGone.ts giveFieldText).
 *
 * A copy whose words a save did put in the note says nothing new, however the note reads by now: someone
 * may have written on, taken a line out or deleted it. So the server is asked about its saves first
 * (`whatLanded`), and only words it never took go anywhere: into the note they were typed in, whatever
 * its name is by now (`placeOf`), and never into another one.
 *
 * One rule for every text of a copy: it gets its new owner in this page first (which writes a copy of
 * its own before anything else), and only then the old copy goes.
 *
 * The server's answer can take a while, and the person types on in the note they reloaded: words not in it
 * then would come in over what was typed, on the same line. So a note that is opened shows them from the
 * start (`wordsLeftFor`), as it shows any text still on its way to it, and what is typed on waits for the answer.
 */
import { createNote, fetchNoteContent, fetchNotesList, noteSaveLanded } from '@/api/notes-v2';
import { KEEP_SAVING_LIMIT_MS, untilAnswered } from '@/api/keep-saving';
import { dropHeld, giveFieldText, hadFromStart, heldDraft, heldPaths, isFieldKey, keepAllBeside, keepBeside, setHeld } from '@/hooks/useNoteGone';
import { log } from '@/utils/log';
import { typedOverSource } from '@/utils/markdown-copy-source';
import { sameNote } from '@/utils/markdown-same-note';
import { leftText, saveLeftText, type LeftText, type OutSave } from './departed-note-save';
import { copiesLeft, dropLeftCopy, isLeft, leftByAnotherTab, oneAtATime, takeOver, type SentCopy, type UnsavedCopy } from './unsaved-copies';
import { joinFrontmatter, noteIdOf, splitFrontmatter } from './frontmatter';
import { noteProtectionOf } from '@/components/notes/locked-note';
import { hasText, sameText, TEXT_NOT_KNOWN, UNREAD_HASH, type SentText } from './unsaved-words';

/** A text that is in a note of its own now, and why: the same lines changed, the note was deleted, or that is all it was ever going to be. */
export interface KeptBeside { path: string; beside: string; why: 'changed' | 'deleted' | 'apart' }
/** `where` settles once the text is in its note, beside it (named) or held. */
type Handed = { where: Promise<KeptBeside | null> };

/** Words to bring back, and the version they go on from (no version: they go beside the note). `sent`: texts that may be the note by now. */
type Text = Pick<UnsavedCopy, 'md' | 'base' | 'hash'> & { sent?: string[] };

/** The server gives a save's first answer again for 30 days (src/core/offline-merge/ledger.ts LEDGER_TTL_MS). A day less, for clocks that differ. */
const ANSWERS_KEPT_MS = 29 * 24 * 60 * 60_000;
const read = (p: string) => untilAnswered(() => fetchNoteContent(p).catch((err) => {
  if ((err as { status?: unknown } | null)?.status === 404) return null;
  throw err;
}), Date.now() + KEEP_SAVING_LIMIT_MS);

const wordsKnown = new WeakMap<UnsavedCopy, string>();
/**
 * The copy's words as a save would write them: the note's own bytes on every line the person did not change. No
 * editor is at hand to load the result, so it is made from the texts alone (markdown-copy-source.ts) and compared
 * with what was typed line by line; where the two do not say the same, it is what was typed, in the editor's
 * spelling (as for a save).
 */
function wordsOf(copy: UnsavedCopy): string {
  const { md, base, loadedAs } = copy;
  if (loadedAs === undefined || base === null) return md;
  let words = wordsKnown.get(copy);
  if (words === undefined) {
    const { frontmatter, body } = splitFrontmatter(md);
    const kept = typedOverSource(splitFrontmatter(base).body, loadedAs, body);
    wordsKnown.set(copy, words = sameNote(kept, body) ? joinFrontmatter(frontmatter, kept) : md);
  }
  return words;
}

/** The note a copy's words were typed in, as it is now: its path, and what the server holds there (null: no such note). `another`: that path has someone else's note, or one that may be. */
interface Place { path: string; note: Note | null; another?: true }
interface Note { content: string; contentHash: string }

const idOf = (copy: UnsavedCopy): string | null => noteIdOf(wordsOf(copy)) ?? (copy.base === null ? null : noteIdOf(copy.base));
/**
 * Is `note`, at the path `copy` has, the one its words were typed in? By the id the copy carries. One with no id is
 * of a note that had none yet, and goes by its path. The server gives every note one, so a note there that has
 * one is this one when, the id aside, it is as the page knew it or sent it.
 */
function isNoteOf(copy: UnsavedCopy, note: Note): boolean {
  const id = idOf(copy);
  if (note.contentHash === copy.hash || (id !== null && noteIdOf(note.content) === id)) return true;
  if (id !== null) return false;
  if (noteIdOf(note.content) === null) return true;
  return [copy.base ?? '', ...(copy.sent ?? []).map((s) => s.text), wordsOf(copy)].some((t) => typeof t === 'string' && sameText(t, note.content));
}

/**
 * The note `copy` is of, under any name (isNoteOf): it may have got its new name after the page went, or another
 * one elsewhere, and someone may have made a note at the name it had. A copy with no id whose rename was out,
 * and both names have a note: then nothing says which is meant. A note that is not surely this one gets none of the words.
 */
async function placeOf(copy: UnsavedCopy): Promise<Place> {
  const { path, to } = copy;
  if (isFieldKey(path)) return { path, note: null };
  const id = idOf(copy);
  const here: Place = { path, note: await read(path) };
  const isHere = here.note !== null && isNoteOf(copy, here.note);
  if (isHere && (id !== null || here.note!.contentHash === copy.hash)) return here;
  if (id !== null) {
    const listed = await untilAnswered(async () => {
      const { notes, unfinished } = await fetchNotesList({ scanned: true });
      const paths = notes.filter((n) => n.id === id).map((n) => n.path);
      if (!paths.length && unfinished === 'indexing') throw new Error('the list of notes is not whole yet'); // asked again
      return paths;
    }, Date.now() + KEEP_SAVING_LIMIT_MS);
    for (const p of new Set([...(to ? [to] : []), ...listed])) {
      const note = p === path ? null : await read(p);
      if (note && noteIdOf(note.content) === id) return { path: p, note };
    }
    return here.note ? { ...here, another: true } : here;
  }
  const there = to ? await read(to) : null;
  if (there) return here.note ? { ...here, another: true } : { path: to!, note: there };
  return here.note && !isHere ? { ...here, another: true } : here;
}

/** What of `copy` is not in its note yet: null when a save of the page that is gone put all of it there. */
async function whatLanded(copy: UnsavedCopy, place: () => Promise<Place>): Promise<Text | null> {
  const md = wordsOf(copy);
  const sent = copy.sent ?? [];
  // No version to go on from: a text whose own spelling cannot be told from what was typed is not merged either.
  const beside: Text = { md, base: null, hash: null };
  if (copy.loadedAs !== undefined && copy.base === null && copy.hash !== null) return beside;
  let unsure = copy.sentMore === true;
  /** What was sent after the save looked at, and nobody can say whether it landed. */
  const newer: SentCopy[] = [];
  const inTime = Date.now() - copy.updatedAt < ANSWERS_KEPT_MS;
  // The newest first: it has the most of the words.
  for (const s of [...sent].reverse()) {
    let heard = true;
    for (const { op, at } of [...s.saves].reverse()) {
      const answer = inTime ? await untilAnswered(() => noteSaveLanded(at, op), Date.now() + KEEP_SAVING_LIMIT_MS) : null;
      if (!answer) { unsure = true; heard = false; continue; }
      if (!answer.landed) continue;
      if (s.text === undefined || (s.text !== null && sameText(s.text, md))) return null;
      // Typed on after it. With another writer's lines in it, the version it made is not this text: met as any other.
      const from: Text | null = s.text === null ? null : { md, base: s.text, hash: s.merged ? UNREAD_HASH : answer.contentHash ?? UNREAD_HASH };
      if (from && !newer.length) return from;
      // It is not known what it was, or whether a save after it landed too: then the note must be as one of them left it.
      const now = (await place()).note;
      if (now && sameText(md, now.content)) return null;
      if (now && now.contentHash === answer.contentHash) return from ?? (s.merged ? beside : { md, base: now.content, hash: now.contentHash });
      const was = now && newer.find((n) => !n.merged && typeof n.text === 'string' && sameText(n.text, now.content));
      return was ? { md, base: was.text!, hash: now.contentHash } : beside;
    }
    if (!heard) newer.push(s);
  }
  const texts = sent.filter((s) => !s.merged && typeof s.text === 'string').map((s) => s.text!);
  const typed: Text = { md, base: copy.base, hash: copy.hash, sent: texts };
  if (!unsure) return typed;
  // Nobody can say of one of them. The note may: it is one of those texts, or still the one they were typed on.
  const now = (await place()).note;
  if (now && sameText(md, now.content)) return null;
  const was = now && texts.find((t) => sameText(t, now.content));
  if (was) return { md, base: was, hash: now.contentHash };
  const madeOnly = (copy.hash === null || copy.hash === UNREAD_HASH) && now !== null && !hasText(now.content); // its first save, into the file made for it
  return (now?.contentHash ?? null) === copy.hash || madeOnly ? typed : beside;
}

/** Hand one text to its new owner in this page. `movedTo`: where its note went, asked when it is no more at `path` by the time the words get there. */
async function hand(path: string, text: Text, movedTo: () => Promise<string | null> = async () => null): Promise<Handed> {
  const { md, base, hash } = text;
  const done: Handed = { where: Promise.resolve(null) };
  if (hadFromStart(path, md)) {
    // A reload: this page held the text from its start, and what came of it since is newer than the copy.
    const held = heldDraft(path);
    if (held) setHeld(path, held);
    return done;
  }
  if (base === null && hash === null) return { where: keepAllBeside(path, [md]).then(([beside]) => (beside ? { path, beside, why: 'apart' } : null)) };
  if (isFieldKey(path)) return { where: giveFieldText(path, { md, base, hash, stillThere: true }).then((beside) => (beside ? { path, beside, why: 'apart' } : null)) };
  // Its first save never landed: the note is made now, unless someone made it meanwhile. A file with no text
  // is the one its page made; one with text is another note, and the words go beside it (departed-note-save.ts).
  const neverWritten = hash === null || (base === '' && hash === UNREAD_HASH);
  if (neverWritten && await createNote(path, md).then(() => true, () => false)) return done;
  const left = saveLeftText(path, { text: md, base, hash: hash ?? UNREAD_HASH }, (text.sent ?? []).map((t) => ({ text: t, landed: t })));
  return {
    where: left.done.then(async ({ beside }) => {
      if (beside) return { path, beside, why: neverWritten ? 'apart' : 'changed' };
      const now = heldDraft(path);
      if (now?.md !== md || now.stillThere) return null;
      // A rename the page that is gone had out came through only now.
      const at = await movedTo().catch(() => null);
      if (at !== null) { dropHeld(path); return (await hand(at, text)).where; }
      // Deleted meanwhile: no list shows the note, so nobody would open it to find the text.
      const to = await keepBeside(path, md).catch(() => null);
      if (to) dropHeld(path);
      return to ? { path, beside: to, why: 'deleted' } : null;
    }),
  };
}

/** A copy this page took over, until its words have an owner. */
interface Waiting {
  copy: UnsavedCopy;
  words: string;
  place: () => Promise<Place>;
  /** What of it is not in the note yet (whatLanded); `landed`: the answer is in, and all of it is. */
  text: Promise<Text | null>;
  landed?: true;
  /** It is being given to its owner (hand): settles once that has it. */
  handing?: Promise<unknown>;
  /** The note was opened before that was known, and shows the words. */
  shown?: LeftText;
}
/** By the path of the copy, the newest of each. */
const waiting = new Map<string, Waiting>();
/** Set while this page looks what there is. */
let looking: Promise<void> | null = null;

/** How long a note that is opened waits to hear what became of a save of its words, when someone changed it since: their change shows first, or the words. */
const ANSWER_WAIT_MS = 1_500;
/** How long what is typed on in it waits for that answer. The time a restart takes: our own choice. */
const ANSWER_LIMIT_MS = 10_000;
/** `p`, or `ms`, whichever is first: whether it was `p`, and that went well. */
const within = (ms: number, p: Promise<unknown>): Promise<boolean> =>
  Promise.race([p.then(() => true, () => false), new Promise<boolean>((r) => { setTimeout(r, ms, false); })]);

/**
 * The words a page that is gone left for the note at `path`, when `note` (as it was just read) is the one they were
 * typed in and has not got them: to be shown in its place, as a text on its way to it. A promise only while nobody can say, and never for longer than
 * ANSWER_WAIT_MS: the note opens then without them, and gets them as they come.
 */
export function wordsLeftFor(path: string, note: Note): LeftText | null | Promise<LeftText | null> {
  if (looking) return within(ANSWER_WAIT_MS, looking).then((looked) => (looked ? wordsLeftFor(path, note) : null));
  if (later.some((c) => c.path === path)) {
    const here = later.filter((c) => c.path === path);
    later = later.filter((c) => c.path !== path);
    void take(async () => here).catch((err) => { log.warn('notes', 'unsaved words another tab left could not be taken over', { path, error: String(err) }); });
    return wordsLeftFor(path, note);
  }
  const w = waiting.get(path);
  if (!w || w.shown || w.landed) return null;
  if (w.handing) return within(ANSWER_WAIT_MS, w.handing).then((handed) => (handed ? leftText(path) ?? null : null));
  const { copy, words } = w;
  const { frontmatter, body } = splitFrontmatter(note.content);
  if (copy.base === null || (copy.to && idOf(copy) === null) || !isNoteOf(copy, note) || sameText(words, note.content) || noteProtectionOf(frontmatter, body) === 'locked') return null;
  // As it was when they were typed: nothing of them is in it.
  if (note.contentHash === copy.hash) return show(w);
  return within(ANSWER_WAIT_MS, w.text).then(() => w.shown ?? (waiting.get(path) !== w || w.handing || w.landed ? wordsLeftFor(path, note) : show(w)));
}

function show(w: Waiting): LeftText {
  const { copy, words } = w;
  // Until the server says what became of the saves of the page that is gone, they are out as far as anyone knows.
  // When it does not say, the text goes on from the version it was typed on, with no text to merge from: the note
  // is that version still, or it is one of those saves (`sent`), or the save is refused and nothing is merged on a guess.
  const asks: OutSave = {
    md: null, asks: true,
    result: within(ANSWER_LIMIT_MS, w.text).then(async (said) => {
      if (!said) return { contentHash: copy.hash ?? UNREAD_HASH };
      const text = await w.text;
      asks.md = text ? text.base : words;
      return { contentHash: text?.hash ?? UNREAD_HASH };
    }),
  };
  return w.shown = saveLeftText(copy.path, { text: words, base: copy.base, hash: copy.hash }, sentTexts(copy, words), asks);
}
/** The saves `copy` names, as an editor keeps its own: a copy made of its words before the answer is in names them too. */
function sentTexts({ sent = [], sentMore }: UnsavedCopy, words: string): SentText[] {
  const unknown = (saves: SentText['saves']): SentText => ({ text: TEXT_NOT_KNOWN, landed: TEXT_NOT_KNOWN, saves });
  return [...(sentMore ? [unknown([])] : []), ...sent.map((s): SentText => {
    if (s.text === null) return { ...unknown(s.saves), ...(s.merged ? { landed: `${TEXT_NOT_KNOWN}merged` } : {}) };
    const text = s.text ?? words;
    return { text, landed: s.merged ? TEXT_NOT_KNOWN : text, saves: s.saves };
  })];
}

/** The time another tab that is loading again has to take what it left itself. */
const OTHER_TAB_MS = 5_000;
/** What another tab left a moment ago: taken after that time, or once its note is opened here. */
let later: UnsavedCopy[] = [];
let ran = false;
let tellOf: (r: KeptBeside) => void = () => {};

/** Once per page. `tell`: a text went in a note of its own, where the person would not look for it by themselves. */
export async function recoverUnsavedNotes(tell: (r: KeptBeside) => void): Promise<void> {
  if (ran) return;
  ran = true;
  tellOf = tell;
  await take(async () => {
    const copies = await copiesLeft();
    later = copies.filter(leftByAnotherTab);
    return copies.filter((c) => !later.includes(c));
  });
  if (!later.length) return;
  await new Promise((r) => { setTimeout(r, OTHER_TAB_MS); });
  await take(async () => later.splice(0));
}
async function take(which: () => Promise<UnsavedCopy[]>): Promise<void> {
  const mine: Waiting[] = [];
  const before = looking;
  const look = (async () => {
    await before;
    const copies = await which();
    if (copies.length) await oneAtATime(async () => { for (const copy of copies) if (await isLeft(copy)) mine.push(waitFor(await takeOver(copy))); });
  })();
  const looked = looking = look.catch(() => {});
  try { await look; } finally { if (looking === looked) looking = null; }
  await bringBack(mine);
}

function waitFor(copy: UnsavedCopy): Waiting {
  let found: Promise<Place> | undefined;
  const place = () => (found ??= placeOf(copy));
  const w: Waiting = { copy, words: wordsOf(copy), place, text: whatLanded(copy, place) };
  w.text.then((text) => { if (!text) w.landed = true; }, () => {});
  waiting.set(copy.path, w);
  return w;
}

async function bringBack(all: Waiting[]): Promise<void> {
  for (const w of all) {
    const { copy, place } = w;
    let { path } = copy;
    try {
      const text = await w.text.catch((err) => { if (w.shown) return null; throw err; }); // shown, it has a copy of its own
      const handed: Handed[] = [];
      if (!w.shown && text || copy.older?.length) path = (await place()).path;
      for (const md of copy.older ?? []) handed.push(await hand(path, { md, base: null, hash: null }));
      if (text && !w.shown) {
        const movedTo = async () => { const now = await placeOf(copy); return now.note && !now.another && now.path !== path ? now.path : null; };
        const { another } = await place();
        if (!w.shown) {
          const handing = hand(path, another ? { ...text, base: null, hash: null } : text, movedTo);
          w.handing = handing;
          handed.push(await handing);
        }
      }
      if (w.shown) handed.push({ where: w.shown.done.then(({ beside }) => (beside ? { path, beside, why: 'changed' } : null)) });
      else if (!text) log.info('notes', 'a copy of words the page that is gone did save was let go', { path });
      if (waiting.get(copy.path) === w) waiting.delete(copy.path);
      await dropLeftCopy(copy);
      for (const { where } of handed) {
        const r = await where;
        log.info('notes', 'unsaved words of a page that is gone brought back', { path, beside: r?.beside ?? null, held: heldDraft(path) !== undefined });
        if (r) tellOf(r);
      }
      // It is still there when a new copy found no room. Words in their note need none: brought back once more, they would be in it twice.
      const held = heldPaths().map((p) => heldDraft(p)!).flatMap((h) => [h.md, ...(h.older ?? [])]);
      if (![...(copy.older ?? []), ...(text ? [text.md] : [])].some((t) => held.includes(t))) await dropLeftCopy(copy, true);
    } catch (err) {
      log.warn('notes', 'unsaved words of a page that is gone could not be brought back, their copy stays', { path, error: String(err) });
      if (waiting.get(copy.path) === w) waiting.delete(copy.path);
    }
  }
}
/** Test seam: the next call runs again. */
export function resetRecoverForTests(): void { ran = false; waiting.clear(); looking = null; later = []; }
