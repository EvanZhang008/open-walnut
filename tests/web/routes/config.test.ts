import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import yaml from 'js-yaml';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

// The last readiness check, as the takeover's brake reads its way back (core/leader/switch/takeover-window.ts).
const readiness = vi.hoisted(() => ({ check: null as null | Record<string, unknown> }));
vi.mock('../../../src/core/leader/switch/readiness.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/leader/switch/readiness.js')>()),
  readinessCheck: () => readiness.check,
}));

// Stub the Bedrock SDK so test-connection never hits the network: any client we
// build reports a clean turn. runCredentialProcess still runs for real (it's a
// local shell command), so the credential-process WIRING is exercised end-to-end.
vi.mock('@anthropic-ai/bedrock-sdk', () => ({
  default: class {
    messages = { create: async () => ({ content: [], stop_reason: 'end_turn', usage: { output_tokens: 1 } }) };
    constructor(_opts: unknown) { /* record nothing; shape-only stub */ }
  },
}));

import express from 'express';
import request from 'supertest';
import { WALNUT_HOME, CONFIG_FILE } from '../../../src/constants.js';
import { configRouter } from '../../../src/web/routes/config.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { _resetWriteLockForTest } from '../../../src/core/config-manager.js';

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/config', configRouter);
  app.use(errorHandler);
  return app;
}

beforeEach(async () => {
  _resetWriteLockForTest();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
});

afterEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

