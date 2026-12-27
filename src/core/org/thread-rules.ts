/**
 * The one rule every Org node follows to keep its Threads clean, in the words each place says it:
 * the node's prompt (sessions/session-context.ts) and the thread ops (ops/org-threads.ts).
 * THREAD_ONE_PLACE_RULE, a thread's news never also a letter, rides the prompt. The `threads` and
 * `threads-tidy` hints (thread-capture.ts) carry only facts, never these rules (2026-11-06).
 * tests/core/org/thread-rules-guard.test.ts fails when one of them loses either.
 * No text puts a thread's line "at the turn's end" (2026-11-24: sessions read
 * that as the end of their reply and wrote the lines there; tests/lib/internal-lines.test.ts).
 *
 * 2026-11-01, the user: "you should proactively clean the thread, make a decision if the user
 * already knows"; "make sure this is a Walnut feature, not just your memory"; then, after a node
 * closed a thread right after answering it: "I had not replied, had not said continue ... so
 * clearly I had not acknowledged it ... you cannot remove it". Walnut enforces the second half:
 * a node's known mark before he reacted is refused (threads-model.ts knownThrough), and its close over an answer he has not read (thread-owed.ts).
 */
import { STATUS_QUESTION } from '../../lib/internal-lines.js';
import { CARD_OPEN_FORM, CARD_TAG_FORM } from '../../lib/card-tag.js';

/**
 * When an answer counts as seen, the one wording of every form of the rules (2026-12-23, the user: "when I am plainly
 * asking on from it, I know it; in every other case I should not"). It is the agent's judgement: no code reads his words for it.
 */
export const GOES_ON = 'plainly go on from it (he asks further, or says ok)';

/**
 * The two facts of a card line, in the words of his page (lib/card-line-words.ts; 2026-12-24, the user: the few words),
 * each with its why; then the sentence SAID_RULE goes before. Before, six states each said both facts at once. A done
 * line asks him to read when it says nothing else: a forgotten word costs him a press, never an answer he does not see.
 * 2026-12-23: what he picked, carried out, came back as a card to read, so he acknowledged his own choice. 2026-12-24:
 * a card read finished for six days while what he had chosen was done by nobody. 2026-12-27: plain wip and snoozed were never
 * shown to him, and 9 of one day's 11 such replies were news (losses, causes found): one rule for every state, reply-said.ts.
 */
export const LINE_FACTS = 'state: wip, snoozed (on others or a time; until="4h" wakes you then) or done; only started or waiting on him is not done: he would think it over. '
  + 'A line\'s words ask him to read them, in any state, and so does done, so nothing goes unseen; needs="nothing" only for what he need not read: a step of the work, what he picked, done as he picked, or a result he acknowledged. ';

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
 * chatting is good, the rest a call is clearer"). It opens with AGENT_OPENS_MARK, the fixed words a prompt from before it lacks
 * (migration-notes.ts).
 */
export const AGENT_OPENS_MARK = 'His messages are chat until a thread takes them;';
export const AGENT_OPENS_TAG_RULE = AGENT_OPENS_MARK + ' a note gives each its number. Decide once per reply if worth tracking. '
  + 'A new matter: thread_create {from: "chat", title, tldr, description} (tldr, one line: where it stands; latest= rewrites it), which answers its id, takes this turn\'s messages, lists your other open threads; '
  + 'more of an open thread: your lines for it, which take them when they write one thread; neither: chat. '
  + 'A thread is like a task: title, tldr, description. '
  + DESCRIPTION_RULE + 'Never a thread per message';

/**
 * The whole Threads rules of a node (2026-11-30,
 * the user asked what the always-loaded Threads block holds and whether it can be cut: it was the
 * largest Walnut block, sent on every call). It keeps only what a session must know before it
 * writes and cannot learn from Walnut's answer. What the reader or the store refuses in words that
 * name the fix is said there, not here: one line per block of words, at most 6, at the reply's end, a quote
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
 * only Walnut gave (its refusal does not hold the turn). The card-read sentences
 * (what each thing named is, write to him as "you", point at nothing the card does not write out)
 * leave only while the card read catches them (threads_card_full: withCardRead).
 */
