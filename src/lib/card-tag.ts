/**
 * The card line: a session that keeps Threads says where a thread stands in its reply itself
 * (experiment threads_reply_tag; 2026-11-25, the user, translated: "it can do two things at once:
 * in what it returns, it adds this tag. Then it is both its reply to me and its reply to the
 * thread"). The reply ends with one line of its own per thread,
 *
 *   <walnut-card thread="th-1a2b3c4d5e6f" state="answered"/>
 *
 * and Walnut writes the thread's card from it (core/org/reply-card.ts) in place of asking the status
 * question about that thread. He never sees the line: every reader of a reply's text drops it
 * (stripCardTags, called by internal-lines.ts stripInternalLines, so the history every client reads,
 * the web chat while it streams, the thread cards, a push and the phone's twin all leave it out;
 * tests/lib/card-tag-readers-guard.test.ts).
 *
 * The line is one only as a line of its own outside a code fence: a quote of it in a sentence or a
 * code block stays text, as the tasks line does (core/org/message-about.ts). A tag may run over
 * several lines (a summary holding a draft, attributes on lines of their own; 2026-12-01: one such
 * tag was read as no line at all and dropped unsaid): cardSpans says which lines one tag holds, the
 * one rule every reader goes through, and a start that never closes is a line that cannot be read.
 * A tag counts as one line: it is read only with at most CARD_TAIL_LINES other lines after it (the
 * tasks line, the agent-ack line); one further up is hidden all the same and named as misplaced.
 * Reading is strict, so a line that is wrong is sent back to the session with one reason
 * (core/org/reply-card-stop.ts) and never half applied. Attributes are name="value"; a quote inside
 * a value is &quot;.
 *
 *   state    working | waiting | answered | done, as a line of the status question means them, or
 *            needs (he must decide: with ask, options, kind, why); with CardReadOptions `said`
 *            (threads_reply_said) also update: news for him while the work goes on, read as working
 *            with CardTag `update` set, so no reader meets a state it does not know (core/org/reply-said.ts)
 *   title    names an untitled thread          summary  what his card says (the store cuts it)
 *   seen     "yes": he reacted to the answer   merge    this thread joins that open one (alone, or with
 *            state="answered" when the reply answers his question there: the merge goes on in that reply;
 *            with state="needs" and its ask, the decision of the thread it joins; latest and title may ride
 *            it; the same merge line twice in one message is one line: MERGE_DETAILS, sameMerge)
 *   since    with needs, after his message there: what was done about it (thread_update since_you_wrote)
 *   decision with needs on a thread that asked before: "same" (that decision again) or "new" (another
 *            one: Walnut answers this thread and opens the new decision as its own, reply-card-decision.ts)
 *   words    his own words, quoted: with state="done" he asked to close the thread (or said it is done
 *            or no longer wanted) and it closes now; with merge he asked to combine the two. The store
 *            reads them against what he wrote, as thread_update's user_words (2026-11-29, the user, on a
 *            turn that called thread_update to close one thread and wrote a line for another: why two
 *            ways when the line can update). A line carries them, so no call is needed for either.
 *   apart    why this thread his message opened is another subject than the open ones (threads_one_matter,
 *            org/thread-for-now.ts): it stays its own, and no duplicate check flags it with them
 *   under    the open thread this one is a separate question of (threads_layers): it hangs under that
 *            thread as a row of its card, with its own state (org/thread-under.ts); the store's own
 *            layer rules write it. Read only when the caller says the switch is on (CardReadOptions):
 *            otherwise it is no attribute, refused in the words it was before the switch existed
 *   latest   one short line under the subject: what is newest on it (threads_reply_is_card, lib/thread-latest.ts).
 *            Read only when the caller says the switch is on (CardReadOptions `reply`), as `under` is
 *   continues  the request(s) of his this reply is for, by number: "#57", or "#56 #57" (the newest named
 *            is its place, core/org/reply-said.ts). Read only with CardReadOptions `said` (threads_reply_said)
 *   replaces the request whose answer this reply corrects, and the reply it replaces when not the newest
 *            one there: "#57", or "#57 A2"; with answered, done or update only. Read only with `said`
 * With threads_reply_is_card on (CardReadOptions `reply`) the reply itself is the card: a line is read
 * wherever it stands (no tail rule), and each line carries its part of the reply (CardTag `part`): the
 * text between the line before it (or the reply's start) and it, so a reply for several threads puts
 * each line under its own part; lines with nothing between them share the part above the first of them.
 * The store's own field names are the same attributes (CARD_ALIASES: its refusals name them).
 *
 * The opening line (threads_card_stream; 2026-12-04, the user: one tag at the start defines which
 * thread the text is in, so the thread page can stream it): `<walnut-card open="th-..."/>`, a card
 * tag whose only attribute is `open`, on a line of its own before a thread's words. It is spelled as
 * a card tag on purpose: every reader that hides card lines (an older web bundle, the phone, the
 * daemon's awk) matches the tag name exactly, so it hides this one with no change, where a tag of
 * another name would show as text. Read whatever the switch says. With CardReadOptions `reply`, a
 * turn that holds one is read by pairs (card-pairs.ts, the one rule for the reader and the live
 * card; card-turn.ts carries it across the turn's messages): a thread's end line takes the words its
 * opening started, and text outside them is no card's. Openings never count as card lines. A pair
 * that goes wrong puts its words on no card and is a `fault`, told once after the turn.
 *
 * Pure and shared with the web client. The patterns the phone mirrors (ios-native InternalLines.swift)
 * run in Unicode mode and write "any character" out, as internal-lines.ts does.
 */
