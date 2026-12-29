/**
 * Step `earlier_notes`: the copy of an older reply cut from the end of a newer one (2026-12-25: every message is drawn
 * as a separate card, so a text held by two of them shows twice). Until 2026-12-23 a write kept the result it replaced under its own words, "Earlier on
 * this card", and the stored reply held both. Each is a message of its own now, so the older one was drawn twice.
 *
 * Only a copy goes: words that stand whole on the thread as another reply's own, or as its first post (saysNote, the rule
 * a write tells such a note by). A note that stands nowhere else stays where it is, and is named. Nothing but the text of
 * that one reply changes: not its time, not what he has read, and not the card's summary. Pure.
 */
import { ownText, paragraphsOf, saysNote } from './thread-requests-replies.js';
import { norm } from './thread-text-stands.js';
import { earlierHeadFor, notesIn } from './thread-reply-view.js';
import { isRaw, refOf, repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';

export interface NotesCut {
  made: Raw;
  /** The replies a copy was cut from: `unread` one he has not read. */
  cut: Array<{ reply: string; unread: boolean }>;
  /** Those that still hold a note whose words stand nowhere else. */
  left: string[];
  characters: number;
}

export function notesCut(t: Raw): NotesCut {
  const out: NotesCut = { made: t, cut: [], left: [], characters: 0 };
  const all = storedReplies(t).filter((r) => typeof r.text === 'string');
  if (!all.some((r) => notesIn(r.text as string).length)) return out;
  const post = isRaw(t.opener) && typeof t.opener.text === 'string' ? [t.opener.text] : [];
  const cutFrom = (r: Raw): Raw => {
    const text = typeof r.text === 'string' ? r.text : '', own = ownText(text), notes = own === text.trim() ? [] : notesIn(text);
    if (!notes.length) return r;
    const others = [...post, ...all.filter((x) => x !== r).map((x) => ownText(x.text as string))];
    // A whole text, or the first words of one the card's room cut: never a sentence inside another.
    const stands = (words: string): boolean => others.some((x) => norm(x) === norm(words) || (norm(words).endsWith('\u2026') && saysNote(x, words)));
    // A note may hold several messages, one after the other: each then stands by itself.
    const stay = notes.filter((n) => !stands(n) && !paragraphsOf(n).every(stands));
    if (stay.length) out.left.push(refOf(r));
    if (stay.length === notes.length) return r;
    const now = [own, ...stay.map((n) => `${earlierHeadFor(own, n)} ${n}`)].join('\n\n');
    out.cut.push({ reply: refOf(r), unread: !r.acted });
    out.characters += text.length - now.length;
    return { ...r, text: now };
  };
  const made = withHeads(t, (h) => (repliesIn(h).length ? { ...h, replies: (h.replies as unknown[]).map((r) => (isRaw(r) ? cutFrom(r) : r)) } : h));
  return out.cut.length ? { ...out, made } : out;
}
