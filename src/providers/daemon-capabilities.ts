/**
 * Canonical list of WebSocket commands a remote daemon MUST implement to be
 * protocol-compatible with the current server. The daemon returns this list
 * from `hello`; the server checks it after connecting. Any missing capability
 * forces a redeploy.
 *
 * This is the final safety net under version-hash checks: even if the version
 * string somehow matches but the binary is stale/corrupted/hand-swapped, a
 * capability gap will catch it before the first broken `sendRaw` hangs a
 * permission prompt for 30 minutes.
 *
 * Hand-maintained (not derived from the daemon's switch statement) because
 * daemon-standalone is a bun-compiled binary that cannot introspect its own
 * switch at distribution time.
 *
 * When you add a new `case 'foo':` to daemon-standalone.ts,
 * add 'foo' here too. Forgetting to add it here only costs you one extra
 * redeploy, not a silent hang.
 */
export const REQUIRED_DAEMON_CAPABILITIES = [
  'start',
  'attach',
  'send',
  'sendRaw',
  'stop',
  'status',
  'getState',
  'rename',
  'read-history',
  'subscribe-agent',
  'unsubscribe-agent',
  'write-inbox',
  'fs.read',
  'fs.write',
  'fs.mkdir',
  'fs.ls',
  'fs.find',
  'fs.stat',
  'fs.readRange',
  'git.diff',
  'list',
  'ping',
  'hello',
  'setMode',
  'appendUserMarker',
  'bridge.configure',
  'bridgeResume',
  'stt',
  // ACP worker command family (in-process ACP host worker per session). A daemon
  // that cannot run them answers with a structured acp_unsupported error.
  'acpStart',
  'acpSend',
  'acpCancel',
  'acpRespond',
  'acpSetConfigOption',
  'acpState',
  'acpNewSession',
  'acpStop',
  'acpSubscribe',
] as const

/**
 * Full capability list a CURRENT daemon advertises on `hello`. Superset of
 * REQUIRED_DAEMON_CAPABILITIES: optional capabilities live ONLY here so that
 * old daemons (which don't advertise them) stay usable — the server gates the
 * corresponding feature on presence instead of forcing a redeploy.
 *
 * 'snapshot-v1' — C1 session-snapshot push/pull (docs/plan/
 * session-snapshot-source-of-truth.md §4). Walnut treats hosts without it as
 * legacy: no snapshot flow, old status writers stay authoritative. Do NOT
 * move it into REQUIRED until the C4 soak completes.
 *
 * 'image.save' — narrow bridge-safe image save (phone → cloud → daemon).
 * Optional: a pre-image.save daemon answers with an unknown-command error,
 * which the cloud route maps to 400 images_need_daemon_upgrade (self-heals
 * on the next Mac reconnect via the normal auto-deploy).
 *
 * 'session.launch' — narrow bridge launch relay (phone → cloud → daemon →
 * connected walnut server, which runs the full quick-start chain). Optional:
 * a pre-session.launch daemon answers with an unknown-command error, which
 * the cloud route maps to 400 session_launch_needs_upgrade (self-heals on
 * the next primary reconnect via the normal auto-deploy).
 *
 * 'session.control' — narrow bridge control relay (model/effort/fork/
 * model-options; same forward-to-walnut-server shape as session.launch).
 * Optional: a pre-session.control daemon answers with an unknown-command
 * error, which the cloud route maps to 400 session_control_needs_upgrade
 * (self-heals on the next primary reconnect via the normal auto-deploy).
 *
 * 'mobile-event' — reverse relay for the mobile events feed: the walnut
 * server pushes slim task/session frames DOWN to the daemon, which forwards
 * them over the bridge to the cloud box (events-v1 → phones). Optional: the
 * feed checks hasCapability before pushing, so an old daemon just means the
 * cloud feed degrades to snapshot + heartbeats until the next auto-deploy.
 *
 * 'agent-gateway' — on-host unix-socket gateway for the `walnut` peer-session
 * CLI (daemon relays `gateway-request` events UP; the server answers with
 * the `gateway-result` command). Optional: on an old daemon `walnut` simply
 * exits 6 (socket absent) until the next auto-deploy upgrades it.
 *
 * 'hooks-v1' — declarative daemon-hook rules (hooks.configure command). The
 * server compiles ~/.open-walnut/hooks/*.yaml (runtime:daemon) into a rules
 * JSON and pushes it at connect + on change; the daemon evaluates the rules
 * at its intercept points (cron.create/cron.created/cron.fire/session.reap).
 * Optional: an old daemon falls back to the WALNUT_ENFORCE_SESSION_CRON env
 * (set at spawn), which covers only the built-in cron policy.
 *
 * 'session.message' — narrow bridge message relay (phone → cloud → daemon →
 * connected walnut server, which enqueues into the DURABLE session message
 * queue — same store, delivery paths, and reconnect redelivery as web sends).
 * This is the asymmetry fix for the 2026-08-13 phone-send data-loss family:
 * the old direct marker+send/bridgeResume sequence had no queue, so a daemon
 * death between steps lost the message. Optional: on an old daemon the cloud
 * route falls back to the direct sequence (now marker-after-delivery).
 *
 * 'fs.readBounded' — narrow bridge-safe file read (path sandbox + 2MB cap,
 * both enforced HOST-SIDE by the daemon: traversal/absolute checks, realpath
 * secret-path denylist (~/.ssh, ~/.aws, key files, config.yaml, …), regular
 * files only). Lets the cloud replica serve GET /api/v1/file-content (JSON +
 * raw preview) for files on any bridged exec host — the phone HTML/text
 * preview path. NOT fs.read: a compromised cloud box must never get
 * arbitrary/unbounded reads on exec hosts. Optional: a pre-fs.readBounded
 * daemon answers with an unknown-command error, which the cloud route maps to
 * 501 not_supported_cloud (self-heals on the next primary reconnect via the
 * normal auto-deploy).
 *
 * 'changes-v1' — host-local session-changes compute (changes.compute /
 * changes.file). The daemon parses the session's JSONLs + reads file contents
 * ON ITS OWN HOST and returns a light list / one file's diff — the design-
 * principle path (host-local work belongs to the daemon; only small results
 * cross the tunnel). Without it (an old
 * daemon) the server uses its reader-based fallback compute.
 *
 * 'rewind-probe-v1' — host-local transcript rewind probe
 * (transcript.rewindProbe). The daemon streams the session's OWN JSONL and
 * answers rewind's three questions from it: is this uuid on the chain the CLI
 * would resume, what is the last tree line right now (the cut anchor), and which
 * lines are dead for display. Only the small answer crosses the tunnel. Without
 * it the server shuttles the whole transcript through DaemonFileReader, which
 * REFUSES anything past its byte ceiling — so on a long transcript rewind used
 * to fail with the raw limit error and a rewound session's history rendered
 * unfiltered. Optional: without it the server falls back to the whole-file read
 * (and says "the host needs the current daemon" when that read is refused).
 *
 * 'external-describe-v1' — sessions.describeExternal: re-read specific
 * transcripts by session id regardless of age. The scan is windowed by mtime,
 * so an import that got a placeholder title (fallback name or a compaction
 * summary) and whose file then aged out of the window would keep it forever;
 * the server asks for exactly those ids and retitles from the answer. Optional:
 * without it only sessions still inside the scan window are retitled.
 *
 * 'external-scan-v1' — host-local discovery of sessions started OUTSIDE
 * Walnut (sessions.discoverExternal). The daemon walks its own
 * ~/.claude/projects + ~/.codex/sessions, classifies each transcript by its
 * recorded entrypoint/originator, and returns a SMALL descriptor list — the
 * host has thousands of transcript files, so neither the walk nor the parse
 * may happen server-side. Optional: a host without it simply contributes no
 * external sessions (the importer skips it on capability) until the next
 * auto-deploy.
 *
 * 'path-resolve-v1' — host-local layered path resolution (fs.resolvePath). The
 * daemon turns "whatever the model wrote" into a real path using its OWN files:
 * the session transcript (paths the CLI already opened), the ancestor walk, the
 * git index (--recurse-submodules, so any depth and any submodule), and a pruned
 * find. One RPC replaces the server's old ~2-stats-per-ancestor-level walk, which
 * routinely spent its whole time budget on round trips and then handed back a
 * path that did not exist (the "cwd is A/, ref is 1/2/3, file is at A/B/C/1/2/3"
 * failure). Optional: without it the server uses its own RPC-based walk.
 *
 * 'fs-mutate-v1' — host-local file MUTATION for the session Files panel
 * (fs.rename / fs.rm / fs.copy, plus the `exclusive` flags on fs.mkdir and
 * fs.write). Each command runs the same input floor host-side before touching
 * the disk (absolute path, no '.'/'..' segment, never '/' or HOME, at least two
 * segments) and refuses to clobber an existing target, so a rename can never
 * silently delete a file and a delete can never walk off into a system root.
 * Implemented inline over fs.promises, so a
 * current daemon of either flavor can always answer. Deliberately NOT on the
 * bridge allowlist either — a compromised cloud box must never mutate exec-host
 * files. Optional: without it the route answers 501 daemon_needs_upgrade, which
 * self-heals on the next auto-deploy.
 *
 * 'fs-write-atomic-v1' — fs.write learns `~` expansion, an `atomic` flag (write a
 * temp file in the same directory, then rename it over the target, preserving the
 * old file's mode), an `expectSha256` precondition (the sha256 the caller read, or
 * the literal 'absent' for "must not exist yet") and a `sha256` echo of the bytes
 * written. Why: the server edits engine config files such as ~/.claude/settings.json
 * that RUNNING CLIs watch and rewrite themselves — a plain writeFile is observable
 * half-done, so the watcher reads it as invalid JSON, and an unconditional write
 * clobbers the edit that CLI just made. The rename makes the swap atomic for the
 * watcher; the precondition turns a concurrent edit into a refusal
 * ('fs.write refused: file changed since it was read (EMODIFIED)') instead of data
 * loss, and the echoed sha256 lets a caller chain a second conditional write with no
 * re-read. Implemented inline over fs.promises +
 * crypto, so a current daemon of either flavor can always answer. Deliberately NOT
 * on the bridge allowlist either — fs.write has never been reachable from a
 * compromised cloud box and this does not change that. Optional: without it the
 * engine-settings route answers 501 daemon_needs_upgrade, which self-heals on the
 * next auto-deploy.
 *
 * 'git-exclude-v1' — git.ensureExcluded {cwd, path}: when a file Walnut just created
 * inside a checkout (a project's .claude/settings.local.json) is not already ignored,
 * append it to .git/info/exclude, the per-repo ignore list that is never committed.
 * Why: Claude Code keeps that file out of git with a rule in ~/.config/git/ignore,
 * which git reads only while core.excludesFile is unset; a user who points that at
 * their own file (common) has the rule silently disabled and the local settings show
 * up untracked in every repo. Answers 'already' | 'added' | 'not-a-repo'; never
 * touches a tracked file or any .gitignore. Same bridge rule as the file-history
 * family: NOT reachable from the cloud box. Optional: without it the write still
 * lands and the response says gitExclude 'unavailable'.
 *
 * 'grep-v1' — host-local symbol search (fs.grep), backing "find references" in
 * the Files viewer. The daemon runs `git grep` (or a pruned `grep -r` outside a
 * repo) next to the files and returns only the small match list, never the
 * searched bytes. Implemented inline over child_process.
 * Optional: without it the route answers 503 "daemon needs upgrade for
 * reference search" until the next auto-deploy.
 *
 * 'triggers-v1' — walnut-trigger: the daemon owns the clock and runs a routine's
 * `check` shell command on a cadence (triggers.configure / triggers.test /
 * triggers.run / triggers.ack, plus the trigger.fired / trigger.checked events).
 * A check reads that host's files and runs that host's tools, and it must keep
 * polling while the server restarts or the tunnel flaps, so neither the clock nor
 * the run may live on the server; only the fire (a few hundred bytes of JSON)
 * crosses the tunnel. Optional: without it the server answers 400 "upgrade the
 * daemon on <host> (it auto-deploys on the next send)" on trigger_create for that
 * host, and every other routine kind keeps working on the server's own timer.
 *
 * 'trigger-claim-v1' — the daemon arbitrates who delivers each fire. A server
 * claims a fire the moment it receives it (`triggers.claim`); a fire no server
 * claimed within HOST_DELIVERY_GRACE_MS, whose def names a task (`deliver`) with
 * a live session of the same Walnut on this host, is written into that session
 * by the daemon itself and replayed with `host` set, so the server records it and
 * never delivers it again. That keeps triggers working while the Mac sleeps or a
 * socket is dead. Optional: without it the server delivers every fire unclaimed,
 * as before.
 *
 * 'trigger-host-resume-v1': the same host delivery reaches a STOPPED session
 * too: the daemon starts it again (`--resume`, the command it last ran, kept in
 * a resume record that survives a restart; host-resume-core.ts) with the fire as
 * its first message, and journals a `resume` record so the returning server
 * takes the running CLI back. Only a session this daemon's spawn journal says it
 * started for that Walnut, whose transcript is here. Informational: the server
 * sends nothing new for it.
 *
 * 'clock-routine-v1': a routine runs where its work runs. The trigger table takes
 * a CLOCK def (no check; the schedule is the fire condition, clock-schedule-core.ts
 * and trigger-clock-core.ts), so a routine that delivers into a task's session on
 * this host, or starts a session here, fires while the Mac sleeps. The configure
 * reply says where each clock stands (`clocks`) and which it disarmed
 * (`released`), and the server takes a clock back only from that report. Optional:
 * without it every clock routine stays on the server's own timer.
 *
 * 'git-file-history-v1' — host-local git history for ONE file (git.fileLog /
 * git.fileShow), backing the History panel of the Files viewer. Same rule as
 * git.diff: git and the file must live on the same host, so the daemon runs the
 * two invocations and only the small commit list (or one version's text) crosses
 * the tunnel. Implemented inline over child_process. Deliberately NOT on the bridge allowlist either — it reads
 * arbitrary host paths. Optional: without it the History panel still shows
 * Walnut's own snapshots and reports git as unavailable
 * (reason 'daemon_needs_upgrade') until the next auto-deploy.
 */
