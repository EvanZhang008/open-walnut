# Agents in your browser

The Walnut browser extension (see [Passwords](passwords.md), Browser extension) can also let
your Walnut agents use your own browser, the one signed in to your sites: open a page, read
it, find things on it, fill forms, click, type, hover, scroll, upload files, follow downloads,
sign in with your saved logins without seeing them, and take screenshots of the screen or the
whole page. The connect page asks once, as a checkbox on by default ("Let Walnut agents use
this browser"); an extension already connected keeps its own choice. The switch lives in the
extension's Settings, reached from the key's popover in the side panel or the toolbar popup.

## What an agent can reach

- **Tabs it opened, and the tabs those open.** An agent's tabs open in a separate Walnut agent
  window, behind your own windows. A tab or window one of them opens (a link to a new tab, a
  popup window, which Chrome reports with no opener: the extension matches it to the agent tab
  it was acting in by the new page's opener and referrer) is the same agent's, and the action
  that opened it says so (`opened: { tab, url }`).
  Each agent tab wears a brown frame and a pill, "Walnut agent is using this tab", with
  **Stop**: Stop gives the tab back to you, and the agent can no longer use it. Only your own
  click counts (a click a page or an agent makes is not trusted and does nothing).
- **Your own tabs, listed but not read.** `tabs` with `all` lists every tab of the browser by
  title and address, and whose it is (`mine`, `other task`, `person`), never what is in it. An
  agent acts in one of your tabs only when you hand it over from the side panel, or when it
  takes it (`take`): never the tab you are on right now in the window you used last
  (`person_is_here`), never Walnut's or the browser's own pages. A taken tab wears the same
  frame and Stop as a handed one, keeps the normal site rules, and `close` gives it back
  instead of closing it.
- **Frames too.** A snapshot, the page text, `find`, `form_values` and `wait` for text also read
  the frames in the page, of the same origin or another, each under its own heading; a ref inside a frame carries
  the frame (`f3:e12`) and an action on it goes there. Each frame's own site is checked: a frame
  on a site agents may not use is left out and named.
- **Tabs belong to the task that opened them.** Another task's commands are refused there, and
  no list says whose a tab is. Walnut tells tasks apart by the session id each one's requests
  carry, as it does for every agent request; a process that is not a Walnut task (a script, an
  agent outside a task) shares one set of tabs of its own, apart from the person's.
- **Any site, or only sites you allowed.** Turning agents on in the extension is the permission:
  by default agents may open any web page (Settings, Browser extension, "Allow any site"). Pick
  "Ask me first" there and the first time an agent opens a site Walnut asks you (a notification
  in Walnut, and on your iPhone, like any Walnut approval). Approve, and agents may use that site until
  you remove it; deny, and that task is refused there and not asked again for an hour. A page
  that moves to another site (a link, a redirect) asks the same way, and so does taking one of
  your tabs on a new site. A tab you hand over from the
  side panel may go on in its own site with no ask. Each password they use is yours to approve.
- **A step that buys, sends or deletes waits for your yes**, also on a site agents may use
  freely: an agent's click, Enter or other key on Buy, Sell, Pay, Subscribe, Checkout or Check
  out, Place order, a bid or an offer, a wallet (PayPal, Venmo, Klarna), a charge, transfer, top-up
  or withdrawal of money (crypto too), a booking, trial, renewal or upgrade, Send, Post, Publish,
  Delete, Remove or close an account, Cancel a subscription, on the submit of a form with card
  details, on the submit of a form holding a message (a textarea or an editable box with text), or
  Enter in a box holding a message (also Control+Enter or Meta+Enter, and a chat box with no form).
  Enter or Space on a focused button or link counts as clicking it, and typed text that submits or
  holds a newline counts as Enter. Walnut asks you as for a site (open 10 minutes); the card says
  who asks (the task's name, else "a Walnut agent"), the button, the site, for a send the message
  it sends and for an order the total the page shows, and the step runs once you approve, only
  that step on that page with that message or total. An agent cannot answer for you: only a
  person's tap on a device they are signed in on approves it (the web console, the Mac app, the
  side panel, the iPhone app), never a session's call (`docs/reference/approvals.md`). Opening, reading, typing, searching, filtering, Next, signing in and Add to cart
  never ask (Add to cart: nothing leaves your hands until the order is placed, and that step asks;
  Proceed to checkout only opens the checkout page). One of those words used as a noun reads
  without asking, from a short fixed list only ("See pay details", "Purchase history", "Net pay",
  "Blog post"); any other wording asks. The rules are in
  `packages/browser-extension/src/page-agent-outward.ts`.
  **What this does not cover:** the ask judges only an agent's own click, key or typed text. It
  does not see `evaluate` (a page script an agent runs), the page's own scripts, a request the
  page sends by itself (`fetch`), or a link that acts on a plain visit (a GET that deletes or
  buys). `evaluate` works only while "Let agents use real mouse and keys" is on in the
  extension's Settings (on by default in Chrome), which also lets agents run page scripts in tabs
  they opened; turn it off if you do not want that.
- **Never Walnut's own pages, nor the browser's** (settings, extension pages, `file:`). Walnut at
  any address (its tunnel, the cloud companion, another machine) is known by the mark its page
  carries; such a tab is closed at once.
- **Passwords stay yours.** What an agent types is page input, never yours: the password menu
  and the save bar ignore it. A snapshot or `form_values` never shows the value of a password
  field (also one a page's "show" button turned to text), a one-time code, or anything Walnut
  filled. An agent signs in with `fill_login`: Walnut's vault decides exactly as for
  `password_use` (the agents switch, the item's agent access, sensitive items, task grants, your
  approval), and then the extension fills the saved login for the tab's site the way its own
  autofill does. The agent hears only `{ filled, fields, item: { id, title } }`; the password is
  never in its result, the route's logs or its transcript. Each fill is in the vault's agent
  activity as a fill. While the vault is locked, a fill comes from your Bitwarden instead when you
  turned that on (Settings, Passwords, Agents, "Sign in with Bitwarden while locked", sealed in the
  vault's policy; `src/core/browser-control/fill-from-bitwarden.ts`): Walnut runs
  `bw list items --url <origin and path>` itself, keeps the answer in memory, picks the login by the
  same match rules, and fills only where the vault would release the login without asking you
  (agent access Any, or approvals off), under the same per-task limit, listed under Approvals when
  approvals are off. A login you keep from agents (Never or sensitive in Walnut, or Bitwarden's
  master password reprompt) is never filled: `bitwarden-agent-holds.json` beside the vault, written
  whenever the vault is open, holds the linked Bitwarden ids and a salted hash of each such item's
  site and username, plus the two switches; a vault.json or policy.json changed since (by content)
  refuses every such fill until the vault is open again, and Lock all until you unlock it yourself (`src/core/vault/sources/bitwarden/agent-holds.ts`). The answer
  adds `"source": "bitwarden"`, and the fill is in the task's actions (the agent activity is sealed
  with the vault key). A login saved for another site is never filled there: after your approval
  the tab must still be on the origin the ask named (scheme, host and port), and right before the
  fill the item's own sites must still match the page. A page an agent ran `evaluate` or any real
  input (the debugger) in since it loaded is refused (`page_tampered`: reload it first), since a
  script it left could read the password; a navigation or reload is a new page.
- **Real mouse and keys by default, in the agent's own tabs.** The Chrome extension holds the
  browser's `debugger` permission (required in its manifest: the copy Walnut sets up is unpacked,
  and Chrome grants an unpacked extension's new permissions on its next reload with no prompt). An
  agent's `click`, `type`, `press` and `hover` in its own tab in Walnut's agent window go through
  the debugger (`Input.dispatch*`, input pages take as a person's) without the agent asking; the
  answer says `trusted: true`. They take the page's own events instead, as before, in a frame, in
  a tab of yours (handed over or taken: there real input only when the agent asks for `trusted` by
  name, as before), on a link to a new tab (the extension opens that one in the background), on a
  control whose own click opens a picker Chrome draws outside the page (a select, a file field, a
  date, time or colour field, or a label of one: the file chooser is a window of the system's and
  would take your focus), on a shortcut with Control, Meta or Alt (the browser's own), with
  DevTools open on the tab, for 10 minutes on every tab after you cancel Chrome's debugging bar
  (kept across a restart of the extension's background), for typing over 200 characters, or with
  `trusted: false`. A `scroll` stays the page's (its answer says where the
  page is). An agent may still ask for `trusted` on a click, hover, type, press, scroll (the wheel)
  or upload anywhere it may act; `drag` is always real input; it may read and answer a page's
  alert, confirm or prompt (`dialog`), and run JavaScript in a tab it opened (`evaluate`, never in
  your own tab). A step that buys, sends or deletes is judged the same on every path and waits for
  your yes. The debugger session stays attached while an agent works in the tab and goes 30
  seconds after its last step that went through (or at once when it lets the tab go, you take it
  over or you turn real input off; never in a tab of yours), so Chrome's "started debugging" bar
  does not flash on every step. "Let agents use real mouse and
  keys" in the extension's Settings turns it off (`realInput` in the extension's storage): it is
  on while the permission is held until you set it yourself, and your choice is kept (a `false`
  that the extension's own migration stored, in a build of the same day no release carried, is not
  taken for yours)
  (`packages/browser-extension/src/trusted-switch.ts`); off, the default steps take page events and
  the named ones answer `trusted_off`. A page an agent ran `evaluate` or real input it asked for
  by name in is refused by `fill_login` until it loads again; a default step sends only mouse and
  key events, as page events do, and leaves the page fillable.
- **No test runs.** A request from a test run (`x-walnut-test-run`) is refused before it
  reaches the browser.

- **You see where it works, live.** Walnut's agent window is a normal window behind yours: never
  focused, never minimized (`packages/browser-extension/src/agent-window.ts`). Every `open`,
  `take`, `navigate` and `back` names the window and the tab (id, title, address), and an agent
  says which in its first line to you. While a task's session holds a tab, its session panel
  shows the **Browser view**: a live picture of that tab, its title and address, which window it
  is in, **Take over** and **Stop** (which ends the agent's use of the tab; it stays open). While
  you look at it, the extension streams the tab: it takes the next picture as soon as the browser
  allows one (two a second), at your screen's own pixels, and posts it to Walnut itself
  (`POST /api/v1/browser/view/push`); the view holds one request open for the next picture, so a
  picture shows as soon as it is taken, and a picture the same as the last goes without its bytes.
  Nobody looking, no pictures: a watch nobody renews ends within seconds. `captureVisibleTab`
  copies only what a window draws, and only its front tab: on macOS Chrome draws nothing in a
  window other windows cover entirely (or while Chrome itself is hidden), nor in a minimized one.
  Whenever it cannot give the watched tab's picture (covered, minimized, Chrome hidden, the tab
  behind another tab of the agent window), the stream takes it with the debugger's
  `Page.captureScreenshot`, which has the page draw itself in place: nothing is switched, raised
  or focused, and no tab of the agent window is brought up for it. From that frame on the session
  stays attached while you watch (about four pictures a second while the page changes), and goes
  when you stop watching, the tab goes, or you turn **live pictures** off (the extension's
  Settings, "Live pictures through Chrome's debugger", on by default; `agent-live.ts`, sharing one
  attach per tab with real input, dialogs and recording, `cdp.ts`). Only an agent's own tab in
  Walnut's agent window; a tab of yours is pictured only while it is on screen. What it still
  cannot picture, each with its own line on the card: a page with an alert, confirm or prompt open
  (`dialog`: it draws nothing new until answered), a tab DevTools holds (`devtools`), a tab Chrome
  discarded to save memory (`discarded`: attaching would load it again), pages that are not web
  pages (`not_web`), and the 10 minutes after you cancel Chrome's debugging bar (`cancelled`).
  Without the debugger (Firefox, live pictures off) a tab behind another in the agent window is
  brought up there for its picture only while nobody is in that window and its front tab has no
  command running. A copy of the extension that lacks the permission gets **Show it live**: the
  extension opens its own small page in your window (`POST /api/v1/browser/view/grant`,
  `grant-open.ts`), where Allow, then Allow in Chrome's box, grants it (an agent may ask for that
  page too: it opens in the background, and the grant is still your clicks; after you close it
  without allowing, an agent's ask opens it again only 10 minutes later). An agent's screenshot
  uses the debugger in the same cases whether or not anyone watches (a tab behind another is
  pictured in place, not brought up); a tab of yours, or live pictures off, answers as before
  (`window_covered`, `tab_hidden`). Otherwise the picture is the
  screenshot path (`captureVisibleTab`), so it works on a window behind yours and takes no focus;
  a tab of yours is pictured only while it is on screen (Walnut never switches your tabs), and a
  picture waits for nothing an agent is doing (`agent-view.ts`, `capture-gate.ts`,
  `src/web/routes/browser-view-stream.ts`). An older extension is asked for one small picture at a
  time instead. Hide folds the view to one line. When the last tab goes, the view says why.
  Pictures are for you only (not masked): an agent takes a screenshot instead, which draws a shown
  password as dots. Routes: `GET /api/v1/browser/view`, `GET /api/v1/browser/view/frame`
  (`after`: the number of the picture the view has), `POST /api/v1/browser/view/stop`,
  `/takeover`, `/handback` (`src/web/routes/browser-view-v1.ts`); the web hears `browser:tabs`
  when a task's tabs change.
- **The agent's cursor.** A Walnut cursor (a picture, never your mouse) glides to where an agent is
  about to act and stays while it works there. It goes by itself 40 seconds after the agent's last
  step in that page (`page-cursor.ts` IDLE_MS): a tab stays held while its task waits for you, and
  a turn that ends, a session that stops or a lost link sends nothing, so the cursor is a lease each
  step renews. It also goes at once when your own pointer comes over it or you click in the page,
  when the agent lets the tab go, and when you take the tab over or press Stop. The next step draws
  it again.
- **Take over.** Your click on **Take over** brings that tab up in your browser, its window in
  front, so you use it with your own mouse and keys (sign in, solve a check, look around). It is
  the one time Walnut brings an agent's window forward, and only on your click. While you have the
  tab, every agent command there is refused (`person_driving`), so the agent never fights you; the
  tab's pill says "You have this tab" with **Hand back**, and the view says the same. **Hand
  back**, there or in the view, gives it to the agent again (`agent-takeover.ts`). A tab in your
  own window (one you handed over) is taken over where it is: your window is never switched or
  focused. While you have a tab in the agent window, nothing else is brought up there: another
  task's pictures and screenshots of a tab behind yours wait (`person_driving` for a screenshot).
- **Signing in yourself.** When only you can sign in (no saved login, a code sent to your phone, a
  check, or a page that refuses the agent's browser), the agent calls `request_sign_in`: the view
  asks you over the picture, "The agent asks you to sign in to example.com yourself", with **Take
  over to sign in**; you sign in in the tab and press **Done**, and the agent carries on
  (`src/core/browser-control/sign-in-ask.ts`). The ask also rings you, since the tab is behind
  your window and the view shows only to someone looking at that task (2026-12-03: a step asked
  of the user with nothing in front of him): one approval reaches you wherever Walnut is open (the
  card, the system notification, the phone), whatever the Approvals switch says, naming the tab's
  own site (the address Walnut read from the browser, never one the agent gives; none read, none
  named) and, last and marked as the agent's own words, its line as one plain line. **Approve**
  is your Take over; **Deny** tells the agent you did not sign in; it is withdrawn when the ask
  ends another way. A tab that asks again and again rings three times an hour at most, and a task
  six times over all its tabs, counting only rings you did not take up; an ask that did not ring
  tells the agent so (`rung: false`), so it never points you to a notification that was not sent (`src/core/browser-control/sign-in-ring.ts` `askPerson`, the
  one place a sign-in ask is made). The sign-in stays in your browser, so the task's
  later runs are signed in. A page that refuses this browser's sign-in, such as Google's "This
  browser or app may not be secure", is recognized in the act's answer (`hand_off`,
  `src/core/browser-control/sign-in-refusal.ts`), which tells the agent to ask you instead of
  trying again. A saved login is still filled by `fill_login`, which the agent never sees. The
  ask lives on the tab's holding: it ends (`gone`) when the tab is closed, released or given to
  another task, and only its own task's view shows or answers it. An extension older than Take
  over answers `request_sign_in` with `old_extension`, and the agent asks you in its chat instead.
- **A passkey waits for you, and you are asked.** A passkey, a security key or your phone's key
  (WebAuthn: Touch ID on a Mac) is given by your own hands, and the browser puts its prompt on
  the tab that asked, in that tab's window. In an agent's tab behind your window nothing shows in
  front of you: Chromium refuses a new passkey at once ("the page does not have focus"), and a
  sign-in's dialog stays unopened while the tab is hidden, or opens in the window behind yours
  (2026-12-03: a task told the user to press Touch ID, and no prompt had shown).
  So in every tab an agent holds, a page's passkey request first asks the extension
  (`packages/browser-extension/src/agent-passkey-page.ts`, put into each page before every step
  and as it starts loading, from the tab's first page on; a page whose script asks before the
  watch is in is the one case left to the browser). The tab in front of you in the window you are in: it goes to the
  browser at once. Otherwise the extension holds it (4 minutes at most, then the browser's own
  answer) and tells Walnut, which asks you by itself, with no step of the agent's
  (`src/core/browser-control/passkey-ask.ts`, the same ring as any sign-in of yours): the task's Browser view says "This page asks for
  your passkey", and one approval reaches you wherever Walnut is open (the card, the system
  notification, the phone), whatever the Approvals switch says. The site it names is the
  tab's own address as the browser reads it when the page asks, never a name from the page (a
  page can fire the ask itself, so nothing you read comes from it). **Approve**, or **Take over** in
  the view, brings the tab up (your click, as ever), and the held request goes to the browser
  that moment, so its prompt shows as the tab arrives; coming to the agent's tab yourself (a click
  on its window) lets it go the same way. A page that already gave up shows its own "Try again". **Done** hands the tab back and the agent carries on; **Deny** tells it you did
  not sign in. Until then every answer of the agent's in that tab carries `hand_off`
  (`passkey_needs_person`, with the ask's `request`), which tells it to wait for you with
  `request_sign_in` and not to tell you to press a sensor that shows nothing. Those words are
  Walnut's own instruction, so they are the answer's `next`, outside the page frame, and the
  `walnut browser` command prints them after the step's output. A step of the agent's own that
  ends the ask (it closes the tab, also by accepting its "Leave site?", or takes it off the site
  that asked) cannot carry them: its answer says what it ended (`ended_ask`), so the agent still
  learns that a person was needed. Not told this way: a script that keeps the command's output
  to itself, and a step that fails. The approval is
  withdrawn when the ask ends another way (you took the tab over in the view, Done, Stop, the tab
  closed or went to another site), and a page that asks again and again rings you three times an
  hour at most. Left to the browser, as before: the passive passkey offer a sign-in field makes
  on page load (`mediation: conditional`), a silent request, and the other kinds of
  `navigator.credentials` (`CREDENTIAL_KINDS` lists each with why). With "Save and use passkeys"
  on, a passkey Walnut keeps is asked for in Walnut's own window once you have the tab.
- **Once your passkey is given, the tab goes back by itself** (experiment
  `passkey_given_hands_back`, off by default). 2026-12-21, real use: twice the user signed in with
  a passkey Walnut keeps within 8 seconds of getting the tab and never pressed Done; the first cost
  5 minutes until the reminder, the second left the agent waiting for hours. For a passkey Walnut
  keeps, Walnut knows the moment it is given: the extension's own window hands the answer to the
  page (`packages/browser-extension/src/bg-passkey.ts`) and tells Walnut when that tab is an
  agent's tab you have (`POST /api/v1/browser/passkey-given`,
  `src/core/browser-control/sign-in-given.ts`). For a sign-in on the tab's open passkey ask, with
  the experiment on, Walnut answers that it takes the tab back, and only then does the extension
  note, in that tab's pages, that you pressed a key, clicked or scrolled (any frame; never what,
  only when). Left alone for 20 seconds after the passkey, the tab goes back to the agent: the tab
  says so in a short line, and the ask ends as done in words that say nobody pressed Done, so the
  agent looks at the page before it carries on. A key, a click or a scroll of yours after the
  passkey means you are doing more there yourself: the tab stays yours for that time, with Done
  and the one reminder as before. The browser decides "left alone" itself at the moment Walnut
  asks (`view_handback {if_quiet}`), so nothing of yours is cut off in between. Not covered: a
  passkey the browser itself gives (Touch ID in Chrome, a security key, your phone), whose answer
  no extension sees; a new passkey being saved (a site often shows more after it); a sign-in the
  agent asked for itself with `request_sign_in`. Known limits: a page you only read, or a code you
  wait for, without touching the tab for 20 seconds goes back too (Take over in the view brings it
  to you again); and what you do outside the page (the address bar, Back, a frame with no address
  of its own) or in a page that swallows its events is not seen as use.
- **A hand-off that outlives its page.** A page waits only so long: its passkey request is held 4
  minutes, and the agent's own wait ends at 10 (2026-12-05: the notification was held by the
  user's Focus, the page expired, and their Approve an hour later, on their phone, brought a dead
  page up and woke nobody). So (`src/core/browser-control/sign-in-late.ts`, `sign-in-ring.ts`):
  once a passkey's held request ran out with the tab not taken, the ask is `lapsed`: the agent's
  answers and the Browser view say so, and the card is replaced, once, by "Ready to use your
  passkey on <site>?". **Approve** on it is "ready": no tab comes up yet; the ask ends as `ready`,
  the task is woken to do the step again, and for 10 minutes a tab of that task whose page on
  that site (the one the card named, by its registrable name) next asks for a passkey goes to you
  the moment it asks, with the prompt and no second card; a page of another site that asks in
  those minutes rings as any other and does not use the yes up (with no open session of the
  task's, or no site named, the tab comes up as before). The same holds for a yes that
  comes after the ask's own hour. Every answer of yours reaches the task: an ask that ended
  with ready, Done or a no, which no call of the agent's read within 15 seconds, is told to the
  task's session, which wakes it (`END_TOLD` lists each end, told or why not; `PAGE_WAITS` each
  kind of ask and how long its page waits). The agent is told where you were really asked:
  while quiet mode (your Focus) holds the notification, "a card in Walnut only", never a
  notification that was not sent; and the button by its name on your screen (the card's
  Approve; Take over only in the Browser view). Quiet mode itself is unchanged: it holds the
  push, and the card stays in Walnut's window and under Needs you.
