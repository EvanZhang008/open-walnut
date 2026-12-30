# Walnut Desktop App

A tiny native macOS wrapper (Swift + AppKit + WebKit) that runs Open Walnut as a
real desktop app instead of a browser tab. It installs Walnut on first launch,
starts the local server, and shows the web console in a `WKWebView` window.

It's deliberately thin — **all** the product lives in the main Open Walnut
codebase. This wrapper only:

- On first launch it installs Walnut by itself, the compiled file with
  everything inside, with the `install.sh` it carries in `Contents/Resources`,
  the same script `curl … | sh` runs, into `~/.local/share/open-walnut`
  (`versions/<version>/walnut`, with `walnut` linked into `~/.local/bin`). A
  release's app carries that file too (`Contents/Resources/release/`, one DMG
  per Mac architecture, signed with the app's identity and the hardened runtime
  with `walnut-file.entitlements`, since notarization looks at every binary in
  the app), so this takes a few seconds and no network; one without it for
  this Mac downloads it (with a progress bar). Nothing else needs to be
  installed. That copy also updates itself in place. A Mac that still has the
  Node archive an older app installed keeps running it until the next app
  update installs the file over it.
- Updates itself: a quiet check 15 seconds after launch and every 4 minutes,
  an update item in the sidebar once there is one, a download you start, and
  **Restart to update** (see [Updates](#updates)).
  Or point it at an existing `~/.open-walnut` install or a source checkout.
- For a source checkout, finds **bun** (PATH, `~/.bun/bin`, Homebrew, `/usr/local/bin`),
  at least the version the checkout's `package.json` pins.
- Starts the server (`walnut web`, or `bun dist/cli.js web` for a checkout) on port **3456** (falls back to 4567),
  reclaiming a stale server orphaned by a previous crash, and loads
  `http://localhost:<port>` in the window.
- Restarts an owned server automatically after an unexpected exit, with bounded
  backoff to prevent a crash loop.
- Cleanly stops the server it started when you quit.

## Requirements

- macOS 12+ (Monterey or newer)
- To build it: **Xcode Command Line Tools** (`swiftc`): `xcode-select --install`
- To run it from a source checkout: **bun**, at least the version its `package.json`
  pins (`curl -fsSL https://bun.sh/install | bash`), and a build (`bun install`,
  `bun run web:build`). The downloaded app needs nothing else.

## Build

Two scripts, same output bundle (`Walnut.app` in this directory):

```bash
# Fast, native-arch build — best for local development / testing
./build.sh

# Distributable: universal binary (arm64 + x86_64) + Walnut.dmg
./build-release.sh

# A release's: carries that release's file for one Mac, + Walnut-<arch>.dmg
WALNUT_APP_VERSION=0.7.0 WALNUT_APP_RUNTIME=walnut-0.7.0-darwin-arm64.gz \
  WALNUT_APP_RUNTIME_SUMS=SHA256SUMS ./build-release.sh

# The other Mac app of the release, on Chromium: + Walnut-Chromium-<arch>.dmg
WALNUT_APP_EDITION=chromium ./build-release.sh
```

One command builds and signs. A release runs it twice, `WALNUT_APP_HALF=unsigned` and then `=signed`, and puts
its certificate on the Mac between the two: everything that installs, bundles, compiles or packages is in the
first half, so no third-party build code runs beside the certificate.

A release has two Mac apps ("Two editions" below). `build-release.sh` checks the app it made before it
signs it, and the DMG after (`scripts/check-mac-edition.mjs`): the edition, id, version, macOS and
architecture each file name promises.

### Signing

The two scripts deliberately accept different identities:

- `build.sh` (local) takes any certificate, **Developer ID or Apple Development**. A stable signing identity is what makes macOS remember permission grants (the microphone prompt), so a plain rebuild does not re-prompt. Ad-hoc identities change every build, which re-prompts every time.
- `build-release.sh` (for other people) takes **only Developer ID Application**, and falls back to ad-hoc otherwise. An Apple Development certificate is worthless to recipients (Gatekeeper does not trust it for distribution) and actively dangerous: it expires yearly, and an expired or revoked identity makes the app refuse to launch behind a misleading "you can't use this version of the application" alert. Ad-hoc never expires, so it is the safer fallback.
- Both scripts assess the signature after applying it and move to the next identity when the certificate itself is untrusted (revoked or expired).

For a warning-free first run for other users the app must be signed with a
Developer ID, with the hardened runtime and `Walnut.entitlements` (the microphone
and the calendar, which the hardened runtime withholds otherwise), and notarized.
`build-release.sh` does all of it when told how:

```bash
WALNUT_SIGN_IDENTITY="Developer ID Application: …" \
WALNUT_NOTARY_KEY=AuthKey_XXXX.p8 WALNUT_NOTARY_KEY_ID=XXXX WALNUT_NOTARY_ISSUER=<issuer-id> \
  ./build-release.sh   # signs, notarizes and staples the app, then the DMG
```

Releases do this in GitHub Actions (`.github/workflows/mac-app.yml`, called by
`release-archives.yml` once the archives are attached): the identity and an App
Store Connect API key live only in the repository's `release` environment, go
into a keychain made for the job, and each DMG (`Walnut-arm64.dmg`,
`Walnut-x64.dmg`) is attached only after Gatekeeper accepts it as a browser
download and its first launch has installed that release and served the console
(`scripts/desktop-smoke.mjs`, each on a Mac of its own architecture, from what it
carries, with no network).

Then either launch it in place or install it:

```bash
open Walnut.app                 # run from here
cp -r Walnut.app ~/Applications # or install for the current user
```

### Putting a build in place

To replace an installed Walnut.app with a build you made, quit Walnut, then:

```bash
sh desktop/apply-update.sh 0 /Applications/Walnut.app "$PWD/desktop/Walnut.app" /tmp/apply-update.log
```

It is the swap the app's own updater runs: it refuses while Walnut still runs,
renames the old app aside, moves the build in, ends the session hosts that ran
from the old app (the session daemon keeps its sessions for the next one, and
whatever started a host starts it again from the new app), deletes the old app
and opens the new one in the background. The build is moved, not copied.

**Never keep the old app as a copy** (a dated one beside it in /Applications,
one in Application Support, or under any other name): each copy is one
more app with Walnut's identity, and a process still running from one asks macOS
for permissions as that copy. On 2026-11-12 session hosts left running from such
copies asked for Local Network access again, and a "Don't Allow" given to one
copy would cut the whole of Walnut off from the local network. To go back to a
release, download it again. `tests/scripts/no-walnut-app-copies.test.ts` fails on
a script or an instruction in this repository that names such a copy.

`build-release.sh` additionally produces `Walnut.dmg` (or `Walnut-<arch>.dmg`
when it carries a release): a drag-to-Applications disk image you can hand to
other users.

## First run

A build that was not signed with a Developer ID and notarized (see
[Signing](#signing)) makes Gatekeeper warn the first time. Right-click
`Walnut.app` → **Open** → **Open**, or:

```bash
xattr -dr com.apple.quarantine Walnut.app
```

On first launch the app installs the self-contained Walnut by itself and opens
the console; nothing to click. A release's DMG carries it (a few seconds, no
network); a build without it for this Mac downloads it (a minute or so, with a
progress bar).
**Use an existing installation instead…** on that screen points it at a
directory you already have (a `~/.open-walnut` with a built `source/`, or a dev
checkout); the download stops only once a folder is picked. A Mac where
`install.sh` already ran uses that copy without downloading. Subsequent launches
start instantly. **Reset Setup…** (app menu) shows the choice again.

## How it works

`main.swift` is the app (AppKit), with a few files beside it. Key pieces:

- **Setup**: a first launch runs the bundled `install.sh` (`BundledRuntime.swift`)
  on the release the app carries for this Mac, as a `file://` base, or else on
  the GitHub release (reading the download's percentage off its progress bar),
  and the server then
  runs as that copy's `bin/walnut` link, so a restart after an update runs the
  new version (an older Node archive: on its own Node). **Set Up Now** (from Use
  Existing, for a folder with no Walnut yet) installs the same self-contained
  Walnut with its data in that folder. A setup an older app made there as an npm
  checkout (`<folder>/source`) moves to it on the next launch and keeps its data
  (`AppBuiltCheckout.swift`): the old app's Node server is stopped first, and the
  checkout is removed once the new Walnut has served. Only a checkout that is
  provably the old app's (its shallow clone, untouched but for its own build)
  moves; one the user keeps at `<folder>/source` runs as a checkout, on bun.
  Progress and a full `bootstrap.log` land in
  `~/Library/Application Support/Walnut/`; Retry runs the setup that failed again.
- **Server lifecycle**: spawns `walnut web --port <port>` (a checkout: `bun dist/cli.js web --port <port>`) with
  `OPEN_WALNUT_EXIT_ON_ORPHAN=1` so the server self-terminates if the app dies
  uncleanly (no port left held). Detects an already-running server and only
  reclaims it if it's an *orphaned* Walnut process (parent PID 1).
- **Window** — a `WKWebView` pointed at `http://localhost:<port>`; external
  links open in the default browser.
- **Links** (`AppLink.swift`): the app registers `open-walnut://`, so a plugin
  install link (`open-walnut://install-plugin?url=<git url>`) clicked in a
  browser or a chat app opens Walnut on the Plugin Store with an "Install from a
  link" card. The app only hands the link to the page; nothing installs until the
  person turns on the trust switch and presses Install.
- **The `walnut` command** (`CommandLineTool.swift`): when no `walnut` is on the
  login shell's PATH, the app links `~/.local/bin/walnut` to the Walnut it runs
  and, if that folder is not on PATH, adds one marked line to `~/.zprofile` or
  `~/.bash_profile`. A `walnut` the user already has is never replaced. Walnut >
  Install 'walnut' Command runs the same check and says what it did.
- **Dictation in any app** (`GlobalDictation.swift`): a system-wide key starts and
  stops a recording, and the words go to the app in front. The key is
  Control-Option-Command-D until you set another in Settings, Voice, Dictate in any
  app (`DictationShortcut.swift` holds the rules for a key, `DictationBridge.swift`
  answers the settings page). While it records, a pill at the bottom of the screen
  shows the waveform and a close button: closing ends the recording with nothing
  typed or copied, and keeps it under Settings, Voice (`DictationPillView.swift`,
  `DictationGuard.swift`).

## Updates

The app updates itself as a whole (`AppUpdater.swift`, with the state and its
rules in `AppUpdateMachine.swift`):

1. **Check.** 15 seconds after launch, then every 4 minutes, the app asks the
   releases page for the newest release (`releases/latest`, the redirect to its
   tag; no API call, so no rate limit) and whether that release has a DMG for
   this Mac yet. Nothing shows while there is nothing to do.
2. **Download.** A small notice at the bottom of the window says "Walnut update
   available · Download"; **Check for Updates…** in the app menu and the row in
   Settings → General do the same. A click downloads `Walnut-<arch>.dmg` (a ring fills as
   it comes in), copies the app out of it and checks that the new app is valid
   and satisfies the running app's designated requirement: only a build signed
   by the same developer, with the same bundle id and the expected version, can
   replace it. A failed download offers a retry.
3. **Restart to update.** The same notice then says "Walnut updated · Restart".
   A click restarts at once unless something in an app window would be lost: a
   message typed in a session box is saved and comes back, so it never holds the
   restart; text in other boxes, an attached image, unsaved file edits or a note
   still saving are listed with the window and session they are in, a **Go
   there** button each, and **Restart Anyway** (`web/src/utils/unsaved-work.ts`,
   the `unsavedWindows` request in `AppUpdateBridge.swift`). A build installed
   over the running app (`--desktop-update-bridge`) gets the same notice and the
   same rule. Then the app stops its server
   (5 seconds at most), hands the swap to `apply-update.sh` and quits. The
   script waits for the app to exit, lets the two apps change places in one
   step (the old one comes back if anything fails, or the script is stopped), ends the session hosts
   that ran from the old app so they start again under the new one, deletes the
   old app and opens the new one. Sessions run in the session daemon, which keeps
   them for its successor, so they keep going across the restart. Both apps say
   that they started (`WalnutSaysItStarted` in Info.plist, with the first window or when
   the person quits before it): only then does the script delete the one before it; a new app that ends
   or hangs first is taken out again, and offered again once the person asks for updates. The
   published apps up to 0.6.53 carry a script from before this and go back only when the swap itself fails.
4. **The Walnut inside.** The new app carries the new release's Walnut. On its
   first launch it installs that copy over the older one before the server
   starts (offline, a few seconds), and never over a newer one (a runtime that
   updated itself, or follows the nightly channel, keeps its own).
5. **Walnut's own updates.** Between app updates, the self-contained Walnut
   updates itself while its server runs, never before it listens: the app
   starts the server with `WALNUT_LAUNCHER_UPDATES=1` (a download before listen
   would count against the app's startup deadline, and the restart after it
   would be a process the app does not know), and once the server answers it
   runs `walnut update --auto` once in the background (`runtime_update_*` in
   desktop.log). It keeps `updates.auto: false` and a version held back after
   a failed start; the next server start runs the new version. A Node archive
   from the releases before the compiled file starts with
   `WALNUT_NO_AUTO_UPDATE=1` too, the only switch its 0.6.x code knows (its npm
   install before listen took 6.5 minutes under load, and the 180 s startup
   wait killed it on every launch). The first launch of an app that carries a
   file at least as new installs that file before the server starts; otherwise
   the app runs its own `install.sh` once the archive's server answers, which
   puts the newest release's file in beside it (`runtime_archive_move_*`), and
   the next start runs the file. An archive on a prerelease waits for an app
   that carries a newer file.

### Two editions

| | File of a release | Info.plist | macOS |
|---|---|---|---|
| The Swift app (this folder) | `Walnut-<arch>.dmg`, in every release, for good | no `WalnutEdition` | 12 |
| The app on Chromium (`electron/`) | `Walnut-Chromium-<arch>.dmg` | `WalnutEdition` = `chromium` | 13 |

One bundle id, one signature, one data home (`AppEdition` in `AppUpdateMachine.swift`,
`scripts/mac-editions.mjs`). The published apps ask for the first name only, and check nothing but its
version, so the app on Chromium never goes under it.

An app updates within its own edition. **Changing it is always the person's click**: a row in Settings,
General, under the app's update (**Use the new Mac app**, or **Go back to the previous Mac app**), and in the app on
Chromium also **Go Back to the Previous Mac App…** in the app menu, which works when the page does not.
The row shows once a release is known to have the other file for this Mac and this copy can update; on a macOS
too old for it the row only says so. It is two presses, as an update is: Download, then Restart to Switch
(`AppUpdater.downloadEdition`, `changeEdition`). The file is the newest release's that has it. A release is tagged
before its files are up, so one without it takes away nothing that was found before, and an app that knows of
none asks the release it came from (`AppUpdateMachine.otherEditionReleases`). It is checked as an update is, and
must be the edition asked for. A check that runs at that moment is waited for; a press that is refused says why.
Unsaved work is asked about as before an update, and the app comes back by itself when the other one does not
start. Each edition keeps its own list of versions that did not start (`starting.failed`,
`starting.chromium.failed` beside the downloads): nothing downloads one of them by itself, and only the person's
own try of that edition and version takes it off. The text size and Reduce Transparency are one choice in both.
A change's download is never kept for a later run. `tests/desktop/mac-editions.test.ts` fails
on any new place that builds Electron under the old name, points a first download at the new one, or
changes the edition without a click.

Updates are off in a build with no feed (`build.sh`; a release build names the
GitHub releases page in Info.plist as `WalnutUpdateFeed`), in an ad-hoc signed
build, with `WALNUT_DISABLE_AUTO_UPDATE=1`, and in an app that runs from the DMG
or from App Translocation (move it to Applications). Downloads are kept in
`~/Library/Caches/Walnut/Updates`. Test knobs: `WALNUT_UPDATE_FEED_URL`,
`WALNUT_UPDATE_STARTUP_DELAY_MS`, `WALNUT_UPDATE_POLL_MS`; and
`scripts/desktop-update-e2e.mjs` runs the whole flow between two local builds
signed with the same identity, with a local releases page and the page's own
update item clicked by the app (`WALNUT_DESKTOP_E2E_UPDATE_CLICKS=1`). `--change <app>` adds the app on
Chromium to that page and goes there and back; `scripts/mac-app-every-version.mjs` updates every published
version to a new DMG, on a CI Mac.

Config (chosen home, source dir and, for the self-contained copy, its install
dir) is stored at `~/Library/Application Support/Walnut/config.json`. Use **Reset Setup…** from the
app menu to start over.

Desktop lifecycle events are written as JSON lines to
`~/Library/Application Support/Walnut/desktop.log`. The log rotates at 1 MB
and keeps one previous copy.

Test knobs (environment): `WALNUT_DESKTOP_PORTS` (comma-separated, instead of
3456 and 4567) and install.sh's own `OPEN_WALNUT_*` knobs, which pass through.
For the restart of an installed update on a Mac where the real app keeps running:
`WALNUT_DESKTOP_E2E_BACKGROUND=1` opens the window behind every other window without
taking focus, keeps its page running though covered, and leaves the dictation keys to the person's own app; `WALNUT_DESKTOP_UPDATE_APP=<path to .app>` lets an isolated daemon
(an ephemeral server's) offer that copy's update, which no isolated daemon does
otherwise; `WALNUT_APPLY_UPDATE_OPEN` (also apply-update.sh's) is the program the
restart helper runs with the app's path to open it again, so the new copy starts
with the test's environment. The copy needs its own bundle identifier: the helper
only restarts an app when exactly one with that identifier is running.
`WALNUT_DESKTOP_E2E_SCRIPT=<file>` adds that script to the main window's console
page, for a test's own steps (typing a draft, reading what the page shows).
`WALNUT_DESKTOP_E2E_SNAPSHOTS=<dir>` (with the background knob) writes the console
page's own pixels there once a second (`<epoch ms>.png`), for a test's video:
WebKit paints the page as it is then (`createPDF`), so the window may be covered
and the Mac locked. Before the console shows, the loading and error screens are
drawn from the window's own views the same way, and the memory notice the
shell draws over the page is drawn into each frame where it sits.
`WALNUT_DESKTOP_E2E_IDLE_FILE=<file>` (with the background knob) holds `<seconds>`
or `<seconds> visible`: the user's idle time the page-process watchdog sees, and
with `visible` a window it takes as in front of the user (read on every check), so
a test copy plays someone who works and then pauses, whatever the person at the
Mac does. The watchdog's thresholds are UserDefaults, which a test passes as
launch arguments (read, never stored): `-walnutWebContentWarnMB 400
-walnutWebContentRecycleMB 600 -walnutWebContentSampleSec 5
-walnutWebContentMinAgeSec 20`. Only the recycle threshold is tunable: a test copy
that plays a window on screen (`visible`) is swapped for memory only past 3.5 GB, so a
memory swap under that is played with the window off screen.
`WALNUT_DESKTOP_E2E_NOTICE_CLICK=1,3` (with the
background knob) presses Reload Page on the memory notices of the run with those
numbers, three seconds after each shows.

The page-process watchdog (`WebContentPolicy.swift`, `WebContentWatchdog.swift`)
samples the window's WebKit page process once a minute. Past the recycle
threshold (2.2 GB) it replaces the process with a new one once the window is off
screen (a swap on screen leaves the page's graphics charged to kernel_task), and
past 3.5 GB on screen too, at the user's next 3 s pause in input; both moments
are looked for every 2 s. A recycle is always a new process, since reloading the page in
its own process stopped freeing its memory. A newer build on the server never loads the
page again by itself (a reload loses the reader's place): the page says one is there, the
reload is the reader's press, and the watchdog only logs it. A
swap keeps the page's URL and the drafts the page stores, and never runs over
text a reload would lose. A native notice over the page with **Reload Page** is
the last resort: it shows only when the swap needs the person (unsaved text, a
page that does not answer, three swaps already this hour) or a page past 3.5 GB
waited five minutes for a pause that never came, and after **Later** it does not come back
in that process until the page grows past another 3.5 GB (`noticeTier`), so a
page that keeps growing is never left with no sign. A page past 3.5 GB that does
not answer the unsaved-text question for ten minutes is reloaded anyway; text the
page says a reload would lose is never thrown away by the watchdog, and what that
text is goes to the log once per hold (`webcontent_unsaved_items`). AppKit draws
the notice, so it shows even when the page has stopped painting. Going high and again critical, it logs what holds the memory by
`footprint` category (`webcontent_breakdown`).

A launch next to a Walnut server that already owns the data directory (its lock,
`<home>/server.lock.json`) waits for that server, up to three minutes, and opens
its console; it never starts a second one, which the lock would refuse. A server
that says its macOS login session ended (`loginSession` in `GET /api/config`: it
cannot look up its user or resolve names, after a logout it outlived) is stopped
and replaced by one the app starts in the current session.
`scripts/desktop-first-launch-e2e.mjs` runs both on this Mac with a test copy
(`--scenario busy|gone|ended`, `--video <dir>`; `--before` for a build from
before this behavior).
`scripts/desktop-smoke.mjs` uses them with a throwaway `HOME` and
`CFFIXED_USER_HOME` (which `NSHomeDirectory()` follows) to launch a built app
the way a new Mac would; CI's macOS release rehearsal runs it on every push.

## Notes

- Bundle identifier: `com.local.walnut-desktop`.
- Never make a variant app by copying a built `Walnut.app` and changing its bundle
  identifier. macOS ties its Local Network permission to the program's UUID, and the
  copy shares it: once the copy is registered (opening it, `lsregister -f`), the real
  app's whole process tree (server, daemon, every session and its commands) is judged
  as the copy, which has no permission, so every connection to a machine on the local
  network fails with "No route to host" while the internet still works (2026-11-03: a
  demo copy cut the Mac off from every LAN host for half an hour). A variant must be
  linked on its own (`-Xlinker -random_uuid`, or a build of its own target), and never
  answer a Local Network prompt with Don't Allow for a Walnut process.
- Start a test build on a Mac someone uses without registering it. macOS adds an app to its list of
  apps on every start of its program, changed or not, and then writes the whole list to a new file;
  Safari and others keep the space of the old file until they quit (2026-12-23: 70 files, 7.7 GB,
  from a few nights of test builds). Building and signing register nothing. The system's own services
  register the app when they look it up, so a sandbox rule on the app does not stop it. What does is
  running it from a clone in a folder whose name has no dot, which macOS does not take for an app:
  `cp -Rc "<X>.app" "<X> test copy"`, then `"<X> test copy/Contents/MacOS/<program>"`, for an app that
  stays out of the Dock (`LSUIElement`). Keep one clone and start it again: the first start of a new
  Electron build still registers its `Helper.app` once, in the system's own list. A link, a Shortcuts
  action, a Safari extension, `open` or an app that updates itself needs the real app: test those
  once, on the finished build, and run `lsregister -u <X.app>` before you delete it.
- This wrapper is macOS-only. Other platforms run Walnut via the CLI
  (`open-walnut web`) and a browser.
