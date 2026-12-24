/**
 * The one rule every Org node follows to keep its Threads clean, in the words each place says it:
 * the node's prompt (sessions/session-context.ts THREADS_LINE) and the thread ops
 * (ops/org-threads.ts). THREADS_OPEN_RULE, when a node opens a thread itself, and
 * THREAD_ONE_PLACE_RULE, a thread's news never also a letter, ride the prompt. The `threads` and
 * `threads-tidy` hints (thread-capture.ts) carry only facts, never these rules (2026-11-06).
 * tests/core/org/thread-rules-guard.test.ts fails when one of them loses either.
 * A thread's line goes in THREAD_LINE_CHANNEL, never "at the turn's end" (2026-11-24: sessions read
 * that as the end of their reply and wrote the lines there; tests/lib/internal-lines.test.ts).
 *
 * 2026-11-01, the user: "you should proactively clean the thread, make a decision if the user
 * already knows"; "make sure this is a Walnut feature, not just your memory"; then, after a node
 * closed a thread right after answering it: "I had not replied, had not said continue ... so
 * clearly I had not acknowledged it ... you cannot remove it". Walnut enforces the second half:
 * a node's known mark or close before he reacted is refused (threads-model.ts checkReacted).
 */
import { STATUS_QUESTION, THREAD_LINE_CHANNEL } from '../../lib/internal-lines.js';
import { CARD_OPEN_FORM, CARD_TAG_FORM } from '../../lib/card-tag.js';
import { APART_ASKS, JOIN_ASKS, UNDER_ASKS } from './thread-asks.js';

/**
 * With threads_kept_by_walnut on (threads-kept.ts; 2026-11-22, the user, on a VP that wrote a thread
 * before each reply: "every thread is being updated, every question has to do this ... that's
 * unbelievable, and very wasteful"): the node answers in the chat, and the status question after
 * its turn keeps its threads (sessions/status-threads.ts). This replaces the rules above that ask
 * for a write each turn (the summary, its state, the known mark); what a line cannot do stays a call.
 */
/**
 * When an answer counts as seen, the one wording of every form of the rules (2026-12-23, the user: "when I am plainly
 * asking on from it, I know it; in every other case I should not"). It is the agent's judgement: no code reads his words for it.
 */
export const GOES_ON = 'plainly go on from it (he asks further, or says ok)';
const KEPT_LEGACY = ', in place of the earlier rules that had you write each thread\'s summary, state and '
  + 'known mark with thread_update every turn (those no longer apply)';
const KEPT_BODY = ': answer him in the chat first and write no thread for each '
  + `message. Your line for each open thread goes in ${THREAD_LINE_CHANNEL}. It gives its state (working: you are on it `
  + 'now; waiting: a team or something outside has it; answered: the result he asked for is in; done: finished) and where it '
  + 'stands for him, latest first, with the proof\'s path or URL if any. Walnut writes that as its state and '
  + 'the summary on his card, gives an untitled thread the title you name, and marks your answer known only where you say his '
  + `words ${GOES_ON}; otherwise he has not seen it. His `
  + 'Threads view shows a thread only when it needs him or its result is in. Call thread_update yourself only for what a line '
  + 'cannot do: a decision he must make (needs, with its options, user_kind and user_kind_why), a close he asked for in his own '
  + 'words (close with user_words quoting him), and a merge (merge_into), split or move. When Walnut could not ask you (a '
  + '"threads to tidy" note, or a held turn end, names threads), write what it names with thread_update.';
export const THREADS_KEPT_RULE = 'Walnut keeps your Threads from your chat' + KEPT_LEGACY + KEPT_BODY;
/** The same with threads_one_matter on: the sentence about rules no longer in force goes (the block may not grow). */
export const THREADS_KEPT_RULE_ONE = 'Walnut keeps your Threads from your chat' + KEPT_BODY;

/**
 * The two facts of a card line, in the words of his page (lib/card-line-words.ts; 2026-12-24, the user: the few words),
 * each with its why; then the sentence SAID_RULE goes before. Before, six states each said both facts at once. A done
 * line asks him to read when it says nothing else: a forgotten word costs him a press, never an answer he does not see.
 * 2026-12-23: what he picked, carried out, came back as a card to read, so he acknowledged his own choice. 2026-12-24:
 * a card read finished for six days while what he had chosen was done by nobody.
 */
