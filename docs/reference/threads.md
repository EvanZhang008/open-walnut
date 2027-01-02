# Threads: rules, default instructions, code guards and known problems

One page that tracks everything about Threads: what the agents are told, what the code enforces,
which experiments change it, and every known problem with its fix and its state. The design
background is in [Org, Brief, Threads and inbox](org-and-inbox.md); this page is the tracking list.
Update it in the same commit as any change to a thread rule, guard or problem below.

## What a thread is

A thread is one of the user's subjects with one node: Main, a lead (VP), or a task with Threads on.
Walnut files every message he sends that node into a thread and puts the node's chat reply under
it. His Threads view shows a thread only when it needs him (`needs`) or its result is in
(`answered`). A thread of a task pops up to the leaders above it (`threads_pop_up`), stored once:
while it waits on him, and, on the one node whose own thread names that task on the same subject,
while it holds a result for him (that node's thread waits behind it: `thread-subject-pairs.ts`).

**The page stays still** comes before every rule on this page, and every new design keeps it
(a new card must never push away the card the user is working in; the full text is
the first line of "Keep what works" in `.claude/skills/walnut-ui-requirements/SKILL.md`): what he
can see never moves, folds, reorders or leaves by itself; a press only greys the card or box in
place; something new that would land in his view waits
behind a dot, and outside his view it is added without moving what he sees. One thing leaves by
itself: a greyed card, a minute after its own last press, never one he is still in, and the line
he reads stands as it goes ("Its minute" below). Older rules below that
say otherwise are wrong and go: greyed cards leaving at his next input elsewhere, a card he read or pressed folding to one line or leaving its group, a card
that leaves at his reply, and waiting cards landing at his return to the window
(`threads_feed_stable` R5). No rule draws a new card in view at the very top.

More rules that every part below serves:

- **One subject is one thread, kept by one task**, so that the same
  subject never shows as separate copies at a lead, a leader and a subtask. A leader sees the threads of the
  tasks below in its own view, each named by the task it comes from; it never copies them.
- **The agent he talks to files his chat** (for everyone with Threads on): no
  message of his joins a thread for its timing, for a quote or as its own question; where card lines
  keep the threads, his chat message is chat until that session opens a thread for it
  (`thread_create` from "chat") or its lines join it to an open one. A question of his is filed
  like any other message: no rule makes each question its own thread (`threads_each_question` is
  removed).
- **A decision he has not made never leaves by itself** (`threads_request_response`): a plain
  reply of the agent, whatever state it gives the card, leaves the question and its choices waiting. It ends
  in four ways: he picks or writes an answer (on the card, or in the chat as the next rule says; or he closes the card); he presses
  Acknowledge on that decision (the next rule but one); the agent says it is void and why
  (`close` with `close_why`, or `outdated` on a card that stays open: that reason is kept with the question,
  `voidWhy`, and stands beside it); the agent asks another in its place
  (on the card, or by `supersedes`). What the write stores says so (`undecided` beside `keptOpen` on the
  question's reply), so a question that left him before stays gone. A card closed on its question opens
  again in one of two ways: as a new hand-over that names its kind (`reopen` with any state and no new result),
  or with a result in the question's place; it never comes back, nor goes, in silence. A merge leaves both cards' questions
  open; words that name neither end neither. A letter, a Board choice and a report's question end by their
  own item; a plain write takes the question of a letter or a choice that still waits no more than any other, and it goes with that item once he or another task answered it, he put it away, or its asker ended it with a reason, which the question then says (an item only gone leaves it his: `undecided.ts` `ofItem`,
  `held-thread-model.ts` `settleHeldThread`); one of those that left `needs` with its question still open asks by it as any other (`kept-served.ts`
  `keptQuestion`, `item`): the letter's or the Board's own choices while it waits, his words there answer it, and with the
  letter over the card draws a field of its own, never Needs you with nothing to answer it
  (`ThreadLetterAnswer.tsx` `useAnswersLetter`; `tests/web/card-says-what-it-asks.test.ts`). `src/core/org/undecided.ts`, `src/core/org/undecided-write.ts`;
  `tests/core/org/decision-stays.test.ts`, `tests/e2e/browser/decision-stays.spec.ts`.
- **Words of his chat answer a decision when the agent says so** (`threads_request_response`): a
  card must not ask on after an answer in the chat, and code that reads his words can end a question
  they do not answer (a label may be only the start of a longer message). His chat words that reach an asking card,
  by a line, a merge, a split or `thread_file`, are kept there as his message, marked `beside`, and the
  question stays with its choices. The agent that reads them ends it: `words="..."` on its line,
  `thread_update` `user_words`, or `thread_file` `answers: true`, with `decision="<id>"` where several wait
  (a line and `thread_update`). Walnut checks that he wrote those words himself after he was asked, on a card
  or only in the chat of the holder's task or the writer's (`thread-elsewhere.ts` `hisWordsOn`; what a session
  filed as his is no proof), and stores that message as his answer, whole; only when the whole message is a choice's label is it
  his pick, for a quote may be half of what he said ("Option A" out of "Anything but Option A"; `quoted`, with the question and the choice kept as a press keeps them, `onQuestion`). A quote under 6 letters must be the whole message. Marking it is the reply to it: a marked
  answer never says "No reply yet" and holds back no next question, though he wrote on after it (`thread-status5.ts` `hisOf`,
  as a choice he pressed); only the same question again, and a close with no words, wait until the agent says what came of it. His
  chats are read for 5 s at most, inside the call's own limit, and nothing is written once the caller stopped waiting.
  Otherwise the question stays and the agent is told why in one line; `user_words`
  on a card that asks nothing answer nothing, and all else of that call is written. Nothing else ends it, a message
  that is only a label neither: a "Yes" to another question of the chat must not become his Yes to
  this one. A line with words never closes a card by surprise: with `state="done"` the card stays open where they answer
  its question, stand in a message that answered one there already, or are newer than the chat answer its newest
  question holds (he changed his mind: the newest stands), and the agent is told how to close it because he asked;
  else it closes. A letter and a Board choice end by their own item alone. What he types on the card is his
  answer, as ever. One judge: `src/core/org/asked-answer.ts`; one write: `src/core/org/answer-said.ts`;
  `tests/core/org/question-enders-guard.test.ts`, `tests/e2e/thread-answered-in-chat.test.ts`.
- **Acknowledge on a decision closes it without choosing** (`threads_request_response`): for a decision dealt with
  elsewhere, or one where none of the choices is wanted. It is never consent: not to an option, not to the recommended one. The key stands at
  the end of the decision's last row for every kind of decision (a thread's, a question kept open, a letter, a Board
  choice, a task's own question), and is one fixed text (`DECISION_ACK_TEXT`) sent the way words typed in that decision's own field
  are, so a page, a phone and an older server need no new door. A phone reads `decision-ack-v1` in `sendCapabilities`.
  The question is stored as `acted: { how: 'close', ended: true }` with no pick; his message is an act (`act`), no Request, and reads
  nothing beside it. The same decision on another card ends with it. The asker is told that nothing is approved and to ask again
  only with something new. Every reader that looks for an option, for his words or for his yes leaves the text out first
  (`isDecisionAck`). The page waits 10 seconds before it sends, and Undo in that time sends nothing.
  Where the card greys the Undo is on the card; where it leaves at the press (a row on Home) the Undo is a toast (`ack-undo-toast.ts`).
  Each press keeps its own Undo till it goes, whatever he presses next; the one toast offers the newest, then the one before it.
  It closes the question he read and no other: the send carries the question and its choices as his card drew them (`threadSaw`),
  and where the agent asked it in other words by then, under the same id, the server refuses it (`QUESTION_REWORDED`), or, on a way
  that refuses nothing, files nothing and tells the agent so (`held-send.ts` `acksUnreadThere`; a task's own question is
  judged by the words its status asks it in now, not those its card was given).
  Above a chat with little room the key stands beside the decision's field, where it takes no height (`thread-card-boxes.css`,
  `data-ack-key`); `tests/e2e/browser/top-thread-question.spec.ts` looks for it in every room.
  `src/core/org/decision-ack.ts`, `web/src/components/org/decision-ack-key.tsx`, `ack-grace.ts`;
  `tests/core/org/decision-ack.test.ts`, `tests/web/decision-ack-every-kind-guard.test.ts`, `tests/e2e/browser/decision-acknowledge.spec.ts`.
- **What a card asks him has one answer** (2026-12-27): stored, a card that keeps a decision says its agent's
  newest words (`reply`), so a task that waited on the same decision, and the card's own Needs you, said that
  later answer as the question. Every place that says what waits on him (a task's status and its counts, a
  task waiting on the same decision and the key its pointer keeps, a push, what holds a close, the lists of
  open questions agents are checked against, the reflection, `thread_get` and `thread_list`) reads
  `src/core/org/kept-served.ts`: the card's own question in `needs`, else the newest it keeps, which is
  the one the card draws first; its words, choices, id and time go together. A task that points at one of two
  decisions of a card follows that one, and a reply of his is told to it only when it is to that one: it names it, or
  names none while no other question waits there and stands in no other Request of the card, and never words
  that question outlived (`card-pointer.ts` `hisRepliesSince`, `tests/core/org/pointed-replies.test.ts`). An answer
  from a question's own field on the page is that question's (`thread-picked.ts` `answeredInBox`), also of an older one
  the card keeps, and a pointer follows its question to the card a split took it to. `thread_get` keeps the stored `state` and `reply` and gives the kept
  question in `ask` and `options`, with `ask_id` and `asked_at` for such a card alone; a question that is over
  is in neither read, but for the one his words with no answer yet came on (`ask_replied` in `thread_get`). `tests/core/org/waiting-decision.test.ts`, `tests/core/org/waiting-decision-readers-guard.test.ts`.
- **A card draws every decision it keeps** (2026-12-27): with two cards merged, or two asked in turn, the box of the
  decision holds the card's own question (else the newest it keeps), and each other one stands in its Request with its
  words, its choices and its own state, until he answers it or its agent ends it.
  A question put on a card ends no other one he has not answered, `decision="new"` included: both stand, each with its explanation.
  It takes another's place only where the agent says which: by its id (`decision`, or `supersedes`), or, while one question alone waits
  on the card, by `decision="same"` or `covers` on the write that asks (`undecided.ts` `oneWaiting`). The very same text is the same question.
  Of any other the agent is told once, in the receipt or, for a card line, in a note: which questions wait there, each with its id, and
  the call that ends the older one if the new one is that one in other words (`asked-answer.ts` `othersAskNote`). A replaced one
  stays where it was said, with "A newer question on this card replaces it." under it (`voidWhy`) and the id of the newer one
  (`replacedBy`), as no act of his. Two cards merged as the same decision, with one question and the same
  choices, ask it once.
  One he answers while he looks, here or on another card, stays where it asked, greyed with his pick, until the card lets go
  (`kept-question.ts` `gaveSince`); it asks again when he takes the answer back. An answer that names one decision is never read as his pick on another.
  What stands outside that box has one rule, `web/src/components/org/kept-question.ts` `besideBox`;
  `tests/core/org/two-decisions-one-card.test.ts`, `tests/e2e/browser/thread-two-decisions-merged.spec.ts`.
- **One decision is asked once, wherever it is asked**: every write ends with one look
  (`endDecided`): his answer to a decision (the same id, for certain) ends it on every card that holds it, left
  open or not; a card that only points at a task's question (`askedIn`) never keeps it as its own; a merge or
  a split leaves it on one card. An answer he took back before the agent had it is one nowhere: each question it
  ended waits again (`answerTakenBack`). His words on a card merged in answer no question by the
  merge, whatever its `decision` says. An agent's void on one card says nothing of another. Whoever asks "does he
  still owe a decision" asks `asksDecision`, never the state alone (`tests/core/org/state-needs-readers-guard.test.ts`).
- **A card reads alone**: its title and summary say the result or the question itself, for someone
  who never saw the chat, and never say his own message back to him: a chat message may be rough,
  so the card sums it up or states the matter.

- **What the opening write says to him is one message**, since the same
  matter shown as two messages is confusing. An opener may hand a first post and a summary; `src/core/org/thread-one-body.ts`, on
  the one path every write takes, stores the summary (with none, the first post) as the first post's
  words and the summary's, and puts what else the first post said under the Description. The
  decision's reply takes the place of the first post's copy among the replies. Asked again in other
  words, the old ones are read and go behind Earlier. Threads opened before stay as they are.
- **Words that put a decision are that decision's message**: the card shows
  one message with its decision. The two are told by how they were written (one write, or the card Walnut opened for that item:
  `held-marks.ts` openedForAsk), never by comparing words: `thread-requests.ts` `postReplies` (how the first
  post's replies read and are stored) and `postAsk` (its question). They have one status: decide while it waits
  (in the decision's box: the first post has none of its own then),
  then `ended` (below). A merge brings that one message with its decision (`thread-message-numbers.ts`
  carryFirstPosts): it waits, or is history where the same decision waits already; never an update of its own.
  His answer is on that message whichever door it came through (`thread-picked.ts` choseOn, the one writer): a
  choice with its `pick`, his own words as `reply` with `ended`; a `reply` without it only read the words, and the
  decision waits on (`decisionSettled`). A question a node explains after it stood alone takes those words itself.
  Cards stored before read so by the rule; nothing is rewritten. `tests/core/org/one-message-with-its-decision.test.ts`
  holds every way a card opens, and fails on a new one.

## The default instructions (what agents are told) and where each lives

| Text | File | Reaches |
|---|---|---|
| The Threads rules, one form: whose thread a message is, the card line and its states, a decision, a close | `src/core/org/thread-rules.ts` `threadsRules` (`src/core/sessions/session-context.ts` `THREADS_RULE_FORMS`: a task, a Threads-only task, an Org node with the Brief on or off) | the node's prompt |
| One place per update, proof in place, a thread handed on with its work stays put | `thread-rules.ts` `THREAD_ONE_PLACE_RULE`, `PROOF_IN_PLACE_RULE`, `THREADS_MOVE_RULE` | prompt, thread ops |
| The status question's thread lines (`FOR_USER_THREAD`, `_TITLE`, `_SEEN`; `_NEW` is asked of no session and opens nothing since 2026-12-19: only `thread_create` opens a thread), where each summary is written: readable alone, the task by its title and where it stands, never only "given or told"; a subject an open thread covers is that thread's line | `src/core/sessions/status-threads.ts` `threadQuestionBlock`, `keptBlock` | every turn end |

The prompt of every node is at its budget (`tests/core/sessions/prompt-blocks-guard.test.ts`), so a rule the code enforces is said where it acts: in the status question and in Walnut's refusals, not in the prompt.

Guard tests for the wording: `tests/core/org/thread-rules-guard.test.ts`,
`tests/core/sessions/status-threads-kept.test.ts`, `tests/core/sessions/status-threads-prompt.test.ts`.

## What the code enforces

| Guard | Where | Test |
|---|---|---|
| A card that comes back to him after his words starts with the decision, then what was done since; it never quotes him | `src/core/org/thread-return.ts` `returnedReply` | `tests/core/org/thread-return.test.ts` |
| `threads_answer_before_ask`: any reply he types on a card in needs ends that decision (his chat words only when the agent says they answer it; no words of his are classified; as Claude Code reads typing instead of picking); a node that asks him there again before his words have their answer is not refused (some words need none, and only the agent can tell): the question answers none of them (`passedOver`), the receipt says they wait and how a line says it answers them, and they stay "No reply yet" on his card until a reply answers them. The task's own question, which a reply ends the same way on the card that shows it, is not put back first (`endedUnanswered`); a choice he pressed (`picked`) asks for no answer. The `threads` hint tells the session its decision ended and names it (at most 80 letters, a wide one counted as two; `endedQuestion`: on that one message, a code in it masked, not where the line of a pressed button names it already), a task with Threads off too when his words on the card Walnut opened for its question pick no choice. His words back take the buttons off a decision letter (`open-decision.ts` `showsDecisionButtons`), and answer a Board choice whatever they say, with their pictures (`choice-follow-up.ts`) (older data can hold a decision set aside as `askAfterAnswer`, which is dropped on read) | `src/core/org/thread-return.ts`, `src/core/org/card-decision.ts` `needsThreadOf`, `src/core/org/thread-capture.ts` | `tests/core/org/thread-answer-first.test.ts` |
| thread_create is never refused for resembling another thread nor for asking what another thread asks (both show, and its answer lists the task's other open asks), nor for his words on another card. Its answer lists, after the new thread's receipt, the node's other open threads and the open threads of the tasks it names (`tasks`), one per line as `th-... [state] "title"`, newest first, at most 12 lines in 1,000 characters (titles cut to 60, then `and N more: thread_list`), and one sentence on joining the new one to one of them (always the call `thread_update` `merge_into`: a card line's `merge=` merges nothing). No word comparison picks or orders a line. For his chat (`from: "chat"`): on a node with open threads the first call opens nothing and answers `listed: true`, `open_threads` (every open thread but his held chat, newest first, one compact line each, `th-... state "title": tldr`, no row cap) and words that name the two ways on; the call again with `into: <open thread id>` puts his chat messages of this turn on that thread (a join that leaves no closed record) and opens nothing, and with `separate_reason` (10+ characters) opens the thread. A node with no open thread, or a held call the drain replays, opens at once; only the replay's answer carries the list above. thread_create's answer may hold 8,000 characters (a receipt's is 2,000; a node can hold many open threads) | `src/core/org/threads-held.ts` `createdAnswer`, `src/core/org/thread-explicit-open.ts` `chatOpenChoices`, `chatChoiceLines`, `attachChat`, route `POST /api/v1/tasks/:id/threads/open` (`open_threads`, `same_matter`; `org-threads-v1.ts` `openForHisChat`), op `thread_create` (`src/ops/org-threads.ts`) | `tests/core/org/threads-held.test.ts`, `tests/core/org/thread-explicit-open.test.ts`, `tests/e2e/thread-explicit-open.test.ts`, `tests/e2e/thread-same-subject.test.ts`, `tests/core/org/thread-create-no-word-refusal-guard.test.ts` (every literal `same_subject` in quotes under src/, from the source: only the error code's type, `refuseSameSubjectAsk` and `refuseSameMatter` stay) |
| A node is told which threads it holds: counts, then its open threads (and those of tasks below shown on its Threads, each marked with its task) grouped as waiting on him, answered, working or waiting, each `th-... "title"`, newest first, each with its one line (TL;DR, or `(no TL;DR yet)`), his unread count and `[no description]` where one is missing, at most 18 lines and 3,000 bytes, the rest a count that points to `thread_list`; closed ones only as a count of the last 24 hours. Message hint `threads-held`: at session start, after a compaction (the SessionStart hook states it), every 10 messages, on any message 4 hours after the last list, and when the set changed through someone else (a task below opened or closed one shown here, his close, a merge the node did not make, each read from who closed it or merged it: `wasBy` keeps the merger; a card it opened after the last list and someone else then ended counts too); a change through someone else is told as that change alone (the new rows and the ids that left, `threadsHeldChangeText`; so a lead does not read the whole list again at each change), and every other reason sends the whole list, which still comes 10 messages and 4 hours after the last WHOLE one (a change note does not put it off: `SessionHintTold.whole`), never on two messages in a row, never with no open thread. The hint is never a wake; a node whose list changed through someone else and that sent nothing for 4 hours is woken once with a note that carries it (`threads-held-wake.ts`) | `threads-held.ts` `threadsHeldText`, `heldIdentity`, `heldStale`; `src/core/org/threads-held-wake.ts`; `src/core/hints/hint-registry.ts` | `tests/core/org/threads-held.test.ts`, `tests/core/org/threads-held-wake.test.ts` |
| With threads_explicit_open every open thread's label is whole: a description (what he asked and why, in a sentence or two, never reply content) and a TL;DR that fits his card (Walnut records `latestCut` when it cuts one at write; a line from before that record counts as cut only when it ends in the ellipsis the cut adds, never on typed dots). Said by the server and never refused (nothing on a thread is held): thread_create on every door (from chat, from a node's own finding, the route the op calls) opens a thread with no description, one that only repeats its title or TL;DR, or a cut TL;DR, and its answer's `to_fix` names each gap with its thread_update call (a receipt always keeps `to_fix`); thread_update's answer says the same of a TL;DR it gave that was cut, on its own node or one held elsewhere; an open joined onto the open thread about its object (threads_one_matter_open) gives that thread its description when it has none, and its answer says `to_fix` for what is still missing; a result with `to_fix` never says nothing is needed (`ops/outcome.ts` withOutcome puts the call first); the user's own writes are never told; a card line's decision="new" carries the old thread's description onto the new decision; the open-thread list gives each own row with a gap one mark (`[fix: description, tldr]`), at most 5 rows, and asks for each in one line (at most 500 bytes added to a list, whatever the count), until each is whole; a card line that writes a thread with no description is written and its receipt says so, once a day per session (a cut latest= is told already) | `thread-label-check.ts`, `threads-held.ts` `labelAsk`, `reply-card-told.ts` `described`, `reply-card-decision.ts` `openNewDecision`, `org-threads-v1.ts` | `tests/core/org/thread-label-check.test.ts`, `tests/core/org/thread-label-store.test.ts`, `tests/e2e/thread-label-e2e.test.ts` |
| Two threads the node opened merge, carried by the one rule of every merge that carries (`thread-merge-carry.ts`: one card's words are the summary; an unread result is never put under progress words or a read result, a hidden card's words never go above a result he can see, and a moving unread result on top puts the card in his sight). No merge copies a word: every message of both cards stands on the kept one as its own, with its words, its time and his read mark, a first post and a summary no reply says among them (`thread-message-numbers.ts` `carryFirstPosts`, `thread-requests-replies.ts` `fileMergedWords`), of any length, and what the session then says is left open is one more; a merge Walnut makes is held to that before it is written (`thread-merge-keeps.ts` `mergeLoss`: a message gone, read otherwise or said twice refuses it); his words always are kept; a thread waiting on his decision (needs, the task's own question, a letter, a choice) never merges under one that does not ask it, and when each card holds something to keep one way always goes (`thread-merge-way.ts`: the card waiting on the user's decision stays, a letter or a choice never moves, of two asking one decision the older stays, the first by id of two opened at one time, and the moving card's needs and the task's own question go onto it; a needs that is the task's own question is held once, as the task's ask, stored working: the task's Needs you names that card, under the task's decision id). The task's own question counts in each place it sits (`ASK_PLACES`, since 2026-12-15: the card Walnut opened for it and his request card the place rule put it on), and of two cards of one decision his request holding it stays, keeping its own state; his answer to a decision on one card settles every other open card that certainly asks it (the same kind and key of decision id, never one given by words: no Needs you, no buttons; `one-decision-answered.ts`); only his own answer does: a reply a session or an agent sent, and his stale press, settle nothing (`hisAnswerSettles`, since 2026-12-15 review). A merge never removes or hides a decision of his on a guess (since 2026-12-14, review 2: "Which sail should the paper boat use?" and "Which color should the paper boat be painted?", both Monday or Tuesday, were fused by their words): two cards that both wait on him are one decision only when a decision id agrees (between ids of one kind and scope, `DECISION_ID_KINDS`: a card's own id, a task's decision id, a letter's id, a Board choice by its Board and key; since 2026-12-14 review 3, two Boards' choices with one key are two; an id Walnut gave a card only because its words look like another question's, marked `askIdByWords` (`ask-id-words.ts`, since 2026-12-15), agrees with none) or the caller says so in the same call (thread_update `decision: "same"` beside `merge_into`, MergeOptions `sameDecision`); likeness of words or choices only picks the refusal's sentence. Otherwise neither way merges, and the refusal names both ways out: the merge saying they are one (tried first), or two cards, with the `supersedes` write only where it goes; two letters or two Board choices of his stay two whatever the caller says; a refusal names the other way only after trying it; merge_into reaches a thread on a task above or below, and the pointer left behind names the thread it joined, so his follow-up from an old card goes there; thread_move to a task that keeps Threads lands on it | `threads-model.ts` `mergeThreads`, `src/core/org/thread-merge-way.ts`, `src/core/org/one-decision-answered.ts`, `src/core/org/thread-tree-merge.ts`, `threads-store.ts` `markMergedThere` and `fileThreadMessage`, `thread-follow.ts` `moveTargetOf` | `tests/e2e/thread-tree-merge.test.ts`, `tests/e2e/thread-merge-deadlock.test.ts`, `tests/e2e/thread-settle-his-answer-only.test.ts`, `tests/core/org/thread-merge-way-guard.test.ts`, `tests/core/org/one-decision-answered-authors-guard.test.ts`, `tests/core/org/thread-merge-id-kind-guard.test.ts`, `tests/core/org/threads-model.test.ts`, `tests/core/org/thread-follow.test.ts` |
| No list of words says what his message is: a short "ok, thanks" is filed, waits and reads as any words do, for the agent to place. The agent says one asks nothing by a react on it (`asksNothing`); a line with no words over a message of his still waiting tells the agent so, and that a react on that line is enough where he only told something; an emoji of a turn of no words that settles nothing while his messages wait is told the same way (`reply-card-told.ts` `noWords`, `message-reactions.ts` `withReactions` `idle`) | `threads-model.ts` `fileMessage`, `thread-answer-facts.ts` `asksAnswer`, `unnamed-answer.ts` `waitingOf` | `tests/core/org/thread-one-subject-writes.test.ts`, `tests/core/org/settle-seen-act-guard.test.ts`, `tests/core/org/bare-done-told.test.ts` |
| A status line never brings back a result he acknowledged: on a thread he acknowledged standing answered or needs (`ackedResult`; an older ack counts so), with no word of his since, a done line closes it (his Acknowledge covering it, the line's words on the closed card) and no other line writes its state or words. Wherever it was placed since (the node or Walnut put it in Working or Waiting), a line's words on it are never news (`thread-view.ts` `lineWordsSinceAck`, read by his view and by Walnut's own settling): what finishes there and is news for him is the node's own thread_update. Still news: a result after an ack while its work ran, the node's own thread_update, an answer given for him, his own new words. The status question marks such a thread. An answer he only read is not covered: its lines write as before | `src/core/org/thread-known.ts` `ackHoldsResult`, `lineMay`; `src/core/sessions/status-threads.ts` `patchForLine`; `threads-model.ts` `updateThread` refuses any other line write (`he_has_it`) | `tests/core/sessions/status-threads-after-ack.test.ts` (every line state on every kind of acknowledged thread) |
| A Threads list holds still while he reads it: under the pointer every card keeps its place (a new one goes last), and the card he is on stays where it is on screen when cards above come, go or change height, in both engines: the one he types in or points at, else (the pointer off the cards, a phone) the one he last pressed, else the first whole one in view | `web/src/components/org/useThreadsHold.ts` (hold-order.ts, useScrollAnchor), `org-threads.css` | `tests/web/threads-hold.test.ts`, `tests/e2e/browser/threads-hold-still.spec.ts` |
| The field he types in stays where it is on the screen when an answer is drawn above it in its own card: the card goes up by the answer's height. An empty field he went into himself counts too; one he just sent from does not (his words and their answer grow below what he reads). Pinned at the list's bottom it stands still by itself | `web/src/hooks/scroll-anchor-field.ts` (`fieldMoved`, `caretHold`), `useScrollAnchor.ts` | `tests/web/cut-card-part-line-hold.test.ts`, `tests/e2e/browser/thread-typing-own-card.spec.ts` |
| No message of his joins a thread for its timing (neither being sent soon after his last one nor quoting a thread's words joins a chat message to it): a chat message that names no thread opens its own, or stays chat where card lines keep the threads. His reply on a closed card (his Follow up, his answer from it) opens that card again, whoever closed it and however long ago; one merged away takes his words where it lives now, and one moved to another node is handed on there. His letter answer settles and closes the letter's own thread: a note with that answer lands there and the thread stays closed, never a new card beside it. A status line the turn wrote before his reply came, which names the last message it read, closes nothing his reply opened again (`he_wrote_since`) | `threads-model.ts` `fileMessage`, `thread-capture.ts` `prepareThreadCapture` | `tests/core/org/thread-join-conversation.test.ts`, `tests/core/org/thread-closed-reply-reopens.test.ts` |
| A message that joined a thread only for coming right after his last one is marked (`ThreadMessage.joined`; no new mark is made, as that join is gone: only marks older data holds are asked), and the node's status question asks once whether it is another subject (at most 3 a question, the first unchecked per thread, marks older than a day not asked; zero bytes when none). `FOR_USER_THREAD_SPLIT: <ref> \| <title> \| <state> \| <words>` takes it, and the joined ones right after it up to the newest message the question saw, into a thread of its own, before the answer's other lines in the same locked write; the run's tail keeps its mark and is asked next. A bare reaction is filed unmarked (`joined: 'reaction'`) | `src/core/sessions/status-thread-split.ts`, `status-threads.ts` `applyThreadLines` | `tests/core/sessions/status-thread-split.test.ts` (each filing rule classified marked or unmarked) |
| One subject is one thread when the node names his new thread: the question's title line also offers `FOR_USER_THREAD_MERGE: <ref> \| <other ref>`, which puts an untitled thread the node opened under another listed one before the answer's lines, in the same answer (one of his is proposed, below). A title it gives instead (a title line, or a split line's) that strongly repeats another open thread is held (`OrgThread.titleHeld`), not written; the next question names it with that thread's ref when that thread is listed too (at most 3 a question) and asks it no title, and `FOR_USER_THREAD_MERGE: <ref>` merges it (one of his: proposed); an answer with thread lines and no such line writes the held title. A merged thread's line and seen mark speak for the thread it went into when that one has none. A word of his in it since the question keeps it as it is (asked again); a merge the threads refuse writes the title; the other thread unlisted (it waits on him) asks its title again. The side answer is no line of the chat's, so it never merges a thread holding a message of his, nor a pair anyone kept apart (Walnut's own check included): its merge of his thread is proposed to the chat once, a line on the session's next message (`thread-for-now.ts` proposeRead, `thread-for-now-propose.ts`), and in that same write the thread takes its title: its held title, the title line the answer gave it, else the title it shows (`titleAsShown`), so no later question asks its title or offers the merge again; a thread kept apart is listed beside no other (2026-12-16: it merged three new questions of his into one open thread, one after the check kept the pair apart); it merges only a thread the node opened that holds none of his words | `src/core/sessions/status-thread-title.ts`, `status-thread-pre.ts` | `tests/core/sessions/status-thread-title.test.ts` (every place that sets a thread's title as given is classified), `tests/e2e/thread-status-merge-proposes.test.ts`, `tests/core/org/thread-followup-joins-doors-guard.test.ts` (every merge call in the source, whoever's writer it passes) |
| Every card line a turn's end does not write (a merge, decision or close the store refuses, a state line that would end his decision or names a thread not open, a line not read, a second line for one thread) is told to the session that wrote it once per turn end, whether or not a Stop check ran: on its thread's row of the status question that follows, and on its next message (never a wake, but one: a decision for him that was not written is sent to the session as one note at once, in place of both, because he does not see it and no next message may come; three notes in a row per thread at most, and a message of his to the session starts the count again). The row takes the item off the next message only once the question reached the session and only when the question is part of its conversation: a native session's status question is a side question, which never enters the conversation, so there the next message tells it too. A line for a closed thread says the result it carried is on no card and how to go on. The very same refusal at a later turn end (its kind, thread, key and the store's reason, equal as recorded) is told again in one short line, never left unsaid, once its whole text was delivered (a queued message, a note or a question's row carried it, and no such row was taken back unread); whole again after a compaction, a new conversation or a day. Only the kinds of `shortOf` have a short line (a decision, close or under refused, a line not read, a plain merge, a plain yield); every other is whole each time. A line the Stop check sent back and that still fails at that turn's end is short too, or whole when the message the check judged is the turn's last (`src/core/org/reply-card-again.ts`). A refused or unread decision line is also named by every status question until a line for it is written (`noteLineAsks`). A write that throws part way still tells and logs what was collected, with the error on the `reply card lines applied` row | `src/core/org/reply-card-told.ts` `tellRefusals`, `src/core/sessions/status-thread-asked.ts` `noteRefusedRow`, `toldOnRows` (called by `status-question.ts` `askStatus` after the answer) | `tests/core/org/reply-card-told-guard.test.ts` (every refusal in `reply-card.ts` goes through `refuse(`), `tests/core/org/reply-card-told.test.ts`, `tests/e2e/reply-card-told.test.ts`, `tests/core/org/reply-card-told-late.test.ts`, `tests/e2e/reply-card-told-late.test.ts` |
| No model judges after a turn whether the reply answered a question of his, and Walnut merges no thread on such a verdict. That check (`thread-answered-check.ts`) was part of `threads_each_question`; it was removed with it, its off behaviour for everyone | `src/core/sessions/status-question.ts` (starts no check) | `tests/core/org/answered-check-retired-guard.test.ts` |
| One turn writes a thread through one path: a thread whose summary the session's own thread_update or thread_create wrote during this turn (a summary no line wrote: `lineReplyAt` other than its `replyAt`; `reply_sid` this session, `replyAt` after the session's previous turn end) takes no state and no summary from the turn's card line, and no second asking of the decision the op asked (a needs line, at the Stop check and at the turn's end: `applyNeedsCard`; one that asks another decision takes its place: `asksAnother`) and still counts as spoken for; a line that says the state and summary the op left is logged, and one that says another state or summary is refused (`yielded`) and told like every refusal: the op of this turn stands, the line was not written, a newer word goes in with thread_update; a title or a seen mark on the line still goes on. The previous end is the server's memory, else (after a restart) the session record's `turnEnds` (its last two turn ends, written only at a turn's end, `turn-ends.ts` `persistTurnEnd`); never the task's stored report, which a mid-turn task_report_set or a watch answer moves past the op. An end heard twice is one end: the turn-end hook can run more than once for one turn (its result, and a settle a snapshot or a reconcile saw: `session-hooks/derive/session.ts`), so two ends of a session less than two seconds apart count once, as the first (`SAME_END_MS`; a turn end can be recorded twice, and the second made the op of that turn read as an older turn's); a settle, which has no result of its own (a snapshot, a reconcile, a restart's ask for a report it lost, minutes after the turn), is dated when the session went idle, as its record says, so it falls on the end already noted (`settledEndAt`). With neither known (a session's first turn, a record an older build wrote) the op stands, logged, since the line could only lose its summary and a yielded line is told (in words of its own: the summary your thread_update wrote stands, never "of this turn") | `src/core/org/reply-card-op.ts` `turnBound`, `answerBound` (the status answer's lines: the bound is the start of the turn it is about, `turn-ends.ts` `turnBegan`: that turn is the one whose end is the latest end known at or before the answer's time (memory and the record's `turnEnds` together; a caller may hand a status change a moment late, a reconnect time or "now"), and the bound the end before it; none: the op stands, and an end never noted only widens the turn; `status-thread-line.ts` `planThreadWrites` yields them, `status-thread-question.ts` leaves the row out unless something is told on it), `opWroteThisTurn`; `reply-card.ts` `cardLines`, `reply-card-decision.ts` `applyNeedsCard`; the previous end from `src/core/sessions/turn-ends.ts` | `tests/core/org/reply-card.test.ts` (the op wins inside one turn), `tests/core/org/reply-card-op.test.ts`, `tests/e2e/reply-card-op-wins.test.ts`, `tests/e2e/reply-card-op-stands.test.ts`, the class guard `tests/core/org/card-line-summary-guard.test.ts` A decision is one thing to read whichever door asks it (2026-12-25, `tests/e2e/ask-said-twice.test.ts`): after an op that asked nothing the turn's decision line goes up; under a decision the op asked, the words above a decision line are held by that question (unless they answer more than one waiting message of his: then they stay his to read, and the session is told), and a state line leaves it up, writes its latest alone and tells the session how to take it back. A question the turn's report asks (the status answer) goes on the one reply that turn wrote on its card, as the card's own decision, and the report asks it no more; what the report said beyond the reply is kept under it, handled. When that reply answers more than one message of his, or there are two, the question is placed beside them as before (`ask-on-reply.ts`). |
| A decision is not asked twice in one task tree | `src/core/same-ask-tree.ts`, `threads-store.ts` `refuseSameAskThread` | `tests/core/same-ask*.test.ts` |
| A question with its choices is on his card with its buttons: no word on whether the thread asked before is needed (a letter's live buttons are the exception), and one he has not answered stays beside it | `src/core/org/thread-return.ts` | `tests/core/org/thread-ask-again-same.test.ts` |
| A card asks him one thing at a time: a write that says `decision: "new"` on a card that holds a letter or a Board choice ends that item in the same write; nothing compares the words or choices (off the card, settled in the inbox or marked over on the Board, its words kept, no press taken any more); one that cannot be ended, or that he has just answered, refuses the question. The same decision, or a merge, in any other words keeps the item and its choices; a changed card that does not say which, or says "same" with other choices, is refused. The task's own question, which Walnut places, never ends an item: it goes on another card or on none. An item that ends by itself ends nothing else the card asks, and Walnut's own line on it is never his to read | `src/core/org/held-over.ts`, run by `threads-store.ts` `mutateThreads` | `tests/core/org/one-ask-on-a-card.test.ts`, `one-ask-writers-guard.test.ts` |
| The end of a thread (its letter or Board choice ended, a card another one replaced, the last sign-in done) says so in a reply of its own beside what the thread said, never in its place; Walnut's own line that nothing is left to do only tells (so a sign-in card's end takes no earlier reply off its first post) | `held-thread-model.ts` `settleHeldThread`, `thread-supersede.ts`, `src/core/human-inbox/sign-in-card.ts` | `tests/core/org/end-keeps-replies.test.ts` |
| Another open ask of the node for the same decision, by its question's words, is named as replaced or as another decision | `src/core/org/thread-supersede.ts` | its tests |
| Known only after his reaction; closed only once his decision, his questions and the answers to them are settled | `threads-model.ts` `knownThrough`, `thread-owed.ts` | `tests/core/org/threads-model.test.ts` |
| A card handed to him (`needs`) carries its fields: which of his kinds it is and why (`user_kind`, `user_kind_why`), refused without them; its buttons (`options`) and its summary are asked for in the field descriptions, and a card with neither goes to him all the same. A question has only the choices, and only the lines under them, that were written for it: the same labels under another question carry nothing over, and labels alone keep their lines only where the write names the same question (its words, its id, `decision="same"`). Words of his it cites (`user_kind_words`) are quoted from his record. No word of the card is scanned: how it reads is said once in the prompt (`src/core/tell-and-ask-rule.ts`), and nothing reads it after | `src/core/org/user-kind.ts`, `thread-options.ts`, `cited-words.ts` | `tests/core/org/card-handed-doors.test.ts`, `tests/core/org/thread-options.test.ts`, `tests/core/org/user-kind.test.ts` |
| One question is drawn once at the top of a chat and in the Threads view; a task row always draws the full card | `src/core/org/thread-holds.ts`, `web/src/components/org/top-thread-model.ts` | `tests/web/top-thread.test.ts`, `tests/core/action-needed-ratchet.test.ts` |
| The top of a chat counts the threads for him (`threadsForHim`: "16 threads (1 needs you)"), and nothing else: a chat with none for him shows no top. The count of threads being worked on ("· 2 working") was part of `threads_each_question`, which is removed, and is shown to no one | `web/src/components/org/top-thread-model.ts` (`hiddenParts`), `web/src/components/org/TopThread.tsx` | `tests/web/top-thread.test.ts` |
| A thread lists a task only by its keeper's own word: a hand-off that names it (`thread` on task_send, task_start, task_create, or `hands_on`), or thread_update `add_tasks` / `tasks` (so a card does not fill up with tasks of other work). Walnut never guesses which card work is for, neither by which message waits nor by his words quoted in the text: a send that asks for a reply, or a start (one still waiting for a host slot too), that names no thread while messages of his wait is told their threads and the call that lists the task (`thread_handoff.unnamed`: `thread_update add_tasks`; for an Org node, which is never listed since it never completes, naming the thread to it). Each hand-off that puts one more task on a card that lists others answers with all of them and the call that takes one off (`thread_handoff.linked[].list`; `drop_tasks`, which leaves one he attached since), and so does a thread_update that adds one or a merge (`card_note`, `src/core/org/thread-listed.ts`), since nobody was ever shown that row and it only grew. A card holds 12 (`THREAD_TASKS_MAX`): the new one goes on, the oldest gives way and is named (`list.gone`; a letter's tasks go on only where there is room); before, the new one was dropped and nobody told. His own attach on a full card takes nothing off: the picker says it is full. A send its host delivered by itself is told the same as a note on the sender's next turn (`handOffOfHostDelivery`, `tellAtDrain`). What `thread` is for is said once, on the argument (`THREAD_HANDOFF_ARG`). His answer to a letter does not count as waiting | `src/core/org/thread-handoff.ts` `awaitingThreads`, `thread-handoff-run.ts` `handOne`, `sayAwaiting`, `thread-listed.ts`, `thread-handoff-line.ts` | `tests/core/org/thread-handoff-awaiting.test.ts`, `tests/core/org/thread-handoff-paths-guard.test.ts`, `tests/e2e/thread-handoff-unnamed.test.ts`, `tests/core/offline-handover-host-handoff.test.ts` |
| A thread named at a hand-off (`thread` on task_send, task_start, task_create) stays where it lives, whatever team the task works in (no move, no new owner): the handing message ends with one line naming the thread, where it lives and that the task's result or a decision goes there, its progress only as the tldr (its line with `thread="th-..."`, or thread_update); the task's held list and its thread_create receipt list the open threads of the tasks above it that list it, marked with their holder, so its lines land there and it can merge a duplicate itself. Nothing refuses a second thread | `src/core/org/thread-handoff-line.ts` (`handedTaskLine`), `thread-handoff-run.ts` (`handedLineBeforeSend`), `threads-held.ts` (`handedToTask`) | `tests/e2e/thread-handed-child-updates.test.ts`, `tests/e2e/thread-handoff-named-stays.test.ts` |
| The node (or he) takes off an answer Walnut put under his message wrongly: `thread_update` `answer_off` "tm-...". The answer goes, the thread reads working unless the same call names a state, and the receipt says so. Refused for a message with no answer, a letter's own reply, an answer he reacted to (`thread-view.ts` `exchangesOf`: his read or known mark, his Acknowledge) and on a closed thread. The message keeps `answerOff` (when, by whom, the reply's time and a signature of its words), so the same reply never goes back: every writer of an answer asks `answerMayAttach` (the answers job and the turn end's filing through `setAnswers`, the answered check's choice, a move's merge of two copies). A later reply in other words may still answer it, and keeping that answer ends the mark. Going back to the release before: it keeps the field (it spreads what it does not know) but does not honour it, so its answers job may put the same reply back; this release takes it off again when it reads that file | `src/core/org/thread-answer-off.ts`, `threads-model.ts` `updateThread`, `setAnswers`, `mergeMovedCopy`, `thread-answers.ts` `answersFromRows`, `thread-answered-check.ts` `answerOne`, route `PATCH /api/v1/tasks/:id/threads/:thread` | `tests/core/org/thread-answer-off.test.ts` (the model, and the newest release's reader on the new data and back), `tests/core/org/thread-answer-off-guard.test.ts` (every line in src/ that sets a message's answer, from the source), `tests/e2e/thread-answer-off.test.ts` (as a session and as a person) |
| The card is the conversation (phase 2): every exchange of his with an answer he has not reacted to is an entry with its answer whole, oldest first, the stored description inside the entry it is (or its own entry when no exchange's answer is it, such as a `thread_update` summary), the opener an entry while unread (never a first post he wrote himself, `opener.by: human`: his own words are read from the start, `thread-view.ts hisOpener`, the one rule the sweep's count, the card's keys and the server's last unread entry all read; a row of the page that only repeats the title or the Description keeps its Acknowledge unless the card's own key reads it, `thread-message-rows.ts messageRowsOf`); no summary hides an earlier unread answer; the folded row, the counts and the summary keep their meaning (`cardView` returns `entries` beside them). One answer is acknowledged by `ack_answer` "tm-...": its exchange reads as of now (`readAt`), the others stay; on the last unread entry of an answered thread it is his Acknowledge of the card (the store turns it into `close: acked` and that path runs), unless the card still owes him an answer (`owesHim`: a question of his on holding words, or with no answer yet that asks one, a message of his waits when it was sent after his newest answered message, by his messages' own times, never their place in the store nor when an answer was filed (`answeredUpTo`, which the sweep's `hisWordOpen` reads too), so a question he sent while the turn ran and that waited in its queue counts; a summary the node wrote after it still answers it): then what he named is read and the card goes back to `working`, open, as his Acknowledge of the whole card does there (`owedCardAck`; both decided again under the write's lock, `ackPatchNow`, `cardCloseNow`, so a question of his filed between the read and the write keeps it open; Walnut's settle of an acknowledged card never closes one or tells its node nothing is open on it: it places it at work with state `working`, so the ordinary reply clock reminds the node (`settleOf`, `dueAt`), and a node's close of a card that still owes him is refused `no_answer` unless his own words ask for it (`thread-node-close.ts` `finishedCloseRefusal`); guard `tests/core/org/ack-owes-guard.test.ts`). Any message of his that is not a plain reaction gets its answer on the card, so a statement he typed while a turn ran holds the card until the next turn answers it, while a plain reaction ("ok", "thanks", an emoji) holds nothing. Such a card is in Working; once that question is older than the overdue time it is listed to him as having no reply, with nothing to press, and the node is reminded at once: intended; a thread in `needs` keeps its ask and options; a message not on the thread, with no answer, or read already is refused (`no_message`, `no_answer`, `already_read`); a node writes it only on his word, as a close. Off: no entries, nothing written | `src/core/org/thread-card-entries.ts`, `thread-answer-ack.ts`, `threads-store.ts` `patchThread`, `threads-model.ts` `updateThread`, route `PATCH /api/v1/tasks/:id/threads/:thread`, op `thread_update`, web `components/org/thread-reply-entries.tsx` | `tests/core/org/thread-card-entries.test.ts`, `tests/core/org/thread-answer-ack.test.ts`, `tests/web/thread-card-words-guard.test.ts`, `tests/e2e/browser/thread-reply-entries.spec.ts` |
| His Follow up lands in the thread it names on every way his send takes: the thread is a field of the send itself (the request body, the console's `session:send`, the companion's bank row, the `session.message` frame of the route and the sweep, the host daemon's relay, the leader's arrival, which prefers the frame's thread and falls back to the phone's announce for a daemon that predates the field). A send the companion hands to the session without the leader (the host's direct path, or the host that judges the session) is journaled as `session-send-direct` and filed when the leader drains, under its thread or by Walnut's pick, at the time it was sent (a task that keeps user asks keeps it as one too); the record holds his words in the companion's journal (`cache/journal/`, never synced) until the leader's ack marks it dead and the journal's compaction removes it, at most 200 of them wait, the newest (past it the oldest waiting one is dropped, its words never filed; never one a drain holds or another kind's: `offline-journal-core.ts` `evictOldestWords`), records written before a leader downgrade wait with their words until a leader that drains the kind returns, and a record given up into the conflict log keeps only their length (`src/core/offline-merge/words-at-rest.ts`); the drain files and never sends: a thread that moved to another node or belongs to a task below gets the message where it lives now (`prepareThreadCapture` `fileOnly`), and no session is sent it, on a redrain either; one whose delivery is not confirmed is never filed, one for a session this leader does not know yet waits apart (`WaitsApart`: the records behind it drain on, it is asked again on the drain's backoff, and past it given up quietly, no letter and one Walnut Health row), and only a person's send is kept as his words: the route judges the sender with the leader's rule (`send-sent-by.ts` `routeIsPerson`, `socketIsPerson` for the console's socket), the bank row, the journal record and `follower.send` carry it, and an agent's or an automation's send is delivered as before and filed nowhere as his. The host server alone (`src/host-server/alone-api.ts`) takes a paired device's token as the person, since no session there can get one: a new kind of token for it must judge its sender as `routeIsPerson` does. A message the drain files (only that filer says it is after the fact: `filedLate`, pinned by `tests/core/org/thread-late-callers-guard.test.ts`; a live send is filed as always) is filed late when the node already wrote the thread, or its session ended a turn, after the message's time (`src/core/org/thread-late.ts`, comparing only this leader's clock: an answer's transcript time, a remote host's clock, is never compared): in its place by time, the card's state, ask and options as they stand, `updatedAt` never moved back, a thread closed since kept closed; its answer is read from the session. A send a host replica hands to its own daemon while no server leads (`follower.send`) keeps its words and thread on the daemon's `delivery` record (and a `resume` record's words; the newest 500 pending records per Walnut keep words, past it the oldest loses them and stays), and the leader files them the same way when it drains the host's journal; a record an older daemon wrote has no words and files nothing | `src/core/org/thread-follow-up-intent.ts` `followUpThreadOf`, `src/core/sessions/sent-without-leader.ts`, `src/core/org/delivered-send-filing.ts`, `src/core/offline-merge/apply-session-send-direct.ts`, `src/providers/offline-host-core.ts` `deliverHuman`, `src/core/offline-handover.ts` `fileHostDelivery` | `tests/core/org/thread-follow-up-paths-guard.test.ts` (every carrier, read from the source), `tests/e2e/cloud-follow-up-thread-e2e.test.ts`, `tests/core/offline-merge/drain-companion-session-send-direct.test.ts`, `tests/integration/offline-handover.test.ts`, `tests/replica/away-writes.test.ts` |
| His Follow up answers the decision its thread holds on every way it arrives, through one judgment (`answerFollowUp`): the leader's send route and console answer the letter or the Board choice instead of sending the words (the answer is how they reach the session); the companion's relay judges before it plans hints or queues anything and delivers the answer as the leader's route does, as the relay's own row (its qm- id, its relay fate and stop fence: `sessions/relayed-row.ts`; a send from before the session's latest stop answers nothing; an answer not delivered yet is `not_stored`, so the companion asks again with the same id), never also his plain words; a send delivered without the leader, when the drain files it, answers it with his words, delivering nothing and telling the session in one quiet note (`follow-up-answer.ts` `tellSettledInSession`: the letter was answered by his message, with the reply frame's own reading rule, `wordsAnswerLine`, or for a letter that cannot be read one that assumes no button, never an instruction not to ask), only while the decision is live on an open thread and nothing made his words stale as its answer, on the leader's clock (not opened after them, no new ask after them: put in needs, or its card written again while it still waits on him, no newer message of his; the node's other writes after them, its reply moving the card on, a status line, its turn end, do not count: `thread-late.ts` `answersAfterTheFact`), then the store checks again under its lock (the letter still waits, the Board has no other answer: `whileOpen`); nothing is delivered on those paths, a resend or redrain finds the same answer (the letter turn's `clientId` is the send's id, the Board keeps one answer), a send with pictures stays a follow-up on the relay and the drains (its pictures are on the session's host, which a letter's turn cannot name; read with `withImagePaths`' own inverse, `cloud-images.ts` `sentWords`, and the host route's journal record counts them in `pictures`), and the node is told in one line why his words settled nothing (about 340 bytes, only on such a send from a thread whose letter or choice is open: a block on that message on the relay, before a voice send's voice block, which stays last, a quiet note on a drain, `hints/decision-pictures-note.ts`), only a person's send answers (the relay frame's `person: true`, which an older companion or daemon does not send: its words stay a follow-up, as before) | `src/core/org/follow-up-answer.ts`, `src/core/org/letter-follow-up.ts` `inSession` and `relayed`, `src/core/sessions/relayed-row.ts`, `src/core/boards/choice-follow-up.ts`, `src/core/boards/board-choice-answer.ts` `inSession`, `src/providers/daemon-connection.ts` `enqueueRelayedMessage`, `src/core/org/delivered-send-filing.ts` | `tests/core/org/thread-follow-up-paths-guard.test.ts` (every arrival, read from the source), `tests/core/org/follow-up-answer.test.ts`, `tests/e2e/follow-up-answers-decision.test.ts`, `tests/core/offline-merge/drain-companion-session-send-direct.test.ts` |

## Progress is one line

A card in his chat is drawn from two lines he does not see, `<walnut-card open="th-..."/>` before its words and `<walnut-card thread="th-..." .../>` after them (`web/src/components/sessions/chat-cards.tsx`): an ask handed on with no such lines leaves no card there, and its answer stands on a thread he has to look for. So the rules say what the lines do, and the hand-off's own answer (`handOffLine`) says that a handed ask keeps its card with who has it. The task that gets it may keep no Threads of its own (he turned them off for it): it reads and writes the thread it was handed all the same (`threadTask` in `src/web/routes/org-threads-v1.ts`), by thread_update alone, as Walnut reads no card line of such a task, so its handing message names that command instead of the line (`byTool`).

A lead hands one of his asks to a task by naming its thread. The line that ends the handing message (`src/core/org/thread-handoff-line.ts` `handedTaskLine`) does not say "write your updates for it on that thread", because the task would then write each step there. Every step would be one more reply for him to read, and it would take the place of the whole answer the lead wrote.

| What the task has | Where it goes |
|---|---|
| Progress, a new expected time | the thread's `tldr` only, by `thread_update` with no reply and no line: what he can use or see now and when the rest comes, never a merge, deploy or queue. Details go to the task that handed the work over |
| The result he asked for | one reply, once and whole, with what he has not read on that thread yet |
| A decision only he can make | a reply with its buttons, as before |

The same is said, each in its own few words, where an agent meets it: the lead's rules (`thread-rules.ts` `ORG_LAST`, `THREADS_MOVE_RULE`), the `thread` argument (`src/ops/task-execution.ts` `THREAD_HANDOFF_ARG`) and the list of held threads (`threads-held.ts` `BELOW_WRITES`). Nothing refuses a write.

One thing is code: a reply whose line says wip or snoozed with `needs="nothing"` is no news by the agent's own word, so `card-line-below.ts` writes only its state and TL;DR on another task's thread and hands the store the line's word on its reply. With no word handed, the store takes the state the write itself carries (`saidOfPatch`): wip or snoozed only tells, a write that says nothing is his to read, however short. No length decides what he reads (2026-12-25). A result or an update said earlier in the same turn makes the closing `working` line an `update`, on every thread (`turn-words.ts` `cardsWithWords`), so it is never lost as holding words. A `done` line there is an unread result: the Done check reads only the writer's own threads. On a thread Walnut settled within the day, a bare progress line moves the TL;DR and a longer one opens it again, the answer he read kept.

Trial (Opus 5.6, made-up garden data, 10 runs a case before, 12 after). Runs that put a reply on the thread:

| Case | Before | After |
|---|---|---|
| Work just handed over | 10 of 10 | 0 of 12 |
| Half done | 10 of 10 | 0 of 12, TL;DR moved in 12 |
| Half done, the lead's whole table is there unread | 7 of 10 | 0 of 12, TL;DR moved in 12 |
| A web fix waits for its deploy | 10 of 10, inside words in every TL;DR | 0 of 12, inside words in none |
| Done | 10 of 10 | 12 of 12 |
| Done, the lead's table still unread | 10 of 10, the table's facts kept in 0 | 12 of 12, kept in 12 |
| A decision only he can make | 10 of 10, asks him | 12 of 12, asks him |

## An emoji instead of "received" (2026-12-30, experiment `message_reactions`)

Words that only say "received" are one more message to read and acknowledge, for nothing new. So an agent that only takes in what
he said writes `react="<one emoji>"` on its card line, or `<walnut-card react="<one emoji>"/>` alone where no thread is involved
(`src/lib/card-react.ts`). It is an attribute of the card line and no new tag, because every page and phone app already installed
hides that line whole.

- **Where it stands**: on his own message, as `reactions: [{ emoji, at }]`, the same name and shape in the chat and on a thread.
  In the chat the history parse puts it on his newest row of the turn (`src/core/history-reactions.ts`), and while the reply is
  still written the page puts it on the message the running turn read (`web/src/components/sessions/live-reaction.ts`); on a
  thread the turn's end writes it on his newest message the turn read (`src/core/org/message-reactions.ts`). `request="#57"` on
  the line means that matter: his newest message of it on the thread. `continues="#57"`, an older prompt's word, names one message:
  the row whose note gave it that number.
- **What it is not**: a reply. Nothing is unread, nothing has an Acknowledge, no state moves, and a turn that ends on it alone does
  not hand the task back to him: it is not marked unread, and its status is "Your next message", not an answer to read
  (`report-phase.ts` `personsAnswer`, `reacted` on the report; `phase.ts` `nothingToRead`). The Stop check asks no card line for the message it
  stands on, for that line would be one more message. Whether a turn left him words is read from its last message, the replies a
  Stop note sent it on past, and any words it gave a card (`turnLeft`), never from the last message alone.
- **What is still owed is the agent's word, never read from his**: with `owed="yes"` on the line his question stays owed, whatever its
  state says of the whole matter; without it, a turn with no words says that his message asks for nothing more (`asksNothing`, the mark every reader already knew). A
  question left owed so is kept on the task's report (`reacted: 'owed'`): the next turn that says something answers him, though he
  wrote nothing in between.
- **It hides nothing**: a result, an answer or a decision in the same turn is written, filed and unread as ever.
- The switch only decides whether agents are told of it. A line that carries one is read and drawn with the switch off too.

## What a thread still owes him: one rule for the read and every close (2026-12-16)

A node told to close what is over was refused on old cards, "his question has no answer yet" or
"waits on his decision", while `thread_get` read each as `answered` with `unanswered: 0`. The read
counted his messages after the node's newest reply, any answer included (holding words, an answer
filed under an earlier message); the finished close counted what the card draws (holding words on
an older question the node had answered past, a question sent while a turn ran) and a decision a
task once asked (`askOwner`) on a thread no longer in needs. Now both ask
`src/core/org/thread-owed.ts`:

- **His decision waits**: open, in needs or with its options, as the read's Needs you group reads
  it. A decision letter or Board choice counts only so (`held-marks.ts` `holdsHeld`: live and in
  needs); one that ended or left needs refuses nothing. A task's old ask (`askOwner`) counts only in
  needs too; the task keeps asking him on its own report. The join's stricter rule
  (`thread-one-matter.ts` `waitsOnHisDecision`) decides only whether his words may go into the card.
- **His question is owed** while the card's own status says so: `thread-status5.ts` `unansweredOf`,
  the list served as `status5.unanswered`, and nothing beside it (2026-12-26: a second rule over the
  old answer fields refused the close of a card whose status said nobody waits). His own Acknowledge
  asks it too (`thread-answer-ack.ts` `owesHim`), and so does the check that his words since a
  decision have their answer before the node asks again (`thread-return.ts` `owedSinceAsk`). In that
  rule a message of his stops waiting when a reply says more than "on it"; when he acted on the newest
  words under it; when the node handed the thread back and a full answer came later under a message he
  sent no earlier; when the words that held it were replaced by the result of their hand-off
  (`holdReplaced`); or when the thread's summary, one no reply records, was written after it on a
  thread in answered or needs (`answered-since.ts` `summaryAnswers`).
  None of that holds for one handed to a task whose result has not come (`handOffOf`, not settled): its
  box says it is with others, it stays in the list whatever he pressed or was answered after it, and the
  close is refused, until that task is done or an answer comes to it (2026-12-26: closed over it, the
  card left his list and the result came to a card he no longer saw).
  The overdue reminder and the Stop hook still read the stricter `answered-since.ts` rule (no status
  line's summary, no later message of his anywhere), so on such a card they may name a question
  this rule counts answered; the close goes through and ends the reminder.
  `thread_get`'s "N with no answer yet" and `thread_list`'s
  `unanswered` count exactly these (2026-12-16: three answered cards whose summaries were rewritten
  after his message read 1, 6 and 2 unanswered and refused their close).
- **An agent's `close`** goes through on any thread that owes him nothing by this rule, with no reaction of
  his, and with or without its reason (`close_why`, the line his card shows; none is stored as none, never
  as his words). Until 2026-12-26 a close with no reason was held to his reaction (`not_reacted`), which
  only taught agents to send the reason. A refusal names the message
  (`tm-...`), why it counts, and the call that answers it: `thread_update {"id":"th-...","reply":"<its
  answer>","state":"answered"}` (a summary after his question is its reply), or the close on his own
  words (`user_words`), in at most 300 bytes (his words
  quoted shorter when they take more). A decision refusal names what holds it (state needs, its
  decision letter, its Board choice).
  On a thread that is closed already (a closed thread still reads its last state) the same call
  closes nothing and is no refusal: the thread keeps the close it has, and the receipt says it was
  closed already (2026-12-17: such a call was refused `not_reacted`, with a hint that offered the
  call again). What else the call carries is read as a call with no close, so it meets every rule
  of a write on a closed thread: nothing is written on a thread he closed (whatever close the call
  names), and words that are his to read open one Walnut or an agent closed (`news-opens-card.ts`), the switch on or off (guard `tests/core/org/thread-closed-close-guard.test.ts`,
  every closer by every card field). Only a close nobody chose for that thread (Walnut's
  own, a close made for him by a reaction of his elsewhere:
  `thread-closed-by.ts closeGivesWay`) is replaced by the node's close with its reason. The call a refusal offers is
  never the call that was refused (`src/ops/thread-corrected-call.ts`, one table; guard
  `tests/ops/corrected-call-guard.test.ts`).
- What the card draws (a box that still says it waits) is
  still `cardView`'s. Guards: `tests/core/org/thread-owed-guard.test.ts` (every such refusal goes
  through the rule), `tests/core/org/thread-owed.test.ts`, `tests/core/org/thread-owed-summary.test.ts`,
  `tests/e2e/thread-node-closes-finished.test.ts`.


## Every turn end is filed once, however late the leader hears it

Rule: every turn end of a session whose task keeps Threads has its reply's words filed and its card
lines applied exactly once, whenever and however the leader learns of it. There is one entry for
it, `turnEndedWith` (`src/core/org/reply-card.ts`), and one hook calls it, `turn-complete-triage`
(`src/core/session-hooks/builtins.ts`).

Where a turn end comes from: the runner's result, each settle (`src/core/sessions/turn-end-announcers.ts`:
a follow-up turn, a withheld result, a read-on after a restart, a snapshot, a reconcile, the sweep
after a restart), and a host's channel saying any of them again, live or late
(`session-channel/leader-boot.ts` `sayHostFact`; a stand-down's held end, `leader-apply.ts`). All of
them become `onTurnComplete` (`session-hooks/derive/session.ts`), and the filing hook takes every mark
the dispatcher picks hooks by (`firesLate`, `firesWithheld`).

- **Late** (a host's fact read back more than a minute after it happened, `BusEvent.late`): the hook
  files the reply, dated when the turn ended, and does nothing else (no status question, report,
  summary or notice: they are for what happens now). The host's rows are copied at that end like a
  live one's (`org/host-held-lines.ts`): its facts still come in the host's order. 2026-12-08,
  production: before this a late end reached no card line at all, so a reply heard 12 minutes late
  was filed nowhere and its merge line never ran.
- **Twice**: an end is known by its chat messages (`replyIds`, from what streamed or from the
  transcript) with the same words (`org/turn-end-late.ts` `heardAgain`). The same words with a
  message in common read no line and file no part, and log `reply card lines: a turn end heard
  again, read once`. With no message ids on either hearing it is a new end: never by words and time
  alone, and the runner's turn (`turnGen`) only tells two ends apart (it restarts with every process).
  That memory is gone after a restart, so the store keeps a second hearing harmless: the same part on
  the same message is kept (`thread-answer-write.ts` `earlierTurnAnswer`), the same end's part
  already under another of his messages on the thread is not filed again (`sameEndPart`: same words,
  same end time), and a state line that changes nothing writes nothing.
- **Order** (M1, review round 1 of Part A): late ends of one session read their transcripts side by
  side and are handed to the session's write queue in the order they ended (`inEndOrder`), so a
  slow read never lets a newer end write first. An end heard live reads nothing and may write
  first; every end is then judged inside the queue, when it writes, against the newest end already
  written for the session (`endOutrun`, `SAME_END_MS` apart), never when it arrived. The read marks
  never move back (`reply-turn-read.ts` `noteTurnRead`, `noteRead`), and an outrun end reads no
  turn again (the turn read last is a newer end's).
- **Behind a newer one** (`outrun`): what was written on a thread after this end stands. Its state
  line, latest line and title there are refused (`newer`); so are its merge, under and close lines
  and its decision line there (`olderEndLines`: a newer turn may have split, moved or answered the
  thread since). A refused decision line tells the session the decision was NOT put to him and
  gives the line to write again, with its thread and its ask. Its words are still filed under his
  message they answer. The settle of the threads Walnut opened for his messages (`thread-for-now.ts`)
  is left to the newer end. An end that is late but in order is written as a live one. A thread
  counts as written since the end by any write but his messages: a summary, a latest, a line's state
  or words, a decision, a done, a split, a merge into it, a move, a parent, a close (`writtenSince`).
- **Never silent** (A3, M2): a late end's own record of the turn is what streamed to the leader,
  which the down link did not carry. So its messages are read from the session's transcript, each as
  the session wrote it, its lines in place (`org/turn-lines-durable.ts`, within 8 seconds). The rows
  are the transcript's own structure: this end's row, found by its message ids or its words (at or before its own time), and back
  from it to the row that opens the turn by the history's one turn rule (`lib/turn-end-marker.ts`
  `turnStartsOf`, `spanEndsInAnswer`: a message that came while the turn worked, a Stop hook's
  sent-back note and a compaction stay inside it); the leader's clock is only a tie-break where that
  structure is missing. When the transcript cannot be read, or the read is not provably whole (the
  turn's opening row is not among the rows read, a message the leader streamed for it is not among
  them, or the end's row is found by its time only), what it holds is applied and the session is
  told, once, on its next message, which turn's lines may be unread and to write them again
  (`refusal.turnUnread`). 2026-12-08: the clock cut dropped a turn's first message when it came
  before the leader heard the turn before it end.
- **Seen** (S4): an answer filed late is dated when its turn ended, for order (`at`), and filed when
  the leader heard it (`filedAt`). Whether he saw or reacted to it is judged from the later of the two
  (`thread-view.ts` `seenFrom`), by every reader of his read marks, reactions and messages; a
  message of his written between the end and its hearing is no sign he saw it. His Acknowledge keeps
  covering every answer given before it (2026-11-24).
- **A late result's other steps** (S8): the server's result handler raises no notice for a result
  heard late (no error card, no result note), and moves no phase and clears no session slot when a
  newer end of the session is known (`sessions/late-result.ts`). A late error result clears the slot
  (and sets the phase to waiting) only when the session's record says its process ended (stopped or
  error): the host's next turn may already run. The phase's own stale-result gate
  (`phase.ts` `superseded-turn`) reads only a session this server's runner holds, so it does not stop
  a host-run session's late result.
- **No backfill**: only turn ends heard after this change count.

Guards: `tests/core/org/turn-end-filing-guard.test.ts` (every way reaches the one entry with the
turn's identity) and its behavioural twin `tests/core/session-hooks/turn-end-filing-dispatch.test.ts`
(the real dispatcher with the built-in hooks runs the filing hook for every way, live and late),
`tests/core/org/turn-end-late.test.ts` (the order, identity and older-line rules),
`tests/core/org/turn-lines-durable.test.ts` (a late turn's rows by structure),
`tests/core/org/seen-from-readers-guard.test.ts` (every seen reader asks `seenFrom`),
`tests/core/sessions/late-result.test.ts`, `tests/e2e/reply-card-late-host.test.ts` (the production
shape on a real server: a late end while the next turn runs, two ends in one batch, a restart
between, the same end heard again across a restart, a late result's phase and notice, a message of
his between an end and its hearing) and `tests/e2e/reply-card-late-order.test.ts` (an older end's
read finishing last, late then late and late then live).

### A turn answers what it read (2026-12-30)

Rule: a reply stands only under the messages its own turn read. Where that cannot be told, the message stays unanswered:
the user sees an unanswered message and can ask again, while one called answered by words about something else is lost.

A turn's messages used to be named by a span of time: from what the end before it read to its own end. That holds while the
leader hears every end as it happens. When its link to the host is down, several turns end unheard, and the end written first
after it comes back is often the newest (a follow-up's settle is dated when it is heard and reads no transcript). Its span
held the messages of all of them, so they joined its line's thread and got its words, the turns that had answered them were
filed afterwards as older ends and found no message, and the next answer on that thread filled every one again.

So `turnEndedWith` names the messages the turn read (`ReplyTurn.read`, `src/core/org/turn-read-his.ts` `turnReadOf`) wherever
the span may hold more than one turn. The evidence, best first: the session's transcript (his line is a row of this turn or of
another, `turn-lines-durable.ts` `hisRowsOf`); the order the leader heard the CLI take lines and end turns
(`src/providers/lines-taken-since.ts` `takenByTurn`); an end known between his message and this end, which makes it no
message of this turn. An end that failed or said nothing counts in none of these: it answered nothing, and the next one that
speaks does (`turn-ends.ts` `endSaid`). With no evidence the span is one turn. `inReplyTurn` and `turnMessages` read the names, so every
reader of a turn (the join, the parts, held back answers) follows them.

- **A message another turn read** stays held as chat until that turn's own end places it (`how: other_turn`), also when that end
  is filed behind a newer one, which moves no state: the newer reply says where the card stands. Once no late end is left to
  be read, it is chat, unanswered (`thread-for-now.ts` `leftBehind`).
- **`thread_create` from chat** leaves out his held chat an end came after, unless the CLI took it since the last end; a
  message named by its number is always taken.
- **`thread_split` by an agent** leaves an answer behind that messages which stay share (`sharedAnswerStays`): the one that goes is
  a question with no answer, and the call's reply says so (`answer_stayed`). An answer of its own goes with it, and the user's
  own Branch out keeps what he saw. The card's own copy of that answer (the reply under one of its messages, which is what he
  reads) goes with it: it moves to a message that stays and has the answer, with its id and read mark. `answer_off` takes the
  same step; where no other message has the answer, its words stay on the card as words that answer none of his (`noAnswer`).

Tests: `tests/core/org/answer-comes-off.test.ts` (what comes off, what stays), `tests/core/org/turn-read-his.test.ts` (the evidence and its order), `tests/e2e/turn-reads-after-gap.test.ts` (a real
server: the newest of three ends written first, no transcript to read, several messages one turn read together).

## Requests and replies: the new model's storage (2026-12-08)

The first step of the new Threads model (a thread starts with a request; every reply of the node
hangs under one request and is its own card; a request has one status). Every
install with Threads on has it (`threads_requests` ended on, 2026-12-25).

- **Where**: on the records that already move with every merge, split and move, so no door needs to
  know. `OrgThread.tno` (T12). Every message of a request carries `req` (#57, per node, never
  given twice); its first message (the head) carries `round` (A, B, ...) and `replies[]`; a request
  the node opened is its `opener` with the same fields. A message of his that is no request (his act
  on a reply as an older release filed his thanks, a choice on a decision) carries `reactsTo: {req}` instead. A choice is
  his message with an `ask_id`, or words that are, whole, the label of a choice of a decision open on
  the thread when he wrote them (case and spaces aside: `ask-options.ts` `optionNamedBy`, the rule a
  Board choice answered in words uses), whichever door filed them: a click on a card (it sends the
  label), words he typed, an agent's answer in his place (`thread-requests-write.ts` `askNamedBy`;
  without this rule a click on a choice would be filed as a new request; guard
  `tests/core/org/thread-choice-no-request.test.ts`, which names every door that files his words). A
  thread
  moved in from another node keeps its numbers with `reqNode` (that node's) and gets a thread number
  here. The high-water marks are `WALNUT_HOME/org/thread-numbers.json` (each node's next request and
  thread number); a write also reads the highest number its threads hold, so a lost file only starts higher.
- **Which Request a message is in** is stored too (`request-records.ts` `withRecords`, last in every write; the step `in_request` for
  older cards): the thread's `reqs` holds one record for each Request the card draws, and each message and reply holds its record's id in
  `in`. A record says what the agent said of it: `said` (`wip`, `done`, `snoozed`), `sawTo` (the user's newest message there the agent had
  before it as it wrote) and `with` (the tasks it was handed to). What the user writes changes no record: his message is newer than
  `sawTo`, and that is all. Words that hand his message on, or hold it, leave its Request `wip` until the result comes or a line says
  done. A record keeps its id through a merge, a split and a move; split inside one Request, each part keeps what was said and the card
  with the message it is named after keeps the id. Words of two merged cards that only stand side by side are in two (`byCard`). Written beside the older fields; no reader asks it yet.
- **Who writes**: one pure layer, `src/core/org/thread-requests-write.ts` `withRequests`, inside the
  one threads write (`threads-store.ts` `mutateThreads`; guard
  `tests/core/org/thread-requests-funnel-guard.test.ts`). It reads what the write changed: a message
  or first post with no number joins the request before it (his lines in a row before any reply) or
  starts one; an answer filed on a message, the node's summary and a decision put to him become one
  reply under one request. A different text is a reply of its own, so no words are overwritten (a
  two-minute window joined them until 2026-12-23 and the first text was lost). One reply stays one: the
  same words; within one message of his and one session, a text that stands in a fuller one as whole
  sentences (`standsIn`, `thread-text-stands.ts`), the fuller text kept; an unread reply that a write
  naming no message goes on from (it grows where it stands); and two doors of one write (`sameWrite`: the same chat
  message or op call, kept as `write` on the reply), then the longer text followed by the other's own
  paragraphs. A reply holds its new words alone, and so does `reply`: no write copies the result it replaces under
  them (until 2026-12-25 it did, as "Earlier on this card": 95 replies stood on their cards twice). When no stored reply
  says the unread words a write replaces, they become a reply of their own before it, with the time and his read mark
  they had (`replacedWords`, `fileOlder`); so do the words of such a note in a text written before. The same question asked again while
  unanswered is that same reply; asked again in other words it is a new reply that `replaces` the old
  asking, which stays behind it, read, so one box asks him. No reply is ever dropped (a number kept at
  most 40 until 2026-12-23). Several messages of his can
  share a number: a reply is stored under the one it answers, and one that names none under the last the
  node had read (never the first of the number; every reply went there until 2026-12-23), and that one reply answers
  the older lines too (2026-12-27). One rule for a card line and a `thread_update`: words answer a line of his only
  when their writer has seen it (2026-12-28). It has when the line was handed to its session, or nobody knows (after a restart);
  when Walnut gave that session its words, in a refusal that quotes it or a `thread_get` that shows it whole (`lines-told.ts`, in memory
  only: a restart forgets it, and the next refusal quotes it again); or when the words name it by number. So a line that surely waits in a queue, handed to
  no session, stays open, on the writer's own card and on another task's, whoever writes (`thread-requests-edit.ts`
  `unreadByNode`, asked in every write step: `threads-store.ts` `mutateThreads`). Where his questions each need an
  answer in their own Request (`ownAnswer`), one that names none (a `thread_update` does only by `request.in`) goes by what waits
  (`unnamed-answer.ts`, 2026-12-26): one Request, and it is its answer, however old the question; several, and it answers none
  of them (`noAnswer`, kept under his newest). One out with a task is left out while another waits. A decision goes by
  the same rule: the Request it answers says Needs you, no longer "No reply yet". A line's `continues` comes before the turn's own newest question.
  Whenever another of his Requests still waits after its write, the agent is told which, in the `to_fix` of the thread_update's
  answer or at its turn's end (190 to 225 bytes), by its number and his message's id: each waiting one once (`othersWaited` on the reply holds when), words that
  answered none each time. The way out is one for all cases: those words again on a line whose `continues` names each Request
  they answer. They then stand for exactly those (one reply, the others in its `for`), and one it leaves out waits again. The
  very words of a `thread_update` sent again are not filed, and it says so. The page asks the server's list too
  (`request-one-answer.ts` waitingAsServed): words that answer none stand in the box with their own key, beside "No reply yet". Said on a line that names
  one, those words are that one's answer, still one message. Its names stay
  unique in the number, and `placed` on it says so: it answers its message and those of the number before
  it, so a later one still says he waits; across his messages only a name joins or
  moves replies, never words, and a reply he acted on never grows (the fuller text is a new one). A reply stored before has no mark and answers every message of
  the number, as it did. One answer filed on
  several requests is one reply under the newest, `for: [older numbers]`, also when its doors file it in
  several writes (its card line first, the turn's end then: `thread-requests-replies.ts` `storedOnce`;
  test: `tests/core/org/thread-answer-stored-once.test.ts`). His acts mark replies
  `acted`: a box reply (`re`), a choice, a reaction, and the Acknowledge or close the store's
  `patchThread` names (only where the write changed what a press changes). Only a choice or a close
  answers a decision: an Acknowledge, a reaction or a box reply leaves it Needs you. A decision stands
  by its request, not by the thread's state (`thread-requests.ts askStands`, the one rule the status and
  the reading of his words as a choice share): until he answers it, the thread closes, the node asks
  another decision (another `askId`), or the node's own write moves the thread to a state other than
  needs (it takes it back). His words on another request that move the thread out of needs leave it
  standing (`keptOpen` on its reply, taken off by that write of the node, or by a result the node files
  while the thread waits on nothing, its answer pipeline alone with no state write after it). Words
  that are, whole, a choice's label of a decision that stands are his choice before any reading as his
  act (a click on "Yes" or "OK"); a decision that no longer stands keeps no label alive.
  With `threads_answer_before_ask` on any reply of his on the card ends it, and stays a message the node
  answers; no word of his is read for a yes, on or off (2026-12-27: `thread-decision-words.ts` is gone).
  Words typed in a box (`re`) pick only the decision of that box's request, or the thread's own
  decision while no other request holds one: "Yes" typed in #1's box never answers #2's [Yes, No]
  (round 3, N1). His words sent to a decision's own box (`re` with `reReplies` naming the decision
  reply: the decision card's field and its Change answer on the new screen) are his answer to it,
  an option's label or his own words, the first or a change: the message `reactsTo` the request and
  the decision's `acted` is `{at: <his message's time>, how: 'choice'}`; a change moves `acted.at` to
  the newer message, and the earlier answer stays in the thread with its `reactsTo` (the screen shows
  it under Earlier). The old layer reads them as his answer too (`thread-requests-ack.ts
  boxAnswersDecision`): the thread leaves needs, its options go, so the node's next write asks it no
  second time; the thread's own decision, once a request holds it answered, picks no later words.
  An Acknowledge, his or a session's, marks the request layer by one rule: the boxes it names
  (`ack_answers`) mark their requests whether or not `ack_replies` rides with them; a session's marks
  no holding words he must read himself, and its close marks nothing as read by him (round 3, N6).
  The Undo of an Acknowledge by reply name puts each pressed reply back by name, so a reply the node
  filed under the same request since stays and both layers are as before the press (round 3, N4). The
  frozen `/api/v1/sessions/:id/messages` takes the optional `threadReplies` too (additive). A write that only
  moves things (a move between nodes, a merge, a split; the store passes `move`) files no reply and
  marks nothing; an answer no reply holds yet (written while the switch was off, or by an older
  release) is filed at the next write that is no move. An answer slot made a reply carries
  `answerFiled` (its `answer.at`), so a split or a merge never files it
  again; a correction has a new time and is filed. A merge or split inside any write (messages that
  changed threads) files no summary, and a thread whose `movedFrom` is new here is a move whatever
  door wrote it: it takes back its own thread number when it had one here, and a number this node
  gave is its own again. The replies are filed by
  `thread-requests-replies.ts`; the editable copy with its index of request heads is
  `thread-requests-edit.ts`, so a write stays linear however long the thread. The marks are cached
  per node in the process and advanced inside the write's step (under the node lock), so two writes
  at once never give one number twice.
- A decision's message keeps its choices whole: `replies[].choices`, each `{ label, id?, detail?, recommended? }` in
  the order asked, written with the question and kept after his pick, when the thread's own `options` are gone
  (`thread-ask-choices.ts`). `options` stays the labels alone, which every match goes by; a letter's or a Board choice's
  message has only `choices`. Read both through `choicesOf`: a label with nothing beside it (an older row) has no detail.
- A decision he settled by a choice says which: `replies[].acted.pick`, `{ id?, label }`, on the message that asked, for the
  thread's own options, a letter and a Board choice alike (since 2026-12-26). One writer, `thread-picked.ts` `choseOn`: another
  pick takes its place, one taken back before it went leaves the pick before it, and it goes with `acted` when the decision
  is his again. Absent when he answered in his own words, when another task answered for him, and on what an older release
  settled: say then what `acted.how` says, never a pick read out of "You answered: ...". A malformed one is left out on read.
- **Old threads**: a thread with no numbers reads as requests derived from its exchanges
  (`thread-requests.ts` `requestsOf`); its node's first write with the switch on numbers it whole,
  oldest first, its answers becoming its first replies with their read state. Replay on a copy of his
  threads (2026-12-08 17:00, 179 nodes, 1,232 threads): 1,799 requests, at most 10 ms a node, the
  files 17% bigger, a second pass changes nothing, and every request reads the status the derived
  view gave except 8 old "ok" messages, which are reactions now. After the review fixes: 1,790
  replies, files 4.29 MB to 5.04 MB, at most 19 ms a node.
- **Going back**: rehearsed against the published 0.6.46 on a temp home (this build writes, 0.6.46
  writes over it, this build writes again): 0.6.46 keeps every new field through its rewrites, and
  the next write here numbers what 0.6.46 added, after the marks.
- **The one status rule**: `requestStatus` (Needs you, WIP, Done) in
  `src/core/org/thread-requests.ts`, browser-safe; a thread's own word is read from its messages (`threadStatus`, next).
- **The five statuses** (stage 2 of his thread design, `threads_conversation_status`):
  `src/core/org/thread-status5.ts`, browser-safe. A message is decide (the node's decision with
  choices, its own, the thread's, or the buttons of the letter or Board choice the thread holds,
  standing by `askStands`; no Acknowledge reads it), read (the node's words he has not acted
  on), wait (a reply's `snoozed` until its time) or acknowledged (acted on; his own messages and holding
  words start here). A thread is the most urgent of its messages and where the node
  says it stands (nodeStands): Done (closed, or its result is in and he read it: resultOver, whatever still
  runs beside it), Wait (handed on, or its decision asked in a task), else WIP: decide > read > WIP > wait > Done. He reads
  decide and read as Needs you and wait as Snoozed (`STATUS5_WORDS`, the one table; `tests/core/org/status-words-guard.test.ts`). A closed
  thread is Done whatever in it he has not read (its messages keep their own status); a snoozed thread (`snoozedNow`) reads no more urgent than Wait. Only acts count: no seen or read
  mark (`readAt`, `known`, `entriesRead`, card seen marks) is read
  (`tests/core/org/thread-status5-seen-guard.test.ts`). Served as an additive `status5: { thread,
  messages }` (messages by id; a decision held on the thread with no reply of its own under `decision`:
  decide with choices, read for a task's held ask in words) on every answer of the threads routes that
  carries a thread (`ended`, additive too: how each question that waits no more ended, `replied` or `history`, by message id
  and `opener`; a message with an entry is never told as Acknowledged, for he pressed no such thing; `unrecorded`, additive and only on a card that has some: the words no message of the list holds,
  read or acknowledged each, by the id his Acknowledge names them by, a message of his, `opener` or `description`; its judge is `thread-unrecorded.ts`, and the phone draws exactly those; a card with a message not numbered yet has none), by one serializer (`thread-status5-served.ts` withStatus5Answer, applied in `org-threads-v1.ts` shapeAnswer inside `route()`), shown by
  thread_get and thread_list; the web card's head word reads it first (`conversation-status.ts`
  threadStatusOf; with `threads_keys_below` it says read exactly when a message of the card has a key
  to read it with, cardHeadStatus), each box reads its message's (`boxStatusOf`: Snoozed with its end time), and the list reads again at the soonest
  reply snooze end too (`thread-drawn-now.ts` nextSnoozeEnd). A message of his nobody answered yet is in
  `status5.unanswered` (ids, additive) and has no entry in `boxes` while the node works on it: WIP is a request's and a thread's
  word, never a message's (2026-12-25). It leaves that list without an
  answer of its own (`coveredIn`, in `boxes`, which the web asks too) when he acted on the newest words under it, or when an
  answer elsewhere covers it: a reply naming its number (`for`), or, once the node handed the thread back or asks him there, the
  first full answer after it to a message he sent no earlier (with `threads_request_response`, only one in the same Request:
  `request-groups.ts`, the grouping the page draws). What an answer is filed under goes by the same grouping, at every door
  that files one answer under several of his messages (`reply-part.ts` itsRequestOnly: a turn's end, the live card, a whole
  chat reply, the agent's own summary): the newest question's Request, and what the line's `continues` names. Both hold for a question
  that carries `ownAnswer`, written on every message of his filed since that rule (`answerStands`); one stored before takes any
  answer, as it did (`tests/core/org/question-asked-before.test.ts`). One covered by an answer says what that answer says,
  so an unread answer never makes it Acknowledged. The list, the group, the word and the keys go by this one rule: an open
  thread is listed for him (`shownToHim`) and grouped (`thread-groups.ts` statusGroupWhy) by its status, and a box of a Request has a key
  exactly while a reply it says is not acted on (`request-unread-in-view.ts`); a read mark counts only for words no reply records.
  Those have a status all the same (2026-12-27: ten of them said only a time): a first post or an answer kept as its text alone
  (`thread-unrecorded.ts`) is unread until an old mark or a press of his on it says he read it, counts for its card, and has its own Acknowledge; an act of his on a later
  reply reads that reply alone: it first files the unread ones as replies of their own (`thread-unrecorded-write.ts`), so words with no record beside an act of his
  are ones an older version's act covered. A press on his message or on the first post, as of a time later than those words, reads them with the replies of that box
  (`thread-press-replies.ts`, 2026-12-27: they were left unread and named by nobody). Where a message newer than it took the place of a later reply of its
  Request (`acted.in`), it never comes back to him: it says "See newer message", a line among the others. A reply that says one sentence of it is not its record.
  The one-shape step `old_texts` (`thread-text-said.ts`, run by hand) gives each of them a message of its own where that changes nothing he sees, now or at the next ordinary write (`thread-step-check.ts`), and names the rest with why.
  It gives the messages of older threads their missing numbers in the same change, as the node's next write would. The step `asks_filed` (`thread-ask-said.ts`) gives a decision only its card shows the message that asks it.
  The step `copies_joined` (`thread-copies-joined.ts`, by hand too) stores a message kept in two copies that differ as the one text every reader is given (`thread-one-wording.ts`), so both places say the same. No new code may read or write the answer kept on his message or the card's summary: the messages are read (`requestsOf`), and
  `tests/core/org/old-text-places-ratchet.test.ts` names each file that still does, a list that only shrinks.
  Words kept outside a message say which message they are (`which-message.ts`): the answer on his message, the first post and the card's summary each have
  `whichMessage`, the ids of the stored messages they are (several for a summary joined of several answers, none for words of their own) and a digest of the words the ids are of.
  Their state is that message's in every rule, after an Undo too: unread, waiting, a decision's box and filing ask the id, and no reader compares two texts
  (`tests/core/org/which-message-guard.test.ts`). The write that puts a message's words in such a place names it (`which-message-name.ts`). A card that names none yet, of before
  or written by an older version since, is named at the next start, before anyone reads it (`thread-old-reads.ts`), or by its next write, by the comparing rules kept for that
  alone (`which-message-words.ts`). It is no mark that he read something: going back to an older release, which ignores it, changes nothing of a card. Words an older version put
  there keep an old record whose digest no longer fits, so it says nothing until they are named again. Words of their own keep a digest of what the node said on the card
  (`among`): where an older version has filed a message since, or brought one back, they are looked at again at the next read and the next start, for they may be that message now.
  A first post filed beside a question of its own moment says its own reading wherever that question has a box apart from it (kept open while the
  thread stands elsewhere, or asked by the task's item, or on a page whose Requests are off); "Needs you" stands on the question (2026-12-27).
  One stored reply is one text on the page (`thread-one-wording.ts` `oneText`, 2026-12-27): the copy kept as the first post, or as the answer
  on his message, and the reply are told by the id or mark they share and never by how alike they read. The copy that holds every line of the other is
  the text; else the reply's words are, with the older copy's under them as the card's earlier note, so no words he was sent are without a place. One answer kept on several messages of his
  stays one, and the card's summary written again later is the reply that says those words (`replyOfSummary`), unless he wrote in between.
  The line under a card's title is never a question the card draws in a box (`thread-tldr.ts` `inQuestion`, 2026-12-27): the question says it, and a row that draws no question keeps the line.
  His Acknowledge reads a question in words
  (an ask with no choices) like any reply for him; one with choices only his choice reads
  (`thread-requests-ack.ts`). His Snooze of the node's messages rides the thread PATCH:
  `snooze_replies: [{ id: 'rp-...', for: '10m' }]` (`for: null` takes it off), read as the items door
  reads `replies[].snooze`, every check before any write: alone it is the items door's one write
  (`thread-items-v1.ts` writeItemStamps) on the node that holds the thread, with other fields it rides
  patchThread's write (`ThreadDoor.items`, refused under the lock). What is below a
  parent is a status of its own beside this one (`treeStatus`, by `statusTree`: one pass over the node's list),
  said in the Tree alone; every list and count reads the thread's own (`org-and-inbox.md`, "Threads under a parent").
- **His Snooze of one message** (stage 3, with `threads_keys_below`): Snooze 10 min, then End snooze, in the
  "..." of a message that asks him to read it or to decide, on a Request (every Response its Acknowledge reads) and on a card
  of a task below too. It names exactly the stored replies that make the box say its status
  (`conversation-status.ts` boxSnoozeOf), so the message greys where it stands with "Wait, snoozed until ..." and
  no other one changes; it keeps its Acknowledge, a decision its choices, and "Acknowledge n replies" leaves it out
  but keeps its room (`CardAckAll.tsx`), so nothing moves. The press sends the words as drawn (`words`): other words
  now, and it is refused as his Acknowledge is (`thread_changed`, itemsRefusal). His press is drawn at once,
  judged by the server's own rule (`thread-drawn-now.ts` optimistic), several out at once as one (`reads-in-flight.ts`), also on a card a stay holds as at another
  press of his (withSnoozesOf); a snooze that ends by the page's clock is over with no reload (`waitsEnded`), a
  server a little behind included.
- **A line's word on its reply** (graduated on 2026-12-25 from `threads_reply_said`): a card line may say
  what its reply is (state `update`) and where it goes (`continues="#1 #3"`, `replaces="#1 A2"`). Each number may be his message's own id instead (`continues="tm-..."`; `same`,
  `follows`, `request` and thread_update's `request.in` too: `src/core/org/request-by-id.ts`), which no other message has. A number
  that is no Request's there but the place of a message of his on the card is that message, and the agent is told (`requestAt`);
  but `replaces` corrects nothing by such a place while another card holds a Request of that number: the words are a plain reply, and the agent is told which card.
  The server checks each place at every write (`thread-requests-said.ts` `validateSaid`); a place it
  refuses is dropped, the reply filed by the rule, and the session told once at the turn's end. A `replaces` that names a
  Request here with nothing to take back (never answered, a decision, an answer that stands under another Request too) is
  still that Request's: the words are a plain reply there, and the session is told what it could name instead
  (one riding item per attribute). A refused place reaches the turn's end through each door's
  explicit list (`WriteOpts.saidOut`).
  A turn is one line per card, its last one's, but each answer keeps the place its own line names: those for other
  Requests than that line's ride with it (`CardTag.also`, `turn-words.ts` byRequest) and are filed as replies of their own,
  before that line is written (`thread-requests-also.ts`). They are of the turn's end: a message he sent since is answered by
  none of them, and an end read twice files them once. A result that names none, or a place the card does not take, is for his
  newest question, or for none where he asked nothing in that turn and several still wait (2026-12-31, `readHis`: the agent is told of each); a progress word, or the same words again, goes with the line before it (2026-12-26: two late results were one reply under neither Request).
  The same on a card another task holds, with what the line says of his Requests (`request`, `same`, `follows`).
  One message may say several things on one card. Where it says more after the card had its line, a new block starts
  (`card-turn-blocks.ts`), at an opening line or at a line with none, and the turn's end reads each block as a message of
  its own; a line with no words needs no opening. The blocks are said at once, so their order takes nothing away: a
  decision, or a close on his words, is the card's last line wherever it stands. Of two such lines the first is read and the
  agent is told of the other. Named answers stand under their Requests; a decision holds the words that name none, as one
  message, and a close files them. The answers of the turn that read his words asking for the close do not hold it open
  (`threads-model.ts` closeAskOf). A decision stored before its turn ended (`reply-held-decision.ts`, or the session's own op)
  that he answered meanwhile keeps its words on its message, with his answer: the end writes what else the turn said on that
  card, as a message of its own, and with nothing else said those words answer nothing he wrote since (`answered-in-turn.ts`:
  otherwise one explanation would stand on the card twice); plain words with no line still can. Said again whole on a later line
  they are no second message, and another question asked there never stands over them: it has its own words, or none. The chat cuts the reply the same way (`card-chat-pieces.ts`), and draws one card per
  stored reply. Not cut: what stands beside a merge line of its card, or a line inside another card's words; those are told.
- **What each message of his asks** (`threads_request_response`, its own switch, off; in force only with
  the line's word above): each question of his is a Request and the reply to it its Response. A card line
  may say of his newest message there that the reply saw: `request="new" title="..." about="..."`, the title and the
  description of its Request (below; `request="#57"` titles the one that message is in); `same="#57"` (one or several), it asks those again; `follows="#57"`, it builds on the answer to that one.
  Words above `request="#57"` stand in #57's Request and answer #57 alone (`request-place.ts` requestLines, 2026-12-31): a new message of his
  that no line of the turn takes goes on waiting, in #57's Request where nothing waited there, else in the one going on when he wrote it, and
  the turn's end tells the agent so. `request="#57 #61"` answers both, at once; on a later line of no words, with no title, emoji or owed, it says that the
  answer #57 has is #61's too (`answers-too.ts`: the stored reply names both, stays where and when it was, and is drawn once), where he asked #61
  before it was said; else #61 goes on waiting. The line's state says only how the matter stands. No other line of no words writes, moves or dates a reply. Words above a line
  with `owed="yes"` are his to read and answer nothing. An older question left waiting beside #57 by the same turn goes on waiting too (`unnamed-answer.ts` namedAlone),
  and each one left is a question of its own (`notePassed`: a `passedAt` no other number has): later words that name none answer it only where it
  waits alone, else none of them. Two passed over by a turn that named none are one question, and such words answer both.
  One an ended turn read and left with no word on the card is a question apart from what he asked since (`leftBefore`), so a plain line for the newer one leaves it waiting. The same holds on a card another task
  holds, where what the session read there counts as read (`card-line-below.ts` `held`), and which of his messages the turn read is asked as on the writer's own card (turnMessages, then `writeRequestWords`).
  Words that answer several list them all on the reply (`for`, `thread-requests-also.ts` standsWith), so a later question that puts the card at work asks none of them again.
  Only the agent says it, but for the box he typed in (below); nothing reads his words for it. Stored on his message (`asks`, `sameAs`,
  `followsTo`) by one write of its own at the turn's end (`request-words-write.ts` writeRequestWords),
  after the turn's replies are filed: his words, his numbers and every answer stay where they are, so
  taking a word off (`same=""`, `follows=""`) gives back what was there. A number that is no message of
  his on the thread refuses that attribute alone, told once at the turn's end, as a refused
  place; one in a form nothing can read is left out, and the line stands. `same-question.ts` headsOf is
  the one reading of `sameAs` (a pointer to a message not on the thread, or in a circle, joins nothing),
  for the card's drawing alone: every status, count and Acknowledge goes by each stored request.
  Two stored as two Requests though they are one question are made one by hand with that same pointer, from a list of ids, and
  taken back (`thread-one-request.ts`, step `one_request` of the repair run in [api-v1](api-v1.md)).
  The thread's first post is a Request, number 1, from the start, so a decision an agent raises has a Request too: it is called what
  the card is called, and holds what is kept under it, a decision no message of his holds, and his words typed on it that no agent titled
  (`request-groups.ts` `drawnRequests`, the one list and its numbers, for the card and for what the phone is served; read, never stored).
  An agent titles that one too (`asks` on the first post), and may open one for a matter he did not ask about: the message that opens it keeps the title, the later ones of it name that message in `replyTo`, and his words typed there are in it.
  A Request of his exists only once an agent gave it a title, so none shows without one: it is
  opened on purpose, never by Walnut. The title (`asks`) and its description (`asksAbout`) are stored on the message
  the Request stands on (`request-groups.ts`, the one grouping, asked by the card and by every write), by one write whatever the door (`request-titles.ts` titleRequest, writeTitles): a card line;
  `thread_update` `request: {"in":"#18","title","about"}` (`request-call.ts`; the route takes a list, all of it written or
  none; a closed thread takes it and stays closed), and a `reply` in that call stands under the message `in` names and answers it alone (`replyPlace`, 2026-12-31;
  a list naming several Requests answers none, one naming several messages of one Request the first named, a `covers` with a time alone none too); the lines added to older questions (`request-asks-fill.ts`). A line titles it again as often as the title no
  longer fits, naming it by a number; a line for an earlier request (`continues`, `replaces`) with `request="new"` titles
  nothing and is told, so a late result never renames his newest Request. A title a later message had before `same` put it
  with an earlier one stays on it unseen, and is its own again when that is taken off; `asks="..."`, what an older prompt writes, counts while it has none. A title is no message: it moves no
  state, time, mark or number, and the page that shows the card is told. A Request's title names an untitled thread too, and
  never renames one that has a name; a `title=` with no `request=` is the thread's, as it always was.
  A client that draws the threads is also served them grouped (`requests-served.ts`, in the routes' `drawnBody`): `requests: [{ ids, title, about? }]`
  on a thread with a titled Request, absent otherwise. The iPhone draws its cards' headings from it and holds no grouping of its own.
  His words typed in the box of a question (`re`) are that question's too, whatever stands before them in time: a
  number of their own, so the state of both stays right, and the same pointer (`thread-requests-write.ts` askedIn).
  Only a line typed in no box joins the one before it by time (`joinsAfter`).
  The card (`RequestCard.tsx`, which boxes: `request-runs.ts`; with `threads_keys_below`, never the one box above
  a chat) draws one white card per Request, in the place of its first box: "Request 2" (its place by when it was
  first asked among those with a title, not the `#57`), its title, its description on one grey line under it (none where it
  only says the title again; never on a folded one), then each time he
  asked with its Response under it, and one last row whose Acknowledge reads every Response there in one write.
  The card's own key counts Requests. A Request hides behind Load earlier whole or not at all, and opened from
  there it shows its Responses, one stored only as a reply under his message included. A message that comes
  while he looks goes into its Request at once, one card per Request; one drawn already, whose Request the agent says
  later, stays where it stands until the card is drawn anew (`drawn-open.ts` `runs`). His
  act on a reply and a decision keep their own box, and a Request he is through with folds though the decision asked in
  it waits: that box says it needs him. A reply says its status and has a key by its id, or by its request and name
  where it was stored before ids (`conversation-status.ts` replyStatusOf, `request-each.ts`); words with no `asks` (older threads) show "Request 2" alone.
  One answer the thread files under several of his messages is whole in one box, the newest he has not read; the
  others say "Answered with Request 3" and have no key, and that one Acknowledge names it in every place it is
  filed (`request-one-answer.ts`; in Time by conversation the messages stand together over it, one item). Two
  questions joined by mistake come apart by the agent's `same=""` as he says so (`request-apart.ts`; POST
  `/tasks/:id/threads/:thread/split` with `within`: `apart` or `back`). What he is done with, side by side, is one
  line in its place, "Requests 1 to 10 and 1 update", with each choice he made in them (`request-folds.tsx`), and a message in no Request is drawn as
  one all the same, named "Update" or "Message" (`request-runs.ts` looseHead).
  What was read there can be unread again (2026-12-25): `unack: { boxes: ["rp-..."] }` (its id, or its name `"#57 A1"`)
  with no time takes off exactly those replies whatever read them: his Acknowledge however old, his words to it, or
  their place among words that only tell how the work goes (`told`). Each keeps when and by whom (`unread`), and no
  later write counts it as `told` again (`thread-ack-undo.ts` unreadAgain, `thread-requests.ts` sayingNow). Its status
  is his to read, so the thread's follows, and a card that had ended opens. Never a decision. The mark keeps what the
  reply was (`was`): the same call with `undo: true`, by him or by the one that set it, gives exactly that back (`markBack`).
  The options of a decision he picked on are his to change until the agent wrote anything on the thread after his pick
  (`thread-repick.ts` wroteSince): another one goes as his words to that decision's own box (`threadRe` with
  `threadReplies`), his message keeps what it changed (`repick`), and the session reads once "The user changed their
  pick ...: it was A, it is now B" (`pressed-button.ts`). A decision of a letter keeps its answer.
  On the card the first is "Mark unread" in the message's "..." (a Request of one message: in the Request's): the card keeps
  its place while he looks (`ack-stay-place.ts` stayUnread), and a line he opened keeps the message till he shuts it. The
  second is the options themselves (`decided-parts.tsx`), pressable in the line the decision folds to and on the card he
  picked on; the picks before the last are no messages of the card (`thread-repick.ts` changedPicks).
  Another pick reads no more than the first did: what was never on his screen stays his to read, on the page as on the server
  (`useLeaveCard.ts` `words` asks every pick and reply for `drewTo`; `tests/e2e/browser/thread-pick-changed-unseen.spec.ts`).
  A reply to words of his that have no number (his typed answer to a decision) is filed under the Request and stands in their answer slot
  (`answerFiled`): the status list names both boxes for it (`thread-status5.ts` inSlotOf), so a press by either name leaves on the page what it
  leaves on the server (`tests/core/org/press-by-his-words.test.ts`).
  Whatever else on the card is unread or asks him, on every surface: a card whose decision alone is greyed is drawn as at his press,
  so its row carries where each pick goes on the live thread (`web/src/components/org/pick-change.ts`; 2026-12-27).
- **What agents are taught** (stage 3d, 2026-12-10), only while it is in force with numbered
  requests on: `update` among the card rules' states and one sentence right after them
  (`thread-rules.ts` `SAID_STATES`, `SAID_RULE`, `session-context.ts` `withSaid`; 204 bytes, on top
  of the close rule: a task's block 3,233 to 3,437 bytes, Main's and a lead's 2,867 to 3,071):
  `update` is news for him while the work goes on (a working line has none and shows him nothing),
  a reply or late result for an earlier request than his newest adds `continues="#57"`, a fix of a
  wrong answer there `replaces="#57"`. The first form (stage 3d, 221 bytes) said `state="update"` in
  the sentence only: QA's real sessions never wrote it, and a model trial on QA's shapes wrote working
  9 of 10 times for a number given while a background check ran; with update among the states, update
  10 of 10, and continues on a background result 9 of 10 where it was 2 (the counts are in
  `SAID_RULE`'s comment). The note on each message of his says its
  number right after where it went (" as #58"; a new thread "filed as new thread th-x (#58)"; his held chat "his message (#58) is chat until a thread takes it."), found
  by the store's own step on the planned filing (`thread-capture-said.ts`), run on a slice of the
  node: the threads with words still to number and the marks the whole file leaves (on an invented
  node of 400 threads and 4,800 messages, 0.9 ms a send, where the whole file took 45 ms), and it
  lists `update` among the states: about 15 bytes a message. A needs line's `continues` is taken like
  any other: its decision is the reply to those requests, also one put before that named none. A line is always the
  thread's it names, whatever number stands in it: a number of another thread is refused and told, with the request
  meant when it is `thread_get`'s own `n` (`validateSaid`: moving a line to the thread its number lives on would put an answer on another card
  and write over that card's latest). No reply names are given: `replaces` names the request, and Walnut takes the
  node's newest answer there. Each correction is a reply of its own (`corrects`), several in one turn too, each of the one before it
  (`turn-words.ts` byRequest), and `status5` reads an answer a later reply in its Request corrects as handled: it stays in sight
  as history, in the order said, and only the newest asks to be read, so one answer never asks twice. With this switch in force, the reply an answer slot was filed as, once a
  later reply replaces it, is history on the card that draws his messages with their answers too
  (`thread-answer-replaced.ts`, read by `thread-view.ts` exchangesOf), so it is drawn only under the
  newer reply's Earlier; a slot rewritten back to older words, or a sibling's rewrite of one answer filed
  for two messages, leaves the slot's answer current, and with the switch off the card reads as before.
  A result said again by a later turn that answered no message of his on the thread and named no place,
  with the same numbers and most of the same words as the answer the description held, which he has
  neither acted on nor read, replaces that answer under its request (`thread-requests-replies.ts`
  `restatedAnswer`; the line's word carries `answeredNone`), never a second card under his newest
  request. A task's Threads block reworded by a switch gets a version of its own
  words (`session-context.ts` `reversioned`), so a running session is told the new sentence.
  The live card reads these lines too (`lib/card-stream.ts` `CARD_STREAM_READ`, every switched
  attribute, as the web's hidden lines read them), so such a line closes its words while they stream;
  the phone's port of the shared cases (`tests/fixtures/card-stream/cases.json`) lands with it.
  Checked: `tests/core/org/thread-one-tag-size.test.ts` (off to the byte, on exactly the sentence),
  `tests/core/org/thread-capture-said.test.ts`, `tests/e2e/reply-said-prompt.test.ts`.
- **Off**: nothing new is written; what was written is kept (an older build spreads the fields
  through its rewrite) and read by nobody.

## The lighter card (`threads_light_card`, 2026-12-27)

The card reads like a chat, with the rules of the older card (what is drawn, folded and asked). It
is drawn only where `useLightCard()` (`web/src/components/org/light-card.ts`) says so: its own switch
(off, never turned on by "every experiment on") with `threads_request_response`, and never on the
bounded card above a chat. The root of a card in the list, of an item of By conversation and of a card in
the chat then has the class `thread-light`, and its looks are the `web/src/styles/thread-light-*.css`
sheets, one per part (card, decision, foot, bar, time, chat), each rule under that class. Off, a card is
drawn as before. The older drawing leaves in one commit once this one is everybody's.
A phone reads the switch as `threads_light_card_phone_2` (`GET /api/v1/config`, `src/web/routes/console-v1.ts`); there
`threads_light_card` and `threads_light_card_phone` are always off, for the builds that read those names draw the look wrong
(430 pins a heading over its middle, 431 stands still for seconds while a long page is flung).

- **Its head** (`thread-light-head.tsx`): the name, and under it the latest line, a key that opens the rest
  (`thread-light-details.tsx`: the description, who asked, the parent thread, its tasks, the id). At the right only its `...`
  (New request while the foot has no field, Snooze, Watching, Rename, Parent thread where it has one, Copy link, Mark unread, Fold to one line). It says no status: what waits for him has a red dot at its
  own first line. Nothing of the card stays pinned; the bar says where he is instead (below).
- **The quiet lines around the Requests** ("Nothing new from ... on this", the question of a thread shown under its lead)
  start where the name does. On a card of 640 px and less the rest of the first is behind the latest line, with what else
  the head holds (`LightOverdue`). `tests/e2e/browser/thread-light-narrow.spec.ts` reads both widths.
- **A Request** (`thread-light-request.tsx`, `RequestCard.tsx`): its name in bold, a line between two. What he is through with is one
  row, "Acknowledged", under the name and over all the rest, never between his question and the answer to it. Under every Request stands
  one field (`open-reply.tsx`). Where a decision waits, its last option is that field; once he picked or acknowledged, the
  same row is the Request's own field (`OwnRowContext`, `card-field-slot.ts`) till he has written under the decision, so the press moves
  nothing. Words of his that say only the option he pressed are that option, marked: they are no message beside it.
  While another question of that Request waits, the field stays at the one he answered (its last row after a pick, the line under it
  after words of his), for the next sentence too, and what he writes there names that question and ends no other. Only with none
  waiting is it at the foot, under his words. "New request" opens a new Request, whatever waits on the card: it names no question and ends none.
  A question that comes while he writes there leaves his field where it is, with his words and caret: in a list it is drawn below,
  above a chat it waits behind "1 more waits on you" till he leaves the field or presses that key. The field he is in belongs to the
  question it stood at as he got into it, or to none, empty or not, for as long as his caret is there: what he sends leaves every
  question that came since open. What he sends from that field stands at the question he
  answered, before the next one, and the page does not scroll to it (`light-request.ts` `atTheirQuestion`).
- **Nothing the record holds is left out.** Every message of the thread is drawn, or counted in a line that opens it, and
  one he has not read, or is asked, is drawn with nothing opened. The keys, the foot's number, the bar's and the record's
  statuses are one count: `statusItemsOf`, each message once (`sweepAsks`). "No reply yet" is said where
  `status5.unanswered` says an answer is owed and nowhere else, on today's card too. The card's own last word is drawn
  once, as the message it is (`request-older-words.ts` `withLastWordOnce`). `tests/web/light-every-message.test.ts`
  walks all of this over made-up shapes in every view: a new shape goes in its `SHAPES`.
- **His words** (`thread-light-words.tsx`): a grey bubble at the right with their time in it. Over an answer he has not read they are one
  line, cut by CSS; a press opens them, and they stay so. The way to the chat is "Show in chat" in the `...` of the answer or the
  decision under them (`hisOver`).
- **Under each answer one row** (`thread-light-answer.tsx`): its time, and at the right Acknowledge; after his press Undo, and
  "Acknowledged" with the thin ring of its minute. A press on "Acknowledged" folds it at once (`foldStood`, `request-stands.ts`). A choice
  has no Undo: it went to the agent. The `...` (Snooze, Show in chat, Copy) shows under a pointer or the focus, and after a press on
  the message where nothing hovers (`light-menu-on.ts`).
- **A decision** is drawn one way, whichever of a card's it is: what the agent says, the question, one group of numbered
  options, his own answer the last of them, each with the time of its own message. His own answer is an option, so a
  pick goes alone: words he began stay in that row, now a reply to the Request, not sent. His pick has a check where its number stood,
  and the last row says "Acknowledged" at the right. A number key picks once every option is in the view, though the card goes on.
  One with no Request is a part of the card too, no box in it: its words and options start where the card's name does.
- **Every width from 240 px** by the card's own width: at 320 px and less a row at the foot of an answer is two rows from
  the start, its keys on the second (`tests/e2e/browser/thread-light-widths.spec.ts`).
- **Grey is an answer's own.** An answer is grey by its own status (acknowledged, or put aside), never by its box's mark; its
  Request's name and his words are not greyed with it. In a line he opened all of it is grey and says its time alone: no word, no key;
  the `...` of an answer there has "Mark unread", which takes back his press on it (`thread-light-answer.tsx` `past`).
- **All handled**, a card keeps its close key, and its head says no status. Folded, a card is one line (`thread-fold.tsx`): its name and its latest first, then what it asks and when
  ("Needs you · 5h ago"); the whole line opens it. The Tree keeps its own rows. `thread-light-gaps.spec.ts` presses all of these.
- **What he is through with** is one line at the card's top (`HandledKey`, `thread-light-foot.tsx`): an arrow and "Acknowledged", no
  number. It opens downwards to one line for each Request (`RequestRow`, `RequestCard.tsx`), and a press opens that one, whole with its own
  field; "Expand all", at the end of the line's row, opens every one. What he opened stands till he leaves. With one Request alone there, it opens whole at once. A Request he handles
  while he looks stays where it stands and is in that line the next time the card is drawn (`drawn-open.ts` HANDLED). Requests stand by
  the earliest of their messages (`request-runs.ts` `runAt`), so no press makes two of them change places.
- **Its foot** (drawn by `thread-card-boxes.tsx` under its Requests) is a field and "Acknowledge all N", N by the bar's own count of
  answers. The field is "New request" while several Requests are open, a plain one for the thread while none is, and none while one is:
  that Request's own field is where he writes, and "New request..." is in the card's menu (`FootFieldContext`, `card-field-slot.ts`). A long answer he has
  not opened is left out of that number and of the press, and its title says so. Its Undo says how many its own press
  read and stays while they are greyed; opens he long answers after it, "Acknowledge" has the seat and that Undo stands
  beside it (`thread-light-presses.ts`).
- **A long answer** (`thread-light-opening.tsx`, `long-answer.ts`) not read yet shows its opening, its first whole blocks
  up to about three lines (never through a sentence, a table or a list, never ending on "Here is why:"), and one key,
  "14 more lines". The key shows the rest in place, then says "Show less". Measured before the card's
  first paint and kept for the visit: a new width, a late picture or his reading it cuts nothing anew. What he opened is
  kept by the message's id until he has read it (`usePageViewOf`). Whole from the start: a short one (fewer than 4 lines
  over), a decision, one being written, one he is through with, one long paragraph.
- **Not opened is not read.** Only a press on that very answer reads it, or his words in a box of its Request (next). "Acknowledge N", a Request's mark, Enter and his
  words or choice elsewhere on the card name the others; "Acknowledge all before <day>" sends the ids of the answers that
  stood whole (`whole`), and the server leaves a card holding a long answer that is not among them
  (`src/core/org/long-answer.ts` `holdsUnopened`; a page that sends no `whole` reads as before). A jump lands on the
  opening; a search whose words are past it opens it for that drawing, once for each text he searches, so his "Show
  less" stands, and what a search opened is not opened by him. The day key sends nothing, and says no number, before the
  server has counted by `whole` (`POST .../older`): one without that route knows nothing of long answers, and the choice
  says it needs its update.
- **His words in a box reply to the whole Request** (a reply deals with all that stood there, so
  none of it should still wait to be acknowledged). Every message of the Request that box is in, as the card draws it,
  that stood there when he sent is read as his reply, and every decision waiting there ends with his words (one whose option
  they name holds that pick; the agent's line names each question that ended, by its id). Words at the foot of a Request name no
  question, so where they ended two, or one that had waited beside a question he answered before with no word from the agent since, they are the answer of neither:
  the page draws them as a message of the Request and each of those questions as "No longer asked", never "Replied"
  (`ended-for-none.ts`, read by `decision-ended.ts`, `decision-answer.ts` and the chat's cards; a card held at his press, which
  draws the question as it asked him, carries that verdict with it: `kept-question.ts` `Gave`). What came after stays his to read, and so does
  another Request. A question put after he began the words (`drewTo`) is not ended by them, in a box or in none, nor is a letter or a Board
  choice: it waits on, unless the send names it (`request-replied.ts` `askedSince`, `tests/core/org/words-begun-before-question.test.ts`). A press on an option, and words that are only the name of one, read the Request the same way but answer
  that one question alone: another decision waiting there stays (a choice must not leave the update over it still asking to be read).
  So does an option of a letter or a Board choice, and words in its own field, given on the card: the page says so with the answer
  (`threadDrewTo`, how far the card he pressed on went), and `held-thread-model.ts` `readWithItem` reads the Request. Answered in the inbox
  or on the Board, where he had not the card before him, the item ends and reads nothing else there.
  An option two questions waiting there offer is the pick of neither (`onQuestion.several`), or, typed in the field of one, of that one alone. His act on a reply, Acknowledge, and
  words in no box of a Request do what they did. Words in a question's own field, and in the Reply of one he answered, name that
  question by its id and are about it alone, whatever waits beside it: the Reply of an answered question sends the id of the message that
  asked it (`threadReply`; `box-reply-ref.ts` `answeredAskOf`, on a card in the chat `answeredAskAmong`), for only the page knows which
  question it drew over that key (a sentence right after a pick must never be stored as the answer of the question beside it). One place says it: `src/core/org/request-replied.ts` (`handledBy`,
  `hadBefore`; `tests/core/org/request-replied.test.ts`, `tests/core/org/words-after-pick.test.ts`, `tests/e2e/browser/words-after-pick.spec.ts`).
- **The field at the foot** (`thread-light-reply.tsx`) is a key drawn as a shut field until he presses it, then a field in the foot's own row,
  under the card's one draft key, so words he began are there however the card is drawn again. On a narrow card it takes
  all of the row, its end where the key ended, and the other keys go under it: opened at the very bottom of a phone, his
  press and his words scroll nothing, and a keyboard that comes up over it brings it into sight then. It names no answer:
  the message id `WHOLE_THREAD` (`src/core/org/box-ref.ts`), which no thread holds, so nothing unread is read by it,
  on a server of an older version too. On a card that waits on his decision it answers that question, if that question
  stood there as he began to write (`tests/core/org/reply-to-thread.test.ts`). The server's part of this is not behind
  the switch: on every look, a short "ok, thanks" typed in a box the thread no longer holds, or said to the thread as a
  whole, reads nothing (`src/core/org/thread-requests-write.ts`; until 2026-12-28 it acknowledged what stood unread there).
  Not behind it either: an answer the card drew or counted twice is there once, the older of two merged decisions says
  its own message's time, a closed card's unread answers are brought into view, and a head line ends at no "Mrs.".
  What he sent stands in the field's place, in the
  room it had, until the card is drawn anew and has it among its Requests; his next letter, or "Reply" beside it, brings the
  field again under it.
- **An answer that comes while he looks waits behind "New"** in the page's bar (`useLightBar.ts`; its arrow says which way the next one is, and a press draws
  it and goes there), so that nothing moves in his view. A card with no such bar over it, as the floating one, has the key "1 new" in its own head (`thread-light-news.tsx`). The rule is `news-later.ts`: the card draws the thread without the replies that came since, with the
  summary, latest line and question it had before them, and with his own words, his presses and every status as they are now.
  `useNewsLater.ts` says when: the card is in his view and the page is too. It is given the thread where `replaced-words-later.ts`
  is, in `ThreadItem` and `ConversationList` (there for the one item the answer came to). The key, the card out of his view, the
  page hidden, the card folded or drawn anew: each lets go, and all of it is drawn. A page at rest
  reads its threads as he comes back, so an answer stored before he came to the page waits for nothing. Only the drawing waits: the bar and the tab count
  the thread itself, and the next press of a bar key shows what waits, then goes to it. No press on the card reads it, for the card
  has no box of it, so the foot says "Acknowledge 2" without "all", and its title says what stays unread. A decision waits the same
  way ("1 new, to decide"); where it took the place of the one drawn, that one says "Asked again" and its options are off ("No longer asked" where
  the question was taken back). Words
  being written on a card he already had in view wait too, till they are stored. A card in the chat is one reply and never grows, so
  it has no such key. `tests/web/news-later.test.ts`, `tests/e2e/browser/thread-light-new.spec.ts`
- **An answer he has not had on his screen is read by no press on several**, on every look of the card (`had-on-screen.ts`). One that came
  while he reads another, and one that stood under the view from the start, are the same case: "Acknowledge all 2" of a Request,
  "Acknowledge 3 requests" of the card, the foot's key and Enter leave it out and do not count it; its own Acknowledge reads it. The card's
  key leaves out a whole Request that holds one. Once a line of its words has stood in the view for a moment, as painted, clear of the
  pinned names and rows of keys, it counts like the others: what a list draws on its way back to his place does not. It joins the set that
  holds the long answers he has not opened (`long-answer.ts` `useUnopened`, `useLeftOut`), so a key that reads several asks one set. Where
  fewer than two are left to read together that key is not there, nor any room for it: one that comes takes no width of the Reply field. On
  today's card, which draws an answer as it comes, the head says "1 new" of what came since the card was drawn (the same `NewsKey`), and a
  press goes to it. On the lighter card, once its head is over the view, the bar says it beside the card's name (`ThreadLightWhere.tsx`).
  **His pick and his Reply go by the same record**, in the list, the Card view and the chat: what stood on his screen of that Request before
  his act is read with it and greys at once; what did not stays unread and keeps its key; another Request is not touched. The send says how
  far the card went and names what of it was not on his screen, in one field (`drewTo`, `src/core/org/box-ref.ts` `drewLess`; the page fills
  it in `words-begun.ts` `hadTo` from `notHad`), and one rule reads it on the page and on the server (`request-replied.ts` `hadBefore`). So
  a message is grey or has a key, never neither: a card of the chat he picked on greys, or keeps the Acknowledge of words that are another
  Request's in the decision's last row (`tests/web/light-every-message.cases.ts`, "grey or with a key"). "Acknowledge all before <day>"
  reads by the day, as it says. `tests/web/not-on-screen.test.ts`, `tests/web/reads-several-guard.test.ts` (each place that reads several),
  `tests/e2e/browser/thread-not-on-screen.spec.ts`, `tests/e2e/browser/thread-pick-greys-seen.spec.ts`. In the Card view a press while
  words came on the card he is on goes by the record too (`newsUnseen`): one that closes the question or reads several shows them, and
  counts once they have been on his screen. An option counts at once: it answers that one question, and the new words stay unread.
  "1 new on this" in its bar is of that same record, so it goes as the "1 new" in the card's head does, and words that come in his
  sight are called new by neither.
  In the chat each act is of the one card he does it on: a card is known by its row's message id (`chat-thread-card-model.ts` `pressKey`),
  for two rows can carry one time. A click or a key there marks the task read, but not while a reply's card stands under his view that has
  not been on his screen (`unseenBelow`), so the message box goes on saying "New reply above, not read yet"; what stands behind the glass
  of that box is not on his screen. `tests/e2e/browser/chat-card-below-unseen.spec.ts`. A card that asks him keeps its question, its
  options and its line while it is on his screen, though a newer card of its thread asks the same below (`chat-card-ask-held.ts`, by the
  question's id); once it has left, the newest one alone asks. `tests/e2e/browser/chat-card-asks-while-seen.spec.ts`
  Where the chat shows several questions of one thread, each waits on the card of the turn that put it, with its own options, and keeps his
  own answer there; no card draws another one's (`kept-question.ts` asksNamed). `tests/e2e/browser/chat-card-says-as-server.spec.ts`
- **By conversation** (`thread-light-conversation.tsx`): one quiet line over the Request's title (its thread, that
  thread's latest, the thread's menu, whose "Description and tasks" shows them in place:
  `thread-light-item-details.tsx`); the foot only where the Request holds more than one answer, for
  those answers alone; and "WIP", "Snoozed" and "Done" as lines at the end (`time-for-him.ts` LIGHT_RESTS), what he put
  aside counted nowhere as his, and what waits in a thread under the group the List has the thread in (`restOf`). A thread has one
  field over all its items, in the one he opened it in; once that one is a line, in another that stands whole. What he is
  through with is folded as the List folds it (`time-handled.tsx`): one quiet line where it stands, neighbours of one
  thread one line together, "Acknowledged" and no number, which opens to a line each. One with words he began, or a picture alone,
  is never a line (`wroteIn`; words to the whole thread are in the thread's first), and what he handles while he looks
  stays as it is till he is back (`tests/web/time-handled-lines.test.ts`).

**A decision's words** stand whole in its box, whatever line the card's head has (`thread-decision-box.tsx`; every other
answer still leaves out an opening its head says). Where a sentence ends is read by one reader (`src/lib/sentence-ends.ts`,
over `Intl.Segmenter`): "Hello Mrs. Alice," is no "Hello Mrs." and the rest, on both looks (`tests/lib/sentence-ends.test.ts`).

**The bar over the list** (`ThreadLightBar.tsx`, `useLightBar.ts`, `thread-light-bar.css`) has two keys in place of
"n need you": "2 to decide" and "8 to acknowledge". They count messages, not cards: what the cards of the one number
(`sweepCount`) hold for him by the one status rule (`thread-sweep.ts` sweepAsks over `statusItemsOf`), a long answer as
one, a thread that By conversation draws as several items once, and his press at once as it greys (`thread-pressed.ts`
asksLeft). Their sum is every answer he has not acted on; the tab and the rail go on saying the number of cards
(`tests/web/threads-one-number-guard.test.ts`). A press goes to the next answer of its kind and round again
(`light-bar-land.ts`): its title and his words right under the bar where the answer is in sight with them, else the
answer itself; the arrow turns up when the next one is above. While the black mark stands on the answer a press
brought him to, that key says which one it is, "3 of 8 to acknowledge", by the same list the walk goes through (`turnOf`), and
the plain count again once the mark goes; the key is as wide as its longest words from the start. A key with none left keeps its seat, empty, until he
leaves the page and comes back. "Clear all, handled only" is the greyed cards' own Clear all, in a room kept from the
start, then its Undo in the same seat. A row of 640 px or less has the keys of the views first (By thread / By
conversation as one key with a menu, `TimeWayMenu.tsx`) and the counts last, and only the counts stay at the top.
The groups for him have a heading that is read out and not drawn, so they are never folded; every other group is one
quiet line, "WIP · 1" and its chevron.

**Where he is** (`ThreadLightWhere.tsx`, `light-where.ts`): once a card's head has left the top of the list the bar says the
thread's name, and "Request 2 <title>" once that title has left as well, while the card fills a fifth of the view or more; both
are gone when the head is back. In a wide row it stands between the counts and Clear all; at 640 px or less it is one line
of 30 px right under the bar. It is drawn over the list, so nothing in the list moves for it, and its room is in the bar's own
height for every jump (`thread-list-bar-model.ts` `BAR_LINE`, `barPinnedPx`; what is covered at this moment is `barEnd`, asked
through `thread-focus.ts` `barEndOf`, never the bar's own bottom). It is read by one hit test, in the one look a frame the bar's
keys take. A press opens a menu: "Top of this card", then each Request of it that waits for him with its counts, gone to as
the keys go (`tests/e2e/browser/thread-light-where.spec.ts`).

**A message of his that was not sent** (`not-sent.ts`, `NotSentRow.tsx`, `light-bar-lost.ts`): under its field stands "Not
sent" with Retry, which sends what the field holds now, and Dismiss, which drops the words and pictures. That it did not go
is one record beside the field's draft (`<draft>:failed`), so it is said after a reload too, goes with the words when they
move to another field, and ends as he sends, empties or dismisses them. The bar counts those records of the threads in the
list in a red key after its two, "1 not sent", which goes to each in turn and reads and sends nothing; with none there is no
key and no room. In a row of 820 px or less it stands in the place of Clear all, and the Organize menu has Clear all meanwhile;
one of 640 px or less draws no arrows (`tests/web/not-sent.test.ts`). A chat card's own field is not counted:
it is in no list. An option that did not go is said on the option, as before.

**The keys act on the marked answer** (`thread-sweep-frame.tsx` `markedIn`): while the black mark a key of the bar put on an
answer stands there, Enter acknowledges that one alone, once its own key is in the view, and the numbers choose among that
question's own options alone. On a marked question Enter reads nothing and the bar says "Nothing here to acknowledge", in a line under it over the list; on a
long answer he has not opened, "Open the long answer first". After such a press the page goes on to the next that waits,
marked as well, and its keys come on a moment later as on any landing, on the same card too. With no mark they act on the
card as before. The card's foot no longer says "Enter Acknowledge". Before (2026-12-28) Enter on a marked question
read the other answers of its card, those out of the view among them (`tests/web/light-marked-keys.test.ts`,
`tests/e2e/browser/thread-light-bar-keys.spec.ts`).

**A card in the chat** (`web/src/components/sessions/chat-card-lighter.tsx`, `chat-card-request.ts`, `chat-card-handled.tsx`,
`thread-light-chat.css`): `chat-thread-card.tsx` goes on saying what the card is and what a press does; the lighter one only
places it. A thin border and no ground. The head has the Request its stored reply stands under, in bold, then the thread's
title in grey, which opens it (on a narrow card under it). The words it answers stand over it on one line, where the chat does
not say them right over the card (`chat-card-reply-model.ts rowOver`). The answer is whole, with a red dot and no word while it
is his to read; its row has the time, `...` and Acknowledge, then Undo and "Acknowledged"; his field stands under it. A decision
that waits has its own field as the last row, and no second one; a pick puts the card's field in that row. What he writes from
the card is a bubble on it, and the chat's own row of that very send is not drawn beside it (`RowsAway`), the card folded or not. The
row is known by the send's id alone (`rowOfSend`), never by its words; one with no id, one of several sends, and one that failed or
waits in the queue stay in the chat. A jump to a row that is out goes to the bubble. A card he is through with
is one row, "Acknowledged" (a question that ended by itself: how, and it folds only once he saw it), together with his words right over it: from the start when the page opens, and for one he pressed on
this page after the stay's minute, once it is out of his sight and the chat stands still; one whose threads came late, and one he
picked on while its turn went on, count as done on this page. The `...` has Snooze, Copy and Rename thread (`CardMenuRows`,
which a decision's menu takes too). The latest line, Description, tasks and parent thread are on the thread's own page. A card
that only says the work goes on keeps its one row.

### On the phone

The same switch turns the Threads page of the iOS app into a page that reads like a chat (`ios-native/Walnut/Views/Org/OrgLight*.swift`).
With it off the page is as before.

- **What a card holds** is worked out once, before any view (`OrgLightCard.swift`), and put together by Request
  (`OrgLightRequests.swift`, pure): the Requests that are handled whole behind one line, then each live one with its title, a
  line for what is handled of it, what waits, and its box. Which Request a message is in, and what it asks, is the server's word.
- **What handled answers do**: they grey where they stand, with Undo and a ring of one minute. `OrgLightPage.foldsHandled` folds them
  after it, only while nothing that goes or comes with that is on the screen; the word "Acknowledged" beside Undo folds them at once.
- **A choice can be taken back** for ten seconds, here and on the chat's cards: it waits on the phone and on disk (`OrgHeldSend.swift`, the Card
  view's engine too) under one name per question, so every screen that draws the question shows it. Undo gives the row its words again.
- **What a press reads beside it** (the other answers of its Request that were on the screen) greys in the same frame (`OrgLightBeside.swift`,
  by the server's own rule, `OrgThreadItems.reach`) and waits again where the server did not take it.
- **An answer being written** grows at the end of its Request (`OrgLightLive.swift`), with the keys' room empty. Saved, it stands where it grew:
  the page does not hold it back as new, and cuts neither it nor the message over it.
- **What counts as seen**: the last line of an answer on the screen (`OrgHadOnScreen`, marked at the end of `OrgLightBox`'s answer). One cut to
  its start ("N more lines") has no last line, so "Acknowledge all" and what a press reads beside its own answer leave it out. An answer's own
  Acknowledge reads it at the first press, cut or not. Words on an answer not had to its end leave it unread, by one rule for the list, the Card
  view and the chat's cards (`OrgHadOnScreen.ref`): they name the reply's place and no reply (`OrgThreadBoxes.Ref.unread`, server NO_REPLY). Words to the thread as a
  whole name `Ref.wholeThread` (server WHOLE_THREAD).
- **What comes while the reader looks** (`OrgLightPage.comes`): one that would move something on the screen waits behind the "New" key and is
  drawn once its place is off the screen, or on a press of that key.
- **Where words are written**: one box under each Request (`OrgLightField.swift`), the last row of a question's choices
  (`OrgLightOptions.swift`, the Card view's too), and a box for a new Request at the card's foot. Each keeps its own draft. A choice the reader
  presses takes what stands in that last row with it (`AnswerFields`). What the words are for is fixed with the first of them, or as the mic
  starts, and kept beside them (`OrgLightWriting.swift`), so a draft opened again answers what it was written for. A box that is in use
  (`OrgLightCard.usedKey`) stays mounted in its place, and nothing that holds it folds (`OrgLightCard.Request.inUse`), whatever comes to the
  card. Words left under a question stay with it: in the box of the row it has by now, or in the card's own where it is gone
  (`OrgThreadFollowUpDraft.follows`).
- **The chat's cards** (`Timeline/TimelineCardLight*.swift`) draw the same parts: the choices, the outlined box, the row of time and keys, the ring,
  the line of handled ones. Another question of a thread than its one says what it asks there, with "Open thread". A card being written has the
  room of a Request's title from its first word on. They fold one at a time, each looked at on the screen as it is then, and never one the
  server has as unread. While a box is open the chat's list holds still for that box (`TimelineCollectionController.cardBox`). Whether a row of
  the chat is a message that stands on a card is one rule with "Show in chat" (`OrgLightChat.off`): by the send where both know theirs, else by
  the words and the time.
- **At the largest letters** the keys of an answer leave the line of its time, and stand under each other where "Undo" and "Acknowledged" do not
  fit beside each other (`OrgLightKeysFit`, which the chat's layout measures with too).
- **Artifacts** (experiment `artifacts_shown`; `Stores/ArtifactsModel.swift`, `Views/Artifacts/`): the tag at the end of a card's grey line, the task
  page's row and the list behind both read one model. A page sends one request per task for all its open threads, once it has read them, and
  again when their links change or the network is back after a failed one; a newer answer for a thread is never replaced by an older read's.
- Tests: `ios-native/WalnutTests/OrgLight*Tests.swift`; the walk with pictures is `ios-native/WalnutUITests/ThreadsLightUITests.swift`.

## A leader hears of his answers below it

When he answers a thread of a task below a leader (Main, a VP, a lead), each open leader above that
task that keeps Threads gets one line per answered thread on its next message
(`thread-reply.ts` tellAbove, `thread-answered-notes.ts`). An experiment that told the nearest
leader his words in batches instead, and listed every open thread below on its Threads
(`threads_below`, 2026-12-08), was removed on 2026-12-18; a choice of it left in config.yaml, and
its `org.below_notice_*` keys, are ignored, and a notice it held still goes out with the held notes.

## A readable version of his request (`threads_request_readable`, removed 2026-12-28)

A small model rewrote his long or other-language requests as a title and a summary in his own voice. It had not seen the
work, and no screen showed the result any more. The agent titles each Request itself (`request-titles.ts`). A version an
older Walnut stored (`readable` on a request) stays on the thread unread; the switch is a retired key
(`RETIRED_THREADS_EXPERIMENTS`) and its usage source keeps its name for older rows.

## No small model speaks or judges for an agent on Threads (2026-12-28)

Walnut asked a fast model to place threads under a parent (`threads_layers_auto`), to rewrite his requests, to describe a
card and count unfinished ones, and to close, merge and combine cards for the Organize key. That model never saw the
session, so what it wrote read as the agent's own word and was often wrong. All of it is gone. The agent that keeps the
Threads does it in its own turn, where it knows what is over and what belongs together; code still decides from records
alone (ids, states, counts, times). Guard: `tests/core/org/org-fast-model-guard.test.ts` (no file under `src/core/org`
calls the fast model).

## Requests by status: what the server keeps (the screen `threads_request_view` was retired 2026-12-20)

The screen that listed each request by its status, with its replies as named cards (A1, A2), was an
experiment of its own, off by default and never turned on by "Every experiment on". It was retired on
2026-12-20: the web code behind it (`OrgRequestView.tsx`, the request cards, their stay and their old
cards section) is gone, and the cards are the only Threads list. A saved `threads_request_view` is a
retired key (`RETIRED_THREADS_EXPERIMENTS`): it reads off for every client. The phone never read it.
The doors below are not behind that switch and stay, for the API and for sessions.

- **Acknowledge by name**: `ack_replies: [{req, node?, name}]` (PATCH of a
  thread, additive; `thread_update` takes it too, a session's on his word only), and the requests layer
  marks exactly those replies acted (`thread-requests-write.ts actOnNamed`; never a decision). It is one
  act: the same write reads the old entry filed as that reply (its time, or the nearest at that turn's end) while it is unread
  (`thread-requests-ack.ts namedRepliesRead`, joined to `ack_answers`), so the phone, the counts and the
  tab dots follow; the last unread entry so read is his Acknowledge of the card, as on every card, so
  one reply's Acknowledge can close the whole thread (kept: the old card closes the same way, and a
  closed thread's requests are Done). By
  the old rule his later message reads an answer, so the old entry is often read already: then only
  the request is marked. His press is recorded for its Undo (`unack`) with exactly the names it sent,
  `#<req> <name>` (`<node>#<req> <name>` for another node's number), and the Undo takes back both
  layers. A name no request holds (a stale page, a request moved away, another node's number) is told
  in the answer's `skipped` (`no_message`), and a press none of whose names any request holds is
  refused 409; a name read already is quiet (a double click). A session's press marks only what the
  old rules let it read (an old entry unread now, never holding words he must read himself: those are
  told `he_has_it`, the rest marked, as `ack_answers` does); naming nothing it may read is refused. A request not numbered yet names the entry the old card holds for it
  (`ack_answers`).
- **Request statuses from the old groups** (the retired screen's groups, kept for the statuses the
  status lines read; QA walk 2026-12-09 on a copy of real data; `thread-requests.ts openThreadStatus`, guard `tests/core/org/thread-request-old-groups.test.ts`,
  which enumerates every old group, reason and thread state from the source). The newest request of
  an open thread is the one its state speaks for; older requests keep their own status. A thread
  still open never puts its request into Done only because it waits on someone else, and nothing
  the old list showed by default is hidden by default. Old group (reason) to new group:
  - Needs you: Needs you (a decision that stands, or the node says it waits on him with no decision
    stored: Needs you even when he read its words), Needs you while a reply is unread,
    unless a decision is held on it (choices, or a task's held ask read onto it; not its request
    line alone): Needs you then.
    When an older request holds the decision, a follow-up after it keeps its own status: one Needs you.
  - Results (`read`: unread reply, result in): Needs you while a reply is
    unread; In progress when its only new words are ones a wip or snoozed line said were nothing for him (no card
    by the new model) or a summary line the old list read as news; a thread of a task below or one
    an approval waits on: the old cards' section.
  - Working (node working, placed in Working, the node's word): In progress.
  - Working, one of its tasks working (threads_working_by_task): where the same thread goes with
    nothing at work, since the new screen reads the stored thread, never the task list. A pending,
    new or working one reads In progress anyway; a result he read, or one acknowledged and not
    placed in Waiting or Working, reads Done (both folded, as Working was). A task below's: the old
    cards' section.
  - Waiting, handed to a team or something outside (`pending`), placed in Waiting after his
    Acknowledge, none of its tasks working: In progress, never Done; the node's first post or a
    summary line is no news there (as the old list read it), so only unread words under his own
    message (a result, or news while the work goes on) read Needs you.
    Before this rule a result he read read Done there, and an unread update Needs you.
  - Waiting, its decision asked in a task: In progress (the task has it), Needs you while the
    decision stands here.
  - Waiting, a result he has already read, or placed to close after his Acknowledge: Done (the
    old group was folded too; nobody else has the thread).
  - Waiting, snoozed: the Snoozed list. Waiting, a task below's thread (a completed task's row
    listed for an unread answer to his reply too, never as his decision): the old cards' section.
  - Acknowledged (the node deciding): Done (his Acknowledge read it; it moves to In progress if the
    node places it in Waiting or Working).
  - Done (finished kind): Done once read, else Needs you. Closed and Archived: Done.
- **A follow-up on a request** is that request's box naming the reply name `A0`, which no reply holds:
  the box is kept whatever `threads_box_input` says (a named box always is, `thread-capture.ts boxFields`) and reads nothing, so his words are a new request that
  says "Follow-up to #n" and no reply or decision of #n is read or answered, on both layers.
- **Words typed in a box are no choice in words** (round 4, D1): kept or refused (filed late, box input
  off, a box the thread no longer holds), the old layer reads them as a question on that box and keeps
  the decision waiting, so the requests layer does too (`askNamedBy` skips `inBox`); only the
  decision's own field (`boxAsk`, `reReplies` naming it) answers it, and that answer reads the old
  entries its box names as every box does (D2). A decision he kept open is taken back only by an
  answer the node wrote in that write, never one stored before and filed by a write of his (D3).
- **Branch out** (with `threads_layers` on; `src/core/org/thread-branch-out.ts`): a request that is not
  its thread's first moves with its follow-ups into a new sub-thread through the split door with
  `request: true` (`POST .../split`, op `thread_split` `request`; refused 409 for the first request, a
  moving set holding a decision waiting on him, or `threads_layers` off). His
  words sent as a Reply whose box also names `BRANCH_OUT` (`Z0`, `box-ref.ts`) are filed as that Reply,
  then moved into a sub-thread under the thread (`branchOf.from`). A server says it does this by
  `thread-branch-v1` (`THREAD_BRANCH_CAP`) in its config's `sendCapabilities`. A session branches out
  from a point with thread_create `branch_of`.

## An answer older than his message (`threads_one_matter_open`, 2026-12-08)

A reply written over a minute before his message is never filed as its answer (`thread-answer-write.ts
answerPredates`, inside `fileAnswer`, the one rule every answer write passes): his message reads as
unanswered until a reply after it. A letter's answer is dated by its letter and is exempt. What is
already stored stays. Until 2026-12-27 the same switch also wrote an agent's new thread on an open one that
named the same link or ticket; two matters can name one link, so a new thread now opens as asked, and
its answer lists the task's other open threads.

## Threads in search (`threads_search`, 2026-12-09)

- **What is indexed**: one document of kind `thread` per request (`src/core/search/thread-docs.ts`,
  read through `requestsOf`, so a thread written before numbers is found too): the thread's title in
  the title column, his words in the summary, every reply under it (and the thread's summary, under
  the request it serves) in the note, and in meta the agent's name, `Request #n`, the status and
  Closed. A merged or moved thread's pointer has none. Key `<node>/<thread>/<first message id>`
  (`opener`, `thread` for the other two shapes).
- **Where**: an index of its own, `~/.open-walnut/cache/thread-search.sqlite`
  (`src/core/search/thread-search-index.ts`), never the shared `search.sqlite`: every document of an
  index counts in its corpus statistics, so threads in the shared index moved the ranking of every
  task, memory and session search (measured on a copy of real data, 2026-12-09), and a search that
  does not ask for `thread` now reads exactly what it read before (proof:
  `tests/core/search/thread-index-isolation.test.ts`). The same library and ranking; keyword at once,
  meaning once its vectors are in, with the shared index's model (a borrowed embedder: no second
  model, one query embedding for both, the rescore read in the shared index's query worker). By
  meaning finds a thread that shares no word with the query too: the thread index's own recall
  reads its newest 5,000 documents' vectors in that worker (`BORROWED_RECALL_MAX_DOCS`). Until every
  thread document has its vectors, a thread search's answer says so (`partial`,
  `threads_meaning_pending`). The vectors come from the shared index's vector walk: at the end of each
  pass, paced by its own pause (memory pressure, free memory, CPU), and the passage worker is
  released once for both; a thread write never starts an embed. Derived from the thread files and
  machine-local (`cache/`: never synced, never backed up).
- **When**: the one threads write tells `src/core/org/threads-written.ts` after it stored
  (`mutateThreads`; guard `tests/core/search/thread-index-guard.test.ts`); the node is re-synced
  (`src/core/search/thread-index.ts`): its documents upserted, every other key of the node removed,
  so a merge, a move, a split, a delete and a numbering all land with no case of their own; the sync
  yields to the event loop every 50 documents. A sweep
  of every node runs at start, when the switch flips, and with the 10-minute file sweep; a fresh or
  version-wiped thread index is written whole by the next sweep.
- **Search**: result type `thread` with `thread: { node, threadId, req, messageId, status, closed, done, at }`
  and `taskId` the node. `GET /api/search`, `GET /api/v1/search` and the `search` op accept it; their
  default stays task, memory and session. While the switch is on, the phone search layer (a Threads
  group) and Home's task panel search both ask for it in a request of their own beside the task and
  session request (`web/src/api/thread-search.ts`: a few request rows per thread shown, cut after one
  row per thread), so thread rows never take a task or session row's place, a companion forwards
  only that request, and an older Mac that refuses the type fails only the threads. Home offers a
  Threads filter beside Include completed (kept with `usePageView`, `home.searchThreads`; on, the
  list holds `ThreadSearchRows` in every view, Recent too: title, `#n` and the agent, the matching
  words, Closed or Done; a failed request says so there with a Retry). A hit opens the node's Threads at the thread through
  `useOpenThread` (not at the request: the opener takes a thread only).
- **Inside an agent's Threads view** (`web/src/components/org/ThreadsViewSearch.tsx`, state in
  `useThreadsViewSearch.ts`, mounted by the pane beside a chat, Threads only and the Org rail's
  Threads tab; guard `tests/web/threads-view-search-guard.test.ts`): the same request scoped to what
  the view lists (`within=`: the node, and `<task>/<thread>` for each thread of a task below it
  lists), All agents lifting the scope. Off a phone layout the field always shows, one line under
  the view's bar, lined up with the cards' edges, and never takes the focus by itself
  (`searchFieldOpen`, 2026-12-16), over a view with no thread too; on a phone a key in the bar opens it. While it holds words a layer covers the
  list, which stays mounted and untouched beneath, and the list comes back where it stood when the
  words go (`threads-search-place.ts`). What comes and goes above the list's box (the hits' head
  line) is paid once: where the list is held in the window (`useHeldInWindow.ts`, on with
  `threads_keys_below`) that hold scrolls the box for it after layout, so the search has it pay first
  (`payWindowShift`) and puts back only what is left, nothing for the same move (2026-12-24:
  both paid, and the list stood 32 px lower after every search; walk
  `tests/e2e/browser/thread-place-kept-search.spec.ts`, every view and surface, the switch on and off).
  The last answer and a failure go with the words, so the next
  words never start under another search's hits. Where the cards list draws:
  - **The hits are the cards.** Each hit the view holds is its real thread card, in the answer's
    order (the server's rank), in one ordered list: the list draws them itself through a portal into
    the layer (`threads-found.tsx`). The keys on a found card act on the thread as in the list
    (Acknowledge, Follow up, fold, Conversation, menu). Its reply box shares the draft's text with
    the same thread's box in the list; attachments not sent yet stay with the list's own box, never
    the found card's. Another agent's hit is a row under "Other agents" that opens where it is kept,
    and a hit whose thread the view no longer holds is left out. The count says both
    ("5 threads, 2 in other agents", `foundCountLine`); its plus and the "Showing the first" line
    follow the answer's own `more`.
  - **The words are marked on the card itself**, with the CSS Custom Highlight API, the card's DOM
    untouched (`threads-found-marks.ts`, the name `walnut-threads-found`, its one rule in
    `highlights.css`); the marks are read again when the cards' text changes, one pass per frame. A
    card whose visible text holds none of the words (the match is in a message under its folded
    Conversation) has one quiet line above it with the words around the match; the same pass decides
    it, so the line never flashes above a card that shows its match. A hit whose card draws nothing
    (he just took it away) shows no line. Where the API is missing nothing is painted and every
    found card keeps its line.
  - **The hits cover the list once the first answer (or a failure) for the words came.** Until then
    the list stays on screen and usable, the field's ring says a request runs, and off a phone the
    head line (the count, All agents) comes with the hits, so nothing moves at the first keystroke.
    The list's place is read as the words come and again just before the hits cover it (a scroll of
    his in between is kept); the ending gives that place back. A list not read yet is never covered.
  - **A jump from outside the search ends it**: a chat's thread line, a card's parent link or the
    top card's "read whole" (`askThreadFocus` with no `search` mark, `outsideAskSeq`) clears the
    words so the card it asked for shows. That ending owes the list no place: the jump's own scroll
    places it.
  - **A covered card is not his**: the list under the hits is inert, so a send's focus never lands
    in its copy of a card (`ack-stay-focus.ts` `boxPressOf`).

- **Off**: no thread is indexed or found, and the sweep deletes the thread index's file.
- **A follower** (the cloud companion, a server on a host) holds no thread index: its search copy is
  of the shared index alone. Asked for `thread`, the companion's console asks the leader while it
  answers (`web/routes/search.ts`, the forward its copy uses for what it leaves out); otherwise, and
  on `/api/v1/search`, it finds no thread and the answer is marked `partial` (`threads_not_here`).
- **An older release** never opens `cache/thread-search.sqlite` (it does not know the name), so the
  file sits unused in `cache/` until this version's next sweep; it never asks for kind `thread`.

### A session's merge says what it leaves open (2026-12-24)

A merge moves his messages, the answers, and a decision while its thread still waits on it. Anything
else that was open (a decision he wrote on but did not make, a question, a reply owed to someone, work
going on) was known only to the session, and the title he would look for left his list. So
`thread_update` `merge_into` takes `left_open`: what is still open there, then its context, or "none".

- **Who must say it**: a session that merges a thread it wrote on (`needsLeft`). His own message nobody
  answered moves whole and stays unanswered on the kept card, so nothing more is asked; nor is it of a
  merge he makes. Without it nothing is merged and the refusal names the call and why. A merge the
  model refuses for another reason gets that refusal only.
- **Where it is written** (`leftWrite`): one ordinary message of that session on the kept card, what is
  left first, `Merged in: [<old title>](thread:th-...)` last. The card reads working (one that others have stays
  with them), never answered: an answered card closes once he read it. On a card that waits on his
  decision it goes under that decision's words, its question and buttons as they were. It is filed under
  his message that came with the merge, so it answers no other question on the card. It copies no result
  under it (since 2026-12-26): each is a message of its own there.
  While he has not read it, it is a result for the next merge, though its card reads working: it keeps its
  place on top, and what joins is a message beside it (`thread-merge-carry.ts` `leftUnread`).
  It is a write after the merge, not part of it (a move files no reply); when it fails, the answer
  says so with the words. The task that holds the kept card, when another merged, is told.
- **Every merge writes one ordinary message on the kept thread** (`merge-message.ts`: a thread
  holds only messages, so a merge is no special thing on it). `mergeOf` on it names the thread that came in; nothing reads
  that out of its words.

  | The merge | Its message |
  |---|---|
  | a session's, with something in `left_open` | those words, then the old title as a link; unread |
  | a session's with "none", or of his words that move whole and unanswered; a card line's `merge=`; his own; Organize's; one Walnut makes of two cards | `Merged in: [<old title>](thread:th-...)`, acknowledged from its own time (`acted` done), so it folds with what he is through with |
  | a chat message Walnut filed onto the card, or one moved there | none: no thread of its own came in |

  The second changes nothing else: status, line, title, latest words, a waiting decision and what is unread stay. The merge's
  Undo takes the message off.
- **The card draws no line of its own for a merge** (web, 2026-12-28): the Undo is on the merged thread's own row among the
  closed ones (`MergedThreadRow.tsx`), and the line under the card's title never names a merge. A link to a merged thread,
  clicked on the card it went into, brings what came from it into view there and marks it (`thread-merged-show.ts`).
- **Asked of nobody**: `left_open` for a card line's `merge=` that quotes his words asking for it, Organize's own merge and
  Walnut's joins of a chat message. Code: `src/core/org/thread-merge-left.ts`.

### A merge reads nothing for him (2026-12-24)

His Acknowledge, his later message and the known mark on a card read what stood on it at that moment.
What a merge brings to that card later is read by none of them, so as much is unread after a merge as
before: a moved message says when it came (`mergedAt`, read by `joinedCardAt`), a summary put on top
unread does too (`replyJoined`, tied to that `reply` by its digest), and neither changes the time the
words were written. What he had acknowledged on the moving card comes along as a mark on each answer
(`ackAsMarks`). A merge made before carries neither mark and reads as it did. The phone has the same
rule (`OrgThreadEntries.swift`), held by the shared cases (`tests/fixtures/thread-one-thing/cases.json`).

Such a result is kept under the summary as its note, and it is read by an Acknowledge that stands for
it, never by one of other words (`joinedNoteUnread`). Where the summary is an answer of its own, or the
decision he is asked, the result is an entry and a box of its own (`thread-card-entries.ts` `joined`):
folded under a decision it read as acknowledged, and his choice took it off his sight. His choice reads
the decision and its Request (`choice-reads-seen.ts` `decisionReads`, `request-replied.ts`).

A card whose own work goes on stays working when an unread reply joins it: as answered it would close
once he read that reply. A result that is in the summary alone (a card the node opened) still makes it
answered, the only state that shows such a result. Test: `tests/core/org/thread-merge-any-length.test.ts`.

### A merged thread is found by the title it had (2026-12-24)

A thread can be merged into a wider one while its question is still open. A search for its title then found nothing: the search has no
document for a merged thread's record, and the record is out of sight after its week. So a merge keeps the title
beside the id on the thread it went into (`OrgThread.wasBy`, `threads-model.ts` `mergeThreads`; a chat
message joined with no record and no title of its own keeps none), and the search has one document per
such title (`thread-docs.ts` `mergedTitleDoc`): the hit reads the old title, says "Merged into" and
opens the thread it is in now. Merges made before take the title from their record at the next start
(`thread-merged-ids.ts`), as long as that record is still there.

## A reply is linked to the threads its turn wrote (`reply_turn_threads`, 2026-12-09)

A turn the user did not start (a subtask's reply, a notice, a trigger, a background command ending)
often writes one of his threads and answers in the chat too. The thread line under a chat reply
(`reply_thread_line`) was drawn only for the answer to a message he sent on a thread, so that reply
belonged to no thread. With both switches on, the reply carries a line for each thread its turn
wrote, the same line and the same click (`src/core/org/turn-wrote.ts`).

- **How a filed row's link is kept today**: his message names its thread in the `threads` hint it
  carried (`reply-thread.ts threadOfHints`); its answer is the thread's `messages[].answer` (keyed by
  the row's time and first words) or the thread of the message it answers. Both are read when the
  rows are served (`reply-thread-index.ts withReplyThreads`).
- **What a turn's write keeps**: on the thread, `turnWrites`: `{ sid, at }` per write, the newest 30, with
  the ids of the replies it filed (`replies`; the turn's other answers there: `beside`), by the same write
  (`writtenByTurn`). A reply that takes another's place keeps its id (`tookIds`). A chat card
  is the reply its row names so, else the one that names the row (`write`); for an older mark, what was
  stored up to the thread's next mark. Never by its words (`chat-card-stored-reply.ts`).
- **Which writes link** (`linkingWrite`): a new thread, a new non-empty summary, or a state moved to
  answered or needs, on a thread that is not closed or moved by that write. Nothing else links: a
  close, a merge, `known`, `add_tasks`, `tasks`, a title, a watch, a snooze, an ack.
- **The doors** (`TURN_WRITE_DOORS`; guard `tests/core/org/turn-wrote-guard.test.ts` enumerates
  them from the routes, the thread ops and the card-line writes): `thread_update` (its own thread or
  a task's below), `thread_create`, `thread_split`, the card lines of the turn's last words at its
  end (`at` is the turn's end, so an end heard late still lands on its own reply) and the decision
  line the check before the end puts up, and a `human_inbox_send` update filed as a thread. Quiet, with why: `thread_file`, his follow-up, `thread_move`,
  `thread_parent`. A status answer's lines are not a turn's chat reply and link nothing.
- **Where a mark lands**: at read, on the reply (the last word row, an answer with words) of the
  turn it belongs to, turns split by the history's one turn rule (`turnStartsOf`, `spanEndsInAnswer`:
  a message delivered while a turn worked, or a Stop hook's sent-back note, stays inside it). A line is
  drawn only where that turn is known; whenever placing needs a guess there is none (`turnOfMark`):
  1. `row`: card lines name the turn's last streamed message; a row not among those served places
     the mark nowhere, never by time.
  2. `call`: an op's mark keeps its call's id (`x-walnut-op-id` carries it, `src/lib/op-call-id.ts`);
     the turn holding a tool row that shows that id (a re-run's `_call_id`, or output naming it), a
     row no later than 5 s after the mark (a later turn's `op_result` or re-run shows it too).
  3. `op`: otherwise the one turn holding every tool call of that op (a `walnut tools call` Bash row
     or the MCP tool) from 10 s before the mark to 5 s after it, when no other turn's rows span the
     mark and no later turn opened by the mark (a script or a background command of that later turn
     may have written it, also after its reply). No such call (a subagent's, a script's, a call that waited longer) is no line, never the
     next turn's call of the same op.
  4. by time (a mark that knows no row): the one whole turn within 5 s of
     the mark; two within it is none, so a host whose clock is off by a few seconds gets no line.
  By call, op or time, a mark earlier than 5 s after the first row served goes nowhere unless the rows
  begin at the session's first (a full history: `fromStart`), since a turn before the page may hold it.
  One read works its rows out once whatever the number of marks (`rowIndex`): each row's turn and
  time, one pass over the Walnut and shell tool rows for the call ids they show, and the rows of each
  op; no tool input is stringified.
  It holds after a reload and a restart; nothing is kept in memory. A served row gets
  `wrote: ReplyThread[]` (the threads besides its own `thread`) only on the web's history read
  (`turnThreads`); the phone's reads (`/api/v1/sessions/:id/history` and the transcript) do none of
  it and serve no `wrote`, as the frozen contract lists none. It is its own step in the read's time
  left: running out drops `wrote`, never `thread`. Linked, never filed: no answer is filed, no read
  mark, state, summary or order moves.
- **Every caller of a store writer** runs inside `writtenByTurn` on its own line or is listed with why
  it links nothing (`tests/core/org/turn-wrote-callers.test.ts`); a decision letter's or Board choice's
  held thread is listed as not linked yet.
- **A merge keeps the line**: the marks of a merged thread go to the thread the merge keeps
  (`threads-model.ts` `mergeThreads`, `mergedTurnWrites`: each once), with or without a
  record, and stay on the record too; the read follows every merge on a node and a merge made where a
  thread moved to (`movedTo.merged`), so a reply that listed the merged thread lists the kept one for
  as long as that one lives (2026-12-10: the merge dropped the marks and the reply lost its line).
  Every exported way the model takes a thread out of its place is listed with where its marks go
  (`tests/core/org/thread-stub-marks-guard.test.ts`).
- **Not covered**: a lead's write on a thread of a task below that was never on the lead's own
  Threads (no record there to follow): its mark is on that task's thread, which the lead's chat read
  does not open.
- **Not covered**: a thread that moved off the chat's node before the first row served, then was
  written by this session at its new holder, has no line. Its marks are on the holder's copy, and
  finding them would read every node a thread ever moved to on each chat read; a move after the
  first row (or a mark made here before the move) is still followed. No line, never a wrong one.

## Experiments that change Threads

`task_threads`, `threads_sqlite`, `threads_pop_up`, `action_needed_everywhere`, `top_thread`,
`reply_thread_line`, `letters_as_threads`, `threads_one_card`,
`brief_off` (all in `src/core/experimental.ts`). Settings lists none of the ones of Threads (`needsThreads`), only the switch named Threads: on, each reads its choice saved in config.yaml, else what its entry declares (`inThreadsSet`: on with Threads, or read as before; `threads_sqlite` is out of the set).

Five switches were removed on 2026-12-19. Three graduated: `threads_agent_files`, `threads_chat_first`
and `threads_explicit_open` (only the agent files his messages; his chat message is chat until it
tracks it; a thread for his chat is opened by one `thread_create` call). Their behaviour is
everyone's with Threads on, and clients are told they are on exactly when `threads` is
(`GRADUATED_THREADS_EXPERIMENTS`). Two retired: `threads_each_question` and `threads_matter_home`
(a chat message filed by a quote or by coming right after his last one). Their off behaviour is
kept, and clients are told they are off (`RETIRED_THREADS_EXPERIMENTS`). A choice of either kind
left in the config does nothing, except that one turned on still says the config chose Threads
(`threadsExperimentOn`).

Five more ended on, on 2026-12-25: `threads_kept_by_walnut`, `threads_reply_tag`, `threads_one_matter`,
`threads_reply_is_card` and `threads_requests`. The page and the
phone are told each is on exactly when Threads are (`THREADS_ALWAYS_PARTS`); a choice of one left in the
config is not read. No server code reads one since 2026-12-27: it asks `threadsOnNow`
(`keeps-threads.ts`), and the code of their off side is gone. The rules
tell every session with Threads to end its reply with card lines, so a Walnut with one of the first four off
dropped a decision such a line carried, and told nobody; and one without numbered requests kept a
decision answered in the chat under Needs you (`opener-answered.ts` reads numbered threads only).

The Threads plan of 2026-11-25 had parts that were each their own switch, one "Every experiment on"
never turns on (`ownSwitchOnly`), so each was measured alone. `threads_reply_tag` (the chat reply
carries one hidden line and is the thread's reply) ended on (above); `threads_related` and
`threads_one_id` were removed on 2026-12-20 (below), and the
thread check `threads_audit` was removed on 2026-12-18 with `threads_auto_merge` (below, under
threads_audit). More, measured alone the same way: `threads_close_settled` (a thread with nothing left for him closes by itself; below) and
`threads_done_group` (finished threads in their own folded group) graduated on 2026-12-25.
`threads_working_by_task` (2026-12-03: a thread whose task is working is Working, not Waiting; below).
`threads_one_matter` (2026-11-30, ended on, above): the reply that answers his message joins it
to the thread of its subject (below). `threads_merge_lossless` was removed on 2026-12-18, its carry kept for everyone.
`threads_line_words_current` (2026-12-01, its own switch too): a status line's newer words go on a
card above the result he has not read, and every line with new words that wrote nothing is told to
its session (below).
`threads_reply_is_card` (2026-12-02, ended on, above): the chat reply is the thread's card,
whole, under two titles, the subject and one line of what is newest (below).
`threads_close_motion` (2026-12-01, its own switch too; the hold 2026-12-04): a card that leaves a
list, or one answer he acknowledged alone inside a card, turns into a grey box at once (since
2026-12-05 his pick no. 5: solid grey with still diagonal stripes, nothing of the card showing through,
and after his Acknowledge a one-line label "Acknowledged · <title>" at its top left, "Acknowledged"
alone inside a card: `web/src/components/org/ack-box.ts`), stands still
in its place for 3 s (no clicks, no focus; a refusal or news on it brings it back as it was), then
fades and what is below glides up, about 3.6 s in all; the redraws his action brings land in that
still hold, and a fade about to start while the page still reads or writes threads waits until that
landed, at most 2 s more. Its plan: `web/src/components/org/close-motion.ts`; each play logs "card
left with the close motion" with the phase of its longest gap between frames and its longest gap
in the fade and glide alone.
`threads_ack_stays` (2026-12-06, its own switch too): in a Threads list his Acknowledge no longer
takes the card away. It stays where it is, greyed: its words readable at 4.5:1 or more and still
text he can select, copy and find; its controls gone with their room kept, taking no click and no
focus; "Acknowledged" where they were, read once as a status. Its group's head, folded or open,
counts it out at once and shows "N acknowledged" (`ThreadGroupHead.tsx` GroupCount, the one count of
every head; a folded head's unread dot does not count a greyed card).

**Its minute** (2026-12-30; before, one timer of 5 minutes for the whole list, and none at all with the
Hide all key, so every handled card stayed until he pressed it). Each greyed card, box or decision
leaves one minute after the last press on that card (`ACK_STAY_MS`), with the Hide all key and without
it. A press on another card changes nothing of it; one on the same card starts its minute again, and the
boxes of one card end together. The ends are worked out in `ack-stay-ends.ts`; the one clock is
`stay-minute.ts`, one timeout for the next end in the list (guard: `tests/web/stay-minute-guard.test.ts`).
A card he is still in waits, asked where his scroll ends and where his focus goes, never per frame: the
middle line of the list's box is in it (`reads-here.ts`), a field in it has the focus while some of the card is
in view, it holds words not sent, or a mic is at work in it. It goes as soon as he has scrolled on or left it; its minute does not
start again. So waits a card whose leaving no scroll could make good (`stay-room.ts`): the line he reads is
held by scrolling back what went above it, which ends at the top of the list, so near the top those that
fit go and the rest wait till he has scrolled on far enough. And so does one with a write of his the
server has not answered (`isOut`). A list with nothing to scroll holds no card by either, as he could never
scroll on: there the cards below the one that leaves move up. A card greyed anew where it stood, after news
or an act of his elsewhere, gets a whole minute (`freshMinutes`; guard: `tests/web/stay-minute-ends.test.ts`).
By thread it goes under the line at the list's end, By conversation it becomes its line (`onMinuteOver`), in that
same commit: never one he opened from its line, nor one with something unread. The ring stands right after the
word that says what he did, in the message's own row where the word is there.
In the commit they leave the list's keeper holds the middle line, never the card under the pointer or the
one pressed last, which is most often the one that goes (`minute-going.ts`). A card inside a chat has no
clock and no ring (`noClock`): it stays greyed till he leaves the chat.
It goes with no motion (`noteReleased` with `still`): the scroll anchor sets the page once in the same
frame, so the line he reads stands. Shown again after its end was passed hidden, the page lets every card
past its minute go at once. Beside its word stands a ring (`stay-ring.tsx`), a pie of 12 steps of
5 s that repaints itself alone; its hover text counts ("Hides by itself in 40 s"), and says "Hides once
you leave this card" while the card waits for him, "Hides once you send or clear your words" while words
of his stand on it; with Reduce Motion it is not drawn.
A test ends every minute by moving `Date.now` more than 10 s past the end and firing `visibilitychange`.

The write goes to the server at his click as before; the
greyed card is only the list's picture of it, so another node, a reload or news on that thread (a
new answer, a message of his, a reopen) ends it, and a refused write ends it and takes back the time
its press added. The card above a chat and a task row's card keep the close above. While a box or a
card greyed by his Acknowledge stays (one box, "Acknowledge n replies", the card's own), it shows one
grey Undo key beside "Acknowledged" (2026-12-09), the only control in it that works: the server takes
back that one press (`unack: { at, boxes }`, `src/core/org/thread-ack-undo.ts`), restoring every field
and read mark the press changed, from the record each Acknowledge of his alone (`close: 'acked'`, never
a drop) leaves on the thread while greyed cards stay (`ackUndo`, 15 minutes, at most 8; once out of reach
never served, never undone, and gone from what is stored at the next write of the node, on the
database and the JSON file alike; a reader gets only each record's time and boxes, one shared object
per stored version), only where it still stands as the press left it, so the node's writes since stay,
an earlier or a newer press stays as it is, and a second Undo or one with nothing
left to take back is refused (`409 undo_gone`, the page says "Too late to undo." and offers no Undo for
that press again; the last case drops its record). A press whose record is out of reach goes back by the replies it
read, whose acts have its time (`unreadAgain`), so only one that left nothing to take back is refused. A record holds the values the press changed: ids,
times and marks, and node text the press removed (the option labels and ask of a card it closed, the
latest line it took off), kept because the close deletes them; never his own words. A press whose own
write merged the card away (a join that waited on his decision) records nothing, and a card merged or
moved since keeps no record (the merged record, the moved pointer and the moved copy drop it): its Undo
is refused. The record is taken after every wrapper of the write and the Undo put back after them, both
against the write's own cleaning (a legacy reply time, a title with no code), so the latest line, the
replies marked acted on and the decision id come back, a title is never written back with a code in it,
and a needs card put back buzzes nothing and keeps its decision. A press that closed the thread or sent it to Acknowledged opens
it again as it was, the close the node or Walnut placed on that Acknowledge included, and a node told
of it hears that he took it back. No caller is refused for being a session: the press it names is his
(only his Acknowledge is recorded), so a session acting for him, the node's own included, takes back
his act exactly as his click would, named in the log by `by`; no write of a node can be undone this way.
The grey ends once the server answered. A box his press greys whose read the server takes reading nothing (what he saw there was read already, by his choice or a write elsewhere, or was filed anew since) keeps its Undo too (2026-12-09): the page's own record of that press (`ack-stay.ts` localPress, `useAckStay.tsx` pressRecordOf), never the server's record of another press that named the same box (its Undo took back that other press and the box vanished); its Undo writes nothing and puts the box back as the card drew it before the press. His choice on a decision and his words from a box get no Undo.
On a card held by his choice, his Acknowledge of another box greys that box alone, even its last one,
never the card whole: its Undo takes back that box only, and the decision still says what he chose.
A box of a card he acknowledges while the card stays for him (two unread answers, one pressed; the
card without boxes: an entry or a holding row) stays the same way: the card is drawn live, with what
he read since his first press on it undone, so that box stays greyed in it ("Acknowledged" in its
foot, where its Acknowledge was) and the card keeps its height; the press starts that card's
minute again, and at its end the box leaves. News on
another part of the card (a new answer, a new title) is drawn at once and keeps the greyed boxes
until then; news on a greyed box's own question (its answer, its opener, its summary changed)
ends that box's grey only, and his reply on the card reads every answer on it, so it ends them all. A press that reads the card's last box greys the card whole, one grey,
judged with the boxes still greyed there read too (a second press before the list shows the first).
Two ways the server's answer could take such a card away at once hold it too (2026-12-09): a lead's
list holds no closed thread of a task below (`listedAbove`), so a card greyed whole whose row leaves
the list is drawn from the row held at his press until its minute is over (`settleStays`, `drawStays`); and a
press the page read as one box of a card staying for him whose read the server files as taking the
card from its group (a card in Waiting read as a new Acknowledge, so Known) greys the card whole as
for its last box, or, with an answer still unread on it, keeps it live in its place, the
Acknowledge's own fields among the ones held (`boxPressMoved`, `PLACE_FIELDS`).
His pick on one card ends the same decision on every other card (`answered-there.ts`; the same only by a decision id both hold for
certain or by the pointer an agent named, never by equal words), and those stay the same way too, as if he had
picked there (2026-12-27, `web/src/components/org/answered-there-stay.ts`: they were drawn anew under his eyes, 57 to 549 px of what
was under them): greyed whole at their height with his pick marked, or their decision alone with words on them he has not read. One that
asks him a second question too stays the same way: the answered question greyed where it asked, the other open with its options
(`Stay.gave`, `withGave` in `web/src/components/org/kept-question.ts`; it grew 197 px at his pick, 230 on a phone). The
Clear all key stays with the card he pressed. Taken back, the question is live there again; drawn anew, the card says where he answered.
A card he looks at that leaves the list by another's write stays the same way (2026-12-23,
`web/src/components/org/gone-stay.ts`), one rule for every way out: closed, merged, split away, moved to
another task or snoozed, by any task or by Walnut. It keeps its place and its height, greyed, for a
minute of its own; one line says what happened and who did it
("Closed by Garden lead: <reason>. Moved to Done", "Snoozed until <time> by Garden lead"), its head says
where it is now (Done, Wait; no word for one merged or moved, which lives on elsewhere) and nothing in it asks to be read. Its one key takes it back (Reopen,
Unsnooze) or goes to the thread as it lives on (Show, for a merge or a move). Its Reply, mic and send are off
(on a card he acknowledged himself they stay usable). A card of a task below loses its row with the list, so
its own read says why, and one that says it was his own act on another device lets it go. Only a card drawn
open for him in the last read stays so: not one folded to its line or in a folded group, not one snoozed already, and never for his own
press, which has its own stay. A group change by state alone is no way out: the card is still open in the
list and keeps its "Moved to" line. Test: `tests/e2e/browser/thread-written-elsewhere.spec.ts`.
His choice on a decision ends the same way (2026-12-09): an option clicked, words typed in the
decision's own field, or an answer to the ask the card holds. Before, the list's write took the
card away in the frame of his click (`threads_leave_at_once`) and the close motion played it out.
Now the list's `leave` (and `hold` with that switch off, from `useLeaveCard.ts`) greys the card
whole in place for the stay, "Chose <option>" (or "Replied" for typed words) where the choices
were. With another box on the card still waiting for him (a box drawn with its own Acknowledge,
as the card draws it: `othersWait`, which the boxes tell the list through `AckStayDrawnContext`)
only its decision box greys; the other boxes keep their Acknowledge and follow the box rules. The
card's state word keeps its group's ("Needs you") while such a box waits, and says "Chose" (or
"Replied") from the press that greys its last one; an Undo of one makes it wait, and the word goes
back (`headWordOf`, over the same boxes, in the box the group's word had). Either
way the card is drawn as it stood at his press for the whole stay (`pictureOf`), a card of the
node's own or of a task below alike: the server filing his words, reading the answers before them,
moving the card to another group or out of the lead's list changes nothing on it, its top or its
height, and a task below's card draws no "Sent" line meanwhile (2026-12-09: four cards of a task
below moved, folded or lost unread boxes at his press). His own words the server files meanwhile are
no news on it; only something newer for him ends the stay early, and the card is drawn live then.
The label takes the hidden button's place in its row by layout (right-aligned in a box's foot, at the
start of a card's control row), never by measured pixels. After a box press the keyboard goes to the
card's next box Acknowledge, else to the next card. The head's "N acknowledged" counts cards greyed
whole: a card with a greyed box still has something for him. Every file that names `ack_answers`
is classed in `tests/web/ack-stay-guard.test.ts` (PARTS, with its count of names outside strings),
and every row with its own Acknowledge greys in place.
Model: `web/src/components/org/ack-stay.ts` (its read side: `ack-stay-draw.ts`); the list's hook: `useAckStay.tsx` (its labels: `stay-label.tsx`); the one close:
`ack-stay-release.ts`.
`threads_holding_ack` (2026-12-08, its own switch too; in force only with `threads_card_boxes`): holding words he can read are his first response to acknowledge (below).

### ask_threads: a task's question is a thread

`ask_threads` (2026-12-01, default off): whenever a task that is no Org node asks him something
(its report ask: a turn-end status answer, `task_report_set`, `PUT /tasks/:id/report`), the
question is on a thread of that task. The place rule picks the thread as before
(`thread-report-ask.ts askThreadFor`); when none takes it, Walnut opens one for it
(`threads-store.ts openAskThreadIn`): the question its title, the ask's detail its first post,
stored `pending` and marked `askThread` with its decision id, so it never enters needs and buzzes
nothing. One decision is one thread: the same decision asked again goes back on it, another gets
its own, and one whose place came off and holds nothing else open closes by itself
(`ask-threads.ts closeEndedAskThreads`), with why in `closed.why`. A report that asks nothing takes no
place off, and one that asks another question leaves the older one on a card of its own beside it (`ask-beside-ask.ts`): an open question ends only by his answer, a reason (`close_why`) or the
task's completion (`src/core/open-ask-kept.ts`, 2026-12-26). His answer to another card of the task is no answer to
it, nor are words he typed on another card, a letter's answer or words he took back: which question an input of his spoke to is
read from the message filed for it, by id (`src/core/sessions/person-inputs.ts`, 2026-12-28); a chat line that names none speaks
to every question. The ask stays the task's own (`source: 'session'`, its
`ask` item, its re-check, answers_ask, the fold); the item names the thread (`threadId`), and the
row, the lead's Tasks page and the strip above the chat draw that thread's card in its place. A
task with Threads off holds only these threads: its routes serve and file on them alone, nothing
else of his is filed, and it can open one itself only for a decision (thread_create with state
needs, stored as its report ask). Live prompts, errors, his own mark, To read, letters, Board
choices and approvals stay on the row as before. Off: the places stay kept and unread, the opened
threads stay hidden, and the reports still hold the asks, so an older release reads them as before.
Guards: `tests/core/org/keeps-threads-ratchet.test.ts` (holdsAskThreads and the mark),
`tests/core/org/ask-threads-writers-guard.test.ts` (every report writer reaches the placement),
`tests/e2e/ask-threads.test.ts`.

### threads_reply_tag

A reply is its thread's reply: with this tag in it, one text is both the chat reply and the reply
on the thread, so nothing is written twice.
A session that keeps Threads (`keepsThreads`: a task with Threads on, Main and every lead) ends its chat reply with one hidden line per thread
it speaks for:

    <walnut-card thread="th-1a2b3c4d5e6f" state="done"/>

A tag may run over several lines (a summary holding a draft, attributes on lines of their own): it
ends at the first line where its quotes are even and the line ends with `>`, within 60 lines, and is
read as one line; its `summary` keeps its line breaks, every other value is one line. A start that
never closes is a line that cannot be read: hidden, and sent back with its reason (`cardSpans`, the
one rule every reader goes through; 2026-12-01, the row under Known problems).

A part of a line that cannot be taken is left out and the rest is written (`card-tag.ts` `CardRead.left`). Each
kind of wrong part is in one table, `card-line-words.ts` `LINE_PARTS`: one he misses nothing by (a state no word
of the three, read as wip; a time that is no time; words beside a merge) is told once with "Write nothing again
for it"; one he needs (choices, a question, needs="you", his words to close, a merge, under) is asked for alone
by the one `thread_update` call that adds it, never the words again (`reply-card-told.ts` `refusal.part`;
a send-back for one wrong word makes the session write its whole reply again, and the chat then shows two nearly
equal messages). A line holds the turn when nothing can be taken from it or what it misses cannot be added
afterwards: a broken tag or quote, no thread id or two of them, `needs="you"` or choices with no question, a
place that is no Request's (`continues`, `request`, `replaces`). A line with `ask=` or `options=` is a decision
whatever its state says.

`state` is where the thread stands: `wip`, `snoozed` (on others or a time) or `done`. `needs="you"` says the reply
wants him: with `ask` and `options` he chooses, without them he reads it. Left out, a done line asks him to read it,
and so do the words of a wip or snoozed one (`core/org/reply-said.ts` `onlyTold`; until 2026-12-27 they only told, and 9 of
one day's 11 such replies were news he never saw); a line with no words asks nothing. `needs="nothing"` is for what he need
not read: a step of the work, or what he picked, carried out as he picked. `thread_update` reads the same way. The older
words (working, waiting, update, answered, needs, and done with `words`) are still taken and mapped in one place,
`src/lib/card-line-words.ts`; the status question uses the same words;
`summary` (240 characters), `title` (an untitled thread) and `seen="yes"` (he reacted to the earlier
answer) ride it under the same conditions that question's lines have. What he types in the chat reads nothing by itself;
`seen="yes"` makes his chat message of this turn on that thread a receipt for the last answer before it, with the card's summary
where that was written after it, and for no other, when it was filed before he wrote, however short a time before (2026-12-29): the answer is replied to, and the
card stays open for the new one. A decision that waits there, the thread's own or the task's, is a message of its own: it is
neither read nor answered by it and holds back no other (2026-12-26); only when it was the last thing said and nothing else is left to read is the mark refused (`decides`). An answer he marked unread himself stays so (`he_marked`),
and so does one of another Request than his message, as the turn's own lines leave them: one that opens a Request for it, or names only older ones (`other_request`). Left off, the session is told once why. `merge="th-..."` alone joins
the thread to that open one; `state="done"` may ride it when the reply answers his question
there, with the same result (the reply that carries the line is that question's answer: below). `words="..."` quotes him: on a thread whose decision waits, or holds an
older answer from his chat, with any state, they are his answer to it (2026-12-27, above); else with `state="done"` he asked to close the
thread (or said it is done or no longer wanted) and it closes now; with `merge` he asked to combine
the two. They are `thread_update`'s `user_words`, read against what he wrote by the same store rule,
so neither needs a call (the line can update by itself, so a turn need not show both a
thread_update block and a card line). `needs="you"` with `ask`, `summary` (what the
decision is about: a line with none keeps the summary of a thread that already waits on him, or of
a decision he wrote on that is asked again with no summary written since his words, and on any other
thread carries none, so an earlier result never stands under a new question; what was done since his
words (`since`) is added under the summary, replaces the note of the return before, and is never
counted as the decision's background),
`options="Larch; Oak"` (the recommended one
first; one written as `Oak (recommended)` is that one, its label without the mark), `kind` and `why`
is the `thread_update` into needs; after his message on a thread that waited on him, `since` (what was
done about it) goes with it, and over a letter's or Board choice's live buttons `decision="same"` or `"new"`. The op's own names read as the
same attributes (`since_you_wrote`, `user_kind`, `user_kind_why`, `user_words`: one table, `CARD_ALIASES`), since the
store's refusals name them. One line per thread (one under each block of
its words, when a reply opens it more than once), at most 6, each a line of its own outside a code block with at most 3 other lines after it; a quote inside a value is
`&quot;`. A line shown as an example goes in backticks or a code block, where it stays text.

- **The write.** When the turn ends, Walnut reads the lines off the turn's own last words and
  applies each through the code that already owns the write: a state line is a line of the status
  question (`applyThreadLines`), a decision is `patchThread` (every refusal of `thread_update`
  holds), a merge is `merge_into`. A message of his the session has not answered when the turn ends
  (its line is still in the session's queue, or it was filed after the turn's end) fences the line
  out of its thread, and the question then asks about that thread as before. A decision the store
  refuses at the turn's end, and a decision line that cannot be read (an
  unknown attribute, two lines for one thread) are named by the next status questions until a
  decision line for that thread is written, or the thread is closed, moved or gone (`noteLineAsks`,
  `linesThatAsked`, `noteUnreadDecisions`): never dropped with only a log row.
- **A new decision.** A question with its choices stands beside the one its card asked, or takes its place where the line says so (`covers`, `decision`). With
  `decision="new"` it is its own card instead, but on a card whose decision his reply ended (`thread-return.ts`). Walnut does for the line what the store asks of a `thread_update`: his message is answered on its
  thread (state answered, the line's `since` words), and the new decision opens as its own thread
  through `thread_create`'s path (`openNodeThread`, `supersedes` naming the old one), with the line's
  ask, choices, kind, why, title and summary (`reply-card-decision.ts`). A thread still waiting on
  him with nothing of his since is stepped aside by `supersedes` instead. The same line again opens
  nothing more (`upAlready`). `tests/core/org/reply-card-carries-guard.test.ts` reads every field the
  store's refusal of a return reads from the source; each is carried by a line or named with why.
- **The order.** The write starts in the turn-complete hook, in the step that arms that turn's status
  question (`turnEndedWith`, then `armStatusQuestion`), and the question waits for it before it
  lists the threads (`cardsWritten` in `threadQuestionFor`). It needs nothing slower than the words
  themselves: not the transcript read that keeps answers under his messages, which a busy server
  finishes late and an isolated one (`dev:ephemeral`) never starts (2026-11-25: the write once
  followed that read, and on an isolated server no line was ever written). The wait is at most 10
  seconds; at that bound the question is built as with the switch off (no thread is left out, a
  warning is logged), and the write still lands when it ends. The same bound caps how long one
  write holds the session's next one (`queueCardWrite`): a write past it is logged and the next goes
  on. In the log, `reply card lines applied`
  names each turn's lines (`named`: every thread they named; `applied`: those written or settled;
  `unwritten`: each state line that wrote nothing, with why, below under threads_line_words_current),
  `reply card lines: no stop check this turn` a turn whose lines came with no Stop check before its
  end (a hook the CLI cut off, an older hook), `reply card lines: threads kept current` the threads they changed, and
  `status question: threads their card line spoke for are left out` what the question skipped and
  what it still listed. A status answer's own write says how many thread lines it held (`lines`),
  and one that only moved the task's ask to a thread says so, so it is never read as a line.
- **The question.** A thread a line spoke for is not listed by the status question of that turn;
  every other open thread still is, and with all of them spoken for the question holds no thread
  block. A task's question names the ones its reply already keeps, by title alone, with no ref
  and no state (`spokenPart` in `status-thread-carded.ts`, at most 6), so the new subject it may open is never
  one of them (2026-11-26, a trial with a real session: a job's thread had its working line in the
  reply, the question left it out, and the session opened a second thread for the same job). A thread that still has no title of its own after its line is asked about, for its title.
  A thread may still be named beside an untitled one as its possible subject. The question's
  line is the card (the summary, a title for an untitled thread, his reaction): the card line is
  that same line said in the reply, so the question asks the same of the threads no line named.
- **One decision, shown once.** A task with Threads asks him in two ways: a card line that puts a
  thread in needs, and its status answer's `FOR_USER_ASK`, which Walnut places on a thread
  (`thread-report-ask.ts`). The thread stores the id of the decision it carries (`askId`, a
  report's `ask-...` id): a card line's write gives it the task's own decision id when the line names
  that id, or asks that question word for word and no other card of the task has it or ever had it
  (`hadByAnother`: one question of the report and one card may be one decision by their words, never two
  cards; 2026-12-28), else a new one (`cardDecision`, `markThreadDecision`). Every write of a threads
  file (`mutateThreads`, `keepThreadDecisions`) keeps the id only while the thread asks that
  decision: a new stretch of needs leaves it behind, and a write that leaves the thread in needs
  asking another question (its `ask`, judged by one task's words rule) gives it a new id, whoever
  writes it (a `thread_update`, a card line, Walnut's own writes). An id holds the task's ask item
  in the top bar only while its thread asks it in needs (`thread-holds.ts`). The status question
  quotes each card's decision id ("Your threads' cards already ask him: "..." (ask-...)"), and a
  status answer that asks it again names that id as `FOR_USER_ASK_ID`, so the same decision in
  other words with no choices is still one card. A decision an open thread of the task stores in needs is that thread's
  (`needsThreadOf`, `src/core/org/card-decision.ts`): by that id held for certain (`holdsDecisionId`),
  or by the same question with the same choices word for word (`sameDecisionExactly`, case and spaces
  aside); a card whose words are only alike joins nothing; when `askNowOnThread` takes the report's ask off for it, the
  thread takes the report's id, unless another card had that one. A card is judged against the decision as the report asks it, its whole
  question and its choices (`reportWords`, or `taskAskWords` of an ask holding `asked`), never the
  status's shown words: a standing ask shows no choices and a current one's summary is cut at 120
  characters, so comparing those would leave one decision asked on both the card and the request card,
  even when both ask it word for word. Every such comparison is listed in
  `tests/core/org/ask-card-take-guard.test.ts`. Shared words alone never make one decision (for example
  "Turn the oven timer on by default?" and "Shorten the oven timer description?"). The task's ask that is the
  same decision is no ask of its own, in either order: a status answer that names it is stored
  asking nothing (`askOnNeedsThread`), a report that asked it before the line stops asking when the
  line is written, before any status answer (`askNowOnThread`, remembering the decision so the same
  ask later keeps its id; it runs again right after each status answer is stored, so a line that
  lands while the answer is on its way meets it there), and `placeAsk` keeps no place for it, so it never lands on another open
  thread (otherwise a decision put up by a line also shows on the thread about another subject
  and as the task's own item). The task reads Needs you through the thread (`taskThreadNeeds`). The
  status question says which decisions are up ("Your threads' cards already ask him: ..."), so a
  session need not say one twice. Another decision in the status answer is still the task's own ask.
  A decision a card took stays on the report (`ask_taken`) until his answer on that card or its
  card's close by him, and comes back as the task's ask when the card leaves needs without them;
  several taken at once each stay, are judged by his word on their own card (his answer on one card
  never settles another), and come back one at a time, the oldest first (`ask-taken-report.ts`,
  `ask-taken.ts`; `docs/reference/user-status.md`, 2026-12-16 review).
  What a report says under such a question is kept apart from the card's own words (`reportSaid` on the thread, `report-said.ts`): the
  card shows its own words, then the last report's with that report's time and no news, and an agent's own write to the card ends the report's part.
  A card that holds the report's own question (`reportAsk`) says what is stored on it, `reportAsk.explained` and the message that asks: the next
  report's words take their place (`sayOnPlace`), and the old ones are behind Earlier, drawn once the card is drawn anew (web `replaced-words-later.ts`), in a line that counts them as
  updates, for he pressed nothing on them. A place an older version made has no `explained`: the first pass fills it in. Words that stand again leave Earlier
  (`standAgain`), and the name of the message that left is given to no other (`namedTo`); words that land after he answered are kept there with the question he
  answered (`keepWithAnswered`). His pick files the question with the explanation he decided on (`fileHeldAsk`), so one asked anew says its own and that one stays with
  his answer. A send from a decision's own controls says which question it answers and which option he pressed (`threadAsk`, `threadPick`;
  `ask_id` and `threadPick` on a card of a task below), as the page drew them, so another question that took its place meanwhile is never answered by it: `pressed-question.ts` finds that question on
  the card (one the place asked before is kept there, `reportAsk.was`), `fileMessage` keeps it on his message (`onQuestion` with `named`, and `pick`), and `keepAnswered` files it with his answer; the one that
  waits is left as it is. A send with no id that quotes the question exactly (`Answer to "<question>": Oak`) names it by those words; one with neither (the phone's thread cards, an older page) is read by
  what the card asks as it is filed, and no question is filed for it. An option is what the page says it is, whatever words go with it; words alone are an option only when they are its whole label, or the label
  with a paragraph under it (`thread-repick.ts` `optionOf`, the one reader). A place that goes, or is made anew, with words no message says leaves them behind Earlier (`settlePlace`); once his answer files
  that question with them, that copy leaves (`standAgain`), so the explanation he decided on is on the card once. The words of a question he answered are never the
  next one's (`anothersWords`), and what the agent said last, when its report says the very same, is drawn once (`heldOn`).
  A decision on a needs thread is still its task's to hold (`thread-held-decision.ts`), whether its
  report asked it first, never asked it, or asks another decision now: a teammate's same ask folds
  under the thread (its decision is a fold target, `threadRelatives`), a `same_as` pointer binds to
  its id (`resolveDecisionOwner`, also at a later hop of a chain of pointers), and a fold keeps the
  id of the decision it folded under (`SameAskFold.decision`), so it stays folded while a thread
  carries that id. With no id on one side (a thread or a fold an older build wrote), only the same
  question word for word counts (`askedInWords`: letter case, spaces and punctuation aside, no word
  dropped). His message on the
  thread that carries the decision is his answer to it (`repliedOnThread`); one on another thread
  of the holder is not. A change of the holder's Threads re-derives the tasks folded under it.
  A card an older version left with the last report's words on its place alone is served to him, and read by the next report's write,
  as one of today (`report-said.ts` saidNewest, in the routes' `shapeAnswer`): nothing stored changes by the read (2026-12-27).
- **The send-back.** The session's Stop hook hands Walnut the shape of the reply's last 16 lines
  (`last_lines` of `open_items`: a line of words is `x`, only a card line is whole, every line of a
  tag over several, and the 16 lines reach back to such a tag's start). The turn is held
  once, for two things only (more checks over an agent's words would
  hold turns for little gain): a card line cannot be read, or a message of his this turn read was filed
  under an open thread and the reply has no line for it (the exact line is given). Everything else is
  settled at the turn's end: the line is written, or the store refuses it (a merge, a decision, a
  close) and the session is told after the turn, once, in the line's own attributes
  (`reply-card-told.ts` `LINE_TOLD_TEXTS`). A decision put back after he wrote
  on the thread is never refused for saying nothing of his message (2026-12-23): `since="..."` stands
  under the decision when given, else the card says only what it says now
  (`thread-return.ts` `returnedReply`). Refused, by its fields alone (`returnLack`): a card with the live
  buttons of a letter or a Board choice given another summary or other choices, with no `decision` saying
  new or the same, for what he presses would answer the other question. A line that says answered or
  done for a thread that still waits on his decision is never written (a line never ends a decision) and
  the session is told the one call that settles it (`thread_update` with state answered and what he
  decided, or why it needs him no more). Working or waiting on such a thread changes nothing he
  sees and stays quiet. A line that names a thread that is
  not an open thread of the task has nothing to write in its place, and one with no thread id where
  one belongs (`thread="none"`, a placeholder, a made-up id: `unnamed` in `lib/card-tag.ts`) was
  given none in that turn: the line leaves his screen like any card line, nothing is written, the
  turn's end logs it (`reply card lines: no thread named` when the reply held nothing else to read,
  else the `unnamed` field of the applied or not-read row), and the status question asks about the
  open threads as it does with no line. A decision line with no thread id (state needs, or any
  attribute only a decision carries) would be lost, so the session is told: its thread's id
  comes from `thread_list`, and a decision with no thread of his is opened with `thread_create`.
  The rule in the prompt says the id is one Walnut gave (the note on his message, `thread_create`,
  `thread_list`), and that no id means no line. Each thing is named at most twice. A message this turn read is one filed after the
  newest of his messages that an earlier turn's end saw (kept in memory per session), so a thread
  the session answered in before is not asked for a line again while nothing keeps the answer under
  that message (an isolated server, a slow read); after a restart, the task's stored report says
  when this session's last turn ended (`turn_ended_at`), and only a message filed after it is owed a
  line (`readBefore`). The check writes nothing: it keeps the lines it read for the turn's end, and a
  decision already up with the same question and choices is left as it is there (`askedAlready`).
  A decision line with the choices of the decision that stands on its card only draws that card when it
  asks the very same question, or names none in the turn that put the decision, whatever its words name: what they
  add goes into that one message (`asksStanding`). That message is also the answer of what he wrote in that turn: it goes
  under his newest message there, with the line's words after its own, and they are filed as no answer beside it
  (2026-12-27: his new chat message joins the card at the turn's end, after the thread_update, so the decision stayed under
  the older Request and its last sentence stood again under the new one). The turn's end tells the store's write that the
  line joined a standing decision (`CardReply.standing`, `thread-requests-replies.ts` `placeCardReply`), which knows it by its
  id, never by its words. A Request it leaves with no other answer is named by it; a line with no words of its own answers
  him with the decision; a decision a held reply stored early and the thread_update asked anew is one message
  (`tests/e2e/reply-card-decision-new-request.test.ts`). In a later turn the same choices are no sign, and the line is a
  new asking.
  Words join only within one turn. A line of a later turn that asks the same decision (its question, or decision="same")
  with words of its own gives that decision's words whole, as the agents are told ("its words hold all unread of that question"): they are the
  message he decides on, under the same decision id, and what it said before stays on the thread as the asking it replaced,
  behind the new one (two drafts in one message would let the old one be read and the
  new one approved). A turn that ends with background work still open is a turn of its own there: its end is kept on the session record by
  its last chat message (`sessions/turn-ends.ts` `noteEndRead`, `openEnds`), so the same end read again is that one turn. Which turn the standing words are of is read from the turn's bound and its write, never from the texts
  (`reply-card-op.ts` `saidThisTurn`); a line with no words changes none. An asking that came with words answering him goes
  behind too when the very same question is put anew (`thread-requests-replies.ts` `putAnew`), whatever its id, for his words
  between give it a new one; under another question its words stay his to read. Where his own words came between two askings, the
  new words may only answer those, and no code can tell: the box then has one quiet line, "Earlier version", that opens what the
  decision said before, whole; so it has where the earlier words answered him and he never read them, and where an older asking
  was kept with nothing done to it, by him or by the store, on whichever message it stands: no message of the card says that one,
  before his answer or after it. A draft its agent wrote
  anew by itself is replaced with no line (`src/core/org/ask-earlier.ts`, `web/src/components/org/EarlierVersions.tsx`;
  the phone is served the same as `askEarlier`). Where he never read those words, the line has the unread
  dot, and the ones that answered him are stored as replaced, never as acknowledged. One he decided by a choice is no earlier version of the same
  question asked again later. A thread_update's `reply` replaces the same way, and holds 16,000 characters, stored whole.
  A line that asks another decision takes the first one's place in any turn, the one whose thread_update
  asked the first too (2026-12-27: that line yielded, its words were filed as a plain answer and he was never asked).
  It asks another only where it says decision="new", or gives choices of its own that are not the ones that wait, as a
  set of labels; no words, links or numbers are compared (`src/core/org/reply-card-asks.ts` `asksAnother`). A stored
  label is read as the line's reader reads one ("(recommended)" off, split at ";": `asALineReads`); since 2026-12-27 a
  write keeps no such mark in a label: it is the choice's `recommended` field (`thread-options.ts`). A question that
  waits with no choices and gets some from a line that says it is that one, by its text in `ask=` or decision="same", is that
  same question, with buttons now (`givesItsChoices`); with neither they may be another question's. Where another is asked, the
  first stays on the card as replaced (its choices are kept with it; the page draws a replaced question without them), and the second asks with its own, or with none, never with the
  first one's words or choices (`tests/core/org/second-question.test.ts`). With the same choices or none, the question
  its turn's thread_update asked keeps its words and buttons; the line's words are filed as an answer, and where it gave
  an `ask=` of its own the session's next message says how to ask another (`asksUnheard`, `reply-card-told.ts` `UNHEARD_ASK`). A decision he wrote on and did not make is asked again whole by the first line after his
  words: under its own question, the line's words and then its own, what each choice leads to on the buttons
  (`askedAgainWhole`); where the line names the decision itself (`namesDecision`: its question, or decision="same"), its words
  alone, for they are the decision's new words and two drafts never stand together. A line whose words ask him something may ask another decision with these choices: the
  older question, words and what its choices lead to then stand below as text, and no button says them.
  A line's question is its `ask=` and nothing else: its words are never searched for one. With none the
  card is headed by its `latest`, which names no question (`src/lib/card-question.ts`, one rule for the turn's
  end and the web's chat card).
  Known limits: two questions of one turn with the same choices, the second with no `ask=`, read as one; asked again in other words in a later turn, with nothing of his in between, the new asking replaces the fuller one.
- **No thread bookkeeping in his chat.** Whatever a session writes after a hook sends its turn back
  is a chat message to the user, so a note on which threads were left open or marked as read would
  reach them as chat. So for a session that writes card lines the card check is the only check of the
  Stop hook about its threads. Both its texts are in one table (`CARD_STOP_LINES`), name the
  line to write and no `thread_update`, and the reason ends with "Write only
  this line now, and no other words about it: anything else you add is shown to him as chat". The
  `threads-tidy` hint is not sent to it while
  Walnut can ask it: a line carries the summary, the state and his reaction, and whether his new
  message reacted to earlier answers is asked in the status question after the turn, where the
  answer costs no chat message. That question asks it once after each new message of his, also on a
  thread whose first need was asked already.
  `tests/core/org/stop-checks-guard.test.ts` reads the checks from the route's own source, so a new
  one fails there until it is classified.
- **The hook's five seconds.** The check runs beside the hook's other checks, never before them,
  and gives up after 3 seconds, so a slow server costs the turn its card check and nothing else.
  `open_items` is a GET: the hook sends the last lines only while they and its lists weigh under
  9,000 bytes in the request (a server refuses one past 16 KB, with a 431 that names no field), and
  an answer that is neither a block nor the empty answer is asked once more without them.
- **He never sees it.** `stripInternalLines` drops every card line, wherever it stands, and holds
  back a last line that began one, or a tag over lines not closed yet, while a reply streams, so the
  stored history, the web chat, the thread cards, a push, the ACP rows and the phone's twin
  (`CardTagLines.swift`) leave it out, with the switch on or off. A message that is only card lines
  is no chat row. The phone's twin still reads a tag on one line only: while a reply streams there, a
  tag over lines shows until the stored history replaces the streamed text (open, phone build).
- **A developer sees them, as threads.** With Settings > Advanced "Show lines Walnut hides" on
  (`ui.show_hidden_lines`), the "Hidden by Walnut" fold under a reply shows each card line (a tag
  over several lines is one item) as the session wrote it (`web/src/components/sessions/hidden-card-lines.tsx`), character for
  character; only the thread id of a line the parser reads (the value of `thread="..."` and
  `merge="..."`) is a link, which opens that thread (a merged id opens the thread that holds it now). With the same switch each
  thread card shows its id, a click jumping to that thread, the text still selectable to copy (`web/src/components/org/ThreadIdMark.tsx`), and a
  message he only typed says under it where Walnut filed it ("New thread" or "Filed under", read from
  its `threads` hint). A message of nothing but card lines stays no row; its lines join the `hidden`
  lines of the turn's reply before it (`src/core/history-parse.ts`), so the fold shows them too.
  The newest turn's reply is served unsettled, so an open chat asks for it again and gets them
  without a reload. Where a history is joined from parses (the incremental read's frozen prefix
  and its tail, a tail roll, a fork's ancestors), `joinParsedRows` gives the later part's lines to
  the reply in the earlier part on a copy, once, and leaves the mark on the newest reply only.
- **What sessions are told.** The Threads rules in the always-loaded prompt (`thread-rules.ts`
  `threadsRules`), and, with the switch on, the `threads` hint on each filed message of his ends with the line for
  that thread (121 bytes). The rule also keeps what a session did to a thread (its line, a split, a
  merge, a mark) out of its reply unless he asks, since his cards show it; who has his ask now
  is still said. For a
  thread with no title of its own yet the line it gives carries
  `title="..."` (165 bytes), and for a new thread beside open ones it adds the merge line (96 bytes
  more); the hint then names no `thread_update` for the title or the merge, so the title is asked
  for in one place. The status question adds one line while a thread of a task waits on him for a
  decision (275 bytes and each question, at most 3 of 160 characters, with its card's decision id). A send-back
  ends with 101 bytes (one line) or 132 (several). Off, no text names the tag and nothing reads it.
- **Two places are one decision** only by an id (`ask-id-words.ts` `holdsDecisionId`) or the same
  question with the same choices word for word after case and spaces (`ask-alike.ts`
  `sameDecisionExactly`). Words only alike join nothing, stop nothing and are told to nobody (a
  likeness does not prove one decision): both show until the
  session's card line names the task's decision (`decision="ask-..."`, `cardDecision`,
  `declareTaskDecision`) or its status answer names the card's (`FOR_USER_ASK_ID`). `decision="same"`
  alone keeps its `thread-return.ts` meaning. The status question lists a card holding the ask's id
  by words only with that id and its door. Marks: the bare-id form written before 2026-12-15 still
  holds on screen; `apart:<id>` from then on holds nothing; both are no certain match for a merge.

Code: `src/lib/card-tag.ts` (the reader and the strip), `src/core/org/reply-card.ts` (the write),
`reply-card-decision.ts` (a decision line, a new decision), `reply-card-stop.ts` (the send-back), `src/core/sessions/status-thread-carded.ts`
(what the question skips), `src/providers/stop-unanswered-hook.ts` (`LAST_LINES_SCRIPT`),
`thread-rules.ts` (`threadsRules`), `thread-capture.ts` (the hint),
`src/core/session-hooks/builtins.ts` (the turn end, in `turnCompleteTriageHook`). Tests: `tests/lib/card-tag.test.ts`, `tests/lib/card-tag-readers-guard.test.ts` (every reader of
reply text drops the line, a subscriber of the turn-end event too), `tests/core/org/reply-card.test.ts` (each state lands as its status line
does), `tests/core/org/reply-card-prompt.test.ts`, `tests/core/org/reply-card-carries-guard.test.ts`, `tests/e2e/reply-card-return.test.ts` (his words on a decision's thread, turn d of the live walk), `tests/core/sessions/status-thread-carded.test.ts`,
`tests/providers/stop-hook-last-lines.test.ts` (the hook's own shell), `tests/providers/stop-hook-scan-window.test.ts` (the transcript scan's window and time box: the call goes out however long the transcript), `tests/e2e/reply-card-line.test.ts`,
`tests/e2e/reply-card-stop.test.ts`, `tests/e2e/reply-card-stop-budget.test.ts` (the check beside the
others, and the request's size), `tests/e2e/reply-card-real-flow.test.ts` (every kind of line
through the runner's own turn-end event and the question the hook arms, on an isolated server),
`tests/e2e/reply-card-slow-answers.test.ts` (an answers read that takes thirty seconds),
`tests/e2e/reply-card-one-decision.test.ts` (a decision by a line and the task's ask, both orders),
`tests/core/fold-on-needs-thread.test.ts` and `tests/core/org/thread-decision-id.test.ts` (a teammate's
fold under a decision on a thread, and the decision id the thread stores on both stores),
`tests/e2e/reply-card-stop-quiet.test.ts` (no send-back to tidy threads; his reaction asked in the
question) and `tests/core/org/stop-checks-guard.test.ts` (every check and text of the Stop hook).

Limits: the send-back needs a Stop hook that sends the last lines, so an engine without one, and a
Claude Code process started before this change, is never held and its threads without a line are
asked by the status question as before. A decision the store refuses at the turn's end (no hook) is
written nowhere; the next status question names its thread. What a turn's lines spoke for is kept in
memory, so after a restart the next question asks every thread once more. The write rides the
turn-complete hook (`turn-complete-triage`), which also arms the status question: where that hook is
switched off, neither runs, and a turn whose result came while its background work still ran is
written when it settles, from the lines the Stop hook's check held. A turn end announced again
with no words (the sweep after a restart, `askMissedReports`, or a snapshot that saw the turn end)
writes only such held lines and leaves what the last turn's lines spoke for as it is. On a server with no job that
keeps answers (an isolated one), `seen="yes"` marks an answer only after his Threads were read,
which is what keeps the answer under his message there.

With this switch on, a card whose summary is Walnut's stand-in says less under it
(`OrgThreads.tsx` `standInNote`): one that shows the node's latest chat answer (a line with no
`summary`) has no note, since the reply is the card's text by design; one that shows his ask in
the node's words, or the node's own post, keeps where its words come from ("What you asked, in
<node>'s words") and drops only "<node> has not written a summary yet", since those words are no
answer. With the switch off both notes read as before. Spec:
`tests/e2e/browser/thread-merged-row.spec.ts`.

### threads_related (removed)

A message of his that opened a new thread came with up to five threads that might be its subject
(by shared words, and by meaning where search by meaning ran), so the agent joined it to the right
one. Its own switch, off by default and never turned on by "Every experiment on"; removed on
2026-12-20 with its lookup (`thread-related.ts`) and the short-text vectors it alone used
(`search/short-text-vectors.ts`). A new thread's note lists the node's open threads as before, and
no lookup runs while his message is filed. A saved `threads_related` is a retired key.

### threads_one_id (removed)

A request Main, a VP or a lead handed to a task that keeps Threads went to that task under the same
thread id, and the one who handed it on showed that card instead of a second one. Its own switch, off
by default and never turned on by "Every experiment on"; removed on 2026-12-20 with its code
(`thread-one-id.ts`, `thread-one-id-view.ts`, the same-id line before the send, the handed rows of
the threads route, sweep and counts). A named hand-off behaves as it did with the switch off: the
thread goes to the target's node when that is another node, else it stays with the caller and lists
the task (`thread-handoff-run.ts`, `handOffLine`); the task opens a thread of its own, matched by title. Nothing it wrote is stored (`same_card`,
`stays` and `handed` were only ever set with it on). A saved `threads_one_id` is a retired key.

### A thread with nothing left closes by itself

Everyone's with Threads on since 2026-12-25 (once `threads_close_settled`). A thread with nothing left for him closes by itself, on every node: a card
whose question is answered in the chat and whose summary leaves nothing open must not wait for an
Acknowledge, so the list holds only what still needs attention. The
older rules stay true: an answer he never reacted to is not known, and a card does not vanish while
he chats elsewhere. A thread closes only on his reaction to THAT card, by
Walnut, when all hold (`thread-settle.ts` `settleVerdict`):

1. nothing on it is unanswered or running: answered, every word of his answered, no reply on its
   way, no message waiting on the node's check of its join, every task it lists complete; not
   watched, snoozed or in Acknowledged (`thread-ended.ts` `heldWhy`);
2. it holds no decision of his (needs, options, a letter, a Board choice, a task's ask);
3. he reacted to every answer on it (`reactedOnCard`): his words on the card, his Acknowledge, a read
   mark, the node's seen mark on his words about it, or a thanks (`ThreadMessage.act`) the node's reply
   added nothing to. His message about something else reads nothing here. Why: a thread
   that still owes a result, or holds an open question under an answered line, must not close on a
   message about another subject, or that open question is lost. A summary counts as read
   only by its own mark, or when it was written in the turn that answered his thanks;
4. it is his own request: a thread the node opened is never closed this way.

This was the switch `threads_settle_seen_own` until 2026-12-23; it is the only behaviour now, and a
config that still names the switch loads as before.

The close is the ordinary one: `acked` by `agent`, `closed.settled: "chat"` (an optional field an
older release reads and keeps), its answers marked known in the same write, "Answered in the chat"
on his closed row (`web/src/components/org/closed-reason.ts`). It runs under the node's lock, with
no model call: at the end of the turn his next chat message started, in the session's card-write
chain after that reply's card lines are written and the thread his message opened is placed
(`thread-settle-run.ts` `settleAtTurnEnd`, from the turn-complete hook; only his messages up to that
turn's end count), leaving alone
every thread that took a message or a join in that turn, so his follow-up lands on its thread
before anything closes; and over every node at start and when the switch turns on (a node at a
time, logged per node; a sweep reads his words only up to a message of his of the last hour still
waiting for its answer, `beforeHisOpenWord`). It is its own switch (`ownSwitchOnly`): "Every experiment on" does not
turn it on. What still waits on him is one check, `waitsOnHim`, which every close Walnut makes by
itself asks (the settled rule and a done thread's day; the ratchet fails on a new one that skips it):
a watch or snooze, Acknowledged, a decision (a letter, an ask, a Board choice, one asked in a task,
read from the node's view), a word or reply of his, a task it lists that still runs or asks him, or
a message on it that is still his by the status each one has (`unread`: `thread-status5.ts`
`holdsForHim`, never the older read marks: a newer result that is read must not close a card
over an older one that is unread). The Organize key's close and a completed task's close ask it too.
A thread Walnut closed by itself takes his words again (`settledByWalnut`, `reopenSettled`: its
close goes, its messages and known marks stay): his message in it (a Follow up, `fileMessage`;
a reply opens any closed card, whoever closed it), a join of its subject (`mergeThreads`; for a day it is one of the join's candidates,
`thread-for-now.ts` `joinCandidates`), or a node's news on it.

**An answer never lands where he does not see it** (`news-opens-card.ts`). A card Walnut or an agent closed,
however long ago, opens again when a write files a message on it that is his to read or decide by the status rule
(`thread-status5.ts` `messageStatus`): a `thread_update`, a card line, the chat's late answer, a hand-off's result. It is
decided once, in the store's one write step (`threads-store.ts` `mutateThreads`), so no writer has a rule of its own. Before, a
late answer or a hand-off's result was stored unread on a card that stayed closed and was drawn nowhere, and after a day
Walnut's closed cards refused the words. What only tells how the work goes (wip, snoozed), the card's own words again and a
state alone open nothing: the words are the card's latest line, the answer he read kept (`thread-closed-by.ts`
`closedUpdate`, `status-thread-line.ts` `lineOutcome`: the same word before the write). The card keeps when it was opened
and the close it had (`openedAgain`). A card he closed himself, or closed on his word, stays closed: a `thread_update` and a card line are refused and their session is told; an answer Walnut files there by
itself is kept on the card. Test and guard: `tests/core/org/news-opens-card.test.ts` (every writer by every closer).

A line needs `threads_line_words_current` on to open one. The line write (`threads-store.ts`
`writeOwnThreads`) makes no other reopen and no needs: until 2026-12-01 it dropped this one too, so a
line on such a card wrote nothing (with the switch off it still does, counted as `store_refused`). An
answered line puts it back in his sight with its words; his known marks stay. One he closed or acknowledged stays
closed to a node's news and a join (his own reply on it opens it). A node's own close is
checked only for what the thread owes him (`thread-owed.ts`). Tests:
`tests/core/org/thread-settle.test.ts`, `tests/core/org/thread-settle-ratchet.test.ts` (every path
that closes a thread or marks it known without his reaction is listed), `tests/core/org/thread-settle-release.test.ts`,
`tests/e2e/thread-settle.test.ts`.

**Two kinds of finished thread** (one still needs him to review or verify the
result; the other only tells him it is finished, matters less, belongs in a group folded by
default, and should be acknowledged by itself after about a day;
`src/core/org/thread-done-kind.ts`). The node's line names which: `answered` (the result is in and
he has something to read or verify) and `done` (finished, nothing for him to look at). A `done`
line on his own request, or `thread_update` with `state: "done"`, records `doneAt` on the thread by the
node's own word, and the reply it came with is stored acknowledged (`acted.how: "done"`, from
`SaidLine.done` in `reply-said.ts`), with the card's older read marks beside it (`thread-done-marks.ts`: the
page and an installed phone app draw the Acknowledge key from those): he picked, it was carried out, and he presses nothing (2026-12-23;
until then `thread_update` had no done, a status rule read every reply but holding words as "Need you
to read", and a link in a done line turned it back to answered). It reads that reply alone: any other
unread reply stays his to read, and a decision still waits for his choice (`actSettlesDecision`). A done
reply stored before 2026-12-23 stays as it was stored. A done card with nothing unread draws no
Acknowledge at its foot either, on the web or the phone (`thread-card-ack.ts` `doneAndRead`); nor does one
the server calls Done with no done time of its own, as a card whose question he answered on another card (2026-12-27). What is still his keeps a done answered: a decision
not made, an earlier answer or update he has not read (`stillHis`, so no clock closes the card
with it), and a result an earlier message of the same turn gave there (`cardsWithWords`, `src/core/org/turn-words.ts`). The same words said again as a result are
unread again. Words `thread_update` writes with `pending` or `waiting` are hidden from him, as a waiting line's are. Any
other line or op state on it, or new words, ends the mark (`line_done: false`). The thread stays
answered on disk (no new state
an older release would not know; it keeps the field unread). Such a thread, while nothing came to
it since, is the finished kind: its own group (`finished` in `thread-groups.ts`), never in
`FOR_HIM_GROUPS`, so no count, badge or Needs you anywhere holds it; and it closes a day after its
newest answer, once no message on it is unread (`DONE_DAY_MS`, `thread-settle.ts` `doneDayFile`), checked on the overdue reminder's
pass (`thread-recheck.ts`, `thread-settle-run.ts` `closeDoneDays`), as `closed.settled: "day"`,
"Done, a day passed" on its row, once no message on it is unread. His message in it, or a newer answer, makes it the ordinary kind
again and its day counts from that answer. An `answered` thread never closes by a clock. What
the two kinds mean is said to a node in the Threads rules (`LINE_FACTS`) and in the status question
(`DONE_KINDS_CLAUSE`), whatever the switch (`tests/core/org/thread-done-words-guard.test.ts`). A result
he has read goes to the same Done group.
The finished threads are drawn in a Done group folded by default above Closed (its fold kept with
`usePageView`, `org` `threads.showDone`), never with what needs him. What he decides (`needs`) and what he
reads (`read`) are one group on the web, Needs you, newest change first (`headOf`, `drawnGroups`): each
card's own word says which it is, a card that goes from one to the other does not move, and the two ids
stay on the wire. A fold kept from before the merge folds the group only when both were folded
(`foldShown`). On a done card
Acknowledge is the quiet (secondary) button: nothing there is required of him. The phone groups by
the `/api/v1` state and lists his open cards by the route's `shown`; with the switch on the route
sends a finished thread `shown: false` (`counted` false too), so the phone's header count and its
list agree: the thread is in its folded Waiting section there, never counted. Tests:
`tests/core/org/thread-done-kind.test.ts`, `tests/e2e/thread-done-kind.test.ts`,
`tests/e2e/browser/thread-done-group.spec.ts`.

### threads_complete_task_closes

A completed task's session is stopped, so nobody closes its finished cards. With this switch on,
Walnut closes an answered thread of a task (never an org node: any `org_role`) complete for 24 hours, the thread
quiet for 24 hours, when nothing waits on him or the node (`thread-complete-close.ts`
`completeCloseVerdict`: the finished close's refusals, `waitsOnHim`, no reply of his on its way;
one stay reason per condition, `COMPLETE_CLOSE_STAYS`). The close is `how: acked`, `by: agent`,
`settled: complete` (his words open it again), `why` "Its task was completed." (no date: the row
shows when it closed); it marks nothing read and asks no model. His card moves to Done reading
"Closed by Walnut: Its task was completed." with Reopen; like every close it is in Done for a day,
then in the folded Archived group. Since 2026-12-25 it closes nothing while a message on it is unread
(until then such a card went to Done with a result still asking him to read it). `completeClosed` records the completion it was
closed for: after his Reopen it never closes this way again for that completion. Runs on the thread
follow pass and once when the switch turns on, at most 50 closes a pass, on the primary only
(`thread-complete-close-run.ts`). Detail: `docs/reference/org-and-inbox.md`. Tests:
`tests/core/org/thread-complete-close.test.ts`, `tests/e2e/thread-complete-task-closes.test.ts`.

### threads_working_by_task

A thread whose task is working is Working (a lead's Working group must agree with
the working count in its header, so a thread a lead handed to a task that is being worked on
does not go to Waiting; Waiting is for what waits on something outside, on a time or on him). With the switch on, `threadGroupOf` (`thread-groups.ts`)
takes the tasks he reads as Working now (`workingTaskIds` in `thread-at-work.ts`, from `userStateOf`,
the reading the node's header, counts and Brief sections use) and draws a thread in Working when one of
its tasks (`owner.task_id`, `tasks`) is in that set:

| Thread | Before | With the switch on |
|---|---|---|
| a thread handed to a task, pending | Waiting | Working while a task of it works; Waiting once it parks, finishes, or it has none |
| a thread of a task below, not listed for him, `new` or `working` | Waiting | Working while its task works; else Waiting (`no_one_working`): the word goes stale when a node hands a thread on and never says waiting |
| a node's own thread, `new` or `working`, with tasks | Working | Working while one of its tasks works (`task_working`); a plain task working itself on a thread that lists subtasks also backs it (`node_working`); an org lead (Main, a VP, a router) never does, being in a turn backs nothing; else Waiting (`no_one_working`) |
| a node's own thread, `new` or `working`, with no task and no owner | Working | Working: the node's own word (the overdue rule reminds a node whose thread sits in working with nothing new) |
| the same, `pending` or `answered` | Waiting | Working while its task works, else Waiting |
| the same, `needs` and not listed (his reply is on its way) | Waiting | Waiting |
| an answered thread he already read (not listed) | Waiting | Working while its task works, else Waiting |
| acknowledged, not placed | Acknowledged | Acknowledged |
| acknowledged, placed in Working / Waiting | Working / Waiting | the same |
| acknowledged, placed to close and not closed yet | Waiting | Working while its task works, else Waiting |
| his snooze, a decision asked in a task | Waiting | Waiting, whatever its task does |
| Needs you (`needs`, `read`), Done, Closed, Archived | as they are | as they are |

Every way into Waiting names what it waits on (`WAIT_REASONS`, one `waits(reason)` call each) and every
way into Working names what stands behind it (`WORK_REASONS`, `works(reason)`): a thread never reads
Working with nothing behind it (`threadGroupWhy` returns the group and the reason;
`tests/core/org/thread-wait-reasons-guard.test.ts` reads the source for both). The node whose thread it
is (`node`, the task whose Threads these are, from `backingNode` in `thread-at-work.ts`: the one function the
web and the server both ask) is passed beside the lookup. An org lead (Main, a VP, a router: `isOrgNode`, the
rule that they never do the work themselves) passes none, because being in a turn backs none of its threads:
only its tasks do. A plain task that works itself backs its own thread. For a thread of a task below the node
is never the listing one, so it never backs it. The lookup is a parameter, never
read inside the rule: a caller that gives none (an older client, the counts) gets today's groups, and
the switch is read the way `thread-done-kind.ts` reads its own (`setWorkingByTaskRead`: the server's
config cache in `thread-at-work-switch.ts`, the web's experiment flag in `at-work-switch.ts`). The
count (`threadsForHim`) never takes it: a task being at work moves a thread only
between Working and Waiting, and neither counts for him. The callers that pass it: the
`GET /api/v1/thread-states` route (a Board card's chip), `groupThreads` in the Threads list, the card
badge (`thread-badge.ts`, through `useAtWork`), and the chat top's "N working" (`workingThreads`). The
web rebuilds the lookup from the live tasks (`at-work-hooks.ts`), so a card moves between Waiting and
Working when its node's or a task's status changes, with no reload. The page header's pills count the
node's tasks and say so ("2 tasks working", "1 task waiting", `headerPillWords`); the groups beside them count
threads. The phone's port (`OrgThreadModel.group`)
does not hold tasks' status: it needs the same lookup (its task list) or an additive per-thread field
from the list route. Off: every group as before. Tests: `tests/core/org/thread-groups-working.test.ts`,
`tests/e2e/browser/thread-working-by-task.spec.ts`.

### The reads that graded a card (removed 2026-12-27)

A fast model read what an agent had put on a card and told the agent, or held the card, when it found something wrong:
whether a card that asks him carries what it names (`threads_card_whole`, `threads_card_full`), whether an answered card
asks him something (`threads_ask_is_needs`), whether a reply sent in his name shows its exact words
(`needs_his_kinds_only`), and whether an answered line holds a result (`threads_done_has_result`). A second model that
grades the first is one more thing that can be wrong, and an agent sent back reworded a right card. What a good card
holds is said once in the prompt (`src/core/tell-and-ask-rule.ts`), and a card or a line goes to him as its agent wrote it.
Two things stay as they were with the switches on: a card line's words are cut only at the store's own cap
(`THREAD_REPLY_MAX`, and a cut is told), and a close held by note lines never makes him a Needs you
([user-status.md](./user-status.md)). The marks these reads left on a thread, a letter or a Board go with its next write; the one on a
task's report is ignored, and goes with its next report.

### threads_card_check (removed 2026-12-26)

A small model read each card a node opened against the open cards of its matter, and refused one it read as the same
(`same_subject`). A second card costs him a look, a card turned away can cost him the question, so every open goes through:
its answer lists the node's other open threads and asks, and the node merges or replaces them itself. The pairs it judged
are read by nothing since 2026-12-28.

A `forNow` mark already on a thread stays until that session's next turn
end, which takes every mark off (`thread-for-now.ts` `settleForNow`); the line under his message
waits for it at most `FOR_NOW_MAX_MS` (30 minutes, `hidden-card-lines-model.ts`), which also bounds a
mark a daemon that died with no turn end left on.

**Going back to the build before.** No card is lost or changed: an earlier result kept under a summary
(`**Earlier on this card:**`, a merge's carried summary) is the summary's own text, read word for word. Pinned by
`tests/core/org/thread-one-matter-rollback.test.ts`.

### threads_audit (removed)

A small model read each node's open threads every few hours (repeats, unasked decisions, cards that
refer to what they do not show, stale and thin cards) and told the node; with `threads_auto_merge`
Walnut merged a pair a second read called one matter, with `threads_merge_lossless` without that
second read, and `threads_dup_record` listed the judged pairs under Threads. All four switches were removed on
2026-12-18 with their routes (`/api/v1/thread-audit`, `/api/v1/tasks/:id/threads/duplicates`) and
the op `thread_audit`: a node's agent keeps its own cards, and a merge happens only when it or he
makes one. The carry of `threads_merge_lossless` stays for everyone: every merge but his own carries
the moving card's summary; his own carries it only when the caller asks (`MergeOptions.carry`). The file
`org/thread-audit.json` keeps its name and holds only what the Organize key asked (`organize/ask-record.ts`), in the
shape the release before reads.

### threads_each_question (removed)

Each question he asked was its own thread while this switch was on, so that every question could be
tracked by itself. Without it, a second question on the same subject opened its own thread, and the
node's next status answer could merge it into the first one's
(`FOR_USER_THREAD_MERGE`), because the prompt said "several asks about the same thing are one
thread" and the status question offered the merge. The switch was removed on 2026-12-19 with its off
behaviour kept: only the agent he talks to files his messages (above, "What a thread is"), so a
question of his is filed like any other message; no merge of a thread his question opened is refused
(`own_question` is gone); Walnut no longer makes one card of two questions one reply answered ("one
reply, one card", `mergeOneReply`, is gone); and no prompt sentence, status question or hint treats
a question's thread apart. What it brought and every node keeps:

- **His words about a thread go with it** (`carryHisWords` in `threads-model.ts`, called by the
  store's close and merge). When a node closes a thread, or merges into it, quoting words of his
  (`user_words`) that sit in a message filed on another open thread of that node, the message moves
  under the thread it speaks of: with its whole thread when it is alone there, else alone. The thread it leaves stays as it was. Only a
  message the agent quotes whole moves; one that says more keeps its thread, where the rest is
  answered (2026-12-27: code read whether it asked something) (without this, a message that only
  asks for a close closes the right thread and stays behind as a card of its own, waiting for an
  Acknowledge). Guard: `tests/core/org/thread-close-words.test.ts` reads the store
  and fails on a write that takes `user_words` without carrying them.
- **Merging** (`mergeThreads`, every merge goes through it): a thread his question opened
  merges like any thread (until 2026-12-19, one still waiting
  for its answer was refused `own_question`). When the reply that carries the merge answers his
  question (`mergedState`: a card line of the reply that ends the turn his question came in,
  `ReplyTurn`: his messages to that session after what its last ended turn read, up to this turn's
  end; a question of an earlier turn with no answer is not this reply's), a target put aside reads answered,
  any other keeps its state, and a question answered before leaves the target's state as
  it was (`mergedState`). His own words asking to combine them (`user_words` quoting a message of
  his on that node's threads, `askedToCombine`) still let his words join a card waiting on his
  decision (`joinRefusal`, under "His own messages" below).
  The merged thread stays on its node as a closed record (`thread-merged-record.ts`): its id, title
  and state, closed `dropped` at the merge with `mergedInto` (the id and title of the thread it went
  into, who merged it and when), and no message, so his words are only in the thread it went into.
  His closed list shows it as one quiet line ("Merged into" the target's title as a link that opens
  it, who, when; nothing to act on but its close key, which folds it to one line as every card's
  does: `MergedThreadRow.tsx`), and every closed row says its reason in plain words, naming the task
  that did it when it is not this node (`closed-reason.ts`). `thread_get` of the old id answers "<id> was merged into <id>
  <title> by <who>, <when>" and reads the thread it went into; `thread_list` with `closed` or `ids`
  lists the record with `merged_into`. It is out of sight after its week like any closed thread. A merge
  across the task tree leaves the record on the pointer of the task he saw it on (`mergedInto` with
  that task), and none on the task it went to; a thread made only to carry one message on
  (`thread_split` with `merge_into`) leaves none. Older releases read a JSON file with a record as
  before this change (a closed thread with no message is dropped on read), and their database read
  sees a closed thread of a kind they know (`tests/core/org/thread-merged-record.test.ts` runs the
  newest release's reader on the new data). Going back to the release before: with the JSON store
  the older reader drops the record, so the thread reads as gone, as it did then; with the database
  store (the `threads_sqlite` switch, off by default) the older reader keeps it as an ordinary
  closed thread until its week is over, and until then an old id opens that empty closed card
  instead of the thread it went into. No data is lost either way. The same holds for an answer the
  node took off (`answerOff` on the message, `thread-answer-off.ts`): the release before keeps the
  mark but does not honour it, so its answers job may put the same reply back under his message;
  this release reads such a file with that reply off again. The thread it went under keeps its id (`was`, with
  the ids merged into that one before, newest first, at most 20): a session, an op or a card that
  still holds the old id names the thread it is under (`threadIdNow`, read at every way in that
  takes a thread id; a thread that lives on the node wins over the pointer a moved thread left).
  A thread that moved to another task and was merged there before the id was kept (2026-11-27)
  left it only on the pointer of the task it came from (`movedTo.merged`): once after every start
  those pointers are read and each missing id is written onto the thread it joined
  (`thread-merged-ids.ts` `keepOldMergedIds`; only `was` changes). A merge inside one task before
  then left no pointer, and its id stays unknown.
- **The top of the chat says how many are being worked on**, for every node since 2026-12-19 (a question still
  being worked on sits in the folded Working group, so a line that counts only what needs him would
  read as if that question had no thread). After its own words the line reads "· 2 more working" (never "1 thread · 1 working",
  which read as one thread in all) and the bar "2 working" after its pager, the
  Working group's count (`top-thread-model.ts` `workingThreads`, `hiddenParts`, the one place the
  words are built); with nothing for him the line shows alone ("2 threads working · Open", a click opens the
  Threads on the first of them, Working open). One line of text, no card; a thread moving between
  working and answered changes only its words, never its height or the chat's scroll. Every count
  for him (badges, the red line, Org rows, the tab, `user_status.threads`, the phone) stays
  `threadsForHim`. The phone draws no top of the chat, so it has nothing to change.
- **His answer from a card is never his question, and goes to the thread that asked** (the reason:
  a task asked one decision in its report, in a decision letter and on the letter's thread; he
  tapped an option on the report's ask, the answer reached the chat as `Answer to "<ask>": <label>`
  naming no thread, the quoted ask's question mark made it "his own question", and it opened a
  second card no merge could take while the letter stayed open). The frame is read where it is
  written (`user-status.ts` `parseCardAnswer` beside `askAnswerText`). Such an answer finds its thread
  by the question it quotes (`card-answer-thread.ts`): the thread that asks it word for word (case,
  spaces and punctuation aside, or cut the way a button quotes a long one), whatever he answered. A question in other
  words is another one, also when his pick is one of its options (2026-12-28): his words stay in the
  chat, the card keeps asking, and the agent says itself which card they end (`words=`,
  `answer-said.ts`). A thread still waiting on him comes first; two that fit, or none, is no answer and
  the message is filed as before. The frame escapes nothing, so an ask that holds `": ` itself (a quoted
  name, then a colon) can end at more than one place: the resolver tries every reading
  (`cardAnswerReadings`, at most eight) and takes the longest ask that is one of the thread's (a shorter
  one is a piece of it), and of several threads the one alone with the longest quoted ask. His words are
  what follows that reading (an ask cut at its first `": ` would have the rest of it read
  as his words, and the answer would find no thread).
  `thread-capture.ts` files it there, never a new thread, and every arrival of the send answers a
  live decision letter that thread holds with his words, once (`follow-up-answer.ts`,
  `letter-follow-up.ts`, with `threads_one_card`). Guard: `tests/core/org/card-answer-thread.test.ts` lists every file that
  builds the frame (the web's and the phone's) and fails on a new one;
  `tests/e2e/letter-thread-follow-up.test.ts` sends one on a real server.
- **A reply that answers it marks it answered**, on every node since 2026-12-19 (`src/core/org/thread-answered-check.ts`;
  without it a thread can still read as working after its answer is in the chat: the question's
  turn ends on an interim reply, kept under his message, and the real answer comes later
  in a turn a teammate's result started, with no line for the thread). After every stored turn-end
  status answer (`status-question.ts` `saveStatusAnswer`, the node's own lines first; a quiet turn
  asks no status and runs nothing), the turn's last words are read from the node's chat, and ONE
  fast-model call per reply reads them beside the list of his questions whose threads he does not
  see, asked in the turn the reply ends (otherwise a reply could be attached to a vague older
  question in another thread; a question of an earlier turn is the node's own line's to answer,
  so the case above, the answer in a turn a teammate's result started, is that line's now) (new,
  working or waiting; not needs or answered, not closed, moved, snoozed or acknowledged with
  its result; never one a line of the node spoke for since that reply, of any kind, a reply's card
  line or its status answer's line: the node's word wins, `lines-spoken.ts`, in memory; nothing of his on it after the reply, no newer answer on it, and read by the node: his
  question's row is before the reply in the chat, or an answer from the chat is on it, so a question
  he sent mid-turn waits for its own turn), and answers `ANSWERED: 2, 5` or `NONE`: a
  question is named only when the reply clearly gives its answer, not when it only promises, reports
  progress or speaks of something else. Per reply, never per thread: a cap per thread could be used up on
  a busy lead's replies about other matters before the real answer comes. Each
  reply gets one locked write by Walnut. When it answers several of his questions, their threads
  become ONE (two cards holding one answer would repeat it): the oldest
  question's thread keeps and the others merge into it (`mergeThreads`, so his messages, tasks and
  watch go with them); one that cannot merge (a letter or a choice it holds) is left as it was (it
  holds a decision for him, which this check never marks answered: the node's own line does). The
  kept thread's title then names every question it holds, in the order he asked, each title cut to
  its share of the limit (otherwise a card holding two unrelated questions would read as the
  earliest alone); it stays Walnut's stand-in unless the node wrote every one of them, so the
  status question still asks the node for one title that covers the card, and a title held for the
  kept question alone (`titleHeld`) is dropped with the old title. On
  that thread the reply, marked `judged`, replaces the interim answer under each question it answers
  (an answer he wrote after stays his; the reply goes under his later words), the thread reads
  answered (his Done), and the summary written while it was out of his sight is cleared unless the
  node wrote one after its status answer was stored, so the card's line is Walnut's stand-in from
  the answer itself (`thread-view.ts` `cardView`). For two hours after the reply it took for the
  answer (`JUDGED_REOPEN_MS`), and only while he has not reacted (no Acknowledge, mark, or word of his
  anywhere in that chat since), a thread the check answered stays a candidate, so a later reply the
  model names replaces an interim reply it took for the answer; such a thread never takes part in a
  merge (beside a question still waiting it is left as it was, alone only its answer is replaced), so
  his fresh question keeps its own card (review 2026-11-26). An older build keeps the `judged` field and
  reads the answer as before. Bounds: one call per reply (each reply judged once per node, in memory, bounded), at
  most 12 questions in the list (the questions still waiting first, newest first, then those answers
  the check wrote that may still be replaced, which the cap cuts first; older waiting ones wait until
  newer ones are answered or closed), each title cut to 200 characters, his question to 300, his last later word there to 200,
  the reply to 3,000; none for an agent acknowledgement or a reply with no prose (a short reply is read:
  under 40 characters was skipped until 2026-12-04, two full sentences in Chinese). A call reads
  about 1.8 KB typically (two questions, a 600-character reply) and at most about 13,100 characters
  (12 questions at their cuts, a full reply). **A question the list call names is read a second
  time, alone beside the reply, and only a YES that quotes the reply marks it** (`confirmNamed`;
  2026-11-26, the first day in real use: 61 replies judged on three nodes, one thread marked, and
  that one got a reply about another matter). The second call has one question to hold the reply
  against: it says in two lines what the question asks and what the reply is about, then ends with
  the sentence of the reply that answers it in quotes and `=> YES`, or `"-" => NO`
  (`CONFIRM_JUDGE_PROMPT`; the thread's title names the matter for a question that names nothing
  itself). `readConfirm` takes a YES only when the quote on its verdict line, or alone on
  the written line right above it, is in the reply: letters and digits compared, the pieces around
  an ellipsis in their order, each weighing 4 or more and 12 in all (a CJK character weighs 3). A NO, two verdicts, no verdict, a quote inside a
  line of reasoning, words the reply does not hold or a paraphrase leave the thread as it was. At
  most 4 named questions are read again per reply, side by side; a fifth is left as it was, and a
  second read that ends after the check's 120 s deadline writes nothing (the log line says `late`).
  Measured on copies of his real threads (private, never
  committed; 22 cases: 9 real answers, their replies against a list without the question, 3 replies
  that only hand the work on, and the day's wrong one), each 8 times. Through the Claude Code CLI,
  as a `claude_cli` provider calls the fast model (it thinks first): of 80 replies about another
  matter the list call named a question once and the second read refused it, 0 marked; of 72 real
  answers 64 were named and 63 marked; the 24 hand-ons were never named. Called directly (a Bedrock
  or API provider, no thinking): the list call named a question in 16 of 80 such replies (and in 9
  of 20 runs of the day's wrong reply), the second read refused all 22 questions named, 0 marked;
  of 72 real answers 71 were named and 50 marked (14 of the 21 left were two answers the second
  read said NO to every time, the rest a YES whose quote stood inside a sentence of its own). One log
  line per reply (`org threads: answered check`: the candidates, the threads the list call `named`,
  the ones of them the second read `refused`, the ones it never read (`unread`: past the 4, or past
  the deadline), marked, merged and left, the list call's `ms` and the second read's `confirmMs`).
  The model can still be wrong both ways: a real answer it leaves out or does not confirm stays out
  of his sight until the node's line or the 30-minute overdue reminder moves it (as before); an
  interim reply both reads take for the answer shows in his Done with that reply as the answer until
  a later reply replaces it or the node's thread_update moves it (a line keeps an answer he has not
  read in his sight). Tests: `tests/core/org/thread-answered-check.test.ts`,
  `tests/core/org/thread-answered-check-guard.test.ts` (every caller of `applyStatusAnswer(`, the save
  reaching the check, one list call per reply, nothing written before the second read, and every
  module under `src` that calls the fast model listed with what its word can do: one whose word writes
  a card must check the model's quote), `tests/e2e/thread-answered-check.test.ts` (a busy node, and
  a reply about another matter that the list call names a question for, among them).
- Guards: `tests/core/org/thread-each-question.test.ts` (the predicate, the reaction words, and his
  chat message filed with no join for its timing, a question or not).

### His own messages: one matter, one card

One matter, one card (until 2026-12-25 the switch `threads_one_matter`). Follow-ups on one
subject (a why about the answer, an objection to it, a branch of the same question) must not each
open a card, and with `threads_each_question` the node could merge such a card
only once answered. The session he talks to judges it, not a side check, because it knows the
subject, and the message lands in its thread in the first place:

| Part | What happens | Where | Tests |
|---|---|---|---|
| Filing | A message of his that names no thread gets a thread of its own for now (out of his sight while new or working): it is his held chat (`forNow` and `chatOnly`: no card, offered to no session) until the turn places it (below, "His chat message is chat until the agent tracks it") | `thread-capture.ts`, `threads-model.ts` `fileMessage`, `thread-one-matter.ts` `forNowMark` | as before |
| The rule | Whose thread a message is: `AGENT_OPENS_TAG_RULE` since 2026-12-19 (below) | `thread-rules.ts` `AGENT_OPENS_TAG_RULE` | `tests/core/org/thread-layers-prompt.test.ts` |
| The block, cut to what a session needs before it writes | The whole Threads block is one short text: what Threads are for him and that his card is written from the reply's last lines, the line's form once as an example and its states, whose thread a message is, a decision as `needs` with ask, options, kind and why, never a made-up id, the proof's path in the summary and the reply, nothing about threads in the visible words, one place per update and his inbox only for what has no thread while he is away. Enforced details live in the refusals that fire, not the block: one line per thread, at most 6, at the reply's end and a quote as `&quot;` (`lib/card-tag.ts` `readCardTags`), a decision's kind, why and options and a merge's words as the line's attributes (`reply-card-stop.ts` `CARD_STOP_LINES`), a thread_create waiting on him without its kind (`user-kind.ts`); what the note on his message gives (the id, `title`, the merge line) is not said again. A task's block 5106 to 3063 bytes (about 1614 to 996 tokens), Main's and a lead's 4136 to 2697 (about 1315 to 879). A first wording that said to show a line to him only in backticks made a replayed session wrap its real lines in backticks (17 and 26 of 77 replies): the block says to write each line bare. A running session is told the reworded line under one frame (about 200 bytes more than the block, once). 2026-12-11 (the context holds only what is needed), cut again to what a session needs on every turn: 3,614 to 2,241 characters in a live worker's prompt (the card read on), the reply-as-card block 3,233 to 1,842 bytes (2,009 with the card read off). Kept, since nothing else says them in time: a decision's kind, why and its 1 to 5 options (else every first decision line is refused at the turn's end) and a thread id only Walnut gave (its refusal does not hold the turn in one-matter mode). What left is said where the session meets it: a merge not alone and a latest past its width in the refusals, when to open a thread and never as a progress feed in `thread_create`'s description, one place per update for any task with Threads on, a decision on a thread as its needs line and the proof never only in a letter in `human_inbox_send`, what needs him while he is away and a decision as `action_required` in the `user-away` hint. The card-read sentences (what each thing named is, write to him as "you", point at nothing the card does not write out, answer once) leave only while `threads_card_full` is on (`thread-rules.ts` `withCardRead`); off, they are said as before | `thread-rules.ts` `threadsRules`, `TASK_LAST`, `ORG_LAST` | `tests/core/org/thread-one-tag-size.test.ts` (caps, what it keeps, the refusals that teach what left it) |
| The note on his message | His held chat gets `his message (#n) is chat until a thread takes it.`: no thread id offered and no line asked; a decision waiting on him and the threads closed since are still named. A new thread of his message that is no held chat says `filed as new thread th-x (#n).`, the open threads, and the join as a call: ` Same subject as an open one: thread_update {"id":"th-x","merge_into":"th-..."} instead.` (until 2026-12-19 it said "for now" and asked for a merge line) | `thread-capture.ts` `threadHintText`, `cardLineWords` | the same, `tests/e2e/thread-one-matter-join.test.ts`, `tests/core/org/thread-agent-files-place.test.ts` |
| The join | The reply's merge line joins it in that one turn; his words of that turn are answered by that reply, so an answered card stays answered (`thread-question.ts` `mergedState`; before, the kept card turned working and stayed so once the answer was read). This needs the turn's start: with none known (after a restart) a merge reads as before. The op's merge (`thread_update merge_into`, a split into another thread) carries the calling session's own turn too, so both ways join alike (`org-threads-v1.ts` `callerTurn`); another node's or his own merge is as before. A join of a thread holding any words of his onto a thread waiting on his decision (needs, its choices, a letter, a Board choice) is refused in words that say to leave them apart (`thread-one-matter.ts` `joinRefusal`, in `mergeThreads`), and so is a node's `thread_file` of his free words onto one (`fileRefusal`); his own words asking to combine them, and his own Follow up on the card, still go | `thread-one-matter.ts`, `threads-model.ts` `mergeThreads` | the same, end to end through the real card-line path |
| Placed, by the session's own word | The rule alone is not enough (a session can give each follow-up's thread its own answered line and never join). Filing marks the new thread `forNow` (only his chat words that name no thread; one builder makes every new thread of his message, `threads-model.ts` `hisMessageThread`), and `chatOnly` beside it. The mark lives for the turn that made it only: every turn end that read his message clears it, a cut-off or failed one too and one said while a helper of the session still runs (a withheld end: a session with background helpers can end every turn so, and its apart lines would never be stored), and so does a message of his he files into that thread by name (he chose it). The placement is read from every message of the turn (a later plain line never takes a reason back). An end that never read his message (still in the session's queue, or filed after it) leaves the mark for the turn that does (row `how: unread`). Every way an end skips the settle is listed with its reason in `tests/core/org/for-now-settle-guard.test.ts`. At the turn end the session's lines alone place it (`settleForNow`): its own line saying why it is another subject (`apart="<why>"`, any reason it gives; kept on the thread as `apart` with the threads it was kept from) keeps it apart; else the turn's lines open it, join it to the one thread they write, or leave his message as chat (`thread-chat-first.ts`, below). Since 2026-12-19 nothing else places it: the Stop check's hold (one hold per turn naming every unplaced thread with the lines that place it) and the turn end's model judge, whose `same` was a proposal to the session, are gone. Another read of Walnut's that a thread of his is an open thread's subject (the status answer's merge) is only a proposal (`proposeRead`, `thread-for-now-propose.ts`): his message stays its own card and one line rides the node's next message (`status-riding.ts`, one item per thread, nothing starts a turn) naming the thread, the open thread it reads it as and the two ways: `The same subject: call thread_update {...}; another subject: <its apart line>.` It rides as a line that asks the node's word (`rideLine`'s `asks`), under its own head after the status close, "Asks something of you in your next reply"; so does every telling that asks a step (a card line's refusal or a part he needs, his Acknowledge to place, another task's write to read), so none sits under the close that says nothing asks the node to act. Its apart line keeps the reason on the thread (`apartOverWalnut`); with no answer it stays its own card. Never proposed: a thread waiting on his decision (either side, checked again inside the write), one kept apart from the candidate, one the node placed meanwhile, one whose turn mark is still on. Walnut's other merges of his threads never cross the node's word either: the answered check's group (`thread-answered-check.ts` `markAnsweredGroup`) asks `walnutMayMerge` first: never a pair kept apart, never a thread carrying an `apart` the node wrote (`tests/core/org/thread-followup-joins-doors-guard.test.ts` names each Walnut merge with its apart check). One log row per decision (`one matter: placed`: the thread, who placed it, how, the kept thread). A pair kept apart is never a repeat candidate (`thread-audit-rules.ts` `repeatCandidates`). The candidate threads are one function (`joinCandidates`: open, not itself, not waiting on his decision). Both fields are optional: the last release reads and keeps them, and the new reader reads its files as before | `thread-for-now.ts` `settleForNow`, `thread-for-now-propose.ts`, `thread-one-matter.ts` `forNowMark`, `keptApartPair`; `reply-card.ts` `turnEndedWith`; `threads-store.ts` `mergeThread` `when`; `card-tag.ts` `apart` | `tests/core/org/thread-for-now.test.ts` (the turn's marks, candidates, reasons, the source guard over every thread literal holding a message, back and forth with the last release), `tests/core/org/thread-for-now-settle.test.ts` (the placement from every message, an unread thread kept), `tests/e2e/thread-for-now-withheld.test.ts` (apart given in the reply, the turn ending withheld; a later notice turn after a restart places nothing again), `tests/e2e/thread-for-now.test.ts` (apart, nothing asked alone, switch off), `tests/e2e/thread-status-merge-proposes.test.ts` |

The line under his message that says where Walnut filed it (developer switch "Show lines Walnut
hides", `web/src/components/sessions/hidden-card-lines-model.ts` `filedRow`) is not drawn while the
thread is still unplaced (`forNow`); once the turn placed it, it reads "Filed under" the thread it
joined (a merged record opens the thread it went into), or "New thread" for one kept apart. Proof:
`tests/e2e/browser/filed-line-for-now.spec.ts`.

Off: today's text, note and joins.

#### A join his decision stops, and a card a new decision replaces

A join of his words into a card that waits on his decision is refused, and the refusal says to merge
again once he has decided: Walnut never makes that join later by itself (`thread-one-matter.ts`
`joinRefusal`). A letter or Board choice that ended (`done`) or was set aside (`off`) no longer waits on
him (`waitsOnHisDecision`, by `liveHeld`).

A card named in the `supersedes` of a new decision keeps what is on it: only its own open question
ends as replaced. Its answers stay on it, what he has not read stays unread, his words stay his, and it
goes on by the one status rule (`thread-status5.ts`); the new card holds the new question alone
(`tests/core/org/thread-superseded-keeps.test.ts`). The question that ended carries the new card's id
(`ThreadReply.replacedBy`, read by `thread-ended.ts` `askedNowOn`), and Walnut writes no words on the card.
With nothing on it still his the card closes; every door that closes a card without an act of his asks that
of the one status rule (`thread-status5.ts` `holdsForHim`: unread words, or ones snoozed until later),
never of a count of its own (`tests/core/org/thread-replaced.test.ts`).

Until 2026-12-25 two switches did more: `threads_join_later` kept a refused join (`joinAfter`) and made
it after his decision, and `threads_decision_one_card` folded the replaced card out of his sight
(`foldedUnder`) with a copy of its words under the new question. Both are gone, because the AI in
charge merges threads and Walnut never does by itself; a stored row that still has either field reads
as without it, and an old key in `config.yaml` is ignored.

#### threads_layers: a separate question of an open thread, at every door

With two words only, merge (one card) or apart (two cards), a door has no place for a separate
question of an open card's matter: it becomes a second card or is merged away. A thread check notice
that says only "Merge" leads a node to merge such a card, and a merge must not lose the card's
summary. With `threads_layers` on every door names three ways:

| Way | Which asks | Example (a paper-boat race) | What happens |
|---|---|---|---|
| join | an ask that serves the open thread's work (how a part works, a why, a number or method for it, an objection to or correction of your answer) | the angle of the boat's fold | merged into it (a merge line, `merge_into`) |
| under | a separate question of it, which he would follow as its own line (a second decision or piece of work) | which paper to use | a row under it (a card line's `under="th-..."`, or `branch_of`) |
| apart | a tangent, another matter (another thing, a person, a story) | "who invented the lighthouse" | its own thread (`apart="<why>"`) |

Off, the doors are as before, with three differences that stay: a merged record keeps `opened` and
`apart` (an older version spreads and ignores them), the `one matter: placed` row of a session's or
his own join is written by the store (so his own merges are logged too), and every merge that is
not his own carries the moving card's summary (below).

| Door | With `threads_layers` on | Where |
|---|---|---|
| The card line | `under="th-..."` beside the line's state (never with merge or apart). Read only with the switch on: off, it is no attribute, refused in the words it had before (`readCardTags` `{ under }`). The turn end writes it through thread_update's own write (`patchThread`), and a refusal is told as every other line's | `lib/card-tag.ts`, `reply-card-stop.ts`, `reply-card.ts` `writeCards`, `reply-card-told.ts` |
| The Stop hold | Gone since 2026-12-19 (it named the three ways, with the threads it could join or go under, for each thread his message opened that the turn had not placed). A line's `under` places the thread, as a merge or an apart does | `reply-card-stop.ts` (a refused `under` holds the turn with the store's words) |
| The turn end | A thread put under a parent loses its `forNow` mark in that write (`patchThread`). A thread whose mark goes with no reason of the session's stays its own card. A line of the node's keeping it apart (`apart=`, any turn) takes off a placement an older Walnut made and keeps the reason (`thread-for-now.ts` `apartOverWalnut`); only the session's own `under=` or `branch_of` joins (`thread-followup-joins.ts`, guard `tests/core/org/thread-followup-joins-doors-guard.test.ts`, which also lists every merge Walnut writes as its own writer). The turn end's model judge is gone since 2026-12-19, Walnut's own grouping since 2026-12-28 | `thread-for-now.ts` `settleForNow` |
| Refusal words | A merge into his decision (`joinRefusal`), the note on his message, the create answer, a refused merge line and a Done line with nothing new: each names the branch beside the merge | `thread-one-matter.ts`, `thread-capture.ts`, `threads-held.ts`, `reply-card-stop.ts` |
| The always-loaded rule | Says nothing of a parent: his message is chat until a line takes it (`AGENT_OPENS_TAG_RULE`), and the per-turn hints name the three ways | `thread-rules.ts` |
| Walnut's own grouping | Gone since 2026-12-28 (`threads_layers_auto`): a thread hangs under a parent by the agent's word or his hand alone. The placements it made stay, each with its Take out, and a thread taken out of one is never put back by Walnut. An installed app still reads the switch to draw them, so it is told on as Threads are (`GRADUATED_THREADS_EXPERIMENTS`) |

What a card shows of its parent (2026-12-03): nothing is nested. Every thread is its own card in the
list or group its own state gives it, as with the switch off; a thread under another carries one quiet
line under its title, "Parent: <parent title>" (`PARENT_LABEL`), the title always a button, and nothing
else of the parent. A parent that is a thread the node holds (drawn or folded, closed too) takes him to its
card, brought into view and marked, the folded group or the Done part it sits in opening first (and on the
card above a chat, the Threads pane first). A parent that is only a name (`tp-...`, a name a session gave
sibling threads), or no thread here, takes him to the first OTHER card under that parent, the next one on
each click; with none drawn the button is disabled and says "No other thread under this parent here"
(`ParentLine.held`, `ParentLine.siblings`, `thread-layers-view.ts` `parentLines`;
`web/src/components/org/ThreadParentLine.tsx`; one focus path, `askThreadFocus`; spec
`tests/e2e/browser/thread-parent-line.spec.ts`). The same line
says who put it there, with one Undo ("grouped by Walnut · Undo"). The parent's own card says nothing of
its branches. Detail: `org-and-inbox.md`, "Threads under a parent".

### Only the AI merges, splits and moves threads

No control in the web app merges, splits, moves or groups threads (merging and moving is
done by the AI only, and can be undone; guard, by the write a control calls:
`tests/web/thread-organise-by-ai-guard.test.ts`). Every route and op that does stays, for sessions.

What an agent or Walnut did is on the card, one quiet line with who did it and one Undo
(`web/src/components/org/ThreadUndoLine.tsx`): "Fence" merged in, split out of "Fence", 2 messages
moved here from "Fence", moved here from another node, taken out from under a parent. The parent line
carries its own Undo, and a merged thread's closed row carries the merge's. The line names the newest
change; a move or merge of his own from before reads the same, by "you".

- What can be taken back is one function on the server (`src/core/org/thread-undoable.ts`), served on
  each row of the thread list as `undoable`; `POST .../threads/:thread/undo {kind, at, thread?}` asks it
  again (`thread-change-undo.ts`), both on the threads as stored. `409 undo_gone` says in a sentence for
  him why one cannot go now (it was undone already, the other thread is closed or waits on his decision,
  the task it came from takes no thread any more).
- What can be undone, and for how long:

| What the AI did | Undo | How long |
| --- | --- | --- |
| Merged a thread into another, on one node or from another node's Threads | the thread is back as it was, on the node it came from; the note of what the merge left open goes with the merge. Also when he closed the kept thread since | while the merge's record is kept (a week) |
| Split a thread, or moved messages of one straight into another | the messages are back, with the marks of the merges that brought them there, so those keep their own Undo | a week |
| Moved a thread here by hand (`thread_move`) | it is back on the node it came from | a week |
| Put a thread under a parent, or took it out | the parent it had before, else none | no end for a parent; a week for one taken out |
| Moved a thread because its work moved (a task handed on, a topic's new host) | none: the thread goes where its task goes | |
| Placed his chat message on a card as its turn ended | none on the card, for it is a filing; the message's own closed row has one | a week |
| Merged into a thread that was merged on since; or that holds nothing else | none until that is undone | |

- Each change keeps what its Undo needs: every merge one record, on the node of the kept thread, moving with it
  (`mergeKept`; with `home`, the node a thread of another node came from), a split the thread it came from
  (`splitFrom`), messages moved straight into a thread that same record there (`tookIn`), a parent the one
  before it (`branchBefore`, read off every write).
- A merge is taken back in one place (`thread-merge-back.ts`), all or nothing: with another node in it, that
  node is asked first, its copy goes in, and the merge is taken back in the write that lets the thread go.
- Undos may be pressed in any order. Where a message goes is worked out from what stands now, by one function
  (`thread-home.ts` `placeNow`): the thread it began in when that is open, else the thread that one is merged into
  now, with that merge's mark; on another node, it goes there. A message back in a thread it had a number in takes
  that number again (`thread-message-numbers.ts`), and its reply-to follows. What each merge, note and move changed
  of a thread are steps on it that come off in any order (`thread-kept-fields.ts`): a later one remembers what stood
  before the one taken off. The guard is `tests/e2e/thread-undo-any-order.test.ts`: random changes over three
  threads of two tasks, then every Undo in a random order.
- A record keeps only what its merge changed: a long text as an edit of what the merge left, so 60 merges of 2,000
  characters keep 170 KB beside the threads, and it grows with the words merged. It is out of reach after its
  week, as any closed thread.
- What was written since the change stays. What he did since is not asked again: a decision the two threads
  asked as one and he answered is asked by neither, a question answered since comes back answered
  (`thread-unmerge.ts` `settledSince`), and a reply he acknowledged is acknowledged on the thread that comes
  back, which closes if that was all it had for him (`thread-acked-since.ts`); no phone notice goes out for a thread that is back.
- Each Undo is told once, with the next message: to the node whose session made the change, to the node that
  loses the thread and to the one it is back on.
- His unsent words and pictures belong to the message (or the thread) he was writing on, and stay under the
  key they were begun with; the card that holds that message now draws them, in the Reply of its box. So a
  merge, a split and their Undo move no words, and a Send goes to the message he wrote on and reads only
  what he had before him (`web/src/components/org/thread-box-draft.ts` `messageOf`).
- His own answer to a question belongs to that question the same way: it is kept under the question's key
  (`decisionDraftKey`), so another question asked in its place has an empty field, whatever view draws it. Words
  for a question the thread asks no more stand under the card in a field of their own that says so
  (`thread-box-reply.tsx` `WordsAtEnd`), and go as a reply, never as an answer.

**A closed thread is never deleted.** A week after its close it is out of sight: no list, count or
reminder holds it (`threads-week.ts` for a file, `threads-db.ts` `readNodeRows` for the database), and it
stays stored with every word, for it may hold his words or an answer that stand nowhere else. It stays his
to find. A call that names it by its id reads it and writes on it (`threads-named.ts`: a request with the id
in its path, its query or as a value of its body, the lookup behind a link, his reply, a turn's card lines), and a search
finds it (`search/thread-index.ts`). On the page every place that draws one card names it by its id, and one the node's
list does not hold is read by that id, for that place alone (`web/src/components/org/named-threads.ts`), and again when a
change names it. The id of a thread merged into another names that other one there, drawn once. Reopened it is an open
thread. One written on and left closed is in sight for a week more; a title, its line of where it stands (`latest`), a
mark or his closing it once more leaves it where it is. Until
2027-01-01 a sweep deleted it after the week, and past 200 on a node sooner. An older release still does both on
the data it opens. Nothing takes a thread or a message out of the store but the places listed, with a reason each, in
`tests/core/org/threads-never-deleted-guard.test.ts`.

A closed parent is in sight while anything hangs under it, and for a week after the last one left
(`parentsKept`; a question of the task that no reader sees while `ask_threads` is off counts too). **After
going back to the previous release this no longer holds**: that release deletes a closed parent more than a
week old, with its messages, even with something under it. The threads under it stay; the parent does not
come back when this version is installed again.

A parent merged into its own branch leaves no branch out of its layer: that branch is the parent now
and the other branches hang under it (`thread-layers.ts` `branchesAfterMerge`). Every merge that is
not his own carries the moving card's summary (newer first, the other as the earlier note:
`threads-model.ts` `mergeThreads`; what `threads_merge_lossless` did, kept for everyone when that
switch was removed on 2026-12-18). His own is his hand or a merge he asked for (`user_words`, a
merge line's `words`), and carries only when its caller asks (`MergeOptions.carry`). A result
he already acknowledged (his Acknowledge, or marked known since it was written) never goes above the
kept card's own summary: it is the earlier note under it, and the summary of a kept card that has none
(a merge drops no result). A merged record keeps who
opened the thread (`opened`: the node, or his message and how it came, never the words) and the
node's `apart`; each placement of a thread his message opened writes one row `one matter: placed` (a
session's or his join and branch from the store's own write, with `how` joined or branch). The guard
for the class reads every merge call (one entry per call in a declaration) and every merge word from
the source: `tests/core/org/thread-under-doors-guard.test.ts`; the three ways named alike at every
door: `tests/core/org/thread-layers-prompt.test.ts`; the flow on a server:
`tests/e2e/thread-under-doors.test.ts`.

### threads_chat_first (everyone's since 2026-12-19): his chat message is chat until the agent tracks it

Once part 2 of `threads_agent_files` (2026-12-16). On 2026-12-19 it graduated with
`threads_agent_files` and `threads_explicit_open`: no switch of its own, everyone's with Threads on.
It acts where the provisional mark does (`thread-one-matter.ts` `forNowMark`). A lead counted six placement asks for seven of his
messages. What happens:

| Part | What happens | Where | Tests |
|---|---|---|---|
| Filing | A provisional thread (`forNow`), also marked `chatOnly`: his held chat. No session is offered it as a thread (the open-thread list, `thread_list` for any session caller, the status question, the tidy reminder, a create's receipt) | `thread-one-matter.ts` `forNowMark`, `thread-agent-files-switch.ts` `heldAsChat` | `tests/core/org/thread-agent-files-place.test.ts`, `tests/core/org/explicit-open-chat-held-guard.test.ts` |
| Note on his message | `his message (#n) is chat until a thread takes it.` No thread id offered, no open list, no line asked; a decision waiting on him and the threads closed since are still named | `thread-capture.ts` `threadHintText` | same |
| Prompt | `AGENT_OPENS_TAG_RULE`: his messages are chat until a thread takes them; a new matter is `thread_create {from: "chat", title, tldr, description}`, which first lists the node's open threads when it holds any (call it again with `into` or `separate_reason`); more of an open thread is the session's lines for it; time decides nothing. A running session is told once by the migration note `threads_explicit_open` (in force with Threads on) | `thread-rules.ts`, `src/core/sessions/migration-notes.ts` | same, `thread-one-tag-size.test.ts`, `tests/core/sessions/migration-notes.test.ts` |
| Opening a thread for it | `thread_create` from "chat", by a session only (a person's call is refused). On a node with open threads the first call opens nothing: it answers `listed: true` and `open_threads`, every open thread one compact line (`th-... state "title": tldr`, no row cap), and words naming the two ways on. A card waiting on his decision is marked `(his decision waits: not for into)`. Past 6,000 bytes of lines (the CLI counts its 8,000 in UTF-8 bytes, a Chinese character 3), the rest are one last line of their ids, so every open thread is named. The call again with `into: <open thread id>` puts his chat messages of this turn on that thread, a join with no closed record left (`record: false`), and opens nothing; every join is tried first on the file as read, so a refusal (his decision waits there) puts none of them on it, never part of his turn; with `separate_reason` (10+ characters) it opens the thread, takes his messages of this turn and answers its id. It takes every message of his still held this turn, on the one thread, or with `messages: ["#22"]` exactly those (the numbers read as a line's `continues` reads them, `card-said-places.ts` `requestNumbers`), and the answer names what it took and what it left held; a number not held this turn, or on a thread already, is refused and nothing is taken (2026-12-21: a create took only the oldest, so his #22's thread came third). `into` takes the same set. A node with no open thread, or a held call the drain replays (its turn is over), opens at once. `thread_file` without `thread`, called by a session on a node with open threads, answers the same list and files nothing until it is called again with `thread` or `separate_reason` (review 2026-12-20: the reminder sent sessions there and it opened a card at once). Every thread opened so carries `chatOpenedBy`, whether it took a message of his or none (the benchmark counts them) | `thread-explicit-open.ts` `chatOpenChoices`, `chatChoiceLines`, `attachChat`, `openChatThread`; `src/web/routes/org-threads-v1.ts` `openForHisChat`; `src/ops/org-threads.ts` | `tests/core/org/thread-explicit-open.test.ts`, `tests/e2e/thread-explicit-open.test.ts` |
| Any other write | A write that changes a chat-only thread (the node's `thread_update`, a line, a merge into it, a split, a decision, tasks, a title) takes `chatOnly` off: it is a card from then on. Only his message's filing and Walnut's bookkeeping keep it | `thread-chat-only-write.ts`, run in `threads-store.ts` `mutateThreads` | `tests/core/org/chat-only-write-guard.test.ts` |
| Turn end | A line naming it opens it; else the thread of the line whose `continues` names it takes it, however many threads the lines write (2026-12-28; named by two lines, the first, and the other's words are an update on its own thread: `reply-card-named-chat.ts`); else the thread of the last line that can take it, also when that line names another message of his (where each line names the message before, quick questions would else each stand one answer early, the last as chat). Beside a decision for another question, with an answer that names none, it joins before that decision, which waits for no answer to it then. Either way before their words are filed (a closed card the line opens is opened first, as news opens it, and takes a line of an earlier turn that `continues` names too: `card-opened-for-line.ts`, `thread-chat-back.ts`, 2026-12-28) (a merge in the turn's reply, as the node's merge line would: the card keeps the state its line gave it; a merge line the store already made counts); else it is removed and stays chat. Walnut never makes a card of it by itself (since 2026-12-19): a join the store refuses (the way rule, a decision waiting on him) stays chat at the end too, counted as kept as chat, with the same reminder; before, it became a card of its own. A message of another session's, or filed with no session id (an older release, another door), is never joined, removed or named by this session's end: it keeps its mark for the session that got it (review 2026-12-20: any end removed it and told a session that never had it). A write of Walnut's own (`by: 'agent'`) never makes held chat a card; the node's write does. The send that switches a task's engine has the switch file his message once it names the session that got it, on every path (started at once, waiting for the old turn, resumed, or a cancel that delivers it to the old session; `src/core/sessions/engine-switch-words.ts`; a switch that fails files nothing), so that session's turn end places it. The next message says once where his messages went (at most 4 each, 40 characters each). A message still queued, and every message of an end with no reply words (cut off, failed, settled only), keeps its mark for the next end | `thread-chat-first.ts` `settleChatFirst`, `placeTurn`, `placementLines`, `chatLeftLine` | same, `tests/core/org/thread-for-now-agent-files.test.ts`, `tests/core/org/thread-chat-first-no-card.test.ts`, `tests/e2e/thread-agent-files-chat.test.ts` A message left as chat keeps its number: a line of any later turn of that session whose `continues` names it puts it on its thread, at its own time, and the answer stands under it (`thread-chat-back.ts`, 2026-12-28; its words come from the transcript, its pictures stay in the chat; within the 8 days its id is kept). |
| Unanswered record | Main and every lead keep his unanswered messages too (`user-asks`), exactly where the mark is set, so status and open items list what they owe | `sessions/user-asks.ts` `filesUserAsks` | `thread-agent-files-place.test.ts`, the e2e |

Only a thread with the `chatOnly` mark is ever removed, and only one still holding only his chat
words: one he followed up on, one the node wrote on, or one another thread joined is kept as a card,
its marks cleared. The guard is `tests/core/org/thread-followup-joins-doors-guard.test.ts`.

### threads_line_words_current: a line's newer words on a card he has not read

2026-12-01, two days of real use: of 621 card lines, 145 named a thread and were neither written nor
refused. The session heard nothing, and the card kept its old summary. 91 of them were one rule: the
card is answered and holds a result he has not read (`hasThreadNews`, `cardHolds`), and the line
says working or waiting with new words. The state stays answered (right: that answer stays in his
sight), and the words were dropped so that progress never goes over the result; with the state
unchanged too, nothing was written. One card took 13 such lines in 28 hours and showed a five-day-old
summary the whole time. The rest: words that ask him to decide (named by the status question), a
line on a card that waits on his decision, a card whose result he acknowledged, words that point
elsewhere or say his words back, his message newer than the line. 19 were the same words again.

The line-to-write rule is its own file, `src/core/sessions/status-thread-line.ts` (`lineOutcome`,
`patchForLine`, `planThreadWrites`), for both callers: a reply's card lines and the status answer's
lines. Every line comes back with an outcome (`LineOutcome`, reasons in `LINE_REASONS`), never a bare
nothing.

| Part | What happens | Where | Tests |
|---|---|---|---|
| Words over the result (switch on, off by default, its own switch) | Where the words were dropped, the card's summary is the line's words, and all he has not read stands on the thread as replies of its own, unread (`thread-requests-replies.ts` `replacedWords`). State stays answered. The result's length takes no words off a line | `status-thread-line.ts` `linePatch`, `overResult` | `tests/core/sessions/status-thread-line.test.ts`, `tests/core/org/line-words-guard.test.ts` |
| Answered and done lines over the node's own result (switch on, 2026-12-02: a later turn's 240 characters replaced the op's summary, its usage, what was left and its proof video's path) | On an answered card that still holds (`cardHolds`) whose result he has not read (`hasThreadNews`) and is the node's own (`thread-words-over.ts` `ownResult`), an answered or done line writes its words the same way, with the same mark; words the card says already are `same`. The same holds for every line state over a working or waiting card whose picture is the node's own. A done line over such a result is never the finished kind. As before: a line's own summary, a message of his newer than the summary, a card Walnut closed on his own word | `status-thread-line.ts` `lineSummary` | `tests/core/sessions/status-thread-line-own.test.ts`, `tests/core/sessions/status-line-op.test.ts` |
| When the result was written | The write marks the card (`wordsOver: { at, resultAt }`, `thread-words-over.ts`), valid only while `at` is the card's `replyAt`: the readers of the node's own result (`ownResult`) still know its time. A card written before 2026-12-26 also keeps the result's words there (`result`), shown whole under the line's; it is read as before. Any other write of the summary makes the mark stale by itself | `threads-model.ts` `updateThread` (`words_over`, only with `line`, never an op's) | the same |
| Every line accounted | Each line's reason: `written`, `same`, `kept_result`, `acked`, `waits_on_him`, `he_wrote_since`, `closed`, `own_question`, `no_thread`, `restated`, `store_refused` (planned, and the store's write loop did not make it: `threads-store.ts` `writeOwnThreads` says each write it left out with the store's reason, and `withStoreRefusals` turns that line's `written` into it; with the switch off, a line with news on a card Walnut closed by itself, whose reopen the line write makes only with the switch on; a reopen or needs it never makes is told in words of its own, never "give its line again"). The rows `reply card lines applied` and `status question: threads kept current` carry `unwritten: [{ thread, why }]` (ids and reasons only; `store` the store's code), switch on or off | `status-thread-line.ts` `unwrittenOf`, `reply-card.ts`, `status-threads.ts` `applyThreadLines` | `tests/core/org/line-words-guard.test.ts` |
| Told to the session (switch on) | A reply's card line with new words whose reason is in `LINE_TOLD` goes through the turn end's refusals (`reply-card-told.ts` `unwrittenRefusals`, `tellRefusals`); a line of the status answer goes the same way to the session that answered (`status-threads.ts` `applyThreadLines`, its riding words naming the status answer; its writes end only what was told of its own unwritten words, never a reply's refusal still riding): `store_refused` (the store's own words, then: its line again with that fixed, or thread_update), `acked` (a done line closes it; news goes by thread_update), `waits_on_him` (its card changes only with a needs line). Told once per thread and reason while it stands, until a line writes that thread. `he_wrote_since` is not told (his message is answered next turn); `same` stays quiet | `reply-card.ts` `writeCards`, `cardLines`, `status-threads.ts` `applyThreadLines` | `tests/core/org/line-words-guard.test.ts`, `tests/core/sessions/status-thread-line-store.test.ts`, `tests/e2e/thread-line-words.test.ts` |

**The result's own time.** The mark keeps when the result was written (`resultAt`, the `replyAt` of
the write that put it there, carried through every line above it) and whether it was a status line's
summary (`resultLine`). The card itself is dated by the line, so it moves up in its group each turn a
line brings new words (accepted: the words are new). No rule may read the result as seen because the
words above it are newer, so the rules that ask when he could have seen the summary read the result's
time: Walnut's settling (`thread-settle.ts`: the summary is seen only when written in a turn he saw,
and on such a card the result's time must pass that too, else `summary_later`), and `hisWordOpen`
(`thread-ended.ts`: a word of his before the node's own result is answered by it). Checked and left
as they are, since a newer time only makes them stricter: his reaction must come after the composed
write to read the card (`hasThreadNews`), when the result is on it; a node's known mark
covers the answers under his messages, never the summary (`knownThrough`); the Acknowledge rules
(`ackHoldsResult`, `lineWordsSinceAck`) never meet such a card (an acknowledged one takes no line
write); the overdue clock (`threadOverdue`) runs on threads in the node's hands or waiting on him, and
on an answered card only while a joined message of his waits unanswered, a clock any line write moved
before too; the status question's reminder shows the card's age by the line's time (it says when the
node last spoke for it); the audit reads its words. A mark from before `resultAt` has no time, and reads as never seen.

What his views make of the new write: the card stays answered and `hasThreadNews` stays true, since
its summary is newer than any reaction of his and no Acknowledge covers it (a card he acknowledged
never takes this write: `acked`). So "the answer he has not read" is the whole card, the words and
the result under them, until he reacts or acknowledges it, exactly as before. `lineReplyAt` equals the
new `replyAt`, which only matters after an Acknowledge (`lineWordsSinceAck`), and there is none here.
His phone buzzes only for a move into needs (`push/thread-push.ts`), and this write never leaves
answered, so a turn's line rewording the summary buzzes nothing. The status answer's brakes stay
(`withoutRestated`: more than three answered cards that hold, rewritten at once, are the list said
again; those lines read `restated`). The cost: the card's words change each turn a line brings new
words, the 2026-11-23 churn the question's rule `CARD_KEEPS_LINE` still asks the node to avoid.

**The result, wherever a card is rewritten.** Every rule that keeps a card's earlier result reads a
card this rule composed by its result, never by the line's words above it (`thread-words-over.ts`
`heldResult`, through `thread-one-matter.ts` `cardSummaryOf`, `earlierResultOf`, `withEarlierOf`): the
node's thread_update over a result he has not read keeps that result as the
note, whole when it fits; Walnut's merge carrying a summary (`thread-merge-carry.ts`) carries
it. A valid mark is
read whatever the switch says: only a line composing a card needs the switch, so a card composed while
it was on keeps its result after it goes off. With no valid mark (a user who never turned it on has
none), each is as before, byte for byte (`tests/core/org/thread-words-over-keep.test.ts`).
A card merged into another leaves its mark on its closed record; the kept card keeps its own mark only
while its summary is untouched (a carrying merge drops it). A card moved to another node goes with its
summary, `replyAt` and mark, which stay true there; any write there makes the mark stale. A mark that
does not match its card's `replyAt`, or whose result the card no longer shows, reads as none.

**Going back.** `wordsOver` is optional: an older build spreads what it does not know, keeps the mark
and writes it back, but reads nothing of it: its own thread_update, merge or fold over a composed card
takes the line's words for the result, and the result under them is lost from the card (it stays in
the chat answer). Any summary it writes moves `replyAt`, so the mark reads stale here after. Turned
off in this release, a line composes no card and the words are left out as before; the marks already
written are still read.

### The reply is the card

The reply to a thread is its description: one reply, used for the chat and the card, in Threads on
and Threads only alike. A description written apart with `thread_update` can differ from the reply
in the chat and leave out what that reply holds (a table, for example). A card has two titles:
the subject in bold that never changes, one grey line under it that says what is newest.

Every install with Threads on has it since 2026-12-25 (until then the switch
`threads_reply_is_card`). The web asks it from the config's flags (`thread-reply-view.ts`
`replyIsCardIn`, exported by `thread-view.ts`), which is the question whether Threads are on. No text the
Stop check or the turn's end gives names `summary="..."`; a part over its cap is told to say less
in the reply or point to a file (`tests/core/org/reply-card-words-told.test.ts`).

| Part | What happens | Where | Tests |
|---|---|---|---|
| The tag | The hidden card line (`<walnut-card thread="th-..." state="..."/>`) marks the reply as its thread's card; no new tag. A line is read wherever it stands (no tail rule) and carries its part of the reply: the text between the line before it (or the reply's start) and it; lines with nothing between them share the part above the first of them, so a reply with several lines at its end gives each thread the whole reply (the rule therefore says each thread's words, then its line) | `src/lib/card-tag.ts` (`CardReadOptions.reply`, `partsOf`) | `tests/lib/card-tag-reply.test.ts` |
| The description | A state line's part, Walnut's own lines out (`stripTurnMarker`), is the thread's description, marked `replyIs: "reply"`, when the turn answered a message of his in that thread (`hisInTurn`) or the line says answered or done. `reply` keeps what its forty readers know (at most 2,000): a part longer than that is written as its head, cut at a line or sentence end with an ellipsis (`replyHead`), and kept whole beside it in `replyWhole` (to 16,000), with `replyKey`, a short digest of the `reply` it was written beside (`replyKeyOf`, FNV-1a): a `reply` written since by any other way (an older version, a rollback, a writer round the store) no longer matches, the whole reads as absent, and the next write drops it. A summary written apart that is longer than `reply` holds is kept whole the same way, without the mark (2026-12-24; thread_update and thread_create themselves refuse one over 2,000). Any other write of `reply` (an op's summary, a merge's carry, a decision opened or handed over, the supersede writers `setAsideNamed` and `closeReplaced`) goes through `setReply`, which drops the old whole; `tests/core/org/reply-writers-guard.test.ts` lists every direct write of a `reply`. Only the readers that need the reply itself ask `descriptionOf` (the card view, the store's compare for a part) (the line pipeline's compares too); the readers guard lists every caller. Every row a read with `answer_max` lists (his own, the ones popped up from below, a task's own lines) leaves it out (`withoutWhole`). A working or waiting line in a turn with no message of his there moves only the state and the latest line | `reply-part.ts`, `reply-card.ts` `cardLines`, `threads-model.ts`, `thread-reply-view.ts` `descriptionOf` | `tests/core/org/reply-part.test.ts`, `tests/core/org/reply-whole-readers-guard.test.ts`, `tests/e2e/reply-is-card.test.ts` |
| A result he has not seen | A new part over a description he has not read, or a decision handed to him on a card that held a result, copies none of it: that description stands as a reply of its own on the thread, unread until he reads it (`thread-requests-replies.ts` `replacedWords`). The description is the part exactly (`descriptionOf`). A thread written before 2026-12-26 may keep the older note beside it (`replyEarlier`, read only beside the `reply` it was written with: `earlierNoteOf`, `replyKey`): the card view gives it apart (`summary.earlier`) while the summary is unread. Any other write of the description drops it | `threads-model.ts`, `thread-requests-replies.ts`, `thread-view.ts` | `tests/core/org/reply-earlier.test.ts`, `tests/core/org/thread-reply-note-store.test.ts`, `tests/core/org/reply-whole-readers-guard.test.ts` |
| A card with no words of its own | A line the Stop check held (its shape holds no words), or a line with no words above it, has no part. At the turn's end each such card takes the part of the newest message of the turn that holds a line for its thread with words above it; with none, what the line says decides whether words of the turn no line has are its own. A line at work or aside (`wip`, `snoozed`), or with `owed="yes"`, takes none: its agent tells in plain words how the work goes, and such a sentence stood on a card as an unread answer. One line that is done, or puts a decision, takes the turn's last message with words (what stands below that message's last line; or all it said under `<walnut-answer>`), when they were written after the message they answer reached the turn (`turn-arrivals.ts`: the place the CLI took his line at, else the times). With two such lines neither takes them. Words on no card are told once by the card's id, at once where he waits on it, and that matter stays at work. Under an emoji (`react=`) with `owed="yes"` a block's own words stay in the chat too, and the session is told. The messages are the ones the turn-end hook already carries (`OnTurnCompletePayload.replies`, kept by `session-hooks/derive/session.ts` from `SESSION_TEXT_DELTA`: main lane only, no replayed delta, a reply the language check sent back dropped, at most 12 messages of 18,000 characters, enough for a whole part and its lines), passed down through `turnEndedWith` and `applyReplyCards`: the transcript's rows have the lines taken out with no place, so nothing is read at the turn's end. The hook state is in memory: what a restart lost before the turn's end is not there, and such a card is written with no part; a message cut at the cap loses its tail, so its line, and its card gets no part too | `reply-card-earlier.ts`, `turn-arrivals.ts`, `session-hooks/derive/session.ts` | `tests/core/org/turn-words-on-card.test.ts`, `tests/core/org/reply-card-earlier.test.ts`, `tests/e2e/reply-is-card.test.ts` |
| Each question's own answer (phase 2) | Every question of his keeps its own answer, and the words of a reply marked for a thread are both the chat's and that thread's. At the turn's end each line's part (or the words the turn gave a line with none) is filed as the `answer` under every message of his in that thread the turn answered (`turnMessages`: the window `hisInTurn` reads; with `threads_request_response`, those of one Request: `itsRequestOnly`), whole up to the part's cap (`clipped` past it), marked `part: true`, dated the turn's end, with the session that wrote it as its source (`transcriptSource`). Several messages answered at once share it (one exchange). A merge or close line, a closed or moved thread, and a line with no words file nothing; with no line, a reply files as before. One rule (`fileAnswer`, used by `setAnswers`) keeps it, whichever comes first: a part takes the place of the whole reply the chat's read filed first; nothing that is not a part (the chat's read, the answered check's `replace`) takes the place of a part. A part is never "one reply to this and another thread" (the answered check's "carried" skips it). A holding part (phase 2c, `interim: true` beside `part`): a line in working or waiting gives the words that held the work, not the result, so his question still waits (`holdingAnswer`; the answered check reads it so and puts its judged reply there; `thread_get` says `interim`). The thread's next part takes its place under it, a later holding one too, with every message of his it answered since as one exchange; so does a summary that makes the thread answered or needs with new words when no part is filed for it (`updateThread`, through `fileAnswer`). The chat's whole reply never does (it may be another thread's turn). A part from an answered, done or needs line is the real answer: nothing replaces it. A thread overdue with a holding answer says his question still waits for its answer (`threadOverdue` `holding`: the node's reminder and `thread_get`'s `interim`; the card's line only while the server does not mark it answered past, `toldOverdue`, `result_since`). The description is still written as before. An older build reads a part as an ordinary answer (`text`, `at`) and keeps the mark; after a rollback its answered check may again put a whole reply over a part. Not covered: a first turn with no earlier end known (`turn.after` unset) whose whole reply the chat's read filed before the line was written files no part (the window then holds only unanswered messages) | `reply-part-answers.ts`, `reply-card.ts` `filePartAnswers`, `threads-model.ts` `setAnswers`, `answerShareable` | `tests/core/org/reply-part-answers.test.ts`, `tests/core/org/reply-part-answers-guard.test.ts`, `tests/e2e/reply-part-answers.test.ts` |
| A reply that hands it on | A reply that says only "handed to task X", filed as his message's answer, would make the card read answered and let Walnut's merge move it onto an older card. A reply whose turn handed the thread on is holding words (`interim`), never his answer, with `handedTo` (the tasks that have it): decided by what the turn did, never by its words. A hand-off is noted only where the node gave the work away on purpose: `task_create`, `task_send` or `task_start` naming the thread, or `hands_on` for the threads listing the task (`handOffThread`), and the node's own `thread_update` that adds or names a task or sets the thread pending (`noteNodeHandOff`); never a send that named no thread, a letter's tasks, his own write or Walnut's, and never `pending` alone (his Acknowledge, a snooze, Walnut's park). The note is kept under each message of his still waiting there, by its id, so it goes with the message through every merge, split, move and the answered check's group merge. A whole reply (the chat's read, the answered check's judged one) filed under a noted message is held, unless the node itself set answered or needs; the window's end is the turn's end on the server's clock, never the transcript's time. A part above an answered or done line is the line's word, untouched; a part above a working or waiting line in the turn that handed his request on is the hand-off's row, with `handedTo`, and never the card's description whatever its length: its line writes the state and the latest line (`handedThisTurn`); a later holding part that takes a hand-off's place keeps its `handedTo`. The card draws his question as still waiting, with "Waiting for the result from" and each task's own chip inline in place of the generic "Still waiting for its answer" line (named once: the card's chip row leaves it out; a task not loaded shows its chip by id), or "Handed to ..., no longer working" once none of them works; `thread_get` says `interim` with `handed_to`. It is owed (until 2026-12-19 it was also kept out of Walnut's merges as a question still waiting, `isQuestionThread`, which also held any answered card whose question kept ordinary "on it" holding words, accepted in review round 1 as N1; that rule went with `threads_each_question`). Its reply clock stands still while a task it was handed to works, for every reader of the clock (`threadOverdue` with `handedWorkOf`: the reminder and his card pass the tasks they hold, every other reader, his view's sight rule and the status question's overdue marks and ranks included, reads the registered one, `setHandedWorkRead`, which the server's feed keeps from its task store and the web from its own; guard `tests/core/org/reply-clock-readers-guard.test.ts`), and runs from when the last of them changed state once none does: its completion or its status's own time, never a stray write to the task. It is filled only by the node's own word: a later part of its reply (words above a card line) or its own `thread_update` in answered or needs; a status answer, whatever its state, leaves the row and its `handedTo` as they are. The record is in memory: after a restart nothing holds a new answer, which files it as before. Switch off: nothing changes | `thread-handed-on.ts`, `thread-answer-write.ts`, `threads-model.ts`, `thread-question.ts`, `thread-follow.ts`, `thread-at-work.ts`, `thread-view.ts`, `handed-work-read.ts`, `handed-work-feed.ts`, `routes/org-threads-v1.ts`, `thread-reply-entries.tsx` | `tests/core/org/handed-on-answer.test.ts`, `tests/e2e/reply-handed-on.test.ts`, `tests/core/org/reply-part-answers-guard.test.ts`, `tests/e2e/browser/thread-handed-on.spec.ts` |
| The result of a hand-off | When a question is handed to a task and the node answers on the card after the task replied, the first box must not keep saying "No answer yet" with nothing to press. A hand-off row keeps the reply requests it made (`handedAsks`, recorded by the send or start); an older row gets them from the request records, marked found (`handedAsksFound`): the requests the node made to that task no earlier than the latest of his message, the turn's start when known and ten minutes before the row, and up to a minute after it (no time on his message, no claim). Once every one is answered or completed by that task, the row keeps the latest settle (`handedSettledAt`): a recorded request whenever it settled (the task may answer inside the hand-off turn, before the row is written), a found one only at or after the row's own time (one settled before it answered another matter and leaves the row as it is). The node's first result on that thread written at or after the settle and after the row (an answer, or the node's own summary of an answered card, never a status line's routine summary, the sweep's own test `ownResult`) answers the question: it joins that result's box, one Acknowledge. A request still open, expired, errored or settled by another task, a result before the settle, holding words or a second hand-off never do; records unreadable, nothing changes. After the task's reply, the node's first words on that question decide: a result answers it, holding words restart the wait (new holding words never keep the hand-off they replace, its tasks, requests or settle). A hand-off row read as answered that way is still no answer of its own: "answered up to" (`answeredUpTo`, the card and the sweep) moves only on a message whose own stored answer is a real one (`hasOwnAnswer`), so an older question that never had an answer is not answered by it; once the result filled the row, it counts. The close check and the summary fill ask the one reader `heldOpen`: holding words a later answer replaced under the same-request rule no longer stop the node's close, and a new summary no longer fills them. Known residual, accepted: the node's first result on that thread after the task's reply is read as covering the handed question even when its words are about a later question of the same thread; the question stays on that box, in his sight, so he can follow up. A second residual, accepted: on an older row, a request the node made to that task between his message and the row about something else, settled after the row, still links; a hand-off turn longer than ten minutes reads unknown | `src/core/org/thread-handed-settle.ts`, `thread-handed-result.ts`, `thread-answer-facts.ts` (`resultOfHandOff`, `handedResultIn`) | `tests/core/org/handed-settle.test.ts`, `tests/core/org/handed-result.test.ts`, `tests/core/org/handed-result-guard.test.ts` |
| The line pipeline | Unchanged: `planThreadWrites` with every protection (same, yielded to the session's own op of the turn, acked, he wrote since, told outcomes). A reply part is never composed above a result he has not read (`keepsCardWords`, `lineSummary`): the reply he got is the newest word on the matter | `src/core/sessions/status-thread-line.ts` | the same |
| A decision line | With no `summary`, its part is the decision's description (`needsPatch`); `ask`, `options`, `kind`, `why` as before. | `reply-card-decision.ts`, `reply-card-stop.ts` | `tests/core/org/reply-part.test.ts` |
| The status answer | A working or waiting row's words go to the latest line. An answered or done row for a thread no part of this turn wrote (`partThisTurn`: a part a line wrote after the turn before ended) writes its words as the description (the same caps and news mark), and their cut as the latest line; only a thread whose description this turn's part wrote keeps the part and takes the words as its latest line. The question asks for one short line of what is newest | `reply-part.ts` `statusLineWords`, `status-threads.ts` | `tests/core/org/reply-part.test.ts` |
| Latest | `latest` (with `latest_at`) on the thread, an attribute of the line: the user's newest question while it is unanswered, else the result or what must be decided; at most 60 width units (`src/lib/thread-latest.ts`: a CJK character counts 2). Over it: the store writes it cut with an ellipsis and the session is told once after the turn (a told refusal `latest`; a summary standing in for it is never told); it never holds a turn. The latest line is the thread's TL;DR, kept current by the node: a write that changes the description and gives no latest line keeps it, and only its time goes (`setReply`), and no state move takes it off, whatever door moved it; a write that gives a line with a move of the state stamps its time (`updateThread`). A write that only moves the latest line is no news (his list does not re-sort). No latest line: the card shows the first sentence of the description, cut the same way (`firstSentenceLatest`). No write takes a line off but the node's own empty one. When new words take its time off, the time it was written is kept as `latestSaid`. The page alone judges a line over (`lineOver`, 2026-12-26: it asked what he had decided): one written at or after a question was asked and before he decided it. The card says what he chose in its place; any other line stands. The same line said again after his decision is meant now: the write carries it and it takes the new time | `thread-latest-write.ts`, `thread-line-over.ts`, `reply-card-stop.ts` | `tests/lib/thread-latest.test.ts`, `tests/e2e/reply-is-card.test.ts` |
| The subject | Any writer's `title` (a line, the status answer, `thread_update`, a split) is written, as often as it changes | `threads-model.ts` | `tests/core/org/merged-line-title.test.ts` |
| The card view | `cardView(t, shared, { reply: true })`: the description is the newer of the stored one (`descriptionOf`) and the newest answer under a message of his, whole (`whole`, `at`); a stored part wins over the newer answer it is a part of; the answer that is the description, or holds the part it is, is not listed again. A reply with no line is that answer | `src/core/org/thread-reply-view.ts`, `thread-view.ts` | `tests/core/org/thread-reply-view.test.ts` |
| A decision card is all boxes | A card holding its task's ask must not draw a follow-up's answer flat under the decision, where it never leaves, nor boxes with no Follow up field. A held card draws its boxes from the thread as stored (`storedOfHeld`: the projection off), every live box keeps its field (`takesBoxInput` is `!closed`; `inputBoxes` keeps the decision's box), a box send keeps the ask held (`repliedSinceAsk` skips box-typed messages), and turning into needs changes no box (`askedAfterSummary`: the boxes as before). Every decision is one box, for every decision body kind (a held ask with its item or a step behind, the thread's own, a letter, a Board choice) and both surfaces (the node's card through `CardDecisionBoxes`, a task-below card): its question where the title does not say it, its description, its option buttons and its own field ("Reply to this decision...", its own draft key `decisionDraftKey`; every "Reply..." field inside reads so through `AnswerPlaceholder`), drawn by `DecisionBox`; the card's tools (Snooze, Watch, the menu) stay in its foot. It sits among the boxes by when it was asked (`boxesInTimeOrder`: a held ask by its place's time, the thread's own by `needsAt`), so it enters last on a card that had boxes and nothing above it moves; with no question and no words of its own it takes the card's summary (`decisionTakesSummary`). Every box field has the one input look. While the session answers a question he typed in a box of a card holding its task's ask, the card keeps the decision its task's report still asks (`held-through-box.ts`), until his answer, a report naming another decision or none, a close or a snooze. His bubble drops the `Answer to "<ask>": ` frame of the card's own asks (`cardAnswerWordsOn`, `hisWords`) | `thread-card-boxes-model.ts`, `thread-decision-box.tsx`, `thread-card-decision.tsx`, `thread-box-follow-up.ts`, `ask-threads.ts`, `held-through-box.ts`, `user-status.ts`, `thread-card-text.tsx` | `tests/web/thread-decision-card-boxes.test.ts`, `tests/web/thread-decision-body-guard.test.ts`, `tests/core/org/held-through-box.test.ts`, `tests/e2e/thread-decision-box-follow-up.test.ts`, `tests/e2e/browser/thread-decision-card.spec.ts` |
| A decision's words, once | The question line is not drawn when the title says it (the title is that very question, `title-said.ts` `sameWords`; worded otherwise, both show). The description, above the choices, is the node's reply for the decision, whole, drawn as a box's answer is (`heldAsk.reply`, else the thread's own reply unless the projection wrote it); with a reply the ask's `more` is not drawn; only with none is `more` drawn. A reply that is a follow-up's answer, or older than an answer he had when the task asked, stays in its box, and the decision keeps its own words: the thread's reply that set needs, else `more` (judged by the ask's time, never by an answer since). A thread Walnut opened for the ask (its opener the ask's own detail or question) draws no opener box of those words (`storedOfHeld`). One helper picks it for every card that draws a held decision (`heldDecisionOf`: the list card, the task-below card, `ActionNeeded.tsx` through `background`) | `thread-decision-words.ts`, `OrgThreads.tsx`, `PoppedThreadCard.tsx` | `tests/web/thread-decision-words.test.ts`, `tests/web/thread-decision-body-guard.test.ts` |
| The always-loaded rule | The card-line rule says the reply is its thread's card, whole, read alone; each thread's words, then its line (one thread: the reply, then its line); every line carries latest, and what latest is | `thread-rules.ts` `CARD_RULES`, `session-context.ts` | `tests/core/org/thread-one-tag-size.test.ts` |
| The class guard | Every place a line's words become a line's words, and every place a line module writes a description (`reply:`, whatever line field it comes from), is named and goes through the reply-part rule | | `tests/core/org/reply-part-guard.test.ts` |

What is not done: the phone draws `reply` as it always did (the head of a long reply, no latest line
yet); the Stop hook's shape holds the reply's last 16 lines only, so a missing
line is asked for only when the shape is the whole reply (the status question asks the rest).

### threads_holding_ack: the first response is his to read

A question has two things: the first response, which he reads and acknowledges, and the final
result he waits for. A long reply that ends "still working on the rest" therefore needs an
Acknowledge, never "No answer yet" with nothing to press.
With the switch in force (`src/core/org/holding-ack-switch.ts` on the server, the web's
`web/src/components/org/holding-ack-switch.ts`; both hand their reader to
`thread-answer-facts.ts` `setHoldingAckRead`):

| Part | What happens | Where |
|---|---|---|
| Words he can read | ONE predicate (`hasNodeWords`: words after trimming, of any length; the one rule below): a result, holding words, a hand-off's row with words of its own, a reply's part or not. `answerForHim` asks it, so the unread reply rule (`unreadReplyOf`, `hasUnreadReply`) and every reader of it (his sight, the group, the counts, the tab's dot, a task row's card, the compact card, v1 `shown`, `counted`, `group`) follow. The readers of the holding fact that decide something else (the question still owed, the writers, a snooze) are listed with why in `tests/core/org/unread-reply-readers-guard.test.ts`, which also finds every new reader of `.interim` or `hasOwnAnswer` | `thread-answer-facts.ts` `readableWords`, `answerForHim` |
| The box | Such words he has not read: their box (`holding`) has an Acknowledge and its Follow up field, as an answer's box, instead of the seen mark; the card is in the results group (`read`) whatever its state. The time line is decided in one helper for every box kind: "Still working · time" (the card waits: "Still waiting · time"), the time alone under a hand-off's "Waiting for the result from" line, "No answer yet" only where no words are | `web/src/components/org/thread-card-boxes-model.ts` `plainBox`, `boxFootOf` |
| His Acknowledge, his follow-up | `ack_answers` reads the words as of their own time (`thread-answer-ack.ts`); the question is still owed, never closed. The state after it is one rule for the store and the web (`ackOwedState`; the web's `thread-left.ts` `answersReadOn`): Waiting (`pending`) when every question still owed waits on a hand-off (its words name the task it went to, `handedTo`), Working when an answered card owes one the node itself is on; a working card stays working. The box keeps its time line with no Acknowledge. A follow-up typed in that box reads them (its Acknowledge rule, `thread-box-follow-up.ts`). The final answer takes the held answer's place, is unread, and brings the card back with an Acknowledge | `thread-answer-ack.ts` `ackOwedState`, `thread-box-follow-up.ts` |
| Read as an answer is | Words filed as told (a wip or snoozed line with nothing for him; before 2026-12-25 also bare holding words), and words filed before the rule's moment (`heldReadMoment`, next row), are read by exactly the rules that read an answer (real words: the next row) (`thread-view.ts` `exchangesOf`: his words on the card that had drawn them, his Acknowledge of the card, a read mark on their own message, his close), never by rules of their own: his Acknowledge of another box, a follow-up typed in another box, a chat message filed `readsNothing`, a join not checked yet, a word of his a second later read nothing of them, as of an answer | `thread-view.ts` `exchangesOf` |
| Only his act reads real words | Holding words the write did not say were progress, of any length (stored before 2026-12-25: not `bareHold`), filed after the switch's moment and from the rule's moment on (`heldForHisAct`), are read ONLY by his own act on their box: his Acknowledge of it (alone or through the card's "Acknowledge n replies"), his reply typed in that box (his "ok, thanks" typed there too), his Acknowledge or close of the card. A later message of his elsewhere in the thread (a choice on the card's decision is one), the settle rule, the node's known mark, a legacy known mark turned into read times (`legacyReadMarks` on his press of another box, `preserveReaction` on a split or move) and a node's `ack_answer` never read them: the view ignores those (`exchangesOf`), the writers write no read mark for them (`recordReaction`, `markSeen`, the known patch, `legacyReadMarks`, `preserveReaction`), and a node's `ack_answers` naming such words leaves them out, each told as skipped (`he_has_it` in the answer's `skipped`, the op's "Not read"); naming only them is refused `409 he_has_it` when the write carries nothing else, and with a state or a reply beside it the rest is written (`heldNamedOf`, `ackSeenFor`, used by `updateThread` and the store's `ackLastIsClose`). So the box keeps its Acknowledge, with "Still working" beside its time. An act on a box stamps `acted` on the request of every message of its exchange (`thread-requests-write.ts` `exchangeKeys`, from `exchangesOf`); his "ok, thanks" elsewhere stamps no `acted` on such replies (`heldReply`). The rule's moment is stored in config.yaml `experimental_on.threads_held_read_by_him`, written once by the leader's status sync the first time it reads the switch in force with none recorded and never taken off: the switch's own moment, never earlier than `2026-12-09T00:00:00.000Z` (the first release of the rule counted from that instant, so an install whose switch came on before keeps it and nothing read or unread changes on upgrade); until it is written the server and the page read the same value from the switch's moment. An older release keeps the key as it is and reads nothing from it. Not yet: an older client's seen write sends the same `ack_answers` as a press (the phone's `ackHeld`), so it still reads them; the phone and an older cached page build their own exchanges with the old rules, so after a later message of his they take such words as read and draw no Acknowledge on that box while the server lists the card for him (the phone's port: `heldForHisAct`); marks written before the rule's moment read as before | `thread-answer-facts.ts` `heldForHisAct`, `heldReadMoment`, `threads-model.ts` `ackSeenFor` |
| The moment it came on | Words filed before the switch came on for this install read as read (`heldBeforeSwitch`), so turning it on brings back no pile of old cards. The moment is recorded in config.yaml beside the switch (`experimental_on.threads_holding_ack`, written by the server only, `merge` section): the status sync writes it on the read that finds the switch in force with none (the write that turned it on, or a server that starts with it on), takes it off when it is no longer in force, so off and on again moves it forward. It survives a restart and syncs with the config; the server reads it at boot before it answers a route (`readHoldingAck`, `src/web/server.ts`), and where the status sync does not run (a replica, a leader with it off) the same read follows every config change, read only (`followHoldingAck`); a fallback config changes nothing; every reader asks the value kept in memory, never the file. A client may set it (`PUT /api/config`) only to an ISO time not in the future, or `null`; anything else is a 400 and nothing of the write is stored; a value that is not a string is no moment. Times are compared as instants (`Date.parse`), so `00:00:00.500Z` is after `00:00:00Z`. The page is in force only with the moment the server recorded (`useExperimental.ts` `experimentOnAt`), so it never draws an Acknowledge the server would refuse | `thread-answer-facts.ts` `heldBeforeSwitch`, `holding-ack-switch.ts` `holdingAckMoment` |
| The time line | "No answer yet" only on a box with no words of the node (`hasNodeWords`); a box with words reads "Still working" / "Still waiting" or, under a hand-off's line, the time. Each only while the box still waits (the server's `result_since` mark, below); else its time alone | `boxFootOf` |
| No words | His question nobody answered, a hand-off Walnut recorded with no words: no Acknowledge, "No answer yet" (or the hand-off line and the time), never what puts a card in the results group. With the switch off, a bare line ("On it", `bareHold`, `BARE_HOLD_MAX`) is still kept out as before; `bareHold`'s readers: `answerForHim`'s off branch (kept, today's rule), `reply-part.ts` `partWords` (a writer: whether a bare working part becomes the description when the turn answered none of his messages; the words are not on a box, so no Acknowledge is owed) | `hasNodeWords`, `bareHold` |
| His phone | No buzz of its own: a phone push goes only on a move into needs (`src/core/push/thread-push.ts`), and none of this moves a card there. The node's overdue reminder keeps the clock of the owed question (`threadOverdue` asks `heldOpen`); the card's top line says it waits only while it does (`toldOverdue`, below) | |

**One rule (anything in front of him to act on has a button; a card
in the results group always has an Acknowledge; a box with a reply never reads "No answer yet").** With
the switch in force: a box with words of the node has its own Acknowledge until read, whatever the box
kind (`hasNodeWords`); the results group is exactly "something here has an Acknowledge". Every reason a
card is drawn there is named (`thread-groups.ts` `READ_REASONS`, entered only through `reads`) and says
what carries it:

| Reason | What carries his Acknowledge |
|---|---|
| `unread_reply`: a reply to his words he has not read, whatever the state (the card still says where the work stands on each box's foot) | the box's own Acknowledge (words are words) |
| `result_in`: an answered card listed for him | the unread box's Acknowledge (the guard pins it to a box over every generated shape; the card's own, `cardAckDrawn`, `cardAckKept`, is only the fallback) |
| the finished kind drawn inside it (`drawnGroups`, as the server groups it) | the same as `result_in`: a box |
| a reply after his Acknowledge | `unread_reply`: its box |
| the overdue "no reply" notice | not a reason: listed (shown) but never counted, drawn where the work stands (Working or Waiting); it has no words of the node, so no Acknowledge; its card offers his reply field |
| words from before the recorded moment | not a reason: read as read (`heldBeforeSwitch`), the card goes by its state |

**A card drawn as boxes with two or more open boxes carrying their own Acknowledge also has the
card's own button, "Acknowledge n replies" (a card has both kinds).** n is the number of open boxes drawn with an Acknowledge (`thread-card-ack.ts`
`boxesAckAll`, the label from `ackRepliesLabel`; a box behind Earlier is neither counted nor read).
It sits in the card's actions row as its primary button (`CardAckAll.tsx`, drawn by `OrgThreads.tsx`
and `PoppedThreadCard.tsx`), and its press is one write, `ack_answers` naming exactly those boxes as
drawn (`ackAnswersPatch`, the patch a card without boxes sends for "Acknowledge all"), with no `box`
option: the list reads it as the card's own press and greys the whole card in place for the stay,
never folding it. Pressing boxes one by one still works and the count follows (n - 1 after each press);
with one box left the card button goes and that box's own Acknowledge is the last. None on the compact
card (it draws only its newest box), on a card waiting on his decision, on a closed card, or on a
card whose own Acknowledge reads the boxes (a result a task below carries). A card taller than its
list keeps that actions row in sight at the list's bottom edge (`position: sticky`, never a fixed
overlay) and in its normal place once the card's end is in view, on the card's own ground. One rule
places that row (`org-threads.css`), for as long as it holds the button or its kept room and through
the greyed stay: the stay's rule for its "Acknowledged" never sets that row's position, so the key he
pressed greys where it was (2026-12-08, a review: the row jumped to the card's end). While a list
holds such a row its bottom scroll padding is the row's room, so a box's own Acknowledge reached with
Tab is never under it. A press the server refuses puts every box and the button back, with the line
saying why. Every item the press names, a reply or the node's own entry (its update, its first post),
is read by it whenever the write does not close the card (`thread-answer-ack.ts` `answersRead`,
`closesOn`): only an answered card that owes him nothing closes, and the close reads the rest; on a card
at work or waiting the node entry keeps its own read mark and never comes back with its Acknowledge
(2026-12-08: before, the mark was dropped on the assumption that the card closed). The same press again
writes nothing. Guards: `tests/web/card-ack-all-guard.test.ts`, `tests/core/org/ack-names-read.test.ts`.

Where the card offers it is one function for every surface and the guard (`thread-card-ack.ts`
`ackOffer`: a box's, the card's, a row's of a card drawn without boxes, or none): the node's own card
(`OrgThreads.tsx` ThreadCard, also the card above a chat and Threads only, which draw through it), the
card of a task below (`PoppedThreadCard.tsx`, `poppedCardAck`: the result it carries for his thread),
and the rows of a card without boxes (`thread-reply-entries.tsx`, `entryAckDrawn`, `holdAckDrawn`). With
the switch in force every results card is carried by a box's Acknowledge (the card's own is the fallback
of a card without boxes, which is drawn only with `threads_card_boxes` off, where this switch is not in
force). **Open where he must act**: a card drawn in the results group or Needs you starts open whatever
its stored state (`thread-fold-default.ts` `OPEN_GROUPS`, `cardStartsFolded`); the fold-by-state default
applies only to the other groups, and his own fold or Show of one card is kept as before. His own fold
holds for what the card showed when he folded it: it is kept with the SET of words on it he had not read,
one short token each (each unread reply by his message and its words' time, an unread summary by its
version; `thread-fold-default.ts` `unreadNewsOf`, `AskFold.tsx` `useAskFold` `news`, kept as
`<signature>|@<token>.<token>...`), and any unread words not in that set open the card again, whatever
their time (2026-12-08, the lead's ruling: new words are new content for him; a turn end the leader hears
late keeps its own older time, so a time would miss it); a decision opens it as before (a new signature).
With nothing new it stays folded over a reload, and his Acknowledge of another box keeps it folded (the
kept set narrows to what is left). The set names at most `NEWS_MAX` (40) of the newest, under 300
characters; past that an older unread one not named opens the card on its next draw (opening is the safe
side). A fold kept before this (no news part, or the last build's time) covers what is on the card now
and is kept with the set from then on. The news part never loses his fold: read where it is not read
(the switch off, another tab on an older state), the fold holds by its signature and the kept value is
left as it is. **Every open box
of a results card has a button**: in a card with a box he has not read, a box whose words he read and
whose result is not in is drawn behind "Earlier · N" with the rest he read, in time order
(`thread-card-boxes-model.ts` `readHold`, the one split every surface that draws boxes reads), and is open
and unread again when its result comes; a card with nothing unread keeps its waiting boxes open, and a box
with no words of the node is unchanged (measured on a copy of his data, 2026-12-08: 5 of 25 boxes in the
results group were such read holding replies, open with nothing to press). Those moved boxes change
nothing else on the card (`tests/web/results-ack-guard.test.ts`, the P3 rows): no message is drawn twice
(words being written for his message whose box is behind Earlier go in a box of their own that carries
his message only while Earlier is folded, `liveSlotOf`); the card above a chat counts them as the open
boxes they were (`heldRead`, `compactCountsOf`), so its line is what it was; and his press on the last
unread box keeps the card's height and every row's place until the stay ends, because the stay draws
the card from its row as it stood at his press (`ack-stay.ts` `drawStays`) and the split is worked out
from that row: the model stays a pure reading of the row, and only the card drawn again in its new
group has the read box open. `tests/web/results-ack-guard.test.ts` holds a row for every box kind
(`BOX_KINDS`), every group (`THREAD_GROUPS`) and every reason (`READ_REASONS` and the finished kind),
checked against the source, and over generated threads asserts: a card in the results group offers an
Acknowledge, one in Needs you its decision box, a box with unread words its own Acknowledge, no box with
words "No answer yet", a box with no words none, and old words never put a card in the results group;
the shapes include what the writers really file (a hand-off line: `interim` with `handedTo` and no `part`,
`thread-handed-on.ts` `handOffHold`; holding lines with no part), every results reason is pinned to a box,
no card reaches the group with a reason outside `READ_REASONS`, the card of a task below offers a button
there too, and no card in the results group or Needs you starts folded.

**One fact for "still waits" (a box must not say "Still working" after the work
came back, nor the card's top line say an answer is still awaited once the node has given it).** His message, or the holding words under it, still waits as he is told
(`src/core/org/still-waits.ts` `stillWaits`) only while it waits in the record and nothing the node said
answered past it: no result filed under that message or a LATER message of his newer than it (a result
filed for an earlier message, while his newer one waited behind that turn, ends nothing of the newer
one), and no summary result of the node's own newer than it (a summary it wrote itself, not a status
line's, on a card it calls answered, as `handedResultIn` reads it). With no answer, "newer" counts from
when the message reached the thread (a merge's arrival). A hand-off row waits by its own fact only (its
tasks settled and the result of its requests, `holdReplaced`). The server computes it ONCE, on the whole
thread, and the threads route sends it as `result_since: true` on each message of his the record still
holds waiting that no longer waits as he is told (`withResultSince`; list, cut and single reads; never
stored). Every client reads the mark (`toldWaits`), never its own copy of the thread, which can be a
window of it; no mark reads as the record, so an older server or the phone before it reads the mark
keeps today's words. What is TOLD reads the mark: a box's time line (`boxFootOf`, through
`CardBox.waits`), the holding row of a card without boxes ("Still waiting for its answer") and the
card's top line (`overdueLine` through `toldOverdue`: "Your question still waits" only while one does,
and a thread due only by such a question carries no line; nor does one where the node wrote anything but
holding words after each question that still waits, `node_wrote_since`, `nodeWroteSince`, 2026-12-24: the
question says WIP on itself). A holding box that draws its status word shows its time alone beside it. The record's reading (`waitsForAnswer`,
`heldOpen`, `holdReplaced`) stays for every writer, for what lists a card and so its group
(`threadOverdue`, `overdueShown`, the status line's picks), for the node's own read, `thread_get`'s `interim`; for what reads as unread (an exchange's `known`, the route's `hold_replaced`, which the
phone reads as known) and for the close and merge refusals: no card changes group or unread state with
the fact. The words are written once (`src/core/org/thread-card-words.ts`), and every file that imports
them reads the fact. The phone drops its own rule by reading `result_since`: a message carrying it says
none of "Still working", "Still waiting", "No answer yet" in its box foot or holding row, its time alone.
Guard: `tests/core/org/still-waits-readers-guard.test.ts` lists every reader of either reading from the
source, each with why. Tests: `tests/core/org/still-waits.test.ts`, `tests/core/org/still-waits-mark.test.ts`,
`tests/e2e/thread-still-waits-route.test.ts`, `tests/e2e/browser/thread-still-waits.spec.ts`.

Off: every reader above reads as before, byte for byte. Tests: `tests/core/org/holding-ack.test.ts`
(the rules, each reading against the same words as an answer, the moment, the state after his
Acknowledge), `tests/core/org/holding-ack-switch.test.ts` (the boot read),
`tests/web/results-ack-guard.test.ts` (the one rule, above), `tests/e2e/thread-holding-ack.test.ts` (a real server: the shapes, a short holding line, the overdue card, the recorded moment), `tests/e2e/browser/thread-holding-ack.spec.ts` (the Org page and
the Threads pane beside a chat, production's switches).

### threads_choice_reads_box: his choice reads the decision's box and its Request

Since 2026-12-29 his choice also reads every other message of the Request the decision stands in that was there at his
press (`request-replied.ts` `handledBy`; "His words in a box reply to the whole Request" above): a press on an option is a
reply. The rest of this section holds for the other Requests of the card, and for a card whose messages have no number yet.

Every box is read by his own Acknowledge of it;
acknowledging one box never acknowledges the others. His choice on a decision (an option click, or
words typed in the decision's own field) was a message of his that read everything before it on its
thread (`readsWhatCameBefore`), so a card holding an opening post, answers and an update he had not
read had no box left once the greyed stay ended. With the switch on (`choice-reads-switch.ts`):

| Part | What happens | Where |
|---|---|---|
| The one rule | An act of his on one box reads that box only (`reads-nothing.ts` `readsOneBox`, marks `ONE_BOX_MARKS`): a Follow up typed in a box (`re`, `inBox`) is its first member, his choice (`chose`) the second. Such a message is no receipt on its thread or another, switch or not | `src/core/org/reads-nothing.ts` |
| The filing | A Follow up named on a thread in needs (not typed in a box, not a reopen) is stamped `chose`, with `notLive` and `readsNothing` beside it so the release before reads it as no receipt too. It answers the decision as before (options off, the node's turn, the request's choice) and reads the decision's own box through that box's Acknowledge rule. Not sent live (a drained send, a phone queue past `LIVE_SEND_MS`), it still answered the decision he saw: it reads that box when the box was written before he sent (the send's own time) and nothing newer was asked since (`needsAt`), else nothing. `chose` is kept by the normalizer only as `true`. A choice filed without the stamp keeps reading what it read | `threads-model.ts` `fileMessage`, `src/core/org/choice-reads.ts` |
| Which box | The one pick the card draws by (`decisionEntryOf`, `decisionWordsOf`, shared with the web's `cardBoxesOf`): an exchange whose answer is the description, a first post that is it, or the node's own news. The decision is a box of its own, drawn from no entry, by ONE rule (`decisionApart`, asked by the server's read and by the page's `boxesOfCard`): asked after its summary, a card holding its task's ask (`heldAsk` on the page, the stored `reportAsk` it is projected from), a live letter, a live Board choice. Then his choice reads no entry. With the switch off the page draws as before: the caller's kind | `src/core/org/choice-reads.ts`, `web/src/components/org/thread-card-boxes-model.ts`, `tests/web/decision-apart-guard.test.ts` |
| What else it reads | The words the decision carries, never another message: the node's words that only say it again (`decisionRepeats`) and the words that made what he answers (`heldAskSeen`). From 2026-12-11 to 2026-12-26 a client could send every entry its card drew at his press (`threadSeen`, `card_seen`) and his choice read them all; no server reads either field now | `src/core/org/choice-reads-seen.ts`, `tests/core/org/thread-choice-reads-seen.test.ts` |
| After it | Every other box keeps its Acknowledge after the stay; his press on one is a normal recorded press with the server's Undo | `thread-answer-ack.ts`, `thread-ack-undo.ts` |
| Where it is listed | While a box his card drew at his choice is unread, the card is listed and counted in the results group, whatever its state (working, pending, waiting), its card keeping its state's word (`stands`); reason `chose_unread`. "On his card at his choice", from what is stored (`choice-card-at.ts`): an entry written before his newest `chose` message (the thread was in needs, so its card was drawn for him) of the same card. A merge marks what it moves (`mergedFrom`) and when that thread joined (`wasBy`): his choice moved in with a merge shares its card only with messages of its own origin; made here, with this thread's own entries and a thread merged in before it; the summary only when no merge came after it (a merge may carry the other card's summary). Once he reads the last such box it is where its state says. A thread with no `chose` message, or the switch or `threads_card_boxes` off: as before. Never Needs you. Every reader passes the shared answers its listing reads (`nodeShared`; a thread of a task below none). Cost: the stored marks say no first (`olderUnreadPossible`), else one card view per thread object and shared set in a read (`inViewMemo`) | `thread-view.ts` `choiceLeftUnread` (in `shownToHim`, `unreadReplyAbove`), `thread-groups.ts` `threadGroupWhy` |

Tests: `tests/core/org/thread-choice-reads.test.ts`, `tests/core/org/choice-reads-rules.test.ts`,
`tests/core/org/one-box-acts-guard.test.ts` (every act on one box, enumerated from the source, leaves
the other boxes unread; every door into `fileMessage` and every `via` files `chose` or says why not),
`tests/web/decision-apart-guard.test.ts`,
`tests/e2e/thread-choice-reads-route.test.ts`, `tests/e2e/browser/thread-choice-stays.spec.ts`.

### threads_sweep: one key to the next card that needs him

He reads a node's Threads view to get through the cards he has not seen: a count key at
its top goes to the next of them, Enter acknowledges it and moves on. Cards that were already unread
when the switch came on are also one quiet line he can clear in one act, with one Undo.

The bar says ONE number, "16 need you", and "All seen" only at none. Cards to read and cards to
decide are counted together, because both need him; separate numbers could say "1 decision open,
All seen" of a card with an unread answer and an open decision.

| Part | What happens | Where |
|---|---|---|
| The one rule | What is unseen on a card is exactly what its own Acknowledge reads: every unread answer and node entry the card draws and the holding words for him he has not read (`cardSeenOf` over `cardView`), each named as the card names it (`{ id, at }`, the thread's `ack_answers`). The box of a decision is never among them (`decisionOwn`, by the one pick the server reads his choice by: `choice-reads.ts` `decisionPick`). So a counted card always offers an Acknowledge, and every id the server is sent is one it reads | `src/core/org/thread-sweep.ts` `sweepUnseen` |
| The count | `sweepCount` over the cards in the order the list draws them: a card counts when the server shows it, it is not closed, and it is in the results group or holds unseen words. `recent` and `older` split at the moment the switch came on, by when he could first see the newest unseen words (`seenFrom`); the decisions that are open are counted on their own, in `decisions` in drawn order: every shown, open card whose served status is to decide (`status5.thread === 'decide'`, read as the server served it, never worked out again), whatever is unseen on it. A row with no served status (an older server) counts as before: a card in Needs you with nothing unseen | `thread-sweep.ts` `sweepCount`, `sweepWords` |
| The one number | The cards that still need him are counted once, in `sweepCount`: `needs` is every card of `decisions`, `recent` and `older`, each once, in drawn order, and every shown, open card the server serves as his to decide or to read (`status5.thread`: a thread he has seen or that is finished is served `done`, one handed on or snoozed `wait`, and neither counts); the page leaves out a card greyed whole after his press unless it still waits on his decision (`pageSweep`). Every place of the Threads page that says how many need him reads it (separate counts would disagree on one screen): the Threads tab and the header's "N threads" beside it, the filter's chips (All is the number, each chip after it its part), the heads of Needs you and For your information (their cards of the number), and the bar, which says it ("16 need you"). The drawn list says its number for the tab; with no list drawn the tab reads the same count from the node's rows. With the switch off each place reads what it read before. The Org list's badge, the status facts and the phone still read `threadCounts` (the cards drawn in Needs you or Done). By conversation the page draws conversations, so there the bar counts those (`time-needs.ts`: the red dot of each asks the same function), says so in its name and hover words ("354 conversations need you"), and its key goes down them in the order of the page, two of one thread as two; the tab stays the threads' | `src/core/org/thread-sweep.ts` `sweepCount`, `web/src/components/org/thread-needs-him.ts`; `tests/web/threads-one-number-guard.test.ts`, `tests/e2e/browser/threads-one-number.spec.ts` |
| The moment | `experimental_on.threads_sweep` in config.yaml, the store and the pure rule of `threads_holding_ack` (`holdingAckMoment`). It follows the switch: the write that turns the switch on records now (`PUT /api/config`, the one door that writes the switches, calls `sweepSwitchWritten`), whatever an earlier time it was on left there, and the write that turns it off takes it off, so cards that arrive while it is off are older when it comes on again, not recent. A moment the same write set itself is kept (the operator's). `POST /api/v1/org/threads-sweep/start` is the fallback for a switch turned on by hand in the file: on with none recorded, it records now. The leader only, one call at a time; a test run's own switches move no moment. The page reads it with the switch (`experimentOnAt`) | `src/core/org/thread-sweep-moment.ts` `sweepMomentAfter`, `sweepSince`, `sweepSwitchWritten` |
| Older cards | `olderAcks`: what one "Acknowledge all before <day>" reads on a card, only when every unseen word on it is from before the moment. `GET .../older` counts such cards for one node's view and for every node. The cards of a view are exactly the ones its list route answers as shown, built by the same helpers in the same order (`viewOlder`: `nodeView`, `withKnownAwaits`, `shownToHim` over `sharedAnswers`; with `threads_one_id` the pointer of a thread handed to a task steps aside and the task's one record is read in its place, `handedRows`; with `threads_pop_up` the threads of tasks below listed on it, `poppedIndex` and `carriedRows`). The list handler's own steps are not exported, so the order is copied, and a guard holds the two sets equal. The read of every node goes 8 nodes at a time with a yield between, and yields every 200 threads inside a node | `thread-sweep.ts`, the route `viewOlder`, `nodeOlder`, `allOlder` |
| The act | `POST .../ack-older` reads exactly those words, one locked write per node, decided again from the file under the lock. It only marks words read: it does not go through `patchThread`'s `ack_answers`, which closes an answered card when its last unread entry is read and moves a card that owes him an answer back to working. The stored state and close never move; a result whose every word is read is then drawn as a result he has read (Waiting), no longer in For your information. The replies those words are get the mark his Acknowledge gives them, by the requests layer's own rule for a press (`thread-requests-write.ts` `pressActsOn`, the code the store runs for `acts.seen`), so a request's status and the read marks say the same; a node no write has numbered yet is numbered by a first write that changes nothing of its own, and read in the next (`numbersDueIn`). A session's batch reads no holding words with real words, which are his own to read (`heldNamedOf`). The act closes nothing itself, but its read marks may: a card whose every answer the batch read and that asks him nothing closes at its node's next settle pass, as a card he read himself does (the choice says so: "Seen cards may close later, as after your Acknowledge") | `src/core/org/thread-sweep-batch.ts` `readOlderIn`, `readOlder` |
| One reply left, on his word | `POST .../keep-one` (`thread-keep-one.ts`): the node wrote one whole reply and he asked, in his own words, that the older ones count as read. Each thread named keeps its newest unread reply (or the box `keep` names); the rest is read on both records, the read marks and every reply's own act, the ones no box draws any more included. A session quotes his message (`user_words`), and each reply read so carries that message (`acted.word`), never mistaken for his press; words a session filed, an agent's own question and a bare "ok" never count. A result said after his message is not read (`newer`), unless the node says the later reply it keeps, named by its time, holds all of it (`covers`), since one message may explain everything. The result is checked before it is written: exactly one left, else the thread is skipped. One that waits on his decision is never touched. Without his words an agent still reads nothing for him |
| One reply written over the older ones | `thread_update` with `covers`, the time of the newest reply the new one holds (`thread-keep-one.ts` `coversRefusal`, under the store's lock): he never reads the same thing twice. A result that came after that time refuses the write (`thread_changed`), since a reply cannot hold what its writer never read. The older ones are no longer his to read: each is stored `acted: { how: "done", in: <time of the reply that holds it> }` in the same write (`thread-covered.ts`), its words one press away. Sent alone, `covers` says the reply that stands holds them; it changes no time. Where a decision waits, it takes off only what he has not read of that decision's own Request, never one about another matter. A card line says the same with `covers="yes"` beside its decision, and then only messages its session has seen go: with one there it has not, all stay. A decision put with some left to read there is told once, with their words and the call that takes them off (`ask-beside-reply.ts` `besideLine`, `besideAskNote`). |
| Undo | What a batch changed is recorded the way one press is (`recordPress`), kept for 15 minutes in the batches' own file under the data home (`WALNUT_HOME/local/sweep-batches.json`, this machine's own state: never committed by git-sync, never moved with the leader's data; `thread-sweep-batch-store.ts`: locked, written atomically, a batch removed when it expired or once the last node of its Undo is written; an Undo cut off part way leaves the rows of the nodes not written yet, and the next Undo finishes them), never on the thread, so an Undo still works after the server restarted. A batch the disk would not take stays in the server's memory, in reach until a restart; a kept batch whose rows are not this release's shape reads as none. A file a newer release wrote, or one that cannot be read, is never written over: the batches of this run stay in memory; text that is not JSON is replaced, said once in the log. `POST .../undo` puts each mark back where it still stands as the batch left it (`undoPress`), the replies it marked too. A card of the batch that Walnut itself closed as settled since (`thread-closed-by.ts` `settledByWalnut`: the settled rule, a done thread's day, a completed task) comes back too, in the same locked write: it is opened again by the one reopen write (`thread-settle.ts` `reopenSettled`), what that close wrote over goes back to what the batch left (the seen mark it stamped, the read marks it dated again, the thread's time and last writer when nothing wrote on it since), and then its marks are taken back like the others. It counts in `cards`, and `reopened` says how many of them (the bar: "Brought back 3 cards, 1 reopened"). A card he closed himself, one a node closed, and one moved or merged away since (or no longer in the file) stays as it is and is counted in `gone`, never as brought back; after 15 minutes or a second Undo: `410 undo_gone`, in words that say which | `thread-sweep-batch.ts` `undoOlderIn`, `openedAgain`; `thread-sweep-batch-store.ts` `keepSweepBatch`, `findSweepBatch`, `leaveSweepBatch` |
| The key of the bar | "16 need you": a press goes to the next card that needs him after the card the sweep was on last, in drawn order, going round (`nextSweepCard`, one rule for the key and for the step after a press). The card's foot says what the keys do there (`footKeys`): "Enter Acknowledge" when it offers one, else, when it draws options, which numbers choose ("1 to 3 Choose", `pickKeys`; the sweep counts the options the card drew and writes the last number, `markSweepFrame`). A press on the focused card (Enter's Acknowledge, an option's number) goes on to the next card that needs him, or stays when none is left. Escape hands the focus to the bar's key. A line of the bar that leaves with the key he pressed in it (the Undo of "Acknowledged n older cards", a line's Dismiss) hands the focus to the older line's key when that line is back, else the count key, else the first card (`lineLeftFocus`; an Undo that brought cards back waits `LINE_BACK_MS` at most for their line) | `web/src/components/org/thread-sweep-page-model.ts`, `useThreadSweep.ts`, `thread-sweep-frame.tsx`, `ThreadSweepBar.tsx`, `useThreadSweepLineLeft.ts` |
| When the keys act | Enter and the numbers do nothing on a card until it is on screen with the sweep on it and the settle time after that is over (`SWEEP_SETTLE_MS`, `sweepKeysArmed`, by the time the key was pressed: `utils/input-time.ts`), so a press made for the card before never acts on one he has not looked at. The clock starts at a frame that finds the card on screen, from the second after the landing on (`sweepShownIn`): the jump puts the card in place in its own second frame, and keys that came on a frame sooner met a card still out of view and ended the jump. The focused card says it: `data-sweep-keys` is "arming" from the landing, then "armed" (`saySweepKeys`), and the foot's line is fainter until then. Whatever presses keys at a card (a spec, a walk of a build) waits for "armed", never for a time by the clock: where frames come slowly (measured in Linux WebKit beside a chat: a frame every 1 to 2 seconds) the card is drawn late and the keys come on late | `useThreadSweep.ts` `hold`, `thread-sweep-frame.tsx` `SWEEP_KEYS`, `styles/thread-sweep.css`; guard `tests/web/input-arm-event-time-guard.test.ts` |

Off: the Threads view as before, `start` answers no moment (and takes off one left recorded).

Tests: `tests/core/org/thread-sweep.test.ts`, `tests/web/thread-sweep-ack-guard.test.ts` (over the
generated threads of `tests/web/thread-shapes.ts`: every counted card offers an Acknowledge by the
page's rule, what is unseen is what the open boxes carry an Acknowledge for, every id named is one
the server reads; walked with `threads_choice_reads_box` and `threads_holding_ack` each on and off, the
older side reached by results written before the moment), `tests/core/org/thread-sweep-batch.test.ts`,
`tests/core/org/thread-sweep-moment.test.ts`, `tests/e2e/thread-sweep.test.ts`,
`tests/e2e/thread-sweep-layers.test.ts` (the moment follows the switch; the request marks and their
Undo; a settled close after a batch, which Undo opens again, `reopened`; his own close and a node's
close after a batch, which stay closed, `gone`), `tests/e2e/thread-sweep-list-guard.test.ts`
(the cards the server reads are the cards the list shows, with a handed thread, its pointer and a
task below), `tests/web/thread-sweep-page-model.test.ts` (the next card, the foot's keys,
the focus after a line leaves), `tests/web/thread-sweep-bar.test.ts`,
`tests/e2e/browser/thread-sweep.spec.ts` and `tests/e2e/browser/thread-sweep-decisions.spec.ts` (a
decision in the one count, and the number keys on it; Enter after an option was
clicked; the focus after Undo).

### The bar row of a Threads list: the count and the list's keys

2026-12-15, changed 2026-12-16 and 2026-12-22. A Threads list has one bar row as its first row, on both
Threads screens (`web/src/components/org/ThreadListBar.tsx`, `thread-list-bar-model.ts`,
`web/src/styles/thread-list-bar.css`). At its left, what the sweep says (`threads_sweep`:
`ThreadSweepBar.tsx`). At its right, the list's keys: List / Tree (`threads_cards_tree`), Time
beside them (`threads_time_view`), and the Organize key (`threads_organize`, `ThreadOrganize.tsx`).

**By place** (2026-12-30, `threads_by_place`, off by default; `ThreadPlaces.tsx`,
`useThreadPlaces.ts`, `thread-places.ts`, `web/src/styles/thread-places.css`). Which part of the
work below a node the list shows, chosen level by level: on the CEO each VP, its projects, a
project's leaders; on a VP the projects; on a leader the tasks below it. It reads each thread's
`where` (`src/core/org/thread-where.ts`) and takes the place of the row of task names.
- Two seats, one list: a column at the left of the threads from 880 px of pane, else one Filter key
  left of List / Tree, which says what is chosen.
- Two choices, kept apart per node: the one place looked at (a press on its name), and the places
  hidden (the ticks under "Hide some"). A jump to a thread the choice leaves out makes it show.
- Whether a node has anything to choose is settled when he comes to it: a second place that comes up while he reads
  brings no column. A choice stands the list at its start.
- A row keeps its place while the node is on the page, and a card shown under To decide or To read
  stays until the choice changes: nothing moves or leaves by itself. The counts are of the one number
  of cards that still need him, without what is hidden; the foot says how many are hidden.
- **On the phone** (`OrgThreadPlaces.swift`, pure; `OrgThreadPlacesView.swift`): one Filter key at the top of
  the list opens the same places in a sheet. `OrgThreadPlaces.now` narrows the groups every view of the list
  draws. Pending triage stays whole, and the thread his own words just went to stays in sight.

**Card** (2026-12-30, `threads_card_view`, off by default and on its own switch; `OneCardView.tsx`): one
thing at a time, filling the pane. It draws the list's own parts (an item of By conversation, or a whole
card) inside the list's own stay, so a letter, a Board choice, a voice and an Undo are what they are in the
List.

- **What and in what order**: `thingsOf` (`one-card-things.ts`) and `openQueue` (`card-queue.ts`), the one
  rule for the web and the phone. A thread that waits on a decision comes first with all it has, the older
  question before it; then what he only reads; each in the List's order. What is snoozed is left out.
- **What moves it**: only his own press (`dealtWith`), or a step (`stepTo`). One he skips keeps its place
  and comes round again; what comes meanwhile goes last (`takeIn`); one closed or handled elsewhere stays on show
  as he saw it, greyed and out of use, until he steps on. More words on the thread he is on, an answer that came into
  the very Request he reads among them, are said where the way's switch stands, and shown at his press. When he is through, what is new waits behind a press (`rest`, `goOn`).
- **The way back**: the foot names what he did last. Back shows it with his pick marked, to change, and only what he handled there last
  stands (`request-folds.tsx` `useCameBack`), what he was done with before stays in its line; Undo takes
  back an Acknowledge, or an answer that has not gone yet, also after his next press and after a reload. A part
  of the thread on show has its own line there, each with its Undo, also after the last part of it; for a pick that went
  while the card stays it is Back: what he chose comes in sight, and the numbers change it while it is there. Back to such a card from
  another one does the same. Undo stands only on what can still be taken back; all else says Back and names what he chose last. That changed pick reads no more than the first did (`keepUnread`): the answer the card
  stays for is unread still. After an Undo the keys are the card's, his words are in their field, and no failure is said.
  A press on the card's head hands the keys back; a thread is renamed in the List.
- **Keys** (`one-card-keys.ts` `cardKeysOf`, the one reader for what a key does and for the cap drawn on what it
  presses): 1 to 9 pick an option of the question he looks at (one he came back to too), Enter presses Acknowledge, 0
  goes to the field for his own words, where Enter sends and Esc brings him out with them kept; the arrows step, Z takes
  back. They act with the focus on the view or nowhere, and are drawn faint while he writes. Enter reads one answer at a
  time, never one whose end he has not seen: that comes in sight first. With nothing left to read it closes the question,
  which picks nothing. Over words he began there it is named on no key: it shows them, and never sends them or puts him in their field (0 does). A number of an option he does not see only brings it in sight,
  and "Choices below" stands in a row under the pane while the options are further down, "More below" while the words
  over a key or over choices that stay at the foot go on; a card longer than the pane keeps that row, so it lies on nothing and nothing moves for it. "Unread above" stands in the bar, where the switch of the ways is else, while an answer he has not read begins
  over what he sees and has not been on his screen (`unseenAbove`, by the page's one record, `had-on-screen.ts`: in this view the last lines of an answer are no
  sight of it, its beginning is). His pick and his words leave it unread, so the card stays for it. Enter leads there first. Where the key Enter presses
  is out of sight, its cap is on the one of these that leads there. An Enter within
  1.5 seconds of the one that brought a question, or its end, lights its choices up instead of closing it, once: the next calm one closes it (`READ_MS`, our own number: a calm reader presses about once a second), and one of a fast row never does. Choices stay there only under their own question (`pinUnderWords`). Words that came on what is on show are
  shown before a key that closes its question, or reads all of it, takes a press; an option of it counts at once, and they come in sight after
  it, unread. Each press brings the next of his below where he pressed, a question among them, and only with none left there one above.
- **Several questions on one thread**: a pick on one leaves the card where it is, also when it goes out later by itself. One he comes back
  to is drawn as its thread stands now, so a question he took back asks again with its numbers, and one he answered
  keeps its mark. While one is open the card stays, and his press brings its choices in sight. Enter and 0 both take the first answer he
  has not read of those in sight, else the topmost. What he handled stays one line until he opens it.
- **His place** (`card-at`, kept per node with the view, `view-memory.ts`): he comes back to the card he was on from the List,
  another page and a reload, the keys the card's again; what he is through with on a card that is still his goes in its line after its minute, as in the List (`stay-minute.ts`); a card he came back to with nothing left on it keeps its grey till he steps on; to another thing of its thread where that one is done with, else to the first.
- **Two ways**: one Request (the first time), or one whole thread; the pick is kept with the view. A whole thread
  that asks him comes at its question.
- **What goes out waits** (`held-press.ts`): every option answers at one press. One of a decision served with `leavesHere`
  (`src/core/org/leaves-here-served.ts`: it goes out to people, spends, opens an access, deletes in the
  cloud or cannot be taken back) then waits 10 seconds in the browser (`kept-writes.ts` `holdPress`), and Undo in
  the foot sends nothing: a slip is taken back, never asked about first. Another
  pick on one that went is the same (`RepickPlace.goesOut`). The hold is that one press's: words he sends on
  the thread meanwhile go, whatever he takes back.
- **Words he began** stay on their card as a draft. On any thread that left the line they stand in the
  foot, with the way back to its card, those words in its field (`LeftWords`), as the server has the thread now, never as the list still holds it. Discard is taken back by one press until the next card.
  Where they go with his pick, the field says so.
- **A question keeps its name** (`keepNames`): one an agent adds a line to is the same thing, not one that was handled.
  What is still his beside a question he answered is read from the thread's records (`one-card-still.ts` `waitsStill`), never
  from the keys drawn. What waits its ten seconds says "Changed" when an agent wrote on its thread meanwhile.
- **A card that cannot be drawn takes no other with it** (`OneCardGuard.tsx`, around the view): the next one comes, and a line over
  the foot names it, with Open in List and Try again. What he wrote on it is in its field then.
- **By voice** (`card-voice.ts`): V starts the mic of the field 0 goes to, its cap on that mic; V again ends the take, its words in
  the field, and Enter sends them. It stays on: the next card, or the next question of this one, comes with its mic open, till he ends a take he said
  nothing in. While he said nothing a number picks and Enter acknowledges, and the take is let go; once he spoke, Enter sends
  that (`voice/heard-yet.ts` tells them apart, and counts what it cannot tell as spoken). Every press that leaves the card or ends
  something on it waits for his words to be in the field; where they could not be made out it does not happen, and the mic says so
  there, with Retry. A mic nobody speaks into closes after 2 minutes (our own number) and with the page out of sight, and comes
  again by V alone; no mic opens as the view does.
- **A take whose box goes away** (another view, another task, a closed panel) is heard all the same (`voice/left-takes.ts`): its words go
  in the draft that box wrote, over their live preview, in the box that shows this draft by then or in the kept draft. Every composer
  with a draft key has it (`components/chat/useLeftTake.ts`). A draft let go of since the person began to speak gets none.
- **Send goes before the voice is words** (`voice/said-now.ts`): the message leaves with a mark in place of
  the words, the write keeps the recording (`voice/kept-voice.ts`), and the words are put in before anything
  reaches the server. One that waits for its Undo first is heard meanwhile: taken back, its words are in the field. One that
  cannot be heard stands in the foot with Play, Try again and Discard.

**Time** (2026-12-23, `threads_time_view`, off by default; `ThreadTimeList.tsx`,
`thread-time-model.ts`). The same threads in one plain list, the newest content first, with no group,
no Watching and no fold line. A second switch, a line of the bar row, says what one item is, kept per
node, By thread first; both are there so the user can feel which one works, and the other goes then.

- By thread: the List's own cards, each thread once.
- By conversation: one item per Request of a card, with every message in it (by the card's own grouping,
  `request-runs.ts` requestHeads), or words an agent wrote on its own, each at the time of its newest
  words. His Reply in an item is in that item, never one
  more. Each message shows once: `tests/web/one-message-once.test.ts`. Folded, its line says the Request's title, and
  the message's words only where it has none, so a handled one reads by its subject. An item is drawn by the card's own
  parts, so its keys do what they do on the card. A thread of a task below stays its one card.
- Words that say they answer none of his messages (`ThreadReply.noAnswer`) are kept under one of his, and the page draws
  them as an item of their own, "Update", once, in every view (`request-unnamed.ts`). `status5.boxes` counts them in the box they are
  kept under, which is where the phone draws them; the page takes them out again (`conversation-status.ts` ownWords5), so his
  sentence beside them still says "No reply yet" (`waitingAsServed`).
- Each sentence of his that waits says "No reply yet" beside its own time, once, the same before his send is filed, after it, when other
  words come and after a reload; a Request folded to one line says it on that line. One test decides it (`waits-on.ts` waitsOn), one
  component draws it (`RequestCard.tsx` RequestAsked).
- A Request's title is pinned in every view as one line, and leaves with the last line of its words
  (`pinned-line.ts`, `thread-requests.css` `--name-leaves`). A card his press holds keeps its head's height, whatever its line says then, until he comes back or his Clear all (`holdTall`); a table wider than its message fades at the edge with more past it (`table-edges.ts`).
- Whether an item waits for him is the status of its messages and nothing else (`time-needs.ts` needsHimIn,
  `drawn-keys.ts` readsWait): the red dot, the split of the list and the number in the bar are what the List says
  (`tests/web/time-counts-as-list.test.ts`; old read marks on closed cards must not give handled answers a key, or the
  bar would count more than the List). On a closed card nothing waits, as in the List; a question he put aside is not counted.
- A read conversation is one grey line. One he opened stays open for that visit and is a line again the
  next time he comes to the page. One he acknowledged or answered greys where it stands, with its Undo,
  for as long as a card does (`threads_ack_stays`), then is a line.
- Nothing he looks at moves, at the very top too (additions above must not
  shift what is in view). A new conversation goes in on top, the list's keeper holds what is in view
  (`useThreadsHold.ts` `never`), and one red dot at the top says there is something new he has not had
  in view; its press goes to the top, everything by its time again. One whose reply came stays where it is.
- Words he sends from a conversation show at once under it and stay there: the server's copy has
  another id than his own, and the reply comes later.
- The pointer of a merged or moved thread is left out; the List has it. By thread, a snoozed one is folded under the
  line at the end, which names it ("1 WIP, 2 Snoozed and Done", `time-for-him.ts` restWords); By conversation it has a
  line of its own in the lighter list, and is left out without it.

**The Tree is the List** (2026-12-23; `thread-cards-tree.tsx`, `thread-cards-tree-model.ts`,
`thread-tree-row.ts`). A first-use walk found the Tree still the retired view's tree: its own rows
sorted only by time, a number on each row that no card carried, and the threads that needed a
decision scattered with no mark. Now there is one row, one grouping and one order for both views:

- The Tree draws the List's own lists (the groups by state, or the flat lists) with the List's own
  components (`OrgThreadsByState`, `OrgThreadsFlat`), in the same order, with the same folds: a group
  he opened is open in both views. Both views draw the lists the hold hands out, derived in one
  place (`thread-cards-tree.tsx` `useDrawnLists`): the List as they are, the Tree with each family
  together, so the order held while he reads is held in the Tree too
  (`tests/web/threads-hold.test.ts`).
- Every thread is the one folded line the List draws for a folded card (`thread-fold.tsx`
  `ThreadFoldedItem`): its state's dot and word (with
  `threads_conversation_status` the most urgent of itself and everything below it, else `status5.thread`), its title, its line. A row that needs him is red because its card
  is. The row also names the task its card names (the task below it came from, or the task it was
  moved from) and carries no number of its own. Its Show goes to the card in the List.
- A sub-thread stands under its parent with one more indent, at any depth (`inFamilies`, which reads the
  tree by `thread-layers-view.ts` `layerTree`; `data-depth` on the row; past ten levels the indent stays).
  A parent that only groups is a row like any other parent. What is a parent here is one rule,
  `standsHere`, for the row's place and for the status a parent says: one moved to another task is none, so
  what hung under it stands at the top and those above it say nothing of it. A family stands where its
  FIRST member stands in the List's order: the parent's place, unless a sub-thread stands earlier (one
  that needs him while its parent is at work), so nothing the List shows first is drawn lower in the
  Tree. A family's group never depends on what is folded: a fold hides a group's rows and moves none
  (until the 2026-12-23 review a family stood in the first group that showed, so opening Closed moved a
  live parent under "Closed" and folding Needs you moved a sub-thread that needed him into Working).
  The List's order puts what is for him first and what is over last, so a family with a member that is
  for him stands in a group that is for him, and a live parent never stands in Done, Closed or
  Archived. Sub-threads of a named parent stand together under its name. A group's count is of the
  rows drawn in it, and the plain list's "n in progress, m waiting" line counts the rows it draws.
- In the Tree no row waits behind the feed's dot and no "Moved to" line is left: both are placed by
  the List's groups, and a family that changes its group takes every relative with it. The feed's hold
  is off while the rows are drawn (`useThreadsHold.ts` `feedHoldOn`), not hidden: what arrived while
  he read the Tree is a row he has seen, so back in the List nothing of it waits behind a dot (the hold
  starts fresh, and nothing waits on a first draw).
- A row says what its card says of a stay: a card his press holds greyed in the List (his Acknowledge,
  Snooze, follow-up, answer, or its node's close) is greyed on its row with the card's word and its
  Undo, read from the store the card's grey reads (`ack-stay-store.tsx`; `stay-label.tsx`
  `FoldedStayLabel`, `stayWordOf`, `stayUndoable`).
- A row stands for a card and is none: the sweep's jump, pressed in the Tree, asks for the List and
  waits for its card; it never presses a row's Show (`thread-tree-row.ts` `inTreeFrame`).
- The rows read one store that stays the same object while the Tree shows (`thread-tree-row.ts`
  `useTreeRowLook`): one thread's change draws its own row again, never every row (counted in
  `tests/web/threads-pane-press-draws.test.ts`). A row's Show is named "Show the card of <title> in
  the list" for a screen reader: the word it shows first, then the title as the row draws it.
- One row per thread id: a thread moved to a task below is drawn as its record from below, not as the
  record a move or a merge left here. Watching (copies) is not drawn in the Tree.
- Guards: `tests/web/thread-cards-tree.test.ts` (the Tree's lists are the List's for every state, a
  family's group for every pair of groups, and the Tree's files draw no row and sort nothing),
  `tests/web/thread-tree-row-held.test.ts` (a row's stay for every press that greys a card whole, the
  sweep's Show, the row's name) and `tests/e2e/browser/thread-tree-is-list.spec.ts` (the two views read
  on one page and compared, with every group open and with groups folded; a snoozed card's row; a
  thread that arrives in the Tree; the sweep's key in the Tree).

**"Clear all" is not in the row** (2026-12-22). From 2026-12-15 the row also held "Clear all (n)", the
list's own Clear all, with a kept room before it came and a focus rule after a press on it. With it
the keys did not fit beside the count in a side pane, so every narrow pane had a row of two lines for
good, so the row does not hold the key. Clear all stays where it always was: on every greyed
card, beside its Undo (`stay-label.tsx`, `useAckStay.tsx`, `threads_ack_clear`). (With `threads_keys_below` too his Acknowledge only greys: the card or message stays whole where it stands, and nothing on the page moves, folds or scrolls. It is one line once its stay is over, `thread-fold.tsx`.) A greyed box of a
card that stays live offers it too, in its own label beside its Undo (`useBoxStay`): with the row's key
gone, a list whose only greyed thing was one box had no Clear all anywhere. One rule for every stay of
his own press: its label carries Undo and Clear all. In a box's foot the label is in the foot's flow,
so it never covers the box's time; in a foot under 380 px its word gives way to its check mark, in a
foot under 280 px that also holds the box's Reply key the check mark gives way too (the word is still
said to a screen reader), and no key is ever cut or put on a second line. The time and sender line is laid out as on the live box:
a card's words are never cut, so a very long one wraps (`thread-ack-stay.css`, "A box's foot";
`tests/e2e/browser/thread-box-clear.spec.ts` at every width). A card greyed whole by its only
box's Acknowledge has both keys in that box's foot, and its tools row holds no key of the stay. The
one label without Clear all is a card another's write took out of the list (what happened and its one key take
the row). The row's room, the
key's focus rule (`focusAfterClear`, `keepFocusAfterClear`, `letGoBy`, `pressLetGo`) and their tests
are gone with it.

- **A decision he answered stays where he answered it** (`threads_keys_below`):
  the box is kept as it is and only greyed. `thread-decided.ts` keeps the decision box as the card
  drew it at his press, in its place, for as long as a stay is on the card: what was over it stays over it,
  all that comes since is under it, and what he did is said in its own last row, whose other parts keep
  their room. The kept height of a card goes to one empty row over its field, never shared out between its
  parts. The list holds what he reads on the card he answered, never his empty field
  (`scroll-anchor-rows.ts` `lookedPart`). Read in every painted frame by `tests/e2e/browser/thread-decision-answered-still.spec.ts`.
  That box is the one copy of the question while it stands, whatever box the thread files it in by then
  (`lessPicture`: a second copy of the question in its Request would make the card grow):
  the question, the agent's words that stood in the box, and his answer are left out of every other box;
  what stood outside it at his press and what was said since are drawn. Nothing is read by it, and the
  card drawn anew has the whole Request. There the question stands where the thread keeps it from his
  answer on, never as the card's summary, which the reply takes the place of (`withAnsweredAtHome`), and
  what the agent says on his answer comes right after his words, in the same card (`cameOn`).
  Guards: `tests/web/decided-said-once.test.ts`,
  `tests/e2e/browser/decision-said-once.spec.ts`.
- **The row's two states** (`barRow`). With something in it (the sweep's count, a key), it is the
  list's bar: kept at the top of the list's scroller, on the pane's ground, marked
  `data-thread-list-bar` (`thread-focus.ts` `listBarOf`, the one lookup of what covers the list's
  top), with an edge at its bottom while cards are scrolled under it. With nothing in it, no row.
- **One rule for the row's height** (2026-12-21): it depends only on the row's width and on which lines
  it has, never on the words in a line. On real data an Acknowledge took the count from 11 to 10 and
  brought a "1 decision open" key; it wrapped under the count, the row kept at the top grew from 72 to
  95 px, and the card under the pointer went down with it. Earlier fixes each took one case (a kept
  unseen room for Clear all, a measured fit of the keys with a band, the widest label's room); all of
  them are gone. Now no line wraps by what it says: the count's line keeps the count key at its size,
  cuts its note with an ellipsis, and the words that stand in the count key's place; the keys
  are one line, at the row's right, each at its size; Organize keeps one width at rest and while it
  runs. Where a part goes to a line
  of its own is decided by the row's width alone, in the container queries on the row
  (`thread-list-bar.css`, each threshold written once with the sum it comes from): under a count the
  keys stand at the right of the count's line from the keys' threshold up and on the line under it
  below that. The keys' threshold is 304 px of the row inside its padding, what the count key (its
  words and the arrow that says it goes to the next card) and the keys need with Organize as its
  icon, so a phone 359 px wide (327 inside) keeps one line above its cards and the older cards'
  line. Where the count's line has no room for all it says, the count key's arrow gives way first
  and then the word of Organize, which is its icon from there down, its word kept as its name
  (`thread-organize.css`: no arrow from 336 up to 356 px, the icon under
  336 px), so a phone 390 px wide (358 inside) has both and the side rail at its default width
  keeps the word.
  The older cards' key stands beside its words from its own threshold up and under them
  below that. The row is a size container inside the list's scroller; WebKit, which was measured
  losing a scroller's place in that shape for Mail when an ancestor is hidden and shown again
  (`tests/web/scroller-size-container.test.ts`), keeps this list's place, measured and held by
  `tests/e2e/browser/thread-list-bar-scroll-kept.webkit.spec.ts`. On a phone every line of the row is a
  finger tall, by one rule for all of them, so the targets of two lines never meet; the row keeps
  2 px between its lines there and the older cards' strip 4 px above its words and nothing under its key, whose finger-tall box reaches 4 px out of its line so 8 px show around its words
  (each line is a finger tall by itself, so no target is smaller for it).
  The rule holds for every line of the row, by the line's place and not by its name (a new line has
  it with no rule of its own): each is one line, its words cut with an ellipsis, its keys at their
  size. Which lines the row has is the one thing besides its width that moves its height, and not
  every line follows a press on the row: the older cards' line is there while cards from before the
  switch are unread and goes when the last of them is read, wherever that happened; the line that
  says a batch was acknowledged takes its place after his press and leaves with its Undo, or by
  itself 15 minutes later, when the server keeps the batch no more; the line of an Acknowledge the
  server refused comes when the answer does, after the sweep has moved on, and stays until he goes
  back to the card or dismisses it; what an Undo could not bring back and why a press failed stay
  until his next press there.

Tests: `tests/web/thread-list-bar.test.ts`, `tests/web/thread-list-bar-model.test.ts` (the tables),
`tests/web/thread-sweep-bar-top-guard.test.ts` (the row's place and layer),
`tests/web/thread-list-bar-one-rule-guard.test.ts` (the rule as it is written down),
`tests/e2e/browser/thread-list-bar-one-height.spec.ts` (the guard of the rule: every wording at every
width, every line the row can have, and every part of them drawn with six times its words),
`tests/e2e/browser/thread-list-bar-scroll-kept.webkit.spec.ts` (the list keeps its place in WebKit when
an ancestor is hidden and shown again),
`tests/e2e/browser/thread-list-bar-side-wide.spec.ts` (the side pane's row of 442 px is one line, and
stays as tall while a card greys and goes), `tests/e2e/browser/thread-list-bar-short-pane.spec.ts` (a
short pane: the row scrolls away with the cards; the keys by the threshold at each width),
`tests/e2e/browser/thread-list-bar-steady.spec.ts` (ten Acknowledges move nothing in the row; what
takes the focus is never under it). Clear all on the greyed cards, with the row holding none:
`tests/e2e/browser/thread-clear-all-top.spec.ts` (two cards let go in one press, a list too short to
scroll), `tests/e2e/browser/thread-clear-all-top-keys.spec.ts` (one card alone read every frame for
4.5 s after the press), `tests/e2e/browser/thread-clear-all-top-boxes.spec.ts` and
`tests/e2e/browser/thread-clear-all-cut-card.spec.ts` (a greyed box let go by a greyed card's key).

### threads_feed_stable: where a card that enters a Threads list is drawn

What he sees is his anchor, wherever he is in the list: a card in view never changes its place, a
new one waits behind a dot he can click, and one outside the view may be drawn at once. The rule
that would draw a new card in view at the very top is off: `showsNewAtTop` in `web/src/components/org/shows-new-at-top.ts`
answers no everywhere (`DRAWN_IN_VIEW`), and the list's feed (`useFeedHold.ts`), its scroll keeper
(`useScrollAnchor`'s `topFree`) and any other view of the same threads still ask it there.

- **A card that would land among the cards he sees** waits behind a red dot at its place; his
  click, or Enter on the dot, shows it. One for him that lands above the view is drawn there, the
  keeper holds what he reads, and a dot at the top edge of the list goes to it.
- **A card already drawn keeps its place for the whole visit** (`kept-order.ts`): new content, the
  end of his typing, his scroll back to the top and his return to the window place none again. The
  true order, newest change first, is what a new visit draws (the list mounted again).
- **A card that only changes size** above what he reads moves nothing: the keeper holds the card he
  reads.
- **A card he moves himself** (Unsnooze, Undo, a drag) lands at once: every write of his is noted
  in `web/src/api/own-thread-writes.ts`.
- Still to go, against the rule at the top of this page: at his return to the window the cards
  waiting behind dots land (`useFeedHold.ts` R5).

Guards: `tests/web/shows-new-at-top.test.ts`, `tests/web/own-thread-writes-guard.test.ts`; in the
browser `tests/e2e/browser/thread-feed-stable-rules.spec.ts` and `thread-feed-stable.spec.ts`.

### threads_compact: several unread replies become one

2026-12-14, the approved design (section 5a). The agent said one thing at 03:05, corrected it at
03:20 and fixed it at 07:40: three boxes to read to learn one thing. With the switch on, he can press
Compact, or the agent can choose to, and the thread shows ONE combined reply: where it stands now first, then what changed on the way, newest
first; under it a fold shows each original reply whole with its time, and one key acknowledges them
all. This slice is the stored record and the server; the page draws it in the next one.

The record is one optional field on the stored thread, `compact: { text, parts: [{ id, at, h }],
at, by, auto?, model?, undone?, apart? }` (`src/core/org/thread-compact.ts`). `parts` are the replies it
combines, each named as the page's Acknowledge names it (`ack_answers`), with `h`, a short mark of
its words. `apart`, on a record that stands: the replies he undid before it (below).

| Rule | What it means | Where |
|---|---|---|
| Combining is not seeing | A compact marks nothing read and changes no other field of the thread: no read mark, no state, no time a list sorts by. The combined reply is unread; only his own Acknowledge reads its parts (`ack_answers` of exactly those parts) | `thread-compact-run.ts` `compactThread` |
| Only what he has not read | A part is an open box of the card that carries an Acknowledge, by the page's own rule (`thread-card-boxes.ts`, the file the page draws from). A reply he read stays where it is | `compactParts` |
| Nothing is rewritten | The originals stay as they are. Undo takes the combined reply off: the replies are separate again, and the thread differs from what it was in one field only, `compact`, kept as the memory of the Undo (below) | `undoCompact`, `undoneRecord` |
| Only the parts named | A reply that comes later is a new unread reply of its own, outside the combined one | `liveParts` |
| Only while the words say what stands | The combined words lead with the newest reply. The record is drawn only while its newest part is still an unread reply, with the same time and the same words, and two or more of its parts are unread; else the card is drawn exactly as without a record, and the unread replies may be combined anew. Reading an older part only shrinks the fold. The words are told by the mark `h`, because an answer can be written anew at the same time (the same turn end heard again with fuller words, `thread-answer-write.ts` `replacesAnswer`) | `compactDrawnOf`, `compactDrawn`, `compactHolds`, `partMark` |
| A compact he undid stays undone | Undo leaves `compact: { text: "", parts, at, by, undone: true }` on the thread. It is never drawn and never counts as a record, and the replies it names stay a box each, also after a restart. Only his own ask for that one thread lets them be combined again: his press takes the memory off (`forgetUndo`) before its agent is asked. Every other write and count (the agent's, Organize's) counts only the unread replies OUTSIDE the ones he undid: it combines those when they alone reach its threshold, and the record it writes names only them and keeps the undone ones beside it (`apart`), so the next run leaves them out too; with too few others the thread is skipped (`undone`). One new reply never voids his Undo (2026-12-15 review: the old rule combined all again as soon as one reply came). Undo of a later record keeps both sets. The memory goes once none of its replies is unread any more | `undoneRecord`, `undoneRefs`, `compactPlanOf`, `compactWithoutSpentUndo` |
| A decision is never folded | The reply that asks his decision (the card's decision box) is never a part. A card that holds its task's own ask is not combined at all | `pageBoxes` |
| Only when asked | From 2 unread replies on one thread. A record that holds counts as one reply he sees, so one new reply beside it can be combined with it | `compactRefusal`, `COMPACT_ASKED_MIN` |
| The words are the agent's | The agent that keeps the thread writes them and they are taken as written, at most 4,000 characters: what its replies come to is its to say. No model of Walnut's writes them and no code compares them with the replies (both went on 2026-12-28). The fold shows every part, and he can Undo | `thread-compact-run.ts` `compactThread` |

When he presses Compact (`POST /api/v1/org/threads-compact/run`), the agent that keeps the thread is asked once
(`organize/ask.ts`), the card says so, and until it writes, the replies stay as they are. The agent writes with the
op `thread_compact { thread, keep, text? }` (the same route with `keep`): `latest` (the newest reply's own
words), `combined` with `text` (the agent's own words) or
`apart` (the memory of an Undo; it never takes off a combined reply he asked for, `skipped: his`). Walnut
answers that op's permission ask itself, as it does `thread_update`'s (`tests/core/org/note-ops-answered.test.ts`).

Never by itself, and no reminder asks for it (2026-12-26). Each message is his to read on its own, and
folding is the agent's own free choice. Until then a run of Walnut's own combined from three unread replies
after a turn (`thread-compact-auto.ts`), and with `threads_compact_ask` the thread reminder asked the agent
how to show them (`thread-unseen-ask.ts`): each such note cost a whole turn, and what the agent wrote about
it made the next one. Both are gone; a stored `unseenTold` is dropped on read, and a record an earlier run
wrote (`auto`) is drawn as before.

The write re-checks under the node's lock that the parts are still the same unread replies with the
same words; a thread that changed meanwhile is skipped (`changed`). A thread whose newest unread reply has no words
is not combined (`few`). A compact he undid is made again on those replies only after his own ask for
that thread (above); any other write answers `undone` for a thread with nothing else to combine. A
write also takes off an undone memory none of whose replies is unread any more (one write per node,
no event).

The page computes a card's boxes once per draw and hands them in: `partsOfBoxes(t, open)`, then
`compactDrawnOf(parts, record, on)` and `compactRefusalOf(parts, t, min)`. `compactDrawn` and
`compactRefusal` take a thread and work the boxes out themselves.

What goes with a thread: a move to another node carries the record; a merge keeps the kept card's
record (it stands while its parts do, and goes when it named the summary the merge rewrote) and
drops the moving card's; a split leaves it on the thread the message left; a reopen keeps it. An
older build keeps the field unread on every thread it rewrites (`normalizeThread` spreads unknown
fields). Needs `threads_card_boxes`; `409 compact_off` names it when it is off. Off:
every reply is its own box, as before, a stored record is ignored and the routes answer
`409 compact_off`. An Undo may name the record it means (`at`): when the stored one is another by
now, `409 stale` and nothing changes.

On the page a reply inside the combined box has no menu of its own (no Show in chat).

Tests: `tests/core/org/thread-compact.test.ts` (the rules), `tests/core/org/thread-compact-words.test.ts`
(each write path of an answer that changes its words; the undone memory),
`tests/core/org/thread-compact-run.test.ts` (the write: undo kept on the thread,
the switches named), `tests/web/thread-compact-parts-guard.test.ts` (over generated
threads the parts are exactly the open boxes with an Acknowledge), `tests/e2e/thread-compact.test.ts`.

### threads_organize: Organize, one key and four actions

2026-12-14, the approved design (sections 5b and 5c). A key at the top of a node's Threads opens
four actions, one by one or all at once. The key is the last key of the Threads list's one bar row; the panel of a press
is drawn under that row. Its own switch only ("Every experiment on" does not turn it on). Off: every route answers
`409 organize_off` and nothing runs.

**A press asks the agents; Walnut changes no card** (2026-12-28). Until then a model that had not seen the work read
titles and last words and closed, merged and combined cards on them. Now a press sends one message to each agent that keeps
cards the action asks about (`organize/ask.ts`), and "Run all four" is one message too, with all four in it: why he asks,
once, then for each action its prompt, the call to make, and the cards by id and title. The agent does what it judges in its own
turn, through its own ops, whose rules and Undo hold it. The confirm says who is asked, by name, and that a message
sent cannot be taken back.

Each action is one manifest file in `src/core/org/organize/` (`<id>.action.ts`: its words, its default prompt, its call, and which
cards it asks about), listed in `registry.ts`. The cards are chosen from records alone, never by comparing words:

| Action | Which cards | What the agent does, and the way back |
|---|---|---|
| `compact`, Compact replies | Two or more replies he has not seen on one thread, by the Compact's own rule. With Compact switched off it asks nobody and answers `{ off: 'threads_compact' }` | `thread_compact` keep "combined", with its own words; the Compact's Undo |
| `close`, Close threads you have seen | Open, not watched, not snoozed, every reply seen, nothing waiting on him or on his decision (`waitsOnHim`), no answer owed, and answered (`closeStay`) | `thread_update` close with its why, on the ones it knows are over; he reopens the card |
| `merge`, Merge threads on one subject | The node's open threads that wait on no decision, are not snoozed and were not split apart, when there are two or more | `thread_update` merge_into with left_open, on the ones it knows are one subject; the card's Undo |
| `stale`, Bring stale cards up to date | Nothing moved for 3 days (`staleAnswered`), not flagged Outdated already; with "Run all four", none that is also asked to be closed | Brings the words up to date or flags the card Outdated; never a close |

A card's own Compact (its menu) is the same request to its agent, about that card alone (`askAgents` with `card`).

**The three rules** (`guards.ts`) decide which cards are named, and hold the split back's own locked write
(`tests/core/org/organize-guards.test.ts`). An agent's own close, merge and combined reply are held by its ops
(`thread-owed.ts`, `threads-model.ts` `mergeThreads`, `thread-compact-run.ts`), which are looser in one place: an agent may
close a card over a line of progress he has not read, never over an answer to his question or a decision:

1. Nothing is marked seen. Every read mark of the file is the same after the write: each message's
   `readAt` and the acted marks of its replies, each thread's `known`, `entriesRead`, `ackedAt`,
   `ackedResult` and `reactedAt`. A merge moves messages: their marks are compared per message id,
   wherever the message lives after, and a reply he had not seen must still read as unseen there.
   The node's own words have no message to carry a mark (a summary, a first post), so the guard
   also compares the words themselves by the one rule for unseen: every piece of words a card's
   own Acknowledge named before the write (`sweepUnseen`) is still named after it, on the card
   those words are on now (`tests/core/org/organize-unseen-words.test.ts`).
2. A thread with words he has not seen is never closed (`thread-sweep.ts` `sweepUnseen`, the one
   rule for unseen, or any exchange `unreadReplyOf`).
3. A thread that waits on his decision is on neither side of a merge, proposed or applied: needs,
   options, a decision another task asks, the task's own ask, a letter, a Board choice, a decision
   asked in a task.

A write that breaks one throws and nothing is written (`409 organize_refused`). The refusal's
sentence names a thread by its title, never by its id; the id is in the error body (`thread`).

**The prompt** of each action is what its message asks the agent. Its default is code, in the action's
file; his own version is kept in the config as `org.organize_prompts.<action>` (`prompts.ts`), the
way a message hint keeps its override. An empty save, or one equal to the default, restores the
default; at most 4,000 characters. What the server adds after the prompt (the call
to make, the cards) is not his to change.

**The merges** of a node are listed for an Undo (the menu's "Merges" row). What the list answers as `merged` is read
from the merged threads' own records, by the rule every Undo goes by (`undoableChanges`); a list of them an
earlier release kept (`applied`) goes at the next write. Split back is one write
under the node's lock, held to rule 1 on the file as it is then; a failure in the middle writes
nothing. It puts the merged thread back under its own id (`thread-unmerge.ts`; until 2026-12-23 the
messages went out into a new thread with another id and no summary, and the merged thread's closed
record stayed in Closed, two cards of one title):

- A merge keeps on the merged thread's closed record what taking it back needs (`mergeKept`,
  `thread-merged-record.ts`): the merged thread as it stood without its messages (its summary and
  latest line, its first post, its state, its read marks, its numbers), the marks the merge wrote
  over on its messages, and for each field of the kept thread the merge changed its value before
  and a signature of what the merge left. It is one nested field: the record still has no message
  and no first post, so an older release reads it as the same closed record.
- Split back makes that record the live thread again, with every message the merge brought in as it
  is now (an answer or a read mark it got since goes with it), and no record is left. The kept
  thread gets each changed field back only while it still reads as the merge left it, so a
  summary, a state or a watch written since stays; its `was` no longer holds the merged thread's
  ids, and the turn marks it took from the merged thread go back with it. A message of his or a
  reply of the node written on the kept thread since the merge stays there.
- The kept thread's fields go back in the groups that belong together: the summary's fields all
  or none, and the state only with its summary and only when nothing was said on the thread since
  the merge, so a summary the node wrote since never stands under the state from before.
- The write only moves what the threads hold (`move`): the requests layer files no reply for a
  summary given back. A message the merge filed of a summary (`carried`) comes off with that merge, where that summary
  is back, read there when he acknowledged it. The first post of the merged thread and the replies under it, which the merge
  filed on the kept thread as replies of their own (a merge loses no message), come off it, with his
  act on each: they are that thread's first post and its replies again, once.
- The thread that came back is marked split out (`splitOut`), as every thread someone took out is,
  so Organize never asks about it as one subject with another again.
- `mergeKept` is the store's: no read serves it (`node-view.ts`, the list's `fieldsOf`).
- A list the merge added to (the kept thread's tasks, its turn marks) and that grew since gives
  back only the items the merge added. A merged thread that held only its first post comes back
  from its record and is listed for a split back.
- A kept thread that moved to another node since, or another thread under the merged thread's id,
  is refused in words; nothing is written. So is a split back out of any thread but the one the
  merged thread's record says it went into: in a chain (A into B, B into C) the refusal names the
  merge to split back first.
- The first post the merge filed on the kept thread, and each reply that came with it, is known by its
  words (its time and text), wherever it hangs (under a message, under the kept thread's own first post) and
  whether or not it had an id at the merge. A reply new words were written into since is a reply
  of its own: it stays, with his mark and its id, and the one that goes home takes a new id.
  One reply comes off at most for each: the one with its id, or, when no reply holds that id,
  the first by its words, so another merged thread that opened with the same words keeps its own.
- A merge of a merge keeps each hop of where a message was (`was.was`), so each split back gives
  it the number it had on that thread.
- A message that comes home takes the number it had there back (`thread-message-numbers.ts`).
- Merges into one thread are taken back in any order (`thread-kept-fields.ts`). A merge applied before the record
  kept this gives back the id, title, state and messages; the summary stays in the kept thread's
  words and the node's next write gives the thread one again. With no record in sight (after
  its week) the thread is made under the same id from its messages.
  Such a thread never comes back answered with nothing to read (`thread-answered-readable.ts`): it
  reads as working until the node writes.
- Rule 1 reads the two threads as reshaped on purpose (`guards.ts` `keptAmong`): each paragraph of
  a box he has not seen (a note may hold two cards' words, joined by a merge) is still unseen on a
  card of the node, paragraph for paragraph, or is the own words of one of the two under the read
  marks that card had (the kept thread's before the write, the returning thread's as its record
  kept them: a summary he had read on its own card before the merge reads as read again). Until a
  later merge into the same thread is split back too, the kept thread's box still holds, as its
  note, the summary of the thread that already came back.
  An older unread summary drawn under a newer answer is read by its paragraphs too. A paragraph the
  box cut at its limit (`UnseenWords.cutAt`, with a mark or with none) is the beginning of the
  words it was cut from; a cut's mark standing alone is no words.

**The message** is one Walnut notification per agent and press (source `organize-stale`, outcome `threads-stale`: their first
names, kept so older rows read), after the turn in progress. It goes out once. What was sent is kept with the node's Organize record
(`organize/ask-record.ts`, in `org/thread-audit.json`) and written to disk before the first
request leaves, so a restart in the middle sends nothing again: per action and card (the task that owns it, its
thread), a card asked within the hour is not asked the same again, whichever node the press was on (a press
on a node, then on a node below it); per run id of the node, the same id again answers that press's
result (`already: true`). A request that could not be handed to its session is not kept as asked:
the result names it (`failed`), and the same run id again tries only those rows
(`tests/core/org/organize-ask-once.test.ts`). The record says what is known and no more: before
the send every row of the run is kept as `unsure` (asked, hand-over not recorded), and a row moves
to `sent` only when its request was handed over, so a replay after a server that stopped in the
middle never calls a request sent that may not have left. The write before the send must have
succeeded: when it did not, nothing is sent and the call answers `503 not_recorded`. A new run id
whose cards were all asked within the hour answers its own empty result (`sent: []`, `already:
true`, `askedBefore`, and `askedBy`: which node's Organize asked them), never another press's rows.

**The preview** reads the node once for all four counts and answers by one deadline (8 s, less when
its caller stops waiting sooner): a count not done by then is zero and the answer says
`partial: true`. It counts agents and cards, for each action and for all four.

**Outdated**: an agent flags a card with `thread_update {"id":"th-...","outdated":"<one line why>"}`
(`""` takes it off; a person may too). It is stored as `outdated: { why, at, by }`
(`organize/outdated.ts`), never closes or moves the card and marks nothing read. It stands only
while the card is open and the node wrote nothing on it since: a new answer or summary, or a close,
ends it: the write that brings those words drops the record (both stores put a changed thread
through `normalizeThread`), and a reader holding an older copy asks `outdatedOf`. An older build
keeps the field unread. A `thread_update` that flags a card and closes it in the same call is
refused whole before anything is written (the op's pre-check names the close: `closes`), with the
model's own sentence (`OUTDATED_WITH_CLOSE`). It ends the question the card asks for itself, also where the
card holds one of its task's report too (`outdatedEnds`, 2026-12-28); that one is the task's status and goes on, and so
do a letter's and a Board choice's: the answer names each question the card still asks him and what ends it (`stillAsksNote`).

A close by Organize (made until 2026-12-28; the agent closes in its own name now) reads as a close by rule, whoever pressed the key: `by: 'agent'` with
`settled: 'organize'`, and who pressed in `closed.pressedBy`. It is never written `by: 'human'`:
every reader of a close takes that as his Acknowledge (each answer on the card reads known, the
chat's reply boxes say Acknowledged), and he acknowledged nothing. So it reads as a close Walnut
made (`thread-closed-by.ts`), in a release that never heard of Organize too: his message on it
opens it again at any age. The Closed row's words for it are `organize/closed-words.ts`
(`"Closed by Organize: Every reply seen; nothing waits on anyone (you ran it)"`).
`tests/core/org/organize-close-readers-guard.test.ts` lists every reader of a close's writer from
the source: a new one fails it until it is counted there.

Tests: `tests/core/org/organize-guards.test.ts`, `tests/core/org/organize-actions.test.ts`,
`tests/core/org/organize-close-readers-guard.test.ts`, `tests/core/org/organize-unseen-words.test.ts`,
`tests/core/org/organize-store-runs.test.ts`, `tests/core/org/organize-ask-once.test.ts`,
`tests/core/org/organize-reopen.test.ts` (a close taken back only while it is still that close),
`tests/core/org/organize-split-back-requests.test.ts` (split back and the store's own split door
leave the same requests), `tests/core/org/organize-split-back-generated.test.ts` (generated pairs through a merge and Split
back: never refused, nothing lost or made seen), `tests/core/org/thread-unmerge.test.ts` (a merge taken back: the thread
under its own id, the kept thread as it was, two merges in either order, the build before reads the
record), `tests/e2e/thread-organize.test.ts`.
### A listed task's progress wakes no one (threads_work_ended_tell, retired 2026-12-21)

A task listed on a thread of another node (a lead's, Main's) never makes Walnut wake or nudge that
node about the thread: not its turn ends, not a merged, closed or deployed change, not its
completion. Until 2026-12-21 the experiment `threads_work_ended_tell` sent the node a notice on each
such end ("close the thread or bring it up to date"), so a task listed on two of a lead's threads
asked the lead for two thread writes at every merge, though nothing the threads wait on changed.

The node already hears that task's news where it belongs: its subtask notice and status line (a
worker's leader), or the reply to its request (a task it sent work to). A card whose listed tasks
are all complete is named once in the list of its threads (below). What still names a thread in the thread reminder is
the thread's own state: a word of his with no answer (`thread-recheck.ts`, which reads the thread, never a listed task's progress).
The id is in `RETIRED_THREADS_EXPERIMENTS`; a stored `endedTold` mark or a change snapshot's `ends`
stamp from an older version is left as it is and read by nothing.
Test: `tests/e2e/thread-listed-task-quiet.test.ts`.

### Every task on a card is complete: its keeper says whether the matter is over (2026-12-29)

No record says a matter is over: its tasks can all be complete with a step left that nobody has yet. So
Walnut closes no card on that. The list of the threads a node holds (`threads-held.ts`) names, in one line,
the new, working and pending cards whose listed tasks are all complete, not the snoozed ones, and the keeper
either writes the result and says it done, or says what is left and puts the task that does it on the card
(`thread-tasks-done.ts`). Once per card: the completion it was told of is kept on the card (`tasksDoneSaid`),
so a later list or a new conversation does not ask again; a task completed after that does, and so does a move
to another keeper. The list a compaction gives back keeps nothing, as a side fork's is thrown away. The line names eight at most, the rest come with the next list. It wakes nobody.

From 2026-11-24 a six-hourly sweep (also a minute after every start) closed such a card after three days, and
any left on a completed node. On 2026-12-29 a lead took a finished task off a card, the task left was finished
too, and the sweep closed the card with a step left; in the four days of logs it was the only card it had
closed. The sweep is gone. Test: `tests/core/org/thread-tasks-done.test.ts`.

### A snooze's end wakes the session (2026-12-24)

A thread put aside until a time (`snooze`) comes back to its group at that time, and a session goes on with
it without being asked (`thread-snooze-wake.ts`). Before, only the card came back, and one with nothing
unread stayed under Waiting with nobody told.

- **Who**: the task that set the snooze; when he set it, or that task cannot be woken, the task that holds
  the thread. A task that is complete, in a team he stopped or with a session he stopped is not woken, nor
  one at all where the threads of the holding task are off. A move takes the old holder's snooze along as the
  new holder's; a merge keeps the nearer one, but takes nothing from his sight: a card there gets none, and loses its own when what is his to see came with the merge.
- **Not in a turn**: that turn may close or answer the thread, so it is judged again a minute later, until the
  session is out. A session that failed and may come back keeps its snooze and is
  tried again every 10 minutes; for one that failed for good the holder is asked, then the card says so.
- **Not at all**: a thread closed, unsnoozed, written in by him or answered since (`newsSince`, the rule that
  ends a snooze early).
- **His own snooze** brings the card back to Needs you: he set the time to see it again, so its newest reply is
  unread again (`backToHim`, the door of his "Mark unread"). Nothing is added where something is his already; with no
  reply on it, its session answers. His Unsnooze does the same at once; his Undo of a Snooze (`snooze_undo`: the `until` of the snooze it takes back, so one sent twice changes nothing) puts back what stood before it instead: the snooze that ran then (`snoozed.over`), and a reply he had read stays read. The session is woken too, and where the card is back the note asks it only to check
  that what the card says still holds, and to leave it if so: writing it again would repeat it to him.
  A reply he acknowledged while it was put aside stays acknowledged.
- **News ends his snooze at once** (`news-ends-snooze.ts`, 2026-12-26): in the store's one write step, so every door is held to
  it: a thread_update, a card line, a decision, the report's question. News is a reply that write filed that is his to
  act on. Words that only tell him (wip, snoozed), a reply that grew in place, one brought from another card and his own Mark
  unread are none, nor is a letter or Board choice another task answered for him, nor a state alone: done with no new words leaves it, and a done line closes no card he put aside (2026-12-28: `needs="nothing"` closed it, and it never came back; the agent is told until when it is aside). The snooze is taken off the card, so nothing is due at its old time. A wait the node set stays on the card,
  which shows him what he has to read over it.
- **Only his own snooze puts a question of his aside** (`snoozedNow`, 2026-12-26): a wait a session or Walnut set hides
  neither the card's own question while it waits on him, nor the task's question on it, nor a decision a write left open. The card Walnut opens for a task's question waits
  on him, so it gets no default wait, and one given before ends with nobody woken. (Such a card is stored `pending`: Walnut's
  4 h wait hid the question a minute after it was asked, and a longer one followed each that ended.)
- **His words are his own snooze too** (`snooze-said.ts`, 2026-12-27): his words put a card off to a later day, and the agent's
  snooze left the card under Needs you. `thread_update` with `snooze` and `user_words` stores the snooze as his press does (`by`
  human, `wordsAt` when he wrote them), once Walnut has found the words in a message of his of the last 24 hours. They answer no
  decision. They count as his press at the moment he wrote them (`checkSnoozeWords`, under the lock): over once he pressed Snooze, Unsnooze
  or Undo there since (`snoozeHeardAt`) or once they were used, and never over a question or reply that came after them. Without them the answer says that the card stays, and how it would go.
- **Once**: `snoozed.ended` is written on the snooze before the note goes (`pending` until it went, tried
  again after 10 minutes, with the same note and id: the queue takes an id once); a new snooze has none.
  Several due for one session are one note. It wakes a parked task for one turn: when that turn changed nothing on
  the task, its park comes back with the clock it had (`task-wait-resume.ts`), unless that clock is the same time. The reply reminder counts from that wake, so none follows on its heels.
- **No crowd**: a step starts at most 5 sessions, the longest due first; the rest a minute later.
- **The card after**: the woken session's next write places it (a result or a question brings it to him,
  a new snooze starts over). When no session can go on, the card says so in a message of its own, unread, with what it said before still on it,
  so it stands with his other ended snoozes and never stays put aside unknown to anyone.
- **When**: no clock of its own. The reminder's timer (`startThreadRecheck`) runs at the soonest snooze's
  end when that is sooner than its next pass, at most one second late; every write of a node's threads and
  one read at the start keep the times (`thread-snooze-times.ts`).
- **With the turn's card line**: a `thread_update` snooze stands after the working, update or waiting line that
  ends the same turn, with words or none, so a line needs no time of its own. A needs line, or an answered one with a result, is news and ends it.
- **A clock of its own**: while a snooze it set has yet to end, the session's task reads as waiting till then
  (`user-status.ts` `carrierOf`), and it is not told that nothing will wake it (`sessions/nothing-wakes.ts`).
- **From a card line**: `<walnut-card thread="th-..." state="snoozed" until="4h" .../>` (a duration, a date or
  an ISO time; `until` goes with `snoozed` only) writes the same snooze after the line's state and words
  (`reply-card-until.ts`), on another task's thread too. "4h" counts from the turn's end. A time the store
  refuses (passed, over a year) is told to the session, and the thread gets the default.
- **A session's wait always has a time** (`thread-wait-time.ts`): a thread a session writes as snoozed (`pending`),
  by whatever door, keeps the time that runs, else ends in 24 hours, and the receipt says so (a card line's once a
  session). Such a time is a default (`snoozed.byDefault`),
  one fixed time (`DEFAULT_WAIT_HOURS`; 4, 12, 24, 72 and 168 hours by turns until 2026-12-27). It goes on: its wake leaves the next one on the thread, so a session
  with nothing new writes nothing, and one that said nothing of the thread forgets nothing. The wake of a time a session chose leaves one
  on a thread that still waits; the end of his own snooze leaves none, for the card is his then. Whatever else leaves a thread waiting with none (one from before this rule, his Acknowledge of the news on it), the step
  of the snoozes finds and gives 24 hours (`waitsUntimed`), and each pass looks again at one whose session could not be woken.
  A wip line after its own snoozed line ends that wait.
- **A default wakes nothing that has its own clock** (`thread-wait-settle.ts`): the defaults of one session end
  together, at the earliest of them: one wake looks at them all, none waits past its time, and the session is told
  "in at most 24 h". While its task is parked they take the time the task
  comes back by (`snoozed.clock`), wake nobody, go on after it, and the park stays; a task parked on a trigger alone
  hears nothing of them. For a task that is complete or that he stopped a default ends in silence: no message to
  him, no other task woken; when the session failed or is gone the card says so. A time a session chose keeps the rules above.
- **His snooze is his** (`hisSnoozeRuns`): while it runs, no line, `thread_update`, default or merge of a session
  shortens, lengthens or ends it, and the receipt says so. His own act ends it, or news for him.
- **Unread words stay in sight**: a session's own snooze hides nothing he has not read (`snoozedNow`), so
  `state="snoozed" needs="you"` shows him the words first and is put aside once he read them. His own press puts
  the card aside read or not.
- **From before this**: a snooze that ended more than three days (`SNOOZE_LATE_MS`) before this first ran on the
  store (`org/thread-snooze-wake.json`, written once) is only marked. Every later one wakes its session, however
  long the server was off.
- **Off** with the org, with `WALNUT_THREAD_RECHECK=0` and on an ephemeral server, as the reminder is.

### The reminder of a message with no answer (2026-12-26)

The thread reminder (`thread-recheck.ts`, `threadsDueRecheck`) names a message of his when both hold
(`thread-reminded.ts` `waitsOnNode`): the status rule calls it unanswered (`unansweredOf`, the one judge), and it
is newer than every real answer of the agent on the thread, whichever message that answer is under: he has it in
front of him. Words that only tell how the work goes are no answer. It is due half an hour after he wrote; a
message handed to a task waits while that task works, and from when it stopped (the pass writes a hand-off's
settle itself, `settleHandedHolds`, so it never waits for the card to be opened).

**Each message once** (`named` on the thread's mark): it is named again only
when it went to a task after that and the task stopped or came back. What the agent writes is no news here: 2026-12-26 one
thread was rewritten four times in 50 minutes, each answer to a reminder making the next one. A send that was
not confirmed is tried again. Test: `tests/core/org/thread-reminder-once.test.ts` replays that day.

### A wip nobody works on (2026-12-25, a line of the list since 2026-12-27)

He reads WIP as "wait for it". The list of its threads that a session gets every so many turns (`threads-held.ts`) says so
over the ones that read WIP: go on with each, or say it done or snoozed. Until 2026-12-27 a reminder of its own
started a turn for it; a job outside Walnut (a call, an order) read as nobody at work.

### threads_seen_check (removed)

A small model read a node's claim that he reacted to an answer (a seen mark, a done line, its own
`known` or `close`) against his words since. Removed: such a claim rests on
records: his words on that card, or chat words of his the node names (`reactedSince`), and a done line closes a
card for his reaction only on his act there (`thread-settle.ts reactedOnItsCard`).

### threads_benchmark: is the filing reasonable, measured every day

Every chat message of his can become a thread, so the server measures the filing on a schedule:
whether it makes reasonable threads, too many or too few, and how many threads a node cleans up and
closes at his request instead of him closing them on the page.

With `threads_benchmark` on (its own switch, off by default: it writes a row for every node on a schedule), the
leader counts every node that keeps Threads once every six hours (`thread-benchmark.ts`), one row
per node and UTC day in `org/thread-benchmark.json` (`thread-benchmark-store.ts`, kept 90 days). A
closed thread is out of sight a week after its close, so the row is the only record of an older day. A
day is counted again until six hours after it ended, then it is final. A node's first count also fills the seven days before
yesterday, and a count after days with none (the server was off) fills those days, at most seven,
from what its threads still hold: counts only, marked `backfilled`, a lower bound.

| Part | What it measures | Where |
|---|---|---|
| Hard: opened | His messages of the day, the threads they opened, and what became of each: merged into another (how fast), or kept (still untitled, one message). `chatOpened`: of those threads, the ones a session made with `thread_create` from "chat" (`chatOpenedBy` on the thread; a merged record keeps no such mark) | `thread-benchmark-rules.ts` `dayCounts` |
| Hard: chat | A message of his a turn end kept as chat loses its thread (his held chat, everyone's since 2026-12-19), so the turn end keeps its id, time, number and session (never its words) in `org/thread-chat-kept.json` (8 days, at most 500 a node), and `chat` counts them, inside `messages`; an id still on a thread counts there only, and a message the turn's one card took is counted on that card. `chatJoins`: his held chat the node's own session joined into another thread with no merge record (the turn's join and `thread_create` `into`, `record: false`), read from the target's `wasBy` (who, when; each id once; a bound: the same session's `thread_split` of a chat message straight into another thread, and a merge whose record was swept, leave the same marks). A row written before them reads `chat` and `chatJoins` 0 | `thread-chat-kept.ts`, `dayCounts`, `chatJoinsIn` |
| Hard: node | Threads the node opened itself and how many of those were merged; threads made by a split | the same |
| Hard: closes | Threads closed that day by who closed them: `himself` (in the list), `his_word` (an agent that quoted a message of his, `closed.quoted`, or closed on his Acknowledge; what the quoted words ask for is not read, and an older row's `asked` counts here), `walnut` (settled), `node` (an agent on its own), `reacted` | `closeClass` |
| Hard: merges | The merges made that day by him in the list (`hisMerges`) and by an agent or Walnut (`agentMerges`): whether he cleans up himself. `agentMerges` is split by the writer the merge record keeps: `walnutMerges` by Walnut itself (`agent`), `sessionMerges` by a task's session (`task:<id>`); a row written before the split reads both 0 | `dayCounts`, `countMerge` |
| Beside them | His complaints the reflection kept from that node's chat (a lower bound: a pain keeps 5 quotes) | `reflection/pains.ts` |

The verdict of a day (`dayVerdict`) is one word: `too_many` when 40% or more of the threads his
messages opened that day were merged away, `too_few` when messages were split out of their threads
for a fifth of the day's threads, `mixed` for both, `reasonable` for neither, `quiet` under three
messages. No model reads anything: every number comes from the node's own threads (until
2026-12-18 a small model also read each day for repeats, threads holding several matters and his
upset messages; that read was removed, and a row written before then may still carry its `read`,
and one written while the thread check ran its `audit`: kept as written when the row is counted
again, and counted in nothing). It only measures: it changes no thread and tells no node
anything (so it runs with the org off too). The row holds numbers and ids only; the file stays in
his Walnut home. `merged` counts every merge, the ones
made within minutes too, which he may not have seen on his list: `mergedFast` says how many. Read it with `GET /api/v1/thread-benchmark`
or the op `thread_benchmark` (`run: true` with `task` counts one node now; its sentence names the merges by writer, the
opens from chat and the chat joins). Tests: `tests/core/org/thread-benchmark-rules.test.ts`,
`tests/core/org/thread-benchmark-writers.test.ts` (the writers, the opens from chat, the joins with no
record, and rows written before them), `tests/core/org/thread-benchmark-pass.test.ts` (one look of the
clock counts every node that is due, however many hold no thread).

## What the user's data showed (2026-11-23)

Read from one leader task and its six subtasks (64 threads), the tree the user reported:

- The leader task opened 12 threads in one second, each a copy of a dashboard problem its subtask
  already kept a thread on (each named that subtask in `tasks`). Cause: only a subtask's `needs`
  threads are listed in the leader's view (`thread-view.ts` `listedAbove`), so to show him the
  results the leader opened its own copies, and nothing refused them.
- The same node opened a second thread on one subject 19 hours after the first, in nearly the same
  title, and could not merge them: both were its own, and the merge refused either way.
- One rule error had five threads across the leader task and the subtask, one of them made by
  filing his letter answer as a new thread.
- A card opened with his voice message quoted: Walnut's own `returnedReply` wrote it.
- Replaying the new thread_create check over those 64 threads in the order they were made refuses 16:
  13 that name the subtask (the 12 copies and one that needs a `separate_reason`) and 3 by title
  (a known pair, one true repeat, one same cause in another place). It misses a subject told
  in other words (two of the five rule-error threads), which is why merge now works both ways.

## Known problems and their state

Newest first. State: fixed (with where), open (with who owns it next).

| Date | Problem | Cause | State |
|---|---|---|---|
| 12-27 | Judging a card is its agent's work, not a later check's: a second model still read what an agent had put before him and told it, or sent it back | each kind of bad card had been answered with one more read: a card that asks, an answered card, a line that says done, a question at a turn's end | removed: every read that grades a card after it is written ("The reads that graded a card" above), and the read of a turn-end question. A card goes to him as its agent wrote it. Rows below that name `card-whole.ts`, `card-full.ts`, `card-kind-read.ts`, `card-owed.ts` or `done-has-result.ts` tell what was, not what is |
| 12-26 | The prompt should guide this, not refusals: some refusals still policed how an agent asks him or closes a card | each bad card had been answered with one more refusal, and an agent that was refused reworded or gave up, so he never saw the ask | removed: `needs_options`, `other_open_asks` (but over a pick or words of his with no answer yet), `reply_pending`, `same_ask` on a thread, and the refusals of a close with no reaction or no reason, of repeated words, of an answered card with nothing to read and of a split of an only message. What stays protects something of his, and the code beside each says what he would lose. Rows below that name one of these tell what was, not what is |
| 12-23 | Checks that scan for a string do not generalise and pile up in layers | each bad card had been answered with one more word check on the way out: about 1,600 lines and some 2,500 word patterns over cards, summaries and asks, thirteen kinds of send-back, and refusals that made sessions reword right cards | removed: the word checks of asks, choices, summaries, holding words and closing questions; a card's fields are what a door refuses (kind, why, a button, a summary), a model's read of a card only tells (`to_fix`), and a reply goes back only for a line that cannot be read or his message that no line takes. The words of a step that needs his yes are still refused without them (`card-kind-read.ts`). Rows below that name `ask-clarity.ts`, `ask-choice.ts`, `ask-card-context.ts`, `thread-summary-content.ts`, `holding-words.ts` or `close-only-ask.ts` tell what stood before |
| 12-21 | Not reported by him (the CEO's reflection over five VPs): cards that asked him to choose had no buttons, or did not say what his tap starts, and still reached his Needs you; a needs write listing choices passed with the one-card setting off | only a yes or no in a summary's first sentence, or lettered choices with the setting on, were held to options; nothing read what follows a pick | fixed: `ask-choice.ts` `choiceCardRefusal` at every door (`ask-clarity.ts`): a choice asked with no options is refused (`409 needs_options` at a thread door), and a card with options must say what follows a pick and who does it; `tests/core/org/ask-choice.test.ts` |
| 12-18 | Not reported by him (the Walnut VP, from a task's refusals): a correct card was refused as a design with no review, for a screenshot it quoted as proof, and once for messages a later step would write and show him | any picture on a card was read as a design; the words read judged a send the press did not make | fixed: a still screenshot shown only as proof is no design (`ask-clarity.ts` `picturesAreEvidence`: a page, a drawing or a video, a question or choice about a screen or look, or a name, alt text, heading or words beside it that call it a design or show a change still need the review; `tests/core/org/ask-clarity-evidence.test.ts`); the words read judges only what a press of the card does, and words a later step shows him are checked there (`card-kind-read.ts` `WORDS_RULES`) |
| 12-12 | Not reported by him (a check of the 12-11 rule against older hosts): a `thread_create` an older host held while the server was away, answered with no `reply`, would be refused at replay and its card lost (its session told the refusal) | the open refusal of 12-11 applies to a replay too, which the session cannot retry in its turn | fixed: the drain marks its own replay (`core/offline-merge/held-replay-mark.ts`, by the call id it replays and its session); such an open opens `working`, its text the first post, and its session is told once (`nothing_to_read`). A live call still gets `422`. Both ended 2026-12-21: `thread_create` opens in the state it gives, live or replayed; the mark now only keeps a replayed chat open from taking his messages. Guard `tests/e2e/held-thread-open-replay-e2e.test.ts` |
| 12-11 | A subject a node opened itself sat in his For your information answered, with no description and no answer to read | a status answer's words went to the latest line only, a card line with only `latest=` wrote the state alone, and the open route took state answered with no summary | fixed: one rule (`src/core/org/thread-answered-readable.ts`). A line's plan (`sessions/status-thread-line.ts` `readablePlan`) makes an answered or done line's own words the description of a card with nothing to read, after the line's word checks (words that only point elsewhere are none), and a line with none is not written (`nothing_to_read`, told to the session whatever `threads_line_words_current` says); a working or waiting line never keeps an empty card answered. Until 2026-12-26 `updateThread` refused any other write that would leave it so (`409 nothing_to_read`); every open by a node (`openNodeThreadChecks`: `POST .../threads/open`, `thread_create`, a letter filed as a thread) refused answered without `reply` (`422 bad_input`, until 2026-12-21). Such older cards stay as they are until words come. Guards `tests/core/org/answered-readable-guard.test.ts`, `tests/e2e/thread-answered-readable.test.ts` |
| 12-06 | Second hand: a card gave him only review ids he could not tell apart; and cards asked him to decide or give something without being in his Needs you, so he could not see which one waited for his answer | the card check read a list of ids with a generic word each ("fix", "cleanup") as placed; and nothing read a card written as a result for an ask: the word rule (`asksHimNow`) misses most wordings | fixed in `card-full-rules.ts` (the generic-word clause) and, behind `threads_ask_is_needs`, an ask read of its own beside the answered read, which stays as it is with the switch off (`card-ask.ts` `readAsk`, `askNote`); measured on invented cases, a truth set and a holdout (row of `threads_card_full` above) |
| 12-03 | Not reported by him: a new request made at a lead about what a thread card shows, answered there with a hand-off, was merged by Walnut onto an older card of a task below about another part, already shipped; it left the lead's Threads | Walnut's merge across nodes went by rule: it lost nothing as one card, so the second read was never asked, and the judge alone read the pair as one matter; the second read keeps it apart | fixed: a pair on two nodes always asks the second read; with the carry it is told both summaries stay. Guard: `tests/e2e/thread-auto-merge-across.test.ts`, `tests/core/org/thread-answered-check-guard.test.ts` (every merge write goes through the refusals). The hand undo (a `thread_split` of the moved messages) then drew the new card "Part of" the card it left: a split that takes out a message a merge brought in (`ThreadMessage.mergedFrom`, stamped by every merge) is an undo and stands alone; a split of the thread's own message still hangs under it, and the op's answer says so (`tests/e2e/thread-layers.test.ts`) |
| 12-02 | Not reported by him (an audit of the 11-30 loss): two ways his words could still be dropped before they reached their session | a thread moved to another node while his reply waited in the old owner's queue left the reply there (the new owner never heard it, and in copy mode both nodes would send it); a closed thread holding his reply on its way was pruned after its week or past the closed cap; `DELETE /sessions/:id/queue/:mid` removed his queued row for any caller, a session's included, and his own Delete of a reply row was sent again by the sweep | fixed: a move hands his reply to the new owner (`thread-reply-follow.ts`), a closed thread holding it is kept until it went (`holdsHisWords`), and a queued row of his is removed or edited only by him (`person-row-guard.ts`; guard `person-row-takeback-guard`) |
| 12-01 | A card must be enough to decide from alone: a text it asks about stands on the card, not only as a path; people go by name, not by raw id; a count says which items it counts; the reader is "you", and a number points only at a list on the card | only cards that ask him were read, and a path counted as on the card; an answered card's summary was whatever the line said, and the standing words asked for under 240 characters | `threads_card_full` (above), off by default; the standing words now say the summary is his card, read alone, written to him as "you" |
| 12-01 | A card that holds its whole context was refused as "about where something goes on screen, with no picture" | the thread doors passed the whole card as the question, so "above" in the quoted message and "button" in another paragraph met | fixed: the place and looks rules read the card's question (its title and ask), never the body under it (`ask-clarity.ts`) |
| 11-30 | A task could miss his card reply; the delivery ledger said `read via threads`, then `removed`, never `written` | his reply was held for the owner's running turn; the turn then called `thread_list` for ONE other thread, and `GET /tasks/:id/threads` marked every open thread's pending reply delivered (`read: 'threads'`) and took the held row back. The model saw neither the row nor the words (the list answer shows one line per thread, and this one was filtered out). With the row gone, the status question's fence (`reply-card.ts` `queuedThreads`) no longer held, so it rewrote that thread's summary, which the standing rule read as his answer, and no reminder came | fixed: a read never takes his row back (`thread-reply.ts` `repliesSeenByOwner`). A list read changes nothing; `thread_get` of that thread marks the reply `seen`, which only lets a reply answer it, and the row still goes as his own message after the turn. Guards: `tests/core/org/person-row-takeback-guard.test.ts` (every place that takes a queued row back unsent says why his words are not lost; no GET route does), `tests/e2e/thread-reply-busy-owner.test.ts` (a reply to a busy owner that reads its Threads mid-turn goes as its own line after the turn) | fixed |
| 12-01 | Not reported by him (the server log of one turn end, read-only): a node's reply asked him a new decision on a thread that already waited on him; the node believed it had asked, and his card still showed the old decision | two defects. A new decision's open ran its checks, then the open, which ran them again: the matter read was passed on, the whole-card read was not, so the model read one hand-in twice, and the second read refused a card the first had let through. And the write took longer than the status question waits: the question was built without it, and the refusal was only put on the session's next message; the session was idle, waiting on him, so no next message came | fixed: the open takes the whole-card read its checks made (`whole`, `threads-store.ts` `openNodeThreadChecks`; `reply-card-decision.ts` `openNewDecision` passes it), so one hand-in is read once. The status question waits for the card write itself, past its hold bound too, and when it goes on without it the write hears so at its end (a mark of that write's own, never the session's: `status-thread-carded.ts` `queueCardWrite`); a decision refused then is sent to the session as one note at once (`reply-card-told.ts` `tellRefusals` `late`, through the thread re-check's sender, `afterTurn`), in place of its riding line, so each refusal is said once. Only to the task's delivery session, never to a finished task or a session he stopped himself, at most once per session and thread in 10 minutes; anything else, and a send that fails, rides as before. Guards: `tests/core/org/thread-creators-one-matter-guard.test.ts` (every function that runs the open's checks and then opens passes both reads), `tests/core/org/reply-card-told-guard.test.ts` (the turn end passes `late`), `tests/core/org/card-whole-read-once.test.ts`, `tests/core/sessions/status-thread-carded.test.ts`, `tests/core/org/reply-card-told-late.test.ts`, `tests/e2e/reply-card-told-late.test.ts` |
| 12-01 | Not reported by him (seen in production): a node put a decision to him with a card line whose summary held a short draft over several lines; his card kept showing an older decision, the raw tag stayed in the chat text, and the node believed it had asked him | the reader took a card tag only when the whole tag stood on one line, so the reply read as holding no card line at all: nothing was written, nothing refused, nothing sent back (the Stop check and the turn's end both saw none). The class: a tag the reader does not recognise is dropped without a word (a value with line breaks, attributes on lines of their own, a start that never closes) | Fixed: one span rule (`lib/card-tag.ts` `cardSpans`) says which lines a tag holds, up to 60; every reader goes through it (`readCardTags`, `cardLinesOf`, `stripCardTags` while streaming, the control-text strip, the notice quote, the developer's fold); the Stop hook's shape keeps such a tag whole and reaches back to its start; a start that never closes is hidden and sent back with its reason; `summary` keeps its line breaks. Phone twin open (reads one line). `tests/lib/card-tag-span.test.ts`, `tests/lib/card-tag-readers-guard.test.ts` (part 6), `tests/providers/stop-hook-last-lines.test.ts`, `tests/web/hidden-card-lines.test.ts`, `tests/e2e/card-over-lines.test.ts` |
| 11-30 | Not reported by him: a right card asking him to approve a design was refused several times in a row as "refers to content not on it", each time for another reason, and the decision did not reach him | two causes. The fast reads had moved to a direct API route; there a call of 1024 tokens or fewer to a model that thinks by default is told not to think (`model.ts`), and the judges were measured with thinking: the same prompt, model and cards read wrong far more often without it. And the way through for a wrong refusal counted refusals per wording, so a writer who reworded the card after each refusal, as the refusal said, never reached two | fixed: every fast read keeps the model's thinking on every route (`keepThinking`, `fast-model-call.ts`); a card's refusals count per card, whatever its words, and after two in a row it goes as written; the refusal says which refusal it is and that a page named by its path is on the card; the log row of a refusal carries what was missing. Guards: `tests/core/short-model-call-thinking-ratchet.test.ts` (every short model call is listed with what its answer is; a new one must say whether it judges), `tests/model/model-betas.test.ts`, `tests/core/fast-model-call-route.test.ts`, `tests/core/org/card-whole.test.ts` (seven rewordings at every door, the doors read from the source), `tests/e2e/card-whole.test.ts` |
| 11-30 | Not reported by him (a node's report through its lead): the thread check told a node three times that two of its cards were one subject and to merge them, and the merge refused the call both ways | the check picked its pairs with its own copy of one of the merge's rules (his own question) and none of the others: one card waited on his decision, so his words in the other could not join it (`threads_one_matter`), and a card holding a decision cannot go under one that does not | fixed: the check asks the merge itself (`mergeTakes` in `thread-audit-rules.ts`: `mergeThreads` run dry on the two cards); a pair the merge refuses both ways is never paired, read by the model or told, and a finding names the way the merge takes. Guard: `tests/core/org/thread-audit-merge-way-guard.test.ts` (every pair of card shapes, each switch on and off) |
| 11-30 | Not reported by him (a node's report, checked in the server log): a card asking him to approve a comment draft was refused as "sends him to another card for the choices" although its choices were on it, and the node got past the rule with an invisible character; earlier calls were given up by their caller at its time limit | the another-card rule read the draft the card quoted ("... already on the task"), counted a place alone as another card, and told a card that held its choices to put them on the card; the word rules ran after two model reads | fixed: `thread-summary-content.ts` reads a summary's own words (`unquoted`: quoted, fenced and quoted-line text is blanked), a place counts only beside a decision, a card with its own options (one or more) is refused only for a card it names, and the word rules and the thread's own refusals run before any model read (`threads-store.ts`); `tests/core/org/thread-elsewhere-quoted-guard.test.ts` fails when a new rule has no quoted sample |
| 11-30 | His follow-ups on one subject each opened a card; and a card a node merged mid-turn read working with nothing owed | the each-question rule told the node a question is its own thread until answered, and the note on his question offered no join; a merge in the turn under way counted his words of that turn as unanswered, and nothing turned the card back once their answer was read | the answering reply judges and joins ("His own messages" above); the merge keeps answered (`mergedState`, for every merge carrying its reply's turn) |
| 11-30 | Not reported by him: duplicate cards, and results he never saw on any card; one reply about another matter attached to an older, vague question in another thread | half the turn ends that wrote card lines had no Stop check of them, and the lines their end refused (a refused merge, a decision line lacking a field, a line for a closed or moved thread) were only logged, so the node believed them written and three results for closed threads sat nowhere; the answered check read every open question of his before the reply; a card line and the same turn's thread_update both wrote one thread | fixed: every refusal of a turn's end is told to the session once, on its row of the status question or on its next message, a closed thread's with how to go on (`reply-card-told.ts`); the answered check reads only questions of the reply's own turn; a card line yields to the same turn's thread_update. A node, or he, takes off an answer Walnut attached wrongly (`thread_update` `answer_off`; the message keeps a mark, so the answers job never puts the same reply back: `thread-answer-off.ts`) |
| 11-30 | A card waiting on the user could refer to questions that were not on it: they stood only in the thread's opener (what a trigger delivered), which the card does not show. A card must carry the whole description needed to answer it | the checks at the doors (`ask-clarity.ts`) find a card with too little background or one that only says its question again; a card whose background points at content elsewhere (the questions, a list, "the following", a page with no path) had enough words to pass | behind the experiment `threads_card_whole` (off: every door as before, no model call). The rule: what his card shows must be enough to answer from. `card-whole.ts` reads exactly what the card shows (title, question, summary, buttons with their lines; never the opener, the chat or other cards) with one call to the fast model through the thread check's own way to it (`thread-audit-call.ts`, read `whole`, capped at `WHOLE_CAP_MS`), its answer ending in one line, WHOLE or MISSING: <what>, read strictly. MISSING refuses the write, 409 `not_on_card`, naming what is missing and saying to write it into the summary, each item on its own line. No answer (no model, a timeout, a test run, background AI off) lets the card go as before, logged. Judged by meaning, never by words (the word refusal on thread creation was wrong about half the time); no word pre-step skips the call. Only WHOLE is kept by the card's signature; a read under way is shared by every caller of the same card; a MISSING is never kept, so the same card is read again, and refused twice unchanged it goes as written on its third hand-in (`card whole: let through after refusals`). Only a card's author is read (threads-store.ts `ThreadDoor`): a node's or a task's thread_create or thread_update and a card line of its reply; Walnut's own writes (a letter's update filed on its thread, a topic's thread, a step aside) never are. Doors: a thread handed to him or reworded while it waits (`threads-store.ts`, decided on a dry run outside the store lock; under the lock no model is asked), a task's Needs you set by a call (`report-set.ts`, before its lock), a decision letter (`user-kind-letter.ts`), a new Board choice (`choice-same-ask.ts` `notWholeNewChoice`). A decision card line at a turn's end is read once: the turn's end waits for the Stop check's write of that line (up to `STOP_WRITE_WAIT_MS`), a check it stopped waiting for writes nothing more, and a refusal that came after the Stop check gave up is named in the turn end's refused list (`reply-card.ts`). The thread check finds the cards already up (`thread-audit-whole.ts`, finding `offcard`, at most 4 calls a pass, each verdict kept by the card's signature in the node's record) and tells the node with the call that rewrites it. Not covered: a status line that rewords a card waiting on him (it writes under the store lock; the thread check finds it later), and the turn-end ask lines, which keep their own model read (`unclear-ask.ts`). Guards: `tests/core/org/ask-clarity-doors.test.ts` (every door that hands him a question reads its card by meaning; every caller of the store's doors is an author or Walnut's own; every writer of a needs card is listed), `tests/core/org/card-whole.test.ts`, `tests/e2e/card-whole.test.ts` |
| 11-30 | Two cards on one matter keep appearing; the cure must cover the whole class, not one pair at a time | every cure ran after the second card was made: the node was told and had to merge, the node's merge of a thread his question opened was refused until answered, and Walnut's own merge asked a second model read that often said keep on pairs of one matter. Many second cards are opened by the node while a card on the matter is open | open, behind `threads_card_check` and `threads_merge_lossless` (both off, their own switches): a card a node makes is checked against its matter's open cards as it is made, a decision is asked on its matter's card, and Walnut's merge that loses nothing needs no second read (above). A question the user asks is not covered: what joins a follow-up is not settled |
| 11-30 | With `threads_auto_merge` on, a card with a result he had not reacted to went under a card that was waiting, and left his Threads until that card's node wrote again | a merge keeps the kept card's state, and the mergeable rule looked at each card alone (open, not asking, not his open question), never at which of the two he sees | Fixed: Walnut's own merge never moves a card he sees under one out of his sight (`thread-audit-merge.ts` `sightRefusal`, reason `seen_into_unseen`); the pair is told to the node, with why. A node's own merge is still the node's to word. Tests: `tests/core/org/thread-audit-merge.test.ts`, `tests/e2e/thread-dup-merge.test.ts` |
| 11-30 | In a 1280 x 800 window, at the top of the CEO's chat, a decision of a task below with a long summary showed its question and its choices and none of the summary, so the choice still could not be read alone there | the summary of a card that asks lives in its ask card (`.ask-card-detail`), which was not one of the words that give way (`SessionActionStrip.tsx` WORDS, `top-thread.css`): the card kept its whole height (its summary capped at 35% of the room), ran past the top by a few pixels, and the next level that fits (lean) hides the summary altogether; the 11-20 rule (the text he must read is never the part that folds to nothing) covered only a node's own card | Fixed: the ask card may shrink and its summary gives way like a card's own words, down to its floor of lines (three, then two), scrolling inside itself, with "Show all" for the rest. Guard: `tests/e2e/browser/threads-pop-up.spec.ts` (the short-window test, at 1280 x 800) |
| 11-29 | Not in these words: Done cards that told him nothing new (one said the work was handed on, one only acknowledged, one said it was covered by another card) | a card line marked the thread answered with a summary that held no result; the words rule that refuses such summaries at write time caught none of them | fixed behind `threads_done_has_result` (off by default): a small model reads each answered or done line's summary once at the Stop hook's check, and a line that holds nothing for him goes back to the node once, in the same turn; the node's next line is written as given. Not covered: lines with no summary, and `thread_update`. Tests: `tests/e2e/done-has-result.test.ts` |
| 11-29 | A thread he saw merged into another was simply gone from his list: nothing said where it went or why | a merge removed the merged thread from the node's file; only the thread it went into knew its id (`was`) | fixed: the merged thread stays as a closed record that names the thread it went into, who merged it and when, shown as one quiet line with a link to that thread; `thread_get` and `thread_list` answer an old id with the same words, a merge across the tree reads the same, and every closed row says its reason in plain words. Guards: `tests/core/org/thread-merged-record.test.ts` (back and forth with the newest release), `tests/e2e/thread-merged-record.test.ts`, `tests/e2e/browser/thread-merged-row.spec.ts` |
| 11-29 | Not in these words: a matter still being worked on showed in his Done (a card line had put it in Waiting; seconds later it read answered) | the node's card line said waiting for a thread it had handed to a task; the answered check then read the same reply, found it explained what he had asked, and marked the thread answered. Its header said the node's lines win; they won only where a line had moved the thread to answered or needs | fixed: every writer of a node's own lines notes the threads they spoke for (`lines-spoken.ts`, from `applyThreadLines` and `applyReplyCards`), and the answered check leaves such a thread alone for any reply no newer than the line, at its list and at its write. Guards: `tests/core/org/thread-answered-check-guard.test.ts` (every writer notes its lines; the check reads the record at both places), `tests/core/org/thread-answered-check.test.ts`, `tests/e2e/thread-answered-check.test.ts` (a waiting line and the reply that explains it) |
| 11-29 | A thread whose reply said it was being merged into another still stood as its own Done card | the reply answered his question and ended with a merge line; the Stop hook's check tried the merge and the threads refused it `own_question`, since the thread still read new or working (its state moves only when a line is written), so the line went back to the session, which then wrote it answered: a Done card of its own (two of two merges of one session that day) | fixed: a question with an answer kept under it, or whose session's reply carries the merge, is answered for this rule whatever its state says (once `thread-question.ts` `questionAnswered`), at the Stop hook's check, at the turn's end and for the node's `merge_into`; the target then reads answered (`mergedState`). A merge line may also say `state="answered"`. A question with no answer under it and no reply of its session keeps the refusal. Guards: `tests/core/org/thread-each-question.test.ts`, `tests/lib/card-tag.test.ts`. The refusal itself went on 2026-12-19 with `threads_each_question`, and `questionAnswered` with it; `mergedState` stays for every merge. |
| 11-29 | One click on a card could reach the task several times: its session got the words once, then again at later turn ends, each read as another click | the task's session runs on another host, so the leader handed his reply's queue row to that host with its after-turn hold, where it waited for the end of a long turn. The reply sweep looked only in this server's queue and settled lines, so it read the row as lost and sent the reply again under a new row id three times (after two restarts, when its in-memory map was empty, and once the claim passed 10 minutes); each resend kept only the newest id, so the task's own read in Threads took back only the newest row. The delivery ledger held `queued`, then `parked` for that row all along | fixed: before a claimed reply goes back to pending the sweep asks where its row is (`thread-reply-rows.ts` `placeOfRow`, the ledger read once a sweep and only from the day of the oldest such claim): `written`/`read` is delivered, `queued`/`parked` on the owner's current session whose queue another host holds keeps the claim across restarts (a day on, the host is asked where the row is, read only through `queuedRowOf`: `went` is delivered, `none` is sent again, no answer keeps it), the same on a session that is no longer the owner's (a move, a new session, a fork) is taken back on that old session's host and sent to the current one, a trail's session is its last step's, `cancelled` (a Stop) is dropped as the live event does, and only `removed`/`failed`/`dropped` or no trail sends it again, after every row it went under is taken back here and on the host (a host that cannot be asked keeps the claim for the next sweep). A reply sent again keeps the ids it went under (`delivery.earlierRows`, optional), so a delivered event, a Stop or the task's read of any of them settles it and takes back a newer row. One sweep runs at a time, and it parses only the ledger lines appended since its last read (`delivery-ledger-tail.ts`). Open: a `cancelled` that was no person's Stop (an engine switch, a lane drain, an agent's interrupt) is dropped too, since neither the live event nor the ledger line says who cancelled. Guards: `tests/core/org/thread-reply-rows.test.ts` (every branch), `tests/e2e/thread-reply-host-row.test.ts` (the report on a real server), `tests/core/sessions/queue-row-gone-guard.test.ts` (every reader of "no row here" says how it treats a row handed to a host) | fixed |
| 11-29 | In a 1280 x 800 window, at the top of the CEO's chat, decisions of tasks below could show their buttons and a reply box and no question | a short room keeps a card's title line, its choices and its box (lean, `SessionActionStrip.tsx` ROOM_LEVELS), and a card of a task below (`PoppedThreadCard.tsx`) has no title of its own: its question was hidden with its summary, and the bar offered "Show all" only for words cut off, never for words hidden whole | Fixed: in a short room such a card keeps its question on one line above its choices (`top-thread.css`), and the bar offers "Show all" whenever the card holds words it does not show (`TopThread.tsx` useClippedWords). Guard: `tests/e2e/browser/threads-pop-up.spec.ts` (the short window case) |
| 11-29 | One turn could show a thread_update block (closing a thread) and, under it, a card line for another thread: two ways to write a thread where the line alone should do | the card line could not close a thread on his words: `state="done"` closes only an answered thread he reacted to, so the rule sessions read told them to call `thread_update` with `close` and `user_words` for a close he asked for (and `merge_into` with `user_words` for a combine he asked for) | fixed: a line carries his words (`words="..."`, `lib/card-tag.ts`). With `state="done"` it is the close `thread_update` makes with `user_words` (`reply-card-decision.ts` `applyCloseCard`, written at the turn's check like a decision line, the store's refusal sent back once in the line's own attribute); with `merge` it is his ask to combine. The rule text names the line for both and keeps `thread_update` only for a split or a move. Server test: `tests/e2e/reply-card-line.test.ts` (words he never wrote close nothing) |
| 11-29 | A Needs you card could show its question twice and nothing else: no context, or lettered choices (buttons "do A", "B: ...", "C: ...") with no word on what each one is or where the design is | a decision line of a reply (`<walnut-card state="needs" ask=...>`) with no `summary` wrote its question as the thread's summary (`reply-card-decision.ts` `needsPatch`: `reply: c.summary ?? ask`), over the full summary a `thread_update` or `thread_create` of the same turn had given. The checks at the doors weighed all text together, so a title, an ask and the ask again passed as enough; nothing looked at lettered choices; the rule sessions read named no summary for a decision line | fixed for every door a card that asks him comes through. The line: a decision line with no summary leaves the summary of a thread that already waits on him as it stands (on any other thread it carries none: an earlier result never stands under the new question), and choices it names again, the pick still first, keep the line each has. The checks (`ask-card-context.ts`, through `ask-clarity.ts` `askClarityRefusal`): a card is refused when what he reads under its question only says the question again or is a few words (`showsOnlyItsQuestion`; a clause of its own, a link or a question that carries its reason in one long sentence passes), when a choice is named by a letter or number nothing on the card explains (`unexplainedOption`), and when lettered designs of something on screen come with no design page; one refusal names all three. A thread's doors pass the card as he reads it (`threads-model.ts` `threadCardShown`: handed to him, reworded while it waits, opened by a node); a task's ask held on a thread brings what stands under it on the task's own card (`thread-report-ask.ts` `withHeldAsk`); a Board choice with bare letters is refused; the thread check finds a card already up whose summary only says its question (`thread-audit-rules.ts` `thinFinding`), so its node rewrites it. The decision line's rule names its summary (about 70 characters on every prompt of a node that keeps Threads by the line). Replayed on a copy of his threads: of 11 cards waiting on him, 1 more showed only its question (its task was told), 10 pass. Not covered: whether a card with some background has enough to decide on (the turn-end door's model read does not run for threads). Guards: `tests/core/org/ask-clarity-doors.test.ts` (every thread door passes the card's parts; no writer makes a summary out of a question), `tests/core/org/ask-card-context.test.ts` (each door refuses the cards as they were), `tests/core/org/reply-card.test.ts` |
| 11-29 | A task's card line that named a thread its lead had moved to it and merged into its own thread earlier was refused as naming no thread of the task (its line for the thread it joined, in the same reply, was written) | the merge was made before a merge kept the id (11-27), so nothing on the thread it joined named it; the only record was the pointer on the lead's side (`movedTo.merged`). Threads merged since then have their ids | fixed: once after every start the pointers are read and each missing id is written onto the thread it joined (`thread-merged-ids.ts` `keepOldMergedIds`, `threads-model.ts` `keepMergedIds`: only `was` changes, nothing he sees moves). No other field moves, and a second pass writes nothing. Not covered: a merge inside one task before 11-27 left no pointer and cannot be found. Guards: `tests/core/org/thread-id-now-guard.test.ts` (the one writer of the pointer runs after the merge that keeps the id; the pass runs at every start), `tests/core/org/thread-merged-ids.test.ts`, `tests/e2e/thread-tree-merge.test.ts` |
| 12-28 | A lead's card could list many tasks of other work, and not the one doing the work | Three ways put a task on a card (named, the one card waiting, his words quoted) and none took one off or showed the list to anyone; at 12 a new one was dropped unsaid | only the keeper's own word lists a task; each hand-off shows the keeper the whole list; a full card lets the new one on and says which gave way |
| 11-28 | A card that said a message was handed to a team showed no summary and no link to open | The summary half was fixed on 11-23 (a summary that only points elsewhere is refused). The link half stayed a rule in the prompt only (name `thread` when you hand an ask on): a send a node made while answering the user could name no thread, so the card of that message listed no task to open | fixed then by a guess (one waiting thread listed the task by itself), which filled a card with other work and was taken out on 12-28 (row above): the sender is told the waiting threads (`thread-handoff-run.ts` `sayAwaiting`, `thread-handoff.ts` `awaitingThreads`). Only one waiting thread is listed by itself, and never an Org node; with several threads waiting, a node, or a task in another lead's team, the outcome names the threads and the call. Not covered: a note that asks for no reply, and work handed on after the node already answered him (nothing of his waits then); the node may ignore the outcome's line; the call that takes a listed task off replaces the list, so a task added meanwhile goes with it; a summary that says a result is ready with no path or link is still only the prompt's proof rule (1 of 354 open summaries when measured) |
| 11-29 | Two rules refused a new thread at its creation by matching words: the rule "it names a task below that has open threads" was often wrong, and the title-word rule was sometimes wrong while it missed most repeats | refusing at the door by words is wrong too often and keeps growing special cases; the node itself did not know which threads it held, so it could not judge a new subject | fixed: thread_create is never refused for resembling another thread (`thread-same-subject.ts` keeps only the status line's and the handed decision's checks); its answer lists the node's other open threads (`threads-held.ts` `createdAnswer`); the node hears what it holds at session start, after a compaction, every 10 messages and when someone else changed the set (hint `threads-held`); new threads gather and the thread check runs at 5 or 30 minutes, and a note of repeats goes into the node's session at most once in 30 minutes, an unasked decision always, a riding note lost to a restart told again (`thread-audit-buffer.ts`, `thread-audit-tell.ts`). Guards: `tests/core/org/thread-create-no-word-refusal-guard.test.ts`, `tests/core/org/threads-held.test.ts`, `tests/core/org/thread-audit-buffer.test.ts`, `tests/e2e/thread-same-subject.test.ts`. Not verified on his data yet: how often the hint's change trigger fires on a busy tree |
| 11-29 | Two cards on one matter on one node could stay unmerged, and nothing showed which pairs the check judged the same, or what came of them | the check nominated a pair only by title words, one card naming the other or one linked task, and the two titles said one thing in other words; a pair judged the same was told to the node once, and could then stay unmerged; nothing showed him the judgments | fixed: pairs are also nominated by meaning (`thread-audit-meaning.ts`); with `threads_auto_merge` on, a pair a second read calls mergeable is merged by Walnut (`thread-audit-merge.ts`); every judged pair and its outcome is on record with its reasons (`thread-dup-record.ts`, `GET /api/v1/tasks/:id/threads/duplicates`, op `thread_audit` `duplicates`). Guards: `tests/core/org/thread-dup-words-guard.test.ts` (every source, outcome and reason has words in one table), `tests/core/org/thread-answered-check-guard.test.ts` (a merging judge merges only on two reads behind its switch), `tests/e2e/thread-dup-merge.test.ts`. Not verified on his data yet: how often the proposal nominates a pair the judge then calls different. He reads the record at the end of a node's Threads ("Duplicate checks", experiment `threads_dup_record`, `ThreadDupRecord.tsx`; guard `tests/e2e/browser/thread-dup-record.spec.ts`) |
| 11-27 | When several messages on one matter come in a row and one reply answers two of them, neither of the two had a card in Threads until the thread check reached the node and the node merged them | each question opens its own thread, and the node's card lines marked both answered with no summary; a reply under two threads counts as news on neither (`sharedAnswers`), and only the answered check merged threads one reply answered; the thread check read a node once in 6 hours. This state is rare | fixed: cards with no summary that say one reply are one thread in the write that leaves them so, in either order of the lines and the answers, and at the thread check for any other write (`thread-one-reply.ts` `mergeOneReply`, `threads-store.ts` `joinOneReplyCards`; log `org threads: one reply, one card`); a node whose threads changed is read by the thread check 90 seconds later when it holds two or more cards he can see (`thread-audit.ts` `auditSoon`). Replayed on that file: the two become one thread in the answers' write and two cards are listed, the pair the check then judges. Removed on 2026-12-19 with each question's own thread: only the agent files his messages, so two questions one reply answers are the session's to join |
| 11-27 | With `threads_reply_tag` on, a task's card could stop moving: the task wrote the id of a thread that had been handed to it and merged into its own thread there, and each such card line, a decision line included, was refused as naming no thread of the task | the merge removes the merged thread's id and nothing kept it; the notice to the task said "Thread <that id> ... is yours now"; 15 `no_thread` answers to `thread_get` and `thread_update` in four days show ops holding such ids too | fixed: a thread keeps the ids merged into it (`was`, newest first, at most 20) and `threadIdNow` reads an id through it at every way in: a reply's card lines (`cardsNow`, both readers), the status question's lines and marks, the thread routes (`threadNowOf`, `merge_into` included), a merge across the tree, a hand-off that names a thread, and his words filed with a thread id. Lines stay one per thread (`linesNow`): where two name one thread now, a decision stays before a state line, then the line that wrote the thread's own id, and the one left out is named in the log. A merge of two names of one thread answers `same_thread` with the id to write. The notice after a merge across the tree names the thread it is under (`tellMergedIn`). Merges made before this have no record (the affected task was told its thread's id by a note). Not covered: his answer to a decision letter or a Board choice sent from a card that still holds a merged thread's id. Guard: `tests/core/org/thread-id-now-guard.test.ts` lists every way in from the source |
| 11-26 | Not seen by him yet (the thread monitor's [churn]): one status answer of a task rewrote all 6 answered cards it was asked about, the same results in fewer words; the cards lost their detail and two the links of their result | the rule that an answered card that still holds takes no line is words in the question (5 of those 6 cards were quoted under it); nothing on the server held an answer that ignored it | fixed: one status answer puts new words on at most 3 answered cards that still hold, and more at once writes none of those words (`sessions/status-thread-card.ts` `withoutRestated`, `CARDS_RESTATED_MAX`; his reply's own card lines are never held back; the log says `an answer that said its cards again`). Measured on the saved versions of every node's threads, 2,049 status answers since the 11-23 fix: 239 put new words on one held card, 26 on two, 3 on three (the ones read were results that had moved on), 1 on six. Replayed on that node's threads as they were: the 5 held cards keep their words, the one whose summary was owed is written. A restatement of one to three cards cannot be told from a result that moved on, so it stays with the rule in the question, and the monitor keeps counting. Guards: `tests/core/sessions/status-thread-card.test.ts` (the limit; every path that writes status lines on cards listed with its kind), `tests/e2e/status-question-threads.test.ts` |
| 11-26 | Not seen by him yet (the first day of the thread check and the answered check in real use, read from the log): the answered check marked one thread in a day, a three-day-old question, with a reply about another matter; and a lead with 125 candidate pairs had only 10 read per pass of the thread check | one fast-model call read up to 12 waiting questions beside a reply and its word alone wrote the card; the thread check read one list of 10 pairs per node and pass | fixed: a question the list call names is read a second time alone beside the reply, and only a YES that quotes the reply marks it (`thread-answered-check.ts` `confirmNamed`, `readConfirm`; measured above); the thread check reads up to 3 lists a pass (`PASS_CALLS`). Guards: `tests/core/org/thread-answered-check-guard.test.ts` (the write only after the second read; every fast-model judge under `src` listed with what its word can do), `tests/e2e/thread-audit.test.ts` |
| 11-26 | Not seen by him (a usage watch on `thread_update` ended Failed on a new error code, a thrown error): four calls in a day, from two sessions, passed `merge_into` together with another field (`user_words` three times, `reply` once) and read `internal`, the server's own fault, with the two calls that go through in its words | the op's own check refused them with a bare `Error`, which no client can tell from a crash; 47 more refusals in the op handlers were written the same way | fixed: a handler refuses under a code (`badInput`, `OwnRefusalError` in `src/ops/own-refusal.ts`), counted as a bad argument or a refusal, never as an error; `user_words` already ride a merge; ratchet in `tests/unit/ops/own-refusal-codes.test.ts` lists the few bare errors left (answers of Walnut's own that came back broken) and fails on a new one. The route's own check of the same merge answers the same code (`bad_input`), and a refusal thrown through any route with its own status and code is answered by them, never as a 500 (`src/lib/coded-refusal.ts`; 11-26, a task update a sync plugin's content rule refused read `internal`) |
| 11-26 | Not seen by him (the first two hours of `threads_reply_tag` in real use): 6 of 17 replies with a card line named no thread (`thread="none"`, a placeholder, a made-up id), from three sessions; no card was wrong, the status question kept them | those turns were started by a notice, a trigger or another task, where no note gives the session a thread id, and the rule did not say a line needs one; each such line was sent back as unreadable, which the session had no id to fix | fixed: a state line with no thread id is read as naming no thread (`unnamed`), holds no turn (`CARD_STOP_NO_HOLD`) and is logged apart; the rule says no id means no line; a decision line with no id is still sent back. Guards: `tests/lib/card-tag.test.ts`, `tests/e2e/reply-card-stop.test.ts`, `tests/core/org/stop-checks-guard.test.ts` |
| 11-26 | A message that only asks to close a thread closed it, and the message stayed as a Done card of its own waiting for an Acknowledge | the message was filed right after another one, then taken out as a subject of its own; the close moved nothing | fixed: the message that holds the words a close or a merge quotes moves under that thread (`carryHisWords`); guard in `tests/core/org/thread-close-words.test.ts` |
| 11-26 | Not seen by him (the same trial, 2 runs): every answered card read Needs you with the session's standing "send me the next one" on it | a task's ask with no thread named went on the thread of his newest message, even when the ask was older than that message | fixed: only what he wrote before the decision began counts for its place, so a thread he opened after it takes it only by name (`askThreadFor` in `thread-report-ask.ts`, the ask's `since`); guard in `tests/core/org/thread-report-ask.test.ts` |
| 11-26 | Not seen by him (the same trial, `threads_reply_tag` on, 2 runs of 3): a background job had two threads | the reply's card line kept the job's thread, the status question left that thread out and offered a new subject "none of these threads covers" | fixed: the question names the threads the reply already keeps (`spokenPart`); guard in `tests/core/sessions/status-thread-carded.test.ts` |
| 11-26 | Not seen by him (the same trial, `threads_reply_tag` on): a thread stayed Needs you after he answered it in the chat | his typed answer was filed on another thread; the session's `done` line for the waiting thread was skipped with no word | fixed: an answered or done line on a thread that waits on him is sent back once with the call that settles it, and logged as refused at the turn's end (`reply-card-stop.ts` `waits`, `reply-part.ts` `endsMatter`) |
| 11-26 | Not seen by him (review): a card answer whose ask holds a quote then a colon opened a second card, and part of the ask rode his words into a letter's answer | the frame `Answer to "<ask>": <words>` was cut at its first `": ` | fixed: every reading is tried (`cardAnswerReadings`, `cardAnswerFit`); class table in `tests/core/org/card-answer-thread.test.ts`, one case on a real server in `tests/e2e/letter-thread-follow-up.test.ts` |
| 11-26 | Not seen by him (review): one reply answered two unrelated questions, and the one card it left was titled by the first alone | the merge kept the oldest thread's title | fixed: the kept thread is titled by every question it holds (`titledForAll` in `thread-answered-check.ts`) |
| 11-26 | Not seen by him (review): after a lost receipt, tapping the same option again sends the answer a second time (the second is filed under the same thread, no second card; the session reads it twice) | a tap from a card has no box key, so the send hook's "same words wait to go out" check (`sameWaitingSend`) never applies and the second tap gets a new user line | open, low: the web's send hook already resends a lost send by itself under the same user line; only a manual second tap doubles it. Owner: the Threads task |
| 11-26 | With `threads_reply_tag` on, a message that only thanks for an earlier answer ended as a card of its own to acknowledge | it was filed by timing under his newest thread, judged another subject and taken out; the thread it thanked for closed without it, so nothing could take it back | fixed: a message that asks nothing and is judged another subject is read beside his other open threads first (one more fast-model call), and goes under the one it is about, as a join by timing does (the card keeps its state, the message its mark until the node has checked it); NONE, a question, or a run of joined messages is split out as before (`judgeRemark`, `moveRemark` in `thread-join-check.ts`). Removed on 2026-12-19 with the join by timing: `thread-join-check.ts` keeps only the split (`tests/core/org/thread-join-check.test.ts`) |
| 11-26 | After a message that thanks for one answer only, the node also marked another answered thread as seen, and it closed | a reaction is judged by the node from his words since each answer (`reactedSince` is per node, by design: a remark seldom sits in the thread it is about); the node read a general thanks as covering both answers, also with the remark under the thread it names | fixed behind `threads_seen_check`: the node's claim is read against his words by a small model, and a claim his words are not about is refused where the known mark and the close are checked, a close that quotes a thanks from another answer included (the section above). Guards: `tests/core/org/thread-seen-check.test.ts`, `tests/core/org/thread-seen-claims-guard.test.ts`, `tests/e2e/thread-seen-check.test.ts` |
| 11-26 | A follow-up question on a subject with an earlier question got a card of its own beside the first one, and stayed there once answered | a node is told to merge a question, once answered, with a thread on the same matter; nothing asks it at that moment (the question thread is titled and answered in one line, and the status question offers a merge only for an untitled thread), and no node did | open, next: Walnut checks an answered question against his other answered threads and merges the same matter. Owner: the Threads task |
| 11-25 | Two cards for one matter on a task, and the old one stayed after he answered | the task asked one decision three ways (its report's ask, a decision letter, the letter's thread); his tap on the report's ask reached the chat as a card answer naming no thread, the quoted ask's question mark read as his own question (`threads_each_question`), so it opened a thread no merge could take, and nothing told the letter it was answered | fixed: a card answer is never his question, is filed under the thread that asked, and answers the decision letter that thread holds (`card-answer-thread.ts`; see threads_each_question) |
| 11-26 | Two cards on one subject from one node (the 7-day monitor's duplicate check) | two questions on one subject sent further apart than the join window each opened a thread and were each answered on their own card, and under the first each-question rule a question thread could never merge, answered or not | fixed by the rule's second version (an answered question merges with a thread on the same matter; `thread-question.ts` `ownQuestionRefusal`) and reported by `threads_audit` with the merge call; no code change of its own. The refusal went on 2026-12-19 with `threads_each_question`. |
| 11-26 | An ask he had answered came back on his card, options and all | a session wrote its ask itself (`task_report_set`, `ask_by_self`); he answered; the session replied and its turn end said "needs you" only for him to read the reply, with no ask and no decision named, and the rule that keeps a session's own ask over its turn-end reports (`sessions/own-ask-write.ts`) copied the answered ask back | fixed: once he wrote after the ask was first shown (`ask_since`), it is kept only when the turn end asks something in words; and a needs report with no ask no longer names the decision it asked before in the next turn's status question (`ask-decision.ts` `askDecisionQuestion`; `tests/core/own-ask-survives-turn-end.test.ts`) |
| 11-25 | The Threads list still moved at its end: the user's own card at the end of the list going to another group moved every card above it by 380px; with the pointer between cards at the end, a card above leaving or its line fading moved his card 38px; in WebKit, a card he typed in going to another group moved the place 193px; away from the list, the card at the top of the view going to another group moved the view by its line | at the end of the range the list got shorter below the place he read and no scroll could hold it; a commit read the still pointer again and took the card above his, which the next line then pushed; WebKit's pull at the end was looked for on the owner's commit only, while the ResizeObserver or the blur of the removed box saw that commit first; away, a row gone from the top of the view was let go with no correction | fixed: a Threads box keeps room at its bottom for the place he reads (padding, only in a box with `reading`), which only shrinks as his own scroll leaves it or the list grows below, so giving it back never moves what he sees and his scroll reaches the list's own end (`roomBelow` in `web/src/hooks/scroll-anchor.ts`, `useScrollAnchor.ts`); the row he reads stays held until he moves, scrolls or leaves, and when his card leaves while he types in it, its neighbour keeps standing in after the focus follows the card to its new group (holding the card there let its move line scroll the list 38px); the pull is put back on a child's resize and the owner's repick too, from the mark, and a scroll the hook did not write that is the engine's clamp to a new, lower end with nothing he did since is put back the same way (`endClamp`: in WebKit the line of his card fading at the end moved the card above it 38px); away, a row gone from the top of the view is held by the card after it. The matrix judges his own card leaving while he types or is away, starts each cell from the list's true end, and a proof test checks the end of the list (his card leaving, then its line fading, then his wheel) (`tests/e2e/browser/threads-hold-matrix.spec.ts`, `tests/web/threads-hold.test.ts`). Recorded, not judged: away near the very top, his card leaving with less scrolled above it than it took (the list starts at its top, as away at the very top) |
| 11-25 | A question he asked in a node's chat had no thread of its own | it opened its own, and the node's status answer merged it into the thread of his earlier question on the same subject: the prompt said several asks about one thing are one thread, and the status question offered the merge | fixed behind `threads_each_question`: each question he asks is its own thread (see above). That switch was removed on 2026-12-19 with its off behaviour kept: only the agent he talks to files his messages |
| 11-25 | While he read the Threads list, a card that changed group still pushed what he saw (a review of the hold, item a: 186px in Chromium, 183px in WebKit, the pointer on a group's head at the top) | the card that moved was the one under his pointer (the matrix had picked its point before a move line from its last cell faded, so the pointer came to rest on that card), and a held card drawn again in another group was let go with no correction, so every card he saw moved by its new height: the same as a Needs you card he answers going to Done. Also, a press with no release (a ctrl-click's menu, a native drag) left the pointer counted as down, and a letter typed in a Follow up box counted as his scroll: either way WebKit's pull at the end of the list stayed in (376px) | fixed: when the card he reads leaves its place, the card drawn right before it (else right after it) holds the place until he moves or scrolls, so nothing above the pointer moves and the rest closes up under its line (`heldPlace` in `web/src/hooks/scroll-anchor.ts`, `useScrollAnchor.ts`); a move with no button, a wheel or a key lets a press go, and a letter typed in a text field is no scroll (`stepScrollInput`). The matrix waits for the last cell's lines and cleanups before it picks a point, refuses a pointer that rests on a card in a cell about the space between them, and has a column for his own card changing group (`tests/e2e/browser/threads-hold-matrix.spec.ts`, its columns now in `threads-hold-changes.ts`; `tests/web/threads-hold.test.ts`). Open: at the end of the list, his own card leaving below the rest still moves the cards above it (no scroll is left; it would need room at the bottom) |
| 12-09 | A card opened by id far down a Threads list (a search hit) was aligned, then the list went back to its start and slid down for about 49 s, the focus mark gone long before the card came back | the scroll keeper still held the row under his resting pointer from before the focus and read the focus's jump as a move to put back and glide: a stand-in's glide counted every scroll since its mark as owed, and at the end of the list an upward jump read as the engine's pull; a glide had no upper bound | fixed: a scroll done for him (a focus by id, a group he opens, a card he sent, a conversation opened at his message) goes through `jumpTo` (`web/src/hooks/scroll-jump.ts`), which tells every keeper above first (`SCROLL_JUMP_EVENT`): it lets go of the row it held and of any glide, and holds what the jump brought into view as the row being read until he moves the pointer, scrolls, presses or types (`stepJump`, `jumpEndsAt` in `web/src/hooks/scroll-anchor.ts`); a stand-in's glide owes only what the scroll could not hold, never a scroll of his; and no glide plays longer than `GLIDE_MAX_MS` (900 px at the glide's speed, about 1.2 s): a correction of the rows' place past `GLIDE_MAX_PX` (the keeper's room glide) takes its place at once, and the rows below a card that leaves glide faster (a jump would draw them over its copy) (`close-motion.ts`). A review then made his input that ends the hold one rule (`stepJump`), asked by the keeper and by the focus that aligns the card again while the pane settles (`untilHisInput`), so a resize after he moved onto another card never puts the hold back on the card he left; the card held is found again under its key when it is drawn again; a jump gives up the room kept for the old hold; and a jump that scrolls nothing (already in view) tells no one. Guards: `tests/web/scroll-jump-guard.test.ts` (every scroll write of the Threads list's code and the helpers it reaches at any depth, a `focus()` without `preventScroll` too, goes through `jumpTo` or is listed with why), `tests/web/scroll-jump-hold.test.ts`, `tests/web/glide-cap.test.ts`, `tests/e2e/browser/thread-focus-over-hold.spec.ts` |
| 11-25 | Replies of sessions with Threads on ended with one line per open thread, often under a heading or inside a tag the session made up | the Threads rule said each turn ends with a line for each thread, and a Claude Code session never sees Walnut's status question in its own chat, so it wrote the lines into its reply | fixed at the source: every text that asks for those lines says they go in Walnut's status question after the turn, in the reply only if he asks (`tests/core/sessions/status-threads-kept.test.ts`). Until 12-30 every screen also hid a reply's trailing block of such lines, told from an answer or an ask by its words, its sentence count and its lead-in; no such rule is complete in any language, and each miss hid words written to him. Now only what is in a defined format is hidden (`src/lib/internal-lines.ts` `stripInternalLines`, the phone's `InternalLines.swift`; both run `tests/fixtures/internal-lines/cases.json`): card lines, tag lines of Walnut's, the status report's FOR_USER_ lines and old version tags. A line naming a thread shows as written, whatever it says |
| 11-25 | thread_split takes a title for the new thread. A node that sent a title with its split was refused `bad_args`, and the split's answer then asked for a second call to give the thread a title | the op took no title | fixed: `title` is written on the thread the split made, in the same call, with thread_update's own write (the split route is unchanged); with merge_into, or on a thread Walnut split out before that has a title already, it is not applied and the answer names it in `not_applied` (`src/ops/org-threads.ts` titleSplitThread; `tests/mcp/org-answers.test.ts`, `tests/e2e/thread-split-route.test.ts`) |
| 11-25 | Two cards about two things on one screen were read as one repeat (the thread monitor's [dup]): one said a row of a list looks bad, the other that other rows' names there are too long | both titles opened with the list's name, three shared words in a title of six, which is all the title check asks for; what each went on to say was not looked at | fixed: two titles that share only the words both open with, each going on for at least as long with words the other has none of, are two matters (`sharesOnlyOpening` in `thread-same-subject.ts`; the refusal still names such a card as a candidate, it is no clear repeat). Still a repeat: a title that only adds to the other, one word of its own after the opening, a word shared after a word of its own, and two that share the larger part and differ in where the matter stands. The length test is needed: without it the rule can lose a true repeat. Guard `tests/core/org/thread-same-subject.test.ts` |
| 11-25 | Two cards on two matters were read as one repeat (the thread monitor's [dup]): each title named its own subject before a colon and both ended in the same state (for example "labels printed for the library shelf") | the title check counted every shared word alike, so a shared state, person or area outweighed two subjects that shared no word; the same check decides where a status line's new subject goes, so such a line could land on the other card | fixed: a subject named before a colon that the other title does not hold is another matter (`thread-same-subject.ts`). A pair of two matters with no word-free head is still matched. Guard `tests/core/org/thread-same-subject.test.ts` |
| 11-25 | One question typed as two messages in a row can leave several Done cards on one matter, each with the same answer; the node's merge was refused and took no `user_words` | `threads_each_question` refused every merge of a thread his question opened, answered or not, and whatever he said | fixed: `thread-question.ts` `ownQuestionRefusal` refuses only a question still waiting for its answer, and `merge_into` takes his `user_words`. The refusal went on 2026-12-19 with `threads_each_question` |
| 11-25 | One decision showed as two cards, a task's and its lead's, both waiting on him. The task had written its card with `supersedes` naming the lead's card, and the answer listed `supersedes` among what changed | `supersedes` was applied only to the writer's own asks in the file it wrote; any other id was dropped without a word, while the same-subject gate already let the write through for a card named there. The lead's own way out, `ask_owner`, answered that the task "asks the user nothing" because its ask was on a thread, not in its status | fixed: every id `supersedes` names is acted on or refused, never dropped (`thread-supersede.ts` `namedElsewhere`, `namedVerdict`, `setAsideNamed`). A thread on the Threads around the writer (the file it writes, its own, the open tasks above, below and beside it) that waits on him is taken off there when it is the writer's: on its own Threads, on a node below it, opened by it, pointed at it, or naming it and no other task. It closes, its question marked with the card that asks it now and its buttons gone (while a message on it is still his it stays open instead; since 2026-12-25 no word on it is written over). One that asks him nothing now is left (a retry). Refused by name, with nothing written: another task's card, one that names other tasks too, an id that names nothing within reach, a letter that is not the writer's, and (a review found the first version hid them) any card with something of his on it: a word of his unanswered, a reply on its way, a decision letter, a Board choice, a task's own question shown through it whatever state it stores (`thread-ended.ts` `heldWhy`, judged again inside the lock). A card he watches or snoozed is not refused: it steps aside open and stays in his Watching (the card that showed the bug was one he watched). `supersedes` goes only with a thread that waits on him: on a result or a write that asks nothing it is refused, where it used to pass the same-subject check and do nothing. It holds on a later write of a card already in needs too. `ask_owner` naming a task that asks on a thread of its own now says so and names the way on. Guards `tests/core/org/thread-replaced.test.ts` (every state in every place has one of three outcomes; every reason `heldWhy` knows is refused), `tests/e2e/thread-one-matter.test.ts` (two nodes on a real server) |
| 11-24 | A message can go into an unrelated thread only for coming within three minutes of the last one (a message about shelf labels in the thread about the seed list); a message must be filed by subject, not by timing alone, or open a new thread when unsure | the join was by timing alone, and the node's turn-end check kept it unless it wrote a split line | fixed: a message joined by timing is checked for its subject when it is filed, one call to the fast model on the thread's title and his last words there; NEW or UNSURE takes it out into a thread of its own (untitled, and its source listed beside it at the turn end to merge back), SAME or no answer keeps the join for the node's check. (`thread-join-check.ts`; `tests/core/org/thread-join-check.test.ts`) The join by timing went on 2026-12-19, and this check with it. |
| 11-24 | thread_split refused `no_message` right after the subject check took the same message out (the node acted on the filing hint "thread_split it out") | the check and the node both split the one message; the second found it gone | fixed: a split of a message already alone at the head of a thread of its own answers done (`already_split`), with merge_into it goes there from where it is now, and one merged inside another thread is refused naming where it is (`thread-join-check.ts` splitWhereItIs; `tests/core/org/thread-join-check.test.ts`) |
| 11-24 | The thread monitor's [dup]: one node kept two decision cards for one approval; it opened the second with a separate_reason that described the first as moot, then rewrote the first to send him to the second ("the step to approve is in thread \u300c<title>\u300d") and left it waiting on him | the asks-him-elsewhere check needed the summary's question to read as one, and its patterns did not know a thread named by its quoted title | fixed: a card in needs (or moved into needs) asks him by its state, so a summary there that sends him to another card is refused whatever its question's words; the patterns take a card or thread named by a quoted title (`thread-summary-content.ts` ON_ANOTHER_CARD; `tests/core/org/thread-decision-card.test.ts`). |
| 11-24 | Two code reviews waiting on him in one area, each named by its own review id, read as one subject repeated (the thread monitor's [dup]) | title words alone: the area's words were shared, the ids were not compared | fixed: two titles that each name an item (a review or ticket id, a long number) and share none are two matters (`thread-same-subject.ts`; `tests/core/org/thread-same-subject.test.ts`) |
| 11-24 | One subject had two or three threads on one node | a message of his more than three minutes after his last opens a thread, and the status question could merge it only into a listed thread, which the older one on its subject often was not; title words miss most such repeats | fixed: an untitled thread of his comes with the threads it may belong to, listed right after it and named on its line (the three he wrote in last within a day, by time alone since 2026-12-30; a decision waiting on him included, with no line asked), so the node's merge line can put it there (`status-thread-title.ts` `nearThreads`, `status-thread-pick.ts` `byNeed`; `tests/core/sessions/status-thread-near.test.ts`) |
| 11-24 | One decision showed on two cards on Main: a request of his the node had put in needs, and a card of the node's own asking the same task's pick; the old one later said only that the new card asks it, in Done (the threads inspection, item 9) | a node's other open asks were only the cards it opened itself, so his request in needs for the same task was never named as replaced; a replaced card only stepped aside to pending, where a later line could write it into Done as a pointer | fixed: his request the node put in needs for a task the new ask names is one of its open asks (`thread-supersede.ts` `ownNeedsThreads`); named as replaced it closes, unless something of his is still on it (`closeReplaced`, `holdsHim`, `holdsForHim`; the sweep that closed cards by the line Walnut wrote on them went on 2026-12-25, with that line); `tests/core/org/thread-replaced.test.ts`, `tests/e2e/thread-one-matter.test.ts` |
| 11-24 | His threads out of sight never closed (a pending thread that names only completed tasks stays open without end; every check that reads the open threads reads them all; an empty thread must close) | every closer needed him (Acknowledge, a reaction) or a node's line | fixed: Walnut's six-hourly sweep closes a pending thread that is not watched, snoozed or being placed after his Acknowledge, holds nothing for him (`HOLDS`, one per kind in `thread-holds.ts`), has no reply of his on its way and no word of his the node has not answered (a status line's summary is no answer), when every task it names completed three days ago and none still shows him a thread of its own, or when it names no task, the node did not open it and nothing was written for 14 days, and no message on it is still his (`thread-ended.ts`; closed `dropped` by `agent`, in his Done for its week). It closes no thread in his sight. Guard: `tests/core/org/thread-ended.test.ts` (every state and every kind a thread holds) | fixed; the sweep went on 2026-12-29, its keeper is told instead (`thread-tasks-done.ts`) |
| 12-02 | Working and pending cards can stay on a node whose own task is complete; no session is left to write on them | the sweep closed only a pending card that named a completed task or had been quiet 14 days, and a node's new or working card is "the node's move", but a complete node has none left | fixed: a new, working or pending card on a node whose own task completed three days ago (not Main or a VP, which never complete; a task not in the store is not ended) closes as `node_done` when it holds nothing for him (same checks as above) and every other task it names is complete for three days with no thread of its own shown to him. Needs and answered cards, and a card with a word of his the node has not answered, stay. No experiment switch: the cards were out of his sight. | fixed; gone with the sweep on 2026-12-29 |
| 11-24 | A card in his Done kept a title asking him to pick after his pick shipped (for example "paper boat: three shapes, please pick one") | the status question asked for a title only while a thread was untitled, so a line changed the summary and state and never the title | fixed: a titled thread out of Needs you whose title asks him (`asksHimNow`) is asked for a title naming the subject as it stands (`status-threads.ts` `staleAskTitle`, `RETITLE_WORDS`); only such a thread takes a title line. Guard: `tests/core/sessions/status-thread-retitle.test.ts` | fixed |
| 11-24 | Writes that change nothing he reads moved cards in his list (the threads inspection, item 11: a reworded or held title, a seen mark, a task link, a message split out or joined by timing; the order hold lasts only while the pointer is over the list, so in the chat or on a phone it jumped) | his lists sorted by `updatedAt`, which every write moves | fixed: his lists and groups order by `changedForHimAt` (`thread-view.ts`): the latest of the summary, the hand-over to him, a message of his on the card, an answer, the first post and the close. A write that changes nothing he reads leaves the order as it is. Guard: `tests/core/org/thread-order-changed.test.ts` (no list of his sorts by `updatedAt`) | fixed |
| 11-24 | Messages sent on a decision card can stay off the card for hours (a task's card listed on Main) | a message joined to a thread only for its timing is hidden until the node's status answer checks it, and a thread in needs was never listed for that check; a mark not checked within a day was swept as checked, so his words read as his reaction with nobody having looked | fixed: a thread in needs with a join is listed for the check alone, no line asked for it (`status-threads.ts` `threadQuestionFor`, `NEEDS_JOIN_WORDS`), and a mark not checked within `JOIN_CHECK_MS` shows his words on the card but never reads as his reaction (`thread-view.ts` `uncheckedJoin`, `readsAsReaction`; the sweep is gone). Guards: `tests/core/sessions/status-thread-join-needs.test.ts`, `tests/core/org/thread-join-keeps-card.test.ts` | fixed |
| 11-24 | A card he acknowledged could come back with nothing new (found by reading the code) | the brake after his Acknowledge was on the status line alone (`lineMay`): a node's own `thread_update` could write the same result again on a card still pending or closed for his Acknowledge (that close reopens on news), and a chat answer Walnut attached late, given before his Acknowledge, read as unread news | fixed: a node's words that add at most one telling word to the summary he acknowledged are refused (`thread-ack-repeat.ts` `repeatsAcknowledged`, `he_has_it`), a close and a needs hand-over aside, and his Acknowledge covers every answer given before it (`thread-view.ts` `exchangesOf`). Since 2026-12-26 nothing is refused: the same words again are the same reply and bring nothing back, and other words are news. Guard: `tests/core/org/thread-ack-news.test.ts` (every door of a node's words on an acknowledged card) | fixed |
| 11-24 | A card in his Done said only that it was replaced by a newer card and to pick there (written by a status line; the summary check covered only two of the doors that write a node's words on a card) | a done line closing his acknowledged request, its fallback and a new subject's first post wrote a line's words unchecked; a node's close skipped the check; "replaced by the new card" and "please pick on the new card" were not read as a pointer and an ask | fixed: one check for every line's words (`status-threads.ts` `lineWords`), a node's close with words is checked like any summary (`threads-model.ts` `updateThread`), and the two forms are read (`thread-summary-content.ts`). Guard `tests/core/sessions/status-thread-words.test.ts` |
| 11-24 | A result on a task below never reached the lead where he had asked (unread results of tasks named by a lead's card showed only on the tasks' own Threads) | only `needs` threads of a task below were listed above (`listedAbove`), and the lead's card and the task's card of one subject had no link | fixed: a task's unread result is listed on the node whose own thread names that task and reads nearest its title (`thread-subject-pairs.ts` `subjectPairs`, `carries`), its Acknowledge there closes it on the task, and the node's card waits behind it until the node writes it again, but only while that card is out of his sight (nothing of its own unread, no word of his unanswered past the reminder) and no word of his on it is newer (a pairing on a few shared words can add a card, never hide one), and stays quiet after he read the result whatever state his Acknowledge left it in (`ack_means_known` leaves it pending); the Board card, a change made from the list and the single read agree with the list; experiment `threads_pop_up`. Guards: `tests/core/org/thread-subject-pairs.test.ts`, `tests/core/org/thread-carried-readers-guard.test.ts` (every reader of the threads below lists the carried ones) | fixed |
| 11-24 | The status question named only the 12 threads changed last, and each line moved the same 12 first again, so threads that needed a line were never asked (a node with many open threads) | the list was cut at `THREAD_LIST_MAX` in newest-first order, and a line moves `updatedAt` | fixed: the question lists by need first, newest within a need (`sessions/status-thread-pick.ts` `needRank`): a line that asked him, a join or held title to check, his words after the summary, an overdue reply, another summary owed, untitled, a reaction to ask about, then the rest; a thread drops back once it got its line. Below the needs the places go round, listed longest ago first (a line that changes nothing writes nothing, so newest first would list the same threads each turn), and a held title brings the thread it reads like right after it. Guards `tests/core/sessions/status-thread-pick.test.ts`, `tests/core/sessions/status-threads-prompt.test.ts` |
| 11-24 | A decision of his sat in Done with no buttons and nothing in Needs you (such a card can also ask again for an answer already given) | only `thread_update` can hand a thread to him, and the status line, the only keeper of a node's threads with `threads_kept_by_walnut` on, writes no needs; the one check (a summary that asks him and names another card) returned early on any path or link, and the ask words read neither Chinese with words between nor "waits for your consent" | fixed: every door that writes a node's summary refuses, or writes nothing for, words that say a decision of his waits (`thread-summary-content.ts` `asksHimNow`) unless the thread is handed to him: `thread_update` and `thread_create` answer 422, a status line is not written and the next question names the thread first and says where a decision goes (`sessions/status-thread-asked.ts`); the pointer check runs before the proof test; Chinese words of choosing count (`thread-options.ts`). Read clause by clause: never after a "not" shortly before it, never as a description (a verb followed by the possessive particle), English only with a decision noun, so a result that only mentions the reader ("the shelf labels need no choice from you", "the lighthouse model waits for your lamp to light up") is never pushed into a fake Needs you. An inbox update that asks him stays a letter (`letter-to-thread.ts` `letterOnlyReason`); a new subject from a status line opens with its title. A card an older build stored asking him is named first in its node's next status question (`status-thread-asked.ts` `markAsks`, the thread monitor's [ptr] of 11-24 on Main). Only a summary that asks for a decision matches, no other. Guards `tests/core/org/thread-asks-outside-needs.test.ts`, `tests/core/human-inbox/letter-to-thread-ratchet.test.ts` |
| 11-24 | One decision was up twice: on the lead's card, with the result on it, and on the card of the task it was handed to, which asked for the pick; a pick on the first left the second waiting | nothing joined a lead's card with the card of the task it was handed to: "one decision shows once" (`thread-task-ask.ts`) read only a task's status ask from its session or its Board, and since every task keeps Threads a task asks him on a thread of its own | fixed, two parts. Read: a lead's result (answered) waits behind the thread of a task it names (or a task under one) that asks him, when the lead wrote it while that thread was already asking (one in his view before stays there), and it is the lead's one open thread naming that task, that task is the only one it names and the asking thread the task's only open one (records alone, no title compared, since 2026-12-30) (`heldResults`); it reads pending with `askedIn` (`via: 'thread'`) on every surface (list, one thread, Board state, counts, push), and stays behind once he answered that thread, until its node writes it again, which is news. Write: two asks are never hidden behind one another (a pointer could hide a decision he never answered); a node handing him a thread while a task around asks its subject on a thread of its own was refused, `same_subject`, by its words until 2026-12-23 (removed: both show; two tasks asking one thing are held by id or a model's read, `same-ask-tree.ts`). Replayed on recorded cards: the reported pair held, no other card held, no ask hidden. Guards `tests/core/org/thread-task-ask.test.ts` (a result waiting to be read ...), `tests/e2e/thread-fold-under-task.test.ts`, `tests/e2e/browser/thread-fold-under-task.spec.ts` |
| 11-24 | A Done card said a decision was waiting on another card, which could not be found from it; each thread must hold all the context it needs | the pointer check knew only "told you / see the chat", not "on another card"; and a card asking him to decide sat in Done or hidden, while only a needs card reaches his Needs you or a lead's view | fixed: a summary that asks him to decide and sends him to another card or task for it is refused by every writer (`thread-summary-content.ts`), and a card asking him to decide that is not in needs is named to its node in the threads-tidy note (`thread-capture.ts`). Guard `tests/core/org/thread-decision-card.test.ts` |
| 11-24 | A lead opened a card asking him for a decision its subtask was asking, naming that subtask, which kept the subject in its own threads (the thread monitor's [copy]); a reason about its other open asks let it through | the copy rule reads at most 40 tasks around the node, in tree order: a task the thread names past that limit was never read | fixed: the tasks a thread names are always read, then the rest by relation and newest change (`thread-same-subject.ts` `treeOpenThreads`). Guard `tests/e2e/thread-same-subject.test.ts` (45 open tasks before the named one) |
| 11-24 | Two cards with one title on one node (for example "花园种子清单：浇水时间没有写在标签上" twice; the thread monitor's [dup]) | a status answer split two of his joined messages out of a thread and titled the new one exactly like its source; a split's title was never compared with its own source ("the answer said another subject") | fixed: a split's title is held like any title that repeats an open thread, its source included, and the next question asks merge or name (`sessions/status-thread-title.ts`); guard `tests/core/sessions/status-thread-title.test.ts` |
| 11-23 | The screen flashes after a node's turn when many threads and tasks are rewritten at once | the turn-end status question is a side question that never sees its own last answer, so the node wrote every card it was asked about anew each turn (the same state in new words): the cards in Done changed their words and height and re-sorted under his eyes | fixed: the question quotes each answered card and asks for a line there only when its result changed or it is done, and a working or waiting line on a result he has not read writes no progress over it (`sessions/status-thread-card.ts`); hidden threads take their lines as before, so the task's own state still reads from them. Guards `tests/core/sessions/status-thread-card.test.ts`, `tests/e2e/browser/threads-turn-end-still.spec.ts`; the 7-day monitor counts, from the saved versions of each node's threads, the answered cards that still held and were rewritten per status answer, which must stay near zero, both before and after a change after |
| 11-23 | Cards he acknowledged came back "New since you acknowledged" each turn, on tasks and on leads | his Acknowledge left the thread pending, and the node's next turn-end line (answered or done, the same result in new words) wrote it answered with a new summary, which read as news | fixed: `thread-known.ts` `ackHoldsResult` (see the guards above). An acknowledged card given a done line closes; given an answered line it comes back only when it was acknowledged while its work still ran, since that result is news. A line after the node placed the card in Waiting is not news by itself, and a card a line already flipped reads as no news at once, with no write. A real result (an ack while work ran, then the result by a done line) must not be swallowed | fixed |
| 11-23 | A card from a task below, in Working, sat at the top of a task's Threads, among the cards that need him | a card below is listed while his reply to it is on its way (so his words do not vanish); the groups drew it in Working, but the plain list beside a chat drew it among the cards for him | fixed: `thread-view.ts` `forHimInList`, the plain list puts it with the ones in progress (`tests/core/org/thread-on-its-way-list.test.ts`) | fixed |
| 11-23 | The Threads view jumps while he reads it: cards above appear, vanish or re-sort | the list re-sorts by newest change on every write, and WebKit has no scroll anchoring | fixed: `useThreadsHold.ts` | fixed |
| 11-23 | A leader's Threads view gathers the threads of the tasks below; a card does not say clearly whether it is the leader's own or which child task it came from | the card names only who opened it | fixed: every card says "You asked this task", "Opened by this task", "Moved here from <node>" or "From <task below>" (`web/src/components/org/thread-origin.ts`), and a filter (All, This task, each task below) sits above the list when any thread comes from below |
| 11-23 | A card that only points elsewhere, with a version number in its summary, passed the summary check | the clause split broke at the dot of the version number, and a Chinese question word at the end of the clause was not read as an open question | fixed: numbers, versions and times stay one clause; a question word anywhere after the pointer makes it pointer-only |
| 11-23 | A card opened by quoting the message it replies to ("you said at <time>: ...") | Walnut's `returnedReply` built the card from his words | fixed: the decision first, never his words; `summaryRepeatsHim` |
| 11-23 | A leader's results from its subtasks are not in its Threads view, so it copied them as new threads | only `needs` threads of a task below are listed above | copies refused (`copyRefusal`). By design a task's result stays on that task (one place); a leader lists a thread from below only while it waits on him or his reply is on its way (`thread-view.ts` `listedAbove`), filtered by source. Listing every result above would light the same card on every level; since 11-24 a result is listed only on the node whose own thread on its subject names that task (`thread-subject-pairs.ts`) |
| 11-23 | His answer to a decision letter was filed as a new thread beside the thread that asked | the letter's thread and the task's thread are two objects | open |
| 11-23 | A card's whole summary only said that a result was handed over (for example "the seed list was given to you") | no content check on summaries outside `needs` | fixed: `thread-summary-content.ts`, the status question's line format |
| 11-23 | One issue got two or three threads in a row, on a task and on its own subtask | no subject check on thread_create; status lines checked only the exact title | fixed for copies and near-same titles: `thread-same-subject.ts`; a subject told in other words still gets through (merge it) |
| 11-23 | His "Done" became a new thread | filing joined only messages within 3 minutes | fixed: `isPlainReaction` in `fileMessage` |
| 11-23 | A message on another subject sent within 3 minutes of the last one joined that one's thread | the recency join cannot read subjects, and the hint asking the node to split was never acted on | fixed: the status question asks the node about each such message and its split line splits it (guards above). Word rules miss some joins of another subject and flag many right ones, so the node decides. Since 2026-12-19 no message joins by timing, so only marks older data holds are asked. |
| 11-23 | A lead opened a card asking him to review a subtask's change, naming that subtask, which kept the subject in its own threads (thread monitor `[copy]`) | its separate_reason (about another card of its own) let it past the copy rule | fixed: a separate_reason passes the copy rule only when it names that task (`reasonCoversTask`) |
| 11-23 | A second message on a subject, well after the first, opened a second thread the node titled like the first (thread monitor `[dup]`) | a title line names the new thread without checking the open ones | fixed: the answer can merge an untitled thread into a listed one at once (`FOR_USER_THREAD_MERGE: <ref> \| <other ref>`); a title that repeats an open thread instead (a title line's or a split line's) is held and the next status question asks once whether the two are one subject, and no line writes the held title. A title match alone never merges: in review, word overlap merged different problems ("oven timer stops early" and "has no sound") |
| 11-23 | Two threads the node opened could not be merged either way ("was opened by you with its own first post") | the merge refused any `from` with an opener | fixed: `mergeThreads` |
| 12-06 | A merge of a hidden card's one progress line into an answered card replaced the result he had not read | the 11-23 rule for two cards the node opened set the newer word as the summary, before the lossless carry existed, and ran ahead of it | fixed: one carry for every merge (`thread-merge-carry.ts`); guards `tests/core/org/thread-merge-keep.test.ts`, `tests/core/org/thread-merge-callers-guard.test.ts` |
| 11-23 | A merge into a thread on another task of the same tree failed (`no_thread`) | merge looked only on the node's own file | fixed: `thread-tree-merge.ts` |
| 11-23 | thread_move to a subtask landed on the VP and could not move back (`same_node`) | the target collapsed to its Org node even when the task keeps threads | fixed: `thread-follow.ts` `moveTargetOf` |
| 11-23 | A task's ask said to be its subtask's decision was refused ("No task in this node's team") | ask_owner matched only a full id | fixed: `thread-task-ask.ts` `askOwnerTask` (its subtree, a unique id prefix) |
| 11-23 | The question card above a chat could take half of a small screen | the strip had no height cap or fold | fixed (Hide folds it to one line) |
| 11-23 | A task row drew a decision its thread held as one red "Needs you" line, cut short, so the question could not be read in the row | the 255a874d2 row line | fixed: every row draws the full question card again (`tests/core/action-needed-ratchet.test.ts`) |
| 11-23 | One question was drawn as a task-row card and as a thread line | rows did not know the thread held it | changed: the row card stays (row above); the top above a chat draws it once |
| 11-23 | An answered card turned Working and left the view when the next chat message was on another subject; an unrelated message must not move an answered card | a message joined only for coming within 3 minutes of his last one made the thread the node's turn and read as his reaction to its answer | fixed: such a message moves nothing on an answered or pending card (no state, no read mark, not on the card) until the node's status answer checks it; the reply clock still wakes the node; a decision in needs takes it as his answer, as before (`threads-model.ts` fileMessage, `thread-view.ts` uncheckedJoin; `tests/core/org/thread-join-keeps-card.test.ts`) No new such join since 2026-12-19. |
| 11-22 | A VP wrote a thread before every chat reply | the rules asked for a thread write each turn | fixed: `threads_kept_by_walnut` (status lines) |
| 11-20 | A card stayed unread while he kept talking about it in the chat | his chat words did not count for that thread | fixed: `thread-summary-stop.ts` (gone 2026-12-27: the card lines' check asks instead) |
| 11-01 | A node closed a thread right after answering it, before he read it | close was not tied to his reaction | fixed; since 2026-12-26 by the unread answer itself (`thread-owed.ts`) |

## Said once (2026-12-23)

A card holds an answer once. A session could answer in its reply, then write the same words by
`thread_update`, taking that for a rewording of the card's summary. Two texts led to it: the op named its `reply`
a summary, while each one is a new message on the card, and the card rule "Answer once, in the chat" left the prompt
for a while, for a read (gone since) that sees the card and never the chat. A third pushed it: a decision
dropped for a missing `decision`, then a notice to put it before him, then a receipt to only answer him.

Now the card rules say where words go and why (`SAY_ONCE`, `src/core/org/thread-rules.ts`), the op's `reply` says
what it does, and a question with its choices is put up as written. Nothing checks the words after the fact.

A trial on the model sessions run on, invented garden transcripts, 10 runs each, before then after:

| Case | Counted | Before | After |
|---|---|---|---|
| A long watch session that used to write both ways | the turn wrote by the op and in its reply | 9 | 0 |
| The same, two earlier rounds | the same | 2 | 0 |
| The notice on a decision that was dropped | his answer told again | 9 | 0 |
| A progress step on a card told whole each time | the whole card told again | 10 | 0 |
| He picked, and nothing changed | asked again | 0 | 0 |
| He picked, then its price rose | asked again, as it should be | 7 | 10 |
| His question in the chat | a whole answer, once | 9 | 10 |

### One matter, one card (2026-12-24)

Two cards asked the user about one change: whether to send it out, and a design question. He answered the second.
The session then wrote "being changed" on the first card, the same in its reply on the second, and the task it
handed the change to wrote it a third time. No text had told it to write on the first card.

The same sentence now says one card per matter, that `thread_update` only takes back an ask his words made void,
and that a handed task writes its own work. `handedTaskLine` is as it was: in the trial the receiving task wrote
on the handed thread only: once, but for one of ten runs at its start, where it wrote nothing. The block did not grow.

A trial on the model sessions run on, made-up garden conversations, 10 runs each unless a count says otherwise
("before" is main's sentence: on the same day's rules for the first two rows and the last two, on the rules of
earlier that day, before the `thread_update` description changed, for the others):

| Case | Counted | Before | After |
|---|---|---|---|
| He answers card Q in a way that voids card P's ask | the same news on both cards | 10 | 1 (2 of 20 over two rounds) |
| The same | P's ask taken back with no reply written on P (most with a one-line tldr or an outdated mark) | 0 | 9 |
| The same, with the work handed to a task | the same news on both cards | 8 | 0 |
| The handed task reports back | the lead writes it again | 2 | 0 |
| News on two different matters | both cards written | 10 | 10 |
| An open ask his words do not touch | left as it is | 10 | 10 |
| A long watch session correcting its own earlier claims | it asks him to decide | 2 of 60 | 0 of 60 |
| The same | it repeats the last card | 6 of 60 | 5 of 60 |

The sentence once ended its reason with "and which card needs him". With those words the long watch case asked him
to decide in 22 of 70 runs, against 2 of 60 before: a reason that names him needing something reads as a push to ask.
The reason is now only that saying a thing twice hides what is new. Another wording that spelled the void ask out
("it only ends an ask elsewhere that his words void") wrote the same news on both cards in 7 of 10 runs: not used.

A done line does not end an undecided ask, so the sentence names what does, `outdated`,
`close_why` or a new ask, right after those words, which stand as the trial had them. It is 383 bytes, 384 before:
that a reply hides the last one is said once now, at its end, for both rules. No trial has run on this wording.
