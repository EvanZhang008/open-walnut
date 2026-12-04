/**
 * /api/leader-hosts (src/web/routes/leader-hosts.ts): with the experiment switchable_leader off it says `{ on: false }`
 * and its check routes are not there, so Settings > Remote Hosts stays as it was; on, it names each host row's role and
 * who may act; a readiness check starts only from this machine, only on the row that keeps the standby copy, only when
 * that row is one of the switch's machines, and one at a time. The check's parts are stand-ins here (readiness-deps.ts
 * is mocked); their real run is the rehearsal's (scripts/leader-switch/hosts-view-rehearsal.ts).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leader-hosts-route'));

// The check's parts wait on `gate` so a second ask meets the first still running.
let gate: Promise<void> = Promise.resolve();
vi.mock('../../../src/core/leader/switch/readiness-deps.js', () => ({
  // No switch runs from this home: the page's switchNeeds is null (switch-host-needs.ts).
  switchUnderWayAt: () => null,
  productionReadinessDeps: () => ({
    permit: () => ({ machine: 'machine-a', state: 'leading', mayAct: true }),
    readWitnesses: async () => { await gate; return { answered: 3, of: 3, need: 2, naming: 3, standingHolder: 'machine-a' }; },
    begin: async () => ({ ok: false, status: 409, why: 'stand-in' }),
    candidate: async () => ({ ok: false, why: 'stand-in' }),
    catchUp: async () => ({ ok: false, why: 'stand-in' }),
    wayBack: async () => ({ answered: 1, alone: 1, need: 2, of: 3, relayNeeded: true, relayCommit: false }),
    commitWindowMs: () => 300_000,
    version: () => '0.0.0',
    newSwitchId: () => `sw-${Math.random().toString(36).slice(2)}`,
    olderVersion: () => false,
    switchUnderWay: () => null,
    deadlineMs: () => 60_000,
    now: () => Date.now(),
  }),
}));

// A follower reads the experiment as the leader set it: its config copy (replication/kinds/config.ts).
let copyFlags: Record<string, boolean> | null = null;
vi.mock('../../../src/core/replication/kinds/config.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readConfigCopy: async () => (copyFlags ? { experimental: copyFlags } : null),
}));

// The confirm's lists and the result after a switch (switch-plan-read.ts) as a test sets them: who gets them read, and
// what a slow or failing read leaves; left unset, the real readers.
const plan = vi.hoisted(() => ({ switchPlanOf: null as null | (() => Promise<unknown>), switchedOf: null as null | (() => Promise<unknown>), planCalls: 0 }));
vi.mock('../../../src/core/leader/switch/switch-plan-read.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/leader/switch/switch-plan-read.js')>();
  return {
    ...real,
    switchPlanOf: (o: Parameters<typeof real.switchPlanOf>[0]) => { plan.planCalls++; return plan.switchPlanOf ? plan.switchPlanOf() : real.switchPlanOf(o); },
    switchedOf: (o: Parameters<typeof real.switchedOf>[0]) => (plan.switchedOf ? plan.switchedOf() : real.switchedOf(o)),
  };
});

import express from 'express';
import request from 'supertest';
import { WALNUT_HOME } from '../../../src/constants.js';
import { updateConfig } from '../../../src/core/config-manager.js';
import { leaderHostsRouter } from '../../../src/web/routes/leader-hosts.js';
import { readinessCheck, resetReadinessForTests } from '../../../src/core/leader/switch/readiness.js';

function app() {
  const a = express();
  a.use(express.json());
  // The device the auth middleware names, and the console mark of its record (middleware/auth.ts deviceName, deviceConsole).
  a.use((req, _res, next) => { const d = req.headers['x-test-device']; if (typeof d === 'string') (req as { deviceName?: string }).deviceName = d; const c = req.headers['x-test-console']; if (typeof c === 'string') (req as { deviceConsole?: string }).deviceConsole = c; next(); });
  a.use('/api/leader-hosts', leaderHostsRouter);
  return a;
}
/** A caller off this machine, as a phone through the tunnel (request-origin.ts: the header only lowers trust). */
const PHONE = { 'x-walnut-origin': 'remote-http' };

function section(hostKey: string) {
  const root = path.join(WALNUT_HOME, 'switch');
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }));
  const machines = [
    { id: 'machine-a', home: WALNUT_HOME, standby_dir: path.join(root, 'a-standby'), port: 4950 },
    { id: 'machine-b', home: path.join(root, 'b-home'), standby_dir: path.join(root, 'b-standby'), port: 4951, host_key: hostKey },
  ];
  return { witnesses, machines };
}

