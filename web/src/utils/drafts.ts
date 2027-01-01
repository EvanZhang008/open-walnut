/**
 * Unsent drafts, the one store every input box keeps its words in.
 *
 * No input box may lose unsent text. Until 2026-10-27 a reply typed into the
 * Ask here card was gone after the person went to chat somewhere else and came
 * back; that box kept its words in React state only.
 *
 * The rule: a box keeps what was typed and not sent under a `draft:` key named
 * after the thing it belongs to (`draftKey('question', sessionId, threadKey)`),
 * and only a successful send, or the person clearing the box, removes it.
 * Leaving the page, switching sessions, closing a popover, a reload and an app
 * restart all keep it. A box may hold typed words a moment before it writes them
 * (its debounce); as the page goes it writes them at once (onPageGoing). A message composer does this through ChatInput's
 * `draftKey`; any other box through `useDraft` (hooks/useDraft.ts). A ratchet
 * (tests/web/draft-inputs-ratchet.test.ts) fails on a box that does neither.
 *
 * Storage: this browser's localStorage, written at once, and a mirror on the
 * server (src/web/routes/drafts.ts) so a draft survives cleared browser data and
 * reaches every other browser of this Walnut (typed in Chrome, there in the Mac
 * app). Every localStorage write of a draft key is mirrored, from any code path
 * (ui-prefs-sync.ts's write listener), so an older writer needs no change.
 * Last writer wins per key; the server's copy is read before the first render,
 * and again whenever the window comes back to the front (utils/draft-mirror.ts).
 */
import { forgetDictatedTakes, type SentDictation } from './dictation-takes';
import { sendUuidsOfRow, type RowWithSendUuids } from '@/utils/send-uuids';
import { isDraftKey } from './draft-merge';
import { readDraftMeta as readMeta, startDraftMirror } from './draft-mirror';
import { rawLocalStorage } from './ui-prefs-sync';
import { KEPT_ATTACHMENTS_PREFIX, sendingKept } from './kept-attachments-key';
import { holdsWords, refusedInFront, tellDraftNews as tell, withoutWords } from './draft-send-news';

export { isDraftKey } from './draft-merge';
export { holdsWords, onDraftSendNews, refusedInFront, withoutWords, type DraftSendNews } from './draft-send-news';

/** Draft key a session composer persists under (ChatInput `draftKey`). */
export function sessionDraftKey(sessionId: string): string {
  const base = `draft:session:${sessionId}`;
  return typeof window !== 'undefined' && window.location?.pathname === '/popout'
    ? `${base}:popout`
    : base;
}

/** A draft's key: `draft:<kind>:<id>…`, each part the id of what the box belongs to. */
export function draftKey(kind: string, ...ids: Array<string | number>): string {
  return ['draft', kind, ...ids.map(String)].join(':');
}

/** A short stable id for an object known only by its text (an ask's questions). */
export function draftHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

/** An AskUserQuestion's own-words answers: one draft per ask, whichever surface shows it. */
export function askAnswerDraftKey(questions: ReadonlyArray<{ question: string }>): string {
  return draftKey('ask-answer', draftHash(questions.map((q) => q.question).join('\n')));
}

/** The note a deny carries on one permission prompt (PromptCards.tsx). */
export function permissionNoteDraftKey(requestId: string): string {
  return draftKey('permission-note', requestId);
}

/** The words kept under a key ('' when none). */
export function readDraft(key: string | null | undefined): string {
  if (!key) return '';
  try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
}

/**
 * Keep `text` under `key`; empty text removes the draft. THE write door of a draft key: every
 * write of words into one, other than a box's own (`own`), is a new revision of the draft, so its
 * words show in every box even when they equal a send's (shownDraft hides only a copy nobody wrote
 * again). `own`: a box saving words typed into it (their revision was taken as they were typed,
 * draftSaveMark), or a send writing the words it takes. A raw localStorage write of a draft key
 * counts as not own too (onWrite below); tests/web/draft-key-writers-guard.test.ts lists every one.
 *
 * 2026-12-03: after an accepted send, a prefill of the same words ("Quote in session" quoting the
 * same passage again) was hidden as a copy of the send, and the box emptied itself.
 */
