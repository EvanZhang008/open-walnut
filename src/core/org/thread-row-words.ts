/**
 * His words in a chat row, and whether a chat row is a message he filed: THE match of a filed
 * message of his against a chat row (rowMatches), pure and free of I/O, so the server (thread-answer-rows.ts,
 * which re-exports all of it) and the web (Show in chat on a thread card's box, thread-chat-jump.ts,
 * through the `@open-walnut/thread-row-words` alias) take the same one. Moved here from
 * thread-answer-rows.ts and thread-capture.ts (userWordsOf) unchanged.
 */
import { splitAttachmentHeaders } from '../../lib/attachment-headers.js';
import { splitComposedFraming } from '../../lib/composed-framing.js';
import { walnutAddedOf } from '../../lib/walnut-added.js';
import { personTextOf } from '../sessions/transcript-sent-by.js';
import { projectUserText, stripReferenceCards } from '../sessions/user-text-projection.js';
import { isDecisionAck } from './decision-ack.js';

/** Where a thread message came from (threads-model.ts re-exports it). */
export type ThreadVia = 'chat' | 'follow-up' | 'letter' | 'import' | 'split';
/** The fields of a filed message of his the match reads (threads-model.ts ThreadMessage). */
interface FiledMessage { text: string; images?: string[]; via?: ThreadVia }

/** A transcript row as the projection gives it (session-projection.ts). */
export interface AnswerRow {
  role: string;
  text: string;
  timestamp: string;
  kind?: string;
  sentBy?: string;
  textWithoutContext?: string;
  /** A `person` row's own words, its envelopes left out (session-projection.ts sentByOf). */
  personText?: string;
  about?: string[];
  /** Claude Code's own error reply (session-projection.ts): never the node's words. */
  cliError?: boolean;
  /** The lines Walnut took out of an assistant row (a rich read: thread-answers.ts rowsSince). */
  hidden?: string;
  /** A system row's kind, where a reader gives one (the projection draws none: session-projection.ts drawsOwnRow). */
  systemVariant?: 'compact' | 'error' | 'info';
  /** The chat message the row is drawn from (a read with `ids`): kept on the answer it gives (ThreadAnswer.msgId). */
  msgId?: string;
  /** Where a turn begins with no row of its own, and what a Stop hook's note did to the reply above (session-projection.ts): the topics' reader ends a member's turn by them. */
  opensTurn?: true;
  afterStop?: true;
  wholeAgain?: true;
}

const COMPARE_CHARS = 160;

/** Words as two sides compare them: spaces folded, the opening COMPARE_CHARS (`whole`: all of them). */
export function norm(s: string, whole = false): string {
  const folded = s.replace(/\s+/g, ' ').trim();
  return whole ? folded : folded.slice(0, COMPARE_CHARS);
}

export interface UserWords {
  text: string;
  images: string[];
  via: ThreadVia;
  /** A letter answer: the letter's subject. */
  about?: string;
  /** A letter answer: the letter's id. */
  letter?: string;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|heic)$/i;
const LETTER_BY_USER_RE = /^\[Letter reply\] Your user answered a letter you sent them/;

/** The person's own words in a message as the session receives it, or null when there are none to file. */
export function userWordsOf(message: string, opts: { inChat: boolean }): UserWords | null {
  const raw = message.replace(/\r\n/g, '\n');
  if (!raw.trim() || raw.startsWith('/')) return null;
  // Pictures lead the line under their header, a letter answer's too (letter-ops.ts).
  // One parser for every header (lib/attachment-headers.ts): a recorded video's stills and words come off too.
  const split = splitAttachmentHeaders(raw);
  let text = split.text;
  const images = [...split.images, ...split.files].filter((p) => IMAGE_EXT_RE.test(p));
  if (LETTER_BY_USER_RE.test(text)) return letterWords(text, images);
  // A message from another task or Walnut, sent under a person's source.
  if (/^\s*<walnut-message[\s>]/.test(text) || text.startsWith('[Letter reply]')) return null;
  if (!opts.inChat) return null;
  text = stripReferenceCards(text).trim();
  if (!text && !images.length) return null;
  return { text, images, via: 'chat' };
}

