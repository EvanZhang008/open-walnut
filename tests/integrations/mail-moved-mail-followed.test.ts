/**
 * A mail Walnut's own filter moved is followed to its new folder, never lost (router-intake.ts
 * `followMoved`, router-source.ts `relocateMailItem`): the router intake, or an open router item,
 * that finds the mail gone under its old id finds the copy in its new folder by its RFC id, and waits
 * while that copy is not cached yet.
 *
 * Why (2026-12-18): a filter moved new mail out of the inbox and deleted its cached row. With no
 * router for the mailbox the intake kept the arrival for a retry; when a router came, the retry found
 * no row and dropped it. The same loss hit an arrival whose router was not deciding (no hold) and an
 * open router item whose moved copy was not cached yet. The router hold (intake-hold.ts) covers only
 * a router that is open and deciding; this covers every mailbox.
 *
 * A real mail database, sort engine, ingest path, mover, router intake and pending queue; the router
 * areas file, the router's confirm and the provider are in-test. All names are invented.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizeRouterAreas, type RouterAreasFile } from '../../src/core/router/areas.js'
import type { RouterSource } from '../../src/core/router/types.js'
import { PluginDatabaseClient } from '../../src/core/plugins/plugin-storage.js'
import { MailBodyStore } from '../../src/integrations/mail/bodies.js'
import { MAIL_MIGRATIONS, MailDatabase } from '../../src/integrations/mail/db.js'
import { mailIntakeQueue } from '../../src/integrations/mail/intake-pending.js'
import { MailFilterMover } from '../../src/integrations/mail/mail-filter-moves.js'
import { MailProviderRegistry } from '../../src/integrations/mail/provider-registry.js'
import { createMailRouterIntake, type MailRouterIntake } from '../../src/integrations/mail/router-intake.js'
import { mailRowDeliveryVersion, relocateMailItem } from '../../src/integrations/mail/router-source.js'
import { MailService } from '../../src/integrations/mail/service.js'
import { MailSortEngine } from '../../src/integrations/mail/sort-engine.js'
import { RULES_FILE_NAME } from '../../src/integrations/mail/sort-rules-file.js'
import { MailStore } from '../../src/integrations/mail/store.js'
import { MOVED_COPY_WAIT_MS } from '../../src/integrations/mail/store-moves.js'
import type { MailEnvelope, MailProviderSpec } from '../../src/integrations/mail/types.js'

const DESK = 'fx:desk'
const CI = 'builds@ci.example.invalid'
const T0 = Date.UTC(2026, 11, 18, 9, 0, 0)
const SECOND = 1_000

interface Rig {
  dir: string
  client: PluginDatabaseClient
  db: MailDatabase
  store: MailStore
  engine: MailSortEngine
  service: MailService
  mover: MailFilterMover
  intake: MailRouterIntake
  clock: { now: number }
  areas: RouterAreasFile
  /** What the router's confirm was handed, in order. */
  confirmed: string[]
}
let rig: Rig

function areasFile(withRouter: boolean): RouterAreasFile {
  return normalizeRouterAreas({
    version: 1,
    areas: [{ id: 'desk', name: 'Desk', host: '__local__', taskIds: withRouter ? ['router-task'] : [], sources: withRouter ? [{ kind: 'mail', account: DESK }] : [] }],
    routers: withRouter ? [{ taskId: 'router-task', areaId: 'desk', paused: false }] : [],
    items: [],
    accountBindings: withRouter ? [{ kind: 'mail', account: DESK, areaId: 'desk', boundAt: T0 - 1 }] : [],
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
    moveMany: async (_account: string, ids: string[]) => ids.map((messageId) => ({ messageId, ok: true })),
  } as MailProviderSpec
}

function envelope(n: number, mailboxId: 'INBOX' | 'Builds' | 'Sent'): MailEnvelope {
  return {
    messageId: `${mailboxId}:1:${n}`, rfcMessageId: `<run${n}@ci.example.invalid>`, mailboxId,
    from: { address: CI, name: 'CI' }, to: [{ address: 'pat@marina.example.invalid' }],
    subject: `Run failed: build ${n}`, sentAt: T0, receivedAt: T0, flags: [],
  }
}

beforeEach(async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mail-moved-followed-'))
  const client = new PluginDatabaseClient(path.join(dir, 'plugin.sqlite'))
  await client.migrate(MAIL_MIGRATIONS)
  await client.run('INSERT INTO accounts (account_id, provider_id, display_name, address) VALUES (?, ?, ?, ?)', [DESK, 'fx', 'Pat', 'pat@marina.example.invalid'])
  await client.run("INSERT INTO mailboxes (account_id, mailbox_id, name, role, unread, total) VALUES (?, 'INBOX', 'Inbox', 'inbox', 0, 0)", [DESK])
  await client.run("INSERT INTO mailboxes (account_id, mailbox_id, name, role) VALUES (?, 'Builds', 'Builds', '')", [DESK])
  await client.run("INSERT INTO mailboxes (account_id, mailbox_id, name, role) VALUES (?, 'Sent', 'Sent', 'sent')", [DESK])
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
  // No router hold here: what is under test is the reader that finds the mail moved.
  const mover = new MailFilterMover({
    store, bodies, providers,
    groupsChanged: () => undefined,
    ruleTarget: async (ruleId) => { await engine.ready(); return engine.filterTarget(ruleId) },
    timeout: () => ({ dispose: () => undefined }),
    now: () => clock.now,
  })
  const service = new MailService({ store, bodies, providers, sort: engine, filters: mover })
  engine.setMoveSink((requests) => { void mover.queue(requests) })
  await engine.start()
  await engine.idle()
  const confirmed: string[] = []
  const intake = createMailRouterIntake({
    store, home: dir,
    readAreas: async () => rig.areas,
    ensureRouter: async () => ({ bound: rig.areas.routers.length > 0, areaId: 'desk', created: false, already: true }) as never,
    routerOpen: async () => true,
    confirmAccount: async (sources: readonly RouterSource[]) => { confirmed.push(...sources.map((one) => one.message)); return sources },
    notifyNoRouter: async () => true,
    pending: mailIntakeQueue(dir, { now: () => clock.now }),
    now: () => clock.now,
  })
  rig = { dir, client, db, store, engine, service, mover, intake, clock, areas: areasFile(false), confirmed }
})

