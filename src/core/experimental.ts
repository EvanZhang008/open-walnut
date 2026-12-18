/**
 * Browser-safe registry. An experiment changes no default until it graduates. One that graduates
 * by its default (`default: true`) keeps its switch, so a person can still turn it off; a stored
 * choice (true or false) always wins, and an older release reads the unset switch as off.
 */
export const EXPERIMENTAL_FEATURES = [
  {
    id: 'leader_status_follows_workers',
    name: 'Leader status follows workers',
    description: 'Show Working while any worker works, Waiting while all open workers wait, and To read when every worker has finished. Requests that need you keep priority.',
    summary: 'A leader\'s status shows what its workers do: Working, Waiting or To read. Requests that need you come first.',
    default: false,
  },
  {
    id: 'leader_hears_outside_direction',
    name: 'Leaders hear when another leader directs their worker',
    description: 'When Main, a VP or another lead gives a worker direction directly, the worker\'s own leader gets one Walnut notice at once: who, what and the request id.',
    summary: 'A worker\'s leader hears at once when another leader gives that worker direction.',
    default: false,
  },
  {
    id: 'usage_task_breakdown',
    name: 'Task costs by day, week or month',
    description: 'On Usage & Costs, open a task in Most expensive tasks to see what it cost each day, week or month of the period.',
    default: false,
  },
  {
    id: 'chat_save_for_later',
    name: 'Save for later in session chats',
    description: 'A "Save for later" item in the Send menu puts the words aside instead of sending them. Saved messages wait above the composer in one line (how many, and the first one); open it to send one, edit, delete or send them all. They never go out until you send them: Stop, a restart or a reconnect never touches them.',
    summary: 'Put a message aside and send it yourself later; several can wait.',
    default: false,
  },
  {
    id: 'chat_reading_split',
    name: 'Reading split in session chats',
    description: 'Read a message on top while you ask below: "Send in split" in the Send menu, and "Read in split" on a message (its hover strip and its right-click menu). The pane on top keeps its place while the chat below goes on.',
    summary: 'Read a message in a pane on top of the chat while you keep asking below.',
    default: false,
  },
  {
    id: 'chat_glass_edges',
    name: 'Glass edges in session chats',
    summary: 'A session chat scrolls on behind its header and the box you type in, which turn to frosted glass.',
    description: 'A session chat scrolls on behind its header, Tree Mode\'s path bar, the threads line above the chat and the box you type in, which turn to frosted glass the text shows softly through, with no hard line where the text meets them. At rest the newest line still ends above the box, and the scroll bar still stops where the box and the header begin. Off: the chat ends at a straight edge above the box, as before. On the phone, the chat scrolls on behind the box you type in the same way.',
    default: false,
  },
  {
    id: 'stable_chat_scrollers',
    name: 'Session chats keep their scroll box',
    summary: 'A session switch keeps the chat\'s scroll box.',
    description: 'When a panel shows another session (a pick in the chat spot, the Org page, a Notes tab, a Home column that takes the place of the one it replaces), the chat\'s scroll box and the boxes around it stay the same page elements and only their contents change. The Mac app then keeps one scrolling layer per box instead of leaving one behind, with its picture memory, every time you switch. Off: every switch builds the chat\'s scroll box again, as before.',
    default: false,
  },
  {
    id: 'chat_render_window_bound',
    name: 'Lighter long session chats',
    summary: 'A long session chat keeps only the turns around where you read, so it stays light.',
    description: 'A session chat you read away from its newest message keeps about 500 rows around where you read: "Load earlier turns" opens older turns as before, and the turns far below drop until you scroll back down to them, where they come back in order. A long history read from its start then stays light, also in the Mac app. Off: every turn the chat opened stays drawn until you leave it.',
    default: false,
  },
  {
    id: 'chat_reader_anchor',
    name: 'Session chats keep the line you read',
    summary: 'When something above the line you are reading changes height, that line stays where it is.',
    description: 'When you read a session chat away from its newest message, the line you are reading stays still while things above it change height after they appeared: a thread card that gains replies, a picture that finishes loading, a code block that finishes formatting, hidden lines shown later. Right after you click a button or a link in the chat, what you clicked stays under the pointer instead. Nothing is corrected while the chat is scrolling. Off: only some of these changes keep your place, as before.',
    default: false,
  },
  {
    id: 'chat_send_keeps_place',
    name: 'A send keeps your place',
    summary: 'A message you send while reading earlier in a conversation leaves it where you read.',
    description: 'When you send a message while reading earlier in a conversation, the conversation stays where you read instead of going to its newest message: a session chat (every page of Tree Mode too), a letter\'s conversation, a review card\'s conversation and the quick bar\'s answers. The phone\'s chats and session chats do the same. At the newest message, a send still shows what you sent and its answer. A quote you put in the composer leaves the chat where you read too. Your own scroll takes you to the newest message, and so does the arrow at the bottom of a session chat or of a phone chat; the arrow carries a red dot while a message you sent from earlier was not sent. Off: every send goes to the newest message, as before.',
    default: false,
  },
  {
    id: 'phone_session_page_copy',
    name: 'Session chats open at once on the phone',
    summary: 'A session chat you opened before shows its messages the moment you tap it, then catches up.',
    description: 'On the phone, a session chat you opened before shows the messages it had when you left it the moment you tap it, instead of a blank page while the Mac answers (half a second to two seconds for a long session). The newest messages then come in from the Mac as before, and nothing you read moves while they do. The phone keeps a copy of the last 200 messages of each chat you opened, up to 24 MB in all, and forgets them when you disconnect it. Off: every session chat waits for the Mac before it shows a message, as before.',
    default: false,
  },
  {
    id: 'chat_hidden_parts',
    name: 'Hidden parts shown in session chats',
    summary: 'What Walnut hides in a session chat shows where it was written, in its own colour.',
    description: 'What Walnut hides in a session chat shows where it was written, in its own colour: the lines an agent writes for Walnut (the tasks line, the turn-end marker, the status report) stay at their place in its reply, while it is written and after, and a run of thread lines (card lines, a status block a session wrote and its tag) is one line there that opens to them, a turn that only acknowledged a note opens to the marker itself, and what is long is one line that opens in place: the hints Walnut sent with a message of yours, under it, a reply sent back for its language, above its rewrite, and beside the message they stand by the lines no chat draws: a note Walnut wrote for the agent alone, and the engine\'s own bookkeeping (a turn\'s duration, hook summaries, background task notices, its state lines counted). A switch under this one keeps the engine\'s lines or shows only what Walnut hides. A way to check what an agent wrote and what Walnut added. Copying a reply still copies only its words. With it on, the "Hidden by Walnut" fold under a reply is not drawn: its lines are in place. Off: the chat shows only the words, as before.',
    default: false,
  },
  {
    id: 'thread_id_links',
    name: 'Thread ids open their thread',
    description: 'A thread id written in a reply, a message, a thread card or a letter (th-..., or [words](thread:th-...)) is a link: a click opens the Threads view of the task that holds it, at that card, a closed one too. An id no thread has stays plain text and a click says so. Off: thread ids are plain text, as before.',
    summary: 'A thread id written in text is a link that opens that thread in its task\'s Threads view.',
    default: false,
  },
  {
    id: 'router_tidies_noise_mail',
    name: 'Mail router tidies noise',
    description: 'When a mail router judges an email to be noise, Walnut marks it read and moves it from the inbox to the archive. Nothing is deleted or sent, and its recorded reason says what was done.',
    summary: 'Mail the router judges to be noise is marked read and archived. Nothing is deleted or sent.',
    default: false,
  },
  {
    id: 'isolated_workspace_by_default',
    name: 'Code tasks start in an isolated workspace',
    description: 'Each new code task gets its own copy of the code, so two tasks never edit the same files. It applies when the task\'s folder is in a git repository (the copy is a git worktree) or a workspace plugin manages it. A project\'s own settings can turn it on or off for that project.',
    summary: 'A new code task in a git repository gets its own copy of the code, unless its project turns this off.',
    default: false,
  },
  {
    id: 'apps_stay_open',
    name: 'Open apps stay on the sidebar',
    description: 'An app you open keeps a row on the sidebar until you close it, wherever you go next. A plugin app is pinned on the sidebar only when you pin it, never by itself when it is installed. The Apps page shows the apps you used recently and the ones you pinned there, to open again in one click.',
    summary: 'An app you open keeps a row on the sidebar until you close it.',
    default: false,
  },
  {
    id: 'apps_home',
    name: 'Apps as a home screen',
    description: 'The Apps page shows everything installed together, built-in apps and plugins, as icons or a list, opening on the ones you used recently. Each app has one Open button and one menu; the Store beside it holds what you can add and your sources.',
    summary: 'The Apps page shows built-in apps and plugins together, opening on the ones you used recently.',
    default: false,
  },
  {
    id: 'quiet_rail',
    name: 'Fewer icons on the sidebar',
    description: 'Tasks, Routines, Passwords and Calendar leave the sidebar and open from the Apps page instead. Each keeps its address and its links; turn its switch on in Apps to put it back on the sidebar.',
    summary: 'Tasks, Routines, Passwords and Calendar leave the sidebar and open from the Apps page instead.',
    default: false,
  },
  {
    id: 'router_chat_sources',
    name: 'Router reads chat messages',
    description: 'On: new chat messages (Slack) go to the router that reads your mail, which passes each one, with its link, to the task or VP that owns it. Direct messages, mentions and watched channels count; Router settings can filter each chat account. Off: the chat plugin writes its own letters, as before.',
    summary: 'New Slack messages go to the router that reads your mail, which passes each to the task or VP that owns it.',
    default: false,
  },
  {
    id: 'router_wechat_source',
    name: 'WeChat router',
    description: 'On: new WeChat messages from a WeChat plugin go to a WeChat router of their own (it appears under Routers on the Org page), which passes each one to the task or VP that owns its subject. Direct messages and unmuted groups count by default; Router settings can change which chats it reads. It only reads: it never replies for you. Off: WeChat messages stay in WeChat, as before.',
    summary: 'New WeChat messages go to a WeChat router, which passes each to the task or VP that owns it. It never replies.',
    default: false,
  },
  {
    id: 'plugin_ai_configure',
    name: 'Configure plugins with AI',
    description: 'A "Configure with AI" button on each plugin\'s page in Apps opens a chat beside it: say what to change and Walnut changes the plugin\'s settings, which the page shows at once. Any chat can configure a plugin the same way, with this switch on or off.',
    summary: 'Adds Configure with AI to each plugin\'s page: say what to change and Walnut changes its settings.',
    default: false,
  },
  {
    id: 'payments_always_ask',
    name: 'A step that pays always asks',
    description: 'With approvals off, an agent\'s browser step that buys or pays (a Pay, Buy or Place order button, a form with card details) still waits for your yes. Everything else goes ahead and is listed under Approvals.',
    summary: 'With approvals off, an agent\'s browser step that buys or pays still waits for your yes.',
    default: false,
  },
  {
  id: 'drawing_app',
  name: 'Drawing app',
  description: 'An editable hand-drawn whiteboard saved in Notes, as an app and beside a session.',
  default: false,
},
  {
    id: 'voice_conversation',
    name: 'Voice conversation',
    description: 'A Talk button in a session\'s chat box: speak, and a pause sends what you said; the answer comes back as a short spoken reply read aloud (the full answer stays on screen), and talking again stops it. Uses ElevenLabs when a key is set in Settings, else this device\'s own voice. On the phone, voice mode listens on its own once it is on: a pause sends what you said, the words show in the box as they are heard, and it listens again after the answer.',
    summary: 'Adds a Talk button to the chat box: speak, pause to send, and hear a short spoken answer.',
    default: false,
  },
  {
    id: 'drawing_narration',
    name: 'Record a walkthrough of a drawing',
    description: 'A Record button in the Drawing app: talk while you draw, and Walnut keeps each sentence with the time you said it and the shapes you drew, selected or pointed at then, so the drawing\'s assistant knows which part you meant (for example which table you called the core table).',
    summary: 'Adds a Record button to the Drawing app: talk while you draw, and its assistant knows which part you meant.',
    default: false,
  },
  {
    id: 'agent_window_hides_while_sharing',
    name: 'Hide the agent window while you share your screen',
    description: 'While this Mac shares or records its screen (a meeting app sharing a window, an app or the whole screen), the browser on this Mac keeps Walnut\'s agent window minimized, so an agent\'s pages never show in the share. It stays minimized after the share: open it from the Dock.',
    summary: 'While this Mac shares or records its screen, the agent window stays minimized, so agents\' pages never show.',
    default: false,
  },
  {
    id: 'service_launcher',
    name: 'A launcher keeps each host\'s Walnut server running',
    description: 'Each remote host runs its Walnut server under a small launcher script (systemd, launchd or cron starts it): it restarts the server when it exits or stops answering, tries each new version first and puts the previous one back when the new one does not start or keeps failing in its first 15 minutes. Settings shows each host\'s current version, the one it would go back to, and the last put-back. With it, each host that runs this Walnut\'s server there also runs its sessions in that same Walnut service; hosts.<name>.service_offer: false in the config keeps one host on two programs. On unless you turn it off. Off: hosts keep their plain service, and one that has the launcher gets the plain service back at its next update.',
    summary: 'A launcher restarts each remote host\'s Walnut server when it stops, and puts the old version back if a new one fails.',
    // On by default since the one-service experiments were proven (docs/plan/one-service-every-host.md); a stored false keeps it off.
    default: true,
  },
  {
    id: 'host_call_entry',
    name: 'A host\'s calls go through its own Walnut, also while this computer answers',
    description: 'On a host that runs its own copy of Walnut, a session or plugin job started there from now on sends its Walnut calls straight to that copy, whether or not this computer is there, instead of through the host\'s local session socket; and a message between two sessions on that host is delivered by that copy while this computer answers too, in place of the socket. Sessions already running keep the socket, and a call falls back to it (and a message to this computer) whenever the host\'s copy cannot take it. The answers are the same either way. On unless you turn it off. Off: every call goes through the host\'s local session socket, as before.',
    summary: 'Sessions on a host that runs its own Walnut send their calls to that copy, also while this computer answers.',
    // On by default since the one-service experiments were proven (docs/plan/one-service-every-host.md); a stored false keeps it off.
    default: true,
  },
  {
    id: 'service_without_copy',
    name: 'Small hosts run the one Walnut service, without a copy of your data',
    description: 'A Linux host with too little memory or disk for a copy of your data, or one whose Walnut you turned off, runs the one Walnut service anyway: it runs and keeps its sessions and their writes while this computer is away, but keeps no copy of your data, opens no port and has no console. While this computer is away, its sessions read their own tasks, Boards and requests there; anything else waits for this computer. It needs about 170 MB of memory there, against about 80 MB for a Walnut server that only runs sessions. Needs the service launcher. Off: such a host runs a Walnut server that only runs sessions, as before. "Every experiment on" does not turn this on: it changes what runs on your other computers, so it keeps its own switch.',
    summary: 'Small Linux hosts, and ones you turned off, run the Walnut service with no copy of your data, no port and no console.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'change_status',
    name: 'Change status in link tags',
    description: 'A task\'s change links (pull requests, code reviews, commits) show how far each got inside its link pill: in review, approved, merged, deploying, deployed or blocked. Click the pill for the review and every deploy stage; Walnut tells the task\'s session when a change is approved, fails, is blocked or finishes deploying.',
    summary: 'Link pills for pull requests, reviews and commits show how far each got: in review, approved, merged or deployed.',
    default: false,
  },
  {
    id: 'threads',
    name: 'Threads',
    description: 'Threads file what you ask the CEO, a VP or a task one thread per subject, each with its own card beside the chat and on the Org page. They are still being built and change often. Off: nobody keeps Threads, the CEO and the VPs included; they keep their Brief and what needs you, and every other Threads experiment below stays off and hidden. Threads you already have stay on disk and come back when you turn this on. It reads as on where "Every experiment on" or any Threads experiment was already turned on.',
    summary: 'Early preview: files what you ask as one thread per subject. Off, the threads you have are kept.',
    default: false,
  },
  {
    id: 'task_threads',
    name: 'Threads for every task',
    description: 'Every task keeps Threads, not only the leads: what you ask a task is filed one thread per subject, and its session sees them. A task\'s rows also carry its lines: what it asks of you, does and waits on at once, each with its own state. Turn Threads off for one task in its menu.',
    summary: 'Every task keeps Threads, not only leads: what you ask a task is filed one thread per subject.',
    default: false,
  },
  {
    id: 'threads_modes',
    name: 'Threads modes: off, on, threads only',
    description: 'A Threads row in the session box\'s + menu sets how a task keeps your requests: Off (a plain chat, its threads kept for later), On (the chat with its threads beside it) or Threads only, where the session page is its threads: a list of them and the one you opened, the box files each message under its subject and the agent\'s answers update the threads instead of the chat.',
    summary: 'Pick Off, On or Threads only for a task\'s Threads from the + menu; Threads only turns its page into its threads.',
    default: false,
  },
  {
    id: 'pure_leader',
    name: 'Pure leader',
    description: 'A Pure leader row in the session box\'s + menu and in the draft that makes a task or session, for any task but Main, a VP or an ask: Auto (the default: on while the task has 3 or more subtasks, one still open), On or Off. On, the task plans, splits and hands the work you gave it to subagents and subtasks, runs no command and draws no conclusion of its own (its workers read and conclude; a doubt goes back to them or to a fresh agent), has each piece verified before it tells you it is done, and Walnut reminds it at its first command of its own in a turn, never stopping one. Off, the task works as before, however many subtasks it has.',
    summary: 'Pure leader, Auto, On or Off: a task with 3+ subtasks, or one you turn On, plans, hands on and has it verified.',
    default: false,
  },
  {
    id: 'threads_sqlite',
    name: 'Threads in a database',
    description: 'Threads are kept in a database (org/threads.sqlite) instead of one file per task, so reading and changing one stays quick however many threads a task keeps. The first time it is on, the files are copied to a backup and moved in only when every thread reads back the same. Each task\'s threads file is still written within a minute of a change, so turning this off or going back to an older Walnut keeps every thread.',
    summary: 'Threads are kept in one database, so they stay quick however many a task has. Turning it off loses nothing.',
    default: false,
  },
  {
    id: 'threads_pop_up',
    name: 'Threads pop up to the leaders',
    description: 'A thread of a task that waits on you also shows on the Threads of the tasks above it, its VP and Main: the same card, kept once by the task doing the work. Your reply on it at any level goes straight to that task, and the ones above get one line with their next message instead of a wake. Handing a thread over moves it instead of copying it.',
    summary: 'A thread that waits on you also shows on the leaders above its task, and your reply there goes to that task.',
    default: false,
  },
  {
    id: 'action_needed_everywhere',
    name: 'Action needed in sessions',
    description: 'What a task needs from you (an approval, a question, a letter, a choice) also shows in a strip under its session\'s title bar. It is the same item as on the task\'s row: answer or snooze it in either and it goes from both.',
    summary: 'What a task needs from you also shows in a strip under its session\'s title bar.',
    default: false,
  },
  {
    id: 'top_thread',
    name: 'The first thread above the chat',
    description: 'A chat whose task keeps Threads (Main, a VP, a lead, or a task with Threads on) shows the first of its Threads above the chat, the same card as in Threads with its own reply box: "1 / 16" and the arrows step through every one, the ones that need you first. Hide it to one line that counts them; Show brings it back. Asks that are not threads yet, like a permission prompt, still show above it.',
    summary: 'A chat that keeps Threads shows the first one above the chat, with its own reply box and arrows to step through.',
    default: false,
  },
  {
    id: 'org_leaders',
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
  },
  {
    id: 'reply_turn_threads',
    name: 'Link a reply to the threads its turn wrote',
    description: 'With the thread line on, a reply whose turn wrote one of your threads (a new thread, a new summary, or a move to answered or needs) shows a line under it for each such thread, also when you did not start that turn. Click a line to open that thread.',
    summary: 'A reply shows a thread line for each thread its turn wrote, also in a turn you did not start.',
    default: false,
  },
  {
    id: 'project_first_start',
    name: 'Start new tasks from a project',
    description: 'A new task asks one question, "Work in": a project or a folder. A project that knows where its code comes from (a git checkout, or a workspace plugin with its list of packages) and its host gives every new task a fresh isolated workspace from there, and removes it once the task is done and its work is merged. A folder is tagged with the project whose code it holds, which offers a fresh workspace instead. Projects without a code source, and the Inbox, work in a folder.',
    summary: 'A new task asks where to work: a project or a folder. A project with a code source gives it a fresh workspace.',
    default: false,
  },
  {
    id: 'notes_unified',
    name: 'Notes and artifacts in one tree',
    description: 'Your notes and what Walnut\'s agents keep live in one folder, by project: each project gets its notes, skills, task memory and drawings in artifacts/projects/<project>/, and what belongs to no project sits at the top (notes, skills, memory, drawings). Turning it on moves your notes there at the next restart (a byte-for-byte checked copy first, the old folders kept whole as a backup); turning it off moves everything back. Old note paths keep opening.',
    summary: 'Your notes and what agents keep live in one folder, by project. Switching moves your notes at the next restart.',
    default: false,
  },
  {
    id: 'letters_as_threads',
    name: 'Decision letters wait on the thread',
    description: 'A decision letter from a task that keeps Threads also waits on you as a thread of that task, with the letter\'s buttons on its card. Answer it on the card or in the inbox: either one answers both. The Action needed strip and the counts show it once, as the thread. Letters already waiting get their thread when you turn this on.',
    summary: 'A decision letter also waits on you as a thread of its task. Answer it in either place and both are answered.',
    default: false,
  },
  {
    id: 'quick_bar',
    name: 'Quick bar (Control-Option-Command-Space)',
    description: 'Press Control-Option-Command-Space to open a small bar: it listens at once, shows your words as you speak, and sends them to the CEO, a VP or any task you pick (Tab, or start with "to Walnut VP, ..."). Two seconds after you stop it sends; Esc cancels and any key lets you edit. A small note in the corner shows when the message arrived and the first line of the reply. Command-K opens the same bar with the microphone as you last left it, and Command-Shift-K turns the microphone on or off (Control instead of Command off a Mac). In the Mac app the key works from any app once your Mac app has this version; in a browser, while Walnut is open.',
    summary: 'Control-Option-Command-Space opens a small bar: speak, and your words go to the CEO, a VP or any task you pick.',
    default: false,
  },
  {
    id: 'threads_one_card',
    name: 'One card for what waits on you',
    description: 'A thread that waits on you is one card everywhere it shows: its choices are buttons you click (the recommended one first), your typed reply goes in its box, and it has no Acknowledge, which is for a thread that asks no choice. A task\'s own question lives on its thread instead of a second card, an open thread with an answer reads To read (Done is one you closed), and words you type on a decision letter\'s thread answer that letter, a short yes picking the option it recommends.',
    summary: 'A thread that waits on you is one card everywhere, with its choices as buttons and a box for your reply.',
    default: false,
  },
  {
    id: 'ask_threads',
    name: 'A task\'s question is a thread',
    description: 'When a task asks you something (a question at the end of its turn, or one it sets itself), the question lives on a thread of that task: the open thread it belongs to, or a new one Walnut opens for it, with the question as its title, the background and recommendation under it, and its choices as buttons. The task\'s row on Home, the lead\'s Tasks page and the strip above its chat show that thread\'s card in place of the task\'s own question card. A task with Threads off gets only these threads: nothing else of yours is filed, and it has no Threads view. Live prompts, approvals, letters and Board choices stay as they are, your phone keeps its buttons, and nothing new buzzes it. Off: a task\'s question is its own card, as before.',
    summary: 'A task\'s question for you lives on a thread of that task, which its row shows as one card.',
    default: false,
  },
  {
    id: 'task_list_cards_hidden',
    name: 'Task lists show rows only',
    description: 'The task lists (Home\'s sections and the other tabs) show each task as its row only: the cards under a row (its thread\'s card, its decision with its choices, its reply box, Acknowledge and its other items for you) are hidden: open the task to answer, Acknowledge or snooze. The row stays where it was and keeps its red mark while it waits on you; in By status with "Show task status line" on it says what it asks on its line. A search still shows a row\'s ask as its one folded line. "Show thread cards" in the Display menu brings them back under every row, and the list keeps that choice. Off: every row that asks you something shows its cards under it, as before. "Every experiment on" does not turn this on: it changes how the lists you use every day look, so it keeps its own switch.',
    summary: 'Task lists show rows only; "Show thread cards" in the Display menu brings the cards under each row back.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_kept_by_walnut',
    name: 'Walnut keeps your Threads',
    description: 'Main, every VP and lead, and every task with Threads answer you in the chat first and stop writing a thread on each of your messages. At the end of each turn Walnut already asks the agent where its work stands; with this on, the same question asks where each open thread stands, and Walnut writes the answer as the thread\'s state, summary and title, and marks an answer known only when the agent says you reacted to it. The agent writes a thread itself only for a decision you must make, a close you asked for, or a merge, split or move.',
    summary: 'Agents answer you in the chat; Walnut writes each thread\'s state and summary from the agent\'s end-of-turn answer.',
    default: false,
  },
  {
    id: 'threads_each_question',
    name: 'Each question is its own thread',
    description: 'Each question you ask an agent in its chat gets a thread of its own, even right after another message or on a subject another thread already holds, so you can follow every one. The agent titles it by what it asks and answers it there; neither the agent nor Walnut folds it into another thread (you still can). A remark that asks nothing still goes with the thread it follows.',
    summary: 'Each question you ask in a chat gets a thread of its own, never folded into another one.',
    default: false,
  },
  {
    id: 'threads_agent_files',
    name: 'Only the agent files your messages',
    description: 'Which thread a message you type in an agent\'s chat belongs to is decided by that agent alone (its reply\'s card lines, its thread updates and splits); Walnut only proposes. A message that names no thread gets a card of its own, however soon it follows your last one, until the agent places it. A bare "ok" or "thanks" goes to the agent\'s newest answer only when that is the one answer you have not reacted to yet. Walnut never puts a thread holding your words under a parent by its own reading, and a join remembered from a step that was not the agent\'s reply is dropped. Off: Walnut joins a message to the thread of the one before it within a few minutes, as before.',
    summary: 'Only the chat agent decides which thread your message joins; Walnut only proposes, and time decides nothing.',
    default: false,
  },
  {
    id: 'threads_chat_first',
    name: 'Your chat messages stay chat until the agent tracks them',
    description: 'Acts only with "Only the agent files your messages" on too. A message you type in an agent\'s chat is chat: it gets a thread only when the agent\'s reply opens one for it or puts it on a thread it writes in that reply. A reply that writes one thread takes your messages of that turn onto it; a reply with no thread line leaves them in the chat, and the agent is reminded once which ones it left. Walnut no longer asks the agent to place each message, holds its turn, or judges where a message belongs. Main and every lead keep a record of your messages they have not answered yet, so their status and open items list what they owe you. Off: every chat message gets its own card, as before.',
    summary: 'A chat message gets a thread only when the agent opens one for it; else it stays chat.',
    default: false,
  },
  {
    id: 'threads_explicit_open',
    name: 'Agents open a thread with one call',
    description: 'Acts only with "Your chat messages stay chat until the agent tracks them" on too. An agent opens a thread for what you said with one call that names its title, a one-line summary and a description, and Walnut answers with the new thread at once; your messages of that turn go on it. Walnut no longer offers a thread id beside each of your messages. Putting what you say next on an open thread stays part of the agent\'s reply. Every so many messages the agent gets the list of its open threads with their one-line summaries. Off: the agent opens a thread from its reply, on the id Walnut offered beside your message. "Every experiment on" does not turn this on: it changes the rules every agent reads, so it keeps its own switch.',
    summary: 'An agent opens a thread with one call (title, one-line summary, description); no ids beside your messages.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_reply_tag',
    name: 'A reply is its thread\'s reply',
    description: 'An agent that keeps Threads ends its chat reply to you with one hidden line naming the thread it answers, where it stands (working, waiting, answered, done, or a decision for you) and, when needed, its title or the thread it joins. That reply is then the thread\'s reply: Walnut writes the card from the line, checks it when the turn ends, sends a wrong or missing one back to the agent in the same turn, and no longer asks about that thread after the turn. Off: Walnut asks the agent about each thread after the turn, as before. "Every experiment on" does not turn this on: it changes what every agent writes in its replies, so it keeps its own switch.',
    summary: 'An agent\'s chat reply carries one hidden line that makes it the thread\'s reply; Walnut writes the card from it.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_seen_check',
    name: 'A seen mark is checked against your words',
    description: 'When an agent says you reacted to one of its answers (it marks the answer seen, or closes the thread as acknowledged), Walnut used to check only that you wrote to that agent after the answer. With this on, a small model also reads what you wrote since: the mark or the close goes through only when your words are about that answer (a reply about it, a thanks or an ok that is about it, a follow-up that builds on it). Words about something else leave the answer on its card until you react to it or acknowledge it. When the small model gives no answer, the earlier rule applies. Off: only the time of your later message is checked.',
    summary: 'An agent\'s claim that you saw an answer counts only when a small model reads your later words as about it.',
    default: false,
  },
  {
    id: 'threads_related',
    name: 'Related threads beside a new one',
    description: 'When a message of yours opens a new thread, Walnut looks for up to five threads on the same subject, open or closed in the last week, on that agent\'s Threads and on the tasks above, below and beside it (by shared words, and by meaning where search by meaning is on and already running), and shows them to the agent beside your message, so it joins yours to the right one instead of keeping two. Off: only titles that share words are compared. "Every experiment on" does not turn this on: its effect is measured alone, so it keeps its own switch.',
    summary: 'A new thread comes with up to five related ones, so the agent joins it to the right one instead of keeping two.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_one_id',
    name: 'One thread across a hand-off',
    description: 'When Main, a VP or a lead hands one of your requests to a task that keeps Threads, the thread goes to that task under the same id, and the one who handed it on shows that same card instead of keeping a second one. Off: the task opens a thread of its own and the two are matched by their titles. "Every experiment on" does not turn this on: its effect is measured alone, so it keeps its own switch.',
    summary: 'A request handed to a task stays one thread with one id; its lead shows the same card, not a second one.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_hand_quoted',
    name: 'Work handed on with your words takes their thread',
    description: 'When Main, a VP or a lead hands work to a task, names no thread, and the message it sends quotes one of your messages still waiting for its answer on its Threads, that thread goes with the work as if it had been named (with "One thread across a hand-off" on, to a task of its team that keeps Threads under the same id). It needs "Each question is its own thread" on and does nothing without it. A short reply such as "ok" never counts. Off: such a hand-off only lists the task on the thread, and only when one thread waits. "Every experiment on" does not turn this on: it moves your cards, and its effect is measured alone, so it keeps its own switch.',
    summary: 'Work a lead hands on quoting your waiting message takes that message\'s thread with it, as if the thread was named.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_reminder',
    name: 'Thread reminders now and then',
    description: 'Instead of asking an agent about every open thread after each turn, Walnut asks only about the threads that need a line now (the ones it is working on, the ones you just wrote in) and reminds it of the rest now and then (every fifth question, sooner when one went overdue), the way a to-do list is kept. Off: the question after each turn lists the threads, as before. "Every experiment on" does not turn this on: its effect is measured alone, so it keeps its own switch.',
    summary: 'Agents get a reminder of their open threads now and then, not a question about each one after every turn.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_audit',
    name: 'Thread check by a small model',
    description: 'A few times a day a small, cheap model reads each agent\'s open threads and looks for two cards on one subject, cards that have not moved, summaries too short to read alone, and decisions for you that are not in Needs you. It changes nothing itself: it tells the agent that keeps the cards, which fixes them, and it counts what it found each day. Off: nothing reads the threads on a schedule. "Every experiment on" does not turn this on: it calls a model on a schedule, so it keeps its own switch.',
    summary: 'A small model reads the open threads a few times a day and tells their agent about repeats and stale cards.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_benchmark',
    name: 'Threads benchmark',
    description: 'A few times a day Walnut counts, for each agent that keeps Threads, what your messages of the day opened and what became of those threads: how many were merged into another within minutes, how many stayed, how many were split or closed and by whom (you in the list, an agent you asked, an agent on its own). A small, cheap model reads the day\'s threads once and says which repeat another, which hold several matters, and which of your frustrated messages are about the threads themselves. It changes nothing and tells no agent anything: it keeps one row per agent and day, read with the thread_benchmark tool. Off: nothing is counted. "Every experiment on" does not turn this on: it calls a model on a schedule, so it keeps its own switch.',
    summary: 'Counts each day whether your messages opened too many or too few threads, with a small model reading the day once.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_auto_merge',
    name: 'Walnut merges cards on one matter',
    description: 'When the thread check reads two open cards as one matter told twice, a second read asks whether you would lose anything as one card; if not, Walnut merges them itself instead of only telling their agent, and the agent hears what was merged and how to split it back. A card that waits on your answer, is put aside, is your question still waiting for its answer, or holds a letter, a Board choice or a task\'s own ask is never merged. Off: the check only tells the agent, as before. Needs the thread check on. "Every experiment on" does not turn this on: it changes your cards without asking, so it keeps its own switch.',
    summary: 'When the thread check reads two cards as one matter and a second read agrees, Walnut merges them itself.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_one_matter',
    name: 'One matter, one card',
    description: 'Each message of yours that names no thread still opens a thread of its own for now, and the agent you talk to judges, in the reply that answers it, whether you are still on the subject of one of its open threads (a follow-up, an objection to its answer, a branch of the same question): then that reply joins it there, so one subject stays one card. A reply that neither joins it nor says why it is another subject is asked once; if it still does not, the thread check reads it, and when it reads it as part of an open thread it only tells the agent which one, and the agent\'s next reply joins it or says why not: your message stays its own card until then, and if the agent never answers. A new subject keeps its own thread, and a decision waiting on you is never joined. Off: each question you ask stays its own thread until answered, as before. "Every experiment on" does not turn this on: it changes how your messages are filed, so it keeps its own switch.',
    summary: 'The agent you talk to joins your follow-up to its thread in the reply that answers it; a new subject keeps its own card.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_card_whole',
    name: 'A card that asks you carries what it names',
    description: 'Before an agent puts a question before you (a card on its Threads, a Needs you set by a call, a decision letter, a Board choice), a fast model reads exactly what the card will show and checks that everything it refers to is on it: the questions it asks you to answer one of, the list or options it names, a page with its path or link. When something is only in the agent\'s chat or the message that started its work, the agent is told what is missing and writes it on the card first. The thread check tells an agent about such a card already up. The model can be wrong: an agent that checked its card hands it in again, and after two refusals in a row a card goes as written, reworded or not. "Every experiment on" does not turn this on: it changes what agents may put before you, so it keeps its own switch. Off: cards are checked by their words only, as before.',
    summary: 'A fast model checks that a card asking you carries what it names (the questions, the list), not only the agent\'s chat.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_card_full',
    name: 'Every card you read says what each thing it names is',
    description: 'A card that comes into your sight is read the way you read it, alone, by a fast model: a card that asks you must carry in full what you are asked to approve or send (not only a path to it), name each person the decision turns on with who they are, say what each counted or bare id thing is, and leave no "he", "that one" or "1, 2, 3" you cannot place. A card that tells you a result is read the same way after its agent writes it: the card is written as given, and the agent is told what it leaves unsaid and asked to write the whole picture. The model can be wrong: an agent is told at most twice per card. "Every experiment on" does not turn this on: it changes what agents are asked to put before you, so it keeps its own switch. Off: cards are read as before.',
    summary: 'A fast model reads each card you see alone; its agent is told what it leaves unsaid (who, which, what the count is).',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_ask_is_needs',
    name: 'A card that asks you says so',
    description: 'While "Every card you read says what each thing it names is" is on, a card that tells you a result gets one more read of its own, which finds a card whose own words ask you to decide, approve, choose, confirm or give something its work waits on, though it is not in your Needs you. Its agent is told before its turn ends: when the decision is one of yours (an outward step, spending, credentials, permissions, a cloud delete, a hard-to-reverse step, a fact only you have, your own matter), it puts it before you as a decision with its options; otherwise it decides itself and says what it chose. An offer you may take or leave, a pointer to a decision on another card and a question quoted from someone are never told. The model can be wrong: an agent is told of an ask on one card at most twice, apart from what the card leaves unsaid. "Every experiment on" does not turn this on: it changes what agents are asked to put before you, so it keeps its own switch. Off: cards are read as before.',
    summary: 'A card that asks you something its work waits on, outside your Needs you: its agent is told to ask you or decide.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_card_reasons',
    name: 'A card that asks you to decide says how it knows what its pick rests on',
    description: 'While "Every card you read says what each thing it names is" and "A card that asks you carries what it names" are on, a card that asks you to decide gets one more read of its own: does the choice it names or recommends rest on a statement about another team, person, task or outside service, given as plain fact with nothing saying how its agent knows it? Such a card is sent back to its agent once or twice, naming each such statement, to add where it was checked and when, or whose word it is; then it goes as written. The model can be wrong: on a small set of real cards it sent back about half of the cards that had such a statement and about one in six of the others. "Every experiment on" does not turn this on: it holds back cards meant for you, so it keeps its own switch. Off: cards are read as before.',
    summary: 'A card that asks you to decide is sent back when its pick rests on an unchecked claim about someone else\'s work.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'needs_his_kinds_only',
    name: 'Only your own decisions reach Needs you, with the exact words',
    description: 'While "A card that asks you carries what it names" is on, a card an agent hands you as your own decision gets two more reads by a small model. The first asks whether it really is one of yours (an outward step, spending, credentials, permissions, a cloud delete, a hard-to-reverse step, a fact only you have, your own matter). Picking between ways that can be changed back, a check the agent can read or try itself, the next step of work you gave or agreed to, putting back what an agent changed, or something you already turned down is sent back to the agent to decide and do, and it tells you after. When the choice is the agent\'s and only your Touch ID, passkey, phone code or an approve click is left, the agent makes the choice and hands you that press alone, as a card that says only your press is left. The second asks whether a step that sends words in your name carries those words as they will go out, with the link of where they go: a card with only a summary is sent back to add them. A refused close of a task whose own note still names you in an open line no longer puts that line on your Needs you: it goes to the task\'s lead, who settles it. Each card is sent back at most twice, then goes as written. "Every experiment on" does not turn this on: it holds back cards meant for you, so it keeps its own switch. Off: cards are read as before.',
    summary: 'A decision that is not yours goes back to its agent; a reply in your name shows its exact words and link.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_reply_is_card',
    name: 'The reply is the card',
    description: 'An agent answers you once: the reply you read in its chat is also the card of the thread it answers, whole (a table, a list and links included), so the chat and the card never say two different things, in Threads on and Threads only alike. The hidden line at the reply marks which thread it is for; a reply for several threads puts each line under its own part. Each card gets two titles: its subject, which stays as it was first named (your own rename, a split or a merge still change it), and one short line under it with what is newest. Walnut\'s question after the turn only updates that short line, and a reply about something else never replaces a card. It works only while "A reply is its thread\'s reply" and "One matter, one card" are on too. "Every experiment on" does not turn this on: it changes what every agent writes and what every card shows, so it keeps its own switch. Off: a card shows a summary the agent writes apart, as before.',
    summary: 'The agent\'s reply in the chat is also its thread\'s card, whole, under the subject and one line of what is newest.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_card_stream',
    name: 'A card shows its reply as it is written',
    description: 'An agent that keeps your Threads opens each thread\'s words with a hidden line naming the thread, and the card of that thread, beside the agent\'s chat (its Threads pane, Threads only, the card above the chat), shows those words as they are written, the way the chat does, marked as being written, until the finished card takes their place. Only the words between that opening line and the thread\'s own line are its card, so a reply about several threads never puts all of it on every card. It works only while "The reply is the card" is in force. "Every experiment on" does not turn this on: it changes what every agent writes, so it keeps its own switch. Off: a card waits for the whole reply, as before.',
    summary: 'A thread\'s card beside the chat shows the agent\'s words as they are written, the way the chat does.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_card_check',
    name: 'A new card is checked against its matter',
    description: 'When an agent opens a card for you, the thread check\'s small model first reads it against the open cards of its matter. One it reads as the same matter is not opened: the agent is told which card holds that matter and writes there instead (a decision is asked on that card, its earlier result kept under the new question). The agent can still open it apart by saying how it differs. A model that does not answer within a few seconds never holds a card back. Off: cards open as before. "Every experiment on" does not turn this on: a model\'s verdict decides whether a card is made, so it keeps its own switch.',
    summary: 'A card an agent opens is first read against its matter\'s open cards; one on the same matter is written there instead.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_merge_lossless',
    name: 'Walnut merges without a second read when nothing is lost',
    description: 'With Walnut merging cards on, a pair the thread check reads as one matter on the Threads of one agent is merged without the second read when the merge loses nothing of yours: every message has its answer, the moving card asks you nothing, and every summary and unread answer of both cards is still on the merged card (the moving card\'s summary is carried under the kept one). Any other pair, and every pair across two agents, still needs the second read, which is told that both summaries stay. Off: every merge asks the second read, as before. "Every experiment on" does not turn this on: a model\'s verdict alone then merges your cards, so it keeps its own switch.',
    summary: 'A merge of two cards on one matter that loses nothing of yours goes through without the second read.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_join_later',
    name: 'A join that waited on your decision is made once you decide',
    description: 'When the agent you talk to joins a message of yours to the card of its subject while that card waits on your decision, the join is still refused (your chat words are never read as your answer), but Walnut remembers it and makes it by itself once that decision is over: you answered it, the agent settled it, or its letter or Board choice was answered for you. A card you can see never goes into one you cannot: then the join waits for the agent\'s answer. It is dropped when that card closes, is gone or was replaced by a newer question, when the agent later keeps your message apart saying why, when you follow up on your message\'s card yourself, when that card closes or joins another, or after 72 hours. Only the agent\'s own joins are remembered, never Walnut\'s. A decision letter or Board choice that ended no longer counts as waiting on you. Off: the refused join stays refused, and the two cards stay apart until the thread check reads them. "Every experiment on" does not turn this on: it merges your cards, so it keeps its own switch.',
    summary: 'A join refused because its card waited on your decision is made by Walnut once that decision is over.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_decision_one_card',
    name: 'A new decision on a card\'s matter shows as one card',
    description: 'When an agent answers your message on a card and, in the same go, asks you another decision about that matter, the new decision still opens as its own card (a decision is never written over), but the answer it gave you is kept under the new question there, and the old card leaves your view instead of standing beside it with the same title. Your messages and their answers stay on the old card, and once you decide, Walnut joins the two. It works only with "A join that waited on your decision" on too; without it you get two cards, as before. The old card comes back into your view if the new card stops showing that answer before you decide: the agent closes it, replaces it or rewrites it, or it is gone. Off: two cards, as before; turning it off brings every card it took out of your view back, and they are no longer joined. "Every experiment on" does not turn this on: it takes cards out of your view, so it keeps its own switch.',
    summary: 'A new decision about a card you were just answered on shows as one card, the answer kept under its question.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_line_words_current',
    name: 'A card shows where its work stands now, its fuller summary kept',
    description: 'When a card holds something its agent wrote in full (a result you have not read yet, or the whole picture of work still running or waiting) and a later status line of that agent says where the work stands in other words, those words go on the card above it, which stays there whole under "Earlier on this card". When its words and the whole summary do not fit, a line that leaves the card\'s state as it is has its words left out, the summary kept; a line that moves the state has its words put on the card alone, as with this switch off. Either way the agent is told to write the card itself. The card stays in your view as before, and nothing buzzes your phone. The agent is also told about every other status line of its that wrote nothing (a card you acknowledged, a card waiting on your decision, words that say nothing on their own). Off: as before, a line\'s words replace the summary of a running card and are left out over a result you have not read. "Every experiment on" does not turn this on: it changes what your cards say, so it keeps its own switch.',
    summary: 'A card shows the newest word on its work, its fuller summary kept whole under it while both fit.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_close_settled',
    name: 'Threads with nothing left for you close',
    description: 'A thread of yours closes by itself, reading "Answered in the chat", once its answer was the chat reply to your own message while you were there and you wrote again in that chat since, nothing on it waits on you (no decision, no question, no reply of yours unanswered, no work still running) and you do not watch or snooze it. An answer that came any other way (a summary written later, a team\'s result, an answer while you were away) still waits for you. A thread its agent marked done (finished, nothing for you to review) stops counting as waiting for you, and closes by itself a day after its newest answer, reading "Done, a day passed". Off: every thread waits for your click, as before. "Every experiment on" does not turn this on: it closes threads, so it keeps its own switch.',
    summary: 'A thread you plainly read and moved on from closes by itself; a done one closes a day later.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_done_group',
    name: 'Done threads in a folded group',
    description: 'With "Threads with nothing left for you close" on, a thread its agent marked done (nothing for you to review) leaves the main list for a Done group of its own, folded until you open it, above Closed; a thread whose result you still have to review reads "For your information". Off: a done thread stays in the main list, as before, until it closes. "Every experiment on" does not turn this on: it changes how your Threads look, so it keeps its own switch.',
    summary: 'Done threads move to a folded Done group; results to look at read For your information.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_layers',
    name: 'Say which thread a thread belongs to',
    description: 'Threads that branched out of one matter say so: every thread stays its own card in its own place, and a thread under another carries one quiet line, "Parent: <parent title>", the title a button to the parent\'s card (a folded group it sits in opens first; a parent that is only a name goes to another card under it). Nothing is nested and nothing else of the parent shows. An agent names the thread a new one branched from, and the card menu puts a thread under another ("Move under...") or takes it out. Counts and badges count threads. Off: no line, as before; the parents stay stored. "Every experiment on" does not turn this on: it changes how your Threads look, so it keeps its own switch.',
    summary: 'A thread under another says so in one quiet line; its parent title is a link. Nothing is nested.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_cards_tree',
    name: 'List or Tree on the Threads list',
    description: 'With "Say which thread a thread belongs to" on, the bar at the top of the Threads list gets a List / Tree switch. Tree shows every thread of this task once, each sub-thread under its parent with its counts, and closed threads with no sub-thread folded under one Closed line; a row opens its card in the list. List is the cards, as before. It keeps its own switch: "Every experiment on" does not turn it on. Off: no switch, the list as before.',
    summary: 'A List / Tree switch on the Threads list: Tree shows each sub-thread under its parent.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_followup_joins',
    name: 'Your follow-ups join the card they are about',
    description: 'With "Say which thread a thread belongs to" on, a chat message of yours that follows up on an open thread\'s matter becomes one more request on that card, never a sub-thread under it: when the agent would put the thread your message opened under an open thread, it joins that thread instead, and the agent is told once, with how to take it back out. Walnut\'s own reading never turns a sub-thread into a join: at most it hangs the thread under, which the agent\'s word that it is another matter takes back off. A sub-thread stays for a separate piece of work the agent names, under a card waiting on your decision (a join would read your words as your answer), and for cards you or an agent move later. Off: your follow-ups may hang under the card as sub-threads, as before. "Every experiment on" does not turn this on: it changes where your messages go, so it keeps its own switch.',
    summary: 'A follow-up of yours on an open thread joins that card as one more request instead of a sub-thread.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_matter_home',
    name: 'Your message goes to the matter you are on',
    description: 'With numbered requests and reply card lines on, a chat message of yours goes to the thread of the matter you are on, as one more numbered request there, instead of a thread of its own: a message that quotes a reply goes to that reply\'s thread, one sent right after your previous message goes where that one went (a question too). A card waiting on your decision never takes it that way. A question of yours is no longer kept apart until it is answered, and a new thread is never titled by the words you quoted. The agent moves a message out with one line when it is another matter. Off: each question opens its own thread, as before. "Every experiment on" does not turn this on: it changes where your messages go, so it keeps its own switch.',
    summary: 'A chat message of yours goes to the thread of the matter you are on, as one more request.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_branch_keeps_parent',
    name: 'A card with open work under it stays open',
    description: 'With "Say which thread a thread belongs to" on, a card with an open sub-card under it (a separate piece of work the agent put under it) stays open while that work runs: Walnut does not close it by itself as settled or a day after its answer, and an agent closing it is told which sub-card is still open. When the agent puts a new sub-card under a card Walnut closed by itself within the last day, that card opens again with it. A card you closed yourself stays closed. Off: a card closes by itself whatever is open under it, and a sub-card put under a card Walnut closed leaves that card closed, as before. "Every experiment on" does not turn this on: it changes which cards close, so it keeps its own switch.',
    summary: 'A card with an open sub-card under it stays open, and opens again for a new one.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_settle_seen_own',
    name: 'A card closes as read only for your words about it',
    description: 'With "Threads with nothing left for you close" on, a card whose answer you were given in the chat closes by itself only once you wrote on that card or about it (a reply about it, an ok or thanks, a follow-up that builds on it), as its agent read your words. A thanks or a "got it" you write on an answered card is taken as your reaction, not a new request: the card stays answered, and closes once the reply of the agent to it adds nothing new. A bare ok or yes still asks the agent to go on. Words you wrote in the same chat about something else no longer count as your having read it, so its answer waits for you. Turn it on together with "A seen mark is checked against your words": a seen mark an agent writes then holds only for words about that card. A card its agent marked done still closes by itself a day after its newest answer, as before. Off: any later message of yours in that chat counts as your having read the answer, as before. "Every experiment on" does not turn this on: it changes which cards close, so it keeps its own switch.',
    summary: 'A card closes as read only once you wrote on it or about it, not about something else.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_apart_own_card',
    name: 'A new subject right after your last message gets its own card',
    description: 'A chat message of yours sent within minutes of your last one is filed on that one\'s card. When the agent\'s reply then says it is another matter (a card line for that card with a new title and a reason to keep it apart), your message moves to a card of its own with that title, under the thread the line names if it names one, and the reply\'s line, its answer and the chat\'s card all go there. A line that only repeats the card\'s title or reason moves nothing. Off: your message stays on the card it was filed on, as before. "Every experiment on" does not turn this on: it moves your messages between cards, so it keeps its own switch.',
    summary: 'Your quick message on another subject leaves the card it was filed on when the agent says it is another matter.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_layers_auto',
    name: 'Walnut puts threads of one matter under one parent',
    description: 'With "Say which thread a thread belongs to" on, Walnut\'s small model reads a thread when it opens and puts it under the open thread it came out of, and reads the threads you already have for ones of one matter, which it puts under the first one you asked or under a short name. A thread Walnut placed says so on its "Parent:" line and has a one-click "Take out"; a thread you take out is never placed by Walnut again, a thread an agent or you placed is never moved by it, and an agent\'s later word that a thread is another matter takes Walnut\'s placement off. When unsure it leaves threads apart, and a model that does not answer in time places nothing. Off: only agents and you put threads under a parent. "Every experiment on" does not turn this on: a model\'s reading changes your cards, so it keeps its own switch.',
    summary: 'Walnut reads new and existing threads and puts the ones of one matter under one parent; one click takes one out.',
    default: false,
    ownSwitchOnly: true,
  },
  {
  id: 'threads_dup_record',
  name: 'Duplicate checks under Threads',
  description: 'At the end of a Threads list, one quiet line, "Duplicate checks", opens the pairs of cards the thread check judged in the last 7 days: both cards (a click opens either one), what the check read them as and why, what flagged the pair, and what came of it: made one card (by Walnut or by the agent), or still two cards, told to the agent or with the reason. It shows only while the thread check is on and has judged a pair there. Off: nothing shows and nothing is read.',
  summary: 'A line at the end of Threads opens the pairs of cards the thread check judged, and what came of each.',
  default: false,
},
  {
    id: 'threads_done_has_result',
    name: 'A Done card holds something for you',
    description: 'When an agent\'s reply marks a thread answered or done with a summary, a small, cheap model reads that summary once, before the turn ends: a summary that only says the work was handed on, is covered by another card, only acknowledges, or asks you something goes back to the agent once, in the same turn, to give the thread its right state, merge it, ask you properly, or write the result. The model never hides or changes a card: the agent\'s next line is written as it gives it. Off: the lines are written as given. "Every experiment on" does not turn this on: it calls a model on every such reply, so it keeps its own switch.',
    summary: 'A small model reads each answered or done summary once; one with nothing for you goes back to the agent.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_working_by_task',
    name: 'A thread is Working while its task works',
    description: 'A thread you handed to a task, and the thread of a task below, is drawn under Working while that task is working now, instead of under Waiting. It stays under Waiting when the task is parked, waiting on something outside or finished, when you snoozed it, when its decision is asked in a task, or when it was placed in Waiting after you acknowledged it. Counts of what needs you do not change. Off: every thread that was handed to a task stays under Waiting, as before.',
    summary: 'A thread whose task is working now is drawn under Working; only what really waits stays under Waiting.',
    default: false,
  },
  {
    id: 'threads_leave_at_once',
    name: 'A card you act on leaves at once',
    description: 'When you send a Follow up on a thread card (typed or spoken), type your answer on a card that waits on you, click one of its choices, answer the question or letter it holds, Acknowledge it or Snooze it, the card leaves your view in the same moment, everywhere it shows, without waiting for the server. It leaves no "Moved to" line, as your Acknowledge never did. If the server refuses, the card comes back where it was with your words still in its box and the reason. It comes back by itself when there is news on it after your action, such as the answer to your Follow up. Off: a Follow up or an answer leaves only once the server has filed it, as before.',
    summary: 'A thread card you follow up, answer, acknowledge or snooze leaves your view at once, without waiting for the server.',
    default: false,
  },
  {
    id: 'threads_close_motion',
    name: 'A thread card fades and the cards below glide up as it leaves',
    description: 'When a thread card leaves a list (you acknowledged, answered or snoozed it, the agent closed or merged it, or its state changed), it fades where it stands and the cards below it glide up into its place. Nothing is drawn over the card. One answer you acknowledge alone inside a card does the same inside the card. If the server refuses your action, or there is news on that thread, the card comes back as it was. The cards above it and the scroll never move. When the agent closes a card above the one under your pointer, the faded card keeps its place until your pointer leaves the list or you scroll, so the card you read stays still. After a close from the keyboard the focus goes to the nearest card you can see. A card above the chat or under a task row does the same. With the system\'s Reduce Motion on, it only fades, and nothing slides. With "An acknowledged card stays in place" on, a card first stays greyed for a few minutes, also one the agent moved, merged or closed while you looked (it says where it went). "Every experiment on" does not turn this on: its motion is judged alone, so it keeps its own switch. Off: a card is gone in one frame, as before.',
    summary: 'A thread card or answer that leaves fades where it stands, then the cards below glide up.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_ack_stays',
    name: 'An acknowledged card stays in place for a few minutes',
    description: 'When you acknowledge a card in a Threads list, it stays where it is, greyed, its words still readable and "Acknowledged" at its foot, so nothing you read moves. Its group\'s head counts it out at once and shows a small ring with how many you acknowledged. Every further Acknowledge in that list starts that wait again (five minutes); when it runs out, every greyed card of the list leaves together, in one motion (a plain fade with "A thread card fades and the cards below glide up as it leaves" on). A card the agent moves to another group, merges or closes while you look stays in place the same way, saying where it went ("Moved to Needs you", a link to it there), so nothing vanishes under your eyes. Walnut saves each Acknowledge at once, as before, so your other screens and the agents see it straight away; leaving the list or reloading shows no greyed cards. A greyed card that gets news is drawn as a live card again. The card above a chat greys the same way; a task row\'s card keeps leaving as before. "Every experiment on" does not turn this on: it changes how every card leaves, so it keeps its own switch. Off: a card leaves the list as before.',
    summary: 'An acknowledged card stays in place, greyed, for a few minutes after your last Acknowledge; then they leave together.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_ack_clear',
    name: 'Clear all greyed cards by hand',
    description: 'With "An acknowledged card stays in place for a few minutes" on, a greyed card gets a "Clear all" key beside its Undo: on the Threads list, on the card above a chat, and on an approval you answered. It lets every greyed card and box of that list go now, in the same one motion as when the wait runs out, instead of waiting the five minutes. The same key stands at the top of the Threads list too (and of the new Threads screen\'s list), "Clear all" with the number of greyed cards, beside the count of cards to acknowledge when that is on, for as long as anything there is greyed, so you need not find a greyed card first. A card whose press or Undo is still on its way stays until Walnut answers. Nothing is sent to Walnut (each one was saved when you pressed it), and no other list changes. A greyed box inside a card has no key of its own (a narrow list has no room for it), nor has a card its task closed, which keeps Reopen: Clear all on another card lets those go too. On the cards of the new Threads screen it shows only where it fits: on the "replies acknowledged" line and on a decision you can no longer change. Off: greyed cards leave only when the wait runs out.',
    summary: 'A "Clear all" key at the top of the Threads list and on its greyed cards lets them go now, without the wait.',
    default: false,
  },
  {
    id: 'threads_compact',
    name: 'Several replies you have not seen on one thread become one card',
    description: 'When a thread holds three or more replies you have not acknowledged, Walnut combines them into one reply: where it stands now first, then what changed on the way, newest first. Under it, a fold shows each original reply whole with its time, and one key acknowledges them all. You can also ask for it from two replies. Combining marks nothing read: the combined reply stays unread until you acknowledge it, a reply that comes later stays a reply of its own, a reply that asks your decision is never folded in, and Undo puts the replies back as they were. The words are written by the small model from a prompt, and Walnut checks them: when a path, a link or a number of the newest reply is missing, or the words hold one that no reply gave, the newest reply is shown instead. Needs four other switches to be on: "A thread card is a stack of boxes, one per follow-up", "The reply is the card", "A reply is its thread\'s reply" and "One matter, one card". "Every experiment on" does not turn this on: it changes what a card with several replies shows, so it keeps its own switch. Off: every reply is its own box, as before.',
    summary: 'Three or more unread replies on one thread are combined into one reply; nothing is marked read, and Undo puts them back.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_compact_ask',
    name: 'The agent decides first how its unread replies are shown',
    description: 'When a thread holds three or more replies you have not acknowledged, the agent that wrote them is told once, in the note that reminds it of its threads, and decides how you read them: the newest reply alone, one reply it combines itself, or each reply apart. The newest alone and a combined reply are shown as Compact shows them, with every original reply in a fold under it; nothing is marked read either way, and Undo still puts the replies back. While the agent has the question, Walnut does not combine those replies by itself; with no answer within 15 minutes (or 30 minutes after the newest reply when the agent could not be told), Compact combines them as before. A thread that waits on your decision is never named. Needs "Several replies you have not seen on one thread become one card" and its switches. "Every experiment on" does not turn this on: it sends agents a note that starts a turn, so it keeps its own switch. Off: Compact combines the replies by itself, as before.',
    summary: 'Three or more unread replies on a thread: its agent picks the newest alone, one combined reply, or each apart.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_organize',
    name: 'Organize the Threads view: compact, merge, close and refresh from one key',
    description: 'Adds an Organize key at the top of a Threads view with four actions you run one by one or all four in order: combine replies you have not seen under one question into one card, propose one card for two threads that tell one subject twice (nothing merges until you apply it), close threads whose every reply you have seen and that wait on no one, and ask each agent to bring cards that have not moved in 3 days up to date or flag them Outdated. Each action has a prompt you can read and change. Whatever the prompt says, the server never marks anything as seen, never closes a thread that holds words you have not seen, and never merges a thread that waits on your decision. The request to agents goes out only at the last step and is sent once. It keeps its own switch: "Every experiment on" does not turn it on. Off: no Organize key, and its routes refuse.',
    summary: 'An Organize key on a Threads view: compact, merge, close and refresh, each from a prompt you can read and change.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_work_ended_tell',
    name: 'An agent hears when the work of one of its threads ended',
    description: 'When a task a thread is with completes, or a change of that task is merged, closed or finishes deploying, after the thread was last written, the agent that keeps the thread is told once, in the note that reminds it of overdue threads, to close the thread or bring it up to date in one line. A decision waiting on you, a thread you put aside and a card the agent does not word itself are never named. A change\'s end is read only while "Change status in link tags" is on (it reads the changes); a task completing needs nothing else. Off: nothing tells the agent, and only the thread check finds such a thread, hours later. "Every experiment on" does not turn this on: it sends agents a note that starts a turn, so it keeps its own switch.',
    summary: 'An agent is told once when the work one of its threads is with ended, to close it or bring it up to date.',
    default: false,
    ownSwitchOnly: true,
  },
  {
  id: 'ack_means_known',
  name: 'Acknowledge means you know',
  description: 'Acknowledging a card that already holds the result closes it, as before. Acknowledging a thread whose work is still open (a task it went to not done, your reply still on its way, its letter still waiting) no longer closes it: it moves to a Known group that says what it waits on. When that work ends it comes back to To read only if there is something new for you; otherwise it closes (Walnut closes it 10 minutes later if its agent has not). Neither buzzes your phone.',
  summary: 'Acknowledging a thread whose work is still open moves it to Known instead of closing it, until that work ends.',
  default: false,
},
  {
    id: 'topics',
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
  },
  {
    id: 'work_survives_restart',
    name: 'Work on a host survives a restart',
    description: 'A command an agent runs on a host (host_exec), a plugin\'s script there and an agent such as Codex keep running when Walnut\'s service on that host restarts or updates, and the next service picks each one up where it was: its whole output, its exit code, the turn it was in. Only hosts whose Walnut is new enough do it; others run them as before. On unless you turn it off. Off: they run as before, and an update there waits for them or ends them.',
    summary: 'Commands, plugin scripts and agents on a host keep running when Walnut\'s service there restarts or updates.',
    // On by default since the one-service experiments were proven (docs/plan/one-service-every-host.md); a stored false keeps it off.
    default: true,
  },
  {
    id: 'in_process_daemon',
    name: 'Sessions run inside Walnut\'s own process',
    description: 'This computer\'s sessions, host commands and triggers are run by Walnut\'s own process instead of a separate background program: Walnut calls them directly, with nothing between. Running sessions are picked up when you turn this on or off (it applies at the next start of Walnut). It changes nothing on your hosts. On unless you turn it off. Off: a separate background program runs them, as before.',
    summary: 'Walnut runs this computer\'s sessions and triggers itself, not in a separate program. Applies when Walnut next starts.',
    // On by default since the one-service experiments were proven (docs/plan/one-service-every-host.md); a stored false keeps it off.
    default: true,
  },
  {
    id: 'host_runs_sessions',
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
    name: 'Own service on a shared computer',
    description: 'When another person\'s Walnut already runs the service on a computer you both use under one account, this Walnut installs its own service there beside it, with its own files, start-up item and sessions, instead of sharing the other one, and its own network address and key for that service. Off: a second Walnut shares the service that is there, as before. "Every experiment on" does not turn this on: it changes which service runs your sessions on those computers, so it keeps its own switch.',
    summary: 'On a computer another Walnut already serves, this Walnut installs its own service beside it instead of sharing.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'macos_one_service',
    name: 'Macs you add as hosts run one Walnut service',
    description: 'A Mac you added as a host (joined with a link, or reached over SSH) is offered the one Walnut service the way a Linux host is: the Walnut server that runs its sessions and this Walnut\'s copy there run as one program, kept running by its launch agent; this Walnut\'s own service on a computer shared with another Walnut is installed that way at once. A Mac that cannot run it (the file does not start there, the new version fails its trial, or the copy does not come up) goes back to the two programs by itself, and Walnut Health says why. Off: Macs keep the two programs, and SSH hosts must be Linux. "Every experiment on" does not turn this on: it changes what runs on other people\'s machines, so it keeps its own switch.',
    summary: 'A Mac you added as a host runs its sessions and this Walnut\'s copy there as one program.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'restore_drill',
    name: 'Weekly restore drill',
    description: 'Once a week Walnut restores your newest backup into a temporary folder, checks every file and database in it, compares it with the list of what a backup must hold, then deletes the folder. Your data and your backups are only read. A drill that fails shows in Walnut Health. "Every experiment on" does not turn this on: it copies or downloads all of your data, so it keeps its own switch.',
    summary: 'Once a week Walnut restores your newest backup into a temporary folder and checks it. Your data is only read.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'focus_workspace',
    name: 'Focus spaces',
    description: 'Make a focus space from a few projects or one task, and while you are in it Walnut shows only what is inside: Home, the Tasks page and the board list only its tasks, chat columns of other tasks are covered, the quick bar lists only its tasks, and everything else waits behind one number with its notices and pushes held. Search and the Org page still show everything. A Rhythm focus block on a task enters a focus on that task. Your tasks never move: a space is a list read beside the board, and Main still sees everything.',
    summary: 'Make a focus space from a few projects or one task: Walnut shows only what is inside and holds the rest.',
    default: false,
  },
  {
    id: 'switchable_leader',
    name: 'Standby copy of this Walnut',
    description: 'Every 30 seconds this Walnut copies its whole data folder, as it was at one moment, to the folder set as standby.dir in config.yaml (on this machine), keeps only complete copies there, and repairs and reports any file changed there directly. Off: nothing is copied and nothing runs. "Every experiment on" does not turn this on: it copies or downloads all of your data, so it keeps its own switch.',
    summary: 'Every 30 seconds Walnut copies its whole data folder to a standby folder on this machine, set in its config file.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'move_carries_engine_data',
    name: 'Moves carry Claude Code\'s own data',
    description: 'When a task moves to another machine, Claude Code\'s own data of its folder goes along: the memory it keeps for the folder (placed under the new folder, never over a file already there), the old conversation\'s raw transcript, its subagents\' transcripts and its task list (kept beside the moved work), and the pictures, plans and scheduled tasks the conversation names. The new session is told what came and what did not, and the move checks the memory arrived. Off: a move carries the task\'s work and the conversation as text, as before.',
    summary: 'A task that moves to another machine takes Claude Code\'s memory, task list, plans, pictures and scheduled tasks along.',
    default: false,
  },
  {
    id: 'machine_descriptions',
    name: 'Fuller machine descriptions for agents',
    summary: 'Agents read each machine\'s note and which plugins run on which machine.',
    description: 'The list of machines every agent reads (which machines Walnut can run work on and what each has) also carries each machine\'s note from Settings > Remote Hosts: its first line, cut to 120 characters, the whole note a tool call away. It also says the person\'s own signed-in browser is reached through the browser tool on whichever machine it runs, not by picking a machine. A machine\'s description (host_profile_get) names the plugins whose backend or background jobs run on it, and where a plugin that needs what the machine lacks (a Mac-only plugin when Walnut runs on Linux) belongs. Off: the list names only what each machine has, and a description names no plugins.',
    default: false,
  },
  {
    id: 'wait_for_capable_host',
    name: 'Starts wait for a machine that has what they need',
    summary: 'An agent\'s start that asks for what a machine has (@ios) waits while every such machine is asleep or offline.',
    description: 'An agent can start work by naming what the machine must have instead of the machine ("@ios", "@macos", "@mcp:<server>"). When every machine that has it is asleep or out of reach (the Mac when Walnut runs in the cloud), the start waits in Walnut\'s queue for one to come back, up to 12 hours, and runs there; the task reads queued and says which machine it waits for. A start that asks for something no machine has is still refused at once. Off: such a start is refused while every machine that has it is out of reach.',
    default: false,
  },
  {
    id: 'move_resumes_transcript',
    name: 'Moves continue the conversation itself',
    description: 'When a task that carries Claude Code\'s own data moves to another machine, the new session continues the old conversation itself instead of reading it as text: a copy of the old transcript is placed under the new folder and Claude Code forks a new session from it. Only on a Claude Code version checked to do this; any other version, or a copy that could not be placed, moves the conversation as text, as before. Off: always as text.',
    summary: 'A moved Claude Code session continues the old conversation itself, not a text copy (checked versions only).',
    default: false,
  },
  {
    id: 'reply_language_gate',
    name: 'Hold sends that are not in your reply language',
    summary: 'An agent\'s sends to you that are not in your Reply language are held until it writes them in it. Chat replies are not.',
    description: 'When your Reply language setting names a language, words an agent sends you (a message to another task, a thread, a letter, the Board, the Brief, a task report, a question it asks you) that are not in that language are not sent: the agent is told to write them again in it. Code, commands, paths and quoted words do not count. Its chat replies are never held or corrected. Off: every send goes out as written.',
    default: false,
  },
  {
    id: 'real_use_watch',
    name: 'Real-use watch',
    description: 'When a real-use alarm rings (a tool answer the agent got cut, tool errors, slow reads, server errors, page failures), Walnut tells the task that shipped the change and watches it, or the project lead when none does, at most one note every 4 hours. A task that shipped a change cannot complete before it names what real use should show (usage_watch). Off: Walnut still records real use and shows it in Settings, and tells nobody.',
    summary: 'When a real-use alarm rings, Walnut tells the task that shipped the change, at most once every 4 hours.',
    default: false,
  },
  {
    id: 'mcp_tools_by_role',
    name: 'Fewer Walnut tools listed per role',
    description: 'A Claude Code session lists only the Walnut tools its role uses: a task lists its work tools (tasks, notes, memory, hosts, watches, subagents, the browser and Boards) and the tools of the plugin it comes from, and Main, the VPs and Ask Walnut also list Threads, the Brief, the inbox, the org and the tools of every plugin. Every other tool still runs through the walnut CLI, and the walnut tools list command shows them all by group. It applies when a session next starts its Walnut tools. Off: every session lists every tool, as before.',
    summary: 'A Claude Code session lists only the Walnut tools its role uses. The others still run from the walnut command.',
    default: true,
  },
  {
    id: 'replica_takeover',
    name: 'Letter replies reach a session while the Mac is away',
    description: 'When your Mac has not answered for 5 minutes (asleep, offline or shut down) and the cloud companion has taken over for it (Settings, Phones & Cloud, Cloud companion: "Cloud companion takes over"), your replies to letters and the options you pick on them go straight to the session that sent the letter, if that session runs on another host such as a dev box. Without it they wait on the companion and reach the session when the Mac is back. Either way, the Mac records them on their letters when it returns and sends nothing twice. Replies with pictures, and sessions that run on the Mac itself, always wait for the Mac.',
    summary: 'While the cloud companion stands in for your Mac, your replies to letters reach sessions on other hosts at once.',
    default: false,
  },
  {
    id: 'plugin_backend_on_host',
    name: 'Plugins on other machines',
    description: 'A plugin whose "Runs on" is set to another of your machines runs there. On the machine that led before a switch it uses the settings and sign-in that machine still keeps; on any other machine you sign it in there, and nothing is copied. This machine runs it until that machine says it runs there, and a plugin whose sends nothing counts stops on one machine before it starts on the other. Its pages and tools are reached through this machine, what it writes to Walnut is written here, and each message it sends to your accounts is counted here first, so it goes once and nothing goes while that machine cannot reach this one. Off: every plugin runs on this machine, as before, except one whose sign-in changed on another machine: it waits until you sign it in here again. "Every experiment on" does not turn this on: it changes which machine uses a plugin\'s credentials, so it keeps its own switch.',
    summary: 'A plugin can run on another of your machines, with that machine\'s own sign-in.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'mail_calendars',
    name: 'Calendars of mail accounts',
    description: 'A mail account set up in Walnut can bring its calendar too: Apps > Calendar offers "Add its calendar" on each mail account, which finds the account\'s calendars on its mail provider (CalDAV: iCloud, Fastmail, Yahoo and most mail hosts) with the password already saved for its mail. Its events then show in the Calendar page and the Agenda beside the Mac\'s. Gmail and Outlook calendars need their own sign-in and say so. Off: Walnut reads only the Mac\'s calendars, as before.',
    summary: 'A mail account in Walnut can add its calendar from Apps > Calendar, so its events show beside the Mac\'s.',
    default: false,
  },
  {
    id: 'stt_compare',
    name: 'Voice Accuracy',
    description: 'Settings › Diagnostics › Voice Accuracy hears your recent voice takes again with other speech-to-text engines and shows how often each one gets your words wrong, against a reference an AI judge writes from all their texts. Engines that run on this computer start right away; an engine or the judge that sends audio or text to a cloud service runs only after you tick its consent. Off: nothing is run or uploaded and nothing new is kept; to remove what it kept, use Delete comparison data in its pane before turning it off.',
    summary: 'Replays your recent voice takes through other speech engines and shows how often each gets your words wrong.',
    default: false,
  },
  {
    id: 'walnut_connect',
    name: 'Walnut Connect',
    summary: 'Your paired phone reaches this Mac from anywhere, end to end encrypted, with no cloud companion.',
    description: 'The Walnut app on a paired phone reaches this computer from any network, through Walnut\'s host network: an encrypted connection straight to this computer when the two can see each other, else through a relay that passes on what it cannot read (your cloud companion\'s when one is paired, otherwise public relays). Switching it on turns the host network on; while the host network is off (Settings > Remote Hosts), Walnut Connect is off too. A phone paired from now on gets its key in the pairing code; a phone paired before gets its own the next time it reaches this computer. The computer must be awake. Off: the phone reaches this computer only on the same Wi-Fi, over Tailscale or through a cloud companion, as before.',
    default: false,
  },
  {
    id: 'local_chinese_voice',
    name: 'Local Chinese voice',
    summary: 'Voice mode reads Chinese answers in a local Mandarin voice on this Mac (Apple Silicon, about 2.5 GB once).',
    description: 'Voice mode reads Chinese answers with Qwen3-TTS on this Mac, a male standard Mandarin voice by default (tts.qwen_voice in the config names another speaker). Needs a Mac with Apple Silicon: the first time it is on, Walnut sets up the voice model in the background (about 2.5 GB to download), and until it is ready Chinese is read the way it is today. English keeps its voice. Off: every answer is read as before.',
    default: false,
  },
  {
    id: 'locked_notes',
    name: 'Locked notes',
    summary: 'A Lock button in a note\'s header hides the note from AI, or encrypts it with your Passwords master password.',
    description: 'A Lock button in a note\'s header offers Hide from AI and Encrypt. Hide from AI keeps the text plain on disk, but no agent tool reads or changes it, and the Notes page shows it after Show, with no password. Encrypt locks it with your Passwords master password: agents, search and sync see only that it is locked, and its text shows after Show and the master password. A note already hidden or locked always opens covered with Show, and stays protected, with this switch on or off. Off: no Lock button.',
    default: false,
  },
  {
    id: 'asks_same_by_meaning',
    name: 'One decision once, in any words',
    summary: 'Before an agent puts a decision before you, a fast model checks whether its team already asks you the same.',
    description: 'Before an agent puts a decision in front of you (a status ask, a card on its Threads, a decision letter, a Board choice), and no open ask of its team uses the same words, Walnut asks the fast model once whether one of those open asks is the same decision in other words. When it is, the agent is told which one asks it already and leaves it to that one, so you see the decision once. The model can be wrong either way: then you see a decision twice, as before, or the agent says why its decision is another one and asks it anyway. Off: only the same words count, as before.',
    default: false,
  },
  {
    id: 'asks_once_across_org',
    name: 'A decision is put to you once, in any team',
    summary: 'An agent asking what you answered in the last 7 days, or what another team asks you now, is told where instead.',
    description: 'When an agent puts a decision before you (a status it sets or says at the end of a turn, a VP\'s or Main\'s question in its chat, a card on its Threads, a decision letter, a Board choice) that you answered on a card in the last 7 days, or that another task is asking you right now, in any team, Walnut holds it back and tells the agent where: the card, what it asks, and what you chose when you answered. One you answered is held back once; asked again, it goes through. One still in front of you is held back until the agent says how its decision differs, and the task that asked first keeps its question. A card a task puts up for the decision its own Needs you already asks, in other words with the same choices, or a Needs you it sets for the decision its own card asks, is held back the same way until it uses the same words (then you see one). It is found by the same decision id, the same or alike words, or, with "One decision once, in any words" on, by the fast model judging that it is the same decision. A private task is never told and its words are never shown to another task. Off: nothing is checked across teams, as before.',
    default: false,
  },
  {
    id: 'browser_opens_itself',
    name: 'Walnut opens your browser for agents',
    summary: 'When an agent needs your browser and it is closed, Walnut opens it in the background by itself.',
    description: 'When an agent needs your browser and the browser with the Walnut extension was quit or has no window open, Walnut opens it by itself in the background on this Mac, in the profile the extension is in, without bringing it to the front. It never does when you turned agents off in the extension or disconnected it. Off: the agent stops and asks you to open the browser.',
    default: false,
  },
  {
    id: 'door_daemon_calls',
    name: 'Agent tools on machines that dial in',
    summary: 'Agents run commands, web requests and MCP tools on a machine that dialed in while its usual link is down.',
    description: 'Every machine that runs sessions dials in to Walnut. With this on, any machine that dialed in also takes host_exec and its reads and stops, host_http, host_mcp and the check of what the machine has over that same connection, whenever no usual link to it is up at that moment (Walnut just restarted, the link is reconnecting, or the machine has no other way in, like an old leader after a switch or a Mac behind a home router). It is decided by this switch: a machine that keeps a copy of your settings reads it from that copy, one that keeps none (the old leader after a switch) follows this switch, and a machine whose copy says off still refuses. Your grant for each task and machine is asked and checked as before, a Walnut that does not hold the write permission now gets a refusal and sends nothing this way, and nothing runs in a data folder that was handed over to another machine. Wherever this way cannot carry a call for another reason, Walnut uses its usual link as before. Off: those tools use only the usual link, as before. "Every experiment on" does not turn this on: it changes what agents can run on your other computers, so it keeps its own switch.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'antigravity_engine',
    name: 'Antigravity engine',
    summary: 'Sessions can run on Antigravity (agy), as its terms allow. Off: Walnut never starts agy acp.',
    description: 'On: Walnut can install Antigravity (Google\'s agy), sign it in and run sessions on it, listed under Settings > Sessions. Antigravity\'s terms permit running the unmodified agy through a third-party UI over the agent client protocol, which is how Walnut runs it; a breach of them may suspend your Antigravity access, with no impact on your Google account. Off: Walnut never runs agy acp (no session, model list, sign-in, sign-out or sign-in check; only its version check and its installer still run), and the pickers say the engine is off here. It is on until you turn it off, and it keeps its own switch: "Every experiment on" never changes it.',
    default: true,
    ownSwitchOnly: true,
  },
  {
    id: 'sessions_attach_read_on',
    name: 'Sessions read on after a restart',
    summary: 'After Walnut restarts, a running session reads what it wrote meanwhile, so no reply is missed.',
    description: 'When Walnut restarts while a session it runs keeps working, the session reads on from the last turn end Walnut handled, so a reply or a turn end it wrote while Walnut was down is read once (its card lines reach their threads) and nothing is shown twice. A gap larger than a few megabytes is skipped as before. Off: after a restart a running session reads only what it writes next, as before. "Every experiment on" does not turn this on: it is watched over one restart first, so it keeps its own switch.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_fold_by_state',
    name: 'Thread cards and groups fold, quiet ones start folded',
    summary: 'Needs you and For your information start open; other cards and groups start folded, Pending triage last.',
    description: 'Every thread card in a Threads list folds to one line with its close key and opens again with Show, whatever its state. A card starts open when it needs you, is yours to review, waits in Pending triage or has an approval waiting on it; a card that reads Working, Waiting, Acknowledged, Done or Closed starts as one line, a Waiting or Working card with a reply you have not read too, its line showing the newest words and an unread dot. Your own Show or fold on a card wins and is kept until the card changes its word or asks something new, which brings back the default. The groups of a Threads list fold the same way: Needs you and For your information come first and start open, Watching and the other groups follow folded, and Pending triage comes last, folded too, a message you send opening it for that visit; every group folds and opens by its head and keeps your choice, and a folded head shows its count and an unread dot when something in it is for you. The top of a chat keeps its own fold. "Every experiment on" does not turn this on: it changes how every card first shows, judged alone, so it keeps its own switch. Off: a card is drawn whole until you fold it, and the groups keep their order and folds, as before.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_feed_stable',
    name: 'Threads lists keep still, new cards go last',
    summary: 'A card keeps its place in its group and a new one goes last; one that would push what you see waits at a dot.',
    description: 'Inside each group of a Threads list a card keeps its place: a card that enters the group (a new thread, or one whose state moved it there) goes last, and new words or a new answer on a card never move it. The server keeps when each card entered its group on each list (a card of a task below too), and an update to the card never changes it, so the order is the same after a reload, after a restart and on every screen. Whatever changes above them, the cards you see stay where they are on screen, wherever your pointer is, at the very top of the list too, after a reconnect and on a touch screen; your own scroll is never held back. A card that would land among the cards you see waits behind a small red dot at its place, in the middle of the list; click the dot or press Enter on it to show it there. It also lands when its place scrolls out of view or you come back to the window. A new card for you that lands above what you see puts a red dot at the top edge of the list, which takes you to it. A card being written is no longer lifted to the top. "Every experiment on" does not turn this on: it changes the order of every Threads list, judged alone, so it keeps its own switch. Off: the newest change first, and the list holds still only while your pointer or focus is on it, as before.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'person_line_backgrounds_tool',
    name: 'Your message is read while a long step runs',
    summary: 'A command or helper agent a session waits on goes on in the background, so your message is read in seconds.',
    description: 'When you write to a session while it waits on one long command or helper agent, Walnut asks the session after a few seconds to let that step run on in the background. The session reads your message at once instead of after the step, and hears when the step ends. Messages from other tasks wait as before.',
    default: false,
  },
  {
    id: 'compaction_hold_note',
    name: 'Your message says when it waits for a compaction',
    summary: 'A message you write while a session compacts its context says at once that it is read when the compaction ends.',
    description: 'A session that compacts its context reads nothing for 1 to 3 minutes. A message you write meanwhile shows a note under it right away: the session is compacting, and it reads the message as soon as that ends. The note goes when the compaction ends, and the generic \u201cnot sent yet\u201d note with Send now stays away meanwhile.',
    default: false,
  },
  {
    id: 'threads_card_boxes',
    name: 'A thread card is a stack of boxes, one per follow-up',
    summary: 'Each follow-up of yours is its own box: your words as a chat bubble, its answer under it, its own Acknowledge.',
    description: 'An open thread card keeps its header and its Follow up box, and between them shows one box per follow-up of yours on a light grey ground, oldest first: your words as the chat\'s own grey bubble on the right (a click shows that message in the chat), the answer whole under it, its time, its own Acknowledge for a real answer and a small menu with Show in chat and Split out. A follow-up with no answer yet says so; holding words ("still looking") carry no Acknowledge and count as seen once the card was on your screen long enough to read them. A decision is the first box, with its buttons. What you acknowledged goes behind one "Earlier" line; nothing is numbered, folded or scrolls inside. Needs the reply as the card (threads_reply_is_card). "Every experiment on" does not turn this on: it changes how every card reads, so it keeps its own switch. Off: the card as before.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_box_input',
    name: 'Each box of a thread card has its own Follow up field',
    summary: 'Every live box of a card gets a slim Follow up field: what you type there follows up that box alone.',
    description: 'On a card drawn as boxes (threads_card_boxes), every live box gets a slim one-line Follow up field in its foot, and the card\'s single field at the bottom goes. What you send from a box is filed in the thread as before, names the box it follows, reads only that box (as its own Acknowledge would), and tells the node which question it follows. The box you wrote in reads "Followed up" and stays greyed like an acknowledged box; your new question shows as a new box at the bottom. Words are kept per box until sent. A card waiting on your decision has them too: what you send from a box is your question about it, never the decision\'s answer, and the decision and its options stay. "Every experiment on" does not turn this on: it changes what a card reads as read and what agents are told, so it keeps its own switch. Off: one Follow up field per card, as before.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_holding_ack',
    name: 'A reply that is still working gets its own Acknowledge',
    summary: 'A long reply that ends with still working is yours to read: its box gets an Acknowledge and its time line.',
    description: 'On a card drawn as boxes (threads_card_boxes, with the reply as the card), a reply that answers you at length but ends saying the work goes on is shown like an answer: its box has an Acknowledge and its own Follow up field, the card is with the results to look at, and its time line says "Still working" (or "Still waiting"; a reply that handed your question to a task keeps its "Waiting for the result from" line). Your Acknowledge, or a follow-up you send after it, reads those words; the card then goes to Working or Waiting until the final answer, which comes back to you as a new answer. A short "on it" line changes nothing. Replies of this kind from before this switch, or that you already went past on the card, count as read. "Every experiment on" does not turn this on: it changes what a card asks you to read, so it keeps its own switch. Off: such a reply reads "No answer yet" with no Acknowledge, as before.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_ack_every_card',
    name: 'Every card with words you have not read has an Acknowledge',
    summary: 'On the Threads list, a card with a reply you have not read always has an Acknowledge, whatever its state.',
    description: 'On the Threads list, every card that shows words for you that you have not read offers an Acknowledge, whatever the thread\'s state: Working, Waiting, acknowledged, answered, waiting on your decision, or closed by its agent. Each reply keeps its own Acknowledge where it has one; a card whose unread words have none gets one Acknowledge of its own that reads exactly those words. It only marks them read: it never closes the thread and never changes its state, and a decision is still answered only by its choices. The card greys in place with Undo, as any Acknowledge does, and leaves For your information once nothing on it is unread. A card in For your information starts open, so its Acknowledge is never behind a folded line. Off: as before, a card still at work or closed can have words for you with no Acknowledge.',
    default: false,
  },
  {
    id: 'threads_choice_reads_box',
    name: 'Your choice on a decision reads only the decision',
    summary: 'A choice or a typed answer on a decision reads the decision box alone; every other box keeps its Acknowledge.',
    description: 'On a card waiting on your decision, an option you click or an answer you type in the decision\'s own field answers the decision and reads only the box the decision is drawn from. Every other box you have not acknowledged (the first post, answers to earlier questions, an update) stays unread, keeps its own Acknowledge after the greyed stay, and keeps the card with what you still have to read. Choices made before the switch went on keep what they read. Off: your choice reads everything that came before it on the card, as before.',
    default: false,
  },
  {
    id: 'threads_requests',
    name: 'Threads keep numbered requests and replies',
    description: 'Each thread gets a number (T12), each request in it (your message, or the first post an agent, cron job or trigger opened it with) a number on its agent that never changes (#57), and every reply of the agent is kept under the request it answers with a name that never changes (A1, A2; the next round of the same thread B1, B2). What you act on (an Acknowledge, a reply in a box, a choice, a close) is kept on those replies, and each request has one status (Needs you, For your information, In progress, Done) from one rule. Threads written before are numbered at their next change. Nothing on screen changes yet: this is the storage the new Threads screen reads. Off: nothing new is written; what was written is kept and ignored.',
    summary: 'Threads keep numbered requests and named replies underneath; nothing on screen changes yet.',
    default: false,
  },
  {
    id: 'threads_reply_said',
    name: 'An agent says what each reply is and which request it answers',
    description: 'With numbered requests on (threads_requests), the line an agent ends its reply with can say what the reply is (news while the work goes on, or the result) and which of your earlier requests it answers or corrects, so a reply is kept under the request it is for and with the kind the agent gave it, instead of one Walnut guesses from its length and its time. What a reply is drawn as follows from that. Needs the reply as the card (threads_reply_is_card): without it this does nothing. "Every experiment on" does not turn this on: it changes what every agent writes, so it keeps its own switch. Off: kinds and places are guessed as before, and a line that says them is refused in the words it was before this switch.',
    summary: 'An agent says what each reply is and which request it answers; Walnut no longer guesses.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_below',
    name: 'A leader hears your words on its tasks\' threads, in batches',
    description: 'When you write on a thread of a task below a leader (Main, a VP, a lead), wherever you wrote it, its nearest leader that is open and keeps Threads is told what you said (only that one, not every leader up to Main), in one notice for several messages: it goes once 20 of your messages wait or the oldest waited 4 hours, whichever comes first (both can be changed in config.yaml, org.below_notice_messages and org.below_notice_minutes). It rides the leader\'s next message, or goes on its own as a quiet turn; it is kept over a restart and retried until it goes. An agent\'s words are never told as yours. The leader\'s Threads can also list every open thread of its tasks below. Off: the leader gets one line per answered thread on its next message, as before.',
    summary: 'A leader is told your words on its tasks\' threads, batched by 15 minutes or 5 messages.',
    default: false,
  },
  {
    id: 'threads_node_closes_finished',
    name: 'Finished threads close without your click',
    description: 'A node (Main, a lead, a task) may close a thread of its own that is finished or no longer valid without waiting for your Acknowledge, saying in one line why it is over. It goes to your Done group with that line, still readable with its result; nothing is marked as read for you. It is refused while the thread waits on your decision or holds a question of yours without its answer, and a node never closes another node\'s thread this way. An answer you asked for and should read stays in For your information. Off: a node closes a thread only after you reacted to it, as before.',
    summary: 'A node closes its own finished thread with a one-line reason; it goes to Done without your click.',
    default: false,
  },
  {
    id: 'threads_complete_task_closes',
    name: 'A completed task\'s answered threads go to Done',
    description: 'A thread on the Threads of a task that has been complete for a day, answered, with nothing written on it for a day, closes by itself, saying "Closed by Walnut: Its task was completed." Like every close it shows in your Done group for a day, then in the folded Archived group; it is not marked as read for you and is kept while you have not read it. A thread that waits on your decision, holds a question of yours without its answer or a reply of yours on its way, that you watch or snoozed, or that lists a task still open stays. Main, the VPs and other org nodes are never such a task. Reopen it, or write on it, and it does not close this way again for the same completion. Off: these cards wait for your Acknowledge, as before.',
    summary: 'A completed task\'s answered threads close a day after: Done for a day, then Archived, kept while unread.',
    default: false,
  },
  {
    id: 'threads_request_readable',
    name: 'A readable version of your long or other-language requests',
    description: 'When a request of yours on a thread is long, or written in another language than your reply language, Walnut writes a short title and a one to three sentence summary of it in your reply language, about 20 seconds after your last line on it. Your words stay as you typed them and every agent reads them as typed; the version is only for reading. It keeps every negation, number, condition and how strongly you wished something, and adds nothing: every number of yours must be in it and a second read must find it faithful, or nothing is kept. At most 200 a day, on the small background model. Needs "Threads keep numbered requests and replies". Nothing on screen changes yet: the new Threads screen shows it. Off: none is made; what was made is kept and ignored.',
    summary: 'A short title and summary of your long or other-language requests, in your reply language.',
    default: false,
  },
  {
    id: 'threads_one_matter_open',
    name: 'One thread per matter: an agent writes on the open thread about the same thing',
    description: 'When an agent, a cron job or a trigger opens a thread about something an open thread of its task already names (the same code review, pull request, ticket, letter or task), Walnut writes its words on that open thread as its update instead of opening a second one, and tells the agent which thread took them. A thread waiting on your decision takes nothing: beside one, the new thread opens as before. An agent never makes one thread a sub-thread of another about the same thing. A reply written before your question is never filed as its answer. Your own new threads are never joined. Off: threads open as before.',
    summary: 'An agent\'s new thread about something already open is written on the open thread instead.',
    default: false,
  },
  {
    id: 'threads_search',
    name: 'Search finds threads',
    description: 'Every request in your threads (your words, the replies under it, the thread title, the agent that keeps it, its status and times) goes into a search index of its own on this machine, so every other search ranks exactly as before. Search finds it by its words the moment it is filed and by meaning once it is indexed for meaning, closed and done threads too, marked as such. The search on Home gains a Threads filter and the phone search a Threads group; a row opens the thread. An agent\'s Threads view gets a search field too (always shown on a computer; found threads show as their cards, best match first). Off: no thread is indexed, searched or shown, and the thread index is deleted.',
    summary: 'Search finds your threads by words at once and by meaning once indexed; a Threads group opens them.',
    default: false,
  },
  {
    id: 'threads_request_view',
    name: 'The new Threads screen: requests grouped by status, replies as named cards',
    description: 'Threads lists each request (your message, or the first post of an agent, cron job or trigger) in its own status group: Needs you, For your information, In progress, Done, under its thread\'s title, so one thread can stand in several groups. Under each request come the agent\'s replies as cards named A1, A2 (B1 for the next round), each with its own Acknowledge and Reply, and your words shown whole with their pictures and their readable version. "OK, understood" makes no card. Whatever you press greys the card in place, and it leaves only when the stay ends; unread replies left for two hours fold into one card A(1,2,3), and a corrected answer shows the new one with the old one under Earlier. A thread\'s title opens the whole thread in order. Needs "Threads keep numbered requests and replies". "Every experiment on" does not turn this on: it changes the whole Threads screen, so it keeps its own switch. Off: Threads shows the cards as before.',
    summary: 'Threads lists each request by its status, with its replies as named cards under it.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'threads_conversation_status',
    name: 'Each conversation in a thread shows its own status',
    description: 'On the Threads cards and the thread cards in the chat, each conversation (your message with its replies, or the first post an agent opened the thread with) shows its own status: Needs you, For your information, In progress or Done. The card\'s head shows the thread\'s status, taken from its conversations: the most urgent one wins. Needs "Threads keep numbered requests and replies": a thread written without them shows its status as before. Off: the cards show their status as before.',
    summary: 'Each conversation shows its own status; the thread shows the most urgent of them.',
    default: false,
  },
  {
  id: 'phone_plugin_apps',
  name: 'Plugin apps on the phone',
  summary: 'The phone\'s Settings gets an Apps row that opens the apps your plugins add.',
  description: 'The Walnut app on a paired phone gets an Apps row in its Settings. It lists every app a plugin added to this Walnut, and a tap opens that app on the phone, signed in as the phone, doing what it does in the console: the same plugin, the same data. Back returns to the list and Done closes it. A plugin added or turned off on the computer shows up or leaves the list by itself. Off: the phone has no Apps row; plugin apps open only in the console.',
  default: false,
},
  {
    id: 'pin_family_moves',
    name: 'Subtasks move with their parent\'s pin',
    summary: 'Pin, unpin or move a task to another tier and its pinned subtasks go with it.',
    description: 'When you pin a task, unpin it or move it to another tier (Focus, Satellite, a tier of your own), every pinned subtask of it goes to the same place, and so do theirs: from the task menu, a drag, the board, an agent or the phone. A subtask that is not pinned stays unpinned, and moving a subtask never moves its parent. Undo puts each task back where it was. Off: only the task you picked moves, except on the Home board, which moves the subtasks drawn in its card.',
    default: false,
  },
  {
    id: 'sync_masks_credentials',
    name: 'Codes and passwords stay out of shared task services',
    summary: 'A task service others read gets a task\'s notes and summary with codes and passwords hidden.',
    description: 'When a task syncs to a service others read (one whose check is on in Settings > Task providers), a code, a password or a key in its notes or its summary goes out as •••. Your notes in Walnut keep every word, and a hidden line that comes back from the service never replaces yours. A service only you read gets them as written. Off: notes and summaries go out as written.',
    default: false,
  },
  {
    id: 'held_notes_visible',
    name: 'Messages that wait show in the session chat',
    summary: 'A session chat says how many held messages wait for its next message, and lists them when you open it.',
    description: 'Notes sent to a session with no reply wanted (a task\'s quiet note, a script\'s no-reply note, Walnut\'s own notices) ride the session\'s next message, or go on their own once the oldest waited 15 minutes or 10 wait (Walnut\'s own notices only ride the next message). At the bottom of the chat one quiet line says "N held messages"; open it to read each one\'s title, its sender, when it came and when it goes, and close it again. Nothing shows when nothing waits. Off: the notes wait and go the same way, unseen in the chat.',
    default: false,
  },
  {
    id: 'mail_preview_skips_warning',
    name: 'Mail previews skip the outside-sender warning',
    summary: 'A mail\'s preview starts at its own words, not at a "this came from outside" warning.',
    description: 'In the Mail list, a preview that begins with the warning some organizations add to mail from outside ("CAUTION: This email originated from outside...") shows the message\'s own first words instead. The message is not changed: the reader still shows the warning.',
    default: false,
  },
  {
    id: 'org_rules_panel',
    name: 'ORG rules and memory on the Org page',
    summary: 'Read and edit the rules and memory of the CEO, each VP and each Director.',
    description: 'The Memory & instructions panel of the CEO and of each VP gets an ORG rules & memory section: up to 20 rules (what every session under it must do) and 20 memories (what the org learned, with its proof), each 1 to 3 sentences, each saved as you add, edit or delete it. A Director\'s right-click menu on the Org page opens the same lists for its team. The sessions read them whatever this switch says. Off: agents still read and write them (org_rules, org_rule_write); you see them as the org-rules.md note of each node.',
    default: false,
  },
  {
    id: 'session_context_layers',
    name: 'See what a task session reads',
    summary: 'A session\'s menu shows each part of what it reads, with its size and its words.',
    description: 'A task session\'s menu (on the phone too) gets "What it reads", in three groups. At its start: each part of the prompt it started with, as stored (its opening and settings, where work lives, how we work, your USER.md, any core instructions). With its messages: a preview of what its next message would carry now (Walnut\'s tool instructions, the ORG rules and memory, team guidance and the other notes due then), and when each was last told. After a compaction: a preview of what Walnut would add if it compacted now. Its first request\'s measured size is said at the foot. A click on a row shows its words. A Director\'s menu also gets Memory & instructions, to read its own MEMORY.md. Off: neither shows; the sessions read the same either way.',
    default: false,
  },
  {
    id: 'threads_chat_cards',
    name: 'Thread cards in the chat',
    summary: 'In a task\'s chat, the part of a reply that answers a thread is drawn as that thread\'s card.',
    description: 'In the chat of a task that keeps Threads, the part of an agent\'s reply that answers one thread is drawn as that thread\'s card: its title, its parent and its state on top, the words as the chat draws them, and Acknowledge under them, the same as on the Threads list. Everything else in the reply stays as it is. It is a mode of the + menu\'s Threads row, On, as cards, picked per task; On alone draws the chat as before. Off: the chat draws every reply as before.',
    default: false,
  },
  {
    id: 'companion_owns_asks',
    name: 'The cloud companion asks you while your Mac is away',
    summary: 'While your Mac is away, an approval a session asks for reaches your phone through the cloud companion.',
    description: 'While your Mac is away and the cloud companion leads a host, an approval a session on that host asks for (walnut approve, a Git push) is kept by the companion: your phone lists it, and your answer lets the command go on without waiting for your Mac. The companion then judges those asks in your Mac\'s place; it does so only when it also has the lead-approvals capability and your Mac can take the asks back. While it is on, your Mac also gives the companion a copy of your phones\' notification rows, so a companion that holds an APNs key of its own can ring your phone for such an ask. Off: such an ask waits until your Mac is back, and the companion\'s copy of the rows is emptied, as before. "Every experiment on" does not turn this on: it changes which machine judges an approval, so it keeps its own switch.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'restart_handover',
    name: 'Restarts without a disconnect',
    summary: 'A restart of this computer\'s Walnut server hands over to the new one, so open pages stay connected.',
    description: 'When a deploy or an update restarts the Walnut server on this computer, the new server starts beside the old one, takes the same port, and the old one hands over its work and exits. Pages and the app wait a moment for the new server instead of losing their connection and backing off. A server that cannot hand over restarts as before. Off: a restart stops the old server first, then starts the new one. "Every experiment on" does not turn this on: it changes how this computer\'s Walnut server is replaced, so it keeps its own switch.',
    default: false,
    // It changes how the production server is replaced: only its own switch turns it on.
    ownSwitchOnly: true,
  },
  {
    id: 'net_survives_restart',
    name: 'Host links stay up through a restart',
    summary: 'Links to your other machines stay up while this computer\'s Walnut server restarts.',
    description: 'When a deploy or an update restarts the Walnut server on this computer, its host network connection keeps running and the new server takes it over, so links to your other machines do not drop for several seconds. A connection that no server takes over within 45 seconds ends by itself, and a new version of it still starts fresh. Off: the connection stops and starts again with the server, as before. "Every experiment on" does not turn this on: it changes how a process on this computer outlives the server, so it keeps its own switch.',
    default: false,
    // Process lifecycle on this computer (a child that outlives the server): only its own switch turns it on.
    ownSwitchOnly: true,
  },
  {
    id: 'hidden_page_rests',
    name: 'A hidden window rests',
    summary: 'A hidden Walnut window or tab stops drawing what its chats stream and stops reading the server on each change.',
    description: 'While the app\'s window is hidden or covered (or the tab is in the background), its open chats keep what streams in without drawing it, and the reads a change asks for (a tool\'s decision labels, a session\'s record, a routine, a node\'s threads, the update check) wait. Shown again, the chats show everything that came meanwhile, and each waiting read runs once. Off: a hidden window draws and reads as a shown one does, as before.',
    default: false,
  },
  {
    id: 'threads_reminder_quiet',
    name: 'A threads reminder adds no chat line',
    summary: 'A threads reminder\'s turn puts its result on threads; a refused Walnut call fixed later no longer keeps a turn shown.',
    description: 'When Walnut reminds an agent that keeps Threads about threads overdue for a reply, and that reminder alone started the turn, a reply that ends in plain words on no thread is sent back once, out of your chat: the agent puts what you must read on its thread and ends with only its acknowledgement line, so the turn folds away. A reply that carries a thread\'s line, or a turn that also took your message, is never held. Also, in your chat, a turn that ended on the acknowledgement line folds away even when one of Walnut\'s own calls was refused, as long as a later call of it on the same thread or task went through; any other failure keeps the turn shown. Off: both stay as before.',
    default: false,
  },
  {
    id: 'threads_list_hidden',
    name: 'An agent\'s own thread list never shows',
    summary: 'A reply that lists thread ids and states goes back once to drop the list; a list still in it never shows.',
    description: 'Some agents end a reply with their own list of thread ids and states ("th-...: needs | ..."). With this on, such a reply is sent back to the agent once, out of your chat, to write it again without the list, and the rewrite takes its place. If the rewrite still holds the list, its lines are hidden from your chat and never drawn as a card, even a line that waits on you: what waits on your decision is on that thread\'s own card. Off: a list stays shown when a line of it waits on you, as before.',
    default: false,
  },
  {
    id: 'threads_sweep',
    name: 'Sweep the Threads view: one key to the next card you have not seen',
    summary: 'A key at the top of the Threads view counts the cards you have not seen and goes to the next; Enter acknowledges it.',
    description: 'The Threads view gets a bar at its top that counts the cards with words you have not seen ("3 to acknowledge"). Pressing it goes to the next of them, in the order the list draws them, opening its group when it is folded; Enter acknowledges that card and goes to the next, and on a card that waits on your decision the number keys pick an option. When none is left the bar says "All seen". The decisions still open stand beside it as a key of their own ("2 decisions open"), which goes to the next card that waits on your decision, where the number keys pick an option. Cards that were already unread when you turned this on are not in the count: they are one quiet line ("18 older cards not marked") with "Acknowledge all before" and that day, which marks them seen in this view or in every Threads view in one act, closes nothing, leaves every decision yours to decide, and can be taken back with one Undo for 15 minutes. "Every experiment on" does not turn this on: it adds a bar and keys to every Threads view, so it keeps its own switch. Off: the Threads view as before.',
    default: false,
    ownSwitchOnly: true,
  },
  {
    id: 'safari_extension',
    name: 'Walnut in Safari',
    summary: 'Settings, Browser extension shows how to turn on the Walnut extension the Mac app carries for Safari.',
    description: 'The Walnut Mac app carries the Walnut browser extension for Safari: passwords from your vault, the quick question about a page, and Walnut agents, as in Chrome and Firefox (Safari has no side panel: the toolbar popup is the same page). With this on, Settings, Browser extension offers Safari beside Chrome and Firefox with its steps (open the Walnut app once, then turn Walnut on in Safari\'s Settings, Extensions), and the connect page shows them in Safari. Off: Safari is not offered there, as before; the extension stays in the app, off until you turn it on in Safari.',
    default: false,
  },
  {
    id: 'mac_battery_alert',
    name: 'Tell me before my Mac runs out of battery',
    summary: 'A letter and a phone notification when the Mac on battery gets low, before it goes to sleep.',
    description: 'While the Mac runs on battery, Walnut reads its charge every minute. At 15% (or when macOS estimates 30 minutes or less, twice in a row) you get one letter and a phone notification saying to plug it in, and a second notification at 5% (or 10 minutes). macOS puts the Mac to sleep at about 1%, and Walnut on it stops there: its scheduled jobs, alerts and sessions wait until it is back. This notification goes out while quiet holds the others, since after quiet it would come too late, and it is marked time-sensitive, so your phone\'s Focus settings decide whether it rings. The letter archives itself once the Mac is on power. Off: nothing is read or sent, as before.',
    default: false,
  },
  {
    id: 'trigger_ack_streak_note',
    name: 'A trigger that keeps waking an agent for nothing says so',
    summary: 'After three fires in a row that its agent answered with nothing to do, the next fire asks the agent to fix the check.',
    description: 'Walnut notes how the agent ended each turn a trigger fire started. When three fires in a row ended with only the agent\'s acknowledgement line and no change made (nothing needed doing), the next fire carries one more line, inside Walnut\'s own message, asking the agent to move what it checked into the trigger\'s own check script, so it fires only when something is found, or to delete the trigger; while that goes on it says so again about every 11th fire, and a change to the trigger starts the count over. Off: the counting goes on (the log and trigger_list show it), and no fire carries the line.',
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

export type ExperimentalFeatureId = typeof EXPERIMENTAL_FEATURES[number]['id'];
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
 * Each experiment by its id, read once. Every card and row asks about its switches on every draw
 * (2026-12-11, his data: 2 minutes of the Org page under live traffic spent 0.9 s finding them in
 * the list, one search of 124 entries per question). tests/core/experimental-by-id.test.ts.
 */
const FEATURE_BY_ID: ReadonlyMap<string, (typeof EXPERIMENTAL_FEATURES)[number]> = new Map(EXPERIMENTAL_FEATURES.map((f) => [f.id, f]));
const ownSwitchOnly = (feature: (typeof EXPERIMENTAL_FEATURES)[number]) => 'ownSwitchOnly' in feature && feature.ownSwitchOnly === true;

/**
 * An experiment "Every experiment on" never turns on (`ownSwitchOnly` in the registry): one that
 * copies or downloads all of the user's data, or changes which machine leads. A person who
 * turned every experiment on to try new screens did not ask for that; its own switch does.
 */
export function keepsOwnSwitch(id: ExperimentalFeatureId): boolean {
  return ownSwitchOnly(FEATURE_BY_ID.get(id)!);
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
 * Threads as a whole (2026-12-16, the user: "the thread thing should be disable for public customer,
 * I think it is not ready will creat so much confusing for people"): the experiment `threads`, off
 * by default, and every other experiment of Threads needs it (needsThreads).
 */
export const THREADS_EXPERIMENT = 'threads';

/**
 * Experiments of Threads whose id does not say so: with the Brief off the user reads the Threads
 * instead, and an acknowledged card is a thread's. tests/core/org/threads-off.test.ts fails on an
 * experiment whose words speak of threads and that is neither here nor named there as a mention.
 */
const THREADS_EXPERIMENTS_BY_NAME_ONLY: ReadonlySet<string> = new Set(['brief_off', 'ack_means_known']);

/**
 * Is this an experiment of Threads, one that reads off while Threads are off? Every id that names
 * a thread, so a new one is covered the day it is registered, and the few listed above.
 */
export function needsThreads(id: string): boolean {
  return id !== THREADS_EXPERIMENT && (id.includes('thread') || THREADS_EXPERIMENTS_BY_NAME_ONLY.has(id));
}

const THREADS_EXPERIMENT_IDS: readonly string[] = EXPERIMENTAL_FEATURES.map((f) => f.id).filter(needsThreads);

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
 * Threads experiment turned on by hand. Anyone else's are off.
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

export function experimentalEnabled(flags: ExperimentalFlags | undefined, id: ExperimentalFeatureId): boolean {
  if (id === THREADS_EXPERIMENT) return threadsExperimentOn(flags);
  if (needsThreads(id) && !threadsExperimentOn(flags)) return false;
  const feature = FEATURE_BY_ID.get(id)!;
  if (typeof flags?.[id] === 'boolean') return flags[id];
  return (everyExperimentOn(flags) && !ownSwitchOnly(feature)) || feature.default;
}

/**
 * What a client that only reads `flags[id] === true` (the phone) should see: every stored boolean
 * as it is, each registered experiment as `experimentalEnabled` reads it, and each graduated one on.
 */
export function effectiveExperimentalFlags(flags: ExperimentalFlags | undefined): ExperimentalFlags {
  const out: ExperimentalFlags = {};
  for (const [id, on] of Object.entries(flags ?? {})) if (typeof on === 'boolean') out[id] = on;
  for (const feature of EXPERIMENTAL_FEATURES) out[feature.id] = experimentalEnabled(flags, feature.id);
  // A switch that ended on is on for every client, whatever an old choice on disk says.
  for (const id of GRADUATED_EXPERIMENTS) out[id] = true;
  return out;
}

export function validExperimentalFlags(value: unknown): value is ExperimentalFlags {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every((flag) => typeof flag === 'boolean');
}
