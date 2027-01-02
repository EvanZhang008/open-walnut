/**
 * Browser-safe registry. An experiment changes no default until it graduates. One that graduates
 * by its default (`default: true`) keeps its switch, so a person can still turn it off; a stored
 * choice (true or false) always wins, and an older release reads the unset switch as off.
 */
export const EXPERIMENTAL_FEATURES = [
  {
    id: 'leader_status_follows_workers',
    category: 'teams',
    name: 'Leader status follows workers',
    description: 'Show Working while any worker works, Waiting while all open workers wait, and To read when every worker has finished. Requests that need you keep priority.',
    summary: 'A leader\'s status shows what its workers do: Working, Waiting or To read. Requests that need you come first.',
    default: false,
  },
  {
    id: 'leader_hears_outside_direction',
    category: 'teams',
    name: 'Leaders hear when another leader directs their worker',
    description: 'When Main, a VP or another lead gives a worker direction directly, the worker\'s own leader gets one Walnut notice at once: who, what and the request id.',
    summary: 'A worker\'s leader hears at once when another leader gives that worker direction.',
    default: false,
  },
  {
    id: 'stopped_target_goes_up',
    category: 'teams',
    name: 'A message to a stopped session goes to the task above',
    description: 'When a task writes to another task whose session is stopped by an error Walnut cannot wait out (its model endpoint is down, or its Claude Code is too old for its model), the message goes to the nearest working task above it (its lead, its VP, then Main), and the stopped task never gets it. "Every experiment on" does not turn this on: it changes where agents\' messages go, so it keeps its own switch. Off: the message goes to the stopped task, as before, and is read once its turns work again; the sender is told either way.',
    summary: 'A message to a task stopped by an error goes to the nearest working task above it.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'usage_task_breakdown',
    category: 'notes',
    name: 'Task costs by day, week or month',
    description: 'On Usage & Costs, open a task in Most expensive tasks to see what it cost each day, week or month of the period.',
    default: false,
  },
  {
    id: 'chat_save_for_later',
    category: 'chats',
    name: 'Save for later in session chats',
    description: 'A "Save for later" item in the Send menu puts the words aside instead of sending them. Saved messages wait above the composer in one line (how many, and the first one); open it to send one, edit, delete or send them all. They never go out until you send them: Stop, a restart or a reconnect never touches them.',
    summary: 'Put a message aside and send it yourself later; several can wait.',
    default: false,
  },
  {
    id: 'chat_reading_split',
    category: 'chats',
    name: 'Reading split in session chats',
    description: 'Read a message on top while you ask below: "Send in split" in the Send menu, and "Read in split" on a message (its hover strip and its right-click menu). The pane on top keeps its place while the chat below goes on.',
    summary: 'Read a message in a pane on top of the chat while you keep asking below.',
    default: false,
  },
  {
    id: 'chat_glass_edges',
    category: 'chats',
    name: 'Glass edges in session chats',
    summary: 'A session chat scrolls on behind its header and the box you type in, which turn to frosted glass.',
    description: 'A session chat scrolls on behind its header, Tree Mode\'s path bar, the threads line above the chat and the box you type in, which turn to frosted glass the text shows softly through, with no hard line where the text meets them. At rest the newest line still ends above the box, and the scroll bar still stops where the box and the header begin. Off: the chat ends at a straight edge above the box, as before. On the phone, the chat scrolls on behind the box you type in the same way.',
    default: false,
  },
  {
    id: 'stable_chat_scrollers',
    category: 'chats',
    name: 'Session chats keep their scroll box',
    summary: 'A session switch keeps the chat\'s scroll box.',
    description: 'When a panel shows another session (a pick in the chat spot, the Org page, a Notes tab, a Home column that takes the place of the one it replaces), the chat\'s scroll box and the boxes around it stay the same page elements and only their contents change. The Mac app then keeps one scrolling layer per box instead of leaving one behind, with its picture memory, every time you switch. Off: every switch builds the chat\'s scroll box again, as before.',
    default: false,
  },
  {
    id: 'chat_render_window_bound',
    category: 'chats',
    name: 'Lighter long session chats',
    summary: 'A long session chat keeps only the turns around where you read, so it stays light.',
    description: 'A session chat you read away from its newest message keeps about 500 rows around where you read: "Load earlier turns" opens older turns as before, and the turns far below drop until you scroll back down to them, where they come back in order. A long history read from its start then stays light, also in the Mac app. Off: every turn the chat opened stays drawn until you leave it.',
    default: false,
  },
  {
    id: 'chat_reader_anchor',
    category: 'chats',
    name: 'Session chats keep the line you read',
    summary: 'When something above the line you are reading changes height, that line stays where it is.',
    description: 'When you read a session chat away from its newest message, the line you are reading stays still while things above it change height after they appeared: a thread card that gains replies, a picture that finishes loading, a code block that finishes formatting, hidden lines shown later. Right after you click a button or a link in the chat, what you clicked stays under the pointer instead. Nothing is corrected while the chat is scrolling. Off: only some of these changes keep your place, as before.',
    default: false,
  },
  {
    id: 'chat_send_keeps_place',
    category: 'chats',
    name: 'A send keeps your place',
    summary: 'A message you send while reading earlier in a conversation leaves it where you read.',
    description: 'When you send a message while reading earlier in a conversation, the conversation stays where you read instead of going to its newest message: a session chat (every page of Tree Mode too), a letter\'s conversation, a review card\'s conversation and the quick bar\'s answers. The phone\'s chats and session chats do the same. At the newest message, a send still shows what you sent and its answer. A quote you put in the composer leaves the chat where you read too. Your own scroll takes you to the newest message, and so does the arrow at the bottom of a session chat or of a phone chat; the arrow carries a red dot while a message you sent from earlier was not sent. Off: every send goes to the newest message, as before.',
    default: false,
  },
  {
    id: 'phone_session_page_copy',
    category: 'chats',
    name: 'Session chats open at once on the phone',
    summary: 'A session chat you opened before shows its messages the moment you tap it, then catches up.',
    description: 'On the phone, a session chat you opened before shows the messages it had when you left it the moment you tap it, instead of a blank page while the Mac answers (half a second to two seconds for a long session). The newest messages then come in from the Mac as before, and nothing you read moves while they do. The phone keeps a copy of the last 200 messages of each chat you opened, up to 24 MB in all, and forgets them when you disconnect it. Off: every session chat waits for the Mac before it shows a message, as before.',
    default: false,
  },
  {
    id: 'chat_hidden_parts',
    category: 'chats',
    name: 'Hidden parts shown in session chats',
    summary: 'What Walnut hides in a session chat shows where it was written, in its own colour.',
    description: 'What Walnut hides in a session chat shows where it was written, in its own colour: the lines an agent writes for Walnut (the tasks line, the turn-end marker, the status report) stay at their place in its reply, while it is written and after, and a run of thread lines (card lines) is one line there that opens to them, a turn that only acknowledged a note opens to the marker itself, and what is long is one line that opens in place: the hints Walnut sent with a message of yours, under it, a reply sent back for its language, above its rewrite, and beside the message they stand by the lines no chat draws: a note Walnut wrote for the agent alone, and the engine\'s own bookkeeping (a turn\'s duration, hook summaries, background task notices, its state lines counted). A line the model does not see is duller, the rest keep the hidden colour. A switch under this one keeps the engine\'s lines or shows only what Walnut hides, and one under that leaves out the lines the model does not see. A way to check what an agent wrote and what Walnut added. Copying a reply still copies only its words. With it on, the "Hidden by Walnut" fold under a reply is not drawn: its lines are in place. Off: the chat shows only the words, as before.',
    default: false,
  },
  {
    id: 'thread_id_links',
    name: 'Thread ids open their thread',
    description: 'A thread id written in a reply, a message, a thread card or a letter (th-..., or [words](thread:th-...)) is a link: a click opens the Threads view of the task that holds it, at that card, a closed one too. An id no thread has stays plain text and a click says so. Off: thread ids are plain text, as before.',
    summary: 'A thread id written in text is a link that opens that thread in its task\'s Threads view.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_ref_cards',
    name: 'Threads of other tasks show in the chat',
    summary: 'A reply that names a thread of another task shows that thread as a card under it, and a click opens it there.',
    description: 'In the chat of a task that keeps Threads, a reply that names a thread of another task (a subtask\'s, by its th- id) shows that thread as a card under it: its title, state, the task it is from and its latest answer, with Reply and Acknowledge as on the other thread cards. Your reply goes to the task that owns the thread. A click on a thread id in the chat opens its card right there instead of leaving for that task; the task name on the card opens the task. Off: the chat and its thread links are as before.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'router_tidies_noise_mail',
    category: 'mail',
    name: 'Mail router tidies noise',
    description: 'When a mail router judges an email to be noise, Walnut marks it read and moves it from the inbox to the archive. Nothing is deleted or sent, and its recorded reason says what was done.',
    summary: 'Mail the router judges to be noise is marked read and archived. Nothing is deleted or sent.',
    default: false,
  },
  {
    id: 'isolated_workspace_by_default',
    category: 'code',
    name: 'Code tasks start in an isolated workspace',
    description: 'Each new code task gets its own copy of the code, so two tasks never edit the same files. It applies when the task\'s folder is in a git repository (the copy is a git worktree) or a workspace plugin manages it. A project\'s own settings can turn it on or off for that project.',
    summary: 'A new code task in a git repository gets its own copy of the code, unless its project turns this off.',
    default: false,
  },
  {
    id: 'task_pods',
    category: 'code',
    name: 'Coding tasks run in your Kubernetes cluster',
    description: 'A new coding task on a repository you chose gets a pod of its own in a cluster you set up, instead of sharing one machine with the others. The pod sleeps when nothing runs on it, wakes when you or an agent write to the task, and goes, with its disk, two days after the task is done, once nothing on it would be lost. At most as many pods as you allow are awake, and none opens past your monthly amount. "Every experiment on" does not turn this on: machines in a cluster cost money, so it keeps its own switch.',
    summary: 'A new coding task on a chosen repository runs in a pod of its own, which sleeps when idle. Costs money.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'workspace_fresh_base',
    category: 'code',
    name: 'New code tasks start from the newest main',
    description: 'When a code task gets its own copy of the code by default, the copy starts from the newest main of that repository on the machine: the main of the folder\'s own checkout, or of another checkout of the same repository there whose main is newer (one earlier tasks\' copies were made from, or the project\'s folder). A folder on a branch built on that main keeps its branch. Off: the copy starts from whatever the folder has checked out, as before. A base branch you pick yourself always wins.',
    summary: 'A code task\'s own copy of the code starts from the newest main of its repository on that machine.',
    default: false,
  },
  {
    id: 'apps_stay_open',
    category: 'screens',
    name: 'Open apps stay on the sidebar',
    description: 'An app you open keeps a row on the sidebar until you close it, wherever you go next. A plugin app is pinned on the sidebar only when you pin it, never by itself when it is installed. The Apps page shows the apps you used recently and the ones you pinned there, to open again in one click.',
    summary: 'An app you open keeps a row on the sidebar until you close it.',
    default: false,
  },
  {
    id: 'apps_home',
    category: 'screens',
    name: 'Apps as a home screen',
    description: 'The Apps page shows everything installed together, built-in apps and plugins, as icons or a list, opening on the ones you used recently. Each app has one Open button and one menu; the Store beside it holds what you can add and your sources.',
    summary: 'The Apps page shows built-in apps and plugins together, opening on the ones you used recently.',
    default: false,
  },
  {
    id: 'quiet_rail',
    category: 'screens',
    name: 'Fewer icons on the sidebar',
    description: 'Tasks, Routines, Passwords and Calendar leave the sidebar and open from the Apps page instead. Each keeps its address and its links; turn its switch on in Apps to put it back on the sidebar.',
    summary: 'Tasks, Routines, Passwords and Calendar leave the sidebar and open from the Apps page instead.',
    default: false,
  },
  {
    id: 'router_chat_sources',
    category: 'mail',
    name: 'Router reads chat messages',
    description: 'On: new chat messages (Slack) go to the router that reads your mail, which passes each one, with its link, to the task or VP that owns it. Direct messages, mentions and watched channels count; Router settings can filter each chat account. Off: the chat plugin writes its own letters, as before.',
    summary: 'New Slack messages go to the router that reads your mail, which passes each to the task or VP that owns it.',
    default: false,
  },
  {
    id: 'router_wechat_source',
    category: 'mail',
    name: 'WeChat router',
    description: 'On: new WeChat messages from a WeChat plugin go to a WeChat router of their own (it appears under Routers on the Org page), which passes each one to the task or VP that owns its subject. Direct messages and unmuted groups count by default; Router settings can change which chats it reads. It only reads: it never replies for you. Off: WeChat messages stay in WeChat, as before.',
    summary: 'New WeChat messages go to a WeChat router, which passes each to the task or VP that owns it. It never replies.',
    default: false,
  },
  {
    id: 'plugin_ai_configure',
    category: 'agents',
    name: 'Configure plugins with AI',
    description: 'A "Configure with AI" button on each plugin\'s page in Apps opens a chat beside it: say what to change and Walnut changes the plugin\'s settings, which the page shows at once. Any chat can configure a plugin the same way, with this switch on or off.',
    summary: 'Adds Configure with AI to each plugin\'s page: say what to change and Walnut changes its settings.',
    default: false,
  },
  {
    id: 'payments_always_ask',
    category: 'agents',
    name: 'A step that pays always asks',
    description: 'With approvals off, an agent\'s browser step that buys or pays (a Pay, Buy or Place order button, a form with card details) still waits for your yes. Everything else goes ahead and is listed under Approvals.',
    summary: 'With approvals off, an agent\'s browser step that buys or pays still waits for your yes.',
    default: false,
  },
  {
  id: 'drawing_app',
  category: 'screens',
  name: 'Drawing app',
  description: 'An editable hand-drawn whiteboard saved in Notes, as an app and beside a session.',
  default: false,
},
  {
    id: 'voice_conversation',
    category: 'voice',
    name: 'Voice conversation',
    description: 'A Talk button in a session\'s chat box: speak, and a pause sends what you said; the answer comes back as a short spoken reply read aloud (the full answer stays on screen), and talking again stops it. A local voice reads it, unless you choose ElevenLabs in Settings > Voice, which is then sent the text it reads. On the phone, voice mode listens on its own once it is on: a pause sends what you said, the words show in the box as they are heard, the answer is read from its first sentence while it is still written (the words being read show above the mic), a tap or Stop cuts it short and the session hears where, and it listens again after the answer.',
    summary: 'Adds a Talk button to the chat box: speak, pause to send, and hear a short spoken answer.',
    default: false,
  },
  {
    id: 'voice_talk_over',
    category: 'voice',
    name: 'Talk over the voice',
    description: 'On the phone, hands-free voice mode keeps the microphone open while it reads an answer, with the phone\'s own voice taken out of what it hears: start talking and the voice stops, and the session hears where you cut in. Needs Voice conversation on. Off: tap the mic or Stop to cut in.',
    summary: 'On the phone, talking over the voice stops it and records you.',
    default: false,
  },
  {
    id: 'voice_answer_dip',
    category: 'voice',
    name: 'The voice dips when it hears you',
    description: 'In a browser that takes its own sound out of the microphone (Chrome), voice mode turns the answer it is reading down for a moment when the microphone hears the beginning of a sound. When it is you talking, you are heard sooner and the answer stops; when nothing follows, the answer is back at its level within a second. Other browsers and this device\'s own voice read as before. Needs Voice conversation on. "Every experiment on" does not turn this on: it changes how every answer sounds, so it keeps its own switch. Off: the answer is read at one level, as before.',
    summary: 'In Chrome, the voice dips for a moment when the mic hears something, so talking over it is heard sooner.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'voice_answer_beside',
    category: 'voice',
    name: 'Answer by voice while a step runs',
    description: 'When you talk to a session in voice mode while it runs a long step (a build, a test), it answers you in a sentence or two without waiting for that step to end. The step goes on, the words stay in the chat, and the session knows what it said. Each such answer is one more model call over the session\'s whole context. Needs Voice conversation on. "Every experiment on" does not turn this on: it costs more, so it keeps its own switch. Off: it answers once the step ends, as before.',
    summary: 'In voice mode, a session answers you right away even while a long step runs. Each answer costs one more model call.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'voice_central',
    category: 'voice',
    name: 'Talk to the CEO from Chat',
    description: 'On the phone, the voice key of the Chat page opens voice mode in the CEO\'s own session, which knows every task, instead of starting a new Ask Walnut. Each thing you say carries what needs you, what is being worked on and what waits, so the CEO answers at once. While the CEO is busy the phone says it got your words. A task\'s report is read aloud when it finishes with Walnut in front of you; one that came while you were away waits for your tap. Needs Voice conversation on. Off, or with no CEO session yet: the key starts an Ask Walnut as before. "Every experiment on" does not turn this on: it changes which session the key opens, so it keeps its own switch.',
    summary: 'The phone\'s Chat voice key talks to the CEO, who answers from what every task is doing and reads you their reports.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'voice_wait_repeats',
    category: 'voice',
    name: 'Repeat the waiting sound in voice mode',
    description: 'What you hear while voice mode waits for the session. On: two soft low notes sound together, up to five times in about a minute, with a longer silence each time. Off: one soft low note, then silence. Needs Voice conversation on. After a long wait with this on, talking over the answer can be heard later. "Every experiment on" does not turn this on: it changes what every wait sounds like, so it keeps its own switch.',
    summary: 'On: two soft notes sound up to five times while voice mode waits. Off: one soft note, then silence.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'voice_stop_word',
    category: 'voice',
    name: 'Say "stop" over the voice',
    description: 'In a browser that takes its own sound out of the microphone (Chrome), voice mode also listens for a short word said alone while it reads an answer: "stop", "wait", "pause" and the like, in English or Chinese. The page takes the answer it plays out of a second, unprocessed stream of the same microphone, the speech engine on your own machine reads each short sound that is left, and only a word that asks to stop cuts the answer; a cough or a key press stops nothing. Nothing of it is kept, and nothing is sent to a hosted speech service. It needs a speech engine of your own (not a hosted one) and a voice read through the page (not the device\'s own voice); without them the word is not heard, and the voice keys say so. The iPhone app follows this switch too and hears the word its own way. Needs Voice conversation on. "Every experiment on" does not turn this on: it opens a second microphone stream, so it keeps its own switch. Off: a word that short is not heard over an answer, and you stop it with a tap or by saying a whole sentence.',
    summary: 'In Chrome and the iPhone app, saying "stop" alone over the voice stops it.',
    default: false,
    ownSwitchOnly: true,
  },
  {
  id: 'drawing_narration',
  category: 'screens',
  name: 'Record a walkthrough of a drawing',
  description: 'A Record button in the Drawing app: talk while you draw, and Walnut keeps each sentence with the time you said it and the shapes you drew, selected or pointed at then, so the drawing\'s assistant knows which part you meant (for example which table you called the core table).',
  summary: 'Adds a Record button to the Drawing app: talk while you draw, and its assistant knows which part you meant.',
  default: false,
},
  {
    id: 'agent_window_hides_while_sharing',
    category: 'agents',
    name: 'Hide the agent window while you share your screen',
    description: 'While this Mac shares or records its screen (a meeting app sharing a window, an app or the whole screen), the browser on this Mac keeps Walnut\'s agent window minimized, so an agent\'s pages never show in the share. It stays minimized after the share: open it from the Dock.',
    summary: 'While this Mac shares or records its screen, the agent window stays minimized, so agents\' pages never show.',
    default: false,
  },
  {
    id: 'service_launcher',
    category: 'hosts',
    name: 'A launcher keeps each host\'s Walnut server running',
    description: 'Each remote host runs its Walnut server under a small launcher script (systemd, launchd or cron starts it): it restarts the server when it exits or stops answering, tries each new version first and puts the previous one back when the new one does not start or keeps failing in its first 15 minutes. Settings shows each host\'s current version, the one it would go back to, and the last put-back. With it, each host that runs this Walnut\'s server there also runs its sessions in that same Walnut service; hosts.<name>.service_offer: false in the config keeps one host on two programs. On unless you turn it off. Off: hosts keep their plain service, and one that has the launcher gets the plain service back at its next update.',
    summary: 'A launcher restarts each remote host\'s Walnut server when it stops, and puts the old version back if a new one fails.',
    // On by default since the one-service experiments were proven (docs/plan/one-service-every-host.md); a stored false keeps it off.
    default: true,
  },
  {
    id: 'host_call_entry',
    category: 'hosts',
    name: 'A host\'s calls go through its own Walnut, also while this computer answers',
    description: 'On a host that runs its own copy of Walnut, a session or plugin job started there from now on sends its Walnut calls straight to that copy, whether or not this computer is there, instead of through the host\'s local session socket; and a message between two sessions on that host is delivered by that copy while this computer answers too, in place of the socket. Sessions already running keep the socket, and a call falls back to it (and a message to this computer) whenever the host\'s copy cannot take it. The answers are the same either way. On unless you turn it off. Off: every call goes through the host\'s local session socket, as before.',
    summary: 'Sessions on a host that runs its own Walnut send their calls to that copy, also while this computer answers.',
    // On by default since the one-service experiments were proven (docs/plan/one-service-every-host.md); a stored false keeps it off.
    default: true,
  },
  {
    id: 'service_without_copy',
    category: 'hosts',
    name: 'Small hosts run the one Walnut service, without a copy of your data',
    description: 'A Linux host with too little memory or disk for a copy of your data, or one whose Walnut you turned off, runs the one Walnut service anyway: it runs and keeps its sessions and their writes while this computer is away, but keeps no copy of your data, opens no port and has no console. While this computer is away, its sessions read their own tasks, Boards and requests there; anything else waits for this computer. It needs about 170 MB of memory there, against about 80 MB for a Walnut server that only runs sessions. Needs the service launcher. Off: such a host runs a Walnut server that only runs sessions, as before. "Every experiment on" does not turn this on: it changes what runs on your other computers, so it keeps its own switch.',
    summary: 'Small Linux hosts, and ones you turned off, run the Walnut service with no copy of your data, no port and no console.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'change_status',
    category: 'code',
    name: 'Change status in link tags',
    description: 'A task\'s change links (pull requests, code reviews, commits) show how far each got inside its link pill: in review, approved, merged, deploying, deployed or blocked. Click the pill for the review and every deploy stage; Walnut tells the task\'s session when a change is approved, fails, is blocked or finishes deploying.',
    summary: 'Link pills for pull requests, reviews and commits show how far each got: in review, approved, merged or deployed.',
    default: false,
  },
  {
    id: 'threads',
    category: 'chats',
    name: 'Threads',
    description: 'Threads file what you ask the CEO, a VP or a task one thread per subject, each with its own card beside the chat and on the Org page. They are still being built and change often. Off: nobody keeps Threads, the CEO and the VPs included; they keep their Brief and what needs you, and every part of Threads stays off. On, its parts come on together as one set; they have no switch of their own in Settings, and each can still be set in config.yaml (experimental.<id>). Threads you already have stay on disk and come back when you turn this on. It reads as on where "Every experiment on" or any Threads experiment was already turned on.',
    summary: 'Early preview: your requests as cards, one per subject. Off: a plain chat, and your threads are kept.',
    default: false,
  },
  {
    id: 'task_threads',
    name: 'Threads for every task',
    description: 'Every task keeps Threads, not only the leads: what you ask a task is filed one thread per subject, and its session sees them. A task\'s rows also carry its lines: what it asks of you, does and waits on at once, each with its own state. Turn Threads off for one task in its menu.',
    summary: 'Every task keeps Threads, not only leads: what you ask a task is filed one thread per subject.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_modes',
    name: 'Threads modes: off, on, threads only',
    description: 'A Threads row in the session box\'s + menu sets how a task keeps your requests: Off (a plain chat, its threads kept for later), On (the chat with its threads beside it) or Threads only, where the session page is its threads: a list of them and the one you opened, the box files each message under its subject and the agent\'s answers update the threads instead of the chat.',
    summary: 'Pick Off, On or Threads only for a task\'s Threads from the + menu; Threads only turns its page into its threads.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'pure_leader',
    category: 'teams',
    name: 'Pure leader',
    description: 'A Pure leader row in the session box\'s + menu and in the draft that makes a task or session, for any task but Main, a VP or an ask: Auto (the default: on while the task has 3 or more subtasks, one still open), On or Off. On, the task plans, splits and hands the work you gave it to subtasks. When it needs a fact it asks the subtask that owns it, else has a read-only subagent answer one question, and looks itself only as the exception; it has each piece verified before it tells you it is done. Off, the task works as before, however many subtasks it has.',
    summary: 'Pure leader, Auto, On or Off: a task with 3+ subtasks, or one you turn On, plans, hands on and has it verified.',
    default: false,
  },
  {
    id: 'threads_sqlite',
    name: 'Threads in a database',
    description: 'Threads are kept in a database (org/threads.sqlite) instead of one file per task, so reading and changing one stays quick however many threads a task keeps. The first time it is on, the files are copied to a backup and moved in only when every thread reads back the same. Each task\'s threads file is still written within a minute of a change, so turning this off or going back to an older Walnut keeps every thread. It is not part of Threads when you turn them on, since it is a storage format, not a behaviour: it is set in config.yaml (experimental.threads_sqlite) or by "Every experiment on".',
    summary: 'Threads are kept in one database, so they stay quick however many a task has. Turning it off loses nothing.',
    default: false,
    inThreadsSet: false,
  },
  {
    id: 'threads_pop_up',
    name: 'Threads pop up to the leaders',
    description: 'A thread of a task that waits on you also shows on the Threads of the tasks above it, its VP and Main: the same card, kept once by the task doing the work. Your reply on it at any level goes straight to that task, and the ones above get one line with their next message instead of a wake. Handing a thread over moves it instead of copying it.',
    summary: 'A thread that waits on you also shows on the leaders above its task, and your reply there goes to that task.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'action_needed_everywhere',
    category: 'teams',
    name: 'Action needed in sessions',
    description: 'What a task needs from you (an approval, a question, a letter, a choice) also shows in a strip under its session\'s title bar. It is the same item as on the task\'s row: answer or snooze it in either and it goes from both.',
    summary: 'What a task needs from you also shows in a strip under its session\'s title bar.',
    default: false,
  },
  {
    id: 'top_thread',
    name: 'The first thread above the chat',
    description: 'A chat whose task keeps Threads (Main, a VP, a lead, or a task with Threads on) shows the first of its Threads above the chat, the same card as in Threads with its own reply box: "1 / 16" and the arrows step through every one, the newest first. Hide it to one line that counts them; Show brings it back. Asks that are not threads yet, like a permission prompt, still show above it.',
    summary: 'A chat that keeps Threads shows the first one above the chat, with its own reply box and arrows to step through.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'org_leaders',
    category: 'teams',
    name: 'Directors under each VP',
    description: 'On the Org page and in the Org chart, a VP gets one line under it, "6 directors", folded. A Director is a task that leads its own team, or any task you made one. Open the line to see them by project and the Directors under each; right-click one to take it off, add one with "+ New Director", or make any task one from its menu (Team). Settings → Org picks the layout. Every fold stays as you left it.',
    summary: 'On the Org page, each VP gets a folded line with the Directors under it, by project.',
    default: false,
  },
  {
    id: 'reply_thread_line',
    name: 'Show which thread a message is about',
    description: 'In the chat of Main, a VP, a lead or a task with Threads, a small gray line under each message you send names the thread Walnut filed it under, and the same line under the answer names that thread and the task it is about. Click the line to open that thread. A message that arrived no longer says Delivered.',
    summary: 'A small gray line under each message names the thread it was filed under. Click it to open that thread.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'reply_turn_threads',
    name: 'Link a reply to the threads its turn wrote',
    description: 'With the thread line on, a reply whose turn wrote one of your threads (a new thread, a new summary, or a move to answered or needs) shows a line under it for each such thread, also when you did not start that turn. Click a line to open that thread.',
    summary: 'A reply shows a thread line for each thread its turn wrote, also in a turn you did not start.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'project_first_start',
    category: 'code',
    name: 'Start new tasks from a project',
    description: 'A new task asks one question, "Work in": a project or a folder. A project that knows where its code comes from (a git checkout, or a workspace plugin with its list of packages) and its host gives every new task a fresh isolated workspace from there, and removes it once the task is done and its work is merged. A folder is tagged with the project whose code it holds, which offers a fresh workspace instead. Projects without a code source, and the Inbox, work in a folder.',
    summary: 'A new task asks where to work: a project or a folder. A project with a code source gives it a fresh workspace.',
    default: false,
  },
  {
    id: 'notes_unified',
    category: 'notes',
    name: 'Notes and artifacts in one tree',
    description: 'Your notes and what Walnut\'s agents keep live in one folder, by project: each project gets its notes, skills, task memory and drawings in artifacts/projects/<project>/, and what belongs to no project sits at the top (notes, skills, memory, drawings). Turning it on moves your notes there at the next restart (a byte-for-byte checked copy first, the old folders kept whole as a backup); turning it off moves everything back. Old note paths keep opening.',
    summary: 'Your notes and what agents keep live in one folder, by project. Switching moves your notes at the next restart.',
    default: false,
  },
  {
    id: 'letters_as_threads',
    name: 'Decision letters wait on the thread',
    description: 'A decision letter from a task that keeps Threads also waits on you as a thread of that task, with the letter\'s buttons on its card. Answer it on the card or in the inbox: either one answers both. The Action needed strip and the counts show it once, as the thread. Letters already waiting get their thread when you turn this on. A sign-in you owe (an SSH certificate about to run out) shows as one card on the CEO\'s Threads, which goes by itself once you are signed in again.',
    summary: 'A decision letter also waits on you as a thread of its task. Answer it in either place and both are answered.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'quick_bar',
    category: 'screens',
    name: 'Quick bar (Control-Option-Command-Space)',
    description: 'Press Control-Option-Command-Space to open a small bar: it listens at once, shows your words as you speak, and sends them to the CEO, a VP or any task you pick (Tab). Two seconds after you stop it sends; Esc cancels and any key lets you edit. A small note in the corner shows when the message arrived and the first line of the reply. Command-K opens the same bar with the microphone as you last left it, and Command-Shift-K turns the microphone on or off (Control instead of Command off a Mac). In the Mac app the key works from any app once your Mac app has this version; in a browser, while Walnut is open.',
    summary: 'Control-Option-Command-Space opens a small bar: speak, and your words go to the CEO, a VP or any task you pick.',
    default: false,
  },
  {
    id: 'threads_one_card',
    name: 'One card for what waits on you',
    description: 'A thread that waits on you is one card everywhere it shows: its choices are buttons you click (the recommended one first), your typed reply goes in its box, and it has no Acknowledge, which is for a thread that asks no choice. A task\'s own question lives on its thread instead of a second card, an open thread with an answer reads To read (Done is one you closed), and words you type on a decision letter\'s thread answer that letter, a short yes picking the option it recommends. A card\'s words name no thread by its internal id (it reads "another thread", or "this thread" for its own; your own messages stay as you wrote them), and a reply you send from a card shows on it at once, marked Sending, until the thread holds it.',
    summary: 'A thread that waits on you is one card everywhere, with its choices as buttons and a box for your reply.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'ask_threads',
    name: 'A task\'s question is a thread',
    description: 'When a task asks you something (a question at the end of its turn, or one it sets itself), the question lives on a thread of that task: the open thread it belongs to, or a new one Walnut opens for it, with the question as its title, the background and recommendation under it, and its choices as buttons. The task\'s row on Home, the lead\'s Tasks page and the strip above its chat show that thread\'s card in place of the task\'s own question card. A task with Threads off gets only these threads: nothing else of yours is filed, and it has no Threads view. Live prompts, approvals, letters and Board choices stay as they are, your phone keeps its buttons, and nothing new buzzes it. Off: a task\'s question is its own card, as before.',
    summary: 'A task\'s question for you lives on a thread of that task, which its row shows as one card.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'task_list_cards_hidden',
    category: 'screens',
    name: 'Task lists show rows only',
    description: 'The task lists (Home\'s sections and the other tabs) show each task as its row only: the cards under a row (its thread\'s card, its decision with its choices, its reply box, Acknowledge and its other items for you) are hidden: open the task to answer, Acknowledge or snooze. The row stays where it was and keeps its red mark while it waits on you; in By status with "Show task status line" on it says what it asks on its line. A search still shows a row\'s ask as its one folded line. "Show thread cards" in the Display menu brings them back under every row, and the list keeps that choice. Off: every row that asks you something shows its cards under it, as before. "Every experiment on" does not turn this on: it changes how the lists you use every day look, so it keeps its own switch.',
    summary: 'Task lists show rows only; "Show thread cards" in the Display menu brings the cards under each row back.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_benchmark',
    name: 'Threads benchmark',
    description: 'A few times a day Walnut counts, for each agent that keeps Threads, what your messages of the day opened and what became of those threads: how many were merged into another within minutes, how many stayed, how many were split or closed and by whom (you in the list, an agent you asked, an agent on its own). Everything is counted from the threads themselves: no model reads them. It changes nothing and tells no agent anything: it keeps one row per agent and day, read with the thread_benchmark tool. Off: nothing is counted.',
    summary: 'Counts each day whether your messages opened too many or too few threads, from the threads alone, with no model.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_card_stream',
    name: 'A card shows its reply as it is written',
    description: 'An agent that keeps your Threads opens each thread\'s words with a hidden line naming the thread, and the card of that thread, beside the agent\'s chat (its Threads pane, Threads only, the card above the chat), shows those words as they are written, the way the chat does, marked as being written, until the finished card takes their place. Only the words between that opening line and the thread\'s own line are its card, so a reply about several threads never puts all of it on every card. It works only while "The reply is the card" is in force. Off: a card waits for the whole reply, as before.',
    summary: 'A thread\'s card beside the chat shows the agent\'s words as they are written, the way the chat does.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_answer_before_ask',
    name: 'Your reply on a decision card ends that decision',
    description: 'When you write back on a card that waits on your decision instead of picking, that decision is over: its choices go, and it no longer counts as Needs you. The agent is told to answer what you wrote first; until it does, your words say "No reply yet", also when it asks you something new on that card. Picking nothing is never taken as a yes: the work that waits on it stays stopped. Off: the agent may put the same decision back at once, with one line on what it did.',
    summary: 'Write back on a decision card, and that decision is over; your words wait for an answer.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_line_words_current',
    name: 'A card shows where its work stands now, its fuller result kept',
    description: 'When a card holds something its agent wrote in full (a result you have not read yet, or the whole picture of work still running or waiting) and a later status line of that agent says where the work stands in other words, those words go on the card, and what it held stays above them as a message of its own. The card stays in your view as before, and nothing buzzes your phone. The agent is also told about every other status line of its that wrote nothing (a card you acknowledged, a card waiting on your decision, words that say nothing on their own). Off: as before, a line\'s words replace the summary of a running card and are left out over a result you have not read.',
    summary: 'A card shows the newest word on its work, its fuller result kept as a message of its own.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_layers',
    name: 'Say which thread a thread belongs to',
    description: 'Threads that branched out of one matter say so: every thread stays its own card in its own place, and a thread under another carries one quiet line, "Parent: <parent title>", the title a button to the parent\'s card (a folded group it sits in opens first; a parent that is only a name goes to another card under it). Nothing is nested in the list and nothing else of the parent shows. A parent may have a parent, at any depth; in the Tree it says the most urgent of everything below it. Only an agent or Walnut puts a thread under another; the line says who did, with one Undo. Counts and badges count threads. Off: no line, as before; the parents stay stored.',
    summary: 'A thread under another says so in one quiet line; its parent title is a link. Nothing is nested.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_cards_tree',
    name: 'List or Tree on the Threads list',
    description: 'With "Say which thread a thread belongs to" on, the bar at the top of the Threads list gets a List / Tree switch. Tree is the same list in the same groups and order, every thread as one line with each sub-thread indented under its parent; Show on a line goes to that card in the list. Off: no switch, the list as before.',
    summary: 'A List / Tree switch on the Threads list: Tree shows each sub-thread under its parent.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_time_view',
    name: 'Time on the Threads list',
    description: 'The bar at the top of the Threads list gets a Time view beside List and Tree: every thread with no groups, the newest at the top. By thread shows one card per thread; By conversation shows what you said and its reply as one item, each at its own time, so a thread can show more than once. Read ones are one grey line. Off: no Time view, the list as before.',
    summary: 'A Time view on the Threads list: newest first with no groups, by thread or by conversation.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_card_view',
    name: 'Card on the Threads list',
    description: 'The bar at the top of the Threads list gets a Card view beside List, Tree and Time: one thing at a time, filling the pane, with nothing to scroll past. It opens on the first thing that needs you; decide it, acknowledge it or answer it, and the next one is there at once. One request at a time, or one whole thread at a time: the choice is kept. What you skip stays for later, what comes while you look goes last, and nothing you are reading is ever swapped. The foot says what you did last and takes it back. Off: no Card view, the list as before.',
    summary: 'A Card view on the Threads list: one request or one thread at a time, and the next one as soon as you decide.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_followup_joins',
    name: 'Your follow-ups join the card they are about',
    description: 'With "Say which thread a thread belongs to" on, a chat message of yours that follows up on an open thread\'s matter becomes one more request on that card, never a sub-thread under it: when the agent would put the thread your message opened under an open thread, it joins that thread instead, and the agent is told once, with how to take it back out. Walnut\'s own reading never turns a sub-thread into a join: at most it hangs the thread under, which the agent\'s word that it is another matter takes back off. A sub-thread stays for a separate piece of work the agent names, under a card waiting on your decision (a join would read your words as your answer), and for cards you or an agent move later. Off: your follow-ups may hang under the card as sub-threads, as before.',
    summary: 'A follow-up of yours on an open thread joins that card as one more request instead of a sub-thread.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_branch_keeps_parent',
    name: 'A card with open work under it stays open',
    description: 'With "Say which thread a thread belongs to" on, a card with an open sub-card under it (a separate piece of work the agent put under it) stays open while that work runs: Walnut does not close it by itself as settled or a day after its answer, and an agent closing it is told which sub-card is still open. When the agent puts a new sub-card under a card Walnut closed by itself within the last day, that card opens again with it. A card you closed yourself stays closed. Off: a card closes by itself whatever is open under it, and a sub-card put under a card Walnut closed leaves that card closed, as before.',
    summary: 'A card with an open sub-card under it stays open, and opens again for a new one.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_apart_own_card',
    name: 'A new subject right after your last message gets its own card',
    description: 'A chat message of yours sent within minutes of your last one is filed on that one\'s card. When the agent\'s reply then says it is another matter (a card line for that card with a new title and a reason to keep it apart), your message moves to a card of its own with that title, under the thread the line names if it names one, and the reply\'s line, its answer and the chat\'s card all go there. A line that only repeats the card\'s title or reason moves nothing. Off: your message stays on the card it was filed on, as before.',
    summary: 'Your quick message on another subject leaves the card it was filed on when the agent says it is another matter.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_working_by_task',
    name: 'A thread is Working while its task works',
    description: 'A thread you handed to a task, and the thread of a task below, is drawn under Working while that task is working now, instead of under Waiting. It stays under Waiting when the task is parked, waiting on something outside or finished, when you snoozed it, when its decision is asked in a task, or when it was placed in Waiting after you acknowledged it. Counts of what needs you do not change. Off: every thread that was handed to a task stays under Waiting, as before.',
    summary: 'A thread whose task is working now is drawn under Working; only what really waits stays under Waiting.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_leave_at_once',
    name: 'A card you act on leaves at once',
    description: 'When you send a Follow up on a thread card (typed or spoken), type your answer on a card that waits on you, click one of its choices, answer the question or letter it holds, Acknowledge it or Snooze it, the card leaves your view in the same moment, everywhere it shows, without waiting for the server. It leaves no "Moved to" line, as your Acknowledge never did. If the server refuses, the card comes back where it was with your words still in its box and the reason. It comes back by itself when there is news on it after your action, such as the answer to your Follow up. Off: a Follow up or an answer leaves only once the server has filed it, as before.',
    summary: 'A thread card you follow up, answer, acknowledge or snooze leaves your view at once, without waiting for the server.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_close_motion',
    name: 'A thread card fades and the cards below glide up as it leaves',
    description: 'When a thread card leaves a list (you acknowledged, answered or snoozed it, the agent closed or merged it, or its state changed), it fades where it stands and the cards below it glide up into its place. Nothing is drawn over the card. One answer you acknowledge alone inside a card does the same inside the card. If the server refuses your action, or there is news on that thread, the card comes back as it was. The cards above it and the scroll never move. When the agent closes a card above the one under your pointer, the faded card keeps its place until your pointer leaves the list or you scroll, so the card you read stays still. After a close from the keyboard the focus goes to the nearest card you can see. A card above the chat or under a task row does the same. With the system\'s Reduce Motion on, it only fades, and nothing slides. With "An acknowledged card stays in place" on, a card first stays greyed for a few minutes, also one the agent moved, merged or closed while you looked (it says where it went). Off: a card is gone in one frame, as before.',
    summary: 'A thread card or answer that leaves fades where it stands, then the cards below glide up.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_ack_stays',
    name: 'An acknowledged card stays in place for a minute',
    description: 'When you acknowledge a card in a Threads list, it stays where it is, greyed, its words still readable and "Acknowledged" at its foot, so nothing you read moves. Its group\'s head counts it out at once and says how many you acknowledged. It leaves by itself one minute after your last press on it; a small ring beside its word shows the time left, and a press on another card changes nothing of it. A card you are still reading waits until you scroll on or leave it, one with words you have not sent waits until you send or clear them, and one above what you read near the top of the list waits until you have scrolled far enough for your place to stay still. What you read stays where it is as the others go. In a list too short to scroll, cards leave at the end of their minute and the ones below move up. A card the agent moves to another group, merges or closes while you look stays in place the same way, saying where it went ("Moved to Needs you", a link to it there), so nothing vanishes under your eyes. Walnut saves each Acknowledge at once, as before, so your other screens and the agents see it straight away; leaving the list or reloading shows no greyed cards. A greyed card that gets news is drawn as a live card again. The card above a chat greys the same way; a card inside a chat has no ring and stays greyed until you leave the chat; a task row\'s card keeps leaving as before. Off: a card leaves the list as before.',
    summary: 'An acknowledged card stays in place, greyed, for a minute (a small ring shows the time left), then leaves by itself.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_ack_clear',
    name: 'Hide all acknowledged cards by hand',
    description: 'With "An acknowledged card stays in place for a minute" on, a greyed card gets a "Hide all acknowledged" key beside its Undo: on the Threads list, on the card above a chat, and on an approval you answered. It lets every greyed card and box of that list go now, in one motion, instead of each at the end of its own minute. A card whose press or Undo is still on its way stays until Walnut answers. Nothing is sent to Walnut (each one was saved when you pressed it), and no other list changes. A greyed box inside a card has no key of its own (a narrow list has no room for it), nor has a card its task closed, which keeps Reopen: Hide all on another card lets those go too. Off: each greyed card leaves when its minute is over.',
    summary: 'A "Hide all acknowledged" key on each greyed card lets every greyed card of its list go now, without the wait.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_compact',
    name: 'Several replies you have not seen on one thread become one card',
    description: 'When a thread holds two or more replies you have not acknowledged, the agent that keeps it can write one reply in their place: where it stands now first, then what changed on the way. Press Compact and it is asked to; until it answers, each reply stays as it is. Under it, a fold shows each original reply whole with its time, and one key acknowledges them all. Walnut never combines them by itself. Combining marks nothing read: the combined reply stays unread until you acknowledge it, a reply that comes later stays a reply of its own, a reply that asks your decision is never folded in, and Undo puts the replies back as they were. Walnut checks the agent\'s words: when a path, a link or a number of the newest reply is missing, or the words hold one that no reply gave, they are refused and the agent is told why. Needs one other switch to be on: "A thread card is a stack of boxes, one per follow-up". Off: every reply is its own box, as before.',
    summary: 'Compact combines the unread replies on one thread into one reply; nothing is marked read, and Undo puts them back.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_organize',
    name: 'Organize the Threads view: ask the agents to compact, merge, close and refresh from one key',
    description: 'Adds an Organize key at the top of a Threads view with four actions, pressed one by one or all at once. A press sends one message to each agent that keeps cards the action is about, naming the cards: write one reply in place of several you have not seen, make one card of two that tell one subject twice, close cards whose every reply you have seen and that wait on no one, and bring cards that have not moved in 3 days up to date or flag them Outdated. The agent, which did the work, decides on each. Each action has a prompt you can read and change. The press itself changes no card and marks nothing as seen, and what an agent combines, merges or closes can be undone on the card. Off: no Organize key, and its routes refuse.',
    summary: 'An Organize key on a Threads view asks the agents to compact, merge, close and refresh their cards.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
  id: 'ack_means_known',
  name: 'Acknowledge means you know',
  description: 'Acknowledging a card that already holds the result closes it, as before. Acknowledging a thread whose work is still open (a task it went to not done, your reply still on its way, its letter still waiting) no longer closes it: it moves to a Known group that says what it waits on. When that work ends it comes back to To read only if there is something new for you; otherwise it closes (Walnut closes it 10 minutes later if its agent has not). Neither buzzes your phone.',
  summary: 'Acknowledging a thread whose work is still open moves it to Known instead of closing it, until that work ends.',
  default: false,
  inThreadsSet: true,
},
  {
    id: 'topics',
    category: 'notes',
    name: 'Topics: group chats of tasks',
    description: 'A topic is a group chat you start with tasks, Main, a VP or people by email. What you write wakes every task in it (or only the ones you @mention), and each one\'s answer is posted back as its own message. Tasks wake each other only by @mention, at most three wakes between your messages, so two agents never talk in a loop.',
    summary: 'Start a group chat with tasks, Main, a VP or people by email. What you write wakes every task in it.',
    default: false,
  },
  {
    id: 'brief_off',
    name: 'Threads instead of the Brief',
    description: 'The Brief is gone from Main, every VP and every lead: their Threads, grouped by state (Needs you, To read, Working, Waiting, Done), take its place, and their agents are no longer asked to write one. A choice a Board asks you waits on you as a thread of the leader that keeps that Board, its options as buttons: answer it there or on the Board, either one answers both. A Board card\'s status comes from its task\'s threads. Briefs already written are kept.',
    summary: 'Main, VPs and leads show their Threads in place of the Brief. Briefs already written are kept.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'paced_resumes',
    category: 'agents',
    name: 'Messages wait for an overloaded machine',
    description: 'While a machine is overloaded (no free slot, almost no memory, or a very high load), a message another task or Walnut itself sends to a stopped session there no longer starts that session at once. It waits, and the waiting sessions go on one at a time, the oldest message first, as the machine gets room; while it stays overloaded one still goes every 3 minutes. Your own messages, Restart and Start now, and messages to Main, a VP or a lead, never wait. The task says that its message waits and why. "Every experiment on" does not turn it on: it keeps its own switch.',
    summary: 'While a machine is overloaded, other tasks\' messages wake its stopped sessions one at a time. Yours never wait.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'work_survives_restart',
    category: 'hosts',
    name: 'Work on a host survives a restart',
    description: 'A command an agent runs on a host (host_exec), a plugin\'s script there and an agent such as Codex keep running when Walnut\'s service on that host restarts or updates, and the next service picks each one up where it was: its whole output, its exit code, the turn it was in. Only hosts whose Walnut is new enough do it; others run them as before. On unless you turn it off. Off: they run as before, and an update there waits for them or ends them.',
    summary: 'Commands, plugin scripts and agents on a host keep running when Walnut\'s service there restarts or updates.',
    // On by default since the one-service experiments were proven (docs/plan/one-service-every-host.md); a stored false keeps it off.
    default: true,
  },
  {
    id: 'in_process_daemon',
    category: 'hosts',
    name: 'Sessions run inside Walnut\'s own process',
    description: 'This computer\'s sessions, host commands and triggers are run by Walnut\'s own process instead of a separate background program: Walnut calls them directly, with nothing between. Running sessions are picked up when you turn this on or off (it applies at the next start of Walnut). It changes nothing on your hosts. On unless you turn it off. Off: a separate background program runs them, as before.',
    summary: 'Walnut runs this computer\'s sessions and triggers itself, not in a separate program. Applies when Walnut next starts.',
    // On by default since the one-service experiments were proven (docs/plan/one-service-every-host.md); a stored false keeps it off.
    default: true,
  },
  {
    id: 'host_runs_sessions',
    category: 'hosts',
    name: 'Each computer runs its own sessions',
    description: 'A new session on another computer is run and watched by Walnut\'s service on that computer, which sends this Walnut what happened in it, so the session keeps going and keeps being watched while this Walnut is away. On unless you turn it off. Only computers whose Walnut is new enough take it; others run their sessions as before. Off: new sessions run as before, and sessions started before you turn it off keep reporting. "Every experiment on" does not change it: it changes which machine runs your sessions, so it keeps its own switch.',
    summary: 'A new session on another computer is run by that computer\'s Walnut, so it keeps going while this one is away.',
    // On by default since phase 2 was proven (docs/plan/one-service-every-host.md): a stored false,
    // here or `hosts.<name>.runs_sessions: false` for one host, keeps it off (session-channel/switch.ts).
    default: true,
    ownSwitchOnly: true,
  },
  {
    id: 'host_service_sets',
    category: 'hosts',
    name: 'Own service on a shared computer',
    description: 'When another person\'s Walnut already runs the service on a computer you both use under one account, this Walnut installs its own service there beside it, with its own files, start-up item and sessions, instead of sharing the other one, and its own network address and key for that service. Off: a second Walnut shares the service that is there, as before. "Every experiment on" does not turn this on: it changes which service runs your sessions on those computers, so it keeps its own switch.',
    summary: 'On a computer another Walnut already serves, this Walnut installs its own service beside it instead of sharing.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'macos_one_service',
    category: 'hosts',
    name: 'Macs you add as hosts run one Walnut service',
    description: 'A Mac you added as a host (joined with a link, or reached over SSH) is offered the one Walnut service the way a Linux host is: the Walnut server that runs its sessions and this Walnut\'s copy there run as one program, kept running by its launch agent; this Walnut\'s own service on a computer shared with another Walnut is installed that way at once. A Mac that cannot run it (the file does not start there, the new version fails its trial, or the copy does not come up) goes back to the two programs by itself, and Walnut Health says why. Off: Macs keep the two programs, and SSH hosts must be Linux. "Every experiment on" does not turn this on: it changes what runs on other people\'s machines, so it keeps its own switch.',
    summary: 'A Mac you added as a host runs its sessions and this Walnut\'s copy there as one program.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'restore_drill',
    category: 'hosts',
    name: 'Weekly restore drill',
    description: 'Once a week Walnut restores your newest backup into a temporary folder, checks every file and database in it, compares it with the list of what a backup must hold, then deletes the folder. Your data and your backups are only read. A drill that fails shows in Walnut Health. "Every experiment on" does not turn this on: it copies or downloads all of your data, so it keeps its own switch.',
    summary: 'Once a week Walnut restores your newest backup into a temporary folder and checks it. Your data is only read.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'focus_workspace',
    category: 'notes',
    name: 'Focus spaces',
    description: 'Make a focus space from a few projects or one task, and while you are in it Walnut shows only what is inside: Home, the Tasks page and the board list only its tasks, chat columns of other tasks are covered, the quick bar lists only its tasks, and everything else waits behind one number with its notices and pushes held. Search and the Org page still show everything. A Rhythm focus block on a task enters a focus on that task. Your tasks never move: a space is a list read beside the board, and Main still sees everything.',
    summary: 'Make a focus space from a few projects or one task: Walnut shows only what is inside and holds the rest.',
    default: false,
  },
  {
    id: 'switchable_leader',
    category: 'hosts',
    name: 'Standby copy of this Walnut',
    description: 'Every 30 seconds this Walnut copies its whole data folder, as it was at one moment, to the folder set as standby.dir in config.yaml (on this machine), keeps only complete copies there, and repairs and reports any file changed there directly. Off: nothing is copied and nothing runs. "Every experiment on" does not turn this on: it copies or downloads all of your data, so it keeps its own switch.',
    summary: 'Every 30 seconds Walnut copies its whole data folder to a standby folder on this machine, set in its config file.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'move_carries_engine_data',
    category: 'hosts',
    name: 'Moves carry Claude Code\'s own data',
    description: 'When a task moves to another machine, Claude Code\'s own data of its folder goes along: the memory it keeps for the folder (placed under the new folder, never over a file already there), the old conversation\'s raw transcript, its subagents\' transcripts and its task list (kept beside the moved work), and the pictures, plans and scheduled tasks the conversation names. The new session is told what came and what did not, and the move checks the memory arrived. Off: a move carries the task\'s work and the conversation as text, as before.',
    summary: 'A task that moves to another machine takes Claude Code\'s memory, task list, plans, pictures and scheduled tasks along.',
    default: true,
  },
  {
    id: 'machine_descriptions',
    category: 'hosts',
    name: 'Fuller machine descriptions for agents',
    summary: 'Agents read each machine\'s note and which plugins run on which machine.',
    description: 'The list of machines every agent reads (which machines Walnut can run work on and what each has) also carries each machine\'s note from Settings > Remote Hosts: its first line, cut to 120 characters, the whole note a tool call away. It also says the person\'s own signed-in browser is reached through the browser tool on whichever machine it runs, not by picking a machine. A machine\'s description (host_profile_get) names the plugins whose backend or background jobs run on it, and where a plugin that needs what the machine lacks (a Mac-only plugin when Walnut runs on Linux) belongs. Off: the list names only what each machine has, and a description names no plugins.',
    default: false,
  },
  {
    id: 'wait_for_capable_host',
    category: 'hosts',
    name: 'Starts wait for a machine that has what they need',
    summary: 'An agent\'s start that asks for what a machine has (@ios) waits while every such machine is asleep or offline.',
    description: 'An agent can start work by naming what the machine must have instead of the machine ("@ios", "@macos", "@mcp:<server>"). When every machine that has it is asleep or out of reach (the Mac when Walnut runs in the cloud), the start waits in Walnut\'s queue for one to come back, up to 12 hours, and runs there; the task reads queued and says which machine it waits for. A start that asks for something no machine has is still refused at once. Off: such a start is refused while every machine that has it is out of reach.',
    default: false,
  },
  {
    id: 'move_writes_summary',
    category: 'chats',
    name: 'A long conversation moves as a summary',
    description: 'When a task moves to another machine and its conversation is too long to go along whole, its session writes a summary first and the new session starts from that, the newest messages and the whole transcript as a file. When the session cannot write it, Walnut does. A conversation that fits still goes whole. "Start from a brief", on another machine or the same one, gets its brief written the same way. Off: a move that would leave part of the conversation behind does not happen, and says why.',
    summary: 'A conversation too long to move whole is summarised by its own session first.',
    // On by default since a long made-up conversation moved to another machine and back with nothing of it lost; a stored false keeps it off.
    default: true,
  },
  {
    id: 'move_summary_first',
    category: 'chats',
    name: 'Moves start from a summary',
    description: 'When a task moves to another machine or another AI and nobody picked how its conversation goes, its session writes a summary first and the new session starts from that, the newest messages and the whole transcript as a file. The Transfer window starts on the same pick, and "Carry the conversation" stays one click away. Another AI picked beside the message box works the same way, except back to one the task used before: that session goes on with what it missed. When no summary could be written, or the old machine is gone, the conversation goes along as before. Needs "A long conversation moves as a summary". Off: a conversation that fits goes whole.',
    summary: 'A task moved to another machine or AI starts there from a summary its session writes, unless you pick otherwise.',
    default: false,
  },
  {
    id: 'move_resumes_transcript',
    category: 'chats',
    name: 'Moves continue the conversation itself',
    description: 'When a task that carries Claude Code\'s own data moves to another machine, the new session continues the old conversation itself instead of reading it as text: a copy of the old transcript is placed under the new folder and Claude Code forks a new session from it. Only on a Claude Code version checked to do this; any other version, or a copy that could not be placed, moves the conversation as text, as before. Off: always as text.',
    summary: 'A moved Claude Code session continues the old conversation itself, not a text copy (checked versions only).',
    default: false,
  },
  {
    id: 'reply_language_gate',
    category: 'agents',
    name: 'Hold sends that are not in your reply language',
    summary: 'An agent\'s sends to you that are not in your Reply language are held until it writes them in it. Chat replies are not.',
    description: 'When your Reply language setting names a language, words an agent sends you (a thread, a letter, the Board, the Brief, a task report, a question it asks you) that are not in that language are not sent: the agent is told to write them again in it. Code, commands, paths and quoted words do not count. Its chat replies are never held or corrected. Off: every send goes out as written.',
    default: false,
  },
  {
    id: 'real_use_watch',
    category: 'agents',
    name: 'Real-use watch',
    description: 'When a real-use alarm rings (a tool answer the agent got cut, tool errors, slow reads, server errors, page failures), Walnut tells the task that shipped the change and watches it, or the project lead when none does, at most one note every 4 hours. A task that shipped a change and completes without naming what real use should show (usage_watch) is listed as closed unwatched. Off: Walnut still records real use and shows it in Settings, and tells nobody.',
    summary: 'When a real-use alarm rings, Walnut tells the task that shipped the change, at most once every 4 hours.',
    default: false,
  },
  {
    id: 'mcp_tools_by_role',
    category: 'agents',
    name: 'Fewer Walnut tools listed per role',
    description: 'A Claude Code session lists only the Walnut tools its role uses: a task lists its work tools (tasks, notes, memory, hosts, watches, subagents, the browser and Boards) and the tools of the plugin it comes from, and Main, the VPs and Ask Walnut also list Threads, the Brief, the inbox, the org and the tools of every plugin. Every other tool still runs through the walnut CLI, and the walnut tools list command shows them all by group. It applies when a session next starts its Walnut tools. Off: every session lists every tool, as before.',
    summary: 'A Claude Code session lists only the Walnut tools its role uses. The others still run from the walnut command.',
    default: true,
  },
  {
    id: 'replica_takeover',
    category: 'away',
    name: 'Letter replies reach a session while the Mac is away',
    description: 'When your Mac has not answered for 5 minutes (asleep, offline or shut down) and the cloud companion has taken over for it (Settings, Phones & Cloud, Cloud companion: "Cloud companion takes over"), your replies to letters and the options you pick on them go straight to the session that sent the letter, if that session runs on another host such as a dev box. Without it they wait on the companion and reach the session when the Mac is back. Either way, the Mac records them on their letters when it returns and sends nothing twice. Replies with pictures, and sessions that run on the Mac itself, always wait for the Mac.',
    summary: 'While the cloud companion stands in for your Mac, your replies to letters reach sessions on other hosts at once.',
    default: false,
  },
  {
    id: 'plugin_backend_on_host',
    category: 'hosts',
    name: 'Plugins on other machines',
    description: 'A plugin whose "Runs on" is set to another of your machines runs there. On the machine that led before a switch it uses the settings and sign-in that machine still keeps; on any other machine you sign it in there, and nothing is copied. This machine runs it until that machine says it runs there, and a plugin whose sends nothing counts stops on one machine before it starts on the other. Its pages and tools are reached through this machine, what it writes to Walnut is written here, and each message it sends to your accounts is counted here first, so it goes once and nothing goes while that machine cannot reach this one. Off: every plugin runs on this machine, as before, except one whose sign-in changed on another machine: it waits until you sign it in here again. "Every experiment on" does not turn this on: it changes which machine uses a plugin\'s credentials, so it keeps its own switch.',
    summary: 'A plugin can run on another of your machines, with that machine\'s own sign-in.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'mail_calendars',
    category: 'mail',
    name: 'Calendars of mail accounts',
    description: 'A mail account set up in Walnut can bring its calendar too: Apps > Calendar offers "Add its calendar" on each mail account, which finds the account\'s calendars on its mail provider (CalDAV: iCloud, Fastmail, Yahoo and most mail hosts) with the password already saved for its mail. Its events then show in the Calendar page and the Agenda beside the Mac\'s. Gmail and Outlook calendars need their own sign-in and say so. Off: Walnut reads only the Mac\'s calendars, as before.',
    summary: 'A mail account in Walnut can add its calendar from Apps > Calendar, so its events show beside the Mac\'s.',
    default: false,
  },
  {
    id: 'stt_compare',
    category: 'voice',
    name: 'Voice Accuracy',
    description: 'Settings › Diagnostics › Voice Accuracy hears your recent voice takes again with other speech-to-text engines and shows how often each one gets your words wrong, against a reference an AI judge writes from all their texts. Engines that run on this computer start right away; an engine or the judge that sends audio or text to a cloud service runs only after you tick its consent. Off: nothing is run or uploaded and nothing new is kept; to remove what it kept, use Delete comparison data in its pane before turning it off.',
    summary: 'Replays your recent voice takes through other speech engines and shows how often each gets your words wrong.',
    default: false,
  },
  {
    id: 'walnut_connect',
    category: 'hosts',
    name: 'Walnut Connect',
    summary: 'Your paired phone reaches this computer away from home, end to end encrypted: directly, or through the relay you pick.',
    description: 'The Walnut app on a paired phone reaches this computer from any network, through Walnut\'s host network: an encrypted connection straight to this computer when the two can see each other, else through a relay that passes on what it cannot read: your cloud companion\'s when one is paired, or public relays if you pick them in Settings > Remote Hosts > More settings. With neither, it reaches this computer only directly. Switching it on turns the host network on; while the host network is off (Settings > Remote Hosts), Walnut Connect is off too. A phone paired from now on gets its key in the pairing code; a phone paired before gets its own the next time it reaches this computer. The computer must be awake. Off: the phone reaches this computer only on the same Wi-Fi, over Tailscale or through a cloud companion, as before.',
    default: false,
  },
  {
    id: 'local_chinese_voice',
    category: 'voice',
    name: 'Local Chinese voice',
    summary: 'Voice mode reads Chinese and English answers in one local voice on this Mac (Apple Silicon, about 2.5 GB once).',
    description: 'Voice mode reads Chinese and English answers with Qwen3-TTS on this Mac, in one male voice of standard Mandarin (tts.qwen_voice in the config names another speaker, for Chinese only). Needs a Mac with Apple Silicon: the first time it is on, Walnut sets up the voice model in the background (about 2.5 GB to download), and until that is done this device\'s own voice reads. While the model loads, an answer waits for it. Off: every answer is read as before.',
    default: false,
  },
  {
    id: 'locked_notes',
    category: 'notes',
    name: 'Locked notes',
    summary: 'A Lock button in a note\'s header hides the note from AI, or encrypts it with your Passwords master password.',
    description: 'A Lock button in a note\'s header offers Hide from AI and Encrypt. Hide from AI keeps the text plain on disk, but no agent tool reads or changes it, and the Notes page shows it after Show, with no password. Encrypt locks it with your Passwords master password: agents, search and sync see only that it is locked, and its text shows after Show and the master password. A note already hidden or locked always opens covered with Show, and stays protected, with this switch on or off. Off: no Lock button.',
    default: false,
  },
  {
    id: 'asks_once_across_org',
    category: 'teams',
    name: 'A decision is put to you once, in any team',
    summary: 'A task with a question for you hears once what you answered in the last 7 days, so it need not ask that again.',
    description: 'You answer a decision on one task\'s card, and another task needs the same one. With this on, a task that has a question for you is given the answers of the last 7 days it may know once, at the end of a turn, so it can go by them, and is shown which cards of the tasks above it wait on you, so it can say that one asks its question already. A task that puts a decision before you naming one you answered (by its id) is held back once and told where: the card, what it asked and what you chose; asked again, it goes through. The wording of two questions is never compared, so a question no agent says is the same is always put to you, at worst a second time. A task you keep local tells and is told like any other.',
    default: false,
  },
  {
    id: 'browser_opens_itself',
    category: 'agents',
    name: 'Walnut opens your browser for agents',
    summary: 'When an agent needs your browser and it is closed, Walnut opens it in the background by itself.',
    description: 'When an agent needs your browser and the browser with the Walnut extension was quit or has no window open, Walnut opens it by itself in the background on this Mac, in the profile the extension is in, without bringing it to the front. It never does when you turned agents off in the extension or disconnected it. Off: the agent stops and asks you to open the browser.',
    default: false,
  },
  {
    id: 'passkey_given_hands_back',
    category: 'agents',
    name: 'A tab goes back to the agent once your passkey is given',
    summary: 'A tab an agent handed you goes back by itself once you signed in with a passkey Walnut keeps and left it alone.',
    description: 'When a page in an agent\'s tab asks for a passkey, Walnut brings the tab to you and the agent waits for your Done. With this on, once you signed in there with a passkey that Walnut keeps (in Walnut\'s own passkey window) and then leave that tab alone for 20 seconds, the tab goes back to the agent by itself: the tab says so in a short line, and the agent is told you did not press Done so it looks at the page first. A key, a click or a scroll of yours in the tab after the passkey means you are still using it: it stays yours until you press Done, as before. Only from that passkey on, and only in that tab, the extension notes that you pressed or scrolled, never what. Not covered: a passkey the browser itself gives (Touch ID in Chrome, a security key, your phone), and a new passkey being saved. Off: the agent always waits for your Done or your yes on the reminder. "Every experiment on" does not turn this on: it gives a tab back to an agent without your Done, so it keeps its own switch.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'door_daemon_calls',
    category: 'hosts',
    name: 'Agent tools on machines that dial in',
    summary: 'Agents run commands, web requests and MCP tools on a machine that dialed in while its usual link is down.',
    description: 'Every machine that runs sessions dials in to Walnut. With this on, any machine that dialed in also takes host_exec and its reads and stops, host_http, host_mcp and the check of what the machine has over that same connection, whenever no usual link to it is up at that moment (Walnut just restarted, the link is reconnecting, or the machine has no other way in, like an old leader after a switch or a Mac behind a home router). It is decided by this switch: a machine that keeps a copy of your settings reads it from that copy, one that keeps none (the old leader after a switch) follows this switch, and a machine whose copy says off still refuses. Your grant for each task and machine is asked and checked as before, a Walnut that does not hold the write permission now gets a refusal and sends nothing this way, and nothing runs in a data folder that was handed over to another machine. Wherever this way cannot carry a call for another reason, Walnut uses its usual link as before. Off: those tools use only the usual link, as before. "Every experiment on" does not turn this on: it changes what agents can run on your other computers, so it keeps its own switch.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'antigravity_engine',
    category: 'agents',
    name: 'Antigravity engine',
    summary: 'Sessions can run on Antigravity (agy), as its terms allow. Off: Walnut never starts agy acp.',
    description: 'On: Walnut can install Antigravity (Google\'s agy), sign it in and run sessions on it, listed under Settings > Sessions. Antigravity\'s terms permit running the unmodified agy through a third-party UI over the agent client protocol, which is how Walnut runs it; a breach of them may suspend your Antigravity access, with no impact on your Google account. Off: Walnut never runs agy acp (no session, model list, sign-in, sign-out or sign-in check; only its version check and its installer still run), and the pickers say the engine is off here. It is on until you turn it off, and it keeps its own switch: "Every experiment on" never changes it.',
    default: true,
    ownSwitchOnly: true,
  },
  {
    id: 'sessions_attach_read_on',
    category: 'hosts',
    name: 'Sessions read on after a restart',
    summary: 'After Walnut restarts, a running session reads what it wrote meanwhile, so no reply is missed.',
    description: 'When Walnut restarts while a session it runs keeps working, the session reads on from the last turn end Walnut handled, so a reply or a turn end it wrote while Walnut was down is read once (its card lines reach their threads) and nothing is shown twice. A gap larger than a few megabytes is skipped as before. Off: after a restart a running session reads only what it writes next, as before. "Every experiment on" does not turn this on: it is watched over one restart first, so it keeps its own switch.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_fold_by_state',
    name: 'Thread cards and groups fold, quiet ones start folded',
    summary: 'Needs you starts open; other cards and groups start folded, Pending triage last.',
    description: 'Every thread card in a Threads list folds to one line with its close key and opens again with Show, whatever its state. A card starts open when it needs you, is yours to review, waits in Pending triage or has an approval waiting on it; a card that reads Working, Waiting, Acknowledged, Done or Closed starts as one line, a Waiting or Working card with a reply you have not read too, its line showing the newest words and an unread dot. Your own Show or fold on a card wins and is kept until the card changes its word or asks something new, which brings back the default. The groups of a Threads list fold the same way: Needs you comes first and starts open, holding what you decide and what you read, Watching and the other groups follow folded, and Pending triage comes last, folded too, a message you send opening it for that visit; every group folds and opens by its head and keeps your choice, and a folded head shows its count and an unread dot when something in it is for you. The top of a chat keeps its own fold. Off: a card is drawn whole until you fold it, and the groups keep their order and folds, as before.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_feed_stable',
    name: 'Threads lists keep still',
    summary: 'What you see in a Threads list stays where it is; a card that would push it waits at a dot.',
    description: 'Every group of a Threads list is newest first when you open it: the card whose content changed last leads, and your own Acknowledge moves none. After that, whatever changes, the cards you see stay where they are on screen: wherever your pointer is, at the very top of the list too, while you type or dictate, after a reconnect, when you come back to the window and on a touch screen; your own scroll is never held back. A card already drawn keeps its place until the list is opened again: new content, the end of your typing, your scroll back to the top and your return to the window re-order nothing. A card that would land among the cards you see waits behind a small red dot at its place, in the middle of the list; click the dot or press Enter on it to show it there. It is also drawn once its place has scrolled out of view, never by itself while its place is in view: not after a while, not when you stop typing, not when you come back to the window. A card whose place is out of view is drawn there at once. A new card for you that lands above what you see puts a red dot at the top edge of the list, which takes you to it; a card above that only grows or shrinks moves nothing. A card you move yourself (Unsnooze, Acknowledge, a reply) lands at once, and only that card: no write of yours lets another card in. A card being written is no longer lifted to the top. Off: the list holds still only while your pointer or focus is on it, as before.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'person_line_backgrounds_tool',
    category: 'chats',
    name: 'Your message is read while a long step runs',
    summary: 'A command or helper agent a session waits on goes on in the background, so your message is read in seconds.',
    description: 'When you write to a session while it waits on one long command or helper agent, Walnut asks the session after a few seconds to let that step run on in the background. The session reads your message at once instead of after the step, and hears when the step ends. Messages from other tasks wait as before.',
    default: false,
  },
  {
    id: 'compaction_hold_note',
    category: 'chats',
    name: 'Your message says when it waits for a compaction',
    summary: 'A message you write while a session compacts its context says at once that it is read when the compaction ends.',
    description: 'A session that compacts its context reads nothing for 1 to 3 minutes. A message you write meanwhile shows a note under it right away: the session is compacting, and it reads the message as soon as that ends. The note goes when the compaction ends, and the generic \u201cnot sent yet\u201d note with Send now stays away meanwhile.',
    default: false,
  },
  {
    id: 'threads_card_boxes',
    name: 'A thread card is a stack of boxes, one per follow-up',
    summary: 'Each follow-up of yours is its own box: your words as a chat bubble, its answer under it, its own Acknowledge.',
    description: 'An open thread card keeps its header and its Follow up box, and between them shows one box per follow-up of yours on a light grey ground, oldest first: your words as the chat\'s own grey bubble on the right (a click shows that message in the chat), the answer whole under it, its time, its own Acknowledge for a real answer and a small menu with Show in chat. A follow-up with no answer yet says so; holding words ("still looking") carry no Acknowledge and count as seen once the card was on your screen long enough to read them. A decision is the first box, with its buttons. What you acknowledged goes behind one "Earlier" line; nothing is numbered, folded or scrolls inside. Off: the card as before.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_box_input',
    name: 'One reply field per thread card',
    summary: 'A thread card has one reply field at its end, for its open question or newest message; each message has a Reply too.',
    description: 'On a card drawn as boxes (threads_card_boxes) there is one reply field always in sight, at the card\'s end under its last box (on a card of a task below, a question\'s own field stays in its box). Every box also has a quiet Reply key at its foot, whatever its status, an acknowledged one behind Load earlier too: it opens a field under that box, and those words follow up that box alone and never answer the open question; words you began there are kept until sent. While the card asks you a decision your words answer it; else they follow up the newest box: filed in the thread as before, naming that box, reading only it (as its own Acknowledge would), and telling the node which message they follow; that box reads "Replied" and stays greyed. Where your words go is fixed when the field first has words (typed, dictated, or from another window), and a quiet line under the field says it ("Answers: ..." or "Reply to the newest message"); if the question is answered elsewhere meanwhile, the line says so and they go as a reply. The field stays where it is while new boxes come, the decision changes or the card is greyed, and keeps your words until sent. Words you began for the same question in the Inbox move into the card\'s field once per question, while the card\'s field is empty and you are not typing in the Inbox; after that the Inbox and the card keep their own words, even if you empty the card\'s field. Off: the card\'s Follow up field and each decision\'s own field, and no Reply on the boxes, as before.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_keys_below',
    name: 'Thread card with its keys at the bottom',
    summary: 'Each message of a thread card ends with its status and keys; the card ends with your reply field and Acknowledge n.',
    description: 'On a thread card drawn as boxes (threads_card_boxes) every message reads top to bottom: who wrote it, the words, the answer or the choices, then one last row with its status, its time and its keys. That row stays in sight while you read a long answer. The thread\'s name, its one line and its status stay at the top of the card; the card ends with your reply field and, to its right, "Acknowledge n replies", which counts only the answers you have had on screen to their end. Cards are one column wide enough to read across. Off: the status at the top of each message and the card\'s keys under the field, as before.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_holding_ack',
    name: 'A reply that is still working gets its own Acknowledge',
    summary: 'A long reply that ends with still working is yours to read: its box gets an Acknowledge and its time line.',
    description: 'On a card drawn as boxes (threads_card_boxes, with the reply as the card), a reply that answers you at length but ends saying the work goes on is shown like an answer: its box has an Acknowledge and its own Follow up field, the card is with the results to look at, and its time line says "Still working" (or "Still waiting"; a reply that handed your question to a task keeps its "Waiting for the result from" line). Your Acknowledge, or a follow-up you send after it, reads those words; the card then goes to Working or Waiting until the final answer, which comes back to you as a new answer. A short "on it" line changes nothing. Replies of this kind from before this switch, or that you already went past on the card, count as read. Off: such a reply reads "No answer yet" with no Acknowledge, as before.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_ack_every_card',
    name: 'Every card with words you have not read has an Acknowledge',
    summary: 'On the Threads list, a card with a reply you have not read always has an Acknowledge, whatever its state.',
    description: 'On the Threads list, every card that shows words for you that you have not read offers an Acknowledge, whatever the thread\'s state: Working, Waiting, acknowledged, answered, waiting on your decision, or closed by its agent. Each reply keeps its own Acknowledge where it has one; a card whose unread words have none gets one Acknowledge of its own that reads exactly those words. It only marks them read: it never closes the thread and never changes its state, and a decision is still answered only by its choices. The card greys in place with Undo, as any Acknowledge does, and leaves Needs you once nothing on it is unread. A card you have to read starts open, so its Acknowledge is never behind a folded line. Off: as before, a card still at work or closed can have words for you with no Acknowledge.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_choice_reads_box',
    name: 'Your choice on a decision reads only its Request',
    summary: 'A choice or a typed answer on a decision reads the Request it stands in; every other Request keeps its Acknowledge.',
    description: 'On a card waiting on your decision, an option you click or an answer you type in the decision\'s own field answers the decision and reads every message of the Request it stands in that was there by then. What you have not acknowledged in another Request, and what comes later, stays unread, keeps its own Acknowledge after the greyed stay, and keeps the card with what you still have to read. Choices made before the switch went on keep what they read. Off: your choice reads everything that came before it on the card, as before.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_request_response',
    name: 'Requests and responses in a thread',
    description: 'Each question you ask on a thread is a Request, and the reply to it is its Response. The agent that answers says, on the line it ends its reply with, what you asked in one plain line, whether you ask an earlier question again, or whether you go on from one. Only the agent decides it, Walnut never guesses it from your words, and your own words stay as you typed them. The thread\'s card then draws each Request as one white card: the plain line, each time you asked it in your own words, and under each the Response of that time. A question asked before joins its card the next time the card is drawn, never while you look. Needs the keys at the bottom of each message (threads_keys_below). "Every experiment on" does not turn this on: it changes how a card reads, so it keeps its own switch. Off: nothing of it is asked or stored, as before.',
    summary: 'Each question of yours on a thread is one card: what you ask in a plain line, your words, and the response.',
    default: false,
    inThreadsSet: false,
    ownSwitchOnly: true,
  },
  {
    id: 'message_reactions',
    name: 'An emoji instead of "got it"',
    description: 'When you tell an agent something and it has nothing new to say back, it puts one emoji on your message in place of a reply. The emoji sits on your own words, in the chat and on the thread\'s card, and stays there after a reload. It is not a message: nothing is unread, there is nothing to acknowledge, and the task does not come back to you for it. An answer, a result or a choice for you is still written out and still waits for you. The agent decides which it is; Walnut never guesses from your words. "Every experiment on" does not turn this on: it changes what you see in a chat, so it keeps its own switch. Off: agents are not told of it.',
    summary: 'An agent that only takes in what you said puts an emoji on your message, with nothing to read or acknowledge.',
    default: false,
    inThreadsSet: false,
    ownSwitchOnly: true,
  },
  {
    id: 'artifacts_shown',
    category: 'notes',
    name: 'Artifacts on threads and tasks',
    description: 'A thread\'s card lists the reviews, tickets and documents of its work in its head: up to three with how far each got, the rest behind "+N". Press one to see where it stands and which task made it; press the last key for the whole list, where you can also add a link or a file. The tags key of a task\'s session lists everything that task made or was given, no longer only three, with who put it there. A search for a review\'s link or number says first which task made it. A link only a thread holds is found by that search while "Search finds threads" is on. Who made a link is known only for links made since Walnut began to record it; for others the list says there is no record. "Every experiment on" does not turn this on: it keeps its own switch.',
    summary: 'Threads and tasks list their reviews, tickets and documents, with how far each got and which task made it.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_light_card',
    name: 'Thread cards like a chat',
    description: 'A thread\'s card reads like a chat: your words are in a bubble at the right with their time, and an answer is plain text at the left with one row under it, its time and Acknowledge. A red dot stands before an answer you have not read. Under every Request is a field to write in, and where a decision waits the last of its options is that field. A long answer shows its first part and how many lines go on. What you handled is one line, "Acknowledged", that opens. The description, the tasks and the id open from the line under the title; Snooze, Watching, Rename and the rest are in the card\'s menu. A press greys in place and nothing moves while you look. On the phone the Threads page reads like a chat too: what you handled stands behind one line, and two keys at the top go to the next thing to decide or to acknowledge. Needs "Requests and responses in a thread" (threads_request_response). "Every experiment on" does not turn this on: it changes how a card looks, so it keeps its own switch. Off: the cards look as before.',
    summary: 'The cards of a thread read like a chat: your words at the right, answers at the left, a field under each Request.',
    default: false,
    inThreadsSet: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_by_place',
    name: 'Threads by VP, project and leader',
    description: 'Choose which part of the work below a node its Threads list shows. In a wide pane the parts stand in a column at the left: on the CEO each VP, under it the projects, under a project its leaders; on a VP the projects; on a leader the tasks below it. Only the first level shows until you open one. A press on a name shows only the threads from there, and "Hide some" leaves out the parts you do not want to see. In a narrower pane and on a phone the same list is behind one key, Filter. Your choice is kept for each node, and the foot of the list says how many threads you hid. It takes the place of the row of task names over the list.',
    summary: 'A column of VPs, projects and leaders beside the Threads list, or one Filter key where there is less room.',
    default: false,
    inThreadsSet: false,
  },
  {
    id: 'threads_watch_bar',
    name: 'Watched threads in the bar',
    description: 'An eye beside the name of each thread\'s card watches that thread, and the bar over the Threads list then keeps a key for every thread you watch, in List, Tree and Time. A key gets a red dot when something is written on its thread for you; a press opens the thread\'s whole card under it and the dot goes. The keys stay in your order (drag one to move it), and those with no room stand under "+3" at the end. The Watching group in the list stays as it is. It keeps its own switch, so "Every experiment on" does not turn it on. Off: the eye is at the foot of the card, and nothing stands in the bar.',
    summary: 'The threads you watch stay in the bar over the list, each with a red dot when it has something new.',
    default: false,
    inThreadsSet: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_node_closes_finished',
    name: 'Finished threads close without your click',
    description: 'A node (Main, a lead, a task) may close a thread of its own that is finished or no longer valid without waiting for your Acknowledge, saying in one line why it is over. It goes to your Done group with that line, still readable with its result; what you had not read on it counts as handled, and is yours to read again if the thread is reopened. It is refused while the thread waits on your decision or holds a question of yours without its answer, and a node never closes another node\'s thread this way. An answer you asked for and should read stays in Needs you. Off: nodes are not told to close them.',
    summary: 'A node closes its own finished thread with a one-line reason; it goes to Done without your click.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_complete_task_closes',
    name: 'A completed task\'s answered threads go to Done',
    description: 'A thread on the Threads of a task that has been complete for a day, answered, with nothing written on it for a day, closes by itself, saying "Closed by Walnut: Its task was completed." Like every close it shows in your Done group for a day, then in the folded Archived group. A thread with a message you have not read stays open, and so does one that waits on your decision, holds a question of yours without its answer or a reply of yours on its way, that you watch or snoozed, or that lists a task still open. Main, the VPs and other org nodes are never such a task. Reopen it, or write on it, and it does not close this way again for the same completion. Off: these cards wait for your Acknowledge, as before.',
    summary: 'A completed task\'s answered threads with nothing unread close a day after: Done for a day, then Archived.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_one_matter_open',
    name: 'An answer older than your message is never filed as its answer',
    description: 'A reply an agent wrote over a minute before your message is never filed as the answer to it: your message says "No reply yet" until a reply comes after it. A letter\'s answer goes by the time of its letter. Off: such a reply may be filed as the answer.',
    summary: 'A reply written before your message is never filed as its answer.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'threads_search',
    name: 'Search finds threads',
    description: 'Every request in your threads (your words, the replies under it, the thread title, the agent that keeps it, its status and times) goes into a search index of its own on this machine, so every other search ranks exactly as before. Search finds it by its words the moment it is filed and by meaning once it is indexed for meaning, closed and done threads too, marked as such. The search on Home gains a Threads filter and the phone search a Threads group; a row opens the thread. An agent\'s Threads view gets a search field too (always shown on a computer; found threads show as their cards, best match first). Off: no thread is indexed, searched or shown, and the thread index is deleted. It is not part of Threads when you turn them on, since it builds an index on disk and reads your threads with a model: it is set in config.yaml (experimental.threads_search) or by "Every experiment on".',
    summary: 'Search finds your threads by words at once and by meaning once indexed; a Threads group opens them.',
    default: false,
    inThreadsSet: false,
  },
  {
    id: 'threads_conversation_status',
    name: 'A thread and each of its messages show their own status',
    description: 'On the Threads cards and the thread cards in the chat, each message shows its own status: Needs you, Snoozed (with the time it comes back) or Acknowledged; WIP while the agent has not answered your ask yet. The card\'s head shows the thread\'s, the most urgent of its messages winning: Needs you (a decision waits on you, or words for you you have not acknowledged or answered), WIP (the agent has it), Snoozed (you or the agent put it aside, until its time) or Done. Only acting on a message changes it: seeing one does not. A message of the agent can be snoozed for a while on its own. The head shows the thread\'s title and a one-line summary under it, and a Threads card its folded Description, then its conversations oldest first, older ones behind Load earlier. Needs "Threads keep numbered requests and replies": a thread written without them shows its status as before. Off: the cards show their status as before.',
    summary: 'Each message shows its own status; the thread shows the most urgent: Needs you, WIP, Snoozed or Done.',
    default: false,
    inThreadsSet: true,
  },
  {
  id: 'phone_plugin_apps',
  category: 'screens',
  name: 'Plugin apps on the phone',
  summary: 'The phone\'s Settings gets an Apps row that opens the apps your plugins add.',
  description: 'The Walnut app on a paired phone gets an Apps row in its Settings. It lists every app a plugin added to this Walnut, and a tap opens that app on the phone, signed in as the phone, doing what it does in the console: the same plugin, the same data. Back returns to the list and Done closes it. A plugin added or turned off on the computer shows up or leaves the list by itself. Off: the phone has no Apps row; plugin apps open only in the console.',
  default: false,
},
  {
    id: 'pin_family_moves',
    category: 'notes',
    name: 'Subtasks move with their parent\'s pin',
    summary: 'Pin, unpin or move a task to another tier and its pinned subtasks go with it.',
    description: 'When you pin a task, unpin it or move it to another tier (Focus, Satellite, a tier of your own), every pinned subtask of it goes to the same place, and so do theirs: from the task menu, a drag, the board, an agent or the phone. A subtask that is not pinned stays unpinned, and moving a subtask never moves its parent. Undo puts each task back where it was. Off: only the task you picked moves, except on the Home board, which moves the subtasks drawn in its card.',
    default: false,
  },
  {
    id: 'sync_masks_credentials',
    category: 'agents',
    name: 'Codes and passwords stay out of shared task services',
    summary: 'A task service others read gets a task\'s notes and summary with codes and passwords hidden.',
    description: 'When a task syncs to a service others read (one whose check is on in Settings > Task providers), a code, a password or a key in its notes or its summary goes out as •••. Your notes in Walnut keep every word, and a hidden line that comes back from the service never replaces yours. A service only you read gets them as written. Off: notes and summaries go out as written.',
    default: false,
  },
  {
    id: 'held_notes_visible',
    category: 'chats',
    name: 'Messages that wait show in the session chat',
    summary: 'A session chat says how many held messages wait for its next message, and lists them when you open it.',
    description: 'Notes sent to a session with no reply wanted (a task\'s quiet note, a script\'s no-reply note, Walnut\'s own notices) ride the session\'s next message, or go on their own once the oldest waited 15 minutes or 10 wait (Walnut\'s own notices only ride the next message). At the bottom of the chat one quiet line says "N held messages"; open it to read each one\'s title, its sender, when it came and when it goes, and close it again. Nothing shows when nothing waits. Off: the notes wait and go the same way, unseen in the chat.',
    default: false,
  },
  {
    id: 'mail_preview_skips_warning',
    category: 'mail',
    name: 'Mail previews skip the outside-sender warning',
    summary: 'A mail\'s preview starts at its own words, not at a "this came from outside" warning.',
    description: 'In the Mail list, a preview that begins with the warning some organizations add to mail from outside ("CAUTION: This email originated from outside...") shows the message\'s own first words instead. The message is not changed: the reader still shows the warning.',
    default: false,
  },
  {
    id: 'org_rules_panel',
    category: 'teams',
    name: 'ORG rules and memory on the Org page',
    summary: 'Read and edit the rules and memory of the CEO, each VP and each Director.',
    description: 'The Memory & instructions panel of the CEO and of each VP gets an ORG rules & memory section: up to 20 rules (what every session under it must do) and 20 memories (what the org learned, with its proof), each 1 to 3 sentences, each saved as you add, edit or delete it. A Director\'s right-click menu on the Org page opens the same lists for its team. The sessions read them whatever this switch says. Off: agents still read and write them (org_rules, org_rule_write); you see them as the org-rules.md note of each node.',
    default: false,
  },
  {
    id: 'session_context_layers',
    category: 'chats',
    name: 'See what a task session reads',
    summary: 'A session\'s menu shows each part of what it reads, with its size and its words.',
    description: 'A task session\'s menu (on the phone too) gets "What it reads", in three groups. At its start: each part of the prompt it started with, as stored (its opening and settings, where work lives, how we work, your USER.md, any core instructions). With its messages: a preview of what its next message would carry now (Walnut\'s tool instructions, the ORG rules and memory, team guidance and the other notes due then), and when each was last told. After a compaction: a preview of what Walnut would add if it compacted now. Its first request\'s measured size is said at the foot. A click on a row shows its words. A Director\'s menu also gets Memory & instructions, to read its own MEMORY.md. Off: neither shows; the sessions read the same either way.',
    default: false,
  },
  {
    id: 'threads_chat_cards',
    name: 'Thread cards in the chat',
    summary: 'In a task\'s chat, the part of a reply that answers a thread is drawn as that thread\'s card.',
    description: 'In the chat of a task that keeps Threads, the part of an agent\'s reply that answers one thread is drawn as that thread\'s card: its title, its parent and its state on top, the words as the chat draws them, and Acknowledge under them, the same as on the Threads list. Everything else in the reply stays as it is. A card finds its message, and so its state and its Acknowledge, only with "Show which thread a message is about" and "Link a reply to the threads its turn wrote" on too. It is a mode of the + menu\'s Threads row, On, as cards, picked per task; On alone draws the chat as before. Off: the chat draws every reply as before.',
    default: false,
    inThreadsSet: true,
  },
  {
    id: 'companion_owns_asks',
    category: 'away',
    name: 'The cloud companion asks you while your Mac is away',
    summary: 'While your Mac is away, an approval a session asks for reaches your phone through the cloud companion.',
    description: 'While your Mac is away and the cloud companion leads a host, an approval a session on that host asks for (walnut approve, a Git push) is kept by the companion: your phone lists it, and your answer lets the command go on without waiting for your Mac. The companion then judges those asks in your Mac\'s place; it does so only when it also has the lead-approvals capability and your Mac can take the asks back. While it is on, your Mac also gives the companion a copy of your phones\' notification rows, so a companion that holds an APNs key of its own can ring your phone for such an ask. It gives it a copy of every approval your Mac itself asks you for, with its full words, while that approval waits: you can then read and answer those on your phone while your Mac is away, and the companion keeps your answer until your Mac is back, which alone acts on it. Off: such an ask waits until your Mac is back, an approval your Mac asked for can only be answered there, and the companion\'s copies are emptied. Turning it off stops new asks only: one the companion already keeps stays in your lists, and you can still answer it, until it ends. "Every experiment on" does not turn this on: it changes which machine judges an approval, so it keeps its own switch.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'companion_own_machine',
    category: 'away',
    name: 'The cloud companion answers its own sessions while your Mac is away',
    summary: 'While your Mac is away, a session on the cloud companion\'s machine gets the same answers as one on your other machines.',
    description: 'Your other machines each run a Walnut server that answers the sessions there from its copy while your Mac is away. On the cloud companion\'s machine the companion is that server. With this on, a session there can list all your tasks, read conversations, projects, your inbox and its own directory, and pin a task, without waiting for your Mac. What the companion keeps no copy of still says it needs your Mac, and a task you keep only on your Mac is never told there. That machine also keeps to the session limit you set for it while your Mac is away: what an agent starts past it waits for your Mac, and a message you send yourself always goes in. And a message from a session on another machine starts a stopped session again, on any of your machines. Starting a new session there has its own switch, and a session that asks to stop one still waits for your Mac. Off: such a session gets fewer answers and a stopped one waits for your Mac, as before. It keeps its own switch: "every experiment on" does not turn it on.',
    default: false,
    // It widens what a session reads and writes, and what a message starts, while the Mac is away: only its own switch turns it on.
    ownSwitchOnly: true,
  },
  {
    id: 'companion_starts_sessions',
    category: 'away',
    name: 'The cloud companion starts new work on its own machine while your Mac is away',
    summary: 'While your Mac is away, a task for the cloud companion\'s machine starts there at once, not when your Mac is back.',
    description: 'A task made while your Mac is away, whose project (or the start itself) names the cloud companion\'s machine, starts there right away when a session on that machine starts it, or when you press Start on the task in Walnut\'s web page, on your phone or any other device. A new session you open for that machine in the phone app or on the web page starts there too, with its task. So does the first start of a task your Mac had before it went away, when the companion has its newest version and the task has no session yet; back, your Mac waits for word from that machine before it starts such a task itself, and if both did start it, both sessions stay and you pick. What only your Mac does (a workspace of its own, pictures, voice, another engine than Claude Code) still waits for it, and the answer says so. You see its session on your phone, can write to it and stop it, and your Mac takes it over with all it did when it is back. It keeps to the session limit you set for that machine: past it, a start an agent asks for waits for your Mac, and the answer says why. It needs "The cloud companion answers its own sessions while your Mac is away" to be on too, and an up-to-date Walnut on your Mac. Off: every start waits for your Mac, as before; a session already running goes on. It keeps its own switch: "every experiment on" does not turn it on.',
    default: false,
    // It starts processes on that machine while the Mac is away: only its own switch turns it on.
    ownSwitchOnly: true,
  },
  {
    id: 'hosts_start_while_away',
    category: 'away',
    name: 'Your other machines start your Mac\'s tasks while it is away',
    summary: 'While your Mac is away, a task placed on another machine gets its first start there at once, not when your Mac is back.',
    description: 'A task your Mac made, with no session yet, placed on one of your other machines: a plugin\'s job or a session on that machine can start it there while your Mac is away. That machine asks the cloud companion first. The companion gives a task to one machine only, when it has the task\'s newest version, nothing started it anywhere and your Mac is not heard, and writes that down before it says yes. Back, your Mac waits for that machine before it starts such a task itself (Start now does not wait), and takes the session over with all it did; if both did start it, both sessions stay and you pick. Never started this way: a task you keep local or private, one with a workspace or a pod of its own, a lead, one that has a session or a start already, one placed on another machine. It needs "The cloud companion starts new work on its own machine while your Mac is away" to be on too, a cloud companion that can be reached, and an up-to-date Walnut on each of them. Off: such a start waits for your Mac, as before; a session already running goes on. It keeps its own switch: "every experiment on" does not turn it on.',
    default: false,
    // It starts processes on more machines while the Mac is away: only its own switch turns it on.
    ownSwitchOnly: true,
  },
  {
    id: 'engine_direct',
    category: 'away',
    name: 'Reach every engine\'s sessions while your Mac is away',
    summary: 'While your Mac is away, your messages and stops reach Codex and every other engine on another machine at once.',
    description: 'A message you send to a Claude Code session on another machine goes there directly while your Mac is away. With this on, a session of any other engine (Codex, Gemini and the rest) is reached the same way: your message, an interrupt, a stop, your answer to a permission request and a message from another session, each once. A stopped session starts again with the settings it last ran with, never with more permission. A message for an engine that takes no words into a running turn waits for the turn to end, and changing the mode or model of such a session still waits for your Mac. It takes effect without a restart; a machine the cloud companion leads already hears of a change within seconds. Off: such a session is reached only through your Mac, as before. It keeps its own switch: "every experiment on" does not turn it on.',
    default: false,
    // It changes who starts and stops an engine's process while the Mac is away: only its own switch turns it on.
    ownSwitchOnly: true,
  },
  {
    id: 'restart_handover',
    category: 'hosts',
    name: 'Restarts without a disconnect',
    summary: 'A restart of this computer\'s Walnut server hands over to the new one, so open pages stay connected.',
    description: 'When a deploy or an update restarts the Walnut server on this computer, the new server starts beside the old one, takes the same port, and the old one hands over its work and exits. Pages and the app wait a moment for the new server instead of losing their connection and backing off. A server that cannot hand over restarts as before. Off: a restart stops the old server first, then starts the new one. "Every experiment on" does not turn this on: it changes how this computer\'s Walnut server is replaced, so it keeps its own switch.',
    default: false,
    // It changes how the production server is replaced: only its own switch turns it on.
    ownSwitchOnly: true,
  },
  {
    id: 'host_update_handover',
    category: 'hosts',
    name: 'Host updates without a gap',
    summary: 'An update of another machine\'s Walnut server starts the new version first, then hands over, so commands there wait less.',
    description: 'Each of your other machines updates its Walnut server by itself. With this on, the new version starts and loads beside the running one, which keeps taking commands until the new one is ready to take over; then it answers what is in flight, hands over its sessions and exits. Commands sent in between wait a moment and go on. A machine picks it up with its next update: that one still stops the old version first, the ones after it hand over. A machine whose service is not the full Walnut server, or whose update cannot hand over, updates as before. Off: the old version stops first, then the new one starts, and commands to that machine wait until it is up. "Every experiment on" does not turn this on: it changes how a Walnut server on another machine is replaced, so it keeps its own switch.',
    default: false,
    // It changes how a service on another machine is replaced: only its own switch turns it on.
    ownSwitchOnly: true,
  },
  {
    id: 'net_survives_restart',
    category: 'hosts',
    name: 'Host links stay up through a restart',
    summary: 'Links to your other machines stay up while this computer\'s Walnut server restarts.',
    description: 'When a deploy or an update restarts the Walnut server on this computer, its host network connection keeps running and the new server takes it over, so links to your other machines do not drop for several seconds. A connection that no server takes over within 45 seconds ends by itself, and a new version of it still starts fresh. Off: the connection stops and starts again with the server, as before. "Every experiment on" does not turn this on: it changes how a process on this computer outlives the server, so it keeps its own switch.',
    default: false,
    // Process lifecycle on this computer (a child that outlives the server): only its own switch turns it on.
    ownSwitchOnly: true,
  },
  {
    id: 'hidden_page_rests',
    category: 'screens',
    name: 'A hidden window rests',
    summary: 'A hidden Walnut window or tab stops drawing what its chats stream and stops reading the server on each change.',
    description: 'While the app\'s window is hidden or covered (or the tab is in the background), its open chats keep what streams in without drawing it, and the reads a change asks for (a tool\'s decision labels, a session\'s record, a routine, a node\'s threads, the update check) wait. Shown again, the chats show everything that came meanwhile, and each waiting read runs once. Off: a hidden window draws and reads as a shown one does, as before.',
    default: false,
  },
  {
    id: 'threads_sweep',
    name: 'Sweep the Threads view: one key to the next card that needs you',
    summary: 'A key at the top of the Threads view counts the cards that need you and goes to the next; Enter acknowledges it.',
    description: 'The Threads view gets a bar at its top that counts the cards that need you, to read or to decide ("3 need you"). Pressing it goes to the next of them, in the order the list draws them, opening its group when it is folded; Enter acknowledges that card and goes to the next, and on a card that waits on your decision the number keys pick an option. When none is left the bar says "All seen". Cards that were already unread when you turned this on are in the count too, and in one quiet line ("18 older cards not marked") with "Acknowledge all before" and that day, which marks them seen in this view or in every Threads view in one act, closes nothing, leaves every decision yours to decide, and can be taken back with one Undo for 15 minutes. Off: the Threads view as before.',
    default: false,
    inThreadsSet: true,
    ownSwitchOnly: true,
  },
  {
    id: 'safari_extension',
    category: 'screens',
    name: 'Walnut in Safari',
    summary: 'Settings, Browser extension shows how to turn on the Walnut extension the Mac app carries for Safari.',
    description: 'The Walnut Mac app carries the Walnut browser extension for Safari: passwords from your vault, the quick question about a page, and Walnut agents, as in Chrome and Firefox (Safari has no side panel: the toolbar popup is the same page). With this on, Settings, Browser extension offers Safari beside Chrome and Firefox with its steps (open the Walnut app once, then turn Walnut on in Safari\'s Settings, Extensions), and the connect page shows them in Safari. Off: Safari is not offered there, as before; the extension stays in the app, off until you turn it on in Safari.',
    default: false,
  },
  {
    id: 'mac_battery_alert',
    category: 'power',
    name: 'Tell me before my Mac runs out of battery',
    summary: 'A letter and a phone notification when the Mac on battery gets low, before it goes to sleep.',
    description: 'While the Mac runs on battery, Walnut reads its charge every minute. At 15% (or when macOS estimates 30 minutes or less, twice in a row) you get one letter and a phone notification saying to plug it in, and a second notification at 5% (or 10 minutes). macOS puts the Mac to sleep at about 1%, and Walnut on it stops there: its scheduled jobs, alerts and sessions wait until it is back. This notification goes out while quiet holds the others, since after quiet it would come too late, and it is marked time-sensitive, so your phone\'s Focus settings decide whether it rings. The letter archives itself once the Mac is on power. Off: nothing is read or sent, as before.',
    default: false,
  },
  {
    id: 'mac_wake_room',
    category: 'power',
    name: 'Keep disk space for when my Mac wakes from an empty battery',
    summary: 'Holds up to 8 GB while the battery runs out, and gives it back the moment the Mac wakes.',
    description: 'When the battery is empty, macOS saves its memory to the disk and turns off. On a Mac with Apple silicon it takes nearly all the free space for that, so for about a minute after the wake the disk is full and apps can fail to save. With this on, under 10% battery, on battery or on a charger too weak to keep up, Walnut holds up to 8 GB of free space (always leaving 20 GB for macOS), so macOS cannot take it, and frees it within seconds of the wake. It also frees it as soon as a strong enough charger is in, or the battery is back at 12%. It changes no macOS setting and writes no data. Off: nothing is held, as before.',
    default: false,
  },
  {
    id: 'mac_charger_blink',
    category: 'power',
    name: 'Keep my plugged-in Mac awake when its charger blinks',
    summary: 'A charger that cuts out for a moment no longer puts a Mac to sleep that is set to never sleep on power.',
    description: 'macOS has one sleep setting for power and one for battery. When the charger cuts out for a second, the battery setting applies at once, and a Mac nobody is using can go to sleep and stay asleep after the power is back. With this on, while the Mac is on power and its own setting there is "never sleep", Walnut holds off that idle sleep, and for 5 minutes after the power goes. It changes no setting; the display still turns off, and closing the lid or choosing Sleep still works.',
    default: false,
  },
  {
    id: 'trigger_ack_streak_note',
    category: 'agents',
    name: 'A trigger that keeps waking an agent for nothing says so',
    summary: 'After three fires in a row that its agent answered with nothing to do, the next fire asks the agent to fix the check.',
    description: 'Walnut notes how the agent ended each turn a trigger fire started. When three fires in a row ended with only the agent\'s acknowledgement line and no change made (nothing needed doing), the next fire carries one more line, inside Walnut\'s own message, asking the agent to move what it checked into the trigger\'s own check script, so it fires only when something is found, or to delete the trigger; while that goes on it says so again about every 11th fire, and a change to the trigger starts the count over. Off: the counting goes on (the log and trigger_list show it), and no fire carries the line.',
    default: false,
  },
  {
    id: 'web_search_skill',
    category: 'agents',
    name: 'Agents on every machine can search the web',
    summary: 'Gives the agents on each of your machines a web search that needs no key or account.',
    description: 'Walnut puts one more skill, walnut-web-search, on every machine it runs on, so an agent there can run `walnut search-web "<query>"`. The search runs on that machine and asks a public service (Exa, then Parallel) at its free rate limit, so it works while your other machines sleep. What the agent searches for is sent to that service. Off: the skill is taken off again.',
    default: false,
  },
  {
    id: 'new_hosts_keep_no_notes',
    category: 'notes',
    name: 'New machines keep no copy of your data',
    summary: 'A machine you add from now on keeps no copy of your notes, tasks, conversations or inbox unless you turn it on for it.',
    description: 'Your notes and conversations are plain files, so each machine that keeps a copy is one more place they can be read. With this on, a machine you add starts with its Notes switch and its Run Walnut switch off: it runs your sessions and keeps your memory (with its daily logs and session summaries) and your skills. A session there reads the rest from your main computer, and its notes from your cloud companion while your computer is away. Machines you have already keep what they have; one whose address you change counts as new, and turning this off and on again counts every machine you have then as one you had. With no cloud companion, notes cannot be read there while your computer is away.',
    default: false,
  },
  {
    id: 'watch_guard',
    category: 'agents',
    name: 'Watches that stop are found and repaired',
    summary: 'A trigger, routine or other watch that stopped working and stays broken is told to the task above it.',
    description: 'Every five minutes Walnut looks at everything that is meant to tell someone something later: triggers, routines, task watches, wait clocks, health metrics, mail waiting for the router, and reminders a check said it must send by a time. One that stopped, cannot read, or stayed quiet past its time is told once to the task that owns it; still broken hours later, once to the task above it. A closed or stopped owner is passed over. What you paused is never reported. Walnut Health also watches Walnut\'s own clocks and has an agent look at one that hangs or keeps failing. Off: the first notice is the only one.',
    default: false,
  },
] as const;