export const LINE_FACTS = 'state: where it stands: wip, snoozed (on others or a time) or done; only started or waiting on him is not done: he would think it over. '
  + 'A done line asks him to read, so no answer goes unseen; needs="nothing" on it only for what he knows: what he picked, done as he picked, or a result he acknowledged. '
  + 'Plain wip or snoozed counts as handled once written, he never sees it: a result there says needs="you". ';
/**
 * The same with threads_reply_tag on too (reply-card-switch.ts; 2026-11-25, the user, translated: "in
 * what it returns, it adds this tag. Then it is both its reply to me and its reply to the thread"):
 * the thread's line is one hidden line at the end of the chat reply (lib/card-tag.ts), which Walnut
 * takes off every screen and writes to the card (reply-card.ts); the status question asks only about
 * the threads no line named. This is the one form of a thread's line a reply may hold, and only this
 * rule and the `threads` hint ask for it (tests/lib/internal-lines.test.ts): a free list of threads
 * in a reply is still what no text asks for.
 * 2026-11-25, a live session: after a thread_split it told him in the chat "I moved your compost
 * question into its own thread". What a session did to a thread is on his cards, so the rule keeps
 * it out of the reply. A held turn end asks such a session for card lines only
 * (reply-card-stop.ts), so the rule's last sentence names the tidy note alone.
 */
const TAG_LEGACY = ', in place of the earlier rules that had you write each thread\'s '
  + 'summary, state and known mark with thread_update every turn, or give its line only when asked (those no longer apply)';
const TAG_FORM = ': '
  + `answer him in the chat, and end that reply with one hidden line of its own for each thread it speaks for, ${CARD_TAG_FORM} `
  + '(' + LINE_FACTS.trim() + '). ';
const TAG_ID = 'The thread id is one Walnut gave you (the note on his message, thread_create, thread_list): with none '
  + 'at hand, write no line, never a made-up id. Walnut takes the line off before he reads the reply and writes the thread\'s card from it: one line per '
  + 'thread, at most 6, after your words. ';
const TAG_BODY = 'Your reply holds no other list of threads and no word of what you did to one (its '
  + 'line, a split, a merge, a mark) unless he asks: his cards show it. The line may add '
  + 'summary="where it stands for him, latest first, with the proof\'s path or URL" (240 characters; '
  + 'longer with thread_update), title="..." for an untitled thread, and seen="yes" for your last answer there only where his words '
  + `${GOES_ON}. thread="th-..." `
  + 'merge="th-..." alone joins a thread to that open one (words="his words" too when he asked to combine them). When he '
  + 'asks you to close a thread or says it is done or no longer wanted, its line is state="done" words="his words, exactly". '
  + 'A decision he must make is needs="you" ask="what he decides" '
  + 'summary="..." options="Larch; Oak" (1 to 5, your pick '
  + 'first) kind="<its user_kind>" why="<what makes it that kind>". A quote '
  + 'inside a value is &quot;. A card line shown as an example goes in backticks or a code block. A line Walnut cannot '
  + 'read comes back to you before the turn ends. ';
const TAG_WHERE = 'Where these rules name a thread\'s line, this is it; ';
const TAG_REST = `${STATUS_QUESTION} asks only about the open threads you gave none. His Threads view shows a `
  + 'thread only when it needs him or its result is in. Call thread_update yourself only for what the line cannot do: a split '
  + 'or a move. When Walnut could not ask you (a "threads to tidy" note names threads), write what it names with thread_update.';
export const THREADS_TAG_RULE = 'Walnut keeps your Threads from your chat reply itself' + TAG_LEGACY + TAG_FORM + TAG_ID + TAG_BODY + TAG_WHERE + TAG_REST;

/**
 * One matter, one card (experiment threads_one_matter; 2026-11-30, the user, the third time that day:
 * his follow-ups on one subject each opened a card, and he wants the session he talks to, not a side
 * check, to keep them on one): ONE generic rule and one short example, in place of the rule that
 * each question is its own thread until answered. The example is the shape of his own day, in other
 * words: a practice question, a side topic it brought to mind, a third topic loosely linked with
 * several questions on it, and an objection to the answer just given. `join`: how the reply joins
 * (its merge line, or the op). `under` (threads_layers): how a separate question of the thread hangs
 * under it; given, the rule names the third way in one clause and one example of his pruning story
 * (thread-asks.ts), every other word as it was (tests/core/org/thread-layers-prompt.test.ts pins the
 * joining sentence byte for byte, on and off). `onlyWork` (threads_followup_joins): the clause says
 * only a separate piece of work goes under, his follow-ups joining.
 */
