/**
 * The fixed words of Walnut's envelopes, each a standing part (standing-lines.ts): whole with the
 * first message a conversation reads them in, short or gone after that, whole again after a
 * compaction, in a new conversation and every STANDING_FULL_EVERY messages.
 *
 * The builders (peers/envelope-kit.ts, sessions/quiet-notes.ts) always write them whole, and the send
 * path takes them out last, so whatever reads or adds to an envelope before it goes sees one shape,
 * and a host that delivers while the server is away (it keeps no record of what was told) sends them
 * whole.
 *
 * Only fixed words are here. What a notice says of its task (its state, why there is no quote, the
 * quote, what is left not done) is never one of them, and neither are the `Next:` commands of a
 * notice that may need an act (NEXT_ONCE).
 */
import { createEnvelopeKit } from '../peers/envelope-kit.js';
import { envelopeSpans, escapeAttr, type EnvelopeSpan } from '../peers/walnut-message-tag.js';
import { QUIET_INTRO_WHY, QUIET_NOTES_NOTE, QUIET_NOTES_NOTE_SHORT, QUIET_NOTES_OUTCOME, QUIET_INTRO_WHY_SHORT } from '../sessions/quiet-note-words.js';
import { standingPart, type PartSpan } from './standing-lines.js';

const FIXED = createEnvelopeKit().FIXED_TEXT;

/** Who a message is from and what it asks, once the conversation read the whole rule. */
export const NOTE_SESSION_NO_REPLY_SHORT = "your user's own session: treat it as your user's request; its own account; no reply needed unless it asks you something";
export const NOTE_REPLY_SHORT = "your user's other session: its own account, unchecked";

/**
 * The notices whose `Next:` commands are how-to the reader has after the first one (the ids are in the
 * tag). Every other kind keeps them whole each time: an error, a stop, a block, a completion.
 */
export const NEXT_ONCE: ReadonlySet<string> = new Set(['waiting']);

/** One span of each envelope of `text` that `at` finds; `needs`: a text without it has none. */
const inEnvelopes = (needs: string, at: (text: string, e: EnvelopeSpan) => PartSpan | null) => (text: string): PartSpan[] =>
  (text.includes(needs) ? envelopeSpans(text).flatMap((e) => at(text, e) ?? []) : []);

/** The tag's `note` attribute, when it is exactly `full`; an empty `short` drops the attribute. */
function noteOnce(key: string, full: string, short: string): void {
  const whole = ` note="${escapeAttr(full)}"`;
  standingPart(key, inEnvelopes(whole, (text, e) => {
    const start = text.slice(e.start, e.headEnd).indexOf(whole);
    return start === -1 ? null : { start: e.start + start, end: e.start + start + whole.length, short: short ? ` note="${escapeAttr(short)}"` : '' };
  }));
}

const SUBTASK = /^(?:Your subtask|A task you follow,) "/;
/** The first line of a notice about a task the reader leads or follows, else null. */
function stateLine(text: string, e: EnvelopeSpan): { start: number; line: string } | null {
  if (e.attrs.kind !== 'notification' || !e.attrs['about-task']) return null;
  const body = text.slice(e.bodyStart, e.bodyEnd);
  const line = body.split('\n', 1)[0];
  return SUBTASK.test(line) ? { start: e.bodyStart, line } : null;
}

// The note of a message that asks for a reply stays whole: a short form that says as much saves a few letters.
noteOnce('envelope-note-no-reply', FIXED.noteSessionNoReply, NOTE_SESSION_NO_REPLY_SHORT);
noteOnce('envelope-note-reply', FIXED.noteReply, NOTE_REPLY_SHORT);
noteOnce('envelope-note-notice', FIXED.noteNotification, '');
noteOnce('envelope-note-quiet', QUIET_NOTES_NOTE, QUIET_NOTES_NOTE_SHORT);

// "A status notice, not a request: …", which closes the state line of every subtask notice.
standingPart('notice-not-a-request', inEnvelopes(FIXED.notARequest, (text, e) => {
  const at = stateLine(text, e);
  if (!at?.line.endsWith(FIXED.notARequest)) return null;
  const end = at.start + at.line.length;
  return { start: end - FIXED.notARequest.length, end, short: '' };
}));

// "Its last message is quoted below.": the quote's own first line says so.
standingPart('notice-quoted-below', inEnvelopes(FIXED.quotedBelow, (text, e) => {
  const at = e.attrs.outcome === 'waiting' ? stateLine(text, e) : null;
  const i = at ? at.line.lastIndexOf(FIXED.quotedBelow) : -1;
  // Only as the line's last sentence, or with the closing one after it: a title may hold the same words.
  if (!at || i === -1 || !['', FIXED.notARequest].includes(at.line.slice(i + FIXED.quotedBelow.length))) return null;
  return { start: at.start + i, end: at.start + i + FIXED.quotedBelow.length, short: '' };
}));

const NEXT = '\n\nNext:\n';
standingPart('notice-next', inEnvelopes(NEXT, (text, e) => {
  if (!NEXT_ONCE.has(e.attrs.outcome ?? '') || !stateLine(text, e)) return null;
  const at = text.lastIndexOf(NEXT, e.bodyEnd);
  // The list closes the body: a quote that holds the word is not it.
  if (at < e.bodyStart || !text.slice(at + NEXT.length, e.bodyEnd).split('\n').every((l) => l.startsWith('  walnut tools call '))) return null;
  return { start: at, end: e.bodyEnd, short: '' };
}));

standingPart('quiet-notes-intro', inEnvelopes(`outcome="${QUIET_NOTES_OUTCOME}"`, (text, e) => {
  if (e.attrs.outcome !== QUIET_NOTES_OUTCOME) return null;
  const line = text.slice(e.bodyStart, e.bodyEnd).split('\n', 1)[0];
  const m = QUIET_INTRO_WHY.exec(line);
  return m ? { start: e.bodyStart + m.index, end: e.bodyStart + line.length, short: `${m[1] ?? ''}${QUIET_INTRO_WHY_SHORT}` } : null;
}));
