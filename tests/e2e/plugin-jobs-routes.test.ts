/**
 * The plugin jobs routes through a REAL server (src/web/routes/plugin-jobs-routes.ts).
 * The plugin page reads GET /api/plugin-runtime/:id/jobs every 10 s on every plugin's
 * page, so a normal state answers 200 with no jobs and the reason: an error status
 * there was logged by the browser on every read (a 404 for each plugin without jobs).
 * A test server places no jobs, which is one of those normal states.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server as HttpServer } from 'node:http';
import fs from 'node:fs/promises';

import path from 'node:path';
import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';
import { CLOUD_BOX_HOST_ALIAS, setCloudBoxState } from '../../src/core/hosts/cloud-box-host.js';
import { _setLeaderSendPermitForTest } from '../../src/core/plugins/backend-leader-sends.js';
import * as doors from '../../src/core/leader/switch/doors.js';

/** A write permission that counts every send (the placements below need one: review round 3, N2). */
const COUNTING = { trial: false, runtime: { beginSend: async () => {}, reportSend: () => {}, sendStatus: () => 'free' as const } };

let server: HttpServer;
let port: number;

async function api(method: string, route: string, body?: unknown) {
  const r = await fetch(`http://localhost:${port}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  _setLeaderSendPermitForTest(async () => COUNTING);
  server = await startServer({ port: 0, dev: true });
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
}, 90_000);

afterAll(async () => {
  _setLeaderSendPermitForTest(null);
  await stopServer();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('plugin jobs routes', () => {
  it('the status GET answers 200 with no jobs and the reason where none are placed', async () => {
    const res = await api('GET', '/api/plugin-runtime/acme-none/jobs');
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ pluginId: 'acme-none', declared: [], jobs: [], reason: expect.stringMatching(/test server/) });
  });

  it('a request the page makes only for a shown job still says why it cannot be answered', async () => {
    const logs = await api('GET', '/api/plugin-runtime/acme-none/jobs/worker/logs');
    expect(logs.status).toBe(503);
    expect(logs.data.error).toMatch(/test server/);
  });

  // A connection is an abstraction: the cloud box takes a job's code over its tunnel
  // (DaemonConnection.uploadFile; cloud-box-link-features-twins-e2e.test.ts), so it is a
  // place for jobs like any other host. A name that is no host is still refused.
  it('jobs may be placed on the cloud box, and an unknown host is still refused', async () => {
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\n');
    setCloudBoxState({ domain: 'box.example.test', secure: true, capability: 'ready', checkedAt: null });
    try {
      const put = await api('PUT', '/api/plugin-runtime/acme-none/jobs/run-on', { runOn: CLOUD_BOX_HOST_ALIAS });
      expect(put).toEqual({ status: 200, data: { pluginId: 'acme-none', runOn: CLOUD_BOX_HOST_ALIAS } });
      const unknown = await api('PUT', '/api/plugin-runtime/acme-none/jobs/run-on', { runOn: 'no-such-box' });
      expect(unknown.status).toBe(400);
      expect(unknown.data.error).toBe('no-such-box is not a host in Settings, Hosts');
    } finally {
      setCloudBoxState(null);
    }
  });

  // Experiment plugin_backend_on_host: a built-in plugin's "Runs on" places its backend, only here
  // or on a machine that can sign in by itself; a built-in whose sign-in lives in its settings is refused and nothing is copied.
  it('with plugin backends on hosts, a built-in plugin is refused for a machine that does not hold its settings', async () => {
    const hosts = 'hosts:\n  devbox:\n    hostname: devbox.example.test\n    label: Dev box\n  oldmac:\n    hostname: oldmac.example.test\n'
    const facts = path.join(WALNUT_HOME, 'local', 'leader-switch', 'machine-facts-sw-1.json')
    await fs.mkdir(path.dirname(facts), { recursive: true })
    await fs.writeFile(facts, JSON.stringify({ done: true, oldMachine: 'old-machine-id', oldHost: 'oldmac', at: '2026-11-29T00:00:00Z' }))
    try {
      // Off: the choice is taken as before, for any host.
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\n${hosts}`)
      expect((await api('PUT', '/api/plugin-runtime/jira/jobs/run-on', { runOn: 'devbox' })).data).toEqual({ pluginId: 'jira', runOn: 'devbox' })
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\nexperimental:\n  plugin_backend_on_host: true\n${hosts}`)
      const refused = await api('PUT', '/api/plugin-runtime/jira/jobs/run-on', { runOn: 'devbox' })
      expect(refused.status).toBe(400)
      expect(refused.data).toEqual({
        code: 'backend_placement_refused',
        error: 'Jira cannot run on Dev box: jira keeps its sign-in (auth.token) in its settings, which stay on this machine and are never sent, so it cannot sign in on another one. Nothing was copied.',
      })
      // A built-in whose writes to the person's accounts go through the leader's count (mail) can be placed too;
      // it is put back at once so the rest of this test starts from the same config.
      const mail = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'oldmac' })
      expect(mail.status).toBe(200)
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: '' })).status).toBe(200)
      expect(await fs.readFile(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).not.toMatch(/mail:\s*\n\s*run_on: oldmac/)
      // The placement says, at once, what a sign-in there does (review round 2, N1). Jira does not run
      // in this test server (nothing set up for it), so nothing runs it until oldmac does: the words
      // follow where it really stands. A leader with no leader switch hands every plugin over strictly (stop here, confirm, then
      // start there), so the words say that (plugin-jobs-routes.ts runsHere; Calendar, which runs here, below).
      const taken = await api('PUT', '/api/plugin-runtime/jira/jobs/run-on', { runOn: 'oldmac' })
      expect(taken).toEqual({ status: 200, data: { pluginId: 'jira', runOn: 'oldmac', backend: 'Saved. Jira stops here first, then starts on oldmac once it answers.', backendMore: expect.stringMatching(/^Its sign-in renews there as usual; if its sign-in changes there \(another account, a new password, or signed out\), the new one is only on oldmac, and Jira then runs only there until you sign it in here again\. Jira stops where it runs now before it starts on oldmac, so it never runs on two machines at once\.$/) } })
      // Its sign-in changed on the old machine (that machine's report said so): moving it back here
      // is refused, and nothing is copied.
      const record = await import('../../src/core/plugins/backend-record.js')
      record.noteBackendWroteSecret('jira', 'oldmac')
      const back = await api('PUT', '/api/plugin-runtime/jira/jobs/run-on', { runOn: '' })
      expect(back).toEqual({ status: 400, data: {
        code: 'backend_placement_refused',
        error: 'Jira cannot move back to this machine yet: its sign-in changed on oldmac while it ran there, and the new one is only on oldmac. Ask Walnut to sign Jira in here again to run it here with this machine\'s own sign-in; carrying the one from oldmac over means copying credentials, which is your own decision. Nothing was copied.',
      } })
      expect(await fs.readFile(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).toContain('run_on: oldmac')
      // The person signs it in here again, through the route an agent calls for them: the hold goes,
      // it is placed here again, and it runs with this machine's own sign-in.
      const signIn = await api('POST', '/api/plugin-runtime/jira/backend/sign-in-here')
      expect(signIn).toEqual({ status: 200, data: { pluginId: 'jira', runOn: '__local__', backend: 'Jira runs here again with this machine\'s own sign-in.', backendMore: 'That sign-in is older than the one on oldmac; if it no longer works, Jira asks you to sign in here. Nothing was copied.' } })
      expect(record.backendRecordOf('jira')?.wroteSecretAt).toBeUndefined()
      // Who lifted the hold is kept with it (review round 3, R3): here the person at this machine.
      expect(record.backendRecordOf('jira')).toMatchObject({ signedInHereBy: 'human', signedInHereAt: expect.any(String) })
      expect(await fs.readFile(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).not.toContain('run_on: oldmac')
      // Nothing held any more: a second call says so.
      expect(await api('POST', '/api/plugin-runtime/jira/backend/sign-in-here')).toEqual({ status: 409, data: { code: 'no_sign_in_hold', error: 'jira is not held for a sign-in on another machine: nothing to do' } })
      expect((await api('PUT', '/api/plugin-runtime/jira/jobs/run-on', { runOn: '' })).data).toEqual({ pluginId: 'jira', runOn: '__local__' })
      // The hold outlives the experiment, and so does the way out.
      record.noteBackendWroteSecret('jira', 'oldmac')
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\n${hosts}`)
      // An automation's call (the CLI marks it), naming no session, is kept as an agent's, never the person's.
      const byAgent = await fetch(`http://localhost:${port}/api/plugin-runtime/jira/backend/sign-in-here`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-walnut-caller-kind': 'automation' } })
      expect(byAgent.status).toBe(200)
      expect(record.backendRecordOf('jira')?.wroteSecretAt).toBeUndefined()
      expect(record.backendRecordOf('jira')?.signedInHereBy).toBe('agent')
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\nexperimental:\n  plugin_backend_on_host: true\n${hosts}`)
      // A plugin the person installed keeps today's meaning: its jobs go to any host.
      expect((await api('PUT', '/api/plugin-runtime/acme-none/jobs/run-on', { runOn: 'devbox' })).data).toEqual({ pluginId: 'acme-none', runOn: 'devbox' })
    } finally {
      await fs.rm(facts, { force: true })
      await fs.rm(path.join(WALNUT_HOME, 'cache', 'plugin-backend-record.json'), { force: true })
      ;(await import('../../src/core/plugins/backend-record.js'))._forgetBackendRecordForTesting()
    }
  });

  // Review of the Automatic commit, A2: with plugin backends on hosts, a plugin that needs what this
  // machine lacks goes to the machine that led before with no pick, and a pick of this machine counts
  // as Automatic too (design 1b). The answer says so. A Mac leader has macOS: nothing moves there.
  it.skipIf(process.platform === 'darwin')('Automatic, and a pick of this machine, place Calendar on the machine that led before, and the answer says so', async () => {
    const hosts = 'hosts:\n  oldmac:\n    hostname: oldmac.example.test\n    label: Old Mac\n'
    const facts = path.join(WALNUT_HOME, 'local', 'leader-switch', 'machine-facts-sw-1.json')
    await fs.mkdir(path.dirname(facts), { recursive: true })
    await fs.writeFile(facts, JSON.stringify({ done: true, oldMachine: 'old-machine-id', oldHost: 'oldmac', at: '2026-11-29T00:00:00Z' }))
    const { recordProbedFacts, HOST_PROFILES_DIR } = await import('../../src/core/hosts/host-profile.js')
    await recordProbedFacts('oldmac', { os: { platform: 'darwin', release: '25.0.0' }, arch: 'arm64', cpus: 8, memBytes: 16e9, home: '/Users/tester' }, 'old-machine-id')
    try {
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\nexperimental:\n  plugin_backend_on_host: true\n${hosts}`)
      const automatic = await api('PUT', '/api/plugin-runtime/calendar/jobs/run-on', { runOn: '' })
      expect(automatic.status).toBe(200)
      // One short line by where it stands: Old Mac does not answer here, and this server, though it keeps
      // Calendar running until Old Mac does (backend-runner.ts), lacks macOS and reads no calendar: it
      // waits for Old Mac. The row reads the same facts (runs-on-view.ts; 2026-11-30 review, blocker 1).
      expect(automatic.data.backend).toBe('Saved. Calendar waits for Old Mac, which is not answering.')
      const row = await api('GET', '/api/plugin-runtime/calendar/runs-on')
      expect(row.data.away?.words).toBe('Old Mac is not answering.')
      expect(row.data.facts).toMatchObject({ picked: 'oldmac', readable: false, there: 'away' })
      const here = await api('PUT', '/api/plugin-runtime/calendar/jobs/run-on', { runOn: '__local__' })
      expect(here.status).toBe(200)
      expect(here.data).toMatchObject({ pluginId: 'calendar', runOn: '__local__' })
      expect(here.data.backend).toBe('Saved as Automatic: this machine lacks what it needs. Calendar waits for Old Mac, which is not answering.')
      expect(here.data.backendMore).toMatch(/ To keep it off Old Mac, turn \S.* off\.$/)
      // Where it stands not read in time: the receipt says only that the pick is saved, never that
      // Calendar works here because its process runs here (2026-11-30 review, blocker 3).
      const { _setReceiptFactsReaderForTest } = await import('../../src/web/routes/plugin-jobs-routes.js')
      _setReceiptFactsReaderForTest(async () => 'late')
      try {
        const late = await api('PUT', '/api/plugin-runtime/calendar/jobs/run-on', { runOn: 'oldmac' })
        expect(late).toMatchObject({ status: 200, data: { pluginId: 'calendar', runOn: 'oldmac', backend: 'Saved. Calendar stops here first, then starts on Old Mac once it answers.' } })
        const lateHere = await api('PUT', '/api/plugin-runtime/calendar/jobs/run-on', { runOn: '__local__' })
        expect(lateHere.data.backend).toBe('Saved as Automatic: this machine lacks what it needs.')
      } finally {
        _setReceiptFactsReaderForTest(null)
      }
    } finally {
      await fs.rm(facts, { force: true })
      await fs.rm(path.join(HOST_PROFILES_DIR, 'oldmac.json'), { force: true })
    }
  });

  // Review round 1, H1 (its rest): a credential saved here for a plugin that runs on another machine
  // does not reach it, and the save's own answer says so.
  it('a credential saved for a plugin held on another machine: the save answers that it does not reach it', async () => {
    const hosts = 'hosts:\n  oldmac:\n    hostname: oldmac.example.test\n    label: Old Mac\n'
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\n${hosts}plugins:\n  jira:\n    base_url: https://tracker.example.test\n    auth:\n      type: pat\n      token: fake-token-a\n`)
    const { setPluginBackendAnswers } = await import('../../src/core/plugins/backend-elsewhere.js')
    const { answerBackendLeader } = await import('../../src/core/plugins/backend-leader-door.js')
    // The experiment was on in the test before: a save tells the runner, which stops and clears the loader's answers. Wait for
    // it to be gone, so the answers set here stay. A leader with no leader switch hands every plugin over strictly, so a
    // placement an earlier test made and took back waits for its machine to confirm the stop (at most a lease long), and the
    // runner stays for that: it is no longer clearing anything then, so the answers set below stay either way.
    await vi.waitFor(async () => {
      expect((await api('PUT', '/api/config', { user: { name: 'Tester' } })).status).toBe(200);
      expect((await answerBackendLeader({ hostKey: 'oldmac', machineId: null }, 'POST', '/plugin-backend/write', async () => ({}))).status).toBe(404);
    }, { timeout: 8_000, interval: 200 }).catch(() => {});
    setPluginBackendAnswers({ elsewhere: (id) => (id === 'jira' ? 'Its backend runs on oldmac.' : null), heldOn: (id) => (id === 'jira' ? 'oldmac' : null) })
    try {
      const saved = await api('PUT', '/api/config', { plugins: { jira: { base_url: 'https://tracker.example.test', auth: { type: 'pat', token: 'fake-token-b' } } } })
      expect(saved).toEqual({ status: 200, data: { ok: true, notices: ['Saved here. Old Mac still uses its own sign-in for Jira.'] } })
      const other = await api('PUT', '/api/config', { plugins: { jira: { base_url: 'https://other.example.test', auth: { type: 'pat', token: 'fake-token-b' } } } })
      expect(other).toEqual({ status: 200, data: { ok: true } })
    } finally {
      setPluginBackendAnswers(null)
    }
  });

  // Review round 4, M1: while the gate a send passes is shut, a NEW pick of another machine is refused with the reason and what to do;
  // a plugin already pinned there is no new pick.
  it('a pick of another machine is refused while the send gate is shut, in words by reason, and the same pick again is not a new choice', async () => {
    const hosts = 'hosts:\n  devbox:\n    hostname: devbox.example.test\n    label: Dev box\n'
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\nexperimental:\n  plugin_backend_on_host: true\n${hosts}`)
    try {
      _setLeaderSendPermitForTest(async () => null)
      // No counter and the doors not closed: a real leader's permit starting or stopping for a moment says it waits, never "a test copy".
      const moment = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })
      expect(moment.data.error).toBe('Mail cannot run on Dev box yet. Waiting for Walnut to reach the machines that confirm it can send, then try again.');
      doors.closeAccountDoors('a copy of the data');
      const none = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })
      expect(none.status).toBe(400)
      expect(none.data).toEqual({ code: 'backend_placement_refused', error: 'Mail cannot run on Dev box yet. This Walnut is a test copy of your data and never changes your real accounts, so it cannot count a send from another machine.' })
      expect(await fs.readFile(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).not.toContain('run_on')
      // The row greys the machine with the short line, and its note says why (no guide link: nothing is left to set up).
      const view = await api('GET', '/api/plugin-runtime/mail/runs-on')
      expect(view.data.options.find((o: { key: string }) => o.key === 'devbox')).toMatchObject({ enabled: false, detail: expect.stringContaining("Walnut can't prevent duplicate sends") })
      expect(view.data.menuNote).toContain('a test copy of your data')
      expect(view.data.menuLink).toBeUndefined()
      // The leader switch is set up, but the permission is not held now: another sentence.
      _setLeaderSendPermitForTest(async () => ({ ...COUNTING, open: () => false }))
      const waiting = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })
      expect(waiting.data.error).toBe('Mail cannot run on Dev box yet. Waiting for Walnut to reach the machines that confirm it can send, then try again.')
      // A trial of a move.
      _setLeaderSendPermitForTest(async () => ({ ...COUNTING, trial: true }))
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })).data.error).toBe('Mail cannot run on Dev box yet. Finish moving Walnut, then try again.')
      // Back to this machine is never refused for it.
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: '' })).status).toBe(200)
      // With the gate open the same pick is taken; then the gate shuts: the plugin stays pinned there, and the same pick again (a retry) is no new choice.
      _setLeaderSendPermitForTest(async () => ({ ...COUNTING, open: () => true }))
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })).status).toBe(200)
      _setLeaderSendPermitForTest(async () => ({ ...COUNTING, open: () => false }))
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })).status).toBe(200)
      const pinned = await api('GET', '/api/plugin-runtime/mail/runs-on')
      expect(pinned.data.options.find((o: { key: string }) => o.key === 'devbox')).toMatchObject({ enabled: true, picked: true })
    } finally {
      doors.closeAccountDoors(null)
      _setLeaderSendPermitForTest(async () => COUNTING)
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\n')
    }
  });

  // Review round 4 (Sol 4): a try again of a machine that is offline says so and changes nothing.
  it('a retry of a pick that fell back, while that machine is offline, is refused with when to try again', async () => {
    const hosts = 'hosts:\n  devbox:\n    hostname: devbox.example.test\n    label: Dev box\n'
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\nexperimental:\n  plugin_backend_on_host: true\n${hosts}plugin_jobs:\n  mail:\n    run_on: devbox\n`)
    const { setPluginBackendAnswers } = await import('../../src/core/plugins/backend-elsewhere.js')
    try {
      // Nothing fell back: the same pick again is taken as before.
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })).status).toBe(200)
      setPluginBackendAnswers({ elsewhere: () => null, heldOn: () => null, fellBack: (id) => (id === 'mail' ? { host: 'devbox', why: 'Dev box did not answer for 2 minutes', kind: 'silent' } : null) })
      const refused = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })
      expect(refused.status).toBe(400)
      expect(refused.data.error).toBe("Dev box is offline. Try again when it's back.")
    } finally {
      setPluginBackendAnswers(null)
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\n')
    }
  });

  // Review (11-30, finding 16): the pick route asks for the code gap before anything is written, proved on the route itself.
  it('a pick of a machine whose replica does not hold the plugin\'s code is refused and writes nothing', async () => {
    const hosts = 'hosts:\n  devbox:\n    hostname: devbox.example.test\n    label: Dev box\n'
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\nexperimental:\n  plugin_backend_on_host: true\n${hosts}`)
    const route = await import('../../src/web/routes/plugin-runs-on-route.js')
    const gone = vi.spyOn(route, 'codeMissingOn').mockResolvedValue(true)
    try {
      const refused = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })
      expect(refused.status).toBe(400)
      expect(refused.data.error).toBe('Mail cannot run on Dev box. Its code is not on Dev box. Nothing was copied, and nothing was stopped.')
      expect(await fs.readFile(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).not.toContain('run_on')
      gone.mockResolvedValue(false)
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })).status).toBe(200)
    } finally {
      gone.mockRestore()
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\n')
    }
  });

  // Review round 2, S2: on a leader with no leader switch a built-in plugin hands over strictly, which needs the machine's Walnut to stop it at its
  // lease: a replica that reports and does not say so (an older build) is refused with that and the row greys it; one that did not report is accepted.
  it('a built-in plugin is not placed on a machine whose Walnut does not stop it at its lease, in words that say to update it', async () => {
    const hosts = 'hosts:\n  devbox:\n    hostname: devbox.example.test\n    label: Dev box\n'
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\nexperimental:\n  plugin_backend_on_host: true\n${hosts}`)
    const hostServer = await import('../../src/core/host-server/index.js')
    const view = (server: Record<string, unknown>) => [{ hostKey: 'devbox', phase: 'running', program: 'replica', server }] as unknown as ReturnType<typeof hostServer.peekHostServerViews>
    const peek = vi.spyOn(hostServer, 'peekHostServerViews')
    try {
      peek.mockReturnValue(view({ pluginBackends: {} }))
      const refused = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })
      expect(refused.status).toBe(400)
      expect(refused.data.error).toBe('Mail cannot run on Dev box. Walnut on Dev box is too old to hand a plugin over without running it on two machines at once: update Walnut there first. Nothing was copied, and nothing was stopped.')
      expect(await fs.readFile(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).not.toContain('run_on')
      // The row greys that machine with the same truth.
      const row = await api('GET', '/api/plugin-runtime/mail/runs-on')
      expect(row.data.options.find((o: { key: string }) => o.key === 'devbox')).toMatchObject({ enabled: false, detail: expect.stringContaining('Update Walnut on Dev box first') });
      // A build that stops leased built-ins and runs placed plugins (it sends an applied list) but does not ask before it starts one
      // again is refused the same way (review round 1, finding 3).
      peek.mockReturnValue(view({ pluginBackends: {}, pluginBackendsApplied: [], pluginBackendsLeasesBuiltins: true }))
      const noAsk = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })
      expect(noAsk.status).toBe(400)
      expect(noAsk.data.error).toBe(refused.data.error)
      // A build that says both is accepted; a machine that did not report is not known to lack it.
      peek.mockReturnValue(view({ pluginBackends: {}, pluginBackendsApplied: [], pluginBackendsLeasesBuiltins: true, pluginBackendsAsksPlacement: true }))
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })).status).toBe(200)
      await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: '' })
      peek.mockReturnValue([])
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' })).status).toBe(200)
    } finally {
      peek.mockRestore()
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\n')
    }
  });

  // Review (11-30, finding 9): a group moves back whole, so a plugin of the group whose sign-in changed on the other machine holds the move.
  it('moving a group back is refused when any plugin of the group wrote its sign-in on that machine', async () => {
    const hosts = 'hosts:\n  oldmac:\n    hostname: oldmac.example.test\n'
    const facts = path.join(WALNUT_HOME, 'local', 'leader-switch', 'machine-facts-sw-1.json')
    await fs.mkdir(path.dirname(facts), { recursive: true })
    await fs.writeFile(facts, JSON.stringify({ done: true, oldMachine: 'old-machine-id', oldHost: 'oldmac', at: '2026-11-29T00:00:00Z' }))
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\nexperimental:\n  plugin_backend_on_host: true\n${hosts}`)
    const record = await import('../../src/core/plugins/backend-record.js')
    try {
      expect((await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'oldmac' })).status).toBe(200)
      record.noteBackendWroteSecret('mail-imap', 'oldmac')
      const back = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: '' })
      expect(back.status).toBe(400)
      expect(back.data.error).toMatch(/^(IMAP Mail|mail-imap) cannot move back to this machine yet: its sign-in changed on oldmac/)
      expect(await fs.readFile(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).toContain('run_on: oldmac')
    } finally {
      await fs.rm(record.backendRecordFile(), { force: true })
      record._forgetBackendRecordForTesting()
      await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\n')
    }
  });

  it('an id that is not a plugin id is refused', async () => {
    const res = await api('GET', '/api/plugin-runtime/..%2Fx/jobs');
    expect(res.status).toBe(400);
  });
});