- **A tab that went to you and was left.** Your yes on a card can come from your phone, far from
  the computer the tab comes up on; the tab is yours then, so nothing lapses, and nobody is there
  to press Done. Every way a tab goes to you (Take over in the Browser view, Approve on a card,
  the tab that follows your "ready"; `TAKEN_REMINDS`) starts a clock: with the sign-in not
  finished after 5 minutes you get one card, "Finished ... on <site>? Approve, and <task> carries
  on", once per ask however often the tab goes to you again. **Approve** on it is your Done: the
  agent gets the tab back and the task is told. Not finished yet: leave the card and finish in
  that tab, then press Done there or Approve on the card. **Deny** gives the tab back to the
  agent and ends the ask as not signed in. (Until 2026-12-13 Approve only brought the tab to the
  front again and a second card followed five minutes later; in both real hand-offs the person had
  finished and simply not pressed Done.)
  The agent's waiting call says you may be away and to leave the tab alone (`still: true`). An
  ask whose tab you took is kept 7 days from that moment, not its first hour, so your Done,
  whenever it comes, ends it and wakes the task.
- **A wait that ends without your Done says so.** A `request_sign_in` call that reads the end of
  its ask is told how it ended, for every ending (`sign-in-end-words.ts`, the one place for these
  words): done, ready, stopped (your Deny on the card, or Stop in Walnut's Browser view) and gone
  (before your Done the tab was closed, taken back with Stop on the page, moved off the site that
  asked, given to another task, or its browser left Walnut). The words are Walnut's own and the
  agent acts on them, so they travel outside the page frame: the route sends them as `note`, the
  browser op gives them as `next` beside `signIn` (both outside the frame, `page-frame.ts`), and
  the CLI prints them above the framed address and title. Nothing of the page's is in them (no
  address or title; a site only as a plain host name). For any ending but done and ready the CLI
  prints `not signed in` first, never `ok`, and exits 1, so `request-sign-in && next-step` stops;
  the words say that whether you signed in is not known and that the agent must not start the
  sign-in again by itself, in that tab or a new one, since a second code would reach you. An
  ending a version does not know is told the same way, never an error. Every ending also leaves
  a log row (`browser sign-in ask: ended`, with `why`). (2026-12-14: a tab closed 25 s after the
  person took it printed `ok  tab N`; the agent could not tell it from Done and signed in again
  in a new tab.)
