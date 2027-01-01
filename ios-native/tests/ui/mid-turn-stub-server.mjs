#!/usr/bin/env node
// Throwaway /api/v1 stub that can hold a chat turn open for as long as a test
// needs, so the MID-TURN composer state is deterministic.
//
// WHY THIS EXISTS. The behaviour under test is "what the composer does WHILE the
// agent is talking": the send button must stay a send, the tap must be banked as
// a queued bubble, and the banked message must go out exactly once after the turn
// settles. A real model turn cannot be used to stage that. It ends when it feels
// like it (so the mid-turn window is a race), its text is different every run,
// and it would need a production Walnut on :3456, which
// this test layer is forbidden to write to. So the turn is staged instead: the
// stub accepts the POST, answers 202 like the real route, opens the conversation
// stream, emits a few frames, and then simply STOPS emitting until the test says
// `POST /__stub/finish-turn`. The window is as long as the test needs and the
// screen is in a known state for every assertion.
//
// WHAT IT IS NOT. Not a second implementation of Walnut. Every response here is
// the smallest body the iOS client will accept, with field names copied from
// `src/web/routes/api-v1.ts` and `docs/reference/api-v1.md` — nothing is
// invented, because a stub that answers a shape the real server never sends
// makes the test lie in the client's favour.
//
// THE SHAPE THE REAL SERVER USES, and the two places it is easy to get backwards:
//  1. `POST /api/v1/conversations/:id/messages` is NOT the stream. It answers
//     `202 {"turnId":…}` as ordinary JSON, and the turn's frames arrive on the
//     SEPARATE `GET /api/v1/conversations/:id/stream` SSE channel.
//  2. That stream is opened by the client BEFORE the POST (ChatStore connects it
//     the moment `createConversation` names the conversation), but "before" is a
//     race, not a guarantee. So frames go into a per-conversation ring first and
//     are replayed to whoever attaches, which is what the real route does too.
//
// HOLDING A TURN IS NOT ENOUGH: the client has a watchdog that refetches history
// after 30s of stream silence and settles the turn if that history looks
// finished. Two things keep a held turn honestly in flight for minutes:
// a `thinking` frame every few seconds (the agent IS reasoning), and the
// in-flight turn's assistant row carrying `inFlight: true` on
// `GET /conversations/:id/messages`, which is the field the client trusts first.
//
// SAFETY. Binds 127.0.0.1 only, on port 0 (the kernel picks), and prints the
// chosen port on stdout so two runs can never collide and neither can ever be
// :3456 (production) or :3457 (the Playwright fixture). It refuses to start if
// a port is forced to either of those.
//
// USAGE
//   node mid-turn-stub-server.mjs                 # serve
//   node mid-turn-stub-server.mjs --probe         # log every request, answer 404
//                                                 # (this is how the endpoint
//                                                 #  surface below was found)
// WHAT THE PROBE FOUND, since the endpoint list below is measured and not
// guessed. Pointed at `--probe` (404 to everything) the app still reached the
// Chat tab and asked for exactly these, in this order: `POST /client-logs`,
// `GET /chat/engine`, `GET /events`, `GET /human-inbox`, `GET /status` (x2),
// `POST /devices/self`, `GET /tasks`, `GET /tasks/groups`, `GET /focus/tiers`,
// `GET /sessions`, `GET /focus/tasks`, `GET /agents`, `GET /conversations`,
// `GET /notes`, `GET /favorites`. Two things that list settles:
//  - NO conversation is opened on launch (`ChatStore.initialize` selects `nil`;
//    a new chat is the resting state), so the conversation this test drives is
//    created by its FIRST send. Nothing has to be seeded.
//  - A 404 does not take the app offline. Only a TRANSPORT failure counts
//    toward `ConnectionStore`'s two-strike gate, and `disabled: !online` is what
//    greys the send button — so the endpoints below are served for a clean
//    screen and an honest wire log, not to keep the composer alive.
//
// ENV
//   WALNUT_STUB_RECORD   JSON file every request is appended to, in order.
//                        Default /tmp/midturn-queue/stub-requests.json
//   WALNUT_STUB_SHOTS    directory screenshots POSTed by the test are written to.
//                        Default /tmp/midturn-queue
//   WALNUT_STUB_SHOT_SUFFIX  appended to every screenshot name. This is how one
//                        run can be repeated under a different simulator text
//                        size without the second pass overwriting the first.
//   WALNUT_STUB_PORT     force a port (refused for 3456/3457)
//
// CONTROL PLANE (same server, so the test needs only one base URL)
//   POST /__stub/reset        → new generation: close held streams, forget the
//                               conversations and the record. A previous test's
//                               banked message is pruned by the client itself,
//                               because its conversation is no longer listed.
//   POST /__stub/finish-turn  → the held turn emits `message-end` and settles.
//   GET  /__stub/state        → generation, whether a turn is held, the message
//                               POSTs seen this generation (`join: true` for a
//                               send into the running turn), the history.
//   GET  /__stub/requests     → every recorded request this generation, in order.
//   POST /__stub/screenshot?name=X  → body is PNG bytes; written to
//                               <shots>/X<suffix>.png. The XCUITest runner is a
//                               sandboxed process on the simulator, so the one
//                               reliable way to land a PNG at a path a human can
//                               open is to hand it to this host process.
//   POST /__stub/engine?mode=X → what `GET /api/v1/chat/engine` answers from now
//                               on (ModelPillHealUITests). Reset puts it back to
//                               `default`, the answer the mid-turn tests rely on.
//                                 default      lane, no session, switchable:false
//                                 unreachable  503 primary_unreachable {retry:true}
//                                              (a replica whose bridge to the Mac
//                                              is down, as api-v1 answers it)
//                                 degraded     an OLD replica's own config: one
//                                              in-process model, no catalog
//                                              (`&model=<id>` picks which model;
//                                              default global.anthropic.claude-opus-5)
//                                 lane         the Mac's lane session, whose
//                                              /sessions/:id/model-options is the
//                                              full ten-row catalog below
//                               The lane session's model and effort WRITES
//                               (POST /sessions/:id/model, /effort) are answered
//                               and recorded (with the value), so a test can prove
//                               whether a tap wrote anything, and what.
//   GET  /api/v1/sessions/sess-stub-lane and …/cost → the model sheet's facts
//                               (ModelSheetFoldsUITests): the record with the last
//                               turn's speed (137 tokens in 573 ms, 239 tok/s) and a
//                               context 93% full, and a $102.31 cost with no budget.
//                               Only when no flag above answers that session first.
//   POST /__stub/model-sheet?cost=ok|missing → `missing` answers the cost route 404,
//                               as a server older than it does. Reset puts back `ok`.
//   POST /__stub/write-delay?ms=N → those writes answer after N ms (a pick in
//                               flight a test can see). Reset puts it back to 0.
//   POST /__stub/lane?model=X&effort=Y → the lane session's CURRENT model and
//                               effort as the Mac reports them, without a recorded
//                               app write (`effort=none` = the session reports no
//                               effort, the CLI default). Reset clears both.
//   POST /__stub/drop-streams → end every open conversation SSE stream (and the
//                               work session's), so the app reconnects (what a
//                               network blip does).
//   POST /__stub/work-session?on=1 → the Tasks board gets one pinned task whose
//                               session is the lane session, so a test can open a
//                               SESSION page (its composer is the `.session(id)`
//                               surface): GET /tasks, /focus/tasks, /tasks/:id,
//                               /sessions, /sessions/:id, its transcript and its
//                               SSE stream. Off (the default) they answer as before.
//                               `&second=1`: a second pinned task with its own
//                               session (task-stub-next / sess-stub-next, the same
//                               catalog and controls), so a test can switch the Tasks
//                               tab's page to another session: the only way a session
//                               page there goes away for good.
//                               `&taskMode=asking`: the task asks the user one thing
//                               (an `ask` Action needed item from the lane session),
//                               and POST /sessions/:id/messages answers 202.
//   GET  /api/v1/slash-commands → three commands, whatever the cwd and host (the
//                               `/` list of a reply box or a session composer).
//   GET  /api/v1/search        → no hits (the `@` list ranks the phone's own rows).
//   POST /__stub/status?mode=X[&cloudChat=Y] → what GET /api/v1/status answers
//                               (ProvenanceAndInboxUITests). Reset puts it back to
//                               `live`, the answer every other test relies on.
//                                 live              the Mac itself (mode LIVE)
//                                 replica-mac       the cloud companion with the
//                                                   Mac's bridge (`__local__`) up
//                                 replica-mac-down  the companion, Mac bridge gone
//                                                   (`bridgeHosts: []`)
//                                 replica-unknown   the companion, too old to
//                                                   report bridges (no key)
//                               `cloudChat` = available | unavailable | absent
//                               (default absent: an older replica does not say).
//   POST /__stub/answered-by?mode=X → who answers the NEXT turn, as the frames and
//                               the history row say it. Reset puts it back to `mac`.
//                                 mac     nothing extra (the relayed/primary shape)
//                                 cloud   `answeredBy:"cloud"` on message-start,
//                                         message-end and the history row (a
//                                         current companion's cloud fallback)
//                                 legacy  `engine:"walnut-agent-fallback"` on
//                                         message-end and NOTHING in history (the
//                                         older companion's built-in agent)
//                               A cloud or legacy turn replies with its own text
//                               (CLOUD_REPLY), never FINAL_REPLY, so the phone's
//                               remembered cloud answers can never land on a
//                               Mac reply another test staged.
//   POST /__stub/inbox?seed=parity[&allRead=1] → the human inbox serves the 40 letters of
//                               tests/fixtures/inbox-parity/letters.json, their
//                               times moved so the newest is a few minutes old.
//                               GET /human-inbox[?archived=1], GET /human-inbox/:id
//                               and POST /human-inbox/:id/{read,pin,archive} then
//                               answer like the real routes. `allRead=1` marks
//                               every letter read ten minutes ago (the empty
//                               filter states). Reset empties it.
//   POST /__stub/inbox-read-fail?count=N[&status=S] → the next N read writes fail
//                               with S (default 503 bridge_offline, what a replica
//                               answers while the Mac is away). count=0 clears it.
//   POST /__stub/inbox-add[?type=T] → a new UNREAD letter arrives at the top.
//   POST /__stub/offline?on=1|0 → while on, every app request has its socket
//                               destroyed (a network failure, what an unreachable
//                               server looks like to the phone); /__stub/* keeps
//                               answering. Reset turns it off.
//   POST /__stub/session-replica?on=1[&honor=1][&rows=N] → the work session's
//                               stream behaves like the CLOUD REPLICA's
//                               (SessionStreamStormUITests): an id-less
//                               bridge-online/offline attach frame, then the replay
//                               of a never-reset 512-frame ring with process-style
//                               ids, honouring Last-Event-ID unless honor=0 (an
//                               old server). Its transcript serves N dense rows
//                               (default 300) and its messages POST answers like
//                               the replica, banking a send while the bridge is down
//                               (`queued: true`) and delivering it on return. Needs
//                               /__stub/work-session?on=1. Reset turns it off.
//   POST /__stub/session-honor?on=0|1 → flip Last-Event-ID honouring mid-test.
//   POST /__stub/session-emit?n=N    → N ring-shaped frames (status, deltas,
//                               turn-ends, bridge offline/online pairs) to the ring
//                               and to open streams, as a flapping bridge fills it.
//   POST /__stub/session-turn?text=T → a real new turn: turn-start, delta,
//                               turn-end, and its assistant row in the transcript.
//   POST /__stub/session-bridge?up=0|1 → the Mac's bridge drops / returns
//                               (bridge-offline / bridge-online frames; the return
//                               delivers banked sends into the transcript).
//                               `&whale=1`: a long session whose transcript pages as the route
//                               does (before / visible / since, `truncated`, `pageable`), from
//                               WALNUT_STUB_WHALE_ROWS (a JSON array of rows) or 600 generated
//                               rows; its older-page reads are listed in /__stub/state pageReads.
//                               `&opening=1`: a short session another task's hand-over started
//                               (peer-message-server.mjs `opening`), with a message received later.
//   POST /__stub/session-short-tail?on=1[&hold=1][&ring=1] → a busy session read from its host while
//                               the leader is away, as the replica answered before its tail
//                               window grew (SessionLeaderAwayUITests):
//                               twelve new rows of a turn with no user row join the
//                               transcript and every read from here answers only the newest 13
//                               of them (`rich: false`, `truncated: false`), the line answers
//                               empty, a send is 202 {messageId} and its row names it. `hold=1`
//                               keeps a sent row out of the reads until `do=land`; `ring=1`
//                               leaves that turn's frames in the stream's ring, so the next
//                               attach is sent the whole turn again, its turn-end last.
//   POST /__stub/session-tail-step?do=start|land|tool|result|reply|end → one step of the turn
//                               on the stream (turn-start + status, thinking + tool,
//                               tool-result, text-delta, turn-end + status), the tool and reply
//                               rows joining the transcript as the host's file grows.
//   POST /__stub/session-leader?away=1|0 → the computer that leads (the Mac) goes
//                               away / returns while the session's own host stays
//                               linked (SessionLeaderAwayUITests).
//                               Away: the transcript is the copy
//                               synced before it left (the replica's fallback), the
//                               line (GET …/queue) answers 503 bridge_offline, a send
//                               is still delivered straight to the host (202
//                               {messageId}; its row, named by `walnutMessageId`,
//                               joins the host's transcript, not the copy) and GET
//                               …/messages/:id says what became of it. Back: the
//                               transcript is the host's again and the line answers.
//   POST /__stub/session-host-row?text=T → the session's own host keeps a message it
//                               set aside: GET …/queue lists it parked and `onHost`
//                               (core/sessions/host-queue-rows.ts), a PATCH of it is
//                               refused 409 as the server refuses every edit of a
//                               host's row, a DELETE withdraws it.
//   POST /__stub/session-blip?ms=M   → down now, back after M ms (default 1300).
//                               With from=attach the M ms count from the NEXT
//                               stream attach, so a page opened during the blip
//                               sees exactly M ms of absence however slowly the
//                               UI test reached it.
//   GET  /__stub/session-state       → ring size, newest id, bridge, banked and
//                               delivered sends, and every stream attach with the
//                               Last-Event-ID it sent.
//   POST /__stub/session-lifecycle?mode=hold|release[&id=N] → hold successful
//                               restart/retry responses until explicit release.
//                               Accepted successes stay pending even if the client
//                               cancels its URLSession request. Release records the
//                               attempt and only writes to a still-open response.
//   GET  /__stub/session-lifecycle   → hold flag, pending ids and accepted requests
//                               (action, success body, clientClosed, released,
//                               responseWritten). Reset destroys pending responses.
//   POST /__stub/midturn?step=start|consume|end|drop[&completedLen=real|consumed]
//                               → a staged turn of the work session, moved one step
//                               at a time (SessionMidTurnOrderUITests). Needs
//                               /__stub/work-session?on=1. While on, it answers the
//                               work session's transcript, messages POST (recorded,
//                               202 {messageId}) and stream (an id-less `snapshot`
//                               attach frame, as the primary writes it, then the
//                               live frames), ahead of the replica and plain modes.
//                                 start    transcript = the ask; process running;
//                                          turn-start, status, text-delta (C1),
//                                          tool Read + tool-result, text-delta (C2)
//                                 consume  the CLI takes the posted messages: C1,
//                                          the Read row, C2, then one user row per
//                                          POST join the transcript; text-delta
//                                          (the answer after them)
//                                 end      the answer joins the transcript;
//                                          turn-end, status idle
//                                 drop     end every open work-session stream, so
//                                          the app reconnects and gets a snapshot
//                               The snapshot's completedLen follows the real buffer
//                               (0 while the turn runs, every block once it ended);
//                               `completedLen=consumed` counts the 3 blocks written
//                               by `consume` as completed instead. Reset turns it off.
//                               A turn that goes on past an answer (the user saw it, so it stays):
//                                 said&kind=cut|held  the ask, and an answer streams: half of one
//                                          (cut) or a whole one (held)
//                                 goeson   what the real stream then sends (web/session-event-sse.ts):
//                                          the whole answer as its own paragraph, or a tool and the
//                                          line added after it
//                                 settled  the transcript of it, whose next row carries `opensTurn`
//   GET  /__stub/midturn        → {on, step, posts, transcript, attaches,
//                               openStreams, completedRule, snapshot}.
//   POST /__stub/focus?space=X|  → focus spaces are on (`focus_workspace` in GET /api/v1/config,
//                               GET /api/v1/focus-spaces with one saved space `fs-stub`) and the
//                               person is in space X, or in none when it is empty. Set it once
//                               before the app launches: it reads the config at pairing. The app
//                               reads the focus again on each return to the foreground.
//   POST /__stub/saved?on=1|0   → Save for later (SavedMessagesUITests): the saved store of
//                               the lane session (sess-stub-lane) and GET /api/v1/config.
//                               `on=1` answers the config with experimental
//                               `chat_save_for_later: true`, `on=0` with false (an explicit
//                               false overwrites an app copy of an earlier true). Never set
//                               (the default, and after reset) the config is not served at
//                               all: 404, exactly as before. Set the flag BEFORE the app
//                               launches: it reads the config at pairing.
//                               Served like src/web/routes/session-saved-v1.ts:
//                                 GET    /sessions/:id/saved                  {items}
//                                 POST   /sessions/:id/saved                  201 {item}
//                                 PATCH  /sessions/:id/saved/:sid             {item} | 409
//                                 DELETE /sessions/:id/saved/:sid[?token=T]   {item} | 409
//                                 POST   /sessions/:id/saved/:sid/restore     {item} | 409
//                                 POST   /sessions/:id/saved/:sid/claim       {item} | 409
//                                 POST   /sessions/:id/saved/:sid/release     {item}
//                               With the flag on, POST /sessions/:id/messages of the lane
//                               session answers 202 {messageId} and removes the saved message
//                               its `savedClaim {id, token}` names (the record keeps the claim).
//   GET  /__stub/saved          → {flag, items, removed}: the store as the app sees it.

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { scenarios as peerScenarios, withSender } from './peer-message-server.mjs'
import { answerFiles, filesMessage } from './stub-files.mjs'

const PROBE = process.argv.includes('--probe')
const RECORD_PATH = process.env.WALNUT_STUB_RECORD
  || '/tmp/midturn-queue/stub-requests.json'
const SHOTS_DIR = process.env.WALNUT_STUB_SHOTS || '/tmp/midturn-queue'
const SHOT_SUFFIX = process.env.WALNUT_STUB_SHOT_SUFFIX || ''
const FORCED_PORT = Number(process.env.WALNUT_STUB_PORT || 0)