async function on(over: Record<string, unknown> = {}) {
  await updateConfig({
    experimental: { switchable_leader: true },
    hosts: { 'cloud-box': { hostname: 'cloud-box.example.net' }, 'spare-box': { hostname: 'spare-box.example.net' } },
    standby: { dir: path.join(WALNUT_HOME, 'switch', 'b-copy'), host: 'cloud-box' },
    leader_switch: section('cloud-box'),
    ...over,
  } as never);
}

beforeEach(async () => {
  resetReadinessForTests();
  gate = Promise.resolve();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
  fs.mkdirSync(WALNUT_HOME, { recursive: true });
  await updateConfig({ experimental: { switchable_leader: false } } as never);
});
afterEach(() => {
  resetReadinessForTests();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
});

describe('/api/leader-hosts: the confirm\'s lists and the result after a switch', () => {
  afterEach(() => { plan.switchPlanOf = null; plan.switchedOf = null; plan.planCalls = 0; });

  it('the confirm\'s lists only for a caller who may act: never read for a phone', async () => {
    await on();
    plan.switchPlanOf = async () => ({ host: 'cloud-box', checkId: 'c1', plugins: [], sessions: { hosts: [], here: 0 } });
    plan.switchedOf = async () => null;
    const person = (await request(app()).get('/api/leader-hosts')).body;
    expect([person.canAct, person.switchPlan?.checkId]).toEqual([true, 'c1']);
    plan.planCalls = 0;
    const phone = (await request(app()).get('/api/leader-hosts').set(PHONE)).body;
    expect([phone.canAct, phone.switchPlan]).toEqual([false, null]);
    expect(plan.planCalls).toBe(0);
  });

  it('a read slower than its deadline, or one that fails, leaves its part out and the page still answers', async () => {
    await on();
    // The plan's read never ends: the page answers at all only because its deadline cut it.
    plan.switchPlanOf = () => new Promise(() => {});
    plan.switchedOf = async () => { throw new Error('stand-in'); };
    const r = await request(app()).get('/api/leader-hosts');
    expect(r.status).toBe(200);
    expect([r.body.switchPlan, r.body.switched]).toEqual([null, null]);
  }, 20_000);
});

describe('/api/leader-hosts', () => {
  it('off: the page reads `{ on: false }` and the check routes are not there', async () => {
    expect((await request(app()).get('/api/leader-hosts')).body).toEqual({ on: false });
    expect((await request(app()).get('/api/leader-hosts/check')).status).toBe(404);
    expect((await request(app()).post('/api/leader-hosts/check').send({ host: 'cloud-box' })).status).toBe(404);
  });

  it('on: each row\'s role, the standby copy, and who may act', async () => {
    await on();
    const here = await request(app()).get('/api/leader-hosts');
    expect(here.status).toBe(200);
    expect(here.body).toMatchObject({
      // No readiness check has found the way back yet (core/leader/switch/takeover-window.ts): the page is told why.
      on: true, canAct: true, section: { ok: true, relayCommit: false, takeover: null, takeoverRefusal: 'unchecked' },
      standby: { host: 'cloud-box', behindS: null },
      hosts: { 'cloud-box': { machine: 'machine-b', role: 'standby', switchTarget: true }, 'spare-box': { role: null, switchTarget: false } },
      check: null,
    });
    expect(here.body.witnessPlaces.map((w: { id: string }) => w.id)).toEqual(['w1', 'w2', 'w3']);
    // Whether the caller sits at this machine: the page names it so (here.atCaller), whoever may act.
    expect(here.body.here).toMatchObject({ atCaller: true });
    const phone = await request(app()).get('/api/leader-hosts').set(PHONE);
    expect(phone.body).toMatchObject({ on: true, canAct: false, standby: { host: 'cloud-box' }, here: { atCaller: false } });
    const atConsole = await request(app()).get('/api/leader-hosts').set({ ...PHONE, 'x-test-device': 'console-machine-a', 'x-test-console': 'machine-a' });
    expect(atConsole.body).toMatchObject({ canAct: true, here: { atCaller: false } });
  });

  it('a section that does not parse is named, and no check starts', async () => {
    await on({ leader_switch: { witnesses: [], machines: [] } });
    const res = await request(app()).get('/api/leader-hosts');
    expect(res.body.section.ok).toBe(false);
    expect(res.body.section.problem).toMatch(/witnesses/);
    const start = await request(app()).post('/api/leader-hosts/check').send({ host: 'cloud-box' });
    expect(start.status).toBe(409);
    expect(start.body.code).toBe('not_set_up');
  });

  it('a check starts only from this machine, on the standby\'s row, when that row is a switch machine', async () => {
    await on();
    const phone = await request(app()).post('/api/leader-hosts/check').set(PHONE).send({ host: 'cloud-box' });
    expect(phone.status).toBe(403);
    expect(phone.body.code).toBe('not_on_this_machine');
    // A device named for a machine outside the leader set is a phone like any other.
    expect((await request(app()).post('/api/leader-hosts/check').set({ ...PHONE, 'x-test-device': 'console-machine-z', 'x-test-console': 'machine-z' }).send({ host: 'cloud-box' })).status).toBe(403);
    const other = await request(app()).post('/api/leader-hosts/check').send({ host: 'spare-box' });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('not_standby');
    expect(readinessCheck()).toBeNull();

    await on({ leader_switch: section('some-other-name') });
    const notMachine = await request(app()).post('/api/leader-hosts/check').send({ host: 'cloud-box' });
    expect(notMachine.status).toBe(409);
    expect(notMachine.body.code).toBe('not_a_machine');
    expect(readinessCheck()).toBeNull();
  });

  it('one check at a time: asking again while it runs gets the running one; it ends with its verdict', async () => {
    await on();
    let release!: () => void;
    gate = new Promise((r) => { release = r; });
    // From the old leader's window through its console (the device of a machine of the leader set): it starts.
    const first = await request(app()).post('/api/leader-hosts/check').set({ ...PHONE, 'x-test-device': 'console-machine-a', 'x-test-console': 'machine-a' }).send({ host: 'cloud-box' });
    expect(first.status).toBe(200);
    expect(first.body.check).toMatchObject({ host: 'cloud-box', machine: 'machine-b' });
    expect(first.body.check.finishedAt).toBeUndefined();
    const again = await request(app()).post('/api/leader-hosts/check').send({ host: 'cloud-box' });
    expect(again.body.check.id).toBe(first.body.check.id);
    const read = await request(app()).get('/api/leader-hosts/check');
    expect(read.body.check.id).toBe(first.body.check.id);
    release();
    for (let i = 0; i < 200 && !readinessCheck()?.finishedAt; i++) await new Promise((r) => setTimeout(r, 5));
    const ended = (await request(app()).get('/api/leader-hosts')).body.check;
    expect(ended).toMatchObject({ id: first.body.check.id, verdict: 'refused' });
  });
});

