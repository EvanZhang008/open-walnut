import { describe, it, expect } from 'vitest';
import { EVERY_EXPERIMENT, EXPERIMENTAL_FEATURES, GRADUATED_EXPERIMENTS, GRADUATED_THREADS_EXPERIMENTS, RETIRED_THREADS_EXPERIMENTS, THREADS_BY_RUN, effectiveExperimentalFlags, experimentSummary, experimentalEnabled, keepsOwnSwitch, needsThreads, validExperimentalFlags } from '../../src/core/experimental.js';
import { HELP_MAX } from '../web/ui-words-scan.js';
import { workerStatus } from '../../src/core/worker-status.js';
import { childrenByParent, completeStatusFacts, statusOf, type StatusFacts } from '../../src/core/user-status-sync.js';
import type { Task } from '../../src/core/types.js';
import { rollUpAsks, wakesByItself, type UserStatus } from '../../src/core/user-status.js';

const NOW = Date.parse('2026-11-11T01:00:00Z');
const waiting: UserStatus = { state: 'waiting', kind: 'task', waitingOn: 'Its worker' };
const task = (id: string, parent?: string, status?: UserStatus): Task => ({
  id, title: `Task ${id}`, phase: 'NEED_ACTION', session_id: `s-${id}`,
  ...(parent ? { parent_task_id: parent } : {}), ...(status ? { user_status: status } : {}),
} as Task);
function facts(tasks: Task[], enabled: boolean): StatusFacts {
  const f: StatusFacts = {
    followWorkers: enabled, sessions: new Map(tasks.map((t) => [t.session_id!, { processStatus: 'idle' }])),
    sessionsOf: new Map(tasks.map((t) => [t.id, [t.session_id!]])), titles: new Map(),
    letters: new Map(), choices: new Map(), requestsFrom: new Map(), triggers: new Map(), schedules: new Map(),
  };
  completeStatusFacts(f, tasks);
  return f;
}

/**
 * What "Every experiment on" reads for an experiment never set alone: on, unless it keeps its own switch
 * (then its default). A part of Threads in the set comes on with the Threads that turns on (its
 * registry `inThreadsSet`, 2026-12-19: tests/core/threads-part-values.test.ts); one out of it reads
 * as any other experiment.
 */
const underEvery = (f: (typeof EXPERIMENTAL_FEATURES)[number]): boolean => {
  if (needsThreads(f.id) && 'inThreadsSet' in f && f.inThreadsSet === true) return true;
  const own = 'ownSwitchOnly' in f && f.ownSwitchOnly === true;
  return !own || f.default;
};

