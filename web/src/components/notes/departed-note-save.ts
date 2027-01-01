/**
 * The save of a note's text no editor holds any more: the note was left, or its page closed.
 *
 * It is sent until the server answers (api/keep-saving.ts), so a restart in that moment loses
 * nothing. When another save came first (409) it is merged three ways with the note as it is
 * now; when the two change the same lines the text is kept beside it, as "Name (restored).md".
 * Refused for another reason (deleted, not writable) or not answered within the limit, it is held
 * for when the note is opened (useNoteGone.ts).
 *
 * While it is on its way this module owns it (the rule in unsaved-words.ts): the note opened again
 * shows it (`leftText`), and the first key typed there takes it back (`takeBack`), so an old text
 * never goes out beside the newer one made from it.
 */
import { fetchNoteContent, saveNoteContent } from '@/api/notes-v2';
import { KEEP_SAVING_LIMIT_MS, keepSaving, stopSaving } from '@/api/keep-saving';
import { mintOpId } from '@/api/op-id';
import { WriteSuperseded } from '@/api/write-retry';
import { putCachedNote } from '@/stores/note-content-cache';
import { log } from '@/utils/log';
import { heldPaths, holdDepartedText, keepBeside, moveHeld, trackSave } from '@/hooks/useNoteGone';
import { keepUnsavedEdit } from './locked-note-saves';
import { dropCopy, keepCopy } from './unsaved-copies';
import { noteIdOf, underId } from './frontmatter';
import { hasText, mergeOver, pauseBeforeRead, sameText, UNREAD_HASH, type SentText } from './unsaved-words';

/**
 * The text left behind, and the bytes and hash it was made from. `named`: the person named the note (a link,
 * a capture), so one that is there after all is the one they meant.
 */
export interface DepartedEdit { text: string; base: string | null; hash: string | null; named?: boolean }

/**
 * A save of the same editor that was still out when the note was left: its text, and its answer. Or the
 * first read of a note being made (useNoteContent readFirst), which `readAt` tells: the path it read. Or a
 * save of a page that is gone (`asks`, recover-unsaved.ts), whose `md` is only known with its answer (null: nobody can say).
 */
export interface OutSave { md: string | null; result: Promise<{ contentHash: string; readAt?: string; id?: string }>; asks?: true }

/** One text on its way. `sent` grows as it is tried; `path` follows the note when it is renamed. */
export interface LeftText extends DepartedEdit {
  path: string;
  sent: SentText[];
  key: string;
  /** The op id its next save goes out under: its copy names it before it is sent (unsaved-copies.ts). */
  next: string;
  /** Set until it is known what became of a save of the page that is gone: `base` and `hash` are only then the version the text goes on from. */
  asks?: OutSave;
  /** An editor took it back: nothing more is sent. */
  taken: boolean;
  /** Settles when the text is in the note, beside it (`beside` names the copy), held, or taken back. Never rejects. */
  done: Promise<{ beside: string | null }>;
}

let seq = 0;

function newLeft(path: string, edit: DepartedEdit, sent: readonly SentText[]): LeftText {
  // A key of its own: two visits of one note are two edits, and neither takes the other's place.
  return { ...edit, path, sent: [...sent], key: `departed-note:${++seq}`, next: mintOpId(), taken: false, done: Promise.resolve({ beside: null }) };
}

/** Bring `t` into its note; resolves to the path of the copy when it went beside the note, else null. `keep` writes its copy again. */
async function bring(t: LeftText, out: OutSave | null = null, keep: () => void = () => {}): Promise<string | null> {
  // One limit over every step, so a restart in any of them is waited out and none goes on for ever.
  const giveUpAt = Date.now() + KEEP_SAVING_LIMIT_MS;
  const send = async <T>(step: () => Promise<T>): Promise<T> => {
    const r = await keepSaving(t.key, t.text, 'Notes', step, giveUpAt);
    if (t.taken) throw new WriteSuperseded();
    return r;
  };
  let cur: DepartedEdit = { text: t.text, base: t.base, hash: t.hash };
  let first = out;
  let beingMade = false;
  let went = 0;
  let askedAbout = false;
  for (let tries = 0; ; tries++) {
    const at = t.path;
    const sent: SentText = { text: t.text, landed: cur.text, saves: [] };
    t.sent.push(sent);
    try {
      const r = await send(async () => {
        const o = first;
        first = null;
        if (o) {
          const landed = await o.result;
          if (o.md === cur.text) return { ...landed, updatedAt: new Date().toISOString() };
          beingMade = landed.readAt !== undefined;
          // Renamed since that read: what it said is of the old name, and the file at the new one may have text.
          const known = !beingMade || landed.readAt === t.path;
          // That save was the note's first and gave it its id, which the text typed on meanwhile does not know.
          const text = landed.id && o.md !== null && noteIdOf(o.md) === null ? underId(cur.text, landed.id) : cur.text;
          sent.landed = text;
          cur = { text, base: o.md, hash: known ? landed.contentHash : UNREAD_HASH };
          if (t.taken) throw new WriteSuperseded();
        }
        // An id of its own each time: one cut by a restart is refused for good (api/keep-saving.ts).
        if (went++) keep(); // the copy names the first already
        const save = { op: t.next, at: t.path };
        t.next = mintOpId();
        sent.saves!.push(save);
        // No origin: the editor, open on the note again, takes these bytes as another view's save.
        return saveNoteContent(t.path, cur.text, cur.hash ?? undefined, undefined, save.op);
      });
      putCachedNote(t.path, { content: cur.text, updatedAt: r.updatedAt, contentHash: r.contentHash });
      return null;
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status;
      if (status === 410 && t.path !== at) { tries--; continue; } // renamed while this was out: it goes to the new name
      // A note being made that is not there was not deleted: it was never written, and these are its first words.
      if (status === 410 && beingMade && cur.hash === UNREAD_HASH) { cur = { ...cur, hash: null }; continue; }
      // This page was frozen with the save out, and another one asked what became of it: that ended the id, not the words (noteSaveLanded).
      if (status === 400 && !askedAbout) { askedAbout = true; tries--; continue; }
      if (status !== 409) throw err;
    }
    await pauseBeforeRead(tries);
    const theirs = await send(() => fetchNoteContent(t.path));
    // An earlier attempt landed and only its answer was lost.
    if (sameText(theirs.content, cur.text)) return null;
    // Words of a note never written, whose name the page picked: a note with text there is another one.
    const another = !t.named && cur.base === '' && (cur.hash || UNREAD_HASH) === UNREAD_HASH && hasText(theirs.content)
      && !t.sent.some((s) => sameText(s.landed, theirs.content));
    const merge = !another && Date.now() < giveUpAt ? mergeOver(cur.base, t.sent, cur.text, theirs.content) : null;
    if (!merge?.ok) {
      const to = await keepBeside(t.path, t.text, send);
      if (!to) throw new Error('Every restored name of this note is taken.');
      log.warn('notes', another ? 'the words of a new note met another note of its name, kept beside it' : 'text left behind met a newer version of its note, kept beside it', { path: t.path, to });
      return to;
    }
    cur = { text: merge.merged, base: theirs.content, hash: theirs.contentHash };
  }
}

