/**
 * The card line: a session that keeps Threads says where a thread stands in its reply itself
 * so one text serves both as the reply to the user and as the update of the
 * thread. The reply ends with one line of its own per thread,
 *
 *   <walnut-card thread="th-1a2b3c4d5e6f" state="answered"/>
 *
 * and Walnut writes the thread's card from it (core/org/reply-card.ts) in place of asking the status
 * question about that thread. The user never sees the line: every reader of a reply's text drops it
 * (stripCardTags, called by internal-lines.ts stripInternalLines, so the history every client reads,
 * the web chat while it streams, the thread cards, a push and the phone's twin all leave it out;
 * tests/lib/card-tag-readers-guard.test.ts).
 *
 * The line is one only as a line of its own outside a code fence: a quote of it in a sentence or a
 * code block stays text, as the tasks line does (core/org/message-about.ts). A tag may run over
 * several lines (a summary holding a draft, attributes on lines of their own), and
 * such a tag must not be dropped unsaid: cardSpans says which lines one tag holds, the
 * one rule every reader goes through, and a start that never closes is a line that cannot be read.
 * A tag counts as one line: it is read only with at most CARD_TAIL_LINES other lines after it (the
 * tasks line, the agent-ack line); one further up is hidden all the same and named as misplaced.
 * Reading is strict, so a line that is wrong is sent back to the session with one reason
 * (core/org/reply-card-stop.ts) and never half applied. Attributes are name="value"; a quote inside
 * a value is &quot;.
 *
 *   state, needs   wip | snoozed | done and you | nothing, the words he sees: read as the older words here (card-line-words.ts)
 *   until    with snoozed, when the wait ends: "4h", "3d", a date or an ISO time; read and kept, nothing acts on it yet
 *   state    working | waiting | answered | done, as a line of the status question means them, or
 *            needs (he must decide: with ask, options, kind, why); with CardReadOptions `said`
 *            also update: news for him while the work goes on, read as working
 *            with CardTag `update` set, so no reader meets a state it does not know (core/org/reply-said.ts)
 *   title    names an untitled thread (and with `request` the Request of his newest message there, below)
 *   summary  what his card says (the store cuts it)
 *   seen     "yes": he reacted to the answer   merge    this thread joins that open one (alone, or with
 *            state="answered" when the reply answers his question there: the merge goes on in that reply;
 *            with CardReadOptions `mergeRides` also state="needs" with its decision on the thread it joins,
 *            latest and title, and the same line twice is one: card-merge-line.ts)
 *   since    with needs, after his message there: what was done about it (thread_update since_you_wrote)
 *   decision with needs on a thread that asked before: "same" (that decision again) or "new" (another
 *            one: Walnut answers this thread and opens the new decision as its own, reply-card-decision.ts);
 *            or the task's own decision id (ask-...): this line asks that decision, read as "same" by
 *            the store (org/ask-alike.ts: the one door that makes a card the task's ask for certain)
 *   covers   with needs, "yes": the decision's words hold all he has not read of its Request, so he reads it alone
 *   supersedes with needs: the ids of the questions of its card this one replaces (ask-...; ask-...), as thread_update's supersedes
 *   words    his own words, quoted. On a thread whose decision waits, with any state: they answer it (org/answer-said.ts),
 *            decision="<its id>" naming which where several wait. Else with state="done" he asked to close the thread (or said it is done
 *            or no longer wanted) and it closes now; with merge he asked to combine the two. The store
 *            reads them against what he wrote, as thread_update's user_words. A line
 *            carries them, so one way of updating covers both and no call is needed for either.
 *   apart    why this thread his message opened is another subject than the open ones
 *            (org/thread-for-now.ts): it stays its own, and no duplicate check flags it with them
 *   under    the open thread this one is a separate question of (threads_layers): it hangs under that
 *            thread as a row of its card, with its own state (org/thread-under.ts); the store's own
 *            layer rules write it. Read only when the caller says the switch is on (CardReadOptions):
 *            otherwise it is no attribute, refused in the words it was before the switch existed
 *   latest   one short line under the subject: what is newest on it (lib/thread-latest.ts).
 *            Read only when the caller says the switch is on (CardReadOptions `reply`), as `under` is
 *   continues  the request(s) of his this reply is for, by number: "#57", or "#56 #57" (the newest named
 *            is its place, core/org/reply-said.ts). Read only with CardReadOptions `said`
 *   replaces the request whose answer this reply corrects, and the reply it replaces when not the newest
 *            one there: "#57", or "#57 A2"; with answered, done or update only. Read only with `said`
 *   same     the message(s) of his his newest one there asks again, by number: "#57"; "" takes that
 *            grouping off (core/org/same-question.ts). Read only with CardReadOptions `request` (threads_request_response)
 *   follows  the message of his his newest one there goes on from, a new question: "#57"; "" takes it off. Read only with `request`
 *   request  the Request its title= and about= (one line of what and why) are for: "new", the one of his newest message
 *            there; "#57", the one that message of his is in (core/org/request-titles.ts); with neither it is read as continues.
 *            Without it title= is the thread's.
 *            Read only with `request`
 *   react    one emoji for his message, in place of words that only say it was received (card-react.ts); a line may hold it alone, with no thread
 *   owed     "yes": what he asked there still waits for its answer in words: the line takes none from elsewhere in the turn, and with react not those above it either
 *   asks     an older prompt's title for it: counts while that Request has none. Its `title` is the thread's. Read only with `request`
 * With CardReadOptions `reply` the reply itself is the card: a line is read
 * wherever it stands (no tail rule), and each line carries its part of the reply (CardTag `part`): the
 * text between the line before it (or the reply's start) and it, so a reply for several threads puts
 * each line under its own part; lines with nothing between them share the part above the first of them.
 * The store's own field names are the same attributes (CARD_ALIASES: its refusals name them).
 *
 * The opening line (threads_card_stream): one tag at the start defines which thread the text
 * is in, so the thread page can stream it. It is `<walnut-card open="th-..."/>`, a card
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
import { emptyCarry, openingOf, cardPairs, carryActive, tagText, withHad, withoutEmptyOpenings } from './card-pairs.js';
import { openingStartsAt, openingsAlone } from './card-open-inline.js';
import { fewWords, LINE_STATES, olderState, settledKind, strayKind, type LeftPart, type LineFacts, type PartKind } from './card-line-words.js';
import { choicesRead } from './card-question.js';
import { CONTINUES_MAX, requestAlone, requestPlaces, requestTitled, saidPlaces } from './card-said-places.js';
import { addTailLines, mergeLine, namedTwice, onePerThread, setParts, type LineRead, type TailLine } from './card-merge-line.js';
import { isOneEmoji, reactError, reactsOf, type CardReact } from './card-react.js';
import type { CardRead, CardReadOptions, CardTag, CardUnread } from './card-tag-types.js';

export type { CardFault, CardRead, CardReadOptions, CardTag, CardUnread } from './card-tag-types.js';
export { CONTINUES_MAX };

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
/** A wait's end as a line writes it, the forms the store reads (threads-model.ts parseSnoozeUntil): "4h", a date, an ISO time. */
const UNTIL = /^(?:\d+(?:\.\d+)?\s*[mhd]|\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}\S*)?)$/i;
const ATTRIBUTES = ['thread', 'state', 'needs', 'until', 'title', 'summary', 'merge', 'seen', 'ask', 'options', 'kind', 'why', 'since', 'decision', 'covers', 'supersedes', 'words', 'apart', 'under', 'latest', 'continues', 'replaces', 'same', 'follows', 'asks', 'request', 'about', 'react', 'owed'] as const;
type Attribute = (typeof ATTRIBUTES)[number];
/** Every attribute a card line may carry (guards that need a case per kind read them: tests/e2e/thread-closed-lines.test.ts, reply-answer-once-guard.test.ts). */
export const CARD_ATTRIBUTES: readonly Attribute[] = ATTRIBUTES;
/** The attributes a switch must be on for (CardReadOptions): without it each is no attribute, refused as before the switch existed. */
const SWITCHED: Readonly<Partial<Record<Attribute, keyof CardReadOptions>>> = { under: 'under', latest: 'reply', continues: 'said', replaces: 'said', same: 'request', follows: 'request', asks: 'request', request: 'request', about: 'request' };
/**
 * How a page reads lines only to hide or show them (no write follows: the web's hidden lines): every
 * attribute a switch may allow, so a line the server reads is never shown as raw text.
 * A server reader asks the switches instead (core/org/card-read-now.ts cardReadNow).
 */
