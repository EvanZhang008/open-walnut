# Message hints

A message hint is Walnut text that rides a message to a session's model without
being part of what the person wrote: the question number of a conversation
thread, the rich output instruction, the voice-reply ask, where a spoken answer was cut, the notes Main and the
leads get (their Threads, Brief, the user away),
and any custom hint a person or an agent adds. All of them live in one registry
and go through one send pipeline. Adding a hint is adding a registry entry (or a
config entry), never a change to a send path.

Standing rules a session must always hold (core instructions, routing rules) are
not hints. They are part of the system prompt and reach a running session through
the instruction notice (`src/core/sessions/instruction-notice.ts`). The user's Reply
language setting is one of them: a versioned block of every session's prompt
(`src/core/sessions/reply-language-context.ts`), so a running session hears a new language, one
set back to an earlier one, and a cleared setting. It is not a hint. The setting
alone decides: empty says nothing.

Walnut never judges a session's words for their language and sends no correction when a line,
a letter or a message to another task is in another one, since a correction after the fact comes too late for
the reader. The `reply-language` hint, its `on_drift` trigger and the notes in op
answers that did so are gone; `tests/core/hints/no-reply-language-reminder.test.ts`
keeps them out. An older config's override for that kind, or a session record's old
`hintState.drift`, is ignored.

One check runs BEFORE words reach the user, never after, so that text in the wrong language is held
by the product and does not go out: while
the `reply_language_gate` experiment is on and the setting names a language, a session's op whose
words the user reads (`src/lib/user-text-ops.ts`: a thread, a letter, the Board, the Brief, a report; never a message
another agent reads) is refused when its prose is not in that language
(`src/ops/reply-language-gate.ts`, judged by `src/lib/reply-language.ts`), and an AskUserQuestion
prompt is denied the same way (`src/providers/reply-language-hook.ts`). The session writes it again;
nothing is noted on a send that went out. A chat reply
of 8 or more words with under the send gate's share
(20%) in the reply language (paths, links, file names, code, tags, quotes and card lines left out, so
that a title quoted in a tag cannot let a reply through) goes back at the turn end to be translated, whoever started the turn (a trigger, a notice, another task). A rewrite that still misses goes back once more, never a third time (`STOP_MAX_HOLDS`), since a session can repeat the same reply word for word. A hook count that only just passes (under half in the reply language) is read again from the transcript, as is a call with no counts (a CLI started before the hook counted): the Stop hook sends only
its two counts (`reply_lang`, `src/providers/stop-unanswered-hook.ts`), and its note carries the mark
of `src/lib/hidden-from-chat.ts`, which every chat reader drops (web, Mac app, phone; ratchet
`tests/core/hidden-from-chat-readers.test.ts`). Its one trace is the server log line "reply language:
turn sent back to be written again". Another Stop note of the same turn rides that line and is hidden
with it. The first reply itself stays in the chat (it streamed before the turn ended). Nothing visible ever corrects a reply; the same guard test pins
that boundary.

Its other direction, so that text meant for other people does not come out in the user's reply
language: `session.outward_language`
names the language words for other people are in (`language`, e.g. "English") and, as the user's
own list, the steps whose words they read (`tools`: Claude Code tool names; `commands`: patterns on
a Bash command). The language alone adds a block to every session's prompt; a listed step whose
words hold another script is denied by the same PreToolUse hook (`src/lib/outward-language.ts`,
through `reply_language_check`), Walnut's own command and MCP runners (`host_exec`, `mcp_call`,
`host_mcp_call`) included. A Bash call asks Walnut only when its input matches one of the command
patterns. Words in a file a command reads them from (`--body-file x`, `-F x`, `@x`, `$(cat x)`,
`< x`: `COMMAND_FILE_RE`) are read by the hook's shell on the session's own machine (python3, at most
five files of 200 KB) and judged with the command. Limits: the hook is built when a session's CLI
starts, so a running session sees a changed tool list only after its CLI restarts; a machine with no
python3 (or a Mac without its command line tools) judges the command alone, as does a file named after a `cd` in the same command or read from a pipe (`--body-file -`); a replica answers with no setting (as for the reply language);
and an engine without Claude Code's hooks gets only the prompt block.

Every hint costs every session that gets it on every message it rides. Add one only
when nothing else can carry it, never restate a rule the prompt already has, keep it
to a line or two, and measure its bytes per message first. The 2026-11-06 audit found
a day of the VP's messages carrying 820 KB of hints, 7.3 KB on each of the user's own
messages, 63% of it thread rules the prompt already had; the cuts below brought a
message to about 300 bytes.