/**
 * Experiments that ended on (their behavior is now everyone's): a client built while one was a
 * switch (an older phone app) still asks for it by id, so clients are told it is on.
 * camera_capture: the chat box's Camera, 2026-11-21. follower_on_every_host: a follower Walnut on
 * every host the person did not turn it off for (core/host-server/follower-default.ts), 2026-11-24;
 * a stored choice of it stays in the config for older releases and is ignored here.
 */
export const GRADUATED_EXPERIMENTS: readonly string[] = ['camera_capture', 'follower_on_every_host'];

/**
 * Experiments of Threads that were removed (2026-12-18, the simpler Threads design; 2026-12-20,
 * threads_related, threads_one_id and threads_request_view, never turned on by their own switch;
 * 2026-12-21, threads_work_ended_tell: a listed task's merge or completion no longer wakes the
 * thread's owner, who hears that task's news through its own channels; 2026-12-25, threads_join_later and
 * threads_decision_one_card: the agent in charge merges cards, Walnut never does by itself, and a card named
 * as replaced keeps its replies; 2026-12-26, threads_compact_ask: no reminder asks how unread replies are
 * shown, each is his to read on its own, and
 * threads_card_check: no card an agent opens is refused for resembling another; 2026-12-27, threads_card_whole,
 * threads_card_full, threads_ask_is_needs and threads_done_has_result: no second model grades an agent's card or its
 * done line, what a good card holds is said once in its prompt; 2026-12-28, threads_request_readable: the agent titles each
 * request itself on its card line, no second model writes it;
 * threads_hand_quoted: a text that quotes his words no longer lists its task on their card, the agent names the thread): the behavior of each one off is everyone's, and the code behind it on is gone. A stored choice stays in the config
 * as an unknown flag and does nothing, but one turned on still says its config chose Threads
 * (threadsExperimentOn), and every client is told it is off (effectiveExperimentalFlags), so an older
 * phone or page that reads one by id stops applying its rule.
 */