export const oneMatterRule = (join: string, apart = '', under = '', onlyWork = false): string =>
  // 2026-12-11 (the user: "do not put what is not needed into the context"): the pruning example left
  // the always-loaded rule; the Stop hold that fires on a reply that judged nothing (reply-card-stop.ts)
  // and the turn end's judge (thread-audit-rules.ts) still give it, with the same three classes.
  `In the reply that answers him, judge where his message belongs: an ask that serves an open thread's work (${JOIN_ASKS}) joins it (${join}); `
  + (under ? (onlyWork ? `only ${UNDER_ASKS} goes under it (${under}); ` : `a separate question of it (${UNDER_ASKS}) goes under it (${under}); `) : '')
  + `a tangent he is only curious about (${APART_ASKS}) is its own thread${apart}, with his next asks on it; `
  + 'time decides nothing; never join a thread waiting on his decision';
/** How his messages are filed, said once at the head of the rules with threads_one_matter on (`where` he reads them). */
export const oneMatterHead = (where: string): string =>
  `Your Threads (${where}) are the user's own requests to you, one thread per subject: Walnut files each message of his, says `
  + 'in it which thread it went to, and puts your chat reply under it. ';
/** With card lines: a thread his message opened that stays its own says why on its line (thread-for-now.ts: the turn's end holds a reply that does neither). */
export const ONE_MATTER_TAG_RULE = oneMatterRule('its merge line', ' (its line says why, apart="<why>")');
export const ONE_MATTER_OP_RULE = oneMatterRule('thread_update merge_into');
/** The same two with threads_layers on: the third way folded in (session-context.ts withLayers swaps them). */
export const ONE_MATTER_TAG_RULE_UNDER = oneMatterRule('its merge line', ' (its line says why, apart="<why>")', 'under="th-..."');
export const ONE_MATTER_OP_RULE_UNDER = oneMatterRule('thread_update merge_into', '', 'branch_of');
/**
 * The same two with threads_followup_joins on too (thread-followup-joins.ts: the server joins his
 * follow-up's thread a bare under= or branch_of would hang under a thread he may join): only a
 * separate piece of work goes under, saying why. Fewer bytes than the two above.
 */
export const ONE_MATTER_TAG_RULE_JOINS = oneMatterRule('its merge line', ' (its line says why, apart="<why>")', 'under="th-..." apart="<why>"', true);
export const ONE_MATTER_OP_RULE_JOINS = oneMatterRule('thread_update merge_into', '', 'branch_of, separate_reason', true);
/**
 * threads_chat_first (org/thread-chat-first.ts): his messages are chat, and the node decides once per
 * reply whether a matter is worth tracking. Stands in for any of the three ONE_MATTER_TAG_RULE forms
 * (session-context.ts withAgentFiles), with fewer bytes than the smallest
 * (tests/core/org/thread-one-tag-size.test.ts).
 */
/**
 * What a thread's description is (2026-12-23, the user, on one that read "a review is written, send it?":
 * a thread is a task, and its description says what that task is). Said here once, with its reason; the
 * ops' field and the asks for a missing one say it short (thread-label-check.ts), and the prompt Walnut
 * writes earlier ones from says it to that model (thread-describe.ts).
 */
export const DESCRIPTION_RULE = 'description, as a task\'s: a line on what is to be done or chosen, on which product, and why; a line on what done looks like. He reads it alone weeks later: say what code names are, "you asked" only for his own ask; '
  + 'progress goes in tldr. Rewrite it when the matter changes. ';
/**
 * His chat is chat until a thread takes it (thread-chat-first.ts; once threads_chat_first and
 * threads_explicit_open, thread-explicit-open.ts): a new matter is opened by one call that answers its
 * id, never by a line on an id offered beside his message (none is offered); filing what he says next
 * on an open thread stays the reply's lines (2026-12-18, the user: "the one use of the hidden tag while
 * chatting is good, the rest a call is clearer"). Stands in for the one-matter card rule (session-context.ts
 * withAgentFiles). It opens with AGENT_OPENS_MARK, the fixed words a prompt from before it lacks
 * (migration-notes.ts).
 */
