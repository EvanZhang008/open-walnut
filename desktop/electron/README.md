# Walnut for Mac on Chromium (Walnut Preview)

The Mac app's window drawn by Electron instead of WebKit. It opens the same console the installed
app opens (`http://localhost:3456`); no page is rewritten for it. It is a version to try **beside**
the installed `Walnut.app` (`desktop/`): its own name, bundle id (`dev.openwalnut.walnut-preview`)
and data (`~/Library/Application Support/Walnut Preview`). It never starts, stops or updates a
Walnut server; with none running it waits and opens the console once one answers.

## How the page talks to it

The page already asks the Mac app through `window.webkit.messageHandlers.<name>`
(`web/src/utils/mac-app.ts`). `src/preload.ts` gives it the same names, so the page has one set of
calls for both apps. A name that is missing reads as an app without that part, and the page does what
it does in a browser. `walnutPreview` says this window is not the installed app, so a notice about
that app's own update is not shown here.

| File | What it holds |
|---|---|
| `src/policy.ts` | plain rules, tested in `tests/desktop/electron-policy.test.ts`: links, colours, zoom, window place |
| `src/quickbar.ts`, `src/quickbar-rules.ts`, `src/quickbar-preload.ts` | the quick bar's panel over any app, its system-wide key, its screenshots |
| `src/app-link.ts` | `open-walnut://` links |
| `src/flavor.ts` | which of the two this build is: the one beside the installed app, or the one in its place (its bundle id, its links, its two extensions). Chosen at the build, never by a file |
| `native/IntentsExtension.swift`, `native/build-intents-extension.sh` | Shortcuts and Spotlight actions: `desktop/WalnutIntents.swift` in an App Intents extension |
| `src/quit-ends.ts` | a quit ends the process within ten seconds, also when Chromium waits on a busy Mac; the pages' storage is told to write first |
| `src/page-loads.ts` | a `page_load` line with its reason in `desktop.log` for every whole load of a page. An open page loads again only when its process died, or, after five minutes without a touch on the Mac, for too much memory. Never for a newer build: the page says one is there and the reload is the reader's press |
| `src/page-care.ts`, `src/page-rules.ts`, `src/notice-card.ts` | a page that stays open for days: too much memory and the card that asks; a newer build is only written to the log |
| `src/glass.ts`, `src/demo.ts` | View > Reduce Transparency; Open Demo and Reset Demo |
| `src/first-start.ts` | the first lines that run: the app's name and folder, the first start of a version (below), the text size and Reduce Transparency it shares with the Swift app |
| `src/main.ts` | windows, links, permissions, a page process that dies, waiting for the server |
| `src/menus.ts` | the menu bar and the right-click menu |
| `src/notices.ts` | macOS notifications for approvals |
| `src/native.ts` | the Swift helper as a process: questions with deadlines, its death, its end |
| `src/dictation.ts`, `src/dictation-state.ts` | the page's dictation and sign-in requests, the Dictation menu, whose keys they are |
| `src/server/` | in the installed app's place only: the first launch, the server, the app's own update (below) |
| `src/installed-app.ts` | whether the installed Walnut.app runs (macOS says so; nothing polls); a system-wide key is on only while it does not |
| `src/move/` | the unsent drafts of the installed app, moved in before the console first opens (below) |
| `native/old-app-store.swift` | reads them out of that app's own store |
| `native/titlebar.mm` | what Electron has no option for: the title bar in the page's colour, no alert sound for an unused key, the panel's corners |
| `native/workspace.mm` | which apps with a bundle id run now |
| `native/launcher/` | the app's own program: the modes a server runs it with, else Electron |
| `native/helper/` | `Walnut Dictation.app` inside the app: dictation in any app, Fn, the pill, typing, Claude sign-in |

## The Swift parts

They are compiled from the installed app's own files in `desktop/`, never copies of them
(`native/build-native.sh` names which).

**The launcher** is the program macOS starts. With `--session-host`, `--calendar-bridge`,
`--reader-bridge` or `--desktop-update-bridge` it answers as the installed app does; otherwise it
loads Electron's framework and calls `ElectronMain`, which is all Electron's own program does. It
does not `execv` that program: permissions and the update check follow the running program's
signature, so the window and the modes must be one file. It ignores `ELECTRON_RUN_AS_NODE`, which
would let any script run with what the person granted to Walnut.