import { memoByText } from './bounded-cache.js';
import { outsideFence } from '../core/org/message-about.js';
import { openingOf, cardPairs, carryActive, type PairCarry } from './card-pairs.js';
import { openingStartsAt, openingsAlone } from './card-open-inline.js';

export const CARD_TAG_NAME = 'walnut-card';
export const CARD_STATES = ['working', 'waiting', 'answered', 'done', 'needs'] as const;
export type CardState = (typeof CARD_STATES)[number];
/** The state a line may give only with CardReadOptions `said`: read as working, CardTag `update` set. */
export const SAID_STATE = 'update';
/** Card lines one reply may hold: more is a status list, which is what the line replaces. */
export const CARD_MAX = 6;
/** Other lines that may follow a card line: the tasks line, the agent-ack line, one more. */
export const CARD_TAIL_LINES = 3;
/** Lines one card tag may run over: a start with no end within them is a line that cannot be read. */
export const CARD_SPAN_MAX = 60;

const HEAD = `<${CARD_TAG_NAME}`;
/** A line that is a card tag and nothing else: at most three spaces in, through its closing ">". */
const CARD_LINE = /^ {0,3}<walnut-card(?![A-Za-z0-9_-])[^\n\r]*>\s*$/u;
/** While a reply streams in, a last line that began a card tag (a whole one outside code is gone by then). */
const CARD_START = /^<walnut-card(?![A-Za-z0-9_-])/u;
/** From here on a start is this tag's alone. */
const OWN_START = '<walnut-c';
/** How a card line may start: at most three spaces before its first character. */
const CARD_LEAD = /^ {0,3}\S/u;
/** A line that starts a tag running over lines: the name, then an attribute's start or nothing more (a sentence that begins with the name stays text). */
const CARD_OPEN = /^ {0,3}<walnut-card(?:\s+[a-z_]+="|\s*$)/u;
/** The line that ends a tag, once the quotes so far are even. */
const CARD_CLOSE = />\s*$/u;
const ATTRIBUTE = /\s+([a-z_]+)="([^"]*)"/uy;
const THREAD_ID = /^th-[0-9a-f]{6,32}$/u;
const ATTRIBUTES = ['thread', 'state', 'title', 'summary', 'merge', 'seen', 'ask', 'options', 'kind', 'why', 'since', 'decision', 'words', 'apart', 'under', 'latest', 'continues', 'replaces'] as const;
type Attribute = (typeof ATTRIBUTES)[number];
/** Every attribute a card line may carry (guards that need a case per kind read them: tests/e2e/thread-closed-lines.test.ts, reply-answer-once-guard.test.ts). */
export const CARD_ATTRIBUTES: readonly Attribute[] = ATTRIBUTES;
/** The attributes a switch must be on for (CardReadOptions): without it each is no attribute, refused as before the switch existed. */
const SWITCHED: Readonly<Partial<Record<Attribute, keyof CardReadOptions>>> = { under: 'under', latest: 'reply', continues: 'said', replaces: 'said' };
/** A request's number as a line names it: "#57". */
const REQUEST_NO = /^#([1-9][0-9]{0,8})$/u;
/** A reply's name as a line names it: "A2" (core/org/box-ref.ts REPLY_NAME). */
const REPLY_NAME = /^[A-Z]{1,4}[0-9]{1,4}$/u;
/** At most this many requests one line says it continues. */
export const CONTINUES_MAX = 6;
/**
 * How a reply's lines are read. `under`: threads_layers is on, so a line may hang its thread under
 * another (the server says; a page reading lines only to hide them says yes). `reply`:
 * threads_reply_is_card is on, so a line is read wherever it stands, carries its part of the reply,
 * and may give `latest`.
 */
export interface CardReadOptions {
  under?: boolean; reply?: boolean;
  /** threads_reply_said is on: a line may say which requests it continues and which answer it replaces. */
  said?: boolean;
  /** threads_followup_joins is on: a line's under may carry apart, why a separate piece of work hangs there (core/org/thread-followup-joins.ts). */
  underApart?: boolean;
  /**
   * A merge line standing in its target's open words closes that pair when no later line of the target does
   * (card-pairs.ts). The server's readers and CARD_SHOW_READ; the live card only with the phone's port of it.
   */
  mergeCloses?: boolean;
  /** With `reply`: what the turn's earlier messages left open (card-pairs.ts), and whether this is its last (card-turn.ts readCardTurn). */
  carry?: PairCarry; last?: boolean;
}
/**
 * How a page reads lines only to hide or show them (no write follows: the web's hidden lines): every
 * attribute a switch may allow, so a line the server reads is never shown as raw text.
 * A server reader asks the switches instead (core/org/card-read-now.ts cardReadNow).
 */
export const CARD_SHOW_READ: Readonly<CardReadOptions> = { under: true, said: true, underApart: true, mergeCloses: true };
/**
 * The thread_update fields a decision line stands for, by the op's own name: the store's refusals
 * name these (2026-11-25, a live session told "Pass since_you_wrote" wrote since_you_wrote="..." in
 * its line, and the whole line was dropped), so each reads as the line's attribute.
 */