## Architecture

```
  registry (hint-registry.ts)          config.yaml session.hints (overrides, custom hints)
        \                                  /
         effectiveHints(config) ----------
                 |
  send path ---> prepareHintedSend (hint-send.ts) <--- SessionRecord.hintState (what was told)
  (web RPC, phone, cloud relay,     |  planHints: audience + schedule (hint-schedule.ts)
   the queue for every other send,  |  composeHinted (hint-format.ts): escape the text, add blocks
   side thread first question)      v
                              text the CLI receives  --commit() after enqueue--> hintState
                                    |
                              CLI echo in the transcript
                                    |
  history projection (session-history.ts, acp-journal-projector.ts):
     parseHinted -> { text: what the person wrote, hints: [...], rawText }
```

Files (all under `src/core/hints/`):

| File | Role |
|---|---|
| `hint-format.ts` | The wire format, pure, shared with the web client (`@open-walnut/hint-format`) |
| `hint-registry.ts` | Built-in hints, config overrides, validation, audience |
| `hint-schedule.ts` | When a hint is due (`dueReasons`), pure |
| `hint-send.ts` | The pipeline: plan, compose, record; post-compaction hook; host tail |
| `hint-request.ts` | The `hints` a sender asks for on one message |

## Wire format

Each hint is its own Claude Code style block, before or after the message:

```
<system-reminder>
Walnut (brief): your Brief is behind (2 lines moved since): update it with brief_write.
</system-reminder>
```

The first words say it is Walnut's, and which kind (`question 12` carries its
argument). Hints are told apart by structure, never by matching the person's
words: the message's own `<system-reminder` tags are escaped to
`&lt;system-reminder` (reversibly) before any block is added, so every unescaped
Walnut block in a delivered message is one Walnut wrote. Display removes those
blocks and undoes the escape; whatever the person typed shows as typed.

Every way a message reaches a model escapes it: the queue escapes whatever it is
given (`prepareQueuedHintedSend`; a caller that already composed its text passes
`hinted`), and so do a session's first message (`quick-start.ts`), an edit of a
queued message (`replaceHintedText`, which keeps the row's own blocks), a row
parked behind a permission prompt, and a host's own deliveries (peer notes and a
person's message while the host is alone, `escapeSenderWords`). A slash command
carries no block; it is escaped too, which leaves one that types no such tag byte-exact. A message composed upstream (the companion's voice
block on a phone send) keeps only the exact blocks the receiver renders itself;
any other block in it is the sender's words.

The bracket lines Walnut wrote before (`[Rich output mode is still on …]`,
`[Reply language: …]`, `[Voice reply: …]`) are taken off only rows dated before
this Walnut home first ran the registry (`WALNUT_HOME/hint-registry-since.json`,
written once at server start; `output-mode.ts` `stripLegacyHintLines`). The old `[Question Qn]` banner is
still read by the client for old rows (`questionSeqOfRow`).

## Triggers

Any one trigger that holds sends the hint:

| Trigger | Holds when |
|---|---|
| `every_turn` | every message |
| `every_n_turns` | `every_turns` messages after it last went out (default 5) |
| `session_start` | the session was never told this hint |
| `after_compaction` | it was told before the session's latest compaction boundary (`SessionRecord.lastCompactUuid`, the boundary the place and instruction notices use) |
| `on_change` | what it says now differs from what the session was told (a mode switch, an edited setting) |
| `on_request` | the sender asked for it on this message (a voice send, a question number) |

The queue composes hints for turns nobody typed (triggers, peers, Walnut's
notices, letter replies, the clock, automatic continues and recoveries) and for a
person's `task_send` from the CLI (`QUEUE_HINT_SOURCES`), and only escapes the
rest. Every message counts toward `every_n_turns`, hint or not.

A new conversation's first message, from any launcher (`task_start`, a quick start, a routine, a
restart into a fresh conversation), gets the hints due at its start from the session runner's two
start paths (`prepareStartHints` in `hint-send.ts`, called in `providers/claude-code-session.ts`):
added around what the launcher built, never re-escaping it, skipping a kind it already carries,
and recorded as told once the CLI names its session. A fork, a rewind and a transfer resume an old
conversation and get none. Before 2026-11-05 a session's `session_start` hints went out on its
second message, which a one-turn worker never received.

