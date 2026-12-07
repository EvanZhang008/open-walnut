/**
 * Guard for the credential rule (src/core/credential-text.ts): no title, preview, snippet or
 * notification body Walnut derives from a message carries a code or a password. 2026-12-06: a
 * message opened with a one-time code and the thread's stand-in title, its first line, carried it
 * into a handoff receipt.
 *
 *   choke points   every store and send a derived text goes through (task, session, chat,
 *                  thread and side-thread titles; notification cards; phone pushes; letter
 *                  previews; search snippets; model titles) applies the rule in its own body
 *   new members    a source file that cuts a first line into something named a title, preview,
 *                  snippet, excerpt, headline or summary applies the rule, or is listed below
 *                  with why its text is no derived copy of a message
 *   behaviour      a synthetic message through every pure writer leaves no value behind
 *
 * All values are invented.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

const ROOT = path.resolve(__dirname, '../..')
const RULE = /\b(?:writtenTitleWithoutCredentials|withoutCredentialWords|credentialFreeText|credentialFreeTitles?|withoutCredentials|maskCredentials|maskValuesIn|onlyCredentials|fallbackTitle|screenTitle|cleanTitleAnswer)\(/

/** The store or send each derived text passes, and the function there that applies the rule. */
const CHOKE_POINTS: Array<[file: string, fn: string]> = [
  ['src/core/org/threads-model.ts', 'fallbackTitle'],
  ['src/core/org/threads-model.ts', 'credentialFreeTitle'],
  ['src/core/org/threads-model.ts', 'normalizeThreads'],
  ['src/core/org/threads-model.ts', 'credentialFreeTitles'],
  ['src/core/org/threads-model.ts', 'updateThread'],
  ['src/core/org/threads-store.ts', 'mutateThreads'],
  ['src/core/task-manager.ts', 'addTask'],
  ['src/core/task-manager.ts', 'updateTask'],
  ['src/core/session-db.ts', 'putSessionRow'],
  ['src/core/conversations.ts', 'writeIndex'],
  ['src/core/conversations.ts', 'deriveTitle'],
  ['src/core/side-questions.ts', 'addSideThread'],
  ['src/core/side-questions.ts', 'setSideThreadTitle'],
  ['src/core/notifications/store.ts', 'addNotification'],
  ['src/core/notifications/store.ts', 'upsertNotification'],
  ['src/core/push/send.ts', 'apnsPayload'],
  ['src/core/push/send.ts', 'expoMessages'],
  ['src/core/human-inbox/preview.ts', 'derivePreview'],
  ['src/core/human-inbox/preview.ts', 'truncatePreview'],
  ['src/core/human-inbox/preview.ts', 'cleanLegacyPreview'],
  ['src/core/sessions/last-words.ts', 'lastWordsText'],
  ['src/core/search.ts', 'extractSnippet'],
  ['src/core/title-answer.ts', 'screenTitle'],
  ['src/core/title-answer.ts', 'titleRefusal'],
  ['src/core/sessions/thread-title.ts', 'cleanThreadTitle'],
  ['src/core/sessions/thread-title.ts', 'placeholderTitle'],
  ['src/core/sessions/thread-takeaway.ts', 'fallbackTakeaway'],
  ['src/core/session-requests.ts', 'createSessionRequest'],
]

/**
 * Files that cut a first line into a title-like name but whose text is no copy of a chat message
 * the rule protects, and why.
 */
