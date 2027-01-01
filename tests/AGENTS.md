# Testing — Quick Reference

**Full implementation details: `.claude/skills/walnut-testing/SKILL.md`** (5-tier pyramid,
per-tier configs, known pre-existing failures, live test pattern, Playwright modes).

## Essentials

- Tiers: unit (`tests/core|model`) → integration (`tests/web/routes`, supertest) → e2e
  (`tests/e2e`, real server on port 0) → browser (`tests/e2e/browser`, Playwright) → live
  (`*.live.test.ts`, real APIs, opt-in via `WALNUT_LIVE_TEST=1`).
- **Every tier runs on bun, with no Node needed** (`bun run test:quick`, `bun run test:focus
  <path>`, `bun --bun vitest run --config <config>`). `npx vitest` starts vitest on Node and the
  global setup refuses it. A child a test starts runs `process.execPath` or `bunRuntime()`
  (`tests/helpers/bun-runtime.ts`), never `node`, `tsx` or `npx`. The Playwright runner stays
  on Node (its fixture servers run on bun), and so does what a user runs on Node: a test that
  runs npm skips without it (`npmOnPath()`, `tests/helpers/npm-on-path.ts`) and is listed in
  `test:npm-channel` or `test:plugin-packages`. There is one session daemon
  (`src/providers/daemon-standalone.ts`): a test that starts it for real runs that file under bun
  (`testBun()`; `tests/helpers/daemon-twin.ts` and the other daemon helpers do it for you).
- **Live cloud journeys** (`tests/e2e/cloud-mobile-journey.live.test.ts`): run via
  `bun run test:live:cloud`: the runner script derives the cloud URL + device token from the
  data repo's git remote and injects them via env (zero secrets in the repo; in-process
  derivation is impossible because VITEST forces `WALNUT_HOME` to a temp dir). Asserts the
  CLI's actual reply text, not status codes. Born from the 2026-08-07 incident: all mocked
  tiers were green while the phone couldn't use a session it had just created — cross-machine
  features need one zero-mock journey before they count as done.
- Every test file mocks constants to a unique tmpdir: `vi.mock('../../src/constants.js', () =>
  createMockConstants())` — no shared-state pollution between files.
- **Never start several calls at once that each `await import()` a `vi.mock`ed module for the
  first time**: the first gets the double, the others can get the REAL module (a fake host
  became a real connection attempt). Make one call first, or import once in the code. Details:
  skill `walnut-testing`, "Stubbing a singleton".
- **The full suite has a pre-existing red baseline — never judge regressions from the aggregate
  count.** Run the touched file in isolation, then diff against a clean HEAD baseline (cp files
  aside → `git checkout HEAD -- <src>` → rerun → restore; `git stash` is banned). Identical
  failure names on HEAD = pre-existing, not yours. The known-failures list is in the skill.
- **Never launch a run with git env vars exported.** `GIT_DIR`, `GIT_WORK_TREE` and
  `GIT_INDEX_FILE` outrank the `cwd` that ~20 git suites pass to `execSync`, and execSync
  inherits `process.env`, so an inherited one aims every one of those tests at the launcher's
  repo. On 2026-09-20 a candidate-tree run did exactly that: `git init` rewrote the real repo's
  identity and `core.worktree`, and one `git add -A && git commit -m init` put the candidate
  snapshot on main (af34664d), deleting 35 paths a peer had just committed. Nothing was pushed;
  main needed a reset and the config a repair. `tests/setup/git-env-isolation.ts` (a setupFile,
  plus the same strip in `global-setup.ts`) now deletes those vars and warns when it had to,
  and the ratchet is `tests/setup/git-env-isolation.test.ts`. A tier config that declares its
  own `setupFiles` REPLACES the base list, so add the strip there too (the ratchet checks every
  config). Building an archive or candidate tree that needs a repo view? Give that tree its own
  real git metadata; never point the run at the real repo. The production half of the same class
  lives in `src/lib/git-env.ts` (`gitChildEnv()`), pinned by
  `tests/integrations/git-sync-env-redirect.test.ts`.
- **No test may reach the production Walnut.** The op clients fall back to
  `http://127.0.0.1:3456` (or an inherited `OPEN_WALNUT_API_URL`, which a Walnut session sets to
  the same), so an op called with no `apiBase` before the test's own server listens writes to the
  user's real board: `tests/mcp/ops-registry.test.ts` sent four `PATCH /api/v1/tasks/x` on every
  run from 2026-08-21 until 2026-09-29. `tests/setup/prod-server-guard.ts` (loaded by
  `runtime-dir-isolation.ts` and listed in every standalone config) now refuses any connect to
  :3456 on this machine or to a socket under `/tmp/open-walnut`, and fails the test that tried,
  even when the code swallowed the error. Point ops at `startServer({ port: 0 })` or a local
  stub. Child processes are not covered: give a spawned CLI an explicit `OPEN_WALNUT_API_URL`.
