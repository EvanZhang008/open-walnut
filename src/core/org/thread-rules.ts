/**
 * The one rule every Org node follows to keep its Threads clean, in the words each place says it:
 * the node's prompt (sessions/session-context.ts) and the thread ops (ops/org-threads.ts).
 * THREAD_ONE_PLACE_RULE, a thread's news never also a letter, rides the prompt. The `threads` and
 * `threads-tidy` hints (thread-capture.ts) carry only facts, never these rules.
 * tests/core/org/thread-rules-guard.test.ts fails when one of them loses either.
 * No text puts a thread's line "at the turn's end" (sessions can read
 * that as the end of their reply and write the lines there; tests/lib/internal-lines.test.ts).
 *
 * A node tidies its threads by itself once the reader knows what they say, by a rule of the product
 * and not by a session's memory. An answer with no reaction yet is not acknowledged, so its thread
 * must stay. Walnut enforces the second half:
 * a node's known mark before the reader reacted is refused (threads-model.ts knownThrough), and its close over an answer he has not read (thread-owed.ts).
 */
import { STATUS_QUESTION } from '../../lib/internal-lines.js';
import { CARD_OPEN_FORM, CARD_TAG_FORM } from '../../lib/card-tag.js';

/**
 * When an answer counts as seen, the one wording of every form of the rules: only a message that plainly goes on
 * from it shows it was read. It is the agent's judgement: no code reads the reader's words for it.
 */
export const GOES_ON = 'plainly go on from it (he asks further, or says ok)';

/**
 * The two facts of a card line, in the few words of the reader's page (lib/card-line-words.ts),
 * each with its why; then the sentence SAID_RULE goes before. State and need are separate facts. A done
 * line asks for a read when it says nothing else: a forgotten word costs a press, never an answer nobody sees.
 * A picked option, carried out as picked, needs no read, else the reader acknowledges their own choice. A card must
 * not read finished while the chosen work is still undone. Replies on wip and snoozed lines can hold news too,
 * so they are shown: one rule for every state, reply-said.ts.
 */
export const LINE_FACTS = 'state: wip, snoozed (on others or a time; until="4h" wakes you then) or done; only started or waiting on him is not done: he would think it over. '
  + 'A line\'s words ask him to read; so does done. needs="nothing" asks nothing: a step, his pick carried out, a result he acknowledged; never news (a block, cost, risk, change): he would miss it. No words for "looking into it": WIP says it. ';

/**
 * What a thread's description is: a thread is a task, and its description says what that task is,
 * not only the question it waits on. Said here once, with its reason; the
 * ops' field and the asks for a missing one say it short (thread-label-check.ts).
 */
export const DESCRIPTION_RULE = 'description, as a task\'s: a line on what is to be done or chosen, on which product, and why; a line on what done looks like. He reads it alone weeks later: say what code names are, "you asked" only for his own ask; '
  + 'progress goes in tldr. Rewrite it when the matter changes. ';
/**
 * His chat is chat until a thread takes it (thread-chat-first.ts; once threads_chat_first and
 * threads_explicit_open, thread-explicit-open.ts): a new matter is opened by one call that answers its
 * id, never by a line on an id offered beside his message (none is offered); filing what he says next
 * on an open thread stays the reply's lines, the one use of the hidden tag while chatting; for the
 * rest a call is clearer. It opens with AGENT_OPENS_MARK, the fixed words a prompt from before it lacks
 * (migration-notes.ts).
 */
export const AGENT_OPENS_MARK = 'His messages are chat until a thread takes them;';
export const AGENT_OPENS_TAG_RULE = AGENT_OPENS_MARK + ' a note gives each its number. Decide once per reply if worth tracking. '
  + 'A new matter: thread_create {from: "chat", title, tldr, description} (tldr, one line: where it stands; latest= rewrites it), which answers its id, takes this turn\'s messages; '
  + 'more of an open thread: your lines for it; neither: chat. '
  + DESCRIPTION_RULE + 'One subject is one thread, one thing wanted one Request in it: go on in the open one and widen its title, else he reads it in two places';

