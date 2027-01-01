/**
 * task_move end to end over the real task, session, queue and request stores, with two
 * hosts whose daemons are the real move cores (transfer-pack-core.ts, transfer-core.ts)
 * over two folders of this machine, and real git. Only starting and stopping a CLI is
 * stubbed. The case covered: a session in a SHARED checkout full of other
 * agents' uncommitted files, whose task's real work is a clone in its task directory.
 *
 * Pinned: the task keeps its id, its conversation, its open request and its queued
 * message; exactly its own work arrives on the other host (the clone's commits, edit and
 * untracked file, the task directory's plan), none of the shared checkout's other files;
 * the old host is untouched; a failed start puts the task back where it was.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { endKeptWork } from '../../helpers/end-kept-work.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createMockConstants } from '../../helpers/mock-constants.js';
import { gitChildEnv } from '../../../src/lib/git-env.js';
import { loadScaled } from '../../helpers/load-timeout-scale.js';

// The words a Mac server writes ("this Mac"), on any machine the test runs on (src/core/own-machine.ts);
// the last describe reads a server that is not a Mac.
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin'; });

const W = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const osx = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const px = require('node:path') as typeof import('node:path');
  const root = fsx.realpathSync(fsx.mkdtempSync(px.join(osx.tmpdir(), 'walnut-task-move-e2e-')));
  return {
    root,
    homes: { __local__: px.join(root, 'mac-home'), cloud: px.join(root, 'cloud-home') } as Record<string, string>,
    starts: [] as Array<Record<string, unknown>>,
    stops: [] as string[],
    failStart: false,
    /** The error a failed start throws (default: a plain one). */
    failWith: null as Error | null,
    /** The server's stop comes while a start is under way (its CLI spawned, its answer cut off). */
    stopAtStart: false,
    startUnanswered: false,
    /** The host took the session (its row is the host's), then its start is not confirmed. */
    startTaken: false,
    /** A start waits on this while set (a move still in flight). */
    gate: null as Promise<void> | null,
    /** fs.ls of the target fails (the listing is no answer). */
    failList: false,
    /** transfer.apply on the target fails (a clone it cannot make). */
    failApply: false,
    nextSid: 0,
    /** What each session's owning daemon says of its CLI (replaced-session.ts ownerView); absent = no answer. */
    owner: new Map<string, { alive: boolean; hold: 'turn' | 'background' | 'idle'; asks?: boolean; wakeupOnly?: boolean }>(),
    /** Sessions whose stop the owner does not confirm. */
    stopRefused: new Set<string>(),
    /** For each start, the sessions stopped before it began. */
    stopsAtStart: [] as string[][],
    history: {} as Record<string, Array<Record<string, unknown>>>,
    /** The Changed tab's groups for the old session. */
    changes: [] as Array<{ repoRoot: string; label: string; kind: string; files: Array<Record<string, unknown> & { relPath: string }> }>,
    /** The Changed tab's list cannot be read (a timeout). */
    changesFail: false,
    /** Capabilities the hosts' daemons do not have yet (an older version). */
    lacks: [] as string[],
    /** Every transfer.pack the daemons ran: where, and with which of the base options. */
    packs: [] as Array<{ cwd: string; haves: boolean; noBundle: boolean }>,
    /** Each bundle's header, kept as it is made: a finished move removes its packs in the background. */
    bundles: [] as string[],
    /** The Claude Code version every host's probe reports (null: no answer), and the experiments the config holds. */
    claudeVersion: null as string | null,
    experimental: {} as Record<string, boolean>,
    /** fs.writePart of the move's transcript.md fails (a full disk on the target). */
    failTranscript: false,
    /** Its host's answer to a stop, waited for: the stop then runs through the real session-stop.ts (null: stopped at once). */
    stopAnswer: null as Promise<Record<string, unknown>> | null,
    /** Run as the new session starts. */
    atStart: null as (() => unknown) | null,
    /** The old sessions' own transcript files, by session (unread-lines.ts reads their end). */
    transcripts: {} as Record<string, string>,
    /** What a host's server wrote into a session (its stream file), and the pictures that lie on that host. */
    streams: {} as Record<string, string>,
    /** What the old session's host was told of it, in order: replaced (archived), or the task's again. */
    hostTold: [] as Array<{ sid: string; archived: boolean }>,
    /** What the old host's word that it knows is, one per ask; past the end it knows. */
    hostKnows: [] as boolean[],
    pictures: {} as Record<string, Buffer>,
    /** A size the host tells of a file, other than the bytes a test gave it. */
    sizes: {} as Record<string, number>,
    /** What the owner does as a stop is asked, before the CLI ends. */
    onStop: null as ((sid: string) => Promise<unknown>) | null,
    /** Sessions that went back in place and wrote no line since: the point each went back to (copy-source.ts pendingCutOf). */
    wentBack: {} as Record<string, { rewoundAtMessageUuid: string; rewoundAtRowId?: string }>,
  };
});

vi.mock('../../../src/constants.js', () => createMockConstants('task-move'));
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => true, isProcessAliveAsync: async () => true }));
vi.mock('../../../src/core/agents/host-engines.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/agents/host-engines.js')>()),
  hostEngineAvailability: async (_h: unknown, engine: string) => (engine === 'claude' && W.claudeVersion ? { installed: true, version: W.claudeVersion, reason: null } : null),
}));
/** The machines other people use too, as the settings mark them. */
const S = vi.hoisted(() => ({ shared: {} as Record<string, boolean> }));
vi.mock('../../../src/core/config-manager.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/config-manager.js')>();
  return { ...real, getConfig: async () => ({ ...(await real.getConfig()), hosts: { cloud: { hostname: 'cloud', enabled: true } }, shared_hosts: { ...S.shared }, experimental: { ...W.experimental } }) };
});
vi.mock('../../../src/core/sessions/task-dir-place.js', () => ({
  taskDirForHost: async (taskId: string, host?: string | null) => `${W.homes[host && host !== 'local' ? host : '__local__']}/tasks/${taskId}`,
  ensureTaskDirOnHost: async (taskId: string, host?: string | null) => {
    const h = host && host !== 'local' ? host : '__local__';
    const dir = `${W.homes[h]}/tasks/${taskId}`;
    (await import('node:fs')).mkdirSync(dir, { recursive: true });
    return { path: dir, host: h };
  },
  localTaskDirRoot: () => `${W.homes.__local__}/tasks`,
  isFallbackFolder: async (cwd: string, host?: string | null) => {
    const h = host && host !== 'local' ? host : '__local__';
    return (await import('node:path')).dirname(cwd.replace(/\/+$/, '')) === `${W.homes[h]}/tasks`;
  },
}));
// Both hosts' folders are on this machine: making one is a local mkdir, never an ssh.
vi.mock('../../../src/core/host-slice-sync.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/host-slice-sync.js')>()),
  takeSessionFromHostCopy: async (sid: string) => {
    const { getSessionByClaudeId } = await import('../../../src/core/session-tracker.js');
    await new Promise((r) => { setImmediate(r); });
    W.hostTold.push({ sid, archived: (await getSessionByClaudeId(sid))?.archived === true });
    return W.hostKnows.shift() ?? true;
  },
  pushHostSliceForSession: (sid: string) => { W.hostTold.push({ sid, archived: false }); },
}));
vi.mock('../../../src/core/sessions/ensure-cwd.js', () => ({
  ensureCwd: async (cwd: string) => {
    if (!cwd.startsWith(W.root)) throw new Error('outside the test root: ' + cwd);
    (await import('node:fs')).mkdirSync(cwd, { recursive: true });
  },
}));
vi.mock('../../../src/core/daemon-file-reader.js', () => {
  const expand = (host: string, p: string) => (p.startsWith('~/') ? `${W.homes[host]}${p.slice(1)}` : p);
  return {
    DaemonNeedsUpgradeError: class extends Error {},
    DaemonFileReader: class {
      constructor(private host: string) {}
      private kept(p: string) { return (p.includes('streams/') ? W.streams : W.transcripts)[p.split('/').pop()!.replace('.jsonl', '')]; }
      async stat(p: string) { const t = W.pictures[p] ?? this.kept(p); return t === undefined ? null : { mtimeMs: 1, size: W.sizes[p] ?? Buffer.byteLength(t) }; }
      async readFileRangeBuffer(p: string, start: number) { const b = Buffer.from(this.kept(p) ?? ''); return { buf: b.subarray(start), fileSize: b.length }; }
      async writeFile(p: string, content: string) {
        const f = expand(this.host, p);
        const nfs = await import('node:fs');
        nfs.mkdirSync((await import('node:path')).dirname(f), { recursive: true });
        nfs.writeFileSync(f, content);
      }
      async listDir(p: string) { return (await import('node:fs')).readdirSync(expand(this.host, p)); }
      async listDirStrict(p: string) {
        if (W.failList) throw new Error('could not list: the link dropped');
        return (await import('node:fs')).readdirSync(expand(this.host, p));
      }
      async removePath(p: string) {
        const f = expand(this.host, p);
        if (!f.startsWith(W.root)) throw new Error('outside the test root');
        (await import('node:fs')).rmSync(f, { recursive: true, force: true });
      }
      async readFileBytes(p: string) { return W.pictures[p] ?? null; }
      async readRangeBytes(p: string, start: number, length: number) {
        const b = W.pictures[p];
        return b ? { buf: b.subarray(start, start + length), fileSize: b.length, eof: start + length >= b.length } : null;
      }
      async gitFileShow(cwd: string, p: string, sha: string) {
        const { execFileSync: run } = await import('node:child_process');
        const rel = (await import('node:path')).relative(cwd, p);
        return run('git', ['show', `${sha}:${rel}`], { cwd, stdio: 'pipe' }).toString('utf8');
      }
    },
  };
});
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  readProviderSessionHistory: async (sid: string) => ({ messages: W.history[sid] ?? [] }),
  terminateSession: async (sid: string) => {
    W.stops.push(sid);
    await W.onStop?.(sid);
    // A stop its owner does not confirm (a CLI that will not end): the real result shape.
    if (W.stopRefused.has(sid)) return { status: 'pending', sessionId: sid };
    if (W.stopAnswer) {
      const { sessionStops } = await import('../../../src/core/sessions/session-stop.js');
      const r = await sessionStops.request(sid, { by: 'walnut', why: 'session_replaced' });
      if (r.state === 'confirmed') W.owner.delete(sid);
      return { status: r.state === 'confirmed' ? 'terminated' : 'pending', sessionId: sid, stopRequest: r };
    }
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    await updateSessionRecord(sid, { process_status: 'stopped' } as never);
    // The CLI ended: its owner holds no live process of it any more.
    W.owner.delete(sid);
    return { status: 'terminated', sessionId: sid };
  },
}));
vi.mock('../../../src/core/sessions/copy-source.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  // What the old session's host reads in its transcript (none went back, by default).
  pendingCutOf: async (row: { claudeSessionId: string }) => W.wentBack[row.claudeSessionId],
}));
vi.mock('../../../src/core/session-changes.js', () => ({
  // The Changed tab's list for the old session (none by default: it changed nothing in the shared checkout).
  computeSessionChanges: async () => {
    if (W.changesFail) throw new Error('reading the changes timed out');
    return { sessionId: 'x', groups: W.changes, fileCount: W.changes.length };
  },
}));
vi.mock('../../../src/core/sessions/task-start.js', async (orig) => ({
  // Everything but the start itself is real: a fresh start after a move reads the task's folder here (launch-place.ts).
  ...(await orig<typeof import('../../../src/core/sessions/task-start.js')>()),
  startSessionForTask: async (params: Record<string, unknown>) => {
    W.starts.push(params);
    W.stopsAtStart.push([...W.stops]);
    await W.atStart?.();
    if (W.gate) await W.gate;
    const { createSessionRecord, updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    const sid = `moved-sid-${++W.nextSid}`;
    await createSessionRecord(sid, String(params.taskIdPrefix), 'Marina', String(params.cwd));
    await updateSessionRecord(sid, { host: params.host === '__local__' ? undefined : params.host, process_status: 'idle', messageCount: 1 } as never);
    if (W.startTaken) {
      const over = await import('../../../src/providers/host-handover.js');
      await over.handStartToHost(sid, String(params.host), 'start', { taskId: String(params.taskIdPrefix) });
      over.handOverAnswered(sid);
      // The host's own stop of it failed: what that host writes, this server may not write over.
      const { writingAsHost } = await import('../../../src/core/sessions/session-row-owner.js');
      await writingAsHost(() => updateSessionRecord(sid, { stopRequest: { id: 'host-stop', requestedAt: new Date().toISOString(), state: 'failed', error: 'its CLI did not end' } } as never));
    }
    if (W.failStart) throw W.failWith ?? new Error('the CLI would not start');
    if (W.stopAtStart) {
      (await import('../../../src/core/server-stopping.js')).markServerStopping();
      throw new Error('the start was cut off before it confirmed');
    }
    // The link dropped under the start: its caller reads it as begun, its host has not said so (host-judged-runner.ts).
    if (W.startUnanswered) await (await import('../../../src/providers/host-handover.js')).handStartToHost(sid, String(params.host), 'start', { taskId: String(params.taskIdPrefix) });
    return { started: true, sessionId: sid };
  },
}));

import { WALNUT_HOME } from '../../../src/constants.js';
import { addTask, getTask, linkSession, updateTaskRaw, _resetForTesting } from '../../../src/core/task-manager.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import { keptWork } from '../../../src/lib/kept-work.js';
import { closeDb as closeTaskDb } from '../../../src/core/task-db.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import { createSessionRecord, getSessionByClaudeId, getSessionsForTask, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { _setSwitchTurnStopMsForTesting, requestEngineSwitch } from '../../../src/core/sessions/engine-switch.js';
import { taskConversation } from '../../../src/core/sessions/task-session-claim.js';
import { createSessionRequest, getSessionRequest } from '../../../src/core/session-requests.js';
import { getStore, mutateStore } from '../../../src/core/session-queue-store.js';
import { __setTransferConnectionResolverForTesting, type TransferConn } from '../../../src/core/transfer/daemon-transfer-client.js';
import { createTransferPack, type TransferPackDeps } from '../../../src/providers/transfer-pack-core.js';
import { createTransferCore, type TransferCoreDeps } from '../../../src/providers/transfer-core.js';
import { recordRepoPath, repoKey } from '../../../src/core/hosts/host-profile.js';
import { __setHostLoadProberForTesting } from '../../../src/core/hosts/host-loads.js';
import { clearHostReadiness, setHostReadinessForTest } from '../../../src/core/hosts/host-readiness.js';
// Cloud as a host Walnut has seen able to start Claude Code (placement picks only such a host).
const cloudClaude = (claude: Record<string, unknown> = {}) => setHostReadinessForTest('cloud', {
  ok: true, claude: { found: true, path: '/usr/bin/claude', kind: 'native', needsNode: false, version: '2.1.300', auth: 'ok', ...claude },
  compiler: { found: true, name: 'gcc' }, dtach: { found: true },
} as never, { hostLabel: 'cloud' });
import { placeStartByLoad } from '../../../src/core/sessions/start-placement.js';
import { HostsFullError } from '../../../src/core/sessions/host-admission.js';
import { __setPathsCheckerForTesting } from '../../../src/core/hosts/named-paths.js';
import { enqueueMessage, sendMessageToSession } from '../../../src/core/session-message-queue.js';
import { performSessionSend } from '../../../src/core/sessions/session-send-core.js';
import { MOVE_HELD_REASON } from '../../../src/core/sessions/engine-switch-io.js';
import { SWITCH_HELD_REASON } from '../../../src/core/relay-fates.js';
import { __setHostProbeForTesting } from '../../../src/core/sessions/host-lost.js';
import { writeHistoryCache, flushHistoryCacheWrites, readHistoryCache } from '../../../src/core/history-disk-cache.js';
import { __setOwnerViewForTesting } from '../../../src/core/sessions/replaced-session.js';
import { ASKED_PERSON_NOTE, MOVE_TURN_CUT_NOTE, runEngineSwitch, isSwitching, movingFrom } from '../../../src/core/sessions/engine-switch.js';
import { _resetSwitchFlightForTesting } from '../../../src/core/sessions/switch-flight.js';
import { markServerStopping, noteServerStopReason, resetServerStopping } from '../../../src/core/server-stopping.js';
import { __setLinkWaitPollForTesting } from '../../../src/core/transfer/link-wait.js';
import { markLinkFailure } from '../../../src/providers/link-failure.js';
import { TASK_DIR_MARKER } from '../../../src/lib/task-dir.js';
import { __setRecordsIoForTesting } from '../../../src/core/transfer/engine-records.js';
import { __setOrgCarryCopyForTesting } from '../../../src/core/leader/switch/session-carry.js';
import { __setInDoubtWaitForTesting, __setStartAnswerWaitForTesting } from '../../../src/core/sessions/engine-switch-records.js';
import { folderRecordsIo, type FolderHosts } from '../../helpers/records-io.js';
import { checkMove } from '../../../src/core/transfer/move-check.js';
import { MOVE_MIN_FREE_BYTES } from '../../../src/core/transfer/move-room.js';

const gitconfig = path.join(W.root, 'gitconfig');
fs.writeFileSync(gitconfig, '[user]\n\tname = Mover\n\temail = mover@example.com\n[init]\n\tdefaultBranch = main\n')
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: W.root, TMPDIR: W.root, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', LANG: 'C' };
const URL = 'https://example.invalid/acme/marina.git';
const guardedSpawn = ((cmd: string, args: string[], o: Record<string, unknown>) => {
  if (o.cwd && !String(o.cwd).startsWith(W.root)) throw new Error('spawn outside the test root: ' + String(o.cwd));
  return spawn(cmd, args, o);
});

/** The commits every bundle made so far says its reader must hold. */
const bundlePrereqs = () => W.bundles.flatMap((h) => h.split('\n').filter((l) => l.startsWith('-')).map((l) => l.slice(1, 41)));

/** One host's daemon: the real move cores over that host's home, plus fs.readRange and fs.find. */
function daemonFor(host: string): TransferConn {
  const home = W.homes[host];
  const pack = createTransferPack({ fs, path, crypto, spawn: guardedSpawn as unknown as TransferPackDeps['spawn'], env, home });
  const core = createTransferCore({ fs, path, crypto, spawn: guardedSpawn as unknown as TransferCoreDeps['spawn'], env, home });
  const expand = (p: string) => p.replace(/^~(?=\/|$)/, home);
  const answer = async (fn: () => Promise<unknown>) => {
    try { return { ok: true, ...(await fn() as Record<string, unknown>) }; } catch (err) {
      const e = err as Error & { code?: string; data?: Record<string, unknown> };
      return { ok: false, error: e.message, code: e.code ?? 'failed', ...(e.data ?? {}) };
    }
  };
  return {
    hasCapability: (c: string) => !W.lacks.includes(c),
    send: async (cmd, p) => {
      switch (cmd) {
        case 'transfer.pack': W.packs.push({ cwd: String(p.cwd), haves: Array.isArray(p.haves), noBundle: p.noBundle === true }); return answer(async () => {
          const made = await pack.pack(p); const bundle = path.join(expand(String(p.outDir)), 'repo.bundle');
          if (fs.existsSync(bundle)) W.bundles.push(fs.readFileSync(bundle).subarray(0, 600).toString('latin1').split('\n\n')[0]!);
          return made;
        });
        case 'transfer.realpath': return answer(async () => ({ path: fs.realpathSync(expand(String(p.path))) }));
        case 'transfer.scan': return answer(() => pack.scan(p));
        case 'transfer.apply': return W.failApply ? { ok: false, error: 'clone: the network is down', code: 'apply_failed' } : answer(() => pack.apply(p));
        case 'transfer.clear': return answer(() => pack.clear(p));
        case 'transfer.recent': return answer(() => pack.recent(p));
        case 'fs.writePart':
          if (W.failTranscript && String(p.path).endsWith('/transcript.md')) return { ok: false, error: 'no space left on device', code: 'no_space' };
          return answer(() => core.writePart(p, { boundHome: null, origin: null }));
        case 'fs.find': return { ok: true, files: [] };
        case 'fs.readRange': {
          const f = expand(String(p.path));
          const buf = fs.readFileSync(f);
          const start = Number(p.start); const len = Number(p.length);
          const part = buf.subarray(start, start + len);
          return { ok: true, data: part.toString('base64'), bytesRead: part.length, fileSize: buf.length };
        }
        default: return { ok: false, error: `${cmd} is not in this test daemon`, code: 'unknown' };
      }
    },
  };
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, env: gitChildEnv(env), stdio: 'pipe' }).toString('utf8').trim();
}
function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

let shared = '';
let targetBase = '';
/** The Mac's shared checkout (other agents' files in it), the task's clone and plan, the cloud's own checkout. */
function world(taskId: string): { clone: string } {
  const base = path.join(W.root, 'world');
  fs.rmSync(base, { recursive: true, force: true });
  const bare = path.join(base, 'remote.git');
  shared = path.join(base, 'mac-workplace', 'marina');
  targetBase = path.join(base, 'cloud-workplace', 'marina');
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  fs.mkdirSync(path.dirname(targetBase), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', bare], { env: gitChildEnv(env) });
  git(path.dirname(shared), ['clone', '-q', bare, shared]);
  write(path.join(shared, 'a.txt'), 'a1\n');
  write(path.join(shared, 'b.txt'), 'b1\n');
  git(shared, ['add', '-A']);
  git(shared, ['commit', '-q', '-m', 'base']);
  git(shared, ['push', '-q', 'origin', 'main']);
  git(path.dirname(targetBase), ['clone', '-q', bare, targetBase]);
  git(shared, ['remote', 'set-url', 'origin', URL]);
  const taskDir = `${W.homes.__local__}/tasks/${taskId}`;
  const clone = path.join(taskDir, 'marina');
  fs.mkdirSync(taskDir, { recursive: true });
  git(taskDir, ['clone', '-q', '--shared', shared, clone]);
  git(clone, ['checkout', '-q', '-b', 'wt/move']);
  write(path.join(clone, 'feature.txt'), 'f1\n');
  git(clone, ['add', '-A']);
  git(clone, ['commit', '-q', '-m', 'the task\'s commit']);
  write(path.join(clone, 'b.txt'), 'b edited by the task\n');
  write(path.join(clone, 'scratch.txt'), 'untracked of the task\n');
  write(path.join(taskDir, 'plan.md'), '# the task\'s plan\n');
  // Other agents' work in progress in the shared checkout.
  write(path.join(shared, 'a.txt'), 'FOREIGN edit\n');
  write(path.join(shared, 'foreign.txt'), 'FOREIGN untracked\n');
  return { clone };
}

/**
 * Placement's own budgets (start-placement.ts: 25 s shared, 60 s for a move for its files), stretched
 * by the measured load: the real git work a placement does here ran past 25 s with 48 spinners on 48
 * CPUs (2026-12-03), and the start stayed for want of time, not for any choice it made.
 */
const PLACE_SETUP_MS = String(loadScaled(25_000));
const PLACE_FILES_SETUP_MS = String(loadScaled(60_000));

beforeEach(async () => {
  process.env.WALNUT_PLACE_SETUP_MS = PLACE_SETUP_MS;
  process.env.WALNUT_PLACE_FILES_SETUP_MS = PLACE_FILES_SETUP_MS;
  closeTaskDb(); closeSessionDb(); _resetForTesting(); _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  for (const h of Object.values(W.homes)) { fs.rmSync(h, { recursive: true, force: true }); fs.mkdirSync(h, { recursive: true }); }
  W.owner.clear(); W.stopRefused.clear(); W.stopsAtStart.length = 0;
  __setOwnerViewForTesting(async (rec) => W.owner.get(rec.claudeSessionId) ?? null);
  W.starts.length = 0; W.stops.length = 0; W.failStart = false; W.failWith = null; W.stopAtStart = false; W.history = {}; W.changes = []; W.changesFail = false; W.packs = []; W.bundles = []; W.lacks = []; W.gate = null; W.failList = false; W.failApply = false; W.failTranscript = false;
  // Claude Code's own records are a describe of their own: elsewhere a move carries the work and the conversation as text.
  W.claudeVersion = null; W.experimental = { move_carries_engine_data: false }; W.wentBack = {}; W.stopAnswer = null; W.atStart = null; W.transcripts = {}; W.streams = {}; W.pictures = {}; W.sizes = {}; W.hostTold = []; W.hostKnows = []; W.onStop = null;
  await mutateStore((st) => { st.queues = {}; }, false, true);
  _resetSwitchFlightForTesting();
  __setTransferConnectionResolverForTesting(async (host) => (W.homes[host] ? [daemonFor(host)] : []));
  // Each host's daemon answers fs.stat for its own folders only (both live on this machine).
  __setPathsCheckerForTesting(async (host, paths) => {
    const roots = host === 'cloud' ? [W.homes.cloud, path.join(W.root, 'world', 'cloud-workplace')] : [W.homes.__local__, path.join(W.root, 'world', 'mac-workplace')];
    const has = (p: string) => roots.some((r) => p === r || p.startsWith(`${r}/`)) && fs.existsSync(p);
    return { present: paths.filter(has), missing: paths.filter((p) => !has(p)) };
  });
});

afterEach(async () => {
  delete process.env.WALNUT_PLACE_SETUP_MS;
  delete process.env.WALNUT_PLACE_FILES_SETUP_MS;
  __setOwnerViewForTesting(null);
  __setTransferConnectionResolverForTesting(null);
  __setPathsCheckerForTesting(null);
  __setHostProbeForTesting(null);
  await endKeptWork();
  closeTaskDb(); closeSessionDb();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
});
afterAll(() => { if (W.root.includes('walnut-task-move-e2e-')) fs.rmSync(W.root, { recursive: true, force: true }); });

async function taskInSharedCheckout(): Promise<{ taskId: string; sid: string; clone: string }> {
  const { task } = await addTask({ title: 'Speed up the parser', project: 'Marina' } as never);
  const { clone } = world(task.id);
  const sid = 'mac-sid';
  await createSessionRecord(sid, task.id, 'Marina', shared);
  await updateSessionRecord(sid, { process_status: 'idle', messageCount: 4 } as never);
  W.history[sid] = [
    { role: 'user', text: 'Make the parser faster', timestamp: '2026-10-31T04:00:00Z' },
    { role: 'assistant', text: 'Committed the fast path on wt/move; the word is HERON.', timestamp: '2026-10-31T04:10:00Z' },
  ];
  // The cloud host already has a checkout of this repository: the clone takes seconds.
  await recordRepoPath('cloud', repoKey(URL, 'marina'), targetBase);
  return { taskId: task.id, sid, clone };
}

/** The files a move's folder on `host` holds, by path under the folder. */
async function moveFiles(host: string, switchId: string): Promise<string[]> {
  const { transfersDir } = await import('../../../src/core/transfer/workspace.js');
  const dir = path.join(transfersDir(host).replace(/^~/, W.homes[host]!), switchId.replace(/^es-/, 'xf-'));
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();
}

describe('task_move', () => {
  it('keeps the task and its conversation, and carries exactly its own work', async () => {
    const { taskId, sid, clone } = await taskInSharedCheckout();
    const head = git(clone, ['rev-parse', 'HEAD']);
    // An open request to the old session, and a message parked in its queue (a pending one would make the move wait for it).
    const req = await createSessionRequest({ fromSessionId: 'lead-sid', toSessionId: sid, toTaskId: taskId, text: 'How far along?' });
    await mutateStore((st) => {
      st.queues[sid] = [{ id: 'qm-wait', sessionId: sid, message: 'one more thing', status: 'parked', createdAt: new Date().toISOString() } as never];
    }, false, true);

    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });

    expect(res).toMatchObject({ state: 'done', taskId, fromSessionId: sid, host: 'cloud', fromHost: '__local__' });
    const destTaskDir = `${W.homes.cloud}/tasks/${taskId}`;
    const dest = `${destTaskDir}/marina`;
    expect(W.starts).toHaveLength(1);
    expect(W.starts[0]).toMatchObject({ taskIdPrefix: taskId, host: 'cloud', cwd: dest, engine: 'claude', source: 'engine-switch' });
    const message = String(W.starts[0].message);
    expect(message).toContain('This task moved from this Mac to cloud');
    expect(message).toContain('the word is HERON');
    expect(message).toContain(`-> ${dest}`);
    expect(message).toContain('Carry on.');
    const { parseHinted } = await import('../../../src/core/hints/hint-format.js');
    const { transcriptSentBy } = await import('../../../src/core/sessions/transcript-sent-by.js');
    expect(transcriptSentBy({ role: 'user', text: parseHinted(message).text })).toBe('agent');
    expect(res.moved?.join(' ')).toMatch(/1 commit no remote has, uncommitted changes, 1 untracked file/);

    // Exactly the task's own work on the cloud host.
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(dest, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('wt/move');
    expect(fs.readFileSync(`${dest}/b.txt`, 'utf8')).toBe('b edited by the task\n');
    expect(fs.readFileSync(`${dest}/scratch.txt`, 'utf8')).toBe('untracked of the task\n');
    expect(fs.readFileSync(`${destTaskDir}/plan.md`, 'utf8')).toBe('# the task\'s plan\n');
    expect(fs.readFileSync(`${dest}/a.txt`, 'utf8')).toBe('a1\n');
    expect(fs.existsSync(`${dest}/foreign.txt`)).toBe(false);
    expect(git(dest, ['remote', 'get-url', 'origin'])).toBe(URL);
    // The Mac is untouched: the shared checkout keeps the other agents' files, the clone stays as a backup.
    expect(fs.readFileSync(path.join(shared, 'a.txt'), 'utf8')).toBe('FOREIGN edit\n');
    expect(fs.existsSync(path.join(shared, 'foreign.txt'))).toBe(true);
    expect(git(clone, ['rev-parse', 'HEAD'])).toBe(head);

    // Same task: its active session is the new one, the old one is its history, requests and queue follow.
    const newSid = res.sessionId!;
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(newSid);
    expect(await getSessionByClaudeId(sid)).toMatchObject({ taskId, archived: true, supersededBy: newSid });
    expect((await getSessionByClaudeId(newSid))?.engineSwitch).toMatchObject({ fromSessionId: sid, fromHost: '__local__', fromCwd: shared });
    expect((await getSessionRequest(req.id))?.toSessionId).toBe(newSid);
    expect((await getStore()).queues[newSid]?.map((r) => r.id)).toContain('qm-wait');
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', move: true, from_host: '__local__', session_id: newSid });
    expect(W.stops).toEqual([sid]);
    // The task records the moved folder with its host (Task.cwd_place, engine-switch-place.ts)...
    const moved = await getTask(taskId);
    expect(moved).toMatchObject({ cwd: dest, cwd_place: { host: 'cloud', cwd: dest } });
    // ...so its next fresh start that names no host (the console's Start, an unnamed task_start)
    // runs there, not in the Mac's folder it left.
    const { resolveTaskLaunchReadOnly } = await import('../../../src/core/sessions/task-launch-plan.js');
    const fresh = await resolveTaskLaunchReadOnly(moved, { taskIdPrefix: taskId, source: 'fixture' });
    expect(fresh).toMatchObject({ host: 'cloud', cwd: dest });
    // Its packs leave both hosts once it is done, and the moved repository needs none of them (2026-12-26: 1 GB stayed).
    await vi.waitFor(async () => expect([await moveFiles('__local__', res.switchId), await moveFiles('cloud', res.switchId)]).toEqual([[], []]), { timeout: loadScaled(15_000) });
    git(dest, ['fsck', '--full']);
    expect(git(dest, ['show', 'HEAD:b.txt'])).toBeTruthy();
  }, 120_000);

  describe('a move a person asked for with no instruction', () => {
    const GO_ON = 'This task moved to another machine. Continue the work from where it stood.';
    const move = (taskId: string, extra: Record<string, unknown> = {}) =>
      requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: GO_ON, source: 'task-move', ...extra });

    it('runs no turn when nothing was going on: the new session waits for the person, and reads where it is with their next message', async () => {
      const { taskId } = await taskInSharedCheckout();
      const res = await move(taskId);
      expect(res).toMatchObject({ state: 'done', host: 'cloud' });
      expect(W.starts).toHaveLength(1);
      expect(W.starts[0]).toMatchObject({ idle: true });
      expect(String(W.starts[0].message ?? '')).not.toContain('Continue the work');
      expect((await getSessionByClaudeId(res.sessionId!))?.switchContext?.text).toContain('This task moved from this Mac to cloud');
    }, 120_000);

    it('runs no turn either when the last one was stopped before the move', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.history[sid] = [...W.history[sid], { role: 'user', text: 'Write the long guide.', timestamp: '2026-10-31T05:00:00Z' }, { role: 'user', text: '[Request interrupted by user]', timestamp: '2026-10-31T05:01:00Z' }];
      await move(taskId);
      expect(W.starts[0]).toMatchObject({ idle: true });
      expect(String(W.starts[0].message ?? '')).not.toContain('Continue the work');
    }, 120_000);

    it('goes on when the last message was still waiting for its answer', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.history[sid] = [...W.history[sid], { role: 'user', text: 'an unanswered message', timestamp: '2026-10-31T05:00:00Z' }];
      await move(taskId);
      expect(W.starts[0].idle).toBeFalsy();
      expect(String(W.starts[0].message)).toContain('Continue the work');
    }, 120_000);

    it('runs the words the person sent with it', async () => {
      const { taskId } = await taskInSharedCheckout();
      await move(taskId, { message: 'Run the browser tests there.', source: 'ui' });
      expect(W.starts[0].idle).toBeFalsy();
      expect(String(W.starts[0].message)).toContain('Run the browser tests there.');
    }, 120_000);
  });

  describe('a move that would lose part of the conversation', () => {
    beforeEach(() => { W.experimental = { move_writes_summary: false }; });
    const rounds = (n: number, words: number) => Array.from({ length: n }, (_, i) => [
      { role: 'user', text: `Round ${i + 1}: check the parser`, timestamp: `2026-10-31T05:${String(i).padStart(2, '0')}:00Z` },
      { role: 'assistant', text: `Round ${i + 1} done. ${'word '.repeat(words)}`, timestamp: `2026-10-31T05:${String(i).padStart(2, '0')}:30Z` },
    ]).flat();
    /** Refused with its reason, and nothing of the task was touched. */
    const refusedUntouched = async (taskId: string, sid: string) => {
      const asked = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
      await expect(asked).rejects.toMatchObject({ status: 409, code: 'conversation_too_long', message: expect.stringMatching(/^The move to cloud did not happen: this conversation is too long to go along whole \(about \d+K tokens; the new session has room for \d+K\)/) });
      await expect(asked).rejects.toThrow('mode=brief');
      expect(W.stops).toEqual([]);
      expect(W.starts).toEqual([]);
      expect((await getSessionByClaudeId(sid))?.archived).toBeFalsy();
      expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
      expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', error: expect.stringContaining('its older part would be lost') });
      expect(fs.existsSync(`${W.homes.cloud}/tasks/${taskId}`)).toBe(false);
    };

    it('is refused before anything changes, and says why and what to do instead', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.history[sid] = rounds(40, 4_000);
      await refusedUntouched(taskId, sid);
    }, 60_000);

    it('is refused when the older part is one turn an earlier move carried', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.history[sid] = [
        { role: 'user', text: `This task moved from cloud to this Mac. ${'An older turn of it. '.repeat(18_000)}`, timestamp: '2026-10-31T04:00:00Z' },
        { role: 'assistant', text: 'Going on.', timestamp: '2026-10-31T04:01:00Z' },
        ...rounds(3, 8_000),
      ];
      await refusedUntouched(taskId, sid);
    }, 60_000);

    it('is refused at once while the session is busy, never parked until its turn ends', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.history[sid] = rounds(40, 4_000);
      await updateSessionRecord(sid, { process_status: 'running' } as never);
      await refusedUntouched(taskId, sid);
    }, 60_000);

    it('one on the default model is judged by the window it ran in, never by a guess of 200K', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.history[sid] = rounds(40, 4_000);
      await updateSessionRecord(sid, { modelMaxWindow: 1_000_000 } as never);
      const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
      expect(res).toMatchObject({ state: 'done', trimmedTurns: 0 });
      expect(String(W.starts[0].message)).toContain('Round 1 done.');
    }, 120_000);

    it('one that grew past the room after the first look is put back, never moved without its older part', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      Object.defineProperty(W.history, sid, { configurable: true, get: () => rounds(W.stops.length ? 40 : 5, 4_000) });
      await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }))
        .rejects.toMatchObject({ status: 409, code: 'conversation_too_long', message: expect.stringContaining('already copied to cloud is not used') });
      expect(W.starts).toEqual([]);
      expect((await getSessionByClaudeId(sid))?.archived).toBeFalsy();
      expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    }, 120_000);

    it('a long conversation that fits still moves, with its first turn', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.history[sid] = rounds(20, 3_000);
      const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
      expect(res).toMatchObject({ state: 'done', trimmedTurns: 0 });
      expect(String(W.starts[0].message)).toContain('Round 1 done.');
    }, 120_000);

    it('asks nothing of a switch in place, a move from a brief, or one off a lost host; a start that was not read is a loss', async () => {
      const { guardsConversation, carryShortfall } = await import('../../../src/core/sessions/engine-switch-loss.js');
      expect(guardsConversation({ move: true })).toBe(true);
      expect(guardsConversation({})).toBe(false);
      expect(guardsConversation({ move: true, brief: true })).toBe(false);
      expect(guardsConversation({ move: true, from_host_lost: { error: 'no answer' } as never })).toBe(false);
      expect(guardsConversation({ move: true, from_host_lost: { error: 'no answer' } as never, carry: 'whole' })).toBe(true);
      // A lost host Walnut holds no copy of is a loss; "all of it or nothing" is refused there, never called whole.
      expect(await carryShortfall({ messages: [], compacted: false, source: 'history-cache' }, { from: 'claude', to: 'claude', windowTokens: 200_000 })).toMatchObject({ why: 'no_copy' });
      const ctx = { messages: rounds(2, 10) as never, compacted: false, source: 'history' as const };
      expect(await carryShortfall(ctx, { from: 'claude', to: 'claude', windowTokens: 200_000 })).toBeNull();
      expect(await carryShortfall({ ...ctx, missing: {} }, { from: 'claude', to: 'claude', windowTokens: 200_000 })).toMatchObject({ why: 'start_unreadable' });
      // A context an earlier switch left and nobody read yet goes along too: it counts.
      expect(await carryShortfall(ctx, { from: 'claude', to: 'claude', windowTokens: 200_000, unread: 'word '.repeat(100_000) })).toMatchObject({ why: 'unread' });
    });

    describe('with a summary, as nobody chose otherwise', () => {
      const SUMMARY = `## Goal\nMake the parser faster (SUMMARY-MARK).\n${'A decision and why. '.repeat(20)}`;
      let asked: string[] = [];
      const summaryDeps = async (d: Parameters<typeof import('../../../src/core/sessions/handoff-summary.js')['__setSummaryDepsForTesting']>[0]) =>
        (await import('../../../src/core/sessions/handoff-summary.js')).__setSummaryDepsForTesting(d);
      beforeEach(async () => { asked = []; W.experimental = {}; });
      afterEach(async () => { await summaryDeps(null); });
      const move = (taskId: string, extra: Record<string, unknown> = {}) => requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test', ...extra });

      it('its own session writes the summary while it still runs, checks it, and the new session starts from it and the newest messages', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(40, 4_000);
        const steps: unknown[] = [];
        await summaryDeps({
          ask: async (old, q) => {
            expect(old.claudeSessionId).toBe(sid);
            expect(W.stops).toEqual([]);
            steps.push((await getTask(taskId)).engine_switch?.step);
            asked.push(q);
            return asked.length === 1 ? SUMMARY : `${SUMMARY}\nAdded on the check: CHECK-MARK.`;
          },
          own: async () => { throw new Error('not asked'); },
        });
        const res = await move(taskId);
        expect(res.state).toBe('done');
        expect(asked).toHaveLength(2);
        expect(asked[0]).toContain('moves from this Mac to cloud');
        expect(asked[1]).toContain('SUMMARY-MARK');
        expect(steps).toEqual(['writing_summary', 'writing_summary']);
        const sent = String(W.starts[0].message);
        for (const words of ['SUMMARY-MARK', 'Added on the check: CHECK-MARK.', 'Round 40 done.', 'written by the earlier session itself', 'Carry on.']) expect(sent).toContain(words);
        expect(sent).not.toContain('Round 1 done.');
        const sw = (await getTask(taskId)).engine_switch;
        expect(sw).toMatchObject({ state: 'done', carried: { as: 'summary', by: 'session' } });
        expect(sw?.step).toBeUndefined();
      }, 120_000);

      it('a conversation that fits goes whole, and nobody is asked for a summary', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(5, 1_000);
        await summaryDeps({ ask: async (_o, q) => { asked.push(q); return SUMMARY; } });
        expect((await move(taskId)).state).toBe('done');
        expect(asked).toEqual([]);
        expect((await getTask(taskId)).engine_switch?.carried).toEqual({ as: 'whole' });
      }, 120_000);

      describe('with the summary as the default (move_summary_first)', () => {
        const on = { move_summary_first: true };
        beforeEach(() => { W.experimental = on; });
        const byDefault = async (taskId: string) => move(taskId, await (await import('../../../src/core/sessions/engine-switch-loss.js')).defaultCarry());

        it('a conversation that fits is summarised by its own session too, and the new one starts from that', async () => {
          const { taskId, sid } = await taskInSharedCheckout();
          W.history[sid] = rounds(5, 1_000);
          await summaryDeps({ ask: async (_o, q) => { asked.push(q); return SUMMARY; }, own: async () => { throw new Error('not asked'); } });
          expect(await byDefault(taskId)).toMatchObject({ state: 'done', summary: true });
          expect(asked[0]).toContain('starts from a summary instead of this conversation');
          expect(String(W.starts[0].message)).toContain('SUMMARY-MARK');
          expect((await getTask(taskId)).engine_switch?.carried).toEqual({ as: 'summary', by: 'session' });
        }, 120_000);

        it('one Walnut can read only in part is never summarised from that part: it goes along as before', async () => {
          const { taskId, sid } = await taskInSharedCheckout();
          W.history[sid] = rounds(5, 1_000);
          const { writeHandoffSummary } = await import('../../../src/core/sessions/handoff-summary.js');
          const own = vi.fn(async () => SUMMARY);
          await summaryDeps({ ask: async () => { throw new Error('no answer'); }, own });
          const o = { task: { id: taskId, title: 'T' }, old: { claudeSessionId: sid } as never, where: 'to cloud', messages: async () => { throw new Error('only part of the conversation could be read'); } };
          expect(await writeHandoffSummary(o)).toBeNull();
          expect(own).not.toHaveBeenCalled();
        }, 60_000);

        const nobodyWrites = () => summaryDeps({ ask: async () => { throw new Error('the CLI is gone'); }, own: async () => null });
        it('one nobody could summarise goes whole when it fits', async () => {
          await nobodyWrites();
          const { taskId, sid } = await taskInSharedCheckout();
          W.history[sid] = rounds(5, 1_000);
          expect((await byDefault(taskId)).state).toBe('done');
          expect(String(W.starts[0].message)).toContain('Round 1 done.');
          expect((await getTask(taskId)).engine_switch?.carried).toEqual({ as: 'whole' });
        }, 120_000);

        it('one nobody could summarise stays when it does not fit', async () => {
          await nobodyWrites();
          const { taskId, sid } = await taskInSharedCheckout();
          W.history[sid] = rounds(40, 4_000);
          await expect(byDefault(taskId)).rejects.toMatchObject({ status: 409, code: 'conversation_too_long' });
          expect(W.stops).toEqual([]);
        }, 120_000);

        it('the plan says so, a lost host keeps the text Walnut holds, and either flag off is as before', async () => {
          const { carryPlan } = await import('../../../src/core/sessions/engine-switch.js');
          const { defaultCarry, sameCarry, summaryFirst } = await import('../../../src/core/sessions/engine-switch-loss.js');
          const { sid } = await taskInSharedCheckout();
          W.history[sid] = rounds(5, 1_000);
          expect(await carryPlan((await getSessionByClaudeId(sid))!, { host: 'cloud' })).toEqual({ carries: 'summary' });
          expect(summaryFirst({ carry: 'summary', from_host_lost: { at: '', error: '' } })).toBe(false);
          for (const [ask, waiting, same] of [
            [{ carry: 'whole' }, { carry: 'summary' }, false], [{ carry: 'whole' }, {}, false], [{ carry: 'whole' }, { carry: 'whole' }, true],
            [{ carry: 'summary' }, { carry: 'whole' }, true], [{ brief: true }, { carry: 'summary' }, true], [{ brief: true }, {}, false],
          ] as const) expect(sameCarry(ask, waiting)).toBe(same);
          for (const flags of [{}, { ...on, move_writes_summary: false }]) { W.experimental = flags; expect(await defaultCarry()).toEqual({}); }
        }, 60_000);

        it.each([['picks no way: a summary', undefined, 'brief', 2], ['picks "carry": the whole text', 'carry', 'carried', 0]] as const)('a transfer that %s', async (_name, mode, history, questions) => {
          const { transferInTask } = await import('../../../src/core/transfer/in-task.js');
          await summaryDeps({ ask: async (_o, q) => { asked.push(q); return SUMMARY; } });
          const { taskId, sid } = await taskInSharedCheckout();
          W.history[sid] = rounds(5, 1_000);
          expect(await transferInTask({ taskId, host: 'cloud', ...(mode ? { mode } : {}) })).toMatchObject({ history });
          expect(asked).toHaveLength(questions);
        }, 120_000);
      });

      it('when the session cannot write it, Walnut does, from all of the conversation', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(40, 4_000);
        let read = '';
        await summaryDeps({ ask: async () => { throw new Error('the CLI is gone'); }, own: async (text) => { read = text; return SUMMARY; } });
        expect((await move(taskId)).state).toBe('done');
        expect(read).toContain('Round 1 done.');
        expect(read).toContain('Round 40 done.');
        expect((await getTask(taskId)).engine_switch?.carried).toEqual({ as: 'summary', by: 'walnut' });
      }, 120_000);

      it('when neither can, the move does not happen and nothing was touched', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(40, 4_000);
        await summaryDeps({ ask: async () => 'No answer available.', own: async () => null });
        await expect(move(taskId)).rejects.toMatchObject({ status: 409, code: 'conversation_too_long', message: expect.stringContaining('no summary of it could be written') });
        expect(W.stops).toEqual([]);
        expect(W.starts).toEqual([]);
        expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
        const sw = (await getTask(taskId)).engine_switch;
        expect(sw?.state).toBe('failed');
        expect(sw?.step).toBeUndefined();
      }, 60_000);

      it('all of it or nothing, when that is asked for', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(40, 4_000);
        await summaryDeps({ ask: async (_o, q) => { asked.push(q); return SUMMARY; } });
        await expect(move(taskId, { carry: 'whole' })).rejects.toMatchObject({ status: 409, code: 'conversation_too_long' });
        expect(asked).toEqual([]);
        expect(W.stops).toEqual([]);
      }, 60_000);

      it('the plan asked before the move says what the move then does', async () => {
        const { carryPlan } = await import('../../../src/core/sessions/engine-switch.js');
        const { sid } = await taskInSharedCheckout();
        const plan = async () => carryPlan((await getSessionByClaudeId(sid))!, { host: 'cloud' });
        W.history[sid] = rounds(5, 1_000);
        expect(await plan()).toEqual({ carries: 'whole' });
        W.history[sid] = rounds(40, 4_000);
        expect(await plan()).toEqual({ carries: 'summary', why: 'too_long' });
        W.experimental = { move_writes_summary: false };
        expect(await plan()).toEqual({ carries: 'refused', why: 'too_long' });
        expect(W.stops).toEqual([]);
      }, 60_000);

      it('a try that could not continue the transcript itself is planned as text the next time', async () => {
        const { fellThrough } = await import('../../../src/core/sessions/engine-switch-loss.js');
        const last = { id: 'es-1', state: 'failed', at: '', from_session_id: 's1', to: { engine: 'claude' }, move: true, old_stopped: true, error_code: 'conversation_too_long' } as const;
        expect(fellThrough(last, 's1')).toBe(true);
        expect(fellThrough({ ...last, old_stopped: undefined }, 's1')).toBe(false);
        expect(fellThrough(last, 's2')).toBe(false);
        expect(fellThrough(undefined, 's1')).toBe(false);
      });

      it('what an earlier move brought and the session never read is in the summary, written by Walnut, and its newest messages go along', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        const { renderHintBlock } = await import('../../../src/core/hints/hint-format.js');
        const { ENGINE_SWITCH_HINT } = await import('../../../src/core/sessions/engine-switch-context.js');
        W.history[sid] = [];
        const left = `This task moved.\n\n${rounds(40, 4_000).map((m) => `### ${m.role === 'user' ? 'User' : 'Assistant'}\n${m.text}`).join('\n\n')}`;
        await updateSessionRecord(sid, { switchContext: { text: renderHintBlock(ENGINE_SWITCH_HINT, left), switchId: 'es-earlier', at: '2026-10-31T06:00:00Z' } } as never);
        let read = '';
        await summaryDeps({ ask: async (_o, q) => { asked.push(q); return SUMMARY; }, own: async (text) => { read = text; return SUMMARY; } });
        expect((await move(taskId)).state).toBe('done');
        expect(asked).toEqual([]);
        expect(read).toContain('Round 1 done.');
        const sent = String(W.starts[0].message);
        expect(sent).toContain('SUMMARY-MARK');
        expect(sent).toContain('Round 40 done.');
        expect(sent).not.toContain('Round 1 done.');
      }, 120_000);

      it('a conversation whose start Walnut cannot read is summarised by its session or not at all', async () => {
        const { writeHandoffSummary } = await import('../../../src/core/sessions/handoff-summary.js');
        const own = vi.fn(async () => SUMMARY);
        await summaryDeps({ ask: async () => { throw new Error('no answer'); }, own });
        const o = { task: { id: 't', title: 'T' }, old: { claudeSessionId: 's' } as never, messages: async () => [{ role: 'user', text: 'Water the seedlings.' }] as never, where: 'to cloud' };
        expect(await writeHandoffSummary({ ...o, sessionOnly: true })).toBeNull();
        expect(own).not.toHaveBeenCalled();
        expect(await writeHandoffSummary(o)).toMatchObject({ by: 'walnut' });
      });

      it('a cancel while the summary is written ends the move at once, with nothing touched', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(40, 4_000);
        const { cancelPendingSwitch } = await import('../../../src/core/sessions/engine-switch.js');
        let writes!: () => void;
        const began = new Promise<void>((resolve) => { writes = resolve; });
        await summaryDeps({ ask: () => { writes(); return new Promise<string>(() => {}); }, own: async () => { throw new Error('not asked'); } });
        const moving = move(taskId).then(() => 'moved', (err: { code?: string }) => err.code);
        await began;
        expect(await cancelPendingSwitch(taskId)).toMatchObject({ cancelled: true });
        expect(await moving).toBe('switch_cancelled');
        expect(W.stops).toEqual([]);
        expect(W.starts).toEqual([]);
        expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
        expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', error: 'cancelled' });
      }, 60_000);

      it('a start from a brief on the same machine holds the task\'s messages while it is written', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(5, 100);
        const { movingFrom } = await import('../../../src/core/sessions/switch-flight.js');
        const heldWhile: unknown[] = [];
        await summaryDeps({ ask: async () => { heldWhile.push(movingFrom({ sessionId: sid })); return SUMMARY; } });
        const res = await requestEngineSwitch({ taskId, engine: 'claude', brief: true, message: 'Carry on.', source: 'test' });
        expect(res.state).toBe('done');
        expect(heldWhile).toEqual([sid, sid]);
        expect(movingFrom({ sessionId: sid })).toBeUndefined();
        expect((await getTask(taskId)).engine_switch?.carried).toEqual({ as: 'summary', by: 'session' });
      }, 120_000);

      // 2026-12-30: a message from a session on the same host is written into the old session by that host itself, so no
      // hold of this server's stops it. The summary may not know of it; the new session still reads it, and its answer.
      it.each([['a move', true], ['a start from a brief on the same machine', false]])('what the old session read and answered while the summary was written goes along as it was: %s', async (_name, moves) => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(40, 4_000);
        await summaryDeps({ ask: async () => {
          if (!JSON.stringify(W.history[sid]).includes('plover')) W.history[sid] = [...W.history[sid]!, { role: 'user', text: 'Also count the plover nests.' }, { role: 'assistant', text: 'Nine plover nests.' }] as never;
          return SUMMARY;
        } });
        const res = moves ? await move(taskId) : await requestEngineSwitch({ taskId, engine: 'claude', brief: true, message: 'Carry on.', source: 'test' });
        expect(res.state).toBe('done');
        const sent = String(W.starts[0].message);
        expect(sent.split('Also count the plover nests.')).toHaveLength(2);
        expect(sent.indexOf('Nine plover nests.') > sent.indexOf('SUMMARY-MARK')).toBe(true);
      }, 120_000);

      it('what waits for a new session on the same machine never says the task moves to another host, and lands in that session', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(5, 100);
        const { createSessionExecutor } = await import('../../../src/core/routines/executors/session.js');
        const job = { check: { host: '__local__', run: 'true' }, executor: { type: 'session', config: { target: taskId, prompt: 'Look.' } }, id: 'watch-1', name: 'Pier watch', state: {} } as never;
        let row: { id: string } | undefined;
        let fired: unknown;
        await summaryDeps({ ask: async () => {
          row ??= await sendMessageToSession(sid, 'Also add a test.', { source: 'ui', taskId });
          fired ??= await createSessionExecutor().run(job, (job as { executor: never }).executor, '<walnut-message kind="trigger" from="Trigger: Pier watch">\nHERON\n</walnut-message>', { messageId: 'qm-trigger-fpier' } as never);
          return SUMMARY;
        } });
        const res = await requestEngineSwitch({ taskId, engine: 'claude', brief: true, message: 'Carry on.', source: 'test' });
        expect(res.state).toBe('done');
        expect(row).toMatchObject({ status: 'parked', parkedReason: SWITCH_HELD_REASON });
        expect(fired).toMatchObject({ status: 'ok', summary: expect.stringContaining('changes to a new session'), delivered: { heldMessageId: 'qm-trigger-fpier' } });
        const landed = (await getStore()).queues[res.sessionId!] ?? [];
        for (const id of [row!.id, 'qm-trigger-fpier']) expect(landed.find((r) => r.id === id)).toMatchObject({ status: 'pending', sessionId: res.sessionId });
      }, 120_000);

      it('what waited for a brief that was called off is the old session\'s again', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(5, 100);
        const { cancelPendingSwitch } = await import('../../../src/core/sessions/engine-switch.js');
        let writes!: () => void;
        const began = new Promise<void>((resolve) => { writes = resolve; });
        await summaryDeps({ ask: () => { writes(); return new Promise<string>(() => {}); }, own: async () => { throw new Error('not asked'); } });
        const starting = requestEngineSwitch({ taskId, engine: 'claude', brief: true, message: 'Carry on.', source: 'test' }).then(() => 'started', (err: { code?: string }) => err.code);
        await began;
        const row = await sendMessageToSession(sid, 'Also add a test.', { source: 'ui', taskId });
        expect(row).toMatchObject({ status: 'parked', parkedReason: SWITCH_HELD_REASON });
        expect(await cancelPendingSwitch(taskId)).toMatchObject({ cancelled: true });
        expect(await starting).toBe('switch_cancelled');
        const back = ((await getStore()).queues[sid] ?? []).find((r) => r.id === row.id);
        expect(back).toMatchObject({ status: 'pending' });
        expect(back).not.toHaveProperty('parkedReason');
      }, 120_000);

      it('a turn that starts while the summary is written is never cut: the move waits for it', async () => {
        const { taskId, sid } = await taskInSharedCheckout();
        W.history[sid] = rounds(40, 4_000);
        await summaryDeps({ ask: async () => { await updateSessionRecord(sid, { process_status: 'running' } as never); W.owner.set(sid, { alive: true, hold: 'turn' }); return SUMMARY; } });
        expect((await move(taskId)).state).toBe('pending');
        expect(W.stops).toEqual([]);
        expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'pending' });
      }, 60_000);
    });
  });

  it('a task that worked IN the shared checkout carries only the files its session changed there', async () => {
    const { taskId, sid, clone } = await taskInSharedCheckout();
    // No clone of its own this time; it edited own.txt in the shared checkout itself.
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    write(path.join(shared, 'own.txt'), 'the task\'s edit\n');
    // The Changed list as the session recorded it: own.txt was new when it first wrote it.
    W.changes = [{ repoRoot: shared, label: 'marina', kind: 'cwd', files: [{ relPath: 'own.txt', filePath: path.join(shared, 'own.txt'), status: 'added', before: '', after: 'the task\'s edit\n', ops: 1, partial: false }] }];

    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });

    const dest = `${W.homes.cloud}/tasks/${taskId}/marina`;
    expect(res).toMatchObject({ state: 'done', host: 'cloud' });
    expect(W.starts[0]).toMatchObject({ cwd: dest });
    expect(fs.readFileSync(`${dest}/own.txt`, 'utf8')).toBe('the task\'s edit\n');
    expect(fs.readFileSync(`${dest}/a.txt`, 'utf8')).toBe('a1\n');
    expect(fs.existsSync(`${dest}/foreign.txt`)).toBe(false);
    const said = res.moved!.join('\n');
    expect(said).toContain('a shared checkout: only this task\'s own files');
    // Done: the task's own file left the shared checkout, backed up under its task directory on the Mac.
    expect(fs.existsSync(path.join(shared, 'own.txt'))).toBe(false);
    expect(said).toMatch(/Cleared from .* 1 file this task changed, backed up in .*\/tasks\/.*\/moved-out\/\d{4}-\d{2}-\d{2}-marina-to-cloud/);
    const backups = fs.readdirSync(`${W.homes.__local__}/tasks/${taskId}/moved-out`);
    expect(backups).toHaveLength(1);
    expect(fs.readdirSync(`${W.homes.__local__}/tasks/${taskId}/moved-out/${backups[0]}`)).toContain('untracked.tgz');
    // The backup is a copy of its own: the pack it was made from leaves the old host after it.
    await vi.waitFor(async () => expect(await moveFiles('__local__', res.switchId)).toEqual([]), { timeout: loadScaled(15_000) });
    expect(fs.statSync(`${W.homes.__local__}/tasks/${taskId}/moved-out/${backups[0]}/untracked.tgz`).size).toBeGreaterThan(0);
    // Never another writer's files.
    expect(fs.readFileSync(path.join(shared, 'a.txt'), 'utf8')).toBe('FOREIGN edit\n');
    expect(fs.existsSync(path.join(shared, 'foreign.txt'))).toBe(true);
    expect(said).toMatch(/Left on the old host: 2 changed files .* that this task's record does not name \((a\.txt, foreign\.txt|foreign\.txt, a\.txt)\)/);
    expect((await getSessionByClaudeId(sid))?.archived).toBe(true);
  }, 120_000);

  it('a session in a shared checkout that changed nothing there carries nothing of it: no bundle, never its commits (2026-11-12)', async () => {
    // 2026-11-12: a move shipped 2,240 commits of the shared main, a bundle growing for hours.
    const { taskId, clone } = await taskInSharedCheckout();
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    // The shared checkout is ahead of every remote (as this Mac's main is): its commits are shared state.
    write(path.join(shared, 'c1.txt'), 'shared commit\n');
    git(shared, ['add', 'c1.txt']);
    git(shared, ['commit', '-q', '-m', 'a commit of the shared main']);
    W.changes = [];

    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });

    expect(res).toMatchObject({ state: 'done', host: 'cloud' });
    const destTaskDir = `${W.homes.cloud}/tasks/${taskId}`;
    expect(W.starts[0]).toMatchObject({ cwd: targetBase });
    expect(fs.readdirSync(destTaskDir).filter((n) => n.startsWith('marina'))).toEqual([]);
    const said = res.moved!.join('\n');
    // What changed there is named, not passed over in silence; the session goes on in the cloud's own checkout.
    expect(said).toMatch(/: a shared checkout; the session's record names no file it changed there; the 2 files changed there \((a\.txt, foreign\.txt|foreign\.txt, a\.txt)\) stayed: the session's record does not name them, .*\. Nothing of it was copied \(its commits are shared, never the task's\)\. The session continues in .*\/marina, cloud's own checkout of it \(main at [0-9a-f]{12}\): others may work there too\./);
    // No bundle was ever made for it, on either host.
    const bundles = (dir: string) => (fs.existsSync(dir) ? execFileSync('find', [dir, '-name', 'repo.bundle*'], { encoding: 'utf8' }).trim() : '');
    expect(bundles(W.homes.__local__)).toBe('');
    expect(bundles(W.homes.cloud)).toBe('');
  }, 120_000);

  it('a session that ran in a home folder moves: only the files it wrote there ride, never the home', async () => {
    __setHostProbeForTesting(async () => ({ reachable: true }));
    const { task } = await addTask({ title: 'Sort the pier notes', project: 'Marina' } as never);
    const { clone } = world(task.id);
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    const home = W.homes.cloud;
    const repo = path.join(home, 'marina');
    git(home, ['clone', '-q', path.join(W.root, 'world', 'remote.git'), repo]);
    git(repo, ['remote', 'set-url', 'origin', URL]);
    await recordRepoPath('__local__', repoKey(URL, 'marina'), targetBase);
    write(path.join(home, 'tasks', task.id, 'plan.md'), '# plan\n');
    write(path.join(home, 'notes', 'own.md'), 'the task\'s note\n');
    write(path.join(home, 'notes', 'foreign.md'), 'FOREIGN note\n');
    // The task renamed a file from elsewhere: the record keeps only that file's bare name, which another one has here.
    write(path.join(home, 'moved-in.md'), 'FOREIGN namesake\n');
    write(path.join(home, 'big', 'foreign.bin'), 'FOREIGN data\n');
    write(path.join(home, '.config', 'tool.toml'), 'edited by the task\n');
    write(path.join(repo, 'b.txt'), 'b edited by the task\n');
    write(path.join(repo, 'foreign.txt'), 'FOREIGN untracked\n');
    // A repository under Walnut's data folder with the task's own branch, all committed; the data beside it.
    const plugin = path.join(home, '.open-walnut', 'plugins', 'pier');
    git(home, ['clone', '-q', path.join(W.root, 'world', 'remote.git'), plugin]);
    git(plugin, ['remote', 'set-url', 'origin', 'https://example.invalid/acme/pier.git']);
    git(plugin, ['checkout', '-q', '-b', 'fix/pier']);
    write(path.join(plugin, 'pier.txt'), 'the task\'s commit\n');
    git(plugin, ['add', '-A']);
    git(plugin, ['commit', '-q', '-m', 'pier']);
    write(path.join(home, '.open-walnut', 'memory', 'note.md'), 'Walnut data\n');
    await recordRepoPath('__local__', repoKey('https://example.invalid/acme/pier.git', 'pier'), targetBase);
    // The machine's live settings, kept in git, and edited by the task: they stay, exactly as they are.
    const dots = path.join(home, '.toolrc');
    git(home, ['clone', '-q', path.join(W.root, 'world', 'remote.git'), dots]);
    git(dots, ['remote', 'set-url', 'origin', 'https://example.invalid/acme/dots.git']);
    write(path.join(dots, 'b.txt'), 'live setting\n');
    fs.symlinkSync(dots, path.join(home, 'cfg'));
    write(path.join(plugin, 'b.txt'), 'live plugin edit\n');
    // The session names the home by a link to it, as /home is one on some hosts; its record names the real path.
    const link = path.join(W.root, 'home-link');
    fs.rmSync(link, { force: true });
    fs.symlinkSync(home, link);
    // ...and one repository in it by a third name.
    const alias = path.join(W.root, 'home-alias');
    fs.rmSync(alias, { force: true });
    fs.symlinkSync(home, alias);
    const f = (relPath: string, root: string, more: Record<string, unknown> = {}) => ({ relPath, filePath: path.join(root, relPath), status: 'modified', before: '', after: 'x', ops: 1, partial: false, ...more });
    W.changes = [
      { repoRoot: home, label: 'home', kind: 'cwd', files: [
        f('notes/own.md', home, { status: 'renamed', oldRelPath: 'moved-in.md' }), f('notes/gone.md', home), f('.config/tool.toml', home), f('.open-walnut/memory/note.md', home), f(`tasks/${task.id}/plan.md`, home),
      ] },
      { repoRoot: path.join(W.root, 'home-alias', 'marina'), label: 'marina', kind: 'other', files: [f('b.txt', repo, { before: 'b1\n' })] },
      { repoRoot: path.join(home, 'cfg'), label: 'toolrc', kind: 'other', files: [f('b.txt', dots, { before: 'b1\n' })] },
      { repoRoot: plugin, label: 'pier', kind: 'other', files: [f('pier.txt', plugin), f('b.txt', plugin, { before: 'b1\n' })] },
      { repoRoot: '/work/elsewhere', label: 'elsewhere', kind: 'other', files: [f('x.txt', '/work/elsewhere')] },
    ];
    await createSessionRecord('home-sid', task.id, 'Marina', link);
    await updateSessionRecord('home-sid', { host: 'cloud', process_status: 'idle', messageCount: 4 } as never);
    W.history['home-sid'] = [{ role: 'user', text: 'Sort the notes', timestamp: '2026-10-31T04:00:00Z' }];

    const res = await requestEngineSwitch({ taskId: task.id, engine: 'claude', host: '__local__', message: 'Carry on.', source: 'test' });

    expect(res).toMatchObject({ state: 'done', host: '__local__' });
    const dest = `${W.homes.__local__}/tasks/${task.id}`;
    expect(W.starts[0]).toMatchObject({ cwd: dest });
    const arrived = execFileSync('find', [dest, '-name', '.git', '-prune', '-o', '-type', 'f', '-print'], { encoding: 'utf8' }).trim().split('\n').map((p) => path.relative(dest, p)).sort();
    expect(arrived).toEqual(['cloud-home-files/notes/own.md', 'marina/a.txt', 'marina/b.txt', 'pier/a.txt', 'pier/b.txt', 'pier/pier.txt', 'plan.md']);
    expect(fs.readFileSync(`${dest}/marina/b.txt`, 'utf8')).toBe('b edited by the task\n');
    expect(git(`${dest}/pier`, ['rev-parse', 'HEAD'])).toBe(git(plugin, ['rev-parse', 'HEAD']));
    // What rode and what stayed is said.
    const said = res.moved!.join('\n');
    expect(said).toContain(`${home} -> ${dest}/cloud-home-files: only the 1 file this task wrote there (notes/own.md)`);
    expect(said).toMatch(/: not copied \(a home, system or temp folder.*only what this task's record says it wrote there\. Every other file there stayed\./);
    expect(said).toMatch(/1 file this task changed in .* did not ride \(notes\/gone\.md\)/);
    expect(said).toMatch(/3 files this task changed under dot folders of .* \(cfg\/b\.txt, \.config\/tool\.toml, \.open-walnut\/memory\/note\.md\) stayed on the old host/);
    expect(said).toMatch(/1 file this task changed in \/work\/elsewhere stayed on the old host: the folder is gone/);
    // The home is as it was but for the checkout's own file, which moved.
    expect(fs.readFileSync(path.join(home, 'notes', 'own.md'), 'utf8')).toBe('the task\'s note\n');
    expect(fs.readFileSync(path.join(repo, 'foreign.txt'), 'utf8')).toBe('FOREIGN untracked\n');
    expect(git(repo, ['status', '--porcelain'])).toBe('?? foreign.txt');
    expect(fs.readFileSync(path.join(dots, 'b.txt'), 'utf8')).toBe('live setting\n');
    expect(fs.readFileSync(path.join(plugin, 'b.txt'), 'utf8')).toBe('live plugin edit\n');
    expect(fs.readFileSync(`${dest}/pier/b.txt`, 'utf8')).toBe('live plugin edit\n');
  }, 120_000);

  it('a session that ran in a home folder moves from a host whose daemon is older: its files stay and are named, never the home packed', async () => {
    __setHostProbeForTesting(async () => ({ reachable: true }));
    const { task } = await addTask({ title: 'Count the boats', project: 'Marina' } as never);
    const home = W.homes.cloud;
    write(path.join(home, 'notes', 'own.md'), 'the task\'s note\n');
    W.lacks = ['task-move-own-v1'];
    W.changes = [{ repoRoot: home, label: 'home', kind: 'cwd', files: [{ relPath: 'notes/own.md', filePath: path.join(home, 'notes', 'own.md'), status: 'modified', before: '', after: 'x' }] }];
    await createSessionRecord('home-sid', task.id, 'Marina', home);
    await updateSessionRecord('home-sid', { host: 'cloud', process_status: 'idle', messageCount: 4 } as never);
    W.history['home-sid'] = [{ role: 'user', text: 'Count them', timestamp: '2026-10-31T04:00:00Z' }];
    const res = await requestEngineSwitch({ taskId: task.id, engine: 'claude', host: '__local__', message: 'Carry on.', source: 'test' });
    expect(res).toMatchObject({ state: 'done', host: '__local__' });
    expect(res.moved!.join('\n')).toMatch(/1 file this task wrote in .* \(notes\/own\.md\) stayed on the old host: its Walnut server is too old/);
    // Only the look at what the folder is ever asked for a pack of it.
    expect(W.packs.filter((p) => p.cwd === home)).toHaveLength(1);
    expect(fs.existsSync(`${W.homes.__local__}/tasks/${task.id}/cloud-home-files`)).toBe(false);
  }, 120_000);

  it('a session that ran in a home folder moves when what it wrote there cannot be read, and says so', async () => {
    __setHostProbeForTesting(async () => ({ reachable: true }));
    const { task } = await addTask({ title: 'Read the tide table', project: 'Marina' } as never);
    write(path.join(W.homes.cloud, 'notes', 'foreign.md'), 'FOREIGN note\n');
    await createSessionRecord('home-sid', task.id, 'Marina', W.homes.cloud);
    await updateSessionRecord('home-sid', { host: 'cloud', process_status: 'idle', messageCount: 4 } as never);
    W.history['home-sid'] = [{ role: 'user', text: 'Read it', timestamp: '2026-10-31T04:00:00Z' }];
    W.changesFail = true;
    const res = await requestEngineSwitch({ taskId: task.id, engine: 'claude', host: '__local__', message: 'Carry on.', source: 'test' });
    expect(res).toMatchObject({ state: 'done', host: '__local__' });
    expect(res.moved!.join('\n')).toMatch(/Which files this task wrote in .* could not be read: any it wrote there stayed on the old host/);
    expect(fs.readdirSync(`${W.homes.__local__}/tasks/${task.id}`).filter((x) => x !== TASK_DIR_MARKER)).toEqual([]);
  }, 120_000);

  it('a session that changed two files of a shared checkout carries exactly those two', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    write(path.join(shared, 'b.txt'), 'b edited by the task\n');
    write(path.join(shared, 'own.txt'), 'the task\'s new file\n');
    W.changes = [{ repoRoot: shared, label: 'marina', kind: 'cwd', files: [
      { relPath: 'b.txt', filePath: path.join(shared, 'b.txt'), status: 'modified', before: 'b1\n', after: 'b edited by the task\n', ops: 1, partial: false },
      { relPath: 'own.txt', filePath: path.join(shared, 'own.txt'), status: 'added', before: '', after: 'the task\'s new file\n', ops: 1, partial: false },
    ] }];

    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });

    const dest = `${W.homes.cloud}/tasks/${taskId}/marina`;
    expect(res).toMatchObject({ state: 'done', host: 'cloud' });
    expect(W.starts[0]).toMatchObject({ cwd: dest });
    expect(fs.readFileSync(`${dest}/b.txt`, 'utf8')).toBe('b edited by the task\n');
    expect(fs.readFileSync(`${dest}/own.txt`, 'utf8')).toBe('the task\'s new file\n');
    // Not another writer's edit or file.
    expect(fs.readFileSync(`${dest}/a.txt`, 'utf8')).toBe('a1\n');
    expect(fs.existsSync(`${dest}/foreign.txt`)).toBe(false);
    const changed = [...git(dest, ['diff', '--name-only', 'HEAD']).split('\n'), ...git(dest, ['ls-files', '--others', '--exclude-standard']).split('\n')].filter(Boolean)
    expect(changed.sort()).toEqual(['b.txt', 'own.txt']);
  }, 120_000);

  it('a carried repository whose target holds a recent commit of it bundles only what follows that commit', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    // The shared main moves on by three commits no remote has; the cloud's checkout follows it.
    for (const i of [1, 2, 3]) {
      write(path.join(shared, `c${i}.txt`), `shared ${i}\n`);
      git(shared, ['add', `c${i}.txt`]);
      git(shared, ['commit', '-q', '-m', `shared commit ${i}`]);
    }
    git(targetBase, ['fetch', '-q', shared, 'main']);
    git(targetBase, ['reset', '-q', '--hard', 'FETCH_HEAD']);
    const sharedHead = git(shared, ['rev-parse', 'HEAD']);
    // The task's clone builds its own commit on that main.
    git(clone, ['stash', '-q', '--include-untracked']);
    git(clone, ['fetch', '-q', 'origin']);
    git(clone, ['rebase', '-q', 'origin/main']);
    git(clone, ['stash', 'pop', '-q']);
    const head = git(clone, ['rev-parse', 'HEAD']);

    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });

    expect(res).toMatchObject({ state: 'done', host: 'cloud' });
    const dest = `${W.homes.cloud}/tasks/${taskId}/marina`;
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(head);
    expect(fs.readFileSync(`${dest}/c3.txt`, 'utf8')).toBe('shared 3\n');
    // One commit rode, on the cloud's own commit; from the remote's base it would have been four.
    expect(res.moved!.join('\n')).toContain('1 commit no remote has');
    // The bundle the move shipped needs only the target's own commit: one prerequisite, sharedHead.
    expect(W.bundles).toHaveLength(1)
    expect(W.bundles[0]).toContain(head)
    expect(bundlePrereqs()).toEqual([sharedHead])
  }, 120_000);

  it('a shared checkout whose session changes cannot be read stops the move while files there changed, and moves when none did', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    W.changesFail = true;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }))
      .rejects.toThrow(/could not be read in time, and 2 files changed there \((a\.txt, foreign\.txt|foreign\.txt, a\.txt)\): nothing moved, so none of it is lost\. Try the move again/);
    expect(W.starts).toHaveLength(0);
    expect((await getTask(taskId)).session_ids ?? []).toContain('mac-sid');
    // Nothing changed there: nothing can be lost, the move goes on and says what it could not read.
    git(shared, ['checkout', '-q', '--', 'a.txt']);
    fs.rmSync(path.join(shared, 'foreign.txt'));
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    expect(res).toMatchObject({ state: 'done', host: 'cloud' });
    expect(res.moved!.join('\n')).toMatch(/: a shared checkout; which files the session changed there could not be read, and none changed there\. Nothing of it was copied/);
  }, 120_000);

  it('a session\'s own branch in a shared checkout, ahead of its main, rides with its commits (made by command)', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    git(shared, ['stash', '-q', '--include-untracked']);
    git(shared, ['checkout', '-q', '-b', 'fix/parser']);
    for (const i of [1, 2]) {
      write(path.join(shared, `fix${i}.txt`), `fix ${i}\n`);
      git(shared, ['add', `fix${i}.txt`]);
      git(shared, ['commit', '-q', '-m', `fix ${i}`]);
    }
    git(shared, ['stash', 'pop', '-q']);
    // The session committed by command: its edit tools' record names no file.
    W.changes = [];

    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });

    expect(res).toMatchObject({ state: 'done', host: 'cloud' });
    const dest = `${W.homes.cloud}/tasks/${taskId}/marina`;
    expect(W.starts[0]).toMatchObject({ cwd: dest });
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(git(shared, ['rev-parse', 'HEAD']));
    expect(git(dest, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('fix/parser');
    expect(fs.readFileSync(`${dest}/fix2.txt`, 'utf8')).toBe('fix 2\n');
    // Never another writer's work in progress.
    expect(fs.readFileSync(`${dest}/a.txt`, 'utf8')).toBe('a1\n');
    expect(fs.existsSync(`${dest}/foreign.txt`)).toBe(false);
    const said = res.moved!.join('\n');
    expect(said).toContain('2 commits no remote has');
    expect(said).toMatch(/the session's branch fix\/parser rode with its 2 commits past main/);
  }, 120_000);

  it('the target\'s checkout under another folder name is the base, found by its URL, with no second pack', async () => {
    const { taskId, clone: first } = await taskInSharedCheckout();
    // The task's clone and the cloud's checkout have different names, neither the URL's (a Mac's
    // walnut against a dev host's open-walnut): only the URL ties them.
    const clone = path.join(path.dirname(first), 'parser-work');
    fs.renameSync(first, clone);
    // The cloud keeps its checkout of marina as open-marina; it follows the shared main.
    const renamed = path.join(path.dirname(targetBase), 'open-marina');
    fs.renameSync(targetBase, renamed);
    await recordRepoPath('cloud', repoKey(URL, 'marina'), renamed);
    for (const i of [1, 2, 3]) {
      write(path.join(shared, `c${i}.txt`), `shared ${i}\n`);
      git(shared, ['add', `c${i}.txt`]);
      git(shared, ['commit', '-q', '-m', `shared commit ${i}`]);
    }
    git(renamed, ['fetch', '-q', shared, 'main']);
    git(renamed, ['reset', '-q', '--hard', 'FETCH_HEAD']);
    const sharedHead = git(shared, ['rev-parse', 'HEAD']);
    git(clone, ['stash', '-q', '--include-untracked']);
    git(clone, ['fetch', '-q', 'origin']);
    git(clone, ['rebase', '-q', 'origin/main']);
    git(clone, ['stash', 'pop', '-q']);
    const head = git(clone, ['rev-parse', 'HEAD']);

    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });

    expect(res).toMatchObject({ state: 'done', host: 'cloud' });
    const dest = `${W.homes.cloud}/tasks/${taskId}/parser-work`;
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(head);
    expect(res.moved!.join('\n')).toContain('1 commit no remote has');
    expect(fs.readFileSync(`${dest}/.git/objects/info/alternates`, 'utf8').trim()).toBe(`${renamed}/.git/objects`);
    // A look at what the clone is, then one pack based on the cloud's commit: never a second one.
    expect(W.packs.filter((p) => p.cwd === clone)).toEqual([{ cwd: clone, haves: false, noBundle: true }, { cwd: clone, haves: true, noBundle: false }]);
    expect(bundlePrereqs()).toEqual([sharedHead]);
  }, 120_000);

  it('placement: a first start on an overloaded Mac goes to the cloud host, in the task directory, from the cloud\'s own checkout', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    const now = new Date().toISOString();
    const GB = 1024 ** 3;
    __setHostLoadProberForTesting(async (host) => (host === '__local__'
      ? { cpus: 14, load: [600, 500, 400], cpuBusy: 0.6, memTotalBytes: 48 * GB, memAvailBytes: 2 * GB, diskPath: '/', diskFreeBytes: 20 * GB, diskTotalBytes: 1000 * GB, at: now }
      : { cpus: 48, load: [3, 3, 3], cpuBusy: 0.05, memTotalBytes: 192 * GB, memAvailBytes: 150 * GB, diskPath: '/', diskFreeBytes: 2000 * GB, diskTotalBytes: 3000 * GB, at: now }));
    try {
      const task = await getTask(taskId);
      // Walnut picks only a host it has seen able to start Claude Code (2026-11-05).
      for (const [claude, why] of [[null, 'not checked'], [{ found: false }, 'missing'], [{ auth: 'not-logged-in' }, 'signed out'], [{ auth: 'unknown' }, 'sign-in unknown']] as const) {
        if (claude) cloudClaude(claude); else clearHostReadiness('cloud');
        const stays = { host: '', cwd: shared, message: 'x' };
        const kept = await placeStartByLoad(task, {}, stays, 'claude');
        expect(kept, why).toMatchObject({ host: '', moved: false });
        expect(kept!.reason, why).toMatch(/; cloud has room but \S/);
        expect(stays, why).toEqual({ host: '', cwd: shared, message: 'x' });
      }
      cloudClaude({});
      // A folder the launch carries that is no repository cannot be set up elsewhere, so the start
      // stays, whatever the task's words are about.
      const researchId = (await addTask({ title: 'Read release mail', project: task.project })).task.id;
      const research = { ...task, id: researchId, cwd: undefined, title: 'Read release mail', description: 'Research the release. It deploys on the Mac later.' };
      const notesDir = `${W.homes.__local__}/notes`;
      fs.mkdirSync(notesDir, { recursive: true });
      const inherited = { host: '', cwd: notesDir, message: 'Read the release mail.' };
      expect(await placeStartByLoad(research, {}, inherited, 'claude')).toMatchObject({ host: '', moved: false });
      expect(inherited).toEqual({ host: '', cwd: notesDir, message: 'Read the release mail.' });
      // Review round 3: the slot on the target is taken before anything is set up there, so a
      // full target leaves nothing behind (each refused try once made a new clone). Moved for
      // load, the start then stays where it was, over a cap but with room (review round 4).
      const full = { host: '', cwd: shared, message: 'x' };
      const stayed = await placeStartByLoad(task, {}, full, 'claude', {
        admit: async (host) => { throw new HostsFullError('full', { taskId, host, reason: 'all 24 slots taken' }); },
      });
      expect(stayed).toMatchObject({ host: '', moved: false });
      expect(stayed!.reason).toMatch(/, but cloud filled up first; it stays$/);
      expect(fs.existsSync(`${W.homes.cloud}/tasks/${taskId}`)).toBe(false);
      expect(full).toMatchObject({ host: '', cwd: shared });
      const admitted: string[] = [];
      let released = 0;
      const launch = { host: '', cwd: shared, message: 'Make the parser faster.' };
      const placed = await placeStartByLoad(task, {}, launch, 'claude', {
        admit: async (host) => { admitted.push(host); return () => { released++; }; },
      });
      expect(admitted).toEqual(['cloud']);
      expect(released).toBe(0);
      const dest = `${W.homes.cloud}/tasks/${taskId}/marina`;
      expect(placed).toMatchObject({ host: 'cloud', moved: true, from: '__local__', cwd: dest, setUp: true });
      expect(placed!.reason).toMatch(/^this Mac is overloaded \(load 600 on 14 CPUs/);
      expect(launch).toMatchObject({ host: 'cloud', cwd: dest });
      expect(launch.message).toContain('Walnut placed this task on cloud: this Mac is overloaded');
      expect(launch.message.trimEnd().endsWith('Make the parser faster.')).toBe(true);
      // The committed state only: none of the shared checkout's work in progress.
      expect(fs.readFileSync(`${dest}/a.txt`, 'utf8')).toBe('a1\n');
      expect(fs.existsSync(`${dest}/foreign.txt`)).toBe(false);
      expect(git(dest, ['rev-parse', 'HEAD'])).toBe(git(shared, ['rev-parse', 'HEAD']));
      expect(fs.readFileSync(`${dest}/.git/objects/info/alternates`, 'utf8').trim()).toBe(`${targetBase}/.git/objects`);

      // A start that names its host, or work tagged Mac-only, is never placed.
      expect(await placeStartByLoad(task, { host: '' }, { host: '', cwd: shared, message: 'x' }, 'claude')).toBeNull();
      const ios = await placeStartByLoad({ ...task, title: 'Fix the share sheet', tags: ['mac-only'] }, {}, { host: '', cwd: shared, message: 'x' }, 'claude');
      expect(ios).toMatchObject({ host: '', moved: false });
      // A task with an isolated workspace runs in it.
      expect(await placeStartByLoad({ ...task, workspace: { state: 'preparing' } as never }, {}, { host: '', cwd: shared, message: 'x' }, 'claude')).toBeNull();
      // Setting up past the budget: the start stays where it was, untouched.
      process.env.WALNUT_PLACE_SETUP_MS = '1';
      try {
        const late = { host: '', cwd: shared, message: 'x' };
        const slow = await placeStartByLoad(task, {}, late, 'claude');
        // The choice, the read of the folder or the setup ran out of the budget: no move.
        if (slow) {
          expect(slow).toMatchObject({ host: '', moved: false });
          expect(slow.reason).toMatch(/(could not be prepared there in time; it stays|no other host has room)$/);
        }
        expect(late).toEqual({ host: '', cwd: shared, message: 'x' });
      } finally {
        process.env.WALNUT_PLACE_SETUP_MS = PLACE_SETUP_MS;
      }
    } finally {
      __setHostLoadProberForTesting(null);
    }
  }, 120_000);

  it('placement: a first start in a shared checkout ahead of every remote carries only what the cloud\'s checkout lacks (2026-11-12)', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    // The shared main is three commits past every remote; the cloud's checkout holds two of them.
    for (const i of [1, 2, 3]) {
      write(path.join(shared, `c${i}.txt`), `shared ${i}\n`);
      git(shared, ['add', `c${i}.txt`]);
      git(shared, ['commit', '-q', '-m', `shared commit ${i}`]);
    }
    const cloudHas = git(shared, ['rev-parse', 'HEAD~1']);
    git(targetBase, ['fetch', '-q', shared, 'main']);
    git(targetBase, ['reset', '-q', '--hard', cloudHas]);
    const now = new Date().toISOString();
    const GB = 1024 ** 3;
    __setHostLoadProberForTesting(async (host) => (host === '__local__'
      ? { cpus: 14, load: [600, 500, 400], cpuBusy: 0.6, memTotalBytes: 48 * GB, memAvailBytes: 2 * GB, diskPath: '/', diskFreeBytes: 20 * GB, diskTotalBytes: 1000 * GB, at: now }
      : { cpus: 48, load: [3, 3, 3], cpuBusy: 0.05, memTotalBytes: 192 * GB, memAvailBytes: 150 * GB, diskPath: '/', diskFreeBytes: 2000 * GB, diskTotalBytes: 3000 * GB, at: now }));
    cloudClaude({});
    try {
      const launch = { host: '', cwd: shared, message: 'Make the parser faster.' };
      const placed = await placeStartByLoad(await getTask(taskId), {}, launch, 'claude');
      const dest = `${W.homes.cloud}/tasks/${taskId}/marina`;
      expect(placed).toMatchObject({ host: 'cloud', moved: true, cwd: dest, setUp: true });
      expect(git(dest, ['rev-parse', 'HEAD'])).toBe(git(shared, ['rev-parse', 'HEAD']));
      // The probe carried no commit; the one pack after the choice is based on the cloud's commit.
      expect(W.packs.map((p) => [p.haves, p.noBundle])).toEqual([[false, true], [true, false]]);
      expect(bundlePrereqs()).toEqual([cloudHas]);
    } finally {
      __setHostLoadProberForTesting(null);
    }
  }, 120_000);

  it('placement: the files a task names choose its host first (2026-11-05: a brief on clouddev, the task sent to a Mac without it)', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    const now = new Date().toISOString();
    const GB = 1024 ** 3;
    // Setting the prober drops the 15 s load cache, so each change of the Mac's load is read.
    const macAt = (macLoad: number) => __setHostLoadProberForTesting(async (host) => (host === '__local__'
      ? { cpus: 14, load: [macLoad, 4, 4], cpuBusy: 0.2, memTotalBytes: 48 * GB, memAvailBytes: 20 * GB, diskPath: '/', diskFreeBytes: 200 * GB, diskTotalBytes: 1000 * GB, at: now }
      : { cpus: 48, load: [3, 3, 3], cpuBusy: 0.05, memTotalBytes: 192 * GB, memAvailBytes: 150 * GB, diskPath: '/', diskFreeBytes: 2000 * GB, diskTotalBytes: 3000 * GB, at: now }));
    macAt(4);
    cloudClaude();
    try {
      const task = await getTask(taskId);
      const brief = `${W.homes.cloud}/.local/state/open-walnut/tasks/parent-task/review-brief-codex.md`;
      write(brief, '# brief\n');
      const reviewer = { ...task, title: 'Review notes inline images', description: `You are a fresh reviewer. Read the brief at ${brief} and follow it exactly.` };
      const dest = `${W.homes.cloud}/tasks/${taskId}/marina`;
      // A move records its clone as cloud's checkout; each case starts from cloud's own again.
      const clearCloud = async () => {
        fs.rmSync(`${W.homes.cloud}/tasks/${taskId}`, { recursive: true, force: true });
        await recordRepoPath('cloud', repoKey(URL, 'marina'), targetBase);
      };

      // The Mac has room but not the brief: the start goes to cloud, set up from its checkout.
      const launch = { host: '', cwd: shared, message: reviewer.description };
      const placed = await placeStartByLoad(reviewer, {}, launch, 'claude');
      expect(placed).toMatchObject({ host: 'cloud', moved: true, from: '__local__', cwd: dest, setUp: true });
      expect(placed!.reason).toBe(`this Mac does not have ${brief}, which the task names; cloud has it (load 3 on 48 CPUs, 0 of 24 sessions in a turn)`);
      expect(launch.message).toContain(`Walnut placed this task on cloud: this Mac does not have ${brief}`);
      expect(launch.message.trimEnd().endsWith('follow it exactly.')).toBe(true);
      await clearCloud();

      // The checks before the set-up used up the shared budget (2026-11-07, live: clouddev at
      // load 80 had the brief, the set-up ran out of time, and the task started without it):
      // a move for its files sets the repository up in a window of its own.
      // The slot is taken after the choice and before the set-up: a slow admission spends the rest.
      const slowAdmit = async () => { await new Promise((r) => setTimeout(r, loadScaled(8_500))); return () => {}; };
      process.env.WALNUT_PLACE_SETUP_MS = String(loadScaled(8_000));
      try {
        const late = { host: '', cwd: shared, message: reviewer.description };
        expect(await placeStartByLoad(reviewer, {}, late, 'claude', { admit: slowAdmit })).toMatchObject({ host: 'cloud', moved: true, cwd: dest, setUp: true });
        expect(late).toMatchObject({ host: 'cloud', cwd: dest });
      } finally {
        process.env.WALNUT_PLACE_SETUP_MS = PLACE_SETUP_MS;
      }
      await clearCloud();

      // A task in its own directory (no project folder) gets a new one of its own there.
      const ownDir = `${W.homes.__local__}/tasks/${taskId}`;
      fs.mkdirSync(ownDir, { recursive: true });
      const own = { host: '', cwd: ownDir, message: 'x' };
      expect(await placeStartByLoad(reviewer, {}, own, 'claude')).toMatchObject({ host: 'cloud', moved: true, cwd: `${W.homes.cloud}/tasks/${taskId}` });
      expect(own).toMatchObject({ host: 'cloud', cwd: `${W.homes.cloud}/tasks/${taskId}` });
      expect(own.message).toMatch(/^Walnut placed this task on cloud: this Mac does not have /);
      await clearCloud();

      // Moved for load, a task's own directory goes only while it holds nothing: a brief written
      // there and read by a relative path would stay behind.
      macAt(600);
      write(path.join(ownDir, 'brief.md'), 'Read me.\n');
      const kept = { host: '', cwd: ownDir, message: 'Read ./brief.md and do it.' };
      expect(await placeStartByLoad(task, {}, kept, 'claude')).toMatchObject({ host: '', moved: false });
      expect(kept).toMatchObject({ host: '', cwd: ownDir });
      // For its files too: the files in its own directory would stay.
      const forFiles = { host: '', cwd: ownDir, message: 'x' };
      expect(await placeStartByLoad(reviewer, {}, forFiles, 'claude')).toMatchObject({ host: '', moved: false });
      fs.rmSync(path.join(ownDir, 'brief.md'));
      // More files named than placement checks: the start stays where it is.
      const crowd = Array.from({ length: 13 }, (_, i) => `/data/set/f${i}.md`).join(' ');
      expect(await placeStartByLoad({ ...task, description: crowd }, {}, { host: '', cwd: shared, message: 'x' }, 'claude')).toBeNull();
      const empty = { host: '', cwd: ownDir, message: 'Make the parser faster.' };
      expect(await placeStartByLoad(task, {}, empty, 'claude')).toMatchObject({ host: 'cloud', moved: true, cwd: `${W.homes.cloud}/tasks/${taskId}` });
      await clearCloud();
      // On a Mac leader the marker every task directory carries counts as a file, exactly as before
      // (review round 2: only a move to a Mac from a server that is no Mac passes over it).
      macAt(600);
      write(path.join(ownDir, TASK_DIR_MARKER), '{"taskId":"x"}\n');
      const marked = { host: '', cwd: ownDir, message: 'Make the parser faster.' };
      const keptMarked = await placeStartByLoad(task, {}, marked, 'claude');
      expect(keptMarked).toMatchObject({ host: '', moved: false });
      expect(marked).toMatchObject({ host: '', cwd: ownDir, message: 'Make the parser faster.' });
      fs.rmSync(path.join(ownDir, TASK_DIR_MARKER));

      // The Mac overloaded and the named file only on the Mac: the start stays with its file.
      macAt(600);
      const macNote = `${W.homes.__local__}/notes/plan.md`;
      write(macNote, '# plan\n');
      const stays = await placeStartByLoad({ ...task, description: `Follow ${macNote}.` }, {}, { host: '', cwd: shared, message: 'x' }, 'claude');
      expect(stays).toMatchObject({ host: '', moved: false });
      expect(stays!.reason).toMatch(/^this Mac is overloaded .*, and no other host has room$/);

      // The files it names in the folder it works in ride as they are now (an untracked
      // brief there too, review round 1); the checkout's other work does not; a path no
      // host has asks for nothing.
      write(path.join(shared, 'notes', 'brief.md'), 'the brief, untracked\n');
      const named = { ...task, description: `Read ${shared}/notes/brief.md, edit ${shared}/a.txt and write /nowhere/at/all/new.md.` };
      const carriedLaunch = { host: '', cwd: shared, message: 'x' };
      const carried = await placeStartByLoad(named, {}, carriedLaunch, 'claude');
      expect(carried, carried?.reason).toMatchObject({ host: 'cloud', moved: true, setUp: true });
      expect(fs.readFileSync(`${dest}/notes/brief.md`, 'utf8')).toBe('the brief, untracked\n');
      expect(fs.readFileSync(`${dest}/a.txt`, 'utf8')).toBe('FOREIGN edit\n');
      expect(fs.existsSync(`${dest}/foreign.txt`)).toBe(false);
      expect(carriedLaunch.message).toContain('and the files this task names in it as they are now');
      expect(carriedLaunch.message).toContain(`${shared}/notes/brief.md is ${dest}/notes/brief.md`);
      await clearCloud();

      // Tracked once, deleted and ignored since, then written again: not in HEAD, so left behind.
      write(path.join(shared, 'old-brief.md'), 'v1\n');
      git(shared, ['add', 'old-brief.md']);
      git(shared, ['commit', '-q', '-m', 'old brief']);
      git(shared, ['rm', '-q', 'old-brief.md']);
      git(shared, ['commit', '-q', '-m', 'drop it']);
      fs.appendFileSync(path.join(shared, '.git', 'info', 'exclude'), 'old-brief.md\n');
      write(path.join(shared, 'old-brief.md'), 'v2, ignored\n');
      const reborn = await placeStartByLoad({ ...task, description: `Read ${shared}/old-brief.md.` }, {}, { host: '', cwd: shared, message: 'x' }, 'claude');
      expect(reborn).toMatchObject({ host: '', moved: false });

      // The folder spelled through a symlink: its untracked brief still rides.
      const alias = path.join(W.root, 'world', 'mac-alias');
      fs.rmSync(alias, { force: true });
      fs.symlinkSync(shared, alias);
      write(path.join(shared, 'alias-brief.md'), 'through the alias\n');
      const viaAlias = await placeStartByLoad({ ...task, description: `Read ${alias}/alias-brief.md.` }, {}, { host: '', cwd: alias, message: 'x' }, 'claude');
      expect(viaAlias, viaAlias?.reason).toMatchObject({ host: 'cloud', moved: true, setUp: true });
      expect(fs.readFileSync(`${dest}/alias-brief.md`, 'utf8')).toBe('through the alias\n');
      await clearCloud();

      // A named file git ignores, or a named folder, would not ride: no move for load.
      fs.appendFileSync(path.join(shared, '.git', 'info', 'exclude'), 'review-assets/\n');
      write(path.join(shared, 'review-assets', 'brief.md'), 'ignored brief\n');
      for (const left of [`${shared}/review-assets/brief.md`, `${shared}/notes`]) {
        const kept = await placeStartByLoad({ ...task, description: `Read ${left}.` }, {}, { host: '', cwd: shared, message: 'x' }, 'claude');
        expect(kept, left).toMatchObject({ host: '', moved: false });
        // It names the host that has room and why the work cannot go there.
        expect(kept!.reason).toContain(`cloud has room but ${left}, which the task names, would not move with its repository`);
      }

      // A tracked folder, and the folder it works in, ride with the committed state (review round 2).
      write(path.join(shared, 'web', 'index.ts'), 'x\n');
      git(shared, ['add', 'web/index.ts']);
      git(shared, ['commit', '-q', '-m', 'web']);
      const folders = await placeStartByLoad({ ...task, description: `Work in ${shared}/web; your cwd is ${shared}.` }, {}, { host: '', cwd: shared, message: 'x' }, 'claude');
      expect(folders, folders?.reason).toMatchObject({ host: 'cloud', moved: true });
      await clearCloud();

      // For load, a host with no checkout of the repository is no place to go.
      fs.rmSync(targetBase, { recursive: true, force: true });
      const noCheckout = await placeStartByLoad(task, {}, { host: '', cwd: shared, message: 'x' }, 'claude');
      expect(noCheckout).toMatchObject({ host: '', moved: false });
      expect(noCheckout!.reason).toContain('cloud has room but it has no checkout of ');

      // For its files it still goes, and the session clones the repository first.
      macAt(4);
      const cloneFirst = { host: '', cwd: shared, message: 'x' };
      expect(await placeStartByLoad(reviewer, {}, cloneFirst, 'claude')).toMatchObject({ host: 'cloud', moved: true, setUp: false });
      expect(cloneFirst.message).toContain('Set the repository up first');
    } finally {
      __setHostLoadProberForTesting(null);
      clearHostReadiness('cloud');
    }
  }, 120_000);

  it('a repository with no remote moves whole, its shell edit included (2026-11-01: both were left behind)', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    const notes = path.join(W.root, 'mac-workplace', 'notes');
    fs.mkdirSync(notes, { recursive: true });
    git(notes, ['init', '-q']);
    write(path.join(notes, 'n.txt'), 'n1\n');
    write(path.join(notes, 'other.txt'), 'o1\n');
    git(notes, ['add', '-A']);
    git(notes, ['commit', '-q', '-m', 'notes']);
    const head = git(notes, ['rev-parse', 'HEAD']);
    // The session ran `sed -i` on n.txt; someone else edited other.txt.
    write(path.join(notes, 'n.txt'), 'n2 by sed\n');
    write(path.join(notes, 'other.txt'), 'FOREIGN\n');
    await updateSessionRecord(sid, { cwd: notes } as never);
    W.changes = [{ repoRoot: notes, label: 'notes', kind: 'cwd', files: [{ relPath: 'n.txt', filePath: path.join(notes, 'n.txt'), status: 'modified', before: 'n1\n', after: 'n2 by sed\n', ops: 1, partial: true }] }];

    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });

    const dest = `${W.homes.cloud}/tasks/${taskId}/notes`;
    expect(res).toMatchObject({ state: 'done', host: 'cloud' });
    expect(W.starts[0]).toMatchObject({ cwd: dest });
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(head);
    expect(fs.readFileSync(`${dest}/n.txt`, 'utf8')).toBe('n2 by sed\n');
    expect(fs.readFileSync(`${dest}/other.txt`, 'utf8')).toBe('o1\n');
    // A shell rewrite has no recorded start, so the old copy keeps it.
    expect(fs.readFileSync(path.join(notes, 'n.txt'), 'utf8')).toBe('n2 by sed\n');
  }, 120_000);

  it('a piece the target could not set up starts the session in the task directory, with the steps to do it', async () => {
    const { taskId } = await taskInSharedCheckout();
    W.failApply = true;
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    const destTaskDir = `${W.homes.cloud}/tasks/${taskId}`;
    expect(res).toMatchObject({ state: 'done', host: 'cloud' });
    expect(W.starts[0]).toMatchObject({ cwd: destTaskDir });
    expect(fs.existsSync(destTaskDir)).toBe(true);
    expect(String(W.starts[0].message)).toContain(`mkdir -p ${destTaskDir}/marina`);
    // Its steps read the packs on the new host, so those stay, past any sweep while the task is open.
    expect((await moveFiles('cloud', res.switchId)).filter((f) => f.endsWith('meta.json'))).toHaveLength(2);
    const { moveFilesOn } = await import('../../../src/core/transfer/pack-cleanup.js');
    const now = await getTask(taskId);
    expect([moveFilesOn(now.engine_switch!, now, 'cloud'), moveFilesOn(now.engine_switch!, now, '__local__')]).toEqual(['waiting', undefined]);
  }, 120_000);

  it('a failed start puts the task back on its host; the copy stays for a retry', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    // Its own file in the shared checkout stays there: only a finished move clears it.
    write(path.join(shared, 'own.txt'), 'the task\'s edit\n');
    W.changes = [{ repoRoot: shared, label: 'marina', kind: 'cwd', files: [{ relPath: 'own.txt' }] }];
    W.failStart = true;
    // The old session was stopped for the move before the start failed, then put back: the refusal and the record say so.
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }))
      .rejects.toMatchObject({ code: 'start_failed', message: expect.stringContaining('The task stays on this Mac'), oldStopped: true });
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    const old = await getSessionByClaudeId(sid);
    expect(old?.archived).toBeFalsy();
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', move: true, old_stopped: true });
    expect(fs.readFileSync(path.join(shared, 'own.txt'), 'utf8')).toBe('the task\'s edit\n');
  }, 120_000);

  it('a move that fails after its asker was answered tells the asker, with the message it had sent; Walnut\'s own handoff words are not called its message', async () => {
    const { task: lead } = await addTask({ title: 'Parser lead', project: 'Marina', cwd: '/work' } as never);
    await createSessionRecord('lead-sid', lead.id, 'Marina', '/work');
    await linkSession(lead.id, 'lead-sid');
    const { taskId, sid } = await taskInSharedCheckout();
    const inbox = async () => ((await getStore()).queues['lead-sid'] ?? []).map((r) => r.message);
    W.failStart = true;
    for (const [i, source] of ['api-agent', 'task-move'].entries()) {
      const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Run the browser tests there.', source, callerSid: 'lead-sid', detach: true });
      expect(res.state).toBe('switching');
      await vi.waitFor(async () => expect(await inbox()).toHaveLength(i + 1), { timeout: loadScaled(60_000), interval: 50 });
    }
    const [typed, handoff] = await inbox();
    expect(typed).toContain('outcome="move-failed"');
    expect(typed).toMatch(/^The move of .* to cloud, which you asked for, did not happen: .+\. It is still on this Mac\. The message you sent with it reached nobody: "Run the browser tests there\."$/m);
    expect(handoff).toContain('outcome="move-failed"');
    expect(handoff).not.toContain('reached nobody');
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
  }, 180_000);

  it('a move refused for want of the engine\'s sign-in on the target says so, names the host, and still says where the copy stays', async () => {
    const { EngineSignInRequiredError } = await import('../../../src/providers/delivery-failure.js');
    const { QuickStartError } = await import('../../../src/core/sessions/quick-start.js');
    const { notSignedInSentence, parseNotSignedIn } = await import('../../../src/core/agents/engine-sign-in-words.js');
    const { taskId, sid } = await taskInSharedCheckout();
    const words = notSignedInSentence('antigravity', 'cloud');
    W.failStart = true;
    W.failWith = Object.assign(new QuickStartError(`Task ${taskId} could not start: ${words}`, 502), {
      cause: new EngineSignInRequiredError(words, 'antigravity', 'cloud', 'cloud'),
    });
    const refused = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }).catch((e: unknown) => e);
    expect(refused).toMatchObject({ status: 409, code: 'sign_in_required', detail: { signIn: { engine: 'antigravity', host: 'cloud', hostName: 'cloud' } } });
    expect(String((refused as Error).message)).toMatch(/^Antigravity is not signed in on cloud\. Open Settings to sign in\. The task stays on this Mac; the copied work is kept at \//);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    const failed = (await getTask(taskId)).engine_switch;
    expect(failed).toMatchObject({ state: 'failed', move: true });
    // The chat reads it back as the sign-in, the copy's place kept in its line.
    expect(parseNotSignedIn(failed?.error)).toMatchObject({ engine: 'antigravity', hostName: 'cloud', line: expect.stringContaining('the copied work is kept at') });
  }, 120_000);

  it('a move cancelled at its very start gives back what came meanwhile', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    let look!: () => void;
    const looking = new Promise<void>((r) => { look = r; });
    let looked = false;
    __setOwnerViewForTesting(async () => { looked = true; await looking; return null; });
    const state = { id: 'es-cancelled', state: 'pending', at: new Date().toISOString(), from_session_id: sid, to: { engine: 'claude', host: 'cloud' }, move: true, by: 'human' };
    await updateTaskRaw(taskId, { engine_switch: state } as never);
    const running = runEngineSwitch(taskId, state as never).catch((e: unknown) => e);
    await vi.waitFor(() => expect(looked).toBe(true), { timeout: loadScaled(30_000), interval: 20 });
    await updateTaskRaw(taskId, { engine_switch: { ...state, state: 'failed', error: 'cancelled' } } as never);
    const row = await sendMessageToSession(sid, 'Also add a test.', { source: 'ui', taskId });
    expect(row).toMatchObject({ status: 'parked', parkedReason: MOVE_HELD_REASON });
    look();
    expect(await running).toMatchObject({ code: 'switch_cancelled' });
    expect((await getStore()).queues[sid]).toMatchObject([{ id: row.id, status: 'pending' }]);
  }, 120_000);

  // 2026-12-30: the server restarted a minute after a move; the old host still held a copy that gave the task
  // its old session, and started that session again with a message sent to the task.
  it('the old host is told its session is replaced before that session is stopped, and told again when the move fails', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    let atStop: typeof W.hostTold | null = null;
    W.onStop = async () => { atStop ??= [...W.hostTold]; };
    W.failStart = true;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' })).rejects.toThrow();
    expect(atStop).toEqual([{ sid, archived: true }]);
    expect(W.hostTold.at(-1)).toEqual({ sid, archived: false });
  }, 120_000);

  it('an old host that could not be told in time is told again once it answered the stop', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.hostKnows = [false];
    await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    await vi.waitFor(() => expect(W.hostTold.filter((t) => t.sid === sid)).toEqual([{ sid, archived: true }, { sid, archived: true }]));
  }, 120_000);

  it('a row that lands on the old session after the move goes to the new one', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    // Its send looked for the session before the move ended: the raw row still names the old one.
    const row = await enqueueMessage(sid, 'Also add a test.', { sentBy: 'person' });
    expect((await getStore()).queues[sid] ?? []).toEqual([]);
    expect((await getStore()).queues[res.sessionId!]!.filter((r) => r.id === row.id)).toMatchObject([{ status: 'pending' }]);
  }, 120_000);

  describe('a line written into the old CLI that it never read', () => {
    const NOTE = '<walnut-message kind="peer-note" from="Other task [aaaa1111]">\nMark OSPREY.\n</walnut-message>';
    const WORDS = 'Also add a test for the plover case.';
    // One clock for a test's rows: two of one moment, a millisecond apart on a busy machine, read as one after the other.
    let now: number | undefined;
    beforeEach(() => { now = undefined; });
    const at = (s: number) => new Date((now ??= Date.now()) + s * 1000).toISOString();
    const op = (operation: string, s: number, content?: string) => ({ type: 'queue-operation', operation, timestamp: at(s), ...(content === undefined ? {} : { content }) });
    const user = (text: string, s: number) => ({ type: 'user', timestamp: at(s), uuid: `u${s}`, message: { role: 'user', content: text } });
    const said = (text: string, s: number) => ({ type: 'assistant', timestamp: at(s), uuid: `a${s}`, message: { role: 'assistant', content: [{ type: 'text', text }] } });
    const CUT = '[Request interrupted by user]';
    const file = (...rows: unknown[]) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
    const all = async (words: string) => Object.entries((await getStore()).queues).flatMap(([sid, rows]) => rows.filter((r) => r.message.includes(words)).map((r) => ({ sid, id: r.id, status: r.status, sentBy: r.sentBy })));
    const move = (taskId: string, when?: 'now') => requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test', ...(when ? { when } : {}) });

    it('written by its host, on no queue of Walnut: goes to the new session, once, with its sender', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      // As a move left it: the turn under way took two lines, the next came, the stop wrote its marker after it.
      W.transcripts[sid] = file(op('enqueue', -9, 'water the garden beds'), op('dequeue', -8), user('water the garden beds', -8), said('ok', -7),
        op('enqueue', -6, NOTE), op('enqueue', -5, WORDS), user(CUT, -4));
      const res = await move(taskId);
      expect(await all('OSPREY')).toMatchObject([{ sid: res.sessionId, status: 'pending', sentBy: 'agent' }]);
      expect(await all('plover')).toMatchObject([{ sid: res.sessionId, status: 'pending', sentBy: 'person' }]);
      expect(await all('water the garden beds')).toEqual([]);
    }, 120_000);

    it('cut with the turn before it ran: goes at once and in its place, unless a person stopped the session after it', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      const { CANCELLED_UNRUN_REASON } = await import('../../../src/core/relay-fates.js');
      const row = (id: string, message: string, s: number, more = {}) => ({ id, sessionId: sid, message, status: 'pending', sentBy: 'person', enqueuedAt: at(s), ...more }) as never;
      const cut = { status: 'parked', parkedReason: CANCELLED_UNRUN_REASON, parkedAt: at(-3) };
      await mutateStore((s) => {
        s.queues[sid] = [row('qm-cut', 'Water the roses.', -6, cut), row('qm-stopped', 'Prune the hedge.', -5, { ...cut, stopFence: 'a-stop-before' }), row('qm-later', 'Then paint the fence.', -2)];
      }, true, true);
      const res = await move(taskId, 'now');
      const rows = (await getStore()).queues[res.sessionId!]!.filter((r) => r.id.startsWith('qm-'));
      expect(rows.map((r) => [r.id, r.status])).toEqual([['qm-cut', 'pending'], ['qm-stopped', 'parked'], ['qm-later', 'pending']]);
      expect(rows[0]!.parkedReason).toBeUndefined();
    }, 120_000);

    it('sent before a message that still waited: goes before it, and what the switch carries leads them both', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.transcripts[sid] = file(op('enqueue', -6, NOTE), op('enqueue', -5, WORDS), user(CUT, -4));
      await mutateStore((s) => {
        s.queues[sid] = [{ id: 'qm-later', sessionId: sid, message: 'Then paint the fence.', status: 'pending', sentBy: 'agent', enqueuedAt: at(-3) } as never];
      }, true, true);
      const res = await move(taskId, 'now');
      const rows = (await getStore()).queues[res.sessionId!]!.filter((r) => /OSPREY|plover|paint the fence/.test(r.message));
      expect(rows.map((r) => /OSPREY|plover|paint the fence/.exec(r.message)![0])).toEqual(['OSPREY', 'plover', 'paint the fence']);
      expect(rows.slice(1).map((r) => r.message)).toEqual([WORDS, 'Then paint the fence.']);
    }, 120_000);

    it.each([
      ['as it was typed', WORDS],
      ['with a notice of Walnut in front', `<walnut-message kind="notification" from="Walnut" outcome="status">\nThe board changed.\n</walnut-message>\n\n${WORDS}`],
    ])('from Walnut\'s own queue, %s: that row goes on under its own id, never a second one', async (_name, message) => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.transcripts[sid] = file(op('enqueue', -6, `A note in front.\n${message}`), user(CUT, -4));
      await mutateStore((s) => {
        s.queues[sid] = [{ id: 'qm-own', sessionId: sid, message, status: 'processing', lineUuid: '11111111-2222-4333-8444-555555555555', lineTries: 1, lineTracked: true, sentBy: 'person', enqueuedAt: at(-6) } as never];
      }, true, true);
      // The real stop sets every row aside before the CLI ends (session-stop.ts park).
      const { parkMessages, getQueue } = await import('../../../src/core/session-message-queue.js');
      const { STOP_PARKED_REASON } = await import('../../../src/core/relay-fates.js');
      W.onStop = async () => parkMessages(await getQueue(sid), STOP_PARKED_REASON, true);
      const res = await move(taskId, 'now');
      expect(await all('plover')).toMatchObject([{ sid: res.sessionId, id: 'qm-own', status: 'pending' }]);
      const row = (await getStore()).queues[res.sessionId!]!.find((r) => r.id === 'qm-own')!;
      expect([row.lineUuid, row.lineInDoubt, row.parkedReason]).toEqual([undefined, undefined, undefined]);
    }, 120_000);

    it('goes back to the old session when the move fails, once', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.transcripts[sid] = file(op('enqueue', -6, NOTE), user(CUT, -4));
      W.failStart = true;
      await expect(move(taskId)).rejects.toThrow();
      expect(await all('OSPREY')).toMatchObject([{ sid, status: 'pending' }]);
    }, 120_000);

    // A message with a picture is logged with no words at all, whoever wrote it.
    const PICTURE = '/home/sam/.open-walnut/images/1700000000000-ab12cd34.png';
    const SHOT = `[Images attached \u2014 use the Read tool to view them]\n- ${PICTURE}\n\n`;
    const mark = (id: string, s: number, text: string, delivery: string | undefined = 'ordered') => ({
      type: 'user', subtype: 'walnut-injected', walnutMessageId: id, timestamp: at(s), message: { role: 'user', content: text }, ...(delivery ? { walnutDelivery: delivery } : {}),
    });

    /** The check a move off `cloud` runs once the old session is stopped: the rows it puts on their way. */
    const offCloud = async (move = true) => {
      const { takeUnreadLines } = await import('../../../src/core/sessions/unread-lines.js');
      const old = { claudeSessionId: 'cloud-sid', host: 'cloud', cwd: '/home/sam/marina', engine: 'claude' } as never;
      const rows = await takeUnreadLines(old, { id: 'es-off-cloud', at: at(-4), ...(move ? { move } : {}) } as never, []);
      expect((await getStore()).transit?.['es-off-cloud']?.rows.map((r) => r.id)).toEqual(rows.map((r) => r.id));
      return rows;
    };

    it('a picture alone, written by its host, goes with the picture itself', async () => {
      W.transcripts['cloud-sid'] = file(op('enqueue', -5), user(CUT, -4));
      W.streams['cloud-sid'] = file(mark('m-shot', -5, SHOT));
      W.pictures[PICTURE] = Buffer.from('89504e470d0a1a0a', 'hex');
      const [row, ...more] = await offCloud();
      expect(more).toEqual([]);
      expect(row).toMatchObject({ status: 'pending', sentBy: 'person' });
      const kept = /^- (\/.+\.png)$/m.exec(row!.message)![1]!;
      expect(kept).not.toBe(PICTURE);
      expect(fs.readFileSync(kept)).toEqual(W.pictures[PICTURE]);
    });

    it('a picture that is gone from its host: the message goes, and says where the picture was', async () => {
      W.transcripts['cloud-sid'] = file(op('enqueue', -5), user(CUT, -4));
      W.streams['cloud-sid'] = file(mark('m-shot', -5, `${SHOT}${WORDS}`));
      const [row, ...more] = await offCloud();
      expect(more).toEqual([]);
      expect(row!.message).toContain(`- ${PICTURE} (could not be copied to this host: `);
      expect(row!.message).toMatch(/left at this path on cloud; no such file there any more\)/);
      expect(row!.message).toContain(WORDS);
    });

    // A message another session or Walnut sent has its envelope's line in front of the picture's block, and one line can hold several.
    it('pictures in a message with an envelope, and further down a line, go too; the one that is gone is named', async () => {
      const second = PICTURE.replace('ab12cd34', 'ef56ab78');
      const gone = PICTURE.replace('ab12cd34', '99999999');
      const wrap = (inside: string) => `<walnut-message kind="peer-note" from="Marina repairs" note="automatic">\n${inside}\n</walnut-message>`;
      W.transcripts['cloud-sid'] = file(op('enqueue', -5), user(CUT, -4));
      W.streams['cloud-sid'] = file(mark('m-shot', -5, [SHOT, SHOT.replace(PICTURE, second), SHOT.replace(PICTURE, gone)].map(wrap).join('\n\n')));
      W.pictures[PICTURE] = Buffer.from('89504e470d0a1a0a', 'hex');
      W.pictures[second] = Buffer.from('89504e470d0a1a0b', 'hex');
      const [row, ...more] = await offCloud();
      expect(more).toEqual([]);
      const kept = [...row!.message.matchAll(/^- (\/.+\.png)$/gm)].map((m) => m[1]!);
      expect(kept.map((k) => fs.readFileSync(k))).toEqual([W.pictures[PICTURE], W.pictures[second]]);
      expect(row!.message).not.toContain(PICTURE);
      expect(row!.message).toContain(`- ${gone} (could not be copied to this host: `);
      delete W.pictures[second];
    });

    it('a picture of this machine\'s own store is left for the send that takes it to the new host', async () => {
      const mine = path.join(W.root, 'own-1700000000001.png');
      fs.writeFileSync(mine, 'png');
      W.transcripts['cloud-sid'] = file(op('enqueue', -5), user(CUT, -4));
      W.streams['cloud-sid'] = file(mark('m-shot', -5, SHOT.replace(PICTURE, mine)));
      expect((await offCloud()).map((r) => r.message)).toEqual([SHOT.replace(PICTURE, mine)]);
    });

    it('a switch of engine in place leaves the picture where it is', async () => {
      W.transcripts['cloud-sid'] = file(op('enqueue', -5), user(CUT, -4));
      W.streams['cloud-sid'] = file(mark('m-shot', -5, SHOT));
      expect((await offCloud(false)).map((r) => r.message)).toEqual([SHOT]);
    });

    it.each([['marked by its host', true], ['on a host whose server marks nothing', false]])('a picture of a row in Walnut\'s own queue, %s: that row goes on, once', async (_name, marked) => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.transcripts[sid] = file(op('enqueue', -6), user(CUT, -4));
      if (marked) W.streams[sid] = file(mark('qm-own', -6, SHOT));
      await mutateStore((s) => {
        s.queues[sid] = [{ id: 'qm-own', sessionId: sid, message: SHOT, status: 'processing', sentBy: 'person', enqueuedAt: at(-6) } as never];
      }, true, true);
      const { parkMessages, getQueue } = await import('../../../src/core/session-message-queue.js');
      const { STOP_PARKED_REASON } = await import('../../../src/core/relay-fates.js');
      W.onStop = async () => parkMessages(await getQueue(sid), STOP_PARKED_REASON, true);
      const res = await move(taskId, 'now');
      expect(await all('Images attached')).toMatchObject([{ sid: res.sessionId, id: 'qm-own', status: 'pending' }]);
      expect(await all('message-not-carried')).toEqual([]);
    }, 120_000);

    // A file that is no picture is uploaded to the session's own host, and the message names it there.
    describe('a file of the host the task leaves', () => {
      const up = (id: string, name: string) => `/home/sam/.open-walnut/uploads/up-${id}/${name}`;
      const PDF = up('11111111-aaaa', 'seed plan (1).pdf');
      const STILL = up('22222222-bbbb', 'still-1.jpg');
      const GONE = up('33333333-cccc', 'watering.csv');
      const FILES = '[Files attached \u2014 use the Read tool to view them]';
      const NOTED = ' (could not be copied to this host: ';
      const envelope = (inside: string) => `<walnut-message kind="peer-note" from="Marina repairs" note="automatic">\n${inside}\n</walnut-message>`;
      const named = (text: string) => [...text.matchAll(/^- (\/[^\n]+?)(?: \(could not be copied[^\n]*)?$/gm)].map((m) => m[1]!);
      /** Two sessions of one task and rows on their way from the first: what a move has as it puts them on the second. */
      const landed = async (messages: string[], hosts: [string | undefined, string | undefined] = ['cloud', undefined], land = async (rows: never[]) => { await (await import('../../../src/core/sessions/engine-switch-io.js')).landHeldRows('new-sid', rows, 'es-files'); }) => {
        const { task } = await addTask({ title: 'Plan the beds', project: 'Marina' } as never);
        await createSessionRecord('old-sid', task.id, 'Marina', '/home/sam/marina', { host: hosts[0] } as never);
        await updateSessionRecord('old-sid', { archived: true, archive_reason: 'engine_switched:claude' } as never);
        await linkSession(task.id, 'new-sid');
        await createSessionRecord('new-sid', task.id, 'Marina', '/home/sam/marina', { host: hosts[1] } as never);
        const rows = messages.map((message, i) => ({ id: `qm-f${i}`, sessionId: 'old-sid', message, status: 'pending', sentBy: 'person', enqueuedAt: at(-5 + i) }) as never);
        await mutateStore((s) => { s.transit = { 'es-files': { kind: 'switch', from: 'old-sid', rows, at: Date.now(), pid: process.pid } as never }; }, true, true);
        await land(rows);
        const s = await getStore();
        expect(s.transit?.['es-files']).toBeUndefined();
        return s.queues['new-sid']!.map((r) => r.message);
      };
      const bytes = (p: string) => fs.readFileSync(p, 'utf8');

      beforeEach(() => { W.pictures[PDF] = Buffer.from('pdf-bytes'); W.pictures[STILL] = Buffer.from('still-bytes'); });

      it('comes along wherever the message names it; one that is gone is named with where it was', async () => {
        const [plain, wrapped] = await landed([`${FILES}\n- ${PDF}\n\n${WORDS}`, envelope(`[Video stills \u2014 frames of walk.webm (0:42), time in each name; use the Read tool to view them]\n- ${STILL}\n\n${FILES}\n- ${GONE}\n\nWatch this.`)]);
        expect(plain).toContain(WORDS);
        expect(plain).not.toContain(NOTED);
        expect(named(plain!).map(bytes)).toEqual(['pdf-bytes']);
        expect(path.basename(named(plain!)[0]!)).toBe('seed plan (1).pdf');
        expect(bytes(named(wrapped!)[0]!)).toBe('still-bytes');
        expect(wrapped).toContain(`- ${GONE}${NOTED}sent before the task moved, it was left at this path on cloud; no such file there any more)`);
      });

      it('one Walnut did not put there, and one too large, stay and are named', async () => {
        const other = '/home/sam/.ssh/id_ed25519';
        W.pictures[other] = Buffer.from('never');
        W.sizes[PDF] = 300 * 1024 * 1024;
        const [text] = await landed([`${FILES}\n- ${other}\n- ${PDF}\n\n${WORDS}`]);
        expect(named(text!)).toEqual([other, PDF]);
        expect(text).toContain('Walnut did not put it there, so it is not copied)');
        expect(text).toContain('it is 300 MB, and Walnut brings at most 256 MB with a move)');
      });

      it('a file that ends early on its host is named, never sent in part', async () => {
        W.sizes[PDF] = 5_000;
        const [text] = await landed([`${FILES}\n- ${PDF}\n\n${WORDS}`]);
        expect(text).toContain(`- ${PDF}${NOTED}`);
        expect(text).toContain('it changed or went away while it was copied)');
      });

      it('stays as it is when the task stays on its host', async () => {
        const text = `${FILES}\n- ${PDF}\n\n${WORDS}`;
        expect(await landed([text], ['cloud', 'cloud'])).toEqual([text]);
      });

      it('comes along too with a row the sweep places after a restart', async () => {
        const { settleStrandedTransits, resetTransitState } = await import('../../../src/core/session-queue-transit.js');
        const [text] = await landed([`${FILES}\n- ${PDF}\n\n${WORDS}`], ['cloud', undefined], async () => {
          resetTransitState();
          expect(await settleStrandedTransits({ switches: true })).toBe(1);
        });
        expect(named(text!).map(bytes)).toEqual(['pdf-bytes']);
      });

      it('with the conversation in front of it: its own file comes, the conversation is left as it is', async () => {
        const before = `What was said before the move:\n\n${FILES}\n- ${GONE}\n\nAn older message.\n\n`;
        const own = `${FILES}\n- ${PDF}\n\n${WORDS}`;
        const [text] = await landed([own], ['cloud', undefined], async (rows) => {
          const led = (rows as unknown as Array<{ message: string }>).map((r) => ({ ...r, message: before + r.message })) as never[];
          await (await import('../../../src/core/sessions/engine-switch-io.js')).landHeldRows('new-sid', led, 'es-files');
        });
        expect(text!.startsWith(before)).toBe(true);
        expect(bytes(named(text!)[1]!)).toBe('pdf-bytes');
      });
    });

    it('one whose words are nowhere: the new session is told, so a person reads that it did not arrive', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.transcripts[sid] = file(op('enqueue', -5), user(CUT, -4));
      const res = await move(taskId);
      expect(await all('message-not-carried')).toMatchObject([{ sid: res.sessionId, status: 'pending', sentBy: 'agent' }]);
      expect((await getStore()).queues[res.sessionId!]!.map((r) => r.message).join()).toMatch(/did not arrive, and ask them to send it again/);
    }, 120_000);

    it('one the CLI was stopped before it logged goes on too', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.transcripts[sid] = file(op('enqueue', -9, 'water the garden beds'), op('dequeue', -8), user('water the garden beds', -8), said('ok', -7));
      W.streams[sid] = file(mark('m-1', -9, 'water the garden beds'), mark('m-2', -1, WORDS));
      const res = await move(taskId);
      expect(await all('plover')).toMatchObject([{ sid: res.sessionId, sentBy: 'person' }]);
      expect(await all('water the garden beds')).toEqual([]);
    }, 120_000);

    it('a mark never sends again what the CLI read, however the CLI logged it', async () => {
      const { unreadLines, writtenMarks } = await import('../../../src/core/sessions/unread-lines.js');
      const look = (rows: unknown[], marks: unknown[]) => {
        const r = unreadLines(rows as never, { marks: writtenMarks(file(...marks)) });
        return [...r.lines.map((l) => l.text), ...r.lost.map(() => 'LOST')];
      };
      const blocks = (text: string, s: number) => ({ ...user('', s), message: { role: 'user', content: [{ type: 'image' }, { type: 'text', text: `${text}\n[a hint]` }] } });
      const absorbed = { type: 'attachment', timestamp: at(-5), attachment: { type: 'queued_command', prompt: [{ type: 'image' }, { type: 'text', text: `${SHOT}one` }] } };
      const one = mark('m-1', -9, `${SHOT}one`);
      const two = mark('m-2', -6, `${SHOT}two`);
      // As its own prompt; into a running turn, its removal logged with its words, or with none (an older CLI).
      expect(look([op('enqueue', -9), op('dequeue', -8), blocks(`${SHOT}one`, -8)], [one])).toEqual([]);
      expect(look([op('enqueue', -9), op('remove', -5, `${SHOT}one\n[a hint]`), absorbed], [one])).toEqual([]);
      expect(look([op('enqueue', -9), op('remove', -5), absorbed], [one])).toEqual([]);
      // The first was read, the second not: only the second goes, by either way of taking the first.
      expect(look([op('enqueue', -9), op('dequeue', -8), blocks(`${SHOT}one`, -8), op('enqueue', -6)], [one, two])).toEqual([`${SHOT}two`]);
      expect(look([op('enqueue', -9), op('enqueue', -6), op('remove', -5), absorbed], [one, two])).toEqual([`${SHOT}two`]);
      // The host's copy of a picture lies elsewhere than the file the sender's words name.
      const there = SHOT.replace('/home/sam/.open-walnut/images/', '/tmp/open-walnut-images/');
      const absorbedThere = { type: 'attachment', timestamp: at(-5), attachment: { type: 'queued_command', prompt: [{ type: 'image' }, { type: 'text', text: `${there}one` }] } };
      expect(look([op('enqueue', -9), op('dequeue', -8), blocks(`${there}one`, -8)], [one])).toEqual([]);
      for (const words of [`${there}one`, undefined]) {
        expect(look([op('enqueue', -9), op('remove', -5, words), absorbedThere], [one])).toEqual([]);
        // The same with no mark (an older server of the host, or one past the end read).
        expect(look([op('enqueue', -9), op('remove', -5, words), absorbedThere], [])).toEqual([]);
      }
      // One read, the next dropped on purpose; an old one read, and two written at once and never read.
      expect(look([op('enqueue', -9), op('dequeue', -8), blocks(`${there}one`, -8), op('enqueue', -6), op('remove', -5)], [one, two])).toEqual([]);
      const three = { ...mark('m-3', -6, `${SHOT}three`), timestamp: two.timestamp };
      expect(look([op('enqueue', -9), op('dequeue', -8), blocks(`${there}one`, -8), op('enqueue', -6), op('enqueue', -6)], [one, two, three])).toEqual([`${SHOT}two`, `${SHOT}three`]);
      // A command, written in its own form; a line the server marked after its write; one from before a later line was logged.
      expect(look([op('enqueue', -9, '/status now'), op('dequeue', -8), user('<command-name>/status</command-name>', -8)], [mark('m-1', -9, '/status')])).toEqual([]);
      expect(look([op('enqueue', -9, 'one'), op('dequeue', -8), user('one', -8)], [mark('m-1', -9, 'one'), mark('m-2', -1, 'as given', '')])).toEqual([]);
      expect(look([op('enqueue', -3, 'one'), op('dequeue', -2), user('one', -2)], [mark('m-0', -90, 'of a process long gone'), mark('m-1', -3, 'one')])).toEqual([]);
      // Read, though the log keeps no queue line of it; the removal of a line from before the end that was read.
      expect(look([op('enqueue', -9, 'one'), op('dequeue', -8), user('one', -8), user('two', -4)], [mark('m-1', -9, 'one'), mark('m-2', -5, 'two')])).toEqual([]);
      expect(look([op('enqueue', -6), op('remove', -5, 'words of an older line')], [two])).toEqual([`${SHOT}two`]);
      // Several messages in one write, one of them a picture.
      expect(look([op('enqueue', -9)], [mark('m-1', -9, 'words'), { ...one, walnutMessageId: 'm-2' }]).sort()).toEqual([`${SHOT}one`, 'words'].sort());
      // The end of a log that shows neither a prompt nor a queue proves nothing.
      expect(look([said('ok', -7)], [one])).toEqual([]);
    });

    it('logged late by a CLI still starting: keeps the time its host wrote it, so what was sent after it stays behind it', async () => {
      const { unreadLines, writtenMarks } = await import('../../../src/core/sessions/unread-lines.js');
      const marks = writtenMarks(file(mark('m-1', -9, `${SHOT}one`), mark('m-2', -7, 'two')));
      const { lines } = unreadLines([op('enqueue', -2), op('enqueue', -2, 'two'), op('enqueue', -1, 'marked by nobody')] as never, { marks });
      expect(lines.map((l) => [l.text, l.at])).toEqual([[`${SHOT}one`, at(-9)], ['two', at(-7)], ['marked by nobody', at(-1)]]);
    });

    it('said twice in the same words: each line keeps its own mark and time, also when an older one was read long ago', async () => {
      const { unreadLines, writtenMarks } = await import('../../../src/core/sessions/unread-lines.js');
      const said3 = (rows: unknown[], marks: unknown[]) => unreadLines(rows as never, { marks: writtenMarks(file(...marks)) }).lines.map((l) => [l.text, l.at, l.ids.join()]);
      expect(said3([op('enqueue', -9, 'continue'), op('enqueue', -8, 'use blue'), op('enqueue', -7, 'continue')],
        [mark('a', -9, 'continue'), mark('b', -8, 'use blue'), mark('c', -7, 'continue')]))
        .toEqual([['continue', at(-9), 'a'], ['use blue', at(-8), 'b'], ['continue', at(-7), 'c']]);
      // Read hours ago; its words come again, and inside a longer message.
      expect(said3([op('enqueue', -7200, 'continue'), op('dequeue', -7199), user('continue', -7198), said('ok', -7197), op('enqueue', -8, 'use blue'), op('enqueue', -7, 'continue'), op('enqueue', -6, 'then:\ncontinue')],
        [mark('a', -7200, 'continue'), mark('b', -8, 'use blue'), mark('c', -7, 'continue'), mark('d', -6, 'then:\ncontinue')]))
        .toEqual([['use blue', at(-8), 'b'], ['continue', at(-7), 'c'], ['then:\ncontinue', at(-6), 'd']]);
      // The older one's line is before the end that was read: its mark is no newer line's.
      expect(said3([op('enqueue', -8, 'use blue'), op('enqueue', -7, 'continue')], [mark('a', -7200, 'continue'), mark('b', -8, 'use blue'), mark('c', -7, 'continue')]))
        .toEqual([['use blue', at(-8), 'b'], ['continue', at(-7), 'c']]);
    });

    it.each([['marked by its host', true], ['on a host whose server marks nothing', false]])('said twice in the same words, %s: both go, once each, also when one of the two is Walnut\'s own row', async (_name, marked) => {
      const { taskId, sid } = await taskInSharedCheckout();
      W.transcripts[sid] = file(op('enqueue', -9, WORDS), op('enqueue', -8, WORDS), op('enqueue', -7, WORDS), user(CUT, -4));
      if (marked) W.streams[sid] = file(mark('m-1', -9, WORDS), mark('qm-own', -8, WORDS), mark('m-3', -7, WORDS));
      await mutateStore((s) => {
        s.queues[sid] = [{ id: 'qm-own', sessionId: sid, message: WORDS, status: 'processing', sentBy: 'person', enqueuedAt: at(-8) } as never];
      }, true, true);
      const { parkMessages, getQueue } = await import('../../../src/core/session-message-queue.js');
      const { STOP_PARKED_REASON } = await import('../../../src/core/relay-fates.js');
      W.onStop = async () => parkMessages(await getQueue(sid), STOP_PARKED_REASON, true);
      const res = await move(taskId, 'now');
      const rows = await all('plover');
      expect(rows.map((r) => [r.sid, r.status])).toEqual(Array(3).fill([res.sessionId, 'pending']));
      expect(new Set(rows.map((r) => r.id)).size).toBe(3);
      expect(rows.filter((r) => r.id === 'qm-own')).toHaveLength(1);
    }, 120_000);

    it('a note in its envelope whose words a waiting message has too: both go', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      const note = `<walnut-message kind="peer-note" from="Marina repairs" note="automatic">\n${WORDS}\n</walnut-message>`;
      W.transcripts[sid] = file(op('enqueue', -9, note), user(CUT, -4));
      W.streams[sid] = file(mark('peer-1', -9, note));
      await mutateStore((s) => {
        s.queues[sid] = [{ id: 'qm-own', sessionId: sid, message: WORDS, status: 'pending', sentBy: 'person', enqueuedAt: at(-5) } as never];
      }, true, true);
      const res = await move(taskId, 'now');
      const rows = await all('plover');
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.sid === res.sessionId && r.status === 'pending')).toBe(true);
    }, 120_000);

    it('is told apart from every line that was read, or dropped on purpose', async () => {
      const { unreadLines } = await import('../../../src/core/sessions/unread-lines.js');
      const words = (rows: unknown[], o?: { after?: number; cutAt?: number }) => unreadLines(rows as never, o).lines.map((l) => l.text);
      const took = { type: 'attachment', timestamp: at(-3), attachment: { type: 'queued_command', prompt: 'two' } };
      // Read: as its own prompt, joined with another, into a running turn, as a command written in its own form.
      expect(words([op('enqueue', -9, 'one'), op('enqueue', -8, 'two'), op('dequeue', -7), op('dequeue', -7), user('one\ntwo', -6)])).toEqual([]);
      expect(words([op('enqueue', -9, 'two'), op('remove', -4, 'two'), took])).toEqual([]);
      expect(words([op('enqueue', -9, '/status'), op('dequeue', -8), user('<command-name>/status</command-name>', -7)])).toEqual([]);
      // Taken off the queue, and the CLI ended before it wrote the prompt.
      expect(words([op('enqueue', -9, 'one'), op('dequeue', -8)])).toEqual(['one']);
      expect(words([op('enqueue', -9, 'one'), op('dequeue', -8), user(CUT, -7)])).toEqual(['one']);
      // Told to drop it: by the switch, with the turn it stopped; else by someone who meant it.
      const dropped = [op('enqueue', -9, 'one'), op('remove', -5, 'one'), user(CUT, -4)];
      expect(words(dropped, { cutAt: Date.now() - 6_000 })).toEqual(['one']);
      expect(words(dropped, { cutAt: Date.now() - 1_000 })).toEqual([]);
      expect(words(dropped)).toEqual([]);
      // Before a person's Stop; left by a process that ended before a later line was read.
      expect(words([op('enqueue', -9, 'one'), op('enqueue', -2, 'two')], { after: Date.now() - 5_000 })).toEqual(['two']);
      expect(words([op('enqueue', -99, 'old'), op('enqueue', -9, 'one'), op('dequeue', -8), user('one', -7), said('ok', -6), op('enqueue', -5, 'two')])).toEqual(['two']);
      // The CLI's own note, and a picture's line, which is logged with no words.
      expect(unreadLines([op('enqueue', -3, '<task-notification>done</task-notification>'), op('enqueue', -2)] as never)).toEqual({ lines: [], lost: [expect.any(String)] });
    });
  });

  it('a move whose old session cannot be stopped gives it back what came meanwhile, free to be sent', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    const { sessionStops } = await import('../../../src/core/sessions/session-stop.js');
    const deps = (sessionStops as unknown as { deps: { connection: unknown } }).deps;
    const real = deps.connection;
    let answer!: (r: Record<string, unknown>) => void;
    W.stopAnswer = new Promise((r) => { answer = r; });
    W.owner.set(sid, { alive: true, hold: 'idle' } as never);
    deps.connection = async () => ({ connected: true, hasCapability: () => true, send: () => W.stopAnswer });
    try {
      const moving = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }).catch((e: unknown) => e);
      await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.stopRequest?.state).toBe('pending'), { timeout: loadScaled(60_000), interval: 20 });
      const row = await sendMessageToSession(sid, 'Also add a test.', { source: 'ui', taskId });
      // One held before the stop was asked carries the fence of that moment.
      await mutateStore((s) => { s.queues[sid]!.push({ ...s.queues[sid]![0]!, id: 'qm-earlier', stopFence: undefined }); }, true, true);
      answer({ ok: false, error: 'not now' });
      expect(await moving).toMatchObject({ code: 'old_session_live' });
      const fence = await sessionStops.fence(sid);
      const rows = (await getStore()).queues[sid] ?? [];
      expect(rows.map((r) => [r.id, r.status, r.stopFence])).toEqual([[row.id, 'pending', fence], ['qm-earlier', 'pending', fence]]);
    } finally { deps.connection = real; }
  }, 120_000);

  // The turn does not end on the interrupt: its process is stopped, by the stop a person's Stop asks for too.
  describe('a turn that ends only with its process', () => {
    const now = (s: number) => new Date(Date.now() + s * 1000).toISOString();
    const row = (sid: string, id: string, message: string, more = {}) => ({ id, sessionId: sid, message, status: 'pending', sentBy: 'person', enqueuedAt: now(-20), ...more }) as never;
    const stuckTurn = async (reply: Record<string, unknown>, run: (taskId: string, sid: string) => Promise<void>) => {
      const { taskId, sid } = await taskInSharedCheckout();
      const { sessionStops } = await import('../../../src/core/sessions/session-stop.js');
      const { CANCELLED_UNRUN_REASON } = await import('../../../src/core/relay-fates.js');
      const deps = (sessionStops as unknown as { deps: { connection: unknown } }).deps;
      const real = deps.connection;
      await updateSessionRecord(sid, { process_status: 'running' } as never);
      W.owner.set(sid, { alive: true, hold: 'turn' });
      W.stopAnswer = Promise.resolve(reply);
      deps.connection = async () => ({ connected: true, hasCapability: () => true, send: () => W.stopAnswer });
      _setSwitchTurnStopMsForTesting(loadScaled(800));
      await mutateStore((s) => {
        s.queues[sid] = [
          row(sid, 'qm-read', 'What the turn is on.', { status: 'processing', enqueuedAt: now(-30) }),
          row(sid, 'qm-cut', 'Cut by the interrupt.', { status: 'parked', parkedReason: CANCELLED_UNRUN_REASON, parkedAt: now(-1), enqueuedAt: now(-25) }),
          row(sid, 'qm-waits', 'Waits behind it.'),
        ];
      }, true, true);
      try { await run(taskId, sid); } finally { deps.connection = real; _setSwitchTurnStopMsForTesting(); }
    };
    const rowsOf = async (sid: string) => ((await getStore()).queues[sid] ?? []).filter((r) => /^qm-(read|cut|waits)$/.test(r.id)).map((r) => [r.id, r.status]);

    it('what waited goes on with the task, in its order; what the turn was on does not run a second time', async () => {
      await stuckTurn({ ok: true, stopped: true }, async (taskId, sid) => {
        const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test', when: 'now' });
        const rows = [...await rowsOf(res.sessionId!), ...await rowsOf(sid)];
        expect(rows.filter(([, st]) => st === 'pending')).toEqual([['qm-cut', 'pending'], ['qm-waits', 'pending']]);
        expect(rows.filter(([id]) => id === 'qm-read').every(([, st]) => st === 'parked')).toBe(true);
      });
    }, 120_000);

    it.each([['before the switch asks its own', true], ['while that one waits', false]])('a person stops the session, %s: theirs is not withdrawn, and nothing goes back in line', async (_name, first) => {
      await stuckTurn({ ok: false, error: 'not now' }, async (taskId, sid) => {
        const { sessionStops } = await import('../../../src/core/sessions/session-stop.js');
        const { markPersonStop } = await import('../../../src/core/sessions/person-stop.js');
        const pressStop = async () => { await markPersonStop(sid, 'person', 'session'); await sessionStops.request(sid, { by: 'human', why: 'asked' }); };
        let pressed: Promise<void> | undefined;
        bus.subscribe('test-his-stop', (e) => { if (first && (e as { name?: string }).name === EventNames.SESSION_INTERRUPT) pressed ??= pressStop(); }, { global: true });
        try {
          const moving = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test', when: 'now' }).catch((e: unknown) => e);
          await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.stopRequest?.state).toBe('pending'), { timeout: loadScaled(30_000), interval: 20 });
          if (!first) pressed = pressStop();
          expect(await moving).toMatchObject({ code: 'turn_not_stopped' });
          await pressed;
          const stop = (await getSessionByClaudeId(sid))?.stopRequest;
          expect(stop).toMatchObject({ state: 'pending', by: 'human' });
          expect((await rowsOf(sid)).filter(([, st]) => st === 'pending')).toEqual([]);
          await sessionStops.withdraw(sid, stop!.id, 'the test is over');
        } finally { bus.unsubscribe('test-his-stop'); }
      });
    }, 120_000);

    it('a process that does not end either: the task stays, its stop is withdrawn, and what waited is in line again', async () => {
      await stuckTurn({ ok: false, error: 'not now' }, async (taskId, sid) => {
        await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test', when: 'now' })).rejects.toMatchObject({ code: 'turn_not_stopped' });
        expect((await getSessionByClaudeId(sid))?.stopRequest?.state).toBe('failed');
        expect((await rowsOf(sid)).filter(([id]) => id !== 'qm-read')).toEqual([['qm-cut', 'pending'], ['qm-waits', 'pending']]);
      });
    }, 120_000);
  });

  describe('a person presses Stop while another task\'s move works', () => {
    /** Stop pressed as the old session's process ends, with another task's message cut by the move behind its turn. */
    const stoppedMove = async (by: string) => {
      const { taskId, sid } = await taskInSharedCheckout();
      const { markPersonStop } = await import('../../../src/core/sessions/person-stop.js');
      const { CANCELLED_UNRUN_REASON } = await import('../../../src/core/relay-fates.js');
      await mutateStore((s) => {
        s.queues[sid] = [{ id: 'qm-note', sessionId: sid, message: 'The other half is ready.', status: 'parked', parkedReason: CANCELLED_UNRUN_REASON, parkedAt: new Date(Date.now() - 1_000).toISOString(), sentBy: 'agent', enqueuedAt: new Date(Date.now() - 2_000).toISOString() } as never];
      }, true, true);
      W.onStop = async () => { W.onStop = null; await markPersonStop(sid, 'person', 'turn'); };
      const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: by });
      const { personStopNow } = await import('../../../src/core/sessions/person-stop.js');
      return { res, stop: await personStopNow(res.sessionId!), rows: (await getStore()).queues[res.sessionId!] ?? [] };
    };

    it('the new session starts idle and stays stopped, and what the move was to say to it waits there for the person', async () => {
      const { res, stop, rows } = await stoppedMove('test');
      expect(W.starts).toHaveLength(1);
      expect(W.starts[0]).toMatchObject({ message: '', idle: true });
      expect(stop).toMatchObject({ by: 'person', how: 'turn' });
      const { PERSON_STOP_REASON } = await import('../../../src/core/relay-fates.js');
      const first = rows.filter((r) => r.message.includes('Carry on.'));
      expect(first).toMatchObject([{ id: `qm-${res.switchId}`, status: 'parked', parkedReason: PERSON_STOP_REASON }]);
      expect(first[0]!.message).toContain('HERON');
    }, 120_000);

    it('they speak while it starts: the new session gets what the move was to say, with the conversation, and then their words', async () => {
      const { endPersonStop } = await import('../../../src/core/sessions/person-stop.js');
      W.atStart = async () => { await endPersonStop('mac-sid', 'a message'); };
      const { res, stop, rows } = await stoppedMove('test');
      expect(W.starts[0]).toMatchObject({ message: '', idle: true });
      expect(stop).toBeNull();
      const first = rows.filter((r) => r.id === `qm-${res.switchId}`);
      expect(first).toHaveLength(1);
      expect(first[0]!.status).not.toBe('parked');
      expect(first[0]!.message).toContain('HERON');
      const task = await getTask((await getSessionByClaudeId(res.sessionId!))!.taskId!);
      expect(task.engine_switch).toMatchObject({ state: 'done' });
      expect(task.engine_switch).not.toHaveProperty('start_message');
    }, 120_000);

    it('a move the person asked for starts as they said', async () => {
      const { stop } = await stoppedMove('ui');
      expect(String(W.starts[0]!.message)).toContain('Carry on.');
      expect(stop).toBeNull();
    }, 120_000);

    it('a message cut before that Stop is not put back in line by the take', async () => {
      const { taskId, sid } = await taskInSharedCheckout();
      const { markPersonStop } = await import('../../../src/core/sessions/person-stop.js');
      const { CANCELLED_UNRUN_REASON } = await import('../../../src/core/relay-fates.js');
      const { takeQueuedRows, releaseToOldSession } = await import('../../../src/core/sessions/engine-switch-io.js');
      const note = (id: string) => ({ id, sessionId: sid, message: 'The other half is ready.', status: 'parked', parkedReason: CANCELLED_UNRUN_REASON, parkedAt: new Date(Date.now() - 1_000).toISOString(), sentBy: 'agent', enqueuedAt: new Date(Date.now() - 2_000).toISOString() }) as never;
      await mutateStore((s) => { s.queues[sid] = [note('qm-1')]; }, true, true);
      await releaseToOldSession(taskId, sid, { cut: true });
      expect((await getStore()).queues[sid]).toMatchObject([{ id: 'qm-1', status: 'pending' }]);
      await mutateStore((s) => { s.queues[sid] = [note('qm-2')]; }, true, true);
      await markPersonStop(sid, 'person', 'turn');
      await releaseToOldSession(taskId, sid, { cut: true });
      expect(await takeQueuedRows(sid, 'es-his-stop')).toMatchObject([{ id: 'qm-2', status: 'parked' }]);
    }, 120_000);
  });

  it('a message sent while the task moves is held at once (never waits for the copy) and goes with the task', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    let open!: () => void;
    W.gate = new Promise<void>((r) => { open = r; });
    const moving = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    await vi.waitFor(() => expect(W.starts).toHaveLength(1), { timeout: loadScaled(60_000), interval: 50 });
    // The move stays held at its gate until the message has returned: a send that waited for the
    // copy would never return.
    const row = await sendMessageToSession(sid, 'Also add a test.', { source: 'ui', taskId });
    expect(row).toMatchObject({ sessionId: sid, status: 'parked', parkedReason: MOVE_HELD_REASON });
    open();
    const res = await moving;
    const queued = (await getStore()).queues[res.sessionId!] ?? [];
    expect(queued.find((r) => r.id === row.id)).toMatchObject({ status: 'pending', sessionId: res.sessionId });
    expect(queued.find((r) => r.id === row.id)?.parkedReason).toBeUndefined();
    expect((await getStore()).queues[sid] ?? []).toEqual([]);
  }, 120_000);

  // 2026-11-08: a task_send to the TASK while its move copied the work answered
  // "target_archived: session ab0206cd is archived" (the move archives the old session first).
  it('a send to the task, or to its old session, while it moves is held, never refused, and goes with the task', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    let open!: () => void;
    W.gate = new Promise<void>((r) => { open = r; });
    const moving = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    await vi.waitFor(() => expect(W.starts).toHaveLength(1), { timeout: loadScaled(60_000), interval: 50 });
    expect((await getSessionByClaudeId(sid))?.archived).toBe(true);
    const byTask = await performSessionSend({ to: taskId, text: 'Also add a test.', expectReply: false });
    const bySession = await performSessionSend({ to: sid, text: 'And a second one.', expectReply: false });
    expect([byTask.targetSessionId, bySession.targetSessionId]).toEqual([sid, sid]);
    open();
    const res = await moving;
    const queued = (await getStore()).queues[res.sessionId!] ?? [];
    expect(queued.map((r) => r.message)).toEqual(expect.arrayContaining([expect.stringContaining('Also add a test.'), expect.stringContaining('And a second one.')]));
    expect((await getStore()).queues[sid] ?? []).toEqual([]);
    // After the move a send to the task reaches its new session.
    expect((await performSessionSend({ to: taskId, text: "Next.", expectReply: false })).targetSessionId).toBe(res.sessionId);
  }, 120_000);

  /**
   * Every way words reach a task, while it moves. 2026-12-29: a trigger fired 22 s into a move, found no
   * session that was not archived, queued a second start behind a full host, and the queue dropped it
   * with its words once the move's own session came up. Each door is held on the old session and goes
   * into the new one, once. 2026-12-30: in the seconds before, while the old session's stop waited for its
   * host, every door was refused ("Session stop is awaiting host confirmation") and nobody sent it again.
   */
  describe.each(['the old session\'s stop waits for its host', 'its work is copied'] as const)('while it moves (%s), whatever comes for the task goes into its new session once', (when) => {
    const stopping = when !== 'its work is copied';
    // The real stop (session-stop.ts) on both sides of its host's answer, so the fences are the real ones.
    let answerStop!: () => void;
    let deps: { connection: unknown };
    let connection: unknown;
    beforeEach(async () => {
      const { sessionStops } = await import('../../../src/core/sessions/session-stop.js');
      deps = (sessionStops as unknown as { deps: { connection: unknown } }).deps;
      connection = deps.connection;
      W.stopAnswer = new Promise((r) => { answerStop = () => r({ ok: true, stopped: true }); });
      deps.connection = async () => ({ connected: true, hasCapability: () => true, send: () => W.stopAnswer });
      if (!stopping) answerStop();
    });
    afterEach(() => { answerStop(); deps.connection = connection; });
    const FIRE = { check: { host: '__local__', run: 'true' }, executor: { type: 'session', config: { target: '', prompt: 'Look.' } }, id: 'watch-1', name: 'Pier watch', state: {} };
    const fireText = (words: string) => `<walnut-message kind="trigger" from="Trigger: Pier watch">\n${words}\n</walnut-message>`;
    const midMove = async (during: (at: { taskId: string; sid: string }) => Promise<void>) => {
      const { taskId, sid } = await taskInSharedCheckout();
      let open!: () => void;
      W.gate = new Promise<void>((r) => { open = r; });
      const moving = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
      if (stopping) await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.stopRequest?.state).toBe('pending'), { timeout: loadScaled(60_000), interval: 20 });
      else await vi.waitFor(() => expect(W.starts).toHaveLength(1), { timeout: loadScaled(60_000), interval: 50 });
      try { await during({ taskId, sid }); } finally { answerStop(); open(); await moving.catch(() => {}); }
      const res = await moving;
      expect(res.state).toBe('done');
      // The move's own start is the only one: nothing brought up a second session beside it.
      expect(W.starts).toHaveLength(1);
      expect((await getStore()).queues[sid] ?? []).toEqual([]);
      return { taskId, sid, to: res.sessionId! };
    };
    /** The sessions asked to read their queue. */
    let told: string[];
    beforeEach(() => {
      told = [];
      bus.subscribe('move-kicks', (e) => { if (e.name === EventNames.SESSION_SEND) told.push((e.data as { sessionId: string }).sessionId); }, { global: true, interest: [EventNames.SESSION_SEND] } as never);
    });
    afterEach(() => { bus.unsubscribe('move-kicks'); });
    const holding = async (sid: string, words: string) => ((await getStore()).queues[sid] ?? []).filter((r) => r.message.includes(words));
    const fire = async (taskId: string, words: string, messageId: string) => {
      const { createSessionExecutor } = await import('../../../src/core/routines/executors/session.js');
      const job = { ...FIRE, executor: { type: 'session', config: { target: taskId, prompt: 'Look.' } } } as never;
      return createSessionExecutor().run(job, (job as { executor: never }).executor, fireText(words), { messageId } as never);
    };

    /** The phone's words as the leader's link takes them from the companion, sent under `stopFence`. */
    const relayed = async (sessionId: string, stopFence: string | null) => {
      const { DaemonConnection } = await import('../../../src/providers/daemon-connection.js');
      const conn = new DaemonConnection('__local__', null) as unknown as { send: unknown; handleMessageRequest(e: unknown): Promise<void> };
      const sent: Array<Record<string, unknown>> = [];
      conn.send = async (_cmd: string, params: Record<string, unknown>) => { sent.push(params); return { ok: true }; };
      await conn.handleMessageRequest({ relayId: 1, sessionId, message: 'HERON', messageId: 'qm-mobile-heron', stopFence });
      return sent[0];
    };

    it.each([
      ['a trigger fire', async (taskId: string) => { await fire(taskId, 'HERON', 'qm-trigger-fheron'); }],
      ['a start of the task with words (Start, a routine launch)', async (taskId: string) => {
        const { quickStartSession } = await import('../../../src/core/sessions/quick-start.js');
        await quickStartSession({ message: 'HERON', cwd: shared, existingTaskId: taskId, source: 'routine-trigger' } as never);
      }],
      ['a message to the task', async (taskId: string) => { await performSessionSend({ to: taskId, text: 'HERON', expectReply: false }); }],
      ['his words in the web console', async (taskId: string, sid: string) => { await sendMessageToSession(sid, 'HERON', { source: 'ui', taskId }); }],
      ['his words from the phone, sent before it knew of any stop', async (_taskId: string, sid: string) => { expect(await relayed(sid, null)).toMatchObject({ result: { messageId: 'qm-mobile-heron' } }); }],
      ['his words from the phone, sent under the move\'s own stop', async (_taskId: string, sid: string) => {
        expect(await relayed(sid, (await getSessionByClaudeId(sid))!.stopRequest!.id)).toMatchObject({ result: { messageId: 'qm-mobile-heron' } });
      }],
      ['a row queued as it is (his answer to a letter while a prompt waits)', async (_taskId: string, sid: string) => { await enqueueMessage(sid, 'HERON', { sentBy: 'person' }); }],
      ['an answer Walnut delivers only to a live session', async (taskId: string, sid: string) => {
        const { answerReach, liveDelivery } = await import('../../../src/core/sessions/ask-answer.js');
        const { deliverToSession } = await import('../../../src/core/sessions/session-send-core.js');
        const rec = (await getSessionByClaudeId(sid))!;
        expect(answerReach({ phase: 'IN_PROGRESS' }, [rec])).toEqual({ wakes: true });
        await deliverToSession(rec, { busText: 'HERON', enqueueText: 'HERON', source: 'peer', taskId, liveOnly: await liveDelivery(sid) });
      }],
      ['an answer to what it asked, or a notice from its team', async (taskId: string, sid: string) => {
        const { resolveReplyDestination } = await import('../../../src/core/sessions/reply-routing.js');
        const { resolveParentDestination } = await import('../../../src/core/sessions/subtask-notices.js');
        const { deliverToSession } = await import('../../../src/core/sessions/session-send-core.js');
        expect((await resolveParentDestination(await getTask(taskId)))?.claudeSessionId).toBe(sid);
        const at = await resolveReplyDestination(sid);
        await deliverToSession(at!.session, { busText: 'HERON', enqueueText: 'HERON', source: 'peer', taskId });
      }],
    ])('%s', async (_door, send) => {
      const { to } = await midMove(async ({ taskId, sid }) => {
        await send(taskId, sid);
        expect(await holding(sid, 'HERON')).toMatchObject([{ status: 'parked', parkedReason: MOVE_HELD_REASON }]);
        // The old session is history already, and stays so.
        expect((await getSessionByClaudeId(sid))?.archived).toBe(true);
      });
      expect(await holding(to, 'HERON')).toMatchObject([{ status: 'pending' }]);
      // And told to read it: a session its host runs reads nothing by itself at a turn's end.
      await vi.waitFor(() => expect(told).toContain(to));
    }, 120_000);

    it('a start queued behind a full host waits for the move, then its words go into the new session, once', async () => {
      const { drainStartQueue } = await import('../../../src/core/sessions/start-queue.js');
      const { taskId, to } = await midMove(async ({ taskId }) => {
        await updateTaskRaw(taskId, { start_queue: { at: new Date().toISOString(), parent_id: taskId, caller_sid: '', host: '__local__', reason: 'all slots taken', wait_for_slot: true,
          routine: { message: fireText('HERON'), cwd: shared, source: 'routine-trigger', jobId: 'watch-1', sessionTitle: 'Trigger: Pier watch' }, params: { message: fireText('HERON') } } } as never);
        expect((await drainStartQueue()).held).toEqual([taskId]);
      });
      expect((await drainStartQueue()).dropped).toEqual([taskId]);
      await drainStartQueue();
      expect(await holding(to, 'HERON')).toHaveLength(1);
      expect((await getTask(taskId)).start_queue ?? null).toBeNull();
      expect(W.starts).toHaveLength(1);
    }, 120_000);

    it('the trigger\'s record names the new session once the fire landed there, not that it waits', async () => {
      const { setCronService } = await import('../../../src/web/routes/cron.js');
      const settleHeldFires = vi.fn(async () => 1);
      setCronService({ settleHeldFires } as never);
      try {
        const { to } = await midMove(async ({ taskId }) => {
          expect(await fire(taskId, 'HERON', 'qm-trigger-fheron')).toMatchObject({ status: 'ok', summary: expect.stringContaining('moves to another host'), delivered: { heldMessageId: 'qm-trigger-fheron' } });
          expect(settleHeldFires).not.toHaveBeenCalled();
        });
        await vi.waitFor(() => expect(settleHeldFires).toHaveBeenCalledWith(['qm-trigger-fheron'], to));
      } finally { setCronService(null as never); }
    }, 120_000);
  });

  it('a held message goes back to the old session when the move fails', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    let open!: () => void;
    W.gate = new Promise<void>((r) => { open = r; });
    W.failStart = true;
    const moving = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }).catch((e: unknown) => e);
    await vi.waitFor(() => expect(W.starts).toHaveLength(1), { timeout: loadScaled(60_000), interval: 50 });
    const row = await sendMessageToSession(sid, 'Also add a test.', { source: 'ui', taskId });
    open();
    expect(await moving).toMatchObject({ code: 'start_failed' });
    expect(((await getStore()).queues[sid] ?? []).find((r) => r.id === row.id)).toMatchObject({ status: 'pending' });
  }, 120_000);

  it('a move back never touches what the target task directory already holds', async () => {
    const { taskId } = await taskInSharedCheckout();
    const destTaskDir = `${W.homes.cloud}/tasks/${taskId}`;
    // The copy an earlier move left there, with work of its own.
    write(`${destTaskDir}/marina/keep.txt`, 'an older copy\n');
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    expect(res).toMatchObject({ state: 'done' });
    expect(W.starts[0]).toMatchObject({ cwd: `${destTaskDir}/marina-2` });
    expect(fs.readdirSync(`${destTaskDir}/marina`)).toEqual(['keep.txt']);
    expect(git(`${destTaskDir}/marina-2`, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('wt/move');
  }, 120_000);

  it('a target task directory that cannot be read fails the move; the task stays', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.failList = true;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }))
      .rejects.toMatchObject({ code: 'target_task_dir' });
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    expect(W.starts).toHaveLength(0);
    // Not a server stop: a plain failure, never paused for a boot that would only fail it again.
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed' });
    expect((await getTask(taskId)).engine_switch?.interrupted).toBeUndefined();
  }, 60_000);

  it('a move waits for a running turn (an agent moving itself), and refuses the host it is on', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    // Refused before anything changed: the old session was never stopped.
    const sameHost = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: 'x', source: 'test' }).catch((e: unknown) => e);
    expect(sameHost).toMatchObject({ code: 'same_host' });
    expect((sameHost as { oldStopped?: boolean }).oldStopped).toBeUndefined();
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'nowhere', message: 'x', source: 'test' })).rejects.toMatchObject({ code: 'unknown_host' });
    await updateSessionRecord(sid, { process_status: 'running' } as never);
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    expect(res).toMatchObject({ state: 'pending', host: 'cloud' });
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'pending', move: true, to: { host: 'cloud' } });
    expect(W.starts).toHaveLength(0);
  }, 60_000);

  it('a model, effort and mode picked while the move waits go with it, and the move still runs (2026-11-15)', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    await updateSessionRecord(sid, { process_status: 'running', cliModel: 'sonnet' } as never);
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', reason: 'to run browser tests', source: 'test' });
    expect(res.state).toBe('pending');
    const waiting = (await getTask(taskId)).engine_switch!;
    // The picker's writes, as applySessionModelChange / applySessionEffortChange / patchSession make them.
    await updateSessionRecord(sid, { cliModel: 'opus', effort: 'xhigh', mode: 'plan', modeChosen: true } as never);
    expect((await getTask(taskId)).engine_switch).toEqual(waiting);
    // The turn ends: the same move runs, with the new picks.
    await updateSessionRecord(sid, { process_status: 'idle' } as never);
    const { runEngineSwitch } = await import('../../../src/core/sessions/engine-switch.js');
    const done = await runEngineSwitch(taskId, waiting);
    expect(done).toMatchObject({ state: 'done', host: 'cloud' });
    expect(W.starts).toHaveLength(1);
    expect(W.starts[0]).toMatchObject({ host: 'cloud', engine: 'claude', model: 'opus', effort: 'xhigh', mode: 'plan' });
    expect((await getTask(taskId)).engine_switch).toMatchObject({ id: waiting.id, state: 'done', reason: 'to run browser tests' });
  }, 120_000);
});

// 2026-11-07: a task whose session ran on a laptop that went offline could not move (502: the
// work is packed on the old host) and waited for a turn that could never end. A move from a
// host that does not answer stops the old session there, copies nothing and carries Walnut's
// own copy of the conversation (sessions/host-lost.ts).
describe('task_move looks at the target before it touches the task (transfer/move-check.ts)', () => {
  const GB = 1024 ** 3;
  const load = (freeBytes: number) => ({ cpus: 8, load: [1, 1, 1], cpuBusy: 0.1, memTotalBytes: 32 * GB, memAvailBytes: 16 * GB, diskPath: '/', diskFreeBytes: freeBytes, diskTotalBytes: 200 * GB, at: '' });
  /** What a fresh look at the host answers; null: the look fails. */
  let look: ReturnType<typeof setHostReadinessForTest> | null = null;
  const claude = (auth: 'ok' | 'not-logged-in') => look = setHostReadinessForTest('cloud', { claude: { found: true, version: '9.9.9', auth }, compiler: { found: true }, dtach: { found: true } } as never, { hostLabel: 'cloud' });
  const daemons = (answers: Record<string, (host: string) => Record<string, unknown>>) => __setTransferConnectionResolverForTesting(async (host) => {
    const real = daemonFor(host);
    return [{ ...real, send: async (cmd, p, ms) => (answers[cmd] ? { ok: true, ...answers[cmd](host) } : real.send(cmd, p, ms)) }];
  });
  beforeEach(async () => {
    look = null;
    vi.spyOn(await import('../../../src/core/hosts/host-readiness.js'), 'refreshHostReadiness').mockImplementation(async () => look);
  });
  afterEach(() => { vi.restoreAllMocks(); clearHostReadiness(); __setHostLoadProberForTesting(null); });

  /** Refused, and nothing about the task changed: its session runs on, nothing stopped, started or packed. */
  async function refusedUntouched(ask: Promise<unknown>, taskId: string, sid: string, code: string): Promise<void> {
    await expect(ask).rejects.toMatchObject({ code, status: 409, message: expect.stringContaining('the task stays on this Mac') });
    expect([W.stops, W.starts, W.packs]).toEqual([[], [], []]);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    expect((await getSessionByClaudeId(sid))?.archived).toBeFalsy();
  }
  const move = (taskId: string, over: Record<string, unknown> = {}) => requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test', ...over });

  it('a host that does not answer is refused before the old session is stopped', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    __setTransferConnectionResolverForTesting(async (host) => (host === 'cloud' ? [] : [daemonFor(host)]));
    await refusedUntouched(move(taskId), taskId, sid, 'host_unreachable');
  });

  it('a signed-out engine is refused before the old session is stopped; an override goes ahead', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    claude('not-logged-in');
    await refusedUntouched(move(taskId), taskId, sid, 'engine_signed_out');
    await expect(move(taskId, { overrideReadiness: true })).resolves.toMatchObject({ state: 'done' });
  }, 120_000);

  it('signed in after a refusal, the next ask goes ahead at once; a look that fails refuses nothing', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    claude('not-logged-in');
    const signedOut = look;
    await refusedUntouched(move(taskId), taskId, sid, 'engine_signed_out');
    look = null;
    expect((await checkMove({ host: 'cloud', fromHost: '__local__', engine: 'claude' })).unknown.map((u) => u.code)).toContain('sign_in_unknown');
    // The stored answer still says signed out; the host itself says signed in.
    look = { ...signedOut!, problems: [], claude: { ...signedOut!.claude, auth: 'ok' } };
    await expect(move(taskId)).resolves.toMatchObject({ state: 'done' });
  }, 120_000);

  it('the check says what the move will answer about an old host that is away: not yet, never for an ACP engine, or with its files later', async () => {
    const look = (fromEngine: 'claude' | 'codex' = 'claude') => checkMove({ host: '__local__', fromHost: 'cloud', engine: 'claude', fromEngine });
    const away = async () => ({ reachable: false, error: 'ssh: connect to host cloud: Operation timed out' });
    try {
      __setHostProbeForTesting(away, { lostSince: () => Date.now() - 20_000 });
      expect(await look()).toMatchObject({ canMove: false, blockers: [{ code: 'host_unreachable', words: expect.stringContaining('cannot move off cloud yet') }] });
      __setHostProbeForTesting(async (host) => (host === 'cloud' ? away() : { reachable: true }));
      expect(await look('codex')).toMatchObject({ canMove: false, blockers: [{ code: 'host_lost_acp' }] });
      const gone = await look();
      expect(gone.canMove).toBe(true);
      expect(gone.warnings).toContainEqual({ code: 'old_host_lost', words: expect.stringContaining('its files there come once it answers again') });
      // Nothing runs there for a task with no session, so it can go at once, and nothing fetches its files later.
      const placed = await checkMove({ host: '__local__', fromHost: 'cloud', engine: 'codex', unstarted: true });
      expect(placed).toMatchObject({ canMove: true, blockers: [] });
      expect(placed.warnings).toContainEqual({ code: 'old_host_lost', words: expect.stringContaining('the files it has there stay there') });
    } finally {
      __setHostProbeForTesting(null);
    }
  }, 60_000);

  it('a host away for a moment refuses no move that only waits in line', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    __setTransferConnectionResolverForTesting(async (host) => (host === 'cloud' ? [] : [daemonFor(host)]));
    await updateSessionRecord(sid, { process_status: 'running' } as never);
    W.owner.set(sid, { alive: true, hold: 'turn' });
    await expect(move(taskId)).resolves.toMatchObject({ state: 'pending' });
    expect(W.stops).toEqual([]);
  });

  it('a full disk is refused before the old session is stopped', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    __setHostLoadProberForTesting(async () => load(0.1 * GB));
    await refusedUntouched(move(taskId), taskId, sid, 'disk_full');
  });

  it('a move that waited for a turn looks again when it runs: signed out meanwhile, the session is not stopped', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    claude('ok');
    await updateSessionRecord(sid, { process_status: 'running' } as never);
    W.owner.set(sid, { alive: true, hold: 'turn' });
    await expect(move(taskId)).resolves.toMatchObject({ state: 'pending' });
    claude('not-logged-in');
    W.owner.set(sid, { alive: true, hold: 'idle' });
    await updateSessionRecord(sid, { process_status: 'idle' } as never);
    await refusedUntouched(runEngineSwitch(taskId, (await getTask(taskId)).engine_switch!), taskId, sid, 'engine_signed_out');
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', error: expect.stringContaining('not signed in') });
  });

  it('work larger than the free disk is refused before a byte is copied, and the task is back on its session', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    __setHostLoadProberForTesting(async () => load(50 * GB));
    daemons({ 'host.load': () => load(MOVE_MIN_FREE_BYTES + 10) });
    await expect(move(taskId)).rejects.toMatchObject({ code: 'disk_full' });
    expect(W.starts).toEqual([]);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    expect(fs.existsSync(`${W.homes.cloud}/tasks/${taskId}/marina`)).toBe(false);
    // Asked to go ahead anyway: both looks at the disk give way, not only the first.
    await expect(move(taskId, { overrideReadiness: true })).resolves.toMatchObject({ state: 'done' });
  }, 120_000);

  it('what the new host lacks is told to the new session and kept with the result', async () => {
    const { taskId } = await taskInSharedCheckout();
    const setup = (mcp: string[]) => ({ setup: { claude: { memory: null, rules: [], hooks: [], plugins: [], skills: [], agents: [], commands: [], env: [], folderMcp: [], mcp: mcp.map((name) => ({ name })) }, logins: {}, tools: [] } });
    daemons({ 'host.facts': (host) => setup(host === 'cloud' ? ['docs'] : ['docs', 'chat']) });
    const res = await move(taskId);
    const line = 'Not set up on cloud, though this Mac has it: MCP servers: chat.';
    expect(res.moved?.join('\n')).toContain(line);
    expect(String(W.starts[0]!.message)).toContain(line);
    const check = await checkMove({ host: 'cloud', fromHost: '__local__', engine: 'claude' });
    expect(check).toMatchObject({ canMove: true, blockers: [], warnings: [{ code: 'setup', gaps: [{ kind: 'mcp', names: ['chat'] }] }] });
    expect(check.unknown.map((u) => u.code)).toEqual(['sign_in_unknown', 'load_unknown']);
  }, 120_000);
});

describe('task_move from a host that cannot be reached', () => {
  // A session id of its own per test: a moved session's history cache is gone with it, and stays gone for that id.
  async function taskOnLostCloud(sid = 'cloud-sid'): Promise<{ taskId: string; sid: string }> {
    const { task } = await addTask({ title: 'Speed up the parser', project: 'Marina' } as never);
    await updateTaskRaw(task.id, { summary: 'Parser fast path half done; word ALBATROSS.' } as never, { source: 'test' });
    await createSessionRecord(sid, task.id, 'Marina', `${W.homes.cloud}/tasks/${task.id}`);
    // Its last record says a turn runs: nobody can wait for that turn on a host that is gone.
    await updateSessionRecord(sid, { host: 'cloud', process_status: 'running', messageCount: 4 } as never);
    __setTransferConnectionResolverForTesting(async (host) => (host === 'cloud' ? [] : W.homes[host] ? [daemonFor(host)] : []));
    __setHostProbeForTesting(async (host) => (host === 'cloud' ? { reachable: false, error: 'ssh: connect to host cloud: Operation timed out' } : { reachable: true }));
    return { taskId: task.id, sid };
  }
  afterEach(() => { __setHostProbeForTesting(null); __setOrgCarryCopyForTesting(undefined); __setRecordsIoForTesting(null); });

  it('the plan of a move off it says before the move that only a part, or nothing Walnut holds, goes along', async () => {
    const { carryPlan } = await import('../../../src/core/sessions/engine-switch.js');
    const { sid } = await taskOnLostCloud('cloud-sid-plan');
    const plan = async () => carryPlan((await getSessionByClaudeId(sid))!, { host: 'local' });
    expect(await plan()).toEqual({ carries: 'part' });
    const long = Array.from({ length: 40 }, (_, i) => [
      { role: 'user', text: `Round ${i + 1}: check the parser`, timestamp: `2026-11-07T04:${String(i).padStart(2, '0')}:00Z` },
      { role: 'assistant', text: 'word '.repeat(4_000), timestamp: `2026-11-07T04:${String(i).padStart(2, '0')}:30Z` },
    ]).flat();
    writeHistoryCache(sid, long as never);
    flushHistoryCacheWrites();
    await vi.waitFor(async () => expect((await readHistoryCache(sid))?.messages).toHaveLength(80), { timeout: loadScaled(1_000) });
    W.experimental = { move_writes_summary: false };
    expect(await plan()).toEqual({ carries: 'part', why: 'too_long' });
    W.experimental = {};
    expect(await plan()).toEqual({ carries: 'summary', why: 'too_long' });
  }, 60_000);

  /** This machine's standby copy of the lost host's org records (carry-org/copy), holding the session's transcript, memory and task list. */
  function lostHostCopy(taskId: string, sid: string): string {
    const copy = path.join(W.root, 'standby', 'carry-org', 'copy');
    fs.rmSync(copy, { recursive: true, force: true });
    const f = `${W.homes.cloud}/tasks/${taskId}`.replace(/[^a-zA-Z0-9]/g, '-');
    write(path.join(copy, 'projects', f, `${sid}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'standby-u1', timestamp: '2026-11-07T04:10:00.000Z' })}\n`);
    write(path.join(copy, 'projects', f, 'memory', 'MEMORY.md'), '- [Codename](codename.md)\n');
    write(path.join(copy, 'projects', f, 'memory', 'codename.md'), 'The codename is OSPREY.\n');
    write(path.join(copy, 'tasks', sid, '1.json'), JSON.stringify({ id: '1', subject: 'Finish the fast path', status: 'in_progress' }));
    fs.mkdirSync(path.join(W.homes.__local__, '.claude'), { recursive: true });
    __setOrgCarryCopyForTesting(copy);
    __setRecordsIoForTesting(folderRecordsIo({ homes: W.homes, writes: [] }));
    return copy;
  }

  it('an org node\'s records come from this machine\'s standby copy of them: memory placed, transcript kept, open items named', async () => {
    const { taskId, sid } = await taskOnLostCloud();
    lostHostCopy(taskId, sid);
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', source: 'leader-follow', carryRecords: true });
    expect(res.state).toBe('done');
    const sw = (await getTask(taskId)).engine_switch!;
    expect(sw.records?.memory).toMatchObject({ files: 2, placed: 2, verified: true });
    expect(fs.readFileSync(sw.records!.transcript!.path, 'utf8')).toContain('standby-u1');
    expect(sw.records?.missed.join(' ')).toContain('scheduled tasks');
    const destTaskDir = `${W.homes.__local__}/tasks/${taskId}`;
    const mem = path.join(W.homes.__local__, '.claude', 'projects', destTaskDir.replace(/[^a-zA-Z0-9]/g, '-'), 'memory', 'codename.md');
    expect(fs.readFileSync(mem, 'utf8')).toBe('The codename is OSPREY.\n');
    const ctx = (await getSessionByClaudeId(res.sessionId!))?.switchContext?.text ?? '';
    expect(ctx).toContain('cloud could not be reached');
    expect(ctx).toContain('#1 [in_progress] Finish the fast path');
    expect(W.starts.at(-1)?.forkedFromSessionId).toBeUndefined();
  }, 60_000);

  it('a node that ran in a worktree: the copy\'s memory of its repository comes; a copy with none says the memory stays', async () => {
    const { taskId, sid } = await taskOnLostCloud('cloud-sid-worktree');
    const copy = lostHostCopy(taskId, sid);
    const own = path.join(copy, 'projects', `${W.homes.cloud}/tasks/${taskId}`.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
    fs.rmSync(own, { recursive: true });
    write(path.join(copy, 'projects', '-code-marina', 'memory', 'codename.md'), 'The codename is OSPREY.\n');
    await updateSessionRecord(sid, { memoryFolder: '-code-marina' });
    expect((await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', source: 'leader-follow', carryRecords: true })).state).toBe('done');
    expect((await getTask(taskId)).engine_switch?.records?.memory).toMatchObject({ placed: 1, verified: true });

    const none = await taskOnLostCloud('cloud-sid-nomemory');
    const bare = lostHostCopy(none.taskId, none.sid);
    fs.rmSync(path.join(bare, 'projects', `${W.homes.cloud}/tasks/${none.taskId}`.replace(/[^a-zA-Z0-9]/g, '-'), 'memory'), { recursive: true });
    const r = await requestEngineSwitch({ taskId: none.taskId, engine: 'claude', host: 'local', source: 'leader-follow', carryRecords: true });
    expect((await getSessionByClaudeId(r.sessionId!))?.switchContext?.text).toContain('holds no memory of the old folder');
  }, 60_000);

  it('with the second tier on, it continues the standby\'s copy of the transcript itself, and says how old that copy is', async () => {
    W.experimental = { move_resumes_transcript: true };
    W.claudeVersion = '2.1.322 (Claude Code)';
    const { taskId, sid } = await taskOnLostCloud('cloud-sid-fork');
    lostHostCopy(taskId, sid);
    // Walnut's own copy holds nothing newer than the standby's.
    writeHistoryCache(sid, [{ role: 'user', text: 'Make the parser faster', timestamp: '2026-11-07T04:10:00Z' }] as never);
    flushHistoryCacheWrites();
    await vi.waitFor(async () => expect((await readHistoryCache(sid))?.messages).toHaveLength(1), { timeout: loadScaled(1_000) });
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', source: 'leader-follow', carryRecords: true });
    expect(res.state).toBe('done');
    expect(W.starts.at(-1)?.forkedFromSessionId).toBe(sid);
    expect((await getTask(taskId)).engine_switch?.records?.resumed?.asOf).toBe('2026-11-07T04:10:00.000Z');
    const ctx = (await getSessionByClaudeId(res.sessionId!))?.switchContext?.text ?? '';
    expect(ctx).toContain('the standby\'s copy of the earlier session\'s transcript, as of its newest entry at 2026-11-07T04:10:00.000Z');
  }, 60_000);

  it('a standby copy behind Walnut\'s own copy of the conversation is not forked: the conversation goes as text, whole', async () => {
    W.experimental = { move_resumes_transcript: true };
    W.claudeVersion = '2.1.322 (Claude Code)';
    const { taskId, sid } = await taskOnLostCloud('cloud-sid-behind');
    lostHostCopy(taskId, sid);
    // A turn after the standby's last batch: only Walnut's copy has it.
    writeHistoryCache(sid, [
      { role: 'user', text: 'Make the parser faster', timestamp: '2026-11-07T04:00:00Z' },
      { role: 'assistant', text: 'Committed the fast path; the word is PETREL.', timestamp: '2026-11-07T04:20:00Z' },
    ] as never);
    flushHistoryCacheWrites();
    await vi.waitFor(async () => expect((await readHistoryCache(sid))?.messages).toHaveLength(2), { timeout: loadScaled(1_000) });
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', source: 'leader-follow', carryRecords: true });
    expect(res.state).toBe('done');
    expect(W.starts.at(-1)?.forkedFromSessionId).toBeUndefined();
    expect((await getTask(taskId)).engine_switch?.records?.resumeRefused).toContain('older than Walnut\'s own copy');
    const ctx = (await getSessionByClaudeId(res.sessionId!))?.switchContext?.text ?? '';
    expect(ctx).toContain('PETREL');
  }, 60_000);

  it('moves at once with Walnut\'s copy of the conversation, nothing copied, the old session stopped and told apart', async () => {
    const { taskId, sid } = await taskOnLostCloud();
    writeHistoryCache(sid, [
      { role: 'user', text: 'Make the parser faster', timestamp: '2026-11-07T04:00:00Z' },
      { role: 'assistant', text: 'Committed the fast path; the word is PETREL.', timestamp: '2026-11-07T04:10:00Z' },
    ] as never);
    flushHistoryCacheWrites();
    await vi.waitFor(async () => expect((await readHistoryCache(sid))?.messages).toHaveLength(2), { timeout: loadScaled(1_000) });
    await mutateStore((st) => {
      st.queues[sid] = [{ id: 'qm-wait', sessionId: sid, message: 'one more thing', status: 'parked', createdAt: new Date().toISOString() } as never];
    }, false, true);

    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: 'Carry on.', source: 'test' });

    expect(res).toMatchObject({ state: 'done', taskId, fromSessionId: sid, fromHost: 'cloud' });
    expect(res.moved?.join(' ')).toMatch(/Nothing was copied: cloud could not be reached/);
    const destTaskDir = `${W.homes.__local__}/tasks/${taskId}`;
    expect(W.starts).toHaveLength(1);
    expect(W.starts[0]).toMatchObject({ taskIdPrefix: taskId, host: '__local__', cwd: destTaskDir });
    const message = String(W.starts[0].message);
    expect(message).toContain('This task moved from cloud to this Mac');
    expect(message).toContain('cloud could not be reached');
    expect(message).toContain('the word is PETREL');
    expect(message).toContain('Walnut\'s own copy');
    expect(message).toContain('Carry on.');
    const { parseHinted } = await import('../../../src/core/hints/hint-format.js');
    const { transcriptSentBy } = await import('../../../src/core/sessions/transcript-sent-by.js');
    expect(transcriptSentBy({ role: 'user', text: parseHinted(message).text })).toBe('agent');
    // The old session was stopped (here: the stubbed stop) and is the task's history now.
    expect(W.stops).toEqual([sid]);
    expect(await getSessionByClaudeId(sid)).toMatchObject({ archived: true, supersededBy: res.sessionId });
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(res.sessionId);
    expect((await getStore()).queues[res.sessionId!]?.map((r) => r.id)).toContain('qm-wait');
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', move: true, from_host: 'cloud', from_host_lost: { error: expect.stringContaining('timed out') } });
  }, 60_000);

  /** The copy's conversation of a session on the lost host, as the move reads it, and what its record says. */
  const LOST_TURN_CASES: Array<{ name: string; rows: unknown[]; running: boolean; note: boolean; processing?: true }> = [
    { name: 'it ends on the person\'s message', running: false, note: true, rows: [
      { role: 'user', text: 'Make the parser faster' }, { role: 'assistant', text: 'Committed the fast path; the word is PETREL.' },
      { role: 'user', text: 'Now push it and tell the team' }] },
    { name: 'it ends on another session\'s mail', running: false, note: true, rows: [
      { role: 'user', text: 'Make the parser faster' }, { role: 'assistant', text: 'Committed the fast path; the word is PETREL.' },
      { role: 'user', text: '<walnut-message kind="peer-note" from="Lead">Now push it and tell the team</walnut-message>' }] },
    { name: 'its record says a turn runs, its last words were progress', running: true, note: true, rows: [
      { role: 'user', text: 'Now push it and tell the team' }, { role: 'assistant', text: 'Pushing now.' }] },
    { name: 'its queue still holds the message its turn took, its record idle and its last words an answer', running: false, note: true, processing: true, rows: [
      { role: 'user', text: 'Now push it and tell the team' }, { role: 'assistant', text: 'Pushed; the team knows.' }] },
    { name: 'its last turn was answered and nothing runs', running: false, note: false, rows: [
      { role: 'user', text: 'Now push it and tell the team' }, { role: 'assistant', text: 'Pushed; the team knows.' }] },
  ];

  it.each(LOST_TURN_CASES)('off a lost host when $name: the outcome of a turn under way there is said unknown, and no turn runs', async ({ rows, running, note, processing }) => {
    const { taskId, sid } = await taskOnLostCloud(`cloud-sid-${Math.random().toString(36).slice(2, 8)}`);
    await updateSessionRecord(sid, { process_status: running ? 'running' : 'idle' } as never);
    if (processing) {
      await mutateStore((st) => {
        st.queues[sid] = [{ id: 'qm-lost', sessionId: sid, message: 'Now push it and tell the team', status: 'processing', enqueuedAt: new Date().toISOString() } as never];
      }, false, true);
    }
    writeHistoryCache(sid, rows.map((r, i) => ({ ...(r as object), timestamp: `2026-11-07T04:0${i}:00Z` })) as never);
    flushHistoryCacheWrites();
    await vi.waitFor(async () => expect((await readHistoryCache(sid))?.messages).toHaveLength(rows.length), { timeout: loadScaled(1_000) });
    const { LOST_TURN_NOTE } = await import('../../../src/core/sessions/engine-switch.js');
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', source: 'leader-follow', carryRecords: true });
    expect(res.state).toBe('done');
    // No message: the new session starts no turn, so the push is not done a second time by itself.
    expect(String(W.starts.at(-1)?.message ?? '')).toBe('');
    const ctx = (await getSessionByClaudeId(res.sessionId!))?.switchContext?.text ?? '';
    expect(ctx).toContain('Now push it and tell the team');
    if (note) expect(ctx).toContain(LOST_TURN_NOTE);
    else expect(ctx).not.toContain(LOST_TURN_NOTE);
  }, 60_000);

  it('off a lost host whose turn failed: the new session answers at once, told to check which steps already ran, and says it once', async () => {
    const { taskId, sid } = await taskOnLostCloud('cloud-sid-failed');
    await updateSessionRecord(sid, { process_status: 'idle' } as never);
    writeHistoryCache(sid, [
      { role: 'user', text: 'Now push it and tell the team', timestamp: '2026-11-07T04:00:00Z' },
      { role: 'system', systemVariant: 'error', text: 'API Error: overloaded', timestamp: '2026-11-07T04:01:00Z' },
    ] as never);
    flushHistoryCacheWrites();
    await vi.waitFor(async () => expect((await readHistoryCache(sid))?.messages).toHaveLength(2), { timeout: loadScaled(1_000) });
    const { LOST_TURN_NOTE } = await import('../../../src/core/sessions/engine-switch.js');
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', source: 'leader-follow', carryRecords: true });
    expect(res.state).toBe('done');
    const message = String(W.starts.at(-1)?.message ?? '');
    expect(message).toContain('Now push it and tell the team');
    expect(message).toContain('its machine could not be reached, so some of its steps may already have run there');
    expect(message).not.toContain(LOST_TURN_NOTE);
  }, 60_000);

  it('with no copy of the conversation it starts from what Walnut recorded of the task', async () => {
    const { taskId } = await taskOnLostCloud();
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: '', source: 'test' });
    expect(res).toMatchObject({ state: 'done' });
    const carried = String(W.starts[0].message || '') + JSON.stringify((await getSessionByClaudeId(res.sessionId!))?.switchContext ?? {});
    expect(carried).toContain('Walnut holds no copy of the earlier conversation');
    expect(carried).toContain('ALBATROSS');
  }, 60_000);

  it('a host down for only a moment is not gone: the move is refused with why and when to try again (it was a 502)', async () => {
    const { taskId } = await taskOnLostCloud();
    __setHostProbeForTesting(async () => ({ reachable: false, error: 'ssh: Operation timed out' }), { lostSince: () => Date.now() - 20_000 });
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: 'x', source: 'test' }))
      .rejects.toMatchObject({ status: 409, code: 'host_unreachable', message: expect.stringMatching(/cannot move off cloud yet: cloud has been unreachable for only 20 s.*2 minutes/) });
    expect(W.starts).toHaveLength(0);
    expect(W.stops).toHaveLength(0);
  }, 60_000);

  it('an ACP session on a gone host is refused: its worker could not be stopped once the host is back', async () => {
    const { taskId, sid } = await taskOnLostCloud();
    await updateSessionRecord(sid, { engine: 'codex' } as never);
    await expect(requestEngineSwitch({ taskId, engine: 'codex', host: 'local', message: 'x', source: 'test' })).rejects.toMatchObject({ code: 'host_lost_acp' });
    expect(W.starts).toHaveLength(0);
    expect(W.stops).toHaveLength(0);
  }, 60_000);

  it('a host that answers keeps the usual rule: the move waits for its running turn', async () => {
    const { taskId } = await taskOnLostCloud();
    __setHostProbeForTesting(async () => ({ reachable: true }));
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: 'x', source: 'test' })).resolves.toMatchObject({ state: 'pending' });
  }, 60_000);
});

// 2026-11-08: a task moved to another host and back kept its first session's CLI alive the whole
// time (its record said stopped, so the move neither waited for its turn nor stopped it), and the
// move back set the work up in a second copy beside the task's own folder; the old CLI then took
// that copy for a leftover and removed it under the new session.
describe('task_move leaves exactly one live session, there and back', () => {
  // Both hosts answer (the test daemons hold no pooled link, so the probe says so).
  beforeEach(() => { __setHostProbeForTesting(async () => ({ reachable: true })); });
  afterEach(() => { __setHostProbeForTesting(null); });
  /** The live sessions of the task: what the owners say still runs, among its sessions. */
  async function liveSessions(): Promise<string[]> {
    return [...W.owner.entries()].filter(([, v]) => v.alive).map(([sid]) => sid);
  }

  it('a record that says stopped over a CLI mid-turn: the move waits for that turn, then stops it through its owner before the new session starts', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    await updateSessionRecord(sid, { process_status: 'stopped', status_reason: 'normal_completion' } as never);
    W.owner.set(sid, { alive: true, hold: 'turn' });
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    expect(res).toMatchObject({ state: 'pending', host: 'cloud' });
    expect(W.starts).toHaveLength(0);
    expect(W.stops).toHaveLength(0);
    // Its turn ends: the move runs, and the old CLI is stopped before anything starts.
    W.owner.set(sid, { alive: true, hold: 'idle' });
    const done = await runEngineSwitch(taskId, (await getTask(taskId)).engine_switch!);
    expect(done).toMatchObject({ state: 'done', fromSessionId: sid, host: 'cloud' });
    expect(W.stopsAtStart).toEqual([[sid]]);
    expect(await liveSessions()).toEqual([]);
  }, 120_000);

  it('a stop its owner does not confirm while the old CLI runs: the move is refused, nothing starts, nothing is copied', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'idle' });
    W.stopRefused.add(sid);
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }))
      .rejects.toMatchObject({ status: 409, code: 'old_session_live' });
    // Its stop did not take: the old session was never stopped, so the record does not say it was.
    expect((await getTask(taskId)).engine_switch?.old_stopped).toBeUndefined();
    expect(W.starts).toHaveLength(0);
    expect(fs.existsSync(`${W.homes.cloud}/tasks/${taskId}/marina`)).toBe(false);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    expect((await getSessionByClaudeId(sid))?.archived).toBeFalsy();
  }, 120_000);

  it('there and back: one live session at every step, and the work returns into the copy it left', async () => {
    const { taskId, sid, clone } = await taskInSharedCheckout();
    // The task's session runs in its own clone this time (the usual case).
    await updateSessionRecord(sid, { cwd: clone } as never);
    W.owner.set(sid, { alive: true, hold: 'idle' });
    const there = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on there.', source: 'test' });
    expect(there).toMatchObject({ state: 'done', host: 'cloud' });
    const cloudSid = there.sessionId!;
    const cloudClone = `${W.homes.cloud}/tasks/${taskId}/marina`;
    expect(W.starts[0]).toMatchObject({ cwd: cloudClone });
    expect(W.stopsAtStart[0]).toEqual([sid]);
    W.owner.set(cloudSid, { alive: true, hold: 'idle' });
    expect(await liveSessions()).toEqual([cloudSid]);
    // What it left on the Mac is recorded with the new session, for the way back.
    const leftCopies = (await getSessionByClaudeId(cloudSid))?.engineSwitch?.leftCopies ?? [];
    expect(leftCopies.map((l) => l.path)).toContain(clone);
    // Work on the cloud host: a commit and a new uncommitted edit.
    write(path.join(cloudClone, 'cloud.txt'), 'made on the cloud\n');
    git(cloudClone, ['add', 'cloud.txt']);
    git(cloudClone, ['commit', '-q', '-m', 'work done on the cloud']);
    write(path.join(cloudClone, 'b.txt'), 'b edited again on the cloud\n');
    const cloudHead = git(cloudClone, ['rev-parse', 'HEAD']);
    W.history[cloudSid] = [{ role: 'user', text: 'Carry on there.', timestamp: '2026-11-08T09:00:00Z' }, { role: 'assistant', text: 'Done on the cloud; word OSPREY.', timestamp: '2026-11-08T09:05:00Z' }];

    const back = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: 'Carry on here.', source: 'test' });
    expect(back).toMatchObject({ state: 'done', host: '__local__', fromSessionId: cloudSid });
    const macSid = back.sessionId!;
    // The task's own folder, never a second copy beside it.
    expect(W.starts[1]).toMatchObject({ cwd: clone, host: '__local__' });
    expect(fs.existsSync(`${W.homes.__local__}/tasks/${taskId}/marina-2`)).toBe(false);
    expect(W.stopsAtStart[1]).toEqual([sid, cloudSid]);
    W.owner.set(macSid, { alive: true, hold: 'idle' });
    expect(await liveSessions()).toEqual([macSid]);
    // Everything done on the cloud is in it.
    expect(git(clone, ['rev-parse', 'HEAD'])).toBe(cloudHead);
    expect(git(clone, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('wt/move');
    expect(fs.readFileSync(path.join(clone, 'cloud.txt'), 'utf8')).toBe('made on the cloud\n');
    expect(fs.readFileSync(path.join(clone, 'b.txt'), 'utf8')).toBe('b edited again on the cloud\n');
    expect(fs.readFileSync(path.join(clone, 'scratch.txt'), 'utf8')).toBe('untracked of the task\n');
    // What the copy still held from when the work left is kept, never thrown away.
    expect(git(clone, ['stash', 'list'])).toContain('walnut: what this checkout held when its work moved away');
    const said = back.moved!.join('\n');
    expect(said).toContain('back in the folder it left there');
    expect(said).toContain('git stash');
    // One task, one active session, the others its history.
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(macSid);
    expect(await getSessionByClaudeId(sid)).toMatchObject({ archived: true });
    expect(await getSessionByClaudeId(cloudSid)).toMatchObject({ archived: true, supersededBy: macSid });
  }, 180_000);

  it('a move back finds the copy it left changed since: that copy stays as it is, the work comes back in a new folder', async () => {
    const { taskId, sid, clone } = await taskInSharedCheckout();
    await updateSessionRecord(sid, { cwd: clone } as never);
    const there = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on there.', source: 'test' });
    expect(there).toMatchObject({ state: 'done' });
    // Someone wrote in the copy the work left on the Mac.
    write(path.join(clone, 'later.txt'), 'written after the move\n');
    // The Mac knows its own checkout of the repository: the new copy clones from it.
    await recordRepoPath('__local__', repoKey(URL, 'marina'), shared);
    const before = git(clone, ['rev-parse', 'HEAD']);

    const back = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: 'Carry on here.', source: 'test' });
    expect(back).toMatchObject({ state: 'done', host: '__local__' });
    const fresh = `${W.homes.__local__}/tasks/${taskId}/marina-2`;
    expect(W.starts[1]).toMatchObject({ cwd: fresh });
    expect(git(clone, ['rev-parse', 'HEAD'])).toBe(before);
    expect(fs.readFileSync(path.join(clone, 'later.txt'), 'utf8')).toBe('written after the move\n');
    expect(git(clone, ['stash', 'list'])).toBe('');
    expect(back.moved!.join('\n')).toMatch(/marina stayed as it was \(.*changed since the work left it\); this work is in .*marina-2/);
  }, 180_000);

  /** Moves the task there and back after `meanwhile` ran on both copies; returns where the work came back. */
  async function thereAndBack(meanwhile: (o: { clone: string; cloudClone: string }) => void) {
    const { taskId, sid, clone } = await taskInSharedCheckout();
    await updateSessionRecord(sid, { cwd: clone } as never);
    const there = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on there.', source: 'test' });
    expect(there).toMatchObject({ state: 'done' });
    const cloudClone = `${W.homes.cloud}/tasks/${taskId}/marina`;
    meanwhile({ clone, cloudClone });
    await recordRepoPath('__local__', repoKey(URL, 'marina'), shared);
    const back = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: 'Carry on here.', source: 'test' });
    expect(back).toMatchObject({ state: 'done', host: '__local__' });
    return { clone, cwd: String(W.starts[1]!.cwd), fresh: `${W.homes.__local__}/tasks/${taskId}/marina-2`, back };
  }

  it('a copy whose branch moved on while HEAD sat elsewhere stays as it is: checking the branch out would drop that commit', async () => {
    let later = '';
    const r = await thereAndBack(({ clone }) => {
      git(clone, ['stash', 'push', '-q', '--include-untracked']);
      git(clone, ['commit', '-q', '--allow-empty', '-m', 'made on the Mac after the move']);
      later = git(clone, ['rev-parse', 'HEAD']);
      git(clone, ['checkout', '-q', 'main']);
    });
    expect(r.cwd).toBe(r.fresh);
    expect(git(r.clone, ['rev-parse', 'refs/heads/wt/move'])).toBe(later);
    expect(git(r.clone, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main');
  }, 180_000);

  it('a copy that holds a file the work brings as untracked (ignored there) stays as it is', async () => {
    const r = await thereAndBack(({ clone }) => {
      git(clone, ['stash', 'push', '-q', '--include-untracked']);
      fs.appendFileSync(path.join(clone, '.git', 'info', 'exclude'), 'scratch.txt\n');
      write(path.join(clone, 'scratch.txt'), 'the Mac copy of scratch\n');
    });
    expect(r.cwd).toBe(r.fresh);
    expect(fs.readFileSync(path.join(r.clone, 'scratch.txt'), 'utf8')).toBe('the Mac copy of scratch\n');
    expect(fs.readFileSync(path.join(r.fresh, 'scratch.txt'), 'utf8')).toBe('untracked of the task\n');
  }, 180_000);

  it('work pushed while away travels with no bundle: the copy it left fetches it from its remote and the work returns into it', async () => {
    const bare = path.join(W.root, 'world', 'remote.git');
    let pushed = '';
    const r = await thereAndBack(({ clone, cloudClone }) => {
      write(path.join(cloudClone, 'cloud.txt'), 'made on the cloud\n');
      git(cloudClone, ['add', 'cloud.txt']);
      git(cloudClone, ['commit', '-q', '-m', 'pushed from the cloud']);
      git(cloudClone, ['remote', 'add', 'up', bare]);
      git(cloudClone, ['push', '-q', 'up', 'wt/move']);
      pushed = git(cloudClone, ['rev-parse', 'HEAD']);
      // The Mac copy's remote is that repository; its own objects lack the pushed commit.
      git(clone, ['remote', 'set-url', 'origin', bare]);
    });
    expect(r.cwd).toBe(r.clone);
    expect(git(r.clone, ['rev-parse', 'HEAD'])).toBe(pushed);
    expect(fs.readFileSync(path.join(r.clone, 'cloud.txt'), 'utf8')).toBe('made on the cloud\n');
  }, 180_000);
});

describe('task_move cut short by this server\'s stop (a deploy)', () => {
  // 2026-11-12: three moves from this Mac died 1 to 2 s after a deploy began, each recorded as
  // "Walnut is not connected to this Mac right now." and each asked for again by hand.
  afterEach(() => { resetServerStopping(); });

  /** Both hosts' daemons, with `hook` run on each command first (it may stop the server, or answer itself). */
  const hooked = (hook: (host: string, cmd: string, run: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>> | null) => {
    __setTransferConnectionResolverForTesting(async (host) => {
      if (!W.homes[host]) return [];
      const d = daemonFor(host);
      return [{ hasCapability: d.hasCapability, send: (cmd, p, t) => hook(host, cmd, () => d.send(cmd, p, t)) ?? d.send(cmd, p, t) }];
    });
  };
  /** The next boot: links back, the startup pass runs, and the switch lands. */
  const reboot = async (taskId: string) => {
    resetServerStopping();
    __setTransferConnectionResolverForTesting(async (host) => (W.homes[host] ? [daemonFor(host)] : []));
    const { resumeEngineSwitches } = await import('../../../src/core/sessions/engine-switch-watch.js');
    expect(await resumeEngineSwitches()).toBe(1);
    await vi.waitFor(async () => { expect((await getTask(taskId)).engine_switch?.state).toBe('done'); }, { timeout: loadScaled(30_000), interval: 250 });
    return (await getTask(taskId)).engine_switch!;
  };
  const marinas = (dir: string) => fs.readdirSync(dir).filter((n) => n.startsWith('marina')).sort();

  it('a set-up the stop cut off before its answer is in doubt, and the rerun sets the work up in that copy, never beside it', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    const head = git(clone, ['rev-parse', 'HEAD']);
    const destTaskDir = `${W.homes.cloud}/tasks/${taskId}`;
    const dest = `${destTaskDir}/marina`;
    // The target sets the clone up, then the stop closes the link before its answer comes back.
    let cut = false;
    hooked((host, cmd, run) => (host === 'cloud' && cmd === 'transfer.apply' && !cut ? (async () => {
      await run();
      cut = true;
      markServerStopping(); noteServerStopReason('deploy');
      throw markLinkFailure(new Error('DaemonConnection not connected to cloud: the link stopped answering'), 'lost');
    })() : null));
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }))
      .rejects.toMatchObject({ code: 'server_restarting' });
    const paused = (await getTask(taskId)).engine_switch!;
    expect(paused.state).toBe('switching');
    expect(paused.interrupted?.applied).toBeUndefined();
    expect(paused.interrupted?.in_doubt).toEqual([{ kind: 'repo', source: clone, dest }]);
    expect(fs.existsSync(`${dest}/.git`)).toBe(true);

    const done = await reboot(taskId);
    expect(done.interrupted).toBeUndefined();
    expect(W.starts).toHaveLength(1);
    expect(W.starts[0]).toMatchObject({ cwd: dest });
    expect(marinas(destTaskDir)).toEqual(['marina']);
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(head);
    expect(fs.readFileSync(`${dest}/b.txt`, 'utf8')).toBe('b edited by the task\n');
    expect(fs.readFileSync(`${dest}/scratch.txt`, 'utf8')).toBe('untracked of the task\n');
  }, 180_000);

  /** A move this server's stop cut, then the next boot before its resume ran, with a message that came in between. */
  const cutThenHeld = async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    let cut = false;
    hooked((host, cmd) => {
      if (host === 'cloud' && cmd === 'transfer.apply' && !cut) { cut = true; markServerStopping(); noteServerStopReason('deploy'); }
      return null;
    });
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' })).rejects.toMatchObject({ code: 'server_restarting' });
    resetServerStopping();
    const { noteCutMoves } = await import('../../../src/core/sessions/switch-flight.js');
    expect(noteCutMoves([await getTask(taskId)])).toBe(1);
    expect((await performSessionSend({ to: taskId, text: 'HERON', expectReply: false })).targetSessionId).toBe(sid);
    return { taskId, sid };
  };
  const herons = async () => Object.entries((await getStore()).queues).flatMap(([to, q]) => q.filter((r) => r.message.includes('HERON')).map((r) => ({ to, status: r.status, parked: r.parkedReason })));

  it('what comes for the task after the restart, before the move goes on, goes with it into the new session, once', async () => {
    const { taskId, sid } = await cutThenHeld();
    expect(await herons()).toEqual([{ to: sid, status: 'parked', parked: MOVE_HELD_REASON }]);
    const done = await reboot(taskId);
    expect(await herons()).toEqual([{ to: done.session_id, status: 'pending', parked: undefined }]);
  }, 180_000);

  it('what was held for a move that then does not run is the old session\'s again, never held for good', async () => {
    const { taskId, sid } = await cutThenHeld();
    // Its session is in a turn at the boot, so the move waits; then it is called off.
    W.owner.set(sid, { alive: true, hold: 'turn' });
    __setTransferConnectionResolverForTesting(async (host) => (W.homes[host] ? [daemonFor(host)] : []));
    const { resumeEngineSwitches } = await import('../../../src/core/sessions/engine-switch-watch.js');
    expect(await resumeEngineSwitches()).toBe(1);
    expect((await getTask(taskId)).engine_switch?.state).toBe('pending');
    const { cancelPendingSwitch } = await import('../../../src/core/sessions/engine-switch.js');
    expect(await cancelPendingSwitch(taskId)).toEqual({ cancelled: true });
    expect(await herons()).toEqual([{ to: sid, status: 'pending', parked: undefined }]);
  }, 180_000);

  it('a switch that takes the place of a move waiting to run again carries what was held for it, free to be sent', async () => {
    const { taskId, sid } = await cutThenHeld();
    W.owner.set(sid, { alive: true, hold: 'turn' });
    const { resumeEngineSwitches } = await import('../../../src/core/sessions/engine-switch-watch.js');
    expect(await resumeEngineSwitches()).toBe(1);
    W.owner.set(sid, { alive: true, hold: 'idle' });
    const res = await requestEngineSwitch({ taskId, engine: 'codex', source: 'test' });
    expect(res.state).toBe('done');
    expect(await herons()).toEqual([{ to: res.sessionId, status: 'pending', parked: undefined }]);
  }, 180_000);

  it('one cut move whose resume fails holds up no other, and stays held itself until it is decided', async () => {
    const { taskId } = await cutThenHeld();
    const bad = { taskId: (await addTask({ title: 'Mend the pier', project: 'Marina' } as never)).task.id, sid: 'bad-sid' };
    await createSessionRecord(bad.sid, bad.taskId, 'Marina', shared);
    // A row the queue cannot store makes that task's resume throw.
    await updateTaskRaw(bad.taskId, { engine_switch: { ...(await getTask(taskId)).engine_switch!, id: 'es-bad', from_session_id: bad.sid, held_rows: [null] } } as never);
    const { noteCutMoves } = await import('../../../src/core/sessions/switch-flight.js');
    expect(noteCutMoves([await getTask(bad.taskId)])).toBe(2);
    __setTransferConnectionResolverForTesting(async (host) => (W.homes[host] ? [daemonFor(host)] : []));
    const { resumeEngineSwitches } = await import('../../../src/core/sessions/engine-switch-watch.js');
    expect(await resumeEngineSwitches()).toBe(2);
    await vi.waitFor(async () => { expect((await getTask(taskId)).engine_switch?.state).toBe('done'); }, { timeout: loadScaled(30_000), interval: 250 });
    await vi.waitFor(() => { expect(isSwitching(taskId)).toBe(false); }, { timeout: loadScaled(10_000), interval: 50 });
    expect(isSwitching(bad.taskId)).toBe(true);
    // Called off meanwhile: the next pass drops the mark.
    await updateTaskRaw(bad.taskId, (cur) => ({ engine_switch: { ...cur.engine_switch!, state: 'failed', held_rows: undefined } }) as never);
    await resumeEngineSwitches();
    expect(isSwitching(bad.taskId)).toBe(false);
  }, 180_000);

  it('work that changed between the cut and the rerun reaches the copy the cut run made; the old one is never kept', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    const destTaskDir = `${W.homes.cloud}/tasks/${taskId}`;
    const dest = `${destTaskDir}/marina`;
    let applies = 0;
    hooked((host, cmd) => {
      if (host === 'cloud' && cmd === 'transfer.apply') applies++;
      // The stop comes right after the clone was set up: the next command finds it.
      if (applies === 1 && cmd !== 'transfer.apply') { markServerStopping(); noteServerStopReason('deploy'); }
      return null;
    });
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }))
      .rejects.toMatchObject({ code: 'server_restarting' });
    expect((await getTask(taskId)).engine_switch?.interrupted?.applied?.map((p) => p.dest)).toEqual([dest]);
    // Before the rerun, the task's own session (back on the old host) commits once more.
    write(path.join(clone, 'later.txt'), 'made after the cut\n');
    git(clone, ['add', 'later.txt']);
    git(clone, ['commit', '-q', '-m', 'after the cut']);
    const later = git(clone, ['rev-parse', 'HEAD']);

    await reboot(taskId);
    expect(W.starts).toHaveLength(1);
    expect(W.starts[0]).toMatchObject({ cwd: dest });
    expect(marinas(destTaskDir)).toEqual(['marina']);
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(later);
    expect(fs.readFileSync(`${dest}/later.txt`, 'utf8')).toBe('made after the cut\n');
    expect(fs.readFileSync(`${dest}/b.txt`, 'utf8')).toBe('b edited by the task\n');
  }, 180_000);

  it('a start the stop cut off is stopped through its owner before the rerun, even when the task still holds it', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    const cutSid = `moved-sid-${W.nextSid + 1}`;
    const nextSid = `moved-sid-${W.nextSid + 2}`;
    W.stopAtStart = true;
    // Its old session was stopped before the cut start: the pause says so, as a failure would (old_stopped).
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }))
      .rejects.toMatchObject({ code: 'server_restarting', oldStopped: true });
    W.stopAtStart = false;
    const paused = (await getTask(taskId)).engine_switch!;
    expect(paused.state).toBe('switching');
    expect(paused.old_stopped).toBe(true);
    expect(paused.interrupted?.unconfirmed_start?.since).toBeTruthy();
    // Its detach did not land (the store was closing): the task still holds the cut start.
    await updateSessionRecord(cutSid, { taskId, legacyTaskId: undefined, archived: false, archive_reason: undefined, supersededBy: undefined } as never);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(cutSid);

    const done = await reboot(taskId);
    // Never taken for the switch's new session: it had no record of taking over.
    expect(done.session_id).toBe(nextSid);
    expect(W.stops).toContain(cutSid);
    expect(W.stops.indexOf(cutSid)).toBeLessThan(W.stopsAtStart[1].length);
    expect(W.starts).toHaveLength(2);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(nextSid);
    expect((await getSessionByClaudeId(sid))?.supersededBy).toBe(nextSid);
  }, 180_000);

  it.each([
    ['its first run', undefined],
    ['a run after an earlier stop', { at: '2026-12-30T01:00:00Z', by: 'a deploy', cause: 'an earlier stop' }],
  ])('a server that died while the new session started, with no stop to say so: that start is no session that took over (%s)', async (_what, interrupted) => {
    const { taskId, sid } = await taskInSharedCheckout();
    const cutSid = `moved-sid-${W.nextSid + 1}`;
    const nextSid = `moved-sid-${W.nextSid + 2}`;
    W.stopAtStart = true;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' })).rejects.toMatchObject({ code: 'server_restarting' });
    W.stopAtStart = false;
    // As a power loss leaves it: the task holds the start, and its record says only since when it was starting.
    const { starting_since: since } = (await getTask(taskId)).engine_switch!;
    expect(since).toBeTruthy();
    await updateSessionRecord(cutSid, { taskId, legacyTaskId: undefined, archived: false, archive_reason: undefined, supersededBy: undefined } as never);
    await updateTaskRaw(taskId, (cur) => ({ engine_switch: { ...cur.engine_switch!, interrupted, old_stopped: undefined, error: undefined } }));
    const done = await reboot(taskId);
    expect(done.session_id).toBe(nextSid);
    expect(done.starting_since).toBeUndefined();
    expect(W.stops.indexOf(cutSid)).toBeGreaterThanOrEqual(0);
    expect(W.stops.indexOf(cutSid)).toBeLessThan(W.stopsAtStart[1].length);
    expect((await getSessionByClaudeId(sid))?.supersededBy).toBe(nextSid);
  }, 180_000);

  it('a start the stop cut off that the task already let go of (its detach landed) is stopped through its owner before the rerun too', async () => {
    const { taskId } = await taskInSharedCheckout();
    const cutSid = `moved-sid-${W.nextSid + 1}`;
    W.stopAtStart = true;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }))
      .rejects.toMatchObject({ code: 'server_restarting' });
    W.stopAtStart = false;
    // The start never answered with its id, and the task let it go: only the task's legacy ids name it.
    expect((await getTask(taskId)).engine_switch?.interrupted?.unconfirmed_start?.session_id).toBeUndefined();
    expect((await getTask(taskId)).legacy_session_ids).toContain(cutSid);
    expect((await taskConversation(taskId))?.claudeSessionId).not.toBe(cutSid);
    await reboot(taskId);
    expect(W.stops).toContain(cutSid);
    expect(W.stops.indexOf(cutSid)).toBeLessThan(W.stopsAtStart[1].length);
    expect(W.starts).toHaveLength(2);
  }, 180_000);

  it('is paused, not failed, says so plainly, and runs again by itself at the next boot without making its work twice', async () => {
    const { taskId, sid, clone } = await taskInSharedCheckout();
    const head = git(clone, ['rev-parse', 'HEAD']);
    const destTaskDir = `${W.homes.cloud}/tasks/${taskId}`;
    const dest = `${destTaskDir}/marina`;
    // The deploy begins right after the target set the first piece (the clone) up: from then on
    // every daemon link this server holds is closing (stopServer marks the stop before that).
    let applies = 0;
    __setTransferConnectionResolverForTesting(async (host) => {
      if (!W.homes[host]) return [];
      const d = daemonFor(host);
      return [{
        hasCapability: d.hasCapability,
        send: async (cmd, p, t) => {
          const r = await d.send(cmd, p, t);
          if (cmd === 'transfer.apply' && r.ok !== false && ++applies === 1) { markServerStopping(); noteServerStopReason('deploy'); }
          return r;
        },
      }];
    });

    const cut = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }).then(() => null, (e: unknown) => e);
    expect(cut).toMatchObject({ code: 'server_restarting', status: 503 });
    const said = (cut as Error).message;
    expect(said).toContain('The Walnut server restarted (a deploy) while the move to cloud ran. Nothing was lost');
    expect(said).toContain('runs again by itself');
    expect(said).not.toMatch(/not connected/);
    // Nothing put back on a server going down; the claim's `switching` stays for the next boot.
    const paused = (await getTask(taskId)).engine_switch!;
    expect(paused).toMatchObject({ state: 'switching', move: true, error: said, interrupted: { by: 'a deploy' } });
    expect(paused.interrupted?.cause).toMatch(/restarting \(a deploy\)/);
    expect(paused.interrupted?.applied?.map((p) => p.dest)).toEqual([dest]);
    expect(W.starts).toHaveLength(0);
    expect((await getSessionByClaudeId(sid))?.archived).toBe(true);

    // The next boot: the links are back, and the startup pass picks the switch up.
    resetServerStopping();
    __setTransferConnectionResolverForTesting(async (host) => (W.homes[host] ? [daemonFor(host)] : []));
    const { resumeEngineSwitches } = await import('../../../src/core/sessions/engine-switch-watch.js');
    expect(await resumeEngineSwitches()).toBe(1);
    await vi.waitFor(async () => { expect((await getTask(taskId)).engine_switch?.state).toBe('done'); }, { timeout: loadScaled(30_000), interval: 250 });

    const done = (await getTask(taskId)).engine_switch!;
    expect(done.error).toBeUndefined();
    expect(done.interrupted).toBeUndefined();
    // One new session, in the clone the cut run had set up: nothing made a second time beside it.
    expect(W.starts).toHaveLength(1);
    expect(W.starts[0]).toMatchObject({ taskIdPrefix: taskId, host: 'cloud', cwd: dest });
    expect(fs.readdirSync(destTaskDir).filter((n) => n.startsWith('marina')).sort()).toEqual(['marina']);
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(head);
    expect(fs.readFileSync(`${dest}/b.txt`, 'utf8')).toBe('b edited by the task\n');
    // The piece the deploy cut off came in the second run.
    expect(fs.readFileSync(`${destTaskDir}/plan.md`, 'utf8')).toBe('# the task\'s plan\n');
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(done.session_id);
    expect(done.session_id).not.toBe(sid);
  }, 180_000);
});

describe('task_move through a dropped link', () => {
  // 2026-11-12: the link to a dev host dropped every few minutes while a move uploaded (once for
  // 9 minutes), and each drop failed the whole move with "Walnut is not connected to <host>".
  afterEach(() => { __setLinkWaitPollForTesting(null); });

  it('waits for the link to come back and goes on from the chunk it reached; the move completes', async () => {
    const { taskId, sid, clone } = await taskInSharedCheckout();
    const head = git(clone, ['rev-parse', 'HEAD']);
    __setLinkWaitPollForTesting(100);
    let writes = 0;
    let downUntil = 0;
    let dropped = 0;
    let marker = '';
    __setTransferConnectionResolverForTesting(async (host) => {
      if (!W.homes[host]) return [];
      if (host === 'cloud' && Date.now() < downUntil) return [];
      const d = daemonFor(host);
      return [{
        hasCapability: d.hasCapability,
        send: async (cmd, p, t) => {
          // The second part onto the cloud host: the link goes away under it, for 1.5 s.
          if (host === 'cloud' && cmd === 'fs.writePart' && ++writes === 2) {
            dropped++;
            // While the move runs, its marker holds a deploy (running-switches.ts).
            marker = fs.readFileSync(path.join(WALNUT_HOME, 'local', 'running-switches', taskId), 'utf8');
            downUntil = Date.now() + 1_500;
            throw markLinkFailure(new Error('DaemonConnection not connected to cloud: the link stopped answering'), 'lost');
          }
          return d.send(cmd, p, t);
        },
      }];
    });

    const t0 = Date.now();
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    expect(dropped).toBe(1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1_500);
    expect(marker).toMatch(new RegExp(`^${process.pid} \\d+ ${taskId} [0-9a-f]{12} move to cloud\\n$`));
    expect(fs.existsSync(path.join(WALNUT_HOME, 'local', 'running-switches', taskId))).toBe(false);
    expect(res).toMatchObject({ state: 'done', fromSessionId: sid, host: 'cloud' });
    const destTaskDir = `${W.homes.cloud}/tasks/${taskId}`;
    const dest = `${destTaskDir}/marina`;
    expect(W.starts).toHaveLength(1);
    expect(W.starts[0]).toMatchObject({ cwd: dest });
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(head);
    expect(fs.readFileSync(`${dest}/b.txt`, 'utf8')).toBe('b edited by the task\n');
    expect(fs.readFileSync(`${destTaskDir}/plan.md`, 'utf8')).toBe('# the task\'s plan\n');
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done' });
  }, 120_000);

  it('after the new session started, a source link that went away never holds the move: its cleanup answers at once', async () => {
    const { taskId, sid, clone } = await taskInSharedCheckout();
    // It worked IN the shared checkout: once the move is done, its own file is cleared from there.
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    write(path.join(shared, 'own.txt'), 'the task\'s edit\n');
    W.changes = [{ repoRoot: shared, label: 'marina', kind: 'cwd', files: [{ relPath: 'own.txt', filePath: path.join(shared, 'own.txt'), status: 'added', before: '', after: 'the task\'s edit\n', ops: 1, partial: false }] }];
    __setLinkWaitPollForTesting(100);
    let askedAfterStart = 0;
    __setTransferConnectionResolverForTesting(async (host) => {
      if (!W.homes[host]) return [];
      // From the start on this Mac's link is gone: the shared checkout's cleanup cannot reach it.
      if (host === '__local__' && W.starts.length > 0) { askedAfterStart++; return []; }
      return [daemonFor(host)];
    });
    // Under the move's link wait this would wait out its 10 minute bound, past the test's own timeout.
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    expect(askedAfterStart).toBeGreaterThan(0);
    expect(res).toMatchObject({ state: 'done', fromSessionId: sid, host: 'cloud' });
    // Left in place, and said so: the shared checkout keeps the file until a later cleanup.
    expect(res.moved!.join('\n')).toMatch(/Still in .* 1 file this task changed/);
    expect(fs.existsSync(path.join(shared, 'own.txt'))).toBe(true);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done' });
  }, 120_000);
});

describe('task_move carrying Claude Code\'s own records (an org node following a new leader)', () => {
  const SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const enc = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');
  let io: FolderHosts;

  beforeEach(() => {
    io = { homes: W.homes, writes: [] };
    __setRecordsIoForTesting(folderRecordsIo(io));
    __setInDoubtWaitForTesting(50);
  });
  afterEach(() => { __setRecordsIoForTesting(null); __setInDoubtWaitForTesting(null); });

  /** A VP whose session runs in its own task directory, with Claude Code's records of that folder on this Mac. */
  async function vpInTaskDir(): Promise<{ taskId: string; taskDir: string }> {
    const { task } = await addTask({ title: 'Walnut VP', project: 'Marina' } as never);
    const taskDir = `${W.homes.__local__}/tasks/${task.id}`;
    write(path.join(taskDir, 'brief.md'), '# what the VP keeps\n');
    write(path.join(taskDir, '.claude', 'scheduled_tasks.json'), '[{"id":"c1","cron":"0 9 * * *","prompt":"morning check"}]');
    const proj = path.join(W.homes.__local__, '.claude', 'projects', enc(taskDir));
    write(path.join(proj, `${SID}.jsonl`), '{"type":"user","uuid":"u1"}\n');
    write(path.join(proj, 'memory', 'MEMORY.md'), '- [Codename](codename.md)\n');
    write(path.join(proj, 'memory', 'codename.md'), 'The codename is LARCH.\n');
    write(path.join(W.homes.__local__, '.claude', 'tasks', SID, '1.json'), JSON.stringify({ id: '1', subject: 'Reply to the lead', status: 'pending' }));
    fs.mkdirSync(path.join(W.homes.cloud, '.claude'), { recursive: true });
    await createSessionRecord(SID, task.id, 'Marina', taskDir);
    await updateSessionRecord(SID, { process_status: 'idle', messageCount: 2 } as never);
    W.history[SID] = [
      { role: 'user', text: 'Remember the codename', timestamp: '2026-11-29T01:00:00Z' },
      { role: 'assistant', text: 'Noted: LARCH.', timestamp: '2026-11-29T01:01:00Z', tools: [{ name: 'CronCreate', input: { cron: '*/30 * * * *', prompt: 'watch CI', recurring: true } }] } as never,
    ];
    return { taskId: task.id, taskDir };
  }

  it('memory lands under the new folder, the raw transcript and task list ride along, and the new session is told; the old cron file is set aside', async () => {
    const { taskId, taskDir } = await vpInTaskDir();
    const r = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true });
    expect(r.state).toBe('done');
    const sw = (await getTask(taskId)).engine_switch!;
    expect(sw).toMatchObject({ state: 'done', move: true, carry_records: true });
    expect(sw.records?.memory).toMatchObject({ files: 2, placed: 2, verified: true });
    expect(sw.records?.missed).toEqual([]);
    const cloudDir = `${W.homes.cloud}/tasks/${taskId}`;
    const mem = path.join(W.homes.cloud, '.claude', 'projects', enc(cloudDir), 'memory');
    expect(fs.readFileSync(path.join(mem, 'codename.md'), 'utf8')).toBe('The codename is LARCH.\n');
    expect(fs.readFileSync(sw.records!.transcript!.path, 'utf8')).toContain('"u1"');
    // No message: the new session reads the carried context with its next one.
    const rec = await getSessionByClaudeId(r.sessionId!);
    const ctx = rec?.switchContext?.text ?? '';
    expect(ctx).toContain(mem);
    expect(ctx).toContain('#1 [pending] Reply to the lead');
    expect(ctx).toContain('watch CI');
    expect(ctx).toContain('Noted: LARCH.');
    // The folder's crons came with its work, and the old folder holds them no more.
    expect(fs.readFileSync(path.join(cloudDir, '.claude', 'scheduled_tasks.json'), 'utf8')).toContain('morning check');
    expect(fs.existsSync(path.join(taskDir, '.claude', 'scheduled_tasks.json'))).toBe(false);
    expect(fs.readdirSync(path.join(taskDir, '.claude')).some((n) => n.startsWith('scheduled_tasks.json.moved-'))).toBe(true);
    // The old host keeps its records as they were.
    expect(fs.existsSync(path.join(W.homes.__local__, '.claude', 'projects', enc(taskDir), 'memory', 'codename.md'))).toBe(true);
  }, 120_000);

  it('asked to continue the same conversation, one too long to go as text moves whole, and no summary is written for it', async () => {
    W.experimental = { move_writes_summary: false };
    W.claudeVersion = '2.1.322 (Claude Code)';
    const { taskId } = await vpInTaskDir();
    W.history[SID] = Array.from({ length: 40 }, (_, i) => [
      { role: 'user', text: `Round ${i + 1}: check the parser`, timestamp: `2026-10-31T05:${String(i).padStart(2, '0')}:00Z` },
      { role: 'assistant', text: `Round ${i + 1} done. ${'word '.repeat(4_000)}`, timestamp: `2026-10-31T05:${String(i).padStart(2, '0')}:30Z` },
    ]).flat() as never;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'test' })).rejects.toMatchObject({ code: 'conversation_too_long' });
    // The summary a long conversation may go as is never taken here: asked for both, nothing starts.
    W.experimental = {};
    const { __setSummaryDepsForTesting } = await import('../../../src/core/sessions/handoff-summary.js');
    let summaries = 0;
    __setSummaryDepsForTesting({ ask: async () => { summaries++; return 'a summary'; }, own: async () => { summaries++; return 'a summary'; } });
    try {
      await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'test', sameConversation: true, brief: true })).rejects.toMatchObject({ status: 400, code: 'bad_carry' });
      expect(W.stops).toEqual([]);
      const r = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'test', sameConversation: true });
      expect(r).toMatchObject({ state: 'done' });
    } finally { __setSummaryDepsForTesting(null); }
    expect(W.starts.at(-1)?.forkedFromSessionId).toBe(SID);
    expect(summaries).toBe(0);
    expect((await getTask(taskId)).engine_switch?.carried).toEqual({ as: 'whole' });
  }, 120_000);

  it('the second tier: the new session forks the old transcript placed under its folder, and its context says only what came', async () => {
    W.experimental = { move_resumes_transcript: true };
    W.claudeVersion = '2.1.322 (Claude Code)';
    const { taskId } = await vpInTaskDir();
    const r = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true });
    expect(r.state).toBe('done');
    expect(W.starts.at(-1)?.forkedFromSessionId).toBe(SID);
    // The old session did not go back: the fork is of its whole transcript.
    expect(W.starts.at(-1)?.forkCut).toBeUndefined();
    const cloudDir = `${W.homes.cloud}/tasks/${taskId}`;
    const placed = path.join(W.homes.cloud, '.claude', 'projects', enc(cloudDir), `${SID}.jsonl`);
    expect(fs.readFileSync(placed, 'utf8')).toContain('"u1"');
    const sw = (await getTask(taskId)).engine_switch!;
    expect(sw.records?.resumed?.path).toBe(placed);
    const ctx = (await getSessionByClaudeId(r.sessionId!))?.switchContext?.text ?? '';
    expect(ctx).toContain('the conversation above is its own');
    expect(ctx).toContain('#1 [pending] Reply to the lead');
    expect(ctx).toContain('watch CI');
    // The turns are the forked session's own: never repeated as text.
    expect(ctx).not.toContain('Noted: LARCH.');
  }, 120_000);

  it('the second tier: an old session that went back in place and wrote no line since is forked at the point it went back to', async () => {
    // Its transcript still ends on the turns it took back: a fork of the whole of it would hold them.
    W.experimental = { move_resumes_transcript: true };
    W.claudeVersion = '2.1.322 (Claude Code)';
    const { taskId } = await vpInTaskDir();
    W.wentBack[SID] = { rewoundAtMessageUuid: 'u1', rewoundAtRowId: 'msg_the_last_row_kept' };
    const r = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true });
    expect(r.state).toBe('done');
    expect(W.starts.at(-1)).toMatchObject({ forkedFromSessionId: SID, forkCut: { rewoundAtMessageUuid: 'u1', rewoundAtRowId: 'msg_the_last_row_kept' } });
  }, 120_000);

  it('a version not checked: the first tier, the conversation as text and no fork', async () => {
    W.experimental = { move_resumes_transcript: true };
    W.claudeVersion = '2.1.999 (Claude Code)';
    const { taskId } = await vpInTaskDir();
    const r = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true });
    expect(r.state).toBe('done');
    expect(W.starts.at(-1)?.forkedFromSessionId).toBeUndefined();
    expect((await getTask(taskId)).engine_switch!.records?.resumed).toBeUndefined();
    expect((await getSessionByClaudeId(r.sessionId!))?.switchContext?.text ?? '').toContain('Noted: LARCH.');
  }, 120_000);

  it('folders of the task directory the asker keeps back stay where they are, and the new session is told', async () => {
    const { taskId, taskDir } = await vpInTaskDir();
    write(path.join(taskDir, 'exports', 'all.json'), 'a copy of someone\'s data\n');
    write(path.join(taskDir, 'notes', 'draft.md'), 'its own draft\n');
    const r = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'test', message: 'Carry on.', leave: ['exports'] });
    expect(r.state).toBe('done');
    const there = `${W.homes.cloud}/tasks/${taskId}`;
    expect(fs.readFileSync(path.join(there, 'notes', 'draft.md'), 'utf8')).toBe('its own draft\n');
    expect(fs.existsSync(path.join(there, 'exports'))).toBe(false);
    expect(fs.readFileSync(path.join(taskDir, 'exports', 'all.json'), 'utf8')).toContain('a copy');
    expect(r.moved!.join('\n')).toContain(`${taskDir}: exports stayed on `);
    expect(String(W.starts.at(-1)!.message)).toContain('exports stayed on ');
  }, 120_000);

  it.each([
    ['one inside a repository, which moves whole', 'app/exports', 'leave_in_repository'],
    ['a name that is not there', 'exprots', 'leave_not_there'],
  ])('a folder that cannot be kept back is refused, never copied and called left: %s', async (_what, leave, code) => {
    const { taskId, taskDir } = await vpInTaskDir();
    write(path.join(taskDir, 'app', 'exports', 'all.json'), 'a copy of someone\'s data\n');
    execFileSync('git', ['init', '-q', path.join(taskDir, 'app')], { env: gitChildEnv(env) });
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'test', leave: [leave] })).rejects.toMatchObject({ code });
    expect(fs.existsSync(`${W.homes.cloud}/tasks/${taskId}/app`)).toBe(false);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(SID);
    expect((await getSessionByClaudeId(SID))?.archived).toBeFalsy();
  }, 120_000);

  it('turned off and not asked: the move carries none of it', async () => {
    const { taskId } = await vpInTaskDir();
    const r = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'test' });
    expect(r.state).toBe('done');
    const sw = (await getTask(taskId)).engine_switch!;
    expect(sw.carry_records).toBeUndefined();
    expect(sw.records).toBeUndefined();
    expect(io.writes).toEqual([]);
  }, 120_000);

  it('the transcript that cannot be written stops the move: nothing starts and the task stays on its session', async () => {
    const { taskId } = await vpInTaskDir();
    W.failTranscript = true;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true }))
      .rejects.toMatchObject({ code: 'transcript_not_written', oldStopped: true });
    // A move stops the old session before it prepares: its record says so, with the refusal's code.
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', error_code: 'transcript_not_written', old_stopped: true });
    expect(W.starts).toHaveLength(0);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(SID);
    expect((await getSessionByClaudeId(SID))?.archived).toBeFalsy();
  }, 120_000);

  it('a start in doubt: the old session stays stopped while the new one may run, then comes back once its owner confirms the stop', async () => {
    const { taskId } = await vpInTaskDir();
    const next = `moved-sid-${W.nextSid + 1}`;
    W.failStart = true;
    W.failWith = new Error('the start\'s answer was lost');
    W.stopRefused.add(next);
    W.owner.set(next, { alive: true, hold: 'idle' });
    const run = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true });
    run.catch(() => {});
    for (let i = 0; i < 200 && W.stops.filter((s) => s === next).length < 2; i++) await new Promise((r) => setTimeout(r, 25));
    expect(W.stops.filter((s) => s === next).length).toBeGreaterThanOrEqual(2);
    // Meanwhile: the old session is not the task's again, and the move is still in flight. It is still listed among the
    // task's sessions (its conversation stays readable there), only archived.
    expect((await getSessionByClaudeId(SID))?.archived).toBe(true);
    expect((await getTask(taskId)).engine_switch?.state).toBe('switching');
    expect((await getSessionsForTask(taskId)).map((r) => r.claudeSessionId)).toContain(SID);
    W.stopRefused.delete(next);
    await expect(run).rejects.toMatchObject({ code: 'start_failed' });
    expect((await getSessionByClaudeId(SID))?.archived).toBeFalsy();
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(SID);
  }, 120_000);

  it('a start whose stop is never confirmed: after a bounded wait the old session is the task\'s again, with what waited, and the stop stays owed', async () => {
    __setInDoubtWaitForTesting(50, 400);
    const { taskId } = await vpInTaskDir();
    const next = `moved-sid-${W.nextSid + 1}`;
    W.failStart = true;
    W.failWith = new Error('the start\'s answer was lost');
    W.stopRefused.add(next);
    W.owner.set(next, { alive: true, hold: 'idle' });
    const run = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true });
    run.catch(() => {});
    await vi.waitFor(() => expect(W.stops).toContain(next), { timeout: loadScaled(60_000), interval: 10 });
    const sent = await sendMessageToSession(SID, 'Sent while it was in doubt.', { source: 'ui', taskId });
    await expect(run).rejects.toMatchObject({ code: 'start_failed', message: expect.stringContaining('never confirmed that the new session ended') });
    expect((await getSessionByClaudeId(SID))?.archived).toBeFalsy();
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(SID);
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed' });
    // What was sent meanwhile is the old session's, once.
    expect(((await getStore()).queues[SID] ?? []).filter((r) => r.id === sent.id)).toHaveLength(1);
    // The new one is let go of: no message opens it, and its host still owes the stop.
    const doubted = await getSessionByClaudeId(next);
    expect(doubted).toMatchObject({ archived: true, process_status: 'stopped', stopRequest: { state: 'pending' }, hostLost: { host: 'cloud' } });
    expect(doubted?.taskId).toBeFalsy();
    const { sessionStops } = await import('../../../src/core/sessions/session-stop.js');
    await expect(sessionStops.fence(next)).rejects.toThrow();
  }, 120_000);

  it('a stop that cannot even be recorded as owed: the wait still ends, and the old session is the task\'s again', async () => {
    __setInDoubtWaitForTesting(20, 200);
    const { taskId } = await vpInTaskDir();
    const next = `moved-sid-${W.nextSid + 1}`;
    W.failStart = true;
    W.stopRefused.add(next);
    W.owner.set(next, { alive: true, hold: 'idle' });
    const { sessionStops } = await import('../../../src/core/sessions/session-stop.js');
    const owe = vi.spyOn(sessionStops, 'owe').mockResolvedValue(false);
    try {
      await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true })).rejects.toMatchObject({ code: 'start_failed' });
      expect(owe).toHaveBeenCalled();
    } finally { owe.mockRestore(); }
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(SID);
    expect((await getSessionByClaudeId(SID))?.archived).toBeFalsy();
    expect((await getSessionByClaudeId(next))?.taskId).toBeFalsy();
  }, 120_000);

  it('the same for a session its host runs and judges: the old one is linked to the task again, the other is its history', async () => {
    __setInDoubtWaitForTesting(20, 200);
    const { taskId } = await vpInTaskDir();
    const next = `moved-sid-${W.nextSid + 1}`;
    W.startTaken = true;
    W.failStart = true;
    W.stopRefused.add(next);
    W.owner.set(next, { alive: true, hold: 'idle' });
    try {
      await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true })).rejects.toMatchObject({ code: 'start_failed' });
    } finally { W.startTaken = false; }
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(SID);
    expect(await getSessionByClaudeId(SID)).toMatchObject({ taskId });
    expect((await getSessionByClaudeId(SID))?.archived).toBeFalsy();
    // What it owes is on its row, which this server owns now: a restart asks the host for it again.
    expect(await getSessionByClaudeId(next)).toMatchObject({ archived: true, supersededBy: SID, stopRequest: { state: 'pending' }, hostLost: { host: 'cloud' } });
  }, 120_000);

  it('a start the host never answered is no start: the old session is the task\'s again, with what waited', async () => {
    __setStartAnswerWaitForTesting(200);
    const { taskId } = await vpInTaskDir();
    const next = `moved-sid-${W.nextSid + 1}`;
    W.startUnanswered = true;
    try {
      await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true }))
        .rejects.toMatchObject({ code: 'start_failed', oldStopped: true });
    } finally { W.startUnanswered = false; __setStartAnswerWaitForTesting(null); }
    expect(W.stops).toContain(next);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(SID);
    const old = await getSessionByClaudeId(SID);
    // Its row is this server's again, so it could be let go of (a host's own row keeps its task).
    const gone = await getSessionByClaudeId(next);
    expect(gone?.judge).not.toBe('host');
    expect(gone?.taskId).toBeFalsy();
    expect(old?.archived).toBeFalsy();
    expect(old?.supersededBy).toBeFalsy();
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', old_stopped: true });
  }, 120_000);

  // The same for a move that carries no records of the engine, and for a new session in place (another folder, a reopen).
  it.each([['a plain move', { host: 'cloud' }], ['a new session in place', { engine: 'codex' }]] as const)('%s whose start the host never answered: the old session is the task\'s again', async (_name, to) => {
    __setStartAnswerWaitForTesting(200);
    const { taskId } = await vpInTaskDir();
    W.startUnanswered = true;
    try {
      await expect(requestEngineSwitch({ taskId, engine: 'claude', ...to, source: 'test' })).rejects.toMatchObject({ code: 'start_failed' });
    } finally { W.startUnanswered = false; __setStartAnswerWaitForTesting(null); }
    expect(W.stops).toContain(`moved-sid-${W.nextSid}`);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(SID);
    expect((await getSessionByClaudeId(SID))?.archived).toBeFalsy();
    expect((await getSessionByClaudeId(`moved-sid-${W.nextSid}`))?.taskId).toBeFalsy();
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', from_session_id: SID });
  }, 120_000);

  it('a move that must continue the conversation and finds only after the stop that it cannot: refused, never sent on as text, and the old session goes on', async () => {
    const { taskId } = await vpInTaskDir();
    // The host's Claude Code changes under the move, once the old session is stopped.
    Object.defineProperty(W, 'claudeVersion', { configurable: true, get: () => (W.stops.length ? '2.1.999 (Claude Code)' : '2.1.322 (Claude Code)'), set: () => {} });
    try {
      await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'test', sameConversation: true }))
        .rejects.toMatchObject({ code: 'conversation_not_continued', oldStopped: true });
    } finally { Object.defineProperty(W, 'claudeVersion', { configurable: true, writable: true, enumerable: true, value: null }); }
    expect(W.starts).toHaveLength(0);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(SID);
    expect((await getSessionByClaudeId(SID))?.archived).toBeFalsy();
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'failed', error_code: 'conversation_not_continued', old_stopped: true });
  }, 120_000);

  it('cut by a restart with its start in doubt: the boot keeps the old session stopped until the start is, then the move runs again', async () => {
    const { taskId } = await vpInTaskDir();
    const cutSid = `moved-sid-${W.nextSid + 1}`;
    // Its owner does not confirm the cut start's stop, before the restart and after it.
    W.stopRefused.add(cutSid);
    W.owner.set(cutSid, { alive: true, hold: 'idle' });
    W.stopAtStart = true;
    // A message comes while the cut run starts its new session: held for the move.
    let open!: () => void;
    W.gate = new Promise<void>((r) => { open = r; });
    const cut = requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', source: 'leader-follow', carryRecords: true });
    await vi.waitFor(() => expect(W.starts).toHaveLength(1), { timeout: loadScaled(60_000), interval: 50 });
    const before = await sendMessageToSession(SID, 'Sent during the cut run.', { source: 'ui', taskId });
    open();
    await expect(cut).rejects.toMatchObject({ code: 'server_restarting' });
    W.gate = null;
    W.stopAtStart = false;
    expect((await getTask(taskId)).engine_switch?.interrupted?.unconfirmed_start).toBeTruthy();
    resetServerStopping();
    const { noteCutMoves } = await import('../../../src/core/sessions/switch-flight.js');
    expect(noteCutMoves([await getTask(taskId)])).toBe(1);
    __setTransferConnectionResolverForTesting(async (host) => (W.homes[host] ? [daemonFor(host)] : []));
    const { resumeEngineSwitches } = await import('../../../src/core/sessions/engine-switch-watch.js');
    expect(await resumeEngineSwitches()).toBe(1);
    // Its first look found the start still in doubt and said so on the task.
    await vi.waitFor(async () => { expect((await getTask(taskId)).engine_switch?.error).toContain('was not confirmed'); }, { timeout: loadScaled(30_000), interval: 50 });
    expect((await getSessionByClaudeId(SID))?.archived).toBe(true);
    expect((await getTask(taskId)).engine_switch?.state).toBe('switching');
    expect(W.starts).toHaveLength(1);
    // Held as a move in flight while it waits: no start of the task goes ahead, a new message is held too, and
    // nothing is put on the old session to run (the sweep leaves the cut run's rows to the move).
    expect(isSwitching(taskId)).toBe(true);
    expect(movingFrom({ taskId })).toBe(SID);
    // The hold's end takes the running mark away before the pass that decides: the cut mark still covers that moment.
    const { inFlight } = await import('../../../src/core/sessions/switch-flight.js');
    const flight = inFlight.get(taskId)!;
    inFlight.delete(taskId);
    expect(isSwitching(taskId)).toBe(true);
    inFlight.set(taskId, flight);
    const during = await performSessionSend({ to: taskId, text: 'Sent while the start is in doubt.', expectReply: false });
    expect(during.targetSessionId).toBe(SID);
    const { settleStrandedTransits } = await import('../../../src/core/session-queue-transit.js');
    await settleStrandedTransits({ switches: true });
    const onOld = (await getStore()).queues[SID] ?? [];
    expect(onOld.filter((r) => r.parkedReason !== MOVE_HELD_REASON)).toEqual([]);
    // The owner confirms: the old session is the task's for a moment, and the move runs again to its end.
    W.stopRefused.delete(cutSid);
    await vi.waitFor(async () => { expect((await getTask(taskId)).engine_switch?.state).toBe('done'); }, { timeout: loadScaled(60_000), interval: 250 });
    expect(W.starts).toHaveLength(2);
    // The done write comes before the run lets the task go (a move still carries late rows then): waited for, not raced.
    await vi.waitFor(() => { expect(isSwitching(taskId)).toBe(false); }, { timeout: loadScaled(10_000), interval: 50 });
    const done = (await getTask(taskId)).engine_switch!;
    expect(done.records?.memory?.verified).toBe(true);
    // Both messages went with the task, once each.
    const queued = (await getStore()).queues[done.session_id!] ?? [];
    expect(queued.filter((r) => r.id === before.id)).toHaveLength(1);
    expect(queued.filter((r) => String(r.message).includes('Sent while the start is in doubt.'))).toHaveLength(1);
    expect((await getStore()).queues[SID] ?? []).toEqual([]);
  }, 180_000);
});

describe('task_move on a server that is not a Mac (a leader switch moved it to Linux)', () => {
  beforeEach(() => { vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('the new session hears where the task came from as "this computer"', async () => {
    const { taskId } = await taskInSharedCheckout();
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    expect(res).toMatchObject({ state: 'done', host: 'cloud', fromHost: '__local__' });
    const message = String(W.starts[0].message);
    expect(message).toContain('This task moved from this computer to cloud');
    expect(message).not.toMatch(/\bthis Mac\b/i);
  }, 120_000);

  it('a failed start says the task stays on this computer', async () => {
    const { taskId } = await taskInSharedCheckout();
    W.failStart = true;
    const refused = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' }).catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'start_failed', message: expect.stringContaining('The task stays on this computer') });
    expect(String((refused as Error).message)).not.toMatch(/\bthis Mac\b/i);
  }, 120_000);

  it('a move to the host it is on names this computer', async () => {
    const { taskId } = await taskInSharedCheckout();
    const refused = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: 'x', source: 'test' }).catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'same_host', message: 'This task already runs on this computer' });
  }, 60_000);

  // Work that needs a Mac's tools (hosts/mac-tools-place.ts): the old leader, a Mac, is a host now.
  const MAC_FACTS = {
    os: { platform: 'darwin', release: '25.1', prettyName: 'macOS 26.1' }, arch: 'arm64', cpus: 12, memBytes: 32 * 1024 ** 3,
    home: W.homes.cloud, proxyEnv: {}, cloud: { imds: false }, internet: null, tools: { git: 'git version 2.50' }, uptimeSec: 100,
    probedAt: new Date().toISOString(), ios: { xcode: 'Xcode 26.1', runtimes: ['iOS 26.1'] },
  };
  const roomy = (down: string[] = []) => {
    const now = new Date().toISOString();
    const GB = 1024 ** 3;
    __setHostLoadProberForTesting(async (host) => {
      if (down.includes(host)) throw new Error('the daemon is not connected');
      return { cpus: 16, load: [1, 1, 1], cpuBusy: 0.05, memTotalBytes: 64 * GB, memAvailBytes: 50 * GB, diskPath: '/', diskFreeBytes: 500 * GB, diskTotalBytes: 1000 * GB, at: now };
    });
  };
  const iosTask = async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    return { ...(await getTask(taskId)), title: 'Run the UI tests', tags: ['mac-only'] };
  };

  it('placement: work that needs a Mac\'s tools goes to the Mac host, its repository set up there, and never stays here', async () => {
    const task = await iosTask();
    const { recordProbedFacts } = await import('../../../src/core/hosts/host-profile.js');
    await recordProbedFacts('cloud', MAC_FACTS as never);
    cloudClaude({});
    roomy();
    try {
      const launch = { host: '', cwd: shared, message: 'Run them on the simulator.' };
      const placed = await placeStartByLoad(task, {}, launch, 'claude');
      const dest = `${W.homes.cloud}/tasks/${task.id}/marina`;
      expect(placed).toMatchObject({ host: 'cloud', moved: true, from: '__local__', cwd: dest, setUp: true });
      expect(placed!.reason).toBe('it needs a Mac\'s tools (it is tagged mac-only), and this computer is not a Mac; cloud is a Mac');
      expect(launch).toMatchObject({ host: 'cloud', cwd: dest });
      expect(launch.message).toContain('Walnut placed this task on cloud: it needs a Mac\'s tools');
      expect(fs.readFileSync(`${dest}/a.txt`, 'utf8')).toBe('a1\n');
    } finally {
      __setHostLoadProberForTesting(null);
    }
  }, 120_000);

  it('placement: no Mac can take it: the start is refused, naming each Mac and why, and nothing is set up', async () => {
    const task = await iosTask();
    const { recordProbedFacts } = await import('../../../src/core/hosts/host-profile.js');
    roomy();
    try {
      // No system on record for the only host: it is not taken for a Mac.
      const unknown = { host: '', cwd: shared, message: 'x' };
      const none = await placeStartByLoad(task, {}, unknown, 'claude').catch((e: unknown) => e);
      expect(none).toMatchObject({ statusCode: 409, body: { code: 'no_capable_host' } });
      expect((none as Error).message).toBe(`Task ${task.id} did not start: it needs a Mac's tools (it is tagged mac-only), and this computer, where Walnut runs now, is not a Mac. No host Walnut knows is a Mac. Not known yet whether cloud is a Mac (no system reported). host_list shows each host's system.`);
      expect(unknown).toEqual({ host: '', cwd: shared, message: 'x' });
      // A Mac whose Claude Code is signed out, then one out of reach.
      await recordProbedFacts('cloud', MAC_FACTS as never);
      cloudClaude({ auth: 'not-logged-in' });
      const signedOut = await placeStartByLoad(task, {}, { host: '', cwd: shared, message: 'x' }, 'claude').catch((e: unknown) => e);
      expect((signedOut as Error).message).toMatch(/No Mac can take it now: cloud: \S.*sign/i);
      cloudClaude({});
      roomy(['cloud']);
      const away = await placeStartByLoad(task, {}, { host: '', cwd: shared, message: 'x' }, 'claude').catch((e: unknown) => e);
      expect((away as Error).message).toContain('No Mac can take it now: cloud: not connected now');
      expect(away).toMatchObject({ outOfReach: ['cloud'] });
      expect(fs.existsSync(`${W.homes.cloud}/tasks/${task.id}`)).toBe(false);
    } finally {
      __setHostLoadProberForTesting(null);
    }
  }, 120_000);

  it('placement: a task in its own directory goes to the Mac, passing over the marker this start made', async () => {
    const task = await iosTask();
    const { recordProbedFacts } = await import('../../../src/core/hosts/host-profile.js');
    await recordProbedFacts('cloud', MAC_FACTS as never);
    cloudClaude({});
    roomy();
    try {
      const ownDir = `${W.homes.__local__}/tasks/${task.id}`;
      write(path.join(ownDir, TASK_DIR_MARKER), '{"taskId":"x"}\n');
      const launch = { host: '', cwd: ownDir, message: 'x' };
      expect(await placeStartByLoad(task, {}, launch, 'claude')).toMatchObject({ host: 'cloud', moved: true, cwd: `${W.homes.cloud}/tasks/${task.id}` });
    } finally {
      __setHostLoadProberForTesting(null);
    }
  }, 60_000);

  it('placement: a brief that names the phone it is checked on is no Mac need: it stays here, nothing said', async () => {
    const { taskId, clone } = await taskInSharedCheckout();
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    const task = { ...(await getTask(taskId)), title: 'Share card layout', description: 'Fix the share card in the web console. Check it on the iOS app after it lands.' };
    const { recordProbedFacts } = await import('../../../src/core/hosts/host-profile.js');
    await recordProbedFacts('cloud', MAC_FACTS as never);
    cloudClaude({});
    try {
      roomy();
      const launch = { host: '', cwd: shared, message: 'x' };
      expect(await placeStartByLoad(task, {}, launch, 'claude')).toMatchObject({ host: '', moved: false });
      expect(launch).toEqual({ host: '', cwd: shared, message: 'x' });
    } finally {
      __setHostLoadProberForTesting(null);
    }
  }, 60_000);

  it('every way a start skips placement says which way Mac-tools work goes (start-placement.ts PLACEMENT_SKIPS)', async () => {
    const task = await iosTask();
    const { recordProbedFacts } = await import('../../../src/core/hosts/host-profile.js');
    await recordProbedFacts('cloud', MAC_FACTS as never);
    cloudClaude({});
    roomy();
    try {
      // A person named the host: it stays, and its first message says the Mac's tools are not there.
      const named = { host: '', cwd: shared, message: 'x' };
      expect(await placeStartByLoad(task, { host: '' }, named, 'claude')).toMatchObject({ host: '', moved: false });
      expect(named.message).toBe('Walnut runs this on this computer, which is not a Mac, though it is tagged mac-only (the start names this host): a Mac\'s tools (Xcode, simulators, the Keychain) are not there.\n\nx');
      // A session's own continuation keeps its host, as today.
      const switched = { host: '', cwd: shared, message: 'x' };
      expect(await placeStartByLoad(task, { source: 'engine-switch' }, switched, 'claude')).toBeNull();
      expect(switched.message).toBe('x');
      // Walnut chose the host itself (a restart, the fallback engine): to the Mac, or a refusal it may wait out.
      expect(await placeStartByLoad(task, { source: 'restart' }, { host: '', cwd: shared, message: 'x' }, 'claude')).toMatchObject({ host: 'cloud', moved: true });
      fs.rmSync(`${W.homes.cloud}/tasks/${task.id}`, { recursive: true, force: true });
      roomy(['cloud']);
      const away = await placeStartByLoad(task, {}, { host: '', cwd: shared, message: 'x' }, 'claude', { skip: 'engine-fallback' }).catch((e: unknown) => e);
      expect(away).toMatchObject({ statusCode: 409, body: { code: 'no_capable_host' }, outOfReach: ['cloud'], forMac: true });
    } finally {
      __setHostLoadProberForTesting(null);
    }
  }, 60_000);

  it('placement on a Mac: the same work stays on it, as before', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin');
    const task = await iosTask();
    const { recordProbedFacts } = await import('../../../src/core/hosts/host-profile.js');
    await recordProbedFacts('cloud', MAC_FACTS as never);
    cloudClaude({});
    roomy();
    try {
      const launch = { host: '', cwd: shared, message: 'x' };
      expect(await placeStartByLoad(task, {}, launch, 'claude')).toEqual({ host: '', from: '__local__', moved: false, reason: 'it needs this Mac\'s tools' });
      expect(launch).toEqual({ host: '', cwd: shared, message: 'x' });
      // Every skip the same: kept here with no sentence added (as before).
      for (const params of [{ host: '' }, { source: 'restart' }, { source: 'engine-switch' }]) {
        const skipped = { host: '', cwd: shared, message: 'x' };
        expect(await placeStartByLoad(task, params, skipped, 'claude')).toBeNull();
        expect(skipped.message).toBe('x');
      }
    } finally {
      __setHostLoadProberForTesting(null);
    }
  }, 60_000);
});

describe('task_move takes along what was running', () => {
  beforeEach(() => { __setHostProbeForTesting(async () => ({ reachable: true })); });
  afterEach(() => { __setHostProbeForTesting(null); vi.restoreAllMocks(); });

  /** The session runs a dev server its last turn started, with its command in the conversation. */
  async function withDevServer(sid: string): Promise<void> {
    W.history[sid] = [...W.history[sid]!, {
      role: 'assistant', text: 'The dev server is up.', timestamp: new Date().toISOString(),
      tools: [{ name: 'Bash', input: { command: 'npm run dev -- --port 5199', run_in_background: true }, toolUseId: 'toolu_dev', result: 'Command running in background' },
        { name: 'ScheduleWakeup', input: { delaySeconds: 1200, prompt: 'look at the parser numbers again', reason: 'the run is slow' }, toolUseId: 'toolu_wake', result: 'ok' }],
    }];
    const { sessionRunner } = await import('../../../src/providers/claude-code-session.js');
    vi.spyOn(sessionRunner, 'seesOutlivingWorkOf').mockReturnValue(true);
    vi.spyOn(sessionRunner, 'getOrAttachLiveSession').mockImplementation(async (id: string) => (id === sid && !W.stops.includes(sid)
      ? { backgroundTasksSnapshot: () => ({ tasks: [{ taskId: 'b1', status: 'running', isBackgrounded: true, taskType: 'local_bash', toolUseId: 'toolu_dev', description: 'Start the dev server' }, { taskId: 'b0', status: 'running', taskType: 'local_bash', toolUseId: 'toolu_front', description: 'The call its turn waits for' }, { taskId: 'b2', status: 'completed', description: 'Old build' }] }) } as never
      : undefined));
  }

  it('a dev server and a wakeup: the new session is given both to start again, and the task says what stopped', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'background' });
    await withDevServer(sid);
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test', when: 'now' });
    expect(res.state).toBe('done');
    const told = String(W.starts[0]!.message);
    expect(told).toContain('npm run dev -- --port 5199');
    expect(told).toContain('look at the parser numbers again');
    expect(told).not.toContain('Old build');
    expect(told).not.toContain('The call its turn waits for');
    expect(res.moved!.join('\n')).toMatch(/Stopped on .*: Start the dev server; a wakeup due/);
  }, 120_000);

  it('when now: a running turn is stopped, the move goes at once and the new session goes on from there; a waiting move runs the same way', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'turn' });
    bus.subscribe('test-interrupt', (e) => { if ((e as { name?: string }).name === EventNames.SESSION_INTERRUPT) W.owner.set(sid, { alive: true, hold: 'idle' }); }, { global: true });
    try {
      const first = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'task-move' });
      expect(first).toMatchObject({ state: 'pending', waitsFor: 'turn' });
      expect(Date.parse(first.latestAt!)).toBeGreaterThan(Date.now() + 60 * 60_000);
      const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'task-move', when: 'now' });
      expect(res).toMatchObject({ state: 'done', switchId: first.switchId });
      expect(String(W.starts[0]!.message)).toContain(MOVE_TURN_CUT_NOTE);
      expect((await getSessionByClaudeId(sid))?.archived).toBe(true);
      // Its host is told before the turn is stopped, for that stop may end the CLI, and again before the stop of the CLI.
      expect(W.hostTold).toEqual([{ sid, archived: true }, { sid, archived: true }]);
    } finally { bus.unsubscribe('test-interrupt'); }
  }, 120_000);

  it('a session that asks for its own move now still waits: it cannot cut its own turn', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'turn' });
    expect(await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'x', source: 'test', callerSid: sid, when: 'now' })).toMatchObject({ state: 'pending' });
    expect(W.stops).toHaveLength(0);
  }, 60_000);

  it('a team told to move now: the member that asked still ends its own turn first', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'turn' });
    const asked = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'x', source: 'test', callerSid: sid });
    expect((await getTask(taskId)).engine_switch?.by).toBe(`task:${taskId}`);
    const { runLine } = await import('../../../src/core/sessions/engine-switch.js');
    await runLine([{ taskId, switchId: asked.switchId! }], { now: true });
    expect(W.stops).toHaveLength(0);
    expect((await getTask(taskId)).engine_switch?.state).toBe('pending');
  }, 60_000);

  it('an armed wakeup beside a running agent team holds the move as the team does', async () => {
    const { sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'background', wakeupOnly: true });
    const { turnHold } = await import('../../../src/core/sessions/turn-end-wait.js');
    const { sessionRunner } = await import('../../../src/providers/claude-code-session.js');
    const rec = (await getSessionByClaudeId(sid))!;
    // Not seen by this server (after a restart): it may have a team.
    expect(await turnHold(rec, { queue: false, owner: true, detail: true })).toBe('background');
    vi.spyOn(sessionRunner, 'seesOutlivingWorkOf').mockReturnValue(true);
    const work = vi.spyOn(sessionRunner, 'outlivingWorkOf').mockReturnValue(['team', 'wakeup']);
    expect(await turnHold(rec, { queue: false, owner: true, detail: true })).toBe('background');
    work.mockReturnValue(['wakeup']);
    expect(await turnHold(rec, { queue: false, owner: true, detail: true })).toBe('wakeup');
  }, 60_000);

  it('a session stopped on a question: the move does not wait for the answer for good, and the new session is told to ask again', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'turn', asks: true });
    bus.subscribe('test-interrupt', (e) => { if ((e as { name?: string }).name === EventNames.SESSION_INTERRUPT) W.owner.set(sid, { alive: true, hold: 'idle' }); }, { global: true });
    try {
      expect(await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' })).toMatchObject({ state: 'pending', waitsFor: 'person' });
      await runEngineSwitch(taskId, (await getTask(taskId)).engine_switch!, { now: true });
      expect(String(W.starts[0]!.message)).toContain(ASKED_PERSON_NOTE);
    } finally { bus.unsubscribe('test-interrupt'); }
  }, 120_000);

  it('a move that fails after it stopped them: the old session is told what was cut, and goes on', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'background' });
    await withDevServer(sid);
    W.failStart = true;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'ui', when: 'now' })).rejects.toBeTruthy();
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(sid);
    await vi.waitFor(async () => {
      const rows = (await getStore()).queues[sid] ?? [];
      expect(rows.map((r) => r.message).join('\n')).toContain('npm run dev -- --port 5199');
    }, { timeout: 10_000, interval: 100 });
  }, 120_000);

  it('a finished task whose move fails is not woken for what was cut: it stays finished', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    await updateTaskRaw(taskId, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' });
    W.owner.set(sid, { alive: true, hold: 'background' });
    await withDevServer(sid);
    W.failStart = true;
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: '', source: 'ui', when: 'now' })).rejects.toBeTruthy();
    // A notice this failure started, if any, is under way by now (engine-switch.ts fail): it ends before the queue is read.
    await Promise.all(keptWork('moveCutNotice').running);
    expect((await getStore()).queues[sid] ?? []).toEqual([]);
    expect((await getTask(taskId)).phase).toBe('COMPLETE');
  }, 120_000);

  it('a failed start that may still run: the old session is not woken beside it', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'background' });
    await withDevServer(sid);
    W.failStart = true;
    const made = `moved-sid-${W.nextSid + 1}`;
    W.stopRefused.add(made);
    W.owner.set(made, { alive: true, hold: 'turn' });
    await expect(requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'ui', when: 'now' })).rejects.toBeTruthy();
    // A notice this failure started, if any, is under way by now (engine-switch.ts fail): it ends before the queue is read.
    await Promise.all(keptWork('moveCutNotice').running);
    const rows = (await getStore()).queues[sid] ?? [];
    expect(rows.map((r) => r.message).join('\n')).not.toContain('npm run dev -- --port 5199');
  }, 120_000);

  it('a preview names what would stop and changes nothing', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    W.owner.set(sid, { alive: true, hold: 'turn' });
    await withDevServer(sid);
    const { movePreview } = await import('../../../src/core/sessions/left-running.js');
    const p = await movePreview((await getSessionByClaudeId(sid))!, 'cloud');
    expect(p).toMatchObject({ waitsFor: 'turn' });
    expect(p.running.map((s) => s.kind)).toEqual(['turn', 'command', 'timer']);
    expect((await getTask(taskId)).engine_switch).toBeUndefined();
    expect(W.stops).toHaveLength(0);
  }, 60_000);

  it('a move of where a task starts is refused once it has a session', async () => {
    const { taskId } = await taskInSharedCheckout();
    expect(await postMove(taskId, { host: 'cloud', only_unstarted: true })).toMatchObject({ status: 409, body: { code: 'already_started' } });
    expect((await getTask(taskId)).engine_switch).toBeUndefined();
    expect(W.stops).toHaveLength(0);
  }, 60_000);
});

describe('task_transfer keeps the task', () => {
  /** The task works in an isolated git worktree of the Mac's checkout (core/workspaces), outside its task directory. */
  async function taskInWorkspace(): Promise<{ taskId: string; sid: string; wt: string; head: string }> {
    const { task } = await addTask({ title: 'Speed up the parser', project: 'Marina' } as never);
    const taskId = task.id;
    world(taskId);
    await recordRepoPath('cloud', repoKey(URL, 'marina'), targetBase);
    fs.rmSync(`${W.homes.__local__}/tasks/${taskId}/marina`, { recursive: true, force: true });
    const wt = path.join(W.root, 'world', 'mac-worktrees', 'marina-ws');
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    git(shared, ['worktree', 'add', '-q', '-b', 'walnut/ws-task', wt, 'main']);
    write(path.join(wt, 'ws-feature.txt'), 'the workspace commit\n');
    git(wt, ['add', '-A']);
    git(wt, ['commit', '-q', '-m', 'work in the workspace']);
    write(path.join(wt, 'b.txt'), 'b edited in the workspace\n');
    write(path.join(wt, 'ws-scratch.txt'), 'untracked in the workspace\n');
    const sid = 'ws-sid';
    await createSessionRecord(sid, taskId, 'Marina', wt);
    await updateSessionRecord(sid, { process_status: 'idle', messageCount: 4 } as never);
    W.history[sid] = [
      { role: 'user', text: 'Build the parser in the workspace', timestamp: '2026-12-18T04:00:00Z' },
      { role: 'assistant', text: 'Committed it on walnut/ws-task; the word is EGRET.', timestamp: '2026-12-18T04:10:00Z' },
    ];
    await updateTaskRaw(taskId, {
      workspace: { provider: 'git-worktree', host: '__local__', state: 'ready', root: wt, cwd: wt, branch: 'walnut/ws-task', source_repo: shared, repos: [] },
    } as never, { source: 'test' });
    return { taskId, sid, wt, head: git(wt, ['rev-parse', 'HEAD']) };
  }

  it('a transfer to another host moves the task in its isolated workspace, whole, and the task leaves the workspace', async () => {
    const { taskId, sid, wt, head } = await taskInWorkspace();
    const { listTasks } = await import('../../../src/core/task-manager.js');
    const before = (await listTasks()).length;
    const { transferInTask } = await import('../../../src/core/transfer/in-task.js');

    const res = await transferInTask({ taskId, host: 'cloud', cwd: 'auto' });

    expect(res).toMatchObject({ taskId, sourceTaskId: taskId, sameTask: true, sourceCompleted: false, switchState: 'done', history: 'carried' });
    expect((await listTasks()).length).toBe(before);
    const dest = `${W.homes.cloud}/tasks/${taskId}/marina-ws`;
    expect(W.starts[0]).toMatchObject({ taskIdPrefix: taskId, host: 'cloud', cwd: dest, engine: 'claude', source: 'engine-switch' });
    // Nothing was going on and nothing was asked: it waits, and reads this with the person's next message.
    expect(W.starts[0]).toMatchObject({ idle: true });
    const message = (await getSessionByClaudeId(res.sessionId!))?.switchContext?.text ?? '';
    expect(message).toContain('the word is EGRET');
    expect(message).toContain('the task\'s isolated workspace; it moved whole');
    // All of the workspace's work: its commit, its edit, its untracked file; nothing of the shared checkout's other writers.
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(head);
    expect(fs.readFileSync(`${dest}/b.txt`, 'utf8')).toBe('b edited in the workspace\n');
    expect(fs.readFileSync(`${dest}/ws-scratch.txt`, 'utf8')).toBe('untracked in the workspace\n');
    expect(fs.existsSync(`${dest}/foreign.txt`)).toBe(false);
    expect(fs.readFileSync(`${dest}/a.txt`, 'utf8')).toBe('a1\n');
    // The workspace stays on the Mac as it was; the task no longer runs in it.
    expect(git(wt, ['rev-parse', 'HEAD'])).toBe(head);
    expect(fs.existsSync(path.join(wt, 'ws-scratch.txt'))).toBe(true);
    const task = await getTask(taskId);
    // Kept as a record (its completion cleans it up as before), marked left: no start, placement or prompt reads it.
    expect(task.workspace).toMatchObject({ root: wt, state: 'ready', left: { to_host: 'cloud' } });
    const { workspaceCwdOf, workspaceStartPlace } = await import('../../../src/core/workspaces/launch.js');
    expect(workspaceCwdOf(task)).toBeUndefined();
    expect(workspaceStartPlace(task, {})).toBeNull();
    expect(task.engine_switch).toMatchObject({ state: 'done', move: true, from_host: '__local__', session_id: res.sessionId });
    expect((await taskConversation(taskId))?.claudeSessionId).toBe(res.sessionId);
    expect(await getSessionByClaudeId(sid)).toMatchObject({ taskId, archived: true, supersededBy: res.sessionId });
  }, 120_000);

  it('a workspace the session did not run in rides whole too, and the task leaves it all the same', async () => {
    const { taskId, sid, wt, head } = await taskInWorkspace();
    await updateSessionRecord(sid, { cwd: shared } as never);
    const { transferInTask } = await import('../../../src/core/transfer/in-task.js');
    const res = await transferInTask({ taskId, host: 'cloud' });
    expect(res).toMatchObject({ taskId, switchState: 'done' });
    expect((await getSessionByClaudeId(res.sessionId!))?.switchContext?.text).toContain(`${wt}: the task's isolated workspace; it moved whole`);
    expect((await getTask(taskId)).workspace).toMatchObject({ root: wt, left: { to_host: 'cloud' } });
    expect(git(`${W.homes.cloud}/tasks/${taskId}/marina-ws`, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(wt, ['rev-parse', 'HEAD'])).toBe(head);
  }, 120_000);

  it('a workspace move that fails keeps the task in its workspace', async () => {
    const { taskId, wt } = await taskInWorkspace();
    const cwdBefore = (await getTask(taskId)).cwd;
    W.failStart = true;
    const { transferInTask } = await import('../../../src/core/transfer/in-task.js');
    await expect(transferInTask({ taskId, host: 'cloud' })).rejects.toMatchObject({ code: 'start_failed' });
    const kept = (await getTask(taskId)).workspace;
    expect(kept).toMatchObject({ state: 'ready', root: wt });
    expect(kept?.left).toBeUndefined();
    expect((await getTask(taskId)).cwd).toBe(cwdBefore);
    expect((await taskConversation(taskId))?.claudeSessionId).toBe('ws-sid');
  }, 120_000);

  it('another folder on the same host is a new session of the same engine in the same task, told where it runs', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    const other = path.join(W.root, 'world', 'mac-workplace', 'marina-b');
    const { transferInTask } = await import('../../../src/core/transfer/in-task.js');

    const res = await transferInTask({ taskId, cwd: other, message: 'Go on here.' });

    expect(res).toMatchObject({ taskId, sameTask: true, switchState: 'done', history: 'carried' });
    expect(W.starts).toHaveLength(1);
    expect(W.starts[0]).toMatchObject({ taskIdPrefix: taskId, host: '__local__', cwd: other, engine: 'claude' });
    expect(fs.existsSync(other)).toBe(true);
    const message = String(W.starts[0].message);
    expect(message).toContain('This task goes on in a new session: same task, same conversation');
    expect(message).toContain(`You run in ${other}; the earlier session ran in ${shared}.`);
    expect(message).toContain('the word is HERON');
    expect(message).toContain('Go on here.');
    expect(await getSessionByClaudeId(sid)).toMatchObject({ archived: true, supersededBy: res.sessionId });
    const after = await getTask(taskId);
    expect(after.engine_switch).toMatchObject({ state: 'done', to: { engine: 'claude', cwd: other } });
    // 2026-12-19 (the release rehearsal): the task's own folder followed the session, so a fresh start runs there.
    expect(after).toMatchObject({ cwd: other, cwd_place: { host: '__local__', cwd: other } });
    expect(W.packs).toEqual([]);
  }, 120_000);

  it('the same folder again is no switch: a start names nothing new', async () => {
    const { taskId } = await taskInSharedCheckout();
    await expect(requestEngineSwitch({ taskId, engine: 'claude', cwd: `${shared}/`, source: 'test' })).rejects.toMatchObject({ code: 'same_engine' });
    expect(W.starts).toEqual([]);
  }, 60_000);
});

/** POST /api/v1/tasks/:id/move on the real router. */
async function postMove(taskId: string, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, any> }> {
  const { default: express } = await import('express');
  const { taskMoveV1Router } = await import('../../../src/web/routes/task-move-v1.js');
  const app = express().use(express.json()).use('/api/v1', taskMoveV1Router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => { server.once('listening', () => r()); });
  try {
    const { port } = server.address() as import('node:net').AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${taskId}/move`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ wait_ms: 170_000, ...body }) });
    return { status: res.status, body: await res.json() as Record<string, any> };
  } finally { await new Promise<void>((r) => { server.close(() => r()); }); }
}

describe('task_move of every kind of task', () => {
  it('what a person left on the session and the settings picked for it go along', async () => {
    const { taskId, sid } = await taskInSharedCheckout();
    await updateSessionRecord(sid, {
      subagentModel: 'opus', output_mode: 'rich', human_note: 'ask about the cache',
      pinnedMessages: [{ msgId: 'm1', label: 'The plan', role: 'assistant', pinnedAt: '2026-12-01T00:00:00Z' }],
      passageComments: [{ id: 'c1', msgId: 'm1', role: 'assistant', quote: { exact: 'x' }, text: 'x', comment: 'why?', createdAt: '2026-12-01T00:00:00Z' }],
    } as never);
    const res = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on.', source: 'test' });
    expect(W.starts[0]).toMatchObject({ subagentModel: 'opus' });
    const now = await getSessionByClaudeId(res.sessionId!);
    expect(now).toMatchObject({ output_mode: 'rich', human_note: 'ask about the cache', engineSwitch: { marks: true } });
    expect(now?.pinnedMessages?.map((p) => p.msgId)).toEqual(['m1']);
    expect(now?.passageComments?.map((c) => c.id)).toEqual(['c1']);
  }, 120_000);

  it('a finished task moves without a turn: no message, and it stays finished', async () => {
    const { taskId } = await taskInSharedCheckout();
    await updateTaskRaw(taskId, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' });
    const r = await postMove(taskId, { host: 'cloud' });
    expect(r, JSON.stringify(r.body)).toMatchObject({ status: 200, body: { state: 'done', host: 'cloud' } });
    expect(W.starts).toHaveLength(1);
    expect(String(W.starts[0].message ?? '')).toBe('');
    expect(W.starts[0]).toMatchObject({ idle: true });
    expect((await getTask(taskId)).phase).toBe('COMPLETE');
    // Words typed for it are work again.
    expect((await getSessionByClaudeId(r.body.sessionId))?.switchContext?.text).toContain('the word is HERON');
  }, 120_000);

  it('a task that never started: its files go along, its start goes to that host, and nothing runs', async () => {
    const { task } = await addTask({ title: 'Speed up the parser', project: 'Marina' } as never);
    const { clone } = world(task.id);
    const head = git(clone, ['rev-parse', 'HEAD']);
    await recordRepoPath('cloud', repoKey(URL, 'marina'), targetBase);
    const r = await postMove(task.id, { host: 'cloud', only_unstarted: true });
    expect(r, JSON.stringify(r.body)).toMatchObject({ status: 200, body: { state: 'placed', taskId: task.id, host: 'cloud', fromHost: '__local__' } });
    expect(W.starts).toHaveLength(0);
    const dest = `${W.homes.cloud}/tasks/${task.id}`;
    expect(fs.readFileSync(`${dest}/plan.md`, 'utf8')).toContain('plan');
    expect(git(`${dest}/marina`, ['rev-parse', 'HEAD'])).toBe(head);
    const now = await getTask(task.id);
    expect(now.start_host).toMatchObject({ host: 'cloud', note: expect.stringContaining('marina') });
    expect(now.phase).toBe(task.phase);
    const { resolveTaskLaunchReadOnly } = await import('../../../src/core/sessions/task-launch-plan.js');
    expect(await resolveTaskLaunchReadOnly(now, { taskIdPrefix: task.id, source: 'fixture' })).toMatchObject({ host: 'cloud' });
    // Words have no session to go to: refused, nothing changed.
    expect(await postMove(task.id, { host: 'local', text: 'Go' })).toMatchObject({ status: 409, body: { code: 'no_conversation' } });
    expect((await getTask(task.id)).start_host?.host).toBe('cloud');
  }, 120_000);

  it('a preview of a task with no session says where it would start now, and changes nothing', async () => {
    const { task } = await addTask({ title: 'Speed up the parser', project: 'Marina' } as never);
    expect(await postMove(task.id, { host: 'cloud', preview: true })).toMatchObject({ status: 200, body: { state: 'preview', fromHost: '__local__', host: 'cloud', running: [] } });
    const now = await getTask(task.id);
    expect(now.start_host).toBeUndefined();
    expect(now.start_move).toBeUndefined();
  }, 60_000);

  it('what would go is told before the move for a task with no session too, and nothing is written', async () => {
    const { task } = await addTask({ title: 'Speed up the parser', project: 'Marina' } as never);
    world(task.id);
    const { lookAtMoveFiles } = await import('../../../src/core/transfer/work-look.js');
    const look = await lookAtMoveFiles(task.id, 'cloud');
    expect(look, JSON.stringify(look)).toMatchObject({ known: true, from: '__local__', to: 'cloud' });
    expect(look.known && look.goes.map((g) => g.words).join('\n')).toContain('marina');
    expect((await getTask(task.id)).start_host).toBeUndefined();
    expect(fs.existsSync(`${W.homes.cloud}/tasks/${task.id}`)).toBe(false);
  }, 60_000);

  it('a start waiting for a slot waits for the host it was moved to, with its words', async () => {
    const { task } = await addTask({ title: 'Queued work', project: 'Marina' } as never);
    await updateTaskRaw(task.id, { start_queue: { host: '__local__', reason: 'full', at: new Date().toISOString(), params: { message: 'Fix the parser', host: '__local__' } } } as never, { source: 'test' });
    const r = await postMove(task.id, { host: 'cloud' });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ state: 'placed', queued: true });
    const q = (await getTask(task.id)).start_queue!;
    expect(q).toMatchObject({ host: 'cloud', params: { message: 'Fix the parser' } });
    expect((q.params as Record<string, unknown>).host).toBeUndefined();
  }, 120_000);

  it('a routine\'s start waiting for a slot takes the new host and folder in what it launches from', async () => {
    const { task } = await addTask({ title: 'Nightly check', project: 'Marina' } as never);
    const routine = { message: 'Check it', cwd: '/old/place', host: 'elsewhere', placement: { hosts: ['elsewhere'] }, source: 'routine', jobId: 'j1' };
    await updateTaskRaw(task.id, { start_queue: { host: '__local__', reason: 'full', at: new Date().toISOString(), params: { message: 'Check it' }, routine } } as never, { source: 'test' });
    expect((await postMove(task.id, { host: 'cloud' })).body).toMatchObject({ state: 'placed', queued: true });
    const now = await getTask(task.id);
    expect(now.start_queue?.routine).toMatchObject({ message: 'Check it', host: 'cloud', cwd: now.cwd, jobId: 'j1' });
    expect(now.start_queue?.routine?.placement).toBeUndefined();
    expect(now.cwd).toContain(W.homes.cloud);
  }, 120_000);

  it('the look before a move answers for a task with no session too, and changes nothing', async () => {
    const { task } = await addTask({ title: 'Looked at first', project: 'Marina' } as never);
    const r = await postMove(task.id, { host: 'cloud', check_only: true });
    expect(r, JSON.stringify(r.body)).toMatchObject({ status: 200, body: { taskId: task.id, blockers: expect.any(Array) } });
    const now = await getTask(task.id);
    expect(now.start_move).toBeFalsy();
    expect(now.start_host).toBeFalsy();
    expect(await postMove(task.id, { host: 'local', check_only: true })).toMatchObject({ status: 400, body: { code: 'same_host' } });
  }, 60_000);

  it('its shared checkout becomes a clone of this task\'s own there, never the copy another task works in', async () => {
    const { task } = await addTask({ title: 'Second task of the repository', project: 'Marina' } as never);
    const { clone } = world(task.id);
    fs.rmSync(path.dirname(clone), { recursive: true, force: true });
    await updateTaskRaw(task.id, { cwd: shared } as never, { source: 'test' });
    const others = `${W.homes.cloud}/tasks/another-task/marina`;
    fs.mkdirSync(path.dirname(others), { recursive: true });
    git(W.homes.cloud, ['clone', '-q', targetBase, others]);
    git(others, ['remote', 'set-url', 'origin', URL]);
    await recordRepoPath('cloud', repoKey(URL, 'marina'), others);
    const r = await postMove(task.id, { host: 'cloud' });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ state: 'placed', cwd: `${W.homes.cloud}/tasks/${task.id}/marina` });
    expect(fs.readFileSync(`${W.homes.cloud}/tasks/${task.id}/marina/a.txt`, 'utf8')).toBe('a1\n');
  }, 120_000);

  it('its own work and the clone of its shared checkout never mix, and steps left to the session keep the commits they read', async () => {
    const { task } = await addTask({ title: 'Work and a shared folder', project: 'Marina' } as never);
    const { clone } = world(task.id);
    write(path.join(clone, 'only-mine.txt'), 'mine\n');
    await updateTaskRaw(task.id, { cwd: shared } as never, { source: 'test' });
    // The new host knows no checkout of it, and its HEAD is on no remote: the session sets it up from the commits sent.
    write(path.join(shared, 'unpushed.txt'), 'x\n');
    git(shared, ['add', 'unpushed.txt']);
    git(shared, ['commit', '-q', '-m', 'not pushed']);
    const r = await postMove(task.id, { host: 'cloud' });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ state: 'placed' });
    const note = (await getTask(task.id)).start_host!.note!;
    const steps = note.slice(note.indexOf('Set the repository up first'));
    const pack = /~\/\S+\/(xf-[0-9a-f-]+)\/0\/pack/.exec(steps);
    expect(pack, note).toBeTruthy();
    // Not where the session is to set up the task's own work, which has that name.
    expect(r.body.cwd).toBe(`${W.homes.cloud}/tasks/${task.id}/marina-2`);
    // Every pack that is over leaves in the background: this one is still read.
    await Promise.all(keptWork('movePacksRelease').running);
    expect(fs.existsSync(path.join(pack![0].replace(/^~/, W.homes.cloud), 'repo.bundle'))).toBe(true);

    await recordRepoPath('cloud', repoKey(URL, 'marina'), targetBase);
    const { task: known } = await addTask({ title: 'The same with a checkout there', project: 'Marina' } as never);
    const own = world(known.id).clone;
    write(path.join(own, 'only-mine.txt'), 'mine\n');
    await updateTaskRaw(known.id, { cwd: shared } as never, { source: 'test' });
    const second = await postMove(known.id, { host: 'cloud' });
    expect(second.body, JSON.stringify(second.body)).toMatchObject({ state: 'placed' });
    expect(fs.existsSync(path.join(second.body.cwd, 'a.txt'))).toBe(true);
    expect(fs.existsSync(path.join(second.body.cwd, 'only-mine.txt'))).toBe(false);
    expect(fs.readFileSync(`${W.homes.cloud}/tasks/${known.id}/marina/only-mine.txt`, 'utf8')).toBe('mine\n');
  }, 120_000);

  it('moved on, or back, before its repository was set up: it never starts in the empty folder left for it', async () => {
    const { task } = await addTask({ title: 'Moved twice', project: 'Marina' } as never);
    write(`${W.homes.__local__}/tasks/${task.id}/brief.md`, 'brief\n');
    await updateTaskRaw(task.id, { cwd: shared } as never, { source: 'test' });
    // The new host knows no checkout of it, so its first session is to set it up.
    const r = await postMove(task.id, { host: 'cloud' });
    expect((await getTask(task.id)).start_host, JSON.stringify(r.body)).toMatchObject({ copy_of: { host: '__local__', cwd: shared } });
    expect(fs.readdirSync(r.body.cwd)).toEqual([]);
    // Asked again for the same host, it is still owed.
    await postMove(task.id, { host: 'cloud' });
    expect((await getTask(task.id)).start_host).toMatchObject({ copy_of: { host: '__local__', cwd: shared }, note: expect.stringContaining('Set the repository up first') });
    __setHostProbeForTesting(async () => ({ reachable: true }));
    const back = await postMove(task.id, { host: 'local' }).finally(() => __setHostProbeForTesting(null));
    expect(back.body, JSON.stringify(back.body)).toMatchObject({ state: 'placed', cwd: shared });
    const now = await getTask(task.id);
    expect(now.cwd).toBe(shared);
    expect(now.start_host?.copy_of).toBeUndefined();
  }, 120_000);

  it('an old host that does not say where the files are refuses the move, never "nothing was there"', async () => {
    const place = await import('../../../src/core/sessions/task-dir-place.js');
    const { task } = await addTask({ title: 'Its link just dropped', project: 'Marina' } as never);
    write(`${W.homes.__local__}/tasks/${task.id}/brief.md`, 'brief\n');
    const spy = vi.spyOn(place, 'taskDirForHost').mockResolvedValue(null);
    try {
      expect(await postMove(task.id, { host: 'cloud' })).toMatchObject({ status: 502, body: { code: 'source_task_dir' } });
    } finally { spy.mockRestore(); }
    const now = await getTask(task.id);
    expect(now.start_host).toBeFalsy();
    expect(now.start_move).toBeFalsy();
  }, 60_000);

  it('a start that waited for a pod waits for the host it was moved to, and gets no pod', async () => {
    const { podStart } = await import('../../../src/core/pods/start.js');
    const { task } = await addTask({ title: 'Pod work', project: 'Marina' } as never);
    await updateTaskRaw(task.id, {
      pod: { backend: 'b', name: 'eks-walnut-9', state: 'awake', at: 'x', ready_at: 'x', cwd: '/w' },
      start_queue: { host: 'eks-walnut-9', reason: 'its pod is opening', at: new Date().toISOString(), wait_for_pod: true, params: { message: 'Go' } },
    } as never, { source: 'test' });
    expect((await postMove(task.id, { host: 'cloud' })).body).toMatchObject({ state: 'placed', queued: true });
    const now = await getTask(task.id);
    expect(now.start_queue).toMatchObject({ host: 'cloud', wait_for_slot: true });
    expect(now.start_queue?.wait_for_pod).toBeUndefined();
    expect(await podStart(now, { taskIdPrefix: task.id, source: 'start-queue', message: 'Go' } as never, undefined)).toEqual({ how: 'none' });
  }, 120_000);

  it('a web start put off while its workspace is made keeps the host it was moved to and the note', async () => {
    const { quickStartSession } = await import('../../../src/core/sessions/quick-start.js');
    const { task } = await addTask({ title: 'Put off', project: 'Marina' } as never);
    await updateTaskRaw(task.id, { start_host: { host: '__local__', at: 'x', note: 'NOTE' } } as never, { source: 'test' });
    const dir = `${W.homes.__local__}/tasks/${task.id}`;
    fs.mkdirSync(dir, { recursive: true });
    await quickStartSession({ message: 'Go', cwd: dir, existingTaskId: task.id, source: 'web', deferStart: true } as never);
    expect((await getTask(task.id)).start_host?.note).toBe('NOTE');
    await quickStartSession({ message: 'Go', cwd: dir, existingTaskId: task.id, source: 'web' } as never);
    expect((await getTask(task.id)).start_host).toBeFalsy();
  }, 120_000);

  it('while its files are copied no way to start it begins, and one that got a session first is not moved as not started', async () => {
    const { quickStartSession } = await import('../../../src/core/sessions/quick-start.js');
    const { askUnstarted, moveUnstarted } = await import('../../../src/core/transfer/move-unstarted.js');
    const { isSwitching } = await import('../../../src/core/sessions/switch-flight.js');
    const { task } = await addTask({ title: 'Not started', project: 'Marina' } as never);
    write(`${W.homes.__local__}/tasks/${task.id}/plan.md`, 'plan\n');
    let copying!: () => void;
    let go!: () => void;
    const reached = new Promise<void>((r) => { copying = r; });
    const gate = new Promise<void>((r) => { go = r; });
    __setTransferConnectionResolverForTesting(async (host) => {
      if (!W.homes[host]) return [];
      const d = daemonFor(host);
      return [{ ...d, send: async (cmd: string, p: Record<string, unknown>) => { if (cmd === 'transfer.pack') { copying(); await gate; } return d.send(cmd, p as never); } } as TransferConn];
    });
    const moving = postMove(task.id, { host: 'cloud' });
    await reached;
    // task_start asks isSwitching itself; the web's Start and every routine come through quickStartSession.
    expect(isSwitching(task.id)).toBe(true);
    await expect(quickStartSession({ message: 'Go', cwd: shared, existingTaskId: task.id, source: 'web' } as never)).rejects.toMatchObject({ statusCode: 409, body: { code: 'switch_in_progress' } });
    expect(await postMove(task.id, { host: 'cloud' })).toMatchObject({ status: 409, body: { code: 'switch_in_progress' } });
    go();
    expect((await moving).body).toMatchObject({ state: 'placed' });
    expect(await getTask(task.id)).toMatchObject({ start_host: { host: 'cloud' } });
    expect((await getTask(task.id)).start_move).toBeFalsy();
    expect(isSwitching(task.id)).toBe(false);

    const { task: other } = await addTask({ title: 'Started meanwhile', project: 'Marina' } as never);
    await askUnstarted(other.id, { host: 'cloud' });
    await createSessionRecord('meanwhile-sid', other.id, 'Marina', `${W.homes.__local__}/tasks/${other.id}`);
    await updateSessionRecord('meanwhile-sid', { process_status: 'idle', messageCount: 2 } as never);
    await expect(moveUnstarted(other.id)).rejects.toMatchObject({ code: 'task_started' });
    const now = await getTask(other.id);
    expect(now.start_host).toBeFalsy();
    expect(now.start_move).toBeFalsy();
  }, 120_000);

  it('a restart runs again the move of one with no session, and no start of it begins before that', async () => {
    const { resumeEngineSwitches } = await import('../../../src/core/sessions/engine-switch-watch.js');
    const { isSwitching, noteCutMoves } = await import('../../../src/core/sessions/switch-flight.js');
    const { task } = await addTask({ title: 'Cut', project: 'Marina' } as never);
    write(`${W.homes.__local__}/tasks/${task.id}/plan.md`, 'plan\n');
    await updateTaskRaw(task.id, { start_move: { host: 'cloud', at: new Date().toISOString() } } as never, { source: 'test' });
    noteCutMoves([await getTask(task.id)]);
    expect(isSwitching(task.id)).toBe(true);
    await resumeEngineSwitches();
    await vi.waitFor(async () => expect((await getTask(task.id)).start_host?.host).toBe('cloud'), { timeout: loadScaled(30_000) });
    await vi.waitFor(() => expect(isSwitching(task.id)).toBe(false), { timeout: loadScaled(10_000) });
    expect((await getTask(task.id)).start_move).toBeFalsy();
    expect(fs.readFileSync(`${W.homes.cloud}/tasks/${task.id}/plan.md`, 'utf8')).toBe('plan\n');
  }, 120_000);

  it('a finished task stays finished when its new session\'s host reports a start with no message, whatever the engine', async () => {
    const { noteHostSessionStarted } = await import('../../../src/core/session-channel/leader-tasks.js');
    const { task } = await addTask({ title: 'Over', project: 'Marina' } as never);
    await updateTaskRaw(task.id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' });
    await createSessionRecord('acp-named-sid', task.id, 'Marina', `${W.homes.cloud}/tasks/${task.id}`);
    await noteHostSessionStarted('acp-named-sid', task.id, undefined, { idle: true });
    expect((await getTask(task.id)).phase).toBe('COMPLETE');
  }, 60_000);

  it('a team move takes the ones not started too, and names the finished ones it leaves', async () => {
    const { taskId } = await taskInSharedCheckout();
    const { task: fresh } = await addTask({ title: 'Not started', project: 'Marina', parent_task_id: taskId } as never);
    const { task: over } = await addTask({ title: 'Finished', project: 'Marina', parent_task_id: taskId } as never);
    await createSessionRecord('over-sid', over.id, 'Marina', `${W.homes.__local__}/tasks/${over.id}`);
    await updateSessionRecord('over-sid', { process_status: 'stopped', messageCount: 2 } as never);
    await updateTaskRaw(over.id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' });
    const r = await postMove(taskId, { host: 'cloud', team: true });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({
      state: 'done', team: [{ taskId: fresh.id, starts_there: true }], team_left: [{ taskId: over.id, title: 'Finished', why: expect.stringContaining('finished') }],
    });
    await vi.waitFor(async () => expect((await getTask(fresh.id)).start_host?.host).toBe('cloud'), { timeout: loadScaled(20_000) });
    expect((await getSessionByClaudeId('over-sid'))?.archived).toBeFalsy();
  }, 120_000);
});

describe('the memory a move left on the old host (transfer/left-memory.ts)', () => {
  const memoryOf = (host: string, cwd: string) => path.join(W.homes[host]!, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
  /** What waits for its next message: a notice that asks nothing never wakes it. */
  const told = async (sid: string) => {
    const { pendingHeldNotices } = await import('../../../src/core/sessions/held-notices.js');
    return `${(await getStore()).queues[sid]?.map((r) => r.message).join('\n') ?? ''}\n${JSON.stringify(await pendingHeldNotices(sid))}`;
  };
  let spy: { mockRestore(): void } | undefined;
  beforeEach(async () => {
    W.experimental = { move_carries_engine_data: true };
    for (const h of ['__local__', 'cloud']) fs.mkdirSync(path.join(W.homes[h]!, '.claude'), { recursive: true });
    __setRecordsIoForTesting(folderRecordsIo({ homes: W.homes, writes: [] }));
    spy = vi.spyOn(await import('../../../src/providers/daemon-connection.js'), 'getConnectedDaemonConnection').mockReturnValue({} as never);
  });
  afterEach(() => { spy?.mockRestore(); __setRecordsIoForTesting(null); __setHostProbeForTesting(null); W.experimental = {}; });

  /** A task moved cloud -> here by a Walnut that said nothing of the memory. */
  async function movedWithout(id: string): Promise<{ taskId: string; now: string; from: string; to: string }> {
    const { task } = await addTask({ title: 'Speed up the parser', project: 'Marina' } as never);
    const from = `${W.homes.cloud}/tasks/${task.id}`;
    write(`${from}/plan.md`, 'the plan\n');
    await createSessionRecord(id, task.id, 'Marina', from);
    await updateSessionRecord(id, { host: 'cloud', process_status: 'idle', messageCount: 2 } as never);
    const r = await requestEngineSwitch({ taskId: task.id, engine: 'claude', host: 'local', message: 'Carry on.', source: 'test' });
    expect(r.state).toBe('done');
    write(path.join(memoryOf('cloud', from), 'codename.md'), 'The codename is LARCH.\n');
    return { taskId: task.id, now: r.sessionId!, from, to: (await getSessionByClaudeId(r.sessionId!))!.cwd! };
  }

  it('comes once at the next connect of either host, and the session is told; a finished task is left alone', async () => {
    const { bringMissedMemory } = await import('../../../src/core/transfer/left-memory.js');
    const a = await movedWithout('left-mem-a');
    const b = await movedWithout('left-mem-b');
    await updateTaskRaw(b.taskId, { phase: 'COMPLETE' } as never, { source: 'test' });
    write(path.join(memoryOf('__local__', a.to), 'codename.md'), 'The codename is WREN.\n');
    const out = await bringMissedMemory('cloud');
    expect(out[a.taskId]).toBe('brought');
    expect(out[b.taskId]).toBeUndefined();
    const dir = memoryOf('__local__', a.to);
    expect(fs.readFileSync(path.join(dir, 'codename.md'), 'utf8')).toBe('The codename is WREN.\n');
    const beside = fs.readdirSync(dir).find((n) => n.startsWith('codename.from-'))!;
    expect(fs.readFileSync(path.join(dir, beside), 'utf8')).toBe('The codename is LARCH.\n');
    expect(fs.readFileSync(path.join(memoryOf('cloud', a.from), 'codename.md'), 'utf8')).toBe('The codename is LARCH.\n');
    expect(await told(a.now)).toContain(beside);
    expect((await getTask(a.taskId)).engine_switch?.records).toMatchObject({ memory: { placed: 1 }, memoryLate: expect.any(String) });
    expect((await bringMissedMemory('cloud'))[a.taskId]).toBeUndefined();
    expect((await bringMissedMemory('__local__'))[a.taskId]).toBeUndefined();
  }, 120_000);

  it('with nothing there it is looked at once and nobody is told; a host that does not answer is asked again', async () => {
    const { bringMissedMemory } = await import('../../../src/core/transfer/left-memory.js');
    const a = await movedWithout('left-mem-c');
    const base = folderRecordsIo({ homes: W.homes, writes: [] });
    __setRecordsIoForTesting({ ...base, find: async () => ({ kind: 'unreachable' }) });
    expect((await bringMissedMemory('cloud'))[a.taskId]).toBe('later');
    expect((await getTask(a.taskId)).engine_switch?.records?.memoryLate).toBeUndefined();
    __setRecordsIoForTesting(base);
    fs.rmSync(memoryOf('cloud', a.from), { recursive: true });
    expect((await bringMissedMemory('cloud'))[a.taskId]).toBe('nothing');
    expect(await told(a.now)).not.toContain('had stayed on the old host');
    expect((await bringMissedMemory('cloud'))[a.taskId]).toBeUndefined();
  }, 120_000);

  it('off a host that could not be reached: the new session is told it stays, and it comes with the files when that host answers', async () => {
    const { fetchLeftWork } = await import('../../../src/core/transfer/fetch-left-work.js');
    const { task } = await addTask({ title: 'Speed up the parser', project: 'Marina' } as never);
    const from = `${W.homes.cloud}/tasks/${task.id}`;
    write(`${from}/plan.md`, 'the plan\n');
    write(path.join(memoryOf('cloud', from), 'codename.md'), 'The codename is LARCH.\n');
    await createSessionRecord('left-mem-lost', task.id, 'Marina', from);
    await updateSessionRecord('left-mem-lost', { host: 'cloud', process_status: 'idle', messageCount: 2 } as never);
    __setTransferConnectionResolverForTesting(async (host) => (host === 'cloud' ? [] : W.homes[host] ? [daemonFor(host)] : []));
    __setHostProbeForTesting(async (host) => (host === 'cloud' ? { reachable: false, error: 'ssh: Operation timed out' } : { reachable: true }));
    spy?.mockRestore();
    const r = await requestEngineSwitch({ taskId: task.id, engine: 'claude', host: 'local', source: 'test' });
    expect(r.state).toBe('done');
    const now = (await getSessionByClaudeId(r.sessionId!))!;
    expect(now.switchContext?.text).toContain('Claude Code\'s memory of the old folder: cloud could not be reached');
    __setHostProbeForTesting(async () => ({ reachable: true }));
    __setTransferConnectionResolverForTesting(async (host) => (W.homes[host] ? [daemonFor(host)] : []));
    expect(await fetchLeftWork('cloud')).toEqual({ 'left-mem-lost': 'brought' });
    expect(fs.readFileSync(path.join(memoryOf('__local__', now.cwd!), 'codename.md'), 'utf8')).toBe('The codename is LARCH.\n');
    expect(await told(now.claudeSessionId)).toContain('had stayed on the old host');
    // Once: the look at earlier moves finds it on the record.
    const { bringMissedMemory } = await import('../../../src/core/transfer/left-memory.js');
    spy = vi.spyOn(await import('../../../src/providers/daemon-connection.js'), 'getConnectedDaemonConnection').mockReturnValue({} as never);
    expect((await bringMissedMemory('cloud'))[task.id]).toBeUndefined();
  }, 120_000);

  it('both looks at one connect, and a note too large to come: told once, the note named', async () => {
    const { fetchLeftWork } = await import('../../../src/core/transfer/fetch-left-work.js');
    const { bringMissedMemory } = await import('../../../src/core/transfer/left-memory.js');
    const a = await movedWithout('left-mem-e');
    fs.writeFileSync(path.join(memoryOf('cloud', a.from), 'huge.md'), Buffer.alloc(5 * 1024 * 1024 + 1, 'x'));
    // As the standby's copy had given an older note: what the host itself holds is still looked at.
    await updateTaskRaw(a.taskId, (cur) => ({ engine_switch: { ...cur.engine_switch!, from_host_lost: { at: 'x', error: 'away' }, records: { missed: [], memory: { dir: 'd', files: 1, placed: 1, same: 0, setAside: [], verified: true } } } }), { source: 'test' });
    await updateSessionRecord('left-mem-e', { workLeft: { at: new Date().toISOString() } } as never);
    await Promise.all([fetchLeftWork('cloud'), bringMissedMemory('cloud')]);
    await Promise.all([bringMissedMemory('cloud'), bringMissedMemory('__local__')]);
    const said = await told(a.now);
    expect(said.split('had stayed on the old host').length - 1).toBe(1);
    expect(said).toContain('huge.md did not come: it is over 5 MB');
    expect((await getTask(a.taskId)).engine_switch?.records?.memoryLate).toBeTruthy();
  }, 120_000);

  it('a memory that cannot be read holds up no file: they come, the session is told, and it is looked at again', async () => {
    const { fetchLeftWork } = await import('../../../src/core/transfer/fetch-left-work.js');
    const { bringMissedMemory } = await import('../../../src/core/transfer/left-memory.js');
    const a = await movedWithout('left-mem-d');
    await updateSessionRecord('left-mem-d', { workLeft: { at: new Date().toISOString() } } as never);
    const base = folderRecordsIo({ homes: W.homes, writes: [] });
    __setRecordsIoForTesting({ ...base, list: async () => { throw new Error('EACCES: permission denied'); } });
    expect((await fetchLeftWork('cloud'))['left-mem-d']).toBe('brought');
    expect(await told(a.now)).toContain('memory of the old folder did not come (EACCES');
    __setRecordsIoForTesting(base);
    // Placed by a try cut before it told: told by this one.
    write(path.join(memoryOf('__local__', a.to), 'codename.md'), 'The codename is LARCH.\n');
    expect((await bringMissedMemory('cloud'))[a.taskId]).toBe('brought');
    expect(await told(a.now)).toContain('had stayed on the old host');
  }, 120_000);
});

describe('the work left on a host that could not be reached', () => {
  afterEach(() => { __setHostProbeForTesting(null); });

  async function movedOffLostCloud(): Promise<{ taskId: string; sid: string; now: string; left: string }> {
    const { task } = await addTask({ title: 'Speed up the parser', project: 'Marina' } as never);
    const left = `${W.homes.cloud}/tasks/${task.id}`;
    write(`${left}/plan.md`, 'the plan as it was on cloud\n');
    git(W.homes.cloud, ['init', '-q', `${left}/parser`]);
    write(`${left}/parser/fast.txt`, 'fast path\n');
    git(`${left}/parser`, ['add', '-A']);
    git(`${left}/parser`, ['commit', '-q', '-m', 'the fast path']);
    write(`${left}/parser/open.txt`, 'not committed\n');
    const sid = `lost-${task.id.slice(0, 8)}`;
    await createSessionRecord(sid, task.id, 'Marina', left);
    await updateSessionRecord(sid, { host: 'cloud', process_status: 'idle', messageCount: 4 } as never);
    __setTransferConnectionResolverForTesting(async (host) => (host === 'cloud' ? [] : W.homes[host] ? [daemonFor(host)] : []));
    __setHostProbeForTesting(async (host) => (host === 'cloud' ? { reachable: false, error: 'ssh: Operation timed out' } : { reachable: true }));
    const res = await requestEngineSwitch({ taskId: task.id, engine: 'claude', host: 'local', message: 'Carry on.', source: 'test' });
    expect(res.state).toBe('done');
    return { taskId: task.id, sid, now: res.sessionId!, left };
  }
  /** Cloud answers again. */
  const back = () => {
    __setHostProbeForTesting(async () => ({ reachable: true }));
    __setTransferConnectionResolverForTesting(async (host) => (W.homes[host] ? [daemonFor(host)] : []));
  };

  it('comes when that host answers: beside what is here, once, the session told, the originals as they were', async () => {
    const { fetchLeftWork } = await import('../../../src/core/transfer/fetch-left-work.js');
    const { taskId, sid, now, left } = await movedOffLostCloud();
    expect((await getSessionByClaudeId(sid))?.workLeft?.at).toBeTruthy();
    const here = `${W.homes.__local__}/tasks/${taskId}`;
    write(`${here}/plan.md`, 'the plan as rewritten here\n');
    expect((await getTask(taskId)).owed_files).toMatchObject({ from_host: 'cloud', state: 'waiting' });
    back();
    expect(await fetchLeftWork('cloud')).toEqual({ [sid]: 'brought' });
    expect((await getTask(taskId)).owed_files).toMatchObject({ from_host: 'cloud', state: 'arrived', dir: `${here}/from-cloud`, arrived_at: expect.any(String) });
    expect(fs.readFileSync(`${here}/plan.md`, 'utf8')).toBe('the plan as rewritten here\n');
    expect(fs.readFileSync(`${here}/from-cloud/plan.md`, 'utf8')).toBe('the plan as it was on cloud\n');
    expect(fs.readFileSync(`${here}/from-cloud/parser/open.txt`, 'utf8')).toBe('not committed\n');
    expect(git(`${here}/from-cloud/parser`, ['log', '--format=%s'])).toBe('the fast path');
    expect(fs.readFileSync(`${left}/plan.md`, 'utf8')).toBe('the plan as it was on cloud\n');
    expect(fs.existsSync(`${left}/parser/open.txt`)).toBe(true);
    const told = (await getStore()).queues[now]?.map((r) => r.message).join('\n') ?? '';
    expect(told).toContain('answers again');
    expect(told).toContain('from-cloud');
    // Once: the next connect finds nothing to bring.
    expect((await getSessionByClaudeId(sid))?.workLeft).toBeUndefined();
    expect(await fetchLeftWork('cloud')).toEqual({});
  }, 120_000);

  it('a folder a failed try had begun is never removed, and the session is told of it; a copy whose word did not go out is not made again', async () => {
    const { fetchLeftWork } = await import('../../../src/core/transfer/fetch-left-work.js');
    const { taskId, sid, now } = await movedOffLostCloud();
    const here = `${W.homes.__local__}/tasks/${taskId}`;
    back();
    // Begun by a try that failed; somebody worked in it since.
    write(`${here}/from-cloud/mine.md`, 'made here\n');
    await updateSessionRecord(sid, { workLeft: { at: 'x', unfinished: [{ host: '__local__', dir: `${here}/from-cloud` }] } } as never);
    expect(await fetchLeftWork('cloud')).toEqual({ [sid]: 'brought' });
    expect(fs.readFileSync(`${here}/from-cloud/mine.md`, 'utf8')).toBe('made here\n');
    expect(fs.existsSync(`${here}/from-cloud-2/plan.md`)).toBe(true);
    const told = async () => (await getStore()).queues[now]?.map((r) => r.message).join('\n') ?? '';
    expect(await told()).toContain(`unfinished copy in ${here}/from-cloud`);
    await updateSessionRecord(sid, { workLeft: { at: 'y', copied: { host: '__local__', dir: `${here}/from-cloud-2`, words: 'w', text: 'THE-WORD', message_id: 'qm-left-1' } } } as never);
    expect(await fetchLeftWork('cloud')).toEqual({ [sid]: 'brought' });
    expect(await told()).toContain('THE-WORD');
    expect(fs.existsSync(`${here}/from-cloud-3`)).toBe(false);
    expect((await getSessionByClaudeId(sid))?.workLeft).toBeUndefined();
  }, 120_000);

  it('what cannot be copied is named to the session, never "nothing was left"', async () => {
    const { fetchLeftWork } = await import('../../../src/core/transfer/fetch-left-work.js');
    const { taskId, sid, now, left } = await movedOffLostCloud();
    back();
    fs.rmSync(left, { recursive: true, force: true });
    // It ran in a checkout others share, where a file it may have changed with a command is not told apart.
    const checkout = path.join(W.root, 'world-cloud', 'marina');
    git(W.homes.cloud, ['init', '-q', checkout]);
    write(`${checkout}/a.txt`, 'a\n');
    git(checkout, ['add', '-A']);
    git(checkout, ['commit', '-q', '-m', 'base']);
    write(`${checkout}/made-by-a-command.txt`, 'x\n');
    await updateSessionRecord(sid, { cwd: checkout } as never);
    expect(await fetchLeftWork('cloud')).toEqual({ [sid]: 'brought' });
    const told = (await getStore()).queues[now]?.map((r) => r.message).join('\n') ?? '';
    expect(told).toContain('some of it may be yours');
    expect(told).toContain(checkout);
    expect((await getTask(taskId)).owed_files?.words).toContain(checkout);
    expect((await getTask(taskId)).owed_files?.dir).toBeUndefined();
    expect((await getSessionByClaudeId(sid))?.workLeft).toBeUndefined();
  }, 120_000);

  it('a host that answered again before the mark was written is looked at once more', async () => {
    const connection = await import('../../../src/providers/daemon-connection.js');
    const { fetchLeftWorkIfBack } = await import('../../../src/core/transfer/fetch-left-work.js');
    const { sid } = await movedOffLostCloud();
    await fetchLeftWorkIfBack('cloud');
    expect((await getSessionByClaudeId(sid))?.workLeft).toBeTruthy();
    back();
    const spy = vi.spyOn(connection, 'getConnectedDaemonConnection').mockReturnValue({} as never);
    try { await fetchLeftWorkIfBack('cloud'); } finally { spy.mockRestore(); }
    expect((await getSessionByClaudeId(sid))?.workLeft).toBeUndefined();
  }, 120_000);

  it('waits while the old session still ends there, keeps the mark when a copy fails, and leaves a finished task alone', async () => {
    const { fetchLeftWork } = await import('../../../src/core/transfer/fetch-left-work.js');
    const { taskId, sid } = await movedOffLostCloud();
    back();
    await updateSessionRecord(sid, { hostLost: { at: 'x', host: 'cloud', why: 'x' } } as never);
    expect(await fetchLeftWork('cloud')).toEqual({ [sid]: 'later' });
    await updateSessionRecord(sid, { hostLost: { at: 'x', host: 'cloud', why: 'x', endedAt: 'y' } } as never);
    W.failList = true;
    expect(await fetchLeftWork('cloud')).toEqual({ [sid]: 'later' });
    W.failList = false;
    expect((await getTask(taskId)).owed_files).toMatchObject({ state: 'failed', words: expect.stringContaining('could not be read') });
    await updateTaskRaw(taskId, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' });
    expect(await fetchLeftWork('cloud')).toEqual({ [sid]: 'kept' });
    expect((await getSessionByClaudeId(sid))?.workLeft?.at).toBeTruthy();
    expect(fs.existsSync(`${W.homes.__local__}/tasks/${taskId}/from-cloud`)).toBe(false);
  }, 120_000);

  it('a task that went back to that host works on the originals: nothing is copied', async () => {
    const { fetchLeftWork } = await import('../../../src/core/transfer/fetch-left-work.js');
    const { taskId, sid } = await movedOffLostCloud();
    back();
    await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Back.', source: 'test' });
    expect(await fetchLeftWork('cloud')).toEqual({ [sid]: 'dropped' });
    expect((await getSessionByClaudeId(sid))?.workLeft).toBeUndefined();
  }, 120_000);
});

describe('a team move shows where each task stands (Task.team_move)', () => {
  let teamN = 0;
  // The host of these moves is one other people use too; the test below says what holds on one that is not.
  beforeEach(() => { S.shared = { cloud: true }; });
  afterEach(() => { S.shared = {}; });
  /** A lead with work on this Mac, a member with a session, one not started, one finished, one private. */
  async function team() {
    const { followTeamMoves } = await import('../../../src/core/sessions/team-move.js');
    await followTeamMoves({ boot: false });
    const { taskId } = await taskInSharedCheckout();
    const make = async (title: string, o: { session?: boolean; raw?: Record<string, unknown> } = {}) => {
      const { task } = await addTask({ title, project: 'Marina', parent_task_id: taskId } as never);
      if (o.session) {
        const sid = `team-sid-${++teamN}`;
        const dir = `${W.homes.__local__}/tasks/${task.id}`;
        write(`${dir}/note.md`, `${title}\n`);
        await createSessionRecord(sid, task.id, 'Marina', dir);
        await updateSessionRecord(sid, { process_status: 'idle', messageCount: 2 } as never);
      }
      if (o.raw) await updateTaskRaw(task.id, o.raw as never, { source: 'test' });
      return task.id;
    };
    return {
      lead: taskId, running: await make('Running', { session: true }), fresh: await make('Fresh'),
      over: await make('Over', { session: true, raw: { phase: 'COMPLETE', status: 'done' } }),
      priv: await make('Private', { session: true, raw: { sync_hold: { target: 'x', state: 'private', at: '2026-12-01T00:00:00Z' } } }),
    };
  }
  const recordOf = async (lead: string) => (await getTask(lead)).team_move!;
  const statesOf = async (lead: string) => Object.fromEntries((await recordOf(lead)).members.map((m) => [m.title, m.state]));

  it('counts who arrived, names who did not and why, and a member moved again alone updates it', async () => {
    const t = await team();
    const r = await postMove(t.lead, { host: 'cloud', team: true });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ state: 'done' });
    await vi.waitFor(async () => expect(await statesOf(t.lead)).toEqual({ Running: 'there', Fresh: 'there', Over: 'skipped', Private: 'skipped' }), { timeout: loadScaled(30_000) });
    const tm = await recordOf(t.lead);
    // The finished one is no part of what has to arrive; the private one is.
    expect(tm).toMatchObject({ host: 'cloud', total: 4, there: 3 });
    expect(tm.members.find((m) => m.taskId === t.priv)).toMatchObject({ code: 'private_needs_ok', words: expect.stringContaining('confirm') });
    expect(tm.members.find((m) => m.taskId === t.fresh)?.words).toContain('Not started');
    expect((await taskConversation(t.priv))?.host).toBeUndefined();
    // Asked again with only that one left: it is named, never "this task already runs there".
    expect(await postMove(t.lead, { host: 'cloud', team: true })).toMatchObject({ status: 200, body: { state: 'there', team_left: expect.arrayContaining([expect.objectContaining({ taskId: t.priv, code: 'private_needs_ok' })]) } });
    // The person moves it alone: that is their word for it.
    expect((await postMove(t.priv, { host: 'cloud' })).body).toMatchObject({ state: 'done' });
    await vi.waitFor(async () => expect(await recordOf(t.lead)).toMatchObject({ total: 4, there: 4 }), { timeout: loadScaled(30_000) });
  }, 180_000);

  it('a private member goes when the person listed it; an agent can neither list it nor move it without their words', async () => {
    const t = await team();
    const agent = { 'x-walnut-caller-sid': 'mac-sid' };
    expect(await postMove(t.lead, { host: 'cloud', team: true, private_ok: [t.priv] }, agent)).toMatchObject({ status: 403, body: { code: 'private_ok_person_only' } });
    expect(await postMove(t.priv, { host: 'cloud' }, agent)).toMatchObject({ status: 403, body: { code: 'private_needs_ok' } });
    // A sentence the agent typed is no ask of the user's.
    expect(await postMove(t.priv, { host: 'cloud', user_request: 'Please move the seed catalogue to the cloud host' }, agent)).toMatchObject({ status: 403, body: { code: 'private_needs_ok' } });
    expect((await getTask(t.lead)).team_move).toBeFalsy();
    await postMove(t.lead, { host: 'cloud', team: true, private_ok: [t.priv] });
    await vi.waitFor(async () => expect((await statesOf(t.lead)).Private).toBe('there'), { timeout: loadScaled(60_000) });
  }, 180_000);

  it('a task its maker called private in a project that syncs nowhere: an agent needs their words, a person just moves it', async () => {
    await taskInSharedCheckout();
    const { task } = await addTask({ title: 'Quarterly numbers', project: 'Marina', source: 'local', private_asked: true } as never);
    expect(task.sync_hold).toMatchObject({ target: 'local', state: 'chosen' });
    const sid = `team-sid-${++teamN}`;
    const dir = `${W.homes.__local__}/tasks/${task.id}`;
    write(`${dir}/note.md`, 'numbers\n');
    await createSessionRecord(sid, task.id, 'Marina', dir);
    await updateSessionRecord(sid, { process_status: 'idle', messageCount: 2 } as never);
    const agent = { 'x-walnut-caller-sid': 'mac-sid' };
    expect(await postMove(task.id, { host: 'cloud' }, agent)).toMatchObject({ status: 403, body: { code: 'private_needs_ok' } });
    expect((await postMove(task.id, { host: 'cloud' })).body).toMatchObject({ state: 'done' });
  }, 180_000);

  it("a private task goes to the user's own machine like any other: an agent needs no words, and a team takes it along", async () => {
    S.shared = {};
    const t = await team();
    expect((await postMove(t.lead, { host: 'cloud', team: true }, { 'x-walnut-caller-sid': 'mac-sid' })).body).toMatchObject({ state: 'done' });
    await vi.waitFor(async () => expect((await statesOf(t.lead)).Private).toBe('there'), { timeout: loadScaled(60_000) });
    // The mark stays: only syncing out asks for the user's words.
    expect((await getTask(t.priv)).sync_hold).toMatchObject({ state: 'private' });
  }, 180_000);

  it('an agent moves a private task on one whole message the user wrote about it, and on nothing less', async () => {
    const t = await team();
    const agent = { 'x-walnut-caller-sid': 'mac-sid' };
    const { userWrote } = await import('../../helpers/user-wrote.js');
    const refused = async (user_request: string) => expect(await postMove(t.priv, { host: 'cloud', user_request }, agent)).toMatchObject({ status: 403, body: { code: 'private_needs_ok' } });
    // Too short to say what it answers; a question he answered himself; words about another task.
    await userWrote(t.priv, 'ok');
    await refused('ok');
    await refused('one tile, "ok", one more tile');
    await userWrote(t.priv, 'Should this one go to the cloud host? No, leave it here.');
    await refused('Should this one go to the cloud host?');
    await userWrote(t.lead, 'Please move that one to the cloud host today');
    await refused('Please move that one to the cloud host today');
    await userWrote(t.priv, 'Fine, please move this one to the cloud host.');
    expect((await postMove(t.priv, { host: 'cloud', user_request: 'Fine, please move this one to the cloud host.' }, agent)).body).toMatchObject({ state: 'done' });
    expect((await getTask(t.priv)).sync_hold).toMatchObject({ state: 'private' });
  }, 180_000);

  it('a member that fails stays where it is with its reason, and holds up no other', async () => {
    const t = await team();
    // Only this member's set up fails: its files meet a target that cannot take them.
    __setTransferConnectionResolverForTesting(async (host) => {
      if (!W.homes[host]) return [];
      const d = daemonFor(host);
      return [{ ...d, send: async (cmd: string, p: Record<string, unknown>) => (cmd === 'transfer.pack' && String(p.cwd).includes(t.running) ? { ok: false, error: 'the disk is gone', code: 'pack_failed' } : d.send(cmd, p as never)) } as TransferConn];
    });
    await postMove(t.lead, { host: 'cloud', team: true });
    await vi.waitFor(async () => expect(await statesOf(t.lead)).toMatchObject({ Running: 'failed', Fresh: 'there' }), { timeout: loadScaled(60_000) });
    expect((await recordOf(t.lead)).members.find((m) => m.taskId === t.running)?.words).toContain('the disk is gone');
    expect((await taskConversation(t.running))?.host).toBeUndefined();
  }, 180_000);

  it('a cancel stops the ones not under way, and leaves the one that arrived', async () => {
    const t = await team();
    const { startTeamMove, cancelTeamMove, stillNext } = await import('../../../src/core/sessions/team-move.js');
    const id = await startTeamMove(t.lead, 'cloud', [{ taskId: t.running, title: 'Running', state: 'next' }, { taskId: t.fresh, title: 'Fresh', state: 'next' }]);
    await postMove(t.fresh, { host: 'cloud' });
    await vi.waitFor(async () => expect((await statesOf(t.lead)).Fresh).toBe('there'), { timeout: loadScaled(20_000) });
    expect(await cancelTeamMove(t.lead)).toEqual([t.running]);
    expect(await statesOf(t.lead)).toEqual({ Running: 'skipped', Fresh: 'there' });
    expect(await stillNext(t.lead, id, t.running)).toBe(false);
  }, 120_000);

  it('a member not started that waits its turn says so, a cancel takes it out, and a boot that cannot move it says why', async () => {
    const t = await team();
    const { startTeamMove, cancelTeamMove } = await import('../../../src/core/sessions/team-move.js');
    const { askUnstarted, moveUnstarted, resumeUnstarted } = await import('../../../src/core/transfer/move-unstarted.js');
    await startTeamMove(t.lead, 'cloud', [{ taskId: t.fresh, title: 'Fresh', state: 'next' }]);
    await askUnstarted(t.fresh, { host: 'cloud' });
    await vi.waitFor(async () => expect((await statesOf(t.lead)).Fresh).toBe('next'), { timeout: loadScaled(10_000) });
    expect(await cancelTeamMove(t.lead)).toEqual([t.fresh]);
    await expect(moveUnstarted(t.fresh)).rejects.toMatchObject({ code: 'switch_cancelled' });
    expect((await getTask(t.fresh)).start_host).toBeFalsy();

    await startTeamMove(t.lead, 'cloud', [{ taskId: t.fresh, title: 'Fresh', state: 'next' }]);
    await askUnstarted(t.fresh, { host: 'cloud' });
    write(`${W.homes.__local__}/tasks/${t.fresh}/plan.md`, 'plan\n');
    W.failList = true;
    await resumeUnstarted([t.fresh]);
    W.failList = false;
    await vi.waitFor(async () => expect((await recordOf(t.lead)).members[0]).toMatchObject({ state: 'failed', words: expect.stringContaining('could not be read') }), { timeout: loadScaled(10_000) });
    expect((await getTask(t.fresh)).start_move).toBeFalsy();
  }, 120_000);

  it('a step only the server that stopped would have made is over at the next boot, and says so', async () => {
    const t = await team();
    const { startTeamMove, followTeamMoves } = await import('../../../src/core/sessions/team-move.js');
    await startTeamMove(t.lead, 'cloud', [{ taskId: t.running, title: 'Running', state: 'next' }]);
    await followTeamMoves({ boot: true });
    expect((await recordOf(t.lead)).members[0]).toMatchObject({ state: 'failed', code: 'interrupted' });
  }, 120_000);
});

// 2026-12-30: Main runs in Walnut's data folder, a git repository. Read as a checkout others share, a
// move would have packed what Main had edited there (memory, notes) for the other host and then
// cleared it from the data folder; and a move back would have left Main in its task directory.
describe('Main and an ask move off the machine that holds the data folder, and back', () => {
  beforeEach(() => { __setHostProbeForTesting(async () => ({ reachable: true })); });
  afterEach(() => { __setHostProbeForTesting(null); });

  const PRIVATE = 'PRIVATE-LINE the user keeps here';
  /** Every file under `dir` whose text holds `needle`. */
  function holding(dir: string, needle: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath, e.name)).filter((f) => fs.readFileSync(f).includes(needle));
  }
  const snapshot = (files: string[]) => Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(WALNUT_HOME, f), 'utf8')]));

  for (const [name, fields] of [
    ['Main', { title: 'CEO', project: 'Ask Walnut', walnut_agent: true, org_role: 'main' }],
    ['an ask', { title: 'Which tasks moved?', project: 'Ask Walnut', walnut_agent: true }],
  ] as const) {
    it(`${name}: nothing of the data folder rides or is cleared, and it comes back to the data folder with its conversation`, async () => {
      const { task } = await addTask(fields as never);
      const taskId = task.id;
      const sid = 'data-folder-sid';
      // The data folder as it is on a real install: a repository, with files the session edited by its tools.
      write(path.join(WALNUT_HOME, 'memory', 'MEMORY.md'), 'before\n');
      execFileSync('git', ['init', '-q', WALNUT_HOME], { env: gitChildEnv(env) });
      git(WALNUT_HOME, ['add', 'memory/MEMORY.md']);
      git(WALNUT_HOME, ['commit', '-q', '-m', 'data']);
      write(path.join(WALNUT_HOME, 'memory', 'MEMORY.md'), `${PRIVATE}\n`);
      write(path.join(WALNUT_HOME, 'artifacts', 'report.md'), `${PRIVATE} in a report\n`);
      W.changes = [{ repoRoot: WALNUT_HOME, label: 'data', kind: 'git', files: [{ relPath: 'memory/MEMORY.md' }, { relPath: 'artifacts/report.md' }] },
        // One it wrote for the user, outside both: nothing tells whether that is its work or their data.
        { repoRoot: path.join(W.homes.__local__, 'Letters'), label: 'Letters', kind: 'dir', files: [{ relPath: 'letter.md', filePath: path.join(W.homes.__local__, 'Letters', 'letter.md'), status: 'added', before: '', after: 'x' }] }] as never;
      write(path.join(W.homes.__local__, 'Letters', 'letter.md'), `${PRIVATE} in a letter\n`);
      const before = snapshot(['memory/MEMORY.md', 'artifacts/report.md']);
      // Its own draft, in its task directory: that is its work, and rides.
      write(path.join(W.homes.__local__, 'tasks', taskId, 'draft.md'), 'a draft of its own\n');
      await updateTaskRaw(taskId, { cwd: WALNUT_HOME } as never);
      await createSessionRecord(sid, taskId, 'Ask Walnut', WALNUT_HOME);
      await updateSessionRecord(sid, { process_status: 'idle', messageCount: 2 } as never);
      W.owner.set(sid, { alive: true, hold: 'idle' });
      W.history[sid] = [
        { role: 'user', text: 'Remember the word HERON.', timestamp: '2026-12-30T01:00:00Z' },
        { role: 'assistant', text: 'HERON it is.', timestamp: '2026-12-30T01:00:05Z' },
      ];

      const there = await requestEngineSwitch({ taskId, engine: 'claude', host: 'cloud', message: 'Carry on there.', source: 'test' });
      expect(there).toMatchObject({ state: 'done', host: 'cloud' });
      const cloudDir = `${W.homes.cloud}/tasks/${taskId}`;
      expect(W.starts[0]).toMatchObject({ host: 'cloud', cwd: cloudDir });
      expect(String(W.starts[0].message)).toContain('HERON');
      expect(fs.readFileSync(`${cloudDir}/draft.md`, 'utf8')).toBe('a draft of its own\n');
      // Nothing of the data folder on the other host or in the transfer files, nothing even packed from it.
      expect(holding(W.homes.cloud, PRIVATE)).toEqual([]);
      const { transfersDir } = await import('../../../src/core/transfer/workspace.js');
      expect(holding(transfersDir('__local__'), PRIVATE)).toEqual([]);
      expect(W.packs.filter((p) => p.cwd.startsWith(WALNUT_HOME))).toEqual([]);
      // And the data folder is exactly as it was.
      expect(snapshot(['memory/MEMORY.md', 'artifacts/report.md'])).toEqual(before);
      expect(there.moved?.join(' ')).toContain('nothing of it was copied and nothing in it changed');
      expect(there.moved?.join(' ')).toContain('Files this session wrote outside its task directory');
      // Its folder is not the folder its subtasks inherit; the host it runs on is recorded.
      let now = await getTask(taskId);
      expect(now.cwd).toBe(WALNUT_HOME);
      expect(now.node_place).toMatchObject({ host: 'cloud' });
      // A fresh start that names no host goes where it runs now, in its own directory there.
      const { resolveTaskLaunchReadOnly } = await import('../../../src/core/sessions/task-launch-plan.js');
      expect(await resolveTaskLaunchReadOnly(now, { taskIdPrefix: taskId, source: 'test' })).toMatchObject({ host: 'cloud', cwd: cloudDir });
      // The console sends the folder on record with that host: the rule still wins.
      expect(await resolveTaskLaunchReadOnly(now, { taskIdPrefix: taskId, source: 'test', host: 'cloud', cwd: WALNUT_HOME })).toMatchObject({ host: 'cloud', cwd: cloudDir });

      const cloudSid = there.sessionId!;
      W.owner.set(cloudSid, { alive: true, hold: 'idle' });
      // On its way back it runs in its task directory: what it wrote elsewhere on that host stays there all the same.
      const abroad = path.join(W.homes.cloud, 'Letters');
      write(path.join(abroad, 'abroad.md'), 'ABROAD a letter written there\n');
      W.changes = [{ repoRoot: abroad, label: 'Letters', kind: 'dir', files: [{ relPath: 'abroad.md', filePath: path.join(abroad, 'abroad.md'), status: 'added', before: '', after: 'x' }] }] as never;
      W.history[cloudSid] = [
        { role: 'user', text: 'Carry on there. And the second word is OSPREY.', timestamp: '2026-12-30T02:00:00Z' },
        { role: 'assistant', text: 'HERON and OSPREY.', timestamp: '2026-12-30T02:00:05Z' },
      ];
      write(`${cloudDir}/made-there.md`, 'made on the other host\n');

      const back = await requestEngineSwitch({ taskId, engine: 'claude', host: 'local', message: 'Carry on here.', source: 'test' });
      expect(back).toMatchObject({ state: 'done', host: '__local__', fromSessionId: cloudSid });
      // Where it ran before the move, not its task directory; what it made there came along.
      expect(W.starts[1]).toMatchObject({ host: '__local__', cwd: WALNUT_HOME });
      expect(String(W.starts[1].message)).toContain('OSPREY');
      expect(fs.readFileSync(path.join(W.homes.__local__, 'tasks', taskId, 'made-there.md'), 'utf8')).toBe('made on the other host\n');
      expect(holding(path.join(W.homes.__local__, 'tasks', taskId), 'ABROAD')).toEqual([]);
      expect(back.moved?.join(' ')).toContain('Files this session wrote outside its task directory');
      expect(snapshot(['memory/MEMORY.md', 'artifacts/report.md'])).toEqual(before);
      now = await getTask(taskId);
      expect(now.cwd).toBe(WALNUT_HOME);
      expect(now.node_place).toMatchObject({ host: '__local__' });
      expect(await resolveTaskLaunchReadOnly(now, { taskIdPrefix: taskId, source: 'test' })).toMatchObject({ host: '', cwd: WALNUT_HOME });
      // Every session of the way is still the task's, oldest first: no part of the chat is lost.
      const rows = (await getSessionsForTask(taskId)).map((r) => r.claudeSessionId);
      expect(new Set(rows)).toEqual(new Set([sid, cloudSid, back.sessionId]));
      expect((await taskConversation(taskId))?.claudeSessionId).toBe(back.sessionId);
    }, 120_000);
  }

  it('a repository under the data folder (a plugin\'s) still moves as any checkout does', async () => {
    const { isWalnutDataFolder } = await import('../../../src/core/transfer/held-folder.js');
    expect(isWalnutDataFolder(WALNUT_HOME, '__local__')).toBe(true);
    expect(isWalnutDataFolder('/Users/me/.open-walnut/', 'cloud')).toBe(true);
    expect(isWalnutDataFolder('/Users/me/.open-walnut/plugins/marina', '__local__')).toBe(false);
    expect(isWalnutDataFolder(WALNUT_HOME, 'cloud')).toBe(false);
    expect(isWalnutDataFolder('/Users/me/.open-walnut-worktrees/marina', '__local__')).toBe(false);
  });
});