const HEAD = (where: string): string => `Your Threads (${where}) are the user's requests to you, one per subject; `;
/** Right after the line's facts, in every card form and nowhere else in any Threads rules (SAID_AT). */
const CARD_ID = 'Use only a thread id Walnut gave you. ';
// Its criteria stay: a seen mark marks his answer known and closes a done card, and no check reads it by default.
const CARD_SEEN = `seen="yes" for your last answer there only where his words ${GOES_ON}. `;
/** How a card names people: said only while threads_card_full is off (withCardRead). */
const CARD_READ_WORDS = 'Write to him as "you", others by role. ';
const CARD_REST = CARD_ID + CARD_SEEN
  // Its kind, why and 1 to 5 options are said, not left to the refusal, which comes only after the turn.
  + 'A decision he must make, no state: needs="you" options="Larch; Oak" (1 to 5, your pick first) kind="<its user_kind>" why="<what makes it that kind>". '
  // 2026-12-24, the user: a decision is one message with options. Its words were written, and said again in ask= or on a card of their own.
  + 'Your words above are its words, said once, on the card with the choices. '
  // 2026-12-23: asked and answered, he was asked again. Said with its why, never enforced by a refusal. "Never ask again"
  // alone let the trial's session buy at a price he had not agreed to (10 of 10), so changed terms go back to him.
  + 'It replaces the last one. Ask again what he picked only when its terms changed: else his answer looks lost. '
  + 'When he asks to close one or calls it done (it closes): state="done" words="<his words, exactly>". '
  // 2026-12-27: he answered in the chat and the card asked on for ever. Only the session can tell an answer from a question back (asked-answer.ts).
  + 'When he answers its decision in chat: words= too, else it keeps asking him. '
  // 2026-12-24: he asked why a thread was "answered" when he had acknowledged nothing: the node had read its own state back
  // to him as the thread's status. thread_get's status5 is that status in the words his page shows (thread-status5.ts STATUS5_WORDS).
  + 'Never tell him what you did to a thread; its status only in his page\'s words: they count what he read. '
  + 'Write each line bare. '
  + 'thread_update: split, move or tidy. ';
const EACH_WORDS = `Open each thread's words with ${CARD_OPEN_FORM}, end them with its line (hidden; they draw its card); `;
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
 *
 * 2026-12-26: "progress only news" was read as leave for each new time and version number (of 61 replies written with
 * nothing new from him, 27 were progress or the same again; the commonest: another task's message came and the whole card
 * was written anew), and "each write is an update" said the opposite. So it names what is worth words, and what is not.
 * Its reason names only what saying a thing twice hides: "and which card needs him" after it made a long watch
 * session ask him to decide in 22 of 70 trial runs, against 2 of 60 (docs/reference/threads.md, "Said once").
 *
 * 2026-12-26: a done line no longer ends an ask he has not decided (undecided.ts), so the sentence names what does. It paid
 * with a second telling of its reason: that a reply hides the last one is said once, at its end, for both.
 */
export const SAY_ONCE = 'Say a thing once, in a reply, on one card: thread_update adds no words, only ends asks his words void elsewhere (outdated=why, close_why, new ask; not a done line); '
  + 'handed tasks write it. '
  + 'Answers, decisions read alone (what each thing named is, the proof\'s path or URL); words only for a result, answer or decision new to him, by anyone; a step, new time or version: tldr only, as each reply hides the last. ';
/**
 * The reply itself is its thread's card, whole (reply-part.ts writes it), so it is written to be read
 * alone; said one way (review round 1, S5): each thread's words between its opening line and its line,
 * so lines with nothing between them never share one part by accident; every line carries latest, the
 * card's one line of what is newest (lib/thread-latest.ts), not a summary. A session that writes the
 * older line is read as before.
 */
const CARD_RULES = SAY_ONCE
  + `${EACH_WORDS}every line carries latest, e.g. ${CARD_TAG_FORM.replace('/>', ' latest="..."/>')}. `
  + CARD_READ_WORDS + LINE_FACTS + CARD_REST;
