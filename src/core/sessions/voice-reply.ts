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
 * the shape still works: the phone then reads the message as plain sentences.
 *
 * The web reads the answer as it streams, every message of the turn sentence by
 * sentence (web/src/voice/stream-reader.ts), and so does the phone, so the wording also asks for
 * the first words at once ("I will look at the build log first"): the person hears them seconds
 * after they stopped talking instead of after the whole turn. Messages between tool calls stay one
 * short sentence or none, since each is read aloud.
 *
 * The first sentence is the session's own, because only the session knows what it will do. A small
 * model writing it instead is faster but often wrong; older builds work that way and tell the
 * session not to write one (`acked`).
 *
 * The answer itself is what is asked for, not a report that one exists: with voice mode on, a
 * question must be answered in what is read aloud, so a reply that only points to a page is no
 * answer. The person hears nothing below the `---` line.
 *
 * How long the spoken part is, is the session's to judge from what was asked: usually one to three sentences,
 * every word of a text they want read out. The web and the phone read all of it, with no length limit of their own
 * (web/src/voice/stream-reader.ts), so a text asked for in full is heard to its end.
 *
 * The one clause about handing work to another task is what makes "tell me when it
 * is done" work for the Walnut agent: a reply request is what wakes it when the
 * other task finishes (session-request-watch), and that wake is a new turn the
 * phone reads aloud too.
 */

import { composeHinted, renderHintBlock } from '../hints/hint-format.js';

const HEARD = 'the user is talking to you by voice and hears what you write read aloud as it streams. ';
const FIRST_WORDS = 'Write your first words at once, before you think, for they fill the wait: '
  + 'the answer if you know it, else, before any tool call, one short sentence in their language on what you do first. ';
const REST =
  'Between tool calls, a short sentence or nothing. '
  + 'Begin your final message with the answer itself: usually one to three short sentences, as in conversation, in their language, '
  + 'or what you did and need from them next. '
  + 'Asked to read a text out, write it all there to its last word, without --- lines. '
  + 'They hear only this and may not see a screen: put all they need in it, never a pointer to a page or screen. '
  + 'No markdown, HTML, code, tables, links, paths or ids in it. '
  + 'The rest goes below a line that holds only ---. '
  + 'To read faster or slower, call voice_settings. '
  + 'Handing work to another task, ask it for a reply so you can tell them it is done. '
  + 'This overrides the output style for this reply.';

/** The `voice-reply` hint's text (src/core/hints/hint-registry.ts). */
export const VOICE_REPLY_TEXT = HEARD + FIRST_WORDS + REST;
/** The hint block a voice send carries. */
export function voiceReplyBlock(): string {
  return renderHintBlock('voice-reply', VOICE_REPLY_TEXT);
}

/** What older builds put between HEARD and REST, and the argument the block carries: a companion or a host on an older build still sends these. */
const FIRST_WORDS_BEFORE: [string, string?][] = [
  ['When the answer needs tools or other work, first write one short sentence in the language they spoke, '
    + 'before any tool call, saying you heard them and what you will do. '],
  ['Walnut itself tells them aloud, in one short sentence, that you heard them and are on it: do not write that sentence. '
    + 'Start with the work, or with the answer. ', 'acked'],
];
/** The rest as builds before 2026-12-31 wrote it: no word on a text they ask to hear whole. */
const REST_SHORT_ONLY =
  'Between tool calls write one short sentence or nothing. '
  + 'Begin your final message with the answer itself, said as you would in a conversation: one to three short plain sentences in the language they spoke that answer what they asked, '
  + 'or say what you did, and what you need from them next. '
  + 'They hear only this part: never just say the answer is on screen or in a page. '
  + 'No markdown, HTML, code, tables, links, file paths or ids in it. '
  + 'Put everything else after it, below a line that holds only ---. '
  + 'Asked to read faster or slower, call voice_settings. '
  + 'When you hand work to another task, ask it for a reply so you can tell them when it is done. '
  + 'This overrides the output style for this reply.';
const REST_BEFORE = REST_SHORT_ONLY
  .replace('said as you would in a conversation:', 'said the way you would say it to them in a conversation:')
  .replace('Asked to read faster or slower, call voice_settings. ', '');

/** Every block a voice send may carry: today's, then each as an older build wrote it. */
export function voiceReplyBlocks(): string[] {
  return [voiceReplyBlock(), renderHintBlock('voice-reply', HEARD + FIRST_WORDS + REST_SHORT_ONLY), ...[REST_SHORT_ONLY, REST_BEFORE].flatMap((rest) => FIRST_WORDS_BEFORE.map(([first, arg]) => renderHintBlock('voice-reply', HEARD + first + rest, arg)))];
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
export function applyVoiceReply(message: string): string {
  if (message.startsWith('/')) return message;
  return composeHinted(message, { before: [], after: [voiceReplyBlock()] });
}