if (FORCED_PORT === 3456 || FORCED_PORT === 3457) {
  console.error('refusing to bind 3456 (production) or 3457 (playwright fixture)')
  process.exit(2)
}

// ── State ────────────────────────────────────────────────────────────────────
// Everything is per GENERATION. A test calls /__stub/reset, gets a generation,
// and every assertion it makes is scoped to that number — so one xcodebuild run
// can host five tests without their evidence mixing.

let generation = 0
/** Requests seen this generation, in arrival order. */
let records = []
/** Conversations created this generation. Only these are LISTED, which is what
 *  makes the client prune a previous test's banked send instead of delivering
 *  it into this one (ChatSendQueueRules.pruned). */
let conversations = []
/** Canonical history, oldest first, shaped like GET /conversations/:id/messages. */
let history = []
/** The turn being held open, or null. */
let heldTurn = null
/** Open SSE responses per conversation id. */
const streams = new Map()
/** Current turn's frames per conversation id, for replay on a late attach. */
const rings = new Map()

let seq = 0
let eventId = 0

/** What GET /chat/engine answers (see /__stub/engine in the header). */
let engineMode = 'default'
const ENGINE_MODES = new Set(['default', 'unreachable', 'degraded', 'lane'])
const LANE_SESSION_ID = 'sess-stub-lane'
const DEGRADED_MODEL = 'global.anthropic.claude-opus-5'
let degradedModel = DEGRADED_MODEL
/** The lane session's model and effort, moved by the app's writes. */
let laneModel = null
let laneEffort = null
/** The lane session's permission mode, moved by the app's mode pill. */
let laneMode = 'bypass'
/** `laneEffort` value for "the session reports no effort". */
const NO_EFFORT = Symbol('no-effort')
/** How long the lane session's writes take to answer, so a test can see a pick
 *  in flight. */
let laneWriteDelayMs = 0
/** The cost route's answer (see /__stub/model-sheet in the header). */
let modelSheetCost = 'ok'

/** What GET /api/v1/status answers (see /__stub/status in the header). */
let statusMode = 'live'
const STATUS_MODES = new Set(['live', 'replica-mac', 'replica-mac-down', 'replica-unknown'])
/** `cloudChat` on a replica's /status, or null for "the key is absent". */
let statusCloudChat = null
/** Who answers the next turn (see /__stub/answered-by in the header). */
let answeredByMode = 'mac'
const ANSWERED_BY_MODES = new Set(['mac', 'cloud', 'legacy'])
/** Human-inbox letters (LetterRecord envelopes). Empty unless seeded. */
let inboxLetters = []
let inboxReadFailures = 0
let inboxReadFailStatus = 503
let inboxAdded = 0
/** The server is unreachable (see /__stub/offline in the header). */
let appOffline = false

/** The Mac's catalog, same row shape as GET /sessions/:id/model-options
 *  (`src/web/routes/session-control-v1.ts`), in the Mac's order. Copied from
 *  what a real primary's CLI answered (its host model catalog, 2026-09-24),
 *  `resolvedModel` included: alias rows (`default`, `opus`, `haiku`) only name
 *  a real model there, and the phone's row labels derive from it. */
const ALL_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const FULL_CATALOG = {
  models: [
    ['default', 'global.anthropic.claude-opus-5-5[1m]', 'Default', ALL_LEVELS],
    ['global.anthropic.claude-fable-5[1m]', 'global.anthropic.claude-fable-5[1m]', 'Fable', ALL_LEVELS],
    ['global.anthropic.claude-fable-5-1[1m]', 'global.anthropic.claude-fable-5-1[1m]', 'Fable 5.1', ALL_LEVELS],
    ['global.anthropic.claude-sonnet-5', 'global.anthropic.claude-sonnet-5', 'Sonnet', ALL_LEVELS],
    ['opus', 'global.anthropic.claude-opus-5-5[1m]', 'Opus 5.5 (1M context)', ALL_LEVELS],
    ['haiku', 'global.anthropic.claude-haiku-4-5-20251001-v1:0', 'Haiku', null],
    ['gpt-6-astra', 'gpt-6-astra', 'GPT-6 Astra', ALL_LEVELS],
    ['gpt-6-sol', 'gpt-6-sol', 'GPT-6 Sol', null],
    ['gpt-6-luna', 'gpt-6-luna', 'GPT-6 Luna', null],
    ['gpt-5.6-sol', 'gpt-5.6-sol', 'GPT-5.6 Sol', null],
  ].map(([id, resolvedModel, label, levels]) => ({
    id, label, resolvedModel,
    // Rows the CLI reports no effort axis for carry neither field, like the real answer.
    ...(levels ? { supportsEffort: true, supportedEffortLevels: levels } : {}),
  })),
  current: 'global.anthropic.claude-fable-5-1[1m]',
  currentEffort: 'high',
}

function answerEngine(res) {
  switch (engineMode) {
    case 'unreachable':
      // Exactly `relayChatToPrimary`'s answer in src/web/routes/personal-ai-v1.ts.
      return json(res, 503, {
        error: {
          code: 'primary_unreachable',
          message: 'Your primary box is unreachable, so the chat engine could not be reached yet',
        },
        retry: true,
      })
    case 'degraded':
      // What an old replica said about ITSELF while the Mac was away.
      return json(res, 200, {
        engine: 'in-process', sessionId: null, model: degradedModel,
      })
    case 'lane':
      return json(res, 200, {
        engine: 'lane', sessionId: LANE_SESSION_ID, cwd: '/stub', host: '', switchable: true,
      })
    default:
      // `sessionId: null` = the lane has no CLI session yet, which is the honest
      // answer for a stub and makes the composer's model pill read-only instead of
      // showing a retry affordance over the button under test.
      return json(res, 200, { engine: 'lane', sessionId: null, switchable: false })
  }
}

function nowISO() { return new Date().toISOString() }

function record(entry) {
  const row = { seq: ++seq, at: nowISO(), generation, ...entry }
  records.push(row)
  try {
    fs.mkdirSync(path.dirname(RECORD_PATH), { recursive: true })
    fs.writeFileSync(RECORD_PATH, JSON.stringify(records, null, 2))
  } catch (err) {
    console.error(`could not write ${RECORD_PATH}: ${err.message}`)
  }
  // The time is on the line because the record FILE is reset per test, and
  // spacing between requests (the model pill's retry ladder) is evidence too.
  console.log(`[stub] ${row.at} g${generation} ${row.seq} ${entry.method} ${entry.path}`
    + (entry.text === undefined ? '' : ` text=${JSON.stringify(entry.text)}`))
}