export function writeDraft(key: string, text: string, opts?: { own?: boolean }): void {
  try {
    keyChanges++;
    if (text) {
      // Before the write (its change event reads shownDraft), and also when the key already holds
      // exactly these words: the words of a send on its way written again (the same passage quoted
      // during the send) are the draft again, shown and kept when the send is accepted.
      const before = opts?.own ? '' : shownDraft(key);
      if (!opts?.own) noteWrittenRevision(key);
      if (localStorage.getItem(key) !== text) {
        doorWrite = key;
        try { localStorage.setItem(key, text); } finally { doorWrite = null; }
      } else if (!opts?.own && shownDraft(key) !== before) emit(key);
    } else localStorage.removeItem(key);
  } catch { /* quota or storage off: the box still shows the text */ }
}

/**
 * Key -> the words another window (or another box) took out of the store while a box here went on with
 * them: it moved them to the session that took over (utils/followed-draft.ts). What the box holds
 * after that is the same draft, longer, or sent, or emptied: a copy of these words found where they
 * went is no draft of its own. Kept until this window follows too (takeOvertaken).
 */
const overtaken = new Map<string, string>();
/** A box saves its words under `key`; `had`: the words it last knew stored there. */
export function saveBoxWords(key: string, text: string, had: string): void {
  const gone = !!had.trim() && !readDraft(key);
  writeDraft(key, text, { own: true });
  if (gone) overtaken.set(key, had);
}
export function takeOvertaken(key: string): string {
  const words = overtaken.get(key) ?? '';
  overtaken.delete(key);
  return words;
}
/** The last words another window wrote into a draft key. */
let arrived: { key: string; text: string } | null = null;
/** The words another window took out of `key` are in the draft it wrote just before: moved there, not sent nor cleared (a move writes, then removes). */
const movedAway = (key: string, words: string): boolean =>
  !!arrived && arrived.key !== key && (arrived.text === words || arrived.text.endsWith(`\n${words}`));

/** The key writeDraft is writing now: its change event is no raw write (onWrite). */
let doorWrite: string | null = null;
/** Words written into the key other than typed (a prefill, a restore, a seed): its newest revision. A removal hides no words: none. */
function noteWrittenRevision(key: string): void {
  revisions.set(key, { mark: ++saveSeq });
}

/** Changes of the store's keys this window made or heard of: the list below is read anew after one. */
let keyChanges = 0;
const listed = new Map<string, { at: string; keys: readonly string[] }>();

/** Every draft key that starts with `prefix` and holds words or pictures. The same list until a key comes or goes, so a card may ask at each draw. */
export function draftKeysWith(prefix: string): readonly string[] {
  try {
    const at = `${keyChanges} ${localStorage.length}`, was = listed.get(prefix);
    if (was?.at === at) return was.keys;
    const all = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').map((k) => (k.startsWith(KEPT_ATTACHMENTS_PREFIX) ? k.slice(KEPT_ATTACHMENTS_PREFIX.length) : k));
    const keys = [...new Set(all.filter((k) => k.startsWith(prefix)))].sort();
    listed.set(prefix, { at, keys });
    return keys;
  } catch { return []; }
}

const keyListeners = new Set<() => void>();
/** `cb` after each change of what is kept: a card draws words saved after it was drawn (draftKeysWith). */
export function onDraftKeys(cb: () => void): () => void { keyListeners.add(cb); return () => { keyListeners.delete(cb); }; }
/** A draft, or the pictures beside one, was written or taken away. */
export function draftKeysChanged(): void {
  keyChanges++;
  for (const cb of [...keyListeners]) { try { cb(); } catch { /* one card never stops another */ } }
}

