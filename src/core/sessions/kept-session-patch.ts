/**
 * A session metadata patch the cloud companion kept while the Mac was away, applied on the Mac when it is
 * back (its journal: offline-merge/apply-session-meta.ts; its older queue: the relayed `patch` with
 * `note_from`). The session's note is a person's text, and by then an agent or another window may have
 * written it: nobody is there to answer a conflict, so both writers' words stay.
 *
 *   the Mac's note now                        result
 *   the text the edit was made from           the companion's text
 *   changed                                   the line merge (text-merge.ts), and where both changed the same
 *                                             lines, the companion's and the Mac's under them
 *   changed, and the text the edit was made   both whole texts, the companion's first (as an open note box
 *   from is not known                         shows them, SessionNotes.tsx)
 *
 * A companion from before this sends no `noteFrom` at all: whether the Mac's note changed since is then not
 * known, and keeping both would double every note edited away and bring a cleared one back. Its text is the
 * note, as it was before, and the text it replaced is told (KeptNoteEvents.replacing: the drain's letter).
 *
 * A task's text that conflicts keeps the newer side and names the other in a letter. A session's note has no
 * time of its own to say which is newer, and it is short: both fit in it.
 */
import { computeContentHash } from '../../utils/file-ops.js';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import type { SessionRecord } from '../types.js';
import type { ConflictEntry } from '../offline-merge/conflict-log.js';
import { keepBothOffLoop } from '../offline-merge/text-merge.js';
import { SessionControlError } from './session-controls.js';
import { patchSession, SESSION_NOTE_MAX_CHARS } from './session-lifecycle.js';

/** The note an edit was made from: its text when the companion had it, else the hash its writer named, else neither. */
export interface NoteFrom { text?: string; hash?: string }

/** Off the wire: undefined for a record that names none (an older companion's); in one, anything but a string is not known. */
export function noteFromOf(v: unknown): NoteFrom | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const { text, hash } = v as { text?: unknown; hash?: unknown };
  return { ...(typeof text === 'string' ? { text } : {}), ...(typeof hash === 'string' && hash ? { hash } : {}) };
}

const linesOf = (text: string): string[] => text.split('\n').map((l) => l.trim());

/** Every line of `part` is in `whole`, in the same order. */
function hasLinesOf(whole: string, part: string): boolean {
  const lines = linesOf(whole);
  let at = 0;
  return linesOf(part).filter(Boolean).every((l) => {
    const i = lines.indexOf(l, at);
    at = i + 1;
    return i !== -1;
  });
}

/** The note that keeps what the companion's writer saved and what the Mac has now. */
export async function settleKeptNote(mac: string, value: string, from: NoteFrom): Promise<string> {
  if (mac === value || mac === from.text) return value;
  if (from.text === undefined && from.hash && computeContentHash(mac) === from.hash) return value;
  if (from.text !== undefined) {
    const both = await keepBothOffLoop(from.text, mac, value).catch((err): null => {
      log.session.warn('a kept session note could not be merged, both texts are kept', { err: String(err) });
      return null;
    });
    if (both !== null) return both;
  }
  // The text it was made from is not known (or the merge could not run, and is not tried for ever): both whole
  // texts, unless one has it all (a patch delivered again after a crash).
  if (hasLinesOf(mac, value)) return mac;
  if (hasLinesOf(value, mac)) return value;
  return `${value.trimEnd()}\n\n${mac}`;
}

/** How often a note that is written again between the read and the write is settled again. */
const TRIES = 5;

export interface KeptNoteEvents {
  /** The Mac's text the companion's is about to replace, unmerged (`from` undefined). Before the write; again when it is tried again. */
  replacing?(mac: string, session: SessionRecord): void;
  /** The patch's note is in the session (as `text`), whatever comes of its other fields. */
  noteIn?(text: string): void;
}

/**
 * Apply a kept patch: its note as above, first (a refusal of another field never takes the words), the rest as
 * the online patch does. `from` undefined: the record of a companion that names none.
 */
export async function patchKeptSession(
  sessionId: string, patch: Record<string, unknown>, from: NoteFrom | undefined, events: KeptNoteEvents = {},
): Promise<SessionRecord> {
  const { human_note: value, ...rest } = patch;
  if (typeof value !== 'string' || value.length > SESSION_NOTE_MAX_CHARS) return patchSession(sessionId, patch);
  const { getSessionByClaudeId, updateSessionRecordConditionally, emitSessionStatusChanged } = await import('../session-tracker.js');
  for (let i = 0; ; i++) {
    if (i >= TRIES) throw new Error(`the note of session ${sessionId} kept changing while a kept edit of it was applied`);
    const record = await getSessionByClaudeId(sessionId);
    if (!record) throw new SessionControlError('session not found', 404);
    const now = record.human_note ?? '';
    // Two texts of the longest kind can pass the length a save may have: kept whole all the same.
    const text = from ? await settleKeptNote(now, value, from) : value;
    if (text === now) { events.noteIn?.(text); break; }
    if (!from && now.trim()) events.replacing?.(now, record);
    const written = await updateSessionRecordConditionally(sessionId, { human_note: text }, (cur) => (cur.human_note ?? '') === now, { judgeStub: true });
    if (!written) continue;
    log.session.info('a session note kept while away is here', { sessionId, merged: text !== value, chars: text.length });
    emitSessionStatusChanged(written, {}, ['*']);
    events.noteIn?.(text);
    break;
  }
  if (Object.keys(rest).length > 0) return patchSession(sessionId, rest);
  const after = await getSessionByClaudeId(sessionId);
  if (!after) throw new SessionControlError('session not found', 404);
  return after;
}

/** The conflict-log entry of a note the companion's text replaced here, for the letter: both texts in full. */
export function replacedNoteEntry(session: SessionRecord, mac: string, value: unknown): Omit<ConflictEntry, 'seq' | 'recordKind'> {
  return { kind: 'task-field', ...(session.taskId ? { taskId: session.taskId } : {}), field: 'human_note', mac, replica: value, kept: 'replica', why: 'no-version' };
}

/**
 * A kept patch the companion's older queue relays (`note_from`): as patchKeptSession, with a letter of its own
 * when it replaced the Mac's text (the journal's records go in their drain's letter, apply-session-meta.ts).
 */
export async function patchRelayedKeptSession(sessionId: string, patch: Record<string, unknown>, noteFrom: unknown): Promise<SessionRecord> {
  const { ConflictLog } = await import('../offline-merge/conflict-log.js');
  const { COMPANION_HOST_KEY } = await import('../offline-merge/companion-op.js');
  const { closeDrainLog, openDrainLog, sendConflictLetter } = await import('../offline-merge/letter.js');
  const conflicts = new ConflictLog(COMPANION_HOST_KEY, WALNUT_HOME);
  let noteIn = false;
  openDrainLog(conflicts.drainId);
  try {
    return await patchKeptSession(sessionId, patch, noteFromOf(noteFrom), {
      replacing: (mac, session) => {
        conflicts.retract([...conflicts.entries]);
        conflicts.addDurable([{ ...replacedNoteEntry(session, mac, patch.human_note), seq: 0, recordKind: 'session-meta' }]);
      },
      noteIn: () => { noteIn = true; },
    });
  } finally {
    if (!noteIn) conflicts.retract([...conflicts.entries]);
    else if (conflicts.entries.length > 0) await sendConflictLetter(conflicts);
    closeDrainLog(conflicts.drainId);
  }
}