**The helper** starts when something asks for it and ends five minutes after the last question, or
when the app ends (its input closes). It has the dictation key and the Fn gesture only while no
installed Walnut.app runs, and stays up while it has them. Its choices are its own, taken over once
from the installed app. macOS asks for the microphone, Accessibility and Input Monitoring in the
name of the app that started it, so there is one Walnut in System Settings. `HelperLine.swift` has
the lines the two exchange.

## In the installed app's place

Built with `WALNUT_APP_REPLACES=1` (which a release's `WALNUT_APP_EDITION=chromium` sets) it does all the installed app does for a server; as the preview it does
none of this and asks the launcher nothing.

| File | What it holds |
|---|---|
| `setup.ts`, `store.ts` | the first launch, Reset Setup, the Walnut the app carries put over an older one; the setup in `config.json`, the installed app's own file |
| `keeper.ts`, `rules.ts` | attach to the server that runs, else start one; restart it after a crash; what a quit and an update stop. It is looked for from the launch on, beside the drafts that move in; only the page waits for those |
| `screen.ts`, `ui/start.html` | the screen over the window until the console shows |
| `opening.ts` | the console from the page kept last time when the server takes over 1.5 s |
| `update.ts` | the page's `walnutUpdate` requests, the menu item, the ask before a restart with unsent words |
| `change.ts` | back to the previous Mac app: the menu item, the words kept first, the swap |
| `core.ts` | the questions to the launcher |
| `installed.ts` | all of it put together for `main.ts` |

**Who does what.** The server is a child of Electron's main process, as it is of the installed app: it
ends with the app, and macOS asks for permissions in the app's name. Everything about the Mac is
answered by the launcher with `--app-core` (`native/launcher/AppCore.swift`), from the installed app's
own Swift files: which Walnut is installed, how it is started, who holds the data folder, `install.sh`,
the `walnut` command, the download and check of an update. **Every stop of a process this app did not
start is there too**, by the installed app's rules, and looks at the process again right before the
signal. Electron signals only its own child.

A server of ours that was told to stop still answers for a while, so a Retry waits for its end. One that
is not ours is waited for as long as it lives. Once nothing listens, nobody holds the data folder and no
deploy said that another one comes (`local/last-planned-stop.json`), the search starts over.

**An update** is swapped in by `desktop/apply-update.sh` once the app has quit. That script keeps the
version before it until the new one says that it started: with its first window, or when the person quits
before there is one (`AppUpdateStarts`, `src/first-start.ts`). One that ends, or shows nothing for ten
minutes, is taken out and the old one is opened. The first start of a version ends at any uncaught error,
since Electron would go on with nothing on the screen. A version that was taken out is passed over by the
checks the app makes by itself, and offered again once the person asks for updates.

**It is the `chromium` edition of a release**, a second file beside the Swift app's (`desktop/README.md`,
"Two editions"). It updates to newer versions of itself, never to the Swift app, and the Swift app never
updates to it: a person changes, both ways, by a click. Back is in Settings, General and in the app menu
(`change.ts`). The menu's way needs no page: it asks with macOS's own dialogs, shows the download in the
Dock, and a page that does not answer within three seconds is asked about instead of waited for. Before the
swap `src/move/keep-words.ts` writes down what only this app has; if that fails or takes over ten seconds the
change stops and says so, and only the person can go on without it. When the app cannot go back by itself
(updates off, no network) it writes the words all the same, says why, and opens the download page of the
release it came from.

The text size and View > Reduce Transparency are written to the Swift app's defaults too (`walnutPageZoom`,
`walnutReduceGlass`), and read from there at each start, so a choice made in either app is in both.

**A slow server.** Chromium has the page's code in its cache but asks the server for the page itself.
`opening.ts` keeps that page and answers the one request with it through Chromium's debugger protocol,
attached only for that. (`navigationHistory.restore` does the same without one, but only in a window
that has loaded nothing.)

Its tests give it a stand-in server and launcher (`tests/fixtures/standin-*.cjs`):
`tests/desktop/electron-server.test.ts`, `electron-setup.test.ts`, `electron-first-start.test.ts` and
`tests/e2e/browser/electron-server.spec.ts`. An unpackaged run takes `WALNUT_DESKTOP_REPLACES=1` (as if
built to take that place) and `WALNUT_DESKTOP_CORE=<script>`; a packaged app reads neither.