export const CARD_SHOW_READ: Readonly<CardReadOptions> = { under: true, said: true, request: true, underApart: true, mergeCloses: true, mergeRides: true };
/**
 * The thread_update fields a decision line stands for, by the op's own name: the store's refusals
 * name these (2026-11-25, a live session told "Pass since_you_wrote" wrote since_you_wrote="..." in
 * its line, and the whole line was dropped), so each reads as the line's attribute.
 */
export const CARD_ALIASES: Readonly<Record<string, Attribute>> = { since_you_wrote: 'since', user_kind: 'kind', user_kind_why: 'why', user_words: 'words' };
/** What only a decision carries. */
const NEEDS_ONLY: readonly Attribute[] = ['ask', 'options', 'kind', 'why', 'since', 'decision', 'covers', 'supersedes'];
/** What makes a line a decision in the words he sees: a question, or choices. */
const ASKS: readonly Attribute[] = ['ask', 'options'];
export const CARD_DECISIONS = ['same', 'new'] as const;
/** A task's decision id as a line's decision names it (core/ask-decision.ts isDecisionId). */
const DECISION_ID = /^ask-[a-z0-9]{4,12}$/i;
/** The id of any decision that waits on a card, the card's own (ak-...) too, as a refusal names it (core/org/asked-answer.ts whichDecision). */
const WAITING_ID = /^(?:ask|ak)-[a-z0-9]{4,12}$/i;