export const AGENT_OPENS_MARK = 'His messages are chat until a thread takes them;';
export const AGENT_OPENS_TAG_RULE = AGENT_OPENS_MARK + ' a note gives each its number. Decide once per reply if worth tracking. '
  + 'A new matter: thread_create {from: "chat", title, tldr, description} (tldr, one line: where it stands; latest= rewrites it), which answers its id, takes this turn\'s messages, lists your other open threads; '
  + 'more of an open thread: your lines for it, which take them when they write one thread; neither: chat. '
  + 'A thread is like a task: title, tldr, description; each write is an update. '
  + DESCRIPTION_RULE + 'Never a thread per message, nor his words on a thread waiting on his decision';
/** The head's clause that AGENT_OPENS_TAG_RULE says otherwise: it leaves with it. */
export const ONE_TAG_HEAD_NOTE = 'a note on each of his messages names its thread. ';

/**
 * The whole Threads rules of a node that writes card lines with threads_one_matter on (2026-11-30,
 * the user asked what the always-loaded Threads block holds and whether it can be cut: it was the
 * largest Walnut block, sent on every call). It keeps only what a session must know before it
 * writes and cannot learn from Walnut's answer. What the reader or the store refuses in words that
 * name the fix is said there, not here: one line per thread, at most 6, at the reply's end, a quote
 * as &quot;, a merge line alone (lib/card-tag.ts readCardTags), a decision's user_kind and options
 * and a merge's user_words, a line naming no thread Walnut gave
 * (reply-card-told.ts LINE_TOLD_TEXTS), a latest line past its width, a thread_create that waits
 * on him without its kind (user-kind.ts). What the note on his message gives (the thread's id,
 * title="...", the merge line) is not said again. tests/core/org/thread-one-tag-size.test.ts caps
 * its size.
 *
 * 2026-12-11 (the user: "do not put what is not needed into the context"; it was 3.6 K characters
 * in every Threads-on task's prompt), cut again to what a session needs on every turn. Each sentence
 * that left still lives where the session meets it: a line Walnut cannot read comes back by itself
 * (reply-card-stop.ts); when to open a thread, never as a progress feed, is thread_create's own
 * description (ops/org-threads.ts); one place per update, a decision as its needs line, and the proof
 * never only in a letter ride human_inbox_send (ops/human-inbox.ts), which also files a Threads task's
 * info letter as its thread's update; what needs him while he is away, a decision as action_required,
 * is the user-away hint's own words (hints/hint-registry.ts). Kept after review: a decision's kind, why
 * and its 1 to 5 options (else every first decision line is refused at the turn's end) and a thread id
 * only Walnut gave (its refusal does not hold the turn in one-matter mode). The card-read sentences
 * (what each thing named is, write to him as "you", point at nothing the card does not write out)
 * leave only while the card read catches them (threads_card_full: withCardRead).
 */
const ONE_TAG_HEAD = (where: string): string => `Your Threads (${where}) are the user's requests to you, one per subject; `
  + ONE_TAG_HEAD_NOTE;
/** Right after the line's facts, in every card form and nowhere else in any Threads rules (SAID_AT). */
const CARD_ID = 'Use only a thread id Walnut gave you. ';
// Its criteria stay: a seen mark marks his answer known and closes a done card, and no check reads it by default.
const CARD_SEEN = `seen="yes" for your last answer there only where his words ${GOES_ON}. `;
/** How a card names people: said only while threads_card_full is off (withCardRead). */
const CARD_READ_WORDS = 'Write to him as "you", others by role. ';
const cardRest = (decision: string): string => CARD_ID + CARD_SEEN
  // Its kind, why and 1 to 5 options are said, not left to the refusal, which comes only after the turn.
  + `A decision he must make, no state: needs="you"${decision} options="Larch; Oak" (1 to 5, your pick first) kind="<its user_kind>" why="<what makes it that kind>". `
  // 2026-12-24, the user: a decision is one message with options. Its words were written, and said again in ask= or on a card of their own.
  + 'Your words above are its words, said once, on the card with the choices. '
  // 2026-12-23: asked and answered, he was asked again. Said with its why, never enforced by a refusal. "Never ask again"
  // alone let the trial's session buy at a price he had not agreed to (10 of 10), so changed terms go back to him.
  + 'It replaces the last one. Ask again what he picked only when its terms changed: else his answer looks lost. '
  + 'When he asks to close one or calls it done (it closes): state="done" words="<his words, exactly>". '
  // 2026-12-24: he asked why a thread was "answered" when he had acknowledged nothing: the node had read its own state back
  // to him as the thread's status. thread_get's status5 is that status in the words his page shows (thread-status5.ts STATUS5_WORDS).
  + 'Never tell him what you did to a thread; its status only in his page\'s words: they count what he read. '
  + 'Write each line bare. '
  + 'thread_update: split, move or tidy. ';