/** Whether something of his waits under `key`, not sent yet: words, or a picture beside them. */
export function draftHolds(key: string): boolean {
  if (shownDraft(key).trim()) return true;
  const files = keptFiles(key), going = files ? sendingKept.get(key) : undefined;
  if (!files || !going) return files !== null;
  try { return (JSON.parse(files) as Array<{ id: string }>).some((a) => !going.has(a.id)); } catch { return true; }
}
const keptFiles = (key: string): string | null => { try { return localStorage.getItem(KEPT_ATTACHMENTS_PREFIX + key); } catch { return null; } };
const keptFileList = (key: string): Array<{ id?: string }> => { try { const l: unknown = JSON.parse(keptFiles(key) ?? '[]'); return Array.isArray(l) ? l as Array<{ id?: string }> : []; } catch { return []; } };
/** Whether the draft, in the store or in a box of this page, still holds `text` as a paragraph of its own; with no words, one of the attachments `files`. */
export const draftHoldsWords = (key: string, text: string, files: readonly string[] = []): boolean =>
  text.trim() ? holdsWords(shownDraft(key), text) || tell({ kind: 'holds', key, text, since: Number.POSITIVE_INFINITY }) : keptFileList(key).some((f) => !!f.id && files.includes(f.id));
/**
 * Take `text`, that paragraph alone, and the attachments `came` with it out of the draft: in every box of the key, and in the store
 * where no box shows it. Beside words he changed since, the attachments are his own too, and only those another page took out go.
 */
export function takeFromDraft(key: string, text: string, came: readonly string[] = []): void {
  const files = draftHoldsWords(key, text, came) ? came : came.filter((id) => !keptFileList(key).some((f) => f.id === id));
  tell({ kind: 'gone', key, text, since: Number.POSITIVE_INFINITY, files });
  const stored = shownDraft(key), next = withoutWords(stored, text);
  if (next !== stored) { settledHere = key; try { writeDraft(key, next); } finally { settledHere = null; } }
  const kept = files.length ? keptFileList(key) : [], stay = kept.filter((f) => !f.id || !files.includes(f.id));
  if (stay.length === kept.length) return;
  try { if (stay.length) localStorage.setItem(KEPT_ATTACHMENTS_PREFIX + key, JSON.stringify(stay)); else localStorage.removeItem(KEPT_ATTACHMENTS_PREFIX + key); } catch { /* storage off: nothing was kept */ }
  draftKeysChanged();
}
/** What waits under `key` right now, words and pictures: the same again, nothing was added since. */
export const draftNow = (key: string): string => JSON.stringify([readDraft(key), keptFiles(key)]);

/** The draft was sent or the person cleared it. */
export function clearDraft(key: string | null | undefined): void {
  if (key) writeDraft(key, '');
}

/**
 * The draft's owner threw it away (a draft column closed, its words became a
 * task, a fork draft closed): its words go now, and a save a mounted box still
 * owes from before is dropped. Without this the box's unmount flush (ChatInput
 * writes its debounced save when it goes) put the words back right after the
 * owner removed them, so a closed draft column came back on the next load and
 * on every other device (2026-10-30). A box typed in again after the discard
 * saves as usual.
 */
export function discardDraft(key: string, opts?: { keepPictures?: boolean }): void {
  discardedAt.set(key, ++saveSeq);
  discardedWhen.set(key, Date.now());
  // Its dictations are gone with its words.
  forgetDictatedTakes(key);
  writeDraft(key, '');
  // The attachments kept beside the words go with them (ChatInput keeps them on this device).
  if (opts?.keepPictures) return;
  try { localStorage.removeItem(KEPT_ATTACHMENTS_PREFIX + key); } catch { /* storage off */ }
}

/**
 * The draft `from`, whole, into `into`: its words after those there, the pictures beside it with those there. Nothing of it is
 * let go of before it is kept in its new place: with no room for it there, or a send of it still on its way, it stays where it is (false).
 */