afterEach(async () => {
  rig.engine.setMoveSink(null)
  rig.mover.dispose()
  rig.engine.dispose()
  await rig.db.dispose().catch(() => undefined)
  await fsp.rm(rig.dir, { recursive: true, force: true })
})

/** A new mail in the inbox, as a poll tick lists it; answers the intake's finish (after the prefetch). */
async function arrive(n: number): Promise<() => Promise<unknown>> {
  await rig.service.ingestPage(DESK, [envelope(n, 'INBOX')])
  await rig.engine.idle()
  const [row] = await rig.store.messagesByIds(DESK, [`INBOX:1:${n}`])
  return await rig.intake(DESK, [{ from: CI, subject: row!.subject, messageId: row!.message_id, version: mailRowDeliveryVersion(row!) }])
}

/** The filter's move runs: the inbox row leaves the cache. */
async function filterMoves(): Promise<void> {
  rig.clock.now += 2 * SECOND
  await rig.mover.runNow()
  expect(await rig.store.messagesByIds(DESK, ['INBOX:1:1', 'INBOX:1:2', 'INBOX:1:3'])).toEqual([])
}

/** The next poll of the filter's folder caches the moved copy under its new id. */
async function copyCached(n: number, folder: 'Builds' | 'Sent' = 'Builds'): Promise<void> {
  await rig.service.ingestPage(DESK, [envelope(n, folder)])
  await rig.engine.idle()
}

const pendingIds = async () => (await mailIntakeQueue(rig.dir).read()).entries.map((one) => one.message)

describe('a mail the filter moved is followed to its new folder', () => {
  it('no router yet: the kept arrival enters as its moved copy once a router reads the mailbox', async () => {
    const finish = await arrive(1)
    await finish()
    expect(await pendingIds()).toEqual(['INBOX:1:1'])
    await filterMoves()
    await copyCached(1)
    rig.areas = areasFile(true)
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual(['Builds:1:1'])
    expect(await pendingIds()).toEqual([])
  })

  it('its copy not cached yet: the arrival waits, then enters once the copy is', async () => {
    const finish = await arrive(2)
    await finish()
    await filterMoves()
    rig.areas = areasFile(true)
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual([])
    expect(await pendingIds()).toEqual(['INBOX:1:2'])
    await copyCached(2)
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual(['Builds:1:2'])
    expect(await pendingIds()).toEqual([])
  })

  it('a router with no hold: the filter moves the mail during the body prefetch, and the intake follows it', async () => {
    rig.areas = areasFile(true)
    const finish = await arrive(3)
    await filterMoves()
    await finish()
    expect(rig.confirmed).toEqual([])
    expect(await pendingIds()).toEqual(['INBOX:1:3'])
    await copyCached(3)
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual(['Builds:1:3'])
  })

  it('a cached copy is followed however long ago the move was', async () => {
    await (await arrive(1))()
    await filterMoves()
    await copyCached(1)
    rig.clock.now += 3 * MOVED_COPY_WAIT_MS
    rig.areas = areasFile(true)
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual(['Builds:1:1'])
  })

  it('the person\'s own copy in Sent is never taken for the moved mail: it waits for the filed copy', async () => {
    await (await arrive(2))()
    await copyCached(2, 'Sent')
    await filterMoves()
    rig.areas = areasFile(true)
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual([])
    expect(await pendingIds()).toEqual(['INBOX:1:2'])
    await copyCached(2)
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual(['Builds:1:2'])
  })

  it('an arrival handed back (no RFC id given) is kept with its RFC id, and followed after a move', async () => {
    rig.areas = areasFile(true)
    await rig.service.ingestPage(DESK, [envelope(3, 'INBOX')])
    await rig.engine.idle()
    await rig.intake.handBack(DESK, ['INBOX:1:3'])
    expect((await mailIntakeQueue(rig.dir).read()).entries).toMatchObject([{ message: 'INBOX:1:3', rfc: '<run3@ci.example.invalid>' }])
    await filterMoves()
    await copyCached(3)
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual(['Builds:1:3'])
  })

  it('a move older than the wait with no copy, or a mail nobody moved, is gone as before', async () => {
    const finish = await arrive(1)
    await finish()
    await filterMoves()
    rig.areas = areasFile(true)
    rig.clock.now += MOVED_COPY_WAIT_MS
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual([])
    expect(await pendingIds()).toEqual([])

    // Deleted by the person (no filter moved it): not followed.
    rig.areas = areasFile(false)
    const other = await arrive(2)
    await other()
    await rig.client.run('DELETE FROM messages WHERE account_id = ? AND message_id = ?', [DESK, 'INBOX:1:2'])
    rig.areas = areasFile(true)
    await rig.intake.retry(DESK)
    expect(rig.confirmed).toEqual([])
    expect(await pendingIds()).toEqual([])
  })
})