const ONE_TAG_CARD = `End your chat reply with one hidden line per thread it speaks for, e.g. ${CARD_TAG_FORM.replace('/>', ' summary="..."/>')}; `
  + 'summary: his card (where it stands, latest first, the proof\'s path or URL). '
  + CARD_READ_WORDS + LINE_FACTS + cardRest(' summary="..."');
/**
 * With threads_card_stream on too (org/card-stream-switch.ts; 2026-12-04, the user: a tag at the
 * start says which thread the text is in, so the thread page can stream it): each thread's words open
 * with the opening line (lib/card-tag.ts CARD_OPEN_FORM) and end with its line, so the card can show
 * them while they are written and only they are its card (lib/card-pairs.ts).
 */
const EACH_WORDS = 'Each thread\'s words, then its line; ';
const EACH_WORDS_STREAM = `Open each thread's words with ${CARD_OPEN_FORM}, end them with its line; `;
/**
 * One thing is said once, in the reply (2026-12-23, the user of a card with his answer on it twice, translated:
 * "it is repeating again"). A session answered in its reply, then wrote the same by thread_update to "reword the summary": the op's
 * reply was named a summary, and it is one more message on the card. So the rule says where the words go, what a
 * second write does to him, and that progress is only its news (cards retold whole for one new line). It was "Answer
 * once, in the chat" and left the prompt while threads_card_full was on, but that read sees the card alone, never
 * the chat, so nothing said it. Trial and counts: docs/reference/threads.md, "Said once".
 *
 * 2026-12-24: one matter has one card too. Two cards asked him about one change; he answered one, and the same
 * news was then written on both, three parts for him to read. So the sentence says one card, that thread_update
 * only takes back the ask his words made void, and that handed work is written by the task that took it. It did
 * not grow: each word it gained it paid for.
 * Its reason names only what saying a thing twice hides: "and which card needs him" after it made a long watch
 * session ask him to decide in 22 of 70 trial runs, against 2 of 60 (docs/reference/threads.md, "Said once").
 */
export const SAY_ONCE = 'Say a thing once, in your reply, on one card: thread_update adds no words, only ends asks his words void elsewhere; '
  + 'a handed task writes it. Twice hides what\'s new. '
  + 'Answers, decisions read alone (what each thing named is, the proof\'s path or URL); progress only news: nothing new from him and no new result, write only the tldr, for each reply hides the last and is one more to read. ';
/**
 * ONE_TAG_CARD with threads_reply_is_card on (reply-is-card-switch.ts; reply-part.ts writes it): the
 * reply itself is its thread's card, whole, so it is written to be read alone; said one way (review
 * round 1, S5): each thread's words, then its line, so lines with nothing between them never share
 * one part by accident; every line carries latest, the card's one line of what is newest
 * (lib/thread-latest.ts), not a summary. Never longer in bytes than ONE_TAG_CARD
 * (tests/core/org/thread-one-tag-size.test.ts), and a session that writes the older line is read as before.
 */
const cardReply = (stream: boolean): string => SAY_ONCE
  + `${stream ? EACH_WORDS_STREAM : EACH_WORDS}every line carries latest, e.g. ${CARD_TAG_FORM.replace('/>', ' latest="..."/>')}. `
  + CARD_READ_WORDS + LINE_FACTS + cardRest('');
