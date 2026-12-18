/**
 * A filter waits for the router (src/integrations/mail/intake-hold.ts): Walnut's own "keep out of
 * the inbox" filter does not move a new mail out of a folder its router watches until the router
 * intake entered it, at most INTAKE_HOLD_MAX_MS; the router then follows the mail to its new folder.
 *
 * Why (2026-12-16/17): a filter filed every GitHub "Run failed" mail into a folder 1.5 s after it was
 * listed, while the intake waited for the body prefetch; the intake then found no inbox row and
 * dropped the arrival. 13 of 15 such mails in a day never reached the router.
 *
 * A real mail database, sort engine, ingest path, mover and router intake; the router areas file,
 * the router's confirm and the provider are in-test. All names are invented.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizeRouterAreas, type RouterAreasFile } from '../../src/core/router/areas.js'
import { routerKey } from '../../src/core/router/store.js'
import type { RouterSource } from '../../src/core/router/types.js'
import { PluginDatabaseClient } from '../../src/core/plugins/plugin-storage.js'
import { MailBodyStore } from '../../src/integrations/mail/bodies.js'
import { MAIL_MIGRATIONS, MailDatabase } from '../../src/integrations/mail/db.js'
import { createIntakeHold, INTAKE_HOLD_MAX_MS, INTAKE_HOLD_RECHECK_MS, NEW_MAIL_MS, ROUTER_DECIDING_MS } from '../../src/integrations/mail/intake-hold.js'
import { MailFilterMover } from '../../src/integrations/mail/mail-filter-moves.js'
import { MailProviderRegistry } from '../../src/integrations/mail/provider-registry.js'
import { createMailRouterIntake } from '../../src/integrations/mail/router-intake.js'
import { mailRowDeliveryVersion } from '../../src/integrations/mail/router-source.js'
import { MailService } from '../../src/integrations/mail/service.js'
import { MailSortEngine } from '../../src/integrations/mail/sort-engine.js'
import { RULES_FILE_NAME } from '../../src/integrations/mail/sort-rules-file.js'
import { MailStore } from '../../src/integrations/mail/store.js'
import type { MailEnvelope, MailProviderSpec } from '../../src/integrations/mail/types.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DESK = 'fx:desk'
const CI = 'builds@ci.example.invalid'
const T0 = Date.UTC(2026, 11, 16, 22, 0, 0)
const SECOND = 1_000

interface Rig {
  dir: string
  client: PluginDatabaseClient
  db: MailDatabase
  store: MailStore
  engine: MailSortEngine
  service: MailService
  mover: MailFilterMover
  clock: { now: number }
  moved: string[][]
  areas: RouterAreasFile
  /** Messages the router has a route for (its ledger). */
  routed: Set<string>
  routerOpen: boolean
  /** When the router last decided anything (undefined: never). */
  decidedAt: number | undefined
}
let rig: Rig

function areasFile(opts: { bound?: boolean; router?: boolean; folders?: string[] } = {}): RouterAreasFile {
  return normalizeRouterAreas({
    version: 1,
    areas: [{ id: 'desk', name: 'Desk', host: '__local__', taskIds: ['router-task'], sources: [{ kind: 'mail', account: DESK }], ...(opts.folders ? { folders: opts.folders } : {}) }],
    routers: opts.router === false ? [] : [{ taskId: 'router-task', areaId: 'desk', paused: false }],
    items: [],
    accountBindings: opts.bound === false ? [] : [{ kind: 'mail', account: DESK, areaId: 'desk', boundAt: T0 - 1 }],
    openItems: [],
  })
}

function provider(): MailProviderSpec {
  return {
    id: 'fx', label: 'fx',
    capabilities: {
      search: false, watch: false, drafts: false, markRead: true, flags: false, threads: false,
      send: false, sendAsReply: false, bodies: 'text', attachments: 'none', move: true,
    },
    setup: { fields: [], submit: async () => { throw new Error('no setup') } },
    listAccounts: async () => [],
    health: async () => ({ state: 'ok', checkedAt: Date.now() }),
    listMailboxes: async () => [],
    poll: async () => ({ messages: [], cursor: 'c0', more: false }),
    getBody: async () => ({ format: 'text', text: '', bytes: 0 }),
    send: async () => { throw new Error('cannot send') },
    moveMany: async (_account: string, ids: string[]) => { rig.moved.push(ids); return ids.map((messageId) => ({ messageId, ok: true })) },
  } as MailProviderSpec
}

