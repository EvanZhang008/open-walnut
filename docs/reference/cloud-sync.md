# Cloud Data Sync — git smart HTTP over 443

How the Mac (source of truth) syncs its data repo (`~/.open-walnut`) with the
cloud companion box. The companion's security group only allows 443/80, so
sync rides **git smart HTTP** through Caddy — no SSH.

```
Mac ~/.open-walnut  ──push/pull https://<domain>/git/data──▶  Caddy :443
                                                                 │
                                                    Walnut server 127.0.0.1:3456
                                                    /git/data (git http-backend CGI)
                                                                 │
                                            /var/lib/walnut/git/walnut-data.git (bare hub)
                                                                 │ post-receive hook
                                            /var/lib/walnut/.open-walnut (working tree)
```

- Server endpoint: `src/web/routes/git-http.ts` (cloud mode only). It spawns
  `git http-backend` per request; the bare repo lives in
  `WALNUT_GIT_HUB_DIR` (default `/var/lib/walnut/git`), repo name fixed
  `walnut-data.git`.
- Auth: a **device token** (same one the iOS app / API uses, from the claim
  flow in [`api-v1.md`](api-v1.md)). The endpoint accepts it as `Bearer` or as the
  **password** half of HTTP Basic — the git CLI's native scheme. The username
  is ignored (use anything, e.g. `walnut`).
- Pushes require `http.receivepack=true` on the hub repo —
  `scripts/cloud/setup.sh` sets it during bootstrap.

## Mac-side setup

**Primary path: let Walnut do it.** One-click cloud setup provisions the box,
waits for it to boot, claims it, and configures this remote for you — including
the `chmod 600` and the first verification push. Two entry points, one
resumable job behind both (`/api/cloud-setup`, driven by
`src/core/cloud-setup/job.ts`):

- **Settings → Cloud Companion** — the wizard.
- **Ask your Personal AI**: "set up my cloud companion" routes to the shipped
  `walnut-setup-cloud-companion` skill.

The job records WHERE it builds before it creates anything: the AWS account and
region, the gcloud project, the az subscription, or (Hetzner, whose API cannot
name a token's project) the id of the `walnut-cloud-fw` firewall it made there.
A job resumed after a crash or restart builds in that place or stops: gcloud and
az get `--project` / `--subscription` explicitly, so a changed default does not
move the box; an AWS deploy whose credentials now reach another account fails
with both account ids named; a Hetzner token that cannot see the recorded
firewall is refused and the job asks for a token from the original project. A
job record from a Walnut before this records its place on its next provision
(the place in force then, the only one left to know). Going back to such a
Walnut keeps the record readable, but that version ignores the recorded place
(and its REST view still shows the az subscription id).

The claim step is what mints the device token: the box boots holding a one-shot
setup token, and `POST /api/v1/setup/claim` trades it for the long-lived device
token that ends up in the remote URL below. After that, the only manual step
left is scanning the pairing QR for your phone.

The rest of this section is the **manual equivalent**, useful for a box you
provisioned yourself, for re-pointing an existing remote, or for understanding
what the automated path produced.

Add the cloud hub as a remote of the data repo, with the device token embedded
in the URL:

```bash
git -C ~/.open-walnut remote add cloud "https://walnut:<device-token>@<domain>/git/data"
chmod 600 ~/.open-walnut/.git/config   # token sits in this file — owner-only
```

The username half (`walnut`) is ignored by the server; the token is the
password half. This is the ONLY supported credential path for the sync:

- It works unattended — Walnut's auto-sync runs headless every 30s, so the
  credential must be readable without any prompt or keychain session.
- **Do NOT configure a credential helper (e.g. `osxkeychain`) for this repo.**
  Helpers add nothing here (the URL token always wins) but git still calls the
  helper's `store` action after every successful auth — on macOS that write
  triggers repeated "Keychain Not Found" dialogs from background sync
  processes that have no keychain session. Walnut's own git invocations
  neutralize helpers (`-c credential.helper=`) whenever the remote URL carries
  credentials, so a system-level helper (Xcode ships one) won't interfere.

The token never leaves the machine (`.git/config` is not synced) and is
revocable: if it ever leaks, revoke the device (`walnut device revoke <name>`)
and pair a new one.

## Day-to-day

```bash
git -C ~/.open-walnut push cloud main    # publish local data to the companion
git -C ~/.open-walnut pull cloud main    # pick up changes made on the companion
```

A push lands in the bare hub repo. A server that reads replica copies uses the
hub only as a private backup: its HTTP backend sets `WALNUT_HUB_SKIP_MATERIALIZE=1`
so the generated `post-receive` hook does not fetch into the old working tree.
The HTTP route upgrades that generated hook on existing installs, but leaves
custom hooks alone. A previous server version or a direct git push does not set
this variable, so the hook still fast-forwards the legacy working tree
(`/var/lib/walnut/.open-walnut`). No history is rewritten or deleted.

The disk monitor warns while at least 5 GiB separate the warning from the write
pause (10 GiB and 5 GiB free respectively, also subject to the percent gates).
These cards reach the primary server through the companion notification outbox,
not through git sync, and retire when space recovers. An interrupted legacy pull
must never be required for a copy-reading server to accept a backup push.
Maintenance still sweeps age-gated transfer debris from the retired working
tree, but does not gc it or expire its backup refs. Its unique history remains.

**The Human Inbox while the Mac is away.** Letters live on the Mac (an answer
has to reach the session that asked), so the companion asks the Mac first for
every inbox request. The inbox directory also rides this sync, and when the Mac
cannot be reached the companion answers the list and each letter from its own
copy, and takes read, pin and archive for later: they are stored under
`cache/human-inbox-queue/` (never synced) and replayed to the Mac when its bridge
reconnects, each with the moment the human made it, so a newer change on the Mac
(an agent's answer that made the letter unread again) wins over the replay.
A person's answers and replies are kept in the companion's journal
(`inbox-reply`, `inbox-reply-pictures`) and shown on the letter at once; the Mac
records and delivers each once when it drains. With the experiment
`replica_takeover` on, the Mac silent for 5 minutes and the companion leading
the host the letter's session runs on, a turn without pictures goes straight to
that session instead (`inbox-reply-direct`): the Mac then only records it on the
letter. The companion never writes into its copy of `human-inbox/`. Code:
`src/core/human-inbox/replica-state.ts`, `src/web/routes/human-inbox-replica.ts`,
`src/core/replica-takeover.ts`.

## Daemon bridge (live session talk)

Data sync (above) covers projections and notes. LIVE session interaction
(phone sends text into a running CLI session and streams its output) rides a
separate channel: each execution host's daemon dials OUT to the companion
over `wss://<domain>/bridge` and speaks its native RPC protocol there, so
sessions stay talkable while the Mac sleeps.

- **Zero config**: when the `cloud` git remote above exists, the Mac derives
  the bridge URL from it, mints a per-host **machine token** on the companion
  (`POST /api/devices` with `kind:"machine"`, using the remote's device
  token), and pushes `bridge.configure` to each daemon after its capability
  handshake (`src/providers/daemon-connection.ts`). The daemon persists
  `bridge.json` next to its registry and re-dials on its own after restarts.
- Machine tokens are scoped: valid ONLY for the `/bridge` upgrade, rejected
  on every REST route, `/ws`, and git-http. Revoke like any device
  (`walnut device revoke bridge-<host>`); the Mac re-mints on next connect.
- **Rotate one host's token** with `host_bridge_token_rotate <host>` (POST
  `/api/v1/hosts/:host/bridge-token/rotate`) when a daemon that is not ours dials with a copy of it
  (two daemons replacing each other on one alias, the companion logging `replaced` every second or
  two): the companion deletes the old token, the Mac mints a new one and pushes it only to its own
  links, and the other daemon gets 401 from then on. No ban and no other alias touched; refused up
  front when a new token could not be minted now. Code: `rotateBridgeToken` in
  `src/integrations/cloud-bridge-config.ts`, `src/core/hosts/host-bridge-token.ts`.
- Opt out / override in `config.yaml`:

```yaml
cloud_bridge:
  enabled: false        # or:
  url: wss://other.example.com/bridge
```

- Cloud-side registry: `src/web/ws/bridge-registry.ts` (one connection per
  host, newer dial replaces older). Phone-facing endpoints:
  `POST /api/v1/sessions/:id/messages` + `GET /api/v1/sessions/:id/stream`
  (see [`api-v1.md`](api-v1.md)). `GET /api/v1/status` lists live `bridgeHosts`.

### How the bridge carries load

Five rules keep one busy Mac and one busy phone from knocking the link over.

- **Bulk uploads do not ride the bridge.** The session list, the task list and
  transcript tails go to `POST /bridge/ingest` on the companion
  (`src/web/routes/bridge-ingest.ts`, client `src/core/cloud-ingest.ts`): short
  gzip HTTPS requests, authenticated with the Mac's own machine credential
  (`bridge-local`; every other credential gets 403). One request per list is in
  flight at a time, and while it runs only the newest copy waits; at most 2
  requests run at once, each with a 30s deadline. A failed request (network,
  timeout, 5xx) is retried by the next sweep and is never resent over the
  bridge. Only a companion without the route (404/405) or one that refuses the
  credential (401/403) gets the old path, the daemon's `mobile-event` over the
  bridge, for the next 10 minutes. Requests queued behind the cap when a
  refusal lands are not sent: on the companion each wrong token is a strike
  against the caller's IP (10 in 60s lock that IP out, the phone behind the
  same NAT included), so the lane spends at most 2 per rest. See "Why bulk
  uploads leave the bridge" below. A companion that reads its own copies of the
  Mac's sessions and model catalogs answers the session list `unread`; the Mac
  then sends it there on neither lane for 10 minutes, after which one push asks
  again (stage 2c of `docs/plan/walnut-companion-unified-replica.md`).