/**
 * The whole Threads rules of a node. The block is always loaded and sent on every call, so its
 * size matters. It keeps only what a session must know before it
 * writes and cannot learn from Walnut's answer. What the reader or the store refuses in words that
 * name the fix is said there, not here: one line per block of words, at most 6, at the reply's end, a quote
 * as &quot;, a merge line alone (lib/card-tag.ts readCardTags), a decision's user_kind and options
 * and a merge's user_words, a line naming no thread Walnut gave
 * (reply-card-told.ts LINE_TOLD_TEXTS), a latest line past its width, a thread_create that waits
 * on him without its kind (user-kind.ts). What the note on his message gives (the thread's id,
 * title="...", the merge line) is not said again. tests/core/org/thread-one-tag-size.test.ts caps
 * its size.
 *
 * What is not needed on every turn stays out of the context of a Threads-on task. Each such
 * sentence lives where the session meets it: a line Walnut cannot read comes back by itself
 * (reply-card-stop.ts); when to open a thread, never as a progress feed, is thread_create's own
 * description (ops/org-threads.ts); one place per update, a decision as its needs line, and the proof
 * never only in a letter ride human_inbox_send (ops/human-inbox.ts), which also files a Threads task's
 * info letter as its thread's update; what needs him while he is away, a decision as action_required,
 * is the user-away hint's own words (hints/hint-registry.ts). Kept here: a decision's kind, why
 * and its 1 to 5 options (else every first decision line is refused at the turn's end) and a thread id
 * only Walnut gave (its refusal does not hold the turn).
 */
const HEAD = (where: string): string => `Your Threads (${where}) are the user's requests to you, one per subject; `;
/** Right after the line's facts, in every card form and nowhere else in any Threads rules (SAID_AT). */
const CARD_ID = 'Use only a thread id Walnut gave you. ';
// Its criteria stay: a seen mark marks his answer known and closes a done card, and no check reads it by default.
const CARD_SEEN = `seen="yes" for your last answer there only where his words ${GOES_ON}. `;
/** How a card names people: it is read beside other people and agents, and "he" there could be any of them. */
const CARD_PEOPLE = 'Write to him as "you", others by role. ';
const CARD_REST = CARD_ID + CARD_SEEN
  // Its kind, why and 1 to 5 options are said, not left to the refusal, which comes only after the turn.
  + 'A decision he must make, no state: needs="you" ask="<question>" options="Larch; Oak" (1 to 5, your pick first) kind="<user_kind>" why="<why that kind>". '
  // A decision is one message with options: its words are not said again in ask= or on a card of their own, or one choice is read twice.
  // An update that says to wait and a later decision that says it all again are two messages to read for one choice (ask-beside-reply.ts).
  // The sentence says "all unread" so that the decision replaces the update and leaves out no point still true. It says "that question, no other"
  // because "its matter" or "its Request" makes a session say another question's unread message again.
  // No code reads a question out of the card's words, so the line gives it.
  // One question stands beside another the user has not answered, unless the line says it holds that one. Trial, 50 made-up talks: the same
  // matter in new words said covers="yes" 20 of 20 times, a decision over an unread update 10 of 10, another matter 0 of 20.
  // Told that it "replaces the last one", 19 of 20 put both questions into one with every pair of choices.
  + 'covers="yes": its words hold all unread of that question, no other, and replace one waiting; else both wait. '
  // An answered question is not asked again. Said with its why, never enforced by a refusal. "Never ask again"
  // alone lets a session go ahead on terms nobody agreed to, so changed terms are asked again.
  + 'Ask again what he picked only if terms changed: else his answer looks lost. '
  + 'When he asks to close one or calls it done (it closes): state="done" words="<his words, exactly>". '
  // A decision answered in the chat must not keep asking on its card. Only the session can tell an answer from a question back (asked-answer.ts).
  + 'When he answers its decision in chat: words= too, or it asks on. '
  // A node's own state is not the thread's status: told as one, "answered" would read as acknowledged
  // when nothing was. thread_get's status5 is that status in the words his page shows (thread-status5.ts STATUS5_WORDS).
  + 'Never tell him what you did to a thread; its status only in his page\'s words: they count what he read. '
  + 'Write each line bare. '
  + 'thread_update: split, move or tidy. ';