export function moveDraft(from: string, into: string): boolean {
  if (sendingKept.has(from) || (readDraft(from) && !shownDraft(from))) return false;
  const files = keptFiles(from), there = keptFiles(into);
  if (files) {
    try {
      const both = there ? JSON.stringify([...(JSON.parse(there) as unknown[]), ...(JSON.parse(files) as unknown[])]) : files;
      localStorage.setItem(KEPT_ATTACHMENTS_PREFIX + into, both);
    } catch { return false; }
  }
  const had = shownDraft(into), came = shownDraft(from);
  // Alone they stay as he typed them, a space at the end too: he may type on.
  const words = had.trim() ? [...new Set([had, came].map((x) => x.trim()).filter(Boolean))].join('\n') : came.trim() ? came : '';
  if (words) writeDraft(into, words);
  if (words && readDraft(into) !== words) {
    try { if (there) localStorage.setItem(KEPT_ATTACHMENTS_PREFIX + into, there); else if (files) localStorage.removeItem(KEPT_ATTACHMENTS_PREFIX + into); } catch { /* storage off */ }
    return false;
  }
  discardDraft(from);
  return true;
}

/** A mark for a save a box owes, taken when the words were typed; with `key`, also the key's newest revision. */
export function draftSaveMark(key?: string | null): number {
  const mark = ++saveSeq;
  if (key) {
    revisions.set(key, { mark });
    unbindKey(key);
    if (failedRecords().some((r) => r.key === key)) dropFailed((r) => r.key === key);
  }
  return mark;
}

/** Was the key discarded after a save marked `mark` was owed? */
export function discardedSince(key: string, mark: number): boolean {
  return (discardedAt.get(key) ?? 0) > mark;
}

/** Was the key discarded since `time`: what was being said for it then goes with it. */
export function discardedAfter(key: string, time: number): boolean {
  return (discardedWhen.get(key) ?? -1) >= time;
}

let saveSeq = 0;
const discardedAt = new Map<string, number>();
const discardedWhen = new Map<string, number>();

/**
 * The box sent `text` from `key`. From now on a copy of those words is never
 * written back as the key's draft: a save a box owed from before the send, a
 * reload flush of a box still showing them, the server's copy from before
 * (2026-10-30: a debounced save fired while the send was on its way, and the
 * sent message came back as the draft and was sent twice). Words typed after
 * the send take a newer mark and save as usual, the same words included.
 * Returns the send's mark, for unmarkDraftSent when the send fails.
 */
export function markDraftSent(key: string, text: string, at?: number): number {
  // `at`: the send began earlier than this call (useDraft clears once its send is accepted).
  const mark = at ?? ++saveSeq;
  if (text.trim()) sentAt.set(key, { text: text.trim(), mark, at: Date.now() });
  return mark;
}

/**
 * How long after a send a server copy of the sent words is still a copy. Long
 * enough for every window's owed save and the mirror's debounce to have gone up;
 * the same words typed on another device later than that are that device's draft.
 */
const SENT_COPY_WINDOW_MS = 60_000;

/** The send marked `mark` failed: its words are the draft again. */
export function unmarkDraftSent(key: string, mark: number): void {
  if (sentAt.get(key)?.mark === mark) sentAt.delete(key);
}

/**
 * Is `text` a copy of the words last sent from `key`? With `mark` (when the
 * writer's words were typed), only words typed before that send count.
 */
export function isSentDraftCopy(key: string, text: string | null, mark?: number, stampedAt?: number): boolean {
  const sent = sentAt.get(key);
  if (!sent || !text?.trim()) return false;
  if (mark !== undefined && mark > sent.mark) return false;
  // A server copy (stamped when its writer saved it) from well after the send was typed again.
  if (stampedAt !== undefined && stampedAt > sent.at + SENT_COPY_WINDOW_MS) return false;
  return text.trim() === sent.text;
}

const sentAt = new Map<string, { text: string; mark: number; at: number }>();

