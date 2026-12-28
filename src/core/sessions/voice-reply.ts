/**
 * Voice reply: the line a send carries when the person is TALKING to the session
 * (voice mode on the phone or the web) and will hear the answer read aloud instead of reading it.
 *
 * It is the `voice-reply` message hint (src/core/hints/hint-registry.ts): sent on
 * request, on every voice send, as a `<system-reminder>` block after the human's
 * words. It rides every voice send rather than once per mode change because a voice
 * conversation is turn by turn: the person may type the next message, and a typed
 * message must get an ordinary answer.
 *
 * The wording asks for the spoken answer FIRST and puts any detail under a `---`
 * line, because the phone reads aloud only what comes before that line
 * (ios-native SpokenText). Detail after it stays on screen. A reply that ignores
 * the shape still works: the phone then reads a trimmed opening of the message.
 *
 * The web reads the answer as it streams, every message of the turn sentence by
 * sentence (web/src/voice/stream-reader.ts), so the wording also asks for one short
 * sentence before any work ("got it, I will look at the build"): the person hears it
 * within a second or two instead of after the whole turn. Messages between tool calls
 * stay one short sentence or none, since each is read aloud. The phone reads only the
 * final message, which keeps the same shape, so the words hold there too.
 *
 * The answer itself is what is asked for, not a report that one exists (2026-12-21, the user,
 * by voice: with voice mode on, his question must be answered in what is read aloud; a reply
 * had said the answer was in a page). The person hears nothing below the `---` line.
 *
 * The one clause about handing work to another task is what makes "tell me when it
 * is done" work for the Walnut agent: a reply request is what wakes it when the
 * other task finishes (session-request-watch), and that wake is a new turn the
 * phone reads aloud too.
 */

import { composeHinted, renderHintBlock } from '../hints/hint-format.js';

const HEARD = 'the user is talking to you by voice and hears what you write read aloud as it streams. ';
const OWN_ACK = 'When the answer needs tools or other work, first write one short sentence in the language they spoke, '
  + 'before any tool call, saying you heard them and what you will do. ';
/** Walnut says the first sentence itself (voice-ack.ts): one from the session too would be heard twice, seconds apart. */
const WALNUT_ACK = 'Walnut itself tells them aloud, in one short sentence, that you heard them and are on it: do not write that sentence. '
  + 'Start with the work, or with the answer. ';
const REST =
  'Between tool calls write one short sentence or nothing. '
  + 'Begin your final message with the answer itself, said as you would in a conversation: one to three short plain sentences in the language they spoke that answer what they asked, '
  + 'or say what you did, and what you need from them next. '
  + 'They hear only this part: never just say the answer is on screen or in a page. '
  + 'No markdown, HTML, code, tables, links, file paths or ids in it. '
  + 'Put everything else after it, below a line that holds only ---. '
  + 'Asked to read faster or slower, call voice_settings. '
  + 'When you hand work to another task, ask it for a reply so you can tell them when it is done. '
  + 'This overrides the output style for this reply.';

/** The `voice-reply` hint's text (src/core/hints/hint-registry.ts). */
export const VOICE_REPLY_TEXT = HEARD + OWN_ACK + REST;
/** The same for a client that has Walnut say the acknowledgement: it asks for the hint with `VOICE_ACKED_ARG`. */
export const VOICE_REPLY_ACKED_TEXT = HEARD + WALNUT_ACK + REST;
export const VOICE_ACKED_ARG = 'acked';

/** The hint block a voice send carries; `acked`: Walnut says the first sentence. */
export function voiceReplyBlock(acked = false): string {
  return acked ? renderHintBlock('voice-reply', VOICE_REPLY_ACKED_TEXT, VOICE_ACKED_ARG) : renderHintBlock('voice-reply', VOICE_REPLY_TEXT);
}

/** REST as it was until 2026-12-28: a companion or a host on the older build still sends it. */
const REST_BEFORE = REST
  .replace('said as you would in a conversation:', 'said the way you would say it to them in a conversation:')
  .replace('Asked to read faster or slower, call voice_settings. ', '');

/** Every block a voice send may carry: with the session's own first sentence, and with Walnut's; then each as the build before wrote it. */
export function voiceReplyBlocks(): string[] {
  return [
    voiceReplyBlock(), voiceReplyBlock(true),
    renderHintBlock('voice-reply', HEARD + OWN_ACK + REST_BEFORE), renderHintBlock('voice-reply', HEARD + WALNUT_ACK + REST_BEFORE, VOICE_ACKED_ARG),
  ];
}

/** Where the voice block that ends `text` begins, or -1: what is added to a voice message goes before it. */
export function trailingVoiceBlockAt(text: string): number {
  for (const block of voiceReplyBlocks()) {
    const at = text.lastIndexOf(block);
    if (at >= 0 && !text.slice(at + block.length).trim()) return at;
  }
  return -1;
}

/**
 * The voice hint after the text the CLI will receive, for a sender with no session
 * record to run the hint registry against (the companion while the Mac is away). A
 * slash command is left byte-exact: the CLI treats input as a command only when the
 * raw string starts with '/'.
 */
export function applyVoiceReply(message: string, acked = false): string {
  if (message.startsWith('/')) return message;
  return composeHinted(message, { before: [], after: [voiceReplyBlock(acked)] });
}
