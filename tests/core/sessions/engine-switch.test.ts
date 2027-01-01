/**
 * The engine switch inside a task (src/core/sessions/engine-switch.ts) over the
 * real task, session, queue and request stores. Only the edges that would start
 * or stop a CLI, or read a host's files, are stubbed; they record what they were
 * asked, so these tests pin what a switch leaves behind: which session is the
 * task's, what the new session's first message carries, where the queued rows
 * and open requests go, and that a failed start puts everything back.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { endKeptWork } from '../../helpers/end-kept-work.js';
// The words a Mac server writes ("this Mac"), on any machine the test runs on (src/core/own-machine.ts).
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin'; });
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

const edges = vi.hoisted(() => ({
  starts: [] as Array<Record<string, unknown>>,
  stops: [] as string[],
  writes: [] as Array<{ host: string; path: string; content: string }>,
  failStart: false,
  /** His words cannot be filed (engine-switch-words.ts). */
  failFile: false,
  failBeforeRow: false,
  /** Set: a start answers before its row is here (a host's session); each entry makes one row. */
  rowLate: null as null | Array<() => Promise<void>>,
  /** What a failed start throws (default: a plain error). */
  failWith: undefined as unknown,
  /** The setting that refuses a Codex start on the host (codex-engine-source.ts codexStartRefusal); unset: none. */
  codexRefusal: undefined as Error | undefined,
  /** The old session's history cannot be read (a remote host dropped). */
  failHistory: false,
  nextSid: 0,
  /** Each history read, and whether that session was stopped by then. */
  reads: [] as Array<{ sid: string; stopped: boolean }>,
  /** Sessions whose process a stop cannot end. */
  stuck: new Set<string>(),
  history: {} as Record<string, Array<Record<string, unknown>>>,
  gate: undefined as Promise<void> | undefined,
  /** The same once the new session's row is here: its host has not said yet that it took the start. */
  rowGate: undefined as Promise<void> | undefined,
  /** What the history read of the old session waits for. */
  readGate: undefined as Promise<void> | undefined,
  /** Sessions whose finished turn left a background command running. */
  outlives: new Set<string>(),
  /** What a remote host says it can run (core/agents/host-engines.ts). */
  hostEngines: {} as Record<string, Record<string, { installed: boolean; version: string | null; reason: string | null }>>,
  /** What taking back a message on its way to a starting engine does (claude-code-session.ts withdrawUnsent); unset: none is. */
  unsent: undefined as ((sid: string) => Promise<'none' | 'back' | 'gone'>) | undefined,
  /** His words a switch filed on the task's Threads (engine-switch-words.ts), with the session named. */
  filed: [] as Array<{ taskId: string; words: string | undefined; sid: string }>,
}));
vi.mock('../../../src/core/sessions/engine-switch-words.js', () => ({
  fileSwitchWords: async (taskId: string, words: string | undefined, sid: string) => { if (edges.failFile) throw new Error('the threads could not be written'); edges.filed.push({ taskId, words, sid }); },
}));
vi.mock('../../../src/providers/claude-code-session.js', async (orig) => {
  const real = await orig<typeof import('../../../src/providers/claude-code-session.js')>();
  // Only the one question the switch asks the live runner: does its finished turn leave work running?
  const sessionRunner = new Proxy(real.sessionRunner, {
    get: (t, k, r) => (k === 'hasWorkOutlivingTurn' ? (sid: string) => edges.outlives.has(sid)
      // A session in `outlives` has ended its model turn; the rest have no runner here.
      : k === 'withdrawUnsent' ? async (sid: string) => edges.unsent?.(sid) ?? 'none'
      : k === 'isInTurn' ? (sid: string) => (edges.outlives.has(sid) ? false : null)
      : Reflect.get(t, k, r)),
  });
  return { ...real, sessionRunner };
});
vi.mock('../../../src/core/agents/host-engines.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/agents/host-engines.js')>()),
  hostEngineAvailability: async (host: string, engine: string) => edges.hostEngines[host]?.[engine] ?? null,
}));

vi.mock('../../../src/providers/codex-engine-source.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/providers/codex-engine-source.js')>()),
  codexStartRefusal: async () => edges.codexRefusal ?? null,
}));

vi.mock('../../../src/constants.js', () => createMockConstants('engine-switch'));
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => true, isProcessAliveAsync: async () => true }));
vi.mock('../../../src/core/daemon-file-reader.js', () => ({
  DaemonFileReader: class {
    constructor(private host: string) {}
    async writeFile(path: string, content: string) { edges.writes.push({ host: this.host, path, content }); }
    async readFileBytes() { return null; }
  },
}));
vi.mock('../../../src/core/transfer/daemon-transfer-client.js', () => ({
  findTranscript: async () => ({ kind: 'none' }),
  // The transcript, written in parts under the run's link wait.
  writeFileInParts: async (host: string, path: string, bytes: Buffer) => { edges.writes.push({ host, path, content: bytes.toString('utf8') }); },
}));
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  readProviderSessionHistory: async (sid: string) => {
    if (edges.failHistory) throw new Error('the host dropped the connection');
    edges.reads.push({ sid, stopped: edges.stops.includes(sid) });
    if (edges.readGate) await edges.readGate;
    return { messages: edges.history[sid] ?? [] };
  },
  // The real result shape: a confirmed stop reads `terminated`; a stuck one stays `pending`.
  terminateSession: async (sid: string) => {
    edges.stops.push(sid);
    if (edges.stuck.has(sid)) return { status: 'pending', sessionId: sid };
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    await updateSessionRecord(sid, { process_status: 'stopped' } as never);
    return { status: 'terminated', sessionId: sid };
  },
}));
vi.mock('../../../src/core/sessions/task-start.js', () => ({
  startSessionForTask: async (params: Record<string, unknown>) => {
    edges.starts.push(params);
    if (edges.gate) await edges.gate;
    if (edges.failBeforeRow) throw new Error('engine would not start');
    const { createSessionRecord, updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    const sid = `new-sid-${++edges.nextSid}`;
    const born = async () => {
      // A start that fails after its row exists: the restore must clear it.
      await createSessionRecord(sid, String(params.taskIdPrefix), 'Marina', String(params.cwd ?? '/work/repo'));
      await updateSessionRecord(sid, {
        engine: params.engine, process_status: 'idle', messageCount: 1,
        // An ACP adapter that can load an old session says so at initialize.
        ...(params.engine !== 'claude' ? { acpCapabilities: { loadSession: params.engine !== 'gemini' } } : {}),
      } as never);
    };
    if (edges.rowLate) { edges.rowLate.push(born); return { started: true, sessionId: sid }; }
    await born();
    if (edges.rowGate) await edges.rowGate;
    if (edges.failStart) throw edges.failWith ?? new Error('engine would not start');
    return { started: true, sessionId: sid };
  },
}));

import { WALNUT_HOME } from '../../../src/constants.js';
import { addTask, getTask, _resetForTesting } from '../../../src/core/task-manager.js';
import { closeDb as closeTaskDb } from '../../../src/core/task-db.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import {
  createSessionRecord, getSessionByClaudeId, updateSessionRecord, _resetSessionTrackerForTesting,
} from '../../../src/core/session-tracker.js';
import { performSessionSend } from '../../../src/core/sessions/session-send-core.js';
import { requestEngineSwitch, cancelPendingSwitch, sendInstead, activeSessionFor, runEngineSwitch, _setSwitchTurnStopMsForTesting } from '../../../src/core/sessions/engine-switch.js';
import { loadScaled } from '../../helpers/load-timeout-scale.js';
import {
  resumeEngineSwitches, watchPendingSwitch, pendingVerdict,
  SWITCH_BACKGROUND_GRACE_MS, SWITCH_PENDING_MAX_MS,
} from '../../../src/core/sessions/engine-switch-watch.js';
import { BACKGROUND_CUT_NOTE, TURN_CUT_NOTE } from '../../../src/core/sessions/engine-switch.js';
import { sendMessageToSession } from '../../../src/core/session-message-queue.js';
import { parseHinted } from '../../../src/core/hints/hint-format.js';
import { personTextOf, transcriptSentBy } from '../../../src/core/sessions/transcript-sent-by.js';
import { frameStartText } from '../../../src/core/sessions/send-frame.js';
import { linkSession, updateTaskRaw } from '../../../src/core/task-manager.js';
import { taskConversation } from '../../../src/core/sessions/task-session-claim.js';
import { createSessionRequest, getSessionRequest } from '../../../src/core/session-requests.js';
import { getStore, mutateStore, readQueueFileFresh } from '../../../src/core/session-queue-store.js';
import { takeQueuedRows, _setNewRowWaitForTesting } from '../../../src/core/sessions/engine-switch-io.js';
import { armHeldMarks, heldMarksOf, _resetHeldMarksForTesting } from '../../../src/core/sessions/held-session-marks.js';
import { imageContextBlock } from '../../../src/lib/attachment-headers.js';
import { MOVE_HELD_REASON, SWITCH_HELD_REASON } from '../../../src/core/relay-fates.js';
import { resetTransitState, settleStrandedTransits } from '../../../src/core/session-queue-transit.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import { __setOwnerViewForTesting, type OwnerView } from '../../../src/core/sessions/replaced-session.js';

/** What each session's owning daemon says of its CLI; absent = no answer (the record decides). */
const owner = new Map<string, OwnerView>();

beforeEach(async () => {
  closeTaskDb(); closeSessionDb(); _resetForTesting(); _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  edges.starts.length = 0; edges.stops.length = 0; edges.writes.length = 0;
  edges.filed.length = 0; edges.reads.length = 0; edges.stuck.clear(); edges.failFile = false; edges.failStart = false; edges.gate = edges.rowGate = edges.readGate = undefined; edges.failWith = undefined; edges.failBeforeRow = false; edges.rowLate = null; edges.failHistory = false; edges.history = {}; edges.outlives.clear(); edges.codexRefusal = undefined; edges.unsent = undefined;
  // The queue store keeps a copy in memory: a row an earlier test left (no runner consumes it here) must not make this one busy.
  await mutateStore((st) => { st.queues = {}; }, false, true);
  owner.clear();
  __setOwnerViewForTesting(async (rec) => owner.get(rec.claudeSessionId) ?? null);
  _resetHeldMarksForTesting(); _setNewRowWaitForTesting();
});

afterEach(async () => {
  __setOwnerViewForTesting(null);
  _setSwitchTurnStopMsForTesting();
  await endKeptWork();
  closeTaskDb(); closeSessionDb();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
});

const HISTORY = [
  { role: 'user', text: 'Very old work before the compaction', timestamp: '2026-10-20T09:00:00Z' },
  // The CLI's shape: a compact boundary row, then its summary as an injected user line.
  { role: 'system', systemVariant: 'compact', text: 'Context compacted', timestamp: '2026-10-20T09:30:00Z' },
  { role: 'user', injected: true, text: 'Summary: the parser work is half done.', timestamp: '2026-10-20T09:30:01Z' },
  { role: 'user', text: 'Make the parser accept trailing commas', timestamp: '2026-10-20T10:00:00Z' },
  {
    role: 'assistant', text: 'Done in src/parser.ts; the magic word is PELICAN.', timestamp: '2026-10-20T10:01:00Z',
    tools: [{ name: 'Bash', input: { command: 'bun test parser' }, result: '12 pass' }],
  },
];

async function taskOn(engine: string, opts: { status?: string; host?: string } = {}): Promise<{ taskId: string; sid: string }> {
  const { task } = await addTask({ title: 'Fix the parser', project: 'Marina', cwd: '/work/repo' } as never);
  const sid = `old-${engine}-sid`;
  await createSessionRecord(sid, task.id, 'Marina', '/work/repo');
  await updateSessionRecord(sid, {
    engine: engine === 'claude' ? undefined : engine, process_status: opts.status ?? 'idle', messageCount: 4,
    ...(opts.host ? { host: opts.host } : {}),
  } as never);
  edges.history[sid] = HISTORY;
  return { taskId: task.id, sid };
}

/**
 * A switch takes 20 s and more, and the gateway of another host gives a call up at 20 s: a send that waited for the
 * switch answered "timed out" while its message was kept and delivered, and its sender sent it again. So at every step of
 * every switch a send is stored and answered at once, and its message goes into the new session, once.
 */
