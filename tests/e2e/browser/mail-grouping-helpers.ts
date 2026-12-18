/**
 * Helpers for the inbox-sorting specs (`mail-grouping*.spec.ts`), on the `PW_MAIL_GROUPS` fixture.
 *
 * Every API call here goes to `http://localhost:${fixture.port}`: the fixture server this spec
 * started, never the Playwright baseURL (that one is ANOTHER fixture with other mail). The
 * `/__fixture/*` endpoints are the mail server's own records (flags, the mark-read log, header
 * fetches, unsubscribe requests, model calls); the `/api/plugins/mail/*` ones are the product.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { expect, type Locator, type Page } from '@playwright/test'
import { folderRow, MailFixtureServer, PANE, openMail, shellUp, smartRow, type MailFixture } from './mail-review-helpers'
import {
  CHANGE_DESK, CHANGE_DESK_MAILS, EXPECTED_BUILTIN, FERRY, FERRY_ADDRESS, IMPORTANT_BUILTINS, MAILTO_LIST_ID, MARINA,
  MARINA_ADDRESS, OWN_NAME, ROW, UNSUB_TARGET_HOST,
} from './fixtures/mail-fixture-provider/groups-set.mjs'

export {
  CHANGE_DESK, CHANGE_DESK_MAILS, EXPECTED_BUILTIN, FERRY, FERRY_ADDRESS, IMPORTANT_BUILTINS, MAILTO_LIST_ID, MARINA,
  MARINA_ADDRESS, OWN_NAME, ROW, UNSUB_TARGET_HOST,
}

export type GroupsScope = { role: 'inbox' } | { accountId: string; mailboxId: string }
export const ALL_INBOXES: GroupsScope = { role: 'inbox' }
export const MARINA_INBOX: GroupsScope = { accountId: MARINA, mailboxId: 'INBOX' }
export const FERRY_INBOX: GroupsScope = { accountId: FERRY, mailboxId: 'INBOX' }

export type LabelMode = 'ok' | 'down' | 'invalid' | 'partial' | 'slow'

/**
 * Start a grouping fixture. `dense: true` is the 1,500-per-account set; `ruleModel` picks the faked
 * rule model (`down` when unset); `labelModel` the faked labeling model (`ok` when unset, groups-
 * labeler.mjs). Extra env rides along (for example `PW_MAIL_DIGEST_OFF`).
 *
 * It returns once the first sync is over (`waitSynced`), so no spec counts a group the sync is still
 * filling. Every grouping spec starts its fixture here (tests/scripts/mail-grouping-fixture-ratchet.test.ts).
 */
export async function startGroupsFixture(
  options: { dense?: boolean; ruleModel?: 'canned' | 'invalid' | 'down' | 'slow'; labelModel?: LabelMode; env?: Record<string, string> } = {},
): Promise<{ server: MailFixtureServer; fixture: MailFixture }> {
  const server = new MailFixtureServer()
  const fixture = await server.start({
    PW_MAIL_DENSE: '0',
    ...(options.dense ? { PW_MAIL_GROUPS_DENSE: '1' } : { PW_MAIL_GROUPS: '1' }),
    PW_MAIL_RULE_MODEL: options.ruleModel ?? 'down',
    PW_MAIL_LABEL_MODEL: options.labelModel ?? 'ok',
    ...(options.env ?? {}),
  })
  // The caller never gets `server` when this throws, so its afterAll cannot stop it: stop it here.
  await waitSynced(fixture).catch(async (error) => { await server.stop(); throw error })
  return { server, fixture }
}

/**
 * Wait until the product's cache holds every Inbox mail the fixture serves.
 *
 * The first sync fills the cache over several pages after the server says ready, and the labeler's
 * `ai.pending` reaches 0 before it ends: mail older than the labeler's window goes straight into
 * its sender's group and never waits for the model. A group counted meanwhile grows under the spec.
 * 2026-12-18, the dense fixture on a loaded runner: `waitLabeled` returned with 1,712 of 3,047 mails
 * cached, the rest arriving for 12 s after; the Retry test read 124 unread in a group whose line
 * had drawn 119, and the press marked the 119 inside its watermark, as it should.
 */