- **A passkey request that was not held leaves a record.** The watch goes into an agent's page as
  it starts loading; on a busy machine a page that asks for a passkey as it loads can ask before
  the watch is in, and that request goes to the browser unheard, in a tab nobody looks at. The
  browser shows nothing of it, so the extension says when its watch went in after the page's own
  scripts had begun (`inPage` answers `lateMs`; POST `/browser/passkey-watch`, with the task and
  the address as the browser has them, since a tab's first load is heard before Walnut read the
  answer of its `open`), and Walnut logs `browser passkey watch: put in after the page's scripts
  began ...` with the site, when it went in (`at`: a `load`, an `open`, or a `step` for a page
  whose own load was missed while the tab was watched), how long the page had been there (`ms`, from its first bytes) and
  whether the address reads as a sign-in step (`signIn`); one line a minute for a tab on a site.
  The line is every time a request could have slipped, not proof that one did; a line with
  `unheld: true` is one that did: the hold was in the page and a request still went to the browser
  unheld (below), and its `ms` is when the page made that request. Such a line is its own, never
  folded into the "could have" line of that minute. Not recorded: a frame inside the page that
  asks (frames that load later get the watch at the agent's next step), and a page missed just
  after the extension restarted. The watch is not put into every page of the browser ahead of
  time: that would change how passkeys work in the person's own tabs.
- **A reload or a move the agent makes within one origin is held from the page's first moment.**
  The race above is left for a page whose origin the tab was not just on. When the watch lands in
  the top frame of an agent's tab it leaves the tab a note for that origin (`WATCH_NOTE`, a time,
  in the tab's session storage, which is the tab's alone, per origin, and stays through a reload).
  The extension's early script (`page-open-early.ts`, Chrome, in every page before the page's own
  scripts) reads that note: one under two minutes old puts the same hold in at once, a request the
  page makes in its very first script waits for the relay and is asked again as the relay arrives,
  and the watch takes the hold over as it lands. The watch writes the note again right before
  every step of the agent's (`beforeStep` in `agent.ts`), so a reload or a move that a step makes
  finds it seconds old. This is the path that matters most: your passkey step ran out, you said
  you are at your computer, and the agent loads the page again while you wait.
  - What is guaranteed: a navigation or a reload that the agent's step makes to a page of the
    same origin (scheme, host and port) as the page the step ran in.
  - Still a race, and recorded as above: a site's first load in a tab, a move to another origin of
    the same site (`login.` after `www.`), a frame inside the page, and a page that loads itself
    again more than two minutes after the agent's last step.
  - The early hold stands by itself for 3 seconds. A request it took that no relay heard within
    1.5 s, and a request the page made after those 3 seconds and before the watch came, went to
    the browser unheld: the watch says so as it lands (`unheld`, with when the page made the
    request), and Walnut logs it.
  - The note is taken out as it is read, written again only by the watch, and taken out of the
    page the tab is on when the tab is let go or you take it. A note with a time to come, or with
    no time, is taken out and not followed. Session storage is per origin and travels with a copy
    of the tab, so a note can outlive the agent's hold in two places, for at most two minutes
    after the agent's last step there: another origin the tab visited (its note cannot be reached
    from the page the tab is on now), and a copy of the tab (a duplicated tab, a popup that keeps
    its opener, a restored session). There, one page per origin visited within those two minutes
    gets the hold with no watch after it: a passkey request made in its first 3 seconds waits up
    to 1.5 s for the relay, then goes to the browser untouched (same options, same answer, asked
    once); every later page of that origin is as the browser made it.
  - With no note, which is every other page of your own, the early script reads the note and does
    nothing else: no function is replaced, no listener and no key is added to the page
    (`tests/core/browser-control/extension-passkey-early.test.ts`; the spec opens a tab of the
    person's own on the same site and compares its listeners and the window's keys with the same
    page in a browser with no extension). That one read took 0.3 ms median on an origin with 2 MB
    in the tab's session storage (20 loads in Chromium, worst 6 ms, the same as with empty
    storage), and the early script is 6.7 KB built (0.6 KB before the hold).
  - The key's name says nothing of Walnut (a site's script can read its own session storage), and
    it is written only where an early script reads it: the Firefox build writes none and is as
    before, with the race recorded.
  - As the watch lands, and again before every step, the hold goes back on top of whatever another
    script put on `navigator.credentials` since (another extension's passkeys, a site's stand-in),
    so the person has the tab before that script sees the request. Walnut's own passkey script
    (`passkey-page.ts`, when "Save and use passkeys" is on) calls the hold on top as it goes in,
    so the two are in order from the page's first script, whichever is in the page first.
  - A relay that comes into a page again (the extension started anew) has the page's waiting
    requests asked again; Walnut keeps one ask for a tab and a task (`askPerson` in
    `sign-in-ring.ts`), so no second card or notification comes of it.
