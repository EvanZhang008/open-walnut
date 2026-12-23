/**
 * The replies a turn had ended on before a Stop hook's note sent it on, read from the session's stream file on its
 * own host: they stay the turn's answer, and its result holds only the line or two added below them. The server
 * keeps them as they stream (claude-code-session.ts `_keptReplies`, SessionResultEvent `answerBefore`); this is for
 * the host's own notice while the server is away (providers/offline-host-core.ts).
 */
import fsp from 'node:fs/promises';
import { asksWholeAgain, sentBackKind, stopHookNote } from '../../lib/hidden-from-chat.js';

/** How much of the stream before a turn's end is read for them. */
const READ_BYTES = 4 * 1024 * 1024;

type Line = {
  type?: string; subtype?: string; isSynthetic?: unknown; parent_tool_use_id?: unknown; timestamp?: unknown;
  message?: { id?: string; content?: unknown };
};

const textOf = (content: unknown): string => (Array.isArray(content)
  ? content.flatMap((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? [(b as { text: string }).text] : [])).join('')
  : '');

/** `streamText`: the stream up to and with the turn's own result line (its first line may be cut). Oldest first. */
export function keptRepliesOf(streamText: string): string[] {
  // Nearly every turn: no note, nothing to parse.
  if (!streamText.includes('Stop hook feedback:')) return [];
  let kept: string[] = [];
  let last: { id?: string; text: string } | null = null;
  const lines = streamText.split('\n').filter((l) => l.trim());
  // The turn's own result ends the text: a result before it ended an earlier turn. An init line opens each turn, one
  // after a process that died with no result too.
  lines.forEach((line, i) => {
    const init = line.includes('"subtype":"init"');
    if (init || (line.includes('"type":"result"') && i < lines.length - 1)) {
      try {
        const o = JSON.parse(line) as Line;
        if (o.type === 'result' || (o.type === 'system' && o.subtype === 'init')) { kept = []; last = null; return; }
      } catch { return; /* a cut line */ }
    }
    const note = line.includes('Stop hook feedback:');
    if (!note && !line.includes('"type":"assistant"')) return;
    let o: Line;
    try { o = JSON.parse(line) as Line; } catch { return; }
    if (o.parent_tool_use_id) return;
    if (o.type === 'assistant') {
      const text = textOf(o.message?.content);
      if (!text.trim()) return;
      // Each content block of a message is a line of its own.
      last = last && last.id !== undefined && last.id === o.message?.id ? { id: last.id, text: last.text + text } : { id: o.message?.id, text };
      return;
    }
    if (o.type !== 'user' || o.isSynthetic !== true || !last || !stopHookNote(o.message?.content)) return;
    // A stream line may carry no time: it is being read as its turn ends.
    if (sentBackKind(o.message?.content, typeof o.timestamp === 'string' ? o.timestamp : new Date().toISOString())) { last = null; return; }
    // An older note asked for the whole reply again: the turn's answer is that one alone.
    kept = asksWholeAgain(o.message?.content) ? [] : [...kept, last.text];
    last = null;
  });
  return kept;
}

/** keptRepliesOf the stream file at `file`, for the turn whose result line ends at byte `end` (absent: its end now). */
export async function readKeptReplies(file: string, end?: number): Promise<string[]> {
  const handle = await fsp.open(file, 'r');
  try {
    const to = end ?? (await handle.stat()).size;
    const from = Math.max(0, to - READ_BYTES);
    const buf = Buffer.alloc(to - from);
    const { bytesRead } = await handle.read(buf, 0, buf.length, from);
    return keptRepliesOf(buf.toString('utf8', 0, bytesRead));
  } finally { await handle.close(); }
}
