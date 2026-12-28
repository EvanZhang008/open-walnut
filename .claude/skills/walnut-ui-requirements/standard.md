# Walnut UI standard: one look per kind of control

Walnut's web UI looks consistent and modern only when every control of one kind is the same
component with the same style. This file names that one style per kind, and the tokens it is
built from. A new view reuses these; it never brings its own. The ratchet
`tests/web/ui-standard-ratchet.test.ts` counts the exceptions that exist today, and those counts
only go down.

Why (2026-11-21, the user, on one screen with a question card and a result card): "why the ui
still not consistent ... why they are not even consistent come on". The question card's options
were grey rounded buttons; the result card had a filled blue Acknowledge, an outlined Snooze and an
outlined pin. Both used the same `.btn` class, but each card restyled it in its own CSS.

## Rules

1. **One component per kind.** Buttons are `.btn` with one of the variants below; an answer box is
   `AnswerBox` (or the chat input it wraps); a card is `AskCardFrame` (for anything that asks the
   user) or `NoticeCard` (notices); a status is `NoticeStatus` (dot and word) or `.badge`.
2. **Never restyle a shared control inside a scope.** `.my-card .btn { background: ... }` is a
   second style. Need a new look? Add a variant to the shared component, for every view.
3. **Only tokens.** Colours, radii, font sizes, shadows and layers come from `web/src/styles/globals.css`
   `:root` (and `styles/overlay-glass.css` for glass, `styles/overlay-family.css` for overlays). No
   raw colour, no pixel radius, font size, blurred shadow or z-index number that is not a token, and
   no `var(--x)` of a property nothing defines (`tests/web/css-undefined-vars-ratchet.test.ts`).
4. **2 px grid.** Padding, margins and gaps are even pixel values: 2, 4, 6, 8, 10, 12, 16, 20, 24,
   32. Between blocks (page and card padding, gaps between cards and sections) use multiples of 4;
   2, 6 and 10 are for inside a control or a dense row. Odd values never (1 px only to offset a
   border). Why not 4 px only: on 2026-11-21 the code used 6 px 1,565 times and 10 px 913 times,
   more than 12, 14 and 16 px together, and half of all spacing broke a 4 px rule, so that rule
   guided nothing; the odd values (5, 3, 7, 9 px) are the real drift, and the ratchet counts them.
5. **Calm and modern.** Soft corners, the shared frosted glass for cards and notices, no solid
   highlight blocks, at most one main action per card, the rest quiet.
6. **Match the neighbours.** Before you add a view, open the views beside it; the same kind of
   thing looks the same in both.