function json(res, code, body) {
  const payload = JSON.stringify(body)
  res.writeHead(code, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function notFound(res, message) {
  json(res, 404, { error: { code: 'not_found', message: message || 'not found' } })
}

// ── SSE ──────────────────────────────────────────────────────────────────────

// ── The work session (a pinned task with a live session) ────────────────────

const WORK_TASK_ID = 'task-stub-work'
let workSession = false
let workProcessStatus = 'idle'
let workTaskMode = 'live'
let workTaskEdits = {}
/** `/__stub/work-session?second=1`: a second pinned task with its own session. */
let workSecond = false
const NEXT_TASK_ID = 'task-stub-next'
const NEXT_SESSION_ID = 'sess-stub-next'

/** The sessions whose model catalog, controls and model writes this stub answers. */
function servesSession(id) {
  return id === LANE_SESSION_ID || (workSession && workSecond && id === NEXT_SESSION_ID)
}

function nextTask() {
  return {
    id: NEXT_TASK_ID, title: 'Stub review task', status: 'in_progress', phase: 'IN_PROGRESS',
    priority: 'none', project: 'Stub', pinned: true,
    created_at: '2026-09-24T00:00:00Z', updated_at: '2026-09-24T00:00:00Z',
  }
}

function nextSessionRow() {
  const now = new Date().toISOString()
  return {
    id: NEXT_SESSION_ID, title: 'Stub review session', task_id: NEXT_TASK_ID, task_title: 'Stub review task',
    project: 'Stub', host: '', process_status: 'idle', model: FULL_CATALOG.current,
    mode: null, started_at: now, last_active_at: now, message_count: 0, cwd: '/tmp', pinned: false,
  }
}

function workTask() {
  return {
    id: WORK_TASK_ID,
    title: workTaskMode === 'long-title'
      ? 'Review the weekly project summary and check every outstanding item before the next planning meeting'
      : 'Stub work task',
    due_date: '2026-10-20', start_date: '2026-10-18', end_date: '2026-10-19',
    status: workTaskMode === 'completed' ? 'done' : 'in_progress',
    phase: workTaskMode === 'completed' ? 'COMPLETE' : 'IN_PROGRESS',
    priority: 'none', project: 'Stub', pinned: true,
    created_at: '2026-09-24T00:00:00Z', updated_at: '2026-09-24T00:00:00Z',
    ...(workTaskMode === 'asking' ? {
      user_status: {
        state: 'needs', source: 'session', ask: 'Ship the build today?',
        actions: [{ kind: 'ask', id: 'ask-stub-ship', summary: 'Ship the build today?', sessionId: LANE_SESSION_ID }],
      },
    } : {}),
    ...workTaskEdits,
  }
}

function workSessionRow() {
  const now = new Date().toISOString()
  return {
    id: LANE_SESSION_ID, title: 'Stub work session', task_id: WORK_TASK_ID, task_title: 'Stub work task',
    project: 'Stub', host: '', process_status: workProcessStatus, model: laneModel ?? FULL_CATALOG.current,
    mode: null, started_at: now, last_active_at: now, message_count: 0, cwd: '/tmp', pinned: false,
  }
}

/** The work-session routes, or false when the flag is off or the path is not one. */
function answerWorkSession(p, req, res, raw) {
  if (!workSession) return false
  if (p === `/api/v1/tasks/${WORK_TASK_ID}` && req.method === 'PATCH') {
    const edit = JSON.parse(raw || '{}')
    workTaskEdits = { ...workTaskEdits, ...edit }
    if (edit.status) workTaskEdits.phase = edit.status === 'done' ? 'COMPLETE' : 'TODO'
    return json(res, 200, { task: workTask() }), true
  }
  if (p === `/api/v1/sessions/${LANE_SESSION_ID}/messages` && req.method === 'POST' && workTaskMode === 'asking') {
    let body = {}
    try { body = JSON.parse(raw || '{}') } catch { /* answered with a minted id */ }
    console.log(`[stub] work-session message POST ${JSON.stringify(String(body.text ?? ''))}`)
    return json(res, 202, { messageId: `qm-stub-ask-${Date.now()}` }), true
  }
  if (req.method !== 'GET') return false
  const now = new Date().toISOString()
  if (p === '/api/v1/tasks') {
    // Asking: a second task, so the ask card's `@` list has one to name besides its own.
    const other = {
      id: 'task-stub-other', title: 'Stub release notes', status: 'todo', phase: 'TODO', priority: 'none',
      project: 'Stub', created_at: '2026-09-25T00:00:00Z', updated_at: '2026-09-25T00:00:00Z',
    }
    const tasks = ['live', 'long-title', 'asking'].includes(workTaskMode)
      ? [workTask(), ...(workSecond ? [nextTask()] : [])] : []
    return json(res, 200, { tasks: workTaskMode === 'asking' ? [...tasks, other] : tasks, syncedAt: now }), true
  }
  if (p === '/api/v1/focus/tasks') {
    const ids = [WORK_TASK_ID, ...(workSecond ? [NEXT_TASK_ID] : [])]
    return json(res, 200, { pinned_tasks: ids, focus_tasks: ids }), true
  }
  if (workSecond) {
    if (p === `/api/v1/tasks/${NEXT_TASK_ID}`) {
      return json(res, 200, { task: { ...nextTask(), session_ids: [NEXT_SESSION_ID] } }), true
    }
    if (p === `/api/v1/sessions/${NEXT_SESSION_ID}`) {
      const row = nextSessionRow()
      return json(res, 200, {
        session: {
          claudeSessionId: NEXT_SESSION_ID, process_status: 'idle', title: row.title, taskId: NEXT_TASK_ID,
          project: 'Stub', host: '', cwd: '/tmp', startedAt: now, lastActiveAt: now, messageCount: 0,
          model: row.model,
        },
        pendingPermissions: [],
      }), true
    }
    if (p === `/api/v1/sessions/${NEXT_SESSION_ID}/transcript`) {
      return json(res, 200, { sessionId: NEXT_SESSION_ID, exportedAt: now, truncated: false, messages: [] }), true
    }
    if (p === `/api/v1/sessions/${NEXT_SESSION_ID}/stream`) {
      attachStream(`session:${NEXT_SESSION_ID}`, res)
      return true
    }
  }
  if (p === `/api/v1/tasks/${WORK_TASK_ID}`) {
    if (workTaskMode === 'missing') return notFound(res, 'This task no longer exists on the server.'), true
    if (workTaskMode === 'unavailable') {
      return json(res, 503, { error: { code: 'unavailable', message: 'Task lookup is temporarily unavailable.' } }), true
    }
    return json(res, 200, { task: { ...workTask(), session_ids: [LANE_SESSION_ID] } }), true
  }
  if (p === '/api/v1/sessions') {
    const rows = workTaskMode === 'completed' ? [] : [workSessionRow(), ...(workSecond ? [nextSessionRow()] : [])]
    return json(res, 200, { sessions: rows, syncedAt: now }), true
  }
  if (p === `/api/v1/sessions/${LANE_SESSION_ID}`) {
    const row = workSessionRow()
    return json(res, 200, {
      session: {
        claudeSessionId: LANE_SESSION_ID, process_status: workProcessStatus, title: row.title, taskId: WORK_TASK_ID,
        project: 'Stub', host: '', cwd: '/tmp', startedAt: now, lastActiveAt: now, messageCount: 0,
        model: row.model,
      },
      pendingPermissions: [],
    }), true
  }
  if (p === `/api/v1/sessions/${LANE_SESSION_ID}/transcript`) {
    return json(res, 200, { sessionId: LANE_SESSION_ID, exportedAt: now, truncated: false, messages: [] }), true
  }
  if (p === `/api/v1/sessions/${LANE_SESSION_ID}/stream`) {
    attachStream(`session:${LANE_SESSION_ID}`, res)
    return true
  }
  return false
}

function attachStream(conversationID, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const list = streams.get(conversationID) || []
  list.push(res)
  streams.set(conversationID, list)
  // Replay the current turn, exactly as the real route does for a client that
  // attaches mid-turn with no Last-Event-ID. This is what removes the
  // connect-versus-POST race: a frame emitted before anyone was listening is
  // still delivered.
  for (const frame of rings.get(conversationID) || []) res.write(frame)
  res.on('close', () => {
    const open = (streams.get(conversationID) || []).filter((r) => r !== res)
    streams.set(conversationID, open)
  })
}

function emit(conversationID, event, data) {
  const frame = `id: ${++eventId}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  const ring = rings.get(conversationID) || []
  // message-start opens a turn's ring; nothing before it is ever replayed.
  if (event === 'message-start') rings.set(conversationID, [frame])
  else { ring.push(frame); rings.set(conversationID, ring) }
  for (const res of streams.get(conversationID) || []) res.write(frame)
}

// ── The held turn ────────────────────────────────────────────────────────────

/** Text the held turn has "said so far". Shown on screen and carried by the
 *  in-flight assistant row, so the mid-turn screenshot is a real streaming turn
 *  rather than a bare spinner. */
const PARTIAL_REPLY = 'Working on it. Reading the first file now'
const FINAL_REPLY = 'Working on it. Reading the first file now, and here is the answer.'
/** The reply of a turn the cloud companion answers (answered-by cloud/legacy). */
const CLOUD_REPLY = 'Your Mac is offline, so this answer came from the cloud server. It has no Mac sessions.'

function startHeldTurn(conversationID, turnId) {
  // Captured per turn: the frames and the history row of ONE turn always agree.
  const answeredBy = answeredByMode
  emit(conversationID, 'message-start', { turnId, ...(answeredBy === 'cloud' ? { answeredBy: 'cloud' } : {}) })
  emit(conversationID, 'text-delta', { delta: PARTIAL_REPLY })
  // The in-flight row the watchdog reads. Never the user's own row: the server
  // flags "the assistant, thinking and tool rows after the last user row".
  history.push({
    id: `m${history.length + 1}`, role: 'assistant', text: PARTIAL_REPLY,
    createdAt: nowISO(), inFlight: true,
  })
  const keepalive = setInterval(() => {
    if (!heldTurn || heldTurn.turnId !== turnId) return
    // A `thinking` frame, not a `: ping` comment: the client's stall watchdog
    // counts parsed EVENTS, and a comment would let it decide after 30s that
    // the turn it can still see is over.
    emit(conversationID, 'thinking', { delta: '.' })
  }, 4000)
  keepalive.unref?.()
  heldTurn = { conversationID, turnId, keepalive, answeredBy }
}

function finishHeldTurn() {
  if (!heldTurn) return null
  const { conversationID, turnId, keepalive, answeredBy } = heldTurn
  clearInterval(keepalive)
  heldTurn = null
  const cloudAnswered = answeredBy === 'cloud' || answeredBy === 'legacy'
  const reply = cloudAnswered ? CLOUD_REPLY : FINAL_REPLY
  // The in-flight row becomes the settled reply. Only a CURRENT companion says
  // who answered in history; the older one's row carries nothing (api-v1.md).
  const idx = history.findIndex((m) => m.inFlight)
  if (idx >= 0) history[idx] = {
    id: history[idx].id, role: 'assistant', text: reply,
    createdAt: history[idx].createdAt,
    ...(answeredBy === 'cloud' ? { answeredBy: 'cloud' } : {}),
  }
  const who = answeredBy === 'cloud'
    ? { engine: 'claude-code', answeredBy: 'cloud' }
    : answeredBy === 'legacy' ? { engine: 'walnut-agent-fallback' } : {}
  emit(conversationID, 'message-end', { turnId, fullText: reply, ...who })
  return turnId
}

function resetAll() {
  if (heldTurn) clearInterval(heldTurn.keepalive)
  heldTurn = null
  for (const list of streams.values()) for (const res of list) res.end()
  streams.clear()
  rings.clear()
  records = []
  conversations = []
  history = []
  seq = 0
  engineMode = 'default'
  degradedModel = DEGRADED_MODEL
  laneModel = null
  laneEffort = null
  laneMode = 'bypass'
  laneWriteDelayMs = 0
  modelSheetCost = 'ok'
  workSession = false
  workProcessStatus = 'idle'
  workTaskMode = 'live'
  workTaskEdits = {}
  workSecond = false
  statusMode = 'live'
  statusCloudChat = null
  answeredByMode = 'mac'
  inboxLetters = []
  inboxReadFailures = 0
  inboxReadFailStatus = 503
  inboxAdded = 0
  appOffline = false
  resetSessionReplica()
  resetSessionLifecycle()
  resetLetterReply()
  resetMidTurn()
  resetSaved()
  generation += 1
  try {
    fs.mkdirSync(path.dirname(RECORD_PATH), { recursive: true })
    fs.writeFileSync(RECORD_PATH, JSON.stringify([], null, 2))
  } catch { /* the record file is evidence, not a dependency */ }
  return generation
}

// ── The work session as a CLOUD REPLICA stream (SessionStreamStormUITests) ──
// Same shapes as src/web/sse-channels.ts + src/web/ws/bridge-registry.ts: ids
// are one process-wide counter (so they start high, like a replica that has
// been up for a while), the ring holds 512 frames and is never reset, an attach
// writes an id-less bridge-online/offline frame first and then replays the ring
// after Last-Event-ID (or all of it without one, or always when honor=0).

const REPLICA_RING_MAX = 512
let sessionReplica = null

function replicaTranscriptRows(n) {
  const rows = []
  const prose = 'The rollout reached the second wave. Error rates stayed flat, p99 latency rose '
    + 'by 4 ms on the write path, and the canary pool drained cleanly before the next step.'
  const table = '| step | status | p99 |\n|---|---|---|\n| wave 1 | done | 212 ms |\n| wave 2 | done | 216 ms |'
  const code = '```bash\nkubectl rollout status deploy/api --timeout=120s\n```'
  const start = Date.now() - n * 20_000
  for (let i = 0; i < n; i += 1) {
    const timestamp = new Date(start + i * 20_000).toISOString()
    const slot = i % 10
    if (slot < 6) {
      const body = slot % 3 === 0 ? `${prose}\n\n${table}` : slot % 3 === 1 ? `${prose}\n\n${code}` : prose
      rows.push({ role: 'assistant', text: `Step ${i}: ${body}`, timestamp })
    } else if (slot < 8) {
      rows.push({ role: 'assistant', text: 'Bash', timestamp, kind: 'tool', detail: 'kubectl get pods -n api' })
    } else {
      rows.push({ role: 'user', text: `Check item ${i} and keep it read-only.`, timestamp })
    }
  }
  return rows
}

const SHORT_TAIL_ROWS = 13

/** The rows a busy session's short tail opens on: a turn nobody on this page began (no user row), in the sizes a real one had. */
function shortTailRows() {
  const line = 'The second wave finished and the canary pool drained before the next step began. '
  const words = (n) => line.repeat(Math.ceil(n / line.length)).slice(0, n).trim()
  const para = (n, lines) => Array.from({ length: lines }, () => words(Math.round(n / lines))).join('\n\n')
  const tool = (detail) => ({ role: 'assistant', text: 'Bash', kind: 'tool', detail, resultPreview: words(460) })
  const shapes = [
    tool('kubectl get pods -n api -o wide'), tool('kubectl rollout status deploy/api'),
    { role: 'assistant', text: words(83) },
    tool('kubectl logs deploy/api --tail=50'), tool('kubectl top pods -n api'),
    { role: 'assistant', text: para(515, 5) },
    tool('kubectl describe deploy/api'), tool('kubectl get events -n api'), tool('kubectl get hpa -n api'),
    tool('kubectl get svc -n api'), tool('kubectl get ingress -n api'),
    // The session keeps Threads: its reply opens and ends with a card line. The leader's page
    // leaves those lines out of the row; the replica's read of the host's file kept them.
    { role: 'assistant', text: `<walnut-card open="th-0a1b2c3d"/>\nWave two is done. ${para(700, 7)}\n<walnut-card thread="th-0a1b2c3d" state="answered" latest="Wave two is done"/>` },
  ]
  const start = Date.now() - shapes.length * 1000
  return shapes.map((row, i) => ({ ...row, timestamp: new Date(start + i * 1000).toISOString() }))
}

function resetSessionReplica() { sessionReplica = null }

function replicaOn() {
  return workSession && sessionReplica !== null && sessionReplica.generation === generation
}

function replicaWrite(res, frame) {
  try { res.write(frame) } catch { /* a closed stream is cleaned up by its close handler */ }
}

function replicaConns() {
  return streams.get(`session:${LANE_SESSION_ID}`) || []
}

function replicaEmit(event, data) {
  const r = sessionReplica
  r.seq += 1
  const frame = { id: r.seq, text: `id: ${r.seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n` }
  r.ring.push(frame)
  if (r.ring.length > REPLICA_RING_MAX) r.ring.splice(0, r.ring.length - REPLICA_RING_MAX)
  for (const res of replicaConns()) replicaWrite(res, frame.text)
  return r.seq
}

function replicaAttach(req, res) {
  const r = sessionReplica
  const raw = req.headers['last-event-id']
  const lastId = raw !== undefined && raw !== '' ? Number(raw) : null
  r.attaches.push({ at: nowISO(), lastEventId: raw ?? null, bridgeUp: r.bridgeUp })
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  res.write(': connected\n\n')
  res.write(`event: ${r.bridgeUp ? 'bridge-online' : 'bridge-offline'}\ndata: {}\n\n`)
  let replayed = 0
  for (const frame of r.ring) {
    if (r.honor && lastId !== null && Number.isFinite(lastId) && frame.id <= lastId) continue
    res.write(frame.text)
    replayed += 1
  }
  console.log(`[stub] replica stream attach lastEventId=${raw ?? '-'} replayed=${replayed} (honor=${r.honor})`)
  const key = `session:${LANE_SESSION_ID}`
  streams.set(key, [...(streams.get(key) || []), res])
  res.on('close', () => streams.set(key, (streams.get(key) || []).filter((x) => x !== res)))
  if (r.blipOnAttachMs !== null && !r.bridgeUp) {
    const ms = r.blipOnAttachMs
    r.blipOnAttachMs = null
    replicaBlipReturn(ms)
  }
}

/** Bring the bridge back after `ms`, unless the replica was reset meanwhile. */
function replicaBlipReturn(ms) {
  const r = sessionReplica
  const blipGeneration = generation
  setTimeout(() => {
    if (!replicaOn() || generation !== blipGeneration || r !== sessionReplica || r.bridgeUp) return
    r.bridgeUp = true
    replicaDeliverBanked()
    replicaEmit('bridge-online', {})
    console.log('[stub] replica bridge back after the blip')
  }, ms).unref?.()
}

function replicaDeliverBanked() {
  const r = sessionReplica
  for (const send of r.banked.splice(0)) {
    if (r.delivered.includes(send.messageId)) continue
    r.delivered.push(send.messageId)
    r.transcript.push({ role: 'user', text: send.text, timestamp: nowISO() })
  }
}

/** The replica-mode work-session routes, or false when the mode is off. */
function answerSessionReplica(p, req, res, raw) {
  if (!replicaOn()) return false
  const r = sessionReplica
  const base = `/api/v1/sessions/${LANE_SESSION_ID}`
  if (p === `${base}/stream` && req.method === 'GET') return replicaAttach(req, res), true
  if (p === `${base}/transcript` && req.method === 'GET' && r.whale) return json(res, 200, whalePage(r, new URL(req.url, 'http://stub').searchParams)), true
  if (p === `${base}/transcript` && req.method === 'GET' && r.tailFrom !== undefined) {
    // A busy session read from its host's stream file while the leader is away, before the
    // tail window grew (transcript-from-jsonl.ts on 512 KB): a dozen rows, nothing said to be
    // above them, not the leader's build.
    const wantRich = new URL(req.url, 'http://stub').searchParams.get('rich') === '1'
    const from = Math.max(r.tailFrom, r.transcript.length - SHORT_TAIL_ROWS)
    r.tailReads.push({ at: nowISO(), rows: r.transcript.length - from })
    return json(res, 200, {
      sessionId: LANE_SESSION_ID, exportedAt: nowISO(), truncated: false,
      messages: r.transcript.slice(from), ...(wantRich ? { rich: false } : {}),
    }), true
  }
  if (r.tailFrom !== undefined && p === `${base}/queue` && req.method === 'GET') return json(res, 200, { messages: [] }), true
  if (p === `${base}/transcript` && req.method === 'GET') {
    // A rich request says who built the page (api-v1.ts `send`): the leader's own build is
    // `rich: true`, the replica's fallback to its synced copy `rich: false`.
    const wantRich = new URL(req.url, 'http://stub').searchParams.get('rich') === '1'
    return json(res, 200, {
      sessionId: LANE_SESSION_ID, exportedAt: nowISO(), truncated: false,
      // The leader away: the copy synced before it left, whatever the host has saved since.
      messages: r.leaderAway ? r.copy : r.transcript,
      ...(wantRich && r.leaderAway !== undefined ? { rich: !r.leaderAway, ...(r.leaderAway ? {} : { pageable: true }) } : {}),
    }), true
  }
  // A row the session's own host keeps: listed whoever leads, never edited, withdrawn there.
  if (r.hostRows) {
    if (p === `${base}/queue` && req.method === 'GET') return json(res, 200, { messages: r.hostRows }), true
    const rowId = p.startsWith(`${base}/queue/`) ? decodeURIComponent(p.slice(`${base}/queue/`.length)) : null
    if (rowId && req.method === 'PATCH') {
      r.hostRowEdits = (r.hostRowEdits || 0) + 1
      return json(res, 409, { error: { code: 'conflict', message: 'Message not editable (already processing or not found)' } }), true
    }
    if (rowId && req.method === 'DELETE') {
      r.hostRows = r.hostRows.filter((row) => row.id !== rowId)
      return json(res, 200, { ok: true }), true
    }
  }
  // The line and a send's own record: answered only once a test moved the leader.
  if (r.leaderAway !== undefined && p === `${base}/queue` && req.method === 'GET') {
    if (r.leaderAway) {
      return json(res, 503, { error: { code: 'bridge_offline', message: "Your Mac didn't answer in time. Try again in a moment." } }), true
    }
    return json(res, 200, { messages: [] }), true
  }
  const status = (r.leaderAway !== undefined || r.tailFrom !== undefined) && req.method === 'GET' && p.startsWith(`${base}/messages/`)
    ? decodeURIComponent(p.slice(`${base}/messages/`.length)) : null
  if (status) {
    // core/send-queue.ts sendStatus: a banked row is held, a delivered one delivered.
    const state = r.banked.some((b) => b.messageId === status) ? 'held'
      : r.delivered.includes(status) ? 'delivered' : 'unknown'
    return json(res, 200, { messageId: status, state }), true
  }
  if (p === `${base}/messages` && req.method === 'POST') {
    let body = {}
    try { body = JSON.parse(raw || '{}') } catch { /* answered with a minted id */ }
    const messageId = typeof body.messageId === 'string' ? body.messageId : `qm-stub-${r.seq}`
    const text = String(body.text ?? '')
    r.posts.push({ at: nowISO(), messageId, text, bridgeUp: r.bridgeUp })
    if (!r.bridgeUp) {
      // Exactly the replica's fast-accept (core/send-queue.ts): banked, 202 queued.
      if (!r.banked.some((b) => b.messageId === messageId) && !r.delivered.includes(messageId)) {
        r.banked.push({ messageId, text })
      }
      return json(res, 202, { messageId, queued: true }), true
    }
    if (!r.delivered.includes(messageId)) {
      r.delivered.push(messageId)
      // The host's daemon writes the message's id with its row (a current daemon).
      // `hold=1` keeps it out of the page's reads until the test lets it land (`do=land`).
      const rows = r.tailHeld ?? r.transcript
      rows.push({
        role: 'user', text, timestamp: nowISO(),
        ...(r.leaderAway !== undefined || r.tailFrom !== undefined ? { walnutMessageId: messageId, sentBy: 'person' } : {}),
      })
    }
    return json(res, 202, { messageId }), true
  }
  return false
}

/**
 * A long session's page, as the route answers one (core/sessions/transcript-tail-window.ts on the
 * companion with the Mac away, session-projection.ts on the Mac): the newest 100 rows reaching back
 * to `visible` text rows and to `since`, only rows strictly older than `before`, `truncated` when
 * rows exist above it. With the leader away it says `rich: false, pageable: true`, as the companion
 * reading the session's host does. Each `before` read is recorded for the test.
 */
function whalePage(r, q) {
  const rows = r.transcript
  const before = q.get('before')
  const since = q.get('since')
  const visible = Math.min(Number(q.get('visible') || 0) || 0, 200)
  let end = rows.length
  if (before) {
    r.pageReads.push(before)
    while (end > 0 && rows[end - 1].timestamp >= before) end -= 1
  }
  const floor = Math.max(0, end - 600)
  let start = before ? Math.max(floor, end - 100) : Math.max(0, end - 100)
  if (visible > 0) {
    let seen = 0
    let i = end - 1
    for (; i >= floor; i -= 1) {
      if (!rows[i].kind) seen += 1
      if (seen >= visible) break
    }
    start = Math.min(start, Math.max(i, floor))
  }
  if (since) while (start > floor && rows[start - 1].timestamp >= since) start -= 1
  const away = !!r.leaderAway
  return {
    sessionId: LANE_SESSION_ID, exportedAt: nowISO(), truncated: start > 0,
    messages: rows.slice(start, end),
    ...(q.get('rich') === '1' ? { rich: !away, pageable: true } : {}),
  }
}

/** The first words of the first text row, as its cell draws them (no tags, no markdown marks): what a test looks for to know the list reached the start. */
function firstProbe(rows) {
  const text = rows.find((m) => !m.kind && m.text)?.text ?? ''
  return text.replace(/<[^>]*>/g, ' ').replace(/[*_#>`|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 12) || null
}

/** The rows of `&whale=1`: WALNUT_STUB_WHALE_ROWS (a JSON array of transcript rows, a local copy of a real session) or 600 generated ones (six pages). */
function whaleRows() {
  const file = process.env.WALNUT_STUB_WHALE_ROWS
  if (file) {
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'))
    console.log(`[stub] whale rows from ${file}: ${rows.length}`)
    return rows
  }
  return replicaTranscriptRows(600)
}

function replicaRingFrames(n) {
  const kinds = [
    ['status', { processStatus: 'running' }],
    ['text-delta', { delta: 'Checking the rollout. ' }],
    ['turn-end', {}],
    ['status', { processStatus: 'idle' }],
    ['bridge-offline', {}],
    ['bridge-online', {}],
    ['turn-end', {}],
  ]
  let last = 0
  for (let i = 0; i < n; i += 1) {
    const [event, data] = kinds[i % kinds.length]
    // Never end the batch on an unpaired offline: the bridge is up afterwards.
    if (i === n - 1 && event === 'bridge-offline') break
    last = replicaEmit(event, data)
  }
  return last
}

function answerSessionReplicaControl(p, req, res, url) {
  if (p === '/__stub/session-replica' && req.method === 'POST') {
    if (url.searchParams.get('on') !== '1') { sessionReplica = null; return json(res, 200, { ok: true, on: false }) }
    const rows = Math.max(0, Number(url.searchParams.get('rows') || 300))
    sessionReplica = {
      generation, honor: url.searchParams.get('honor') !== '0', bridgeUp: true,
      // A replica that has been up for a while: its ids are far from zero.
      seq: 40_000 + generation * 10_000, ring: [], attaches: [], posts: [], banked: [], delivered: [],
      blipOnAttachMs: null,
      transcript: url.searchParams.get('whale') === '1' ? whaleRows()
        : url.searchParams.get('opening') === '1' ? peerScenarios.opening.map(withSender) : replicaTranscriptRows(rows),
      // `&whale=1`: a long session whose transcript pages (whalePage).
      whale: url.searchParams.get('whale') === '1', pageReads: [],
    }
    console.log(`[stub] session replica on (honor=${sessionReplica.honor}, rows=${sessionReplica.transcript.length}, whale=${sessionReplica.whale})`)
    return json(res, 200, { ok: true, on: true, rows })
  }
  if (!replicaOn()) return json(res, 409, { ok: false, message: 'session replica mode is off' })
  const r = sessionReplica
  if (p === '/__stub/session-status' && req.method === 'POST') {
    const status = url.searchParams.get('status')
    if (!['idle', 'running', 'stopped', 'error'].includes(status)) return json(res, 400, { ok: false })
    workProcessStatus = status
    replicaEmit('status', { processStatus: status })
    return json(res, 200, { ok: true, status })
  }
  if (p === '/__stub/session-honor' && req.method === 'POST') {
    r.honor = url.searchParams.get('on') !== '0'
    return json(res, 200, { ok: true, honor: r.honor })
  }
  if (p === '/__stub/session-emit' && req.method === 'POST') {
    const n = Math.max(1, Math.min(4096, Number(url.searchParams.get('n') || 512)))
    const last = replicaRingFrames(n)
    console.log(`[stub] replica emitted ${n} frames, newest id ${last}`)
    return json(res, 200, { ok: true, lastId: last, ring: r.ring.length })
  }
  if (p === '/__stub/session-turn' && req.method === 'POST') {
    const text = url.searchParams.get('text') || 'The canary is healthy and the rollout can continue.'
    replicaEmit('turn-start', {})
    replicaEmit('text-delta', { delta: text })
    r.transcript.push({ role: 'assistant', text, timestamp: nowISO() })
    const last = replicaEmit('turn-end', {})
    return json(res, 200, { ok: true, lastId: last })
  }
  if (p === '/__stub/session-short-tail' && req.method === 'POST') {
    r.tailFrom = r.transcript.length
    r.tailReads = []
    r.tailTools = 0
    r.tailHeld = url.searchParams.get('hold') === '1' ? [] : undefined
    const rows = shortTailRows()
    r.transcript.push(...rows)
    // `ring=1`: the turn those rows came from is still in the stream's ring, so a page
    // that attaches now is sent it again, ending with its turn-end.
    if (url.searchParams.get('ring') === '1') {
      replicaEmit('turn-start', {})
      replicaEmit('status', { processStatus: 'running' })
      rows.forEach((row, i) => {
        if (row.kind === 'tool') {
          replicaEmit('tool', { name: row.text, toolUseId: `ring-tool-${i}`, detail: row.detail, inputPreview: row.detail })
          replicaEmit('tool-result', { toolUseId: `ring-tool-${i}`, resultPreview: row.resultPreview })
        } else {
          replicaEmit('text-delta', { delta: row.text })
        }
      })
      replicaEmit('turn-end', {})
      replicaEmit('status', { processStatus: 'idle' })
    }
    console.log(`[stub] replica answers a short tail from row ${r.tailFrom}`)
    return json(res, 200, { ok: true, from: r.tailFrom })
  }
  if (p === '/__stub/session-tail-step' && req.method === 'POST' && r.tailFrom !== undefined) {
    // One step of a turn as the replica's stream carries it, the host's file growing with it.
    const step = url.searchParams.get('do')
    if (step === 'start') {
      workProcessStatus = 'running'
      replicaEmit('turn-start', {})
      replicaEmit('status', { processStatus: 'running' })
    } else if (step === 'land' && r.tailHeld) {
      r.transcript.push(...r.tailHeld.splice(0))
    } else if (step === 'tool') {
      r.tailTools += 1
      const toolUseId = `tail-tool-${r.tailTools}`
      const detail = `kubectl get pods -n api --watch=false # ${r.tailTools}`
      replicaEmit('thinking', { delta: `Checking step ${r.tailTools}. ` })
      replicaEmit('tool', { name: 'Bash', toolUseId, detail, inputPreview: detail })
      r.tailOpen = { toolUseId, detail, timestamp: nowISO() }
    } else if (step === 'result' && r.tailOpen) {
      const resultPreview = 'api-7c9d  1/1  Running  0  4m\napi-8f2a  1/1  Running  0  4m'
      replicaEmit('tool-result', { toolUseId: r.tailOpen.toolUseId, resultPreview })
      r.transcript.push({ role: 'assistant', text: 'Bash', kind: 'tool', detail: r.tailOpen.detail, resultPreview, timestamp: r.tailOpen.timestamp })
      r.tailOpen = null
    } else if (step === 'reply') {
      const text = url.searchParams.get('text') || 'All pods are healthy.'
      replicaEmit('text-delta', { delta: text })
      r.transcript.push({ role: 'assistant', text, timestamp: nowISO() })
    } else if (step === 'end') {
      workProcessStatus = 'idle'
      replicaEmit('turn-end', {})
      replicaEmit('status', { processStatus: 'idle' })
    } else {
      return json(res, 400, { ok: false, message: `unknown step ${step}` })
    }
    return json(res, 200, { ok: true, step, rows: r.transcript.length, reads: r.tailReads.length })
  }
  if (p === '/__stub/session-bridge' && req.method === 'POST') {
    const up = url.searchParams.get('up') === '1'
    if (up !== r.bridgeUp) {
      r.bridgeUp = up
      if (up) replicaDeliverBanked()
      replicaEmit(up ? 'bridge-online' : 'bridge-offline', {})
      console.log(`[stub] replica bridge ${up ? 'UP' : 'DOWN'}`)
    }
    return json(res, 200, { ok: true, up })
  }
  if (p === '/__stub/session-leader' && req.method === 'POST') {
    const away = url.searchParams.get('away') === '1'
    if (away && !r.leaderAway) r.copy = [...r.transcript]
    r.leaderAway = away
    console.log(`[stub] replica leader ${away ? 'AWAY' : 'BACK'} (copy ${r.copy?.length ?? 0} rows, host ${r.transcript.length} rows)`)
    return json(res, 200, { ok: true, away, copyRows: r.copy?.length ?? 0, hostRows: r.transcript.length })
  }
  if (p === '/__stub/session-host-row' && req.method === 'POST') {
    const text = url.searchParams.get('text') || 'Set aside on the host'
    const row = {
      id: `qm-host-${(r.hostRows?.length ?? 0) + 1}`, message: text, words: text, status: 'parked',
      enqueuedAt: nowISO(), sentBy: 'person', sessionId: LANE_SESSION_ID, onHost: true,
    }
    r.hostRows = [...(r.hostRows || []), row]
    console.log(`[stub] replica host keeps ${row.id}`)
    return json(res, 200, { ok: true, id: row.id, edits: r.hostRowEdits || 0 })
  }
  if (p === '/__stub/session-blip' && req.method === 'POST') {
    const ms = Math.max(0, Number(url.searchParams.get('ms') || 1300))
    const fromAttach = url.searchParams.get('from') === 'attach'
    if (r.bridgeUp) {
      r.bridgeUp = false
      replicaEmit('bridge-offline', {})
    }
    if (fromAttach) r.blipOnAttachMs = ms
    else replicaBlipReturn(ms)
    console.log(`[stub] replica bridge blip ${ms}ms${fromAttach ? ' from the next attach' : ''}`)
    return json(res, 200, { ok: true, ms, fromAttach })
  }
  if (p === '/__stub/session-state' && req.method === 'GET') {
    return json(res, 200, {
      honor: r.honor, bridgeUp: r.bridgeUp, ring: r.ring.length, lastId: r.seq,
      attaches: r.attaches, posts: r.posts, banked: r.banked, delivered: r.delivered,
      transcriptRows: r.transcript.length,
      tailReads: r.tailReads ?? [],
      pageReads: r.pageReads ?? [],
      // The session's first text row as its cell shows it: its first words, markup and tags off.
      firstProbe: firstProbe(r.transcript),
      transcriptTexts: r.transcript.filter((m) => m.role === 'user').map((m) => m.text),
      openStreams: replicaConns().length,
    })
  }
  return notFound(res, `unknown session replica control ${p}`)
}

// ── Session lifecycle response ownership (SessionStreamStormUITests) ───────

let holdSessionLifecycle = false
let sessionLifecycleSeq = 0
let sessionLifecycleRequests = []
const pendingSessionLifecycle = new Map()

function resetSessionLifecycle() {
  for (const { res } of pendingSessionLifecycle.values()) res.destroy()
  pendingSessionLifecycle.clear()
  holdSessionLifecycle = false
  sessionLifecycleSeq = 0
  sessionLifecycleRequests = []
}

function sessionLifecycleState() {
  return {
    holding: holdSessionLifecycle,
    pending: [...pendingSessionLifecycle.keys()],
    requests: sessionLifecycleRequests,
  }
}

function releaseSessionLifecycle(id) {
  const pending = pendingSessionLifecycle.get(id)
  if (!pending) return false
  pendingSessionLifecycle.delete(id)
  const { res, entry } = pending
  entry.released = true
  entry.releasedAt = nowISO()
  if (!res.destroyed && !res.writableEnded) {
    // This is the accepted HTTP success, not a client-side test callback.
    json(res, 202, entry.result)
    entry.responseWritten = true
  }
  console.log(`[stub] session lifecycle release ${id} clientClosed=${entry.clientClosed} written=${entry.responseWritten}`)
  return true
}

function answerSessionLifecycleControl(req, res, url) {
  if (req.method === 'GET') return json(res, 200, sessionLifecycleState())
  if (req.method !== 'POST') return notFound(res, 'session lifecycle control requires GET or POST')
  const mode = url.searchParams.get('mode')
  if (mode === 'hold') {
    holdSessionLifecycle = true
    return json(res, 200, sessionLifecycleState())
  }
  if (mode === 'release') {
    const rawId = url.searchParams.get('id')
    const ids = rawId === null ? [...pendingSessionLifecycle.keys()] : [Number(rawId)]
    if (ids.some((id) => !pendingSessionLifecycle.has(id))) {
      return json(res, 404, { ok: false, message: 'no such pending lifecycle response' })
    }
    const released = ids.filter(releaseSessionLifecycle)
    holdSessionLifecycle = false
    return json(res, 200, { ...sessionLifecycleState(), released })
  }
  return json(res, 400, { ok: false, message: 'mode must be hold or release' })
}

function answerSessionLifecycle(p, req, res) {
  if (!workSession || req.method !== 'POST') return false
  const base = `/api/v1/sessions/${LANE_SESSION_ID}`
  const action = p === `${base}/restart` ? 'restart' : p === `${base}/retry` ? 'retry' : null
  if (action === null) return false
  // Exact SessionRestarted / SessionRetried fields from ModelsWave1.swift.
  const result = action === 'restart'
    ? { status: 'restarted', sessionId: LANE_SESSION_ID, pendingMessages: 0 }
    : { status: 'reconnected', sessionId: LANE_SESSION_ID, taskId: WORK_TASK_ID,
        oldSessionId: null, restoredMessages: 0 }
  const entry = {
    id: ++sessionLifecycleSeq, action, acceptedAt: nowISO(), result,
    clientClosed: false, released: false, responseWritten: false,
  }
  sessionLifecycleRequests.push(entry)
  pendingSessionLifecycle.set(entry.id, { res, entry })
  res.on('close', () => {
    if (!entry.responseWritten) entry.clientClosed = true
    // Keep the accepted success until release, including when cancellation
    // closed the socket. The test must observe what happened, not lose the race.
  })
  console.log(`[stub] session lifecycle accepted ${entry.id} ${action} held=${holdSessionLifecycle}`)
  if (!holdSessionLifecycle) releaseSessionLifecycle(entry.id)
  return true
}

// ── A staged session turn (SessionMidTurnOrderUITests) ─────────────────────
// The work session's turn moved by the test, step by step, so the page can be
// asserted on with a message sent WHILE commentary is on screen. Frames and rows
// use the field names the phone decodes (SessionConversationStore.process,
// LiveAgentActivity.apply, SessionTranscript.Message), and an attach writes the
// primary's id-less `snapshot` frame first (src/web/routes/session-stream-v1.ts).

const MT_ASK = 'Read the notes and tell me what they say'
const MT_C1 = 'Commentary one: opening the notes file now.'
const MT_C2 = ' Commentary two: the notes list three things.'
const MT_AFTER = 'Answer after your note: here is the summary you asked for.'
const MT_TOOL_ID = 'mt-read-1'
const MT_HALF = 'The build stopped early: the conf'
const MT_WHOLE = 'The build failed because the config file is missing. Add it back and run the build again.'
const MT_KEPT = 'The page is built. The menu opens on a tap and closes on a second one.'
const MT_ADDED = 'I also read the log: every check passed.'
const MT_TOOL_INPUT = 'file_path: notes.md'
const MT_TOOL_RESULT = 'three notes'

let midTurn = null

function resetMidTurn() {
  if (midTurn?.ping) clearInterval(midTurn.ping)
  midTurn = null
}

function midTurnOn() {
  return midTurn !== null && midTurn.generation === generation
}

function midTurnConns() {
  return streams.get(`session:${LANE_SESSION_ID}`) || []
}

function midTurnEmit(event, data) {
  const frame = `id: ${++eventId}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const res of midTurnConns()) {
    try { res.write(frame) } catch { /* a closed stream is cleaned up by its close handler */ }
  }
}

/** A transcript row with the next timestamp of this turn's clock. */
function midTurnRow(row) {
  const m = midTurn
  const timestamp = new Date(m.clockStart + m.clockTick * 1000).toISOString()
  m.clockTick += 1
  // Today's server says who sent every user text row (`sentBy`), which turns the
  // phone's turn folding on; the person's own words are "person".
  const sentBy = row.role === 'user' && !row.kind ? { sentBy: 'person' } : {}
  return { timestamp, ...sentBy, ...row }
}

/** The snapshot an attach writes first. The real buffer's rule
 *  (session-stream-buffer.ts getSnapshot): every block of a running turn is
 *  live (completedLen 0) and all of them are completed once it ended. With
 *  `completedLen=consumed` (set on any step) the blocks the CLI has already
 *  written to the transcript count as completed instead, 3 after `consume`. */
function midTurnSnapshot() {
  const m = midTurn
  const running = ['start', 'consume', 'said', 'goeson'].includes(m.step)
  const liveCompleted = m.completedRule === 'consumed' && m.consumed ? 3 : 0
  const completedLen = running ? liveCompleted : m.blocks.length
  return {
    blocks: m.blocks.map((b) => ({ ...b })),
    isStreaming: running,
    completedLen,
    processStatus: workProcessStatus,
  }
}

function midTurnAttach(req, res) {
  const m = midTurn
  m.attaches.push({ at: nowISO(), lastEventId: req.headers['last-event-id'] ?? null })
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  const snapshot = midTurnSnapshot()
  // Id-less, like the primary's attach frame (`write('snapshot', …)` in onAttach).
  res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`)
  console.log(`[stub] midturn stream attach #${m.attaches.length} step=${m.step} `
    + `blocks=${snapshot.blocks.length} completedLen=${snapshot.completedLen} isStreaming=${snapshot.isStreaming}`)
  const key = `session:${LANE_SESSION_ID}`
  streams.set(key, [...(streams.get(key) || []), res])
  res.on('close', () => streams.set(key, (streams.get(key) || []).filter((x) => x !== res)))
}

/** The staged-turn routes of the work session, or false when the mode is off. */
function answerMidTurn(p, req, res, raw) {
  if (!midTurnOn()) return false
  const m = midTurn
  const base = `/api/v1/sessions/${LANE_SESSION_ID}`
  if (p === `${base}/stream` && req.method === 'GET') return midTurnAttach(req, res), true
  if (p === `${base}/transcript` && req.method === 'GET') {
    return json(res, 200, {
      sessionId: LANE_SESSION_ID, exportedAt: nowISO(), truncated: false, messages: m.transcript,
    }), true
  }
  if (p === `${base}/messages` && req.method === 'POST') {
    let body = {}
    try { body = JSON.parse(raw || '{}') } catch { /* answered with a minted id */ }
    const messageId = typeof body.messageId === 'string' && body.messageId
      ? body.messageId : `qm-stub-mt-${m.posts.length + 1}`
    const text = String(body.text ?? '')
    m.posts.push({ at: nowISO(), messageId, text })
    console.log(`[stub] midturn message POST ${messageId} ${JSON.stringify(text)}`)
    return json(res, 202, { messageId }), true
  }
  return false
}

function midTurnState() {
  if (!midTurnOn()) return { on: false, step: null, posts: [], transcript: [], attaches: [] }
  const m = midTurn
  return {
    on: true, step: m.step, posts: m.posts, transcript: m.transcript, attaches: m.attaches,
    openStreams: midTurnConns().length, completedRule: m.completedRule, snapshot: midTurnSnapshot(),
  }
}

function answerMidTurnControl(req, res, url) {
  if (req.method === 'GET') return json(res, 200, midTurnState())
  if (req.method !== 'POST') return notFound(res, 'midturn control requires GET or POST')
  const step = url.searchParams.get('step')
  const rule = url.searchParams.get('completedLen')
  if (rule !== null && !['real', 'consumed'].includes(rule)) {
    return json(res, 400, { ok: false, message: 'completedLen must be real or consumed' })
  }
  if (step === 'start' || step === 'said') {
    resetMidTurn()
    midTurn = {
      generation, step, kind: url.searchParams.get('kind') || 'held', posts: [], attaches: [], consumed: false,
      completedRule: rule || 'real',
      // A fixed clock for this turn's rows: one second apart, in the recent past.
      clockStart: Date.now() - 120_000, clockTick: 0,
      transcript: [],
      blocks: [],
      ping: null,
    }
    const m = midTurn
    m.transcript.push(midTurnRow({ role: 'user', text: MT_ASK }))
    // The real server pings an open stream every 25 s; the client's stall
    // watchdog counts on it while a staged step waits for the test.
    m.ping = setInterval(() => {
      for (const r of midTurnConns()) { try { r.write(': ping\n\n') } catch { /* closed */ } }
    }, 20_000)
    m.ping.unref?.()
    workProcessStatus = 'running'
    midTurnEmit('turn-start', {})
    midTurnEmit('status', { processStatus: 'running' })
    if (step === 'said') {
      const words = m.kind === 'cut' ? MT_HALF : MT_KEPT
      midTurnEmit('text-delta', { delta: words })
      m.blocks.push({ type: 'text', content: words, msgId: 'mt-said', stays: true })
      return json(res, 200, { ok: true, ...midTurnState() })
    }
    midTurnEmit('text-delta', { delta: MT_C1 })
    m.blocks.push({ type: 'text', content: MT_C1 })
    midTurnEmit('tool', { name: 'Read', detail: 'notes.md', toolUseId: MT_TOOL_ID, inputPreview: MT_TOOL_INPUT })
    m.blocks.push({ type: 'tool_call', name: 'Read', status: 'calling' })
    midTurnEmit('tool-result', { toolUseId: MT_TOOL_ID, resultPreview: MT_TOOL_RESULT })
    m.blocks[m.blocks.length - 1].status = 'done'
    midTurnEmit('text-delta', { delta: MT_C2 })
    m.blocks.push({ type: 'text', content: MT_C2 })
    console.log(`[stub] midturn start: ${midTurnConns().length} open stream(s)`)
    return json(res, 200, { ok: true, ...midTurnState() })
  }
  if (!midTurnOn()) return json(res, 409, { ok: false, message: 'midturn mode is off (step=start first)' })
  const m = midTurn
  if (rule !== null) m.completedRule = rule
  if (step === 'goeson') {
    m.step = 'goeson'
    if (m.kind === 'cut') {
      midTurnEmit('text-delta', { delta: `\n\n${MT_WHOLE}` })
      m.blocks.push({ type: 'text', content: MT_WHOLE, msgId: 'mt-next' })
    } else {
      midTurnEmit('tool', { name: 'Read', detail: 'notes.md', toolUseId: MT_TOOL_ID, inputPreview: MT_TOOL_INPUT })
      midTurnEmit('tool-result', { toolUseId: MT_TOOL_ID, resultPreview: MT_TOOL_RESULT })
      midTurnEmit('text-delta', { delta: MT_ADDED })
      m.blocks.push({ type: 'tool_call', name: 'Read', status: 'done' }, { type: 'text', content: MT_ADDED, msgId: 'mt-next' })
    }
    return json(res, 200, { ok: true, ...midTurnState() })
  }
  if (step === 'settled') {
    m.transcript.push(midTurnRow({ role: 'assistant', text: m.kind === 'cut' ? MT_HALF : MT_KEPT }))
    if (m.kind === 'cut') m.transcript.push(midTurnRow({ role: 'assistant', text: MT_WHOLE, opensTurn: true }))
    else {
      m.transcript.push(midTurnRow({
        role: 'assistant', kind: 'tool', text: 'Read', detail: 'notes.md', toolUseId: MT_TOOL_ID, opensTurn: true,
        inputPreview: MT_TOOL_INPUT, resultPreview: MT_TOOL_RESULT,
      }))
      m.transcript.push(midTurnRow({ role: 'assistant', text: MT_ADDED }))
    }
    m.step = 'settled'
    workProcessStatus = 'idle'
    midTurnEmit('turn-end', {})
    midTurnEmit('status', { processStatus: 'idle' })
    return json(res, 200, { ok: true, ...midTurnState() })
  }
  if (step === 'consume') {
    // The CLI takes the queued messages: what it said so far is written first,
    // then the user rows, in the order they were posted.
    m.transcript.push(midTurnRow({ role: 'assistant', text: MT_C1 }))
    m.transcript.push(midTurnRow({
      role: 'assistant', kind: 'tool', text: 'Read', detail: 'notes.md',
      inputPreview: MT_TOOL_INPUT, resultPreview: MT_TOOL_RESULT,
    }))
    m.transcript.push(midTurnRow({ role: 'assistant', text: MT_C2.trim() }))
    for (const post of m.posts) m.transcript.push(midTurnRow({ role: 'user', text: post.text }))
    m.consumed = true
    m.step = 'consume'
    midTurnEmit('text-delta', { delta: MT_AFTER })
    m.blocks.push({ type: 'text', content: MT_AFTER })
    console.log(`[stub] midturn consume: ${m.posts.length} message(s) taken`)
    return json(res, 200, { ok: true, ...midTurnState() })
  }
  if (step === 'end') {
    m.transcript.push(midTurnRow({ role: 'assistant', text: MT_AFTER }))
    m.step = 'end'
    workProcessStatus = 'idle'
    midTurnEmit('turn-end', {})
    midTurnEmit('status', { processStatus: 'idle' })
    console.log('[stub] midturn end')
    return json(res, 200, { ok: true, ...midTurnState() })
  }
  if (step === 'drop') {
    let dropped = 0
    for (const r of midTurnConns()) { r.end(); dropped += 1 }
    console.log(`[stub] midturn dropped ${dropped} work-session stream(s)`)
    return json(res, 200, { ok: true, dropped })
  }
  return json(res, 400, { ok: false, message: 'step must be start, consume, end, drop, said, goeson or settled' })
}

// ── Human inbox (seeded from the parity fixture) ────────────────────────────

const INBOX_FIXTURE = new URL('../../../tests/fixtures/inbox-parity/letters.json', import.meta.url)
/** The fixture's own clock (`NOW` in tests/web/inbox-ios-parity.test.ts). */
const INBOX_FIXTURE_NOW = 1_800_000_000_000

function seedInbox({ allRead = false } = {}) {
  const fixture = JSON.parse(fs.readFileSync(INBOX_FIXTURE, 'utf8'))
  // Moved onto the real clock so "3 min ago" reads as it will on a phone, and
  // so the 5-minute decision grace the phone applies is measured against now.
  const shift = Date.now() - INBOX_FIXTURE_NOW
  const moved = (v) => (typeof v === 'number' ? v + shift : v)
  inboxLetters = fixture.letters.map((l) => ({
    ...l,
    createdAt: moved(l.createdAt),
    ...(l.readAt !== undefined ? { readAt: moved(l.readAt) } : {}),
    ...(l.answered ? { answered: { ...l.answered, at: moved(l.answered.at) } } : {}),
    // Everything read ten minutes ago: past the decision grace, so every state
    // filter is empty while All still lists 40 letters.
    ...(allRead ? { read: true, readAt: Date.now() - 10 * 60_000 } : {}),
  }))
  return inboxLetters.length
}

/** Same order as core/human-inbox/store.ts sortLetters. */
function sortedLetters(list) {
  return [...list].sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt
    return b.id.localeCompare(a.id)
  })
}

