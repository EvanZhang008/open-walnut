/**
 * The readers of the thread list hide (thread-list-lines.ts, experiment threads_list_hidden) that need
 * the strip's own view of a reply (internal-lines.ts threadListView): the Stop check's question and a
 * thread card's part. Pure and shared with the web client.
 */
import { codeLinesOf, threadListView } from './internal-lines.js';
import { hideListLines } from './thread-list-lines.js';

/**
 * The one rule the Stop hook sends a reply back by (core/sessions/thread-list-stop.ts): with the switch
 * on, the hide takes a list line out of what he reads. A line today's rule already hides (a tag of
 * Walnut's, a card line, a trailing block) or a list that is the whole answer (kept without ids) sends
 * nothing back. Pure.
 */
export function holdsThreadList(text: string): boolean {
  return text.includes('th-') && threadListView(text, false).removed > 0;
}

/**
 * Why the Stop hook sends a reply back for its thread list (core/sessions/thread-list-stop.ts), with
 * the switch on: `list`, the hide takes a list line out of what he reads (holdsThreadList); `bare`, the
 * reply is only lines of an id and a state, which the hide drops, so he would read nothing of it (the
 * lead, 2026-12-15: it goes back to say in words what each thread is); null for neither. Pure.
 */
export function threadListSendBack(text: string): 'list' | 'bare' | null {
  if (!text.includes('th-')) return null;
  const view = threadListView(text, false);
  return view.removed > 0 ? 'list' : view.bare ? 'bare' : null;
}

/**
 * Whether a text (a thread card's part, card-chat-pieces.ts) is only an agent's own thread list, with
 * the switch on: list lines, a heading over them and blank lines, nothing else. Off: never. Pure.
 */
export function onlyThreadList(text: string, streaming = false, listHidden = false): boolean {
  return listHidden && text.includes('th-') && threadListView(text, streaming).onlyList;
}

/**
 * A thread card's part that is only an agent's own thread list (onlyThreadList), as the whole reply's
 * hide leaves it (listPiecesAsShown), and '' when it keeps no line of it; null when the part is not only
 * a list (or the switch is off): it draws as today. Pure.
 */
export function threadListPart(part: string, whole: string, streaming = false, listHidden = false): string | null {
  if (!onlyThreadList(part, streaming, listHidden)) return null;
  return listPiecesAsShown([part], whole, streaming, listHidden)[0] ?? part;
}

/**
 * The pieces a reply is cut into (a thread card's part, the words between them: card-chat-pieces.ts),
 * each with its list lines as the WHOLE reply's hide reads them, with the switch on: a line it keeps as
 * its words (listLineWords), every other one out, with a heading over them and a made-up wrapper around
 * them. A piece hidden on its own read otherwise (review listkept, 2026-12-15: a list after a card read
 * as that piece's whole answer and showed, and a part that became a list's card at its end line took
 * its words away). null for a piece the hide leaves as it is (or the switch off). Pure.
 */
export function listPiecesAsShown(pieces: readonly string[], whole: string, streaming = false, listHidden = false): Array<string | null> {
  if (!listHidden || !whole.includes('th-')) return pieces.map(() => null);
  const view = threadListView(whole, streaming);
  const pool = { kept: [...view.kept], keptAs: [...view.keptAs] };
  return pieces.map((text) => {
    if (!text.includes('th-')) return null;
    const lines = text.split('\n');
    const out = hideListLines(lines, codeLinesOf(lines), -1, false, pool).lines.join('\n');
    // Blank lines off its ends only: an indented code block at its start keeps its indent (review listkept r1).
    return out === text ? null : out.replace(/\n{3,}/gu, '\n\n').replace(/^(?:[ \t]*\r?\n)+/u, '').trimEnd();
  });
}