const NOT_A_MESSAGE_COPY: Record<string, string> = {
  'src/lib/tool-header-text.ts': 'a tool call header; tool previews pass logging/redact.ts (core/tool-summary.ts)',
  'src/providers/ssh-last-words.ts': 'an SSH command error excerpt for diagnostics',
  'src/providers/turn-snapshot-core.ts': 'a daemon turn snapshot of tool errors, read by the server only',
  'src/web/server.ts': 'a sync error message on an error card',
  'src/web/routes/stt-v1.ts': 'a speech engine error notice',
  'src/core/memory-telemetry.ts': 'a memory entry heading, written by the user or an agent as a rule',
  'src/core/integration-loader.ts': 'a plugin build error',
  'src/core/session-tracker.ts': 'parses the heading of a session summary file Walnut wrote; the title it stores goes through putSessionRow',
  'src/core/org/card-whole.ts': 'the card face signature of the thread; the card shows the opener itself',
  'src/integrations/mail/bodies.ts': 'an incoming mail snippet: the mail itself, as a mail client lists it',
  'web/src/utils/cron-job-text.ts': 'a routine prompt the user configured, not a chat message',
  'web/src/components/chat/ChatMessage.tsx': 'the collapsed row of the message itself, in its own chat',
  'web/src/components/sessions/SessionMessage.tsx': "a thinking step's first line, in its own turn",
  'web/src/components/sessions/session-outbound.ts': 'a failed tool result line on its own tool card',
  'web/src/components/notes/extensions/callout-node.ts': 'a note editor callout title, the note itself',
  'web/src/components/board/kanban/kanban-card-model.ts': "a session's error message on its board card",
  'web/src/pages/MainPage.tsx': 'a draft saved as a task: its title goes through addTask on the server',
  'web/src/popout/ext-panel-model.ts': 'the page title and address of a quoted web page',
}