const ONE_TAG_CARD_REPLY = cardReply(false);
const ONE_TAG_CARD_STREAM = cardReply(true);
/**
 * The line's own word on its reply (experiment threads_reply_said, reply-said.ts; stage 3 plan,
 * "Prompt bytes"): what the reply is, in the line's facts (LINE_FACTS) and, for an earlier request
 * than his newest (a late result of work too), which one it continues or whose wrong answer it fixes,
 * by the number the note on his message gives (thread-capture.ts). No reply names: a replaces names
 * the request, and Walnut takes the node's newest answer there. Said in the card rules just before
 * SAID_AT, only while the contract is in force (session-context.ts withSaid); the server checks every
 * place it names (thread-requests-said.ts validateSaid).
 *
 * Measured, not guessed (QA 2026-12-10: real sessions never wrote update, nor continues on a
 * background result). A trial on the model sessions run on, invented garden transcripts of QA's
 * shapes, 10 samples each, the earlier form (update only in a sentence after the states, 221 bytes)
 * against this one: a number given now while a background check runs, update 1 then 10; a background
 * result for #1 after he asked #2 on its thread, continues="#1" 2 then 9; the same after a #3 merged
 * in, 7 then 10; a job just started with nothing new, working 10 and 10; a plain answer to his newest
 * request, no place named 10 and 10. tests/core/org/thread-one-tag-size.test.ts caps the bytes both
 * add (204 together).
 */
/** The fixed words that open SAID_RULE, the same way as AGENT_OPENS_MARK (migration-notes.ts). */
export const SAID_MARK = 'A reply or late result for an earlier request than his newest:';
export const SAID_RULE = SAID_MARK + ' continues="#57"; '
  + 'fixing a wrong answer there: replaces="#57". ';
/**
 * Said right after SAID_RULE while threads_request_response is in force (request-response-switch.ts): what
 * his newest message there asks, by the numbers SAID_RULE names (request-words-write.ts). Tried on the model
 * sessions run on, invented garden talks: a question asked again named the first one 27 of 27 times, one that
 * builds on an answer 11 of 11, a thanks wrote no question 5 of 5 (2026-12-23). The line opens "You asked:" (2026-12-24,
 * the user, of a line without it: "I want you to be specific, like you asked: xxx, so that I am clear").
 */
export const REQUEST_RULE = 'Head each question of his with one plain line repeating it, opening "You asked:" (a thing to do: "You want:") in his language, its answers under it: long after, his own words no longer tell him what he asked, and he must see the line is his. Write it for his newest there: '
  + 'asks="<his question, no quote marks>"; same="#57" too if it asks #57 again, follows="#57" if it builds on your answer to #57 (same="" or follows="" undoes). ';
/**
 * The sentence of the card rules SAID_RULE goes before: right after the states, once in every form of
 * the card rules and in no other Threads rules (tests/core/org/thread-one-tag-size.test.ts), so withSaid
 * never splices the sentence into the tag form (THREADS_TAG_RULE says its seen mark in the same words).
 */
export const SAID_AT = CARD_ID;
/**
 * The card read (experiment threads_card_full, card-full.ts) reads every card that comes into his sight
 * and tells the session what it leaves unsaid, so while it is on the card rules leave out the sentences
 * it catches: `[off, on]`; off, the rules stay as built.
 */
export const CARD_READ_SWAPS: ReadonlyArray<readonly [string, string]> = [
  ['read alone (what each thing named is, the proof', 'read alone (the proof'],
  [CARD_READ_WORDS, ''],
];
/** `text` with the card-read sentences left out while `on` (session-context.ts reads the switch). Pure. */
export function withCardRead(text: string, on: boolean): string {
  if (!on) return text;
  let out = text;
  // split/join, never a replacement string: a `$` in a rule's words would be read as a pattern.
  for (const [was, now] of CARD_READ_SWAPS) out = out.split(was).join(now);
  return out;
}
/** The end for a task with Threads on: handing an ask on (one place per update and his inbox while he is away ride human_inbox_send and the user-away hint, a decision as action_required too). */
export const ONE_TAG_TASK_LAST = 'Hand his ask to a task with its thread (thread on task_create, task_send, task_start).';
/** The end for Main and a lead: THREADS_MOVE_RULE in fewer words (thread_move carries it whole). */
export const ONE_TAG_ORG_LAST = 'Hand his ask on with its thread (task_send, org_send, task_start, task_create naming thread): '
  + 'it stays yours; the task writes its result.';
/**
 * How the reply is read: `false`, a summary line apart (ONE_TAG_CARD); `true`, threads_reply_is_card
 * (ONE_TAG_CARD_REPLY); `'stream'`, threads_card_stream too (ONE_TAG_CARD_STREAM).
 */