export async function waitSynced(fixture: MailFixture, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const [want, groups] = await Promise.all([
      fixtureCall<{ total: number }>(fixture, 'inbox-count'),
      api(fixture, `/groups?${scopeQuery(ALL_INBOXES)}`).then((one) => one.body).catch(() => null),
    ])
    if (groups && groups.cachedTotal === want.total) return
    if (Date.now() > deadline) throw new Error(`the cache holds ${groups?.cachedTotal ?? 'no'} of the fixture's ${want.total} Inbox mails after ${timeoutMs} ms`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

const base = (fixture: MailFixture) => `http://localhost:${fixture.port}`

async function json<T>(response: Response): Promise<T> {
  const text = await response.text()
  try { return JSON.parse(text) as T } catch { throw new Error(`not JSON (${response.status}): ${text.slice(0, 200)}`) }
}

export async function api<T = any>(fixture: MailFixture, path: string, init?: { method?: string; body?: unknown }): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base(fixture)}/api/plugins/mail${path}`, {
    method: init?.method ?? (init?.body !== undefined ? 'POST' : 'GET'),
    ...(init?.body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) } : {}),
  })
  return { status: response.status, body: await json<T>(response) }
}

async function fixtureCall<T = any>(fixture: MailFixture, path: string, method = 'GET'): Promise<T> {
  return json<T>(await fetch(`${base(fixture)}/__fixture/${path}`, { method }))
}

export function scopeQuery(scope: GroupsScope): string {
  return 'role' in scope
    ? 'scope=role:inbox'
    : `account=${encodeURIComponent(scope.accountId)}&mailbox=${encodeURIComponent(scope.mailboxId)}`
}

export async function getGroups(fixture: MailFixture, scope: GroupsScope = ALL_INBOXES): Promise<any> {
  const { status, body } = await api(fixture, `/groups?${scopeQuery(scope)}`)
  if (status !== 200) throw new Error(`GET /groups answered ${status}: ${JSON.stringify(body).slice(0, 200)}`)
  return body
}

/** Every cached row of one group in a scope, paged to the end through the product's own list route. */
export async function allGroupMessages(
  fixture: MailFixture, group: string, scope: GroupsScope = ALL_INBOXES, options: { sender?: string; unread?: boolean } = {},
): Promise<any[]> {
  const rows: any[] = []
  let before = ''
  for (let page = 0; page < 200; page += 1) {
    const query = [scopeQuery(scope), `group=${encodeURIComponent(group)}`, 'limit=200',
      ...(options.sender ? [`sender=${encodeURIComponent(options.sender)}`] : []),
      ...(options.unread ? ['unread=1'] : []), ...(before ? [`before=${encodeURIComponent(before)}`] : [])]
    const { status, body } = await api(fixture, `/messages?${query.join('&')}`)
    if (status !== 200) throw new Error(`GET /messages answered ${status}: ${JSON.stringify(body).slice(0, 200)}`)
    rows.push(...(body.messages ?? []))
    if (!body.nextBefore) break
    before = typeof body.nextBefore === 'string' ? body.nextBefore : JSON.stringify(body.nextBefore)
  }
  return rows
}

// The fixture server's own records.

/**
 * New unread mail (newest of all), `people` of them from a person writing to Robin directly;
 * `kind: 'list'` makes the rest a newsletter whose only way out is a mailto:. `subject` and `from`
 * replace every delivered mail's subject and sender.
 */
export function deliver(fixture: MailFixture, count = 1, options: { people?: number; account?: 'marina' | 'ferry'; kind?: 'list'; subject?: string; from?: { name: string; address: string } } = {}): Promise<{ delivered: Array<{ accountId: string; messageId: string; subject: string }> }> {
  const query = new URLSearchParams({ count: String(count), people: String(options.people ?? 0), account: options.account ?? 'marina' })
  if (options.kind) query.set('kind', options.kind)
  if (options.subject) query.set('subject', options.subject)
  if (options.from) { query.set('from', options.from.name); query.set('address', options.from.address) }
  return fixtureCall(fixture, `deliver?${query}`, 'POST')
}

/** The Nth read-flag change from now, and the `count - 1` after it, fail on the mail server. */
export function failMarkRead(fixture: MailFixture, after: number, count: number): Promise<{ failRule: unknown }> {
  return fixtureCall(fixture, `fail-mark-read?after=${after}&count=${count}`, 'POST')
}

export interface MarkReadEntry { accountId: string; messageId: string; read: boolean; via: 'markRead' | 'markReadMany'; ordinal: number; ok: boolean; at: number }
export function markReadLog(fixture: MailFixture): Promise<{ calls: number; log: MarkReadEntry[] }> {
  return fixtureCall(fixture, 'mark-read-log')
}

/** The mail server's own `\Seen` for one message. */
export function flags(fixture: MailFixture, accountId: string, messageId: string): Promise<{ known: boolean; seen: boolean; flags: string[] }> {
  return fixtureCall(fixture, `flags?account=${encodeURIComponent(accountId)}&message=${encodeURIComponent(messageId)}`)
}

export function unsubLog(fixture: MailFixture): Promise<{ calls: number; log: Array<{ kind: 'https' | 'mailto'; url?: string; method?: string; to?: string[] }> }> {
  return fixtureCall(fixture, 'unsub-log')
}

/** How long each unsubscribe target takes to answer, so a spec can act while a batch is running. */
export function setUnsubDelay(fixture: MailFixture, ms: number): Promise<{ ok: boolean; ms: number }> {
  return fixtureCall(fixture, `unsub-delay?ms=${ms}`, 'POST')
}

export function headerFetchLog(fixture: MailFixture): Promise<{ calls: number; log: Array<{ messageId: string; peek: boolean; seenBefore: boolean }> }> {
  return fixtureCall(fixture, 'header-fetch-log')
}

export function modelCalls(fixture: MailFixture): Promise<{ calls: number; log: Array<{ mode: string; user: string }> }> {
  return fixtureCall(fixture, 'model-calls')
}

/** How the faked labeling model answers from now on (the fixture keeps it across calls). */
export function setLabelModel(fixture: MailFixture, mode: LabelMode): Promise<{ mode: LabelMode }> {
  return fixtureCall(fixture, `label-model?mode=${mode}`, 'POST')
}

/** Every call to the faked labeling model since the last `resetLogs`. */
export function labelCalls(fixture: MailFixture): Promise<{ calls: number; log: Array<{ mode: string; user: string }> }> {
  return fixtureCall(fixture, 'label-calls')
}

/**
 * ferry's per-message read latency (default 40 ms). `slowTail` makes every change after the next
 * `after` take `ms`: a Stop test needs a job that cannot finish before its Stop is clicked, and a
 * uniformly slow one still did on a loaded runner (2026-11-01: 7 of 11 CI runs waited out the test
 * for a Stop that had gone with the job). Any later call without `slowTail` clears it.
 */
export function setFerryReadDelay(fixture: MailFixture, ms: number, slowTail?: { after: number; ms: number }): Promise<{ ms: number }> {
  const tail = slowTail ? `&after=${slowTail.after}&then=${slowTail.ms}` : ''
  return fixtureCall(fixture, `read-delay?ms=${ms}${tail}`, 'POST')
}

export function resetLogs(fixture: MailFixture): Promise<{ ok: boolean }> {
  return fixtureCall(fixture, 'reset-logs', 'POST')
}

// The rules file.

/** The rules file's absolute path, as the server resolves it (`GET /rules`). */
export async function rulesPath(fixture: MailFixture): Promise<string> {
  const { status, body } = await api<{ path: string }>(fixture, '/rules')
  if (status !== 200 || !body.path) throw new Error(`GET /rules answered ${status}`)
  return body.path
}

/** The file's text, or `null` when it does not exist. */
export async function readRulesFile(fixture: MailFixture): Promise<string | null> {
  try { return await fs.readFile(await rulesPath(fixture), 'utf8') } catch { return null }
}

/** Write the rules file by hand (the watcher picks it up within about a second, or 5 s at worst). */
export async function writeRulesFile(fixture: MailFixture, text: string): Promise<string> {
  const file = await rulesPath(fixture)
  await fs.writeFile(file, text, 'utf8')
  return file
}

/** sha256 of the file's bytes (empty string when absent), to prove a flow did or did not write it. */
export async function fileHash(fixture: MailFixture): Promise<string> {
  const text = await readRulesFile(fixture)
  return text === null ? '' : crypto.createHash('sha256').update(text).digest('hex')
}

/** Wait until `GET /groups` reports no recompute in flight (after a rules change). */
export async function waitSorted(fixture: MailFixture, scope: GroupsScope = ALL_INBOXES, timeoutMs = 30_000): Promise<any> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const groups = await getGroups(fixture, scope)
    if (!groups.recomputing && !groups.stale) return groups
    if (Date.now() > deadline) throw new Error(`groups still recomputing after ${timeoutMs} ms`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** Wait until the model has labeled every unread mail it will label (`ai.pending` is 0). */
export async function waitLabeled(fixture: MailFixture, scope: GroupsScope = ALL_INBOXES, timeoutMs = 60_000): Promise<any> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const groups = await getGroups(fixture, scope)
    if (!groups.recomputing && !groups.stale && groups.ai.pending === 0) return groups
    if (Date.now() > deadline) throw new Error(`still ${groups.ai.pending} mails to label after ${timeoutMs} ms`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** Poll a bulk job until it is done. */
export async function waitBulkJob(fixture: MailFixture, jobId: string, timeoutMs = 120_000): Promise<any> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { status, body } = await api(fixture, `/bulk/${encodeURIComponent(jobId)}`)
    if (status === 200 && body.state === 'done') return body
    if (Date.now() > deadline) throw new Error(`bulk job ${jobId} not done after ${timeoutMs} ms`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

// The grouped list on screen.

export function groupLine(page: Page, id: string): Locator {
  return page.locator(`[data-testid="mail-group-row"][data-group-id="${id}"]`)
}

export function mailRow(page: Page, accountId: string, messageId: string): Locator {
  return page.locator(`[data-testid="mail-row"][data-account-id="${accountId}"][data-message-id="${messageId}"]`)
}

/** One line of the list status strip (`mail-list-status`), by its words. */
export function statusLine(page: Page, text: RegExp): Locator {
  return page.getByTestId('mail-list-status').locator('.mail-list-status-line').filter({ hasText: text })
}

/** Open Mail, pick one inbox (or All Inboxes), and wait for the grouped list to draw its groups. */
/**
 * Into Mail through the sidebar at any width. Under 1100px the console shows ONE pane, and something
 * is always selected (the console picks an inbox), so the folder list is reached through the list's
 * Mailboxes control, as a person at that width reaches it.
 */
export async function openMailAnyWidth(page: Page, port: number): Promise<void> {
  if ((page.viewportSize()?.width ?? 1280) >= 1100) return openMail(page, port)
  await shellUp(page, port)
  if (await page.locator('.sidebar.collapsed').count()) {
    await page.locator('.sidebar-collapse-btn').click()
    await expect(page.locator('.sidebar.collapsed')).toHaveCount(0)
  }
  await page.getByTestId('sidebar-core-app-mail').click()
  // The folder list can flash before the console's own pick lands; the list (and its back) is where
  // the console settles.
  const back = page.getByTestId('mail-show-mailboxes')
  await expect(back).toBeVisible({ timeout: 90_000 })
  await back.click()
  await expect(page.locator(PANE)).toBeVisible()
}

export async function openGrouped(page: Page, fixture: MailFixture, accountId: string | null = null): Promise<void> {
  await openMailAnyWidth(page, fixture.port)
  if (accountId) await folderRow(page, accountId, 'INBOX').click()
  else await smartRow(page, 'inbox').click()
  await expect(page.getByTestId('mail-grouped')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('mail-group-row').first()).toBeVisible({ timeout: 60_000 })
}

/** Open one group line (a click on its name) and wait for its first rows. */
export async function openGroupLine(page: Page, id: string): Promise<Locator> {
  const line = groupLine(page, id)
  if ((await line.getAttribute('aria-expanded')) !== 'true') await line.getByTestId('mail-group-name').click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  const group = page.locator(`[data-testid="mail-group"][data-group-id="${id}"]`)
  await expect(group.locator('[data-testid="mail-row"]').first()).toBeVisible({ timeout: 20_000 })
  return group
}

/**
 * Press a tool of a group line (check, more), the way a pointer does: onto the line, then the tool.
 * The tools are drawn only while the pointer is over their line (`display: none` otherwise), and a
 * list that redraws under a still pointer (a group's numbers settling, a line sliding in) leaves the
 * pointer over another line, where a click waits out the test for a tool that is not drawn
 * (2026-11-02: mail-grouping-bulk's Retry test, 240 s, on CI). So the hover and the press are one
 * step, tried again until the press lands.
 *
 * "Lands" is what the page saw, never the click call's own answer: on a loaded runner the click is
 * delivered and the call still runs past its 2 s, and pressing again was a second Mark (a second
 * job once the first had ended) or a second More that closed the menu again (2026-11-04: the Retry
 * test read no rerun at all on CI). A capture listener records a click delivered to this line's tool.
 */
export async function pressGroupTool(line: Locator, testId: 'mail-group-mark' | 'mail-group-more'): Promise<void> {
  const tool = line.getByTestId(testId)
  const page = line.page()
  const groupId = await line.getAttribute('data-group-id')
  const key = `__groupPress_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
  await page.evaluate(({ key, selector }) => {
    const flags = window as unknown as Record<string, boolean>
    flags[key] = false
    const onClick = (event: Event): void => {
      if (!(event.target instanceof Element) || !event.target.closest(selector)) return
      flags[key] = true
      document.removeEventListener('click', onClick, true)
    }
    document.addEventListener('click', onClick, true)
  }, { key, selector: `[data-testid="mail-group-row"][data-group-id="${groupId}"] [data-testid="${testId}"]` })
  const landed = (): Promise<boolean> => page.evaluate((k) => (window as unknown as Record<string, boolean>)[k] === true, key)
  await expect(async () => {
    if (await landed()) return
    await line.hover()
    await tool.click({ timeout: 2_000 })
  }).toPass({ timeout: 60_000 })
}

/** The group's more (...) menu (the tools show on hover; the pointer goes there first, as a person's would). */
export async function openGroupMenu(page: Page, id: string): Promise<Locator> {
  await pressGroupTool(groupLine(page, id), 'mail-group-more')
  const menu = page.getByTestId('mail-group-menu')
  await expect(menu).toBeVisible()
  return menu
}

/** The group a message sits in, as the product's own list route says (`important` or a group id). */
export async function groupOfMessage(fixture: MailFixture, accountId: string, messageId: string): Promise<string | null> {
  const groups = await getGroups(fixture, ALL_INBOXES)
  for (const id of ['important', ...groups.groups.map((one: { id: string }) => one.id)]) {
    const rows = await allGroupMessages(fixture, id)
    if (rows.some((one) => one.accountId === accountId && one.messageId === messageId)) return id
  }
  return null
}

/** Parses the saved rules file's rules (js-yaml is a repo dependency). */
export async function fileRules(fixture: MailFixture): Promise<any[]> {
  const text = await readRulesFile(fixture)
  if (text === null) return []
  const yaml = await import('js-yaml')
  const doc = yaml.load(text) as { rules?: any[] } | null
  return doc?.rules ?? []
}