function inboxList(archived) {
  return {
    // A seeded long body is the detail's, never the list's.
    letters: sortedLetters(inboxLetters.filter((l) => !!l.archived === archived))
      .map(({ longBody: _longBody, ...envelope }) => envelope),
    unreadCount: inboxLetters.filter((l) => !l.archived && !l.read).length,
  }
}

function addInboxLetter(type) {
  inboxAdded += 1
  const letter = {
    id: `lt-stub-new-${generation}-${inboxAdded}`,
    subject: `New letter ${inboxAdded}: the overnight import finished and needs a look`,
    type, bodyFormat: 'markdown',
    textPreview: 'Arrived while the list was open.',
    sender: { sessionId: 'sess-stub-new', sessionTitle: 'Overnight import', host: 'devbox' },
    createdAt: Date.now(), read: false, pinned: false, archived: false,
    ...(type === 'action_required'
      ? { actions: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }
      : {}),
  }
  inboxLetters.push(letter)
  return letter
}

/** Delays (ms) for the next letter detail and inbox list answers, one per GET
 *  (`/__stub/letter-reply-detail-delay?ms=a,b&list=c`). */
let letterDetailDelays = []
let inboxListDelays = []

/** Routes for /api/v1/human-inbox/*. Returns true when it answered. */
function answerInbox(p, req, res, raw, url) {
  if (p === '/api/v1/human-inbox' && req.method === 'GET') {
    const archived = url.searchParams.get('archived') === '1' || url.searchParams.get('archived') === 'true'
    // The list as it is NOW, sent after the next queued delay.
    const payload = inboxList(archived)
    const delay = inboxListDelays.shift() ?? 0
    if (delay > 0) {
      console.log(`[stub] inbox list (${payload.letters.length} letters) held ${delay}ms`)
      setTimeout(() => { if (!res.writableEnded) json(res, 200, payload) }, delay)
    } else {
      json(res, 200, payload)
    }
    return true
  }
  const one = p.match(/^\/api\/v1\/human-inbox\/([^/]+)$/)
  if (one && req.method === 'GET') {
    const letter = inboxLetters.find((l) => l.id === decodeURIComponent(one[1]))
    if (!letter) { notFound(res, 'no such letter'); return true }
    const { longBody, ...envelope } = letter
    // The letter as it is NOW, sent after the next queued delay: a slow answer
    // carries what the server read when it was asked, as a real one does.
    const payload = {
      letter: { ...envelope, thread: [...(letter.thread || [])], body: longBody ?? `# ${letter.subject}\n\nThis is the body of ${letter.id}.` },
    }
    const delay = letterDetailDelays.shift() ?? 0
    if (delay > 0) {
      console.log(`[stub] letter detail ${letter.id} (${payload.letter.thread.length} turns) held ${delay}ms`)
      setTimeout(() => { if (!res.writableEnded) json(res, 200, payload) }, delay)
    } else {
      json(res, 200, payload)
    }
    return true
  }
  const write = p.match(/^\/api\/v1\/human-inbox\/([^/]+)\/(read|pin|archive)$/)
  if (write && req.method === 'POST') {
    const letter = inboxLetters.find((l) => l.id === decodeURIComponent(write[1]))
    if (!letter) { notFound(res, 'no such letter'); return true }
    let payload = {}
    try { payload = JSON.parse(raw || '{}') } catch { /* answered as an empty body */ }
    if (write[2] === 'read') {
      if (inboxReadFailures > 0) {
        inboxReadFailures -= 1
        console.log(`[stub] inbox read write REFUSED ${inboxReadFailStatus} (${inboxReadFailures} more)`)
        // Exactly the replica's answer while the Mac's bridge is down.
        json(res, inboxReadFailStatus, {
          error: { code: 'bridge_offline', message: 'The primary is not connected to this companion right now.' },
        })
        return true
      }
      const read = payload.read === true
      // Same rule as the store's setReadFlag: an unchanged flag keeps its time.
      if (!!letter.read !== read) { letter.read = read; letter.readAt = Date.now() }
      console.log(`[stub] inbox read WRITE ${letter.id} → ${read}`)
    } else if (write[2] === 'pin') {
      letter.pinned = payload.pinned === true
    } else {
      letter.archived = payload.archived === true
    }
    json(res, 200, { letter })
    return true
  }
  return false
}

