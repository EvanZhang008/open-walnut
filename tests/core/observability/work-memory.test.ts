/**
 * A burst line names the kind of work that grew the process (work-memory.ts), and a copy round, a
 * host's frame or an interval pass cannot run outside the meter.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  BURST_WORK_ROWS, READ_EVERY_MS, WORK_ROW_MAX_CHARS, WORK_WINDOW_MS, meteredStep, meteredWork, openWork, recentWork, startWorkMeter,
} from '../../../src/core/observability/work-memory.js';
import { _resetMemoryLedgerForTesting, sampleMemory, watchMemoryBurst } from '../../../src/core/observability/memory-ledger.js';
import { meterRemoteWait, outsideRemoteWait, ownApiWait, ownPartOfRemoteCall } from '../../../src/core/remote-wait.js';
import { relayLabel } from '../../../src/providers/daemon-connection.js';
import { runPeriodic } from '../../../src/core/periodic-task.js';
import { log } from '../../../src/logging/index.js';

const MB = 1048576;
const SRC = path.resolve(__dirname, '../../../src');
let stop: (() => void) | null = null;
let ms = 0;
let bytes = 0;
let reads = 0;

/** A process whose clock, CPU and memory only move when a test says so. */
function start(): void {
  ms = 0; bytes = 1000 * MB; reads = 0;
  stop = startWorkMeter({ mono: () => ms, cpuUs: () => ms * 1000, bytes: () => { reads++; return bytes; } });
}
/** The code running now takes `t` ms of the loop and allocates `mb`. */
const burn = (mb: number, t = 10): void => { bytes += mb * MB; ms += t; };
const deferred = () => { let done!: () => void; const p = new Promise<void>((r) => { done = r; }); return { p, done }; };
const rowsBy = () => Object.fromEntries(recentWork().rows.map((r) => [r.label, [Math.round(r.ownMb), Math.round(r.mixedMb)]]));

afterEach(() => { stop?.(); stop = null; _resetMemoryLedgerForTesting(); vi.restoreAllMocks(); });

describe('the burst line', () => {
  it('names a made-up allocator among others, its own growth first', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    start();
    await watchMemoryBurst(1_000_000, 1000);
    const gate = deferred();
    const round = meteredWork('copies sessions', async () => { burn(5); await gate.p; });
    for (let i = 0; i < 3; i++) meteredWork('GET /api/quiet', () => burn(1));
    meteredWork('GET /api/made-up-allocator', () => burn(700, 900));
    burn(200, 50);
    gate.done(); await round;
    burn(40);
    await watchMemoryBurst(1_010_000, 1948);
    const line = warn.mock.calls.find((c) => c[0] === 'memory burst')![1] as { context: { work: { grownMb: number; unnamedMb: number; top: string[] } } };
    expect(line.context.work).toEqual({
      grownMb: 948, unnamedMb: 40,
      top: ['GET /api/made-up-allocator x1 +700MB 900ms', 'copies sessions x1 +5MB ~+200MB 990ms', 'GET /api/quiet x3 +3MB 30ms'],
    });
  });

  it('stays short: eight rows of a bounded length, whatever the labels', () => {
    start();
    for (let i = 0; i < 20; i++) meteredWork(`GET /api/${'long/'.repeat(60)}${i}`, () => burn(10 + i));
    const context = recentWork();
    expect(context.rows.length).toBe(20);
    const info = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    return watchMemoryBurst(1, 100).then(() => watchMemoryBurst(2, 5000)).then(() => {
      const { top, cut } = (info.mock.calls.find((c) => c[0] === 'memory burst')![1] as { context: { work: { top: string[]; cut?: string } } }).context.work;
      expect(top).toHaveLength(BURST_WORK_ROWS);
      expect(cut).toBe('12 more, +186MB');
      for (const row of top) expect(row.length).toBeLessThanOrEqual(WORK_ROW_MAX_CHARS);
    });
  });
});