/** `sent`: saves of the same editor whose answer is not known; the text already contains them. Rejects when the text did not land. */
export function saveDepartedNote(path: string, edit: DepartedEdit, sent: readonly SentText[] = []): Promise<string | null> {
  return bring(newLeft(path, edit, sent));
}

/** The copy of a text on its way: written again when its note gets another path. */
const keepLeft = (t: LeftText): void => keepCopy(t.key, t.path, { md: t.text, base: t.base, hash: t.hash, sent: t.sent, next: { op: t.next, at: t.path } });

/** The newest text on its way to each note. */
const onItsWay = new Map<string, LeftText>();

/**
 * Save the text an editor left behind; what cannot be saved is held. `out`: that editor's save still
 * unanswered, waited for first, so nothing is sent twice.
 */
export function saveLeftText(path: string, edit: DepartedEdit, sent: readonly SentText[], out: OutSave | null = null): LeftText {
  const t = newLeft(path, edit, sent);
  onItsWay.set(path, t);
  keepLeft(t);
  if (out?.asks) {
    t.asks = out;
    void out.result.then(({ contentHash }) => { t.base = out.md; t.hash = contentHash; t.asks = undefined; });
  }
  const landing = trackSave(path, bring(t, out, () => keepLeft(t)));
  t.done = landing.catch((e) => {
    if (t.taken) return null;
    const status = (e as { status?: number } | null)?.status;
    log.warn('notes', 'Saving the text of a note left behind failed', { path: t.path, error: e instanceof Error ? e.message : String(e) });
    // Locked meanwhile: it is saved sealed once the person unlocks.
    if (status === 423) keepUnsavedEdit(t.path, { text: t.text, base: t.base ?? '', hash: 'before-lock' });
    else holdDepartedText(t.path, { md: t.text, base: t.base, hash: t.hash, sent: t.sent, ...(status === 410 ? {} : { stillThere: true }) });
    return null;
  }).then((beside) => {
    if (onItsWay.get(t.path) === t) onItsWay.delete(t.path);
    if (!t.taken) arrived.set(t.path, (arrived.get(t.path) ?? 0) + 1);
    dropCopy(t.key);
    return { beside };
  });
  return t;
}

const arrived = new Map<string, number>();
/** Counts the texts that got to `path`: a read that went out before one did is of the note without it. */
export const textsArrived = (path: string): number => arrived.get(path) ?? 0;

/** The text on its way to `path`, for an editor opened on it: it shows that, not the older note. */
export function leftText(path: string | null): LeftText | undefined { return path == null ? undefined : onItsWay.get(path); }

/** The notes under `prefix` whose text is still on its way, or held: a delete of the folder settles each first. */
export function unsavedNotesUnder(prefix: string): string[] {
  return [...new Set([...onItsWay.keys(), ...heldPaths()])].filter((p) => p.startsWith(prefix));
}

/** The editor showing `t` was typed in: the text is that editor's again. A request already out may still land; `sent` knows it. */
export function takeBack(t: LeftText): void {
  t.taken = true;
  stopSaving(t.key);
  if (onItsWay.get(t.path) === t) onItsWay.delete(t.path);
}

/** The note was renamed or moved: its text on its way, and its held text, go with it. */
export function moveUnsavedText(from: string, to: string): void {
  const t = onItsWay.get(from);
  if (t) { onItsWay.delete(from); t.path = to; onItsWay.set(to, t); keepLeft(t); }
  moveHeld(from, to);
}