export type ReplyRule = boolean | 'stream';
export const threadsOneTagRules = (where: string, last: string, reply: ReplyRule = false): string =>
  `${ONE_TAG_HEAD(where)}${ONE_MATTER_TAG_RULE}. ${reply === 'stream' ? ONE_TAG_CARD_STREAM : reply ? ONE_TAG_CARD_REPLY : ONE_TAG_CARD}${last}`;

export const THREADS_KNOWN_RULE =
  'Clean your threads yourself, on every turn that touches one: what he already knows leaves the card, what is still news '
  + 'stays. An answer counts as known only once his words after it '
  + `${GOES_ON}, or he pressed Acknowledge. ` + 'Silence after your answer is NOT knowing, however clear the '
  + 'answer: the thread stays open in answered with your answer on its card, and you never mark it known or close it then (Walnut '
  + 'refuses). Once he reacted, mark what he reacted to known (thread_update known: the last message of his you answered and he '
  + 'reacted to, or "all"), and close a thread he reacted to as finished (close: acked). When he asks you to close it or says it is '
  + 'done or no longer wanted, in the thread or your chat, close it then, with user_words quoting him. '
  + 'His chat words count for every thread they build on, wherever Walnut filed them.';

/** A node may open a thread itself (2026-11-01, the user: "not only limited to threads I started"), never as a feed. */
export const THREADS_OPEN_RULE =
  'You may open a thread yourself (thread_create) for something that reached you he must act on or asked to follow: a mail he '
  + 'must answer, a team\'s question only he can settle, news he asked to hear about. Never as a progress feed, and never beside a '
  + 'letter about the same thing: one subject lives in one place. A thread that waits on him '
  + '(the default) names its user_kind and user_kind_why, or Walnut refuses it.';

/**
 * One place per update (2026-11-04, the user, after a VP sent each thread result as a letter too
 * while he was away: "Only choose one, put it in thread or inbox, don't cluster and duplicate
 * everything everywhere, inbox leave for something else ... if it is just a thread just put it there
 * without sending it to inbox"). It is prompt text only: a thread is free text, so no server check
 * can tell a letter about it (2026-11-04, the user: "I think there's no need for programmatic ...
 * just a prompt"). tests/core/org/thread-one-place-guard.test.ts fails when a place loses it or
 * tells a node to mail a thread's result.
 */
export const THREAD_ONE_PLACE_RULE =
  'One place per update, the thread first: a result, answer or update about one of his threads goes to that thread only '
  + '(thread_update: its summary and state; Walnut files your chat reply under his message), whether he is in your chat or away, '
  + 'never also a letter; a decision about it is that thread\'s needs state (with user_kind), not a letter: Walnut buzzes his phone for it when he is away. His inbox is only for '
  + 'what needs him and has no thread.';

/** The same with threads_kept_by_walnut on: the thread's update is its line in the status question, not a call. */
export const THREAD_ONE_PLACE_KEPT_RULE =
  'One place per update, the thread first: a result, answer or update on one of his threads goes to that thread only '
  + `(its line in ${STATUS_QUESTION}; Walnut files your chat reply under his message), whether he is here or away, `
  + 'never also a letter; a decision about it is its needs state (thread_update with user_kind), not a letter: Walnut buzzes his phone when he is away. His inbox is for '
  + 'what needs him and has no thread.';

/**
 * A choice is clicked, never only read (2026-11-20, the user, on a needs thread whose summary listed
 * A (recommended) and B under only Acknowledge: "if you recommend this, why can I not just click
 * it?"; "Acknowledge is for when I do not need to make any choice"). Enforced where it writes, as a
 * field: thread-options.ts refuses an ask with no options, whatever its words. Not in the always-loaded
 * prompt (its budget, prompt-blocks-guard.test.ts): the thread ops carry it, and the refusal teaches it.
 */
export const THREADS_OPTIONS_RULE =
  'A decision carries his answers as options (1 to 5, each a short label and a line of detail, your pick with '
  + 'recommended: true); only a fact he has to type (user_kind user_info) goes without. With his one-card setting on '
  + '(threads_one_card) they are buttons on his card and his click is his answer. '
  + 'When he types instead: words naming an option, or a clear yes ("ok", "K") to your pick, are that option. Anything else (a question, '
  + 'another idea) is answered first; when the matter still waits on him after it, the same reply asks again with choices fitted to his words, else nobody raises it again.';