- **The daemon paces its uplink** (`src/providers/bridge-uplink-core.ts`, both
  daemon twins, capability `bridge-uplink-v1`). At most 1MB may be on the wire
  that the companion has not confirmed. Every `bridge-ping` frame is a marker
  with a `seq`; the companion answers each with a `ping` RPC carrying
  `ackSeq`, which confirms everything written before that marker. A companion
  that predates `ackSeq` answers each marker in order, which confirms the
  oldest one. A marker nobody confirms within 15s releases the window. No
  more than 64KB goes out between two markers: a marker goes before a frame
  that would carry the run past 64KB and after one that reaches it, and no
  chunk is larger than 64KB. On a busy link these answers are all the daemon
  hears, and its silence watchdog would otherwise tear a slow link down
  mid-transfer (two 256KB chunks per marker lost every link under about
  11KB/s, one 256KB chunk per marker under about 6KB/s; 64KB per marker
  holds down to about 1.5KB/s). Frames over 64KB are cut into
  `{ev:'chunk', cid, i, n, part}` envelopes once the companion asks for them
  with `bridge.peer {chunkBytes}` (it does so when the daemon's `hello` says
  `uplink: 1`); the companion asks for 64KB, and a daemon cuts a larger ask
  down to 64KB. Only a frame to a companion that never asks goes out whole,
  past the 64KB, alone. The `mobile-event` ack reports
  `relayed`, `queued`, `queuedBytes` and `connId`.