const EACH_WORDS = `Open each thread's words with ${CARD_OPEN_FORM}, end them with its line (hidden; they draw its card); `;
/**
 * One thing is said once, in the reply, so a card never holds the same answer twice. The words of a
 * thread_update are one more message on the card, not a rewording of the reply. So the rule says where the words go,
 * what a second write does to the reader, and that progress is only its news (never a card retold whole for one new
 * line). It must be in the prompt: a read of the card alone never sees the chat. See docs/reference/threads.md, "Said once".
 *
 * One matter has one card too: two cards on one matter ask twice, and its news is then written on both.
 * So the sentence says one card, that thread_update only takes back the ask the reader's words made void,
 * and that handed work is written by the task that took it.
 *
 * "Progress only news" can be read as leave for each new time and version number, or for writing the whole card anew
 * when another task's message comes. So it names what is worth words, and what is not.
 * Its reason names only what saying a thing twice hides: "and which card needs him" after it makes a long watch
 * session ask for needless decisions (docs/reference/threads.md, "Said once").
 *
 * A done line does not end an undecided ask (undecided.ts), so the sentence names what does.
 * That a reply hides the last one is said once, at its end, for both.
 *
 * thread_update may also write one summary in place of a pile of unread replies (unread-pile.ts),
 * so the two things that call does to words are named together.
 */
export const SAY_ONCE = 'Say a thing once, in a reply, on one card: thread_update only makes 3 or more unread replies one (covers) or ends asks his words void elsewhere (outdated=why, close_why, new ask; not a done line); '
  + 'handed tasks write it. '
  + 'Answers, decisions read alone (what each thing named is, the proof\'s path or URL); words only for a result, answer or decision new to him, by anyone; a step, new time or version: tldr only, as each reply hides the last. ';
/**
 * The reply itself is its thread's card, whole (reply-part.ts writes it), so it is written to be read
 * alone; said one way: each thread's words between its opening line and its line,
 * so lines with nothing between them never share one part by accident; every line carries latest, the
 * card's one line of what is newest (lib/thread-latest.ts), not a summary. A session that writes the
 * older line is read as before.
 */
const CARD_RULES = SAY_ONCE
  + `${EACH_WORDS}every line carries latest, e.g. ${CARD_TAG_FORM.replace('/>', ' latest="..."/>')}. `
  + CARD_PEOPLE + LINE_FACTS + CARD_REST;
/**
 * The line's own word on its reply (reply-said.ts): what the reply is, in the line's facts (LINE_FACTS), and whose wrong answer
 * it fixes, by the number the note on his message gives (thread-capture.ts). No reply names: a replaces names the request, and
 * Walnut takes the node's newest answer there. Said in the card rules just before SAID_AT, only while the contract is in force
 * (session-context.ts withSaid); the server checks every place it names (thread-requests-said.ts validateSaid).
 * An ordinary answer names nothing: REQUEST_RULE says when a line names a Request. `continues` is an older prompt's word, still read.
 */
/** The fixed words of SAID_RULE that a prompt from before it lacks, as AGENT_OPENS_MARK (migration-notes.ts). */
export const SAID_MARK = 'Answers to two of his requests on one card:';
// Each block of a card is filed by its own line: two answers joined into one would stand under neither question.
export const SAID_RULE = SAID_MARK + ' two such blocks, each with its own line. '
  + 'Fixing a wrong answer: replaces="#57". ';
/**
 * Said right after SAID_RULE while threads_request_response is in force (request-response-switch.ts): how a question of his is
 * repeated, and which Request the turn is in (request-place.ts). The line opens "You asked:", so the
 * question stands above its answer, and its Chinese openings are given: "You want:" put into Chinese reads as his own to do.
 * A Request is one matter, and the line speaks of it only for another one, an older one, or a title that no longer fits (a title
 * for each new message splits one matter into many). The title is the agent's own, and code never makes one. same=, follows= and asks= are
 * older prompts' words, still read (request-words-write.ts).
 */
export const REQUEST_RULE = 'Head each question of his with a plain line repeating it, opening "You asked:" or "You asked me to:" (Chinese "\u4f60\u95ee\uff1a", "\u4f60\u8ba9\u6211\u505a\u7684\uff1a"), or it reads as his to do; answers under it. '
  + 'His follow-ups, remarks and next questions stay in the Request going on; your line says nothing of it. Another thing wanted: request="new" title="<what is wanted>" about="<what, why>"; back to an older one: request="#57", and "#57 #61" when they answer his new one (#61) too. It grew: request="#57" title="<wider>" about="...". '
  + 'His language, not his words nor "he": read alone later. Answered in part: wip, latest= what is left, else he takes it as done. ';
/**
 * Said after those while message_reactions is in force (message-reactions-switch.ts): words that only say "received" are one
 * more message to read and acknowledge, for nothing new. The emoji may come first and the answer after it, and a question whose
 * answer is still to come keeps its thread at work: the agent says so on the line, for no code reads his words for it.
 */