// ── Letter replies + voice (LetterReplyUITests) ─────────────────────────────
//   POST /__stub/letter-reply?seed=1 → three letters join the inbox:
//          lt-stub-reply-a  from the work session (`sess-stub-lane`, task
//                           `task-stub-work`), stamped taskTitle "Seed list
//                           check-in". Turn /__stub/work-session?on=1 on too and
//                           the phone's tasks store knows that task as "Stub work
//                           task", and the session page opens.
//          lt-stub-reply-b  a second letter, for leaving and coming back.
//          lt-stub-reply-c  from a session nobody knows, no task title.
//        It also resets this section's modes.
//   POST /__stub/letter-reply-mode?delivery=D[&fail=F&count=N] → how the next
//        POST /human-inbox/:id/human-reply answers.
//          delivery  queued | deferred | skipped | failed (default queued): the
//                    status recorded on the turn and returned, as the real
//                    route does (src/core/human-inbox/letter-ops.ts).
//          fail      503      answer 503 bridge_offline (no bridge), record nothing
//                             (after delayMs, when set, so a Retry stays on its
//                             way long enough to watch)
//                    504none  the CURRENT server's 504, which it sends only when
//                             NOTHING was recorded (the write outlasted the
//                             deadline): record nothing, answer 504 `timeout`
//                             after delayMs (default 12000)
//                    timeout  record the turn but never answer (the phone's
//                             request times out; a retry with the same
//                             clientId must find the turn already there)
//                    hang     record nothing and never answer
//                    504      an OLDER server at its 12s route deadline: record
//                             the turn with NO delivery, answer 504 `timeout`
//                             after delayMs (default 12000), and write the
//                             delivery settleMs (default 20000) after recording
//                    202      the CURRENT server when the delivery outlasts the
//                             route budget: record the turn with a `pending`
//                             delivery, answer 202 `{letter, delivery:{status:
//                             'pending'}}` after delayMs (default 0), and write
//                             the outcome settleMs after recording
//          count     how many requests the failure applies to (default 1).
//          delayMs   answer every later reply this long after recording it (a
//                    slow relay), so the phone waits with the words in flight.
//          settleMs  504 / 202 only: when the delivery outcome is written.
//          hold      settle | answer: the outcome (504 / 202) or the answer to
//                    the next replies waits for /__stub/letter-reply-release
//                    instead of a clock, so a test sees the in-between state
//                    however slow the machine is. A guard lets one go by itself
//                    after 40s, under the app's 45s request timeout, and logs it.
//   POST /__stub/letter-reply-release → writes every held outcome and sends every
//        held answer (`hold` above), waiting up to 15s for one to arrive (the
//        app's "Sending" shows before its request reaches the stub), and ends
//        the hold. Answers `{released: N}`.
//   POST /__stub/letter-reply-mark?name=N → logs `[mark] N <epoch seconds>`, to cut a screen
//        recording of a run at the moment a test acted.
//   POST /__stub/letter-reply-skew?ms=M → the server's clock for recorded human
//        turns runs M ms off the phone's (negative = behind): the time a reply is
//        recorded at is not the phone's send time, so ordering by clock shows.
//        Reset by /__stub/letter-reply.
//   POST /__stub/letter-reply-reads?fail=N → the next N reads of a seeded
//        letter (GET /human-inbox/lt-stub-reply-*) answer 503 bridge_offline, so a
//        reply whose answer was lost stays unconfirmed. fail=0 turns it off.
//   POST /__stub/letter-reply-thread?id=I&n=N → letter I (default b) gains N
//        agent/human exchanges, each human turn recorded with a clientId and a
//        queued delivery: a letter taller than the screen whose newest reply
//        already has a status line.
//   POST /__stub/letter-reply-long?id=I&n=N[&sections=S] → letter I (default b)
//        becomes a daily-digest-sized html document (S sections, default 60)
//        with N exchanges under it (as letter-reply-thread) and one rich agent
//        turn: the long-thread case.
//   POST /__stub/letter-reply-detail-delay?ms=A,B[&list=C] → the next letter detail
//        answers come A, B ms late (the next inbox list answers C ms late), each
//        carrying the letter as it was when asked: a slow pull under load.
//   POST /__stub/letter-reply-agent?id=I&text=T → the agent answers in letter I's
//        thread now (seen by the reader on its next re-read, e.g. a pull).
//   GET  /__stub/letter-reply-state → every human-reply POST this generation
//        (clientId, text, outcome), every decision answer, and each seeded
//        letter's thread.
//   POST /api/v1/human-inbox/:id/answer → the real route's shape
//        (letter-ops.ts answerLetterAndDeliver): 409 once answered, 400 for an
//        unknown action, else the answer is threaded as a human turn with a
//        queued delivery.
//   POST /__stub/stt?mode=ok|unavailable|empty[&text=T] → what
//        POST /api/v1/stt/{transcribe,recordings/:id/transcribe} answers. `ok` returns T (default below).
//        `unavailable` is the real route's 503 stt_unavailable.
// The cloud companion's words when there is no bridge to the Mac at all
// (src/web/routes/bridge-offline-copy.ts): the case that provably sent nothing.
const NO_BRIDGE_SENTENCE = 'No live bridge to the primary box. Your primary box (Mac) is asleep or offline.'
// The real route's deadline answer (src/web/routes/human-inbox-v1.ts guard()).
const DEADLINE_SENTENCE = 'POST /human-inbox/:id/human-reply did not finish in 12000ms. Try again.'
const REPLY_TASK_ID = 'task-stub-work'
const REPLY_SESSION_ID = 'sess-stub-lane'
// Mixed English and Chinese test data ("then send me the results"), escaped.
const STT_DEFAULT_TEXT = 'and please rerun the tests \u7136\u540e\u628a\u7ed3\u679c\u53d1\u7ed9\u6211'
let letterReply = freshLetterReply()
/** Responses held open by `fail=timeout|hang`, ended on reset so nothing leaks. */
const heldReplyResponses = new Set()
/** What `hold` keeps waiting for /__stub/letter-reply-release. */
let heldReleases = []
/** The longest a held answer waits: under the app's 45s request timeout. */
const HOLD_GUARD_MS = 40_000

/** Hold `run` for the release, or for the guard if the release never comes. */
function holdForRelease(run, what) {
  let done = false
  const once = () => { if (!done) { done = true; run() } }
  heldReleases.push(once)
  const timer = setTimeout(() => {
    settleTimers.delete(timer)
    if (done) return
    console.log(`[stub] HOLD GUARD: ${what} released after ${HOLD_GUARD_MS}ms without /__stub/letter-reply-release`)
    heldReleases = heldReleases.filter((r) => r !== once)
    once()
  }, HOLD_GUARD_MS)
  settleTimers.add(timer)
}
/** Delivery outcomes still to be written (`fail=504|202`), cleared on reset. */
const settleTimers = new Set()

function freshLetterReply() {
  return {
    delivery: 'queued', fail: 'none', failCount: 0, delayMs: 0, settleMs: 20_000, skewMs: 0, posts: [], hold: 'none',
    sttMode: 'ok', sttText: STT_DEFAULT_TEXT, sttCalls: 0, takes: new Map(), readFailCount: 0, reads: 0, answers: [],
  }
}

function resetLetterReply() {
  letterDetailDelays = []
  inboxListDelays = []
  for (const res of heldReplyResponses) { try { res.destroy() } catch { /* already gone */ } }
  heldReplyResponses.clear()
  for (const t of settleTimers) clearTimeout(t)
  settleTimers.clear()
  heldReleases = []
  letterReply = freshLetterReply()
}

function seedReplyLetters() {
  const now = Date.now()
  inboxLetters = inboxLetters.filter((l) => !l.id.startsWith('lt-stub-reply-'))
  inboxLetters.push(
    {
      id: 'lt-stub-reply-a', subject: 'Seed list check-in: three items need your read', type: 'review',
      bodyFormat: 'markdown', textPreview: 'The draft is ready. Three items need your read before Friday.',
      sender: {
        sessionId: REPLY_SESSION_ID, sessionTitle: 'Seed list check-in', taskId: REPLY_TASK_ID,
        taskTitle: 'Seed list check-in', host: '',
      },
      createdAt: now - 3 * 60_000, read: false, pinned: true, archived: false,
      thread: [{ from: 'agent', text: 'I drafted the summary. Tell me what to change.', at: now - 2 * 60_000 }],
    },
    {
      id: 'lt-stub-reply-b', subject: 'Weekly digest is ready', type: 'info', bodyFormat: 'markdown',
      textPreview: 'Seven things happened this week.',
      sender: { sessionId: REPLY_SESSION_ID, sessionTitle: 'Weekly digest', taskId: REPLY_TASK_ID, host: '' },
      createdAt: now - 4 * 60_000, read: false, pinned: true, archived: false, thread: [],
    },
    {
      id: 'lt-stub-reply-c', subject: 'A note from a session nobody tracks', type: 'info', bodyFormat: 'markdown',
      textPreview: 'Sent by a session this phone has never seen.',
      sender: { sessionId: 'sess-stub-unknown', host: '' },
      createdAt: now - 5 * 60_000, read: false, pinned: true, archived: false, thread: [],
    },
  )
}

function deliveryFor(status, sessionId) {
  const reason = { deferred: 'origin_awaiting_permission', skipped: 'origin_session_gone', failed: 'timeout' }[status]
  return { status, ...(reason ? { reason } : {}), sessionId }
}