- **The Mac skips what the companion already has.** At write time and in the
  5-minute self-heal (which sends one push after another), a push is skipped
  when the same content already went over the same lane: the ingest route, or
  the same bridge connection (asked with the trusted `bridge.status` command).
  The content hash leaves out the envelope's `exportedAt`, because the
  exporters restamp an unchanged list. A new bridge connection sends everything
  again, and so does any push after one that did not clearly land (a failed
  request may still have been written). An unchanged list still reaches the
  companion at least every 10 minutes (it serves the list's `exportedAt` as the
  phone's "Synced X ago"), a transcript every 30: a skip is allowed only while
  the last delivery is younger than that bound minus one sweep interval (5 and
  25 minutes), so the next sweep always falls inside it.
- **The companion reads a session once.** Fresh transcript requests for one
  session share a single `read-history` call, reuse its result for 4s while no
  new transcript line arrived, and at most 2 such reads run against one host
  (`src/web/ws/bridge-read-history.ts`).
- **Phones hear about a real outage, not a redial.** `bridge-offline` goes to
  an open session page only after 6s of continuous absence, `bridge-online`
  only to a page that was told offline, and neither enters the replay buffer
  (`src/web/ws/bridge-presence.ts`). The session channel starts a fresh replay
  window at each turn start (`turn-start`), as the Mac's own stream does.

### Why bulk uploads leave the bridge

Field evidence, 2026-09-24 to 09-30, from the bridge monitor's close records,
the companion's own logs and the TLS terminator in front of it:

- Of 84 closes the far side sent (a reset or a close the Mac did not start),
  81 had at least 100KB written and not yet confirmed. Across the whole
  connection lifetime that much is in flight about 1% of the time. A large value at
  close usually means the task list was being sent.
- A close that matches a `socket closed` on the companion at the same moment,
  with no silence close, replacement or hello timeout there, was not made by
  the companion's app: the connection under it ended.
- `bad record MAC` in the TLS terminator's log means an upload was damaged on
  the way, after the sender encrypted it. A record that fails its MAC check
  ends the whole TLS connection, and git pushes over `/git/data` can fail the
  same way. Network equipment that damages some large TCP packets is one
  possible cause.

Pacing and chunking cannot fix damage in transit. What helps is fewer bytes on
the one connection whose loss costs everything at once, so uploads moved to
their own short requests: a damaged one costs one retry. The bridge keeps
RPCs, stream relays and presence, which are small.

Stream relays can still grow large: a phone that reads one long list again and
again through its companion sends many megabytes over the bridge, and each large
packet is a chance for damage. Two things limit that:

- **Small packets.** `scripts/cloud/small-packets.sh` (run by `setup.sh`) has the
  companion ask every sender over IPv4 for TCP segments of 1000 bytes (IPv6 is
  not covered: give a companion no AAAA record). The size is
  well below the usual one because a path that damages large packets can still
  damage them at 1220. The script says how to undo it.
- **Packed answers.** What the phone says it takes packed (`accept-encoding`)
  crosses on a relayed stream, the Mac packs the answer
  (`src/web/middleware/response-compression.ts`), and the companion passes the
  bytes on as they are. A call that goes as one `server.http` frame stays plain.

### Bridge connection logs

Counts and sizes only, never content. The daemon's lines are in its own log
(`daemon-<instance>.log`); the companion's are in its server log under
`subsystem=ws`. The `connId` is the same on both sides.

`bridge-conn-open` (daemon), once per connection:

| Field | Meaning |
|---|---|
| `connId` | `<daemon instance id>.<n>`, also sent in `hello` |
| `dialMs` | time from starting the dial to the socket opening |
| `wsClient` | the WebSocket client that dialed: `bun`, `ws` (the package) or `builtin` (a hand-written client), both only from the source daemon an older leader left on a host. Never Node's global WebSocket: it has no `terminate()`, so a link given up on stayed open. `ws` and `builtin` reset the TCP socket of a link they give up on, on ws:// and wss://. `bun` resets it on ws:// only: on wss:// Bun 1.3.9's `terminate()` leaves the link open too (CLOSING, no FIN, no RST): the old stream goes on while the path stays dead or slow, and ends with a FIN once the path carries it |

`bridge-conn-close` (daemon), once per connection that opened:

| Field | Meaning |
|---|---|
| `connId` | as above |
| `uptimeMs` | how long the connection was open |
| `code`, `reason`, `wasClean` | the WebSocket close; `code` is null and `reason` is `stopped` when the daemon shut the bridge down itself (reconfigure) |
| `lastError` | the last socket error, or why the daemon closed (`inbound silence (daemon closed)`, `uplink queue overflow (daemon closed)`) |
| `bytesIn`, `framesIn` | received from the companion |
| `bytesOut`, `framesOut` | written to the socket, markers and chunks included |
| `maxOutFrameBytes`, `maxOutFrameKind` | the biggest frame written and its `ev` (`chunk`, `mobile-event`, `reply` for an RPC answer) |
| `bufferedAmountPeak` | the most bytes ever unconfirmed at once. This is the uplink's own count: the Bun client's `bufferedAmount` reads 0 whatever the kernel holds, so it cannot be used |
| `bufferedAmountAtClose` | unconfirmed plus queued bytes when the socket closed |
| `lastInboundAgeMs` | time since the last frame from the companion |
| `rttMsP50`, `rttMsMax` | marker to echo round trip (a `bridge-ping` to the companion's `ping` RPC), last 128 samples |
| `loopDriftMax60sMs`, `loopDriftMax5sMs` | how late the daemon's 500ms timer fired at worst over the last 60s and 5s, a stalled daemon loop in numbers |
| `chunkedFrames`, `ackTimeouts` | frames that were cut, and markers released unconfirmed |

`bridge host closed` (companion), once per host socket, whichever side closed:

| Field | Meaning |
|---|---|
| `hostAlias` | null when the socket closed before its `hello` |
| `connId` | from the daemon's `hello` |
| `code`, `reason` | the WebSocket close |
| `wsError` | the last socket error, if any |
| `initiator` | who closed it: `silence` (75s without a frame), `replaced` (a newer dial for the same host), `hello-timeout`, `none` (shutdown or a rejected token), `remote` (the daemon or the network) |
| `uptimeMs` | how long the socket was open |
| `bytesRead`, `framesIn`, `maxInFrameBytes` | received from the daemon |
| `bytesWritten`, `framesOut` | RPC frames sent to the daemon |
| `pendingRpcs` | requests the close cut off |
| `clientIp` | the first `X-Forwarded-For` hop, else the socket peer |
| `loopP99Ms` | the companion's p99 event-loop delay over the last 5s window |

## The companion as an exec host

A provisioned companion also runs sessions itself, through its own loopback
session daemon (cloud exec, `src/core/cloud-exec.ts`), so the phone can start
and continue work while the Mac is asleep. `scripts/cloud/setup.sh` runs
`scripts/cloud/ensure-harness.sh` on every deploy. That script is idempotent
and converges the box to:

- **`/var/lib/walnut/.claude/settings.json`**, written only when absent, with
  `CLAUDE_CODE_USE_BEDROCK=1` and `AWS_REGION` set to the Bedrock region.
  Claude Code signs in to Bedrock with the EC2 instance role through the
  default AWS credential chain. There is no Bedrock proxy on the box, and no
  key or token is copied to it. The Bedrock region defaults to `us-west-2` and
  does not depend on the region the box runs in. The file is only written when
  the box has an instance role (asked through IMDSv2); off AWS there is nothing
  for it to point at, so it is skipped.
- **Claude Code** for the `walnut` user, version 2.1.280 or newer. The native
  installer puts it in `~/.local/bin` and keeps it updated;
  `npm install -g @anthropic-ai/claude-code` is the fallback. It is always
  installed, whatever the default engine is, because Walnut's own chat lanes
  run on it. Nothing in the `walnut` home is linked into `/usr/local/bin`: such
  a link would put a file that user can rewrite on root's PATH, and Walnut
  finds `~/.local/bin` by itself. A stale `claude` earlier on the PATH is reported,
  since it would run instead.
- **The default engine's CLI**, when that engine is not claude. codex, gemini,
  opencode, pi and dsh come from `npm install -g` (`@openai/codex`,
  `@google/gemini-cli`, `opencode-ai`, `@earendil-works/pi-coding-agent`,
  `@deepseek-ai/dsh`); goose and antigravity (`agy`) come from their official
  install scripts into `~/.local/bin`. `custom` has nothing to install. When the box's node is
  older than the package's own floor (pi needs 22.19 or newer), the CLI is not
  installed and not made the default; the summary says so, and node is never
  upgraded for you. The engine's own login or API key is not set up for you:
  sign it in on the box (`sudo -u walnut -H <cli>`; antigravity:
  `sudo -u walnut -H env AGY_ACP_FORCE_FILE_STORAGE=1 agy acp --login`, or
  `GEMINI_API_KEY` in `engines.antigravity.env`).
- **A systemd drop-in**, `walnut.service.d/harness.conf`, with
  `SHELL=/bin/bash` and `KillMode=process`. The service user keeps its nologin
  shell; the daemon spawns the CLI through `$SHELL`, so the unit needs a real
  one. `KillMode=process` makes a stop or restart signal the server alone, so
  the session daemons and their CLIs keep running and the next server adopts
  them (the default, `control-group`, ended every session on every deploy).
  The server's other children are short-lived (git http-backend, probes) and
  finish on their own; systemd notes them as left-over processes on the next
  start. To end the sessions as well, stop them from the Mac first.
- **`config.yaml` keys**, each one only when absent:
  `cloud.exec.enabled: true`, `cloud.exec.cwd_roots: [/var/lib/walnut/work]`
  and `defaults.engine`. A key you already set, comments included, is never
  changed. Cloud exec is only switched on once Claude Code is installed and
  has a credential: the instance role, a `settings.json` you wrote yourself,
  or a `claude` login (`sudo -u walnut -H claude`). Until then the box stays a
  relay, and the summary says what is missing; run the script again after
  fixing it.

The script never restarts the service (`setup.sh` does, at its end). Each run
ends with a one-line status per item; `--dry-run` prints the plan and changes
nothing. Installers are bounded by a 10-minute timeout, and a failure never
stops first boot: the box comes up as a relay and the next run retries.

**The code tree is root's.** `/opt/walnut` (including `.git` and
`node_modules`) is owned by root and only readable by the `walnut` user. That
user runs agents, and root runs code from this tree on every deploy: git, npm
lifecycle scripts, the build, `ensure-harness.sh`. If the service user could
write it, a prompt-injected agent could plant a git hook, an `fsmonitor`
command, a `.npmrc` or a `node_modules/.bin` file and get root on the next
deploy. A link in the tree counts by what it resolves to: one out to the
service home, to something the service user owns, or to a name that does not
exist yet is treated the same way.

The server keeps running on a package it cannot write. Plugin bundles and the
daemon binary archive go under the data dir instead of next to the code.
Skills that ship with Walnut cannot be edited or deleted there: both answer
409 with the reason (edit them on your primary Mac; disable one to turn it
off). No copy is made in the data dir's `skills/`, because that dir syncs to
the Mac, where the copy would hide every later release of the shipped skill.

`setup.sh`, the deploy and `ensure-harness.sh` all check the tree before root
runs anything from it. A tree someone else can write is never taken back and
built on in place: taking it back (`chown`) erases the only evidence, and then
nothing tells whose `.npmrc`, `node_modules` or `.git` it holds. The finding
goes into `/root/.walnut-code-tree-exposed` (root only) first, and
`ensure-harness.sh` stops there. While that file exists `setup.sh` refuses to
run, and the deploy builds a fresh clone next to the live tree, swaps it in (then restarts) only once it
builds, and removes the file only after that swap. A failed rebuild keeps the
old tree serving and the file in place, so the retry takes the same path. By
hand: move the old tree aside (`chmod 700` it), clone fresh into `/opt/walnut`,
delete the file, and run `setup.sh` from the new tree. The first-boot script
does the same by cloning fresh. Before any git command in an old tree, the
deploy also refuses a `.git` holding hooks, replace refs, borrowed object
stores (`objects/info/alternates`) or config keys a clone does not write.

**`/etc/walnut` is root's too.** The directory is `root:walnut 0750`;
`walnut.env` (secrets from SSM) is root's `0600`, read only by systemd. The
pairing code cloud-init leaves in `/etc/walnut/setup-token` is handed to the
service user, which writes its own copy into `/etc/walnut/claim/` (`walnut
0700`, the one place the server writes: it deletes the spent code after a
claim), and root's copy is removed. Root never writes by path inside a
directory the service user can write: files are written to a temp file and
renamed over the name, the hub repo's hook is written by the service user
itself, and every command run as that user gets a session of its own with no
terminal (so it cannot type into, or read from, a root shell it was started
from). The one secret a person may add there is the companion's own APNs key, for
ringing the phone while the Mac is away: the key file in `/etc/walnut/apns/`
(`root:walnut 0750`, the file the service user's `0600`) and its `WALNUT_APNS_*`
lines in `walnut.env` (`scripts/cloud/install-apns-key.sh`, run as root from
`/opt/walnut` only, never from the service user's build tree; it takes
`/etc/walnut` back first with setup's own helper, `scripts/cloud/etc-walnut.sh`;
docs/reference/ios-push-notifications.md, "Giving the companion its own key").

**Which engine.** One-click setup reads the default engine you chose in
Settings on this machine when the job starts, and passes it to the box
together with the Bedrock region (the `/api/cloud-setup/start` body takes an
optional `bedrockRegion`). A hand deploy of the CDK app takes
`-c engine=<id>` and `-c bedrockRegion=<region>`, which default to `claude`
and `us-west-2` (see [`infra/README.md`](../../infra/README.md)). An engine
the box's checkout does not know yet (a newer release on the Mac) is dropped
with a warning, and the box falls back to its own default.

**Changing the engine later.** On the box, as root: set `defaults.engine` in
`/var/lib/walnut/.open-walnut/config.yaml`, then run
`bash /opt/walnut/scripts/cloud/ensure-harness.sh` (with no `--engine` it reads
that key and installs the CLI), then `systemctl restart walnut`.
`--engine <id>` installs a CLI without touching a `defaults.engine` that is
already set. A deploy that only pulls new code and restarts the service does
not run the script, so run it by hand after such a deploy if the harness
changed.

### The Mac's sessions on the companion ("Cloud")

A paired Mac lists the companion as a host named **Cloud** in the folder picker
and the session host menus, with no setup: the row appears when the Mac is
paired (a `cloud` remote with a device token, `cloud_bridge` not turned off) and
the companion's `/api/v1/status` carries `daemonTunnel`. Browsing folders,
starting, sending, stopping, Files and Changes all work as on an SSH host.

```
Mac server ──wss /daemon-tunnel (machine token)──▶ Caddy ──▶ replica
                                                          │ ws 127.0.0.1
                                                          ▼
                                           the Mac's own daemon on the box ──▶ claude
```

- **No SSH and no AWS keys on the Mac.** The Mac's DaemonConnection dials
  `wss://<companion>/daemon-tunnel` with its machine credential in an
  `Authorization` header (the same `bridge-local` token its local daemon uses on
  `/bridge`). The replica pipes frames to a daemon on loopback; nothing else
  changes above the socket.
- **Only that credential opens it.** A phone's device token, an API key,
  another host's machine token or no token get 401/403. `cloud.exec.enabled`
  off answers 403 with `x-walnut-tunnel-refusal: cloud_exec_off`, and the Mac
  shows "Cloud companion has session hosting turned off". A tunnel that is
  already open closes within 30 seconds of the switch going off (close code
  4403); the daemon on the box stays up. An older companion
  (no `daemonTunnel` in its status) shows "Cloud companion needs an update".
- **Who is asking.** Every rule below identifies the caller by the token it
  presented, never by a device name. Each device has an `id`, minted at
  pairing: a device that re-pairs itself keeps it, and any other re-pairing of
  a name is a new device.
- **A companion belongs to one Mac, its owner.** auth.json records it
  (`owner`) only from something that proves it: the computer that claimed the
  companion with its setup token (the setup wizard's claim carries the same
  self-report the Mac sends later; a claim that says nothing about the device,
  like the banner's `curl`, or says a phone, records none); the one the box
  operator names with `walnut device owner <name>` (or
  `walnut device add <name> --owner`); the Mac that presents the unowned
  `bridge-local` token (below); or, while none is recorded, the first paired
  device that is not a phone to mint a machine credential (the first come rule
  older builds had, now written down when it happens; removing a credential
  records no one). Nothing a device says about itself, and never which record
  is the oldest, makes it the owner; a report can only keep one from being it:
  a phone is never the owner, and an owner whose first report says a phone is
  none from then on. `walnut device owner` naming the owner the operator
  already named changes nothing and writes nothing. With an owner recorded,
  only the owner may mint, rotate, revoke or adopt a machine credential:
  - a second Mac hears `409 other_mac_connected`, and its Cloud card says
    "Another Mac is connected to this cloud companion. Disconnect it there
    first." (when the owner reported itself as a computer that is not a Mac,
    the companion's own answer says "Another computer" instead);
  - any other device hears `409 not_companion_owner`, a phone
    `403 phone_cannot_mint`, and an API key mints nothing.

  With none recorded (a companion from before owners were recorded, one paired
  with `walnut device add` and no `--owner`, or one whose owner was unpaired),
  the rules are those of the builds before, unchanged: while a device owns a
  machine credential there, no other device may mint one (`409
  other_mac_connected`); credentials from before ownership was recorded belong
  to the Mac whose daemon holds the unowned `bridge-local` (below); with nothing
  owned, the first paired device that is not a phone mints, and is recorded as
  the owner. The device owning the machine credentials also has the owner's
  other rights there (re-pairing and removing devices, API keys).

  A device is a phone when its first self-report (the iOS app sends one on its
  first launch after pairing) said an iPhone, iPad or iOS; later reports never
  change that. It decides wording and that the device pairs nothing, never who
  the owner is. Only the box operator corrects it: `walnut device kind <name>
  computer` (or `phone`) on the companion, for a pairing a phone once reported
  with. A Mac whose own pairing was recorded as a phone that way is refused
  every machine credential (`403 phone_cannot_mint`, its proof or not) until
  then; `walnut device list` shows what each pairing is recorded as. Naming the
  owner a phone leaves the companion with no owner.
- **Companions from before owners were recorded.** An older build recorded no
  owner, and none is guessed: such a companion keeps that build's rules until
  something above records one. The Mac proves itself on first contact: every
  mint, re-pair or removal it sends carries its first `bridge-local` token in
  `x-walnut-machine-proof`, and once per start it offers that token on its own
  (`POST /api/devices/bridge-local/adopt`). While no owner is recorded and no
  other device owns a machine credential there, that token makes its sender
  the owner, and the credentials from before become its own. Only the token of
  that unowned `bridge-local` counts: a remote host's daemon holds its own. A
  Mac from before the proof (it sends none) mints as those builds did: refused
  while that unowned `bridge-local` is there.
- **On the Mac** (its own auth.json) there is no owner: a device that owns
  machine credentials there has the owner's rights, as before, and removing a
  twin by hash never removes that device.
- **Changing a paired device.** Removing a device or showing a new QR for it
  (`DELETE /api/devices/<name>`, `POST /api/devices {name, replace: true}`) is
  for that device itself, the companion's owner, or the box itself
  (`walnut device …`). Anyone else hears `403 device_change_refused`. A phone
  pairs no devices (`403 phone_cannot_pair`), and an API key pairs, re-pairs and
  removes none (`403 api_key_cannot_pair`). In the Mac's Settings › Phones & Cloud, the companion's
  record for this Mac is "This Mac" under Other entries: the companion's
  `GET /api/devices` names the record the caller's token matched (`caller`),
  so the Mac never guesses it. That row has no QR, and "Unpair this Mac" asks
  again and says what stops working first. When the companion's list cannot
  load (a 401 after this Mac was unpaired there, or no answer), the section
  says why (`cloudError`) instead of showing no phones. A 401 nobody on this Mac
  caused (the operator revoked it there) also sets `cloudRefused`, and the
  Cloud Companion card says "Not accepted" instead of "Connected".
- **API keys.** On a companion only its owner makes or removes API keys
  (`POST /api/auth/keys`, `DELETE /api/auth/keys/<name>`); on a Mac, only the
  Mac itself. Anyone else hears `403 api_keys_refused`. A key the companion's
  owner makes is bound to its pairing (`device_id` in config.yaml) and stops
  working when that pairing is removed or re-paired by anyone but itself. Keys
  made on a Mac, or written into config.yaml by hand, are bound to nothing.
- **Only this Mac acts on its companion.** Pairing a phone with Cloud
  (`POST /api/devices {target: "cloud"}`), re-pairing or removing a device
  there (`replace: true`, `DELETE /api/devices/<name>?target=cloud`) and the
  cloud half of `GET /api/devices` are done by the Mac with its own token on
  the companion, which may change any device there. So only this Mac itself
  may ask for them: its own console, or a local client. Any paired device
  (a phone, another Mac) hears `403 device_change_refused` before the companion
  is asked anything (a phone asking to pair hears `403 phone_cannot_pair`).
  Every caller off this Mac (a paired device, an API key, a self-call made for
  another host) gets a device list with no cloud half and no Cloud target;
  while this Mac is paired with a companion, that list says so in
  `cloudWithheld`. A device's standing on the companion is its own token
  there, presented to the companion itself.
  Removing a cloud device waits up to 15 seconds for the companion; the console
  waits longer than that, so a timeout reads "Could not reach the cloud
  companion (timed out after 15s)" in every browser.
- **Handing it to another Mac.** On the companion, `walnut device list` shows
  every name (the owner is marked) and `walnut device owner <name>` makes the
  new Mac the owner. The old Mac's machine credentials go, and its open tunnel
  closes within one 30 second heartbeat; it stays paired (its cloud sync goes
  on) until `walnut device revoke <name>` removes it too. Then Retry on the new
  Mac. When the owner's own pairing is removed (the old Mac unpairs itself, or
  `walnut device revoke`), its machine credentials go with it (and the unowned
  ones), its tunnel closes at once for a removal by the companion's server, and
  the companion has no owner: the next Mac to mint a machine credential there
  becomes it, unless the operator names one first. A second Mac's Settings ›
  Phones & Cloud cannot remove the first one:
  that is the takeover these rules exist to stop. A credential
  that is revoked or rotated while its tunnel is open closes that tunnel. The
  Mac hears 401 on its redial, drops the dead token, mints a new one (once per
  10 minutes on its own; a Retry on the Cloud card mints at once) and dials
  again; the bridge does the same when the companion refuses its token. If the
  wrong Mac is the owner, `walnut device owner <name>` on the box settles it.
- **Removing a pairing's twin.** A pairing copied to the other box (device
  adoption) is removed there by hash when it is revoked here. The other box
  keeps a machine credential and the pairing with the owner's rights, and
  answers `refused: true`, as it does when it could not remove the copy or
  record the hash as revoked. The box that asked treats that, an older box's
  bare `revoked: false` and any error as not done: it logs that the token may
  still work there and asks again. The running server asks every minute, 30
  times from memory, and the queue on disk (`cache/revoke-queue/`) every minute
  and when the bridge connects, across restarts, for 7 days.
- **When auth.json does not read.** auth.json has a mirror, `auth.json.bak`,
  rewritten after every change. When auth.json does not parse and the mirror
  holds devices, the server uses the mirror and leaves auth.json as it is (the
  log says so; a setup claim is refused, the box is still claimed). When
  nothing readable is left, it starts with no devices (the setup claim opens
  again). Reading, and anything that changes nothing, writes nothing. The
  first real change renames a file that does not parse to
  `auth.json.unreadable-<time>` (or `auth.json.bak.unreadable-<time>`) before
  it writes, so what an operator might recover is never overwritten.
- **A session runtime of its own, in the companion's one server.** The Mac's
  sessions run under a runtime inside the companion's server process, beside the
  one of the companion's own `__cloud__` sessions and never that one: two
  Walnuts never share a runtime. It starts with the server once the Mac used it
  before, else on the first tunnel connect. (Before 2026-12-30, and with the
  experiment `in_process_daemon` off, it is a daemon program of its own; a
  server that finds that program takes its dir and sessions over.) Each owning Mac gets its own dir,
  `~/.local/state/open-walnut/primary-daemon.by-device/<device id>/daemon` of
  the service user (streams beside it in `streams`), so a Mac never lands on
  another Mac's sessions; the owner of credentials from before owners were
  recorded keeps `primary-daemon` (streams in `primary-daemon-streams`), where
  its sessions already run, also after it revokes and mints them again. A
  rotation keeps the owner's runtime. It is the companion's own build; the Mac
  never pushes a binary to it.
- **What the box does not isolate.** That runtime listens on loopback
  without a credential of its own, like the Mac's own daemon: any process on
  the box, as any user, can connect to its port and drive it. The Mac's CLIs
  and the replica's own `__cloud__` sessions run as the same service user, so
  either can read the other's files and signal the other's processes. The box
  is one trust domain: give it only to the Mac that owns it, and run nothing
  else on it. A per-start secret for the loopback port was considered and not
  built: the replica would have to keep it in a file that same user can read,
  which stops no process running as that user, and the only other users on a
  companion box are its admins.
- **Who asked crosses with the ask.** The leader acts on a relay with no request of its own, so the
  companion says whose it is (`src/core/sessions/relayed-asker.ts`): the words of anyone but the user go
  in an envelope that names the sender, which any daemon or older leader carries as it is, and a test run
  or a browser under automation is named beside them (`standIn`), so the leader makes a test object of
  its task and reads its sends as an agent's. Every relayed message, launch, stop, retry, interrupt and
  permission answer says `person`, true or false, and the leader goes by it. An older companion says it
  only when true or not at all: then the leader reads the words, and unframed ones are his, as before.
- **The replica answers for its own sessions itself.** Every `/api/v1` call about a
  `__cloud__` session (its detail, transcript, history, controls, stop and the rest)
  is answered on the replica, the Mac up or away: the Mac holds no such session.
  One exception: messages saved for later (`/saved`) live in the Mac's store alone.
  The forward checks it first (`src/web/v1-forward/proxy.ts` `ownSession`), then each
  route (`relaysToPrimary`, `src/web/routes/v1-control-relay.ts`).
- **Alias `__cloudbox__`, label Cloud.** `__cloud__` already names sessions the
  replica runs for itself, so the Mac's sessions use their own alias. The row
  lives in memory only and is never written to `config.yaml`, so Settings never
  shows it.
- **Resilience.** The Mac's sessions on the box outlive the companion the way
  a Mac's sessions outlive its own server:
  - a dropped tunnel reconnects with backoff, and the CLIs keep running;
  - `systemctl restart walnut` or a deploy of a new build ends the server, and
    the runtime with it, and never a Claude Code CLI (`KillMode=process`, see the
    drop-in above; `WALNUT_DAEMON_KEEP_SESSIONS=1`, set for this runtime only).
    A command or an ACP agent (Codex) at work outlives it as on any host with one
    service (`work_survives_restart`). The next
    server starts the runtime at its boot, which adopts the CLIs from the
    registry, and the Mac re-attaches to the same processes. A box whose
    running daemon predates that setting loses its sessions once, on the first
    deploy that ships it; a later send resumes each from its transcript.
- **Phone.** The Mac's host list, as the phone gets it through the companion,
  includes Cloud, and the companion then does not add its own `__cloud__` row
  for the same machine. The phone reaches a Cloud session's stream the usual
  way: the box daemon dials the companion's `/bridge` as `__cloudbox__`.
- **Limits.** Two running and three idle sessions by default, as a small box
  that also runs the companion (`session_limits.__cloudbox__` on the Mac
  overrides). No port forwarding on Cloud. Its terminal rides the daemon tunnel
  as a terminal stream (`pty-stream-v1`, `src/providers/pty-stream-core.ts`), like
  every host without an SSH route; only a box daemon without that capability makes
  its host status carry `terminal: false` (with `terminalWhy`: it needs an update).
  The box's service user has `/usr/sbin/nologin` in passwd, so its terminal runs the
  service's `$SHELL` (bash). Walnut installs a compiler or dtach on the box only after
  a person's Connect now or Retry on Cloud, never on its own.
- **A companion that stops answering.** Session history, Changes, the Files
  tab, file content, the folder picker, path links, the slash command list,
  images, the plan, the service preview and the code-server view never wait
  out a dial: while Cloud (or any remote host) is connecting, they answer at
  once, history from its cache or empty with "Reconnecting to Cloud", Changes
  from its last list, the rest with `503 host_reconnecting` (the picker and the
  Files tab keep what they showed). A request that starts the dial itself waits
  at most 5 seconds. Every sentence names the host by its label (Cloud), never
  by its alias. Creating the folder for a new session is a user action and
  waits for the dial as a send does (15 seconds at most).
- **A companion that goes silent while connected** (the tunnel stays up and
  nothing comes back). A read keeps going while its bytes arrive. After 3
  seconds with none, the Mac asks the link once; when nothing at all comes from
  the host within the probe's deadline (no pong, and no byte on any of its
  sockets), the read answers as above, and the Mac closes the link and dials
  again at once (its sessions live on in the box daemon). The deadline is 3
  seconds, or twice the link's round trip and half a second more when that is
  longer, 20 seconds at most; the round trip is measured at the handshake and
  on every ping (the ping carries its send time, so a late pong is timed too),
  except a ping whose pong waited behind other bytes from the host: that timed
  the queue, and those bytes already answer a probe.
  For 15 seconds after a verdict, other reads on that host ask the link at once
  instead of after 3 quiet seconds of their own, and a link that came back
  since is answered, not the old verdict. With nothing being read, the
  keepalive (a ping every 8 seconds on Cloud, three missed) drops it within 24
  to 32 seconds, failing at once what still waited on it. An SSH host keeps its
  link and its 15 second keepalive: there a silent probe counts as one missed
  ping, and the read answers "Dev box is not answering" (never "Reconnecting",
  which only Cloud does). Creating the folder for a new session refuses at
  once, with the same sentence, while the pool already knows the link failed
  moments ago.
