/**
 * A host profile describes the machine its alias stands for now, never one it stood for before:
 * a data dir a leader switch or a restore carried from a Mac to a Linux box keeps
 * `hosts/__local__.json`, and its macOS, iOS and home must not become the Linux box's (`@ios` would
 * pick the leader itself, a copy would go to /Users/... on Linux). Every reader goes through
 * readHostProfile, so the rule is checked there.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('host-profile-machine'));

import { WALNUT_HOME } from '../../../src/constants.js';
import { HOST_PROFILES_DIR, foreignProbe, readHostProfile, recordProbedFacts, updateHostProfile, type HostFacts } from '../../../src/core/hosts/host-profile.js';
import { hostCapabilities } from '../../../src/core/hosts/capabilities.js';
import { readMachineId, setMachineIdHomeForTest } from '../../../src/core/machine-id.js';

const OTHER_ID = 'f'.repeat(32);
const otherPlatform = process.platform === 'darwin' ? 'linux' : 'darwin';
let accountHome = '';

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  accountHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-machine-'));
  setMachineIdHomeForTest(accountHome);
});
afterEach(() => {
  setMachineIdHomeForTest(null);
  fs.rmSync(accountHome, { recursive: true, force: true });
});

function facts(platform: string, over: Partial<HostFacts> = {}): HostFacts {
  return {
    os: { platform, release: '1', prettyName: platform === 'darwin' ? 'macOS 26' : 'Ubuntu 24.04' }, arch: 'arm64', cpus: 8, memBytes: 16 * 1024 ** 3,
    home: platform === 'darwin' ? '/Users/someone' : '/home/someone', proxyEnv: {}, cloud: { imds: false }, internet: { github: true },
    tools: {}, uptimeSec: 60, probedAt: new Date().toISOString(),
    ios: platform === 'darwin' ? { xcode: '26.0', runtimes: ['iOS 26.0'] } : undefined,
    ...over,
  } as HostFacts;
}

async function writeRaw(alias: string, profile: Record<string, unknown>): Promise<void> {
  await fsp.mkdir(HOST_PROFILES_DIR, { recursive: true });
  await fsp.writeFile(path.join(HOST_PROFILES_DIR, `${alias}.json`), JSON.stringify(profile));
}

describe('a probe is stamped with the machine it was taken on', () => {
  it('on __local__, this machine\'s own id', async () => {
    const p = await recordProbedFacts('__local__', facts(process.platform));
    expect(p.probed?.machineId).toBe(await readMachineId());
  });
  it('on __local__, this machine\'s own id even when the daemon said another (one run under another HOME)', async () => {
    const p = await recordProbedFacts('__local__', facts(process.platform), OTHER_ID);
    expect(p.probed?.machineId).toBe(await readMachineId());
  });
  it('on another alias, the id the caller had from the daemon\'s hello', async () => {
    const p = await recordProbedFacts('devbox', facts('linux'), OTHER_ID);
    expect(p.probed?.machineId).toBe(OTHER_ID);
  });
});

describe('__local__ read on a machine that never took its probe', () => {
  it('a probe stamped with another machine\'s id is kept aside, with the note and the learned summary, and its tags are gone', async () => {
    await writeRaw('__local__', {
      host: '__local__', kind: 'laptop', kindReasons: ['macOS without cloud metadata'], kindSetByUser: true,
      userNote: 'The person\'s own laptop: borrow it for signed-in sites.', learned: { summary: 'iOS builds', sessionCount: 3, at: '2026-11-01T00:00:00Z' },
      probed: { ...facts('darwin'), machineId: OTHER_ID }, observed: { repoPaths: { r: { path: '/Users/someone/r', at: 'x' } }, reaches: {} }, updatedAt: 'x',
    });
    const p = await readHostProfile('__local__');
    expect(p.probed).toBeUndefined();
    expect(p.kind).toBe('unknown');
    expect(p.kindSetByUser).toBeUndefined();
    expect(p.userNote).toBeUndefined();
    expect(p.learned).toBeUndefined();
    expect(p.formerMachine?.probed?.machineId).toBe(OTHER_ID);
    expect(p.formerMachine?.userNote).toContain('borrow it');
    expect(p.formerMachine?.kind).toBe('laptop');
    // What Walnut saw happen here stays (a repo path is the alias's record, not a probe).
    expect(p.observed.repoPaths.r?.path).toBe('/Users/someone/r');
    const caps = hostCapabilities({ probed: p.probed ?? null, kind: p.kind, local: true, declared: [] } as never);
    expect(caps.tags).not.toContain('ios');
    expect(caps.tags).not.toContain('macos');
  });

  it('a new id on this system under this machine\'s name is this machine with a fresh home: its note stays', async () => {
    await writeRaw('__local__', { host: '__local__', kind: 'private-cloud-vm', kindReasons: [], userNote: 'The pod.',
      probed: { ...facts(process.platform, { fqdn: `${os.hostname()}.example.internal` }), machineId: OTHER_ID }, observed: { repoPaths: {}, reaches: {} }, updatedAt: 'x' });
    const p = await readHostProfile('__local__');
    expect(p.userNote).toBe('The pod.');
    expect(p.probed?.machineId).toBe(OTHER_ID);
    expect(p.formerMachine).toBeUndefined();
  });

  it('a new id under another name is another machine; a second move never drops the note the first one kept', async () => {
    await writeRaw('__local__', { host: '__local__', kind: 'laptop', kindReasons: [],
      probed: { ...facts(process.platform, { fqdn: 'some-other-machine' }), machineId: OTHER_ID },
      formerMachine: { at: 'x', kind: 'laptop', kindReasons: [], userNote: 'Moved by the first read.' }, observed: { repoPaths: {}, reaches: {} }, updatedAt: 'x' });
    const p = await readHostProfile('__local__');
    expect(p.probed).toBeUndefined();
    expect(p.formerMachine?.userNote).toBe('Moved by the first read.');
  });

  it('an unstamped probe of another OS (written before the stamp) is another machine\'s too', async () => {
    await writeRaw('__local__', { host: '__local__', kind: 'laptop', kindReasons: [], probed: facts(otherPlatform), observed: { repoPaths: {}, reaches: {} }, updatedAt: 'x' });
    const p = await readHostProfile('__local__');
    expect(p.probed).toBeUndefined();
    expect(p.formerMachine?.probed?.os?.platform).toBe(otherPlatform);
  });

  it('this machine\'s own probe, stamped or not, is read as it is', async () => {
    await writeRaw('__local__', { host: '__local__', kind: 'dev-box', kindReasons: [], userNote: 'mine', probed: facts(process.platform), observed: { repoPaths: {}, reaches: {} }, updatedAt: 'x' });
    expect((await readHostProfile('__local__')).probed?.os?.platform).toBe(process.platform);
    await recordProbedFacts('__local__', facts(process.platform));
    const p = await readHostProfile('__local__');
    expect(p.probed?.machineId).toBe(await readMachineId());
    expect(p.userNote).toBe('mine');
    expect(p.formerMachine).toBeUndefined();
  });

  it('a write after the read keeps the old machine\'s description aside, and the next probe is this machine\'s', async () => {
    await writeRaw('__local__', { host: '__local__', kind: 'laptop', kindReasons: [], userNote: 'old one', probed: { ...facts('darwin'), machineId: OTHER_ID }, observed: { repoPaths: {}, reaches: {} }, updatedAt: 'x' });
    await updateHostProfile('__local__', (p) => { p.observed.reaches.x = { ok: true, at: 'now' }; });
    const raw = JSON.parse(await fsp.readFile(path.join(HOST_PROFILES_DIR, '__local__.json'), 'utf8'));
    expect(raw.probed).toBeUndefined();
    expect(raw.formerMachine.userNote).toBe('old one');
    await recordProbedFacts('__local__', facts(process.platform));
    const p = await readHostProfile('__local__');
    expect(p.probed?.os?.platform).toBe(process.platform);
    expect(p.formerMachine?.userNote).toBe('old one');
  });
});

describe('another alias whose daemon is now another machine', () => {
  it('a probe stamped with another id than the last hello is aside; the person\'s note and kind for the alias stay', async () => {
    await writeRaw('devbox', {
      host: 'devbox', kind: 'dev-box', kindReasons: [], kindSetByUser: true, userNote: 'builds go here',
      probed: { ...facts('linux'), machineId: OTHER_ID }, machine: { id: 'a'.repeat(32), link: 'net:x', at: 'now' },
      observed: { repoPaths: {}, reaches: {} }, updatedAt: 'x',
    });
    const p = await readHostProfile('devbox');
    expect(p.probed).toBeUndefined();
    expect(p.userNote).toBe('builds go here');
    expect(p.kind).toBe('dev-box');
    expect(p.kindSetByUser).toBe(true);
  });
  it('no hello recorded, or an unstamped probe: read as it is (nothing says it is another machine)', async () => {
    const base = { host: 'devbox', kind: 'dev-box', kindReasons: [], observed: { repoPaths: {}, reaches: {} }, updatedAt: 'x' };
    expect(await foreignProbe({ ...base, probed: { ...facts(otherPlatform), machineId: OTHER_ID } } as never, 'devbox')).toBe(false);
    expect(await foreignProbe({ ...base, probed: facts(otherPlatform), machine: { id: 'a'.repeat(32), link: 'l', at: 'n' } } as never, 'devbox')).toBe(false);
  });
});