function answerLetterReplyControl(p, req, res, url) {
  if (p === '/__stub/letter-reply' && req.method === 'POST') {
    resetLetterReply()
    seedReplyLetters()
    console.log('[stub] letter-reply letters seeded')
    return json(res, 200, { ok: true, ids: ['lt-stub-reply-a', 'lt-stub-reply-b', 'lt-stub-reply-c'] })
  }
  if (p === '/__stub/letter-reply-release' && req.method === 'POST') {
    const started = Date.now()
    const release = () => {
      if (heldReleases.length === 0 && Date.now() - started < 15_000) return setTimeout(release, 100)
      const released = heldReleases
      heldReleases = []
      letterReply.hold = 'none'
      for (const run of released) run()
      console.log(`[stub] letter replies released ${released.length} after ${Date.now() - started}ms`)
      json(res, 200, { ok: true, released: released.length })
    }
    release()
    return
  }
  if (p === '/__stub/letter-reply-mode' && req.method === 'POST') {
    const delivery = url.searchParams.get('delivery') || 'queued'
    const fail = url.searchParams.get('fail') || 'none'
    if (!['queued', 'deferred', 'skipped', 'failed'].includes(delivery)) return json(res, 400, { ok: false, message: `unknown delivery ${delivery}` })
    if (!['none', '503', 'timeout', 'hang', '504', '202', '504none'].includes(fail)) return json(res, 400, { ok: false, message: `unknown fail ${fail}` })
    letterReply.delivery = delivery
    letterReply.fail = fail
    letterReply.failCount = fail === 'none' ? 0 : Math.max(1, Number(url.searchParams.get('count') || 1))
    letterReply.delayMs = Math.min(30_000, Math.max(0, Number(url.searchParams.get('delayMs') || 0)))
    letterReply.settleMs = Math.min(120_000, Math.max(0, Number(url.searchParams.get('settleMs') || 20_000)))
    const hold = url.searchParams.get('hold') || 'none'
    if (!['none', 'settle', 'answer'].includes(hold)) return json(res, 400, { ok: false, message: `unknown hold ${hold}` })
    letterReply.hold = hold
    console.log(`[stub] letter replies → delivery=${delivery} fail=${fail} x${letterReply.failCount} delay=${letterReply.delayMs}ms`)
    return json(res, 200, { ok: true, delivery, fail, count: letterReply.failCount, delayMs: letterReply.delayMs })
  }
  if (p === '/__stub/letter-reply-detail-delay' && req.method === 'POST') {
    const parse = (v) => (v || '').split(',').filter(Boolean).map((x) => Math.min(60_000, Math.max(0, Number(x) || 0)))
    letterDetailDelays = parse(url.searchParams.get('ms'))
    inboxListDelays = parse(url.searchParams.get('list'))
    console.log(`[stub] letter detail delays → ${letterDetailDelays.join(',') || 'none'}, inbox list → ${inboxListDelays.join(',') || 'none'}`)
    return json(res, 200, { ok: true, delays: letterDetailDelays, list: inboxListDelays })
  }
  if (p === '/__stub/letter-reply-mark' && req.method === 'POST') {
    // A UI test's timestamp in the stub log (epoch seconds), so a screen
    // recording of the run can be cut at the moment the test acted.
    const at = Date.now() / 1000
    console.log(`[mark] ${url.searchParams.get('name') || 'mark'} ${at.toFixed(3)}`)
    return json(res, 200, { ok: true, at })
  }
  if (p === '/__stub/letter-reply-skew' && req.method === 'POST') {
    letterReply.skewMs = Math.max(-3_600_000, Math.min(3_600_000, Number(url.searchParams.get('ms') || 0)))
    console.log(`[stub] server clock skew ${letterReply.skewMs}ms`)
    return json(res, 200, { ok: true, skewMs: letterReply.skewMs })
  }
  if (p === '/__stub/letter-reply-reads' && req.method === 'POST') {
    letterReply.readFailCount = Math.max(0, Number(url.searchParams.get('fail') || 0))
    console.log(`[stub] letter reads → fail x${letterReply.readFailCount}`)
    return json(res, 200, { ok: true, fail: letterReply.readFailCount })
  }
  if (p === '/__stub/letter-reply-long' && req.method === 'POST') {
    const id = url.searchParams.get('id') || 'lt-stub-reply-b'
    const letter = inboxLetters.find((l) => l.id === id)
    if (!letter) return json(res, 404, { ok: false, message: `no letter ${id}` })
    const count = Math.max(1, Math.min(60, Number(url.searchParams.get('sections') || 60)))
    const sections = Array.from({ length: count }, (_, i) =>
      `<h3>Section ${i + 1}</h3><p>${'A long digest paragraph that goes on for a while. '.repeat(12)}</p>`).join('')
    letter.bodyFormat = 'html'
    letter.longBody = `<h1>${letter.subject}</h1>${sections}`
    letter.thread = []
    const n = Math.max(1, Math.min(20, Number(url.searchParams.get('n') || 12)))
    const base = Date.now() - (n + 1) * 120_000
    for (let i = 0; i < n; i++) {
      letter.thread.push({
        from: 'agent', at: base + i * 120_000,
        text: `Agent note ${i + 1}: ${'I looked at the item again and here is what changed. '.repeat(i % 4 + 1)}`,
      })
      const at = base + i * 120_000 + 60_000
      letter.thread.push({
        from: 'human', at, clientId: `rp-long-${i + 1}`,
        text: `Reply ${i + 1}: thanks, please keep going. \u8c22\u8c22\u3002`,
        delivery: { status: 'queued', sessionId: letter.sender?.sessionId, at: at + 1_000 },
      })
    }
    letter.thread.push({
      from: 'agent', at: Date.now() - 50_000, text: 'Summary of the findings.',
      bodyFormat: 'markdown', body: `### Summary\n\n${'- one finding with its detail\n'.repeat(10)}`,
    })
    letter.thread.push({ from: 'agent', at: Date.now() - 30_000, text: 'Newest agent note: all of it is done.' })
    console.log(`[stub] letter-reply long: ${letter.thread.length} turns on ${id}`)
    return json(res, 200, { ok: true, turns: letter.thread.length })
  }
  if (p === '/__stub/letter-reply-agent' && req.method === 'POST') {
    const id = url.searchParams.get('id') || 'lt-stub-reply-b'
    const letter = inboxLetters.find((l) => l.id === id)
    if (!letter) return json(res, 404, { ok: false, message: `no letter ${id}` })
    letter.thread = letter.thread || []
    letter.thread.push({ from: 'agent', at: Date.now(), text: url.searchParams.get('text') || 'A new agent note.' })
    console.log(`[stub] letter-reply agent turn on ${id} (${letter.thread.length} turns)`)
    return json(res, 200, { ok: true, turns: letter.thread.length })
  }
  if (p === '/__stub/letter-reply-thread' && req.method === 'POST') {
    const id = url.searchParams.get('id') || 'lt-stub-reply-b'
    const n = Math.max(1, Math.min(20, Number(url.searchParams.get('n') || 6)))
    const letter = inboxLetters.find((l) => l.id === id)
    if (!letter) return json(res, 404, { ok: false, message: `no letter ${id}` })
    letter.thread = letter.thread || []
    const base = Date.now() - n * 120_000
    for (let i = 0; i < n; i++) {
      // "This is note N." and "Thanks, looks right." in Chinese, escaped.
      letter.thread.push({
        from: 'agent', at: base + i * 120_000,
        text: `Agent note ${i + 1}: I looked at item ${i + 1} and pushed a fix. \u8fd9\u662f\u7b2c ${i + 1} \u6761\u8bf4\u660e\u3002`,
      })
      const at = base + i * 120_000 + 60_000
      letter.thread.push({
        from: 'human', at, clientId: `rp-seeded-${i + 1}`,
        text: `Reply ${i + 1}: thanks, looks right. \u8c22\u8c22\uff0c\u770b\u8d77\u6765\u6ca1\u95ee\u9898\u3002`,
        delivery: { status: 'queued', sessionId: letter.sender?.sessionId, at: at + 1_000 },
      })
    }
    console.log(`[stub] letter-reply thread: ${n} exchanges on ${id}`)
    return json(res, 200, { ok: true, turns: letter.thread.length })
  }
  if (p === '/__stub/letter-reply-state' && req.method === 'GET') {
    return json(res, 200, {
      posts: letterReply.posts,
      answers: letterReply.answers,
      reads: letterReply.reads,
      sttCalls: letterReply.sttCalls,
      letters: inboxLetters.filter((l) => l.id.startsWith('lt-stub-reply-')).map((l) => ({ id: l.id, thread: l.thread || [] })),
    })
  }
  if (p === '/__stub/stt' && req.method === 'POST') {
    const mode = url.searchParams.get('mode') || 'ok'
    if (!['ok', 'unavailable', 'empty'].includes(mode)) return json(res, 400, { ok: false, message: `unknown stt mode ${mode}` })
    letterReply.sttMode = mode
    letterReply.sttText = url.searchParams.get('text') || STT_DEFAULT_TEXT
    console.log(`[stub] stt → ${mode}`)
    return json(res, 200, { ok: true, mode })
  }
  return notFound(res, `unknown letter-reply control ${p}`)
}

/** POST /api/v1/human-inbox/:id/{human-reply,answer}, POST /api/v1/stt/transcribe,
 *  and a seeded letter's read while `letter-reply-reads` makes it fail. */
function answerLetterReply(p, req, res, raw) {
  const read = p.match(/^\/api\/v1\/human-inbox\/(lt-stub-reply-[^/]+)$/)
  if (read && req.method === 'GET') {
    letterReply.reads += 1
    if (letterReply.readFailCount > 0) {
      letterReply.readFailCount -= 1
      console.log(`[stub] letter read REFUSED ${read[1]} (${letterReply.readFailCount} more)`)
      json(res, 503, { error: { code: 'bridge_offline', message: NO_BRIDGE_SENTENCE } })
      return true
    }
    return false // the inbox section answers it
  }
  const decided = p.match(/^\/api\/v1\/human-inbox\/([^/]+)\/answer$/)
  if (decided && req.method === 'POST') {
    const letter = inboxLetters.find((l) => l.id === decodeURIComponent(decided[1]))
    if (!letter) { notFound(res, 'no such letter'); return true }
    let payload = {}
    try { payload = JSON.parse(raw || '{}') } catch { /* answered as an empty body */ }
    letterReply.answers.push({ id: letter.id, actionId: payload.actionId ?? null, freeText: payload.freeText ?? null })
    if (letter.answered) {
      json(res, 409, { error: { code: 'conflict', message: `Letter ${letter.id} was already answered (${letter.answered.actionId})` } })
      return true
    }
    const action = (letter.actions || []).find((a) => a.id === payload.actionId)
    if (!action) { json(res, 400, { error: { code: 'bad_request', message: `Unknown actionId: ${payload.actionId}` } }); return true }
    const at = Date.now()
    const note = String(payload.freeText || '').trim()
    letter.answered = { actionId: action.id, label: action.label, at, ...(note ? { freeText: note } : {}) }
    const delivery = deliveryFor('queued', letter.sender?.sessionId)
    letter.thread = letter.thread || []
    // The store joins the choice and the note; a colon here, not its dash.
    letter.thread.push({ from: 'human', text: note ? `${action.label}: ${note}` : action.label, at, delivery: { ...delivery, at } })
    letter.read = true
    letter.readAt = at
    letter.archived = false
    console.log(`[stub] answer ${letter.id} ${action.id} note=${JSON.stringify(note)}`)
    json(res, 200, { letter: { ...letter, body: `# ${letter.subject}\n\nThis is the body of ${letter.id}.` }, delivery })
    return true
  }
  // A take goes up in chunks, is committed, then heard (src/web/routes/voice-archive-v1.ts).
  const take = p.match(/^\/api\/v1\/stt\/recordings\/([^/]+)\/(chunks|commit|text)$/)
  if (take && req.method === 'POST') {
    const id = decodeURIComponent(take[1])
    let sent = {}
    try { sent = JSON.parse(raw || '{}') } catch { /* answered as an empty body */ }
    const saved = letterReply.takes.get(id) ?? { id, createdAt: nowISO(), format: 'wav', audioSizeBytes: 0, state: 'uploading', primarySaved: true }
    for (const key of ['createdAt', 'format', 'audioSizeBytes', 'text']) if (sent[key] != null) saved[key] = sent[key]
    if (take[2] !== 'chunks') saved.state = 'saved'
    letterReply.takes.set(id, saved)
    json(res, 200, saved)
    return true
  }
  const heard = p.match(/^\/api\/v1\/stt\/recordings\/([^/]+)\/transcribe$/)
  if ((heard || p === '/api/v1/stt/transcribe') && req.method === 'POST') {
    letterReply.sttCalls += 1
    if (letterReply.sttMode === 'unavailable') {
      // The real route's answer when no engine is reachable (src/web/routes/stt-v1.ts).
      json(res, 503, { error: { code: 'stt_unavailable', message: 'No speech engine is reachable right now' } })
    } else {
      json(res, 200, { text: letterReply.sttMode === 'empty' ? '' : letterReply.sttText, ...(heard ? { recordingId: decodeURIComponent(heard[1]), primarySaved: true } : {}) })
    }
    return true
  }
  const m = p.match(/^\/api\/v1\/human-inbox\/([^/]+)\/human-reply$/)
  if (!m || req.method !== 'POST') return false
  const letter = inboxLetters.find((l) => l.id === decodeURIComponent(m[1]))
  if (!letter) { notFound(res, 'no such letter'); return true }
  let payload = {}
  try { payload = JSON.parse(raw || '{}') } catch { /* answered as an empty body */ }
  const text = String(payload.text ?? '').trim()
  const clientId = typeof payload.clientId === 'string' ? payload.clientId : undefined
  const post = { at: nowISO(), clientId: clientId ?? null, text, outcome: '' }
  letterReply.posts.push(post)
  if (!text) { post.outcome = '400'; json(res, 400, { error: { code: 'bad_request', message: 'text is required' } }); return true }

  const failing = letterReply.failCount > 0 ? letterReply.fail : 'none'
  if (failing !== 'none') letterReply.failCount -= 1
  if (failing === '503' || failing === 'hang') {
    post.outcome = failing
    console.log(`[stub] human-reply ${failing} (${letterReply.failCount} more)`)
    if (failing === '503') {
      const refuse = () => {
        if (res.destroyed || res.writableEnded) return
        heldReplyResponses.delete(res)
        json(res, 503, { error: { code: 'bridge_offline', message: NO_BRIDGE_SENTENCE } })
      }
      if (letterReply.delayMs > 0) {
        heldReplyResponses.add(res)
        res.on('close', () => heldReplyResponses.delete(res))
        setTimeout(refuse, letterReply.delayMs)
      } else refuse()
    } else {
      heldReplyResponses.add(res)
      res.on('close', () => heldReplyResponses.delete(res))
    }
    return true
  }

  if (failing === '504' || failing === '202') return answerSlowDelivery(res, letter, text, clientId, post, failing)
  if (failing === '504none') {
    post.outcome = '504:nothing-recorded'
    console.log(`[stub] human-reply 504 with nothing recorded (${letterReply.failCount} more)`)
    heldReplyResponses.add(res)
    res.on('close', () => heldReplyResponses.delete(res))
    setTimeout(() => {
      if (res.destroyed || res.writableEnded) return
      heldReplyResponses.delete(res)
      json(res, 504, { error: { code: 'timeout', message: DEADLINE_SENTENCE } })
    }, letterReply.delayMs || 12_000)
    return true
  }

  // Record exactly as the real store does: one turn per clientId, and a repeat of
  // a FAILED delivery is the retry.
  letter.thread = letter.thread || []
  const sessionId = letter.sender?.sessionId
  let turn = clientId ? letter.thread.find((t) => t.from === 'human' && t.clientId === clientId) : undefined
  let delivery
  if (turn) {
    if (turn.delivery?.status === 'failed') turn.delivery = { ...deliveryFor(letterReply.delivery, sessionId), at: Date.now() }
    delivery = deliveryFor(turn.delivery?.status ?? letterReply.delivery, sessionId)
    post.outcome = `duplicate:${delivery.status}`
  } else {
    delivery = deliveryFor(letterReply.delivery, sessionId)
    const at = Date.now() + letterReply.skewMs
    turn = { from: 'human', text, at, ...(clientId ? { clientId } : {}), delivery: { ...delivery, at } }
    letter.thread.push(turn)
    letter.read = true
    letter.readAt = Date.now()
    post.outcome = `recorded:${delivery.status}`
  }
  console.log(`[stub] human-reply ${post.outcome} clientId=${clientId} text=${JSON.stringify(text)}`)
  if (failing === 'timeout') {
    post.outcome += ':unanswered'
    heldReplyResponses.add(res)
    res.on('close', () => heldReplyResponses.delete(res))
    return true
  }
  const answer = () => json(res, 200, {
    letter: { ...letter, body: `# ${letter.subject}\n\nThis is the body of ${letter.id}.` },
    delivery,
  })
  if (letterReply.delayMs > 0 || letterReply.hold === 'answer') {
    // Held like the failure modes, so a reset ends it rather than answering late.
    heldReplyResponses.add(res)
    res.on('close', () => heldReplyResponses.delete(res))
    const release = () => {
      if (res.destroyed || res.writableEnded) return
      heldReplyResponses.delete(res)
      post.answeredAt = nowISO()
      answer()
    }
    if (letterReply.hold === 'answer') holdForRelease(release, `answer to ${clientId}`)
    else setTimeout(release, letterReply.delayMs)
    return true
  }
  answer()
  return true
}

/**
 * A reply whose delivery outlasts the route (see `fail=504|202` above). The turn
 * is threaded at once; its outcome is written `settleMs` later, so a phone that
 * re-reads the letter sees it change from "no outcome yet" to the outcome.
 */
function answerSlowDelivery(res, letter, text, clientId, post, mode) {
  letter.thread = letter.thread || []
  const sessionId = letter.sender?.sessionId
  let turn = clientId ? letter.thread.find((t) => t.from === 'human' && t.clientId === clientId) : undefined
  if (turn) {
    post.outcome = `duplicate:${turn.delivery?.status ?? 'no-delivery'}`
  } else {
    const at = Date.now() + letterReply.skewMs
    turn = {
      from: 'human', text, at, ...(clientId ? { clientId } : {}),
      ...(mode === '202' ? { delivery: { status: 'pending', at } } : {}),
    }
    letter.thread.push(turn)
    letter.read = true
    letter.readAt = at
    post.outcome = mode === '202' ? 'recorded:pending:202' : 'recorded:no-delivery:504'
    const settled = turn
    const settle = () => {
      settled.delivery = { ...deliveryFor(letterReply.delivery, sessionId), at: Date.now() }
      console.log(`[stub] human-reply delivery settled clientId=${clientId} → ${settled.delivery.status}`)
    }
    if (letterReply.hold === 'settle') holdForRelease(settle, `outcome of ${clientId}`)
    else {
      const timer = setTimeout(() => { settleTimers.delete(timer); settle() }, letterReply.settleMs)
      settleTimers.add(timer)
    }
  }
  console.log(`[stub] human-reply ${post.outcome} clientId=${clientId} text=${JSON.stringify(text)}`)
  const final = turn.delivery && turn.delivery.status !== 'pending'
  const answer = () => {
    if (final) {
      json(res, 200, { letter: replyLetter(letter), delivery: deliveryFor(turn.delivery.status, sessionId) })
    } else if (mode === '202') {
      json(res, 202, { letter: replyLetter(letter), delivery: { status: 'pending' } })
    } else {
      json(res, 504, { error: { code: 'timeout', message: DEADLINE_SENTENCE } })
    }
    post.answeredAt = nowISO()
  }
  const wait = final ? 0 : (letterReply.delayMs || (mode === '504' ? 12_000 : 0))
  if (wait === 0) { answer(); return true }
  heldReplyResponses.add(res)
  res.on('close', () => heldReplyResponses.delete(res))
  setTimeout(() => {
    if (res.destroyed || res.writableEnded) return
    heldReplyResponses.delete(res)
    answer()
  }, wait)
  return true
}

function replyLetter(letter) {
  return { ...letter, body: `# ${letter.subject}\n\nThis is the body of ${letter.id}.` }
}

// ── Saved messages (SavedMessagesUITests) ────────────────────────────────────
// The lane session's saved store, shaped like src/core/sessions/saved-messages.ts and
// answered like src/web/routes/session-saved-v1.ts (see /__stub/saved in the header).