**Its release** is `desktop/build-release.sh` with `WALNUT_APP_EDITION=chromium` (and `build.sh` with
`WALNUT_APP_REPLACES=1` on one's own Mac): they build this app through `make-app.sh`, one per architecture, and
the rest of the release is the same. It asks for macOS 15, the oldest it is tried on; the Swift app runs on 12.

## What it has not yet

| Part | Where it will come from |
|---|---|
| A server using this app for its session hosts and calendar | the server looks for `Walnut.app` only (`src/providers/session-host-core.ts`), so once this app has that name |

## The two extensions

Built by `finish-mac.sh`, only for the app in the installed one's place: macOS lists an app's actions and
Safari its extension by bundle id, so the version tried beside the installed app would show a second
set of both.

- **Shortcuts and Spotlight** (`Contents/Extensions/Walnut Actions.appex`). The system runs it without
  the app. It reads the server's port from the server's own lock file (`~/.open-walnut/server.lock.json`,
  the one file its sandbox may read; 3456 without it), starts the app out of sight when nothing listens
  there, and opens a task with the app's own `open-walnut://` link.
- **Safari** (`Contents/PlugIns/Walnut Safari Extension.appex`), by `desktop/build-safari-extension.sh`
  as today's app has it; `package-mac.mjs` makes its pages. A test copy (`WALNUT_APP_BUNDLE_ID`) gets
  none unless `WALNUT_TEST_SAFARI_EXTENSION=1`: when a copy goes while Safari is open, Safari shows a
  dialog and opens no new page until it is closed.

## Unsent drafts of the installed app

They live in that app's WebKit store on this Mac (`~/Library/WebKit/com.local.walnut-desktop`). The
app that replaces it moves them in at its first start; Walnut Preview, beside it, never does.

| Where | What | Lost if left behind | Also on the server |
|---|---|---|---|
| localStorage `draft:*`, `side-thread-draft:*` | the words of every box not sent, with their times in `walnut-drafts-meta` | yes | yes, but not over 64 KB, with a credential in them, or typed while it was away |
| `walnut.attachments:*`, `walnut-failed-drafts` | files added to a draft; sends that were refused | yes | the files, not that the draft has them |
| `walnut-drawing:*`, `open-walnut-diff-review:*`, `walnut:thread-question-unsaved.v1:*`, `walnut.backup.typed` | a drawing's last strokes, review comments, a question not saved yet, a form | yes | no |
| `walnut-file-draft-stash:*` and IndexedDB `walnut-file-drafts` | text typed into a file and not saved | yes | no |
| every other localStorage key | layout, filters, this device's sign-in | a setting | most layout keys |
| IndexedDB `walnut-history-cache`, `walnut-filecontent-cache`, `walnut-dirlist-cache` | copies of what the server or a disk has | no, **not moved** | yes |
| sessionStorage | one window's place, undo, a half-typed SSH host | gone at every quit of the installed app too, so there is nothing to move | no |

All of localStorage and every database but the three caches move, so a new key needs no change here.
A new key that holds words is added to `WORDS` in `src/move/plan.ts`, or two versions of it keep only
this app's, with no file of the other.

1. `old-app-store` runs under the old app's bundle id, which is how WebKit finds a store, and reads it
   through an empty hidden page. It writes no row there, so the old app still finds everything. It
   refuses to run while that app is open. The app that replaces it keeps its bundle id, so it passes its
   own pid (`--parent`): that process and what it started are not the old app, and neither is a program
   of the old app without a window (`Walnut --session-host`).
2. The export is `moved-in/export.jsonl` in this app's data folder, mode 0600, with a checksum. Every
   start compares the names, sizes and times of the old store's database files with those the last
   export left, and exports again when they differ: words typed after going back to the old app come
   too. (WebKit folds its log into the database as an export reads it, and leaves the files alone after
   that.) A damaged export is set aside and made again. A file put there by hand is moved in the same
   way, in the preview too.
3. An empty page at the console's address writes what is missing, before any of the console's code
   runs. Of two versions of the same words the one with the later stamp is in place, and the other goes
   whole to a text file in `moved-in/other-versions/`; with no stamp on either, this app's stays. Drafts
   are never joined. Lists without a time (files of a draft, review comments) get what only the other
   has. The `:base` of a note goes where its note goes. A box sent or cleared here later than the old app wrote in it
   stays empty, and words this app never had go to a file too.
4. `moved-in/moved.log` is the one record of what was moved: a hash for each version of each entry,
   added right after the write. A version is what the entry holds and its own time in the same export,
   so the same words typed again later move again; a thing in a list has a hash of its own. What is in
   the record is never moved again, whatever export or app switch comes after, so words sent or cleared
   since do not come back. The files of a draft have no time of their own, and the old app keeps them when
   the server tells it that the draft was sent here: they move again only beside words written there
   later than anything in the box here.
5. A second page reads every entry back. The next start looks for the mark each batch left behind its
   words: without it they never reached the disk, and the record says they are lost. A store with no
   room for the mark is left as it is. Before a new export replaces the last one, the words found lost are
   files, in case the old app has dropped them by then.
6. Every start works out from the files alone what is still to do: an entry of the export that is not in
   the record moves. What cannot be read or written is tried at three starts, then said once, by kind
   and place (`moved-in/not-moved.txt`), and the move is finished.
7. The console reads the server's drafts as it opens and takes every later entry, a removal too. So right
   before it loads, once after each move, the app reads them first (`GET /api/drafts`, at most 4 seconds,
   `src/move/server-check.ts`), and by the console's own rule (`web/src/utils/draft-merge.ts`) every moved
   text that would go is a file in `other-versions/`. If the server does not say, every moved draft is
   copied there, and the notice says that it may be in its box as well. `unasked` in `state.json` is
   written before the words are and cleared after this, so a quit while no server answers skips nothing.
8. The person is told of every file in `other-versions/` they were not told of before
   (`toldFiles` in `state.json`, written once they answered), so a quit in between loses no notice.

Limits, all accepted. If the page dies in the moment between its writes and their record, a review
comment, a file of a draft or an unsaved file text that is submitted right then can come back once at the
next start. An entry with no time of its own, typed again word for word in one app after it was
submitted in the other, counts as the one submitted. And a file sent here that the old app still shows
beside later words from another browser comes back beside those words.

The export is kept 30 days after that, then removed; it stays while something in it is not moved, and
`other-versions/` always stays. `desktop.log` has counts only. The switch is `REPLACES_INSTALLED_APP`
in `src/flavor.ts`. To look at a store without writing anything (counts and sizes, no words), with the
app closed:

```bash
cd "Walnut Preview.app/Contents/Resources" && ./old-app-store --page move-page.js --dry-run
```

### And back to the Swift app

A person can go back at any time, with the words typed here. This app leaves them in a file, and the Swift
app takes them in before its console opens. There is one set of rules, `src/move/`, for both directions.

1. `src/move/keep-words.ts` writes `words-back/export.jsonl` in the data folder both apps share: the same
   format, checksum and mode 0600 as `moved-in/export.jsonl`, whole or not at all. It is written at a quit (once
   every window is closed, 5 seconds at most), when the app is about to be swapped (`keepWords()`), and by
   itself when words changed, at most once a minute, less often when the file is large, and only while the page is idle.
   So the words are there also when this app does not open any more and the Swift one is installed by hand.
   `src/move/kept-file.ts` says what goes in: every address a console ran at, each with the length of this
   app's record as it was read. An address that does not answer, and a database that cannot be opened, keep what the
   file had of them. `keepWords()` rejects when an address could not be read, and the person is told. Nothing is written
   when nothing changed, neither the page nor the record: words that came in, and were sent before anyone
   looked, leave the page as it was, and only the record says so.
2. `desktop/build-words-back.mjs` makes `words-back.js` of `src/move/swift/app.ts` for the Swift app's Resources. The
   steps run there in a bare JavaScript context on a queue of its own, and `page.ts` in an empty web view.
   `desktop/WordsBack.swift` gives them files, a hash and that view (`src/move/swift/host.ts`), and
   `desktop/WordsBackDecisions.swift` decides which file counts as taken in, when the console waits, when a notice
   shows and when its OK counts (`tests/desktop/words-back-tests.swift`).
   With nothing to take in it is one `stat`. The console waits 10 seconds at most; the rest is tried at the next start,
   and a script that says nothing at three starts is not started again for the same file.
3. Each app keeps a record of what it took in: `moved-in/moved.log` here, `words-back/moved.log` there.
   `src/move/both.ts` reads both. What the other app had and holds no more was sent, cleared or typed over
   there, so it goes here too, once and without a file; words it never saw become a file. An earlier state of
   words written on in the other app is no second version. Without a time of its own a thing goes only
   while the other store still has the mark of a move (`walnut.moved-in`): an empty new store says nothing of what was
   sent. An export names how long the record of its app was then, so an old file is not read with a newer record.
4. A power cut can take back what this app's store had when the file was written. At the first start after the Mac
   was started, this app holds its store against its own last file. What is missing, with no later time to say why,
   is recorded as `lost`: neither app reads it as sent. It comes in again if the Swift app has it, and is a text
   file the person is told of if not. That file is set aside first (`moved-in/own-before-start.jsonl`), for the next save
   takes its place, and goes once it was looked at.
5. A Swift app older than this has no such script. It finds its own store as it left it, and what it sent
   stays here as long as no time says so.

What it does not do:

- A logout or a crash is not waited for: the file is then that of the last save. Something with no time of its own
  (a review comment, a question that was not saved) that was sent in that last minute can come back once in the Swift app,
  and here when a power cut came right after. Sent and lost look the same then, and lost would be worse.
  So can one that the 10 seconds, or a crash, caught between its place in the store and its line in the record.
- An app that ends between the server's answer and its console has asked already: what another browser writes in the
  same box before the next start wins there, as in any browser, and no text file is made of the earlier words.
- The file holds what the browser store holds, a draft with a credential in it included. It is in the same folder
  as that store, readable by this person only (mode 0600), and goes nowhere else. The Swift app removes it a month
  after all of it is in. For a person who stays with this app it stays, and is written anew as they type.

`tests/desktop/electron-move-histories.test.ts` runs the steps under hundreds of made-up histories (two
apps, another browser, a server that is there or not, sends, crashes at any step, power cuts): no text is
lost and none comes back. It also shows that it finds the fault when step 7, or the rule for files in
step 4, is switched off. `electron-both-ways-histories.test.ts` does the same for both directions, any number of
changes in a row, and shows that words come back without the other app's record. `electron-keep-words.test.ts`
is about the file. `electron-both-ways.test.ts` runs the script of the Swift app, and
`tests/e2e/browser/words-back.webkit.spec.ts` runs it on a real WebKit store.

`tests/desktop/old-app-store-check.sh` proves the export, and whom it refuses, on a Mac with a made-up
app and store; its output is the fixture of `electron-move.test.ts` and `electron-move.spec.ts`.

## Build

```bash
cd desktop/electron
bun install --frozen-lockfile
bun run package                 # Linux or macOS: dist/Walnut Preview-darwin-arm64/
# On the Mac, in that folder:
bash finish/finish-mac.sh "Walnut Preview.app"   # builds the native parts, signs for this Mac only
```

`tests/e2e/browser/electron-shell.spec.ts` and `electron-parts.spec.ts` drive the real program on Linux, in no visible window
(first `bun x install-electron && bun run build` here).

Test knobs, as the installed app's: `WALNUT_DESKTOP_PORTS`, `WALNUT_DESKTOP_E2E_BACKGROUND=1` (under
every other window, never focused, silent, no system-wide key; `WALNUT_DESKTOP_PAGE_RULES` and
`WALNUT_DESKTOP_QUICKBAR_RELEASE_MS` then shorten the waits of `page-rules.ts` and the quick bar), and `WALNUT_DESKTOP_USER_DATA` (its data folder). Its log
is `desktop.log` in that folder, with the memory of all its processes every ten minutes. With the
background knob the helper takes no key, opens no microphone, asks for nothing and changes no choice.
`WALNUT_DESKTOP_INSTALLED_ID` watches another app in place of the installed one.
`WALNUT_APP_BUNDLE_ID` at packaging gives a test copy an id of its own. Only such a copy takes switches
for Chromium: on its command line or in `WALNUT_TEST_SWITCHES`.

`scripts/test-desktop-electron.sh` (a CI Mac only, in the nightly extra tests) changes the Swift app to
this one with drafts in it and goes back, in Settings and by the menu with a dead page, each time with words
typed here that the server never got, changes and updates to one that does not start, and measures the memory of both. `WALNUT_DESKTOP_E2E_GO_BACK=<file>` (with the
background knob) presses the menu item once that file is there.
