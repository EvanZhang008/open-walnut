/**
 * A reply sent back for its language (history-parse.ts `sentBack`) whose note starts in the next
 * window of an older page (session-history-pages.ts reads a large file in 4 MB windows, each parsed
 * alone). The parse leaves a reply out only when it sees the note after it and the rewrite after
 * that, so a window that ends on the reply drew it: the English the user never saw, in an older page
 * (2026-12-02 review). The window's parse therefore reads on past its end, through the note and the
 * rewrite's first line, when (and only when) the window ends on a reply and the next lines are such
 * a note; the rows of those borrowed lines belong to the next window and are dropped here.
 */
import { sentBackReply } from '../lib/hidden-from-chat.js';
import type { SessionHistoryMessage } from './session-history.js';

/** How far past a window's end its parse may read for a note: a note and a rewrite's first line. */
export const SENT_BACK_LOOKAHEAD_BYTES = 256 * 1024;

type Line = { type?: string; timestamp?: unknown; message?: { id?: string; role?: string; content?: unknown } };

function parse(line: string): Line | null {
  try { return JSON.parse(line) as Line; } catch { return null; }
}

function hasText(content: unknown): boolean {
  if (typeof content === 'string') return content.trim().length > 0;
  return Array.isArray(content) && content.some((b) => b && typeof b === 'object' && (b as { type?: string }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' && !!(b as { text: string }).text.trim());
}

function toolResultsOnly(content: unknown): boolean {
  return Array.isArray(content) && content.length > 0 && content.every((b) => b && typeof b === 'object' && (b as { type?: string }).type === 'tool_result');
}

/** Whether the window's last conversation line is the assistant's words (a reply a note may follow). */
export function endsOnReply(text: string | readonly string[]): boolean {
  const lines = typeof text === 'string' ? text.split('\n') : text;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim();
    if (!l) continue;
    const o = parse(l);
    if (!o || (o.type !== 'user' && o.type !== 'assistant')) continue;
    return o.type === 'assistant' && hasText(o.message?.content);
  }
  return false;
}

/**
 * The lines after a window's end its parse reads too: through a sent-back note and the rewrite's
 * first words, when the first conversation line there is such a note; null otherwise. `ids`: the
 * assistant message ids of those lines (their rows are the next window's).
 */
export function sentBackLookahead(ahead: string | readonly string[]): { lines: string; ids: Set<string> } | null {
  const out: string[] = [];
  const ids = new Set<string>();
  let note = false;
  for (const raw of typeof ahead === 'string' ? ahead.split('\n') : ahead) {
    const l = raw.trim();
    if (!l) continue;
    const o = parse(l);
    if (!o) return null;
    out.push(l);
    if (o.type === 'user') {
      // The rewrite may call a tool before its words: its results are user lines of tool_result blocks.
      if (note && toolResultsOnly(o.message?.content)) continue;
      if (note || !sentBackReply(o.message?.content, o.timestamp)) return null;
      note = true;
      continue;
    }
    if (o.type !== 'assistant') continue;
    if (!note) return null;
    if (o.message?.id) ids.add(o.message.id);
    if (hasText(o.message?.content)) return { lines: out.join('\n'), ids };
  }
  return null;
}

/** The window's rows without those of the borrowed lines. */
export function withoutBorrowedRows(messages: SessionHistoryMessage[], ids: ReadonlySet<string>): SessionHistoryMessage[] {
  if (ids.size === 0) return messages;
  return messages.filter((m) => !(m.role === 'assistant' && m.msgId && ids.has(m.msgId)));
}