export const CARD_ALIASES: Readonly<Record<string, Attribute>> = { since_you_wrote: 'since', user_kind: 'kind', user_kind_why: 'why', user_words: 'words' };
/** What only a decision carries. */
const NEEDS_ONLY: readonly Attribute[] = ['ask', 'options', 'kind', 'why', 'since', 'decision'];
export const CARD_DECISIONS = ['same', 'new'] as const;

/** One card line, read. `state` is absent only with `merge` (a merge line's state="answered" is read as the merge alone). */
export interface CardTag {
  thread: string;
  state?: CardState;
  title?: string;
  summary?: string;
  /** The open thread this one joins. */
  merge?: string;
  /** He reacted to the earlier answer in his own words. */
  seen?: boolean;
  /** With needs: what he decides, the choices (the recommended one first), which of his kinds it is and why. */
  ask?: string;
  options?: string[];
  kind?: string;
  why?: string;
  /** With needs, after his message on the thread: what was done about it. */
  since?: string;
  /** With needs on a thread that asked before: the same decision again, or a new one. */
  decision?: (typeof CARD_DECISIONS)[number];
  /** His own words, quoted: with done, his ask to close the thread; with merge, his ask to combine. */
  words?: string;
  /** Why the thread his message opened is another subject than the open ones (org/thread-for-now.ts). */
  apart?: string;
  /** The open thread this one is a separate question of: it hangs under it (threads_layers, org/thread-under.ts). */
  under?: string;
  /** One short line of what is newest on it (threads_reply_is_card, lib/thread-latest.ts). */
  latest?: string;
  /** With CardReadOptions `said`: the line said state="update" (news for him, the work goes on); `state` is working. */
  update?: true;
  /** With CardReadOptions `said`: the numbers of his requests this reply is for, as written (the newest is its place). */
  continues?: number[];
  /** With CardReadOptions `said`: the request whose answer this reply corrects, and the reply it names there, if any. */
  replaces?: { req: number; name?: string };
  /**
   * Read with CardReadOptions `reply` only: the reply's text this line stands under, raw (card lines
   * out, trimmed; the server takes its other internal lines out: core/org/reply-part.ts). '' for a
   * line with no words above it.
   */
  part?: string;
  /**
   * Set by card-turn.ts withTurnParts only: the turn's words for this thread, joined across its
   * messages, were this many characters and `part` holds them cut to the card's cap (the newest whole).
   */
  turnTotal?: number;
  /**
   * A merge line's `part` that its target's reopening gave it (card-pairs.ts MergeClaim `held`): interim words,
   * which a later answer on the target replaces when they join (lib/card-turn.ts pieceOf). Absent otherwise.
   */
  partHeld?: true;
  /**
   * Set by reply-card-merged.ts carrierOf only: the state of the close or decision line (done, needs) whose words
   * this line with no state carries to the thread his message is on after its thread's merge. Those words keep
   * that line's reading (a result, or a question to him), never a hand-off's holding words. Absent for a merge line's words.
   */
  carriedState?: string;
}

/** A line that was not read, by the thread it names (when that much can be read), whether it asked him to decide, and why it was not read (one of `errors`). */
export interface CardUnread {
  thread: string; needs: boolean; error: string;
  /** A start with no end: read off a shape that may have cut the tag (the Stop hook's), it is no fault of the line. */
  unclosed?: true;
}

export interface CardRead {
  /** The text without its card lines. */
  text: string;
  /** The lines read, one per thread, in the reply's order. */
  cards: CardTag[];
  /** Why a line was not read: one reason each. */
  errors: string[];
  /** The threads of the lines not read (one unreadable, or one of two naming a thread), where the line names one. */
  unread: CardUnread[];
  /**
   * What stood where a thread id belongs, in the state lines that named no thread ("none", a
   * placeholder, a made-up id): such a line has no thread to write and is no error to send back
   * (2026-11-26, the first hours of real use: 6 of 17 replies with a line named none, all in turns
   * no message of his started, where no note gave the session an id). A decision without a thread
   * id is still an error: it would be lost.
   */
  unnamed: string[];
  /** The reply held a card line, read or not. */
  tagged: boolean;
  /**
   * The errors (each also in `errors`) of starts with no end within CARD_SPAN_MAX lines: the whole
   * reply holds a tag that never closes, while a shape of it (the Stop hook's last lines: an older
   * hook, the 16-line window, a line over its byte limit) may only have cut one. Absent when none.
   */
  unclosed?: string[];
  /** The threads opening lines opened, in order, each once (an opening is no card line). Absent when none. */
  opens?: string[];
  /** What went wrong with an opening line or its pair (`reply` only): its words went on no card. Never in `errors`. Absent when none. */
  faults?: CardFault[];
  /** Read by pairs: the message's text outside every thread's words, its tags left out (card-turn.ts turnTextOutsidePairs). */
  outside?: string;
  /** With CardReadOptions `carry`: the state for the turn's next message. */
  carry?: PairCarry;
  /** The opening tags written inline, moved to lines of their own first (card-open-inline.ts): their ids, '' for one naming none. Absent when none. */
  inline?: string[];
}

/** A pair that went wrong: the thread it opened when that much can be read, and what to tell the session. */
export interface CardFault { thread?: string; error: string }

/** The line as a session writes it. */
export function cardTagLine(thread: string, state: CardState = 'answered'): string {
  return `${HEAD} thread="${thread}" state="${state}"/>`;
}

