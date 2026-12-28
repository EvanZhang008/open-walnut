# Walnut iOS (native SwiftUI)

Native SwiftUI companion app for a Walnut server. Chat with your Personal AI,
browse and edit notes, all over the frozen
[`/api/v1` REST+SSE contract](../docs/reference/api-v1.md).

Replaces the Expo app in `../ios/` (kept as reference until this one is fully verified).

## Requirements

- Xcode 16+ (iOS 17 deployment target)
- [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`)

## Build

```bash
cd ios-native
xcodegen generate        # project.yml → Walnut.xcodeproj
xcodebuild -project Walnut.xcodeproj -scheme Walnut \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath DerivedData build
```

Always pass `-derivedDataPath DerivedData` (gitignored) from the command line.
Without it Xcode writes to `~/Library/Developer/Xcode/DerivedData/Walnut-<hash>`,
where the hash comes from the checkout path, so every temporary copy or worktree
leaves its own 70-500MB folder there that nothing ever removes (203 of them,
7.6GB, on 2026-09-28). A checkout-local path is deleted along with the checkout.

Or open `Walnut.xcodeproj` in Xcode and run.

`Walnut.xcodeproj` is **generated output and not committed** (see `.gitignore`);
`project.yml` is the source of truth — rerun `xcodegen generate` after pulling.

## Tests

A test run installs its own build on the simulator it runs on, replacing the app
there. So every test names its simulator by UDID: pick one you may replace
(`xcrun simctl list devices`) and export it as `WALNUT_SIM_UDID`. Never select one
by model name (`name=iPhone ...`): that is whichever simulator of that name simctl
finds first, which may be the one you use every day. The repo's scripts resolve
the simulator through `scripts/lib/sim-device.sh`: `WALNUT_SIM_UDID`, else a lease
from the machine's simulator queue (`WALNUT_SIM_QUEUE_SCRIPT`, on a test lane named by
`SIM_LANE`; lane a is the machine owner's own simulator and is never lent), else they
refuse. The helper's header describes the queue's `acquire`/`release` protocol.

```bash
cd ios-native
# unit + rendering-perf gates (no pairing needed)
xcodebuild test -project Walnut.xcodeproj -scheme Walnut \
  -destination "platform=iOS Simulator,id=$WALNUT_SIM_UDID" \
  -derivedDataPath DerivedData -only-testing:WalnutTests

# the XCUITest layer — use the script, see the note below
tests/ui/run-ui-tests.sh
tests/ui/run-ui-tests.sh -only-testing:WalnutUITests/VoiceQuickActionUITests
```

Some UI tests need the app PAIRED, which they take from `WALNUT_UITEST_SERVER` /
`WALNUT_UITEST_TOKEN` and otherwise skip. Run them through
`tests/ui/run-ui-tests.sh`, and do not reach for a bare `xcodebuild`:
**xcodebuild does not pass your shell's environment to the XCUITest runner
process**, so `export WALNUT_UITEST_SERVER=…` skips every test, silently — which
is what these tests did on every machine until the script existed, and a
permanently-skipping test is indistinguishable from a deleted one. The runner
only ever sees variables written into the `.xctestrun`'s `EnvironmentVariables`.
`TEST_RUNNER_WALNUT_UITEST_SERVER=…` is the documented way to put one there, but
on Xcode 26 it did not land even when passed to `build-for-testing`, so the
script checks the `.xctestrun` with `plutil` and writes the variables in itself.
That check is the point: it fails loudly instead of skipping quietly.

The script pairs at a dead port by default, which touches no real data and is
enough for all three voice tests plus the three board geometry tests (the board
renders disk-cached rows offline). Pass a real `WALNUT_UITEST_SERVER` when you
want live content, and `WALNUT_UITEST_ROW_ID` for the board's tap test, which
needs a throwaway task the run owns.

### From another host (a Linux devbox, any task)

`scripts/ios-fleet-test.sh` runs these on a Mac of your Walnut fleet from a task on
any host: it picks the least loaded connected Mac tagged `ios` (`host_list`,
`host_load`), sends this checkout's iOS sources with `host_copy`, runs
`tests/fleet/remote-run.sh` there through `host_exec`, prints the output as it
comes, and brings `summary.json`, the attached screenshots and (with `--video`)
a screen recording back to `$WALNUT_TASK_DIR/ios-fleet/<run>/`.

```bash
scripts/ios-fleet-test.sh unit                                  # WalnutTests
scripts/ios-fleet-test.sh --video ui -- -only-testing:WalnutUITests/BoardRingTapUITests
scripts/ios-fleet-test.sh --host mac-mini build                 # one Mac, by its alias
scripts/ios-fleet-test.sh run -- xcodebuild -version            # any command, WALNUT_SIM_UDID set
```

The Mac may be someone's computer in use, so a run keeps out of their way: it
refuses to start while the Mac's load is over 2 per CPU (`--max-load`, 28 on 14 cores),
its memory is tight, or under a quarter of its CPU is idle (`--min-idle`, 25%, an extra
condition, never instead of the load) (the script then tries
the next Mac, and when every Mac is busy it waits its turn: up to `--wait` minutes,
30 by default, so start it in the background when it may wait), boots its own simulator ("Walnut Fleet Test") headless with
`simctl` (no Simulator window, nothing takes focus), builds at utility priority
with half the cores, keeps its build products in the task's directory on that
Mac, and shuts its simulator down at the end. It also counts the Mac as busy while
a call is on there (a call app such as Zoom or Teams, or a browser, keeps the
display awake for the call). The first run for a task on a Mac asks the user to
allow it (the `host_exec` grant).

A Mac whose owner already runs a simulator queue (the protocol in
`scripts/lib/sim-device.sh`) can lend fleet runs one of its test lanes instead,
so a run makes no simulator of its own there. Two lines in
`~/.config/walnut/fleet.env` on that Mac:

```bash
WALNUT_FLEET_SIM_QUEUE_SCRIPT=/absolute/path/to/the/queue/script
WALNUT_FLEET_SIM_LANE=b
```

A run then takes that lane's simulator from the queue and gives it back at the
end; while the queue lends nothing (someone holds the lane or is next, or the
queue says the Mac must wait), the Mac counts as busy and the run tries the next
Mac or waits its turn.

To wait for a Mac from a Walnut trigger, ask the run's own refusals instead of
reading the load yourself: `remote-run.sh --can-start` goes through every refusal
a run meets before it builds, takes nothing, and ends on `CAN_START ready` (exit 0)
or `CAN_START busy <why>` (exit 75). `tests/fleet/mac-free-check.sh` is the whole
trigger check (run it on that Mac with `bash <checkout>/ios-native/tests/fleet/mac-free-check.sh`):
it fires once when a run would start and stays quiet while one would be refused.
Arm it with `"timeoutSeconds": 60`, pass the `--min-idle` and `--max-load` your runs
pass, and delete it once nothing is left to run. The lent lane's queue is asked with
its read-only `peek` (a queue without one is read with `show`), never with `may`,
which moves other names in the queue. The lane's machine gate (`~/.config/walnut/machine-gate.env`)
is asked too: while the lane's daily test budget there is spent, every run is sent away busy
before it takes the lane, and `--can-start` stays busy until it opens again at 00:00 Pacific.

### When no Mac takes the run: a GitHub macOS runner

When the Macs keep refusing a run (each busy, its simulator queue full, its memory tight)
for an hour (`--github-after`, in minutes; earlier tries of the same task that ended at most
20 minutes before count too), the run goes to a GitHub macOS runner instead, through
`.github/workflows/ios-fleet.yml`. A run that touches audio, which no Mac of the fleet may
play, goes there at once, and `--github` (or `--server`) sends one there now; `--no-github`
waits for a Mac only, as before.

The runner tests only what GitHub's `main` already holds: this checkout's iOS sources must be
those of one of main's last 300 commits, matched file for file, so uncommitted or unlanded iOS
changes never go there and are never pushed to be tested. The script says so ("land them,
then run again") and waits for a Mac instead. With `--server`, whose throwaway Walnut is built
from the same commit, the whole checkout must match. A command run (`run`) and arguments that are
not plain test selectors never go there: a GitHub run's inputs are public. The host whose `gh` is
signed in dispatches the run (`IOS_FLEET_GH_HOST`, this Walnut's own Mac by default), and its
results come back to the same `<run>/out/`, screened first (`tests/fleet/screen-out.py`: a public repository's artifacts
are anyone's to download): the summary, the attached screenshots and text, and the recording,
never the result bundle.

```bash
scripts/ios-fleet-test.sh --github --video ui -- -only-testing:WalnutUITests/BoardRingTapUITests
# The UI tests paired to a throwaway Walnut on the runner, running a Playwright plugin
# fixture (tests/e2e/browser/plugin-mic-server.ts; test data only):
scripts/ios-fleet-test.sh --server drawing --video ui -- -only-testing:WalnutUITests/PluginAppsRealServerUITests
```

## Architecture

```
Walnut/
  App/        WalnutApp (entry, setup gate, tab shell)
  API/        WalnutAPI (URLSession REST client) · SSEClient (streaming) · Models
  Core/       Theme · AppConfig (UserDefaults) · KeychainHelper (token) · DiskCache
  Stores/     @Observable ChatStore · NotesStore · ConnectionStore
  Views/      SwiftUI screens (Chat, Notes, Settings, Setup)
```

- **Auth**: device token in the Keychain; every request sends `Authorization: Bearer`.
  A 401 anywhere wipes config and returns to setup.
- **Streaming**: one SSE connection per open conversation; `Last-Event-ID` on
  reconnect with exponential backoff, `: ping` comments ignored.
- **Send flow**: POST message → 202 `{turnId}` → deltas arrive on the open
  stream; `409 turn_active` disables the composer until `message-end`.
- **Caching**: conversations / message tails / notes tree cached to disk
  (stale-while-revalidate — cached data renders instantly, refresh follows).
- **Notes**: optimistic locking via `expectedHash`; on 409 the user picks
  overwrite (last-write-wins) or reload.

## Voice Quick Action ("Voice to Walnut")

The fastest path from pocket to Personal AI: long-press the app icon, pick
**Voice to Walnut**, talk, stop. The transcript is sent to the main agent
immediately, with no draft review and no intent picker: the agent reads the
sentence and decides whether it's a search, a note, a task, or a chat.

```
long-press icon                       UIApplicationShortcutItems (Info.plist)
  │
  ▼
QuickActionDelegate                   cold: didFinishLaunchingWithOptions
  │  (UIKit; the only reason it exists)   warm: performActionFor
  ▼
VoiceQuickAction.shared               mailbox: pending request + autoSendArmed
  │  (2-minute TTL, one-shot consume)
  ├──▶ MainTabView                    brings the Chat tab forward
  ▼
ComposerBar (chat only)               switch to the main agent → voice.start()
  │
  ▼
stop ─▶ VoiceRecorder.stopAndTranscribe ─▶ ChatStore.send (the ordinary path)
```

- The mic only opens on a composer the user can SEE (a retained off-screen tab
  never records), and only while online: recording would work offline but the
  SEND wouldn't, and the shortcut's entire promise is that it reaches the agent.
- Auto-send is **one-shot**. Any interruption of the happy path (cancel, failed
  transcription, navigating away, a mic that wouldn't open) disarms it, so the
  preserved audio's later Retry lands in the draft for review instead of sending
  text the user never saw. Audio itself is preserved exactly as always: the
  no-loss contract in `VoiceRecorder` is untouched.
- The recording row's caption states the consequence: "Recording. Stop to send"
  for a quick-action take, plain "Recording…" for an ordinary mic tap.

Tests: `WalnutTests/VoiceQuickActionTests.swift` (routing, TTL, one-shot arming,
Info.plist ↔ Swift constant pinning) and `tests/voice/voice-quickaction-e2e.sh`
(real app + real mic + isolated server; asserts the transcript arrives as a user
message on agent `general`).

## Voice mode when Walnut is left or the phone locks

- Hands-free voice mode goes on: it listens, sends on a pause, reads the answer and says when a card
  waits. Its card (a Live Activity, `VoiceLiveActivityWidget`) says so on the Lock Screen and in the
  Dynamic Island from the moment voice mode is on, and **Turn off voice** there turns it off. Only the
  person turns it off: a quiet minute, a failed send and earphones taken out do not. Swiping the card
  away turns it off too, and iOS ends a card after 8 hours, which does the same.
- It needs `voice_talk_over` (one microphone that stays open: iOS lets no app open one from behind) and
  Live Activities allowed for Walnut. Without either, leaving pauses hands-free: words already said are
  sent, and it listens again on the way back, with a line that says how to turn the card on.
- A call or Siri takes the microphone: the card says **Voice stopped**. It goes on by itself when iOS
  gives the microphone back, or when Walnut is opened. Earphones put in or taken out change the
  hardware under one running engine (`VoiceDuplex.changeOver`).
- Earphones taken out: nothing more is read through the phone's speaker, and it listens and sends on
  (`VoiceModeController+Earphones.swift`). The voice bar and the card say **Not reading aloud: earphones
  are out** with **Read aloud**, and a panel's strip says it too. That button, or earphones put in, reads on
  from the sentence it was in, or a newer answer instead. The mic and talking leave it so. Voice mode
  turned on with no earphones reads through the speaker.
- With Walnut left only the session's page and the connection stay awake (`LifecycleHub`,
  `staysAwake`), fed to voice mode by `VoicePageLink`, never by a view: iOS draws none then. A take
  goes to the server while it is recorded only once someone talks in it.
- A recording opened with a tap (hands-free off) ends when Walnut is left. It becomes text that waits
  on the voice bar with **Send again**; it never goes by itself (`VoiceRecorder.stopAsLeft`).
  Dictation in the message box is not voice mode: it goes on behind a locked screen.
- The screen stays on while voice mode listens, until a quiet minute and for 10 minutes at most. There
  is no switch for it: remove the `isIdleTimerDisabled` lines in
  `Walnut/Views/Sessions/VoiceModeBar.swift` to take it out.
- A sound over the answer stops it at once. When its take holds no words (a cough, a car, wind) the
  answer goes on from the start of its sentence and the session is told of no cut
  (`VoiceModeController+ReadOn.swift`), in front as well.
- A tap that stops the voice, with nothing said after it, stops only the part being read (the words
  between two tool calls): the parts after it are read, written already or not, once 6 s of the tap's take
  held no voice. New words, a lone "Stop." and the bar's stop end the whole turn. The session is told of
  a tap's cut once something is said after it.
- What was read aloud stays on screen: a turn the session began by itself folds the words before its
  answer, except those voice mode read (`Stores/ReadAloudRows.swift`, kept for a reload).
- With no link, hands-free listens on and says that what was said is sent when the link is back
  (`VoiceModeController+LostLink.swift`). Then each waiting take is heard once more and the words go out as
  one message, older first. Discard, Retry, Cancel, turning voice mode off and 10 minutes end the wait: the
  take stays with **Retry**. A voice request caught on a network the phone left is asked again on the new
  one (`Core/LinkWatch.swift`).
- iOS's voice reads at the speed set for voice mode on the server (`tts.speed`), asked for as each answer
  comes (`Core/VoiceSpeed.swift`). Below 0.83 iOS's compact voices were not heard to slow any more.
- No simulator shows iOS's own part: a locked phone's microphone, a call, real earphones.

## Voice mode under a panel

A panel or a drawer over the page covers the voice bar while voice mode goes on. Its foot then says
what voice mode is doing (Listening, Sending, Working on it, Waiting for you, Speaking, Voice is paused) with **Turn
off voice**, one tap (`Walnut/Views/Shared/VoicePanelStrip.swift`). Raise a sheet with `.panel(` and a
full-screen page with `.coverPanel(`, never SwiftUI's own `.sheet(` or `.fullScreenCover(`: those two
carry the strip (guard: `tests/ios/voice-panel-strip-guard.test.ts`). It stays one row at every text
size (a long press shows its words large), so it never takes a panel's own room.

## Flight recorder (field diagnostics)

TestFlight builds can't be attached to with a debugger, so the app records what
it does and ships it to **your own** server. The design goal is that after any
field incident the app's behavior is reconstructable minute-by-minute *without
asking the user anything*.

```
log call site                       AppLog.debug/info/warn/error
  │  (O(1): one struct under a lock, no I/O, no formatting)
  ▼
staged (memory)  ──5s timer / 64 lines──▶  LogSpill (disk JSONL + byte cursor)
                                              │  ~16 MB rolling, oldest-first
                                              │  eviction, drops COUNTED
                                              ▼
                          45s timer / 200 lines / error debounce (12s)
                          / connectivity recovery / foreground
                          / freeze + memory-warning (uploadCritical)
                          / Settings → "Send Diagnostics Now"
                                              │
                                              ▼
                            gzip (~9x) ─▶ POST /api/v1/client-logs
                                              │  cursor advances only on 2xx
                                              ▼
          ~/.local/state/open-walnut/logs/ios-client/<device>-<day>.log
                                              │
                       subsystem=freeze|crash ─▶ bus client:incident
                                              ─▶ notification (console bell)
```

- **Full-dump is the default.** Every level (`debug` included) from every
  subsystem is retained and uploaded. Dial back with the `walnut.logLevel`
  UserDefaults key if ever needed.
- **Volume** (measured, realistic mix): ~194 B/line raw, ~9× gzip. A heavy 12 h
  day ≈ **2.3 MB** on the server, **~250 KB** on the wire. The 16 MB disk queue
  holds days of backlog, so a long offline stretch loses nothing.
- **Losing a line is hard, and an unavoidable loss is visible.** Uploads are
  acknowledged by byte cursor after a 2xx (a kill mid-flight re-sends, never
  drops), and cap eviction emits a `dropped lines` marker so a gap is labelled.
- **Automatic breadcrumbs, no per-call-site work.** `FreezeContext` crumbs
  (send, focus/blur, kb-show/hide with the 10 s flip count, turn-end, screen
  enter/leave) fan out to the log through a sink, and a 30 s heartbeat samples
  the whole freeze snapshot (screen, draft/history/live sizes, memory) with a
  quiet-collapse so an idle app doesn't pad the tape.
- **Main-thread-free end to end.** Append, flush, persist and upload all work
  while the main thread is FROZEN — that is what lets `MainThreadWatchdog`'s
  report escape a hang. Nothing on these paths may touch UIKit or the main queue
  (device identity and the `UIApplication` reference are cached at startup; see
  `BackgroundAssertion`).

Key files: `Core/AppLog.swift` (levels, batching, upload) ·
`Core/LogSpill.swift` (durable queue) · `Core/Breadcrumbs.swift` (heartbeat +
crumb sink) · `Core/FreezeContext.swift` (O(1) state snapshot) ·
`Core/MainThreadWatchdog.swift` (freeze detector) · `Core/CrashReporter.swift`
(MetricKit) · server: `src/core/notifications/client-incidents.ts`.

## Pairing

On first run enter the server URL and a device token (from `walnut device add`),
or copy a `wn://pair?name=..&token=..` link and tap "Paste pairing link".
