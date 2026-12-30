/**
 * The org's agents follow a new leader (src/core/org/agents-follow.ts): which nodes move, one at a time, how
 * a move that waits, fails or is cut by a restart is recorded, and that nothing runs without a committed
 * switch that names the old machine.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { followAgents, readFollow, readFollowState, followFile, type FollowDeps, type FollowNode } from '../../../src/core/org/agents-follow.js';
import type { Task } from '../../../src/core/types.js';

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-agents-follow-')); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

type Sw = NonNullable<Task['engine_switch']>;

function world() {
  const convs = new Map<string, { claudeSessionId: string; host?: string | null; engine?: string }>([
    ['vp-1', { claudeSessionId: 's-vp-1', host: 'mac', engine: 'claude' }],
    ['lead-2', { claudeSessionId: 's-lead-2', host: 'mac', engine: 'claude' }],
    ['lead-elsewhere', { claudeSessionId: 's-else', host: 'devbox', engine: 'claude' }],
    ['lead-here', { claudeSessionId: 's-here', host: null, engine: 'claude' }],
  ]);
  const switches = new Map<string, Sw>();
  const log: string[] = [];
  let active = 0;
  const w = {
    convs, switches, log,
    linked: true,
    busy: new Set<string>(),
    /** Per task: what its move does ('done', 'pending' then done, or an error code). */
    plan: new Map<string, Array<'done' | 'pending' | string>>(),
    deps: {} as Partial<FollowDeps>,
    release: new Map<string, () => void>(),
    /** Per task: what its done move's record says it carried (else 2 memory files, nothing missed). */
    records: new Map<string, Sw['records'] | null>(),
  };
  w.deps = {
    promoted: () => ({ switchId: 'sw-1', state: 'led', oldMachineHost: 'mac' }),
    committed: async () => true,
    leads: async () => ['vp-1', 'lead-2', 'lead-elsewhere', 'lead-here'].map((id) => ({ id, title: `Title ${id}`, org_role: 'lead' }) as Task),
    conversation: async (id) => convs.get(id),
    linked: () => w.linked,
    busy: async (id) => w.busy.has(id),
    sleep: async () => { await new Promise((r) => setImmediate(r)); },
    stopping: () => false,
    switchOf: async (id) => switches.get(id),
    move: async (taskId) => {
      active++;
      expect(active).toBe(1);
      log.push(`move ${taskId}`);
      const step = w.plan.get(taskId)?.shift() ?? 'done';
      const id = `es-${taskId}-${log.length}`;
      const finish = () => {
        convs.set(taskId, { claudeSessionId: `new-${taskId}`, host: null, engine: 'claude' });
        const records = w.records.has(taskId) ? w.records.get(taskId) : { memory: { dir: '/m', files: 2, placed: 2, same: 0, setAside: [], verified: true }, missed: [] };
        switches.set(taskId, { id, state: 'done', at: 'now', from_session_id: `s-${taskId}`, to: { engine: 'claude' }, session_id: `new-${taskId}`, ...(records ? { records } : {}) } as Sw);
      };
      try {
        if (step === 'done') { finish(); return { state: 'done', switchId: id, sessionId: `new-${taskId}` }; }
        if (step === 'pending' || step === 'hold' || step.startsWith('fail:') || step.startsWith('failstop:')) {
          switches.set(taskId, { id, state: 'pending', at: 'now', from_session_id: `s-${taskId}`, to: { engine: 'claude' } } as Sw);
          // 'hold': its turn runs until the test releases it; 'fail:<code>': the move fails at the turn's end;
          // 'failstop:<code>': it fails after it had stopped the old session (engine-switch.ts old_stopped).
          const code = step.slice(step.indexOf(':') + 1);
          if (step === 'hold') w.release.set(taskId, finish);
          else if (step === 'pending') setTimeout(finish, 5);
          else setTimeout(() => switches.set(taskId, { ...switches.get(taskId)!, state: 'failed', error: `Refused: ${code}.`, error_code: code, ...(step.startsWith('failstop:') ? { old_stopped: true } : {}) } as Sw), 5);
          return { state: 'pending', switchId: id };
        }
        // 'stop:<code>': refused by the move's own run after it had stopped the old session (EngineSwitchError.oldStopped).
        if (step.startsWith('stop:')) throw Object.assign(new Error(`refused: ${step.slice(5)}.`), { code: step.slice(5), oldStopped: true });
        // One refusal ends without its period, as engine-switch's own messages may: the reason still reads as two sentences.
        throw Object.assign(new Error(step === 'no_period' ? 'refused: no_period' : `refused: ${step}.`), { code: step });
      } finally { active--; }
    },
  };
  return w;
}

