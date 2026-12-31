/**
 * An edit of a queued row keeps what Walnut wrote around the person's words: in front of them, and
 * after them (a person's words lead their line; Walnut's notices follow, sessions/person-words-first.ts).
 *
 * The queue card may show only the typed words (`words`, sessions/queue-row-view.ts):
 * no Walnut notice riding in front (lib/history-walnut-riders.ts) and no attachment
 * header (lib/attachment-headers.ts). An edit made from those words sends only
 * words, and taking them as the whole row dropped the pictures and files the
 * message carried, and the notice the session was owed. So the row's leading
 * frame (its riders and headers) goes back in front of edited words that carry
 * none of their own. An editor that kept the frame keeps its own.
 */
import { escapeHintTags, parseHinted, replaceHintedText } from '../hints/hint-format.js';
import { splitTrailingRiders, withoutLeadingRiders } from '../../lib/history-walnut-riders.js';
import { splitAttachmentHeaders } from '../../lib/attachment-headers.js';
import { keepAiOnly, withoutAiOnly } from '../../lib/ai-only-envelope.js';
import { noticeKeptLast } from './instruction-notice-flight.js';

/** The riders and attachment headers that lead these words ('' for none). */
export function leadingFrameOf(words: string): string {
  const rest = splitAttachmentHeaders(withoutLeadingRiders(words)).text;
  if (rest === words || !words.endsWith(rest)) return '';
  return words.slice(0, words.length - rest.length);
}

/**
 * Walnut's notices after these words ('' for none): from the blank line in front of the first one to
 * the end. Read after the leading frame is taken off (`words` holds none in front).
 */
export function trailingFrameOf(words: string): string {
  const split = splitTrailingRiders(words);
  return split ? words.slice(split.body.length) : '';
}

/**
 * The words to store for an edit of a row whose composed text is `previous`: Walnut's frame in front
 * of the person's words and its notices after them go back around the edited words, each unless the
 * editor sent its own. The notices were marked told when the row was stored, so one dropped here
 * would never be told. An App's AI-only brief is left to keepAiOnly (it is not part of the frame here).
 */
export function keepWalnutFrame(previous: string, edited: string): string {
  const base = withoutAiOnly(parseHinted(previous).text);
  const frame = leadingFrameOf(base);
  const trail = trailingFrameOf(base.slice(frame.length));
  if (!frame && !trail) return edited;
  const own = withoutAiOnly(edited);
  // The editor sent its own riders or headers: they are its word on them.
  const ownFrame = leadingFrameOf(own);
  const ownTrail = trailingFrameOf(own.slice(ownFrame.length));
  let out = edited;
  if (frame && !ownFrame) {
    // A row of pictures alone has no blank line after its last path once its hint blocks
    // are parsed off (the parse trims): the new words still start their own paragraph.
    const sep = frame.endsWith('\n\n') ? '' : frame.endsWith('\n') ? '\n' : '\n\n';
    out = `${frame}${sep}${out}`;
  }
  if (trail && !ownTrail) out = `${out.replace(/\s+$/, '')}${trail}`;
  return out;
}

/**
 * The whole message of a queued row once its words are `newText`: its hint blocks, an App's AI-only brief,
 * its pictures, files and Walnut's notices stay around the new words, which are escaped. A slash command
 * takes no block and stays byte-exact unless it types a hint tag (the CLI reads a command only at the start).
 */
export function rewordedRow(previous: string, newText: string): string {
  if (newText.startsWith('/')) return escapeHintTags(newText);
  return noticeKeptLast(previous, replaceHintedText(previous, keepAiOnly(previous, keepWalnutFrame(previous, newText))));
}