describe('experimental choices', () => {
  it('every registered experiment starts as its registry default and only a boolean overrides it', () => {
    // An experiment that graduated by its default keeps its switch: a stored false still turns it off
    // (follower_on_every_host ended on, into GRADUATED_EXPERIMENTS). The one-service experiments went on
    // by default on 2026-11-24 (docs/plan/one-service-every-host.md), per-role tool listing on 2026-11-26
    // (checked against 5 days of real sessions: docs/reference/walnut-tools.md), the Antigravity engine on
    // 2026-11-29 (the maintainer judged its account risk acceptable), a long conversation moving as a summary on
    // 2026-12-30 (walked to another machine and back with a made-up one).
    expect(EXPERIMENTAL_FEATURES.filter((f) => f.default).map((f) => f.id).sort()).toEqual(['antigravity_engine', 'host_call_entry', 'host_runs_sessions', 'in_process_daemon', 'mcp_tools_by_role', 'move_carries_engine_data', 'move_writes_summary', 'service_launcher', 'work_survives_restart']);
    for (const feature of EXPERIMENTAL_FEATURES) {
      expect(experimentalEnabled(undefined, feature.id)).toBe(feature.default);
      expect(experimentalEnabled({}, feature.id)).toBe(feature.default);
      expect(experimentalEnabled({ [feature.id]: true }, feature.id)).toBe(true);
      expect(experimentalEnabled({ [feature.id]: false }, feature.id)).toBe(false);
    }
    expect(validExperimentalFlags({ future_flag: true })).toBe(true);
    for (const bad of [null, [], true, 'true', { leader_status_follows_workers: 'false' }]) expect(validExperimentalFlags(bad)).toBe(false);
  });

  it('"every experiment on" turns on every experiment never set alone, and a choice of its own still wins', () => {
    // The switch over all of them must never be taken for an experiment's own id.
    expect(EXPERIMENTAL_FEATURES.map((f) => f.id)).not.toContain(EVERY_EXPERIMENT);
    const [first, ...rest] = EXPERIMENTAL_FEATURES;
    const flags = { [EVERY_EXPERIMENT]: true, [first.id]: false };
    expect(experimentalEnabled(flags, first.id)).toBe(false);
    // One that keeps its own switch stays at its registry default (off, or on for one that graduated by its default).
    for (const feature of rest) expect(experimentalEnabled(flags, feature.id), feature.id).toBe(underEvery(feature));
    for (const feature of EXPERIMENTAL_FEATURES) expect(experimentalEnabled({ [EVERY_EXPERIMENT]: false }, feature.id)).toBe(feature.default);
    expect(validExperimentalFlags(flags)).toBe(true);
  });

  it('an experiment that copies or downloads all of the data, moves where sessions run, can cost an outside account, or is a part of the Threads plan keeps its own switch: "every experiment on" never turns it on', () => {
    // The standby copy and the weekly restore drill: on a machine with every experiment on they
    // would start copying the data folder and downloading the whole backup without being asked.
    // Each computer running its own sessions changes which machine runs and watches them; a second
    // service on a computer another Walnut serves changes which service runs this Walnut's sessions there.
    // The five parts of the Threads plan (2026-11-25): each changes what agents write or runs a model
    // on a schedule, and each is measured alone, so none comes on with the rest.
    const own = EXPERIMENTAL_FEATURES.filter((f) => keepsOwnSwitch(f.id)).map((f) => f.id);
    // Macs running one Walnut service changes what runs on machines that may be other people's.
    // The Antigravity engine (2026-11-29): a breach of its terms can cost the person their Antigravity access.
    // A new card checked by a model's verdict (2026-11-30): it changes his cards by a model.
    // A card that fades as it leaves (2026-12-02): its motion is judged alone.
    // The reply as the card (2026-12-02): it changes what every agent writes and every card shows.
    // Sessions read on after a restart (2026-12-04): turned on by hand and watched over one restart first.
    // Work handed on with his quoted words takes their thread (2026-12-04): it moves his cards, measured alone.
    // Quiet thread cards start folded (2026-12-04): it changes how every card first shows, judged alone.
    // An acknowledged card that stays greyed in place (2026-12-06): it changes how every card leaves, judged alone.
    // A Follow up field in each box of a card (2026-12-07): it changes what a card reads as read and what agents hear, judged alone.
    // The new Threads screen (2026-12-09): it changes the whole Threads view, turned on by hand once he approved it.
    // An agent's own word on each reply's kind and request (2026-12-10): it changes what every card-line agent writes, turned on with the new screen after QA.
    // The companion keeping a led host's approvals (2026-12-11): it changes which machine judges an approval.
    // A restart by handover (2026-12-11): it changes how the production server is replaced, turned on by hand.
    // A card with open work under it stays open (2026-12-12): it changes which cards close, turned on after QA.
    // A card closes as read only for his words on or about it (2026-12-13): it changes which cards close, turned on after QA.
    // Host links kept through a restart (2026-12-13): a process that outlives the server, turned on by hand.
    // The sweep of the Threads view (2026-12-14): it adds a bar and keys to every Threads view, turned on by hand once it is live.
    // Several unread replies combined into one card (2026-12-14): it changes what a card shows and runs a model, turned on by hand once it is live.
    // The Organize key (2026-12-14): it closes threads, proposes merges and sends a request to agents, turned on by hand once it is live.
    // An agent told when the work of one of its threads ended (2026-12-17): it sends agents a note that starts a turn, turned on by hand.
    // An agent asked how its unread replies on one thread are shown (2026-12-17): it sends agents a note that starts a turn, turned on by hand.
    // Task lists showing rows only (2026-12-17): it changes how the lists he uses every day look, turned on by hand once walked on his data.
    // List or Tree on the Threads list (2026-12-18): it changes how his Threads look, turned on by hand once walked on his data.
    // A tab back with the agent once his passkey is given (2026-12-21): it gives a tab to an agent without his Done, turned on by hand.
    // The voice that dips when it hears something (2026-12-22): it changes how every answer read aloud sounds, turned on by hand once heard on a real speaker.
    // The waiting sound that repeats (2026-12-23): the other choice of what a wait in voice mode sounds like, turned on by hand by whoever prefers it.
    // A lone "stop" heard over the voice (2026-12-22): it opens a second microphone stream and sends short clips to his own speech engine, turned on by hand once measured.
    // A request to a stopped session goes to the task above (2026-12-22): it changes where agents' requests go, turned on by hand once replayed.
    // Telling the task that gives way when two places ask him one decision (2026-12-23): it wakes sessions over cards that already stand, turned on by hand once the pairs it finds were read in the log.
    // His messages with different numbers read as one question (2026-12-23): it regroups what he already sees, turned on by hand once he has seen its look.
    // The lighter card (2026-12-27) changes how every card looks: turned on by hand once it is whole.
    // A host's update that hands over to the next version (2026-12-27): it changes how the Walnut server on another machine is replaced, turned on by hand.
    // The parts of Threads in the Threads set (2026-12-19) come with Threads and keep no switch of
    // their own; the three measured alone were retired on 2026-12-20 (RETIRED_THREADS_EXPERIMENTS).
    // The lighter Threads page of the iPhone app (2026-12-27): it changes the whole page he reads, turned on by hand once his own cards were compared.
    // The Chat voice key that opens the CEO's session (2026-12-29): it changes which session the key opens, so it has its own switch.
    // The bar of watched threads (2026-12-28): a new line over a list he reads all day, turned on for him once it was walked.
    // Coding tasks in a pod of a cluster (2026-12-30): it moves where sessions run and machines there cost money, turned on by hand.
    // An emoji in place of words that only say "received" (2026-12-30): it changes how every agent answers him, turned on by hand once walked.
    // The companion answering its own machine's sessions as their Walnut server (2026-12-30): it widens what a session there reads and writes, turned on by hand.
    expect(own.sort()).toEqual(['antigravity_engine', 'companion_own_machine', 'companion_owns_asks', 'door_daemon_calls', 'host_runs_sessions', 'host_service_sets', 'host_update_handover', 'macos_one_service', 'message_reactions', 'net_survives_restart', 'passkey_given_hands_back', 'plugin_backend_on_host', 'restart_handover', 'restore_drill', 'service_without_copy', 'sessions_attach_read_on', 'stopped_target_goes_up', 'switchable_leader', 'task_list_cards_hidden', 'task_pods', 'threads_light_card', 'threads_phone_light', 'threads_request_response', 'threads_watch_bar', 'voice_answer_beside', 'voice_answer_dip', 'voice_central', 'voice_stop_word', 'voice_wait_repeats']);
    for (const id of own) {
      // "Every experiment on" changes none of them: each stays at its own default (host_runs_sessions
      // graduated by its default, so it is on with or without it), and its own choice wins either way.
      const byDefault = EXPERIMENTAL_FEATURES.find((f) => f.id === id)!.default;
      expect(experimentalEnabled({ [EVERY_EXPERIMENT]: true }, id)).toBe(byDefault);
      expect(effectiveExperimentalFlags({ [EVERY_EXPERIMENT]: true })[id]).toBe(byDefault);
      expect(experimentalEnabled({ [EVERY_EXPERIMENT]: true, [id]: true }, id)).toBe(true);
      expect(experimentalEnabled({ [EVERY_EXPERIMENT]: true, [id]: false }, id)).toBe(false);
      // Its row says so, since the switch above it says "every experiment is on".
      expect(EXPERIMENTAL_FEATURES.find((f) => f.id === id)!.description).toContain('keeps its own switch');
    }
  });

  it('every experiment shows one short help line in Settings; a longer description needs a summary', () => {
    for (const feature of EXPERIMENTAL_FEATURES) {
      const line = experimentSummary(feature);
      expect(line.length, feature.id).toBeLessThanOrEqual(HELP_MAX);
      expect(line, feature.id).not.toMatch(/[–—]/);
    }
    // A registry entry may still leave `summary` out when its description is short enough.
    expect(experimentSummary({ description: 'Short.' })).toBe('Short.');
  });

  it('the resolved map keeps unknown flags and gives every registered experiment its value', () => {
    const out = effectiveExperimentalFlags({ [EVERY_EXPERIMENT]: true, chat_reading_split: false, future_flag: false });
    expect(out.future_flag).toBe(false);
    expect(out.chat_reading_split).toBe(false);
    for (const feature of EXPERIMENTAL_FEATURES) if (feature.id !== 'chat_reading_split') expect(out[feature.id], feature.id).toBe(underEvery(feature));
    const none = effectiveExperimentalFlags(undefined);
    for (const feature of EXPERIMENTAL_FEATURES) expect(none[feature.id]).toBe(feature.default);
    for (const id of GRADUATED_EXPERIMENTS) expect(none[id]).toBe(true);
    // An ended experiment's old stored false stays in the file but reads on.
    expect(effectiveExperimentalFlags({ follower_on_every_host: false }).follower_on_every_host).toBe(true);
  });

  it('a retired experiment reads off for every client, whatever an old choice on disk says, and the file keeps it', () => {
    const stored = Object.fromEntries(RETIRED_THREADS_EXPERIMENTS.map((id) => [id, true]));
    const out = effectiveExperimentalFlags({ ...stored, [EVERY_EXPERIMENT]: true });
    for (const id of RETIRED_THREADS_EXPERIMENTS) {
      expect(out[id], id).toBe(false);
      expect(effectiveExperimentalFlags(undefined)[id], id).toBe(false);
    }
    // The stored choice is only read, never rewritten.
    expect(stored.threads_audit).toBe(true);
  });

  it('a Threads switch that ended on is told on exactly when Threads are, whatever was stored, and is no registered switch', () => {
    expect([...GRADUATED_THREADS_EXPERIMENTS].sort()).toEqual(['threads_agent_files', 'threads_chat_first', 'threads_close_settled', 'threads_done_group', 'threads_explicit_open', 'threads_kept_by_walnut', 'threads_layers_auto', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_said', 'threads_reply_tag', 'threads_requests']);
    const ids = new Set(EXPERIMENTAL_FEATURES.map((f) => f.id as string));
    const off = Object.fromEntries(GRADUATED_THREADS_EXPERIMENTS.map((id) => [id, false]));
    for (const id of GRADUATED_THREADS_EXPERIMENTS) {
      expect(ids.has(id), id).toBe(false);
      expect(RETIRED_THREADS_EXPERIMENTS, id).not.toContain(id);
      // A stored off does not turn it off for a client while Threads are on.
      expect(effectiveExperimentalFlags({ ...off, threads: true })[id], id).toBe(true);
      expect(effectiveExperimentalFlags({ ...off, threads: false })[id], id).toBe(false);
      expect(effectiveExperimentalFlags(undefined)[id], id).toBe(false);
    }
    // An old config that turned one on by hand still chose Threads.
    expect(experimentalEnabled({ threads_chat_first: true }, 'threads')).toBe(true);
    expect(effectiveExperimentalFlags({ threads_chat_first: true }).threads_explicit_open).toBe(true);
  });

  it.each(['threads_kept_by_walnut', 'threads_reply_tag', 'threads_one_matter', 'threads_reply_is_card', 'threads_requests'] as const)('%s answers what Threads answer, whatever is stored: a reply is never told to end with card lines nothing reads', (id) => {
    for (const threads of [true, false]) for (const own of [true, false, undefined]) {
      expect(experimentalEnabled({ threads, [id]: own }, id), `threads ${threads}, own ${own}`).toBe(threads);
      // A test run's own default for Threads reads it the same way.
      expect(experimentalEnabled({ threads, [THREADS_BY_RUN]: true, [id]: own }, id), `run, threads ${threads}, own ${own}`).toBe(threads);
    }
    expect(experimentalEnabled(undefined, id)).toBe(false);
    expect(experimentalEnabled({ [id]: false }, id)).toBe(false);
  });
});

describe('leader status follows workers', () => {
  it.each([
    ['mixed working and waiting', [{ state: 'working' }, waiting], 'working'],
    ['all waiting', [waiting, waiting], 'waiting'],
    ['waiting and completed', [waiting, { state: 'done' }], 'waiting'],
    ['snoozed worker', [{ state: 'needs', snoozed: { until: '2026-11-12T00:00:00Z' } }], 'waiting'],
    ['all complete', [{ state: 'done' }, { state: 'done' }], 'read'],
    ['reported finished awaiting lead', [{ state: 'waiting', kind: 'lead', waitingOn: 'Its lead, to check the result and close it' }], 'read'],
    ['result with work remaining', [{ state: 'read' }, { state: 'working' }], 'working'],
    ['new worker has not started', [{ state: 'waiting', kind: 'not-started' }], 'waiting'],
    ['worker asks while another works', [{ state: 'needs', ask: 'Choose a release' }, { state: 'working' }], 'needs'],
  ] as [string, UserStatus[], UserStatus['state']][])('%s', (_name, workers, expected) => {
    // The sync rolls a worker's ask up into the leader's `asks` (rollUpAsks) before this rule reads it.
    const asks = rollUpAsks(workers.map((s, i) => ({ id: `w${i}`, title: `W${i}`, user_status: s })));
    expect(workerStatus(asks.length ? { ...waiting, asks } : waiting, workers).state).toBe(expected);
  });

  it('keeps own requests, explicitly completed tasks, no-worker tasks and snoozes', () => {
    for (const own of [{ state: 'needs', ask: 'Allow the send' }, { state: 'done' },
      { ...waiting, snoozed: { until: '2026-11-12T00:00:00Z' } }] as UserStatus[]) {
      expect(workerStatus(own, [{ state: 'working' }])).toBe(own);
    }
    expect(workerStatus(waiting, [])).toBe(waiting);
  });

  it('a leader running its own turn reads Working, and its own outside wait outlives finished workers', () => {
    const running: UserStatus = { state: 'working' };
    expect(workerStatus(running, [waiting, waiting])).toBe(running);
    const ownCi: UserStatus = { state: 'waiting', kind: 'outside', waitingOn: 'CI on main' };
    expect(workerStatus(ownCi, [{ state: 'done' }])).toBe(ownCi);
    expect(workerStatus(ownCi, [{ state: 'working' }]).state).toBe('working');
  });

  it('a task\'s own wait outlives its finished workers while something will wake it, whatever it waits on', () => {
    // 2026-12-25: a reply due, five triggers and a clock, and one reviewer finished weeks before: it read
    // "its lead, to check the result and close it" and woke its lead for it five times in a night.
    const on = (kind: UserStatus['kind'], waitingOn: string): UserStatus => ({ state: 'waiting', kind, waitingOn });
    for (const own of [on('task', 'A reply from the QA task'), on('other', 'A watch: channel log'), on('time', 'Its next check')]) {
      for (const hasLeader of [true, false]) expect(workerStatus(own, [{ state: 'done' }], { hasLeader, wakes: true }), own.waitingOn).toBe(own);
    }
    // Nothing will wake it, or it waits on nothing of its own: the lead's to look at.
    for (const own of [on('task', 'Its worker'), on('other', 'A message (parked with no clock or watch)'), on('stuck', 'It stopped, and nothing will wake it')]) {
      expect(workerStatus(own, [{ state: 'done' }], { hasLeader: true, wakes: false }).kind, own.waitingOn).toBe('lead');
    }
    expect(workerStatus(on('stuck', 'It stopped'), [{ state: 'done' }], { hasLeader: true, wakes: true }).kind).toBe('lead');
    // Its report on the turn that just ended is on the way: no wait on the lead in between.
    const ending: UserStatus = { ...on('other', 'Its report on the turn that just ended'), transient: true };
    expect(workerStatus(ending, [{ state: 'done' }], { hasLeader: true })).toBe(ending);
  });

  it('every fact that wakes a task by itself counts, and one that is past does not', () => {
    const soon = new Date(NOW + 60_000).toISOString(); const past = new Date(NOW - 60_000).toISOString();
    expect(wakesByItself({}, NOW)).toBe(false);
    for (const input of [{ triggers: ['log'] }, { waitingOnTasks: ['QA'] }, { waitUntil: soon }, { threadSnoozeUntil: soon }, { schedules: [{ name: 'daily', nextAt: soon }] }]) {
      expect(wakesByItself(input, NOW), JSON.stringify(input)).toBe(true);
    }
    for (const input of [{ triggers: [] }, { waitUntil: past }, { threadSnoozeUntil: past }, { schedules: [{ name: 'daily', nextAt: past }] }]) {
      expect(wakesByItself(input, NOW), JSON.stringify(input)).toBe(false);
    }
  });

  it('through the status sync: parked on another task with a clock, its one worker done', () => {
    const p = { ...task('p', 'vp'), phase: 'WAITING', wait_until: new Date(NOW + 3_600_000).toISOString(),
      status_report: { state: 'waiting', at: new Date(NOW - 1_000).toISOString(), waiting_kind: 'task', waiting_on: 'The QA task, testing it again' } } as Task;
    const w = { ...task('w', 'p', { state: 'done' }), phase: 'COMPLETE' } as Task;
    const tasks = [p, w]; const children = childrenByParent(tasks);
    expect(statusOf(p, facts(tasks, true), children, NOW).status).toMatchObject({ state: 'waiting', kind: 'task', waitingOn: 'The QA task, testing it again' });
    // It said it is done, with a clock still armed: the lead's to check and close.
    const said = { ...p, status_report: { ...p.status_report, state: 'done', waiting_kind: undefined, waiting_on: undefined } } as Task;
    expect(statusOf(said, facts([said, w], true), childrenByParent([said, w]), NOW).status.kind).toBe('lead');
    // Nor does a watch still armed whose fire brought no new report.
    const fired = { ...said, wait_until: undefined, phase_changed_at: new Date(NOW + 60_000).toISOString() } as Task;
    const watched = facts([fired, w], true);
    watched.triggers.set('p', [{ id: 't1', name: 'Channel log' }]);
    expect(statusOf(fired, watched, childrenByParent([fired, w]), NOW + 120_000).status.kind).toBe('lead');
    const parked = { ...p, wait_until: undefined } as Task;
    expect(statusOf(parked, facts([parked, w], true), childrenByParent([parked, w]), NOW).status.kind).toBe('lead');
  });

  it('keeps a same-ask fold, an answer given above and an answer to the user as they are', () => {
    const folded: UserStatus = { ...waiting, sameAsk: { id: 'w', title: 'Worker' } } as UserStatus;
    const answeredAbove: UserStatus = { ...waiting, answeredFor: { by: 'lead', at: '2026-11-11T00:00:00Z' } } as UserStatus;
    const answer: UserStatus = { state: 'read', toRead: 'answer' };
    for (const own of [folded, answeredAbove, answer]) expect(workerStatus(own, [{ state: 'working' }])).toBe(own);
  });

  it('a finished nested leader waits on its own lead; the top one reads Can close', () => {
    const nested = workerStatus(waiting, [{ state: 'done' }], { hasLeader: true });
    expect(nested).toMatchObject({ state: 'waiting', kind: 'lead' });
    expect(workerStatus(waiting, [nested]).state).toBe('read');
  });

  it('a Needs you from below leaves the ask with its owner', () => {
    const asks = rollUpAsks([{ id: 'w', title: 'Worker', user_status: { state: 'needs', ask: 'Choose a release' } }]);
    const next = workerStatus({ ...waiting, asks }, [{ state: 'needs', ask: 'Choose a release' }]);
    expect(next.state).toBe('needs');
    expect(next.ask).toBeUndefined();
    expect(next.asks).toEqual(asks);
  });

  it('Main and a VP keep their own rule with the experiment on', () => {
    const lead = { ...task('lead'), org_role: 'lead' } as Task; const w = task('w', 'lead', { state: 'working' });
    const tasks = [lead, w]; const children = childrenByParent(tasks);
    expect(statusOf(lead, facts(tasks, true), children, NOW).status)
      .toEqual(statusOf(lead, facts(tasks, false), children, NOW).status);
  });

  it('drops the old status line and wait reason while keeping context and the ask owner', () => {
    const own: UserStatus = { ...waiting, now: 'Checking results', line: { text: 'Old wait', by: 'self', at: '2026-11-11T00:00:00Z' },
      asks: [{ id: 'w', title: 'Worker', ask: 'Approve the post' }] };
    const next = workerStatus(own, [{ state: 'working' }]);
    expect(next).toMatchObject({ state: 'needs', now: 'Checking results', asks: own.asks });
    expect(next.line).toBeUndefined();
    expect(next.waitingOn).toBeUndefined();
  });

  it('off keeps the existing handback rule, on reads working from the team', () => {
    const p = task('p'); const w = task('w', 'p', { state: 'working' });
    const tasks = [p, w]; const children = childrenByParent(tasks);
    expect(statusOf(p, facts(tasks, false), children, NOW).status.state).toBe('read');
    expect(statusOf(p, facts(tasks, true), children, NOW).status.state).toBe('working');
  });

  it('asks below a nested leader keep their owner and priority over working', () => {
    const p = task('p'); const middle = task('middle', 'p');
    const leaf = task('leaf', 'middle', { state: 'needs', ask: 'Approve the send' });
    const working = task('working', 'p', { state: 'working' });
    const tasks = [p, middle, leaf, working]; const f = facts(tasks, true); const children = childrenByParent(tasks);
    middle.user_status = statusOf(middle, f, children, NOW).status;
    const next = statusOf(p, f, children, NOW).status;
    expect(next.state).toBe('needs');
    expect(next.asks).toEqual([expect.objectContaining({ id: 'leaf', ask: 'Approve the send', via: 'middle' })]);
  });

  it('works on a dense team and filters a different router area', () => {
    const p = task('p'); const tasks = [p, ...Array.from({ length: 250 }, (_, i) => task(`w${i}`, 'p', waiting))];
    tasks.push({ ...task('other-area', 'p', { state: 'needs', ask: 'Other area' }), router_area_id: 'other' } as Task);
    tasks[230].user_status = { state: 'working' };
    expect(statusOf(p, facts(tasks, true), childrenByParent(tasks), NOW).status.state).toBe('working');
  });
});