describe('/api/leader-hosts on a follower, where the leader is away (its route-table row is an away read)', () => {
  const WALNUT = 'walnut-away-route';
  const root = () => path.join(WALNUT_HOME, 'machine', 'leader-witness');
  beforeEach(() => {
    vi.stubEnv('WALNUT_ROLE', 'replica');
    vi.stubEnv('WALNUT_MACHINE_ID_FILE', path.join(WALNUT_HOME, 'machine', 'machine-id'));
    vi.stubEnv('WALNUT_WALNUT_ID', WALNUT);
  });
  afterEach(() => { vi.unstubAllEnvs(); copyFlags = null; });

  it('off: the row\'s own needs_leader, its headers too, as the dispatcher answers it', async () => {
    // This server's own config.yaml with the experiment on is not the user's switch: the leader's copy says off.
    await updateConfig({ experimental: { switchable_leader: true } } as never);
    copyFlags = { switchable_leader: false };
    const r = await request(app()).get('/api/leader-hosts');
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: { code: 'needs_leader', why: 'fleet_needs_mac', retryAfter: 5, message: expect.stringMatching(/\S/) } });
    expect(r.headers['retry-after']).toBe('5');
    expect(r.headers['x-walnut-answered-via']).toBe('replica');
  });

  it('on: the standby watch\'s newest note at this server\'s witness, read only, and no one may act from here', async () => {
    copyFlags = { switchable_leader: true };
    const empty = await request(app()).get('/api/leader-hosts');
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ on: true, canAct: false, away: { keeps: false, watch: null, stale: true } });
    expect(empty.body).not.toHaveProperty('hosts');
    const dir = path.join(root(), WALNUT, 'w-cloud');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'permit-record.json'), '{}');
    const at = new Date(Date.now() - 30_000).toISOString();
    fs.writeFileSync(path.join(dir, 'switch-notes.json'), JSON.stringify({ notes: [{ switchId: 'watch', machine: 'machine-b', step: 'off', why: 'the automatic takeover is off', at, leader: 'machine-a', gone: true, answered: 3, of: 3, needed: 2 }] }));
    const before = fs.readFileSync(path.join(dir, 'switch-notes.json'), 'utf8');
    const read = await request(app()).get('/api/leader-hosts').set(PHONE);
    expect(read.body).toMatchObject({ on: true, canAct: false, away: { keeps: true, stale: false, watch: { machine: 'machine-b', state: 'off', leader: 'machine-a', gone: true, at: Date.parse(at) } } });
    // The person at this server's own window cannot act from it either: a follower holds no switch.
    expect((await request(app()).get('/api/leader-hosts')).body.canAct).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'switch-notes.json'), 'utf8')).toBe(before);
  });
});
