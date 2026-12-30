/**
 * Which threads of other tasks a reply in a chat refers to, and the one line a closed reference says
 * (experiment threads_ref_cards; 2026-12-16 and 2026-12-22). When a leader's reply only points to a
 * thread by its id, the conversation shows that thread with its latest update, so the user can read it
 * without leaving the chat. Drawn from the ids already in the reply, so replies written before the switch
 * show them too: no tag and no prompt text. Pure.
 */
import { THREAD_ID_SRC } from '../../../../src/lib/thread-id-shape';
import type { OrgThread } from '@/api/org-threads';

/** A reply naming at most this many threads of other tasks opens the cards of those it wrote a line for; more, or a thread only mentioned, are one row each. */
export const OPEN_AT_MOST = 2;
/** Of a reply naming many, this many rows are drawn; the rest wait behind one "N more threads" row. */
export const LIST_AT_MOST = 5;

/** The thread ids written in `text`, each once, in the order first written. */
export function threadIdsIn(text: string | undefined): string[] {
  if (!text || !text.includes('th-')) return [];
  return [...new Set(text.match(new RegExp(THREAD_ID_SRC, 'g')) ?? [])];
}

/** One looked-up id (api/thread-refs.ts ThreadRefRow): where it lives now. */
export interface RefAt { id: string; task_id?: string | undefined; thread_id?: string | undefined; below?: boolean | undefined; gone?: boolean | undefined }

/** A reference a row draws: the thread by the id it has now, the task that owns it, and the id the row names it by. */
export interface DrawnRef { id: string; node: string; asked: string; below: boolean }

const drawnRef = (asked: string, at: RefAt | undefined): DrawnRef | null =>
  (at?.task_id && at.thread_id && !at.gone ? { id: at.thread_id, node: at.task_id, asked, below: !!at.below } : null);

/**
 * The references a reply draws by itself, in the order it names them: threads another task owns, each
 * once (two ids of one merged thread are one card), never one the reply already draws as a card.
 */
export function refsToDraw(named: readonly string[], found: ReadonlyMap<string, RefAt>, chat: string, drawnCards: ReadonlySet<string> | null): DrawnRef[] {
  const out: DrawnRef[] = [];
  for (const asked of named) {
    const r = drawnRef(asked, found.get(asked));
    if (!r || r.node === chat || drawnCards?.has(r.id) || drawnCards?.has(asked) || out.some((o) => o.id === r.id)) continue;
    out.push(r);
  }
  return out;
}

/** Those, then the threads he opened under the row by a click (any task's, this chat's own too), each once. */
export function withPicked(auto: readonly DrawnRef[], picked: readonly string[], found: ReadonlyMap<string, RefAt>): Array<DrawnRef & { clicked: boolean }> {
  const out = auto.map((r) => ({ ...r, clicked: false }));
  for (const asked of picked) {
    const r = drawnRef(asked, found.get(asked));
    if (r && !out.some((o) => o.id === r.id)) out.push({ ...r, clicked: true });
  }
  return out;
}

/** The one line of a closed reference: the thread's own latest line, else what it asks him, else its newest answer's first line, else that none came. */
export function refLineOf(t: Pick<OrgThread, 'latest' | 'ask' | 'reply' | 'messages'>): string {
  const first = (s: string | undefined) => s?.split(/\r?\n/u).map((l) => l.trim()).find(Boolean) ?? '';
  const answer = [...t.messages].reverse().find((m) => m.answer?.text.trim())?.answer?.text;
  return first(t.latest) || first(t.ask) || first(answer) || first(t.reply) || 'No answer yet';
}

/** Said where a referenced thread's words would be, until they are read, and when its task no longer lists it. */
export const THREAD_LOADING = 'Loading the thread\u2026';
export const THREAD_NOT_READ = 'This thread could not be read.';
export const THREAD_NOT_LISTED = 'This thread is not in its task\'s Threads now.';