7. **A finger on a phone.** At a phone's width every control takes a 44 px tap each way, from the
   rule at its component's one definition, never a screen's own: a key keeps its drawing and gets a
   centred 44 px `::before` and a 44 px width (`buttons.css`, as the phone app's keys keep their
   drawing); a tab and a segment are drawn 44 px tall, as their strip scrolls and clips an outset;
   a small segmented control (`size="sm"`: among keys in one line, in a menu row, in a popover)
   keeps its drawing, as a small switch does (a 28 px track, so beside keys it is as tall as they
   are), its 44 px targets inside the strip's own padding, which takes no room in the line;
   a disclosure line, a list row and a chip row are 44 px apart; a switch is 51x31 with a 45 px
   target (`choice-controls.css`). A key draws no `::before` of its own (the outset takes it). A
   key that is no family key (a card's title, its text keys, a grip) takes `wn-finger-target`
   (`buttons.css`): the same centred target, and its view keeps two lines of them 44 px apart.
   Guards: `tests/web/phone-finger-targets.test.ts` and
   `tests/e2e/browser/phone-finger-targets.spec.ts` (every routed and plugin page, every screen
   down it). Source: the audit at 390 px on 2026-11-27, when 63 of 210 taps on the first screens
   were 36 px or less on Org, Memory, Agents, Commands, Apps and the Time page.

## The button family

Every button is `<button className="btn ...">`. Inside a card there is ONE home for its look: the
card's answer row and tool row in `web/src/components/actions/ask-card.css`, used by every card
(question cards, result cards, paged cards, Threads cards). No other file restyles `.btn`.

| Role | Where | Use | Look |
|---|---|---|---|
| Option | `.ask-card-answer .org-answer-options .btn` (`AskOptions`) | each choice of a question, a letter's actions, a Board choice | a row of its own, full width: `--bg` fill, 1 px `--border` hairline, corner 8 px (a row, not a key: standard "Shapes"), height 34 px, padding 4 px 12 px, 13 px weight 500 label, then its line of why (`data-detail`) in 12 px `--fg-muted`, cut to the row; a multi choice's ticks are the same rows (`.org-answer-check`), edged in `--accent` when ticked |
| Main action | `.ask-card-answer .btn.btn-primary` | the one main action of a card, at most one: Acknowledge, or the recommended option | solid blue: `--accent` fill, white text, the same size as its neighbours; a recommended option row keeps its "Recommended" word at the right |
| Action | `.ask-card-answer .btn` | any other button on the card (Close, Reopen, Retry) | grey: `--bg-secondary`, no border, round (`--radius-full`), height 34 px, padding 4 px 12 px, 13 px weight 500; hover mixes 8% `--fg` into the fill; off, the off key below (its words `--btn-off-text`, a main action on the card's grey) |
| Tool | `.ask-card-tools .btn` | Snooze, pin, paging arrows | transparent, no border, `--fg-secondary` (off: `--btn-off-text`), round (`--radius-full`), height 28 px, padding 0 6 px, 13 px; hover `--bg-hover` and `--fg`; Snooze reads "Snooze ▾"; an on pin turns `--accent` |
| Send | inside the answer box | send a reply | 28 px circle, `var(--chat-hue-accent, var(--accent))`, white arrow; grey while the box is empty |

Order in every card: the options or buttons first, then the answer box (34 px, corner 12 px,
`--bg-secondary`), with the tools on the box's line at its right; where the card is narrow (a
Home row, a phone) the box takes the whole line and the tools the line under it, at the right. A
card with no buttons is the box and its tools. Lines in the answer row are 8 px apart.

Outside cards (pages, settings, dialogs, rows, toolbars) every button is the family in
`web/src/styles/buttons.css`, the one file that draws `.btn`: a key plus at most one variant and
one size. Never a new `*-btn` class with its own fill, corner, height or font; a class of your own
beside `btn` carries only layout (margin, flex, width). A `<button>` is drawn by a rule: a
family class, a class of its own a style sheet draws, or a rule for the buttons of its part.
Otherwise it shows as bare words (`tests/web/undrawn-key-guard.test.ts`).

| Class | Use | Look |
|---|---|---|
| `.btn` | any action (Save draft, Edit, Retry) | a tint of the text colour, 8 % (18 % in dark), over whatever the key sits on (on the page it reads as the text colour mixed into the page colour; never mixed into `--bg`, which vanished on `--bg-tertiary` cards and settings groups in dark, 2026-11-27, `tests/web/btn-fill-surfaces.test.ts`); a key its view places over a document or a canvas sets `--btn-under: var(--bg)` and is solid; no border, round: a capsule (`--radius-full`; a row of a list, `.btn-block.btn-ghost`, keeps 8 px), min-height 34 px, padding 4 px 12 px, 13 px weight 500; hover +4 %, pressed +8 %; off (disabled), the off key below; `aria-pressed="true"` is the on state (`--accent-subtle` with a half-accent hairline and `--accent-text` label, kept under the pointer, so even in a chat, whose accent is grey, an on key never reads as merely hovered; `data-on="true"` is the same look), and so is a menu trigger whose menu is open (`aria-haspopup` with `aria-expanded="true"`): every family key that carries `aria-haspopup` carries `aria-expanded`, true while its menu or a picker that menu led to is open, and a key shown only while its row is under the pointer stays shown that long (`tests/web/menu-key-mark-guard.test.ts`) |
| `.btn-sm` | rows, toolbars, settings (`SettingsButton` is this; a settings page's header action too) | min-height 28 px, padding 2 px 10 px, 12 px |
| `.btn-sm.btn-tight` | a small key in a row that must give up room before a control leaves it (the composer's condensed row; Mail's New message, filling the head of its folder column) | the sides narrow to 4 px |
| `.btn-sm.btn-dense` | a small text key on a dense line of 24 px icon keys (the Agenda header's Today, zoom and 24h; a chat message's MD, Rich and Walnut added; the file picker's Select folder) | min-height 24 px, as the `.btn-icon.btn-sm` keys beside it, so the line keeps one height. The small keys of one line are one size, 24 or 28 px: a text key among 24 px icon keys is dense, an icon key among 28 px keys carries no `.btn-sm` (`tests/web/key-line-height-guard.test.ts`) |
| `.btn-round` | a count that opens its list, on a header's line (the Org node's "5 threads", "51 working": the user's pick, 2026-11-23) | the plain key's fill, min-height 24 px, padding 0 10 px, round as every key, 12 px `--fg-secondary` label (`--fg` on hover) |
| `.btn-outline` | the one key a row of quiet ones ends with, where the same key stands many times in a view (each answer of a lighter thread card: Acknowledge, then Undo in its seat: the user's pick, 2026-12-27) | no fill, a 1 px `--border-strong` line; hover as the plain key |
| `.btn-sm.btn-message` | Reply and Acknowledge in the one row under a message of a lighter thread card | 28 px as every small key, its words 13 px as the message's, padding 4 px 12 px; 12 px and 8 px where the card is narrow |
| `.btn-sm.btn-foot` | "Reply to thread..." and "Acknowledge all 3" in the one row at the foot of a lighter thread card | 34 px, a step over the keys under one message, its words 13 px, padding 4 px 12 px; 36 px, 12 px and 8 px where the card is narrow |
| `.btn-primary` | the one main action of a view | `--btn-primary-fill` (the accent 86 % toward black, 80 % in the dark theme, so white reads at 4.5:1 on every accent, a chat's grey included), `--on-accent` text, hover `--btn-primary-fill-hover` (74 %, dark 68 %) |
| `.btn-danger` | a destructive action | `--btn-danger-text` label (the error red 60 % toward the text colour, 35 % in the dark theme: 4.5:1 on the grey key over every surface) on the plain key; with `.btn-primary` the solid red confirm (Yes, delete, `--btn-danger-fill`) |
| `.btn-ghost` | ONLY: an icon alone (`.btn-icon`); the session header's tool keys and Home's toolbar keys (New task, Display); the composer's triggers (Bypass, btw, Note, the mode pill); a dismissal beside a main action (Cancel, Close, Keep, Back, Dismiss, Not now); a back key of words, the lead chevron and then where it goes (Apps, Letters, All threads, Back to tasks), the same quiet key as the icon key that goes back: small, or the size of the keys in its line; at a pane's edge hung by its side padding, so the chevron stands where the pane's words start, where the pane's own padding holds the fill and the focus ring (14 px); one that stands in a row of plain keys is one of them (`tests/web/back-key-mark-guard.test.ts`); under a chat message (queued, waiting, failed) every key but the one that sends it on (Edit, Delete, Dismiss, Discard, a Retry beside the key that fixes the cause), so the chat stays quiet and at most one key a row is filled (`tests/web/chat-message-keys-guard.test.ts`). Every other text action (a row's Edit, Refresh, Show all, Retry) is the plain `.btn`: a text label with no fill reads as bare text, and a row never mixes a bare-text Edit beside a grey Remove | no fill until hover, `--fg-secondary` (never `--fg-muted`: a quiet key still reads at a glance); with `.btn-danger` a red label |
| `.btn-icon` | an icon alone | the quiet tool, a circle: 28 px (24 px with `.btn-sm`), its svg 16 px (14 px) |
| `.btn-link` | an action inside text or at a row's end | `--accent-text`, no box, underline on hover |
| `.btn-link.btn-link-title` | a title that goes somewhere, one on every row of a list (a conversation's name in the Threads list's Time view) | the heading's own colour, size and weight, wraps whole, underline on hover |
| `.btn-link.btn-link-quiet` | a link among quiet words that must not stand out from them (a light chat card's title and its Latest reply) | `--fg-secondary`, the quiet key's grey (never the off grey), underlined at rest with `.btn-link-inline`; off, the off key's words |
| `.btn-link.btn-link-strong` | the one thing to press on its line ("1 to decide" in a thread's head, "… More" at the end of his cut words) | `--fg`, weight 600, no box, underline on hover |
| `.btn-block` | a key that takes the whole line | full width, label centred; `.btn-block.btn-ghost` is a menu or list row, label at the left. The row at a list's end that brings more of its rows (Show more, Load older) is `ListMoreRow` (`components/common`): `.btn-sm.btn-block`, quiet in a list of rows with its words where the rows' titles start, plain among cards; a settings row keeps its own key (`SettingsButton`) (`tests/web/list-more-row-guard.test.ts`) |

**The main key** is never drawn by hand: a key of words that fills itself with the solid accent under
white words is `btn btn-primary`, small (`btn-sm`) in a row, a toolbar or a popover, dense
(`btn-sm btn-dense`) on a line of text or beside 24 px keys, and the plain keys of its row are the
family's too (a dismissal the quiet key, any other the plain key; under a chat message every
other key is quiet, the `.btn-ghost` row above). A key that says it is at work
carries `aria-busy`. `tests/web/main-key-family-guard.test.ts` holds it, on a `<button>`, an `<a>` and a
`role="button"` element, and lists the few that stay (a round talk key, a play circle, a badge, today's
number, the browser side panel's amber key) with what they are.

**A plain key of words** is never drawn by hand either: a capsule with a hairline of its own (Retry,
Copy, Open, Show, Cancel, a row's Run) is `btn btn-sm`, dense on a line of text or beside 24 px keys;
the main action of its view is `btn btn-primary`, a destructive one carries `btn-danger`, a remove
with no words is the icon key. A Discard that throws away what was typed or queued, with no confirm,
carries the red words: on the plain key in a bar of its own, on the quiet key beside a main action or under a chat message. `tests/web/plain-key-family-guard.test.ts` holds it and lists the
ones still drawn by hand (menu triggers, state chips, keys over a document or a picture, keys not
moved yet); the list only gets shorter. A link that is an action is the same key on an `<a>`, and
no link rule (`a:hover`, a card's `a`) takes its words: `tests/web/anchor-key-words-guard.test.ts`.

**The close key** of a panel, drawer, popover, reader or pane is the icon key, `btn btn-icon btn-sm`
drawing `ICON_CLOSE` (28 px, no `btn-sm`, where the icon keys beside it in the same head are 28 px). A
dialog's is the same key marked `wn-dialog-close`; a card's or notice's is `NoticeClose`. The key's own
class only places it (a margin, a position, a negative block margin where its row is a line of text)
and names it for tests: it never gives the key a size, a fill, a colour or a cross of its own. On a
phone the key keeps its size and takes the family's 44 px target: an overlay portalled to the body
joins the phone layer (`is-phone-layer`) for it, a sheet whose root has a class of its own too
(`tests/web/portal-root-phone-layer.test.ts`). A family rule written for a phone names both scopes,
`:is(.app-shell-navigation, .is-phone-layer)`, so a chip, a box's keys and a field are the same in a
sheet as on a page (`tests/web/phone-finger-targets.test.ts`). A picker that pops out by its pill (a
draft's folder picker, the model picker) is a phone layer too. One with a box of its own over a
list names the height it needs on a phone (`phoneMinHeight`, `useMenuPlacement`), lands over its
pill when the room by it is less, and carries its own close key; a composer's menu stays in the
room above the composer. What names a key (a key hint, a foot of hints, a cap beside a control,
words such as "Shift+Tab") is `wn-key-hint` or `wn-keyboard-only`: on a touch screen
(`pointer: coarse`) it takes no room. The words that say what a tap does stay, and so does a hint
for words to type ("@?": KeyHints' `'typed'`), which a touch keyboard has
(`tests/web/keyboard-only-touch.test.ts`). A key named in a line of words is one cap everywhere,
`<kbd className="wn-key">`: 11 px, weight 500, the muted grey, a 1 px hairline, never filled, and a
chord is one cap ("⌘K"), not a cap per key; a sheet outside the family's draws no `kbd` a box of
its own (`tests/web/key-cap-guard.test.ts`, which lists the other kinds: a letter inside a key's
label, the shortcuts table, the jump badge). What only a key could do there gets a twin to tap,
marked `wn-touch-only` and drawn on a touch screen alone: a menu whose foot says a key closes it or
goes up a folder has a close key and a way up a finger can press, and a key that shows on hover
shows on every row (`tests/web/touch-only-twin.test.ts`). An applied filter is one chip on every
surface: `Name: value`, a divider and the cross that removes it (`FilterChipView`, or
`StaticFilterChip` where no menu stands behind the words; `tests/web/filter-chip-one-look.test.ts`,
which lists what else may carry a remove part of its own).
Other keys: a chip's, pill's or row's remove draws
`ICON_CROSS` at the size of its text and answers the pointer one way, the hover grey (`--bg-hover`)
under it where the key has a fill and the cross in `--fg`, never red
(`tests/web/remove-cross-hover.test.ts` lists the few with an answer of their own); a tab's close (a taskbar chip's too) belongs to the tab, and a
close on a stage that is dark in every theme (the image viewer, the camera, the terminal) keeps that
stage's look. No key draws a cross of a third kind. `tests/web/panel-close-key-guard.test.ts` holds it
and lists every exception with why.

**Key order.** Where a dismissal stands beside the key that goes ahead, the dismissal comes first and
the key that goes ahead last in two places: a dialog's foot (Cancel, then Save), and a confirm, a
question with its two keys, wherever it is drawn and whatever it does (Delete this routine? Cancel,
then Delete; Keep, then Remove; Keep, then Back to Needs you). A row of actions on a thing that starts
at the left (a message's Save and Cancel, a failed send's Retry and Dismiss) keeps the action first.
`tests/web/confirm-key-order-guard.test.ts` holds the first two and lists every exception with why.

**The confirm's key.** The first step of a destructive action is the red label (`.btn-danger`: a
row's Delete); the key that confirms it, after the dismissal, is the solid red confirm
(`.btn-primary.btn-danger`, a Settings key's `danger-confirm`). A confirm of a step that destroys
nothing keeps the blue main key. `tests/web/confirm-key-look-guard.test.ts` holds it, and
`tests/web/destructive-key-guard.test.ts` holds that a key that deletes, removes, revokes or
disconnects is red, as is a shared confirm that discards, deletes, removes or clears.

**The off key** (a key that cannot be pressed: `disabled` or `aria-disabled="true"`) is one look for
every key, the family's and any other, and it is never translucent: its words (and icon) at full
strength in `--btn-off-text` (#5E5E62, dark #AEAEB2); a key with a fill (plain, main, red confirm, a
key of its own with a colour fill) on the off grey, `--btn-off-fill` (8 % of the text colour in both
themes, under the live key's 18 % in dark), so a main action loses its blue; a quiet key (ghost, icon,
link) keeps no fill, which on it would only mean the pointer; no hover. Measured from pixels, its words
reach 4.5:1 or more on every surface a key sits on, in both themes; on a surface that is dark in every
theme (the camera dock, `.wn-on-dark`) the dark off words, and a picked segment that is off loses its
thumb for a ring in the off words. A key at work is busy, not off: the key that started the work says
so in its words (Saving..., Checking...) and with `aria-busy`, and keeps its rest look, a main action
its blue (a red confirm its red), only its cursor saying to wait; its accessible name follows its words (a key that reads
Filling... is not still named Fill), and only the key that started the work shows it. The extension's pages do this in one
place, `packages/browser-extension/src/busy.ts` (`whileBusy`, `setBusy`): `tests/web/ui-busy-handlers.test.ts` lists every
click and submit handler from the source and fails one that waits without it. A key that takes a click is never
faded by a state of its own either (the unconfigured mic opens its setup: its rest colour, its tip
says so), or it reads fainter than its off look. The off look wins
over every other state of the key: a rule for a variant, a state of its own (unconfigured, danger,
recommended) or the pointer leaves the off state out (`:not(:disabled):not([aria-disabled='true'])`).
Both tokens are in `buttons.css` `:root`; a key drawn outside the family writes them in its own off
rule (the guards below read the console's own pages, the shipped plugins and the browser extension's
pages; the extension's `ui.css` writes `--off-text` and `--off-fill`, and `--on-accent` for words on its
accent fill). A row or a group
that is off (Settings) is never faded either: its words take the off words, its keys the off key, its
switches and boxes their own fade. A question's choices that are locked (its answer on the way)
read off the same way, with no hover, and the one picked keeps a neutral ring on the off grey, never
the main colour; Submit is the busy key. A switch and a box to tick have no words to grey and fade as on
macOS; a field or a card that is off is not a key. What fades, fades to one strength, `--off-fade`
(0.55, `globals.css`; `tests/web/off-fade-guard.test.ts`). Source: the user's pick on 2026-11-29 of the design
card's look changes (half strength read about 2.2:1; 67 rules in 36 files drew their own faded look).
`tests/web/ui-standard-ratchet.test.ts` fails, in any file, on an off key drawn faded or a row or
group that is off fading what it holds (`fadedKey`, `tests/web/ui-off-key-scan.ts`); on a key that a
component can turn off resting at the off grey, or off in a grey fainter than the off words
(`mutedKey`): a quiet key that can be off rests at `--fg-secondary`, as `.btn-ghost` and `.btn-icon`
do, so its off state still reads off (one that is never off keeps its quieter grey); on a rule that
beats an off key's off look (`offOverridden`) or fades a key that takes a click (`fadedKey`); on a new
scope drawing the bare `button` element (`scopedButton`); and on a family key whose words say it is at
work without `aria-busy` (`busyWordsUnmarked`).

Slots inside a key: `.btn-value` (a bold value) and `.btn-caret` (▾, turns over when
`aria-expanded`) make a compound trigger such as "Cost $2,077 ▾"; `.btn-reserve` with `data-r1` and
`data-r2` keeps a key's width when its label flips (Refresh / Refreshing...). Copy is always
`components/common/CopyButton.tsx`. Every key is round (standard "Shapes"); write `--radius-full`, never a `999px` of its own.

A header row (a title and buttons in one line) follows the header rule in
`components/common/HeaderFit.tsx`: as it narrows, a subtitle gives way, then the buttons' words
fold to icons (`FitButton`), then they go into one More menu (`HeaderFitMore`), and only then does
the title cut, with its full text on hover. `tests/web/header-fit-ratchet.test.ts` counts the
header rows not on it yet; `tests/e2e/browser/header-fit-sweep.spec.ts` sweeps the widths.
The parts of a header row stand on one centre line (2026-11-23, the user, of a node's header on the
Org page: "why this 3 part not aligned"). A head whose title wraps beside its keys, or has a line
under it, keeps the keys at its top and is marked `data-fit-top`: the first line of its title then
stands on the keys' centre line (`web/src/styles/header-fit.css`; a head whose keys are not 28 px
names their height in `--fit-key`, and no margin moves a key off the head's top). No style sheet
gives a header row an alignment of its own, but for the two the guard lists with what was
measured, and never `baseline` beside a key that starts with an icon: it stands on the icon's
edge, 2 to 3 px off the words (`tests/web/header-line-guard.test.ts`; measured in the browser by
`tests/e2e/browser/header-line.ts`).
Every key of a header row sits in the row's flow: a key floated over the row (`position: absolute`)
is drawn over whatever the row holds there, unless the row keeps that room in its own padding
(`.fv-fullscreen-btn`). A pane whose rows are stacked (a tab strip over a header row) starts the
words of each row at one left edge (2026-11-29, the user, of the Notes page's top rows: "UI is so
bad"; its Open in new window key sat on the time's "PM"). `tests/web/strip-and-header-keys-guard.test.ts`,
`tests/e2e/browser/notes-head-layout.spec.ts`.

Source: the whole-card design the user picked on 2026-11-21 from ten drawn on his own data ("2 is
good": the options as a list of rows), after "Ack button should be blue, or recommended option
should be blue also" and "I like P1 button" (the quiet grey keys and "Snooze ▾" of his Needs you
card). `tests/e2e/browser/ask-card-family.ts` measures it on the page: `ask-card-words-shown.spec.ts`
runs it on every kind of ask (a new kind fails `ask-card-words-guard.test.ts` until that spec plays
it), and the strip and To read specs run it on theirs.

### Jump to the latest

A button that takes a scrolled view back to its end (a session's timeline, a letter's thread, any
list that offers it) is `ScrollToBottomButton` (`web/src/components/common/ScrollToBottomButton.tsx`,
styled only by `web/src/styles/scroll-jump.css`): a 36 px circle (44 px on a phone) of the shared
frosted glass (`wn-glass-frost`), a down arrow centred in it and no words, horizontally centred in its
scroller and resting 8 px above the scroller's bottom edge, shown only while the view is away from
its end. A count of rows that arrived below is a small `--accent` badge on its corner. While a
message the user sent was not sent and is out of view, the button may carry one small red dot (the
unread dot's red, no count beside it) and is named "Scroll to bottom, a message was not sent". The
phone app's jump button is the same: centred, above the composer, the size of the composer's round keys. Source: the
user, 2026-11-22, of the old grey ellipse at the lower right: "need to be round and in middle, and
glass". `tests/web/scroll-jump-button-guard.test.ts` fails on a jump button drawn on its own.

## Shapes

One shape family (2026-11-22, the user, of the 8 px corners every key had taken on: "我之前这样圆圆的多可爱！你现在把我变成什么都是方块块 ... 我想变成圆形"; and on 11-21: "所有东西都应该统一啊"):

- **Everything you press is round, and so is every short label**: a key (`.btn`, every variant),
  a chip, a segmented control and its thumb, a tab that draws a box, a rail icon (the collapsed
  rail is a column of 36 px circles), a badge, a count. Only a long label that names a time or a
  sentence (Wait until Tomorrow 10:..., a due or start date: `badge({ long: true })`, class
  `badge-long`) keeps a soft 4 px corner (the user, 11-22, of a header with "Wait until Tomorrow
  10:...", "Web 2", "Trigger", "Leader · 1": "the tag the squae like this is fine, as it is kind of
  long, but for the smaller change round please"). Round is
  `--radius-full`: a capsule, which is a circle when the thing is square (an icon key, a one-digit
  count). The input box's mic, attach and send keys were already circles.
- **What you type in or read stays a soft rectangle**: the message box (20 px), a one-line box and
  a field, a card (16 px), a menu or popover (12 px), a dialog (16 px), a row of a list (8 px,
  the ask card's option rows and a `.btn-block.btn-ghost` included), a code block, a thumbnail. A
  row is not a key even when it is a button: it keeps its container's corner.
- Never a corner between the two (6 px, 10 px, 4 px) on a key: there are two shapes, not a scale.
- `tests/web/ui-standard-ratchet.test.ts` counts `squareKey` (`isSquareKey` in
  `tests/web/ui-standard-scan.ts`): a rule whose element is a key (a class on a `<button>`, on a
  `role="button"` or `"tab"` element, beside `btn`, or named `-btn`, `-button`, `-pill`, `-chip`,
  `-toggle`, `-tab`, `-badge`, `-tag`, `-count`) and whose corner is short of round. Rows, cards,
  rails, bars and menus are told by their names (`-row`, `-card`, `-item`, ...), except that a
  `-menu` class on a pressable is the key that opens the menu (`.todo-section-tabs-menu`, 2026-11-24);
  a row whose class
  is named like a key (`.org-channel`, `.todo-row-pill`) says so on its corner:
  `border-radius: var(--radius-sm); /* shape: <why> */`, and so does a row's or card's focus ring.
  A label's own class may take `--label-radius` (the badge's corner); a key may not. `roundRow`
  fails on a row drawn round (`--radius-full` with its text at the left across the line or in a
  column). Both counts are 0 in every file; a new one fails.

## Inputs

Every box a person types a message in is ONE input box (2026-11-21, the user on a Threads reply
box: "it's oval ... why does everything have to be round? Everything should be unified! Can there
be one unified input box?"). Its look lives in one file, `web/src/styles/input-box.css`:

| Part | Look |
|---|---|
| Box | class `wn-input`; corner `--input-radius`: 20 px (the round card the user had), 12 px for a one-line box (`is-line`), never a pill; `--input-fill` (the fields' fill, below), a transparent 1 px edge that turns `--input-focus-edge` (`--border-strong`) on focus, no shadow, no ring |
| One line (`is-line`) | 34 px tall with its edges, a button's height; 46 px on a phone (a 44 px key and the two edges); it grows with the text |
| Mic, attach | 28 px circles, transparent, `--fg-secondary` (off: `--btn-off-text`); `--bg-hover` on hover |
| Send (`wn-input-send`) | the same 28 px circle, solid blue (`--chat-hue-accent`, blue even inside a chat), white arrow (`ICON_SEND`); grey while there is nothing to send |
| Phone keys | 44 px to tap, drawn 36 px, 4 px clear of the box's edge |
| Drag a picture over | an accent edge and a 2 px dashed accent outline, the same on every box |
| Unread | a session whose new reply is not read yet: one red edge, a faint red fill, and the placeholder says "New reply above, not read yet"; never a second red ring |

- The component is `ChatInput` (with `ReplyComposer` for an ask, a thread or a letter) or
  `AnswerBox` for an answer whose words the owner keeps; both draw the box above. A new composer
  uses one of them; one that cannot carries `wn-input` and `wn-input-send` on its own box and key.
- Only a composer that floats over scrolling chat (the session and Home composers) keeps its glass
  fill and shadow (`globals.css`); its corner, edge and keys are the box's.
- No other file gives an input box, its keys or the mic inside it a corner, fill, edge, outline,
  size or opacity: `tests/web/ui-standard-ratchet.test.ts` (`restyledInput`) fails on a new one.
  It reads CSS only, so never style a box inline (`style={{ borderRadius }}`) either.
- A key rule names only the box's own keys (its controls row, its tools, a key straight in it),
  never every `.mic-btn` inside the box: a band the box holds (a session note's heading) keeps its
  own small mic.
- Text grows with `fitRows` (`web/src/components/common/fit-rows.ts`), which reads the box's own
  padding; never a fixed `rows * 20 + 12`.
- The quick bar (`web/src/components/quickbar/`) is a launcher panel, not a box in a page: its
  panel keeps the dialog corner and its 34 px row; only its mic takes the key's shape (a circle).

### Fields

Every other field (a search, a name, a number, a select) looks like the message box (2026-11-21
UI audit: the Home, Display menu, Mail, Apps, Memory and Settings searches, "Your name", Rhythm's
goal and minutes and Build a plugin's "Describe it" were nine looks: an underlined bar, a flat
bar, a tall white box, a darker bar beside an outlined one, round clear keys, a faded
placeholder). Its look is in the same file, `web/src/styles/input-box.css` ("Fields"):

| Part | Look |
|---|---|
| Field | the bare `input, textarea, select`: corner `--field-radius` (10 px at 34 px tall; `--field-radius-sm`, 8 px, for `is-sm` at 28 px; 12 px at a phone's 46 px), words 13 px (`--font-size-md`, 16 px on a phone), fill `--input-fill` (4% of the text colour, 10% in dark), a transparent 1 px edge that turns `--input-focus-edge` (a grey) on focus, and nothing more: no ring, no glow, no accent edge (below) |
| Height | as tall as the buttons beside it: 34 px (`.btn`), or 28 px with `is-sm` beside `.btn-sm` (a toolbar, Settings, a plugin's small row, a lane or name rename); every one-line field 46 px on a phone (`.app-shell-navigation` or a portalled `.is-phone-layer`). Give a small field `is-sm`, never a height, and no vertical padding of its own. A text area's `min-height` is how many lines it starts with, not a look |
| Placeholder | `--input-placeholder` (`--fg-notice`, 4.6:1 on the fill over white), never faded with opacity |
| Error | one red edge (`aria-invalid="true"`), on every field |
| A field with parts | `wn-field` on the box: an icon first (`wn-field-icon`), then the words, then a busy ring, a count, a unit (`wn-field-unit`) and its keys |
| Keys (clear, mic) | the message box's circles (`wn-field-key`, 28 px, 22 px in `is-sm`) |
| Pick-one and suggestions | a `select` and an `input[list]` draw one chevron |

- A search is `SearchField` (`web/src/components/common/SearchField.tsx`): the magnifier, the
  words, a busy ring, the clear key and the mic. A search for exact characters that is never
  dictated (a vault's items, generated names and ids, a tag's token) is `ExactSearchField` beside
  it: the same box, magnifier and clear key, no mic, each use named in
  `tests/web/compose-voice-guard.test.ts`. Never build a search bar of your own: a bare `<input>`
  that is a search fails `tests/web/search-field-guard.test.ts` (Passwords drew a 32 px bar of
  its own beside the 34 px field of Org, Notes and Memory, 2026-12-22). So does a `<MicInput>`
  that is one (the Home board, the calendar rail, the Ask Walnut drawer and a plugin's task view
  each drew a box with the mic and no magnifier or clear key); the ones that test names are
  other kinds: a palette's top row, a form's finder, a menu's filter.
- Show a hit count once: where a row below already shows it (Home's section row), the field does
  not.
- A shortcut goes in the field's tooltip, not its placeholder ("Search tasks", not
  "Search tasks... Cmd K"): the words need the room, and a touch screen has no such key
  (`tests/web/placeholder-names-no-key.test.ts`).
- A unit belongs inside its field ("min" in Rhythm's minutes), not beside it.
- The fill is the text colour over whatever is under the field (`color-mix` with `transparent`), so
  one field shows on a white card, the grey Apps page and a dark card alike; never give a field a
  fill of its own for one surface. On a coloured banner, where a tint cannot be read (the Apps
  page's "Describe an app"), put `wn-on-color` on the field: it sits on the page's colour.
- An inline rename (a session, lane, note or tier name) is the same field, kept to its text's line
  (its own small padding), never an accent box of its own.
- What stays different, on purpose (each one is the only entry left in the `restyledField`
  baseline for its file): a title typed in place, drawn as the heading it edits (Passwords' item
  title, a calendar event's title); a calendar time read as words in its "when" sentence that is a
  field only while edited; the media bar's speed pick-one, drawn as the toolbar keys beside it;
  the mail folder filter, which stands in for a folder row (32 px, its words in the folder column);
  the sign-in page's pairing code (52 px for its 22 px digits); the session folder picker's
  path mode (an accent edge: the words are a path, not a search); the idle-compact share out of
  range (a `--warning` edge: a warning, not an error); text typed onto a drawing (the
  paper's own white and ink); the quick bar's placeholders in its own window palette; and the
  side panel's docked one-line composer.
- No other file gives a field, its placeholder or its keys a fill, edge, corner, shadow, outline
  or height: `tests/web/ui-standard-ratchet.test.ts` (`restyledField`) fails on a new one, in the
  console's styles, the shipped plugins' and the example plugins' (`examples/plugins/*/src/**/styles*.ts`:
  the Time page's Project pick-one had a white fill and edge of its own, 2026-11-27). Nor sets its
  words to a size of their own (`fieldText`: the Passwords lock screen read 14 px and Calendar's
  filter 12 px beside 13 px elsewhere); a one-line message box (`is-line`) holds 13 px wherever it sits. A
  rule that takes a field's look away (`border: 0` for the words inside a `wn-field`) is fine.
  A field whose tag the ratchet's reader cuts short (a comment with an apostrophe inside the tag)
  is held by `tests/web/field-look-unseen-guard.test.ts`: the find bar's field had a fill, edge,
  corner and padding of its own with 12 px words, and the file popup's path field an accent edge
  at rest, 12 px words and 26 px beside a 28 px key (2026-12-24); both are the small field
  (`is-sm`) now, the find field with the white fill and shared edge of a field on a grey ground.
- A focused field, `wn-field` box or message box shows only its edge turning `--input-focus-edge`
  (`--border-strong`), on a click and from the keys alike, and its caret: no outline, ring, glow,
  or blue or accent edge, in any file (2026-11-23, the user, of a 2 px accent ring round the quick
  bar: "so gross!"; SKILL.md rule 19). Only checkboxes, radios and ranges, which have no edge to
  darken, keep a 2 px `--accent` ring for the keyboard
  (`tests/web/focus-ring-owner-guard.test.ts` fails on any other).
- An empty message box shows no hint text: the session box has none, only its `aria-label`
  ("Send a message to this session"); a placeholder only says what the user cannot see otherwise,
  in a few words ("New reply above, not read yet"; SKILL.md rule 20).

## Choice controls

A control that picks a value is one of six components (and a picked row, a nav item or an option card is one of the three states below them) from `web/src/components/controls/`
(`index.ts`), drawn by `web/src/styles/choice-controls.css`. A view only places them (margin, flex,
width); it never gives them a fill, border, corner or size of its own, and never a native
`accent-color`. The selected state is always ARIA, one hook per kind, never a per-view `.active` /
`.on` / `.is-active` class.

| Kind | Component | Use it for | Look | On state |
|---|---|---|---|---|
| Tabs | `Tabs` (items), or `TabList` + `Tab` for tabs that carry a close button | switching between the panels or pages of one view, at the top of a pane | text tabs on one line in a 32 px strip, 2 px apart, each a 26 px capsule (`--radius-full`), padding 0 10 px, 13 px weight 500 `--fg-secondary`, `--bg-hover` under the pointer; the selected one a capsule of `--accent-subtle` with `--accent-text` words (the 11-19 round tab the user asked back for); a 1 px `--border` line under the strip (`flush` drops it on a header that has its own); a count in 11 px `--fg-muted`, in the tab's own colour on the selected tab (as a selected chip's count: the grey falls under 4.5:1 on the tint); a vertical list (`aria-orientation="vertical"`, the model picker's engine rail) has no lines and draws the selected tab as a Nav item's current page (`--accent-subtle` fill, `--accent-text`, weight 500) | `aria-selected` on `role=tab`; arrows, Home and End move and select |
| Segmented | `SegmentedControl` (also exported as `Segmented`) | one of 2 to 6 values of a setting or a view mode, inline in a row or a toolbar | a 28 px `--choice-track` (`--bg-tertiary`) track, round (`--radius-full`), 2 px inset; segments 24 px, padding 0 12 px, round, 12 px weight 500 `--fg-secondary`; the selected one a lifted thumb (`--bg-elevated`, a white tint in dark) with a 1 px shadow and `--fg` text; `fill` makes equal segments across the line; `size="sm"` (segments padded 0 8 px) in a line of keys, a menu row or a popover, where on a phone it keeps this drawing (item 7); it never runs past its container (it shrinks and scrolls); icon segments are 28 px circles; `value={null}` picks nothing, for a setting that is not in effect yet (no vault for its length) | `aria-checked` on `role=radio` in a `role=radiogroup`; arrows move and select |
| Chip | `Chip`, several in a `ChipGroup` | a filter over a list (one or many on), or a pick among options that wrap | 24 px, round (`--radius-full`), padding 0 8 px, 12 px weight 500; off `--bg-secondary` fill and `--fg-secondary` text, hover `--bg-tertiary`; on `--accent-subtle` fill, `--accent-text` text and an accent hairline; a count in 11 px `--fg-muted` | `aria-pressed` (or `aria-checked` on a `role=radio` chip) |
| Switch | `ToggleSwitch` | an on/off setting that takes effect at once | 38 x 22 track (`size="sm"`: 28 x 16 in a menu row or a dense toolbar), off `--choice-switch-off`, on `--accent`, white round thumb; round, as every key | `aria-checked` on `role=switch` |
| Checkbox, Radio | `Checkbox`, `Radio` (`SettingsCheckbox` for a Settings list row) | picking items of a list, or a choice a form applies on Save; a radio for one of a few choices that each need a line of words | the native input drawn: 16 px, corner 4 px (half of `--radius-sm`; a radio is round), 1 px `--choice-box-border`; checked `--accent` with a white tick (a radio a 5 px accent ring); with `label` the box and words are one clickable row, 8 px apart, 13 px, an optional 12 px `--fg-muted` detail line | `:checked` (`:indeterminate` for "some") |
| Disclosure | `DisclosureButton`, or `DisclosureChevron` inside a header that is its own button | showing or hiding what is under it, or the rest of a list it ends (a Kanban lane's Show all N, a notification group's Show N more, the phone's Needs you strip: on a row of its own the `block` form, as wide as its list; beside a count on one line, the plain form, as the thread organizer's; `tests/web/list-fold-guard.test.ts`) | a 12 px chevron in `--fg-muted` that points right when closed and turns down when open (one rotation rule), the label 13 px weight 500 `--fg-secondary`; transparent, hover `--bg-hover`, corner 8 px; `inline` takes the size of a line of small text it sits in (16 px); no other chevron component is written, a fold never swaps one icon for another | `aria-expanded` |
| Menu caret | `MenuCaret` (`components/controls`) | the mark of a key that opens a menu or a picker ("Snooze", the model pill) | a 6 px down chevron (the room the typed caret took) in `--fg-muted` in the key's `.btn-caret` slot (a site's own slot class keeps `wn-menu-caret`), turned up while the key's `aria-expanded` is true; no other caret component or hand-drawn caret is written; every key that shows words or a value and opens a picker or a menu wears it and carries `aria-haspopup` (an icon key, a fold and a row inside a menu, which ends with `DisclosureChevron`, take none: `tests/web/menu-key-mark-guard.test.ts`) | `aria-haspopup` and `aria-expanded` on the key |
| Picked row | `.wn-pick-row` on the row | the current value among the rows of a menu or a list of options (model, effort, permission mode, a music track, a lane, a view), and a menu's on/off row (Show tab bar) | the picked row's name in `--accent-text` at weight 500, every other row `--fg` at 400; no check mark (the user, 2026-11-14: "why must there be a checkmark ... just show the name, and colour the selected one", `tests/web/picker-no-checkmark-guard.test.ts`), no fill and no colour of its own (never orange: a risky value warns in its own description line), and no check shown by a stylesheet either; a name in an element with a colour of its own carries `wn-pick-name`; a fill is only the pointer's or the keyboard's (`data-active="true"`, `--bg-hover`, text keeps its colour); a row that only flips between two values (Reply style) has no chevron and names the current value only ("Reply style: Rich"), with no words about what a press does (the user, 2026-11-30, striking "switch to markdown" out of that row: "remove"; `tests/web/plus-menu-row-words-guard.test.ts`); a risky value's description line is `--priority-important-text`, never `--warning` (2.2:1 as small text) | `aria-checked` on `role=menuitemradio` or `menuitemcheckbox`, or `aria-selected` on `role=option`; in a browse list (`data-pick="browse"`, the Provider column) `aria-selected` is the row being browsed (the `data-active` fill) and the row holding the current value is `aria-current="true"` |
| Nav item | `.wn-nav-item` (`styles/pick-and-nav.css`) | the rail, the sidebar, a section list (Settings, the notification panel's filters) | one row in every nav list: 32 px tall, padding 0 10 px, 8 px from its icon (16 px), 13 px weight 400 `--fg-secondary`, `--bg-hover` under the pointer; a list may indent a sub-level row or draw a collapsed rail as round keys, never its own type size or padding; the page you are on: `--accent-subtle` fill, `--accent-text`, weight 500; a key that opens a pane beside the page (the task panel): a quiet `--bg-tertiary` fill and `--fg`, so the current page and an open pane never look the same | `aria-current="page"`; an open pane `aria-pressed="true"` |
| Option card | `.wn-option-card` | one of a few large side-by-side choices with a title and a line of words (New task or Quick question) | every card the same 1 px `--border` and 16 px padding, its name in `.wn-option-card-title` (`--font-size-lg`, 600) and its line in `.wn-option-card-desc`; the picked one a half-accent hairline and `--accent-subtle`; the focus ring only on `:focus-visible` | `aria-checked` (on `role=radio`) or `aria-pressed` |

**A list's selected row** (the item open beside its list: a letter, a mail, a note, a vault item, a
thread, a task) is filled `--accent-subtle` under the row's own words (or its name in `--accent-text`
where a tree already writes it so): no bar at its edge and never a solid accent fill under white
words (the user's pick, 2026-12-15: the Inbox letters list was grey with a blue bar and
the vault's list solid blue under white words, beside some twenty lists that were light blue already;
`tests/web/selected-row-guard.test.ts`). In the Inbox's split list the fill is the open letter's
alone: a pinned letter keeps its pin, not its fill. The changed-files tree of a session keeps a
stronger fill and a bold name on purpose: among its coloured names the light fill was hard to find.

A plugin's page (the store's in `plugin-store/`, the examples in `examples/plugins/`, Time among
them) is the console's too: it draws its tabs, segmented controls, checkboxes, radios, switches
and chips with `walnut.ui.views.Tabs`, `Segmented`, `Checkbox`, `Radio`, `Switch` and `Chip` (the
components above, handed over by the host, through the one adapter each plugin copies,
`src/web/host-controls.tsx`, kept identical by `tests/web/plugin-host-controls.test.ts`) and its keys
with `.btn`, never copies of its own; the ratchets read those folders as they read
`web/src` (2026-11-27 UI audit: the Time page's square-cornered tabs and day keys beside the
Calendar's round ones). A pick that only an on-class of its own turns on, with no ARIA state, is
counted too (`pick`).

Every fold mark is a `DisclosureChevron` and every menu key's caret a `MenuCaret`, never a typed
triangle or angle quote, never a chevron SVG or component a file draws for itself; a direction (back,
next, a row that goes somewhere, a sort order) is `ICON_CHEVRON_LEFT` / `ICON_CHEVRON_RIGHT` from
Icons.tsx (the user, 2026-11-23: "everything should be one"; `tests/web/disclosure-mark-guard.test.ts`).
Beside words ("Open", "2 more", "Next", a crumb before a link) the icon sits in
`<span className="wn-dir-mark" aria-hidden="true">`; a typed `‹ ›` (or `« »`) alone, or at the start
or end of a key's words or a string, fails the guard in any class, and only one inside a sentence
("Settings › Voice") is prose. The session timeline's folds wear `DisclosureChevron` too, never an
icon set's own chevron.

Every other mark is drawn too, never typed: three dots (`ICON_MORE`: lying in every key, never
upright, and a key draws no other three dots; three middle dots or periods typed as a key's only words are the
same typed mark), a star, a tick, a cross, an
arrow, a gear, a stop square, a state dot are icons of Icons.tsx. A typed symbol comes from whatever
font holds it on that machine: the 44 symbols the app typed came from twelve fonts on a Mac, 0.41em
to 1.08em wide (2026-12-08 UI audit). An icon that stands where a character stood, in a host sized
by its words (a chip's mark, a state mark, a zoom key), takes `wn-text-icon` on that host: the icon
is 1em tall on the words' middle, so the host's box does not change. An icon in a slot of its own
takes `wn-glyph` (the icon at its own 14 px); a family icon key (`btn btn-icon`) sizes its own.
Under 12 px draw the heavier icon made for that size (`ICON_GEAR_BOLD`, `ICON_STOP_FULL`).
Icons that sit side by side draw one line. The app icons (`web/src/apps/icons.tsx`: the rail, the
Apps page) are one set: a 24 box, a line of 2, round caps and joins; the rail's own keys, the side
panel icon and a plugin's app icon (the icon of its `web.tsx`, its `icon.svg`) draw the same line.
On the rail a line icon reads that line whatever it declares (the rail's rule in `globals.css`: a
plugin the user installed); an app whose icon is a picture of its own (an `<img>`) stays a picture
(`tests/web/app-icon-line-guard.test.ts`). Source: the audit of 2026-12-09 on the user's data, when
6 of the rail's 13 icons drew a 1.13 px line beside 7 at 1.33 px, on every page.
A symbol that says a state or names a thing is an icon wherever it comes from: alone in an element,
held in a table of data or a prop, or before or after words. The mark that was there stays, drawn.
Beside words the icon sits in a span of its own,
`<span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span> Saved`; when the mark is the
only thing that says a state (done or failed, sent or received), the span says it instead of hiding:
`role="img" aria-label="failed"`. A direction beside words is the chevron in `wn-dir-mark` (`is-lead`
when it comes before the words, a back key): a key that goes somewhere in the app ("Open session",
"Back"); a link that leaves the app draws `ICON_ARROW_OUT`. Two kinds of word carry no tick: the copy
key's "Copied" (CopyButton's one word) and a status word a model hands on as text and its row colours
("Recovered"). Where no element can hold an svg (a `::before` or `::after`) the stylesheet draws the
mark as a mask of the icon's path, `var(--wn-draw-check)`, `-cross`, `-out` or `-hook` (globals.css;
the tick and the cross a little heavier than the icon, since such a mark is small), or a plain shape
with a border (an empty checkbox), never a typed `content` or a CSS escape of one.
`tests/web/typed-symbol-guard.test.ts` fails on each of these. A symbol that is words stays typed: a
key's name in a key hint, an arrow between two values ("main → dev"), a number's sign, a text diff's
minus, and text that is not the page's own (a log line, a value written into an imported note). The
guard lists each of those it cannot tell by shape, and the AI sparkle, with how many each file holds.

A strip taller than its tabs (the Notes page's 42 px column head) centres every key on its middle
line, tabs and the keys beside them alike; it never stretches them (the 26 px tab then sits at the
strip's top edge, 8 px above its "+", 2026-11-29). A slot that must reach the strip's edges says so
with its own `align-self`.

Tabs have one other look, `TabList tiles`: large square cards (an icon, a title and a line),
picked with the accent edge, a ring and a tint, for a choice between two kinds of the same thing at
the top of a form (the new task draft's Start task and Quick chat). Its keys and ARIA are the tabs'.

Which one: a switch acts at once, a checkbox waits for Save. Tabs change what panel shows; a
segmented control changes a value or a mode of the same content. A chip filters a list or picks
from many options that wrap; it is never a status label (that is a `.badge`). One of a few short
values inline is a segmented control; one of a few choices that each need a line of words is a
column of radios. Several of a list of items (rows, calendars) are checkboxes; several filters
over a list are chips.

Heights next to the neighbours: a 28 px segmented control or a 24 px chip sits in a toolbar beside
28 px tool buttons, on a phone too, where the control is the small one (keys of one line are drawn
at one height; only the tap grows); in a card's 34 px answer row there is no segmented control or chip (its choices
are the option rows of "The button family").

Controls that only mean something while a master switch is on (an Inbox Triage rule under the
Inbox Triage switch) sit in a `ControlGroup` that the master names with `aria-controls`
(`masterProps(id)`). While the master is off the group is a disabled fieldset: every control in it
is disabled and drawn off (an on switch or a ticked box is `--fg-muted` grey, never accent blue),
with one line under the master saying why. A control is never shown on when what it belongs to is
off. `tests/e2e/browser/choice-controls-dependent.spec.ts` walks every Settings section and fails on
a master that is off while a control it names is not disabled.

Every button and choice control keeps a visible 2 px `--accent` focus ring for the keyboard, at full strength (`tests/web/keyboard-ring-guard.test.ts`; a text field shows only its edge, above). A page's pick of tab,
filter or mode is kept with `usePageView` (`tests/web/view-memory-guard.test.ts`).

`tests/web/choice-controls-ratchet.test.ts` finds every tab, segmented control, switch, selectable
chip, checkbox, radio and disclosure built by hand (by `role`, `input type`, and `-tab`, `-seg`,
`-switch`, `-chip`, `-toggle` class names, plus stylesheet rules that draw one and every
`accent-color`), per file (`tests/web/choice-controls-baseline.json`); the counts only go down.

Source: the 2026-11-21 audit (14 segmented controls, 14 tab bars with five active-state names,
nine switches in six sizes, 49 native checkboxes with 16 `accent-color` rules) and the user on
round controls: "什么鬼东西都要是圆形的呀？所有东西都应该统一啊".

## Cards

- Anything that waits on the user is an `AskCardFrame` card (frosted glass, one decision per page:
  `needs-card-unified-ratchet.test.ts`).
- A notice is a `NoticeCard` (`wn-glass-frost`).
- **Every card and notice has a visible close: the one ×, `NoticeClose`** (2026-11-22, the user: "why there is
  no x so that i cna close"; 2026-11-23, of a question card over a chat: "能不能有办法把它 collapse"). `NoticeCard`,
  `PanelNotice` and `AskCardFrame` draw it from their `onClose`; a notice of its own markup puts `NoticeClose` at
  the end of its first line. Closing never answers: a state banner hides until its words change
  (`useNoticeDismiss`, `web/src/utils/notice-dismiss.ts`), a toast or receipt goes now, a card that waits on an
  answer hides or folds to one line and stays the task's (the notification center and Needs you keep it). Only a
  full-screen gate (sign-in) has none, and one card while what it shows is still on: the card that says voice is
  on while a press on its composer's voice keys would not land on them (`VoiceElsewhereCard`, over the full-screen sheets of a session, a file, a drawing and the Scratchpad and over the Draw dialog opened on a page, under every other dialog and the image and mail viewers; closing it would hide that the microphone is open,
  so its own "Turn off voice" ends it and the greyed card left has its ×; `OPEN_WHILE_ON` in the guard). A new card or notice is drawn by one of those parts, or its root class ends
  in `-banner`, `-notice`, `-toast`, `-alert`, `-callout` or `-receipt`, so the guard finds it:
  `tests/web/notice-close-guard.test.ts`.
- A card's text never hides what it asks: a question or why cut to its lines gets Show more /
  Show less under it, the one fold (`components/common/TextFold.tsx`); a thread card's own words are
  shown whole, never cut (`CardWords`); and a bare URL or path in it reads as a short label with the
  whole address as its tooltip (`AgentText shortLinks`, `RichMarkdown shortLinks`,
  `tests/web/markdown/short-link-labels.test.ts`, `tests/web/thread-card-words-guard.test.ts`). A card under
  460 px wide puts its box on a line of its own, with Snooze and pin under it at the right.
- Cards in one list share one corner radius and one padding: the ask card's, `--ask-card-radius`
  (`--radius-lg`, 16 px) and `--ask-card-pad` (12 px 12 px 8 px), defined in `globals.css` `:root`. The thread card, the thread
  review card, the approval card and the side question card read them; a new card in a list does too.
  (Notices keep their own frosted card, `NoticeCard`.)
- A card in the flow of a page or a list is filled with `--card-bg` (white in light, #1C1C1E in dark), never the
  page's `--bg` (black in dark: the card has no edge) nor `--bg-elevated`. `--bg-elevated` is a layer's: a card
  placed over the page (a popover, a hover card, the thread stack, a note over a document's text) or one on a
  tinted lane (a board column). Ratchet: the `cardBg` count in `tests/web/ui-standard-ratchet.test.ts`.

## Toasts

A toast (a notice that pops up and goes by itself) is allowed for only three reasons, and every
call names its reason in `toastReason` (`ToastReason` in `web/src/contexts/notifications/types.ts`;
the thread panel's, the board's and the content actions' toasts take the same field):

1. `failure`: something the person asked for did not happen, or only in part (a write refused, a
   key that did nothing). Error severity stays at least 15 s.
2. `out-of-sight`: news from where the person is not looking: background work that finished or
   waits on them (an ask, a reminder, a download), a change the app made on its own (a sort mode
   switched to Manual by a drag), or their own result landing out of view (a task saved where the
   filters hide it).
3. `undo-of-hidden`: the Undo of a change that takes its object out of sight: delete, complete,
   archive, remove, unpin, snooze, unschedule, clear the filters, hide a bar, a board card sent to another
   lane from a menu or the keys.

Never a toast for a create, move, resize, schedule, pin, tier change, reorder, sort, copy,
reopen or rename the person just made and can see where they made it, nor an "Undone" after an
Undo (what came back is on screen). Its Undo stays on mod+z: push it on the undo stack with
`result: 'visible'` (`web/src/undo/TaskUndoContext.tsx`), which shows no toast. A failure never
has the success severity. All toasts render as the one `NoticeCard` stack; no
view draws a toast of its own (the Sort view's inverted pill was removed). Ratchet:
`tests/web/toast-reason-ratchet.test.ts` lists every allowed non-failure toast by name.

## The chat transcript

- **The chat uses the panel's width.** The timeline and the composer keep the panel's plain
  gutter; no centred column, no wide margins around the composer (the user, 2026-11-22, by voice: "why did you make the margins around it so big",
  after a 496 px centred column shipped without his yes; a half margin after it was still too much:
  "change the margin right now"). A change to how wide the chat reads is his to pick first. A long code line scrolls in its block.
- **Chat text keeps the chat's own size (14 px today, the one size the scale has yet to name)**;
  h1 and h2 are `--font-size-lg` (h1 700, h2 600), a smaller heading is the chat text in bold;
  paragraphs and lists 8 px apart, list items 4 px. The reply's time is `--font-size-sm`, and so
  is the line under a sent message that says its state (Queued, Delivered, not sent yet, a failed
  send): one caption, sentence case, muted, right-aligned to the bubble's edge, 2 px under it; only
  a failed send is red (`tests/web/message-state-line-guard.test.ts`).
- **A row is one line or two** (the user, 2026-11-11); a message card, a thought row or a tool call whose
  words are cut shows its chevron at rest (`components/sessions/cut-cue.ts`), a row that shows all of them only on hover. The
  turn's "Worked for" line is `--font-size-md` secondary grey with a 16 px chevron in `--fg` and a hover fill,
  no box and no rule.
- **A line that crosses a conversation with words in its middle is one look** (a fork, a stretch
  left out, an earlier session, an engine switch, a compaction, a topic's time and Walnut's line
  there): `--font-size-xs` weight 500 `--fg-muted` words between two 1 px rules of `--border`,
  10 px apart; a stretch left out is dashed. Words to press on such a line (Show earlier messages)
  are a rank above: `--font-size-sm`, `--fg-secondary`. On a phone the words of every such line
  are `--font-size-sm`. 2026-12-26, measured: the compaction line
  drew 12 px weight 400 between `--border-strong` rules, 12 px apart, and the two topic lines
  12 px (`tests/web/words-line-guard.test.ts`).
- **One condition is one notice.** When the panel shows a notice with its action (the folder-gone
  notice), a row that failed for the same reason says so in a line and does not repeat the action.
- **Nothing starts under a header.** The history's scroll stops clear the glass header; where its
  top is a hard edge (a notice, a split's Chat bar, a strip in flow), a jump stops 12 px below it.
  A history that needs room on its left (the question map, a thread page's sliver) names it in
  `--history-left`.

Source: the UI audit of the user's own chats, 2026-11-21 (lines of 120 characters, a turn line
that "reads like a grey footnote", notices cut with no way in, the VP chat's folder-gone notice
twice). `tests/e2e/browser/chat-reading.spec.ts` measures that the chat fills the panel, the scale, the turn line, the
one notice and the split's first row; `step-row-lines.spec.ts` checks the cut-row cue on every row
kind.

## Overlays: menus, popovers, hover cards, tooltips, dialogs

Every surface that floats over the page is one of five classes in `web/src/styles/overlay-family.css`,
and closes through one hook. Its own CSS keeps only its size, padding and content layout.

| Kind | Class | Look | Closes with |
|---|---|---|---|
| Menu (a list of rows) | `wn-overlay wn-menu` | solid raised surface (`--overlay-glass-bg`), 1 px `--overlay-border`, corner `--overlay-radius` (12 px), `--overlay-shadow`, 4 px inside, rows at `--overlay-row-radius` (8 px), layer `--z-menu` | `useOverlayLayer` (Escape closes only the top layer; an outside press closes and its click is swallowed), placed by `useMenuPlacement` |
| Popover, flyout, hover card, chart readout | `wn-overlay` | the same frame; its own padding | the same |
| Dialog panel | `wn-dialog` over a `wn-scrim` | the same surface at `--dialog-radius` (16 px); its words and keys stand `--dialog-inset` (22 px) from its two sides: the panel pads by it, or each part of a panel that pads nothing does (`tests/web/dialog-inset-guard.test.ts`; a viewer, a reader and a palette are other kinds, listed there); header `wn-dialog-head` (title, then ONE `wn-dialog-close` at the right, drawing `{ICON_CLOSE}` from `web/src/components/common/Icons.tsx`), the key level with the title's first line (a head whose title wraps, or has a line of words under it, is `data-fit-top`) and as far from the right edge as the head's first part is from the left; a dialog with no head hangs the key as far from the right edge as the dialog pads its sides, level with its first line, which leaves the key its room (`tests/web/dialog-head-guard.test.ts`); a dialog named by words holds its title in `app-modal-title` (15 px, weight 600, line 1.4), in its head or at its top when it has no head (a question, a dialog whose top row holds a field), and never sets a size or weight of its own (`tests/web/dialog-title-guard.test.ts`; a viewer's bar naming a file or a folder, a pane's head, a reader and a palette are other kinds, listed there); the sentence under the title that says what the dialog is for is `wn-dialog-lede` (13 px, line 1.5, `--fg-secondary`, a confirm's message's look; the dialog's own class only places it: `tests/web/dialog-lede-guard.test.ts`), footer `wn-dialog-foot` (buttons right-aligned, 8 px apart; its keys of words are the family's key at its own size, `.btn`, 34 px, never the small key of rows and popovers: 2026-12-26, four dialogs drew 28 px keys beside eighteen at 34 px, `tests/web/dialog-foot-key-size-guard.test.ts`) | `useModalOverlay` (Escape, scroll lock, nesting; a dialog opened over a popover owns Escape) |
| Scrim | `wn-scrim` | `--overlay-bg` (30% black light, 50% dark), layer `--z-modal`; an image viewer keeps its dark stage | the dialog's |
| Tooltip | `wn-tip` | dark in both themes (`--tip-bg`), corner 8 px, 12 px text, one line, layer `--z-tooltip` | hover and focus |

- Menus and popovers stay SOLID: rows were unreadable through WebKit glass (2026-11-04,
  `overlay-glass.css`); only the overlays in `GLASS_OVERLAYS` (`tests/web/overlays-opaque.test.ts`)
  add `wn-glass`, which then owns the material while `wn-overlay` keeps the corner and the layer.
- Layers come only from the tokens (`--z-sheet`, `--z-modal`, `--z-menu`, `--z-plugin-dialog`,
  `--z-tooltip`), never a number of its own.
- A surface drawn in place (not portalled) that floats over its neighbours is a member too: it wears
  the family class. A surface beside the user's work rather than over it (the selection's quote bar)
  is a `passive` layer: Escape is still the layer's, the page's shortcuts keep working under it.
- A pointer menu opens rightward and down from the pointer, and flips only where the window has no room.
- A list cut by its height cap fades its foot while rows are below it (`useMoreBelow`, `data-more`).
- Wherever a task is drawn with its leader or its workers (the Leader pill's list, the Worker
  pill's list, the workers line under a session's chat, a task's Parent and Subtasks rows, a board
  card's open subtasks), every row ends in the unlink key (`TeamUnlinkButton`, the family's
  `.btn.btn-icon.btn-sm.btn-danger`), drawn at rest and never only under the pointer (the user,
  2026-12-01, on a worker's list of 37 rows with none: "it shodl show clealrly unlink icon in
  current task also in leader of the workder so that I can unlink"). A task row with its own menu
  keeps the way out in that menu; the Org page's list stays minimal and has none. A new source that
  reads a team fails `tests/web/team-list-unlink-guard.test.ts` until it is placed.
- `tests/web/overlay-family-ratchet.test.ts` finds every overlay from the source (portals, nodes put on
  `<body>` by hand, floating surfaces drawn in place) and counts, per file, the ones off the family,
  without a close hook, with a hand-written Escape, with a frame of their own (CSS or inline), drawn in
  place off the family, and tooltips without `wn-tip`; the counts only go down. It also fails on the
  CSS of a floating surface no component draws any more.
  `tests/e2e/browser/overlay-family.spec.ts` opens a list of them on the page and checks the window
  edges, the corner, the layer, Escape and an outside press.

### Big menus

A menu of eight or more rows of different kinds (the task and session ⋮ menus, the composer +
menu, a long right-click menu) has one shape (`web/src/utils/menu-shape.ts`):

1. **Everyday rows first**, with no rule between them (snooze, details, Status, Pin to).
2. **The rest is named**: collapsed groups (`KebabGroup`: icon, name, a short hint of what it holds,
   the chevron) or a section under a heading (`MenuHeading`, `.wn-menu-heading`: sentence case,
   11 px weight 600, `--fg-secondary`, the one heading look of every menu; a ContextMenu `section`
   row draws it too). Every menu's section name is it, small menus and pickers too, never a class
   of its own in capitals (2026-11-26: the mode and model pickers said PERMISSION MODE, MODEL and
   EFFORT; `tests/web/menu-heading-look.test.ts`). A heading names its section, so there is no rule
   right above it. A menu that
   acts on two objects heads each one's section with its name (the session menu: Session, Task).
3. **Rare rows sink** into the group they belong to (Move to Background and Add to topic in Move &
   transfer), and the group's hint names them in two to four words, since it sets the menu's width.
4. **Danger rows last**, alone under one rule, named for what they delete ("Delete task").
5. **At most three bare rules** between sections (the danger section's not counted), **at most 16
   first-level rows** with every group closed.
6. **Every row that opens more** (an inline group, a flyout, a picker) ends with the one
   `DisclosureChevron` at its right edge; no drawn arrow glyph (▶︎, ▸, ▾, ›). A setting row's value
   chip (`ContextMenuItem.value`) keeps its caret (a `MenuCaret`).
7. Rows are the one menu row (6 px 12 px, icon and words 8 px apart, 12 px words, `--bg-hover` under
   the pointer and under the keyboard's highlight: the same light grey in every menu, the user's pick,
   2026-12-15, with blue left to the current value, the Picked row's name;
   `tests/web/menu-row-family.test.ts`; the shared context menu also rings the row a key moved its
   highlight to, never the pointer's; a row that holds the keyboard's focus is that grey with the
   2 px `--accent` ring inside the row, by the family's one rule in `overlay-family.css`, never the
   browser's own ring, the text colour's or a ring outside the row, which a menu clips). Its height and words size come from the family (`--overlay-row-height`,
   `--overlay-row-font`), the same in every menu: 30 px, and 44 px for a finger on a phone, never a
   menu's own (2026-11-26: at 390 wide the ⋮ menus' rows were 44 px and the others 30 px, and the
   Display, mode and model menus drew 13 px words; `tests/web/menu-row-family.test.ts`). **Every row is one drawn icon and one line of words** (the user, 2026-11-23, on the +
   menu's boxed @, / and ···: one icon, one text, no box): the icon slot holds an icon from
   `Icons.tsx` ("Menu row icons"), never a typed character (@, /, arrows, quote marks, #) and never
   an outlined cap. No action row goes without its icon either (2026-11-26: the phone's session
   rows, a narrow header's "..." rows, the sync rows and the board card menu drew only words): the
   phone and desktop session menus share one row (`SessionMenuRow`), and a row that stands in for a
   header button (a header's More menu, the session header's "...") shows that button's own icon
   (`MirroredIcon`); one that stands in for a chip of words only (Terminal, Board) names its own
   icon (`HEADER_ITEM_ICONS`), and a flyout's own action rows (Pin to's "Customize menu…" and Done)
   draw one like the rows above them. Only an info line, a pick list's option, a row led by its switch and a group of
   chips draw none. The Display panel (Filter, Layout) uses the same heading and chevron.

ContextMenu has 2 and 4 by construction (`normalizeContextMenuItems`). `tests/web/menu-shape.test.ts`
checks the rules, finds every menu surface from the source (a new one must be classified), and the
long item builders run the check in their own tests; `tests/web/menu-row-icons.test.ts` finds every
menu row icon slot from the source and fails on a typed character; `tests/e2e/browser/big-menu-shape.spec.ts`
measures the hand-built big menus as drawn, icons included.

## Empty, loading and unavailable states

Every place with nothing to show is `EmptyState` (`web/src/components/common/EmptyState.tsx`, its
look in `components/common/empty-state.css`), or its two forms `LoadingState` and `UnavailableState`.
Never a `*-empty` / `*-loading` class with its own type, colour or padding, and never a bare
"No ..." or "Loading..." line: `tests/web/empty-state-ratchet.test.ts` counts both per file.

- **Words:** a title that says what this place is and why it is empty ("No messages yet",
  "No tasks match ‘foo’", "Loading events…", "Couldn't load tasks"), then at most one hint
  sentence: the next step, or what still works ("New messages you send still work."). Loading
  says what loads. A failure says it failed and why, never as an empty list. A raw error (a file
  name, "HTTP 502") goes in `detail`, never in the hint: it shows when it reads as a plain sentence
  and folds behind "Details" otherwise. A failure's icon is the root warning colour everywhere.
- **One next step** when the place has one: Clear search, Retry, the first create, with no "+"
  glyph. A `.btn` at `pane` size, `.btn btn-sm` in a section or row (`btn-primary` only for a
  page's first setup, as Mail with no account; a reader's New note stays grey); a rare second one beside it.
- **Three sizes, one look:** `pane` for a whole pane or reader (centred, 32 px icon, 15 px title,
  13 px hint), `section` for a list, panel or card body (centred, 20 px icon, 13 px title, 12 px hint),
  `row` for a line in a list, menu, picker or form (left, no icon, 12 px). Muted text, no box, no
  border, no fill. Inside a Settings group (a form of 44 px rows) a state is drawn as one such row: left,
  13 px, the row padding and hairline (`empty-state.css` does it; never a class of the pane's own).
- An agenda or grid that stays usable when empty gets a `row` state above it (no events, still
  loading, or a calendar that could not be read, with Retry), never a silent empty grid.
- **Never over a row without saying why it is there.** A state that says nothing matches stands
  alone only when the list draws nothing. When the list still draws a row past its filters (the
  task that is open, one just created), the state is one `row` line whose hint names why that row
  is there ("The task you opened stays in view.") and keeps the way out (Clear filters, Show)
  (2026-11-29, the user, of "No tasks match these filters" above a Needs you row: "既然显示了 no
  task message，为什么下面还有一个它"). `tests/web/todo-empty-beside-row-guard.test.ts` reads every
  empty state of the home task panel.
- A line that only looks like a state (a button's "Loading…", an option "No limit") carries
  `empty-state-ok` in a comment on that line.
- A ring or an icon that turns while something is going on turns one way: `animation: spin
  var(--spin-time) linear infinite`, the keyframe and the pace (0.8 s) set once in
  `styles/motion.css`. Never a keyframe or a pace of its own (2026-12-21: 24 keyframes that were
  the same turn, at eight paces from 0.6 s to 1.5 s). `tests/web/spin-guard.test.ts` holds it.
  Under Reduce Motion a turn outside the ring's family slows to the ring's pace (2.4 s), or
  stands still where a still form says the same; its own rule says which, never nothing
  (2026-12-21: three turned on at full pace, and one stopped except under the pointer).
- The ring that turns, drawn by a border, is one ring, `wn-spinner` (`styles/spinner.css`): a
  faint track with the accent on top, 12 px with a 2 px line beside words. Its other sizes are
  words of the family, each with its place: `wn-spinner-sm` (10 px, 1.5 px line) in a pill, a
  chip, a key or a line of small words; `wn-spinner-md` (16 px) where a key's icon or words
  would stand; `wn-spinner-lg` (20 px) for a panel's state; `wn-spinner-fill` for the loading
  state's icon slot. `wn-spinner-own` draws it in the words' own colour with a gap, inside a
  pill or key whose fill is not the page's. A place's own class beside it adds only where the
  ring stands (a margin, a position): never a size by an inline `style`, never a ring rule of
  its own (2026-12-21: twenty rings in ten sizes, and a 32 px ring beside small words where the
  inline size was forgotten). Under Reduce Motion the ring turns three times slower; a place
  with a still form of its own stops it, in a rule that names the family too
  (`.wn-spinner.fr-spinner`). Where a rule colours every border in its reach (a card greyed
  after an Acknowledge), the family answers it in `spinner.css`, so the ring keeps its gap
  (2026-12-21: it drew a flat faint circle there). A ring the class cannot reach (a
  pseudo-element) takes the family's sizes by hand and is listed in
  `tests/web/spinner-guard.test.ts`. A wait is this
  ring, never an arc an SVG draws nor a refresh arrow that turns beside words (2026-12-21:
  Settings' `SpinnerGlyph`, the mic, the voice key and the plugin chip each drew an arc of their
  own; the diff toolbars, the notes palette and the session banners turned a refresh arrow).
  What else turns is the icon of a key while its press works, or a glyph of a set (the thread
  status word), each listed in the same guard with why.
- The linear bar that shows how much is done or used (a download, a share of the whole, a round's
  progress) is one bar, `wn-meter` (`styles/meter.css`): a 6 px track with round ends on
  `--bg-tertiary`, 4 px with `wn-meter-sm` inside a line of text, a table cell or a card's head,
  and one fill in the accent, `wn-meter-fill`. A bar's own class keeps only its width and where
  it stands. A bar of several states (a workflow's done, failed and running parts, the board's
  done share) colours its own parts. 2026-12-26: nine bars each drew their own track, three on
  the hairline's colour, and the board's Sort mode filled its bar with a blue to green gradient;
  `tests/web/meter-family-guard.test.ts`.

## Status labels

Why (2026-11-21, the user, of the pill-shaped controls): "什么鬼东西都要是圆形的呀？所有东西都应该统一啊"
(why must everything be round? everything should be consistent). Task rows read as a list of tags:
blue, violet and grey pills, dashed boxes, a violet "12 workers" beside a red "3 need you", each
drawn by its own class (565 class names, 155 looks).

- A state is a dot and a word (`NoticeStatus`); a task's state icon is its phase glyph
  (`phaseIcon`, `web/src/components/common/Icons.tsx`). A count, a tag or a kind (Worker, Leader, Trigger, Cron, a pull request, a source, Beta) is the one `.badge`
  (`web/src/styles/badge.css`, class list from `badge()` in `web/src/components/common/badge.ts`).
  Settings' `SettingsTag` follows it: a state tone (success, warning, error: Ready, Needs setup,
  Failed) draws the dot and word, neutral and accent (Built-in, Recommended) the badge.
- One look: 18 px tall, round (`--label-radius`, a capsule; a circle at one digit; `badge-long`, a time or a sentence, 4 px: standard "Shapes"), padding 0 6 px, 11 px
  weight 500, normal case. A member class keeps only its place (flex, margin, max-width), never a
  fill, words colour, edge, corner, padding or type size.
- Four tones from tokens: neutral (default, a grey tint, `--fg-secondary`), `badge-accent` (on, yours,
  Focus, a passing or open pull request), `badge-warning` (soon, running, pending), `badge-error`
  (failed, stopped, overdue). `badge-alert` (solid `--error`, white figure) is only the count of what
  needs the user: the Org list's thread count, the bell, a rail app's count. Forms: `badge-count` (a
  number, square at one digit), `badge-paused` (dashed, no fill: switched off, or shown and never
  acting: every trigger paused, another person's pull request, an imported session).
- The one exception to the size: a count on a rail icon (`badge-corner`) is 16 px with 10 px figures
  and a ring, so the 20 px glyph under it still reads. A dot with no words (a mark on an icon) stays
  round: it is a dot, not a label.
- On a line of words (a status card's meta line, "Marina · Leader · 1"), a badge reads as one more
  word: no box, grey unless its tone carries news (badge.css does this; members do nothing).
- One mark per place: the bell shows its count, or a dot when there is no count, never both.
- Reading order on a task row: the title, then where it lives (tier and project, as words), then its
  kinds (Trigger, Cron, pull request, tags, Worker, Leader), then its state (start, due, until, limit),
  with the needs-you mark on the row's left (its state icon and dot). Narrow columns fold each kind to
  its letter (`data-short`, `row-pill-fit.css`), except a search result's second line, which wraps
  and keeps the words.
- `tests/web/ui-standard-ratchet.test.ts` counts `ownLabel`: a `*-badge`, `*-pill`, `*-chip` or `*-tag`
  rule that paints its own fill, words colour, edge or corner; a rule that restyles `.badge` for
  one place; and a `*-count`, `*-state`, `*-role`, `*-kind`, `*-new` or `*-status` rule that draws a
  box (fill or edge, and a corner short of a circle). Its per-file count only goes down.
- Text a badge may cut goes in a child element (`<span>`): a flex box draws no ellipsis on bare
  text (`.badge > *` ellipsizes).
- **Only a Working task's status glyph moves**: it breathes (opacity 1 to .55 and back, 2 s, CSS only,
  no JS timers) and is still under `prefers-reduced-motion: reduce`. Rule: `.task-working-pulse` in
  `web/src/styles/globals.css`; guard: `tests/web/working-pulse-guard.test.ts`. iOS does the same and
  respects Reduce Motion.

## Text that does not fit

One rule for every list row, tree row, card and header (`web/src/styles/text-fit.css`):

- **The words that tell one item from another never cut.** A task title, a person's or agent's
  name, a mail subject, a notification's title and a card's summary are `.wn-title`: they wrap onto
  as many lines as they need. Never `text-overflow: ellipsis` or a line clamp on them.
- **Only secondary metadata cuts**, and it gives up its room first: a project, a source, a router
  reason, a chip's label are `.wn-meta` (one line, shrinks before anything else, its full text shown
  on hover in place by `utils/truncation-peek.ts`).
- **Times, counts, icons and buttons are `.wn-fixed`**: never cut, never grow, and never take a
  title's line; when a row is narrow they move under the title, never squeeze it.
- A view never writes its own ellipsis or clamp on a title class: `cutTitle` in
  `tests/web/ui-standard-ratchet.test.ts` counts those that exist today (they only go down), and
  `tests/e2e/browser/text-fit-scan.spec.ts` measures the main screens at 1512, 1280 and their
  narrowest column and fails when a title is cut.
- **A row grows with its title.** A row that holds a `.wn-title` has a floor (`min-height`), never
  a `height`. In a column flex box that can run out of room (a list that scrolls, a capped menu)
  the row also says `flex-shrink: 0`, or the box says it for all its rows
  (`:where(.box) > * { flex-shrink: 0 }`): a flex item with a floor is shrunk down to it, and the
  title's second line is then drawn over the next row (2026-12-13, Home's Recent tab in a narrow
  panel). `tests/web/title-row-grows-guard.test.ts` reads the JSX and the stylesheets, and the scan
  above also fails when a title is drawn outside its row.
- **The one exception is one-line chrome** whose room is fixed by design (a tab in a tab strip, a
  file path bar, a breadcrumb, a toolbar's current-item label, a key's own label, and a calendar
  chip, which is as tall as its event lasts): there a name may cut, the full text
  shown on hover, and the cut says why on its own line, `text-overflow: ellipsis; /* meta: <why> */`
  (the ratchet skips only marked cuts). A list row, tree row, card or header is never chrome.

Why (2026-11-21, the UI audit on the user's own data): task titles in the task panel and search
results lost the part that tells tasks apart while the small icons and time beside them kept their
room; Org names were cut at every tree level while right-edge counts stayed.

## Panes

- **An empty area says what it is for.** A pane with nothing open shows its title and the one next
  step (a hint, a button), or the panes reflow so no blank half of the window is left.
- **The next step sits next to the choice.** A form or draft keeps its choices right above or beside
  the field or button they lead to, never hundreds of pixels away.
- **Width goes by content.** A list whose rows are cut never sits beside an empty reader or an empty
  form at its full width: the list takes the room first, the empty pane shrinks to its content.
- **The bars of the views beside the chat are one bar.** On a desktop each is `--split-bar-h`
  (43 px) tall, with a key in it or not, so the line under it meets the line under the chat's bar:
  its block padding is at most `--split-bar-pad` (7 px: a 28 px key fills the bar exactly), never
  8 px. The Changed view's toolbar breaks onto two rows in a column of 1280 px or less: its title
  row is the bar, with the line under it 43 px down, and the comparison row is a strip under that
  line. A view's name (Board, Threads, Inbox, Changed, VS Code, Web, an App's name) is
  `split-bar-title`: 13 px, weight 600, set once in `globals.css`. A bar that names a file or a
  folder writes it in mono (the terminal) or as crumbs (Files). What stands right under a bar (the
  Web view's port strip, the Changed view's comparison row) starts at the bar's own left inset,
  12 px.
  Guard: `tests/web/split-bar-guard.test.ts`; in the browser `tests/e2e/browser/split-bar.ts`.
- **A seam between two panes draws one line under the pointer.** The handle that resizes two panes
  side by side draws nothing of its own at rest (the panes' hairline stays); pointed at, focused or
  dragged it draws 3 px of the accent at half strength down the seam, and nothing else: never a
  band, a line at full strength or a grip pill. The line is one rule in `globals.css`; a handle
  joins it and, when it is not a box of no width on the seam, says where the seam is in it with
  `--seam-line-left`. A full-screen sheet's edge and the notes table's column handle draw the same
  line themselves; a dialog's edge keeps the 2 px of the outline it draws while dragged. Between
  two panes one above the other, a seam with no grip draws the same line lying down
  (`--seam-line-top`), and a bar with a grip answers the pointer one way, by two rules in
  `globals.css`: its grip one step darker (`--fg-secondary`) under the pointer, the accent while
  dragged, and no fill on the bar (the reader's divider, a band, steps its band too). At rest
  every such grip is one bar, 32 by 3 px of `--fg-muted` at 0.3, by one rule there; a bar's own
  rule only places it.
  Guards: `tests/web/seam-line-guard.test.ts`, `tests/web/grip-bar-guard.test.ts`.

## Page grounds

Two grounds (2026-11-29, the user, picking plan A on the UI audit's card: "方案 A：都用灰底白卡"):

- **A page made of cards** (Apps, Settings, Agents, Commands, Routines) is grey with white cards:
  the ground `--page-ground` (#F5F5F7, dark #1C1C1E), each card a `.page-card` (`--page-card-bg`
  white with a `--page-card-border` hairline; dark one step lighter, #2C2C2E, no edge; corner
  `--radius-lg`, `--card-shadow`), its content centred at 880 px (`CardPage`; wide rows 1040 px,
  `CardPage wide`, the Apps page's width), its muted text `--page-muted` (4.85:1 on the dark card,
  where `--fg-muted` reads 4.27:1). Draw it with `CardPage` (`components/common/CardPage.tsx`,
  `styles/card-page.css`); a full-bleed page with its own scroller paints `--page-ground` itself
  (Apps; Settings' pane reads the same tokens).
- **A page you work in** (Home, Org, Notes, Mail, Calendar, Tasks, Memory, Passwords, a session)
  keeps the white `--bg`; its cards stay `.card`. A dialog over a card page keeps `.card`.
- Guard: `tests/web/page-ground-guard.test.ts` names every page the router draws as one or the
  other (a new page fails until named), and fails on a card page that skips the ground or draws
  the white page's `.card`. Source: the audit at 1512 px on 2026-11-26, when Apps and Settings
  were grey with white cards and Agents, Commands and Routines white with bordered cards at the left.

## Page heads

One look for the title of a page, the title of a pane and the key that makes a new thing. The type
lives only in `web/src/styles/page-head.css`; a view sets only the margin, padding or line height
around it.

| Part | Where | Look |
|---|---|---|
| Page title | `.page-title` on the page's `h1` (`PageHeader` writes it; a Settings pane, an app's detail and a plugin's page wear the class) | `--font-size-2xl` 20 px, weight 700, `--fg` |
| Line under it | `.page-subtitle` | `--font-size-md` 13 px, `--fg-muted` |
| Pane title | `.pane-title`: the list column of a split view (Org, Notes, Memory, Settings, Passwords, Scratchpad), a sheet's head (Board), the calendar's dates | `--font-size-xl` 17 px, weight 600, `--fg` |
| Section title | `.section-title` on the `h2` over a section of a page (the Apps page's sections, the Agents page's groups, the plugin page's "Build it yourself") | `--font-size-xl` 17 px, weight 700, `--fg`; above a card's 15 px title, under the page's 20 px |
| Pane head | `.pane-head`: the head of a list column that carries its pane title, at the top of the left pane of a split view (Org, Notes, Memory, Settings; Passwords' brand and its list), and a column's top bar with no pane title (the Tasks page's toolbar and its Projects label; Mail's folder head, its search bar and, in a narrow window, its back bars). A main key or a search that stands in a pane head is the small one (`.btn-sm`, `SearchField small`: 28 px) | the shell's header row continued: as tall as the sidebar's header (`--shell-head`, 42 px) and ending on a 1 px line as it does, drawn (`is-lined`: Notes, Memory, the Tasks toolbar and Mail's bars, where a bar ends on that line across the page) or not; the title's line and the 28 px keys centred on that row, so every pane's title stands level with the brand and with the other pages' titles; a title that wraps grows it; the search under it starts 8 px below (a head whose title has a line under it, `data-fit-top`, ends on its own padding: Passwords' list). A view sets its head's sides and what stands in it, never its height, row or line. On a phone the family does not apply: each page's phone rules hold |
| New key | `NewKey` (`components/common/PageHeader.tsx`): `.btn.btn-primary`, a drawn plus (Mail's drawn pencil), its words in sentence case | on the page title's line, at the right (`PageHeader`'s `action`); in Mail, at the head of its folder column, where it is the small key (`.btn-sm`, 28 px) as every key in a pane head; the family's on look (`aria-pressed`) while the box it opened is open (Routines); a key whose form takes its place leaves the head while the form is open (Agents, Commands); 44 px on a phone |

- A page has at most one New key, and it is the main key of the page. A pane head's own create
  (Notes' new note, Passwords' new item) is an icon key (`.btn.btn-icon`) beside the pane title.
- No create key shows a typed "+": the plus is drawn (`ICON_PLUS`), and the words are sentence case
  ("New agent", "Add host"), on a page, in a menu or in a dialog. They start with New or Add, never
  the bare name of the thing (2026-12-26: the Tasks page's key said "Task";
  `tests/web/create-key-words-guard.test.ts`).
- A centred card that stands alone on an empty screen (a sign-in, an unlock, a first run) is not a
  page head and keeps its own heading.
- On a phone the top bar names the page, every page (`pageNameOf`,
  `web/src/components/layout/page-name.ts`: an app's title, else the routed page's name; never
  "Walnut" for a page that has a name). A title that is the page's name wears `.page-name`, and
  `page-head.css` keeps it for screen readers only there: the page never says its name twice. Its
  sentence and keys stay, the New key at the end of the sentence's first line.
- On a phone a page whose head is a search (Home, Mail, Settings, Memory, Org, Notes) has one search
  row, `.page-search-row` (`page-head.css`): 8 px under the bar, 16 px in from each side of the page,
  the field growing, the page's own keys in that row at 44 px, 4 px apart,
  and no line under it at rest (a list that scrolls under it may draw its edge). No key sits on a row of its own between the bar and the search (a pane
  head whose title the bar now says puts its search in the head instead). Guard:
  `tests/e2e/browser/phone-shell.spec.ts` ("a page whose head is a search keeps one row"), which
  measures every page the drawer and Settings' list open. Source: the audit at 390 px on
  2026-11-27, when the field sat 7 to 52 px under the bar, 11 to 28 px from the sides, and Org and
  Notes put two 28 px keys on a row above it.
- Two bars of Home are no pane heads (the task panel's toolbar is an overlay over its list; a
  session panel's header has two rows) but stand on the same row: each pads its top by
  `--shell-head-pad`, so the toolbar's keys and the header's first row (its tools; a draft's title
  row) are centred where the sidebar's header row is. In Home's strip and the Ask Walnut slot a
  session header of one row (a pending panel's; a draft's alone) pads its bottom by the token
  too: it is the shell's row whole and ends on the sidebar's line; the slot's frames with no
  header hold their menu key in the same spot. Guard: `tests/web/pane-head-guard.test.ts`
  and `tests/e2e/browser/pane-head-row.spec.ts` (the session header's tools stood 5.5 px under
  that row, 2026-12-21).
- Guard for the pane head: `tests/web/pane-head-guard.test.ts` (every pane title that names its page, and every
  `h1` pane title, stands in a `.pane-head`, the Board's sheet aside (`NOT_A_COLUMN`); only
  `page-head.css` draws it, from the token the sidebar's header reads; no rule that ties or outranks
  it sizes a head), and in a browser `tests/e2e/browser/pane-head-row.spec.ts` with
  `passwords.spec.ts` and `mail-app-design.spec.ts` (each head against the shell's header, where
  its column starts included; the Tasks page's toolbar stood 49 px tall and its line 7 px under
  the shell's, Mail's two bars 53 px and theirs 11 px under, 2026-12-21).
  Source: the audit at 1280 px on 2026-12-21, when the title's words were centred 20 px down in
  Notes and Memory, 25.5 in Org, 26.5 in Passwords and 28.5 in Settings.
- Guard: `tests/web/page-head-guard.test.ts` (every `h1` in the console and the shipped plugins is a
  page or pane title, no other stylesheet sets their type, no typed "+" or Title Case create key;
  every routed page has a bar name, every title that is a page's name is a `.page-name`, and no
  other stylesheet hides a title). Source for the phone rule: the audit at 390 px on 2026-11-26,
  when the bar read "Walnut" on Org, Memory, Agents and Commands and five pages wrote their name
  again under it.
  Source: the UI audit of 2026-11-26 on the user's data, when page titles came in five sizes (28,
  26, 24, 22, 20 px), pane titles in four sizes and two weights, and the New key three ways.

## Words

Why (2026-11-21, the UI audit on the user's data): the composer showed "Bypass", "btw" and "Note"
in one row with no word on what each does; the side chat was "btw" on its button, "Side thread"
in the + menu and "Side threads" in its own header, beside the user's Threads; Settings said "Bar
chips" and "org_send". `tests/web/ui-words-ratchet.test.ts` counts what breaks the rules below
(per file, in `tests/web/ui-words-baseline.json`), and the counts only go down.

1. **One name per concept**, the same on every screen:

   | Concept | Say | Never |
   |---|---|---|
   | a unit of work on the board | task (subtask under it) | todo, ticket, job |
   | an agent run on a task | session | conversation, agent run |
   | one subject of the user's requests to a node | thread | topic (a topic is a group chat with members, its own thing) |
   | a question asked beside a session, kept out of it | side chat; its button and header read "btw", the session note's "Notes" (the user's names, 2026-11-23) | side thread |
   | a task's states | Needs you, To read, Working, Waiting (one task: Waiting or Snoozed), Not started, Completed | Need action, Needs action, Needs attention, Done (for a task) |
   | a thread's groups | Needs you, Waiting, Closed | |
   | the machine Walnut's server runs on | This Mac, else its host name | local, `__local__` |
   | shipped with Walnut | Built-in | Builtin, builtin |

2. **A control's label says what happens**: a verb and its object ("Mute for 1 hour", "Send in
   split view"), never a bare noun, an abbreviation or an inside name ("Quiet 1h", "Bar chips").
   A pick in a menu that changes how something behaves says what it does in a few muted words on
   its own line or at its right (the permission-mode menu).
3. **Every icon-only button has an `aria-label` or a `title`** that says what it does.
4. **Two counts side by side say what each counts** ("49 open", "155 waiting"), or one of them goes.
5. **No tool, field, file or engine ids in UI text**: no `snake_case` names (`org_send`), no model
   ids (`opus-5-5`), no config keys. Name the thing; a raw value the user must type or copy stays in
   `<code>`.
6. **Times read as a person says them**: one format in one list ("until today 1:30 AM", "until
   Nov 30, 6:00 PM"), the same clock (12 or 24 hour) everywhere, a duration in words ("1 hour").
   One module writes every point in time, `web/src/utils/time.ts`: `timeAgo` for an age ("6d ago",
   long "6 days ago" in a sentence), `clockTime` ("9:40 PM"), `dayDate` ("today", "Nov 20",
   "Nov 20, 2025"), `pointInTime` ("today 9:40 PM", "Nov 20, 9:40 PM") and `fullTime` for a hover or
   a reader's head ("Fri, Nov 20, 2026, 9:40 PM"). A 12-hour clock, no seconds, no leading zero,
   the year only when it is not this year. Why: the 2026-11-27 audit counted eight ways on the
   user's data ("Nov 20, 2026", "09:40 PM", "11/17/2026, 6:05:45 AM", "built 2026-11-27").
   `tests/web/time-words-guard.test.ts` fails on any other way of writing a date in web/src.
7. **Plain English, sentence case** for labels and buttons ("Clear all", not "Clear All"); no
   em dashes.
8. **A setting is a label, a control and at most one short help line** (120 characters, about two
   lines). A settings panel holds settings, never a page of explanations: the why goes on the row's
   hover or in Settings' own page for it (2026-11-21, the user on the Org settings panel, a switch
   under two paragraphs and a four-point list: "the setting is shit", "no taste"). An experiment's
   line is its `summary` in `src/core/experimental.ts` (its description is the hover); the drawn
   length of every pane's help lines is checked by `tests/e2e/browser/settings-help-short.spec.ts`.
9. **Words that say something is going on end in one mark** ("Saving…", "Loading…", a field's
   "Search notes…"): the ellipsis character, one character, never three periods. The one other
   area is the Settings panes and the Apps page's plugin cards: they hold no symbol (their rule of
   2026-09-23 counts the ellipsis character with the dashes and arrows), so there the same words
   end in three periods, and the keys of a host problem ("Retrying...", "Checking...") end in
   three periods on every screen, as Settings > Hosts writes them. Why: the 2026-12-20 audit found
   one word both ways ("Checking" 36 and 25 times) and both on one screen, a session's
   "Loading..." badge over a history's "Loading…". `tests/web/trailing-dots-guard.test.ts` holds
   the line between the two areas.
10. **Words in capitals are drawn one way**: 11 px (`--font-size-xs`), weight 600, letter spacing
   0.04em, in `--fg-muted`, declared by the rule that sets the capitals (a section's label, a
   rail's title, a table's head, a form's field title, a small tag). Why: the 2026-12-24 audit
   counted 82 such rules drawn 38 ways, with twelve trackings (0.02em to 0.08em, 0.3px to 0.8px)
   and four weights; on Home the task panel's tier separator, its pinned sub-label and the
   sidebar's captions were three of them. Nine were 12 or 13 px and seven a darker grey with
   nothing they said by it (a form's field title 12 px beside a draft's field key at 11). A
   colour that says a state stays (the accent of a received message, a warning), and so does a
   label that takes the colour of what it stands in (a chat message's role); Home's two folding
   heads (Recent, Notes) are `--fg-secondary`, a rank above the list's separators. A menu's
   heading is not in capitals at all (Big menus). `tests/web/capitals-look-guard.test.ts`.

## Tokens (from `globals.css` `:root`)

| Kind | Tokens |
|---|---|
| Fill | `--bg`, `--bg-secondary`, `--bg-tertiary`, `--bg-elevated`, `--bg-hover`, `--card-bg`; a card page's `--page-ground`, `--page-card-bg`, `--page-card-border` ("Page grounds") |
| Text | `--fg`, `--fg-secondary`, `--page-muted` (a card page's muted grey), `--fg-muted` (light `#6E6E73`, 5.1:1 on `--bg`: the quietest grey that still passes AA for 12 px text), `--on-accent` (on a solid `--error` fill or on `--accent-fill`, never on `--accent` as it comes: white reads 4.0:1 on the light blue, 3.7:1 on the dark one) |
| Accent | `--accent`, `--accent-hover`, `--accent-subtle`, `--accent-text`; `--accent-subtle` is a state's fill (selected, current, on, dropped on) and never the pointer's, whose fill is `--bg-hover`; under the pointer a key's words or icon turn `--fg`, the whole step and never the half one to `--fg-secondary` (`tests/web/pointer-words-guard.test.ts`), only a link's words turn the accent, with an underline, and a border takes a grey step (`--border-strong`, or `--fg-muted` where the border is all a control has), the accent border being a state's (`tests/web/accent-tint-guard.test.ts`); `--accent-fill` and `--accent-fill-hover` (`buttons.css`): the accent as a fill under white words, the primary key's own blue, for a picked day or tab, today's number, a count, the person's bubble; a surface that swaps `--accent` declares them again (`tests/web/solid-key-contrast-guard.test.ts`) |
| Lines | `--border`, `--border-strong` |
| State | `--success`, `--warning`, `--error`; their 10% fills `--success-subtle`, `--warning-subtle`, `--error-subtle`. As a solid fill under words: the red is `--error-fill` with `--on-accent` words (white reads 3.55:1 on `--error` itself); amber and green keep their colour and their words are `--on-warning` / `--on-success` (white reads 2.2:1 on them). A count in a state colour takes it only above zero: "0 in alarm" and a diff's "-0" read plain or drop (`tests/web/zero-in-warning-colour.test.ts`) |
| Corners | `--radius-full` (every key, chip, segment, tab and count: standard "Shapes"), `--label-radius` (a badge: round; `badge-long` 4 px), `--radius-xs` 4 px (kbd, checkboxes, a long label), `--radius-sm` 8 px (rows, small boxes), `--radius-md` 12 px (inputs, menus), `--radius-lg` 16 px (cards) |
| Type | `--font-size-xs` 11 px (labels, badges), `--font-size-sm` 12 px (secondary text), `--font-size-md` 13 px (body, controls), `--font-size-lg` 15 px (card and dialog titles), `--font-size-xl` 17 px (section and pane headings), `--font-size-2xl` 20 px (page titles); families `--font-sans`, `--font-mono`. Words are never set smaller than the smallest step: only a drawn mark (a state dot, a letter in a disc) may be (`tests/web/small-type-guard.test.ts`) |
| Depth | on a surface: `--shadow-sm` (a raised chip), `--shadow-md` (a small thing lifted), and for a card `--card-shadow` at rest and `--card-shadow-hover` when it is lifted, under the pointer or the current one of its list (2026-12-24: seven card rules wrote it by hand, three ways at rest and three lifted; `tests/web/card-shadow-guard.test.ts`); floating: the overlay family's `--overlay-shadow` (a menu, a popover, a dialog), also for a floating panel that is no menu (a flyout, a floating bar, a pill, a key hint: fourteen rules wrote it thirteen ways, 2026-12-24; `tests/web/floating-shadow-guard.test.ts`) and for a dialog drawn without `.wn-dialog`; a sheet laid over the whole page (a pane gone full screen): `--sheet-shadow-full`, the one deep shadow (2026-12-24: six rules wrote five, 40 to 80 px wide; `tests/web/deep-shadow-guard.test.ts`); a pane laid over the page from one of its sides (a drawer, a side sheet, a bottom sheet): `--sheet-shadow-left`, `--sheet-shadow-right` or `--sheet-shadow-up`, one size and strength toward the page it covers (2026-12-24: ten rules wrote it six ways; `tests/web/side-sheet-shadow-guard.test.ts`); lifted while dragged (a row, a card, a calendar event, a chip): `--drag-shadow`, the one shadow of every dragged thing (2026-12-24: ten rules drew it nine ways; `tests/web/drag-shadow-guard.test.ts`); glass: `--glass-frost-*`, `--glass-legible-*` |
| Layers | the overlay family's `--z-*` (`styles/overlay-family.css`) and its scrim `--overlay-scrim` |

Nothing sits between two sizes of the scale: a 12.5 px or 14 px label is a decision for the
scale, not for one view. A token written with a fallback (`var(--fg, #1d1d1f)`) is a second
colour for the dark theme; write `var(--fg)`.

## The phone (iOS column)

The phone app (`ios-native/`, SwiftUI) follows the same standard with its own components. Tokens are
in `ios-native/Walnut/Core/ThemeTokens.swift` (`Theme.Radius`, `Theme.Space`, `Theme.TextSize`,
`Theme.Glyph`, `Theme.Control`) and colours in `Core/Theme.swift`; the shared controls are in
`ios-native/Walnut/Views/Shared/DesignSystem/`. A view never writes its own corner, colour, text size
or button shape.

| Kind | Web | iOS |
|---|---|---|
| Accent | `--accent` blue | Walnut's brown, not the web's blue (2026-11-24, the user: the earlier yellow-based look is nicer, "because it's Walnut"): `Theme.tint` (#8B5A2B / the golden #C99659) for links, selection and quiet actions; `Theme.accent` (the same colour) for a solid fill, with `Theme.onTint` words on it (white in light, #1C1207 in dark, where white on the golden reads only 2.2:1) |
| Chat palette | `chat-palette.css` | the web's greys inside every chat (2026-11-24, the user: "white, black, grey, and maybe a bit of yellow"): `Theme.Chat` (bubble #F0F0F0 / #2C2C2E, panel #F7F7F7 / #1C1C1E, accent #3A3A3C / #8E8E93 with white on a glyph key, `keyFill` #636366 in dark under words, soft grey #757579 / #8E8E93), set by `.walnutPalette(.chat)` at each chat root (the design system reads `\.walnutPalette`, a view writes `palette.tint`, a timeline cell `Theme.Chat` itself); the brown stays outside chats and on what waits on the person (a pending permission or question card, Action needed: `.walnutPalette(.app)`) |
| Main action | `.btn-primary` | `.buttonStyle(.walnut(.primary))`: round, solid `Theme.accent`, `Theme.onTint` words, at most one per card or page |
| Action | `.btn` | `.walnut(.secondary)`: `tertiarySystemFill`, primary words |
| Tool | `.ask-card-tools .btn` | `.walnut(.tool)`: no fill, `Theme.secondaryOnCard`; a menu's label is `WalnutMenuLabel` ("Snooze ▾") |
| Destructive | `.btn-danger` | `.walnut(.destructive)`: the grey fill, `Theme.dangerText` words |
| Option | `AskOptions` row | `.walnut(.option(recommended:))` with `WalnutOptionLabel`: full width, hairline, a 12 pt corner (a long key: `WalnutButtonStyle.optionShape`, never a capsule), the recommended one solid `Theme.accent` with "Recommended" at its right. On a thread's card none is solid before he picks (the word alone says it): the picked one is, with its tick. Every choice of a question is one: a permission card's (never half-width keys side by side), an ask card's, a thread's, a letter's decision. The main action and the recommended choice are always solid in the accent, whatever the list names (2026-11-26, the team's rule: one look keeps its main action in the main colour): a permission list's first Allow (`PendingPermission.strongChoiceID`; the web's `strongChoiceId` fills the same one), an ask's or a letter's recommended choice; a refusal's words are `Theme.dangerText`. A label's own trailing "(Recommended)" is dropped from what shows and becomes the mark at the right (`WalnutOptionLabel.shown`; web `OptionLabel` in `components/common/option-label.ts`, guard `tests/web/option-recommended-mark-guard.test.ts`), and that row is solid; the answer sent keeps the label as written; a pick shows by its radio mark and a ring |
| Picker key | composer pills | `.walnutPickerKey(active:wraps:)` on every small picker key of a tool row (the composer's Mode and Model, the new-session row's folder, project, sync, mode and model keys, quick folders): a capsule beside the round +, mic and send, the 12 pt corner only once its words wrap; a picked value is `tintSoft` with an accent hairline. A row of them wraps onto a second line, never cuts a key at the screen's edge |
| Chip, filter | none | `.walnutChip(selected:)`: round, 32 pt drawn, 44 pt touch; selected is `Theme.chipSelected` (a step stronger than `tintSoft`) with an accent hairline and primary words. A chip row that can be wider than the screen scrolls sideways, and a filter that is on says so in the list |
| Badge | `.badge` | `WalnutBadge` (round, `Theme.TextSize.xs` semibold, one tone); a state is `WalnutStatusLabel` (dot and word) |
| Diff count | `+N −M` | `LineCounts`, written by `DiffCount` alone: only the sides above zero ("+7", "−3", "+12 −3"), nothing when no line changed; the zero side never takes a state colour |
| Card | `AskCardFrame`, `NoticeCard` | `.walnutCard()` (grouped fill, `Theme.Radius.card` 16, hairline); `frosted: true` for a card that asks; a notice is the shared notice card (`Theme.Radius.notice` 14, as on the web and the Mac) |
| Reply box | `AnswerBox`, `wn-input` | the one message box (`MessageBox` / `ReplyBox`): its own box corner, round keys |
| Plain field | global `input` rules | `.textFieldStyle(.walnut)` or `.walnutFieldBox()`; inside a `Form` the system row |
| Empty state | `EmptyState` | `WalnutEmptyState` (`pane`, `section`, `row`), never `ContentUnavailableView` |
| Toast | `NoticeCard` stack, toast rule | the shared notice center only, under the toast rule above; no view draws a toast of its own |
| Close | `NoticeClose` (the one ×) | `NoticeCloseButton` (`Views/Shared/Notices/NoticeCloseButton.swift`): every card, banner and notice has it; an ask folds with `AskFold`, a state banner hides with `ClosableNotice` until its words change. Guard `tests/web/ios-notice-close-guard.test.ts` |

Sizes: controls are 44 pt (a finger), a small one draws 32 pt and keeps a 44 pt touch, a tool 28 pt. The one way to keep that touch is `.walnutTouchTarget(room)` on the drawn label (`WalnutTouchTarget.swift`; the family's styles and `walnutPickerKey` apply it, a UIKit pill grows its button with `walnutTouchOutset`): it grows the hit shape, never the drawing, and on a tight row (`.walnutTouchRoom(...)`) it reaches half the gap toward a neighbouring key, so the closer key wins. No `contentShape(Rectangle().inset(...))` or padding trick of a view's own (2026-11-26: 39 pressable elements drew under 44 pt; `tests/web/ios-ui-standard-ratchet.test.ts` lists each small control that keeps its own touch, with why).
Corners of surfaces `Theme.Radius.xs/sm/md/lg/card/notice` = 4 / 8 / 12 / 16 / 16 / 14 (a list row 8, a single-line field 12, a card 16). Text sizes are iOS text styles at the
web's scale (`Theme.TextSize.xs...xxl` = caption2 11, caption 12, footnote 13, subheadline 15, body 17,
title3 20), so they grow with Dynamic Type; a glyph of fixed size is `Theme.Glyph`. Spacing is the web's
2 pt grid (`Theme.Space`). Shapes as on the web ("Shapes"): what you press and every tag is round (a capsule; a square one a circle),
what you type or read in is a rounded rectangle from `Theme.Radius`, and no corner in between on a key. A long key
(one that spans its line or takes two lines: an option row, a full-width key) is a long block, so it takes the 12 pt corner
(`WalnutButtonStyle.optionShape`), never a capsule, which on it reads as an oval (2026-11-23, the user's "长的方的可以，小的要圆":
long and square is fine, small must be round); the ratchet's `wideCapsule` counts a capsule in a chain that spans its line. No system `.bordered` / `.borderedProminent`: the OS
picks their shape (a capsule on iOS 26).

`tests/web/ios-ui-standard-ratchet.test.ts` counts, per Swift file, each view that still draws its own
(literalColour, literalFont, radiusLiteral, systemButtonStyle, ownButtonStyle, ownReplyBox,
ownEmptyState, tintFill, wideCapsule; `tests/web/ios-ui-standard-baseline.json`), and the counts only go down.
It also holds three classes whole (2026-11-26): no picker key on the composer and new-session rows draws
its own shape, every button that answers a permission or question choice is an option row with
`WalnutOptionLabel`, and no view writes a "+N −M" count outside `DiffCount`. A line that must
keep its shape (a sheet's grabber, a camera shutter) says why with `// ui-standard-ok: <why>`.

## What exists today that breaks this (the ratchet counts them)

Counted on 2026-11-23 by `tests/web/ui-standard-ratchet.test.ts` (per file, in
`tests/web/ui-standard-baseline.json`):

- 1 rule restyles `.btn` outside the family's two homes (`styles/buttons.css`, and the card
  family in `components/actions/ask-card.css`): `styles/inline-answer.css`.
- 305 rules in 97 files give a key its own fill and corner instead of a `.btn` variant: a
  `*-btn`, `*-button`, `*-pill` or `*-chip` class, or any class written on a `<button>` outside the
  family (`.nfc-card-action` had no such name, 2026-11-23).
- 927 `<button>` elements in 376 TSX files (the console's and the plugins' in `plugin-store/`) carry no `btn` class (choice controls with role tab,
  radio, switch, checkbox or option aside). A new file starts at 0.
- A key's own behaviour drawn beside the family's look is listed with its reason in
  `OWN_BEHAVIOUR` (`tests/web/ui-standard-scan.ts`): a permission rule's 5 s armed countdown bar
  (`.is-armed::after`; the armed key itself takes the family's on look, `data-on`) and a session
  card's busy ring on a phone (`.permission-request-btn.is-busy`).
- 21 raw `#007aff` / `#0a84ff` in 9 files where `var(--accent)` belongs.
- Values written where a token belongs (per declaration, `tests/web/ui-token-scan.ts`):
  `rawColour`, `radiusNotToken`, `pillRadius` (69: the pill-shaped controls and labels),
  `fontSizeOffScale`, `shadowLiteral`, `zIndexLiteral`, `spacingOffGrid`. Their counts per file are
  in the same baseline; a new file starts at 0.
- 8 rules in 2 files style an input box outside `input-box.css`: the floating composers' glass
  fill and shadow, their focus edge and the phone's 44 px send target (all on purpose; a new one
  fails). The unread composer's red edge is a state of the box, in `input-box.css`.

A change that touches one of these moves it onto the family; the ratchet then asks for its count to
be lowered (`UI_STANDARD_RECORD=1` on that test).
