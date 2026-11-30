/**
 * The REAL mail plugin on a host replica that runs it for its leader (the experiment plugin_backend_on_host,
 * own mode: that machine's own sign-in), against a fake provider and a fake leader: the placed backend is the
 * one runner of the plugin, so it is not a replica of anything (`walnut.replica` is false; review round 2, N1).
 * Proven through the plugin's own routes, as the page and the leader's forward reach them:
 *   - it polls and caches new mail on this machine, with no sign-in of the leader's;
 *   - a filter rule moves the mail it matches (the provider is asked to archive it);
 *   - a mail sent from the console goes through the leader's counted send, once: the leader begins its op under
 *     the idempotency key and sees it reported sent, and the provider is asked to send once, however often the
 *     person presses Send again.
 * Fake data only; the leader's permit is a fake one (as tests/replica/mail-placed-sends.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import yaml from 'js-yaml'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.hoisted(() => {
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_PLACEMENT = 'host'
  process.env.WALNUT_HOST_SERVER = '1'
})
vi.mock('../../src/constants.js', () => createMockConstants('mail-placed-e2e'))

const { WALNUT_HOME, CONFIG_FILE, TASKS_FILE } = await import('../../src/constants.js')
const { IntegrationRegistry } = await import('../../src/core/integration-registry.js')
const loader = await import('../../src/core/integration-loader.js')
const { PluginSecretStore, pluginWroteSecret, seedPluginCredentials } = await import('../../src/core/plugins/plugin-storage.js')
const { startHostPluginBackends } = await import('../../src/replica/plugin-backends.js')
const { createPluginBodyParser, createPluginRouteDispatcher } = await import('../../src/web/plugin-route-dispatcher.js')
const doors = await import('../../src/core/leader/switch/doors.js')
const { answerBackendLeader } = await import('../../src/core/plugins/backend-leader-door.js')
const { installBackendLeaderSends } = await import('../../src/core/plugins/backend-leader-sends.js')
const { setPluginBackendAnswers } = await import('../../src/core/plugins/backend-elsewhere.js')
const { installReplicaLeaderSends } = await import('../../src/replica/leader-sends.js')
const { openSendJournal, sendJournalFile } = await import('../../src/replica/send-journal.js')
const { BACKEND_LEADER_PREFIX } = await import('../../src/lib/plugin-backend-names.js')
const { RULES_FILE_NAME } = await import('../../src/integrations/mail/sort-rules-file.js')
type SendPermit = import('../../src/core/plugins/backend-leader-sends.js').SendPermit

const FIXTURE_ID = 'mail-placed-fixture'
const ACCOUNT = 'placed:one'
const SHOP = 'news@shop.example.invalid'

interface Marks { polls: number; archived: string[]; sends: Array<{ key: string; subject: string }> }
const marks = () => (globalThis as unknown as { __mailPlaced: Marks }).__mailPlaced

/** What the leader counted: each op's begin, and how each one ended. */
const began: Array<[string, string]> = []
const states = new Map<string, string>()
const permit: SendPermit = {
  trial: false,
  runtime: {
    async beginSend(kind, opId) {
      const known = states.get(opId)
      if (known) throw doors.doorRefusal(`op ${opId} is ${known} already: never sent again`, known as 'sent')
      began.push([kind, opId])
      states.set(opId, 'sending')
    },
    reportSend(opId, outcome) { states.set(opId, outcome) },
    sendStatus(opId) { return (states.get(opId) ?? 'free') as never },
  },
}