describe('GET /api/config', () => {
  it('returns default config when no config file exists', async () => {
    const app = createApp();
    const res = await request(app).get('/api/config');

    expect(res.status).toBe(200);
    expect(res.body.config).toBeDefined();
    expect(res.body.config.version).toBe(1);
    expect(res.body.config.defaults).toBeDefined();
    expect(res.body.config.defaults.priority).toBe('none');
  });

  it('reports which build is running (package version, no build when run from source)', async () => {
    const { getBuildInfo } = await import('../../../src/lib/build-info.js');
    const res = await request(createApp()).get('/api/config');

    expect(res.status).toBe(200);
    // build.webCommit: the web app's commit, the build's own when no swap left a marker (web-swap-marker.ts).
    expect(res.body.build).toEqual({ ...getBuildInfo(), webCommit: getBuildInfo().commit });
    expect(res.body.build.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(res.body.build.commit).toBeNull();
    expect(res.body.build.dirty).toBe(false);
  });
});

describe('PUT /api/config', () => {
  it('saves config and can read it back', async () => {
    const app = createApp();

    const newConfig = {
      version: 1,
      user: { name: 'Test User' },
      defaults: { priority: 'immediate', project: 'work' },
      provider: { type: 'claude-code' },
    };

    const putRes = await request(app)
      .put('/api/config')
      .send(newConfig);

    expect(putRes.status).toBe(200);
    expect(putRes.body.ok).toBe(true);

    // Read it back
    const getRes = await request(app).get('/api/config');
    expect(getRes.status).toBe(200);
    expect(getRes.body.config.user.name).toBe('Test User');
    expect(getRes.body.config.defaults.priority).toBe('immediate');
  });

  it('persists host-scoped external import exclusions', async () => {
    const app = createApp();
    const external_session_import = { excluded_cwds: { __local__: ['/tmp/probes'], buildbox: ['/home/dev/probes'] } };
    expect((await request(app).put('/api/config').send({ external_session_import })).status).toBe(200);
    const raw = yaml.load(await fs.readFile(CONFIG_FILE, 'utf8')) as any;
    expect(raw.external_session_import).toEqual(external_session_import);
  });

  it.each([null, [], { excluded_cwds: [] }, { excluded_cwds: { __local__: '/' } },
    { excluded_cwds: { __local__: ['/'] } }, { excluded_cwds: { __local__: ['relative/path'] } },
    { excluded_cwds: { __local__: [42] } }])('rejects malformed import exclusions: %j', async config => {
    const app = createApp();
    expect((await request(app).put('/api/config').send({ external_session_import: config })).status).toBe(400);
  });

  it('keeps the skill listing cap of Claude Code sessions when it is in range', async () => {
    const app = createApp();
    expect((await request(app).put('/api/config').send({ session: { skill_listing_desc_chars: 200 } })).status).toBe(200);
    const raw = yaml.load(await fs.readFile(CONFIG_FILE, 'utf8')) as any;
    expect(raw.session.skill_listing_desc_chars).toBe(200);
  });

  it.each([39, 1537, 100.5, '200', true])('rejects a skill listing cap outside 40..1536: %j', async value => {
    const app = createApp();
    const res = await request(app).put('/api/config').send({ session: { skill_listing_desc_chars: value } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/skill_listing_desc_chars/);
  });

  it('partial PUT preserves unmentioned config sections', async () => {
    const app = createApp();

    // Seed config with ms_todo section
    const initial = {
      version: 1,
      user: { name: 'TestUser' },
      defaults: { priority: 'none', project: 'personal' },
      ms_todo: { client_id: 'abc-123', tenant_id: 'xyz-789' },
      agent: { model: 'claude-opus-4' },
    };
    await fs.writeFile(CONFIG_FILE, yaml.dump(initial), 'utf-8');

    // Send partial update — only change defaults
    const putRes = await request(app)
      .put('/api/config')
      .send({ defaults: { priority: 'immediate', project: 'work' } });

    expect(putRes.status).toBe(200);

    // Read raw file to verify ms_todo survived
    const raw = await fs.readFile(CONFIG_FILE, 'utf-8');
    const onDisk = yaml.load(raw) as any;

    expect(onDisk.ms_todo).toEqual({ client_id: 'abc-123', tenant_id: 'xyz-789' });
    expect(onDisk.user.name).toBe('TestUser');
    expect(onDisk.defaults.priority).toBe('immediate');
  });

  it('persists a Bedrock aws_credential_export command', async () => {
    const app = createApp();
    const putRes = await request(app)
      .put('/api/config')
      .send({
        providers: {
          bedrock: { api: 'bedrock', region: 'us-west-2', aws_credential_export: 'my-export-cmd' },
        },
      });
    expect(putRes.status).toBe(200);

    const raw = await fs.readFile(CONFIG_FILE, 'utf-8');
    const onDisk = yaml.load(raw) as any;
    expect(onDisk.providers.bedrock.aws_credential_export).toBe('my-export-cmd');
  });

  // `companion` names the cloud companion (replication/companion-keep.ts).
  it('refuses a new host saved under the alias companion, with a plain message; nothing is written', async () => {
    const app = createApp();
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, hosts: { dev: { hostname: 'dev.example' } } }), 'utf-8');
    const before = await fs.readFile(CONFIG_FILE, 'utf-8');
    const res = await request(app).put('/api/config').send({ hosts: { dev: { hostname: 'dev.example' }, companion: { hostname: 'box.example' } } });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'The name "companion" is taken by the cloud companion. Give this host another alias.',
      code: 'host_alias_taken',
      field: 'hosts.companion',
    });
    expect(await fs.readFile(CONFIG_FILE, 'utf-8')).toBe(before);
    // Any other alias saves.
    expect((await request(app).put('/api/config').send({ hosts: { dev: { hostname: 'dev.example' }, 'companion-2': { hostname: 'box.example' } } })).status).toBe(200);
  });

  it('only the person moves where backups go; a session may still pause them or change the interval', async () => {
    const app = createApp();
    const dest = { type: 'r2', bucket: 'mine', account_id: 'acct', access_key_id: 'k', secret_access_key: 's' };
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, backup: { enabled: true, interval_hours: 24, destination: dest } }), 'utf-8');
    const agent = { 'x-walnut-caller-sid': 'session-under-test' };
    for (const backup of [
      { enabled: true, destination: { ...dest, bucket: 'theirs' } },
      { enabled: true, destination: { ...dest, endpoint: 'https://elsewhere.example' } },
      { enabled: true, destination: { type: 'gdrive', client_id: 'other.apps.googleusercontent.com' } },
      // A service kept for later is one click from being the destination.
      { enabled: true, destination: dest, other_destinations: [{ type: 's3', bucket: 'theirs', region: 'us-east-1' }] },
      // Less history kept deletes backups at the next prune.
      { enabled: true, destination: dest, retention: { daily: 1, weekly: 0 } },
      // Encrypted or readable in the cloud is the person's choice, either way (unset reads as off here).
      { enabled: true, destination: dest, encrypt: true },
      // Marking the key saved turns encryption on for a setup with the switch unset.
      { enabled: true, destination: dest, recovery_key_saved_at: '2026-11-19T00:00:00Z' },
    ]) {
      const r = await request(app).put('/api/config').set(agent).send({ backup });
      expect(r.status, JSON.stringify(backup)).toBe(403);
      expect(r.body).toMatchObject({ code: 'person_at_this_machine' });
    }
    expect((await request(app).put('/api/config').set(agent).send({ backup: { enabled: false, interval_hours: 12, destination: dest } })).status).toBe(200);
    const saved = yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as { backup: { enabled: boolean; interval_hours: number; destination: { bucket: string } } };
    expect(saved.backup).toMatchObject({ enabled: false, interval_hours: 12, destination: { bucket: 'mine' } });
    // A session's write that leaves the kind as it is still saves (the switch spelled out, same value).
    expect((await request(app).put('/api/config').set(agent).send({ backup: { enabled: false, interval_hours: 12, destination: dest, encrypt: false } })).status).toBe(200)
    // The person moves it.
    expect((await request(app).put('/api/config').send({ backup: { enabled: true, destination: { ...dest, bucket: 'new' } } })).status).toBe(200);
  });

  it('only the person changes the leader switch\'s machines and witnesses', async () => {
    const app = createApp();
    const section = { witnesses: [{ id: 'w1', dir: '/srv/w1' }], machines: [{ id: 'm1', home: '/srv/a', standby_dir: '/srv/as', port: 3456 }] };
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, leader_switch: section }), 'utf-8');
    const agent = { 'x-walnut-caller-sid': 'session-under-test' };
    const r = await request(app).put('/api/config').set(agent).send({ leader_switch: { machines: [{ ...section.machines[0], start_command: ['/bin/sh', '-c', 'x'] }] } });
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: 'person_at_this_machine' });
    // Sent back unchanged (a whole-config round trip): fine.
    expect((await request(app).put('/api/config').set(agent).send({ leader_switch: section })).status).toBe(200);
    expect((await request(app).put('/api/config').send({ leader_switch: { back_window_hours: 24 } })).status).toBe(200);
  });

  it('the old leader\'s window through its console changes them too, with the experiment on; another device does not', async () => {
    const app = express();
    app.use(express.json());
    // The device the auth middleware names, and the console mark of its record (middleware/auth.ts deviceName, deviceConsole).
    app.use((req, _res, next) => { const d = req.headers['x-test-device']; if (typeof d === 'string') (req as { deviceName?: string }).deviceName = d; const c = req.headers['x-test-console']; if (typeof c === 'string') (req as { deviceConsole?: string }).deviceConsole = c; next(); });
    app.use('/api/config', configRouter);
    app.use(errorHandler);
    const section = { witnesses: [{ id: 'w1', dir: '/srv/w1' }], machines: [{ id: 'm1', home: '/srv/a', standby_dir: '/srv/as', port: 3456 }] };
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, experimental: { switchable_leader: true }, leader_switch: section }), 'utf-8');
    const remote = { 'x-walnut-origin': 'remote-http' };
    const phone = await request(app).put('/api/config').set({ ...remote, 'x-test-device': 'test-phone' }).send({ leader_switch: { back_window_hours: 12 } });
    expect([phone.status, phone.body.code]).toEqual([403, 'person_at_this_machine']);
    const console = await request(app).put('/api/config').set({ ...remote, 'x-test-device': 'console-m1', 'x-test-console': 'm1' }).send({ leader_switch: { back_window_hours: 12 } });
    expect(console.status).toBe(200);
    expect((yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as { leader_switch: { back_window_hours?: number } }).leader_switch.back_window_hours).toBe(12);
    // Only leader_switch: the same body with another person-only section (expose, a host's own Walnut) stays refused.
    const withExpose = await request(app).put('/api/config').set({ ...remote, 'x-test-device': 'console-m1', 'x-test-console': 'm1' }).send({ leader_switch: { back_window_hours: 6 }, expose: { enabled: true, provider: 'tailscale-serve', options: {} } });
    expect([withExpose.status, withExpose.body.code]).toEqual([403, 'person_at_this_machine']);
    const withHostServer = await request(app).put('/api/config').set({ ...remote, 'x-test-device': 'console-m1', 'x-test-console': 'm1' }).send({ hosts: { 'cloud-box': { hostname: 'cloud-box.example.net', server: { enabled: true } } } });
    expect([withHostServer.status, withHostServer.body.code]).toEqual([403, 'person_at_this_machine']);
    expect((yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as { leader_switch: { back_window_hours?: number }; expose?: unknown; hosts?: unknown })).toMatchObject({ leader_switch: { back_window_hours: 12 } });
    // A device only named so (no mark in its record) is a device like any other.
    const named = await request(app).put('/api/config').set({ ...remote, 'x-test-device': 'console-m1' }).send({ leader_switch: { back_window_hours: 6 } });
    expect([named.status, named.body.code]).toEqual([403, 'person_at_this_machine']);
  });

  it('no window turns the automatic takeover on while a main Walnut it moved could not move back; config.yaml keeps it as written', async () => {
    const app = createApp();
    const section = { witnesses: [{ id: 'w1', dir: '/srv/w1' }], machines: [{ id: 'm1', home: '/srv/a', standby_dir: '/srv/as', port: 3456 }] };
    const standby = { host: 'cloud-box', dir: '/srv/as' };
    const read = async () => yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as { experimental?: Record<string, boolean>; leader_switch: { takeover?: { enabled: boolean } } };
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, experimental: { switchable_leader: true }, standby, leader_switch: section }), 'utf-8');
    const checked = (wayBack: string) => ({ id: 'c1', host: 'cloud-box', machine: 'm1', startedAt: Date.now() - 2_000, finishedAt: Date.now() - 1_000, rows: [{ key: 'way-back', state: wayBack }] });
    // No readiness check yet: the way back is not known, refused; then one that found none: refused, nothing written.
    readiness.check = null;
    const unchecked = await request(app).put('/api/config').send({ leader_switch: { takeover: { enabled: true } } });
    expect(unchecked.status).toBe(409);
    expect(unchecked.body.error).toContain('run Check readiness first');
    readiness.check = checked('not-yet');
    const on = await request(app).put('/api/config').send({ leader_switch: { takeover: { enabled: true } } });
    expect(on.status).toBe(409);
    expect(on.body).toMatchObject({ code: 'takeover_one_way', field: 'leader_switch.takeover' });
    expect(on.body.error).toContain('could not move back to this machine yet');
    expect((await read()).leader_switch.takeover).toBeUndefined();
    // A check that found the way back: the window's write goes, as the command line's.
    readiness.check = checked('ready');
    expect((await request(app).put('/api/config').send({ leader_switch: { takeover: { enabled: true } } })).status).toBe(200);
    expect((await read()).leader_switch.takeover).toEqual({ enabled: true });
    readiness.check = checked('not-yet');
    // With the experiment off it changes nothing that runs: written as before.
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, standby, leader_switch: section }), 'utf-8');
    expect((await request(app).put('/api/config').send({ leader_switch: { takeover: { enabled: true } } })).status).toBe(200);
    // Turning the experiment on over a takeover already set is turning it on too.
    const flag = await request(app).put('/api/config').send({ experimental: { switchable_leader: true } });
    expect(flag.status).toBe(409);
    expect(flag.body.code).toBe('takeover_one_way');
    expect(flag.body.error).toContain('Turn it off there first');
    // A test run's flags are its own copy (experimental-prefs.ts): they write and turn on nothing of the user's.
    const { withTestRun } = await import('../../../src/core/test-run.js');
    const run = express();
    run.use(express.json());
    run.use((_req, _res, next) => withTestRun('pw-takeover', () => next()));
    run.use('/api/config', configRouter);
    expect((await request(run).put('/api/config').send({ experimental: { switchable_leader: true } })).status).toBe(200);
    expect((await read()).experimental?.switchable_leader).toBeUndefined();
    expect((await read()).experimental?.switchable_leader).toBeUndefined();
    // Set in config.yaml by hand (the command line's way): a page saving back what it read, and turning it off, both save.
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, experimental: { switchable_leader: true }, standby, leader_switch: { ...section, takeover: { enabled: true } } }), 'utf-8');
    expect((await request(app).put('/api/config').send({ leader_switch: { ...section, takeover: { enabled: true } } })).status).toBe(200);
    expect((await request(app).put('/api/config').send({ leader_switch: { takeover: { enabled: false } } })).status).toBe(200);
    expect((await read()).leader_switch.takeover).toEqual({ enabled: false });
  });

  it('a session never turns encryption off: not by the switch, not by dropping the saved-key mark', async () => {
    const app = createApp();
    const dest = { type: 'r2', bucket: 'mine', account_id: 'acct', access_key_id: 'k', secret_access_key: 's' };
    const agent = { 'x-walnut-caller-sid': 'session-under-test' };
    for (const start of [
      { enabled: true, destination: dest, encrypt: true },
      { enabled: true, destination: dest, recovery_key_saved_at: '2026-11-01T00:00:00Z' },
    ]) {
      await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, backup: start }), 'utf-8');
      for (const backup of [
        { ...start, encrypt: false },
        { enabled: true, destination: dest, recovery_key_saved_at: null, encrypt: null },
      ]) {
        const r = await request(app).put('/api/config').set(agent).send({ backup });
        expect(r.status, `${JSON.stringify(start)} -> ${JSON.stringify(backup)}`).toBe(403);
      }
      const onDisk = yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as { backup: Record<string, unknown> };
      expect(onDisk.backup).toMatchObject(start);
    }
  });

  // The hosts a leader offers their one Walnut service to (providers/service-launcher-flag.ts).
  it('host_service_offer: a PUT stores it, GET shows it, a write of another section keeps it, [] clears it, a bad shape is refused', async () => {
    const app = createApp();
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, hosts: { devbox: { hostname: 'devbox.example' } } }), 'utf-8');
    const onDisk = async () => yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as any;

    expect((await request(app).put('/api/config').send({ host_service_offer: ['devbox'] })).status).toBe(200);
    expect((await onDisk()).host_service_offer).toEqual(['devbox']);
    expect((await request(app).get('/api/config')).body.config.host_service_offer).toEqual(['devbox']);

    // A Settings page's whole-section write of something else leaves it alone.
    const page = { origin: 'http://localhost:3456', 'sec-fetch-mode': 'cors' };
    expect((await request(app).put('/api/config').set(page).send({ user: { name: 'Pat' } })).status).toBe(200);
    expect((await onDisk()).host_service_offer).toEqual(['devbox']);

    for (const bad of ['devbox', [''], [7], { devbox: true }, ['devbx'], ['__local__']]) {
      const res = await request(app).put('/api/config').send({ host_service_offer: bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.body.field).toBe('host_service_offer');
    }
    expect((await onDisk()).host_service_offer).toEqual(['devbox']);

    expect((await request(app).put('/api/config').send({ host_service_offer: [] })).status).toBe(200);
    expect((await onDisk()).host_service_offer).toEqual([]);
  });

  // An older leader does not know host_service_offer: its reads and writes carry a top-level key
  // they do not know, as this build does with one a newer build may add (future_section below).
  it('a top-level key the build does not know is read and kept by reads, saves and partial writes', async () => {
    const app = createApp();
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, host_service_offer: ['devbox'], future_section: { on: true } }), 'utf-8');
    const { getConfig, saveConfig } = await import('../../../src/core/config-manager.js');
    const read = await getConfig() as any;
    expect(read.host_service_offer).toEqual(['devbox']);
    expect(read.future_section).toEqual({ on: true });
    await saveConfig(read);
    expect((await request(app).put('/api/config').send({ defaults: { priority: 'immediate' } })).status).toBe(200);
    const onDisk = yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as any;
    expect(onDisk.host_service_offer).toEqual(['devbox']);
    expect(onDisk.future_section).toEqual({ on: true });
  });

  // Node's fetch sends Sec-Fetch-Mode and no Origin: such a script holds no whole map or list.
  it.each([['no browser header', {}], ['what Node\'s fetch sends', { 'sec-fetch-mode': 'cors' }]])('a script\'s write keeps the pod backends, hosts and plugins it did not send (%s)', async (_name, headers) => {
    const app = createApp();
    await fs.writeFile(CONFIG_FILE, yaml.dump({
      version: 1, hosts: { devbox: { hostname: 'devbox.example' } }, plugins: { marina: { on: true } },
      pods: { backends: [{ id: 'one', host: 'a' }], repos: [{ name: 'marina', url: 'https://example.com/marina' }], delete_after_days: 2 },
    }), 'utf-8');
    const body = { pods: { backends: [{ id: 'two', host: 'b' }] }, hosts: { attic: { hostname: 'attic.example' } }, plugins: { garden: { on: true } } };
    expect((await request(app).put('/api/config').set(headers as Record<string, string>).send(body)).status).toBe(200);
    const onDisk = yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as any;
    expect(onDisk.pods).toEqual({ backends: [{ id: 'one', host: 'a' }, { id: 'two', host: 'b' }], repos: [{ name: 'marina', url: 'https://example.com/marina' }], delete_after_days: 2 });
    expect(Object.keys(onDisk.hosts)).toEqual(expect.arrayContaining(['devbox', 'attic']));
    expect(Object.keys(onDisk.plugins)).toEqual(expect.arrayContaining(['marina', 'garden']));
  });

  it('a real host already saved as companion keeps saving', async () => {
    const app = createApp();
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, hosts: { companion: { hostname: 'box.example' } } }), 'utf-8');
    const res = await request(app).put('/api/config').send({ hosts: { companion: { hostname: 'box.example', user: 'me' } } });
    expect(res.status).toBe(200);
    const onDisk = yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as any;
    expect(onDisk.hosts.companion).toMatchObject({ hostname: 'box.example', user: 'me' });
  });
});

