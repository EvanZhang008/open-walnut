# Testing pipeline

## Two layers: the repository's own, and a maintainer's setup on top

Anyone develops Walnut with the repository alone: `bun install`, then `bun run test` while
working (the tests the change touches, about a minute), `bun run test:land` before a pull request
(every test the change needs, a few minutes), and GitHub's CI runs every tier on the pull request.
No remote machine, private script or GitHub run is needed to develop or test. The heavier tiers
(slow, e2e, browser, iOS, release rehearsals) belong on GitHub's runners, not on a laptop.

A maintainer's own setup (a land queue, a deploy, a test gate before a push to main) only adds
steps on top of those commands, never another copy of them: the light run happens wherever the
work is, the heavier ones on GitHub, then the merge. Nothing here chooses which machine runs a
test; the brakes that protect any computer (the Playwright lease on :3457 and its load wait, the
local worker budget) are in the repository and apply everywhere.

Browser acceptance follows the same rule: browser checks run in Chromium, and a bug in the Mac
app's web pages that depends on the engine (scrolling, painting, layout, focus, input, media) is
accepted with Playwright's WebKit (`PW_WEBKIT=1 bun x playwright test <spec> --project webkit`) on a Linux dev
host or GitHub's runners, never as a test run on the Mac a person uses (WebKit runs there
overload the machine and hold up every other task in its :3457 queue). After the land, the Mac gets only
a short read-only look at live prod in the Mac app. Linux WebKit has no MediaRecorder, so the
voice and recording specs (`stt-*`, `voice-*`) and a layout that differs only in macOS fonts still
run in macOS WebKit, one at a time in the Mac's :3457 queue.

A proof video: never typed into the Mac's live UI (on the user's own install an automated browser's words are an agent's, framed, and a typed demo there writes to his real tasks: `docs/reference/production-server.md`); run the spec with `PW_VIDEO=1` (WebKit on a Linux dev host), or drive clouddev's isolated Walnut (`walnut-dev run --bg <name> bun run dev:ephemeral`); each test's `video.mp4` lands beside its `video.webm` in the run's output dir (`test-results/<test>/`, or `--output <dir>`), recorded at the page's own size (WebKit's 2x device pixels; Chromium's screencast sends CSS pixels) with a pointer dot, and `bun scripts/proof-video.mjs check <dir>` fails a clip under 1280 px or coarser than CRF 20 (`tests/e2e/browser/pw-video.ts`).

Layers chosen so the one you run most often is the one that costs least. Run `bun run test` (the same as `test:local`) on every change, `bun run test:land` before a pull request, and let GitHub Actions run everything on main and on pull requests; a land runs only the guards that read the change and are likely to turn red, beside its type checks (`scripts/land-shallow.mjs`), and the big tests run on main after it (2026-12-23): Actions is free for this repo (public repos get unlimited minutes on GitHub-hosted runners). Cross-machine features additionally need the L5 live journey before they count as done.

| Layer | Command | Scope | Time | When |
|---|---|---|---|---|
| **L0 local** | `bun run test` / `test:local` | the tests of your change: its own tests, the fast direct importers, every fast test naming a changed file, the cheapest scan tests | about a minute | every code change |
| **Land** | `bun run test:land` | every test the change needs, run to the end: its own tests (quick and slow tier), every quick test importing or naming a changed file, the scan tests up to 6 s, and the few slower scans listed in `LAND_LISTED_SCANS` (`scripts/test-layers.mjs`) whenever the change reaches what they read; no timer, no budget | a few minutes | before a pull request |
| **L1 quick** | `bun run test:quick` | the whole quick tier, ~3,200 files | ~10 min at 8 workers, much longer at 1 | when a change reaches far; the push gate runs it on GitHub |
| **L2 focus** | `bun run test:focus <path>` | whatever you name | 0.3 to 30 s | while working on one module |
| **L3 pre-commit** | `bun run test:pre-commit` | the tiers your diff can break | 1 to 6 min | when you want it |
| **Push gate** | `.husky/pre-push` (opt in: `git config walnut.pushGate true`) | CI's quick and frontend tiers, plus the browser specs the push touches, on GitHub's runners | ~25 min | every push to main |
| **Land** (trunk) | `walnut-cloud land` | the scans and the type check (`bun run lint`, the committed-bundle check) on the land on top of main, then main is written and pushed; no GitHub gate waits before it | a few minutes | every land, before main moves |
| **Deep test** | `walnut-cloud deep` (`push-gate.sh --run`, `WALNUT_PUSH_GATE_SINCE`) | the whole quick and frontend tiers and up to 45 browser specs, those the newest commits since the last deep-green one change or changed with before (`scripts/gate-specs.mjs`), on the newest main; production moves only to a commit it passed (`walnut.deployCeiling`); a red main is bisected to the land that broke it, which fixes it forward within an hour or is reverted | ~15 to 30 min | the newest main, at most every 15 min while main moves |
| **Land gate** (before trunk) | `walnut-cloud land` (`push-gate.sh --run`) | lands ready at about the same time are one batch, judged by ONE run of the whole tier on all of them together (a merge queue); a land alone gets the land layer of its change (its own tests, their direct importers, the scan tests), the frontend tier and the touched browser specs, the whole tier for a foundation change | ~10 to 45 min per batch | every batch of lands, before main moves, while trunk landing is off |
| **L4 CI** | GitHub Actions, automatic | everything + lint + build | free | main's head whenever the last run of main ended (`ci-start.yml`), and every PR |
| **L5 live** | `bun run test:live:cloud` / `test:live:daemon` | real cloud + real daemon, zero mocks | ~25 s / ~2 min | cross-machine feature sign-off; part of `test:full` |
| **Fleet** | `bun run test:fleet` | the Mac + Linux host containers over real SSH, with link faults | ~3 min for both files once the image is cached | a change to how the Mac reaches, deploys to or hands over to a host; opt-in, never in CI |