describe('an open router item whose mail the filter moved', () => {
  it('waits while the moved copy is not cached, follows it once it is, and is gone when nobody moved it', async () => {
    rig.areas = areasFile(true)
    await (await arrive(1))()
    const source: RouterSource = { kind: 'mail', account: DESK, message: 'INBOX:1:1', version: 'v' }
    const scope = JSON.stringify(['mail', DESK, 'rfc', '<run1@ci.example.invalid>'])
    await filterMoves()
    expect(await relocateMailItem(rig.store, scope, source, () => rig.clock.now)).toBeUndefined()
    expect(await relocateMailItem(rig.store, scope, source, () => rig.clock.now + MOVED_COPY_WAIT_MS)).toBeNull()
    await copyCached(1)
    expect((await relocateMailItem(rig.store, scope, source, () => rig.clock.now))?.source.message).toBe('Builds:1:1')
    const never = JSON.stringify(['mail', DESK, 'rfc', '<never@ci.example.invalid>'])
    expect(await relocateMailItem(rig.store, never, { ...source, message: 'INBOX:1:99' }, () => rig.clock.now)).toBeNull()
  })
})

describe('class guard: a cached mail leaves the cache only where its readers can tell why', () => {
  const ROOT = path.resolve(import.meta.dirname, '../..')
  // Each file that deletes cached mail rows, and why a reader of a router arrival may treat the mail as gone there.
  const DELETERS: Record<string, string> = {
    'src/integrations/mail/store.ts': 'the store itself (deleteMessages)',
    'src/integrations/mail/mail-filter-moves.ts': 'a filter move: its ledger says "moved" first, and the readers follow the mail',
    'src/integrations/mail/identity-revision.ts': 'a provider changing its id scheme wipes the cache once, and every mail is listed again under its new id',
    'src/integrations/mail/retention.ts': 'the retention sweep: cached rows past the cache\'s limits',
  }
  it.each(Object.keys(DELETERS))('%s is a known deleter', (file) => {
    expect(fs.readFileSync(path.join(ROOT, file), 'utf8')).toMatch(/deleteMessages\(|DELETE FROM messages\b/)
  })
  it('no other file deletes cached mail rows', () => {
    const found: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p); continue }
        if (/\.ts$/.test(e.name) && /\.deleteMessages\(|DELETE FROM messages\b/.test(fs.readFileSync(p, 'utf8'))) found.push(path.relative(ROOT, p).split(path.sep).join('/'))
      }
    }
    walk(path.join(ROOT, 'src'))
    expect(found.sort()).toEqual(Object.keys(DELETERS).sort())
  })
  it('the filter mover writes "moved" before it drops the cached row, and both readers follow a moved mail', () => {
    const mover = fs.readFileSync(path.join(ROOT, 'src/integrations/mail/mail-filter-moves.ts'), 'utf8')
    expect(mover.indexOf('await this.deps.store.moves.settle(settled)')).toBeGreaterThan(-1)
    expect(mover.indexOf('await this.deps.store.moves.settle(settled)')).toBeLessThan(mover.indexOf('await this.dropCached(accountId, movedIds, pairs)'))
    expect(fs.readFileSync(path.join(ROOT, 'src/integrations/mail/router-intake.ts'), 'utf8')).toMatch(/await followMoved\(/)
    expect(fs.readFileSync(path.join(ROOT, 'src/integrations/mail/router-source.ts'), 'utf8')).toMatch(/store\.moves\.movedFrom\(/)
  })
})