- **A link that is slow but alive is not dropped.** What counts is progress,
  not round trip time: any byte from the host, on either of its sockets, is an
  answer, so a pong that waits behind a large reply on one shared link still
  counts. The Mac pings both of its sockets, and the companion's own check of
  the Mac (every 30 seconds) counts any byte from the Mac and the data the Mac
  took, not only its pong; a check that runs late (the companion itself was
  stalled) or that comes too soon after the last one, as a delayed check does,
  judges nothing. A command the pool gives up on while the link stays
  up answers "Cloud did not answer in time", never the pool's own words.
  Measured for 180 seconds on one shared 32 KB/s link (0.5 second round trip),
  with the Files list asked every 2 seconds, a session history every 5 and a
  256 KB file every 30: no drop and no new tunnel, all 20 Files lists and all
  19 histories answered (half within 8 seconds, nine in ten within 16), and the
  file once in four tries (the others said "Still loading" at 60 seconds: the
  link was full). Before, the same link dropped 4 times, opened 9 sockets and
  answered 9 of 32 Files lists. At 64 KB/s on that link every request was
  answered, half within 0.6 seconds. Round trip time does not decide it
  either: at 2, 2.8, 3.4 and 5 seconds (64 KB/s) the link stayed up for 180
  seconds and every request was answered, each in about one round trip. At 7
  seconds, where a fixed 3 second probe could not tell the link from silence,
  the probe's deadline grows with the round trip: in 180 seconds the link
  dropped once (9 times before, with 19 new tunnels), and 50 of 64 reads were
  answered, half within 7 seconds (before, none: every one said "Reconnecting
  to Cloud").
- **Large reads.** A read is cut only when it stops making progress: 20
  seconds with no byte for it answers "Dev box did not answer in time" (the
  host's label). Its progress is the bytes that reach its own commands, not
  the host's: another read streaming on the same host does not keep it
  waiting. A command whose reply waits on one shared link behind a large reply
  that is still arriving outlives its own 30 second timeout while that reply
  arrives, so a Files list behind a slow file is answered when its turn comes.
  A read still arriving after 60 seconds answers "Still loading from Dev box.
  Try again in a moment." (with `loading: {from}`) and keeps going, and the
  next request joins it or gets its result (one read per file or history at a
  time, at most 16 results kept, each for 30 seconds). The console keeps what
  it shows, says "Still loading this conversation from Dev box", asks again at
  once, and shows the content when the read is done; the file viewer does the
  same. A session history still being read stops only after
  2 minutes with no data from the host (10 minutes at most). For a file over
  about 680 KB, the file viewer reads only the 512 KB it shows. Measured on an
  SSH host: a 24 MB file at 1 MB/s opens in 0.9 seconds (35 seconds before,
  read whole), an 8 MB file at 128 KB/s in 6.4 seconds (91 before), a 512 KB
  file at 32 KB/s in 17.8 seconds (as before), and a 4 MB history tail at
  64 KB/s arrives at 87 seconds after one "Still loading" (87 before). On Cloud
  at 64 KB/s, a 3 MB history tail arrives at 69 seconds, from one read that
  the second request joined after one "Still loading" at 60 seconds; before,
  that first answer was empty and the view showed "No conversation history
  found".

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `401 Authentication required` | Missing/invalid device token in the remote URL — check `git -C ~/.open-walnut remote get-url cloud`, re-set it with a valid token |
| Repeated "Keychain Not Found" dialogs | A credential helper is configured for the repo — remove it: `git -C ~/.open-walnut config credential.helper ""` (empty value also masks system-level helpers) |
| `403` / receive-pack refused | `http.receivepack` unset on the hub repo — re-run `scripts/cloud/setup.sh` |
| `404 data hub repo not found` | `WALNUT_GIT_HUB_DIR` mismatch or bare repo missing on the box |
| Push hangs / resets | Check Caddy is proxying `/git/*` (it proxies everything to :3456 by default) |

## Bridge monitor (Mac)

A multi-day recorder for the Mac side of the daemon bridge, to find out why
it drops. Code in `scripts/bridge-monitor/`, tests in
`tests/scripts/bridge-monitor/`. macOS only.

**Install.** `scripts/bridge-monitor/install.sh` copies the scripts (and the
`ws` package) to `~/Library/Application Support/Walnut/bridge-monitor/app/`,
so edits in a working tree never change a running monitor, then loads two
LaunchAgents with `launchctl bootstrap gui/$UID`:

| Label | Runs | launchd policy |
|---|---|---|
| `dev.openwalnut.bridge-monitor` | the collector, all the time | `RunAtLoad`, `KeepAlive {SuccessfulExit: false}`, `ThrottleInterval 60`: restarted only after a crash, at most once a minute |
| `dev.openwalnut.bridge-monitor-summary` | the daily letter at 08:00 | `StartCalendarInterval`, no KeepAlive |

Re-running the script is safe (it reloads). `uninstall.sh` unloads and removes
the plists; `--purge` also removes the code copy and state, `--purge-all`
also the records and the local config. Both scripts refuse a record dir
(`BRIDGE_MONITOR_LOG_DIR`) that is not an absolute path ending in
`/bridge-monitor`, since one runs `chmod 700` on it and the other deletes it.
Never load these jobs with `launchctl submit`: a submitted job is KeepAlive
and relaunches forever.

Only one collector runs at a time (a lock in the state dir; a second one
exits 1). The lock is created complete and in one step, a stale one (dead
pid, or a pid now running something else) is taken over by renaming it
aside first, and a holder that `ps` cannot check counts as running, so the
next start tries again. The takeover has one known limit: two collectors can
both win only if three start at the same moment over a stale lock, and
launchd starts one. The heavy samples run as detached process groups so
a timeout can kill the whole tree, which also puts them outside launchd's
reach: the collector kills them on every exit path and lists each one in
`children.json` with its pid, its group, the second it started and its full
argv. The next start signals a listed group only when it can prove the
collector spawned it: the pid still leads its own group, started at the
recorded second, and runs the recorded argv, compared whole (for a
`nice`-wrapped command, also the argv `nice` execs into). It never signals
pid 1 or its own group. Any mismatch, an entry older than its own timeout
plus 2 minutes, or a `ps` that fails or times out leaves the group alone;
the entry is dropped and the start record says why. The state file is
written only when it changed and at most once a minute, plus at shutdown and
right after an alert or new bridge records.

**What it records**, change-only where it can, to
`~/Library/Logs/Walnut/bridge-monitor/YYYY-MM-DD.ndjson` (14 days kept; not
`/tmp`, which a reboot wipes, and not the data dir, which syncs):

- every 10 s: primary interface and router, `scutil --nwi`, interfaces with
  IPv4 (a `utun` there means a full tunnel VPN), the route actually used to
  reach the bridge host, Wi-Fi link state, power source, and gaps between
  ticks. A gap is a sleep when the kernel's last sleep and wake times
  (`kern.sleeptime`, `kern.waketime`) fall inside it. Wall clock minus the
  monotonic clock does not work here: Node's monotonic clock on macOS keeps
  counting while the Mac sleeps, so that measure read every sleep as zero and
  the first alerts called a sleeping Mac "down while awake";
- every 10 s: new bridge lines from the daemon logs and the SSH link lines
  from the server log (the daemon logs in `/tmp` die at reboot, so they are
  copied as they appear). Only an allowlist of fields is copied, the ones the
  classifier reads (the close record, dial time, silence), so a field a
  newer daemon adds, such as a session id, a working directory or a host
  alias, is never recorded; a message is stored as its fixed name, never its
  text, and an SSH host only as local or remote;
- every 60 s: load average, CPU idle, the collector's own CPU and memory;
- every 5 min: whether the public IP changed (one small HTTPS request to a
  plain text echo service, `publicIp.url`), whether the bridge host's DNS
  answer changed, and the Wi-Fi radio (channel, signal); the radio is also
  sampled on every drop. Neither address is stored: only a 4 hex digit HMAC
  fingerprint under a per-install key (`state/privacy.key`), enough to see a
  change and useless for recovering the address. Records and state written
  by older versions still held addresses and Wi-Fi names: the collector
  removes those fields once per scrub version, in place (version 2 also
  takes the Wi-Fi key names out of a net record's list of changed fields;
  version 3 cuts older daemon records down to the allowlist and SSH host
  aliases down to local or remote, in the store and in the state), and writes a `scrub` record with the counts (`scrub.mjs` does the same for
  copies kept elsewhere);
- every 15 min: the kernel's `tcp_connection_summary` for the daemon's
  sockets (close reason, RST and FIN counts, retransmits, RTT), merged by
  `so_gencnt`. The unified log keeps these for only about 2 hours (1 h 47 min
  measured on a busy Mac, less when more is logged), so this cannot be done
  later. The first sweep after an install reads back as far as the log goes;
- daily: sleep, wake and dark wake events from `pmset -g log`, and the clock
  offset from `sntp`.

Wi-Fi network names and BSSIDs are dropped when the tool output is parsed,
so no record or state file holds one or lists one as changed (since macOS 14.4 a process without
Location Services permission reads them as redacted anyway, and the monitor
never asks for it: asking pops a privacy prompt). Channel, band and signal
still show roaming.

**How drops are classified** (`lib/classify.mjs`):

| | Meaning | Evidence |
|---|---|---|
| M1 | reset or closed from the far side | the replica saw the close within 2 s, or the Mac kernel saw a peer reset or FIN, or the far end sent a close frame, with no Mac network change. Without a replica log this cannot tell the cloud from a middlebox on the way, and the letter says so |
| M2 | network path drop | the replica never saw the close, or the Mac's SSH links died at the same moment, or the Mac network changed, or the kernel gave up on the socket (a timeout, or a lost local address) |
| M3 | Mac asleep or in dark wake | a sleep across the drop, whether the daemon's silence watchdog or a plain close ended it |
| M4 | daemon restart | a deploy or reconfigure |
| M5 | silent while awake | the watchdog fired, the collector sampled the Mac awake through the whole silence, and the daemon's measured stall is too short to explain it (with no measurement, the letter says the stall is unknown); the Mac side cannot say where the traffic stopped |
| M6 | Mac daemon froze | the watchdog fired while the Mac was awake, and the daemon's own event-loop stall covers so much of the silence that the rest is under the old 75 s limit: the stall alone tripped it. Only a daemon from before 2026-10 can do this, because its watchdog read the wall clock. A current daemon counts its checks (a stall adds one at most), tears the link down 45 to 50 s after the last inbound frame and names that limit on its silence line, so its silences are M5 |
| M? | no cause found yet | a close with no other evidence, a local abort (the kernel's `tcp_drop` with no error: a process on the Mac reset the socket), or a silence with no record of whether the Mac was awake |

"Awake" is shown, never assumed: a load sample at most 2 minutes apart
through the whole window, or a collector gap the kernel proves the Mac did
not sleep through. Samples on both sides are not enough, since a starved or
sleeping collector leaves a hole in the middle. On 2026-09-27 and 09-28, 7
of the 8 drops first filed as "silent while awake" were M6, at a load around
300.

A storm is more than `alert.maxDropsPer10Min` drops inside 10 minutes. The
letter also reports whether cloud-side drops cluster in one 20 s slot of a
5-minute cycle, which points at something periodic on the replica.

**Letters** go to the inbox through `POST /api/v1/human-inbox` on the local
server: one daily summary (the top hypothesis, then two tables narrow enough
for a phone: a row per day with drops, long outages and uptime, and a row per
mechanism with the day's drops and the whole window's; storms are listed under
their own heading), and an
alert on a storm or on an outage longer than `alert.outageSec` while the Mac
is awake, by the same rule as above (rate limited; outages and drops across a
sleep, or where the collector cannot show the Mac awake, are skipped). An
alert's title, first line and table cover the same drops, the ones it
counted, and say when ("4 drops between 23:42 and 23:50"). The table holds
one short token per cell (time, uptime, cause, M code), so a phone shows it
without wrapping; below it, one line per cause with a count and its
evidence. Right after a drop the kernel log and the sleep records are often
not in yet: when no drop has a cause, the letter says once that the morning
summary works them out. A day the bridge never connected says so instead of
reporting 0 drops. No letter shows the home directory: it is written as `~`
wherever it appears. A letter that cannot be delivered waits in the outbox
and is retried.

An alert is written with what the collector knew at the moment; the daily
pmset read can show later that the Mac was asleep. When the full analysis
changes an alert's verdict, the summary run replies once in that letter's
thread with one sentence (for example "Correction: the Mac was asleep then,
so this was not a drop while awake."), through `POST
/api/v1/human-inbox/:id/reply`, and writes an `alert-correction` record so it
never repeats. Alerts older than 36 hours are left alone;
`summarize.mjs --corrections-only --only <letter id>` sends one on demand.
A daily letter is corrected only on demand the same way (its counts shift a
little as late evidence lands, and a reply every morning would be noise):
one sentence with the day's counts under the current rules, plus a note when
the letter came from a version whose evidence lines ran past the day's end;
it writes a `daily-correction` record.

**Local config** (never in the repo):
`~/Library/Application Support/Walnut/bridge-monitor.json`, created from
`scripts/bridge-monitor/config.example.json` on first install. The bridge URL
is read from the daemon's `bridge.json` unless `bridgeUrl` is set. To join
replica logs, copy them from the box into a directory and set `replicaLogDir`
(server JSON logs or a TSV of bridge lines both work).

**Cost**, measured on a Mac at load average 120 to 300: the collector itself
uses 0.1 to 0.2 CPU-s a minute, and its resident memory is 108 MB at the
median and 261 MB at the peak over the busiest measured day (86 MB median
over three days, growing from 85 to 98 MB a day); the Wi-Fi
radio sample about 0.4 CPU-s every 5 minutes; each 15-minute kernel log sweep
about 8 CPU-s with a brief peak near 600 MB (it runs at `nice 10`), which is
most of the total, and a full catch-up sweep about 30 CPU-s; the daily
`pmset -g log` read about 5 CPU-s.

**Busy machine.** The two heavy samples (the kernel log sweep and the pmset
read) are skipped only under memory pressure at `heavy.maxPressureLevel`
(default 4, critical), with a `skip` record that says why, and retried
later: the sweep in 5 minutes (its window then stretches back to the last
good sweep, up to 6 hours, which is more than the log keeps), the pmset read
in 30. Load alone never skips them, and that is deliberate: the bridge flaps
most when the Mac is busiest, and a sweep skipped then loses exactly the
sockets that explain the drops, since the log forgets them in about 2 hours.
If you run a machine-wide job semaphore and would rather yield to it anyway,
set `heavy.busySlots` to `{"base": "/tmp/<name>.slot", "count": N}` (slot
directories `<base>.1` to `<base>.N`, each holding its holder's pid): a
sweep then also waits while every slot is held by a live process.

**Control probe (off by default).** `probe.mjs` is a second, independent
`/bridge` client (Node and the `ws` package, not the daemon's runtime) that
mimics the daemon's traffic and runs its silence watchdog (a ping after 15 s
with nothing heard, a teardown when the third ping is due, 45 to 50 s after the
last inbound frame), plus a 64 KB frame every 30 s,
and a 2 MB burst every 15 minutes placed half a cycle away from the replica's
5-minute tick, each frame carrying a sequence number and a sha256. If both
links drop together the cause is the path or the cloud; if only the daemon
drops, it is the daemon. Test it locally with `fake-bridge.mjs`. Turning it on
changes the cloud box, so do it only when you decide to:

1. Mint a machine token named `bridge-probe` on the companion, the same way
   the Mac mints one per host: `POST https://<domain>/api/devices` with
   `{"name":"bridge-probe","kind":"machine"}` and your device token as
   `Authorization: Bearer`. The plaintext token comes back once.
2. Save it to a file readable only by you (for example
   `~/Library/Application Support/Walnut/bridge-probe.token`, mode 600).
3. In the local config set `probe.enabled: true`, `probe.url` to the bridge
   URL, and `probe.tokenFile` to that file.
4. Run `scripts/bridge-monitor/install.sh --with-probe`.

The probe registers as host `probe`, so it shows up in the companion's live
bridge list. Revoke it with `walnut device revoke bridge-probe`.

## Git sync: private data is not the public code repository

`src/integrations/git-sync.ts` syncs the private data folder between the user's machines. Document content and credential-shaped file names do not block its commits or generate letters, bell alerts or writer notices. Machine-local runtime and dedicated Settings/secrets stores remain excluded for their existing ownership rules. Public code-repository scans remain separate and strict.

Older credential holds are released before staging. A preserved sidecar is copied to a stable `recovered-private-data` name that syncs normally, keeping both the incoming version and the original sidecar untouched. A failed recovery does not block ordinary staging or mark the migration complete, so it can retry safely. Copies are published atomically, and an edited recovery copy is preserved beside a fresh copy.

Every git spawn takes `gitChildEnv()` (`src/lib/git-env.ts`), because an inherited `GIT_DIR` outranks `cwd` and git exports one while running hooks. Only when its `cwd` is in a data home under a leader switch does the same env (`src/lib/leader-home-gate.ts` `readOnlyGitEnv`, used by the server's and the daemon's git children alike) set `GIT_OPTIONAL_LOCKS=0` and `diff.autoRefreshIndex=false`, so a status or diff there never rewrites `.git/index`; everywhere else git keeps its usual index refresh, because with optional locks off a file touched without a content change is hashed again by every status until something takes the index lock (measured 2026-11-26 on a 20 GB tracked home: 98 to 131 s a status with them off, 0.04 s after one refresh).
