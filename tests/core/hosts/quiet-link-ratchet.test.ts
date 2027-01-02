/**
 * Quiet link ratchet: every place that takes a daemon link and sends on it says what keeps work
 * off a link that died out of sight. 2026-11-04: after a 6-minute sleep of the Mac, its link to a
 * host network machine stayed open on a path that was gone, and a host_exec sent on it 11 s after
 * the wake was lost. Two answers exist:
 *
 *   checks        asks a quiet link before the work goes (host_exec's dial(), hostLinkAnswers),
 *                 so nothing is sent on a link that stopped answering;
 *   wake-recheck  sends without asking: a link that died while this machine slept or changed
 *                 networks is found by the wake recheck (recheckQuietLinks) and the ping loop, and
 *                 the reason says why a send lost before that is acceptable there.
 *
 * Two more say why neither applies: `local` (only this machine's own daemon: a loopback socket
 * survives a sleep) and `no-send` (takes or warms a link and sends nothing on it).
 *
 * Counted over the TypeScript AST, per file: calls of `link()` (src/core/hosts/link.ts, and its
 * bounded form `linkWithin()`, src/core/hosts/link-within.ts), of
 * `dial()` (src/core/hosts/host-exec.ts), and every use of the pool's lookups (LOOKUPS). A new call
 * fails here until its file is listed (or its count raised) with a kind and a reason that still
 * hold. Removing one? Lower the count: the list only shrinks.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'

const repoRoot = path.resolve(__dirname, '../../..')
const LINK_MODULE = 'src/core/hosts/link.ts'
/** link() waited for at most so long: a link taking like link() itself. */
const LINK_WITHIN_MODULE = 'src/core/hosts/link-within.ts'
const DIAL_MODULE = 'src/core/hosts/host-exec.ts'
/** The pool's ways to a connection (src/providers/daemon-connection.ts), dialling or not. */
const LOOKUPS = new Set([
  'getDaemonConnection', 'getDirectDaemonConnection', 'peekDaemonConnection',
  'getConnectedDaemonConnection', 'getPooledSnapshotConnection', 'listConnectedDaemonsByHost',
  // The local daemon at its current address (src/providers/local-daemon-dial.ts).
  'getLocalDaemonConnection', 'dialLocalDaemon',
])

/** The transport and the link layer themselves: they hand links out, they send no work of their own. */
const EXEMPT = new Set(['src/providers/daemon-connection.ts', LINK_MODULE, LINK_WITHIN_MODULE, 'src/providers/local-daemon-dial.ts'])