/** The line's form with no thread named, for a rule or a reason. */
export const CARD_TAG_FORM = cardTagLine('th-...');

/** The opening line: before a thread's words, naming only the thread. */
export function cardOpenLine(thread: string): string {
  return `${HEAD} open="${thread}"/>`;
}
export const CARD_OPEN_FORM = cardOpenLine('th-...');

const bare = (l: string) => l.replace(/\r$/u, '');
/** A value as written: its entities read back (&amp; last, so "&amp;quot;" stays the text "&quot;"). */
const decoded = (v: string) => v.replace(/&quot;/gu, '"').replace(/&apos;/gu, '\'').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
const oneLine = (v: string) => decoded(v).replace(/\s+/gu, ' ').trim();
/** A summary keeps its line breaks (a draft he must approve reads as written): each line one line, at most one blank line in a row. */
const keptLines = (v: string) => decoded(v).split('\n').map((l) => l.replace(/\s+/gu, ' ').trim()).join('\n').replace(/\n{3,}/gu, '\n\n').trim();
const NAMED_THREAD = /\sthread="(th-[0-9a-f]{6,32})"/u;
const ASKS_HIM = /\sstate="needs"/u;

/** What a line that was not read still says: the thread it names and whether it asked him to decide, or null. Pure. */
function unreadOf(raw: string, error: string): CardUnread | null {
  const thread = NAMED_THREAD.exec(raw)?.[1];
  return thread ? { thread, needs: ASKS_HIM.test(raw), error } : null;
}

/** One card line as its tag, or why it is none. Pure. */
/** What one card line reads as: its card, and with a decision riding a merge (MERGE_DETAILS) that decision, on the thread the merge ends on. */
type LineRead = { card: CardTag; ends?: CardTag } | { error: string; unnamed?: string };

/**
 * What a merge line may carry beside thread, merge and words: the reply's state when it answers his question
 * there (answered), or the decision he must make there (needs, with the decision's own attributes), and the
 * card's details a state line gives (latest, title). QA r23 (2026-12-12): every real session that joined a
 * follow-up wrote its thread's state line with merge= on it, latest and title too; refused, its words went on
 * no card and his request read "No answer yet". The title names a thread the merge removes: read and left.
 */
const MERGE_DETAILS: readonly Attribute[] = ['state', 'latest', 'title'];

function parseCardLine(raw: string, opts: CardReadOptions = {}): LineRead {
  const known = ATTRIBUTES.filter((a) => { const on = SWITCHED[a]; return !on || !!opts[on]; });
  const line = raw.trim();
  if (!line.endsWith('/>')) return { error: `a card line is one self-closing tag, written ${CARD_TAG_FORM}` };
  const body = line.slice(HEAD.length, -2);
  const got = new Map<Attribute, string>();
  let at = 0;
  for (;;) {
    ATTRIBUTE.lastIndex = at;
    const m = ATTRIBUTE.exec(body);
    if (!m) break;
    const name = (CARD_ALIASES[m[1]] ?? m[1]) as Attribute;
    if (!known.includes(name)) return { error: `"${m[1]}" is no attribute of a card line (${known.join(', ')})` };
    if (got.has(name)) return { error: `a card line names ${name} once` };
    got.set(name, name === 'summary' ? keptLines(m[2]) : oneLine(m[2]));
    at = ATTRIBUTE.lastIndex;
  }
  const rest = body.slice(at).trim();
  if (rest) return { error: `the card line could not be read from "${rest.replace(/\s+/gu, ' ').slice(0, 40)}": each attribute is name="value", and a quote inside a value is &quot;` };
  const thread = got.get('thread') ?? '';
  if (!THREAD_ID.test(thread)) {
    // A decision must reach him (a line that carries what only a decision does is one, whatever its state says):
    // without a thread id it has nowhere to go, and a line cannot open a thread.
    if (got.get('state') === 'needs' || NEEDS_ONLY.some((a) => got.has(a))) {
      return { error: `a decision line names its thread by id (th- and hex digits), not "${thread}": find the thread's id with thread_list, or with no thread of his for it open one with thread_create` };
    }
    return { error: `thread is a thread id (th- and hex digits), not "${thread}"`, unnamed: thread };
  }
  const merge = got.get('merge');
  if (merge !== undefined) {
    if (!THREAD_ID.test(merge) || merge === thread) return { error: `${thread}: merge names another open thread (th-...), not "${merge}"` };
    const asked = got.get('words');
    const state = got.get('state');
    const needs = state === 'needs';
    // state="answered" may ride it: the reply answers his question and merges its thread in one line (the merge's own result).
    // state="needs": the decision is the one of the thread the merge ends on, read as that thread's own decision line, so his
    // decision is one card with its buttons where his message goes (QA r23: dropped, the card read For your information).
    const rides = new Set<Attribute>(['thread', 'merge', 'words', ...MERGE_DETAILS, ...(needs ? NEEDS_ONLY : [])]);
    if ((state !== undefined && state !== 'answered' && !needs) || [...got.keys()].some((a) => !rides.has(a))) return { error: `${thread}: merge goes alone, as <walnut-card thread="${thread}" merge="${merge}"/> (the thread is closed into it; words="..." only when he asked to combine them, state="answered" only when this reply answers it, state="needs" with its ask and options for his decision on ${merge})` };
    const card: CardTag = { thread, merge, ...(asked ? { words: asked } : {}) };
    if (!needs) return { card };
    const ends = new Map(got);
    for (const a of ['merge', 'words', 'title'] as const) ends.delete(a);
    ends.set('thread', merge);
    const read = stateLine(merge, ends, opts);
    return 'card' in read ? { card, ends: read.card } : read;
  }
  return stateLine(thread, got, opts);
}