/**
 * The words a box shows for `key`: the stored draft, less a copy of words a send from this window
 * took (on their way, or accepted) that nobody typed or wrote again since. The ONE reader of a
 * draft into a box: a box mounting, turning to the key, or hearing of a change (subscribeDraft)
 * reads through it (tests/web/draft-box-reader-guard.test.ts).
 *
 * 2026-12-03: a thread card left in the frame of its Follow up and was drawn again a frame later
 * (in its in-progress list), while the send was on its way. The new box read the stored words raw
 * (they stay stored during a send, so a reload keeps them) and took the caret back; when the send
 * was accepted the gone box removed them, a focused box ignores a removal, and the sent words stayed
 * in it. The stored copy itself is untouched here: a reloaded page has no send in memory and shows it.
 */
export function shownDraft(key: string | null | undefined): string {
  const stored = readDraft(key);
  return key && isSentDraftCopy(key, stored, revisions.get(key)?.mark ?? 0) ? '' : stored;
}

/**
 * The send of `text` from `key`, begun at mark `since` (markDraftSent), was accepted. Its stored
 * copy goes, unless the draft changed since (typed again, the same words included, or written by
 * another window: kept, keeping words wins), and every box still showing the words empties, unless
 * those same words are the draft again (typed or written since): then every box keeps them.
 */
export function settleSentDraft(key: string, text: string, since: number, from?: unknown): void {
  const stored = storedDraft(key);
  const same = stored !== undefined && stored.trim() === text.trim();
  // The same words written or typed again since the send began: they are the draft now, in the
  // store and in every box showing them (no box empties).
  if (same && draftRevision(key) > since) return;
  if (same) writeDraft(key, '');
  tell({ kind: 'taken', key, text, since, ...(from === undefined ? {} : { from }) });
}

/** The mark of the key's newest revision (typed in a box, adopted from the server or another tab); 0: none. */
export function draftRevision(key: string): number {
  return revisions.get(key)?.mark ?? 0;
}

/**
 * A row of the send's own keeps its words if it is refused (useSessionSend bound the origin to its
 * user line: the failed bubble, with Retry). Every other send has only the box to come back to.
 */
export function refusedRowHolds(origin: DraftOrigin): boolean {
  return bound.has(origin);
}

/**
 * A send of `text` from `key` began (marked `since`, markDraftSent): every other box of the key still
 * showing exactly those words, untouched, empties now, as it does on the accept, so words typed there
 * during the send are the next message alone. Its stored copy stays until the send settles.
 */
export function draftTaking(key: string, text: string, since: number, from?: unknown): void {
  if (text.trim()) tell({ kind: 'taking', key, text, since, ...(from === undefined ? {} : { from }) });
}

/**
 * A refused send's words are `key`'s draft again: every box of it shows them. Without `held`,
 * claimFailedDraft took them (the draft is exactly them). With `held` (the stored draft as the
 * refusal came: it was edited since, and the send has no row of its own), every box puts them in
 * front of what it holds and keeps that, and the store keeps the same whatever the boxes did
 * (no box left, or each only showed it): the stored draft and the boxes agree after a refusal,
 * and no word is lost. Returns whether a box took them.
 */
export function draftSentBack(key: string, text: string, sent: number, from?: unknown, held?: string): boolean {
  const took = tell({ kind: 'back', key, text, since: sent, ...(from === undefined ? {} : { from }), ...(held === undefined ? {} : { held }) });
  // A box that wrote its own words since keeps the refused ones in them (refusedInFront).
  if (held !== undefined && shownDraft(key) === held) writeDraft(key, refusedInFront(text, held));
  return took;
}

/** Local composer ownership, never sent to the server. */
export interface DraftOrigin {
  readonly key: string; readonly text: string; readonly sent: number;
  /** The recordings dictated into the draft whose words it sent, with the box's own text (utils/dictation-takes.ts): the send carries them. */
  readonly dictation?: SentDictation;
  /** A saved message (Save for later) sent under its claim: the server removes it with the send, and
   *  a failed send leaves no bubble to retry (the saved one stays the only copy). */
  readonly saved?: { readonly id: string; readonly token: string };
}

export function draftOriginOf(key: string, text: string, dictation?: SentDictation | null): DraftOrigin {
  return { key, text, sent: ++saveSeq, ...(dictation ? { dictation } : {}) };
}