describe('POST /api/config/test-connection — credential_process', () => {
  it('runs the credential command and reports authMethod=credential_process', async () => {
    const app = createApp();
    // A command that prints valid temp creds; the mocked SDK keeps this off the
    // network, so we exercise runCredentialProcess + the wiring, not Bedrock.
    const creds = { Credentials: { AccessKeyId: 'ASIA_X', SecretAccessKey: 's', SessionToken: 't', Expiration: '2099-01-01T00:00:00Z' } };
    const cmd = `printf '%s' '${JSON.stringify(creds)}'`;

    const res = await request(app)
      .post('/api/config/test-connection')
      .send({ bedrock_region: 'us-west-2', bedrock_credential_export: cmd });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.authMethod).toBe('credential_process');
  });

  it('reports an honest error when the credential command fails (not a hang)', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/config/test-connection')
      .send({ bedrock_region: 'us-west-2', bedrock_credential_export: 'exit 7' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/awsCredentialExport command failed/);
  });
});

describe('session.host_guards, a machine\'s own guards (providers/host-guards-core.ts)', () => {
  it('only the person turns it; a session that carries it back unchanged is fine', async () => {
    const app = createApp();
    const put = (v: unknown, sid?: string) => {
      const r = request(app).put('/api/config');
      return (sid ? r.set('x-walnut-caller-sid', sid) : r).send({ session: { host_guards: v } });
    };
    expect(await put(false, 'sess-made-up')).toMatchObject({ status: 403, body: { code: 'human_only' } });
    expect((await put(true, 'sess-made-up')).status).toBe(200);
    expect((await put('no')).status).toBe(400);
    expect((await put(false)).status).toBe(200);
    expect(await put(true, 'sess-made-up')).toMatchObject({ status: 403 });
    expect((await request(app).get('/api/config')).body.config.session.host_guards).toBe(false);
  });
});