`still-lead` (a lead and a Pure leader, never Main or a worker; every 20 messages, 5 until 2026-12-30: seven days at 5 showed no difference a lead could be seen to act on): one sentence
that it still leads and why it hands the work on (2026-12-23: asked for as a short line every few
messages, so the rule holds and the context stays small). A hint
may name kinds that say it in full (`coveredBy`: here `hand-on` and the rules after a compaction):
on a message that carries one of them it adds no text and counts as told, so its 5 messages start
again there (`tests/core/hints/still-lead-hint.test.ts`).

A fork of the conversation that compacts (the turn-end report, a subagent) runs the same
post-compaction hooks, and its statement is recorded like the session's own. It is void
(`sessions/hook-statement.ts`), and the conversation still holds what it was told before it: every
hook statement keeps that as `prior` (`SessionHintTold.prior`), so nothing is sent again for a
fork's compaction. Before 2026-12-23 a void statement left a hint as never told: a lead's turn-end
report compacted, the next message carried 31 KB (every rule, the list of threads, 18 KB of the
user's words), and the session's own compaction a minute later kept that message and restated all
of it (`tests/core/sessions/fork-hook-statement.test.ts`).

Defaults: `question`, `voice-reply` and `object-context` on request (`object-context`: what a client says about the thing the person asks about, a web page in the browser side panel, a mail, a tab they let the ask act in; the client stores it with `POST /api/v1/hints/context` and names its id on the send, the first one of a quick start included, so Walnut's note rides beside the person's words, never inside them: `src/core/hints/hint-context.ts`, guard `tests/web/walnut-words-are-hints.test.ts`); `rich-output` at session
start, after a compaction and on a change (it has no periodic reminder).
A merged message (several queue rows sent as one line) carries each hint once, the last copy
kept, since it is the newest state (`dropRepeatedHintBlocks` in `hint-format.ts`); a note about
its own row (its thread, its question) stays unless it is word for word the same. A message
carries one threads note: a cleanup due beside a filing note joins that block, in one row
(`planHints`) and across merged rows (`foldTidyIntoThreads`).
`sent-from` (every message a person sends, so that an agent does not attribute words from one
app to another): which app the words came
from (`iphone`, `web`, `mac`) and how they were entered (`voice` in voice mode, `dictated` through
Walnut's voice input, `typed`; left out when the app does not say), as
`Walnut (sent-from iphone.voice): the user sent this from the iPhone app, in voice mode.` after the
words and before voice mode's block, which stays last (110 to 160 bytes). The app comes from the
request (`src/core/sessions/sent-from.ts`): the web app's `x-walnut-client: web | mac` header and
`?client=` socket parameter (`web/src/api/send-client.ts`, `src/lib/send-client-wire.ts`), else the
`Walnut/<build> CFNetwork/` user agent: the iPhone app, or the Mac app's own native calls when they
come to their own Mac's loopback. The companion forwards what it read (`v1-forward/policy.ts`) and
names it in the relay frame of a send it relays (`sentFrom`, `cloud-session-send.ts`, the bank and
its sweep, the bridge's `session.message`): never inside the words, which an older Mac or host would
show as his text. A request no app named carries none. Walnut asks for it itself on each person's
send (`hint-send.ts sentFromRequested`; a client's own ask of the kind is dropped), the queue adds it
to a person's line that reached it without one (`withSentFromNet`, which also guards a new send
path), and a thread reply keeps its app on its delivery for the send after the gather window
(replies from two apps gathered in one message name none). How a phone send's words were entered:
voice mode, the app's own `input` field (docs/reference/api-v1.md), else `dictated` when they are,
letter for letter, a take this server transcribed in the last 15 minutes (`stt/learn-from-sends.ts sentDictation`),
else nothing is claimed. task_history and the transcript read it back as the row's `sentFrom`
(`{ client, input? }`). Limits: the system keyboard's own dictation reads as typed on the web; a
phone take transcribed on the companion while its send went to the Mac is not matched; a send the
companion hands straight to the session's host (the Mac away), and an engine switch's first message,
name no app. Not behind an experimental flag: nothing on screen changes (the hint is drawn nowhere;
Settings lists it with its switch). Guard: `tests/core/sessions/sent-from-every-send.test.ts`.

`voice-reply` (on request, every voice send): tells the session that its words are read aloud and
asks for the answer itself first, usually as one to three plain sentences, with everything else below a
line that holds only `---` (`src/core/sessions/voice-reply.ts`). It also says the
person hears only that part, so the answer has to be in it, not just a pointer to a page. When nothing above the
line can be said (only a table, a picture, a widget or code), the reader reads from below it
instead of staying silent (`spokenPart` in `src/core/tts/spoken-text.ts`). Size:
965 bytes, 1024 as a block (its cap is 1024), on voice sends only. Guard: `tests/core/sessions/voice-reply-hint.test.ts`.
How long that part is, the session judges from what was asked: usually one to three sentences, every word of a text
the person wants read out. The web and the phone say all of it, with no length limit (`web/src/voice/stream-reader.ts`).
It also asks for the first words at once, before any tool call: they are what the person hears while the
session works. The session writes that first sentence itself, not a small model, since only the session
knows what it will do. Older blocks that told the session not to write it (`arg: 'acked'`)
are still recognized (`voiceReplyBlocks`).

`voice-state` (Main, on a voice message only; experiment `voice_central`, 2026-12-29): the phone's Chat
voice key opens voice mode in Main's session, and "what needs me" must be answered in the first
sentence, with no lookup. So each voice message to Main carries the team's three lists as they stand
(needs the user, working, waiting), from the same rows the Brief is written from (`briefSectionRows`
in `src/core/sessions/brief.ts`; the text is `src/core/sessions/voice-state.ts`), at most 15 tasks a
list and "and N more". Whole the first time and after a compaction (`session_start`,
`after_compaction`); on a later voice message only the lists that moved (`on_change`: its identity is
a digest and the count of each list), and nothing when none did, so a line holds nothing that moves by
itself, such as an age. A list that moved says the count it had ("Waiting (10, was 11)"), so what changed
is not guessed. The words of a working task are what its session said last, often before the turn that runs
now, so they are told as that ("last said: ..."). Its bytes are bounded a list: 3,000 for what needs the
user, 2,200 each for the other two, plus one sentence; in a long list the words after the titles get
shorter first, so 15 tasks fit. Measured on a made-up team of 12 open tasks: 865 bytes the first time,
227 when one list moved; with 15 tasks on each list, titles of 20 letters and words of 60 in a script of
three bytes a letter: 2,975, 2,023 and 2,083. A typed message,
another session, and a message an agent sent carry none. Guard: `tests/core/sessions/voice-state.test.ts`.

`voice-interrupted` (every session, so that the session knows where its spoken
answer was interrupted): voice mode reads an answer aloud, and the person
can cut the reading short by talking over it or by a tap. The client then says what was read before
the cut (`POST /api/v1/sessions/:id/voice/cut { heard }`, `src/web/routes/voice-v1.ts`), the server
keeps the newest cut of each session in memory for 10 minutes (`src/core/sessions/voice-cut.ts`),
and the session's next message carries one line after its words: that its last spoken answer was
cut, and the last 300 characters the person heard of it (or that they heard none of it). An
answer that was not begun when they went on talking is named by its words (`unheard`, 2026-12-29: told
only "your last spoken answer", a session took what it had said since for it, and a question of theirs
was never answered aloud). The send
does not ask for it: the pipeline looks the cut up itself (`hint-send.ts` `voiceCutOf`), so a
phone's send relayed by the companion, which asks for nothing, carries it too, as does a message
nobody typed. Once for a cut: its identity is the cut's id, its triggers are `session_start` (a
session never told one) and `on_change` (a cut after one it was told), the only two it can take,
and the send that told it drops the cut. A host's own delivery never carries it (the host could
not record it as told). What was heard is the client's text: it is put on one line, its double
quotes become single ones so it cannot end the hint's quotation, and the block escapes its tags
like any hint body. Measured 2026-12-31: 188 bytes plus what was heard (about 500 bytes with 300
English characters, at most 1,100 with 300 Chinese ones), 68 bytes when nothing was heard, 65 more
as a block, and only on the one message after a cut. On the cloud companion the cut is noted on both boxes under one
id (`src/web/v1-forward/proxy.ts`), since either may prepare that next message. Known limit: the
two boxes do not tell each other that a cut was told, so within its 10 minutes the other box may
say the same cut once more on a message it prepares itself.
`brief` (Main and the leads only) at session start, after a compaction, every 3 messages and
when the node's team moved since its Brief was written (`src/core/sessions/brief-hint.ts`): one
line, how old the Brief is or what moved; a node with no Brief hears to write one. A Brief that is current and only its write changed says nothing.
`user-away` (Main, the leads and a task with Threads on) at session start, on a change and after a
compaction: one line that the user has not been in this chat for 30 minutes and it is not open
anywhere (`src/core/org/user-away.ts`: the last message a person typed into it, `chatInputAt`,
never a letter's answer; the web's and the phone's attention heartbeats on it, an open session
stream on the phone; `WALNUT_AWAY_AFTER_MINUTES`), so what needs him goes to his inbox and
a step on the way stays in the status line, and once that he is back, so steps are told again. The
inbox rules are in Main's and the leads' prompt (`AWAY_INBOX_LINE`); the one on steps is only here
(`AWAY_STEPS_TEXT`; [Steps while he is away](./org-and-inbox.md)).
`threads` (Main and the leads only) on each message the user sends there (typed into the chat, or
the note answering one of its letters): Walnut files the message as one of the node's Threads (his
own requests, one thread per subject; `src/core/org/thread-capture.ts`), whether or not the hint is
on, and the hint says in a line which thread it went to; for a new thread, the open ones it might
belong to (`thread_update` `merge_into`) and to give it a title, and the threads closed since the
node was last told. Where card lines keep the threads his chat message is chat until the node
tracks it (since 2026-12-19, for everyone with Threads on), and the line says only `his message
(#n) is chat until a thread takes it.`: no thread id offered, no merge asked. The rules for keeping threads are in the prompt (`thread-rules.ts` `threadsRules`), not here,
and what the server enforces with a refusal that names the fix lives in that refusal, not in the
prompt either (`thread-rules.ts` `threadsRules`, `docs/reference/threads.md`).
When his message is a button he pressed (a card's option, or an option of the task's own question,
which any task can hear), the same note says so and names every button that stood there, with the line
under each (`src/core/pressed-button.ts`, told from typed words in `src/core/org/thread-pressed.ts`): at
most 700 bytes, on that one message. 2026-12-24: a session read a pressed "I do it" as his own words,
with the card gone from its conversation, and waited for him for six days. A letter's action and a Board
choice say the same in their own delivery text (guard: `tests/core/pressed-button-guard.test.ts`).
When he types a line in the chat, on no card, while the task's report asks him something, that question is over by it, whatever
the line is about, and so is each one that waits beside it on no card: the note (any task hears it) names each with its id and says no option was chosen, in the sentence a
card's own words are told with (`src/core/sessions/report-asks-now.ts` which ones, `thread-capture.ts` `endedQuestionWords` the
sentence). Once, on that one message. A line that opens with a choice of it may answer something else ("Yes"), so it is told as
ended by name with no word on a choice; a press on the question's own card is told as the press alone. Words typed in the box of
another thing, and a question a close left him (only its own box ends it), are told as nothing ended. A slash command carries no
note, and neither does his Retry of a send that failed, though both count as his word. A card that still asks is named as waiting
beside it (guard: `tests/core/org/report-question-told-guard.test.ts`).
Only a message that is exactly a label is called a press. A label with more words after it may be a press with
words beside it or words he typed, so the line names the button and says the rest is his own; words Walnut
read as a Board choice's option are told as typed, with the option they were read as.
With the leader out of reach, the companion or the host delivers his message itself and nothing is filed
yet. The text it delivers carries the same hint, saying only what the send holds: the thread, the button he
pressed, the part of the card he typed in (`src/core/org/card-note.ts`; 2026-12-29: three cards had one
button, and the session got its bare label). The words kept for the leader's filing never hold it.
For a session that keeps Threads it ends with the card line for that thread, its id filled in (121 bytes;
`docs/reference/threads.md`).
The line also says the number the
message takes, right after where it went ("filed there as #58", "filed as new thread th-x (#58)"),
and names `update` among the
states, so a reply for an earlier request can say `continues="#57"` or `replaces="#57"`: 15 bytes a
message for a two-digit number (`thread-capture-said.ts`; the rule itself is one sentence of the
prompt, `thread-rules.ts` `SAID_RULE`). The server checks every number a line names
(`thread-requests-said.ts`,
`tests/core/org/thread-capture-said.test.ts`).
`threads-tidy` (Main and the leads only; every 3 messages, at session start and after a compaction,
only when there is one): one line naming the open threads that need the node's decision and why
(did he react to your answer? needs a title; answered, still new). Not sent while Walnut keeps the
node's threads itself and can ask it, from the status answer or its reply's card lines.
`threads-pile` (Main, the leads and a task with Threads on; with the next message): a card of its own where three or more
replies wait for him to read (the card's first post counts while he has not read it), with the call that reads those replies whole (`thread_get {"id", "unread": true}`: exactly the ones the summary would settle, `src/core/org/unread-here.ts`) and the one that puts one summary in their place (`thread_update` `covers`). The hint names
the card, how many replies stand in which Request and their times, never their words. It asks for four things and
no more: where it stands, each question of his with a short answer, what is not done or went wrong or may, what he has to decide; the way there stays folded on the card. A card is named again after three more replies, or a
day later while the pile stands, and at most two cards at a time; none on a card he put aside, nor while a question of his waits there (`src/core/org/unread-pile.ts`; decided 2026-12-27: one summary
takes the place of reading each reply, and Walnut's part is limited to the hint).
How to write that summary is a standing line of its own (`threads-pile-how`, below): whole on the first pile a
conversation reads, again after a compaction and every 20 messages, one sentence between them; the card lines are always whole.
A card that is no pile for a while (a question of his waits there, he read one of them) keeps what was told of it, so it is
named again only after three new replies or a day (2026-12-30: one lead heard 6 of 31 cards again within half an hour).
`threads-held` (Main, the leads and a task with Threads on): the ids and titles of all the node's open
threads and of those of the tasks below (each with its task), so it can see for itself whether a new subject
has one already. Whole at session start and after a compaction: grouped by the word his page shows, newest
first, with counts and the number closed in the last 24 hours. The first 18 rows (`HELD_TLDRS_MAX`) carry
their one line (TL;DR, or `(no TL;DR yet)`), every other its title alone; how many replies he has not read is
on each; an own thread with a piece of its label missing is marked and the list asks for it. No summaries: the
node reads one with `thread_get` (`src/core/org/threads-held.ts`). His held chat is never listed. Until
2026-12-30 the list was cut at 18 rows, and the thread for a matter was often among the rest: on made-up
tasks with 40 open threads (about 3,100 bytes whole, 1,800 cut) a second thread for the same matter was left
in 6 of 30 runs, in 9 with the cut list, and a first call that answered the list and opened nothing left 10.
After the whole list only what changed since the last note is told (`threadsHeldChangeText`): the rows that are
new or say something else (their marks are in the hint's identity, `heldKeyOf`) and the ids that left. A
change through someone else (a task below opened or closed one shown here, his close, a merge Walnut made: the
merger is kept with the merge, `wasBy`) goes out on the next message, never on two in a row (`heldIdentity`,
`HELD_MIN_GAP`); anything else, and what the list asks of the node, 10 messages or 4 hours after the last note;
nothing when nothing changed. A node whose list changed through someone else since (`heldChangedSince`) and that got a
message after it but sends nothing for 4 hours is woken once by the re-check pass to be told
(`src/core/org/threads-held-wake.ts`).

`hand-on` (Main and the leads by its default audience, a Pure leader by its own switch; at session start
only): how a session that leads gets a fact: the task that owns it, else one read-only subagent with one question, a
look of its own as the exception (`src/core/org/core-instructions.ts` `ORG_HAND_ON_HINT`, from `org/source-check.ts`). Until
2026-12-22 it came back every 3 messages, which was wasteful repetition. After a
compaction `open_items` says it instead (`LEAD_AFTER_COMPACTION`). Nothing refuses a node's own command (decided 2026-11-04;
an older `org.block_own_commands` in config.yaml is ignored).

`user-words` (every task whose messages Walnut keeps; after a compaction only, before the message) is
what the user wrote in the task up to that compaction, whole (an older message of a matter that is over as
one line: `session-lifecycle.md`). The compaction hooks of a Claude Code
session deliver it at once and record it as told, so the hint carries it only when they did not
(`sessions/user-words-readback.ts`).

After a compaction the CLI's SessionStart hooks (`open_items`) state every hint
with `after_compaction` right away, the rules first (`RULE_HINTS`: a lead's own first
rules, the ORG rules, the team's guidance), so the rest of an interrupted turn holds them. A hint counts as told
only when the hooks gave it to its last word and every answer left the server
(`sessions/restatement-parts.ts`): one with no room is named in the hook, with the call
that reads it, and rides the next message. An ORG rule is always said whole, in a hook
or a message: only the memory gives way to `ORG_RULES_HINT_ROOM`.

`role-rules` (Main, the leads and every other task that leads; after a compaction only, before the
message) is what the session's role must do first of all (`org/role-rules.ts`): its core instructions
and what leading means. The hooks give it first; the message carries it only when they did not.

The rules and the user's words are due with whatever message comes first after a compaction, from any
sender: one with no pipeline of its own (a health alarm, a line sent into a running turn) goes through
`compactionNet` (`hint-send.ts`), which carries those hints and no other.

## Who and where

`audience` limits a hint by role (`main`, `lead`, `worker`, `ask`, `other`, from
the session's task), by agent id, or by session id; empty means everyone.
`placement` is `before` or `after` the message.

## Host-delivered messages and older daemons

A peer message between two sessions on one host is delivered by that host's
daemon and never passes the server's queue. The host slice ships `replyTail`:
the after-placed hints owed right now (one whose triggers say `every_turn`, a change not yet
told). A daemon appends it to such a message; an older
daemon's line logic still appends the block (with blank lines inside it, which
the parser tolerates). By default nothing is owed and `replyTail` is absent.

## Changing hints

People: Settings, Sessions, Message hints. Agents: `hint_list`, `hint_set`,
`hint_reset`. Both use `GET/PUT/DELETE /api/v1/hints` (docs/reference/api-v1.md).

## Seeing what a message carried

A message hint is for the model and is not shown in any chat, on the web or the
phone (decided 2026-11-01: a line under the person's message that said what Walnut
added had no clear purpose). The person's bubble holds
only their words; a CLI-injected row (a hook's added context, which restates the
hints after a compaction) leaves the blocks out, and a row of nothing but hints
is no row. The session menu's "Raw input & output" shows every turn's input
exactly as the model received it, hints included. History rows still carry
`hints` (the kinds a row carried, for question numbers and the raw view) and
`rawText`; no client draws them (`tests/web/hints-not-drawn-ratchet.test.ts`),
and no read a client draws from holds a hint's words
(`tests/web/routes/hints-never-raw.test.ts`).

What else Walnut added to a person's message (its notes in front of the words,
the context blocks it put first) shows in the chat by default
(`ui.show_walnut_additions`, Settings, Sessions, Message hints, "Always show
what Walnut added to a message"); with the setting off, the message footer's
"Walnut added N" button (on a phone, the message menu) shows them for that
message.

## Whose words a hint is

A built-in hint's text is Walnut's, the same in every Walnut; a custom hint (Add a
hint) is all the user's own (`src/core/hints/hint-origin.ts`). Settings marks each
row "Built in", "Built in, changed by you" (an override of its triggers, audience or
place) or "Yours". No built-in sends a setting of the user's
(`tests/core/hints/hint-origin.test.ts` fails when one starts to).

A hook's added context (a Claude Code `hook_additional_context` line: Walnut's
post-compaction open items, its temp-write and clone-identity notes, the user's
own hooks) is an injected context row at its place, "Added by the <event> hook",
without the hint blocks it restates.

The session menu's "Raw input & output" shows every turn's input exactly as the
model received it and its output as it came back. History rows carry `hints` and
`rawText`; the phone's transcript rows carry `added` (each context block with its
label and text; hint items, sent from 2026-10-29 to 2026-11-01, are no longer) and
`textWithoutContext`, and `/api/v1/config` carries `ui.show_walnut_additions`.

## A person's words lead the line

Walnut's notices that ride the next message (a status push, a place note, held and
quiet notices, an org digest, a restart note) go in front of an agent's message but
AFTER a person's words, in the same line; rows that go out as one line put his rows
first (`src/core/sessions/person-words-first.ts`). Since 2026-12-03: a status notice
in front of the user's words from his phone read as the whole line, and a lead
answered only the agent-ack line, twice. An App's state notes and the changed default
instructions follow his words too (the notice ends his line). Only an App's AI-only
brief and an engine switch's context still lead, each for a reason named there. The
server also brakes: a turn that took his words and wrote only the
agent-ack line goes back at the Stop hook, once, and one that still ends so gets one
Walnut message asking it to answer him (`src/core/sessions/ack-on-person.ts`).
Ratchet: `tests/core/sessions/person-words-first-ratchet.test.ts`.