function writeFixtureProvider(): void {
  const dir = path.join(WALNUT_HOME, 'plugins', FIXTURE_ID)
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: FIXTURE_ID, name: 'Placed Fixture', version: '1.0.0', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'dist/server.mjs', dependencies: { mail: '^1.0.0' },
  }))
  fs.writeFileSync(path.join(dir, 'dist', 'server.mjs'), `
const S = () => globalThis.__mailPlaced;
const at = Date.now();
const MAILS = [
  { n: 1, from: '${SHOP}', subject: 'Offer 1' },
  { n: 2, from: 'friend@example.invalid', subject: 'Lunch?' },
];
const envelope = (m) => ({
  messageId: 'INBOX:1:' + m.n, rfcMessageId: '<m' + m.n + '@example.invalid>', mailboxId: 'INBOX',
  from: { address: m.from, name: m.from }, to: [{ address: 'robin@example.invalid' }], subject: m.subject,
  sentAt: at + 1000 * m.n, receivedAt: at + 1000 * m.n, flags: [], attachments: [],
});
const CAPS = { search: false, watch: false, drafts: false, markRead: true, flags: false, threads: false, send: true, sendAsReply: false, bodies: 'text', attachments: 'none', archive: true };
export function activate(walnut) {
  const base = walnut.services.require('mail:base');
  const handle = base.registerProvider({
    id: 'placed', label: 'Placed', capabilities: CAPS,
    setup: { fields: [], submit: async () => { throw new Error('no setup'); } },
    listAccounts: async () => [{ accountId: '${ACCOUNT}', providerId: 'placed', displayName: 'Robin', address: 'robin@example.invalid', state: 'active' }],
    health: async () => ({ state: 'ok', checkedAt: Date.now() }),
    listMailboxes: async () => [
      { mailboxId: 'INBOX', name: 'INBOX', role: 'inbox', unread: 0, total: MAILS.length },
      { mailboxId: 'Sent', name: 'Sent', role: 'sent', unread: 0, total: 0 },
    ],
    poll: async (accountId, req) => {
      if (req.mailbox === 'INBOX') S().polls += 1;
      return { messages: req.mailbox === 'INBOX' ? MAILS.map(envelope) : [], cursor: 'c:' + MAILS.length, more: false };
    },
    getBody: async () => ({ format: 'text', text: 'Hello.', bytes: 6 }),
    archiveMany: async (_account, ids) => { S().archived.push(...ids); return ids.map((messageId) => ({ messageId, ok: true })); },
    send: async (_account, mail, options) => { S().sends.push({ key: options.idempotencyKey, subject: mail.subject }); return { providerMessageId: '<sent@example.invalid>', acceptedAt: Date.now() }; },
  });
  return { dispose: () => handle.dispose() };
}
`)
}

let backends: ReturnType<typeof startHostPluginBackends>
let app: express.Express
let removeRoutes: () => void
let replicaSends: ReturnType<typeof installReplicaLeaderSends>
const registry = new IntegrationRegistry()

beforeAll(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(TASKS_FILE), { recursive: true })
  fs.writeFileSync(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  fs.writeFileSync(CONFIG_FILE, yaml.dump({ version: 1, user: { name: 'test' }, defaults: { priority: 'none' }, plugins: {} }))
  ;(globalThis as unknown as { __mailPlaced: Marks }).__mailPlaced = { polls: 0, archived: [], sends: [] }
  writeFixtureProvider()
  // A rule that keeps the shop's mail out of the inbox (moved on arrival).
  const rules = path.join(WALNUT_HOME, 'plugin-data', 'mail')
  fs.mkdirSync(rules, { recursive: true })
  fs.writeFileSync(path.join(rules, RULES_FILE_NAME), ['version: 1', 'groups:', '  - Shop news', 'rules:', '  - id: r-shop', `    when: { from: "${SHOP}" }`, '    then: Shop news', '    skipInbox: true', ''].join('\n'))
  // The leader: the one that counts a send, as it does for the machine its record names.
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id.startsWith('mail') ? 'host-h' : null) })
  removeRoutes = installBackendLeaderSends({ permit: async () => permit })
  const client = {
    async call(route: string, body: Record<string, unknown>) {
      const a = await answerBackendLeader({ hostKey: 'host-h', machineId: 'machine-h' }, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
      return { status: a.status, json: a.json as Record<string, unknown> }
    },
  }
  replicaSends = installReplicaLeaderSends(client, { retryMs: [0, 0], journal: openSendJournal(`${sendJournalFile()}.e2e`) })
  backends = startHostPluginBackends({
    walnutId: 'wmac01',
    named: () => [],
    ownNamed: () => ['mail', FIXTURE_ID],
    settings: () => ({ mail: { enabled: true, poll_interval_seconds: 5 }, [FIXTURE_ID]: { enabled: true } }),
    load: (r) => loader.loadPluginsFrom(registry, r),
    unload: () => loader.disposeLoadedPlugins(registry),
    records: () => loader.getPluginLifecycleRecords(registry),
    seed: (id, c) => seedPluginCredentials(id, c),
    wroteSecret: (id) => pluginWroteSecret(id),
    findHome: async () => { throw new Error('a plugin that signs in here reads no handed-over home') },
    builtin: loader.isBuiltinPluginId,
    ownHome: () => WALNUT_HOME,
    dataDir: (id) => path.join(WALNUT_HOME, 'plugin-data', id),
    log: () => {},
    tickMs: 3_600_000,
  })
  await backends.look()
  app = express()
  app.use('/api/plugins/:pluginId', createPluginBodyParser(registry, false))
  app.use('/api/plugins', createPluginRouteDispatcher(registry))
}, 120_000)