/** A line with no merge, its attributes read (parseCardLine): its state and what goes with it. Pure. */
function stateLine(thread: string, got: ReadonlyMap<Attribute, string>, opts: CardReadOptions): { card: CardTag } | { error: string } {
  const said = got.get('state') ?? '';
  const states: readonly string[] = opts.said ? [...CARD_STATES, SAID_STATE] : CARD_STATES;
  if (!states.includes(said)) return { error: `${thread}: state is ${states.join(', ')}, not "${said}"` };
  // state="update" is working to every rule below and to every reader; only `update` keeps the word.
  const update = said === SAID_STATE;
  const state = update ? 'working' : said;
  const seen = got.get('seen');
  if (seen !== undefined && seen !== 'yes') return { error: `${thread}: seen is "yes" or left out` };
  const needs = state === 'needs';
  if (got.has('words') && state !== 'done') return { error: `${thread}: words="..." quotes him asking to close the thread, with state="done" (or to combine two, with merge)` };
  const stray = NEEDS_ONLY.filter((a) => got.has(a));
  if (!needs && stray.length) return { error: `${thread}: ${stray.join(', ')} go with state="needs" only` };
  if (needs && !got.get('ask')) return { error: `${thread}: state="needs" takes ask="what he decides"` };
  const decision = got.get('decision');
  if (decision !== undefined && !(CARD_DECISIONS as readonly string[]).includes(decision)) return { error: `${thread}: decision is "same" or "new", not "${decision}"` };
  const under = got.get('under');
  if (under !== undefined && (!THREAD_ID.test(under) || under === thread)) return { error: `${thread}: under names another open thread (th-...), not "${under}"` };
  // threads_followup_joins: under with apart is a separate piece of work under that thread (its why); else one or the other.
  if (under !== undefined && got.has('apart') && !opts.underApart) return { error: `${thread}: under (a separate question of that thread) or apart (another matter), not both` };
  // Choices split on ";" (a full-width one too), the recommended one first. A choice marked the
  // status answer's way, "Oak (recommended)", is that one: the mark comes off its label and it goes
  // first (2026-11-25, a live session: his button read "Raised bed (recommended)", marked twice).
  const choices = (got.get('options') ?? '').split(/[;\uff1b]/u)
    .map((o) => ({ label: o.replace(/\s*\(recommended\)\s*/gi, ' ').trim(), best: /\(recommended\)/i.test(o) })).filter((o) => o.label);
  const best = choices.findIndex((o) => o.best);
  const options = (best > 0 ? [choices[best], ...choices.slice(0, best), ...choices.slice(best + 1)] : choices).map((o) => o.label);
  const places = saidPlaces(thread, said, got.get('continues'), got.get('replaces'));
  if ('error' in places) return places;
  const card: CardTag = { thread, state: state as CardState, ...(update ? { update: true as const } : {}), ...places.card };
  for (const name of ['title', 'summary', 'ask', 'kind', 'why', 'since', 'words', 'apart', 'under', 'latest'] as const) {
    const v = got.get(name);
    if (v) card[name] = v;
  }
  if (decision) card.decision = decision as CardTag['decision'];
  if (seen) card.seen = true;
  if (options.length) card.options = options;
  return { card };
}

/**
 * A line's `continues` and `replaces` (CardReadOptions `said`), checked for their form only: whether
 * each number is a request of the thread is the store's check (core/org/reply-said.ts). Pure.
 */
function saidPlaces(thread: string, state: string, continues: string | undefined, replaces: string | undefined): { card: Pick<CardTag, 'continues' | 'replaces'> } | { error: string } {
  const card: Pick<CardTag, 'continues' | 'replaces'> = {};
  if (continues !== undefined) {
    const words = continues.split(/[\s,]+/u).filter(Boolean);
    const nos = words.map((w) => REQUEST_NO.exec(w)?.[1]);
    if (!words.length || nos.some((n) => n === undefined)) return { error: `${thread}: continues names his requests by number, as "#57" or "#56 #57", not "${continues}"` };
    const list = [...new Set(nos.map(Number))];
    if (list.length > CONTINUES_MAX) return { error: `${thread}: continues names at most ${CONTINUES_MAX} requests, not ${list.length}` };
    card.continues = list;
  }
  if (replaces !== undefined) {
    const [no, name, ...more] = replaces.split(/\s+/u).filter(Boolean);
    const req = REQUEST_NO.exec(no ?? '')?.[1];
    if (!req || more.length || (name !== undefined && !REPLY_NAME.test(name))) return { error: `${thread}: replaces names one request, and the reply there when not the newest, as "#57" or "#57 A2", not "${replaces}"` };
    // A correction is of a result or news; holding words have none, and a decision is asked again with decision="same|new".
    if (state === 'working' || state === 'waiting' || state === 'needs') return { error: `${thread}: replaces goes with state="answered", "done" or "update" (the reply it corrects), not "${state}"` };
    card.replaces = { req: Number(req), ...(name ? { name } : {}) };
  }
  return { card };
}