const FIRST_LINE = /split\(\s*['"]\\n['"]\s*\)[\s\S]{0,120}?\.find\(|\bfirstLine\b/
const DERIVED_NAME = /(?:function|const|let)\s+\w*(?:[Tt]itle|[Pp]review|[Ss]nippet|[Hh]eadline|[Ee]xcerpt|[Ss]ummar(?:y|ize))\w*\s*[=(<]/

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

/** The body of a top-level function `fn` (declaration or const arrow), up to the next line that is only a closing brace at column 0. */
function bodyOf(text: string, fn: string): string | null {
  const at = text.search(new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${fn}\\s*[(<]|(?:export\\s+)?const\\s+${fn}\\s*=`))
  if (at < 0) return null
  const end = text.slice(at).search(/\n\}\s*\n/)
  return text.slice(at, end < 0 ? undefined : at + end)
}

describe('every derived title and preview goes through the credential rule', () => {
  it.each(CHOKE_POINTS)('%s %s applies the rule', (file, fn) => {
    const body = bodyOf(fs.readFileSync(path.join(ROOT, file), 'utf8'), fn)
    expect(body, `${fn} not found in ${file}`).not.toBeNull()
    expect(RULE.test(body!), `${file} ${fn} must pass its text through src/core/credential-text.ts`).toBe(true)
  })

  const derivers = ['src', 'web/src'].flatMap((d) => sourceFiles(path.join(ROOT, d)))
    .map((file) => ({ rel: path.relative(ROOT, file).split(path.sep).join('/'), text: fs.readFileSync(file, 'utf8') }))
    .filter(({ text }) => FIRST_LINE.test(text) && DERIVED_NAME.test(text))

  it('the scan still finds the known derivations', () => {
    const rels = derivers.map((d) => d.rel)
    for (const known of ['src/core/org/threads-model.ts', 'src/core/conversations.ts', 'web/src/utils/thread-meta.ts']) expect(rels).toContain(known)
  })

  it('a new first-line title or preview applies the rule or says why it needs none', () => {
    const offenders = derivers.filter(({ rel, text }) => !/credential-text/.test(text) && !(rel in NOT_A_MESSAGE_COPY)).map((d) => d.rel)
    expect(offenders, 'pass the derived text through src/core/credential-text.ts, or list the file with why').toEqual([])
  })

  it('the exemption list holds no file that is gone or now applies the rule', () => {
    for (const rel of Object.keys(NOT_A_MESSAGE_COPY)) {
      const full = path.join(ROOT, rel)
      expect(fs.existsSync(full), rel).toBe(true)
      expect(/credential-text/.test(fs.readFileSync(full, 'utf8')), `${rel} applies the rule: drop it from the list`).toBe(false)
    }
  })
})

// The synthetic message: a code on its own first line, a named password, then the real words.
const CODE = '739204'
const PASSWORD = 'Qz7#vR2!mk'
const MESSAGE = `${CODE}\nthe staging password is ${PASSWORD}\nplease sign in to the staging dashboard for me`
const leaks = (out: unknown): string[] => [CODE, PASSWORD].filter((v) => JSON.stringify(out ?? '').includes(v))

describe('a synthetic credential message through every pure writer', () => {
  it('thread titles', async () => {
    const { fallbackTitle, credentialFreeTitle, credentialFreeTitles } = await import('../../src/core/org/threads-model.js')
    expect(fallbackTitle(MESSAGE)).toBe('the staging password is •••')
    expect(fallbackTitle(CODE, 'zh')).not.toContain(CODE)
    // The 2026-12-06 shape: a hardware key's 44-letter one-time password alone on the first line.
    const otp = 'cbdefghijklnrtuv'.repeat(3).slice(0, 44)
    expect(fallbackTitle(`${otp}\nplease sign in to the staging dashboard for me`)).toBe('please sign in to the staging dashboard for me')
    expect(fallbackTitle(otp, 'zh')).not.toContain(otp)
    expect(leaks(credentialFreeTitle(CODE, MESSAGE))).toEqual([])
    const file = credentialFreeTitles({ version: 1, taskId: 't', threads: [{ id: 'th-000000000001', title: CODE, state: 'new', messages: [{ id: 'tm-1', at: '2026-12-06T17:00:00Z', text: MESSAGE, via: 'chat' }], createdAt: '2026-12-06T17:00:00Z', updatedAt: '2026-12-06T17:00:00Z', by: 'human' } as never] })
    expect(leaks(file.threads[0]!.title)).toEqual([])
    // His language for the stand-in, whoever wrote the title first.
    const zh = credentialFreeTitles({ version: 1, taskId: 't', threads: [{ id: 'th-000000000005', title: CODE, titled: true, state: 'new', messages: [{ id: 'tm-5', at: '2026-12-06T17:00:00Z', text: CODE, via: 'chat' }], createdAt: '2026-12-06T17:00:00Z', updatedAt: '2026-12-06T17:00:00Z', by: 'human' } as never] }, 'zh')
    expect(zh.threads[0]!.title).toBe('\u4e00\u6761\u9a8c\u8bc1\u7801\u6216\u5bc6\u7801\uff08\u5df2\u9690\u85cf\uff09')
    // A ticket number a node wrote as the title stays.
    const ticket = credentialFreeTitles({ version: 1, taskId: 't', threads: [{ id: 'th-000000000006', title: 'ABC-1234', titled: true, state: 'new', messages: [{ id: 'tm-6', at: '2026-12-06T17:00:00Z', text: 'look at ABC-1234', via: 'chat' }], createdAt: '2026-12-06T17:00:00Z', updatedAt: '2026-12-06T17:00:00Z', by: 'node' } as never] })
    expect(ticket.threads[0]!.title).toBe('ABC-1234')
  })

  it('a thread file read back masks a title stored before the rule', async () => {
    const { normalizeThreads } = await import('../../src/core/org/threads-model.js')
    const read = normalizeThreads({ version: 1, taskId: 't', threads: [{ id: 'th-000000000002', title: CODE, state: 'new', messages: [{ id: 'tm-2', at: '2026-12-06T17:00:00Z', text: MESSAGE }], createdAt: '2026-12-06T17:00:00Z', updatedAt: '2026-12-06T17:00:00Z', by: 'human' }] }, 't')
    expect(leaks(read.threads[0]!.title)).toEqual([])
    // A merged thread's record, holding nothing but where it went and that title then.
    const merged = normalizeThreads({ version: 1, taskId: 't', threads: [{ id: 'th-000000000003', title: CODE, state: 'new', messages: [], createdAt: '2026-12-06T17:00:00Z', updatedAt: '2026-12-06T17:00:00Z', by: 'human', closed: { how: 'merged', at: '2026-12-06T17:00:00Z', by: 'human' }, mergedInto: { id: 'th-000000000004', title: CODE, at: '2026-12-06T17:00:00Z', by: 'human' } }] }, 't')
    expect(merged.threads).toHaveLength(1)
    expect(merged.threads[0]!.mergedInto).toBeDefined()
    expect(leaks(merged.threads.map((t) => [t.title, t.mergedInto?.title]))).toEqual([])
  })

  it('chat, side thread and model titles', async () => {
    const { deriveTitle } = await import('../../src/core/conversations.js')
    const { placeholderTitle, cleanThreadTitle } = await import('../../src/core/sessions/thread-title.js')
    const { screenTitle, cleanTitleAnswer } = await import('../../src/core/title-answer.js')
    expect(leaks(deriveTitle(MESSAGE))).toEqual([])
    expect(leaks(placeholderTitle(MESSAGE, ''))).toEqual([])
    expect(leaks(cleanThreadTitle(`staging password ${PASSWORD}`))).toEqual([])
    expect(screenTitle(CODE)).toBeNull()
    expect(leaks(cleanTitleAnswer(`Staging password ${PASSWORD}`))).toEqual([])
  })

  it('previews, snippets, status lines, takeaways and pushes', async () => {
    const { derivePreview, truncatePreview, cleanLegacyPreview } = await import('../../src/core/human-inbox/preview.js')
    const { extractSnippet } = await import('../../src/core/search.js')
    const { lastWordsText } = await import('../../src/core/sessions/last-words.js')
    const { fallbackTakeaway } = await import('../../src/core/sessions/thread-takeaway.js')
    const { apnsPayload, expoMessages } = await import('../../src/core/push/send.js')
    expect(leaks(derivePreview({ text: MESSAGE }))).toEqual([])
    expect(leaks(derivePreview({ markdown: MESSAGE }))).toEqual([])
    expect(derivePreview({ html: `<p>${CODE}</p><p>Use it to sign in</p>` })).toBe('Use it to sign in')
    expect(leaks(truncatePreview(`the staging password is ${PASSWORD}`))).toEqual([])
    expect(leaks(cleanLegacyPreview(MESSAGE))).toEqual([])
    expect(leaks(extractSnippet(MESSAGE, 'staging'))).toEqual([])
    expect(leaks(extractSnippet(`${'filler words here '.repeat(8)}\nthe staging password is ${PASSWORD} and more words after it`, 'after'))).toEqual([])
    expect(leaks(lastWordsText({ text: MESSAGE } as never))).toEqual([])
    expect(leaks(fallbackTakeaway(`${MESSAGE} with the usual staging account today.`))).toEqual([])
    expect(leaks(apnsPayload({ title: CODE, body: MESSAGE }))).toEqual([])
    expect(leaks(expoMessages(['ExponentPushToken[abc]'], { title: CODE, body: MESSAGE }))).toEqual([])
  })
})

describe('a synthetic credential message through the stores', () => {
  beforeEach(async () => {
    const { WALNUT_HOME } = await import('../../src/constants.js')
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  })
  afterEach(async () => {
    const { closeDb } = await import('../../src/core/task-db.js')
    const { closeDb: closeSessionDb } = await import('../../src/core/session-db.js')
    closeDb()
    closeSessionDb()
    const { WALNUT_HOME } = await import('../../src/constants.js')
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  })

  it('a task title, set at creation and on update', async () => {
    const { addTask, updateTask } = await import('../../src/core/task-manager.js')
    const { task } = await addTask({ title: CODE })
    expect(leaks(task.title)).toEqual([])
    const { task: updated } = await updateTask(task.id, { title: `staging password ${PASSWORD}` })
    expect(leaks(updated.title)).toEqual([])
    expect(updated.title).toContain('staging password')
  })

  it('a title a person wrote keeps its ticket number', async () => {
    const { addTask } = await import('../../src/core/task-manager.js')
    const { task } = await addTask({ title: 'ABC-1234' })
    expect(task.title).toBe('ABC-1234')
  })

  it('a session title', async () => {
    const tracker = await import('../../src/core/session-tracker.js')
    const rec = await tracker.createSessionRecord('sess-credential-1', 'task-x', '', undefined, { title: CODE })
    expect(leaks(rec.title)).toEqual([])
    const back = await tracker.updateSessionRecord('sess-credential-1', { title: `staging password ${PASSWORD}` })
    expect(leaks(back.title)).toEqual([])
  })

  it('a notification card', async () => {
    const { addNotification } = await import('../../src/core/notifications/store.js')
    const card = await addNotification({ kind: 'hook', severity: 'info', title: CODE, body: MESSAGE, dedupKey: 'credential-guard-1' } as never)
    expect(leaks([card.title, card.body])).toEqual([])
  })
})