describe('who takes growth', () => {
  it('a frame put together for another machine is the round\'s own, at once or once its link is up; a worker\'s growth is nobody\'s', async () => {
    start();
    const link = deferred(); const up = deferred(); const idle = deferred();
    const innocent = meteredWork('ws innocent', () => idle.p);
    const round = meteredWork('copies tasks', async () => {
      await meterRemoteWait('far-host', async () => { burn(40); await link.p; });
      await meterRemoteWait('far-host', async () => { await up.p; ownPartOfRemoteCall(() => burn(30)); });
    });
    link.done(); await new Promise((r) => setImmediate(r)); up.done(); await round;
    expect(rowsBy()['copies tasks']).toEqual([70, 0]);
    // A short frame runs while a worker thread fills 2 GB: 3 ms of the loop cannot have made it.
    bytes += 2000 * MB;
    meteredWork('host session_state', () => burn(0, 3));
    ms += 10; idle.done(); await innocent;
    const { rows, unnamedMb } = recentWork();
    expect(rows.find((r) => r.label === 'host session_state')?.ownMb ?? 0).toBeLessThanOrEqual(30);
    expect(unnamedMb).toBeGreaterThan(1850);
  });

  it('work waiting on another machine, or whose own step runs, takes none of what grows across its await', async () => {
    start();
    const link = deferred(); const child = deferred(); const other = deferred();
    const waiting = meteredWork('copies tasks', () => meterRemoteWait('far-host', () => link.p));
    const parent = meteredWork('copies round', () => meteredStep('copies boards', () => child.p));
    const busy = meteredWork('status pass', () => other.p);
    burn(100);
    expect(rowsBy()).toMatchObject({ 'copies tasks': [0, 0], 'copies round': [0, 0], 'copies boards': [0, 50], 'status pass': [0, 50] });
    link.done(); child.done(); other.done();
    await Promise.all([waiting, parent, busy]);
  });

  it('what grew before a request opened, or while a round\'s own step waits on a host, is not theirs', async () => {
    start();
    const link = deferred();
    const round = meteredWork('copies round', () => meteredStep('copies boards', () => meterRemoteWait('far-host', () => link.p)));
    burn(500);
    const request = openWork('GET /api/health');
    expect(rowsBy()).toEqual({ 'GET /api/health': [0, 0], 'copies round': [0, 0], 'copies boards': [0, 0] });
    expect(Math.round(recentWork().unnamedMb)).toBe(500);
    request.end(); link.done(); await round;
  });

  it('a stretch put off the CPU, or many short sleeps, take nothing from the work after them', async () => {
    let cpu = 0; let grown = 0;
    ms = 0;
    stop = startWorkMeter({ mono: () => ms, cpuUs: () => cpu, bytes: () => grown });
    meteredWork('preempted', () => { ms += 500; cpu += 20_000; });
    for (let i = 0; i < 50; i++) { ms += 0.9; openWork('tick').end(); }
    const gate = deferred();
    const round = meteredWork('copies round', () => gate.p);
    ms += 300; cpu += 50_000; grown += 200 * MB;
    // Not all of it: sleeps too short to ask the CPU clock about count as work until the next reading.
    expect(rowsBy()['copies round']![1]).toBeGreaterThan(100);
    gate.done(); await round;
  });

  it('work started beside other work, or a wait outside it, leaves that work its share', async () => {
    start();
    const link = deferred(); const rest = deferred();
    const round = meteredWork('copies round', async () => {
      void outsideRemoteWait(() => meterRemoteWait('far-host', () => link.p));
      void meteredWork('on task:updated x', () => rest.p);
      await rest.p;
    });
    burn(30);
    expect(rowsBy()).toMatchObject({ 'copies round': [0, 15], 'on task:updated x': [0, 15] });
    link.done(); rest.done(); await round;
  });

  it('an agent call that waits on this server\'s own route leaves the growth to that route', async () => {
    start();
    const route = deferred();
    const routeRuns = deferred();
    const call = meteredWork('agent call task_get', async () => {
      const text = await ownApiWait(async () => { burn(3); await route.p; return 'answer'; });
      burn(2);
      return text;
    });
    const served = meteredWork('GET /api/v1/tasks/:id', async () => { await routeRuns.p; });
    burn(400, 100);
    routeRuns.done(); await served;
    route.done();
    expect(await call).toBe('answer');
    const rows = rowsBy();
    expect(rows['GET /api/v1/tasks/:id']).toEqual([0, 400]);
    expect(rows['agent call task_get']![0]! + rows['agent call task_get']![1]!).toBe(5);
  });

  it('every op\'s call to this server is such a wait, and every relayed request takes its label from relayLabel', () => {
    const executor = fs.readFileSync(path.join(SRC, 'ops/executor.ts'), 'utf8');
    expect(executor.match(/\bfetch\(url\b/g)).toHaveLength(1);
    expect(executor).toMatch(/const send = \(\) => fetch\(url,/);
    expect(executor).toMatch(/await \(selfRoot \? ownApiWait\(send\) : send\(\)\)/);
    expect(fs.readFileSync(path.join(SRC, 'providers/daemon-connection.ts'), 'utf8')).toMatch(/meteredWork\(relayLabel\(event\), handle\)/);
  });

  it('names an agent\'s relayed call by its op, and nothing a host made up', () => {
    expect(relayLabel({ ev: 'gateway-request', payload: { name: 'task_get' } })).toBe('agent call task_get');
    for (const name of ['', 'Task Get', '../x', 'a'.repeat(61), 7, null]) expect(relayLabel({ ev: 'gateway-request', payload: { name } })).toBe('relay gateway-request');
    expect(relayLabel({ ev: 'gateway-request' })).toBe('relay gateway-request');
    expect(relayLabel({ ev: 'stt-request', payload: { name: 'task_get' } })).toBe('relay stt-request');
  });

  it('a throw ends the work and reaches its caller; a rejection too', async () => {
    start();
    expect(() => meteredWork('a', () => { burn(1); throw new Error('sync'); })).toThrow('sync');
    await expect(meteredWork('b', async () => { throw new Error('async'); })).rejects.toThrow('async');
    expect(recentWork().rows.map((r) => [r.label, r.runs, r.open])).toEqual([['a', 1, 0], ['b', 1, 0]]);
  });

  it('a rejection nobody takes is still reported, once', async () => {
    start();
    const heard: unknown[] = [];
    const others = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    const seen = deferred();
    process.on('unhandledRejection', (err) => { heard.push((err as Error).message); seen.done(); });
    try {
      void meteredWork('relay', async () => { throw new Error('nobody takes this'); });
      await seen.p;
      await new Promise((r) => setImmediate(r));
      expect(heard).toEqual(['nobody takes this']);
    } finally {
      process.removeAllListeners('unhandledRejection');
      for (const l of others) process.on('unhandledRejection', l);
    }
  });

  it('ended work keeps nothing its label was read from', () => {
    start();
    let read = 0;
    const work = openWork(() => { read++; return 'GET /api/x'; });
    work.run(() => burn(1));
    work.end();
    const before = read;
    work.run(() => burn(1));
    recentWork();
    expect(read).toBe(before);
    expect(Object.values(work).filter((v) => typeof v === 'function' || (v && typeof v === 'object'))).toEqual([]);
  });

  it('forgets what is older than its window, and a feed at rest is no open work', () => {
    start();
    meteredWork('old', () => burn(100));
    const feed = openWork('feed');
    feed.rest();
    ms += WORK_WINDOW_MS + 20_000;
    burn(10);
    const now = recentWork();
    expect(now.rows).toEqual([]);
    expect(now.unnamedMb).toBeGreaterThan(9);
    feed.end();
  });
});

describe('cost', () => {
  it('reads the memory at most once per READ_EVERY_MS, however much work starts and ends', () => {
    start();
    reads = 0;
    for (let i = 0; i < 1000; i++) meteredWork('host jsonl', () => { ms += 0.1; });
    expect(reads).toBeLessThanOrEqual(100 / READ_EVERY_MS);
    // A stretch too short for a reading of its own still gets its share of the next one.
    bytes += 10 * MB;
    expect(rowsBy()['host jsonl']![0]).toBe(10);
  });

  it('the ten-minute sample carries a total and starts over', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    start();
    meteredWork('GET /api/tasks', () => burn(50));
    sampleMemory(1e12);
    sampleMemory(1e12 + 1e9);
    const notes = info.mock.calls.filter((c) => c[0] === 'memory sample').map((c) => (c[1] as { work: string }).work);
    expect(notes).toEqual(['grown=50MB unnamed=0; GET /api/tasks=50+~0', 'grown=0MB unnamed=0']);
  });
});

describe('nothing of these kinds runs outside the meter', () => {
  const read = (rel: string): string => fs.readFileSync(path.join(SRC, rel), 'utf8');
  const files = fs.readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'));

  it('every module that runs copy rounds runs them as `copies ...` work', () => {
    // Every round reports how it went to round-outage.ts, or logs a line that ends in `: round`.
    const rounds = files.filter((f) => !f.endsWith('replication/round-outage.ts')
      && /noteRefusalEnded\(|noteRoundReached\(|noteRoundFailure\(|(?:replica|cop(?:y|ies)): round'/.test(read(f)));
    expect(rounds.length).toBeGreaterThan(5);
    const bare = rounds.filter((f) => !/meteredWork\((?:'|`)copies /.test(read(f)));
    // One POST of a body its caller built: the round is the caller's.
    expect(bare.map((f) => f.replaceAll('\\', '/'))).toEqual(['core/cloud-ingest.ts']);
    expect(read('providers/daemon-connection.ts')).toContain("meteredWork('copies host slice'");
  });

  it('every frame of a host is read and handled inside it', () => {
    const s = read('providers/daemon-connection.ts');
    // The two ways into handleFrame, and the three sockets' message handlers.
    expect(s.match(/this\.handleFrame\(/g)).toHaveLength(2);
    expect(s).toContain('meteredWork(`host ${this.inboundLabel(frame)}`, () => this.handleFrame(frame))');
    expect(s).toMatch(/private handleMessage\(raw: string\)[^\n]*\n[^\n]*\n\s+return meteredWork\(/);
    expect(s).toMatch(/private handleBulkMessage\(raw: string\): void \{\n[^\n]*\n\s+meteredWork\(/);
    expect(s).not.toMatch(/void this\.handle(?:Stt|Launch|Control|Message|Gateway)Request\(/);
  });

  it('a pass of runPeriodic is named by its pass', async () => {
    start();
    const ran = deferred();
    const handle = runPeriodic('made-up', 3_600_000, 1000, async () => { burn(25); ran.done(); });
    try { handle.kick(); await ran.p; } finally { handle.stop(); }
    expect(rowsBy()['pass made-up']![0]).toBe(25);
  });
});