- **A wait crosses a Walnut restart.** A deploy restarts Walnut many times a day, so every ask that
  waits on you (a sign-in, a trusted upload, a step that buys, sends or deletes, a new site, a new
  sign-in on a site you have open, a saved login's fill) is kept in `WALNUT_HOME/kept-asks/`
  (`src/core/kept-asks.ts`, one small file per kind, 0600; never git-synced, and an approval's
  wait token only as its hash). After the restart the agent's next
  call with the same `request` is the same ask: no second card, and your Take over and Done after
  the restart still end it. The tabs themselves come back from the extension's own report when it
  reconnects; an ask whose tab that report no longer gives to its task ends as `gone`. Until a
  browser reports again (at most two minutes after the start), a call that names its ask answers
  `needs_ok` with code `browser_reconnecting` instead of a refusal. `walnut browser` waits through
  the gap itself, with a growing pause, until its 10 minutes are up. Those asks (an upload, a step
  that buys, sends or deletes, a new site, a new sign-in, a fill) are kept across a restart, and
  the command resumes only when the restart falls between polls or the call never reached the
  server; a call cut mid-poll ends the command, and the agent's next call with the same request id
  picks up the same ask. Only `request-sign-in`, which does nothing in the page, waits through a
  call cut mid-poll too. It says once on stderr that it lost
  Walnut for a moment (`src/lib/wait-through-restart.ts`, shared with `walnut approve`, `walnut
  pass` and `walnut wait`). Expiry, owner checks and refusals are as before: an ask still ends
  when its tab closes or another task takes it, still runs out, and another task's id is refused.
- **One tab group per task, folded.** The tabs a task opens in Walnut's agent window sit in one
  Chrome tab group named `walnut-<task name>` (`agent-groups.ts`). A tab you hand over with Act in
  tab joins that task's group of your window once, when you hand it over (never folded, and never
  put back after you drag it out), and goes back where it was when the agent lets it go, also after
  an extension update or a browser restart (`agent-groups-person.ts`); no other tab of yours is
  moved or grouped. The agent window's group folds to its chip once no command of the task ran for 8 seconds (Chrome opens
  it by itself while one of its tabs is in front). A folded group cannot hold the window's front
  tab, so the agent window keeps a page of its own as its first tab (`agent-window.html`, "Walnut
  agent window"), which comes in front before the fold. A tab leaves its group before it closes,
  since Chrome would keep a closed group as a saved one.
- **Tabs are closed once the task is done with them.** Every minute Walnut closes the tabs of a
  task that completed or was deleted, and those no agent used for 30 minutes, unless the task waits
  for you (Needs you), you took the tab over, you watch it in the Browser view or look at it in
  the agent window, the agent waits for your sign-in there, or a command is on its way to it
  (`src/web/routes/browser-tab-tidy.ts`). A tab of yours is given back, never closed, and an agent's
  tab you dragged into a window of yours is only let go. The extension closes a tab it opened for an
  agent that no agent holds any more and that you did not take (Stop, the side panel and agents off
  make it yours) 10 minutes after it was let go, never one you opened or the one you are looking at
  (`agent-tidy.ts`). Tabs an older extension opened are not known to be its own, so they stay.
- **The view never sits frozen.** A picture of a tab behind the agent's front tab waits only while
  a command there needs the screen (a click, typing, a screenshot); reading a page, navigating or
  filling never blocks it. When the agent works in the front tab, it is put back after the
  picture and the switch happens at most every 2 seconds; a tab no agent works in stays behind the
  pictured one. No tab is switched in a window you are in. A click or a key brings its own tab to
  the front of the agent window first (a folded group leaves the window's page there). While no new picture
  comes the view says why (the agent is clicking in another tab, the page changed, the browser
  answers slowly) and, after 6 seconds, for how long (`noPictureSince` on the frame answer).
- **Never your focus.** No call in the extension brings a window forward or focuses one except your
  own Take over, the toolbar popup, the side panel, Open vault and Connect; the agent window is
  made unfocused. `tests/core/browser-control/extension-agent-window.test.ts` lists every such call
  with its reason and fails on a new one. A tab is put in front in two places only:
  `frontInWindow` (an agent's step: Walnut's own agent window only, while you are not in it) and
  `revealForPerson` (your own click, the one call that focuses a window), both in `agent-window.ts`.
- **Never a window of yours.** The agent window is Walnut's only while you do not use it
  (`agent-window-own.ts`): the moment it holds a page of yours (a New Tab you typed into, a link
  from another app that Chrome put there, a tab you dragged in), Walnut gives it up, closes its
  own "Walnut agent window" page there, and moves its agents' tabs to a new agent window behind
  yours; your tabs stay as they are. 2026-11-17: the agent window had become the user's main
  window, and every agent step switched his front tab to an agent's tab or that page while he was
  in another app (a check of "the window is focused" is false then), so it kept appearing in front
  of him. `tests/core/browser-control/extension-agent-window-own.test.ts`.
- **Out of a screen share** (experiment `agent_window_hides_while_sharing`, Settings, Experimental).
  Sharing Chrome as an application shares every Chrome window on screen, the agent window behind
  yours too. With the switch on, while the Mac shares or records its screen the browser on that
  Mac keeps the agent window minimized: it is minimized when a share starts, and one made during a
  share is made minimized. Walnut never shows it again by itself (showing a minimized window on
  macOS brings it to the front): open it from the Dock. The server reads macOS's screen-watcher
  flag (`CGSIsScreenWatcherPresent`, no permission needed) with one `osascript` and tells only an
  extension polling from that same machine (`src/core/browser-control/screen-share.ts`).
  The phone has no Browser view yet: it would need the same frame route polled from the iOS
  session screen.
- **A covered window's page keeps running while an agent works in it.** Chrome counts the pages
  of a covered or minimized window as hidden: no animation frame runs and a video a site makes
  from a picked file never loads, so a video upload sat at "Uploading" and a Post button's checks
  never finished (2026-11-17). Any step of an agent's in its own tab of the agent window, on a
  hidden page, holds the tab's debugger session with `Emulation.setFocusEmulationEnabled` on for
  three minutes, and each later step there keeps it that long again: the page counts as on screen,
  with no window shown, raised or focused. It ends like the step linger (Stop, Take over, Cancel
  on Chrome's bar, real input off), and Chrome's debugging bar shows while it lasts
  (`packages/browser-extension/src/agent-awake.ts`).
- **Never a second sign-in behind your back.** An `open` or `navigate` to a site you already have
  open in one of your own tabs (the same registrable domain, the vault's site key) lists those
  tabs in its answer and tells the agent to ask you for that tab ("Act in tab" in the side panel)
  or take it when you are not on it, and not to sign in again. `fill_login` there is refused
  (`site_open_in_person_tab`). An agent's `fresh_sign_in: true` only asks you: an approval on your
  Mac and phone, bound to that task, browser, tab and site, and only your yes lets one fill
  through. When Walnut cannot list your tabs to check, it fills nothing and says to try again.
- **A closed browser opens again by itself** (experiment "Walnut opens your browser for agents",
  `browser_opens_itself`; `src/core/browser-control/browser-wake.ts`). When the browser with the
  extension was quit or its profile has no window left (which stops the profile's extensions), an
  agent's next browser step makes Walnut open it on this Mac in the background
  (`open -g -n -a <app> --args --profile-directory=<profile>` with Walnut's page
  `/api/v1/browser/woke`: a web page, since Chrome ignores an extension page for a profile it put away),
  in a new window of the profile the extension is installed in (the one Chrome used last, when
  several have it), and wait up to 25 s for it to connect. Your front app stays in front, and the
  extension turns that window into its keeper and sends it to the Dock (`profile-keeper.ts`). Only
  a Chrome-family browser on this Mac whose last word was a poll with agents on: never after you
  turned agents off or disconnected it (kept on disk across restarts, `tmp/browser-control/`),
  never in the minute after it last polled or Walnut started (it may only be between polls), at
  most once a minute, and not again after a wake it never answered until it polls. With the
  experiment off, or on another platform, the words agents read stay as before. While
  agents are on and the profile is down to one window, the extension also keeps a minimized
  keeper window, so closing that last window does not stop it.
- **An agent tab is quiet.** Each tab an agent opens is muted before its page loads, and media in
  it that starts by itself is paused (a play right after the agent's own click or key still
  plays). Your own tabs, handed over or taken, keep their sound.
- **Recording a tab's requests and console** (`network`, `network_body`, `network_request_body`,
  `console`; `src/core/browser-control/` and the extension's `agent-net.ts`). An agent can read
  the requests a page makes and their bodies, for scripts that read a site's own data the way
  the page does. It uses the browser's debugger, so it waits for the same "Let agents use real
  mouse and keys" switch as `evaluate`, works only in a tab an agent opened (never yours), and
  Chrome shows its debugging bar on that tab while it records; its Cancel ends the recording
  there. The listing keeps the latest 500 requests and 300 console messages; bodies stay in the
  browser until asked for, 200,000 characters each by default. Each request is judged by every
  address it names (where it went, the page that sent it, each redirect): one that touches a site
  agents may not use, or Walnut itself, is left out and its body is never read. Where one of those
  addresses is a site Walnut signed the agent in on, its request body is not given and every
  address loses its query (filters run on what is shown, so a hidden query cannot be guessed).
  A console message is judged by the page that logged it, so a sign-in page's console stays closed
  after the agent moves on.
- **`upload {selector}`** reaches a file field a page hides behind a button of its own;
  **`resize`** sizes Walnut's agent window (or its page, `viewport`), never yours.

Turning the switch off in the popup ends it at once: Walnut hears that the browser stopped,
every command waiting on it fails, and every agent tab is yours again.

## Walnut beside the page: the side panel

The extension also puts Walnut in the browser's side panel (Chrome's side panel, Firefox's
sidebar; in a browser with neither, the popup's **Quick question** opens the same page in a small
window beside yours). Open it from the popup's **Quick question**, or right-click a page or a
selection, **Quick question about ...**.

- **It knows the page you are on.** The panel shows the page's title and address and what you
  selected, and follows you to another tab or page. Its conversation is an ordinary quick question
  session, and as on Home's Ask it stays until you pick another ask (≡ or Continue) or press
  **New chat**: on another tab or page only the page chip moves, so your next message goes with
  that page. A selection you ask about later leads your next message as a quote.
- **The page's text goes to Walnut only when you ask.** The panel is told a page's address,
  title and selection (never a selection in a password or code field); its text is read from the
  tab only when you send a question. With **Include this page** on, your
  first question saves the page's visible text (never a field's value) into a file in Walnut's
  cache on your machine (`WALNUT_HOME/cache/browser-pages`, readable by you alone, removed after
  7 days), and the question names that file, so the chat shows your question and the agent
  reads the page when it needs it. Off, Walnut gets the title and address only.
- **"Let Walnut act in this tab"** is your click: that tab becomes the conversation's agent tab,
  with the brown frame and Stop, like a tab an agent opens itself. Its site is allowed in that tab
  alone: no agent may open that site elsewhere on that click. Only that conversation's task may
  use it; it never closes it (closing gives it back) and never brings it forward for a screenshot.
  Untick the box, press Stop, or **Take it back** (shown when another conversation holds the tab)
  and it is yours again. It lets agents into that tab only: the browser-wide "Let Walnut agents
  use this browser" stays as you set it, and with it off no agent may open a new tab, take
  another or list your tabs (`agents_tab_only`); giving the last such tab back ends it. A window
  the page in that tab opens counts as that tab (also one it opens in turn); a window from a tab an
  agent took (`take`) does not (`packages/browser-extension/src/agent-tab-kind.ts`).
- An ask that runs on another machine gets the page's text in its first message (cut at 30,000
  characters), since it cannot read this machine's file. A Walnut too old for the panel is named
  in the panel ("Update Walnut").
- The panel is Walnut's own page (`/popout?view=ext-panel`) framed by the extension's panel page,
  which hears only that frame, on your Walnut's address. It reaches a Walnut on this machine
  directly; a Walnut on another machine needs that browser signed in to it.
- That frame loads only its own view, never the whole console: a `/popout` address boots
  `web/src/popout/PopoutShell.tsx` and the one view it names (`popout-views.ts`) instead of App,
  the plugins' web modules load once the view has drawn, and the editors, the terminal and the
  Board load the first time one opens. `tests/web/popout-light-entry-guard.test.ts` fails on a
  static import that pulls the console back in. While it loads, the extension draws the view's
  words of last time, which the view sends again whenever what it shows changes (the side panel's
  open conversation under one key, whatever the page; the toolbar popup only the Continue list,
  under a key of its own).
- An ask's row in the drawer and the Continue lists says where it stopped: what it asks you when
  it really needs you, else the latest words of its conversation (read from its newest messages,
  a few rows at a time, kept in the browser for the next open), with the red dot while it needs
  you. An agent's step waiting for your approval shows over the conversation, whole: what, on which
  site, and why it waits.

## For agents

The `browser` op (one tool with an `action`) and `walnut browser <action>` in a shell do the
same thing; the shell command saves a screenshot as a file
(`$WALNUT_TASK_DIR/shots/browser-<time>.jpg`, or the file you name).

A read takes 3 to 5 calls: `open <url> --read` (the tab and its main text), `click --text
"<words>" --read` (the click, what it changed, and the page's text after), `close`. Every acting
step (click, type, press, select, hover, scroll, navigate, back, fill_form, drag, upload) answers
`changed`: `went to <url> "<title>"`, `opened a new tab N`, `the page content changed`, `a field's
value changed`, `the page scrolled`, or `nothing changed on the page`. The page watches itself
from right before the step to its answer (any change to its elements or attributes outside
Walnut's own, a scroll of the page or of a box in it, a hash of its fields' values; never its
words), and a click, key or form step looks twice more within 1.2 s before it says nothing
changed. A change of the field being typed in (its value, its own box: a clear icon) is `a field's
value changed`, never the page's. `type --submit` (and `press Enter`) says what the Enter did, apart
from the typing (the page marks its watch right before the key): `Enter: went to <url>`, `Enter:
the page content changed (no navigation)`, or `Enter changed nothing on the page (no navigation,
nothing submitted ...)` with what to try. Enter as page events carries `keyCode`/`which` 13, sends
a form the page did not take the key for, and, with no form and no answer within 700 ms, clicks
the search button beside a search field (judged like any click). A step inside a frame says the
frame's own change is not checked, and a page that could not be watched gives no `changed` at all,
never a guess. A page that changes by itself (a clock, a live feed) reads as changed.

`text` reads words innerText misses: an open shadow root's, and a date element's full date beside
what it shows (`37 minutes ago (Nov 10, 2026, 4:11 AM PST)`, from its title or datetime). `find`
ranks short text before long blocks and never answers with a page region that is only focusable.
`snapshot` lists only what is on screen under "Elements on screen", and what is just past it under
"Just off screen". The note on the person's own tabs of a site is said in full once per task and
site, then in one line, and in full again when those tabs change or after a sign-in step. Subagents of a session drive the browser as that session: the same task,
tabs, approvals and agent cursor (the CLI and the MCP server both send the session's id).

What a page wrote (its text, the snapshot's names, a find's matches, a title, a dialog's message, a
response body, and the `outcome` line that quotes them) reaches an agent framed as outside data
(`src/core/browser-control/page-frame.ts`). Over MCP the answer is one envelope: `ok`, `status`,
`code`, `request`, `tab`, `next` and an inline `image` stay outside, everything else is under
`external_content.data`, and the page's address is `external_content.url`. Every other caller (the
`walnut browser` command on any host, `walnut tools call browser`) gets the answer's own shape with
each page string replaced in place by an `<external-content source="web page" trust="untrusted">`
block, so a CLI from before the frame still prints the page, framed. The shell command takes those
blocks off and prints its output inside one block. `--json` prints the answer as it came (fields at
the top, as in the table below, each page string a block); `guide --json` prints the skill's answer
the same way, unframed, since it is Walnut's own.

```bash
walnut browser status                         # browsers that let agents in, the sites
walnut browser open https://example.com/ --read   # a new tab in the agent window, and its main text
walnut browser snapshot                       # the elements on screen, with refs (--all: the whole page)
walnut browser text                           # the main content, 4000 characters (--max N, --all)
walnut browser text e31                       # one element's text (or --selector 'article .body')
walnut browser find "Place order" --role button
walnut browser form-values                    # every field: label, name, type, value
walnut browser fill-form "Full name=Test Person" "Size=Large" e14=true
walnut browser type e7 "a search" --submit
walnut browser click e12
walnut browser hover e3
walnut browser select e9 "Rye"
walnut browser press Escape
walnut browser scroll down --amount 2         # also: up, left, right, top, bottom, --by PX
walnut browser scroll e9 down --by 300        # the box at e9 (a list, a panel), not the page
walnut browser click --text "Continue"        # the best match by its words, frames too
walnut browser type --at 320,180 "hi" --slowly   # click the point, then one key at a time
walnut browser screenshot --annotate a.png    # numbers on the elements; prints number, ref, role, name
walnut browser click-label 7                  # the element numbered 7
walnut browser zoom 40 120 300 200 part.png   # that region at full pixel resolution
walnut browser text --all-frames              # each frame's text on its own (--json: frames, each string framed)
walnut browser drag e3 e9                     # always real input; also drag 100,200 300,240
walnut browser dialog                         # the open alert, confirm or prompt (real input)
walnut browser dialog accept --text "Ana"     # answer it (dismiss: Cancel)
walnut browser wait "Order placed"            # also: --gone TEXT, --url PART or /regex/, --ms N
walnut browser screenshot --full              # the whole page; prints the file it wrote
walnut browser upload e5 ./invoice.pdf        # read here, sent as bytes (10 MB in all)
walnut browser downloads --wait               # the next download it started, when it finished
walnut browser fill-login                     # sign in with the saved login for this page
walnut browser request-sign-in "the code they texted you"   # the person signs in themselves; waits for Done
walnut browser tabs --all                     # every tab of the browser, title and address
walnut browser take 812                       # act in one of the person's tabs
walnut browser close                          # closes a tab it opened, gives back one it took
```

| Action | Arguments | What it does |
|---|---|---|
| `text` | `max?` (4000), `ref?` or `selector?`, `all?` | the main content: an open modal dialog, `main`, `[role=main]` or the page's one `article`, else the page without its navigation, page header and footer, sidebars and cookie banners (hidden elements are never read): `{ text, scope, chars, cut? }`, cut text ending with how many characters are left and how to read them; `ref` or `selector` reads one element; `all` the whole page (20000). A default read of a long page leaves its frames out and says how many (`all_frames` reads each) |
| `snapshot` | `all?`, `max?` | the elements on screen (and a quarter screen around), at most 80, one line each, then how many more are off screen (`more`); `all` the whole page, at most 300, and its text. A link on the page's own site shows its path only |
| any acting step | `read_text?`, `max?` | also reads the page's main text after the step (`page_text: { tab, text, scope, chars, cut? }`, or `{ error, code }`); a tab the step opened is the one read |
| `find` | `text`, `exact?`, `role?`, `limit?` (8) | elements whose name or text holds the words, the best first (the words as a control's whole name, then a control, then on screen): `{ matches: [{ ref, role, name, text }], count }` |
| `form_values` | | every field with its label, name, type, value (secrets as `(hidden)`), options of a list |
| `fill_form` | `fields: [{ ref or label, value }]` | fills each like `type` does (a checkbox takes true or false, a list its label or value); a field it cannot find fills nothing (`no_field`) |
| `hover` | `ref` or `x, y` | pointer over, enter and move events (menus that open on hover) |
| `scroll` | `direction` (up, down, left, right), `amount` (screens) or `by` (px), or `to` (top, bottom), or `ref` | answers `scrollTop`, `scrollLeft`, `atTop`, `atBottom`; a `ref` (or `x, y`) alone brings it into view, with a direction (or `to`, `by`, `amount`) the box that scrolls at it scrolls (its nearest scrolling ancestor), and the answer names that `box` |
| `click`, `hover` | `text`, `exact?`, `role?` (instead of `ref`) | the element with those words, in the page or any frame agents may use (as `find` reads them), the best match: the words as its whole name, then a control, then on screen; the answer's `matched` names its `ref`, `frame` and how many matched (`of`) |
| `type` | `x, y` (instead of `ref`), `slowly?` | at a point: a click there (judged as a click), then the text into the field it focused (the click and an Enter the text presses are one ask, one yes); `slowly`: a keydown, keypress, input and keyup per character, 50 ms apart, at most 200 characters (`too_long`), a newline is the Enter key and is judged as a submit |
| `click_label` | `label` | clicks the element numbered `label` by the last annotated screenshot of this page (`no_labels`, `stale_ref` once it is gone); the server sends it as `click {label}`, so it waits for the person's yes as any click does |
| `zoom` | `x, y, width, height` (CSS px), `format?` | that region of the screen at the picture's own resolution (device pixels): `{ image, zoom, pixels: { width, height }, scale }`; nothing of it on screen is `bad_request` |
| `drag` | `ref` or `x, y`; `to_ref` or `to_x, to_y`; `steps?` (12) | real input, top frame: press, move in steps, release; a page that uses the browser's own drag and drop gets its drag data dropped on the end (`native: true`, through `Input.setInterceptDrags`). Both ends must be on screen together (`drag_offscreen`; a start given as a point is refused also when bringing the end into view scrolled the page); a drag under 8 px, or one that starts and ends on the same button or link, is a click (`drag_too_short`). Judged as the clicks it may make (the start, the end, and the control both are in): one that buys, sends or deletes waits for the person's yes |
| `wait` | `text`, `textGone`, `url` (a part of the address or `/regex/`), or `ms` | 10 s unless `ms` says, at most 30 s (`wait_timeout`, which says where the tab is and what to try) |
| `screenshot` | `full?`, `format?` (`png`, default `jpeg`), `annotate?` | `full` scrolls through the page and draws one image, cut at 12000 CSS px (`cut: true`), without the agent frame in its own tabs; the scroll is put back. `annotate` (not with `full`): every element a person could act on that is on screen is outlined and numbered top to bottom on the picture (drawn by the extension; the page draws nothing), and `labels: [{ label, ref, role, name }]` maps each number to its ref, at most 150 (`note` says how many more) |
| `upload` | `ref`, `files: [{ name, type?, base64 }]` | sets the file input's files as a pick would (input and change); 10 MB in all (`too_big`) |
| `downloads` | `wait?`, `ms?` | downloads started from this task's tabs (filename, url, state, bytes); `wait` for the next to finish |
| `request_sign_in` | `text?` (what to sign in to), `site?`, `request?`, `wait_ms?` | the person signs in themselves (Take over, Done); answers `needs_ok` with `request` until they hand the tab back, then `done: true` (or `signIn: "stopped"`; `signIn: "ready"` with a `note`: they said yes after the page stopped waiting, so do the step again); the waiting answer carries `how` (what the person presses), `quiet`, `lapsed`, `driving` |
| `fill_login` | `item?`, `purpose?`, `request?` | signs in with the saved login for the tab's site; several (`which_login`) list `{ id, title, username }`; an approval answers `needs_ok` with `request`: call again with it |
| `tabs` | `all?` | this task's tabs, or with `all` every tab of the browser and whose it is |
| `take` | `tab` | one of the person's tabs becomes this task's (`person_is_here` when they are on it) |
| `dialog` | `read?`, `accept`, `text?` | real input: `read` gives the open dialog (`type`: alert, confirm, prompt or beforeunload, `message`, `default_prompt`), or the one Walnut answered itself (`walnut_answered`); `accept` OK or Cancel (Leave or Stay on a beforeunload), `text` a prompt's answer; the answer names the dialog it `answered`. Only a dialog the debugger saw open: see "Page dialogs" below |
| `evaluate` | `expression` | real input, a tab the agent opened only: the value as JSON, cut at 50 KB |
| any of click, hover, type, press, scroll | `trusted: true` | real input through the debugger (top frame only); `scroll` is the wheel at the element, point or the middle of the page; `type {x, y}` clicks the point first; `slowly` puts 50 ms between keys. A click, hover, type or press in the agent's own tab takes real input without it (see above); `trusted: false` asks for the page's events |
| `upload` | `trusted: true, paths` | real input: files already on the browser's machine (a download, say) |

`tab` may be left out once a task has used one. A snapshot lists headings, then each element a
person could act on with its ref, role, name and state (`[e12] button "Place order"`,
`[e7] textbox "Search" value="rye"`) that is on screen, then each frame's own elements
(`[f3:e2] button "Pay"`); `all` adds the rest of the page and its visible text. A ref holds while the
element is on the page, so snapshot again after the page changes. Refs follow the page's own
order, not the order actions read it: snapshot, `form_values`, `find` and `fill_form` name a
field the same way, and the same page loaded again gets the same refs. `open` and `navigate`
take an address as you would type it (`example.com` opens `https://example.com`, `localhost:3000`
`http://localhost:3000`); a word that is no address is refused with `not_a_web_page`. A click on an element that
something else covers (a cookie banner, a dialog) is refused with `covered`, naming what is on
top, rather than clicking through it.

Every page action is checked again inside the page, against the document there now, so a page
that moved to another site in between is refused rather than read. A call answers within 70
seconds; `browser_timeout` means the browser did not answer in time and may still have done it,
so snapshot before you try again.

A site waiting for your approval answers `needs_ok` (HTTP 202): call the same action again;
`wait_ms` (up to 25000) holds the call for your answer. A step that buys, sends or deletes
answers `needs_ok` with `code: "outward_needs_ok"`, `request`, `what` and `waitsMinutes`: call
the same action with the same arguments and `request`; approved, it runs (once), denied answers
`denied`, unanswered `outward_expired`. The shell command waits by itself, up to 10 minutes, and
says what it waits for. After you disconnect the extension (its popup, Settings, Disconnect this
browser), `walnut browser status` says so at once and every command fails at once with
`browser_disconnected` ("the person disconnected this browser from Walnut"); turning agents off
answers `browser_off`. `walnut browser --help` prints the usage, `walnut browser guide` the
`walnut-browser` skill as plain markdown. Exit codes: 0 done, 1 refused, a sign-in ask that
ended without the person's Done (`not signed in`), or a
choice to make (`site_denied`, `not_your_tab`, `test_run`, `which_tab`, `person_is_here`, `person_driving`, `window_hidden`, `input_dropped`,
`trusted_off`, `which_login`, `denied`, `agents_tab_only`; a choice lists its options), 2 no
answer in time (`browser_timeout`, `outward_expired`, or no approval in 10 minutes: run it again),
3 any other error, a `wait` whose text or address did not come (`wait_timeout`: look at the page)
included. `walnut browser screenshot x.png` asks for a PNG; a JPEG an older extension sends is saved
under `.jpg`, and it says so.

**A covered agent window.** Chrome does not draw a page whose window is covered by other windows
or minimized (`document.visibilityState` is `hidden`), and it drops the input its debugger sends
there while answering "ok" (2026-11-10: a click on a link said done and the page received no
event). So every step that sends real input (click, hover, type, press, the wheel, drag) checks:
on a hidden page a default step takes the page's events at once, and the answer says `trusted:
false` with `why`; asked for by name (`trusted: true`, or a drag) it is refused with
`window_hidden` and the fix (leave `trusted` out, or the person shows the window). On a drawn
page the content script arms a one-time probe right before the debugger acts, counting the
step's trusted events (at its point, for a mouse step); a page that saw none had the input dropped:
a default step is done again with the page's events (judged again first, so a step that buys,
sends or deletes still waits for the person), a named one answers `input_dropped`. Walnut never
raises, shows or focuses a window to make a page visible.

In the agent's own tabs a click, hover, type or press is real input by default (see above);
elsewhere, and for the rest, input is the page's own DOM events (`isTrusted` false). Nearly every
site takes them; a page that insists on trusted input (bank-style keystroke checks, some games,
some anti-bot checks) needs `trusted: true` there. A link that opens a new tab
is opened by the extension as the agent's own tab (the browser blocks a page's new tab from an
input that is not trusted); a page's own `window.open` from a click opens only with trusted
input. A download is the agent's when it starts from its tab's site while it acts there (or
right after), or from the very page an agent tab shows: the browser does not say which tab a
download came from. One with no referrer at all counts only while one agent tab is being acted in
and only when the file's own address is on the origin of one of that task's agent tabs, so your
own download from elsewhere at that moment is never the agent's.

### Page dialogs

Chrome hands an alert, confirm, prompt or "Leave site?" (beforeunload) to the debugger only when
its Page domain was on as the dialog opened (Chromium's `PageHandler` keeps the dialog's answer
only then; one that opened before an attach is "No dialog is showing", and even `Page.enable`
waits on it). So every real-input step that may open one (`click`, `press`, `type`, `drag` with
`trusted`) and every leave of a page (`navigate`, `back`, `close`) runs with Page on, and when a
dialog opens meanwhile the step answers at once with `dialog: { type, message, default_prompt?,
url }` and a `note`; the debugger stays on the tab until the agent answers (`dialog
accept|dismiss`), 5 minutes from its last look at the dialog (`dialog` read), or as long as an
accept waits for the person's yes, 11 minutes at most. The step stops where the dialog cut
it: the debugger refuses whatever it would send next (the next key), a drag lets the mouse button
go where the pointer is, and slow typing on the page stops before its next key.
A tab that records (`network`, `console`) has Page on all along, so a page action there answers
with the dialog it opened too. While a dialog is open every action that needs the page answers
`dialog_open` with the dialog (it would only wait for the page and time out).

The agent decides every dialog, and Walnut never asks the person to answer one (2026-11-17, the
user: "Only ask me for payment, that is it"): only OK on a confirm or prompt whose words buy or
pay ("Place your order for $42?") is judged as the click that would do it
(packages/browser-extension/src/dialog-outward.ts) and waits for the person's yes. A dialog nobody
answered within the 5 minutes Walnut answers itself the safe way (OK on an alert, Cancel on a
confirm or prompt, Stay on a "Leave site?"), and the next `dialog` read says so
(`walnut_answered`), so a tab is never left stuck.

### Leaving a page: unsaved work and "Leave site?"

One rule for `navigate`, `back` and `close` (packages/browser-extension/src/agent-leave.ts), so an
agent never loses a page's work without deciding to and never hangs on a dialog it cannot see:

1. Work the page holds that leaving would lose stops the leave first with `unsaved_work`, naming it
   (packages/browser-extension/src/page-unsaved.ts): a text box or editor typed into since the page
   loaded that still holds a draft of 20 characters or more (one-line fields, search boxes and
   passwords never count, a sent form no longer does, a value a script set never does), and a file
   field whose files were chosen. `discard: true` (`--discard`) leaves anyway.
   A page whose own beforeunload would ask "Leave site?" stops the leave the same way, with
   `dialog: { type: "beforeunload", shown: false }` in the answer
   (packages/browser-extension/src/page-leave-ask.ts): Walnut runs the page's beforeunload handlers
   once, in every frame and in the page's own world, on an event of its own, and reads whether one
   asked (cancelled it, set `returnValue`, or returned a value), as Chrome would after a page was
   touched. Chrome itself is never asked, because Chrome brings the window of a tab whose
   beforeunload asks to the front and gives it the focus (out of the Dock when minimized; measured in
   Chromium for close and navigate, not for an alert or a confirm in a window behind): the agent's
   window came up over the person's work every time an agent left a forum post with a video still
   uploading. With `discard: true` what would make Chrome ask does nothing for that leave (cancelling
   the event, setting `returnValue`, an `onbeforeunload` return; a capturing listener that stops the
   page's own was measured not to), so it leaves without a dialog.
2. The leave runs with the debugger watching, so a "Leave site?" the first ask missed (a page that
   asks only on the browser's own event) comes back to the agent at once (`dialog: { type: "beforeunload", message: "Leave site? Changes you made may not be
   saved." }`) while the page stays as it is and the tab stays the agent's: `dialog dismiss` stays,
   `dialog accept` leaves (the tab closes, or the next page loads, and the answer says so).
   `discard: true` leaves without asking; a `close` with it closes the tab without running the
   page's beforeunload at all (`Target.closeTarget`), which also closes a tab a dialog Walnut never
   saw holds. When Chrome took the agent's window out of the Dock for it, the window goes back.
3. A page held by a dialog Walnut never saw (or a hung page) answers `page_held` within 3 s, naming
   `close {discard: true}` as the way out: the watch's `Page.enable` waits on such a dialog, so it
   gets a deadline. A page whose script merely never loaded (a network error page) leaves as usual.
4. The unsaved probe counts only input events since the page loaded, and forgets a field once its
   form is sent or a Save, Send, Post or Submit button near it is clicked (pages that save with a
   fetch send no submit); the answer says discard is safe when the work is already saved.

Walnut's own tidy of a tab no agent holds closes it plainly first and, only if it is still there
after 3 s (its "Leave site?" up), without its beforeunload; a tab it could not close stays listed
for the next pass. The watch follows the default real input's rules: never in a tab of the
person's, nor while their Cancel on Chrome's debugging bar is fresh.

Before 2026-11-17 a close waited on `chrome.tabs.remove`, which never ends while the page's "Leave
site?" is up: the server gave up after 30 s with a 504 that said nothing of a dialog, and the close
had already let the tab go, so it read as the person's. Every close the extension makes goes
through packages/browser-extension/src/tab-close.ts, which never waits on that dialog (ratchet:
tests/core/browser-control/extension-tab-close.test.ts); only the agent's own watched close waits on
its tab. A dialog shows in the tab it belongs to, in Walnut's agent window, which is never a window
the person uses (agent-window-own.ts): nothing here brings it in front of them or takes focus.

A dialog no debugger holds any more because the debugger let go of the tab (the person cancelled
Chrome's debugging bar, a recording stopped as the tab was given back) cannot be answered by
Walnut: Chrome never hands it to a debugger again. Walnut keeps it marked, and every action that
needs the page answers `dialog_open` with `only_person` (after a quick look whether the page
answers again) until the dialog closes or the tab loads another page or closes; `close {discard:
true}` closes it. A page action without trusted in a tab that does not record cannot see its
dialog at all: the page stops answering and the action times out (`page_not_ready`), and the
next leave answers `page_held` (packages/browser-extension/src/agent-dialog.ts).

### Older extensions

The act route sends drag, zoom, labels (`click_label`, `label`), a click or hover by its words,
`type` at a point, `slowly`, `dialog {read}`, `all_frames`, `annotate` and a scroll inside a box
(or with the wheel) only to an extension that announces the cap `input-v2`; an older one would do
something else and say it went fine (its `dialog {read}` accepted the dialog). Without the cap the
call answers 409 `extension_outdated`, naming what needs the update
(src/core/browser-control/input-v2.ts).

## How it works

The Walnut server is the relay. The extension's background asks for work with a long poll
(`POST /api/v1/browser/poll`, 25 s, its own device token only), runs each command in its agent
tabs, and posts the result (`POST /api/v1/browser/result`); a poll whose client went away hands
its commands to the next one. With several browsers connected, a tab's commands go to the one
that holds it. Only the extension's own pairing makes a device named `extension-<hex>`. The server holds the queue, the
tab owners (restored from the extension's own report after a server restart), the site list
(`WALNUT_HOME/browser-control.json`) and the approvals; the extension checks every command's
tab against its own agent-tab list and the page's real address against the allowed sites the
command carries, so a server mistake cannot reach your tabs either.

The poll loop keeps the extension's background loaded while it polls, that is with agents on
and a Walnut connected (`packages/browser-extension/src/agent-alive.ts`). Safari unloads a
background page 30 s after the last event it delivered to it, and a poll in flight, a timer or an
extension call do not count (2026-12-22, Safari 27.3: the background lived half of every minute,
and an agent's `open` never made a window). So every 8 s the loop writes a time to
`storage.session`: the change comes back to the background as a `storage.onChanged` event, which
counts in Safari and Firefox, and is an extension call for Chrome's service worker. A background
unloaded anyway is loaded again within 30 s by an alarm the loop sets while it polls and clears
when it ends; with agents off the background is unloaded as before.

Three more things Safari does differently, each read in a real Safari 27.3 on 2026-12-22 and each
asked in one place. A window's `focused` flag does not follow the person there: the agent window,
made unfocused behind the others, carries it from its creation until the person next uses a Safari
window, and no window carries it while another app is in front:
"is the person in this window" is `personIn` (`person-in.ts`), which in Safari asks the window's
front page whether it has the focus (the flag counts only where no page can be asked), so an
agent's tab is put in front of the agent window and a picture shows the tab it was asked for. No
tab is put in front over one the person took over, and `take` refuses the front tab of any window
of the person's there, since Safari does not say which one they look at. The window last used
(`lastFocusedWindow`, which the popup and the fill shortcut read) is the person's own once they
act in it, with an agent window open too, and stays theirs when Safari is no longer in front. `permissions.contains`
says no to the name `<all_urls>` while Safari has the access: `allSites` (`site-access.ts`) asks
the pattern for every web page as well. An update of the extension (its Mac app was replaced) gives
every window and tab a new id and closes the extension's own page: the old agent window is found
again by the sites of its tabs in their order (`agent-keep.ts` `relocated`), is the agent window
again, and its tabs are closed by the tidy once nothing holds them; holdings do not come back
there. The sites are written down only while every page in that window is one agents made or hold
(a page the person took back or is driving, a blank tab: nothing is written, the window is theirs
to close), and only a mirror written in the last five minutes counts (Safari writes it again every
minute), so an extension that was off for a while never takes a window of the person's for the
agents'. The same sites in a row prove nothing by themselves (a window of the person's on the site
an agent just left): each mirror puts a new mark into every page it writes down, in the
extension's own world of the page, which Safari keeps through the update, and the window found
must hold that mark in every page. A page that stops being the agents' (taken, handed over,
given back, driven, dragged out) loses the mark at once, and a mirror write that a later one has
passed marks and writes nothing. After
such an update no message reaches a page that was loaded before it, whatever is put into the page
(a new load mends it): in Safari `reachPage` (`page-reach.ts`) loads an agents' own page again,
once, at the address it has then, when the script it put in ran and still nothing answers, and
never a page of the person's; and `take`
of a page agents left in the agent window holds it again as the agents' own. Code:
`src/core/browser-control/` (hub, sites, the CLI), `src/web/routes/browser-v1.ts`,
`src/ops/browser.ts`, `packages/browser-extension/src/agent.ts` (commands and tabs),
`agent-page.ts` (page actions, frames, new tabs), `agent-shot.ts`, `agent-downloads.ts`,
`agent-trusted.ts` with `cdp.ts` (real input), `page-agent.ts`, `page-agent-forms.ts` and
`page-ops.ts` (in the page), `page-agent-outward.ts` with `src/core/browser-control/outward-asks.ts` (steps
that wait for the person), and `src/core/browser-control/fill-login.ts`; the side
panel is `packages/browser-extension/src/sidepanel.ts` and `web/src/popout/PopoutExtPanel.tsx`.

| Method | Path | Who | What |
|---|---|---|---|
| POST | `/api/v1/browser/act` | an agent | `{ action, tab?, device?, url?, ref?, x?, y?, text?, exact?, role?, limit?, fields?, clear?, submit?, value?, key?, direction?, amount?, by?, to?, textGone?, ms?, full?, max?, read_text?, selector?, files?, paths?, all?, wait?, item?, request?, purpose?, trusted?, accept?, expression?, wait_ms?, to_ref?, to_x?, to_y?, steps?, label?, annotate?, all_frames?, slowly?, read?, width?, height? }` |
| GET | `/api/v1/browser/status` | anyone | `{ browsers, mode, sites }` |
| GET | `/api/v1/browser/panel` | anyone | `{ panel: 1, extension?: { version, build, folder? } }`: this Walnut has the side panel, the extension build it ships, and its folder's id |
| PUT | `/api/v1/browser/settings` | the person only | `{ mode?: "ask" \| "any", removeSite? }` |
| POST | `/api/v1/browser/poll` | the extension | `{ browser, version, caps, tabs, waitMs }` → `{ commands }` |
| POST | `/api/v1/browser/result` | the extension | `{ id, ok, result?, error? }` |
| POST | `/api/v1/browser/off` | the extension | agents turned off |
| POST | `/api/v1/browser/page` | anyone | `{ url, title?, text }` → `{ file }` (the side panel) |
| POST | `/api/v1/browser/adopt` | the extension | `{ tab, task, url }`: the person let that task act in the tab |

The extension Walnut set up in a folder (Settings, Browser extension, Set up in Chrome;
`src/core/browser-control/extension-install.ts`) reloads itself when Walnut ships a newer build
(`self-update.ts`), and only that copy: the folder holds Walnut's marker, `walnut-folder.json`
`{ folder, browser, serverUrl? }`, whose `folder` id the panel route reports, and the folder must
already hold the new build. A copy loaded from anywhere else (a developer's build, an unpacked
zip, a browser started with `--load-extension`) never reloads, because Chrome turns off a
command-line unpacked extension after a reload when Developer mode is off.

Screenshots need the extension's site access (`<all_urls>`, asked at install in Chrome; in
Firefox the person grants it from the extension's page). The extension also asks for
`downloads` at install, `tabGroups` (Chrome: "View and manage your tab groups", for the task's
group), and `debugger` (Chrome; required since 2026-11-09, so the copy Walnut set up gets it with
no prompt at its next reload). Tests: `tests/core/browser-control/`, `tests/e2e/browser-control.test.ts`,
`tests/e2e/browser/extension-agent.spec.ts`, `tests/e2e/browser/extension-sidepanel.spec.ts`,
`tests/core/browser-control/cdp.test.ts`, `tests/core/browser-control/extension-outward.test.ts`,
`tests/e2e/browser/extension-agent-outward.spec.ts`,
`tests/web/ext-panel-model.test.ts`.