type Kind = 'checks' | 'wake-recheck' | 'local' | 'no-send'
const SENDERS: Record<string, { calls: number; kind: Kind; why: string }> = {
  // Asks a quiet link first.
  'src/core/hosts/host-exec.ts': { calls: 3, kind: 'checks', why: 'dial() itself: every run, read and list here follows its quiet check (a door link is pinged by its host instead)' },
  'src/core/pods/host.ts': { calls: 2, kind: 'no-send', why: 'helloOf hands out the link to read what its hello said (the machine id, whether it can say it is idle); the probe and every script on a pod go through their own checked calls' },
  'src/core/pods/shared-build.ts': { calls: 2, kind: 'no-send', why: 'only looks which machines are connected and which file their Walnut server runs; every script on them goes through host-script.ts, whose dialDaemon() checks the link' },
  'src/core/transfer/fetch-left-work.ts': { calls: 2, kind: 'no-send', why: 'only asks whether the host a move just left is connected again; the copy goes through the transfer client\'s own checked calls' },
  'src/core/transfer/left-memory.ts': { calls: 2, kind: 'no-send', why: 'only asks whether both hosts of an earlier move are connected; the copy goes through the records\' own checked calls, and one that fails is tried at the next connect' },
  'src/core/hosts/host-exec-target.ts': { calls: 2, kind: 'no-send', why: 'sayHostUpdating only peeks at the pooled link, to say in a refusal that the host is updating its Walnut server' },
  'src/core/hosts/host-exec-jobs.ts': { calls: 3, kind: 'checks', why: 'job reads and kills go through dial()' },
  'src/core/hosts/host-http.ts': { calls: 1, kind: 'checks', why: 'the request goes through dial()' },
  'src/core/hosts/host-script.ts': { calls: 1, kind: 'checks', why: 'a plugin script run goes through dialDaemon() (dial\'s check, on the daemon link only)' },
  'src/core/pods/client.ts': { calls: 1, kind: 'checks', why: 'every call to a pod controller goes through dialDaemon() (dial\'s check, on the daemon link only)' },
  'src/core/hosts/host-terminal.ts': { calls: 1, kind: 'checks', why: 'a terminal over the link opens through dialDaemon() (dial\'s check, on the daemon link only)' },
  'src/core/hosts/host-mcp.ts': { calls: 3, kind: 'checks', why: 'every MCP list and call goes through dial()' },
  'src/core/session-service-preview.ts': { calls: 2, kind: 'checks', why: 'hostLinkAnswers asks the link before a port forward is opened on it; the machines\' own names come from the hellos of links that are up (a peek, nothing sent)' },
  'src/core/session-vscode-embed.ts': { calls: 1, kind: 'checks', why: 'hostLinkAnswers asks the link before code-server is set up on it' },
  'src/core/routines/run-placement.ts': { calls: 1, kind: 'checks', why: 'reads whether a host\'s link is up, its capabilities and home; the one send (the run\'s folder, through ensureCwd) follows hostLinkAnswers' },

  // Sends without asking; the wake recheck and the ping loop find a dead link.
  'src/core/hosts/door-daemon-link.ts': { calls: 4, kind: 'wake-recheck', why: 'linkOrDoor hands link() back to host-exec.ts dial, whose quiet check runs first; the pool lookup only asks whether a daemon link is up (then the door is not used); viaLink sends a command the door carried nothing of on link(), which was not up at the dial a moment before, so it is freshly dialled, and one lost on it answers as a lost daemon link (host-exec.ts ask, the transfer client)' },
  'src/core/offline-merge/companion-start-wait.ts': { calls: 2, kind: 'no-send', why: 'only looks since when the link to the companion\'s machine is down or up again; its journal is asked for by journals-read.ts' },
  'src/core/offline-merge/journals-read.ts': { calls: 1, kind: 'wake-recheck', why: 'asks a machine that may have started a task for its journal (drainJournalSoon, which answers nothing here): a lost ask leaves the start waiting, and it is asked again each minute' },
  'src/core/routines/trigger-host-move.ts': { calls: 1, kind: 'wake-recheck', why: 'a trigger\'s memory carried between hosts: a lost send ends as "lost", said in the answer, and each host is pushed its whole set again when it reconnects' },
  'src/core/agents/engine-sign-in.ts': { calls: 2, kind: 'wake-recheck', why: 'an engine CLI\'s sign-in, install or status a person asks for in Settings, each under its own deadline (a lost one answers 504, status unknown, and the person asks again); and the hosts list, which only looks up a link already open and dials none' },
  'src/core/sessions/personal-ai-lane.ts': { calls: 2, kind: 'no-send', why: 'a look at an open link\'s capabilities, for whether a persona started on that host takes its Walnut MCP server; nothing is sent' },
  'src/core/agents/host-engines.ts': { calls: 4, kind: 'wake-recheck', why: 'a read under its own 4 s deadline; a lost one answers from its cache; and two looks at an open link (its capabilities, whether there is one) that send nothing' },
  'src/core/subagent-ready-view.ts': { calls: 2, kind: 'wake-recheck', why: 'read-only view of one subagent; each ask is bounded by its budget and the host-read deadline, and a lost read answers unavailable' },
  'src/core/history-ready-view.ts': { calls: 2, kind: 'wake-recheck', why: 'read-only view requests and view keys (the view refresh, the transcript sweep) with command timeouts; the first paint has a 900 ms deadline and a lost read falls back to the preview; a lost keys batch leaves its sessions unknown, read as before' },
  'src/core/daemon-file-reader.ts': { calls: 13, kind: 'wake-recheck', why: 'file reads (bound by their routes, boundHostRead), writes, usage page reads, a resume\'s stream evidence reads (their own timeouts) and its transcript lookup (linkWithin and each command bounded by one deadline, transcript-lookup.ts), whose loss fails to the caller or reads as not known' },
  'src/core/diagnostics/host-probes.ts': { calls: 4, kind: 'wake-recheck', why: 'doctor reads under the caller\'s deadline; a lost one is a warning line' },
  'src/core/hosts/fleet.ts': { calls: 3, kind: 'wake-recheck', why: 'vitals and facts reads with their own timeouts; a lost one keeps the last card' },
  'src/core/hosts/host-daemon-update.ts': { calls: 1, kind: 'wake-recheck', why: 'an update a session asks for; the updater times each of its steps' },
  'src/core/hosts/host-set-leave.ts': { calls: 2, kind: 'wake-recheck', why: 'a Remove\'s leave of this Walnut\'s own service set, bounded; lost on a dead link, the set stays on the host and its record and relay listing are forgotten here anyway' },
  'src/core/session-channel/leader-issue.ts': { calls: 1, kind: 'wake-recheck', why: 'an allow marks the journal of a host on an open link due (drainJournalSoon); a drain lost on a dead link runs at its next connect' },
  'src/core/hosts/host-readiness.ts': { calls: 2, kind: 'wake-recheck', why: 'preflight and fixes on a connected link; a lost send fails as a transport error' },
  'src/core/hosts/named-paths.ts': { calls: 4, kind: 'wake-recheck', why: 'placement\'s file reads only on a link already open, under a 4 s deadline; a lost one reads as cannot be asked' },
  'src/core/hosts/host-loads.ts': { calls: 2, kind: 'wake-recheck', why: 'a load read under a 4 s deadline; a lost one means no load figure' },
  'src/providers/taken-on-host.ts': { calls: 2, kind: 'wake-recheck', why: 'a read under its own 10 s deadline: which relayed messages the session\'s host has; a lost one keeps the rows waiting and asks again. Its dial is waited for 1 s, and the rows wait for the link' },
  'src/providers/walnut-mount-probe.ts': { calls: 2, kind: 'wake-recheck', why: 'starts a session\'s Walnut MCP server once on its host before the session is asked to restart it: a send lost on a dead link is no answer within its 30 s, the session is not asked then, and walnut-mount-recovery.ts tries again' },
  'src/providers/claude-code-session.ts': { calls: 13, kind: 'wake-recheck', why: 'reads capability flags of pooled links (the local daemon\'s and a mount host\'s MCP) and the build a host\'s daemon runs (daemonVersion, for its Walnut MCP server\'s build), and a cancelled line\'s fate on a link already connected under readDaemonLineFate\'s 10 s deadline; a lost read reads as not known and keeps the rows' },
  'src/core/sessions/away-send-read.ts': { calls: 2, kind: 'wake-recheck', why: 'a line.fate read on a link already connected under readDaemonLineFate\'s 10 s deadline; a lost one is asked again on its backoff' },
  'src/core/sessions/resend-already-ran.ts': { calls: 2, kind: 'wake-recheck', why: 'a line.fate read on a link already connected under readDaemonLineFate\'s 10 s deadline; a lost one sends the line as before' },
  'src/core/human-inbox/item-status.ts': { calls: 1, kind: 'wake-recheck', why: 'a session state read under 1.5 s; a lost one answers unavailable' },
  'src/core/transcript-archive-sweep.ts': { calls: 2, kind: 'wake-recheck', why: 'a background history archive pass under its own timeout; a lost one is logged and the next pass runs it again' },
  'src/core/connect/connect-net.ts': { calls: 1, kind: 'wake-recheck', why: 'the connect route\'s walnut-net status read (5 s deadline, cached 10 s); a lost read lists no route this time and says nothing about it (never connectOff), so the phone keeps its stored one' },
  'src/core/net/net-mac.ts': { calls: 7, kind: 'wake-recheck', why: 'best-effort host network config pushes and status reads (Remove reads whose walnut-net the link reaches: no send); a lost push is logged' },
  'src/core/net/net-adopt.ts': { calls: 2, kind: 'wake-recheck', why: 'a read-only net.identity proof on an existing link under 5 s; a lost read refuses adoption, with no config write or new dial' },
  'src/core/net/net-seen.ts': { calls: 2, kind: 'wake-recheck', why: 'status reads under 10 s; a lost one reads as no answer' },
  'src/core/plugins/plugin-hosts.ts': { calls: 2, kind: 'wake-recheck', why: 'a host.facts read (a plugin\'s get of a host whose platform Walnut has not heard) only on a link already connected, under 5 s; a lost one reads as platform unknown. And the connected-edge listener of hosts.onConnect, which sends nothing' },
  'src/core/hosts/hub-ports.ts': { calls: 1, kind: 'wake-recheck', why: 'a hub.status read on a link already connected, never dialled, waited for at most 1.5 s; a lost one keeps the last answer, or none' },
  'src/core/offline-handover.ts': { calls: 1, kind: 'wake-recheck', why: 'a copy pushed after a drain, fire and forget; a lost one only delays it' },
  'src/core/remote-image-mirror.ts': { calls: 1, kind: 'wake-recheck', why: 'image reads under boundHostRead; a lost read answers degraded' },
  'src/core/routines/run-start-deps.ts': { calls: 2, kind: 'wake-recheck', why: 'asks the pool whether a start\'s host is served (its cancel is sessions/cancel-pending-start.ts)' },
  'src/core/routines/trigger-daemon.ts': { calls: 2, kind: 'wake-recheck', why: 'the link for trigger tests, claims and acks; a lost ack costs one replay' },
  'src/core/secrets/fleet-secrets.ts': { calls: 1, kind: 'wake-recheck', why: 'a lost put is kept as maybe there and sent again when the host next connects' },
  'src/core/leader/switch/peer.ts': { calls: 1, kind: 'wake-recheck', why: 'a leader switch\'s copy link to the new leader\'s daemon: every command has its own deadline and is sent again on a new link for two minutes (only writes that are the same twice, and a job start a second time refused job_exists); one that still fails fails its switch step, which rolls the switch back' },
  'src/core/leader/switch/witness-transport.ts': { calls: 1, kind: 'wake-recheck', why: 'a witness request of the write permission on the leader server\'s own link, under a 15 s timeout of its own; a lost request is no answer, the client resends it and a duplicate is a no-op at a witness' },
  'src/core/daemon-capable-connection.ts': { calls: 2, kind: 'wake-recheck', why: 'a link already connected with a capability, never dialled: the changes reads (their routes bound them, boundHostRead) and the search ledger\'s host step (5 s, then the host is let be for a minute); a lost one reads as not known' },
  'src/core/sessions/org-own-folder.ts': { calls: 5, kind: 'wake-recheck', why: 'before an Org node\'s own-folder move: a capability flag of the linked daemon, and cli.holder reads that ask whether a CLI still holds the transcript; a lost read answers unknown and nothing moves' },
  'src/core/session-commit.ts': { calls: 2, kind: 'wake-recheck', why: 'a commit job a person starts; a lost start fails the job where they see it' },
  'src/core/standby/runner.ts': { calls: 1, kind: 'wake-recheck', why: 'the standby copy\'s link to its host (remote-transport.ts): every command has its own deadline, a lost one is sent again on a new link for two minutes (only commands that do the same twice; a lost apply start is refused job_exists), and a batch that still fails is void and the next tick tries again' },
  'src/core/session-git-diff.ts': { calls: 1, kind: 'wake-recheck', why: 'a diff read; its routes bound it (boundHostRead)' },
  'src/core/session-git-status.ts': { calls: 2, kind: 'wake-recheck', why: 'a status read under 15 s; a lost one only errors the status pill' },
  'src/core/session-health-monitor.ts': { calls: 2, kind: 'wake-recheck', why: 'snapshot pulls with a timeout; the next tick pulls again' },
  'src/core/session-reconcile.ts': { calls: 2, kind: 'wake-recheck', why: 'state reads under 3 s, falling back to the local manager' },
  'src/core/session-vscode-uri.ts': { calls: 1, kind: 'wake-recheck', why: 'path reads under 5 s; a lost one falls back to the stored cwd' },
  'src/core/sessions/auto-recover-env.ts': { calls: 7, kind: 'wake-recheck', why: 'state reads on pooled links; the recovery queue tries again' },
  'src/core/sessions/start-words-there.ts': { calls: 2, kind: 'wake-recheck', why: 'what a machine says of a start that was never answered; the recovery queue asks again' },
  'src/core/sessions/ensure-cwd.ts': { calls: 1, kind: 'wake-recheck', why: 'an idempotent mkdir under boundHostRead; a lost one answers try again' },
  'src/core/sessions/external-session-import.ts': { calls: 12, kind: 'wake-recheck', why: 'a background scan; a lost read skips the host until a later round' },
  'src/core/sessions/owner-stop.ts': { calls: 2, kind: 'wake-recheck', why: 'an idempotent stop; a lost one answers unknown and the next sweep sends it again' },
  'src/core/sessions/replaced-session.ts': { calls: 2, kind: 'wake-recheck', why: 'a getState read of the replaced session under its own timeout; no answer reads as not known' },
  'src/core/sessions/session-extras.ts': { calls: 1, kind: 'wake-recheck', why: 'the folder picker\'s listing under boundHostRead; a lost read answers degraded' },
  'src/core/sessions/session-lifecycle.ts': { calls: 2, kind: 'wake-recheck', why: 'a recheck a person opens reads one snapshot; a lost one says it could not check' },
  'src/core/sessions/session-rewind.ts': { calls: 2, kind: 'wake-recheck', why: 'a rewind probe; a lost one reads as none and the caller reads its own copy' },
  'src/core/sessions/session-stop.ts': { calls: 6, kind: 'wake-recheck', why: 'a stop is stored and sent again, on a schedule and when the host reconnects; a look at a session that works on behind one is asked by every reconnect too; the newest one opens a host\'s link to the runtime in its own process, which no network can drop' },
  'src/core/sessions/session-supervision.ts': { calls: 2, kind: 'wake-recheck', why: 'a lost set answers check again; a lost read serves the last known value' },
  'src/core/sessions/task-dir-place.ts': { calls: 5, kind: 'wake-recheck', why: 'an idempotent mkdir, under boundHostRead on another host' },
  'src/core/sessions/task-start.ts': { calls: 3, kind: 'wake-recheck', why: 'asks the pool whether a lost host\'s link is up before a move, and reads the local daemon\'s MCP capability (its cancel of an unconfirmed start is sessions/cancel-pending-start.ts)' },
  'src/core/sessions/cancel-pending-start.ts': { calls: 3, kind: 'wake-recheck', why: 'cancels a start nobody confirmed, for a task start (a failure asks the caller to retry after the reconnect) and a routine (a lost cancel answers unknown and the retry goes on), each under its caller\'s 8 s deadline' },
  'src/core/sessions/host-work.ts': { calls: 2, kind: 'wake-recheck', why: 'one getState read under 5 s right before an asker is told; a lost one reads as the host cannot be asked' },
  'src/core/task-dir-sweep.ts': { calls: 2, kind: 'wake-recheck', why: 'a six-hourly sweep the host checks dir by dir; a miss waits a round' },
  'src/core/transfer/pack-cleanup.ts': { calls: 2, kind: 'wake-recheck', why: 'a finished move\'s packs leave a host after the move; a lost listing or removal waits for the next sweep' },
  'src/core/transfer/records-held.ts': { calls: 2, kind: 'wake-recheck', why: 'a sweep asks whether a host holds a conversation; no answer keeps the copy here' },
  'src/core/transfer/daemon-transfer-client.ts': { calls: 2, kind: 'wake-recheck', why: 'a copy resumes from what the receiver has and retries each part' },
  'src/core/turn-snapshots/service.ts': { calls: 2, kind: 'wake-recheck', why: 'turn reads and a restore a person asks for; a lost one is a 504 they retry' },
  'src/core/turn-snapshots/settings-push.ts': { calls: 2, kind: 'wake-recheck', why: 'settings pushes, sent again on the next connect and on every change' },
  'src/core/usage/collection.ts': { calls: 1, kind: 'wake-recheck', why: 'a periodic usage scan; a lost one leaves the host unverified until the next pass' },
  'src/core/usage/session-budget.ts': { calls: 3, kind: 'wake-recheck', why: 'budget reads and sets; a lost set answers refresh first, a revision guards a resend' },
  'src/core/workspaces/daemon-client.ts': { calls: 2, kind: 'wake-recheck', why: 'workspace jobs a person starts; a lost one is a host-timeout they retry' },
  'src/providers/acp-session.ts': { calls: 3, kind: 'wake-recheck', why: 'ACP sends carry a command id the daemon dedupes; the journal is followed again after a reconnect' },
  'src/providers/codex-engine-source.ts': { calls: 4, kind: 'no-send', why: 'a Codex start on a host whose links are not up yet dials this machine\'s own daemon (loopback, 5 s deadline) only to learn which hosts share it, and sends nothing on it; a switch\'s setting check (codexStartRefusal) only looks whether the host\'s link is up' },
  'src/providers/cwd-check.ts': { calls: 1, kind: 'wake-recheck', why: 'a path probe under 5 s before a spawn, which goes on without an answer' },
  'src/providers/remote-session-manager.ts': { calls: 5, kind: 'wake-recheck', why: 'session start, send and stop; an unanswered send is asked again with dedupe, so it lands once; takeHostsNewLink only swaps an ended link for the pool\'s open one' },
  'src/providers/outbound-attachments.ts': { calls: 5, kind: 'wake-recheck', why: 'a message\'s pictures and files copied to its host before it goes, each under the command\'s own timeout: a copy lost on a dead link leaves the path with its reason on the line and the sender is told, or the line stays queued and goes again; and the local daemon\'s task directory root, read off its link, for the files a message ships' },
  'src/web/routes/files.ts': { calls: 1, kind: 'wake-recheck', why: 'file reads under boundHostRead; a lost read answers degraded' },
  'src/web/routes/replicas-status.ts': { calls: 2, kind: 'wake-recheck', why: 'a log tail read; a dead link answers 504 after 10 s' },
  'src/web/routes/slash-commands.ts': { calls: 1, kind: 'wake-recheck', why: 'command list reads under boundHostRead, with a stale cache on a miss' },

  // Only this machine's own daemon.
  'src/commands/demo-server.ts': { calls: 1, kind: 'local', why: 'the Demo\'s stop confirms with its own daemon on this machine over loopback (demo.quiesce)' },
  'src/core/feature-nodes/feature-service.ts': { calls: 1, kind: 'local', why: 'feature request frames over loopback' },
  'src/core/leader/switch/home-session-runtime.ts': { calls: 6, kind: 'local', why: 'the leader switch\'s stop and rollback of the sessions in the data home on this machine\'s own daemon (__local__, loopback): each stop has its 30 s answer bound and a lost one fails the switch stop; a re-enable lost on rollback is tried again with backoff until done' },
  'src/core/leader/switch/host-follow.ts': { calls: 2, kind: 'local', why: 'the leader switch\'s steps on this machine\'s own daemon (__local__, loopback): its host service, its trigger set and bridge dropped before the stop and pushed again on a rollback' },
  'src/core/session-channel/host-boot.ts': { calls: 3, kind: 'local', why: 'a host\'s service asks the runtime in its own process (the own-sessions link) whether a session\'s CLI is alive, under a 3 s deadline; no answer keeps the row the host\'s' },
  'src/core/hosts/host-fixture.ts': { calls: 2, kind: 'local', why: 'a test fixture daemon on a loopback URL' },
  'src/core/hosts/local-readiness.ts': { calls: 2, kind: 'local', why: 'this machine\'s own preflight and fixes' },
  'src/core/hosts/net-link.ts': { calls: 3, kind: 'local', why: 'walnut-net\'s forward, status and network-change cue, in this machine\'s daemon' },
  'src/core/projection-cache.ts': { calls: 4, kind: 'local', why: 'the phone feed relayed by this machine\'s daemon; a lost push is resent by its sweep' },
  'src/providers/engine-model-probe.ts': { calls: 1, kind: 'local', why: 'a model catalog read over loopback' },
  'src/providers/oneshot-client.ts': { calls: 2, kind: 'local', why: 'one-shot claude children run by this machine\'s daemon' },
  'src/providers/service-set-move-link.ts': { calls: 1, kind: 'local', why: 'this machine\'s own walnut-net endpoint id (net.status of its local daemon, 5 s) for a service set\'s net route; no answer stops the flip before anything moves' },
  'src/web/routes/events-v1.ts': { calls: 4, kind: 'local', why: 'the phone feed relayed by this machine\'s daemon' },
  'src/web/routes/hosts-net.ts': { calls: 1, kind: 'local', why: 'walnut-net status, in this machine\'s daemon' },
  'src/web/routes/system.ts': { calls: 2, kind: 'local', why: 'the desktop app\'s status and restart' },

  // Sends nothing on the link it takes.
  'src/core/hosts/host-connect-action.ts': { calls: 2, kind: 'no-send', why: 'Connect now only dials (and wires the wake recheck)' },
  'src/core/hosts/dial-wait.ts': { calls: 4, kind: 'no-send', why: 'dial()\'s wait for a link on its way back only peeks at the pooled link (up, reconnecting, when it dropped) and watches for it to come up; the work goes through dial()\'s quiet check after' },
  'src/core/leader/switch/setup-facts.ts': { calls: 2, kind: 'no-send', why: 'the leader switch setup\'s check only asks the pool whether the picked host\'s daemon link is up (a check row); its reads of the host go through probeHostFacts and runScriptOnHost (dial\'s quiet check), each under its own deadline' },
  'src/core/org/agents-follow.ts': { calls: 2, kind: 'no-send', why: 'asks the pool whether the old machine\'s link is up before an org node\'s move; the move itself goes through the transfer client and its link wait' },
  'src/core/sessions/engine-switch.ts': { calls: 3, kind: 'no-send', why: 'asks the pool whether the old host\'s link is up (a move from a host that is gone)' },
  'src/core/sessions/host-lost.ts': { calls: 3, kind: 'no-send', why: 'asks the pool whether a link is up, and dials one under its own deadline to see whether the host answers; no work rides it' },
  'src/core/plugin-jobs/index.ts': { calls: 2, kind: 'no-send', why: 'only dials: the job set rides the connect' },
  'src/core/plugins/backend-runner.ts': { calls: 2, kind: 'no-send', why: 'the handover gate reads whether this leader\'s session link to a machine is up, or since when it is down (sessionWriteBound, the connection\'s own state); nothing is sent or dialled' },
  'src/web/terminal/terminal-route.ts': { calls: 2, kind: 'no-send', why: 'the route decision peeks whether an SSH host\'s daemon is connected with terminal streams (daemonRunsTerminals); the terminal and its scripts then go through dial() (host-terminal.ts, runScriptOnHost)' },
  'src/web/terminal/host-shell.ts': { calls: 2, kind: 'no-send', why: 'the orphan sweep asks the pool whether a link host is connected (hostLinkRunsScripts); its scripts then go through runScriptOnHost (dial())' },
  'src/core/routines/clock-placement.ts': { calls: 2, kind: 'no-send', why: 'asks the pool whether a link is up' },
  'src/core/session-snapshot-apply.ts': { calls: 2, kind: 'no-send', why: 'reads when a pooled link\'s daemon started' },
  'src/core/health-monitor/auto-fix.ts': { calls: 2, kind: 'no-send', why: 'a health fix reads whether the link is up and redials it; it sends no work on it' },
  'src/web/local-daemon-lane.ts': { calls: 2, kind: 'no-send', why: 'keeps the loopback link dialled' },
  'src/web/server.ts': { calls: 1, kind: 'no-send', why: 'the host warmup dials to fill the pool' },
}