- **No test reaches a real Claude, neither the CLI nor the model API.** The daemon finds
  `claude` the way the user's terminal does (login-shell PATH, then `$SHELL -c "<rc>; exec
  claude"`), so a test whose server started a session on its own local daemon ran the user's
  real CLI on a dev machine and failed with "claude not found" in CI; `setCliCommand(MOCK_CLI)`
  never reached that spawn. Under vitest, `src/core/test-claude-guard.ts` now hands every daemon
  the test did not start itself the stand-in `tests/setup/claude-stand-in.ts` writes (a `claude`
  that runs `tests/providers/mock-claude.mjs`), and `resolveClaudeCliExecutable()` never finds the
  developer's real CLI, as in CI (a fake one a test put in a temp dir still resolves). A daemon the test owns (MockDaemon,
  `tests/helpers/daemon-twin.ts`) keeps `claude`. `prod-server-guard.ts` also refuses sockets to
  Anthropic, Bedrock, Vertex and OpenAI and fails the test: mock `sendMessage` or the client. The
  live tier opts out with `WALNUT_TEST_REAL_CLAUDE=1` (`vitest.live.config.ts`).
- **A test that reaches something real is a `*.live.test.ts` file, and only the live tier runs
  it.** Every mock tier drops `WALNUT_LIVE_*`, `LIVE` and `WALNUT_TEST_REAL_CLAUDE` from the
  worker env (`tests/setup/live-tier-only.ts`), so an opt-in a shell profile exports is inert
  there. 2026-10-02: `WALNUT_LIVE_HOST` sat in a profile, so the live daemon files ran inside
  every local e2e run; they replaced the dev box's production daemon with the test build and
  flapped its cloud bridge for an hour. Gate a new live test on its own `WALNUT_LIVE_<NAME>`
  variable, name the file `*.live.test.ts`, and run it with `--config vitest.live.config.ts`.
- **Browser tier is serialized machine-wide.** One Chromium per worker (~385 MB), `workers`
  capped at 4, one fixture server per worker (`PW_TEST_PORT` and the ports after it,
  `tests/e2e/browser/pw-fixture-servers.ts`, one Vite for all of them: `fixture-front.ts`), and an exclusive lease on each of those ports so a
  second `bun x playwright test` queues instead of colliding (`reuseExistingServer` would otherwise
  let two runs share a fixture server). `[pw-concurrency] … Queuing` = working as designed. Debris from a
  killed run: `scripts/pw-cleanup.sh status|clean`. Details in `docs/reference/testing-pipeline.md`.
- **The browser suite has a known-failures list** (`tests/setup/known-failures-browser.json`), judged
  on CI by the `Browser baseline` job: it fails only on a failure the list does not name.
  `bun scripts/browser-baseline.mjs check|record <reports>` (docs/reference/testing-pipeline.md).
- **Linux WebKit paints on the CPU** (`tests/e2e/browser/pw-webkit-paint.ts`, imported by every
  Playwright config, ratchet `tests/setup/webkit-paint.test.ts`): on Mesa's software GL its GL
  painting threads (`SkiaGPUWorker`) segfault and fail a random spec with "Target crashed" or
  "Target page, context or browser has been closed" (27 faults on the Linux test host on 2026-11-08).
  The same file keeps Mesa's shader cache per processor: a home moved to another CPU ran foreign code, and every
  WebKit page hung ("browser.newContext: Test ended").
- **Proof videos are `PW_VIDEO=1` runs** (`tests/e2e/browser/pw-video.ts`, loaded by every Playwright config, ratchet `tests/setup/proof-video.test.ts`): `video.mp4` lands beside each test's `video.webm`, at the page's own size (device pixels in WebKit, CSS pixels in Chromium, whose headless screencast sends no more), with a pointer dot; never give a spec its own video `size`.
- **Timeout-shaped browser failures are usually machine load, not product bugs.** Check
  `scripts/pw-cleanup.sh status` first — at load 486 (14 cores) every spec failed on
  `page.waitForLoadState`. Fixture cold boot: ~20 s idle, ~70 s at load 133.