/** null = /api/v1/config is not served; true/false = the value of `chat_save_for_later`. */
let savedFlag = null
/** The lane session's saved messages: { id, text, createdAt, updatedAt, version, claim? }. */
let savedItems = []
/** Deleted ones, still offered back (Undo): id → { item }. */
let savedRemoved = new Map()
let savedLastCreated = 0
let savedMinted = 0
const SAVED_CLAIM_TTL_MS = 2 * 60_000

function resetSaved() {
  focusSpace = null
  savedFlag = null
  savedItems = []
  savedRemoved = new Map()
  savedLastCreated = 0
  savedMinted = 0
}

function savedView(m) {
  const sending = m.claim && Date.now() - m.claim.at < SAVED_CLAIM_TTL_MS
  return {
    id: m.id, text: m.text, createdAt: m.createdAt, updatedAt: m.updatedAt, version: m.version,
    ...(sending ? { sending: true } : {}),
  }
}

function savedRefusal(res, code, message, item) {
  return json(res, code === 'invalid' ? 400 : 409, { error: { code, message }, ...(item ? { item: savedView(item) } : {}) })
}

/** null = focus spaces are off (404, as before); '' = on and in none; else the space the person is in. */
let focusSpace = null

/** The saved-message routes and the flags' config, or false when the path is not one. */
function answerSaved(p, req, res, raw) {
  if (p === '/api/v1/focus-spaces' && req.method === 'GET' && focusSpace !== null) {
    // The real shape (src/web/routes/focus-spaces-v1.ts), reduced to what the app reads.
    const spaces = [{ id: 'fs-stub', name: 'Prep', projects: [], tasks: ['task-stub-work'], apps: {} }]
    const active = focusSpace
      ? { spaceId: focusSpace, name: 'Prep', scope: { projects: [], tasks: ['task-stub-work'] }, since: Date.now(), by: 'person' }
      : null
    return json(res, 200, { spaces, active }), true
  }
  if (p === '/api/v1/config' && req.method === 'GET' && (savedFlag !== null || focusSpace !== null)) {
    // The real shape (src/web/routes/console-v1.ts), reduced to what the app reads.
    return json(res, 200, {
      config: { user: {}, experimental: { chat_save_for_later: savedFlag ?? false, focus_workspace: focusSpace !== null } },
      cloud: false, processNice: 0, memory: { rssMb: 0, heapUsedMb: 0, uptimeSec: 0 },
    }), true
  }
  let body = {}
  try { body = JSON.parse(raw || '{}') } catch { /* an empty body */ }
  if (p === `/api/v1/sessions/${LANE_SESSION_ID}/messages` && req.method === 'POST' && savedFlag === true) {
    // A send that carries a saved message's claim removes it when accepted (settleSentSaved).
    const claim = body.savedClaim
    if (claim && typeof claim.id === 'string' && typeof claim.token === 'string') {
      const m = savedItems.find((x) => x.id === claim.id)
      if (m && m.claim?.token === claim.token) savedItems = savedItems.filter((x) => x !== m)
    }
    return json(res, 202, { messageId: typeof body.messageId === 'string' ? body.messageId : `qm-stub-saved-${Date.now()}` }), true
  }
  const match = p.match(/^\/api\/v1\/sessions\/([^/]+)\/saved(?:\/([^/]+)(?:\/(restore|claim|release))?)?$/)
  if (!match || decodeURIComponent(match[1]) !== LANE_SESSION_ID) return false
  const id = match[2] ? decodeURIComponent(match[2]) : null
  const action = match[3] || null
  const now = Date.now()
  const live = (m) => !!m.claim && now - m.claim.at < SAVED_CLAIM_TTL_MS
  const bad = (message) => json(res, 400, { error: { code: 'bad_request', message } })
  const wordsOf = (v) => (typeof v === 'string' && v.trim() ? v : null)
  const sorted = () => savedItems.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  const GONE = 'This saved message was removed (on another device?)'
  if (id === null) {
    if (req.method === 'GET') return json(res, 200, { items: sorted().map(savedView) }), true
    if (req.method !== 'POST') return false
    const text = wordsOf(body.text)
    if (text === null) return bad('Nothing to save'), true
    const clientId = typeof body.clientId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.clientId) ? body.clientId : null
    const sid = `sv-${clientId ?? `stub-${++savedMinted}-${now}`}`
    const same = savedItems.find((m) => m.id === sid)
    if (same) return json(res, 201, { item: savedView(same) }), true
    savedLastCreated = Math.max(now, savedLastCreated + 1)
    const item = { id: sid, text, createdAt: savedLastCreated, updatedAt: savedLastCreated, version: 1 }
    savedItems.push(item)
    return json(res, 201, { item: savedView(item) }), true
  }
  const m = savedItems.find((x) => x.id === id)
  if (req.method === 'PATCH' && action === null) {
    if (!m) return savedRefusal(res, 'gone', GONE), true
    const text = wordsOf(body.text)
    if (text === null) return bad('Nothing to save'), true
    if (typeof body.version !== 'number') return bad('version is required'), true
    if (live(m)) return savedRefusal(res, 'sending', 'It is being sent', m), true
    delete m.claim
    if (body.version !== m.version) return savedRefusal(res, 'changed', 'It was changed on another device: this is the newer version', m), true
    if (m.text !== text) { m.text = text; m.updatedAt = Date.now(); m.version += 1 }
    return json(res, 200, { item: savedView(m) }), true
  }
  if (req.method === 'DELETE' && action === null) {
    const token = queryToken(req)
    if (!m) return savedRefusal(res, 'gone', GONE), true
    if (!token && live(m)) return savedRefusal(res, 'sending', 'It is being sent', m), true
    if (token && m.claim?.token !== token) return savedRefusal(res, 'changed', 'Another device holds it now', m), true
    savedItems = savedItems.filter((x) => x !== m)
    if (!token) savedRemoved.set(m.id, { item: { ...m, claim: undefined } })
    return json(res, 200, { item: savedView(m) }), true
  }
  if (req.method === 'POST' && action === 'restore') {
    if (m) return json(res, 200, { item: savedView(m) }), true
    const gone = savedRemoved.get(id)
    if (!gone) return savedRefusal(res, 'gone', 'It can no longer be put back'), true
    savedRemoved.delete(id)
    const { claim: _claim, ...item } = gone.item
    savedItems.push(item)
    return json(res, 200, { item: savedView(item) }), true
  }
  if (req.method === 'POST' && action === 'claim') {
    const token = typeof body.token === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.token) ? body.token : ''
    if (!token) return bad('token is required'), true
    if (typeof body.version !== 'number') return bad('version is required'), true
    if (!m) return savedRefusal(res, 'gone', GONE), true
    if (m.claim?.token === token) { m.claim.at = now; return json(res, 200, { item: savedView(m) }), true }
    if (live(m)) return savedRefusal(res, 'sending', 'It is being sent from another device', m), true
    if (body.version !== m.version) return savedRefusal(res, 'changed', 'It was changed on another device: check the newer version', m), true
    m.claim = { token, at: now }
    return json(res, 200, { item: savedView(m) }), true
  }
  if (req.method === 'POST' && action === 'release') {
    if (!m) return savedRefusal(res, 'gone', GONE), true
    if (m.claim?.token === body.token) delete m.claim
    return json(res, 200, { item: savedView(m) }), true
  }
  return false
}

/** The `token` query of a request, or ''. */
function queryToken(req) {
  return new URL(req.url, 'http://127.0.0.1').searchParams.get('token') || ''
}

// ── Routing ──────────────────────────────────────────────────────────────────

/** Buffers, never a concatenated string: one of these bodies is PNG bytes, and
 *  string concatenation would replace every invalid UTF-8 sequence in it. */
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

// ── The pinned board (BoardOrderParityUITests) ───────────────────────────────
//   POST /__stub/board?seed=pinned-tier-order[&as=primary|replica|old-replica]
//        → the Tasks board serves the neutral 71-pin board of
//          tests/fixtures/pinned-tier-order/cases.json with the server split the
//          web test pinned in expected.json: GET /tasks, /focus/tasks,
//          /focus/tiers, /tasks/groups and /ordering. `as` is who answers:
//            primary      the Mac (the default)
//            replica      a current companion: rows carry no group_id, and the
//                         folders and project order come from the primary's push
//            old-replica  a companion from before that push: no group_id, no
//                         folders, an empty project order
//        Per GENERATION, like everything else: the next /__stub/reset turns it off.
//   GET  /__stub/board-expected?view=<tier>/<project|custom>/all
//        → { ids }: the order the Mac's home panel draws for that view (from
//          expected.json), or for `old-replica` the order the phone owes the
//          user without folders or a project order (projects where their first
//          open row appears, rows in pin order).
const BOARD_DIR = new URL('../../../tests/fixtures/pinned-tier-order/', import.meta.url)
let pinnedBoard = null
let pinnedBoardGeneration = -1

function boardOn() {
  return pinnedBoard !== null && pinnedBoardGeneration === generation
}

function seedPinnedBoard(as) {
  const cases = JSON.parse(fs.readFileSync(new URL('cases.json', BOARD_DIR), 'utf8'))
  const expected = JSON.parse(fs.readFileSync(new URL('expected.json', BOARD_DIR), 'utf8'))
  const replicaRows = as !== 'primary'
  pinnedBoard = {
    as,
    // A replica's rows come from the slim projection, which carries no group_id.
    tasks: cases.board.tasks.map((t) => {
      if (!replicaRows) return t
      const { group_id: _dropped, ...rest } = t
      return rest
    }),
    tiers: cases.board.customTiers,
    groups: as === 'old-replica' ? [] : cases.board.groups,
    projects: as === 'old-replica' ? [] : cases.board.projectOrder,
    split: expected.board.split,
    views: expected.board.views,
  }
  pinnedBoardGeneration = generation
}

function tierIds(split, tier) {
  if (tier === 'satellite') {
    const joined = new Set([...(split.satellite_tasks ?? []), ...(split.wait_tasks ?? []), ...(split.backlog_tasks ?? [])])
    return split.pinned_tasks.filter(id => joined.has(id))
  }
  if (['focus', 'backlog', 'wait'].includes(tier)) return split[`${tier}_tasks`] ?? []
  return split.custom_tier_tasks?.[tier] ?? []
}

function boardExpected(view) {
  const [tier, mode, date] = view.split('/')
  if (pinnedBoard.as !== 'old-replica') return pinnedBoard.views[view]?.ids ?? null
  if (date !== 'all' || tier === 'all') return null
  const byId = new Map(pinnedBoard.tasks.map((t) => [t.id, t]))
  const open = tierIds(pinnedBoard.split, tier).filter((id) => {
    const t = byId.get(id)
    return t && t.status !== 'done' && t.phase !== 'COMPLETE'
  })
  if (mode === 'custom') return open
  const projects = []
  for (const id of open) {
    const project = byId.get(id).project || ''
    if (!projects.includes(project)) projects.push(project)
  }
  return projects.flatMap((project) => open.filter((id) => (byId.get(id).project || '') === project))
}

function answerPinnedBoardControl(p, req, res, url) {
  if (p === '/__stub/board' && req.method === 'POST') {
    const seed = url.searchParams.get('seed')
    const as = url.searchParams.get('as') || 'primary'
    if (seed !== 'pinned-tier-order') return json(res, 400, { ok: false, message: `unknown seed ${seed}` })
    if (!['primary', 'replica', 'old-replica'].includes(as)) return json(res, 400, { ok: false, message: `unknown as ${as}` })
    seedPinnedBoard(as)
    console.log(`[stub] pinned board on (${as}): ${pinnedBoard.tasks.length} tasks`)
    return json(res, 200, { ok: true, as, tasks: pinnedBoard.tasks.length })
  }
  if (p === '/__stub/board-expected' && req.method === 'GET') {
    if (!boardOn()) return json(res, 409, { ok: false, message: 'the pinned board is not seeded' })
    const ids = boardExpected(url.searchParams.get('view') || '')
    if (!ids) return json(res, 404, { ok: false, message: 'no such view' })
    return json(res, 200, { ids })
  }
  return notFound(res, `unknown control endpoint ${p}`)
}

/** The board routes, or false when the board is not seeded or the path is not one. */
function answerPinnedBoard(p, req, res) {
  if (!boardOn() || req.method !== 'GET') return false
  if (p === '/api/v1/tasks') return json(res, 200, { tasks: pinnedBoard.tasks, syncedAt: nowISO() }), true
  if (p === '/api/v1/focus/tasks') return json(res, 200, pinnedBoard.split), true
  if (p === '/api/v1/focus/tiers') return json(res, 200, { tiers: pinnedBoard.tiers }), true
  if (p === '/api/v1/tasks/groups') return json(res, 200, { groups: pinnedBoard.groups }), true
  if (p === '/api/v1/ordering') return json(res, 200, { projects: pinnedBoard.projects }), true
  return false
}

/** What gets recorded for a body. Deliberately NOT the raw body: an image send
 *  carries megabytes of base64 and the evidence file has to stay readable. */
/** Echo the app's own composer-pill log lines (menu opened/closed, a tap
 *  dropped, a switch written) to this process's console, so the ORDER of the
 *  UIKit menu edges and the taps is on record next to the wire log. Uploads are
 *  batched (every 45s and on foreground), so lines arrive late but carry the
 *  app's own timestamps. */
// ── The model sheet's Cost, Speed and Details (ModelSheetFoldsUITests) ──────
// The record fields and the cost payload the real routes answer
// (src/core/types.ts SessionTurnSpeed, src/core/usage/session-cost.ts
// getSessionCostFacts), with the numbers of the approved design.

const SHEET_SPEED = {
  ttftMs: 2563, generationMs: 573, outputTokens: 137, messages: 1, model: 'openai.gpt-6.1-sol[xhigh]',
  inFlight: false, inFlightChars: 0, inFlightMs: 0, inFlightVisibleMs: 0, durationMs: 52910,
  tokenScope: 'last-call', final: true,
}
// The session's average on its model (src/core/sessions/speed-totals.ts), keyed as the meter keys a
// Claude Code turn: 12,800 tokens over 100 s in 42 turns, 128 tok/s.
const SHEET_SPEED_TOTALS = { 'claude-fable-5-1': { outputTokens: 12800, generationMs: 100000, turns: 42, lastAt: 1 } }

function answerModelSheetFacts(p, req, res) {
  if (req.method !== 'GET') return false
  const base = `/api/v1/sessions/${LANE_SESSION_ID}`
  if (p === base) {
    const now = nowISO()
    return json(res, 200, {
      session: {
        claudeSessionId: LANE_SESSION_ID, process_status: 'idle', title: 'Stub lane session', host: '', cwd: '/stub',
        startedAt: now, lastActiveAt: now, messageCount: 4, model: laneModel ?? FULL_CATALOG.current,
        mode: laneMode, engine: 'claude', lastTurnSpeed: SHEET_SPEED, speedTotals: SHEET_SPEED_TOTALS, contextTokens: 767600, modelMaxWindow: 828400,
      },
      pendingPermissions: [],
    }), true
  }
  if (p === `${base}/cost`) {
    if (modelSheetCost === 'missing') return notFound(res, `stub does not serve GET ${p}`), true
    return json(res, 200, {
      cost: {
        sessionId: LANE_SESSION_ID, engine: 'claude', source: 'claude-transcript', status: 'priced',
        totalUsd: 123.45, responses: 1000, unpricedResponses: 0,
        models: [{ model: 'claude-fable-5-1', speed: 'standard', responses: 1000, costUsd: 123.45, unpricedResponses: 0 }],
        firstAt: '2026-01-01T00:00:00.000Z', lastAt: '2026-01-02T00:00:00.000Z', apiDurationMs: 3_600_000,
        prices: { source: 'litellm' },
      },
      budget: null,
    }), true
  }
  return false
}

function printComposerLogLines(req, body) {
  try {
    const raw = req.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(body) : body
    const parsed = JSON.parse(raw.toString('utf8'))
    for (const line of parsed.lines || []) {
      const entry = typeof line === 'string' ? JSON.parse(line) : line
      if (/^composer (model|effort)|^letter read |^open letter re-read/.test(entry.message || '')) {
        const meta = Object.entries(entry).filter(([k]) => k.startsWith('m_')).map(([k, v]) => `${k.slice(2)}=${v}`)
        console.log(`[stub] app-log ${entry.ts} ${entry.message} ${meta.join(' ')}`)
      }
    }
  } catch { /* the log echo is evidence, not a dependency */ }
}