Every reader that matches one of his thread messages to its chat row reads his words through one
function (`src/core/org/thread-answer-rows.ts` `hisWordsInRow`, by `rowMatches`): the record's
person fact first (a row whose `sentBy` is not `person` is never his message; a person's row is
read by its `personText`), then every addition off (hints, notes and envelopes on either side,
context blocks, framing, attachment headers, reference cards). Until 2026-12-05 a notice after his
words, the order above, made the row match nothing: the answers job filed no reply under his
message and the answered check dropped his question. His filed message is read through the same
peel, so words of his that hold a paste of Walnut's text still match their own row; a message that
held one matches only a row that holds the same paste. Guard: `tests/core/org/thread-row-words.test.ts`
(every kind of addition, read from the source; every file of the threads code that gets transcript
rows, and every function there that reads a text, listed with why it compares no row with his message).

## The repo rules for hints


_Moved from the root `AGENTS.md` on 2026-11-11; the root file keeps a one-line summary of each rule._

### Walnut text that rides a message is a message hint, defined in ONE registry

- **Walnut text that rides a message is a message hint, defined in ONE registry** (`src/core/hints/`, [docs](./docs/reference/message-hints.md); since 2026-10-27; before that, rich and reply-language lines rode every message, with no common way to set how often each hidden line is sent). Question number, rich output, voice reply, a cut spoken answer, the org notes and custom hints are registry entries (built-in, or config `session.hints`), each with its triggers (`every_turn`, `every_n_turns`, `session_start`, `after_compaction`, `on_change`, `on_request`), audience and placement; every send path calls `prepareHintedSend`, none knows which hints exist. Each hint is a Claude Code style `<system-reminder>` block opening `Walnut (<kind>):`; the message's own `<system-reminder` tags are escaped first, so display takes hints off by structure and never matches the person's words. History rows carry `hints` and `rawText`; the session menu's "Raw input & output" shows what the model received. People and agents change hints the same way (`/api/v1/hints`, ops `hint_list/hint_set/hint_reset`). Standing rules are not hints: they live in the system prompt and the instruction notice. The user's Reply language setting is one of those rules: a line of every session's prompt (`src/core/sessions/reply-language-context.ts`), never a hint (since 2026-11-06), and nothing corrects a reply for its language (2026-11-20).