/** The line as a session is told to write it, in the words he sees (card-line-words.ts). */
export function cardTagLine(thread: string, state: CardState = 'answered'): string {
  return `${HEAD} thread="${thread}" ${fewWords(state)}/>`;
}

/** The line's form with no thread named, for a rule or a reason. */
export const CARD_TAG_FORM = `${HEAD} thread="th-..." state="done"/>`;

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
const ASKS_HIM = /\s(?:state="needs"|ask=")/u;

/** What a line that was not read still says: the thread it names and whether it asked him to decide, or null. Pure. */
function unreadOf(raw: string, error: string): CardUnread | null {
  const thread = NAMED_THREAD.exec(raw)?.[1];
  return thread ? { thread, needs: ASKS_HIM.test(raw), error } : null;
}

/** One card line as the ordinary lines it stands for (a decision merge line is two: card-merge-line.ts), or why it is none. Pure. */
function parseCardLine(raw: string, opts: CardReadOptions = {}): LineRead {
  const known = ATTRIBUTES.filter((a) => { const on = SWITCHED[a]; return !on || !!opts[on]; });
  const line = raw.trim();
  if (!line.endsWith('/>')) return { error: `a card line is one self-closing tag, written ${CARD_TAG_FORM}` };
  const body = line.slice(HEAD.length, -2);
  const got = new Map<Attribute, string>();
  // What it got wrong beside a thread and a state that can be read: left out and told once, each of its kind (card-line-words.ts).
  const left: LeftPart[] = [], wrong = (kind: PartKind, why: string): void => { left.push({ kind, why }); };
  let at = 0;
  for (;;) {
    ATTRIBUTE.lastIndex = at;
    const m = ATTRIBUTE.exec(body);
    if (!m) break;
    const name = (CARD_ALIASES[m[1]] ?? m[1]) as Attribute;
    at = ATTRIBUTE.lastIndex;
    const value = name === 'summary' ? keptLines(m[2]) : oneLine(m[2]);
    if (!known.includes(name)) wrong(strayKind(m[1]), `"${m[1]}" is no attribute of a card line (${known.join(', ')})`);
    else if (!got.has(name)) got.set(name, value);
    // Two threads: which card it means cannot be known. Two states: never done by a guess.
    else if (name === 'thread' && got.get(name) !== value) return { error: `a card line names one thread, not "${got.get(name)}" and "${value}"` };
    else if (name === 'state' && got.get(name) !== value) { wrong('state', `a card line names state once, not "${got.get(name)}" and "${value}": read as wip`); got.set(name, 'wip'); }
    else if (got.get(name) !== value) wrong('twice', `a card line names ${name} once: the first one is read`);
  }
  const rest = body.slice(at).trim();
  if (rest) return { error: `the card line could not be read from "${rest.replace(/\s+/gu, ' ').slice(0, 40)}": each attribute is name="value", and a quote inside a value is &quot;` };
  // The emoji for his message is read beside the line (card-react.ts), never as a word of it.
  const react = got.get('react')?.trim();
  if (react !== undefined && !isOneEmoji(react)) return { error: `${got.get('thread') ?? 'a card line'}: ${reactError(react)}` };
  const owed = got.get('owed')?.trim() === 'yes';
  got.delete('react');
  got.delete('owed');
  // Its state in the words he sees, or in the older ones: every rule below reads the older (card-line-words.ts).
  const facts = (): LineFacts => ({ state: got.get('state') ?? '', needs: got.get('needs'), asks: ASKS.some((x) => got.has(x)), ends: got.has('words') });
  let older = olderState(facts(), !!opts.said);
  // A needs= of another word, or "nothing" on a question, says nothing: its state and its question do. "you" with neither asks him nothing that can be shown.
  if ('error' in older && got.get('needs') !== 'you') { wrong('needsWord', older.error); got.delete('needs'); older = olderState(facts(), !!opts.said); }
  // A line with a question or choices for him is a decision whatever else it says: dropped, he would never see them. With no question it holds (stateLine).
  const asks = ASKS.filter((a) => got.has(a));
  if (asks.length && ('error' in older || older.state !== 'needs')) { wrong('asDecision', `${asks.join(' and ')} go${asks.length > 1 ? '' : 'es'} with needs="you": read as a decision`); older = { state: 'needs' }; }
  if ('error' in older) return { error: `${got.get('thread') ?? 'a card line'}: ${older.error}` };
  const nothing = got.get('needs') === 'nothing' && (older.state === 'working' || older.state === 'waiting');
  got.delete('needs');
  const until = got.get('until');
  const badUntil = until === undefined ? undefined : older.state === 'needs' || !['snoozed', 'waiting'].includes(got.get('state') ?? '') ? 'until (when the wait ends) goes with state="snoozed" only'
    : UNTIL.test(until) ? undefined : `until is a duration ("4h", "3d"), a date or an ISO time, not "${until}"`;
  if (badUntil) { wrong('until', badUntil); got.delete('until'); }
  const aside = older.state === SAID_STATE && got.get('state')?.trim().toLowerCase() === 'snoozed';
  if (older.state) got.set('state', older.state);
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
    const bad = !THREAD_ID.test(merge) || merge === thread ? `merge names another open thread (th-...), not "${merge}"` : undefined;
    // With no state beside it the line says nothing else.
    if (bad && !got.get('state')) return { told: true, error: `${thread}: ${bad}` };
    if (!bad) return withLeft(thread, mergeLine(thread, merge, got, opts, NEEDS_ONLY, (id, ends) => stateLine(id, ends as Map<Attribute, string>, opts)), left);
    wrong('merge', `${bad}: nothing was merged`);
    got.delete('merge');
  }
  const read = stateLine(thread, got, opts);
  // A matter whose answer is still owed goes on, whatever state its line gives. A decision's words are what he decides by: they are never a receipt's.
  const owes = owed && 'card' in read && read.card.state !== 'needs' ? { ...(read.card.state === 'waiting' ? {} : { state: 'working' as const }), owed: true as const } : undefined, emoji = react !== undefined ? { emoji: true as const } : undefined;
  return withLeft(thread, 'card' in read ? { cards: [aside || nothing || owes || emoji ? { ...read.card, ...(aside ? { aside } : {}), ...(nothing ? { nothing } : {}), ...owes, ...emoji } : read.card], left: read.left } : read, left);
}