function summarize(raw) {
  if (!raw) return {}
  try {
    const body = JSON.parse(raw)
    const out = {}
    if (typeof body.text === 'string') out.text = body.text
    if (Array.isArray(body.images)) out.imageCount = body.images.length
    if (typeof body.agentId === 'string') out.agentId = body.agentId
    if (body.savedClaim && typeof body.savedClaim === 'object') out.savedClaim = body.savedClaim
    if (typeof body.title === 'string') out.title = body.title
    if (typeof body.model === 'string') out.model = body.model
    if (typeof body.effort === 'string') out.effort = body.effort
    // A send written during a turn goes into that turn (`join: true`, api-v1.md).
    // Recorded so a test can tell it from a POST that starts a new turn.
    if (body.join === true) out.join = true
    return out
  } catch {
    return { bodyBytes: Buffer.byteLength(raw) }
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const p = url.pathname
  const body = req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT'
    ? await readBody(req)
    : Buffer.alloc(0)
  const raw = p === '/__stub/screenshot' ? '' : body.toString('utf8')

  // The control plane is never recorded: it is the test talking to its own
  // fixture, and mixing it into the wire log would muddy exactly the evidence
  // the log exists to give ("what did the APP send, and when").
  if (p.startsWith('/__stub/')) {
    if (p === '/__stub/reset' && req.method === 'POST') {
      const g = resetAll()
      console.log(`[stub] reset → generation ${g}`)
      return json(res, 200, { ok: true, generation: g })
    }
    if (p === '/__stub/finish-turn' && req.method === 'POST') {
      const turnId = finishHeldTurn()
      console.log(`[stub] finish-turn → ${turnId ?? 'no turn held'}`)
      return json(res, 200, { ok: true, finished: turnId })
    }
    if (p === '/__stub/state') {
      return json(res, 200, {
        generation,
        turnHeld: heldTurn ? heldTurn.turnId : null,
        conversations,
        messagePosts: records
          .filter((r) => r.method === 'POST' && /\/messages$/.test(r.path))
          .map((r) => ({ seq: r.seq, at: r.at, path: r.path, text: r.text, join: r.join === true })),
        history,
        requestCount: records.length,
      })
    }
    if (p === '/__stub/requests') return json(res, 200, records)
    // The chat holds one message that names files of many types (stub-files.mjs).
    if (p === '/__stub/files' && req.method === 'POST') {
      history.push({ id: `m${history.length + 1}`, role: 'assistant', text: filesMessage(), createdAt: nowISO() })
      // The app starts on a new chat unless it was left in a listed one: the test launches it with this id.
      const conversationId = `conv-stub-${generation}-files`
      conversations.unshift({ id: conversationId, title: 'Files', updatedAt: nowISO(), messageCount: history.length })
      return json(res, 200, { ok: true, conversationId })
    }
    if (p === '/__stub/write-delay' && req.method === 'POST') {
      laneWriteDelayMs = Math.max(0, Number(url.searchParams.get('ms') || 0))
      console.log(`[stub] lane writes answer after ${laneWriteDelayMs}ms`)
      return json(res, 200, { ok: true, ms: laneWriteDelayMs })
    }
    if (p === '/__stub/lane' && req.method === 'POST') {
      const m = url.searchParams.get('model')
      const e = url.searchParams.get('effort')
      if (m) laneModel = m
      if (e) laneEffort = e === 'none' ? NO_EFFORT : e
      console.log(`[stub] lane current → model=${laneModel} effort=${String(e)}`)
      return json(res, 200, { ok: true })
    }
    if (p === '/__stub/model-sheet' && req.method === 'POST') {
      modelSheetCost = url.searchParams.get('cost') === 'missing' ? 'missing' : 'ok'
      console.log(`[stub] model sheet cost route → ${modelSheetCost}`)
      return json(res, 200, { ok: true, cost: modelSheetCost })
    }
    if (p === '/__stub/work-session' && req.method === 'POST') {
      workSession = url.searchParams.get('on') === '1'
      workTaskMode = url.searchParams.get('taskMode') || 'live'
      workSecond = url.searchParams.get('second') === '1'
      for (const letter of inboxLetters.filter((l) => l.id === 'lt-stub-reply-a')) {
        letter.taskRefs = [WORK_TASK_ID]
        if (workTaskMode === 'long-title') letter.sender.taskTitle = workTask().title
      }
      console.log(`[stub] work session ${workSession ? 'on' : 'off'}`)
      return json(res, 200, { ok: true, on: workSession })
    }
    if (p === '/__stub/focus' && req.method === 'POST') {
      focusSpace = url.searchParams.get('space') ?? ''
      console.log(`[stub] focus space → ${focusSpace || 'none'}`)
      return json(res, 200, { ok: true, space: focusSpace })
    }
    if (p === '/__stub/saved') {
      if (req.method === 'POST') {
        const on = url.searchParams.get('on')
        if (on !== '1' && on !== '0') return json(res, 400, { ok: false, message: 'on=1 or on=0' })
        savedFlag = on === '1'
        console.log(`[stub] chat_save_for_later → ${savedFlag}`)
        return json(res, 200, { ok: true, flag: savedFlag })
      }
      return json(res, 200, {
        flag: savedFlag, items: savedItems.map(savedView), removed: [...savedRemoved.keys()],
      })
    }
    if (p === '/__stub/board' || p === '/__stub/board-expected') return answerPinnedBoardControl(p, req, res, url)
    if (p === '/__stub/midturn') return answerMidTurnControl(req, res, url)
    if (p === '/__stub/session-lifecycle') return answerSessionLifecycleControl(req, res, url)
    if (p.startsWith('/__stub/session-')) return answerSessionReplicaControl(p, req, res, url)
    if (p === '/__stub/drop-streams' && req.method === 'POST') {
      let dropped = 0
      for (const list of streams.values()) for (const r of list) { r.end(); dropped += 1 }
      console.log(`[stub] dropped ${dropped} conversation stream(s)`)
      return json(res, 200, { ok: true, dropped })
    }
    if (p === '/__stub/engine' && req.method === 'POST') {
      const mode = url.searchParams.get('mode') || ''
      if (!ENGINE_MODES.has(mode)) return json(res, 400, { ok: false, message: `unknown mode ${mode}` })
      engineMode = mode
      degradedModel = url.searchParams.get('model') || DEGRADED_MODEL
      console.log(`[stub] engine → ${mode}${mode === 'degraded' ? ` (${degradedModel})` : ''}`)
      return json(res, 200, { ok: true, mode })
    }
    if (p === '/__stub/status' && req.method === 'POST') {
      const mode = url.searchParams.get('mode') || ''
      const cloudChat = url.searchParams.get('cloudChat') || 'absent'
      if (!STATUS_MODES.has(mode)) return json(res, 400, { ok: false, message: `unknown status mode ${mode}` })
      if (!['available', 'unavailable', 'absent'].includes(cloudChat)) {
        return json(res, 400, { ok: false, message: `unknown cloudChat ${cloudChat}` })
      }
      statusMode = mode
      statusCloudChat = cloudChat === 'absent' ? null : cloudChat
      console.log(`[stub] status → ${mode} cloudChat=${cloudChat}`)
      return json(res, 200, { ok: true, mode, cloudChat })
    }
    if (p === '/__stub/answered-by' && req.method === 'POST') {
      const mode = url.searchParams.get('mode') || ''
      if (!ANSWERED_BY_MODES.has(mode)) return json(res, 400, { ok: false, message: `unknown mode ${mode}` })
      answeredByMode = mode
      console.log(`[stub] next turn answered by ${mode}`)
      return json(res, 200, { ok: true, mode })
    }
    if (p === '/__stub/inbox' && req.method === 'POST') {
      if (url.searchParams.get('seed') !== 'parity') return json(res, 400, { ok: false, message: 'seed=parity only' })
      const count = seedInbox({ allRead: url.searchParams.get('allRead') === '1' })
      console.log(`[stub] inbox seeded with ${count} letters`)
      return json(res, 200, { ok: true, count, unreadCount: inboxList(false).unreadCount })
    }
    if (p === '/__stub/inbox-read-fail' && req.method === 'POST') {
      inboxReadFailures = Math.max(0, Number(url.searchParams.get('count') || 0))
      inboxReadFailStatus = Number(url.searchParams.get('status') || 503)
      console.log(`[stub] next ${inboxReadFailures} inbox read write(s) fail with ${inboxReadFailStatus}`)
      return json(res, 200, { ok: true, count: inboxReadFailures, status: inboxReadFailStatus })
    }
    if (p === '/__stub/inbox-add' && req.method === 'POST') {
      const letter = addInboxLetter(url.searchParams.get('type') || 'review')
      console.log(`[stub] inbox letter arrived ${letter.id}`)
      return json(res, 200, { ok: true, id: letter.id })
    }
    if (p === '/__stub/offline' && req.method === 'POST') {
      appOffline = url.searchParams.get('on') === '1'
      if (appOffline) for (const list of streams.values()) for (const r of list) r.destroy()
      console.log(`[stub] server ${appOffline ? 'unreachable' : 'reachable'}`)
      return json(res, 200, { ok: true, offline: appOffline })
    }
    if (p.startsWith('/__stub/letter-reply') || p === '/__stub/stt') return answerLetterReplyControl(p, req, res, url)
    if (p === '/__stub/inbox-state' && req.method === 'GET') {
      return json(res, 200, { ...inboxList(false), readFailuresLeft: inboxReadFailures })
    }
    if (p === '/__stub/diag' && req.method === 'POST') {
      // Same reasoning as the screenshot sink: the runner is sandboxed on the
      // simulator, and an accessibility-hierarchy dump is only useful if a human
      // can open it. An XCTAttachment needs xcresult archaeology to read.
      const name = (url.searchParams.get('name') || 'diag')
        .replace(/[^A-Za-z0-9._-]/g, '-')
      const file = path.join(SHOTS_DIR, `${name}${SHOT_SUFFIX}.txt`)
      try {
        fs.mkdirSync(SHOTS_DIR, { recursive: true })
        fs.writeFileSync(file, body)
        console.log(`[stub] diag → ${file} (${body.length} bytes)`)
        return json(res, 200, { ok: true, file, bytes: body.length })
      } catch (err) {
        return json(res, 500, { ok: false, message: err.message })
      }
    }
    if (p === '/__stub/screenshot' && req.method === 'POST') {
      const name = (url.searchParams.get('name') || 'shot')
        .replace(/[^A-Za-z0-9._-]/g, '-')
      const file = path.join(SHOTS_DIR, `${name}${SHOT_SUFFIX}.png`)
      try {
        fs.mkdirSync(SHOTS_DIR, { recursive: true })
        fs.writeFileSync(file, body)
        console.log(`[stub] screenshot → ${file} (${body.length} bytes)`)
        return json(res, 200, { ok: true, file, bytes: body.length })
      } catch (err) {
        console.error(`[stub] screenshot failed: ${err.message}`)
        return json(res, 500, { ok: false, message: err.message })
      }
    }
    return notFound(res, `unknown control endpoint ${p}`)
  }

  record({
    method: req.method, path: p, query: url.search || '', ...summarize(raw),
    ...(req.headers['last-event-id'] !== undefined ? { lastEventId: req.headers['last-event-id'] } : {}),
  })

  if (PROBE) return notFound(res, 'probe mode answers 404 to everything')
  // Unreachable: no status line, no body, the connection just dies.
  if (appOffline) { req.socket.destroy(); return }

  // ── GET /api/v1/status ─────────────────────────────────────────────────────
  if (p === '/api/v1/status' && req.method === 'GET') {
    if (statusMode === 'live') {
      return json(res, 200, {
        mode: 'LIVE', cloud: false, version: '0.0.0-stub', serverTime: nowISO(),
      })
    }
    // A replica's shape (src/web/routes/api-v1.ts): `bridgeHosts` and `cloudChat`
    // are additive, and an older companion sends neither.
    const status = { mode: 'REPLICA', cloud: true, version: '0.0.0-stub', serverTime: nowISO() }
    if (statusMode === 'replica-mac') status.bridgeHosts = [{ hostAlias: '__local__', since: Date.now() - 60_000 }]
    if (statusMode === 'replica-mac-down') status.bridgeHosts = []
    if (statusCloudChat) status.cloudChat = statusCloudChat
    return json(res, 200, status)
  }

  // ── GET /api/v1/agents ─────────────────────────────────────────────────────
  if (p === '/api/v1/agents' && req.method === 'GET') {
    return json(res, 200, [{ id: 'general', name: 'Walnut', isMain: true }])
  }

  // ── Conversations ──────────────────────────────────────────────────────────
  if (p === '/api/v1/conversations' && req.method === 'GET') {
    return json(res, 200, conversations)
  }
  if (p === '/api/v1/conversations' && req.method === 'POST') {
    const id = `conv-stub-${generation}-${conversations.length + 1}`
    conversations.unshift({
      id, title: 'Mid-turn queue', updatedAt: nowISO(), messageCount: 0,
    })
    return json(res, 201, { id })
  }

  const messagesMatch = p.match(/^\/api\/v1\/conversations\/([^/]+)\/messages$/)
  if (messagesMatch && req.method === 'GET') {
    // The whole history, in-flight row included and flagged. The client is the
    // one that decides to withhold an in-flight row from its timeline; a stub
    // that hid it would be testing the stub's judgement instead of the app's.
    return json(res, 200, history)
  }
  if (messagesMatch && req.method === 'POST') {
    const conversationID = decodeURIComponent(messagesMatch[1])
    let body = {}
    try { body = JSON.parse(raw) } catch { /* recorded as bodyBytes above */ }
    if (heldTurn) {
      // Exactly what the real route answers while a turn owns the conversation
      // and cannot take the message now: to a plain POST always, and to a
      // `join: true` POST when the turn has not handed its own message to the CLI
      // yet, is ending, or the server is older than `join` (api-v1.md). So the
      // phone's join goes out mid-turn and is refused here, which is the path
      // where the words wait on the phone for the turn to end; a plain POST
      // while the turn is held is the regression this answer makes visible.
      return json(res, 409, {
        error: { code: 'turn_active', message: 'A turn is already running' },
      })
    }
    history.push({
      id: `m${history.length + 1}`, role: 'user', text: String(body.text ?? ''),
      createdAt: nowISO(),
    })
    const turnId = `turn-stub-${eventId + 1}`
    json(res, 202, { turnId })
    // After the 202, so the client has its accepted answer before the first frame.
    startHeldTurn(conversationID, turnId)
    return
  }

  const streamMatch = p.match(/^\/api\/v1\/conversations\/([^/]+)\/stream$/)
  if (streamMatch && req.method === 'GET') {
    return attachStream(decodeURIComponent(streamMatch[1]), res)
  }

  const stopMatch = p.match(/^\/api\/v1\/conversations\/([^/]+)\/stop$/)
  if (stopMatch && req.method === 'POST') {
    const turnId = finishHeldTurn()
    return json(res, 200, { stopped: turnId != null, questionCancelled: false })
  }

  // ── Everything else the app pokes at on launch ─────────────────────────────
  // Answered with the smallest valid body rather than 404 only where a 404
  // costs something (a retry loop, a visible banner). The probe run is what
  // decided this list; see the header.
  if (answerFiles(p, req, res, url, conversations.some((c) => c.id.endsWith('-files')))) return
  if (answerSaved(p, req, res, raw)) return
  if (answerMidTurn(p, req, res, raw)) return
  if (answerSessionLifecycle(p, req, res)) return
  if (answerSessionReplica(p, req, res, raw)) return
  if (answerWorkSession(p, req, res, raw)) return
  if (answerPinnedBoard(p, req, res)) return
  if (p === '/api/v1/chat/engine' && req.method === 'GET') return answerEngine(res)
  if (answerModelSheetFacts(p, req, res)) return
  const modelOptionsMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/model-options$/)
  if (modelOptionsMatch && req.method === 'GET') {
    if (!servesSession(decodeURIComponent(modelOptionsMatch[1]))) return notFound(res, 'no such session')
    return json(res, 200, {
      ...FULL_CATALOG,
      current: laneModel ?? FULL_CATALOG.current,
      currentEffort: laneEffort === NO_EFFORT ? null : (laneEffort ?? FULL_CATALOG.currentEffort),
    })
  }
  const sessionWriteMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/(model|effort)$/)
  if (sessionWriteMatch && req.method === 'POST') {
    if (decodeURIComponent(sessionWriteMatch[1]) !== LANE_SESSION_ID) return notFound(res, 'no such session')
    let payload = {}
    try { payload = JSON.parse(raw || '{}') } catch { /* answered as an empty body */ }
    if (laneWriteDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, laneWriteDelayMs))
    if (sessionWriteMatch[2] === 'model') {
      laneModel = String(payload.model ?? '')
      console.log(`[stub] lane model WRITE → ${laneModel}`)
      return json(res, 200, { model: laneModel, cliModel: null, appliedLive: true, effectiveModel: laneModel })
    }
    laneEffort = String(payload.effort ?? '')
    console.log(`[stub] lane effort WRITE → ${laneEffort}`)
    return json(res, 200, { effort: laneEffort, appliedLive: true, effectiveEffort: laneEffort })
  }
  // The lane session's provider controls: the real server's Claude shape
  // (`claudeModeControls` in src/core/sessions/session-extras.ts), every mode by
  // the mode registry's labels.
  const controlsMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/controls$/)
  if (controlsMatch && (req.method === 'GET' || req.method === 'POST')) {
    if (!servesSession(decodeURIComponent(controlsMatch[1]))) return notFound(res, 'no such session')
    if (req.method === 'POST') {
      let payload = {}
      try { payload = JSON.parse(raw || '{}') } catch { /* answered as an empty body */ }
      if (payload.id !== 'mode') return json(res, 400, { error: { code: 'bad_request', message: 'Claude sessions only support the mode control' } })
      laneMode = String(payload.value ?? '')
      console.log(`[stub] lane mode WRITE → ${laneMode}`)
    }
    const labels = { plan: 'Plan', default: 'Default', dontAsk: "Don't Ask", accept: 'Accept', auto: 'Auto', bypass: 'Bypass' }
    return json(res, 200, {
      engine: 'claude',
      controls: [{
        id: 'mode', name: 'Mode', type: 'select', currentValue: laneMode,
        options: Object.entries(labels).map(([value, name]) => ({ value, name })),
      }],
    })
  }
  if (p === '/api/v1/client-logs' && req.method === 'POST') {
    printComposerLogLines(req, body)
    return json(res, 200, { ok: true })
  }
  if (p === '/api/v1/devices/self' && req.method === 'POST') return json(res, 200, { ok: true })
  if (p === '/api/v1/time/heartbeats' && req.method === 'POST') return json(res, 200, { ok: true })
  if (answerLetterReply(p, req, res, raw)) return
  // Unseeded, the list is empty exactly as before (`{ letters: [], unreadCount: 0 }`).
  if (answerInbox(p, req, res, raw, url)) return
  if (p === '/api/v1/tasks' && req.method === 'GET') return json(res, 200, { tasks: [] })
  if (p === '/api/v1/sessions' && req.method === 'GET') return json(res, 200, { sessions: [] })
  if (p === '/api/v1/slash-commands' && req.method === 'GET') {
    return json(res, 200, { items: [
      { name: 'review', description: 'Review the change before it lands', source: 'skill', kind: 'skill' },
      { name: 'commit', description: 'Commit the work with a real message', source: 'built-in' },
      { name: 'deploy-check', description: 'Check that the deploy is live', source: 'project' },
    ] })
  }
  if (p === '/api/v1/search' && req.method === 'GET') return json(res, 200, { results: [], tasks: [] })
  if (p === '/api/v1/focus/tasks' && req.method === 'GET') return json(res, 200, { tasks: [] })
  if (p === '/api/v1/events' && req.method === 'GET') {
    // Held open with comments only. TasksStore reconnects with backoff when this
    // closes, and a reconnect storm in the log makes the chat evidence harder to
    // read; no event it could send matters to this test.
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    res.write(': stub\n\n')
    const ping = setInterval(() => res.write(': ping\n\n'), 25000)
    ping.unref?.()
    res.on('close', () => clearInterval(ping))
    return
  }

  return notFound(res, `stub does not serve ${req.method} ${p}`)
})

server.listen(FORCED_PORT, '127.0.0.1', () => {
  const { port } = server.address()
  // The ONE line the runner parses. Keep it first-token-stable.
  console.log(`PORT ${port}`)
  console.log(`[stub] ${PROBE ? 'PROBE (404 to everything)' : 'serving'} on http://127.0.0.1:${port}`)
  console.log(`[stub] recording to ${RECORD_PATH}`)
  resetAll()
})

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (heldTurn) clearInterval(heldTurn.keepalive)
    resetSessionLifecycle()
    for (const list of streams.values()) for (const res of list) res.end()
    server.close(() => process.exit(0))
    // A held SSE response keeps the server from closing on its own.
    setTimeout(() => process.exit(0), 200).unref?.()
  })
}