export const RETIRED_THREADS_EXPERIMENTS: readonly string[] = [
  'threads_audit', 'threads_auto_merge', 'threads_merge_lossless', 'threads_card_reasons', 'threads_seen_check',
  'threads_dup_record', 'threads_reminder', 'threads_reminder_quiet', 'threads_list_hidden', 'threads_below',
  'threads_hand_quoted', 'threads_related', 'threads_one_id', 'threads_request_view', 'threads_each_question', 'threads_matter_home', 'threads_work_ended_tell',
  'threads_join_later', 'threads_decision_one_card', 'threads_compact_ask', 'threads_card_check',
  'threads_card_whole', 'threads_card_full', 'threads_ask_is_needs', 'threads_done_has_result',
  'threads_request_readable',
];

/**
 * Parts of Threads that ended on (2026-12-25): each reads as Threads do, whatever its own old choice says.
 * No server code reads one any more (it asks threadsOnNow, org/keeps-threads.ts); the page and the
 * phone still read them by id, so each stays in what they are told. Why they ended on: a session is told to answer with card lines wherever Threads are on, so an
 * install with one of these off would drop a decision its agent asked for, and tell nobody. Numbered
 * requests (threads_requests) stood in no set, so Threads on without them kept a decision he had
 * answered in the chat under Needs you (org/opener-answered.ts reads numbered threads only).
 */
