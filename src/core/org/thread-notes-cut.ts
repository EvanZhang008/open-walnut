/**
 * Step `earlier_notes`: the copy of an older reply cut from the end of a newer one (2026-12-25: every message is drawn
 * as a separate card, so a text held by two of them shows twice). Until 2026-12-23 a write kept the result it replaced under its own words, "Earlier on
 * this card", and the stored reply held both. Each is a message of its own now, so the older one was drawn twice.
 *
 * Only a copy goes: a note that is, letter for letter, another reply's own words or the first post's. One that is not (cut short
 * by the card's room, too) stays where it is, and is named. From a reply he has not read, a copy goes only where those words are for him to
 * read in the other message too, or he acted on that one himself (readByHim): an older one marked done as the newer took its place was perhaps never
 * read, and its words stand unread in the newer one alone. Nothing but the text of
 * that one reply changes: not its time, not what he has read, and not the card's summary. Pure.
 */
import { ownText, paragraphsOf } from './thread-requests-replies.js';
import { hisOwnAct } from './thread-requests.js';
import { norm } from './thread-text-stands.js';
import { earlierHeadFor, notesIn } from './thread-reply-view.js';
import { isRaw, refOf, repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';

export interface NotesCut {
  made: Raw;
  /** The replies a copy was cut from: `unread` one he has not read. */
  cut: Array<{ reply: string; unread: boolean }>;
  /** Those that still hold a note whose words stand nowhere else. */
  left: string[];
  /** Those he has not read that keep a copy, for he may not have read the older message either. */
  unread: string[];
  characters: number;
}

type Acted = { how?: string; by?: string };
/** He read it himself. Of an `ack` only his own press says so (`by`): one without may be a session's (thread-requests.ts ThreadReply.acted). */
const readByHim = (a: Acted): boolean => (a.how === 'ack' ? a.by === 'human' : hisOwnAct(a.how));
export function notesCut(t: Raw): NotesCut {
  const out: NotesCut = { made: t, cut: [], left: [], unread: [], characters: 0 };
  const all = storedReplies(t).filter((r) => typeof r.text === 'string');
  if (!all.some((r) => notesIn(r.text as string).length)) return out;
  const post = isRaw(t.opener) && typeof t.opener.text === 'string' ? [{ text: t.opener.text, seen: t.opener.by === 'human' }] : [];
  const cutFrom = (r: Raw): Raw => {
    const text = typeof r.text === 'string' ? r.text : '', own = ownText(text), notes = own === text.trim() ? [] : notesIn(text);
    if (!notes.length) return r;
    const others = [...post, ...all.filter((x) => x !== r).map((x) => ({ text: ownText(x.text as string), seen: !x.acted || readByHim(x.acted as Acted) }))];
    // A whole text, never a part of one.
    const on = (xs: typeof others) => (words: string): boolean => xs.some((x) => norm(x.text) === norm(words)), anywhere = on(others), stands = r.acted ? anywhere : on(others.filter((x) => x.seen));
    // A note may hold several messages, one after the other: each then stands by itself.
    const stay = notes.filter((n) => !stands(n) && !paragraphsOf(n).every(stands));
    if (stay.length) (stay.every((n) => anywhere(n) || paragraphsOf(n).every(anywhere)) ? out.unread : out.left).push(refOf(r));
    if (stay.length === notes.length) return r;
    const now = [own, ...stay.map((n) => `${earlierHeadFor(own, n)} ${n}`)].join('\n\n');
    out.cut.push({ reply: refOf(r), unread: !r.acted });
    out.characters += text.length - now.length;
    return { ...r, text: now };
  };
  const made = withHeads(t, (h) => (repliesIn(h).length ? { ...h, replies: (h.replies as unknown[]).map((r) => (isRaw(r) ? cutFrom(r) : r)) } : h));
  return out.cut.length ? { ...out, made } : out;
}
