/**
 * What a session is told about the card a person's message was sent from, when the message reaches it
 * without the leader (the companion's direct send, the host that runs the session, a host's own away
 * write). The leader tells it with the `threads` hint of its send path (thread-capture.ts
 * threadHintText); these deliveries skipped that, so a pressed button arrived as its bare label. With
 * three open cards that all offered the same button, the session could not tell which one was pressed
 * and had to ask the user again (2026-12-29).
 *
 * The same hint, in the same words a reader knows (reply-thread.ts HEAD_RE), saying only what the send
 * itself carries: the thread, the button pressed, the part of the card he typed in. The thread's title
 * and its other buttons are the leader's alone, so they are left out, never guessed; a send with no
 * button named may still hold ticked ones, so it is not called typed either. It goes on the
 * delivered text only: the words kept for the leader's Threads stay as he sent them, or the leader
 * would file Walnut's line as his.
 *
 * Every such delivery takes the send's card as a required argument and calls withCardNote
 * (tests/core/org/thread-follow-up-paths-guard.test.ts). Pure: the process manager runs it too.
 */
import { boxOfWire, pressOfWire, WHOLE_THREAD, type BoxWireIn, type PressWireIn } from './box-ref.js';
import { parseHinted, renderHintBlock } from '../hints/hint-format.js';
import { buttonsIn, pressedButtonLine } from '../pressed-button.js';

/** The card a send names, as its frame or record carries it. `person`: the words are the person's own; nobody else's send is told as his. */
export type CardSent = { threadId?: unknown; person?: unknown } & NonNullable<BoxWireIn> & NonNullable<PressWireIn>;

const THREAD_ID = /^th-[a-f0-9]{6,32}$/;
const PLACE: Record<string, string> = { opener: 'your first post', description: 'your summary' };

/** The hint's text, or '' for a send that names no card or is not the person's. Pure. */
export function cardNoteText(text: string, sent: CardSent | undefined): string {
  if (sent?.person !== true || typeof sent.threadId !== 'string' || !THREAD_ID.test(sent.threadId)) return '';
  let out = `a follow-up in thread ${sent.threadId}, sent from its card while the Walnut server was out of reach, so it is not filed there yet.`;
  const box = boxOfWire(sent), press = pressOfWire(sent);
  if (box && box.re !== WHOLE_THREAD) out += ` It is about ${PLACE[box.re] ?? `message ${box.re}`} there.`;
  if (press?.pick !== undefined) {
    const said = buttonsIn(parseHinted(text).text, [press.pick]) ?? { picked: [press.pick], ownWords: true as const };
    out += ` ${pressedButtonLine({ on: 'decision card', options: [{ label: press.pick }], onlyPicked: true, ...said })}`;
  } else if (press) out += ' It answers the decision on that card.';
  return `${out} If you no longer have that card's question, read the thread before you act on this; while it cannot be read, wait for the server or ask which question it was, never guess.`;
}

/** A voice block closes a message, so it overrides the output style for its reply (hint-send.ts appendBeforeVoice): the note goes before it. */
const LAST_VOICE = /<system-reminder>\nWalnut \(voice-reply(?: [^)\n]*)?\):(?:(?!<\/system-reminder>)[\s\S])*<\/system-reminder>\s*$/;

/** `text` as the session gets it: with the note of its card, when it has one. A slash command stays byte-exact. Pure. */
export function withCardNote(text: string, sent: CardSent | undefined): string {
  const note = text.trimStart().startsWith('/') ? '' : cardNoteText(text, sent);
  if (!note) return text;
  const block = renderHintBlock('threads', note);
  const at = text.search(LAST_VOICE);
  return at < 0 ? `${text}\n\n${block}` : `${text.slice(0, at)}${block}\n${text.slice(at)}`;
}