/**
 * His Threads view shows only what has something for him (2026-11-01, the user: "if a task is just
 * hand over, let's not show it in the thread, unless there are some update"; "there can be thread
 * pending, which is auto hide like closed"; then "if i reply to a thread, it shoud go out of the
 * thread immediately instead of just show working"; 2026-11-07: a working thread with only the
 * node's handoff answer on it showed too, "before it replies, what is the use?"). thread-view.ts
 * shownToHim holds it, and threadOverdue / thread-recheck.ts the reminder. 2026-11-20, the user: "a
 * human acknowledge means I now know the situation; the thread is truly closed only when the problem
 * is really solved" (experiment ack_means_known, thread-ack.ts).
 */
export const THREADS_PENDING_RULE =
  'His Threads view shows a thread only when it has something for him: needs (he must decide) or answered (the result he asked '
  + 'for is in). A new thread, one he just wrote in (his message makes it working), and one in working or pending are out of his '
  + 'sight, your chat answer on it included: give every thread you answer its state in that same turn. One left new or working '
  + 'for 30 minutes, or in needs 4 hours with nothing new, is overdue: Walnut reminds you, then shows it to him as having no '
  + 'reply. A new summary written without a state is news and shows it '
  + '(Walnut sets answered); to update it quietly, name working or pending in the same write. Never write a summary that only '
  + 'says who took it or that it is being done (its task chip says that). When your answer to him only says that, set pending '
  + 'in the same turn: pending stays hidden even with that answer on it. His Acknowledge means he knows: it closes, or stays '
  + 'pending while its work runs. Setting needs (he must decide) names user_kind and '
  + 'user_kind_why: Walnut refuses it unless it says which of his kinds it is.';

/**
 * What a card says (2026-11-01, the user: "the purpose is to keep the thread extremely concise";
 * "the summary must be written well, not too verbose but not too short, the latest first"; "if a
 * notification about a thread I have not read reaches you, update that thread's summary").
 */
export const THREADS_SUMMARY_RULE =
  'A card shows only its title, your summary (reply) and your answers he has not reacted to that came after it (a summary you '
  + 'write replaces your earlier answers on the card); nothing he already knew. Every thread you answer gets its summary in that '
  + 'same turn: until you write one, Walnut shows its own line from your latest answer and asks you for it. A message of his in '
  + 'a thread outdates its summary: Walnut marks it so on his card and holds your turn end until you rewrite it (or set pending). Write the '
  + 'summary latest first: the newest question or what he must decide and where it stands, then at most one or two sentences of '
  + 'background; never a log of the thread, never one bare line. Keep the title following the subject as it moves. When news '
  + 'about a thread reaches you (a team\'s notice, a mail, a trigger), update that thread\'s summary and title (thread_update); '
  + 'never open another thread or add messages for it.';

/**
 * The proof of a result lives where he reads the result (2026-11-02, the user, after a VP wrote
 * thread summaries as "video in the letter": "bro why no viedo or picture howcan i verify ... the
 * link shoudl be here, why it is in the letter ... the way to verify shoudl be here, or u cna give
 * me a link to the letter"). A path in a card, a reply or a letter opens on click, and a letter id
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
 * A thread is global (2026-12-22, the user: "this is a global thread ... you do not need to transfer
 * ownership"; core/org/thread-follow.ts): handing its work on lists the task, never moves it. Rides the
 * prompt and the thread ops.
 */
export const THREADS_MOVE_RULE =
  'Hand his ask on with its thread (task_send, org_send, task_start or task_create naming thread): it stays on yours, lists that '
  + 'task, and the task writes its result there. Walnut moves no thread by itself; thread_move moves one by choice.';

/**
 * Threads under a parent (experiment threads_layers, thread-layers.ts; 2026-12-02, the user: threads
 * of one matter that branched out belong to a parent thread). With threads_one_matter on, the third
 * way is a clause of that rule (oneMatterRule `under`), never a paragraph beside it; these are the
 * sentence for the other modes (no join rule there), carried only while the switch is on
 * (session-context.ts withLayers). The tag form for a session that writes card lines, the op form
 * otherwise.
 */
export const THREADS_BRANCH_RULE = `A separate question of an open thread (${UNDER_ASKS}) hangs under it: thread_update branch_of "th-...".`;
export const THREADS_BRANCH_TAG_RULE = `A separate question of an open thread (${UNDER_ASKS}) hangs under it: under="th-..." on its line.`;
