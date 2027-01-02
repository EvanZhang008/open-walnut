# Walnut API v1 — Frozen REST+SSE Contract

The `/api/v1` facade is the stable, mobile-facing API surface (the iOS app's
contract). It is **frozen**: changes are additive-only — existing fields,
status codes, and SSE event names never change meaning or disappear.

- Base URL: `http://<host>:3456/api/v1` (LAN) or `https://<your-domain>/api/v1` (cloud).
- Every response carries the header `X-Walnut-API: 1`.
- All timestamps are ISO-8601 strings (UTC).

## Router context preview (additive, 2026-11)

`GET /api/v1/router/context?kind=&account=&message=&version=` keeps its existing
full cached `body` by default. `preview=1`, used by the `router_context` agent
operation, returns `body: { text }` with at most 6000 characters, preferring the
plain-text part and stripping HTML when no text part exists. It adds
`bodyTruncated`, `bodyUnavailableReason` when the body is missing, bounded
`headers.listUnsubscribe` and `headers.bulkHeaders` from the cache, and
`attachmentsTruncated`. Preview history keeps every existing entry and its
owner match (`taskId`, `targetTitle`, `targetOpen`), status, time, subject and
reason, omitting repeated source identities and bounding the text labels. Outside headers are evidence, not proof that a message
needs no action. The source version, access checks, stored original and delivery
reader are unchanged. A preview read never fetches, flags or moves mail.

## Authentication

All endpoints require `Authorization: Bearer <token>`, with one exception: on
a primary (non-cloud) server, a request from the same machine needs none. "Same
machine" means a direct loopback connection with no proxy header
(`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `X-Forwarded-Host`,
`X-Forwarded-Proto`, `Via`), a loopback `Host`, and either no `Origin` or the
server's own (a loopback name on the port the request arrived on). A page from
another site or another local port gets `403`. Private-network callers are not
exempt: a phone on the same Wi-Fi sends the device token its pairing QR carried.
Same policy as the rest of `/api` and the `/ws` upgrade. A reverse proxy in
front of the server must send `X-Forwarded-For`; one that adds no proxy header
looks like a local client. The tunnel port (2026-10) is the exception: while a
tunnel runs (Settings > Phones & Cloud > Open from a browser), the server opens
a second loopback listener for it, and nothing that arrives there counts as
this machine, whatever its headers say.

Primary-mode refusals carry a `code`: `not_paired` (no credential) or
`token_refused` (a credential that is wrong, revoked, or a daemon machine token).

- **Cloud mode** (`WALNUT_CLOUD_MODE=1`): a **device token** obtained through the
  one-time claim flow. See the claim endpoints (implemented in `src/web/routes/setup.ts`):
  - `GET /api/v1/setup/status` → `{ claimed: boolean }` (public)
  - `POST /api/v1/setup/claim` `{ setupToken, deviceName, device? }` → `{ deviceName, token }` (public, one-shot).
    `device` is the claimer's self-report, in the shape `POST /api/v1/devices/self` takes
    (`{ model, os, appVersion }`); a claim whose report says a computer records the claimer
    as the companion's owner, and any other claim records none.
- **Primary mode**: a device token minted on this machine (Settings > Phones &
  Cloud, or `walnut device add <name>`) or a config.yaml `api_keys[]` entry.
  Apple Health (`/health/*`) is the exception: it takes a device token only.
- **A browser sign-in code** (primary mode, 2026-10):
  `POST /api/v1/browser-pair` `{ code, client? }` → `{ token, name, deviceName }`
  (public; `client: "extension"` is the Walnut browser extension, named
  `extension-<hex>`, `deviceName` what Settings shows). The
  person at this machine mints the code (`POST /api/devices/browser-code` →
  `{ code, expiresAt, url?, link? }`; anyone else gets
  `403 person_at_this_machine`): 8 characters shown as `XXXX-XXXX`, any case,
  the hyphen optional, good once and for 10 minutes. `link` is the tunnel's
  address with `#pair=<code>`, which the web console trades on open. A wrong or
  expired code is `400 { error: { code: "invalid_code", message } }`; 10 wrong
  codes a minute from one address are `429 rate_limited`, counted apart from
  token failures. The token is a device token named `browser-<6 hex>`, listed
  and removable like any other. Its `info.deviceName` says what it is, from the
  User-Agent (`iPhone Safari`, `Mac Chrome`); an optional `standalone: true` in
  the body (a Home Screen app) makes a phone's `iPhone Home Screen`. Display only.

Auth failures return `401`; repeated failures are rate-limited per IP (`429`).

## Error shape

All v1 errors use one shape (plus optional endpoint-specific extras):

```json
{ "error": { "code": "not_found", "message": "Conversation not found: conv-…" } }
```

| Code | Status | Meaning |
|---|---|---|
| `bad_request` | 400 | Missing/invalid parameter |
| `not_found` | 404 | Unknown conversation / note |
| `conflict` | 409 | Note hash mismatch / note already exists |
| `turn_active` | 409 | A turn is already running on this conversation |
| `images_need_daemon_upgrade` | 400 | Session-talk images sent via the cloud companion to a host whose daemon predates `image.save` — self-heals on the next primary-box reconnect (auto-deploy) |
| `image_upload_failed` | 400 | Session-talk image save failed on the session's host (daemon refused the payload or the write errored) |
| `files_need_daemon_upgrade` | 400 | `PUT /sessions/:id/uploads/:uploadId`: the session's host runs a daemon without `upload-part-v1` (or, through the companion, without it on its bridge allowlist). Self-heals on the next primary-box reconnect (auto-deploy) |
| `upload_offset_mismatch` | 409 | `PUT /sessions/:id/uploads/:uploadId`: the host holds a different number of bytes than the chunk assumed; `error.received` is where to send from |
| `upload_checksum_mismatch` | 422 | `PUT /sessions/:id/uploads/:uploadId`: the finished file's sha256 differs from the one sent; start again from offset 0 |
| `host_disk_full` | 507 | `PUT /sessions/:id/uploads/:uploadId`: the host cannot hold the rest of the file plus 512 MB |
| `upload_failed` | 502 | `PUT /sessions/:id/uploads/:uploadId`: the host could not write the chunk for another reason (retryable) |
| `session_launch_needs_upgrade` | 400 | Session creation via the cloud companion when the primary's daemon predates the `session.launch` relay — self-heals on the next primary-box reconnect (auto-deploy) |
| `cwd_missing` | 400 | Session creation (`POST /sessions`, additive 2026-11): the folder (`cwd`) is not there on its host. Nothing is created. Extras: `cwd`, `host?`. Before 2026-11 the task was made and its session ended in `error` |
| `session_control_needs_upgrade` | 400 | Any `session.control`-relayed action (model/effort/fork/lifecycle/notifications) via the cloud companion when the primary's daemon OR server predates that action — self-heals on the next primary-box upgrade/reconnect |
| `bridge_offline` | 503 | Cloud companion has no live bridge to the needed host (or the primary's server is disconnected from its daemon) |
| `not_supported_cloud` | 501 | The endpoint cannot run on a cloud REPLICA at all |
| `cron_owner` | 409 | `POST /sessions/:id/terminate` refused: the session owns armed recurring crons — delete them first or pass `force: true` |
| `person_words_kept` | 409 | `DELETE` or `PATCH /sessions/:id/queue/:messageId` of a row that holds words the user typed (`sentBy: person`), asked by any caller but the user himself (a session's `x-walnut-caller-sid`, a script marked as an automation, a browser under automation on this route or on the console's socket: `src/core/sessions/automated-client.ts`): the row stays as he wrote it and goes to the session as his message; `message` says so. The user's own Delete and Edit (the console, the phone, his CLI) and every caller's change of any other row are unchanged (additive, 2026-12-02) |
| `own_session` | 409 | `POST /sessions/:id/terminate` or `/restart` refused: the caller's `x-walnut-caller-sid` is that session (additive, 2026-10-27; a session ends its own work by completing its task) |
| `own_lead` | 409 | Retired 2026-10-27, no longer sent: a session may stop or restart its lead's session, as a person may |
| `main_session` | 409 | Retired 2026-10-27, no longer sent: a session may stop or restart Main's session, as a person may |
| `session_exists` | 409 | `POST /tasks/:id/start` refused: the task already has a live session (`existing_session_id`); message it with `POST /messages` |
| `project_elsewhere` | 409 | `POST /tasks` from a session: `project` names a project other than the caller task's own (and not one the caller leads) that sends its tasks to an outside service (a name with no project yet counts when a plugin claims it), and `user_words` does not quote the user naming it. Nothing is created; the body also carries `callerProject` and `requestedProject` |
| `task_snoozed` | 409 | `POST /human-inbox` from a session: the sender's task or a task in `task_refs` is snoozed (a start date still to come, its own or an ancestor's) and the body has no `snooze_reason`. Nothing is sent; with a reason, the reason leads the letter. `user_asked: true` skips the check |
| `info_not_inbox` | 409 | `POST /human-inbox` from a session (and the same letter through a replica's relay or a host's journal): an `info` letter without `user_asked: true`. An info letter is only for a report the user asked for; progress or an FYI goes in the task's thread or note. Nothing is sent. A task that keeps Threads still has the update filed to its thread first. A caller with no session gets a notice instead (`201 { outcome: "notice" }`, below) |
| `user_kind` | 409 | `PUT /tasks/:id/report` with `state: needs` set by a task, `POST /human-inbox` (an `action_required` letter) from a task session, or `POST`/`PATCH /tasks/:id/threads/...` by an agent that opens a thread waiting on the user or moves one to `needs`: the body has no `user_kind` (`outward`, `spending`, `credentials`, `permissions`, `cloud_delete`, `irreversible`, `user_info` or `user_own`) with a `user_kind_why`; or (an explicit call, not the turn-end line) `user_kind_about` names an id the question does not. Nothing is sent or changed; with them, the kind leads the letter. Only an `action_required` letter from a task session is judged; a plugin's, a triage run's and a report letter are not |
| `same_ask` | 409 | `PUT /tasks/:id/report` with `state: needs` set by a task, `POST /human-inbox` (an `action_required` letter) from a task session, when a letter comes from a task whose own status asks him, when one above the task answered it for him, or when a report asks a decision he answered in the last 7 days: named by `ask_id`, or the task's own question in the very same words with no id. Refused every time when he pressed a choice or the task marked his words as the answer, else once. The words of two tasks' asks are never compared. The message names the place and what stands there. Nothing is sent or changed; `same_ask_reason` (never stored) saying which term changed, or why it is a different decision, lets it through. A person's own writes and a host's journaled letters are never checked |
| `not_above` | 409 | `POST /messages` with `answers_ask: true` from a session whose task is not above the target (a task it is under, its lead or VP, or Main). Nothing is sent |
| `no_open_ask` | 409 | `POST /messages` with `answers_ask: true` to a task with no ask of its own to answer: it asks nothing, its ask is a Board choice, or its ask shows on another task (named in the message). Nothing is sent |
| `which_ask` | 409 | `POST /messages` with `answers_ask: true` to a task that asks the user several questions, with no `ask_id` naming the one it answers: the message lists them. Nothing is sent |
| `user_words` | 409 | `POST /messages` with `answers_ask: true` from a task, for an ask of a kind only the user approves (outward, spending, credentials, permissions, cloud_delete, irreversible), or with `withdraw_ask: true` to withdraw the question permanently, without `user_words` (10+ characters) quoting the user. Nothing is sent. `withdraw_ask: true` without `answers_ask: true` is `400 bad_request` |
| `subtask_too_deep` | 409 | `POST /tasks` from a session: the new task would be its subtask more than 3 levels below a top-level task. Nothing is created |
| `too_many_running_subtasks` | 409 | Retired 2026-11-05: no lead's subtasks are capped any more; each host has its own slots (`hosts_full`). A server from 2026-11-03 to 11-05 answered a full cap with `202`, `started: false` and `queued: { position, host?, reason?, running, cap }` and started it later by itself; an older one answered this 409 and started nothing |
| `hosts_full` | 409 | `POST /tasks/:id/start` by a worker session naming a host or folder when that host has no room (each host's own slots, from its cores and memory or `session_limits`): nothing started or queued; the message names the host and why. A start with no named place answers `202`, `started: false`, `queued` and waits for capacity instead |
| `engine_config` | 422 | `POST /tasks/:id/start` and `POST /tasks/:id/switch-engine` refused by an engine setting (for example a Codex provider that reaches nothing on the host the session would run on): the message names the setting to change and shows it. A retry answers the same until the setting is changed; the task keeps its id and `last_start` records the failure |
| `content_rejected` | 422 | A task write (create, title, description, note, summary) whose text the task's sync plugin refuses, or would refuse for the service a held task goes to: the message is the plugin's own reason (for example English only). Nothing was written; fix the text and send it again. Additive (2026-11-26): an older server answered `500 internal` with the same message |
| `host_not_ready` | 409 | `POST /sessions` refused before anything was written: the host is connected but its Claude Code cannot run the session (`kind`: `claude_missing`, `claude_needs_node`, `claude_error`, `claude_outdated`, `claude_not_logged_in`). Extras `kind`, `host`, `headline`, `hint`, and `allowOverride: true` for the two kinds `overrideReadiness` may skip |
| `host_unreachable` | 409 | `POST /sessions`: a fresh connect attempt to the host just failed; `kind`, `headline` and `hint` describe that attempt |
| `host_off` | 409 | `POST /sessions`: remote hosts are off on this test server (never dialled) |
| `host_removed` | 409 | `POST /sessions`: the `host` alias is not an enabled host in Settings (removed, disabled, or never configured) |
| `host_reconnecting` | 503 | `GET /sessions/:id/transcript` and `GET /activity/detail` (2026-12), `GET /sessions/:id/history`, `GET /sessions/:id/changes`, `GET /sessions/list-dirs`, `GET /sessions/:id/plan`, `GET /sessions/:id/subagent/:agentId/history`, `GET /files/list`, `GET /files/resolve-path` and `PUT /file-content`: the host is not answering now. It is still connecting, or did not connect within 5 s of this request starting the dial, or its last connect failed, or the dial this request started failed (whatever the pool does next), or its link stopped answering (a read quiet for 3 s asks the link once; no answer in 3 s more ends the wait), or it sent nothing for the read's idle bound: 20 s, or four of the link's measured round trips when that is longer. Nothing was read (a save: see `PUT /file-content`). `message` is one plain sentence in the host's own name (its label, else its alias): "Reconnecting to <host>" while it connects or redials, "Can't reach <host> right now." after a connect that failed, "<host> is not answering" when a host other than the cloud box keeps its link but stopped answering (the cloud box's silent link is closed and redialled, so it says reconnecting), "<host> did not answer in time" for a command that timed out on a link that answers. The connect's own words (an errno, a URL, an ssh line) go to the server log only. Retry in a few seconds; the dial goes on without the request. Also `POST /sessions/:id/model` and `POST /sessions/:id/effort` when the record says a CLI runs and its host cannot be asked now (`message`: "Can't reach <host> right now"; nothing changed). A stopped session's pick needs no host and is saved for its next start, except a session its host runs itself: that host keeps its picks, so it is asked whatever the session's status. Also `POST /messages/:id/send-now` and `DELETE /sessions/:id/queue/:messageId` of a row a session's host keeps (`onHost`), when that host cannot be asked: nothing was sent or removed from the server. Through the cloud companion the code and status arrive as the primary sent them; a newest transcript page is its saved copy instead |
| `host_error` | 502 | `PUT /file-content` on a remote host: the host answered the write with a refusal of its own (`message` says why, in the host's name). Nothing new was written |
| `task_has_no_session` | 409 | `POST /messages` named a task with nothing running; start one with `POST /tasks/:id/start` |
| `ambiguous_target` | 400 | `POST /messages` handle matched several sessions/tasks (`candidates`); use a longer id |
| `unknown_target` | 404 | `POST /messages` handle matched no session, task, or title |
| `target_archived` \| `self_send` | 409 / 400 | `POST /messages` target is archived, or resolved to the calling session itself |
| `throttled` \| `queue_full` | 429 | Peer send rate budget (`retryAfterMs`) or the target's queue cap; do not retry in a loop |
| `unknown_request` \| `not_request_target` \| `origin_session_gone` | 404 / 403 / 410 | `in_reply_to` names no request, names one addressed to another session, or the asking session is gone |
| `target_complete` | 409 | `POST /messages` (a send or an `in_reply_to`) from a session to a task that is COMPLETE (`taskId`): a message would reopen it. Resend with `force: true` and a `reason` to reopen it on purpose; the reason leads the delivered text. A `force` without a reason is `400 bad_request`. The human's own sends are never refused |
| `too_large` | 413 | Note content exceeds 2 MB (or an attachment upload exceeds its cap, or a `POST /health/sync` call exceeds 500 items or 192 KB: split it) |
| `test_run` | 409 | Any write under `/stt` from a test run (`x-walnut-test-run`) on the user's own install: a test run does not use the person's speech engine (`src/web/middleware/stt-test-run.ts`) |
| `bad_audio` | 422 | `POST /stt/transcribe`: this recording is undecodable (an m4a cut off before it was finalized), so re-uploading the same bytes cannot help. Additive: an older server answers `503 stt_unavailable` for the same case, and a client that treats 4xx as a verdict about the audio simply retires the recording sooner |
| `notes_index_building` \| `notes_index_failed` | 503 / 503 | `GET /notes/search`, `/notes/resolve`, `/notes/tags`, `/notes/tags/:tag/notes`, `/notes/backlinks/*`, `/notes/links/*`: the notes are still being indexed (after a start that found no index, or a rebuild), so ask again in a few seconds; or they could not be indexed. Never an empty answer. A caller that sends `x-walnut-answer-by` (epoch ms) is held for the build almost until then. Additive: an older server answered an empty list |
| `stt_unavailable` | 503 | `POST /stt/transcribe`: the service cannot answer right now (no engine configured, engine down, the companion could not reach the primary box and has no key of its own). The recording is worth keeping and retrying |
| `tts_unavailable` \| `tts_quota` \| `tts_failed` | 503 / 503 / 502 | `POST /voice/speak`: no voice engine on this server or it cannot be reached (speak with the device's own voice), the cloud voice's credits are used up for the month, or the engine refused the piece |
| `primary_unreachable` | 503 | `POST /time/heartbeats` did not persist the batch: the primary could not be reached, or it was reached and its day-file write did not land. Keep the batch queued and retry; sample `id`s make the retry a no-op for anything that did land |
| `primary_unreachable` (health) | 503 | Any `/health/*` call that could not be served by the primary (bridge down, its server down, a primary that predates the action, or a sync whose SQLite transaction did not commit). Nothing was stored; keep the batch and retry |
| `store_mismatch` | 409 | `POST /health/sync` named a `storeId` the primary no longer has (the health data was deleted). Extra `storeId` is the new id: clear every sync anchor and resync from scratch under it |
| `primary_timeout` | 504 | Cloud companion only: a write it carried to the primary got no answer in time. It may have been applied there; read before trying again |
| `content_rule` | 422 | A task write (create, update, note, description, summary) whose text the task's sync plugin refuses: `message` is the plugin's own reason. Nothing is written (additive, 2026-11-26: it was a 500 `internal` before) |
| `bad_input` | 400 (404 or 409 where the thread itself or its state refuses) | A thread write that cannot be applied as asked (`merge_into` with another field, a state the thread cannot take). The op's own check answers the same code |
| `internal` | 500 | Unhandled server error |

A refusal that carries its own status and code is answered by them on every route, whichever router it came through (`src/lib/coded-refusal.ts`): only an error with neither is a 500 `internal`.

**On the cloud companion**, a call is answered by the primary while the primary
answers (its bridge is up, its heartbeat is fresh, and "Cloud companion takes
over" is on), so a route marked "501 on REPLICA" below answers as it does on the
primary. Otherwise the companion answers it as described. Every reply from the
companion says which box answered in `X-Walnut-Answered-By` (`primary` or
`companion`). Streams, message sends, conversations, device identity, byte
routes, health and places data, tasks and focus, session lists and transcripts,
and session launch are always the companion's. See `docs/plan/walnut-control-plane.md`, "One request
path on the companion".

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/status` | Server mode/version/time/sync info |
| GET | `/api/v1/agents` | Console agents available for chat |
| GET | `/api/v1/conversations?limit=&agentId=` | List conversations, most-recent first |
| POST | `/api/v1/conversations` | Create a conversation |
| GET | `/api/v1/conversations/:id/messages?limit=&before=&agentId=` | Read normalized messages |
| POST | `/api/v1/conversations/:id/messages` | Send a message (starts an agent turn) |
| GET | `/api/v1/conversations/:id/stream?agentId=` | SSE stream of the current turn |
| GET | `/api/v1/sessions/launch-options` | Hosts + frequent dirs for creating a session (cloud relays to the primary) |
| GET | `/api/v1/sessions/launch-mode` | The engine and permission mode a start would run in (cloud relays to the primary) |
| POST | `/api/v1/sessions` | Create a Claude Code session on a chosen host/path (cloud relays to the primary) |
| PATCH | `/api/v1/tasks/:id` | Update task fields (status/priority/due_date/start_date/end_date/project/title/description) |
| GET | `/api/v1/sessions/:id/model-options` | Selectable models + current model/effort for the picker (cloud relays to the primary, except a session the cloud runs itself; from the primary's last push while it is away) |
| POST | `/api/v1/sessions/:id/model` | Switch the session's model (cloud relays to the primary, except a session the cloud runs itself) |
| POST | `/api/v1/sessions/:id/effort` | Switch the session's reasoning effort (cloud relays to the primary, except a session the cloud runs itself) |
| POST | `/api/v1/sessions/:id/fork` | Fork a session to another/new task (cloud relays to the primary) |
| POST | `/api/v1/sessions/:id/background-tasks/:taskId/stop` | Stop one background agent / command / workflow; the turn keeps running (cloud relays to the primary) |
| GET | `/api/v1/events` | SSE live feed of slim task + session updates (snapshot frame on connect) |
| GET | `/api/v1/notes` | Notes file tree |
| GET | `/api/v1/notes/content/*path` | Read a note |
| PUT | `/api/v1/notes/content/*path` | Update a note (optimistic locking) |
| POST | `/api/v1/notes` | Create a note |
| DELETE | `/api/v1/notes/*path` | Delete a note |
| GET | `/api/v1/tasks/:id` | Full task detail (description/note readback + deps). Additive `links`: the task's link tags as the console draws them, `[{tag, name, kind, group, target, file, gone?}]` (`name` is 1 to 3 words, distinct on the task; `group` is `doc`/`review`/`ticket`/`thread`/`link`; `gone: true` when the file is known to be gone) |
| DELETE | `/api/v1/tasks/:id?force=true` | Delete a task (409 on active sessions unless forced) |
| POST | `/api/v1/tasks/:id/complete` | Complete a task (auto-unpins + awaits sync push; ≠ `PATCH status:done`) |
| POST | `/api/v1/tasks/:id/start` | Start a NEW session for an existing task (cwd resolved server-side; 409 when one is already live; 501 on REPLICA; `409 hosts_full` when an explicitly named host or folder has no room). An unpinned automatic start with no capacity answers `202` with `started: false` and `queued`; Walnut starts it when a suitable host has room. Other starts answer once the session is up or failed (up to 110 s) |
| POST | `/api/v1/tasks/start-check` | Whether this caller may start a task in `{ mode }` now (op `task_start_check`, additive 2026-11): `200 { allowed, mode, caller: person\|plugin\|plugin-job\|session\|external, reason? }` under the same start-mode ceiling and caller reading as `POST /tasks/:id/start`; `reason` is the refusal a start would get. Creates no task, starts no session, writes nothing; only a malformed mode is a `400`. A host's own server answers it while the Mac is away, and then adds `starts_here: true` (additive 2026-12) when that host itself would make a task now, a `local` one under an `idempotency_key` too, and start its session at once; absent in every other case, a full host included, which leaves `allowed` as it is online. Says nothing of whether one given task can start |
| DELETE | `/api/v1/tasks/:id/start-queue` | Cancel a start waiting for a free slot (`{ taskId, cleared }`), so Walnut does not start the task by itself; `?by=person` (the task page's Cancel) also records the cancel as the task's last start, where its asker reads it |
| POST | `/api/v1/tasks/:id/start-queue/start` | Start a queued start now as the user's own start (never waits for a host slot), with its asker's reply request; 404 `not_queued` when none |
| POST | `/api/v1/messages` | Send a message to any session by session/task/title handle (501 on REPLICA) |
| GET | `/api/v1/requests/:id` | Status of one `expect_reply` request (`rq-…`) |
| POST | `/api/v1/messages/:id/send-now` | Send a queued message now (`rq-…` or `qm-…`), the bubble's Send now. On the cloud companion, `501 not_supported_cloud`, except (2026-12-08) a `qm-…` row a linked host keeps for its session while the Mac is away (the body's `sessionId`, or the session whose queue read listed it): sent by that host, with the Mac's answers |
| POST | `/api/v1/tasks/:id/star` | Toggle star |
| POST | `/api/v1/tasks/:id/notes` | Append a timestamped note entry |
| PUT | `/api/v1/tasks/:id/note` | Replace the whole note |
| PUT | `/api/v1/tasks/:id/description` | Set the description |
| PUT | `/api/v1/tasks/:id/summary` | Set the summary |
| PUT | `/api/v1/tasks/:id/depends-on` | Replace dependencies |
| PUT | `/api/v1/tasks/:id/actions/:item/snooze` | Snooze one thing the task asks of the user (additive, 2026-11): `{ until: ISO }` until then, `{ until: null }` back now; `item` is a `user_status.actions[].id`. Answers `{ task_id, item, snoozed_until, user_status }`; 404 `action_not_found` for an item it does not ask now, 400 for a time past or more than a year ahead, 501 on a replica. Additive `user_status.actions[]` (`kind`: `question`/`permission`/`approval`/`letter`/`choice`/`ask`, `id`, `summary`, optional `at`, `sessionId`, `blocking`, `options`, `multi`, `question`, `board`, `snoozedUntil`, and with the experiment ask_threads an `ask` item's `threadId`: the thread of the task holding that question, whose card the web draws in its place; the phone answers the item as before), `user_status.working` (its turn still runs), `user_status.more` (how many more questions wait for the task than the one `ask` says; absent: none) and `user_status.source: 'approval'`; an older client ignores them |
| PATCH | `/api/v1/tasks/reorder` | Reorder tasks within one project group |
| POST | `/api/v1/tasks/batch/phase` | Set the phase of many tasks (partial success) |
| POST | `/api/v1/tasks/batch/delete` | Delete many tasks (partial success) |
| GET | `/api/v1/focus/tasks` | Pinned tasks + tier split |
| POST | `/api/v1/focus/tasks/:id` | Pin a task |
| DELETE | `/api/v1/focus/tasks/:id` | Unpin a task |
| PUT | `/api/v1/focus/reorder` | Reorder pins (returns the full tier snapshot) |
| PUT | `/api/v1/focus/tasks/:id/tier` | Move a pinned task between tiers |
| GET | `/api/v1/focus/tiers` | Custom tier registry |
| GET | `/api/v1/sessions/:id` | Session detail + pending permission prompts (cloud relays) |
| PATCH | `/api/v1/sessions/:id` | Rename/archive/mode/human_note (cloud relays) |
| POST | `/api/v1/sessions/:id/terminate` | Kill the CLI process (cloud relays) |
| POST | `/api/v1/sessions/:id/restart` | Respawn a fresh CLI — wakes a dead session (cloud relays) |
| POST | `/api/v1/sessions/:id/retry` | Reconnect a failed/stopped session — never sends message text (cloud relays) |
| POST | `/api/v1/sessions/:id/recheck` | Re-probe the host and reconcile the record; no message, no spawn (cloud relays) |
| POST | `/api/v1/sessions/:id/interrupt` | Stop the running turn only: the process, the queue and the session stay (cloud relays) |
| POST | `/api/v1/sessions/:id/permission` | Answer a CLI tool-permission prompt (cloud relays) |
| POST | `/api/v1/sessions/:id/execute-continue` | Execute a completed plan with bypass (cloud relays) |
| GET | `/api/v1/sessions/:id/changes` | Changed-files data for the session (cloud relays) |
| GET | `/api/v1/sessions/:id/changes/file?path=` | One changed file's full before/after, the pair of a light list (cloud relays) |
| GET | `/api/v1/sessions/:id/changes/refs` | Branches and recent commits of the session's repo, for a compare picker (cloud relays) |
| GET | `/api/v1/sessions/:id/history` | Full rich-block history, tail-windowed (cloud relays) |
| GET | `/api/v1/activity/detail?ref=&part=&offset=` | The FULL text behind one `tool`/`thinking` row (cloud relays) |
| PATCH | `/api/v1/conversations/:id` | Rename/pin a Personal AI conversation |
| DELETE | `/api/v1/conversations/:id` | Delete a conversation (main is protected) |
| POST | `/api/v1/conversations/:id/stop` | Stop the agent's active turn(s) |
| POST | `/api/v1/conversations/:id/answer` | Retired: always `409 conflict` (nothing can hold a question) |
| GET | `/api/v1/search` | Global search: tasks/memory/sessions (REPLICA: relayed to the primary; a keyword search of the replica's task copy while it is away) |
| GET | `/api/v1/notes/search` | Hybrid notes search (string leg only on REPLICA) |
| GET | `/api/v1/memory/browse` | Memory source tree (metadata only) |
| GET | `/api/v1/memory?category=` | List memory entries |
| GET/PUT | `/api/v1/memory/global` | Read/write MEMORY.md |
| GET/PUT | `/api/v1/memory/user` | Read/write USER.md |
| GET | `/api/v1/notifications` | Notification feed + unread count (cloud relays) |
| POST | `/api/v1/notifications/mark-read` | Mark some/all read (cloud relays) |
| POST | `/api/v1/notifications/dismiss` | Dismiss some/all (cloud relays) |
| GET | `/api/v1/favorites` | Favorite projects + notes |
| POST/DELETE | `/api/v1/favorites/notes` | Add/remove a note favorite |
| GET/POST | `/api/v1/notes/attachment` | Read / paste-upload a vault attachment. Additive (2027-01): the GET also answers recordings, video, text, data and archives a note names (`src/core/notes/linked-files.ts`), as downloads; a file on the server's disk is streamed at any size and takes `Range`. An older server answers 400 for those types |
| POST | `/api/v1/notes/move` | Rename/move a note or attachment |
| POST | `/api/v1/notes/folder` | Create a vault folder |
| GET | `/api/v1/routines?includeDisabled=&view=` | List routines (cloud relays). `view=row`: each without its prompts, what its fires said and its run log |
| GET | `/api/v1/routines/actions` | Registered action catalog (cloud relays) |
| GET | `/api/v1/routines/status` | Scheduler status (cloud relays) |
| GET | `/api/v1/routines/executors` | Executor definitions + form options (cloud relays) |
| GET | `/api/v1/routines/:id` | One routine (cloud relays) |
| POST | `/api/v1/routines` | Create a routine (cloud relays) |
| PATCH | `/api/v1/routines/:id` | Edit a routine (cloud relays) |
| DELETE | `/api/v1/routines/:id` | Delete a routine — 404 on unknown id (cloud relays) |
| POST | `/api/v1/routines/:id/toggle` | Enable/disable (cloud relays) |
| POST | `/api/v1/routines/:id/run` | Run now, forced; `{ catchUpMs }` runs one of its missed runs (cloud relays) |
| POST | `/api/v1/routines/:id/missed/dismiss` | `{ slotMs }`: set a missed run aside (cloud relays; added 2026-11-09) |
| GET | `/api/v1/projects` | Project registry + counts + favorite flags + Inbox; each row's `lead` `{ id, title }` (added 2026-10-28) is its open org lead, when it has one; each row's `start_source` (added 2026-11) says where a new task of it gets its code, or `null` (see Session launch) |
| POST | `/api/v1/projects` | Idempotent create (201 new / 200 existing); `{ name, source?, user_words? }`: a session naming a service whose audience is `shared` passes `user_words` (the user's quoted ask), else `403 user_decision` |
| PATCH | `/api/v1/projects/:name` | Rename, merge-on-collision (501 on REPLICA) |
| DELETE | `/api/v1/projects/:name?remote=1` | Delete; ?remote=1 = provider cascade (501 on REPLICA) |
| GET | `/api/v1/ordering` | Project display order |
| PUT | `/api/v1/ordering/projects` | Replace the project order |
| POST/DELETE | `/api/v1/favorites/projects/:name` | Add/remove a project favorite (case-insensitive) |
| GET | `/api/v1/tasks/meta/tags` | Unique task tags with counts |
| GET | `/api/v1/tasks/groups` | Virtual task groups (501 writes on REPLICA) |
| POST | `/api/v1/tasks/groups` | Create a group from ≥2 tasks (501 on REPLICA) |
| POST | `/api/v1/tasks/groups/:groupId/add` | Add tasks to a group (501 on REPLICA) |
| POST | `/api/v1/tasks/groups/remove` | Remove tasks from their group(s) (501 on REPLICA) |
| PATCH | `/api/v1/tasks/groups/:groupId` | Rename a group (501 on REPLICA) |
| PATCH | `/api/v1/tasks/groups/:groupId/hidden` | Show/hide a group in Focus (501 on REPLICA) |
| POST | `/api/v1/tasks/quick-parse` | NL → task metadata parse (works on both boxes) |
| POST | `/api/v1/focus/tiers` | Create a custom focus tier (501 on REPLICA) |
| PUT | `/api/v1/focus/tiers/:id` | Rename a custom tier (501 on REPLICA) |
| DELETE | `/api/v1/focus/tiers/:id` | Delete a custom tier, members → satellite (501 on REPLICA) |
| GET | `/api/v1/sessions/list-dirs` | Host directory listing for the path picker (cloud relays) |
| GET/POST | `/api/v1/sessions/:id/controls` | Provider-neutral controls read/apply (cloud relays). Through the companion while the Mac is away (2026-12-08), for a session its linked host runs: a Claude session's mode from and to that host; an ACP session's controls answer 409 `conflict` there, read and change ("<engine> controls change only while the Mac answers") |
| GET | `/api/v1/sessions/:id/settings?details=1` | Requested vs applied settings snapshot (cloud relays) |
| GET | `/api/v1/sessions/:id/cost` | What the session cost and its budget, for the model sheet (cloud relays) |
| GET | `/api/v1/sessions/:id/side-questions` | Side-question history (cloud relays) |
| POST | `/api/v1/sessions/:id/side-question` | Ask the live CLI a side question (cloud relays) |
| POST | `/api/v1/sessions/:id/side-question/:qid/promote` | Promote a Q&A to a task (cloud relays) |
| DELETE | `/api/v1/sessions/:id/side-question/:qid` | Remove a Q&A (cloud relays) |
| GET | `/api/v1/sessions/:id/workflow` | Dynamic-workflow progress; 204 = none (cloud relays) |
| GET | `/api/v1/sessions/:id/plan` | Plan content for a plan session (cloud relays) |
| GET | `/api/v1/sessions/:id/subagent/:agentId/history` | One subagent lane's history (cloud relays) |
| POST | `/api/v1/sessions/:id/execute-compact` | Execute a plan after a compact boundary (cloud relays) |
| GET | `/api/v1/sessions/:id/messages/:messageId` | What became of a message the companion held (`queued`); cloud only |
| PUT | `/api/v1/sessions/:id/uploads/:uploadId` | One chunk of a file attached to a session (a video, a PDF), saved on the session's host; resumable (cloud relays to the host) |
| PUT | `/api/v1/uploads/:uploadId` | The same chunk for a file with no session yet (a new session's first message, Main's chat), saved on the machine Walnut runs on; needs the Mac |
| GET | `/api/v1/sessions/:id/queue` | Queued messages (cloud relays). A row may carry `sentBy` (`person` \| `agent`, read from the send's source; additive, absent on older rows). Additive (2026-11-06): `stage` (`waiting`: Walnut cannot vouch that it is in the CLI yet; `written`: Walnut wrote its line into the CLI's stdin, which reads it after its current step; `taken`: the CLI read it, only the answer is to come), `delivered` (`stage === 'taken'`: the chat already shows it), `words` (only what the person typed: no attachment headers, no Walnut notices in front), `images` (`[{ path, url }]`, `url` a `/api/v1/media?path=…&session=…` path) and `files` (`[{ path, name }]`). `message` keeps its meaning (the text without hint blocks and reference cards, attachment headers included), so a client that resends it as it is keeps the pictures. A `PATCH` with words alone keeps the row's attachment headers and notices; one whose text carries its own headers keeps those. Additive (2026-11-24): for a session its host runs, the rows that host keeps parked come after the server's own, each with `onHost: true` (a `DELETE` of one removes it there, `POST /messages/:id/send-now` sends it there); `partial: true` on the answer when that host did not answer in time, the host rows then being its last answer. Through the companion while the Mac is away (2026-12-08), for a session its linked host runs: the rows that host keeps parked, then the sends the companion holds (`status: held`); a `DELETE` of a parked row removes it there; a `PATCH` answers 409, as the Mac answers for a host's row |
| PATCH | `/api/v1/sessions/:id/queue/:messageId` | Edit a queued message (cloud relays) |
| DELETE | `/api/v1/sessions/:id/queue/:messageId` | Delete a queued message (cloud relays) |
| GET | `/api/v1/sessions/:id/saved` | Saved messages (Save for later) of a session, oldest first: `{ items: [{ id, text, images?, createdAt, updatedAt, version, sending? }] }`. Never sent by themselves (cloud relays) |
| POST | `/api/v1/sessions/:id/saved` | Save words `{ text, images?: [{ url: '/api/images/…', mediaType, name }], clientId? }` → 201 `{ item }`; the same `clientId` again answers the same item; 409 `full` past 100 (cloud relays) |
| PATCH | `/api/v1/sessions/:id/saved/:savedId` | Edit `{ text, version }` → `{ item }`; 409 `changed` (another version: `item` is the newer one), `sending`, `gone` (cloud relays) |
| DELETE | `/api/v1/sessions/:id/saved/:savedId` | Delete → `{ item }`; `?token=` removes one whose send was accepted (no Undo then) (cloud relays) |
| POST | `/api/v1/sessions/:id/saved/:savedId/restore` | Undo a delete within a minute → `{ item }` in its old place; 409 `gone` after (cloud relays) |
| POST | `/api/v1/sessions/:id/saved/:savedId/claim` | Hold one for a send `{ version, token, messageId? }` → `{ item }`; 409 `changed` / `sending` / `gone`. Claiming again with the same token renews it. Then send its words as usual (`POST /sessions/:id/messages`) with `savedClaim: { id, token }`: an accepted send removes it on the server. `messageId` (additive) is the id the words will be sent under: any accepted send under it (a chat's `POST /conversations/:id/messages` included, now or later from the client's own queue) removes it on the server too, and an id another saved message holds is refused `400`; DELETE it with the token as well (already gone is fine), or `release` it when the send was refused. An unsettled claim lapses after 2 minutes (cloud relays) |
| POST | `/api/v1/sessions/:id/saved/:savedId/release` | `{ token }`: the send was refused, it is saved again (cloud relays) |
| GET | `/api/v1/files/list?path=&host=` | One directory level of a session file tree (cloud relays) |
| GET | `/api/v1/files/resolve-path?rel=&cwd=&host=` | Resolve a transcript-mentioned path (cloud relays) |
| GET | `/api/v1/files/locate?ref=&cwd=&host=&sessionId=&opensAnyFile=1` | Which host a tapped path lives on, the session's or another (cloud relays) |
| GET | `/api/v1/file-content?path=&host=` | FileViewer text payload + `contentHash` (REPLICA: bounded bridge relay — 2MB cap 413, bridge down 503, old daemon 501) |
| PUT | `/api/v1/file-content` | Save a file edit; optimistic lock via `expectedHash` → 409 (REPLICA: 403/501) |
| GET | `/api/v1/config` | Read-only allowlist config projection + box diagnostics |
| GET | `/api/v1/usage/overview` | Usage aggregates under one filter (501 on REPLICA) |
| GET | `/api/v1/slash-commands?cwd=&host=&fresh=1` | Composer slash-command palette (cloud relays) |
| GET | `/api/v1/skills` | All skills, content stripped |
| GET | `/api/v1/skills/:dirName` | One skill with full content |
| GET/PUT | `/api/v1/notes/global` | Global scratchpad (optimistic locking) |
| GET | `/api/v1/notes/backlinks/*path` | Inbound links of a note |
| GET | `/api/v1/notes/links/*path` | Outbound links of a note |
| GET | `/api/v1/notes/tags` | All note tags, frequency-ranked |
| GET | `/api/v1/notes/tags/:tag/notes` | Notes carrying a tag |
| DELETE | `/api/v1/notes/attachment/*path` | Delete a binary attachment |
| DELETE | `/api/v1/notes/folder/*path` | Recursive folder delete (client must confirm). These two prefixes belong to these routes: `DELETE /api/v1/notes/*path` never deletes a note under a top-level folder named `attachment` or `folder` (use `/api/notes-v2/content/*`) |
| PUT | `/api/v1/conversations/active` | Switch the Personal AI's active conversation pointer |
| GET | `/api/v1/chat/stats` | Conversation size stats (messages + token estimate) |
| GET | `/api/v1/chat/engine` | The lane session id answering a conversation (read-only; never mints) |
| POST | `/api/v1/chat/clear` | Clear a Personal AI conversation |
| POST | `/api/v1/chat/compact` | Fire-and-forget background compaction |
| GET | `/api/v1/agents/meta/tools\|skills\|models` | Agent-editor dropdown catalogs |
| GET | `/api/v1/agents/:id` | One agent definition (full editor payload) |
| POST | `/api/v1/agents` | Create a config agent (501 on REPLICA) |
| PATCH | `/api/v1/agents/:id` | Edit a config agent (501 on REPLICA) |
| DELETE | `/api/v1/agents/:id` | Delete a config agent (501 on REPLICA) |
| POST | `/api/v1/agents/:id/clone` | Clone any agent as a config agent (501 on REPLICA) |
| GET | `/api/v1/commands` | Command templates (user + builtin) |
| GET | `/api/v1/commands/:name` | One command with content |
| POST | `/api/v1/commands` | Create a user command |
| PUT | `/api/v1/commands/:name` | Edit a user command (builtins → 403) |
| DELETE | `/api/v1/commands/:name` | Delete a user command (builtins → 403) |
| POST | `/api/v1/skills` | Create a skill in the Walnut-managed dir |
| PUT | `/api/v1/skills/:dirName` | Rewrite SKILL.md (CLI-store skills → 403) |
| PATCH | `/api/v1/skills/:dirName` | Enable/disable a skill (any source) |
| DELETE | `/api/v1/skills/:dirName` | Delete a skill dir (CLI-store skills → 403) |
| GET | `/api/v1/skills/:dirName/references` | Reference files of a skill |
| GET | `/api/v1/skills/:dirName/references/:file` | One reference file's content |
| GET | `/api/v1/repositories` | Repository YAML profiles (parsed headers) |
| GET | `/api/v1/repositories/:name` | One profile's full YAML |
| POST | `/api/v1/repositories/:name` | Create/update a profile |
| DELETE | `/api/v1/repositories/:name` | Delete a profile |
| POST | `/api/v1/routines/draft` | NL → populated routine draft, one LLM call (cloud relays) |
| GET | `/api/v1/tasks/enriched` | Full task rows + computed fields (overdue) |
| GET | `/api/v1/tasks/meta/sprints` | Sprint names with task counts |
| GET | `/api/v1/sessions/recent?limit=` | Most-recent sessions, v1 projection shape |
| GET | `/api/v1/sessions/summaries?limit=` | Parsed session summary markdown files |
| GET | `/api/v1/notes/list` | Flat note list with ids ([[ autocomplete) |
| GET | `/api/v1/notes/resolve?ref=` | One note reference (id, path, or title) → its path |
| POST | `/api/v1/notes/tags/rename` | Rename a tag across carrying notes |
| GET | `/api/v1/memory/telemetry` | Memory-entry write-path evidence |
| POST | `/api/v1/memory/daily-log/compact` | Manual extractive daily-log compaction |
| POST | `/api/v1/stt/transcribe` | Transcribe base64 audio (the primary's engine; on the companion the relay, then its own engine) |
| POST | `/api/v1/stt/draft` | The words of a take still being recorded, as a preview (voice mode's live words), or of a short sound under an answer (the web's stop word); nothing kept, never the hosted API |
| POST | `/api/v1/stt/warmup` | `{}` → `{ ok: true }` at once: a take began, so the voice engine loads while the person talks (additive, 2026-12) |
| POST | `/api/v1/stt/recordings/:id/live` | A piece of a take still being recorded, so the server transcribes as it goes (additive, 2026-10) |
| GET/POST | `/api/v1/stt/vocab` | Read / add custom STT vocabulary words |
| GET | `/api/v1/voice/status` | The voice voice mode reads answers with: `{ engine: 'elevenlabs' \| 'device', engines: [{ id, available, reason?, model?, voice? }] }`; `device` = the client speaks with its own system voice (additive, 2026-11). Since 2026-12-26 `elevenlabs` only for a user who chose it (`tts.engine` or `tts.zh_engine`): a saved key alone sends no text, and `available` is false with the reason. Additive (2026-11): an `engines` entry `{ id: 'qwen', available, reason?, model, voice, state, languages: ['zh', 'en'], percent? }` for the experimental local voice (Qwen3-TTS on an Apple Silicon Mac; `state` is `off`, `unsupported`, `not-chosen`, `setting-up`, `failed`, `loading` or `ready`), and `byLanguage?: { zh: engine, en?: engine }` while pieces in those languages are read by another engine than `engine` (`en` since 2026-12-22, with the local voice's default model; the local voice is named as soon as it is set up, while its model loads too, so the first words wait for it; beside an ElevenLabs the user chose, only once its model answers; a client may treat a `503 tts_unavailable` from it as passing and ask it again for the next piece). A client that ignores both keeps working: `/speak` picks the engine per piece. `ack` and `ackHold` (additive, 2026-12): always `false` since 2026-12-28 (`POST /voice/ack` below), so an app installed before that asks the session for its own first sentence. `speed` (additive, 2026-12-28): how fast answers are read, from `tts.speed` (0.5 to 1.5, 1 as the voice makes it); a client that speaks with its own system voice reads at it |
| POST | `/api/v1/voice/warmup` | `{}` → the same body as `GET /voice/status`, within about 1.5 s (long enough to adopt a warm local voice, never a model load). Voice mode calls it when it opens: and before each answer: the server loads the local voice in the background (and sets it up the first time it is chosen), so the first sentence finds it warm (additive, 2026-11) |
| POST | `/api/v1/voice/ack` | Always `{ kind: 'none', say: null }` since 2026-12-28 (additive, 2026-12): a small model's short sentence for voice mode to say while the session starts. Only the session says its first sentence now; the route answers apps installed before that. |
| GET/PUT | `/api/v1/voice/settings` | How answers are read aloud: `{ speed, usual: 1, min, max, follows }`; `follows` is false while ElevenLabs reads (it keeps its own speed), and a client that speaks with its own system voice applies the speed itself. PUT `{ speed? }` (0.5 to 1.5, else `400 bad_request`) saves it as `tts.speed` and adds `was: { speed }` when it changed; `503 needs_leader` on a follower; the next piece asked of `/voice/speak` is read at it (additive, 2026-12-28) |
| POST | `/api/v1/voice/spoken` | `{ text, piece?, language? }` (a reply) → `{ text, language, truncated, chunks }`: what to say aloud (the part before a `---` line, no code, tables or paths; all of it, however long), in pieces; `truncated`: something stands below that line, which is not said; `{ text: null }` when nothing is speakable. A reply that is only a widget or a page gives the words in it. `piece: true`: the text is one part of an answer still streaming, cleaned the same way. `language` (a BCP-47 tag such as `zh-CN`): the language the answer is said in (additive, 2026-11). Until 2026-12-31 it stopped at about 40 s and added "The rest is on screen.", also alone in `rest`: that field is never sent now, and a client that reads it says nothing more |
| POST | `/api/v1/voice/speak` | `{ text, language?, previousText?, nextText?, stream?, engine?, voice? }` (one piece, at most 2,000 characters) → `audio/mpeg`, streamed; a piece the local voice reads (Chinese, and English since 2026-12-22) is `audio/wav` (24 kHz mono 16-bit), whole (additive, 2026-11), and, for a user who chose ElevenLabs, a piece it cannot read in time is read by `engine` instead; with `engine: 'device'` nothing stands behind it and the piece is a `503` the client may ask again (the local voice has 8 s with `engine` behind it, a piece over about 60 characters goes straight to `engine`, and `engine` keeps its own 20 s). `stream: true` (a client that plays raw PCM as it arrives): a piece the local voice reads is `audio/L16; rate=24000; channels=1` (RFC 2586: signed 16-bit big-endian samples, no header), sent chunk by chunk as it is made, with no length limit; its first audio must come within the local voice's 8 s (6 s once the model started it; the model's own load, up to 25 s, is not counted) or `engine` reads it; a stream that fails after audio went out ends early with its chunked body cut (the client's read fails); a piece said recently answers `audio/wav`, whole, from the cache. A client must play every type it may get (`audio/mpeg`, `audio/wav`, `audio/L16`); without `stream` nothing changes (additive, 2026-11). One reply, one voice (additive, 2026-12): the answer names what read the piece in `X-Walnut-Tts-Engine` (`<engine>/<model>`) and `X-Walnut-Tts-Voice` (the voice id, percent-encoded), and a client that reads one reply in several pieces sends them back as `engine?` (`elevenlabs` or `qwen`) and `voice?` with every later piece of that reply, so the engine picked for each piece on its own never changes the voice part way (the local voice still loading at the first sentence, ready at the second). `engine: "elevenlabs"`: that engine alone, nothing behind it, also for a Chinese piece the local voice could read. `engine: "qwen"`: the local voice alone, asked again once when it fails within 15 s, 503 when it is off or not checked yet after a restart (until 2026-12-22 `engine` stood behind it): the client ends the reading there and says so on screen. `voice` counts only with `engine: "elevenlabs"` and only while its settings still name that voice (its voice or its Chinese voice); it then reads every language. Any other pin the server cannot hold (the engine is not set up any more or reads no such language, an engine it does not know) is ignored, and the two headers say what read the piece instead: a client moves the rest of the reply to that. Without the two fields nothing changes; a field that is not a string is `400 bad_request`. `503 tts_unavailable` when this server has no voice (speak with the device's), `503 tts_quota` when the cloud voice's credits are used up, `502 tts_failed` (additive, 2026-11). The speech comes at `tts.speed`, read anew for every piece, with the pitch kept: a client plays it as it comes, and `X-Walnut-Tts-Speed` names the speed it is heard at (1 for sound the server could not change; additive, 2026-12-28) |
| POST | `/api/v1/sessions/:id/voice/cut` | `{ "heard": "<string, may be empty>", "unheard"?: "<string>" }` → `200 { ok: true }`. Voice mode calls it when the person cuts the reading of this session's answer short (talks over it, or a tap); `heard` is what was read aloud before that, at most 4,000 characters (send its end when it is longer). It only notes the cut, in memory, for 10 minutes; the session's next message, from anyone and whatever hints it asks for, carries the `voice-interrupted` message hint with the last 300 characters of `heard` (or that nothing was heard), or, with `unheard` (additive, 2026-12: an answer that was not begun when the person went on talking), how those words start, once for a cut, so the next answer does not assume they heard the rest ([message hints](./message-hints.md)). `400 bad_request` when `heard` is not a string or is longer, `404 not_found` for a session this server does not know. Best effort for a client: an older server answers 404 for the route and nothing else changes. On the cloud companion the call is carried to the Mac like any other and also noted on the companion, as one cut (additive, 2026-12); while the Mac sleeps the companion's note rides the next message it hands to the host that runs the session, and either server tells the other with the next message, so the session hears of a cut once |
| POST | `/api/v1/sessions/:id/voice/aside` | `{ "text": "<what was said>", "messageId": "qm-..." }` or `"userUuid": "<uuid>"` in its place → `200 { words: "<one or two sentences>" }` or `200 { words: null, why }`. Voice mode calls it right after a send, with the id it sent under (`unsaid`, additive, 2026-12: the id of the earlier message whose `words` the client never began to read, so this answer covers that one too; `messageId` additive, 2026-12, for a client whose send names no `userUuid`: the one it gave `POST /sessions/:id/messages`): when the session cannot read the message before its running step ends, it answers beside the step, and the client reads `words` aloud. The call waits up to 20 s, the wait for an earlier message's answer included; a client that hangs up gets no answer made for it. `why`: `off` (the `voice_answer_beside` experiment is off, its default), `read` (the session answers the message itself), `newer` (a later message's call answers both), `gone`, `nothing`, `failed`. The words are also in the session's conversation, as a Walnut notice of outcome `said-aloud`. The transcript gives them as a text row of role `aside` (additive, 2026-12; with that notice's `walnutMessageId`): the session's words, drawn as its reply is, but not text of the stream, so a client that matches saved replies against what it streamed leaves the row out. Draw any role that is not `user` as the session's. A message sent with `afterTurn` gets none (`read`). When the send's answer named another session (`deliveredTo`), call this on that one. `400 bad_request` without `text`, or with neither id; `messageId` wins when both are there (additive, 2026-12). On the cloud companion, while the Mac sleeps, the host that runs the session answers it (additive, 2026-12); a host too old for that gives `failed` |
| POST | `/api/v1/files/record-dir` | Record an "@"-picker folder |
| GET | `/api/v1/files/recent-dirs` | Union of session + "@"-picker recents |
| GET | `/api/v1/usage/summary\|daily\|by-source\|by-model\|by-agent\|recent\|pricing` | Usage detail breakdowns (501 on REPLICA; pricing works everywhere) |
| GET | `/api/v1/config/providers` | Provider readiness, key hints stripped |
| GET | `/api/v1/qmd/status` | Search index health, frozen path name (501 on REPLICA) |
| GET | `/api/v1/integrations` | Registered plugin display metadata; each row also carries `syncsTasks` (a project can sync to it) and, when it does, `audience` (`self` or `shared`, added 2026-11-01) |
| GET | `/api/v1/integrations/settings` | Plugin settings metadata, secrets masked |
| GET | `/api/v1/projects/:name/metadata` | Project detail-pane payload |
| PUT | `/api/v1/projects/:name/metadata` | Merge project settings (501 on REPLICA) |
| POST | `/api/v1/projects/:name/summary/regenerate` | Rebuild the AI project summary (501 on REPLICA) |
| POST | `/api/v1/time/heartbeats` | Bank human time-tracking samples (a REPLICA relays them to the primary) |
| POST | `/api/v1/health/sync` | Sync one batch of Apple Health samples, buckets or deletions (a REPLICA relays it) |
| GET | `/api/v1/health/status` | Health store id, pause state, coverage, per-type freshness, supported types |
| PUT | `/api/v1/health/settings` | `paused`, `sleepSourceOrder`, `categories`, `preferredUnits` |
| DELETE | `/api/v1/health/data` | Delete health data (all, or `categories`), rotate the store id, pause |

### GET /api/v1/status

Clients read this. `GET /api/v1/health` and `GET /api/v1/version` (exact paths, additive
2026-11) are only liveness aliases for scripts that guess them: they answer what
`GET /api/system/health` answers, never Apple Health (`/api/v1/health/*`, below).

```json
{
  "mode": "LIVE",          // "LIVE" = primary instance; "REPLICA" = cloud companion
  "cloud": false,           // WALNUT_CLOUD_MODE flag
  "version": "0.2.0",
  "serverTime": "2026-07-08T12:00:00.000Z",
  "capabilities": ["asks"],  // additive, 2026-09
  "lastSyncAt": "2026-07-08T11:59:30.000Z"   // omitted when git-sync unavailable
}
```

`mode` is `REPLICA` on a cloud box today; when the reverse-WS bridge to the
primary lands (Phase 2), a bridged cloud box will report `LIVE`.

`role`, `placement`, `serverCapabilities`, `leader` (additive, 2026-11-11; also on
`GET /api/config`, `src/web/server-facts.ts`): what this server is, so a client stops
inferring it from `mode` and `cloud`, which stay unchanged for older clients.
`role` is `leader` (the Mac) or `replica` (the cloud companion and a host's server alike);
`placement` is `mac`, `host` or `cloud`; `serverCapabilities` lists the doors and jobs the
box offers (`public-door`, `bridge-door`, `cloud-exec`, `backup-leader`; empty on the Mac
and on a host replica; named apart from `capabilities`, the v1 feature list above);
`leader` is `{answers, why, since}`, whether the Mac answers this replica now (on the Mac
`{answers: true, why: "leader"}`). A host replica answering alone now says `mode: "REPLICA"`
too (it said `LIVE`). Read them as optional: an older server omits them.

`cloudChat` (additive, 2026-09, REPLICA only): `"available"` or `"unavailable"`.
It says whether the cloud companion can answer a chat turn by itself when the
primary is provably unreachable (see "When the primary cannot be reached, the
companion may answer itself" under `POST /api/v1/conversations/:id/messages`).
`"available"` means cloud exec is on, the `claude` CLI is installed, and the chat
working folder is usable, so a TEXT turn that provably never reached the primary
is answered on the companion. A picture turn, or a relay failure that may have
reached the primary, still ends in the `error` frame either way. The value is
computed by the same check a turn runs, so it agrees with what a turn sent right
now would do. The key is absent on the primary (`LIVE`), on a replica that
predates the field, and when the replica could not work it out; treat absent as
"unknown", not as either value.

`daemonTunnel` (additive, 2026-09, REPLICA only): `{ "enabled": true }`, or
`{ "enabled": false, "reason": "..." }` with a cloud exec reason (`not_enabled`,
`no_cwd_roots`, `cwd_roots_not_absolute`) or `config_unreadable`. Its presence
says the companion serves `/daemon-tunnel`, the WebSocket the paired Mac uses to
run its own sessions on the box (see "The Mac's sessions on the companion" in
[cloud-sync.md](./cloud-sync.md)). `enabled` follows `cloud.exec.enabled`. The
Mac reads it to show its "Cloud" host: absent means the companion is too old
("Cloud companion needs an update"), `enabled: false` means hosting is turned off.

`capabilities` (additive, 2026-09): the v1 features this server offers beyond
the frozen base, by name. Absent on a server that predates the field; treat that
as an empty list. `"asks"`: this server can serve `GET /api/v1/asks`. On a
REPLICA it means the companion relays the list; it does not promise that the
primary behind it can list or launch asks (a primary that predates the list
answers `400 session_control_needs_upgrade`). Whether New chat can launch an ask
is the `launch` field of the `GET /api/v1/asks` answer, which the primary
computes itself. `"host-exec-pinned-v1"` (2026-11-04): this server serves
`POST /api/v1/host-exec/grants/:grantId/exec`, a command run under one named grant
(see "Commands on another host"); a REPLICA answers it `404 leader_only`.
`"thread-ack-by-name"` (2026-12-25): a thread's `PATCH` takes `ack_replies`, and reads the
named replies alone. `"thread-ack-by-reply"` (2026-12-26): the same with the reply named by its id in `ack_answers`, which phone builds up to 357 ask for.

### GET /api/v1/agents

Console agents the client can chat with (additive):

```json
[
  { "id": "general",    "name": "Walnut",         "isMain": true },
  { "id": "mentor",     "name": "Mentor",         "description": "…", "isMain": false },
  { "id": "note-agent", "name": "Note Assistant", "description": "…", "isMain": false }
]
```

`isMain: true` marks the primary Personal AI (receives notifications & cron). All
conversation endpoints accept an optional `agentId` (query param on GETs, body
field on POSTs); **absent → `general`**, so pre-agent clients keep working
unchanged. Unknown/non-console agent ids → `404 not_found`.

### GET /api/v1/conversations?limit=50&agentId=general

Array, most-recent first:

```json
[ { "id": "conv-…", "title": "Garden Seed List", "updatedAt": "…", "messageCount": 12,
    "askTaskId": "<task id>" } ]
```

`title` is omitted while a conversation is still untitled. `limit` defaults to 50 (max 200).

`askTaskId` (additive, 2026-10): the ask this conversation is. Every conversation a
session has answered is one of its agent's asks, so the Mac's Quick question drawer
lists it and can continue it, and `GET /api/v1/asks` lists it with a
`conversationId` naming this conversation. A new conversation gets its ask with
its first message; the conversations that already had a session got theirs once,
filed as history with their own dates. Absent: no session has answered it yet
(written before conversations had sessions, or only on the companion while the
Mac was away); its next message gives it one. The agent's MAIN conversation is
never an ask: scheduled jobs and notices run their turns there. The pair stays in
step: renaming either one renames the other, a person deleting either one deletes
the other (a merge or a sync plugin's mirrored delete does not), and an ask the
user deleted is never made again for the same conversation.

### POST /api/v1/conversations

Body (optional): `{ "title": "My thread", "agentId": "general" }` → `201 { "id": "conv-…" }`

### GET /api/v1/asks?agentId=general&q=&limit=200 (additive, 2026-09)

One agent's asks, exactly as the web console's Quick question drawer lists them. The
rules live in one module (`src/core/sessions/ask-list.ts`) that the drawer imports
too, so a client renders `asks` in the order given and never sorts, filters or
retitles them itself.

```json
{
  "agentId": "general",
  "project": "Ask Walnut",
  "total": 40,
  "launch": true,
  "asks": [
    { "id": "<task id>", "title": "Garden plan", "state": "idle",
      "activityAt": "2026-09-24T20:30:00.000Z", "createdAt": "2026-09-01T09:00:00.000Z",
      "sessionId": "<session id>", "phase": "NEED_ACTION" }
  ]
}
```

- **Membership**: a task born as this agent's ask (`walnut_agent` plus its
  `agent_id` stamp; no stamp means Walnut), wherever it is filed now, or any task
  filed under the agent's `Ask <name>` project (`project` in the answer).
- **Order**: newest `activityAt` first. `activityAt` is the later of the last
  message sent into the task's session (`last_session_update`) and the task's
  birth. An edit (rename, re-file, priority) does not move a row, and neither does
  a streaming reply. Ties: newer `createdAt`, then the id by code unit.
- **Printed time**: `activityAt` is also the stamp to print ("2d ago"), so the
  times read in order down the list. A client that holds rows in place while the
  list is on screen must hold what they print too, or a row continued since reads
  "just now" under "5mo ago": the web drawer prints each held row's stamp from
  when the list appeared, marks a row that came since as "New", and shows the
  real times in the true order on the next open.
- **`title`**: the task title, or the agent's project name while the task has none.
- **`state`**: `done` (the task is complete), `running` (its session is running a
  turn), `idle` (a session is attached and not running), `todo` (no session yet).
  Treat a value you do not know as a new state, not an error.
- `sessionId` is absent while the ask has no session; `unread: true` appears only
  when set.
- `conversationId` (additive, 2026-10): the Personal AI conversation this ask was
  written in (see `askTaskId` under `GET /api/v1/conversations`). A client opens
  such a row in that conversation, with its history and the companion's fallback;
  a row without one (an ask started on the Mac) opens as its session.
- `q`: every whitespace-separated word must appear in the title, any case.
  `limit` defaults to 200; a larger one, however many digits it has, is capped at
  1000, and `total` counts the matches before `limit`. A `limit` that is not a
  whole number from 1 up (`0`, `-1`, `2.5`, `abc`, empty, or given twice) is
  `400 bad_request`, and so is an `agentId` or a `q` given twice.
- `launch: true`: this answer's server launches an ask from `POST /api/v1/sessions`
  `{ "walnutAgent": true }` (the phone's New chat, see Ask launch below). The
  primary sets it, so a replica relaying the list carries the Mac's own answer. A
  primary that predates the field omits it; read absent as "no".
- Unknown or non-console agent: `404 not_found`. Malformed `agentId`: `400 bad_request`.
- Cost: the server reads only the rows that could be an ask (the stamp, or a
  project that looks like `Ask <name>`) and applies the rule above to those, so a
  request stays cheap on a board of thousands of tasks.

REPLICA: Class B relay (`server.asks`). The pushed task projection carries neither
the ask stamp nor the activity stamp nor the session ids, so the replica never
computes a list of its own. Bridge down: `503 bridge_offline`. A primary that
predates the action: `400 session_control_needs_upgrade`. A server that predates
the endpoint answers a plain `404` whose `error` is a string, not the v1 envelope.
Clients read both of those last two as "not available on this server yet" and keep
what they had; `bridge_offline` is a real, temporary answer.

### GET /api/v1/conversations/:id/messages?limit=50&before=<cursor>

Returns the most recent `limit` messages, **oldest-first**, normalized for mobile:

```json
[
  { "id": "m41", "role": "user",      "text": "hi",          "createdAt": "…" },
  { "id": "m42", "role": "assistant", "text": "Read",        "createdAt": "…", "kind": "tool" },
  { "id": "m43", "role": "assistant", "text": "thinking…",   "createdAt": "…", "kind": "thinking" },
  { "id": "m44", "role": "assistant", "text": "Hello there", "createdAt": "…" }
]
```

- `kind: "tool"` — a tool call; `text` is the tool name. Additive: `detail`
  (one-line input summary, e.g. `"ls docs/"`) and `resultPreview` (clipped
  output) when available — clients render a collapsed
  `Bash — ls docs/` row that expands to the output.
  - **How the caps read**: every clipped field is "N characters plus a
    one-character `…`", so the longest value a client can receive is N+1.
    `detail` and a `kind:"thinking"` `text` are N=160; `inputPreview` and
    `thinkingText` are N=2000; `resultPreview` is N=700. Size a buffer for N+1.
  - `inputPreview` (additive) — the tool INPUT for the expanded card's Input
    section: `key: value` lines in the input's own order, newlines preserved,
    ≤2000+`…` chars (each value ≤1000+`…` so one fat key cannot hide the
    others), with secrets masked as `[REDACTED]`. Present when the input has
    anything renderable. This is where the real value lives when `detail` shows
    something else: `detail` for a `Bash` call prefers the human `description`,
    so the command itself is only in `inputPreview`.
  - `agent` (additive) — on a `Task`/`Agent` row, the delegated subagent's
    label, so the row can read `Task — investigate the crash · reviewer`.
  - `isError: true` (additive, 2026-10) — the call's result came back as an
    error. Absent on a call that succeeded and on an older server. A client
    folding consecutive tool rows into one `Ran 3 commands ›` line counts these
    for its `N failed` badge, the way the web console does.
  - **Row order within one assistant message** (2026-10): `kind: "thinking"`
    rows first, then the message's text row, then its `kind: "tool"` rows. That
    is the order of one API message (the model reasons, says what it is about
    to do, and the message ends at the tool calls), and it is what lets a
    client fold the tool rows that follow a text row into one line with the
    next message's calls. Before 2026-10 the text row came AFTER the tool rows;
    a client must not assume either order for data served by a server it did
    not ship with.
  - `detail`, `inputPreview` and `resultPreview` are **all redacted** by one
    rule: recognised secret shapes (API keys, bearer tokens, AWS credentials,
    `password=`/`token=` pairs, URL userinfo, private-key blocks) come through
    as `[REDACTED]`. A tool's output leaks as readily as its input, and a
    `description` a model wrote can embed a secret just as a command can, so no
    preview field is exempt. `detail`'s **shape** is unchanged (still ≤160+`…`,
    still one line, still the same input key), but the masker is a pattern
    matcher and these fields are text a human reads, so it can also rewrite
    content that merely LOOKS like a credential: a `token=`/`password=` pair
    followed by six or more credential-shaped characters is masked whether or
    not it is one, and a `-----BEGIN … PRIVATE KEY-----` marker followed by ≥40
    base64 characters truncates the preview from that point. Treat every preview
    as lossy by construction (clipped, whitespace-folded, masked) — never as a
    faithful copy of the tool's own text.
- `kind: "thinking"` — a reasoning step; `text` is a short (≤160+`…`,
  whitespace folded onto one line) excerpt. `thinkingText` (additive) carries a
  fuller ≤2000+`…` excerpt with newlines kept, for a card that expands on tap.
- `kind: "notification"`, `source: "cli-error"` (additive, 2026-11-06): Claude
  Code's own error reply in a lane conversation, `text` reading `"Claude Code:
  Prompt is too long"` (or `"Claude Code: API Error: ..."`). The model never
  answered: draw it as an error notice, never as the assistant's reply. An older
  client draws it as a plain notification card.
- `detailRef` (additive, 2026-09): an **opaque** handle on this row's FULL text,
  fetched from `GET /api/v1/activity/detail?ref=<detailRef>`. Present **only when
  the excerpts above had to cut something**, so its presence is exactly the
  client's "offer a full-text affordance" predicate: no ref means the excerpt IS
  the whole thing, and a ref means there is more. Never parse it; pass it back
  verbatim (percent-encoded as a query value). Rows read out of the chat-history
  store instead of a CLI session (legacy conversations from before the lane
  engine) carry no ref, so a drawer must always be able to render the excerpt
  alone.
- `inFlight` (additive, 2026-09): `true` on every row of the turn that is
  **still running right now**, i.e. the rows after the turn's own `role: "user"`
  row (that row itself never carries it). That is the last user row, except when a
  message was sent into the running turn (`join`, below): its row, and everything
  after the turn's own message, is part of the turn. Absent otherwise, which is also what an
  older server sends, so treat "absent" as "not in flight" and never as unknown.
  Read it before concluding a turn has ended: a lane transcript includes the
  model's INTERMEDIATE text, so "an assistant row exists after my message" is not
  a finished turn, and a client that assumed it was unlocked its composer mid-turn
  and rendered a tool that had not returned yet (no `resultPreview` on it, so the
  card read "No output"). The flag is released before the terminal `message-end`
  or `error` frame is sent, so a refetch triggered by that frame is already clean.
  A cloud replica returns the primary's rows verbatim, so the field means the same
  thing on either box.
- `answeredBy` (additive, 2026-09): `"cloud"` on the assistant text row (no
  `kind`) of a turn the cloud companion answered by itself while the primary was
  unreachable, so a reloaded conversation can still label that reply. It is set
  the same way before the hand-over (the companion's own banked copy) and after
  it (the turn the primary adopted), and it never appears on the user row, on a
  `kind` row, or on a reply the primary gave. A companion turn that failed has no
  assistant row at all. Absent on older servers, so treat absent as "answered by
  the primary". It matches the `answeredBy` on the live SSE frames.
- `messageId` (additive, 2026-10): on a `role: "user"` row only, the `messageId` the
  message was POSTed under (see `POST /conversations/:id/messages`). Absent on a
  message sent without one (the web console, a session panel, an older client) and
  on an older server. A client that keeps a local copy of a message it sent (pending
  or failed) should let that copy give way to the row that names its id, whatever
  order the row and the POST's answer arrive in, and should never match by words a
  row that names another id. On a conversation whose turns run in a CLI session the
  id is carried over from the message's stored copy onto the session's own row; a
  row the session has not written yet names nothing until it has.
- `kind: "notification"` — a system-generated card (additive); `source` says
  which system produced it (`"session-error"`, `"agent-error"`, `"cron"`,
  `"compaction"`, …). Render as a distinct card, not a chat bubble. Noisy
  developer categories (`triage`, `session` results, `subagent` results,
  `heartbeat` all-clears) are **filtered out server-side**, matching the web
  console's default visibility. `<task-ref/>`/`<session-ref/>` XML is resolved
  to plain labels before text reaches this API.
- No `kind` — a plain chat message.
- **The `tool` and `thinking` rows ride the DEFAULT read: there is no `rich=1`
  here, and adding one would be a regression.** The session transcript
  (`/sessions/:id/transcript`) gates its expanded-card fields behind `rich=1`
  because that route is polled every few seconds and its slim shape is also what
  the sweep pushes to the cloud under a 1 MB frame cap. This route has neither
  problem: it is read on open and once per turn end, and it already builds the
  whole conversation to page it. A flag here would mean a client that did not know
  to send it sees a turn's tools while the turn runs (the SSE `tool` frames) and
  loses them the moment it ends, which is the exact defect these rows exist to
  prevent.
- **Budget the page for them: `limit` counts ROWS, not turns.** They are most of
  the rows and most of the bytes. Measured on a real tool-heavy conversation, 41 of
  a 50-row page were `tool`/`thinking` rows (9 prose messages) and they carried 72%
  of a 52.9 KB payload; two lighter conversations measured 40% and 67%. A client
  that wants N prose messages on screen has to raise `limit` or page back.
- Paging: pass the **first** (oldest) message's `id` of the current page as
  `before` to fetch the previous page. Cursors are positional and ephemeral —
  history compaction can rewrite them, so on a suspicious result just re-fetch
  the tail (no `before`).
- `404` with `code: "not_found"` for an unknown conversation id.

### POST /api/v1/conversations/:id/messages

Body: `{ "text": "your message", "agentId": "general", "images"?, "messageId"? }`
(`agentId`, `images` and `messageId` optional).

`messageId` (additive, 2026-10) is the client's own id for this message, the same
on every attempt of it (letters, digits and `_.:-`, at most 128; anything else is
ignored). A repeat of a message whose turn the server started, typically a retry
after an answer that never reached the client, gets that first POST's
`202 { "turnId": "…", "duplicate": true }` and starts no second turn, also while the
first turn is still running (where it would otherwise be a `409 turn_active`).

- **The primary decides.** On the cloud companion the id rides the relay
  (`server.chat.turn` carries `messageId`), and the primary answers a message it
  already took, whichever box the earlier attempt reached, with the ORIGINAL
  `turnId` and `duplicate: true`. A client that switches between the companion and
  the primary is answered once either way.
- **An id counts as taken once its turn started**: on the companion, when the
  primary accepted the relayed turn (or the companion answered it itself). A relay
  that provably never reached the primary, or that the primary refused because its
  own turn is running, ends the turn with the SSE `error` and gives the id back, so
  the retry after it runs.
- **A relay that may have reached the primary** (no accept came back in time, or
  the link died after the send) also ends with the SSE `error`, but KEEPS the id:
  the retry is relayed again under the same `turnId` and `messageId`, and the POST
  answers by the primary's answer to it: `202 { turnId, duplicate: true }` when the
  primary had it, `202 { turnId }` when it did not and runs it now, `409
  turn_active` when another turn holds the primary, and `503 primary_unreachable`
  (`retry: true`) when the primary is still out of reach, in which case the id
  stays for the next retry. The companion never answers such a message on its own,
  whatever its own relay did, because the primary may be running it. When the
  primary has not answered within the wait below, the POST gets its `202 { turnId }`
  and the outcome rides the SSE stream as for any send.
- **Waiting.** A repeat that arrives while the first POST's relay is still
  unanswered waits for it, and a second repeat waits for whichever attempt comes
  next. The whole wait is at most 20 s, inside the phone's own 30 s request
  timeout; a repeat still waiting then gets `409 turn_active`.
- The server keeps these ids in memory for an hour, per box. **A restart forgets
  them** (a deploy included): a retry that reaches the server after one runs again.
- When the primary answers a relayed repeat of a turn it already finished, nothing
  more comes from it: the companion ends the turn on the stream with a
  `message-end` carrying only `turnId`, and the client reads the conversation for
  the answer.
- Every user row of the conversation names the `messageId` it was sent under (see
  `GET /conversations/:id/messages`), which is how a client can tell that its own
  copy of the message has arrived without comparing words.
- A saved message (Save for later) claimed with this `messageId`
  (`POST /sessions/:id/saved/:savedId/claim`) is removed once this POST is answered `202`.

`join` (additive, 2026-11): `true` asks to send the message INTO the turn already
running on the conversation, the way a session's message goes into its running
turn on the web, instead of being refused. Only a text message with a `messageId`
can join; without `join`, or on a server that predates it, a send during a turn is
the `409 turn_active` below, as it always was.

- `202 { "turnId", "joined": true, "sessionId" }`: the running turn `turnId` took
  it. It went to that turn's lane session `sessionId`, whose queue
  (`GET /sessions/:id/queue`) shows the message waiting until the CLI has it, and
  the turn does not end until the message has its own answer. Its `message-end`
  carries the answers in order, joined by a blank line. The message's row in
  `GET /conversations/:id/messages` carries its `messageId` and is part of the
  running turn (`inFlight`) until the turn ends.
- `409 turn_active`: the running turn cannot take it now (its own message is not
  with the CLI yet, or the turn is ending, or the send into it failed). Keep the
  message and send it once the turn has ended.
- `202 { "turnId" }` with no `joined`: no turn was running any more, so the message
  started a turn of its own, as a plain send does.
- A repeat of a joined message (same `messageId`) is answered `202` under the same
  turn and is never sent into it twice.
- On the cloud companion the primary decides (`server.chat.turn` with `join: true`);
  an older primary refuses, which reads as `409 turn_active`.

`images` (additive) attaches image content blocks to the turn:

```json
"images": [ { "data": "<raw base64>", "mediaType": "image/png" } ]
```

- Up to 5 images; allowed `mediaType`: `image/png`, `image/jpeg`, `image/gif`,
  `image/webp`. Invalid/extra entries are silently dropped; oversized images are
  server-side compressed for the model.
- When at least one valid image is present, `text` may be empty (the model still
  receives the images). With no images, an empty `text` is still `400 bad_request`
  — behavior for old clients that never send `images` is unchanged.
- Images are stored to disk and referenced by path in persisted history (the
  transcript stays small); they are NOT echoed back on the messages endpoint.

- `202 { "turnId": "…" }` — accepted; the turn runs asynchronously. Watch the
  SSE stream for progress and the final text.
- `409 { "error": { "code": "turn_active", … } }` — a turn is already running
  on this conversation; wait for its `message-end` and retry.

Turns share the exact same per-agent serialization queue as the web UI's
WebSocket chat — a REST turn and a WS turn can never interleave on one
conversation, and turns fired from mobile also stream into the web UI.

**Where the turn runs (cloud companion).** A chat turn is answered by the
conversation's `claude` session on the PRIMARY box, even when the phone is talking
to the cloud replica: the replica relays the turn to the primary and forwards the
primary's stream back onto this conversation's SSE channel. It has to, because a
turn needs a session runner and the `claude` CLI, and the replica has neither.
Clients need no change for this.

Image turns relay too. The bytes travel on the image lane (the same narrow
host-side save a session attachment uses), and only the resulting host paths ride
the relay call, so the picture reaches the primary's model without a multi-MB
control frame. Nothing about the request shape changes for the client.

**When the primary cannot be reached, the companion may answer itself.** If the
relay PROVABLY never reached the primary (no live bridge to it, or a primary that
predates the relay) and the companion has cloud exec enabled with the `claude` CLI
installed, the companion answers the turn with its own `claude` session. The
stream is the same frames as a relayed turn, and `message-start`, `message-end`
and `error` carry the additive `"answeredBy": "cloud"` so a client can label the
reply (for example "answered from the cloud"). Clients that ignore the field keep
working. The reply's row in `GET /conversations/:id/messages` carries the same
`"answeredBy": "cloud"`, so the label survives a reload, and `GET /api/v1/status`
reports ahead of time whether the companion can answer at all (`cloudChat`).
That session is deliberately narrow: it has no Walnut tools, no shell
and no file editing, only reads inside its own working folder and web search. It
starts from the conversation history the companion already has, which is every
turn sent from the phone or the web chat. Turns typed into a session panel on
the Mac live only in that session on the Mac, so the companion does not see them.

The companion banks each such turn outside the synced data and hands it to the
primary once the bridge is back. The primary files it into the conversation
exactly once (by `turnId`, at its original time position), and its own session
for the conversation picks the turn up on its next reply. Until then the
companion's `GET /conversations/:id/messages` merges the banked turn into its
own copy of the conversation by time, once per `turnId`, so the reply stays
visible on the phone while it waits for the hand-over. When that copy is empty
but the conversation has messages (its history lives in a Mac session), the read
answers `503 primary_unreachable` rather than a page holding only the banked
turn, because a client that replaces its rows with that page would lose the rest.

In every other failure the turn ends with the SSE `error` frame carrying
"Walnut's primary is unreachable; the replica cannot answer on its own. Try again
when the primary is back.", sometimes followed by a short reason in parentheses,
so match on the prefix rather than the whole string. That covers a relay outcome
that may have reached the primary (a timeout after sending, for instance: a turn
that might already be running there is never answered a second time), a picture
turn, a companion without cloud exec or without the CLI, and an attachment that
cannot be handed over (too large, or the primary's host refuses it). Retry once
the primary is reachable; nothing is written for a turn that was neither relayed
nor answered. A turn is never relayed with only some of its pictures.
The additive `engine` field on the terminal frame reports which engine answered
(`"claude-code"`); it is informational only.

### GET /api/v1/conversations/:id/stream (SSE)

`Content-Type: text/event-stream`. Events (each has a monotonic numeric `id:`):

| Event | Data | Meaning |
|---|---|---|
| `message-start` | `{ "turnId", "answeredBy"? }` | A turn began. `answeredBy` (additive) is `"cloud"` only when the cloud companion answers the turn itself because the primary is unreachable; absent otherwise |
| `queued` | `{ "turnId", "position" }` | Turn accepted but waiting behind another turn on the shared agent queue (additive, may precede `message-start` by minutes). Also sent after `message-start` when the turn waits for an earlier, stalled turn on the same lane (see "A turn that stalls" below) |
| `text-delta` | `{ "delta" }` | Streaming assistant text chunk |
| `tool` | `{ "name", "toolUseId"?, "detail"?, "inputPreview"? }` | The agent invoked a tool. `detail` (additive) is the same one-line input summary the message rows carry (≤160+`…`, masked), so the activity line can read `Bash · ls docs/`; `inputPreview` (additive) is the same ≤2000-char masked `key: value` render the message rows carry, so an expanded live row shows what the tool was actually called with (`detail` prefers a Bash `description`, which is why the command itself needs this field); `toolUseId` (additive) pairs this frame with its `tool-result` |
| `tool-result` | `{ "toolUseId", "resultPreview"? }` | That tool finished (additive) — clears the activity line. `resultPreview` (additive) is the same ≤700+`…` masked excerpt the message row carries, so a finished live row can show its output before the transcript lands. Still no full output on this channel: the whole text is only reachable through the row's `detailRef` read. Only sent for a `toolUseId` whose `tool` frame this turn actually delivered, so an id you never saw open is never closed |
| `thinking` | `{ "delta"? }` | The agent is reasoning. `delta` (additive, optional) is the reasoning text — coalesced into ~120 ms batches, so treat it as an append, not one whole block. Clients that ignore it and just show a spinner keep working |
| `message-end` | `{ "turnId", "fullText", "engine"?, "answeredBy"? }` | Turn finished; `fullText` = complete reply. `answeredBy` as on `message-start`. On the cloud companion, a turn the primary had already finished (a relayed repeat of its message) ends with `{ "turnId" }` alone: read the conversation for the answer |
| `error` | `{ "message", "turnId"?, "laneStillRunning"?, "engine"?, "answeredBy"? }` | Turn failed. `answeredBy` as on `message-start`. `laneStillRunning: true` (additive) marks the stall notice of a turn that is not over (see below) |
| `message-late` | `{ "turnId", "fullText" }` | Additive. A stalled turn's answer arrived; always followed by a `message-end` with the same data (see below) |

- `tool`, `tool-result` and `thinking` arrive on **every** engine (a Personal AI
  CLI lane and a coding session alike), so an activity line can
  name what the agent is doing instead of blinking "Thinking…" for minutes.
  Subagent activity is deliberately NOT relayed: a delegated agent's own tool
  calls would overwrite the `Task` row the human needs to see.
- Nothing is emitted after a turn's `message-end` / `error`, with one
  exception: the stall notice below.
- **A turn that stalls while its lane keeps running** (no stream progress for
  15 minutes, the CLI still alive) is not over. Its frames:
  1. `error` `{ "message", "turnId", "laneStillRunning": true }`, the notice. The
     turn's guard is released, so the client may send its next message; that
     turn waits for this one on the lane and says so with `queued`. No error row
     is written. While it waits, the agent's other conversations are not held
     behind it.
  2. When the answer lands (the server waits up to 60 minutes), its row is
     written under this turn's `turnId`, then `message-late`
     `{ "turnId", "fullText" }` and `message-end` with the same data. The
     second one is the ordinary end frame, so a client that ignores
     `message-late` still ends the turn and refetches `GET .../messages`, which
     now holds the row.
  3. If a later turn is running on the conversation at that moment, the server
     then sends `message-start` `{ "turnId" }` for that later turn: a client that
     does not compare turn ids reads the late `message-end` as the end of the
     turn it is streaming, and this puts it back.

  If the lane dies or goes quiet again instead, the error row is written and no
  frame is sent (the notice already told the user). A lane that went quiet again
  (or ran past the 60 minutes) may still be in that turn, so the server
  interrupts it, and a turn waiting behind it is sent only once that turn has
  ended: it gets its own answer, never the stalled turn's. If the stalled turn
  has not ended 15 minutes after the interrupt, the waiting turn ends with an
  ordinary `error` and is not sent. A phone attached to the
  cloud replica gets the same sequence: the replica keeps listening for a
  stalled turn's answer after the notice, for up to 65 minutes. A stalled turn
  the replica did not relay (it was sent to the primary directly) sends its late
  frames only to clients on the primary; a phone that has since moved to the
  replica finds the answer in `GET .../messages`.
- **The live frames and the stored rows describe the same activity**, so a
  finished turn does not lose it: a `thinking` frame becomes a `kind:"thinking"`
  row and a `tool` frame becomes a `kind:"tool"` row on
  `GET /conversations/:id/messages` (same collapsed `text`, same `detail`), because
  both are read out of the CLI session's own transcript. A client may therefore
  render the live activity with the same row component it uses for history, and
  refetch at `message-end` instead of discarding what it drew.

- A `: ping` comment is sent every 25 s — treat it as keep-alive noise.
- **Replay**: the server keeps a ring buffer of the current turn's events.
  Connecting mid-turn (no `Last-Event-ID`) replays the whole current turn from
  `message-start`. Reconnecting with the `Last-Event-ID` header (or a
  `?lastEventId=` query param, for clients that can't set headers) replays only
  events after that id. Event ids are monotonically increasing across turns.
- The stream stays open across turns; you may keep one connection per open
  conversation screen.

### Notes

- `GET /api/v1/notes` → `{ "tree": [ { "name", "path", "type": "file"|"folder", "kind"?: "note"|"attachment", "children"? } ] }`
- `GET /api/v1/notes/content/Folder/Note` → `{ "content", "contentHash", "updatedAt" }`
  (the `.md` extension is implied; `404` if missing)
- `PUT /api/v1/notes/content/Folder/Note` body `{ "content", "expectedHash"? }`
  - `200 { "contentHash", "updatedAt" }` — written; use the returned hash as the
    next `expectedHash`. (The server may stamp a frontmatter id into new notes,
    so always adopt the returned hash rather than hashing locally.)
  - `409 { "error": { "code": "conflict", … }, "serverHash", "serverContent" }` —
    the note changed under you; merge against `serverContent` and retry with
    `expectedHash: serverHash`.
  - Omitting `expectedHash` = last-write-wins.
- `POST /api/v1/notes` body `{ "path": "Folder/Note", "content"? }`
  → `201 { "path", "contentHash", "updatedAt" }`; `409` if the note already exists.
- `DELETE /api/v1/notes/Folder/Note` → `{ "ok": true }`; `404` if missing.

Notes v1 shares storage and semantics (path safety, id stamping, index
reconcile, `NOTES_UPDATED` events) with the web UI's `/api/notes-v2`.

### Tasks

- `GET /api/v1/tasks?status=todo|in_progress|done` →
  `{ "tasks": [ProjectedTask], "syncedAt": "<ISO>" }`
- `ProjectedTask`: `{ id, title, status, phase, priority, project,
  parent_task_id?, due_date?, start_date?, wait_until?, created_at, updated_at,
  completed_at?, pinned?, unread?, watched_at?, background_at?, tags?, summary?, user_status?, org_role? }` — `summary` is truncated to
  ~500 chars.
  `phase` is one of `TODO`, `WAITING`, `IN_PROGRESS`, `NEED_ACTION`, `COMPLETE`.
  `WAITING` was added in 0.5.2 (a task parked until something happens; its
  `status` is `todo`); a client built before it should treat an unknown phase as
  `TODO`. `wait_until` (ISO datetime) is present only on a `WAITING` task that
  has a time at which the server wakes it by itself (1 day from the move into
  `WAITING` unless the writer named a time or asked for none).
  `category` was removed in projection v2 (2026-08); `project` is the single
  grouping layer (`""` = Inbox). `starred?` was removed in 2026-08 when the
  starred system was retired (pin + focus tier is the working set); it is an
  optional field, so a client that still decodes it just never sees it.
  `start_date` (added 2026-07) is the "when to begin" time that defers a task
  out of the web Now view; additive and optional, so older clients ignore it.
  `end_date` (added 2026-08) is where that working block ENDS: paired with
  `start_date` it gives the task a duration on the calendar surfaces, and it is
  independent of `due_date` (the deadline). Meaningless on its own, so the write
  endpoints refuse an `end_date` with no `start_date`.
  `unread` (added 2026-08-09) is the read/unread marker — present and `true` only
  when the agent produced output the human hasn't opened; omitted otherwise.
  Additive and optional. `PATCH /api/v1/tasks/:id` accepts `unread` to mark a
  task read from the phone.
  `watched_at` (added 2026-10) is when the user started watching the task (ISO
  datetime), present only on a watched task. A watched task stays in a Watching
  section at the top of the home task panel whatever its phase; watching changes
  nothing else (not the phase, the board tier, the pin or `unread`). A watched
  task that is done stays in the list past the done-retention window. Additive
  and optional, so older clients ignore it.
  `background_at` (added 2026-11) is when the task was put in the Background group
  at the foot of the task list (ISO datetime), present only while it is there. An
  open task with it is drawn in that group only, whatever its user status (never
  under Needs you, Working or Waiting); a completed one is drawn under Completed.
  It is no status and changes nothing else. A task is watched or in Background,
  never both. Additive and optional, so older clients ignore it.
  `parent_task_id` (added 2026-10) is the parent task's id (older rows may hold
  a short prefix of it), present only on a subtask. A subtask with no
  `start_date` of its own takes its nearest ancestor's for the Now view, as the
  web does; a client reading an older server sees no field and treats the task
  as having no parent. Additive and optional, so older clients ignore it.
  `org_role` (added 2026-10) is `"main"` on the CEO's task and `"lead"` on a VP's,
  omitted on every other task: the phone's session menu then offers the agent's
  memory and instructions (`GET /tasks/:id/agent-memory`, `PUT /org/nodes/:id`).
  Additive and optional, so older clients ignore it.
  `brief_at` (added 2026-11-25) is when an open Org node's Brief was last written
  (`GET /tasks/:id/brief` → `brief.at`), on `org_role` rows with a Brief only: the phone's
  Brief tab wears a dot for a rewrite not read on that phone yet, marked read when the Brief
  is opened (kept on the phone, as the web keeps its own in the browser). Additive and optional.
  `live_activity` (added 2026-10-28) is what a running task's session does now, read by
  the server from the session's stream (never the model's words), on running rows only:
  `{ kind: 'tool' | 'thinking' | 'writing', tool?, target?, since, turnStartedAt?,
  lastToolAt?, costUsd?, sessionId? }`, timestamps ISO; the client computes the spans
  and shows "No tool call for N min" after five quiet minutes. In memory, never stored,
  and never sent over the bridge (a phone on the companion gets it from `task-activity`).
  `result_report` (added 2026-10-28) is present only while the task's latest result
  (a reply's or a completion's `not_done`) left things not done and nobody settled them:
  `{ at, not_done: [string], result? }`; show it as Partial. Both additive and optional.
  `team_stop` (added 2026-10-28) is present while a team stop is in force under the task:
  `{ at, by }` (`by` is `human` or `task:<id>`); offer Resume the team. Additive and optional.
  `POST /tasks/:id/team-stop { when?: 'now' | 'turn_end', include_self? }` stops the task
  and every open task under it (live sessions, never the caller's own; armed triggers
  paused; `wait_until` and follow-up clocks taken off) and answers `{ root, stopped,
  atTurnEnd, kept: [{ taskId, sessionId, why }], pausedTriggers, clocksOff, tasks }`;
  `POST /tasks/:id/team-resume` turns those triggers and clocks back on and answers
  `{ root, resumedTriggers, clocksOn, skipped }`. Sessions resume on their next message.
  `sessions: 'keep'` on the stop (added 2026-10-29) pauses only the routines, triggers and
  clocks and stops no session (`team_stop.keptSessions: true` while in force).
  `GET /tasks/:id/wake-sources?team=0|1` (added 2026-10-29, read only, `team` defaults to 1)
  answers what would wake the task (and every open task under it): `{ root, members: [{ id,
  title }], routines: [{ id, name?, target, enabled, kind: 'trigger' | 'routine' }], clocks:
  [{ taskId, kind: 'wait_until', at }], stopped? }`.
  `PUT /tasks/:id/report` (added 2026-10-31) `{ state: 'needs' | 'working' | 'waiting', ask?,
  waiting_on?, waiting_kind?, next?, ask_kind?, ask_options?, ask_more?, user_kind?, user_kind_why?, user_kind_words?, user_kind_about?, close_why? }` → `{ task, phase, ask_kept? }` sets what the task waits on next from
  outside its turn, recorded with who set it (the caller's task, or `human`); the phase moves as the
  task's own report would (`phase` is the new one, or null). `needs` without an `ask`, or `waiting`
  without `waiting_on`, a `single` or `multi` `ask_kind` without 1 to 5 `ask_options` (a `multi` with one is stored as `single`) (strings, or
  `{ id?, label, recommended? }`), or options on `yes_no` or `text`, is `400 bad_request`; a completed
  task is `409 conflict`; `needs` set by a task (its own, its lead's, a VP's or Main's, not a person's) without `user_kind` and `user_kind_why` is `409 user_kind`. A `needs` that names a decision he answered is `409 same_ask` unless `same_ask_reason` says why it differs. A task whose own ask a task below it asks too (one decision id, or the sessions' own `FOR_USER_ASK_SAME`) reads `user_status.state: waiting`, `kind: task`, with `sameAsk { id, title, ask, at, team?, answered?, letter? }` naming that task (with `letter: true`, the letter `id` it left the decision to) (optional; older clients read the wait); `team` when that task is a teammate beside it (under one top-level task, or in a project one lead or VP leads) that showed the ask first; `answered` once the user wrote to that task after the fold, or a lead, VP or Main answered it there, and it asks no more. A task whose ask a lead, VP or Main answered with `POST /messages` `answers_ask: true` reads `waiting`, `kind: task`, with `answeredFor { by, byTitle, at, ask }` while it asks the same (7 days at most). The task's next own
  report replaces it. A question of the report before that the user has not answered stands (2026-12-26): a report that
  asks nothing keeps it (`state` stays `needs`, the new `now` and `next` are stored), and `ask_kept` says in one line how to
  end it: `close_why` (one line the user reads on its card; empty it is `400 bad_request`), with `ask_id` naming which one where
  the task asks several and keeps no cards (none named: `409 close_which` lists them, and nothing is stored). `close_why` led by that id
  (`ask-...: why`) names it too, also in a `needs` report whose `ask_id` is the new question's. One that was over already is stored all the
  same, and `ask_kept` says so; an id nobody knows is `409 close_which`. A `needs` report that asks another
  question (its `ask_id` is another or left out, and its words are not the very same) leaves it on a card of its own beside the
  new one, unless that report carries `close_why` for it.
  Op: `task_report_set` (and `task_update`'s `report`).
  `user_status` (added 2026-10) is the ONE status the user sees, present on open
  tasks: `{ state, kind?, ask?, source?, waitingOn?, until?, now?, next?, at?, stale?, work? }`.
  `work` (additive, 2026-12-26; `{ state, kind?, waitingOn?, stoppedBy? }`) is there only while a question
  asked before the last report is still open and the work itself stands elsewhere: the status it would read with no question.
  `state` is `needs` (only what the user alone can decide, approve or do; `ask`
  says what, `source` where it lives: `prompt`, `letter`, `choice`, `error` or
  `session`), `read` (added 2026-11-02: nothing is asked, only something to read;
  `toRead` = `result`, `answer` or `turn`, `waitingOn` its words; a server before it
  sent these as `waiting` with `toRead`, and a client that does not know `read` reads
  the phase, as for any unknown state), `working` (its session runs a turn, or, with
  `carriesOn` = `process`, `watch` or `clock`, its own build, test run or deploy goes on
  and brings it back), `waiting` (really blocked: `kind` = `task`, `time`, `machine`,
  `you`, `lead`, `outside`, `not-started`, `stuck` or `other`, `waitingOn` in words,
  `until` its next check; a snoozed task reads `waiting`, except a turn running now) or `done`. `now` / `next` are the session's own
  plain words from its last turn, written `at`; `stale` marks words a day old on a
  task that is not running. `stoppedBy: 'machine'` (added 2026-10-28) marks a task the
  machine stopped (a lost host, a restart, a dead process): Walnut resumes it and its
  lead restarts it, so it reads `waiting` (`machine`, or `lead` once Walnut gave up or a
  day passed), not `needs`. A `needs` from its own session (`source: 'session'`) carries
  `checkedAt` (when its session last confirmed the ask at a turn end, ISO; `checkedBy` is
  `session`), `watchedAt` (when a trigger of the task last ran: shown beside it, never a check,
  since it watches the task and maybe not this ask), and `unverified: true` once `checkedAt` is
  more than 4.5 hours old: show it as not verified, never as fact (added 2026-10-28). `snoozed`
  `{ until, ask? }` (added 2026-10-31) marks a task whose start date (its own or its nearest
  ancestor's) is still ahead: one that would ask the user reads `waiting` (`kind: 'time'`,
  `waitingOn: 'Snoozed until <date>'`) and `ask` keeps what it will ask then. A `needs` always
  carries a concrete ask: a worker whose turn ended with none reads `waiting` on its lead, a lead or
  Main with none `waiting` on the user (added 2026-10-31). `line` `{ text, by, byName?, at }` (added
  2026-10-31) is the task's own words for its state (the ask, what it waits on, or its next step),
  from its current report: `by` is `self` (its turn-end report), `task:<id>` (its lead, VP or Main
  set it with `PUT /tasks/:id/report`) or `human`. `askForm` `{ summary, kind, more?, options? }`
  (added 2026-10-31) is a session's `needs` in a one-click shape, from the same current report:
  `kind` is `yes_no` (answer `yes` or `no`, no options), `single` or `multi` (1 to 5 `options`
  `{ id, label, recommended? }`; one alone since 2026-11-30, a one-button ask, always as `single`) or `text`; `summary` is the ask in at most 120 characters, `more`
  its detail (at most 2000). `ask` stays the plain text for clients that do not read it. An answer
  goes into the task's session as one message, `Answer to "<summary>": <labels picked>. <own words>`
  (`askAnswerText` in src/core/user-status.ts). The server derives it (src/core/user-status.ts) and
  every surface shows it instead of the phase, so a `NEED_ACTION` phase alone is
  not "needs you". A client reading an older server sees no field and falls back
  to the phase. Additive and optional.
- Scope: all open tasks + tasks completed in the last 14 days (older
  completions are excluded from the projection).
- Provenance: `syncedAt` is when the primary box exported the snapshot. On the
  cloud companion the data is its copy of the Mac's tasks, sent by the Mac on
  every change, so it can lag by a copy round; treat it as read-only replica data.
- `503 { "error": { "code": "unavailable" } }` — projection not synced yet
  (fresh companion before the Mac's first copy round).
- `POST /api/v1/tasks` (additive, 2026-08) body `{ "title", "project"?,
  "priority"?, "due_date"?, "start_date"?, "end_date"?, "description"?,
  "pinned"?, "focus_tier"?, "group_id"?, "launch_cwd"?, "launch_host"? }` → `201 { "task": ProjectedTask,
  "placement": { "project", "group_id"?, "group_label"?, "folder_created",
  "inherited_from"?, "parent_task_id"?, "cwd"?, "tier"?, "title_shortened_from"?,
  "open_subtasks"?, "more_open_subtasks"?, "warning"? } }`.
  Same creation semantics as the web quick-add: omitted/empty `project` =
  config default → Inbox; a new project name auto-creates its registry row;
  **A program's run (additive, 2026-11-21):** `tags` holding `walnut:plugin-run`
  from a program's own call files the task as its program's own run
  (`src/core/sessions/plugin-run.ts` isProgramCall): the plugin's `plugin:<id>`
  caller sid, an outside caller naming its plugin in `x-walnut-plugin-id`, or
  the daemon gateway's anonymous caller sid `external` (how a plugin job's call
  reaches the leader). From anyone else (a session, a person, an unknown sid, a
  script naming itself) it is `400 bad_request` and nothing is created. Later
  `POST /messages` and `POST /tasks/:id/start` from such a call into that task
  are the program's own and keep it its run; no field of theirs changes;
  **Caller placement (additive, 2026-09-23):** when the `x-walnut-caller-sid`
  header names a session running a regular task (a "worker", not a Personal AI
  ask), an omitted `project` means THAT task's project, and a task landing in
  the caller's project joins the caller's folder, or a new folder holding both
  when the caller has none (`folder_created: true`, announced as
  `task:groups-changed`). When the caller's folder also holds work that is not
  the caller or its subtasks, the new task gets a SUBFOLDER of it instead,
  holding the caller, the new task and the caller's subtasks already filed there
  (`folder_created: true`; the event carries `parent_id`), so the folder tree
  follows the subtask tree. The task records a cwd only for the host a later
  start from the board would use (the project's default host), so a cwd never
  pairs with the wrong machine: `launch_host` / `launch_cwd` say where the
  caller is about to start it (a create-and-start client sends them); a `launch_host`
  other than the default records nothing, a `launch_cwd` alone (absolute) is
  recorded, and with neither the caller's own cwd is recorded when the caller
  runs on the default host and it is not just the project's default directory.
  Both are hints: they never change where the task is filed, and a non-worker's
  are ignored. An explicit `project` (`""` =
  Inbox) or `group_id` (`""` = no folder) always wins, and a folder never
  follows work into another project. Whatever a session files is that session's
  task's SUBTASK (`parent_task_id` = the caller's task, reported as
  `placement.parent_task_id`; the web board marks it with a Sub pill that leads
  back to the parent), wherever it lands: another project too, and from a
  Personal AI ask as well. A subtask filed into another project takes that
  project's source, not its parent's. No header or an unknown id: the old
  defaults, unchanged. A worker's new task is also born in the caller's board
  tier (pinned plus its focus tier, or unpinned) unless the body names `pinned`
  or a `focus_tier`; `placement.tier` then says which (`focus`, `satellite`,
  `wait`, a custom `ct_*` id, or `unpinned`). An ask keeps the old
  defaults for project, folder, tier and cwd (its own `Ask …` project is never a
  place for the user's work) and only adds the parent link. `placement` says
  where the task landed, because ProjectedTask carries no folder; `warning`
  appears when an inherited folder, parent or custom tier could not be applied
  (the task is still created: an inherited tier that no longer exists falls back
  to Satellite). `group_id` must be a
  folder of the resulting project: malformed, unknown, or another project's
  folder answers `400 bad_request`, as does a relative `launch_cwd`. On a
  REPLICA the caller is never a worker (it has no session registry), and a
  non-empty `group_id` answers `501 not_supported_cloud`.
  Implementation: `src/core/sessions/caller-placement.ts`.
  Project guard (additive, 2026-10-14): a worker caller that names another
  `project`, one that sends its tasks to an outside service, must pass
  `user_words`: the user's own words asking for that project, which name it
  (the whole name, or every word of it), else `409 project_elsewhere` and
  nothing is created. Since 2026-12-23 any other project needs no words (a
  host that is away cannot tell, and still refuses). A lead files in every
  project it leads. Humans, asks and callers with no session are
  never asked.
  Related open tasks (additive, 2026-10-26; since 2026-12-23 the create is never
  refused for them): when a session caller (a worker, an ask, a session with no
  task) creates, the answer also carries `related`, the tasks that look like the
  same work (at most 5 by shared words, best first, plus what search finds by
  meaning for a lead: `id`, `title`, `project`, `folder?`, `phase`,
  `user_status?`, `session_running`, `updated_at?`, `reason`, `your_subtask?`,
  `deliverable?`, `first_request?`, `latest?`, `found_by?`), and `related_hint`
  (one line: close the new task and send there when one of them owns the work).
  Absent when none. The body fields `confirm_new` and `new_reason` are retired:
  accepted, ignored, and no part of the idempotency fingerprint. A create with no
  caller (the board, the phone, the CLI), a replica and plugins get no list; a
  lookup that fails or runs past its deadline lists nothing.
  Implementation: `src/core/sessions/related-open-tasks.ts`.
  Depth limit (additive, 2026-09-28): a session's subtask sits at most 3 levels
  below a top-level task; a create that would go deeper answers
  `409 subtask_too_deep` and files nothing (`src/core/sessions/subtask-limits.ts`).
  Creates with no caller (the board, the phone, the CLI) are never limited.
  Team list (additive, 2026-10-01): when the new task became the caller's
  subtask, `placement.open_subtasks` lists the caller's OTHER open subtasks as
  `{ id, title, phase }`, most recently touched first, at most 10
  (`placement.more_open_subtasks` counts the rest); absent when there are none.
  A subtask owns an area, so a session filing more work sees the team it already
  leads and sends work for one of those areas there instead.
  Title brake (additive, 2026-09-30): a title over 60 characters from a session
  caller is cut to its head, the long form is stored as the description when the
  body has none, and `placement.title_shortened_from` holds what was sent
  (`src/core/sessions/task-title-brake.ts`).
  `priority` one of `immediate|important|backlog|none` (default from config).
  `start_date` / `end_date` (additive, 2026-08) let a client create a task
  already scheduled on the calendar (tapping a day, dragging a time range);
  both are ISO-8601 (`YYYY-MM-DD` or full datetime), and `""` or `null` means
  "no date" so a client can send the shape unconditionally.
  `description` is write-only: it is stored on the task but NOT returned in the
  slim ProjectedTask shape (which carries `summary`, a different field) — don't
  expect to read it back from `POST`'s response or `GET /tasks`.
  `pinned` (boolean) decides whether the task joins the pinned board; omitted
  means `true` (a task a person creates should not be invisible), and `false`
  keeps it off the board.
  `focus_tier` (additive, 2026-08-27) is which pin tier the task is BORN into,
  written in the same store write as the pin — so a client never needs a second
  request to place a new task, and a failed follow-up can never drop it out of
  the tier the user picked. Accepted values: the built-ins `focus` |
  `satellite` | `wait`, or a registered custom tier id (`ct_*`,
  from `GET /api/v1/focus/tiers`); the retired `backlog` (2026-08 to 2026-10)
  is still accepted and lands in `wait`. `""` or `null` means "not specified" so a
  client can send the shape unconditionally. Three rules to code against:
  a tier IMPLIES `pinned`, so sending only `focus_tier` still lands the task on
  the board; `satellite` normalizes to pinned with NO stored tier (the response
  omits `focus_tier` entirely, exactly like an omitted-tier create), because
  that absence is how Satellite is stored; and an unknown tier is a `400`, never
  a silent downgrade to Satellite.
  Errors: `400 bad_request` (missing title / bad priority / bad due_date /
  bad `start_date`/`end_date` / `end_date` before `start_date` / `end_date`
  with no `start_date` / non-string or unknown `focus_tier` / `focus_tier`
  together with `pinned: false`, which is a contradiction rather than a
  half-honored pair), `409 conflict` (project source conflict).
  Works on BOTH boxes (2026-08: the REPLICA's former `503 not_supported_cloud`
  gate was removed — the cloud companion writes to its local store and the
  task outbox syncs it back to the primary). On a REPLICA the new task shows
  up in `GET /tasks` only after the outbox→primary→projection round trip
  (up to a couple of git-sync cycles); render the `201` response optimistically.
- `PATCH /api/v1/tasks/:id` (additive, 2026-08) body — any subset of
  `{ "status"?, "priority"?, "due_date"?, "start_date"?, "end_date"?,
  "project"?, "title"?, "description"? }`
  → `200 { "task": ProjectedTask }` (the updated task in the same slim shape).
  - `status`: `todo` | `in_progress` | `done` (the server derives `phase` from
    it — a human-initiated `PATCH` may reopen a terminal task, same policy as
    the web UI).
  - `priority`: `immediate|important|backlog|none`; `due_date`: ISO-8601
    (`YYYY-MM-DD` or full datetime) or `""` to clear; `project`: any project
    name (`"Inbox"` or `""` = the Inbox; a new name auto-creates its registry row); `title`:
    non-empty, ≤500 chars (trimmed); `description`: write-only, same caveat
    as `POST /tasks` (not present in the ProjectedTask response).
  - At least one field is required (`400 bad_request` on an empty body).
  - Errors: `400 bad_request` (invalid value / no fields / ambiguous id
    prefix), `404 not_found` (unknown task id), `409 conflict` (project
    source conflict / blocked by active child tasks).
  - Works on BOTH boxes: on a REPLICA the update lands in the local store and
    a task-outbox op rides git-sync back to the primary (LWW-guarded there);
    the `200` response is the locally-updated row — render it optimistically,
    same as `POST /tasks`.
  - Additive fields (Wave 1, 2026-08): `start_date` (ISO date/datetime or `""`
    to clear — same gate as `due_date`) and `tags` (array of strings — a FULL
    replace of the task's tags; `[]` clears them; stored as key:value, see Task extras).
  - Waiting (additive, 2026-09): `phase: "WAITING"` parks the task until
    something happens; it stays in its board tier. A message into its session
    (a trigger fire, a human, a peer) moves it to `IN_PROGRESS`, and that turn
    ends as `NEED_ACTION` as usual, except that a turn a peer's message, a
    Walnut status notice or the session's own background work started ends back
    in `WAITING` with the same `wait_until` while the task still has an armed
    trigger that has not fired since (additive, 2026-10-26; a reply to the
    task's own request and a subtask's completion end the wait as before); a
    session turn that merely ends, a session
    error and a sync pull do not move it (a sync pull may only complete it).
    `wait_until` (ISO datetime, a duration from now like `"6h"` / `"3d"`
    (additive, 2026-10), or `""` / `null` for no clock) rides with
    `phase: "WAITING"` or onto a task already waiting (`400` otherwise): at that
    time the server wakes the task's session with a note, or hands the task back
    as `NEED_ACTION` + `unread` when it has no session. A move into `WAITING`
    that names no `wait_until` gets one 4 hours out (`DEFAULT_WAIT_HOURS`; 1 day
    before 2026-10-30), so a wait is never open-ended unless asked for. Any move
    out of `WAITING` clears `wait_until`.
  - A session parks a task only on a wait outside Walnut and the user (additive,
    2026-10-30): a `phase: "WAITING"` sent with `x-walnut-caller-sid` of a
    session, onto a task not already waiting, needs a trigger of the task's own
    (not one with `watches`), an unanswered request from its session, a subtask
    at work (`IN_PROGRESS` or `WAITING`), the caller being the task's lead, or
    `waiting_on` (a string naming the outside thing, not stored). Otherwise `409 wait_on_user` and nothing is applied; a `waiting_on`
    that names the user (`you: ...`, `the user to ...`, `your call`) is refused
    the same way. `POST /tasks/batch/phase` lists such ids under `failed`, and
    the replay of a session's queued park meets the same check. People (no
    caller header) are not checked.
  - A move into `WAITING` sends no letter, whoever makes it. The wait
    receipts of 2026-10-04 (one inbox letter per park a session made, opened by
    its `wait_report`, echoed back as `wait_receipt`) were removed on
    2026-10-05: a stray `wait_report` is ignored and the response no longer
    carries `wait_receipt`.
  - The main agent's task never parks (additive, 2026-10-25): `phase: "WAITING"`
    on it is not applied (the rest of the body is), and the response carries
    `phase_ignored: { "phase": "WAITING", "reason": "main_stays_active", "message" }`.
    A `wait_until` alone on it is `400 main_stays_active`. Its turn ends keep it
    `IN_PROGRESS`; it moves to `NEED_ACTION` only on a prompt for the human or
    an error.
  - A task that asks the user (a thread of its own in needs, or its report's own
    ask) is not parked by a session's call or by Walnut (additive, 2026-12-02):
    it moves to `NEED_ACTION` instead, and the response carries
    `phase_ignored: { "phase": "WAITING", "reason": "asks_user", "message" }`. A
    person's own pick (no session caller) still parks it.
  - Calendar window (additive, 2026-08): `end_date` joins `start_date` as the
    end of the task's working block, so a client can move or resize a task on a
    calendar with one PATCH. Both accept an ISO-8601 value, and `""` **or**
    `null` to clear (`due_date`'s frozen gate still takes only `""`). Rules,
    checked against the task's EFFECTIVE state (request values overlaid on the
    stored row, so a PATCH may send just one half): an `end_date` with no
    `start_date` is `400 bad_request`, and an `end_date` earlier than the
    `start_date` is `400 bad_request` (equal is fine). Clearing `start_date`
    cascades an `end_date` clear rather than 400ing, since removing a task from
    the calendar is a legitimate intent and an end with no start is not a state
    worth keeping.
- `GET /api/v1/tasks` additive filters (Wave 1, 2026-08): `project=` (exact,
  case-insensitive; `"Inbox"` or `""` = the Inbox), `tag=` (exact member match), `q=`
  (case-insensitive substring on the title). Combinable with `status=`.
- Adopt (additive, 2026-10-01): `PATCH /api/v1/tasks/:id` also accepts
  `parent_task_id` (a task id or unique prefix; `""` releases). The task becomes
  that task's subtask (a Worker pill on the board, a Leader pill on the parent);
  project and folder do not move. Errors: `404 parent_not_found`, `400` for the
  task itself or an ambiguous prefix, `409 circular_parent` when the parent is a
  descendant of the task, and for a SESSION caller (`x-walnut-caller-sid`)
  `409 subtask_too_deep` when the adopted subtree would sit below level 3 of a
  top-level task; a human is never limited. When the parent changed, the response
  adds `placement: { parent_task_id, parent_title?, previous_parent_task_id? }`,
  and the adopted task's live session is told through a Walnut notification.
- Worker moves (additive, 2026-10-29): when a session moves its own worker (a
  task whose parent is the caller's task), or a worker moves itself, to a
  `project` that sends its tasks to an outside service (and not one the parent
  leads), or the task itself is on one (a move there renames and completes its
  item), the body must carry `user_words`: the user's own words naming the
  project it goes to. Otherwise
  `409 project_elsewhere` and nothing is written. The same rule holds on
  `PATCH /api/tasks/:id` and a folder add with `move: true`. Humans, other
  sessions and workers of a Personal AI conversation are never asked.
- Watch (additive, 2026-10): `PATCH /api/v1/tasks/:id` also accepts `watched_at`:
  an ISO-8601 datetime (when the user started watching) starts watching, `""` or
  `null` stops (the field is then absent). Anything else is `400 bad_request`. It
  moves no phase, tier, pin or read marker. The web route `PATCH /api/tasks/:id`
  takes the same field (`""` stops), and agents set it with `task_update`.
- Background (additive, 2026-11): `PATCH /api/v1/tasks/:id` also accepts
  `background_at`: an ISO-8601 datetime puts the task in Background, `""` or `null`
  takes it out (the field is then absent). Anything else is `400 bad_request`. It
  moves no phase, tier, pin or read marker. Setting it ends a watch (`watched_at`
  goes), and setting `watched_at` takes the task out of Background. The web route
  `PATCH /api/tasks/:id` takes the same field, and agents set it with `task_update`.
- Threads (additive, 2026-11-18): `PATCH /api/v1/tasks/:id` also accepts `threads_on`
  (boolean): `true` turns the task's Threads on, `false` off (the field is then absent).
  Anything else is `400 bad_request`. A task row carries `threads_on: true` while they are
  on (never on Main or a lead, which always keep Threads). While on, the task's
  `GET /api/v1/tasks/:id/threads` and its thread routes answer as a lead's do; off, they
  answer `409 not_org_node`. A PATCH that reaches a replica's own
  route (the cloud companion, while the Mac does not take the forwarded call) and names `director`, `pure_leader`,
  `threads_on`, `threads_only`, `pr_auto_complete`, `pr_wake`, `walnut_agent`, `cwd`, `cwd_place` or `cwd_missing`
  answers `501 not_supported_cloud` and writes nothing of the body (since 2026-12-27; before, it answered 200 and
  the change was lost when the Mac came back). A thread push for such a task carries
  `url: /tasks/<id>?view=threads` instead of `/org?node=...`.
- A task's question is a thread (additive, 2026-12-01, experiment `ask_threads`): a thread Walnut
  opened for a task's question carries `askThread: { id, at }` (the decision it was opened for). A
  task that keeps no Threads of its own is served only those: `GET .../threads` lists them,
  `GET .../threads/:thread` reads one, `POST .../threads` with `thread` files his words on one, and
  `POST .../threads/open` with state needs stores its ask as the task's report (the report door's
  refusals apply) and answers `201 { task_id, thread, report }`; any other state answers
  `409 threads_off`, and every other route refuses as before. Off, all of them refuse again.
- `GET .../threads/:thread?unread=1` (additive, 2026-12-28) adds `unread_here: { read, told, covers }` to the thread: `read` is
  each of the node's messages he has not read, whole and in time order, `{ id, at, text, under? }` (`under`: the message of his
  it stands under, none for the card's first post; `id`: the reply's, or `opener`, `description` or his message's id for words an
  older version kept with no reply), `told` the ones that only tell how the work goes, and `covers` the time a `PATCH` with
  `reply` sends to settle exactly these (`src/core/org/unread-here.ts`). `[]` and `""` where nothing is unread and on a closed thread.
  The `unread` ids a node's read names come from the same list. `thread_get {"id", "unread": true}` reads it, and an id in the place
  of `true` goes on after that message when one answer has no room for all.
- `POST .../threads/open` (since 2026-12-21) and a node's `PATCH .../threads/:thread` (since
  2026-12-26) leave the thread in the state they give, answered with nothing to read on it included;
  until then both answered `409 nothing_to_read`. A card line with no words is still not written.
- Threads under a parent (additive, 2026-12-02, experiment `threads_layers`): a thread may carry
  `branchOf: { id, name?, by, at, via? }` (stored): `id` the thread (`th-...`) or named parent
  (`tp-...`) it branched from, `name` a named parent's name (for a thread, its title then), `by` the
  writer, `via` `said` (a session), `moved` (the user) or `split`. Parents nest without limit (2026-12-22): `branchOf` is the thread right above.
  With the experiment on, each thread an answer carries under a parent also carries `parent: { id,
  title, named }` and `rootOf: { id, name }` (projected: the top of its chain, `title` and `name` that
  thread's title), so a client that draws one level reads `rootOf` in place of `branchOf`; and with
  `threads_conversation_status` `treeStatus`, the most urgent of itself and everything below it, whatever the
  list left out, only when that differs from its own `status5.thread` (which every list and count reads). `PATCH
  .../threads/:thread` takes `branch_of` (a `th-` or `tp-` id; `""` takes it out) and `branch_name`
  (a named parent's name, for an Undo of its last branch); `POST .../threads/open` takes `branch_of`.
  A thread under itself answers `400`, under anything below it `409
  bad_input`, an unknown id `404 no_thread`, a closed thread `409 thread_closed`, a malformed id
  `400`. `POST /api/v1/tasks/:id/thread-parents { name, threads: [th-...] }` names a parent over them
  (`201 { task_id, parent: { id, name }, threads }`): a closed thread with no message, marked `group`
  (`th-...`; one stored before 2026-12-22 is a name on its branches, `tp-...`, until the node's next
  write makes it a thread, which that old id still names), `PATCH /api/v1/tasks/:id/thread-parents/:parent
  { name }` renames it (`404 no_thread` for one no thread carries). Moving or merging carries
  `branchOf` with the thread; the merged thread's branches hang under the thread it went into.
- The Requests of a thread (additive, 2026-12-25, experiment `threads_request_response`): every thread an
  answer carries to a client with no caller session (the web, the phone) also carries `requests: [{ ids,
  title, about? }]`, by when each was first asked: `ids` the user's messages (`tm-...`) that are one
  Request, in order, `title` what an agent calls it, `about` one line more, left out where it only says the
  title again. A title may change with no new message and no new time. The thread's first post is a Request too
  (additive, 2026-12-28): it comes first, `first: true`, its `ids` begin with `opener` and hold the user's messages typed
  on it that no agent titled, and its `title` is the thread's own, so a card that shows that name does not say it again. It holds a
  decision that no message of his holds. Absent with the switch off, and on
  a thread with no first post and no titled Request: a message in none of them is drawn as it was.
- Walnut's own placements (additive, 2026-12-02; Walnut makes none since 2026-12-28, the ones made stay, and `threads_layers_auto` is served on as `threads` is): `branchOf.via`
  may also be `walnut` (`by: "agent"`), a placement an older Walnut made by reading the threads; a client
  that knows only the first three values keeps the record and shows it as a parent like any other.
  A thread the user took out of a parent, or one Walnut placed that anyone took out or moved, carries
  `branchRefused: { at, apart: [ids] }` (Walnut never placed it again),
  and one Walnut's read judged carries
  `layersRead` (ISO time). `PATCH` with `branch_was.via: "walnut"` (the Undo of a take-out) is kept
  only with `branch_was.by: "agent"` from a person, on a thread whose refusal names that parent, and
  takes `branchRefused` off again; from a session it is written as the session's own placement.
  Counts (`shown_count`, `counted`) are unchanged: they count threads, never parents. An older
  client ignores both fields; an older server keeps `branchOf` on the threads it rewrites. Ops
  `thread_update` and `thread_create` (`branch_of`), `thread_parent`.
- Compact (additive, 2026-12-14, experiment `threads_compact`): a thread of `GET .../threads` and
  `GET .../threads/:thread` may carry `compact: { text, parts: [{ id, at, h? }], at, by, auto?,
  model?, undone?, apart? }`, several replies he has not read combined into one. `parts` are those replies,
  oldest first, each as `ack_answers` names it (his message's `tm-` id, or `"opener"` /
  `"description"`, with the time the words were written) and with `h`, a short mark of its words
  (a record written before 2026-12-15 has none); `text` is the combined words; `auto` is set when
  Walnut combined them by itself; `model: false` means the words are the newest reply's own. It
  marks nothing read: a client draws the combined reply only while its newest part (the last of
  `parts`) is still an unread reply with the same time and words and two or more of its `parts`
  are unread (`src/core/org/thread-compact.ts` `compactDrawn`, which gives the parts to
  acknowledge as `{ id, at }`), and acknowledges it with the usual `PATCH .../threads/:thread
  { ack_answers: <those parts> }`. `undone: true` (with `text: ""`): he undid that compact; it is
  never drawn, and tells every run but his own ask for that thread to leave those replies
  separate. `apart` (additive, on a record that stands): replies whose combining was undone before it, each still
  a reply of its own beside the combined one; a client draws from `parts` and need not read it.
  An older client ignores the fields and draws every reply as before; an older server keeps the
  fields on the threads it rewrites.
  `POST /api/v1/org/threads-compact/run { node, thread?, run? }` is a press of Compact. Since 2026-12-28 it
  combines nothing itself: the agent that keeps the thread is asked once to write one reply in their place
  (`thread` left out: each agent of the node's Threads with something to combine). It answers `{ compacted: [],
  skipped: [{ thread, why }], asked? }`: `asked` is what a run of Organize answers (below), absent when there
  is nothing to ask about (`skipped`, `why` one of `closed`, `few`, `compacted`, `undone`, `no_thread`). Until the agent writes,
  the replies stay as they are. A client that reads `compacted` alone finds none and draws the card as before.
  Pressed by him on one thread whose combined reply he had undone, the press takes the memory of that Undo off.
  `POST /api/v1/org/threads-compact/undo { node, thread, at? }` takes the combined reply off
  (`{ undone }`; false when the thread has none). `at`: the `at` of the record the caller drew; when
  the stored record is another one by now it answers `409 stale` and changes nothing.
  Both: `409 compact_off` with the experiment off (the message names the switches that are off),
  `404 no_thread`, `400 bad_request`, the threads
  routes' own refusals for a task that keeps no Threads, `501` on a replica. The user and a session
  call them alike.
  `keep` on the run (additive, 2026-12-17; needs `thread`): how the agent chooses a thread's unread
  replies are shown, the op `thread_compact`; the one way they are combined. It answers `{ compacted: [{ thread, title,
  parts, model, at }], skipped: [{ thread, why }] }`, `at` the `at` of the record written, `why` also `changed`, `later`,
  `failed`. A session's write leaves out the replies of a compact he undid (`undone` when no others are left to combine). `"latest"`: the newest
  reply's own words stand for them (`model: false`). `"combined"` with `text` (at
  most 4,000 characters): the caller's own words, checked against the replies; words that leave out
  a fact of the newest reply, or name one no reply gave, are refused with nothing written:
  `skipped: [{ thread, why: "words", miss: { why: "lost" | "made" | "long" | "empty", kinds, count, facts } }]`
  (additive, 2026-12-17; before, the newest reply's words stood in with `model: false`).
  `"combined"` without `text` is `400 bad_request` since 2026-12-28. `"apart"`: every unread reply stays a reply of its
  own, recorded as an Undo is (`undone: true`), and the answer is `{ compacted: [], skipped: [],
  apart }`; a combined reply he asked for himself stays (`skipped: [{ thread, why: "his" }]`). A
  `"latest"` or `"combined"` goes over a combined reply Walnut made by itself (it did until 2026-12-26). `text` is read only
  with `keep: "combined"` (empty or too long there: `400 bad_request`). Nothing is marked read.
  Nothing combines without a call of this route (2026-12-26; before, Walnut also did by itself).
- Organize (additive, 2026-12-14, experiment `threads_organize`): the key at the top of a node's
  Threads and its four actions (`compact`, `close`, `merge`, `stale`).
  `GET /api/v1/org/organize/actions` answers `{ actions: [{ id, name, line, never, prompt,
  default, overridden, at?, by? }] }`: `never` are the plain sentences of what holds whatever the prompt
  says, `prompt` what the message asks the agent, as in force, `default` the action's own.
  `PUT /api/v1/org/organize/prompts/:id { text }` saves his version (an empty text or the default
  restores the default; over 4,000 characters is `400 bad_prompt`), `DELETE` resets it; both answer
  `{ prompt: { text, default, overridden, at?, by? } }`.
  `GET /api/v1/org/organize/preview?node=` answers `{ compact, close, merge, stale, all, partial?, who }`, each action
  and `all` as `{ agents, cards, unreached }`: how many agents a press would ask about how many cards. Nothing changed,
  nothing sent. `who: { <action or all>: { agents: [{ title, cards }], more?, unreached: [{ title, cards, why }],
  moreUnreached? } }` names them for the confirm (`why`: `no_session` or `stopped`), at most 5 of each with the rest
  counted; an action with nobody to name has none. `unreached` counts the cards no agent takes now; a card asked the same within
  the hour is not counted. The preview answers by one deadline: `partial: true` when a count was cut short
  (it is then zero or a lower bound). (Until 2026-12-28 it counted threads, replies and pairs.)
  `POST /api/v1/org/organize/run { node, action, run }` asks the agents and answers `{ action, result }`. `action`: one of the
  four, or `all` (additive, 2026-12-28), which is one message to each agent with all four in it. `run` is required (the id of that
  press; `400 bad_request` without it). No card is changed by it: each agent does what it judges through its own
  ops. (Until 2026-12-28 `compact`, `close` and `merge` changed the cards themselves and answered what they changed.)
  `result`: `{ agents, cards, sent: [{ task, title, session, cards }], unsure?, failed:
  [{ task, title, error }], unreached, at, already?, askedBefore?, askedBy? }`, or `{ off: "threads_compact" }` for `compact`
  with Compact switched off. The request goes out
  once: the same `run` on the same node sends nothing new and answers that press's result with
  `already: true`, but for its rows in `failed`, which it tries once more; a card asked the same within the
  hour by any press on any node is left out (`askedBefore`, how many; `askedBy: [{ node, title,
  cards }]`, whose Organize asked them), and a press that so has nothing to send answers
  `already: true` too, with its own `sent: []`, never another press's rows. `sent` holds only
  requests handed to their session; `unsure` (rows shaped as `sent`) holds requests of that run
  kept as asked before they left with no hand-over recorded (the server stopped in between): they
  are not sent again within the hour. The record is on disk before the first request leaves, so
  this holds across a restart; when it cannot be written nothing is sent and the call answers
  `503 not_recorded`.
  `GET /api/v1/org/organize/merges?node=` answers `{ merged: [{ from, into, title, intoTitle,
  at }] }`, the merges on this node an Undo still takes back, whoever made them, newest first, at most 20
  (`from` and `into` are the ids `merges/split-back` takes, `title` the moved thread's; the page undoes one
  by `POST /api/v1/tasks/:id/threads/:from/undo { kind: "merge", at, thread: from }`).
  `POST /api/v1/org/organize/merges/split-back { node, from, into }` undoes a
  merge whole or not at all (`{ thread, messages }`: `thread` is the merged thread, back under its own
  id `from`; `409 not_merged` when there is none).
  `merges/apply`, `merges/skip` and `reopen` are gone since 2026-12-28 with the model that proposed and closed: a card is
  reopened by its own thread write.
  `POST /api/v1/org/organize/outdated { node, thread, why, check?, closes? }` flags a card as outdated with one
  line (`why` null or `""` takes it off) and answers `{ thread }`; the op `thread_update` sends its
  `outdated` argument here. `check: true` writes nothing and answers `{ ok: true }` when the same
  call would be taken: `thread_update` asks it before it writes its other fields, so with Organize
  off the whole call is refused and nothing is written; with `closes: true` (those other fields
  close the thread) a flag is refused `400 bad_request`, as a closed thread carries none. A thread may then carry `outdated: { why, at, by }` on every read; an
  older client ignores it. A thread the close action closed until 2026-12-28 carries `closed.by: "agent"`,
  `closed.settled: "organize"`, `closed.why` and `closed.pressedBy` (who ran the action); it is a
  close by rule, never his Acknowledge.
  All: `409 organize_off` with the experiment off, `409 organize_refused` (with `rule`: `seen`,
  `unseen_closed` or `decision_merged`, and `thread`, the id of the thread it is about) when a
  split back would break one of the server's rules, nothing written; a refusal's `message` names
  a thread by its title, never by its id; `404 no_action`; the threads routes' own refusals for a task that keeps no
  Threads; `501` on a replica. The user and a session call them alike, and every write records who
  asked.
- Threads modes (additive, 2026-12-01, experiment `threads_modes`): `PATCH /api/v1/tasks/:id`
  also accepts `threads_only`: `true` sets Threads only (the session page is the task's threads),
  `false` or `null` clears it; anything else is `400 bad_request`. `threads_on: false` clears it
  too. A row carries `threads_only: true` while it is set, and Main's and a lead's rows now carry
  their `threads_on` as well (under the experiment he can turn a leader's Threads off); a router's
  row never carries either. A client that does not know `threads_only` shows the task as On.
- Sweep of a Threads view (additive, 2026-12-14, experiment `threads_sweep`: "Sweep the Threads
  view: one key to the next card you have not seen"). Four routes under `/api/v1/org/threads-sweep/`,
  called by the user and by a session alike; each write's answer names its caller (`by`). Off, they
  answer as below and mark nothing read (`start` only takes off a moment left recorded). Leader only for the last three (`503 primary_only` on a replica).
  `POST .../start` answers `{ since }`: the moment the experiment came on for this install, an ISO
  time in config.yaml `experimental_on.threads_sweep`. The write that turns the experiment on
  (`PUT /api/config`) records it and the one that turns it off removes it, so it is new each time the
  experiment comes on; `start` records it only when the experiment is on with none (config.yaml
  edited by hand), and every later call answers it unchanged (two calls at once get the same
  moment). `since: null` with it off, or on a replica that has no moment yet.
  `GET .../older?node=<task id>` answers `{ since, node, all }`: how many cards hold only unseen
  words written before `since` (a card the list shows him, each unread answer and unread node entry
  older than the moment; a card with any unseen word from the moment on is not one), in that node's
  Threads view (exactly the cards `GET /api/v1/tasks/:id/threads` answers with `shown: true`: its
  own threads, a thread it handed to a task as that task's record, the threads of tasks below
  listed on it) and across every node.
  With the experiment off: `{ since: null, node: 0, all: 0 }`. `partial: true` when the read over
  every node ran past its 8 s (or the caller's `x-walnut-answer-by`): `all` counts what was read.
  `400 bad_request` with no `node`, `404` for an unknown task, `409 not_org_node` for a task that
  keeps no Threads.
  `POST .../ack-older { scope: "node" | "all", node? }` answers `{ batch, cards, answers, by, threads }` (`threads`: the ids of the cards it read): it
  marks exactly those words read (each answer's read mark, each node entry's, as `ack_answers`
  names them) on the cards of that node's view (`node` required) or of every node. It closes no
  thread itself, changes no thread's state, never reads a word written at or after `since`, and
  leaves a decision his to decide (the decision's own box is never read). A
  card whose every answer is then seen may close at its node's next
  turn end, as after his own Acknowledge. The
  replies those words are read as acknowledged too. Called by a session, it leaves holding words
  that are his own to read. `cards` and `answers` count what it
  changed; `partial: true` when it stopped at its deadline with cards left. `409 sweep_off` with
  the experiment off or no moment recorded.
  `POST .../keep-one { node, threads: [{ thread, keep?, covers? }], user_words }` (additive, 2026-12-24)
  answers `{ batch, kept: [{ thread, kept, keptAt, read }], skipped: [{ thread, why }], by, threads }`:
  each thread keeps one reply to read (the newest, or the box `keep` names) and every other one is
  read, none deleted. A session quotes the message of the user that asks for it (his whole message or
  a whole sentence of it, from the last 24 hours), else `409 user_words` and nothing is written.
  `why`: `no_thread`, `closed`, `decides` (it waits on his decision), `none`, `one` (only one is
  unread already), `no_keep`, `newer` (a result came after his message and would be read; `covers`, the time of the reply kept, says that later reply holds everything it said, and then it is read; another reply kept than the one named covers nothing), `snoozed`, `mixed` (it would not end with exactly one). `undo` takes it back.
  `up_to`, with `covers`, is the newest reply its writer had read: one that came after it is not held (`newer`).
  `POST .../keep-one/check { node, user_words }` only checks the quote and writes nothing (`{ ok, by }`, additive).
  `PATCH /api/v1/tasks/:id/threads/:thread` takes `covers` with `reply` (additive, 2026-12-24): the time of
  the newest unread reply the new one holds. The new one is then one more message on the card, and nothing
  else there changes for it (2026-12-28): a decision that waits keeps its words and choices, and the notes,
  the state and the snooze stay. `reply` on the card becomes its words only where a message says all it said.
  A `reply` with neither `covers` nor `state` on a thread whose decision waits is one more message in the same way
  (2026-12-28), with `since_you_wrote` or without; what a merge into it leaves open (`left_open`) is one too. New words for that
  decision come with `state: "needs"` or `decision: "same"`.
  `400` for a time later than the newest reply there. `409 thread_changed` when an unread result came after that time: nothing is written, and the message
  names the time to send. The same call sent again files nothing. The replies up to that time are no longer his to read: each reads
  `acted: { how: "done", in: <time of the reply that holds it> }`. Alone (no `reply`, additive) it says the
  reply that stands holds them: no words, no time change; `409 thread_closed` on a closed thread.
  `POST .../undo { batch }` answers `{ cards, answers, gone, reopened, by, threads }` (`threads`: the ids of the batch's cards): every mark of that batch
  goes back where it still stands as the batch left it. A card of the batch that Walnut closed as
  settled since is opened again first and comes back unread with the rest: it is in `cards`, and
  `reopened` (additive, 2026-12-15) says how many of `cards` were. `gone` (additive, 2026-12-15):
  how many cards of the batch he closed himself, a node closed, or that moved or merged away since;
  they stay as they are and are not in `cards`. A client reads a missing `gone` or `reopened` as 0.
  A batch is kept in the server's memory for 15 minutes
  and is taken back once: `410 undo_gone` for an unknown batch, one taken back already, one past its
  15 minutes, or after a restart of the server.
- Thread check (2026-11-25, experiment `threads_audit`): removed on 2026-12-18 with the experiment.
  `GET /api/v1/thread-audit`, `POST /api/v1/thread-audit/run` and
  `GET /api/v1/tasks/:id/threads/duplicates` are gone, and so is the op `thread_audit`.
- Threads benchmark (additive, 2026-12-16, experiment `threads_benchmark`): `GET /api/v1/thread-benchmark[?days=N][&task=<id>]`
  answers `{ on, days: [{ date, totals, nodes: { [taskId]: row } }], totals }`, newest day first (N from 1 to 90,
  default 7), where row = `{ at, counts, open?, audit?, complaints?, verdict, final?, backfilled? }`, counts =
  `{ messages, chat, opened, merged, mergedFast, mergeMsMedian?, kept, keptUntitled, keptOneMessage, nodeOpened, nodeMerged,
  splits, closed: { himself, his_word, walnut, node, reacted }, hisMerges, agentMerges }` (`chat`, 2026-12-17: of `messages`, the ones kept as chat on no thread; a row written before it reads 0), verdict one of `quiet`, `reasonable`, `too_many`, `too_few`, `mixed`, and
  totals = `{ counts, complaints, verdict }`. Since 2026-12-18 no model reads the day: a row written before then may still
  carry `read` (that older model read, as written, counted in nothing), and totals and the run's answer no longer carry
  `read` or `calls`. `POST /api/v1/thread-benchmark/run { task }` counts one node now and
  answers `{ taskId, ran, why?, rows: [{ date, row }] }` (`ran: false, why: "off"` with the experiment off; `202
  { running: true }` past 8 s, or sooner when the caller's `x-walnut-answer-by` is sooner). Both are leader only
  (`503 primary_only` on a replica); the read answers `503 busy` past 5 s. Op `thread_benchmark`.
- The plain line of an older question (additive, 2026-12-24): `POST /api/v1/tasks/:id/threads/:thread/question-lines
  { lines: [{ message, asks, about? }], undo? }` puts one plain line (at most 160 characters) at the head of a question he asked before
  `threads_request_response` was on, and answers `{ task_id, thread, written, left: [{ message, why }] }`. It adds that
  line only, and `about` (additive, 2026-12-26), its Request's description (`core/org/request-asks-fill.ts`); a question whose Request has a line already is left (`has_line`). `undo: true` takes off
  exactly these lines, with the experiment off too. Both work on a closed thread, which stays closed. A write answers `409 request_response_off` while the experiment is off.
- The title of a Request of his (additive, 2026-12-26, `threads_request_response`): `PATCH
  /api/v1/tasks/:id/threads/:thread { request: { in: "#18", title, about? } }`, or a list of 1 to 50 of them. `in` is the number of
  a message of his on that thread, in the Request to title; the answer carries `request_done`, a sentence for each. A closed
  thread takes it and stays closed. No title, or only numbers that are no message of his there: `400 bad_input`, nothing of the call written, the message holds the call
  that works; `409 bad_input` while the experiment is off. On a message it is `asks` and `asksAbout`; a Request with no `asks` on any
  message is drawn as his words, with no number.
  With `reply` in the same call (2026-12-31), the reply stands under the message `in` names and answers that one alone: every other message of his goes on
  waiting, and `to_fix` names them. A list that names several Requests answers none of them.
  `in` also takes the first post an agent opened the card with, by its number or its `rp-` id (2026-12-31).
  `messages: ["#12", "tm-..."]` (additive, 2026-12-30), 1 to 50 of his messages there: they go in the Request `in` is in, and `title` may be
  left out; with no `in`, in a new one with that `title`, headed by the oldest of them. A pick on a decision has no number of a Request: its
  `tm-` id or its place on the card names it. Only their place is written: no words, number, time, read mark, decision or count moves, and every
  message not named stays where it was (2026-12-31). The other line of a shared number goes along when one is named by its id, and so do a line
  that asks nothing and a pick on a decision asked there: `request_done` names each and says why. A message given two places, one that opens a
  titled Request with others in it, and one the user himself took out of that Request are not placed: the others are, and `request_done` says
  which was not and why. A list is taken so too, titles included (2026-12-31; it was all or none). `400 bad_input` and nothing written where
  nothing of the call can be done, or a new Request has no title.
  `POST /api/v1/tasks/:id/threads/:thread/request-count { request }` (additive, 2026-12-30) takes the same and writes nothing:
  `200 { task_id, before, after, also, refused }`, `before` and `after` each `{ loose, requests, to_decide, to_read, unanswered }`: his messages
  in no Request, the Requests, the messages still his to decide or read, and his that wait for an answer; `also` (2026-12-31) the messages that
  go along, each `{ group, message, why }`, and `refused` what would not be done, `{ group, message?, why }`; `group` is the place in the list,
  from 1. `{ requests: [...] }` in place of `request` (2026-12-31), 1 to 50 of them, counts them as calls made one after the other: `after` is
  what is left after all, and one of which nothing can be done is told in `refused` too.
- Older threads to today's shape (additive, 2026-12-24): `POST /api/v1/org/threads-one-shape`, asked for by hand, never made
  by the server itself (`core/org/thread-one-shape-run.ts`). `{ dry_run: true }` answers the numbers and writes nothing;
  `{ dry_run_at, nodes? }` writes, `dry_run_at` being the `at` of a dry run of the last 30 minutes (`409 dry_run_first`
  without one, `409 counts_moved` when a node nothing wrote on counts otherwise). The report: `nodes` `{ all, to_write,
  written, done_before, refused, skipped }`; `before` and `after`, each `{ threads, messages, characters, unread, decisions, unanswered,
  requests_wip, working }`; `not_adding_up` (`{ node, thread?, what, before?, after? }`: that
  node is not written; every number but `working` must be as it was, less what `joined` says), `joined` (`{ node, thread, reply, gone }`:
  words said twice in one Request, now one message), `joined_unread` (those that leave him one less to read: the fuller one of two he had not read), `stay_two`
  (the ones left two, with `why`, and a count for each), `his_between` and `short_after_long` (of those, words said twice with a message or a press of his between them, and a short text that came after the longer one that says it), `twice` (what that step did for `words` and for `questions` put twice apart: `joined`, `joined_unread`, `stay_two`), `no_reader` (threads no reader takes, left as stored) and `skipped` (nodes that dry run did not count, so not
  written), each `{ count, first, more }` with at most 50 ids. `unnumbered_nodes`: the nodes with a card a step left because its messages have no number yet. `status_otherwise` (2027-01-01): the cards a step left as they are because the card, a Request of it, a message that stays, what is unread, which questions wait for his choice and with what choices, which messages of his wait for an answer (a closed card's as if it were opened again), or its close would be otherwise with it (`core/org/thread-step-check.ts`), each `{ node, thread, step, what }`, and how many for each `what`; asked of every step but those made from a list or from what was lost. `into_request`: the Requests whose word changed because something he has to read or choose, on the card in none of them before, is in one now (`what`: `wip to read` and the like); the card's own word and numbers are the same. `requests_wip` counts the Requests the card draws at WIP. `said_twice`: the characters two joined texts both said, kept once. `steps` names what the run makes, in order: `told`, `said_once` (`words_and_decision`, between them, was made once on 2026-12-24 and is only taken back now: `409 step_is_over`); each is made once on a node, so a report counts what was still to do, and `by_step` gives `{ joined, joined_unread, stay_two, why }` for each. `step` beside `dry_run` or `dry_run_at` makes the steps up to that one alone; a write names the same as its dry run. Only those messages are put anew: all else is written as it was stored. Each node is copied as it is stored to
  `org/threads-before-wip/` first. `{ restore: "all" | [ids], step? }`, first with `dry_run`, then with its `at` as `dry_run_at`, takes the last step back (`step`: that one and those after it; the answer names it; `409 name_the_step` without it once a step was taken back and nothing was written since; `written`, with `step`: the `at` one write answered, and only what that write did goes back, the writes before and after it stay, `404 unknown_write` names those that stand when none has it; `409 name_the_write` without it while more than one write would go back, or only one that did not make `step`: nothing does, and the answer names each with its steps): a message that still reads as the
  change left it is what it was, everything written since stays. What each step left of each
  thread it changed is written down in `org/threads-before-wip/made/`, one file beside each copy, and the way back is read from there alone (`core/org/thread-one-shape-back.ts`). Its report adds `written_down`
  `{ nodes, copies, failed }` (`failed`: nodes whose threads, copy or way back cannot be read; taking one of them back is `409 not_written_down` when its way back is missing) and `unlike`: each message that is not as its copy and the way back say
  (`{ node, thread, reply, what }`, `nodes` by name, a count for each `what`; `written on since` is no fault, the others may be). `step: "merged_replies"` puts back what merges took
  from him before 2026-12-25 (`core/org/thread-merged-lost.ts` finds it, `core/org/thread-merged-back.ts` puts it), made only when named, that step alone, as often as more is found. Its dry run reads a closed record, those copies and the data folder's own git history (`history`: another
  repository of the same paths, inside the data folder or a task directory; for the dry run alone), and keeps what it found in `org/threads-before-wip/merged-replies.<time>.json`, which its write reads. The report adds `lost`: `merges` (`read` by place, `far`, `no_source` with `why` and `by_day`), `replies` by where
  their words stand now, `lost` (ids and times), `his_words` (his messages on those threads, and any that stands `nowhere` now), `old_marks` (replies with the old read mark and no act), `nodes.not_reached` past its 15 minutes; and `back`: `replies`, `mark` (`unread`, `read`, `told`), `by` (what told it), `closed`,
  `as_news`, `unread_open` (every one his to read on an open thread), `acts` (his act given back) and `left` with why. `202 { running: true }` past 8 s; `GET` answers `{ running,
  report }` of the last run. Ids and numbers only. 503 `primary_only` on a replica.
  `step: "merged_words_back"` puts back what the other merges dropped of the node's own words (`core/org/thread-merged-words.ts`): replies, questions, answers and first posts that stand
  nowhere now, each at its own time on the card the merge went into, as read, asking nothing; an older summary or description is not put back. Named alone like `merged_replies`, with its `history`. Its dry run
  adds `merged_words`: `merges` (`all`, `by_its_time`, those read from a version just before the merge and no look at the history in twelve hours; `no_source`, by id, those whose card that went was found in no version, so what they lost is not known, with the counts by reason in `why`; `groups`, old names of a group of cards, no merge; `unsure`, `with_loss`, and `into_gone`, those into a card that is gone itself, where nothing is put), `cards`, `words` by kind, `lost` (ids and times), `same_words` (not put, for the card says the same at another time), `not_in_it` (what another version of such a card held and the one read does not), `his_marks` (what the user had marked unread again or put aside himself: it could neither ask him now nor be over by no act of his), `his_nowhere` (messages of the user that stand nowhere: none is expected; none of these is put), `not_its_last` (of the messages on cards now that say they came from such a card, `of`, those its last version before the merge lacks though they are older: counted, not changed), and `back` as above.
  `step: "settled"` takes a list, by id, of replies he has nothing left to read in: `{ dry_run: true, step: "settled", settle: [{ thread, reply, in?, same? }] }` (1 to 500), then `{ step: "settled", dry_run_at }`.
  Each is stored handled by the node's word, never as an act of his (`acted.how` `done`); `in` names the newer reply on that thread that says it again and stays for him to read, `same` one of the same words it is made one
  with. No word is lost, decisions are never marked. The report's `settled` has `marked`, `folded` (`gone` is the one taken out) and `refused` with `why`: `no_thread`, `not_found`, `closed`, `a_decision`, `words_changed` (since the dry run, its own or those of `in`), `not_unread`, `put_aside`,
  `in_not_found`, `in_not_newer`, `in_not_before_him`, or `stays_two` (marked, only not made one). Restored like every step.
  An item `{ thread, reply, unread: true }` (2026-12-25) is the other way: his to read again, for an old rule marked it read and he pressed nothing (its act is `reply` or `legacy`), or this step marked it handled with an `in` that does not say all of it (`done` with `in`, which a reply written with `covers` leaves too), or its words were stored as only telling how the work goes and hold news (`told`, 2026-12-27). It is marked as any
  reply marked unread by its id is (`core/org/thread-ack-undo.ts`), so every record that says he read it goes with the act (his Acknowledge of the whole thread too), and `unread` rises by exactly those; a question of his whose only words were `told` ones has its answer then, and `unanswered` falls by it. The report's `settled.unread` names them; `refused` adds `his_press`
  (`ack`, `choice`, `reaction`, `close`), `other_mark` (`done` with no `in`), `unread_already`, `would_not_read` (put aside, say), `also_unread` (with `also_unread`, the ids of the thread's other messages that would read otherwise with it) and `would_change_more`.
  `reply: "opener"` (or that post's own id) names the thread's first post. An item with `closed: true` names one on a
  closed thread, which stays closed: without it such an item is refused as `closed`, and with it one on an open thread as `not_closed`.
  `step: "earlier_notes"` cuts the copy of an older reply from the end of a newer one ("**Earlier on this card:** ...", as writes kept it until 2026-12-23), only where that very text stands on
  the thread as another reply or as its first post: `{ dry_run: true, step: "earlier_notes" }`, then `{ step: "earlier_notes", dry_run_at }`. The report's `notes`: `cut` (the replies), `unread` (how many of them he has not read; they stay
  unread), `threads`, `left` (those whose note stands nowhere else: it stays) and `left_unread` (those he has not read that keep the copy, for no act known as his own read the older message (an `ack` with no `by` may be a session's), and its words stand unread in this one alone). Only `characters` changes. Restored like every step.
  `step: "summary_reply"` gives a card's summary that no message of it says a message of its own (`core/org/thread-summary-said.ts`): the summary's words, time, session and writer, an update, unread or read as the summary is, under the last thing
  he had asked by then. `{ dry_run: true, step: "summary_reply" }`, then `{ step: "summary_reply", dry_run_at }`. The report's `summaries`: `put` (the messages), `unread` and `unread_closed` (how many he has not read, on open and on closed threads),
  `open`, `closed`, and `left` (threads whose summary stays as it is, with `why`: `no_message` to put it under, `would_change_more` of what he sees, as on a closed thread that asks nothing of him and would with an unread message, or `next_write`, after which he would see something else). `messages` and `characters` go up by what was put, nothing else. Restored like every step, but for the number the next message gets.
  `step: "old_texts"` gives a first post or an answer that no message of the card says a message of its own (`core/org/thread-text-said.ts`): the text to the letter, its time, session and writer, under his message or the first post it stands on, as the
  answer it was; one text kept under several of his messages is one message, under the newest; one said under a press of his is of the Request he pressed on. It has the status the page shows for it now: one read by no mark of his own is kept as read by an old rule (`legacy`), or by the newer message in its place (`done`), never as an act of his. Only where nothing he sees changes. `{ dry_run: true, step: "old_texts" }`, then `{ step: "old_texts", dry_run_at }`; run `summary_reply` first.
  The report's `texts`: `put` (the messages: `reply`, `under` his message or `opener`, `characters`), `first_posts`, `answers`, `numbered` and `unnumbered` (threads whose messages had no number and have theirs, or still have none), `unread` and `unread_closed`, `open`, `closed`, `by` (how many are read by no mark of his: `rule`; `newer`; `no_status`, under a press of his, where the page says no status and counts nothing), `no_mark` (those by id, `open` and `closed` cards apart, for a reader to judge), `left` (texts that stay as they are, by place and `length`, with `why`: `question_waits`, his question there reads as waiting, often
  only till the next write of the node files the answer; `would_change_more` of what he sees; `next_write`, with it filed the next ordinary write of the node would open the card or change what he sees; `no_number`, which the next write of the node gives it; `no_request`, a press of his on a Request that is elsewhere; `letter`), and `copies_apart`: messages whose two copies are not alike, by `kind` (`kinds`, `kinds_open`: `mark`, `reply_has_more`,
  `copy_has_more`, `reworded`), with how long the older copy, the message and the one text a reader is given (`drawn`) are. `messages` and `characters` go up by what was put; `unread` goes down only where one text was counted for two messages of his. Restored like every step, but for the number the next message gets.
  A message with no number yet gets the one the node's next write would give it in the same change, with the texts under it (`numbered`: on how many threads), and so does a decision only such a card showed (`decisions`).
  `step: "asks_filed"` gives a decision that waits on him by its card alone (`ask`, `options` and no message that asks it) that message (`core/org/thread-ask-said.ts`, by the write's own rule in `ask-unfiled.ts`), in the Request it was asked in. It waits on as it did; its words are no longer counted a second time as an unread summary (`fewer`). Its answer names each (`asks.put`), and in `asks.left` why a card stays as it is: `would_change_more`, `next_write`, `his_words`, `no_number` (its messages have no number yet to put it under: run `old_texts` first), `asked_before` (its own id was asked and settled on the card) or `requests_off`.
  `step: "merges_said"` gives each merge made before 2026-12-28 the message a merge writes since (`core/org/thread-merges-said.ts`): the old title as a link, at the time of the merge and acknowledged from then, so nothing he sees of what was there changes. Its answer counts the merges (`merges.found`), names each message written with the thread that came in (`written`, with `open` and `closed`) and each that said what a merge left open and got its mark (`marked`), and in `left` why a thread stays as it is.
  `step: "decision_pairs"` makes one message of a decision and the answer stored beside it when both were one block of one turn (`core/org/thread-decision-pairs.ts`), as every write stores it now. It finds them itself, by what was stored: both name one write (`found.write`), or have the very time of one turn's end (`moment`) or, in what was stored before a message named its write, times at most a minute apart with nothing of his in between (`end`), or a `thread_update` put the decision and the end of the same session's turn filed the answer, with nothing else the user asked there in between (`turn`). Joined only where the words are the same to the letter or one holds the other whole (`words`: `same`, `decision` or `answer`, whose words stay); the decision keeps its id, time, choices, his pick and his read mark, and names in `for` what the answer was to. One decision stored twice by one write, with an id each, is one too (`again`): the one he answered stays, else the one that waits, else the one stored last. `joined` and `threads` count them, `stay` and `why` the pairs that stay two (`other_words`: two blocks, rightly two messages; `status_otherwise`: an answer that stands unread beside its decision would be one less to read, or the card or a Request would stand otherwise; `unproven`: the same words with no such proof, `apart` in seconds and what speaks against it in `lacks`; `holds_more`: the answer has a field the decision has not, its name in `holds`), `pairs` and `stays` name the first 50 by id. Made only when it is named, again whenever there are more.
  `step: "last_word_id"` stores on each card the id of the message its last word is (`last`; `core/org/thread-last-id.ts`), as every write does now. Its answer's `last_word_id` counts cards, open and closed: `put`, those that get one, by how it was found (`same` words and time, or the same words at an `other_time`); `stay`, the rest: `named` has an id whose message is on it, `gone` one whose message is not, `his` stands on the user's own words, `none` on words no one message says. The first 50 of `gone` and of `none` are listed by id. Nothing else of a card changes.
  `step: "in_request"` stores on each card its Requests as records (`reqs`: `id`, `n`, `title`, `about`, `said`, `sawTo`, `with`) and on each message and reply the id of the one it is in (`in`; `core/org/request-records-step.ts`), as every write does now. They are the Requests the card draws, so nothing he sees changes. Its answer's `in_request` counts open and closed cards apart (`threads`, `requests`, `messages`, and `wip`: Requests at work or waiting for a result) and names, by id, messages in no Request (`none`) and cards left as they are because what would be stored is not what is drawn (`apart`), and two merged cards drawn as one Request only by where the words stand, which get two (`beside`). After a way back, of this step or of an older one, run it again before anything reads the records: a way back leaves them half on a card written on since.
  `{ counts_only: true, tasks: [ids], dry_run: true }`, then with its `at` as `dry_run_at` in place of `dry_run`: for tasks nobody but the server may open (`core/org/thread-one-shape-counts.ts`). `old_texts`, `copies_joined`, `asks_filed`, `merges_said`, `message_ids` and `last_word_id` are made in one run of the tasks named, by id or its first 8 characters or more (`404 unknown_task` says which of the names, by their place in the list, are not one task). The answer is counts alone: `{ counts_only, ok: true, dry_run, at, counts, requests_untitled?, written_on? }`, no id, title or word, in an error, in the last run `GET` gives and in the log neither. `counts.unreadable` says how many of `cards` the server itself cannot read (no page draws them and no step tells of them). `counts.message_ids.unnamed` says how many messages have no id even then. These are asked to be the same on each card before anything is written, in the dry run too, and the store must then hold that very change: the user's own words to the letter, every other line (but for the message an older merge gets, counted with its length), what is unread, what waits for a choice, how it is closed, and what is put aside. When one is not the same, the counts are not the dry run's, or it was cut short, all of it is taken back: `{ ok: false, failed, taken_back?, written_on? }`, `failed` one of `his_words`, `words`, `unread`, `decisions`, `closed`, `put_aside`, `counts`, `refused`, `run`, `cut_short` (a run before this one; it is taken back first, then ask again: a server that went down in a write leaves those cards half changed until that call), `way_back`. `taken_back: false`: a card still stands as the run left it, and every call says so until `restore` was asked for. A card somebody wrote on while it ran keeps that (`written_on`: how many). Its copies stay on this machine, `cache/threads-before-wip-here/`: in no git history, backup or standby copy. `{ counts_only: true, restore: "all" }` takes back all of it; the numbers given to messages stay used.
  `step: "message_ids"` gives the first post's copy among its replies the post's own id (`core/org/thread-message-ids.ts`), as every write stores it since 2026-12-29. Nothing he sees changes, now and after the next write, else the thread stays (`ids.left`). `ids`: `threads`, `copies`, and `unnamed`: how many other messages have no id; the next write of their card gives them one, no step does.
  `step: "follows_joined"` only counts (`core/org/thread-follows-joined.ts`), on open cards: `requests` now and `left` when each question an agent linked to another (`followsTo`) is in that one's Request, `top` the 20 cards with the most, `pairs` the list to give `one_request` as `join`, `would_end` the pairs left apart because a question of his that waits would read as answered (`waits`), and `not_joined` with `why`, as `one_request` refuses.
  `step: "requests_untitled"` only counts (`core/org/thread-requests-untitled.ts`), on open cards: his Requests with a title (`titled`) and with none (`untitled`, on `on_cards` cards), first posts
  with none (`first_posts`, by what made the card: `made_by`), and of the AI's messages of the last 24 hours (`last_24h`) how many were `written`, stand under an untitled Request of his, and are in no Request (by door; `unknown`: the door is not on record). A decision always stands in one. `tasks` says for each task with one missing whether it can still write (`open`, `finished`, `no_session`, `gone`). `where`
  names each by id. The answer of a `counts_only` dry run holds the same numbers, with no id.
  `step: "read_unseen"` only counts (`core/org/thread-read-unseen.ts`): the messages a reply or a press marked read while they were still unread, from the step's fixed start date on. Its answer's `read_unseen` names those put aside until later (`aside`, with `until`) and those that came at most a minute before that act (`after`, `gap` in seconds), and counts those of the last 10, 60 and 300 seconds (`within`). `step: "settled"` with `unread: true` gives one back: unread, or put aside until its time where that is still to come. Beside it stand `typed_missed`, the messages an answer typed in a decision's field did not mark read though the card had drawn them (`at`, `answered`; `drawn` where the card is known to have drawn it; `settled` marks each handled), and `lost_decisions`, decisions stored as plain messages (`waits`: the card asks it still and nobody answered it; `settled` with `asks: true` makes it a question again, else it refuses it: `asks_no_more`).
  `step: "copies_joined"` stores a message kept in two copies that differ (the first post's own text, the answer kept on his message or the card's summary beside the stored message) as the one text the page and the phone are given today (`core/org/thread-copies-joined.ts`, by `thread-one-wording.ts`). A card is written only when it is
  served the same to the letter before and after, every line of each replaced text stands in what replaces it, and the next ordinary write leaves it so. The report's `copies`: `count`, `threads`, `open`, `places`, `kinds`, `lines` with `lost` (always 0), `characters` it is longer by, `joined` by id with lengths, and `left` with `why`. Both older copies are in the backup.
  `skip: [ids]` with a dry run names tasks and threads (whole ids, or the first 8 characters or more) the run leaves out: a task's threads are not read, a thread is passed by and counted nowhere. The write that follows keeps to that list; `left_out` says how many tasks and threads it was. A name of no task, and of no card on a task that is read, stops the run (404 `unknown_skip`), the dry run and the write.
  `step: "questions"` adds what is gone of the decisions he settled before 2026-12-25 (`core/org/thread-questions-lost.ts` finds it, `core/org/thread-questions-back.ts` adds it): the question itself where only his pick stands on the thread, as a
  message settled by that pick, the detail and recommended mark of the choices (`choices`) on a question that keeps its labels alone, and which one he picked (`acted.pick`) where the question does not say it and his own message, the letter or the Board does. No text or act that is there changes, and nothing he has to read or decide does. Dry run, `history` and write as for `merged_replies`.
  The report adds `questions_lost`: `picks` (`all`, `with_message`, `asked_still`, `no_message` on open and closed threads, `answered_twice` (of those, answered again under the same id: the first asking comes back), `found` by place (`took`, `item`, `copy`, `git`) and by what it has (`whole`, `labels`, `words`), `no_source` with `why`, `by_day` and ids), `labels_only` (`all`,
  `asked_still`, `found` by place, `nothing_more` for those that never had more than labels, `no_source`), `picks_unsaid` (`all`, `found` by `took` or `item`, `own_words`, `no_record`), `nodes.not_reached`; and `questions`: `asked`, `choices` and `picks` (how many of each are added), `threads`, `by` place, `asked_open` (each question put on an open thread) and `left` with `why`: `there`, `no_words`,
  `no_time`, `no_message`, `only_one_that_waits` (its thread's one message still waits for an answer), `would_change_more`, `not_its_labels`, `pick_there`.
  `step: "answered_by"` (2026-12-25) ends the wait of his messages that read as answered by nobody (`status5.unanswered`) and are not: its dry run is given
  `answers: [{ thread, message, reply }]` (a reply under another request of that thread answers the message too: the reply's own `for` takes the number of the
  message's request) and `no_answer: [{ thread, message }]` (it asked for nothing: the message holds `asksNothing: { by, at }`), at most 500 of each; its write puts down those facts alone, no word,
  act, read mark or time, and `unanswered` drops by exactly those. `did_ask: [{ thread, message, reply? }]` (2026-12-29) goes the other way: a message that holds `asksNothing` and did ask loses that mark, on a closed thread too, and its `reply` answers it; `unanswered` grows by none but those. `not_by: [{ thread, message, reply }]` takes back an answer that was said before the message it is put down as the answer of; `again` names what then waits. The report adds `answered_by`: `answers`, `no_answer`, `did_ask` (`waits`: `now`, `by_meaning` where only its words still say that it asks for nothing, or `once_numbered` where it has no number yet: the thread's next write gives it one, and it may wait from then on), `not_by`, `early` (each such answer that still stands), which two a dry run with no list gives alone, and `refused` with `why`: `no_thread`, `message_not_found`,
  `reply_not_found`, `closed`, `no_number`, `another_node` (the reply is of another node's numbering), `same_request`, `reply_before_message`, `not_waiting`, `still_waits` (a reply that only says "on it", or a message
  still on its way), `answers_more` (it would end the wait of a message of the same number that is not on the list), and for `asks` `not_marked`, `still_waits` (its `reply` does not end its wait) and `moves_another`; for `not_by` `not_its_answer` and `reply_after_message`.
  `step: "reword"` (2026-12-26) puts a few words of a message of the node otherwise (`core/org/thread-reworded-list.ts`): its dry run is given `reword: [{ thread, reply, from, to }]`, at most 50.
  `from` becomes `to` in that message and in every place the thread keeps that same message (its request's `answer`, the summary, a `tldr`, `latest`, the first post, the `description`); no time, act, read mark,
  status or order moves. The report adds `reword`: `changed` (`places`, and `still`: the lines beside it, `question`, `choices`, `tldr`, `latest`, `title`, `description` or `earlier note`, that say `from` in words of their own and are
  left) and `refused` with `why`: `no_thread`, `reply_not_found`, `his_words`, `decision` (a question on a card that holds one of a task's report, a letter or a Board choice, which keep the same words; any other keeps its id, its question, its choices and since when it waits), `not_there`, `more_than_once`, `same_words`, `no_room` (a place would pass its cap).
  `step: "one_of_two"` (2026-12-26) makes one message of an answer stored twice, under two requests of his (`core/org/thread-one-of-two.ts`): its dry run is given `pairs: [{ thread, reply, other }]`, the ids of the two in
  any order. The one under the newest request stays, with its id, time and words, and names the others in `for`; of two of which one corrects an answer (`replaces`) that one stays, by the answer it corrects; it reads as handled when he pressed on either, else as his to read when either was. The report adds `one_of_two`:
  `made_one` (`stays`, `gone`, `answers`: the numbers of his requests, `read`) and `refused` with `why`: `no_thread`, `not_found`, `not_the_same_words`, `a_decision`, `first_post`, `same_request` (both under one message: that is `said_once`), `two_answers` (of one request, said by two turns),
  `another_node`, `no_number`, `named` (another message names the one that would go), `corrected` (a later message replaces the one that would stay), `holds_more`, `would_change_more`.
  `step: "chat_answers"` (2026-12-26) files the chat's own answer under a message of his that stands on a card with none (`core/org/thread-chat-answers.ts`): its dry run is given `chat: [{ thread, message, at }]`, `at` the
  time of the agent's chat message that answered it, and reads those words from the chat of the session the message went to, Walnut's card lines and about line left out. With `dry_run_at` each is a reply of that time, read, and the message's `answer`; nobody is told. One answer is stored once: two messages
  named with one time get one reply, under the newest, that names the other in `for`; words that stand on the card already, from after his message and within a minute of that time, are linked, not stored again. The report adds `chat_answers`: `filed` (`message`, `reply`, `characters`: 0 when nothing new was stored for it) and `refused` with `why`: `no_thread`, `message_not_found`, `no_number`, `has_answer`, `another_node`, `taken_off` (the node took that answer off his message), `still_waits` (the words stand there as news of the work, so he would wait on), `no_session`, `bad_time`, `before_message`, `chat_not_read`, `no_words_then`, `two_then`,
  `names_another_card` (its lines name another card too, so some of its words are that card's).
  `step: "placed"` (2026-12-26) puts a reply that was filed under the wrong Request under the message it answers (`core/org/thread-placed-list.ts`): its dry run is given `place: [{ thread, reply, message }]`, all by id. The reply keeps its id, words, times, kind and
  read state, and is named next in that message's Request. The copy of its words in the `answer` of the message it leaves goes with it, or is gone where that message has an answer already (`copies`, in characters: all that `characters` may drop by). The report adds `placed`: `moved`
  (`reply`, `message`, `from` and `to`, the numbers of his Requests), `waits_again` and `waits_no_more` (his messages, all that `unanswered` may change by), `copies`, and `refused` with `why`: `no_thread`, `reply_not_found`, `message_not_found`, `first_post`, `a_decision` (it waits on him),
  `already_there`, `no_number`, `another_node`, `before_message` (he wrote that message after the reply), `taken_off` (the node took that answer, or a later one, off his message), `named` (another message names the reply where it stands), `corrects` (it corrects a reply there), `would_change_more`.
  `step: "one_request"` (2026-12-27) makes two Requests of his that are one question one (`core/org/thread-one-request.ts`): its dry run is given `join: [{ thread, keep, join, title? }]`, a message of his in each. The Request of `join` becomes part of the one of
  `keep`, by the mark an agent's `same="#57"` leaves (`sameAs`, `asksAgain`), under the title of `keep` or the given one; no number, word, time, read mark or reply moves, and what each was called is kept in the dry run's file. Taken back, a message
  that came since into the one Request stays with `keep`, but for a line that got the very number of `join`. The report adds `one_request`: `joined` (`into` and `from`, the numbers, and `messages`, how many of his are in it), `waits_no_more` (his messages the other's
  answer stands for now, all that `unanswered` may drop by), and `refused` with `why`: `no_thread`, `not_found`, `not_his`, `no_number`, `same_request`, `apart` (he took the two apart himself), `no_title`, `out_of_order`, `would_change_more`.
  `step: "posts_titled"` (2026-12-30) gives the first post of older threads a title (`core/org/thread-posts-titled.ts`): its dry run is given `titles: [{ thread, title, about? }]`, at most 500, each written by an agent that read the card. Only the title and its line are stored: no word, number, time or read mark moves, and no session is told. The report adds `posts_titled`: `titled` (`node`, `thread`) and `refused` with `why`: `no_thread`, `no_first_post`, `has_title`, `no_title`, `given_twice`.
  `step: "question_given"` (2026-12-29) stores the question of a decision that waits on him and keeps none, only words that hold it (`core/org/thread-question-given.ts`): its dry run is given `asks: [{ thread, reply, ask }]`, `ask` letter for letter as it stands in that
  message. It is stored on the message, and on the card where the card asks that decision now, and the message keeps that its words hold it (`askSaid`, a key of the two), and a client's read leaves the question out of both, so no line of its own is drawn for it; an agent's read has it; no word, id, time, act or read mark moves, and `characters` grows by those questions alone. The report adds `given`: `stored` (`reply`, and `card`: the card took it too), and `refused` with
  `why`: `no_thread`, `reply_not_found`, `not_waiting`, `has_question`, `not_there`, `no_room`, `card_asks_another`, `would_change_more`, `next_write` (an agent's next write would change what he sees).
  `step: "swept_back"` is a door of its own on the same route (`core/org/thread-swept-back.ts`): closed cards an older release
  deleted a week after their close, put back from the data folder's git history. `{ step, dry_run: true, nodes?, history? }` answers
  how many come back and on how many tasks (`cards`), which of them hold something the user never read or chose (`unread`, each `{ thread,
  node, closed, replies, questions }`; they come back closed, and what of it would be unread or ask something at a reopen is over by the put-back: `put_back` counts its `replies`, `questions` and `posts`; what the user marked unread again or put aside himself stays so, and `his_marks` names those cards; `shows_at_reopen` names any card that would show or ask something else after the user's own reopen, run on each in memory: none is expected; what was on its way to a task when it was deleted is not sent, now or after a reopen: `on_their_way` lists the cards with such words of the user, `{ thread, node, messages }`, `not_sent` where they never left (the message says it was not delivered) and `queued` where they were in a session's queue once (`delivery.state` `sent`: whether they were read is not known), and counts those `of_agents`), the cards with a message
  of the user nobody answered (`unanswered`: `cards`, each `{ thread, node, messages, asked, closed, by, how }`, `closed_by` with how many of them the user (`human`), a task or Walnut closed, and `newest`), those left out and why, by id (`left`, where each row of `would_show` has its `why`: `card_under_it`, a card in sight hangs under it, or under another that comes with it, so it would be in sight too, or `not_ended`, something on it no mark ends (`marks` names what: `question`, `card_question`, `reply`, `answer`, `first_post`, `summary`, or `older_answer_mark`, `older_summary_mark`, which no page shows); written only when `threads` names it, and `put_in_sight` names those then in sight; `card_above_it`, a card that is there and out of sight would come in sight with it: not written, so cards that hang under each other are asked for in one call, or from the lowest up; `others`; `unsure`: it may have said more than the version found, for a newer one cannot be read or another holds a message, an answer, a choice, a first post or a last word that is nowhere now (`messages_missing`: the message's id, `<id> answer`, `<id> acted`, `first_post`, `last_word`, or `at <its time> …` for one with no id), written only when `threads` names it; each with its `kind`, `beside` (no version before the one taken had it: it is on another machine's side; else it was taken off on the way) and `words_here` (the card says the same at another time), and `missing_by_kind` with `all` and, likely lost, `lost`; a read mark alone is none of these, and the other side's comes along). `open_gone` names the cards that were open when last seen and are nowhere, with how many of their messages stand nowhere, and the counts `before` and `after`; `{ step, dry_run_at, threads? }` writes
  them, all or those named, closed and in no list; `{ step, restore: "all", written, dry_run? }` takes that write back, but for a card
  written on since (`stay`). A write that stops on the way names the task in `failed`; the GET lists every write that stands
  (`swept_back`, each `{ at, nodes, cards }`), one cut short too.
- Thread reminder count (additive, 2026-12-17): `GET /api/v1/thread-note-count[?totals=1][&at=<ISO time>]` answers
  `{ at, nodes: [{ node, overdue, named: { overdue }, leftOver, target, wakes, unsettled }],
  totals: { nodesWithThreads, nodesDue, nodesWoken, nodesUnsettled, overdue, leftOver } }`:
  what the thread reminder's next pass would send, counted and never sent (no note, no mark on a thread; ids and
  counts only). `totals` leaves the rows out; `at` counts the pass as if it ran then (the threads are read as they are
  now); `target` is `none`, `stopped`, `in_turn` or `between_turns`. The count is not the pass's exactly: a node with
  `unsettled` has a hand-off the pass would first read as settled, and its count can be low; the pass's own skips and
  closes make it high. It answers on an ephemeral server too, where the reminder itself never runs. Leader only
  (`503 primary_only` on a replica); `202 { running: true }` past 20 s, and the next read of the same count within a
  minute answers it; `503 busy` while a count of another time runs. `every`, `reasons`, `due`, `held` and `named.lines`,
  of reminders beside the overdue one, were removed 2026-12-27 with the last of them.
- Director (additive, 2026-11-20): `PATCH /api/v1/tasks/:id` also accepts `director`:
  `"yes"` makes the task a Director under its VP even with no team, `"no"` keeps a leader
  from being one, `"auto"` or `null` goes back to the default (the field is then absent;
  auto = a task with an open subtask is a Director). Anything else is `400 bad_request`; a
  `"yes"` or `"no"` on an org node (Main, a VP, a router) is `400 org_node_director` and
  changes nothing. `POST /api/v1/tasks` takes `director: "yes" | "no"` too. A task row carries
  `director` only when it is `"yes"` or `"no"`. The web route `PATCH /api/tasks/:id` and
  `POST /api/tasks` take the same field, and agents set it with `task_update` and `task_create`. `byReply` is the same for a Reply of his on another message (`ids`: each thread and its replies), `endedByReply` the questions his reply has ended, `closedUnread` what stays unread under a close that is not his, `label` the messages that still hold the head of an older note (none), and `flat` the older notes with no whole message, each a message of its own.

### Private tasks (additive, 2026-11-01): local tasks in a project that syncs

A task can be local inside a project that syncs to an outside service (a tracker plugin). Its
`source` is `local`, so an older Walnut never pushes it either, and it carries a `sync_hold`
saying why. Core enforces it in front of every plugin: a sync plugin is never handed a local or
held task, never reads one through its API, and every text it is about to post (a create, an
edit of the title, description, note or summary, the conversation log) is checked first against
the user's private words (`config.private_tasks.words`) and the fast model
(`config.private_tasks.model_check`, on by default; only the words when no model is set up). A
new task bound for a service is born local and held `checking` until both pass; a private
verdict, a matching word or a model with no answer keeps it local. That is the safe choice
already made, so nothing asks the user: the task's Sync row (`POST /api/v1/tasks/:id/sync-to-project`)
sends it whenever they want, and Main hears the day's kept tasks in one line riding its next message
(at most once a day). A decision letter an earlier version sent still takes its answer (Keep local /
Sync to the service, plus Archive there / Neutralize there), for each task it names. The rules are per task provider (`config.private_tasks.providers[<plugin
id>]`, Settings > Task providers): `check` (default: the plugin manifest's `syncAudience`, off for
`self`, a service only the user reads, on for `shared` or nothing said; off sends every task and
only the user's own Local choice keeps one out), hard rules `words` (default: the shared
`private_tasks.words`), and the AI rule `ai` / `ai_rule` (the fast model reads the task against the
rule in the user's words and answers pass or fail with a reason; default on, with Walnut's default
rule). Turning a provider's check off gives back every task Walnut kept out of it (linked to its
old copy) and settles any letter an earlier version sent for it. The judge reads what a task is
about, not the words it mentions: work on a privacy feature or a filter passes. The service is
where the project's work is followed, so internal or confidential work content is no reason to
fail a task unless the rule names it. It reads all of the text a push sends, and a passage about
such a matter fails the task too. The judge's call leaves out the CLAUDE.md files and MCP servers
a `claude` start adds.

A hold lasts as long as its reason (`src/core/private-tasks/hold-tending.ts`, at boot, on a change
of a task's hold, project or parent, and every 5 minutes). A subtask kept local for its parent
(`from_parent` in the store) is judged on its own once that parent is no longer kept local; a
check that had no answer (`no_answer`) runs again after 5 minutes, then later each time, 6 hours
at most. A hold decided for the task itself or chosen at its create stays. Holds written before
these marks existed are not sent by themselves: Sync on the task sends it.

- `GET /api/v1/private-tasks/providers` → `{ "providers": [{ "id", "name", "check", "check_set",
  "check_default", "words", "ai", "ai_rule", "ai_rule_default", "icon_url"? }] }`: every loaded
  task provider and its rules, defaults filled in (Settings); `icon_url` is the plugin's own icon,
  when it has one. `GET /api/v1/private-tasks/services` keeps the
  earlier shape (`audience: "self"|"shared"`).
- `POST /api/v1/tasks` takes `"local": true` (a boolean, else `400 bad_request`): the task is
  created local in its project. The `task_create` op has the same field.
- ProjectedTask gains `source` (only when not local) and `sync_hold: { state:
  'checking'|'private'|'unjudged'|'chosen', target, reason?, outside?: 'kept'|'archived'|'neutralized' }`
  (`outside` is the state of the copy a task turned local left in the service).
- `GET /api/v1/projects` rows gain `source_name` (the service's name) when `source` is not `local`.
- `POST /api/v1/sessions` (the phone's launch) takes `"sync": "local"|"project"` for a task-less
  launch: a launch's new task is local unless `project` (the web draft's Sync chip).
- `POST /api/v1/tasks/:id/make-local { "outside"?: "keep"|"archive"|"neutralize" }` → `200 {
  "task", "unlinked", "from"?, "service"?, "children", "outside": { "action", "done", "error"? },
  "outcome" }`: a synced task stops syncing and keeps all of its content in the same project
  (and its subtasks of the same source with it); its outside copy is kept, archived, or
  neutralized (title replaced by a moved marker, text emptied, then archived); its remote id is
  released, so no pull imports it again. Op `task_make_local`.
- `POST /api/v1/tasks/:id/sync-to-project { "user_words"? }` → `200 { "task", "released",
  "service" }`: the task gets its project's source and is pushed (a task turned local and kept
  links to its old copy again). Sending a kept task out is the user's decision: only a session of
  the task itself may, and its `user_words` must quote one message (10+ characters) the user wrote
  since the task was kept local, as Walnut's record holds it; anything else gets
  `403 user_decision`. `409 already_synced`,
  `project_local`, `project_conflict`. Op `task_sync_to_project`. With `{ "ask": true, "with"?:
  [ids] }` a session sends nothing: one letter Walnut writes asks the user about the task and those
  in `with` (50 in all) → `200 { "released": false, "service", "asked": { "letterId", "count",
  "followers" } }`, and their press on it sends them, each only from
  the project and to the service it was listed with; one whose text changed since is checked first,
  and the letter's thread names any that stayed. A task may not answer it. `409 cannot_ask` names each task a press
  could not send (the user's own Local, still being checked, asked about already, a text its
  service refuses), and then no letter goes out.
- `POST /api/v1/tasks/:id/outside-copy { "action": "archive"|"neutralize" }` changes the copy a
  task turned local left behind.
- `POST /api/v1/projects/:name/make-local { "outside"?: "archive"|"keep", "limit"?: 1-200 }` →
  `200 { "project", "from", "service", "done", "processed": [{ "id", "outside", "children" }],
  "failed": [{ "id", "error" }], "remaining", "holds_cleared", "outcome" }`: a project stops syncing,
  `limit` tasks (default 25) per call. Each synced task is made local as above, its outside copy
  archived by default; once none syncs, the project becomes Local and the holds this call made to
  stop the sync are cleared (`holds_cleared`). A task's own hold (private, chosen, unjudged,
  checking) stays, and keeps the task off every host's copies. Call again while `remaining` > 0.
  Op `project_make_local`.
- `POST /api/v1/private-tasks/test { "text", "words"?, "provider"?, "ai"?, "ai_rule"? }` →
  `{ "match": string|null, "invalid": string[], "ai"?: { "pass", "reason" } | { "error" } }`: which
  hard rule a text fails (the given list, else the provider's), and with `ai: true` the AI rule's
  verdict (one fast-model call; the given rule, else the provider's) (Settings' Try a task title).
- Writes answer `501 not_supported_cloud` on the cloud companion.

### A task's own MEMORY.md (additive, 2026-10-27): `/tasks/:id/agent-memory`

The working memory Main, a lead or a leader keeps for itself (`src/core/sessions/agent-memory.ts`):
since 2026-12-11 the overview of its work now (its parts, who owns each and where it stands, key facts
and numbers), not a log. It is not the global `MEMORY.md` and no list, Brief or Board
shows it. Since 2026-11-20 it is a file in Walnut's artifacts folder
(`artifacts/nodes/<id>/MEMORY.md`), no longer a field of the task: read it here.

- `GET /api/v1/tasks/:id/agent-memory` → `200 { "task_id", "title", "memory": { "text", "at",
  "refused"?, "by"?, "by_name"?, "by_at"?, "moved"? } | null, "chars", "own_chars", "kept_chars", "soft_limit": 6000,
  "limit": 6000 }` (`soft_limit` 12000 and `limit` 20000 before 2026-12-11; a file written then may
  be longer than `limit` and still reads). `soft_limit` is the size a client shows `chars` against, so
  since 2026-12-11 it equals `limit` (the shipped phone app shows "chars of soft_limit"). `own_chars` and
  `kept_chars` (additive, 2026-12-11) split `chars` into the agent's own text and the lines Walnut keeps
  (below, and the line naming moved ones): a write lands when `own_chars` fits the limit less what the kept
  lines hold (at most half of it; `src/core/sessions/agent-memory-room.ts`), so a file over `limit` only by
  kept lines still takes entries.
  `by` (`"human"`, `"task:<id>"` or `"agent"`), `by_name` (`"the CEO"`, `"the Growth VP"`,
  `the task "..."`; none for the user) and `by_at` name the latest write by someone other than
  the task's own session; that session's appends keep them, its replacing the whole file clears
  them (additive, 2026-10-27).
- `PUT /api/v1/tasks/:id/agent-memory { "content", "mode"?: "append" | "replace" }` (append adds
  one dated entry and is the default) → `200` as GET. Any caller writes it, another task's session
  included (`403 not_your_memory` is retired, 2026-10-27), `409 task_complete` on a completed task, `413 agent_memory_too_long` past
  `limit` characters (nothing written; the answer carries `chars`, `own_chars`, `kept_chars` and `own_room`,
  and `over_before` for a file already past it),
  `501 not_supported_cloud` on a replica. A `replace` that leaves a file over `limit` shorter than it
  was lands (an older file comes under step by step). Past `limit`, kept lines (below) over half of it
  move word for word to `from-the-user.md` in the task's memory folder, the file keeps a line naming
  it, and the answer carries `moved` (how many lines); `memory.moved` is `{ at, lines }` (additive,
  2026-12-11).
  Additive, 2026-11-29 (`src/core/sessions/agent-memory-keep.ts`): another writer's append carries
  "(by <writer>)" after its date. A `replace` that leaves out such a line, or one holding the user's
  own words, keeps it at the end under a "## Kept" heading unless `"confirm_drop": true`; a replace
  answers `dropped` (the other sentences it left out) and `kept` (the lines it kept that way). The
  turn-end and offline rewrites keep them the same way, and the next turn-end ask names what left.
  Additive, 2026-12-11: no line a writer had leaves disk. Every line a `replace` leaves out (word for word,
  `confirm_drop`'s included) is appended, in order and under the write's time, to `left-out.md` in the
  task's memory folder (only Walnut writes it; it is not counted in the file's size), the file keeps one
  line naming it, and the answer carries `left_out` (how many lines).
  Additive, 2026-12-11 (later): Walnut's own lines in the file (the line naming `from-the-user.md`, the
  line naming `left-out.md`) count in no size: `chars`, `own_chars`, `kept_chars`, the limit check and
  whether a `replace` leaves the file shorter are all measured without them, so `text` may be longer than
  `chars` by those lines. Past 256 KB `left-out.md` (and `from-the-user.md`) is renamed to
  `<name>.part-<date>.md` beside it (`-2` for a second the same day) and a new one starts whose heading
  names it; nothing is deleted. The folder's list shows these parts with `walnut: true`, and
  `GET /tasks/:id/memory-files/:name` still answers any of them whole.

### Task board (additive, 2026-10-01): `/tasks/:id/board`

One HTML document per task, written by the task's session or any task in its
subtree through the `walnut` CLI (`board_get` / `board_set` / `board_edit` /
`board_post` / `board_post_delete` / `board_project_set` / `board_remind`, skill
`walnut-board`), read by the web console's Board tab. Walnut keeps beside the
html the chat threads, the user's marks, the board's projects, the user's read
ticks and answers, reminders, and the sections the user has seen. Reads work
everywhere; writes are primary-only (`501 not_supported_cloud` on a replica).
Every caller may write every board, the user and any session alike (2026-10-27;
`403 not_in_team` and `403 human_only` are retired): the writer is recorded, and
a read tick, a choice answer or a section seen by an agent carries `by` (`task:<id>`,
or `agent` for a session with no task) and `by_name` (as the user reads it: "the
CEO", "the Growth VP", `the task "..."`); a record without `by` is the user's.
What the user did stays theirs until an agent says the user asked for the change
with `override_user: true` (`409 user_wrote { ..., author: "user" }` otherwise,
never silently): a session deleting a post the user wrote, changing or clearing a
part of an answer the user gave, a mark the user wrote, or a reminder the user
set. An agent's tick or untick on a point the user read keeps the user's tick, and
an agent's seen marks are kept apart from the user's baseline. Item
ids (thread, mark, project, check, choice, reminder target, section) are
`[A-Za-z0-9][A-Za-z0-9._:-]{0,127}` (`400 bad_id` otherwise).

A **board project** is one area of this board (one cause, one ticket); it is
not a Walnut project (a task's `project` field).

A team shares ONE board: the board owner of a task is the task itself when it
has a board, else its nearest ancestor (`parent_task_id` chain) that has one,
else the root of its tree (a broken chain with no board answers the task
itself). The `board_*` ops default to the caller's team board.

- `GET /api/v1/tasks/:id/board[?team=1]` → `200 { "board_task_id",
  "board_task_title", "board": null | { "html", "version", "updated_at",
  "updated_by" }, "threads": { [thread]: Message[] }, "marks": { [id]: Mark },
  "projects": { [id]: Project }, "checks": { [id]: CheckState }, "choices": {
  [id]: Choice }, "reminders": { [target]: Reminder }, "section_seen": { [id]:
  Seen }, "section_seen_agent"?: { [id]: Seen }, "refs": { "ref", "id", "title",
  "phase", "status" }[] }`. Without
  `team` the board is `:id`'s own; with `team=1` it is the team board owner's,
  and `board_task_id` / `board_task_title` name it (write to that id).
  `refs` are the tasks the html names in `<walnut-task id="…">` plus the tasks
  the projects hold.
  `Message = { id, author: "user" | "task:<id>" | "agent", text, ts }`,
  `Mark = { state?, note?, updated_at, by?, by_name? }` (no `by`: the user's),
  `Project = { title?, status?: "decide" | "wip" | "wait" | "done", tasks?:
  fullTaskId[], updated_at, updated_by }`,
  `CheckState = { hash, read, read_at?, changed?, by?, by_name? }` for EVERY
  `<walnut-check id>` on the page now (`hash` is the current one; `read` = read
  in this exact version; `changed: true` = read once, edited since),
  `Choice = { option, label?, at, by?, by_name?, text?, text_at?, text_by?, text_by_name?, undelivered? }`,
  `Reminder = { at, set_at, set_by, note?, fired_at?, delivered_at?, attempts? }`
  (due when `fired_at` is set or `at` has passed),
  `Seen = { hash, at, by? }` (`section_seen` is the user's and carries no `by`;
  `section_seen_agent`, present once an agent marked a section, holds the
  agents' marks).
- `GET /api/v1/tasks/:id/board/owner[?tab=1]` → `200 { "task_id", "title", "self",
  "has_board" }`: the team board owner, by the rule above. With `tab=1` it also
  answers `"own_board"` and `"open_subtasks"`: `own_board` is true when the task
  itself keeps a board with something a person or an agent wrote in it (a page,
  a thread, a mark, a project, a check, a choice, a reminder, edited lanes, a card
  someone placed); the server's own kanban stamps and "seen" markers do not count.
  `open_subtasks` counts the task's direct subtasks that are not done. The web
  shows a task's Board tab only when it has open subtasks (`open_subtasks > 0`;
  a page with a task store counts them there and makes no read); `own_board` no
  longer decides it and is still answered for older pages.
- `PUT /api/v1/tasks/:id/board { "html", "version"? }` → `200 { "board" }`;
  a stale `version` → `409 board_version_conflict { version }`; html over 1 MiB
  → `413 board_too_large`.
- `POST /api/v1/tasks/:id/board/edits { "edits": [{ "old", "new" }], "version"? }`
  → `200 { "board" }`. Each `old` must occur exactly once in the current html
  (`409 board_edit_not_found { index }`, `409 board_edit_not_unique { index,
  count }`); edits apply in order, all or none; no board → `404 no_board`.
- `POST /api/v1/tasks/:id/board/threads/:thread { "text" }` → `201 { "message",
  "delivery" }`. Without a caller sid the author is `user` and the text is
  delivered to the task's session the way a human `task_send` is (a stopped
  session is woken, a COMPLETE task reopens); `delivery.state` is `queued`,
  `deferred` (parked behind a permission prompt) or `stored` (no live session;
  the session reads it with `board_get`). With a caller sid the author is
  `task:<callerTaskId>` and the message is stored only. The text renders as
  light markdown on the Board tab. Pictures (additive, 2026-11-03): `imageRefs`
  or inline `images`, as on a letter's human-reply; kept as `message.images`
  (file names) and named under the `[Images attached …]` header at the head of
  the delivery; a message with pictures may have an empty `text`. The same two
  fields on `PUT …/board/choices/:choice` go with that answer's delivery (the
  choice keeps its option and words), and an unchanged answer with pictures is
  delivered again.
- `DELETE /api/v1/tasks/:id/board/threads/:thread/messages/:message[?override_user=true]`
  → `200 { "message" }` (the removed one; a thread left empty disappears from
  `threads`). Any caller may delete any message (`403 not_author` is retired);
  the server log names who deleted it and whose it was. A post the user wrote
  (`author: "user"`) deleted by a session answers `409 user_wrote { thread, id,
  author }` unless the request passes `override_user=true` (query, or `true`
  in a JSON body); the user deletes their own and anyone's freely. Before a
  session deletes the user's post that way, the board file is copied to
  `boards/.deleted/` (as a deleted board is), so the post can be put back. Unknown
  thread or message → `404 message_not_found`; no board → `404 no_board`; a
  malformed thread or message id → `400 bad_id`. Emits `board:changed` kind
  `thread`.
- `PUT /api/v1/tasks/:id/board/marks/:mark { "note"?, "state"?, "override_user"? }`
  → `200 { "mark" }` (both empty removes the mark → `"mark": null`). A mark is
  the user's note for the leader; `state` is still accepted from older pages,
  and a write without it drops a stored one (a project's status is the
  project's, below). An agent's mark carries `by` / `by_name`; an agent changing
  or clearing the user's mark → `409 user_wrote { mark }` unless
  `override_user: true` (the same text again changes nothing).
- `PUT /api/v1/tasks/:id/board/projects/:project { "title"?, "status"?,
  "tasks"?, "delete"?, "override_user"? }` → `200 { "project", "delivery"? }`.
  Any team member, and the user (the pill on the page). A project records who
  last changed its status and when (`status_by`, `status_at`). A status a human
  set is delivered to the board task's session like a choice answer
  (`delivery` as for a thread post). A session's write that would change or
  remove a status a human set answers `409 status_set_by_user { project, status,
  status_at }` unless it passes `override_user: true`; a write that leaves the
  status alone (title, tasks, the same status) goes through. A partial
  update: an absent field keeps its value, `""` (or `null`) clears it; `tasks`
  is a full replacement whose entries resolve to full task ids (unknown or
  ambiguous → `400 bad_task { task }`); a bad status → `400 bad_status`; a
  project left with no title, status and tasks, or `delete: true`, is removed
  (`"project": null`). Caps: 200 projects, 200 tasks each, a 200-char title
  (`400 too_many` / `400 bad_request`). Emits `board:changed` kind `project`.
- `PUT /api/v1/tasks/:id/board/checks/:check { "read": bool, "hash"? }` → `200
  { "check": null | { "hash", "read_at", "by"?, "by_name"? }, "hash" }`. The
  user or an agent (its tick carries `by` / `by_name`; ticking a point another
  agent read stamps it anew, the user's tick on the same version stays the
  user's and is answered unchanged, and an agent's `read: false` on the user's
  tick answers that tick unchanged: it may untick only an agent's). `read: true` needs `hash` equal to the point's
  CURRENT hash, recomputed from the html under the write lock; otherwise `409
  check_changed { check, hash }` with the current one. A check id not on the
  page → `404 check_not_found`. `read: false` removes the tick. The server is the
  only place a hash is computed (sha1, first 12 hex, of the element's inner html
  with whitespace runs collapsed), so an edit of the point brings it back unread.
  At 2000 ticks, ticks on points no longer on the page are dropped first. Emits
  kind `check`.
- `PUT /api/v1/tasks/:id/board/choices/:choice { "option"?, "text"?, "override_user"?, "threadDrewTo"? }`
  → `200 { "choice", "delivery" }`. The user or an agent. `threadDrewTo` (2026-12-29, additive: the `drawn_to` of the card, as in a session send): he answered on the choice's
  thread card, so every other message of its Request there that the card had drawn is read with it. An answer is an option, words
  (`text`, trimmed, up to 8 KiB like a thread message, else `413
  answer_too_long`), or both; at least one field is required (`400
  bad_request`). Each field given replaces that part and keeps the other, `""`
  takes that part back, and an answer left with neither is cleared. The stored
  `choice` is `{ option, label?, at, by?, by_name?, text?, text_at?, text_by?,
  text_by_name?, undelivered? }`, `option: ""` for words alone; `by` names an agent that picked,
  `text_by` one that wrote the words, and a part kept from before keeps its
  writer, except that the user giving the same part again takes it over (no
  `by` / `text_by` any more, no delivery). An agent changing or clearing a part
  the user gave (the pick, or the words) → `409 user_wrote { choice, part:
  "option" | "text" }` unless `override_user: true`; a first answer, or a part an
  agent gave, it may change. `options="key:Label,key:Label"` on the `<walnut-choice>` element (the format of walnut-project's `labels`); an option
  not among them → `400 bad_option { options }`; a choice id not on the page →
  `404 choice_not_found`. A changed answer is delivered to the board task's
  session, ONE message with the choice id, the pick (or "picking no option") and
  the words quoted, each part naming who gave it (`delivery` as for a thread
  post): the user's like a human thread message, an agent's from the agent's own
  session (a peer message naming its task: no reply request); an agent's answer,
  whoever sends it (a session, or a caller with no task), never reopens a
  COMPLETE board task: `delivery` is `stored` with `reason: "target_complete"`;
  the board task's own session answering its own choice →
  `delivery: { state: "skipped", reason: "self" }`; the same answer again →
  `delivery: { state: "skipped", reason: "unchanged" }` (no second delivery),
  except when the last delivery of that answer did not go out (`undelivered:
  true` on the choice): then it is delivered again; clearing → `{ "choice": null, "delivery":
  { state: "skipped", reason: "cleared" } }`. Answering clears a DUE reminder on
  that choice in the same write. Emits kind `choice`.
- `PUT /api/v1/tasks/:id/board/reminders/:target { "at": ISO-8601 | null,
  "note"?, "override_user"? }` → `200 { "reminder" }`. Any caller; an agent
  replacing or clearing one the user set (`set_by: "human"`) → `409 user_wrote
  { target }` unless `override_user: true`. One reminder per target (a
  `<walnut-choice>` or `<walnut-thread>` id; otherwise `404 target_not_found`);
  a new one replaces it; `null` (or `""`) clears, also for a target no longer on
  the page. `at` must be in the future and at most 90 days out (`400 bad_time`).
  A server clock (primary only) fires it: sets `fired_at`, emits kind
  `reminder`, and delivers a message to the board task's session; a failed
  delivery is retried 5 minutes apart, 3 attempts in all. The user's post in
  that thread clears a DUE reminder on it in the same write. Emits kind
  `reminder`.
- `PUT /api/v1/tasks/:id/board/seen/:section { "hash" }` → `200 { "seen": null |
  { "hash", "at", "by"? } }`. The user or an agent: the user's mark goes to
  `section_seen`, an agent's (with `by`) to `section_seen_agent`, so an agent
  never moves the user's "changed" baseline. The frame hashes the section's
  text; the server only stores it (`""` forgets the caller's own mark). At most
  500 kept per map; the oldest goes first. Emits kind `seen`.
- `DELETE /api/v1/tasks/:id/board` → `204`, from the user or any session (the
  log names who). The file is moved to `boards/.deleted/<taskId>-<time>.json`
  in the data directory, not removed, and the newest 5 copies per task are
  kept, so a board deleted by mistake can be put back by hand. (A board that
  goes with its deleted task is removed outright.)
- Kanban (additive, 2026-10-04). Every board GET also carries `lanes` (stored,
  `null` = still on the template), `lanes_effective` (the lanes to draw: stored,
  or the template the team's tags pick: `triage` when any task has a `ticket:`
  or `ticket-id:` tag, else `general`), `lanes_template`, `cards` (`{ [taskId]:
  Card }`), `team` (`{ id, phase, completed_at? }[]`: the owner's direct
  subtasks, open first, at most 500, old completions included), `kanban_seen`
  (the user's baseline or `null`), `kanban_seen_agent` (only once an agent wrote
  its own) and `board_version`, also when `board` is
  `null`. `?fields=kanban` answers only `board_task_id`, `board_task_title`,
  `board_version` and those kanban keys (no html). `:id` below is the board's
  OWNER. Lane and card writes never bump `version`; the first one creates the
  board file (`html: ""`, version 0) and materializes the template. A `:task`
  outside the owner's tree → `404 not_in_team`; the owner itself → `400
  owner_is_not_a_card`; an unknown lane → `409 lane_not_found { lane, lanes }`;
  over a limit → `400 bad_request { max }` (12 lanes, 40-char names, 500 cards,
  300-char summary, 80-char waiting_on). A session moving a card the user
  placed → `409 status_set_by_user { task, lane, lane_at }` unless
  `override_user: true` (its lane is kept as `lane_suggested`); a session
  rewriting lanes the user set → the same 409. `if_unchanged_since` (the `*_at`
  the editor saw, `""` = none) on lanes and card writes → `409 changed_since {
  current, at, by }` when a later write landed.
  - `PUT /api/v1/tasks/:id/board/lanes { "lanes": [{ id?, name, kind }],
    "override_user"?, "if_unchanged_since"? }` → `200 { lanes, cards_unplaced }`:
    the whole table (no id = new `ln-` + 8 hex; an old id left out is deleted
    and its cards lose their explicit lane); no done lane → `400 needs_done_lane`.
  - `PUT /api/v1/tasks/:id/board/cards/:task { "lane"?, "summary"?,
    "waiting_on"?, "override_user"?, "if_unchanged_since"? }` → `200 { card,
    lane_effective }` (`""` clears a field; lane `""` = automatic placement).
  - `POST /api/v1/tasks/:id/board/cards/:task/move { "lane", "order": [ids],
    "rank_only"? }` → `200 { card, order }`: the explicit lane (not with
    `rank_only`) and the lane's order (ids not shown in that lane are ignored;
    a done lane keeps none).
  - `POST /api/v1/tasks/:id/board/cards { "title", "lane"?, "tags"? }` → `201 {
    task, card }`: a subtask of the owner in its project and folder, no session;
    a failed placement still answers 201 with `card: null, warning:
    "placement_failed"`. The user or a session; every session's add (a worker's,
    a Personal AI ask's, one with no task) meets `task_create`'s brakes (`409
    subtask_too_deep`, a long title cut to its head with the long form as the
    description), as its `task_create` would; the user's never does. The card's
    `lane_by` is the writer.
  - `POST /api/v1/tasks/:id/board/cards/:task/suggestion { "action": "accept" |
    "dismiss" }` → `200 { card, lane_effective }` (the user or a session; an
    accept is the answerer's move, `lane_by` theirs; no suggestion → `404
    no_suggestion`).
  - `PUT /api/v1/tasks/:id/board/kanban-seen { "cards"?: ids | "all",
    "snapshot"?: { [taskId]: { lane, summaryHash, outputAt?, unread? } },
    "visit_end"? }` → `200 { kanban_seen }` (the user or a session; the answer
    is the writer's own baseline: the user's `kanban_seen`, or an agent's, with
    `by`, stored as `kanban_seen_agent`, which never moves the user's): snapshot entries win,
    listed ids without one are computed by the server; `"all"` or `visit_end`
    moves `at` to `previous_at`.
- Live: the console's WebSocket carries `board:changed { taskId, kind: "html" |
  "thread" | "mark" | "project" | "check" | "choice" | "reminder" | "seen" |
  "deleted" | "lanes" | "card", task?, kanban?, thread?, mark?, project?, check?,
  choice?, reminder?, section?, version }` with `taskId` at the top level
  (`task` = the card's task; `kanban: true` on a kanban seen write).

### Org (additive, 2026-10): `/org`, `/org/reports`, `/org/report`, `/org/main`, `/org/contact`, `/org/vp`, `/org/settings`, `/org/projects`, `/org/vps`, `/org/nodes`, `/org/pins`

The org is derived from tasks: Main (the user's main agent) → projects → teams (a
project's top-level open tasks) → workers (`parent_task_id`). The stored facts
are `org_role: "main" | "lead"` on a task (both kinds are hidden from the board)
and, on a lead, `org_leads`: the other projects the user put under it.
A project gets a lead on first contact, one team or many (2026-11-25: a project's
`contactId` is always its lead, never one of its tasks). The Inbox (`project: ""`) is a project like any other
(2026-11-21): its lead, the Inbox VP, is made on first contact the same way, and it can be put
under another VP or lead other projects; a `vp` that names it says `"Inbox"`, since `""` there
means a project's own.

- `GET /api/v1/org` → `200 { tree: { main?, projects: [{ project, lead?,
  needsLead, contactId?, vp?, teams, counts }], counts } }`, `counts` = `{ open,
  running, needsYou, waiting }`; `vp` = the project whose lead leads this one,
  when it is not its own. Every team and worker node carries `director: boolean`
  (additive, 2026-11-20): its `director` choice, else whether it has an open worker.
- `GET /api/v1/org/reports?of=<taskId>` → who reports to `of` (default: the
  caller's task from `x-walnut-caller-sid`): Main or none → one row per project;
  a lead → its teams; any other task → its workers. A team or worker row that is a
  Director carries `director: true`, and a lead's answer adds `directors` (additive,
  2026-11-20): `[{ id, title, leads, subs }]`, the Directors under it, each with the
  nearest Directors below it (a task that is no Director in between is skipped).
- `POST /api/v1/org/main` → `200 { task }`: Main's task, made once (local, filed
  under `Ask Walnut`).
- `POST /api/v1/org/contact { "to": project name | task id, "task"? }` → `200 { task,
  kind: "lead" | "team" | "task", project, started, launch? }`; `launch`
  (`{ cwd, host }`, host `null` = the primary) is where a lead with no session
  would start, read only and absent when it has no place yet; `404 unknown_contact`
  (`400 no_lead_for_inbox` only from a server before 2026-11-21). With `task` (additive, 2026-10-27; `org_send`'s): that task when it
  is the contact or works under it (its team, its subtasks), as `{ task, kind: "task", via }`
  (`via` = the contact), so a follow-up goes to it directly and the contact reads it in its
  next team note; `400 task_outside_contact`, `404 task_not_found`.
- `POST /api/v1/org/vp { "project", "vp" }` → `200 { project, vp, lead?, closed,
  handover, moved, unchanged? }`: puts `project` under the lead of `vp` (`""` =
  back to its own lead). No task changes project; open workers move to the lead
  that takes over (`moved`); the lead that lets go gets a handover notice in its
  session (`handover`), and on a take-over Walnut closes it once the turn that
  read the notice ends, or at once when it has no session (`closed`).
  `project` `""` or `"Inbox"` is the Inbox; as `vp` the Inbox is `"Inbox"`. `400 missing_project | bad_vp`
  (`no_vp_for_inbox` only from a server before 2026-11-21), `404 unknown_project`.
- `GET /api/v1/org/settings` → `200 { name, founderTitle, defaultInstructions, enabled, directorsLayout, directorsShowProjects, directorsEnabled }`: the org's name (the
  Org page's title, default `"Org"`) and the user's role at the top of the org
  chart (default `"Founder"`), kept in config.yaml under `org`. `defaultInstructions
  { main, lead }` (additive, 2026-10-27, read-only) is Walnut's default core instructions
  for the CEO and a VP: their session prompts carry it while the user has set none of
  their own, and an editor shows it in their place.
  `PUT /api/v1/org/settings { name?, founderTitle? }` → the same after the change;
  a blank value goes back to the default; `400 bad_name` for a non-string.
  `enabled` (additive, 2026-11-03; absent from an older server = on) is the switch that turns the
  whole org off (config.yaml `org.enabled: false`; never set = on): `PUT { enabled: false }` stops
  every Main and VP session Walnut would start and all of the org's own messages (status lines and
  notices up to them, team notes, Brief refreshes, away letters, scheduled reports, routines aimed
  at them; agents' `org_send` and `task_send` to them answer `409 org_off`, a person's own message
  still goes in); `PUT { enabled: true }` starts the nodes that never started. `400 bad_enabled`
  for a non-boolean, `409 test_run` for a change of it from a test run.
  Directors (additive, 2026-11-20; an older server sends none of them: read absent as the default):
  `directorsLayout: "fold" | "sections"` (default `"fold"`: one folded "N directors" line under each VP;
  `"sections"`: one DIRECTORS section after the VPs, a row per Director), `directorsShowProjects:
  boolean` (default `true`: the fold groups its Directors under their project's name; `false`: the
  hierarchy alone), both kept in config.yaml under `org` as `directors_layout` and `directors_projects`
  (only a value that is not the default is written) and set with `PUT`; `400 bad_directors_layout` /
  `bad_directors_projects` for another value. `directorsEnabled: boolean` (read-only, `PUT` ignores it;
  absent = off) says whether the Directors experiment (`org_leaders`) is on.
- `POST /api/v1/org/nodes/:id/start { auto? }` (additive, 2026-11-03) → `202 { queued: true }`, or
  `200 { queued: false, skipped }` (`has_session`, `starting`, `complete`, `failed_before`,
  `test_run`, `autostart_off`, `missing`; a test run's request always answers `test_run`): starts Main's or a VP's first session in the background, on its
  project's default host, with a Walnut note asking it to read its teams and write its Brief.
  Every VP also starts this way by itself when it is made (Main is started by whoever made it,
  with the user's message), and every node once after the server starts and when the org is
  turned on. The task carries `org_start { state: 'starting' |
  'failed', at, error? }` until it has a session (local-only, additive). `auto: true` is a page
  that shows the node with none (it skips a start that failed before); without it, the user's
  Retry. `404 unknown_task`, `409 org_off | not_org_node`, `501` on a replica.
- `POST /api/v1/org/report { of?, since?, at?, send? }` (additive, 2026-10-31) → Main's or a
  lead's report for the user (`of` defaults to the caller's task): `200 { report: { subject,
  markdown, text, taskRefs, counts }, of }` alone; `{ letterId, of }` with `send: true` (sent to the
  inbox now); `{ scheduledAt, since, of }` with `at` (`"HH:MM"` on the server's clock, an ISO time
  or `"8h"`; Walnut sends it then, one per node). `since` is an ISO time or a duration back
  (`"12h"`, the default; for `at`, the time of the call). `404 unknown_task`, `409 not_org_node`,
  `409 org_off` for `at` and `send` while the org is off,
  `400 bad_at` / `bad_since`, `501` on a replica for `at` and `send`.
- `POST /api/v1/org/projects { name, vpName?, instructions?, override_user? }` → `201 { task }`: a
  new project with its own VP (its lead); `vpName` names the VP when it is not the
  project's name. `POST /api/v1/org/vps { name, instructions?, override_user? }` → `201 { task }`: a
  VP with no project of its own (`org_vp_only: true`; the project it lives in is
  only its home), for projects put under it with `/org/vp`. `task` carries `org_name` and
  `org_vp_only` when set. `400 bad_name` (empty, over 60 characters, `Inbox`, a name
  starting with `Ask`, a path separator), `409 project_exists | name_taken |
  project_unavailable` (a project that was deleted comes back on this create, a
  person's or an agent's; a renamed one is refused). A closed lead of that project is reopened with
  its name, instructions and led projects cleared; an agent bringing back one whose instructions
  the user wrote passes `override_user: true` (else `409 user_wrote`), and so does an agent's
  `PUT .../vp` that reopens such a lead.
- `PUT /api/v1/org/pins/:taskId { node? }` → `200 { task: { …, watched_at, org_pins }, watched, node, nodeName, changed }`:
  watches a task, the same as `watched_at` on `PATCH /api/v1/tasks/:id` (Home's Watching list,
  and the Org page's Watching tab of the node its work belongs to). `node` (`"main"`, a node key, a
  VP's or a project's name) is accepted from older callers; one that names no node of the org is
  `404 not_org_node`. The answer's `node` is where the task shows: its own work's VP. `DELETE
  /api/v1/org/pins/:taskId` stops watching it. Before 2026-11-02 these pinned a task to one node
  (`org_pins [{ node, at, by?, by_name? }]`): the primary carries every pin over as a watch at boot
  and keeps the pins on the task for an older Walnut; stopping a watch takes them off. Watching
  twice changes nothing (`changed: false`). `404 task_not_found`, `409 not_on_org` (a plugin's own
  task). The user or any agent may (op `org_pin`).
- `GET /api/v1/org/rules?node=<ref>` → `200 { node: { id, name, level }, rules, memory, over, file, limits }`: one
  node's ORG rules and memory (`ref`: `"global"` for the CEO, a VP's name, or a task id; `level` is
  `ceo`, `vp` or `director`; each item `{ text, source?, at?, by?, rev }`, `rev` a digest of its words, source and write time naming that exact version; `over`: items a hand edit put
  past the limit, read by no session). `?task=<id>` → `{ task, layers: [...] }`: the lists that task's
  sessions read, broadest first; with neither, the calling session's task, else every node holding any.
  `POST /api/v1/org/rules/:node { kind: "rule"|"memory", text, source? }` adds one,
  `PUT /api/v1/org/rules/:node/:kind/:n { text?, source?, rev? }` rewords item n (1-based; `source: ""` takes
  it off), `DELETE /api/v1/org/rules/:node/:kind/:n[?rev=]` deletes it; each answers the node's lists;
  with `rev`, `409 changed` when item n is another version now or there is no item n. `400`
  with `code` `full` (20 of that kind), `too_long` (over 400
  characters), `duplicate`, `bad_text` (`<!--` or `-->` in it), `blocked` (screened text), `bad_index`, `not_a_node` (a task that leads no
  team); `404 unknown_node`; `501` on a replica. The user or any agent may (ops `org_rules`, `org_rule_write`).
- `PUT /api/v1/org/nodes/:id { name?, instructions?, override_user?, wording_only? }` → `200 { task, note? }`: renames a
  VP (`org_name`; its project's name or `""` gives it back) or sets the CEO's or a
  VP's standing instructions (`org_instructions { text, at, by?, by_name?, for_user? }`, at most 4000 characters, and an agent's own
  lines at most 4000 together with the role's default they are read after, else `400 bad_instructions`;
  `""` or `null` clears them; once set they are cleared, never removed, so a session
  spawned on older words is told to drop them). Words equal to the role's default
  (`defaultInstructions`, whitespace aside) are no words of the user's: nothing is
  stored, or set words are cleared, and the role keeps following the default. The instructions ride the node's
  session prompt, so a running session is told an edit with a message, the user's own within minutes and an agent's within a day; with `wording_only: true`
  (additive, 2026-12-24) it is not told the lines the edit only reworded (`note` lists them,
  `org_instructions.wording` keeps their marks).
  Unchanged fields write nothing. `PUT /api/v1/org/projects/:project/vp` does the
  same for a project's VP, making its lead first when it has none (after every
  check, so a refused edit makes none). `404 not_org_node | unknown_project`,
  `400 bad_name` (the CEO keeps its name) `| bad_instructions` (`:project` `Inbox` is the Inbox's VP),
  `409 name_taken` (another VP's name, or a project it does not lead) `| user_wrote` (an agent
  replacing or clearing instructions the user wrote, without `override_user: true`, which it
  passes only when the user asked for the change). An agent's
  `org_send` reaches a VP by the name the user gave it.
  The user or any agent may make, name and instruct a node (2026-10-27; ops
  `org_node_create`, `org_node_edit`). Every instructions write records who made it:
  `by` is `"human"`, `"task:<id>"` for an agent's task (with `by_name` as the user reads
  it: `"the CEO"`, `"the Growth VP"`, `the task "…"`), or `"agent"` for a session Walnut
  could not place; a row without `by` was written by the user. The node's prompt and the
  Org page name the writer, and the user may change the words back at any time. The user's
  own words replace the role's default in the prompt; an agent's words are added after the
  default, below it, unless the agent passed `override_user: true` (the user asked for them),
  which stores `for_user: true` and makes them count as the user's. `task`
  in every answer carries `org_instructions` (additive).
- Every POST and PUT answers `501` on a replica.

### Org avatars (additive, 2026-11-20): `/org/avatars`

On for everyone since 2026-11-21 (it was the `org_avatars` experiment). Every task has a default avatar, worked out
from the task list (`src/core/org/avatars/`): the CEO, VPs, routers and leaders never share one, and
a newer node never changes an older one's. A chosen one is stored on the task as `org_avatar
{ preset? | svg? | image?, at, by? }` (local-only; an older Walnut ignores it).

- `PUT /api/v1/org/avatars/:taskId { preset } | { svg } | { image } | { reset: true }` →
  `200 { task: { id, title, org_avatar } }`: `preset` is `<character>:<colour>` (`owl:8`), `svg` a
  self-contained SVG (at most 24,000 characters, a viewBox, nothing that runs or loads: no
  script, event handler, foreignObject, image, use, or outside link), `image` a PNG, JPEG or WebP
  data URL (at most 160,000 characters); `reset` brings the default back. `400 bad_avatar`,
  `413 bad_avatar` (too big), `404 not_found`. The user or any agent may (op `org_avatar_set`).
- `POST /api/v1/org/avatars/draw { prompt, name?, taskId? }` → `200 { svgs }`: up to three SVGs
  the user's main model drew in the house style; nothing is saved. `400 bad_prompt`,
  `502 draw_failed`, `504 draw_timeout` (two minutes).
- `GET /api/v1/org/avatars/:taskId.png[?size=16..512]` → `200 image/png` (default 96): the
  avatar the Org page shows for that task, for a client that draws pictures (the phone).
  `404` for an unknown task.
- Every PUT and POST answers `501` on a replica.

### An Org node's Threads (additive, 2026-11): `/tasks/:id/threads`

- `GET /api/v1/tasks/:id/threads[?open=1|closed=1][&limit=N][&answer_max=N]` →
  `200 { task_id, title, threads, closed_count, shown_count }`: Main's or a lead's Threads,
  open first (newest change first, pinned on top), then the closed ones (newest close first).
  `open=1` keeps the open ones, `closed=1` the closed ones; `limit` keeps the first N.
  `answer_max` cuts each answer the user already reacted to to N characters (`clipped: true` on
  that answer); an answer his card shows (not reacted to yet) stays whole. Each thread carries
  `shown` (additive): the user's view lists it, judged over ALL the node's threads, and
  `counted` (additive): it waits on the user (Needs you, or Done: an unread result;
  `src/core/org/thread-groups.ts` threadsForHim). `below=all` (2026-12-08, experiment `threads_below`,
  removed 2026-12-18) is ignored: `below_threads` and `below_more` are never sent. With experiment `threads_card_stream` in force each also carries
  `cards_read` (additive, 2026-12-05): `{ <session id>: n }`, how many turn ends of the node's
  sessions had their card lines written since the server started, `{}` before the first (`src/core/org/turn-cards-read.ts`):
  the web's live card keeps a thread's words after a turn until its stored answer changes or this
  count moves. A client that does not stream ignores it. A thread with a message of his still
  waiting in a session's queue also carries `queued` (additive, 2026-12-06): `{ <session id>:
  [message id, ...] }`, the messages that session's running turn certainly does not answer: those
  certainly waiting in its queue, and those whose queued row he took back (deleted, or handed back by
  a Stop) since the server started (`src/core/org/turn-queued.ts`, read from the queue as
  `src/core/org/reply-queued.ts` reads it, `surelyQueued`). A row whose state is unknown (one a
  restart put back in line while its line may already be in a CLI) is not listed; the fence of
  stored answers still counts it as waiting. A live card puts the words being written under the
  newest unanswered message NOT listed for its session, and under none when every one is listed; no
  field means nothing is known to wait (an older server reads the same). The web console hears a
  change of that list on its own socket event, `org-threads:queued` `{ taskId, queued: { <thread id>:
  { <session id>: [message id, ...] } } }` (the node's whole list, sent only when it changed), and
  lays it over the threads it holds without reading them again. Nothing else hears that event: it
  is no `org-threads:changed`, and the phone's `threads-changed` frame (below) is unchanged.
  Each thread carries `changedAt` (additive, since 2026-12-23, under no experiment): when its
  content last changed for the user (`src/core/org/thread-view.ts` `changedForHimAt`: its summary,
  its hand-over to him, a message on its card, an answer, its first post, its close; never his
  Acknowledge, a seen mark or a reworded title). Every list of threads is drawn newest `changedAt`
  first inside each group; two equal times keep the order served. A client orders by this field
  and works none out itself.
  A thread whose place is known carries `where` (additive, since 2026-12-30, under no experiment):
  `{ project?, vp?: { id, title }, leader?: { id, title } }`, where its work sits in the org
  (`src/core/org/thread-where.ts`): the project (`''` the Inbox), the VP that project is under, and
  the top task of the team that does it, the one right below the task read where that task leads it.
  A thread from below is placed by the task holding it, the node's own by the tasks it names when all
  are of one project; no `where` when they are of several or it names none. A write's answer carries
  no `where`: the one last read stands.
  Until 2026-12-27 each thread also carried `entered`, when it came into its group; no client had
  read it since every list is drawn newest `changedAt` first, so it is no longer worked out, stored or sent.
  `shown_count` counts the `counted` ones
  (`user_status.threads.shown` counts the same), so a client that reads part of the list still
  draws the number its header shows. A listed thread that is not counted (pinned or overdue in the
  node's hands, a task's thread below while his reply travels to it) never lights a count up. A client reads the open ones
  and a page of the closed ones with `answer_max`: the whole list (over 1 MB for a busy VP) is
  past what the companion carries back from the Mac (256 KB).
  `known=<digest>` (opt-in, additive, 2026-12-15; the web's Threads poll): the answer comes back
  with `digest` as its first field, an opaque digest (its length and a 64-bit hash) of the rest of
  the answer's text exactly as it would be sent without `known`; when that digest is `known` itself, the answer is only
  `{ unchanged: true, digest }` and the client keeps the answer it holds. `known=` (empty) asks for
  the digest on a first read. A read without `known` is byte for byte what it was; an error is
  never replaced (`src/web/routes/threads-known-digest.ts`).
  A thread the user acknowledged (experiment `ack_means_known`) is open, `state: "pending"`, with
  `ackedAt`; it is in Acknowledged (group id `known`) while the node's AI decides where it goes.
  Once placed it carries `ackPlaced` (additive, 2026-11-20): `{ to: "working" | "waiting" |
  "closed", by: "node" | "walnut", at, why? }`: the node's `place` (PATCH `place` and `place_why`,
  from the node only, on a thread the user acknowledged and has not written in since; `400` or
  `409 bad_input` otherwise), or Walnut's own rule ten minutes after the ack when the node has not
  decided. `ackDone` marks when nothing holds one Walnut placed any more. Each such thread also
  carries `awaits`: `{ tasks: [{ id, title, what?, waitingOn?, until? }], replies, letter }`, what
  holds it (`what`: what that task is to finish), empty lists once nothing does. An older client
  reads it as a pending thread.
  Additive, 2026-12-10 (experiment `threads_node_closes_finished`): a closed thread's `closed` may
  carry `why`, the node's one line saying why it is over, when the node closed its own thread as
  finished or no longer valid with no reaction of the user (PATCH `close` with `close_why`; since
  2026-12-26 a close with none, or an empty one, goes through the same way and stores no `why`). `closed.how` stays `acked` or `dropped`.
  A node's close counts messages still unread as handled: `closed.unread` lists those
  messages by id, each reads `acknowledged` until the thread is reopened. Its group is `finished` (Done) on the page, which draws
  the Done group, and `done` (Closed) where it is not drawn, until it is archived. Refused
  with `409 not_reacted` while it waits on his decision, `409 no_answer`
  while a question of his has no answer or one he has not read; `user_words` quoting his ask for the close passes both. An older client
  ignores `why` and reads an ordinary close by the node. Any node may close any node's thread this way:
  a call naming a thread this node does not hold writes it where it lives.
  Additive, 2026-12-02: a thread may carry `latest`, one line
  under its title saying what is newest on it (at most 60 width units: a CJK character counts 2),
  with `latest_at`, when it was written, and `replyIs: "reply"` when `reply` is the node's chat
  reply itself rather than a summary written apart. `reply` stays at most 2,000 characters: a
  reply longer than that is its head there (cut at a line or sentence end, with an ellipsis), and
  `replyWhole` carries it whole (up to 16,000). `replyEarlier` is an
  older text of the card kept beside it (a merge's, or a write's before 2026-12-26: since then a result
  the reply replaced is a reply of its own in `replies`, and no copy of it is sent). `replyKey` is a short digest of the `reply` those two
  were written beside: when it does not match `reply` (a write by an older version), read them as
  absent. A new description, or a new state, with no `latest` of its own removes the old one. A
  read with `answer_max` (the phone's) leaves `replyWhole` out of every row it lists. An older
  client ignores all of them and shows `reply` as the summary it always was.
  Additive, 2026-12-05: a thread whose summary is one of its answers (the same words, or the part
  of a reply that answer holds; any exchange, not only the newest) carries `reply_of`, the id of
  the first message of that exchange, judged on the whole texts (`src/core/org/thread-reply-view.ts`
  summaryHost), in the list read and the single read. The summary and that answer are one entry:
  draw it once, in that answer's box, read when that answer is read. A read with `answer_max`
  never cuts that answer (holding words included), so a client that compares texts still finds it.
  An older client ignores the field.
  Additive, 2026-12-06: a message of his whose holding words or hand-off row (an answer with
  `handedTo`, interim or not) a later result on its thread replaced carries `hold_replaced: true`,
  judged on the whole thread (`src/core/org/thread-answer-facts.ts` holdReplaced: the result of the
  same request, or the result of the exact request the hand-off made, `handedResultIn`), in the list
  read, its cut read and the single read. Draw it as answered history (behind the card's Earlier),
  never as "No answer yet": the client needs no rule of its own. Since 2026-12-10, with
  the reply as the card in force, a message whose answer the node corrected since (a later reply with
  `replaces` on its request, `src/core/org/thread-answer-replaced.ts`) carries it too: that answer is
  history, drawn once behind the correction's Earlier, never as an answer to read beside it. A hand-off row may carry
  `answer.handedAsks`, the reply requests (`rq-...`) the hand-off made; a result carries
  `answer.resultOfAsks`, the ones of those it is the result of: the task the request went to answered
  it or completed within the turn that wrote the result, read from the request's own record. A
  hand-off row may also carry `answer.handedAsksFound: true`: its `handedAsks` were found in the
  request records for a row stored before that field, not recorded by the hand-off; and
  `answer.handedSettledAt`: when every one of its requests was answered or completed by that task
  (a recorded request whenever, a found one only at or after the row's own time); a result written
  at or after it, and after the row, answers the question too. New holding words in the row's place
  carry none of these fields: they restart the wait.
  Nothing else (a progress note, a question back, a reply to another request, a result before the
  settle, no request recorded) links a result to a hand-off. The result fills the holding words of the questions it answers where they are
  in a row, so they share one answer and one box. An older client ignores these fields and draws the
  held question waiting, as before.
  Additive, 2026-12-10: a message of his that the record still holds waiting (no answer, or holding
  words that `hold_replaced` does not cover) but that the node has since answered past carries
  `result_since: true`, judged on the whole thread (`src/core/org/still-waits.ts` stillWaits: a result
  filed under that message or a later message of his, newer than its holding words or than when it
  reached the thread, or the node's own summary on a card it calls answered, newer than that; a result
  filed for an earlier message never counts, nor a status line's summary; a hand-off row never carries
  it), in the list read, its cut read and the single read, and on the threads of tasks below. It is a
  read's mark, never stored. Its box foot or holding row says none of "Still working", "Still
  waiting", "No answer yet": its time alone. It changes nothing else: which boxes are drawn, what is
  read, the card's group and its count stay as the record says. An older client ignores it and draws
  the message waiting, as before.
  Additive, 2026-12-24: a message of his the record still holds waiting carries `node_wrote_since: true`
  once the node wrote anything but holding words on the card after it (an answer under any message, or a
  summary). It never says the message is answered: a client drops only its line over the whole card that
  says the question still waits.
  2026-12-06, the same experiment, a change of meaning (not only a new field): a client's read (no
  `x-walnut-caller-sid`, and no `x-walnut-caller-kind` other than `person`) of these routes sends
  `reply` without the earlier note a write carried into its end ("**Earlier on this card:** ...")
  and that note in `replyEarlier`, with `replyKey` the digest of the `reply` sent
  (`src/core/org/thread-reply-view.ts` drawnSummary; a label the node quoted in its own words stays
  in `reply` when the thread keeps another note beside it). The note has no read state of its own: it is read exactly when that summary is, and
  a card is listed for it exactly as before. Draw it as the node's earlier update, never inside an
  answer nor compared with one, and never as a box of its own, read or not: on a boxed card it is one
  entry behind the card's Earlier ("<name>'s earlier update", its time line "before <time>"); while the
  summary is unread on an open card (never a closed one), one unread dot marks it, no word or number:
  after the folded Earlier row's count ("Earlier · N"), or, with Earlier open, at the end of the entry's
  head line instead; the row's accessible name says it either way ("Earlier, N entries, 1 unread"). A
  compact card (above a chat) has no Earlier row: its one line that opens the card whole carries the dot
  ("N earlier answers" with the dot, or "Earlier · N" with it when no other box is hidden); the summary's own box (its
  Acknowledge reads both) is the card's one box for that thing (2026-12-06, one thing is one box).
  What an older client loses: one that ignores
  `replyEarlier` no longer shows the note at all (it showed it inside `reply`); one that reads
  `replyEarlier` beside `reply` by `replyKey` (the phone build of 2026-12) still shows it while the
  summary is unread. The stored text is unchanged: an agent's read and every read with the
  experiment off still carry the note in `reply`.
  Additive: whether a reaction came after there was time to read the summary is timed on the
  summary with that note, `reply` and then `replyEarlier`, exactly as on the stored text
  (`src/core/org/thread-view.ts` summaryReadText), never on `reply` alone: a quick "ok" under a short
  summary does not read a long result in its note. A thread may carry `seenNote`, the digest of the
  `reply` sent when a merge wrote the note from words already read, or progress: then the
  summary's own words alone are timed. A read that sends the note apart sends the mark rebased onto
  the `reply` it sends, and leaves out a stale one. An older client ignores `seenNote` and times
  what it has.
  Additive, 2026-12-24: a message a merge brought from another thread carries `mergedAt`, when it did,
  and a thread whose summary a merge put on top unread carries `replyJoined` (`key`: the digest of the
  `reply` sent, `at`: when). His Acknowledge, his later message and the known mark on this card read
  neither when they were made before that time. An older client ignores both and draws such words as read.
  Additive, 2026-12-03 (the same experiment): a thread written before 2026-12-21 may carry
  `titleTaken` and `titleFirst`, unread since (every title is written now; `PATCH` no longer answers
  `title_kept`). A message may carry `readsNothing: true`: a follow-up of his that is no
  receipt for the answers, first post or summary before it. An answer may carry `part: true` (the
  node's words in its chat reply for this thread, never "one reply to this and another thread")
  and, beside it, `interim: true`: holding words from a line still at work, not the answer. His
  message with only holding words still waits for its answer whatever the thread's `state`
  (an `answered` card included: it keeps its waiting row and its overdue line, and never reads as
  finished), with no Acknowledge of its own. `interim: true` may also stand without `part`, with
  `handedTo: [task ids]` (empty when none is known): a reply whose turn handed his request on to
  those tasks, holding words until the result comes; a client says the result is with them (a
  stored value that is not a list of ids is dropped on read, the holding words kept). An
  older client reads all of these as unknown fields and shows the words as an answer.
- `PATCH /api/v1/tasks/:id/threads/:thread` reads an answer (additive,
  2026-12-03): `ack_answer: "tm-..."` (his message whose answer he read; its whole
  exchange leaves the card) with `ack_answer_at: "<iso>"`, the answer's time as the card drew it,
  required from him (`400 bad_request` without it; a node's own call may leave it out and is held
  to his reaction since, as `known` is, `409 not_reacted`); and `ack_answers: [{ "id": "tm-...",
  "at": "<iso>" }, { "id": "description", "at": "<iso>" }, ...]` (1 to 50), exactly the entries
  the card drew ("Acknowledge all"; `"opener"` and `"description"` name the node's own entries by
  kind, with the time drawn, `""` for one drawn with no time). Every item is `{ id, at }`: a bare
  `"tm-..."` string or an item with no `at` answers `400 bad_request`. Exactly those are read; when
  nothing else is left on an `answered` card it closes as acknowledged, as `close: "acked"` does,
  unless a message of his there holds only holding words: then the card stays open with that
  question still waiting, and its `state` goes back to `working` in the same write (the node owes
  him). An answer filed in place of the one drawn is refused (`409
  thread_changed`; in `ack_answers` it is skipped and stays on the card, the rest are read), as are
  a message with no answer or only holding words (`409 no_answer`), one already read (`409
  already_read`) and an id not on the thread (`404 no_message`); `ack_answers` is refused only when
  none could be read. A press is judged by the replies that stand in the box it names (additive):
  one with no reaction yet is read even when the message's answer was read before, and
  `already_read` is said only when none is unread. `ack_answer` and `ack_answers` may also name one
  reply, by its id (`"rp-..."`) or its name (`"#4 A2"`). An older server ignores `ack_answer_at`, and answers `ack_answers` sent alone
  with `400 bad_request` (nothing to change): a client falls back to `close: "acked"` there.
  His `close: "acked"` on a card with a question on holding words (the switch on) reads the answers
  the card draws and leaves it open, the question still waiting and its `state` back to `working`
  (`409 no_answer` when it draws no answer to read); he closes it himself with `close: "dropped"`.
- `ack_replies: [{ "req": 5, "name": "A3", "node"?: "<task id>", "words"?: "<as drawn>" }]` (1 to 50, on
  the same `PATCH`; ask `thread-ack-by-name` in `GET /api/v1/status` first): the replies he read, each
  by its request's number and its name there (`messages[].req`, `reqNode`, `replies[].name`). Those are
  read and no other reply of the message. One whose words changed since (`words`) is left for him
  and named in the answer's `skipped`. The press is kept in `ackUndo` with `"#5 A3"` (`"<node>#5 A3"`) as
  its boxes, which `unack` takes back.
- `POST /api/v1/tasks/:id/threads` (his words filed on a thread, `thread` naming it): on a thread of a
  task below waiting on his decision, his choice (an option clicked) or his reply in the decision's own
  field reads that decision and the words it carries, and nothing else on the card
  (`src/core/org/choice-reads-seen.ts`). `card_seen` (2026-12-11), the list of what the card drew at his
  press, is no longer read since 2026-12-26: it is ignored whatever it holds, never refused.
- `GET /api/v1/tasks/:id/threads?rows=lean|whole` (additive, 2026-12-24) answers one page of that list, cut
  on the server: `limit` (default 20, at most 100) and `offset`, and only the threads `ids` (comma
  separated, at most 50) and `state` (`new`, `working`, `needs`, `answered`, `pending`, `open`, `closed`)
  name; `open=1` and `closed=1` as before. Beside the fields above: `page` `{ offset, shown, total,
  next_offset? }`, `open_count` and `missing` (the `ids` not there). `whole` keeps each thread as above.
  `lean` gives thread_list's row for each: id, title, state, tldr, times and counts (`messages` is a number),
  and `next`, how to read on; `bodies=1` adds its messages, each cut to `body_max`. A read with no `rows` is
  the whole list, as before. `thread_list` and an agent's read of this path through the `api` op ask for `rows=lean`.
- `GET /api/v1/tasks/:id/threads/:thread` → `200 { task_id, thread }`: one thread whole (a
  Conversation opened after a cut read); `404 no_thread`.
  Additive, 2026-11-27: a thread carries `was`, the ids of the threads merged into it (newest
  first, at most 20). In every route of this section `:thread`, and `merge_into` in a body, may be
  one of those ids: it names the thread it was merged into on that task, and the answer carries
  that thread's own `id`. A `merge_into` whose two names are one thread now answers
  `400 same_thread` with the id to write. An older client never sends such an id on purpose and
  reads `was` as an unknown field. Additive, 2026-12-19: a `merge_into` on a thread another node holds
  merges it there when its target lives there too (`merged_on` names that node), else `409 bad_input`
  naming both; any patch of such a thread is written where it lives. Since 2026-12-30 a `merge_into` has no direction: where the
  thread named in the path has to stay (it waits on his decision and the other does not, say), the other goes under it, and the
  answer's `thread` and `merged` say which is which, as before. Additive, 2026-11-27: a thread a split made carries `splitOut`,
  the time its message was taken out of another thread; an older client reads it as an unknown field.
  Additive, 2026-12-03: a thread message may carry `mergedFrom`, the id of the thread a merge brought
  it from (server bookkeeping: a split that takes it back out stands alone); clients ignore it.
- `POST /api/v1/tasks/:id/threads/:thread/shown { messages }` (1 to 200 `tm-` ids) → `200 { task_id, seen }`
  (additive, 2026-12-26): the node's own session was shown these messages of his whole; those still on their
  way to it are read, and `seen` counts them. thread_get sends it for what its answer showed uncut. The GET
  above marks nothing any more, and anyone else's call here marks nothing.
- `PUT /api/v1/tasks/:id/threads/:thread/follow-ups/:messageId` → `200 { task_id, thread_id,
  message_id }` (additive, 2026-11-10): the message the client is about to send into the node's
  chat with this `qm-…` id is the person's Follow up in this thread. The companion forwards it to
  the Mac, which keeps it an hour in memory. Since 2026-12-04 the send's own `threadId` rides every
  hop (the companion's held send, its relay, a direct delivery), so a newer path never needs this;
  it stays for a daemon in the middle that predates that field (it relays the words alone): then a
  send relayed within the hour is filed under the announced thread, and one whose announcement
  never reached the Mac is filed by Walnut's own pick. `404 no_thread`, `409 not_org_node`, `400 bad_request` for an id that is not `qm-…`,
  `503 primary_only` from a companion that cannot reach the Mac. A client that gets any error
  still sends; an older Mac answers `404`.
- Additive, 2026-12-03, only while the experiment `threads_working_by_task` is on (both reads; with it off
  neither key is written and the answers are byte for byte as before): each thread carries `group`, the
  group the one rule draws it in (`thread-groups.ts` `threadGroupOf`: `needs`, `read`, `working`, `waiting`,
  `known`, `finished`, `done`, `archived`), judged with the same listing, clock, working tasks and node id
  the web's list uses for this node, and `atWork: true` when one of the tasks it is with reads Working now
  (the key is absent otherwise). A client draws by `group` and never re-implements the rule: it has no task
  statuses to do it with. A task's own line threads (`lines=1`) carry neither. Older clients ignore both
  keys. A thread of a task below carries `owner: { task_id, title }` and a thread whose decision a task asks
  carries `askedIn: { task, title, ask, via, thread?, decision?, answered?, result? }` (both already in the
  answers, as the web reads them).
- Additive, 2026-12-28: a thread whose decision was put again with other words carries
  `askEarlier: [{ id?, at, text, sid?, host?, unread? }]`, the newest first: what that decision said before, whole. A client
  draws one line under the decision's words that opens them ("Earlier version"), with its unread dot where one is `unread`
  (he never read it: it answered him too, or it was asked again before anything was done to it). Absent with no earlier version, on a thread that asks nothing, and on an agent's
  read (`src/core/org/ask-earlier.ts`).
- Additive, 2026-12-03: a
  reply to words he typed that he has not read keeps its thread for him whatever its state
  (`thread-view.ts` `hasUnreadReply`): `shown` and `counted` are true on a working or pending thread too,
  its `group` is `read`, and `stands` names the group its state keeps (`working` or `waiting`; none on
  a card he acknowledged whose state is neither): the word its card reads, as the web draws it. A reply
  written after his Acknowledge of the card is unread too. Absent otherwise; a client that does not know
  `stands` draws the card by `group`. `GET /api/v1/thread-states` carries the same `stands` on a task's
  `read` state, so a Board card's chip says that word. A Follow up he types on a card (2026-12-04) is
  his receipt for the answers that card showed when he sent it (`reads-nothing.ts` `readTo`),
  stored on each as its read mark when his Follow up is filed;
  a chat message Walnut files into a thread reads nothing before it, whatever its words, until
  the agent says it goes on from the last answer. Additive, 2026-12-04, with `group` (the same switch): `why`, the reason it is in that
  group in a few plain English words ("2 answers not acknowledged", "a task of it is working"; where
  the work stands is `stands`), and `unread`, the ids of the node's messages he has not
  read (`rp-…` since 2026-12-28, before that the `tm-…` ids of his messages they answer; absent when none; at most the newest five, with `unreadTotal`, their number, only when
  there are more), all read from the same rules on every read (`thread-group-why.ts`), never
  stored. Older clients ignore both keys (the phone's decoder skips keys it does not name); thread_list
  and thread_get pass them on. His Acknowledge of holding words that say more
  than that someone is on it (`ack_answers` naming that message) reads them like an answer: only their
  read mark is written, as of the time of those words (never the click's), so the result that replaces
  them is unread again; the question still waits for its result.
- On the companion, which keeps no Threads but those of the tasks that run on its own machine (read by the sessions there alone, `threads-copy-read.ts`), both reads answer `503 primary_only` (the Mac out of reach,
  or its answer too large to carry back), never an empty list. An older companion answered an
  empty list there: a client that sees none while the node's `user_status.threads.shown` counts
  some says it could not read them.
- Where a thread lives, by its id alone (additive, 2026-12-15, for the web's thread id links,
  experiment `thread_id_links`): `GET /api/v1/threads/:id/holder` → `200 { thread_id, task_id,
  title, closed, no_view? }`, the node that holds it now (a closed thread too), with `no_view: true`
  when nothing can show that task's Threads (it never had a chat and is no Org node; added
  2026-12-16, so a client says so instead of selecting the task); `404 no_thread` when no node
  holds it, `404 task_gone` when the task that holds it was deleted (its threads stay behind; added
  2026-12-15, so a client says so instead of opening a task that is not there), `400 bad_request` for a string that is not a thread id, `503 busy` when the lookup
  passes its 3 s deadline, `503 host_reconnecting` when it met a host link failure, and `503
  primary_only` on the companion. Read only, asked once per click. The phone does not call it.
- Where several threads live, in one read (additive, 2026-12-22, for the web's thread cards under a
  chat reply, experiment `threads_ref_cards`): `GET /api/v1/thread-refs?ids=th-a,th-b&viewer=<task id>`
  (1 to 40 ids) → `200 { refs: [{ id, task_id, thread_id, below? }] }`, a merged thread's `thread_id`
  being the one it went into, and `below: true` when the viewer's own Threads list that task's; `{ id }`
  alone when no thread has it, `{ id, gone: true }` when its task was deleted. `400 bad_request` for no
  id, a bad one or more than 40, `503 busy` past its 3 s deadline, `503 primary_only` on the companion.
  The phone does not call it.
- What threads and tasks hold (reviews, tickets, documents, links) and who made each (`src/web/routes/artifacts-v1.ts`,
  experiment `artifacts_shown`): `GET /api/v1/artifacts?node=<task id>` answers `{ threads: { "th-...": Row[] } }` for its open
  threads, `&thread=th-...` one thread's `{ artifacts: Row[] }`, `?task=<id>` a task's `{ artifacts: Row[], threads: [{ id, title,
  node }] }`. A row has `target` (URL or path), `group` (`review`, `ticket`, `doc`, `thread`, `link`), `name`, `title?`, `status?
  { tone, text }`, `how` (`made`: `by` is the task on record as its maker; `linked`: `by` a task, or `who` is `user` or `unknown`),
  `at?`, `off?` (it can be taken off here); most urgent first. `POST /api/v1/artifacts { node, thread | task, add: "<URL or absolute path>" | remove: "<target>" }`
  answers the rows after it with `changed`. 400 when `add` is neither, or `too_long` (180 characters); 409 `made_here` for a link
  the task made, `full` for a thread that keeps as many of its own as it can; 503 `primary_only` on a replica.

### Focus spaces (additive, 2026-11-21, experiment `focus_workspace`): `/focus-spaces`

A focus space names a few projects and tasks; while the person is in one, clients show only its
tasks (a task is inside when its project, case-insensitive with `""` as Inbox, is named, or it or
an ancestor by `parent_task_id` is named). The focus is one per person, held by the server, and its
quiet hold lets only pushes about tasks inside through. Every route answers `404 experiment_off`
while the experiment is off; writes answer `501 not_supported_cloud` on the cloud companion.

- `GET /focus-spaces` → `{ spaces: [{ id, name, projects, tasks, apps, createdAt, updatedAt }], active: { spaceId?, name, scope: { projects?, tasks? }, apps?, since, until?, by, owner? } | null, apps: [{ pluginId, name, declared? }] }`
- `POST /focus-spaces { name, projects?, tasks?, apps? }` → `{ space }`; `PATCH /focus-spaces/:id`, `DELETE /focus-spaces/:id`
- `PUT /focus-spaces/active { spaceId } | { scope, name? }, until?` → `{ active }` (`until`: epoch ms within 24 h)
- `DELETE /focus-spaces/active?only_by=` → `{ ended }`
- The events feed's `focus-changed` frame says to read `GET /focus-spaces` again.

### Quick input (additive, 2026-10-31): `/quick/ask`, `/quick/warm`, `/quick/main`, `/quick/task-message`, `/quick/send`, `/quick/tasks`

What a launcher on the Mac calls (the Alfred workflow and Raycast extension in
`desktop/launchers/`, the app's Spotlight actions in `desktop/WalnutIntents.swift`).
Every route answers `501 not_supported_cloud` on a cloud companion.

- `POST /quick/ask {text, context?, conversation?}`: a fast answer from a light model with no
  tools (`ai.run`, caller `walnut:quick-input`, effort `quick`). `text` is 1 to 20000 characters;
  `context` (at most 60000) is text the user selected; the same `conversation` id lets a
  follow-up see the earlier turns. The answer streams as NDJSON lines:
  `{"type":"text","delta":"…"}`, then `{"type":"result","text":"…","durationMs":…}` or
  `{"type":"error","code":"…","message":"…"}`. Closing the request stops waiting for the answer.
- `POST /quick/warm`: `204` at once; starts a warm model process so the next ask answers sooner.
- `GET /quick/main`: `{taskId, sessionId}` of Main and the session its chat runs on (`null` when
  there is none yet).
- `POST /quick/main {text, images?, follow?}`: puts the text into Main's chat as the user's message, or
  starts Main's session with it. Answers `{taskId, sessionId, started, held?, messageId?}`;
  `held: true` means Main waits on the user's answer to a prompt first and nothing was sent.
  `images` (additive): up to 5 `{data: <raw base64>, mediaType}` (`image/png`, `image/jpeg`,
  `image/gif`, `image/webp`; others are dropped), a screenshot from the clipboard. They are saved
  on the Mac and named by path in the message the session reads, as
  `POST /sessions/:id/messages` does; with one the text may be empty.
  With `follow: true` the answer is NDJSON instead: `{"type":"sent"|"held",taskId,sessionId,started,messageId?}`,
  then Main's reply to this message as it is written (`{"type":"text","delta"}`,
  `{"type":"activity","detail"}`; `{"type":"reset"}` drops the words shown so far: a message sent
  while Main was in a turn is often answered by the next turn, which then is the reply), ending with `{"type":"result","text","unfinished"?}` or
  `{"type":"error","code","message"}`. The reply is the turn that took this message (matched by
  its delivery and turn generation), never a turn that was running before it; `unfinished` means
  the follow gave up after 15 minutes. Closing the request stops the follow, not Main's turn.
- `POST /quick/session {text, taskId?, images?}` (added 2026-11-01): a normal Claude Code session
  in Walnut, the kind a quick question runs. With no `taskId` a new ask starts with the text (the
  phone's New chat); with the `taskId` the first answer named, the text goes into that ask's chat
  (`404 task_not_found` for any other id). Answers the NDJSON stream of `/quick/main` with
  `follow: true`: `{"type":"sent"|"held",taskId,sessionId,started}`, then the reply to this message.
- `POST /quick/task-message {taskId, text, images?}`: the same send for one task found with
  `/quick/tasks`: the text (and `images`) go into that task's chat as the user's message, or start
  its session when it has none. `taskId` is the exact id (`404 task_not_found` for anything else,
  a prefix included). Answers `{taskId, sessionId, started, held?, messageId?}`.
- `POST /quick/send {to?, text, images?, follow?}`: the quick bar's send, the same send to the task
  `to` names (Main when absent, `ceo` or `main`), answered as `/quick/main`.
- `userUuid`, `resend` (additive, 2026-11-22, on `/quick/main`, `/quick/task-message` and
  `/quick/send`): `userUuid` is a v4 uuid the client made for this send (anything else answers
  `400 bad_request`); the message's line in its session carries it (a send that starts the
  task's session starts it with that line). The same `userUuid` again to the same target is that
  send, never a second copy: it gets the first send's answer, or, when the server lost it (a
  restart), `sent` with the queued row's `messageId`, or `delivered` when its line already ran
  (the JSON answer then carries `alreadyDelivered: true`). `resend` is `auto` (the client sends it
  again by itself after a send the server never confirmed: no answer, or one that broke off or
  ended before its `sent` line) or `person` (its Send again); a `resend: "auto"` never puts back a
  message that was set aside (parked), a `resend: "person"` does. Without `userUuid` everything
  works as before.
- `GET /quick/tasks?q=&limit=6&recent=`: `{tasks: [{id, title, project, state, stateLabel}]}`, open
  tasks first; `state` is the user status (`needs`, `working`, `waiting`, `done`). With no `q`,
  nothing, unless `recent=1`: then the open board tasks, the ones needing the user first. Open one with the
  link `open-walnut://open?to=/tasks/<id>`, which the Mac app sends to that page (a target is a
  console path; the only queries it may carry are a session's `id`, `tab` and `letter`, and a
  note's `path`: `open-walnut://open?to=` + the encoded `/notes?path=<encoded vault path>`).
  Launchers find notes with `GET /notes/search`.

### Task actions (additive, Wave 1 2026-08) — detail / delete / field setters / batch / focus

All Class A: same task-manager core as the web console; on a cloud REPLICA
each mutation writes the local store and a task-outbox op rides git-sync back
to the primary (no bridge). Task ids accept unique prefixes; an ambiguous
prefix → `400 bad_request`, unknown → `404 not_found`.

- `GET /api/v1/tasks/:id` → `200 { "task": {…} }` — the FULL task row
  (including `description`, `note`, `summary`, `session_ids` — this is the
  description/note **readback** the slim list omits), decorated with:
  `is_blocked` + `resolved_dependencies` (when `depends_on` is set),
  `dependents`, `children`, `parent` (each a slim `{ id, title, phase, … }`).
- `DELETE /api/v1/tasks/:id[?force=true]` → `204`. With active sessions:
  `409 conflict` + `active_session_ids` unless `force=true` (query or body),
  which stops the sessions first, then deletes.
- `POST /api/v1/tasks/:id/complete` (additive, 2026-08) → `200 { "task" }` —
  full `completeTask()` semantics. NOT the same as `PATCH { status: "done" }`:
  this one also auto-unpins the task from the Focus bar (and compacts the
  remaining `pin_order`s) and AWAITS the external-sync push, so a
  plugin-backed task that failed to reach its remote store answers an error
  instead of a silent `200`. Open subtasks never block it (since 2026-10-04;
  before that it answered `409 conflict` + `active_children`): they are not
  touched and keep running, and the body adds `open_subtasks`, up to 20
  `{ id, title, phase }` rows (`more_open_subtasks` counts the rest), only when
  there are any. A COMPLETE parent hears nothing more from them. Added
  for the CLI's `open-walnut done`, which has always had these semantics.
- `POST /api/v1/tasks/:id/start` (additive, 2026-08) body
  `{ "message"?, "cwd"?, "host"?, "model"?, "mode"?, "engine"?,
  "expect_reply"?: bool, "reply_timeout"?: number }` →
  `202 { "taskId", "title", "sessionId"?, "requestId"?, "started", "starting"? }`: start a NEW
  session for an EXISTING task and send it the first message (the
  `session_start` op). Distinct from `POST /api/v1/sessions`, whose body
  requires an absolute `cwd`: this one names only a task and lets the
  session-runner resolve cwd from the task/project chain (`task.cwd` → parent
  chain → project `default_cwd` → project memory dir). `sessionId` is
  preassigned for the `claude` engine, so it comes back in this response;
  `codex` sessions derive their own id from the ACP adapter and answer without
  one. `started` is true once the session process is up; a start still
  spawning when the answer goes out (about 5 s; an ACP engine often takes
  longer) answers `started: false` with `starting: true` (additive,
  2026-10-30): accepted and on its way, not a failure; read the task again to
  see the session. A task that already has a live (`running`/`idle`) session answers
  `409 session_exists` with `existing_session_id` as a TOP-LEVEL sibling of
  `error` (`{ "error": {...}, "existing_session_id": "..." }`): talk to it with
  `POST /api/v1/messages` instead of opening a second one. `expect_reply: true`
  registers a reply request against the caller session
  (`x-walnut-caller-sid`) and returns its `requestId`. When that caller is a
  worker session and the task belongs to its project, has no cwd of its own and
  the body names neither `cwd` nor `host`, the session starts on the caller's
  host in the caller's cwd, as one pair (additive, 2026-09-23). A worker caller's
  start waits for a free slot on the host it would run on (each host's slots:
  one per two CPUs and per 3 GB of memory, 2 to 32, or its `session_limits`
  setting; plus its load caps), queued as above (2026-11-05; the per-lead cap
  of 8 is gone); the human and a Personal AI ask are never limited.
  Additive, 2026-10-27 (the draft column's launch choices, for agents):
  `"effort"?` (`low|medium|high|xhigh|max`, claude engine only; `400` with an
  ACP engine), `"create_cwd"?: true` (make `cwd` on its host first),
  `"workspace"?: { "provider", "inputs"? }` (an isolated workspace; answers
  `preparing: true` and starts in it once ready; `409` when the task already
  has a live session or a conversation, or is complete; `400` when the task has
  no folder to copy or `create_cwd` comes with it) and `"user_request"?` (the
  user's own words asking for the start, 10+ characters: a worker caller's
  start then goes ahead at once even on a full host; shorter is `400`).
  The answer adds `applied`, the names of those fields it honoured; a server
  older than them omits it and ignores the fields.
  Additive, 2026-11-12: `"cwd_chosen"?: true` says the person picked `cwd`
  for this start (the web draft's folder picker; the `walnut` CLI's
  task_start / task_create send it whenever they name a `cwd`). A VP or lead
  (`org_role` lead or router) runs in its own task directory whatever folder
  the body names, except one picked this way on a request with no
  `x-walnut-caller-sid`; a client that omits the flag (an older one, or the
  board's start button, which fills in the task's folder) chose nothing.
  `202` means ACCEPTED,
  not spawned (the spawn is async in session-runner), same as `POST /sessions`.
  Class C: `501 not_supported_cloud` on a REPLICA (no session-runner there);
  use `POST /api/v1/sessions`, which relays over the bridge.
  Added for the CLI's `open-walnut start <task_id>`.
  **Breaking, 2026-08**: the old `{ "resume", "prompt" }` body and the
  `{ "action", "resume_missed" }` response fields are GONE. `resume` is not a
  start mode any more: sending into a live session is `POST /api/v1/messages`
  with the task id as `to`, which resolves the task's session itself.
- `POST /api/v1/tasks/:id/star` → `200 { "task", "starred": false }` — RETIRED
  no-op. The starred system was removed in 2026-08; the route stays mounted for
  this frozen contract, still resolves the id (unknown id → `404`), and still
  answers the documented shape so an older client's decoder keeps working. It
  writes nothing, and `starred` is always `false`.
- `POST /api/v1/tasks/:id/notes` body `{ "content" }` → `200 { "task" }` —
  appends a timestamped note entry: under a `### YYYY-MM-DD HH:MM UTC` line,
  below the note's `## Kept Entries` header (added the first time), the part
  of a note the turn-end summary never rewrites.
- `PUT /api/v1/tasks/:id/note` | `/description` | `/summary` body
  `{ "content", "expectedHash"? }` → `200 { "task", "contentHash" }` — replaces
  that field.
  - `expectedHash` (optional, additive, 2026-12): the text the edit was made
    from, as the first 12 hex digits of its sha256 (UTF-8; `""` for no text).
    Another text there now → `409 conflict` with `currentHash` and
    `serverContent` beside `error`, and nothing is written: merge, then save
    again with `currentHash`. Without it the save replaces whatever is there.
  - `contentHash` (additive, 2026-12): the hash of the text as stored, which
    can differ from the one sent (a masked secret). Use it for the next save.
  - `PATCH /api/v1/tasks/:id` with `description` takes the same `expectedHash`
    and answers the same `contentHash` or 409; refused, none of its fields is
    written.
- `PUT /api/v1/tasks/:id/depends-on` body `{ "depends_on": [ids] }` →
  `200 { "task" }`; a cycle → `409 conflict` + `task_id`/`dep_id`.
- `PATCH /api/v1/tasks/reorder` body `{ "project", "taskIds" }` →
  `200 { "ok": true }` — permutes the given tasks within ONE project group
  (`project: ""` = Inbox; it's a type check, not a truthiness check).
- `POST /api/v1/tasks/batch/phase` body `{ "task_ids", "phase" }` →
  `200 { "changed": [Task], "failed": [{id, ok, error}], "syncFailed" }` —
  PARTIAL SUCCESS by design: one blocked task never voids the rest. `phase`
  is a task phase (`TODO`…`COMPLETE`). `syncFailed` rows DID change locally
  (only the external push failed) — don't roll them back client-side.
- `POST /api/v1/tasks/batch/delete` body `{ "task_ids", "force"? }` →
  `200 { "deleted": [Task], "failed": [{id, ok, error}] }` — same
  partial-success contract (POST, not DELETE, because the ids ride the body).
- Focus bar (pin state lives on the task):
  - `GET /api/v1/focus/tasks` → `TierResult`: `{ "pinned_tasks": [ids],
    "focus_tasks", "satellite_tasks", "backlog_tasks", "wait_tasks",
    "custom_tier_tasks": { "<ct_id>": [ids] } }`. `backlog_tasks` is always
    `[]` since the Backlog tier was retired (2026-10, its rows moved to
    `wait`); the key stays so an older client keeps decoding.
  - `POST /api/v1/focus/tasks/:id` → `200 { "pinned_tasks" }` (idempotent;
    pinning a completed task → `409 conflict`).
  - `DELETE /api/v1/focus/tasks/:id` → `200 { "pinned_tasks" }` (idempotent).
  - `PUT /api/v1/focus/reorder` body `{ "task_ids" }` → the FULL `TierResult`
    (never a pinned-only payload — clients apply it as a lossless snapshot).
  - `PUT /api/v1/focus/tasks/:id/tier` body `{ "tier" }` → `TierResult`.
    `tier` ∈ `focus|satellite|wait` or a registered `ct_*` id (the retired
    `backlog` is accepted and lands in `wait`); anything else →
    `400 bad_request`.
  - `GET /api/v1/focus/tiers` → `{ "tiers": [ { "id": "ct_…", "label" } ] }`.
- Board order (additive, 2026-09). A client that draws a pinned tier must
  draw it in the console's order, which is ONE rule:
  `web/src/utils/pinned-tier-order.ts` (`orderPinnedTier`), twinned on iOS by
  `ios-native/Walnut/Views/Tasks/PinnedTierOrder.swift` and pinned for both by
  the shared fixture `tests/fixtures/pinned-tier-order/`. Its inputs are all
  server-side:
  - the tier's rows in the `TierResult` order (`pin_order` ascending),
    completed rows left out;
  - the tier's view mode (`project` = By project, `custom` = Custom order);
  - `projects` from `GET /api/v1/ordering`;
  - each row's folder, from the `member_ids` of `GET /api/v1/tasks/groups`.

  `custom` keeps pin order and gathers each folder at its first member.
  `project` groups the rows by project (the projects named in `ordering`
  first, in that order and case-insensitively, then the others where their
  first row appears), loose rows ahead of folder blocks. A new pin gets the
  highest `pin_order`, so it lands at the FOOT of its group. Date and search
  filters hide rows afterwards and never reorder what stays. A client that
  shows completed rows (iOS `show done`) still orders the open rows without
  them, draws each completed row in its pin place inside its own group, and
  puts a group that only completed rows have after the others.

### Task transfer and host profiles (additive, 2026-10): `/tasks/:id/transfer`, `/transfers/:id`, `/hosts/:host/profile`

A task holds ONE ACTIVE session at a time (a second active session for a task is
`409 task_has_session`). A transfer keeps the task (since 2026-12-18): its id,
conversation, requests and queue stay. Another host is a move (as `/tasks/:id/move`,
an isolated workspace included: it rides whole and the task no longer runs in it),
another engine an engine switch, another directory or `mode: "brief"` a new session
of the same engine in the same task, and only `model`, `effort` or `permission_mode`
are applied to the running session. A new task carrying the conversation is
`POST /sessions/:id/fork`.

- `GET /api/v1/tasks/:id/transfer-options` → `200 { taskId, source: { sessionId,
  engine, host, cwd } | null, engines: [{ id, displayName }], hosts: [{ alias,
  label?, kind, probedAt, connected? }], options: [{ engine, host, blockedReason? }],
  asking?, defaultMode?: "carry" | "brief" }` (`defaultMode`, additive: how the
  conversation goes when `mode` is left out, `brief` with the experiment
  `move_summary_first`). `blockedReason` is one sentence for a person, with the host's
  shown name: the host is not connected now (its row also says `connected: false`), the
  engine is not installed there, or it never runs there. It is what Walnut already
  knows: no host is waited for, and a pair nothing is known against has none. `asking:
  true`: a connected host is being asked about its engines behind this answer, so a read
  two seconds later may know more.
- `POST /api/v1/tasks/:id/transfer { engine?, host?, cwd? | "auto", mode?:
  "carry" | "brief", model?, effort?, permission_mode?, message?, wait_ms? }` runs as
  a job and waits up to `wait_ms` (default 20000, at most 25000): `200 { transferId,
  state: "done" | "pending" | "switching", taskId, title, sessionId?, sourceTaskId,
  sameTask: true, sourceCompleted: false, history: "carried" | "resumed" | "brief" |
  "live", target: { engine, host, cwd }, moved?, transcriptPath? }` (`taskId` and
  `sourceTaskId` are the same task; `pending`: an agent's transfer waits for the
  running turn), or `202 { transferId, state: "running" }`, or the refusal's status
  with `{ error, code }` (`no_conversation`, `nothing_to_transfer`, `unknown_host`,
  `engine_host_unsupported`, `bad_cwd`, `control_refused`, and the move's and switch's
  own codes). `error` is written for a person; the technical line, when there is one, is
  `detail`, and a step for an agent is `hint`. `keep_source` is ignored. A second POST for a task whose transfer is
  running joins that job. The writes here answer `501 not_supported_cloud` on the
  companion.
- A running answer carries `checking: true` while the target is still asked whether it is there and runs the engine
  (the task shows no switch yet).
- `GET /api/v1/transfers/:id?wait_ms=` → the same three answers; `404
  transfer_not_found` after an hour or a server restart (check the task instead).
- `GET /api/v1/hosts/:host/profile` → `200 { profile, summary }`: what Walnut
  learned about the host (kind, probe, repository paths, reach results, and
  `learned`: a short description Walnut regenerates in the background from the
  sessions that ran there).
- `PATCH /api/v1/hosts/:host/profile { kind?: kind | null, user_note?, refresh?:
  true }` → `200 { profile }`; `kind: null` returns to the automatic kind.

### Host fleet (additive, 2026-10): `/hosts`, `/hosts/:host`, `/hosts/pick`, `/hosts/:host/boot-start`

Every host Walnut runs work on, one card each: the same data the Settings page
(Remote Hosts, Overview), the phone and agents (`host_list`, `host_get`) read.
Read-only; a read never dials a host. Each connected host's daemon answers one
`host.vitals` (capability `host-vitals-v1`) within 3 s; a host that does not
answer in time keeps its last reading with `now.stale: true`, and a host whose
daemon predates the capability has `now` and `history` null.

- `GET /api/v1/hosts?days=30` → `200 { hosts: FleetHost[], checkedAt }`, this Mac
  (`__local__`) first, then each enabled host in config order. A row found in
  `~/.ssh/config` for a machine that has since joined the host network is the same
  machine as its joined row: the fleet lists it once, as the joined host.
- `GET /api/v1/hosts?cached=1` (additive, 2026-11) → `200 { hosts, checkedAt, refreshing }`
  at once, never waiting on a host: each card is what this Mac holds itself (the link,
  the profile, the host's Walnut server, all live) plus what the host answered at its
  last read, which the Mac keeps on disk (`WALNUT_HOME/local/fleet-cache.json`, never
  synced) across restarts. Each card adds `readAt` (ms; when its readings were read,
  null before the first read), `refreshing` (a read of it runs now), `readError` and
  `readFailedAt` (why its last read failed and when; the readings are then the older
  ones, with `now.stale: true`). `refreshing` at the top is true while any read runs.
  Only the 30 day window is cached; another `days` reads live as below.
- `POST /api/v1/hosts/refresh { hosts?: string[] }` (additive, 2026-11) → `202 { started,
  refreshing }` at once: reads the named hosts again (every host without `hosts`) in the
  background, each in parallel with its own deadline (25 s), and each card changes in the
  cached read when its own read ends. A host already being read is not read twice; a host
  the fleet does not list is skipped; `400 bad_host` for a malformed list. The Settings
  Overview reads only on a press (opening it, Refresh, a card's Details, a host's "What
  Walnut knows", Connect, Set up) and polls the cached read while `refreshing`.
- `GET /api/v1/hosts/:host?days=&bucket=` → `200 { host: FleetHost }` with its
  history over `days` (1 to 31, default 30) in buckets of `bucket` minutes (at
  least 5; default 1440, or 60 when `days` is 1); `400 bad_host`, `404 unknown_host`.
- `GET /api/v1/hosts/pick?need=ios` (several tags: `ios+always-on`, URL-encoded) →
  `200 { pick: { host, label, tags, reason } }`: a connected host whose
  `capabilities.tags` hold every tag, the caller's own host first (from
  `x-walnut-caller-sid`), then the ones placement does not call busy, then the most
  room; `409 no_capable_host` with a sentence naming who has it and why none can take
  it now, `400 bad_selector`. `POST /tasks/:id/start` and the `task_create` op take the
  same selector as `host: "@ios"` and resolve it here (the op before it creates the
  task, so a refusal makes none). With the experiment `wait_for_capable_host`, an agent's
  start whose capable hosts are all out of reach answers `202 { started: false, queued:
  { host: "@ios", reason } }` instead and waits for one (docs/reference/leader-switch.md);
  the op's own pick asks `?wait=1`, which then answers `200 { pick: null, waits: { need,
  reason } }`, so the task is made and its start queues.
- `POST /api/v1/hosts/:host/boot-start` → `200 { host: FleetHost }`: the Overview's
  "Set up" button. The host's boot start keeper probes it now and, when a setup is
  due (never after a failed attempt within its hold, never after the user ran
  `walnut daemon uninstall` there), sets the daemon up to start after a reboot. The
  answer is the card afterwards, held to 10 s: a setup still running then reads
  `daemon.bootStart.setupRunning: true` and finishes on its own. The card's
  `daemon.bootStart.next` says what a press can do: `install` (a setup is due),
  `recheck` (only a change on the host fixes it, such as an administrator enabling
  linger; a check reads it again), or null (nothing a check from here can change).
  `404 unknown_host`; `409 not_connected` (Walnut has no link to it now), `409
  not_remote` (this Mac or the cloud box), `409 companion`; `502 check_failed` (the
  probe over SSH failed, with its words).

`FleetHost`: `{ host, label, local, line, checkedAt, connection: { kind: "local" |
"ssh-tunnel" | "host-network" | "bridge" | "door", connected, phase, phaseLabel, since, rttMs, error },
system: { os, arch, cpus, memBytes, diskFreeBytes, kind, probedAt } | null, now: {
cpus, cpuUtil (0..1 | null), load: [1m, 5m, 15m] | null, memTotalBytes,
memAvailBytes, uptimeSec, bootedAt, linked, gpuUtil (0..1 | null), disk: {
totalBytes, freeBytes } | null, at, stale } | null, history: {
coverageFrom, bucketMinutes, buckets: [{ start, minutes, up, linked, cpu, mem,
sessionsMax }], windows: [{ days: 1 | 7 | 30, minutes, up, linked, online,
linkedShare, drops, downs, daemonStarts, boots }], outages: [{ from, to, minutes, kind: "down" |
"unlinked" }], boots, daemonStarts, recent?: { from, stepMinutes: 15, up, cpu, mem,
gpu | null, disk, sessions } } | null, sessions: { running }, spend: {
last30dUsd, from, basis: "list-price" } | null, server: { enabled, program,
phase, build, phone, message } | null, daemon: { version, startedAt, startup,
runtime, vitals } | null, placement: { score, busy, reasons, weight, longRunning: { ok,
reasons } }, capabilities: { tags, alwaysOn, placement: "cloud" | "local" | null, os:
"macos" | "linux" | "windows" | null, ios: { xcode, runtimes } | null, browsers: [{ name,
relay }], mcp: [{ name, plugin?, offered?, capability? }], clis, declared, unknown } }`.
`capabilities` (additive, 2026-10-31) is what a task can use the host for, built from its
`host.facts` probe (capability `host-caps-v1` adds `ios`, `browsers` and `mcp`: MCP server
names only, never a command, environment or header), its 7-day ledger (`alwaysOn`: up 95%
of at least a day of record, never a laptop) and the user's own tags
(`hosts.<alias>.capabilities` in config, which may also say `cloud` or `always-on`).
`unknown` lists what the host has not reported yet (an older daemon), which is never read
as "no". `browsers[x].relay` is true when the Walnut browser extension's native host is
registered there, which is what the `browser` tag means.
History comes from a ledger each daemon writes itself, one line a minute, kept 31
days under the host's HOME, so a Mac that slept never counts as the host being
down: `up` minutes had the host and its daemon running, `linked` minutes also had
a Walnut server linked. Shares count only minutes since the ledger began
(`coverageFrom`). `history.recent` (additive, 2026-11) is the last 12 hours in 15
minute steps, oldest first, one value a step in each list: CPU and memory in use,
GPU (the list is null for a host that never reported one) and disk in use as 0..1,
null where the host was down; `up` minutes and the most `sessions` open at once.
`now.gpuUtil` is the GPU in use (macOS accelerator statistics, Linux nvidia-smi; null
with none) and `now.disk` the disk holding the host's HOME. A daemon older than these
sends none of them. `placement.score`, `busy`, `reasons` and `weight` are session
placement's own judgment of the host, the same as `GET /api/v1/hosts/load` (all null
when its load is not known); `placement.longRunning` says whether a job that must keep
running fits there. `sessions.running`
counts Claude Code sessions whose process is alive there, idle ones included. The spend is
token counts at public list prices, not an invoice. On the companion only each
host's bridge state is known; the rest is null. `connection.kind: "door"` (additive,
2026-11) is a host reached only through the door it dials in to this Walnut (the old
leader's machine after a leader switch): `connected` is true while it is dialed in, and
nothing of this Walnut dials it; an older client reads an unknown kind as another remote
host.

### Engine switch inside a task (additive, 2026-10): `/tasks/:id/sessions`, `/tasks/:id/switch-engine`

A task can change its coding engine (Claude Code to Codex and back, any pair)
without becoming a new task. A switch ends the active session and starts a NEW
session on the other engine in the same task, directory and task directory.
Switching back to an engine the task used before resumes its earlier session
there, sent only the turns it missed (`resumed: true`, its prompt cache stays
usable), while that session's history is still a prefix of the task's
conversation: same host, directory and model, its context unchanged since the
task left it, every later session carried the whole context, and none was
compacted since; otherwise it also starts a new session. A new session's first
message carries everything the old session held in its
context (its latest compaction summary and every turn after it, in full), plus
the path of a transcript file of the whole task. When that does not fit the new
engine's window, the oldest turns after the summary are left out and the count
is recorded (`trimmed_turns`); a switch never fails for size. With the
`move_summary_first` experiment on (additive), a new session starts from a
summary the old one writes first (`engine_switch.step: "writing_summary"`
meanwhile; before it `"reading"`, for every switch; `DELETE` cancels it for as long as there is a `step`), its newest messages and the transcript file;
one that answered nothing yet, or whose summary nobody could write, goes as
above. The earlier
session stays linked to the task as history, archived with `archive_reason`
`engine_switched:<engine>` and `supersededBy`; it is not in `GET /sessions`,
and a message, reply or trigger addressed to it reaches the task's active
session instead.

- `GET /api/v1/tasks/:id/sessions` → `200 { taskId, activeSessionId,
  sessions: [{ session_id, engine, model, host, cwd, started_at, last_active_at,
  message_count, process_status, active, superseded_by?, switched_from?: {
  session_id, engine, model, at, carried_turns, trimmed_turns, compacted,
  transcript_path, carried, from_turns }, resumed?: { session_id, engine, at, carried_turns,
  from_turns }, resumes?: [...], no_turns? }], legacySessionIds, engineSwitch? }`, oldest first.
  Additive, 2027-01: `carried` is what went along (`"whole"`, `"summary"`, `"part"`, null when the
  record does not say); `from_turns` the turns the session it took over from had in that stretch
  (null when not known); `resumes` every resume in `resumed`'s shape, oldest first, so a client can
  put each stretch where it ran; `no_turns` a session started with no message in which no turn ran.
  `message_count` counts starts of the session's process, not messages.
- `POST /api/v1/tasks/:id/switch-engine { engine, text?, model?, effort?,
  permission_mode?, when?, detach?, wait_ms? }`: `text` is the message the new session starts
  with, on the same host as the old one (a switch never moves the work); without it the new
  session starts with the carried context and answers one ready line. `when: "now"` (a person's
  default) stops a running turn and switches at once; `when: "turn_end"` (an agent's default)
  waits for that turn to end: `202 { state: "pending", switchId, fromSessionId,
  engine, host }`, and it then runs by itself. `detach: true` answers `202 { state: "switching" }`
  once the switch is checked. Otherwise it waits up to
  `wait_ms` (default 25000): `200 { state: "done", taskId, switchId,
  fromSessionId, sessionId, engine, host, carriedTurns, trimmedTurns,
  transcriptPath?, resumed? }` or `202 { state: "switching" }`. Refusals: `400 bad_engine`,
  `400 bad_when`, `400 same_engine` (change the model instead), `409
  engine_not_on_host` (the task's host cannot run that engine: its CLI is not
  installed there, or it is the custom engine, which runs on the Mac only; move
  the work with `/tasks/:id/move`), `502 start_failed` (the old session is
  the task's session again), `409 sign_in_required` (the engine's CLI is not signed in on that
  host; the old session is the task's again; additive `signIn: { engine, host, hostName }` names
  where to sign in, and `error` is the sentence "<Engine> is not signed in on <host>. Open Settings
  to sign in."), `409 switch_in_progress` (one is running) and `409
  switch_pending` (one already waits for this turn; cancel it first). A task with no conversation yet just starts on the
  engine. The write answers `501 not_supported_cloud` on the companion.
- `DELETE /api/v1/tasks/:id/switch-engine` (`?deliver=1` or `{ deliver: true }`)
  cancels a switch that has not stopped the old session yet (`pending`, or `switching` with a `step`), and the picks
  that wait behind it → `200 { cancelled, delivered?, words? }`; `deliver` sends
  its message to the current session instead; `words` (additive): the person's words it took back.
  `?only=<id>` (additive): that one switch (`engine_switch.id`) or waiting pick (`engine_picks[].id`) alone; the others go
  on, with the messages held for the next session. `?to_box=1` (additive, a page with its message box open): what waited
  for it, messages sent meanwhile included, leaves the queue and comes back as `back: { messageIds, messages, asSent }`,
  each as the person sent it; a page gone by then has them sent to the session that stays. Without it they go there at
  once, as do an agent's always.
- `Task.engine_picks` (additive, 2026-12) on the task row: a person's picks made while another switch
  of the task runs, oldest first, `{ id, at, to: { engine, model?, ... }, message?, display_text? }`. The newest
  runs once that switch is over, with the words of all of them, over a restart too; with `detach` and
  a `text` such a pick is answered `202 { state: "pending" }` as soon as it is kept there. The cancel
  above takes them off as well. A pick that then cannot run leaves its words on `engine_switch`
  (`state: "failed"`, `display_text`). A new pick by the person takes such unsent words along.
- `Task.engine_switch` (additive) on the task row: `{ id, state: "pending" |
  "switching" | "done" | "failed", at, from_session_id, from_engine?, to: {
  engine, model?, effort?, permission_mode?, host? }, display_text?, session_id?, resumed?,
  carried_turns?, trimmed_turns?, transcript_path?, error?, by?, interrupted? }`, the latest
  switch. Older clients ignore it. `interrupted` (additive, optional, 2026-11): the Walnut
  server restarted (a deploy) while the switch or move ran; `state` stays `"switching"`, `error`
  says so in plain words, and the switch runs again by itself after the restart. Its shape is
  `{ at, by, cause, applied?, in_doubt?, unconfirmed_start? }` (`by`: `"a deploy"`, `"an update"`
  or `""`); clients show `error` and need nothing else from it. A move cut short this way also
  answers `503 server_restarting` with the same words.

### Pods of a Kubernetes cluster (additive, 2026-12): `/pods`, `/pods/choice`, `/pods/:name/wake`, `/pods/:name/sleep`

The pods coding tasks run in, one per task ([Kubernetes pods](./kubernetes-pods.md), experiment
`task_pods`). A pod is its task's host and no machine: `/hosts` leaves it out. The leader alone
answers (`503 needs_leader` on a follower). Nothing here deletes a pod.

- `GET /api/v1/pods` → `200 { on, backends: [{ id, label, opens, error?, status? }], pods: [{ name,
  backend, state, at?, message?, kept_gb?, month_usd?, task?: { id, title, phase, project? },
  delete_at?, kept_reason? }] }`. `on: false` (the experiment off or no cluster set up) has both lists
  empty. `status` is the cluster's own answer: `awake`, `limits { maxAwake, monthUsd }`, `month { month,
  usd }` (an estimate), and `error` says why there is none. `state`: `wanted`, `opening`, `awake`,
  `sleeping`, `asleep`, `waking`, `crashed`, `failed`, `closing`.
- `GET /api/v1/pods/choice?project=&cwd=&host=` → `200 { choice: { backend, label, byDefault, full? } |
  null, options: [{ backend, label, full? }] }`: whether a new task with that project and folder can run in a pod, whether a start that names
  no host goes there, and in `full` why none opens right now (such a start runs on its usual machine). A
  start asks for a pod by `host: "pod:<backend>"`; `options` lists the clusters it may name.
- `POST /api/v1/pods/:name/wake` → `200 { name, state, message? }` at once (`wanted` while it waits for a
  free place); `404` for an unknown pod.
- `POST /api/v1/pods/:name/sleep` → `200 { name, state }`; `409` while a turn, a background command or a
  terminal runs in it.

### Commands on another host (additive, 2026-10): `/hosts/:host/exec`, `/host-exec/grants`

A task's session runs one command on ANOTHER host (ops `host_exec`, `host_exec_read`,
`host_exec_stop`), through the Mac's link to it; the host's daemon runs it (capability
`host-exec-v1`). The caller is the session in `x-walnut-caller-sid`.

- `POST /api/v1/hosts/:host/exec { command | argv, cwd?, timeout_ms?, background?, strict?, resumable?, keep?, wait_for?, wait_ms? }` →
  `200 { host, jobId, running, exitCode, signal, timedOut, ms, cwd, output, truncated,
  outputBytes, logFile, redactedLines? }`. `command` runs in the user's login shell; `argv`
  runs a program with no shell parsing. A run ends by `timeout_ms` (default 120000, at
  most 600000; 7200000 with `background`), its process group stopped. The host always runs
  it as a job; a foreground call waits for it to end, but for a session on another host at
  most about 15 s (its gateway gives up at 20 s): a run still going answers `running: true`
  with its `jobId`, and a retry would run it twice. `output` is the last 256 KB in whole
  lines; `logFile` (in the task's directory on that host) holds all of it. A line that looks
  like a credential is replaced and counted in `redactedLines`, and a private key's whole
  block with it: a secret-shaped value, a password in a URL, and a value given to a key named
  like a password, a secret, a token or an API key (after `:` or `=`, or after a `--password`
  style flag) when it is quoted (to its closing quote), or bare and not code (`a.b`, a call or
  an index, open or closed: `os.environ[`), a placeholder (`$X`, `<x>`, `null`, a flag's
  `PASSWORD` in help text) or plain words (`expired`; for a password any bare value counts). A
  password's value has 3 characters or more, any other 6; a bare `pass` is a key only after
  `_` or `-` (`DB_PASS`), so a test runner's `PASS: name` stays. `:host` may
  be a selector (`@ios`). Refusals: `403 session_only` (no task session), `400 same_host`
  (the caller's own host: use its own shell), `404 unknown_host`, `400 bad_request`,
  `403 exec_grant_required { letterId }` (no grant yet: ONE letter asks the user, the session
  is told when they allow it), `403 exec_grant_denied`, `429 busy` (4 runs per task on all
  hosts together, 8 per host (64 on a cloud machine that stays on, or a pod), and apart from those `resumable` runs, 8 per task and 32 per host; a call at a cap waits in line for a slot first, served in
  the order calls came (up to 4 minutes with an `x-walnut-answer-by` deadline, foreground runs half of what it
  leaves; 20 s without one; less through a host's gateway); a host_exec refusal adds `retry_first_ms` (a realistic
  first try, the recent runs' median hold; also the `Retry-After` header) and `retry_after_ms` (when the call's
  turn comes at the latest, every run ahead to its deadline); a call whose request closed while it waited never
  runs; the same `job_id` again while its first call is in flight answers with that run (`sameJob: true`, or
  `409 job_starting` when its own time runs out first); every cap's refusal names the runs that hold it,
  `running: [{ jobId, host, taskId, waitOnly, ranMs?, quietMs? }]` (`host_copy`'s caps: `copying: [{ copyId, taskId, fromHost, toHost, ranMs }]`); a task reads or stops only its own runs (another task's job id: `409 job_id_taken`); a run that waited a second or
  more for its slot adds `slotWaitMs`; `cap` names the full cap (`task`, `task-waits`, `host`, `host-waits`), and `ownPace: true` marks a long run refused at its own task's cap or its host's while the runs there are live), `409 daemon_upgrade`, `503 host_offline`, `400 cwd_missing`. The grant and the host's
  hard stop are read again right before the run is sent: a revoke or a stop while the call
  waited for a slot or the host answers `403 exec_grant_revoked` or `403 exec_host_closed`
  with nothing run (also for `host_mcp`, `host_http`, `host_copy` and `host_daemon_update`).
  A body with `grant_id` is refused (`400 bad_request`): a run under one grant has its own route.
  `resumable: true` (additive, 2026-11-17): the run only waits or reads, so a daemon update on that
  host does not wait for it and ends it, its log saying so; the answer carries `resumable: true`
  when the host took it (an older daemon ignores the field, and its run holds the update as before).
- `POST /api/v1/host-exec/grants/:grantId/exec { host, command | argv, cwd?, timeout_ms?,
  background?, allow_prompts?, strict?, resumable?, keep?, job_id? }` (op `host_exec_pinned`, additive,
  2026-11-04; the server lists `host-exec-pinned-v1` in `GET /api/v1/status` `capabilities`,
  and an older one answers `404`) → the same run and answer as `POST /hosts/:host/exec`, under
  that grant only. Walnut makes no grant (not the own-host one either) and sends no letter. The
  grant must be the calling task's, for `host`, and live, and the host open, when the call starts
  and again right before the run is sent: `403 exec_grant_mismatch { grantId }` (not this task's
  grant on that host), `403 exec_grant_revoked { grantId }` (revoked, also during the wait),
  `403 exec_host_closed`, each with nothing run there; `400 bad_request` without `host`.
- `GET /api/v1/hosts/:host/exec/:jobId?offset=&wait_ms=` → the job's output from `offset`
  (else its tail) with `nextOffset`, in whole lines; `wait_ms` (at most 60000, about 10000
  for a call relayed by a host's gateway; a longer one waits 60000 and the answer adds
  `waitCappedMs: 60000`; with `wait_for` up to 600000) waits for it to end. Only the task that
  started a job reads or stops it (`404 unknown_job` otherwise). A read or a stop of the task's
  own job that never started on the host answers `404 unknown_job` with `neverStarted` (the
  host's reason) and says so: nothing ran, and the same call sent again, with its `job_id` or
  without one, runs it. A read from an offset inside a
  line starts at that line's start (up to 64 KB back), so a line is never shown in two halves.
  A revoke or a closed host while a read or a call waits on a job answers `403
  exec_grant_revoked { jobId }` or `403 exec_host_closed { jobId }` at once (not when the host's
  read comes back) and shows nothing more of it;
  the run goes on to its deadline, and `stop` and the list still reach it under a revoked grant
  (their answers add `grantRevoked: true`). A read of a job under a revoked grant
  is `403 exec_grant_revoked` too (older servers answer `exec_grant_required`).
  The list (`GET /api/v1/hosts/:host/exec`) adds `grantId`, the task's live grant on that host,
  which `host_exec_pinned` names.
  Two more refusals (additive) say why a task has no grant when no revoke is
  recorded, on every route above and `host_copy`: `403 exec_grant_missing` (the grants file no
  longer lists the grant the task had: a call that runs something makes or asks for one again the
  usual way, a read needs such a call first) and `503 exec_grants_unreadable` (the grants file, or
  the file of closed hosts, cannot be read whole and never was, so Walnut makes no grant, sends no
  letter and starts nothing until it can; try again in a minute). `exec_grant_revoked` now means
  only a revoke the store records. The Settings writes (`POST /host-exec/grants`, `DELETE
  /host-exec/grants/:id`, `PUT /host-exec/hosts/:host`) answer `503 exec_grants_unreadable` in that
  state too, and change nothing.
- `wait_for: { output?, flags?, partial?, port?, file? }` on both (in a read's query as JSON,
  `?wait_for={"output":"ready"}`; additive, 2026-11): the call answers as soon as a line of the
  job's output matches `output` (a JavaScript regular expression of at most 200 characters,
  tested on each line on its own: a line ends at `\n` or `\r` (a `\r` ends it at once, and a
  `\n` right after it ends nothing more), colour codes are removed first, a line longer than
  64 K characters is tested on its first 64 K, where `$`, `\b` and a negative lookahead never
  hold at the cut; `.` matches any character of a line, U+2028 and U+2029 included; the line still being written counts with `partial: true` once it has not
  grown for 200 ms, else only once the job ended; `flags: "i"` or a leading `(?i)` ignores case
  (`"u"` is Unicode mode), a pattern written as a literal, `/ready/i` (any JavaScript flags), is
  read as its body with its flags (`g` and `d` dropped, the answer says so), and `m`, `s`, `v`,
  an inline flag group such as `(?m)` (a modifier group such as `(?i:x)` compiles on bun, the
  server's and the binary daemon's engine, and is taken there; a host running the node source
  daemon refuses it the same way, before anything runs), `\p{...}` without `u`, `\A`, `\Z` or
  `\z` (the letter in JavaScript: `^` and `$` are the line's ends), or a line break in the pattern
  (also written `\x0a`, `\u000a`, `\cJ`, `\012`, or a class of only line breaks such as
  `[\r\n]`; an optional one, `ready\r?$`, is taken: a line holds none, and a host whose daemon
  is older refuses it until its daemon updates, on its next connect) is `400 bad_request`; so is
  syntax of other regex flavours that JavaScript reads as something else, each refusal saying what
  to write instead: grep's `[[:digit:]]`, `\<` and `\>`, PCRE's `\h`, `\Q…\E`, `\K`, `\e`, `\G`,
  `\R`, `\X`, any other letter escape JavaScript has none for (outside a class), `\x` or `\u`
  without its hex digits, and `\k` with no named group; on a read, from `offset`, else from the
  start), anything listens on `port` at one of that host's local addresses (127.0.0.1, ::1, each
  interface's), or `file` exists there (one path, not a pattern: a path with `*` or `?` is
  `400 bad_request`, `[`, `]`, `{` and `}` are part of the name; relative to the job's cwd; `~`, a leading `$HOME` (sent on as `~`) and `$WALNUT_TASK_DIR` expand, no other variable, and
  a `$WALNUT_TASK_DIR` where that host has no directory for the task is `409 task_dir_unset`; a
  symlink counts once its target exists; it is looked for about every 200 ms);
  else when the job ends or the wait runs out (a read: `wait_ms`, 60000 by default with
  `wait_for`; a run: its own `wait_ms` (with `wait_for` only, at most 600000; additive,
  2026-11), by default a foreground run to its deadline and a background run 120000, while
  `timeout_ms` stays the run's deadline; a run whose deadline falls inside the wait, to its stop
  at that deadline; for a call relayed by a host's gateway, which is how a session on another
  host calls, its answer time (about 12 s), and the answer then adds `heldMs` when that hold is
  what ended the wait, as a read with `wait_ms` cut short does; a call that reaches the server
  itself waits as long as it asks). A
  wait whose job reaches its deadline is waited on to the job's end (its stop and kill grace),
  once, as far as the answer time allows and never more than about 10 s past the wait; a job
  still running carries `deadlineInMs`, 0 while the host stops it there, or `shellExited: true`
  once its shell has exited by itself (no deadline then: what it left in its group is being
  stopped, and it ends within a few seconds; a deadline or a stop in that time is no timeout
  and no stop of the run). The answer adds
  `waitedFor { matched: "output" | "port" | "file" | null, match?, matchAt?, ms, scanned?,
  untested?, long?, unfinished?, wouldMatch?, wouldMatchAt?, tooSlow?, unreachable?, already?,
  beforeRun?, sinceRun?, unchecked?, size?, dir?, error? }` (`match`: the line (up to 300 characters, and only as the output
  filter run over it with the lines around it allows: one outside the output shown is read from
  the log with the lines around it and checked with them; one Walnut could not check that way is
  hidden, with the offset to read it at), the address or the path; `matchAt`, `wouldMatchAt`:
  where that line starts in the log; `size`: a found file's size (0: it exists and holds nothing
  yet); `dir`: the path found is a directory; `scanned`: the log offset
  up to which the output was tested, which a read takes as `offset` to go on; `untested`: the
  bytes after it the wait ran out before; `long {lines, at}`: lines tested only on their first
  64 K; `unfinished`: the matched line had no line end yet (without `partial`, it was tested
  because the job ended); `wouldMatch`: no match, but the line still being written matches, and
  only `partial` counts it; `tooSlow`: matching took about 200 ms of the matcher's CPU on the
  lines it was testing and was stopped, which ended the wait; `already`: the port or file held at
  the wait's first look, `beforeRun` that port or that file held before the run started,
  `sinceRun` it held at a later read's first look but not when the run started; `unchecked`: a
  file that could not be looked at (a mount that does not answer, a directory on its path closed
  to the user), one found as a symlink to a path that does not exist, or a port whose host's
  socket tables could not be read in time; `unreachable`: the wait was for a file alone, whose
  path stayed closed to the user there for 2 s, so it ended early; `error`: a read
  failed, or the host's matcher could not check the lines, and that ended the wait). Every wait
  answers within its bound and a moment, and still tests the output already there with
  `wait_ms` 0; a match on the line still being written (`partial`) comes back with that line in
  `output`, and an `offset` past the log's end reads from its end. An `offset` inside a line
  reads from that line's start (the answer's `offset` says where), and a wait from there tests
  that line, less any piece of it a `\r` ended before `offset`, counting a match only when it
  ends past `offset` (past the line's first match, only matches starting within 1024 characters
  before `offset` are looked for). A trailing `.*`, `.+` or `\s*` counts only as far as it must
  (`.+` one character), so a `scanned` past a `partial` prompt such as `Password:.*` does not
  match that prompt again once a byte lands after it; a trailing class repeat that must take a
  character (`\d+`, `\S+`) takes its whole run, so `port \d+` matches again as `port 3000` grows
  from `port 30`. A match on the last line the job wrote waits up to 150 ms for the job's
  end, so a job that printed it as it exited answers as ended. A strict run ends its output with
  Walnut's own line about its failed step (`walnut strict <jobId>: exit <code> [<pipe codes>] line <line>: <command>`, the line counted in the
  command as sent; in the log on the host it carries the run's seal after the id, 12 hex digits only
  this server knows, so a line the job prints in that form, its own id included, is output;
  only that job's line with the code the run exited with counts, so a job printing that text, or another
  job's log, is output like any other;
  the command as `failedStep` names it, once. In the log each such line ends in a tab and
  `(bash <major>, bg <pid>)`, a subshell's own line in `(in a subshell, bash <major>, pid <pid>)`;
  the answer drops both tags and the subshell's line. That line lends its command to the shell's
  step when it was printed right before it (nothing between) by no background job (its pid is
  not the shell's `$!`) and the step is the subshell itself, a pipe member other than the last,
  a pipe ending in a loop or `{ … }` that exited with its code, or any step under bash 4; under
  bash 3.2, which prints no line of its own after a subshell, the subshell's line last of all is
  the step when nothing was printed after it and the run exited with its code. bash's own line
  number is used only from bash 5. Known limits: under bash 4 a `( … )` that runs no ERR trap
  inside (it ends with `exit N`, or bash ran its one failing command in its place) is named by
  a command that ran before it; under bash 3.2 a background subshell that failed last of all,
  with nothing after it, is taken as the step), which a wait never matches, on any job. A job that host_exec_stop
  ended answers `stoppedByCall: true`. A run's answer adds
  `leftBehind: true` when processes it started in the background (`cmd &`, `nohup cmd &`) still
  ran in its process group when its shell exited, whatever they did with their output: they get
  2 s to end, then its process group is stopped, and `leftCommands` names them (as `ps` lists
  them, hidden like the output). `outputCut: true`: a process that had left its group (a
  daemonizing tool, one in a new session) still held its output once the group was empty; the
  job stopped reading it, and that process still runs. The server asks the host for this on
  each run (capability `host-exec-group-v1`); on a host whose daemon lacks it, the answer adds
  `groupKept: true`: that daemon stops only a group still holding the output, as before.
  At most 4 waits run on one job at once, and 32 on one host's jobs: one more is `429 busy`. A wait
  a revoke ended on the server keeps its place on the host until its own bound (up to 60 s), so a
  call right after a new grant can meet that `429 busy`. A run under
  a `job_id` the host no longer holds gets a new log (`<id>.<n>.log`), never the old run's. The host's
  daemon waits (capability `host-exec-wait-v1`) and tests the lines in a matcher process of its
  own, never on its loop or the server's. A bad `wait_for` is `400 bad_request` before
  anything runs; any `wait_for` on a host whose daemon lacks the capability is
  `400 wait_for_needs_daemon_upgrade`, also before anything runs.
  A `job_id` this task already ran answers that run with `sameJob: true`, and with
  `sameJobCommand` (that run's command) when the call sent another command, which did not run.
  Only a run that started is kept so: a `job_id` whose earlier run the host says never started
  (its Walnut server there ended before it let the run go, or could not start it) is run by this
  call, and the answer adds `earlierNeverStarted` (the host's reason).
  `keep: true` (additive, 2026-11) starts the run where this task's last keep call on that host
  ended: its working directory (unless the call names `cwd`, which wins) and its exported
  variables, new, changed and unset ones; at its end its own directory and exported variables
  are kept for the next keep call there. The server shapes the line (any daemon runs it); it
  needs bash (under sh it does nothing) and the task's directory on that host. Each save is one
  snapshot there, `$WALNUT_TASK_DIR/host-exec/keep.d/<gen>.sh` (the directory and the variables,
  written once; `<gen>` is the save's time and the run's seal), then the pointer `keep.current`,
  put in place by one rename: two lines, the generation and the directory. All are 0600; with two runs at once the last to move the pointer
  wins, and the pointer always names one run's directory and variables. A save removes the old
  snapshots except its own, the newest 4 others and any younger than 10 minutes. No value ever
  comes back in an answer. Not kept: shell functions, aliases, unexported variables, shell
  options, traps, and `PWD OLDPWD SHLVL _`, `POSIXLY_CORRECT`, `WALNUT_TASK_DIR`,
  `WALNUT_HOST_EXEC_JOB`, `walnut_*`, `BASH_*` and readonly variables. It is saved when the line
  ends, `exit N` and SIGTERM (a stop, the deadline) included; not when the line sets its own
  EXIT trap, runs `exec`, is killed by SIGKILL, leaves a DEBUG trap that fails under `extdebug`
  (bash then skips every command; the save sees that and does nothing more), or runs with
  `background: true` (that run starts from the state and saves nothing). The threat model: keep never adds output, changes the exit
  code or signal, or shows a value for any line, including one that turns on tracing or defines
  aliases or functions over builtins. The save's first step looks nothing up as a function (in
  posix mode, through special builtins only) while it removes the line's tracing, DEBUG and ERR
  traps and its functions over the builtins the save uses; the rest runs in a subshell. One that
  cannot complete (a `walnut_` variable or such a function the line made readonly, a task
  directory it cannot write) prints keep's mark on a line of its own, `walnut keep <seal>: could
  not save (<reason>)`, with strict's seal for the run, which only this server knows; the answer
  shows it as `walnut: keep could not save this run's state (<reason>); the next keep call starts
  from the last saved one`, and a line the run printed that only looks like either is never taken
  for it. With `strict`, keep's restore runs first (outside `set -e`) and its EXIT trap stands in
  for strict's own; the failed step is named the same. Before every keep call the server reads
  `keep.current` from the host (one `fs.readRange`) and puts its generation in the line, so the
  run sources exactly that snapshot; with no `cwd` named it sends the pointer's directory as the
  run's `cwd` (one that ends in white space as `<dir>/.`, which the daemon's trim leaves whole),
  so the host's macOS permission guard, its Command Line Tools check and every `wait_for.file`
  use the directory the line starts in (a call that starts in or reads a place macOS guards
  needs `allow_prompts` on that call). One the host refuses as missing (`cwd_missing`, refused
  before anything ran) runs the same job again with no `cwd`. A daemon that cannot hand the
  pointer over (no `fs.readRange`, no task directory root) has the shell read it and enter the
  directory itself, after those checks. A snapshot that cannot be read, or is gone, is said on
  the output's first line (`walnut: ...`) and the run goes on without it. Once a foreground run
  ended the server reads `keep.current` again (one more `fs.readRange`): the run's state carries
  only when the pointer names its snapshot. The answer adds `keep: { saves, saved?, why?, gone?,
  notEntered?, shellCd? }`: `saves` false for a background run; for a foreground run that ended,
  `saved` true when the pointer names this run's snapshot, `false` with `why` when it does not
  (keep's mark gives the reason when the run could print it; else the save did not run to its end,
  or a keep call that ran at the same time saved after it), `null` with `why` when the pointer could
  not be read then (a daemon that cannot hand it over, a read that failed); a run still going has
  no `saved`. Only `saved: true` says the state carries. `gone`, the kept directory that no
  longer exists (the run started in the default cwd); `notEntered`, one the shell could not start
  in (nothing ran); `shellCd: true` when the shell entered it itself. Limits: a trace sent to a
  descriptor of 10 or more (`BASH_XTRACEFD`) is not silenced in the save, nor is a trace when the
  line's own DEBUG trap under `extdebug` fails on some commands only (the line's exported values
  can then show in its own output and run log, as a trace of the line itself would); an alias named `{`
  breaks the save's first line; a readonly function over a builtin the save removes (`builtin`,
  `command`, `exec`, `shopt`, `printf`, `declare`, `compgen`, `umask`, `pwd`, `cd`) skips the
  save, with the mark; a readonly `POSIXLY_CORRECT` skips it with no mark on bash 3.2 and 4.2 and
  in posix mode, and on bash 5 leaves it outside posix mode, where a function over `set`, `trap`
  or `unset` would run in place of the builtin; the line's own DEBUG trap runs before each of the
  save's first few commands, its output on /dev/null, and one that fails under `extdebug` for only
  some commands (a counter) can skip part of the save's first step, after which the save still ends
  in bounded time; under `set -v` the output ends with the save's first line, which holds no value; on macOS's
  bash 3.2 an exported value of a few hundred KB makes each keep call seconds slower (about 13 s
  for 300 KB, measured); on Linux one exported value over 128 KiB (the kernel's limit for one
  string) makes every program a later keep call starts fail with `Argument list too long` until
  it is unset, as it would in a shell; the Command Line Tools check reads the login PATH, not one keep
  restored. Refusals: `400 bad_request` for a `keep` that is not a boolean or comes with `argv`,
  `409 task_dir_unset` on a host with no task directory for the task, `409 may_prompt` with
  `keptDir` when the line would show a dialog from the kept directory, each before anything runs.
- `POST /api/v1/hosts/:host/exec/:jobId/stop` → stops the job's process group.
- `POST /api/v1/hosts/:host/daemon-update` (op `host_daemon_update`), body optional
  `{ over_busy?: boolean }` → updates the Walnut
  daemon on a host Walnut reaches over SSH or one that joined over the host network to this
  server's build, now: `{ host, kind, phase: "running" | "updated" | "skipped" | "failed" |
  "postponed" | "held" | "checking", running, expected, message, skip?, until? }`, answered once
  it is decided or started (ask again for how it went); `until` (ms epoch) while a wait with a
  known end holds it. Without `over_busy` (or with no body, as older clients send) the update
  waits for the work in progress there; refused as busy, `message` names what the daemon counted
  open (a daemon from before 2026-11-25 says only its refusal) and what `over_busy` does. With
  `over_busy: true` the asked build goes over that work, as an update hours overdue does: it goes
  over the requests, relays, ACP workers and host_exec runs open there; CLI sessions keep running
  and the next daemon adopts them. `400 bad_request` for an `over_busy` that is not a boolean.
  Walnut does this by itself after a deploy, at most once every 2 hours per
  host, and a host whose config says `autofix: false` only this way (the rule:
  `docs/reference/session-daemon.md`). A session needs the same grant as `host_exec`; without a
  session id only the person at this computer may ask (`403 human_only`). `409 updates_itself`
  for this Mac and the cloud box (before 2026-11-25 also for an SSH host), `503 host_offline`.
- `POST /api/v1/hosts/:host/bridge-token/rotate` (op `host_bridge_token_rotate`), no body → revokes
  the host's cloud bridge machine token (`bridge-<host>`, or the name its daemon's bridge goes by,
  `bridgeAlias`) at the companion and mints a new one, pushed only to this Walnut's links to that
  daemon: `{ host, bridgeAlias?, deviceName, by, phase: "rotated" | "revoked_only" | "running",
  links: [host], message, repeated?, endedAt? }`. Not a ban: the host stays allowed
  and no other name's token changes. A daemon still dialing with the old token gets 401 and backs
  off. `revoked_only`: the companion minted no new token after the delete; every bridge push of the
  host mints again (10 to 80 s, then every 5 minutes). `running`: the companion was slow and the
  rotation goes on (answered within the caller's deadline, at most 15 s); a call while it runs, or
  within a minute after, answers that rotation (`repeated: true`). No grant: a session and a person
  alike, recorded as `by`. Refusals, nothing changed: `404 unknown_host` (not in the config),
  `409 own_credential` (`bridge-local`, this Mac's own token, whatever alias names it, or the cloud
  box's), `409 host_revoked`, `409 bridge_name_unknown` (the link is down and neither its last push nor
  a recorded twin says which name the daemon's bridge goes by), `409 no_companion`,
  `409 bridge_off`, `409 not_companion_owner` (or the companion's own 403/409 code), `503
  not_permitted` (no write permission), `503 token_cache_unreadable`, `503 companion_unreachable` (if the companion did take the delete and the answer was lost, call it
  again); `404 leader_only` on a follower.
- `GET /api/v1/host-exec/grants` (`?all=1` adds revoked) → `{ grants: [{ id, taskId,
  taskTitle, host, grantedAt, via: "letter" | "settings", revokedAt?, runs, lastRunAt?,
  lastCommand? }] }`. `POST /api/v1/host-exec/grants { task_id, host }` and
  `DELETE /api/v1/host-exec/grants/:id` are the person at this computer's only
  (`403 human_only` for a request carrying a session id or from a paired device). A grant
  covers one task on one host, any folder, until revoked; an Allow any task records on the
  letter in the user's place makes no grant.

### MCP servers and web services on another host (additive, 2026-10): `/hosts/:host/mcp`, `/hosts/:host/http`

A task's session calls an MCP server configured on ANOTHER host (ops `host_mcp_list`,
`host_mcp_tools`, `host_mcp_call`, `host_mcp_result`) or makes one web request from it
(op `host_http`), through the Mac's link; the host's daemon does the work (capabilities
`host-mcp-v1`, `host-http-v1`). Same caller rule, same refusals and the SAME grant as
`host_exec` above: one grant covers a task's commands, MCP calls and web requests on that
host, and its letter says so. The server's config and env values never leave the host.

- `GET /api/v1/hosts/:host/mcp?cwd=` → `{ host, servers: [{ name, plugin?, scope: "walnut" |
  "user" | "project" | "plugin", type: "stdio" | "http" | "sse", capability?, description? }] }`:
  the servers Claude Code there would load (plugin servers named `plugin:<plugin>:<server>`;
  with `cwd`, that project's too), and first the ones the user offers only to other hosts in
  that host's `~/.open-walnut/local/host-mcp.json` (scope `walnut`; same `mcpServers` shape
  plus an optional one-word `capability` and a `description`; `local/` is never synced, and
  that host's own sessions never load them, so they make no host tag). Names only, no grant
  needed (with `cwd`, the grant).
- `GET /api/v1/hosts/:host/mcp/:server/tools?cwd=` → `{ host, callId, running, server, tools:
  [{ name, description?, inputSchema? }] }`. The server starts on that host when it is not
  running (one per task, server and folder; stopped after 10 idle minutes; at most 8 live
  per host). An `sse` server answers `400 unsupported_transport`.
- `POST /api/v1/hosts/:host/mcp/:server/call { tool, arguments?, cwd?, timeout_ms? }` →
  `{ host, callId, running: false, server, tool, isError, text, truncated, images: [{ mimeType,
  bytes, path?, pending? }], structured?, redactedLines? }`: while the images fit 3 MB of
  base64 together, each is written into the calling task's directory on the caller's own host
  (`<task dir>/host-mcp/<callId>-N.<ext>`, through that host's daemon when it is not this Mac)
  and named by `path`; `pending` while that write still runs past a relayed caller's budget.
  An image with no `path` came back as its size only. A call ends by `timeout_ms` (default 60000, at most
  600000). For a session on another host the answer is held about 12 s (its gateway gives up
  at 20 s): a call still going answers `{ running: true, callId }`. Text is at most 512 KB;
  credential-looking lines are hidden, and `structured` is dropped when it carries one.
  Refusals beyond host_exec's: `404 unknown_server`, `502 server_failed` (with the server's
  own last stderr words), `429 busy` (4 calls at once per task).
- `GET /api/v1/hosts/:host/mcp-calls/:callId?wait_ms=` → that call's answer, waiting up to
  `wait_ms` (60000 at most). Kept 10 minutes; only the task that started it reads it
  (`404 unknown_call`).
- `POST /api/v1/hosts/:host/http { url, method?, headers?, body? | body_base64?, timeout_ms? }` →
  `{ host, url, status, statusText, headers, contentType, body | bodyBase64, bodyBytes,
  truncated, ms, redactedLines? }`: one request made from that host (http and https only,
  redirects followed, default 30000 ms, at most 300000, about 12 s for a session on another
  host). At most 256 KB of the body; text as `body`, anything else as `bodyBase64`; Set-Cookie
  values and credential-looking lines hidden. `504 timeout`, `502 request_failed`.

### One file between two hosts (additive, 2026-11): `/host-copy`

A task's session copies ONE file from one host to another (ops `host_copy`,
`host_copy_result`). The bytes go through this server in chunks: `fs.readRange` on the
sender, `fs.writePart` on the receiver (`fs-write-part-v1`), size and sha256 checked
before the file is renamed into place, so a failure leaves the target as it was. What is at
each path is read with one-byte `fs.readRange` probes, never a listing. Same caller rule as
`host_exec`; each side that is not the host the caller's session record names needs the
task's grant there (the same grant and letter; a record that names no host has no grant-free
side). The grants are checked again every 5 s during the copy and before its last part, so a
revoke stops it.

- `POST /api/v1/host-copy { from, to, from_host?, to_host?, copy_id?, allow_prompts? }` → `{ copyId,
  running: false, from_host, to_host, from, to, bytes, sha256, ms, chunks, retries,
  replaced }`. Each host defaults to the caller's own; `from` and `to` are absolute or
  `~/...` with no `..`; a `to` ending in `/`, or naming a folder, gets the source's name.
  The file lands as a plain file (the receiver's umask; the executable bit is not kept).
  `copy_id` (`hc-` and 4 to 64 of `[A-Za-z0-9_-]`) is the caller's pick (the `walnut` CLI
  sends one, as it does `job_id` for `host_exec`): the same id again from the same task
  answers that copy, before or after it ended, never a second one. The call waits up to
  60 s for the copy, less for a session on another host (about 10 s) and never past the
  caller's own deadline (`x-walnut-answer-by`, the way `host_exec` holds), then answers
  `{ running: true, copyId, bytes, sent }`; the same call again while it runs joins that
  copy. Refusals: `400 same_host | bad_request | is_directory | not_a_file`, `403
  protected_path` (credentials such as `~/.ssh`, `~/.aws`, `secrets`, or Walnut's own data
  and runtime, on either side, the final path included; a task directory is allowed), `409
  may_prompt` (on a Mac, a place macOS guards: Desktop, Documents, Downloads, Pictures,
  Movies, Music, Mail, Messages, other apps' containers, a Photos library, `/Volumes`; touching
  it shows a permission dialog on that Mac's screen; `prompt` names it, and `allow_prompts:
  true` lets the copy go there once the user agreed), `404
  unknown_host | source_missing`, `409 target_is_directory | target_not_dir | target_unknown
  | target_busy | copy_id_taken | source_changed | daemon_upgrade`, `413 too_large` (over
  2 GiB, before a byte moves), `429 busy` (2 copies at once per task, 4 on the server; a copy past that first waits
  for a place, in the order the calls came, as long as the call may hold; a file over 16 MB takes none of
  these places: it answers `running` with `waiting` until one of the 3 places for big files (one per task while another task's waits) is its own, and
  is refused only after an hour of that; any copy still running after 5 s gives its place back and goes on, up to 16 of them, 4 of one task),
  `502 checksum_mismatch | size_mismatch | read_failed | write_failed | copy_failed`, `503
  host_offline`, `504 prompt_timeout` (with `allow_prompts`, a host that gave no answer about a
  guarded place: most likely waiting at that dialog), `504 copy_deadline` (1 hour), `504 copy_stalled` (nothing of it went for 10 minutes), `403 exec_grant_revoked` (the grant was
  revoked during the copy), and host_exec's grant refusals. `target_busy`: another copy
  writes that file on that host right now. A refusal after the copy started carries its
  `copyId`. A failed copy removes the receiver's partial `<to>.walnut-part` when the
  receiver allows it (`fs-mutate-v1`, and its grant was not the one revoked); otherwise the
  refusal names it in `partialLeft` and its message says how to delete it.
- `GET /api/v1/host-copy/:copyId?wait_ms=` → that copy's answer (or its refusal), waiting
  up to `wait_ms` (default and at most 60000, and the same caller limits as above). Kept
  30 minutes after it ends; only the task that started it reads it (`404 unknown_copy`).

### Secrets copied to hosts (additive, 2026-10): `/secrets`

The user keeps a secret on the Mac (the master, `$XDG_STATE_HOME/open-walnut/secrets-master`,
outside the data home, so git sync never carries it) and picks the hosts it is copied to, so a
task there keeps working while the Mac is away. Each host's daemon keeps its copy (capability
`secrets-v1`) in `$XDG_STATE_HOME/open-walnut/secrets/<name>`, mode 0600 in a 0700 directory,
written to a temp file and renamed. A session there reads it from `$WALNUT_SECRETS_DIR/<name>`
inside the command that needs it, or gets it as an environment variable when the user says so.
No response, op result or log line ever carries a value.

- `GET /api/v1/secrets?host=` → `{ active, secrets: [{ name, description?, hosts, env?, sessions?,
  version, createdAt, updatedAt, deletedAt?, copies: { <host>: { version | null, at, error? } } }] }`.
  `active` is false on a test or throwaway server, which keeps no secrets.
- `PUT /api/v1/secrets/:name { value?, hosts?, env?, sessions?, description?, create? }` →
  `{ secret }`. A new value (a rotate) or a new `env`/`sessions` is a new version, sent to every
  host it is shared with; a host left out of `hosts` has its copy removed. The answer comes once
  the hosts have their copies or after 8 s; a host that is away (or slow) gets it in the
  background or when it next connects, and `copies` says where each stands. `create: true`
  refuses a name already taken. A session already running keeps the environment it started
  with. Refusals: `400 bad_name | bad_env | value_required`, `404 unknown_host`,
  `409 exists | isolated_server`, `500 fleet_unreadable` (the list of secrets could not be read;
  nothing changed).
- `DELETE /api/v1/secrets/:name` → `{ name, pending }`: removed from every host it was sent to;
  `pending` lists hosts that were away, and the row stays (no hosts, `deletedAt`) until they
  connect.
- `POST /api/v1/secrets/:name/send` → `{ secret }`: send it to its hosts again now.

PUT and DELETE are the person at this computer's only (`403 human_only` for a request carrying
a session id or from a paired device). A host's own secret the Mac never sent is left alone.

### Move a task to another host, and each host's load (additive, 2026-10): `/tasks/:id/move`, `/hosts/load`

A move is an engine switch with another host: the task keeps its id, its
conversation (carried as in a switch), its open requests and queued messages.
`carry` (additive) picks how the conversation goes: `summary` (its session writes one
first, `engine_switch.step: "writing_summary"` meanwhile) or `whole` (all of it, else
`409 conversation_too_long`). Left out: whole when it fits, else a summary; with the
experiment `move_summary_first` a summary first, and whole when none could be written.
The old session is stopped first; then what the task works in is packed on the
old host and set up under the task's directory on the new one: every git
repository in the old task directory that holds something a remote lacks
(commits, uncommitted and untracked files), the task directory's own files, and,
when the session ran in a checkout outside it, only the files that session
changed there (a shared checkout's other files never ride). The new host's
daemon sets each repository up (`transfer.apply`, capability `task-move-v1`); a
piece it could not becomes the new session's first steps. The old copies stay,
and nothing the target already holds is reused or removed: a move back lands
beside its earlier copy (`marina-2`), and a failed set-up removes only what that
set-up made. A home, system or temp folder is never copied whole: a task whose
session ran in one moves with only the files its edit tools wrote there (loose
ones in `<home name>-files`, those in a checkout inside it as that checkout's),
and continues in its task directory; dot folders stay. Of Walnut's data folder
nothing rides. The outcome's lines name what rode and what stayed. A
message sent to the task while it moves is held on the old session (parked,
`parkedReason` "Held while its task moves to another host"; "Held until its
task's new session is ready" when the task stays on its host) and goes with the
task, or back to the old session when the move fails; it never waits for the copy.
Once the move is done (every piece set up, the new session started), the files it
carried from a shared checkout on the old host leave that checkout: their pack is kept
under the task's directory there (`moved-out/<date>-<repo>-to-<host>/`, with a
README.txt on putting them back), then each file goes back to HEAD (or is removed when
HEAD lacks it) while it still holds what was packed; one a writer changed since stays,
and `moved` names it (daemon capability `task-move-clear-v1`). A start that names a
host never takes a recorded folder of another machine (the task's or its lead's cwd,
the project's `default_cwd` of another default host): it runs in the task's own
directory on that host.

- `GET /api/v1/tasks/:id/move-check?host=<alias>&engine=` (additive, 2026-12) → `200 {
  taskId, host, hostName, fromHost, fromHostName, engine, checkedAt, canMove, blockers,
  warnings, unknown }`: what the move would meet, asked before it; it changes nothing.
  Each entry is `{ code, words, commands?, overridable?, gaps?, signIn? }`. `blockers`
  (the move is refused): `host_unreachable` (the new host, or the old one away for only a
  moment), `host_lost_acp`, `engine_not_on_host`, `engine_signed_out`,
  `disk_full`. `warnings` (it goes ahead): `old_host_lost` (its files there come
  once it answers again; those of a task with no session stay there),
  `host_busy`, `disk_low`, `engine_outdated`,
  `setup` with `gaps: [{ kind, names, state?, words }]`, what the task has now and that
  host lacks (`kind`: `mcp`, `mcp_folder`, `instructions`, `rules`, `hooks`, `plugins`,
  `skills`, `agents`, `commands`, `env`, `login`, `tools`; names only, never a value).
  `unknown` could not be read and never means fine: `sign_in_unknown`, `load_unknown`,
  `setup_unknown`. Refusals as the move's own (`400 host_required`, `400 unknown_host`,
  `400 same_host`, `403 host_revoked`, `409 no_conversation`).
- `POST /api/v1/tasks/:id/move { host, text?, engine?, model?, team?, wait_ms?,
  user_request?, override_readiness?, check_only?, only_unstarted? }` (`check_only: true` moves nothing and answers as `move-check`) → `200 { state: "done", taskId, sessionId, host, fromHost,
  moved: [one line per piece], carriedTurns, ... }`, `202 { state: "pending" }`
  (its turn ends first) or `202 { state: "moving" }` (still copying after
  `wait_ms`, default 25000; `wait_ms: 0` answers `202 { state: "switching" }`
  once the move is checked and under way, so a refusal still answers as one).
  A task with no session yet answers `200 { state: "placed", taskId, host,
  fromHost, cwd?, moved, queued? }` (additive, 2026-12-30): its own files are copied,
  `Task.start_host` keeps the host for its start, a start waiting for a slot now waits
  for that host, and nothing starts. `only_unstarted: true` (additive, 2026-12-31) asks for that alone: a task
  that has a session by then is `409 already_started` and stays. While its files are copied `Task.start_move` (`{ host, at, by? }`)
  says so, a start of it is refused with `409 switch_in_progress`, and a restart of Walnut runs the move again. A finished task (`COMPLETE`) moves with no turn
  unless `text` was sent, and stays finished.
  `team: true` moves every open task under it too,
  one after another (a lead on that host already, with only members that stay, answers
  `200 { state: "there", team_left }`; `team: [{ taskId, title, starts_there? }]`, `starts_there` for one
  with no session yet); `team_left: [{ taskId, title, why }]` names those it
  leaves where they are (`code` `finished`, or `private_needs_ok`: a task kept local that never
  ran on that host, a machine other people use too (config `shared_hosts`), moved only when a person's request lists it in `private_ok: [taskId]`;
  an agent's request with `private_ok` is `403 private_ok_person_only`, and an agent moves such
  a task by its own id only with `user_request` quoting one whole message the user wrote in its chat or
  a thread about it since it was made local, checked in Walnut's record, else `403 private_needs_ok`). `Task.team_move`
  (`{ id, host, at, total, there, members: [{ taskId, title, state, words?, code? }] }`,
  state `next`, `waiting`, `moving`, `there`, `failed` or `skipped`; the counts include the lead
  and leave out finished members) shows each one's step, a member moved again alone too;
  `POST /tasks/:id/move/cancel` → `{ taskId, cancelled: [taskId] }` stops those not under way.
  `Task.owed_files` (`{ from_host, since, state, arrived_at?, dir?, words }`, state `waiting`,
  `copying`, `arrived` or `failed`) is what a move off an unreachable host left there; it comes
  when that host answers, into a folder of its own (`dir`) where the task then runs. Refusals: `400 host_required`,
  `400 unknown_host`, `400 same_host`, `409 task_started` (it got a session while it was moved as not
  started: move it again), `409 no_conversation` (no session yet, and
  `text`, `engine` or `model` was sent), `409 task_starting`, a blocker of the check above (`409` with its code and
  `blockers`, asked before the old session stops and again when a waiting move runs; `override_readiness: true`
  passes the `overridable` ones), `409 engine_not_on_host`, `409
  switch_in_progress`, `409 daemon_upgrade_required`, `502 target_task_dir`,
  `502 start_failed` (the task stays where it was), `409 sign_in_required` (as for
  switch-engine, its `error` then says where the copied work stays). `Task.engine_switch` carries
  `move: true`, `from_host`, `from_cwd`, `moved`, `user_words`;
  `switched_from` of the new session carries `fromHost`/`fromCwd`. `501
  not_supported_cloud` on the companion. `Task.engine_switch.files`
  (additive, 2026-12) is the task's files as records: `goes: [{ code:
  "repository"|"folder"|"files", words, names?, count?, bytes? }]` and `stays:
  [{ code: "secret"|"ignored"|"rebuild"|"large"|"failed"|"others"|"shared"|"folder",
  words, names?, count?, bytes?, why, again? }]`; `again: true` is made again there by
  an install or a build. A key or a sign-in is named, never carried.
- `GET /api/v1/tasks/:id/move-files?host=` (additive, 2026-12) → `200 { known:
  true, from, to, goes, stays, notes }`: the same records before a move, with
  nothing packed and nothing written on either host. `known: false` with `code`
  (`host_offline`, `host_too_old`, `same_host`, `slow`) and `error`
  when it cannot say.
- `GET /api/v1/hosts/load` → `200 { hosts: [{ host, label, known, cpus, load1,
  loadPerCpu, cpuBusy, memAvailShare, diskFreeBytes, running, runningLimit,
  busy, reasons, score, weight, note?, autoPick? }], caps }`. The list has every host,
  the cloud box too; only its row carries `note` (what it is: a small machine that costs
  money while it works) and `autoPick: false` (no automatic pick takes it; move a task
  there when asked; additive, 2026-11). `weight` is config `placement_weights`
  (keys `local` or a host alias; 100 prefer, 50 normal, 25 less often, 0 never, as
  `hosts[x].place: false`): it scales `score`, so a preferred host takes overflow first. A first `POST /tasks/:id/start` that names no
  host and no cwd keeps the host it would use unless that host is over a cap and
  another has room; its answer then carries `placement: { host, from, moved,
  reason, cwd?, setUp? }`. Mac-only work (iOS, the Mac app, the user's screen)
  stays on the Mac, and so does a task with an isolated workspace. A remote host is
  taken only once Walnut has checked its Claude Code and found it able to start a
  session (installed, signed in, new enough; additive, 2026-11-05). Placement holds
  a start at most `WALNUT_PLACE_SETUP_MS` (25000); past it the start stays where it
  would have run.

### Sessions (read-only)

- `GET /api/v1/me` (additive, 2026-09-23) → who the `x-walnut-caller-sid`
  caller is and where it stands: `{ "kind": "human" }` (no header),
  `{ "kind": "external" }` (an id Walnut does not know), `{ "kind": "unknown" }`
  (a replica, which has no session registry), `{ "kind": "untracked", "session" }`
  (a session with no task), or `{ "kind": "ask" | "worker", "task": { id, title,
  project, group_id?, group_label? }, "session": { id, host, cwd? } }`. `ask` is a
  Personal AI conversation; only `worker` is placed from. Cheap by design (one
  registry lookup and one task read, no projection export), so an agent-facing
  list can ask it before every query.
  The `task_list` op does exactly that to apply its default folder ring.
  A caller that authenticated as a paired device (a phone's bearer token, a
  signed-in browser's token or cookie) also gets `"device": { "name" }`, the
  name of its own record in `GET /api/devices` (additive, 2026-10-14).
- `GET /api/v1/me/open` (additive, 2026-09-30) → what is still open for the
  calling session's task: `{ "task"?: { id, title }, "subtasks": [{ id, title,
  phase }], "moreSubtasks", "waitingOn": [{ id, to, preview, createdAt }],
  "askedOfYou": [{ id, from, preview, createdAt }], "text" }`. Unfinished direct
  subtasks (at most 20, the rest counted), the session's reply requests still
  pending and the requests to it that it has not answered (at most 10 each).
  `text` is the short block the session reads right after a compaction, through
  the CLI's SessionStart hook (the `open_items` op in hook mode); `''` when
  nothing is open. A caller with no task gets empty lists and `''`.
  With `?hook=compact` (added 2026-11-18), `parts=<n>` (1 to 8) says the session has n more
  compaction hooks that restate its changed default instructions, so `text` leaves them out
  and says so; `part=<i>&of=<n>` answers only part i of that restatement in `text`, with
  `"instructionPart": { part, of }` (`of` is the real count; `text` is `''` past it). An
  older server ignores both, and the CLI prints a part only when `instructionPart.part`
  matches the one asked for.
  `?hook=stop` (added 2026-10-29) answers only `{ "stop": { reason, requests } | null }`:
  whether the calling session holds a request it has not answered as its turn ends
  (read by the CLI's Stop hook through `open_items` hook `stop`, which prints a Stop hook
  `block` answer, or `{}`).
- `GET /api/v1/sessions?status=running|idle|stopped|error&scope=folder|project|all` →
  `{ "sessions": [ProjectedSession], "you"?: ProjectedSession, "scope": "folder|project|all", "syncedAt": "<ISO>" }`
- `ProjectedSession`: `{ id, title?, task_id?, task_title?,
  project?, group_id?, group_label?, host, process_status, model?, mode?, started_at, last_active_at,
  message_count, cwd?, pinned?, focus_tier?, description? }` — `host` is `""`
  for sessions on the primary box, otherwise the host alias; `pinned` /
  `focus_tier` mirror the owning task's pin state at export time;
  `description` is truncated to ~300 chars; `group_id` / `group_label`
  (additive 2026-09) are the local-only FOLDER the owning task sits in, and a
  nested folder contributes its own label rather than the ancestor chain.
- `scope` + `you` (additive 2026-09) answer "which sessions are near me", for an
  agent that has to find the session it should message. The caller is identified
  by the `x-walnut-caller-sid` header (the same provenance header
  `POST /api/v1/messages` reads, set by the ops executor from
  `WALNUT_SESSION_ID`): when it resolves to a session, `you` is that session's
  own row, so a caller learns its own handle, project and folder in the same
  trip. `scope=folder` keeps the rows whose task sits in the caller's folder,
  `scope=project` the rows in its project, and `all` (the default, so every
  existing client is untouched) keeps everything. A caller with no folder gets
  the project ring instead of an empty list, and the response's `scope` is the
  ring actually applied, not the one asked for. A narrowing scope with no
  recognised session caller answers `400 bad_request` rather than a silently
  unfiltered list; an unknown scope word answers `400` too. The `status` filter
  composes with any scope, and `you` is resolved before it, so a status the
  caller itself does not match never erases the caller's own row.
- `focus_tier` values: `"focus"`, `"wait"`, a custom tier id (`ct_` + 8
  alphanumerics — user-defined tiers, added 2026-08), or absent (= Satellite,
  the default bucket). `"backlog"` (built-in 2026-08 to 2026-10) is never
  served any more: the server reads and writes it as `"wait"`. Clients that
  only understand the built-ins should treat any unrecognized value as
  Satellite.
- Scope: all live sessions + sessions stopped in the last 14 days, newest
  first, capped at 500. System sessions (triage/cron/hooks) and archived
  sessions are excluded. Lane-bound sessions (2026-08) — ones that back a
  persistent UI conversation surface rather than a user-launched session — are
  also excluded; no row shape changed, the list just never contains them.
- Provenance/laggy-replica semantics identical to `/tasks` (`syncedAt`,
  `503 unavailable` on a fresh companion).
- `GET /api/v1/sessions/:id/transcript?fresh=1&rich=1` →
  `{ "sessionId", "exportedAt", "truncated", "rich"?, "messages": [ { role, text,
  timestamp, kind?, detail?, resultPreview?, agent?, isError?, inputPreview?,
  thinkingText?, detailRef?, sentBy?, cliError?, opensTurn? } ] }`: a slim transcript tail (last ~100 entries; text
  capped at 4 KB/row, or 12 KB for a row that
  carries HTML, 16 KB / 48 KB on any read built live (`fresh=1`, `rich=1`, a page;
  see `rich=1` below), and the cut is made where it cannot leave half a tag behind so a
  rich reply is never truncated mid-attribute; `kind: "tool"` rows carry
  the tool name, plus additive `detail` (input summary) / `resultPreview`
  (clipped output) when available, and `kind: "thinking"` rows carry a
  one-line reasoning excerpt of ≤160+`…` chars). The heavier expanded-card fields
  (`inputPreview`, `thinkingText`) are OFF by default on this tail: it is pushed to
  the cloud companion under a 1 MB frame cap and polled while a session view is
  open, so it stays small. Ask for them with `rich=1` (below); they also ride
  `GET /api/v1/conversations/:id/messages`, which reads the same transcript
  unclipped. `agent` (additive, 2026-08) appears on
  `Task`/`Agent` tool rows and names the delegated subagent (team agent name,
  the tool input's `name`, or its `subagent_type`) — render it as a badge on
  the delegation row; the subagent's own transcript is not inlined. `isError:
  true` (additive, 2026-10) marks a tool row whose result came back as an error,
  on the slim tail too (a folded `Ran 3 commands · 1 failed` line needs it
  before any card is expanded). `sentBy` (additive, 2026-10) rides every USER
  text row and says who put it into the session: `"person"` (a person's own
  message, also when Walnut's notes ride in front of it in the same row),
  `"agent"` (a delivery from another task or from Walnut: a peer note, a reply, a
  notification, a trigger) or `"cli"` (a line the CLI wrote itself, such as the
  interrupt marker). The server decides it from the row's whole stored text, by
  the rule the web console splits turns with, so a client never guesses it from
  the clipped `text`; the iOS app uses it to fold and hide turns and to keep a
  received message out of the user's bubble. Absent on an older server, where a
  client draws user rows as it always did. Only this route carries it (`/conversations/:id/messages`
  rows do not). `added` (additive, 2026-10-29) rides a user row Walnut added to besides
  its notes in front: `[ { kind: "hint" | "context", name, label, text } ]`, the context
  blocks Walnut put first (`hint` items, its message hints, were sent until
  2026-11-01 and are no longer: no chat shows a hint), with
  `textWithoutContext` (the text without those blocks, its notes in front kept) when
  blocks came off. A client hides them unless `GET /api/v1/config` says
  `config.ui.show_walnut_additions: true` or the person asks for that one message.
  `hidden` (additive, 2026-11-25, `rich` reads only) rides an assistant text row: the lines
  Walnut left out of its `text` (its status lines). A client draws them as one closed
  "Hidden by Walnut" row under the reply only while `GET /api/v1/config` says
  `config.ui.show_hidden_lines: true` (resolved on the primary: unset is on where the server
  runs from its source checkout, off elsewhere; a replica leaves the key out while it is unset,
  and a client keeps what it last read); it is set with `PUT /api/v1/config/ui`.
  `cards` (additive, 2026-12-29) rides an assistant text row whose reply answers threads, on every
  read of this route: `[ { thread, from, to, also? } ]`, whose words are whose in this row's own
  `text`. `from` and `to` are UTF-16 code units into `text` exactly as sent (after its trim and its
  clip), `to` past the last unit; `also` (optional) lists the card's later runs `{ from, to }`, where
  words of another card stand between. One entry per card, in the order they start; the text outside
  every run is the reply's own. The card lines themselves are never in `text`. Absent on a reply that
  names no thread, on one whose words cannot be placed, and from an older server: a client then draws
  the reply plain. The companion's rows, read from a host's stream file, say the same.
  `injectedAfter` (additive, 2026-10-30) rides any row the CLI put lines in after
  (a loaded skill's text, a hook's added context, a continuation summary):
  `[ { kind: "skill" | "hook" | "context", label, text } ]`, drawn as one closed row each
  that opens to the text; `injectedBefore` carries such lines from before every row of
  the read, on the first row only. They are never rows of their own, so an older client
  that ignores the fields never draws them as the person's bubble. A Walnut message the
  CLI delivered as an injected line is a user row with `sentBy: "agent"`. `"person"` holds only for text a person
  typed (the console, the phone, the terminal, a letter answer, a side-thread question): since
  2026-11-02 Walnut frames every other line at the send, in a `peer-note` envelope naming the sender
  (the calling task, or Walnut and the source) when no envelope frames it yet, and a request a session
  makes to a person's route is sent as `api-agent`; the daemon's two corrective lines open with
  `[Walnut … automated message, not from the user]`. Older rows predate the framing, so an agent's
  unframed text from before then still reads `"person"`. Another session's mail is `"agent"` too, in any
  tag Claude Code uses for it (`cross-session-message`, `agent-message`, `teammate-message`) and by the
  line's own `origin` (anything but `human`). A `"person"` row that also carries envelopes (a notice, another
  session's mail) adds `personText`, the typed words alone (additive, 2026-11-02). A user text row a
  queued message delivered carries `walnutMessageId` (additive, 2026-11-06): that queue row's id (`qm-…`,
  the id a client posted it under), on the primary when Walnut bound the line (echo claims) and on the
  companion from the daemon's delivery marker, so a client replaces that message's queue card or
  waiting bubble by id. An `aside` row (what the session said aloud beside its running step) carries `saidFor`
  (additive, 2026-12-29), the id of the message it answers, and `saidInstead`, the ids of the messages whose own
  such words were never said, for this row answers them too: a client leaves out the `aside` rows whose `saidFor`
  another row's `saidInstead` names. One row can hold the words said for several messages; it then has no `saidFor`
  but `saidParts` (additive, 2026-12-29), each `{saidFor?, text}`, to be drawn as rows of their own. The guards are
  `tests/core/sessions/send-sender-guard.test.ts` and `tests/core/sessions/sent-by-peer-origin.test.ts`. `sentTo`
  (additive, 2026-10-30) rides a send's tool row (`task_send` by MCP or the CLI):
  `[ { ref, taskId?, title? } ]`, its targets in order, `ref` as the call or its answer
  printed it (an id or id prefix) and `taskId`/`title` when it resolved to one task; a
  loop over several tasks is one row with several. `about` (additive, 2026-10-31) rides
  an assistant text row: the task ids the message is about, at most 6, as on the history
  route's rows, with `aboutTagged: true` when the message named them itself (its
  `<walnut-about>` line, already off `text`); a client draws them as live task pills under
  the replies of Main's and a lead's session. `cliError: true` (additive, 2026-11-06) rides
  an assistant text row that is Claude Code's own error reply, not the model's answer: `text`
  reads `"Claude Code: Prompt is too long"` (or `"Claude Code: API Error: ..."`). The row stays
  `role: "assistant"` (it is how the turn ended), and a client draws it as an error notice on
  its own row, never a reply bubble; an older client ignores the field and draws a reply. The
  cloud companion's own tail (`fresh=1` over the bridge) carries it too. `opensTurn: true`
  (additive, 2026-11-19) rides the first row of a turn the CLI began on a line no row shows (a
  background agent's notification): a client starts a turn there, as at a sent user row, so a
  session its background agents wake reads as one short turn per wake-up; an older client
  ignores it. The history route's rows carry it too. `afterStop: true` (additive, 2026-12-23)
  rides the first row written after a Stop hook's note sent the turn on past the reply it had
  ended on; on this route it comes with `opensTurn: true`, so an older client too draws that
  reply as an answer and the added words below it. `taskReport: true` (additive, 2026-12-29) rides
  a user row that brought the report of a task the session handed work to (its reply, or Walnut's
  notice that it completed or failed), read from the message's envelope and never from its words, and
  never on a person's own row
  (`src/core/sessions/line-taken.ts`): the phone's voice mode in Main's session reads the answer to
  it aloud. `thread` (additive, 2026-11-20, experiment
  `reply_thread_line`) rides a user text row the person sent into a chat that keeps Threads, and
  the assistant text row that answers it: `{ id, title?, node?, closed?, gone? }`, the thread
  Walnut filed his message under (the one its `threads` hint named, followed through a merge, a
  split or a move) as it is now: `node` is the task holding it when that is not this session's,
  `closed: true` a closed one (it still opens), `gone: true` one no longer kept (shown, opens
  nothing). A client draws "↳ <title>" under the row and opens that thread on a tap; absent with
  the experiment off. Rows of one message come as thinking,
  then the text, then the tool calls (see the `/conversations/:id/messages`
  notes on row order). The primary
  box exports tails for every session it can reach — local from disk, remote
  over its SSH channel — so this works for sessions on ANY machine without
  the phone talking to that machine. When no tail was exported yet (or, for a
  stopped session in the day after it ended, the exported tail predates its end),
  the primary builds this session's tail inline (2026-10: a session that had just
  stopped used to answer 404 until the next sweep). `404 not_found` for an unknown
  id or a stopped session with nothing to read; `503 transcript_unavailable` (2026-10)
  for a known session that could not be read in time (a slow host): retry;
  `503 host_reconnecting` (2026-12) when its host is not reachable now. A just-created session still in its pre-spawn window
  (`awaiting_spawn`, no pid) answers `200` with `messages: []` on the primary
  box — fast and unambiguous, instead of a 404 the client would have to
  interpret as "poll again".
- `fresh=1` (additive): the PRIMARY box reads the session's history **right
  now** instead of serving the (60s-throttled) sweep file — poll this every
  few seconds for a live session view. On a cloud companion `fresh=1` reads
  the live stream over the daemon bridge when that session's host is
  connected (see below), and gracefully falls back to the exported file
  otherwise. `exportedAt` tells you which one you got.
- `rich=1` (additive, 2026-09): add the two expanded-card fields to the rows
  that can carry them. `kind: "tool"` rows gain `inputPreview` (the tool's INPUT
  rendered as `key: value` lines, ≤2000+`…` chars, secret-looking values masked;
  `detail` stays the collapsed ≤160 one-liner) and `kind: "thinking"` rows gain
  `thinkingText` (a fuller reasoning excerpt, ≤2000+`…` chars, newlines kept,
  clipped from the START of the block; `text` stays the collapsed ≤160 line).
  Nothing else about the response changes: same ~100-entry tail, same
  `truncated`. Text rows on every read this route BUILDS (`fresh=1`, `rich=1`, a
  `before` page, and the inline build that stands in for a missing sweep file)
  clip at the phone's own row bound instead of the pushed tail's: 16,000
  characters for prose (the iOS history row clip) and 48,000 for a row that
  carries HTML (the window the phone renders a streaming reply in), counted in
  UTF-16 units like every length here (2026-10). At 4 KB a reply the phone had
  watched stream in whole was cut to its head plus `…` by the turn-end refetch,
  which on a long answer looked like the reply breaking off halfway. The
  companion's bridge read, its relay to the primary and a host server answering
  alone use the same live budget. Only a read served from the sweep file (a plain
  read on the primary, a replica's synced copy) keeps the 4 KB clip, so a client
  that mixes reads must not let a clipped row replace the whole text it already
  holds for that row. Parsed like `fresh`: **only the exact value `1` counts**,
  anything else (`rich=true`, `rich=0`, a bare `rich`) reads as absent.
  `kind: "tool"`/`kind: "thinking"` rows also gain `detailRef` when their excerpt
  had to cut something, and so does an assistant text row whose `text` was clipped
  (additive, 2026-12): it is the handle for `GET /api/v1/activity/detail` (below),
  so a drawer can show the whole reasoning block or tool output without this tail
  carrying it. Three things to know before wiring a client to it:
  - **A rich request is never answered with slim rows** (fixed 2026-09). On the
    primary, `rich=1` implies the same live read `fresh=1` asks for, because the
    sweep-exported file is written in the slim shape and can never carry the
    fields. Before the fix, `?rich=1` was answered from that file whenever it
    existed, so the SAME URL returned rich or slim rows depending on cache warmth
    (measured on a live box: 0 of 102 rows with `thinkingText` vs 39 of 106 with
    `fresh=1` added). The response now also carries **`rich: true|false`** on any
    request that asked for it, so the two cases that genuinely cannot produce the
    fields (a session whose history is unreadable, and a cloud replica) say so
    instead of looking empty. One thing that did NOT change: a plain read (no
    `rich`) still serves the exported file, and a rich request whose live build
    comes back empty still falls back to it. The file is the archive for a stopped
    session, and a rich request must not cost a caller the archive.
  - **Pairing it with `fresh=1` is still right.** They now mean the same thing on
    this box, so `fresh=1&rich=1` costs nothing extra, and a client that keeps its
    fast cached first phase (plain read, no `rich`) keeps it.
  - **Cost, so you can choose a cadence.** Measured on a 50-row page: raw p90
    36.8 → 54.3 KB, gzipped p90 13.8 → 17.8 KB, i.e. about +4 KB gzipped per
    read. Fine at open/foreground/turn-end cadence (tens of reads per session);
    if a client falls back to polling this every few seconds, that is ~48 KB/min
    over cellular, and dropping `rich` from the polling path alone is the
    reasonable answer. Server side it is cheap and reads nothing extra: the box
    does the same single transcript read either way, and the added work is row
    formatting only (measured +1.0 ms p50 on a normal session, +1.4 ms on a
    worst case where every field maxes its 2000-char cap, and below the noise
    floor on a session whose transcript is over 4 MB).
  - **Not on a cloud companion.** A replica has no session on disk: without
    `fresh` it serves the synced slim file, and with `fresh=1` it builds over
    the daemon bridge, which is a separate parser that emits no `thinking` rows
    at all and no `inputPreview`. `rich=1` is accepted there and answers
    `rich: false`.
- Paging (additive, 2026-10): `visible=<n>`, `before=<ISO timestamp>` and
  `since=<ISO timestamp>`. On a busy
  session the ~100-entry tail is almost all tool rows, so a client that folds a
  turn's tool calls into one line showed a few lines and nothing above them.
  - `visible=<n>` extends the slice back until it holds `n` rows a reader sees as
    text (a user message that is not injected, or assistant prose). It never
    returns fewer than the default tail and never more than 600 history entries;
    `n` above 200 counts as 200. Any value that is not a positive integer is
    ignored, not rejected.
  - `before=<ISO timestamp>` answers the page of rows strictly OLDER than that
    time, typically the `timestamp` of the oldest row the client holds. It
    combines with `visible`. `truncated: false` on that page means it reaches the
    start of the conversation. A page that begins inside a bounded read window
    (a transcript over 4 MB) is completed from a full read, and a transcript too
    large for the full read (over 32 MB) is read in 4 MB windows instead, so a
    whale pages all the way to its first message; one page reads at most four
    windows. A value that is not an ISO-8601 timestamp
    (`YYYY-MM-DDTHH:MM…`), or is longer than 40 characters, answers
    `400 invalid_before`; a read that fails
    answers `503 page_unavailable` (retryable), or `503 host_reconnecting`
    (2026-12) when the machine that keeps the session is not reachable now: the
    message names it, and no page of it can be read until it is back. A page not built within its
    deadline (5 s) answers the same 503 with `error.retryAfter` (seconds): its
    build goes on, and a retry within 30 s joins it or gets the finished page.
  - `wait=<ms>` (additive, 2026-11) gives a `before` read a longer deadline, up
    to 25000, for a caller that can hold its request that long (an agent's
    `task_history`; the phone keeps the 5 s default). Ignored without `before`,
    below the default, or when not a positive integer.
  - `since=<ISO timestamp>` extends the slice back to the first entry at or after
    that time, typically the newest row the client holds, within the same
    600-entry bound. Send it on a refetch you will stitch onto rows you already
    have: a turn longer than the default tail pushes its own start out of a
    plain tail, and keeping "the rows older than the new tail" then leaves that
    turn's head as a hole. If the answer still does not reach back to your
    newest row, replace what you hold instead of stitching. A malformed value
    answers `400 invalid_since`. A page built with it says whether it got there
    (additive, 2026-11-24): `sinceReached: true` when no entry before the page is
    after `since`, `false` when the 600-entry bound stopped it first; absent when
    the server cannot tell (a bounded window that starts at the page), and then
    the page before answers it. Every other answer with rows to a `since`
    read says it too (2026-12-16): a cloud replica's page from the tail of the session's
    file says whether its windows reached `since` (`false` when the largest window,
    or the read's time, ran out first), and a saved copy, which knows no cursor,
    says it from its rows (`true` when it is the whole session or its first row
    is at or before `since`). A
    `false` means the rows in between are missing from this answer, not from the
    session: replacing what you hold with it drops them.
  - `ids=1` (additive, 2026-11-24) gives each row of a built page its `msgId`, and
    `beforeId=<msgId>` (with `before`, the `msgId` of the row stamped `before`) ends the
    page just before that row by its place in the file rather than by time: a row stamped
    out of time order next to the cut cannot move it. A row no longer in the file leaves
    the cut to `before` alone; a malformed `beforeId`, or one without `before`, answers
    `400 invalid_before_id`.
  - A rich answer built live on the primary carries **`pageable: true`**, beside
    `rich`. That is the signal a client may ask for older pages; without it (an
    older server, a rich answer served from the exported file or from a cloud
    companion's own copy) show no "load earlier" control. A `before` read is
    never answered from the exported file, which holds the newest tail.
  - A cloud companion relays a rich or `before` read to the primary and answers
    with the primary's page, `pageable: true` included. When the primary cannot
    be reached, a newest read is built from the session's stream file on its
    host, over the host's bridge, in a tail window that grows (512 KB, 1 MB,
    2 MB) until the page holds `visible` text rows and reaches back to `since`
    (additive, 2026-12-11): `rich: false` with `pageable: true`, and
    `truncated: true` when rows exist above it. A `before` read (with
    `fresh=1`) of such a session is answered from the same file, rows strictly
    older than `before`; one the largest window does not reach answers
    `503 page_unavailable` whose message starts "Older messages are read from
    the Mac" (the phone shows "Older messages need your Mac"), only when the
    Mac itself did not answer. A Mac that answered and could not read the page
    is never named: `503 host_reconnecting` with the session's own machine in
    the message when that machine is away, else `503 page_unavailable` with
    another message (2026-12-26). With no bridge
    to the host, the newest read is the synced file (`rich: false`, no
    `pageable`; a client keeps whatever paging state it had). A host replica
    answering alone builds the same pages from its own process manager. An
    older companion answers `before` with `409 page_unavailable`.
  - The windows are of the session's conversation lines where the host's
    process manager is new enough (additive, 2026-12-12): the token deltas a
    turn streams are left out, so megabytes of them after the person's last
    message do not push it out of the page. An older one answers the raw file,
    which in a busy turn is a few minutes of it. Either way the page says
    **`truncated: true` whenever its window cut the file**; a client keeps the
    older rows it holds when an answer is `truncated`. A newest page whose
    windows were cut and hold no row at all is not answered while there is a
    copy: the synced copy is served, marked `degraded` (with no copy, the
    answer has no rows and `truncated: true`). A row's `timestamp` in such a
    page is never the time of the read: a line of the file without a time
    takes it from the stamped lines around it, the same on every read. An
    assistant text row's `text` in such a page is the reply as the primary's
    row gives it (2026-12-12; before, it was the reply as written, longer than
    the same row on every other read): Walnut's own lines are out of it, the
    `<walnut-about>` line is off `text` and its ids are `about` with
    `aboutTagged: true`, and a reply of nothing but such lines is no row. A
    reply there is the API message, as on the primary: the text blocks of one
    message are joined with a newline before those lines are looked for, so a
    message is one text row. A row's time there is the time of the line that
    first gave it something (the text row: the message's first line of words;
    a tool row: its own line), where the primary gives every row of a message
    the time of the message's first line; a tool call written on a line
    before the message's first words stays above them. A page whose window
    was cut between two text blocks of a message has the later blocks only,
    at the time of the first of them. A row whose reply named no task carries no `about` there (the
    primary's fallback from the turn is not derived), and such a page holds
    no `thinking` rows.
  - A `fresh=1` read of a session its own host runs and judges, that host
    linked to the companion, is asked of that host first, the newest page and
    every older one (`before`, `beforeId`) (additive, 2026-12-12): the
    primary's builder on the host, so the primary's rows, their order, their
    cursors and `truncated`, `rich` as asked, with `pageable: true`. An older
    page is the primary's answer for the same cursor: rows strictly older than
    `before`, and no rows when nothing is older. When that host does not give
    an older page in time the answer is `503 page_unavailable` with
    `retryAfter: 1` and a message that does not start "Older messages are read
    from the Mac" (a retry asks the host again, also right after a newest read
    that host did not answer; the stream file is not read in its place, since
    its rows are another builder's). An empty older page ends the history only
    for a session whose newest page that host builds: where the host cannot
    read the session's own transcript, so its newest page came from the stream
    file (`rich: false`), the older page is answered from that file too, like
    the `before` read of a session read from its file, above (2026-12-12). Two
    fields differ from
    the primary's own answer: **no row has a `thread`** (only the primary
    keeps Threads, so a missing `thread` there does not say the row has
    none), and a `sentTo` entry is named from the host's copy of the tasks, so
    it can be a bare `ref` where the primary's has a title. The stream file's
    window is what is left for a session whose pages the host does not build,
    and for a newest page the host did not give this time.

### GET /api/v1/activity/detail (additive, 2026-09): the full text behind one row

The `kind: "tool"` and `kind: "thinking"` rows on both list reads carry
EXCERPTS, and they stay excerpts: they ride a ~100-row page a client refetches
at every turn end, where inlining whole reasoning blocks measured ~150 KB per
read. This endpoint is how a drawer shows the rest: one row, on the tap that
asks for it.

```
GET /api/v1/activity/detail?ref=<detailRef>[&part=reasoning|input|result][&offset=<n>]
```

- `ref` (required): the row's `detailRef`, verbatim and percent-encoded. It is
  **opaque**: it names a session, a message id and the slot inside that message,
  and that is deliberately not a row position (this tail slides, and the chat
  read's `m<n>` ids are its paging cursor space). No `agentId`, `sessionId` or
  conversation id is needed, which is what lets one endpoint serve both surfaces.

**The ref's stability contract**, because a client has to know when to stop trusting
one:

- It is derived from the CLI's own ids: the message id (the API `message.id`, else
  the JSONL line `uuid`, both written once and never rewritten) plus the slot inside
  that message (its words, the reasoning, or the n-th tool call, in the order the message's
  content blocks are stored). Nothing positional, so appending turns, paging, or
  re-reading the same transcript never moves it.
- Only the PRIMARY mints refs and only the primary resolves them; a replica passes
  them through in both directions. So a row read on the LAN and tapped later through
  the cloud (or the reverse) resolves against the same box either way.
- What invalidates one: a rewind that deletes the message, a compaction that rewrites
  it, and a transcript so large (>4 MB) that the bounded read window no longer
  contains the message. A session that no longer exists does too.
- When a ref cannot be resolved the answer is **`410` with `code: "detail_gone"`**,
  and this route never answers `404`. That is the point: a `404` here means the
  server has no such route (a box older than this feature), and the two need
  different client behaviour: hide the affordance entirely, versus tell the user the
  text is no longer in the transcript. Never treat one as the other.
- `200` →

```json
{
  "version": 1,
  "kind": "thinking",
  "text": "…the whole reasoning block…",
  "textChars": 4380,
  "offset": 0,
  "truncated": false
}
```

  (`kind: "message"` for a clipped reply, with its whole words in `text`; `part=reasoning` pages it), and for a tool row:

```json
{
  "version": 1,
  "kind": "tool",
  "toolName": "Bash",
  "input": "command: deploy --stage prod …\ndescription: Deploy",
  "inputChars": 4021,
  "result": "…the tool's output…",
  "resultChars": 3187,
  "offset": 0,
  "truncated": false
}
```

- One request returns every section the row has: `text` for a reasoning row,
  `input` and `result` (either may be absent) for a tool row.
- **`<name>Chars` is measured on the text as DELIVERED, after redaction.** Every count
  and offset on this route is in **UTF-16 code units** (what `String.prototype.length`
  and Swift's `String.utf16.count` return), never graphemes and never bytes, so a
  client must compare in that unit: a grapheme count (Swift's `String.count`) reads a
  COMPLETE section as clipped as soon as the text carries emoji or CRLF line endings.
  For a section that is not truncated it equals the length of the string in the same
  response exactly, so "showing the first N of M" has N === M and never promises
  characters that do not exist. (Redaction shrinks: `AKIA…` becomes `[REDACTED]`. A
  source-based count made a complete 6,838-character result claim 6,999 and a drawer
  offered 161 characters that no request could return.) For a section that IS
  truncated the number is the source-based estimate of the whole, because the
  remainder has not been redacted yet and so has no delivered length, so act on the
  truncation flag, never on arithmetic over this number.
- **Each section says whether it fell short: `textTruncated` / `inputTruncated` /
  `resultTruncated`** (additive; present only when `true`, absent means the section is
  whole). Read these, not the numbers: a section is incomplete whenever it carries
  less than the row's text, INCLUDING when no `<name>NextOffset` is offered because
  the remainder cannot be fetched at all, and including the one case arithmetic cannot
  see (a clipped `input`, whose `inputChars` is a lower bound and can equal the text
  it came with). A cursor, in turn, is only ever offered when asking for it would
  advance, so chasing `<name>NextOffset` can never loop.
- `truncated` (top level) is the OR of those flags: useful for "is anything missing
  here", useless for labelling a section, since it cannot say which one. It is kept
  because it shipped first.
- **Redaction is unchanged at full length.** Every section passes the same masker
  the previews use, so a credential sitting past the 700-character
  `resultPreview` (one the excerpt never even reached) still arrives as
  `[REDACTED]`. The drawer is not a raw dump.
- **Ceilings, stated plainly.** One response returns at most 200,000 characters
  per section; a longer section sets `<name>NextOffset` (and `truncated: true`),
  and the rest is fetched with `part=<that section>&offset=<that number>`.
  Offsets count SOURCE characters (positions before redaction, not indices into the
  delivered string), so pages join back with nothing dropped at the seam. `offset` and
  every `<name>NextOffset` count in those same UTF-16 code units and always land on a
  character boundary, so no page begins or ends inside an emoji (a cursor is never
  adjusted; an `offset` a caller invented mid-character moves forward to the next
  boundary). `offset` without `part` is a `400` (the same number means a different
  place in a tool's input than in its result). This 200,000 is the ONLY ceiling on a section: a long tool result
  reads to its end here, by re-reading that one row from the transcript, even though the
  row a LIST read carries keeps just the first 5,000 characters of it (a whole-transcript
  parse holds every row's result at once, which is a bound worth having there and
  pointless for one row). In the rare case where that re-read cannot happen (the message
  has slid out of a large transcript's bounded window, its host is unreachable, or the
  session's transcript is served from a stream snapshot rather than the canonical JSONL),
  the answer degrades to the retained prefix with `resultTruncated: true`, the true
  `resultChars`, and **no cursor**, because the rest genuinely cannot be fetched and a
  cursor there would advertise a page that answers with an empty string.
- Errors, all of which mean "keep showing the excerpt":
  - `400 bad_request`: a ref this server did not mint, an unknown `part`, or a
    bad/ambiguous `offset`.
  - `410 detail_gone`: the row can no longer be resolved (see the stability
    contract above). Terminal for that ref; never a neighbouring row's text.
  - `503 unavailable`: the transcript could not be read, because it timed out (10 s
    budget), the read failed outright, or a replica's primary is offline; `503
    host_reconnecting` (2026-12) when the session's host is not reachable now. Retryable,
    and the only 5xx this route produces, because a read failure
    is a reachability fact about one session, not a fault of the server.
  - `404`: **not** produced by this route. It means the server predates the
    feature, in which case rows carry no `detailRef` either.
- A cloud companion CAN serve this route: it relays the read to the primary, which
  owns the transcript, as the box-level control action `server.activity.detail`
  (host `__local__`, sessionId `__server__`), and hands the primary's body back
  unchanged. A replica never resolves a ref locally, because it has neither the
  session record nor the JSONL. An offline bridge, and a primary too old to know the
  action, both answer `503`.

### Session talk (additive) — send into + stream out of a session

Each execution host's daemon dials OUT to the cloud companion over
`wss://<domain>/bridge` (authenticated with a machine token), so the phone
can talk to live sessions even when the primary box is asleep. On the
primary box the same endpoints serve directly — no bridge involved.

- `POST /api/v1/sessions/:id/messages` body `{ "text": "...", "images"?, "messageId"?, "voice"?, "threadId"?, "threadRe"?, "threadReAt"?, "threadReply"?, "threadAsk"?, "threadPick"?, "threadDrewTo"?, "threadSaw"?, "savedClaim"? }` →
  `202 { "messageId" }`. The message is delivered into the running CLI
  session (mid-turn sends are fine — the session reads them between turns).
  - `deliveredTo` (additive, 2026-11): the session the message went to, when it is not
    the one in the path. A session an engine switch replaced takes no message: it goes to
    the task's current session, and a client shows that session (its chat holds the
    message and its reply), never a bubble left waiting on the old one.
  - `threadId` (additive, 2026-11) — a thread's `th-…` id when the person sent
    this from that thread's Follow up (an Org node's Threads, `GET
    /tasks/:id/threads`): the message is filed under that thread instead of the
    one Walnut would pick. Any other value, or a session that is no Org node's,
    is ignored, never refused. Every box: the companion keeps it with a held send
    and carries it in its relay, and a send it delivers to the session's host
    directly is filed under it when the Mac is back (2026-12-04). A daemon in the
    middle older than that relays the words alone, so a client may still announce
    the thread first with `PUT /tasks/:id/threads/:thread/follow-ups/:messageId`
    (below) and send with that `messageId`.
  - `threadSaw` (additive, 2026-12-31, optional), with `threadAsk` on an Acknowledge of a decision: the question and its choices as
    his card drew them, one a line, each with its white space as single spaces, 2000 characters at most (`box-ref.ts` `questionSaid`).
    The question waits in other words or with other choices by then: `409 question_changed`, nothing is filed and it waits on.
    Left out, the Acknowledge closes the question by its id, as before.
  - `threadAsk`, `threadPick` (additive, 2026-12-27), beside `threadId`: the id of the decision his press answers, as his
    card drew it, and the label of the option he pressed (none: words of his own). The server credits that decision alone, also
    when the thread asks another by now. Without them his words are read against what the thread asks as they are filed.
  - `threadRe`, `threadReAt` (additive, 2026-12; experiment `threads_box_input`), beside `threadId`:
    the box of that thread's card the person typed in. `threadRe` is the box's ack id (a `tm-...` id
    of his last message in it, or `"opener"` / `"description"` for the node's own box), `threadReAt`
    the time that box's Acknowledge drew (left out when it drew none). The message is filed with
    `re: threadRe`. With `threadReAt` it names the one reply that box drew then (`replyTo` on the message, 2026-12-25) and
    reads that reply, nothing else on the card, a reply beside it in the same Request included; where the thread keeps
    none under that time it reads what the box's Acknowledge would (`ack_answers`). The card keeps its state while another box is unread. On a thread waiting on his decision
    the box is kept too (2026-12-07): his question about that box, never the decision's answer, so
    the thread stays waiting with its options and the held ask stays on its card. A box the thread
    does not hold, or the experiment off: the box is not kept and the message reads nothing (it
    never reads the whole card). `threadDrewTo` (additive, 2026-12-29, optional), with a box or with `threadAsk`: the
    `drawn_to` of the card he had before him, as the server served it (when he began to type, for typed words). His words and
    his press read and answer nothing newer in that Request. Left out, the time of the message counts. Either way a message
    he put aside until later stays aside, but for the one he writes on.
    `threadReply` (additive, 2026-12-25, optional), beside them: the id
    (`rp-...`) of the one reply he pressed Reply on. It goes before `threadReplies`, the time and the box:
    the message names it (`replyTo`) and reads it alone. `threadReAt` is then that reply's own `at` as
    drawn; a reply that says more since is not read. A decision's id (answered or
    waiting) makes the message about that decision: nothing beside it is read, and the id alone answers nothing.
    An id the thread does not hold is ignored and the message is filed as without it, never refused. On a closed card, which
    his words open again, a named reply (`threadReply`, or `threadReplies`) is read too, and nothing else there; a
    message that names none reads nothing. `POST /tasks/:id/threads` takes
    it too, beside `thread` and `threadRe`. A client sends the two
    fields only to a server whose `GET /api/config` (the phone: `GET /api/v1/config`) lists `thread-box-v1` in `sendCapabilities`. The companion relays both fields; when the
    host's daemon on the way does not carry them yet (capability `thread-box-v1`) the send is
    refused `409 host_updating` ("Not sent ..."), never filed without its box.
  - `threadSeen` (2026-12-11, no longer read since 2026-12-26): a client may still send it beside
    `threadId`, and it is ignored whatever it holds. His choice or his reply on a decision reads that
    decision and the words it carries; every other message on the card keeps its own status.
  - `savedClaim` (additive, 2026-12; experiment `chat_save_for_later`): `{ id, token }` of a saved
    message claimed for this send (`POST /sessions/:id/saved/:savedId/claim`). An accepted send
    removes that saved message on the primary box. A client still DELETEs it with the token
    afterwards (a relayed send may not carry the claim); already gone is fine.
  - `answeredChoice` (additive, 2026-11; experiment `brief_off`): `{ board, id, threadId }`
    when the named thread holds a Board choice still waiting on him and his words answered it
    on its Board (a bare yes picks the recommended option, words naming an option pick it,
    other words go as his note). The words reach the Board's task as that answer, not as a
    chat message. Absent otherwise; an older client reads an ordinary 202.
  - `voice` (additive, 2026-10) — `true` when the person SPOKE this message and
    will hear the answer read aloud (the phone's voice mode). The CLI also
    receives the `voice-reply` message hint after the text (a
    `<system-reminder>` block, see "Message hints" below), asking for a short
    spoken answer first and any detail below a line holding only `---`. Every
    display surface leaves the hint out of the message text. Not a boolean:
    `400 bad_request`. Absent or `false`: unchanged.
  - `voiceAcked` (additive, 2026-12): ignored since 2026-12-28. It asked for a session that
    writes no first sentence of its own, while a small model said one (`POST /api/v1/voice/ack`).
  - `interrupt` (additive, 2026-11, a body field beside these) — `true` stops the session's running turn and
    delivers this message in a fresh one (the console's "Interrupt & send"). Absent
    or `false`: unchanged (the message joins the turn or waits behind it). Not a
    boolean: `400 bad_request`. On the cloud companion the stop is relayed to the
    primary first and the message follows; when the stop cannot be delivered
    (`503 bridge_offline`) nothing is sent. Only the first arrival of a `messageId`
    stops the turn: a retry under the same id (after a lost `202`) stops nothing
    again, so it cannot cut off the turn the first send started.
  - `afterTurn` (additive, 2026-11, a body field beside these) — `true` lines the message up for AFTER
    the running turn instead of writing it into the live CLI, where it would reach the model at
    its next tool boundary and could no longer be edited or withdrawn. While a turn runs the row
    is held in the durable queue: `GET /sessions/:id/queue` lists it as an ordinary `pending` row
    (with `"afterTurn": true`), `PATCH` and `DELETE` on it work, and `POST /messages/:id/send-now`
    sends it now (with `interrupt: true` it stops the turn first). When the turn ends the oldest
    held row is sent as the next turn, one row at a time. A Stop (`POST /sessions/:id/interrupt`)
    sets every held row aside as `parked`, to be sent on a person's word. The `202` answer
    carries `"afterTurn": true` when the row was held; with no turn running the message is sent
    at once and the answer is the plain one. `interrupt` wins when both are sent. Not a boolean:
    `400 bad_request`. Absent or `false`: unchanged. The cloud companion does not hold: it relays
    the text and the message joins the running turn there.
  - `input` (additive, 2026-12, a body field beside these) — how the composer's words were entered:
    `"typed"` or `"dictated"` (spoken into the composer through the app's voice input). With the app the
    request comes from (the iPhone app's own user agent, or `x-walnut-client: iphone | web | mac`), the
    session's model and `task_history` read which app sent each message and how (the `sent-from` hint,
    docs/reference/message-hints.md); `voice: true` always reads as voice mode. Any other value is
    ignored, never refused. An app that sends none (the iPhone app today) reads as `dictated` when its
    words are a take this server transcribed in the last 15 minutes, and says nothing of how otherwise.
  - `messageId` (additive) — a client-supplied stable id (`qm-…`, ≤64 chars of
    `[A-Za-z0-9-]`) that makes the send IDEMPOTENT: a retry after a lost 202
    reuses the original id and collapses onto the already-queued/delivered
    message instead of sending twice. Omit it and the server mints one (the
    returned `messageId`). Malformed values are ignored (fresh id minted).
    Clients that retry SHOULD send the `messageId` from their first attempt.
    When the first attempt's line already ran in the CLI (finished, answered, or being
    answered now), the retry sends nothing and the `202` carries `"alreadyDelivered": true`
    (additive, 2026-11): the message and its reply are in the session's history.
  - Durability (cloud): sends land in the primary's persistent message queue
    (the same store desktop sends use) before delivery, so a daemon/CLI death
    mid-flight becomes delayed delivery — retry on `503`, never assume loss.
  - `images` (additive) — same shape/limits as the conversation endpoint
    (`[ { "data": "<raw base64>", "mediaType": "image/png" } ]`, ≤5, png/jpeg/
    gif/webp). Each image is saved to disk and the message is prefixed with
    `[Images attached — use the Read tool to view them]` plus the file paths,
    so the CLI reads them with its Read tool (remote hosts: the files are
    uploaded and paths rewritten automatically). On the cloud companion the
    images are saved on the SESSION'S HOST over the daemon bridge via the
    narrow `image.save` command (mediaType allowlist, 10MB decoded cap,
    daemon-owned directory, generated filename). `text` may be empty when
    images are present; with no images an empty `text` is still
    `400 bad_request` (unchanged for old clients).
  - `404 not_found`: unknown session. On a replica that verdict belongs to the PRIMARY (the companion asks it over the `detail` relay for any session its bounded synced list does not carry), so a primary the companion cannot reach answers `503 bridge_offline` (retryable, same as any other unreachable hop) and never `404`; the same rule covers the session stream and the `fresh=1` transcript read.
  - `400 { "error": { "code": "images_need_daemon_upgrade" } }` — (cloud only)
    the session's host runs a daemon that predates `image.save`. The daemon
    auto-upgrades on the next primary-box reconnect; retry later or send from
    the primary box.
  - `400 { "error": { "code": "image_upload_failed" } }` — (cloud only) an
    image save failed on the session's host; nothing was sent (images are
    never silently dropped).
  - `409 { "error": { "code": "session_dead" } }` — the CLI process is not
    running (idle-reaped). Waking a dead session stays a primary-box action;
    show "wake it from your desktop".
  - `503 { "error": { "code": "bridge_offline" } }` — no live bridge to that
    session's host (cloud only), for a send the replica could not bank (an
    image send). Retry with the same `messageId`; keep the composer enabled.
    A text send made while the bridge is down is banked instead:
    `202 { "messageId", "queued": true }`, delivered when the bridge returns.
    A `queued` 202 is therefore not proof the bridge is up.
  - Held (additive, cloud only): `202 { "messageId", "queued": true, "waitingFor", "waitingForName", "heldNote" }`
    when the companion accepted the message but the hop it needs is down. The
    companion delivers it once, in order, when it can (through the primary's
    queue, or the host's own path when no primary is behind it). Show it as
    held, not failed, and ask `GET /sessions/:id/messages/:messageId` what
    became of it. The three fields say what the message waits on now
    (`src/core/send-wait.ts`), and are ABSENT when nothing keeps it (its session
    is starting, a relay of it is still out): it goes within seconds, so show
    no wait at all. When they are there:
    - the session's host, off the companion or not answering: `waitingFor` = its
      alias, `waitingForName` = its label (else the alias), `heldNote` = "Can't
      reach <host> right now."; the same names with "<host> could not take it
      yet. Walnut keeps trying." when it answered and could not start the
      session, and "<host> is reconnecting." when its link to the companion came
      up within the last minute and the Mac's link to it is not back yet;
    - the Mac, only when the Mac is what holds it (the session is on the Mac, its
      host takes it only from the Mac, or only the Mac's word frees it, such as a
      stop asked there): `waitingFor` = `""` (the primary box, as in `host`),
      `waitingForName` = "your Mac", `heldNote` = "Your Mac isn't connected right
      now." or "Your Mac can't reach <host> right now.".
    A relay still unanswered after 3 s gets a ping to the host's daemon over
    the same bridge: a host that does not answer is the one named. A message held
    behind an earlier one waits on what that one waits on.
    `heldNote` is a full sentence; a client without it can say "Waiting for
    <waitingForName>". The companion answers held at the latest 8 s after the
    send arrives (was 22 s), so a client can show the held state promptly.
    A message held for the Mac does not wait for the Mac's link to come back:
    once the host answers that no Mac is behind it, the companion asks the Mac
    over the Mac's own connection whether its queue holds the message
    (`session.control` action `message.withdraw`, Mac side
    `core/sessions/mobile-relay-ledger.ts`). A pending copy with nothing of the
    session queued ahead of it is removed there (`withdrawn`), and a message
    the Mac never saw is `not-received`. Either way the Mac FENCES the id: a
    relay of it that reaches the Mac later (one still on its way) is refused,
    and the companion never relays that id again, so the host's own path
    delivers it once. The Mac's answer and the removal are one durable write.
    A message the Mac's queue already ran is reported `delivered`; one a person
    removed on the Mac settles `not_sent` (`removed_on_mac`), also when an
    older Mac took it without a record of its fate; one a stop on the Mac
    parked (`stopped`) settles `not_sent` (`session_stopped`), and the Mac
    names that stop, so the session's other held messages sent before it are
    settled the same way and a new send carries it as its fence; one it is
    delivering, one parked there for a person to retry (`parked`), one with an
    earlier message of the session still queued there (`behind`), or a Mac
    that cannot be asked, keeps it held for the Mac. (`stopped` and `parked`
    are new in this round; a companion that predates them reads them as hold.)
    A relay of a message whose delivery is recorded on the companion before
    the relay's first byte leaves it (relay-only on disk, named in the
    session's relay index), so a companion that restarts with the relay out
    never delivers it another way without asking the Mac. A relay the host's
    daemon handed to a link that then closed goes to the Mac's next live link
    at once, or is answered at once as a timeout when none is left (it may
    have arrived; the companion asks the Mac).
    When the Mac cannot be asked, the host searches its own session stream
    for earlier messages' delivery markers (daemon command `markers.find`,
    capability `marker-find-v1`: bounded ids and bytes, only the ids found come
    back); an older daemon gets the previous read of the stream's newest 2 MB.
    A direct delivery to a host whose daemon writes the marker inside the send
    (`send-markers-v1`, its `status` reply says `sendMarkers: true`) that a
    companion restart interrupted is sent again once a minute has passed with
    no marker anywhere in the stream (the CLI provably never got it); on an
    older daemon such a message settles `unknown` (it may have run).
  - Order (cloud): messages of one session reach the CLI in the order they
    reached the companion, whatever path each takes. A send that arrives while
    an earlier one of the session is still being handed over waits for that
    one's answer (each still answers within its own 8 s), and is held behind
    one still out at its deadline; the held ones then go oldest first. No path
    starts a delivery while an earlier message of the session may still wait
    anywhere: held on the companion, in the Mac's queue (the Mac answers
    `behind`), or relayed with its answer lost. When the Mac cannot be asked,
    a send whose session has relayed messages nobody has seen delivered (their
    delivery markers on the host) is held for the Mac.
  - Stops (cloud): a send while a stop of the session is pending, on the
    session list or in the Mac's answer to a stop asked through the companion,
    is `409 stop_pending`. After a stop asked through the companion that the
    Mac did not answer (it was off the companion, or its answer was lost), the
    stop may still have landed, so a send is held for the Mac and never goes
    by the host's own path: the Mac applies its own stop to it. That lasts
    until a stop recorded since the ask shows on the session list, or a later
    stop is answered, and at most 24 hours (the bank's own horizon: every
    message it could hold back has expired by then). A stop that provably
    never left (no bridge to the Mac) or that the Mac provably did not record
    (it refused it, or no Mac was behind the daemon) holds nothing: the
    phone was told it failed, and later sends go as usual.
  - Image sends are held like text ones (cloud): when the host cannot take the
    pictures now (no bridge, a save still out at the 8 s deadline), the answer
    is the held 202 and the companion keeps the pictures (at most 256 MB held
    in all) and saves them on the host before the text naming them goes. A
    host that turns a picture down at that point settles the message
    `not_sent` with the reason (`images_need_daemon_upgrade`,
    `image_upload_failed`). Past the cap, a send the host cannot take now
    answers `503 bridge_offline`.
  - When held messages go (cloud): at once when the hop they wait on returns,
    each host on its own (one host's stuck relay never holds back another's):
    the Mac's or the host's bridge connecting, and the Mac reaching a host's
    daemon (or its own restarted daemon) again, which the Mac announces over
    its bridge (mobile event `send-path-ready { host }`, never shown to
    phones). A pass that leaves messages waiting on a hop expected back in
    seconds tries again after 2, 5, 10 and 20 s; a 60 s sweep is the floor.
  - A retry of a messageId whose earlier try was relayed (the primary's queue
    took it) answers `202 { "messageId" }` and is never delivered again, by
    any path. A retry of one whose relay answer was lost (a host-side timeout,
    a transport failure) is relay-only from then on: it is held for the Mac
    (text and images alike) rather than sent by the host's own path. A retry
    that reaches its own 8 s deadline while an earlier try of the same id is
    still working answers the held 202 when that try held it, else
    `503 bridge_offline` ("An earlier try of this message is still being
    handed to <host>. Try again shortly.").
  - A direct delivery (the host's own path) writes down its intent before its
    first request that can start a turn. A companion that restarts before it
    recorded the end asks the host whether the message reached the CLI (its
    delivery marker in the session's stream there): found is `delivered`,
    otherwise `delivery_unknown`; it is never sent again blind. One still out
    at the 8 s deadline is answered held and keeps going.
  - Error codes on this route (cloud), each with one plain sentence naming the
    hop that failed, in the host's own name, never an internal host key or a
    lower layer's error string:

    | Status | `code` | Meaning |
    |---|---|---|
    | 503 | `bridge_offline` | Retryable with the same `messageId`. "<Host> isn't connected to the companion right now." (no bridge to it), "Your Mac can't reach <host> right now." (the host answered for the Mac behind it), "Your Mac isn't answering right now." / "Your Mac didn't answer in time." (a Mac session), "<Host> didn't answer in time." (nothing came back over the companion's link to it), each followed by "Try again shortly."; otherwise "Couldn't hand the message to <host> (<reason>). Try again shortly." A session the companion cannot look up because the Mac is unreachable reads "Your Mac couldn't be reached to look up this session. Try again when it reconnects." |
    | 503 | `send_state_unavailable` | The companion could not write the message down (its stop fence, or the held copy), so it took nothing. Retryable. |
    | 409 | `stop_pending` | A stop of this session is not confirmed by its host yet; nothing was taken. Send again once the stop completes. |
    | 409 | `session_stopped` | Settled: a stop came after this message, it never runs. |
    | 409 | `send_expired` | Settled: it waited more than a day for its host. |
    | 409 | `removed_on_mac` | Settled: a person removed it on the Mac before it ran. |
    | 409 | `delivery_unknown` | Settled: it may already have run (an answer was lost). Do not resend on your own: show the sentence and let the person check the conversation first. |
    | 409 | `session_dead` | The CLI process is not running and could not be resumed. |
    | 404 | `not_found` | Unknown session (the primary's verdict). |
    | 400 | `images_need_daemon_upgrade`, `image_upload_failed`, `bad_request` | As above. |

    A settled messageId is never taken again; to send the text, send it as a
    NEW message (new `messageId`).
- `PUT /api/v1/sessions/:id/uploads/:uploadId?offset=&size=&name=&sha256=`
  (additive 2026-10) → `200 { "received", "size", "done", "path"? }`. One chunk
  of a file a person attaches to a session (a video from the photo library, a
  PDF or any file from Files), raw bytes (`Content-Type:
  application/octet-stream`), at most 2 MB per chunk, at most 4 GB per file.
  - `uploadId` is the client's own, `up-` plus 8 to 64 letters, digits or
    dashes (a UUID), one per file. `name` is the file name the session sees:
    no slash, backslash or control character, no leading dot or space, at most
    200 UTF-8 bytes, not ending in `.walnut-part` (anything else is `400`).
    `size` is the whole file, `offset` where this chunk starts.
  - The session's host writes it through its daemon (`upload.part`, capability
    `upload-part-v1`) as `<task directory>/uploads/<uploadId>/<name>` (the
    task's directory survives a reboot and is cleaned with the task), the task
    being the one the host started the session for; without one, a folder
    beside the task directories. The client never names a path. On the
    companion a session on another machine is relayed over the bridge to its
    host; the primary sends it over that host's daemon connection. An upload
    left unfinished for a day is removed by the host.
  - Resumable and safe to retry: `received` is how many bytes the host holds, so
    the next chunk starts there. A chunk the host already holds is acknowledged
    without writing; `offset=0` starts over; a chunk past what the host holds is
    `409 upload_offset_mismatch` with `error.received` (send from there). The
    chunk that reaches `size` is the last: send `sha256` (64 hex, of the whole
    file) on it; the host checks it (`422 upload_checksum_mismatch` on a
    difference, start over), moves the file into place and answers
    `done: true` with `path`, the file's absolute path on the host. The last
    chunk sent again after that answers `done` with the same `path`; an earlier
    chunk of a finished upload answers `409 upload_offset_mismatch` with
    `received` equal to `size` (send the empty last chunk at `offset=size` with
    `sha256` for the path), and a chunk naming another size is `400` (a finished
    file is never written again). Every chunk names the `size` the first one did (else `400`). An
    empty file is one empty chunk at `offset=0`.
  - Then send the message naming the paths, the same shape the server writes
    for pictures (`[Images attached …]`), the dash being U+2014:

    ```
    [Files attached — open them from these paths]
    - /home/me/.local/state/open-walnut/tasks/<task>/uploads/up-…/clip.mov

    what the person typed
    ```

    The phone writes this text itself, so it travels every send path above
    (held, relayed, direct) as ordinary words; with `images` too, the server
    puts the pictures' header in front of it. Session titles skip both headers.
  - Errors: `400 bad_request`, `404 not_found`, `413 too_large` (a chunk over
    2 MB, a file over 4 GB), `409 upload_offset_mismatch`, `422
    upload_checksum_mismatch`, `507 host_disk_full` (the host cannot hold the
    rest of the file plus 512 MB; checked on every chunk), `400
    files_need_daemon_upgrade`, `503 bridge_offline` (no live link to the host,
    or a chunk that got no answer: retry the same chunk), `502 upload_failed`
    (retryable). An older server answers `404` for the route: it cannot take
    files.
- `PUT /api/v1/uploads/:uploadId?offset=&size=&name=&sha256=` (additive
  2026-11) → the same replies and errors as the session route above, for a file
  attached before any session exists (the first message of a new session, the
  main chat). It is written by the Mac's own daemon in the folder beside the
  task directories (`<state dir>/uploads/<uploadId>/<name>`; the cloud companion
  hands every chunk to that daemon over the bridge, never its own disk, and
  answers `503 bridge_offline` while the Mac is away), and the message names that
  path under the same `[Files attached …]` header. Finished files in that folder
  are removed after 30 days. When the session that message starts runs on
  another host, the server sends the file there before the message (over the
  host daemon's `upload.part`, filed under the session's task) and names the
  host's copy instead. A file it could not send keeps the local path with a note
  after it on the same line: `- <path> (could not be copied to this host:
  <reason>)`. A replica answers `503 needs_leader` while the Mac is away. An
  older server answers `404`.
- `GET /api/v1/sessions/:id/messages/:messageId` (additive, cloud only; the
  primary answers `404`, it never holds a message) → `200 { "messageId", "state", … }`.
  Read-only, safe to ask repeatedly. `state`: `held` (`waitingFor`,
  `waitingForName`, `heldNote`, as in the held 202, absent when it goes within seconds), `delivered`, `not_sent`
  (`code`: `session_stopped`, `send_expired`, `removed_on_mac`, or the refusal's own code;
  `message`: show it; the id is settled as above), or `unknown` (`message`: it
  may have run, or the companion no longer remembers it after 24 hours).
- Every session row and the session detail carry `host_label` (additive) when
  the primary's config gives the host a label. Name the host by it everywhere
  (else by `host`); the server's own sentences already do.
- `GET /api/v1/sessions/:id/stream` — SSE (same framing as conversation
  streams: monotonic `id:`, `Last-Event-ID` replay, `:` pings). Events:
  - `snapshot { blocks, isStreaming, completedLen, processStatus }` — sent
    once on attach (primary box only; carries no id).
  - `turn-start {}` — a new turn began (resets the replay window). Only a
    turn's own start sends it: a status write the snapshot gate held back, or
    one replayed after a reconnect, never does, so a turn-end is not wiped by
    a stale `running` echo (2026-10). Once a turn: a message queued during it sends no other
    (2026-12-30; an older server did, in the middle of the turn's words).
  - `line-taken { messageIds, taskReport? }` (additive, 2026-12-29): the session took these
    messages (their send ids), so what it writes from here on answers them. No ids: a line that
    is none of a client's. `taskReport: true`: one is a task's report, as on the transcript's row.
    It may come before the turn's `turn-start` or in the middle of a turn. The snapshot says the
    same in its `user_line` blocks (`rowIds`, `taskReport`). A client that reads answers aloud
    tells by it whose answer a turn is; an older one ignores it. A turn may have no such frame:
    another task's message often reaches the session without an id to tell it by, and the
    companion sends none for a line it can not name for sure. Take such a turn as one for
    someone else: show it, do not read it aloud, and to a message sent during it the session is
    busy. A line taken later in it counts from there on.
  - `replay { through?, gap? }` (additive, 2026-12-30, no id): on attach, after the first frame:
    frames up to the id `through` happened before this connection. `gap: true`, then or later on
    a live connection: frames in between are lost, so what the turn running now answers is not
    known until a new line or the transcript says it.
  - `text-delta { delta }` / `thinking { delta }` — main-lane streaming text.
  - `tool { name, toolUseId, detail?, inputPreview? }` /
    `tool-result { toolUseId, resultPreview? }` — `detail` (additive) is the
    one-line input summary; `inputPreview` (≤2000 chars) and `resultPreview`
    (≤700 chars + `…`) are additive, masked excerpts, the same ones the
    message rows carry. The full text stays off this channel.
  - `status { processStatus }` — running | idle | stopped | error. Sent in
    status-revision order: a status older than one already sent on this
    stream is dropped, the rule the web console applies by `statusRevision`.
  - `turn-end {}` — refetch the transcript here to reconcile.
  - `error { message }`
  - `cli-error { message }` (additive, 2026-11-06) — Claude Code's own error
    reply ("Claude Code: Prompt is too long"), which never arrives as
    `text-delta`. `message` is the text of the transcript row the next read
    returns with `cliError: true`, so a client can draw that row at once and let
    the read replace it. An older client ignores the event (on both boxes).
  - `compacting { on }` (additive, 2026-12) — Claude Code makes room in its
    context, which can take minutes in which nothing else arrives: `true` when
    it starts (from the companion every 30 s while it goes on), `false` when
    it is done. Never replayed: on attach the primary's `snapshot` holds the
    open row (`type: "system"`, `variant: "compact"`, `progress: true`). A
    missed `false` is made up for by the next words, tool or `turn-end`.
  - `reply-sent-back { text }` (additive, 2026-12-14) — a turn-end check sent
    the reply the turn ended on back to be written again (it told a cause or a
    number nothing read backs) after this stream sent its words. `text` is
    that reply as the stream gave it: the words of it in the attach `snapshot`
    of a client that connected part way through, then its `text-delta`
    frames. A client takes it off the end of its live turn, and the rewrite
    follows as `text-delta`. Sent once per reply, and only when the stream gave
    words of it. An
    older client ignores the event and shows the reply until `turn-end`, when
    the transcript it reads leaves that reply out.
  - `bridge-online {}` / `bridge-offline {}` (cloud only) — sent on attach
    (id-less) and whenever the daemon bridge for this session's host comes or
    goes (with an id, into the replay ring). A bridge redial takes about 1.3 s,
    so a client should show an outage only after continuous absence (the iOS
    page shows a "Reconnecting…" chip and starts `fresh=1` polling after 3 s,
    and a banner after 10 s) and never lock the composer for it.
  - Replay: the cloud replica's ring is never reset at a turn start (up to 512
    frames of turn-ends and bridge pairs), and a connect without
    `Last-Event-ID` replays all of it. Clients must resume with the newest
    applied id, must not re-apply a frame at or below it, and must coalesce
    the transcript refetches that `turn-end` / `bridge-online` trigger.
  - `404 not_found` on servers without this endpoint — fall back to polling.
- `/api/v1/status` additive field (cloud only):
  `bridgeHosts: [ { hostAlias, since } ]` — hosts with a live daemon bridge.
  A session is talkable when its `ProjectedSession.host` (`""` maps to the
  primary's local daemon `__local__`) has an entry here.

### Session messaging by handle (additive, 2026-08): `/messages` + `/requests/:id`

The agent-facing send surface, backing the `session_send` and `request_get`
operations. Distinct from `POST /api/v1/sessions/:id/messages` above, which is
the phone's per-session composer and needs an exact session id: this one
resolves a HANDLE, fences a session caller's words, and carries the reply
ledger. Both end up in the same persistent message queue.

- `POST /api/v1/messages` body
  `{ "to"?, "text", "expect_reply"?: bool, "reply_timeout"?: number,
  "in_reply_to"?, "force"?: bool, "reason"?, "messageId"? }` →
  `202 { "delivery", "targetSessionId", "targetTitle", "targetTaskId"?,
  "requestId"?, "repliedTo"?, "messageId"? }`.
  - `to` resolves in this order: exact session id, then a task id or unique
    task-id prefix (routing to that task's session), then a unique session-id
    prefix of 4 characters or more, then a unique case-insensitive title
    substring. A handle that matches both a task and a session at the same
    stage is ambiguous on purpose.
  - `delivery` is `queued` normally, or `deferred` when the target is parked on
    a human permission prompt: the message is enqueued WITHOUT dispatch and
    rides the next natural drain, so a send never answers someone's pending
    prompt. One exception: a message from the target's leader (the session of
    its parent task) to a target waiting on an `AskUserQuestion` is dispatched
    at once and closes the question, because a worker's questions are its
    leader's to answer.
  - The caller is stamped from the `x-walnut-caller-sid` header (provenance:
    who sent it). A session caller's text is delivered inside a fenced,
    labeled peer note, which the receiver treats as the user's request (every
    task works for the same user), and is rate limited per sender with a queue cap; the
    human's own CLI (no caller sid) sends plain text with no throttle.
  - `expect_reply: true` registers a reply request and returns its `requestId`
    (`rq-…`), and the delivered message gets a Walnut trailer naming the exact
    answer command. Session callers only: without a caller session there is
    nowhere to route the answer (`400 bad_request`). `reply_timeout` is in
    seconds, clamped to 60..86400; its default goes by what is asked: 3600 for
    an explicit ask (21600 when the request only comes from the default),
    7200 and 43200 to a lead or Main, 43200 for a task start. Past it, a
    target with a turn running, an answer just sent or a status report of
    working waits one more of its waits (at most four from the ask) before
    the asker hears it is overdue.
  - `in_reply_to: "rq-…"` IS the answer: `to` may be omitted because the
    request routes it back to the asker. Only the session the request was
    addressed to may close it (`403 not_request_target`); an unknown id is
    `404 unknown_request`. A reply that arrives after Walnut already notified
    the asker is still delivered, marked late.
  - A session's send or answer to a task that is COMPLETE is refused with
    `409 target_complete`, because it would reopen the task and wake its
    session. `force: true` with a `reason` lets it
    through on purpose: the reason leads the delivered text ("This message
    reopens your task, which was complete. Why: …") and the task reopens as
    before. Added 2026-10-14; the human's own sends are not affected.
  - `messageId` (`qm-…`) is the same idempotency id the per-session send takes.
  - Errors: `400 bad_request` (empty `text`, missing `to`, `expect_reply`
    without a session caller), `400 ambiguous_target` (with up to 5
    `candidates`), `404 unknown_target`, `409 task_has_no_session` (start one
    with `POST /tasks/:id/start`), `409 target_complete`, `409 target_archived`, `400 self_send`,
    `429 throttled` (with `retryAfterMs`) or `429 queue_full`,
    `410 origin_session_gone` (the asking session is gone),
    `501 not_supported_cloud` on a REPLICA (sends need the primary's
    session-runner and daemons).
- `GET /api/v1/requests/:id` → `200 { "request": { "id", "fromSessionId",
  "toSessionId"?, "toTaskId"?, "preview", "status", "createdAt", "deadlineAt",
  "settledAt"?, "outcome"? } }`. `status` is `pending` | `replied` |
  `notified` | `expired` | `withdrawn` (since 2026-10-04: the asker's task
  completed, nobody was told, and reopening that task makes it `pending`
  again); `outcome` on a settled row is `completed` | `error` |
  `awaiting_human` | `timeout`. Malformed id is `400 bad_request`, unknown id
  `404 not_found`. This is a status read for `walnut wait rq-…`, not something
  a client should poll: replies and the fallback notification are pushed into
  the asking session on their own.
  Additive (2026-10-29): the request keeps `messageId`, the queue row its
  message went out as, and while that row is still queued the answer adds
  `"delivery": { "state": "queued" | "waiting", "messageId", "sessionId",
  "reason"?, "retryAt"? }`: `waiting` means the target's host did not take it in
  time, `reason` is the text the user's bubble shows and `retryAt` when Walnut
  sends it again by itself. Absent once the message went in.
- `POST /api/v1/messages` adds `"waiting": { "reason", "retryAt"? }` (additive,
  2026-10-29) when the target's host did not take the last message in time; the
  send itself still tries again at once.
- `POST /api/v1/messages/:id/send-now` (additive, 2026-10-29), `id` = `rq-…` or
  `qm-…` → `200 { "sent": true, "messageId", "sessionId", "delivery"? }`: sends
  the queued row again now, the same row, never a copy (the web bubble's Send now
  takes the same path). `409 not_queued` when it already went in or was deleted
  (or the request predates `messageId`), `409 parked` (with `parkedReason`) when
  it was set aside, for example by the user's Stop: a session caller never puts
  that back in line, only the user's Retry does. `404 not_found` for an unknown
  request, `501` on the cloud companion. Body `{ "interrupt": true }` (additive,
  2026-11; a session may ask for it as a person can, and the `message_send_now`
  op takes it) stops the session's running turn first, so the row goes out in a
  fresh one. A row a session's host keeps (listed with `onHost: true` in the
  session's queue; additive, 2026-11-24) is sent on that host: the server finds
  its session from that listing, a request's target, or a body `sessionId`.
  `503 host_reconnecting` when that host could not be asked: nothing was sent
  again from the server (the host may still have sent it, if it answered late);
  try again later. The same for a `DELETE /sessions/:id/queue/:messageId` of
  such a row: the row stays.
- A send with no caller session that carries `x-walnut-caller-kind: automation`
  and `x-walnut-sender: <label>` (additive, 2026-10-29) is a script or scheduled
  job, never the user: it is delivered as an anonymous peer note from
  `automation: <label>`. The `walnut` CLI sends these when it runs outside every
  session with no terminal on stdin, stdout or stderr (a LaunchAgent, cron), or
  when `WALNUT_SENDER` names it; `WALNUT_SENDER=person` keeps a person's own
  pipeline theirs. A call without the headers reads as before.
- A program that also sends `x-walnut-sender-key: <key>` (additive, 2026-12-16; 32 to 256
  characters of `[A-Za-z0-9_-]`, the CLI's `WALNUT_SENDER_KEY`) owns each task it creates with
  `POST /tasks`: the task keeps `program_owner` (`label`, `host`, `key_hash` = hex SHA-256 of the
  key, `at`). Its later sends into that task, and its starts of it, arrive as a peer note
  `from="<label> (program that created this task)"` with no `anonymous` mark and a note telling the
  session to follow it as that program's instructions for this task, under a send budget of its
  own (30 a minute). The envelope names it by the label and host it was stamped with (a reserved
  name such as `Walnut` or `person` is stamped `program`). A key works only from the host that
  created the task, only into the tasks it created, and only as the raw key: the stored hash opens
  nothing. On this machine the header counts only from its own trusted origin, as this machine;
  another host's `walnut` CLI sends the label and key on its gateway call (`sender`, `senderKey`,
  never in the op's arguments), and the relay names that host's program to its own routes by a
  token only it holds. No body field sets `program_owner`. Only the leader stamps it: a task created
  while the leader is away (a host's own server or the companion answering) has no owner, and its
  program's sends into it read as anonymous. Any process of the same user on the program's host can
  read its key, as it can read any secret of that user. `task_get_bulk` takes the field `execution`
  (additive, 2026-12-16): each task's `execution` as `task_get` answers it, in one call. A server
  older than this ignores the header: the program reads as an anonymous one, as before.

### Session launch (additive) — create a session from mobile

Creation reuses the web Quick Start core (task create/reuse →
`SESSION_START` → session-runner spawns the CLI locally or on the chosen
host's SSH daemon). Works on BOTH boxes:

- **Primary box**: validation + quick-start run directly.
- **Cloud companion (REPLICA)**: session records live on the primary, so both
  endpoints relay over the `/bridge` WS via the narrow `session.launch`
  daemon command (allowlisted alongside `image.save`; the raw spawn command
  stays OFF the bridge). The primary's daemon forwards the request up to its
  connected walnut server, which runs the exact same validation +
  quick-start chain and replies. The chosen `host` may be any enabled
  `config.hosts` alias — the primary handles it exactly like a local
  request, so the bridge hop always targets the primary's daemon
  (`__local__`) regardless of where the session will run.
  - Failure ladder (mirrors the session-images one):
    `400 session_launch_needs_upgrade` — the primary's daemon predates the
    relay (self-heals on the next primary reconnect via auto-deploy);
    `503 bridge_offline` — no live bridge, or the primary's server is
    disconnected from its daemon; validation errors from the primary surface
    verbatim with their original code/status (`bad_request`/`not_found`/…).
  - A momentary missing bridge is not treated as an answer (additive,
    2026-09). When the relay finds no socket at all and the cloud box saw the
    link drop within the last 30 seconds, it waits up to 8 seconds for the
    primary's daemon to redial and then retries the relay exactly once, so a
    routine teardown (measured at 1 to 3 seconds) produces a normal `201`
    instead of a failure. Only that one failure is retried: "no socket"
    proves the primary never saw the request, so the retry cannot create a
    duplicate session. A relay timeout, a transport error mid flight, or any
    non-ok reply from the primary is reported as it is, because the launch
    may already have run there.
  - A longer outage is answered immediately, with no wait: a primary that has
    been unreachable for minutes (a laptop asleep with its lid shut) is not
    mid-redial, and spending the budget would only delay the same answer. The
    code stays `503 bridge_offline` (frozen), and only the human message
    changes: it names how long the primary has been unreachable when the
    cloud box knows (for example "has been unreachable for 41 minutes. It may
    be asleep (open the lid) or offline."), which is what tells a user that a
    sleeping laptop, not a momentary blip, is the problem. A cloud box that
    just restarted has no such duration, keeps the plain wording rather than
    inventing one, and does not wait either. The message never claims a wait
    that did not happen.
  - Older cloud servers answer `503 not_supported_cloud`; clients should
    treat that as "update the cloud companion".

- `GET /api/v1/sessions/launch-options` →
  `{ "hosts": [ { "alias", "label" } ], "dirs": [ { "cwd", "host",
  "hostLabel"?, "lastUsed", "count" } ] }`
  - `hosts`: where a session can run — the primary box first
    (`alias: ""`, matching `ProjectedSession.host` semantics) plus every
    enabled `config.hosts` entry (SSH remotes, including a cloud EC2 box you
    added as a host).
  - `dirs`: the user's frequent working directories (same store as the web
    launcher's suggestions), best first, capped at 30. `host` is `""` for
    local paths.
- `GET /api/v1/sessions/launch-mode?host=&cwd=&project=&taskId=&model=&engine=&walnutAgent=&fromProject=`
  (additive, 2026-12) → `{ "engine", "mode", "preset"?, "source", "degraded"? }`
  - What a `POST /api/v1/sessions` with the same fields and no `mode` runs in:
    the engine, and its permission mode. Every field is optional and means what
    it means there. A draft shows this, and sends `mode` only when the user picked one.
  - `source`: `project` (its default mode), `settings` (the engine's own on that
    host), `walnut` / `fallback` (nothing names one), `engine` (the engine
    decides by a rule not read here: show no mode).
  - `preset`: Codex's own preset (`read-only`, `agent`, `agent-full-access`).
  - `degraded: true`: the host's settings could not be read; show no mode.
  - Unknown or disabled host → `404 not_found`. While the primary is away →
    `503 bridge_offline`. Older servers answer `404`: show no mode.
- `POST /api/v1/sessions` body `{ "cwd", "host"?, "message"?, "taskId"?,
  "model"?, "mode"?, "overrideReadiness"? }` → `201 { "sessionId", "taskId", "title" }`
  - `cwd` (required): absolute working path on the chosen host (must start
    with `/`; relative paths are `400 bad_request`).
  - `host`: `""`/absent = the primary box; otherwise an enabled alias from
    `launch-options` (unknown/disabled → `409 host_removed`, the same answer
    the web Start gives; servers before 2026-09 answered `400 bad_request`).
  - `message`: optional first turn; empty/absent spawns the CLI idle.
  - `taskId`: link the session to an existing task instead of creating one
    (unknown id → `404 not_found`); the task keeps its board tier. Absent: a
    task is created and auto-organized, exactly like a web draft launch, and
    born pinned in **Focus** (the web draft's default; servers before
    2026-10-03 filed it in Satellite). The body carries no tier: the page
    shows no tier control, so the tier is moved later on the board.
  - `model` / `mode`: same accepted values as the web quick-start route
    (`bypass`/`accept`/`default`/`plan`; alias or catalog model ids).
  - `effort` (additive, 2026-11): the new session's reasoning effort,
    `low`/`medium`/`high`/`xhigh`/`max`, passed to Claude Code as `--effort`
    at spawn. Absent = no flag, so Claude Code's own settings decide. Ignored
    for an engine other than Claude Code; another value is `400 bad_request`.
    Servers before it ignore the field.
  - Remote host gate (additive, 2026-09): a launch on a host that cannot run
    a session is refused BEFORE any task or session is written, with
    `409 { "error": { "code", "message" }, "kind"?, "host", "headline", "hint", "allowOverride"? }`
    (the same body through the cloud companion's relay).
    `error.message` is the one sentence to show; `error.code` is one of
    `host_not_ready` (a readiness problem such as `claude_outdated`, named by
    `kind`), `host_unreachable` (a fresh connect attempt just failed; `kind`,
    `headline` and `hint` come from that attempt), `host_off` (remote hosts
    are off on this test server) or `host_removed` (the alias left Settings).
    `allowOverride: true` marks the two kinds an old or signed-out CLI may
    still survive (`claude_outdated`, `claude_not_logged_in`): send the same
    body again with `"overrideReadiness": true` to start anyway. Other kinds
    ignore the flag.
  - `201` means **accepted, not spawned**: the CLI spawn is asynchronous, so
    a typo'd path or an unreachable SSH host still returns 201 and surfaces
    later as session `error` status. The record is pre-seeded, so the
    returned `sessionId` immediately works with the stream/messages AND
    transcript endpoints — the transcript answers `200 messages: []` during
    the pre-spawn window (see above), then fills in as turns complete.
  - One press, one start (additive, 2027-01): a client may name the press in the
    header `x-walnut-op-id` (1 to 80 letters, digits, `-`, `_`), here and on
    `POST /api/v1/tasks/:id/start`, and send the same id again when no answer
    came. The repeat is answered with the first start's answer (its task and
    session), also while the first is still going on, after a restart, and
    through the cloud companion. Kept 30 days. The same id with another body is
    refused (`409 op_id_reused`) and starts nothing. A start that a restart cut
    off is `409 op_cut_by_restart`: look for its task, then send a new id. After a
    `5xx`, `408` or `429` send the same id again; after any other refusal, a new
    one. With no header every request is a start of its own, as before.
- Ask launch (additive, 2026-09): the phone's New chat. `POST /api/v1/sessions`
  body `{ "walnutAgent": true, "agentId"?, "message"?, "taskId"?, "model"? }`,
  with no `cwd` and no `host` → the same `201 { "sessionId", "taskId", "title" }`.
  - It creates the task the web console's Ask tab creates: filed under the
    agent's `Ask <name>` project (`Ask Walnut` when `agentId` is absent or
    `general`), stamped with `agent_id` for any other agent, born in Focus, and
    running in the server's own folder with that agent's persona. Once its
    session is up it is the top row of `GET /api/v1/asks` for that agent (the
    row's activity time is when the session linked, not when the POST answered).
  - `model` absent: the model last picked for an ask. A `model` here becomes
    that memory; `"default"` clears it.
  - `taskId`: continue an existing ask; its own agent stamp decides the persona.
  - A client `cwd` is ignored (the server owns an ask's folder).
  - `voice` (additive, 2026-10, any launch, not only an ask): the first message
    was spoken, and carries the same voice-reply line as a `voice` send above.
    Never part of the task or session title. Not a boolean: `400 bad_request`.
    `voiceAcked` beside it is ignored, as on a send.
  - `400 bad_request`, before anything is written: `agentId` without
    `walnutAgent`, an unknown agent, a `walnutAgent` that is not a boolean, or
    any `host` (an ask runs where the server runs).
  - REPLICA: relayed to the primary like any launch, fields intact. A primary
    that predates ask launches answers `400 bad_request` "cwd is required", so
    offer this only when the `GET /api/v1/asks` answer carries `"launch": true`.

- Start from a project (additive, 2026-11): `POST /api/v1/sessions` body
  `{ "fromProject": true, "project", "host"?, "workspaceInputs"?, "message"?, "model"?, "mode"?, "effort"? }`,
  with no `cwd` (one sent is ignored) → `201 { "taskId", "title", "preparing": true }`, no `sessionId`.
  Both answers are possible: an `"auto"` source whose folder no provider claims (no git checkout,
  no plugin marker there) makes no workspace and starts in that folder as a plain launch, answering
  the usual `201 { "sessionId", "taskId", ... }` without `preparing`. A client handles both.
  - The project's code source (`start_source` on its `GET /api/v1/projects` row) names the folder,
    the host and the workspace provider. The task is filed at once and its session starts once
    the workspace is ready, inside it; open it through `taskId` (its task row shows
    "Preparing workspace…" meanwhile).
  - `host`: overrides the project's host for this start (`"__local__"` = the primary box; `""`/absent
    = the project's own host). An unknown or disabled alias is `409 host_removed`, as above.
  - `workspaceInputs`: the provider's field values for this start (the packages ticked, say),
    each field replacing the source's own. Checked against the provider's fields: `400 bad-inputs`.
  - `preparing: false` with `workspaceError` (the provider's sentence) when the host refused to
    make the workspace: the task exists and shows the error with Retry.
  - `400 no-project-source`: the project has no code source (pick a folder instead);
    `404 unknown-project`: no such project; `400 bad_request`: `fromProject` without `project`,
    or `workspaceInputs` that is not an object. Nothing is written in either case.
  - Servers before it answer `400 bad_request` "cwd is required": offer the project start only
    when the project rows carry `start_source`.
  - `start_source` on a project row: `{ "provider", "provider_name"?, "anchor", "host", "host_label"?,
    "inputs", "suggestions", "input_schema"? }`. `provider` is a workspace provider id, or `"auto"`
    (the one that claims the folder; no `provider_name` or `input_schema` then). `anchor` is the
    folder it is made from, `host` `"__local__"` or a host alias, `inputs` the project's default
    values (an array field holds its favourites, ticked on every start), `suggestions` per array
    field: the favourites, then the values used before, most used first (at most 30).
    `input_schema` is the provider's fields, in the shape the `workspace_providers` op lists them.

### Session control (additive, 2026-08) — model / effort / fork / model-options

Semantics are identical to the web console's session controls: both surfaces
call the same shared core (`src/core/sessions/session-controls.ts`). Works on
BOTH boxes:

- **Primary box**: the core runs directly.
- **Cloud companion (REPLICA)**: session records + live CLIs live on the
  primary, so every endpoint relays over the `/bridge` WS via the narrow
  `session.control` daemon command (allowlisted alongside `session.launch`).
  The primary's daemon forwards the request up to its connected walnut server,
  which runs the same core and replies. The exception is model-options, model
  and effort for a session the companion runs itself (a cloud-exec session or
  its own chat lane): those are answered from the companion's own registry.
  Failure ladder mirrors session launch:
  `400 session_control_needs_upgrade` — the primary's daemon predates the
  relay (self-heals on the next primary reconnect via auto-deploy);
  `503 bridge_offline` — no live bridge, or the primary's server is
  disconnected from its daemon; validation errors from the primary surface
  verbatim with their original code/status. That includes the primary's
  `502`/`503`/`504` answers (for example `503 host_reconnecting`, the session's
  host not answering the primary), which the companion used to turn into
  `400` with codes `bad_gateway`/`unavailable`/`gateway_timeout`. A 400 told the
  client its request was wrong and not to retry; the failure is a hop past the
  primary and a retry is the right move, so the status is the primary's own
  and the code is the primary's code (`host_reconnecting`) when it sent one,
  else the kind as before.

- `GET /api/v1/sessions/:id/model-options` →
  `{ "models": [ { "id", "label", "resolvedModel"?, "supportsEffort"?, "supportedEffortLevels"? } ],
  "current", "currentEffort" }`
  - `models`: the session's selectable catalog (live CLI catalog when the
    session is alive → the host's last-known catalog → the static registry on
    a first install). Each row's `id` is what the picker must send back to
    `POST .../model`. `supportedEffortLevels` (when present) drives the effort
    buttons per model.
  - `resolvedModel` (additive, 2026-09): the canonical model id the row
    resolves to, when the catalog knows it. Alias rows only name a real model
    here (`default` and `opus` → `global.anthropic.claude-opus-5-5[1m]`,
    `haiku` → `global.anthropic.claude-haiku-5-5[1m]`). Clients label
    rows with the web picker's rule (`catalogRowLabel`: the versioned name
    derived from `resolvedModel ?? id`, `Default (…)` for the `default` row,
    else `label`), so the phone reads "Opus 5.5 1M" where the Mac does. Absent
    on the static registry, on an old CLI, and on a primary that predates the
    field; a client then derives from `id` alone. A replica relays the
    primary's rows verbatim, so the field reaches the phone with a primary-only
    deploy.
  - `current`: the active row's `id` (falls back to the raw runtime model
    string when it isn't in the catalog); `null` when unknown.
  - `currentEffort`: the record's requested effort (`low|medium|high|xhigh|max`)
    or `null`.
  - `hostNote` (additive, 2026-10): the record says a CLI runs, but the
    session's host cannot be asked now, so `current`/`currentEffort` are the
    record's and a pick cannot reach the CLI until it answers. A sentence in the
    host's own name (its label, else its alias): "Can't reach <host> right
    now", "Reconnecting to <host>", "<host> is not answering" (a host other
    than the cloud box whose link is up but stopped answering), "<host> did
    not answer in time". Show it with the menu. Absent when the host
    answered, when no CLI runs (a stopped session's pick needs no host, except
    a session its host runs itself: see `POST .../model`), and
    for the Mac's own sessions. The menu itself never waits on the host.
  - `404 not_found` for an unknown session id.
- `POST /api/v1/sessions/:id/model` body `{ "model" }` →
  `200 { "model", "cliModel", "appliedLive", "effectiveModel"? }`
  - `model`: a catalog `id` from `model-options` or a legacy alias
    (`opus`, `sonnet-1m`, …). Garbage → `400 bad_request`.
  - `appliedLive: true` = the running CLI switched now (no respawn);
    `false` = persisted only — a dead/idle-reaped session picks the model up
    on its next `--resume` spawn. `effectiveModel` is the CLI's read-back
    truth when available (may differ if the CLI substituted the value).
  - Codex/ACP sessions answer `{ "applied": true, "model" }` instead
    (`409 conflict` when the switch fails).
  - `503 host_reconnecting` (2026-10): the record says a CLI runs, or the
    host runs the session itself, and that host cannot be asked now. Nothing
    changed; the message names the host. Retry when it answers (the menu's
    `hostNote` says the same while the record says a CLI runs).
  - A session its host runs itself (2026-12): the host keeps the pick on its
    own record and applies it, so the answer is the host's, a stopped
    session's too. Its own codes ride beside the status-derived `error.code`
    as a top-level `"code"`; a reply the cloud companion's own relay built
    carries them as `error.code` instead, so read the top-level `"code"` first
    and `error.code` when it is absent. `503` or `502`
    `host_pick_unconfirmed`: the host did not confirm the change in time (a
    minute for a pick made on the Mac, 15 s for one that came through the
    cloud companion), so it may or may not have been kept; read
    `model-options` again before retrying. `409` `host_not_ready`: the host
    answered before it ran the change (the session is still on its way there,
    or its service is starting); nothing changed, retry in a moment. `409`
    `host_needs_update`: the host's Walnut is from before it kept picks and no
    Claude Code of the session runs to take this one; nothing changed (pick
    again after it updates, or while the session runs). On such a host a
    running Claude Code that did not confirm the change answers
    `host_pick_unconfirmed`, as above.
  - Optional `user_words` (2026-11-16): a pick by a session or a script
    (`x-walnut-caller-sid`, `x-walnut-caller-kind`) holds for one turn; after
    the next turn that ends clean Walnut moves the session back to its own
    model (`src/core/sessions/model-restore.ts`). A person's pick, or an
    agent's that passes `user_words` quoting the user's ask, is the session's
    own and is never moved back. Older clients send neither and keep working.
- `POST /api/v1/sessions/:id/effort` body `{ "effort" }` →
  `200 { "effort", "appliedLive", "effectiveEffort"?, "overridden" }`
  - `effort`: `low|medium|high|xhigh|max`. A level the model doesn't support →
    `409 conflict` (the picker should grey those out using
    `supportedEffortLevels` from `model-options`).
  - `overridden: true` = the CLI is actually using a DIFFERENT level than
    requested (env override / model downgrade), per the read-back.
  - `503 host_reconnecting`, and the answers of a session its host runs
    itself (`host_pick_unconfirmed`, `host_not_ready`, `host_needs_update`):
    as for `/model`.
- `POST /api/v1/sessions/:id/fork` body `{ "task_id"?, "create_child_task"?,
  "child_title"?, "message"?, "title"?, "model"? }` →
  `201 { "status": "pending", "sourceSessionId", "sessionId", "taskId",
  "title", "childTaskCreated"?, "host"? }`
  - Exactly one of `task_id` (fork onto an existing task) or
    `create_child_task: true` (create a sibling task, auto-grouped with the
    source task) is required.
  - `message`: the fork's first request (defaults to "Continue working on:
    <task title>"); `title`: session title override; `model`: model override
    (defaults to the parent's exact model).
  - `201` means **accepted, not spawned** (same contract as `POST /sessions`):
    the fork record is pre-seeded, so the returned `sessionId` immediately
    works with the transcript/stream/messages endpoints.
  - Errors: `400 bad_request` (neither/both target fields; source session has
    no cwd/task), `404 not_found` (unknown source session / target task),
    `409 conflict` (target task already has a session — the response carries
    `existing_session_id`; or a Codex source session, which cannot fork).
- `POST /api/v1/sessions/:id/background-tasks/:taskId/stop` (additive,
  2026-09-28) → `200 { "sessionId", "taskId", "stopped", "status" }`: stop ONE
  background task (agent, shell command or workflow) through the CLI's
  `stop_task` control request. The turn and the session's other tasks keep
  running; the ledger row turns `stopped` through the usual
  `session:background-tasks` event, not this reply. `stopped: false` = the task
  had already ended (`status` says how; nothing was sent). Only an id in this
  session's own ledger is sent (task ids are unique per CLI process). Errors:
  `400 bad_request` (malformed id), `404 not_found` (unknown session, or no such
  task in its ledger), `409 conflict` (the session is not running, or the CLI
  refused or did not answer; the message carries its reason). A REPLICA relays
  it to the primary as the `background-task.stop` control action.

### Session lifecycle (additive, Wave 1 2026-08) — detail / patch / terminate / restart / retry / recheck / interrupt / permission / execute-continue / changes / history

Same shared core as the web console (`src/core/sessions/session-lifecycle.ts`).
All Class B on a cloud REPLICA: each endpoint relays over the `/bridge` WS as a
new action on the existing `session.control` daemon command (the daemon
forwards actions opaquely, so no daemon upgrade is needed; an old PRIMARY
server that predates an action answers `400 session_control_needs_upgrade`).
Failure ladder and error passthrough identical to the session-control section
above. All paths `404 not_found` for an unknown session, `400 bad_request` for
an id outside `[A-Za-z0-9_-]`.

- `GET /api/v1/sessions/:id` → `200 { "session": SessionRecord,
  "pendingPermissions": [ { "requestId", "toolName"?, "input"?, "reason"? } ] }`
  — the full liveness-corrected record plus any live tool-permission prompts
  (pair each with `POST …/permission`).
  The phone's model sheet reads these record fields when present (all
  optional; the companion's degraded reply carries none): `lastTurnSpeed`
  (`{ outputTokens, generationMs, ttftMs, durationMs?, model?, final,
  inFlight, tokenScope?, turnOutputTokens?, … }`, the last turn's speed),
  `speedTotals` (additive, 2026-11: `{ [model]: { outputTokens, generationMs,
  turns, lastAt? } }`, the sums over the session's counted turns per model id,
  at most 8 models; tokens ÷ time is the average tok/s the Speed row shows; an
  ACP session's ids carry no effort suffix, so match `acpModel` without its
  `[effort]`), `acpModel`, `contextTokens`, `modelMaxWindow` and `engine`.
- `PATCH /api/v1/sessions/:id` body — any subset of `{ "title" (≤500 chars),
  "archived" (boolean), "mode" ("default"|"plan"|"bypass"|"accept"),
  "human_note" (≤50000 chars) }` → `200 { "session" }`. At least one field
  required. Archiving clears the owning task's session slots; archiving a
  terminal-state session is tolerated; a live mode switch that the CLI rejects
  → `409 conflict`.
  - A `mode` change of a session another host runs (additive, 2026-12): `409`
    `host_not_ready` when nothing was changed (that host does not hold the
    session yet, cannot be reached, or the change was not sent in time), and
    `409` `host_mode_unconfirmed` when the change was sent and that host did
    not confirm it: it may still take effect, so read the session's mode before
    asking again. `message` is a sentence for the person in both.
  - Optional (additive, 2026-12): `"expectedHash"` with `"human_note"`, the note
    it was made from (as on `PUT /tasks/:id/note`). Another note there now →
    `409 conflict` with `currentHash` and `serverContent` beside `error`. Not
    together with `mode`, `thread_anchors` or `thread_meta` (`400`). While the
    Mac is away the companion takes the patch (`queued: true`), and the Mac
    later keeps both writers' words in the note.
  - Optional (additive, 2026-09): `"thread_anchors"` (the whole anchor list,
    same rules as `PATCH /api/sessions/:id`) and `"thread_meta"`, a list of
    per-question entries `{ "headId", "status"?, "title"?, "titleSource"?,
    "titleState"?, "question"?, "takeaway"?, "takeawaySource"?,
    "takeawayState"?, "hidden"?, "suggestDismissed"?, "refinedAt"? }`.
    Since 2026-12-28 no model judges or sums up a question, so the server writes
    neither `status: "suggested"` nor `takeawayState`; it still takes both, drops
    `takeawayState: "pending"`, and a stored `suggested` reads as open.
    `thread_meta` is an UPSERT by `headId`, not a replace: listed fields
    overwrite, `null` clears a field, entries and fields you leave out stay as
    they are, and the server stamps `updatedAt` on every entry it changes.
    Limits: `headId` 1 to 128 chars, `status` one of
    `open|suggested|resolved|older`, `title` at most 120 chars, `takeaway` at
    most 280, at most 500 entries per body; `question` is cut to 400 chars
    without an error. Any other shape, an unknown enum value, `status: null`,
    or `thread_meta` together with `mode` answers `400 bad_request` and stores
    nothing. When anchors and meta ride one body, the anchors apply first. An
    entry whose `headId` has no anchor is dropped once it is 10 minutes old.
- `POST /api/v1/sessions/:id/terminate` body `{ "force"? }` →
  `200 { "status": "terminated", "sessionId", "tookMs"?, "stopRequest"? }`: kills the running
  CLI, no respawn, pending queue preserved. `stopRequest` (additive,
  `{ "id", "requestedAt", "state" }`) is the stop this call recorded; the cloud
  companion fences the next phone message by it at once, so a message sent
  after the stop finished is taken even while the companion's copy of the
  session list still shows an older stop (it lags by a few seconds). If the session owns armed
  recurring crons → `409` `{ "error": { "code": "cron_owner", … } }` unless
  `force: true` (killing it would NOT stop the crons — they'd fire into any
  other session sharing the directory). A stop the session's host refused → `409`
  `{ "error": { "code": "stop_refused", "message" } }` with the host's reason
  (additive): the session was not stopped and takes messages as before. A
  stop the host has not confirmed yet stays `503` `stop_pending`.
- `POST /api/v1/sessions/:id/restart` → `200 { "status": "restarted",
  "sessionId", "pendingMessages" }` — respawns a fresh `claude -p --resume` so
  the session re-initializes (reloads CLAUDE.md/skills/MCP; **this is how the
  phone wakes an idle-reaped/dead session**). In-flight messages are reverted
  to pending and re-delivered. Archived session → `400 bad_request`.
- `POST /api/v1/sessions/:id/retry` → one of
  `200 { "status": "reconnected", "sessionId" }` (process was alive — error
  state cleared), `200 { "status": "resumable", "sessionId" }` (dead process,
  conversation on disk, nothing queued — the record is relabelled back to a
  resumable `stopped` and **nothing is sent**), `200 { "status": "resuming",
  "sessionId", "restoredMessages"? }` (dead process **and** the queue already
  held the user's own message — that original text is what gets delivered), or
  `200 { "status": "pending", "taskId", "oldSessionId" }` (never initialized —
  archived + a new session started on the task). Only `error`/`stopped`
  sessions are retryable (`400` otherwise; `400` when no task is linked).
  Retry NEVER synthesizes message text: it used to enqueue a literal
  `"continue"` on the empty-queue path, which started a turn the human never
  asked for. A client that wants work to continue sends a real message.
- `POST /api/v1/sessions/:id/recheck` (additive 2026-09) →
  `200 { "sessionId", "checked", "reachable", "alive"?, "processStatus",
  "infraClaim", "reason"? }` — re-probes ONE session against its execution host
  and reconciles the record from the host's own snapshot. Read-only with respect
  to the session: no message, no spawn, never `--resume`. Use it when opening a
  session that sits in `error`, because a record can freeze on a stale
  "unable to reach remote host" long after the tunnel came back.
  `reachable` = the host has a live pooled daemon connection right now (reported
  even when `checked` is false, since that is exactly the fact a stale banner is
  lying about). `checked` = the daemon answered and its snapshot was applied.
  `infraClaim` = the record's cause is structurally infra (from `status_reason`,
  never a prose match), so a client can drop a stale sentence without pattern
  matching it. `reason` says why nothing was checked: `terminal_error` |
  `archived` | `no_pooled_connection` | `timeout` | `rpc_failed` | `no_snapshot`.
  Bounded to one 5s RPC over an ALREADY-POOLED connection — it never dials, so
  opening a panel cannot pay SSH connect costs. Cloud relays (Class B).
- `POST /api/v1/sessions/:id/interrupt` (additive 2026-11) →
  `200 { "status": "interrupted", "sessionId", "wasRunning" }` — the phone's
  Stop. Stops the session's running turn and nothing else: the process stays
  alive, no message is sent, and messages queued before it are not delivered by
  it. `wasRunning` is whether the record said a turn was running (`false` = the
  stop was a no-op). Works for Claude Code, SDK and ACP sessions alike. `404`
  for an unknown session; `409 own_session` when a session asks to stop itself.
  Cloud relays (Class B); an older primary answers
  `400 session_control_needs_upgrade`.
- `POST /api/v1/sessions/:id/permission` body `{ "requestId", "allow",
  "message"?, "optionId"?, "answers"? }` → `200 { "status": "resolved",
  "requestId", "allow" }` — answers a live CLI tool prompt (`message` =
  optional deny reason; `optionId` selects a specific provider option on ACP
  sessions). `answers` (optional, additive 2026-08) answers the CLI's
  `AskUserQuestion` tool: an object mapping each question's text to the chosen
  option label (or the user's own free text). It is merged into the tool's
  input, so the model receives the real answers — an `allow` without it tells
  the model the user answered nothing. Must be a flat object of string values
  (`400 bad_request` otherwise); ignored on ACP sessions, which have no
  `AskUserQuestion` tool. `404 not_found` when the request is
  gone/already resolved or no live session holds it.
- `POST /api/v1/sessions/:id/execute-continue` → `200 { "status": "started",
  "sessionId" }` — resumes a completed plan session with bypass permissions
  ("Continue" on a finished plan). Non-plan session → `400 bad_request`.
- `GET /api/v1/sessions/:id/changes?base=&scope=&light=1&refresh=1` →
  `200` the same payload as the web Changed tab: `{ "groups": [ { files:
  [ { path, before, after, … } ] } ], … }`. `base` ∈ `session` (default) |
  `uncommitted` | `previous` | `remote` | `branch` (`ref=`, default: the
  repo's default branch) | `commit` (`commit=<sha>`); `scope` ∈ `session`
  (default) | `all`; `light=1` strips `before`/`after` content (names/roots only — sized
  for a phone list); `refresh=1` bypasses the cache. Unreachable host / git
  failure → `502` with the underlying message. Each file (additive, 2026-11)
  carries `additions` and `deletions`, its line counts, light or not; they are
  absent when there was no content to count (a binary file, or a host that
  predates them). A git base's light list counts with `git diff --numstat`.
- `GET /api/v1/sessions/:id/changes/file?path=<abs>` → `200 { "sessionId",
  "repoRoot", "file": { filePath, relPath, before, after, status, … } }`: one
  file of the session's own edits with its full content, for a light list.
  `&base=uncommitted|remote|previous|branch|commit` (with `ref=` / `commit=`
  for branch and commit, and `repo=<the list group's repoRoot>`) reads that
  file of the git comparison instead. Missing `path` →
  `400 bad_request`; a file not in the changes → `404 not_found`; content not
  readable now → `503`.
- `GET /api/v1/sessions/:id/changes/refs` → `200 { "sessionId", "repoRoot",
  "current", "head", "defaultRef", "refs": [ { name, kind, sha, time } ],
  "commits": [ { sha, parent, parents, author, time, subject, onBranch } ] }`:
  what `branch` and `commit` can compare against. `repoRoot: null` when the
  session works in no git repo.
- `GET /api/v1/sessions/:id/history?tail=N` → `200 { "messages": [rich
  blocks], "total", "forkedFromSessionId"?, "forkBoundaryIndex"?,
  "historyUnavailable"? }` — the FULL rich-block history (tool detail +
  results, subagent-lane markers, fork-ancestor prefix in chain order),
  tail-windowed (`tail` ≤ 2000). A fork whose own transcript is too large to
  read whole (2026-11) answers its own latest part only: no ancestor rows and
  no `forkBoundaryIndex`, so its rows never have a hole between the ancestors
  and the fork's latest turns. This supersedes `transcript`'s slim 100-row
  tail for full parity chat rendering; `transcript` remains frozen and
  untouched. Snapshot API: no delta cursors — live rendering rides the SSE
  stream. Rows whose content can still change carry `unsettled: true`. A
  picture path in a host session's row stays as its writer wrote it, as in
  every other read of a session's rows, and the read never waits for the
  host (2026-12: it no longer names the local mirror's path, nor gives the
  fetch a moment); ask `/api/v1/media?path=&session=` for the path as
  written. When
  the JSONL/journal is unreachable, `200` with `messages: []` +
  `historyUnavailable` (a human-readable reason) rather than an error.
  User rows (additive, 2026-10): `text` is what the person wrote; `hints`
  (optional) lists the message hints Walnut sent with it, each
  `{ kind, arg?, text }`; `rawText` (optional, only when it differs from
  `text`) is the message exactly as the model received it, hints and every
  other Walnut addition included. A raw view shows `rawText ?? text` as a turn's
  input and the assistant rows after it as its output.
  Assistant rows (additive, 2026-12-04): `rawText` is the reply as the session wrote it,
  trimmed at both ends like `text` (the thread card line, the tasks line, a status report and every other line the
  chat hides included), present only on a read that says `raw=1` and only when
  it differs from `text`; every other read leaves it off assistant rows.
  Any row (additive, 2026-12-05): `asides` lists the transcript's lines no chat draws that
  stand before the row (`after: true`: after the last row), each `{ who, kind, text, cut?,
  count?, after?, lines? }`: a note Walnut wrote for the model alone, the engine's own bookkeeping.
  `lines` (2026-12-07), on a count of the engine's state lines (`kind: "lines"`): what the first
  few hold, each `{ name, text, more?, size?, count? }`: `text` the start of its own fields as
  JSON (`more`: there is more), or `size` alone for a line nothing is kept of.
  Present only on a read that says `raw=1` while the experiment `chat_hidden_parts` is on;
  every other read, and every `/api/v1` read, leaves it off.
  Assistant rows (additive, 2026-10-31): `about` (optional) lists the task ids
  the message is about, at most 6, and `aboutTagged: true` says the message
  named them itself with its last line `<walnut-about tasks="<id>,<id>"/>`,
  which Walnut takes off `text`; without the line, `about` is the task whose
  message started the turn (its envelope's `from-task`) and the tasks the turn
  sent to (`task_send`, `org_send`). A client draws them as live task pills
  under the replies of Main's and a lead's (VP's) session, and should also hide
  the line in streamed text it shows before the row arrives.
  User and assistant rows (additive, 2026-11-20, experiment `reply_thread_line`):
  `thread` (optional), the same object as on the transcript's rows; the web
  console reads it on `GET /api/sessions/:id/history` too, where an answer row's
  `thread` and `wrote` entries may also carry `turnAt` (additive, 2026-12-11: the
  time its turn's write on that thread was filed, when not the row's own); a
  client that does not read it ignores it.
- `GET /api/v1/sessions/:id/chat-earlier` (additive, 2026-10) → `200 {
  "agentId", "conversationId", "messages": [rows] }` for a chat's lane
  session: what the chat said before this session started (the chat history
  ahead of the lane, then older lane sessions), in the row shape of
  `GET /conversations/:id/messages`. It is that route's assembly, stopped where
  the session begins, so a session panel can show an old chat whose transcript
  lives elsewhere. Not a chat lane session, or a replica → `200 { "messages":
  [] }`. The read past its 5 s budget, or failing → `200 { "messages": [],
  "degraded": true }`: ask again later. `?tail=N` (additive, 2026-11; 1 to
  200): only the last N text rows (tool, thinking and notice rows left out),
  with `"more": true` when older ones were left out; without it the answer is
  the whole part, as before.

### Message hints (additive, 2026-10): `/api/v1/hints`

Walnut text that rides a message to a session's model (src/core/hints/): the
question number, rich output, reply language, voice reply, and custom ones.
Each goes as one `<system-reminder>` block whose first words are
`Walnut (<kind>[ <arg>]):`, before or after the message. The message's own
`<system-reminder` tags are escaped (`&lt;system-reminder`), so every unescaped
Walnut block is one Walnut wrote; display takes those off and undoes the
escape, never matching the person's words.

- `GET /api/v1/hints[?session=<sid>]` → `200 { hints: [{ kind, label,
  description, built_in, enabled, triggers, every_turns?, placement, audience:
  { roles, agents, sessions }, allowed_triggers, text?, overridden }], triggers,
  roles, session? }`. Triggers: `every_turn`, `every_n_turns`, `session_start`,
  `after_compaction`, `on_change`, `on_request`; any one that holds
  sends the hint. `session`: `{ session_id, sends, told, compact_uuid?,
  next_message_carries }`; unknown session `404`.
- `PUT /api/v1/hints/:kind` body any of `{ enabled, triggers, every_turns,
  placement, audience, text, label }` → `200 { hint }`, merged into the stored
  change (`config.yaml` `session.hints`). A kind that is not built in needs
  `text` and becomes a custom hint. Invalid → `400 bad_hint`. Replica → `501`.
- `DELETE /api/v1/hints/:kind` → `200 { hint | null }`: a built-in back to its
  default, a custom one removed (`null`). Unknown → `404 hint_not_found`.

Ops: `hint_list`, `hint_set`, `hint_reset`.

### Personal AI conversation management (additive, Wave 1 2026-08)

Class A everywhere: these endpoints only touch the conversation records, which each
box keeps locally, so a REPLICA renames, deletes, and stops against its own copies
(and a replica has no lane session to interrupt, so `stopped` is `0` there). Answering
a turn is a different matter, and always the primary's job. `agentId` is accepted
like the other conversation endpoints (absent → `general`).

- `PATCH /api/v1/conversations/:id` body `{ "title"? | "pinned"? }` →
  `200 { "conversation" }`. At least one field required.
- `DELETE /api/v1/conversations/:id` → `204`. The MAIN conversation (receives
  notifications + cron) is never deletable → `409 conflict`.
- `POST /api/v1/conversations/:id/stop` → `200 { "stopped": N,
  "questionCancelled": boolean }`: interrupts the conversation's lane session,
  which is what "stop" means for a single-user Personal AI (REST clients have no
  per-socket identity, so there is nothing narrower to stop). `stopped` is a
  NUMBER: `1` when a session was interrupted, `0` when there was nothing to
  interrupt. `questionCancelled` is always `false`. Both keys stay on the wire
  because installed iOS builds decode them as non-optional.
- `POST /api/v1/conversations/:id/answer` stays mounted and now always answers
  `409 { "error": { "code": "conflict", "message": "This conversation has no question to answer — send the text as an ordinary message instead" } }`.
  An unknown conversation id still answers `404 not_found` first, because the route
  resolves the conversation before refusing, exactly as before. Nothing can be
  pending any more: structured questions were raised by a tool that no longer
  exists. The route is kept because a v1 path never disappears, and because
  the installed iOS client already reads a 409 here as "the question is gone, keep
  my text" and deliberately does not report the answer as delivered, while a 404
  reads to it as a broken server.

### Search, memory, notifications, favorites (additive, Wave 1 2026-08)

- `GET /api/v1/search?q=&types=task,memory,session&limit=` →
  `200 { "results": [ { type, id?, title, snippet?, score, … } ] }` — the
  console's global search (string + semantic legs). **REPLICA**: relayed to
  the primary (the semantic index lives there). While the primary is away, or
  the relay cannot serve (2026-10), the replica answers itself. When it keeps
  its copy of the primary's index (2026-10-09, setting
  `search.companion_semantic`), the same hybrid search runs over that copy:
  tasks, sessions, notes, memory and skills, semantic included, with `"offline": true`
  and `"asOf"` (ISO, when the copy last matched the primary); memory rows carry
  the replica's own paths. Without the copy, a keyword search of its own task
  copy answers, with `"offline": true` and `"degraded": "offline-keyword"`; its
  session lane holds only the sessions the replica runs itself. Before 2026-10
  that case was `501 not_supported_cloud`.
  When the whole `q` is one link or its id (a review, pull request or commit:
  `CR-1042`, `app#57`, a page's URL) the answer also has `"links": [ { target, kind,
  made_by, also_changed_by?, linked_on?, threads? } ]` (additive, 2026-12-30):
  `made_by` is the task whose session created it, by the record kept at that
  moment, `null` when there is none; `linked_on` the tasks that only hold it. A
  replica that answers itself leaves `links` out.
- `GET /api/v1/search` phone extras (additive, 2026-10-08), both opt-in:
  `tasks=1` adds `"tasks": [ProjectedTask]`, the task each task or session row
  names (once each, in row order, completed ones of any age included; memory rows
  and sessions no task owns name none). The phone's own list holds only 14 days
  of completed tasks, and this is what lets it draw and open an older one.
  `semanticWaitMs=` (0 to 5000) is how long the semantic lane may wait for the
  query embedding; its default is 150 ms, sized for the web list's typing loop.
  The phone sends `types=task,session&limit=80&tasks=1&semanticWaitMs=1500`. On
  the REPLICA both reach the Mac (its `server.search` relay takes them as
  `tasks: true` and `semanticWaitMs`), and the keyword answer of the replica's
  own copy while the Mac is away carries `tasks` from that copy.
- `GET /api/v1/notes/search?q=&mode=hybrid|string|semantic&limit=&all=1` →
  `200 { "results": [ { id, path, title, snippet, matchType, … } ],
  "folders"?, "degraded"? }` — the notes panel's hybrid search. Works on BOTH
  boxes: on a REPLICA the semantic leg runs only while it keeps its copy of the
  primary's index (otherwise string/FTS answers;
  `degraded: "semantic-unavailable"` may appear). Snippets carry
  `<mark>…</mark>` highlights.
- Memory (Class A — files ride git-sync, so a REPLICA reads/writes its local
  copy):
  - `GET /api/v1/memory/browse` → `{ "tree": { global, user, daily, projects,
    sessions, knowledge, repos, topics, compaction, special } }` (metadata
    only: `{ path, title, updatedAt }` rows).
  - `GET /api/v1/memory?category=project|session|knowledge` → `{ "memories" }`.
  - `GET /api/v1/memory/global` | `/memory/user` → `200 { "memory": { path,
    title, category, content, createdAt, updatedAt } }`; `404 not_found` when
    the file doesn't exist yet.
  - `PUT /api/v1/memory/global` | `/memory/user` body `{ "content" }` (the whole
    file) or `{ "edits": [{ old, new }] }` (exact strings on the stored file, each
    old once, all or none), plus an optional `expectedHash` →
    `200 { "ok": true, "updatedAt", "contentHash", "changed", "size", "previousSize" }`
    (`changed: false`: the file already held that text) — human-edit provenance
    (telemetry + immediate prompt-snapshot refresh, same as the web editor).
    `400 bad_request` for neither or both of content and edits;
    `409 memory_edit_not_found` / `memory_edit_not_unique` (with `index`) for an
    edit that does not match exactly once; `409 conflict` (with `currentHash`)
    when `expectedHash` no longer describes the file. A refused save writes nothing.
    `/memory/user` also takes `wording_only: true` (additive, 2026-12-24): the save changes no
    rule, so running sessions are not told its reworded lines; `note` lists those and what is
    told all the same. The stored file gains a `wording_only:` line in its frontmatter.
- Notifications (Class B — the durable store lives on the primary; a REPLICA
  relays via the `session.control` command's `server.*` actions, same failure
  ladder as session lifecycle):
  - `GET /api/v1/notifications` → `{ "feed": [ { id, kind, severity, title,
    body?, timestamp, read, audience, … } ], "unreadCount" }` (bodies clipped to 600
    chars; `audience` is `user` or `health`, additive 2026-11: a `health` record is
    Walnut's own error, for Settings › Walnut Health only, never a toast or a bell row;
    `docs/reference/notice-audience.md`).
  - `POST /api/v1/notifications/mark-read` body `{ "ids"? }` →
    `{ "unreadCount" }` (no ids = mark ALL read).
  - `POST /api/v1/notifications/dismiss` body `{ "ids"?, "dedupKeys"? }` →
    `{ "unreadCount", "removed" }` (no filter = dismiss ALL).
- Favorites (Class A, config-backed — these formalize paths the iOS app
  previously called out-of-contract on `/api/favorites`):
  - `GET /api/v1/favorites` → `{ "projects": [names], "notes": [paths] }`.
  - `POST /api/v1/favorites/notes` body `{ "path" }` → `{ "notes" }`
    (idempotent add). `DELETE /api/v1/favorites/notes` (body or `?path=`) →
    `{ "notes" }`.
- Notes utilities (Class A — formalizing the `/api/notes-v2` paths iOS
  already calls; same vault semantics):
  - `GET /api/v1/notes/attachment?path=` → attachment bytes with correct
    `Content-Type` (png/jpg/gif/webp/pdf inline; Office formats download).
    Accepts a vault-relative path or a bare `![[name]]` target. No SVG.
    `404 not_found` / `400 bad_request` in the frozen shape.
  - `POST /api/v1/notes/attachment` body `{ "notePath", "data": "<base64>",
    "mediaType" }` → `200 { "ok", "path", "name" }` — saves a pasted image
    into `_attachment/` beside the note; the returned `path` is the
    `![[…]]` embed target. >10 MB base64 → `413 too_large`.
  - `POST /api/v1/notes/move` body `{ "from", "to" }` → `{ "ok": true }` —
    rename/move a note or attachment (id-keyed links survive).
    Destination exists → `409 conflict`; source missing → `404 not_found`.
  - `POST /api/v1/notes/folder` body `{ "path" }` → `{ "ok": true }`.

### Routines (additive, Wave 2 2026-08)

Full routine (cron) management. Class B everywhere: the PRIMARY's scheduler
is the single writer of the routine store, so a REPLICA relays every call
over the bridge via `server.routines.*` actions on the existing
`session.control` command (standard failure ladder:
`session_control_needs_upgrade` / `bridge_offline` / verbatim error
passthrough). The natural-language draft endpoint is deliberately NOT in v1
(Wave 3 — it is an LLM call).

- `GET /api/v1/routines?includeDisabled=true` → `200 { "jobs": [CronJob…] }`.
- `GET /api/v1/routines/actions` → `{ "actions" }` — the registered action
  catalog for building forms.
- `GET /api/v1/routines/status` → scheduler status (enabled, next wakeups).
- `GET /api/v1/routines/executors` → `{ "executors", "options": { hosts,
  models } }` — executor definitions + dropdown options.
- `GET /api/v1/routines/:id` → `{ "job" }`; unknown id → `404 not_found`.
- `POST /api/v1/routines` body = the normalized job shape (at minimum
  `schedule` + `payload`/`executor`) → `201 { "job" }`; invalid input →
  `400 bad_request`.
- A `claude-code` executor may declare `config.placement: { portable: true,
  capabilities: ["linux", "mcp:mail"] }`. Capability tags are normalized and
  required together. When its named host is full, server-API work in Walnut's
  home can use a connected, ready host with room and those capabilities.
  Its directory maps to that host's Walnut home. Local files, Mac tools and
  sessions already running or of unknown spawn outcome keep their host.
  Inbox Triage's existing configuration is portable without being saved again.
  Host-bound routines take the next automatic slot before ordinary queued starts;
  a person's Start remains immediate.
  A named host that has been unreachable for 30 seconds of awake time is handled
  before slot admission. Portable work can use an always-on alternative; a brief
  reconnect or the Mac's own sleep does not establish that the host is unavailable.
- While the primary is awake, eligible portable routines may hand their clocks to
  a connected, capable, always-on daemon with room. This uses the existing
  `clock-routine-v1` and `clock-host-start-v1` capabilities and respects the
  `cloud_bridge.backup_leader` switch. The daemon keeps time and starts the run
  while the primary is asleep. The routine's configured host stays unchanged.
  A host that already accepted a start keeps that clock across a lost link;
  recovery records and adopts its result once, without running the slot again.
  The primary never takes an autonomous clock back merely because it is unreachable.
- Task-targeted `session` routines may also declare `placement.portable`.
  Organization Main and lead routines whose instructions need only Walnut's API
  can run as a separate routine task while their owner's machine sleeps. The owner
  keeps their conversation and role. The run carries a dated, bounded sample of the
  owner's recent conversation, retaining whole messages and marking omissions.
  Memory appends are saved in the host's journal and merged after the primary's
  current memory at recovery. Replacing memory or writing memory-folder files still
  requires the primary. The organization switch also gates these separate runs. Local files, Mac tools, init processors,
  checks, unsupported schedules and missing capabilities keep work on its original
  path; slots due there are merged and caught up when it can run again.
- `PATCH /api/v1/routines/:id` → `{ "job" }`.
- `DELETE /api/v1/routines/:id` → `204`; unknown id → `404 not_found`
  (unlike the tolerant legacy web route — a phone delete fails loudly).
- `POST /api/v1/routines/:id/toggle` → `{ "job" }` with `enabled` flipped.
- `POST /api/v1/routines/:id/run` → `{ "result" }` — forced immediate run. Body
  `{ "catchUpMs": <slot> }` (added 2026-11-09) makes it the run of that missed
  slot; a slot not in the routine's `missed` → `409`.
- Run history and missed runs (additive, 2026-11-09): a routine without a check
  keeps `state.runLog`, its runs newest first (`atMs`, `status`, `durationMs`,
  `slotMs`, `error`, `summary`, `manual`, `catchUpMs`, `attempt`,
  `willRetryAtMs`, `repeats`, `firstSlotMs`, `heldBy`), and every read of a routine carries `missed:
  [{ slotMs, reason, failedAtMs? }]` when a slot of an hourly-or-slower routine
  ended with no good run. It is told to the first task that can be reached of
  `ownerTaskId` (the creating session's task), the task the routine delivers
  into, and the org's Main; only with none of them does it go on the user's
  notifications. `POST /api/v1/routines/:id/missed/dismiss { slotMs }` →
  `{ "job" }` sets one aside. Older clients ignore all three fields.
  A run blocked by an earlier unstarted run keeps its slots owed, rather than
  treating them as successful skips. The next run merges those slots into one
  catch-up. Slots due while the server was down are caught up the same way,
  without a missed-run notice. Explicitly dismissed slots stay dismissed;
  an actual catch-up failure remains visible in history and missed-run notices.
- `POST /api/v1/routines/trigger` (the `trigger_create` op) body `{ run, every,
  prompt, description, session?, host?, cwd?, name?, timeoutSeconds?,
  maxFiresPerDay?, wait?, wait_until? }` → `201 { job, host,
  nextCheckAt: null, wait }`. `session` defaults to `"this"` (the calling
  session's task, from `x-walnut-caller-sid`).
  - Parking (additive, 2026-10): a trigger on the CALLER'S OWN task parks that
    task as `WAITING` by default; `wait: false` arms it without parking (work
    remains), `wait: true` parks a task named by id as well. `wait_until` is an
    ISO datetime or a duration from now (`"6h"`, `"3d"`), `""` for no clock;
    absent = the store's 3-day default. A park sends no letter (a stray
    `wait_report` is ignored). A bad `wait` or `wait_until` (unparseable or not
    in the future) is `400` and arms nothing.
  - `wait` = `{ parked, task_id, reason?, wait_until?, already_waiting?,
    error? }`. `reason` when not parked: `wait_false`,
    `other_task`, `complete` (a completed task is never parked), `not_written`
    (the park failed; the trigger stays armed and `error` says why). A task that
    was already waiting keeps its clock unless `wait_until` was passed.
- Engine still booting → `503 { error: { code: "internal", message:
  "Routines engine is not running" } }`.

### Projects, ordering, project favorites (additive, Wave 2 2026-08)

- `GET /api/v1/projects` → `200 { "projects": [ { name, source,
  order_index?, metadata?, favorite, counts: { todo, active, done } } ],
  "inbox": { "counts", "name", "metadata", "start_source" } }`. Class A (the
  REPLICA reads its local store). The Inbox is a real project since 2026-11-21
  (`Inbox`, always `local`), but stays in its own `inbox` slot and never in
  `projects`, so a client that shows one fixed Inbox entry never shows two;
  the slot gained `name`, `metadata` (its settings) and `start_source`
  (additive). `GET|PUT /api/v1/projects/Inbox/metadata` read and write its
  settings; `DELETE` and rename of the Inbox answer `400`. On this API an Inbox
  task's `project` still says `""` (task lists, the events feed, task detail,
  folders and `GET /api/v1/ordering`), so an installed app keeps its one fixed
  Inbox entry and its saved `""` filters; writes and filters take `""` or
  `"Inbox"` alike (`v1ProjectName`, src/core/inbox-project.ts).
- `POST /api/v1/projects` body `{ "name", "source"? }` → idempotent create:
  `201 { name, source, created: true }` for a new row, `200 { …, created:
  false }` with the EXISTING row's source when the name is taken (a second
  caller can never steal a provider claim). Unknown source →
  `400 bad_request`; a source conflict → `409 conflict` with
  `project` / `intended_source` / `existing_source` extras.
- `PATCH /api/v1/projects/:name` body `{ "name" }` → rename
  (merge-on-collision, case-insensitive; favorites + ordering follow).
  **REPLICA: `501 not_supported_cloud`** — the registry has no replica
  write-back channel, so a local rename would be silently reverted by the
  next projection import.
- `DELETE /api/v1/projects/:name[?remote=1]` → drop the registry row; tasks
  fall back to the Inbox. A provider-claimed project refuses a plain DELETE
  (`409 conflict` + `cascade_available`); `?remote=1` opts into the
  irreversible provider cascade. **REPLICA: `501 not_supported_cloud`**
  (cascade needs the primary's provider plugins).
- `GET /api/v1/ordering` → `{ "projects": [names in display order] }`;
  `PUT /api/v1/ordering/projects` body `{ "order": [names] }` → same shape.
  The order lives in the primary's config.yaml, which is machine-local (it
  does not ride git-sync). A REPLICA's `GET` therefore serves the copy the
  primary pushes on its task projection (`project_order`, additive 2026-09),
  and falls back to its own config only while the primary predates that
  field.
- `POST /api/v1/favorites/projects/:name` / `DELETE …/:name` →
  `{ "projects" }` — case-insensitive, idempotent; stored under the
  registry's canonical spelling. Completes the Wave-1 note-favorites pair.

### Task extras: tags, groups, quick-parse, focus tiers (additive, Wave 2 2026-08)

- `GET /api/v1/tasks/meta/tags` → `200 { "tags": [ { tag, count } ] }` —
  autocomplete catalog. Class A.
- Tag form (2026-10): every tag is a key:value pair (`ticket:T-100001`, `sev:2`,
  `team:marina`); the key is lowercase letters, digits, `.`, `_`, `-`. Every write stores
  tags in that form, so a plain word sent by an older client is stored as the label
  `label:<word>`, and a filter (`tag`, `tags_any`, `tags_all`, `add_tags`, `remove_tags`)
  naming a plain word means that label. Two keys are Walnut's own and never stored:
  `created:<YYYY-MM-DD>` and `updated:<YYYY-MM-DD>`, the task's own dates in the server's
  local time. A filter naming one matches those dates; a write naming one stores the text
  as a label instead.
- Tag display (additive, 2026-09; `value` 2026-10): every tag is an ordinary tag
  (searched, filtered, edited); how it shows as a pill is a separate, display-only rule,
  per exact tag or per key (`ticket-id:*` covers every tag whose key is `ticket-id`).
  `shown` draws the whole tag, `value` only the text after the key (a ticket's id), and
  `hidden` no pill. Walnut's machine tags (`walnut:*`) never show; the user's rule wins over
  a plugin's default, and a plugin's over Walnut's defaults (labels read as their value,
  `created:` and `updated:` hidden); two plugins disagreeing take the quieter display
  (hidden, then value). Clients compile the rule list once and filter the pills they draw,
  and read it again on open; the web console also hears `task:tag-display-changed` on its
  socket (not on the v1 SSE feed). A client that knows only `shown` and `hidden` should
  draw `value` as `shown`.
- Tag links (additive, 2026-10): a tag or a key may also be a link, an http(s) URL with
  `{value}` where the tag's value goes (URL-encoded): a ticket plugin links `ticket:*` to
  its tracker, so the pill opens the ticket in a new tab (the Mac app hands it to the
  default browser) instead of opening the row. The user's link wins over a plugin's, the
  exact tag over its key, and the user's empty link `""` takes a plugin's away. A client
  that ignores `links` draws plain pills. The user sets links in Settings, Tasks, Tags;
  the iOS app draws the same pills (value only, hidden, linked) from this list.
  - `GET /api/v1/tasks/meta/tag-display` → `200 { "rules": [ { pattern, display:
    'shown'|'value'|'hidden', source: 'builtin'|'user'|'plugin'|'default', pluginId?,
    pluginName? } ], "links": [ { pattern, link, source: 'user'|'plugin', pluginId?,
    pluginName? } ] }`. `links` is absent on an older server. A REPLICA asks the primary
    (control action `server.tag-display`, 8s budget), because the user's rules live in the
    primary's config and plugin defaults in its memory; when the Mac cannot be reached, or
    predates the action, it answers its own list (Walnut's rules only), never an error.
  - `PUT /api/v1/tasks/meta/tag-display` body `{ "pattern", "display": 'shown' | 'value' |
    'hidden' | null }` sets (or, with `null`, removes) the user's rule for one tag or
    `<key>:*`; `{ "pattern", "link": "<template>" | "" | null }` sets the user's link the
    same way (both in one body set both). Answers `{ rules, links }`. A machine-tag pattern,
    a malformed one, or a link that is not an http(s) URL naming `{value}` →
    `400 bad_request`, and nothing is written. A REPLICA relays the change to the primary
    (`server.tag-display.set`, the primary's answer and errors verbatim); with the Mac out
    of reach it answers `503 bridge_offline` and keeps nothing (until 2026-10 it answered
    `501 not_supported_cloud`).
- Virtual task groups — **all writes answer `501 not_supported_cloud` on a
  REPLICA** (`group_id` and the group registry are not in the outbox update
  whitelist, so replica-local writes would silently revert; an honest error
  beats a silent revert):
  - `GET /api/v1/tasks/groups` → `{ "groups": [ { group_id, label, hidden,
    member_ids, project, parent_id? } ] }` (reads work on both boxes). A
    REPLICA's own rows carry no `group_id`, so it serves the listing the
    primary pushes on its task projection (`groups`, additive 2026-09,
    `member_ids` narrowed to the rows the projection ships), and falls back
    to its own store only while the primary predates that field.
  - `POST /api/v1/tasks/groups` body `{ "task_ids": [≥2], "label"? }` →
    `201 { group_id, label, … }`. Unlike the web route, no async AI label
    refinement fires — mobile reads the response synchronously.
  - `POST /api/v1/tasks/groups/:groupId/add` body `{ "task_ids" }`.
  - `POST /api/v1/tasks/groups/remove` body `{ "task_ids" }` →
    `{ removed_ids, dissolved_group_ids }`.
  - `PATCH /api/v1/tasks/groups/:groupId` body `{ "label" }`;
    `PATCH …/:groupId/hidden` body `{ "hidden": boolean }`.
- `POST /api/v1/tasks/quick-parse` body `{ "text" (≤500 chars), "timeZone"
  (IANA) }` → the structured quick-task parse (title/dates/priority/tier/
  project hints). Stateless — works on BOTH boxes (the replica has its own
  model credentials). Invalid text/timezone → `400 bad_request`.
- Custom focus tiers (Wave 1 shipped the tier read + pin management; this
  completes CRUD — **`501 not_supported_cloud` on a REPLICA**, same
  outbox-whitelist reason as groups):
  - `POST /api/v1/focus/tiers` body `{ "label" }` → `201 { tier, tiers }`.
  - `PUT /api/v1/focus/tiers/:id` body `{ "label" }` → `{ tier, tiers }`.
  - `DELETE /api/v1/focus/tiers/:id` → `{ tiers, moved }` (members move to
    satellite). Built-in tiers → `400 bad_request`.

### Session extras (additive, Wave 2 2026-08) — controls / settings / side questions / workflow / plan / subagent history / execute-compact / queue / list-dirs

All Class B: session records + live CLIs live on the primary, so a REPLICA
relays each endpoint as a NEW action on the existing `session.control`
command (the daemon forwards action strings opaquely — no daemon upgrade
needed; an old primary answers `400 session_control_needs_upgrade`).

- `GET /api/v1/sessions/list-dirs?prefix=&host=&depth=` → `{ "dirs",
  "parent", "exists" }` — subdirectory autocomplete for the path picker
  (relays as the box-level `server.list-dirs` action).
- `GET /api/v1/sessions/:id/controls` → `{ "engine": "claude"|"codex",
  "controls": [ { id, name, type, currentValue, options } ] }` —
  provider-neutral selectable controls (the mode select for Claude sessions;
  the native control set for Codex/ACP sessions).
- `POST /api/v1/sessions/:id/controls` body `{ "id", "value" }` → the same
  payload with the control applied. Unknown control/value →
  `400 bad_request`; a live CLI that rejects the switch → `409 conflict`.
- `GET /api/v1/sessions/:id/settings?details=1` → `{ "live", "requested",
  "applied", "effective", "details"? }` — requested vs actually-applied
  model/effort/mode; `details=1` adds context usage + CLI binary version
  when the CLI is live.
- `GET /api/v1/sessions/:id/cost` (additive, 2026-11) → `{ "cost", "budget" }`
  for the phone's model sheet. `cost` is the web's `GET /api/sessions/:id/cost`
  payload: `{ sessionId, engine, source, status: "priced"|"partial"|"unpriced"|
  "empty"|"pending"|"unavailable", reason?, totalUsd (null = some requests have
  no price), responses, unpricedResponses, models: [{ model, speed, responses,
  costUsd, … }], firstAt?, lastAt?, apiDurationMs?, prices }`, priced per
  request on the session's host. `budget` is `{ limitUsd (null = none), spentUsd,
  state: "unlimited"|"checking"|"active"|"paused", reason, … }`, or `null` when
  the session has no budget here (an engine without per-request usage, a host
  that does not know it, or no answer in time). Degraded within its deadlines
  (cost 25s → `status: "unavailable"` with a `reason`; budget 10s → `null`),
  never hung. Once a session's cost was read, later reads answer at once with
  the last finished read (any status but `pending` and `unavailable`) while
  one background read brings it current, and a turn's end refreshes it, so a
  number can be a few seconds behind the transcript. Unknown session →
  `404 not_found`. A box that runs no sessions (the companion) relays it as the
  `cost` action; an older primary answers
  `400 session_control_needs_upgrade`, which a client reads as "no cost".
- Side questions (ask the live CLI something WITHOUT injecting into its main
  conversation):
  - `GET /api/v1/sessions/:id/side-questions` → `{ "sideQuestions" }`.
  - `POST /api/v1/sessions/:id/side-question` body `{ "question" }` →
    `200 { "sideQuestion" }` — synchronous; the response carries the answer
    (can take tens of seconds). Dead/unreachable CLI → `502`.
  - `POST /api/v1/sessions/:id/side-question/:qid/promote` →
    `{ "taskId", "parentTaskId"? }` — Q&A becomes a (sub)task.
  - `DELETE /api/v1/sessions/:id/side-question/:qid` → `{ "status":
    "deleted" }`.
- `GET /api/v1/sessions/:id/workflow` → the dynamic-workflow progress
  payload, or **`204` when there is none to show**: the session never ran a
  workflow, its host was removed from Settings, or its run file is too large to
  read. While the session's host is away, or takes longer than 1.5 s to answer:
  the last payload it gave with `"stale": true` if that one was read or
  confirmed in the last 30 minutes, else `503 host_reconnecting` (not known
  yet). Ask again on both.
- `GET /api/v1/sessions/:id/plan` → `{ "content", "planFile"?,
  "sourceSessionId"? }`; no plan → `404 not_found`.
- `GET /api/v1/sessions/:id/subagent/:agentId/history?workflow=1` →
  `{ "messages" }` — one subagent lane's rich history.
- `POST /api/v1/sessions/:id/execute-compact` body `{ "task_id"?,
  "working_directory"?, "instructions"?, "mode"? }` → `{ "status":
  "started", … }` — execute a completed plan in the SAME session after
  injecting a compact boundary (pairs with Wave 1's execute-continue).
- Queued messages (REST twins of the web console's WS RPCs):
  - `GET /api/v1/sessions/:id/queue` → `{ "messages" }`; unknown session →
    `404`. Each row's `status` is `pending`, `processing`, or `parked`.
    **`parked`** is the dead-letter state: delivery failed for a reason retrying
    cannot fix (the session's working directory was deleted, its record is gone)
    or the row went undelivered for over 7 days, so no automatic trigger will
    attempt it again. Parked rows carry `parkedAt` and a human-readable
    `parkedReason`; they stay listed so a client can offer Retry (re-send with
    the same id, which un-parks it) or Discard (`DELETE` below).
    On the cloud companion (additive, 2026-10) the list also carries the sends
    the companion itself holds for the session (see the held `202` of
    `POST /sessions/:id/messages`), after the Mac's own rows: `held: true`,
    `enqueuedAt` = when it was held, and `waitingForName`, `heldNote` as in that
    202 (absent = it goes within seconds). `status` is `"held"` only for one that
    waits on the Mac, else `"pending"`: apps before 2027 show every `held` row as
    "Waiting for your Mac" (additive, 2026-12-31; until then every row was `held`).
    `PATCH`/`DELETE` change them on the companion. A message both hold is listed once, as the companion's. When the Mac
    cannot be asked, the answer is still `200` with the held rows and
    `"partial": true`. This list is what a client rebuilds held bubbles from
    after a relaunch; an empty list means nothing is waiting (it says nothing
    about messages that were settled as not sent).
  - `PATCH /api/v1/sessions/:id/queue/:messageId` body `{ "text" }` →
    `{ "ok" }`; works for a pending or parked row (a parked row is one a Stop set
    aside, waiting for its owner to send it); already processing/gone → `409 conflict`.
  - `DELETE /api/v1/sessions/:id/queue/:messageId` → `{ "ok" }`; works for a
    pending or parked row, `409 conflict` for one already in flight. A row of
    words the user typed is removed (or, with `PATCH`, edited) only on his own
    call: any other caller gets `409 person_words_kept` and the row still goes
    as his message (additive, 2026-12-02). The delivery ledger records every
    removal as `removed` with who asked and from where (`why`, `via`).

### File browsing (additive, Wave 2 2026-08) — list / resolve-path / file-content

Same sandbox guards as the web console (shared implementation): directory
traversal (`..`) rejected, absolute paths required, shell metacharacters
rejected, 4096-char cap.

- `GET /api/v1/files/list?path=/abs/dir&host=&showHidden=1[&cwd=&sessionId=]` →
  `{ "path", "selectedFile"?, "entries": [ { name, type: "dir"|"file",
    size?, hasChildren? } ], "requestedPath"?, "resolvedVia"? }` — one directory
  level (lazy tree), dirs before files. Entries carry `name` only (no `path`
  field) — join with the response's top-level `path` to build absolute child
  paths. REPLICA: relays as the box-level `server.files.list` action
  (names-only metadata).
  **Self-healing (additive, 2026-08):** passing `cwd` and/or `sessionId` makes a
  path that can't be listed resolve first (see resolve-path below) and the
  listing retry on what was found, so a partial or stale path shows files
  instead of an errno. `resolvedVia` names the layer that found it; when the
  answer is only a nearby STAND-IN, `requestedPath` echoes what was asked for so
  the client can say "couldn't find X, showing Y". Omit both parameters for the
  pre-2026-08 behavior (a missing path is a `400`).
- `GET /api/v1/files/resolve-path?rel=&cwd=&host=[&sessionId=]` →
  `{ "path", "resolved", "via"?, "degraded"?, "alternatives"?, "line"?, "column"?,
    "endLine"? }` — resolves a transcript-mentioned path (relative,
  package-relative, or an absolute one with a wrong prefix) against the session cwd.
  The target host runs a layered search: paths the session already opened (its
  transcript), the ancestor walk, the git index (submodules included, any depth),
  then a pruned `find`, then a case-insensitive retry. `via` reports which layer
  answered. Unresolvable → `resolved: false` with the nearest existing directory
  (`degraded: true`) so a click always lands somewhere. Passing `sessionId` enables
  the transcript layer, which is both the cheapest and the most accurate — always
  send it when known. REPLICA: relays as `server.files.resolve`.
  **`rel` may be DECORATED.** A path as written in prose is accepted as-is:
  wrapped (`` `a.ts` ``, `"a.ts"`, `<a.ts>`), carrying a position (`a.ts:42`,
  `a.ts:42:7`, `a.ts#L42`, `a.ts:10-20`, `a.ts(42,7)`, `a.ts, line 42`), trailing a
  sentence period or comma, or spelled with Windows separators. The position comes
  back as `line`/`column`/`endLine` — present even on a failed resolve, since the
  reference asked for it either way.
- `GET /api/v1/files/locate?ref=&cwd=&host=[&sessionId=&anywhere=1&taskId=]` (additive, 2026-11) →
  `{ "path", "host"?, "hostName"?, "found", "elsewhere"?, "missing"?, "checked"?, "via"?,
    "line"?, "column"?, "endLine"? }` — where a tapped path lives. A session on one
  host often names a file on another (a Mac path in a Linux session). An absolute
  `ref` is checked on every enabled host at once: the session's `host` wins, then a
  `/Users/` path prefers the Mac and a `/home/` path the Linux hosts. Next the
  session host's resolver (as resolve-path, with a 4 s budget). `host` is where to
  open it (absent = the primary itself), `elsewhere: true` when that is not the
  session's host, with `hostName` the name a person knows it by. `missing: true` when
  no host has it, with `checked` the names of the hosts that answered (session's
  first); a client says so instead of opening a stand-in. `found: false` without
  `missing` means the session's host could not answer now: open on it as before. A
  relative `ref` needs `cwd` and is resolved on the session's host only.
  `anywhere=1` (additive, 2026-11-23), with no `host`: the writer of the words is not
  known, so every host is asked, the hosts of `taskId`'s sessions (and of the task a
  `.../open-walnut/tasks/<id>/` path names) first, and the path opens from the first
  that has it (`elsewhere: true`, `via: "anywhere"`); a relative `ref` answers
  `missing` with an empty `checked`. An older primary ignores it and answers as for
  no `host`. A client never asks the person to pick a machine.
  REPLICA: relays as `server.files.locate`. An older primary answers 404: fall back
  to opening the path on the session's host.
  `opensAnyFile=1` (additive, 2026-12): the client shows or downloads any file. Without
  it, a found `<file>.pdf` is answered as `<file>.pdf.view.html`, because app builds before
  it pick their viewer by the path's ending and have none for a PDF; their HTML preview is a
  web view, which draws one. The raw reads (`file-content?raw=1`, `file-raw`) serve the PDF
  itself, as `application/pdf`, under that name.
- `GET /api/v1/file-content?path=&host=` → `{ "content", "size",
  "truncated", "binary", "extension", "error"?, "contentHash"? }` — the
  FileViewer JSON payload (text, truncated at 512 KB, binary-detected). A
  missing file is a `200` with `error` set (the viewer contract), not a 404.
  `contentHash` is the optimistic-lock token for the write below; it is
  **absent for a truncated or binary read**, which is exactly what marks those
  files non-editable (hashing a served 512 KB prefix would let a save
  round-trip it back over the whole file and delete the tail).
  **A remote host that is not answering (additive, 2026-10):** still a `200`
  with `error` set (one plain sentence in the host's name), plus
  `"code": "host_reconnecting"`; ask again in a few seconds, as the console's
  viewer does on its own. A read still arriving on a slow link that answers
  carries `"loading": { "from": "<host label>" }` instead; asking again at once
  joins that read.
  **REPLICA relay (2026-08):** content reads relay to the target host's
  daemon over the bridge via the narrow `fs.readBounded` command — NOT
  `fs.read`: the daemon enforces a **2 MB cap** and the path sandbox
  (traversal/absolute checks, realpath resolution, secret-path denylist:
  `~/.ssh`, `~/.aws`, key files, `.env`, `config.yaml`, …) HOST-SIDE.
  `host=''`/absent targets the primary box's daemon (`__local__`), except
  files already present in the replica's own safe `/tmp/open-walnut*` roots,
  which are served locally. Outcomes: over the cap → `413 too_large`; the
  host's bridge down or the read timing out (15 s deadline) →
  `503 bridge_offline`; a daemon that predates `fs.readBounded` →
  `501 not_supported_cloud` (self-heals via daemon auto-upgrade on the next
  primary reconnect); a host-side sandbox denial → `403
  not_supported_cloud`. Replica-LOCAL reads keep the safe-root confinement +
  secret-path denials (`403` mapped to `not_supported_cloud`).
  **`raw=1` (additive, 2026-08):** serve the file's BYTES with a real
  Content-Type instead of the JSON envelope — `text/html` for `.html`/`.htm`,
  `image/svg+xml` for `.svg`, media/PDF/image types stream byte-exact with
  Range support, everything else `text/plain`. `download=1` forces
  `Content-Disposition: attachment`. This is what the iOS app points its
  WKWebView at for HTML previews (same mechanism as the web console's
  preview iframe). Identical sandbox to the JSON path (one shared
  implementation); errors come back as plain-text bodies with the same
  status codes (404 missing, 502 remote transport).
  **Raw bytes through a replica:** media, PDF, Office documents, pictures and
  every `download=1` stream in guarded 1 MB daemon reads, with no whole-file size cap. Each read
  and response backpressure wait has a 15 s deadline. Supports `HEAD`, single
  byte ranges (206/416), and a strong `ETag`; a mismatched `If-Range` returns
  the full current file (200). A file changing during transfer closes the
  response rather than mixing versions. An older daemon without range replies
  answers `501 not_supported_cloud`. JSON and raw text bridge reads keep the
  2 MB cap. The iOS file viewer downloads supported media with Bearer auth to
  an owned cache file, then uses the native player for playback and seeking.
- `GET /api/v1/file-raw/<host>/<path...>[?download=1]` (additive, 2026-09): the
  PATH-shaped twin of `file-content?raw=1`, same bytes and same sandbox. Use this
  shape for HTML previews: a document's relative URLs resolve against its URL's
  path and drop the query, so from the query-shaped URL `<img src="diagram.png">`
  pointed at `/api/v1/diagram.png`; from `/api/v1/file-raw/local/Users/me/proj/index.html`
  it resolves to a sibling under this route. `<host>` is `local` or a host alias;
  the remainder is the file's absolute path (or `~/…` for remote), one
  percent-encoded segment per component. REPLICA: `302` to the query-shaped relay.
- `PUT /api/v1/file-content` `{ path, host?, content, expectedHash? }` →
  `{ "ok", "size", "contentHash" }` — save an edit made in the Files-panel
  editor. Shares the read path's sandbox verbatim (one `assertPathAllowed` for
  both verbs), so a path the read refuses the write refuses identically.
  Additional write-only refusals, each because the editor could not have held
  the file faithfully: `409` + `{ code: "conflict", currentHash }` when
  `expectedHash` no longer matches disk (an agent, another tab, or a
  `git checkout` wrote first — the other writer's bytes are kept, never
  clobbered); `409` when the target is larger than the 512 KB read cap;
  `415` when the target reads as binary; `413` when the submitted content
  exceeds the cap; `404` when the parent directory does not exist (parents are
  never created — that's a typo, not an intent). Creating a NEW file is
  allowed: a missing target with no `expectedHash` is not a conflict. On a
  remote host, `503 host_reconnecting` when the host did not answer the reads
  made before the write in time (bounded like every read), or had no link when
  the write went out: nothing was written. `503 host_reconnecting` also when the
  link went away, or nothing answered, while the write was out: it may have
  landed, and the next save's `expectedHash` makes a landed one a `409`, never
  a silent overwrite. `502 host_error` when the host refused the write itself.
  **REPLICA:** writes never ride the bridge either — `host=` answers `501
  not_supported_cloud`, and replica-LOCAL writes are refused outright
  (`403`), since the only roots a replica can read ARE its live session state.

### Console reads (additive, Wave 2 2026-08) — config / usage / slash-commands / skills

- `GET /api/v1/config` → `200 { "config", "cloud", "sendCapabilities", "processNice",
  "memory" }`. `sendCapabilities` (additive, 2026-12): what a send may carry on this server,
  the same list `GET /api/config` gives (`thread-box-v1`: a Follow up's `threadRe` and `threadReAt`). The `config` object is a **whitelist-field projection** — the
  inverse of a redact-passthrough: only explicitly allowlisted fields ever
  appear (`user.name`, `defaults`, `provider.type/model/bedrock_region`,
  `agent` model fields, `hosts` as `{ label, enabled }` only, `session`
  timeout/modes, `experimental` as `{ <flag id>: boolean }`, additive 2026-11-20). Credentials, API keys, host connection details, and any
  future secret-bearing field are structurally absent, not masked. Works on
  both boxes (`cloud: true` on a REPLICA). Config WRITE is desktop-only (Class D),
  except the phone's own ui switches below.
- `PUT /api/v1/config/ui` `{ "show_hidden_lines": boolean }` (additive, 2026-11-25) →
  `200 { "ok": true, "ui" }`: merges those switches into the primary's config (no other key
  is accepted: `400 invalid_body`). A REPLICA carries it to the primary while it answers and
  otherwise answers `503 needs_leader`. A client offers the switch only when
  `GET /api/v1/config` names `config.ui.show_hidden_lines`.
- `GET /api/v1/usage/overview?start=&end=&source=&model=&agent=&limit=` →
  every usage aggregate under one cross-filter. **REPLICA: `501
  not_supported_cloud`** (the usage DB lives on the primary).
- `GET /api/v1/slash-commands?cwd=&host=&fresh=1` → `{ "items",
  "degraded"? }` — the composer palette (skills + command templates +
  built-ins; remote hosts discovered over the daemon, cached per host).
  REPLICA: relays as the box-level `server.slash-commands` action.
- `GET /api/v1/skills` → `{ "skills" }` with `content` stripped;
  `GET /api/v1/skills/:dirName` → `{ "skill" }` with full content;
  unknown → `404 not_found`. Class A (skills ride git-sync). Skill WRITE
  is Wave 3.

### Notes extras (additive, Wave 2 2026-08) — global / links / tags / deletes

Class A everywhere (git-synced vault; the structural index rebuilds locally
on each box) — identical behavior on a REPLICA.

- `GET /api/v1/notes/global` → `{ "content", "contentHash" }` (empty string
  before first write). `PUT /api/v1/notes/global` body `{ "content",
  "expectedHash"? }` → `{ "ok", "contentHash" }`; a stale `expectedHash` →
  `409 conflict` + top-level `currentHash` so the client can rebase;
  >2 MB → `413 too_large`.
- `GET /api/v1/notes/backlinks/*path` → `{ "backlinks": [ { id, path,
  title, name, snippet, status, candidates? } ] }` — id-keyed inbound links
  incl. ambiguous edges.
- `GET /api/v1/notes/links/*path` → `{ "links": [ { dstId, dstName, status,
  title?, path? } ] }` — outbound links.
- `GET /api/v1/notes/tags` → `{ "tags": [ { tag, count } ] }`;
  `GET /api/v1/notes/tags/:tag/notes` → `{ "notes": [ { id, title, path,
  snippet, modified } ] }`.
- `DELETE /api/v1/notes/attachment/*path` → `{ "ok" }` — binary attachments
  only (`.md` paths → `400`; use the note delete).
- `DELETE /api/v1/notes/folder/*path` → `{ "ok", "deletedNotes" }` —
  **recursive and irreversible**; clients MUST gate it behind an explicit
  confirm (the web console uses a typed-confirm dialog). The vault root and
  traversal paths refuse with `400`.

### Personal AI additions (additive, Wave 2 2026-08): active pointer + chat stats/clear

Class A: local conversation state on each box, not the answering engine. `agentId` as
usual (absent → `general`).

- `PUT /api/v1/conversations/active` body `{ "conversationId", "agentId"? }`
  → `200 { "activeConversationId" }`. This is SERVER state, not client UI
  state: cron results and background notifications route into the active
  conversation.
- `GET /api/v1/chat/stats?agentId=&conversationId=` →
  `{ "apiMessageCount", "estimatedTokens", "systemTokens", "toolsTokens",
  "estimatedTotalTokens", "compacted", "contextWindow" }` — real
  conversation size (cached between turns). No `conversationId` = the active
  conversation.
- `POST /api/v1/chat/clear?agentId=&conversationId=` → `{ "ok": true }` —
  clears the conversation history.
- `GET /api/v1/chat/engine?agentId=&conversationId=` →
  `{ "engine": "lane", "sessionId": string|null, "cwd"?, "host"?, "switchable"? }`
  — the id of the `claude` session (the "lane") answering this conversation.
  - `engine` is always `"lane"`: a chat turn runs in a real CLI session, so
    `sessionId` is a normal session id and the existing
    `/sessions/:id/model-options`, `/model`, `/effort`, and `/controls` endpoints
    all work on it (they resolve by session RECORD, so a lane session is not
    excluded the way it is from `GET /sessions`). This is how a client puts a
    model pill on the Personal AI chat. The field stays on the wire so a client can
    badge it; older servers may also answer `"in-process"`, which now means the
    same thing as no session (see the next bullet).
  - `sessionId: null` means the lane has no session YET (a conversation with no
    turn, or one whose lane was archived by `chat/clear`). **This endpoint never
    mints a lane** — minting is a side effect of sending, and opening a picker
    must not spawn a CLI. Clients render the model read-only (or hide the pill)
    until the first turn, or mint explicitly with
    `POST /api/v1/chat/engine/session`.
  - `host` is `""` for the primary box, matching `ProjectedSession.host`
    semantics. No `conversationId` = the active conversation.
  - On a cloud REPLICA this is the primary's answer, relayed; with the primary
    out of reach it is `503 primary_unreachable` (`retry: true`). One exception:
    when the request provably never reached the primary (no bridge after the
    reconnect grace, or a daemon with no server behind it) AND the replica answers
    chat turns itself (`cloudChat: "available"` on `GET /status`), the answer is
    the replica's OWN lane, the one the next text turn runs on (a picture turn is
    still refused while the primary is away): `host: "__cloud__"`
    and the additive `answeredBy: "cloud"`. Its `sessionId` works on
    `/sessions/:id/model-options`, `/model` and `/effort` on the replica itself,
    and `/sessions/:id/controls` reports its one fixed mode (`dontAsk`; any other
    value is `409 conflict`). `POST /api/v1/chat/engine/session` mints that lane
    under the same condition, up to `cloud.exec.max_sessions` live lanes; past
    that it answers `409 cloud_lane_capacity` (the conversation's first message
    still gets its lane). An old primary that does not know the engine action
    keeps the 503: that proves nothing about where a turn goes. The next re-ask
    after the primary is back returns the primary's lane again.
- `PUT /api/v1/chat/model?agentId=&conversationId=` →
  `409 { "error": { "code": "lane_engine", "sessionId" }, "sessionId" }` — the lane
  session owns model and effort, so switch them through
  `PUT /api/v1/sessions/:id/model|effort` on the `sessionId` this returns. A
  malformed body still answers `400 bad_request` first.

### Library (additive, Wave 3 2026-08) — agents / commands / skills write / repositories

- Agents (definitions live in the primary's machine-local config.yaml, which
  never git-syncs — **every agent WRITE answers `501 not_supported_cloud` on
  a REPLICA**; reads answer with the replica's own registry):
  - `GET /api/v1/agents/meta/tools` → `{ "tools": [names] }`;
    `…/meta/skills` → `{ "skills": [{ dirName, name, description }] }`;
    `…/meta/models` → `{ "models": [] }` (always empty since 2026-10-31: an
    agent is a persona for a Claude Code session and picks no model).
  - `GET /api/v1/agents/:id` → `{ "agent" }` — the FULL definition (the
    frozen `GET /v1/agents` list stays the slim chat-picker projection).
  - `POST /api/v1/agents` body `{ "id" (lowercase slug), "name", … }` →
    `201 { "agent" }`; duplicate id → `409 conflict`. Fields of the removed
    in-process agent loop (runner, model, tools, stateful, …) are ignored.
  - `PATCH /api/v1/agents/:id` → `{ "agent" }` (id/source immutable).
  - `DELETE /api/v1/agents/:id` → `204`; builtins refuse with `400`.
  - `POST /api/v1/agents/:id/clone` body `{ "id", "name"? }` →
    `201 { "agent" }` — clones ANY agent (incl. a builtin) as a config agent.
- Commands (markdown slash-command templates; git-synced dir — Class A):
  - `GET /api/v1/commands` → `{ "commands" }`; `GET …/:name` → `{ "command" }`.
  - `POST /api/v1/commands` body `{ "name", "content", "description"? }` →
    `201 { "command" }`; reserved/invalid names → `400`; duplicates → `409`.
  - `PUT …/:name` / `DELETE …/:name` — user commands only; builtins →
    `403 forbidden`.
- Skills write (read list/detail shipped in Wave 2). **Scope rule:** v1 only
  writes the WALNUT-managed skills dir (`~/.open-walnut/skills`, git-synced).
  The Claude CLI's own global store (`~/.claude/skills`) is READ-only through
  v1 — update/delete of a CLI-store skill answer `403 forbidden`, and create
  has no `target` parameter (always lands in the Walnut dir):
  - `POST /api/v1/skills` body `{ "dirName", "content", "category"? }` →
    `201 { "skill" }`; existing name anywhere → `409`.
  - `PUT /api/v1/skills/:dirName` body `{ "content" }` → `{ "skill" }`.
  - (`PATCH /api/v1/skills/:dirName`, the on/off switch, was removed
    2026-10-31: it answers `404`, and `enabled` in a skill is always `true`.)
  - `DELETE /api/v1/skills/:dirName` → `204`.
  - `GET …/:dirName/references` → `{ "files": [{ name, size }] }`;
    `GET …/:dirName/references/:file` → `{ "content" }`.
- Repositories (YAML profiles; git-synced dir — Class A):
  - `GET /api/v1/repositories` → `{ "repositories": [{ slug, name,
    description, tech_stack, hosts, modified, size }] }`.
  - `GET /api/v1/repositories/:name` → `{ "slug", "content", "modified" }`.
  - `POST /api/v1/repositories/:name` body `{ "content" }` →
    `{ "ok", "status": "created"|"updated" }`; >100 KB → `413 too_large`;
    non-slug names (traversal probes) → `400`.
  - `DELETE /api/v1/repositories/:name` → `{ "ok": true }`.

### Console extras (additive, Wave 3 2026-08) — usage detail / providers / qmd / integrations

- Usage detail breakdowns (complete the Wave-2 composite `/usage/overview`;
  **`501 not_supported_cloud` on a REPLICA** — the usage DB lives on the
  primary — except `pricing`, which is a static table served everywhere):
  - `GET /api/v1/usage/summary` → all period summaries.
  - `GET /api/v1/usage/daily?days=30` → `{ "daily" }` time series.
  - `GET /api/v1/usage/by-source|by-model|by-agent?period=today|7d|30d|all`
    → `{ "sources"|"models"|"agents" }`.
  - `GET /api/v1/usage/recent?limit=50` → `{ "records" }`.
  - `GET /api/v1/usage/pricing` → `{ "models", "version" }`.
- `GET /api/v1/config/providers` → `{ "providers", "cloud" }` — provider
  readiness for the ANSWERING box (api/base_url/status/auto_detected/models/
  credential_source). Same builder as the desktop settings screen, with
  `key_hint` (last-4 of a key) **stripped**: even a key fragment doesn't
  belong at the paired-device trust level. Works on both boxes; the replica
  describes its own credentials.
- `GET /api/v1/qmd/status` → search index health (model, per-kind doc counts,
  state machine, progress). **REPLICA: 501** (the companion holds no index).
  The maintenance actions (download/reindex) stay desktop-only. The path keeps
  its old name because it is frozen and the phone reads it; the payload is now
  built from the single hybrid index (`src/web/routes/search-index.ts`), whose
  canonical route is `/api/search-index/status`.
- `GET /api/v1/integrations` → `[{ id, name, description, badge, … }]`;
  `GET /api/v1/integrations/settings` → per-plugin configSchema + uiHints +
  current values masked at any depth (a secret-shaped key as `••••••`, in a list too, never with a tail; a URL's password as eight bullets), by
  the rule GET /api/config uses (src/core/config-secret-shape.ts). Class A.
- Life Tracker timeline (`/api/v1/timeline*`): removed 2026-10-31 with Screen
  Tracking; the four routes answer `404`.
- Heartbeat: removed on 2026-10-27 with the heartbeat feature.
  `GET /api/v1/heartbeat`, `POST /api/v1/heartbeat/trigger` and
  `GET/PUT /api/v1/heartbeat/checklist` now answer `404`; no client used them.

### Long-tail additions (additive, Wave 3 2026-08) — folded into existing domains

- `POST /api/v1/routines/draft` body `{ "text" }` → `{ "draft" }` — natural
  language → fully-populated routine draft (ONE LLM call; the client prefills
  the create form, nothing is auto-created). Runs where the model credentials
  live: the primary answers directly, a REPLICA relays
  (`server.routines.draft`). Empty text → `400`; an unusable model output →
  `422` with the failure message (degrade to the manual form).
- `GET /api/v1/tasks/enriched` → `{ "tasks" }` — full task rows + computed
  `overdue`. `GET /api/v1/tasks/meta/sprints` → `{ "sprints": [{ name,
  count }] }`. Class A.
- `GET /api/v1/sessions/recent?limit=10` → `{ "sessions", "syncedAt" }` —
  most-recently-active sessions in the SAME slim projection shape as the
  frozen `GET /v1/sessions` (not the web's raw-record shape). Works on both
  boxes (projection file). `GET /api/v1/sessions/summaries?limit=10` →
  `{ "summaries" }` — parsed session summary markdown (Class A, git-synced).
- `GET /api/v1/notes/list` → `{ "notes": [{ id, title, path, name }] }` —
  flat list for `[[` autocomplete. `"unfinished"` is there while a note it
  lacks may still exist (never make one by it): `"indexing"` | `"index_failed"`,
  the list is made from the files and a title is a file's name; `"scanning"`,
  the server has yet to look for files changed while it was down. `POST
  /api/v1/notes/tags/rename` body `{ "from", "to" }` → `{ "ok", "updated" }` —
  targeted rewrite of carrying notes (frontmatter + inline). Class A.
- `GET /api/v1/notes/resolve?ref=` → `{ "id", "path", "title", "matchedBy":
  "id" | "path" | "name" }` — one note REFERENCE to its vault path. `ref`
  accepts a frontmatter id (`n_…`, the first field of every notes-search hit),
  a vault-relative path (`.md` optional), or a bare title/basename resolved the
  way `[[wikilinks]]` are. Unknown → `404`; a title matching several notes →
  `409 conflict` listing the candidates (a confident wrong answer would hand
  back the wrong note to overwrite). Class A. This is what lets the notes
  operations (`note_read`, `note_edit`) take an id where they used to demand a
  path.
- `POST /api/v1/chat/compact?agentId=&conversationId=` → `{ "ok",
  "async": true }` or `{ "ok", "alreadyRunning": true }` — fire-and-forget
  background compaction. Class A: this compacts the stored conversation history
  each box holds, one model call and no tools, so either box can run it.
- `GET /api/v1/memory/telemetry` → `{ "stores", "note" }` — write-path
  evidence per memory entry (age, revision churn, provenance).
  `POST /api/v1/memory/daily-log/compact` body `{ "date"?, "threshold"?,
  "summarizer": "extract" }` → compaction result; no log for the date →
  `404`; missing/unknown summarizer above threshold → `400`. Class A.
- `POST /api/v1/stt/transcribe` body `{ "audio" (base64), "format", "language"? }` → `{ "text", "durationMs", "via": "primary" | "bridge" | "local" | "openai" }` (`local` additive, 2026-10). `format` is one of `webm`/`wav`/`mp3`/`ogg`/`mp4`/`m4a`/`flac`. Body cap 35 MB, audio string cap 25 MB base64 (both answer `413 too_large` in the frozen shape). Engines are tried in order until one answers. On the cloud companion: the primary box over the daemon bridge (`bridge`), then an engine set up on the companion itself (`local`), then OpenAI only when it is the engine chosen in the companion's own config (`openai`; until 2026-12-26 a key alone was enough); audio too big for one bridge frame skips the relay entirely. On the primary: its engine (`primary`) alone (until 2026-12-26 the OpenAI API stood behind it when `stt.openai_api_key` was set). An engine that calls the recording undecodable ends the list. Failures are `422 bad_audio` (the recording itself is undecodable) or `503 stt_unavailable` (try later). `error.message` is safe to show a user verbatim: an engine string is passed through only when it is provably plain prose (bounded length, ordinary sentence characters, no paths, URLs, JSON, hex, host:port, errno or pid tokens), and anything else is replaced by a generic sentence. Treat it as human copy, not as a diagnostic: the full engine text stays in the server log.
- `POST /api/v1/stt/draft` body `{ "audio" (base64), "format", "language"?, "forceLanguage"?, "configuredLanguage"?, "noContext"?, "final"? }` → `{ "text", "durationMs", "language"?, "final"? }` (additive, 2026-11; `language` in the answer, 2026-12: the language the engine says it read in, in the engine's own name for it such as `English` or `Cantonese`, present only when the engine says, which Qwen3-ASR does; an older server or relay leaves it out; `final: true`, 2026-12: the text may be the message itself (voice mode hears a take during its closing pause), so every check of a finished take runs and the answer carries `final: true`; an answer without it is a preview; `noContext: true`, 2026-12: the vocabulary is not added as context, for a clip of one short word; honoured by this server's own engine and carried over the relay to the primary, whose older versions ignore it; `forceLanguage: true`, 2026-12, with a `language` the body names: the text is to be written in that language, for the web's stop word read once more as English; a language named without it is a hint, which a Linux server's engine leaves to its model as it does a dictation's, while the Mac's engine writes in any language named; carried over the relay, and a server that predates it ignores it). The take so far, transcribed as a preview so the phone's voice mode can show the words in its box while the person talks; the take's own `/stt/transcribe` is still what is sent. Nothing is stored. Never the hosted API (also not when it is the configured engine). On the companion it rides the relay to the primary as a preview pass (15 s limit), but only when the primary's daemon says `stt-preview-v1` in its bridge hello; with an older daemon, or no engine either way, it answers 503 and the phone shows no live words. Audio string cap 3 MB base64 (`413 too_large`); `503 stt_unavailable` when no engine answered. A client drops a draft it no longer waits for, and the server stops its engine pass then. An older server answers 404: the phone then shows no live words. The web's voice mode also sends it the clip of a short sound heard under an answer (experiment `voice_stop_word`), to see whether the person said "stop": a 16 kHz WAV of under two seconds, the words compared with its stop phrases in the page and dropped, with a 3 s limit of the client's own; this route because it never reaches a hosted engine. `"configuredLanguage": true` (additive, 2026-12) hears the audio in the language set for dictation on this server (`stt.language`) when the body names none; the web sends it, the phone does not. When the answer's `language` is another one than English and the words are no stop phrase, the web sends the same clip once more with `"language": "en", "forceLanguage": true`: the engine's own guess of the language is often wrong on half a second of sound.
- `POST /api/v1/stt/recordings/:id/live` body `{ "from", "audio" (base64), "language"? }` → `{ "accepted", "receivedBytes", "segments", "reason"?, "gap"? }` (additive, 2026-10). While a take is recorded, the phone sends the bytes its recording file has gained since `from` (at most 512 KiB a call; the app sends 256 KiB). A server with an engine of its own (not a hosted one) cuts the samples at quiet moments and transcribes them as they arrive; the companion, while the Mac answers, holds them (up to 5 minutes of audio, no engine time) and passes each one on to the Mac, which transcribes them as they arrive and answers the stop from them before the recording is even copied (the companion starts on its own copy the moment the Mac is away); the finished take still goes through the chunk, commit and transcribe calls as before, and its transcribe reuses those pieces only when the finished file holds the same samples, so only the end is left to do. Every answer names `receivedBytes`, the offset to send from next (`gap: true` when `from` was past it). `accepted: false` (with `reason`) means this server takes no live pieces: stop sending. An older server answers 404. Only the phone's 16 kHz mono 16-bit PCM CAF is used; anything else is declined. `DELETE /api/v1/stt/recordings/:id/live` → `{ "ok": true }` drops a cancelled take's pieces. Held in memory, so a restart only loses the head start.
- A recording (`GET /api/v1/stt/recordings[/:id]`, the transcribe answer) may carry `asr` `{ "engine"?, "model"?, "language"?, "ms"?, "livePieces"?, "leftSeconds"? }` (additive, 2026-10): how its text was made, kept for accuracy work. Each server keeps its recordings (phone takes and web dictation together) within its own `stt.keep_recordings` (default 1000 recordings and 1024 MB) and removes the oldest past either limit, never one less than an hour old and, on the companion, never one the Mac has not received yet; a removed recording answers `404`.
- A transcription's text is the engine's own words: no list rewrites it afterwards (older servers replaced known mishearings with the terms of the correction list, `stt_corrections` in config). The list's terms (`{ "<term>": ["<heard form>", ...] }`) still join the speech engine's context, and the companion uses the Mac's list through the config copy.
- `GET /api/v1/stt/vocab` → `{ "words" }` (the internal route's absolute
  `path` field is deliberately dropped); `POST /api/v1/stt/vocab` body
  `{ "word" }` → `{ "added", "word", "reason"? }` (case-insensitive dedup).
  Class A — each box serves its own git-synced vocab file.
- `POST /api/v1/files/record-dir` body `{ "path" (absolute), "host"? }` →
  `{ "status": "ok" }` — record an "@"-picker folder (separate store from
  session working dirs). `GET /api/v1/files/recent-dirs` → `{ "dirs":
  [{ cwd, host }] }` — the deduped union, most-recent first. Class A.
- `GET /api/v1/projects/:name/metadata` → `{ name, source, metadata,
  memorySummary, counts }` — the project detail-pane payload (works on both
  boxes). `PUT /api/v1/projects/:name/metadata` → merged settings blob;
  JSON `null` clears a key. Optional key `claude_plugins_off` (added
  2026-11-13): a list of Claude Code plugin ids (`name@marketplace`, at most
  100, each at most 200 characters) the project's Claude Code sessions leave
  out; `[]` clears it, a malformed value is a `400`, and a row without it reads
  as before. **REPLICA: 501** (registry writes have no
  write-back channel). `POST /api/v1/projects/:name/summary/regenerate` →
  `{ "summary", "summary_task_count" }`; nothing to summarize → `422`.
  It can take up to 75 s (a `claude -p` turn on a CLI-only setup), so a
  client waits longer than that. A request for a project already
  regenerating joins that run, and closing the request stops the model turn
  once no other request waits on it. **REPLICA: 501**.

### Independent Inbox email actions (additive)

`human_inbox_send`, `human_inbox_reply` and plugin letters accept `items` independently of whole-letter decisions. Each item has an `id`, plain `subject` and `summary`, exact `source: {kind:"mail",account,message}`, optional display metadata and a timestamped `readObservation`. An action is `{id,kind:"op",intent}` with `mark_read`, `find_task`, `create_task` or `attach_task`, or `{id,kind:"reply_ai",label,question}`. Op labels, targets and arguments are rejected. Item and action IDs are unique across the letter and all thread entries. A corrupt stored item remains readable but cannot run.

All item endpoints use `/api/v1/human-inbox/:letter/items/:item`:

| Method and suffix | Request | Response |
| --- | --- | --- |
| POST `/prepare` | `actionId`, optional human `goal`, `title`, `project`, exact `selectedTaskId`, `retryStart`, `markReadAgain` | source, real project options, existing work, restrictions, receipts and an optional frozen plan |
| POST `/execute` | **Only** `actionId`, `requestId`, `confirmed`, `planId`, `planVersion` | receipt and execution snapshot; 202 when accepted work is pending |
| GET `/execution` | none | ordered revision receipts, exact current task status, read observation and restrictions |
| GET `/tasks` | query/title/project/full ID; `offset`, `limit` (1 to 100) | `tasks`, `total`, `offset`, `limit`, `hasMore` |
| GET `/tasks/:taskId` | exact full task ID | title/project/phase, recorded description/summary and available activity |

Prepare never creates, starts or sends. Task work and repeat set-read require confirmation of the saved plan. Task changes, launch changes, source conflicts and completed tasks refuse the plan rather than silently changing it. Create uses `task_create` followed by `task_start`; an existing conversation uses `task_send` with a stable message ID. Source identity is cache-derived, and source bindings share the existing mail task ledger. A deleted task stays bound to its original ID, never automatically recreated. Only the human work goal and safely labelled source references enter the instruction.

Execution facts are separate from letter read/answered flags and from current task status. A historical start means **Started**, not currently **Running**. Mail receipts require the plugin's first-line JSON to confirm the exact account, `read:true`, `changed:1` and no failed messages. Read history is exact-pair scoped, while task identity may share a trustworthy RFC message identity. Unknown outcomes can only be checked, not blindly retried. A confirmed worker death may offer review of a same-ID create retry or a start recovery. Start recovery first cancels the original pending start on its owning host, only after the human confirms; a live original or a host without that capability refuses it.

Replica execution requires the primary. Relays always use remote HTTP trust, refuse local mail changes and never queue item mutations offline. A proven unsent relay reports `primary_unavailable` with `notSent:true`; a dispatched unknown result reports `status_unconfirmed`. Whole-letter `actions/invoke` retains its cloud refusal.

`task_create`, `POST /tasks` and the plugin task adapter accept optional `idempotency_key`. Same key and create payload return one deterministic ID with `reused:true`; different payload returns 409 `idempotency_conflict`. Repeated create-and-start does not start the existing task again. Calls without a key retain their previous behavior.

### Human inbox replies (additive, 2026-09): `clientId` and a recorded `delivery` per turn

`POST /api/v1/human-inbox/:id/human-reply` body `{ "text", "clientId"?, "threadDrewTo"? }` → `{ letter, delivery }`, and `POST /api/v1/human-inbox/:id/answer` (`{ actionId, freeText?, threadDrewTo? }`) → `{ letter, delivery }`. `threadDrewTo` (2026-12-29, additive: the `drawn_to` of the card, as in a session send): the user answered on the letter's thread card, so every other message of its Request there that the card had drawn is read with it. Left out, he answered in the inbox and nothing on the card is read. A session caller (`x-walnut-caller-sid`) answering or replying to a plugin's letter (sender `pluginId`: an approval of a step outside Walnut, such as a mail send) gets `403 human-approval-required` (2026-10-27), on the primary and through a replica's relay alike; a session's answer to a session's letter goes through, recorded as that task's: additive `by { sessionId, taskId?, name? }` on `answered` and on the thread turn, the letter left unread, and the origin session told another task answered in the user's place. Agents read and answer the inbox through the ops `human_inbox_list`, `human_inbox_get`, `human_inbox_mark` and `human_inbox_answer` (the routes above, unchanged). The human turn is written to the letter thread BEFORE delivery to the origin session is tried, as before. Two additive fields make the outcome durable and a retry safe:

- **`thread[].delivery`** (human turns only) `{ "status", "reason"?, "sessionId"?, "at" }`: how far THIS turn got toward the origin session, so a reader can show it under the reply and still show it after the letter is reopened. It is written as `pending` in the same write that records the turn, and replaced by the attempt's outcome when the attempt ends: `queued` (handed to the session's message queue, which resumes a session that is not running), `deferred` (queued but held: the session waits on a permission prompt; the record is not updated when the prompt is resolved and the reply drains), `skipped` (saved only; `reason` `no_origin_session` or `origin_session_gone`), or `failed` (`reason` bounded to 200 characters). Absent on turns recorded before the field existed; a server from before `pending` existed leaves it absent until the attempt ends.
- **`clientId`** (human-reply only; 1 to 100 characters of `[A-Za-z0-9._:-]`, starting alphanumeric; anything else is `400 bad_request`): the client's id for the reply, stored as `thread[].clientId`. A repeat with the same id is the same reply: nothing is appended, and the answer is the recorded turn's delivery (a repeat that arrives while the first is still delivering waits for that attempt). Two exceptions deliver the same turn again: a recorded delivery of `failed` (the repeat IS the retry), and a `pending` one with no attempt running (the server died mid-delivery). Without `clientId` every call appends, as before. The response's `delivery` for a repeat carries no `messageId`.

**`202` with a pending delivery.** Both routes wait for the delivery for up to 10s (2s inside their 12s deadline). A delivery that takes longer is not cut short: the route answers `202` with the letter, whose turn carries `delivery.status: "pending"`, and `delivery: { "status": "pending" }`, and the outcome is written onto the turn when the attempt ends. A client shows the reply as on its way and re-reads the letter (`GET /api/v1/human-inbox/:id`) until the turn's `delivery` is final; there is no push for it. A `504 timeout` now means the turn may not be on record yet (the write itself outlasted the deadline), so a client treats it like any lost answer.

A lost answer (a timeout, a dropped connection) does not mean the reply was not recorded: the turn is written first, so it may be on record and delivered. Resending with the same `clientId` is always safe. Editing the words and sending them under a NEW id is not, because the agent would read both; a client re-reads the letter and matches `thread[].clientId` before it offers that. A replica's `503 bridge_offline` is sent both when nothing reached the primary (no bridge) and when the relayed request went out and then failed; only the first proves nothing was recorded.

REPLICA: relayed to the primary over `server.human-inbox.human-reply` (`clientId` included) and `server.human-inbox.answer`. The primary waits up to 7s for the delivery on a relayed call, so its `pending` answer reaches the replica inside the replica's own deadline, and the replica answers `202` for it.

### Human inbox: a task answering for the user, settled decisions, report letters (additive, 2026-10-29)

- **Pictures** on `POST /api/v1/human-inbox/:id/answer` and `/human-reply` (2026-11-03, additive): `imageRefs: [{ filename }]` (names from `POST /api/images/upload`, the web's path) or inline `images: [{ data, mediaType }]` (base64 png, jpeg, gif or webp, the phone's path), at most 5. They are saved in the images folder and stored as `thread[].images` (file names, read back from `GET /api/images/<name>`), and the delivery to the origin session leads with the `[Images attached …]` header naming the files, as a chat message's pictures do. A human-reply with pictures may have an empty `text`. An older client sends neither and nothing changes; an older server ignores both. A replica sends its own uploads to the primary inline.
- **A stand-in never answers** (2026-12-25, additive): `POST /api/v1/human-inbox/:id/answer`, `/human-reply` and `/settle` (a `renewed` sign-in included) answer `403 stand_in` to a request that says itself it is a test run or a browser under automation (`x-walnut-test-run`, `x-walnut-automated`, a headless browser's user agent) on the user's own install, whatever session it names. Nothing is recorded or delivered, on the primary and on a replica alike (the replica refuses before it relays or journals). A letter's answer is the user's own decision; a script that is no stand-in (a trigger's check reporting a renewed sign-in) still settles as an outside caller. A throwaway server sets no such scope, so its tests answer letters as before. The same refusal guards a button of a letter's item: `POST /api/v1/human-inbox/:letter/items/:item/execute` answers `403 stand_in` (on a replica before it relays), writes no receipt and tells the sender nothing; `prepare` (it only saves a plan that expires) and `GET .../execution` are unchanged. A press by a caller that is neither the user nor a stand-in (a task's session, an outside script) is delivered to the letter's sender as that caller's answer in the user's place, as a letter answered by a task is, never as the user's own choice. Not covered: `/read`, `/pin` and `/archive` read no caller, so a stand-in's state mark is kept like the user's own. A reply a stand-in writes on a task's thread (`POST /api/v1/tasks/:id/threads`) is filed as an agent's, and its `delivery` carries `standIn` (`"test-run"` or `"browser-automation"`, additive): held for the end of the owner's running turn, it goes out as that stand-in's own send and opens no finished task again.
- **`userWords`** on `POST /api/v1/human-inbox/:id/answer` and `/human-reply` (either spelling, `user_words`): a session caller answering in the user's place quotes the user's own words. Without them: `400 bad_request`. When the answer (the picked option's label and description and the note beside it, or the reply's text; plus the letter's subject and preview when the answer only points at them, such as "Yes", "Option A" or "as recommended") asks for a step that is hard to undo or leaves Walnut (rewriting git history or force-pushing, unpublishing or deprecating a release, deleting, publishing or sending outward, spending, credentials or permissions), the words must ask for that step too; naming the option is not enough, and a step mentioned only to rule it out ("do not rewrite") asks for nothing. Otherwise `403 human-approval-required`, and nothing is recorded. The words are stored as `by.userWords` on `answered` and on the thread turn, and the origin session reads them. A person's answer (no caller session) needs none.
- **`POST /api/v1/human-inbox/:id/settle`** body `{ "renewed": { "host", "kinds"?, "valid_until"? } }` → `{ letter, renewed: "closed" | "narrowed" | "kept" | "unchanged", still_asks }`: the sign-in the letter asks for was renewed on one machine (any sender may report it). That part leaves the letter, and the last one closes a letter that is only about signing in (`kept`: it says more, its sender closes it). While the expiry the letter names is still ahead, `valid_until` (the new expiry, ISO or epoch ms) proves the renewal. Body `{ "reason" }` → `{ letter }`: a decision letter nobody needs to answer any more leaves the inbox (`archived: true`, `archivedReason: "settled"`) with `settled { reason, at, by? }` (`by` = the calling task). An answered letter answers `409 conflict`. A task's completion settles its own open decision letters the same way (no `by`), except pinned ones, a plugin's, ones with items, ones whose last turn is the user's and ones moved in or out of the archive before; a re-check every few hours settles any it missed and asks an open task's session about a decision letter quiet for 4 hours. REPLICA: relayed as `server.human-inbox.settle`. An older Walnut reads such a letter as archived.
- **An away thread on `POST /api/v1/human-inbox`** (additive): a letter from Main or a lead whose chat has had no visit from the user for 30 minutes (`src/core/org/user-away.ts`) is marked `awayThread { taskId, since }` (the node, and when the user was last in its chat, `null` = never). The node's next `info`, `review` or `completion` letter of that absence (made after the user was last in the chat, within a day, from the same session) joins that letter's thread as an agent turn: `201 { id: <that letter>, addedToThread: true }`, no new letter. A decision (`action_required`) is still its own letter, and the thread gets one turn naming it; a pinned letter or one with mail items is its own letter too. While a letter of the absence is unread, the next ones go out with no phone push (one buzz per absence); a decision still buzzes once the unread letter is over 3 hours old. A letter with `user_asked` stands alone. An older client reads `awayThread` as an unknown field and the turns as ordinary replies.
- **An info letter only on the user's request** (additive `outcome`): `POST /api/v1/human-inbox` answers `201 { id, outcome: "letter" }` for a letter, `201 { threadId, filedToThread, outcome: "thread" }` for an update filed to a thread, and `201 { outcome: "notice", notice: { id, dedupKey }, message }` when a caller with no session (a script, a tool: the sender `via: "api"`) sends an `info` letter without `user_asked: true`: it goes to the notification center as a notice (same subject and preview, a tap opens the first of `task_refs`; a newer one with the same subject, digits aside, replaces it) and has no letter id. A session's such letter is refused (`409 info_not_inbox`). The same notice sent again while it is unread is answered as already there (no second toast), so a script's retry costs nothing. An older client reads `outcome` as an unknown field; a notice answer has no `id`, as a thread update's has none, because a notice names no letter. The letter store itself refuses any info letter without the mark, whatever path it came by; types `review`, `completion` and `action_required` are unchanged, and letters already in the inbox stay. A plugin's `walnut.letters.send` with no `actions` follows the same rule (`docs/reference/plugin-development.md`).
- **`409 conflict` on `POST /api/v1/human-inbox`** for an `info`, `completion` or `review` letter from a task that holds another task's request (open, or answered in the last 6 hours): the asker tells the user. `user_asked: true` (the user asked this task for the letter) sends it anyway. A host's journaled letter is never refused on the way in.

### Human inbox on a replica while the primary is unreachable (additive, 2026-10)

A replica asks the primary first for `GET /api/v1/human-inbox`, `GET /api/v1/human-inbox/:id` and `POST /api/v1/human-inbox/:id/{read,pin,archive}`, as before. When the primary cannot be reached (no bridge, a relay timeout, a primary too old for the action), it no longer answers `503 bridge_offline`:

- **Reads** come from the replica's git-synced copy of the inbox, in the same shapes, plus `"servedFrom": "mirror"` (and, on the list, `"mirrorUpdatedAt"`, the copy's content clock). The copy is as new as the primary's last sync. A letter the copy does not hold, or a replica with no copy at all, still answers `503 bridge_offline`.
- **read / pin / archive** are answered `200 { letter, "queued": true }` with the change applied, kept by the replica, and shown in every later read from the copy. The replica replays them to the primary when the primary's bridge reconnects (and every 60s), with the moment the human made the change. The primary skips a replay that would undo something newer: a change older than that flag's last change on the primary, or a read or archive older than an agent turn on the letter. A replica with changes still queued serves the list from the copy, so a list never shows a change as lost; one letter is still asked of the primary, with the queued changes on top.
- **Letter records** carry `pinnedAt` and `archivedAt` (epoch ms, when the flag last changed; absent until it first moves), next to the existing `readAt`. They are what the primary compares a replay against.
- **Answers and replies** (`answer`, `human-reply`, from a person) are kept for the primary: `202 { letter, "delivery": { "status": "pending", "held": true }, "queued": true, "clientId"? }`, the turn shown on the letter at once (`delivery.held` until the primary takes it). The primary records and delivers each once when it is back (a reply once per `clientId`; the replica makes one when the phone sent none). Pictures go with the turn when the primary takes them; one the replica cannot keep answers `503`.
- **Straight to the session** (experiment `replica_takeover`, off by default): when the primary has been silent for 5 minutes, the replica stands in for the host the letter's session runs on, and the session is not on the primary itself, a turn without pictures goes to that session directly and is answered as the primary answers it: `200 { letter, "delivery": { "status": "queued", "sessionId" } }`. A retry with the same `clientId` (or the same option) delivers nothing again. Its delivery answer lost: `202` with `delivery: { "status": "pending" }`, never sent again. The primary, back, records the turn on its letter with that delivery and sends nothing. Every other case is kept for the primary as above.
- Agent replies and new letters still need the primary and answer `503 bridge_offline` while it is away.

A client treats `queued` like any successful write and needs no change. Relay detail: the primary's `server.human-inbox.{read,pin,archive}` accepts `since` (epoch ms), and its answer also carries `storeUpdatedAt` (the index clock the write stamped) and `superseded: true` for a skipped replay. The replica keeps both for itself: it holds a change on top of its copy until the copy's clock reaches `storeUpdatedAt`, which covers a Mac that sleeps before its next sync.

### A completed task's own review letters are archived (additive, 2026-10)

When a task becomes `COMPLETE`, the primary archives the open letters that task sent which only ask the human to look at, install or check its work: `type` `review` or `completion`, not pinned, no `actions`, no `items`, never un-archived before. With a person completing the task (no caller session), unread ones go too; with a session completing it, only read ones. `action_required` and `info` letters stay. Each archived letter carries `"archivedReason": "task_completed"` beside `archived: true` and `archivedAt`; any later move of the flag drops the field. A reopen does not bring the letters back. At startup the primary does the same for tasks completed while it was down, taking read letters sent before `completed_at` only. A client that ignores the field sees an ordinary archived letter.

### Session model and effort on a replica while the primary is away (additive, 2026-10)

While the primary answers, `GET /api/v1/sessions/:id/model-options`, `POST .../model` and `POST .../effort` are the primary's, as before. While it is away (no bridge, silent, a forward since its last beat unanswered, or the replica standing in for a host):

- **model-options** is answered at once from the session list the primary last pushed, in the same shape, plus `"offline": true` and `"asOf"` (when the primary pushed it). The catalog is the session's host's last-known one, else the static registry. A session the copy does not list is asked of the primary as before.
- **model / effort** for a session on a host the replica stands in for are applied by that host to the live CLI, and answered `200 { "model", "cliModel", "appliedLive", "viaCompanion": true }` and `200 { "effort", "appliedLive", "overridden": false, "viaCompanion": true }`. `appliedLive: false` means the session was not running; the value is kept and the primary writes it into the session when it is back. A session on the primary itself, or a host the replica does not stand in for yet, answers `503 bridge_offline` with a message that says which; a host whose daemon predates this answers `400 session_control_needs_upgrade`.

A client needs no change; `offline` may be shown as the copy's age.

### Session controls on a replica while it stands in for the session's host (additive, 2026-10)

While the replica stands in for the host a session runs on (the primary away), these no longer wait for the primary; the host applies them:

- **GET /api/v1/sessions/:id** (the degraded detail, `degraded: true`) lists in `pendingPermissions` the prompt the host's CLI waits on (`requestId`, `toolName`, `input`, `reason`), as the primary does, and `session.mode` is the mode the replica last applied.
- **POST .../permission** answers it: `200 { "status": "resolved", "requestId", "allow", "viaCompanion": true }`. A prompt that is gone, or already answered: `404 not_found`.
- **PATCH /api/v1/sessions/:id** with `mode`, and **POST .../controls** `{ "id": "mode", "value" }`, change the permission mode: `200 { "session": { …, "mode" }, "viaCompanion": true }` and the usual `{ engine, controls }`. Other fields of the same patch are queued for the primary (`"queued": true`). A mode the session refuses: `409 conflict`.
- **POST .../terminate** stops the session: `200 { "status": "terminated", "sessionId", "tookMs", "stopRequest": { "id", "requestedAt", "state": "confirmed" }, "viaCompanion": true }`. A session that owns scheduled jobs: `409 cron_owner` without `force: true`; a stop the host has not confirmed: `503 stop_pending`. The primary records the same stop when it is back.

A session on the primary itself, another agent's session (session rows carry `engine` when it is not Claude Code), or a host the replica does not stand in for: relayed to the primary as before. A host whose daemon predates this: `400 session_control_needs_upgrade`. A client needs no change.

### GET /api/v1/events (SSE, additive, 2026-08) — live task + session feed

One long-lived SSE stream that pushes slim updates so the app can keep its task list and session list current without polling. Works on BOTH boxes; auth is the standard Bearer.

**Frames, in order:**

1. `event: snapshot` — sent once per connection, immediately on attach. `data: { "sessions": [ProjectedSession…], "tasks": [ProjectedTask…] }` — the exact same row shapes as `GET /api/v1/sessions` and `GET /api/v1/tasks`. Carries **no SSE id** (it is per-connection state, never part of replay). Treat it as a full replace of both lists.
2. Live events (each with an SSE `id`; **no server-side replay** — the snapshot on (re)connect is the sole catch-up mechanism):
   - `event: session-upsert` — `data:` one `ProjectedSession` row (`id`, `title`?, `task_id`?, `task_title`?, `project`?, `group_id`?, `group_label`?, `host`, `process_status`, `model`?, `mode`?, `started_at`, `last_active_at`, `message_count`, `cwd`?, `pinned`?, `focus_tier`?, `description`?; absent fields are omitted, not null). Merge by `id` (insert when new).
   - `event: task-upsert` — `data:` one `ProjectedTask` row (same shape as `GET /tasks` rows). Merge by `id`.
   - `event: task-delete` — `data: { "id" }`. Remove the row.
   - `event: task-activity` (added 2026-10-28) — `data: { "task_id", "activity" }`: the row's
     `live_activity` changed (`null`: no turn runs). At most one per task every 15 s, a clear at
     once. Set it on the row by `task_id`; an older client ignores the frame.
   - `event: threads-changed` (added 2026-11-19) — `data: { "task_id" }`: that node's Threads
     changed (acted on, opened, closed). Read `GET /tasks/:id/threads` again; an older client
     ignores the frame. A move in a session's queue alone (the list's `queued` field) sends none.
   - `event: inbox-changed` (added 2026-11-19) — `data: {}`: a letter arrived, was answered, read,
     pinned or archived. Read the inbox again; an older client ignores the frame.
   - `event: focus-changed` (added 2026-11-21) — `data: {}`: the person entered, changed or left a
     focus space (experiment `focus_workspace`). Read `GET /focus-spaces` again; an older client
     ignores the frame.
   - `event: saved-changed` (added 2026-12-02) — `data: {session_id}`: that session's saved
     messages (Save for later, experiment `chat_save_for_later`) changed on some device. Read
     `GET /sessions/:id/saved` again; an older client ignores the frame.
   - `event: pictures-may-load` (added 2026-12-12) — `data: {session_id}`: pictures of that
     session on another host that did not load may load now (one came, the host is asked once
     more, its link is back). Ask `GET /media` again for the ones that answered `404` with
     `X-Walnut-Retry: host-away`; an older client ignores the frame.
3. `: ping` comment every ~25s (heartbeat; ignore).

**Client contract:** on (re)connect, apply the snapshot as a full replace, then apply live events incrementally. This feed keeps **no replay ring** and ignores `Last-Event-ID` — replaying pre-snapshot history would regress the fresh snapshot (a completed task flipping back to todo). Clients need no replay logic; every gap heals on the next snapshot.

**Data sources (why events can lag or thin out):**

- **Primary box**: fed directly off the internal event bus (session lifecycle/status + task create/update/delete) — effectively real-time.
- **Cloud companion (REPLICA)**: task events for the replica's OWN mutations are local (real-time); session events arrive relayed from the primary (primary bus → primary's daemon → `/bridge` WS → this feed). When the bridge is down or the primary's daemon predates the relay, the stream stays open but degrades to **snapshot + heartbeats** — no error frame; the app's normal pull endpoints keep working. The snapshot's session half on cloud comes from the git-synced projection (may lag 1–3 min; see the sessions section).

Session events are lifecycle/status-grade only (started/ended/status/result/error). Per-token streaming rides the per-session `GET /sessions/:id/stream`, never this feed. `session-upsert` frames are coalesced per session (~250ms): rapid status flaps produce one frame carrying the latest authoritative row.

**Known gap (cloud):** primary task changes that arrive on the replica via git-sync import (`addTasksBulk`/`updateTasksBulk`) do not emit bus events, so they produce no real-time `task-upsert` on the cloud feed — they converge on the next reconnect snapshot (or the app's pull paths).

### GET /api/v1/media?path=/absolute/file.png[&session=sid] (additive)

Image bytes for pictures referenced in chats/transcripts by absolute path
(agent screenshots, attached photos). Resolution order: the serving box's own
disk → the session's exec host (SSH daemon channel on the primary; the
`/bridge` WS on a cloud companion, via the narrow `fs.readImage` daemon
command) → a previously-fetched cache. So the same URL works on LAN and
through the cloud companion.

- Extension allowlist png/jpg/jpeg/gif/webp (no SVG), absolute paths only,
  no `..`, 50 MB cap. Auth: standard Bearer.
- `200` image bytes with correct `Content-Type`; `404 not_found` when no
  source can produce the file; `400 bad_request` for disallowed paths/types.
- Additive (2026-12-12): when a host that may have the file has not answered
  (its link is down, the read ran out of time), the `404` also carries the
  header `X-Walnut-Retry: host-away`; the status and the body are unchanged.
  A `404` without it means no source has the file. The feed frame
  `pictures-may-load` `{session_id}` on `GET /api/v1/events` then says when
  the pictures of that session that did not load may be asked for again (one
  came, the host is asked once more, its link is back; on a cloud companion:
  that host's bridge is back). A client should also ask again a few times on
  a clock of its own: a frame can be missed. On the primary the picture is
  the one the web console's image route serves: one fetch and one copy for
  both.

### POST /api/v1/client-logs

Mobile apps push their structured log buffer for server-side debugging
(TestFlight builds can't be attached to with a debugger). Additive endpoint.

Body: `{ "device": "Example iPhone", "appVersion": "1.0.0", "os": "iOS 26",
"lines": [ { "ts", "level", "subsystem", "message", …meta } ] }`

- `200 { "ok": true, "received": N }` — lines appended as JSON-lines to
  `~/.local/state/open-walnut/logs/ios-client/<device>-<date>.log` on the receiving box
  (kept across reboots, 30 days and 1 GB at most; `/tmp/open-walnut/ios-client` links to it).
- `400 bad_request` — `lines` missing/empty. `413 too_large` — per-device/day
  quota (64 MB) exhausted.
- Max 5000 lines per call; each line is stamped with `device`/`appVersion`/`os`.

### POST /api/v1/time/heartbeats (additive, 2026-08) — bank human time

The phone banks closed attention windows into the SAME time-tracking store the web console feeds, so one day's total covers both screens.

Body: `{ "samples": [ { "id"?, "ts", "durationMs", "kind", "taskId"?, "sessionId"?, "source"? } ] }`

- `ts`: ISO timestamp of the window's START. `durationMs`: its length (clamped at 10 min per sample; a non-positive or non-finite value drops that sample).
- `kind`: `session` | `triage` | `chat`. The `agent` lane is derived server-side and is never accepted from a client.
- `taskId` optional. `sessionId` optional: when a sample names a session but no task, the SERVER resolves the task from the session (the client is never the authority on that mapping).
- `source` optional, `web` | `ios`. On this endpoint an absent (or unrecognized) value means `ios`, since v1 is the mobile contract; an explicit `web` is honored. Absent `source` in the STORE always means web, which is what keeps every day file written before this field intact.
- `id` optional but STRONGLY recommended: a client-minted dedupe key, `<installId>-<seq>`, at most 64 chars of `[A-Za-z0-9._:-]` (must start alphanumeric). The server remembers accepted ids and skips a repeat, which is what makes retrying safe: every ack can be lost (a suspended background flush, a client-side timeout, a dropped connection), so a batch WILL arrive twice. A sample without an id is banked on every delivery, so a client that omits it double counts its own time on any retry. The id is never persisted: it does not appear in the stored record or in `/api/time/*` output. An id that fails the charset/length rule is ignored (the sample still banks, it just cannot be deduped).
- At most **200** samples per call. Anything past the 200th is DISCARDED and the call still answers `204`, so a client must send batches of at most 200 and keep the rest queued; the iOS queue's `maxBatch` is pinned to this number by a cross-language ratchet test.

Responses:

| Status | Meaning |
|---|---|
| `204` | The samples reached the primary's day file. Also the answer for an empty batch or one with nothing usable in it: telemetry never errors for junk, and asking a client to retry a sample that can never be accepted just loops, so "banked" and "dropped as invalid" are deliberately indistinguishable. |
| `503 { "error": { "code": "primary_unreachable", "message": "…" } }` | Nothing was persisted; keep the batch queued and retry. Emitted by BOTH boxes: on a REPLICA when the relay could not be served (bridge down, the primary's server down, or a primary that predates the action, which self-heals on its next deploy), and on the PRIMARY when the fold landed but the day-file write did not (a full or unwritable data dir, or a write still unfinished after 1s). One code for both, because they mean the same thing to a client. No failure here is ever a 4xx: that would make the client throw the samples away. |

REPLICA behavior (Class B relay, and NOT `501` like the internal `/api/time` family): the phone mostly talks to the cloud companion, so the batch is relayed to the primary over the existing `session.control` bridge lane (`server.time.heartbeats`) with a 10s budget. The primary is also the only box allowed to VALIDATE a batch, because a record's day key is the local day of its `ts` on whichever box sanitizes it: the replica runs UTC, so a replica-side bank would file the user's evening under tomorrow. The replica only bounds what crosses the bridge (sample count, the known fields, id sizes), since one oversized frame closes the socket every in-flight request shares.

**The day a sample lands on is the PRIMARY's local day**, computed from `ts` in the Mac's timezone. A phone in another timezone therefore files its time under the Mac's calendar day, which is the intended behavior (the panel answers "my Tuesday" for the box the user's data lives on). Near midnight the phone and the Mac can disagree about which day a window belongs to.

Where it shows up: `GET /api/time/summary` (web console). A day carries `iosMs` and the window carries `totalIosMs` when phone time is present (both omitted at zero). Per-task rows aggregate ACROSS sources: "time on this task" is one number and must not depend on which screen the user held.

### Apple Health (additive, 2026-09): `/health/sync`, `/health/status`, `/health/settings`, `/health/data`

The iPhone reads HealthKit itself and keeps the PRIMARY up to date, with nothing for the user to send; the PRIMARY keeps it in `~/.open-walnut/health/personal-apple-health.sqlite`. Walnut never sends the raw samples or that store off the Mac: git-sync ignores the directory, the S3 backup and test-server snapshots exclude it, logs carry counts only, and no route, op or relay serves them to a caller that is not on this Mac (the rule below). What an agent writes ABOUT the data (a chat reply, an inbox letter) is ordinary Walnut content and syncs like any other letter; the shipped routines are off by default and summarize rather than dump series. All four endpoints are Class B relays on a REPLICA (`server.health.sync|status|settings|delete` over `session.control`, 10s budget), and the replica stores nothing. The primary answers those relay actions only when they arrive through its own daemon (`__local__`, the one the replica's bridge uses), never through a remote exec host's daemon.

**Rule: health data is only available to callers on this Mac.** "On this Mac" is the caller's ORIGIN, not the socket. The server reaches its own API over loopback on behalf of callers that are elsewhere (an op that a remote host's session runs through the gateway, an action card clicked on a paired phone, a cloud bridge relay), and every such self-call carries `x-walnut-origin`: `__local__`, `host:<hostKey>`, or `remote-http` (a device token, an API key, or the bridge). Only server code writes it, and it can only lower trust: a loopback request is local only when it sends no such header or `__local__`, and a request from off this machine is `remote-http` whatever it sends. On the primary:

- `/api/v1/health/*` (sync, status, settings, data) answers this Mac and a paired phone's device token only. An API key gets `403 forbidden` (`message: "Apple Health accepts only this Mac and a paired phone's device token. An API key cannot read or change it."`), on a cloud replica as well; a daemon machine token is refused with `401 token_refused` before any route, as everywhere. A self-call made for a caller off this Mac gets `403 forbidden` too. Both refusals use the v1 error shape.
- `/api/health/*` (the agent reads) answers only a caller whose origin is this Mac. Everyone else gets `403 forbidden` with `message: "Health data is only available to sessions on this Mac"`, including a caller holding a valid device token or API key.
- The health ops (`health_*`, `day_review`) run only for a caller on this Mac, whatever the entry point: the gateway, `POST /api/v1/actions/invoke`, the plugin op route and its bridge relay, or another op calling them.
- `POST /api/v1/actions/invoke` refuses any `remote: 'deny'` or `localHostGateway` op with `403 local_only` unless the request comes from this Mac.
- The `api` passthrough, for a caller off this Mac, refuses every health path and every route that a `remote: 'deny'` op binds or declares (for example `DELETE /api/tasks/:id`, legacy or v1), after resolving dot segments, percent escapes, case, repeated slashes and a trailing slash. The set is read from the op registry, not kept by hand.
- A plugin's HTTP route runs for whoever requested it. An op it calls and a request it sends back to this server (`walnut.http.fetch` to a loopback name) carry that requester's origin, so a paired phone cannot read health through a plugin's route either.
- A trigger check is a command, and on this Mac it is a local caller. So a session on another exec host may test, arm or change a check only on its own host (`host` = its alias; with no host, `trigger_test` and `trigger_create` with `session: "this"` use the calling session's host, and anything else means this Mac). A check on this Mac or on a third host is refused before any daemon is asked, from `trigger_test`, `trigger_create`, `POST /routines/check-test`, `POST /routines/trigger`, `POST /routines` and a `PATCH /routines/:id` that changes a check's command, cwd or host (legacy `/api/routines` and `/api/cron` too). The REST routes answer `403`: v1 with `{ "error": { "code": "forbidden", "message" } }`, the legacy routes with `{ "error": message }`. `POST /api/v1/actions/invoke` answers `200` with `{ "ok": false, "error": { "code": "op_failed", "message" } }`. On the gateway, the named op and the `api` passthrough fail with code `internal`. Each entry point gives the same message. For a session on another host it names that session's own host; for a caller that cannot be identified it names no host.

A paired device or an API key can already start work on this Mac (a coding session, or a trigger check), so for those two the health rules only keep a script from reading health by accident.

- A daemon relays `session.control` actions (every `server.*` action and every session control) only for the Mac's own daemon, which is the path the cloud replica's bridge uses. A remote exec host's daemon gets `forbidden` for all of them, so a process on that host cannot run a routine, a check command, a chat turn, a task write or a letter through its daemon. A session there still reaches Walnut through the gateway (`walnut tools call`), which keeps each op's own remote policy.

What the rule does not cover: a session on a host you connect to Walnut can still, through ordinary ops on the gateway, start a session on this Mac (`task_create` or `task_start` naming this Mac, a task in a project whose default host is this Mac, or a routine whose agent runs here) and read files here through the `api` passthrough to the Files routes. Those reach every file on this Mac, the health store included. Connect only hosts you trust as much as the Mac itself.

`POST /api/v1/health/sync`, one type (raw) or one metric (buckets) per call. Catalog names below; every other HealthKit type uses a generic name (next list):

```json
{ "storeId": "hs-…", "device": { "installId": "…", "model": "iPhone", "os": "iOS 26" }, "tz": "UTC",
  "kind": "raw", "type": "sleep",
  "samples": [ { "uuid": "…", "start": "<ISO-8601 with offset>", "end": "<ISO-8601 with offset>", "code": 0,
                 "source": { "bundleId": "com.example.…", "name": "<source name>" }, "device": "<device name>", "tz": "…", "meta": { "userEntered": true } } ],
  "deleted": [ "uuid", "…" ],
  "resync": { "phase": "begin", "windowStart": "<ISO-8601 with offset>", "generation": 1 },
  "preferredUnits": { "temperature": "degF", "distance": "mi", "energy": "kcal" } }
```

- `kind: "buckets"` carries `metric` and `buckets: [ { "start", "intervalSec": 300|3600|86400, "sum"|"avg", "min", "max", "count" } ]` (HealthKit statistics, already merged by the Health app).
- Instants are ISO-8601 with an offset (or epoch ms). Each sample's local date is computed in ITS OWN `tz` (else the batch `tz`), never the Mac's, and durations come from instants, so DST nights are their real length. A sleep sample belongs to the night of wake date D when its END falls in (D-1 18:00, D 18:00] of its own zone: one ending at exactly 18:00 is still D's.
- Values arrive in ONE canonical unit per metric and are stored as sent: count/min (heart rate, resting, walking, respiratory rate), ms (`hrv_sdnn`), % 0 to 100 (`spo2`), degC (`wrist_temp`), count (`steps`), m (`distance`), kcal (energy), min (exercise, stand, daylight, mindful, workout), dBASPL (audio), mL/(kg·min) (`vo2max`). Sleep uses the HKCategoryValueSleepAnalysis codes: inBed 0, asleepUnspecified 1, awake 2, asleepCore 3, asleepDeep 4, asleepREM 5. `GET /health/status` lists every accepted type under `supported`; a client must not send anything else.
- Caps: at most **500** items (samples + deleted + buckets) and **192 KB** serialized per call (`HEALTH_MAX_ITEMS_PER_SYNC`, `HEALTH_MAX_SYNC_BYTES` in `src/core/health/catalog.ts`). Over either cap answers `413 too_large` with `maxItems` and `maxBytes`: split the batch, keep the data.
- Raw rows are insert-or-ignore by `uuid` (a batch posted twice is a no-op); a `deleted` uuid removes its row; buckets are replaced by `(metric, start, intervalSec)`.
- Resync is mark and sweep per type or metric: `begin` marks every stored row at or after `windowStart` with `generation`, a re-sent row clears its mark, and `end` (same generation) deletes the rows still marked. Without an `end` nothing is swept; a new `begin` replaces an unfinished one. The answer echoes `resync: { phase, generation, marked | swept, stale? }`; `stale: true` means the `end` did not match the open resync and nothing was swept.
- An item that fails validation is dropped and counted in `rejected`; retrying it cannot help. A type the server does not support answers `unsupported: true` with every item rejected: do NOT advance that type's anchor.

Generic types (additive, 2026-10): every HealthKit type outside the catalog, under a name the server does not interpret (`HEALTH_MAX_TYPE_LENGTH`, `GENERIC_*` in `src/core/health/catalog.ts`). A server that understands them says so in `GET /health/status` (`supported.generic`); an older one answers `unsupported: true`.

- Names: `q.<Suffix>` = `HKQuantityTypeIdentifier<Suffix>` (`q.BodyMass`, `q.BloodPressureSystolic`, `q.DietaryProtein`), `c.<Suffix>` = `HKCategoryTypeIdentifier<Suffix>` (`c.MenstrualFlow`, `c.Headache`, `c.HighHeartRateEvent`), `x.<Name>` for other kinds: `x.Electrocardiogram`, `x.GAD7`, `x.PHQ9`, and the characteristics `x.BiologicalSex`, `x.BloodType`, `x.DateOfBirth`, `x.FitzpatrickSkinType`, `x.WheelchairUse`, `x.ActivityMoveMode`. A name matches `^[qcx]\.[A-Z][A-Za-z0-9]{1,62}$` and is at most 64 characters; a longer one is unsupported, never cut. A generic name for a type the catalog already stores (`supported.generic.covered`: `q.HeartRate`, `q.StepCount`, `c.SleepAnalysis`, …, 19 names) answers `unsupported: true`, so nothing is stored twice.
- Raw items have the catalog shape (`uuid`, `start`, `end`, `source`, `device`, `tz`, `meta`) with `value` and/or `code`, at least one: `value` finite with \|value\| ≤ 1e9, `code` an integer 0 to 99,999,999. There are no per-type ranges. A zero-length span (`start` equal to `end`) is fine; a long span is too (the 2-day limit is for catalog types: Walking Steadiness is one sample a week); a characteristic's times only say when the phone read it (any pair inside the plausible window). Codes are HealthKit raw values: the `HKCategoryValue…` of a category type; for `x.Electrocardiogram` the `HKElectrocardiogram.Classification` raw value with `value` = average heart rate in count/min; for `x.GAD7` / `x.PHQ9` the score; for a characteristic its HealthKit enum raw value, with `x.DateOfBirth` as `yyyymmdd`.
- A characteristic re-sent under the same `uuid` REPLACES its row (a current value, not a sample): give each one a stable uuid such as `characteristic-BloodType`. Every other type stays insert-or-ignore by `uuid`.
- Batch-level `unit` (`^[A-Za-z0-9%/()*·._ ^-]{1,32}$`, HealthKit unit syntax: `kg`, `mg/dL`, `count/min`): REQUIRED on every `q.` call, raw or buckets; optional on `c.` / `x.`; ignored on catalog calls. Buckets (`kind: "buckets"`, `q.` only, any of the catalog intervals) also need batch-level `agg`: `sum` (cumulative, e.g. `q.FlightsClimbed`, `q.DietaryEnergyConsumed`) or `avg` (discrete); every bucket must carry the field `agg` names, each value with \|v\| ≤ 1e9. A generic call missing a field it needs (or with a malformed one) stores nothing and answers `refused: { field: "unit" | "agg", message }` with every item counted in `rejected`: a client bug, keep the anchor.
- Pinning: the first `unit` stored for a generic type is pinned (meta `unit:<type>`), and so is the first `agg` of its buckets (`agg:<type>`). A later call with a different one stores nothing, skips any `resync` in it (its `end` would sweep every row) and answers `200` with `unitMismatch: { type, field: "unit" | "agg", stored, sent }`; its items are NOT counted in `rejected`, and its `deleted` uuids still apply. Keep the anchor and send the data again in the stored unit.
- Every generic type belongs to the category `other` (settings and `DELETE /health/data`). A generic sync changes no derived night or day; it still announces `health:ingested` with its type and dates.

Recordings (additive, 2026-10): HealthKit objects made of many points, under `s.` names the server interprets (`src/core/health/series-catalog.ts`). A server that stores them lists them in `GET /health/status` (`supported.series: { types: ["s.Audiogram","s.HeartbeatSeries","s.WorkoutRoute"], maxPointsPerChunk: {…}, maxChunks: {…} }`) and the phone sends one only to such a server. An older server answers an `s.` call `unsupported: true` (it is not a generic name), so the phone keeps its anchor; a generic `x.` name was not used on purpose, because an older server would have stored the times, dropped the points and answered `200`.

- Types and point columns: `s.Audiogram` (category `audio`) `[frequencyHz, leftDbHL|null, rightDbHL|null]`, at most 64 points, one chunk; `s.HeartbeatSeries` (`heart`) `[offsetMs, precededByGap 0|1]`; `s.WorkoutRoute` (`workouts`) `[offsetMs, lat, lon, altitudeM|null, hAccuracyM|null, speedMps|null]`. `offsetMs` counts from the object's `start` and may not pass its `end` by more than 1 s.
- Items go in `samples` of a `kind: "raw"` call with `uuid`, `start`, `end`, `source`, `device`, `tz`, plus `chunk` (0-based), `chunks` and `points`. A long object is sent as several items under one `uuid` (at most 2000 points per chunk; at most 20 chunks for a heartbeat series and 100 for a route, also listed in `supported.series.maxChunks`; the phone thins a longer route evenly before it chunks it), in as many calls as the caps need; each chunk counts as one item toward the 500-item cap. A chunk with any junk point is dropped whole and counted in `rejected`. No `unit`, no `resync`.
- Chunks are insert-or-ignore by `(uuid, chunk)`. A chunk naming a different `chunks` than the stored object replaces the object. Once every chunk is stored the object is complete: its summary is computed then, and the call answers `completed: <n>`. A `deleted` uuid removes the object and its chunks, also while paused. They live in their own tables (`series`, `series_chunks`), never in `samples`; a category delete removes the recordings of that category, and a full delete removes them with the file.
- `health_status` always lists the three in `types` (with `lastSampleAt`, null until one arrives) and keeps them out of `coverage`.
- A replica relays them only when it carries `seriesTypes: true` on the relay call (beside `genericTypes`); an unstamped relay, which would have kept no point, gets a status without `supported.series` and an `s.` sync answered `unsupported`.

| Status | Meaning |
|---|---|
| `200 { accepted, inserted, deleted, storeId, paused, rejected?, unsupported?, categoryDisabled?, unitMismatch?, refused?, resync? }` | The SQLite transaction committed. `paused: true` means nothing new was stored (deletions still apply); `categoryDisabled: true` means that category is switched off in settings. The phone may forget the batch, except after `unsupported`, `unitMismatch` or `refused`: keep that anchor. |
| `409 store_mismatch` + `storeId` | The data was deleted and the store re-created. Clear every anchor and resync under the new `storeId`. |
| `413 too_large` | Over the per-call caps: split it. |
| `503 primary_unreachable` | Nothing stored. Keep the batch queued and retry. |

`GET /api/v1/health/status` → `{ connected, paused, storeId, lastUploadAt, coverage: { from, to }, types: [ { type, category, enabled, lastSampleAt, state: ok|stale|unknown_or_denied } ], sources, sleepSourceOrder, categories, units, preferredUnits, tz, devices, supported: { raw, buckets, generic: { prefixes: ["q","c","x"], maxTypeLength: 64, bucketPrefixes: ["q"], covered: [...] } } }`. `connected` is false once nothing has synced for 3 days; `lastUploadAt` is the last sync (the field name is frozen). `unknown_or_denied` means no sample in 14 days: iOS never tells an app about a denied read. Every stored generic type adds `{ type, category: "other", enabled, lastSampleAt, firstSampleAt, state: "ok", unit, kind: raw|buckets|both, agg? }` (listed only when it has rows, so never `stale`), and `units` carries its pinned unit. No per-type row count: status reads by index seeks only (it runs on every health question), and a count walks every row.

`PUT /api/v1/health/settings` with any of `{ "paused": bool, "sleepSourceOrder": [bundleId…] | null, "categories": ["sleep","heart","activity","vitals","workouts","mind","audio","other"], "preferredUnits": {…} }` → the settings view. A category list saved before `other` existed leaves `other` on. `sleepSourceOrder` overrides the default sleep source priority. The default follows Apple's Health doc (support.apple.com/108779, 2026-09-14: "When you add a new data source, it appears above all apps and devices that contribute data in Health"): manual entries first, then every source newest-added first, across devices and apps. HealthKit does not expose when a source was added, so Walnut uses the first time it saw the source (`sources[].firstSeenAt` in status), then the later first sample. Invalid shapes answer `400 bad_request`.

`DELETE /api/v1/health/data` with optional `{ "categories": [...] }` → `{ deleted: "all" | [...], storeId, paused: true, removed }`. Deleting `other` removes every generic row with its unit and agg pins. Any delete rotates the `storeId` and pauses syncing, so the phone's next sync answers `409 store_mismatch` instead of silently refilling what was removed. A full delete removes the database file itself.

Agent reads live on the primary's internal routes (`GET /api/health/status|sleep|daily|series|samples|recordings`, callers on this Mac only, 501 on a replica) behind the `health_status`, `health_sleep`, `health_daily`, `health_series`, `health_samples`, `health_recordings` and `day_review` ops. `health_recordings` (`GET /api/health/recordings?type=s.…&id=&from=&to=&limit=`, limit 1 to 200, default 50) lists one recording type newest first, each `{ id, start, end, source, device, tz, complete, summary, workout? }` (a route names the workout whose span holds its middle); with `id` it returns that object's `columns` and `points`, a route thinned evenly to 2000 points (`thinned: { from, to }`). `health_series` takes a catalog metric or any `q.` type (raw samples fold to avg/min/max plus sum, buckets by the pinned `agg`; a covered name reads its catalog metric). `health_samples` (`GET /api/health/samples?type=&from=&to=&limit=`, limit 1 to 500, default 100, window at most 90 days, default the 90 days ending today) returns one raw type's rows newest first: `{ type, unit, tz, from, to, rows: [ { start, end, value, code, unit, source, device, tz, meta } ], truncated }`; a characteristic ignores the window. `day_review` takes `connected` from `health_status`, so a phone that stopped syncing reads as not connected with the date of its last sync, not as missing data. A session on the Mac itself may call them; every other caller is refused (the rule above). A sleep night reads `status: ok`, `in_bed_only` (In Bed samples only, as an iPhone without an Apple Watch records: bedtime, wake and `inBedMin` from the in-bed span, `asleepMin` null, plus a `caveat`), `no_main_night` (naps only) or `missing`. Sleep pieces form one night unless 60 min or more between them has no awake or in-bed record from the same source; recorded awake time inside the night counts as awake. Sleep split off that way but ending on the same wake date within 3 h of the night is reported, never joined: the night carries `unrecordedGaps: [ { side: before|after, start, end, min, unrecordedMin, otherSleepMin } ]` and a `caveat`, and that sleep stays under `naps`. Nothing in the samples tells a real wake from a recording gap (a flat Watch battery), and Apple documents no rule for joining across one, so the agent is told to say the recording has a gap rather than state that night's wake time as fact.

### Places (additive, 2026-10): `/places/sync`, `/places/status`, `/places/data`

Places is off until the user turns it on in the iPhone app (Settings, Places). From then on, and only from then on, iOS visit monitoring tells the app when the user arrives somewhere and leaves (it needs location access set to Always; iOS keeps its own location history to itself, so nothing earlier exists). The app looks up a name for each spot with Apple's geocoder and keeps the PRIMARY up to date; the PRIMARY keeps the visits in `~/.open-walnut/places/places.sqlite`. Same privacy rules as Apple Health: git-sync, the S3 backup and test-server snapshots exclude the directory, logs carry counts only (never a coordinate or a name), and every route and op is for callers on this Mac only, judged by origin (`/api/places/*` and `/api/v1/places/*` in any spelling are refused for a self-call made for someone off this Mac, with "Places data is only available to sessions on this Mac"). On a REPLICA every endpoint is a Class B relay (`server.places.sync|status|delete` over `session.control`, 10s budget) and the replica stores nothing. An API key is refused (`403`): this Mac or a paired device token only.

`POST /api/v1/places/sync` with `{ "tz": "<IANA zone>", "state": { "enabled": bool, "access": "always"|"when_in_use"|"denied"|"not_determined"|"restricted" }, "visits": [ { "id", "arrival"?, "departure"?, "lat", "lon", "accuracyM"?, "name"?, "address"? } ] }` → `{ accepted, inserted, updated, rejected }`. One visit arrives up to three times under the id the phone keeps (on arrival with no `departure`, on departure, and once its name is known); each is an upsert that never loses a field already stored. `arrival`/`departure` are ISO-8601 instants (either may be missing, not both; arrival ≤ departure); every visit in a call is read in that call's `tz`. An invalid item is counted in `rejected` and skipped. `state` alone (no visits) records where Places stands on the phone; a phone that never turned Places on leaves no store behind. At most 200 visits and 200 KB per call, else `413 too_large` (split). `503 primary_unreachable`: nothing stored, keep the visits queued. A Mac without this route answers `404`, and the phone keeps its queue.

`GET /api/v1/places/status` → `{ recording, phone: { enabled, access, reportedAt }, visitCount, firstVisitAt, lastVisitAt, lastUploadAt, tz, message? }`. `recording` is true when the phone has Places on with Always.

`DELETE /api/v1/places/data` → `{ removed }`: deletes the database file and its WAL files. The phone forgets its own copy and turns Places off.

Agent reads live on the primary's internal routes (`GET /api/places/status`, `GET /api/places/visits?last_days=&from=&to=&place=&limit=`, callers on this Mac only, 501 on a replica) behind the `places_status` and `places_visits` ops (skill `walnut-places`). Visits come back oldest first with local times in the zone of the visit, `durationMin`, and a `status` of `ended`, `ongoing` (the latest visit while the phone records: still there) or `departure_unknown` (iOS never reported the departure, and a later visit exists or recording stopped: no length is made up); `places` groups the same visits by name or within 150 m. At most 90 days per read. Every read carries a `message` for the agent when Places is off, lacks Always, or the phone has not checked in for 7 days (the phone checks in at least daily while it is used).

### Instance identity and routes (additive, 2026-09): `/instance`, `/routes`, tailnet direct access

A paired phone can reach the same Walnut at several addresses: the Mac on the Wi-Fi, the Mac over a tailnet (Tailscale, Headscale or Netbird, all in `100.64.0.0/10`), and the cloud companion. These two endpoints tell it which addresses its token works at, and let it check that an address leads to the box it expects.

`GET /api/v1/instance` needs no token, in both modes, and is GET only → `{ "instance": "<32 hex>", "mode": "LIVE" | "REPLICA" }` and nothing else. The id is 16 random bytes minted once per box and kept in that box's `auth.json` (machine-local, never synced), so it survives restarts and never moves to another box.

`GET /api/v1/routes` (device token) → `{ "routes": [ { "kind": "lan" | "tailnet" | "cloud", "origin": "http://192.168.1.20:3456", "label": "This network (Wi-Fi)", "instance": "<32 hex>" } ], "device": "<this pairing's name>" | null }`, best first (`lan`, `tailnet`, `cloud`). `instance` is the id of the box behind that origin; compare it with `/instance` there before trusting an address. Asking also makes the caller's token work on the other box ("adoption"): the box the phone is paired with copies the pairing's sha256 hash, never the token, into the other box's registry.

- On the primary: `lan` and `tailnet` on the port the request came in on, plus `cloud` once the companion has adopted the pairing.
- On a replica: `cloud` (this box), plus the primary's `lan` and `tailnet` once the primary has adopted the pairing over the bridge (`server.devices.adopt`). The replica waits 1.5 seconds at most for the primary; one that is slower or out of reach leaves its routes out of this answer, so a client keeps the ones it knows. The call goes on behind the answer: an ask in the minute after the primary did answer gets its routes.
- A caller with no device (an API key, the Mac's own console) gets the routes that need no adoption.
- Walnut Connect (additive, 2026-11, experiment `walnut_connect`, [Walnut Connect](./walnut-connect.md)): on the primary, while it runs, the list also carries `{ "kind": "connect", "origin": "walnut-connect://<Mac network id>", "label": "Walnut Connect", "instance": "<32 hex>", "connect": { "id": "<64 hex>", "relayMode": "public" | "custom" | "none", "relays": ["https://..."], "relayRoots"?: ["<PEM>"], "addrs": ["ip:port"] } }` after the direct routes, and the answer carries `connectEndpoint`: the network id the caller's pairing has (`null`: none yet). When Walnut Connect is off for sure (the experiment or the host network), the primary's answer carries `connectOff: true` instead, and the app drops a stored connect route; a route missing for a passing reason carries neither. The app dials it through its own `127.0.0.1` port; a client that does not know the kind skips it. `POST /api/v1/connect/register { "endpoint": "<64 hex>" }` (a phone's device token) sets the caller's own id → `{ registered: true, endpoint, changed }`; `403 not_a_phone` for any other caller, `400 bad_endpoint`, `409 endpoint_taken` when another pairing has it, `404 not_here` on a replica. The console's pairing QR then also carries `&connect=<base64url JSON {k, id, m, r, i}>` (the phone's key, the Mac's id, relay mode, relays, instance).
- Anything failing on the far side (no companion, a companion or primary on an older build, the bridge offline) leaves that route out. The answer is still `200`; ask again later.
- On the primary the answer also carries `tailscale: { installed, running, dnsName? }` (the same summary as the console's `GET /api/devices/tailscale`: `installed` = the Tailscale CLI is found, `running` = its backend runs, or with no answer from the CLI, this Mac has a tailnet address anyway), so the app can tell "set up Tailscale on your Mac first" from "install Tailscale on this phone". A replica forwards the summary the primary put in its adopt reply (`server.devices.adopt` over the bridge), so a phone that only reaches the cloud still gets it. Absent while the first check of the CLI is still running, when the primary did not answer in time or the bridge is down, and from a primary older than the field; treat a missing field as "no guidance".

Removing or re-pairing a device on either box removes its copy on the other one (`POST /api/devices/unadopt`, or `server.devices.revoke-by-hash` from a replica), in the background, so a revoked token stops working everywhere. The removal is written to a queue on disk before the pairing goes, so a restart does not lose it: the running server asks again every minute (and when the bridge connects) until the other box confirms, for 7 days, then drops it with an error in the log. A revoke made with the `walnut device` CLI takes the same queue: the CLI tries once, and the running server finishes what is left. The pairing that owns a companion's machine credentials (the Mac itself) is never copied or removed this way.

Box-to-box endpoints behind this (device token; a phone gets `403 phone_cannot_pair`; flat `{ error, code }` errors like the rest of `/api/devices`): `POST /api/devices/adopt` with `{ name, token_hash, id?, platform?, info? }` → `{ name, instance, adopted }`. A hash revoked on either box is refused for good (`400 bad_request`), also when its removal arrived here before the copy did. The same hash again answers `adopted: false` and changes nothing; a name already taken by another pairing gets the first free `name-2`, `name-3` and so on, and an existing record is never replaced. `POST /api/devices/unadopt` with `{ token_hash }` → `{ name, instance, revoked, refused }`. `revoked: true` with the removed pairing's `name`: done. `name: null, revoked: false, refused: false`: nothing here has that hash, and it is recorded as revoked, so a copy that arrives later is refused: done too. `name: null, revoked: false, refused: true`: not done, ask again (this box keeps that pairing, or it could not remove it or record the hash, for example because `auth.json` could not be written or read).

Pairing a phone for the tailnet: `GET /api/devices` lists a `tailnet` entry in `targets` when this Mac has a tailnet address (`{ kind: "tailnet", origin: "http://100.x.y.z:3456", label: "Tailscale (anywhere this machine is on)" }`, or `Tailnet …` when the Tailscale CLI is not installed), and carries `tailscale: { installed, running, dnsName? }` for an install hint. The field is absent on a replica and while the first check of the CLI is still running. `POST /api/devices` with `target: "tailnet"` puts that origin in the QR's `server=`. Browser pages on a tailnet origin (a `100.64.0.0/10` address or a `*.ts.net` name) get the same CORS grant as private LAN origins; every request from them still needs a device token.

## Offline write matrix (REPLICA behavior contract, 2026-08)

This section is the contract the iOS optimistic-mutation layer relies on. It answers, per mutation family: what happens on the cloud REPLICA, what happens while the Mac (primary) is unreachable, and how the two stores converge afterward. General model:

- **Class A (local-store + outbox)**: the replica has a real local task store: an exact copy of the primary's (docs/plan/walnut-control-plane.md "The companion's copy of the tasks"; an older primary seeds it from the pushed projection instead). The mutation applies to that store, the route answers from it immediately, and a background op rides the `server.tasks.apply` bridge RPC to the primary; when the bridge is down the op banks in a durable disk queue (`cache/task-queue/`) and drains on reconnect, on the next successful RPC, and on a 60s sweep. Mac asleep or offline never blocks or fails the write.
- **Class B (synchronous relay)**: the mutation acts on state only the primary owns (a live CLI process, the cron engine, a registry with no write-back lane). The route relays over the bridge and waits; bridge down is an honest `503 bridge_offline`.
- **Class B+ (fast-accept relay)**: like B, but the payload is pure metadata the primary applies unconditionally, so when the bridge is down the intent is persisted in a durable queue (`cache/control-queue/`) and the route answers `200` with the optimistic row plus an additive `queued: true` marker.
- **Class C (refused on replica)**: `501 not_supported_cloud`.

Convergence rules (Class A):

- **Per-row LWW**: every op carries the row's `updated_at`; the primary skips an op older than its own row (a stale phone snapshot can never clobber a newer Mac edit). The projection import applies the same rule in the other direction. Later timestamp wins, both ways.
- **Field scoping (`touched`)**: an op names the fields the originating mutation actually set; the primary patches only those. Content the projection never ships to the replica (`description`, `note`, the full `summary`) can therefore never be blanked by an unrelated phone edit. A touched field absent from the snapshot is an explicit clear (e.g. unpin clears `pin_order`/`focus_tier`).
- **Note appends**: `POST /tasks/:id/notes` ships the appended entry (`append.note`); the primary concatenates onto its own note, so phone and Mac appends interleave without loss instead of last-writer-wins on the whole blob.
- **Order ops**: reorder (project rows) and pins-reorder carry the whole ordered id list with no per-row clock; latest arrival wins. After a replica-side reorder the projection import suppresses order-alignment for 15 minutes so a projection frame built before the primary applied it cannot re-impose the old order.
- **Deletes**: a replica delete leaves a 15-minute tombstone; the upsert-only projection import and the GET /tasks overlay both honor it, so a projection frame built pre-delete cannot resurrect the row. A delete the primary refuses (task has live sessions) is consumed, and the next projection push restores the row on the replica: the honest outcome.
- **Echo protection**: rows with a pending (queued, undelivered) op are skipped by the projection import, because the local write is newer than any projection by construction.
- **Duplicates/replays are safe**: ops are idempotent absolute snapshots with a replay-guard on `opId`; double delivery (RPC + queue flush) converges to the same state.

Per-family matrix:

| Mutation family | Replica behavior | Mac offline | Convergence |
|---|---|---|---|
| Task create (`POST /tasks`) | Class A: 201 with the created row from the local store | accepted; op queued | insert-by-same-id on the primary; project registry row auto-minted; primary recomputes `source` |
| Task PATCH (title/description/status/phase/wait_until/priority/due_date/start_date/end_date/project/tags/unread/watched_at/background_at) | Class A: 200 with the updated row | accepted; op queued | LWW + `touched` scoping; project move mints the registry row; status→phase derivation runs on the primary too. Both calendar dates are in the op update whitelist, and a `touched` date absent from the snapshot is the explicit clear, so a phone-side reschedule or "off the calendar" reaches the primary intact |
| Quick-parse (`POST /tasks/quick-parse`) | stateless LLM call on the replica's own credentials | works (no primary involved) | n/a |
| Task delete (single + batch) | Class A: 204 / per-task result | accepted; op queued | tombstone prevents projection resurrection; delete blocked by a live session is consumed (row comes back via projection) |
| Batch phase (`POST /tasks/batch/phase`) | Class A: 200 partial-success shape | accepted; one op per changed task | same as PATCH; COMPLETE additionally clears the pin fields |
| Complete (`POST /tasks/:id/complete`) | Class A: 200 | accepted; op queued | phase + auto-unpin travel as one scoped op; a later phone reopen (touched, human-vetted) un-completes the primary row |
| Notes append / note replace / description / summary (`/tasks/:id/notes`, `note`, `description`, `summary`) | Class A: 200 | accepted; op queued | append concatenates on the primary; replace/description/summary are `touched`-scoped LWW |
| Depends-on (`PUT /tasks/:id/depends-on`) | Class A: 200 (cycle-validated locally first) | accepted; op queued | re-validated on the primary (existence + cycles); a primary-side validation failure drops only that field |
| Tasks reorder (`PATCH /tasks/reorder`) | Class A: 200; local order updated | accepted; order op queued | whole-list, latest-arrival-wins; projection order alignment pauses 15 min after a local reorder |
| Focus pin / unpin (`POST`/`DELETE /focus/tasks/:id`) | Class A: 200 with `pinned_tasks` | accepted; op queued | pin fields travel as explicit sets/clears (`touched`) |
| Focus pins reorder (`PUT /focus/reorder`) | Class A: 200 full tier split | accepted; order op queued | `reorder-pins` op, latest-arrival-wins |
| Focus tier move (`PUT /focus/tasks/:id/tier`) | Class A: 200 | accepted; op queued | `focus_tier` scoped LWW; the custom-tier registry syncs replica-ward via the projection (`custom_tiers`), so replica-side validation matches the primary |
| Custom tier CRUD, task groups, project rename/delete | Class C: `501 not_supported_cloud` | n/a | registries are primary-owned with no write-back lane |
| Task detail readback (`GET /tasks/:id`) | local row; with a live bridge the primary's full row is fetched (5s budget) and served when not older than the local row | local row (description/note may be blank until the bridge returns) | read-only |
| Session PATCH (title / archived / human_note) | Class B+ fast-accept: synchronous relay first; bridge down → durable `cache/control-queue/` + `200 { session, queued: true }` | accepted and queued | drains on reconnect/60s sweep; primary validates at apply time (e.g. archive requires a stopped session); a rejection is dropped and the next projection push shows the truth |
| Session PATCH (`mode`) | Class B synchronous only | `503 bridge_offline` | mode reconfigures the live CLI (permission mode swap); only the primary can truthfully accept it |
| Session lifecycle: terminate / restart / retry / recheck / permission / execute-continue, model / effort / fork, session launch, messages into a session | Class B relays (messages ride their own durable `session.message` relay; see Session talk) | honest `503 bridge_offline` (messages: still accepted durably by the daemon lane when the daemon is reachable) | these act on a live process; fabricating acceptance would lie about the session's real state |
| Start a session for a task (`POST /tasks/:id/start`), send by handle (`POST /messages`) | Class C: `501 not_supported_cloud` | n/a | both need the primary's session-runner, daemons, and request ledger; the phone's own lanes are `POST /sessions` and `POST /sessions/:id/messages`, which relay over the bridge |
| Notes vault writes (create/update/delete, global notes, tag rename, folder/attachment deletes) | Class A-like: the vault is git-synced data; writes land locally | accepted | git-sync merge on reconnect; optimistic-lock hashes (`expectedHash`) protect against cross-box conflicts |
| Time heartbeats (`POST /time/heartbeats`) | Class B relay: `204` only once the primary persisted the batch | `503 primary_unreachable`, so the client keeps the batch queued and retries | the primary is the single writer AND the only box that may assign a sample's local day; nothing is ever banked on the replica. Retries are safe because the primary dedupes on each sample's `id` (exactly-once in the rollup; a known-failed day-file write is retried, so the disk is at-least-once) |
| Apple Health (`POST /health/sync`, `GET /health/status`, `PUT /health/settings`, `DELETE /health/data`) | Class B relay: `200` only once the primary's SQLite transaction committed; `409 store_mismatch` and `413 too_large` pass through unchanged | `503 primary_unreachable`, so the phone keeps the batch queued and retries | the primary is the single writer and the replica keeps nothing (no store, no queue). Retries are safe: raw rows dedupe by HealthKit `uuid`, buckets replace by key, and resync sweeps only on a matching `end` |

Freshness signals a client can rely on:

- `GET /api/v1/tasks` on a replica always reflects replica-local writes immediately (the response is built from the local store; the pushed projection only overlays rows the local store does not know). `syncedAt` still reports when the Mac's data last arrived: a stale `syncedAt` with fresh local writes means the Mac is asleep, not that the write was lost.
- The `GET /api/v1/events` feed emits `task-upsert` / `task-delete` for replica-local writes at write time (no round trip), and relays the primary's events when the bridge is up.

## curl examples

```bash
BASE=https://walnut.example.com/api/v1
TOK=<device token>
AUTH="Authorization: Bearer $TOK"

curl -s -H "$AUTH" $BASE/status
curl -s -H "$AUTH" "$BASE/conversations?limit=20"
CONV=$(curl -s -X POST -H "$AUTH" -H 'Content-Type: application/json' -d '{}' $BASE/conversations | jq -r .id)
curl -s -X POST -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"text":"hello walnut"}' $BASE/conversations/$CONV/messages
curl -sN -H "$AUTH" $BASE/conversations/$CONV/stream          # watch the turn stream
curl -s -H "$AUTH" "$BASE/conversations/$CONV/messages?limit=50"

curl -s -H "$AUTH" "$BASE/tasks?status=todo"

curl -s -H "$AUTH" $BASE/notes
curl -s -X POST -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"path":"Mobile/Test","content":"# Hi"}' $BASE/notes
curl -s -H "$AUTH" $BASE/notes/content/Mobile/Test
curl -s -X PUT -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"content":"# Hi v2","expectedHash":"<hash from GET>"}' $BASE/notes/content/Mobile/Test
curl -s -X DELETE -H "$AUTH" $BASE/notes/Mobile/Test
```

## iOS client notes

- **SSE parsing**: use `URLSession` with a streaming delegate (or an SSE
  library). Frames are `id:` / `event:` / `data:` lines terminated by a blank
  line; ignore lines starting with `:` (pings). Persist the last seen `id` and
  send it as `Last-Event-ID` on reconnect.
- **Send flow**: POST the message → on `202`, rely on the already-open SSE
  stream; on `409 turn_active`, disable the send button until `message-end`.
- **Offline edits (notes)**: keep `contentHash` with each cached note; PUT with
  `expectedHash`, and on `409` diff against `serverContent`.