/**
 * The line's own word on its reply (reply-said.ts; stage 3 plan,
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
  + 'fixing a wrong answer there: replaces="#57". '
  // 2026-12-26: answers to two of his questions were joined into one, under neither. Each block of a card is filed by its own line.
  + 'Answers to two of his requests on one card: two such blocks, each with its own line. ';
/**
 * Said right after SAID_RULE while threads_request_response is in force (request-response-switch.ts): what
 * his newest message there asks, by the numbers SAID_RULE names (request-words-write.ts). Tried on the model
 * sessions run on, invented garden talks: a question asked again named the first one 27 of 27 times, one that
 * builds on an answer 11 of 11, a thanks wrote no question 5 of 5 (2026-12-23). The line opens "You asked:" (2026-12-24,
 * the user, of a line without it: "I want you to be specific, like you asked: xxx, so that I am clear").
 * The Chinese openings are given: "You want:" was put into Chinese as "what you have to do:", and he read a finished job as his own to do (2026-12-26).
 * request= names the Request its title= is for, so a late result never renames his newest one, and a title= alone stays the
 * thread's. It opens one, and says it better later (2026-12-25, the user: "I want AI when create out a title
 * for the request"; "if the request change a bit u can change the title"); a Request with none is drawn as his words alone.
 * It replaced asks=, which an older prompt still writes (request-words-write.ts).
 */
export const REQUEST_RULE = 'Head each question of his with a plain line repeating it, opening "You asked:" or "You asked me to:" (Chinese "\u4f60\u95ee\uff1a", "\u4f60\u8ba9\u6211\u505a\u7684\uff1a"), else it reads as his to do; its answers under it; and title his newest there: '
  + 'request="new" title="<what is wanted, in few words>" about="<what and why, one line>"; one that no longer fits: request="#57" title="...". In his reply language, never his own words nor "he": long after, he reads the title alone, and they no longer say what he asked. '
  + 'same="#57" too if it asks #57 again, follows="#57" if it builds on your answer to #57 ("" undoes). ';
/**
 * The sentence of the card rules SAID_RULE goes before: right after the states, once in every form of
 * the rules (tests/core/org/thread-one-tag-size.test.ts).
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
export const TASK_LAST = 'Hand his ask on with its thread (thread on task_create, task_send, task_start).';
/** The end for Main and a lead: THREADS_MOVE_RULE in fewer words (thread_move carries it whole). */
export const ORG_LAST = 'Hand his ask on with its thread (task_send, org_send, task_start, task_create with thread): '
  + 'it stays yours; the task answers there.';
/** The Threads rules of a node, whole: `where` he reads them, `last` what to do with an ask handed on. */
export const threadsRules = (where: string, last: string): string => `${HEAD(where)}${AGENT_OPENS_TAG_RULE}. ${CARD_RULES}${last}`;

/** A thread's news is said on it alone, never also in a letter (2026-11-06). */
export const THREAD_ONE_PLACE_RULE =
  'One place per update, the thread first: a result, answer or update on one of his threads goes to that thread only '
  + `(its line in ${STATUS_QUESTION}; Walnut files your chat reply under his message), whether he is here or away, `
  + 'never also a letter; a decision about it is its needs state (thread_update with user_kind), not a letter: Walnut buzzes his phone when he is away. His inbox is for '
  + 'what needs him and has no thread.';

/**
 * A choice is clicked, never only read (2026-11-20, the user, on a needs thread whose summary listed
 * A (recommended) and B under only Acknowledge: "if you recommend this, why can I not just click
 * it?"; "Acknowledge is for when I do not need to make any choice"). Said, never enforced (2026-12-26). Not in
 * the always-loaded prompt (its budget, prompt-blocks-guard.test.ts): the thread ops carry it.
 */
export const THREADS_OPTIONS_RULE =
  'A decision carries his answers as options (1 to 5, each a short label and a line of detail, your pick with '
  + 'recommended: true); only a fact he has to type (user_kind user_info) goes without. With his one-card setting on '
  + '(threads_one_card) they are buttons on his card and his click is his answer. '
  + 'When he types instead: words naming an option, or a clear yes ("ok", "K") to your pick, are that option. Anything else (a question, '
  + 'another idea) is answered first; when the matter still waits on him after it, the same reply asks again with choices fitted to his words, else nobody raises it again.';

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