export const ADVERTISED_DAEMON_CAPABILITIES = [
  'feature-relay-v1',
  ...REQUIRED_DAEMON_CAPABILITIES,
  'desktop-update-v1',
  'snapshot-v1',
  'snapshot-memory-v1',
  'usage-scan-v1',
  // One session's per-request usage (usage.sessionCost, session-cost-core.ts), folded
  // host-side from the engine's own records.
  'session-cost-v1',
  // usage.sessionCost honours `byDay: { timeZone }` (buckets split by local day, for
  // the Usage page's Today / 7 days). An older daemon ignores it and answers undivided.
  'session-cost-day-v1',
  // 'start-shell-setup-v1' (session-shell.ts): `start` takes `shellSetup`, the host's
  // config.hosts.<key>.shell_setup, which the session's shell runs after its rc file (no stdin,
  // no stdout, never failing the start); the daemon keeps the last one per Walnut (0600, its own
  // dir) for the starts the host decides itself. Only the leader sends it. Optional: an older
  // daemon ignores the field, and an older leader sends none (then none runs, as before).
  'start-shell-setup-v1',
  // usage.codexOutside (codex-outside-core.ts): the Codex runs no Walnut session started, read
  // host-side from Codex's own rollout files, in time-budgeted pages.
  'codex-outside-v1',
  // usage.scan with `outside: true` (claude-outside-core.ts): also reads the Claude Code sessions Walnut
  // has no record of, and says how each one was started.
  'claude-outside-v1',
  // Session budgets on the owning host (usage-budget-runtime.ts): spend priced from the
  // engine's own usage with the server's pushed price list; paused at the limit or on
  // an unpriced request; usage.budget.list for the server's pause notices.
  'budget-v2',
  'cron-metadata-v1',
  'image.save',
  'session.launch',
  'cancel-pending-start-v1',
  'session.control',
  'mobile-event',
  'agent-gateway',
  // 'offline-host-v1' (docs/plan/daemon-first-hosts.md): the trusted server
  // pushes `host.slice` (its read copy for this host, which also tags the socket
  // with its data dir), and drains what the daemon did while it was away with
  // `offline.drain` / `offline.ack`. Gateway calls from a Walnut whose server is
  // not connected are answered from the copy (offline-host-core.ts) instead of
  // hub_unreachable, and a connected server of another Walnut never gets them.
  // Not bridge-reachable. Optional: without it the
  // server pushes nothing and the gateway answers as before.
  'offline-host-v1',
  // 'host-slice-probe-v1' (offline-host-core.ts holdsSlice): `host.slice {home, hash}`
  // with no slice asks whether the daemon still holds that exact copy; holding it, the
  // daemon binds the socket as a pushed copy would and answers `have: true`. A reconnect
  // to the same daemon then sends no copy (about 1.5 MB on a busy host, and uploads are
  // what a relay drops the SSH link on). Optional: without it every
  // reconnect pushes the whole copy.
  'host-slice-probe-v1',
  // 'push-probe-v1': `skills.sync {probe: true, hash}` and `leader.spawnTemplate {home, use,
  // probe: true, hash}` ask whether this daemon process holds what the server would send, by
  // the hash the server named when it sent it; answer `{held}`. A server that restarted sends
  // the skills (about 360 KB) and each template (about 200 KB) again only when not held
  // (2026-11-12: each deploy sent them again on the new link, and the relay ended it). A new
  // process holds nothing. Optional: without it each server start sends them.
  'push-probe-v1',
  // 'gateway-result-gz-v1': `gateway-result {relayId, resultGz}` carries a big answer's result
  // gzipped, base64 (2026-11-12: answers to a host's sessions were the top upload on its
  // session link, 9 MB in 14 minutes, and the relay on the SSH path ended the link). Optional: without it the server sends `result` as before.
  'gateway-result-gz-v1',
  // 'tools-list-held-v1' (held-catalogs-core.ts): the gateway keeps the op catalogs the server
  // answered `tools.list {schemas: true}` with (8 per Walnut, by their `catalogHash`), names
  // them in the next such relay (`have`), and hands the caller the held one when the server
  // answers `{sameAs: hash}`; one it no longer holds is asked for again in full (2026-11-14:
  // about 20 sessions starting at once after an outage sent 2.6 MB of catalogs up one link in
  // 10 s, and the relay ended it). The server needs no gate: an older daemon never
  // sends `have`, so it always gets the whole catalog.
  'tools-list-held-v1',
  // 'start-arg-refs-v1': a `start`'s long arguments (hook scripts, the session prompt) may come
  // as `@walnut-arg-ref:<sha256-32>` once the host kept a copy of them from an earlier start; a
  // copy it lacks is answered `{code: 'ARG_REFS_MISSING', missingRefs}` and the server sends those
  // in full (2026-11-13: after a wake, resumed sessions' starts sent 3.3 MB on one link in 16
  // minutes and the relay ended it). Optional: without it
  // every start sends its arguments in full.
  'start-arg-refs-v1',
  // 'triggers-probe-v1': `triggers.configure {probe: true, hash, home}` names the set the server
  // would push; a daemon whose set for that Walnut is still the one pushed under that name
  // (kept on disk, so a restart of either side keeps it) configures it again from its copy and
  // answers as a push, with `held: true`; else `{held: false}` and the server sends the set with
  // `pushHash` (the set can be large, and sending it on every connection loads the session
  // link). Optional: without it every connection sends the set.
  'triggers-probe-v1',
  // 'triggers-delta-v1': `triggers.configure {delta: {base, put, drop}, pushHash, home}` sends only
  // the defs new or changed since the set the daemon holds under `base` (triggers-probe-v1's
  // name) and the ids gone; the daemon makes the set, checks it is the one named `pushHash`
  // (trigger-check-core.ts applyTriggersDelta) and configures it as a push, `delta: true`; else
  // `{held: false}` and the server sends the whole set (a change of one trigger must not send
  // all of them up a host's SSH link, which a relay may end after a few MB carried up).
  // Optional: without it every change sends the whole set.
  'triggers-delta-v1',
  // 'host-slice-gz-v1': `host.slice {sliceGz}` carries the copy gzipped, base64 (about a
  // tenth of the JSON size). A whole copy is an upload burst on the shared SSH master: a
  // relay on the SSH path can drop the link on such a burst, and every session's link with
  // it. Optional: without it the copy goes as JSON.
  'host-slice-gz-v1',
  // 'host-slice-unbound-v1': `host.slice {sliceGz, bind: false}` takes the copy without
  // binding the socket it came on (the bulk channel on its own SSH connection). The
  // primary's session socket is bound by the probe or `leader.configure`, and the
  // copy, about 0.9 MB every few minutes, stays off the connection every session on
  // the host shares (2026-11-11: it was the largest upload left there, and a relay on
  // the path ends a connection every few MB carried up). Optional: without
  // it the copy rides the session socket.
  'host-slice-unbound-v1',
  // 'host-slice-delta-v1' (host-slice-delta-core.ts): `host.slice {deltaGz | delta, bind?}` carries
  // the copy as what changed since the one the daemon holds (`base`): runs of the held rows that
  // stay, and the new rows whole. The daemon makes the copy, checks it is the one named `hash`, and
  // takes it as a pushed copy; else it answers `{applied: false, why}` and the server sends it whole
  // (2026-12-09, the network drill: whole copies of about 0.9 MB for every new session were half of
  // what a busy Walnut sent its host, 30 s each on a 256 kbit/s uplink). Optional: without it every
  // change sends the whole copy.
  'host-slice-delta-v1',
  // 'session-left-v1' (offline-host-core.ts sessionLeft): `session.left {home, sid, at}` says a switch
  // or a move took this session from its task, before it is stopped: with the server away this host then
  // never starts it again for the task. A copy says so too, but waits for its pace, for a fresh link's
  // first seconds and for a slow link. Optional: without it the copy is pushed and waited for.
  'session-left-v1',
  // 'replica-sync-gz-v1' (replica-sync-gz.ts): `replica.sync {listsGz}` carries the manifest's lists
  // (entries, changed, removed, renamed) gzipped, base64. The whole notes manifest (about 1.7 MB)
  // took longer than this daemon's 120 s keepalive to go up a paced bulk connection, which was cut
  // every two minutes with every answer behind it (2026-11-25). Optional: without it the lists go as JSON.
  'replica-sync-gz-v1',
  // 'fs-read-range-gz-v1': `fs.readRange {gz: true}` answers a range of 16 KB or more as
  // `dataGz` (gzip level 1, base64) when that is smaller, else `data` as before. A JSONL
  // packs 2 to 4 times smaller (measured 2026-11-20 on 4 MB windows of a 49 MB transcript),
  // and an older page reads up to four of them over the tunnel: 8 agents paging large
  // transcripts on one host took over 15 s each (41 x 503 in one run). Optional:
  // without it the server asks without `gz` and reads `data`.
  'fs-read-range-gz-v1',
  // 'leader-epoch-v1' (leader-core.ts, docs/plan/walnut-control-plane.md): the
  // primary describes its Walnut with `leader.configure` ({home, walnutId,
  // backup}) and takes the lead back with `leader.claim` (trusted socket). The
  // cloud companion, over the bridge, asks `leader.witness` (has this host heard
  // the primary lately?) and `leader.claim` (granted only when the user allowed
  // it and this host has not heard the primary for the takeover window, at a
  // higher epoch). While it leads, the gateway hands it what this host cannot
  // answer itself (`gateway-request` over the bridge, answered by
  // `gateway-result`, which the bridge may send only for those relays), and it
  // routes messages between hosts with `leader.deliver` (current epoch only).
  // Optional: without it the primary pushes nothing
  // and the companion never leads that host.
  'leader-epoch-v1',
  // 'walnut-scope-v1' (walnut-scope-core.ts): one daemon keeps a separate copy of every
  // per-Walnut setting for each Walnut that connects (triggers, hooks, the bridge link,
  // turn snapshots, workspace providers), keyed by the `home` each push names, and sends
  // each Walnut only its own events and relays. A push with no home (an older server)
  // keeps the old single copy. Informational: a server sends `home` either way.
  'walnut-scope-v1',
  // 'leader-settings-v1' (live-settings-core.ts): while the companion leads, it
  // changes a live session's model or effort here with `leader.settings`
  // (bridge, current epoch, a session of that Walnut). The daemon writes the
  // CLI's apply_flag_settings line, waits for its answer, and journals the
  // values for the primary (a `settings` record in offline.drain).
  // Optional: an older daemon's bridge refuses the command, and the companion
  // says that host's daemon upgrades on its next connect to the primary.
  'leader-settings-v1',
  // 'leader-control-v1' (live-settings-core.ts): the same, with
  // `leader.control {action}`: `permission` answers the pending can_use_tool
  // with the server's own line, `mode` sends set_permission_mode (the answer
  // echoes it; journaled as a `settings` record), `stop` is the user stop the
  // primary's terminate sends (a session with scheduled jobs needs `force`),
  // journaled as a `stop` record the primary records under the same id.
  // Optional, like leader-settings-v1.
  'leader-control-v1',
  // 'leader-control-v2' (session-act-core.ts): `leader.control {action: 'interrupt'}` ends the running
  // turn with the CLI's own interrupt, and `{action: 'queue'}` removes or rewords a message the primary
  // still queues; each once by its actId, journaled as a `session-act` record for a primary that drains
  // the kind. Said in the bridge hello too: without it the companion relays both to the primary.
  'leader-control-v2',
  // 'leader-waiting-v1' (waiting-lines-core.ts): `leader.control {action: 'waiting'}` reads the messages that wait in
  // the session as this machine knows them. Said in the bridge hello: without it the companion says it cannot read them.
  'leader-waiting-v1',
  // 'follower-v1' (docs/plan/walnut-servers-everywhere.md, "One kind of link"):
  // the server this daemon started for a Walnut says so with `follower.hello
  // {walnutId, home, token}` (the token the daemon started it with), asks
  // `follower.status` (the leader book's view and its settings) and says how it
  // is with `follower.report`. A follower socket reads only
  // (FOLLOWER_ALLOWED_COMMANDS); it is never taken for the primary (its frames
  // are not the primary heard) and never gets a relay, gateway call, trigger
  // event or cron note. Optional: without it there is no
  // host server on that host.
  'follower-v1',
  // 'follower-alone-v1' (docs/plan/walnut-servers-everywhere.md, "Host server,
  // leader away"): while no server answers its Walnut, the follower may also
  // list that Walnut's sessions here (`follower.sessions`: the copy's rows with
  // each one's state and pending prompt), write a person's message to a running
  // one (`follower.send`, journaled as a `delivery` record) and answer its
  // prompt (`follower.permission`). Each write is refused while the Mac was heard
  // in the last 30 s (the host server's route window). `read-history` from a
  // follower reads its own Walnut's sessions only. Optional:
  // without it the host server's page says the daemon needs an update.
  'follower-alone-v1',
  // 'host-server-v1' (host-server-core.ts): the leader, on the socket its
  // leader.configure tagged, sets what server runs here for its Walnut with
  // `server.configure {home, spec}` (null removes it) and reads it back, with
  // the server's last report, with `server.status`. The daemon keeps it running
  // across exits and adopts it after its own restart. Not bridge-reachable. Optional: without
  // it the Mac says the host's daemon needs an update.
  'host-server-v1',
  // 'host-server-other-home-v1' (daemon-standalone.ts otherHomeRefusal, host-server-core.ts homeOf):
  // `server.configure` and `server.status` take another home than the socket's own when it is a home of
  // the same Walnut with no leader record of another one here (a leader switch's old machine sets up the
  // follower of the new leader's data dir before its handover: core/leader/switch/host-follow.ts), and no
  // record is made for it; every lookup takes one home by its alias and real path, so the new leader's
  // own configure after its declared move finds that same server. Optional: without it the old machine
  // keeps the follower under its own home, as before, and its service role says the daemon is too old.
  'host-server-other-home-v1',
  // 'host-server-switch-back-v1' (daemon-standalone.ts speakerHomeOf): that other home may be one this
  // Walnut left here (a switch back) or an alias of where it is now (every later switch). The moved-home
  // refusal judges the home a command's socket speaks as: `server.configure` and `server.status` speak as
  // their socket's leader.configure home, and another home they name is kept as named (the spec's home
  // stays the one the switch's service role names); `follower.hello` is judged by its token alone. A daemon
  // with host-server-other-home-v1 but not this one refuses that follower at the handover's configure: the
  // switch's preflight refuses such a switch before it starts (core/leader/switch/host-follow-ready.ts).
  'host-server-switch-back-v1',
  // 'stream-relay-v1' (stream-relay-core.ts): byte streams between two servers
  // linked to this daemon (`stream.open {sid, to}`, then accept / data / ack /
  // end / close frames, never answered by id). The follower opens to the primary
  // or the companion, the primary to its follower; the bridge only answers. The
  // daemon passes frames on and holds none. Optional: the host
  // server needs it.
  'stream-relay-v1',
  // 'stream-early-data-v1' (stream-relay-core.ts): what a stream's opener sends before the other
  // server's accept is held here (at most a window) and goes on at the accept, so a request may
  // go with its open: one round trip, not two. Optional: without it an opener waits for the
  // accept before it sends, as it always did.
  'stream-early-data-v1',
  // 'stream-lane-v1': the leader may make a second socket its lane with
  // `stream.lane {home, walnutId}` (the Walnut its leader.configure described).
  // The Mac dials it on its own SSH connection, so stream bytes never ride the
  // connection its sessions share. A lane sends only hello, ping and stream
  // frames, opens streams to its follower only, hears no broadcast, is never
  // taken for the primary, and is the first choice for a follower's stream to
  // the primary while it answers its beats. Optional: without it
  // streams ride the session link.
  'stream-lane-v1',
  // 'port-stream-v1' (stream-relay-core.ts openPort): the primary, on its own
  // server socket (never the bridge, a follower, a lane or a probe), may open
  // `stream.open {sid, to: 'port', port, host}`: the daemon connects to that TCP
  // port on its OWN loopback only (127.0.0.0/8, ::1, localhost) and carries the
  // bytes as a stream, the same window and FINs both ways. A host network
  // machine's service preview and embedded VS Code ride it, where an SSH host
  // uses `ssh -L`. Optional: without it the Mac says the daemon
  // there needs an update.
  'port-stream-v1',
  // 'hub-forward-v1' (hub-forward-core.ts, stream-relay-core.ts openOut): a port stream the
  // other way. This machine's own file (`hub-forwards.json` in its net state dir; nothing the
  // primary sends writes it) names 127.0.0.1 ports; each connection on one becomes a stream
  // this daemon opens to the primary's server socket, `stream-open {sid, from: 'hub', port}`,
  // which the primary takes only for a port its own config lists for this host
  // (core/hosts/hub-ports.ts) and connects on ITS OWN 127.0.0.1. `hub.status` answers the
  // forwards and how each is doing (the primary's server socket only). Optional:
  // without it the primary never asks, and its host status says the daemon needs an update.
  'hub-forward-v1',
  // 'pty-stream-v1' (pty-stream-core.ts, through stream-relay-core.ts openPty): the
  // primary, on its own server socket (never the bridge, a follower, a lane or a
  // probe), may open `stream.open {sid, to: 'pty', command, cols, rows, env?}`: the
  // daemon runs `<login shell> -c <command>` on a pty in the user's home, as sshd
  // does for `ssh -tt host CMD`, and carries its bytes as a stream; `stream.resize
  // {sid, cols, rows}` sets its size, and `stream-end {sid, exit: {code, signal}}`
  // follows its last output. A close or a link drop hangs it up (SIGHUP). Every
  // host's terminal rides it where the Mac has no SSH route (the host network, the
  // cloud box). At most 32 per link. Only where the runtime has a pty, so it is
  // host-dependent (daemon-shared.ts). Optional: without it the host shows no terminal and the
  // Mac says the daemon there needs an update.
  'pty-stream-v1',
  // 'client-role-v1': a test server (an ephemeral one attached read only to a host it
  // shares with the real Walnut) may say `client.role {role: 'probe'}` on each of its
  // sockets. A probe keeps its commands but is never taken for the Walnut's server:
  // no gateway call, trigger event or phone request is sent to it.
  // Optional: on an older daemon the test server refuses those calls itself.
  'client-role-v1',
  // 'host-replica-v1' (host-replica-core.ts, docs/plan/walnut-control-plane.md):
  // the primary keeps a read copy of its notes, memory and skills on this host
  // with `replica.sync` (a manifest of key + hash; the daemon answers which keys
  // it lacks), `replica.put` (those bodies, each checked against its hash) and
  // `replica.drop` (a kind the user stopped keeping here). While the leader
  // cannot answer, note_read / note_search / memory_read / skill_read are read
  // from it. Trusted socket only, never bridge-reachable. Optional: without it the primary pushes nothing.
  // `leftOut` beside the manifest names rows the leader keeps off this host: no loss to the half rule. A daemon that
  // does not read it refuses by the counts alone, and the leader goes in steps (core/replication/left-out-steps.ts).
  'host-replica-v1',
  // 'attachment-copy-v1' (attachment-copy-core.ts, the same core the cloud companion
  // keeps its copy with): this host keeps a copy of the pictures and files in the
  // notes. `attachments.sync {home, entries:[{k,h,n}], asOf}` answers the paths whose
  // bytes it lacks (and `have` for a broken upload), `attachments.put {home, k, h,
  // offset, data}` takes one base64 chunk of at most 2 MB and keeps a finished file
  // only when its sha256 is the manifest's, `attachments.drop {home}` and
  // `attachments.status {home}`. Trusted socket only, never bridge-reachable. A
  // follower of `home` reads it with `attachments.list {after?}` (sorted paths, 1 MB
  // a page, `next`) and `attachments.read {key, offset}` (one 2 MB slice, base64).
  // Optional: without it the primary sends
  // this host no pictures and a replica here shows them only while the Mac answers.
  // The Mac's own daemon is never sent them: it shares the vault's disk.
  'attachment-copy-v1',
  // 'host-replica-moves-v1' (core/replication/manifest-moves.ts): `replica.sync` and
  // `attachments.sync` take `renamed: [[oldKey, newKey], ...]` beside the manifest. Before
  // the half rule counts, the copy moves each row it holds at oldKey to newKey (only when
  // newKey is not held yet, the manifest names it and no away write holds either key),
  // keeping its body, so a move of most notes (the one tree, notes_unified) is no removal
  // of most of the copy. The rule itself is unchanged. The companion says it in its `replica.status` features. Optional:
  // without it the leader sends no `renamed` and a move goes as removals and additions.
  'host-replica-moves-v1',
  // 'replica-host-v1' (docs/plan/walnut-replica-servers-impl.md, WP2): this daemon
  // may run the full server program as its host's replica (`web --replica`).
  // It calls the Mac away by ONE window, LEADER_QUIET_MS (env
  // WALNUT_LEADER_QUIET_MS, default 30 s), for follower writes AND, while a
  // follower of that Walnut is linked, for gateway routing; `follower.status`
  // says the window (`quietMs`). `server.configure` takes a `fallback {args,
  // env}`: after 3 exits within 10 min the daemon runs the fallback (the plain
  // host server) by itself for 1 h or until the next configure, and
  // `server.status` names the program. Optional: without it the Mac installs `host-server`.
  'replica-host-v1',
  // 'replica-reads-v1' (follower-reads-core.ts, docs/plan/walnut-replica-servers-impl.md
  // WP6): a follower socket reads its own Walnut only. attach, status (never
  // with the argv), markers.find, read-history and changes.* answer not_found
  // for another Walnut's session, `list` keeps that Walnut's rows, and the
  // follower may read files (fs.ls/read/stat/readRange/resolvePath/grep,
  // git.diff/fileShow/fileLog) inside that Walnut's session cwds, plus this
  // host's copy of its notes, memory and skills (`replica.list {kind}`,
  // `replica.read {kind, key}`, `replica.readMany {kind, keys}`, at most 4 MB
  // per answer, the rest in `more`).
  // Optional: without it a replica reads notes, history and files through the Mac.
  'replica-reads-v1',
  'session.message',
  'hooks-v1',
  // 'hook-files-v1' — a spawn template's --settings may name long hook commands by hash
  // (`@walnut-hook-file:<hash>`) with their texts beside it as `--walnut-hook-file <text>`, one
  // template string each: a start puts them back before it records its args, and every start
  // runs long hooks from `<streams>/argv/hooks/<hash>.sh` (cli-argv-files-core.ts, hook-files.ts).
  // Without it the leader starts no session there and pushes no template: a session's hooks no longer fit
  // the one settings string such a daemon takes, and the need updates it past the gap (hook-files.ts).
  'hook-files-v1',
  'changes-v1',
  // 'ledger-v1' (session-ledger-core.ts): `ledger.scan {sid, cwd?, from?: {epoch, at}, stepBytes?}`
  // reads one bounded step of a session's transcript on this host and answers the file names its
  // tool calls named and the cursor it reached (`{epoch, at, size, names}`), or `{missing: true}`
  // (no plain transcript; an archived one is not restored for it). Read-only. Optional: without it
  // the leader's search never reads that host's older turns for file names.
  'ledger-v1',
  'rewind-probe-v1',
  // 'history-ready-v1' (history-ready-core.ts): `history.readyView {sid, cwd?, cuts?, turns?,
  // rows?, have?, budgetMs?, legacyHintCutoffMs?, interactive?}` parses the newest part of a
  // session's transcript on this host with the server's own parser (src/core/history-parse.ts)
  // and answers the rows of its first paint, gzipped (`rowsGz`), or `unchanged` / `pending` /
  // `none`; `history.readyKeys {items}` answers each session's current view key from a stat.
  // `threadListHidden` (an older server's retired experiment) is ignored: rows parse as they show.
  // Read-only (an archived transcript is read through gunzip, never restored). Trusted socket
  // only. Optional: without it the
  // history route's first paint uses its 128 KiB preview, as before.
  'history-ready-v1',
  // 'history-ready-subagent-v1': `history.readyView` also takes `agentId`, and answers that
  // subagent's view (`<session dir>/subagents/agent-<id>.jsonl`, the same bounded parse, no
  // rewind cuts, `agentId` echoed). The Background tasks reader of a big remote agent asks it
  // instead of shipping the whole file (2026-11-12: a 10 MB agent timed out every open).
  'history-ready-subagent-v1',
  'external-scan-v1',
  'external-scan-filter-v1',
  'external-describe-v1',
  // 'external-human-v1' — the scanner imports only sessions a person started
  // (the CLI's own record: entrypoint and first prompt source), and describe
  // says 'programmatic' for a program's run. The server's provenance audit asks
  // again about imports an older scanner already judged, and a plugin's claimed
  // sessions are imported through describe.
  // Optional.
  'external-human-v1',
  'path-resolve-v1',
  // 'ports-v1' — the servers a session started, and Stop for one (ports.list /
  // ports.stop, port-scan-core.ts). The daemon reads its host's listening TCP sockets
  // (ss, lsof, or /proc), attributes each to a session by the WALNUT_SESSION_ID (or a
  // terminal's WALNUT_TERMINAL_SESSION_ID) in the listener's own environment, else by an
  // ancestor that is a session's CLI, and never lists or signals the daemon, a
  // session's CLI, their ancestors, a terminal's shell, or a pid the caller names.
  // ports.stop re-scans, then signals the listener's process group (or the listener
  // alone when the group holds anything else). Not on the bridge or follower
  // allowlists: it signals host processes. Optional: without it the session shows no server list.
  'ports-v1',
  // 'task-dir-v1' — each task's durable working directory on this host
  // (src/lib/task-dir.ts): the daemon makes it at spawn from the start's
  // origin.task (acpStart's taskId) and sets WALNUT_TASK_DIR in the session's
  // env; hello carries `taskDirRoot`; `taskdir.ensure {taskId}` makes one for a
  // session that predates it; `taskdir.list` and `taskdir.remove {taskIds}` are
  // the server's cleanup, the host checking each repo inside for unmerged work
  // before it deletes anything (task-dir-core.ts). Optional: without it a session gets no task
  // directory and the /tmp git guard stays inert.
  'task-dir-v1',
  // 'task-dir-prune-v1' — `taskdir.prune {taskIds}`: a day after a task completed,
  // the host removes the repos in its directory that hold nothing unique and the
  // build output git does not track, keeping the rest for `taskdir.remove`
  // (task-dir-core.ts pruneTaskDirs). Optional:
  // without it a finished task's directory keeps its clones until it is removed.
  'task-dir-prune-v1',
  // 'task-dir-prune-builds-v1' — `taskdir.pruneBuilds {taskIds, idleBefore}`: the
  // build output alone (node_modules, derived data under any name, ignored dist)
  // of a directory unused for days, whatever its task's phase; no repo, file or
  // evidence goes, nor a build folder changed after idleBefore (task-dir-core.ts
  // pruneTaskBuilds). A new command, never a flag on taskdir.prune: an older
  // daemon refuses it instead of reading it as a full prune of an open task.
  'task-dir-prune-builds-v1',
  // 'task-dir-prune-repos-v1' — `taskdir.pruneRepos {taskIds: [{taskId, keepPaths}], idleBefore}`: the
  // clones of an open task that hold nothing unique, are untouched since idleBefore, have no file open,
  // hold no folder its sessions work in (keepPaths) and are not the task's latest (task-dir-core.ts pruneOpenTaskRepos). A new command: an older daemon refuses it
  // and keeps every clone of an open task, as before.
  'task-dir-prune-repos-v1',
  // 'task-dir-park-v1' — `taskdir.pruneRepos {..., parkLatestBefore}` and `taskdir.prune {taskIds: [{..., keepPaths}], parkBefore}`:
  // an idle clone that stays for work of its own gives back the files git holds byte for byte and keeps
  // the rest, as a sparse checkout `git sparse-checkout disable` ends (task-dir-park.ts). Optional: an
  // older daemon ignores the fields and keeps such a clone whole, as before.
  'task-dir-park-v1',
  // 'task-dir-pack-files-v1' — `taskdir.packFiles {taskIds, idleBefore}`: a task's own files outside any
  // repository, untouched since idleBefore and open nowhere, are kept compressed by macOS with the same
  // content, name and times; another system answers `unsupported` (task-dir-pack.ts). A new command: an
  // older daemon refuses it.
  'task-dir-pack-files-v1',
  // 'task-dir-sweep-gate-v1' — the task-dir sweeps (taskdir.remove, prune, pruneBuilds, pruneRepos,
  // pruneCaches) run one at a time here: a second while one runs is answered at once with
  // errorKind 'sweep_busy'. Each stops at a checkpoint when its `budgetMs` is spent or an update's
  // pause asks, answering what it did and the ids it left (`unfinished`) (task-dir-sweep-gate.ts).
  // Optional: the leader waits a while after a timed-out sweep to a host without it.
  'task-dir-sweep-gate-v1',
  // 'workspace-prune-builds-v1' — `workspace.pruneBuilds {roots, idleBefore}`: the build output
  // alone of kept task workspaces (git worktrees under this host's worktrees folder that a cleanup
  // kept for their commits or changes), by the task directory's rules and always behind the
  // open-file check; a root outside that folder or not a worktree is refused (task-dir-core.ts
  // pruneWorkspaceBuilds). Optional: without it a kept workspace keeps its node_modules.
  'workspace-prune-builds-v1',
  // 'task-dir-sizes-v1' — `taskdir.sizes {taskIds}`: read only, the bytes each task
  // directory takes and its largest top-level folders, walked within a file and a
  // time budget (`partial` when cut short; task-dir-sizes.ts). The server asks it
  // while this machine's disk is low and tells an open task whose own folder is
  // over the limit (src/core/task-dir-size-notice.ts).
  'task-dir-sizes-v1',
  // 'cli-holder-v1' — `cli.holder {sid}`: read only, whether a CLI of that session runs on
  // this host by the same rules a start's claim uses (cli-owner-core.ts holderOf: the owner
  // record judged against the process table, then a process-table scan for a CLI no record
  // names, a terminal's `claude -r` included), and the Walnut the spawn journal says started
  // it (`journaledHome`). The server asks it before moving a VP's or lead's conversation into
  // its own task directory (core/sessions/org-own-folder.ts); without it nothing is moved.
  'cli-holder-v1',
  // 'transcript-archive-v1' — the session history archive (transcript-archive.ts):
  // `transcript.archive {olderThanDays, dryRun?, budgetMs?}` compresses this host's
  // Claude Code sessions untouched that long (never one a live CLI holds) and
  // `transcript.restore {sessionId}` brings one back; every file command (fs.read,
  // fs.readRange, fs.readBounded, fs.stat, fs.ls, fs.find) and a resume restore an
  // archived session first, so a reader never sees the difference. The server's
  // sweep asks only a daemon with it (src/core/transcript-archive-sweep.ts).
  'transcript-archive-v1',
  // 'host-cache-prune-v1' — `taskdir.pruneCaches {olderThanMs}`: files of bun's
  // runtime transpiler cache older than that (host-cache-prune.ts), a cache that
  // never evicts. The server asks only its own machine, while its disk is below
  // the floor (src/core/task-dir-sweep.ts).
  'host-cache-prune-v1',
  // 'host-cache-prune-v2' — the same command also takes `transpiler: false` (skip the
  // transpiler cache) and `installOlderThanMs` (a day or more): bun's package cache entries
  // extracted longer ago go (host-cache-prune.ts pruneCacheEntries). The server asks every host
  // with it every round (14 days; 3 on its own machine while the disk is low), never an older daemon.
  'host-cache-prune-v2',
  // 'host-cache-prune-v3' — the same command also takes `xcodeOlderThanMs` (an hour or more): Xcode's
  // compile caches nobody touched for that long go (host-cache-prune.ts pruneXcodeCaches). The server
  // asks only its own machine, while its disk is low, never an older daemon.
  'host-cache-prune-v3',
  // 'host-exec-v1' — a command for a task on another host (host-exec-core.ts):
  // `exec.run {jobId, taskId, command | argv, cwd, timeoutMs, background}` runs it
  // under the user's login shell (its process group killed at the deadline: 10 min,
  // 2 h in the background) and answers its exit code and the tail of its output;
  // `exec.read {jobId, offset, wait}` / `exec.kill` / `exec.list` for the rest. The
  // server checks the user's grant first (src/core/hosts/host-exec.ts); not bridge-
  // or follower-reachable.
  'host-exec-v1',
  // 'host-exec-v2' — the same commands, run the way a session's Bash tool runs them:
  // the login shell sets up PATH and the environment, then bash (sh on a host with
  // none) runs the line, so zsh's builtins and `=` words never read it; the child
  // gets WALNUT_TASK_DIR (the caller task's directory here, made with its marker,
  // `home` naming its owner); every reply names `shell`, `loginShell` and `taskDir`.
  // Without it the server wraps the line itself (src/core/hosts/host-exec-legacy.ts).
  'host-exec-v2',
  // 'host-exec-wait-v1': `exec.read {until: {output?, flags?, partial?, port?, file?}, wait,
  // scanFrom?, by?}` answers as soon as a line of the job's output matches `output` (a JavaScript
  // regular expression tested per line in the daemon's killable matcher process,
  // host-exec-matcher.ts), anything listens on `port` at a local address, or `file` exists here
  // (relative to the job's cwd), checked about every 200 ms; else when the job ended and all its
  // output was tested, or `wait` runs out, and by `by` ms at the latest, every look included. The
  // reply carries `waitedFor {matched, match, matchAt, ms, scanned, untested, long, unfinished,
  // wouldMatch, wouldMatchAt, tooSlow, already, beforeRun, unchecked, size}` (host-exec-wait.ts),
  // and a running job's `deadlineInMs`, or `shellExited` once its shell exited by itself; at most
  // 4 `until` reads run on a job at once (code `busy`); `until.flags` may hold "i" and "u";
  // `scanFrom` goes on from an earlier `scanned`. `exec.run {until}` notes what of it holds
  // before the run starts. Without it the server refuses every wait_for
  // (src/core/hosts/host-exec-wait.ts): no pattern runs on the server.
  'host-exec-wait-v1',
  // 'host-exec-group-v1': `exec.run {endGroup: true}` stops what the run's shell left running in
  // its process group when it exits (`&` children, `nohup`, whatever they do with their output):
  // SIGTERM after 2 s, SIGKILL 3 s on; the reply names them (`leftBehind`, `leftCommands`,
  // host-exec-group.ts), and `outputCut` says a process that left the group still held the output
  // once the group was empty. The server asks on each run, so a daemon that updates under an older
  // server keeps the older behaviour (only a group still holding the output is stopped). Without
  // it the server says so in the answer (`groupKept`).
  'host-exec-group-v1',
  // 'host-script-v1' — a plugin's short script (`walnut.hosts.run`, src/core/hosts/host-script.ts):
  // `exec.script {script, args, timeoutMs, maxOutputBytes, cwd?}` runs `sh -s -- ARGS` with the
  // script on stdin after the login shell set up the environment, and answers `{code, stdout,
  // stderr, timedOut, truncated}`: stdout kept up to its cap (a run past it ends), the last 4000
  // characters of stderr, the run's process group stopped at its deadline (10 min at most). No
  // job, log file or audit line is kept (host-script-core.ts). Same reach as exec.*: not bridge-
  // or follower-reachable.
  'host-script-v1',
  // 'host-exec-detach-v1': `exec.run {detach: true, endGroup: true}` runs the line so it outlives
  // this daemon (detached-run.ts): its output goes straight to its log, a `/bin/sh` wrapper that
  // ends with it writes its exit status, and the next daemon here adopts it (host-exec-core.ts
  // adopt: its deadline, a stop, a wait_for and its end line work on). Such a run holds no daemon
  // update (`holding`, hello `execHolding`); it is listed for a rollback's stop (detached-registry.ts).
  // Asked for by the server only with the experiment `work_survives_restart` on; an older daemon
  // ignores the field and runs with pipes.
  'host-exec-detach-v1',
  // 'host-script-detach-v1': `exec.script {scriptId: 'hs-...', detach: true}` runs the plugin
  // script so it outlives this daemon (host-script-detached.ts); the same scriptId asked again
  // (its answer was lost in a restart) answers that run's result, kept 10 minutes, never a second
  // run. Such a script holds no update.
  'host-script-detach-v1',
  // 'host-guards-v1': before a caller's line (`exec.run`), a tool of an MCP server here (`mcp.call`), a
  // trigger's check or a project's script runs, this machine's own guards are asked: the PreToolUse
  // hooks of its Claude Code settings (host-guards-core.ts). A refusal runs nothing and answers
  // `host_guard` (`host_guard_silent` when a guard gave no answer); `exec.run` replies `guards`, how many
  // were asked. `turns.configure {hostGuards: false}` turns them off for the Walnut that sends it.
  'host-guards-v1',
  // 'net-v1' — the host network (net-core.ts): the daemon runs walnut-net (iroh) while
  // the server configured it: `net.configure {relays, relayRoots, members, enabled}`
  // writes its config (members with `accept: true` may open streams to this daemon;
  // every other endpoint is closed before any stream), `net.status`, `net.identity`
  // (this host's id, its key made on first use), `net.forward {to}`
  // (a 127.0.0.1 port whose connections are streams to that member's daemon) and
  // `net.probe {to}`. Not bridge- or follower-reachable.
  'net-v1',
  // 'net-join-v1' — joining without a companion: `net.invites {invites: [{id, codeHash,
  // expiresAt, name}]}` hands this host's walnut-net the invites it may take a new machine
  // in for (a hash of each code only), and on the new machine `net.join {to, code, hostname,
  // platform, addrs, relay}` asks that host to take it in. `net.configure` also takes
  // `relayMode` (custom | public | none). Not bridge- or follower-reachable.
  'net-join-v1',
  // 'net-web-v1' — Walnut Connect: `net.configure` also takes `phones: [{id, name}]` and
  // `webSocket` (an absolute path, the server's connect door, a unix socket). walnut-net
  // (protocol 3) lets a listed phone in on ALPN walnut/web/1 and pipes each of its streams to
  // the door, never to the daemon; `net.status` says the running walnut-net's `protocol`.
  // Not bridge- or follower-reachable. Sidecar-gated in the source twin (net-core.cjs).
  'net-web-v1',
  // 'net-recheck-v1' — `net.recheck {}`: this machine's network changed (the server saw its
  // addresses change), so walnut-net looks at the network again and dials every member fresh at
  // once (protocol 4, walnut-net 0.3.3; an older walnut-net is left alone: `{sent: false}`).
  // Not bridge- or follower-reachable.
  'net-recheck-v1',
  // 'net-wake-check-v1' — `net.recheck` looks at walnut-net at once (the network-change cue itself, or
  // a `hello` with `{wake: true}` after a wake); no answer, then none to a `hello` either, and it is
  // hung: ended by its own pid (never one started or ended in the last 30 s), started again after the
  // backoff, the answer `{restarted: true, ready}`, so the server redials its links on the next one.
  // Not bridge- or follower-reachable.
  'net-wake-check-v1',
  // 'net-off-if-v1' — `net.configure {enabled: false, onlyIf: <hash of config.json>}` turns the network
  // off only while its config is still that one, checked in the daemon's configure queue; else
  // `kept: true` and nothing changed. A Walnut leaving a shared machine turns off what only it used
  // (service-set-net.ts); an older daemon would ignore `onlyIf`, so it is never asked. Not bridge- or
  // follower-reachable.
  'net-off-if-v1',
  // 'net-adopt-v1' — walnut-net can outlive this daemon (experiment net_survives_restart, net-adopt.ts):
  // started on a lease (walnut-net 0.4.0, protocol 5) and held every 5 s, it keeps running across
  // the daemon's stop, and the next daemon takes it over when it runs the same binary; `net.status`
  // says `leased` and `adopted`. Off, or an older walnut-net: it ends with the daemon, as before.
  // Not bridge- or follower-reachable.
  'net-adopt-v1',
  // 'host-mcp-v1' — a task on another host calling an MCP server configured here
  // (host-mcp-core.ts): `mcp.list {cwd}` names the servers Claude Code would see,
  // `mcp.tools {callId, taskId, server, cwd, wait}` and `mcp.call {..., tool,
  // arguments, timeoutMs}` start the server (one per task, server and folder, 10
  // idle minutes) and answer within `wait` or `{running:true}`; `mcp.result {callId,
  // wait}` reads a kept answer. The server checks the user's grant first
  // (src/core/hosts/host-mcp.ts); not bridge- or follower-reachable.
  'host-mcp-v1',
  // 'host-http-v1' — one HTTP request made from this host for a task on another
  // (host-http-core.ts): `http.request {url, method, headers, body | bodyBase64,
  // timeoutMs}` answers the status, headers (Set-Cookie hidden) and up to 256 KB of
  // the body. Same grant and reachability as host-mcp-v1.
  'host-http-v1',
  // 'secrets-v1' — the secrets the user shared with this host (secrets-core.ts),
  // one 0600 file each under $XDG_STATE_HOME/open-walnut/secrets: `secrets.list`
  // (names and versions, never a value), `secrets.put {name, version, value, env,
  // sessions}`, `secrets.remove {name}`, `secrets.sync {keep}`. A session starts
  // with WALNUT_SECRETS_DIR and, for each secret the user let sessions have, its
  // env var. Not bridge- or follower-reachable.
  'secrets-v1',
  // 'vscode-v1' — host-local embedded VS Code (vscode.ensure / vscode.status):
  // the daemon installs/starts code-server bound to 127.0.0.1 and returns
  // {port, token}; the server tunnels the port and the web UI iframes it.
  // Optional:
  // without it the UI shows an upgrade hint and the vscode:// deep-link
  // button still works.
  'vscode-v1',
  'grep-v1',
  'triggers-v1',
  'trigger-claim-v1',
  'trigger-host-resume-v1',
  // 'trigger-caller-v1' (trigger-check-core.ts checkCallers): a check run's `walnut` calls carry
  // a token this daemon minted, and it relays them as `external` plus `triggerCaller`, the trigger
  // (or the server's test run) it ran the check for; it drops any `triggerCaller` a caller wrote.
  // The server reads `triggerCaller` only from a daemon that says this (an older one passes on
  // whatever a caller wrote) and runs host_exec, host_copy, host_http and host_mcp_* for that
  // trigger's task (src/core/hosts/trigger-caller.ts).
  'trigger-caller-v1',
  // 'offline-triggers-v1': while a Walnut does not answer this host, the host
  // answers its sessions' trigger_list and trigger_test itself (the checks run
  // here), and takes trigger_pause / trigger_resume / trigger_delete at once,
  // journaled for the server like a queued task write; until the server has taken
  // them, a set it pushes does not undo them. Informational.
  'offline-triggers-v1',
  // 'clock-routine-v1': clock defs in the trigger table (see the note above).
  'clock-routine-v1',
  // 'clock-host-start-v1': a claude-code routine's run starts on this host while its
  // Walnut is away (clock-host-start-core.ts). A clock def may carry `start` (the run's
  // title, project, folder, first message, mode, model, effort and session context, all
  // from the Mac's own def on the trusted socket), and `leader.spawnTemplate` takes
  // `use: 'routine'`: a second per-home template, the routine one, that never serves
  // follower.start. A run no server claimed within the grace starts from that template
  // (host-start-core.ts planRoutine), journals its `task-create` and `session` records
  // and is replayed with `host.started`, so the Mac records it and starts nothing. Ids
  // are derived from (home, routine, slot): one run per slot. Optional: without it the
  // Mac pushes neither and the run waits for the Mac.
  // like clock-routine-v1.
  'clock-host-start-v1',
  // 'trigger-state-snapshot-v1': `triggers.state.snapshot {home, triggerId}` reads the
  // exact host state of ONE trigger its Walnut already disarmed (the disabled set
  // pushed first, on the same socket), with no check, pending fire or host delivery in
  // flight, from that Walnut's own state file, bounded in size and never written
  // (trigger-state-snapshot-core.ts). It answers `{supported, complete, frozen, state,
  // digest, stateMtimeMs, seenReliableUntil}` or `{supported: false, reason}`, so a
  // server moving a legacy watcher keeps its dedup set and cursor. Informational and
  // fail closed: a daemon without it has no such command, and the server must not
  // migrate state from it.
  'trigger-state-snapshot-v1',
  // 'trigger-state-seed-v1': `triggers.state.seed {home, triggerId, state, digest}` writes
  // a snapshot's state (trigger-state-snapshot-v1, taken on another daemon) as this
  // Walnut's state file of a trigger this daemon does not hold (not configured, armed,
  // draining, running or delivering) and only where no file is (never overwritten), so
  // a service set move keeps the dedup set and cursor: the next configure arms the
  // trigger with it. The state must parse with the snapshot's strict parser and match
  // its digest. Answers `{seeded: true}` (`already: true` for a resend of the same state)
  // or `{seeded: false, reason}` (trigger-state-seed-core.ts). Without it the server
  // pushes the set without the state. Sidecar-gated in the source twin like snapshot.
  'trigger-state-seed-v1',
  'git-file-history-v1',
  'fs-mutate-v1',
  'fs-write-atomic-v1',
  'git-exclude-v1',
  'fs.readBounded',
  // 'skill-sync-v2' — walnut-skill distribution (skills.sync command). The
  // server pushes the current walnut SKILL.md at connect; the daemon keeps
  // ONE canonical copy (~/.open-walnut/skills/walnut/SKILL.md) and symlinks
  // the engines' native skill folders at it (~/.claude/skills/walnut,
  // ~/.agents/skills/walnut — codex's documented user-level dir), marker-
  // guarded and production-dir only, so hand-started sessions on any host
  // know the `walnut` CLI exists. v2 also migrates the v1 layout (real file
  // in ~/.claude/skills, fenced ~/.codex/AGENTS.md section). Optional: an
  // old daemon keeps its previous copies until the next auto-deploy.
  'skill-sync-v2',
  // 'acpSteer' — mid-turn message injection into a live ACP turn (worker
  // 'steer' op → adapter `_session/steering` → codex `turn/steer`). Optional:
  // an old daemon answers unknown-command, and AcpSession.steer() degrades to
  // the queue-until-turn-end path (pre-steering behavior).
  'acpSteer',
  'acp-model-catalog-v1',
  // 'acp-light-bounds-v1': acpStart takes `deadlineAt` and `orphanGraceMs` (a light subagent's
  // worker, core/subagents), and the daemon ends such a worker's whole process group itself past
  // its deadline or once no socket has subscribed to it for the grace. Required: a light ACP run
  // is refused on a daemon without it, which would leave one running after its server died.
  'acp-light-bounds-v1',
  // 'acp-survive-v1': acpStart takes `survive: true` and starts the worker so it outlives this
  // daemon (acp-survive.ts: requests over a named pipe, answers into a file, request ids that never
  // repeat); the next daemon adopts it by pid and start time, its turn goes on, and it holds no
  // update. Optional: a server only asks for it on a daemon that says it, and a worker started
  // without it runs on pipes as before.
  'acp-survive-v1',
  // 'engine-sign-in-v1': `engine.signIn {op, engine, env, ...}` signs an engine's CLI in on this
  // host (`agy acp --login`: start answers the sign-in link, finish writes the pasted code to its
  // stdin, cancel ends it; a sign-in is named by `signInId`, never `id`, the frame's own), checks
  // the stored sign-in, signs out, and runs the engine's official installer
  // (acp-engine-sign-in.ts; only Walnut's own fixed argv). Optional: Settings says the host's
  // daemon must update first.
  'engine-sign-in-v1',
  // 'acp-host-v1' is NOT listed here: the daemon says it only inside the compiled walnut
  // file, whose runtime tree holds the ACP files under their dist names
  // (daemon-standalone.ts ACP_ARTIFACT_DIR). acpStart then takes `hostAdapter` instead of the
  // primary's paths, and `acpHostEngines` says which engines the host can run
  // (acp-host-artifacts.ts).
  // 'send-markers-v1': send accepts markers and writes them after the body enters the pipe but before the newline; an old daemon ignores the field and keeps using the appendUserMarker RPC after delivery.
  'send-markers-v1',
  // 'send-dedupe-v1': send accepts `dedupe:true` (a resend of a line that may already
  // be in a CLI) and then writes nothing, answering {ok:true, duplicate:true, fate},
  // when the CLI's lifecycle frames or the daemon's after-newline write record say
  // what became of it (ran / cancelled / dropped / waiting, line-fate-core.ts). Optional: without it the server never
  // resends an unanswered line and reports it unconfirmed instead.
  'send-dedupe-v1',
  // 'send-lost-line-v1': a dedupe send accepts `lostPid`, the CLI process the
  // server proved read past the line without taking it (the line's write record
  // says it went into that pipe, yet the CLI answered a request written after it
  // and never named it: another reader took the bytes). The daemon ignores its
  // write records for that pid, still honours the CLI's own lifecycle frames,
  // and writes the line again under its uuid after a lone newline, so a fragment
  // the CLI holds is ended on its own (line-fate-core.ts). Optional: without it
  // the server cannot rewrite such a line and shows it as failed instead.
  'send-lost-line-v1',
  // 'send-boot-wait-v1': `send` and `start` accept `bootWait:true` (the first line
  // after a start, and the client waits up to two and a half minutes for the answer).
  // While the CLI this daemon spawned has not shown its first init line, a line
  // bigger than the pipe buffer may wait until FIFO_BOOT_WRITE_DEADLINE_MS after the
  // spawn for the CLI to read it, instead of the plain 20s after which a part-written
  // line reaps the process (daemon-core.ts bootWriteDeadline; 2026-10-30: a resume of
  // a 136MB transcript took 18 to 22s to read stdin and was killed twice). Optional:
  // without it the server sends neither the flag nor the longer wait.
  'send-boot-wait-v1',
  // 'write-boot-wait-v1': EVERY write into a CLI this daemon spawned that has not
  // shown its init waits through its boot the way a boot-wait send does: a raw line
  // (`sendRaw`: a status question, a control response) and a later send too, so the
  // client gives `sendRaw` the boot-wait answer time. And a start that carries its
  // line (or defers it to the next send) marks its walnut_process line `walnutTurn`,
  // so the fold reads the boot as the turn it is, not as an ended one (2026-11-05:
  // a status question into a CLI still booting under load reaped it at 20s).
  // Optional: without it the server keeps the plain 30s answer time.
  'write-boot-wait-v1',
  // 'line-answer-v1': a dedupe send's fate tells a line the CLI took from one it
  // answered (line-fate-core.ts): ran/started carries answer 'yes' (the CLI
  // printed its answer) or 'pending' (the process running now took it and has not
  // answered yet), and a line a process that is gone took and never answered is
  // `unanswered` (nothing written; the server sends it once more under a new
  // uuid). Optional: without it the server counts a taken line as delivered, as
  // before, and never holds its rows for the answer.
  'line-answer-v1',
  // 'line-fate-read-v1': line.fate reads bounded evidence for an existing session,
  // dead included, without writing a line or starting a CLI. Trusted server only.
  // Optional: an older daemon leaves cancellation recovery unknown, never resends.
  'line-fate-read-v1',
  // 'marker-find-v1': markers.find answers which of a session's phone message
  // ids have a delivery marker in its stream, searched host-side newest first
  // (marker-find-core.ts). Bridge-
  // reachable, read-only, bounded. Optional: the companion falls back to a
  // read-history tail when the command is unknown or not permitted.
  'marker-find-v1',
  // 'read-history-lean-v1': read-history with `tailBytes` and `lean: true` fills its window with
  // the newest lines a reader of the conversation uses, scanning back over the token deltas
  // (`stream_event`) and `thinking_tokens` counters between them (stream-lean-tail-core.ts,
  // bounded, off the event loop), and says whether older lines exist before it (`cut`, as every
  // tail read says). Bridge-reachable like the read itself. Optional: an older daemon ignores
  // `lean` and answers the raw tail, which its reader grows as far as its largest window
  // (core/sessions/transcript-tail-window.ts); one from before `cut` is judged by the size of what
  // it sent, and for a short window by the file's size from `status` (tailReadOf there).
  'read-history-lean-v1',
  // 'agent-commands-v1' — unified agent.* command family (engine-routed aliases
  // over the legacy start/send/... and acp* families). Optional: without it the
  // server keeps speaking the legacy families directly.
  'agent-commands-v1',
  // 'preflight-v1': host.preflight answers what this host can run (is claude
  // installed, native or npm build, a working node for the npm build, a C
  // compiler, dtach), computed host-side with short timeouts. Not bridge-reachable. Optional: without
  // it the host status simply carries no readiness field and shows no hint.
  'preflight-v1',
  // 'hostfix-v1': host.fix runs ONE named fix the preflight asked for
  // (install-claude-native, install-compiler under `sudo -n`, build-dtach),
  // idempotent and one at a time, never a free-form command. Not bridge-reachable. Optional: without it the
  // server never fixes anything and the readiness lines keep their commands.
  'hostfix-v1',
  // 'bridge-uplink-v1': the cloud bridge socket is paced (at most 1MB the
  // replica has not confirmed, via bridge-ping markers the replica echoes;
  // bridge-uplink-core.ts), frames over the peer's chunk size are split once
  // the replica opts in with `bridge.peer`, `mobile-event` acks say whether the
  // frame was queued and on which connection (connId), and the trusted
  // `bridge.status` command answers {connected, connId, queuedBytes}. Optional: without it the server pushes every self-heal
  // projection as before (no unchanged-content skip).
  'bridge-uplink-v1',
  // 'orphan-stop-v1': `stop` accepts reason 'orphan' plus `expectPid` and
  // `home` (the asking Walnut's data dir). The server never signals a CLI pid
  // it read from its own database (a pid proves nothing about which daemon
  // spawned the process); when a record says a session was deliberately ended
  // while its pid still answers, it asks the owning daemon, which ends it only
  // after proving ownership (its registry pid, the .pgid file it wrote, a spawn
  // journal line naming that same Walnut) and finding nothing that keeps the
  // session alive. The reply is {stopped:true} or {stopped:false,
  // reason:'not_owned'|'not_running'|'recent_output'|'protected', detail}.
  // Optional, and
  // fail-closed: a daemon without it gets no orphan request at all (and would
  // answer 'stop: invalid reason' if it did), so nothing is ended.
  'orphan-stop-v1',
  // 'owner-home-v1': EVERY server-originated `stop` (user, maintenance, idle)
  // carries `home` (the asking Walnut's data dir) and `initiator` ('human' or
  // 'automatic'), and an ephemeral server adds `strict`. The daemon refuses the
  // stop, before touching supervision or fencing a start, when the spawn
  // journal's first line for the sid names a different Walnut; when it names
  // none, `strict` is refused and an unjournaled sid may only be stopped by a
  // human. Why: an ephemeral server over copied data holds the user's session
  // ids, and with remote hosts on it reaches the SAME shared remote daemon.
  // Optional: the production server sends the
  // old unlabelled stop to a daemon without it; an ephemeral server sends none
  // at all (fail closed).
  'owner-home-v1',
  // 'turn-snapshot-v1': at every turn end of a session whose cwd is in a git
  // repo, the daemon records the working tree under a hidden ref
  // (refs/walnut/turns/<sid>/<n>, turn-snapshot-core.ts), and answers
  // turns.list / turns.diff / turns.restore / turns.configure on them, plus
  // turns.guard (the rewind guard, turn-guard-core.ts). Not bridge-reachable: it reads and writes host files.
  // Optional: without it the Changed tab has no Turns view and a rewind
  // restores without the guard, as before.
  'turn-snapshot-v1',
  // 'git-commit-v1': `git.commitPlan` (the files a session changed in each repo
  // it touched, its own hunks attributed), `git.commitStart` (a commit / push /
  // PR job: a commit is built in a private index, hooks run against it, the
  // branch moves by compare-and-swap; a push never forces) and `git.commitJob`
  // (poll a job).
  // Not bridge-reachable: it writes refs and publishes. Optional: without it the
  // Changed tab says the host's daemon needs an update.
  'git-commit-v1',
  // 'git-status-v1': `git.status { dirs }` answers the glanceable state of the
  // repos those directories sit in (branch, changed paths, +/- lines, commits
  // not pushed), one small lock-free read per repo (createGitStatus in
  // git-diff-core.ts). Not bridge-reachable: it reads
  // host paths. Optional: without it session rows show no git state for that
  // host until the next auto-deploy.
  'git-status-v1',
  // 'git-compare-v1': `git.diff` takes the 'branch' base (vs the merge-base
  // with a ref, the default branch when none) and the 'commit' base (one
  // commit vs its first parent), and a names-only list (`namesOnly`, each file
  // with its working-tree blob id); `git.refs` lists branches and the newest
  // commits for the Changed tab's compare picker. Not bridge-reachable, like git.diff. Optional: without it
  // those comparisons say the host's daemon needs an update.
  'git-compare-v1',
  // 'workspace-v1': a task's isolated working copy (workspace-core.ts).
  // `workspace.detect` / `.create` / `.job` / `.status` / `.repos` / `.remove`
  // run the built-in git-worktree provider natively and plugin providers from an
  // allowlist the server pushes with `workspace.configure` (argv, no shell, JSON
  // over stdin/stdout). Not bridge-reachable: it runs
  // providers and removes folders on this host. Optional: without it a task
  // asking for an isolated workspace is told the host's daemon needs an update.
  'workspace-v1',
  // 'workspace-scripts-v1': project scripts (core/workspaces/scripts.ts, in workspace-core.ts).
  // `workspace.scriptsFile {dir}` reads a repository's walnut.json at the git top
  // of dir; `workspace.runScript` runs a setup or teardown line in the user's login shell, as a
  // `workspace.job`, only inside a workspace root (the worktrees folder, a plugin region). Not bridge-reachable. Optional:
  // without it a new workspace skips its setup script and says the daemon needs an update.
  'workspace-scripts-v1',
  // 'workspace-recheck-v1': `workspace.status` and `workspace.remove` take `recheck: true`
  // (workspace-core.ts): fetch the remotes first, and count a commit whose patch `git cherry`
  // finds on the upstream as merged; the probe echoes `rechecked`. Not bridge-reachable. Optional: without it a workspace
  // kept for unmerged commits is not re-checked (core/workspaces/merge-recheck.ts).
  'workspace-recheck-v1',
  // 'journal-v2' (offline-journal-core.ts, docs/plan/walnut-replica-servers-impl.md section 5):
  // the journal of each Walnut is append-only NDJSON in the host's one journal root
  // (~/.open-walnut/tmp for the host's own daemon, kept across reboots), under a per-home lock, with op ids, revs and actors; v1 journals are moved in
  // at every boot. `leader.configure {drains}` names the v2 kinds the Mac applies (the
  // daemon writes them only then), `offline.drain {kinds}` answers `{records, more, now}`
  // (kinds filtered before the batch cut; without kinds only the v1 prefix), `offline.ack
  // {seqs}` drops exactly those (an `upTo` drops only seqs a drain handed out),
  // `offline.blob {sha, offset}` hands a note body in 2 MB chunks, and `follower.pending
  // {sinceSeq}` / `follower.status {journal}` give the replica its overlay and the away
  // line. Not bridge-reachable. Optional: without it the Mac drains v1 as before.
  'journal-v2',
  // 'replica-ops-v1': `follower.op {op, args, actor, opId, base}`, the replica's task and
  // Board writes while the Mac is away, journaled as v2 kinds (task-fields, task-create,
  // task-move, board) for a Mac that drains them; a retry with the same opId is answered,
  // not written again; `needs_leader {why:'mac_too_old'}` for an older Mac.
  // Optional: without it a write away answers needs_leader {why:'daemon_needs_upgrade'}.
  // WP10 grew it without a new name, because each addition degrades to a refusal on a
  // daemon that lacks it: `device_revoke` (a device's own sign-out, a `device-revoke`
  // record; an older daemon answers needs_leader `not_queueable`), a Board outside the
  // host copy checked against the replica's base (older: `board_not_here`), a create's
  // retry naming its first task id (older: the answer names none, still one record), and
  // `follower.send` answering a retried message id once.
  'replica-ops-v1',
  // 'bridge-stream-v1' (docs/plan/walnut-replica-servers-impl.md WP13): the bridge may
  // send `stream.open {sid, to:'primary'}`, and only to the primary (the server its
  // server.http relay reaches); the Mac plugs it into its companion door
  // (web/v1-forward/stream-door.ts), which gives each call the rights of a paired
  // device. The bridge hello says it (`capabilities`), so the companion forwards on a
  // stream only to a daemon that has it and uses server.http otherwise.
  // Optional.
  'bridge-stream-v1',
  // 'note-journal-v1' (docs/plan/walnut-replica-servers-impl.md WP11, section 6): notes
  // are writable while the Mac is away. A phone save (`follower.op note_put|note_delete`)
  // and a session's `note_write` / `note_edit` at the gateway are checked against what
  // the overlay shows (409 `conflict {serverHash, serverContent}` on a stale hash) and
  // journaled as `note` records (bodies as blobs, coalesced by append); every copy read
  // (`note_read`, `replica.list/read/readMany`) shows the pending write; `replica.sync`
  // keeps a held key (pending, or acked and awaiting a later copy) and answers `held`,
  // and refuses a manifest removing more than half of 200 or more notes
  // (`manifest_removes_most_rows`) unless `confirm:true` names it. Not bridge-reachable. Optional: a Mac that
  // does not drain `note` records (its leader.configure drains lack 'note') gets today's
  // answer, a note write away needs the Mac.
  'note-journal-v1',
  // 'replica-start-v1' (docs/plan/walnut-replica-servers-impl.md section 8, WP12): a new
  // Ask Walnut session on this host while the Mac is away. The Mac pushes a per-home spawn
  // template on its trusted socket (`leader.spawnTemplate`, built by spawn-template.ts the
  // way claude-code-session.ts builds a start); the follower's `follower.start {sid, taskId,
  // agentId, title, model, effort, mode, persona, firstMessage}` fills only its slots, each
  // value validated (host-start-core.ts), journals a `session` record (the Mac adopts it on
  // its drain) and starts the CLI with the spawn journal naming the follower's Walnut, so a
  // stop from the Mac after adoption is honoured by owner-home-v1. A person's message to a
  // stopped session of this host while away resumes it (journaled `resume`).
  // Optional: without it a new ask away answers needs_leader {why:'daemon_needs_upgrade'}.
  'replica-start-v1',
  // 'replica-logs-v1' (replica-logs-core.ts, docs/plan/walnut-replica-servers-impl.md
  // WP14): `logs.tail {home, sources, n, match?}` answers the newest lines of the
  // structured log of the replica this daemon runs for `home` ('replica'), its stdout
  // log ('stdout'), and this daemon's own journal lines for `home` ('journal'). A
  // trusted leader socket whose leader.configure named `home` only; never a path from
  // the request; at most 2000 lines per source. The supervisor also caps a running
  // server's stdout log by size (host-server-core.ts capLog). Not bridge-reachable, not for followers. Optional: without it
  // `walnut-logs.sh replica --host` shows the Mac's own lines only.
  'replica-logs-v1',
  // 'fs-write-part-v1' (transfer-core.ts): `fs.writePart {path, offset, data, final?, size?,
  // sha256?}` writes a file in chunks of at most 4 MB into a staging file next to it
  // (`<path>.walnut-part`). Offset 0 starts over, a chunk already staged is acknowledged
  // without writing, a chunk past the end answers code `gap` with `have`; the final chunk
  // checks size and sha256 (`size_mismatch` / `checksum_mismatch`, staging left in place),
  // fsyncs and renames. Not bridge-reachable, not for followers. Optional:
  // without it a workspace move cannot relay files through the server to this host.
  'fs-write-part-v1',
  // 'fs-write-part-raw-v1' (write-part-frame.ts, daemon-door.ts): a plain fs.writePart may come
  // as ONE binary WebSocket frame, its part's bytes raw instead of base64 in JSON (a third
  // fewer bytes on the link); the same command, gates and reply (JSON, by id) as the text frame,
  // which still works as before. Optional: without it the sender sends base64 text.
  'fs-write-part-raw-v1',
  // 'frame-chunks-v1' (frame-chunks.ts, daemon-door.ts): a big message may come as a run of binary
  // chunk frames ('FC01', keyed by its command id, in order on one socket); the door puts it back
  // together and runs it as if it came in one frame (each chunk counts as heard), and answers a
  // message that does not go back together by its id. So a relay answer written behind a big upload
  // on the bulk channel's paced connection waits behind one chunk, not the whole upload. Optional:
  // without it every message goes in one frame, as before.
  'frame-chunks-v1',
  // 'upload-part-v1' (transfer-core.ts uploadPart): `upload.part {uploadId, name, size,
  // offset, data, sha256?, sessionId?, taskId?}`, a file a person attached to a
  // session from a phone, in chunks of at most 4 MB, the same staging rules as
  // fs.writePart, written ONLY as <task dir>/uploads/<uploadId>/<name> (the task the
  // daemon started that session for; else a folder beside the task dirs): the id and
  // name are checked, never a path from the caller, and a chunk is refused with
  // `no_space` when the disk cannot hold the rest of the file plus 512 MB. The last
  // chunk answers `path`. Bridge-reachable (the companion relays a phone's
  // upload), not for followers. Optional: without it the server answers
  // `files_need_daemon_upgrade` until the next auto-deploy.
  'upload-part-v1',
  // 'transfer-v1' (transfer-pack-core.ts, transfer-core.ts): `transfer.pack {cwd, outDir}`
  // packs a workspace host-side (meta.json, changes.patch, untracked.tgz, repo.bundle for
  // commits no remote has, workspace.tgz for a plain folder) and answers each file's size
  // and sha256; `transfer.reach {host}` and `transfer.fetch {host, files}` run on the
  // receiving host and pull from the sending one over this host's own ssh (BatchMode,
  // fixed argv, no agent forwarding, inputs validated, every file verified before its
  // rename); `transfer.realpath {path}` names a directory the way a CLI started there
  // sees its cwd (where it keeps its transcript). Not bridge-reachable,
  // not for followers. Optional: without it a workspace cannot move off or onto this host.
  'transfer-v1',
  // 'transfer-private-v1' (transfer-core.ts): `fs.writePart` with `private: true` and an
  // `attempt` token writes one shape only, `<root>/xf-<uuid>/transcript/<uuid>.jsonl`, where
  // the root comes from this daemon (its owner stamp and the socket's leader.configure
  // binding), never from the command. The attempt dir is created 0700 and the files 0600
  // on their own fds; writes go through one file handle with the path chain re-checked; the
  // finished file is named with link() (never replacing one). Not
  // bridge-reachable, not for followers. Optional: without it a Claude to Claude transfer
  // refuses before reading any transcript byte.
  'transfer-private-v1',
  // 'host-facts-v1' (host-facts-core.ts): `host.facts {network?}` answers what this host is
  // (OS and distro, CPU, memory, free disk, FQDN, which proxy variables are set but never
  // their values, EC2 IMDSv2, whether github.com answers, toolchain versions). Read-only,
  // every probe bounded (3 s each, 12 s in all), a failed probe is null. Like
  // host.preflight, not bridge-reachable and not for followers. Optional.
  'host-facts-v1',
  // 'host-caps-v1' (host-facts-core.ts): host.facts also answers what this host can do:
  // `ios` (macOS with the full Xcode: its version and iOS simulator runtimes), `browsers`
  // (Chromium-family browsers and whether the Walnut browser extension's native host is
  // registered) and `mcp` (the Claude Code MCP servers of this account, by name only, never
  // a command, environment or header). The fleet view builds each host's capabilities from
  // it (src/core/hosts/capabilities.ts) and probes again when a cached profile lacks them.
  // Same rules as host-facts-v1. Optional: without it those capabilities read as unknown.
  'host-caps-v1',
  // 'host-setup-v1' (host-facts-core.ts setup): `host.facts {setup: true, cwd?}` answers what the
  // account's agent sessions are set up with (MCP servers, hooks, plugins, skills, agents, the
  // instructions file as a hash, tools on PATH), by name only, for a move to compare two hosts
  // (src/core/transfer/setup-diff.ts). Same rules as host-facts-v1. Optional: without it the
  // comparison reads as unknown.
  'host-setup-v1',
  // 'host-load-v1' (host-facts-core.ts load): `host.load {path?}` answers how busy this
  // host is now: load average, CPU busy share over two samples 200 ms apart, memory
  // available, free and total disk under `path` (default HOME). Read-only, every probe
  // bounded (3 s). Placement weighs it (src/core/hosts/placement.ts). Not
  // bridge-reachable, not for followers. Optional: without it the host's load is unknown
  // and placement never picks it over the default host.
  'host-load-v1',
  // 'model-endpoint-v1' (host-facts-core.ts endpoint): `host.endpoint {cwd?}` answers whether
  // this host reaches the model endpoint its Claude Code sessions call (the URL Claude Code
  // picks from its settings and environment, or the proxy in front of it): one HEAD of the root,
  // no credential, bounded (3 s). The server's endpoint wait (src/core/sessions/endpoint-wait.ts)
  // asks it before it continues a turn that ended on a refused connection. Not
  // bridge-reachable, not for followers. Optional: without it the wait retries on a timer.
  'model-endpoint-v1',
  // 'task-move-v1' (transfer-pack-core.ts): `transfer.scan {dir}` lists the git
  // repositories in a task directory and its loose files; `transfer.pack` takes `paths`
  // (only those files of a shared checkout ride) and `exclude` (a folder pack without
  // its repositories), and measures a clone of a local checkout against that checkout's
  // own remote; `transfer.apply {dest, bundleDir, cloneFrom?, url?}` sets a pack up as a
  // working checkout here (clone, bundle, check out, patch, untracked files). Not bridge-reachable, not for followers. Optional: without it a move packs the
  // session's folder as task_transfer does and the new session sets it up.
  'task-move-v1',
  // 'task-move-clear-v1' (transfer-pack-core.ts): `transfer.clear {root, files,
  // backupFrom, backupTo}` keeps a moved shared checkout's own files (the pack: patch,
  // untracked files) in the task directory and takes each back to HEAD while it still
  // holds what was packed; `transfer.pack` with `paths` records each file's hash for it.
  // Not bridge-reachable, not for followers. Optional: without it a move
  // leaves those copies in the shared checkout and its summary says so.
  'task-move-clear-v1',
  // 'task-move-into-v1' (transfer-pack-core.ts): `transfer.apply {dest, bundleDir, into: true}`
  // sets a moved repository up in the existing checkout at dest, the copy the work left when it
  // moved away, only while nothing changed there (clean tree, HEAD an ancestor of the packed
  // commit); else `dest_changed` with nothing changed. A move back then continues in the task's
  // own folder. Not bridge-reachable, not for followers. Optional: without it a move
  // back sets the work up in a new folder beside the old copy.
  'task-move-into-v1',
  // 'task-move-base-v1' (transfer-pack-core.ts): `transfer.recent {roots}` answers the commits each
  // repository here holds near its HEAD, and `transfer.pack` takes `haves` (bundle only what follows
  // the newest of them HEAD builds on) and `noBundle` (never the commits). A move to this host then
  // ships what it lacks, not every commit since the remote's merge base. Read only, not
  // bridge-reachable, not for followers. Optional: without it the base comes from the remote.
  'task-move-base-v1',
  // 'task-move-own-v1' (transfer-pack-core.ts): `transfer.pack` of a plain folder with `paths` packs
  // only those files of it, and may write under that folder; a probe (`paths: []`) of a folder that
  // holds the transfers folder answers `holdsTransfers` instead of refusing. A task that ran in a home
  // folder then takes the files it wrote there. Read only of the folder, not bridge-reachable, not for
  // followers. Optional: without it those files are named as left behind.
  'task-move-own-v1',
  // 'task-move-whole-v1' (transfer-pack-core.ts, transfer-stays-core.ts, transfer-refs-core.ts):
  // `transfer.pack` takes `whole`: every file of the task's rides or is named in meta.stays with
  // the reason (a key, git ignores it, build output, past the size cap), repositories inside are
  // listed (meta.inner), and the other branches and the stashes ride in refs.bundle, which
  // `transfer.apply` sets up; and `published` (a shared checkout at the newest commit a remote has).
  // Not bridge-reachable, not for followers. Optional: without it a move packs as before.
  'task-move-whole-v1',
  // 'host-vitals-v1' (host-vitals-core.ts): `host.vitals {days?, bucketMinutes?}` answers
  // how this host is doing (CPU use, load, memory available, uptime, linked, running
  // sessions) and folds the minute ledger the daemon writes under HOME (31 days) into
  // up and linked shares, outages and boots. Read-only; not bridge-reachable, not for
  // followers. Optional: without it the fleet view shows the host's status alone.
  'host-vitals-v1',
  // 'old-programs-v1' (old-programs-core.ts): `host.oldPrograms` answers what an earlier setup
  // left running on this host for the Walnut that asks: a second process manager of its own, or
  // another Walnut's that still acts for it. Read-only; not bridge-reachable, not for followers.
  // Optional: without it the host's card says it was not looked at.
  'old-programs-v1',
  // 'oneshot-v1' (oneshot-core.ts): every `claude -p` Walnut starts outside a
  // session runs here (micro-Claude, inline subagents, the claude-cli model
  // adapter). `oneshot.run {runId, command, args, cwd, env, input, endInput,
  // endOnResult, warmKey, maxMs}` spawns it (or takes a pre-booted child of
  // that warm key) and streams `oneshot.out` {runId, lines}, `oneshot.err`
  // {runId, text} and one `oneshot.exit` {runId, code, signal, error?} to the
  // socket that asked; `oneshot.prewarm` boots a child for a warm key (at most
  // 3, 15 min idle); `oneshot.cancel {runId, signal}`. A run whose socket
  // closes is killed. No session record: these children are hidden. Starts a
  // process, so not bridge-reachable and not for followers.
  // Optional: without it the server runs the same core in-process.
  'oneshot-v1',
  // 'plugin-jobs-v1' (plugin-jobs-core.ts, plugin-job-harness.ts): `jobs.configure {home,
  // spec: {v, home, walnutId, jobs}}` sets the WHOLE set of plugin jobs this machine runs for
  // that Walnut (a job left out is stopped); `jobs.status {home}` answers each job's state and
  // the bundle dir the leader puts code in; `jobs.logs {home, plugin, job, lines}` the newest
  // lines of one job's log. Each job is its own process group (`<this daemon's program> walnut
  // plugin-job <bundle> <job>`), restarted with backoff or run every N, adopted by a new
  // daemon, its spec and run times kept in a durable dir. A trusted leader socket whose
  // leader.configure named `home` only; not bridge-reachable, not for followers. Optional: without it the Mac sends no jobs to that machine.
  'plugin-jobs-v1',
  // 'plugin-jobs-serve-v1' (plugin-jobs-core.ts http, plugin-job-door.ts): a long-running job whose
  // spec says `serves` gets a unix socket of its own run (0600, its dir 0700; a short per-run path
  // under the jobs dir when the run dir's is past 100 bytes), where its walnut.http.route handlers
  // answer; `jobs.http {home, plugin, method, path, headers, size, data}` forwards one request to the
  // LIVE run of that plugin's serving job for that home and answers `{status, headers, size, data}`:
  // bodies at most 2 MB, headers 64 KB, 12 s, 8 at once per run; a refusal's `errorKind` says why
  // (not_serving, not_running, not_ready, busy, timeout, too_large, ...). The same trusted leader
  // socket as 'plugin-jobs-v1'. Optional: without it the Mac
  // sends no serving job to that machine and answers the plugin's job routes 503.
  'plugin-jobs-serve-v1',
  // 'walnut-mcp-v1' (walnut-mcp-stdio.ts): this daemon's `walnut` serves `walnut mcp-server`,
  // Walnut's ops as an MCP stdio server relayed through this gateway socket, and the server
  // mounts it into a new Claude Code session on this host (core/sessions/walnut-mcp-mount.ts).
  // Optional: without it a session has the `walnut` CLI alone.
  'walnut-mcp-v1',
  'implicit-mode-v1',
  // 'follower-gateway-v1' (follower-gateway-core.ts): while no leader takes a `walnut` call of a
  // session or a plugin job on this host, a follower that said `answersLocal: true` at
  // follower.hello gets it as a `gateway-request` event and answers with `gateway-result` (on its
  // allowlist, for a relay sent to that socket only); a session's call it hands back
  // (`needs_leader`) gets this daemon's own away answer as before. `follower.op` takes a
  // `plugin-job` actor for a Mac that drains `plugin-job-actor`, and `follower.start` takes
  // `run: 'task'` (host-start-core.ts planTask, the routine template) for a Mac that drains
  // `task-start`. Optional: the Mac pushes the routine template to it, and the host
  // server manager turns on the replica's `host-local-calls` capability only with it.
  'follower-gateway-v1',
  // 'host-call-entry-v1' (host-call-token-core.ts, replica/host-call-entry.ts): a follower that
  // answers local calls may say its call entry's unix socket (`callSocket` at follower.hello and in
  // its report; only `<daemon dir>/host-call/<16 hex>.sock`, a private socket of this uid); a
  // session, ACP worker or plugin job this daemon starts then gets WALNUT_CALL_SOCKET and
  // WALNUT_CALL_TOKEN (HMAC-SHA256 of its caller sid and a nonce of that run, under a key in the
  // daemon dir) beside WALNUT_AGENT_SOCKET, and posts its request lines there. The follower hands
  // each back with `follower.gateway {request, token, openedAt}`: the token is checked against the
  // sid's current run, then the line runs as a socket line does (handleGatewayLine).
  // Optional: the follower answers `entry_unavailable` without it, and the caller uses the socket.
  'host-call-entry-v1',
  // 'follower-peer-v1' (offline-host-core.ts handleFollowerPeer, replica/away-sends.ts): a message
  // between two of this Walnut's sessions here, or an answer to a request, that the host's own
  // server decided (target, refusals, the reply rule, the envelope) is written by `follower.peer
  // {kind: send|reply, ...}`: the daemon registers the row, writes the live CLI and journals
  // `row`/`settle`/`delivery` as its own offline answer does; a retry under the same op id is
  // written once. `online` (the leader answers): a follower that said `answersOnline: true` at
  // follower.hello gets the same-host sends handleLocal would take, and what it leaves is relayed
  // to the leader. Optional: without it the follower hands a reply-asking send back.
  'follower-peer-v1',
  // 'follower-peer-handoff-v1' (send-rules.ts handOffOf): `follower.peer {kind: send}` takes
  // `handOff {thread?, handsOn?, text?}` and journals it on the `delivery` record, as handleLocal and
  // the daemon's away answer journal theirs, so the server hands the caller's thread on when it drains
  // (core/org/thread-handoff-run.ts handOffOfHostDelivery). Optional: without it the follower hands a
  // send that hands work on (any reply-asking send too) to the server while it answers
  // (replica/away-sends.ts): slower, never lost, and only until the daemon updates itself on connect.
  'follower-peer-handoff-v1',
  // 'follower-peer-relay-v1' (offline-host-core.ts followerRelayReply, replica/away-replies.ts): an
  // answer the host's own server decided whose asker runs on ANOTHER host goes as `follower.peer
  // {kind: reply, relay: true}`: this daemon carries it through the cloud companion that leads
  // (`leader.deliverText`, as its own away answer does) and settles the request here under the
  // call's op id, so a retry is answered from the journal. What it cannot carry answers
  // `needs_leader {why: not_relayed}`. Optional: without it the follower holds such an answer for
  // the Mac, as before.
  'follower-peer-relay-v1',
  // 'follower-peer-resume-v1' (offline-host-core.ts startForMessage, replica/away-sends.ts): while no
  // leader answers, a message or an answer the host's own server decided whose target is a session
  // STOPPED on this host goes as `follower.peer {resume: true}` (a send may name the task alone): this
  // daemon picks the session by the rule of a trigger fire, starts it with the message and journals
  // `resume` beside the `row`, `delivery` and `settle` of any delivery, kinds every Mac drains. What it
  // does not start answers `needs_leader {why: not_started}`, nothing written. Optional: without it the
  // follower holds such a message for the Mac, as before.
  'follower-peer-resume-v1',
  // 'follower-trigger-delivery-v1' (follower-trigger-delivery-core.ts): while no leader claims a
  // trigger fire, a follower that said `deliversTriggers: true` at follower.hello gets a
  // `trigger-delivery` event, picks the session with its copies, and answers
  // `follower.trigger.deliver {deliveryId, sid, resume}`; the daemon writes it (the FIFO, or a
  // resume journaled `resume`) and marks the fire host-delivered as before. A follower that
  // keeps failing gets the daemon's own delivery. Optional: a follower that never
  // said it is never offered one, and a daemon without it delivers on its own as before.
  'follower-trigger-delivery-v1',
  // 'follower-triggers-v1' (offline-host-core.ts followerTriggers / followerTriggerTest,
  // replica/away-triggers.ts): `follower.triggers {id?}` lists that Walnut's triggers here (armed,
  // paused or deleted here, each with its def) for the follower's trigger_list and the read before a
  // pause, and `follower.trigger.test {args, actor}` runs a check once, writing no state.
  // Optional: without it the follower reads its routines copy alone and hands trigger_test back.
  'follower-triggers-v1',
  // 'follower-create-inherited-v1' (offline-host-core.ts handleFollower, replica/away-create-placement.ts):
  // `follower.op` task_create takes `inherited_project`, the project a session's create took from its
  // caller, into the record's `placement.inheritedProject`, which this host's readers show and every
  // drain ignores (the leader files the task under its caller where the caller is then). Optional: without it the follower journals no inherited project, as before.
  'follower-create-inherited-v1',
  // 'follower-create-local-v1' (offline-host-core.ts handleFollower, replica/away-create-placement.ts):
  // `follower.op` task_create takes `local_only` or `not_local`, what the task's maker asked about outside
  // services, into the record's `localOnly` / `notLocal`. Optional: without it the record says neither, and
  // the leader holds a person's new task off outside services until they say.
  'follower-create-local-v1',
  // 'follower-create-keyed-v1' (offline-host-core.ts handleFollower, replica/write-port.ts taskCreate):
  // `follower.op` task_create takes `private` (its maker keeps the task off outside services in every
  // project), `created_by_key` (its idempotency key and payload as fingerprints, core/task-create-key.ts) and
  // `create_key` (the key itself, by which the leader knows this host asked) into the record's `private` /
  // `createdByKey` / `createKey`; `check: true` asks whether such a create would be kept and keeps none; a key
  // still pending here is one task, asked again or not.
  // Optional: without it the follower refuses both, as before.
  'follower-create-keyed-v1',
  // 'follower-control-v1' (session-control-core.ts, replica/away-stops.ts): `follower.control {action:
  // 'stop' | 'interrupt'}` ends a session here, or its running turn, while no leader answers, by the
  // same stop `leader.control` makes for the companion, noted for the leader under its own id.
  // Optional: without it a stop here waits for the leader, as before.
  'follower-control-v1',
  // 'copyless-service-v1' (follower-entry-core.ts slice, replica/slice-source.ts): `follower.slice`
  // answers the slice the leader pushed for the follower's Walnut (its sessions here, their tasks,
  // Boards and requests) as it came, never folded with the journal, so a Walnut service that keeps
  // no copy of the leader's data (WALNUT_COPIES=none) reads and writes its own sessions' rows from
  // it. Optional: without it the leader keeps such a host as it is (a daemon, its gate shown).
  'copyless-service-v1',
  // 'leader-switch-home-stop-v1' (daemon-session-stop.ts, lib/leader-home-gate.ts handedOverHomeAt): `stop` takes
  // reason 'leader_switch' (with `stopRequestId` and `home`): it turns cron supervision off with no fence (a switch
  // is not a user stop, so a rollback's `cron.supervision {sid, enabled:true}` with no stopFence turns it back on),
  // and answers only once the process group is gone: `{ ok, stopped: true, kind: 'claude'|'acp', supervision:
  // 'off'|'none' }`; for an ACP worker this daemon holds it is the worker's strict stop (process groups only, no
  // force kill, a worker still being adopted is adopted first). A session it holds with no owner record answers
  // `{ ok, stopped: false, held: true, reason: 'not_owned', detail: 'no_owner_record', kind, pid? }` (a failure
  // for the switch); `detail: 'not_journaled'` with `held: false` only when it holds nothing. And no session starts
  // in a handed-over data home: `start` and `acpStart` with a working folder in a home whose
  // local/leader-switch/handed-over.json exists (either state; unreadable counts) answer
  // `{ ok: false, errorKind: 'home_handed_over', code: 'HOME_HANDED_OVER', home, state, to? }`. Optional:
  // an older daemon answers 'invalid reason' to the stop and starts anywhere.
  'leader-switch-home-stop-v1',
  // 'leader-stop-notice-v1' (leader-restart-hold.ts): `leader.stopping`, sent by a leader's server at
  // the start of its stop (a deploy) on a socket bound to its Walnut. That server run takes no new call,
  // and a call of that Walnut whose answer here means it needs the leader waits for the leader's next
  // run (at most 90 s and within its own time) instead of coming back `needs_leader`. Optional:
  // without it the server sends nothing, and a daemon that is never told answers as before.
  'leader-stop-notice-v1',
  // 'thread-box-v1' (core/org/box-ref.ts THREAD_BOX_CAP): a Follow up's box (threadRe, threadReAt) rides
  // on beside its thread, in the companion's session.message relay (daemon-bridge-relays.ts) and in
  // `follower.send` (follower-entry-core.ts). Optional: a hop without it is never handed a box send
  // (it would drop the box and the leader would read the whole card); the send is refused as not sent.
  'thread-box-v1',
  // 'search-web-v1' (search-web.ts): this host's `walnut` program has `search-web`, so the skill that names
  // it may be put here (core/skill-sync.ts), and `skills.sync` takes `retired` (daemon-skills.ts). Optional:
  // a host without it keeps the other skills and never hears of this one.
  'search-web-v1',
  // 'pod-quiet-v1' (pods/quiet.ts POD_QUIET_CAPABILITY, daemon-pod-quiet.ts): in a Kubernetes pod it says
  // whether anything runs there, so its controller can put it to sleep while the leader is away. Optional:
  // a pod whose server lacks it stays awake then, so the leader asks for its update (core/pods/host.ts).
  'pod-quiet-v1',
  // 'start-given-v1' (start-given-core.ts): `follower.start` with `primaryTask`, the first start of a task the
  // leader made, asked of the companion before anything starts here, and its `session` record kept as a kind
  // only a leader that drains `start-given` is handed. Optional: without it this host's own server answers
  // such a start as before (it needs the leader).
  'start-given-v1',
] as const

export type DaemonCapability = typeof REQUIRED_DAEMON_CAPABILITIES[number]