- **A fixture server never compiles or runs a native macOS helper** (walnut-calendar, walnut-activity,
  walnut-extract, walnut-reader). `src/core/helper-build.ts` refuses whenever the data dir sits
  under a system temp root (and on any `--_ephemeral-child`), because tccd keys a bare executable's
  grant by PATH: a helper compiled into a throwaway `OPEN_WALNUT_HOME` is a program macOS has never
  seen, and its first calendar read puts the Calendars dialog on the developer's screen (2026-09-11:
  29 dialogs in one afternoon, one per mail fixture boot; 2026-09-26: an in-process `startServer`
  vitest test, which never carries the ephemeral flag). Calendar and Time surfaces answer
  `not-configured` / `reason: 'ephemeral'` in a fixture, the same shape Linux CI sees. The same gate
  keeps a test server from running the real Walnut.app for Calendar. `WALNUT_NATIVE_HELPERS=1` is the
  explicit opt back in.

## iOS long-session rendering tests (`ios-native/WalnutTests` + `scripts/ios-perf-check.sh`)

Guards the class of bug behind the 2026-08-07 `0x8BADF00D` watchdog kills (opening/streaming a
long session stalled the iOS main thread >5s → iOS killed the app). The unit/perf layer is a
native XCTest target hosted by the app (`@testable import Walnut` — real code, no replicas);
`scripts/ios-perf-check.sh` is a thin wrapper around it plus the simulator smoke.

- **L1 (default, ~3-4 min)** — `xcodebuild test -scheme Walnut -only-testing:WalnutTests` on the
  simulator named by `WALNUT_SIM_UDID` (or lent by `WALNUT_SIM_QUEUE_SCRIPT` on `SIM_LANE` b or c; the script refuses
  with neither, `scripts/lib/sim-device.sh`; also runs from Xcode Cmd-U). Suites in `ios-native/WalnutTests/`:
  - `LiveMarkdownWindowTests` — window invariants (head+tail is always a suffix of the text,
    even fence count in head, giant single fence never split, head stable within a tailQuantum).
  - `MessageRowHelperTests` — the REAL `MessageRow.imageSendParts` (both wire formats),
    `ChatMarkdownBody.isBlockMarkdown`/`containsImageRef`, `MarkdownParser.isImagePath`.
  - `SessionConversationStoreTests` — `clipProvisional` (4K clip + "…").
  - `MarkdownPerfTests` — rendering perf gates: classify/coldParse/warmParse (full 400-row page,
    catches parse-cache thrash)/inline/live-turn budgets, fixtures generated in Swift
    (`TranscriptFixtures.swift` — no python step). Budgets are EXPLICIT in-code assertions on the
    measured median, NOT XCTest baselines: baselines live inside the .xcodeproj, which xcodegen
    regenerates (and wipes) from `project.yml` on every `xcodegen generate`. The load-immune gate
    is a RATIO assertion — a windowed live tick must beat a full unwindowed 2MB re-parse ≥10x.
  - `WatchdogRegressionTests` + `ScrollPerfTests` — build-34 field-crash reproductions (giant
    live-region attach, delta flush on multi-MB liveText, scroll materialization bursts, cache
    thrash on oversized rows) driven through the real store via `ScriptedSSE`. Sim is M-series,
    ~3-5x faster than the A-series phones — budgets are watchdog-scaled to 1s accordingly.
    **FIXED 2026-08-07 — the XCTExpectFailure wrappers are REMOVED and all four breaching
    assertions are now permanent HARD GATES** (red repro was: attach 200MB 1413ms; giant-liveText
    tick 882ms; polluted round-trip scroll 916ms; oversized-row round trip 25,027ms). The fix:
    stores retain only a capped liveText tail (`LiveMarkdownWindow.boundedTail`, ~96K chars, 2x
    the render window), large SSE snapshots decode OFF the MainActor (events queued mid-decode
    replay in arrival order), `MarkdownParser.parse` clips oversized (>16K chars) legacy rows,
    and the streaming tail parses with `cache: .skip` so one-shot tick strings can't evict the
    visible page from the shared cache. A red run here means the 0x8BADF00D bug class is back —
    never loosen the budgets, and never re-wrap the assertions.
- **L2 (`--sim`, ~5 min)** — end-to-end freeze smoke: builds the app, points it at a mock
  `/api/v1` server (`scripts/ios-perf/mock-server.mjs` — generates its own synthetic long
  transcript, no fixture files) plus an aggressive live SSE stream, opens the session via
  Maestro, and FAILS if the app's own MainThreadWatchdog logs `main thread unresponsive` (the
  exact line the field crashes emitted). One simulator, serial — never parallelize sims.
- The old shell-compiled `PerfHarness.swift` + `gen-transcripts.py` are DELETED — the XCTest
  target replaced them (it tests the real symbols, so there is no replica to keep in sync).
- Run L1 whenever MarkdownParser / MessageRow / LiveMarkdownWindow / SessionConversationStore
  render paths change; run `--sim` before iOS releases.
