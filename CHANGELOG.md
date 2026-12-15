# Changelog

All notable changes to Open Walnut are documented here. This project follows
[Semantic Versioning](https://semver.org/) (pre-1.0: minor versions may include
breaking changes).

## [Unreleased]

## [0.6.50] - 2026-12-15

### Added

- While held, the Mac keeps the builds the gate file's keep lines name
- Old cards keep their place for the stay on the Threads list and the new screen's old-cards section

### Fixed

- A stamp read on the loop lets the loop go between reads, and one fallback serves stamps and probes
- A follower reads its search copy's stamps off the loop, through the doc_head index
- Read the project folders in a bounded window, a long cwd's folder first
- A chat box that changes size while WebKit's layer release has rows out keeps the line read
- A chat moved to another session forgets the old session's cursor too
- Back keeps the Threads list where it was, and × over another panel leaves no step
- A Threads group head says a card his reply or choice greyed "handled", as the web does
- Keeping the timed cold loads never waits for another connection's lock
- A search waits for a loading model only when it will very probably be there in time
- A send's hold on the card ends after 30 s, and a long reply at the live end still follows the answer
- Enter in a card's Reply field holds the card's top, not the field's
- Only the start's first load is armed, and no worker load runs inside the file lock
- The store owns the boot load, so a server's first full load is off the loop thread
- A worker read can send its rows in parts
- The boot's task store load reads its rows off the loop thread
- A hand-off settled later reaches the overdue pass with no thread written
- An answered thread is not reminded again because a handed task changed status
- An open chat whose first read answered empty reads its turn end as a delta
- The list's keeper puts back a pull short of the end only on a commit in the frame its render began, the row not picked again and no scroll of the page's own since; a scroll of his between them is never undone, and a resize or repick keeps the end-only rule
- The list's keeper puts back WebKit's pull short of the list's end too, when a commit swaps a part of a card and no scroll of the page's own came since the render (his Approve: 57 px, his Follow up: 158 px)
- The focus after his box words follows his box by its key (a clicked Send in WebKit too), is never pulled back once he moves it, and the head's ring says handled presses apart
- His words from a box that join his question still waiting in another box put the focus in that box, by Enter and by a clicked Send
- The focus after his box words waits for the server's record of the box it was placed in, past its 3 s, on a busy page
- His clicked Send on a box puts the focus in his new box, the press read before the send disables the key and draws his words
- His Follow up from a box is a new box at the card's end at once, the focus in it, as main's rule says
- His wheel in a Threads list is judged where it began, before the list scrolled under the pointer
- The card he reads, cut by the list's top edge, keeps its seen foot when news changes its height
- The held field's box cuts with clip, not as a scroll container, so the stay's reveal brings a partly cut Undo wholly into view
- An off tool key takes its off look at once in its own rule, so no rule on a greyed card sets a transition
- A greyed card's quiet tool keys (the Watch eye, the layer key) stay without a fill when off, as their kind does anywhere
- A card held by his typed reply says "Can't be undone" beside its Replied in the tools row, where main moved the word
- A held decision's stay label is whole in its field's box, its tool keys wear the off fill, and the greyed rule weighs what main's did
- A held reply field keeps its height from his send till its stay is drawn, and an old card's Follow up says "Followed up"
- A session whose process is gone writes no "idle exit held" row
- Back closes a task opened beside the Org page instead of leaving for Home
- Anger left waiting past 8 awake hours is judged for its lesson only, never dropped unjudged
- A model that does not load is waited for too, and the cold-load estimate is the shortest of three
- A cold query worker no longer holds a search whose wait it cannot meet
- The borrow clock slack is 3 s, and a change one folder down has its own test
- A borrow record holds only past a clock slack, and the tests walk by a clock after their folders
- The strip's machine names take the link key's blue, as Settings' text links do
- A thread push taken before the server's flags closes its Threads sheet once the page turns Threads only, so the card is drawn once
- A restart is told once on a host's session
- Walnut's own wake=false notes go by the 15-minute hold
- The small keys of one line are one height
- A session kept past its idle exit says why, and a closing subagent's queue holds no caller

## [0.6.49] - 2026-12-14

### Added

- The older holds of a chat ask the one reader hold first, under a guard on every scroll write
- A history read's line names the step that held it
- After a jump to a message, that message stays where the jump put it (experiment chat_reader_anchor)
- A finished part that only says the work goes on is one light card row
- One hold keeps the line a reader reads across anything that grows above it (experiment chat_reader_anchor)
- A wording trial on half the tasks, and every judged turn logs its arm
- The leader sends net_survives_restart to each host in its member-list push
- Walnut-net can outlive a restart of the Walnut server, behind net_survives_restart
- Every finished thread card in the chat has a Reply key
- The settled close reads only his words on or about the card (threads_settle_seen_own, off by default)
- A call the cloud companion asked is not asked again from its host's note, and no step is left with no ask
- The client budgets line names the engine that drew the page
- Due held notes of a task held for the user reach a session its host runs in a quiet turn
- An ask made on the leader whose leader goes away mid-wait is asked again on the companion, and the command goes on
- Host.busy alarm counts every host call refused at a full cap
- One boot line per page load says where a start's time went before the console mounted
- Log every signal the process manager sends, with the target it reached
- The companion takes an ask of a session its copy lacks on the host's word, and a host reads only the host view
- An approval's asker ops leave a host's kept-local check while led asks are on
- Walnut-net 0.4.0 can outlive the server that started it, dormant until a server asks
- A tangent the reply marks apart gets its own card (threads_apart_own_card)
- An ask the cloud companion keeps comes back to the Mac as a read-only mirror, and its session hears the answer once
- The Mac relays a call on an ask the cloud companion keeps, instead of answering that its owner is unreachable
- A deploy's switch hands over when the running server can
- A server started beside the running one takes over its port (restart_handover)
- A port front, a door and a takeover for two servers of one home
- One log line per older page says where its time went
- Show notes that wait for a session's next message (experiment held_notes_visible)
- "On, as cards" is a Threads mode of the + menu; On alone reads the chat as before
- A message written while the session compacts says it waits for the compaction
- The cloud companion keeps the asks of a host it leads, and the phone answers them there
- A lead's MEMORY.md is its overview, at most what a compaction reads back
- The bridge hello says caller-proof-v1, as the trusted hello does
- In a task's chat, the part of a reply that answers a thread is drawn as that thread's card
- A plain worker's prompt leaves out the charter's bullets for leaders
- The card-line Threads rules keep only what a session needs every turn
- Clear all names only the cards drawn greyed and keeps off rows with a live Reply or Change answer
- Clear all on a greyed card lets every greyed card of its list go now
- ORG rules and memory, at most 20 of each per CEO, VP and Director, each 1 to 3 sentences
- A slow host history read logs the link's way there and its way back
- His follow-up on an open thread's matter joins that card instead of hanging under it (threads_followup_joins)

### Fixed

- Anger left waiting past 8 awake hours is dropped unjudged, a compaction may not drop a line's limit, a held lesson is said once
- A chat narrowed and widened back returns to the line read
- A jump lands its target in the room the chat shows rows in, never behind the card over its top
- The room line is said once: not past the limit, where the over line says it, nor beside a refusal
- The turn-end ask and agent_memory_read name the room a writer's own text has once kept lines take some
- The read's marks cover every wait, and the client's warn names the wait to start
- A search in flight when its index closes ends as any search on a closed handle does
- A kept reader's close waits behind the read in flight, and a read whose arguments cannot cross fails alone
- Read a search's coverage probes on a worker the index handle keeps
- A key that only goes somewhere stays live on a greyed card
- A card's Reply row gives back only the following it took, and a send with no answer stops holding the card after 30 s
- A card's Reply row gives the chat's follow back as it closes near the end, and a push down at the end resumes following
- The card times every card reads stay the same object while the chat's cards are the same
- Only the node's rows count as a thread's cards, so his own filed row never ends a card's Reply span
- A card's Reply taken with no id stops saying Sending, one Reply goes at a time per card, and pictures alone draw no empty bubble
- A card's Reply shows his words from his Enter, on their way, until the stored thread holds them
- Opening a card's Reply row at the chat's live end never moves the card
- A card's Reply span ends at its thread's next card in the chat, so one Reply shows under one card
- A card's Reply whose delivery failed for good says so, not that it waits
- A light card's badge says its own part's state
- A card's Reply shows under it from the stored thread before any answer
- A bubble read from the queue never moves the chat while he reads up
- A mic inside a field is a circle
- Only the doubled Chinese 'understand' is no receipt; the web reach guard keeps the settle seen switch out of the web build
- His act is never drawn on the card face as a question with no answer yet, and the pass over cards holding only his act logs its own reason
- His act in any form is no word left open, the chat joins only his act on an answered card, and a box act keeps a card answered only when nothing is owed
- A thanks typed in a card's box or the chat is his act, and a card holding only his act settles on the recheck pass
- Close the read worker's connection before its answer, and say when probes fall back to the loop
- Read a search's coverage probes on a worker, in one read
- A write waiting for the lock gives up once the store closes
- Copy writes compare rows as stored and wait for the lock off the loop
- Reads catch up on committed copy slices during a section
- A copy put that stops between docs ends cleanly
- The copy's purge re-checks each id's owner in its slice
- A host takes the search copy's bodies one doc a transaction, the loop free between
- A host takes the sessions copy's puts in slices of 8 rows, and checks a row's owner without parsing it
- A host replica's own writes patch its store snapshot instead of making the next reader scan every row
- A host's own-row ids come from an index of the judged rows, not from every payload of the host
- A reload in the middle of a chat comes back to the line read when its content lands late
- A word key drawn through a bare tag is the family's link key, and a phone rule no longer stretches the supervision card's switch
- A relayed reply names its session in the claim's own write, and the delivered event's session wins
- A reply relayed from a card above carries the session it was sent to, so the next full answer fills a question still owed one
- A cause told in a turn a notice or another task started is held when nothing was read since, and a mixed op's reading actions count as a read
- The stylesheet keeps a greyed card's live parts as the code does
- A greyed card gives the pointer back only to the controls of what is live
- Links in the words of a greyed card stay live
- A key drawn through a bare button selector is round, and the square-key count reads such rules
- A judged reaction on the card closes only on a bare line: a line carrying a result is news he has not read
- A done line's seen claim on a card his words reacted on is read by the seen judge; a pass closes it, a new request or no answer keeps it open (settle seen, review r3)
- A short new request on the card is no reaction to it, and a promise of more keeps the card open (settle seen, review r3)
- Settle seen own review r2: a consent with a thanks is a request, a whole reply under his act the Done check reads as no result settles, a seen claim counts once the seen check passed it, and the act guard finds doors by behaviour
- Settle seen own review r1: his act is decided once and kept as a mark every reader reads, only a thanks or a receipt is an act, a reply under it settles only when a done, working or waiting line in his session filed it while he was there, and a card waits while his act has no reply
- Settle seen own act check: the ask-at-end pattern has no backtick literal, a part under his act keeps the holding rule's shape, and the new answer reader is listed
- With settle seen own on, a bare thanks on an answered card is his act, not a request, and a card he reacted to closes
- The file viewer floats above the layer it opens over, and a file picked in its tree is a layer on it
- A file viewer is one phone layer on the layer that opened it
- A letter's actions in the Inbox reader are the card's option rows
- A wait whose caller hung up is not handed to the cloud companion, and the docs say what the 12 s measured
- A wait in flight to a Mac that went away reaches the cloud companion the moment it leads
- A light card is decided at its own end line and keeps markup words full
- The close rule the web reads no longer reaches the task store, so the web build loads no WASM token counter; a guard walks every web import into src/
- An older host's status event still backfills the model; reads judge by the answer
- Status events carry the model and the stop state, so panels read by what changed
- A session event reads supervision only when it changes whether the process is alive
- A send's status changes read no supervision of a session whose recovery is off
- A model-less session's send reads its record for the model once, at the turn's end
- A send reads its open chat's history and supervision once per turn end
- A key that opens a menu says when it is open, and a row's hover-only key stays shown
- A view switch while a kept place still lands goes to that place, never to the rows on screen
- Cli-fast takes in 420 of Walnut's modules again, not 509
- A held batched part is never pushed out by its words: the oldest keep a line naming their message
- An unreadable config sends the restart experiment as off and never fails a host's list push
- A hung walnut-net taken over is ended before a new one starts, and a version bump drops links once
- A borrow walk too big for one call goes on in the next, so one huge directory no longer blocks every sweep
- A Reply on a chat card he acknowledged shows under that card, wherever the server filed it
- A thread card is drawn whole, and a card of a merged or moved thread has its foot
- His Reply stays under the chat card it answered, the greyed card shows its Reply key
- A close-only ask ends its clause at the task, and his cited words may be one whole sentence of his, pasted as written
- A close-only ask names the task itself, never reads past a kind other than user_own, and cited words must be his in the record
- An ask that only asks whether to close the task never makes a card wait on the user
- A slim lead keeps its presence flags, the ratchet sees conditional and chained writes, and one count of sampled rows that differed
- The frozen store freezes all the way down, names the columns a sampled row differed in, and its off switch derives from the slim list
- The frozen task store's switch turns all of it off, its failures cost no reload, and a write samples what it judged unchanged
- The cached task rows are frozen, so a whole-store write tells changed tasks from unchanged ones without encoding all of them
- Leaving the phone layout closes and keeps the same layers whichever media listener runs first
- A bare thanks on the card fills no holding words with an answer owed on another thread; the web guard bans only the store's rule
- A part fills no holding words only while his question on another thread is still owed an answer (no thanks, choice, dropped delivery or answered question)
- The live card keeps the holding words' fill while it streams; the stray rule is read only at the turn's end, so in that one shape the words move once at the swap
- The live card fills no holding words with an answer to his question on another thread, by the store's own rule (heldFills, shared)
- A part spoken on one card for his question on another fills no holding words there; e2e of the owed shapes left (merged-in question, take-off by the node)
- The completed-task reason's words fit a list row
- The one-thread read of a completed task's card carries its reasons, and such a row offers no choices
- A completed task's threads are read for the lists above it only for three days, and its card there is an answer to read, never a decision
- A card he replied to in a lead's list stays listed there until he read its answer
- A row grows with its wrapped title, never squeezed back to its floor height
- /open-ref says it took its reference at the read, and a first run's writes are watched while it waits for the prefs
- A first run is drawn once, on the user's prefs, and a page that took a value off its URL is never mounted again
- A decision he replied to in its own field moves nothing while its turn runs
- Every thread card of a finished reply draws a foot
- A held copy that is gone is asked for, a refused copy is refused by its own version, and a page held at a compaction asks its host
- A held window copy needs every row up to the held one settled, and the host is asked before the copy loads
- A copy shown before its host answers holds only rows no later line changes, and a refused copy stays refused
- After a restart, a page's open and its first older page are answered from the copies on disk their side records vouch for
- A note dropped for a companion ask that is later lost is asked after all, and a note is matched to its own session's call only
- A kept-apart record with no title names its card only for its own session's turn, and in the chat only for a card of the reply row; a record's why that is no string names nothing
- A line's under= with apart= stores its reason on the card it places, so the same line again splits nothing; a kept-apart record's reason is checked where it is read
- A card with an open sub-card under it stays open, and opens again for one, behind threads_branch_keeps_parent; the day clock asks the same check, a node's refused close names the sub-card
- A session's sub-card under a card Walnut closed opens that card again, and the settle rule leaves a card with an open sub-card alone
- A reply line kept apart with no title gives his tangent its own card, and a line that stays says why
- A sweep finishes in its budget, never overlaps itself, never holds a host's update
- A client hears a session's death only after the lines it is still owed
- A range read this process answers itself carries its bytes, never base64 there and back
- A told direction notice is known by its id, and a host stamps every kind of its quiet turns
- Earlier-owed guards: the live card's ends read the turn's lines themselves (state only, listed), the filing rule and the skip reason are no sight readers, one import of the owed rule
- Earlier-owed review r2: the live card ends a thread by its newest line as the store does, a summary fills owed messages whatever session they went to, the skip log asks the owed rule
- The live card files words under owed earlier messages only once the reply holds the thread's answered or done line
- Earlier-owed review r1: a summary fills owed messages only with the reply as the card, a merged message is stamped against the thread's latest reply, choices and other sessions' messages are never owed, the no-message skip logs only when one is owed
- A full answer fills only his messages with no answer, newer than the thread's last full reply; holding words keep the old rule; the live card files the same
- A full answer goes under every earlier message of his still owed one, and an answer filed nowhere is logged
- The Done check's handed verdict always wins: the same line again is held and told no second time, a new wording is told anew, and the tellings no longer promise the next line is written as given
- A done line the Done check holds closes nothing, decisions and tellings to others are content, and a late undo takes off only its line's own write
- The turn's end waits for the Done check only inside its write's hold, and a late handed verdict takes its line off the card again
- Chinese holding words hold only as the speaker's own promise; asks of him and findings say more, and English work under way holds
- Holding words are read by meaning, and a Done check verdict of handed holds its line
- Review round 1 on the cut mark
- A write whose client left long ago is still marked cut at a stop; a plugin write's id is never held with no end
- A write a restart cut in the middle is never run again on the next server
- A quiet turn's own end is no work turn for the status reconcile
- A window read copies each line once, never the whole window again
- A trigger's check has host call places of its own, apart from its task's sessions
- The Turns view's Refresh and a plugin source's info key are the family's icon key
- What a chat draws late never moves the line a reader reads
- An open task's idle clones go: clean, untouched a day, nothing open in them, never its latest
- A message with nothing filed under it is owed when the summary's write answered other messages
- A summary answers only the messages its write filed parts under, and a finished hand-off is asked at once
- Only a summary that is the node's word on the whole thread answers it past
- On an answered thread the holding reminder never says to send the answer again
- A summary that only repeats another question's answer leaves a held question owed
- The status question no longer lists a thread answered after his last message as owed
- A thread the node answered after his last message is never reminded
- A rerun of the command never asks again a step he denied on the leader
- The retry of a withdrawal relayed for an ask asked again is armed by its own function and listed with the leader's clocks
- An ask asked again never ends the command's wait on the earlier ask, and a step denied on the leader is not left open as the new ask
- The restart resend hook is registered by the entry, so tests that mock the api client load again
- The plus key of a tier's heading and of a Tasks page group is the family's icon key
- A rule about the node's own project settles a text that does not name it, and "his CR queue" is no CR of his
- The stream-convergence sentinel never calls a reply of only card lines lost
- A stop for being quiet counts the time this machine was awake, never the time it slept
- A guidance line the node moved into its own ORG rules is kept, never asked back as lost
- The boot window waits for the triage subscribers, startServer no longer does
- Boot replay is opt-in, and the boot window is bounded per kind and safe on a full log
- A port front left with no listener keeps binding until it holds its port
- A boot window keeps every event for each subscriber that comes during the boot
- A call reset by a restart is asked again only with restart_handover on
- A port swap heads back to the kind it wants, and released waits for writes with an op id
- A start sent before the session runner subscribes is kept for it
- Each step named once, the loaded-tools save tracked, the lock's release never a false overran
- A version handed back after a handover is recorded as bad
- A request reset by a restart is asked once more when that is safe
- The port is shared only for a handover's window
- Stop work the stop does not wait for runs through shutdownWork
- A More key drawn by hand is the family's icon key
- The day's judge calls open by the hour, so a busy morning no longer spends the evening's
- A stopped session holding only a batch says it rides the next message, not that it starts in 15 minutes
- A lost line quoting the user is asked back whole, his dev rule frees a dev run, an edit dropping several steps of a rule is refused
- The direction batch is listed with the held kinds and batches, and reads a session's host through execHostOf
- Held parts with a message id are bounded in bytes; a stopped leader hears of direction now
- A leader between turns hears of direction to its workers in one batch, not one wake each
- Background work alone is no turn for held notes, and the ledger keeps each step's own time
- Walnut's own unbatched quiet notes stay capped and age out
- A held part with a message id is never pushed out by the fold cap or aged out
- The preload script goes into index.html through a function replacement
- A stored chat that IndexedDB gives late still draws before a slow server answers
- The Mac app opens the console before the server's login-session check, and starts from the cached page when the server is slow
- The start's review: global stylesheets preloaded, a last-refused browser shows sign-in at once, late prefs stay out of view
- Index.html asks for the console's chunks and stylesheets at once, so a cold start is two static rounds, not four
- A start never waits on the server for its first paint, and a slow server is never "Sign in to Walnut"
- An allow phrase also clears profile rules already in the file; CRLF front matter is left out
- The user's profile text is refused by the commit, push and land scans; tests that quoted it use invented words
- The decision merge line's refusal names its thread through a function replacement, so no $ pattern in the words expands
- A decision merge across the tree is told by name, a folded decision keeps the merge it rode, an answered and a decision merge line for one thread are refused together
- A decision on a merge line is the merge and its target's decision, one unit, read, refused and written together
- A state line carrying merge= is read as the merge, a decision on it lands on the thread it joins, the same merge line twice is one line
- A kept-local task's trigger is not changed when whose it is could not be read, nor by a caller the host could not prove
- A kept-local task's session pauses, resumes, changes, tests and deletes its own trigger while the leader is away
- A moved stderr mark reaches the registry, and a late-found death judges a wakeup by the last write
- A wakeup due when a CLI died stays pending across a restart, and a failed turn's stderr stays quoted
- Judge a CLI's death by the fold, keep its own exit code, quote only stderr after its last turn
- An adopted CLI that ended between turns is not a crash, and old stderr is not its cause
- Outside a wake window every job runs as before; a stop runs no held job; a reconnect pass reads the link it has when its turn comes
- A dark wake carries the window over, first turns go before second ones, and a job asks the switch gate after its wait
- A link never read is read at once after a wake, not spread with the due ones
- After a wake, background jobs take turns and the app's first requests are answered first
- Host learning's overview reads go through a partial index, so a count reads no payload
- A card held only for its place leaves once its thread is gone, merged or off the node's list
- Only the Threads list keeps a card's place past the timer, and a list with no frame asked cancels none
- A card he replied to keeps its place when the answer ends its grey, till his next input elsewhere in the list
- A card held only for its place keeps the same model when its row is read again unchanged
- A card whose decision box alone he greyed is drawn as at his answer, so words written on it meanwhile never push that box down under him
- A card he greyed box by box says Acknowledged over its own key, so the side rail's row never wraps at his last press
- His words filed after his choice stay out of the held card while only holding words are under them
- The held reply's one scroll write is its own box's, listed in both scroll guards
- Acknowledge n replies counts the boxes still unread and stays live while one is
- A held reply shows his words as the field showed them at his press with one Sent where the send key was, and its Replied goes to the card's tools row
- Clear all in a card's tools row takes the row's own tool look, no second style of the key
- A card greyed whole by its only box's Acknowledge offers Clear all in its tools row, and the guard draws every whole-card stay with one
- A held card's own read keeps only a row of that thread, so a merge never draws the thread it went into twice
- His answer to a letter, a Board choice or a held ask greys only its box while another box still waits for him
- A card greyed whole by its only box's Acknowledge says so where that key was and keeps its field and Snooze drawn, and a held decision's label keys take no row margins
- The held field's box takes the standard box's size, and the guards name the held rows' reader, the seen-at-press send and the stay field that draws no bubble
- A greyed box's label keeps the room of its Acknowledge and menu, so it fits the side rail's narrowest row
- A greyed box hides only its Acknowledge, and the card's Acknowledge all is drawn off in its place, so no blank is left above it
- A held decision lays his words in the textarea's own place and keeps one tree, so the field holds its height at his send
- His choice or reply on a card sends what the card showed at his press, so the server reads it in the same write
- His choice or reply on a decision reads every answer his card showed at his press, in the same write
- A press and a box's follow-up are judged on the rows the stay draws from, a held card's own read row included
- A card held for its place stays drawn as last read until the stay ends, also once the list no longer holds it
- A held decision keeps his words in the field's own box as he left it, the stay word where the send key was, and the card's height to the pixel
- The held decision's sent word is plain text, and its bubble is a listed chat surface
- A held decision draws its options and his words in place and its tools greyed, and the reply spec reads the card as production lists it
- A card held by his choice keeps its order and read marks as at his press, and the unit tests follow the whole-card rule
- A card he replied on greys whole, shows his words where the field was, keeps its options drawn, and draws the answer to his reply
- A hidden page draws no chat stream and reads nothing per push (experiment)
- The approval card's fold keys and the notes pickers' Back are the family's icon key
- An answered line whose turn's reply the answers job files next is not nothing to read
- The setup failure's own words join the no-answer sentence through clause()
- No answer from a host reads quiet everywhere, and a dial failure says only what it shows
- A host server check with no answer says so, never that the server stopped
- A reader's first older page after a pause asks its host nothing
- A host's answer of moments ago stands for the next read until the session changes
- A read whose copy on disk is late asks with the version kept beside it
- A history read joins only a host read begun after the session last changed
- "it's working" and Chinese "done, details later" are results, never holding words
- Words that only hold the work never fill an answered card, in English or Chinese
- The prune's read ahead follow-ups of its review
- The spelling lookup's follow-ups of review round 3
- Hidden Home's copy helper is written as the off-screen helper node the overlay scan knows
- A place held on screen across a move of hidden Home is never put back by it
- A page switch restyles and lays out none of hidden Home
- A step the person denied stays closed for every session of its task, a host's word included
- A host's word speaks for its own session only, never for the task
- The first thread's steps and the question map's keys are the family's icon key
- A reply of several text blocks is one row from a stream file's tail, as the leader reads it
- The status question asks a hand-off still waiting for its result, whatever its description
- A bus handler that starts in the boot ramp is marked boot and logs no growth line of its own
- A message sent to a busy session stays on screen while the leader is away
- The shared HTTP cache keeps nothing, so a response written just after Disconnect cannot outlive the erase
- A request's time leaves out the Mac's sleep, and three reads every wake makes run off the loop
- A trigger's history of checks and fires is written apart from its state, at most every ten minutes
- A held thread_create replayed with state answered and no reply opens working and tells its session, never lost to a 422
- The prune reads its batches' rows ahead on a worker, so the DELETE on the loop finds its pages cached
- A chat whose read the page limit stops is joined too, cut where a fresh read is cut
- The held line's under refusal names the session's card through a function replacement, so a thread id is put in literally
- Apart own card review round 1: only the first moved message loses its join mark, a held line's Stop trials run on the split made on a copy, the Done check reads it on its new card, a line the one-per-card rule drops is told
- Apart own card: the turn-end wiring lives in reply-card-apart.ts (reply-card.ts stays at 500 lines), the switch is listed as its own, the e2e seeds and tangent match the filing rules
- Four step and back keys are the family's icon key
- A reply row read from a stream file's tail is the reply as a person reads it
- A drag from the left edge of a pushed page goes back even when the app is busy as the finger lands
- The witness transport keeps its local serves through trackInFlight, so a failed serve leaves no unhandled rejection
- The phone's picture route calls the mirror download in the form its guard reads
- A picture whose host was away shows by itself on the phone once the host is back
- A task whose spelling lookup did not finish is synced again after 1, 5 and 30 minutes
- A stored text's spelling lookup keeps nothing it saves across a rebuild, and backs off after a failure
- After a rebuild, the tasks he wrote in are synced again through the task queue
- The refix pass reads each task right before it writes it, so an edit made while its spellings were looked up stays
- A stored text's spelling lookup keeps nothing it read across a rebuild, counts a rare word once an hour, and says when its worker fails
- The spelling lookups of a stored text read the vocabulary in a worker, and a word's own count stops at 101 docs
- A cause is judged by the words right next to its cause word, a hold is settled only by a read, a take-back or a whole reply written again, and busybox reads a line's end as one
- A cause the session gives is judged by where the words stand in its sentence, a read before a second hold is kept, and the person's next message ends the hold
- A cause told with nothing read stays on the turn until a source is read and the reply written again, or it is taken back; a cause asked for or called unknown is none
- How late a passkey watch went in is counted from the page's first bytes, not from the start of its request
- A stopped permit client sends nothing on any way, and a test whose witness serves outlive it fails
- Nothing of a stopped permit client takes a witness lock after its stop
- Answered with nothing to read, round 5: a status line's new subject keeps its line's state, and the store opens it answered only with something to read (else working, told nothing_to_read); the needs check is runtime again
- Answered with nothing to read, round 3: every answered open in tests passes its reply, a status line's new subject is never answered, the guard scans every open of state answered
- Answered with nothing to read, review round 2: words that ask him never fill an empty card, holding words are nothing to read, the writers scan counts a shorthand state
- Answered with nothing to read, round 1 guards: readablePlan is listed where line words become a description, the told text keeps its head, the op stays in its size
- Answered with nothing to read, review round 1: a line's own words fill only from an answered or done line, after its word checks, and a refusal is always told
- A thread never stands answered with nothing to read
- A turn end reads only the newer part of a chat the answer reader already paged back through, and pages by row place
- A key drawn as blue words is the link key's blue
- A busy Mac holds the build for 20 minutes after any wake, however old the waiting commit
- The chat reads a row's turn for the fold by one pure read, live and after a reload alike
- A watched turn folds its rows up to its last step as a reload does
- An empty older page from a host that cannot read the session no longer ends the phone's history, and one slow older page no longer sends the whole host to its tail
- A host builds the older pages of its session too, a tail row's time never comes from the clock, and one phone read ends inside 30 s
- A busy host session's phone page is the leader's own rows while the leader is away, and its fallback tail reaches the person's last message
- A worker shown separately keeps its line's place in its leader's tree
- A turn end reads the task as it is now, and a card line it does not read says why
- The held connection's path is read by the shared rule too (net-link-up.ts netLinkHasPath)
- A quiet walnut-net connection still holds a silent Walnut link, while it reads as not linked
- Walnut-net 0.3.3 sees a peer gone quiet in seconds, and a network change reaches it
- A live send's wait while the machine starved the server counts as the machine's
- An ORG rule's Edit opens with the caret after its words
- A composer's controls row drawn again starts as it was left, not measured inside its commit
- A picture nobody planned is asked for again too, and no reader of a session's rows gets a mirror slot
- A recording over the artifact cap by itself no longer takes the run's small files with it
- The applied-ops prune runs on a timer in batches of a few rows, never inside a write
- A decision line's reading a merge left behind goes only onto a kept line with no state of its own, so a working line keeps its hand-off; the hand-off's tasks are capped on every path
- A hand-off's words are read message by message, by its whole window, at both part doors, and never for a decision or close line's words
- Words a line with no state files in a turn that handed his request on are holding words, as the whole reply is
- A row that comes under a resting pointer by itself is not taken as the one he points at
- The turn and the node's change read a waiting message by the held fact
- The fold hook reads whether the session runs on every render, never on the right of a condition
- A held card lets go after his press ends, never under it, and keeps its height through his own acknowledge
- A card keeps the height its live words drew past the swap, until his next input in the list
- An open card stays open and keeps its room and group through the swap, whatever word its answer ends in
- A card reads only whether its session runs a turn, not every status write
- A waiting message counts for the turn only on a card it made Working
- A turn is live words, or his message waiting while the session runs
- A card open when its answer is written stays open in its place
- An older page's size probe holds for the whole page, and its line says why a window missed its copy
- Opening or closing a chat's Threads no longer draws every bubble of the chat again
- A task's Threads view shows at once: its first cards in the click's frame, the rest a few a frame after
- A 10 px corner on a row, a popover, a round key or a field is its token
- A card being written that the agent has not placed stays in Pending triage
- Incidents, browser evidence and the exit trace are kept across a reboot
- The relayed call's deadline counts awake time, and the hand-back tests' five fixed waits are listed with their reasons
- A companion that went back to an older build is told so in the same drain, and a full host journal hands the telling back
- An ask the cloud companion keeps cannot hold the Mac's own asks back, lose a state, or be taken by an older companion
- An older page reads only the bytes before the page the console holds
- Space SQLite checkpoints on Apple silicon, count their copies at the memory-page cost, and name a burst minute's writer
- The web's closed record names the close Walnut made from his reaction
- A chat card takes an answer by its words only inside its own turn, on the session's clock
- A chat card matches only its own turn's answer and stays greyed after his close
- A chat card his press closed stays greyed as acknowledged
- Every thread card in a chat says where it stands
- The long-scroll UI test reads the stub before XCTUnwrap, so the UI test target builds again; a guard finds an await inside an XCTest assertion
- The ledger starts before anything at boot that moves a message, with its sender teller in place
- A silent host network link waits out an outage, and a reconnect says what is true after a wake
- Words above a merge line with no opening are drawn as that thread's card in the chat
- Held notes say once, in plain words, when they go on their own
- The trigger push reads the test stand-in synchronously, so a reconnect's first pushes are not held behind a module load
- The timeline's auto-load state lives in the controller, not its delegate extension, so the app builds again; a guard finds stored properties in extensions
- A session hook's timeout counts awake time, so hooks in flight at a sleep are not cut at the wake
- A hand-back writes its answer last
- Never hand back a stopping old version; a switch waits for a handover to settle
- A leaving mark only for a stop that is going; no released after a stop that threw
- Only a restart's close says 1012; a socket's calls after its close frame are dropped
- No planned-restart marker where nothing serving stops
- The handover retry goes the way the first try went, and not while reads are suspended
- One owner of the home at a time, and a gate that cannot end the process
- The hosts hear the stop notice before the quiesce; the guards know the handover
- Every stop of a serving server writes a fresh planned-restart marker
- A server restart closes page sockets with 1012 and the page retries every 250 ms
- A send the runner took before it stopped delivers nothing once it has stopped
- A parked row that waits for a person has an end, so delivery.stuck rings only for what Walnut still means to deliver
- The answer reach file's writes run one after another, and its test waits on the last one, not on a clock
- A 6 px corner is the scale's 8 px (a row, a small box), round or 4 px
- The chat tells the raw read where its window starts only while something reads
- The chat's raw read reads only the rows its window draws, and a failed or empty page gives up only its own rows
- Every reply the chat holds gets its written text, also the ones an older page brought
- Every label that moves each second reads the one second clock
- An opened part stays its thread's card when the reader refuses its end line
- The chat draws each part whose own end line reads alone as its card, whatever the whole reply's read refuses
- Work a history read starts after answering gets its own deadline
- Held notes line starts its time words with lineStart, its live region holds its close
- Held notes meet the repo's guards
- Held notes line and list read the 15-minute rule
- Held notes list has a deadline, riding rows stay strings on disk, nothing new with the flag off
- Held notes never read as none when the store cannot answer; own finger targets; "N held notes"
- Held notes line says when it cannot read, uses the shared fold, one left edge, titles wrap
- Held notes line hears every change, lists only what still rides, needs the leader on a replica
- A host session's row keeps its words, and its pictures load by a request of their own
- The view search has the list's keeper read its place again, instead of letting it go
- The view search tells the list's keeper when the field opens and when it puts the list back
- A long session's phone page reaches its older rows while the Mac is away, and scrolling up loads them
- On keeps nothing for the task, the cards choice follows a saved mode, and the row needs no other experiment
- The parser version is written again for the answer-once change
- The turn's unread refusal keeps the shape the turn-end filing guard reads, and the turn's place readers are listed with why they join no words
- Words joined into one line keep the turn's order on the card, interim words meeting the target's decision or close line are dropped in silence
- A merge line claims its target's open words only when read as a card, words a reopening gives it are interim, an earlier message's lost words are told, a refused merge says where its words went
- A merge line closes its target's open words only when no later line of the target does; one rule lands a merge line's words, merged, done before, refused or across
- A merge line standing in its target's open words closes that pair, so a follow-up joined that way gets the turn's answer; the guard covers it and a worded merge across the tree
- A worded reply's words are filed once beside the target's own words, across messages, and told when they cannot be
- A worded reply files its answer once on the thread his message is on after the turn's merges, whatever lines it carries
- Riding a daemon restart keeps to the call's own time
- Chunked uploads always yield, start their clock at the first chunk, and are judged chunk by chunk
- A waiting caller's answer goes ahead of a big upload on the paced bulk connection
- A held-notes row never goes as a normal turn for a task held for the user
- Due notes to a task held for the user go in a quiet turn, resuming its stopped session
- A new left-out.md names the part just renamed, the compaction copy drops repeated pointers first, and a read of the end starts at its block
- Left-out.md takes every line each write, the route answers files whole, and an agent's read shows the end
- Walnut's pointer lines count in no MEMORY.md size, left-out.md stays bounded, and the write itself keeps every line
- The compaction note leaves a queue error in view and promises no instant read
- The compaction note reads the session's compaction, not a hold on each row
- A test standing in for the daemon pool arms no real daemon
- A write of a chat's task no longer makes a new reply host, so the chat is not drawn again
- A held pool's capture times an open by another process, so a slow kernel open is told from this server's own pool
- A split rule settles only the kind it names, ask-first clauses are no step, and the held-lines note keeps his quotes
- The reopen window of a status line is judged at the write's time its caller gives, never a clock it reads itself
- A status snapshot reads only the status fields, never the whole row
- Older pages of a remote session ask its host only for what is new
- A restart keeps each check at its slot instead of running it early
- Review of the clause edits: bounded uniqueness, a memo, cut lines never paired, edits keep their line across a part cut
- A reworded instruction line is told as the clauses that changed, old → new, never the line again
- Due notes reach a task held for the user only in a quiet turn; tells keep their hour
- A held note waits at most 15 minutes, or until 10 wait
- A host's rows frame reads only the host's own rows, and an unchanged row is not read again
- A host-held clock's slot is judged missed only once its host can have reported
- A route refusal behind the gateway's catch-all reads http_<status>, never internal
- The left-out pointer takes its room in a move, is never weighed as a left-out sentence, and the tests read it
- A MEMORY.md rewrite never loses a line: what it leaves out goes word for word to left-out.md
- The menu symbols read at launch are held, read at user-initiated priority, and the ratchet reads code only
- A long-press menu's symbols are read at launch, so the press under a cold catalog is not a tap
- A settle the route refuses is a coded refusal (404 not held, 400 bad request)
- The settle route reads its message id as one string
- A message stuck on its way rings an alarm, and a held note can be settled by hand
- A drained hand-off's refusal rides as Walnut's own note every released phone app folds, a thread already with the worker's lead is no refusal, the drain's ledger row goes in before the notice
- The turn end waits only on its own host's drain and asks it synchronously; a drained hand-off already on its target says nothing, a real refusal rides the next turn, a late one is only logged
- A drained host hand-off holds only the words that waited before the send, runs once per message, tells a refusal, and keeps bounded words
- A start continued on its host hands its thread on at the drain, a late-drained quote keeps its send time and settles once, a replica runs no drained hand-off
- A send a host delivers by itself hands the caller's thread on when the Mac drains its record
- Opening a tree page no longer restyles the whole chat column
- A sheet's first full screen on a page no longer restyles the whole document
- Only the turn's end gives a chat card's answer time, named turnAt
- A chat card finds the part its turn's end filed after the reply row
- The accent tint is the token everywhere, not a mix of each view's own
- A picker's current value is the shared picked row in seven more pickers
- The live session scroll check measures the panel again until its layout settles
- One room rule for MEMORY.md on the Mac and a host, said in sizes, and a retried move lands its lines once
- An over-limit MEMORY.md never sticks, and no kept word is lost
- A history read never waits for a host; a row gets its picture in place when the file comes
- The parser version is written again for the closed-thread lines change
- Closed-thread lines review round 3: a needs or done line on a thread he closed is told once, a session's thread_update meets the settled rule whatever its caller kind
- Closed-thread lines review round 2: a reacted close opens on news, reopen never passes his close, under= on his close told once, thread_update follows the card line's rule
- Closed-thread lines review round 1: a branch never opens its parent, a bare hold stays the latest line, one reopen write and one window, a thread he closed is refused once
- A line aimed at a thread Walnut closed by itself opens it again, never lost
- A full cap is one warn line per caller, host and cap each clock hour
- The working lines' clocks tick in frames of their own, not four in one
- ORG rules panel names its 9,000 character room and says each session is told when it starts
- ORG rules panel names its node while it scrolls, fades rows under its pinned parts, says why a full list's Add is off and who is told
- A card his own stay lets go leaves no Moved to line
- A session's whole history the leader already pulled never crosses its host's link again
- A threads read that brought nothing new still stamps its start, so live words held for it are released
- A new turn's live words on a thread take their own first stamps, never the last turn's
- The page orders a threads read against the live words on its own clock, never on its server clock estimate
- A send reserves its Threads filing before its message is queued, so a read made before the commit waits for his message
- Live words on a card wait for one threads read begun after them, so they never move when his follow-up's row comes
- A card being written draws its head as worked on from its first live frame, whichever feed came first
- His question sent while the words are written never takes them from the one before it, whatever the page read first
- A card stays listed after its end line until the stored card takes its words, not only while they are written
- The card's own live row is drawn by the entries' one drawer, and the guards list it and the store's filing beside a queued question
- The live words show once on every card, filed by the store's one rule, beside an unread description, and the card stays listed
- The live answer finds the message the last turn answered by the store's one rule of a message that still waits, not by reading the holding mark itself (two reader guards named it)
- The live answer goes under his messages after the newest one a result answers, as the store files a turn's messages
- The live reply is a typed row of the card's row models; every other reader gets the stored thread, and the stored card takes over once it holds the turn's write
- The stored card takes the live words' place even when the card was drawn only after the write, and the live row keeps the stored row's key
- An answer written while his next question waits in the queue keeps the card at work and that question in its box
- The room of Acknowledge n replies keeps the size its row takes with the key, never sticky
- The live answer is never older than what its thread holds, so its box is the newest as the stored one is
- The live words' guards read RowWords as the reply box, and the stream's end line is read only by the live card
- The live reply is the stored entry, built and drawn by the stored entry's own code
- The same latest line written over new words takes their time, so the card still shows it
- The live reply is drawn where the stored answer stays, so the hand-over moves nothing
- A card in a chat reply reads its badge with the chat's backing node, and the card guards class its key, head and read write
- The chat card's stay label says it offers no Clear all, and the parser version follows main
- The chat card sends its patches inline, and the ack-line guard lists the card model's reader
- A chat card acknowledges only the answer filed at its row's time, draws no reply cut per question, and says a refused press
- A task that becomes a leader hears the charter's leader bullets; the card rules keep what nothing else says in time
- A tapped routine row stays where it was while it opens or closes
- A running host is not read as checking while Walnut tells whether it is this computer; the soft pass's comments say what it keeps
- A config write's pass leaves a running host server running, so the leader keeps its session channel
- The Tasks page's project rail is the nav item
- A stopped session moves onto its current prompt at its resume, and the refresh records what the spawn ran on
- Every task session 4 KB or more behind moves onto its current prompt after a compaction
- A move to and from Home draws no chat history
- An ask made on a host while the leader is away is kept, and the session is told to ask again when it is back
- A type check under node gets an 8 GB old space
- A path that continues an expansion is not a file at the host's root
- A relative image name is rewritten only after the host had its moment to answer
- ORG rules design review: Keep is the default key, the panel keeps its X and Save in view, a sessionless Director has a visible key
- Going full screen and back no longer restyles the whole chat
- The words of what is on read in the text-safe accent everywhere
- A relay refused with no API answer behind it logs its own words
- A sent picture named by its bare name is this machine's picture, not a file of the host
- The live card reads under with apart only with the phone's port, so the shared card-stream cases stay what both readers give
- A card its node closed keeps its note readable: no Clear all beside Reopen
- Clear all is measured on narrow rows and left off a greyed box's foot, where it does not fit
- Clear all keeps a card whose write is still out, says its visible words first, and focuses a card that stays
- ORG rules store lock is listed as Walnut's own; the box's dirty callback is a lean callback, not state
- An ORG rules item's source is set where it is built, not written onto it
- The org-rules hint keeps within 9,000 characters, rules first; a rule has no source
- ORG rules final review: comment marks refused, a rewritten item is a new version, any Director's task menu opens its lists
- Org_rules is a read of Walnut's own state for the readback check
- ORG rules edits name an exact item version, the dialog keeps focus and asks before dropping words
- ORG rules review: bounded hint, safe edits by number, replica reads need the leader
- A host keeps each read's newest delta bases, so live sessions' polls never push out a quiet one's
- An open with less than a window to show gets the history copy the server holds within 400 ms while the host's read goes on
- The task label hook claims its id in an effect, one memoized callback as pinned
- In WebKit a change on the page no longer restyles and lays out the whole page
- A tools.list asked again in full is answered stopping while paused, and a dropped resend ends as an unanswered relay does
- The daemon's own relays still go during a handover's pause; only callers' calls are answered stopping
- Nothing of a waiting call leaves once the daemon pauses for a handover
- A read or a waiting call at the server no longer holds a plain handover, and the refusal names each relay that does
- A host stops its own idle sessions
- Ids claimed before the task lookup is ready are looked up once it is
- A pill drawn before the task list loads gets the task's name when it arrives
- A picture sent to a session its host runs is copied there first, and the leader's own picture renders
- A kept host answer that changed is appended to its file, not written whole again
- A folder's or project's Pin to row is the task menu's chip
- An experiment's switch is read by its id, not by searching the registry
- A queue list that is not the whole line neither delivers a send nor drops a row
- The leader being away is no refusal in the loops that wait on a person
- Hidden Home's task list is held while away, and a task row's pieces read their own rows
- A host network try refused as busy after its update became overdue asks again within minutes
- A tick's and an overrun phase's running time counts awake time, not sleep
- A loaded skill's text is a step of its turn, so the words before it fold with it
- A restored session nobody writes goes back after a day, and each restore names what asked for it
- A turn that ended while the page replaced its stream keeps its streamed reply
- Restarts 30 minutes apart, only the Linux files hosts run, and no build in a wake's rush
- A runtime tree keeps what its unpack took, and the server's start log reads it there
- A leader's batch of his words below keeps 20 messages and goes at 20, not 12
- The parser version is written again for the follow-up joins change
- Follow-up joins review round 3: a join carries the answer already on his thread, the per-turn hints name separate_reason, each line reads the file its earlier lines left
- Follow-up joins review round 2: tool text as before with the switch off, only plain lines join, a parent's own words keep the branch
- Follow-up joins review round 1: a branch of his message's thread is read as its merge at the door, no hold to the turn end
- A task write the Threads do not name no longer draws the Threads list
- A card's draw writes each time, places approvals and folds reply words once
- The idle exit and the live limit hold on every host
- A host's own call that names no session stays on that host, never forwarded with its in-process credential
- A leader's batch of his words below goes on its own after 4 hours or 12 messages
- A new build's runtime tree takes the files an earlier tree holds unchanged
- A host found current ends the busy rows of every name of its server, and the settle check only reads the overdue clock
- A server's update clocks carry over between its names, and a file build's wait never cuts the busy steps
- Two host names of one Walnut server update it as one updater, within its bound
- Every click is measured: its first frame drawn and its work settled, named by what was clicked
- A restart no longer resets a spaced write's gap, and session views and session search documents wait 30 minutes between writes
- With no routine the page says "No routines yet" once
- A reconnect that brought nothing new keeps a chat's blocks, saved messages and workflow progress
- A Walnut read counts the same through MCP, the CLI and a host's gateway
- Every argument refusal says what the key is, and `full` reads as `_full`
- The server's dated log is written in the kept log dir and linked from /tmp
- A reconnect read that brought nothing new redraws no task list reader and no thread surface
- Only a merge, a move or a split asks the wide lines read
- A merge, a move or a close reaches every held reply's line, not only the current turn's
- While Walnut is in use production restarts about once an hour, and no commit waits longer than before
- A host's sessions hear the user's Reply language and language for other people
- The Passwords page's side list is the nav item
- A run no longer stamps the job's definition, so the definitions file is written only when a definition changes
- A stored session row is updated in the columns that differ, and a host's channel position where it is
- A read of a session its host runs no longer waits out a leader that is heard but not answering
- The row the arrows are on has one look in every suggestion list
- After a turn's merges only the plain state line of a merged thread moves to the target, without its title
- A merge-only line no longer drops the turn's earlier answered line for that thread; the kept line is written on the merge target
- A paced upload's bytes keep its path in use for the links that share it
- A shutdown cuts only the reads still open after its drain, just before its sockets close
- The shutdown, not the pause, answers a read still open, and its own late answer goes nowhere
- A read an update stopped waiting for is answered the drain's refusal, so every caller asks the next server
- Every bulk upload over a host network link takes the uplink's one pace
- A host's update waits only for work, never for the leader's own reads and polls
- Memory pressure takes an idle dictation model, and the boot prewarm loads none

## [0.6.48] - 2026-12-11

### Added

- A whole answer of a read that held a version says why: the host lost its base, or the leader's disk copy came too late
- A Pure leader switch per task: it plans, decides and hands its work to subagents and subtasks
- The side bars open full screen: the Agenda gets a Full screen key, the Scratchpad's opens the same sheet beside the rail
- A node's Threads on the Org page show its reply as it is written
- The live card reads update, continues, replaces and under lines as the server's live card does
- The live card reads the line's word on its reply (update, continues, replaces, under) by the shared read options; the shared card-stream cases change with it, so this lands only with the phone's port
- A node holding a pile of old answered threads is asked to clear it
- Agents are taught the line's word on its reply: one rule sentence, the request number and update in the note on his message (threads_reply_said, off)
- The Threads search in the new Threads screen opens a hit as its thread's page at the request found, and the search's end gives the list back where it stood
- A card line's place for its reply that the turn's end would refuse holds the turn once at the Stop hook, checked by the same validateSaid on the threads as they stand (threads_reply_said, off)
- A passkey watch that went into an agent's page after its scripts began leaves a record
- A card line's place for its reply (continues, replaces) is checked by the server and applied; a refused place is dropped, its reply filed by the rule and the session told once (threads_reply_said, off)
- A completed task's answered threads close into Done by themselves a day after (experiment threads_complete_task_closes)
- A card line may say state="update" with threads_reply_said on (news, read as working by every reader), and every card line reader takes its options from one place
- A card line's own word on its reply's kind reaches the requests layer through every door (threads_reply_said, off)
- More than three finished closes in one read draw one "N moved to Done" line
- A closed row says the node's reason for closing a finished thread
- A node closes its own finished thread with its reason, no click of his (experiment threads_node_closes_finished)
- Measure a page switch in real use (pageSwitch, 1 s)
- On a phone, Threads only mode's search key sits in the top bar before its menu
- Threads only mode searches its threads too, and the guard counts each list
- On a phone the Threads view's search field takes the bar's row
- An agent's Threads view searches its own threads, with All agents beside the field
- The thread request, its rows and the opener take one Threads view's scope
- The thread search takes a scope of one Threads view, applied on the server
- A reply shows a thread line for each thread its turn wrote
- A reply's row learns which threads its turn wrote
- The new Threads screen shows sub-threads: a Parent line that opens the parent, a parent's sub-threads, a one-click Tree, and Branch out on a request and on a reply card
- Branch out: a later request, with its follow-ups, splits into a sub-thread under its thread; his words from one reply open a sub-thread that records where it started
- A box his choice left unread keeps its card listed and counted for him
- A choice on a decision reads the decision's box only, behind threads_choice_reads_box
- The new Threads screen keeps Watching and the chat's thread line in all three places it shows: Watching first with its order and drag, a thread line opens that thread's page
- A corrected answer names the reply it replaces (replaces), so only a real correction folds an earlier answer
- The new Threads screen behind its own switch: requests by status under their threads, replies as named cards greyed in place, Acknowledge by reply name (threads_request_view)
- Undo on a box or card greyed by his Acknowledge
- A second index can embed with another index's model, its rescore read in that model's worker
- The Home panel's search offers a Threads filter that opens the thread
- The phone search shows a Threads group that opens the thread
- Threads are searchable, one document per request, behind threads_search
- His choice on a decision holds the card greyed in place for the stay
- The parent line reads "Parent:" and its title is always a button
- An Undo key on a box or card greyed by his Acknowledge takes that one press back on the server
- His Undo of one Acknowledge takes back exactly what that press changed, where it still stands as the press left it
- A session switch keeps the chat's scroll box (experiment stable_chat_scrollers)
- A card that asks him to decide is read once more for the reasons behind its pick
- One matter, one thread: an agent's open about what an open thread already names is written there, a decision about it is sent there, and an older reply never answers a newer question (threads_one_matter_open)
- A flagged feature counts as delivered only when its flag is on for the user
- A readable title and summary of his long or other-language request, in his reply language, faithful or none (threads_request_readable)
- Holding words with real words are read only by his own act on their box
- A leader holds its tasks' threads and hears his words on them in batches (threads_below)
- One stacked row for every mail list, quiet heads, and a route line only when it says something
- A card drawn as boxes with two or more own Acknowledges adds one for all of them
- Numbered requests and named replies under one write layer (threads_requests)
- A worker's leader hears when another leader directs it
- An acknowledged card stays five minutes, as on the web
- A shared task service gets a task's notes, summary and log with codes and passwords masked
- Any words of the node have their own Acknowledge, as the server's one rule reads them
- Holding words he can read get their own Acknowledge, as the web does (threads_holding_ack)
- The Mac sandbox denies writes but the run's own, and S5 proves it on a decoy

### Fixed

- A link cut before an update's launch is a postponement, not "update failed"
- Cc-ab picks its first binary with sed -n 1p, not a pipe into head under pipefail
- Review round 2: a confirmation dates what the build read, the refreeze check reuses withConfirmedAge, and a unique-key clash is logged
- Review round 1: edited task rows keep their rowid, the race is tested with the cache on, and a confirmed tail's age reaches every reader
- An untrusted task-store shadow diffs against the stored rows, and an unchanged transcript tail is confirmed, not rewritten
- A new task's mode pill names no mode before Claude Code's settings are read
- Phone logs live in the kept log dir, not in /tmp, so a reboot keeps them
- Walnut-net 0.3.2 runs Cubic again, and the Walnut server passes Cubic to the walnut-net it starts
- A host reads the user's profile from its copy of the Mac's USER.md
- Hidden notification cards wait for the store's next write, with a journal beside it
- The history walk reads each row's words and Walnut's notes once, not on every pass
- A chat's render asks the selection its type first, so a caret or a focused text box no longer makes Chromium lay out the page
- A host looks up a delta base only for an answer that can be a delta
- A write during a load of a kept answer also stops the load noting its version
- A kept answer's version is noted only when its file surely holds it
- The slow-join wait is decided beside the polled ceiling, and its test ages the read instead of the clock
- A kept host answer is never written again with the version its file holds
- A window inside a session's file answers the same however far the file grows
- A page's delta poll joining a host read known slow answers by the shorter ceiling too
- A poll that joins a host read known slow answers by a shorter ceiling
- A host's delta bases keep the order its leaders confirm, and name their hash
- A host's `same` for a copy evicted mid-read keeps that copy again
- A host's delta bases outlive a restart of its server
- The user's own words reach a running session minutes after its last notice, not hours
- A host's update pieces outlive builds, and link slices that overtake each other resume in the part
- A file written over a host network link yields the uplink, and a daemon update's delta resumes across builds
- Kept hidden Home only in the Mac app; a peek open in Home ends as it leaves; review round 2
- The scroll box experiment's help line fits in one short line
- Kept hidden Home only in WebKit, its top layer and away sheets taken out; review round 1
- Hidden Home keeps its scroll boxes in the Mac app (experiment stable_chat_scrollers), with a census of the boxes the page lets go
- A merged thread's marks go to the thread the merge keeps
- A reply keeps its thread line when that thread is merged later
- A same-daemon look begun before a link moved process neither splits a pair nor restarts its mismatch clock
- The Tasks table's picks are picked rows, and say so in ARIA
- A stream frame reads each call and reply text once, not every row of the chat again
- The threads route marks an answer the node corrected since as hold_replaced, so the phone draws it once
- A busy Mac and an in-use Walnut hold a commit counted from that commit too
- A turn's end mark replaces only a mark of its own reply row, and a line the store refused is not listed after a throw
- A turn's card lines are marked quietly, once per turn, and listed after a merge, a close or a throw part way
- Every card line a turn accepted is listed on its reply, whether or not it changed the thread
- A failed tier's log is read only once its job finished, and a tier that names no test says so
- A restart's first vector pass waits five minutes, out of the boot burst
- The calendar's time scale keys are the family's
- The thread check's held write is one value, not an error class without a code
- The engine-row guard names the one reply walk, and a read holds every message it was read for
- A turn's end counts a message by every chat read for it, an engine error waits two hours for its resend, and the count reads a turn's end by the answer's own walk
- The give-up run-out test waits for the write that holds the give-up before it edits the file
- A letter note and a turn an engine error ended are never over by a later chat turn, and a message given up no longer sets how far back a read goes
- A turn's end counts a message once its own turn is over, not only when the chat is at rest
- No filler that turns an approval into an ask reads as a reaction, and a late result after an old open work keeps its place by design
- Update is one of the card states and the place sentence names a late result, measured on the session model: 204 bytes where the earlier form took 221 (threads_reply_said)
- A late result whose line names no request is filed under the request whose work it carries on, not his newest (threads_reply_said)
- His acknowledgement or thanks in either language, a short mix, or with a tester's label is an act, never a numbered request with a reply box
- Rendered and Match case are the family's on/off keys
- A host file beside the running build is gzipped in memory, not copied into the cache
- The last four help lines over 120 characters are one short line
- The thread check's record is written at most once every ten minutes, not whole for every change
- A slot rewrite corrects only its own request, decided by its source, so a sibling rewritten twice never hides the earlier message's answer
- A corrected answer is history on the old card only with threads_reply_said in force and only for the reply its slot was filed as; a restatement needs the same words too and never moves an answer he read
- The line's answeredNone comes from the turn's one hisInTurn read in cardLines, and the earlier description is read once
- A replaced answer is drawn once, and a result said again in a later turn replaces the answer it repeats (threads_reply_said)
- "this is what X checked" is a relay, and this turn's used-up look commands are no reason
- The parser version is written again for the turn rule's change
- The drawing pad's tools are the segmented control, its keys the family's
- A host replica adds no notice of its own before the leader's record of a compaction arrives
- A sender told its note did not reach its reader is asked to choose, never told "not a request"
- A kept host answer is written to disk once an hour, not twice around every restart and every five minutes
- Every model call Walnut makes on its own asks another model when the safeguards stop it
- Home's row numbers are not inherited, so a new column restyles the row, not every chat
- The ask to make room names the lines quoting the user, and the step check's version moves to 11
- A reconnect no longer fetches back the views the last prune dropped
- The Health fix row's help is one short line again
- One of a few view modes is the segmented control, not a set of pressed keys
- The nothing-wakes note reads the pending report after its wait, not in the pass's tick
- The nothing-wakes note waits for the report of the turn that just ended
- A folded top or a bar-only Threads view keeps its live words
- Only a person's message cancels the turn-end status question and summary
- The search index's file sweep writes its documents in batches, and an index that started empty is built once
- The spawn pool check's streamed child has an error listener on its stdin
- Only a stream whose reader stopped gets its delivered bytes counted as one piece
- A start answers before its catch-up replay, never after it
- A catch-up replay that cannot read its file answers the attach with an error
- Held lines go unless a replay sent them, and a failed attach answer is logged, not thrown
- A replay's attach answer leaves the command drain, and a session's exit waits behind its replay
- A reconnect's catch-up replay goes a piece at a time, and commands and pongs no longer wait behind it
- A link's port and terminal streams share one room on the daemon
- A stream whose reader stopped stops counting against its link once a later piece is acked
- The page's text boxes are fitted together after a commit, not one layout each
- The settle e2e waits for the second answer's read before the switch sweep, which it raced
- A message that gave up is not counted again, and the reach file is written compact and only when a count moved
- Page reads and turn ends give a message up on their own counts, so a reply written while the page is open still reaches its thread
- The answer reader reads the page before the one that reached its start again, for the turn's opening line
- The answer reader stops paging at the page that reached its start, keeps its give-up counts across restarts, and reads a chat once per pass
- A late turn end that took a message during the Stop continuation reads both its lines
- The chat reads a turn's end by the server's one rule
- A line the CLI put in after a turn's reply is no word of the turn
- Threads list stay review round 1: a changed snooze time undoes to the old time, news on a card drawn live lights its group's dot, an Approve greys only that approval
- On the Threads list his Follow up and Snooze grey the card in place for the stay as his Acknowledge does, and a field he sent from keeps its height under the grey
- A thread document the index refuses takes none of its batch with it
- A notes or thread index built from empty writes its documents in batches
- The task and session lists, a session's view and the thread check counts are written at most once per gap
- The usage index, a server's copy and the registry are not written whole for a small change
- Quiet check lines share one write of the state file every five minutes
- A new build's host file, companion package and plugin bundle reach the disk once
- The View panel's values are the shared Chip, its sections the shared nav item
- The minute reader of the snoozed rows keeps no render alive
- Start short-lived children off the event loop
- A completed task's card closes though what he read is unclear
- A held job read leaves its host the time its answers take, and a late answer is a slow host, not a lost one
- The on row of a kebab menu is the shared picked row
- A new routine never takes the id of one already in the store
- A new note takes the caret again; hidden Home is no longer skipped with content-visibility
- The line's word on its reply, review round 1: the note's number found on a slice of the node, never its whole file on the send; the rule writes state="update"; a needs line's continues is refused and told; a new thread's number reads once
- Reversioned: a task's Threads block that withLayers or withNodeCloses rewords gets a version of its own words, so a running session is told; promptInputsKey reads the node-close, requests and reply-said switches
- A search hit in the new Threads screen aims at a request only on its own page, keeps the page drawn per node, drops its ask when the search ends, and gives back the page he stood on
- The kept host answers folder is in the home manifest and the transcript archive sites list
- After a restart, a view whose file already holds the rows is not written again
- A reconcile of a note nobody changed writes nothing, and a touched file no longer re-indexes its body
- A slow tick warns on its own time, never on a loaded host's answers
- Approval snoozes are judged on the minute clock, not the wall clock at each draw
- A chat's window restore reads its box only for a place to put back
- A select over the whole task list keeps its answer while the list and its deps are the same
- A card its node closed as finished stays greyed in place saying who closed it, why and where it went, with Reopen, on the list's one clock
- A test server on a copy of real data clones its stores, and no longer writes them whole
- The unbound-copy refusal sits after the background-upload refusal in sendOnce, apart from its comment
- The pace ratio is unknown until a whole copy went, and a test sees the next copy wait
- A host copy sent as what changed is paced as the whole copy it stands for
- Review round 3: a moved Walnut's delta is its own, a read probe hears the lane, ratchets classify the change
- Review round 2 of the host copy delta, and a busy lane keeps a quiet link up
- Review round 1: a net host's background stream falls back to its session socket, the copy hash has one home, a lost delta answer is a base, terminal opens keep one window
- A host network machine's bulk bytes ride their own walnut-net streams, and its host copy goes as what changed
- A stream open waits while the link is busy bringing other bytes, its first window scaled to the round trip, up to a ceiling
- A line held at the Stop hook for its place is still held for the turn's end, and the hold is keyed on the value written (review of the stop brake, round 1)
- The late passkey watch record holds for a tab's first load and for a page whose load-time watch missed
- A Settings table keeps its columns readable in a narrow pane
- A card line's mark names the reply row the history keeps, not a streamed message it folded away
- A card line read at a turn end that streamed nothing marks the reply row it came in
- One chat's window growth step a frame for the whole page
- Hidden Home skips its layout off WebKit, and nothing reads its boxes while it is away
- A question mark keeps the Range of its passage while nothing changed in its message
- A chat's row checks and its rendered text are remembered per text, in one bounded cache
- The reminder of a tab left with the person holds through its races
- A tab that went to the person and was left gets one reminder, and their Done reaches the task however late
- The list keeps which approvals were live on a card before its grey, so a new one ends the grey after the card is drawn anew; the spec's switch refusal is routed after the page's own
- An approval's answer is written once by its key whatever the card does, judged by its own result, and a new approval on a card greyed whole ends its grey in place
- An approval-only old card keeps its fold for the stay; the approval held alone is placed in the guards; the spec walks a real approval on the server
- An approval answered on an old card greys only what he answered, drawn as at his press, from the card or the dialog; news keeps the card's place
- Approve and Deny on an approval of an old card on the new Threads screen grey the card in place for the stay
- An old card on the new Threads screen keeps its place, greyed, for the whole stay after any press of his
- Requests said review round 1: a correction merged by a second door keeps what it replaced, refused places reach the turn's end by an explicit list (the Stop check's writes too), both refusals of one line are told, and threads_reply_said acts only with the reply as the card
- Six stores stop writing rows and files that did not change
- A file that already holds the text is not written again, and the server counts what it writes
- A box or holding row says a message still waits only by the server's result_since mark
- The ps broker arms its signal and exit handlers before it prints its listening line
- Review round 2: the version check needs no NUL before it, the Mac side checks compile options, the stage logs the packed library's sha256
- The sheet's make-the-stage line names --sqlite on one line
- Bind the packed SQLite to its version, test the dist tar for real, name --sqlite on the sheet
- The Mac stage packs Walnut's own SQLite and refuses without it; prepare fails when B would load another
- The local layer runs every fast test naming a changed file, past the importers' count cap
- A completed task's close leaves out every org node, says no date, and reads shared answers once per file
- Keys on the session header's tool row draw their focus ring whole
- The close guard lists the view search's one restore, and a noted place keeps its scroll under a name no guard reads as a write
- Ending the view search keeps his own scrolling, notes the first whole card, marks its scroll, and every view of a node keeps its own place
- The view search's magnifier puts the focus back in a field holding words, and closes an empty one
- Ending the view search puts each card back where it stood, by one restore
- A table on a Settings page sits in a white card
- While someone uses Walnut, restarts wait half an hour, not an hour
- Worker sources get SQLite only from sqliteWorker; the inspect closes before it answers
- Every SQLite worker starts after the process loaded its library
- The self-check reads a WAL copy read-write; the follower's push backs its checkout
- A reply's said mark acts only while threads_reply_said is on; off, it is kept and ignored
- The reply's word meets the guards: listed as an own-switch experiment and a kind-only reader, reply-card.ts back under 500 lines, the parser version moved
- Only the read a turn's thread write causes asks for the held rows' lines
- A delta reads the turn from its opening, and a line that moved to its last words shows once
- Only a write made while its turn's door is live names the session
- A live reply shows the lines of the threads its turn wrote, with no reload
- Walnut-net 0.3.1 paces relayed paths with BBR, dials every machine fresh after a sleep, and never uses a public relay the user did not choose beside his own
- A status read with no answer on a link still up leaves a running host server running, so its history reads stay open; a read that is only slow says so, never "Reconnecting"
- A leader's batch of his words below goes on its own after 60 minutes or 10 messages, not 15 or 5
- Trigger state files are written off the event loop
- The folded move line draws no row on a condition, its words hidden instead
- One write reads the finished-close switch once, and updateThread takes that reading
- The call a refused finished close offers is never refused the same way again
- With no Done group drawn, a node's finished close is grouped Closed, never back in For your information
- A thread its node closed as finished is never pruned while it holds an answer he has not read
- A card line done is no finished close; thread_update with close_why is the one door
- The finished close reads his owed question from the card, and the standing guard names it
- A wrapping tab's base line is straight
- A turn-end answer keeps the session's own task_report_set of that turn
- The Make a diagram key stays whole inside the canvas for a shape at its left edge
- The editor's box clips its held frame all the time, so a narrowing never puts scrollbars on the page
- While someone uses Walnut, production restarts at most once an hour
- A sticky row below a leaving copy glides with the rows beside it, so the box below never passes over the card's actions row
- A thread hit's title names itself as no task row, and the scope's whole-id prefix is listed in the id guard
- The view search's focus never scrolls the list, and its scroll restore is a listed keeper write
- The view's scope note says threads, not tasks
- A Threads view's hits draw Home's states and marks, the field sits 8 px under the bar
- A search hit opens on Space as on Enter and shows the row ring on keyboard focus
- A search's thread count says more only over a full screen of threads
- A hit says only a state its thread is in, and Needs you on a row is its dot alone
- The view's hit states read the minute clock and are listed in the thread and accent guards
- A cut scope is said on its own line, the hits' last line aligns, and a phone's head line holds a finger's target
- A thread hit draws its state with the card's own piece, and the shared mark keeps the notes look
- A view's search field takes its row; the count, a cut scope and All agents in Home's look go on the hits' head line
- A thread hit uses its whole row, says where its thread stands, marks the words searched and draws one fill
- The view search meets the tree guards: its phone rule names what it hides, its scroll write and Threads only's portal are listed
- A view's search drops an answer of another scope, says no count for no hits, and lets a finger scroll its hits
- A scoped keyword lane tests each matched row against the scope instead of seeking once per id
- A view's search keeps its last answer while it types, and is absent with the switch off
- A view's search keeps only rows the view lists, and never sends a scope the route refuses
- A scoped thread search's memo key cannot match an unscoped query's
- A scoped search recalls over its own docs, by keyword and by meaning
- The card pin's setter is a lean callback, as every web callback is
- A key that deletes, removes or disconnects is red, and so is a confirm that discards or clears
- A link's streams keep their windows inside a large write and share one window, and dark wakes are not a slow send
- A card he is busy on stays in the list it is drawn in, so an open Reply box or a Branch out on its way is never lost when its read or the stay's end would move it to or from the read fold; test: both cases walked
- The reply card passes the reply's own lines again, which the size trim left naming a deleted constant
- A call id places a mark only by a row no later than the mark, past the first row, never a later turn's op_result or re-run
- An op mark gets no line when a later turn opened by the write, as that turn's script or background command may have made it
- One history read works its rows out once for every mark: each row's turn and time, one pass for the call ids Walnut and shell rows show, no tool input stringified
- The phone's history read does no turn threads work and serves no wrote, as its frozen contract lists none
- A turn's thread write is placed only where its turn is known: its row, its call, its op call, or one turn alone near it
- The inbox update is linked at its two callers, so the summary-read guards keep reading its writes
- The thread op doors keep the writer call on its own line, which the caller guard reads as wrapped by name
- A reply never draws a second line for the thread its row already shows
- The Stop check's decision line marks its turn at the check's own time
- The turn threads step reads only its session's marks, in its own time, and only where the rows serve it
- The inbox update and the ask-only open link their turn, and a guard checks every caller of a store writer
- A turn's thread write is placed by the history's own turn rule and by the op's own row, not by two clocks
- The Threads list redraws only the card that changed and scrolls at 60 fps
- All of a record's free waits together are bounded, and the older page's words name the machine plainly
- A close that waits for what is not here yet holds only its own task's start, on a count that survives a restart of its host's server
- The transcript of a host-run session is not relayed to a leader that is away
- A held close waits for ships its host cannot answer yet without spending a try, and two names of one journal count its tries once
- The Tree's rows centre their wrapped lines and use the phone layout query; a named parent's page head is the thread page's column
- A short thread page gets the room it needs to keep the card he uses in place, the tree row keeps the button family's own size; test: the sub-thread spec walks a slow and a dropped Branch out check, a Reply opened meanwhile through its result and the stay's end, Tree from the thread page and why a Walnut-placed sub-thread has no Branch out
- A card's Branch out is locked from his press and its answer touches only its own box, a failure with his Reply open is said on the card; the thread page keeps List / Tree; no reply-only word before the second write had its time; a config read that fails says it could not check; one red for both refusals; a sub-thread joining the page keeps the card he uses in place; a sub-thread Walnut placed out of sight says why it has no Branch out
- A card's Branch out result gives up its held height when his Reply opens under it
- Branch out asks the server first and says why when it cannot; a card's Branch out finds its own result by the send's id, its result apart from the Reply box, which opens at once; no Branch out key on a thread stored under a parent; the new screen keeps Move under and Take out; the Tree folds closed threads; a linked sub-thread joins the page's list
- A request's Branch out is a sub-thread or a 409, never a part; the console's config says it takes a Branch out; the Branch out mark takes no reply place; one stored-parent rule for sub-threads; the hint's box question looked up where the plan resolved it; the readable wait kept per node and request
- The reply a started-from link opens is brought into view through jumpTo, as every page scroll of the new screen
- Branch out says Branched out only once the sub-thread is here, with its link, and asks before a request moves; started from opens the reply itself; a named parent has a page; whole-row Tree rows; no Branch out inside a sub-thread
- A Branch out from a reply tells the node its parent and offers no merge, the readable version follows a moved request, his Replies in a row on one card stay one request, nothing branches out of a sub-thread
- Browser tests wait for the words the screen shows now, and a hook note fits a help line
- The day's calendar note quotes the calendar's own words, not the agent's opening
- A refusal passed on keeps its code, and a plugin's page reads its words
- Every op refusal the shipped plugins throw carries its status and code
- An op the calendar refused throws its status and code, never a bare error
- The key that confirms a destructive step is the solid red confirm
- An SSH upload yields the uplink to the host links, and a failed delta never sends the whole file
- A task's question thread, which stores only its writer, names the task too
- A thread a task opened names that task in any phase, and one nobody can read says From a task below, never its id
- A thread's title on the new screen wraps whole inside its card, never cut at its edge
- A follower's copy of a task carries its MEMORY.md in the one tree by project, and a copy never reads as empty
- A confirm puts Cancel first and the key that goes ahead last
- The Org node's chat stops drawing its rows again on arrival
- Code no job names goes after an hour, checked hourly, so a day of deploys never piles up bundles
- A box his choice left unread lists its card only for what was on his card, read once
- His choice reads no entry wherever the card draws the decision apart, and a late choice reads the box he saw
- A card of a task below reads its task's name through one helper, so web types hold
- Every task below that cannot be read is one filter choice, and its card never shows the task id
- An early Undo the server refused can be given again
- Unread words under his follow-up on a thread handed on stay For your information, and the old-groups guard reaches every reason
- A follow-up after a request holding the decision keeps its own status, so a thread has one Needs you
- The new screen puts what needs him first, keeps old card heads whole, and shows an Acknowledge's Undo at the press
- An open thread's newest request reads where the thread stands, never Done while someone else has it
- A thread whose judge is still out is that end's alone, and the session's apart reason wins over a stale or queued read; the guard sees skips, returns and kept marks
- An older apart reason never wins over a newer join or under line the store refused
- A tool is judged on its whole command and on the program lsof read
- The tool list holds only tools that never write or run a program, and find only without an acting primary
- A read-only macOS tool outside the production is other work, not a change of it
- A dismissal beside a main key is the quiet key on Settings pages too
- A jump tells the keepers with the element's own window's Event, so one in another window never throws
- The new Threads screen's page scroll on open goes through jumpTo, so the reading hold never undoes it
- His input ends a focus and the reading hold by one rule
- A scroll done for him wins over the reading hold
- No glide plays longer than about a second
- A hello right after the leader starts says the host's build only once the leader's own build is read
- A file build update keeps its own key in every record, never forces past busy work, and an over_busy ask is not held by another name's refused tries
- A host's one Walnut service is updated when its walnut file's build differs, not only its daemon version
- Hidden Home stops redrawing on every URL move
- A memory recycle always gets a new page process, never a reload in place first
- The settle names each message's lines on its own, so an earlier apart reason is not lost to a later plain line
- A turn end said while a helper runs settles the threads his messages opened
- The More key's dots lie in every key
- A chip's or row's remove draws the remove cross
- The wait after a wake lets through what the update gap lets through, and ends at a cap
- A background host update waits for the network to settle after a wake
- Four boot readers take the session store's view instead of a copy of every row
- The voice recording history is never scanned on the main thread
- A long Changed to receipt gives way so Change answer stays whole on the card
- The new Threads screen keeps the old card for threads from tasks below and approvals, Follow up links back, the bulk receipt's Undo is clickable, a held snooze leaves the count, the page opens at its header, a changed answer shows at once
- A box naming no reply is kept and reads nothing, so a Follow up on a request is a new request that links back
- Words typed in a box are a choice only through the decision's own field, so both layers agree when a box is refused; a field answer reads its box; a decision kept open is taken back only by a new answer of the node
- Words sent to a decision's own box are his answer on the old layer too, so the thread leaves needs and the node asks it no second time
- The new Threads screen draws its empty words with the shared empty state, and its two header rows are listed with why the title is never pressed
- The thread page's Back key draws its arrow as the shared icon, never a typed symbol
- The new Threads screen's handlers keep no render alive (lean callbacks, handler objects built at module level), and its page scroll on open is listed
- New Threads screen review round 3 (web): Change answer files his new answer, every greyed card keeps its Undo, Snooze stays in place, links to requests, only a real correction folds an answer, one dot and the shared ask card layout
- A decision kept open is taken back by the node's next result even when no state write follows it
- An Undo of an Acknowledge by reply name puts the pressed replies back by name, even after the node filed a newer reply under the same request
- A session's Acknowledge marks the request layer as the old layer by one rule, with or without ack_replies beside it
- The frozen v1 send route takes the replies a Reply from one card names, as the web send does
- His words in one request's box answer only that request's decision, and words sent to a decision's own field answer or change it
- A greyed decision on the new Threads screen draws as seen: its receipt beside Change answer, its choices framed with his own marked on every copy, the reply card's rounded frame with its x inside
- Nothing below his choice on the new Threads screen moves when the server answers: the greyed decision adds no sent line, and his words drawn before they are filed make no request of their own
- The new Threads screen holds still under a Reply and an Acknowledge of all: a pressed fold stays one card, the header count and the Reply field keep their size, Reply takes the click on a greyed card, the held row's label stands over its key
- A Reply from one card of the new Threads screen names its replies, so it files after that request whatever threads_box_input says and reads those replies alone
- Requests slice A review round 2 (server): Undo of an Acknowledge by reply name, a decision stands by its request, a choice before a plain reaction, a session's and a stale name's press told
- On a greyed card of the new Threads screen Reply and Change answer take the click, and a sent Reply's field keeps its height through the stay
- The new Threads screen moves the focus only on his own open or Back, and never onto a card inside the one he pressed
- The new Threads screen after review: nothing below a press moves, Reply reads its card and files under its request, Undo and Change answer on a greyed card, the fold says it shows the newest, Snooze, Watch, Reopen, Snoozed, chat jump and pending words back
- The new Threads screen's model holds still under his hand: a greyed card never folds, rows keep their order through the stay, card keys survive a newer answer, one count rule by the server's status, a dead decision is read
- The new Threads screen uses the shared pieces its guards name: one way of leaving, the one ask card, the shared stay label and controls, a red Needs you dot
- An Acknowledge by reply name also reads the old marks of the same words, so the phone and the counts follow; thread_update takes ack_replies
- His choice in words is an act on its decision, never a new request, whichever door filed it (a click, typed words, an agent in his place)
- A task's threads are read as its chat opens, and the list's two reads go out together
- A secret-looking name keeps its value masked when the value is a credential
- The secret check follows the allowlist, so no name refuses a row
- A name-keyed config map never refuses its row for a name
- "I did not check" passes a relay only with why it cannot be checked now
- A full cap names the runs that hold it, and waiting calls share one look at the host
- Its compaction never rewrites a line twice in a pass or its own line within a day, and a held correction keeps what it says besides the step
- A sub-heading renamed with no word in common keeps its unchanged lines untold
- A hold the loop spent inside its own sync call reads as Walnut's, not the machine's
- A held note says whether its sender was told, or why nobody is
- The search row's lead gives way so its two keys stay on one line
- A key's lying dots have one drawing
- An Undo takes a read mark back whatever order a read wrote the marks in
- The found-threads label has its own name, apart from a node's thread count
- Include completed is the same small key as Threads
- A thread count capped at 20 says 20+, and the list says it shows the first 20
- A thread written after a search is found by the next search, not 20 seconds later
- The program on every host says "Walnut server", never "daemon"
- The opening box and every box with its own Acknowledge come back by Undo as they were
- A box his press greys keeps its Undo when the server read nothing of the press
- The More key draws its dots, in every place that typed them
- A reconnect copies only the rows its recovery acts on
- The reconnect recovery and the side-thread sweep copy only the rows they read
- The Threads toggle is a family key, and the failed thread search writes its own hint
- The phone's thread retry is a lean callback, and the recall order test waits on work, not a clock
- Two syncs of one thread node take turns, so a sweep never writes old threads over a newer write
- The phone draws each result group when its own request answers, and a failed thread request says so with a Retry
- The thread recall reads one vector per thread, stops at its time and lets the task search go first
- The thread request's handlers are lean callbacks, as the panel's ratchet asks
- A thread document's machine fields are one token no query matches, so a year or a small number no longer finds every thread
- Threads are found by meaning when they share no word, and the answer says while that lags
- A failed thread request says so with a Retry, and the Threads filter hides the Recent and tier rows
- The phone asks for threads in a request of its own, cut after one row per thread
- Thread vectors are embedded by the shared walk at its pacing before it releases the model, and the purge of a shape main never wrote is gone
- A node's thread sync yields to the event loop every 50 documents, not only between nodes
- The thread hit row drops its repeated tooltip, and the row ratchets list it as a thread row, not a task row
- Thread documents name a request's status with the shared state names, and the node-loop ratchet lists the thread index's two loops
- A follower asked for threads asks the leader while it answers, else says its answer is partial
- Thread documents live in an index of their own, so every other search ranks as before
- A thread hit's second line reads the same on the phone as on Home
- Thread search meets the label, mic, passage and route guards
- A kept chat box resets only its vertical place for a new session; nothing but the strip helper scrolls sideways
- The header's dot goes grey with the word once a card held by his choice has no box waiting
- A card held by his choice says Chose once no box on it waits for him
- The shift guard judges a row's move by layout, so a hover lift never drops the next click
- Every app icon draws the same line, on the rail and beside it
- The leader-side code of src/providers says "Walnut server", never "daemon"
- A server restart never reads as a gauge alarm's recovery
- The Undo key on a greyed card is the standard small key, drawn by the button family alone
- On a card held by his choice, his Acknowledge of another box greys that box alone, so its Undo takes back only that box
- Readers share one shown copy per stored version while a press can be taken back
- An Undo refused as too late drops its record, and the page stops offering it
- A press is recorded and undone against the write's own cleaning, so no title gets a code back
- Only an Acknowledge close is a press recorded for its Undo, never a drop
- A record of his press out of reach leaves what is stored at the next write, on both stores
- A press its own write merged away records nothing, and a merged or moved card refuses its Undo
- The stored read shows his press records as a reader gets them, and the Undo test's negative wait is listed
- An Undo of his Acknowledge takes back only its own press, the node's close on it too, for whoever calls for him
- The parent line takes the theme's link colour back by a variable, never a restyled key; an off title is the standard's off key
- A witness behind the old leader that misses one poll of the preflight's wait stays behind
- The preflight's witness read asks a witness again on its next way, so a door that just went down does not hide a witness the old leader reaches over its link
- A host that is away answers a page's read degraded, never a 502
- The parent title reads as a link in a task's Threads pane too
- The stay's note of drawn boxes is a lean callback, as the memoized closure ratchet asks
- The state word of a card greyed by his choice reads Chose alone, the option's label stays where the choices were
- The state word of a card greyed by his choice takes the box its group's word had, so the card keeps its height
- His own press on one box his choice already read is taken and greys it, never a Not saved line that moves the card
- The state word of a card greyed by his choice says what he chose, never Needs you
- A refused choice puts the stay back as it was before it, earlier greyed boxes kept
- A choice after an earlier box press holds the card as it stood at the choice
- His Acknowledge of the last other box after his choice keeps the card drawn as at his choice, saying what he chose
- The reasons read takes a numbered list of gaps and frames the card with the gap read's own input
- The reasons read keeps a SOUND, lets a card handed in again as refused through, and its log row joins the door's
- The flag delivery line drops the API path so the self-knowledge contract stays small and path-free
- The reasons read counts another task's reported work as unsourced and its own times as plain fact
- The reasons read judges unsourced outside facts only, with room to answer on long cards
- Every sentence Walnut shows or answers names the Walnut server, never a daemon
- A session's close of its own task waits for the leader's own checks while it is away
- A card greyed by his choice listed again once his words are filed is no reopen; the choice spec walks cards of a task below
- His choice on a decision holds the card as at his press on every card, and greys it whole only when no other box waits for him
- A quiet note or a tell never starts a turn on its own; only a threads_below batch does
- The key that closes a panel is the family's icon key, with one cross
- The first moment of the read-by-him rule keeps the exported name the phone guard reads
- The moment holding words are read only by his act from is stored once per install, not a fixed date
- Every writer leaves holding words with real words to his own act; a node's write with more beside them keeps the rest
- A preview keeps the words a sentence writes after a "<" or before a brace
- A run that only waits takes one of its host's 32 waiting places, never one of its 8 for work
- A stopped nearest leader passes his words up to the nearest one alive; tests and comments say the nearest leader (threads_below)
- His words on a task's thread are told only to its nearest open leader, not every leader up to Main (threads_below)
- A value the session's own Walnut write returned, a store build read and quoted words are no unread claim
- An owed ask no thread holds is woken by the asks' own wake, and none is owed past a week
- A line drawn against its words is dropped from a preview again
- The flag-claim check judges only a result, and an id that is an ordinary word only in backticks
- A led host the companion does not hear is set aside, not counted as led for good
- A snippet is cleaned when it is stored, by a cleaner that cannot stall
- No servers poll waits past 3 s, whatever holds the host's reply
- The host server's spawn template push folds into the outage too; the scan reads 'not pushed'
- The greyed stuck row hides what it holds without a :has() before an unnamed compound
- The Mac's own daemon dialled by URL is no host outage; the leader.configure retry folds too
- A daemon push retried while its host link is down warns once per outage
- The word of his choice is worked out in the stay model, and the guards list the new readers
- A greyed card of a task below says what he chose once, in its decision box
- His choice on a decision greys the card in place for the stay, saying what he chose, as his Acknowledge does
- The sync gate takes the boot's own ephemeral word as well as argv, so a copy's plugins never sync
- The smoke boot turns the first-run setup off, so its scroll probe checks the transcript instead of waiting 60 s behind the dialog
- A reason that drops under the name never opens with the dot
- The delta guards meet the memory, wall clock and load ratchets
- A remote session's disk copy paints its images as the full read does
- A rebuilt delta is checked against the host's version, and the image rewrite never edits kept rows
- A delta's base must be the rows the host hashed, and slow-read lines stay few and exact
- A changed host-judged read crosses as a delta of the kept answer, and a slow one names its step
- A kept install keeps its day only while the disk has room, and every ~/.cache folder names its cleanup
- A host-run session is operated through its host while the companion still leads
- The blue route states are a ring, and a failed line keeps its red
- A chat read that failed because its host is away logs at info, once per node, not a warn per try
- A wheel up while a session opens is not undone by the render window's growth step
- The words of a route line read 4.5:1 at 12px
- What Walnut says to an agent names the Walnut server, never a daemon
- A box read the server files as moving the card greys it whole in its place, or keeps it in place with an answer still unread
- A card greyed whole stays when its row leaves the lead's list, as a closed card of a task below does
- Count a socket task write as drawn late only when it changed the list
- An open group's rows say they are still reading pages, and the agent-text spec counts them once they stopped
- Holding words with real words are read only by his own act on their box
- A call refused for its arguments is kept by its caller
- A start tells the worker's leader once it is under way, under the session id it got
- The leader's batch rule for notices of his words below is not copied to a replica, which never sends them
- The greyed card keeps the ground of its stuck actions row, so no words show beside Acknowledged
- A data-copy home gates its plugins' sync under any server, and the docs say the Demo's own plugins sync
- An ephemeral server on a home of its own keeps its own plugins' sync
- A leaving copy is never carried by another close, and a card that grows above the one he reads is taken by the scroll
- Every op that pages by offset takes limit too
- One rule places the card's sticky actions row, through the greyed stay, on the card's own ground
- A press naming replies and the node's entry keeps every read mark unless it closes the card
- The sticky actions row rests on the pane's edge and its Acknowledged label stays at the boxes' edge
- The card button leaves its room behind while boxes grey one by one; classify it in the leave and ack-row guards
- Read holding boxes behind Earlier change nothing else on the card
- His fold covers the set of unread words and is never lost for its news part
- Every open box of a results card has a button; a box he read that still waits goes behind Earlier
- A card he folded opens again when new words arrive after his fold
- The requests layer's decision helper no longer shares the answers_ask flag's name, so the flag's reader guard sees only the paths that take it
- Hidden lines name who wrote them and say what each one is
- Hold 160 whole records, so every live session's row stays held
- A queued message the session's host keeps is sent or withdrawn from the phone, never edited
- One-row session lookups hand out the whole record held since their last read
- The phone reads and operates a host-run session the same with the leader away
- A streamed reply stays until a transcript read holds it, and a delivered send stops reading Queued
- Draw task writes from the socket as a transition
- Requests storage review round 3: the filed mark holds the answer's words, a summary written beside a merge is filed, closed copies never move in
- Requests storage review round 2: a filed answer is marked, moves are found by any door, a move hands on the thread as it left
- Requests storage review round 1: decisions answered only by a choice, catch-up of unfiled answers, move writes file nothing, marks cached under the lock, linear writes
- A symbol held in data, beside words or typed by a stylesheet is drawn too
- A busy production's own children, an app relaunch and pid reuse no longer stop or fail a real Mac run
- Answer a person's send before filing it under Threads
- A trip to the live end stays there with the review column open, and a kept place keeps the scroll since its measure
- With the window experiment off the chat keeps today's place keeping, and on it reaches the live end in one pass
- The chat's window end sits behind an experiment, keeps the live end and its keys, and draws the same window however often a pass runs
- The chat's render window has an end, so Load earlier turns never keeps more than 500 rows
- Every reader error that says its host is away is an outage for the control relay
- A login refusal for an npm package that exists is asked again, verbose, since npm drops a failed trusted-publishing token exchange in silence
- The sync exit's masked-copy cache is on the memory ledger
- The nearer asker is matched by task in its line, quiet members say the same, and a list's answer stays the one it named first
- Chain marks cover the direct path, group heads, sessions that moved, and racing calls
- One answer reaching two askers of one chain makes the nearer one the decider
- A node's memory in its project's folder is redone by a new rule, and its kept original survives the start's sweep
- Reviewer subtasks titled in Chinese count as reviewers
- An Auto refusal whose safety check could not run says so
- GET /api/config says which experiments are in force
- The compaction line names every tool a session called, and stands ahead of the goal text
- A stream open that times out says whether the link itself was quiet
- Lines a node wrote or put back, and lines quoting someone, are never rewritten by the reflection
- A host with bytes to spare but nearly no inodes takes no new work
- The sync exit masks a text once, so a poll never holds the loop
- The boxes a stay pictures keep their own name beside the boxes in time order
- A failed press on the last box leaves nothing behind, and a late stay end still fades
- Only a press a stay draws waits for the server; any other box press leaves at once
- The greyed stay is only an overlay, and one leave is one fade
- A box press greys that box on every card, and the server says what it did not read
- One leave rule for every card, and the striped grey box is gone
- A card write that does not go says why on that card
- A box's Acknowledge is about that box only, and a refused press is never his leave
- Held reports of one node that are past at replay end as one letter
- The project's dots key alone centres its icon; the plus key beside it is as it was
- A session's writes of its own work are held for the leader while it is away
- Late turn ends after a real restart, a time bound on the end's row, and late errors keep a running slot
- Late turn ends keep their order, read their turn by structure, and are filed once
- A turn end the leader hears late is filed once, on the threads it names
- The decision card tests read the grouped Threads list and one field look
- A card waiting on his decision is all boxes, each with its own field, and a box question keeps the decision
- A session title a host masked reaches the leader with its source, so its original is kept
- A cold load knows the recorded moment, so results cards never fold or lose their Acknowledge while the config loads
- The build a host settles on ends its update wait, whatever path put it there
- Every card surface asks the one Acknowledge rule, and cards he must act on start open
- One rule for the Acknowledge: every box with words of the node has its own
- The five larger drawn crosses sit in the middle of their keys
- An emptied search leaves search mode in the same frame, so no stale result row stays clickable
- A set-up call made while the leader is away is held for it, not refused
- A chip pick keeps a new card behind its dot, and no room stays above a grouped list
- A task's own Threads group by state as the Org page does
- A session its host judges moves into its task directory on that host
- ParseEphemeralRange refuses a last port above 65535; the gate reads with it
- WritesByCommand skips option values and takes no unsure shape as proof
- A forward and an unforward of one port never overlap
- Gates that read the Mac's clock two ways are refused, never judged
- A file named for a run is never taken as written outside the sandbox
- A crash report is judged by its own process before its name
- A preference decoy clear that throws keeps the cleanup's lines and exits 4
- Proofs for preferences and crash reports of other work
- Service-written files are never proved by the sandbox; preference deny and its S5 test
- Same-number check only where links bind; no guess of B's port; one dedupe layer
- The fake Mac's stand-in finds the account's home by its passwd entry
- The driver, S0 and the stage refuse a gate whose starts are not true UTC; the mid-run watch knows the run's task
- Review r1 of the Mac judge: other work only by kind, a gate with no zone refused, writes proved by shape
- Review r1 of the ports: one forward per port at a time, the same-number check in every shape
- The mid-run watch judges with the gate's production pids, as the end judge does
- The Mac judge judges the production, prints true UTC, and proves other work's writes
- No port one machine chose is bound under its number on the other (run c509f8)

## [0.6.47] - 2026-12-09

### Added

- The group To review reads For your information, as the web does
- Masked text keeps its original, and a new rule redoes every store's masked text
- A task's pinned subtasks go where it goes on the pinned board
- Hidden parts: a count of the engine's state lines opens to what each line holds
- A run the Macs keep refusing goes to a GitHub macOS runner
- Name who rebuilds the whole letter index, and split the turn end's git pull step

### Fixed

- Every server follows the holding-ack switch and its moment
- Holding words are read by an answer's rules, from a recorded moment
- Holding words he can read get their own Acknowledge
- A row's exit is told once the queue's cache holds the write, before its caller goes on
- Codes and passwords out of every preview the phone cuts from a message
- A refused batch whose folder came back is not reported failed on any delivery path, and a failed park still is
- A move into the task directory waits for the refused batch, so it goes at once with its notice
- A reopened task whose own directory the sweep removed takes its messages again
- A server start takes over a stopped process's plugin copy when its source is unchanged
- A probe dials only a named dev server, never a build's or a test's server
- A machine that just woke takes a host back from the companion only once it stayed awake
- Settings presents the plugin Apps page itself, so a tap on Apps opens it
- A status question to an unreachable host is no failed try, and a host-run ask waits its own budget
- Review r3 of the ps broker and run-pids: check what is left out, no idle cut in the queue
- Review r2 of the sheet: S4a checks bun, C0 spares the master, no freeze step lines
- Review r2 of the Mac judge: the ssh master and the broker are not run processes, 0 recorded is empty
- Review r2 of the ps broker: a bounded queue, -E with -p alone, long pid lists, bun checked first
- The quiet window's own files are the operator's for the whole window, not only near its steps
- Review r1 of the Mac judge: the mtime on the file's own line, operator files only near their step
- Review r1 of the ps broker: idle timeout, close and signals, a stale socket, a cap, -E with -p only, one command
- The sheet's ps broker runs with the root's home and temp folder, never the account's
- Run-pids.sh finds lsof in /usr/sbin on a short PATH, and says when it has none
- The operator's own steps' files are a NOTE, and a file of unknown source shows its mtime
- The Mac judge's production FAIL names each process that came or went
- Run-pids.sh lists only the run's processes, and other programs' sandbox denials are a note
- The Mac judge skips the single.<arch> Spotlight workers too
- The Mac rehearsal's ps asks a broker outside the sandbox, never a copy of /bin/ps
- An agent's sweep of ids that do not exist logs a few warn lines per route, not one per id
- A model pick shows in the pill at once, not after the next usage report
- The masked-text regeneration opens its database once, not once per field
- A line from the rule's memory is put back only on a write, and only when the store masks it again
- Kept originals survive reads, reverts and upstream masks; notes keep their own words
- Names, ids, counts and code near a password word are no longer masked
- A watch takes a route real use records by its own path
- A relayed call that reaches its server after its caller stopped waiting is not run
- The group "To review" reads "For your information"
- The fold's chevron on the blue card is the card's own white
- A climb whose heap reading stands still asks for a collection on the rise
- A stream frame on a closed link is the target out of reach, not a fault per round
- The editor resizes its canvases once its box stops changing size, not at every step
- A row opened at the chat's end stands in view, clear of the composer
- Settings reads the server again once it answers, so Server Info and the Apps row show
- A copy target whose disk is full is one standing state, not a warn per kind per round
- A held send that is a second copy of one already sent is dropped, and a repeat is refused at once
- A column drag measures the strip's content box; the 5-column test checks its room
- A column divider drag stops at the width CSS holds a column at
- The status pass's letter readers share one list per version of the index
- The share UI test opts in its UI target in either .xctestrun format
- A read of one letter makes only that letter, never the whole index afresh
- The nothing-wakes note joins a trigger's reason through clause()
- The nothing-wakes note names the armed triggers it did not count, and trigger_create warns of an armed copy
- Review fixes for the quiet window gate: an unreadable gate clock refuses, a hold of more than one line is never a window, and a --task with no id is refused
- The Mac gate takes the rehearsal's own quiet window as a note, not a refusal
- A planned restart tells each host and waits for its answer before the stop may close a link
- A stop that ends the process leaves the recursive watchers' close to the exit
- A turn end's work never waits on a git fetch of the data repo
- A fold's chevron keeps its room before the words

## [0.6.46] - 2026-12-08

### Added

- A turn-end handler's bus row names which of its steps grew
- A Threads list that never jumps, behind threads_feed_stable
- A Threads list keeps still and a new card lands last in its group
- Each box of a thread card has its own Follow up field (threads_box_input)
- Each box of a thread card has its own Follow up field
- An acknowledged box stays greyed in its card until the list's timer runs out
- An acknowledged box stays greyed in its card until the list's timer runs out

### Fixed

- A call that needs the leader waits out a restart whose notice never arrived
- A run's jobs list GitHub cannot build 30 a page is read again smaller, so one big CI run no longer fails the nightly pick
- The toolbar keys are keys of the button family
- A word that says what happened after 'is' or 'was' is no password
- A one-shot call the safeguards refuse is asked again on the next model family
- Hands-free waits for a turn's rows before it takes the turn as one with nothing to read
- A new UI test starts without the preference marks an earlier test left
- A waiting message whose row span had passed at the last read back pulls no deep read
- Words from a card's last unread box grey that box, never the whole card
- An icon is drawn, never a typed colour emoji
- A Follow up from a card's last unread box greys that box, never the whole card
- A switch stop's step after the final batch is budgeted against the widened bail
- Box follow-up passes the send guards: no default closure before the send, the key room's own word, the id guard reads a box ref after the id
- Commits, task ids and UUIDs in a line naming a credential are no values
- What a read of a lead's chat could reach outlives a restart
- His reading of a summary is timed on the same words as the server's
- Near values reach search cuts, mask in one linear pass, and read colons, quotes and Chinese names
- A value a few words from its name is masked; possessives, ids and numbered nouns stay
- The clients time his reading of a summary on the same words as the server
- Auto-title funnel, quick-add fallbacks and pin tooltips drop credentials; program codes and years stay
- Codes and passwords out of session titles, title prompts, digests, offline search snippets and web previews
- After a restart, a person line still moves the foreground call it waits behind
- Letters-only runs are no credential, replacements by function, linear growth test
- Linear credential rule, written titles keep their words, weak named passwords masked
- Keep codes and passwords out of every title and preview derived from a message
- A turn end reads a lead's chat back only as far as a waiting message's answer can be
- An ask its task's thread answered is owed to no one, so a lead's note stops listing it
- Plugin Apps page sets the device cookie before it loads, never on Walnut Connect
- A retry pass asks the Mac for a missing transcript less often the longer it has asked
- A question handed to a task reads as answered once the server marks its hold replaced
- A question handed to a task is answered by the result of its request
- The compact card above a chat always shows its newest answer
- A card that owes him an answer reads his questions by their own times, and his Acknowledge keeps it
- An ask whose answer is lost on the way is asked once

## [0.6.45] - 2026-12-08

### Added

- An acknowledged card stays greyed in place until its list's timer runs out
- Plugin Apps open on the phone from Settings, Apps
- An acknowledged card stays in place, greyed, until its list's timer runs out

### Fixed

- A greyed card lets go of the keyboard and the mic only when he was using its own Follow up
- A merge never drops the kept card's summary
- A pid left in a pgid file is a session's CLI only when its command line names the session, and a Linux thread id is never a process
- His Acknowledge never closes a card that still owes him an answer
- A first post that is the card's summary is one box, read once
- Plugin Apps page requests go through walnutLoad and carry the test-run mark
- Plugin Apps page saves before it lets go and comes back where it was
- Plugin Apps page keeps the token on its own port and never sticks

## [0.6.44] - 2026-12-07

### Added

- Every group of a Threads list folds, Pending triage last
- The card read tells a list of bare ids, and a result card that asks the user is found by a read of its own
- Every Threads group folds under its head, Pending triage last (threads_fold_by_state)
- One reply is one thing on the phone's thread cards, as the server reads it
- The live card joins a thread's words across a turn's messages, as the server does

### Fixed

- In a switch stop the home's final batch is the last thing before the mark
- A first post that is the card's summary is one box, read once
- A replica's stop of a session nothing runs for is answered as done, so its respawn delivers
- The nothing-wakes note decides again on triggers read now, by the status's own filters
- Nothing-wakes never fires while a trigger of the task is armed, read right before the note
- A lookup of one message or a waiting state reads every kept day, so a note held for days is never nowhere
- A folded group's unread dot counts only cards the server shows him
- /api/health names the web app served and counts the windows on an older one
- A busy call resent under its own job_id logs one warn line, not one per resend
- Only a disproved identity holds an idle stop for hours
- A CLI started with argv files proves its identity, and a refused idle stop keeps its interval
- An earlier update a newer summary replaced is never a box of its own on the phone
- An earlier update a newer summary replaced is never a box of its own
- The live card's queue list goes on its own event, told only when it changed, and lists only what certainly waits
- Live words go to the box of the message the running turn answers
- A workflow's stages read in one row or stack, never a row with one left under it
- The HTTP close's step budget follows its cut drain, and a server that never listened closes quietly
- The HTTP close's drain fits what the bail leaves, and a bail names where it landed
- ListNonTerminalSessions hands out the store's own rows, read only
- Without WALNUT_PS_PROGRAM the daemon's two pinned-PATH ps runs stay a bare ps, and the Mac's S5 starts the root's ps copy once and stops when it does not run (never re-signed, never started again)
- A file in the Mac's per-user temp folder is listed for a person, never taken as known: the sandbox does not deny writes there, so no known-written glob may name it
- The Mac judge still fails a kept launchd job that ended with a new error or is named Walnut, and names every file only the operator's known-written list let through
- The sandbox stand-in is proven by a bind mount, and CI skips it by name as a walnut-dev container does
- Review r1 of the sugid fix: lsof found where Linux keeps it, a stand-in that cannot run said so, starts recorded when ps fails
- The Mac judge takes a link relay call file gone before its type was read as the pipeline's, known-written globs under /var/folders, and the sheet's judge step reads the operator's private known-written list
- The Mac rehearsal runs a plain copy of ps, never the setuid /bin/ps its sandbox refuses
- The rehearsal agent and S5's load check name a daemon dir in the run's root, so loading the server module never looks at the production's /tmp/open-walnut
- Sandbox-denials.sh groups every unattributed denial with its count, so a person can say whose all of them were (run 312589 kept 50 of 227)
- The Mac judge compares launchd jobs by label (a job the system restarted is listed, not a change) and knows every folder the Mac's pipeline wrote in run 312589
- The thread routes' answer shaping is its own function, so the wrapper stays the short deadline wrapper its ratchet reads
- The compact card opens on the newest update, the earlier one right below it
- The earlier update's box goes with its summary's box in the compact card and in the close
- The earlier note is read with its summary and drawn beside its box, never on its own
- Nothing he never read turns read or folds away; the list read costs what it did
- The summary a newer one replaced is the node's earlier update behind Earlier, never a part of a box
- The earlier note a write carried into a summary is no part of its words in any compare
- One reply is one thing on a card, read once, and a card he read whole leaves
- Words on a red, amber or green fill read 4.5:1 or more
- Evidence bundles read only the log window and decode only lines that name the session
- No nothing-wakes note during a machine wait, and a host's loss is held and resumed by one side to the end
- One side recovers a restart across releases, and unknown outliving work is never read as none
- A claim of own work is judged by the status pass on the leader, never while a reply is due or its outliving work is unknown
- An attach adopts by the ids the daemon's live snapshot names, and never ends the turn it did not see
- A host's own rows keep their restart hold through a clean shutdown, read as this machine's, and hand back through the leader's own hand-back
- A host that runs its sessions resumes its own rows a reboot or a service restart killed
- A claim of own work with nothing armed to wake the session reads no Working, and Walnut tells the session once
- An attach adopts the background work the daemon still runs, so work started before a restart outlives the turn for every reader
- The live card reads card lines as the server does, and a long message is cut only above its end lines
- The keeper's release never waits for good, nor runs as a copy changes lists
- The lower card first, then the upper one: the row he reads still keeps its place
- Every grey copy keeps its place as a close's scroll takes the gap
- The keeper's release waits while a grey copy holds in the box
- The leaving box's label is hidden from screen readers
- A scroll input drops what was under a still pointer at his last move
- His own close keeps the row he reads where it is, the scroll taking the gap
- Stages share one copy of the plugin dependencies per install
- A later message replaces an earlier answer only when it repeats it whole
- A turn's later words never take an earlier answer off the card
- A later message of a turn adds to a thread's answer instead of replacing it
- ListSessionsForTasks hands out the store's own rows, read only, instead of a copy per row
- A held hand-back gated by a switch stop stays armed, and two more event-armed timers ask the gate
- The switch stop's ratchet sees every module the server starts, and three writers it had missed ask the gate
- The person's answer on a sign-in wakes its task: each notice has an outcome that starts a turn
- The timer that notices a page stopped waiting writes nothing once a leader switch's stop began
- The person's late yes is for the site its card named, and reaches an older client too
- A sign-in hand-off outlives its page: the card says when the page stopped waiting, the person's late yes wakes the task, and the tab goes to them as the page asks again

## [0.6.43] - 2026-12-06

### Added

- Thread cards as boxes, a striped grey box for what he acknowledges, and the reply on its card while it is written
- A switch between machines moves where a trigger's check runs, and a check on another machine keeps that machine's paths
- Hidden parts show the lines no chat draws, with a switch for the engine's own
- A card his Acknowledge takes away becomes a solid striped grey box with a short label
- With hidden parts shown, a reply sent back for its language is one line above its rewrite
- With hidden parts shown, a reply that is only the turn-end marker shows the marker as written
- With hidden parts shown, the hints Walnut sent with a message are one line under it that opens to them
- An experiment shows the lines Walnut hides from a reply where they were written, in their own colour
- A thread card as a stack of boxes, one per follow-up (experiment threads_card_boxes)
- The turn's log row counts its pairs, inline openings and openings left open
- A person's line waiting behind a foreground Bash or subagent call moves that call to the background
- An opening line names a thread's words so its card shows them as written
- A card that leaves holds as a grey box for 3 s before it fades (threads_close_motion)
- A cause or a number told to the person needs a read since his message, and a session on an older build's hooks is respawned at its next compaction
- Thread_get and thread_list say why a thread is in its group and which answers wait
- Every thread card folds, and quiet ones start folded (experiment threads_fold_by_state)
- Counts are out of scope on answered cards (rule K); the confirm names the gap's kind from a closed list
- A card gap is told or refused only once a second read confirms he needs it
- Cmd-K opens with the mic as it was left; Cmd-Shift-K is the mic's key
- A deploy freeze holds the Mac's production deploys until a time, at most an hour, for a run a restart would spoil
- Work handed on with his quoted words takes their thread
- A measure over its budget logs where its time went; Cmd+N that never ends says so
- Page vitals read one more sample a minute after the page shows again from 10 hidden minutes
- A close button on the Mac app's recording pill, and the dictation shortcut is set in Settings, Voice
- Threads read To review, fold the done kind into its own Done, and acknowledge every drawn answer at once, as the web does
- The old leader's window says what it may do, and the strip's machine names look like links
- A reply he has not read keeps a working card for him (threads_reply_is_card): the server's read group with its stands word, holding words with substance acknowledged alone (ack_answers), a handed-on row says who has it
- The reply is the card on the phone (experiment threads_reply_is_card): each question's own answer whole, each with its own Acknowledge, holding words wait, a latest line
- The switch's confirm and result list what moves, the downtime counts, and the takeover's wait and limit change from the window
- A session may not say an outside write happened before it read it back
- Walnut on an agent tab's pill goes back to its task
- A window not on the main Walnut's machine names that machine by its name after a switch, from one source on the server, the leader's name on a replica
- A question handed on names its task once, by its chip, and keeps no overdue line while it works
- A question handed on says on its card who has it
- A reply that only hands his request on is holding words, not his answer
- The leader's own host row folds into This Mac, kept by the hosts guard, with one rule for which rows are this machine
- Every executor delivers a fire in doubt again, kept once by its message id; leader status lists it as delivered again

### Fixed

- The collapsed preview's seat rests on the bar that is on screen, never on one under a pushed page
- The Earlier row waits for an acknowledged box's grey box to go, so nothing under it moves while it stands
- The rehearsal's wait for the old home's stores to close ends when the open-database files left stop changing (a plugin database reopened by its own process stays)
- The rehearsal reads the old home once its stores are closed (their -wal files gone), not once its status stops answering
- The rehearsal reads the old home after the old server is gone, not in the milliseconds of its closing
- The rehearsal's org node start waits for the autostarted session when its own start is answered session_exists
- The switch log lists the checks whose folder is on the old machine also after a resumed promotion
- A check that runs a script from the data home with its folder on the old machine only is named in the switch log, the log names the row the checks went to, and the rule table is checked by the ratchet
- A check that works in the data home stays local, the checks and sessions name the old machine's row machine-facts keeps, and the rewrite reads exceptObjects only where a rule has it
- The rehearsal's home snapshot leaves out a folder or file that vanishes while it walks (a live server's lock folder)
- Every way a person's words go into a session logs where its time went
- The relayed-claim hold says "with what you read" once
- A later message's line for a thread an earlier pair closed starts it over too
- A later message of the turn that opens a thread again starts it over
- The thread audit file and the cron state are read once while unchanged
- The first refused turn moves the session, and a restart moves one an older server left
- Child starts name the git subcommand inside the clamp and the shell
- A loss while an update runner is at work on the host is held and judged at reconnect
- The row under a still pointer stays when a card above goes, and a new glide starts where the rows are drawn
- Child starts are named by program and first word, through taskpolicy and sh
- A row whose CLI reports its queue is taken only on the runner's word, never by default
- Whether the CLI took a row and the fence read one placement, so they never disagree
- Each queued question gets its own turn's answer, on the leader and on a host
- Build in one kept clone, brought to each commit in place
- The stop words live in a module of their own, so learn-from-sends is in no import cycle
- Hidden parts: a half-written line is never drawn as hidden, and the raw read is never cut short
- Hidden parts in place draw only what Walnut hid, and the raw read is decided by message id
- The resend's guards: no agent mark in the op_result read, a manifest entry for the sent ids, and a short follow in tests
- A resend needs a server that says it keeps run ids, and op_result, the exit code and the id record say what is known
- A first call is refused as it was, a resend asks the host before any refusal, and old servers never get a cross-run resend
- A resend under its own job_id never hears "nothing ran" for a run the host holds, and every path follows the one rule
- A write made idempotent by its own job_id is sent again to the next server run and after a lost answer
- A crash start holds deploys one gap at most, test queues read no production port, and ss works where lsof is missing (review)
- The restart gap counts from the running server's own start, so a crash the launcher restarted holds the next deploy too
- The child starts line every 10 minutes, as deploys restart the server sooner than an hour
- Room kept at a list's top goes once nothing of it is under him; one grey box per leave
- White words stand on the solid key's fill everywhere; a danger key's red label reads 4.5:1 in dark too
- A refused read of a changed entry words its missing time without an inline stand-in
- The tools a session called ride its record, so a host's own service can name them after a compaction
- The white words on a solid key read 4.5:1 in a dark chat too
- With boxes and the live card on, the words being written are in the box of his message
- What his Acknowledge changes on a boxed card waits until its copy leaves the flow
- A boxed card's own Acknowledge is the box's key, in the answer row between the box and Snooze
- A box with its own Acknowledge carries what the close motion reads, as its guard on main asks
- His words are a button and Show in chat is offered only with the chat on screen
- Show in chat takes the server's own match of his message to a chat row
- A message of his that asks nothing is never an open "No answer yet" box
- A boxed card keeps its only Acknowledge, marks seen only off screen, and jumps to the exact chat row
- A node's update or opener is acknowledged on its own, read as of its own time
- An hourly child starts line counts every child process start by command
- A thread stored with a raw opening tag reads back with none
- An opening line written inline is read as one by every reader
- The background_tasks control request is listed with the lines it makes the CLI file
- A TestFlight build is checked by a read of that build, and the approvals list is a source read
- A relayed commit, approval, flag or TestFlight build is checked by one read before it is passed on
- The Where picker's Recent and Most used list the picked machine's folders and follow a change of machine
- Every compaction says the on-demand tool schemas are gone, and the prompt says to load a tool before its first call
- A waiting person line counts only while the CLI still holds it, and a call not started yet is asked again
- A rule's free clause settles without the clause it keeps with him, a correction goes alone when only its diagnosis holds a step, a questionnaire for him is held by fixed words
- The sweep counts the disk low under the disk alarm's built-in line, whatever its override
- No row of his own acknowledge is drawn over a gliding row, and an answer that takes its card is one close
- The card pairs module is in both daemon version lists
- A host's own service restarts its sessions on an older build's hooks after their compaction
- A host's search copy reads its stamps in small slices at boot
- The live card's two answer readers ask the held fact through the shared helper
- Held-back words go only under a message the turn took, the turn rule is the history's own, and a quoted thread answered outside the pairs takes that text
- What he never reads in the chat is one rule, and a card's live words leave out a retried response too
- A card's live words leave out what the chat leaves out, a reply sent back or held for its language
- A turn that opens cards stays off every card whole, his messages inside it included
- A reply that opens its threads is never filed whole, and a pair holds across the turn
- The answered check's verdict on the reply the chat's read filed first marks it judged
- A row past where a close is seen is not held, so the card still leaves the flow early
- Rows after his leaving card taken away stay as they stood, and a hand-over keeps what waited
- What his own acknowledge draws below a leaving card waits until the card leaves the flow
- A page read that takes a copy never waits on a daemon swap
- The readback check notes a first prompt before its program is on the host, holds a number a notice did not carry, and reads a likeliest guess or a worded price
- Payments the old judge let through now wait for the person
- The server never opens and closes a database or its -shm by hand, which dropped SQLite's locks
- The asking task withdraws an ask Walnut made for its step
- An answered card's gap is confirmed by two votes, and a late read's confirm runs on its own cap
- A pay or buy word used as a noun no longer asks for a payment approval
- His own leave plays its grey hold when the thread is redrawn as its line
- A close's bound is a clock of its own, and its keeper is an item of its list
- The cards below a leaving card get no layer; its keeper waits in the list from the click
- Overlapping closes leave no layer, a close always ends, nothing moves at the click
- A close ends when its animations end, also in WebKit
- A card that left the flow at its hold's end no longer waits for new work
- A leaving card leaves the flow at the end of its still hold
- An answer's grey box gives way to its card's, and is round
- The close lifts its list to its own layer in the still hold
- The relayed-row helper is a plain import, so a send's row is not one module load late
- The slow send line names each read of the hint target and the enqueue
- His filed message is read through the same peel as its chat row
- A chat row is matched to his message by his own words only
- The raw view's reply never holds an AI-only body, and the notice pin follows schema 19
- The why and unread keys keep a thread_list page's rows
- The view memory's clear is a lean callback, so it keeps no render alive
- A Show clears a fold by removing it, and thread cards keep 240 choices
- An open thread card shows all its words, and the list scrolls as one
- The org tree keeps its structure across task writes that change no tree field
- A pass's tasks by id with its copies is a plain Map, which the web type check accepts
- The attached host notice keeps only what its told record needs; one children index
- The held-and-due memo keys on every record field heldNoted reads
- A host notice's told record keeps the time of the build that attached it
- The whole-board facts of a status pass are worked out once per store snapshot
- A session's notice is worked out again only when an input of it changed
- A page's waits for a host not back count toward giving up on it
- A read just after a host comes back waits only what its request has left, and a cut delta is no 503
- The pictures note goes before a voice send's voice block, and an unreadable letter's note keeps a reading rule
- A picture send that left a decision open tells the node why
- The drained answer's note gives the letter's reading rule, never "do not ask"
- The node's own reply to his words no longer makes them a late answer
- A relayed or drained Follow up with pictures stays a follow-up, with them
- A relayed Follow up that answers a decision reaches the session as that answer
- A Follow up that skipped the leader's route still answers its decision
- The strict raw field check lives in the shared module, not in a route file
- The raw fields stay home at the producers, the image rewrite keeps the compact tail, and the guard goes by what returns rows
- The raw view keeps a card-only message across the incremental join and shows a reply sent back
- The raw input and output view shows a reply exactly as the session wrote it
- An unanswered question keeps its thread's state, and an expired quoted mark is not read
- Quoted words are read only with the switch on, each as its own candidate
- A node's own thread move holds like a hand-off; the review's small items
- A kept thread follows a task its lead lists after the keep
- A short reply is read by the answered check, not taken for no answer
- The answered check reads his quoted words themselves, and no verdict pins nothing
- A thread a quoted hand-off's settle kept stays where it was kept
- A quoted thread no line spoke for moves only on the answered check's verdict
- Holding words never read as his answer after a quoted hand-off moves the thread
- The early first look runs only in the running pass's settings wait, and counts for the next pass
- A connect that finds a reconcile running looks at the host's server at once
- A Follow up reads only answers that were on his card, by the leader's clock
- A Follow up typed on a card reads the answers that card showed
- A round with nothing kept drops the privacy memo's rows
- The round's host privacy is worked out once for the same rows
- A node view shares the task list's id map instead of building its own
- Reset comes before Change in a shortcut row, so Change never moves
- A server that runs on through this Mac's restart reads as running at once
- A usage limit's line on a Home row never cuts its reset time
- A rule K read keeps an earlier whole mark; the owed read logs the confirm
- A round's manifest digest hashes only the rows that changed
- The own-row rule lives in the hosts layer, so a server with no witnesses loads no switch module
- Build the handed-work lookup once per list of tasks
- A process that decided to end never writes the launcher's ready mark
- A self-call past its caller's wait keeps the op's own time, so a bulk write's later rows still apply
- A resent read that named no wait_ms waits only what is left of its default
- A lost call is not followed or sent again inside a trigger check
- A lost read's in-process copy waits only what is left of its caller's wait
- A lost write's follow ends within the wait left plus a grace, and a stop meanwhile prints the call id
- A self-call waits to its caller's own wait, not the relay attempt's, and is short only once that wait has passed
- A cut hold covers an omitted wait_ms, keeps its note for a copy, and says its own next step
- A lost read is resent by every client after a short pause, for core reads only, with its wait cut
- No read retry inside the server; a self-call made past its caller's deadline waits briefly
- A wait_ms past the relayed caller's own wait is cut to it, and the answer says so
- The server's own call to its API waits what its relayed caller still waits, and a timed out read goes once more
- A lost call is sent again under its id on an awake machine too, a read at once
- Correct what waits for the journal repair, recovery wording, and a faster stop-script test
- Review fixes for the journal walk and torn tails
- End a torn journal tail before appending repair records
- Walk ACP journals in chunks, skip frame lines, repair off the event loop
- A refused close's words are read, and a gap is the same only by what it is about
- A gap told before the card read whole is news again when it comes back
- The card read skips a card its own line ended, words it settled, and a gap told in other words
- The transcript sweep keeps stopped sessions' saved heads across a restart
- The quoted hand-off is in effect only with each question on too
- A quoted hand-off mark lives at most 12 hours, and the switch is read before the thread file
- A quoted thread with no line in the turn waits for the turn's answered check
- A merge carries the quoted hand-off marks into the thread it keeps
- The follow rule leaves a thread a quoted hand-off marked to its sender's turn end
- The quote check before a send runs under the hand-off's own condition
- A quoted hand-off reads his own words the way the decisions do
- A quoted hand-off lists at the send and moves at the sender's turn end
- A quoted hand-off counts his words only where they stand as a quote
- A staple that fails on the network is tried again, so one DNS miss after an accepted notarization no longer fails the Mac app
- A send to a session not known yet waits apart from the drain
- The bounds on a person's saved words keep the newest
- Only a filing after the fact is judged late, on the leader's own clock
- A person's words at rest are bounded and stay out of the conflict log
- One bad filing neither blocks the drain nor drops words it could file
- The drain files a send it never delivers
- Only a person's send is kept as his words when it skips the leader
- A message filed late never takes the card back
- A send a host replica delivers while no server leads is filed when the leader drains its journal
- A send the companion delivers without the leader is filed when the leader drains
- A Follow up's thread rides the send through the companion to the leader
- A reply sent back for a host-run session no longer throws in the runner's subscriber
- The web-only deploy's build runs below the server too, from one build-priority helper both deploy scripts source
- The deploy's build runs under the utility QoS clamp on macOS, below the production server it starves
- The card read takes a work alias as a name, and a set settled whole owes no member list
- A page on screen is reloaded for memory only when two samples a minute apart are over the line, not for one short peak
- The Threads page draws agent words through inline Markdown
- A check's same-answer streak outlives a restart, is told again after a week, and a held deploy re-reads a planned restart while it waits
- The restart gap counts from the last planned server start, an app update's too
- The compaction hook names the tools to reload ahead of a lead's rules, where a cut cannot take it
- A check that gets the same designed answer to its call run after run is told to its task
- The saved strip sits right on the composer, as the approved stack design draws it
- An on-demand attach's read-on steps end at the attach's one deadline
- A read-on's slot has a longest hold of 60 s
- The runner tests a withheld end's card line over the window the hooks hand on
- The fold after a watermark reads exactly the stretch the stat measured, and a late one keeps its slot until it stops
- The fold after a watermark goes a step at a time and yields between steps
- A read-on past a tail window with no turn anchor folds the stretch after its watermark itself
- The read-on bound counts only read-ons open now, and one more waits its turn a while
- A withheld result is said when a card line is in any message of its turn
- A follow-up end said inside a withheld turn is heard at the drain after a restart, and a read-on keeps a turn held open at its window's end
- A session error card retired before it is published, or raised after its task completed, is not left open
- A session error card names its task even when its producer did not, so the task completing retires it
- A check keeps the name of the host row it was saved with
- A session still recorded on the own host row shows as this machine's on the phone
- A resume of a session in memory on the own host row runs here too
- The manager only sets the view of the own host row; the held follower is the daemon's own rule
- The reap, keys, slots and stop of a terminal read a record on the own host row as this machine; the pool lookups by a record's host are listed
- A check on the leading machine's own host row is armed on this machine's daemon
- The leading machine's own host row is never dialled, warmed up, managed or counted unreachable
- A shared document or his questionnaire is in his name, colloquial sends are sends, his dev-account rule frees that account only
- A host whose state is not known yet gives host.down no sample, not a 0
- On a card that asks him, a name places a person and a link a side fact
- The Threads page UI tests bring a control a full touch target above the chat box, and the conversation test checks its tap opened it
- A sent saved message never comes back, and a gone session takes its saved messages along
- A withheld result with no card line is not said, so the drain reads the turn with its words as before
- A host's turn end may say its words were said, classified as its own flag
- A withheld result with no card line reads nothing, so the turn's next end still answers his message
- The read-on's own switch says it keeps its own switch, as every such row does
- A read-on says each turn end once and only its last one live, writes nothing into the CLI, and is bounded per boot
- A withheld result says its end, and a restarted leader reads on from its last judged turn end
- A hold or the night gives no queue place, a stop before the run's own traps gives it back, and the caller leaves with no sent sources
- A fleet run keeps its place in the Mac's simulator queue while it waits, and gives it back when it ends
- Send all's confirm sheet lists what was asked; saved rows keep their buttons' identifiers
- A host already counted down stays down while a re-dial runs
- Stacked at the largest sizes, Browse folders sits far enough under the place order switch that a tap in the switch's reach picks it
- At the largest text sizes Browse folders takes its own line instead of breaking mid-word beside the place order switch
- At the largest text sizes the new-task sheet's Where block scrolls on the page, not over it
- The task page fits its sheet at the largest text size: session tags stack, and a tag too wide alone shortens
- The card-full read judges only the words of the write
- Each answer row on a card keeps its own accessibility id, and the after-Acknowledge test asks before it acknowledges
- Review of the unread-reply port: a reply after his Acknowledge is drawn for him, an answered card left with a held question goes back to work, only a card kept for a reply leaves on its read, the stands dot
- The thread move UI test taps its Undo before the notice passes, and a guard keeps every passing Undo tapped right after its wait
- A built-in plugin nobody set up is not named as needing attention
- The checkpointer's catch-all names a pass that threw, not a replication round failure
- A plugin that is on but not running here needs attention in the switch's confirm and result
- A thread card is told once per version by either reader: the check's telling counts only for the words it read, and the check reads the thread again before it tells
- Strip the card read mark from v1 answers with a key-path helper, not a status_report literal the writer guards count
- The owed card read after review: no door waits on it, one telling per thread card, told only while the card still asks
- The owed card read meets the repo's guards
- A card that asks the user and went through unread is read again until it has a verdict
- The checkpoint deadline counts awake time, and its tests wait on the work, not a clock
- WAL checkpoints run on a worker thread, never inside a commit on the loop
- The main Walnut's help line and tag name the CEO, never the retired Main
- Count a host-away poll by its own path, so a healthy host's panel never resets an away one
- A poll through one host outage is one warn line per caller and route
- The line about an old leader's tail is said by the next round when the process that settled it ended first
- A leader's copies to its followers go again when it gets the write permission, not at the next sweep
- The wait for a host expected back stays under the slow-read line, and a host still out costs one wait per window
- A read of a host's session in a window the host is expected back from waits for it
- Cache/asked-starts.json is decided for a leader switch (a host's place, kept), known to the backup check, and in the data-locations table
- Review round 2 of the switch's plan, result and takeover limits
- Keep a clone's install and link it on the next deploy of the same lockfile
- A hold note is read only while its own deploy runs, and a deploy clears only its own
- A deploy that has built and waits before it stops production names the wait in runner.log and to its callers
- A run of main asks ci-start.yml as it ends, so what follows it never waits for the next push
- An end that streamed nothing and carries the last end's words is heard in any turn
- One turn's words are read once within that turn of the runner, and a follow-up end said in a withheld turn is kept on the record
- The rebase onto the hand-off change: a hand-off row waits on its task
- A follow-up end is said once, and its words are read once by the words
- Every message of a turn is read, each part filed under the question it answered
- A status answer writes a thread's state and latest line only
- A turn end no result announced is read with its words
- Kept starts are read from their file off the event loop, the file is in the home manifest, and the kept answer's reason is one clause
- A kept start waits for its task however old, keeps the companion's origin, and runs as its record's caller
- A start kept for the Mac keeps its caller's trust, never drops a newer ask, and always runs or tells
- A start asked while the Mac is away runs once when it is back
- A poll through one host outage logs one warning per route, its repeats at info
- A Mac app take ends when the Mac sleeps, locks or switches user, and never types what it heard after one
- The old home's standby page tells a caller with no key nothing of the keys it does not draw
- A stopped switch's help names only the keys its view offers
- A switch's steps are listed in their order, the one now at its number
- A witness another machine of the set keeps is named by that machine's host row when its place names no host
- A shape drawn again reuses its own cache canvas, and a canvas the editor drops frees its pixels
- The card's own words come before the extras in the face, the audit keeps the plain face, and the parts sentence says each part rightly
- The card that asks him reads the same parts, the guard fills each carried field, and the first-message line survives the row cap
- The card-full read is given his own message rows and the parent's title the card draws
- A release takes only its own lock off the path, never the next holder's
- After the rebase on the hand-off change, one import of the answer facts, main's handedTo type, and a long hand-off row pinned as no reply for him
- The read mark and the word table are written the way their guards read them
- The held row's footer follows the card's state, and its Acknowledge sits on its own line, primary when it is the card's only one
- A reply after his Acknowledge is drawn with its own key, and the Board chip says the card's word
- An Acknowledge of holding words reads them as of their own time, so the result filed after it is unread
- A reply's words above a working or waiting line are its thread's description unless they only say someone is on it
- A reply he has not read keeps its card in his sight, whatever the thread's state
- An outage ends at any answer and at a long gap, counts untagged failures in a row, and is kept beside its peers
- A network that never answered is unreachable for every plugin, and its wait survives restarts
- An unreachable provider is a card only after hours of awake time
- A sign-in failure can say how to sign in, and the card shows it
- A UI-test launch never meets a system prompt raised on its own, and a code block's Copied waits through NoticeTiming
- A lock its holder gave up without taking it off the path is taken over by that holder, never waited on for the life of its process
- Words above a working or waiting line in the turn that handed his request on are the hand-off's row, never the card's description
- A status answer never fills a hand-off's row or drops its handedTo, whatever its state
- The reply clock reads the handed work from a module with no imports, so the web's card code never pulls the server's switches in
- A handed question's row and the generic waiting words share the one footer line of a holding row
- Every reader of the reply clock asks whether a handed task works, and the clock runs from its last change of state
- The node's hand-off note sits after the routes, and the watch test knows line_fills
- A hand-off goes with his waiting message, and only the node's own hand-off counts
- The page's first size after the Mac slept is never judged; the next sample is
- The brake takes a turn's rows before it awaits, an edit keeps the notice last, one rule says whose words a send holds
- A person's words lead the whole line, and the brake judges each of his rows by the turn that took it
- A person's words lead the line, and a turn that took them never ends on the agent-ack line alone
- The folded own host row's fields count as exact machine values, and a row with no hostname says what to type instead of a bare empty text
- The folded own host row's address has a Cancel and never holds saves unseen, a joined machine keeps its tunnel, the Walnut and tunnel are their own part, an IPv6 address is bracketed

## [0.6.42] - 2026-12-04

### Added

- The old leader's window acts on the switch through its console, and names the main Walnut by its machine
- Turn the automatic takeover off from More settings, still active until the standby reads it back
- The server's group also folds a needs thread it draws in Waiting; a live read checks every fold; Team Status keeps its Needs you picture
- A parent line links only to a card here, wraps, and offers Take out where Walnut placed it (experiment threads_layers)
- Between Working and Waiting a thread takes the server's group (experiment threads_working_by_task)
- Threads with parents are single cards, each branch says "Part of <parent>" and the title opens the parent
- Threads modes on the phone, Threads only as one column of threads, Pending triage, and thread layers
- A fire the previous machine began with no result is delivered again, by its id once
- A message on holding words is drawn among the entries as still waiting, with no Acknowledge of its own
- A holding part is no answer for him: no entry, still waiting, never news, never acknowledged
- A decision's question entry reads "<node> asks"; the entries spec asks, reads and asks again
- With threads_reply_is_card in force, a follow-up of his is filed as reading nothing
- A message filed as reading nothing is his word on a thread, never his receipt for what came before it
- The reply card draws its unread entries, each answer whole with its own Acknowledge
- Ack_answer reads one answer of a thread; on the last unread entry it is the card's Acknowledge
- With the reply option the card view lists its unread entries, oldest first, each answer whole
- The result of a held question goes under it
- A holding part gives way to the thread's next part or a write that answers it
- Each line's part is the answer under the messages its turn answered
- An answer can be a reply's part, and a whole reply never goes over one
- With reply-is-card on, the card shows two titles and the reply as its description
- The always-loaded card rule says the reply is the card, in fewer bytes
- A reply-is-card view, one card for one shared reply, and checks that read it
- With reply-is-card on, a card line's part of the reply is its thread's description
- The reply-is-card switch, the latest line fields and its width counter
- Stop the standby copy from its host's Details; its host waits for the stop
- A running switch keeps the links it needs: edits of its hosts refused, the menu says why
- The companion carries the Hosts read to the main Walnut while it answers
- A phone reads the standby watch's verdict while the main Walnut is away
- An org lead never backs a thread by being in a turn; only its tasks do
- A thread of the v1 threads reads carries its group and atWork while threads_working_by_task is on
- Every caller of the groups passes the node whose threads they are
- A thread with tasks that says working holds only while its node or a task works; every way into Working names its reason
- The header's task counts say their unit, so they read apart from the thread groups
- No agent acts on a screen its person is using
- A thread under another is its own card with one 'Part of' line; nothing is nested
- A switch stopped after the stop is resumed or finished from the old home's standby page
- The web groups threads by their working tasks and regroups when a task's status changes
- The server reads the switch and gives the thread-states route its working tasks
- A thread whose task is working is drawn In progress, behind an experiment switch
- A progress line in another language is shown translated, not only left out
- Settings > Remote Hosts starts, cancels and resumes a leader switch from the window
- Say when every file thread is held, and what holds them
- A nightly as soon as a commit's CI is green, and the stable is the nightly of 12 hours before
- A merge keeps the moving card's summary, and its record who opened it
- Another question of an open thread's matter hangs under it at every door
- A busy fill pill shows the progress cursor; the standard names the busy helper and the name that follows the words
- A progress line in another language than the user's is never shown or said
- After a compaction a session is told which Walnut tools to load again
- A surface that goes whole with its one card plays the same close
- A thread card that leaves fades as a grey box, then the cards below glide up
- The plan of a thread card's close, on a new glide curve
- The manager's test knobs name the program that runs the follower app (WALNUT_HOST_SERVER_APP_COMMAND)
- Save for later on the session page and the Chat page, behind the chat_save_for_later experiment
- Walnut puts threads of one matter under one parent by itself (experiment threads_layers_auto)
- More settings > Main Walnut shows the witnesses and the automatic takeover, which no window turns on while the way back is one-way or unchecked
- Set up a standby copy and the leader switch from Settings > Remote Hosts
- Every team row carries the unlink key: a leader's Team section and Workers list, and a worker's Leader row
- A streaming reply is held until it is known to stay
- Every place that draws a task's team ends its rows in the unlink icon
- A reply sent back for its language leaves every chat, live and in the history
- Drag a thread card onto another card or a parent card to hang it there
- A parent card with its branches as rows in every Threads list
- Threads hang under a parent thread: store, ops, routes and the one view rule
- The log says how long each card he acted on took to leave
- Save for later, saved messages that are sent only when you send them
- A card he reads carries its full context (experiment threads_card_full)
- Settings > Remote Hosts names the main Walnut and checks a move from the standby's row
- A card he acts on leaves in the frame of his action
- A worker's Team list carries the unlink icon on its leader's row and its own row
- Threads only shows a sent message at once in a Pending triage group, and keeps each task's folds
- Every leader keeps its threads true, and the thread check names a card whose task ended after it was written
- A new decision on an answered card's matter shows as one card
- Threads only is the task's Threads view in one column with the box under it
- Cap bun's package cache on every host, and fail when a new place for build output has no cleanup
- A join refused while its card waited on his decision is made once he decides
- The solo ledger is read only when it exists at the switch, its reset button runs on the server, and a built-in plugin is placed only where its lease is honoured
- The solo send ledger survives damage and is taken into the permit at the switch, and every plugin's handover on a solo leader is strict
- A placed plugin's sends are counted by a leader with no leader switch, so placement no longer asks for one
- A leader with no leader switch counts a placed plugin's sends once in its own ledger
- The new-task sheet lists tasks like the one being typed; a tap opens one (experiment)

### Fixed

- The Where picker keeps its wide layout in a narrow draft, a typed piece keeps the names starting with it, one machine's recent folders under it
- A part that opens names the main Walnut from the window's last answer, a first copy not yet there says starting, the tunnel's link goes to its row
- A copy's reason names its host through a replacement function, never a computed string
- A re-sent sample the store holds builds no row
- A read held by one direct call's own limit says so, not that a gateway ended it at 20 s
- His card reply counts as read only once the CLI took it, not at the write into a running turn
- A direct op call asks its route to answer within the HTTP client's own limit
- His card reply reaches a busy session at its next step, as his chat does, instead of after its running turn
- Main's iOS CI after the Threads modes land: the + menu's choice row lists its values inline, fullRow sets threads_only, a new UI test forgets the session pushed over the chat, the snap test checks order
- A write the companion forwards names its writer, so only a person's park of a task that asks the user goes through
- The compact card above a chat shows the newest answer's first lines clear of the fade
- The unexplained-name refusal stays as wide as round 3 measured it
- The unexplained-name refusal leaves out his own words and his everyday tools
- Card-full tellings never lower on a late write, the earlier note splits by the writer's label, and no read carries the record
- The card-full telling mark is a quiet store write, like the buzz mark
- The card-full rules drop four wrong gaps and refuse an ask's unexplained names
- The card-full read keeps its tellings with the card and reads the earlier note apart
- The boot catch-up of user words asks isFollower, not a companion check
- A page's read that overlapped the takeover's turn-off never drops it, an older read never draws over a newer one, the focus stays where a person moved it
- Check again never reaches the config writer; a press with no answer keeps the last answer, newer facts win, a started takeover reads apart
- The takeover's Check again only asks, the switch waits for the answer, plain words
- Check again on the takeover reads back without saying it turns it off again
- The takeover's turn-off is kept beside the home, and the focus lands on what follows it
- A previous summary's time starts with a capital, as every line a person reads
- The Earlier line says it holds answers he acknowledged one by one
- Each unread answer reads on its own, the card above a chat shows the newest, what came before folds
- A boot rebuilds only the search documents whose user words changed since the last catch-up
- A run going past the walk holds main's next run
- An attachment touched with the same bytes settles, so a boot never reads it whole again
- The CR rule settles no other send in any language, and the compaction keeps lines resting on his rule
- A leader's round works out its manifest digest a slice at a time
- The Threads only box never answers a card, and a card's tag word for Pending triage lives beside its group word
- A shown thread the server draws in Waiting folds there, an expired snooze reads the phone's rule, and the parent line's keys never overlap
- A finished result is drawn inside Done, and his own move drops the server's stale group
- A refused card says why on itself, thread cards keep the design system, UI tests reach cards above the box
- Review round 2: a launch marks the run sent before it records its id; a failed record is an error
- Review round 1: a launched fire records its id once, a removed fire row stays removed, switch-back wording, Health failure logged
- A card that owes him an answer never reads finished
- A held question stays owed until its own answer comes
- The chat top's fit and fade read one list of word blocks
- The card acknowledges what it drew, and a popped card draws the same body
- A session's own summary in the turn of its reply part is the short line
- An acknowledge reads only the answers the card drew
- A later answer never fills an older held question it does not answer
- With the reply as the card, only the chat composer counts as his chat for the settled rule
- A held question still waits in the overdue reminder, and a message that reads nothing is no receipt for the answered check
- Drop a holding-row colour rule the box's own words override
- The holding row's box says it keeps no earlier note, as every mount of the box does
- CardView's waiting keeps its one-rule shape, with holding parts added beside it
- A reply's part is never read as one reply shared with another thread
- The store reads only threads_reply_is_card before it files his message, never rewriting the switches it needs
- In the chat top the entries' list is the one scroll; the reply spec reads the note in it
- An entry's Acknowledge goes by the one rule; in the chat top each box gives way, its Show all in sight
- A node's ack_answer is read against his words as its close is; the guards list the new readers and writers
- A field the server deleted leaves the card with the record, not at the next read
- The reply card draws its earlier note under the clamped box, never inside it
- The latest-line rule wraps the mutation, as the store's other rules do
- A move of a thread's state clears its old latest line at every door
- The opened reply box shows a thin scrollbar and fades its end while more is below; the spec reads colours through css-color
- A status answer's result is the description unless this turn's part wrote it
- With the switch off a thread's description is its reply alone
- The reply rule says each thread's words, then its line
- Rows read with answer_max never carry the reply whole
- The card view returns the earlier note apart from the description
- A reply's part whole reads only beside the reply it was written with
- A card with no words takes its own thread's words from the turn's stream
- A result he has not seen stays on the card when a new reply part replaces it
- The web card asks the one in-force rule, and an older line's summary stays its words on a lines-only turn
- Above the chat the reply box gives way like the summary did, and the spec covers the chat top and dark
- The open card shows a grey line only for a latest line of its own, not the description's first sentence above itself
- The turn's earlier lines are read as they name threads now
- What a session is told says the words go in the reply
- A long reply part is kept whole beside a bounded reply
- A new description with no latest line clears the old one
- The reply-is-card switch is in force only with card lines and one matter on
- A stored part of a reply wins over the newer answer it is a part of
- A final message of card lines only takes its parts from the turn's words
- A latest line over its cap is written cut and told after the turn, never held
- A run's legs that cannot be read hold no new run of main
- A copy's task order is read from the id index, not a walk of the whole table
- A run's jobs are read 30 a page, so a big run's list answers
- The refused standby stop's server sentence says the outcome first, apart from a session stop's words
- The standby stop's last review: Remove unlocks only for a stop of that host's copy; off here reads as unconfirmed there
- A running switch also holds its hosts' update and tunnel; the refused stop says off here is not off there
- The standby stop names the host it was confirmed for, and says what still runs
- A start to a daemon that hands the CLI its settings inline packs the long hooks
- A churn round holds a remote copy no longer than its size pace
- A segmented switch never cuts its words: it collapses to one menu key where they do not fit
- The task cache takes a copy's moved rows and new registry in place, on the companion and on a host replica
- A claim that landed is checked with an lstat, so running out of file descriptors never strands it
- The paused-goal message is sent while the turn is open, before the pause request is answered
- A claim that landed in the lock its holder just moved to its grave is not taken for the lock
- The away view says only what the check established, and offers no leader-only part
- Nothing on the Hosts page writes while the main Walnut is away
- The away line in plain words, Taken over under the page's own line
- The Hosts page reads only while the main Walnut is away, Overview included
- The phone's away view after review: clocks, lost notes, paths, host calls
- A split that takes out what a merge put in stands alone
- Walnut's merge across two nodes always asks the second read
- A stopped takeover watch's round in flight begins nothing (no begin claim, no verify of the copy) and stop() waits for it
- The merged and popped cards pass the list's backing node, and a guard reads every caller of the groups for its node
- The Threads list holds its backing node in one const, so the memo's deps name what it reads
- Review round 3 of the trigger-fire ledger: cache/leader-op-runs.json is leader data in the manifest (a copy carries it), a server that cannot note it leads its data begins no op, and a handover's outcome renews end after 6 s
- Review round 2 of the trigger-fire ledger: an op of an earlier process passes for the next id only when no other machine led this data since, a handover carries its whole backlog of outcomes, and a refused try keeps the retry clock
- Review round 1 of the trigger-fire ledger: a proposal carries at most 200 op ids, a try begins at most 50 fires, a restart mid-try goes on under the next op id, and a held op is never reported not-sent
- With the automatic takeover on a trigger fire registers its op id at the witnesses before it is delivered, so the new leader sets aside a fire the old one began (never delivered twice)
- A host replica takes its leader's task order by moving only the rows out of place, and a trigger tick starts checks within a budget
- The claimed-version words of a rehearsal count only with the test gate open
- The minute sweep keeps a connected host's behind clock seen
- A host a day behind this Walnut's build reaches Health, whatever holds its update
- The sign-in ring is limited per task, names only the tab's own site, and says when it did not ring
- Every sign-in only the person can do rings them, not only a passkey
- The test kill points and knobs of a switch job take effect only with the test gate open
- An update's own files with no update judged void the part (rule A), never fail it
- The words of a send on its way written again into its key stay the draft
- A refused send's words are stored as they are shown, and words written after a send show again
- A refused send's words come back to every box that has no row to keep them
- A thread card drawn again during its Follow up no longer keeps the sent words
- The store says what a box shows for a key, never the words a send took
- A Part of title wraps whole and links only to a drawn card; moves keep mod+z; the chat top opens its pane
- A tab let go turns its popups and its passkey watch off one after the other
- The passkey watch's print answers only for its own function
- The passkey ask names the tab's own site, and a page that asks as it loads is held
- A passkey request in an agent's tab waits for the person, who is asked
- The standby page takes one command at a time and answers as before when the home's config does not read
- After its one reload, a page on screen waits off screen for its new process
- A card drawn outside the Threads list reads the live tasks for its badge
- This run starts when the server starts, not when its process did
- The tunnel goes to the machine, never to another name of it
- Cache/loaded-tools.json is a named path of the home
- A saved message being edited holds a push navigation until it is saved
- A failed RPC whose host is away is a warn, not Walnut's error
- The churn round refuses a revoked host and its timer is classified
- Task churn builds a remote host's copy only when it could go
- Pending triage stands after the cards that need him and before In progress, in both layouts
- One memory reload per page process, then a new process
- The progress-line translations are on the memory ledger and capped by size
- An upload channel cut is no lost copy link; a lost link ends the final batch before its next batch
- A held copy link that dropped ends the switch stop's final batch at once
- A told machine is asked again under every row, and the wait's words name its way out
- A machine's drop and stop count under any of its rows
- A drop counts as delivered only when the machine's daemon took it
- A placed plugin's silence counts only when its machine cannot start it again by itself
- A streamed answer is timed to its first piece, not its last
- A routine slot that registers its op id has one door, its begin: no check line before it
- The layered one-matter rule is swapped in by a function, not a replacement string
- A session message's markdown body stays in the flow, one overlap layer fewer per message in macOS WebKit
- The first paint and a fork's ancestors answer by the request ceiling too
- A draining link is not closed, and planned link losses leave the drop alarm
- The file pool watch judges the loop by a heartbeat, samples gently, and is classified
- The asks-user park keeps the park gate's and the phase readers' counts
- A host that does not answer the direct gate's question holds the send, the Mac unasked
- The Mac never gives back a send whose host takes it only through the Mac
- The @ios selector skips this computer instead of stopping, and a wait says it is never picked
- A send id the server settled for good is spent, and the guard reads the whole function
- A run from a session on another fleet Mac never picks that Mac
- A Resend, a Follow up and a Needs you answer say held and keep one id per retry
- A send the server keeps for an away Mac says so where it was sent
- An installed plugin's named write is counted on a leader with no leader switch too, and only a once-placed plugin runs as its call's action
- The leader counts an installed plugin's named writes and runs a call or route write as the same action as the machine it forwards it to
- A leader with no leader switch counts its own sends of a plugin it placed elsewhere, so a send made there is never made again here
- The budget poll never waits on a dial of a host that is not connected
- A grown transcript's rewind probe reads only its appended bytes
- Ci-start waits for a run by the clock, not by a count of reads
- The companion answers only the starts of tasks it made; kept-local calls never reach it
- A task the companion made while the Mac is away is never "no such task" on its host
- Ci-start asks for a release check again when the newest green commit has no nightly
- Review of the cadence change: the republish checks are pinned, due reads nothing at no gap, and the README says the new cadence
- A merge never drops a result he acknowledged, and the branch class reads apart from the join
- One rule names the three ways, and his own merges carry nothing
- Gh answers of the CI scripts have room for megabytes, as a page of 100 runs is
- One silent host link is warned once, not once per read it cut
- A browser under automation is an agent on the queue routes too
- His Delete of a host row withdraws the reply whichever removed step lands last
- A moved reply goes to the new owner only when its row was taken out before anything read it
- His reply reaches the node that owns its thread now, and a closed thread never takes it
- Words a person typed leave a session's queue only by his own Delete
- A held job lock is a coded refusal (409 switch_job_running)
- A settle is dated when the session went idle, so a restart's ask adds no turn end
- A turn end heard twice is one end, so the op of that turn still stands
- The danger token is scoped to dark, light keeps the family look
- Refresh says it waits only after its own click (demo inventory, Time first load not)
- The card keeps its danger words at 4.5:1 in dark with a token scoped to the card
- A Fill that waits stays shown when the pointer leaves; the save target is fixed during a request and the key's words follow the target after it; Never says what it does
- A danger key's words read at 4.5:1 or more on its fill in dark too
- Hello Walnut derives its off fill from the text colour and says Sending once; the recording key's name follows its words
- The demo's keys are the console's own family keys, and each says in its words what it is doing
- Every entry of a key that waits goes through one busy helper, and a new handler that waits without it fails a test
- The primary key's words use the theme's accent text colour, so rest and busy read at 4.5:1 or more in light
- The 12px edge is the event form's; the phone test measures the tapped element
- A settings row that is off keeps its keys reading off
- Asked to delete a paused trigger, the red confirm is the one main key
- Every key that waits for an answer says so in its words and in aria-busy
- A demo or sample key that waits for its answer keeps its look and says what it does
- An agent's history read keeps the progress lines the phone leaves out
- The hooks' checks each answer within a deadline, so a busy server never loses the answer
- The source job reads and removes its cancel request with fs/promises, so its waits hold no sync read (sync-fs-in-async-loop ratchet: source-job.ts 5 -> 0)
- Review round 2 of the late cancel: the rehearsal counts the stop from its request, and the doc says the last look is part of it
- Review round 1 of the late cancel: the record says what decided, the cancel's own time, the lock as refused
- A cancel after the final mark follows the switch to its real end, and a refused switch command never reports another switch's outcome
- The open-time check never sends a new decision back to a card that refuses it
- A task that asks the user is never parked; its park is Needs you with no clock
- A second jump in one Threads view keeps its mark
- The Settings pane on Mac WebKit stays tiled, so a disclosure or a pane change never leaves its old layer behind
- One "no such ask" from a leader that is still starting never makes a machine stop asking it
- Each daemon answer carries the connection it was asked on, never an object kept between reads
- A plugin whose handover never overlaps loads only on the leader's yes given to this process
- The wait for a machine to confirm its stop promises no time while that machine's link stays up
- The move back shows its stage with the experiment off too
- While a machine's link stays up, the words promise no takeover the leader will not make
- A plugin whose handover never overlaps goes only to a machine that asks before it starts one again
- A daemon answer from an earlier connection of the link never lets the leader's silence clock run
- A plugin the lease holds while its spec still names it stays in the applied list
- A server that starts again asks the leader before it loads a plugin the lease stops
- The handover words say the wait is about 3 minutes, never at most
- A plugin coming back to this machine shows its handover stage, never "runs where Walnut runs" while nothing runs it
- A daemon answer kept from an old link never lets the leader's silence clock run
- A server that starts while the leader is away counts the lease from the leader's last word
- A plugin its lease stopped starts again only on the leader's yes, asked after the link came back
- A placed plugin never runs on two machines when only the way back is cut
- A line that moves the card's state always has its words on the card
- A late status answer finds its turn as the latest end at or before its time
- A line whose words do not fit above the picture still moves the card's state
- A turn's bound after a restart is the session record's turn ends, never the stored report
- A status answer's line yields to the op of the turn it is about
- A refusal every Claude model shares moves to the menu's GPT model, and the words are never dropped
- A write rule settles its own account step, agent settings are a step, lost guidance is weighed by meaning
- The boot reconciler leaves the sessions this server run started itself
- A held close lets go at a key, and a put-back pull goes back while a close holds the box
- A card the close motion puts back never moves the list in WebKit
- The close motion reads presses on the page clock and says what it did
- A layer change is no leave, and a held card stays while the pointer rests on it
- A card held for the pointer keeps its room only for a while
- A hidden page plays no close motion, and one still playing ends at once
- A close glides only the cards in view and one screen below
- A close motion run reads no style when it attaches
- With the close motion off, his own leaves are not written down
- A keyboard close moves the focus on again when the focused button left with its card
- The slow-send line splits the hints step into config, target, thread filing and user ask
- The kept-row re-seed never throws on a malformed entry, and a task's memory copy is read again when its size changes
- The task projection projects and measures a row once per row object
- A whole-store write keeps the cached objects of the rows it did not write
- A service daemon keeps its own stdout and stderr logs bounded
- A host's calls that need the leader wait out the daemon's own restart too
- Walnut's placements are drawn only while its switch is on, apart is strict again, and real use logs one row per event
- Only a person's Undo holds Walnut's key, a no is recorded only for a parent he did not give, and apart holds against what it names
- Walnut's placing under parents stops at a leader switch, yields to the node's word, and reads only live nodes
- Walnut places a thread under a parent only when three readings agree
- Walnut's reading keeps later bugs of a delivered feature apart from the thread that built it
- The setup says an unread companion pairing as unread, and both guards list the setup's endpoint read and its config notice
- The setup's undo refusal carries its 409 status, and the witness read's helper is witnessSeenOf, not a name the ask guard reads as its primitive
- A read result may go under a later line, a full card is told to write itself, and an op of no known turn is told truly
- The Stop check reads its turn's bound once, before the turn's end can move it
- A summary a decision line wrote is never read as the next turn's op
- A later answered or done line puts its words above the node's own result
- A card line yields to its turn's own op after a restart, after thread_create, and as a decision
- An away answer nobody read is not the outage's first
- On a phone the session a tap opened is the session on screen
- The picker's arrow keys walk its options, not the filter box's mic button; no Enter-to-pick in its filter
- A branch opened in place stays in view in WebKit; guard entries for the picker's filter box
- One Undo toast for layer moves, and a Move under list that stops at 8 rows with a filter box
- An undo reads every witness with its key once their setup began, and never runs beside one
- The setup reads each picked witness before it saves, and can be undone while none is set up
- The unlink key sits inside the row's column with a gap, not over its edge; the team unlink runner can reuse a derived data tree
- A board card's open subtask wraps its title beside the unlink icon
- The unlink icon stays off finished subtasks, hands on the keyboard focus and costs the workers line no redraws
- A thread's card and a task's Action needed line lead with the summary too
- The saved messages hook keeps no render alive
- The CLI's error lines that say one more sentence are still its lines
- A real resend answers his message; CLI limit lines read whole
- A turn ends at its engine error, judged by its mark
- An engine's error line is never the node's answer
- The message action strip comes and goes without a fade, so no reply leaves a layer under a still pointer
- The layer drag title and the moved badge meet the web guards
- A jump outlines only its latest destination
- The dragged title stays in the window and off the card it would go under
- The parent card says its counts once, in one line
- A branch row's dot is by its kind in every layout, and its link reads Open in Needs you
- The ops say a parent's write is refused while threads_layers is off
- A closed or acknowledged parent thread with one branch left draws no parent card
- The open route's guards read the one-write parent
- An Undo of a move under a parent keeps who hung the thread there
- The parent card counts only branches, shows new arrivals, and looks like a card
- Show on a Needs you card reaches a parent card folded in the flat layout
- The parent thread is not a branch row, and the parents are read in one pass
- Parents stay one level on disk, no write makes a cycle, writes wait for the switch
- A cited task's working dot and the message action strip make no layer per change in macOS WebKit
- The count gap's exceptions stop where the user still has to act
- No length hint on a card summary while full-context cards are on
- The full-context reader counts as a gap only what the user tracks
- Only a poll that waited logs "list slow"; a slow read a good answer stood in for is told at info
- A saved message's notice closes with the one NoticeClose; its failed send keeps the catch the dedup guard reads
- The ended sweep keeps a card whose answer he has not read on a completed node
- The ended sweep closes a card out of his sight on a node whose own task is complete
- Chat messages' boxes are positioned, so a streamed code block is no new layer per delta in macOS WebKit
- A local task's note items for the user are written in his language, and a reply of 8 English words is sent back
- A new session's cron bookkeeping takes the process identity again once its start time lands
- A session column on Mac WebKit drops the old layer surfaces of rows off the view after a width change and after rows are drawn
- A card in several pairs of one prompt keeps its side
- A send in an Org node's chat draws its panel and chat half as often, and reads the queue once
- The log row of an answered card's read says what the read found missing
- ResizeObserver callbacks that write layout wait a frame, and a loop's log line names each box with its depth
- The left-card readers of the thread store are lean callbacks
- The task search shortcut reads layout only for its own keys
- Saved message edit takes the mic; the saved line is listed glass and store lock
- A Stop voids only its own session's reads, a poll that waited through one reads again, and stale answers keep the host's ages
- A servers poll takes the last good answer while a slow read runs on
- /api/config names the web app's commit after a web-only deploy
- A routine letter's card note reaches the session in the send's answer
- Each split line cut at the cap is told by its own name
- An answered card's read never holds its call's answer past 2.5 seconds
- A card's telling counts only once it reached the session
- The card-line rules say again that unreadable lines come back
- A routine letter filed as a card and a decision's since words are read too
- With threads_card_full on, a path never stands for the text he sends
- A line's summary is never cut short without a word (threads_card_full)
- The Remote Hosts leader parts meet the repo's ratchets
- The readiness check keeps a part's own error at its deadline, waits the commit window, and a phone names the main Walnut's machine
- The readiness check never reads a part it did not reach as passed, holds back while a switch runs, and has one deadline
- Pending triage folds to one line with its count until he opens it
- The timer that ends a left card's hold ends the mark itself, with no padded delay
- An opened conversation stays at its newest while its pictures load
- A failed write takes away only the mark its own action set
- A conversation opens at its newest message
- The looks rule reads a card's question whole, quotes included
- The place and looks rules read a card's question, never its body
- A result under a line's words keeps its own time
- The status answer's lines that wrote nothing are told to its session
- A line kept off a card for its result says how long its words may be
- A card Walnut settled opens again only for new words
- A card composed by a line keeps its result after the switch goes off
- A line's words go above all he has not read, the card's own earlier note included
- A status line with news opens again a card Walnut closed by itself
- The store's refusals of line writes are said by writeOwnThreads itself, no new store export
- A composed card keeps its result when rewritten, and a refused line write is accounted
- A status line's newer words are never dropped without a word
- A team list keeps its keys to itself, closes when the link goes, and holds the unlink icon on the row's first line
- A take-back's delivery and a recent touch's save are tracked, so a test's teardown waits for them
- A session:send that takes a second or more logs which step held it
- Whole answers are told at 500 tok/s, and a call with no tool before it starts where the last one ended
- A card still on its way has Follow up only, and his Acknowledge waits in Pending triage
- A speed no model decodes at is never shown, on the web or the phone
- A remote history read answers by a 4.5 s request ceiling and goes on
- A model call whose answer arrives whole is timed from its request
- A burst of one program's starts never holds another's on the spawn pool's thread
- The server's stop closes the daemon dial gate before any await again, and a solo leader's built-in that still runs here is never said to be starting elsewhere
- The task-dir sweeps read the disk off the event loop
- Trigger checks queued behind the store lock share one locked section
- A session reaped inside its start-time window signals its group on a proven identity, and two late checks
- The stop, exit, reap, start and idle-scan paths run no synchronous child process
- The restart ride skips trigger checks, cuts default waits, ends with the newest answer
- A read cut short by the server's own restart waits for the next server
- A host's calls that need the leader wait out its restart instead of failing
- The open's status backfill and host learning stop scanning every payload
- Read the Walnut id where the home is, and ratchet the driver's product imports
- A notice no longer makes a plugin App that fills its box scroll
- A session's speed sums from the old counting rule start over
- Every place with Approve leads with the summary Walnut wrote
- The Threads only box never answers a card; only a thread's own controls name one
- The speed average counts only turns measured whole
- A call this server's own stop cut short logs at info, not a warn line each
- The one-thread read marks his replies seen itself; one seen note per reply, only on a row still waiting
- A reply read early says so when it goes, is marked only when shown whole, and is never dropped on close
- Reading Threads never takes a person's queued reply back; it still goes as his own message
- A host call's host_offline is a host away, so a poll through an outage logs one warn line
- A turn that starts without its Walnut tools counts as tools_gone even when they come back before it ends
- A folded card still comes back into sight while the one-card switch is unread
- A folded card moves only by its own join, and only a read switch moves folds
- Turning the one-card experiment off brings folded cards back
- Threads only on a leader is its Org rail's own Threads view, grouped by state once the Brief is off
- A polled budget read waits at most 4.5 s on its host
- A refusal names the model the turn ran on, not the one Walnut set
- A rewrite still in another language is sent back once more, and a hook count that only just passes is read again from the transcript
- Only a pending decision card counts as set aside for a join that waited
- A join that waited on his decision never hides a card he sees
- His no-ask rules settle the step they name, and deleting his data is a step
- The wording of answered and done follows the config from the first prompt built
- Classify workspace.pruneBuilds with the task folder cleanups in the command ratchets
- Kept and open workspaces lose their rebuildable build output
- Antigravity's notice says what its 2026-12-01 terms say: running agy through a third-party UI over ACP is permitted
- Only a file whose block and scope are known counts as an older version
- A quiet note held for a stopped session logs its age at 4, 12 and 24 hours
- A restart's new version of a moved block replaces the old one
- Voice Accuracy hears a long take in the pieces dictation heard it in
- Every segmented switch keeps a 44 pt touch, through one WalnutSegmentedPicker
- The new-task draft fits the desktop app's window and never scrolls
- Specs name the fixture's machine by the surface they read, and the iOS UI shards even out
- The solo counting question lives outside the switch's folder, so a Walnut with the switch off loads none of the permit
- A phone's first load waits for the first list, not for an empty one
- A host command that hangs never holds a servers read
- A standalone link key takes a 44 px target on a phone

## [0.6.41] - 2026-12-03

### Fixed

- A turn that starts without the Walnut tools the turn before it had (Claude Code gave up on Walnut's tool list just before, as at a wake from sleep) is counted when it starts, and Walnut's MCP server is restarted so the running turn gets the tools back; a host's Walnut MCP server started from an older build than its machine runs now is restarted between turns
- A tool call that leaves out a required argument is told what the argument is; words to find given to a tool with no search are told so (pointed at `search` where it holds what the tool reads), an interval given under another name points at `every`, and a thread's question given as `ask` is told where it goes

## [0.6.40] - 2026-11-30

### Added

- A pain's guard may live outside the repo (checked where it lives, run where it can), and a rule no code can guard is rule only with the daily audit as its guard
- A request from this computer counts as the person only with his client's proof

### Fixed

- Work handed on with no thread named still puts the task on his card
- A script's words are never the person's, in any local proof mode
- A pop-up hung on its key by CSS stays inside the window
- Log unproven local calls at info, never warn: the observe record and enforce's expected turn-aways set off the log-spike alarm
- The swept no-session decisions change only in enforce; the forward proof never reaches a route, a plugin or another server
- No caller is the person by lacking a session id; the person's forward proves itself
- Close the last ways a copy of the data reaches real accounts
- A subagent_run cwd missing on the caller's host is refused to the caller
- The stable's plan reads a long git log whole: every release script's child output has a 256 MB buffer
- A thread card's Follow up box stays above the keyboard
- Every request drops agent-written Walnut marks; the server's host gets the session's origin too
- A request to the server's own host carries the caller's mark
- A server on a copy of the data never writes to real accounts
- A load probe asked before the test seam swapped its prober writes nothing after it
- Every screen writes a point in time one way, and the Time page speaks English

## [0.6.39] - 2026-11-29

### Changed

- The session daemon keeps its own files (port, pid, session registry, programs, trigger state, logs) in `~/.cache/open-walnut` instead of `/tmp/open-walnut`, where the system's temp cleanup removed them after days of nobody touching them. Logs and pasted pictures stay in `/tmp/open-walnut`. Nothing that runs is moved: an existing install changes dir at its next reboot, and an older release still finds the daemon and its sessions (a downgrade keeps running sessions)
- Remote Linux hosts now always run the compiled daemon (a daemon binary or the walnut file); a host where neither runs (node-only) is no longer supported
- The one Walnut service is on by default: a remote Linux host under the service launcher runs its Walnut server and its session helper as one program; `hosts.<name>.service_offer: false` or a stored `host_service_offer` list keeps a host on two programs, macOS hosts are not offered it yet, and a `host_service_offer` set to null now means every host, not none
- A remote host two Walnuts share becomes the one service of whichever leader asks first; the other Walnut's running sessions keep their CLI and their conversation, and it keeps sending to them and hearing them
- On one computer account, the Walnut server runs this computer's sessions in its own process: a second server on the same daemon dir refuses to start and names the running one (pid, port, data dir), and a newer server that finds an older one's daemon program takes it over, its sessions adopted with their conversations
- With the experiment "Small hosts run the one Walnut service, without a copy of your data", a host's Walnut switch turned off means the service runs there with no copy of your data, no port and no console (about 170 MB of memory against 80 MB for the session helper alone); Linux hosts only for now
- A plugin op's answer, and the `api` op's answer for a route that carries outside text (plugins, letters, notifications, the mail router, any method), reach a session or a script inside an untrusted-data envelope: the value is under `external_content.data`. A script that parses such an answer (`walnut tools call calendar_query ... | jq`) reads `.external_content.data.events` instead of `.events`. A trigger check script, a plugin's own `walnut.ops.call` and a person read the plain value as before

### Fixed

- A session whose process starts while the Mac dozes keeps its Walnut tools: the tool list it was last given answers at once, instead of waiting on the server until Claude Code's own timeout fires at the wake and drops every Walnut tool for a quarter of an hour
- A tool call with an argument the tool does not take is told what to send: host_copy reads `src` and `dest` as `from` and `to`, a short choice (`sort: "updated"`) names its option, and task_get, trigger_list, human_inbox_list and host_copy say what their wrong keys meant
- Arming a real-use watch on a target used too rarely to judge (a route called a few times a week) now says so at once, with its uses of the last week, instead of the watch ending "No use" days later; a "Too little use" verdict no longer asks the task to fix and ship again, since nothing failed
- A real-use watch on a route a Walnut tool calls (`POST /api/v1/hosts/:host/exec` for host_exec) counts the tool's calls as the route's uses, so it no longer ends "No use"; the tool's own waiting time stays out of the route's latency
- The server no longer stands still for about three seconds a minute after each start: judging the ended real-use watches again reads only each target's own rows, and the server answers between two watches
- A trigger check's Walnut call that Walnut refuses as written (arguments the tool does not take, a tool name that does not exist, bad JSON, a step only a person may take) is told to the task that wrote the check, for every tool and from every host, and `trigger_test` names it, so a check that drops the error no longer stays quiet and blind. A check on the Mac can now call a plugin's tool
- The server no longer freezes for one to two seconds every hour: the session daemon's hourly cleanup of old pictures and logs, and its sweeps of old session streams, now read the disk without holding the server
- A session daemon that keeps running after its port, pid and instance files were removed (a temp-folder cleanup) is found through its instance lock and used, then updated as usual; sessions no longer fail to start with "port file not created within 10s", on this machine or a remote host

## [0.6.38] - 2026-11-28

### Changed

- The session daemon keeps its own files (port, pid, session registry, programs, trigger state, logs) in `~/.cache/open-walnut` instead of `/tmp/open-walnut`, where the system's temp cleanup removed them after days of nobody touching them. Logs and pasted pictures stay in `/tmp/open-walnut`. Nothing that runs is moved: an existing install changes dir at its next reboot, and an older release still finds the daemon and its sessions (a downgrade keeps running sessions)
- Remote Linux hosts now always run the compiled daemon (a daemon binary or the walnut file); a host where neither runs (node-only) is no longer supported
- The one Walnut service is on by default: a remote Linux host under the service launcher runs its Walnut server and its session helper as one program; `hosts.<name>.service_offer: false` or a stored `host_service_offer` list keeps a host on two programs, macOS hosts are not offered it yet, and a `host_service_offer` set to null now means every host, not none
- A remote host two Walnuts share becomes the one service of whichever leader asks first; the other Walnut's running sessions keep their CLI and their conversation, and it keeps sending to them and hearing them
- On one computer account, the Walnut server runs this computer's sessions in its own process: a second server on the same daemon dir refuses to start and names the running one (pid, port, data dir), and a newer server that finds an older one's daemon program takes it over, its sessions adopted with their conversations
- With the experiment "Small hosts run the one Walnut service, without a copy of your data", a host's Walnut switch turned off means the service runs there with no copy of your data, no port and no console (about 170 MB of memory against 80 MB for the session helper alone); Linux hosts only for now

### Fixed

- A session daemon that keeps running after its port, pid and instance files were removed (a temp-folder cleanup) is found through its instance lock and used, then updated as usual; sessions no longer fail to start with "port file not created within 10s", on this machine or a remote host

## [0.6.37] - 2026-11-20

### Fixed

- The old-kernel rehearsal finishes an interrupted dpkg before it tries the qemu install again
- A passing notice sits above the review bar; the search guard sees plain search fields
- A task's own trigger fire and wait clock reach a cold session at once
- The disk alarm's sweep runs as a low-disk round while the alarm rings
- Identify credential owners and share renewal letters
- The user's own yes for anything involving others, his name or no undo, whatever the Approvals switch says
- A browser that went quiet with agents on is named as closed, not as switched off
- A node's teams clear the notice stack; Files helpers read the chip, not the explorer
- The compact bar's actions end on the page's edge again with a kept scrollbar gutter

## [0.6.36] - 2026-11-19

### Fixed

- A box moved off its end and back is not sent there on its next resize
- Plugins load from the stage's own copy of the dependencies, never the checkout's node_modules
- A merged change says why it shows no deploy, and the card reads the watcher's real read time
- Hand phones the MagicDNS name, and let the iOS app open *.ts.net over http
- The gutter probe joins the scrollbar probes, and the highlight guard lists it
- The kept scrollbar gutter comes out of the pane's own padding, and the mail Tab order follows the moved head
- A link silent since the latest wake or network change is logged at info
- A host problem no retry heals reaches the person, cloud companion kinds included
- An unreachable companion is one outage line, not a warn per push
- A record read never joins one already sent; one shared-read helper
- One shared record read per session, shown panels first
- A shown chat's record read takes the kept connection with its first screen
- What the notice stack covers stays reachable and still, on every page

## [0.6.35] - 2026-11-18

### Added

- A calm change card that says where a deploy stands, and one pull request status per row
- A task's change links show their review and deploy status, behind an experiment
- Every chat is grey and quiet, one palette for all of them
- A session's LINKS list is the task's whole set of three, and plugins add link kinds
- Quiet holds every notice outside the window; Walnut Health looks into its own errors
- Tag a task's model requests with its project
- Main and every VP tell the user a team's conclusion only once checked at its source
- The Draw dialog opens as wide and tall as a session window in full screen
- Open in Chrome from the task's Browser view, live, idle or replay
- One issue is one task, and its steps stay in it
- Every router finds an item's owner by one search process, with no VP tier
- Glass overlays and switches, and every calendar setting is kept
- The lock on a kept row unlocks its session panel, and locks it again
- One rule for every notice; Walnut's own errors go to Walnut Health
- Find a work's owner by search and meaning, never by the format of what a message names
- Each open logs when its history is current
- Desktop-calendar style grid and new-item popover, Event by default
- Each drawing has one task and session for its assistant, and Make a diagram and Text to diagram go there in the App
- The Agenda and the Scratchpad are two side bars side by side, each its own width
- A route line says which router processed an item, then what it decided
- A session on another machine uploads a file from the browser's machine with the person's yes, and its tabs are its task's
- Every plugin is configurable by talking with an AI
- Hand work by deliverable, and check it on the server
- The assistant's empty chat says what it does, with drawing asks, not Walnut's general starters
- An assistant beside the canvas that changes this drawing
- The toolbar shows each tool's letter shortcut, and More tools opens from three dots
- Talk to the router, the CEO or any VP about a mail, from its reader
- Import Notion pages into Walnut notes, keep them current, and organize them with undo
- Full screen, close on outside click, real names, libraries, AI diagrams in the canvas, apps in their own window
- Chat messages go through the same router as mail
- Three pages side by side, every column with its sibling, closes that close one page
- A Tree Mode send's framing folds under one marker and names the question's id
- Host alerts are notifications, and every pop-up sits top center at one width
- A Walnut subagent works like a native one
- An editable whiteboard app the agent can see and edit, an App beside a session, and open/recent/pinned apps
- Subagent_run takes a host and runs the step there in a copy of the caller's work
- Replay as picture, filmstrip, time ruler and an always-visible step list
- The session note is the top band of the composer card
- A temp-dir draft path handed to the user or a lead gets a note
- Adopt existing hosts onto the network link
- Share dictation across text fields and wait before saving
- An Org node keeps the panels locked on Home beside its chat
- Trigger_update changes a trigger in place, and every fix hint points to it

### Fixed

- The card's title and a step's result drop the native title that only repeats them; the in-place peek shows cut-off text
- The preview state cap reads as a byte size, so the window-number list drops it
- The quiet ratchets know the one exit and the push gate; Health host rows use the shared failure text
- A reconnect or a restart of the server goes on sending each host its notes' changes
- The shortcut finds a framed sign-in, and the toolbar count counts a login saved twice once
- A slow host link answers a chat's full read with its tail, and the turn backfill finds its window without a search
- A closed task's change is followed while it still deploys, for up to a week
- The Open in Chrome error line carries no title repeating its own text
- A session's link through the v1 route is the agent's too, and a person's own add takes a link back
- A link tag a session writes through task_update is the agent's, so a later LINKS list may drop it
- A pick in an agent's tab and in a site's framed sign-in fills; a login saved twice is one row
- A windowed fork is its own window, never [ancestors][hole][window]
- A column back on Home after many turns cuts to the live end once they are drawn
- The change pill's handlers use useLeanCallback, so the lean-callback ratchet holds
- A stale tab layout never reopens a deleted note, and a save never recreates one
- Every Comment works on an HTML preview, and the card the pointer shows goes again
- The card shows a commit's short hash, the whole one on hover
- The newest read of the experiment switches always wins
- The browser baseline reruns new failures up to its cap, shard by shard, and fails on tests a timed-out shard never finished
- On a phone the model's percentage gives way before Note and btw fold into the + menu
- The browser picker beside Open in Chrome uses the defined muted text color
- A chat opened from another page reads its first screen once, and a deep link to Home counts as Home
- Guards and pinned tests follow the call id, the drawing assistant, the calendar form and the workspace notice
- Chrome never shows "Leave site?" for an agent's leave, so the agent window stays where it was
- One fire reaching a daemon under several host names is delivered once
- A rewritten HTML file keeps the reader's tab, picks, scroll and the page's own state
- An event created once the calendars arrive still waits for dictation
- A stale IndexedDB copy no longer hides the click's fresh screen
- A step's answer says whether its hidden page runs, and a wake that cannot help lets go
- The compare picker searches in a plain field; failure evidence is taken at the failure
- Answers_ask on an ask only the user approves stands on his own words in the record
- A changed notes list goes to each host as its changes, not whole
- A close shuts a popup window the agent's page opened (carried into agent-leave.ts)
- A page's "Leave site?" and other dialogs reach the agent, which answers them
- The workspace-remade notice rides the messages it comes with, so the wake guard is green
- The kept-row lock toggle's callbacks keep no render alive
- A database found only as a block comes back by its id
- A covered agent window's page keeps running while an agent works in it
- A replaced Codex thread's old id answers reads for a moment after the switch
- With approvals off, an upload from the person's computer goes ahead; only a payment asks
- A finished owner with no session is reopened before it starts with the item; no VP tier in router pages
- An open's refresh never takes away shown rows, and Load earlier stays clickable while it runs
- A landed clone counts only against the main working tree's checked-out branch
- Judge a landed clone only against its landing branch, by exact patch
- A clone whose commits were landed under new hashes can be swept
- The started move of an import says it never writes over a held wait
- A run marked resumable never holds a daemon update
- A link written before its page became a folder note leads to it
- The compare pick pops once the keyboard is down; two CI UI waits follow the work
- Main's guard and pinned-path tests follow the routing and calendar changes
- The agent window is never a window the person uses, and hides during a screen share
- A surface asking by message id alone finds the item's route; RouteLine keeps no render alive
- The current row speaks only for its own open; an older-shape view is never kept
- A parse change no longer leaves every chat without a first screen
- A panel left open beside a VP, locked or not, is there again when the user comes back
- A plugin App is pinned on the sidebar only when the person pins it
- A remote host's sessions keep a first screen for as long as the store keeps views
- A code block in a shrink-to-fit bubble no longer pulses its width
- The organize plan fits one AI request for a big import
- A bundle's daemon version sidecar is read once a process
- A transcript over the read ceiling grows by its new bytes, not a 4 MB window a change
- A page whose note a restart cut off keeps its path
- An older page starts no window that would end past its budget
- A clean turn end handed back by a session snapshot logs as routine, not an out-of-band warn
- A chat's first screen takes a connection kept for it
- A remote session's first screen no longer waits behind background refreshes
- No pipe into head under errexit and pipefail
- A woken task whose workspace a cleanup removed runs in it made again
- A diagram ask reaches the drawing it was made on, once, after the file holds the canvas
- A read that failed never answers as an empty conversation
- A failed request is retried or logged, never a raw card; drafts saves queue on a busy lock
- A held step from another machine is not cut at 20 s, a missing file is refused, and one hung step never wedges its tab
- The machine-fault report carries a call id; the log-level test reads the kinds list
- A passing notice outlasts a UI test's slow tap; routine rows hold still before a tap
- Request paths read only the known account name; keep-awake offers no line without one
- Every reader of the account name asks the passwd entry
- A same-size change inside one clock tick is seen, not kept stale
- A task with a session is never Not started; imports are filed as started and titled by their prompt
- An older page of a large session goes straight to its windows
- A line the CLI files for a setting Walnut changed is nobody's words
- Every app the person opened keeps its sidebar row after they leave it, a hidden one too
- The assistant's callbacks hold no render (lean callback and a module-level launch adjuster)
- A Home column behind another page makes its full history read once Home shows it
- The one-turn model counts only a turn after the switch, and keeps a model moved elsewhere
- A model Walnut or a lead switched to holds for one turn, then the session goes back to its own
- A needs report brings a parked task back to Needs you
- An older transcript page of a large remote session answers within its deadline
- Task_list's by_meaning leaves out Main and the VPs, which own no deliverable
- The machine-fault notice rides the next turn, and LinkFailureKind keeps its literal type
- A cold read's turn backfill reads at most one older window
- Only a task's own lead settles what waits on the user with a reason
- A task still waiting on the user cannot be completed
- The idle compaction line's two new callbacks keep no render alive
- The scope check holds a target's own answers and earlier refs, and reads fewer look-alikes
- A renamed drawing keeps its assistant conversation, and Escape in the chat returns to the canvas
- The assistant's shown choice is a key of the App place, as every workspace view choice is
- Open in new window no longer shows Finder's -50 dialog in the Mac app
- A panel locked beside one node stands only beside that node
- A read probe never closes a host network link this Mac is still sending on
- The workflow read warns of a timeout only when it really timed out
- A long chat's turn backfill reads only the bytes before the tail it holds
- A long chat's full read opens its rows a step a frame
- Every pop-up sits bottom left beside the rail, stacking upward
- A lead off its project's default host starts its workers on that host
- A browser under automation never sends as the person
- Shared mics keep a phone-sized target, and history inserts only into a field the user chose
- A lost mouse release no longer stops rows widening, and the peek placeholder copies nothing of its row
- A check the machine failed wakes no session and never counts toward the stop
- Scan release assets on Linux, unpacking the Mac app's .dmg with 7-Zip
- A short term in a binary is measured by its letters, not the bytes it spans
- An opened compaction run stays open when its saved rows replace it; the idle setting keeps what it said
- Meet the deep test's guards
- A message a session sends another task is judged for the reply language too
- A letter to the person says it was sent, so the router does not doubt a not_routed status
- A press on a menu item never scrolls its menu, so a clipped menu's row gets its click
- A long press waits for its element to hold still; a state read after typing waits for it
- IsoWeekKey takes its time zone as an option, not a positional flag
- A typed field is read by waiting for its value; the compare pick drops the search's focus
- A folder recorded before any start goes only to a host that has it
- Hosts.run reaches every host through its link, so hosts on the host network work
- The popovers above the composer stop at the window's top
- A cut name inside a sentence opens the block that holds it, not an inline span
- The web build gets a 4 GB heap wherever it starts; check-publish keeps 20 MB under the limit and refuses copies
- Record recovered private copies relative to the resolved data folder
- The boot draws in slices and lays nothing out mid-render
- Another writer's value in storage is storage's again, and a restored column count gets its width when none is kept
- The drawings body funnel hands a link failure to the app handler; the pop-out reads its start once
- Pack the data repo's loose objects between weekly gcs
- Built-in plugins ship no bundle of their own, so the npm package holds each server bundle once per entry
- The low-disk alarm files a task beside its card
- The editor's Mermaid entry stays hidden; its own menu item rule had won the cascade
- The mic on every box a person writes in, the library store lock listed, the pop-out spec keeps its prefs
- A pop-out window of one app loads only that app and shows no launch logo
- The web build leaves out code Walnut never reaches, so Node no longer runs out of memory
- The chat-source land keeps the deep test's guards
- A log line another alarm judges never rings the log alarms
- A host_exec job outlives the daemon that ran it
- A send's status changes read the chat's supervision once
- A local session dials the local daemon where it serves now
- A send reads its chat once a moment; the first Cmd+N runs warm code; builds yield the CPU
- The agent tab's pill moves out of the agent's way
- A box that mounts following its end keeps the reading place restored in it
- A stopped subagent holds its slot until its session is gone
- A view switch keeps the reader's line in the new width; specs follow the one-page close
- The compare picker drops its bound search; a pick lowers the keyboard and pops
- The compare picker pops once its search has gone away; the purge test waits out URLCache
- Six intermittent iOS test failures, by cause
- A pick made while the compare picker searches pops once the search has ended
- A Claude subagent given a model that does not exist fails at once
- Tree Mode's split keeps no render alive through its handlers
- The subagent smoke runs under bun, reads its caller's session, and never takes an end by reading it first
- A release Mac app lists its Spotlight actions under the module its binary holds
- An Approve this phone cannot use reads as a button, on one line
- Home stops redrawing for other tasks' updates; routine pushes need no read
- A Walnut subagent outlives the server and always tells its caller
- The agent cursor stays 40 s after the last step, not 10
- Try a host-network machine every minute or two, not on the SSH backoff
- The notice stack is 440px wide, so an approval's title reads in two lines
- Load the link layer lazily from the same-daemon record
- The approval sheet's reason and end lines carry their own identifier, so a test reads their words
- A wait-until wake says change the trigger in place, not delete and arm again
- The web build resolves Excalidraw under Node, and three guards hold again
- The shared upload retry loads the socket client only while an upload waits
- The session note editor's thin scrollbar is Firefox-only
- The field rehearsal holds two runners on a push, as before its split
- A subagent's session reads no open items of its own
- The session note's finish and collapse and the reading split's resize are lean callbacks
- Cover pushed native composers and wire save test router
- Keep same-daemon lookups off the connect path
- Subagent_run takes a cwd, and a file named by two paths comes back once
- A new item keeps its input line on a short or cut title; seen stamps never stay in the future
- An item the script keeps reporting is never told twice
- The Org page's open-a-task handler is a lean callback, so OrgPage stays at its pin of 17
- Approve and Deny always come together, and an ended request says so
- The work-place test and the skill's op table follow the Write|Bash note and open_items tmp_paths
- The reading split keeps its top line through fullscreen and every resize; the divider is a grip band
- List the widened hover row in the corner, visibility and CSS-variable guards
- Count only real relay refusals, one line per looping caller
- The spawn-window barrier test waits on the spawn, not a 1 s clock
- The Home task panel's search stays readable; New task and Display fold to icons when the row is tight
- A session lookup never rebuilds a record from a transcript
- Settings, Your browsers keeps no stale read error once the list reads again
- A write that changes nothing leaves config.yaml alone
- A daemon update hold asked again every minute warns once, not at every ask
- Editor specs follow prosemirror-view 1.42, and Note and btw take a finger on a phone
- A pending move says who asked and why, and keeps the session's model picks
- Stop three log-spike alarms at their source
- The iOS UI tests run in six shards, so the longest fits its step again
- The Linux field rehearsal runs its start points in three legs
- A task clicked on the Org page opens on the Org page; every other page still opens it on Home
- Aliases of one daemon push one armed set
- The agent cursor goes when the agent stops; Settings shows each browser's status
- Keep managed update deferrals quiet and retry automatically
- A page keeps what it wrote when the browser's storage drops the write
- Attachment uploads wait out a dropped connection and retry by themselves
- The own-job check expands $HOME with a replacer function, not a computed string
- A plugin source that changes while it is copied is copied again, not a failed load
- Triage large messages from bounded plain-text evidence
- Widen whole hovered cards without changing row height
- The check before a push of main tries a failed read of GitHub again
- The Org page's locked dock keeps the lean callback pin and names why its label does not peek
- Trigger_update is a watch-script change, not a message card
- A session's own background job needs no trigger; trigger_create warns on one
- Type sharp one way that holds under 0.34 and 0.35
- A failing plugin sync logs one warn per streak, not one a minute
- Zod 4.6.7 with the rules Walnut's schemas and saved data rely on
- Keep zod on 4.3.x, whose string rules the stores rely on
- Images on sharp 0.35.5, audio capture on ws 8.21.0
- Patch high and critical advisories in the lockfiles

## [0.6.34] - 2026-11-17

### Added

- The release and star-history bots get the Leak gate check before they push main
- A commit passes the Leak gate on GitHub before it becomes main

### Fixed

- A turn a trigger or another task started is judged by its last reply
- The compare picker ends its search before it pops, and the chip rail test follows a rail that fits
- A sideways drag over Threads, Brief or a letter is reading, never Back
- An open peek row that re-renders under the pointer reopens in the same step
- Restore latest host checks after reconnect
- A host's link that keeps failing for one cause is warned once per outage, not on every dial
- A lead's close held by the user's items answers the lead, never the user's Needs you
- Pages of agent text scroll only up and down, never sideways
- A task session that lost its own-prompt profile resumes on Walnut's prompt, and a refused Walnut tool is answered

## [0.6.33] - 2026-11-16

### Added

- Add split reader with kept density choices
- Redesign the task popup with document and relationship columns
- Each mailbox's router and its watched folders on the Mail plugin page, and a cleaner router settings form
- One strict leak scan on every path to GitHub
- A first connect keeps going in a floating card, with its progress bar
- New note makes Untitled.md at once and names it after its title
- A byte progress bar for the first connect, Add all, and plainer setup words
- A released build's host downloads the daemon file itself, with progress numbers
- The phone shows the summary too, on its approval sheet and in its one push
- Dictate opens one page with the words, Send to CEO and Copy; Queued clears on delivery
- Keep dated copies of config.yaml so one bad write never takes the only good one
- Mail goes straight from the mailbox to its router, and the router hands it to its owner
- Code tasks start in an isolated workspace by default
- Record each agent browser step and play it back in the task's Browser view
- The dialog leads with a summary of what the step does and why
- Answers_ask settles every ask the user's Needs you shows, where it lives
- A cut-off task row expands in place instead of floating a pill
- Keyboard shortcuts you can change, Cmd+N new task, Cmd+W close column, and the Cmd hints back
- A project can leave Claude Code plugins out of its sessions, and config can cap the skill listing
- One task_send answers several requests, each asker reads it once
- Group the Routines page by project, one line per routine
- The dialog leads with the task and the repo path; the command and the signed detail fold under one Details
- A new user gets going in one clear step, plus a shared Demo
- The mode pill opens a menu of modes, and Snooze and Add a trigger sit on the + menu itself
- Two pin tiers with saved first-level shortcuts, Parked retired from menus
- A task row whose text is cut off expands as a whole under the pointer
- The mail router tidies the noise it decides, and a refused delivery gets one retry
- Say what stop asking did, with Undo, and list what went ahead unasked in Settings
- One switch, off by default: agents' steps go ahead without asking
- A plain dialog, devices you set up sign at once, and approvals any of several keys may sign
- Cap every always-loaded prompt block; the rest goes to a memory folder
- A reading split in the chat: read a message on top, ask below
- A leaner + menu, with Note and btw on the input box
- A cut-off row shows its full text in place on hover, like the side bar's pill, instead of a native tooltip
- A session runs a light subagent on another engine inside its own turn
- The Background tasks panel shows a subagent's effort
- A task that already routes by itself is listed among the Org page's routers, its work untouched
- Pick the reasoning effort when a task is created
- The note above the composer reads as a labeled reference note
- A mail only the person can act on becomes one inbox letter, and every item gets a decision
- A session's own close asks once to update a note that still reads as unfinished
- A session refused twice by the model's safeguards switches model by itself
- Idle sessions on this machine exit, and a live process limit
- One click connects a session's host from its panel
- A long-lived session moves onto its current prompt after a compaction
- A Background group on the home task list for long-running work
- The parent and child pages are equal width, with a divider that drags
- The session timeline reads as the web's: "Worked for" fold line, flat step rows
- A timed snooze says its hour when closed
- The Mac app is the first Touch ID signer by itself
- Take a worker out and put it back with arrows at the line's end, hinted at once
- The folded team line counts only who needs the user
- Snooze until picks a day at an hour of your own
- Long hook scripts ride files of their own, so the settings have room again
- Per-project default engine, model and permission mode
- Visibly wait for capacity and place unpinned work on a free host
- The review sidebar's divider drags to resize, and a card keeps the reader's newest ask inside its reply box
- Sessions start in Claude Code's own default mode, else Auto, changeable in Settings and per session
- Encrypted backups to Cloudflare R2, Google Drive and S3, with restore
- Wire permanent ask withdrawals through task sends
- Tree Mode shows the current page and the one before it, in Conversation Mode's colours
- A missed run is told to its owner, else the task it delivers into, else Main
- A command a Codex turn leaves running keeps the task working and wakes it when it ends
- A Codex session talks to codex app-server itself, without the codex-acp adapter
- Experimental switches; leader status can follow its workers
- New task picks its folder and project, and the next task starts in the same place
- Every step of a turn is one row, and a finished turn reads "Worked for"
- A deploy ceiling holds production to commits a test of main passed; the push gate runs since a commit
- With every tool folded, the bar folds the Terminal toggle too and closes its gaps
- Starred sounds, pause the block's music, a goal for each block
- Keep carries a task's directory and exported variables to its next call on a host
- Wait_for returns when output matches, a port listens or a file appears
- Snooze until offers tomorrow 8 AM, 12 PM and 6 PM
- Old session history moves to S3-compatible storage after the archive, and comes back when opened
- Two taskbar switches in Settings: no bar with only Recent (on by default), and closed sessions as Recent pills or bar chips
- The agent cursor ships as the Walnut badge
- Sketch explanations and attach them as pictures
- The split shares only the projects it names
- The taskbar's Recent shows two pills, the rest in one "N more" menu
- Watch and Locate leave the session header for its kebab, by name
- The file's name comes first: the document bar folds its tools into ⋯ one at a time while the name is cut
- Dictate to Clipboard, the Action Button's second shortcut
- A phone message written during a turn goes straight into it
- An ask the user withdrew for good stays answered past the hold
- Compress Claude Code history older than 60 days in place, restore it on open
- An answer given in the user's place can be taken back
- Every Walnut op card shows what was sent, however the call was made

### Fixed

- A missed run's time reads the same on every runtime's ICU
- A run that falls back to its own Mac no longer copies the sources onto themselves
- The notification panel gives way when a task opens on Home
- A New task on the home folder reads one model catalog; folder specs expect the home as ~
- The trigger caller twins test runs on Node as well
- Let a trigger check's host ops act for its task
- Keep phone detail footer actions finger-sized
- Stop a moving conversation sample from re-sending the whole trigger set
- Allow detached clock runs with primary SDK sessions
- Read durable host capabilities before sleep delegation
- Keep layout callbacks lean
- A restart that killed an idle session is no turn error
- Stop legacy replica pulls from filling the data hub disk
- A target that is away is one note per outage, not a warn per kind per round
- The approval sheet folds a signed envelope under Details and shows the Repo line
- A full disk no longer refuses writes carried to the Mac
- A Walnut control line is never an approval's reason
- Read the identity and message of commits that add no file
- The held tool catalog twins test runs on Node as well
- A menu a button opens is never closed by a scroll the page makes
- A big relay answer rides the host's bulk channel, not its session link
- The found-host alert starts after the local-network letter, and the corner guard lists the connect card
- One host outage is told once per kind of line, not once per session
- A host's daemon holds the tool catalog, so each session start no longer uploads it
- Let private documents sync without credential holds
- A completion edge with no completed_at takes the child's own
- The working line names a running subagent before its time and tokens
- A host read that only found the host away logs at info, not warn
- A task parked again after an interruption keeps its own clock
- The selection menu reads the editor's view only once it is mounted
- A same-machine match is live only, and a not-Linux mark clears with its target
- A found host Walnut cannot set up leaves the lists for one notification
- The auto-opened first draft takes the caret only when nothing else holds it
- The corner card leads with the summary too, whole, and its kicker names one way to approve
- The request in words is always read whole; Details holds only the technical part
- The reply-language check is listed in the session ratchets, and Settings shows its row
- Guarantee certificate warning delivery before expiry
- A stopped queue read changes nothing; the Dictate page is listed as keeping its words
- The reply-language correction quotes the line that broke it
- Transfer packs stop piling up on a host
- A reply off the user's reply language is corrected, and only then
- A run fails on the flaky record only for a file that flaked in it, and the status contract scan stops timing out
- Any failed second connection but a forbidden forward holds background uploads off the session link
- The local Claude Code re-check asks nothing while the Mac is away
- Big automatic copies wait off the session link while its own bulk connection will not open
- Skip unchanged host address set writes
- Routines passes main's iOS guards and UI tests on CI
- A config flipping between a few states no longer fills its dated copies with repeats
- The config history folder name comes from a leaf module, so the compiled file starts again
- The owed-reply sweep asks whether a row went out, not for its line to resend
- The owner gets each mail once with its original, and the deep test's guards know the new letter
- A partial section write keeps the rest of the section
- An owed answer is delivered once, where the asker reads now
- An answer owes its delivery in the settle's own write
- A message during the phase's look drops the hand-back it was about to hold
- A held hand-back never replays over a turn that moved on
- A hand-back the turn record held goes ahead once the retrier lets go
- An own bulk connection a refused login closes is dialled again, and background uploads wait for it
- Completing a task announces the sessions it stops
- Route private data holds to their writer quietly
- Keep alert check details out of bootstrap budgets
- A running turn's fold is one line, the running step only inside it
- Sends Claude Code merged into one line all leave the bottom of the chat
- Replay store counts writes during a sweep once; replay card meets the web ratchets
- A service daemon update reconnects in seconds, and uploads learn each host's pace
- No menu marks its current choice with a checkmark; an on/off toggle is a switch
- A withdrawn letter's reason is a phrase in the letter language, and an answer in the user's place is named words only
- Preserve reactions and require new words to reappear
- Grow whole truncated cards in flow
- Check security alerts against recorded agent actions
- A written summary rings no phone, never lands on an expired ask, and reads the session as data
- The current item is shown by colour, with no checkmark and no column for one
- Project summaries are the Mac's; say what backup-leader runs
- Daemon.port goes in by rename, so a starter never reads it empty
- The attachment viewer's name drops its repeated title
- Every task reference click opens that task's session on Home, and nothing else
- Keep hidden task filter geometry idle through route changes
- Validate subagent contents before restoring cached operations
- Pause hidden session polls and layout reads without losing state
- Resume validated parse checkpoints after daemon restart
- A mail with a big attachment shows its body, and an attachment opens only when clicked
- A chat the page keeps mounted but hidden is not timed as a visible open
- A broken config costs a spawn only the listing cap, never the project's plugin choice
- Isolate lean caches and guard reconnect compatibility
- A page is sent only the background rows and large task fields that changed since its socket last heard them
- Let supervisors manage routed task lifecycles
- A run's first message keeps the fence Walnut built and frames only its own words
- A transcript read with no link to its host is not a warn on every read
- A transcript known to be over the read ceiling goes straight to its tail
- Every exit handler follows one rule for a failed turn, and an exit code never replaces its words
- A failed turn stays failed, in its words, when its CLI ends after it
- Warn once per lenient SKILL.md, not on every list rebuild
- Count and page only visible task matches
- A turn end asks only what that turn asked
- Probe liveness concurrently and warn on slow ticks by budget share
- Close the gaps an independent review found
- A stopped worker whose watch already fired wakes its lead
- No empty clock wakes for leads, ack-only wakes, or the same clock twice
- One completion notice when a second edge comes while the first is sent
- Keep portable scheduled work running during host sleep
- Derive placement from instructions before attribution
- Keep attribution checks compatible with launch factories
- Preserve first-message authors across every launch path
- Deep-test ratchets and the iOS build after the grouped Routines page
- A daemon update or a reconnect re-sends no skills, templates or trigger set the host still holds
- A quick-start task's words title reads the person's own words, references as labels
- One find step opens a shut fold and the card inside it, then lands
- The task panel and Home page no longer keep every earlier render alive
- Find opens a turn's fold, and a stopped turn's words stay its answer
- The approvals row's help fits three lines at 660px
- A question card hidden while its passage is away re-checks the highlight registry
- Keep every phone letter control at the shared touch target size
- A controls row that wraps gives the model pill the room of its own line
- Holding Cmd alone no longer shows number badges on the session columns
- Use capable hosts and merge delayed scheduled runs
- The dialog's fields keep their own class, and its warnings stay in sight
- With approvals off a lead settles an outward ask without the user's words
- Ssh to the person's own hosts runs under their HOME, so a proxy finds its login
- A session start names its long arguments by hash once the host holds them, and an empty copy no longer hides who owns outside calls
- A held update warns once, not every minute it is asked again
- Regenerate the parser version after 5c8d01e5d edited history-walnut-riders.ts
- The permission-mode menu is as compact as the model menu beside it
- A reply still streaming never folds away, and a watched reply's words keep their fold
- Placement packs against the target too, and a shared checkout's other changes are named, never lost silently
- A shared checkout carries only the session's own files, and a bundle is based on what the target holds
- A link wait's bound counts awake time, and a big bundle gets its own deadline
- A refetch before a chat's first load lands no longer hides its cached copy
- A new connection never joins a host's handover that rides a connection already gone
- The machine-sized live limit and idle exit never apply on an isolated server
- A slow IndexedDB open no longer holds a chat's first screen
- Turning the reading split keeps the message being read in view
- A stale record warns once, and a slow phase never holds the health monitor
- Mirror downloads run a few per host, so a replay that names thousands of pictures no longer buries the host's link
- The approvals guard refuses only a command that names the approvals folder itself, not a read of the approvals route beside the data folder
- A /model click in the command palette keeps the picker it opens
- A task row also expands with the pointer on its project name
- A read never waits behind uploads on the paced bulk connection
- Caller-proof-v1 is host-dependent, so a shared host's daemon is updated again
- A send into a session the server re-attaches waits seconds, not minutes, for the host's optional reads
- An explicit walnut approve always asks; the switch covers only Walnut's own asks
- A right-click on a word opens the row's menu in WebKit
- A live session's empty read never replaces its saved copy
- A resume's delivery wait leaves out time a row was held and a host link no server saw up
- Show clean letter summaries and expand formatted bodies in place
- The spawn templates stop flipping with the link's speed, and big gateway answers go gzipped
- The companion's skills index names each skill; list the own-folder links and the notes folder lock
- The Approvals row names hosts by their label, and its search words no longer make General beat Sessions for agent
- An automated notice carries only what its reader has not seen, and wakes no one when it asks nothing
- A row hidden for a moment keeps its direct buttons where they were, so an open settings dialog stays in place
- A turn's steps are one fold in every shape, and an opened fold stays open
- A long working directory under a temp root keeps its tail, so two repos there stay apart in the settings subtitle
- Read a VP's role-word names without building the old title form
- A slow history source answers the saved copy within the deadline, and fresh:false skips the live read
- A call from outside any session is its Walnut's when the other copies on the host are stale
- A cut final part stays final, and a move leaves the link wait at its start
- A part cut by a dropped link no longer fails a task move
- A read waiting behind paced upload parts counts what is queued ahead, and its timeout never ends a channel that still moves
- A rollback never stops on a name the deploy sets, and the removal ratchet counts its call
- A row with no room yet folds no direct button, and a folded btw row shows only its unread count
- Note and btw fold into the + menu before the model pill gives up its place or its percentage
- The Mac app keeps its signing key while it still needs Touch ID, and a replaced key stays as a retired row
- The memory folder asks isFollower(), not isCompanion()
- Review fixes for the signed turn-off
- Turning approvals off needs a device's signature, and sessions cannot write the approval records
- A deploy or a dropped link no longer fails a task move
- A long subagent transcript is read on its host, never moved across the link whole
- A run's end never wakes a stopped or finished parent, and a stop is recorded as one
- On boot, retire the Mac keys an older Walnut kept after a newer enrollment, and withdraw their asks
- A Mac that enrolls a newer key from its own app retires its earlier keys and their asks
- A server that restarted asks a host's daemon what it holds before sending the skills and spawn templates again
- A light subagent's Codex env and end notice are listed in their ratchets
- An old daemon's refusal names only the way out it has
- Note_edit and every computed .replace insert text literally, $ patterns included
- A node started in its task's isolated workspace keeps that folder on resume
- An own-folder move is undone only when no CLI started, and a split history is told once
- Move a node's conversation only when no CLI holds it, and only a picked folder is the person's
- VPs and leads run in their own task directory, never a repository
- Start the steps' clock after stopServer's entry fence
- The host-down notice counts its grace from the drop, not from the first failed redial
- An app update ends the old app's session hosts, and no copy of the app is kept
- The ready view's version lists name session-effort.ts, which the parser bundles
- The effort registry is its own module, so types.ts leaves the parser's version closure
- A SendMessage-continued agent shows its own Agent call's settings, never the message
- The stop-asking note counts the other requests still waiting
- Review round 2: one honest note after stop asking, the line card's sentence in two lines, and the record opens
- A failed read keeps the list Settings showed
- The Settings list of steps that went ahead reads again while in sight
- The line card keeps one line, its whole sentence on hover
- Keep the line card compact, and Settings shows the switch the server really uses
- An overflow file's agent scope never ends in a dash, so the folder always knows the file
- A placeholder task id keeps its context; an ask keeps its routing rules
- Never cut a rule or the user's words; caps count characters; a true rollback switch
- The Ask here hint is one short self-contained line on its thread's messages
- Every video gets a seek bar that scrubs the picture while dragged
- An HTML preview keeps the place being read, and the pane around it stays put
- A mail router's idle start of itself or its receiver never waits for a host slot, so a routed mail's delivery does not fail
- An arrival a filter moves out of the inbox before the router wakes follows its mail to the new copy
- Main and every VP are reached by name through org_send and task_send
- A composer that stays on the page but loses the caret gets it back at the next key
- No deploy run of the walnut file asks again for local network access
- A task link a person clicks in a Board message counts as their open
- Callers of one engine model catalog share a read on its way
- Every upload frame to a host stays at most 1 MB
- The bulk channel's own SSH connection uploads at a steady pace
- The type check guard reads ps with one -o per column, so Linux procps sees every column
- A press outside the composer ends the caret rescue, so a Save that re-keys it leaves the caret alone
- A comment two windows both sent keeps the first send's words with its stamp
- A press before a focus request lands ends it, so a menu opened then keeps its focus
- The prompt-refresh respawn reads only the outliving-work API, and a resume decides on the record's cache facts
- The session host connect row reads the replica role from useIsReplicaServer
- Every new mail of a mailbox reaches its mail router
- A source search that fails while the server restarts is asked again
- The no-conversation history answer only for an idle-started session or a router, on this machine
- Keep background uploads to a host off its session link and under the relay's long-run rate
- A short guide and a smaller default snapshot
- Every step before a turn's answer is one fold, live and saved
- A new user's first open lands on New task, not the CEO chat
- The Closed sessions go to help is one sentence, so it fits three lines at 660px
- The hub's Walnut tools load on demand, not up front
- A fold control's hint stays whole in a narrow column, and a tree line keeps its title
- A message reaches a quiet or busy session without needless waits
- A session runs one type check at a time, the machine one per 16 GB
- Pace background uploads to a host below the rate its relay cuts
- The kept view and the host's ready view hold the main conversation's turns too
- The split's left half lands on the passage asked about, not at Main's end
- Load earlier turns always opens rows; the window rebuilds only when the question anchors change
- The first screen counts the main conversation's turns, not a question's follow-ups
- Find falls back to the words on controls when no text holds the whole phrase
- The remote history Profile select takes the short inputs' width, so its label keeps its share of the row at 660px
- Step rows stay 44 px tall on a phone
- A session never starts or sets work looser than its own mode
- A test run's sends never write the person's Recent; tests follow the person-only rule
- Mail read or marked unread on another device shows here on IMAP accounts
- Keep big uploads off a host's session link, and wait out short drops in the panel
- A step whose answer the page lost says whether it ran, and a failed --read is not exit 0
- The task list no longer keeps every earlier render alive on each task update
- The page memory notice shows at most once per page process, only when the quiet swap cannot happen
- A CLI still booting is never reaped for reading its first line late
- A slow resume counts only the resume path's own wait
- Keep accepted runs waiting for capacity without losing their batches
- A session with no conversation yet answers its history at once, and a transcript find walks one level
- A path in a known writer's words opens from the machine that has it, asking the writer's first
- Every row is one line or two, notices after the words fold, a thought shows once
- An audio run is judged by the tests it runs, not the task's words
- The task page's eye and status circle are whole and tappable at every text size
- Code stays readable at the largest text sizes, and each block keeps its Wrap
- A session fed only by its host's own delivery gets the Walnut tools at a turn end
- Remote history status answers within its deadline and counts in the background
- The worker fold tree reads its state words from worker-fold.ts
- A reworded instruction line is told once, as its new wording
- The compare picker's search sits under its title
- One repo reached through a symlink is one group
- Backup keeps its viewed tab in view memory, not sessionStorage
- A folded worker's line names its state with the shared section labels
- The retire script runs the daemon stop as a function, so macOS /bin/sh parses it
- Order Recent by the person's own touches, never agent updates
- Main is green again past the Experimental switches
- The Mac's bash 3.2 names a strict step right, and a Mac takes over a lock left before its boot
- Cmd+Shift+D before the board's first list completes the column's task
- The browser recheck runs a serial spec's new failure with its whole file
- The browser baseline runs a new failure again alone before it counts
- The list holds the rows being read in WebKit too, by hand
- The list draws a new order in the render that makes it
- The stream snapshot is read just before its answer, and an empty one keeps the column's text
- A column opened mid-reply keeps the reply's text so far
- A session's walnut call reaches only its own Walnut's server
- A session with no transcript yet reads as no conversation, never History unavailable
- The probation counts restarts from the daemon the tail judged
- A probation reads the daemon it counts restarts from before it says it is at work
- Keep unanswered requests open while work continues
- A host's walnut file builds the daemon this server runs, and one that does not is never sent
- The home page's columns read no layout while hidden behind another page
- An owed ask the lead was told of is not news again when it comes back
- Refuse foreground input started by a package runner or python -m
- Reasoning held for its flush is neither lost nor doubled when a snapshot is adopted
- A streaming column folds deltas in batches, and the render filter joins no strings it cannot match
- A replaced page ends with its swap: unloaded at once, its process ended once the new page loads
- A composer replaced under the caret keeps the keys typed after it; the typing gate runs short of CPU and memory
- Composer handlers rebuild the text from the box, and a typed key fits the box once
- The typing record names a key-eating handler wherever it listens
- The typing record no longer counts an "@" or "/" pick as lost text
- The held deploy's line names the ceiling commit once
- A missed-run notification's reason keeps one full stop
- A timeline placeholder shows every word above the composer at every type size
- A fold counts failed calls apart from error lines, as the web does
- Only a footer that ends main is the page's; a quote's, card's or modal's footer is read, and a device names whose tabs count
- A page's footer inside main is not its main text, and a thin page lists what to act on
- Help and guide say every command names its tab with several tabs or subagents, and show a short read
- A step that names no tab acts only in the task's one tab; with several it lists them
- The notification bridge reads the system center only in a bundled app
- A running session whose init lacks the Walnut tools gets them, whatever its profile says
- Watching follows the open tier tab, like every other section
- The mic stays grey until it hears, so the first words are not said into nothing
- The side bar's names keep room in macOS's font
- The panel's New task launches what its bar shows: Sync and the popup's whole place
- Hold a pending pin undo through list reads
- Show pin choices directly in task menus
- A refresh tells a same-decision revision as its fact, buttons are no news, and Walnut's Brief lines follow the Brief's language once per task
- Keep owned code reviews out of outward approvals
- An ask the task answered is owed to no one, and the lead's note reads the same value
- The card typed in near the view's foot rises instead of squeezing its conversation; one-line placeholder
- A run's own line reads chevron first, like the turn's fold line
- A message received in an opened fold is a row, with no copy or time line under it
- A scroll check that runs out of time on a slow page keeps the new server; only a transcript that does not scroll rolls back
- A deploy waits while memory is tight, as it waits on a busy load, up to the busy gap
- GitHub's main is read again when a read fails, with git's own words in the log, before a land is refused
- A failed tier whose job GitHub does not list is named, never skipped
- Remote Hosts opens on its dashboard again
- A tier of snoozed tasks keeps its board chip; the Tasks drawer UI tests run in the demo
- The archive build and the components gate ride out a network blip
- Every replica, not only the cloud companion, rides out a short drop to the Mac and keeps Threads on the Mac
- An update held or deferred on the host uses no forced try, and a build's day off ends on a clock
- A test server's isolated daemon never acts on the real server's update records
- Keep confirms each save on the host, ends at once under a DEBUG trap that skips it, and carries GLOBIGNORE
- Keep's save looks up no function and traces nowhere, and one pointer names one snapshot
- Keep runs in its kept directory, and its save cannot trace, be aliased or change the run
- A host_exec refused busy is asked again while the call has time
- A service update never stops the old daemon for one that cannot serve
- A link that went quiet is asked before work goes on it, and a wake rechecks every link
- A router's Org page says what it is, whether it runs and what it routed
- The remote history download stream is heard at once, and the history fetch relay names its deadline on its call line
- Remote history trusts only an ETag equal to the md5, and every storage wait ends at its deadline
- Remote history is checked by its content, a different local copy keeps both, every storage call has a deadline
- The history archive keeps its clock across restarts, so frequent deploys never starve its passes
- Page-event Enter never clicks or sends what a person's Enter would not
- The note on the person's own tabs of a site is told in full once, then one line
- Reads keep dates and shadow-root words, find gives the short match, snapshot means on screen
- Enter as page events submits a formless search box, and says what it did
- An extension reload keeps the agent window, its holdings and its tidy-up
- The Browser view popover pairs with the servers popover
- Serve bounded previews before cold chat refreshes
- The op card record carries a call id, like every other tools.call write
- No Walnut tool answer is too big to read; board_get answers a summary for a big board
- Walnut tool answers say the fix: bad_request, what to do instead, no stale status
- Every Claude Code session gets the Walnut tools, old ones too; the CLI reads as the same op
- The Routers section sits below every VP on the Org list
- Injection only is its own capability, and only a catalog Codex loaded is put back
- One steer try per turn, a lost model catalog is written again, and a fold counts failed calls apart from error lines
- Steer only an adapter that says it never starts a turn of its own
- A message that meets the end of a live turn goes into the next turn, once, with no error
- A failed session is retried once by Walnut, then its lead retries it, never the user
- A Side threads sheet in full screen is never cut at its column's edge
- An ACP session is never run as a Claude Code CLI
- A commit that changes a dependency patch installs in the clone, so the patch reaches production
- The draft's picker says what runs on the fallback, and its pill names the model as the list does
- An open draft reads the fallback again when the config changes
- The fallback banner names the session's own model, and a switch keeps the panel's title
- The fallback tag shows in every task list, and one model has one name
- Ask in the mail drawer puts the caret in the draft composer again
- The taskbar's dots wear the task status in the task pills' colors: red needs you, green working, blue done, grey only a wait
- Watch writes for one task go out one at a time, the latest click last
- A worker picker over a kebab keeps its own Esc; an older Watch echo never undoes the latest click; the Recent menu scrolls to the focused row
- A kebab's Esc closes only the kebab; Locate waits disabled in it; a pending Watch survives the menu; the Recent menu works by keyboard
- The Recent "N more" menu is solid, as every overlay is
- The taskbar store compares lists by content before writing, and an older failed Watch write leaves the latest click's state
- A taskbar chip on the Org page opens the page's own way; the Org node header has Watch; the bar writes only what changed
- A live turn's sends fold into the turn from the first frame
- An op card's recorded title and summary read as words whichever CLI made the record
- An expired login always reaches the one sign-in letter, whoever owns the reminder
- A failed tools call reads as one JSON error, and raw task-link anchors become task pills everywhere
- A thread the node opened after his last message ends that conversation
- His message goes to the thread he is on, and the Follow up box names its thread
- A host's bulk channel rides an SSH connection of its own, so uploads no longer drop the session link
- The per-turn ask count survives a restart, so a deploy every 20 minutes no longer re-asks the same turn
- The card being typed in keeps its box on screen, so the timeline stays
- An App state card names the App, and a card's summary never shows a body's hidden style or script
- Every received message folds as the sent card does, inside the turn
- An op card's summary reads a task chip as its label and drops other markup
- The land layer follows every import chain short of the shared modules, not one step
- A typed key that misses its box says where it went; Home's keys no longer set state while typing
- A phone's file download and Threads refresh survive a short link drop to the Mac
- A sticky header's menu reads the row on screen under it, not its whole block
- A menu on a sticky header closes only once the content under it moved
- A stamp older than a week reuses one date formatter
- In the engine split group only the entries take the checklist look, and a long entry wraps
- The Share new tasks entries are a checklist group, like Session modes
- The Action Button page's result line is one accessibility element
- App Shortcuts refresh at launch; Talk UI tests wait for the Shortcuts index and clean up a kept dictation
- A run recorded off its slot grid covers the slot it falls in
- A thread card keeps its height when a fold opens or closes
- A Follow up's announcement waits at most 3 s, and a held send keeps its card until the Mac files it
- A phone Follow up through the companion files under its thread, and its card leaves at once
- Not started is its own group on the team status page and the Org node's tasks
- A Recent list the web deleted (v: null) reads as empty instead of failing the read
- "nothing new" in the user's language names no new fact
- The user's own message lifts a withdrawal on the status and at the gate
- The report gate judges an answer with the report's decision; the user lifts a withdrawal
- A new fact on an answered decision asks it again, and only A to Z is a name
- A withdrawal is never undone by a later plain answer or pushed out
- An answer holds a reworded ask only on strict evidence
- An ask answered for the user stays answered when it is asked again in other words
- The build prune never takes a compiled file's runtime tree, and a tree that lost files unpacks again
- The archive's restore stream is heard, and the bounded-read test stubs the restore hook
- A history restore never replaces a file a writer made, and the archive goes only when a kept file holds its bytes
- The history archive removes originals only in a later pass, and never merges or drops a copy
- The history archive never loses a write made while it runs, and usage reads archived sessions
- A turn end reads the CLI's settings at most once per 15 minutes in one process
- Read live task status before reporting old session notices
- Describe refused starts and quiet unchanged thread checks
- Speech models let go of their memory after 10 idle minutes
- Op cards record the session CLI's own calls and never show one call's words under another
- The keyboard spec runs as the Mac app in Chromium too, and a late refusal takes the typed text back

## [0.6.32] - 2026-11-12

### Added

- A designed agent cursor, four looks, picked in Settings
- Price Fable 5.2 at its published rates
- The page logs how much it holds every five minutes, beside the Mac app's memory lines
- Agenda and Scratchpad get their own Side bar group
- The debugger is required in Chrome, so live pictures, agent screenshots and real input work everywhere in the agent window
- An agent's cursor in the page, and Act in tab joins the task's tab group
- Show it live on a covered agent window
- Live pictures of a covered agent window through the debugger
- At most 2 test servers at once on a Mac, and a long idle limit yields to a waiting one
- The side panel's bar reads as designed, its composers pick mode and model, and the page chip says it is the page
- Agents fill a saved login's one-time code with fill_code, never seeing it, under fill_login's rules; a fresh sign-in's yes covers its code once
- Watching rows drag to the user's own order
- Keep each routine's run history, show missed runs, retry a broken start in its slot, offer a catch-up run
- Show each check's time limit, say a kill at the limit, and let trigger_test wait out long checks
- Walnut-net 0.2.1 downloads are checked against pinned checksums
- Dictate to the clipboard from the composer
- A reworded ask is the same decision, never news
- Tasks nobody started fold under their own Not started section
- Filters that file mail into a folder of the account
- Walnut.passwords.state and unlock, so a plugin can save a secret when Passwords is locked
- Move between sessions from the keyboard, complete and go on, Undo for task actions
- Reviewers give a score (function, UX, UI) on their reply; Engines compared shows it per task and per engine
- One column per model line, a one-line verdict, add an engine on a model and an off switch in Settings
- Share new tasks between coding engines and compare them on Usage & Costs
- A thread push opens the VP's Threads with that thread visible
- Walnut.passwords.save keeps a secret the person typed in a plugin's App
- Drag, wheel and in-box scroll, type at a point and slowly, annotated screenshots, zoom, page dialogs, clicks by words across frames
- Find the dev servers a session started, open them in its Web view, stop one
- Stream binary route responses with cancellation
- Mail lists each area's router with its live state, and the Org chart draws it beside the VPs
- One mail router per area, beside the VPs, with its routing shown on every email
- A linked pull request's live status on the task, a failed check wakes its agent, a merge completes it
- Several terminals per session, split panes, docked under Changed
- Call Ask Walnut "Quick question" and the main task "CEO" everywhere a person reads
- Every letter says who sent it; Inbox Triage keeps routing rules
- The fallback engine reads a session's usage-limit stop from the wait's own record
- A new task starts on the fallback engine while the default engine is out of usage
- An opened org chart project is the tree of its tasks, each with its status icon
- A closed org chart card says how many it has open and what it is doing
- Live Browser view stream, Take over and Hand back, sign-in hand-off, one tab group per task
- One taskbar for the whole app, and Minimize on every session panel
- The taskbar's chips are only sessions the user minimized; the rest go to Recent at its right end

### Fixed

- A widening leaves the live end before the follow cut can undo it, and a cut never removes a row on screen
- A column following the live end cuts its chat back to the default tail
- A push during a list read waits for it, then reads its own job
- A clicked column wears no highlight: no tinted header, no accent line, no composer ring
- ModeBesideCorner is pure; each pane tells a sheet move outside its updater
- A later write for a task the list does not hold yet replaces its held edit
- A column's Complete toast names its task before the board's list has come
- A pane that goes full screen under a corner notice picks its mode afresh
- A compact file bar draws the Terminal dock toggle as its icon
- A column's Complete before the board's first list closes it at once
- The ask drawer returns focus only when it closes, not when React replays its effect
- On a phone a settings select is 44 px tall
- An agent step never reports input the page did not get, and reads take 3 calls
- The model catalog lives in a state dir, not the OS temp dir
- Phone pills keep their colour and the title its room; spec covers the asking tab and phones
- The browser pill's Sign in opens the asking tab; the guard catches wrappers
- Larger widens the browser pill's popover; a browser glyph on the phone
- Live servers and the browser show only as header pills
- A GitHub server error is tried again instead of ending the run
- The extensions' build number phases name the built Info.plist as input, so Xcode runs them after writing it
- The nightly extra tests set their daemon dir in a step, since a job's env cannot read the runner context and GitHub rejected the file
- The default branch reads every remote's main from the refs, so a second remote's branches count without that remote being configured
- A card follows the answer to its send, and every mic in a view says the same
- Place the HTML preview card as soon as the page reports its passage
- On a phone the Web view's server strip keeps the shown page's port in view
- Judge outward steps after the cursor; person's tab groups survive a reload; debugger holds end cleanly
- A task change reaches a host as its rows, not the whole task manifest
- The size notice repeats every 6 hours while free space is under the floor
- The panel's composer gives its mode and model their own line, and its first drawing shows them
- A request in flight to a daemon being replaced waits for the next one
- The dependency mirror leaves out tool caches, so a vite run elsewhere no longer voids its copy
- A reattach after a server restart keeps the window's screen
- Walnut never picks a host that cannot run Claude Code, and one nothing uses takes no card
- A question the person stopped is not asked again at the next turn's end
- Full screen hides the Terminal dock toggle, and the blank click spec finds blank bar
- The server's own timeout answer is said at once, not retried as a lost link
- The Routers list keeps the narrow drill down's measure
- The "still waiting" line counts from when the link's code went out
- On a phone the route line reads at 12 px and the routing buttons take a finger
- The event-loop alarm counts only stalls Walnut's own work caused
- The reconcile loop no longer asks again for its own question's echo
- A closed group's "Filter mails like these…" starts from its own mail
- A send written with the words folds to one closed line after them
- A darwin identity stamp that cannot sign leaves the file as bun wrote it
- Sweep unused stages again once the new server serves
- Hash daemon-over-busy.ts into the daemon version, and run the force twins test on Node
- An overdue swap fences file changes from its start on every path, and a self-ending skip asks again
- Every update path past a silent daemon, and no deferral without a clock
- An overdue update ends even when the old daemon's work never settles
- An overdue update gets past an older or stuck daemon too
- Bound every hold on a daemon update, the daemon's own refusal included
- Every chat page keeps the reader's place, and the question list opens only from its marker
- The restart alarm counts only starts on the build already running, not deploys
- A build takes its dependencies from its own mirror, so a checkout mid-merge cannot break it
- The clipboard mic needs no router, and voice WebKit specs pin Safari's agent in the open
- The sent text is the whole recording, transcribed once, unchanged
- An open Recent row stays readable on the selected row's fill
- A card header's pieces never overlap; the node's name gives way, the state and time stay whole
- A receiving task's ask keeps its decision across rewordings
- A decision is kept only across real rewordings, and what stays quiet survives a restart
- A wider window keeps a plugin dialog, a task's detail and a new session's draft open
- Delivery latency leaves out sleep and lines written earlier
- A session just continued after the usage limit reads as continuing, not ended
- A limit summary's count scrolls to the topmost of its rows
- An init processor's timeout bounds its action, not the whole run
- The widget's build-number script adds the version when its built Info.plist has none
- The words answering the person never fold, whatever line ends the turn
- A random mixed-case token is matched whole, so a short term among its base64url parts no longer fails the audit
- Heavy work holds off at a whole-Mac load spike, deploys wait out a busy Mac
- A cron push reads the one routine it names instead of the whole list
- A split pick of the default engine with no model of its own still falls back while that engine is out of usage
- The split's config fields stay out of a replica's copy; new task fields are listed as not drawn on rows; the split row's labels and model input pass the ratchets
- A task's review score merges part by part, also on a close of a closed task; the All view names a column with no model line; plainer words for unknown cost and reviewers
- The ops read a score by the same rule as the routes (any key case, text, refuse what cannot be read); another company's lower part still counts; a company keeps each part's latest; the default-model entry says so
- A queued close keeps its score through a later close and a replay onto a closed task; a reviewer on a model of no known company is an unknown company
- A close's score is kept offline too; one score rule online and offline; parts from two companies are no full verdict; an unknown reviewer company reads unknown, never 0%
- Review counts and costs are never a win; medians rest on fully scored tasks; a text score needs all three parts valid; only a reviewer with a verdict counts as checked
- A score ranks only with all three parts and says what it rests on; an offline reply's score is kept; an unusable score is refused; unknown reviewers count apart
- A task counts under the model line that cost most; the off switch keeps the entries; models only where an entry takes one; a cross-company review share
- Time and date work from recorded facts (a session's first turn, each completion), not from overwritten status moves
- Claude Code's own turn signals count as work; a resumed dead spawn dates the work from its reopen; open tasks newest first
- A failed start's empty session never dates or times the work that followed it
- A CLI that dies before its first reply, then closed, is never-started work
- Never-started tasks say so in the list; one engine stays one column under unknown model ids
- A start that never ran a turn is never finished work, on any engine; ranks rest on each metric's own samples
- The fair view has one column per split entry; tasks that never ran are not finished work
- Medians judged on finished work; one failure counts once; a reopen keeps the first completion
- Bounded turns, reviewers take none, failures kept; dollars decide a task's engine
- Requests with no token counts are unknown; tasks go to the column that carried them
- A start that failed before a session still counts; unknown usage reads as unknown
- Unknown usage is never cheapest; a fair view keeps tasks where the split put them; a failed first start keeps its pick
- One pick per task under double starts; a fair-test view; review costs and errors counted honestly
- Split picks survive queued starts; the comparison counts honestly
- Two task starts at once take different split entries
- The default branch is the one HEAD left most recently, so an old work branch as origin/HEAD or a stale origin/main never becomes it
- Picking a view in an Org node page's menu sticks while its threads read retries
- Messages never stay QUEUED behind a jammed queue, and the panel shows the server's word
- An ask that reached its target is never told "not taken", and a refused start says what to do
- No standing attachment-limit lines; a limit shows only where it is hit
- A task link in the phone Scratchpad sheet opens the task and closes the sheet
- An Org page whose first task load failed tries again and settles its node once it lands
- A changed e2e test runs under the e2e config, not the slow tier's
- A grouped read that failed on a dropped link loads again by itself
- One row per mail across folders, bodies fit the paper, and four small reader and Org fixes
- A drag, a dialog's OK and slow typing are judged before they act; older extensions are refused the new input; a dialog stops the step it cut short
- A table cell's bold no longer rewrites other text on save
- A slow first ui-prefs read no longer opens the default layout or overwrites the user's prefs
- Timeline notice rows start collapsed, the idle compaction row too
- A page selection the panel already read has its clearing told
- The origin badge reads 12 px on a phone
- The side panel drawer's title stays on one line
- A notice beside the full-screen sheet never takes a Tree Mode page away
- A covered agent window says why it has no picture
- A letter's origin lives on Letter, not on a thread turn
- An agent's new tab never focuses the agent window
- Escape closes a link tag's hover card
- The bridge's owner check reads the spawn journal again on a miss
- A finished session's stream capture goes after two days; the spawn journal proves residence
- A low disk prunes a finished task after an hour, and one failed sweep step never skips the rest
- The shipped Walnut skill lists thread_update's user_words, and its drift check runs in the quick tier
- The last press on a page no longer keeps what it pressed alive after it leaves
- A favorites or ordering read that crossed this tab's rename takes the new name
- A toast still settling keeps its mark when the corner remounts
- The asked prompt's disclosure stays light with dark ink, in both themes
- A pop-out mounts the plugin dialog host, as App does
- A composer that narrows only grows, so the transcript beside it keeps its end
- The launch log's millisecond fields come from one plain helper
- The launch hydration is a named method, so CI's compiler type-checks MainTabView's body again
- A question answered in its tag is not asked again at Stop, and a Stop hook's hold makes no card
- A routing rules file that cannot be read is never taken for no rules
- A start Walnut never took is asked again instead of ending the run
- A full-screen sheet is round at every corner: the sheet under it is not drawn
- Every editor that saves Markdown keeps the document's own bytes on the lines nobody edited
- A label cut in a long path stops at a slash, never at the bare verb
- A land never runs an e2e test with the slow config
- The tidy-up reads the task's status, not its phase; guards list Take over and the extension's CDP methods
- The view never freezes, no window or tab is taken from the person, groups fold, finished tasks' tabs close
- The push gate asks again for a job log GitHub has not served yet
- A changed e2e test runs under the e2e config in the local test layers
- Walnut-net 0.2.1 dials through the relay first, and logs each path's two ends
- A host whose link keeps dropping reads unstable, never "Connected"
- A message to a host nothing reaches waits for that host, and says so
- An op call whose answer is lost says what is known, and a resend runs it once

## [0.6.31] - 2026-11-11

### Added

- Attach any file in the composer, with per-file progress and retry
- --here-because keeps a run on the named Mac
- The attach button opens a file picker in the Mac app
- Attach any file, with per-file progress and retry
- Recent lists the tasks you opened, newest first, in one flat list
- A session the usage limit stopped continues by itself at the reset

### Fixed

- Changes.compute no longer holds the loop, and a recompute redoes only what changed
- The live draft hears the recorder's own audio, so the final text needs no second pass
- A whole id names that task, and menus are solid
- A search on Recent counts its own rows and says when no opened task matches
- Store the tasks opened lately as the union of every write
- A deleted task leaves Recent at once, never falling back to its read copy
- Keep the empty Recent tab on the bar; no Include Complete chip on a Recent search
- A search on Recent keeps only the hits that show the query
- Search on Recent narrows Recent; recent opens merge with the server before each PUT
- A Recent row with no session opens its details; search finds rows read by id
- Recent holds only a row opened from it; merge its opens at boot
- Dictation ends with the whole recording's words, and a context read back is heard again

## [0.6.30] - 2026-11-10

### Added

- Remote Hosts keeps what you typed, and a host's own settings live with it
- Remote Hosts is one list of machines
- Remote Hosts reads at a glance, and a draft row never replaces a saved host
- The rail's Agenda and Scratchpad open beside any page
- A low disk tells each open task whose own directory is over 5 GB to clear it
- Code blocks get a language label, syntax colors, Copy and Wrap on web and iOS
- What was open last opens next: the tab, the page over an Org chat, the shelves and filters
- The Action Button listens without opening Walnut, and only the person sends
- Permission prompts remember for the session or the project, deny with a note, answer by number keys
- Open owner-scoped dialogs without replacing active work
- Design C with a side bar for Chat, Passwords, Browser control and Settings
- The first page is New task over the task list, with the relay in its header
- The task panel and the draft composer can be hosted in a narrow desktop frame
- A new task with no folder can start in its own task directory
- Network capture, upload by selector, resize, console and muted agent tabs, so the old relay can retire
- Live Browser view in the task, window and tab in every answer, no second sign-in on a site the person has open
- One conversation per agent, the extension hands its Walnut page a browser key, and the third review round's fixes
- A lock reaches every open Walnut page at once, approvals show in Ask, and the second review round's fixes
- One unlock reaches Walnut's web pages too, the panel opens real in about 0.6 s, and the first review round's fixes
- The side panel and popup open as Walnut's regular Ask, with the vault behind a key
- One unlock on this computer reaches its browser extension, and a lock reaches an open popup at once
- Settings offers a generic Add a source before naming Bitwarden
- One switch turns filling and saving on web pages off, for a browser where another password manager fills
- An unlock that holds 48 hours everywhere, a master password hint, Bitwarden as its own source, and the second review round's fixes
- Org chart cards show names only and open for detail
- Walnut as the iPhone's password app
- A plugin's settings and sign-in live on its page in Apps, never in Settings
- Per-host start slots, file-aware placement, and starts that either start or fail with the reason
- A host daemon tells the server whether the process on its gateway socket is in the session
- Show why, the task's goal and last steps, check the asking process, and ask-and-end mode
- Consume signed steps once within their bound context
- A click on a zoomed tall picture fills the width, and the zoom scrolls
- Trigger_list takes name, state, task and limit, and answers one short row per trigger
- Ask here in the Changed tab opens the question card beside the diff passage
- The file page reads like a document: one quiet line, saving always live
- Tree Mode keeps up to three pages side by side, with a sibling page and light composers
- An App brief for the AI only, told once per session and after each compaction
- Talk to Walnut, press the Action Button and speak to the CEO chat
- The Side threads pop-up goes full screen like the session panel
- An outside reminder that owns sign-in holds Walnut's sign-in letters while it runs
- Config ssh_cert_letter false hands the certificate warning to another reminder
- Hide status sentences unless enabled in Display
- Draw Claude Code's error reply as its error row, as the web does
- Organize Home work by pin tier and project
- Home's taskbar keeps minimized sessions one click away

### Fixed

- A signal to the push gate ends its poll sleep too, so its output closes at once
- The notice corner drops a page's room when the page changes, and judges a left column without the room it took itself
- The scrollbar's room is measured once the global stylesheets are in, so code blocks no longer keep 6px of dead space under their track
- A spec that switches to WebKit in a Chromium project starts it without Chromium's --mute-audio
- Launch parity names the extension's own-task-dir start and the permission decisions read, so the ratchet passes
- On a phone, Show more and the Changed tab's compare and review controls are 44px targets with 12px text
- A death found by a send waits for that send's answer
- A store whose data home is gone opens afresh too
- A wiped store opens its fresh handle before it closes the old one
- A wiped data home no longer serves the previous test's SQLite rows
- A stop's ride-along save can be awaited, and status-push tests wait for it
- A turn generation is never reused, so a lane never takes the previous answer
- The leak audit scans the push gate sweep's logs too
- The push gate runs on a hidden ref and sweeps what a killed hook left
- A notice beside a full-screen sheet never folds the kanban to its narrow sections
- The board's sorts and the launch log fields type in steps, and slow expressions are flagged
- The phone's Board button is a 44px target; C68 reads "1 Needs you"
- The Org Threads transcript is stamped before its turn ends, and the reader double has every real method
- The own-share load reads give each blank-headed ps column its own -o
- The iOS job skips TalkRealServerUITests, which drives the home screen and needs a paired server
- Closing Changed raises no ResizeObserver loop error, and its scroll spec follows the chat rule
- A clone of another checkout never takes that checkout's branch as the default
- The comparison button and Hide whitespace are finger-sized on a phone
- A secret's Save that runs keeps its form, and a field put right drops its refusal
- Remote Hosts says each thing once, and a secret's form lands where Add's does
- Remote Hosts answers every press, in WebKit too
- Add host offers both ways in and lands on what it made
- Go there on a Scratchpad still saving opens it in a sheet at phone width
- The Org page settles its default node once the tasks are in, and keeps it
- The scratchpad keeps the first edit after a focus reload, and a stale first read never wins
- The moved scratchpad fills and scrolls, waits in the document, opens only once read
- One scratchpad editor per window; full screen starts beside the side bar
- A plugin's job bundle finds the packages Walnut carries
- The phone's direct send reads a daemon's error answer as no answer, never a death
- A move or switch leaves exactly one live session per task
- The darwin-arm64 daemon tests and the real-ps sweep test run only on a Mac
- Count the size walk in the daemon version hash and list the size notice's send
- Size notices skip org nodes while the org is off, never starve a directory, never block the daemon
- A low disk prunes old build output of tasks still running
- The kept Org page comes back only with a launch's restore; Threads retry waits out the companion's beat
- A phone that leaves while the stream to the Mac still opens is no mark against it either
- A Threads read the companion could not pass on is tried once more before the page says so
- A call the phone cancels is no mark against the Mac
- The Org node page's id no longer hides its view picker's own
- An Org node's chat keeps the screen at the accessibility text sizes
- The queue card shows what the person typed, where each line stands, and pictures as pictures
- The update test makes its DMG with the release build's sized, retried create, so one failed hdiutil create no longer fails a signed app
- Excuse only the lines Walnut recorded writing, not lines in its shape
- Hold only the writer's own lines to the Brief limit
- Idle open tasks lose their build output too; a full disk lets host commands through
- A received message's fold stays shut under a reader near the bottom
- A task settling another's ask reads the user's words there first
- His message outdates a thread's summary until the node rewrites it
- The session header's fit never changes boxes above it inside a ResizeObserver callback
- A stopped question's "Turn interrupted" stays on the question's page
- A task whose session host is gone is never stuck
- A trigger's name is a short label, never its prompt's opening
- Work a target runs after its turn (background jobs, a team, a wakeup) is a sign it took up the work
- A target that took up the work since the ask is never told silent
- A worker handed back while its own subtask or asked reply is at work waits on that task, not its lead
- Time Walnut was not running never counts against a reply deadline
- The Chinese certificate letter sets the user's renew step apart after a colon
- Memory saves take the shared file lock and refuse a stale hash before sending
- Memory_write takes exact-string edits and says whether the file changed
- One -o per blank-headed column, so Linux procps 3.3.10 reads every column
- The CLI's own window reading is lifted to what the session holds
- Judge an answer for the user where it really goes, up to the write
- An answer for the user never wakes a stopped or finished task
- The first page reads its tasks through a committed ref, and the relay panel's placing visibility is listed with main's highlight guard
- The key popover keeps a typed master password across a redraw too, and a guard lists every password field
- The agents switch's line in Browser control says what it does in the state it is in
- The first page hands over only the tab Send was pressed in, keeps a failed handoff's words, keeps task links inside the panel, and saves a todo once
- One holding per tab, a sign-in yes fills once on its site, and network answers judge the request they read
- Network reads keep site rules and masking, the live view and Stop answer only the owner, a fresh sign-in needs the person
- A popup redraw keeps the master password, Secret Key and server address the person typed
- A shrunk list keeps its room in the taker shape the column-aware stack reads
- Ask rows read their latest words from chat history too, an answer counts as read only on interaction, and the fourth review round's fixes
- Side panel hides a parked task by Home's own rule instead of reading the phase
- Side panel Tasks counts Focus as Home does, and a Needs you row says what the task asked
- Unlock to approve follows main's one-line approval rows
- A card folds its new answers behind one line under the summary
- Every card leads with a summary line, and the node is asked for a missing one
- Show a thread only once it has a real reply, one summary per card, and wake a node that left a thread too long
- Every GitHub read of the leak audit is tried again after a failure, so one HTTP 500 on a release asset no longer ends the audit
- The idle notice's new words move the history cache, and the recovery's compaction shares the quiet store
- The inline share clamps as Settings does; the opened row reads calmer
- The context share drops as soon as a compaction lands; a closed idle run stays closed
- Idle compaction never reads as Working, opens to its reason, and Compact context goes out once
- An opened project counts its tasks' asks, not its VP's threads
- Org chart detail ids are one to one with their row keys
- An opened org chart card lists its tasks' asks; narrow layout and empty VP stay names only
- The Minimize dash draws on the header row's middle, with a guard on every window button's icon
- A move for its files sets the repository up in its own window
- Review fixes for the window source
- A [1m] request caches its window apart from the plain model
- The window comes from what Claude Code reported, kept on disk; a name rule is only an estimate
- No text sends anyone to Settings for a plugin any more
- A part's own panels show on its parent's page, and a host row with a port stays remembered
- The turn readout names every model a switched turn ran on
- Typing after a space keeps a note's own bytes too
- Hash the caller-proof modules into the daemon version, run its twin test on Node, and keep the hello capability order the parity test pins
- Judge each asking process by its start time, from the daemon's own record
- A picture pasted from the clipboard is read from the paste's files
- Reads under a task that its record cannot answer go to the Mac
- The Action Button opens Walnut already listening, with no Live Activity
- Keep dense tasks reachable and body drags aligned
- A message an installed App sends through its own op call is named as that App
- An app update or a restart no longer turns the work card off for the stretch
- Ask here never covers its passage, quotes the file's line breaks, and never does nothing
- The selection bar opens its menus away from the words, and fits a narrow column
- Ask here in the Files tab opens its card on every view, at once
- The selection menu's Ask choice and Comment box are normal menus over the conversation
- Typing keeps a note's own bytes even where the editor cannot spell them back; phone tree-head name is a 44 px target
- An overloaded run lets the fixture port go before it stops
- A Playwright run never starts on a machine still overloaded after the wait
- A Playwright run never starts beside a live holder of the fixture port
- Every artifact download has its own step limit, and the binary matrix downloads a release's assets again when the first download hangs or ends without them
- Keep thread asks readable without faded clipping
- The iOS job restarts the simulator service once when xcodebuild still cannot see its booted iPhone, and a leg with no result bundle says so in one line
- A list that fills its column ends above the corner, so no row sits under a notice
- A brief handed to an earlier queued row keeps the order its notes were made in
- The App brief leads a batched line, reaches ACP starts, and moves with its row
- Keep the App brief out of tool results and parses, and tell it on every path
- The Threads jump bar stays when the last card for him is gone
- The session that asked hears the answer
- The chip flow's width types in steps, and the session-state tests know the boot window
- A cold resume past its cache runs on the current prompt; a person is answered first
- The reply language leaves the hints for the prompt; the org notes say one line
- A hint goes out only by its own triggers; the reply language never rides every message
- The Threads jump chip counts every closed thread, and the closed fold says it lists the newest
- Keep the drag preview under the grabbed point
- A full-screen sheet moves its whole left edge past the corner, and a task link keeps its arrow
- The corner stays bottom left in full screen, and an approval opens the task that asked
- A picture's HTML form sets loading before src
- Exact image names keep a pipe; failed pictures recover everywhere
- A pasted or cut image names the exact file it drew
- Images in a note show inline, with click to zoom
- A Talk card leaves the Lock Screen once its take is sent or deleted
- The phone's Threads list and its count come from one rule, and a failed read is never an empty list
- Every GitHub read of the test gate has a time limit, and the log says when it last heard
- The taskbar's card takes pictures, its scrollbar keeps the WebKit look, and Minimize joins the "..." menu
- Pin the folded file so compaction cannot reuse its identity
- The Changed button shows no count badge
- Focus Bar writes hold their rows until answered, and overlapping writes end in one pull
- Pinned thread jumps, a letter's task link on its own line
- A request keeps the fingerprint of the first answer that reached its asker
- A start killed while its CLI boots waits for it, and a machine-killed start recovers by itself
- A write still waiting for a connection when the page goes is sent at once
- Tappable Try Again, chip lines that never cover the rows below
- A sign-in ask is this machine's, a part of an answer keeps its order and direction
- One sign-in is one ask, checked against the live sign-in; an answered ask stays answered
- One notice per answer, cause and expiry; open error cards survive a full feed
- The iOS job waits until xcodebuild lists its booted simulator, and says so when it never does
- A rename or delete holds its moved task rows until the write answers
- Readable letter task row, retry feedback, kept task section folds
- Claude Code's own error reply is its error line, not an answer, and notice lines read at 13px in a darker grey
- A turn that ended on "Prompt is too long" never closes the work, and a restart mid-compaction resends what was owed
- Review round 7 fixes for the Org pages and task details
- The phone's page read of a session its host cannot read answers 503, not 404
- A model with a 1M window reads 1M, and the model list shows each model once
- An import an older build kept as Walnut's is put right, and an import that appears during a long read counts as outside

## [0.6.29] - 2026-11-08

### Fixed

- Sessions Walnut imported because they began outside stay outside, the Walnut and Outside average counts the days that have usage
- Keep git status out of every task row
- Reopening a running session shows its turn once; queue list gets a cross; stranded edits are kept
- Undo keeps the queue steady, Interrupt & send asks first, smaller rough edges from the last review round
- Folders with the same two-part name read apart, an imported terminal session never moves the bill cutoff
- A failed compaction reads as failed live as on reload, and Walnut's notice says only the cause
- Put right an outside look kept for a Walnut session on the server side, and keep the full read repeating while a transcript has not named its entrypoint yet
- Re-list sessions before routing a page, no throttle on the first look, count older transcripts that named no entrypoint
- Walnut's compaction notice says what it asked for, and its row says the size once
- A known session on a Walnut entrypoint is Walnut's even over an older outside look, a re-listed session of another name is not stored twice, label Codex VS Code and Walnut helper
- A Walnut session begun mid-pass is not Outside, SDK server sessions are Walnut's, the older overview honors the bill rule, big first messages keep their entrypoint, plainer bill note

## [0.6.28] - 2026-11-07

### Added

- A task tap opens its conversation, and Org nodes get Threads, Tasks and Brief pages
- By project folds completed tasks once, at the bottom
- Count Claude Code sessions no Walnut session started, and leave out what a cloud bill already covers
- Session.tag_requests also tags Walnut's one-shot calls, its server-side model calls and every ACP engine
- Session.tag_requests tags every model request of a Walnut session with its task id
- Codex sessions use the configured provider and model on every host, and ACP sessions take the task's permission posture
- Count Codex runs no Walnut session started, with their account and a Started by filter
- One decision shows once across a team, and an ask answered above leaves Needs you
- Import from Claude Code points Pi at Claude Code's gateway
- Refuse a Codex model run with no provider override after the subcommand
- A phone browser's sign-in renews itself, with a refresh token only the renewal sees
- Org side bar puts Threads first and opens a node on it
- WALNUT_EPHEMERAL_IDLE_MINUTES sets how long an idle ephemeral server lives
- No cold-cache line: once the cache expired, compacting is the user's call
- A message lined up for after the running turn is held in the queue until the turn ends; iOS fixes from the last review round
- The task panel keeps the tab the user is on
- Glanceable git state on task and session rows, live Changed tab
- Idle compaction at 85% of the session's auto-compaction limit, editable on its row
- Status groups fold by one rule: folded by default, folded again 15 minutes after opening
- Every notice shows in one bottom-left corner; an approval is one card with its buttons
- A phone Follow up names its thread on POST /api/v1/sessions/:id/messages
- Autofill on par with the big password managers, one extension for agents, and agent access the person sets

### Fixed

- Walnut's recovery compaction names itself on its row, and a cached history picks up the new notice
- Say that All also counts an imported usage bill, and that Started by covers Claude Code sessions too
- A reloaded panel never draws Walnut's queued /compact, and the recovery says which compaction runs
- A full outside read that fails between pages falls back too; name more Claude entrypoints; say what Billed directly is
- Walnut's own /compact reads as its notice, never the user's message
- A word that starts with digits is an opaque id, never read for a term in its parts
- An Org thread's Follow up takes pictures, and the inbox guards read the one task opener
- An outside Codex pass stops when its time budget is used up, also when a page took no time
- New ids work on a plain-http address, where crypto.randomUUID does not exist
- The selection bar hangs off the whole passage, and one guard checks the menu in every view
- A full read of a host's outside sessions that a lost link cut off falls back to the normal collection
- A session never stays stuck on "Prompt is too long"
- A usage scan a lost link cut off goes on, and the same request asked again takes it up
- Claude-outside-core is in both daemon hash lists
- The notice corner keeps inside a narrow left column too
- Selection pill boxes open in room the text makes, never over words
- Session panels stay readable in a narrow column
- Session menu Columns row shows numbers, not bars to count
- An isolated server starts, adopts and records no voice process unless WALNUT_STT_AUTO_SETUP=1
- The transcript head cache entry may be absent before it is read
- The notice corner sits next to the sidebar, over the page's left column
- Outside GETs try again past a 5xx for minutes, and a failure with no walnut of its own prints one scenario's logs
- A death this computer's shutdown causes is held as a restart loss, never handed back
- Every corner notice shows its whole message, with its command copyable
- Copy session.tag_requests to replicas
- Read Codex runs by engine capability and each machine once
- A person's picks run one at a time and the newest wins; picking the current engine again withdraws an unanswered pick
- A page with no token asks the renewal path only when its refresh cookie's mark is there
- A newer pick ends an older pick's retries, and a resume keeps the context it never read
- A rule with only a subject pattern reads "Subject matches ..."
- Run subject patterns in a linear-time matcher instead of guessing their cost
- A cut status question never answers the user's next message, and a switch never runs over a turn it could not stop
- Carried context is never lost between switches, and a stuck turn is stopped before the read
- An opaque id is matched whole, never by its letter and digit parts
- A switch with nothing to say runs no turn, survives a restart, and never resumes a broken session
- Fold checkpoints move to format 6 for the local-command echo rule
- A stop finds the recorded CLI gone when its pid now runs another program
- A test server ends with the process it works for, and its snapshot is copy-on-write
- Every mic in a phone task detail is a 44 px box
- An engine switch runs when the picker closes, and every panel follows the task's session
- The running-subtask cap counts on the started task's lead, whoever starts it
- The off-view note's Show runs the locate again on the tab it opens
- The notice corner sits at the bottom on a phone and keeps clear of the page's work
- A remote host's reboot resumes its sessions instead of handing them back first
- The empty filter row a removed chip leaves goes once the user moves on
- Mail and task detail on a phone keep 44 px targets
- A later check of the same conflict keeps Save's warning
- A start the user asked for is not held back by older plain starts the lower cap refuses
- A status fold waits only for a reader of the panel; the panel keeps a tab picked in a project jump
- The host's letter check takes same_ask_reason, as human_inbox_send does
- A message lined up for after the turn is also held during a turn only the session record knows
- The off-view note keeps its sentence whole and dismisses with the shared close icon
- One decision shows once when a task and its subtask ask the same
- A hook turned back on is in the list PATCH /api/hooks answers before it
- A right-click menu and its picker stay open when a live update above the row scrolls its list without moving it
- A status fold judges "on screen" by the panel's list area, and an on-screen heading keeps its place
- A revoke or the hard stop while a call waits starts nothing, and a call can run under one named grant
- An install past a tarball npm does not serve yet runs again, and a failure prints its own logs
- A Stop stays visible in the transcript, several withdrawals undo together, and a held-back queue can be sent in one tap
- New task draws its whole draft in the first frame
- Idle compaction threshold stays 45K under the limit; inline save reads fresh config
- The queue tray keeps the model name readable, shrinks with the keyboard at large text, and its times tick
- Idle compaction off by default (measured cost), stopped compaction hands back
- A Mac on a call is busy, and an owner's queue can lend a lane
- The first review round's findings, from login matching to agents that ask before they buy
- Undo restores a withdrawn message in its place, and the queue tray reads clearly
- A failed keychain probe also pauses secret reads, and the pause ends after six hours
- One gated reader for the keychain items the password manager reads back, registered in the keychain guard
- An Undo tap cannot become a second tap on the row that moves under it; the queue seat shows a tray
- Idle compaction says what it does, and runs before an idle reap
- A right-click menu stays open through a scroll that left its row in place; C50 judges the drag without other workers' frames
- Stop stays within reach while a draft is typed and asks before it sets waiting messages aside
- A message a Stop set aside can be corrected; the queue tray gets edit hints, an undo that says where it returns, and guards against double taps
- A run that waits its turn cleans up after itself and survives a dropped fleet read
- A fleet iOS run waits its turn when every Mac is busy, instead of failing

## [0.6.27] - 2026-11-06

### Added

- One tray for queued messages, a card where Stop landed, no stray stop on a double tap
- Compact big idle sessions before their prompt cache expires
- Stop a running session turn, steer it with a message, and manage the queue
- The phone can stop a running turn and interrupt it with a message
- A connection journal that tells a server restart from a failed node
- The side panel gets Ask, Tasks and Passwords tabs
- Host_exec strict stops at the first failing command and names it
- Agents reach every open tab, use any site without an ask, and Walnut's notes ride as hints
- A session creates a trigger while its Walnut server is away
- A node's turn in an old letter meets the one-place rule too
- Set up in Chrome from Settings, and the extension keeps up with every Walnut update
- A thread that waits on the user buzzes his phone
- Walnut in the browser side panel, asking about the page and acting in a tab the person hands it
- The phone link shows its QR code again
- One place per update, a thread's news never also a letter
- Task_history reads short: compact, limit, since

### Fixed

- A bulk result line's Retry and Undo act on its own job; specs wait out a cold fixture and a leaving lead row
- The interrupt route and Send now follow the boot-policy, agent-parity and picture-box rules
- The reader's own scroll back to the end turns following on again
- Daemon.pid is written before daemon.port
- Probe cli-fast's call path in a clean env, place import.meta.url reads by the source map
- Cli-fast runs strict, keeps import.meta.url to Walnut's files, and is probed before it lands
- Bun builds dist/cli-fast.js as CommonJS with bytecode, a data command starts ~5-10x faster
- The Browser extension pane is a settings section; the Devices spec counts only DELETEs
- The side panel's task reply is Walnut's answer box
- A retry of an interrupting send stops the turn only once
- A Connect press only dials; the host is read once on its new link
- The session host change meets its ratchets
- A fleet run reports when it started, not its simulator's UDID
- One place per update is prompt text only, no server refusal
- The shipped skill, the launch parity list and the hints e2e follow the object-context hint
- A fleet run says when it ran (UTC), how long, and its counts
- A strict pipe that failed in its middle is named by its line and member
- An edit to ios-fleet-test.sh during a run no longer breaks the run
- A fleet iOS run goes to the other Macs first, and to this Walnut's own Mac only when none can take it
- Side panel tabs keep a held selection, follow the page, hide a shown password
- A deploy no longer asks again to allow Walnut on the local network
- The extension setup's clipboard write hears its child's stdin
- A phone stays signed in past Safari's 7-day storage rule
- The compiled walnut file starts from bytecode, so every walnut call is ~650 ms faster
- The daemon version hash lists host-exec-clt.ts too
- A host that connects is read once, so its Overview card and profile fill without a press
- Host_exec at its cap waits for a slot instead of refusing, and a burst can no longer pass the cap
- A Mac without the Command Line Tools never shows their install dialog from host_exec
- A machine away during a relay change is still dialled on the relay it was last seen on
- Uninstall forgets the restart mark, so walnut calls stop waiting 45 s for a daemon that never comes
- An offline host network machine says it is offline, not that its daemon failed
- A shown value stays until a newer one comes, across failures, restarts and reopens
- One npm install at a time per Walnut, the server's own and `walnut update`'s
- A line the CLI read but never answered is sent again once
- A phone pan up while a reply streams stays where the finger left it
- Parenthesized noun lists and enumeration-comma items are not several things
- A thread's buzz holds the absence only while it still waits on him
- A decision is a thread's only through a task that one open thread went to
- A field rehearsal skips a start point published after its release was picked, and a failed field-start runs nothing
- The Org page's own overlays are solid, never see-through
- A host card never shows a bare "?": sessions from Walnut's records, every unknown says why

## [0.6.26] - 2026-11-05

### Added

- Drop the switch that refused Main's or a VP's 4th command
- Walnut agents use the person's own browser through the Walnut extension
- Deploys queue up, so production restarts at most once per 10 minutes
- A Walnut browser extension for Chrome and Firefox that fills and saves logins
- Phones & Cloud is four tabs, each saying what its way is
- A recovery code for a forgotten master password; agent choice moves to Settings
- Pin a thread to the top of the Threads view
- The Org page opens the org settings in place, beside Org chart
- Every box that writes to an AI takes pictures
- Remind Main and the VPs to hand work on instead of refusing their 4th command
- Tree Mode splits into two halves with a path bar, so the question and the level it was asked in sit side by side
- One daemon keeps each Walnut's settings apart
- Agents use vault items with the person's approval
- An encrypted password vault with its own app in Walnut
- A task keeps the user's unanswered messages, and Threads read their answers right
- Host_exec that stays out of the way, host_copy, Install that works on every host, and joined hosts that update their daemon
- One letter when macOS blocks Walnut from the local network
- Run the iOS tests on a Mac of the fleet from any task
- The Overview shows what it read at once and reads on a click
- A new import project goes under the VP of the other import projects
- The invite line names the coding agents and installs none
- Each Mac app release updates the previous release's app to itself first, and a failed automatic download is tried again
- The Org list puts a node's Threads first and counts them once, with no "N open"
- Talk to CEO opens a box for your words first, New task focuses the draft
- Main and a VP never do the work themselves: a 3-command rule Walnut enforces
- A click on a task row's project name shows every task of that project
- Only link tags fold into the header's tags control; Trigger, Worker and Leader stay on the row
- One phone link with its code inside, plugin-named tunnels, login retry for host uploads
- Talk to CEO opens a box first and sends only on Send
- A running Walnut installs a new release itself and restarts when the person is away
- A Thread waiting on the user is the CEO's or a VP's Needs you, and threads come first
- An Ask here answer is filed only from its own tag, with the thread id and name the question was sent with
- The full-screen sheet grows outward while its review column is open, so the chat keeps its width
- A kept row open beside the page wears a light tint, never a frame
- To read sits under Needs you, and every Needs you row says what to do with it
- To read sits under Needs you; every Needs you row says what to do with it
- The task and session menu, redesigned: Open, Window and Panels lead; Pin to, Dates and plugin fields are each their own group
- A tunnel plugin installs its tool by itself; found hosts wait for a yes
- A task with a locked session panel hangs under its row too, with an eye or a lock
- Every box that writes to an AI takes pictures
- Ask here asks in the view on screen, a reply is only its own question's answer, and long conversations get named outline sections
- VPs start by themselves in the background; Settings → Org turns the whole org off
- On the Mac too, as Needs you and a system notification
- Every email item offers Talk to CEO and New task
- Store plugins keep themselves current
- Waiting is only a real wait; a task's own build is Working; a finished result is To read
- `walnut approve` pauses a script until a person approves, with a tap or Face ID / Touch ID
- The Org page's Pinned is Home's Watching, one list
- The session header folds every label into one control and shows no run status
- Snooze a thread until a time, with a Snoozed section on Threads
- A task opens on Home from anywhere; the separate task page is gone
- POST /api/v1/content/draft gives a client without the web bundle the New task draft words
- Every pane split on the Org page drags
- Snooze until is the task menu's first row, with Watch beside it
- Every plugin's content offers Talk to CEO and New task, and nothing turns it into a task on its own
- The Org side bar opens into the full-screen sheet instead of widening
- Walnut for Windows, a one-file installer and its own window

### Fixed

- Every rehearsal's daemon outlives a restart of its server, as a person's does
- A self-call made for a caller elsewhere never counts as a private link
- A host network machine that comes back is dialled again
- A walnut call the exiting daemon never read waits for the next one
- A daemon update that meets a call in flight is asked again, not dropped
- A landing in Tree Mode measures under the gutter the reader will see
- A transcript is read whole once, not after every restart, eviction or 4 MB
- Gcc and dtach set up on a new host never read "Installing Claude Code"
- A walnut call the server still has when its daemon stops gets an answer
- A walnut call from outside any session is its host's one Walnut's, so it is answered while the Mac sleeps
- A session that starts while every panel is pinned keeps its column
- A read cut off by a server restart goes to the next server run
- A UI run writes its xctestrun with a python whose plistlib loads
- A walnut call's waiting notices go only to a terminal
- A fleet run's results come back through a Walnut restart
- A walnut call made while its host's daemon is replaced waits for the next one
- Every surface the user reads says the task's status in user-status words, never a phase name
- The CEO's and a VP's red is its threads, "0 threads" in grey, never its own Needs you
- The endpoint wait never continues over a Stop, a closed task, a stopped team or a message sent during its probe
- A turn that could not reach the model endpoint waits on its machine and continues by itself
- A session's own work after its turn is one list, and its drain is no turn end
- A host that does not answer is a 503 or 504, never a 500 card
- The companion's tunnel daemon is replaced by a newer build; extracted daemon harnesses name every free name they read
- A list drawn under a resting pointer holds still once its rows arrive
- Install moves an npm launcher aside so the native claude takes its place
- A fleet iOS run whose Mac replaced its daemon reads its result from the job's log
- A walnut call on a host waits out a server restart and a broken link, and runs once
- The terminal status pill shows words, never a raw status code
- The first launch waits for the server that owns the data dir, and nothing runs on in an ended login session
- Handlers act on the task list the page committed, never an interrupted render's
- A hidden Home chat's question marks no longer paint on the open page's title in WebKit
- A markdown table in a narrow pane keeps its words whole and scrolls sideways
- A scanned .dmg that will not detach is tried again, and then a warning, never a skip
- A compaction keeps the user's recent words, answered ones too, and task_history pages back
- A card's Decide line opens the Page at its choice; panel-count specs take turns
- Two Walnuts of different builds no longer swap a shared daemon back and forth
- The build clone reuses the checkout's built SQLite, so a deploy never downloads it again
- The question map's list grows to its longest title, so its rows show more
- Closing the split's left half in Safari keeps the typing focus, moving it to the composer that stays
- A compaction's summary or a hook's context starts no turn, so a question answered after a compaction keeps its answer
- A commit that adds a dependency installs its lockfile in the build clone
- A message's sender is its task's title, and a fork names its source once
- A daemon update waits for the host_exec runs on its host
- A fleet iOS run keeps its results when they cannot be fetched, and names its Xcode
- A letter note's answer read from its letter replaces the chat words an older Walnut kept
- A letter's thread holds only its own news, never a line naming another letter
- The Talk to CEO box is an AnswerBox with a kept draft and pictures
- The rehearsal's system PATH without Node is made again in the same dir on macOS 26
- One machine is one choice in every host picker
- A coding agent is installed only when the user asks
- The VP's command count resets only at a turn's end, and a long message has a free way out
- A Walnut notification's title attribute is its folded title
- A live install waits for one already running, and a server that cannot restart offers no Restart
- A drop between two rows lands on the row, never on the tier around them
- Every lifecycle wait has a deadline and a clear result
- A deploy's few seconds of failed recovery-status reads show no "Recovery status unavailable"
- A stop the host did not confirm is sent again instead of blocking the session for good
- Background checks on a Mac never read a keychain secret
- Launch parity no longer lists the outline's turn-titles route, which is gone
- The outline lists only what the user marked, never one row per message
- Found hosts read the server role, and the ssh sweep test waits for a yes
- A session's close never leaves the user's own items behind a clean Done
- The folder and project menus' pickers keep the row they were opened on
- A server restart's few seconds of failing host reads show no Reconnecting banner
- A deploy that changes the daemon keeps remote sessions connected
- The outline's turn-titles call is listed in the launch parity map
- A status section row renames from its title like every task row
- A task parked on its own build wears Working in its header and rows, never the hourglass
- Instruction notices are few and small, and a note in front of the user's words never hides them
- A session menu's Details opens the task even before Home's list has it
- No white scrollbar bar under code blocks in the Mac app
- A folded Needs you still shows its waiting approvals
- A closed overlay never takes Escape from the Ask drawer
- A machine found in ~/.ssh/config that joined is listed once
- The compiler hint names the host's own package manager
- The join waits for the network key while a new machine downloads walnut-net
- A new machine joins while the release cannot, with the preview build from npm
- The task kebab draws its three dots, so its ink sits on the header's line in every font
- The approval sheet stacks its buttons at accessibility text sizes, names Face ID or Touch ID by device, and the simulator signs with its software key
- A session writes its user_kind reason in the user's language
- Bring main's guard tests and two browser specs back to green
- One transfer for every reader of the same remote file at the same stat
- Mail receipts and thread titles in the user's language; a rewrite example is the line itself
- A path or a letter in agent text opens from every surface; proof stays where the user reads the result
- Take another change's unfinished link hunks back out of the task-page commit
- The Chat tab comes back to the chat you left
- A pipe whose reader went away never ends the daemon or the server
- Setup waits for the console without printing each refused try
- Walnut installs into Programs\walnut, and a replaced page load is no error
- The app installs with Bun from its own bun.lock
- A model catalog fetched before the settings read names the settings model too
- A waiting row's wait sentence is a third line under its title
- Every word Walnut writes onto a letter follows the user's language
- Default runs the user's settings model, never the CLI's own default
- A dev box found in ~/.ssh/config is dialled when Walnut runs a server there
- A read-only test server declares itself a probe so the daemon never hands it the real Walnut's calls
- A VP's task is titled "<project> VP", and open ones an older build named "<project> lead" are renamed
- Full screen is the pop-up sheet with margins again, not the whole window
- A transcript sweep the throttle turns away runs when its window ends
- A full pull that did not show an item never deletes its task
- A locate keeps its task shown wherever it lands or moves
- An open letter of a kind Walnut sends no more settles itself
- Other sessions' mail is never a person's word, and a progress-only turn end no longer settles requests
- One letter per question, triggers stop with their task, Walnut writes in the user's language, every turn is corrected
- A Windows PC joined over SSH keeps Walnut running after the SSH session ends
- End terminal says so when it could not confirm the terminal ended

## [0.6.25] - 2026-11-04

### Added

- Every view comes back as it was left, plugin pages included
- A Windows PC joins with one PowerShell line, and Walnut runs there in WSL
- Stop a whole project syncing, a batch at a time
- Send waits for the words still being spoken, then sends them once
- Send waits for the dictation in every composer with a mic
- One header and a side bar beside the chat; Changed, Files, Terminal and Board move into the kebab
- A tapped path opens from the host that has it, through GET /api/v1/files/locate
- The Task / Brief / Threads panel closes and comes back per node; the Threads tab shows a dot for news
- A clickable org, under-the-hood scenes and a small Walnut demo
- A minimal dark landing page with one download button
- Task providers lives under Tasks, a task plugin's page links to its rules, and the AI rule field fits its text
- Walnut-net 0.2.0 downloads are checked against pinned checksums
- Task providers cards: the plugin's tile and a one-line summary, hard rules as chips, a clear pass or fail line
- A turn-end ask names which of the user's kinds it is, or reads as a report to the lead
- The host network picks its relay, and a Mac with no companion takes machines in itself
- Import a Claude Code setup into pi, and name an ACP session's walnut calls
- A question reaches the user only when it is theirs, and Walnut checks the line
- The Threads view shows a thread only when it has something for the user; his reply sends it out at once
- Settings > Task providers: per-provider hard rules and an AI rule, pass or fail with a reason
- Walnut-net downloads are checked against pinned checksums
- The host network: a machine with no SSH joins with one link
- A focus block turns on Mac Do Not Disturb until it ends, quiet hides every rail badge, and Focus or Rest is the person's choice
- Local choice on create and Make local in the task menu for projects that sync
- Every doc comment shows in every view of the doc, the HTML preview included
- The task board's status sections: Watching on top, Waiting / snoozed by soonest wake
- A Threads card never echoes the user's own unanswered message back to him
- Google Docs style comments on a document, kept in a sidecar the AI replies and resolves in
- Private tasks stay local in projects that sync to an outside service
- A thread with nothing new for the user is pending and out of sight; one reply to two threads stays off both cards
- The session command is Ask Walnut, the hub is Tell Main
- Quote and Comment stay marked on the passage and wait above the composer; selection matches go with the selection
- Name the two chat commands by what answers: Quick Answer and Ask Claude Code
- A Threads card holds only its summary and what the user has not seen

### Fixed

- The service install asks a busy daemon again instead of giving up
- Step 2 of a join says why the login service did not install
- Stop dtach masters by their recorded pid, never by command-line pattern
- The last host network error that said this Mac says this machine
- The view-state scan judges a state by how it is set, not by its name
- Rewriting an unchanged kept view writes nothing, so two panels stop ping-ponging
- Each tab keeps its own view, and plugin drafts get walnut.ui.useDraft
- The Windows join checks the Ubuntu download without Get-FileHash
- Rehearsals pick their server port below the OS's ephemeral range
- The Windows join job builds its daemon, and net errors name this machine
- A session whose Walnut is on another machine runs that Walnut's walnut
- Stop processes by the pid that was recorded, never by name, pattern or port
- A build as root no longer reads Bun's /$bunfs/root/ paths as its own
- A doc comment's hover card follows pointer events, not mousemove
- The Windows join job builds its Linux file outside /root
- The Windows join job checks out the tree with LF endings
- The iOS locate route asks the server role, not CLOUD_MODE
- The companion applies security updates from the latest release daily and reboots when one needs it
- Full screen fills the page area edge to edge, not a bigger pop-up
- A highlight taken away repaints its words in WebKit, so a given-up comment leaves no paint
- A machine that joins keeps another Walnut's walnut command
- A daemon whose /tmp files were swept is found and handed over
- A person's own NEED_ACTION reads Needs you; browser specs follow the real-ask rule
- A new Mac finishes the join, and an older Walnut there is left alone
- A test run's request never starts a focus block, quiets the user or touches the Mac
- A doc comment opens in place, under its words, and the side column is gone
- Full screen is one state of the tab, so leaving it anywhere leaves it everywhere
- Only a test run's window takes its toggle's answer, and it rereads its view on a published change
- A test run's Quiet toggle stays in its own copy, so it never silences the user
- SentBy "person" holds only for text a person typed; every other line is framed at the send
- Only a real ask reaches Needs you, and every agent task read carries the live status
- A task under a new project name makes a Local project
- A machine that joins shows Connected at once, and connects by itself
- Ask for the reply language in the user's own language
- A host's name no longer starts or stops its Walnut server; a guard keeps every toggle label to its own words
- A live turn's fold keeps the saved fold's form, so nothing in it moves when the turn is saved
- A returned call last in the stream gives way to its saved twin, so a mid-turn save never shows it twice
- Pi's ACP adapter runs on the Node that runs pi, not on a second boot of the walnut file
- A clicked path missing on the session's host opens from the host that has it
- A task provider's name no longer flips its sync check; only the switch does
- Search keys follow the hit by path, wait out IME and the first answer, and every close drops a late answer
- The sidebar search starts at the top, a click previews a hit and keeps the search, a double click opens and closes it
- A message written during the turn-end status question waits for it instead of killing the worker
- A pi session starts without a version probe and reports its status at the turn end
- No script picks a simulator for its user; one helper resolves it
- A task kept out of a service asks the user nothing; Main hears one line a day
- A refresh restates only the Needs you items that changed since the node last told the user
- What the reader opened stays open across every handover, and a subagent's reader is one timeline
- The AI rule field is seven lines tall, so Walnut's default rule shows whole
- A Question stack push or pop stays under 50 ms of main thread (C38)
- A host whose daemon is the compiled walnut file runs ACP engines again
- A project move never sends a task to a new service
- A bulk result with failures keeps its Retry and Undo working for as long as its line shows, and the specs press a group tool through one hover-and-click
- On a slow phone a drawer opened before the page is drawn stays open, and its Ask Walnut goes home
- A history read asked after a turn boundary never joins a read started before it, and an opened notice stays open when its persisted row lands
- A streamed reply's own elements become its saved row, so a script block never reloads
- A settled reply keeps its cards and islands in the web views that drew them
- The no-end-time warning names only today's shortcut
- One painter for the selected-word echo, which ends when the user leaves the selection
- Do Not Disturb always ends with the block, and a test copy never touches the Mac
- A repository no host can clone moves from its bundle, and a shell edit counts as the session's change
- The host network survives bad configs, version bumps and a cut-short Remove
- A service only the user reads is never checked; kept tasks share one letter
- The tree snapshot never trusts a folder changed in the clock step its scan began in, so a note added right after a scan shows on a coarse clock
- The column follows a turn's last text when it lands in the commit that ends the turn
- A reply looks the same while it streams and after its persisted row replaces it
- Every notes search result leads with its file name and folder, and a file name's words find it
- The private tasks fields pass their ratchets: rows redraw on a sync hold, the draft's Sync chip maps to task_create local, the words stay on the Mac, and the skill is regenerated
- The Inbox shows only the inbox; the per-project strip is gone
- A message whose reply was not found, sent before that reply covered a later one, joins its exchange
- A pending thread is never called back by the tidy reminder; quiet threads are asked once and last
- A Threads card leaves out messages older than its last answer, and a click on a link in an answer stays a link

## [0.6.24] - 2026-11-03

### Added

- Import per-day token sums from a provider bill for the days before Walnut kept usage
- Import per-day token sums from a provider bill for the days before Walnut kept usage
- A task on a host the user registered uses the other hosts without a letter
- A picture reaches the model in the message, not as a path to Read
- Every page keeps the view it was left on
- Every new Claude Code session gets the Walnut tools, served by its own host daemon
- Threads read as conversations, and each node keeps them clean itself
- Comment beside Quote in the selection pill, and quotes stack in the composer until one send
- A picked task, note or file is drawn as a pill in the input bar, not as raw @[text]
- Styles and e2e scaffolding for the task-pill overlay (early draft)
- Draw @ task references as pills over the textarea (early draft)
- No chat shows a message hint; the raw view still does
- A compact brief_read for refreshes
- Session mode is a normal Claude Code session in Walnut
- Every hint says whose words it is, Walnut's built-in or the user's own
- A VP and Main follow the tasks that report to them the way a leader follows its workers
- ACP engines list Walnut's core tools, with tool_help and tool_call for the rest
- The tasks a reply is about, as live pills under Main's and a lead's replies
- Costs by week and month, by token type and kind of work, kept after transcripts go
- Switch the music during a block, and preview each choice first
- The model picker no longer has a custom model ID box
- The speed readout shows each subagent's model as its own row
- The Threads follow-up is an AnswerBox, and a reply names the task it made
- One answer box, cards for every Needs you, and the tasks a reply is about
- Pin tasks to an Org node, and a resizable Task rail
- Walnut AI with tools, and follow-ups in the Raycast chat
- A host offers MCP servers to other hosts only, and a tool's images land in the calling task's directory
- A task calls another host's MCP servers and web services, under the grant host_exec uses
- Threads view of the user's own requests to Main and the leads
- The overview charts each host's last 12 hours, and shows disk as a ring
- Message a found task, search notes and send a copied screenshot from Raycast
- A finished task's directory sheds its clean clones and build output after a day
- Pick the block's length and music at Start, Spotify included
- Pick the block's length and music at Start, Spotify included
- The Remote Hosts overview becomes a fleet dashboard with a diagram
- The wait is a header chip, fullscreen keeps side margins, and the folded question bar is a slim band
- Reach Walnut from a key anywhere on the Mac: Spotlight, Raycast and Alfred
- A task's status words are asked at its turn end, and status moves go up one level
- Run a command on another host under the user's grant, and secrets the Mac copies to the hosts the user picks
- A host's daemon starts again after a reboot, with no root
- Off until you press Start; a run is one block and its break, then it asks once
- The Brief is a document its node keeps current, and org nodes never read Needs you

### Fixed

- A person's own message carries the reply language, and his turn is corrected at its first wrong-language line
- A session process that exits with an error makes one card, not a second from its log line
- The sidebar holds the row being read when the smart group lands above it, in WebKit too
- The unsubscribe checklist hears Escape in WebKit; clipboard checks run in both engines
- The grouped inbox says an account stopped syncing, and a cold open reads each page once
- The add-account dialog never takes the caret back from a field being typed in
- A CLI that exited but is not reaped yet no longer holds its session
- A completed task's worker is stopped again after its turn-end summary
- Completing a task stops its ACP worker, and a long ACP turn is not cleared as stuck
- The keyword ask shows its answer: a script sits between the Script Filter and the Conditional
- Drop two stale routing tests a mis-staged commit brought back; name the import label through the host-label hook
- A test run's drafts stay in its own copy, and a cleared box reaches the server at once
- The JS twin sets its picture folders beside DAEMON_DIR, not in the send section
- The Comment box is an AnswerBox whose words are kept as a draft, and the pill memo keys on the query span's numbers
- The Walnut MCP mount asks isCompanion(), not raw CLOUD_MODE
- Answer only on the leader, read through role()
- A reload opens straight on the kept node and view, with no Task flash first
- The companion's Caddy admin API is root and caddy only, and Walnut listens on loopback
- The cloud companion gets its own hard-stop switch in Tasks using other hosts
- The mic no longer stalls mid-speech in the Mac app: echo cancellation is off for dictation
- A thread's older messages read their answers from the node's live session
- Fold checkpoint format 5, for the fold that reads the rotation's carry line
- Host bounds use plain aliases, not double-quoted ones the macOS SQLite refuses
- The wait chip reads the park through one helper, listed in the task-state ratchet
- A session on an already titled task is named after the task
- Task_list with a scope and no calling task follows the filters given
- A status question is answered in text, never with tools
- A write made as the page hides or leaves is sent with keepalive, at once
- An ACP engine's persona carries the skills index in a short form
- The Focus music screen keeps an action's answer until the block moves on
- A hand-back with no report asks in the words its last turn ended with
- Needs Action holds only live session asks, never letters
- A cron replay whose watcher starts behind the new process reads nothing, not a cut stream
- Review fixes for the wait-on-user and lead-ask commits
- An ask a worker addresses to its lead reads Waiting on its lead, not Needs you
- A wait on the user reads Needs you, a wait on a lead or task reads Waiting on it
- A trigger parks its task only with wait:true, and a turn that answered the user reports needs-you
- A data home with no git repo is unpaired, not a failed bridge push
- A model the local server lacks falls back to the main model
- An unknown argument key names its usual other name or the keys the op takes
- Regenerate the walnut skill's ops table, org_pin in registry order
- Threads card keeps a CJK title readable and reads the state names from the shared map
- Host_mcp_list and host_exec_stop wait for their route's answer, not the 10 s default
- A few seconds of stalled audio no longer says the mic is dead
- A not-started Board card has Start, and a narrowed Board closes its chat
- A folded host row is one line again, and the card holds still
- A wait a worker told its lead itself is not news in the lead's team note
- A stream file rotates while its session has a loop armed, carrying the loop
- A task whose status the server derives just after a park leaves Working
- A compiled Mac sets up a host's boot start from the walnut file in its daemon slot
- A word typed short anywhere in the query finds the title that names it in full
- A short word in a binary counts only where the bytes around it read as words
- A turn that answered the user never parks its task from its report
- The Spotlight task picker lists open tasks, and intents keep a path's query
- A machine stop in a lead's team note waits for the hour like the rest
- The pattern-kill guard passes the signal-call ratchet
- Needs you has its own heading, and every section heading wears its mark
- The host_exec redaction test builds its key armour from parts, and the scan allowlists it
- Keep only the build in use and the one before it in the host file cache
- A CLI's command line carries file paths, and a kill by name pattern is refused
- Host_exec runs under the session shell rule, not a bare $SHELL
- The iOS UI leg leaves the classes that drive the home screen to the Mac
- The notes in front of a person's message join the fold before it
- Home task sections are each task's user status, and a Waiting row says why

## [0.6.23] - 2026-11-02

### Added

- One cost chart with a Break down by switch, every breakdown per day
- The @ picker searches every source in All, and each reference tells the model what it is
- One link to every host; features ask link(host) instead of building an SSH target
- Every host says what it can do, and a task asks for a host by it
- A task named beside its written title reads its name once
- A task named beside its written title reads its name once
- While the user is away from Main's or a lead's chat, what needs him goes to his inbox in one thread; a report on request
- The Task rail beside the chat, every ask answered in its row
- Every hint reads in plain words, visible by default, never raw on any screen
- Ask here cards show the whole thread with their own scroll, and a vertical bar folds the pane
- A fleet overview of every host, for the user and for agents
- Every task a chat names reads as its name and opens the task
- Every task a chat names reads as its name, with its live status
- A named host never takes another machine's folder; a move clears what it carried from a shared checkout; placement weights
- Plugin jobs run under the daemon of the machine the user picks
- Keep Home and Org layout on disk, lock Org side panels, never reopen an overlay on load
- A Needs you ask comes in a one-click shape: yes or no, a choice, or text
- Each task writes what it waits on next; its lead, VP, Main or a person may change it
- @ sources: plugin-declared picker sources with tabs, Notes and Mail built in, source refs as reference cards
- One place decides a task's user state; snooze is first class; one set of names
- The home task panel opens Flat, its status sections in two-line rows
- Move a task to another host in one step, and place first starts by load
- The Brief is the AI's letter alone, in three sections; the Task view holds the asks
- A session whose working folder is gone continues in its task's directory

### Fixed

- Every take marker names the rows its line carries, and the fold spec reports its takes
- A fold line counts its messages and names no one
- The replica config copy names the capability tags, and an unknown capability reads by name
- A binary matrix row whose artifact download fails downloads once more
- Three regressions the browser and unit suites caught
- The continue-in-new-folder session action is mapped in the launch parity table
- A reply to the user in the wrong language is named on the next message, and every line he saw is judged
- A lead's team note comes at most hourly and carries no worker progress
- Fleet host cards sit in their Settings group as rows do, not as a card inside a card
- A newer push cancels only a pull request's run, so main gets a finished CI verdict again
- The fleet view asks server-role who it is, and its twin test keeps the exec guard on PATH
- The iOS job skips only the timed methods of TasksDerivedPerfTests
- History cache sees a transcript that grew under the same mtime
- The iOS job leaves wall-clock perf gates and fixture-server UI classes to the Mac
- The @ picker draws its row icons with the app's icons, not emoji
- The iOS job logs its failed tests instead of uploading its result bundle
- Opening a question's card moves the timeline once, and a grown card reveals itself after its glide
- The PDF page count shows the page a link jumped to
- A task row click hands on the task as it is now
- A turn that folds never moves a reader scrolled up into it
- Buffered reply text lands before the next event, in its own turn
- A page of older turns re-renders only its new rows
- A test run's preference writes stay in its own copy, never the user's files
- The tail window keeps raw bytes, a budget, and only for the sweep; a missing transcript is looked for once a minute
- The tail window of a big transcript is kept and grown by what was appended
- An opened send lists every task it reached, each a link to the task
- A transcript is stat-ed where it is, so a symlinked cwd no longer re-reads the whole file each minute
- A step made while the link is down shows on its return, and only an install keeps going without it
- The host's read copy goes gzipped, a tenth of the bytes on the shared SSH link
- A host server upgrade reads as the upload it is, and sends its build a few chunks at a time
- Home never draws nothing: with nothing else open, the task panel shows
- Tools call refuses a word after its arguments instead of dropping it
- GET /hosts/load is answered again: the move router mounts before the fleet view's /hosts/:host
- Fleet cards say phases in words, count short spans in minutes, and give reboot advice that works
- A send the server named never hides in "Ran a command" on the phone, and each name on a fold line keeps its own word
- The home panel's status sections read the shared user status, snooze included
- The jobs status read answers 200 where a plugin has no jobs
- A connected phone previews an HTML file whole, frames included
- A call still running folds with the steps before it, and the phone reads a send's tasks from the transcript
- Published installs patch codex-acp too; a restore load that does not answer fails the start
- A Codex session survives a Stop and a failed reload, and a fast send is never sent twice
- A sent message sits where Claude Code took it, on every chat surface
- The chat under the Task or Brief panel starts below its own header
- A move never removes what the target held, holds messages instead of waiting, and shows a refusal
- A snoozed ask reads its task's own start date; a sub-item that changes section is its own item
- A send delivered on its target's own host names its task, and a title never reads as the line's separator
- Refuse a walnut call the shell would cut a "$" amount from
- One fold rule: a failed call and the runtime's lines fold with the steps around them
- A read whose link dropped under it goes to the Mac once more
- A handed-on answer goes straight to the original asker; the reply language rides every org turn
- An instruction change is never longer than its block, and lines past USER.md's budget are never told as removed
- A trigger on the user's own ask never reads as an outside watch
- A task parks as Waiting only for a wait outside Walnut and the user
- The session menu gets back the rows its regroup dropped
- The real-CLI startup failure check runs in the live tier
- A host's SSH master says why it ended
- The quick tier is green on a busy Mac again, each cause fixed as a class
- The Mac app's DMG is sized with room and its create is retried

## [0.6.22] - 2026-11-01

### Added

- The lines the CLI put into a conversation show on the phone, one closed row each
- An html-app block draws its layout while it streams and becomes the running block in place
- An engine switch stays on the task's host, which runs ACP engines itself
- An html-app block shows its layout while it streams, runs its script only once complete
- What Walnut added to a message is hidden by default, shown from the bubble's long press
- Home task panel status sections, Watch, per-project counts and an Inbox project strip, with three layouts on trial
- Switch a task's engine inside the task, and resume the earlier session on the way back
- What Walnut added to a message is hidden by default, one click away, and each hint has its switch
- Plugins first in two groups, built-in apps last with their own switch
- A leak scan hit stops the release before npm and the GitHub Release

### Fixed

- No job runs on the retired macos-14 image; the port hold releases after the lane stops
- A finished reply waits for its question however slow history is
- A reply never shows without its question while a session opens
- The server holds its port before its daemon starts, so the daemon never takes it
- Main is green again: a request on its way is never settled, the new twin test runs on Node
- Drop the second copy of claudeCodeNotNeeded in local-daemon.ts
- Instruction notices send only what changed, and one session gets one notice once
- Test connection works for Ollama, no Claude Code warnings or seeded Claude defaults on a local setup
- A resumed CLI that fails at startup reads as exit 1 with its own message
- A fork's compaction no longer marks rules, place and hints told to the main conversation
- Two quick-tier tests red on macOS read what bun and SQLite actually do
- News reaches the user once: a lead that passed a result to Main says one line
- A session is titled from the person's words, never from the blocks Walnut put around them
- The send-boot-wait twins test gives its daemons a guarded PATH
- A start still spawning past the response budget says starting
- The AI title replaces a session title the launch made from the first message
- Background model calls wait for a busy local model server, and a timeout is named as one
- An ACP turn's result carries its answer; a worker leaves with its adapter; a loaded session follows the engine default model
- A data home inside another git repository gets a repository of its own
- The browser suite is green on a clean checkout, and three product errors it hid are fixed
- A second user on one machine gets their own runtime dir instead of a crash at start
- Test connection works for Ollama, no Claude Code warnings or seeded Claude defaults on a local setup
- The send-boot-wait twins test runs its JS twin on Node with the others
- Test connection works for Ollama, no Claude Code warnings or seeded Claude defaults on a local setup
- A remote host gets the real ACP worker, never the compiled file's placeholder
- A single tier keeps its rows when a status section under it opens
- A host chip click hands focus back to the search box, so typing and Escape still work in WebKit
- Status sections stay on when the Status pick adds Waiting or Complete to Open, and older completed tasks stay reachable under a chip
- The staged plugin source carries package.json and packages/
- A CLI still booting is not reaped for reading its first line late
- A second user on one machine gets their own runtime dir instead of a crash at start
- The quick and e2e reds the last bulk push left, and a draft scan that a comment blinded
- External plugins bundle against the deployed commit's own source
- Host chips wrap instead of scrolling so every chip takes a click; the picker picks folder and host only
- An open question over its review row never scrolls the timeline
- A worker lands in its lead's project unless the user named another
- Answered requests, overdue hand-ons, wake sources, re-checks, and the bug-fix rule
- A Mac that slept is not five minutes into an outage; agents' refused offline writes stop lettering the user
- An open question over its review row is most of the box tall
- Ask here review cards are one row until opened, open readable, and go full screen in place
- A status note's card reads "Status changed"
- Rendered bodies keep their DOM across re-renders; the Org chat stops flashing
- A person's words behind a status note keep their bubble, on the web and iOS
- One report per result, settled decision letters, reply language for leads, quoted approval
- A reconnect to the same daemon sends what it lacks, after the link's first seconds
- A session whose result saw its CLI gone stays stopped; two flaky tests made deterministic
- A publish that fails outside Walnut is tried again before the release stops

## [0.6.21] - 2026-10-31

### Added

- Run Walnut on your own models: with Ollama (or LM Studio/vLLM) as the AI provider and
  OpenCode, Goose, Codex or a custom ACP agent as the engine, nothing asks for Claude Code;
  watchers and AI task search run on your model, and every engine gets Walnut's session
  instructions ([Getting Started](GETTING_STARTED.md#path-d-models-on-your-own-machine-ollama-lm-studio-vllm)).

### Changed

- Walnut installs as one compiled file with everything inside, for macOS and for Linux with
  glibc or musl (Alpine, with `apk add libstdc++ libgcc`), on arm64 and x64. The one-line `install.sh`, Homebrew and the Mac app
  install it with nothing else on the machine, not even Node. `npm install -g open-walnut`
  installs a small launcher and only the package built for your machine
  (`@open-walnut/<target>`), with nothing to build. install.sh keeps each version in
  `~/.local/share/open-walnut/versions/` and switches with one link, so the version before stays
  for a rollback ([Getting Started](GETTING_STARTED.md#updating-and-rolling-back)), and
  `walnut web` and `walnut update` install new versions the same way. A new version that exits
  before it serves is gone back from on its own and skipped until a newer release. Homebrew installs update
  with `brew upgrade open-walnut`. An install from the self-contained Node archive keeps updating
  itself onto the new packages, and the archives are published for two more releases.
- Walnut runs on one runtime, bun, from a checkout to production. The server, its build, the
  tests and the dev scripts all run on bun; Node stays only under the Playwright test runner. To
  work on Walnut you install git and bun 1.4.4 or newer, then `bun install` and `bun run start`:
  nothing is compiled on install, and no Node is needed.
  Repo commands are `bun run <script>` (`bun run dev:ephemeral`, `bun run test:quick`,
  `bun run build:binary` for this machine's compiled file).
- A plugin's database binds a whole JS number as an `INTEGER` now (it was a `REAL`), and so
  does the test fake in `@open-walnut/plugin-api/testing`. Values compare and store the same in
  `INTEGER`, `REAL` and untyped columns; a `TEXT` column keeps `'3'` where an older Walnut wrote
  `'3.0'`, and `? / 2` divides as integers. Plugins that keep ids as text should bind strings
  ([Plugin development](docs/reference/plugin-development.md)).
- Big optional parts are components, downloaded the first time a feature needs them: search by
  meaning (`embedding`), image resizing (`images`) and, on macOS, audio capture. Tasks, sessions,
  the board, notes, keyword search and the tunnel all work from the file alone.
- A host server is the same compiled file: the Mac sends the file of its own build to the host
  over the session daemon's SSH path, so the host needs no Node, npm or compiler.
- `npm install -g open-walnut` keeps working and keeps updating through npm. What it installs is
  a small launcher plus the one package built for your machine, which holds the compiled file;
  the launcher needs any Node 18 or newer, and Walnut itself does not run on it.
- The deploy (`scripts/deploy-committed.sh`, `bun run dev:prod`) serves only the compiled file.
  `WALNUT_DEVPROD_RUNTIME=node` is gone: a build that fails after the switch rolls back to the
  last good file, and a deploy with no file to roll back to says so before it stops the old server.
- The Mac app's "Set Up Now" for a folder installs the self-contained Walnut with its data in that
  folder, the same way `install.sh` does, instead of cloning and building with npm. A setup an
  older version of the app built that way moves to the self-contained Walnut on its next launch
  and keeps its data. A source checkout picked in the app runs on bun.
- The setup and restore skills install Walnut with `install.sh`, and the README installs Claude
  Code with its own installer (`curl -fsSL https://claude.ai/install.sh | bash`), so no step a user
  takes needs npm.
- The setup wizard deploys the AWS companion from any install, the compiled file included: the
  file carries the CDK app and installs its dependencies with its own bun. The CDK itself still
  runs on Node, so that one step needs Node and npm on the machine.
- The cloud companion runs the compiled file too. The Mac sends its companion the same file its
  host servers run, built for the box, with a small `dist/cli.js` that starts it, so a box of
  any age takes it with the update path it already has: a box set up before keeps its service and
  its launcher, on node, and moves to the file at the Mac's next update, with nothing to do on the
  box. A Mac that runs the compiled file updates its companion like any other Mac.
  `scripts/cloud/setup.sh` builds a new box's base tree with bun, and its service starts
  `bun dist/cli.js web`; Node stays on the box only for agent CLIs installed from npm. A box whose
  service moves from node to bun skips a build it got on node and runs its base tree until the Mac
  sends the file.

## [0.6.20] - 2026-10-30

### Added

- Run Walnut on your own models: with Ollama (or LM Studio/vLLM) as the AI provider and
  OpenCode, Goose, Codex or a custom ACP agent as the engine, nothing asks for Claude Code;
  watchers and AI task search run on your model, and every engine gets Walnut's session
  instructions ([Getting Started](GETTING_STARTED.md#path-d-models-on-your-own-machine-ollama-lm-studio-vllm)).

### Changed

- Walnut installs as one compiled file with everything inside, for macOS and for Linux with
  glibc or musl (Alpine, with `apk add libstdc++ libgcc`), on arm64 and x64. The one-line `install.sh`, Homebrew and the Mac app
  install it with nothing else on the machine, not even Node. `npm install -g open-walnut`
  installs a small launcher and only the package built for your machine
  (`@open-walnut/<target>`), with nothing to build. install.sh keeps each version in
  `~/.local/share/open-walnut/versions/` and switches with one link, so the version before stays
  for a rollback ([Getting Started](GETTING_STARTED.md#updating-and-rolling-back)), and
  `walnut web` and `walnut update` install new versions the same way. A new version that exits
  before it serves is gone back from on its own and skipped until a newer release. Homebrew installs update
  with `brew upgrade open-walnut`. An install from the self-contained Node archive keeps updating
  itself onto the new packages, and the archives are published for two more releases.
- Walnut runs on one runtime, bun, from a checkout to production. The server, its build, the
  tests and the dev scripts all run on bun; Node stays only under the Playwright test runner. To
  work on Walnut you install git and bun 1.4.4 or newer, then `bun install` and `bun run start`:
  nothing is compiled on install, and no Node is needed.
  Repo commands are `bun run <script>` (`bun run dev:ephemeral`, `bun run test:quick`,
  `bun run build:binary` for this machine's compiled file).
- A plugin's database binds a whole JS number as an `INTEGER` now (it was a `REAL`), and so
  does the test fake in `@open-walnut/plugin-api/testing`. Values compare and store the same in
  `INTEGER`, `REAL` and untyped columns; a `TEXT` column keeps `'3'` where an older Walnut wrote
  `'3.0'`, and `? / 2` divides as integers. Plugins that keep ids as text should bind strings
  ([Plugin development](docs/reference/plugin-development.md)).
- Big optional parts are components, downloaded the first time a feature needs them: search by
  meaning (`embedding`), image resizing (`images`) and, on macOS, audio capture. Tasks, sessions,
  the board, notes, keyword search and the tunnel all work from the file alone.
- A host server is the same compiled file: the Mac sends the file of its own build to the host
  over the session daemon's SSH path, so the host needs no Node, npm or compiler.
- `npm install -g open-walnut` keeps working and keeps updating through npm. What it installs is
  a small launcher plus the one package built for your machine, which holds the compiled file;
  the launcher needs any Node 18 or newer, and Walnut itself does not run on it.
- The deploy (`scripts/deploy-committed.sh`, `bun run dev:prod`) serves only the compiled file.
  `WALNUT_DEVPROD_RUNTIME=node` is gone: a build that fails after the switch rolls back to the
  last good file, and a deploy with no file to roll back to says so before it stops the old server.
- The Mac app's "Set Up Now" for a folder installs the self-contained Walnut with its data in that
  folder, the same way `install.sh` does, instead of cloning and building with npm. A setup an
  older version of the app built that way moves to the self-contained Walnut on its next launch
  and keeps its data. A source checkout picked in the app runs on bun.
- The setup and restore skills install Walnut with `install.sh`, and the README installs Claude
  Code with its own installer (`curl -fsSL https://claude.ai/install.sh | bash`), so no step a user
  takes needs npm.
- The setup wizard deploys the AWS companion from any install, the compiled file included: the
  file carries the CDK app and installs its dependencies with its own bun. The CDK itself still
  runs on Node, so that one step needs Node and npm on the machine.
- The cloud companion runs the compiled file too. The Mac sends its companion the same file its
  host servers run, built for the box, with a small `dist/cli.js` that starts it, so a box of
  any age takes it with the update path it already has: a box set up before keeps its service and
  its launcher, on node, and moves to the file at the Mac's next update, with nothing to do on the
  box. A Mac that runs the compiled file updates its companion like any other Mac.
  `scripts/cloud/setup.sh` builds a new box's base tree with bun, and its service starts
  `bun dist/cli.js web`; Node stays on the box only for agent CLIs installed from npm. A box whose
  service moves from node to bun skips a build it got on node and runs its base tree until the Mac
  sends the file.

## [0.6.19] - 2026-10-27

### Added

- The live turn's received message and its tools are one fold row
- Every task gets a durable working directory; git work in temp dirs is refused
- Ask here opens Conversation Mode, questions fold to one line, the card has a mic
- Received messages always fold; the ack line only for agent messages
- Synced and scratch file areas beside plugin-data
- Session budgets on the per-request cost line
- Now on the Tasks board inherits a parent's start date, like the web
- An Org page of Main and the project leads, like a chat app's channels
- Dictation keeps working when the Mac is asleep or off
- A turn shows its answer; a turn that needed nothing is hidden
- The primary keeps a standing link to its own daemon, with no session needed
- Main and leads decide new task vs continue by deliverable
- Tasks board hides waiting tasks by default, like the web
- Chat on a lead is a plain chat with it, and the Tasks page hides the org
- One update notice for app restarts and web reloads
- One team charter in every role's default prompt
- Audiograms, heartbeat series and workout routes reach the Mac
- App state, so the AI beside an App sees what it shows
- Task rows keep to two lines, one size of pill, "+N" inside the tag
- Link tags live in the session header, and its pills share one size
- Database batch, a real fake database, and fixes from building an App
- A host starts a claude-code routine's run while the Mac is away
- A routine runs where its work runs
- A host's daemon keeps a routine's clock (clock-routine-v1)
- Eval-tuned instruction, and every turn and compaction carries it
- One pill style, and a link pill names its target on hover
- Pick the new session's model, effort and permissions
- A config.yaml edited outside Walnut takes effect like a save
- Archive from the question map; Conversation Mode folds questions
- A question card opens expanded when its answer has a table or diagram
- The companion keeps the same switches as a host
- What a replica does not keep goes to the Mac
- Quote a passage into the composer, keep painted boxes readable
- Show what a session's usage would cost on other models
- Confirm and execute each email action independently
- The tunnel runs on an always-on host by default
- The same copy defaults for every replica
- Every host keeps the companion's copy, pictures included
- A session's letter is saved on its host while the Mac is away
- A link pill shows its kind alone unless an id tells it apart
- Git sync stops writing the companion's data dir
- Show each model's cost as a table of tokens, unit price and cost
- Only the links a person comes back to become link tags
- Name the row "Transfer harness/host…"
- Chats on the companion stop depending on git sync
- Notes, memory and skills on the companion read the Mac's copies, never its git-written disk
- The Mac owns the cards, routines and prefs the box wrote
- The box's away reads take the Mac's copy or need the Mac
- Pictures pasted on the companion go to the Mac through its journal
- Note moves on the companion go into its journal; tag renames are note saves
- The companion's memory and skill reads take the Mac's copy; memory saves go into its journal
- "Transfer…" in the composer "+" menu, under Engine settings
- Walnut learns each host itself; a transfer message stays simple
- A file link says what the file is, in one or two words
- The companion's session readers read its sessions copy, and the Mac stops pushing it the session list
- A chat turn the companion answers while the Mac is away is a journal record
- The companion keeps the Mac's conversations and reads its chat from them
- Link pills lead with their kind, fold into a list, and open files
- Grouped inbox as two sections, every group open with all its mail
- The box operator can correct what a paired device is recorded as
- The companion keeps the Mac's sessions copy and lists sessions from it
- The companion's notes read the Mac's copy; its note saves go into its journal
- The companion keeps the Mac's notes, memory and skills copy
- A task created on the companion while the Mac is away goes into its journal
- The companion's inbox reads the Mac's copy; away flag changes go into its journal
- Away session changes go into the companion's journal too
- Away task writes go into the companion's journal, drained by the Mac
- Boards and the settings view from the Mac's copy; copies go again after an update
- Move a task to another engine or host; one session per task
- Plugins offer ready-made triggers, armed from the composer
- A main agent above the work, project leads, and an org chart
- Tag a session's task with the links it is about

### Fixed

- 26 tests the last bulk push left red, and four gaps they found
- A detached session still signs its messages with its task; the map button shows its ring after an Esc in WebKit
- Retry the source deploy over a fresh ssh before the 103 MB binary
- A task that lost its join key is joined by its ext id, not re-created
- A message still in the CLI's queue is unsettled, so it never shows twice
- Type the relayed daemon reply
- Answer the update poll from the last daemon reply
- Only a live session-server link turns a fork into a replay
- Embed only what changed, smaller embed worker, no blocking scans on the server loop
- The main agent stays active, delegates, and keeps a tracking note
- An error card is one cause, shown once, cleared by its own recovery
- A fork confirms its own start, and a copied conversation goes through a private stage
- A line handed back by a process end reaches the next process
- Job writes land in call order, restart tests start from disk, secret temps never sync
- The restart helper no longer counts transparent windows
- Restart in the update notice restarts unless something would really be lost
- A routing notice line the CLI reports taking counts as told
- The routing notice reaches an older Main or lead once, whichever path delivers
- Rank folder search by usage, not by the chat's cwd
- An npm install can deploy the AWS companion
- A person's words keep their bubble behind Walnut's notices; finished steps and no-action answers fold
- Automated messages wait behind a pending permission card, and the first mid-turn line is tracked
- Main hears count moves at most every half hour, and what newly needs the user at once
- A refused-create card retires after a restart once the task reaches the tracker
- Recordings do not outlive a delete made by an older build
- A read refused at once is never unhandled, and the exit record never throws
- Give each new child notice its own delivery identity
- A relayed read of a host that cannot be reached is not a relay fault, and a crash records what killed it
- The one-session-per-task triggers live on the connection, not the file
- The Mac never runs a slot its host started, and the card says the host starts it
- A cron in another zone says which zone its hours are in
- A task's badge lists its clock routines wherever the clock is
- Every run a host made reaches the server once
- A session on the CLI's default model starts the new one on Auto
- A session start reaches its host's copy at once
- Leave room for the suffix ssh adds while it binds a control socket
- Close the gaps a review found in what a replica keeps
- Deliver Tree Mode messages while a turn runs
- Diagrams are SVG, and compaction re-sends the full instruction
- Wrap crowded row metadata instead of squeezing titles
- A host's needs-the-server answer names the letter it can save
- Support Command-W and close after discard confirmation
- Keep sessions fully interactive in separate windows
- The companion's new needs-the-Mac reasons have their words
- Activate installed app updates with a confirmed restart
- The v1 attachment and folder deletes reach their routes
- Keep daemon launches stable and make system errors repairable
- Keep pop-out views in native app windows
- A direct host-to-host copy that worked counts as one
- Preserve plugin-local tags through remote pulls
- A named directory is where the workspace goes
- Keep transfer files where the daemon may copy them
- Make PDF previews fill the pane and support trackpad zoom
- A copy or journal step whose connection broke goes again
- Name internal hosts by their label; keep a note being typed

||||||| parent of 17b9c6050 (docs: install, update and release the compiled file)
## [0.6.18] - 2026-10-24

### Fixed

- The bun twin resets a ws:// bridge it gives up on under Bun 1.4.4
- A notarization poll that never reached Apple waits again

## [0.6.17] - 2026-10-23

### Added

- The companion keeps copies of requests, routines, favorites and personas

### Fixed

- A queued write waits out another process's journal lock instead of failing

## [0.6.16] - 2026-10-22

### Added

- The Mac keeps its cloud companion on the Mac's own build
- Transcribe a voice take while it is still being recorded
- Every server runs Qwen3-ASR locally and installs it by itself
- Show what a session cost, priced per request

### Fixed

- A delivery waits for a mid-turn write still out, so lines keep their order
- Send a dropped upload chunk again at once, in 1 MB chunks
- Scroll a tall permission card instead of cutting it off
- Look at an older companion again after ten minutes, not an hour
- Keep remote delivery working when the primary is offline
- Hash the session cost core into the daemon build and explain the new config maps

## [0.6.15] - 2026-10-21

### Added

- The replica is the default host server (D13)
- Notes, a new ask and the replica's logs while the Mac is away
- The console keeps writing tasks and sessions while the Mac is away
- The companion forwards through the stream link and boots by policy
- Replica servers keep copies of routines, conversations, config and prefs
- The console stays readable while the Mac is away
- Replica servers hold copies of sessions, requests, boards and inbox
- A replica answers host reads from its own copy
- The Mac drains journal v2 and keeps every away edit it can prove
- Offline journal v2 that survives daemon upgrades
- A compaction never leaves a session with its old place
- Every replica server holds an exact copy of the tasks

### Fixed

- A lock release writes over its token instead of cutting the file to zero
- The reconciler makes its dir on the first save, not at import
- The device token rides a subprotocol, not the URL
- The task copy's confirm, host restarts and older copies
- An away ask is adopted only from its own host, and survives a daemon death mid-start
- A rename or a complete is not undone by a list read that crossed it
- A link dialled again after a disconnect notices its next loss
- Away writes are checked, logged and deduped the way the Mac does them
- The console's task writes go to the Mac while it answers, and a live op holds its base
- Copies of routines, conversations, config and prefs hold when the Mac's store is odd
- Copy kinds keep what the Mac could not read, and every replica guard is tested
- Files in the Mac's data dir open from the companion's synced copy
- The reader keeps the sender readable on a narrow reader

## [0.6.14] - 2026-10-17

### Added

- The replica's front sends browsers to the Mac while it answers
- Walnut in a phone browser feels like a phone app
- A session hears where its task stands after a move
- A session filing work in another project says why
- A session's message to a completed task needs a reason
- A replica server boots safe by construction
- Pause sessions at verified lifetime budgets
- An install link opens Walnut on the plugin, from the Mac app, a browser or the CLI
- A plugin can restart an MCP server, at most once per two minutes
- A host answers its trigger ops while its Walnut is away

### Fixed

- A session record is born with the prompt it runs
- An auto-allowed prompt stays the daemon's, and a rename never drops an answer
- The companion transcribes phone recordings while the Mac sleeps
- A reply to a mail whose listing names no addresses still has its recipients
- A refused upload login says what ssh said
- An upload never rides the shared SSH connection
- Preserve Sol cache totals without guessing cost
- Reconcile session costs against response evidence
- Open tasks directly from Inbox letters without losing replies
- A phone pans a streaming transcript, and the page itself never moves
- The console fills a phone screen, one surface at a time
- Page conversation history by user turns
- Keep visible directories in sync with external changes
- Keep an early incoming-stream refusal from crashing the server
- Fit the default day and persist confirmed drag edits

## [0.6.13] - 2026-10-16

### Fixed

- A check's deadline counts awake time, not the time a Mac slept

## [0.6.12] - 2026-10-15

### Added

- Enforce status-only credentials and confirm host round trips
- One picker for model and effort, with live state, turn speed and context

### Fixed

- A setup runner stopped mid-write never starts its next step
- The CI gate asks GitHub again on a 5xx or a dropped connection
- A task's own event clears its level-snapshot mark in the tail fold again
- A host-resumed fire shows in the session's chat
- Render indented layouts inline and repeat the delivery contract
- Name task placement Pin and its lists Pins
- Repack right after a rewrite adoption, and judge repo size after maintenance
- Show when only background subagents are working

## [0.6.11] - 2026-10-14

### Fixed

- Open pages and boards follow a merge, and a popout never crashes on it
- Show model lists instantly and keep an interrupted reply as one retry notice
- A host resumes a session from before the spawn journal
- The open column never shifts on fold, and a merge never strands sessions
- A masked secret never reaches disk, and URL passwords stay hidden
- A message the phone sends runs once, whatever the retry path
- Header chips hold their place while the session record loads
- Show the first message as soon as a new session is sent
- Back to an agent, the Chat page is where the user left it
- Switching agents in the Chat drawer never says "no conversations" or forgets the open chat
- An ask's earlier chat is asked for again when the server ran out of time

## [0.6.10] - 2026-10-13

### Added

- The Mac app updates itself: a quiet check, a download you start from the sidebar, and Restart to update

## [0.6.9] - 2026-10-12

### Added

- A fire no server claimed wakes a stopped session on its host
- Session controls through a led host, and a host server that answers alone
- Streams ride a lane of their own, off the session SSH connection
- A Walnut server on a host, linked to its daemon only
- Time_report and time_timeline ops, a walnut-time-review skill, and four task API fixes
- Every follower server keeps the search index copy, not only the companion
- New events go to a default calendar, and a write without a grant fails at once
- One view of the leader on every follower, and the list of followers
- A first launch starts by itself, and the release gets a Homebrew cask
- A message the companion holds names the hop it waits on, and is delivered once when that hop is back
- Recently opened drawer on the Tasks tab
- Hide events locally, zoom the timeline and guard source writes
- Mark Inbox letters read the way Mail does: swipe right, Select, two fingers
- Haiku 5.5 replaces Haiku 4.5, and the AI search lane runs on Haiku

### Fixed

- A message to a task goes to its current session, as on the server
- A message to a task goes to its current session, as on the server
- An edited document is split into passages once, and reused vectors stay correct
- A real block right after a load-stretched one is code, not the machine
- The iPhone asks for Always once Walnut is open again, and the Places screen can ask again
- The session header takes the record's status when the stream gives none
- Streams wait for the lane while it dials again, off the session link
- The stream lane logs why its SSH connection ended
- The review skill reuses the vault's time-review topic, and list arguments take arrays
- A planned block matches the task that had the most time in it
- A watch left running overnight is not exercise, and plans match short names and CJK titles
- The default calendar row names the account
- Call the companion's search "Semantic search"
- A removed device stops getting notifications on every path that removes it
- Keep task menus stable across fractional zoom
- Bump the parse cache schema so idle sessions get sourceUuid
- A question sent mid-turn keeps its number; Archive instead of Done; amber open marks
- A master that is only slow is kept, and a relative age in an error no longer splits one card into two
- Helper model turns nobody waits on run in the utility band and queue behind the ones a person waits on
- A recovery survives a dead server's lock, and the companion stops carding its own deploys and the Mac's pushes
- Import the sessions a person started, by the CLI's own record
- Only a folder's own open work makes it shared

## [0.6.8] - 2026-10-11

### Added

- The cloud companion searches a copy of the Mac's index by meaning
- The phone's search runs the Mac's hybrid search and shows Completed like the web
- Open Walnut from a browser anywhere through a tunnel it runs

### Fixed

- A changed doc keeps the vectors of its unchanged passages, and a worker failure never quarantines a doc
- An answer whose caller asked for no semantic wait is never memoized

## [0.6.7] - 2026-10-09

### Added

- While the Mac is away, a host and the companion search what they hold
- While the Mac is away, the phone's model picker answers from the companion and a switch reaches the session's host
- While the Mac answers, a phone's call to the companion is answered by the Mac
- A message between two sessions on one host is delivered by that host, also while the server answers

### Fixed

- The 5-minute projection sweep keeps the host model catalogs on the companion's copy
- The Mac app job runs its checks from its own commit, not the tag
- The Mac app smoke waits for the server and every holder of its dir

## [0.6.6] - 2026-10-08

### Added

- The companion keeps an exact copy of the Mac's task store
- The task details popup reads as a header, a main column and a rail of facts
- A host stops waiting on a server that has stopped answering
- A scanning line while a question is answered; one turn per question; done folds away in green
- Pin a session fact to the header from its menu row, off by default
- Every host reads its own copy of the notes, memory and skills
- The cloud companion leads while the Mac is away, and the Mac takes the lead back
- A team kanban, the Cards view beside Projects and Page
- A task and each of its sessions show their time, with a per-day page
- Load earlier on the session page
- An hourly run hands mail to the task that owns it and may mark promotional mail read
- Folder and project menus get the task menu's Pinned, Project and Sprint rows
- Folder and project menus get setting rows like the task menu
- A crowded task row folds its pills to one letter, and the TRIGGER pill drops its count and PAUSED
- Each row in the Leader pill's list ends in an unlink icon that releases that worker
- The task menu's team actions fold into one Team row, and a leader can release a worker
- The iPhone records the places you visit once you turn Places on, and keeps them on your Mac
- The Mac app installs the self-contained Walnut, and releases sign and notarize it
- The model pill opens a Select model sheet, and the chat's mode pill keeps its seat
- Completing a task from its column header rolls the column up and closes it, with an Undo
- The Overview is a project board: a status strip, and a card per project with its tasks, the leader's text, choices and questions
- Deploy the committed HEAD from a clean clone, and done means live on prod
- A trigger parks its task by default, and every park a session makes sends the user a receipt
- A one-line installer and a Homebrew formula, no Node needed
- The Overview reads by the board's projects when the leader defined any
- Sort and Group work in every view, and each filter page names its default
- One model pill with its effort, a mode pill on every composer, Side question/Note/Fork in the + menu
- Messages between sessions fold to who and a one-line title
- The composer is a floating card; New Session's model and mode sit on its bottom row
- Transcript pages reach back to the first message
- The Mac keeps the places the iPhone records once the user turns Places on, and agents can read them

### Fixed

- The Mac app smoke waits for its daemon before removing its dir
- A wss bridge is tested end to end, and the bridge socket always has an error listener
- The phone's model pill shows the companion's own chat while the Mac is away
- A replica step whose reused socket was reset goes out once more
- A family keeps the folder made for it
- A server restart keeps the host's SSH connection, so it needs no new login
- A scripted fan-out's workers are not outside sessions
- A command waiting on a socket that closed fails at once
- A deploy no longer resends the shipped skills to every host
- Only letters reach the phone, and no push log line carries a device token
- The time is one fact in the session menu and the task details, never a header chip
- A turn that ends on its idle line settles at once, not on the 30s pull
- A self-completed session writes its last summary before it stops
- A menu with the Pinned pills is wide enough to keep them on one line
- A task change made while the server restarts is not a sync failure
- One quick folder chip per folder name, not per path
- No other process can read a session's stdin, and a stolen line goes out again
- A working turn stays one closed run, its reasoning inside
- A mail-only run counts only mail, and a Mac session reaches plugin ops
- A turn past the server's reach keeps the chat and fills the gap
- A working turn stays one closed run, its reasoning inside
- Load earlier messages pages a transcript past the full read's byte ceiling
- The darwin-x64 archive builds without onnxruntime's missing binary
- A trigger's memory survives a reboot
- The local walnut CLI runs the build that serves
- A slow bridge link stays up, and a dead one is reset, not left draining
- A park's clock is short and checks the trigger
- Completing a task closes its column even when the column is pinned
- A session that completes its own task stops when that turn ends
- Completing a task from its column header closes the column with the ordinary fade
- A slow start under the session host waits once more, and a failed start's card retires
- A retired op field is dropped, so a park queued offline is not refused at replay
- A run with nothing for the user sends no summary letter
- A tight task column draws every pill as one letter, a lone one too
- A fire reaches its live session on the same host while Walnut is away
- A message the user sent runs exactly once, across crashes and restarts
- The nightly finds the newest green commit from git, not from GitHub's branch run list
- A whale fork's turn-end delta reaches back for its anchor too
- A turn bigger than a whale's tail window no longer wipes the chat
- A teammate's message is the user's, and a worker's question goes to its leader
- This-Mac-only routes refuse a self-call made for a remote caller
- A park sends no letter, and agents write to the inbox only when the user is needed or asked
- A dead or slow bridge link is noticed in seconds and never starves the next one
- The source fallback daemon starts when the server was built with name helpers
- Only this Mac itself may act on its cloud companion
- Sweep transfer corpses on every pull, and give the repo-size card its own lifecycle
- An append inside the mtime's resolution is not served from the cache
- A stable whose updater predates the archive gets no archives, and the run stays green
- A nightly is due at 4.5h, so a check GitHub runs a little early still ships it
- No session error card for a turn auto-continue is about to resume
- A leader completes with its subtasks still open, and then hears nothing more from them
- A park holds for the rest of its turn, whoever made it
- A project card shows every task its project names, and a thread's peek line drops markdown marks
- A plugin's push failures fold into one card across tasks
- A full pull has a deadline, and its card waits while the delta loop is already failing
- The rehearsal's formula takes its prerelease version, and archives skip the CUDA provider
- Opening Display covers no bar, the filter row sits above the list, and Show tab bar keeps the menu open
- Lock, Expand and Close end the header row in a fixed order, and the button reads Lock
- The Apple Health history read survives a dropped connection, and recent days never wait behind it
- Message cards name the other side by its task, never by a session id
- The header keeps Pin on the row and fills the room beside the "..." menu
- A reply card names the session that asked even when the tool output was cut
- The pinned chip rail sits inside its card, so it is never stretched under the bar
- The web-assets check has a lifecycle, a refused list shows its remedy, a redirect names the sign-in
- Apple Health history recorded while access was off reaches the Mac
- Ask for Apple Health only when a health question comes up, and recover after Don't Allow
- Opening the same path again lands on it after browsing elsewhere
- The pinned band bar keeps its chips; Show done moves into Filters
- Board rows show the web's unread dots instead of a status line
- An opened tool run stays open; messages to other tasks stay out of runs
- A finished turn no longer reopens on the phone
- "Save as todo" sits beside the send arrow
- The Date filter drops No dates, Source folds into More filters, New task loses its frame
- A peer is named by its tailnet machine name, not its OS hostname
- The darwin-x64 archive builds without onnxruntime's missing binary

## [0.6.5] - 2026-10-07

### Added

- **Install with one command, no Node needed.** On macOS or Linux,
  `curl -fsSL https://github.com/EvanZhang008/open-walnut/releases/latest/download/install.sh | sh`
  installs a self-contained Walnut (its own Node inside) into `~/.local/share/open-walnut` and
  links `walnut` into `~/.local/bin`; with Homebrew, `brew install evanzhang008/tap/open-walnut`.
  Every release ships the archives for macOS and Linux on arm64 and x64, each one installed and
  started on its own platform before it is attached. These installs update themselves the way
  an npm install does, with the Node inside them.
- **The Mac app needs nothing else installed.** Its Get Started now installs the same
  self-contained Walnut that `install.sh` installs (no Node, npm or git needed) instead of cloning
  and building the source, and Retry after a failed download tries the download again.

## [0.6.4] - 2026-10-06

### Added

- **Install with one command, no Node needed.** On macOS or Linux,
  `curl -fsSL https://github.com/EvanZhang008/open-walnut/releases/latest/download/install.sh | sh`
  installs a self-contained Walnut (its own Node inside) into `~/.local/share/open-walnut` and
  links `walnut` into `~/.local/bin`; with Homebrew, `brew install evanzhang008/tap/open-walnut`.
  Every release ships the archives for macOS and Linux on arm64 and x64, each one installed and
  started on its own platform before it is attached. These installs update themselves the way
  an npm install does, with the Node inside them.

## [0.6.3] - 2026-10-05

### Fixed

- **An effort you pick right after starting a session is kept.** A reasoning effort chosen
  while the session's Claude Code was still starting was saved, then replaced by the launch
  effort a moment later, and that Claude Code ran the launch effort until it ended. The pick
  now holds, and the starting Claude Code is told.
- **A session keeps the mode you picked while it was not running.** Switching a session's
  permission mode (to accept edits, say) while its Claude Code process had ended was saved,
  but the next message resumed it in the old mode.
- **Stopping the search model can no longer crash the server.** The model ran on a thread
  inside the server, and ending that thread in the middle of a model run (an idle stop
  firing after the Mac woke, a shutdown, the server exiting) aborted the whole server. It
  now runs in a process of its own, which is the only thing a forced stop can end.

## [0.6.2] - 2026-10-04

### Changed

- **Stable releases are automatic and daily.** Every day the newest nightly that has been out
  for a day becomes the next stable release when it carries a feature or a fix and installs
  and starts on fresh Linux and macOS machines. Before 1.0 each release is the next patch (a
  breaking change makes the next minor), and the notes come from this file (or the commit
  titles when nobody wrote any). Nightlies now publish every six hours instead of twice a
  day. `npm run release` still cuts one by hand.
- **Every push rehearses the release.** CI installs the package that commit would publish
  the way a user does, on Linux and macOS, serves it, runs a session against a mock Claude
  Code across a restart, and checks that both an older build and the version on npm today
  update themselves to it. The slow test tier (about 1,000 tests with real daemons and
  servers) and the e2e tier (real servers with a mock Claude Code) now block too, and the
  browser suite runs on every push.

### Fixed

- **An effort you pick right after starting a session is kept.** A reasoning effort chosen
  while the session's Claude Code was still starting was saved, then replaced by the launch
  effort a moment later, and that Claude Code ran the launch effort until it ended. The pick
  now holds, and the starting Claude Code is told.
- **A session keeps the mode you picked while it was not running.** Switching a session's
  permission mode (to accept edits, say) while its Claude Code process had ended was saved,
  but the next message resumed it in the old mode.
- **On Linux, editing notes no longer stops the server.** Linux watches the notes folder one
  subfolder at a time, and a folder that vanished while it was being read (each note save
  makes and removes a short-lived lock folder) was an error nobody handled, so the server
  exited. Those errors are now logged and watching carries on.
- **Stopping the search model can no longer crash the server.** The model ran on a thread
  inside the server, and ending that thread in the middle of a model run (an idle stop
  firing after the Mac woke, a shutdown, the server exiting) aborted the whole server. It
  now runs in a process of its own, which is the only thing a forced stop can end.
- **A published build no longer calls itself dirty.** `open-walnut --version` on 0.6.0 reads
  `33eb1cb+dirty` because the release rewrote a stale `web/package-lock.json` while it built.
  The lockfile is current again, CI and the release jobs install with `npm ci` (which never
  rewrites a lockfile), and a nightly's own version stamp does not count as an edit.

## [0.6.1] - 2026-10-03

### Changed

- **Stable releases are automatic and daily.** Every day the newest nightly that has been out
  for a day becomes the next stable release when it carries a feature or a fix and installs
  and starts on fresh Linux and macOS machines. Before 1.0 each release is the next patch (a
  breaking change makes the next minor), and the notes come from this file (or the commit
  titles when nobody wrote any). Nightlies now publish every six hours instead of twice a
  day. `npm run release` still cuts one by hand.
- **Every push rehearses the release.** CI installs the package that commit would publish
  the way a user does, on Linux and macOS, serves it, runs a session against a mock Claude
  Code across a restart, and checks that both an older build and the version on npm today
  update themselves to it. The slow test tier (about 1,000 tests with real daemons and
  servers) now blocks too, and the e2e and browser suites run on every push.

### Fixed

- **On Linux, editing notes no longer stops the server.** Linux watches the notes folder one
  subfolder at a time, and a folder that vanished while it was being read (each note save
  makes and removes a short-lived lock folder) was an error nobody handled, so the server
  exited. Those errors are now logged and watching carries on.
- **A published build no longer calls itself dirty.** `open-walnut --version` on 0.6.0 reads
  `33eb1cb+dirty` because the release rewrote a stale `web/package-lock.json` while it built.
  The lockfile is current again, CI and the release jobs install with `npm ci` (which never
  rewrites a lockfile), and a nightly's own version stamp does not count as an edit.

## [0.6.0] - 2026-10-01

### Added

- **Walnut tells you when a newer release is on npm, and updates itself when restarted.** The
  server asks the registry once a day (20 seconds after it starts, then every 24 hours, never
  during startup) and shows the answer where the version already lives: an `Open Walnut` card in
  the notification panel's System section (the version, `Up to date` or `0.6.0 available` with
  the one command that updates this install and a Copy button, `Check now`), a quiet accent dot
  on the System rail, an `0.6.0 available` segment on the Settings build line, and an `update`
  line in `open-walnut doctor`. `open-walnut update` installs the newer version through the
  package manager that installed Walnut (`--check` only reports, `--channel stable|nightly`
  follows the other channel), and `open-walnut web` installs a published update before it
  starts, then starts again as the new code (Settings > General > `Install updates on start`,
  config `updates.auto`, or `WALNUT_NO_AUTO_UPDATE=1`; off when the install directory is not
  writable, with the `sudo` command printed instead). A checkout run from source and a cloud
  replica never check or update; `WALNUT_NO_UPDATE_CHECK=1` turns the check off anywhere. The
  running server never replaces its own files: an update is applied by a restart.
- **A nightly channel and a one-command release.** `npm run release -- patch|minor|major` rolls
  the Unreleased section of this file under the new version, bumps `package.json`, commits,
  tags `vX.Y.Z` and pushes; GitHub Actions publishes the tag to npm through trusted publishing
  (no token in the repository, provenance attached) and opens a GitHub Release with that
  section as notes. Twice a day the same workflow publishes the newest commit on `main` that CI
  passed as `X.Y.(Z+1)-nightly.YYYYMMDD.N` under the `nightly` dist-tag, so
  `npm install -g open-walnut@nightly` follows the repository without waiting for a release.
  Both channels publish only commits CI passed, since every install updates itself on restart.
  See [Releasing](docs/reference/releasing.md).
- **Park a task until something happens: a Waiting status.** A task can now be Waiting, from the
  status control (with an optional `Until` time), the task menu's Status row, or an agent's
  `task_update` with `phase: "WAITING"`. It keeps its place on the board with an hourglass, an
  `until` chip and a Waiting line above its composer, and the end of the turn that set it, a
  session error or a restart leave it alone. Any new turn wakes it: a trigger firing, a message from
  you or another task, or the `Until` time passing (its session is woken, or a task with no session
  comes back as Need Action with a red dot). The task menu's `Start / Snooze until` row offers
  `Something happens...` beside a time, and the composer's `+` menu has `Snooze until something
  happens...`: either one asks the task's own session to write a small check, create a trigger and
  set the task Waiting, so there is no form to fill. The board's Wait tier is now labelled Parked,
  and a sync plugin that does not declare the new status sees a Waiting task as To Do.
- **A session's questions stay on screen, and each answer lands under the question it answers.** The
  timeline's top-left corner now holds the question list in place of the outline: a labelled tree
  (Main conversation, each question with its number and a status word such as Waiting, Answered or
  To check, pins, `N done` groups) when the panel is 640px or wider, and a rail of thin lines that
  opens the same tree on hover, focus or tap when it is narrower or you hide the tree. One header
  pill switches between Conversation Mode, the new default where every row stays in order with one
  label per question's turns, and Tree Mode, a page per question as before. In Conversation Mode a
  question opens as a comment card under the passage it is about, with its answers, the live reply
  and its own composer, and picking a question no longer scrolls the conversation away. Each
  question send asks the model to begin its reply with a `[Qn]` tag, which Walnut hides and files
  the answer by, so an answer no longer jumps to the main conversation once the transcript catches
  up, or leaves half of itself pinned at the bottom.
- **The model picker shows how fast a session's turn ran.** Inside the Switch Model popover, under
  the live settings, a row gives the model, output tokens, time to first token, tokens per second,
  the turn's wall time and its cost: `This turn` while it streams, `Last turn` with the final
  numbers after, and back after a reload. Two panels
  side by side compare two models on the same prompt. The numbers are Walnut's own measurements of
  Claude Code's stream (tokens per second counts generation time only, tool runs excluded), and a
  live estimate carries `~` until the CLI's own count replaces it. Usage records now keep each
  turn's token counts, model, first-token time and generation time, and the second turn of a session
  is no longer charged the whole session's cost so far ($0.18 shown for a $0.03 turn).
- **Task ids a session writes become clickable task pills.** Sessions mostly write a task's id in
  prose, in backticks or inside a command, and it used to stay dead text. Every id your board knows,
  completed tasks included, now shows as a pill with the task's current title (or keeps the id as
  its label when the title is already written beside it), and an id inside longer code is linked in
  place. Tool input and output link the id without renaming it, file previews and diffs are left
  alone, and unknown ids, file names and path segments stay text.
- **The Mail app opens on a grouped inbox.** Unread automated mail collapses into one line per
  group, named by your own configured model with a one-line summary under it, and mail meant for you
  sits under Important, one row each; a group with nothing unread is hidden. `Mark N read` and a
  batch unsubscribe checklist run only when you click them. Sorting follows your rules first
  (Settings > Mail rules), then the model, then sender signals, and telling Walnut a group is
  important or not, with a reason, is saved as a rule. `Keep out of Inbox` on a group moves its new
  mail (and, if you ask, what is unread now) to the archive, still unread; Walnut cannot create a
  rule on your mail server, so it does the move while it runs. The folder and message list columns
  resize by drag or keyboard and remember their width, refreshing one account no longer pauses
  new-mail watching for the others, and a `mailto` link the account cannot send offers Copy address
  and the mail app link.
- **Dictation sets itself up in one click.** Settings > Voice lists three engines: Qwen3-ASR (Apple
  Silicon, recommended), Whisper, and an OpenAI-compatible API. On a fresh install the recommended
  engine is preselected and one `Set up` row runs the whole chain (Homebrew installs ffmpeg and
  whisper-cpp, or a Python environment gets mlx-audio), downloads the default model with real
  progress and writes the config. Each engine shows one default model with the rest behind `Show all
  models`, and the mic button says `Set up dictation` until it works. A model download no longer
  sits at 0% until it is complete, and a cancelled download removes its partial files. Whisper CLI
  and sherpa-onnx keep working, but are offered only while they are the active engine.
- **A remote host keeps answering its sessions while Walnut is away.** Every `walnut` call a session
  made used to go through the Walnut server, so with the Mac asleep or the server restarting, two
  sessions on the same dev box could not even message each other. Walnut now keeps each host's
  daemon a copy of its sessions, their tasks and their pending reply requests. With no server
  connected the daemon answers `task_get`, `task_list`, `session_list`, `request_get` and
  `task_send` between sessions on that host itself, queues `task_update` and `task_complete`, and
  says what works offline for anything else. When the server is back it reads the daemon's journal
  first: replies land, queued writes replay unless the task changed since, and each session is told
  which of its writes did not land. A session on the Mac falls back to its own daemon the same way
  when the server does not answer at all.
- **After a compaction, a session is reminded of what is still open.** A compaction summary is the
  model's own writing, and it can drop a subtask that is still running. Right after every compaction
  (automatic or `/compact`), each Claude Code session now runs a hook that puts the task's
  unfinished subtasks, the replies it is still waiting for and the requests to it that it has not
  answered into context: a few lines, with no extra turn. Nothing open means nothing is added, and
  the hook never leaves an error row. `WALNUT_COMPACT_OPEN_ITEMS=0` turns it off; the `open_items`
  op and `GET /api/v1/me/open` give the same list.
- **Moving work between projects takes its folders along.** Dragging a task onto a folder, an empty
  folder row or (in the pinned tiers) a card of another project now moves the task into that project
  and folder, after the same confirm as a project move; the drop used to light up and then refuse.
  Agents, the CLI and MCP get `folder_list`, `folder_move` (a folder, its subfolders and every task
  in them, to another project) and `folder_add_tasks`. Renaming a project now carries its folders
  with it, where a folder used to keep naming the old project.
- **The session menu says when the session started, when it was last active, and where it runs.** A
  footer at the bottom of the panel's menu reads `Created` and `Updated` as relative times (the
  exact time on hover) and `Host` (`Local`, or the host alias with the full hostname on hover), in
  place of the old `SSH: <host>` line.
- **Sonnet 5.5 is in the model catalog** for Bedrock, the Anthropic API and OpenRouter, with 1M
  context (on Bedrock too), 128K output and adaptive thinking. Sonnet 5.5 and Sonnet 5 are priced at
  $2 / $10 per million input / output tokens (cache write $2.50, cache read $0.20); Sonnet 5 had no
  price before.
- **On the phone, reply to a letter by voice and see when the reply reached the agent.** The letter
  reply box has the chat composer's mic. Send clears the box at once, and the reply reads `Sending
  to <session>...` until the server records the delivery, then `Sent to <session> · <time>`; a
  refused reply keeps Retry and Edit, and a resend never makes a second reply. The inbox list gains
  a filter row (All, Unread, Action needed and the letter types). Voice notices in the chat composer
  and the reply box now say one thing with their actions beside it, and wrap instead of pushing the
  composer off screen at the largest text sizes.
- **Plugins can show a live item in the rail, file tasks in bulk and run scripts on a host.**
  `walnut.ui.statusItem` puts a small item at the bottom of the left rail, above Voice: a title, a
  detail line, a timer the browser ticks, a glyph and up to three buttons bound to the plugin's own
  ops. `tasks.fileIntoFolder`, `tasks.fileIntoProject`, `tasks.createFolder` and
  `tasks.deleteFolder` (empty folders only) file hundreds of tasks in seconds instead of one
  whole-store write each, leave alone a task the user changed after the plugin planned, and
  `TaskPatch` gains `addTags` and `removeTags`. `walnut.hosts.list/get/run` runs a POSIX `sh` script
  on a host from Settings with bounded time and output, `walnut.sessionImports` exposes the session
  importer's tag, project and runs, and `model.fastText` asks the user's own main provider for one
  short answer. The Rhythm plugin uses the rail item for a stand-up ring: `Start break` or `Stand up
  now` starts a break that counts down (`stand_break_minutes`, 10 by default), and a `Break over`
  notice sounds when it ends.
- **Some actions now answer only to this Mac.** Every request now carries where it came from: a
  task delete (single or batch) is refused for a caller that is not on this Mac, and a trigger check
  from a session on a remote host runs only on that host. The server also gains storage for Apple
  Health data sent by a paired phone (`/api/v1/health/*`, under `health/` in the data directory),
  readable only from this Mac and that phone and never synced to the cloud companion, backed up or
  copied into test-server snapshots. Agents on this Mac read it through `health_status`,
  `health_sleep`, `health_series`, `day_review` and `time_summary`; the phone side comes in a later
  release, and the morning brief and weekly health trend routines ship switched off.

### Changed

- **A new user's first screen opens on a New task draft.** An empty board used to show only a dashed
  `New Project` button beside an Ask Walnut chat column, and nobody could tell whether a project had
  to come first. Now the Ask Walnut slot starts hidden (opening it is remembered, and the sidebar
  toggle says `Ask Walnut`), an empty board opens one `New task` draft and says projects are created
  as you go, and `New project...` moves into the Projects heading menu. Each draft tab has its own
  quick actions, drawn as line icons: Ask Walnut offers three starter questions, and Start Task
  offers `Customize Walnut`, a coding session in Walnut's own source that also works on an npm
  install (it clones the source into `~/open-walnut` when there is no checkout). In the folder
  picker, Enter takes a typed folder that exists, creates a missing one when offered, or opens the
  highlighted row; a user with no history sees the home folder and the common work folders, and
  sessions imported from an existing Claude Code install add their folders as quick paths.
- **The draft column has one way to start: the send arrow.** The `Start ↵` and `Fork ↵` buttons only
  clicked the composer's send arrow, so they are gone; the arrow (or Enter) starts, forks or asks,
  and its tooltip says which. The no-run exit is now `Save as todo` (it was `Create task for
  later`). A draft bound to a task, or a fork, may still send with an empty composer; a plain draft
  needs words, so a stray Enter never starts Claude Code on nothing.
- **A session that needs you shows the board's red dot and a red composer.** The session header now
  carries the task list's own marker before the title: a solid red dot while the output is unread,
  and a hollow ring once it is read but the task still needs you. The composer card turns soft red
  while unread. Both clear on your first click or keystroke in that window (a window coming to the
  front does not count), on a new turn, or when the task completes; the ring stays until you reply
  or complete the task. The items of the header's title row also sit on one center line now.
- **Search finds what people type, not only what titles say.** Questions, one-letter typos, other
  word forms, full-width characters and an unfinished last word now find the document whose title
  spells it properly: over 300 real titles rewritten that way, a question found its target in the
  top 8 90% of the time (was 71%), a typo 87% (74%) and full-width input 94% (29%), and the first
  words of a title rank that task first far more often. A name typed as one word finds text that
  writes it as two (`nightwatch` finds `Night Watch`), versions and dates match across separators
  (`4.8` and `4-8`), and a spelling fix is chosen by which word fits the rest of the query. A match
  spelled as typed still ranks first, and keyword search is about twice as fast at the median (68ms
  to 32ms).
- **Host problems show the moment the notifications panel opens.** A remote host that cannot be
  reached, or a Claude Code that is missing or not signed in, now counts as an error: it leads the
  All view the panel opens on, and the Errors view, as the same row as on the Home card (the
  sentence, the Retry or Check again button, `Show details` for the reason and Open Settings), in
  the card's order and without the dismiss button. A host's failed attempts sit under its row
  instead of in a second block naming the same host, and the Errors badge counts each problem host
  once. A problem dismissed on the Home card stays out of these views too. System is back to
  long-running status: its `Remote hosts` list still names every host once (dismissed ones
  included), and its badge no longer counts hosts. A pending ask still opens Needs Action first.
- **Starting a session in a folder files it into that folder's own project.** The task goes to the
  project whose default folder is exactly this folder; otherwise Walnut creates a project named
  after the folder. When that name is taken, the name grows: the parent folder in front, then the
  host for a remote folder, then a number. The server picks the name and creates the project in one
  step, so two same-named folders started together never share a project, and the draft's project
  pill shows the same name before you start.
- **A session's subtasks get their own subfolder, and the board draws folders nested.** A task a
  session files from inside its task joins the caller's folder only when everything in it is the
  caller or its subtasks; otherwise the subtask gets a subfolder named after the caller, and the
  caller moves in with the subtasks it already had. A caller with no folder still gets a new folder
  holding both. On the Homepage board a subfolder sits inside its parent folder, stepped in 16px per
  level, and folding a folder hides its subfolders.
- **A task title a session writes is a few words.** A title over 60 characters from a session (a
  worker, or a Personal AI ask) is cut to its head at once, the long form becomes the description
  when there was none, and Walnut's fast model then refines the short title in the background.
  Titles you type, and the phone's, are never touched. Session prompts now also say that a
  "subagent" is Claude Code's own Agent tool and never a Walnut task, after a session asked to use a
  subagent filed a Walnut subtask with a 140-character title.
- **Pausing a trigger keeps it on its task, with Resume.** Disable on a task's trigger flyout made
  the trigger vanish, so it read as Delete. It is now Pause, there and on the Routines page: the
  pill turns muted and reads `TRIGGER · PAUSED`, the row shows a Paused badge and Resume, and Delete
  stays a separate confirmed action. Resume delivers whatever appeared while it was paused as one
  fire, and starts the error count over. A trigger the server stopped after 5 failed checks shows
  the same way, marked Stopped. Agents get `trigger_pause` and `trigger_resume`, and `trigger_list`
  reports each trigger's state.
- **Task rows show their tags.** A Homepage row shows a task's own tags as chips (one chip plus
  `+N`, every tag in the detail pane), with Walnut's machine tags hidden, and the chips shrink
  before the title or the row's controls do, at any column width.
- **The Ask drawer and the phone's chat list agree on which tasks are asks.** Both now read one
  server rule (`GET /api/v1/asks`), which answers in about 3ms on a board of 6,000 tasks. While the
  drawer is open its order and times hold still and a new ask reads `New`; reopening shows the true
  order.
- **Every skill Walnut ships is now named `walnut-<thing>`.** The prefix tells them apart from your
  own skills and Claude Code's. The 13 that had bare names (`triage`, `learn`, `morning-brief`,
  `rich-output` and others) moved. The old names keep working in routines, skill reads, saved enable
  and disable choices and `/api/skills/<name>` links, and your own skill under an old name still
  wins.

### Performance

- **The console stays responsive on a board with thousands of tasks.** Profiles of a server with
  6,500 tasks found 40% of its main thread copying and rewriting the whole task table on every
  single-row change, a second copy of the task store inside a sync plugin, and one sync tick that
  held the server for 16 seconds, so every page timed out at once. Row writes now patch the cached
  rows, built-in plugins share the server's own stores, and sync hands the server back between rows:
  reading a task went from 54ms to 1 to 2ms, and the list from up to 290ms to under 50ms. The board
  loads only the last 7 days of completed tasks (on one board, 6.8 MB per load had been almost all
  old completions) and fetches the rest the first time a view shows completed rows; statuses load
  for open tasks only, and a page load asks for the config once instead of five times. The skill
  list, the ffmpeg and keychain checks and the recovery of a missing session record no longer block
  the server.
- **The session daemon stays responsive with very large transcripts.** A daemon restart used to
  replay every live session's stream from the start before it listened (2.5 minutes with a 1.76 GB
  stream, with every local session unreachable meanwhile); it now resumes from a checkpoint, which
  takes a 594 MB stream from 8 seconds to 12ms. The Changed view reads only what was appended since
  its last pass, answers an unchanged session from a light copy, skips files outside every repo, and
  lists a binary file or one over 8 MB without content (`No textual diff`), where one session had
  cost 1.6 GB of memory per refresh. The scan for sessions started outside Walnut no longer freezes
  the daemon for up to 75 seconds every ten minutes. Catch-up replays stop at 8 MB and history and
  status reads at 32 MB (a longer history shows its newest part, and a capped replay says how much
  it skipped), and the daemon no longer runs a blocking `ps` for every session each second.

### Fixed

- **Installing with npm 12 gives a working Walnut.** npm 12 runs a dependency's install script
  only when it is allowed, and better-sqlite3 fetches its binary in one, so a plain
  `npm install -g open-walnut` left a Walnut that could not open its database. The first start
  now finishes that install itself (about 15 seconds, once), and the update Walnut runs allows
  the scripts it needs. A checkout installs under npm 12 too.
- **The Changed view shows a rewritten file as modified, with its old lines.** When a session
  replaced an existing file with Write, the view listed it as a new file and showed only added
  lines, so whatever the rewrite removed was missing from the review. It now uses the original
  file Claude Code records with each Write.
- **The collapsed tool line counts files, not calls.** Six edits to one file read
  `edited 6 files` beside a Changed view listing one file; it now reads `edited a file`. Reads
  are counted the same way.
- **A server restart no longer marks live sessions stopped or hands back tasks still working.** A
  session whose turn ended during a restart was marked `stopped` while its Claude Code was still
  running, so the next message took a slow resume, and a long turn with a background command started
  earlier was handed back as Need Action, then flipped back 30 seconds later. Both now ask the
  daemon first. A task also keeps its link to its session when the CLI stops, so a parent waiting on
  a child that errored is no longer told the child completed, and a task whose session has ended
  deletes without forcing. Retry after a failed resume now resends the message.
- **The Changed view shows a file a session rewrote as modified.** A Write over an existing file was
  listed as added, and every line the rewrite removed was missing from the review; it is now shown
  as modified against the original. The collapsed tool line counts files instead of calls, so six
  edits to one file no longer read `edited 6 files`.
- **A session's conversation no longer drops rows or pictures.** A message sent while a tool was
  running vanished from the history and left its Delivered bubble pinned below later turns. A local
  session whose daemon was slow showed only the live turn or `cached history`, with each load taking
  15 to 23 seconds; it now keeps its timeline and heals on retry, and the server no longer launches
  a second daemon that cannot start. A new session shows its first message from the click instead of
  `Claude Code is working...` over an empty timeline for up to 13 seconds, and an image in a
  remote-host session shows on its first render instead of as a broken icon.
- **A failed dictation no longer loses the end of what you said.** When the final pass of a
  dictation failed after its live draft was already in the text box, the error was dropped because a
  draft existed, and the rest of the recording was gone: no message, no Retry, no entry in the voice
  history. The box now keeps the draft, the mic says `Only part was transcribed` with a Retry that
  swaps in the complete words (or adds them, if the draft was edited or sent meanwhile), and the clip
  is stored in the voice history either way. The final pass also gets the two minutes a Retry gets
  instead of a preview's 20 seconds, so an engine still loading its model no longer fails the stop
  with `signal timed out`, and failures read as what went wrong (`Transcription timed out`, `The
  transcription engine stopped responding`) rather than the request plumbing.
- **A slow local transcription engine is no longer mistaken for a dead one.** Under heavy load a
  2 second health probe to the mlx or whisper-server engine could time out while the engine was
  fine. Walnut then shut it down, adopted it again on its way out and failed the dictation with
  `fetch failed`, and the next one waited out a cold model load. A missed probe now gets a patient
  second look, a real restart waits for the old engine to exit first, a request whose connection
  drops is retried once on a fresh engine, and a live preview the browser already dropped no longer
  takes a turn on the model ahead of the words you are waiting for.
- **A remote host comes back soon after you renew its SSH login.** Walnut now notices a renewed
  certificate or agent key (and, with the new `ssh_login_files` setting, an SSH proxy's own login
  file) and redials a waiting host at once, and its retries keep a 5 minute pace instead of going
  hourly. An SSH proxy whose own login expired reads as a login problem with its own next step, not
  as a passing failure retried every 3 seconds for hours. Every ssh call now ends at its deadline (a
  proxy had kept a 5 second probe open for 11 minutes), a session's Reconnect really dials the host
  and shows why it failed, and a host whose name is an ordinary word, such as `server`, no longer
  garbles Walnut's own error messages.
- **Semantic search works on an npm install, and can no longer crash the server.** An npm-installed
  Walnut never found its embedding worker, so it ran keyword-only search and never downloaded the
  model. Separately, stopping an embedding worker in the middle of a run aborted the whole server
  (when a Mac woke and every timer fired at once, and at some shutdowns); a worker now finishes its
  run before it exits, and the idle reaper skips a busy one.
- **The phone's connection through the cloud companion drops far less, and a late answer still
  reaches the phone.** The Mac to cloud bridge dropped about 50 times a day, mostly in the middle of
  the 1.7 MB the Mac re-sent every 5 minutes. Bulk uploads now go as their own gzipped request
  (about 150 KB), unchanged content is not re-sent, and `Synced X ago` stays within 10 minutes. On
  the phone, a chat turn that goes quiet shows a stall notice and unlocks the composer, its late
  answer lands in place when it arrives, and a follow-up never picks up the previous turn's answer.
- **A test server can no longer stop your real sessions.** A test server running over a copied
  sessions database once ended live Claude Code processes from its orphan sweep, because a pid in a
  record says nothing about who started the process. The server never signals a CLI itself now:
  every stop goes through the daemon that spawned it, which refuses a stop from another Walnut. Test
  servers (`open-walnut web --ephemeral`) refuse the production data directory, forget every
  inherited pid at boot, end their terminals when they exit, and a killed one's data snapshot
  (several GB) is removed within the hour.
- **Resuming a session whose model was retired keeps the same model family.** A session keeps the
  exact model it started with, so once that version left the host's model menu, a resume let Claude
  Code swap in its first allowed model with a `restricted by your organization` warning. Walnut now
  moves a retired Claude version to the one current model of the same family, and the picker shows
  it.
- **Notice and rail buttons answer the click at once.** A toast's button and a rail item's button
  used to wait for their action before closing, which under load took seconds and looked broken.
  Both now close on the click; the rail item shows it is working, and a failure comes back as an
  error toast or reopens the item with the reason.

## [0.5.1] - 2026-09-28

### Changed

- **Host problems read the same on Home and in the notifications panel, and appear once.** The
  attention card (a remote host that cannot be reached, or a Claude Code that is missing or not
  signed in) stays at the top of the task panel on Home. The notifications panel no longer shows a
  second copy of it above its sections: the System section's `Remote hosts` list names every host
  once, and a host with a problem is the same row as on Home (the sentence, the Retry or Check again
  button, `Show details` for the reason and Open Settings), without the dismiss button. This
  machine's Claude Code gets its own block there while it needs attention. The System badge counts
  the problem hosts, the bell opens on System when no card on the page shows the problem (another
  route, or the task panel hidden), and a pending ask still opens Needs Action. In Errors, a host's
  failures link to its row with `Shown in System`.

### Fixed

- **Codex, Gemini, OpenCode, Goose and Pi run on an npm install.** The npm package ships no
  compiled daemon, so a machine that installed Walnut from npm runs the Node daemon instead, and
  that daemon answered every non-Claude session with "ACP sessions are not supported on this host
  yet". It now loads the same ACP supervisor the compiled daemon uses (`acp-daemon-core.cjs`,
  shipped in the package), so those engines start, stream, answer permission prompts and resume
  after a daemon restart there too. They still run on this machine only.
- **A page reached through a port forward to another local port is this machine.** Behind
  `ssh -L 8080:localhost:3456`, or any forward that changes the port, the browser's `Origin` names
  the forwarded port rather than the server's, so 0.5.0 answered every write and the WebSocket with
  `403`: the page loaded and listed your tasks, but completing one silently did nothing, and
  nothing updated live. An `Origin` that matches the `Host` the browser addressed now counts as the
  server's own. A page from any other origin is still refused.
- **On Linux, an SSH login refused because a certificate expired is reported as that.** 0.5.0 ran
  `ssh-keygen -f /dev/stdin`, which fails with `ENXIO` on Linux when stdin is a socket (how Node
  hands a child its input), so the check that tells an expired certificate from a missing agent
  found nothing there and the failure read as a plain auth error. Both calls read from `-` now.

## [0.5.0] - 2026-09-27

### Security

- **Only the machine Walnut runs on skips auth.** The server listens on every interface and used
  to waive auth for any private-network address, and its `/ws` WebSocket (which can open a
  terminal and start sessions) had no gate outside cloud mode. Anyone on the same Wi-Fi could
  open a terminal on the host, and any web page you opened could do the same through a
  WebSocket. Now a request needs no credential only when it comes straight from this machine: a
  loopback connection with no proxy header, a loopback `Host`, and no `Origin` or the server's
  own. Everyone else, private networks included, sends a device token or a config API key; a
  page from another site gets `403`. `/ws` follows the same rule, and `POST /api/pastes` moved
  behind auth. A paired phone already sends its token, so it keeps working.
- A client that reset its connection while the `/ws` check was still running, or sent a
  malformed `Host`, could crash the server. Both are handled now.

### Fixed

- **A Mac needs no compiler for a persistent terminal: the package ships a prebuilt dtach.** The
  build compiles the vendored `dtach` for both Mac architectures and the npm package carries it, so
  a Mac without the Xcode Command Line Tools (this one, or a remote Mac over SSH) gets a terminal
  that survives a disconnect instead of a `Not persistent` shell. Walnut checks the binary runs
  before using it and still compiles from source when it does not.
- **A remote host without a C compiler still gets a terminal.** The session terminal needs
  `dtach` on the host so a shell survives a disconnect, and Walnut compiles it there from source.
  On a host with no compiler the terminal used to refuse to open at all. Walnut now also accepts a
  `dtach` already installed on the host, and when none can be provisioned it opens a plain shell
  marked `Not persistent` with the one command that enables persistence and a Retry. An SSH failure
  during provisioning is reported as an SSH failure, not as a missing compiler, and a failed build
  shows its build log instead of the compiler hint.
- **An npm-installed Claude Code on a remote host no longer fails on a missing Node.js.** The npm
  build is a Node.js script, and the PATH an SSH command sees often has no `node`. The daemon that
  runs under Bun now searches nvm, fnm, volta, asdf and the usual install directories for a working
  Node.js before it spawns `claude`, the same way the binary daemon already did, and when it finds
  none it says so and names the native install command. A missing `node` during a Node-runtime
  daemon start was labelled a Walnut bug; it is now reported as Node.js missing on the host.
- **Host status runs a preflight after connecting** (Claude Code present and which build, Node.js
  when the npm build needs it, a compiler for the terminal) and shows one actionable line per
  missing piece in Settings, with a Check again button. Older daemons without the capability
  simply show nothing extra.
- **Walnut installs what a remote host is missing instead of asking you to.** When the preflight
  finds Claude Code missing (or only the npm build with no Node.js), Walnut runs the native
  installer on the host. When `dtach` is missing it installs the prebuilt one that fits the host;
  only when none fits (or it does not run there) and there is no compiler does it install `gcc`
  and the C headers with the host's package manager under `sudo -n`, then build `dtach`. A
  daemon's refusal counts as a failed fix with the host's own words; a dropped connection does
  not count. Settings shows `Installing ... on <host>...` while that runs. Only when a fix cannot run
  (sudo needs a password, no network) does the line keep its command, now the exact one for that
  host, with the reason. Each fix runs once per host until you press Check again. Turn it off with
  `WALNUT_HOST_AUTOFIX=0`, or per host with `autofix: false` under `hosts.<alias>`. Signing in to
  Claude Code stays yours.
- **Sessions see the PATH your own terminal sees.** The daemon used to put its fallback directories
  (`/usr/local/bin`, `/usr/bin`, ...) ahead of the PATH your shell rc files build, and it read that
  rc PATH inside the environment the server was started from. A Walnut server started from a shell
  with an old Node.js first on PATH therefore handed that Node.js to every session and every MCP
  server the session spawned, and editing `.zshrc` could not win. The login-shell PATH is now
  captured in a clean environment and comes first; the fallback directories follow, then whatever
  the daemon inherited. Trade-off: a host with two `claude` installs now picks the one your shell
  picks.
- **The terminal's fix command matches the host's OS**: `xcode-select --install` on a Mac, the
  yum/apt pair on Linux, all three when the OS is unknown.
- **The folder picker sees a host added in Settings without a page reload**, and a bare word such
  as `work` on a remote host lists matching home folders (`~/workplace`, `~/workspace`) even on a
  fresh install with no session history. Previously a bare word searched history only, so a new
  user typing a folder name on a new host saw "No matches" although the folder existed.

### Added

- **One host problem reads the same everywhere: the home banner, the folder picker, Settings and
  the Start button.** A remote host that cannot be reached, whose Claude Code is outdated or not
  signed in, or whose daemon fell back to another directory, now appears as one row under the
  Claude Code line of the home banner (title `Remote hosts need attention` when only hosts have
  problems), with the host name first, the same sentence Settings shows, and the same action
  (Retry, Check again, Open Settings). The folder picker marks the host's tab with the same dot and
  puts the sentence and action at the top of its list; Settings opens on that host's row from any
  of them. Starting a session on such a host is refused before anything is written (`409`, codes
  `host_unreachable`, `host_not_ready`, `host_off`, `host_removed`) and the draft comes back with
  the sentence and, for an outdated or signed-out Claude Code, a `Start anyway`. Healthy hosts,
  disabled hosts, unsaved drafts and hosts still connecting take no space; a problem that clears
  disappears live; a dismissal is per host, problem and version, and the row returns when the
  problem changes. Routines and the phone launch path get the same refusal, deduplicated per host.
  A test server refuses remote hosts by design and says so in the picker instead of showing red.

- **`open-walnut doctor` prints one paste-ready report for support.** Build and commit (`+dirty`
  for an uncommitted tree), the server's node, port and nice value, which `claude` and `node`
  this machine runs, the login-shell and process PATH, compiler, dtach, SQLite, the provider and
  model, and one line per remote host with its connection, daemon version and preflight. Every
  probe has a deadline and a failed one becomes a warning line. Usernames and hostnames are
  masked by default. The same report is `GET /api/diagnostics` (`?format=text`), a **Copy
  diagnostics** link on the Settings build line, **Copy host diagnostics** on Remote Hosts, and
  part of the bug report.
- **A clean-room remote-host test in CI.** A container that looks like a bare dev box (no compiler,
  no Node.js, an npm-style `claude`, `~/workplace` a symlink) is added as an SSH host, and the real
  daemon connect, folder listing, terminal probe, preflight and session spawn run against it.
  `scripts/onboarding-test/remote-host/run.sh` runs the same thing locally with Docker.
- **Getting Started documents what a remote host needs** (SSH, curl or Bun or Node.js for the
  daemon, Claude Code, optionally a compiler) and what Walnut does when each is missing.
- **Every build says which commit it is.** `open-walnut --version`, `GET /api/config` (`build`),
  `GET /api/system/health` and a muted line at the bottom of Settings carry the version, commit,
  branch and build time (`+dirty` for an uncommitted tree), written by the build only after it
  succeeds. `package.json` moves only on a release, so a checkout of main and the last npm install
  used to be indistinguishable.

### Changed

- **Search reaches the whole document, and a body match can outrank a bare title.** Every indexed
  kind (task, session, note, memory, skill) is now split into passages that each fit the embedding
  model's token limit, instead of a single passage that took only the first 1,400 characters of the
  body. Before this the body was truncated out of the vector entirely for 26% of tasks, 64% of
  sessions, 31% of notes, 74% of memory files and 84% of skills, so a three-month task whose note
  says "iOS" 23 times could not be found by searching for iOS. Passage 0 carries a lead from the
  body whenever there is one, so a document is discoverable by what is in it and not only by its
  title.
- **Ranking gained a body-coverage component**: 0.20 of the keyword score, taken from BM25, applied
  only to queries of three terms or more. FTS5 normalises by whole-row length with constants that
  are not configurable, so no column-weight setting makes a long body outrank an empty stub that has
  the query words in its title, and the length-independent signal has to live outside BM25. Column
  weights are unchanged (title 10, summary 3, note 1, meta 2): rebalancing them was measured and
  cost more on single-word identifier queries than it gained.
- **A search no longer pollutes its own index.** Each Ask Walnut search writes a task and a session
  titled `Search query: <the query>`, which then matched that exact query on a 10x title weight and
  took result slots from real documents. Both are kept out of the index now, and out of the
  title-paraphrase lane, which reads live records rather than the index.
- **A result snippet comes from the region that actually matched**, chosen by term density, instead
  of from the earliest match in `title`, `summary` and `note` joined into one string, where a long
  title always won. Chinese and Japanese queries get a real snippet at all now: snippet terms were
  split on whitespace, so a CJK query matched nothing and fell back to showing the title.
- **The order a search returns is reproducible from the fields it returns.** Results are ranked by
  coverage tier first and score second, but the tier itself was not in the response, so a reader saw
  a row scoring 0.658 sitting below one scoring 0.279 and concluded the ranking was arbitrary. The
  tier the sort used is published as `coveredTermHits` on every row now.

### Upgrade notes

A browser, script or phone on another device that relied on the old private-network waiver now
gets `401 {code: "not_paired"}`. Pair it in Settings > Phones & Cloud (or `walnut device add
<name>`) and send `Authorization: Bearer <token>`; from another computer's browser, forward the
port over SSH (`ssh -L 3456:localhost:3456 <host>`) and open `http://localhost:3456`. A reverse
proxy in front of Walnut must send `X-Forwarded-For`.

The passage layout is versioned, so the first launch after upgrading clears the stored vectors and
re-embeds every document in the background. `search.sqlite` keeps its documents, so nothing has to
be re-read from tasks, notes or transcripts.

- Keyword search is unaffected and at full quality throughout.
- Semantic rescore reports itself as cold, and semantic recall (the extra candidates behind
  cross-lingual and paraphrase queries) is unavailable until the rebuild drains.
- For ~12,000 documents (~85,000 passages) the rebuild took roughly 26 hours on a machine busy with
  other work, measured at 0.93 passages per second, and is several times faster on an idle one.
  Short documents are embedded first, so most of the index is better than it was before the upgrade
  within the first hour.
- Progress is in Settings → Search and in `GET /api/search-index/status`.

Tasks and sessions are indexed on their own events, so an Ask Walnut `Search query: ...` row written
before this upgrade stays in the index until something touches that task or session, or until a full
rebuild.

The phone launch route (`POST /api/v1/sessions/launch`) now answers `409` with `code: host_removed`
for a host that is unknown or disabled, where it answered `400`; the other host refusals
(`host_unreachable`, `host_not_ready`, `host_off`) are new `409` codes. See the API v1 reference.

## [0.4.5] - 2026-09-03

### Changed

- **Settings reorganised so each card is about one thing.** New **Tasks** card (default priority/project, "Quick-add creates tasks in", Task Summary) with Focus Tiers folded under it; **Sessions** is now only the session runtime (idle timeout, permission interception, modes, output mode). Per-host Session Limits moved to **Remote Hosts**, the SDK Session Server switch to **Advanced**, Chat Notifications to **General**, and Text-to-Speech joins dictation under **Voice**. Renamed to stop the collisions: Calendar → **Calendar Accounts**, Permissions → **macOS Access**, Timeline → **Screen Tracking**, Devices → **Phones & Cloud** (Cloud Companion folds under it), Search & Embeddings → **Search**. A **Diagnostics** nav group holds Usage & Costs, Suggestion Accuracy (its own card now), Screen Tracking, and Bug Report. Every section keeps its `#id` deep link.
- The Claude Code provider card drops the duplicate "Protocol" row, and its model list reads Claude Code default / Opus / Sonnet / Haiku instead of "(subscription)", which was wrong on a Bedrock-backed machine.

### Fixed

- The Settings nav highlight now follows the scroll. It attached its scroll listener while the page was still a loading spinner and never re-attached, so it stayed on the first entry no matter how far you scrolled; the nav also scrolls its own list to keep the highlighted entry in view, and the last card lights up at the bottom of the page.

## [0.4.4] - 2026-09-03

### Changed

- Settings section renamed **Ask Walnut (Walnut Agent) Provider** and reduced to two choices: **Claude Code**, or **Walnut custom agent** with the provider list (Bedrock, Anthropic, OpenAI, OpenRouter, Gemini, Ollama) underneath. The explanatory box is gone.

## [0.4.3] - 2026-09-03

### Changed

- **Settings → AI Provider means one thing: what Ask Walnut runs on.** The chat engine (`agent.provider`) now follows the provider instead of being a separate hidden switch: Claude Code → a `claude` session; any other provider → the built-in agent loop calling it directly. The radio writes both fields together; an explicit `agent.provider` in config.yaml is still honored as an advanced override. Before this, picking Bedrock in Settings changed only the background helpers while Ask Walnut kept answering from Claude Code. The banner, the Settings copy, and the engine badge all say "Ask Walnut" now instead of "the chat" or "background work".

## [0.4.2] - 2026-09-03

### Changed

- **Claude Code is the default AI provider for everything.** Ask Walnut already ran on a `claude` session; the background helpers (summaries, titles, subagents, cheap-model calls) now default to the same `claude` CLI whenever it is installed, instead of expecting Bedrock credentials. Saved Bedrock credentials alone no longer decide, so a machine with Claude Code on it runs on Claude Code.
- The `claude-cli` adapter inherits the CLI's own login as-is (Anthropic account, Bedrock via `CLAUDE_CODE_USE_BEDROCK`, or Vertex). It used to strip the AWS environment and force a subscription-only settings override, which made it unusable on Bedrock-backed machines. Concurrent CLI calls are capped (`WALNUT_CLAUDE_CLI_CONCURRENCY`, default 3).
- The first-run banner is one card: "Walnut runs on your Claude Code, signed in with Bedrock (us-west-2)" when the CLI is found, or the install command when it is not. Settings → AI Provider lists Claude Code first, as the default, and shows how the CLI signs in instead of asking for a login.
- `GET /api/system/health` gains `mainProvider`, `mainProviderImplicit`, and `claudeCliAuth`; `GET /api/config/providers` reports `credential_source: cli_<mode>` plus a human `credential_detail` for Claude Code.

### Fixed

- Older Linux (glibc before 2.29) recipe: the Python step now uses `uv python install 3.12` (a static build that runs on glibc 2.17+, no sudo) because the distro Python channel is missing on many hosts; `npm start` prints the same commands.
- The onboarding harness gains an `ssh <host>` target for testing on any machine you can reach, ARM Linux defaults to a Graviton instance type, and CI now runs the `npm install -g open-walnut` route on Linux and macOS next to the checkout route.

## [0.4.1] - 2026-09-03

Onboarding on a machine that is not the maintainer's: every step below was found by installing
Walnut on fresh EC2 Linux boxes and GitHub's macOS runners, on video.

### Fixed

- **`git clone` + `npm start` no longer needs Bun.** `scripts/build-daemon.sh` treats a missing Bun
  as a state, not an error; the version check logs it once and moves on; an ACP-based engine
  (codex, gemini, ...) that needs the worker says so and names the fix instead of failing on a
  missing file. The npm package ships the prebuilt worker as before.
- A busy port no longer starts a second server somewhere else. If the port answers as Walnut, the
  message says "already running, open this address"; if another program holds it, it says so and
  points to `--port`.
- Node older than 22 gets one plain sentence with the `nvm` two-liner (`bin/open-walnut.js`,
  `.npmrc engine-strict`, `prestart`), not a stack trace from an unsupported syntax.

### Changed

- **`sharp` is optional.** Image compression for sessions degrades to sending the picture as-is when
  sharp is not installed (logged once), so an `npm install` never fails over libvips.
- **Older Linux (glibc before 2.29)**: better-sqlite3 has to compile there, which needs Python 3.8+
  and GCC 10+. `npm start` now checks for the built module first and, when it is missing, prints
  the exact install commands for the box (`gcc10-c++`, `python3.8`, the `CC=/CXX=/PYTHON=` line)
  instead of letting the compile fail minutes in with an unrelated error. Recipe in
  `GETTING_STARTED.md`.

### Added

- `scripts/onboarding-test/`: a harness that provisions a throwaway EC2 box (AL2, AL2023, ARM,
  Ubuntu), runs the README route and the npm route as a new user would, records a video, and
  tears the machine down. CI gained an `onboarding` job that does the same on Ubuntu and macOS
  runners with Bun deliberately absent.

## [0.4.0] - 2026-09-02

### Changed

- **Search runs on Walnut's own hybrid index.** Tasks, sessions, notes, memory files and skills
  now live in one SQLite file (`~/.open-walnut/search.sqlite`): a keyword index built on a
  tokenizer that splits `camelCase`/`snake_case`/`kebab-case` identifiers into their parts and
  indexes Chinese as ordered character pairs, plus quantized vectors used only to rescore the
  keyword candidates. Cold interactive search went from seconds to milliseconds, and queries like
  `operator` now find `AcmeEventOperator`, which no configuration of the previous engine could
  do. Embedding models are ONNX presets chosen with `WALNUT_SEARCH_V2_EMBED_MODEL`
  (`qwen3-0.6b` default, `e5-small` for a smaller/faster index); `WALNUT_SEARCH_V2_SEMANTIC=0`
  gives keyword-only search with no model at all.
- Search index maintenance moved to `/api/search-index/*`. `/api/qmd/*` still answers as an alias,
  and the frozen `/api/v1/qmd/status` keeps its path and payload shape for the iOS app.
- **Settings → Search & Embeddings** no longer has a model picker or a download step: the model is
  fetched automatically on first use into `~/.open-walnut/models/`. The panel shows index health,
  per-kind document counts, a rebuild button, and the excluded-folders list.

### Removed

- The `@tobilu/qmd` search engine and everything built on it: four separate index databases, the
  fork-based background indexer, the native GGUF model loader, and the postinstall patches that
  had to rewrite the library's compiled output on every install. Retired `search:` config keys
  (`qmd_model`, `rrf_alpha`, `enabled`) are ignored rather than rejected, so old config files
  keep working.

### Upgrade notes

After upgrading, these are dead weight and safe to delete by hand (Walnut never touches them
again, and nothing recreates them):

```bash
rm -f ~/.open-walnut/{memory,notes,task,session}-search.sqlite*   # old index databases
rm -f ~/.open-walnut/memory-index.sqlite*                        # older memory FTS index, retired with them
rm -rf ~/.cache/qmd                                              # old GGUF model cache
```

Nothing needs to be re-indexed: the new index has been building itself in the background since the
release that introduced it.

## [0.3.0] — 2026-07-16

Walnut goes mobile. **71 commits** since 0.2.0 add a native iOS companion app and the
self-hosted cloud relay that powers it, plus a hardened cloud-exposed surface and a
rebuilt single-timeline session chat.

### Highlights

- **Native iOS companion app** — a SwiftUI app (TestFlight beta) to check tasks, browse
  sessions, and read/edit notes from your phone, with Apple Notes / Apple Reminders-style
  interfaces, QR-code pairing (scan from the console, zero typing), and a live view of any
  machine's Claude Code session with in-app chat.
- **Self-hosted cloud companion** — an optional EC2 relay (AWS CDK infra included) with
  device auth and a versioned `/api/v1` facade that bridges your phone to your machines over
  HTTPS, including a git smart-HTTP endpoint so data-repo sync runs over 443.
- **Single-timeline session chat** — session chat is now one append-only timeline of blocks
  (system events and tool-failure state included), replacing the previous multi-stream view.
- **Hardened cloud surface** — the cloud-exposed bridge tightens CORS and secret exposure,
  with authoritative session-status reconciliation across the direct-connect bridge.

### Added

#### iOS companion app
- Native SwiftUI companion app with a primary-side auto-sync loop.
- QR-code pairing — scan from the web console to connect, no manual tokens.
- Sessions tab: browse and open any machine's session, with transcript tails and a live
  talk / conversation view.
- Tasks tab (Apple Reminders style) and Apple Notes-class WYSIWYG note editing (in-place
  table editing, Format drawer, floating glass accessory bar, keyboard avoidance).
- In-app log capture + auto-upload for TestFlight debugging.

#### Cloud companion & sync
- EC2 cloud companion: CDK infrastructure, device auth, and a read-only `/api/v1` facade.
- Git smart-HTTP endpoint for data-repo sync over 443; task projection export and
  read-only `GET /api/v1/tasks`.
- Cloud direct-connect bridge with authoritative session-status reconciliation.

#### Sessions & focus
- Read-only session projection and a Sessions tab in the task panel.
- Focus Bar state derived from tasks with UI-preferences sync; whole-group drag with a
  floating stacked preview and target-tier highlight.
- ACP-dialect id threading (msgId / messageIds / seq) and a stream-convergence sentinel
  with post-compact usage re-seed.

#### Memory & skills
- Bounded global memory with a unified skill system.

### Changed
- Session chat rebuilt as a single append-only timeline of blocks.
- Default-model config dropped — "Auto" now means no `--model` flag.
- History view delivers system events and tool-failure state; CLI-injected
  task-notification echoes are hidden from the main chat.

### Fixed
- **Security:** hardened the cloud-exposed surface (bridge, CORS, secret exposure) and
  scrubbed PII test fixtures and an internal proxy codename.
- iOS chat freeze after the first reply (stall watchdogs + queued SSE event); 90s bridge
  flap eliminated for fast conversation open.
- Idle-debt conservation so a late companion idle can't complete the next turn.
- Atomic JSON writes rename within the target dir (fixes `EXDEV` on Linux tmpfs).
- Cloud mode no longer lazy-inits the QMD store on search/index-status; per-note semantic
  embedding gated off in cloud mode.
- README star-chart embed fix.

## [0.2.0] — 2026-06-25

The first major update since the initial release: **503 commits** that turn Walnut
from a task-and-session dashboard into a full AI-native workspace — a Notion/Obsidian-class
notes vault, a resilient remote-session daemon, live workflow visualization, per-session
diff review, and zero-config onboarding.

### Highlights

- **Notes vault** — a Notion/Obsidian-class multi-file notes system with a TipTap WYSIWYG
  editor, wiki-links, tables, image paste, attachments, slash commands, and hybrid
  (semantic + keyword) search. The agent reads and writes your notes as first-class context.
- **Per-session diff review** — a GitHub-style "Changed" view for every session: review
  exactly what the agent changed, leave line-range comments, and reply inline.
- **Live workflow visualization** — dynamic multi-agent workflows render as a real-time
  phase flow-graph with per-subagent drill-in and full transcripts; reconstructed on reload.
- **Resilient remote-session daemon** — a new transport architecture (bun binary + SSH
  tunnel + FIFO) keeps remote Claude Code sessions alive across tunnel/daemon crashes,
  with chunked auto-deploy that survives corporate SSH proxies.
- **Zero-config onboarding** — unified credential resolver auto-detects Bedrock/Anthropic
  credentials from config, `settings.json`, env, and `~/.aws`; three setup paths get you
  running out of the box.
- **Multi-conversation agents** — each agent now has multiple independent conversations
  (fresh context per tab) with automatic knowledge distillation into agent memory.

### Added

#### Notes & Knowledge
- Notion/Obsidian-class notes editor: WYSIWYG (TipTap), wiki-links, tables, image paste,
  per-line Tab indent, paste-URL-as-hyperlink, and file attachments.
- Multi-file notes page with an Obsidian-like folder tree, drag-to-move, breadcrumbs,
  and in-tree reveal/locate.
- Hybrid notes search (semantic + keyword) with relevance bands.
- Slash-command panel in notes — `/task` inserts clickable task references.
- Global notes section with autosave; unified Markdown editor shell across all surfaces.
- Notes context injected into the main agent + a context inspector UI.
- Repository environment memory layer and working-memory scratchpad.

#### Sessions
- Per-session **Changed view**: GitHub-style diff, line-range drag comments, persistence,
  and three compare modes with an explanatory schematic.
- **Dynamic-workflow visualization**: live phase flow-graph, per-subagent drill-in,
  collapsible/full-screen panel, transcript lazy-loading, and reload reconstruction.
- Resilient remote-session daemon: bun-based transport, source-deploy fallback, graceful
  upgrade, and chunked auto-deploy for SSH-proxy environments.
- Embedded terminal in the session panel (persisted via `dtach`).
- VS Code-style file explorer + file intelligence (Edit diff view, clickable paths, FileViewer).
- Quick Start session panel, instant session switching (client-side history + stream cache),
  session retry, and `/session` command with fuzzy path picker and live SSH auto-complete.
- Two-panel session layout by default, draggable divider, panel count selector, pin-to-right.

#### Tasks & Focus
- 3-tier pinned system — **Focus / Next / Satellite** (+ Wait tier) with drag-to-pin/reorder.
- Lightweight virtual task groups (fork + manual multi-select + agent tool).
- Fork-in-Walnut with multi-level child task nesting and AI-generated fork titles.
- `HUMAN_VERIFIED` and `POST_WORK_COMPLETED` task phases; phase pickers with ⚡ indicators.
- Sprint as a first-class citizen (query filter, REST API, interactive picker).
- Quick Add, date pills/pickers, focus-override, cross-source task migration.

#### Agent & Models
- Multi-conversation per agent + on-demand agent creation + memory distillation.
- Opus 4.8 added and set as the default model; catalog-driven model resolution with
  adaptive thinking support and per-provider model catalogs.
- New agent tools: `ask_question`, `pin_task`, `files_glob`/`files_grep`, unified `files_*`
  URI-addressed tool group.
- Execution / Plan mode toggle in the main chat; Claude Code Teams tab UI.
- Skills page — browse, search, edit, enable/disable skills (local + remote discovery).

#### Onboarding, Settings & Providers
- Zero-config onboarding via a unified credential resolver (Bedrock auto-detect).
- AI Providers settings with a catalog UI, active selector, provider adapters, Ollama
  dynamic models, and Tavily web-search support.
- Auto-save settings sections (manual Save removed).

#### Voice & Observability
- Speech-to-Text with a mic button on all text inputs; system-audio capture; whisper-server
  daemon engine with VAD, prompt biasing, and an expanded model catalog.
- Forensic observability layer: wide-event recorder, invariant engine, auto-incidents,
  and session self-report.
- In-app notification store, toaster, and error bridge.

### Changed
- Renamed brand from **Walnut** to **Open Walnut**.
- Consolidated task-row actions into a kebab menu; unified pill-style action buttons and SVG icons.
- Simplified `TodoPanel` (View dropdown + status dots) and session-panel headers.
- URL state sync — UI layout encoded into the URL for deep linking.

### Performance
- Real-token compaction gate fixes the "context never converges / hits 1M" failure.
- Lazy-load subagent content (fixes 40s session loading); CSS-promotion full-screen with
  zero re-mount.
- Event-bus interest set skips global subscribers on high-frequency events (fixes event-loop
  starvation); write-invalidated read cache + slimmer task payloads (15s timeouts → tens of ms).
- Async task operations with optimistic updates; deferred Markdown serialization.

### Fixed
- 246 fixes spanning session status correctness (false-zombie kills, fake `session:error`,
  mid-turn QUEUED stalls, premature idle completion), notes flicker/drag duplication,
  daemon reconnection and replay, STT mic detection, and many UI papercuts.

## [0.1.0] — 2026-03-08

First public release: a Personal AI powered by Claude.

- Claude Code Web UI: spawn, monitor, and chat with sessions from a real-time dashboard.
- 4-layer task hierarchy (Category → Project → Task → Subtask) with a 7-phase lifecycle.
- AI agent with 30+ tools (tasks, memory, sessions, search, cron, coding).
- Persistent memory system (SQLite FTS5 + BGE-M3 embeddings).
- Multi-session orchestration, local-first storage, self-hosted, CLI + Web, heartbeat,
  cron jobs, plugin system, and git-sync.

[0.3.0]: https://github.com/EvanZhang008/open-walnut/releases/tag/v0.3.0
[0.2.0]: https://github.com/EvanZhang008/open-walnut/releases/tag/v0.2.0
[0.1.0]: https://github.com/EvanZhang008/open-walnut/releases/tag/v0.1.0
