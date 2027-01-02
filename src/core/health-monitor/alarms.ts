/**
 * The built-in alarms. Each threshold is a starting point read off the
 * maintainer's production logs (2026-11-08); a person or an agent changes one
 * through the Health page or `health_alarm_set`, which stores an override and
 * never edits this list.
 *
 * Log alarms are not listed here: every kind of warn or error line gets its own
 * instance from log-alarms.ts.
 */

import { LOOP_DOWN_METRIC } from '../watch-guard/loops.js'
import type { AlarmDef } from './types.js'
import {
  HISTOGRAM_STALL_MESSAGE, MACHINE_STALL_RECORD_MESSAGE, PROBE_LATE_MESSAGE, SHORT_HOLD_RECORD_MESSAGE, SHORT_HOLDS_CAPPED_MESSAGE, STALL_LOG_SUBSYSTEM, STALL_MACHINE_METRIC,
  STALL_OWN_METRIC,
} from '../stall-cause.js'
import { signatureKey } from './signature.js'
import { USAGE_ALARMS } from './usage-alarms.js'
import { DISK_FULL_METRIC } from '../replication/disk-full.js'
import { DISK_WRITTEN_DAY_METRIC } from './collect.js'
import { DELIVERY_STUCK_METRIC, STUCK_LOG_LINE } from '../sessions/delivery-stuck-names.js'
import { HOST_BUSY_METRIC } from '../hosts/busy-count.js'
import { HOST_SHELL_BROKEN_METRIC } from '../hosts/shell-broken-count.js'
import { LINKS_CUT_METRIC } from '../hosts/links-cut-count.js'
import { POD_WAIT_METRIC } from '../pods/pod-wait-metric.js'
import { POD_UNSAVED_LINE, POD_UNSAVED_METRIC } from '../pods/unsaved-metric.js'
import { LINK_CLOSED_LOG_LINE, LOST_IN_UPDATE_LOG_LINE, LOST_TOGETHER_LOG_LINE } from '../../providers/link-lost-metric.js'

/**
 * The stalls the event-loop monitor logs. The probe line is the event the two stall
 * alarms judge (by length and cause). The histogram line reports the same holds from a
 * 5 s window; one it sees and the probe misses is under the probe's 1 s interval, so
 * under the stall alarms' 1 s threshold too. The flight recorder's records of those short
 * holds (up to 30 an hour and, on macOS, 10 more of gaps that read starved, then one counting
 * line) are the histogram line's detail. The flight record of a stall the machine caused is the
 * detail of what `eventloop.starved` measures (stall-cause.ts MACHINE_STALL_RECORD_MESSAGE).
 */
const STALL_LOG_LINES = [
  signatureKey(STALL_LOG_SUBSYSTEM, PROBE_LATE_MESSAGE),
  signatureKey(STALL_LOG_SUBSYSTEM, HISTOGRAM_STALL_MESSAGE),
  signatureKey(STALL_LOG_SUBSYSTEM, SHORT_HOLD_RECORD_MESSAGE),
  signatureKey(STALL_LOG_SUBSYSTEM, SHORT_HOLDS_CAPPED_MESSAGE),
  signatureKey(STALL_LOG_SUBSYSTEM, MACHINE_STALL_RECORD_MESSAGE),
]

/**
 * The most the server's process may write to disk in 24 hours before `disk.written` rings.
 *
 * Read off the maintainer's Mac (the kernel's count per process). 2026-12-08 to 12-10: 89 GiB and
 * 72 GiB a day, about half of it what a start on a new build writes (58 and 44 starts a day) and
 * half files and rows written again unchanged while sessions run. With those writers changed, the
 * days from 08:00 UTC of 12-10, 12-11 and 12-12 came to 57, 36 and 30 GiB. What the 30 are made of
 * (52 starts that day):
 *  - the ten minutes after each start: 12 GiB, about 6 more than those minutes write otherwise;
 *  - the daily backup's staged copy of every database (backup/sqlite-snapshot.ts): about 2.4;
 *  - the rest, a median of 11 MB a minute.
 * 36 is that day and a fifth. The 36 GiB day, read before the last two writers were changed, is
 * inside it; a writer that comes back at the size of any one removed (1.5 to 5 GiB a day each) on
 * top of a busy day is not. A person changes it on the Health page.
 */