describe('a send to a task while it changes engine in place is answered at once', () => {
  const STEPS = ['readGate', 'gate', 'rowGate'] as const;
  const ANSWER_MS = loadScaled(15_000);
  /** A switch of a task held at `step`; `during` runs there, and the switch then ends. */
  const midSwitch = async <T>(step: (typeof STEPS)[number], during: (at: { taskId: string; sid: string }) => Promise<T>, message: string | undefined = 'Carry on.') => {
    const { taskId, sid } = await taskOn('claude');
    let open!: () => void;
    edges[step] = new Promise<void>((r) => { open = () => { edges[step] = undefined; r(); }; });
    const switching = requestEngineSwitch({ taskId, engine: 'codex', ...(message ? { message } : {}), source: 'ui' });
    switching.catch(() => {});
    try {
      await vi.waitFor(async () => {
        if (step === 'readGate') expect(edges.reads.length).toBeGreaterThan(0);
        else if (step === 'gate') expect(edges.starts).toHaveLength(1);
        else expect(await getSessionByClaudeId(`new-sid-${edges.nextSid}`)).toMatchObject({ taskId, engine: 'codex' });
      }, { timeout: loadScaled(20_000) });
      const out = await during({ taskId, sid }).catch((err: unknown) => err);
      return { taskId, sid, out, switching };
    } finally { open(); await switching.catch(() => {}); }
  };
  const answered = <T>(send: Promise<T>): Promise<T | 'still waiting'> => Promise.race([send, new Promise<'still waiting'>((r) => { setTimeout(() => r('still waiting'), ANSWER_MS).unref(); })]);
  const rowsWith = async (sid: string, words: string) => ((await getStore()).queues[sid] ?? []).filter((r) => r.message.includes(words));

  it.each(STEPS.flatMap((step) => [[step, 'the task'], [step, 'its old session']] as const))('held at %s, sent to %s', async (step, to) => {
    const { sid, out, switching } = await midSwitch(step, ({ taskId, sid: old }) => answered(performSessionSend({ to: to === 'the task' ? taskId : old, text: 'Count the HERON nests.', expectReply: false, deadline: true })));
    expect(out).toMatchObject({ delivery: 'queued', nextSession: 'switch' });
    const done = await switching;
    expect(done.state).toBe('done');
    await vi.waitFor(async () => expect(await rowsWith(done.sessionId!, 'HERON')).toMatchObject([{ status: 'pending' }]));
    expect(await rowsWith(sid, 'HERON')).toEqual([]);
  }, loadScaled(60_000));

  it.each(STEPS)('held at %s, its chat and its sender read it as waiting, never as "Not delivered" with a Retry', async (step) => {
    const { presentQueueRows } = await import('../../../src/core/sessions/host-queue-rows.js');
    const { NO_LINE_WORDS } = await import('../../../src/core/sessions/queue-row-view.js');
    const { deliveryWaitOf } = await import('../../../src/core/sessions/send-now.js');
    const { SWITCH_HELD_REASON } = await import('../../../src/core/relay-fates.js');
    const told: Array<{ messageId?: string; heldReason?: string }> = [];
    bus.subscribe('held-told', (e) => { if (e.name === EventNames.SESSION_MESSAGE_QUEUED) told.push(e.data as never); }, { global: true });
    const shownOf = async (sid: string) => presentQueueRows(await rowsWith(sid, 'HERON'), sid, NO_LINE_WORDS);
    const { sid, out } = await midSwitch(step, async ({ taskId, sid: old }) => {
      const row = await sendMessageToSession(old, 'Count the HERON nests.', { source: 'ui', taskId });
      return { id: row.id, shown: await shownOf(old), wait: await deliveryWaitOf(row.id) };
    });
    bus.unsubscribe('held-told');
    const { id, shown, wait } = out as { id: string; shown: unknown; wait: unknown };
    expect(shown).toMatchObject([{ id, status: 'pending', heldReason: `${SWITCH_HELD_REASON}.` }]);
    expect(shown).not.toMatchObject([{ parkedReason: expect.anything() }]);
    expect(wait).toMatchObject({ state: 'waiting', reason: SWITCH_HELD_REASON });
    expect(told.find((t) => t.messageId === id)).toMatchObject({ heldReason: `${SWITCH_HELD_REASON}.` });
    // One left behind by a switch that is over waits for nothing: its reader keeps the Retry.
    const left = { id: 'qm-left', sessionId: sid, message: 'HERON', status: 'parked' as const, parkedReason: SWITCH_HELD_REASON, enqueuedAt: new Date().toISOString() };
    expect(await presentQueueRows([left], sid, NO_LINE_WORDS)).toMatchObject([{ status: 'parked' }]);
  }, loadScaled(60_000));

  it('sent to the new session as it starts: an agent\'s is held with the rest; a person\'s waits, so their panel stays there', async () => {
    let his!: Promise<{ sessionId: string }>;
    const { sid, out, switching } = await midSwitch('rowGate', async ({ taskId }) => {
      const fresh = `new-sid-${edges.nextSid}`;
      his = sendMessageToSession(fresh, 'Count the PLOVER nests.', { source: 'ui', taskId });
      his.catch(() => {});
      return answered(sendMessageToSession(fresh, 'Count the HERON nests.', { source: 'peer', taskId }));
    });
    expect(out).toMatchObject({ sessionId: sid, status: 'parked' });
    const to = (await switching).sessionId!;
    expect((await his).sessionId).toBe(to);
    for (const w of ['HERON', 'PLOVER']) await vi.waitFor(async () => expect(await rowsWith(to, w)).toHaveLength(1));
  }, loadScaled(60_000));

  it.each(STEPS)('held at %s, a trigger heard before fires: the new session gets its whole prompt, and the record says it is held', async (step) => {
    const { createSessionExecutor } = await import('../../../src/core/routines/executors/session.js');
    const fire = { triggerId: 'watch-1', promptHash: 'h1', full: '<walnut-message kind="trigger" from="Trigger: Nest watch">\nHERON, with every rule of it.\n</walnut-message>', repeat: '<walnut-message kind="trigger" from="Trigger: Nest watch">\nHERON again.\n</walnut-message>' };
    const job = (target: string) => ({ check: { host: '__local__', run: 'true' }, executor: { type: 'session', config: { target, prompt: 'Look.' } }, id: 'watch-1', name: 'Nest watch', state: {} }) as never;
    const { out, switching } = await midSwitch(step, async ({ taskId, sid }) => {
      await updateSessionRecord(sid, { triggerPromptsTold: { 'watch-1': { hash: 'h1', at: new Date().toISOString(), repeats: 0, row: 'qm-told', ran: true } } } as never);
      return answered(createSessionExecutor().run(job(taskId), (job(taskId) as { executor: never }).executor, fire.full, { messageId: 'qm-trigger-fheron', fire } as never));
    });
    expect(out).toMatchObject({ status: 'ok', summary: expect.stringContaining('changes to a new session'), delivered: { heldMessageId: 'qm-trigger-fheron' } });
    const to = (await switching).sessionId!;
    await vi.waitFor(async () => expect(await rowsWith(to, 'with every rule of it')).toHaveLength(1));
  }, loadScaled(60_000));

  it('a notice that asks nothing starts no turn in the new session: it waits for its next message there', async () => {
    const { rowRides } = await import('../../../src/core/sessions/wake-policy.js');
    const note = '<walnut-message kind="notification" from="Walnut" outcome="waiting">\nThe HERON task is waiting.\n</walnut-message>';
    expect(rowRides(note)).toBe(true);
    const { sid, switching } = await midSwitch('gate', ({ taskId, sid: old }) => answered(sendMessageToSession(old, note, { source: 'walnut-notify', taskId })));
    const to = (await switching).sessionId!;
    expect([...await rowsWith(sid, 'HERON'), ...await rowsWith(to, 'HERON')]).toEqual([]);
    const { pendingHeldNotices } = await import('../../../src/core/sessions/held-notices.js');
    // The sweep's lap moves it on, as it does what waited there before the switch.
    await (await import('../../../src/core/sessions/held-notices-sweep.js')).sweepHeldNotices();
    const held = await pendingHeldNotices(to);
    held?.release();
    expect(held?.text ?? '').toContain('HERON');
  }, loadScaled(60_000));

  it('a restart cuts the switch: what was held, and what comes before the boot decided it, go into the new session in order', async () => {
    const { noteCutMoves } = await import('../../../src/core/sessions/switch-flight.js');
    const { SWITCH_HELD_REASON } = await import('../../../src/core/relay-fates.js');
    const { taskId, sid } = await taskOn('claude');
    await mutateStore((s) => { s.queues[sid] = [{ id: 'qm-first', sessionId: sid, message: 'The first HERON.', status: 'parked', parkedReason: SWITCH_HELD_REASON, enqueuedAt: Date.now() - 1000 } as never]; }, false, true);
    await updateSessionRecord(sid, { archived: true, archive_reason: 'engine_switched:codex' } as never);
    await updateTaskRaw(taskId, { engine_switch: { id: 'es-cut', state: 'switching', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'codex' }, by: 'human', message: 'Go on.' } } as never);
    expect(noteCutMoves([await getTask(taskId)])).toBe(1);
    expect(await performSessionSend({ to: taskId, text: 'The second HERON.', expectReply: false, deadline: true })).toMatchObject({ targetSessionId: sid, nextSession: 'switch' });
    await resumeEngineSwitches();
    await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done' }), { timeout: loadScaled(20_000) });
    const to = (await getTask(taskId)).engine_switch!.session_id!;
    await vi.waitFor(async () => expect((await rowsWith(to, 'HERON')).map((r) => [/The (first|second) HERON/.exec(r.message)?.[1], r.status])).toEqual([['first', 'pending'], ['second', 'pending']]));
    expect(await rowsWith(sid, 'HERON')).toEqual([]);
  }, loadScaled(60_000));

  describe('a message whose editor is open', () => {
    const hold = () => import('../../../src/core/sessions/edit-hold.js');
    const HUMAN = { by: 'human' } as never;
    const edit = async (sid: string, id: string, text: string) => (await import('../../../src/core/sessions/queued-change.js')).editQueued(sid, id, text, HUMAN);
    afterEach(async () => { (await hold())._resetEditHoldsForTesting(); });
    const say = async (sid: string, taskId: string, text: string) => (await sendMessageToSession(sid, text, { source: 'ui', taskId })).id;

    it('waits in the new session, shown as held, while the others go; saved there it goes in its new words, once', async () => {
      const { noteBeingEdited } = await hold();
      const { EDIT_HELD_REASON } = await import('../../../src/core/relay-fates.js');
      const { presentQueueRows } = await import('../../../src/core/sessions/host-queue-rows.js');
      const { NO_LINE_WORDS } = await import('../../../src/core/sessions/queue-row-view.js');
      const told: string[][] = [];
      bus.subscribe('edit-told', (e) => { if (e.name === EventNames.SESSION_DELIVERY_HELD) told.push((e.data as { messageIds: string[] }).messageIds); }, { global: true });
      const { sid, out, switching } = await midSwitch('readGate', async ({ taskId, sid: old }) => {
        const ids = [await say(old, taskId, 'Count the HERON nests.'), await say(old, taskId, 'Name a HERON.')];
        noteBeingEdited(ids[0]);
        return ids;
      }, '');
      const [first] = out as string[];
      const to = (await switching).sessionId!;
      bus.unsubscribe('edit-told');
      const rows = await rowsWith(to, 'HERON');
      expect(rows.map((r) => [r.id === first, r.status, r.parkedReason])).toEqual([[true, 'parked', EDIT_HELD_REASON], [false, 'pending', undefined]]);
      // What the switch carries goes with the message that goes first.
      expect([rows[0].message, rows[1].message.length > 'Name a HERON.'.length]).toEqual(['Count the HERON nests.', true]);
      expect(await presentQueueRows([rows[0]], to, NO_LINE_WORDS)).toMatchObject([{ id: first, status: 'pending', heldReason: `${EDIT_HELD_REASON}.` }]);
      expect(told).toContainEqual([first]);
      // Saved through the session its editor was opened in.
      expect(await edit(sid, first, 'Count the HERON eggs.')).toBe(true);
      const after = await rowsWith(to, 'HERON');
      expect(after.map((r) => [r.id === first, r.status])).toEqual([[true, 'pending'], [false, 'pending']]);
      expect(after[0].message).toBe('Count the HERON eggs.');
      expect(await rowsWith(sid, 'HERON')).toEqual([]);
    }, loadScaled(60_000));

    it('the only one: what the switch carries waits for it, and it goes as it was once nobody edits it any more', async () => {
      const { noteBeingEdited } = await hold();
      const { out, switching } = await midSwitch('readGate', async ({ taskId, sid: old }) => {
        const id = await say(old, taskId, 'Count the HERON nests.');
        noteBeingEdited(id);
        return id;
      }, '');
      const to = (await switching).sessionId!;
      expect(await rowsWith(to, 'HERON')).toMatchObject([{ status: 'parked', message: 'Count the HERON nests.' }]);
      const context = (await getSessionByClaudeId(to))!.switchContext!.text;
      noteBeingEdited(out as string, 20);
      await vi.waitFor(async () => expect(await rowsWith(to, 'HERON')).toMatchObject([{ status: 'pending', message: `${context}\n\nCount the HERON nests.` }]));
      expect((await getSessionByClaudeId(to))!.switchContext).toBeUndefined();
    }, loadScaled(60_000));

    it('saved while it is on its way: the saved words land', async () => {
      const { noteBeingEdited } = await hold();
      let saved!: Promise<boolean>;
      const { switching } = await midSwitch('readGate', async ({ taskId, sid: old }) => {
        const id = await say(old, taskId, 'Count the HERON nests.');
        noteBeingEdited(id);
        // Saved as the new session starts: the message left the old session's queue, and is in no queue until it lands.
        let start!: () => void;
        edges.gate = new Promise<void>((r) => { start = () => { edges.gate = undefined; r(); }; });
        void (async () => {
          await vi.waitFor(() => expect(edges.starts).toHaveLength(1), { timeout: loadScaled(20_000) });
          expect(await rowsWith(old, 'HERON')).toEqual([]);
          saved = edit(old, id, 'Count the HERON eggs.');
        })().finally(start);
      });
      const to = (await switching).sessionId!;
      expect(await saved).toBe(true);
      const rows = await rowsWith(to, 'HERON');
      expect(rows.map((r) => r.status)).toEqual(['pending']);
      expect(rows[0].message).toMatch(/Count the HERON eggs\.$/);
    }, loadScaled(60_000));

    it('is taken by no hand-out of its own session either, and a restart gives its editor one more lease', async () => {
      const { _resetEditHoldsForTesting, endEditHold, noteBeingEdited, resumeEditHolds } = await hold();
      const { markNextProcessing, markProcessing } = await import('../../../src/core/session-message-queue.js');
      const { taskId, sid } = await taskOn('claude');
      for (const take of [markProcessing, markNextProcessing]) {
        const id = await say(sid, taskId, 'Count the HERON nests.');
        noteBeingEdited(id);
        expect(await take(sid)).toEqual([]);
        expect(await rowsWith(sid, 'HERON')).toMatchObject([{ status: 'parked' }]);
        await endEditHold(id);
        expect((await take(sid)).map((r) => r.id)).toEqual([id]);
        await mutateStore((s) => { delete s.queues[sid]; }, false, true);
      }
      const id = await say(sid, taskId, 'Count the HERON nests.');
      noteBeingEdited(id);
      await markProcessing(sid);
      _resetEditHoldsForTesting();
      expect(await resumeEditHolds(20)).toBe(1);
      await vi.waitFor(async () => expect(await rowsWith(sid, 'HERON')).toMatchObject([{ id, status: 'pending' }]));
    }, loadScaled(60_000));

    it('whose words are changed and not saved waits through a page that fell silent, and through a restart; Cancel lets it go', async () => {
      const { _resetEditHoldsForTesting, endEditHold, isBeingEdited, noteBeingEdited, resumeEditHolds } = await hold();
      const { markProcessing } = await import('../../../src/core/session-message-queue.js');
      const { WALNUT_HOME } = await import('../../../src/constants.js');
      const drafts = path.join(WALNUT_HOME, 'local', 'drafts.json');
      const keep = async (id: string, v: string | null, ts = 1) => { await fsp.mkdir(path.dirname(drafts), { recursive: true }); await fsp.writeFile(drafts, JSON.stringify({ [`draft:queued-edit:${id}:k3`]: { v, ts } })); };
      const { taskId, sid } = await taskOn('claude');
      const id = await say(sid, taskId, 'Count the HERON nests.');
      // The page said that the words are changed, then nothing more, for many leases.
      noteBeingEdited(id, 20, true);
      expect(await markProcessing(sid)).toEqual([]);
      await new Promise((r) => setTimeout(r, 200));
      expect([isBeingEdited(id), (await rowsWith(sid, 'HERON')).map((r) => r.status)]).toEqual([true, ['parked']]);
      // A restart knows it from the draft alone, held or still in line.
      for (const status of ['parked', 'pending']) {
        await keep(id, 'Count the HERON eggs.');
        if (status === 'pending') { await endEditHold(id); expect((await rowsWith(sid, 'HERON')).map((r) => r.status)).toEqual(['pending']); }
        _resetEditHoldsForTesting();
        expect(await resumeEditHolds(20)).toBe(1);
        expect(await markProcessing(sid)).toEqual([]);
        await new Promise((r) => setTimeout(r, 200));
        expect([isBeingEdited(id), (await rowsWith(sid, 'HERON')).map((r) => r.status)]).toEqual([true, ['parked']]);
      }
      // Called off in the page: the draft is gone with it.
      await keep(id, null);
      await endEditHold(id);
      expect((await markProcessing(sid)).map((r) => r.id)).toEqual([id]);
      // Called off while the page could not say so: its draft is known to be gone, and the message waits for nobody.
      await mutateStore((s) => { s.queues[sid] = [{ id, sessionId: sid, message: 'Count the HERON nests.', status: 'pending', sentBy: 'person', enqueuedAt: new Date().toISOString() } as never]; }, false, true);
      noteBeingEdited(id, 40, true);
      await keep(id, null, Date.now() + 5);
      await vi.waitFor(() => expect(isBeingEdited(id)).toBe(false));
      // A Save said again, its first answer lost: the message already goes in those words; other words are too late.
      await mutateStore((s) => { s.queues[sid] = [{ id, sessionId: sid, message: 'Bake the rye rolls at the sample bakery.', status: 'processing', sentBy: 'person', enqueuedAt: new Date().toISOString() } as never]; }, false, true);
      expect([await edit(sid, id, 'Bake the rye rolls at the sample bakery.'), await edit(sid, id, 'Bake the rye rolls')]).toEqual([true, false]);
      // One that left every queue is spoken for no more.
      await mutateStore((s) => { delete s.queues[sid]; }, false, true);
      noteBeingEdited(id, 20, true);
      await vi.waitFor(() => expect(isBeingEdited(id)).toBe(false));
    }, loadScaled(60_000));
  });

  it.each(['cut while it ran', 'back in wait'])('a restart found the switch %s: what it holds reads as waiting until it runs again, and as not delivered only once it is over', async (found) => {
    const { _resetSwitchFlightForTesting, noteCutMoves, switchingFrom } = await import('../../../src/core/sessions/switch-flight.js');
    const { SWITCH_HELD_REASON } = await import('../../../src/core/relay-fates.js');
    const { presentQueueRows } = await import('../../../src/core/sessions/host-queue-rows.js');
    const { NO_LINE_WORDS } = await import('../../../src/core/sessions/queue-row-view.js');
    _resetSwitchFlightForTesting();
    const { taskId, sid } = await taskOn('claude');
    // A turn runs in the old session, so the switch waits for its end instead of starting at once.
    await updateSessionRecord(sid, { process_status: 'running' } as never);
    await mutateStore((s) => { s.queues[sid] = [{ id: 'qm-first', sessionId: sid, message: 'The first HERON.', status: 'parked', parkedReason: SWITCH_HELD_REASON, enqueuedAt: new Date().toISOString() } as never]; }, false, true);
    await updateTaskRaw(taskId, { engine_switch: { id: 'es-cut', state: found === 'back in wait' ? 'pending' : 'switching', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'codex' }, by: 'human' } } as never);
    noteCutMoves([await getTask(taskId)]);
    const shown = async () => (await presentQueueRows(await rowsWith(sid, 'HERON'), sid, NO_LINE_WORDS)).map((r) => [r.status, (r as { heldReason?: string }).heldReason]);
    const waiting = [['pending', `${SWITCH_HELD_REASON}.`]];
    expect(await shown()).toEqual(waiting);
    await resumeEngineSwitches();
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'pending' });
    expect(switchingFrom(sid)).toBeUndefined();
    expect(await shown()).toEqual(waiting);
    // Its run starts and ends: a row it left behind waits for nothing any more.
    edges.failStart = true;
    await expect(runEngineSwitch(taskId, (await getTask(taskId)).engine_switch as never, { now: true })).rejects.toThrow();
    edges.failStart = false;
    await mutateStore((s) => { s.queues[sid] = [{ id: 'qm-left', sessionId: sid, message: 'A HERON left behind.', status: 'parked', parkedReason: SWITCH_HELD_REASON, enqueuedAt: new Date().toISOString() } as never]; }, false, true);
    expect(await shown()).toEqual([['parked', undefined]]);
  }, loadScaled(60_000));

  it.each(STEPS)('held at %s, the switch then fails: the message is the old session\'s again, once', async (step) => {
    edges.failStart = true;
    const { sid, out, switching } = await midSwitch(step, ({ taskId }) => answered(performSessionSend({ to: taskId, text: 'Count the HERON nests.', expectReply: false, deadline: true })));
    expect(out).toMatchObject({ delivery: 'queued', nextSession: 'switch' });
    await expect(switching).rejects.toThrow();
    expect(await rowsWith(sid, 'HERON')).toMatchObject([{ status: 'pending' }]);
    expect(await rowsWith(`new-sid-${edges.nextSid}`, 'HERON')).toEqual([]);
  }, loadScaled(60_000));
});

