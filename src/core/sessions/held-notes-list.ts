/**
 * What waits for one session's next message, as a list a person can read (experiment
 * held_notes_visible; GET /api/sessions/:sessionId/held-notes). Read only: the hold itself
 * (held-notices.ts, held-notices-store.ts) is not changed.
 *
 * A note for a task that waits on the user can stay held for a long time, and a held note is in no
 * chat, so without this list nobody sees it, even when its content is time-sensitive. Every held
 * item is listed: each part of a folded key and each plain key, by the kinds in HELD_KINDS (a key
 * of no known kind still lists, as Walnut's, and is logged; tests/web/routes/session-held-notes.test.ts
 * fails on a hold call whose key is of no kind here). What the next take would drop (past its age
 * limit, or its requests all answered) is not listed, and neither is what a message has already
 * taken (the store's `taken`): it rides that queued row.
 */
import { log } from '../../logging/index.js';
import { parseWalnutMessage } from '../peers/walnut-message-tag.js';
import { senderTitleOf } from '../peers/sender-name.js';
import { cutEnd } from '../text-cut.js';
import { withoutCredentials, writtenTitleWithoutCredentials } from '../credential-text.js';
import { RIDES_WHY, WALNUT_RIDES_WHY, heldPartGoesAt, heldAsItRides, heldPartWhy, requestRowsOnce } from './held-notices.js';
import { DROP_TELL_KEY, QUIET_NOTE_KEY, held, metaOf, partTimes, storeLoading, storeOpened, storeUnread, type Held } from './held-notices-store.js';

/** Most characters of a note's title the list sends; the chat wraps it in full, so a longer one is cut here. */
export const HELD_TITLE_MAX = 500;

export interface HeldNoteView {
  /** The store key it waits under (one per sender or kind). */
  key: string;
  mid?: string;
  /** Its own title, else the first line of its words, plain. */
  title: string;
  /** Who sent it: the sending task's (or session's) title, a script's name, or "Walnut". */
  from: string;
  /** session | script | walnut, as the store says (Walnut's own when the store says nothing). */
  by: string;
  /** When it was held (ISO). */
  at: string;
  /** Why it still waits, when that is more than riding the next message (heldPartWhy): an agent's words. */
  why?: string;
  /** When it goes on its own (ISO), for a person (heldPartGoesAt); absent when no time is known. */
  goesAt?: string;
}

type Sender = { from: string; by: string };
type Kind = { prefix: string; sender: (key: string, v: Held, part: unknown, senders: SenderCache) => Promise<Sender> };
type SenderCache = Map<string, Promise<string>>;

/** The envelope's own sender (attrs.from) or its topic, else Walnut. */
function envelopeFrom(text: string): string {
  const env = parseWalnutMessage(text);
  return env?.attrs.about?.trim() || env?.attrs.from?.trim() || 'Walnut';
}

/** A Walnut notice: its envelope names who it is from (a part's own, else the notice's: a topic's lines have none). */
const walnutNotice = async (_key: string, v: Held, part: unknown): Promise<Sender> => {
  const words = part === null ? v.text : wordsOf(part);
  return { from: envelopeFrom(parseWalnutMessage(words) ? words : v.text), by: 'walnut' };
};

/** A script's or Walnut's sender name, from its key (`quiet-note:<label>@<host>`, session-send-core.ts). */
function labelOfKey(key: string): string {
  const rest = key.slice(QUIET_NOTE_KEY.length);
  const at = rest.lastIndexOf('@');
  return (at > 0 ? rest.slice(0, at) : rest).replace(/^automation:\s*/, '').trim();
}

/** A sending session's name: its task's title, else the session's own (sender-name.ts), read once per list. */
function sessionTitle(sid: string | undefined, taskId: string | undefined, senders: SenderCache): Promise<string> {
  const k = `${sid ?? ''}\u0000${taskId ?? ''}`;
  let p = senders.get(k);
  if (!p) {
    p = (async () => {
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      const rec = sid ? await getSessionByClaudeId(sid).catch(() => null) : null;
      return senderTitleOf(rec ? { title: rec.title, taskId: rec.taskId ?? taskId ?? null } : { taskId: taskId ?? null });
    })().catch(() => '');
    senders.set(k, p);
  }
  return p;
}

/**
 * Every kind of held key (the writers: quiet-notes.ts, org/direction-notice.ts, wake-policy.ts,
 * topics/topic-delivery.ts, held-notices-sweep.ts, subtask-notices.ts, session-request-notify.ts,
 * topics/topic-replies.ts, pods/sessions-back.ts). Longest prefix first: threads-below is a quiet-note key too, one an older
 * release held (the user's words on threads of tasks below a leader) that can still be on disk.
 */