export const DISK_WRITTEN_BUDGET_GB = 36

export const BUILTIN_ALARMS: readonly AlarmDef[] = [
  {
    id: 'disk.free',
    title: 'Disk space low',
    description: 'Free space on the disk that holds Walnut\'s data. Walnut frees what it can rebuild first.',
    metric: 'disk.free_gb', kind: 'gauge', stat: 'min', periodMin: 5, comparison: '<', threshold: 30,
    evaluationPeriods: 3, datapointsToAlarm: 3, missing: 'missing',
    also: { metric: 'disk.used_pct', stat: 'max', comparison: '>', threshold: 85 },
    unit: 'GB', action: { autoFix: 'disk-sweep', then: 'fix-task', card: true, graceMin: 30 },
  },
  {
    // 2026-12-09: the server wrote 89 GiB to the maintainer's Mac in a day, its files no larger at
    // the end (stores and exports written again with the text they already held, whole rows of a
    // database replaced for one field). Nothing rang: a file written over takes no space. The
    // threshold is DISK_WRITTEN_BUDGET_GB (its reasons there).
    id: 'disk.written',
    title: 'Server writes too much to disk',
    description: 'What the Walnut server\'s own process wrote to disk in the last 24 hours. Files written over and over take no space, so the disk-space alarm stays quiet, but they wear the SSD. The log\'s "memory sample" lines name the files (diskTop).',
    metric: DISK_WRITTEN_DAY_METRIC, kind: 'gauge', stat: 'last', periodMin: 5, comparison: '>', threshold: DISK_WRITTEN_BUDGET_GB,
    evaluationPeriods: 2, datapointsToAlarm: 2, missing: 'missing',
    unit: 'GB per day', action: { then: 'fix-task' },
  },
  {
    id: 'host.link',
    title: 'Host link keeps dropping',
    description: 'How often the link to a host is lost in an hour. A few a day is a network; this many is a bug or a broken route.',
    metric: 'host.link.lost{host=*}', kind: 'counter', stat: 'sum', periodMin: 60, comparison: '>', threshold: 6,
    evaluationPeriods: 2, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: 'per hour', action: { autoFix: 'host-reconnect', then: 'fix-task', graceMin: 60 }, logLines: [LINK_CLOSED_LOG_LINE, LOST_IN_UPDATE_LOG_LINE].map((l) => signatureKey('session', l)),
  },
  {
    // The losses host.link leaves out ('after-signal'): 2026-12-23, nine sleeps in 90 minutes, no alarm.
    // In the 7 days of power log before it, every hour with more than 3 sleeps was on battery. A Mac
    // whose own setting lets it sleep on power is never counted, nor is another system's sleep.
    // A fix task and not a card: an agent can read why it slept, and Walnut's own hold may be at fault.
    id: 'host.asleep',
    title: 'This computer keeps falling asleep while plugged in',
    description: 'The machine the Walnut server runs on slept again and again within an hour, though it is on power and set to never sleep there, and each sleep cut the links to every host and stopped the timers. The links are not broken. On a Mac, read `pmset -g log`: the line "Entering Sleep state due to" names the kind of sleep, and the lines just before it the charger and what still held sleep off.',
    metric: `${LINKS_CUT_METRIC}{cause=sleep}`, kind: 'counter', stat: 'sum', periodMin: 60, comparison: '>', threshold: 3,
    evaluationPeriods: 1, datapointsToAlarm: 1, missing: 'notBreaching',
    unit: 'per hour', action: { then: 'fix-task' },
  },
  {
    id: 'host.network_flaps',
    title: 'This computer\'s network keeps changing',
    description: 'The network of the machine the Walnut server runs on changed again and again within an hour, and each change cut the links to its hosts. Look at that machine\'s Wi-Fi, VPN or cable, not at the hosts.',
    metric: `${LINKS_CUT_METRIC}{cause=network}`, kind: 'counter', stat: 'sum', periodMin: 60, comparison: '>', threshold: 6,
    evaluationPeriods: 2, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: 'per hour', action: { then: 'fix-task' },
  },
  {
    // host.link counts each host's own losses, so a machine that drops all of them a few times an hour
    // read OK everywhere (links-lost-together.ts). One cut is a bad moment; three in an hour is a fault.
    id: 'host.links_together',
    title: 'All host links keep dropping at once',
    description: 'Links to five or more hosts were lost within two minutes, again and again within an hour, with no sleep or network change of this computer behind it. The hosts are not at fault: look at what the links share. On this computer that is its load (the event-loop stall records name a starved machine), walnut-net (its log and why it last ended) and the network; for pods, the cluster they run on.',
    metric: `${LINKS_CUT_METRIC}{cause=together}`, kind: 'counter', stat: 'sum', periodMin: 60, comparison: '>', threshold: 2,
    evaluationPeriods: 1, datapointsToAlarm: 1, missing: 'notBreaching',
    unit: 'per hour', action: { then: 'fix-task' }, logLines: [signatureKey('session', LOST_TOGETHER_LOG_LINE)],
  },
  {
    // Counted once per refused call and per cap (core/hosts/busy-count.ts), never from the request log's level:
    // that log keeps one warn per caller, host and cap an hour, so it cannot say how often a cap
    // stays full (2026-12-12: 1,301 refused calls in a day while log.spike read OK).
    // 10 an hour, not 30 (2026-12-23): 100 calls were refused in a day, 14 in the worst hour, and it read
    // OK; apart from a caller's own pace, real use then met a full cap once an hour at most.
    id: 'host.busy',
    title: 'Host calls wait for a free place',
    description: 'Calls to a host refused because a cap was full, so nothing ran (host_exec, host_copy, host_http, host_mcp_call). Each call counts once: while it waits, its gateway asks again every few seconds under the same id, and each ask is refused and logged again, so the log holds several lines per call (2026-12-12 22Z: 120 lines, 18 calls). `cap` names which: task (the calling task\'s own places; a long run refused there while its own runs are live is the task\'s own pace and counts apart, as host.busy.paced), task-waits (its places for runs that only wait), host or host-waits (the host\'s places for all tasks), host-side (the host\'s own wait caps), copies-task, copies-all, copies-big (a file over 16 MB that waited an hour for one of the places big files have), http-task or mcp-task. For host_exec the log line "host exec: cap full, nothing ran" names who held them.',
    metric: `${HOST_BUSY_METRIC}{cap=*,host=*}`, kind: 'counter', stat: 'sum', periodMin: 60, comparison: '>=', threshold: 10,
    evaluationPeriods: 1, datapointsToAlarm: 1, missing: 'notBreaching',
    unit: 'refused calls per hour', action: { then: 'fix-task' },
  },
  {
    // Two of three periods: one failed start (a full process table for a second) files no task, and a
    // broken PATH shows in each while its triggers run every few minutes (2026-12-22: 30 failures in 5 minutes).
    id: 'host.shell_broken',
    title: 'A host cannot run commands',
    description: 'Trigger checks failed on this host, and so did the trivial command its Walnut server ran right after with the same environment ("env sh -c :"): nothing started by name runs there, whatever the script. Look at that server\'s own environment first (a broken PATH, no free process): its log line "trigger run" with fault host_shell carries the command\'s own error as controlError. The triggers stay armed, count none of these failures and run again every few minutes, so nothing in their scripts needs a change.',
    metric: `${HOST_SHELL_BROKEN_METRIC}{host=*}`, kind: 'counter', stat: 'sum', periodMin: 5, comparison: '>=', threshold: 1,
    evaluationPeriods: 3, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: 'failed checks per 5 min', action: { then: 'fix-task' },
  },
  {
    id: 'eventloop.stall',
    title: 'Server event loop stalls',
    description: 'The longest event-loop hold in each minute that Walnut\'s own work caused (code, garbage collection or a blocking call). While it is high every page and every send waits.',
    metric: STALL_OWN_METRIC, kind: 'gauge', stat: 'max', periodMin: 1, comparison: '>', threshold: 1000,
    evaluationPeriods: 10, datapointsToAlarm: 6, missing: 'notBreaching',
    unit: 'ms', action: { then: 'fix-task' }, logLines: STALL_LOG_LINES,
  },
  {
    // The machine's share of the stalls (stall-cause.ts): no Walnut code ran in
    // them, so there is nothing for a fix task to fix. Low memory, swap and a
    // nearly full disk have alarms of their own.
    id: 'eventloop.starved',
    title: 'Machine too busy to run the server',
    description: 'The longest event-loop delay in each minute while the machine did not run the server (CPU or memory pressure, swap). Walnut code was not running; pages and sends still wait.',
    metric: STALL_MACHINE_METRIC, kind: 'gauge', stat: 'max', periodMin: 1, comparison: '>', threshold: 1000,
    evaluationPeriods: 10, datapointsToAlarm: 6, missing: 'notBreaching',
    unit: 'ms', action: { then: 'none' }, logLines: STALL_LOG_LINES,
  },
  {
    id: 'send.delivery',
    title: 'Messages slow to reach a running session',
    description: 'The slowest send into a live session (its stdin, or into a running turn) in each 10 minutes.',
    metric: 'send.delivery.live', kind: 'gauge', stat: 'max', periodMin: 10, comparison: '>', threshold: 15_000,
    evaluationPeriods: 3, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: 'ms', action: { then: 'fix-task' },
  },
  {
    // The machine's share of slow live sends (delivery-latency.ts starvedMs): the time the
    // event loop's holds read starved or paging (machine-starved-ledger.ts). 2026-12-12: the
    // Mac woke from hibernation at 1 % battery, load 490 on 14 cores and 57 MB free, and
    // three live sends took 27 to 46 s, all inside that episode. No Walnut code path is there
    // to fix; the loop's own starved alarm, memory and a full disk have alarms of their own.
    id: 'send.delivery.starved',
    title: 'Machine too busy to deliver messages',
    description: 'The slowest send into a live session in each 10 minutes, counting only its time inside a stretch when the machine did not run the server (CPU or memory pressure, swap). Walnut code was not what made it slow.',
    metric: 'send.delivery.live.machine', kind: 'gauge', stat: 'max', periodMin: 10, comparison: '>', threshold: 15_000,
    evaluationPeriods: 3, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: 'ms', action: { then: 'none' },
  },
  {
    id: 'send.resume',
    title: 'Messages slow to wake a stopped session',
    description: 'The slowest send that had to start the session again, in each 30 minutes.',
    metric: 'send.delivery.resume', kind: 'gauge', stat: 'max', periodMin: 30, comparison: '>', threshold: 120_000,
    evaluationPeriods: 2, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: 'ms', action: { then: 'fix-task' },
  },
  {
    // The machine's share of slow resumes (delivery-latency.ts): a CLI started on this
    // machine under memory pressure waited on paging. 2026-11-11: local resumes took 47
    // to 189 s with swap 7.8 of 9.2 GB and 20 GB in the compressor, while the same
    // resumes on a cloud host took 1 to 4 s. No Walnut code path is there to fix; memory
    // pressure, swap and a full disk have alarms of their own.
    id: 'send.resume.starved',
    title: 'Machine too short of memory to start sessions',
    description: 'The slowest start of a stopped session on this machine while its memory was under pressure, in each 30 minutes. The session started late because the machine was paging, not because of Walnut.',
    metric: 'send.delivery.resume.machine', kind: 'gauge', stat: 'max', periodMin: 30, comparison: '>', threshold: 120_000,
    evaluationPeriods: 2, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: 'ms', action: { then: 'none' },
  },
  {
    // 15 minutes is one whole wake (core/pods/manager.ts OPEN_DEADLINE_MS). A wake
    // normally takes seconds to a few minutes and a new pod a few minutes, so past it a wake failed.
    id: 'pods.slow_wake',
    title: 'Messages wait long for a task\'s pod',
    description: 'The longest wait of a delivered message for its task\'s pod to be ready (woken, opened, or made again), in each 30 minutes. The log line "message delivered" with podWaitMs names the session; the lines that start with "pods:" for its pod say why: a wake that failed and was tried again, a pod made again, or no free place under the cap (then raise the cap or let pods sleep sooner; nothing is broken). The message was delivered once the pod was ready; the resume itself is counted by send.resume. A task that breaks its pod on purpose carries the tag trial:pods and is not counted.',
    metric: POD_WAIT_METRIC, kind: 'gauge', stat: 'max', periodMin: 30, comparison: '>', threshold: 15 * 60_000,
    evaluationPeriods: 1, datapointsToAlarm: 1, missing: 'notBreaching',
    unit: 'ms', action: { then: 'fix-task' },
  },
  {
    id: 'pods.save_failed',
    title: 'A task\'s pod is not being saved',
    description: 'Pods whose regular save failed, or did not end within 3 minutes, in the last 30 minutes. Such a pod stands still while each try lasts; a later failed try ends it, and it goes back to its last good save, without what it did since. The log line "pods: a pod is not being saved" names the pod and what its cluster said.',
    metric: POD_UNSAVED_METRIC, kind: 'counter', stat: 'sum', periodMin: 30, comparison: '>=', threshold: 1,
    evaluationPeriods: 1, datapointsToAlarm: 1, missing: 'notBreaching',
    unit: 'pods', action: { then: 'fix-task' }, logLines: [signatureKey('session', POD_UNSAVED_LINE)],
  },
  {
    // 2026-12-11: a note to a stopped task waited 230 hours, its sender told once on day one and
    // nobody after (sessions/delivery-stuck.ts). Any message still waiting past the stuck limit rings.
    id: 'delivery.stuck',
    title: 'Messages stuck on their way',
    description: 'Messages still waiting to reach their session (held for its next message, or in its queue) for more than 3 days and an hour; a person\'s own message, or one a Stop set aside, waits for their retry and is not counted. GET /api/delivery/stuck lists exactly the ones counted (and the spared ones); GET /api/delivery?state=held (and state=queued, state=parked) lists them with why each waits and whether its sender was told. Settle each held one: read it, then POST /api/delivery/<message id>/settle with {"action":"close","why":"..."} when it is stale or said elsewhere (its sender is told; the usual case), or {"action":"deliver","why":"..."} when its reader must still get it now (it wakes the session with everything held for it; refused for a snoozed task). A stuck queue row is a delivery bug: find why it did not go, then send it (POST /api/v1/messages/<id>/send-now) or remove it (DELETE /api/v1/sessions/<session>/queue/<id>).',
    metric: DELIVERY_STUCK_METRIC, kind: 'gauge', stat: 'last', periodMin: 10, comparison: '>=', threshold: 1,
    evaluationPeriods: 2, datapointsToAlarm: 2, missing: 'missing',
    unit: 'messages', action: { then: 'fix-task' }, logLines: [signatureKey('session', STUCK_LOG_LINE)],
  },
  {
    id: 'session.hung',
    title: 'Sessions look hung',
    description: 'Sessions that gave no output for 5 minutes after a message reached them, at the 30-second session check.',
    metric: 'session.hung', kind: 'gauge', stat: 'min', periodMin: 1, comparison: '>=', threshold: 3,
    evaluationPeriods: 15, datapointsToAlarm: 15, missing: 'notBreaching',
    unit: 'sessions', action: { then: 'fix-task' },
  },
  {
    id: 'process.fd',
    title: 'Open files keep growing',
    description: 'Files and sockets the server holds open. A leak ends in EMFILE and a dead server.',
    metric: 'process.fd', kind: 'gauge', stat: 'min', periodMin: 1, comparison: '>', threshold: 1000,
    evaluationPeriods: 10, datapointsToAlarm: 10, missing: 'missing',
    unit: 'files', action: { then: 'fix-task' },
  },
  {
    id: 'memory.pressure',
    title: 'Memory pressure',
    description: 'The machine\'s memory pressure (0 normal, 1 warn, 2 critical). Walnut already sheds its own background memory.',
    metric: 'memory.pressure', kind: 'gauge', stat: 'min', periodMin: 1, comparison: '>=', threshold: 1,
    evaluationPeriods: 30, datapointsToAlarm: 30, missing: 'missing',
    unit: 'level', action: { then: 'fix-task' },
  },
  {
    id: 'server.restarts',
    title: 'Server restarts on its own',
    description: 'Times this server started again on the build it already ran (a crash and its respawn, a relaunch) in the last 24 hours. Deploys and updates start a new build and are not counted: the deploy queue paces those. A Mac app update restarts the server on its build on purpose and is not counted either, nor is a restart of the machine itself (a reboot, a power loss), which server.machine_reboots_24h counts.',
    metric: 'server.unplanned_restarts_24h', kind: 'gauge', stat: 'last', periodMin: 5, comparison: '>=', threshold: 2,
    evaluationPeriods: 1, datapointsToAlarm: 1, missing: 'missing',
    unit: 'per day', action: { then: 'fix-task' },
  },
  {
    id: 'server.shutdown',
    title: 'Server shutdown runs out of time',
    description: 'Times this server\'s graceful shutdown did not finish and was cut off, in the last 24 hours.',
    metric: 'server.shutdown_bails_24h', kind: 'gauge', stat: 'last', periodMin: 5, comparison: '>=', threshold: 1,
    evaluationPeriods: 1, datapointsToAlarm: 1, missing: 'missing',
    unit: 'per day', action: { then: 'fix-task' },
  },
  {
    id: 'status.mismatch',
    title: 'Task statuses disagree with their facts',
    description: 'Open tasks whose status the hourly check re-derived last time and found wrong again, so Walnut\'s own fix did not hold.',
    metric: 'status.mismatches', kind: 'gauge', stat: 'last', periodMin: 5, comparison: '>', threshold: 0,
    evaluationPeriods: 1, datapointsToAlarm: 1, missing: 'missing',
    unit: 'tasks', action: { autoFix: 'status-recheck', then: 'fix-task', graceMin: 60 },
  },
  {
    // Walnut Health's own errors (notifications/health-investigate.ts): one instance per
    // category, so a category is one investigation however many errors it holds.
    id: 'health.errors',
    title: 'Background errors keep happening',
    description: 'Walnut Health\'s errors of one kind that are still open and keep happening (3 times or more, or for 30 minutes), except a host that cannot be reached when the remote host alarm watches it. An agent looks into them: it fixes what is safe to undo by itself and tells you only about a possible problem.',
    metric: 'health.errors{category=*}', kind: 'gauge', stat: 'last', periodMin: 5, comparison: '>=', threshold: 1,
    evaluationPeriods: 2, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: 'errors', action: { then: 'fix-task' },
  },
  {
    // A host down for a reason Walnut has to clear (hosts/host-down-gauge.ts). A login of the
    // person's is theirs to do and has its own notice and letter, so it is not counted here.
    id: 'host.down',
    title: 'Remote host stays down',
    description: 'A configured remote host that has not connected for 30 minutes, for a reason Walnut has to clear (a network, its Walnut server, a machine that stopped answering). Walnut dials it again; an agent looks into one that stays down.',
    // A minute with no sample is a host whose state nobody knows yet (a dial running after a
    // restart, host-down-gauge.ts hostDownReading): such a period neither rings nor recovers.
    metric: 'host.down{host=*}', kind: 'gauge', stat: 'last', periodMin: 10, comparison: '>=', threshold: 1,
    evaluationPeriods: 3, datapointsToAlarm: 3, missing: 'missing',
    unit: '', action: { autoFix: 'host-reconnect', then: 'fix-task', graceMin: 30 },
  },
  {
    // A copy target that answered disk_full (replication/round-outage.ts reports the gauge
    // while it stands): a host or the companion whose disk takes no new file, bytes or inodes.
    // 2026-12-07 clouddev ran out of inodes; the only sign on the Mac was a log spike.
    id: 'replica.disk_full',
    title: 'A host\'s disk is full',
    description: 'A host server or the companion answers that its disk takes no new file (no space or no inodes left), so Walnut\'s copies to it wait. An agent frees what can be rebuilt there.',
    // notBreaching: the gauge lives in the leader's process, so after a restart a target no
    // round has met yet reads OK until a round finds its disk full again.
    metric: `${DISK_FULL_METRIC}{target=*}`, kind: 'gauge', stat: 'last', periodMin: 5, comparison: '>=', threshold: 1,
    evaluationPeriods: 2, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: '', action: { then: 'fix-task' },
  },
  {
    // The clocks that tell someone something later (watch-guard/loops.ts), this monitor's own
    // excepted: the watch pass reads that one (watch-guard/sources.ts).
    id: LOOP_DOWN_METRIC,
    title: 'A background watch stopped working',
    description: 'One of Walnut\'s own clocks that tell somebody something later (missed runs, re-checks of open asks, held messages) hangs, stopped, or fails every time, so what it should say goes unsaid. An agent finds out why.',
    metric: `${LOOP_DOWN_METRIC}{loop=*}`, kind: 'gauge', stat: 'last', periodMin: 5, comparison: '>=', threshold: 1,
    evaluationPeriods: 2, datapointsToAlarm: 2, missing: 'notBreaching',
    unit: '', action: { then: 'fix-task' },
  },
  {
    id: 'ssh.login',
    title: 'Remote sign-in expires soon',
    description: 'This machine\'s SSH certificate for remote hosts expires within 3 hours. Only you can renew it; its own letter tells you how.',
    metric: 'ssh.cert.expiring', kind: 'gauge', stat: 'last', periodMin: 1, comparison: '>=', threshold: 1,
    evaluationPeriods: 1, datapointsToAlarm: 1, missing: 'notBreaching',
    unit: '', action: { then: 'none' },
  },
  ...USAGE_ALARMS,
]

/** The person's own alarms on their own command metrics (custom-metrics.ts, from config). */
let custom: readonly AlarmDef[] = []

export function setCustomAlarms(defs: readonly AlarmDef[]): void {
  custom = defs
}

/** Every alarm with a def of its own: the built-ins, then the person's own. */
export function allAlarms(): readonly AlarmDef[] {
  return custom.length ? [...BUILTIN_ALARMS, ...custom] : BUILTIN_ALARMS
}

/** Each kind of log line an alarm watches (AlarmDef.logLines) → the first alarm that does. */
export function logLineOwners(defs: readonly AlarmDef[] = allAlarms()): Map<string, AlarmDef> {
  const out = new Map<string, AlarmDef>()
  for (const d of defs) for (const sig of d.logLines ?? []) if (!out.has(sig)) out.set(sig, d)
  return out
}

/** A built-in's or a custom alarm's def by its id. */
export function builtinAlarm(id: string): AlarmDef | undefined {
  return BUILTIN_ALARMS.find((d) => d.id === id) ?? custom.find((d) => d.id === id)
}