const THREADS_ALWAYS_PARTS = ['threads_kept_by_walnut', 'threads_reply_tag', 'threads_one_matter', 'threads_reply_is_card', 'threads_requests'] as const;
const alwaysWithThreads: ReadonlySet<string> = new Set(THREADS_ALWAYS_PARTS);

/**
 * Experiments of Threads that ended on (2026-12-19, the simpler Threads design): the agent alone files
 * his messages (threads_agent_files), his chat message stays chat until the agent opens or joins a
 * thread for it (threads_chat_first), and a thread for his chat is opened by one call
 * (threads_explicit_open); and the parts named below with their day. The behavior of each one on is everyone's with Threads on. A stored choice
 * stays in the config and does nothing, but one turned on still says its config chose Threads
 * (threadsExperimentOn), and every client is told each is on exactly when Threads are
 * (effectiveExperimentalFlags), so an older phone or page that reads one by id keeps applying its rule.
 */
export const GRADUATED_THREADS_EXPERIMENTS: readonly string[] = [
  'threads_agent_files', 'threads_chat_first', 'threads_explicit_open',
  // 2026-12-25: every install with Threads on had these on; the behavior without each is gone.
  'threads_done_group', 'threads_close_settled', 'threads_reply_said',
  // Walnut puts no thread under a parent by itself (the agent says it). What clients read by
  // this id is only whether to draw the parents it gave before, and those stay: told off, a phone would drop them.
  'threads_layers_auto',
  ...THREADS_ALWAYS_PARTS,
];