describe('followAgents', () => {
  it('moves only the leads whose conversation is on the old machine, one at a time, and records each', async () => {
    const w = world();
    const rec = await followAgents(home, w.deps);
    expect(w.log).toEqual(['move vp-1', 'move lead-2']);
    expect(rec?.doneAt).toBeTruthy();
    expect(rec?.nodes.map((n) => [n.taskId, n.state, n.toSession])).toEqual([['vp-1', 'moved', 'new-vp-1'], ['lead-2', 'moved', 'new-lead-2']]);
    expect(rec?.nodes[0].records).toEqual({ memory: 2, missed: [], stayed: [] });
    expect(rec?.nodes[0]).toMatchObject({ session: 'text', host: '__local__' });
    expect(readFollow(home)?.nodes).toHaveLength(2);
    // Settled: a later boot does nothing again.
    w.log.length = 0;
    await followAgents(home, w.deps);
    expect(w.log).toEqual([]);
  });

  it('a node in a turn: its move waits for the turn\'s end before the next node moves', async () => {
    const w = world();
    w.plan.set('vp-1', ['pending']);
    const rec = await followAgents(home, w.deps);
    expect(w.log).toEqual(['move vp-1', 'move lead-2']);
    expect(rec?.nodes[0].state).toBe('moved');
  });

  it('an idle node moves before one in a turn: the busy one waits for its turn, never holding the others', async () => {
    const w = world();
    w.busy.add('vp-1');
    w.plan.set('vp-1', ['pending']);
    const rec = await followAgents(home, w.deps);
    expect(w.log).toEqual(['move lead-2', 'move vp-1']);
    expect(rec?.nodes.every((n) => n.state === 'moved')).toBe(true);
  });

  it('waits for the old machine to connect before it moves anything', async () => {
    const w = world();
    w.linked = false;
    let looks = 0;
    w.deps.sleep = async () => { if (++looks === 3) w.linked = true; };
    const rec = await followAgents(home, w.deps);
    expect(looks).toBeGreaterThanOrEqual(3);
    expect(rec?.nodes.every((n) => n.state === 'moved')).toBe(true);
  });

  it('a switch never asks whether its old machine is gone: it waits for it (a Mac asleep comes back)', async () => {
    const w = world();
    w.linked = false;
    w.deps.gone = async () => { throw new Error('a switch must not ask'); };
    let looks = 0;
    w.deps.sleep = async () => { if (++looks === 2) w.linked = true; };
    const rec = await followAgents(home, w.deps);
    expect(rec?.nodes.every((n) => n.state === 'moved')).toBe(true);
  });

  it('after a takeover, the old machine once known gone: each node moves from Walnut\'s copy, and its why says what did not come', async () => {
    const w = world();
    w.linked = false;
    w.deps.promoted = () => ({ switchId: 'takeover-x', state: 'led', oldMachineHost: 'mac', takeover: true });
    const asked: string[] = [];
    let n = 0;
    // Gone only on the third look (its link must have been down a while first): until then the node waits, with why.
    w.deps.gone = async (host) => { asked.push(host); return ++n < 3 ? { gone: false, why: 'mac has been unreachable for only 30 s' } : { gone: true }; };
    const whys: Array<string | undefined> = [];
    w.deps.sleep = async () => { whys.push(readFollow(home)?.nodes[0]?.why); };
    const move = w.deps.move!;
    // No standby copy of the records for vp-1 (none came); lead-2's came from this machine's copy of them.
    w.records.set('vp-1', null);
    w.deps.move = async (taskId, engine) => {
      const r = await move(taskId, engine);
      w.switches.set(taskId, { ...w.switches.get(taskId)!, from_host_lost: { at: 'now', error: 'connect ECONNREFUSED' } } as Sw);
      return r;
    };
    const waits: Array<string | undefined> = [];
    w.deps.sleep = async () => { const n = readFollow(home)?.nodes[0]; whys.push(n?.why); waits.push(n?.wait); };
    const rec = await followAgents(home, w.deps);
    expect(asked.every((h) => h === 'mac')).toBe(true);
    expect(whys[0]).toBe('waiting for mac to connect, or to be known gone (mac has been unreachable for only 30 s)');
    expect(waits[0]).toBe('link');
    expect(rec?.takeover).toBe(true);
    expect(w.log).toEqual(['move vp-1', 'move lead-2']);
    expect(rec?.nodes.map((x) => x.state)).toEqual(['moved', 'moved']);
    expect(rec?.nodes[0].why).toBe('mac was lost, so it moved from Walnut\'s own copy of its conversation: Claude Code\'s own records (its memory, subagents and task list) did not come');
    expect(rec?.nodes[0]).toMatchObject({ recordsNotCarried: 'host_lost', session: 'text' });
    expect(rec?.nodes[0].records).toBeUndefined();
    expect(rec?.nodes[1].why).toBe('mac was lost, so it moved from this machine\'s standby copy of its conversation and of Claude Code\'s own records');
    expect(rec?.nodes[1].records).toEqual({ memory: 2, missed: [], stayed: [] });
    expect(rec?.nodes[1].recordsNotCarried).toBeUndefined();
  });

  it('a refusal leaves the node on the old machine with why; a failure that may pass is tried again, at most three times', async () => {
    const w = world();
    w.plan.set('vp-1', ['engine_not_on_host']);
    w.plan.set('lead-2', ['start_failed', 'start_failed', 'start_failed']);
    const rec = await followAgents(home, w.deps);
    const [vp, lead] = rec!.nodes;
    expect(vp.state).toBe('stayed');
    expect(vp.why).toContain('refused: engine_not_on_host.');
    expect(vp.why).toBe('refused: engine_not_on_host. It works on mac as before.');
    // Refused before its old session was touched; on the old machine, with the refusal's code.
    expect(vp).toMatchObject({ outcome: 'not_moved', errorCode: 'engine_not_on_host', host: 'mac' });
    expect(vp.oldStopped).toBeUndefined();
    expect(lead.state).toBe('stayed');
    expect(lead.tries).toBe(3);
    expect(lead).toMatchObject({ outcome: 'not_moved', errorCode: 'start_failed', host: 'mac' });
    expect(lead.wait).toBeUndefined();
    expect(w.log.filter((l) => l === 'move lead-2')).toHaveLength(3);
  });

  it('a refusal without its period still reads as two sentences', async () => {
    const w = world();
    w.plan.set('vp-1', ['no_period']);
    const rec = await followAgents(home, w.deps);
    expect(rec!.nodes[0].why).toBe('refused: no_period. It works on mac as before.');
  });

  it('a restart in the middle goes on from the record: a move under way is read from its own record, never asked twice', async () => {
    const w = world();
    fs.mkdirSync(path.dirname(followFile(home)), { recursive: true });
    fs.writeFileSync(followFile(home), JSON.stringify({
      switchId: 'sw-1', oldMachine: 'mac', startedAt: 'then',
      nodes: [
        { taskId: 'vp-1', title: 'VP', state: 'moving', at: 'then', fromSession: 's-vp-1', moveId: 'es-cut', tries: 1 },
        { taskId: 'lead-2', title: 'Lead', state: 'queued', at: 'then', fromSession: 's-lead-2', tries: 0 },
      ],
    }));
    // The boot's switch resume finished the cut move.
    w.switches.set('vp-1', { id: 'es-cut', state: 'done', at: 'now', from_session_id: 's-vp-1', to: { engine: 'claude' }, session_id: 'new-vp-1' } as Sw);
    w.convs.set('vp-1', { claudeSessionId: 'new-vp-1', host: null, engine: 'claude' });
    const rec = await followAgents(home, w.deps);
    expect(w.log).toEqual(['move lead-2']);
    expect(rec?.nodes[0]).toMatchObject({ state: 'moved', toSession: 'new-vp-1' });
  });

  it('nothing runs without a switch promoted here that names the old machine, nor when it will not commit here', async () => {
    const w = world();
    expect(await followAgents(home, { ...w.deps, promoted: () => ({ switchId: 'sw-1', state: 'promoting', oldMachineHost: 'mac' }) })).toBeNull();
    expect(await followAgents(home, { ...w.deps, promoted: () => ({ switchId: 'sw-1', state: 'led' }) })).toBeNull();
    // A rollback (this process will not lead above the switch), and a stop while it waits for the commit.
    expect(await followAgents(home, { ...w.deps, committed: async () => false })).toBeNull();
    expect(await followAgents(home, { ...w.deps, committed: async () => 'wait', stopping: () => true })).toBeNull();
    expect(w.log).toEqual([]);
    expect(fs.existsSync(followFile(home))).toBe(false);
  });

  it('a boot before the commit is known waits for it, then moves the nodes (the server runs from \'promoted\' on)', async () => {
    const w = world();
    let state = 'promoted';
    let looks = 0;
    const rec = await followAgents(home, {
      ...w.deps,
      promoted: () => ({ switchId: 'sw-1', state, oldMachineHost: 'mac' }),
      committed: async () => { if (++looks < 4) return 'wait'; state = 'led'; return true; },
    });
    expect(looks).toBe(4);
    expect(rec?.nodes.map((n) => n.state)).toEqual(['moved', 'moved']);
  });

  it('a move that waits for a long turn holds no other node up: one idle later moves meanwhile', async () => {
    const w = world();
    w.plan.set('vp-1', ['hold']);
    let looks = 0;
    // lead-2 is in a turn at first, then idle; vp-1's turn runs on until lead-2 moved.
    w.busy.add('lead-2');
    w.deps.sleep = async () => { if (++looks === 3) w.busy.delete('lead-2'); if (w.log.includes('move lead-2')) w.release.get('vp-1')?.(); await new Promise((r) => setImmediate(r)); };
    const rec = await followAgents(home, w.deps);
    expect(w.log).toEqual(['move vp-1', 'move lead-2']);
    expect(rec?.nodes.every((n) => n.state === 'moved')).toBe(true);
  });

  it('a move that fails at its turn\'s end is tried again only when its refusal may pass', async () => {
    const w = world();
    w.plan.set('vp-1', ['fail:transcript_not_written']);
    w.plan.set('lead-2', ['fail:start_failed', 'done']);
    const rec = await followAgents(home, w.deps);
    const [vp, lead] = rec!.nodes;
    expect(vp).toMatchObject({ state: 'stayed', tries: 1 });
    expect(vp.why).toContain('transcript_not_written');
    expect(lead).toMatchObject({ state: 'moved', tries: 2 });
  });

  it('a conversation that cannot be read is read again, never taken for none; one that stays unreadable is listed as not moved, with why', async () => {
    const w = world();
    const first = w.deps.conversation!;
    let fails = 0;
    // vp-1's read fails twice, then answers; lead-2's never answers.
    w.deps.conversation = async (id) => {
      if (id === 'vp-1' && fails++ < 2) throw new Error('the session store is busy');
      if (id === 'lead-2') throw new Error('the session store is gone');
      return first(id);
    };
    const rec = await followAgents(home, w.deps);
    expect(w.log).toEqual(['move vp-1']);
    const [vp, lead] = rec!.nodes;
    expect(vp).toMatchObject({ taskId: 'vp-1', state: 'moved' });
    expect(lead).toMatchObject({ taskId: 'lead-2', state: 'stayed', tries: 0, reads: 3, outcome: 'not_known' });
    expect(lead.host).toBeUndefined();
    expect(lead.why).toContain('could not be read (the session store is gone; 3 rounds of looks)');
    expect(lead.why).not.toContain('no conversation');
  });

  it('a store that answers again a round later: the node chosen unreadable moves, from the session it has then', async () => {
    const w = world();
    const first = w.deps.conversation!;
    let fails = 0;
    // lead-2 fails the whole first round (the choice) and the first round of its own look, then answers.
    w.deps.conversation = async (id) => {
      if (id === 'lead-2' && fails++ < 6) throw new Error('the session store is busy');
      return first(id);
    };
    const rec = await followAgents(home, w.deps);
    expect(w.log).toEqual(['move vp-1', 'move lead-2']);
    expect(rec!.nodes.find((n) => n.taskId === 'lead-2')).toMatchObject({ state: 'moved', fromSession: 's-lead-2', toSession: 'new-lead-2', reads: 1 });
  });

  it('a stop while the nodes are chosen writes nothing, so the next boot chooses them', async () => {
    const w = world();
    let stop = false;
    const first = w.deps.conversation!;
    w.deps.conversation = async (id) => { if (id === 'lead-2') { stop = true; throw new Error('the server stops'); } return first(id); };
    w.deps.stopping = () => stop;
    expect(await followAgents(home, w.deps)).toBeNull();
    expect(readFollow(home)).toBeNull();
    // The next boot: the store answers, and both nodes move.
    stop = false;
    w.deps.conversation = first;
    const rec = await followAgents(home, w.deps);
    expect(rec!.nodes.map((n) => [n.taskId, n.state])).toEqual([['vp-1', 'moved'], ['lead-2', 'moved']]);
  });

  it('a reader tells no record yet from a record that could not be read', async () => {
    expect(await readFollowState(home)).toEqual({ follow: null });
    fs.mkdirSync(path.dirname(followFile(home)), { recursive: true });
    fs.writeFileSync(followFile(home), '{"switchId": "sw-1", "nod');
    const broken = await readFollowState(home);
    expect(broken.follow).toBeNull();
    expect(broken.error).toContain('could not be parsed');
    const w = world();
    await followAgents(home, w.deps);
    expect((await readFollowState(home)).follow?.switchId).toBe('sw-1');
  });

  it('a node moved by hand meanwhile is recorded as moved; one moved elsewhere stays where it is', async () => {
    const w = world();
    w.deps.leads = async () => [{ id: 'vp-1', title: 'VP', org_role: 'lead' } as Task];
    const first = w.deps.conversation!;
    let n = 0;
    w.deps.conversation = async (id) => (++n === 1 ? first(id) : { claudeSessionId: 'by-hand', host: null, engine: 'claude' });
    const rec = await followAgents(home, w.deps);
    expect(rec?.nodes[0]).toMatchObject({ state: 'moved', toSession: 'by-hand' });
    expect(w.log).toEqual([]);
  });
  it('a moved node says how its conversation came and what of Claude Code\'s records came, piece by piece', async () => {
    const w = world();
    // vp-1: the second tier (the new session continues the old one), 2 memory files placed and 1 already there.
    w.records.set('vp-1', { memory: { dir: '/m', files: 3, placed: 2, same: 1, setAside: [], verified: true }, resumed: { path: '/p' }, missed: [] });
    // lead-2: as text; two pieces stayed on the old machine, one sentence naming them.
    w.records.set('lead-2', {
      missed: ['The folder\'s scheduled tasks did not come.', 'Picture /a/shelf-labels.png did not come.'],
      missedPieces: [{ kind: 'scheduled' }, { kind: 'picture', name: 'shelf-labels.png' }],
    });
    const rec = await followAgents(home, w.deps);
    const [vp, lead] = rec!.nodes;
    expect(vp).toMatchObject({ state: 'moved', session: 'continued', host: '__local__', records: { memory: 3, missed: [], stayed: [] } });
    expect(lead).toMatchObject({ state: 'moved', session: 'text', records: { memory: 0, stayed: [{ kind: 'scheduled' }, { kind: 'picture', name: 'shelf-labels.png' }] } });
    expect(lead.records?.missed).toHaveLength(2);
    expect(lead.recordsNotCarried).toBeUndefined();
  });

  it('an engine record from before its pieces were kept leaves them unknown, never as nothing that stayed', async () => {
    const w = world();
    w.records.set('vp-1', { memory: { dir: '/m', files: 1, placed: 1, same: 0, setAside: [], verified: true }, missed: ['Plan /x/plan.md did not come.'] });
    const rec = await followAgents(home, w.deps);
    expect(rec!.nodes[0].records).toEqual({ memory: 1, missed: ['Plan /x/plan.md did not come.'] });
  });

  it('a node that was not moved says whether its old session had been stopped first, by the try that failed', async () => {
    const w = world();
    // vp-1: the move's own run stopped the old session, then failed past a retry (the thrown refusal says so).
    w.plan.set('vp-1', ['stop:transcript_not_written']);
    // lead-2: the move waited for its turn, then failed after it stopped the old session (its record says so).
    w.plan.set('lead-2', ['failstop:target_task_dir']);
    const rec = await followAgents(home, w.deps);
    const [vp, lead] = rec!.nodes;
    expect(vp).toMatchObject({ state: 'stayed', outcome: 'not_moved', errorCode: 'transcript_not_written', oldStopped: true, host: 'mac', tries: 1 });
    expect(lead).toMatchObject({ state: 'stayed', outcome: 'not_moved', errorCode: 'target_task_dir', oldStopped: true, host: 'mac', tries: 1 });
  });

  it('a failure that may pass waits a minute for its next try, saying so; the record of a later try that moved drops it', async () => {
    const w = world();
    w.plan.set('vp-1', ['server_restarting', 'done']);
    const seen: Array<Partial<FollowNode> | undefined> = [];
    w.deps.sleep = async () => { const n = readFollow(home)?.nodes[0]; seen.push(n && { state: n.state, wait: n.wait, errorCode: n.errorCode, tries: n.tries }); };
    const rec = await followAgents(home, w.deps);
    expect(seen[0]).toEqual({ state: 'moving', wait: 'retry', errorCode: 'server_restarting', tries: 1 });
    const vp = rec!.nodes[0];
    expect(vp).toMatchObject({ state: 'moved', tries: 2 });
    expect(vp.wait).toBeUndefined();
    expect(vp.errorCode).toBeUndefined();
  });

  it('a node whose move waits for its turn says so while it waits', async () => {
    const w = world();
    w.plan.set('vp-1', ['hold']);
    let looked: FollowNode | undefined;
    w.deps.sleep = async () => {
      looked ??= readFollow(home)?.nodes.find((n) => n.taskId === 'vp-1');
      w.release.get('vp-1')?.();
      await new Promise((r) => setImmediate(r));
    };
    await followAgents(home, w.deps);
    expect(looked).toMatchObject({ state: 'waiting', wait: 'turn', tries: 1 });
  });

  it('nothing to move: no conversation any more, or it runs on another machine now (named)', async () => {
    const w = world();
    const first = w.deps.conversation!;
    const looks = new Map<string, number>();
    // Chosen on the old machine; by its turn vp-1 has no conversation and lead-2's runs on devbox.
    w.deps.conversation = async (id) => {
      const n = (looks.get(id) ?? 0) + 1;
      looks.set(id, n);
      if (n === 1) return first(id);
      return id === 'vp-1' ? undefined : { claudeSessionId: 's-lead-2', host: 'devbox', engine: 'claude' };
    };
    const rec = await followAgents(home, w.deps);
    const [vp, lead] = rec!.nodes;
    expect(vp).toMatchObject({ state: 'stayed', outcome: 'no_move', tries: 0 });
    expect(vp.host).toBeUndefined();
    expect(lead).toMatchObject({ state: 'stayed', outcome: 'no_move', host: 'devbox', tries: 0 });
    expect(w.log).toEqual([]);
  });

  it('a conversation that could not be read is waited for as a read, round by round', async () => {
    const w = world();
    const first = w.deps.conversation!;
    let fails = 0;
    w.deps.conversation = async (id) => {
      if (id === 'lead-2' && fails++ < 6) throw new Error('the session store is busy');
      return first(id);
    };
    const waits: Array<[string | undefined, number | undefined]> = [];
    w.deps.sleep = async () => { const n = readFollow(home)?.nodes.find((x) => x.taskId === 'lead-2'); waits.push([n?.wait, n?.reads]); };
    await followAgents(home, w.deps);
    // Chosen while unreadable, then its own first round failed: a read it waits for, one round counted.
    expect(waits).toContainEqual(['read', 1]);
  });

  it('an older record (before outcomes, waits and records were kept) goes on, and its nodes settle with them', async () => {
    const w = world();
    fs.mkdirSync(path.dirname(followFile(home)), { recursive: true });
    fs.writeFileSync(followFile(home), JSON.stringify({
      switchId: 'sw-1', oldMachine: 'mac', startedAt: 'then',
      nodes: [
        { taskId: 'vp-1', title: 'VP', state: 'stayed', at: 'then', fromSession: 's-vp-1', tries: 1, why: 'refused: model_not_offered. It works on mac as before.' },
        { taskId: 'lead-2', title: 'Lead', state: 'queued', at: 'then', fromSession: 's-lead-2', tries: 0 },
      ],
    }));
    const rec = await followAgents(home, w.deps);
    expect(w.log).toEqual(['move lead-2']);
    // What the older record did not say stays unsaid (the card reads it as not known).
    expect(rec!.nodes[0]).toEqual({ taskId: 'vp-1', title: 'VP', state: 'stayed', at: 'then', fromSession: 's-vp-1', tries: 1, why: 'refused: model_not_offered. It works on mac as before.' });
    expect(rec!.nodes[1]).toMatchObject({ state: 'moved', session: 'text', records: { memory: 2, stayed: [] } });
    expect((await readFollowState(home)).follow?.nodes[0].outcome).toBeUndefined();
  });
});