export const HELD_KINDS: readonly Kind[] = [
  { prefix: `${QUIET_NOTE_KEY}threads-below`, sender: async () => ({ from: 'Your message on a thread below', by: 'walnut' }) },
  { prefix: `${QUIET_NOTE_KEY}direction`, sender: async () => ({ from: 'Direction your workers were given from outside your line', by: 'walnut' }) },
  {
    prefix: QUIET_NOTE_KEY,
    sender: async (key, _v, part, senders) => {
      const m = metaOf(part);
      const by = m.by ?? (key.startsWith(`${QUIET_NOTE_KEY}Walnut (`) ? 'walnut' : m.from ? 'session' : 'script');
      if (by === 'session') return { from: (await sessionTitle(m.from, m.fromTask, senders)) || 'a task', by };
      return { from: labelOfKey(key) || 'a script', by };
    },
  },
  { prefix: 'riding-notices', sender: walnutNotice },
  { prefix: 'topic:', sender: walnutNotice },
  { prefix: DROP_TELL_KEY, sender: async () => ({ from: 'Walnut', by: 'walnut' }) },
  { prefix: 'subtask-completed:', sender: walnutNotice },
  { prefix: 'request-timeout:', sender: walnutNotice },
  { prefix: 'overdue:', sender: walnutNotice },
  { prefix: 'topic-not-taken:', sender: walnutNotice },
  { prefix: 'pod-back:', sender: walnutNotice },
];

/** The kind of a held key, or null for a key no kind here knows. */
export function heldKindOf(key: string): Kind | null {
  return HELD_KINDS.find((k) => key === k.prefix || key.startsWith(k.prefix)) ?? null;
}

const unknownLogged = new Set<string>();

/** The first line of a notice's words that says something, out of its envelope and quote marks, with no code or password in it. */
export function firstLine(text: string): string {
  const body = withoutCredentials(parseWalnutMessage(text)?.body ?? text);
  for (const raw of body.split('\n')) {
    const line = raw.replace(/^\s*(?:>\s*)+/, '').replace(/\s+/g, ' ').trim();
    if (line) return line;
  }
  return '';
}

/** The words a part carries: a quiet note's or a riding row's text, a topic fold's lines, or the part itself (an older riding row). */
function wordsOf(part: unknown): string {
  if (typeof part === 'string') return part;
  const p = part as { text?: unknown; lines?: unknown };
  if (typeof p?.text === 'string') return p.text;
  if (Array.isArray(p?.lines)) return p.lines.filter((l): l is string => typeof l === 'string').join('\n');
  return '';
}

/** A title past HELD_TITLE_MAX, cut on a character boundary; no ellipsis (the chat never marks text as cut). */
function capTitle(title: string): string {
  return title.length > HELD_TITLE_MAX ? title.slice(0, cutEnd(title, HELD_TITLE_MAX)) : title;
}

/**
 * The held store cannot answer for this session now: this process never opened it (it is not the
 * server that keeps it), or its file was there and could not be read, so what it held is not in
 * memory. Never answered as an empty list, which would read as "nothing waits".
 */
export class HeldNotesUnavailable extends Error {
  readonly code = 'held_notes_unavailable';
  constructor(readonly why: 'store_not_open' | 'store_unread' | 'timeout') {
    super(why === 'store_unread'
      ? 'Walnut could not read the notes that wait for this session from its store; what it holds waits there.'
      : why === 'timeout' ? 'Walnut could not list the notes that wait for this session in time; they still wait.'
        : 'This Walnut server does not keep the notes that wait for sessions.');
    this.name = 'HeldNotesUnavailable';
  }
}

/** Every held item for `sessionId`, oldest first; throws HeldNotesUnavailable when the store cannot answer. */
export async function listHeldNotes(sessionId: string, now = Date.now()): Promise<HeldNoteView[]> {
  const loading = storeLoading();
  if (loading) await loading;
  if (!storeOpened()) throw new HeldNotesUnavailable('store_not_open');
  if (storeUnread()) throw new HeldNotesUnavailable('store_unread');
  const slot = held.get(sessionId);
  if (!slot) return [];
  const senders: SenderCache = new Map();
  // The requests file is read once for the whole list, however many notices name requests.
  const rows = requestRowsOnce();
  const out: Array<HeldNoteView & { ms: number }> = [];
  for (const [key, kept] of [...slot]) {
    const v = await heldAsItRides(sessionId, key, kept, now, rows);
    if (!v) continue;
    let kind = heldKindOf(key);
    if (!kind) {
      if (!unknownLogged.has(key)) {
        unknownLogged.add(key);
        log.session.warn('held notes list: a held key of no known kind, listed as Walnut\'s', { sessionId, key });
      }
      kind = { prefix: '', sender: walnutNotice };
    }
    const parts = v.parts?.length ? v.parts : [null];
    const times = partTimes(v);
    for (const [i, part] of parts.entries()) {
      const m = metaOf(part);
      const ms = times[i] ?? v.at;
      const title = capTitle((typeof m.title === 'string' && writtenTitleWithoutCredentials(m.title.replace(/\s+/g, ' ').trim()))
        || firstLine(part === null ? v.text : wordsOf(part)) || firstLine(v.text) || '(no words)');
      const { from, by } = await kind.sender(key, v, part, senders);
      const mid = typeof m.mid === 'string' && m.mid ? m.mid : undefined;
      const why = heldPartWhy(sessionId, key, part);
      const goes = heldPartGoesAt(sessionId, key, part);
      out.push({
        key, ...(mid ? { mid } : {}), title, from, by, at: new Date(ms).toISOString(),
        ...(why !== RIDES_WHY && why !== WALNUT_RIDES_WHY ? { why } : {}),
        ...(goes !== null ? { goesAt: new Date(goes).toISOString() } : {}), ms,
      });
    }
  }
  return out.sort((a, b) => a.ms - b.ms).map(({ ms: _ms, ...rest }) => rest);
}