function mail(n: number, at: number): MailEnvelope {
  return {
    messageId: `INBOX:1:${n}`, rfcMessageId: `<run${n}@ci.example.invalid>`, mailboxId: 'INBOX',
    from: { address: CI, name: 'CI' }, to: [{ address: 'pat@marina.example.invalid' }],
    subject: `Run failed: build ${n}`, sentAt: at, receivedAt: at, flags: [],
  }
}

async function inboxIds(): Promise<string[]> {
  return (await rig.client.all<{ message_id: string }>("SELECT message_id FROM messages WHERE account_id = ? AND mailbox_id = 'INBOX'", [DESK])).map((row) => row.message_id)
}

const ledger = (id: string) => rig.client.get<{ status: string; attempts: number; at: number }>(
  'SELECT status, attempts, at FROM mail_filter_moves WHERE account_id = ? AND message_id = ?', [DESK, id])

/** Lists the source as the router intake's confirm does (account-intake.ts confirmAccountArrivals). */
function list(source: RouterSource): void {
  rig.areas = { ...rig.areas, openItems: [...(rig.areas.openItems ?? []), { source: { ...source }, areaId: 'desk' }] }
}

beforeEach(async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mail-filter-waits-'))
  const client = new PluginDatabaseClient(path.join(dir, 'plugin.sqlite'))
  await client.migrate(MAIL_MIGRATIONS)
  await client.run('INSERT INTO accounts (account_id, provider_id, display_name, address) VALUES (?, ?, ?, ?)', [DESK, 'fx', 'Pat', 'pat@marina.example.invalid'])
  await client.run("INSERT INTO mailboxes (account_id, mailbox_id, name, role, unread, total) VALUES (?, 'INBOX', 'Inbox', 'inbox', 0, 0)", [DESK])
  await client.run("INSERT INTO mailboxes (account_id, mailbox_id, name, role) VALUES (?, 'Builds', 'Builds', '')", [DESK])
  const db = new MailDatabase({ storage: { database: client } } as unknown as ConstructorParameters<typeof MailDatabase>[0])
  const store = new MailStore(db)
  const bodies = new MailBodyStore(dir)
  const clock = { now: T0 }
  const providers = new MailProviderRegistry(() => undefined)
  providers.register(provider(), 'test')
  await fsp.writeFile(path.join(dir, RULES_FILE_NAME), [
    'version: 1', 'groups:', '  - Builds', 'rules:', '  - id: r-builds',
    `    when: { from: "${CI}" }`, '    then: Builds', '    moveTo: Builds', '',
  ].join('\n'))
  const engine = new MailSortEngine({ store, dataDir: dir, watch: false, canMarkRead: () => true, now: () => clock.now })
  const mover = new MailFilterMover({
    store, bodies, providers,
    groupsChanged: () => undefined,
    ruleTarget: async (ruleId) => { await engine.ready(); return engine.filterTarget(ruleId) },
    heldForIntake: createIntakeHold({
      store, home: dir, readAreas: async () => rig.areas, now: () => clock.now,
      routerOpen: async () => rig.routerOpen,
      routerDecidedAt: async () => rig.decidedAt,
      routesFor: async (_area, sources) => new Map(sources.filter((one) => rig.routed.has(one.message)).map((one) => [routerKey(one), {}])),
    }),
    timeout: () => ({ dispose: () => undefined }),
    now: () => clock.now,
  })
  const service = new MailService({ store, bodies, providers, sort: engine, filters: mover })
  engine.setMoveSink((requests) => { void mover.queue(requests) })
  await engine.start()
  await engine.idle()
  rig = { dir, client, db, store, engine, service, mover, clock, moved: [], areas: areasFile(), routed: new Set(), routerOpen: true, decidedAt: T0 - 60 * SECOND }
})

afterEach(async () => {
  rig.engine.setMoveSink(null)
  rig.mover.dispose()
  rig.engine.dispose()
  await rig.db.dispose().catch(() => undefined)
  await fsp.rm(rig.dir, { recursive: true, force: true })
})

async function arrive(n: number): Promise<void> {
  await rig.service.ingestPage(DESK, [mail(n, rig.clock.now + 60 * SECOND)])
  await rig.engine.idle()
}