export type ExperimentalFeatureId = typeof EXPERIMENTAL_FEATURES[number]['id'] | typeof THREADS_ALWAYS_PARTS[number];

/**
 * The groups Settings, Experimental draws its switches in, since one flat list of every switch is
 * too long to scan. Every registered experiment carries a
 * `category`, except the parts of Threads, which have no row (`needsThreads`):
 * tests/core/experimental-categories.test.ts fails on one without it, so a new experiment is placed
 * when it is added. The order here is the order on the page; inside a group the switches keep the
 * registry's order.
 */
export const EXPERIMENT_CATEGORIES = [
  { id: 'chats', title: 'Session chats' },
  { id: 'teams', title: 'Leaders, teams and decisions' },
  { id: 'screens', title: 'Sidebar, apps and screens' },
  { id: 'notes', title: 'Tasks, notes and usage' },
  { id: 'mail', title: 'Mail and calendars' },
  { id: 'code', title: 'Code tasks' },
  { id: 'hosts', title: 'Hosts, machines and restarts' },
  { id: 'away', title: 'While your Mac is away' },
  { id: 'power', title: 'Battery and sleep' },
  { id: 'voice', title: 'Voice' },
  { id: 'agents', title: 'Agents and tools' },
] as const;

export type ExperimentCategoryId = (typeof EXPERIMENT_CATEGORIES)[number]['id'];

