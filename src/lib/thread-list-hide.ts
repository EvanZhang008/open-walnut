/**
 * The readers of the thread list hide (thread-list-lines.ts, experiment threads_list_hidden) that need
 * the strip's own view of a reply (internal-lines.ts threadListView): the Stop check's question and a
 * thread card's part. Pure and shared with the web client.
 */
import { threadListView } from './internal-lines.js';
import { isThreadListLine, withoutId } from './thread-list-lines.js';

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
 * Whether a text (a thread card's part, card-chat-pieces.ts) is only an agent's own thread list, with
 * the switch on: list lines, a heading over them and blank lines, nothing else. Off: never. Pure.
 */
export function onlyThreadList(text: string, streaming = false, listHidden = false): boolean {
  return listHidden && text.includes('th-') && threadListView(text, streaming).onlyList;
}

/**
 * A thread card's part that is only an agent's own thread list (onlyThreadList), as the whole reply's
 * hide leaves it: the list lines the whole reply keeps (proof it holds nowhere else, a list he asked
 * for, the reply's only words), without their ids, and '' when it keeps none; null when the part is
 * not only a list (or the switch is off): it draws as today. Pure.
 */
export function threadListPart(part: string, whole: string, streaming = false, listHidden = false): string | null {
  if (!onlyThreadList(part, streaming, listHidden)) return null;
  const kept = [...threadListView(whole, streaming).kept];
  const lines = part.split('\n').map((l) => l.replace(/\r$/u, ''));
  let any = false;
  const out = lines.flatMap((line) => {
    if (!isThreadListLine(line)) return [line];
    const at = kept.indexOf(line);
    if (at < 0) return [];
    kept.splice(at, 1);
    any = true;
    return [withoutId(line)];
  });
  return any ? out.join('\n').replace(/\n{3,}/gu, '\n\n').trim() : '';
}
