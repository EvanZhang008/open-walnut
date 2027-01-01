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
 *
 * A row nobody typed is framed once more, in the envelope that says who sent it (send-frame.ts): its
 * pictures, its request id and its sender stand inside or on that envelope, so an edit of such a row
 * takes the envelope apart, changes the words in it and puts it back (rewordedRow). Every attribute and
 * kind an envelope has is listed here with what an edit does to it; tests/core/sessions/queue-edit-envelope.test.ts
 * fails when one is added without that.
 */
import { parseSessionEnvelopes } from '../../lib/history-session-envelope.js';
import { buildWalnutMessage, buildWalnutNote, escapeBody, parseWalnutMessage, type ParsedWalnutMessage } from '../peers/walnut-message-tag.js';
import { headersOf, underHeaders } from './as-sent.js';
import { walnutFrame, wordsReadAsPerson } from './send-frame.js';
import { escapeHintTags, hintBlocksIn, parseHinted, replaceHintedText } from '../hints/hint-format.js';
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
    out = underHeaders(frame, out);
  }
  if (trail && !ownTrail) out = `${out.replace(/\s+$/, '')}${trail}`;
  return out;
}

/** Who rewrites a row, when it is not the person: the source its frame names, and its task when it has one. */
export interface RowEditor { source: string; label?: string; taskId?: string }

export interface RowEdit {
  /** Absent: the person himself. */
  by?: RowEditor;
  /** The row is words a person typed: an envelope in it is one he pasted, his words like the rest. */
  typed?: boolean;
}

/**
 * What an edit does with each kind of envelope. `message`: somebody's words to this session, whose envelope
 * stays around the new ones. `notice`: Walnut's own text; rewritten, it is the editor's message.
 */
export const KIND_ON_EDIT: Record<string, 'message' | 'notice'> = {
  'peer-note': 'message', reply: 'message',
  notification: 'notice', trigger: 'notice', 'app-state': 'notice', topic: 'notice',
};

/**
 * What an edit does with each attribute of a message's envelope. `sender`: whose words they are, kept only
 * when that task makes the edit, else the editor's. `link`: what the message answers or asks for, kept
 * whoever edits it. `words`: a summary of the old words, dropped (the card then shows the new ones).
 * `notice`: only a notice has it.
 */
export const ATTR_ON_EDIT: Record<string, 'sender' | 'link' | 'words' | 'notice'> = {
  from: 'sender', 'from-session': 'sender', 'from-task': 'sender', host: 'sender', anonymous: 'sender', app: 'sender', note: 'sender',
  request: 'link', asked: 'link',
  title: 'words',
  about: 'notice', 'about-session': 'notice', 'about-task': 'notice', outcome: 'notice', 'closed-by': 'notice',
  answers: 'notice', instead: 'notice', turn: 'notice', 'ai-only': 'notice',
};

/** What Walnut wrote inside a message's body: why it reopens a complete task (envelope-kit.ts checkCompleteTarget), in front. */
const BODY_LEAD = /^This message reopens your task, which was complete\. Why: [^\n]*\n\n/;
/** And after the words: the other requests an answer settles, who else got it (session-send-core.ts answerText). */
const BODY_TAIL = /\n\n(?:This one answer also settles your requests? [^\n]*|[^\n]* You need not decide anything here or tell the user\.)$/;

interface RowMessage extends ParsedWalnutMessage {
  /** What stands around it in the row: other envelopes, kept as they are. */
  before: string;
  after: string;
  /** The reply line under its envelope. */
  replyLine: string;
  /** The attachment headers in its body. */
  headers: string;
  bodyLead: string;
  bodyTail: string;
}

const isBy = (by: RowEditor | undefined, e: ParsedWalnutMessage): boolean => !!by?.taskId && e.attrs['from-task'] === by.taskId;

/**
 * The message an envelope frames in these words (Walnut's riders already off), or null where words stand
 * outside one. Of several, the editor's own, else the first.
 */
function framedMessage(words: string, by?: RowEditor): RowMessage | null {
  const segments = parseSessionEnvelopes(words);
  if (!segments?.length || segments.some((s) => s.kind === 'text' && s.text.trim())) return null;
  let at = 0;
  const all = segments.flatMap((s) => {
    if (s.kind !== 'envelope') return [];
    const start = words.indexOf(s.envelope.raw, at);
    at = start + s.envelope.raw.length;
    const parsed = s.envelope.raw.startsWith('<walnut-message') ? parseWalnutMessage(s.envelope.raw) : null;
    return parsed ? [{ parsed, start, end: at }] : [];
  });
  const messages = all.filter((e) => KIND_ON_EDIT[e.parsed.kind] === 'message');
  const found = messages.find((e) => isBy(by, e.parsed)) ?? messages[0];
  const first = found ?? all[0];
  if (!first) return null;
  const { parsed } = first;
  const bodyLead = BODY_LEAD.exec(parsed.body)?.[0] ?? '';
  return {
    ...parsed,
    // A notice rewritten is replaced whole, with the notices beside it; only files it names stay.
    before: found ? words.slice(0, first.start) : '',
    after: found ? words.slice(first.end) : '',
    replyLine: found ? words.slice(first.start + parsed.raw.length, first.end) : '',
    headers: (found ? [parsed.body.slice(bodyLead.length)] : all.map((e) => e.parsed.body)).map(headersOf).join(''),
    bodyLead,
    bodyTail: parsed.kind === 'reply' ? BODY_TAIL.exec(parsed.body)?.[0] ?? '' : '',
  };
}

/**
 * An agent's new words in the envelope of the message they replace: the sender's own where the sender edits,
 * else one that names the editor. Always framed here, so nothing in the words can name another sender or
 * stand outside. `title`: the summary the sender gave with them.
 */