afterAll(async () => {
  await backends?.stop()
  replicaSends?.uninstall()
  removeRoutes?.()
  setPluginBackendAnswers(null)
  void PluginSecretStore
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

const mail = (routePath: string) => `/api/plugins/mail${routePath}`

describe('the mail plugin as the one runner on a machine that is a replica of its leader', () => {
  it('both plugins load, and the machine reports mail live and signing in on its own', () => {
    expect(backends.report()).toMatchObject({ mail: { state: 'live', own: true }, [FIXTURE_ID]: { state: 'live', own: true } })
  })

  it('it is no replica: it polls, caches new mail, and its health says so', async () => {
    const refreshed = await request(app).post(mail('/refresh')).send({ accountId: ACCOUNT })
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200)
    expect(marks().polls).toBeGreaterThan(0)
    const health = await request(app).get(mail('/health'))
    expect(health.body.replica).toBe(false)
    // The mail that matched no rule is cached here (the shop's was filed away by its rule, below).
    await vi.waitFor(async () => {
      const list = await request(app).get(mail(`/messages?account=${encodeURIComponent(ACCOUNT)}&mailbox=INBOX`))
      expect(list.status).toBe(200)
      expect((list.body.messages as Array<{ subject: string }>).map((m) => m.subject)).toEqual(['Lunch?'])
    }, { timeout: 15_000, interval: 250 })
  })

  it('a filter runs: the mail a rule matches is archived on arrival, once', async () => {
    await vi.waitFor(() => expect(marks().archived).toEqual(['INBOX:1:1']), { timeout: 20_000, interval: 250 })
  })

  it('a mail sent from the console is one counted send on the leader, made once however often Send is pressed', async () => {
    const created = await request(app).post(mail('/drafts')).send({ accountId: ACCOUNT, to: [{ address: 'bob@example.invalid' }], subject: 'Lunch on Thursday', bodyMarkdown: 'Does noon work?' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const draftId = created.body.draft.draftId as string
    const key = `mail:${draftId}:1`
    for (let i = 0; i < 2; i++) await request(app).post(mail(`/drafts/${draftId}/send`)).send({ revision: 1 })
    await vi.waitFor(async () => {
      const draft = await request(app).get(mail(`/drafts/${draftId}`))
      expect(draft.body.draft.state).toBe('sent')
    }, { timeout: 20_000, interval: 250 })
    expect(marks().sends).toEqual([{ key: `${draftId}:1`, subject: 'Lunch on Thursday' }])
    expect(began.filter(([, op]) => op === key)).toEqual([['mail-send', key]])
    expect(states.get(key)).toBe('sent')
  })
})