/**
 * One card tag in a reply's lines: from its start line to its end line. `closed` false: no end within
 * CARD_SPAN_MAX lines, before another tag starts or a code fence; then the start line alone is the
 * tag (`end` is `start`), a line that cannot be read. `open`: no end yet, and the text ended within
 * CARD_SPAN_MAX lines of the start, so more of a reply that still streams may close it.
 */
export interface CardSpan { start: number; end: number; closed: boolean; open: boolean }

/**
 * Whether a line may start a card tag: a whole one, or one that opens and does not close on this
 * line (a ">" outside its values closed it, so words after it make a sentence, which stays text).
 */
const startsTag = (line: string) => CARD_LINE.test(line) || (CARD_OPEN.test(bare(line)) && !line.replace(/"[^"]*(?:"|$)/gu, '').includes('>'));
const quotesIn = (line: string) => line.split('"').length - 1;

/**
 * The card tags of these lines, in order: the one rule that says which lines a tag holds, for every
 * reader (a reader that goes line by line asks cardLinesOf). A tag starts at a line of its own
 * outside a code fence and ends at the first line from there on where its quotes are even and the
 * line ends with ">". Pure.
 */
export function cardSpans(lines: readonly string[]): CardSpan[] {
  const outside = outsideFence(lines.map(bare));
  const spans: CardSpan[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!outside[i] || !startsTag(lines[i])) continue;
    let quotes = 0;
    let end = -1;
    let j = i;
    for (; j < lines.length && j < i + CARD_SPAN_MAX; j++) {
      if (j > i && (!outside[j] || startsTag(lines[j]))) break;
      quotes += quotesIn(lines[j]);
      if (quotes % 2 === 0 && CARD_CLOSE.test(lines[j])) { end = j; break; }
    }
    if (end >= 0) { spans.push({ start: i, end, closed: true, open: false }); i = end; continue; }
    spans.push({ start: i, end: i, closed: false, open: j === lines.length && j < i + CARD_SPAN_MAX });
  }
  return spans;
}

/** Why a start with no end is not read, as the reply gets it. */
const unclosedError = (startLine: string) => `the card line that starts "${startLine.trim().slice(0, 40)}" has no closing "/>" within ${CARD_SPAN_MAX} lines: write the whole tag, ending in "/>", with &quot; for a quote inside a value`;

/**
 * Each tag's part of the reply (CardReadOptions `reply`): the lines between the tag before it (or the
 * reply's start) and it, trimmed; a tag with nothing but blank lines above it since the tag before
 * shares that tag's part. Pure.
 */
function partsOf(lines: readonly string[], spans: readonly CardSpan[]): string[] {
  let last = '';
  return partRanges(lines, spans).map((r) => {
    if (r.own) last = lines.slice(r.from, r.to).map(bare).join('\n').trim();
    return last;
  });
}

/**
 * Where each tag's own words stand (CardReadOptions `reply`, no opening line): the lines from the
 * tag before it (or the reply's start) to it. `own` false: only blank lines there, so it shares the
 * part of the tag before it (partsOf) and has no words of its own (the chat draws no card for it:
 * card-chat-pieces.ts). Pure.
 */
export function partRanges(lines: readonly string[], spans: readonly CardSpan[]): Array<{ from: number; to: number; own: boolean }> {
  let from = 0;
  return spans.map((s) => {
    const r = { from, to: s.start, own: lines.slice(from, s.start).some((l) => l.trim()) };
    from = s.end + 1;
    return r;
  });
}

/** The lines without the card ones. One blank line stays where a card line left the middle of the text. Pure. */
function withoutCards(lines: readonly string[], card: readonly boolean[]): string {
  const kept: string[] = [];
  let after = false;
  lines.forEach((l, i) => {
    if (card[i]) { after = true; return; }
    if (after && !l.trim() && !(kept[kept.length - 1] ?? '').trim()) return;
    after = false;
    kept.push(l);
  });
  return kept.join('\n').replace(/\s+$/u, '');
}

/**
 * Read the card lines off a reply's text. A card line is a tag on lines of its own outside a code
 * fence (cardSpans); the ones that count are among the reply's last lines (at most CARD_TAIL_LINES
 * other lines after each, a tag counting as one). A thread named twice, more than CARD_MAX lines, a
 * line that cannot be read or one further up gives a reason and no card for it. `text` holds no card
 * line, wherever it stood: a line that showed until more of the reply came would flash up while it
 * streams. Pure.
 */
/** The end of a read error whose line's words went on no card: told for every message of the turn, not only the last (core/org/reply-card.ts). */
export const WORDS_ON_NO_CARD = '; the words above them went on no card: give them again above one line';

/**
 * Two merge lines of one thread into one target, in one message: the same line written twice (QA r23: a state
 * line with merge=, then a plain merge line), read as one, so one line per thread holds and its words land once.
 * A second one asking him otherwise (another quote of his) is a second line. Pure.
 */
const sameMerge = (a: CardTag, b: CardTag): boolean => !!a.merge && a.thread === b.thread && a.merge === b.merge && (!a.words || !b.words || a.words === b.words);

export function readCardTags(text: string | undefined, opts: CardReadOptions = {}): CardRead {
  // An opening written inline goes on a line of its own first: the one rule (card-open-inline.ts).
  const alone = openingsAlone(text ?? '');
  const src = alone.text;
  const moved = alone.inline.length ? { inline: alone.inline } : {};
  const lines = src.split('\n');
  const spans = src.includes(HEAD) ? cardSpans(lines) : [];
  const tagOf = (s: CardSpan) => lines.slice(s.start, s.end + 1).map(bare).join('\n');
  if (!spans.length) {
    // A message with no tag still goes on the words a thread opened in an earlier one (card-pairs.ts).
    const p = opts.reply && opts.carry ? cardPairs(lines, [], [], tagOf, opts.carry, opts.last ?? true, !!opts.mergeCloses) : null;
    return { text: src, cards: [], errors: [], unread: [], unnamed: [], tagged: false, ...moved, ...(p ? { carry: p.carry, outside: p.outside } : {}), ...(p?.faults.length ? { faults: p.faults } : {}) };
  }
  // Opening lines (threads_card_stream): hidden like every tag, never a card line (card-pairs.ts).
  const opening = spans.map((s) => (s.closed ? openingOf(tagOf(s)) : null));
  const isOpening = (n: number) => opening[n] !== null;
  const owner = new Array<number>(lines.length).fill(-1);
  spans.forEach((s, n) => { for (let i = s.start; i <= s.end; i++) owner[i] = n; });
  // threads_reply_is_card: every line counts wherever it stands; else only the reply's last lines do.
  const tail: number[] = opts.reply ? spans.flatMap((_s, n) => (isOpening(n) ? [] : [n])) : [];
  let others = 0;
  for (let i = lines.length - 1; i >= 0 && !opts.reply; i--) {
    if (owner[i] >= 0) { if (!isOpening(owner[i])) tail.unshift(owner[i]); i = spans[owner[i]].start; continue; }
    if (!lines[i].trim()) continue;
    if (++others > CARD_TAIL_LINES) break;
  }
  // A reply that opens its threads is read by pairs; one with no opening line exactly as before.
  const pairsOf = (noClaim?: ReadonlySet<number>) => cardPairs(lines, spans, opening, tagOf, opts.carry, opts.last ?? true, !!opts.mergeCloses, noClaim);
  let pairs = opts.reply && (opening.some((o) => o !== null) || carryActive(opts.carry)) ? pairsOf() : null;
  const errors: string[] = [];
  const unread: CardUnread[] = [];
  const unnamed: string[] = [];
  const read: CardTag[] = [];
  // The span each line of `read` stands on, for its part once the pairs are settled.
  const readAt: number[] = [];
  const unclosed: string[] = [];
  // By index in `read`: the spans of the same merge line written again (their words its own when it has none),
  // and each decision that rode a merge line, with that merge line's index (the decision takes the merge's words).
  const alsoAt = new Map<number, number[]>();
  const decides = new Map<number, number>();
  const notRead = (raw: string, error: string, open = false) => {
    errors.push(error);
    if (open) unclosed.push(error);
    const u = unreadOf(raw, error);
    if (u) unread.push(open ? { ...u, unclosed: true } : u);
  };
  for (const n of tail) {
    const s = spans[n];
    if (!s.closed) { notRead(lines[s.start], unclosedError(lines[s.start]), true); continue; }
    // It closes a thread's second pair: the first is its card (card-pairs.ts).
    if (pairs?.dropped.has(n)) continue;
    const raw = tagOf(s);
    const r = parseCardLine(raw, opts);
    if ('card' in r) {
      // A merge line of a thread this message merges into that target already: the same line again, one line (sameMerge).
      const again = r.card.merge ? read.findIndex((c) => sameMerge(c, r.card)) : -1;
      if (again >= 0) {
        alsoAt.set(again, [...(alsoAt.get(again) ?? []), n]);
        if (r.card.words && !read[again]!.words) read[again] = { ...read[again]!, words: r.card.words };
      } else { read.push(r.card); readAt.push(n); }
      // Its decision on the thread the merge ends on: a line of that thread at this place, the merge's words its own.
      if (r.ends) { decides.set(read.length, again >= 0 ? again : read.length - 1); read.push(r.ends); readAt.push(n); }
      continue;
    }
    if (r.unnamed !== undefined) { unnamed.push(r.unnamed); continue; }
    notRead(raw, r.error);
  }
  const times = new Map<string, number>();
  for (const c of read) times.set(c.thread, (times.get(c.thread) ?? 0) + 1);
  // A merge line's claim on its target's open words holds only when the line is read as a card (card-pairs.ts noClaim).
  const asCard = new Set(tail.length > CARD_MAX ? [] : readAt.flatMap((n, i) => (times.get(read[i]!.thread) === 1 ? [n, ...(alsoAt.get(i) ?? [])] : [])));
  const here = opts.carry?.msg ?? 0;
  // Read again without them, until no such claim is left: a second merge line may claim once the first does not.
  const noClaim = new Set<number>();
  for (let more = (p: typeof pairs) => (p?.carry.claims ?? []).filter((x) => x.msg === here && !asCard.has(x.span) && !noClaim.has(x.span)), left = more(pairs); pairs && left.length; left = more(pairs)) {
    for (const x of left) noClaim.add(x.span);
    pairs = pairsOf(noClaim);
  }
  const parts = pairs ? pairs.parts : opts.reply ? partsOf(lines, spans) : null;
  if (parts) {
    const partOf = (i: number) => [readAt[i]!, ...(alsoAt.get(i) ?? [])].map((n) => parts[n] ?? '').find((p) => p.trim()) ?? '';
    const decided = new Set(decides.values());
    read.forEach((c, i) => {
      const merge = decides.get(i);
      read[i] = { ...c, part: decided.has(i) ? '' : merge !== undefined ? partOf(i) || partOf(merge) : partOf(i) };
    });
  }
  // A claim granted by its target's reopening in this message: the merge line's words are interim words (card-pairs.ts held).
  for (const x of pairs?.carry.claims ?? []) {
    const i = x.msg === here && x.held ? readAt.findIndex((n, k) => n === x.span || !!alsoAt.get(k)?.includes(x.span)) : -1;
    if (i >= 0) read[i] = { ...read[i]!, partHeld: true };
  }
  for (const [id, n] of times) {
    if (n < 2) continue;
    // The server's readers (mergeCloses) say when the words above them went with them (review answer-once r1, B m3: QA round 4,
    // a merge line and a waiting line of his thread: "No answer yet", the tell never said the words were lost).
    const lost = !!opts.mergeCloses && read.some((c) => c.thread === id && !!c.part?.trim());
    const error = `${n} card lines name ${id}: one line per thread${lost ? WORDS_ON_NO_CARD : ''}`;
    errors.push(error);
    unread.push({ thread: id, needs: read.some((c) => c.thread === id && c.state === 'needs'), error });
  }
  let cards = read.filter((c) => times.get(c.thread) === 1);
  if (tail.length > CARD_MAX) {
    errors.push(`a reply holds at most ${CARD_MAX} card lines, not ${tail.length}`);
    cards = [];
  }
  // A whole card line further up, for a thread the last lines do not name: it was meant, and is in the wrong place.
  // A start further up that never closes was meant too: never hidden unsaid.
  const inTail = new Set(tail);
  const named = new Set(read.map((c) => c.thread));
  spans.forEach((s, n) => {
    if (inTail.has(n) || isOpening(n)) return;
    if (!s.closed) { notRead(lines[s.start], unclosedError(lines[s.start]), true); return; }
    const r = parseCardLine(tagOf(s), opts);
    if ('card' in r && !named.has(r.card.thread)) {
      named.add(r.card.thread);
      errors.push(`the card line for ${r.card.thread} is not among the reply's last lines: move it to the end`);
    }
  });
  const card = owner.map((n) => n >= 0);
  const opens = [...new Set(opening.flatMap((o) => (o && 'thread' in o ? [o.thread] : [])))];
  return { text: withoutCards(lines, card), cards, errors, unread, unnamed, tagged: true, ...moved, ...(unclosed.length ? { unclosed } : {}), ...(opens.length ? { opens } : {}), ...(pairs?.faults.length ? { faults: pairs.faults } : {}), ...(opts.carry ? { carry: pairs?.carry ?? opts.carry } : {}), ...(pairs ? { outside: pairs.outside } : {}) };
}

/** Which of these lines are card lines, every line of a tag that runs over several (cardSpans; for a reader that goes line by line too: the Brief). Pure. */
export function cardLinesOf(lines: readonly string[]): boolean[] {
  const card = new Array<boolean>(lines.length).fill(false);
  for (const s of cardSpans(lines)) for (let i = s.start; i <= s.end; i++) card[i] = true;
  return card;
}

/** Whether the reply holds a card line. */
export function hasCardLine(text: string | undefined): boolean {
  return readCardTags(text).tagged;
}

/**
 * The text as the screen shows it: never a card line. While a reply still streams, a last line that
 * is so far the start of one stays out too, and so does a tag that runs over lines and has not
 * closed yet, so no part of the tag flashes up.
 */
export function stripCardTags(text: string, streaming = false): string {
  return streaming ? stripped(text, true) : strippedStored(text);
}

// A stored reply's text as shown, remembered by text: every pass of a chat reads it of every row
// (its turn marker, its kind) and the bubble again (bounded-cache.ts).
const strippedStored = memoByText((text) => stripped(text, false));

function stripped(text: string, streaming: boolean): string {
  text = openingsAlone(text).text;
  // A tag that started and may still close as more comes: nothing from its start line on shows yet.
  if (streaming && text.includes(HEAD)) {
    const lines = text.split('\n');
    const open = cardSpans(lines).find((s) => s.open);
    if (open) text = lines.slice(0, open.start).join('\n');
  }
  const read = readCardTags(text);
  const out = read.tagged ? read.text : text;
  if (!streaming) return out;
  const cut = out.lastIndexOf('\n');
  const last = out.slice(cut + 1);
  // An opening still being written after words on its line: the words show, never a step of the tag.
  const mid = openingStartsAt(last);
  if (mid > 0 && outsideFence(out.split('\n').map(bare)).pop()) return (out.slice(0, cut + 1) + last.slice(0, mid)).replace(/[ \t]+$/u, '');
  // A line indented further than a card line may be (four spaces, a tab) is code: it shows as it comes.
  if (!CARD_LEAD.test(last)) return out;
  const tail = last.trim();
  // A shorter start ("<", "<walnut-") may be any tag of Walnut's: the layers that hold those hold it (turn-end-marker.ts, message-about.ts).
  if (!((tail.length >= OWN_START.length && HEAD.startsWith(tail)) || CARD_START.test(tail))) return out;
  // Inside a code block the line is code: it shows as it comes.
  const outside = outsideFence(out.split('\n').map(bare));
  return outside[outside.length - 1] ? out.slice(0, Math.max(0, cut)) : out;
}