/** The group an experiment is drawn in; `undefined` for one nobody placed (the page draws it under "More"). */
export function experimentCategory(id: string): ExperimentCategoryId | undefined {
  const found = (EXPERIMENTAL_FEATURES as readonly { id: string; category?: ExperimentCategoryId }[]).find((f) => f.id === id);
  return found?.category;
}


/** Unknown boolean flags stay on disk for newer versions, but have no effect here. */
export type ExperimentalFlags = Record<string, boolean>;

/**
 * A key in the same flag map that names no experiment: on, every experiment whose own switch was
 * never set reads as on, each new one included as soon as it ships (for people who build or test
 * Walnut), except the few that keep their own switch (keepsOwnSwitch). An experiment's own choice still wins, so one that misbehaves can be turned off alone.
 * An older Walnut keeps it as an unknown flag and ignores it.
 */
export const EVERY_EXPERIMENT = 'every_experiment';

export function everyExperimentOn(flags: ExperimentalFlags | undefined): boolean {
  return flags?.[EVERY_EXPERIMENT] === true;
}

/**
 * Each experiment by its id, read once. Every card and row asks about its switches on every draw,
 * so a search of the whole list per question adds up on a busy page; a map lookup does not.
 * tests/core/experimental-by-id.test.ts.
 */