describe('a filter waits for the router to take a new mail', () => {
  it('holds the move until the router decided the mail, listed is not enough, then files it', async () => {
    await arrive(1)
    await rig.mover.runNow()
    expect(rig.moved).toEqual([])
    expect(await inboxIds()).toEqual(['INBOX:1:1'])
    expect(await ledger('INBOX:1:1')).toMatchObject({ status: 'queued', attempts: 0, at: T0 + INTAKE_HOLD_RECHECK_MS })

    // Listed but not decided yet: the router's wake would look for a copy the move just took away.
    list({ kind: 'mail', account: DESK, message: 'INBOX:1:1', version: 'v' })
    rig.clock.now += INTAKE_HOLD_RECHECK_MS
    await rig.mover.runNow()
    expect(rig.moved).toEqual([])

    rig.routed.add('INBOX:1:1')
    rig.clock.now += INTAKE_HOLD_RECHECK_MS
    await rig.mover.runNow()
    expect(rig.moved).toEqual([['INBOX:1:1']])
    expect(await inboxIds()).toEqual([])
  })

  it('moves a mail the router never took once the hold ran its limit, its tries untouched', async () => {
    await arrive(2)
    for (let waited = 0; waited < INTAKE_HOLD_MAX_MS; waited += INTAKE_HOLD_RECHECK_MS) {
      await rig.mover.runNow()
      expect(rig.moved).toEqual([])
      rig.clock.now += INTAKE_HOLD_RECHECK_MS
    }
    await rig.mover.runNow()
    expect(rig.moved).toEqual([['INBOX:1:2']])
  })

  it.each([
    ['no router reads the mailbox', () => areasFile({ router: false })],
    ['the mailbox is bound to no area', () => areasFile({ bound: false })],
    ['its router watches another folder only', () => areasFile({ folders: ['Receipts'] })],
    ['its router task is closed', () => { rig.routerOpen = false; return areasFile() }],
    ['its router never decided anything (a new one, or one whose session never runs)', () => { rig.decidedAt = undefined; return areasFile() }],
    ['its router decided nothing for a day', () => { rig.decidedAt = T0 - ROUTER_DECIDING_MS; return areasFile() }],
  ])('moves at once when %s', async (_why, file) => {
    rig.areas = file()
    await arrive(3)
    await rig.mover.runNow()
    expect(rig.moved).toEqual([['INBOX:1:3']])
  })

  it('a move the person asked for (a card\'s "move now") never waits for the router', async () => {
    await rig.service.ingestPage(DESK, [mail(6, rig.clock.now + 60 * SECOND)])
    // The sort engine's own move of the arrival is not queued here: only the person's.
    await rig.engine.idle()
    await rig.mover.queue([{ accountId: DESK, messageId: 'INBOX:1:6', mailboxId: 'INBOX', ruleId: 'r-builds' }], { byPerson: true })
    await rig.mover.runNow()
    expect(rig.moved).toEqual([['INBOX:1:6']])
  })

  it('a person\'s "move now" of a mail already waiting for the router moves it now, not at the recheck', async () => {
    await arrive(7)
    await rig.mover.runNow()
    expect(rig.moved).toEqual([])
    expect(await rig.mover.queue([{ accountId: DESK, messageId: 'INBOX:1:7', mailboxId: 'INBOX', ruleId: 'r-builds' }], { byPerson: true })).toBe(1)
    await rig.mover.runNow()
    expect(rig.moved).toEqual([['INBOX:1:7']])
  })

  it('a hold that cannot be read moves as before', async () => {
    rig.areas = undefined as unknown as RouterAreasFile
    await arrive(4)
    await rig.mover.runNow()
    expect(rig.moved).toEqual([['INBOX:1:4']])
  })

  it('the router intake enters a mail the filter would have moved during the body prefetch', async () => {
    const confirmed: RouterSource[][] = []
    const intake = createMailRouterIntake({
      store: rig.store, home: rig.dir,
      readAreas: async () => rig.areas,
      ensureRouter: async () => ({ bound: true, areaId: 'desk', created: false, already: true }),
      routerOpen: async () => true,
      confirmAccount: async (sources) => { confirmed.push([...sources]); for (const one of sources) list(one); return sources },
      notifyNoRouter: async () => true,
      now: () => rig.clock.now,
    })
    await arrive(5)
    const [row] = await rig.store.messagesByIds(DESK, ['INBOX:1:5'])
    const finish = await intake(DESK, [{ from: CI, subject: row!.subject, messageId: 'INBOX:1:5', version: mailRowDeliveryVersion(row!) }])
    // The filter's debounced run comes while the poll still prefetches bodies.
    rig.clock.now += 2 * SECOND
    await rig.mover.runNow()
    expect(rig.moved).toEqual([])
    await finish()
    expect(confirmed.flat().map((one) => one.message)).toEqual(['INBOX:1:5'])
    rig.routed.add('INBOX:1:5')
    rig.clock.now += INTAKE_HOLD_RECHECK_MS
    await rig.mover.runNow()
    expect(rig.moved).toEqual([['INBOX:1:5']])
  })
})