/** `r` with what its line got wrong (`left`, and its own), each naming the thread. Pure. */
function withLeft(thread: string, r: LineRead, left: readonly LeftPart[]): LineRead {
  if ('error' in r) return r;
  const decision = r.cards.some((c) => c.state === 'needs');
  const { left: own = [], ...rest } = r, all = [...left, ...own].map((x) => ({ kind: settledKind(x.kind, decision), why: `${thread}: ${x.why}` }));
  return { ...rest, ...(all.length ? { left: all } : {}) };
}

/** What stands between the ids of a list. */
const LIST_GAP = /[;,\s]+/u;
/** A line with no merge, its attributes read (parseCardLine): its state, what goes with it, and what it got wrong (`left`), read without. Pure. */
function stateLine(thread: string, got: Map<Attribute, string>, opts: CardReadOptions): { card: CardTag; left: LeftPart[] } | { error: string } {
  const left: LeftPart[] = [], without = (kind: PartKind, why: string, ...names: Attribute[]): void => { left.push({ kind, why }); for (const n of names) got.delete(n); };
  let said = got.get('state') ?? '';
  const states: readonly string[] = opts.said ? [...CARD_STATES, SAID_STATE] : CARD_STATES;
  // One whose state cannot be read goes on: never done by a guess.
  if (!states.includes(said)) { left.push({ kind: 'state', why: `state is ${LINE_STATES.join(', ')}, not "${said}": read as wip` }); said = opts.said ? SAID_STATE : 'working'; }
  // state="update" is working to every rule below and to every reader; only `update` keeps the word.
  const update = said === SAID_STATE;
  const state = update ? 'working' : said;
  for (const n of ['seen', 'covers'] as const) if (got.has(n) && got.get(n) !== 'yes') without('yesOnly', `${n} is "yes" or left out`, n);
  const needs = state === 'needs';
  // Beside words= a decision's id says which one his words answer.
  const names = !!got.get('words') && WAITING_ID.test(got.get('decision') ?? '');
  const stray = NEEDS_ONLY.filter((a) => got.has(a) && !(names && a === 'decision'));
  if (!needs && stray.length) without('needsOnly', `${stray.join(', ')} go with needs="you" only`, ...stray);
  // Ids that name no question replace none: both go on waiting, and the agent is told.
  if (got.get('supersedes')?.split(LIST_GAP).some((x) => x && !WAITING_ID.test(x))) without('decisionId', `supersedes names the ids of the questions this one replaces (ask-...; ask-...), not "${got.get('supersedes')}"`, 'supersedes');
  const supersedes = got.get('supersedes')?.split(LIST_GAP).filter(Boolean);
  const seen = got.get('seen'), covers = got.get('covers');
  // Its words stand above the line, said once: with no ask= of its own its question is its one line of what is newest (card-question.ts).
  const asked = got.get('ask') || (needs ? got.get('latest') || got.get('title') : undefined);
  if (needs && !asked) return { error: `${thread}: a decision takes latest="what he decides, in one line"` };
  if (got.has('decision') && !names && !DECISION_ID.test(got.get('decision')!) && !(CARD_DECISIONS as readonly string[]).includes(got.get('decision')!)) without('decisionId', `decision is "same", "new" or the task's decision id (ask-...), not "${got.get('decision')}"`, 'decision');
  const decision = got.get('decision');
  const decisionId = !names && decision !== undefined && DECISION_ID.test(decision) ? decision : undefined;
  const under = got.get('under');
  if (under !== undefined && (!THREAD_ID.test(under) || under === thread)) without('under', `under names another open thread (th-...), not "${under}"`, 'under');
  // threads_followup_joins: under with apart is a separate piece of work under that thread (its why); else one or the other.
  if (got.has('under') && got.has('apart') && !opts.underApart) without('under', 'under (a separate question of that thread) or apart (another matter), not both: apart is read', 'under');
  const options = choicesRead(got.get('options') ?? '');
  // request="#57" is continues="#57" in the word agents are told now, and is read as that; a title beside it is for that Request.
  const forIt = opts.request && opts.said && !['continues', 'replaces'].some((name) => got.has(name as Attribute)) ? requestAlone(got.get('request')) : undefined;
  // A place that is no Request's cannot be put right afterwards: the line holds the turn.
  const places = saidPlaces(thread, said, forIt ?? got.get('continues'), got.get('replaces'), forIt === undefined ? 'continues' : 'request');
  if ('error' in places) return places;
  const request = requestPlaces(got.get('same'), got.get('follows'), got.get('asks'));
  const alone = forIt !== undefined && !got.has('title') && !got.has('about');
  const titled = opts.request && !alone ? requestTitled({ request: got.get('request'), title: got.get('title'), about: got.get('about') }) : {};
  const card: CardTag = { thread, state: state as CardState, ...(update ? { update: true as const } : {}), ...places.card, ...(forIt === undefined ? {} : { viaRequest: true as const }), ...request, ...titled };
  // Each of the three may name him by a message's id.
  const byId = { ...places.card.byId, ...request.byId, ...titled.byId };
  if (Object.keys(byId).length) card.byId = byId;
  for (const name of ['title', 'summary', 'ask', 'kind', 'why', 'since', 'words', 'apart', 'under', 'latest', 'until'] as const) {
    // A Request's title is not the thread's, but for a thread the line opens (apart): an untitled one takes it where it is written (threadTitleOf).
    if (name === 'title' && titled.request !== undefined && !got.has('apart')) continue;
    const v = name === 'ask' ? asked : got.get(name);
    if (v) card[name] = v;
  }
  if (decisionId) { card.decision = 'same'; card.decisionId = decisionId; } else if (names) card.answersId = decision; else if (decision) card.decision = decision as CardTag['decision'];
  if (seen) card.seen = true;
  if (covers) card.covers = true;
  if (needs && !got.get('ask')) card.noAsk = true;
  if (supersedes?.length) card.supersedes = supersedes;
  if (options.length) card.options = options;
  return { card, left };
}