const FEATURE_BY_ID: ReadonlyMap<string, (typeof EXPERIMENTAL_FEATURES)[number]> = new Map(EXPERIMENTAL_FEATURES.map((f) => [f.id, f]));
const ownSwitchOnly = (feature: (typeof EXPERIMENTAL_FEATURES)[number]) => 'ownSwitchOnly' in feature && feature.ownSwitchOnly === true;

/**
 * A part of Threads that comes on with Threads (`inThreadsSet: true` in the registry:
 * Settings lists Threads as one switch, so turning Threads on turns on the whole set). A part out of
 * the set (`inThreadsSet: false`: a storage format, or one measured alone) reads as before.
 * tests/core/threads-part-values.test.ts holds that every part of Threads says which it is.
 */
const inThreadsSet = (feature: (typeof EXPERIMENTAL_FEATURES)[number]) => 'inThreadsSet' in feature && feature.inThreadsSet === true;

/**
 * An experiment "Every experiment on" never turns on (`ownSwitchOnly` in the registry): one that
 * copies or downloads all of the user's data, or changes which machine leads. A person who
 * turned every experiment on to try new screens did not ask for that; its own switch does.
 * A part in the Threads set has no switch of its own: it comes with Threads, whatever its
 * `ownSwitchOnly` (read only by a test run's own Threads, THREADS_BY_RUN).
 */