export const REACT_RULE = 'When you only take in what he said, no words: he would have to read and acknowledge them. Put react="\ud83d\udc4d" (one emoji) on the line, or write <walnut-card react="\ud83d\udc4d"/> alone: it shows on his message. '
  + 'What he asked gets its answer in words too; till then add owed="yes". ';
/**
 * The sentence of the card rules SAID_RULE goes before: right after the states, once in every form of
 * the rules (tests/core/org/thread-one-tag-size.test.ts).
 */
export const SAID_AT = CARD_ID;
/** The end for a task with Threads on: handing an ask on (one place per update and his inbox while he is away ride human_inbox_send and the user-away hint, a decision as action_required too). */
export const TASK_LAST = 'Hand his ask on with its thread (thread on task_create, task_send, task_start).';
/** The end for Main and a lead: THREADS_MOVE_RULE in fewer words (thread_move carries it whole). */
export const ORG_LAST = 'Hand his ask on with its thread (task_send, org_send, task_start, task_create with thread): '
  + 'it stays yours; the task answers there.';
/** The Threads rules of a node, whole: `where` he reads them, `last` what to do with an ask handed on. */
export const threadsRules = (where: string, last: string): string => `${HEAD(where)}${AGENT_OPENS_TAG_RULE}. ${CARD_RULES}${last}`;

/** A thread's news is said on it alone, never also in a letter. */
export const THREAD_ONE_PLACE_RULE =
  'One place per update, the thread first: a result, answer or update on one of his threads goes to that thread only '
  + `(its line in ${STATUS_QUESTION}; Walnut files your chat reply under his message), whether he is here or away, `
  + 'never also a letter; a decision about it is its needs state (thread_update with user_kind), not a letter: Walnut buzzes his phone when he is away. His inbox is for '
  + 'what needs him and has no thread.';

/**
 * A choice is clicked, never only read: each option a needs thread lists, the recommended one too, has its
 * button, and Acknowledge is only for a thread with no choice to make. Said, never enforced. Not in
 * the always-loaded prompt (its budget, prompt-blocks-guard.test.ts): the thread ops carry it.
 */
export const THREADS_OPTIONS_RULE =
  'A decision carries his answers as options (1 to 5, each a short label and a line of detail, your pick with '
  + 'recommended: true); only a fact he has to type (user_kind user_info) goes without. With his one-card setting on '
  + '(threads_one_card) they are buttons on his card and his click is his answer. '
  + 'When he types instead: words naming an option, or a clear yes ("ok", "K") to your pick, are that option. Anything else (a question, '
  + 'another idea) is answered first; when the matter still waits on him after it, the same reply asks again with choices fitted to his words, else nobody raises it again.';

/**
 * The proof of a result lives where the result is read, so it can be verified there: a summary that
 * only says the proof is in a letter is not enough without the proof itself or a link to that
 * letter. A path in a card, a reply or a letter opens on click, and a letter id
 * renders as a link that opens the letter (web/src/utils/open-anywhere.ts, id-links.ts).
 */
export const proofInPlaceRule = (threads: boolean): string =>
  'The proof of a result (its video, screenshot or link, each by absolute path or URL) goes where he reads the result: in '
  + `${threads ? 'the thread\'s summary and in ' : ''}your chat reply itself, never only in a letter. A path there opens on click (a video plays, `
  + `an image shows). A letter may carry the proof too, never instead. When ${threads ? 'a thread, ' : ''}a reply or a post refers to a letter, `
  + 'write the letter\'s id (lt-...) or [words](letter:lt-...): it renders as a link that opens that letter.';
/** As every keeper of Threads reads it; a Walnut with Threads off as a whole reads it without them (session-context.ts). */
export const PROOF_IN_PLACE_RULE = proofInPlaceRule(true);

/**
 * A thread is global, so handing its work on needs no transfer of ownership
 * (core/org/thread-follow.ts): it lists the task, never moves the thread. Rides the
 * prompt and the thread ops.
 */
export const THREADS_MOVE_RULE =
  'Hand his ask on with its thread (task_send, org_send, task_start or task_create naming thread): it stays on yours, names that '
  + 'task as the one doing it, and the task writes its result there. Walnut moves no thread by itself; thread_move moves one by choice.';

