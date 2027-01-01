/**
 * A person's queued message as he sent it (QueuedMessage.asSent): the headers of what he attached,
 * then his words, before Walnut composed anything around them.
 *
 * The row's own `message` is what the CLI is given: his words with Walnut's hints, notices and
 * reference cards around them. A row he takes back (a Stop hands it to his message box, the queue
 * card's Edit) must show his words alone, and those cannot be read off the composed text for
 * certain: a notice he pasted himself looks exactly like one of Walnut's. So they are kept beside it
 * from the send, the one moment both are known. Rows of an older version have none: their readers
 * take Walnut's blocks off the composed text instead (web/src/hooks/handed-back.ts).
 */
import { parseHinted } from '../hints/hint-format.js';
import { splitAttachmentHeaders } from '../../lib/attachment-headers.js';

/** The attachment headers that lead `text` ('' for none). */
export function headersOf(text: string): string {
  const words = splitAttachmentHeaders(text).text;
  return words !== text && text.endsWith(words) ? text.slice(0, text.length - words.length) : '';
}

/** `words` under `headers`; words of a picture sent alone still start their own paragraph. */
export function underHeaders(headers: string, words: string): string {
  if (!headers || !words || headers.endsWith('\n\n')) return `${headers}${words}`;
  return `${headers}${headers.endsWith('\n') ? '\n' : '\n\n'}${words}`;
}

/**
 * What to keep for a person's send: `message` as his surface gave it, `composed` the text its sender
 * prepared for the CLI (absent: the message itself). The server saves pictures and names them only in
 * `composed`, so the headers are read there and the words from `message`.
 */
export function asSentOf(message: string, composed: string | undefined): string {
  if (composed === undefined || composed === message) return message;
  const headers = headersOf(parseHinted(composed).text);
  return headers ? underHeaders(headers, splitAttachmentHeaders(message).text) : message;
}

/** `previous` after its words were edited: an edit carries words alone, so what he attached stays. */
export function asSentEdited(previous: string, edited: string): string {
  if (headersOf(edited)) return edited;
  return underHeaders(headersOf(previous), edited);
}

/** The words of a row as he typed them, or undefined for a row that kept none. */
export function sentWordsOf(row: { asSent?: string }): string | undefined {
  return typeof row.asSent === 'string' ? splitAttachmentHeaders(row.asSent).text : undefined;
}