/** A file listed `checks` must hold the check it names. */
const CHECK_CALLS = /\b(dial|dialDaemon|hostLinkAnswers|recheckQuiet)\(/

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** Link takings in `text` (the file at repo path `rel`): link(), dial() and the pool's lookups. */
function scan(rel: string, text: string): number {
  if (!/\blink(Within)?\(|\bdial(Daemon)?\(|Connection\b|DaemonsByHost/.test(text)) return 0
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const resolves = (spec: string, target: string) =>
    spec.startsWith('.') && path.posix.join(path.posix.dirname(rel), spec).replace(/\.js$/, '.ts') === target
  let linkModule = false
  let linkWithinModule = false
  let dialModule = rel === DIAL_MODULE
  const imports = (n: ts.Node): void => {
    const spec = (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteralLike(n.moduleSpecifier)
      ? n.moduleSpecifier.text
      : ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])
        ? n.arguments[0].text : null
    if (spec !== null) {
      if (resolves(spec, LINK_MODULE)) linkModule = true
      if (resolves(spec, LINK_WITHIN_MODULE)) linkWithinModule = true
      if (resolves(spec, DIAL_MODULE)) dialModule = true
    }
    ts.forEachChild(n, imports)
  }
  imports(sf)
  let n = 0
  const visit = (node: ts.Node): void => {
    // Types never take a link: `ReturnType<typeof getDaemonConnection>` is fine.
    if (ts.isTypeNode(node)) return
    if (ts.isIdentifier(node) && LOOKUPS.has(node.text)) {
      const p = node.parent
      const declared = ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isFunctionDeclaration(p)
        || (ts.isPropertyAssignment(p) && p.name === node)
      if (!declared) n++
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null
      if (name === 'link' && linkModule) n++
      if (name === 'linkWithin' && linkWithinModule) n++
      if ((name === 'dial' || name === 'dialDaemon') && dialModule && ts.isIdentifier(callee)) n++
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return n
}

describe('quiet link ratchet', () => {
  const found = new Map<string, number>()
  for (const abs of sourceFiles(path.join(repoRoot, 'src'))) {
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/')
    if (EXEMPT.has(rel)) continue
    const n = scan(rel, fs.readFileSync(abs, 'utf8'))
    if (n > 0) found.set(rel, n)
  }

  it('every place that takes a daemon link is listed with what keeps work off a link that died out of sight', () => {
    const unlisted = [...found].filter(([f, n]) => SENDERS[f]?.calls !== n)
      .map(([f, n]) => `${f}: ${n} link call(s), listed ${SENDERS[f]?.calls ?? 'nowhere'}`)
    expect(unlisted, 'A new call that takes a daemon link: send work through dial() (src/core/hosts/host-exec.ts) '
      + 'or ask hostLinkAnswers first, or list the file in SENDERS with kind wake-recheck and why a send lost '
      + 'on a dead link before the wake recheck finds it is acceptable there.').toEqual([])
  })

  it('every listed file still takes a link (the list only shrinks)', () => {
    expect(Object.keys(SENDERS).filter((f) => !found.has(f)), 'Take these off SENDERS.').toEqual([])
  })

  it('a file listed as checking holds its check', () => {
    const missing = Object.entries(SENDERS).filter(([f, e]) => e.kind === 'checks'
      && !CHECK_CALLS.test(fs.readFileSync(path.join(repoRoot, f), 'utf8'))).map(([f]) => f)
    expect(missing).toEqual([])
  })

  it('sees link(), dial() and the lookups when they are there, and nothing else', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiet-link-ratchet-'))
    try {
      const text = [
        "import { link } from './link.js'",
        "import { dial } from './host-exec.js'",
        "import { getConnectedDaemonConnection } from '../../providers/daemon-connection.js'",
        '// link(host) and dial(host) in a comment never count',
        "const s = 'getDaemonConnection(host, t)'",
        'await link(host)',
        "await (await import('./link.js')).link(host)",
        'await dial(host, 5_000)',
        'getConnectedDaemonConnection(host)?.send("exec.run", {})',
        'getPooledSnapshotConnection(host)',
        'const pick = dc.listConnectedDaemonsByHost',
        'type C = ReturnType<typeof getConnectedDaemonConnection>',
        'w.dial(x)',
      ].join('\n')
      fs.writeFileSync(path.join(dir, 'probe.ts'), text)
      expect(scan('src/core/hosts/probe.ts', text)).toBe(6)
      // The same calls in a file that imports neither module: only the lookups count.
      expect(scan('src/core/other/probe.ts', text.replace(/'\.\/(link|host-exec)\.js'/g, "'./elsewhere.js'"))).toBe(3)
      // A file that holds only a lookup is still read.
      expect(scan('src/core/other/probe.ts', 'getPooledSnapshotConnection(host)')).toBe(1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
