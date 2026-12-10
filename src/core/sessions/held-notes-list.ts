/**
 * What waits for one session's next message, as a list a person can read (experiment
 * held_notes_visible; GET /api/sessions/:sessionId/held-notes). Read only: the hold itself
 * (held-notices.ts, held-notices-store.ts) is not changed.
 *
 * 2026-12-10: eight Slack digest notes for a task that waited on the user sat held 11 to 22 hours,
 * one of them a meeting the next morning; a held note was in no chat, so nobody saw it. Every held
 * item is listed: each part of a folded key (a quiet note of a session, a script or Walnut, a
 * threads-below batch, a topic's lines, a sender's tell, a row of riding notices) and each plain
 * key (a subtask's completion, a request past its deadline, an overdue reminder, a topic not taken).
 * What a message has already taken (the store's `taken`) is not listed: it rides that queued row.
 */
import { parseWalnutMessage } from '../peers/walnut-message-tag.js';
import { senderTitleOf } from '../peers/sender-name.js';
import { heldNoteState } from './held-notices.js';
import { DROP_TELL_KEY, QUIET_NOTE_KEY, held, metaOf, storeLoading, type Held } from './held-notices-store.js';

export interface HeldNoteView {
  /** The store key it waits under (one per sender or kind). */
  key: string;
  mid?: string;
  /** Its own title, else the first line of its words, plain. */
  title: string;
  /** Who sent it: the sending task's title, a script's name, or "Walnut". */
  from: string;
  /** session | script | walnut, as the store says (Walnut's own when the store says nothing). */
  by: string;
  /** When it was held (ISO). */
  at: string;
  /** Why it still waits (heldNoteState), when the note has a message id. */
  why?: string;
}

const RIDES = 'it rides this session\'s next message; it starts no turn of its own';
const THREADS_BELOW_KEY = `${QUIET_NOTE_KEY}threads-below`;

/** The first line of a notice's words that says something, out of its envelope and quote marks. */
export function firstLine(text: string): string {
  const body = parseWalnutMessage(text)?.body ?? text;
  for (const raw of body.split('\n')) {
    const line = raw.replace(/^\s*(?:>\s*)+/, '').replace(/\s+/g, ' ').trim();
    if (line) return line;
  }
  return '';
}

/** The words a part carries: a quiet note's text, a topic fold's lines, or the part itself (riding notices). */
function wordsOf(part: unknown): string {
  if (typeof part === 'string') return part;
  const p = part as { text?: unknown; lines?: unknown };
  if (typeof p?.text === 'string') return p.text;
  if (Array.isArray(p?.lines)) return p.lines.filter((l): l is string => typeof l === 'string').join('\n');
  return '';
}

/** A script's or Walnut's sender name, from its key (`quiet-note:<label>@<host>`, session-send-core.ts). */
function labelOfKey(key: string): string {
  const rest = key.slice(QUIET_NOTE_KEY.length);
  const at = rest.lastIndexOf('@');
  return (at > 0 ? rest.slice(0, at) : rest).replace(/^automation:\s*/, '').trim();
}

/** The envelope's own sender (attrs.from) or its topic, else Walnut. */
function envelopeFrom(text: string): string {
  const env = parseWalnutMessage(text);
  return env?.attrs.about?.trim() || env?.attrs.from?.trim() || 'Walnut';
}

async function fromOf(key: string, v: Held, part: unknown): Promise<{ from: string; by: string }> {
  const m = metaOf(part);
  if (key === THREADS_BELOW_KEY) return { from: 'Your message on a thread below', by: 'walnut' };
  if (key === DROP_TELL_KEY) return { from: 'Walnut', by: 'walnut' };
  if (key.startsWith(QUIET_NOTE_KEY)) {
    const by = m.by ?? (key.startsWith(`${QUIET_NOTE_KEY}Walnut (`) ? 'walnut' : m.from ? 'session' : 'script');
    if (by === 'session') {
      const title = await senderTitleOf({ taskId: m.fromTask ?? null }).catch(() => '');
      return { from: title || 'a task', by };
    }
    return { from: labelOfKey(key) || 'a script', by };
  }
  return { from: envelopeFrom(typeof part === 'string' ? part : v.text), by: m.by ?? 'walnut' };
}

/** Every held item for `sessionId`, oldest first. */
export async function listHeldNotes(sessionId: string): Promise<HeldNoteView[]> {
  const loading = storeLoading();
  if (loading) await loading;
  const slot = held.get(sessionId);
  if (!slot) return [];
  const out: Array<HeldNoteView & { ms: number }> = [];
  for (const [key, v] of [...slot]) {
    const parts = v.parts?.length ? v.parts : [null];
    for (const part of parts) {
      const m = metaOf(part);
      const ms = typeof m.at === 'number' && Number.isFinite(m.at) ? m.at : v.at;
      const title = (typeof m.title === 'string' && m.title.replace(/\s+/g, ' ').trim()) || firstLine(part === null ? v.text : wordsOf(part)) || firstLine(v.text) || '(no words)';
      const { from, by } = await fromOf(key, v, part);
      const mid = typeof m.mid === 'string' && m.mid ? m.mid : undefined;
      const why = mid ? (await heldNoteState(mid).catch(() => null))?.why : undefined;
      out.push({ key, ...(mid ? { mid } : {}), title, from, by, at: new Date(ms).toISOString(), why: why ?? RIDES, ms });
    }
  }
  return out.sort((a, b) => a.ms - b.ms).map(({ ms: _ms, ...rest }) => rest);
}
