/**
 * The emoji an agent puts on the user's message in place of words that only say it was received:
 *
 *   <walnut-card react="[thumbs up]"/>
 *
 * A receipt in words is one more message to read and acknowledge, and says nothing new. The emoji sits on his own message, so
 * there is nothing to read. It is an attribute of the card line (card-tag.ts) and no tag of its own, because every page and
 * phone app already out there hides that line whole, whatever it carries.
 *
 * A line that holds nothing but the emoji (and at most the thread and the message it is for) is no card line: readCardTags takes
 * it out before the lines are read, so it never splits the words around it. On a line that says a state the emoji is read
 * beside it. Which emoji, and whether a message wants one or an answer, is the agent's to judge: nothing here reads his words.
 *
 * Pure, shared by the server's reading, the history parse and the web.
 */
import type { CardSpan } from './card-tag.js';

/** An emoji on a message, the one shape a chat row and a thread's message both carry it in. */
export interface Reaction { emoji: string; at: string }

/** One emoji as a line gave it. */
export interface CardReact {
  emoji: string;
  /** The thread its message is on; absent, wherever his newest message of the turn is. */
  thread?: string;
  /** The message of his it names (continues="#57"); absent, his newest one of the turn. */
  no?: number;
  /** The Request its line is for (request="#57"): his message is one of that matter. Read on its thread only: a chat row says no Request. */
  request?: number;
  /** His messages it is said of, by id (request="tm-1 tm-2"): each of them, and no other. */
  ids?: string[];
  /** Its line says what he asked still waits for its answer (owed="yes", or a decision put to him). */
  open?: true;
  /** Its line has no state: it says his message was received, and nothing else (card-receipt.ts). */
  receipt?: true;
}

const PICTURE = String.raw`\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?`;
/** One emoji as a person sees it: a flag, a keycap, or a picture with its skin tone and what is joined to it. */
const EMOJI = new RegExp(String.raw`^(?:\p{Regional_Indicator}{2}|\u{1f3f4}[\u{e0061}-\u{e007a}]+\u{e007f}|[0-9#*]\ufe0f?\u20e3|${PICTURE}(?:\u200d${PICTURE}){0,6})$`, 'u');
export const isOneEmoji = (v: string): boolean => EMOJI.test(v);
export const reactError = (v: string): string => `react is one emoji, not "${v.slice(0, 40)}"`;

const REACT = /\sreact="([^"]*)"/u;
const THREAD = /\sthread="(th-[0-9a-f]{6,32})"/u;
const NUMBER = /\scontinues="\s*#?(\d{1,6})\s*"/u, REQUEST = /\srequest="\s*#?(\d{1,6})\s*"/u, IDS = /\srequest="((?:\s*tm-[0-9a-z]{4,32})+)\s*"/u;
/**
 * What he asked still waits for its words: owed="yes", or a decision put to him. Its own word and never the state, which says
 * where the whole matter stands: a matter that goes on is wip though the message only told a fact, and read from the state such a
 * message would stand unanswered for ever.
 */
const OWES = /\s(?:owed="yes"|needs="you"|ask=")/u;
/** What makes a tag with an emoji a card line as well: where the matter stands, a question, or what he did. Any other part (latest=, a title) says nothing with no state. */
const SAYS_MORE = /\s(?:open|state|needs|seen|ask|options|merge|words|decision|covers|supersedes|replaces)="/u;
/** One that says an answer is still owed is read for its other parts, unless it has none but where its emoji goes. */
const ALONE = /^\s*<walnut-card(?:\s+(?:react|thread|continues|request|owed)="[^"]*")+\s*\/>\s*$/u;

export interface ReactsRead {
  reacts: CardReact[];
  /** The spans that are only a receipt, an emoji with no state (card-receipt.ts): no card line. */
  alone: CardSpan[];
}

/** The emoji of these tags, in order. One that is no emoji is left where it is, for the line's own reader to refuse. Pure. */
export function reactsOf(spans: readonly CardSpan[], textOf: (s: CardSpan) => string): ReactsRead {
  const reacts: CardReact[] = [], alone: CardSpan[] = [];
  for (const s of spans) {
    if (!s.closed) continue;
    const tag = textOf(s), emoji = REACT.exec(tag)?.[1]?.trim();
    if (!emoji || !isOneEmoji(emoji)) continue;
    const thread = THREAD.exec(tag)?.[1], no = NUMBER.exec(tag)?.[1], request = REQUEST.exec(tag)?.[1], ids = IDS.exec(tag)?.[1]?.trim().split(/\s+/);
    const only = !SAYS_MORE.test(tag) && (!OWES.test(tag) || ALONE.test(tag));
    reacts.push({ emoji, ...(thread ? { thread } : {}), ...(no ? { no: Number(no) } : {}), ...(request && !no ? { request: Number(request) } : {}), ...(ids && !no ? { ids } : {}), ...(OWES.test(tag) ? { open: true as const } : {}), ...(only && !OWES.test(tag) ? { receipt: true as const } : {}) });
    if (only) alone.push(s);
  }
  return { reacts, alone };
}

/** A stored or served list of emoji is one. Pure. */
export const validReactions = (v: unknown): v is Reaction[] => Array.isArray(v) && v.length > 0
  && v.every((r) => !!r && typeof r.emoji === 'string' && isOneEmoji(r.emoji) && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)));