Every layer runs on bun (1.4.4 or newer), and none needs Node. The package scripts start vitest as `bun --bun vitest`, by its bare name, so bun also puts its own `node` shim first on PATH and every `node` a test starts is bun too. `npx vitest` starts vitest on Node, and the global setup refuses that run (`tests/setup/runtime-deps.ts`). On macOS it also refuses a run whose databases would not open on Walnut's own SQLite build, the `vendor/sqlite/darwin/libsqlite3.dylib` that `bun install` compiles with DQS=0 (`bun scripts/build-sqlite-dylib.mjs` builds it again): the Apple build bun:sqlite loads otherwise fails every test that deletes an open database. Linux bun's own SQLite reads a double-quoted name that is no column as a string, so `tests/lib/sqlite-double-quote-ratchet.test.ts` keeps double quotes out of SQL strings in src/. CI's build and test jobs remove the runner image's Node before they install (`scripts/ci-remove-node.sh`), so a step that still needs Node fails there instead of on a machine without one; `tests/scripts/ci-bun-only.test.ts` pins that. What stays on Node is what a user runs on Node. The Playwright runner (the fixture servers it starts run on bun). The plugin package check, which packs, installs and tests the plugin packages with npm the way an outside plugin author does. The npm channel tests (`npm install -g open-walnut`, npm's own file lists), which skip where there is no npm (`tests/helpers/npm-on-path.ts`). CI runs these in the blocking `node-side` job (`test:plugin-packages`, `test:npm-channel`; WALNUT_REQUIRE_NPM turns a skip there into a failure), and the Playwright runner in the browser shards. The session daemon has one source (`src/providers/daemon-standalone.ts`, on bun); the daemon's JS twin that ran on Node was removed on 2026-11-24, `test:source-twin-node` is empty and `test:source-twin-node-suites` runs only the entry check on a real Node (`tests/lib/entry-runtime.test.ts`), until the workflow is renamed. Inside a vitest run the first `node` on PATH is bun's shim, so a test that needs the real Node finds it with `scripts/outside-node.mjs`.

## L5 — live journeys (why mocked-green is not enough)

Born from the 2026-08-07 incident: every mock-level suite was green while the real phone couldn't send a single message to a session it had just created. Two bugs hid in seams no mock reproduces — the git-synced projection lags a cloud-relayed launch by 1–3 minutes (404 storm), and the CLI spawn is async so an immediate send hit the resume path and got 409. The live layer (`tests/e2e/cloud-mobile-journey.live.test.ts`) drives the phone's exact request sequence against the REAL cloud companion → daemon bridge → primary box → real `claude` CLI, and asserts on the model's actual reply text, not HTTP status codes. Its first-ever run caught the second bug.

Rules that keep it honest and cheap:

- **Zero secrets in the repo** — `scripts/run-live-cloud-tests.sh` derives the cloud URL + device token from the data repo's git remote and injects them via env (in-process derivation is impossible: under VITEST, `WALNUT_HOME` is force-pointed at a temp dir). No cloud companion configured → loud SKIPPED banner, exit 0, explicitly non-authoritative.
- **Assert the end effect** — the journey passes only when the CLI's reply contains the unique marker the test sent. Anything less lets "accepted but never delivered" slip through.
- **Feed catches back down the pyramid** — every bug the live layer finds must be pinned as a fast mocked regression too (the spawn race lives on as an integration case with a mock daemon that answers `exists=false` twice). Live is for discovery; the cheap tiers are for retention.

## Fleet: separate machines on one Mac (opt-in)

The in-process cluster (`tests/helpers/replica-cluster.ts`) runs every piece as a process on this machine: one filesystem, one clock, and a test transport where a real host has SSH. The fleet (`tests/fleet/`, see its README) keeps the Mac on this machine as an isolated server child (its own data, daemon and temp dirs, HOME and port) and puts each host in its own Linux container, which the Mac reaches the way it reaches a real host: OpenSSH with a key and config made for the run, the daemon deployed over that SSH (nothing is preinstalled), the ControlMaster, the tunnel and the bulk lane, all through a fault proxy on 127.0.0.1. The host's `claude` is a mock, so no model is called.

Faults are methods of the fleet: the lid (SIGSTOP and SIGCONT of the Mac processes the run started and pinned), `docker pause` of a host, a link cut silent, severed or dropped, a slow link, a cap on bytes per connection, and a clock offset on a host (libfaketime). Assertions read the stores themselves: the Mac's `tasks.sqlite` (read only) and its log, and the host's stream, journal and copy files through `docker exec`.

| File | What it proves | Time |
|---|---|---|
| `tests/fleet/mac-and-host.fleet.ts` | add a host, deploy over SSH, a session answers; notes and memory reach the host copy without the folder it does not keep; a write made while the lid is closed, and one made across a cut link, is journaled on the host and applied once | ~1 min |
| `tests/fleet/host-faults.fleet.ts` | a deploy through a link that cuts large transfers falls back to chunks; a host frozen mid-turn delivers its write and reply once; a host 10 minutes behind journals a write that the Mac applies once | ~2 min (70 s of it is the chunked deploy) |

When to run it: a change to how the Mac deploys to or reaches a host (`daemon-connection.ts`, `ssh-control-master.ts`, the deploy), to the offline host and its journal, or to what a host keeps. Not on every change, and never in CI: it needs Docker. Without Docker each file prints a SKIPPED line and the script exits 0, which proves nothing.

Cost: the first run pulls `node:22-bookworm-slim` and builds the host image (a minute or two); both are cached after that, until `bash scripts/run-fleet-tests.sh clean`. Each container is capped at 1 GB, 1.5 CPUs and 512 processes, and binds on 127.0.0.1 only. It holds a Walnut server, its daemons and one container per host, so run one fleet at a time, on a machine that is not already busy.

What it caught that the cluster could not (2026-10-23): the ControlMaster socket path limit was 100, but `ssh -M` binds `<ControlPath>.<16 random chars>` before renaming it into place, so on macOS (104 bytes) any path of 87 to 100 characters failed with `too long for Unix domain socket`, and that host ran without a master. The cluster has no SSH, so it could never see it.

## L0 and the land layer: the tests of one change

`scripts/test-layers.mjs` picks the tests a change can break, from the quick tier only (never the slow, quarantined, e2e or live files), and runs them (`run local|land`; `plan` lists them with the reason for each, `--base <ref>` is the diff base, `--changed-from <file>` reads the changed paths from a file, `--json <file>` writes the verdict). It reads the per-file times of `tests/setup/test-durations.json` (`bun scripts/test-layers.mjs measure [--maxWorkers=N]` runs the whole quick tier and rewrites it; a file's cost counts its worker start, environment, setup files and imports as well as its tests, through `scripts/lib/duration-reporter.mjs`, since vitest's JSON report times only the tests). A layer is the union of:

- the changed test files of the quick tier;
- the tests importing a changed file, and the tests naming a changed path (`scripts/test-changed-refs.mjs`). The land layer takes all of them, whatever they cost, and follows every import chain, except through a module 60 or more files import directly (`HUB_IMPORTERS`: through one, nearly every test reaches every file, and each push of main runs the whole tier anyway). The local layer takes only the direct importers under 1.5 s, at most 60, cheapest first, and leaves the rest to the land; it takes every test under 1.5 s that names a changed path, with no count cap (2026-12-10: namers shared the importers' cap, and a land was refused at its end by a source-reading test of a changed component);
- for a change to an op module (a file `src/ops/index.ts` loads for its `defineOp` calls), or to a helper of `src/ops` that at most 8 op modules import (`HELPER_MAX_MODULES`; the shared machinery, `registry.ts`, `executor.ts`, `answer.ts`, is left to the other rules), the tests that read its ops through the registry: those naming one of its ops in a string, and those reading every op (`listOps()`, `listOpEntries()`, `opNames()`), themselves or through a test helper or a script (`scripts/lib/op-registry-reach.mjs`). They reach the op module only through `src/ops/index`, two steps away (2026-11-25: three reds reached main from commits that changed only an op's text). Both layers take the quick-tier ones without the count cap (the local layer: under 1.5 s); the land layer also runs the slow-tier ones (`tests/mcp`) with the change's own slow-tier files, the local layer only those naming a changed op. Guard: `tests/scripts/op-registry-selection-guard.test.ts`;
- the change's own test files in the slow tier, run with `vitest.slow.config.ts`, one at a time;
- the scan tests: a test named `*ratchet*` or `*guard*`, or one that reads the source tree and starts no server, up to 0.5 s each local (the cheapest third, a cost counting the file's worker start and imports) and 6 s for a land. They are rule checks over the whole tree, so any change can break one, and in the land history of 2026-11-01..07 they caught most of the real problems;
- for a change to the test setup (a vitest config, `tests/setup/`, `package.json`, `bun.lock`), the setup's own tests.

A file that fails is run once more, alone: failing again fails the run, passing alone is reported as flaky and does not; a file that never reports counts as failed, and so does a vitest exit with an error no file explains (an unhandled rejection: the JSON report leaves those out). A deleted or renamed module still selects the tests that import it. Replayed on the refused lands of 2026-11-05..07, the land layer still selects a real failing test for 24 of 25 real refusals (the files of 4 more were deleted since).

## Quarantine

`tests/setup/quarantine.ts` lists test files that fail at random: on a clean main, or in the land checks of four or more unrelated tasks, and never for a real problem. A listed file leaves the quick tier (so local runs, land checks and the push gate) and runs in the slow tier, which CI runs on every push with retries, so it still runs while it is being fixed. Every entry names its date, reason and evidence; `bun scripts/test-layers.mjs report` names entries older than 21 days. Scan tests are never quarantined: a rule check that times out is made faster. `tests/setup/quick-tier.test.ts` keeps the partition whole.

Quarantine is a holding place, not an end: every quarantined file, and every test a rerun saved, is made deterministic at its cause (no fixed sleeps or timing asserts, no shared ports or state, fake timers, a wait on the real event) or deleted where another test covers the same behavior. A rerun that forgives a failure is written down, so a flaky test stays seen: `scripts/flaky-log.mjs` keeps one JSON line per forgiven test in `WALNUT_FLAKY_LOG` (default `~/.cache/walnut-flaky/flaky.jsonl`, on the machine that gates pushes). The baseline gate and the test layers record what they forgave, the push gate records the run's `Flaky test` annotations, and each fails once the same file was forgiven in two runs within 7 days (two of its tests forgiven in one run count once). A change to the file (its last commit is newer than the flakes), its removal, or `bun scripts/flaky-log.mjs clear <file> "<what fixed it>"` for a fix outside the test file ends the count; `list` prints the week's record. `tests/scripts/flaky-log.test.ts` pins the rules.

No test holds elapsed wall clock under a fixed number of milliseconds (`expect(Date.now() - t0).toBeLessThan(1000)`): it passes alone and fails on a busy machine, and a larger number only moves the load at which it fails. The test proves what the bound meant another way: the wrong path outlasts the test (what it would wait for never ends), the result names the path taken, or the work is compared with a pass timed on the same machine; a line on a fake clock says so with `// wall-clock-ok: <why>`. `tests/core/wall-clock-bound-ratchet.test.ts` fails on any (the detector is `tests/helpers/wall-clock-bound.ts`, the shared cures `tests/helpers/wall-clock-cures.ts`), and `bun scripts/test-under-load.mjs --runs 2 -- <test command>` runs a test with every CPU busy, to prove it holds.

A test's whole-run timeout (testTimeout, hookTimeout and every explicit `it(..., ms)`) stretches by the share of a CPU its worker gets: `tests/setup/load-timeout-scale.ts` times a 40 ms busy loop on the wall clock and on the thread's CPU clock (1 idle, 5 to 9 with every CPU busy, capped at 10), and the patched `@vitest/runner` (`patches/@vitest%2Frunner@3.2.4.patch`) multiplies each timeout by it. A deadline a test hands the code under test goes through `loadScaled(ms)` (`tests/helpers/load-timeout-scale.ts`) to stretch alike; `vi.waitFor`, `expect.poll`, `teardownTimeout`, the hooks of the setup files listed before it and Playwright keep their own timeouts. A timeout error names the stretched number.

Every import of a module a `vi.mock` factory replaces gets the mock, however many start at once: vitest 3.2.4 handed the REAL module to a second import that one source module started while the first waited on the factory (two overlapping dynamic `import()`s), so the patched `vitest` (`patches/vitest@3.2.4.patch`) caches and shares the factory's one run, and only a load from inside the factory itself reaches the real module. `tests/setup/concurrent-mock-import.test.ts` holds it, and fails when an upgraded vitest has no such patch.

A skipped test is the same kind of holding place. A skip with a condition (`skipIf`/`runIf`, Playwright's `test.skip(condition, 'reason')`, a platform or binary check) says where the test runs, so check that the condition can still be false somewhere: one that is always true is a test that runs nowhere. A skip, `todo` or `fixme` with no condition carries `// skip: YYYY-MM-DD <why>` on its line or the line just above, and an `.only` is never committed. `tests/setup/skip-reason-guard.test.ts` fails on one that does not, naming file and line; the fix is to make the test run, delete it when what it tests is gone or another test covers it, or add the dated reason.

A test file that nothing automated runs is the same: `tests/setup/test-file-coverage-guard.test.ts` fails on any test file (vitest, Playwright, the Mac app's Swift tests, `infra/`) that no vitest config CI runs, no Playwright config a workflow runs and no workflow step names, and on a spec whose environment gate nothing CI runs opens; wire it into a tier (`.github/workflows/nightly-extra-tests.yml` runs the ones with their own fixture, environment, Mac or real install) or delete it.

## L1 — the fast tier

`vitest.quick.config.ts` runs everything EXCEPT the files measured over 2 s (`tests/setup/slow-tests.ts`), the three heavy directories (`tests/e2e`, `tests/commands`, `tests/mcp`), and the four frontend-rooted ones under `tests/web/` whose deps live in `web/node_modules`. The slow files are slow because they start something real (a `claude` CLI, a local daemon, a git subprocess, an HTTP server), so they are exactly the wrong thing to run on every save.

The split is by **measured time**, not by a hand-drawn "unit vs integration" line. A new fast test is therefore included automatically; only a test that actually becomes slow needs a list entry. `bun run test:slow` runs exactly the complement: the slow list plus `tests/commands` and `tests/mcp` (`tests/e2e` has its own tier). `tests/setup/quick-tier.test.ts` asserts that every test file lands in exactly one tier, by the real configs' globs: quick, slow, e2e, live, or one of the four frontend configs. Until 2026-10-24 the slow config named only the file list, so the 18 files of `tests/commands` and `tests/mcp` ran in no CI job.

## L2 — focus one path

```bash
bun run test:focus tests/core/task-manager.test.ts   # one file
bun run test:focus tests/core                        # one directory
bun run test:focus tests/core -t 'reorder'           # one test by name, in the files named
```

With no path the run is refused (`scripts/test-focus.mjs`): the focus config collects every test file, so an empty list from a shell line would start them all. A name filter alone is refused for the same reason, since vitest loads every file to find the name. `WALNUT_FOCUS_ALL=1` runs every file on purpose. A `vitest run` typed by hand with no file is refused too, under every config built on `vitest.config.ts` (`tests/setup/whole-tier-guard.ts`): a tier meant whole goes through its package script, or `env WALNUT_WHOLE_TIER=1` right before `bun`.

## L3 — only the tiers your diff touches

`scripts/test-changed.mjs` maps changed paths to tiers, then runs them sequentially:

| Changed path | Tiers run |
|---|---|
| `src/providers/**`, `src/web/{server,ws}*` | quick + slow + e2e |
| `src/**`, `tests/**` | quick + slow |
| `tests/e2e/**` | e2e |
| `web/src/**` | all four frontend configs (plus Playwright, run separately) |
| `vitest.*.config.ts`, `tests/setup/**` | quick + slow |
| `package.json` / lockfile | quick + slow + frontend |
| `docs/**`, `site/**`, `ios-native/**`, `infra/**`, `.github/**`, assets | none |

`bun run test:changed` narrows every vitest tier it runs, slow and e2e included, and `bun run test:pre-commit` runs the affected tiers in full. Narrowing runs `vitest related` on the changed files plus every test-side file that names one of them by path (`scripts/test-changed-refs.mjs`), so vitest keeps a tier's tests whose import graph reaches either. The second half matters because many tests reach code without importing it: the twins suites start `src/providers/daemon-standalone.ts` as a child process, a ratchet reads a file as text, a test runs `scripts/dev-prod.sh`. For a change to the daemon alone, the import graph picks none of the 92 slow files, and the path scan adds the 21 that run it. Each tier prints how many files it selected before it runs (`scripts/vitest-selection-reporter.mjs`). A tier that selected none prints that nothing ran, and is never reported as passed. `bun scripts/test-changed.mjs --plan` prints what would run and runs nothing. An unrecognised path always falls back to running the quick tier rather than skipping.

Narrowing alone does not make `test:changed` short for most `src/` changes: nearly every module sits in the import component the server pulls in, so a change to `src/core/types.ts` or `src/web/server.ts` still reaches about 1,360 of the 2,315 quick files, 66 of the 92 slow-list files and 183 of the 192 e2e files (static estimate, 2026-10-24). What it saves is the tiers a change cannot reach at all, such as a test-only change, a script, or the daemon. The quick tier's own size is set by the measured split below.

## L4 — CI (free)

`.github/workflows/ci.yml`: a `build` gate (type-check + build), then two jobs of test tiers as **parallel matrices** — each leg gets its own runner, so wall-clock is the slowest single tier rather than the sum. Locally the tiers are forced sequential because they share one machine; on CI parallel is free.

Every vitest tier now blocks: `quick` (eight shards) and `frontend` (the `test` job), `slow` (`test-heavy`) and `e2e` (`test-e2e`, twelve shards, dealt by the time each file took: `tests/setup/file-seconds-e2e.json`, written again from a CI run's artifacts by `scripts/lib/timed-cut.mjs` when a leg nears its 40 minutes). Quick runs serial and took 25 minutes in one leg, the longest blocking job, so it runs as `--shard=1/8`..`8/8`. The browser suite is the one informational job, and it stays a **separate job**, not one matrix with `continue-on-error: ${{ matrix.blocking == false }}`. Job-level `continue-on-error` has murky interaction with `needs.<job>.result` — a tolerated failure can still surface as `success` downstream — and the single check branch protection depends on must not rest on ambiguous semantics.

All CI jobs force CPU-only QMD on Linux so test workers do not launch doomed Vulkan builds. The quick, slow and e2e jobs run with one worker because four workers oversubscribed the 4-core runner and produced changing, unrelated timeout failures across successive runs. The slow and e2e jobs also name a daemon directory of their own (`WALNUT_DAEMON_DIR`); the harness gives every worker a subdirectory of it (`tests/setup/runtime-dir-choice.ts`), because one shared directory let a test file's server adopt the daemon another file had started, with that file's home. The lightweight frontend tier remains parallel.

Branch protection should require the **`CI OK`** job, not individual matrix legs — leg names change whenever the matrix does, which silently orphans a required-check rule.

### Baseline gates

The quick tier currently has **one known failure on the committed tree**. A tier with a non-zero baseline cannot be a raw pass/fail gate: it would paint `main` permanently red, and an always-red check teaches everyone to ignore it.

So the quick and e2e tiers go through a **baseline gate** instead:

```bash
bun run test:baseline          # fails ONLY on failures absent from the baseline
bun run test:baseline:record   # re-snapshot (do this when you fix some)

# the e2e tier, as CI judges it
WALNUT_BASELINE_CONFIG=vitest.e2e.config.ts WALNUT_BASELINE_FILE=tests/setup/known-failures-e2e.json \
  WALNUT_BASELINE_MIN_FILES=120 bun scripts/test-baseline.mjs check --maxWorkers=1
```

`tests/setup/known-failures.json` (quick) and `tests/setup/known-failures-e2e.json` (e2e) are committed, so a PR that adds entries is visibly making things worse. Both gates run per shard on CI: each leg judges only the files it ran (a baseline entry from another shard is neither new nor "fixed" there), and uploads its own failures as the `known-failures-e2e-<shard>` artifact (`WALNUT_BASELINE_RUN_OUT`), so a new e2e baseline is the union of the twelve artifacts of one run, with no second run of the tier. A failure absent from the baseline gets one more chance before it fails a gate: its file runs again alone, and a test that passes there is named as a flaky-test warning (`::warning` on GitHub) and not counted, the land check's rule for a timing failure under load (2026-11-08: two pushes were refused on one-off timing failures that every later commit passed). `WALNUT_BASELINE_RERUN=0` turns that off. The slow tier has no baseline: it blocks on any failure.

Two properties make this gate trustworthy rather than decorative:

- **Collection failures count.** A file that dies at import time reports `status: "failed"` with an *empty* `assertionResults` array, so harvesting only assertion results made the most likely regression of a refactor — a broken import — produce zero new keys and pass. The gate now synthesizes a `<file failed to load or collect>` key for those.
- **A truncated run is never a pass.** Before the run the gate asks `vitest list` for the tier's files and cuts the run's `--shard` slice the way vitest does (sha1 of the root-relative path, `ceil(total / n)` per slice); every file of that slice must be in the report, and the ones that are not are named. `WALNUT_BASELINE_MIN_FILES` is a floor on the whole tier's listed files (default 1400; quick listed 1529 on 2026-10-02), for an include glob that broke. The fixed floor this replaced had gone stale (290 against 1529 files), so most of the tier could have vanished unnoticed. `tests/scripts/test-baseline-shard-cut.test.ts` checks the cut against the real vitest.

### The front end the browser specs meet

The browser specs run on a build of the tree's front end, which each fixture server serves as the product does: `playwright.config.ts` builds it once at load, after the run holds the machine's gate and before any fixture server starts, with the test hooks on (`WALNUT_TEST_HOOKS=1`, `web/src/utils/test-hooks.ts`), and keeps it under `node_modules/.cache/walnut-test-spa/<checkout>/` while nothing it read changed (`tests/e2e/browser/test-spa.ts`). The build users get carries none of the hooks: `scripts/check-publish.mjs` refuses a release whose front end names one (`scripts/test-hook-markers.mjs`). Until 2026-12-14 they ran on the Vite dev server, whose 3,052 module requests made one page load take 7 to 70 s on a loaded dev host, past a test's time or an Undo's 30 s window; the build loads in about 200 requests and under a second. A spec reaches the app's own modules from inside the page through `window.__walnutPageModules` (`web/src/test-hooks/page-modules.ts`), never by a `/src/` address, and `tests/scripts/browser-spa-guard.test.ts` fails on one that does. `PW_DEV_SPA=1` runs the suite on the dev server instead, for hot reload while writing a spec.

### The browser suite's baseline

The Playwright suite (`tests/e2e/browser/`, twenty-four CI legs) has its own list, `tests/setup/known-failures-browser.json`, keyed `spec file :: describe › title`. First recorded 2026-10-31 from two CI runs: 516 tests, the union of what failed in either. Each shard only reports; the `Browser baseline` job reads the `browser-report-<n>` artifacts and fails on a failure the list does not name, or on an error outside a test (a spec that does not load, a fixture server that does not start):

```bash
bun scripts/browser-baseline.mjs check <reports dir | report.json>...           # judge reports (what CI does)
bun scripts/browser-baseline.mjs record [--prune] <reports dir | report.json>... # update the list from them
bun run test:browser:baseline [playwright args]                                 # run the suite here, then judge
```

A test counts as failed only when it failed on every retry: flaky is a pass, and a skipped test is neutral. A shard that ran out of its 45-minute `--global-timeout` is its own kind of failure: the verdict names the shard and the spec files it never finished (tests never started or cut off), and the check stays red until another report, such as the rerun, ran them; a timeout hit only in the teardown is named and passes. `record` only adds: new failures go in, and a test gone from a spec file that ran goes out. A known failure that passes stays, because about 86 of them came and went between two CI runs of one day; after fixing one, prune it from a run that repeats the fixed specs: `bun scripts/browser-baseline.mjs record --prune --run --repeat-each=3 <specs>`. With eight shards, six ran out of time and about 760 tests never ran in two runs in a row. Before a new failure counts, the job runs it again alone on its own quiet runner (`browser-baseline.mjs recheck` prints the locations, one worker, one retry; a test of a serial spec file reruns with its whole file, because its tests build on the earlier ones and one run alone by its line fails on the missing setup), and the check reads that report beside the shards': one that passes alone is flaky, one that fails again stays new (2026-11-10: every main run had about 15 new failures out of ~4,400 tests, each failing both tries in a loaded shard, a different 15 each run). It reruns none when the suite did not run cleanly (an error outside a test; a shard's timeout is none). Over 40 locations it reruns 40, each shard's new failures taking turns so one broken shard cannot take every slot, and names the rest on stderr: they stay new (2026-11-17: 60 new failures were over the old all-or-nothing cap, so none ran again; run alone, 13 of them still failed). `Browser baseline` is not in `CI OK`, so a release never waits on it, but its red turns the run red. Fix the clusters at the root; a spec that tests a removed feature is deleted, with the reason in its commit.

### How the browser legs are split

Each browser leg (job `browser` in `ci.yml`) runs an explicit list of spec files from `scripts/browser-legs.mjs files <leg> <legs>`, never Playwright's `--shard`, which splits by test count in project order: the host fixture specs (project `chromium-host-fixture`, one at a time, about 187 tests and 70 minutes) are defined last and all fell in shard 16, which ran out of time on every run (2026-11-25, run 45707758565: 112 tests never finished there, and six other shards ran over too). The script takes every spec the main config runs, in the group `playwright.config.ts` gives it (the host fixture and the sign-in specs one at a time, `one-at-a-time-specs.ts`; the rest on four workers), weighs each by the seconds it took on CI (`tests/e2e/browser/ci-spec-times.json`), else by its `test(` calls times a default per group (27 s of a worker's time a test, 25 s a sign-in test, 22 s a host fixture test), and deals them heaviest first to the leg they lengthen least, a leg lasting as long as its longest one-at-a-time chain or its share of the parallel work, times 1.2 for the fixture's boot and the last worker's tail. The times and the factor come from run 45707758565 (927 of its 990 spec files measured), and 47 files it did not measure (newer, or never finished there) take the time their first tries took in run 45945821701: 968 of the 1,000 spec files are measured, the rest use the defaults. `plan <legs>` prints the split. How many legs is not written anywhere: job `browser-legs` runs `browser-legs.mjs legs` (the fewest legs whose longest planned leg fits the planner's 28 minutes, `LEG_BUDGET_SECONDS`) and `matrix` (the same count as `[1, ..., n]`) on every run, and job `browser` takes its matrix from that output, so a new spec adds a leg instead of running one over (2026-12-08: a fixed 26 planned the longest at 1,771 s on CI's own times; 28 fit). Past `MAX_LEGS` (32, a pull request's `max-parallel`, which runs every leg at once) the command fails with an `::error` line instead of planning a leg over budget: raise both together. The 28 minutes leave 60% of the 45 minute `--global-timeout` for a leg whose files run slower than recorded (2026-11-30, run 46327693909: leg 1, planned at 32 minutes when there were twenty legs, ran out of its 45 with 48 tests left). On main the legs run four at a time (CI_RUNNER_SHARE), so the browser suite takes about three hours of a run of main whatever the split: about 2,000 minutes of worker time, retries included. The `Browser baseline` job records the legs' times (`record`, before the rerun of new failures) as artifact `browser-spec-times`; copy it over `tests/e2e/browser/ci-spec-times.json` (or run `bun scripts/browser-legs.mjs record <reports>`) to refresh the split. The Node side job (in `CI OK`) lists the suite with Playwright and runs `browser-legs.mjs check <list> "$(browser-legs.mjs legs)"`, which fails (as does a plan past `MAX_LEGS`) when Playwright runs a spec the split does not deal or the reverse. `tests/scripts/browser-legs.test.ts` fails when a spec is in no leg or two, when a group differs from the config's, or when the planned count runs a leg past 28 minutes or past `MAX_LEGS`.

A known failure is retried like any other test. Its retries took 53 of the 2,013 worker minutes of run 45707758565 (126 of the 207 known failures it ran passed on the first try), about three minutes of a run of main at four legs at a time, and skipping them would need a twin of each Playwright project that `grep`s the known failures with no retries (a CLI `--retries` overrides every project's), and a twin of a one-at-a-time group would run beside it; not worth it for three minutes.

### The iOS app's tests

The `iOS app` workflow (`ios` in `ios-app.yml`, a unit leg and twelve UI shards on `macos-26`, on one build `ios-build` makes) runs the phone app's tests on a simulator. A pull request runs it inside CI (`ci.yml` calls it). On main it is a run of its own: `scripts/ci-start.mjs` starts one when main's head has none and none is going, never cancels it, and runs again a leg that got no Mac, so CI's next run never waits for its Macs (2026-12-23, CI run 51398210189: five iOS legs waiting for a Mac held the run open five hours after `CI OK` had judged it, and main got no new run meanwhile). In both, `unit` runs `xcodebuild test -only-testing:WalnutTests`, each `ui` shard runs its share of WalnutUITests through `ios-native/tests/ui/run-ui-tests.sh` at its offline pairing (a dead loopback port). One UI leg reached 38 of its tests in its 50 minute step (run 42735468568: about 61 minutes of tests after 12 of boot and build), and the third of three shards ran out of its 45 minute step (run 42831643140: up to 15 minutes of build and boot, then 30 of tests), so `ios-native/tests/ui/ci-shard.py` deals every UI class with tests that `IOS_CI_SKIP_UI` does not leave out to a shard, heaviest first by the seconds CI measured (`ios-native/tests/ui/ci-shard-times.tsv`, refreshed with `ci-shard.py record <job log>`; an untimed class counts 60 s a test), so a new class needs no list. On main the job holds two macOS runners at a time; a pull request asks for every leg at once. `tests/scripts/ci-ios.test.ts` fails when a class with tests is on no shard, when the matrix and the script disagree, or when the longest shard no longer fits its step. It reads no secret and signs nothing; a TestFlight build needs the signing certificate and the App Store Connect key, which are the owner's to add. It is not in `CI OK`. The `unit` leg was in it for a day (2026-10-31) and left after two failures, one of them with nothing readable without a login; it goes back after five green runs in a row now that each failed test is an annotation (`ios-native/tests/failed-tests.py`), which the public API serves with no login. The `ui` legs may fail without failing the run (`continue-on-error`). Two lists in the job's `env` leave work to the Mac: `IOS_CI_SKIP_UNIT` skips the perf gates whose wall-clock budgets a shared runner misses (run 41198110591: a 150 ms tick took 193 ms, a 762 ms parse 1586 ms), and `IOS_CI_SKIP_UI` skips the UI classes that need their own fixture server (`run-media-ui.sh`, `run-inbox-items-ui.sh`, the peer and stub servers, a voice model) and fail by design on the offline pairing, and the classes that drive the home screen (SpringBoard), whose animations stalled 60 s at a time on a runner (run 41225175176, VoiceQuickActionUITests). `tests/scripts/ci-ios.test.ts` pins that shape, and fails when a new timing class, a new fixture class or a new home screen class is in neither list nor marked as fine on a runner. Unit tests wait by the clock, never by a count of `Task.yield()`, and UI tests wait for a menu entry before they tap it; the same file fails on a new wait of either shape.

### How a run of main starts, and why none is ever cancelled

CI has no push trigger. `.github/workflows/ci-start.yml` asks `scripts/ci-start.mjs` whether to start a run of main, on every push to main, on a schedule (every 10 minutes, in case GitHub drops a push event) and by hand. Not when a run of main ends: it dispatches each run of main with the workflow's own token, and GitHub starts no `workflow_run` workflow for a run that token started (from 2026-11-30 to 12-02 nothing that listened for a run of main's end ran once). It walks main back from its head by first parent, asking each commit's own runs (`runs?head_sha=`), to the newest commit with a CI run of main, reads that run again by id, and starts one (`workflow_dispatch` of `ci.yml` on main, with the workflow's own token, which GitHub lets start a workflow for that event alone) only when that run is not queued or running and is not on main's head (a head whose every run was cancelled runs again). It never reads the branch or status lists: they come from the runs index, which answered six hours stale on 2026-10-05, and read stale they would show main idle and start a run on every push, none replacing another. The asks run one at a time (group `ci-start`), and an ask waits until main's head lists the run it started, and fails its job when GitHub has not listed it in three minutes, so two never start two. Before it starts anything it does what follows a run (`tests/scripts/ci-followers.test.ts`): it dispatches the leak audit of every finished run the workflow token started (CI and the iOS app's tests on main, the flake hunt, the release check and the release archives `release.yml` starts; once per run attempt, each found again by the run name its inputs give it, at most six an ask; a release run's audit scans the release assets too), a flake hunt after a green run of main, a release check after each run of main (`release.yml` with input `check`: it asks as the schedule does, with the same gaps, soak and hold) and once more for the newest green run whose commit npm's last nightly is not, once no Release run goes (its first check may have stood down for an older Release run still building a nightly), and, once the newest run of main has ended, runs again one leg GitHub never gave a machine (`scripts/ci-runner-retry.mjs`: a leg that ran is never run again; when a leg that ran is red and main has a newer head, none is, and that head gets its run at once), then waits until GitHub reads the run as going, so no new run starts beside it. So runs of main follow one another with no gap and no overlap: each judges the commit it started on, main's head then, and covers every commit since the run before it; a commit in between has no run of its own, and the nightly takes the newest commit a run passed (`scripts/ci-gate.mjs last-green`, which looks 150 commits back, which reads a commit's runs of main, `workflow_dispatch` and the older `push`, never a pull request's). Each run of main has a concurrency group of its own (its run id), so nothing replaces or cancels it. A pull request keeps its own trigger and its group per ref, and a newer push to it cancels its run in progress (`cancel-in-progress`).

Until 2026-11-26 CI ran on every push to main in one group per ref. A run on main was never cancelled in progress (on 2026-10-31, with cancelling, 40 of 40 runs on main had been cancelled and no commit could be released), but GitHub keeps one pending run per group and a new one replaces it: main took a push about every 10 minutes and a run took one to three hours, so 24 of main's last 25 runs were cancelled before any job started, and only the one running finished. `tests/scripts/ci-start.test.ts` fails when ci.yml gets a push trigger back, when a run of main shares a group, or when a workflow that follows a run of main filters on the push event.

To watch after this goes live (2026-11-26), since no test here can show them:

- Checked 2026-12-02: a run of main the workflow token dispatched sends no `workflow_run` event at all (Release, CI runner retry, Flake hunt, CI start and the leak audit's run-logs job had no run from one since 2026-11-30). Schedules do not make up for it: GitHub ran 4 of ci-start's and 3 of Release's scheduled runs in those two days. So `scripts/ci-start.mjs` dispatches them all as above (a failed dispatch fails its job after it has decided about the next run), and `tests/scripts/ci-followers.test.ts` fails when a workflow listens for the end of a run the token starts and ci-start.mjs does not dispatch it, or when a run the token starts gets no audit.
- The leak audit's run-logs job (`leak-audit.yml`) starts from `workflow_run` for runs a person's event started, and from ci-start's dispatch (input `run_id`) for runs the workflow token started; a dispatch with `run_id` runs that scan alone, never the daily ones. The binary matrix runs inside CI's own run (ci.yml calls it, `CI OK` needs it), so the commit CI passed always has its own matrix verdict, and a commit CI never ran takes no runner for it (until 2026-11-24 it ran on every push: 100 runs in a day for the 5 commits CI ran). `CI OK` used to run under `if: always()` and judge the cancelled legs, so every quick re-push left a red run behind: 6 of the 9 red runs on main between 2026-10-02 and 10-04. It now runs under `if: ${{ !cancelled() }}`: a run that ends cancelled has no verdict, and `scripts/ci-gate.mjs` reads it as `cancelled`, never `red`. A job that hits its timeout does not cancel the run, so `CI OK` still runs and fails on it.

### Flake hunt

`.github/workflows/flake-hunt.yml` runs after every green CI push on main and reruns the blocking legs (quick 1/8..8/8, e2e 1/12..12/12, slow) on that same commit, with CI's own arguments, workers, retries and baselines. A failure there is a flake by definition: the code passed minutes ago. Flakes are what turned innocent pushes red on 2026-10-02 (an inode the filesystem reused within one millisecond) and 10-03 (a log flush racing a directory removal); the hunt finds them on a commit that is already green, before they cost a push.

The hunt never paints a commit red or mails anyone: its legs stay green (`continue-on-error`), and `scripts/flake-report.mjs` turns what a leg found into warning annotations titled `Flaky test (<leg>)` (or `Flake hunt (<leg>)` when the leg failed with nothing to name: no report, a missing file, a setup step). The release watch reads those annotations and wakes the session that owns the pipeline. `tests/scripts/flake-hunt.test.ts` pins the legs to CI's.

### The test gate before a push to main

Every team pushed to main without CI's checks, so one team's red test turned every later run red and mailed "Run failed" each hour for a day (2026-11-04: most of those failures were new ratchets and guards that CI's quick tier catches). `scripts/push-gate.sh`, run by `.husky/pre-push` after the type check and the leak scan, runs the blocking checks on the commit being pushed before main moves: the quick tier (`scripts/test-baseline.mjs check`, judged against `tests/setup/known-failures.json` as CI judges it), the frontend tier (`test:frontend:ci`), and the browser specs the push touches (a changed spec, or a spec importing a changed browser helper) through `scripts/browser-baseline.mjs check --run` with CI's one retry. A push that fails is refused, and the gate prints the failing tests and every commit the push carries, so the committer knows whose test it is.

It runs on GitHub's own runners: the hook pushes the commit to `refs/gate/<sha>-<push time>` of the same remote, a ref GitHub shows nowhere (a `gate/<sha>` branch put a "Compare & pull request" banner on the repository's page for each run), and dispatches `.github/workflows/push-gate.yml` on main for that commit, which runs ci.yml's quick and frontend legs on it command for command (`tests/scripts/push-gate-workflow.test.ts` pins that) plus the touched browser specs, and writes commit statuses, one per tier and `walnut/push-gate` for the whole. The hook waits for that one (75 minutes at most, `WALNUT_PUSH_GATE_TIMEOUT`), deletes the ref (also when a signal stops it), and pushes main only on success. A commit that changes the gate workflow, or a main whose workflow takes no dispatch yet, runs on a `gate/<sha>` branch instead, so it runs its own copy. `scripts/push-gate-sweep.sh` removes a gate ref whose run ended over an hour ago (a hook that was killed cannot delete its own); the hook starts it in the background and `.github/workflows/push-gate-sweep.yml` runs it every hour. A pass is kept on this machine by the files it judged (`~/.cache/walnut-push-gate/<tree>`, 14 days), so the same files pushed as another commit pass at once. `walnut-cloud push` runs the gate before it takes its push lock (`push-gate.sh --run <url> <commit>`), so no push waits behind another's tests: since the Mac's main and GitHub's carry the same files under other commits, `--run` sends the commit's files as one new commit on GitHub's main, never the Mac's own history, and the push's hook then finds the verdict for those files. A failing test never fails the gate's run (the test steps may fail; the verdict is a status), so the gate mails nobody. Run on a shared dev host instead, the same tiers took 41 minutes and reported 15 failures, all but one from that host's load and toolchain, which is why the gate uses CI's runners.

It judges only a push to `refs/heads/main`, and it is off unless asked for, so an outside contributor's push is unchanged (GitHub's CI judges a pull request). Turn it on where main is pushed (it needs `gh` signed in there):

```bash
git config --global walnut.pushGate true
```

A land is gated on less than a push, because running the gate on eleven machines is too much for a single commit. `walnut-cloud land` runs `push-gate.sh --run` with `WALNUT_PUSH_GATE_MODE=land` and the main it lands on: the gate commit carries a `Walnut-Gate: land` line and sits on a commit holding that main's files, so the land is HEAD^..HEAD on the runner. The workflow's plan job (`scripts/push-gate-plan.mjs`) then runs only the land layer of `scripts/test-layers.mjs` for it, dealt by measured time into jobs of about 400 s measured (`--part i/n`; a usual land is two), the frontend tier inside the first job, and the touched browser specs, and writes `walnut/gate-plan` ("<n> tiers, land: ..."), whose count the hook and the verdict wait for. It runs the whole tier instead when the land touches a foundation (the test setup and configs, lockfiles and manifests, the TypeScript configs, the scripts that pick and run tests, the gate itself), a module 150 or more files import directly (`src/constants.ts`, `src/core/types.ts`, the logger, the server), or tests costing over half the tier. A land's pass is kept apart (`~/.cache/walnut-push-gate/land/<tree>.<base tree>`) and never lets a push through: every push of main still runs the whole tier on what the lands since the last push carry, and a red push is traced to the land that broke it: walnut-cloud runs the push's failing tests alone (a files gate, `WALNUT_PUSH_GATE_MODE=files`, one job of `Walnut-Gate-Test:` lines) on GitHub main's files and then on the commits the push carries, halving the range, and tells the task that landed the first commit where they fail. `tests/scripts/push-gate-plan.test.ts` pins the plan.

Lands go straight to main (trunk landing), so a land never waits for GitHub's runners. A land runs the scans and the type check on top of main, writes main and pushes it; the push's hook keeps its type check, bundle check and scanner and skips its test gate. The deep test (`walnut-cloud deep`, started by the land queue's runner) runs the whole gate on the newest main, since the last deep-green commit (`WALNUT_PUSH_GATE_SINCE`: the gate commit sits on that commit's files, `Walnut-Gate: since`, and names the browser specs to run in its message, the newest commits' first, as many as one job has time for). Green: the commit becomes `refs/walnut/deep-green`, which `git config walnut.deployCeiling` names, so the deploy queue (`scripts/lib/deploy-queue.sh`) deploys that commit and never one past it, whoever asks: `deploy-committed.sh` answers a newer commit at once with "not deployed yet" (exit 4), forced or queued, and a ceiling that names no commit holds every deploy (`WALNUT_DEPLOY_PAST_CEILING=1` deploys past it). `walnut-cloud live <commit>` says whether production holds a commit yet. Red: its failing tests run again (a pass is a flake; a test no files gate can run again, such as an iOS build, still counts as failing), then on the last green commit (failing there too, no land made them), then a binary search over the lands since green names the first land they fail on; that task is told and fixes it forward. An hour later, if those tests still fail on the main of then and the task has not landed again meanwhile, its commits are reverted on main through a land of its own. A blame any step of which could not be run, of commits no land recorded, or of reverts is told and never reverted by itself. The nightly release already publishes only CI-green main commits (`scripts/ci-gate.mjs`). With trunk landing off (no `~/.cache/walnut-cloud/trunk`), lands go through the gate before main as below.

Lands are batched, the way a merge queue batches pull requests (judged one at a time, changes queue up faster than GitHub's runners can land them). Each task runs its own quick tests (`bun run test`) before it queues. The first land that is ready opens a batch; the lands that get ready while it is open join it, up to 8, for at most 10 minutes, and it closes once no other land is still getting ready for 90 seconds (at once for a land moved to the front of the queue). Its lead replays every member's commits onto main and runs the whole gate once on that tree. Green: main is written once with all of them, deployed once and pushed once, and the push finds the pass kept for that tree, so it runs nothing more. Red: the failing tests run again on the batch and alone on each member's own commits, all at once in one small job each: a test that passes on the batch run again was flaky, a member whose own commits fail it is sent back with those tests, and the rest are judged again on the failing tests and the tests of the files the sent-back member changed, then land. A batch that cannot be judged cleanly (GitHub's own trouble, a list of failures that is not whole, two lands that fail only together, a member whose commits conflict with an earlier member's) sends those lands on by themselves, each with its own gate as above, so no land is refused for another land's fault.

`git config walnut.testRunner '<prefix>'` runs the tiers through a command prefix on a test host instead (the push must then come from a clean checkout of the commit, since the runner tests that checkout; it exits 255 when it could not run them). A gate that cannot judge (no answer in time, an unreachable runner) refuses the push, because an unchecked push is what the gate stops. `WALNUT_PUSH_GATE=0` skips it for one push (say why in the task), `WALNUT_PUSH_GATE=1` turns it on for one push. Browser specs a side config owns (`tests/e2e/browser/side-config-specs.ts`), a change to the shared fixture or a config, a helper no spec imports directly, and a helper so shared that it maps to more than 30 specs are left to CI's browser shards, and the gate prints which. A flaky test is fixed at its cause, never retried past: the gate's one browser retry is CI's own. `tests/scripts/push-gate.test.ts` pins the gate's behavior with a stub `gh`, a local remote and a stub runner.

## How you learn CI failed, and how it gets fixed

GitHub emails the pusher on a failed run and shows a red X on the commit; the mobile app pushes a notification. To bring a failure down to where an AI can act on it:

```bash
scripts/ci-status.sh            # last 10 runs, one line each
scripts/ci-status.sh watch      # block until the in-flight run finishes
scripts/ci-status.sh fail       # failing steps of the latest failed run
scripts/ci-status.sh brief      # paste-ready digest: commit, failed jobs, error lines only
```

`brief` distils a ~10 000-line raw log down to the handful of real diagnostic lines, then tells you to hand it to a local session. **This keeps fixing free**: no API key, no paid AI action inside CI. The runners do the detecting; a local Claude Code session does the fixing.

### GitHub's hourly limit

GitHub gives an account 5,000 API calls an hour, shared by every script and session signed in as it, and
refuses all of them once they are spent: a push of main too, whose Leak gate check cannot run then.

- A script that waits asks for one list that serves every waiter, not for each run: `gh run view --json jobs`
  is 3 calls, so 24 runs read every 30 seconds are over 8,000 an hour (`ios-native/tests/fleet/github-run.sh`).
- What is left is in the headers of a real answer: `gh api -i repos/<owner>/<repo>`, `X-Ratelimit-Remaining`
  and `X-Ratelimit-Reset`. `gh api rate_limit` counted a tenth of the calls on 2026-12-30 and named another
  reset time, so it never decides whether to go on.
- `gh auth status` asks GitHub, and says "the token in keyring is invalid" while the account is over the limit.
  Whether gh is signed in is `gh auth token`, which asks nobody. Never sign in again on the first one's word.

## Machine safety

The suite is capped at **1 worker process locally** (`tests/setup/worker-budget.ts`), tiers run sequentially (`scripts/test-parallel.mjs`), and a machine-wide gate admits one run group at a time (`tests/setup/test-gate.ts`). These caps exist because uncapped fan-out hard-crashed this Mac twice in July 2026. CI configs default to 4 workers, but quick, slow, and e2e explicitly override that to one; only the lightweight frontend tier keeps the parallel default.

Do not raise the local budget to "speed things up" — run L1, or L2 on the file you're editing.

## Full-suite anatomy (measured)

| Tier | Files | Time | Notes |
|---|---|---|---|
| quick | ~1,500 | ~25 min @1w on CI, as three legs | the every-change layer |
| slow | 26 | 311 s | real daemons/CLIs/servers |
| focus | any | — | `vitest.focus.config.ts` — runs whatever you name, incl. slow/e2e files |
| unit | 224 | — | `tests/{core,providers,agent,utils,logging,hooks,unit}` |
| integration | 112 | — | `tests/{web,integrations,commands,session-server}` |
| frontend | 11 | 10 s | 158 tests, baseline **zero** → blocks CI |
| e2e | 103 | ~120 s | own tier, own config |

`bun run test:ci` (`scripts/test-parallel.mjs`) runs exactly the set CI runs, one tier after another: quick, slow, e2e, then the four frontend configs through `scripts/test-frontend.mjs`. Until 2026-10-24 it ran unit + integration + e2e + three frontend configs instead, which missed 201 files that CI runs (`tests/scripts`, `tests/lib`, `tests/replica`, `tests/setup`, `tests/integration` and others) and the notes-roundtrip config. Every unit and integration file is in quick or slow, so nothing dropped out. `bun run test:unit` and `test:integration` still run those two configs on their own.

Before 2026-07-25 the unit and integration tiers each collected ~336 files — the whole suite — because `mergeConfig` **concatenates** `include` arrays instead of replacing them, so each tier's narrowing list was appended to the base's `tests/**`. `npm test` therefore ran nearly every test twice (349 s + 397 s). Both configs now assign `include`/`exclude` after the merge; `tests/setup/quick-tier.test.ts` guards against the regression.

## Playwright runs are machine-wide serialized (don't fight the gate)


_Moved from the root `AGENTS.md` on 2026-11-11; the root file keeps a one-line summary of each rule._

Every browser worker is a whole Chromium (~385 MB measured). With several agent
sessions each running `bun x playwright test`, this used to sum to dozens of browsers
and wedge the Mac (2026-07-25: load avg **225** on 14 cores, 1210 processes): which
then surfaced as "Walnut is slow" and as runs dying with `Timed out waiting 30000ms
from config.webServer`. Concurrent runs were never safe anyway: specs hardcode
`localhost:3457`, and `reuseExistingServer` makes run #2 attach to run #1's fixture
server, so they share one dataset and the first to finish kills the other's server.

The Playwright runner is the one tool here that still runs on Node (`bun x playwright test`
starts it; CI installs Node for it). The fixture servers it tests run on bun like everything else.

`playwright.config.ts` now engages a gate at config-load time (`tests/e2e/browser/pw-gate.ts`):

- **Exclusive lease on :3457**: a second run *queues* instead of interleaving. Seeing
  `[pw-concurrency] another Playwright run holds :3457 … Queuing` is correct behavior,
  not a hang. It self-heals (dead holder / 45-min TTL), and it never runs beside a live
  holder: after `PW_LEASE_WAIT_MIN` (120) it stops with an error and nothing runs.
- **`workers` capped at 4** (was `undefined` = half the cores = 7). Override with `PW_WORKERS`.
- **Orphan sweep**: reaps a fixture server left by a SIGKILLed run before
  `reuseExistingServer` can silently attach to it.
- **Overload wait**: if something else already saturates the box (concurrent vitest,
  Xcode, simulators), it waits rather than piling on, up to 10 minutes, then stops with an
  error and nothing runs. `PW_IGNORE_LOAD=1` skips it.
- **Machine hold**: a machine with `~/.config/walnut/hold` starts no test run, and one with
  `~/.config/walnut/night-quiet` none from 22:00 to 08:00 by its own clock (`src/lib/machine-hold.ts`;
  2026-11-09: review scripts took the lease and started fixture servers on a held Mac at night).
  Every entry point reads it: every vitest config (`maxWorkers()`, the global setup), every
  Playwright config and hand-written script (`engageGate`, `perRunWorkers()`, `acquireSync`), the
  ephemeral test server, and every Playwright browser a Walnut session launches (the silencer
  preload). The file is the only switch. Ratchet: `tests/setup/machine-hold.test.ts`.

```bash
scripts/pw-cleanup.sh status   # browsers / fixture server / isolated daemons / leases
scripts/pw-cleanup.sh clean    # reap orphans + stale leases (skips live runs, never :3456)
```

**Each worker slot has its own fixture server** (`tests/e2e/browser/pw-fixture-servers.ts`): a run of N workers
starts N fixture servers, on `PW_TEST_PORT` and the ports after it, and each worker's specs talk only to their slot's.
With one server for every worker, a spec changed what another worker's spec was reading (a task list, a Needs you
count, a flag, ui prefs): about 50 tests failed both tries in each full CI run and passed alone, a different 50 each
run (2026-12-11). The slots share one Vite (`tests/e2e/browser/fixture-front.ts`): it listens on every slot's port,
sends that port's `/api` and `/ws` to the slot's backend (a `test-server.ts` on the ports after the slots', no Vite of
its own) and serves the one compiled SPA for the rest, so the run compiles the SPA once (14 to 23 s of a 4 core runner)
instead of once per slot. A spec reaches the server through `PW_TEST_PORT` or `baseURL`, never a port number of its
own (`tests/scripts/fixture-port-guard.test.ts`). `--workers=1` (the baseline's recheck) or `PW_FIXTURE_SERVERS=1`
starts one server with its own Vite, as before. The holds, leases and locks below still order the specs of one slot.

**Experiment switches on the shared fixture server are held, not set** (`tests/e2e/browser/server-flags.ts`
`holdServerFlags`): a spec that wants a switch another running spec holds the other way waits for that hold to end
(it says `[server-holds] waiting since ...` once), then takes all of its switches at once or none, in order of
arrival. It gives up with "held at ... by another spec" only after the longest CI time of a spec file that holds
switches (`ci-spec-times.json`), ten minutes at most and never over a quarter of the run's global timeout, and
lengthens the calling hook's own time by as much. A holder whose process is gone never blocks. Only a file's first
hold waits: a worker that already holds switches fails at once on a conflict, as every conflict did before (two such
workers could wait for each other), so a file takes all of its switches in one call.

**When a Playwright run fails on timeouts, check the load first** (`scripts/pw-cleanup.sh
status`). At load 486 every spec failed on `page.waitForLoadState`: those are starvation
artifacts, not product bugs. Fixture cold boot is ~20 s idle but ~70 s at load 133, so
`webServer.timeout` is 120 s.

**Run a TypeScript script with `bun <file>`.** Bun runs TypeScript itself, so no test path
needs tsx any more (a bare `npx tsx --version` once measured **88 s** on this machine, which
alone exceeded the old 30 s webServer budget).