function reframed(message: RowMessage | null, words: string, by: RowEditor, title?: string): string {
  if (!message || KIND_ON_EDIT[message.kind] !== 'message') return walnutFrame(words, by.source, by.label);
  const body = `${message.bodyLead}${words}${message.bodyTail}`;
  const pick = (from: Record<string, string>, ...what: string[]) => Object.fromEntries(Object.entries(from).filter(([a]) => what.includes(ATTR_ON_EDIT[a])));
  const attrs = isBy(by, message)
    ? { ...pick(message.attrs, 'sender', 'link', 'notice'), ...(title ? { title } : {}) }
    : { ...parseWalnutMessage(walnutFrame('', by.source, by.label))?.attrs, ...pick(message.attrs, 'link') };
  return `${buildWalnutMessage({ kind: message.kind as 'peer-note' | 'reply', attrs, body })}${message.replyLine}`;
}

/** What his words no longer say once he rewrote a task's message: whose it was, and the request it asks or answers ('' for none). */
function rewrittenNote(message: RowMessage): string {
  const { request, from, 'from-task': task } = message.attrs;
  if (!request || KIND_ON_EDIT[message.kind] !== 'message') return '';
  const was = `${message.kind === 'reply' ? `the answer to your request ${request}` : `request ${request}`} from ${from}${task ? ` (task ${task})` : ''}`;
  return buildWalnutNote([`Your user rewrote this message while it waited. It was ${was}.`, message.bodyTail.trim(), message.replyLine.trim()].filter(Boolean).join('\n'));
}

/**
 * The words of an agent's edit that sent the row's envelope back with them: what stands inside it, its
 * headers included (they saw them, so one left out is taken off). Null where the text is no such envelope:
 * it is then words as a whole.
 */
function sentBack(newText: string, previous: string, message: RowMessage | null, by: RowEditor): { words: string; title?: string } | null {
  // The row's own hint blocks and the notes beside its envelope may come back with it, all, some or none.
  const rest = withoutLeadingRiders(hintBlocksIn(previous).reduce((text, block) => text.replace(block, ''), newText).trim());
  const sent = framedMessage(rest.slice(0, rest.length - trailingFrameOf(rest).length), by);
  if (!sent || !(message?.before ?? '').includes(sent.before.trim()) || !(message?.after ?? '').includes(sent.after.trim())) return null;
  let words = sent.body;
  if (message?.bodyLead && words.startsWith(message.bodyLead)) words = words.slice(message.bodyLead.length);
  if (message?.bodyTail && words.endsWith(message.bodyTail)) words = words.slice(0, -message.bodyTail.length);
  return { words, ...(sent.attrs.title ? { title: sent.attrs.title } : {}) };
}

/** The row's words once `newText` replaces what was typed or framed in it (the person's: with no envelope of its own). */
function rebuilt(previous: string, newText: string, edit: RowEdit): string {
  const base = withoutAiOnly(parseHinted(previous).text);
  const rest = withoutLeadingRiders(base);
  const riders = base.slice(0, base.length - rest.length);
  const outer = headersOf(rest);
  const inside = rest.slice(outer.length);
  const trail = trailingFrameOf(inside);
  const message = edit.typed ? null : framedMessage(inside.slice(0, inside.length - trail.length), edit.by);
  const under = (words: string) => (headersOf(words) ? words : underHeaders(`${outer}${message?.headers ?? ''}`, words));
  if (edit.by) {
    const back = sentBack(newText, previous, message, edit.by);
    return `${riders}${message?.before ?? ''}${reframed(message, back?.words ?? under(newText), edit.by, back?.title)}${message?.after ?? ''}${trail}`;
  }
  const beside = [message && rewrittenNote(message), message?.after.trim(), trail.trim()].filter(Boolean);
  const before = message?.before.trim();
  return [`${riders}${before ? `${before}\n\n` : ''}${under(newText).replace(/\s+$/, '')}`, ...beside].join('\n\n');
}

/**
 * Whether an edit makes the row a slash command, which the CLI reads only at the start of its line: nothing of
 * Walnut's stays around it. Only the person's edit does, and only on a row that carries no picture or file:
 * with one, the words go under its header, as a send of both does.
 */
export function becomesCommand(previous: string, newText: string, edit: RowEdit = {}): boolean {
  if (edit.by || !newText.startsWith('/')) return false;
  const rest = withoutLeadingRiders(withoutAiOnly(parseHinted(previous).text));
  return !headersOf(rest) && !(edit.typed ? '' : framedMessage(rest)?.headers);
}

/**
 * The whole message of a queued row once its words are `newText`: its hint blocks, an App's AI-only brief,
 * its pictures, files and Walnut's notices stay around the new words, which are escaped, and so does the
 * envelope of a message nobody typed (`edit.by` absent: the person rewrote it, and the words are his, outside
 * it). New words that bring headers, or send the envelope back, are their editor's word on the attachments:
 * a picture left out there is taken off. A slash command takes no block and stays byte-exact unless it types a hint tag.
 */
export function rewordedRow(previous: string, newText: string, edit: RowEdit = {}): string {
  if (becomesCommand(previous, newText, edit)) return escapeHintTags(newText);
  // The person's editor sent Walnut's notes or an envelope back itself. An agent's text is never taken for either.
  const framedByEditor = !edit.by && (leadingFrameOf(newText).startsWith('<') || (!edit.typed && !wordsReadAsPerson(newText)));
  const kept = framedByEditor ? keepWalnutFrame(previous, newText) : rebuilt(previous, newText, edit);
  return noticeKeptLast(previous, replaceHintedText(previous, keepAiOnly(previous, kept)));
}