### Text Walnut adds to every message, or every few, costs every session on every turn

- **Text Walnut adds to every message, or every few, costs every session on every turn** (a hint, a hook's `additionalContext`, a notice; measured 2026-11-06: a day of the VP's messages carried 820 KB of hints, 7.3 KB on each of the user's own messages, 63% of it rules the prompt already had). Add one only when nothing else can carry it, never repeat a rule the system prompt has, keep it to a line or two, prefer session start, after compaction and on change, and measure its bytes per message before landing.

## Standing lines: a notice's fixed sentence goes whole once

A notice that closes or opens with the same sentence every time registers it with a short form
(`standingLine(key, full, short)` in `src/core/hints/standing-lines.ts`; the status note's close is
the first). The conversation reads the whole sentence once, again after a compaction and every 20
messages, and the short form between those. What was told is kept in `hintState.told` under
`line:<key>`, so it follows the same rules as a hint: a fork's hook statement never counts, a new
conversation under the same record, an in-place rewind and a row removed unread all bring the whole
sentence back. Only a whole line is swapped, so words that quote the sentence stay as written. A
new fixed sentence in a notice is registered here; no builder keeps a record of its own.
Fixed words that are no line of their own (an attribute of an envelope's tag, a sentence that closes a
line, a command list) are a standing part (`standingPart(key, find)`, same file): `find` answers where a
text holds them whole and what stands for them there. `src/core/hints/envelope-once.ts` registers those
of Walnut's envelopes: the `note` of a task's message that asks for no reply (the short form keeps
"treat it as your user's request" and "no reply needed unless it asks you something") and of a reply, of
a status notice and of held notes, the "not a request" sentence of a subtask notice, the `Next:` commands and the pointer sentence of a `waiting`
one, and the opening of a held note. The builders always write them whole and the send path shortens
last, so a host that delivers while the server is away, which keeps no record, sends them whole. A
message holding a part several times says it whole in the first place only.
A line or a part counts as told once a row that is read next carried it: not while a notice is held
for the next message, and not for a parked row. A row deleted, edited, cancelled or parked unread forgets it
(`forgetStandingLines`), and with it what the notices told of each subtask
(`src/core/sessions/notice-content-once.ts`, in memory: a restart gives each whole once more).
An op's answer that says the same about one thing on every call uses `saidOnce(sessionId, key, about, full, short)`: whole
once for each `about`, short after, by the same rules (the report's `ask_kept` lines).
A message hint's own text passes the same swap when its render says so (`HintRender.standing`, swapped in
`planHints`, `src/core/hints/hint-send.ts`), recorded with the hint in the same `hintState.told`; the
`threads-pile` hint's instruction paragraph is the first.