describe('the hold on its own', () => {
  it('lets old mail go, and holds only new mail in a watched folder of an open router', async () => {
    const at = T0
    const rows = [
      { message_id: 'INBOX:1:7', mailbox_id: 'INBOX', received_at: at - 60_000, sent_at: at - 60_000 },
      { message_id: 'INBOX:1:8', mailbox_id: 'INBOX', received_at: at - NEW_MAIL_MS - 1, sent_at: at - NEW_MAIL_MS - 1 },
      { message_id: 'Builds:1:9', mailbox_id: 'Builds', received_at: at - 60_000, sent_at: at - 60_000 },
    ]
    const hold = createIntakeHold({
      home: '/nowhere', now: () => at, routerOpen: async () => true, readAreas: async () => areasFile(), routerDecidedAt: async () => at - 60_000,
      routesFor: async () => new Map(),
      store: {
        listMailboxes: async () => [{ mailbox_id: 'INBOX', name: 'Inbox', role: 'inbox' }, { mailbox_id: 'Builds', name: 'Builds', role: '' }] as never,
        messagesByIds: async (_account, ids) => rows.filter((one) => ids.includes(one.message_id)) as never,
      },
    })
    expect([...await hold(DESK, rows)]).toEqual(['INBOX:1:7'])
  })
})

describe('class guard: every move of mail out of a folder asks the hold', () => {
  it('only the filter mover calls a provider\'s moveMany or archiveMany, and its rule batches go through the hold', () => {
    const callers: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p); continue }
        if (!/\.ts$/.test(e.name)) continue
        if (/\.(moveMany|archiveMany)!?\(/.test(fs.readFileSync(p, 'utf8'))) callers.push(path.relative(ROOT, p).split(path.sep).join('/'))
      }
    }
    walk(path.join(ROOT, 'src'))
    expect(callers).toEqual(['src/integrations/mail/mail-filter-moves.ts'])
    const mover = fs.readFileSync(path.join(ROOT, 'src/integrations/mail/mail-filter-moves.ts'), 'utf8')
    const batch = /private async batch\(due: MoveRow\[\]\): Promise<void> \{([\s\S]*?)\n {2}\}/.exec(mover)?.[1] ?? ''
    expect(batch).toMatch(/await this\.afterIntake\(/)
    const index = fs.readFileSync(path.join(ROOT, 'src/integrations/mail/index.ts'), 'utf8')
    expect(index).toMatch(/heldForIntake: createIntakeHold\(/)
    // Every file queueing filter moves is known: the arrivals' two (they ask the hold) and the
    // person's routes (each call says byPerson). A new caller must be put on one side here.
    const queuers: string[] = []
    const scan = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { scan(p); continue }
        if (/\.ts$/.test(e.name) && /filters\.queue\(/.test(fs.readFileSync(p, 'utf8'))) queuers.push(path.relative(ROOT, p).split(path.sep).join('/'))
      }
    }
    scan(path.join(ROOT, 'src'))
    const ARRIVALS = ['src/integrations/mail/index.ts', 'src/integrations/mail/service.ts']
    const PERSON = ['src/integrations/mail/routes-sort-write.ts']
    expect(queuers.sort()).toEqual([...ARRIVALS, ...PERSON].sort())
    for (const file of ARRIVALS) expect(fs.readFileSync(path.join(ROOT, file), 'utf8')).not.toMatch(/byPerson/)
    for (const file of PERSON) {
      const calls = [...fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/filters\.queue\(([\s\S]*?)\)\n/g)].map((m) => m[1]!)
      expect(calls.length).toBeGreaterThan(0)
      for (const call of calls) expect(call).toMatch(/\{ byPerson: true \}/)
    }
  })
})