/**
 * One card tag in a reply's lines: from its start line to its end line. `closed` false: no end within
 * CARD_SPAN_MAX lines, before another tag starts or a code fence; then the start line alone is the
 * tag (`end` is `start`), a line that cannot be read. `open`: no end yet, and the text ended within
 * CARD_SPAN_MAX lines of the start, so more of a reply that still streams may close it.
 */
/** `line`: where the tag itself starts, for an end line whose own opening stands right above it (card-pairs.ts withoutEmptyOpenings). */
export interface CardSpan { start: number; end: number; closed: boolean; open: boolean; line?: number }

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
 * other lines after each, a tag counting as one). A thread named twice (a plain merge line beside one
 * plain state line of its thread is not: card-merge-line.ts slotsAmong; of two plain state lines one
 * is read: plainLineRead), more than CARD_MAX lines, a
 * line that cannot be read or one further up gives a reason and no card for it. `text` holds no card
 * line, wherever it stood: a line that showed until more of the reply came would flash up while it
 * streams. Pure.
 */
/** The end of a read error whose line's words went on no card: told for every message of the turn, not only the last (core/org/reply-card.ts). */
export const WORDS_ON_NO_CARD = '; the words above them went on no card: give them again above one line';

export function readCardTags(text: string | undefined, opts: CardReadOptions = {}): CardRead {
  // An opening written inline goes on a line of its own first: the one rule (card-open-inline.ts).
  const alone = openingsAlone(text ?? '');
  const src = alone.text;
  const moved = alone.inline.length ? { inline: alone.inline } : {};
  const lines = src.split('\n');
  const written = src.includes(HEAD) ? cardSpans(lines) : [];
  const tagOf = (s: CardSpan) => tagText(lines, s);
  // A line that is only an emoji for his message is no card line: the rest is read as if it were not there (card-react.ts).
  const { reacts, alone: only } = reactsOf(written, tagOf);
  if (only.length) {
    const mask = new Array<boolean>(lines.length).fill(false);
    for (const s of only) mask.fill(true, s.start, s.end + 1);
    return { ...readCardTags(withoutCards(lines, mask), opts), tagged: true, ...moved, reacts };
  }
  const withReacts = reacts.length ? { reacts } : {};
  const spans = withoutEmptyOpenings(lines, written);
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
  // Every line counts wherever it stands; else only the reply's last lines do.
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
  const read: TailLine[] = [];
  const unclosed: string[] = [];
  const told: string[] = [];
  const notRead = (raw: string, error: string, open = false, soft = false) => {
    errors.push(error);
    if (soft) told.push(error);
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
    const one = parseCardLine(raw, opts);
    // The live card refuses a line with a wrong part whole, as the phone's port does (CardReadOptions wholeLine).
    const r = opts.wholeLine && !('error' in one) && one.left?.length ? { error: one.left[0]!.why } : one;
    if ('error' in r) { if (r.unnamed !== undefined) unnamed.push(r.unnamed); else notRead(raw, r.error, false, r.told); continue; }
    // A decision merge line is two lines, one unit; the same line again is one (card-merge-line.ts).
    addTailLines(read, r, n);
  }
  const kept = onePerThread(read);
  // A merge line's claim on its target's open words holds only when the line is read as a card (card-pairs.ts noClaim).
  const asCard = new Set(tail.length > CARD_MAX ? [] : read.flatMap((e) => (kept(e) ? e.at : [])));
  const here = opts.carry?.msg ?? 0;
  // Read again without them, until no such claim is left: a second merge line may claim once the first does not.
  const noClaim = new Set<number>();
  for (let more = (p: typeof pairs) => (p?.carry.claims ?? []).filter((x) => x.msg === here && !asCard.has(x.span) && !noClaim.has(x.span)), left = more(pairs); pairs && left.length; left = more(pairs)) {
    for (const x of left) noClaim.add(x.span);
    pairs = pairsOf(noClaim);
  }
  const parts = pairs ? pairs.parts : opts.reply ? partsOf(lines, spans) : null;
  // No opening: which spans have words of their own above them (the chat's test, card-chat-pieces.ts), so a plain slot reads by them.
  const shared = parts ? setParts(read, parts, !pairs && opts.reply ? partRanges(lines, spans).map((r) => r.own) : undefined) : [];
  const twice = namedTwice(read, opts.mergeCloses ? WORDS_ON_NO_CARD : '');
  errors.push(...twice.errors);
  told.push(...twice.errors);
  unread.push(...twice.unread);
  // Asked again with the parts set: a plain slot reads its first line with words (card-merge-line.ts plainLineRead).
  const keptNow = onePerThread(read);
  let cards = read.filter(keptNow).map((e) => e.card);
  // What a line read said that is not written (card-merge-line.ts): told once after the turn.
  let left = [...new Map(read.filter(keptNow).flatMap((e) => (e.left ?? []).map((x) => [x.why, { thread: e.card.thread, error: x.why, part: x.kind }] as const))).values()];
  let notes = [...new Map(read.filter(keptNow).flatMap((e) => e.notes.map((note) => [note, { thread: e.card.thread, error: note }] as const))).values()];
  if (tail.length > CARD_MAX) {
    errors.push(`a reply holds at most ${CARD_MAX} card lines, not ${tail.length}`);
    cards = [];
    notes = [];
    left = [];
  }
  // A whole card line further up, for a thread the last lines do not name: it was meant, and is in the wrong place.
  // A start further up that never closes was meant too: never hidden unsaid.
  const inTail = new Set(tail);
  const named = new Set(read.map((e) => e.card.thread));
  spans.forEach((s, n) => {
    if (inTail.has(n) || isOpening(n)) return;
    if (!s.closed) { notRead(lines[s.start], unclosedError(lines[s.start]), true); return; }
    const r = parseCardLine(tagOf(s), opts);
    for (const c of 'cards' in r ? r.cards : []) {
      if (named.has(c.thread)) continue;
      named.add(c.thread);
      errors.push(`the card line for ${c.thread} is not among the reply's last lines: move it to the end`);
    }
  });
  const card = owner.map((n) => n >= 0);
  // Every opening as written: a reader of stored lines, their words left out, sees a full pair with nothing in it.
  const opens = [...new Set(written.map((s) => (s.closed ? openingOf(tagText(lines, s)) : null)).flatMap((o) => (o && 'thread' in o ? [o.thread] : [])))];
  return { text: withoutCards(lines, card), cards, errors, unread, unnamed, tagged: true, ...moved, ...withReacts, ...(shared.length ? { shared } : {}), ...(told.length ? { told } : {}), ...(left.length ? { left } : {}), ...(unclosed.length ? { unclosed } : {}), ...(opens.length ? { opens } : {}), ...(pairs?.faults.length ? { faults: pairs.faults } : {}), ...(notes.length ? { notes } : {}), ...(opts.carry ? { carry: pairs?.carry ?? withHad(opts.carry, lines, spans) } : {}), ...(pairs ? { outside: pairs.outside } : {}) };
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

/** The emoji a reply puts on his messages (card-react.ts), in order: no switch's attribute, so it asks for no options. */
export function reactsIn(text: string): readonly CardReact[] {
  return text.includes('react="') ? readCardTags(text).reacts ?? [] : [];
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

/**
 * Whether a line starts as a card tag, whatever follows the tag's name (words after its close too, a ">" alone, an
 * attribute the parser does not know): the line split hides such a line whole, so a drawer of hidden lines takes it
 * for one (src/lib/card-lines-out.ts). At most three spaces in, as every card line. Pure.
 */
export function startsAsCardLine(line: string): boolean {
  const l = bare(line);
  return CARD_LEAD.test(l) && CARD_START.test(l.trimStart());
}

/** The attribute and thread-naming patterns themselves, for a reader of a line still written (card-held-line.ts): one rule, not a copy. */
export { ATTRIBUTE as CARD_ATTRIBUTE, NAMED_THREAD as CARD_NAMED_THREAD };

/**
 * The cards whose words are still open where `messages` of one turn (oldest first) end: opened, and no line of theirs came yet. One opened
 * again after its line is open too, where that opening is the last card line written. Undefined: none was opened. Pure.
 */
export function cardsLeftOpen(messages: readonly string[]): string[] | undefined {
  const carry = messages.reduce((c, m) => readCardTags(m, { reply: true, ...CARD_SHOW_READ, carry: c }).carry ?? c, emptyCarry());
  const lines = openingsAlone(messages.filter((m) => m.includes(HEAD)).at(-1) ?? '').text.split('\n'), last = cardSpans(lines).at(-1), again = last?.closed ? openingOf(tagText(lines, last)) : null;
  const open = carry.segs.filter((x) => !x.taken).map((x) => x.thread);
  return carry.segs.length ? [...new Set([...open, ...(again && 'thread' in again ? [again.thread] : [])])] : undefined;
}