/** A letter answer's note (letter-ops.ts buildLetterDeliveryText puts it last inside the fence). */
function letterWords(raw: string, images: string[]): UserWords | null {
  const fence = /(---letter-answer-[a-f0-9]{6,40}---)\n([\s\S]*?)\n\1 \(end of letter answer\)/.exec(raw);
  if (!fence) return null;
  const body = fence[2];
  const note = /(?:^|\n)note: ([\s\S]*)$/.exec(body)?.[1]?.replace(/\nuser's words: [\s\S]*$/, '').trim() ?? '';
  // His Acknowledge of the letter is a press, as a button is: it ends the letter's question and is no message of his (decision-ack.ts).
  if ((!note && !images.length) || isDecisionAck(note)) return null;
  const about = /(?:^|\n)subject: ([^\n]*)/.exec(body)?.[1]?.trim();
  const letter = /(?:^|\n)letter: (lt-[A-Za-z0-9-]+)/.exec(body)?.[1];
  return { text: note, images, via: 'letter', ...(about ? { about } : {}), ...(letter ? { letter } : {}) };
}

/**
 * His own words in a chat row: THE reading every match of a filed message of his against a chat row
 * takes (rowMatches; guard: tests/core/org/thread-row-words.test.ts). Never the raw row: Walnut puts
 * things around a person's words, and a row with any of them never matched (2026-12-04: a notice
 * the queue batched AFTER his question, in the same line, made the answered check drop the
 * question, and a plain-words answer never marked it answered).
 *
 * The person fact wins. A row the record says no person put in (`sentBy` agent or cli: another
 * session's mail, Walnut's own line, the CLI's) is never his chat message, whatever words it holds;
 * a person's row is read by the record's own reading of his words (`personText`, its envelopes left
 * out) where the row has one. A row with no sender named (an older server, a row built from text) is
 * read the same way here: every addition comes off, so words inside an envelope are never his.
 * What comes off, peeled until nothing more does (they come in any order): the message hints and
 * the reference-card block (projectUserText, as the transcript does), Walnut's notes in front and
 * after and every envelope (personTextOf), the context blocks and the composer's framing
 * (walnutAddedOf), then the attachment headers (userWordsOf). A letter answer (`inChat` false) is
 * read from its letter fence, whoever delivered it. Pure.
 */
export function hisWordsInRow(row: Pick<AnswerRow, 'text' | 'textWithoutContext' | 'sentBy' | 'personText'>, inChat: boolean): ReturnType<typeof userWordsOf> {
  if (inChat && row.sentBy !== undefined && row.sentBy !== 'person') return null;
  const text = row.sentBy === 'person' && row.personText !== undefined ? row.personText : row.textWithoutContext ?? row.text;
  return userWordsOf(peeled(text), { inChat });
}

/** `text` with everything that reads as Walnut's peeled off, until nothing more comes off. Pure. */
function peeled(text: string): string {
  for (let i = 0; i < 6; i++) {
    const hinted = projectUserText(text).text;
    const own = personTextOf(hinted) ?? hinted;
    const next = (walnutAddedOf(own).textWithoutContext ?? own).trim();
    if (next === text) break;
    text = next;
  }
  return text;
}

/**
 * His filed message read as his row is (hisWordsInRow): what reads as Walnut's comes off both sides
 * alike, so words of his that hold a paste of it (an envelope, a hint, a card block) still match
 * their own row. A letter's note is compared as the letter fence gives it. Pure.
 */
function filedWords(m: Pick<FiledMessage, 'text' | 'via'>): string {
  const text = peeled(withoutFraming(m.text));
  return m.via === 'letter' ? text : userWordsOf(text, { inChat: true })?.text ?? '';
}

function withoutFraming(text: string): string {
  return splitComposedFraming(text)?.words || text;
}

/** Spaces folded, for a containment test. */
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Is this chat row the message he filed (his words, as both sides keep them)? Their openings are
 * compared; `whole`: all of their words, or the row's as a cut-short start of his (a resend item
 * cut by Walnut's budget or by the read's clip, at least COMPARE_CHARS long). Pure.
 */
export function rowMatches(row: AnswerRow, m: Pick<FiledMessage, 'text' | 'images' | 'via'>, opts: { whole?: boolean } = {}): boolean {
  if (row.role !== 'user') return false;
  const words = hisWordsInRow(row, m.via !== 'letter');
  if (!words) return false;
  // The composer's framing (a Tree Mode page's line) is on the filed message and off the row's
  // `textWithoutContext`: both sides are compared without it.
  const a = norm(withoutFraming(words.text), opts.whole);
  const filed = filedWords(m);
  const b = norm(withoutFraming(filed), opts.whole);
  // Exactly his words: "this" is not the start of "this has subagent ...".
  if (!a && !b) return !!m.images?.length && words.images[0] === m.images[0];
  if (a !== b) return !!opts.whole && a.length >= COMPARE_CHARS && b.startsWith(a);
  // His message held a paste of Walnut's text: his row holds that paste too, so a message that
  // differs from another only in what it pasted never takes the other's row.
  const own = withoutFraming(m.text);
  return squash(own) === squash(filed) || squash(row.text).includes(squash(projectUserText(own).text));
}

/** Does this chat row hold the message he filed as whole paragraphs beside others: messages that waited together go in as one row, a blank line between them. Pure. */
export function rowHolds(row: AnswerRow, m: Pick<FiledMessage, 'text' | 'images' | 'via'>): boolean {
  if (row.role !== 'user' || m.via === 'letter') return false;
  const parts = (s: string): string => `\n${s.split(/\n\s*\n/).map(squash).filter(Boolean).join('\n')}\n`;
  const his = parts(withoutFraming(filedWords(m)));
  return his.trim() !== '' && parts(hisWordsInRow(row, true)?.text ?? '').includes(his);
}

