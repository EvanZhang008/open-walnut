# Web GUI — Quick Reference

**Before you change anything the user can see, read [`.claude/skills/walnut-ui-requirements/SKILL.md`](../../.claude/skills/walnut-ui-requirements/SKILL.md)**:
the rules every UI change must meet (keep every existing feature, walk the core flows, few states in
the user's words, a new design ships after review and tests and he hears after, layout, look, proof), each with its real incident.

**Full implementation details: `.claude/skills/walnut-web-frontend/SKILL.md`** (single-timeline
model, optimistic dedup, UX patterns, file structure). **Load that skill BEFORE touching session
chat, turn boundaries, or streaming block rendering** — that area has an incident history.

**Task/session search:** the backend is the hybrid index
([`src/lib/hybrid-search/README.md`](../../src/lib/hybrid-search/README.md)). Read
[`docs/investigation/qmd-search-performance/README.md`](../../docs/investigation/qmd-search-performance/README.md)
(historical, names the removed engine) before changing search requests, provisional results,
stale-response handling, or result merging: the search races and merge rules it documents are
still live on the client. The home panel shows a search as ONE flat ranked list: literal hits
lead and never move, server hits only append, and a server hit whose title or snippet doesn't
show the typed text folds into "Related (N)" (never by raw score: lanes score on different
scales). A completed task stays findable by its own title: up to three completed title hits
show inline after the open ones, other completed hits that show the query fold into
"Completed (N)" ([`search-relevance.ts`](./components/tasks/search-relevance.ts)).

**Task and session status:** read [Task/session status decisions](../../docs/decision/task-session-status.md) before changing red rows, read markers, Waiting badges, or connection hydration. Task commits and session status have separate authority.

## Invariants you must not break (even without reading the skill)

- **A send draws the chat panel only for what the chat shows** (`SessionPanelBody` is over a thousand
  hooks; 13 to 14 draws a send on /org, 2026-12-02). The node's threads never ride the chat's context
  (`ReplyThreadContext` is whose chat it is; `ReplyThreadsContext` carries where the list is kept, never
  the list: a leaf that prints something of it asks through `useThreadsOf` and draws only when its
  answer changed, `sessions/threads-of-chat.tsx`). A host that only sends calls
  `useSessionSend(id, { sendOnly: true })` (no queue read, no bubbles). A setter that is given an updater
  returning its own state still draws the component once: check the held value first (a ref), set only a
  change. Guard: `tests/e2e/browser/org-send-redraw-budget.spec.ts`, `tests/web/queue-read-once.test.ts`.
- **Motion never lays the page out on every frame** (`utils/layout-slide.ts`,
  `components/layout/fullscreen-area.ts`). No transition or keyframes on a layout property
  (width, height, margins, padding, offsets, flex, grid tracks) of a panel, column or page:
  change the layout once and move with `transform` or fade with `opacity`. No
  `style.setProperty` on `<html>` or `<body>` from a path that runs while the page moves: a
  custom property there is inherited by every element, so one write restyles the whole
  document (57 to 96 ms in the Mac app, 2026-11-22: the sidebar's 250 ms slide drew 3 frames).
  `--fullscreen-left` is written only while a sheet that reads it shows (`useFullscreenArea`).
  A slide starts at the click, ahead of the layout it follows (`createLeadSlide`): a transform
  created after a 150 ms layout reaches the screen with most of its way behind it, and jumps.
  Ratchet: `tests/web/layout-animation-guard.test.ts`.
- **A style rule names the element it styles** (`web/css-subject-keys.ts`). A selector whose last
  compound has no tag, id, class or attribute (`.box > *`, `.box :not(.x)`, `.box ::selection`,
  `.x ~ *`) is filed under no key: the browser tries it on every element it styles, on every page
  (459 such selectors of the build on 2026-12-16, none about a chat row, each tried on every new
  row). Write `.box > .box-item`. A list is fine, `.box :is(.a, .b)`: the build writes it out per
  argument (`keyedSubjects`, `web/vite.config.ts`), same elements, same weight, in the sheets under
  `web/src` only and only where it reads the selector whole (one with an escape or a namespace,
  and a sheet with `@namespace`, ship as written). Ratchet:
  `tests/web/css-subject-keys.test.ts` (the list of the rest only shrinks: a record run takes
  entries out and puts none in); on the built page
  `tests/e2e/browser/new-row-rule-attempts.spec.ts`, which counts packages' sheets too and has
  each engine judge what is written out against what was written: the rule kept or dropped
  alike, the same elements, the same weight, for web/src and for a selector in every form the
  rewrite reads (`tests/web/css-subject-forms.ts`; a form the reader learns goes into that table,
  or the unit test fails). Seen by neither: CSS a plugin injects at run time, CSS in a TSX
  string, `index.html`'s own `<style>`.
- **A rule on a highlight is the pseudo-element alone**: `::selection`, `::highlight(x)`, never
  `.box ::selection` or `[data-theme="dark"] ::highlight(x)`. With anything before the
  pseudo-element Blink resolves every highlight style again (::selection and one for each
  ::highlight name with a rule) for each element the rule matches and for its children, on every
  style recalc: 3.54 styles for a new chat element on a light page and 8.03 on a dark one, 1.15
  on either with no such rule left (2026-12-17). What differs by place
  goes in a custom property the one rule reads (`--selection-wash`, `styles/globals.css`); what
  differs by theme is put in for the theme (`utils/highlight-rules.ts` takes the theme's selector
  off the dark rules of `styles/highlights.css`). A class on a few elements is fine
  (`.chip::selection`). Ratchets: `tests/web/css-subject-keys.test.ts` (linked sheets),
  `tests/web/highlight-rules-guard.test.ts` (the rules as installed); on the built page
  `tests/e2e/browser/new-row-rule-attempts.spec.ts` (styles per new element under each theme).
- **Background work that reads layout waits while a press is being served** (`utils/press-served.ts`:
  from a press to the frame that draws what it did, and from a page switch's commit to its drawn
  frame). A timer, a chunked pass or a frame step that reads a box between a commit and its frame
  lays the whole new page out there (2026-12-14, WebKit Org > Home). List a new pass in
  `BACKGROUND_PASSES` and wait with `whenPressServed` or `pressServed`. Ratchet:
  `tests/web/background-pass-waits-ratchet.test.ts`; the class's guard is the page switch's count,
  `tests/e2e/browser/home-to-org-commit-reads.spec.ts`.
- **A commit that leaves a box as it was reads or writes none of its layout.** An effect that runs
  on every commit and reads a box (a size, a scroll), or writes a scroll, lays the whole page out
  right after each task:updated push, before the frame does (2026-12-14, the home list's scroll
  keeper, every push). Read only where the commit can have changed what you hold
  (`hooks/scroll-anchor-changes.ts`), when a read already made has laid the page out (the filter
  bar's list scroller), or only when what you correct can be off (a title's scroll after an edit).
  Guards: `tests/e2e/browser/home-task-push-reads.spec.ts` (PUSH_READERS) and
  `tests/web/scroll-anchor-quiet-commit.test.ts`.
- **Motion has one set of timings and one way per kind of thing** (`styles/motion.css`): every
  menu, popover, hover card, tooltip and dialog opens through the overlay family (fade and grow,
  `overlay-family.css`) and closes through `utils/overlay-exit.ts` (a fading copy in its place),
  never with an animation of its own; a picked tab or segment's capsule slides
  (`utils/selection-slide.ts`). A new transition takes the `--motion-*` and `--ease-*` tokens.
  A browser under automation sets `data-motion="off"` (nothing moves); a spec that checks the
  motion sets `localStorage['walnut.motion'] = 'full'`. Ratchets: `tests/web/motion.test.ts`,
  `tests/e2e/browser/motion.spec.ts`.
- **A press keeps its control** (`components/controls/press-keeps-target.ts`). The browser
  clicks only what is under both the press and the release; a Settings row that changes height
  between them (a receipt's few seconds running out) moves the control from under a still
  pointer and the click is lost (2026-11-05: Remote Hosts' Revoke sent nothing in WebKit).
  `SettingsButton`, `ToggleSwitch` and `useMenuButton` call `keepPress` on pointerdown: a release
  where the press went down is that control's click. A raw `<button>` in a pane whose rows change
  height on their own calls it too. A page that moves on its own (a landing that redirects once
  its reads answer) waits while a press on it is down, and only moves a location nobody changed
  meanwhile (`components/settings/sections/PhonesCloudLanding.tsx`; 2026-11-05: a tab pressed
  as the answer came in did nothing). WebKit ends a dragged link with `dragstart`/`dragend` and
  no `pointerup`.
- **Streaming blocks are APPEND-ONLY.** No event handler deletes blocks. Absorption is a
  render-time filter (`web/src/stream/render-filter.ts`), never a mutation. A missed match may
  render a block twice briefly; it must never vanish.
- Frontend accumulation semantics live in ONE place: `web/src/stream/stream-reducer.ts` (pure
  functions). The server buffer (`src/web/session-stream-buffer.ts`) is its only twin — keep
  them semantically aligned when touching either.
- **ONE compaction is ONE row** (`src/core/stream/compaction-notice.ts`, shared by the reducer,
  the server buffer and the history parser). `status: compacting` is a 30s transport keep-alive
  the CLI re-emits for a compaction that runs minutes, so its repeats collapse into the
  placeholder already on screen and the boundary REPLACES that placeholder in place. This is the
  one sanctioned exception to append-only: it swaps a system PLACEHOLDER for its own outcome at
  the same index, so no model output is touched and array indices (the render identities) do not
  shift. Never extend it to text/thinking/tool blocks.
- **Send waits for the dictation** (`hooks/useSendAfterDictation.ts`). Every composer with a mic
  (MicButton, BoxMic, MicField, EditorMic, AnswerBox) routes each press that submits its words
  (button, Enter, Save) through `useSendAfterDictation([micRef], sendNow)`: a press while the mic
  records or transcribes stops it, waits for the final words, then sends once; a second press or
  Esc cancels, an error sends nothing. Spread `dictationWaitProps(gate)` on the button and keep it
  pressable while `gate.micBusy || gate.waiting`. `tests/web/send-waits-for-dictation-ratchet.test.ts`
  fails on a new mic whose send skips it.
- **A press that opens a microphone or a camera draws first** (`utils/capture-open.ts`). The Mac
  app's WKWebView draws no frame while it opens the device (2026-12-17: the mic press's first frame
  came only once `getUserMedia` had answered, past its 100 ms budget), so
  set the "starting" look, then call `openCapture(constraints, wanted)`: it asks the browser once
  that look is drawn (a frame, then a task: the click budget's own "drawn"), however late that
  frame comes, from a frame callback so the press's user gesture is still with it, and never when
  `wanted()` says the press was taken back. Its one limit is 800 ms after the press (inside the
  second WebKit keeps the gesture for): then it asks, drawn or not. Nothing else
  in `web/src` calls `getUserMedia`; a store plugin, which cannot import it, waits the same way in
  its one listed file. A new opener is a plain `openCapture(...)` call with both arguments, and
  gets its own taken-back case (`tests/web/capture-open.test.ts`,
  `tests/web/capture-press-taken-back.test.ts`; `tests/e2e/browser/mic-press-first-frame*.spec.ts`).
- **The page's selection is cleared through `releasePageSelection()`** (`utils/selection-release.ts`),
  never by a `removeAllRanges()` of your own, nor by any other call that leaves no selection
  (`removeRange`, `empty`, `collapse(null)`). In WebKit the caret of a focused text box is part of
  the page's one selection: removing every range takes the caret out of the box, which stays
  focused and takes no more typing until it is clicked (2026-12-18: the mic did this when a take
  ended without words, and the words typed into the composer next were lost). The door leaves the
  selection alone while the focus is in a place the person types in (`isTypingPlace` in
  `utils/focus-unless-typing.ts`, the one rule for what such a place is). The press-time clear in
  `main.tsx` goes through `releaseSelectionAtPress()`: a selection in the place being typed in
  stays when the press leaves the focus there, and goes in the press's frame when the press took
  the focus away. Code that sets the selection somewhere (a caret placed in its own editor, a
  selection put back at the person's press) is listed with its reason in
  `tests/web/selection-release.test.ts`, which reads the sources and fails on a new place;
  `tests/e2e/browser/mic-typing-caret*.spec.ts` and `press-clears-selection*.spec.ts` hold it in
  the engines.
- Dictated words never split a word being typed, and never take the caret of someone typing in
  the box (`utils/dictation-landing.ts`, 2026-12-18). Four rules: the caret is placed in the task
  of the write (or the commit that shows the text); no write leaves the caret at the end of the
  box, where the engine puts it (a draft carries the selection, the final words carry it for a
  person who typed during the take); words that go in at the caret go in behind the word being
  typed there (a word: white space ends one, and in text written without spaces the words are
  `Intl.Segmenter`'s, looked for near the place only), and behind the last take's words while
  the caret is still where their landing left it, so takes stand in the order they were spoken;
  and nothing is written while an input method is composing (a draft is dropped, the final
  words and a refined final wait for the end of the composition). `noteTyped` is the one place
  that says whether the person typed. In the
  composer one state (`dictationRef`) holds what a dictation owns of the box, `followBox` is the
  ONE place it follows a change of the text (a key, or text the page puts in: never move a place
  by hand as well), and `putDictation` is the one place a dictation writes the box: text,
  selection, focus, and only then `handleChange`, so "@" and "/" read the person's caret.
  `wordsLeaveBox` is the ONE way the box's words leave it: Send, Interrupt & send and Save for
  later each ask it first, so the words that wait go with the message. While an input method
  composes and words wait, the leaving waits for its end and goes then through its gate, unless
  a press waits at a gate by then (ask `isWaiting()`, not the drawn `waiting`); it waits once,
  asked again it goes at once. With no words waiting it goes as before (a new way out asks it
  too). A composition is over at its `compositionend` and also when a key or an input event
  says none composes, when the box loses the focus (not when the whole window does), and when
  the box is replaced: one end that is never heard must not hold the words for good. The
  composer and every plain box follow all four rules; the notes editor (`useEditorDictation`)
  and the session note still land words at the caret whoever is typing.
  `tests/web/dictation-landing.test.ts` holds the tables, runs the same functions over seeded
  sequences (clicks, text the page puts in, compositions, messages sent;
  `tests/web/helpers/dictation-run.ts`), and lists who is handed dictated words, who assigns
  `dictationRef`, who writes the box by script and which ways the words leave it: a new one
  fails it until it is listed. `tests/web/composer-dictation.test.ts` runs the composer's own
  lines in the real ChatInput, and `tests/e2e/browser/dictation-typing*.spec.ts` hold the
  composer in the engines.
- A plain box (`BoxMic`, `MicField`, `MicInput`, the quick bar) takes dictation through
  `useBoxDictation`, which holds the composer's state and calls the composer's functions
  (2026-12-19; before, a live draft threw the caret to the end of the box and words landed
  under an input method). Its own lines:
  - It writes the box itself, as the composer does (`put`, the one place): the text, the
    selection and the focus in the task the words land in, and only then the text to the
    owner. When the owner's commit was the first to show the words, a key typed before it went
    into the old text, the owner stored that, and the words were gone. In the app that key is
    one in the middle of a typing burst: at the key that begins a burst the typing watch
    (`utils/typing-now.ts`) tells its readers, and React draws what waits together with that,
    before the letter goes in. A test of this types one key before the words and the next one
    right after them. A box React wrote twice (its owner drew the text from before the words in
    between) gets its caret back in the commit that shows them; a box that has no selection
    (`type="email"`) is given none.
  - `follow` is the ONE place its places follow the text. "During a take" is the recorder's own
    answer, handed in as `takeRuns` (a take begun by Retry is one; a press that never recorded
    is none), as the composer asks `micControlRef.current.busy()`.
  - It listens on the box itself for an input method (the same five ways a composition is
    over; a box that becomes another element is the fifth), and words that wait land in a
    task after its end. A hook that goes hands the words that still wait to the owner's text.
  - A box's words leave through its send gate, so whoever sends them waits for the words that
    wait: `BoxMic`'s handle is `busy` while they do and its `finish` resolves once they are in
    (a take begun meanwhile is waited for too), and the quick bar's take awaits `landed()`
    before it reads the box. The bar's own sends (Enter with no take running, the key during
    the count, the count's own end) go through a gate of their own over the hook's `wordsWait`
    and `landed` (`useQuickTake`'s `sendGate`, handed to the bar as `sendNow`), never straight
    to the bar's send, which reads the text the bar last drew. The gate pressed a second time
    lets them go (`wordsGoNow`): a leaving waits only once, so a composition's end that is
    never heard cannot hold a message. Pressed a second time while a take still records or is
    transcribed, it cancels, as ever.
  - Words handed to the owner are on their way until the owner's commit shows them: the handle
    stays `busy`, and `finish` and `landed()` resolve in that commit. The owner's send reads
    the text it last drew, and one pressed between a landing and that commit went without the
    words, which the box emptied after the send then dropped (2026-12-20: the press on a send
    ends a composition, the words that waited land in the next task, the click comes before
    React draws). "Shown" is the hook's own draw, asked for with every write right behind the
    owner's setter and read in a layout effect: not a timer and not a read of the box, so an
    owner that keeps its text as it was, or cuts what it is handed, cannot hold a send. The
    gate's second press does not ask a mic whose words went just now whether it is busy.
  - A box that holds another text for a while is handed to the hook as no box meanwhile
    (`boxRef.current` null: the quick bar in a search, `useQuickTake`'s `messageBox`; a
    `MicInput` the person left): it is not read, written, focused or given a caret, and the
    words go to the end of the text. The owner has to say so: reading the box cannot tell two
    equal texts apart (an empty query, an empty message), and the message's words were written
    into the query. A box handed over that shows another text is left alone too.
  - The hook needs `setText` to hold the words when it returns (React state, or a store that
    tells its listeners in the call): one that stores them later lets React put the old text
    back in the box. `tests/web/box-dictation-guard.test.ts` reads that for every box, through
    shared boxes (`AnswerBox`, `SearchField`) to every place that uses them
    (`tests/web/box-setter-scan.ts`), with who writes dictated words without the rules and who
    calls the hook.
  `tests/web/box-dictation-typing.test.ts` runs the rules and these lines in the hook,
  `tests/web/box-dictation-caret.test.ts` its caret, `tests/web/box-dictation-run.test.ts` the
  seeded sequences and the sends that wait over the real `BoxMic` and send gate,
  `tests/web/quickbar-take-dictation.test.ts` the quick bar's take and its Enter over the hook,
  `tests/web/mic-input-submit-waits.test.ts` the Enter and the blur that wait, and
  `tests/e2e/browser/box-dictation-typing*.spec.ts` hold three of these boxes in the engines
  (a one-line box with a send, a textarea, the quick bar).
- Optimistic bubble dedup is two-tier (`optimistic-dedup.ts`): non-committed messages only dedup
  against history since the turn watermark; committed against all. Id-first
  (`walnutMessageId`), then count-based multiset text matching.
- Home's session columns keep their order in the document and stand on screen by their flex
  `order` (`pages/sessionColumns.ts` `columnDomOrder`, MainPage): a change of sides (a click on an
  open task, a pin, an address) moves no element. Never list them in screen order: React moves a
  keyed child by taking it out of the document, which puts every scroll box in it back at its top
  with nothing unmounted. Code and specs that need the columns left to right read the strip's
  state or sort by `getBoundingClientRect().left`, never the document's order
  (`tests/web/session-column-dom-order.test.ts`, `tests/e2e/browser/thread-place-kept-swap.spec.ts`).
- Sessions render in TWO home surfaces: the session columns (`SessionPanel.tsx`) and the chat
  slot. The dedicated `/sessions` page was removed; `/sessions?id=…` deep links reroute to the
  home columns (`SessionsRedirect` in `App.tsx` + `utils/open-session.ts`). The chat spot is
  `AskWalnutSlot`, which hosts an embedded `SessionPanel` for the selected ask, and a
  `DraftSessionPanel` in its New state. The embedded panel keeps every window control a column
  has (×, fullscreen; the kebab's Open in new tab and Locate; its × hides the slot), minus lock. The slot's only
  addition is the ≡ button leading the header's TITLE row (both panels take it as
  `headerLeading`; the title row because it ellipsizes, whereas the chips row wraps and pushed
  the time-ago to a second line in a narrow slot); it opens `AskWalnutDrawer`, an in-slot
  overlay (never a portal: the slot clips itself) with a search box, the asks and `New chat`.
  The drawer's title is the agent switcher (an inline accordion, not a portal): one list of
  asks PER console agent (`selectAgentTasks` / `isAskOf`: `walnut_agent` + the task's
  `agent_id` stamp, no stamp = Walnut, OR the agent's `Ask <name>` project). Membership, order,
  title and dot state are ONE module, `@open-walnut/ask-list` (src/core/sessions/ask-list.ts),
  which `GET /api/v1/asks` also serves the phone from: newest `last_session_update` first (never
  `updated_at`, which edits move), the row prints the stamp it sorts by, and rows hold their
  places while the drawer is open (`holdOrder`; a newcomer joins at the end). A held row
  prints the stamp it had in the snapshot and a newcomer reads "New" (`printedStamp`), so a
  continued ask never reads "just now" under "5mo ago"; the next open shows real times in the
  true order. The places are the ones the user SAW: `nextHeldOrder` takes an agent's snapshot
  only once the task list has loaded and has rows (a drawer opened before the board arrived
  used to hold an empty list, so every row followed the live order), keeps ONE per agent until
  the drawer closes (Walnut, Mentor, Walnut shows Walnut's first list again), and until then the
  list reads "Loading your asks…", never "no sessions yet". The slot's draft
  carries `draft.agent` so `DraftSessionPanel` names it ("Ask Mentor", the agent's description
  in place of the Walnut seeds), and the launch payload carries `agentId`. The search input's
  own chrome is flattened in BOTH rest and `:focus` (globals' `input:focus` ring outranks a bare
  class and painted a second frame inside the wrapper).
  Never put `contain: paint` on the slot's session wrapper: it makes the wrapper the containing
  block for the panel's `position: fixed` fullscreen overlay, which then "expands" inside the
  slot. So scope every Playwright locator for `.session-panel`
  or `.draft-session-panel` on `/` to `.main-page-session-column` (`REAL_PANEL` / `DRAFT_PANEL`
  in `tests/e2e/browser/draft-helpers.ts`), or pin it by `data-session-id`: the slot's panel
  sits earlier in the DOM, so an unscoped `.first()` grabs it instead of the column under test.
- **Completing a task from its column's header closes the column, with an Undo**
  (`pages/useColumnCompleteClose.ts`). The ring and the kebab's status menu are the only triggers
  (`TaskQuickActions` `onCompleted` -> `SessionPanel` `onTaskCompleted` -> the hook): completing
  from the board, or an agent finishing its task, closes nothing, because the person may be reading
  that column. 400ms after the click (the tick is read, and a server that refused has rolled the
  phase back by then) the ordinary `handleCloseSession` runs, so the close is the same fade the ×
  gives (the sessions area's own removal, the neighbours take the width) and an Undo toast (the
  app's undo stack, 5s, also on mod+z: next item) says "Task completed" + the task title + Undo, then
  the caret goes on to the next task that needs the person (`advance-after-complete.ts`; Settings >
  Tasks turns it off): its column when it is already open, else its row in the list. A completion
  NEVER opens a column, in the closed one's place or anywhere (2026-11-24, the user: "it shoud be
  gone"; the advance's deps hold no way to open one). With nothing to go on to, the caret goes to the column that
  takes the closed one's place, never back to the row that opened it. There is deliberately NO custom close animation:
  a clip-path roll-up into the header strip shipped first (2026-10-04) and the person asked for the
  ordinary fade back. A locked column closes too (2026-10-05 user call: completing it from its own
  header means done with it), and its Undo brings it back locked, in its place among the pins (the
  slot and index are read when it closes, so a pin or unpin during the tick is what comes back). A
  task that is no longer COMPLETE (refused, or the ring clicked again) cancels the close. A refusal that lands AFTER the close (a failed write is retried with backoff before the
  list is re-read) is still answered: for the toast's life the hook watches the task, and a phase
  that is no longer COMPLETE gives the column back and dismisses the toast. A completion through
  the REST fallback (task not in the store) is reported only after the write succeeded. Undo sets
  the phase back to the one it left and puts the column back at its index (`restoreSessionColumn`);
  with no room left under the panel count it goes through the ordinary open (`openSessionOrToast`),
  so the lock grant and the panel count follow like any open, and a pinned one is pinned again on
  arrival. Undo restores the PHASE only: what the
  server clears on completion (a plan/exec slot, a WAITING clock) is not brought back. The column
  node carries `data-column-id` (the session id). Ratchets:
  `tests/e2e/browser/column-complete-close.spec.ts` (holds the tick to act inside it),
  `tests/web/session-columns.test.ts`.
- **Complete, reopen, snooze, pin and delete of a task, and every calendar change
  (`calendar/calendar-item-actions.ts`), take an Undo for 5 seconds, on the toast and on mod+z; an
  Undo is redone with mod+shift+z** (`undo/undo-stack.ts`, `undo/TaskUndoContext.tsx`, `useTaskUndo()`). Every surface that
  does one of them goes through `useTaskUndo()` (or `useUndoableTaskActions()` for complete, phase and
  delete), never straight to the store, or it has no Undo (`tests/web/undo-surfaces-ratchet.test.ts`). A
  DELETE is a hard delete on the server, so it is HELD: the row is hidden (`hideTasks`) and the
  request goes out when the window ends, or when the page goes as one keepalive `POST /api/tasks/batch/delete` (WebKit cancels a page-exit DELETE, keepalive or not); an Undo shows the row
  again with nothing sent. A write the store reports refused (`setPhase` / `toggleComplete` /
  `update` resolve false) drops its Undo and toast. Undo toasts show in the one notice stack at the bottom left of the window
  (`common/corner-stack.tsx`), and only the newest shows the key. mod+z belongs to
  the task undo outside text boxes and in an EMPTY composer only (`undo/undo-key.ts`). Keys:
  `keyboard/shortcuts.ts` is the one table the handlers match and the `?` sheet lists
  (`tests/web/keyboard-shortcuts.test.ts` fails on a row with no handler). No other page-wide
  keydown may claim a chord of that table (TodoSearchBar's `/` takes no modifier, the scroll-debug
  dump is Ctrl+Alt+Shift+D): the spec presses each one in the Mac app's and a Linux browser's keys. See
  [Keyboard and undo](../../docs/reference/keyboard-and-undo.md). Ratchet:
  `tests/e2e/browser/keyboard-triage.spec.ts`.
- **A switch never rebuilds a chat's scroll box (experiment `stable_chat_scrollers`).** In the Mac app
  WebKit keeps the scrolling layer of a scroll box the reader scrolled, with its tiles, after the page
  removes the box (1.4 to 1.8 GB on 2026-12-08, freed only by quitting). With the experiment on, a host
  keys its `SessionPanel` / `SessionChatHistory` with `keptChatKey`, the panel keys its body by the
  session inside, and the elements down to `.session-history` are kept ones (`common/KeptBox.tsx`,
  `utils/kept-element.ts`): created once per panel, filled through portals, placed right after a
  `<template data-kept-anchor>`. Never move a kept element (a move tears its box down like a removal),
  never put a DOM wrapper between a kept element and its kept parent, and a selector that names a
  kept element's neighbour must allow the anchor between them. A Home open that puts the new session
  where the closed one was reuses that column (`recycleClosedColumn`). Ratchets:
  `tests/web/kept-chat-key-ratchet.test.ts`, `tests/web/kept-element.test.ts`,
  `tests/e2e/browser/stable-chat-scrollers.spec.ts`.
- **The session header's tool row never moves when the session record lands, and a session with no
  task shows no task controls.** The record arrives 60 to 130 ms after the row is painted (seconds on
  a slow box), and a chip that appears then in front of others pushes them under a click already on
  its way: on 2026-10-11 Fork, which rendered nothing until the record named the task, shifted Changed
  onto Files' spot and a click aimed at Files opened Changed. The row is also precious (a control that
  can never act sends a live one into "..." in a narrow column), so the controls that need the
  session's task (Fork, Board, Locate) are decided on the first frame from what the page already knows
  (`headerTaskPresence`, `components/sessions/header-record-gate.ts`): the session-status store entry,
  seeded by every list that names the session (task list slots, finder and recent lists, status
  hydration, status events). Known to have a task: drawn in place, disabled with their reason as the
  title (`recordGateReason`) until the record lands. Known to have none: not drawn at all. Not known
  yet (a reload restoring the column, a deep link, the first chat reference to it on a page): drawn
  and waiting; if the record then says there is no task, their places stay for the rest of that
  panel's life as invisible, inert spacers (`taskControlSlot`: same element and width, no pointer, out
  of the tab order and the accessibility tree, and the "..." chip neither lists nor counts them),
  because removing them moved Files left and put Terminal under a click aimed at Files. A task deleted
  while its panel is open turns them into spacers the same way. That is the price of a still row, and
  a restored column pays it after every reload (the Mac app's own reload after a deploy included):
  the page knows nothing of its session again, so the spacers come back each time, and from 320 to
  380 px Terminal then sits in "..." where a column known to have no task still shows it. The
  panel's memory of what it drew is per session (`useTaskControlSlot`): a panel replaced under the
  full id of a prefix hands it to its successor, which reads it on its first frame only, and a hand-over
  nobody took dies with the panel that made it (on 2026-10-11 a hand-over read on every render leaked
  into a column already showing the full id when the host folded the prefix column into it, and moved
  its row under a click). Once the record is here it decides, through the same resolved record the
  rest of the panel reads: the store's newer status revision wins over an older record. That holds only because every change of a session's task moves its status
  revision and is announced as a status change: task delete and duplicate merge rewrote the link
  without either until 2026-10-11 (`unlinkSessionsFromTasks`, `relinkSessionsToTask` in
  `src/core/session-tracker.ts`, which go in time slices so a bulk delete of any size never holds the
  event loop long, read the links again until none is left on the old task, and clear a merge's
  links instead once its survivor is deleted between slices), and a page that held the old snapshot
  refused the record's "no task" as an equal-revision conflict, keeping the deleted task's controls
  live. The events of a socket
  outage are never sent again; every open panel fetches its record once more when the socket comes
  back (`_ws:reconnected` in `SessionPanel.tsx`), and that record's newer revision catches it up. The
  cases left that move the row, all rare: (1) a session the page last saw with no task, and does not
  show in a panel, gains one while the socket is down, and is then opened by a chat reference or a
  notification link before any list reads it again: its controls arrive with its record; (2) a panel
  that knew from its first frame that its session has no task stays open while the session gains one
  (a lane session promoted to a task): the three arrive, Fork in front of Changed. Not the header's
  own: a prefix deep link's column enters with the columns' scale-in, which moves the whole panel for
  about 350 ms while its row stays as it is. Fork stays drawn, disabled with its reason, where the
  engine cannot fork (pinned by `codex-parity-discovery.spec.ts`) or the session has no folder. A chip only some sessions have
  (Plan) sits after the ones every session has and is the first host chip to fold into "..."
  (`TOOL_ITEMS` priority), so arriving late in a narrow column it joins the menu instead of pushing a
  chip out from under a click. A host prop (no fork draft surface, an inset panel) may remove a chip,
  because it is known on the first frame; so may the host's own capability for Terminal (the cloud
  companion offers none), which is the last of the chips every session has. Ratchets:
  `tests/e2e/browser/session-header-chips-hold-place.spec.ts` (holds the record GET, both engines,
  with and without a task, every route that reaches a panel unnamed, a prefix reference folding into
  an open column, checked in every frame that column is at rest, a task deleted under an open panel,
  during a socket outage too), `tests/web/session-header-record-gate.test.ts`,
  `tests/web/session-task-control-slot.test.ts`, `tests/web/session-panel-task-copy.test.ts` (the
  panel's REST copy of a task stands only for the task its session still names),
  `tests/core/session-tracker.test.ts`, `tests/core/task-merge-edge-cases.test.ts`.
- **Pins never block an open, and the count follows the strip** (`panelBudget` in
  `pages/sessionColumns.ts`, read ONLY by `addSessionColumn`). The panel count
  (`ui.session_panels`, 1-5 or Auto) is the budget, except when the locked columns alone fill it:
  then an open gets the pins plus ONE free slot (never past `MAX_PANELS`), so a pill click with
  every panel locked opens a column instead of the old "All session panels are locked" toast (now
  only at 5 pins). The moment an open uses that grant, `openSessionOrToast` (MainPage) WRITES the
  new width into the setting (`setMode`, Auto becomes the number): a strip of 3 under a picker
  still saying "2" was "very confusing" (2026-10-02), so every picker shows what is on screen and
  the strip is back to "size = setting". Nothing else reads the grant: the trim effect, the triage
  open and `fitRestoredColumns` fit the bare count (pins are never cut; a free column saved over
  the count goes), so the only wider-than-count strip is the one an unlock leaves (unlocking closes
  nothing). An open evicts AT MOST ONE column, in `addSessionColumn` and in the trim effect's
  placeholder falling edge (a Start from a draft), so that strip never loses two panels on one
  click; a capacity change (count, resize) trims all the way. Spec:
  `tests/e2e/browser/session-panel-lock-grant.spec.ts`.
  **Shrinking back is the user's own move, never a heuristic** (decided 2026-10-01 against an
  idle/"finished" auto-fold; 2026-10-02: "if it already adjusted then keep it 3, the customer can
  reduce it themselves"): close a column, or pick a lower count. What the strip owes them is
  finding that count: the grow moment raises a `hint` toast, two short lines ("Panels
  auto-increased from 3 to 4" / "All 3 were pinned, so the new session needed its own"; kind
  `hint` in `contexts/notifications/types.ts`, ephemeral, 8s) whose "See your setting" button
  opens the picker the user ALREADY HAS beside the strip, the task panel's Display menu
  (the sliders button next to New task), on its Session columns row, pulsing
  (`revealViewOption('session-panels')` in `components/tasks/view-dropdown-reveal.ts`: a window
  event the home `DisplayButton` answers (`DisplayMenu.tsx`, row class `dm-row-flash`); it shows
  a hidden task panel first and waits for the trigger to hold still, `whenSettled`, before
  placing the menu, because the panel slides open over 250ms). It does NOT send the user to
  Settings (2026-10-02: "that's ridiculous, it's too far away"); `/settings#session-panels` still
  works as a typed deep link (`ROW_TARGETS`
  in `components/settings/settings-routing.ts`, pulses the row with
  `settings-anchor-flash-strong`). The Panels 1-5/Auto row is also the FIRST row of the session
  kebab (`leadingSection` of `TaskQuickActions`, above Task detail), not a line between the view
  toggles.
- **The home task panel has ONE filter concept and ONE toolbar button** (2026-10-02, the new-user
  redesign: "what is pinned, focus, satellite? filter is filter"; "so ugly, process is super long,
  better a small search thing"; 2026-10-03: "no need for two buttons, one button: Display, with the
  filter inside it; filter, sort and group are strongly related; the view does not have to show in
  full, two clicks is fine; Show tab bar and Session columns must show"). **Display** (sliders, the
  active-filter count as a badge, `components/tasks/DisplayMenu.tsx` for the button, `FilterMenu.tsx`
  `PanelMenu` for the menu) is a SMALL two-page menu, 320px, one search box on top. Page one, top to
  bottom: `Filter` (`FilterHome.tsx`: one row per property with its value at the right, Status,
  Project, Date; Source, Priority, Blocked, Tags, Sprint, Time window folded behind `More filters`
  unless set, Source included because "source is not important"; Date has four values, Available
  now, Any date, Overdue, Starting within 7 days, the old `No dates` is gone; `Clear` in the title
  while something is set), then the display rows
  (`DisplaySections.tsx`): Sort and Group, then View (one row, the current view's name at the right),
  Show tab bar, Session columns, and last Collapse all in the views with project groups. Sort and
  Group are the same two rows in EVERY view and act on the lists the view draws (`list-order.ts`):
  each tier keeps its own sort (`walnut-todo-tier-sorts`, Manual = pin order) and its Group is the old
  tier view mode (By project / Flat), Recent sorts by Priority, Created or Updated and groups by
  project or not, the Projects list keeps `sortBy`/`groupBy` (All and Projects act on it; a tier in
  All is sorted and grouped from its heading menu, the same Organize / Sort by groups the Projects
  heading has, and the Pinned heading menu sets every tier at once; every tier holding pins draws
  its heading, a new user's board included, 2026-11-12); Pinned reads every tier it draws (no segment pressed
  when they differ, with a note) and a pick writes them all. A sorted tier draws no
  separator lines, and a drop that reorders inside it switches it to Manual (its drawn order becomes
  the pin order), while any other sorted tier keeps its pin order through the write (`keepPinOrder`).
  A property row opens page two (`FilterValuesPage.tsx`), that property's values as a
  checklist (`FilterValueList.tsx`, shared with the chip menus: a plain click TOGGLES a multi-select
  row, a single-select pick closes the menu). Every list names its default with a muted `Default`:
  Status starts with an Open row (To Do, In Progress, Need Action indented under it, a dash while
  part of it is on), Date tags Available now, the rest start with an `Any …` row that clears the
  property (left out of chip menus, which have Remove filter); the View row opens the view list (`DisplayViewsPage`,
  the bar's tabs above a hairline, the rest below, a pick closes the menu). Typing searches every
  filter value AND every view on page one (hits ranked by `RecentEntry.uses`, `filter-home-model.ts`
  `rankByUse`) and filters the rows on page two. Never bring the wall back: a first page is a
  handful of 28px rows, not every value of every property, and never a `Most used` block (it was
  the first thing dropped). What the filter sets shows as chips in the filter row right above the
  list, under the toolbar, the tier heading and the tab bar (`FilterBar.tsx`, one chip per
  dimension; the count and `Clear` in the row's tail at the top right), the one place that says "a
  filter is on". Opening the menu adds nothing to the panel: no placeholder row, and the menu hangs
  from the Display button, never from the row (2026-10-04: a two-line `No filters yet` row floated
  over the Focus heading and the tab bar). Show tab bar is a switch: the menu stays open both ways.
  There is ONE Status (To Do, In Progress, Need
  Action, Waiting, Complete; the default is the three open ones), never a Status AND a Phase. Tier
  names never sit at the first level. Open state is the filter controller's (`useHomeFilters.ts`
  `menuOpen`, `buttonRef`): the F shortcut, the board's "Filter to this project", the row's view
  item and the strip's "Adjust panels" hint all open the same menu. State lives in
  `useHomeFilters.ts` (`FilterState`, persisted under `walnut-todo-filters`, chips derived by
  `filter-bar-dims.ts`, the list predicate in `filter-predicate.ts`); `/tasks` keeps `ViewDropdown`
  for now with the same one-Status section. Every popover and flyout here is placed by
  `useMenuPlacement` and closed through `hooks/useOverlayLayer.ts` (one outside-press/Escape layer per
  open overlay, child portals exempt). Specs: `tests/e2e/browser/filter-bar*.spec.ts`,
  `display-menu.spec.ts`, `todo-search-and-filters.spec.ts`; helpers in `filter-bar-helpers.ts`.
- **One browser, one task store.** `TasksContext` (`useTasks`) is the only in-browser truth for
  a task row. A surface that shows a task reads it from there (`useStoreTask(id)`) and writes
  through the store's optimistic mutators (`update` / `setPhase` / `moveTask`), so the board
  row, the session header and the detail pane change in the SAME frame; the REST round-trip
  and its WS echo only confirm. Never call `updateTask` from `@/api/tasks` directly and rely on
  the `task:updated` echo to update the other surfaces: on a stalled server (a PATCH measured
  7.2s on 2026-09-02) the header showed the new title while the board kept the old one for
  seconds. A private `fetchTask` copy is allowed only as the fallback for a row the list does
  not carry or a surface outside the provider (`useTasksContextSafe()` returns null in pop-outs).
  Ratchets: `tests/e2e/browser/task-store-same-browser-instant.spec.ts` holds the PATCH at the
  network layer and requires both directions to propagate before the server answers;
  `task-store-detail-popup-instant.spec.ts` (Home's task details popup) and
  `task-store-toast-undo-instant.spec.ts` (toast Undo through `deleteTask`) do the same.
- **A field the server derives is predicted, never waited for.** `task.user_status` (the dot,
  the status pill, every Needs you count, an Org node's thread number) is written only by the
  server (`src/core/user-status-sync.ts`), so an optimistic write of a phase or a thread left
  every badge on the old value until the server's pass (2026-11-19: a thread acted on in the Org
  page kept its node's red dot 20 to 35 s). A hand's change now lays a prediction over the row
  (`hooks/status-prediction.ts`, `predictStatus` / `predictPhase` in `useTasks.ts`; a start date
  cleared or moved by `update` predicts the woken status, `predictedForStart`): the server's first
  different status replaces it, a refused write undoes it, and no answer in 10 s reads the row
  again. A change that takes longer to reach the derive passes `keepMs` and `holds` (an Org answer
  on its way to its session: Working for 60 s over a server row still reading Needs you without a
  new ask, `org-answered.ts answerPending`), never a second copy of the status laid on by a page.
  A surface that writes a task's phase itself (the Board's cards) calls the store's `setPhase` /
  `complete` with `onError` to word the refusal itself. A node's threads are one module store per node (`components/org/useOrgThreads.ts`)
  read by the Org page and the session panel. The server derives a hand's change on its fast
  lane (25 ms, not the 1.5 s debounce), so other windows and the phone follow inside a second.
  Ratchets: `tests/e2e/browser/org-thread-dot-same-browser-instant.spec.ts`,
  `snooze-status-same-browser-instant.spec.ts`, `board-kanban-store-instant.spec.ts`,
  `org-answer-held-no-flicker.spec.ts`, `tests/web/status-prediction.test.ts`,
  `tests/core/user-status-fast-lane.test.ts`, and `tests/web/shared-entity-write-guard.test.ts`
  (a new file that calls a task, thread or letter write API directly, past the stores, fails it
  until it goes through the store or is listed with its reason; a new file that reads a task with
  `fetchTask` / `fetchTasksBulk` / `fetchTasksByIds` outside the store fails until it is listed
  with why its copy is never drawn over the store's row).
- **The same rule holds for every shared entity, not just tasks.** The general shape: ONE
  module store per entity kind (a React context or `useSyncExternalStore` module), optimistic
  mutators that write the store BEFORE the request and roll back on rejection, and WS events
  that only confirm. A component that keeps a private `useState` copy of a shared record and
  POSTs its own write is the anti-pattern; it shows the new value on one surface while every
  other surface waits for the network. Stores that exist today, each with a network-hold
  ratchet (`*-same-browser-instant.spec.ts`): project registry (`hooks/useProjectRegistry.ts`,
  `renameProjectLocal` / `removeProjectLocal` / `patchProjectLocal`; also patches the task
  store), permission requests (`stores/permission-request-store.ts`: timeline card, rail card
  and toast are three readers of one `requestId` row; a settled request is never re-armed; the
  bell's count reads the feed with that store laid over it, `contexts/notifications/settled-asks.ts`,
  so an ask answered anywhere leaves the count on the click), the Org Brief and Threads read marks
  (`components/org/org-brief-model.ts subscribeSeen`: kept per browser, a read in one window takes
  the dot off the others through the `storage` event, `org-brief-seen-other-window.spec.ts`),
  letters (`components/inbox/letter-store.ts`: rail, session Inbox tab and reader are lenses
  over one list), calendar events / routines / agents (`stores/*-store.ts`), document
  saves (`stores/file-save-signal.ts`: a save in one editor carries its hash AND bytes to every
  other view of the same file, note or memory doc in this browser, so a clean sibling adopts
  without a refetch and an echo of your own write never reads as an external change), and the
  session recap tip (`stores/recap-tip-store.ts`: the Overall / Latest rows above the composer,
  the plan popover's composer and the Todo detail row read ONE merge of the session record with
  the live `session:recap-updated` copy, newest field wins by its `*At` stamp; a per-panel
  `setSession` patch used to lose the event when it beat the record's first fetch, and an
  in-flight fetch used to put the old recap back; dismissals live there too, keyed by the text).
- **One browser, one session-SETTINGS store.** Same rule for the session record's composer
  settings (permission mode, model, effort, reply style, ACP model): a surface never patches its
  own copy. Writes go through `applySessionSettings` / `clearSessionSettings`
  (`stores/session-status-store.ts`) and reads come back through `useResolvedSessionRecord` /
  `useSessionStatus`, so the session-column pill, the chat lane composer pill
  (`components/chat/LaneComposerControls.tsx`) and the task detail session rows change in the
  SAME frame. `setSession({ ...session, mode })` inside a panel is DEAD CODE:
  `resolveSessionRecordStatus` overwrites `mode` from the store on every read, which is why the
  pill read as a dead button until the PATCH (which also reaches the live CLI) came back. Two
  authorities, two retirement rules: `mode` also rides the authoritative status snapshot, so its
  overlay is a PENDING mark retired by the first ACCEPTED snapshot newer than the mark (an equal
  or older re-seed must NOT clobber it); model / effort / output_mode / acpModel have no snapshot,
  so the overlay is the newest value this browser knows and retires when a fetched record confirms
  the same value (a stale record cannot). Ratchets:
  `tests/e2e/browser/session-settings-store-same-browser-instant.spec.ts` (holds the PATCH and
  requires the pill AND a second surface to move inside 700ms, both directions) and
  `tests/web/session-settings-store-overlay.test.ts` (the retirement rules).
- **A boot-time registry fetch is never a single attempt.** Anything fetched once and read for
  the life of the page (folder names, the project registry, custom Focus tiers, the engine
  catalog, the plugin app catalogue) goes through `fetchWithRetry` (`utils/fetch-retry.ts`:
  timeouts, network errors, 5xx and malformed 2xx retried on a 2s/4s/8s/16s schedule, a 4xx
  never), is re-pulled on the socket coming (back) up, keeps its last good value when a refetch
  fails, and guards stale answers with a generation counter plus an AbortController that a newer
  call aborts. `api.fetchX().then(set).catch(warn)` in a mount effect is the anti-pattern: on
  2026-09-17 a hidden tab reloaded onto a new build while the server's event loop was stalled,
  the client's 6-slot connection queue rejected every request that had waited 20s (before
  `attemptRequest`, so nothing was logged), and every folder rendered as a bare icon + count
  until a manual reload while the task list, which already retried, recovered on its own. Ratchets:
  `tests/web/fetch-retry.test.ts`, `tests/web/task-groups-registry-recovery.test.ts`,
  `tests/web/project-registry-recovery.test.ts`, `tests/e2e/browser/folder-registry-recovery.spec.ts`
  (+ the `.webkit` twin: kills the first registry GETs at the network layer and requires the
  name to arrive with no reload).
- **The away console reads ONE presence state** (`api/leader-presence.ts`, a host replica's
  console while the Mac is away). Every signal (the `replica:presence` event, the
  `x-walnut-offline` / `x-walnut-answered-via` headers, the 4001/4002 closes) goes through its
  state machine, which drops a signal stamped with an older `x-walnut-presence-seq` than the last
  one applied (a new `x-walnut-presence-boot` starts the count again) and never sets away from an
  `x-walnut-offline-why: suspect` answer. Never read those headers anywhere else. A presence flip
  never unmounts a composer: a Mac session keeps its `ChatInput` with `sendBlocked` (send controls
  hidden, the box, its text, images and focus kept) under the "Your Mac is away" notice, so typed
  text survives the flip. A console with no replica headers renders exactly as before. Every
  `needs_leader` why has words in `NEEDS_LEADER_REASONS` (ratchet:
  `tests/replica/needs-leader-reasons-ratchet.test.ts`). Tests: `tests/web/leader-presence*.test.ts`,
  `tests/web/chat-input-away-draft.test.ts`.
- **One rule decides that a send was accepted: `sendSessionMessage` (`api/session-send.ts`)**
  (2026-11-11 review, F3: a send whose answer was lost while the server kept it left its words in
  the Ask card's box, so Enter sent them twice, and a red line over the answered chat). The only
  `session:send` RPC; every send names a user-line uuid, and a lost or slow answer resolves as
  accepted when the server's queued event or a queue read shows that line. A refusal the server
  proves kept later (the event, history) is accepted by `useSessionSend` (`send-acceptance.ts`),
  settles the restored draft (`settleRetriedDraft`), and the red line, tied to its send, goes.
  Guard: `tests/web/send-acceptance-guard.test.ts`.
- **The rail's Agenda and Scratchpad open beside the page on screen, never a trip home**
  (2026-11-06, the user: "any page can show this side bar, I find I sometimes need it for the org
  page"). Home keeps its own column (`HomeCompanionPanel`, right of the task panel, its own
  `open-walnut-home-*-visible` flags); every other page gets `PageSideBar` on its left edge inside
  `.main-content-row` (AppShell), the same `CompanionColumn`. What is open and the width are kept per
  page in view memory (`page-side-bar.ts`, `side-bar.view` per `sideBarPageOf`), it is a column at
  every width (a narrow window shrinks it first, the page keeps half the row; never laid over the page), and `--fullscreen-left` (written while a sheet is full screen) is the page's left edge by default: a full screen sheet covers the task panel and the side bars
  (2026-12-17, the user: "default don't show anything, but if user click one more time for the side bar icon of that, show
  it"). A click on a side bar's rail icon while a sheet shows brings that side bar out beside it, at the page's left edge
  (over Home's task panel), and another click puts it back (`full-screen-side-bars.ts`); the edge is then the right edge
  of the panes brought out (`[data-beside]`) in any column of `SIDE_BAR_COLUMNS` (`pageAreaLeft`). Once no sheet is
  full screen on screen (closed, or kept behind an away Home: `retain(onScreen)`), the next one starts covered again.
  With less than `FULLSCREEN_AREA_MIN` left beside them (a narrow window) the sheet covers them instead, and the icon
  puts back the one it could not fit (`besideFits`). A reader of that store takes the one value it draws
  (`useBesidePanes`, `useSheetCoversSideBars(open)`) and so is not drawn again by a full screen switch that changes
  nothing it shows: a listener on the full screen area runs in the click's task of every switch, and a reader it wakes
  there brings every pending default update into that task with it (2026-12-18: the review column's mount, three times
  the click budget on the heavy Home). Guard: `tests/web/full-screen-switch-quiet-readers.test.ts`. The
  window has ONE scratchpad editor (`ScratchpadHost`, one `useGlobalNotes`), moved as a DOM box into the
  slot of the column that shows it: two editors meant two savers, and a line typed on Home whose save
  was in flight was lost to the other's 409 reload. No phone: neither pane mounts there.
  Spec: `tests/e2e/browser/page-side-bar.spec.ts`.
- Use the structured logger `import { log } from '@/utils/log'` — never raw `console.log`;
  never `console.debug` (invisible to the disk forwarder). IDs full, never truncated.
- **`<suggest>` action cards render in BOTH lanes through one module**
  (`components/chat/SuggestSegments.tsx`): Personal AI chat (`ChatMessage`) and the session
  timeline (`SessionMessage` for persisted rows, `StreamingTextBlock` for live deltas). The card
  id keys a persisted click receipt, so the `scope` you pass to `splitSuggestSegments` must be a
  SERVER-side per-message id that is byte-identical live and after a reload — chat: `turnId`
  (rides every `agent:*` event AND the stored entry); session: `msgId`. Never scope on anything
  the browser stamps (`key`, `timestamp`): that orphans every receipt on the next reload.
- **A stored `Range` does NOT survive a re-render, and it does not tell you so.** Anything painting
  message text without touching the DOM (quote pins via the CSS Custom Highlight API:
  `utils/pin-highlights.ts`, `hooks/useQuotePinPaint.ts`) holds live Ranges. When React replaces
  the text node under one, the DOM spec re-points its boundaries onto the parent element, so the
  Range becomes COLLAPSED while `startContainer.isConnected` stays `true`, `CSS.highlights.size`
  still counts it, and it paints nothing and hit-tests as a miss. Judge staleness by the boundary
  SHAPE (`collapsed`, container no longer a text node), never by connectivity, and re-derive from
  the passage TEXT — one animation frame, not a debounce, or a click on the passage does nothing
  for as long as the debounce lasts.
- **Conversation threads are a VIEW over the one linear transcript, never a second data path.**
  A thread anchor (`SessionRecord.threadAnchors`, PATCH `thread_anchors`) keys a user message by
  the transcript uuid Walnut PRE-ASSIGNS on the send (`userUuid` on `session:send`; the CLI
  persists the user line under exactly that uuid, its own stream-json contract), and names the
  reply it hangs off by that row's msgId (an API `msg_…` id on real transcripts, so never gate a
  parent on the v4 shape). Everything else is derived: `utils/thread-tree.ts` is the only model
  (thread key = parent + passage). The UI calls them **questions**; the word "thread" never
  appears in visible text or an aria-label (code identifiers keep it).
  **The Stack is the only page renderer.** A question page is the SAME timeline scroll box in
  `SessionChatHistory`, filtered to one question's turns (`partThreadKey === currentKey`) and
  decorated by `ThreadStackFrame` (sliver of ancestor bars, the P4 stack header, the quote head,
  "Asked from this answer" rows). Never add a second row renderer or history/stream pipeline, and
  never remount the scroll box on a push or pop (the frame is always mounted, `display: contents`
  when off). Navigation is `useThreadStack` (path, per-page drafts, Esc through
  `usePanelKeyRouter`, `data-thread-depth` on the panel root, sessionStorage
  `thread-stack.v1:<sid>` plus the `t<n>` URL leaf); landing on a pop is `useThreadLanding`
  (restore scroll, correct once, flash the passage, `armBack: false` so a pop never arms the
  outline's Back). The pure rules live in `utils/thread-stack-state.ts` and are unit tested.
  **Every page keeps the reader's place, whichever box shows it** (2026-11-09, the user: "when
  click from main chat and then it jump to bottom while open a another pannel", "it shoudl alwys
  remmebret the location"): `components/sessions/reading-place.ts` keeps it per session and page
  (Conversation Mode's main conversation shares Main's), by content (the rows on screen and their
  height, or "at the end"), in memory and localStorage (the newest 30 sessions, so a Mac app
  restart keeps it too); `useReadingPlace`, inside
  SessionChatHistory, is its one owner: it records a box the reader moved, and the page a box
  leaves as it shows it (the stack's capture, `keep`), restores before
  paint on every mount, page change and view switch (Main moving into a Tree Mode side page, a
  slide, full screen, a reload, a place older than the loaded tail), holds it against late layout,
  and while it holds every forced load scroll and the bottom pin stand down (`landingOwnedRef`); a
  send or the arrow lets go (`release`). The stack landing defers to a kept place (`placeAt`),
  except a pop in the same box to the place it left, untouched since: that lands as a pop, the
  passage at its screen height (C4) and flashed (`adopt`).
  Ratchets: `tests/web/reading-place.test.ts`, `tests/e2e/browser/session-reading-place.spec.ts`.
  **Asking opens a page before anything is written**: a pending page (`pending:<parent>:<hash>`)
  holds the quote head and an empty composer; the first send does ONE PATCH carrying
  `thread_anchors` + `thread_meta` together, and the text the model sees is composed into the
  message itself (`composeAnchoredText` / `composeOrientedText`), never a hidden side channel.
  **Those lines are written and read by ONE module, `src/lib/composed-framing.ts`**: a question
  page's line names the question's id (`thread="6"`, the id its `question` hint and answer tag
  carry), and every reader splits them off with it: the bubble folds them under one closed
  "Sent to question 6" marker (2026-11-16, the user: "this should be hidden, collapse by
  default"), the phone gets them as an `added` item, titles and cards drop them. A lone leading
  quote stays in the bubble (a passage comment quotes the same way). Ratchet:
  `tests/web/composed-framing.test.ts` (no other file spells the line).
  The same passage asked twice goes to the existing page (one passage, one mark, one page).
  **Live blocks belong to the page of the turn that wrote them.** A queued question never claims
  the running answer, and a FINISHED turn's blocks stay on its page until the transcript absorbs
  them (`recordTurnSegments` / `blockPageKey`: a turn is matched to the oldest delivery not yet
  matched; the main conversation's key is `''`, a real owner, so "unknown" is `null`). Without
  this, three Asks sent during one answer pulled that answer onto the last question's page.
  **Every mark a question paints is also the way back to it**: a mark in an answer (CSS Custom
  Highlight, hit-tested by caret position in `utils/thread-mark-hit.ts`) pushes its page, the
  quote head and the sliver pop to the passage, and in Conversation Mode the 2px turn rule
  opens the question's card exactly like its label (`openCard(key, 'bar')`, so a file question
  opens its file with the card beside the passage; `jumpToThreadOrigin` only for a row the tree
  does not know yet). Esc in Conversation Mode never moves the composer's target (the chip's ×
  does): `useThreadStack` claims Esc and sets `data-thread-depth` in Tree Mode only, so with
  the card closed the next Esc leaves fullscreen (2026-10-03: it took three). Esc pressed inside
  the HTML preview's frame is handed on from the frame element (`FileContentView`), else the
  panel's Esc stayed dead until a click outside the page.
  **Two views, one pill, one sidebar (2026-09-29).** `SessionViewMode`: `linear` is
  **Conversation Mode**, the DEFAULT, every row in order with ONE `ThreadTurnLabel` (number,
  title, status word) above each question turn's user row and a grey rule down the turn
  (`.session-msg--threaded`); `stack` is **Tree Mode**, the question pages. The header's only
  question control is `ThreadModePill`, which names the view a click switches TO (icon only under
  560px). The `N open` count pill, the root `More` menu and the linear banner are gone: counts and
  the list live in the sidebar (`ThreadMap`), the drawer opens from the map's list button or
  Cmd+Shift+E. View key `walnut:session-view.v2:<sid>`, fallback `walnut:session-view.default`
  (specs set it to `stack`); the pre-v2 key is never read. In Conversation Mode the stack path is
  the composer's TARGET, not a filter (`useThreadStack.active` is mode-independent, `enabled` is
  stack view only): a map row or a turn label picks the question the next message replies in.
  **Questions are told apart by NUMBER and status word, never by colour.** `SessionThreadMeta.seq`
  is given once at Ask (`nextQuestionSeq`; the server keeps it write-once and the AI writer may
  not set it), questions from before the field are numbered by transcript order, skipping every
  stored seq (`utils/question-tag.ts` `questionNumbers`: two questions with one number send one
  banner, and the model's tag then files the answer under the other). Status words: Waiting /
  Answering… / New / Answered / To check / Archived / No answer / Draft (`ThreadStatusWord`); a
  streaming answer already counts as present, and a reply of the `[Qn]` tag and tool calls is NO
  answer (`deriveThreadStats` ends that turn `silent`, the card writes `No answer` under it). The
  resolved state is called Archived everywhere a person reads it (`Archive`, `Unarchive`, `N
  archived`; 2026-10-08, the user: "let's not have it done, just archived"); code keeps `done` /
  `resolved`. The user's words on the hue-per-question design: "I don't know which one is which".
  **A question sent mid-turn is known by the uuid it was SENT under.** The CLI writes no user
  line for it, only a `queued_command` attachment whose `source_uuid` is Walnut's pre-assigned
  uuid; the parser's row is a synthetic `queue-<ts>` one and carries that uuid as `sourceUuid`
  (`src/core/session-history.ts`). The tree heads the question with it (`threadIdOf`; the node's
  `headRowId` is the row's own id, for DOM and index lookups, and `byRow` answers both). Without it
  the question lost its anchor, number and title, took question 1's number, and its follow-up was
  filed there (2026-10-08). A reply tag that only echoes the row's OWN banner never overrides the
  row's own anchor (`bannerSeqOf` in `withTagAnchors`): the banner is what Walnut numbered, so when
  they disagree the number was wrong.
  **Strict questions: the answer is the text inside its tag, nothing else** (2026-11-03, the user:
  "we must make it strict ... the thread-id and thread name in a html tag format ... otherwise we
  keep getting this no answered"; a question taken mid-turn, then a compaction, was answered with
  no `[Q6]`, filed in the main chat, and its card read Answered over No answer). Every send filed
  under a question (the Ask, a follow-up from its page or card, Retry) carries
  `hints: questionHint(<thread id>)` (`tests/web/question-send-hint-guard.test.ts`); the thread id
  is a path fixed at Ask and stored as `SessionThreadMeta.thread` beside `seq` (`6` on the main
  conversation, `6.1` asked inside question 6, `6.1.1` below that: `nextQuestionPath`; a question
  from before ids reads as its `seq`). The server's hint names the question
  `<walnut-ask thread="6.1" name="...">` and asks for `<walnut-ask-answer thread="6.1" name="...">`
  ... `</walnut-ask-answer>` (`src/core/sessions/ask-thread.ts`), and a row whose hint text asks for
  that tag is STRICT (`utils/ask-answer.ts` `strictAskOf`). Its answer is exactly the text inside
  spans whose id AND name match the hint of any ask row of that thread (head or follow-up: a follow-up's hint may carry another name; compared with case, spacing and a
  trailing ellipsis folded), wherever they sit after it: the same turn, a turn it was taken into, a
  later turn, after a compaction, or one message answering several. `fileStrictAnswers` (called by
  `splitTaggedReplies`) cuts each span into its own row and gives rows whose place does not say
  their owner an explicit `ownerId` (the question's newest ask; '' = the main conversation for a
  strict question's own untagged words); `buildThreadTree`, `deriveThreadStats`, `cardTurnsOf`,
  `reviewTurnIndex` and `withTagAnchors` all honor it (the readers guard fails on one that files by
  place alone). Live: `pageKeyOfBlock` gives a strict question a text block that opens with its
  tag, or whose matching spans hold at least as many of its words as the text outside them (a short
  preamble, then the answer: `liveAskKeyOf`); any other block it would own by place reads in the
  main chat. A strict question's `[Qn]` text is never its answer, and its number is never offered to
  the old tag (`headsBySeq`, `withTagAnchors`). With no span it reads waiting (live state `queued`,
  `ThreadDerived.awaiting`, card body "Waiting for its answer…"), only a strict question does (an
  old one with no reply reads No answer), and a turn that ends in an API error fails it (Retry) like
  an old one; no question without an answer reads Answered. A tag quoted in code (a fence, or inline
  backticks on one line: `codeSpans`) is text: it files nothing and shows as written. Tag lines are
  never shown (`stripQuestionTag` strips them too). Every badge, map row, review card, turn label and
  the composer pill shows `questionLabels` (the thread id, else the number of a question from before
  ids), never `questionNumbers`, which only the old tag reads (`tests/web/question-label-guard.test.ts`);
  two questions asked before their meta is read back get distinct ids (`withIssued`). An index into
  the transcript rows follows its row into the split rows by id (`splitIndexOf`, the fork boundary).
  Ratchets: `tests/web/ask-answer.test.ts`, `tests/web/strict-ask-filing.test.ts`,
  `tests/e2e/browser/session-ask-strict-tag.spec.ts`. The `[Qn]` rule below holds for old rows.
  **The reply tag files the answer (old rows).** A question's send (and every follow-up) asked for the
  `question` message hint (`hints: questionHint(n)`; the server writes it ahead of the words as a
  `Walnut (question <n>)` block, `src/core/hints/`) asking the model to begin with the line `[Q<n>]`;
  the bubble never shows the block (old rows' `[Question Q<n>]` banner is hidden by
  `QUESTION_BANNER_RE`), `SessionMessage` and `StreamingBlockView` strip
  the tag from the text on screen, and the tag decides where the turn belongs: `withTagAnchors`
  adds a client-side synthetic anchor for a turn whose first answer text names another question
  (or none was recorded), and `tagKeyOfBlocks` routes live blocks the same way, both ahead of the
  send-order guesses (`recordTurnSegments` / `blockPageKey`). This is the fix for "the answer
  shows while it streams and then disappears": the user row's pre-assigned uuid is lost on a
  `--resume` fallback or when two sends merge into one turn, so the anchor filed the reply under
  the wrong turn the moment history absorbed it, and a truncated half of it stayed pinned at the
  main conversation's tail. The mock CLI answers the banner with the tag (`tests/providers/
  mock-claude.mjs` `stripBanners`), so every fixture exercises this path. Ratchets:
  `tests/web/question-tag.test.ts`, `tests/e2e/browser/session-conversation-mode.spec.ts`.
  **The comment card (2026-09-30).** In Conversation Mode a question is read and asked in a card
  BESIDE its passage, like a comment in a document (`ThreadCommentCard`, pure parts in
  `utils/thread-card.ts`, placement in `hooks/useThreadCardPlace.ts`). Open is one flag in
  `SessionChatHistory` (`cardOpen`); WHICH question is the stack's target, so a sidebar row, a turn
  label, a drawer row (`requestHeadJump`), a click on the marked passage and an Ask on a selection
  all open or swap it by moving the target, Esc / an outside click / the mode pill close it, and a
  pending question promoted by its first send stays on screen. **An Ask nobody wrote leaves
  nothing (2026-10-03):** every close (`closeCard` → `stack.leavePending(cardText)`; the frame's
  outside press and the Files tab losing the file go through `requestCard(null)`) drops a pending
  page with no words, so no draft row, no dashed mark, no rail entry and no target survive; words
  typed in the card's own box (`onTextChange`, which the composer probe cannot see) or the composer
  keep it a draft that reopens with them (`initialText`; the rule is `pageLeave` in
  `utils/thread-stack-state.ts`). **Opening a question never quotes it into the composer
  (2026-10-27, the user: "not quote automatically ... unless user explicit"):** in Conversation
  Mode the stack's path is the CARD's question only; the composer has its own target,
  `threads.quotedKey` (`utils/composer-quote.ts`), set only by an explicit "Quote in chat" (the
  card's head button, the mark's right-click row `onMenu` in `useThreadMarks`, a review card) and
  let go by the chip's × (`clearQuote`, the typed words carried into the main draft) or by quoting
  a passage (`keepDraft`). The stack's navigation writes no composer draft in Conversation Mode
  (`cardOnly` in `useThreadStack`), a quoted Ask stays a draft when the stack moves off it
  (`keepPending`), and the card's box sends with `sendAnchored(..., targetKey)`. A press into the
  panel's composer closes the card like any outside press, except while the composer writes to
  that very question: then an Ask stays its target and the card's words come along
  (`COMPOSER_INSERT_EVENT`, mode `append`). **The composer names its target**
  (`ComposerThreadPill`, `threads.composerTarget`, Conversation Mode only): `Replying in [n] title`
  or `Asking about title`, the title reopening the card and × sending to the main conversation. The
  user asked to see and take back the choice the placeholder alone hid. **The card reads like the
  chat (2026-10-27):** `ThreadCardConversation` draws each question as the chat's blue bubble
  (`.session-msg-user` with `StableMarkdownBody`, inside `.thread-card-q`) and each answer as an
  assistant `SessionMessage`; no row there carries `data-message-id` (the marks find passages by
  it). While a question waits for its first words the card says so (`data-waiting`, head word
  `Waiting`), `Answering…` only once words arrive. **Fullscreen shows a review sidebar**
  (`ThreadReviewSidebar`, `useThreadReviewPane`, `hooks/useReviewSidebar.ts`, rules in
  `utils/review-sidebar.ts`): with the panel `open-walnut-fullscreen`, Conversation Mode and a
  history box at least `REVIEW_MIN_BOX` (880px) wide, one card per asked passage sits in a
  right gutter (`data-review-sidebar="open"|"collapsed"` on `.session-history`; no attribute and no
  room at all while no card is on screen, held 1.2 s so a re-derive to nothing never reflows the
  text; open, the sheet itself grows outward by the column's width, its side margins shrinking
  from a tenth of the page area down to the 12px gutter at most, so the chat keeps its width:
  `fullscreen-tab.css`, 2026-11-03, the user: "once there is this review, it can grow outward";
  a narrow window has no margin to give and the text narrows as before), level with its passage in content
  coordinates (measured from the marks' ranges at each re-derive and resize, never per frame) and
  pushed down so none overlap (`stackReviewCards`; the picked card sits at its passage). A review
  card is its head row (number, title, rounds, state) over the question's WHOLE conversation, the
  open card's own `ThreadCardConversation` (built by `conversationFor` in `SessionChatHistory`, so
  the chat-order rules hold there too), capped at `min(420px, 55vh)` with its own scroll; no card
  runs past the conversation's last row (the tail cards shrink, at least `REVIEW_BODY_MIN`, so
  "scroll to bottom" never stops in blank space) (2026-10-31, the user: "show everything normally
  ... a maximum height, but people can scroll"; the one-row card of 2026-10-29 showed nothing).
  Under the conversation every review card has the question's reply box (`ThreadReplyBox`: typed,
  dictated, pictures, Enter sends into that question through `sendToQuestion`, the timeline held as
  the open card's send holds it; its words are the question's composer draft, shared with the open
  card; Esc leaves the box, never the full screen) (2026-11-08, the user: the side comments are Ask
  here and must have an input box; guard `tests/web/ask-card-reply-box-guard.test.ts`). A
  vertical bar on the column's edge (`ThreadReviewBar`, sticky below the glass header) folds the
  column to a strip with the count and back on a click, one preference for every panel and window
  (`useReviewSidebarCollapsed`, `walnut:review-sidebar.v1`). Open, the bar is also the column's
  resize handle (2026-11-10, the user: it "can be drag"): a press moved past 4px drags the width
  (pointer captured; the sheet grows outward with it, so the bar is kept under the pointer by
  measuring), ArrowLeft/ArrowRight step 16px, a double-click resets 300px (so a single click folds
  only after 220ms); `clampReviewWidth` keeps it between 240px and what leaves 520px of text. One
  width for every session, kept with `usePageView('session', 'reviewWidth')`, drawn as
  `--review-col-w` (registered, not inherited) on each box that reads it: the fullscreen sheet
  (its `--fullscreen-review-grow`), the history (its gutter) and the cards' layer (its
  `--thread-review-w`); the bar's height `--review-visible-h` goes on the bar's slot. Written to
  the DOM during a drag, never a render per frame; never on a big box an inherited value. In a
  review card the person's words are never the blue bubble (2026-11-10, the user: "too much, put it
  inside the input bar"): `ThreadCardConversation asks="lines"` draws earlier questions as muted
  "You: ..." lines and leaves the newest to the reply box (`ThreadReplyBox asked`, a two-line clamp
  inside the composer above the text field); the open card keeps its bubbles. Its head's
  click, Enter, its passage's click or the mark menu's Open opens the question's full card OVER it
  (`placeCardOver`, `CARD_ENLARGED_WIDTH`), every round in full and scrollable, the timeline staying
  put; there ⤢ is full screen in place (`fillRef`: the card is fixed over the history box's
  visible area below the glass header), the same button or Esc exits it. **Elsewhere the card
  expands in place**: its ⤢
  keeps the card's top below its passage and grows it to the owner's `place.grown` (left, width up
  to `CARD_GROWN_WIDTH`, max height; `useThreadCardPlace` and `placeFileCard` compute it), gliding
  only while `is-sizing`; Esc brings it back to its size, × closes. A first version lifted it over
  the panel on a backdrop, which the user read as a different place, not the card made bigger.
  The card shows the question's turns
  (`cardTurnsOf`: the question without the quote block it was sent with, `questionBodyOf`, then the
  reply's FINAL text row alone with `answerOnly`: no tools, no thinking, no words between steps;
  2026-10-06, the user: "just the final message"), the optimistic row and the newest live text block
  of the turn being answered (it replaces the words that turn already persisted), and a composer that sends through `threadsApi.sendToTarget` (the same anchored
  path as the panel's composer, into the card's question). It lives in `.thread-card-layer`, a zero-height positioned box at
  the top of the scroll content, so `top` is a content coordinate and the card scrolls with its
  passage; `placeCard` puts it below the passage's last line, right edges aligned, clamped to the
  layer. Every asked passage wears ONE neutral mark (`allPassageMarks`, painted by its question's
  state, see below), never a per-question hue; an
  archived one keeps its line in grey (`thread-mark-done-neutral`; the fill differs too, for
  WebKit, which may not draw a highlight's underline) while the map folds it into `N archived`,
  the row that shows it again. **A tag files the block it opens, no further** (`tagKeyAtBlock`,
  `liveLineOwners`, `splitTaggedReplies`: a text block or reply row opening with `[Qn]` is question
  n's; the tool calls and words after it are the turn's own again), and **a question taken mid-turn
  owns nothing by position**: the turn that was running goes on with its own work, so its reply
  stays with the turn (the main conversation, or the question that started it), and the question
  reads `No answer` unless a part under its own tag came (2026-11-03, the user: the main turn's
  reply showed as the question's answer). A question asked while idle starts its own turn and owns
  it, tag or not. Every reader agrees because the live owners and the split rows are the only
  places that decide (`tests/web/question-answer-readers-guard.test.ts`). The server never holds a
  question row back from a running turn: it goes to the CLI at once and the CLI queues it (holding
  it hid the user's message for 8 minutes, 2026-10-23); a turn that took one mid-turn claims no
  question (`noteTurnUserUuid(…, undefined)`). **A question being answered scans its line**
  (`utils/thread-live-lines.ts`, `useThreadMarks`' `live` option, keys from `useAnsweringKeys`):
  its highlight turns `thread-mark-live-*` (the fill, no underline) and one element per line of
  text draws the underline instead, with the working indicator's sweeping band, until the answer
  ends. A highlight cannot animate a gradient, hence the elements. Bars come from TEXT fragments
  (a range's own rects include whole table cells and list items), live in a layer that scrolls
  with the text (`.thread-live-layer` in the timeline, `#walnut-live-lines` on the HTML preview
  frame's root element, outside the observed body) or are re-placed on every scroll (the Files
  overlay `.fv-live-lines`, clipped under the sticky toolbar), and are never clipped by the box
  their layer lives in (a line scrolled out must come back with the text, not a frame later).
  Ratchets: `tests/web/thread-live-lines.test.ts`, `tests/e2e/browser/session-thread-mark-live.spec.ts`.
  **A neutral mark paints its question's state** (2026-10-26, the user: yellow while queued,
  green while the answer streams, red when done and not read, green again once opened;
  `utils/thread-mark-state.ts`, published as `threadsApi.markStates`): waiting (sent or queued,
  no answer text yet: amber, its highlight with no underline and `.thread-wait-line` drawn in the
  same live layer, the scan's solid line and sweep in amber; 2026-11-22, the user: "some kind of
  hard line but smoothly highlight from left to right"; an Ask not sent yet has the fill
  and no line), answering (the live turn has words for it, `derived.spoke`: green with the scan),
  unread (answered after its last view, card closed: red, thick line), failed (pale red,
  dotted), read (green, thin), resolved (grey). Highlight priority rises with urgency, so where
  marks overlap waiting > answering > unread > failed > read > resolved paints on top (find
  matches sit above all of them). Viewed means the open card in Conversation Mode (the target
  alone is not looked at) or the page in Tree Mode, marked when it comes on screen, leaves it,
  gets an answer while on it, and at ask time; the times persist per session in localStorage
  (`utils/thread-viewed-store.ts`, bounded), so red survives a reload. A question never viewed
  here is not announced. Tree Mode keeps its hue paint. Ratchets:
  `tests/web/thread-mark-state.test.ts`, `tests/e2e/browser/session-ask-mark-states.spec.ts`
  (the mock CLI's `MOCK_SPEAK_AT:gate` holds a slow turn's first words until the spec opens them,
  `turnGates` in `tests/e2e/browser/gate-files.ts`). The live layer's bars are drawn once and kept
  while the marks are derived again (`leaveLayer`, `tests/web/thread-live-bars-kept.test.ts`).
  Two rules this slice fixed: `useThreadLanding` takes
  `targetOnly` and does nothing on a navigation in Conversation Mode (a target change is not a page
  change; before, every Ask and every sidebar row "landed at the top" and the whole conversation
  jumped to its first message), and the rail is thin lines (`.thread-map-tick`: root longer,
  pending dashed, current dark), no number badges and no dot ("just a few lines, like Claude").
  Ratchets: `tests/web/thread-card.test.ts`, `tests/e2e/browser/session-thread-card.spec.ts`.
  **The question map is a rail of marks by default; nothing in it opens unless clicked**
  (`ThreadMap`, top left of the timeline, in place of the outline rail once a session has a
  question). Its rows are the drawer's All view (`utils/thread-map.ts` → `flattenTree`), so the
  two never disagree. The rail's thin lines are always on screen (the 2026-09-29 report: a session
  that showed only a `2 open` pill, and "people don't know" to look for a drawer), but its list
  opens on a click (or Enter / ArrowDown), never on a hover or a focus, and the labelled panel
  (a box of 640px or more reserves a gutter for it, `data-thread-map="panel"` pads the scroll box)
  appears only after the user pressed "Keep open" (localStorage `walnut:thread-map.v1` = `open`;
  absent or `collapsed` = the rail, `useThreadMapCollapsed`). 2026-10-23, the user: the questions
  panel "shouldn't pop up unless user click". Specs about the panel get `open` seeded by
  `openThreadsSession` (`map: 'default'` leaves it unset). Three traps it encodes: pins alone are no question
  (a pins-only session keeps its outline, `mapHasContent`); a gutter change reflows every row
  and the box has no native scroll anchoring, so `useThreadMapLayout` puts the old gutter back
  for one measure and holds the first row on screen; and a row key holds a NUL, which
  `CSS.escape` turns into U+FFFD, so DOM ids are `encodeURIComponent`ed.
  An open question's row carries an × (`ThreadMapArchive.tsx`, 2026-10-15) that archives it with
  the toast's Undo and never opens it; it sits in the status word's slot on hover or focus, and is
  the row's sibling in `.thread-map-item` (a button cannot hold a button). ArrowRight on the row
  reaches it, since the map stays one tab stop. A question with open follow-ups asks first
  (`alsoDoneTitle`, as the page header and the drawer do), and while that confirm (a portal) is
  up, the map's `confirming` ref holds the rail's list open against its close-out timer and its
  outside-press closer. Archived rows, pins and the main conversation have no ×.
  Ratchets: `tests/web/thread-tree.test.ts`, `tests/web/thread-stack-state.test.ts`,
  `tests/web/thread-map.test.ts`, `tests/e2e/browser/session-threads*.spec.ts`,
  `tests/e2e/browser/session-thread-map.spec.ts`, `tests/e2e/browser/session-thread-map-archive.spec.ts`.
  **Conversation Mode folds a question to its label line in the main chat** (2026-10-15, the
  user: "it should auto collapse in the main chat if it is about a question"). The rule is
  `utils/thread-fold.ts`. Since 2026-10-23 (the user: "the response thread should be
  automatically collapsed") a question folds ALSO while it is the composer's target, has its card
  open, is live (queued, answering, failed) or was asked after the main conversation's newest own
  message (`askedAfterMain`): its card is where those turns are read, so an answer streaming in
  never grows or moves the main chat. What stays open is the question HOLDING the passage of one
  of those (a follow-up's passage sits in its parent's answer, with its card and live marks on
  it), and for a pending or draft page, which the tree does not know yet, the question its passage
  is in (`holders`: an Ask on a question's answer keeps that answer on screen). A folded question is ONE
  `ThreadTurnLabel` line per stretch of the timeline (`foldParts`, `data-thread-fold`), its
  follow-ups folded into it (`foldGroupOf`). The label's chevron (`thread-turn-fold`, only on the
  question's own label) overrides the rule until the main conversation's newest own message
  changes (an optimistic bubble counts: history catches up only after the turn), so a reply in
  the main chat folds everything back; a folded question's bubbles and live blocks not persisted
  yet fold into the same line in the tail (`tailFoldGroup` carries the last history line's
  question so the boundary shows one line); the title opens the card, the
  chevron opens the turns. A fold change keeps the first main-conversation row on screen where it
  was (anchored at render time, restored before paint, skipped while following the bottom): the
  box has no native scroll anchoring. `jumpToPlace` shows a folded question first (`revealFolded`), or a pin
  or a passage inside it had no row to land on. Specs reading a non-target question's rows in
  Conversation Mode call `unfoldQuestions` (threads-helpers.ts) first. Ratchets:
  `tests/web/thread-fold.test.ts`, `tests/e2e/browser/session-conversation-fold.spec.ts`.
  **The transcript's selection pill has both ways to ask, like the Files tab's** (2026-10-22):
  `Ask here` asks on the passage in the view the reader is in (2026-11-03, the user: "when i
  tree conversation mode, I ask here one more time it jump to main conversation ... it should
  directly go to next level since we are in treemode"; it replaced the 2026-10-23 rule that
  every Ask asked in Conversation Mode): in Tree Mode the question is a page one level below the
  page the passage is on and the reader is on it; in Conversation Mode the card opens beside the
  passage. The caret beside Ask here offers the other way for this one question ("people can
  select inline mode or tree mode for this one"): `Ask inline` from Tree Mode switches the column
  first (`keepCardOnSwitch`, so the mode change does not close the new card, and `askHold`, which
  keeps the passage's row where it was selected for `ASK_HOLD_MS` while the folds and turn labels
  settle), `Ask in Tree` from Conversation Mode switches to Tree Mode onto the new page
  (`utils/ask-mode.ts`; `tests/web/ask-mode-guard.test.ts` lists every view switch). `Quote` and `Comment` keep
  the passage for the MAIN conversation's next message, never as text in its box (2026-11-01,
  the user's sketch): a `passage_comments` entry on the session record (`useSessionComments`,
  `utils/passage-comments.ts`) that `PassageCommentMarks` paints on the words (orange
  `walnut-comment`, a chip at the passage's end, a card on press) and `PendingCommentsTray`
  lists above the composer (three rows in view, a row's click jumps there). Until it is sent its
  words are edited in its card (2026-11-06: Edit, a click on them, or the row's pencil, which jumps
  there and opens the card in its editor, at the row when the passage cannot be shown): `update`
  stamps `updatedAt` on the same whole-list PATCH. Save, Enter or a press outside (the composer's
  Send included, saved before its click) keeps the new words, Cancel or Esc the old ones. A sent one
  or one a send has claimed is never rewritten (`editComment`; `mergeKeepingClaimed` while the send
  is in flight; `mergeComments` keeps the sent copy's words), and a record read that lacks ours
  (a stale window's write) is written over once (`recordNeedsWrite`). The composer's
  accepted send carries each one (`composeForSend`: quote, its comment, in order, then
  the typed words; a doc comment shows only its file's name in the bubble, and its path, id,
  sidecar and how to answer ride the `object-context` hint, for the model only, falling back
  to the inline `composeWithComments` text when the hint's context cannot be stored); a sent comment stays as a quieter `walnut-comment-sent` mark, a sent plain
  Quote leaves none. A row with no message id yet, or a timeline with no record behind it,
  falls back to the text quote (`buildPassagePrefill`, prefill mode `stack`). On a question page, or with a question as
  Conversation Mode's composer target, `SessionPanel.quoteInChat` goes back to the main
  conversation first with `popTo` (Tree Mode) or `clearQuote(..., { keepDraft: true })`
  (Conversation Mode), so the question keeps its own draft. Only a
  timeline with a composer passes `onQuoteInChat`. Ratchet:
  `tests/e2e/browser/session-quote-in-chat.spec.ts`.
  **A document gets Google Docs style comments** (2026-11-01, the user: "I comment in it, the AI
  replies in it and resolves it, shown beside it"). `Comment` in the WYSIWYG bubble menu and in
  `SelectionAskPill` (the Files tab inside a session; not the HTML preview, not a sidecar) opens a
  draft card in `DocCommentsLayer` (`components/common/`). The comments live in a SIDECAR beside
  the doc under its whole name, `design.md.comments.md` (`utils/doc-comments.ts`: one `## c-<8 hex> · open|resolved · who ·
  when` section each, an anchor comment, the passage as a `>` quote, the thread as `- **You** /
  **AI** · <iso> · words` items; parsed leniently, unknown lines kept), so the AI replies and
  resolves with its own Edit tool; a file of that name that is not a comments file is never written over. `stores/doc-comments-store.ts` keeps it per sidecar for the page (an edit is written even after the doc closes; a read older than a write is dropped), `useDocComments` reads it conditionally (after the session's
  write tools settle, on focus, every 12 s while on show) and writes the viewer's EDITS (functions
  of the list on disk) under the file's hash lock; a 409 re-reads and replays them, so the AI's
  words written meanwhile are never lost. Each new comment or reply of the user's is also a
  `passage_comments` entry with `doc {path, host, commentId, reply}`: a row above the composer
  (a click opens the doc on that card), sent with the next message headed by its doc, id and
  sidecar plus once how to answer there (`DOC_COMMENTS_HOW`), then taken out; it paints no
  transcript mark. The layer paints `walnut-doc-comment` (the current one
  `walnut-doc-comment-current`) and puts open cards in a right column level with their words
  (a view of 700px or more takes the column's room with padding; a narrower one shows only the
  current card, under its words); the chip lists every comment with resolved and "changed"
  (words gone) ones. Every comment shows in every view on the same words (2026-11-01: a comment
  made in Preview was missing in Source): after an exact match fails, `utils/doc-comment-anchor.ts`
  compares letters and digits only, with the markup one view hides masked (link targets, images,
  tags, entities, list markers, fence lines), so `bold text` finds `**bold** text` and back. The
  source view locates through the editor's DOCUMENT (`rangeAt`, `scrollToPos` on
  `FileSourceEditorHandle`), so an undrawn passage is scrolled to, never "changed"; the HTML
  preview (same-origin frame) is painted in the frame's own `CSS.highlights` and hit-tested in its
  document. Positions are plain `top` (no transition: a measured box must be the final one). Ratchet: `tests/e2e/browser/session-doc-comments.spec.ts` (long runbook fixture).
  **A passage of a FILE in the Files tab is asked about the same way (2026-10-01).** The anchor's
  parent is `file:<absolute path>` (`FILE_PARENT_PREFIX`, `fileParentOf` / `fileOfParent` in
  `utils/thread-tree.ts`; the server takes a `file:` parent up to 1024 chars and an optional
  1-based `line`), the node hangs off root at depth 1 with `node.file = {path, line}`, and the
  send opens with ``About `path[:line]`:`` ahead of the quote (`fileAboutLineOf`;
  `questionBodyOf` drops that line too). Two entry points, both in `FileThreadLayer`
  (`components/common/FileThreadLayer.tsx`, mounted by `FileContentView` over the file view
  whenever the panel can ask): the selection pill's second action (`SelectionAskPill` with
  `onAskHere`: `Ask here` / `Quote in chat`; the WYSIWYG bubble menu has the same pair), and an
  inline `Ask` on the block under the pointer (`askableBlockOf`, `blockQuoteOf`: the whole
  paragraph, item, heading, table row or code block), placed off the block's words by `placeAskChip`
  (after its last line, else beside it, else under it; a full first line once hid its last word
  and swallowed a drag; not over the HTML preview, whose page is out of reach). The card is STILL the timeline's: the layer lends
  a host (`FileCardHost {path, el, place}` through `threadsApi.setFileCardHost`), asks with
  `threadsApi.requestCard(key | null, via)`, and `SessionChatHistory` portals its one
  `ThreadCommentCard` into that host when the open question is about the file on show, or calls
  `onFileOpen(path, line)` to open the Files tab first (a sidebar row, a turn label, the quote
  head's back arrow in Tree Mode). The host box does not scroll, so `placeFileCard`
  (`utils/file-thread.ts`) works in host coordinates and re-measures on scroll, resize and
  mutation. The card follows its passage in every state (draft, sending, answered, failed) and
  is not drawn while the passage is out of the view (`place.away`, `fileCardAway`; 2026-11-11: an
  answered card, tall, docked at the edge and floated over other lines while its passage scrolled
  away; a passage the source editor stopped drawing counts as away). The card never covers its
  passage when the box has room: under the last line when the card fits there, else over the
  first line, hung by its foot (`place.bottom`, so it grows upward; 2026-11-06: pushed up to keep
  its minimum height, it sat ON a passage near the bottom of the view). "Fits" is the card's own
  height (`need`, measured uncapped by `cardNaturalHeight`) when under `FILE_CARD_MIN_HEIGHT`: the
  layer draws a new card unseen (`data-card-measure`), measures it, then commits its place and
  shows it in one frame, and keeps that height while the card stays open on the passage, so a
  growing answer scrolls inside the card instead of moving it to the other side. The pill's
  `Ask here` asks with the quote taken at mouseup (`FileThreadLayerHandle.quoteOf`: a quote is text,
  found again in whatever DOM shows the file by the click), and an Ask that opens no card says why
  (`FileAskResult`, logged, and shown in the notice corner by `FileAskNotice`), never nothing. A file
  question is located with whitespace ignored (`locateQuote`'s `ignoreWhitespace`), and the views
  that draw a file line by line (the read-only code view, the source editor, a table diff) index
  it with its line breaks (`QuoteSkip.lines`), so a passage over several lines is quoted as the file
  has it, never with its lines joined. **The Changed tab mounts the
  same layer over the open file's diff (surface `diff`, 2026-11-06)**, on a non-scrolling
  `.session-diff-main-wrap` around the scroller: same pill (Ask here / Quote in chat), same card, same
  `file:` record. Its index is the CURRENT file's text only (`utils/diff-passage.ts`: no gutters or
  chrome, no removed lines, one copy of a split view's unchanged line), so a selection that takes a
  removed line, or joins lines across an unfold bar, gets no Ask here, only Quote in chat (titled with
  why): its passage is not in the file, so no view could show its card. A mark there paints only the
  passage's text pieces (`ThreadMark.pieces`), not the gutters between its lines. On code surfaces the card keeps
  right of the line-number gutter (`placeFileCard`'s `minLeft`). Marks on asked passages use
  the neutral style; in the HTML preview they are painted into the IFRAME's own document and
  highlight registry (its own `<style>`, its own `pointerdown` closer, since the top document's
  outside-click never sees a press inside the frame). The mock CLI answers these like a model
  (`stripInputDecorations` in `tests/providers/mock-claude.mjs`: no `> quote`, no `(Back to …)`,
  no reminder lines, and with `MOCK_CLAUDE_PLAIN_ECHO=1` from the browser fixture no spawn-flag
  suffixes), so an e2e that needs proof of WHAT was sent reads the record's anchor, not the echo.
  **The file on show has its own question rail (2026-10-02)**: `FileQuestionRail`
  (`components/common/FileQuestionRail.tsx`, rows from `fileQuestionRows` in `utils/file-thread.ts`)
  is the narrow column's rail again (same `.thread-map-mark` lines, `railMarks`, `MapRow`), one
  mark per question about THIS file plus the draft, pinned by the layer at the top-left of the
  file area just under the Preview/Source toolbar (`.fv-file-rail`, measured against
  `.fv-html-toolbar`), never inside the HTML iframe. A click on it opens "In this file" (never a hover or a focus, like the map); a row
  calls `requestCard(key, 'file-rail')`. The user asked for it after not knowing what they had
  asked in a document. Every open brings its passage on screen when it is off it: the once-per-key
  guard (`scrolledForRef`) resets when the card closes, because kept per key a reopen after the
  reader scrolled away docked the card at the bottom edge over unrelated content (a real long
  explainer page, 2026-10-03; pinned by `cache-handbook.html` in the browser fixture). Drafts kept
  with words show on the rail and the passage too (dashed). The rail pitch is `MAP_RAIL_PITCH` = 10px (was 14: two marks read as two
  unrelated dashes); `.thread-map-mark { height }` must match it.
  Ratchets: `tests/web/file-thread.test.ts`, `tests/e2e/browser/session-file-questions.spec.ts`.
- **Side question vs Ask: two features, pick by context.** A side question (`SideQuestionDrawer`,
  the btw fork) runs in an ISOLATED context: a one-off aside whose answer must not enter the main
  conversation, so the main session never sees it. Ask (select a passage, then Ask) is a
  question IN the main conversation: every follow-up goes into the one transcript the main
  session reads, and the Stack only changes what is on screen. Use a side question when you do
  not want to spend or steer the main context; use Ask to dig into a sentence of the main
  conversation. Do not merge them, and do not label either with the other's words.
- **The outline reads in transcript order, and the loaded history is a TAIL window.** A pin
  whose message is not loaded is almost always OLDER than every loaded row, so it is placed by
  its message's timestamp (`components/sessions/outline-order.ts`: half a step before the first
  loaded row stamped after it), never parked at the end (2026-09-18: a two-day-old pin sat under
  one made an hour ago). Its row is a real destination: `jumpToPlace` loads the full history
  first and finishes the jump when the row lands. Rows from another day show their date, since a
  bare clock time is what made the mis-order look impossible. Ratchets:
  `tests/web/outline-order.test.ts`, `tests/e2e/browser/session-outline-window.spec.ts`.
- **The session "/" palette lists what the CLI advertised, not what Walnut found.** Every
  `system/init` line carries `slash_commands` (already filtered by the CLI to what works in `-p`
  mode); `ClaudeCodeSession` captures it and `GET /api/sessions/:id/slash-commands` serves it,
  using the directory scan ONLY for descriptions. After a server restart the reattach tails from
  the end and the capture is gone, so the route recovers the last init from a bounded tail of the
  session's stream file through the daemon (`src/core/sessions/cli-slash-commands-recover.ts`,
  1MB then 4MB, memoised by file size) — deploys are frequent here and every live session used
  to fall back to discovery until its next turn. Pass the session id to `useSlashCommands`
  (`SessionPanel`, `NotesSessionChat`); the cwd/host discovery form is for drafts, where no CLI
  exists yet. A result that is not settled (`degraded`, or `source: 'discovery'` for a live
  session) retries by itself with backoff, and every palette open revalidates a list older than
  a minute (`onSessionCommandsPaletteOpen`), so "press Refresh to see the real list" must never
  come back (2026-09-04: the SSH scan timed out during a daemon upgrade and the palette sat at
  "Walnut + 4 built-ins" until the user found the button). Ratchet:
  `tests/e2e/browser/slash-palette-cli-source.spec.ts`.

## Files panel — editing & quoting (`components/common/FileContentView.tsx`)

- **Editable files render an EDITOR as their default view — there is NO Edit button.** Markdown on
  the Preview tab = the Notes WYSIWYG editor (`FileMarkdownEditor`, edit the rendered doc like
  /notes); the Source tab and every plain code file = CodeMirror (`FileSourceEditor`). Read-only
  views survive only where editing is impossible (truncated/binary/raw kinds, HTML's iframe
  preview, MDX preview). Editors must NOT auto-focus — they also mount in the "@" mention preview,
  where stealing focus yanks the caret out of the chat input.
- **Preview⇄Source carries the unsaved buffer.** The tabs are two representations of one file, so
  `switchTab` captures the live editor's `getValue()` into `draftRef` (+ sticky `draftDirty`) and
  the next editor seeds from the draft. Losing the buffer on a tab click was the old Edit-mode
  behavior and is a regression.
- **A file save is EXPLICIT, never auto-save.** An agent may be writing the same repo in the same
  second, so the editor holds an optimistic lock: the read's `contentHash` goes back as
  `expectedHash` on `PUT /api/file-content`, and a mismatch is a `409` the user resolves. Do not
  add debounced auto-save here — that is correct for a Notes vault (one writer) and wrong for a
  working tree.
- **Editability is decided by the ABSENCE of `contentHash`, not by a FE guess.** The server omits
  it for truncated and binary reads, so `canEdit` keys off that one signal — a FE-side size/type
  rule would drift from the server's own refusal.
- **Neither a conflict NOR a save may remount the editor.** Both editors are seed-once and keyed
  on `path + baseHash + seedNonce`, where `baseHash` advances only on a fresh READ (and
  `seedNonce` on Discard). The save-time lock token lives in `lockHashRef` and the conflict token
  in `conflictHashRef` — both deliberately refs, outside the key. Putting either into the key wiped the unsaved buffer (conflict case) or yanked
  the caret to line 1 on every ⌘S (save case). After a save, `markClean()` re-baselines
  dirty-tracking in place.
- **Markdown edits WYSIWYG from the Preview tab** (`FileMarkdownEditor` wraps the Notes TipTap
  `NotesEditor`; Source tab / other files stay on CodeMirror). Frontmatter is split off before the
  editor and re-prepended verbatim on save (same `splitFrontmatter`/`joinFrontmatter` as Notes) —
  `getValue()` returns FULL file bytes. Dirty is armed by serialize-and-compare while clean:
  TipTap fires mount-time normalization updates that are not user edits, and tiptap-markdown does
  not round-trip byte-clean, so a naive "any onDirty = dirty" lit Save before any keystroke. MDX
  is excluded (JSX blocks would not survive the round-trip).
- **`.file-content-view` is a plain block, so a `flex:1` child collapses to ZERO height.** Editing
  state opts into a flex column via `:has(> .fv-source-editor)`, and every chrome row in it is
  pinned `flex: 0 0 auto`. Both rules are load-bearing: without them the editor rendered blank
  (text in the DOM, no height) the moment a save-error banner joined the column. Never build a
  banner on `.file-viewer-error` — that class is the whole-pane empty state (`height:100%`) and
  grew to swallow the editor.
- **Quote-to-ask is the SAME composer as the Changed tab** (`buildSelectionPrefill`), fed by three
  sources: read-only views via the DOM mouseup walk; CodeMirror via its `onSelectText` callback
  (line number from the CM doc — the DOM `data-line` walk can't see into CM); the WYSIWYG editor
  via the bubble menu's "Ask" button (`onAskSelection`, file-level reference — a rendered doc has
  no line numbers). The Files tab passes absolute paths, so shorten them with
  `displayPathForPrefill(path, cwd)` — otherwise a quote is headed by a 90-char path for a file
  the agent calls `src/x.ts`. Paths outside the cwd stay absolute on purpose.
- The selection pill's `onMouseUp` **must** `stopPropagation` — otherwise it bubbles to the
  container's own handler, which recomputes the collapsing selection and unmounts the pill before
  `click` fires (same trap as `SessionDiffView`).

## Menus & overlays — hard rules (every one is a shipped incident)

- **A press on a menu item never scrolls its menu** (`utils/menu-press-focus.ts`, one window
  capture listener for every `[role="menu"]`). A capped menu scrolls inside, and macOS WebKit scrolls
  a row the engine focuses on a press into view, so a row cut by the box's edge moved under the
  pointer between mousedown and mouseup and the click hit the box (2026-11-09: down on "View project
  details", up on "Delete project"). The rule prevents the engine's focus and focuses the item itself
  with `preventScroll` after the press (none when the page prevented the press). Keep items as
  `role="menuitem*"` inside `role="menu"` so it covers them; a field or a drag source inside an item
  is exempt. Guard: `tests/e2e/browser/menu-clipped-row-press.spec.ts`.
- **A menu must NEVER overflow the viewport.** Every `position:fixed` dropdown is placed by
  `useMenuPlacement` (measure real height → flip up/down → clamp to edges → `maxHeight` +
  `overflow-y:auto`). Never hand-roll placement math, never guess a height constant.
  Geometric regression suite: `tests/e2e/browser/kebab-menu-viewport-fit.spec.ts`.
  A pop-up hung in its key's wrapper by CSS (`position: absolute; top|bottom: 100%`) is kept inside
  the window by one layer, `utils/inline-overlay-fit.ts` (it flips the pop-up to the other side of
  its key, or shifts and caps it); it places every `wn-overlay` and every `[data-fit-window]`, so a
  hung pop-up needs one of the two (2026-11-28: the Agents page's last card opened its menu under the
  window). Guard: `tests/web/inline-overlay-fit.test.ts`, `tests/e2e/browser/inline-overlay-fit.spec.ts`.
- **Unbounded content never inlines into a menu.** If a section can grow after open (project
  list, async rows), render it as its OWN portalled flyout placed by the same hook
  (`MoveToProjectSection` is the model). A menu's height must not change because the user
  interacted with it — inline growth is exactly how the Project picker overflowed.
- **No native form controls inside styled menus.** A native `<select>` looks foreign AND its
  macOS popup swallows the pointerup, so dnd-kit saw a held pointer and DRAGGED the row after
  the pick. Build custom option rows.
- **Portals escape clipping/stacking, not event bubbling.** Portal menus to `<body>` for
  z-index, but React synthetic events still bubble through the component tree into the
  sortable row's drag sensors — every menu portal needs
  `onPointerDown={(e) => e.stopPropagation()}`.
- **Outside-click/scroll closers must exempt child portals.** A flyout portalled to `<body>`
  is not inside `menuRef`, so naive "outside" checks close the parent when the user clicks
  its own submenu. Check `.closest('.task-kebab-project-flyout')` (and future flyout classes)
  before dismissing.
- **A big menu has one shape** (standard.md "Big menus", `utils/menu-shape.ts`): everyday rows
  first, the rest in named groups or under a `MenuHeading`, rare rows inside their group, Delete
  last alone under one rule, at most three bare rules, every row that opens more ending with the one
  `DisclosureChevron`. ContextMenu orders danger rows and headings itself; a new menu box must be
  classified in `tests/web/menu-shape.test.ts`, and a big hand-built one measured by
  `tests/e2e/browser/big-menu-shape.spec.ts`.
- **There are no submenus.** The core `ContextMenu` has none, so the Mail message menu groups its
  AI entries under a `Walnut` info row instead, with the ✦ inline in the LABEL rather than in
  `row.icon`: Mail has never drawn that icon column, and filling it for one group indents only
  that group. Adding a submenu means adding a portalled flyout (previous rule), not nesting a
  menu. See [Leaving a mailing list](../../docs/plan/mail-unsubscribe.md) for how the four
  unsubscribe states read in that group.
- **Right-click opens the SAME kebab menu at the cursor** — task rows are app objects, not
  documents. One menu definition for both paths; never fork a separate context menu.
- **Action rows are defined once.** The per-task kebab, the batch "More" dropdown, and the
  session-panel kebab share `TaskActionMenuItems` / `MoveToProjectSection`. Add an action in
  one place and every surface gets it; parallel copies drift (the session kebab once grew its
  own "Unpin" and "Mark unread" rows this way).
- **A menu row that holds a CHOICE is a setting row, not a block of radio rows** (`ContextMenuItem.value`,
  `styles/context-menu-setting.css`): the label on the left, the current value as a chip with a caret on
  the right, drawn like the task menu's Project row, so the value reads without opening anything. Running
  it closes the menu and the host opens its own picker at the cursor (`useCursorFlyout` +
  `OptionPickerFlyout` in `CursorFlyout.tsx`, or `ProjectPickerFlyout` for the project list): never inline
  rows, never a native `<select>`. An on/off switch stays `toggle` + `checked`. A pick-one group drawn on
  one line (the task menu's Pinned pills) is a run of `ContextMenuItem.pill` items sharing a `group`; each
  pill is its own item, so the arrows and Enter reach it. Ratchets: `tests/web/{folder,project}-context-menu-items.test.ts`.
- **A folder's and a project's menus carry the task menu's settings group: Pinned, Project, Sprint**
  (and every other plugin field). A group has no pin or sprint of its own, so the rows read what its OPEN
  tasks share (a tier lit only when every one is there, "Mixed" when a field differs) and a pick writes
  every open task, the folder's subfolders included, in ONE request (`POST /api/focus/batch`,
  `POST /api/tasks/batch/plugin-field`; 100 per-task requests would starve the browser's connection
  pool). From 20 tasks a pick asks first. The rows come from `useBulkTaskSettings` inside the menu hooks,
  so no surface threads handlers. A project's Project row moves it into another project, which is the
  server's rename-onto-an-existing-name merge, after a confirm; the Inbox has no such row. Ratchets:
  `tests/web/bulk-task-settings.test.ts`, `tests/e2e/browser/group-menu-settings.spec.ts`.
- **A ContextMenu hook on a row whose text is selectable passes `ignorePressSelection: true`.** WebKit (the
  Mac app) selects the word under a right-press before `contextmenu` fires, and without the flag that
  selection hands the gesture to the native menu: the folder menu never opened on a right-click on its name
  (Chromium does not pre-select, so only the WebKit run of `folder-collapse-menu.spec.ts` caught it). Every
  call passes it (2026-11-12: a session reply's menu, "Read in split" included, never opened on a word); ratchet
  `tests/web/context-menu-press-selection-guard.test.ts`.
- **The kebab is lean by default** (2026-09-10 user feedback: "too noisy"). No session-status row (clicking the task row opens its session), no unread row
  (opening the task marks it read). Pin choices sit on the first level as ONE row, never a
  submenu (2026-11-11, the user: "not super super lot of line", "just have 2 focus, satellite,
  remove park", "another click of the selected one is unpin"; `PinShortcutChoices.tsx`): "Pin to",
  the shortcut chips (by default Focus and Satellite; they never wrap, they scroll sideways, a
  long name ends in an ellipsis with the full name in its title), then More. Parked and an Unpin
  button are offered nowhere there: clicking the lit tier unpins. Every other tier (custom and
  plugin ones such as a Virtual Teammate's) sits in More's portalled flyout
  (`.task-kebab-project-flyout`, one portal, its own Escape), the current one marked there and a
  dot on More when it is hidden; the flyout's Customize view switches each tier on or off the
  row (`usePageView('task-menu', 'pin-shortcuts')`, model `pin-shortcuts.ts`). Draft and batch
  menus keep their one-row Pin choices. Start/Due are collapsed `KebabDateRow`s whose calendar opens on click, the team actions sit behind one collapsed Team row (`TeamMenuItems`: Adopt / Release a worker / Leave leader), and
  priority renders only when `ui.show_priority` is on (`useShowPriority`, Settings → Tasks;
  off by default and hidden on every surface, not just menus). Ratchets:
  `tests/web/task-kebab-lean.test.ts`, `tests/e2e/browser/kebab-menu-lean.spec.ts`.