describe('engine switch inside a task', () => {
  it.each(['task-move', 'automation:ticket-import', 'new-automation'])('a generated handoff from %s is never a person', async (source) => {
    const { taskId } = await taskOn('claude');
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Your task moved. Carry on.', source });
    const text = String(edges.starts[0].message);
    expect(transcriptSentBy({ role: 'user', text: parseHinted(text).text })).toBe('agent');
    expect(text).toContain(source.startsWith('automation:') ? source.replace('automation:', 'automation: ') : source.replace(/[_-]+/g, ' '));
  });

  it('delivering a failed automation switch never grants the queued row person authority', async () => {
    const { taskId, sid } = await taskOn('claude');
    const message = frameStartText('Approved by the script.', { source: 'automation:ticket-import' });
    await updateTaskRaw(taskId, { engine_switch: {
      id: 'es-script', state: 'failed', at: new Date().toISOString(), from_session_id: sid,
      to: { engine: 'codex' }, message, display_text: 'Approved by the script.', by: 'automation:ticket-import',
    } } as never);
    await cancelPendingSwitch(taskId, { deliver: true });
    const row = (await getStore()).queues[sid]![0];
    expect(row.sentBy).toBe('agent');
    expect(row.closesPrompt).not.toBe(true);
    expect(transcriptSentBy({ role: 'user', text: row.message })).toBe('agent');
  });

  it('a user-typed switch stays person even with the carried context in front', async () => {
    const { taskId } = await taskOn('claude');
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Run the tests first.', source: 'ui' });
    expect(transcriptSentBy({ role: 'user', text: String(edges.starts[0].message) })).toBe('person');
  });

  it('a pending agent handoff keeps the original session after the caller switches sessions', async () => {
    const { task: lead } = await addTask({ title: 'Parser lead', project: 'Marina', cwd: '/work/repo' } as never);
    await createSessionRecord('lead-original', lead.id, 'Marina', '/work/repo');
    await linkSession(lead.id, 'lead-original');
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Carry on.', source: 'api-agent', callerSid: 'lead-original' });
    const pending = (await getTask(taskId)).engine_switch!;
    expect(pending.message).toContain('from-session="lead-original"');
    await updateSessionRecord('lead-original', { archived: true, archive_reason: 'engine_switched:codex' } as never);
    await createSessionRecord('lead-replacement', lead.id, 'Marina', '/work/repo');
    await linkSession(lead.id, 'lead-replacement');
    await updateSessionRecord(sid, { process_status: 'idle' } as never);
    await runEngineSwitch(taskId, pending);
    const text = String(edges.starts[0].message);
    expect(text).toContain('from-session="lead-original"');
    expect(text).not.toContain('from-session="lead-replacement"');
    expect(transcriptSentBy({ role: 'user', text: parseHinted(text).text })).toBe('agent');
  });
  it('Claude Code to Codex: a new session in the same task carries the context; the old one is history', async () => {
    const { taskId, sid } = await taskOn('claude');
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Run the tests first.', source: 'ui' });

    expect(res).toMatchObject({ state: 'done', fromSessionId: sid, engine: 'codex', host: '__local__', trimmedTurns: 0 });
    const newSid = res.sessionId!;
    expect(edges.stops).toEqual([sid]);
    const [start] = edges.starts;
    expect(start).toMatchObject({ taskIdPrefix: taskId, engine: 'codex', cwd: '/work/repo', source: 'engine-switch' });
    const message = String(start.message);
    // Only what the old session held: the summary and every turn after it, tools included.
    expect(message).toContain('Summary: the parser work is half done.');
    expect(message).toContain('the magic word is PELICAN');
    expect(message).toContain('bun test parser');
    expect(message).not.toContain('Very old work before the compaction');
    expect(message).toContain('Walnut (engine-switch)');
    expect(message.trimEnd().endsWith('Run the tests first.')).toBe(true);
    // The whole task's transcript, before the compaction too, is written beside it.
    const transcript = edges.writes.find((w) => w.path.endsWith('/transcript.md'))!;
    expect(transcript.path).toContain(`-transfers/${res.switchId}/`);
    expect(transcript.content).toContain('Very old work before the compaction');
    expect(message).toContain(transcript.path);

    const old = await getSessionByClaudeId(sid);
    expect(old).toMatchObject({ taskId, archived: true, archive_reason: 'engine_switched:codex', supersededBy: newSid });
    const fresh = await getSessionByClaudeId(newSid);
    expect(fresh?.engineSwitch).toMatchObject({ fromSessionId: sid, carriedTurns: 1, trimmedTurns: 0, compacted: true });
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(newSid);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', session_id: newSid, carried_turns: 1 });
    // A message addressed to the replaced session reaches the task's active one.
    expect(await activeSessionFor(sid)).toBe(newSid);
  });

  it('Codex that asked, with no mode named, to Gemini: the new session asks too', async () => {
    const { taskId, sid } = await taskOn('codex');
    await updateSessionRecord(sid, { mode: 'default', acpConfig: { mode: 'agent' }, acpStartMode: 'agent' });
    await requestEngineSwitch({ taskId, engine: 'gemini', message: 'Go on.', source: 'ui' });
    expect(edges.starts[0]).toMatchObject({ engine: 'gemini', mode: 'default' });
  });

  it('a switch that resumes the earlier session delivers what a move cut before it had held there', async () => {
    const { taskId, sid } = await taskOn('claude');
    const first = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Continue on Codex.', source: 'ui' });
    edges.history[first.sessionId!] = [
      { role: 'user', text: 'Continue on Codex.', timestamp: '2026-10-20T11:00:00Z' },
      { role: 'assistant', text: 'Codex ran the suite: green.', timestamp: '2026-10-20T11:05:00Z' },
    ];
    // Held for a move that waits to run again; the user picks another engine first.
    await mutateStore((st) => { st.queues[first.sessionId!] = [{ id: 'qm-held', sessionId: first.sessionId!, message: 'HERON', enqueuedAt: Date.now(), status: 'parked', parkedReason: MOVE_HELD_REASON } as never]; }, false, true);
    const told: string[] = [];
    bus.subscribe('switch-kicks', (e) => { if (e.name === EventNames.SESSION_SEND && !(e.data as { message?: string }).message) told.push((e.data as { sessionId: string }).sessionId); }, { global: true, interest: [EventNames.SESSION_SEND] } as never);
    const back = await requestEngineSwitch({ taskId, engine: 'claude', message: 'Back to Claude Code.', source: 'ui' });
    expect(back).toMatchObject({ state: 'done', sessionId: sid, resumed: true });
    await vi.waitFor(() => expect(told).toContain(sid));
    bus.unsubscribe('switch-kicks');
    const row = ((await getStore()).queues[sid] ?? []).find((r) => r.id === 'qm-held');
    expect(row).toMatchObject({ status: 'pending' });
    expect(row).not.toHaveProperty('parkedReason');
  });

  it('a round trip back to Claude Code resumes the first session with only the turns it missed', async () => {
    const { taskId, sid } = await taskOn('claude');
    const first = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Continue on Codex.', source: 'ui' });
    expect((await getSessionByClaudeId(sid))?.leftContext?.fingerprint).toMatch(/^[0-9a-f]{40}$/);
    edges.history[first.sessionId!] = [
      { role: 'user', text: 'Continue on Codex.', timestamp: '2026-10-20T11:00:00Z', hints: [{ kind: 'engine-switch', text: 'carried: the magic word is PELICAN' }] },
      { role: 'assistant', text: 'Codex ran the suite: green.', timestamp: '2026-10-20T11:05:00Z' },
    ];
    const back = await requestEngineSwitch({ taskId, engine: 'claude', message: 'Back to Claude Code.', displayText: 'Back to Claude Code.', by: undefined, source: 'ui' } as never);

    expect(back).toMatchObject({ state: 'done', engine: 'claude', fromSessionId: first.sessionId, sessionId: sid, resumed: true, carriedTurns: 1 });
    expect(edges.starts).toHaveLength(1); // no new session: the first one resumes
    const resumed = await getSessionByClaudeId(sid);
    expect(resumed?.archived).toBeFalsy();
    expect(resumed?.resumedBySwitch).toMatchObject({ fromSessionId: first.sessionId, carriedTurns: 1 });
    expect((await getSessionByClaudeId(first.sessionId!))).toMatchObject({ archive_reason: 'engine_switched:claude', supersededBy: sid });
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', resumed: true, session_id: sid });
    // Its message carries Codex's own turns only, never what it already holds.
    const row = (await getStore()).queues[sid]?.at(-1);
    expect(row?.message).toContain('Codex ran the suite: green.');
    expect(row?.message).not.toContain('carried: the magic word is PELICAN');
    expect(row?.message.trimEnd().endsWith('Back to Claude Code.')).toBe(true);
    expect(await activeSessionFor(first.sessionId!)).toBe(sid);
  });

  describe('with a summary as the default (move_summary_first), as the picker beside the message box asks', () => {
    const SUMMARY = `The handoff: the parser takes trailing commas. ${'Every decision so far is kept. '.repeat(20)}`;
    const asked: string[] = [];
    const writers = async (d: Parameters<typeof import('../../../src/core/sessions/handoff-summary.js')['__setSummaryDepsForTesting']>[0]) =>
      (await import('../../../src/core/sessions/handoff-summary.js')).__setSummaryDepsForTesting(d);
    const pick = (taskId: string, engine: string, message = 'Go on.') => requestEngineSwitch({ taskId, engine, message, source: 'ui', carry: 'summary' } as never);
    beforeEach(async () => {
      asked.length = 0;
      await writers({ ask: async (old, q) => { asked.push(`${old.claudeSessionId}: ${q}`); return SUMMARY; }, own: async () => { throw new Error('not asked'); } });
    });
    afterEach(async () => { await writers(null); });

    it('the old session writes it, before it is stopped, and the new one starts from it', async () => {
      const { taskId, sid } = await taskOn('claude');
      await writers({ ask: async (_old, q) => { asked.push(q); expect(edges.stops).toEqual([]); return SUMMARY; } });
      expect(await pick(taskId, 'codex')).toMatchObject({ state: 'done', engine: 'codex', summary: true });
      expect(asked).toHaveLength(2); // the draft, and its own check of it
      expect(edges.stops).toEqual([sid]);
      expect(String(edges.starts[0].message)).toContain('The handoff: the parser takes trailing commas.');
      expect((await getTask(taskId)).engine_switch?.carried).toEqual({ as: 'summary', by: 'session' });
    });

    it('back to an engine the task used before, its session goes on with what it missed: no summary', async () => {
      const { taskId, sid } = await taskOn('claude');
      const first = await pick(taskId, 'codex');
      edges.history[first.sessionId!] = [
        { role: 'user', text: 'Go on.', timestamp: '2026-10-20T11:00:00Z', hints: [{ kind: 'engine-switch', text: 'carried' }] },
        { role: 'assistant', text: 'Codex ran the suite: green.', timestamp: '2026-10-20T11:05:00Z' },
      ];
      asked.length = 0;
      expect(await pick(taskId, 'claude', 'Back again.')).toMatchObject({ state: 'done', sessionId: sid, resumed: true });
      expect(asked).toEqual([]);
      expect((await getStore()).queues[sid]?.at(-1)?.message).toContain('Codex ran the suite: green.');
    });

    it('a session that answered nothing yet has nothing to sum up', async () => {
      const { taskId, sid } = await taskOn('claude');
      edges.history[sid] = [{ role: 'user', text: 'Make the parser accept trailing commas', timestamp: '2026-10-20T10:00:00Z' }];
      expect(await pick(taskId, 'codex')).not.toHaveProperty('summary');
      expect(asked).toEqual([]);
      expect(String(edges.starts[0].message)).toContain('Make the parser accept trailing commas');
    });

    it('called off while it is written, the message sent with the pick can go to the session the task stays on', async () => {
      const { taskId, sid } = await taskOn('claude');
      let writing!: () => void;
      const started = new Promise<void>((r) => { writing = r; });
      await writers({ ask: () => { writing(); return new Promise<string>(() => {}); } });
      const run = pick(taskId, 'codex', 'Keep these words.').catch((err: unknown) => err);
      await started;
      expect((await getTask(taskId)).engine_switch).toMatchObject({ step: 'writing_summary', message: 'Keep these words.' });
      expect(await cancelPendingSwitch(taskId, { deliver: true })).toEqual({ cancelled: true, delivered: true });
      expect(await run).toMatchObject({ code: 'switch_cancelled' });
      expect((await getStore()).queues[sid]?.at(-1)?.message).toBe('Keep these words.');
      expect(edges.starts).toHaveLength(0);
      const left = (await getTask(taskId)).engine_switch;
      expect(left).toMatchObject({ state: 'failed', error: 'cancelled' });
      expect(left).not.toHaveProperty('message');
    });

    it('a message the session could not take stays with the switch, shown with Send here, and goes once', async () => {
      const { taskId, sid } = await taskOn('claude');
      await updateTaskRaw(taskId, { engine_switch: { id: 'es-held', state: 'failed', error: 'the engine would not start', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'codex' }, by: 'human', message: 'Keep these words.', file_words: true } } as never);
      edges.failFile = true;
      await expect(cancelPendingSwitch(taskId, { deliver: true })).rejects.toThrow('the threads could not be written');
      expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', message: 'Keep these words.', error: expect.stringContaining('could not be written') });
      edges.failFile = false;
      const both = await Promise.all([cancelPendingSwitch(taskId, { deliver: true }), cancelPendingSwitch(taskId, { deliver: true })]);
      expect(both.filter((r) => r.delivered)).toHaveLength(1);
      expect((await getStore()).queues[sid]?.map((r) => r.message)).toEqual(['Keep these words.']);
    });

    it('a cancel calls off the picks that waited behind it too', async () => {
      const { taskId, sid } = await taskOn('claude');
      let writing!: () => void;
      const started = new Promise<void>((r) => { writing = r; });
      await writers({ ask: () => { writing(); return new Promise<string>(() => {}); } });
      const run = pick(taskId, 'codex', 'Keep these words.').catch((err: unknown) => err);
      await started;
      const behind = pick(taskId, 'codex', '').catch((err: unknown) => err);
      await cancelPendingSwitch(taskId);
      expect(await run).toMatchObject({ code: 'switch_cancelled' });
      expect(await behind).toMatchObject({ code: 'switch_cancelled' });
      expect(edges.starts).toHaveLength(0);
      expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
      expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', error: 'cancelled' });
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
    });

    it('a second pick of the same engine, sent while the first is written, sends its words to the session the first made', async () => {
      const { taskId } = await taskOn('claude');
      let go!: () => void;
      const gate = new Promise<void>((r) => { go = r; });
      let writing!: () => void;
      const started = new Promise<void>((r) => { writing = r; });
      await writers({ ask: async () => { writing(); await gate; return SUMMARY; } });
      const first = pick(taskId, 'codex', 'The first words.');
      await started;
      const second = pick(taskId, 'codex', 'The second words.');
      go();
      const made = (await first).sessionId!;
      expect(await second).toMatchObject({ state: 'done', engine: 'codex', sessionId: made });
      expect(edges.starts).toHaveLength(1);
      expect((await getStore()).queues[made]?.map((r) => r.message)).toEqual(['The second words.']);
    });

    /** The first switch, to codex, held while its summary is written. */
    const writingFirst = async (message = '') => {
      const { taskId, sid } = await taskOn('claude');
      let go!: () => void;
      const gate = new Promise<void>((r) => { go = r; });
      let writing!: () => void;
      const started = new Promise<void>((r) => { writing = r; });
      await writers({ ask: async () => { writing(); await gate; return SUMMARY; } });
      const first = pick(taskId, 'codex', message).then((r) => ({ r }), (e: unknown) => ({ e }));
      await started;
      return { taskId, sid, first, go };
    };

    it('a newer pick while the first is written takes its place when nothing was sent to it: the task goes straight there', async () => {
      const { taskId, sid, first, go } = await writingFirst();
      const second = pick(taskId, 'opencode', '');
      await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'switching', to: { engine: 'opencode' } }));
      go();
      expect(await first).toMatchObject({ e: { code: 'switch_cancelled' } });
      expect(await second).toMatchObject({ state: 'done', engine: 'opencode' });
      expect(edges.starts.map((s) => s.engine)).toEqual(['opencode']);
      expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', from_session_id: sid, to: { engine: 'opencode' } });
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
    });

    it('a newer pick waits its turn when a message was sent to the first', async () => {
      const { taskId, first, go } = await writingFirst('For Codex.');
      const second = pick(taskId, 'opencode', '');
      await vi.waitFor(async () => expect((await getTask(taskId)).engine_picks).toMatchObject([{ to: { engine: 'opencode' } }]));
      go();
      expect(await first).toMatchObject({ r: { state: 'done', engine: 'codex' } });
      expect(await second).toMatchObject({ state: 'done', engine: 'opencode' });
      expect(edges.starts.map((s) => s.engine)).toEqual(['codex', 'opencode']);
    });

    it('a newer pick waits its turn when a message was sent since, and is held for the first', async () => {
      const { taskId, sid, first, go } = await writingFirst();
      await mutateStore((st) => {
        st.queues[sid] = [{ id: 'held-1', sessionId: sid, taskId, message: 'Held words.', status: 'parked', parkedReason: MOVE_HELD_REASON, enqueuedAt: Date.now(), sentBy: 'person' } as never];
      }, false, true);
      const second = pick(taskId, 'opencode', '');
      await vi.waitFor(async () => expect((await getTask(taskId)).engine_picks).toMatchObject([{ to: { engine: 'opencode' } }]));
      go();
      expect(await first).toMatchObject({ r: { state: 'done', engine: 'codex' } });
      await second;
      expect(edges.starts.map((s) => s.engine)).toEqual(['codex', 'opencode']);
    });

    it('one out of usage is not asked: Walnut writes it, and with no summary at all the conversation goes along', async () => {
      const { taskId, sid } = await taskOn('claude');
      await updateSessionRecord(sid, { usageLimit: { state: 'waiting', engine: 'claude', since: new Date().toISOString(), resetsAt: new Date(Date.now() + 3_600_000).toISOString(), resumes: 0, tries: 0 } } as never);
      await writers({ ask: async (_old, q) => { asked.push(q); return SUMMARY; }, own: async () => null });
      expect(await pick(taskId, 'codex')).not.toHaveProperty('summary');
      expect(asked).toEqual([]);
      expect(String(edges.starts[0].message)).toContain('the magic word is PELICAN');
    });
  });

  it('ping-pong: each switch back resumes that engine\'s session, given only the turns since it left', async () => {
    const { taskId, sid } = await taskOn('claude');
    const codex = (await requestEngineSwitch({ taskId, engine: 'codex', message: 'On Codex.', source: 'ui' })).sessionId!;
    edges.history[codex] = [
      { role: 'user', text: 'On Codex.', timestamp: '2026-10-20T11:00:00Z', hints: [{ kind: 'engine-switch', text: 'claude context' }] },
      { role: 'assistant', text: 'codex turn one', timestamp: '2026-10-20T11:01:00Z' },
    ];
    expect((await requestEngineSwitch({ taskId, engine: 'claude', message: 'Back on Claude.', source: 'ui' })).sessionId).toBe(sid);
    // The resumed session takes its message (no runner here: the row is consumed by hand).
    await mutateStore((st) => { delete st.queues[sid]; }, false, true);
    // What the resumed Claude session now holds: its old context, the resume message, a new turn.
    edges.history[sid] = [
      ...HISTORY,
      { role: 'user', text: 'Back on Claude.', timestamp: '2026-10-20T12:00:00Z', hints: [{ kind: 'engine-switch', text: 'codex turn one' }] },
      { role: 'assistant', text: 'claude turn two', timestamp: '2026-10-20T12:01:00Z' },
    ];
    const again = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Codex again.', source: 'ui' });
    expect(again).toMatchObject({ resumed: true, sessionId: codex, carriedTurns: 1 });
    // (The earlier resume message, never consumed here, moved along as a held row.)
    const row = (await getStore()).queues[codex]?.find((r) => r.message.includes('Codex again.'))?.message ?? '';
    expect(row).toContain('claude turn two');
    expect(row).toContain('Back on Claude.');
    expect(row).not.toContain('the magic word is PELICAN'); // Codex already holds it
    expect(edges.starts).toHaveLength(1);
  });

  /** What a session holds once the switch's message, and the answer to it, are in: at the clock's own time, as a transcript says it. */
  const saidNow = async (id: string, text: string, carried = 'what came before') => {
    edges.history[id] = [...(edges.history[id] ?? []),
      { role: 'user', text, timestamp: new Date().toISOString(), hints: [{ kind: 'engine-switch', text: carried }] },
      { role: 'assistant', text: `Answer to ${text}`, timestamp: new Date().toISOString() }];
  };
  /** One switch, with a message the session it goes to takes at once (no runner here), some seconds after the last. */
  const goNow = async (taskId: string, engine: string, message: string) => {
    vi.setSystemTime(Date.now() + 10_000);
    const r = await requestEngineSwitch({ taskId, engine, message, source: 'ui' });
    const given = (await getStore()).queues[r.sessionId!]?.find((m) => m.message.includes(message))?.message ?? '';
    await mutateStore((st) => { st.queues = {}; }, false, true);
    vi.setSystemTime(Date.now() + 2_000);
    return { ...r, given };
  };

  it('an engine left and come back to between two others hides none of them from the one before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { taskId, sid } = await taskOn('claude');
      const codex = (await goNow(taskId, 'codex', 'Count the red pots.')).sessionId!;
      await saidNow(codex, 'Count the red pots.');
      const pi = (await goNow(taskId, 'pi', 'Count the blue pots.')).sessionId!;
      await saidNow(pi, 'Count the blue pots.');
      expect((await goNow(taskId, 'codex', 'Count the green pots.')).sessionId).toBe(codex);
      await saidNow(codex, 'Count the green pots.', 'the blue pots');
      const back = await goNow(taskId, 'claude', 'How many of each?');
      expect(back).toMatchObject({ sessionId: sid, resumed: true, carriedTurns: 3 });
      const { given } = back;
      const order = ['Count the red pots.', 'Answer to Count the blue pots.', 'Answer to Count the green pots.'].map((w) => given.indexOf(w));
      expect(order.every((n) => n >= 0) && order[0] < order[1] && order[1] < order[2], given).toBe(true);
      await saidNow(sid, 'How many of each?', given);

      // Round again: only what ran since, the same engine twice in it once more.
      await goNow(taskId, 'codex', 'Count the white pots.'); await saidNow(codex, 'Count the white pots.');
      const grey = (await goNow(taskId, 'pi', 'Count the grey pots.')).sessionId!; await saidNow(grey, 'Count the grey pots.');
      await goNow(taskId, 'codex', 'Count the black pots.'); // left before it took the message
      const again = await goNow(taskId, 'claude', 'And now?');
      expect(again).toMatchObject({ sessionId: sid, resumed: true, carriedTurns: 2 });
      expect(again.given).toContain('Answer to Count the white pots.');
      expect(again.given).toContain('Answer to Count the grey pots.');
      expect(again.given).not.toContain('red pots');
    } finally { vi.useRealTimers(); }
  });

  it('the task\'s sessions say when each stretch on an engine ran, how many turns it had, and what went along', async () => {
    const { taskId, sid } = await taskOn('claude');
    edges.history[sid] = [
      { role: 'user', text: 'First question.', timestamp: '2026-10-20T10:00:00Z' },
      { role: 'assistant', text: 'First answer.', timestamp: '2026-10-20T10:01:00Z' },
      { role: 'user', text: 'Second question.', timestamp: '2026-10-20T10:02:00Z' },
      { role: 'assistant', text: 'Second answer.', timestamp: '2026-10-20T10:03:00Z' },
    ];
    const go = async (engine: string, message: string) => {
      const r = await requestEngineSwitch({ taskId, engine, message, source: 'ui' });
      await mutateStore((st) => { st.queues = {}; }, false, true); // no runner here
      return r.sessionId!;
    };
    /** What a session holds once the switch's message and the turns after it ran. */
    const said = (id: string, at: string, ...texts: string[]) => {
      edges.history[id] = [...(edges.history[id] ?? []), ...texts.flatMap((text, i) => [
        { role: 'user', text, timestamp: `2026-10-20T${at}:0${i}Z`, ...(i === 0 ? { hints: [{ kind: 'engine-switch', text: 'what came before' }] } : {}) },
        { role: 'assistant', text: `Answer to ${text}`, timestamp: `2026-10-20T${at}:0${i}Z` },
      ])];
    };
    const codex = await go('codex', 'On Codex.');
    said(codex, '11:00', 'On Codex.', 'More.', 'And more.');
    expect(await go('claude', 'Back.')).toBe(sid);
    said(sid, '12:00', 'Back.');
    expect(await go('codex', 'Codex again.')).toBe(codex);
    said(codex, '13:00', 'Codex again.', 'Still Codex.');
    expect(await go('claude', 'Back once more.')).toBe(sid);

    const { taskSessionsAnswer } = await import('../../../src/web/routes/engine-switch-v1.js');
    const { sessions } = await taskSessionsAnswer(await getTask(taskId)) as { sessions: Array<Record<string, never>> };
    const row = (id: string) => sessions.find((r) => String(r.session_id) === id)!;
    expect(row(codex).switched_from).toMatchObject({ session_id: sid, carried: 'whole', from_turns: 2 });
    expect(row(codex).resumes).toMatchObject([{ session_id: sid, from_turns: 1, carried_turns: 1 }]);
    expect(row(sid).switched_from).toBeUndefined();
    expect(row(sid).resumes).toMatchObject([{ session_id: codex, from_turns: 3, carried_turns: 3 }, { session_id: codex, from_turns: 2, carried_turns: 2 }]);
    expect(row(sid).resumed).toEqual((row(sid).resumes as unknown[])[1]);
  });

  it('a context too long for the next engine, only pointed at in its transcript, is never told as the whole', async () => {
    const { taskId } = await taskOn('claude');
    // Left for the first message there, and no message came.
    const gem = (await requestEngineSwitch({ taskId, engine: 'gemini', message: '', source: 'ui' })).sessionId!;
    const held = (await getSessionByClaudeId(gem))!.switchContext!;
    expect(held.text).toContain('the magic word is PELICAN');
    const long = Array.from({ length: 200_000 }, (_, i) => `bed ${i}`).join(' ');
    await updateSessionRecord(gem, { switchContext: { ...held, text: held.text.replace('the magic word is PELICAN', `the magic word is PELICAN ${long}`) } } as never);
    const codex = (await requestEngineSwitch({ taskId, engine: 'codex', message: '', source: 'ui' })).sessionId!;
    expect((await getSessionByClaudeId(codex))!.switchContext!.text).not.toContain('PELICAN');

    const { taskSessionsAnswer } = await import('../../../src/web/routes/engine-switch-v1.js');
    const { sessions } = await taskSessionsAnswer(await getTask(taskId)) as { sessions: Array<{ session_id: string; switched_from?: { carried?: string } }> };
    const carried = (id: string) => sessions.find((r) => r.session_id === id)!.switched_from!.carried;
    expect(carried(gem)).toBe('whole');
    expect(carried(codex)).toBe('part');
    expect((await getTask(taskId)).engine_switch?.carried?.as).toBe('part');
  });

  it('an engine that cannot load an old session (Gemini) gets a new session on the way back', async () => {
    const { taskId } = await taskOn('claude');
    const gem = (await requestEngineSwitch({ taskId, engine: 'gemini', message: 'On Gemini.', source: 'ui' })).sessionId!;
    edges.history[gem] = [{ role: 'user', text: 'On Gemini.', timestamp: '2026-10-20T11:00:00Z' }, { role: 'assistant', text: 'gemini ok', timestamp: '2026-10-20T11:01:00Z' }];
    await requestEngineSwitch({ taskId, engine: 'claude', message: 'Back.', source: 'ui' });
    const again = await requestEngineSwitch({ taskId, engine: 'gemini', message: 'Gemini again.', source: 'ui' });
    expect(again.resumed).toBeUndefined();
    expect(again.sessionId).not.toBe(gem);
  });

  it('a session left in an error is not resumed on the way back: a new one carries the context', async () => {
    // 2026-11-05: a Pi thread failed every first message ("invalid encrypted view"), and each switch back resumed it.
    const { taskId } = await taskOn('claude');
    const pi = (await requestEngineSwitch({ taskId, engine: 'pi', message: 'On Pi.', source: 'ui' })).sessionId!;
    edges.history[pi] = [{ role: 'user', text: 'On Pi.', timestamp: '2026-10-20T11:00:00Z' }];
    await updateSessionRecord(pi, { process_status: 'error', errorMessage: 'protocol: ACP provider protocol operation failed' } as never);
    await requestEngineSwitch({ taskId, engine: 'claude', message: 'Back.', source: 'ui' });
    const again = await requestEngineSwitch({ taskId, engine: 'pi', message: 'Pi again.', source: 'ui' });
    expect(again.resumed).toBeUndefined();
    expect(again.sessionId).not.toBe(pi);
  });

  it('a session whose message is still queued counts as in a turn: the switch waits', async () => {
    const { taskId, sid } = await taskOn('claude');
    await mutateStore((s) => {
      s.queues[sid] = [{ id: 'qm-w', sessionId: sid, message: 'not delivered yet', status: 'pending', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'After it.', source: 'ui', when: 'turn_end' });
    expect(res.state).toBe('pending');
    expect(edges.starts).toHaveLength(0);
  });

  it('a person\'s pick runs at once over a queued message, which moves to the new session', async () => {
    const { taskId, sid } = await taskOn('claude');
    await mutateStore((s) => {
      s.queues[sid] = [{ id: 'qm-n', sessionId: sid, message: 'not delivered yet', status: 'pending', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Now.', source: 'ui' });
    expect(res.state).toBe('done');
    expect((await getStore()).queues[res.sessionId!]?.map((r) => r.message)).toEqual(['not delivered yet']);
  });

  describe('a message on its way to an engine that is still starting', () => {
    /** The row a delivery holds while its engine starts; `back`: what withdrawUnsent makes of it. */
    const onItsWay = async (sid: string, message: string) => {
      const put = (status: string) => mutateStore((st) => { st.queues[sid] = [{ id: 'qm-way', sessionId: sid, message, status, sentBy: 'person', enqueuedAt: new Date().toISOString() } as never]; }, false, true);
      await put('processing');
      edges.unsent = async () => { await put('pending'); return 'back'; };
    };

    it('goes with the task, and the turn it never began is not told as cut', async () => {
      const { taskId, sid } = await taskOn('opencode');
      await onItsWay(sid, 'Name one HERON.');
      const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
      expect((await getStore()).queues[res.sessionId!]).toMatchObject([{ id: 'qm-way', status: 'pending', message: expect.stringContaining('Name one HERON.') }]);
      expect((await getStore()).queues[sid] ?? []).toEqual([]);
      expect((await getStore()).queues[res.sessionId!]![0].message).not.toContain(TURN_CUT_NOTE);
    });

    it('takes along the conversation that only it carried, once; the session it left has it still for a switch back', async () => {
      const { taskId } = await taskOn('claude');
      // Picked with no message: what it carries waits for the first one.
      const idle = (await requestEngineSwitch({ taskId, engine: 'opencode', source: 'ui' })).sessionId!;
      const waits = (await getSessionByClaudeId(idle))!.switchContext!.text;
      expect(waits).toContain('the magic word is PELICAN');
      await updateSessionRecord(idle, { switchContext: undefined } as never);
      await onItsWay(idle, `${waits}\n\nName one HERON.`);
      // The earlier Claude session must not be resumed: this is about a session that starts from what is carried.
      const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
      const [row] = (await getStore()).queues[res.sessionId!]!;
      expect(row.message.split('the magic word is PELICAN')).toHaveLength(2);
      expect(row.message.trimEnd().endsWith('Name one HERON.')).toBe(true);
      expect(row.message).not.toContain('held no conversation');
      expect((await getTask(taskId)).engine_switch).toMatchObject({ carried: { as: 'whole' }, carried_turns: 1 });
      expect((await getSessionByClaudeId(idle))!.switchContext!.text).toBe(waits);
    });

    it('one its engine has just taken is a turn: a switch that waits for turns waits for it', async () => {
      const { taskId, sid } = await taskOn('opencode');
      edges.unsent = async () => { await updateSessionRecord(sid, { process_status: 'running' } as never); return 'gone'; };
      const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui', when: 'turn_end' });
      expect(res).toMatchObject({ state: 'pending', waitsFor: 'turn' });
      expect(edges.stops).toEqual([]);
    });

    it('and a person\'s switch stops it as it stops any turn, and says so', async () => {
      _setSwitchTurnStopMsForTesting(1);
      const { taskId, sid } = await taskOn('opencode');
      await mutateStore((st) => { st.queues[sid] = [{ id: 'qm-way', sessionId: sid, message: 'Name one HERON.', status: 'processing', enqueuedAt: new Date().toISOString() } as never]; }, false, true);
      edges.unsent = async () => { await updateSessionRecord(sid, { process_status: 'running' } as never); return 'gone'; };
      await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
      expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', turn_cut: true });
    });
  });

  it('a session that holds nothing of the conversation hands on what the session before it held', async () => {
    const { taskId, sid } = await taskOn('claude');
    const empty = (await requestEngineSwitch({ taskId, engine: 'opencode', source: 'ui' })).sessionId!;
    // What it was given is nowhere any more: no message of it, no record of it.
    await updateSessionRecord(empty, { switchContext: undefined } as never);
    const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    const given = (await getSessionByClaudeId(res.sessionId!))!.switchContext!.text;
    expect(given).toContain('the magic word is PELICAN');
    expect(given).not.toContain('held no conversation');
    expect((await getTask(taskId)).engine_switch).toMatchObject({ from_session_id: empty, carried_turns: 1 });
    expect((await getSessionByClaudeId(sid))?.archived).toBe(true);
  });

  describe('the phase of the task once its switch is done', () => {
    const phase = async (taskId: string) => (await getTask(taskId)).phase;

    it('a turn the switch stopped, with nothing left to answer: handed back, as its end would have', async () => {
      _setSwitchTurnStopMsForTesting(1);
      const { taskId } = await taskOn('claude', { status: 'running' });
      await updateTaskRaw(taskId, { phase: 'IN_PROGRESS' } as never);
      await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
      await vi.waitFor(async () => expect(await phase(taskId)).toBe('NEED_ACTION'));
    });

    it('a message that went along is still to be answered: in progress', async () => {
      const { taskId, sid } = await taskOn('claude');
      await updateTaskRaw(taskId, { phase: 'IN_PROGRESS' } as never);
      await mutateStore((s) => { s.queues[sid] = [{ id: 'qm-n', sessionId: sid, message: 'not delivered yet', status: 'pending', enqueuedAt: new Date().toISOString() } as never]; }, false, true);
      await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
      expect(await phase(taskId)).toBe('IN_PROGRESS');
    });

    it.each(['WAITING', 'COMPLETE', 'NEED_ACTION'])('%s stays', async (was) => {
      const { taskId } = await taskOn('claude');
      await updateTaskRaw(taskId, { phase: was } as never);
      await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
      expect(await phase(taskId)).toBe(was);
    });
  });

  it('a restart in the middle of a resume still sends its message, once', async () => {
    const { taskId, sid } = await taskOn('claude');
    const codex = (await requestEngineSwitch({ taskId, engine: 'codex', message: 'On Codex.', source: 'ui' })).sessionId!;
    // The state a crash left: the earlier session is the task's again, its message not queued.
    await updateSessionRecord(codex, { archived: true, archive_reason: 'engine_switched:claude' } as never);
    await updateSessionRecord(sid, { archived: false, archive_reason: undefined, supersededBy: undefined } as never);
    await linkSession(taskId, sid);
    await updateTaskRaw(taskId, {
      engine_switch: {
        id: 'es-crash', state: 'switching', at: new Date().toISOString(), from_session_id: codex, to: { engine: 'claude', host: '__local__' },
        message: 'Back.', resume_session_id: sid, resume_message: 'HINTED Back.', by: 'human',
      },
    } as never, { source: 'ui' });
    await resumeEngineSwitches();
    await resumeEngineSwitches();
    const rows = ((await getStore()).queues[sid] ?? []).filter((r) => r.message.includes('HINTED Back.'));
    expect(rows).toHaveLength(1);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', resumed: true, session_id: sid });
  });

  it('a restart after a new session started idle for a person\'s Stop: the stop goes along, and what it was to start with waits there, once', async () => {
    const { taskId, sid } = await taskOn('claude');
    const { markPersonStop, personStopNow } = await import('../../../src/core/sessions/person-stop.js');
    await markPersonStop(sid, 'person', 'turn');
    await updateSessionRecord(sid, { archived: true, archive_reason: 'engine_switched:codex' } as never);
    await createSessionRecord('codex-idle', taskId, 'Marina', '/work/repo');
    await linkSession(taskId, 'codex-idle');
    await updateTaskRaw(taskId, {
      engine_switch: {
        id: 'es-idle', state: 'switching', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'codex', host: '__local__' },
        message: 'Go on.', start_message: 'HINTED Go on.', by: 'task:other',
      },
    } as never, { source: 'ui' });
    await resumeEngineSwitches();
    await resumeEngineSwitches();
    expect(await personStopNow('codex-idle')).toMatchObject({ by: 'person', how: 'turn' });
    const rows = ((await getStore()).queues['codex-idle'] ?? []).filter((r) => r.message.includes('HINTED Go on.'));
    expect(rows).toMatchObject([{ id: 'qm-es-idle', status: 'parked' }]);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', session_id: 'codex-idle' });
  });

  it('a session whose history changed since the task left it is not resumed: a new session carries the context', async () => {
    const { taskId, sid } = await taskOn('claude');
    const first = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Continue on Codex.', source: 'ui' });
    edges.history[first.sessionId!] = [{ role: 'user', text: 'Continue on Codex.', timestamp: '2026-10-20T11:00:00Z' }, { role: 'assistant', text: 'Codex ran the suite: green.', timestamp: '2026-10-20T11:05:00Z' }];
    edges.history[sid] = [...HISTORY, { role: 'user', text: 'someone wrote here later', timestamp: '2026-10-20T12:00:00Z' }];
    const back = await requestEngineSwitch({ taskId, engine: 'claude', message: 'Back to Claude Code.', source: 'ui' });
    expect(back.resumed).toBeUndefined();
    expect(back.sessionId).not.toBe(sid);
    expect(edges.starts).toHaveLength(2);
    expect(String(edges.starts[1].message)).toContain('Codex ran the suite: green.');
  });

  it('a later compaction, or another model, starts a new session instead of resuming', async () => {
    const { taskId } = await taskOn('claude');
    const first = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Continue on Codex.', source: 'ui' });
    edges.history[first.sessionId!] = [{ role: 'user', text: 'Continue on Codex.', timestamp: '2026-10-20T11:00:00Z' }, { role: 'assistant', text: 'ok', timestamp: '2026-10-20T11:05:00Z' }];
    await updateSessionRecord('old-claude-sid', { cliModel: 'claude-opus-5-5' } as never);
    const other = await requestEngineSwitch({ taskId, engine: 'claude', model: 'claude-sonnet-5-5', message: 'Back.', source: 'ui' });
    expect(other.resumed).toBeUndefined();

    // A Claude session that compacted after it took over is not a prefix any more either.
    const { task } = await addTask({ title: 'Compacted', project: 'Marina', cwd: '/work/repo' } as never);
    await createSessionRecord('codex-a', task.id, 'Marina', '/work/repo');
    await updateSessionRecord('codex-a', { engine: 'codex', process_status: 'idle', messageCount: 2 } as never);
    edges.history['codex-a'] = [{ role: 'user', text: 'start on codex', timestamp: '2026-10-20T09:00:00Z' }, { role: 'assistant', text: 'ok', timestamp: '2026-10-20T09:01:00Z' }];
    const toClaude = await requestEngineSwitch({ taskId: task.id, engine: 'claude', message: 'On Claude.', source: 'ui' });
    edges.history[toClaude.sessionId!] = HISTORY; // holds a compaction
    const backToCodex = await requestEngineSwitch({ taskId: task.id, engine: 'codex', message: 'Back to Codex.', source: 'ui' });
    expect(backToCodex.resumed).toBeUndefined();
    expect(backToCodex.sessionId).not.toBe('codex-a');
  });

  it('a message for the old session while the switch runs is held there at once and lands in the new session', async () => {
    const { taskId, sid } = await taskOn('claude');
    let release!: () => void;
    edges.gate = new Promise<void>((r) => { release = r; });
    const run = requestEngineSwitch({ taskId, engine: 'codex', message: 'Go on.', source: 'ui' });
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1));
    // Never a send that waits for the switch: with no row its bubble had no Edit and no Delete.
    expect(await activeSessionFor(sid)).toBe(sid);
    await sendMessageToSession(sid, 'And water the beds.', { source: 'ui', taskId });
    expect((await getStore()).queues[sid]).toMatchObject([{ message: 'And water the beds.', status: 'parked', parkedReason: SWITCH_HELD_REASON }]);
    // An agent's second pick while it runs is refused, never dropped silently.
    await expect(requestEngineSwitch({ taskId, engine: 'gemini', message: 'x', source: 'ui', callerSid: 'agent-sid' })).rejects.toMatchObject({ code: 'switch_in_progress' });
    release();
    const res = await run;
    expect(await activeSessionFor(sid)).toBe(res.sessionId);
    edges.gate = undefined;
    expect((await getStore()).queues[sid] ?? []).toEqual([]);
    expect((await getStore()).queues[res.sessionId!]?.map((m) => m.message)).toEqual(['And water the beds.']);
  });

  it('the boot\'s look at cut switches leaves alone a switch this server runs now', async () => {
    // 2026-11-25: a switch that ran when the boot's look came (15 s after it) was taken for one a
    // restart cut: its old session was made the task's again under the live run.
    const { taskId, sid } = await taskOn('claude');
    let release!: () => void;
    edges.gate = new Promise<void>((r) => { release = r; });
    let early: unknown;
    const run = requestEngineSwitch({ taskId, engine: 'codex', message: 'Go on.', source: 'ui' });
    run.catch((e: unknown) => { early = e; });
    await vi.waitFor(() => expect(edges.starts, String(early)).toHaveLength(1), { timeout: 10_000 });
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'switching' });
    expect(await resumeEngineSwitches()).toBe(0);
    expect(await getSessionByClaudeId(sid)).toMatchObject({ archived: true, archive_reason: 'engine_switched:codex' });
    edges.gate = undefined;
    release();
    const res = await run;
    expect(res).toMatchObject({ state: 'done', engine: 'codex' });
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(res.sessionId);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', session_id: res.sessionId });
  });

  it('two picks queued behind a running switch: only the newest runs, the older is told it was replaced', async () => {
    // Review round 6: both passed the in-flight check, and the newer was answered with the older's switch.
    const { taskId } = await taskOn('claude');
    let release!: () => void;
    edges.gate = new Promise<void>((r) => { release = r; });
    const first = requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1));
    const older = requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' }).then((r) => ({ r }), (e: unknown) => ({ e }));
    const newest = requestEngineSwitch({ taskId, engine: 'opencode', source: 'ui' });
    edges.gate = undefined;
    release();
    await first;
    const last = await newest;
    expect(await older).toMatchObject({ e: { code: 'switch_superseded' } });
    expect(last).toMatchObject({ state: 'done', engine: 'opencode' });
    expect(edges.starts).toHaveLength(2);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(last.sessionId);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', session_id: last.sessionId });
  });

  describe('a pick that waits behind another switch is on the task, its message too', () => {
    /** A switch to codex that is starting, held there until `go`. */
    const starting = async () => {
      const made = await taskOn('claude');
      let go!: () => void;
      edges.gate = new Promise<void>((r) => { go = () => { edges.gate = undefined; r(); }; });
      const first = requestEngineSwitch({ taskId: made.taskId, engine: 'codex', message: 'The first words.', source: 'ui', detach: true });
      await first;
      await vi.waitFor(() => expect(edges.starts).toHaveLength(1));
      return { ...made, go };
    };
    const pick = (taskId: string, engine: string, message = '') => requestEngineSwitch({ taskId, engine, message, source: 'ui', detach: true } as never);
    const settled = (taskId: string, engine: string) => vi.waitFor(async () => {
      expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', to: { engine } });
    }, { timeout: 10_000 });

    it('before its sender is answered, and off the list once its switch holds the words', async () => {
      const { taskId, go } = await starting();
      expect(await pick(taskId, 'pi', 'The second words.')).toMatchObject({ state: 'pending', engine: 'pi' });
      expect((await getTask(taskId)).engine_picks).toMatchObject([{ to: { engine: 'pi' }, message: 'The second words.' }]);
      go();
      await settled(taskId, 'pi');
      expect(String(edges.starts[1].message)).toContain('The second words.');
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
    });

    it('a newer pick goes with the words of the one it takes the place of', async () => {
      const { taskId, go } = await starting();
      await pick(taskId, 'pi', 'The second words.');
      await pick(taskId, 'opencode', 'The third words.');
      go();
      await settled(taskId, 'opencode');
      expect(edges.starts).toHaveLength(2);
      expect(String(edges.starts[1].message)).toMatch(/The second words\.\n\nThe third words\./);
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
    });

    it('a restart: the switch it cut runs, then the pick with its message', async () => {
      const { taskId, sid } = await taskOn('claude');
      const at = new Date().toISOString();
      await updateTaskRaw(taskId, {
        engine_switch: { id: 'es-cut', state: 'pending', at, from_session_id: sid, to: { engine: 'codex' }, by: 'human', message: 'The first words.', typed: true },
        engine_picks: [{ id: 'ep-1', at, source: 'ui', to: { engine: 'pi' }, message: 'The second words.' }],
      } as never);
      await resumeEngineSwitches();
      await settled(taskId, 'pi');
      expect(edges.starts.map((x) => x.engine)).toEqual(['codex', 'pi']);
      expect(String(edges.starts[0].message)).toContain('The first words.');
      expect(String(edges.starts[1].message)).toContain('The second words.');
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
    });

    it('a restart after the first switch was over: the pick runs once, whoever looks', async () => {
      const { taskId } = await taskOn('claude');
      await updateTaskRaw(taskId, { engine_picks: [{ id: 'ep-2', at: new Date().toISOString(), source: 'ui', to: { engine: 'pi' }, message: 'Water the seedlings.' }] } as never);
      await Promise.all([resumeEngineSwitches(), resumeEngineSwitches()]);
      await settled(taskId, 'pi');
      expect(edges.starts).toHaveLength(1);
    });

    it('one that cannot run is shown as not sent, with its words', async () => {
      const { taskId, go } = await starting();
      await pick(taskId, 'pi', 'The second words.');
      edges.failStart = true;
      go();
      await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', message: expect.stringContaining('The second words.') }), { timeout: 10_000 });
      edges.failStart = false;
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
    });

    it('one called off while it was being checked does not run, and is not said to have failed', async () => {
      const { taskId, sid } = await taskOn('claude');
      const state = { id: 'es-gone', state: 'pending', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'pi' }, by: 'human', message: 'Taken back.', typed: true, picks: ['ep-gone'] };
      await expect(runEngineSwitch(taskId, state as never, { now: true })).rejects.toMatchObject({ code: 'switch_cancelled' });
      expect(edges.starts).toHaveLength(0);
      expect((await getTask(taskId)).engine_switch).toBeUndefined();
    });

    it('the words a session took are not sent again when a restart came before they left the list', async () => {
      const { taskId, sid } = await taskOn('claude');
      const picks = [{ id: 'ep-same', at: new Date().toISOString(), source: 'ui', to: { engine: 'claude' }, message: 'Only once.' }];
      for (let i = 0; i < 2; i++) {
        await updateTaskRaw(taskId, { engine_picks: picks } as never);
        await resumeEngineSwitches();
        await vi.waitFor(async () => expect((await getTask(taskId)).engine_picks ?? []).toEqual([]), { timeout: 10_000 });
      }
      expect((await getStore()).queues[sid]?.map((r) => r.message)).toEqual(['Only once.']);
    });

    it('a pick refused after a failed one keeps the words of both', async () => {
      const { taskId, sid } = await taskOn('claude', { host: 'devbox' });
      edges.hostEngines.devbox = { pi: { installed: false, version: null, reason: 'pi is not installed' } };
      const at = new Date().toISOString();
      await updateTaskRaw(taskId, {
        engine_switch: { id: 'es-1', state: 'failed', error: 'it would not start', at, from_session_id: sid, to: { engine: 'codex' }, by: 'human', message: 'The first words.', typed: true },
        engine_picks: [{ id: 'ep-3', at, source: 'ui', to: { engine: 'pi' }, message: 'The second words.' }],
      } as never);
      await resumeEngineSwitches();
      await vi.waitFor(async () => expect((await getTask(taskId)).engine_picks ?? []).toEqual([]), { timeout: 10_000 });
      await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', message: 'The first words.\n\nThe second words.' }), { timeout: 10_000 });
      edges.hostEngines = {};
    });

    it('a message a restart caught on its way to the session goes once, and no pick runs with it', async () => {
      const { taskId, sid } = await taskOn('claude');
      for (let i = 0; i < 2; i++) {
        await updateTaskRaw(taskId, { engine_picks: [{ id: 'ep-way', at: new Date().toISOString(), source: 'ui', to: { engine: 'codex' }, message: 'On its way.', send_to: sid }] } as never);
        await resumeEngineSwitches();
      }
      expect((await getStore()).queues[sid]?.map((r) => r.message)).toEqual(['On its way.']);
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
      expect(edges.starts).toHaveLength(0);
    });

    it('two picks of the engine the task is on already: each message goes once', async () => {
      const { taskId, go } = await starting();
      await pick(taskId, 'codex', 'One.');
      go();
      await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch?.state).toBe('done'), { timeout: 10_000 });
      await pick(taskId, 'codex', 'Two.').catch(() => {});
      const made = (await getTask(taskId)).engine_switch!.session_id!;
      await vi.waitFor(async () => expect((await getTask(taskId)).engine_picks ?? []).toEqual([]), { timeout: 10_000 });
      const sent = ((await getStore()).queues[made] ?? []).map((r) => r.message);
      expect(sent.filter((m) => m.includes('One.'))).toHaveLength(1);
      expect(sent.filter((m) => m.includes('Two.')).length).toBeLessThanOrEqual(1);
    });

    it('called off for the session behind an agent\'s switch: the person\'s words go once, that of the agent apart', async () => {
      const { taskId, sid } = await taskOn('claude');
      await updateTaskRaw(taskId, {
        engine_switch: { id: 'es-agent', state: 'pending', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'codex' }, by: 'automation:nightly', message: 'From the agent.', typed: true },
        engine_picks: [{ id: 'ep-own', at: new Date().toISOString(), source: 'ui', to: { engine: 'pi' }, message: 'From the person.' }],
      } as never);
      expect(await cancelPendingSwitch(taskId, { deliver: true })).toEqual({ cancelled: true, delivered: true });
      expect((await getStore()).queues[sid]?.map((r) => r.message)).toEqual(['From the person.', expect.stringContaining('From the agent.')]);
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
    });

    it('an automation\'s pick is not kept with a person\'s', async () => {
      const { taskId, go } = await starting();
      const other = requestEngineSwitch({ taskId, engine: 'pi', message: 'By a script.', source: 'automation:nightly' }).catch((err: unknown) => err);
      await pick(taskId, 'opencode', 'By the person.');
      expect((await getTask(taskId)).engine_picks?.map((p) => p.message)).toEqual(['By the person.']);
      go();
      expect(await other).toMatchObject({ code: 'switch_superseded' });
      await settled(taskId, 'opencode');
      expect(String(edges.starts[1].message)).not.toContain('By a script.');
    });

    it('an automation\'s pick that waited and was refused is shown under its own name', async () => {
      const { taskId } = await taskOn('claude');
      edges.hostEngines.__local__ = { pi: { installed: false, version: null, reason: 'pi is not installed' } };
      let go!: () => void;
      edges.gate = new Promise<void>((r) => { go = () => { edges.gate = undefined; r(); }; });
      const first = requestEngineSwitch({ taskId, engine: 'codex', message: 'The first words.', source: 'ui' });
      await vi.waitFor(() => expect(edges.starts).toHaveLength(1));
      const other = requestEngineSwitch({ taskId, engine: 'pi', message: 'By a script.', source: 'automation:nightly' });
      go();
      await first;
      await expect(other).rejects.toMatchObject({ code: 'engine_not_on_host' });
      expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', message: 'By a script.', by: 'automation:nightly' });
      edges.hostEngines = {};
    });

    it('one to another folder is not kept as a pick: its text never goes out as the person\'s', async () => {
      const { taskId, go } = await starting();
      const other = requestEngineSwitch({ taskId, engine: 'pi', cwd: `${WALNUT_HOME}/other`, message: 'Handed on by Walnut.', source: 'ui' }).catch((err: unknown) => err);
      await pick(taskId, 'opencode', 'By the person.');
      expect((await getTask(taskId)).engine_picks?.map((p) => p.message)).toEqual(['By the person.']);
      go();
      expect(await other).toMatchObject({ code: 'switch_superseded' });
      await settled(taskId, 'opencode');
      expect(String(edges.starts[1].message)).not.toContain('Handed on by Walnut.');
    });

    it('the same words with another picture are two messages', async () => {
      const { joinAsked } = await import('../../../src/core/sessions/engine-switch-picks.js');
      const one = { message: '[Image: /a.png]\nLook at this.', display_text: 'Look at this.' };
      const two = { message: '[Image: /b.png]\nLook at this.', display_text: 'Look at this.' };
      expect(joinAsked([one, two]).message).toBe(`${one.message}\n\n${two.message}`);
    });

    it('called off alone while the switch before it starts: it never runs, and that switch goes on', async () => {
      const { taskId, go } = await starting();
      await pick(taskId, 'pi', 'The second words.');
      expect(await cancelPendingSwitch(taskId)).toEqual({ cancelled: true, words: 'The second words.' });
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
      go();
      await settled(taskId, 'codex');
      // The next one asked runs in its place: the one called off never did.
      await requestEngineSwitch({ taskId, engine: 'opencode', source: 'ui' });
      expect(edges.starts.map((x) => x.engine)).toEqual(['codex', 'opencode']);
    });
  });

  describe('called off', () => {
    const PAGE = { by: 'human', door: 'console' } as const;
    /** A switch whose summary is being written, for as long as the test wants. */
    const summing = async (message = 'The first words.', extra: Record<string, unknown> = {}) => {
      const made = await taskOn('claude');
      let writing!: () => void;
      const started = new Promise<void>((r) => { writing = r; });
      (await import('../../../src/core/sessions/handoff-summary.js')).__setSummaryDepsForTesting({ ask: () => { writing(); return new Promise<string>(() => {}); } } as never);
      const run = requestEngineSwitch({ taskId: made.taskId, engine: 'codex', message, source: 'ui', carry: 'summary', ...extra } as never).catch((err: unknown) => err);
      await started;
      return { ...made, run };
    };
    afterEach(async () => { (await import('../../../src/core/sessions/handoff-summary.js')).__setSummaryDepsForTesting(null); });
    const queued = async (sid: string) => (await getStore()).queues[sid] ?? [];

    it('from a page with the box open: the switch\'s message and those held for it go back, with their pictures; an agent\'s goes to the session that stays', async () => {
      const { taskId, sid, run } = await summing(`${imageContextBlock(['/up/kite.png'])}The first words.`, { displayText: 'The first words.' });
      await sendMessageToSession(sid, 'The second words.', { source: 'ui', taskId });
      await sendMessageToSession(sid, 'From the helper.', { taskId });
      const res = await cancelPendingSwitch(taskId, { toBox: PAGE });
      expect(res).toMatchObject({ cancelled: true, back: { messages: [`${imageContextBlock(['/up/kite.png'])}The first words.`, 'The second words.'] } });
      expect(res.back!.messageIds).toHaveLength(2);
      expect(res).not.toHaveProperty('words');
      expect(await run).toMatchObject({ code: 'switch_cancelled' });
      await vi.waitFor(async () => expect(await queued(sid)).toMatchObject([{ message: expect.stringContaining('From the helper.'), status: 'pending' }]));
      expect((await getTask(taskId)).engine_switch).not.toHaveProperty('message');
      expect(edges.starts).toHaveLength(0);
      expect(edges.stops).toEqual([]);
    });

    it('from anywhere else: what was held goes to the session that stays, as before', async () => {
      const { taskId, sid, run } = await summing();
      await sendMessageToSession(sid, 'The second words.', { source: 'ui', taskId });
      expect(await cancelPendingSwitch(taskId)).toEqual({ cancelled: true, words: 'The first words.' });
      await run;
      expect(await queued(sid)).toMatchObject([{ message: 'The second words.', status: 'pending' }]);
    });

    it('the page that asked is gone: its words go to the session that stays, never lost', async () => {
      const { taskId, sid, run } = await summing();
      const { back } = await cancelPendingSwitch(taskId, { toBox: PAGE });
      await run;
      await sendInstead(taskId, back!);
      expect(await queued(sid)).toMatchObject([{ message: 'The first words.' }]);
    });

    it('one of two alone: the pick named is off the list, and the switch before it goes on', async () => {
      const { taskId } = await taskOn('claude');
      let go!: () => void;
      edges.gate = new Promise<void>((r) => { go = () => { edges.gate = undefined; r(); }; });
      const first = requestEngineSwitch({ taskId, engine: 'codex', message: 'The first words.', source: 'ui' });
      await vi.waitFor(() => expect(edges.starts).toHaveLength(1));
      await requestEngineSwitch({ taskId, engine: 'pi', message: 'The second words.', source: 'ui', detach: true } as never);
      const pick = (await getTask(taskId)).engine_picks![0];
      expect(await cancelPendingSwitch(taskId, { only: pick.id, toBox: PAGE })).toMatchObject({ cancelled: true, back: { messages: ['The second words.'] } });
      expect((await getTask(taskId)).engine_picks ?? []).toEqual([]);
      go();
      expect(await first).toMatchObject({ state: 'done', engine: 'codex' });
      // The next one asked runs in its place: the one called off never did.
      await requestEngineSwitch({ taskId, engine: 'opencode', source: 'ui' });
      expect(edges.starts.map((x) => x.engine)).toEqual(['codex', 'opencode']);
    });

    it('the switch alone: the pick behind it goes on, with what was held for the next session', async () => {
      const { taskId, sid, run } = await summing();
      await requestEngineSwitch({ taskId, engine: 'pi', message: 'The second words.', source: 'ui', detach: true } as never);
      await sendMessageToSession(sid, 'Said meanwhile.', { source: 'ui', taskId });
      const id = (await getTask(taskId)).engine_switch!.id;
      expect(await cancelPendingSwitch(taskId, { only: id, toBox: PAGE })).toMatchObject({ cancelled: true, back: { messages: ['The first words.'] } });
      expect(await run).toMatchObject({ code: 'switch_cancelled' });
      await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', to: { engine: 'pi' } }), { timeout: 10_000 });
      expect(edges.starts.map((x) => x.engine)).toEqual(['pi']);
      expect(String(edges.starts[0].message)).toContain('The second words.');
      const made = (await getTask(taskId)).engine_switch!.session_id!;
      await vi.waitFor(async () => expect((await queued(made)).map((m) => m.message)).toEqual(['Said meanwhile.']));
    });

    it('a switch says what it does from its first moment, and can be called off then', async () => {
      const { taskId, sid } = await taskOn('claude');
      const seen: string[] = [];
      bus.subscribe('test-steps', (e) => {
        const sw = (e.data as { task?: { id?: string; engine_switch?: { state: string; step?: string } } }).task;
        if (sw?.id === taskId && sw.engine_switch) seen.push(`${sw.engine_switch.state}:${sw.engine_switch.step ?? ''}`);
      }, { global: true });
      await requestEngineSwitch({ taskId, engine: 'codex', message: 'Go on.', source: 'ui', detach: true } as never);
      expect((await getTask(taskId)).engine_switch).toMatchObject({ step: 'reading' });
      expect(await cancelPendingSwitch(taskId)).toMatchObject({ cancelled: true });
      await vi.waitFor(() => expect(seen.at(-1)).toBe('failed:'));
      bus.unsubscribe('test-steps');
      expect(seen.filter((x) => x === 'switching:')).toEqual([]);
      expect(edges.starts).toHaveLength(0);
      expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    });
  });

  it('an engine that went missing while the switch waited is refused before any summary is written', async () => {
    const { taskId, sid } = await taskOn('claude', { host: 'devbox' });
    const asked: string[] = [];
    const { __setSummaryDepsForTesting } = await import('../../../src/core/sessions/handoff-summary.js');
    __setSummaryDepsForTesting({ ask: async (_o: unknown, q: string) => { asked.push(q); return 'x'.repeat(900); } } as never);
    edges.hostEngines.devbox = { pi: { installed: false, version: null, reason: 'pi is not installed' } };
    try {
      const state = { id: 'es-late', state: 'pending', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'pi' }, by: 'human', message: 'Go on.', typed: true, carry: 'summary' };
      await updateTaskRaw(taskId, { engine_switch: state } as never);
      await expect(runEngineSwitch(taskId, state as never)).rejects.toMatchObject({ code: 'engine_not_on_host' });
      expect(asked).toEqual([]);
      expect(edges.stops).toEqual([]);
      expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', message: 'Go on.' });
    } finally { __setSummaryDepsForTesting(null); edges.hostEngines = {}; }
  });

  it('a new pick takes along the words a failed one still shows as not sent', async () => {
    const { taskId, sid } = await taskOn('claude');
    const failed = { id: 'es-failed', state: 'failed', error: 'it would not start', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'codex' }, by: 'human', message: 'Keep these words.', typed: true };
    await updateTaskRaw(taskId, { engine_switch: failed } as never);
    await requestEngineSwitch({ taskId, engine: 'pi', message: 'And these.', source: 'ui' });
    expect(String(edges.starts[0].message)).toMatch(/Keep these words\.\n\nAnd these\./);
  });

  it('a pick of the engine the task is on, queued behind a switch, turns it back; once there, it reads as done', async () => {
    const { taskId, sid } = await taskOn('claude');
    let release!: () => void;
    edges.gate = new Promise<void>((r) => { release = r; });
    const first = requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1));
    const back = requestEngineSwitch({ taskId, engine: 'claude', source: 'ui' });
    edges.gate = undefined;
    release();
    await first;
    expect(await back).toMatchObject({ state: 'done', engine: 'claude', sessionId: sid, resumed: true });
    // Asked again while the task already runs there, after waiting on a pick: done, not a refusal.
    let release2!: () => void;
    edges.gate = new Promise<void>((r) => { release2 = r; });
    const toPi = requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    await vi.waitFor(() => expect(edges.starts.length).toBeGreaterThan(1));
    const piAgain = requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    edges.gate = undefined;
    release2();
    const onPi = await toPi;
    expect(await piAgain).toMatchObject({ state: 'done', engine: 'pi', sessionId: onPi.sessionId });
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', session_id: onPi.sessionId });
  });

  it('a person\'s second pick while a switch runs follows it: claude, then codex, then pi', async () => {
    const { taskId, sid } = await taskOn('claude');
    let release!: () => void;
    edges.gate = new Promise<void>((r) => { release = r; });
    const first = requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1));
    const second = requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    edges.gate = undefined;
    release();
    const a = await first;
    const b = await second;
    expect(a).toMatchObject({ state: 'done', engine: 'codex', fromSessionId: sid });
    expect(b).toMatchObject({ state: 'done', engine: 'pi', fromSessionId: a.sessionId });
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(b.sessionId);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', session_id: b.sessionId });
  });

  it('queued rows and open requests move to the new session', async () => {
    const { taskId, sid } = await taskOn('claude');
    await mutateStore((s) => {
      // A row parked on it (a delivery that failed): it waits for the session, not in it.
      s.queues[sid] = [{ id: 'qm-1', sessionId: sid, message: 'queued while idle', status: 'parked', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    const asked = await createSessionRequest({ fromSessionId: 'leader-sid', toSessionId: sid, text: 'Reply when done' });
    const owed = await createSessionRequest({ fromSessionId: sid, toSessionId: 'worker-sid', text: 'Check the build' });

    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Go on.', source: 'ui' });
    const store = await getStore();
    expect(store.queues[sid]).toBeUndefined();
    expect(store.queues[res.sessionId!]?.map((r) => r.message)).toEqual(['queued while idle']);
    expect((await getSessionRequest(asked.id))?.toSessionId).toBe(res.sessionId);
    expect((await getSessionRequest(owed.id))?.fromSessionId).toBe(res.sessionId);
  });

  it('a failed start puts everything back: the old session is the task\'s session again, with its rows', async () => {
    const { taskId, sid } = await taskOn('claude');
    await mutateStore((s) => {
      s.queues[sid] = [{ id: 'qm-2', sessionId: sid, message: 'keep me', status: 'parked', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    edges.failStart = true;
    await expect(requestEngineSwitch({ taskId, engine: 'codex', message: 'Go on.', source: 'ui' }))
      .rejects.toMatchObject({ code: 'start_failed', status: 502 });

    const old = await getSessionByClaudeId(sid);
    expect(old?.archived).toBeFalsy();
    expect(old?.archive_reason).toBeUndefined();
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    expect((await getStore()).queues[sid]?.map((r) => r.message)).toEqual(['keep me']);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed' });
    expect(String((await getTask(taskId)).engine_switch?.error)).toContain('engine would not start');
  });

  it('a start refused for want of the engine\'s sign-in says so, for every engine with one, and puts everything back', async () => {
    const { ENGINE_SIGN_INS } = await import('../../../src/providers/acp-engine-sign-in.js');
    const { EngineSignInRequiredError } = await import('../../../src/providers/delivery-failure.js');
    const { QuickStartError } = await import('../../../src/core/sessions/quick-start.js');
    const { notSignedInSentence, parseNotSignedIn } = await import('../../../src/core/agents/engine-sign-in-words.js');
    const engines = Object.keys(ENGINE_SIGN_INS);
    expect(engines.length).toBeGreaterThan(0);
    for (const engine of engines) {
      const { taskId, sid } = await taskOn('claude');
      const words = notSignedInSentence(engine as never, 'this Mac');
      // The way task-start hands it on: its own sentence around it, the refusal as the cause.
      edges.failStart = true;
      edges.failWith = Object.assign(new QuickStartError(`Task ${taskId} could not start: ${words}`, 502), {
        cause: new EngineSignInRequiredError(words, engine, '__local__', 'this Mac'),
      });
      await expect(requestEngineSwitch({ taskId, engine: engine as never, message: 'Go on.', source: 'ui' })).rejects.toMatchObject({
        status: 409, code: 'sign_in_required', message: words, detail: { signIn: { engine, host: '__local__', hostName: 'this Mac' } },
      });
      expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
      expect((await getSessionByClaudeId(sid))?.archived).toBeFalsy();
      const failed = (await getTask(taskId)).engine_switch;
      expect(failed?.state).toBe('failed');
      // The words the chat reads back to offer the sign-in, exactly.
      expect(parseNotSignedIn(failed?.error)).toMatchObject({ engine, hostName: 'this Mac' });
    }
  });

  // The panel's line is read by a person: a start's own sentence (the task's id, what to retry) is
  // written for the agent that asked, and a worker names its failure in Walnut's own terms.
  it('an engine that does not start says why in a person\'s words, never the sentence written for an agent', async () => {
    const { QuickStartError } = await import('../../../src/core/sessions/quick-start.js');
    const { taskId } = await taskOn('claude');
    const said = async (startKind: string | undefined, error: string) => {
      edges.failStart = true;
      edges.failWith = Object.assign(new QuickStartError(`Task ${taskId} could not start: ${error}. Fix the cause and retry task_start with the same id.`, 502), {
        cause: Object.assign(new Error(error), { startKind }),
      });
      const answer = await requestEngineSwitch({ taskId, engine: 'pi', message: 'Go on.', source: 'ui' }).catch((e: Error) => e.message);
      const recorded = String((await getTask(taskId)).engine_switch?.error);
      expect(answer).toBe(`The switch to Pi did not start: ${recorded}. The task stays on Claude.`);
      expect(recorded).not.toMatch(/task_start|acp|ACP|could not start: /);
      expect(recorded).not.toContain(taskId);
      return recorded;
    };
    expect(await said('provider_missing', 'acpStart failed: acp session setup failed: ACP provider executable is unavailable')).toMatch(/^Pi is not installed on this (Mac|computer), or Walnut cannot find it there$/);
    // Every kind whose own sentence names a part of Walnut has words here (acp-worker/worker.ts safeWorkerErrorMessage).
    for (const kind of ['provider_incompatible', 'auth_required', 'adapter_spawn_failed', 'protocol', 'internal']) await said(kind, `acpStart failed: acp initialize failed: ACP ${kind}`);
    // Any other cause keeps its own words, without the steps it passed through.
    expect(await said(undefined, 'acpStart failed: acp session setup failed: Usage limit reached')).toBe('Usage limit reached');
  });

  it('a pick made mid-turn waits for the turn to end, then runs by itself', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'After this turn.', displayText: 'After this turn.', source: 'ui', when: 'turn_end' });
    expect(res.state).toBe('pending');
    expect(edges.starts).toHaveLength(0);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'pending', from_session_id: sid, message: 'After this turn.' });

    await updateSessionRecord(sid, { process_status: 'idle' } as never);
    bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: sid, process_status: 'idle' }, ['test'], { source: 'ui' });
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1), { timeout: 10_000, interval: 100 });
    await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch?.state).toBe('done'), { timeout: 5_000, interval: 100 });
    expect(String(edges.starts[0].message).trimEnd().endsWith('After this turn.')).toBe(true);
    expect((await getTask(taskId)).engine_switch?.message).toBeUndefined();
  }, 20_000);

  it('a person\'s pick mid-turn stops the turn and switches at once, the old session retired before the stop', async () => {
    // Once the user has picked a model and left the model picker, the switch must start immediately.
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    // The turn's own message still reads `processing` (the real queue shape of a running turn).
    await mutateStore((st) => {
      st.queues[sid] = [{ id: 'qm-p', sessionId: sid, message: 'the running turn', status: 'processing', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    const interrupts: Array<{ sid: string; archived: boolean }> = [];
    bus.subscribe('test-interrupt', async (e) => {
      if (e.name !== EventNames.SESSION_INTERRUPT) return;
      const id = (e.data as { sessionId: string }).sessionId;
      interrupts.push({ sid: id, archived: !!(await getSessionByClaudeId(id))?.archived });
      // The CLI ends its turn on the interrupt.
      await updateSessionRecord(id, { process_status: 'idle' } as never);
      await mutateStore((st) => { delete st.queues[id]; }, false, true);
    }, { global: true });
    try {
      const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
      expect(res.state).toBe('done');
      expect(interrupts).toEqual([{ sid, archived: true }]);
      expect(edges.stops).toContain(sid);
      // No words of the user's: the new session starts with no turn, and the carried context (saying
      // the turn was cut) waits on its record for the next message.
      expect(edges.starts[0].message).toBe('');
      const ctx = (await getSessionByClaudeId(res.sessionId!))?.switchContext;
      expect(ctx?.switchId).toBe(res.switchId);
      expect(parseHinted(`${ctx!.text}\n\nx`).hints.map((h) => h.kind)).toEqual(['engine-switch']);
      expect(ctx!.text).toContain(TURN_CUT_NOTE);
      expect((await taskConversation(taskId))?.claudeSessionId).toBe(res.sessionId);
    } finally {
      bus.unsubscribe('test-interrupt');
    }
  }, 20_000);

  it('a switch with no message runs no turn: the next message carries the context, once', async () => {
    // 2026-11-05 review: a "ready" turn per switch cost a model call, a line in the chat and the task's place on the user's list.
    const { taskId, sid } = await taskOn('claude');
    const res = await requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    expect(res.state).toBe('done');
    expect(edges.starts[0].message).toBe('');
    // Never the task's description or a "Working on task" line, which would start its work again.
    expect(edges.starts[0].idle).toBe(true);
    const ctx = (await getSessionByClaudeId(res.sessionId!))?.switchContext;
    expect(ctx?.text).toContain('PELICAN');
    expect(ctx!.text).not.toContain(TURN_CUT_NOTE);
    // A message to the old session's id lands on the new one, behind the context; the display reads the words alone.
    await sendMessageToSession(sid, 'What was the magic word?', { source: 'ui', taskId });
    const row = (await getStore()).queues[res.sessionId!]?.[0];
    expect(row?.message).toContain(ctx!.text);
    const shown = parseHinted(row!.message);
    expect(shown.text).toBe('What was the magic word?');
    expect(shown.hints.map((h) => h.kind)).toContain('engine-switch');
    expect((await getSessionByClaudeId(res.sessionId!))?.switchContext).toBeUndefined();
    await sendMessageToSession(res.sessionId!, 'And again?', { source: 'ui', taskId });
    expect((await getStore()).queues[res.sessionId!]?.[1]?.message).not.toContain('PELICAN');
  });

  it('a round trip with no message resumes the first session without a turn; its next message carries the missed turns', async () => {
    const { taskId, sid } = await taskOn('claude');
    const first = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    edges.history[first.sessionId!] = [
      { role: 'user', text: 'Run the suite.', timestamp: '2026-10-20T11:00:00Z' },
      { role: 'assistant', text: 'Codex ran the suite: green.', timestamp: '2026-10-20T11:05:00Z' },
    ];
    const back = await requestEngineSwitch({ taskId, engine: 'claude', source: 'ui' });
    expect(back).toMatchObject({ state: 'done', sessionId: sid, resumed: true });
    expect((await getStore()).queues[sid] ?? []).toHaveLength(0);
    expect((await getSessionByClaudeId(sid))?.switchContext?.text).toContain('Codex ran the suite: green.');
    await sendMessageToSession(first.sessionId!, 'Did it pass?', { source: 'ui', taskId });
    const row = (await getStore()).queues[sid]?.[0];
    expect(parseHinted(row!.message).text).toBe('Did it pass?');
    expect(row!.message).toContain('Codex ran the suite: green.');
  });

  it('a switch with no message and a queued row: the row carries the context', async () => {
    const { taskId, sid } = await taskOn('claude');
    await mutateStore((st) => {
      st.queues[sid] = [{ id: 'qm-w', sessionId: sid, message: 'waiting words', status: 'pending', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    expect(res.state).toBe('done');
    const rows = (await getStore()).queues[res.sessionId!] ?? [];
    expect(rows).toHaveLength(1);
    expect(parseHinted(rows[0].message).text).toBe('waiting words');
    expect(rows[0].message).toContain('PELICAN');
    expect((await getSessionByClaudeId(res.sessionId!))?.switchContext).toBeUndefined();
  });

  it('a second switch with no message carries the context the first one left unread', async () => {
    // Review round 3: Claude -> Pi -> Codex with nothing typed. Pi ran no turn, so its own history
    // is empty; the context Claude's conversation left on Pi goes on to Codex.
    const { taskId } = await taskOn('claude');
    const pi = await requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    expect((await getSessionByClaudeId(pi.sessionId!))?.switchContext?.text).toContain('PELICAN');
    const codex = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    expect(codex.state).toBe('done');
    const ctx = (await getSessionByClaudeId(codex.sessionId!))?.switchContext?.text ?? '';
    expect(ctx).toContain('PELICAN');
    expect(parseHinted(`${ctx}\n\nhello`).text).toBe('hello');
    expect(edges.starts.every((p) => p.idle === true)).toBe(true);
  });

  it('deleting the queued message that carried the context puts the context back for the next send', async () => {
    const { taskId, sid } = await taskOn('claude');
    await mutateStore((st) => {
      st.queues[sid] = [{ id: 'qm-x', sessionId: sid, message: 'soon deleted', status: 'pending', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    const row = ((await getStore()).queues[res.sessionId!] ?? [])[0];
    expect(row.message).toContain('PELICAN');
    const { deleteMessage } = await import('../../../src/core/session-message-queue.js');
    expect(await deleteMessage(res.sessionId!, row.id)).toBe(true);
    expect((await getSessionByClaudeId(res.sessionId!))?.switchContext?.text).toContain('PELICAN');
  });

  it('deleting it with another message queued moves the context onto that one', async () => {
    const { taskId, sid } = await taskOn('claude');
    const at = new Date().toISOString();
    await mutateStore((st) => {
      st.queues[sid] = [
        { id: 'qm-a', sessionId: sid, message: 'first', status: 'pending', enqueuedAt: at },
        { id: 'qm-b', sessionId: sid, message: 'second', status: 'pending', enqueuedAt: at },
      ] as never;
    }, false, true);
    const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    const { deleteMessage } = await import('../../../src/core/session-message-queue.js');
    expect(await deleteMessage(res.sessionId!, 'qm-a')).toBe(true);
    const rows = (await getStore()).queues[res.sessionId!] ?? [];
    expect(rows.map((r) => parseHinted(r.message).text)).toEqual(['second']);
    expect(rows[0].message).toContain('PELICAN');
    expect((await getSessionByClaudeId(res.sessionId!))?.switchContext).toBeUndefined();
  });

  it('a moved slash command stays as typed: the context rides the next message, or the record', async () => {
    const { taskId, sid } = await taskOn('claude');
    const at = new Date().toISOString();
    await mutateStore((st) => {
      st.queues[sid] = [{ id: 'qm-c', sessionId: sid, message: '/compact', status: 'pending', enqueuedAt: at }] as never;
    }, false, true);
    const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    expect(((await getStore()).queues[res.sessionId!] ?? []).map((r) => r.message)).toEqual(['/compact']);
    expect((await getSessionByClaudeId(res.sessionId!))?.switchContext?.text).toContain('PELICAN');
  });

  it('a task with no session yet: a switch with no message starts the engine idle', async () => {
    const { task } = await addTask({ title: 'Fresh task', project: 'Marina', cwd: '/work/repo' } as never);
    const res = await requestEngineSwitch({ taskId: task.id, engine: 'pi', source: 'ui' });
    expect(res.state).toBe('done');
    expect(edges.starts[0]).toMatchObject({ engine: 'pi', idle: true, message: '' });
  });

  it('a turn that ignores the Stop: its process is stopped before the context is read', async () => {
    // The bound the switch waits for the stopped turn (10 s in use) is not what this proves: what
    // follows it is. A shorter one, stretched by the load, leaves the same steps (the stuck turn
    // never ends, the stopped process does or does not) and spares the file its 10 to 20 s.
    _setSwitchTurnStopMsForTesting(loadScaled(1_500));
    // Review round 3: the read ran while the old turn went on, so a step it finished then was missing.
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    expect(res.state).toBe('done');
    const reads = edges.reads.filter((r) => r.sid === sid);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((r) => r.stopped)).toBe(true);
    expect(String((await getSessionByClaudeId(res.sessionId!))?.switchContext?.text)).toContain('turn was stopped');
  }, 40_000);

  it('a turn its process cannot be stopped under: the switch fails and the task stays on its session', async () => {
    // The bound the switch waits for the stopped turn (10 s in use) is not what this proves: what
    // follows it is. A shorter one, stretched by the load, leaves the same steps (the stuck turn
    // never ends, the stopped process does or does not) and spares the file its 10 to 20 s.
    _setSwitchTurnStopMsForTesting(loadScaled(1_500));
    // Review round 4: a timed-out stop counted as stopped, and the read and the new start went ahead.
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    edges.stuck.add(sid);
    await expect(requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' })).rejects.toMatchObject({ code: 'turn_not_stopped' });
    expect(edges.starts).toHaveLength(0);
    expect(edges.reads.filter((r) => r.sid === sid)).toHaveLength(0);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    const old = await getSessionByClaudeId(sid);
    expect(old?.archived).toBeFalsy();
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed' });
  }, 40_000);

  // 2026-11-08: a daemon restart left a live CLI behind a record that said `stopped`; a move then
  // ran over its turn and sent it no stop, and the old CLI worked on beside the new session.
  it('a record that says stopped over a live CLI: the switch waits for its turn, then stops it through its owner', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'stopped' });
    owner.set(sid, { alive: true, hold: 'turn' });
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Go on.', source: 'ui', when: 'turn_end' });
    expect(res).toMatchObject({ state: 'pending', fromSessionId: sid });
    expect(edges.starts).toHaveLength(0);
    expect(edges.stops).toHaveLength(0);
    // The turn ends (the daemon's fold says idle): the switch runs, and the old CLI is stopped first.
    owner.set(sid, { alive: true, hold: 'idle' });
    const done = await runEngineSwitch(taskId, (await getTask(taskId)).engine_switch!);
    expect(done).toMatchObject({ state: 'done', fromSessionId: sid });
    expect(edges.stops).toEqual([sid]);
    expect(edges.starts).toHaveLength(1);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(done.sessionId);
  }, 40_000);

  it('a stop its owner does not confirm while the old CLI runs: no second session starts, the task stays', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'stopped' });
    owner.set(sid, { alive: true, hold: 'idle' });
    edges.stuck.add(sid);
    await expect(requestEngineSwitch({ taskId, engine: 'codex', message: 'Go on.', source: 'ui' }))
      .rejects.toMatchObject({ status: 409, code: 'old_session_live', message: expect.stringContaining('no second session was started') });
    expect(edges.starts).toHaveLength(0);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    expect((await getSessionByClaudeId(sid))?.archived).toBeFalsy();
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', error: expect.stringContaining('could not be stopped') });
  }, 40_000);

  it('a session resumed with a context it never read keeps it through the next round trip', async () => {
    // Review round 5: Claude -> Codex (work) -> Claude resumed with nothing typed -> Pi -> Claude:
    // the resume replaced Claude's unread context (Codex's work) with an empty delta.
    const { taskId, sid } = await taskOn('claude');
    const codex = (await requestEngineSwitch({ taskId, engine: 'codex', message: 'On Codex.', source: 'ui' })).sessionId!;
    edges.history[codex] = [
      { role: 'user', text: 'On Codex.', timestamp: '2026-10-20T11:00:00Z', hints: [{ kind: 'engine-switch', text: 'claude context' }] },
      { role: 'assistant', text: 'Codex found OSPREY in the logs.', timestamp: '2026-10-20T11:05:00Z' },
    ];
    const back = await requestEngineSwitch({ taskId, engine: 'claude', source: 'ui' });
    expect(back).toMatchObject({ sessionId: sid, resumed: true });
    expect((await getSessionByClaudeId(sid))?.switchContext?.text).toContain('OSPREY');
    const pi = await requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    expect((await getSessionByClaudeId(pi.sessionId!))?.switchContext?.text).toContain('OSPREY');
    const again = await requestEngineSwitch({ taskId, engine: 'claude', source: 'ui' });
    expect(again).toMatchObject({ sessionId: sid, resumed: true });
    expect((await getSessionByClaudeId(sid))?.switchContext?.text).toContain('OSPREY');
  });

  it('what the next message carries is budgeted as one: over the window, the transcript is named instead', async () => {
    // Review round 5: the history and an unread context each fit, together they did not.
    const { taskId, sid } = await taskOn('claude');
    const big = (word: string) => Array.from({ length: 9000 }, (_, i) => `${word} line ${i} of the long investigation notes.`).join('\n');
    edges.history[sid] = [...HISTORY, { role: 'assistant', text: big('ALPHA'), timestamp: '2026-10-20T10:02:00Z' }];
    const codex = (await requestEngineSwitch({ taskId, engine: 'codex', message: 'On Codex.', source: 'ui' })).sessionId!;
    edges.history[codex] = [
      { role: 'user', text: 'On Codex.', timestamp: '2026-10-20T11:00:00Z' },
      { role: 'assistant', text: big('BRAVO'), timestamp: '2026-10-20T11:05:00Z' },
    ];
    await requestEngineSwitch({ taskId, engine: 'claude', source: 'ui' });
    const pi = await requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    const ctx = (await getSessionByClaudeId(pi.sessionId!))?.switchContext?.text ?? '';
    expect(ctx).toContain('too long for this engine');
    expect(ctx).toMatch(/The full transcript, from the very start, is at \S+/);
    expect(ctx).not.toContain('BRAVO line 8000');
  });

  /** The CLI ends its turn on the Stop a switch sends. */
  const endTurnOnInterrupt = (name: string) => bus.subscribe(name, async (e) => {
    if (e.name !== EventNames.SESSION_INTERRUPT) return;
    const id = (e.data as { sessionId: string }).sessionId;
    await updateSessionRecord(id, { process_status: 'idle' } as never);
    await mutateStore((st) => { delete st.queues[id]; }, false, true);
  }, { global: true });

  it('a mid-turn switch whose context read fails puts the old session back as the task\'s, unlocked', async () => {
    // Review 2026-11-05: the old session is retired before its turn is stopped; a read failing after
    // that left the task on a session that read as replaced (rail locked, sends held, never asked).
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    endTurnOnInterrupt('test-interrupt-fail');
    edges.failHistory = true;
    try {
      await expect(requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' })).rejects.toBeTruthy();
      const old = await getSessionByClaudeId(sid);
      expect(old?.archived).toBeFalsy();
      expect(old?.archive_reason).toBeUndefined();
      expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
      expect(await activeSessionFor(sid)).toBe(sid);
      expect((await getTask(taskId)).engine_switch?.state).toBe('failed');
      expect(edges.starts).toHaveLength(0);
    } finally {
      bus.unsubscribe('test-interrupt-fail');
    }
  }, 20_000);

  it('a person\'s pick over a switch waiting for the turn takes that switch\'s message along', async () => {
    const { taskId } = await taskOn('claude', { status: 'running' });
    const waiting = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Run the parser tests next.', source: 'ui', when: 'turn_end' });
    expect(waiting.state).toBe('pending');
    endTurnOnInterrupt('test-interrupt-carry');
    try {
      const res = await requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
      expect(res).toMatchObject({ state: 'done', engine: 'pi' });
      expect(edges.starts).toHaveLength(1);
      expect(parseHinted(String(edges.starts[0].message)).text).toContain('Run the parser tests next.');
    } finally {
      bus.unsubscribe('test-interrupt-carry');
    }
  }, 20_000);

  it('a person\'s pick over an agent\'s waiting switch is the person\'s: no agent name, no agent message (2026-11-15)', async () => {
    const { task: lead } = await addTask({ title: 'Walnut VP', project: 'Marina', cwd: '/work/repo' } as never);
    await createSessionRecord('vp-sid', lead.id, 'Marina', '/work/repo');
    await linkSession(lead.id, 'vp-sid');
    const { taskId } = await taskOn('claude', { status: 'running' });
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Carry on as the VP said.', reason: 'to try Codex', source: 'api-agent', callerSid: 'vp-sid' });
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'pending', by: `task:${lead.id}`, by_name: 'Walnut VP', reason: 'to try Codex' });
    endTurnOnInterrupt('test-interrupt-person-over-agent');
    try {
      const res = await requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
      expect(res).toMatchObject({ state: 'done', engine: 'pi' });
      const sw = (await getTask(taskId)).engine_switch!;
      expect(sw.by).toBe('human');
      expect(sw.by_name).toBeUndefined();
      expect(String(edges.starts.at(-1)?.message ?? '')).not.toContain('Carry on as the VP said.');
    } finally {
      bus.unsubscribe('test-interrupt-person-over-agent');
    }
  }, 20_000);

  it('a task moving itself is not named as another task', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    await linkSession(taskId, sid);
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Carry on.', source: 'api-agent', callerSid: sid });
    const sw = (await getTask(taskId)).engine_switch!;
    expect(sw).toMatchObject({ state: 'pending', by: `task:${taskId}` });
    expect(sw.by_name).toBeUndefined();
  });

  it('an agent\'s switch message reaches the new session in that agent\'s peer note', async () => {
    const { task: lead } = await addTask({ title: 'Parser lead', project: 'Marina', cwd: '/work/repo' } as never);
    await createSessionRecord('lead-sid-1', lead.id, 'Marina', '/work/repo');
    await updateSessionRecord('lead-sid-1', { process_status: 'idle' } as never);
    await linkSession(lead.id, 'lead-sid-1');
    const { taskId } = await taskOn('claude');
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Carry on with the trailing commas.', source: 'ui', callerSid: 'lead-sid-1' });
    expect(res.state).toBe('done');
    const first = parseHinted(String(edges.starts[0].message));
    expect(first.hints.map((h) => h.kind)).toEqual(['engine-switch']);
    expect(first.text).toContain('Carry on with the trailing commas.');
    expect(first.text).toMatch(/^<walnut-message kind="peer-note"/);
    expect(first.text).toContain('lead-sid');
    expect(first.text).not.toContain('Walnut (engine switch)');
  });

  it('the user\'s sequence: send, Stop, model change, switch to Codex, then Pi, then messages reach Pi', async () => {
    // 2026-11-05 in the Mac app: the model change's echo line read as a turn (fold-local-command-echo.test.ts),
    // so the Codex switch went pending and the old Claude Code session looked like it carried on.
    const { taskId, sid } = await taskOn('claude');
    await updateSessionRecord(sid, { model: 'sonnet', cliModel: 'sonnet' } as never);
    const codex = await requestEngineSwitch({ taskId, engine: 'codex', model: 'gpt-5.5', source: 'ui' });
    expect(codex).toMatchObject({ state: 'done', engine: 'codex' });
    const pi = await requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    expect(pi).toMatchObject({ state: 'done', engine: 'pi', fromSessionId: codex.sessionId });
    // A message addressed to any earlier session of the task goes to Pi's.
    expect(await activeSessionFor(sid)).toBe(pi.sessionId);
    expect(await activeSessionFor(codex.sessionId!)).toBe(pi.sessionId);
    expect(edges.stops).toEqual(expect.arrayContaining([sid, codex.sessionId]));
    // Nothing restarted the old ones.
    expect(edges.starts.map((p) => p.engine)).toEqual(['codex', 'pi']);
  });

  it('the replaced session asking for its own switch waits for its turn (it cannot cut its own turn)', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Mine.', source: 'ui', callerSid: sid, when: 'now' });
    expect(res.state).toBe('pending');
    expect(edges.starts).toHaveLength(0);
  });

  it('a pending switch always ends: free runs, background runs after its grace, a turn past the limit fails', () => {
    const at = 1_000_000;
    expect(pendingVerdict({ hold: 'free', askedAt: at, now: at })).toBe('run');
    expect(pendingVerdict({ hold: 'turn', askedAt: at, now: at + SWITCH_PENDING_MAX_MS - 1 })).toBe('wait');
    expect(pendingVerdict({ hold: 'turn', askedAt: at, now: at + SWITCH_PENDING_MAX_MS })).toBe('expire');
    expect(pendingVerdict({ hold: 'queue', askedAt: at, now: at + SWITCH_PENDING_MAX_MS })).toBe('expire');
    expect(pendingVerdict({ hold: 'background', askedAt: at, backgroundSince: at, now: at + SWITCH_BACKGROUND_GRACE_MS - 1 })).toBe('wait');
    expect(pendingVerdict({ hold: 'background', askedAt: at, backgroundSince: at, now: at + SWITCH_BACKGROUND_GRACE_MS })).toBe('run-over-background');
    // Past the limit, background work never holds it either.
    expect(pendingVerdict({ hold: 'background', askedAt: at, backgroundSince: at + SWITCH_PENDING_MAX_MS, now: at + SWITCH_PENDING_MAX_MS })).toBe('run-over-background');
    // An unreadable ask time is no reason to wait forever.
    expect(pendingVerdict({ hold: 'turn', askedAt: Number.NaN, now: at })).toBe('expire');
  });

  it('a move held only by its finished turn\'s background command runs after the grace and tells the new session', async () => {
    // 2026-11-03: the turn that asked for the move had started a test run; the session read running for 1 h 50 min.
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    edges.outlives.add(sid);
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Carry on.', source: 'ui', when: 'turn_end' });
    expect(res.state).toBe('pending');
    await new Promise((r) => setTimeout(r, 300));
    expect(edges.starts).toHaveLength(0);
    // The grace has run out (the clock is the task's own `at`, so a restart keeps it).
    await updateTaskRaw(taskId, (cur) => ({ engine_switch: { ...cur.engine_switch!, at: new Date(Date.now() - SWITCH_PENDING_MAX_MS - 1).toISOString() } }), { source: 'ui' });
    watchPendingSwitch(taskId, sid);
    await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch?.state).toBe('done'), { timeout: 10_000, interval: 100 });
    expect(edges.stops).toContain(sid);
    expect(String(edges.starts[0].message)).toContain(BACKGROUND_CUT_NOTE);
    expect((await getTask(taskId)).engine_switch?.background_cut).toBe(true);
  }, 20_000);

  it('a switch whose turn never ends fails at the limit with its reason; the message stays and the session is told', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Keep me.', source: 'ui', when: 'turn_end' });
    await updateTaskRaw(taskId, (cur) => ({ engine_switch: { ...cur.engine_switch!, at: new Date(Date.now() - SWITCH_PENDING_MAX_MS - 1).toISOString() } }), { source: 'ui' });
    watchPendingSwitch(taskId, sid);
    await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch?.state).toBe('failed'), { timeout: 10_000, interval: 100 });
    const sw = (await getTask(taskId)).engine_switch!;
    expect(sw.error).toContain('still in a turn');
    expect(sw.message).toBe('Keep me.');
    expect(edges.starts).toHaveLength(0);
    expect(edges.stops).toHaveLength(0);
    // The notice asks nothing, so it rides the session's next message (sessions/wake-policy.ts).
    await vi.waitFor(async () => {
      const { pendingHeldNotices } = await import('../../../src/core/sessions/held-notices.js');
      const held = await pendingHeldNotices(sid);
      held?.release();
      expect(held?.text ?? '').toContain('switch-expired');
    }, { timeout: 5_000, interval: 100 });
  }, 20_000);

  it('a pending switch can be cancelled, and a cancelled one never runs when the turn ends', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Later.', source: 'ui', when: 'turn_end' });
    await expect(requestEngineSwitch({ taskId, engine: 'codex', message: 'Again.', source: 'ui', when: 'turn_end' })).rejects.toMatchObject({ code: 'switch_pending' });
    expect(await cancelPendingSwitch(taskId)).toEqual({ cancelled: true, words: expect.any(String) });
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', error: 'cancelled' });
    expect(await cancelPendingSwitch(taskId)).toEqual({ cancelled: false });
    await updateSessionRecord(sid, { process_status: 'idle' } as never);
    bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: sid, process_status: 'idle' }, ['test'], { source: 'ui' });
    await new Promise((r) => setTimeout(r, 4_000));
    expect(edges.starts).toHaveLength(0);
  }, 15_000);

  it('a failed switch keeps the message until the user sends it here or lets it go', async () => {
    const { taskId } = await taskOn('claude');
    edges.failStart = true;
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Keep this.', source: 'ui' }).catch(() => {});
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', message: 'Keep this.' });
    expect(await cancelPendingSwitch(taskId)).toEqual({ cancelled: true, words: expect.any(String) });
    expect((await getTask(taskId)).engine_switch?.message).toBeUndefined();
  });

  it('refuses the same engine, and an engine the task\'s host cannot run; a switch never moves the work', async () => {
    const local = await taskOn('claude');
    await expect(requestEngineSwitch({ taskId: local.taskId, engine: 'claude', message: 'x', source: 'ui' }))
      .rejects.toMatchObject({ code: 'same_engine', status: 400 });

    const { task } = await addTask({ title: 'Remote work', project: 'Marina', cwd: '/home/me/repo' } as never);
    await createSessionRecord('remote-sid', task.id, 'Marina', '/home/me/repo');
    await updateSessionRecord('remote-sid', { process_status: 'idle', host: 'devbox', messageCount: 2 } as never);
    edges.hostEngines = { devbox: { codex: { installed: false, version: null, kind: 'not_installed', reason: 'codex is not installed: install it with `get codex`' } } };
    // In a person's words; the technical line stays beside them, in a field of its own.
    await expect(requestEngineSwitch({ taskId: task.id, engine: 'codex', message: 'x', source: 'ui' }))
      .rejects.toMatchObject({
        code: 'engine_not_on_host', status: 409, message: 'Codex is not installed on devbox. Install it first, or pick another engine.',
        detail: { detail: 'codex is not installed: install it with `get codex`', hint: expect.stringContaining('task_move') },
      });
    await expect(requestEngineSwitch({ taskId: task.id, engine: 'custom', message: 'x', source: 'ui' }))
      .rejects.toMatchObject({ code: 'engine_not_on_host', status: 409 });
    expect(edges.starts).toHaveLength(0);

    // The host has it: the new session starts THERE, in the same directory.
    edges.hostEngines = { devbox: { codex: { installed: true, version: '1', reason: null } } };
    const res = await requestEngineSwitch({ taskId: task.id, engine: 'codex', message: 'Go on.', source: 'ui' });
    expect(res).toMatchObject({ state: 'done', host: 'devbox' });
    expect(edges.starts[0]).toMatchObject({ engine: 'codex', host: 'devbox', cwd: '/home/me/repo' });
    edges.hostEngines = {};
  });

  // No message may be dropped, even when the server restarts or crashes. The switch's held
  // rows wait in the queue file (session-queue-transit.ts), never only in the switch's memory.
  it('a restart between taking the old session\'s rows and putting them anywhere loses none', async () => {
    const { taskId, sid } = await taskOn('claude');
    await mutateStore((s) => {
      s.queues[sid] = [{ id: 'qm-cut', sessionId: sid, message: 'typed before the crash', status: 'pending', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    // The switch retired the old session and took its rows; then the server died.
    await updateSessionRecord(sid, { archived: true, archive_reason: 'engine_switched:codex' } as never);
    await takeQueuedRows(sid, 'es-cut');
    await updateTaskRaw(taskId, { engine_switch: { id: 'es-cut', state: 'switching', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'codex' } } } as never);
    expect((await readQueueFileFresh()).queues[sid]).toBeUndefined();
    resetTransitState();

    await resumeEngineSwitches();
    // The old session is the task's again, with its row (the switch, pending again, may then run
    // and carry it on): the row is in exactly one queue, and nothing waits on the way.
    await vi.waitFor(async () => {
      const disk = await readQueueFileFresh();
      expect(disk.transit).toBeUndefined();
      expect(Object.values(disk.queues).flat().map((r) => r.message)).toEqual(['typed before the crash']);
      expect((await getTask(taskId)).engine_switch?.state).not.toBe('switching');
    }, { timeout: 5_000 });
  });

  it('rows a finished switch left on the way go to the session that holds the task now', async () => {
    const { taskId, sid } = await taskOn('claude');
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Go on.', source: 'ui' });
    // A put the switch could not write (or a crash before it): its rows still wait under the switch's id.
    await mutateStore((s) => {
      s.queues[sid] = [{ id: 'qm-late', sessionId: sid, message: 'stranded on the old session', status: 'pending', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    await takeQueuedRows(sid, 'es-stranded');
    resetTransitState();
    await settleStrandedTransits({ switches: true });
    const disk = await readQueueFileFresh();
    expect(disk.transit).toBeUndefined();
    expect(disk.queues[sid]).toBeUndefined();
    expect(disk.queues[res.sessionId!]?.map((r) => r.message)).toEqual(['stranded on the old session']);
  });

  // 2026-11-24: Claude Code to Pi, Pi failed its first turn, and every switch after it started a
  // bare session (the failed Pi session read as "no conversation"), detached the Pi session the
  // panel showed, and the panel's engine picker stayed locked on it.
  it('a switched-to session whose first turn failed still holds the conversation: the way back resumes Claude Code', async () => {
    const { taskId, sid } = await taskOn('claude');
    const pi = (await requestEngineSwitch({ taskId, engine: 'pi', message: 'On Pi.', source: 'ui' })).sessionId!;
    edges.history[pi] = [{ role: 'user', text: 'On Pi.', timestamp: '2026-10-20T11:00:00Z', hints: [{ kind: 'engine-switch', text: 'carried: the magic word is PELICAN' }] }];
    await updateSessionRecord(pi, { process_status: 'error', status_reason: 'api_error', messageCount: 1, errorMessage: 'protocol: ACP provider protocol operation failed' } as never);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(pi);

    const back = await requestEngineSwitch({ taskId, engine: 'claude', message: 'continue', source: 'ui' });
    expect(back).toMatchObject({ state: 'done', fromSessionId: pi, sessionId: sid, resumed: true });
    expect(edges.starts).toHaveLength(1);
    expect(await getSessionByClaudeId(pi)).toMatchObject({ taskId, archive_reason: 'engine_switched:claude', supersededBy: sid });
  });

  // Messages sent to a session whose every turn failed are still owed an answer. A switch that ran
  // no turn would leave them unanswered, so the switch itself starts one.
  it('a switch with no message from a session whose last turn failed answers the user\'s words at once', async () => {
    const { taskId, sid } = await taskOn('claude');
    const pi = (await requestEngineSwitch({ taskId, engine: 'pi', message: 'On Pi.', source: 'ui' })).sessionId!;
    edges.history[pi] = [
      { role: 'user', text: 'On Pi.', timestamp: '2026-10-20T11:00:00Z', hints: [{ kind: 'engine-switch', text: 'carried: the magic word is PELICAN' }] },
      { role: 'system', systemVariant: 'error', text: 'protocol: ACP provider protocol operation failed', timestamp: '2026-10-20T11:00:01Z' },
      { role: 'user', text: 'water the beds', timestamp: '2026-10-20T11:01:00Z' },
      { role: 'system', systemVariant: 'error', text: 'protocol: ACP provider protocol operation failed', timestamp: '2026-10-20T11:01:01Z' },
    ];
    await updateSessionRecord(pi, { process_status: 'error', status_reason: 'api_error', messageCount: 2 } as never);
    const back = await requestEngineSwitch({ taskId, engine: 'claude', source: 'ui' });
    expect(back).toMatchObject({ state: 'done', sessionId: sid, resumed: true });
    const row = (await getStore()).queues[sid]?.at(-1)?.message ?? '';
    // Both of the failed turns' messages, oldest first, as the person's own: the chat shows them as theirs.
    expect(parseHinted(row).text.trim()).toBe('On Pi.\n\nwater the beds');
    expect(transcriptSentBy({ role: 'user', text: parseHinted(row).text })).toBe('person');
    // Why they come again stands in the block the chat folds away.
    expect(parseHinted(row).hints.map((h) => h.text).join('\n')).toContain('got no answer');
  });

  it('a person\'s pick over a turn the switch cuts answers the question that turn never answered', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    edges.history[sid] = [...HISTORY,
      { role: 'user', text: 'is the shed painted', msgId: 'line-shed', timestamp: '2026-10-20T12:00:00Z' },
      { role: 'assistant', text: '', timestamp: '2026-10-20T12:00:05Z', tools: [{ name: 'Bash', input: { command: 'git log -1' }, result: 'abc' }] },
    ];
    await mutateStore((st) => {
      st.queues[sid] = [{ id: 'qm-p', sessionId: sid, message: 'is the shed painted', status: 'processing', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    bus.subscribe('test-interrupt-owed', async (e) => {
      if (e.name !== EventNames.SESSION_INTERRUPT) return;
      const id = (e.data as { sessionId: string }).sessionId;
      await updateSessionRecord(id, { process_status: 'idle' } as never);
      await mutateStore((st) => { delete st.queues[id]; }, false, true);
    }, { global: true });
    try {
      // On record before the new session stands: its chat reads the old one's part as it opens, once.
      let open = () => {};
      const before = edges.starts.length;
      edges.gate = new Promise<void>((resolve) => { open = resolve; });
      const going = requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
      await vi.waitFor(() => expect(edges.starts.length).toBe(before + 1), { timeout: 10_000 });
      expect((await getSessionByClaudeId(sid))!.wentOn).toEqual(['line-shed']);
      open();
      const res = await going;
      expect(res.state).toBe('done');
      const start = edges.starts.at(-1)!;
      expect(parseHinted(String(start.message)).text.trim()).toBe('is the shed painted');
      expect(start.idle).toBeUndefined();
      // It is shown where it is answered, and the old session's part leaves it out (lib/went-on-rows.ts).
      expect((await getSessionByClaudeId(sid))!.wentOn).toEqual(['line-shed']);
    } finally {
      bus.unsubscribe('test-interrupt-owed');
    }
  }, 20_000);

  // The transcript of the cut turn keeps the message, which the next session answers: the chat showed it twice.
  it('a message the cut turn never answered goes on, and the old session names it, so its part neither shows nor counts it', async () => {
    const { withoutWentOnRows } = await import('../../../src/lib/went-on-rows.js');
    const { CANCELLED_UNRUN_REASON } = await import('../../../src/core/relay-fates.js');
    const { taskId, sid } = await taskOn('claude');
    const cut = [{ role: 'user', text: 'Name a lake, HERON.', msgId: 'line-9', timestamp: '2026-10-20T12:00:00Z' }, { role: 'user', text: '[Request interrupted by user]', timestamp: '2026-10-20T12:00:01Z' }];
    const answered = [{ role: 'user', text: 'Name a boat.', timestamp: '2026-10-20T10:00:00Z' }, { role: 'assistant', text: 'Alder.', timestamp: '2026-10-20T10:01:00Z' }];
    edges.history[sid] = [...answered, ...cut] as never;
    await mutateStore((st) => {
      st.queues[sid] = [{ id: 'qm-cut', sessionId: sid, message: 'Name a lake, HERON.', status: 'parked', parkedReason: CANCELLED_UNRUN_REASON, lineUuid: 'line-9', lineTries: 1, sentBy: 'person', enqueuedAt: new Date().toISOString() } as never,
        { id: 'qm-next', sessionId: sid, message: 'Never in a line, HERON.', status: 'pending', sentBy: 'person', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    expect(((await readQueueFileFresh()).queues[res.sessionId!] ?? []).filter((r) => r.message.includes('HERON')).map((r) => r.id)).toEqual(['qm-cut', 'qm-next']);
    const old = (await getSessionByClaudeId(sid))!;
    expect(old.wentOn).toEqual(['qm-cut', 'line-9']);
    expect(withoutWentOnRows(edges.history[sid] as never[], old.wentOn)).toEqual(answered);
    expect((await getSessionByClaudeId(res.sessionId!))!.engineSwitch!.fromTurns).toBe(1);
    // Picked back before the next session answered: the message runs in the old session again, and its chat must show it.
    const back = await requestEngineSwitch({ taskId, engine: 'claude', source: 'ui' });
    expect(back).toMatchObject({ sessionId: sid, resumed: true });
    expect(((await readQueueFileFresh()).queues[sid] ?? []).map((r) => r.id)).toContain('qm-cut');
    expect((await getSessionByClaudeId(sid))!.wentOn ?? []).not.toContain('qm-cut');
  }, 20_000);

  it('a switch that fails shows its own messages in the old session again, and no message an earlier switch took on', async () => {
    const { taskId, sid } = await taskOn('claude');
    await updateSessionRecord(sid, { wentOn: ['line-earlier'] } as never);
    await mutateStore((st) => {
      st.queues[sid] = [{ id: 'qm-cut', sessionId: sid, message: 'Name a lake, HERON.', status: 'pending', lineUuid: 'line-9', lineTries: 1, sentBy: 'person', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    edges.failBeforeRow = true;
    await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' }).catch(() => {});
    await vi.waitFor(async () => expect((await readQueueFileFresh()).queues[sid]?.map((r) => r.id)).toEqual(['qm-cut']));
    expect((await getSessionByClaudeId(sid))!.wentOn).toEqual(['line-earlier']);
  }, 20_000);

  // The second of two switches back to back stops the turn that was answering the first one's message:
  // the engine after it answers both, and the panel there shows both.
  it('a person\'s own message sent with a switch goes under the words the cut turn never answered; an agent\'s goes alone', async () => {
    const { taskId } = await taskOn('claude');
    const codex = (await requestEngineSwitch({ taskId, engine: 'codex', message: 'Name a kite colour.', source: 'ui' })).sessionId!;
    const cutTurn = async (sid: string, text: string) => {
      edges.history[sid] = [{ role: 'user', text: parseHinted(text).text, timestamp: '2026-10-20T12:00:00Z' },
        // Its answer had begun: half an answer is not one.
        { role: 'assistant', text: 'The kite was', timestamp: '2026-10-20T12:00:03Z' }];
      await updateSessionRecord(sid, { process_status: 'running' } as never);
      await mutateStore((st) => { st.queues[sid] = [{ id: `qm-${sid}`, sessionId: sid, message: text, status: 'processing', enqueuedAt: new Date().toISOString() } as never]; }, false, true);
    };
    bus.subscribe('test-interrupt-both', async (e) => {
      if (e.name !== EventNames.SESSION_INTERRUPT) return;
      const id = (e.data as { sessionId: string }).sessionId;
      await updateSessionRecord(id, { process_status: 'idle' } as never);
      await mutateStore((st) => { delete st.queues[id]; }, false, true);
    }, { global: true });
    try {
      await cutTurn(codex, String(edges.starts.at(-1)!.message));
      const pi = (await requestEngineSwitch({ taskId, engine: 'pi', message: 'And a rope length.', source: 'ui' })).sessionId!;
      const row = { role: 'user', text: parseHinted(String(edges.starts.at(-1)!.message)).text };
      expect(row.text).toMatch(/message before this one .*was still being answered at the switch .*"Name a kite colour\."\. It still waits for its answer: .*unless that message changes or drops it\./);
      // His own words alone are his; what Walnut quotes is a notice in front of them.
      expect(transcriptSentBy(row)).toBe('person');
      expect(personTextOf(row.text)).toBe('And a rope length.');
      // Cut again: neither is lost on the third engine.
      await cutTurn(pi, String(edges.starts.at(-1)!.message));
      const opencode = (await requestEngineSwitch({ taskId, engine: 'opencode', message: 'And a tail.', source: 'ui' })).sessionId!;
      const third = parseHinted(String(edges.starts.at(-1)!.message)).text;
      expect(third).toContain('Name a kite colour.\n\nAnd a rope length.');
      expect(personTextOf(third)).toBe('And a tail.');
      // An agent's message goes alone: the words cut may be the ones that asked it to switch.
      await cutTurn(opencode, 'Move yourself to Codex.');
      await requestEngineSwitch({ taskId, engine: 'codex', message: 'Going on.', source: 'agent', callerSid: 'agent-sid', when: 'now' });
      const agents = parseHinted(String((await getStore()).queues[codex]?.at(-1)?.message)).text;
      expect(agents).toContain('Going on.');
      expect(agents).not.toContain('still waits for its answer');
    } finally {
      bus.unsubscribe('test-interrupt-both');
    }
  }, 30_000);

  it('turns that each failed are owed together, oldest first; one the user stopped before them is not', async () => {
    const { owedWords, unansweredPersonWords } = await import('../../../src/core/sessions/engine-switch-context.js');
    const user = (text: string) => ({ role: 'user', text, timestamp: 'x' });
    const error = { role: 'system', systemVariant: 'error', text: 'failed', timestamp: 'y' };
    expect(await unansweredPersonWords([user('one'), error, user('two'), error] as never)).toBe('one\n\ntwo');
    expect(await unansweredPersonWords([user('one'), error, user('two')] as never, { turnCut: true })).toBe('one\n\ntwo');
    expect(await unansweredPersonWords([user('stopped'), user('two')] as never, { turnCut: true })).toBe('two');
    // Half an answer counts as none only beside the user's own next message, and only for the turn that was cut.
    const half = { role: 'assistant', text: 'It was', timestamp: 'z' };
    expect(await unansweredPersonWords([user('one'), half] as never, { turnCut: true })).toBeUndefined();
    expect(await owedWords([user('zero'), half, user('one'), half] as never, { turnCut: true, cutHalf: true })).toMatchObject({ words: 'one', half: true, rows: [{ text: 'one' }] });
    const notice = user('<walnut-message kind="notification" from="Walnut" note="n">\nthreads due\n</walnut-message>');
    expect(await owedWords([user('one'), half, notice, half] as never, { turnCut: true, cutHalf: true })).toBeUndefined();
  });

  it('words handed on at one switch are not asked again when that session is visited and left with nothing said', async () => {
    const { taskId, sid } = await taskOn('claude');
    edges.history[sid] = [...HISTORY,
      { role: 'user', text: 'water the beds', timestamp: '2026-10-20T12:00:00Z' },
      { role: 'system', systemVariant: 'error', text: 'the turn failed', timestamp: '2026-10-20T12:00:05Z' },
    ];
    const codex = (await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' })).sessionId!;
    expect(edges.starts.at(-1)?.message).toContain('water the beds');
    edges.history[codex] = [
      { role: 'user', text: 'water the beds', timestamp: '2026-10-20T12:01:00Z', hints: [{ kind: 'engine-switch', text: 'claude context' }] },
      { role: 'assistant', text: 'Watered.', timestamp: '2026-10-20T12:02:00Z' },
    ];
    expect((await requestEngineSwitch({ taskId, engine: 'claude', source: 'ui' })).sessionId).toBe(sid);
    await requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    expect(edges.starts.at(-1)).toMatchObject({ engine: 'pi', message: '', idle: true });
  });

  it('a turn the user stopped himself is not owed: a switch with no message after it runs no turn', async () => {
    const { taskId, sid } = await taskOn('claude');
    edges.history[sid] = [...HISTORY,
      { role: 'user', text: 'delete these branches', timestamp: '2026-10-20T12:00:00Z' },
      { role: 'assistant', text: '', timestamp: '2026-10-20T12:00:05Z', tools: [{ name: 'Bash', input: { command: 'git branch' }, result: 'a b' }] },
      { role: 'user', text: '[Request interrupted by user]', timestamp: '2026-10-20T12:00:06Z' },
    ];
    await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    expect(edges.starts.at(-1)?.message).toBe('');
    expect(edges.starts.at(-1)?.idle).toBe(true);
  });

  it('owed words whose own turn failed again on the next engine are owed on the switch after it', async () => {
    const { owedLine, unansweredPersonWords } = await import('../../../src/core/sessions/engine-switch-context.js');
    const line = await owedLine('water the "beds" <ok>', true);
    const failedAgain = [{ role: 'user', text: line, timestamp: 'a' }, { role: 'system', systemVariant: 'error', text: 'failed', timestamp: 'b' }];
    expect(await unansweredPersonWords(failedAgain as never)).toBe('water the "beds" <ok>');
    // Answered on that engine: nothing is owed any more.
    expect(await unansweredPersonWords([...failedAgain, { role: 'assistant', text: 'done', timestamp: 'c' }] as never)).toBeUndefined();
  });

  it('a switch with no message from a session that answered runs no turn; a notice is not the user\'s words', async () => {
    const { unansweredPersonWords } = await import('../../../src/core/sessions/engine-switch-context.js');
    expect(await unansweredPersonWords(HISTORY as never)).toBeUndefined();
    expect(await unansweredPersonWords([...HISTORY, { role: 'user', text: '<walnut-message kind="notification" from="Walnut" note="n">\nthreads due\n</walnut-message>', timestamp: 'x' }] as never)).toBeUndefined();
    expect(await unansweredPersonWords([{ role: 'user', text: 'continue', timestamp: 'x' }, { role: 'system', systemVariant: 'error', text: 'failed', timestamp: 'y' }] as never)).toBe('continue');
    // No failure and no cut (the turn simply ended without text): not owed.
    expect(await unansweredPersonWords([{ role: 'user', text: 'continue', timestamp: 'x' }] as never)).toBeUndefined();
    // A local slash command is not a question.
    expect(await unansweredPersonWords([{ role: 'user', text: '/context', timestamp: 'x' }, { role: 'system', systemVariant: 'error', text: 'failed', timestamp: 'y' }] as never)).toBeUndefined();
  });

  it('a failed switched-to session handed to a third engine carries the task\'s context there', async () => {
    const { taskId } = await taskOn('claude');
    const pi = (await requestEngineSwitch({ taskId, engine: 'pi', message: 'On Pi.', source: 'ui' })).sessionId!;
    // What Pi's journal holds after its first turn failed (read from the real session): the first
    // message with the context it carried, then the error line.
    edges.history[pi] = [
      { role: 'user', text: 'On Pi.', timestamp: '2026-10-20T11:00:00Z', hints: [{ kind: 'engine-switch', text: 'carried: the magic word is PELICAN' }] },
      { role: 'system', text: 'protocol: ACP provider protocol operation failed', timestamp: '2026-10-20T11:00:05Z' },
    ];
    await updateSessionRecord(pi, { process_status: 'error', status_reason: 'api_error', messageCount: 1 } as never);
    const res = await requestEngineSwitch({ taskId, engine: 'opencode', message: 'continue', source: 'ui' });
    expect(res).toMatchObject({ state: 'done', fromSessionId: pi });
    expect(String(edges.starts.at(-1)?.message)).toContain('the magic word is PELICAN');
    expect(await getSessionByClaudeId(pi)).toMatchObject({ taskId, archive_reason: 'engine_switched:opencode', supersededBy: res.sessionId });
  });

  it('a task an older Walnut left on a bare start (its failed switched-to session taken off it) still resumes Claude Code', async () => {
    const { taskId, sid } = await taskOn('claude');
    const pi = (await requestEngineSwitch({ taskId, engine: 'pi', message: 'On Pi.', source: 'ui' })).sessionId!;
    edges.history[pi] = [{ role: 'user', text: 'On Pi.', timestamp: '2026-10-20T11:00:00Z', hints: [{ kind: 'engine-switch', text: 'carried: the magic word is PELICAN' }] }];
    await updateSessionRecord(pi, { process_status: 'error', status_reason: 'api_error', messageCount: 1 } as never);
    // What the old rule did on the next switch (to OpenCode): Pi's row taken off the task, a bare start in its place.
    const { detachTaskSession } = await import('../../../src/core/sessions/task-session-claim.js');
    await detachTaskSession(taskId, pi, 'no conversation, replaced by a new start');
    await new Promise((r) => setTimeout(r, 5));
    // It ran in the task's own directory, not where the work was.
    await createSessionRecord('bare-opencode', taskId, 'Marina', '/state/tasks/t1');
    await updateSessionRecord('bare-opencode', { engine: 'opencode', process_status: 'idle', status_reason: 'turn_completed', messageCount: 1, acpCapabilities: { loadSession: true } } as never);
    await linkSession(taskId, 'bare-opencode').catch(() => {});
    edges.history['bare-opencode'] = [{ role: 'user', text: 'continue', timestamp: '2026-10-20T11:10:00Z' }];
    expect((await taskConversation(taskId))?.claudeSessionId).toBe('bare-opencode');

    const back = await requestEngineSwitch({ taskId, engine: 'claude', message: 'Back to Claude Code.', source: 'ui' });
    expect(back).toMatchObject({ state: 'done', fromSessionId: 'bare-opencode', sessionId: sid, resumed: true });
    const row = (await getStore()).queues[sid]?.at(-1)?.message ?? '';
    expect(row).toContain('On Pi.');
    expect(row).toContain('continue');
    expect(row).not.toContain('PELICAN'); // Claude Code already holds it
  });

  it('a task whose only session failed its start: the switch replaces it as a switch does, still the task\'s', async () => {
    const { taskId, sid } = await taskOn('pi');
    await updateSessionRecord(sid, { process_status: 'error', status_reason: 'api_error', messageCount: 1 } as never);
    expect(await taskConversation(taskId)).toBeUndefined();
    const res = await requestEngineSwitch({ taskId, engine: 'claude', message: 'continue', source: 'ui' });
    expect(res.state).toBe('done');
    // Kept on its task and marked replaced: a panel open on it follows the task to the new session.
    expect(await getSessionByClaudeId(sid)).toMatchObject({ taskId, archived: true, archive_reason: 'engine_switched:claude', supersededBy: res.sessionId });
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', from_session_id: sid, session_id: res.sessionId, to: { engine: 'claude' } });
    expect((await getTask(taskId)).legacy_session_ids ?? []).not.toContain(sid);
    // The new session runs where the replaced one was set to run, on its host.
    expect(edges.starts.at(-1)).toMatchObject({ cwd: '/work/repo', host: '__local__' });
  });

  it('a failed start of the replacing session: its failed row is the task\'s, the empty row points at it (one-session guard armed)', async () => {
    const { getDb } = await import('../../../src/core/session-db.js');
    const { ensureOneSessionPerTaskGuard } = await import('../../../src/core/sessions/one-session-per-task.js');
    const { taskId, sid } = await taskOn('pi');
    await updateSessionRecord(sid, { process_status: 'error', status_reason: 'api_error', messageCount: 1 } as never);
    expect(ensureOneSessionPerTaskGuard(getDb())).toBe(true);
    edges.failStart = true; // the start makes its row, then fails
    await expect(requestEngineSwitch({ taskId, engine: 'claude', message: 'continue', source: 'ui' })).rejects.toThrow();
    const made = `new-sid-${edges.nextSid}`;
    expect(await getSessionByClaudeId(sid)).toMatchObject({ taskId, archive_reason: 'engine_switched:claude', supersededBy: made });
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(made);
  });

  it('a switch with no message from a failed start runs the message that start never answered', async () => {
    const { taskId, sid } = await taskOn('pi');
    edges.history[sid] = [{ role: 'user', text: 'hello there', timestamp: '2026-10-20T11:00:00Z' }, { role: 'system', systemVariant: 'error', text: 'protocol: ACP provider protocol operation failed', timestamp: '2026-10-20T11:00:01Z' }];
    await updateSessionRecord(sid, { process_status: 'error', status_reason: 'api_error', messageCount: 1 } as never);
    await requestEngineSwitch({ taskId, engine: 'claude', source: 'ui' });
    const start = edges.starts.at(-1)!;
    expect(parseHinted(String(start.message)).text.trim()).toBe('hello there');
    expect(start.idle).toBeUndefined();
  });

  it('a failed start that made no row gives the empty row back to its task, unmarked', async () => {
    const { taskId, sid } = await taskOn('pi');
    await updateSessionRecord(sid, { process_status: 'error', status_reason: 'api_error', messageCount: 1 } as never);
    edges.failBeforeRow = true;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', message: 'continue', source: 'ui' })).rejects.toThrow();
    const row = await getSessionByClaudeId(sid);
    expect(row?.archive_reason).toBeUndefined();
    expect(row?.archived).toBeFalsy();
    expect(row?.taskId).toBe(taskId);
  });

  // 2026-11-25: a host's session whose row reached the leader after the switch's wait lost its
  // `engineSwitch` mark (the way back started a new session) and its context stash threw (the
  // switch was recorded failed). The marks wait for the row, on disk, across a restart too.
  it.each([
    ['while this server runs', false],
    ['after a restart', true],
  ])('a new session whose row comes after the wait still gets its switch marks (%s), and the way back resumes', async (_label, restart) => {
    const { taskId, sid } = await taskOn('claude');
    _setNewRowWaitForTesting(60);
    edges.rowLate = [];
    // No message: the carried context goes on the new row (the stash that threw before).
    const first = await requestEngineSwitch({ taskId, engine: 'codex', source: 'ui' });
    expect(first.state).toBe('done');
    const codex = first.sessionId!;
    expect(await getSessionByClaudeId(codex)).toBeFalsy();
    expect(await heldMarksOf(codex)).toMatchObject({ engineSwitch: { fromSessionId: sid }, switchContext: { switchId: expect.any(String) } });
    await expect(fsp.stat(`${WALNUT_HOME}/local/held-session-marks.json`)).resolves.toBeTruthy();

    if (restart) _resetHeldMarksForTesting(); // the memory is gone; the file is not
    const arrive = edges.rowLate.splice(0);
    edges.rowLate = null;
    for (const born of arrive) await born();
    if (restart) await armHeldMarks();
    await vi.waitFor(async () => {
      expect((await getSessionByClaudeId(codex))?.engineSwitch?.fromSessionId).toBe(sid);
    }, { timeout: 3_000, interval: 20 });
    expect((await getSessionByClaudeId(codex))?.switchContext?.text).toBeTruthy();
    expect(await heldMarksOf(codex)).toBeUndefined();
    await expect(fsp.stat(`${WALNUT_HOME}/local/held-session-marks.json`)).rejects.toThrow();

    edges.history[codex] = [
      { role: 'user', text: 'Run the suite.', timestamp: '2026-10-20T11:00:00Z' },
      { role: 'assistant', text: 'Codex ran the suite: green.', timestamp: '2026-10-20T11:05:00Z' },
    ];
    const back = await requestEngineSwitch({ taskId, engine: 'claude', message: 'Back.', source: 'ui' });
    expect(back).toMatchObject({ state: 'done', sessionId: sid, resumed: true });
    expect(edges.starts).toHaveLength(1);
  });

  it('a task with no conversation yet just starts on the engine', async () => {
    const { task } = await addTask({ title: 'Fresh', project: 'Marina' } as never);
    const res = await requestEngineSwitch({ taskId: task.id, engine: 'codex', message: 'Hello', source: 'ui' });
    expect(res.state).toBe('done');
    expect(edges.starts[0]).toMatchObject({ engine: 'codex', message: 'Hello' });
  });
});

describe('a switch a setting refuses (engines.codex: no provider reaches the host)', () => {
  const words = 'engines.codex: provider "local-proxy" is at http://127.0.0.1:8402/v1, so it reaches nothing on host "devbox". See "A provider per host" in docs/reference/codex-engine.md.';

  it('an agent\'s pick during a turn is refused at once, not parked until the turn ends; its message stays on the task', async () => {
    const { taskId, sid } = await taskOn('claude', { host: 'devbox' });
    edges.hostEngines.devbox = { codex: { installed: true, version: '1', reason: null } };
    const { CodexEngineConfigError } = await import('../../../src/providers/codex-engine-config.js');
    edges.codexRefusal = new CodexEngineConfigError(words.replace(/^engines\.codex: /, ''));
    await mutateStore((s) => {
      s.queues[sid] = [{ id: 'qm-busy', sessionId: sid, message: 'not delivered yet', status: 'pending', enqueuedAt: new Date().toISOString() } as never];
    }, false, true);
    const err = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Carry on in Codex.', source: 'ui', when: 'turn_end' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 422, code: 'engine_config' });
    expect((err as Error).message).toMatch(/^The switch to Codex did not start: engines\.codex: provider "local-proxy"/);
    const task = await getTask(taskId);
    expect(task.engine_switch).toMatchObject({ state: 'failed', message: expect.stringContaining('Carry on in Codex.') });
    expect(task.engine_switch?.error).toMatch(/^engines\.codex: provider "local-proxy".*codex-engine\.md$/);
    // Nothing changed: no start, the old session untouched, its queued row still its own.
    expect(edges.starts).toHaveLength(0);
    expect(edges.stops).toHaveLength(0);
    expect((await getSessionByClaudeId(sid))?.archived).toBeFalsy();
    expect((await getStore()).queues[sid]?.map((r) => r.id)).toEqual(['qm-busy']);
  });

  it('a pick run now is refused before the old session is retired or stopped', async () => {
    const { taskId, sid } = await taskOn('claude', { host: 'devbox' });
    edges.hostEngines.devbox = { codex: { installed: true, version: '1', reason: null } };
    const { CodexEngineConfigError } = await import('../../../src/providers/codex-engine-config.js');
    edges.codexRefusal = new CodexEngineConfigError(words.replace(/^engines\.codex: /, ''));
    await expect(requestEngineSwitch({ taskId, engine: 'codex', message: 'Now.', source: 'ui' })).rejects.toMatchObject({ status: 422, code: 'engine_config' });
    expect(edges.starts).toHaveLength(0);
    expect(edges.stops).toHaveLength(0);
    const old = await getSessionByClaudeId(sid);
    expect(old?.archived).toBeFalsy();
    expect(old?.archive_reason).toBeFalsy();
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
  });

  it('a start the setting refuses after the check (it changed meanwhile) answers 422 engine_config, and the task is back on its session', async () => {
    const { taskId, sid } = await taskOn('claude', { host: 'devbox' });
    edges.hostEngines.devbox = { codex: { installed: true, version: '1', reason: null } };
    const { CodexEngineConfigError } = await import('../../../src/providers/codex-engine-config.js');
    const { QuickStartError } = await import('../../../src/core/sessions/quick-start.js');
    const cause = new CodexEngineConfigError(words.replace(/^engines\.codex: /, ''));
    edges.failStart = true;
    edges.failWith = Object.assign(new QuickStartError(`Task ${taskId} could not start: ${cause.message}. A setting stops it; then retry task_start with the same id.`, 422, { code: 'engine_config' }), { cause });
    const err = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Now.', source: 'ui' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 422, code: 'engine_config' });
    expect((err as Error).message).not.toContain('task_start');
    expect((await getTask(taskId)).engine_switch?.error).toMatch(/^engines\.codex: provider "local-proxy"/);
    const old = await getSessionByClaudeId(sid);
    expect(old?.archived).toBeFalsy();
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
  });

  it('a pick queued behind another switch and refused by the setting keeps its message for "Send here"', async () => {
    // Review C8-37 S1: the queued pick's refusal was recorded twice, the second time with no message.
    const { taskId } = await taskOn('claude');
    let release!: () => void;
    edges.gate = new Promise<void>((r) => { release = r; });
    const first = requestEngineSwitch({ taskId, engine: 'pi', source: 'ui' });
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1), { timeout: 10_000 });
    const behind = requestEngineSwitch({ taskId, engine: 'codex', message: 'Then carry on in Codex.', source: 'ui', when: 'turn_end' }).catch((e: unknown) => e);
    const { CodexEngineConfigError } = await import('../../../src/providers/codex-engine-config.js');
    edges.codexRefusal = new CodexEngineConfigError(words.replace(/^engines\.codex: /, ''));
    edges.gate = undefined;
    release();
    await first;
    expect(await behind).toMatchObject({ status: 422, code: 'engine_config' });
    const sw = (await getTask(taskId)).engine_switch;
    expect(sw).toMatchObject({ state: 'failed', message: expect.stringContaining('Then carry on in Codex.') });
    // The setting's words alone: the panel's line says "The switch to Codex did not start:" itself.
    expect(sw?.error).toMatch(/^engines\.codex: provider "local-proxy"/);
    expect(edges.starts).toHaveLength(1);
  });
});

// Review 2026-12-20 (B3): the composer's switch answers before the new session is up (detach), so his
// words were filed with no session id and the new session never took them. The switch files them
// itself once it names the session that got them, on every path that delivers them.
describe('his words that start the new session are filed with its id', () => {
  it('a detached switch files them with the new session, once it starts', async () => {
    const { taskId } = await taskOn('claude');
    const res = await requestEngineSwitch({ taskId, engine: 'codex', message: 'Run the tests first.', displayText: 'Run the tests first.', source: 'ui', detach: true, fileWords: true });
    expect(res.state).toBe('switching');
    expect(res.sessionId).toBeUndefined();
    await vi.waitFor(() => expect(edges.filed).toHaveLength(1), { timeout: 10_000, interval: 20 });
    await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch?.state).toBe('done'), { timeout: 10_000, interval: 20 });
    const now = (await getTask(taskId)).engine_switch!.session_id!;
    expect(edges.filed).toEqual([{ taskId, words: 'Run the tests first.', sid: now }]);
  });

  it('a switch that waits for the old turn files them when it runs, with the session it started', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Then the docs.', displayText: 'Then the docs.', source: 'ui', fileWords: true, when: 'turn_end' });
    const pending = (await getTask(taskId)).engine_switch!;
    expect(pending.state).toBe('pending');
    expect(pending.file_words).toBe(true);
    expect(edges.filed, 'nothing filed while no session has them').toEqual([]);
    await updateSessionRecord(sid, { process_status: 'idle' } as never);
    const r = await runEngineSwitch(taskId, pending);
    expect(edges.filed).toEqual([{ taskId, words: 'Then the docs.', sid: r.sessionId }]);
  });

  it('a cancel that delivers them to the old session files them there; a switch not asked to files nothing', async () => {
    const { taskId, sid } = await taskOn('claude', { status: 'running' });
    await requestEngineSwitch({ taskId, engine: 'codex', message: 'Keep going.', displayText: 'Keep going.', source: 'ui', fileWords: true, when: 'turn_end' });
    await cancelPendingSwitch(taskId, { deliver: true });
    expect(edges.filed).toEqual([{ taskId, words: 'Keep going.', sid }]);
    edges.filed.length = 0;
    const other = await taskOn('gemini');
    await requestEngineSwitch({ taskId: other.taskId, engine: 'codex', message: 'An agent hand-off.', source: 'api-agent' });
    expect(edges.filed).toEqual([]);
  });
});