const revisions = new Map<string, { mark: number; origin?: number }>();

/** The draft's words; undefined when storage cannot be read (never taken for empty). */
const storedDraft = (key: string): string | undefined => { try { return localStorage.getItem(key) ?? ''; } catch { return undefined; } };

// A refused send's ownership across a reload: its session and user-line uuid, the
// draft key, and a hash and META stamp of the words (never the words). This browser only.
const FAILED_KEY = 'walnut-failed-drafts';
interface FailedDraft { sid: string; uuid: string; key: string; hash: string; stamp: number }
const bound = new WeakMap<DraftOrigin, { sid: string; uuid: string }>();
/** Claimed (refused) origins only, by session and uuid: an accepted send is never held here. */
const boundBy = new Map<string, DraftOrigin>();
const unbindKey = (key: string): void => { for (const [k, o] of boundBy) if (o.key === key) boundBy.delete(k); };
/** Origins whose claim was written to FAILED_KEY: their settle checks that record again. */
const persisted = new WeakSet<DraftOrigin>();
const isFailedDraft = (r: unknown): r is FailedDraft => {
  const x = r as Partial<FailedDraft> | null;
  return !!x && typeof x.sid === 'string' && typeof x.uuid === 'string' && typeof x.key === 'string'
    && typeof x.hash === 'string' && typeof x.stamp === 'number' && Number.isFinite(x.stamp);
};
function failedRecords(): FailedDraft[] {
  try {
    const v: unknown = JSON.parse(rawLocalStorage.get(FAILED_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter(isFailedDraft) : [];
  } catch { return []; }
}
function dropFailed(drop: (r: FailedDraft) => boolean): void {
  const list = failedRecords();
  const next = list.filter((r) => !drop(r));
  if (next.length === list.length) return;
  try { if (next.length) rawLocalStorage.set(FAILED_KEY, JSON.stringify(next)); else rawLocalStorage.remove(FAILED_KEY); } catch { /* storage off */ }
}
const failedOf = (origin: DraftOrigin): FailedDraft | undefined => {
  const b = bound.get(origin);
  return b ? failedRecords().find((r) => r.sid === b.sid && r.uuid === b.uuid) : undefined;
};
/** The record still describes the stored words: same key, hash and META stamp. */
const recordHolds = (r: FailedDraft | undefined, key: string, stored: string | undefined): boolean =>
  !!r && r.key === key && !!stored?.trim() && draftHash(stored) === r.hash && readMeta()[key] === r.stamp;

/** The send of `origin` goes to `sid` as the user line `uuid` (useSessionSend). */
export function bindDraftOrigin(origin: DraftOrigin, sid: string, uuid: string): void {
  bound.set(origin, { sid, uuid });
}

/** A failed send's words become the key's revision, unless it was edited (or emptied) since the send: 0. */
export function claimFailedDraft(origin: DraftOrigin): number {
  if ((revisions.get(origin.key)?.mark ?? 0) > origin.sent) return 0;
  const stored = storedDraft(origin.key);
  if (stored !== undefined && stored.trim() && stored.trim() !== origin.text.trim()) return 0;
  if (stored !== undefined && !stored.trim()) writeDraft(origin.key, origin.text);
  const mark = ++saveSeq;
  revisions.set(origin.key, { mark, origin: origin.sent });
  // Unreadable storage: the box gets its words back, but nothing is kept across a reload.
  const b = bound.get(origin);
  if (b) boundBy.set(`${b.sid}\n${b.uuid}`, origin);
  const now = stored === undefined ? undefined : storedDraft(origin.key);
  const stamp = readMeta()[origin.key];
  if (b && now?.trim() && stamp !== undefined) {
    try {
      const list = failedRecords().filter((r) => !(r.sid === b.sid && r.uuid === b.uuid));
      rawLocalStorage.set(FAILED_KEY, JSON.stringify([...list, { sid: b.sid, uuid: b.uuid, key: origin.key, hash: draftHash(now), stamp }]));
      persisted.add(origin);
    } catch { /* storage off: memory ownership only */ }
  }
  // The stored words are the same, so nothing was written; what the key shows changed all the same (shownDraft): a card that says "Not sent" beside words that wait hears it here.
  draftKeysChanged();
  return mark;
}

/** The refused send `uuid` of `sid` still owns its draft: the origin it has, or (after a reload) a new one. */
export function adoptFailedDraft(sid: string, uuid: string): DraftOrigin | undefined {
  const known = boundBy.get(`${sid}\n${uuid}`);
  if (known) return !persisted.has(known) || recordHolds(failedOf(known), known.key, storedDraft(known.key)) ? known : undefined;
  const r = failedRecords().find((x) => x.sid === sid && x.uuid === uuid);
  // Any revision here (typed, an external write) is newer than the record.
  if (!r || revisions.has(r.key)) return undefined;
  const stored = storedDraft(r.key);
  if (stored === undefined) return undefined;
  if (!recordHolds(r, r.key, stored)) {
    dropFailed((x) => x.sid === sid && x.uuid === uuid);
    return undefined;
  }
  const origin: DraftOrigin = { key: r.key, text: stored, sent: ++saveSeq };
  bindDraftOrigin(origin, sid, uuid);
  boundBy.set(`${sid}\n${uuid}`, origin);
  persisted.add(origin);
  revisions.set(r.key, { mark: ++saveSeq, origin: origin.sent });
  return origin;
}

/** Dismissed: the refused send gives up its ownership; the draft stays. */
export function forgetFailedDraft(origin: DraftOrigin): void {
  const b = bound.get(origin);
  if (!b) return;
  if (boundBy.get(`${b.sid}\n${b.uuid}`) === origin) boundBy.delete(`${b.sid}\n${b.uuid}`);
  dropFailed((r) => r.sid === b.sid && r.uuid === b.uuid);
}

/** History holds the user line of a refused send (the server took it after all): settled as a Retry. */
export function settleConfirmedDrafts(sid: string, rows: ReadonlyArray<RowWithSendUuids>): void {
  const mine = failedRecords().filter((r) => r.sid === sid);
  if (mine.length === 0) return;
  const ids = new Set<string>();
  for (const m of rows) for (const u of sendUuidsOfRow(m)) ids.add(u);
  for (const r of mine) {
    if (!ids.has(r.uuid)) continue;
    const origin = adoptFailedDraft(sid, r.uuid);
    if (origin) settleRetriedDraft(origin);
  }
}

const settledListeners = new Set<(origin: DraftOrigin) => void>();
/** A Retry settled `origin`'s words (what kept them goes: a draft row, a card's pictures). Boxes empty through onDraftSendNews. */
export function onDraftSettled(cb: (origin: DraftOrigin) => void): () => void {
  settledListeners.add(cb);
  return () => { settledListeners.delete(cb); };
}

/** A Retry was accepted: the restored words go and count as sent, unless typed again since (the same words too). */
export function settleRetriedDraft(origin: DraftOrigin): boolean {
  const stored = storedDraft(origin.key);
  if (revisions.get(origin.key)?.origin !== origin.sent || stored === undefined || (stored.trim() && stored.trim() !== origin.text.trim())) return false;
  // Another tab's write of the same words may not have reached this one as an event yet.
  if (persisted.has(origin) && !recordHolds(failedOf(origin), origin.key, stored)) return false;
  revisions.delete(origin.key);
  unbindKey(origin.key);
  const b = bound.get(origin);
  dropFailed((r) => r.key === origin.key || (r.sid === b?.sid && r.uuid === b?.uuid));
  markDraftSent(origin.key, origin.text);
  // Every box showing the restored words empties, focused or not, whenever it was typed in.
  tell({ kind: 'taken', key: origin.key, text: origin.text, since: Number.POSITIVE_INFINITY });
  for (const cb of [...settledListeners]) { try { cb(origin); } catch { /* one box never stops another */ } }
  writeDraft(origin.key, '');
  return true;
}

/** A draft as a JSON value (a form's several fields under one key). */
export function readDraftJson<T>(key: string): T | undefined {
  const raw = readDraft(key);
  if (!raw) return undefined;
  try { return JSON.parse(raw) as T; } catch { return undefined; }
}
export function writeDraftJson(key: string, value: unknown): void {
  writeDraft(key, value === undefined ? '' : JSON.stringify(value));
}

// ── Changes seen by every open box of a key ──

type DraftListener = (text: string) => void;
const listeners = new Map<string, Set<DraftListener>>();

/** Called when the key's draft changes: another box of this window, another tab, window or device. */
export function subscribeDraft(key: string, cb: DraftListener): () => void {
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(cb);
  return () => { set!.delete(cb); if (set!.size === 0) listeners.delete(key); };
}
/** The key takeFromDraft is writing: each box of this page was told, and one that holds words another page stored over keeps them. */
let settledHere: string | null = null;
function emit(key: string): void {
  draftKeysChanged();
  if (settledHere === key) return;
  // A send's own write of its words (they stay stored while it is on its way) is no draft to show.
  const text = shownDraft(key);
  for (const cb of listeners.get(key) ?? []) { try { cb(text); } catch { /* one box never stops another */ } }
}

// ── Words a box holds a moment before it writes them ──

const owing = new Set<() => void>();
/**
 * `save` writes the words a box still owes the store; called as the page goes (a reload, a close, the
 * window hidden), when the box's own timer would never fire. It writes what was typed here and is not
 * written yet, nothing else: a box with nothing owed may show older words than another window stored.
 */
export function onPageGoing(save: () => void): () => void { owing.add(save); return () => { owing.delete(save); }; }
/** Every box of this window writes what it still owes now. */
export function saveOwedWords(): void { for (const save of [...owing]) { try { save(); } catch { /* one box never stops another */ } } }

let started = false;

let serversRead = false;
/** Whether the drafts this browser opened with hold what the server keeps, or never will (offline): onDraftKeys tells when. */
export const serversDraftsRead = (): boolean => serversRead;

/**
 * Merge the server's drafts into this browser, then mirror every draft write.
 * `firstRead: 'before-render'`: await before the first render (boxes read their draft in a
 * useState initializer). `'background'` (the console, console-boot.ts): resolves at once, and the
 * server's drafts reach the open boxes when it answers. Never throws; offline keeps this browser's drafts.
 */
export async function initDraftSync(opts: { firstRead?: 'before-render' | 'background' } = {}): Promise<void> {
  if (started || typeof window === 'undefined') return;
  await startDraftMirror({
    // A raw write of words into the key (not through writeDraft) is a new revision, as writeDraft's.
    written: (key, value) => { if (value !== null && doorWrite !== key) noteWrittenRevision(key); emit(key); },
    isSentCopy: (key, text, stampedAt) => isSentDraftCopy(key, text, undefined, stampedAt),
    adopted: (key) => { revisions.set(key, { mark: ++saveSeq }); },
    show: emit,
    read: () => { serversRead = true; draftKeysChanged(); },
    saveOwed: saveOwedWords,
  }, opts);
  started = true;
  // Another tab of this browser wrote a draft: open boxes here follow it.
  window.addEventListener('storage', (e) => {
    if (!e.key || !isDraftKey(e.key)) return;
    const before = saveSeq;
    revisions.set(e.key, { mark: ++saveSeq });
    emit(e.key);
    // Removed there (its send was accepted, or the box was cleared): a box here still showing exactly
    // those words, untouched, empties too, focused or not, so it agrees with the draft (a focused box
    // ignores the change above, and a send's words stayed in a focused popout box). Words that window
    // moved to the session that took over are not done with: a box he writes them in goes on with them.
    if (e.newValue) { arrived = { key: e.key, text: e.newValue }; return; }
    const moved = !!e.oldValue && movedAway(e.key, e.oldValue);
    arrived = null;
    if (e.newValue === null && e.oldValue?.trim() && !moved) tell({ kind: 'taken', key: e.key, text: e.oldValue, since: before });
  });
}