export function keepsOwnSwitch(id: ExperimentalFeatureId): boolean {
  const feature = FEATURE_BY_ID.get(id)!;
  return ownSwitchOnly(feature) && !(needsThreads(id) && inThreadsSet(feature));
}

/**
 * The one line Settings shows under an experiment's name: its `summary` when it has one, else its
 * description. A description longer than a help line (tests/web/ui-words-scan.ts HELP_MAX) needs a
 * summary; the description stays whole as the row's hover.
 */
export function experimentSummary(feature: { description: string; summary?: string }): string {
  return feature.summary ?? feature.description;
}

/**
 * Threads as a whole: the experiment `threads`, off by default because an unfinished feature would
 * confuse people who did not turn it on, and every other experiment of Threads needs it (needsThreads).
 */
export const THREADS_EXPERIMENT = 'threads';

/**
 * Experiments of Threads whose id does not say so: with the Brief off the user reads the Threads
 * instead, an acknowledged card is a thread's, and the emoji is asked for in the rules of Threads. tests/core/org/threads-off.test.ts fails on an
 * experiment whose words speak of threads and that is neither here nor named there as a mention.
 */
const THREADS_EXPERIMENTS_BY_NAME_ONLY: ReadonlySet<string> = new Set(['brief_off', 'ack_means_known', 'message_reactions']);

/**
 * Is this an experiment of Threads, one that reads off while Threads are off? Every id that names
 * a thread, so a new one is covered the day it is registered, and the few listed above.
 */
export function needsThreads(id: string): boolean {
  return id !== THREADS_EXPERIMENT && (id.includes('thread') || THREADS_EXPERIMENTS_BY_NAME_ONLY.has(id));
}

/** Every id whose choice says a config chose Threads: the registered experiments of Threads, the retired and the graduated ones. */
const THREADS_EXPERIMENT_IDS: readonly string[] = [...EXPERIMENTAL_FEATURES.map((f) => f.id).filter(needsThreads), ...RETIRED_THREADS_EXPERIMENTS, ...GRADUATED_THREADS_EXPERIMENTS];

/**
 * Experiments this run reads as on where nobody chose: WALNUT_EXPERIMENTS_ON, ids separated by
 * commas. Only the test runs set it (vitest.config.ts, tests/e2e/browser/test-server.ts): their
 * fixtures stand for a Walnut with Threads on, as every Walnut was before Threads became a switch.
 * A person's own choice always wins, and a browser has no such variable: none there.
 */
export function runExperimentIds(): string[] {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return (env?.WALNUT_EXPERIMENTS_ON ?? '').split(',').map((id) => id.trim()).filter(Boolean);
}

/**
 * `threadsExperimentOn` per flags object: every card and row asks about its switches on every draw
 * (FEATURE_BY_ID above), and an unset `threads` is a look at each Threads experiment. A flags object
 * is a value: every writer makes a new one (a settings write, a config read).
 */
const threadsOnBy = new WeakMap<ExperimentalFlags, boolean>();

/**
 * Whether Threads are on. The user's own choice of `threads` wins. Never chosen, they are on for a
 * config that already chose Threads before this switch existed: "Every experiment on", or any
 * Threads experiment turned on by hand, a retired or graduated one included (RETIRED_THREADS_EXPERIMENTS, GRADUATED_THREADS_EXPERIMENTS).
 * Anyone else's are off.
 */
export function threadsExperimentOn(flags: ExperimentalFlags | undefined): boolean {
  if (!flags) return false;
  const own = flags[THREADS_EXPERIMENT];
  if (typeof own === 'boolean') return own;
  if (everyExperimentOn(flags)) return true;
  let on = threadsOnBy.get(flags);
  if (on === undefined) {
    on = THREADS_EXPERIMENT_IDS.some((id) => flags[id] === true);
    threadsOnBy.set(flags, on);
  }
  return on;
}

/**
 * Set beside `threads` by config-manager.ts withRunExperiments when a test run (runExperimentIds)
 * turned Threads on where the config never chose: its fixtures keep the rule from before the
 * one-set Threads (a part with no choice reads "Every experiment on" unless it keeps its own switch,
 * else its default), so the suites do not move. A person's config never holds it.
 */
export const THREADS_BY_RUN = 'threads_by_test_run';

/**
 * What a write keeps of flags read through config-manager.ts withRunExperiments: never the run's mark, nor the
 * `threads: true` the mark says the run supplied (a Settings page sends back the whole map it read,
 * a browser spec puts back what it read: tests/e2e/browser/server-flags.ts).
 * Only what the run itself supplied is dropped: a choice of Threads made with no mark is kept.
 */
export function withoutRunMark<T>(flags: T): T {
  if (!flags || typeof flags !== 'object' || Array.isArray(flags)) return flags;
  const sent = flags as Record<string, unknown>;
  if (!(THREADS_BY_RUN in sent)) return flags;
  const { [THREADS_BY_RUN]: mark, ...rest } = sent;
  if (mark === true && rest[THREADS_EXPERIMENT] === true) delete rest[THREADS_EXPERIMENT];
  return rest as T;
}

/** Threads are on and nobody chose them but a test run's default (THREADS_BY_RUN): the old rule for their parts. */
const threadsByRunOnly = (flags: ExperimentalFlags | undefined): boolean => flags?.[THREADS_BY_RUN] === true;

export function experimentalEnabled(flags: ExperimentalFlags | undefined, id: ExperimentalFeatureId): boolean {
  if (id === THREADS_EXPERIMENT || alwaysWithThreads.has(id)) return threadsExperimentOn(flags);
  const part = needsThreads(id);
  if (part && !threadsExperimentOn(flags)) return false;
  const feature = FEATURE_BY_ID.get(id)!;
  if (typeof flags?.[id] === 'boolean') return flags[id];
  // A part in the Threads set, with Threads on by a person's choice: on with them (inThreadsSet).
  if (part && inThreadsSet(feature) && !threadsByRunOnly(flags)) return true;
  return (everyExperimentOn(flags) && !ownSwitchOnly(feature)) || feature.default;
}

/**
 * What a client that only reads `flags[id] === true` (the phone) should see: every stored boolean
 * as it is, each registered experiment as `experimentalEnabled` reads it, each graduated one on (one of
 * Threads with Threads) and each retired one off.
 */
export function effectiveExperimentalFlags(flags: ExperimentalFlags | undefined): ExperimentalFlags {
  const out: ExperimentalFlags = {};
  for (const [id, on] of Object.entries(flags ?? {})) if (typeof on === 'boolean') out[id] = on;
  for (const feature of EXPERIMENTAL_FEATURES) out[feature.id] = experimentalEnabled(flags, feature.id);
  // A switch that ended on is on for every client, whatever an old choice on disk says.
  for (const id of GRADUATED_EXPERIMENTS) out[id] = true;
  // A removed switch is off for every client, whatever an old choice on disk says.
  for (const id of RETIRED_THREADS_EXPERIMENTS) out[id] = false;
  // A switch of Threads that ended on is on exactly when Threads are, whatever an old choice on disk says.
  for (const id of GRADUATED_THREADS_EXPERIMENTS) out[id] = threadsExperimentOn(flags);
  return out;
}

export function validExperimentalFlags(value: unknown): value is ExperimentalFlags {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every((flag) => typeof flag === 'boolean');
}
