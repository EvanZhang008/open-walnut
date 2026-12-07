/**
 * Masked text keeps its original, and a change of the rule redoes every store's masked text from it
 * (src/core/credential-originals.ts, src/core/credential-stores.ts).
 *
 * The guard: each store's text is written under an older rule (a stand-in that masks a plain word, as the
 * 2026-12-07 rule masked "Walnut's"), then the rule changes and the start's regeneration runs; every store's own
 * reader then shows the current rule's answer. A store that masks at write and is in neither list fails the kind
 * check below. All values are invented.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-credential-originals'))

const ROOT = path.resolve(__dirname, '../..')
const PASSWORD = ['Qz7', '#vR2', '!mk'].join('')

/** The older rule: masks the word FALSEHIT (a word the current rule leaves) and what the current rule masks. */
async function olderRule() {
  const { applyCurrentRule, _setMaskRuleForTesting } = await import('../../src/core/credential-originals.js')
  _setMaskRuleForTesting((how, t, s) => applyCurrentRule(how, t, s).split('FALSEHIT').join('•••'))
}

async function currentRule() {
  const { _setMaskRuleForTesting } = await import('../../src/core/credential-originals.js')
  _setMaskRuleForTesting(null)
}

async function regenerate() {
  const { regenerateMaskedText } = await import('../../src/core/credential-originals.js')
  const { maskedStores } = await import('../../src/core/credential-stores.js')
  return regenerateMaskedText(await maskedStores(), { force: true })
}

beforeEach(async () => {
  const { WALNUT_HOME } = await import('../../src/constants.js')
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

afterEach(async () => {
  await currentRule()
  const { closeOriginals } = await import('../../src/core/credential-originals.js')
  const { closeDb } = await import('../../src/core/task-db.js')
  const { closeDb: closeSessionDb } = await import('../../src/core/session-db.js')
  closeOriginals()
  closeDb()
  closeSessionDb()
  const { WALNUT_HOME } = await import('../../src/constants.js')
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('keepMasked', () => {
  it('stores the masked text and keeps the original; a plain text keeps nothing', async () => {
    const { keepMasked, regenerateMaskedText } = await import('../../src/core/credential-originals.js')
    const ref = { kind: 'test', key: 'k1', field: 'note' }
    expect(keepMasked(ref, `password: ${PASSWORD}`, 'mask')).toBe('password: •••')
    expect(keepMasked({ ...ref, key: 'k2' }, 'Fix the build', 'mask')).toBe('Fix the build')
    // A store that shows the masked text: regenerated under a rule that masks nothing, it gets the original back.
    const live = new Map([['k1', 'password: •••'], ['k2', 'Fix the build']])
    const store = {
      kind: 'test', fields: { note: 'mask' },
      async *scan() { for (const [key, v] of live) yield { key, field: 'note', live: v } },
      async write(key: string, _f: string, expected: string, next: string) { if (live.get(key) !== expected) return false; live.set(key, next); return true },
    }
    const report = await regenerateMaskedText([store], { force: true, apply: (_h, t) => t })
    expect(report.changed).toBe(1)
    expect(live.get('k1')).toBe(`password: ${PASSWORD}`)
    expect(live.get('k2')).toBe('Fix the build')
  })

  it('a rewrite that copies masked lines gets their originals back', async () => {
    const { keepMasked, regenerateMaskedText } = await import('../../src/core/credential-originals.js')
    const ref = { kind: 'test', key: 'n1', field: 'note' }
    const first = keepMasked(ref, `Plan\npassword: ${PASSWORD}`, 'mask')
    // An agent read the masked note and wrote it back with a line added.
    const second = keepMasked(ref, `${first}\nNext: ship it`, 'mask')
    expect(second).toBe('Plan\npassword: •••\nNext: ship it')
    const live = new Map([['n1', second]])
    const store = {
      kind: 'test', fields: { note: 'mask' },
      async *scan() { for (const [key, v] of live) yield { key, field: 'note', live: v } },
      async write(key: string, _f: string, expected: string, next: string) { if (live.get(key) !== expected) return false; live.set(key, next); return true },
    }
    await regenerateMaskedText([store], { force: true, apply: (_h, t) => t })
    expect(live.get('n1')).toBe(`Plan\npassword: ${PASSWORD}\nNext: ship it`)
  })

  it('lines masked upstream (the self-report) are found again at the store', async () => {
    const { keepMasked, maskRemembering, regenerateMaskedText } = await import('../../src/core/credential-originals.js')
    const report = maskRemembering(`Summary\nlogin with password: ${PASSWORD}`)
    const stored = keepMasked({ kind: 'test', key: 's1', field: 'note' }, report, 'mask')
    const live = new Map([['s1', stored]])
    const store = {
      kind: 'test', fields: { note: 'mask' },
      async *scan() { for (const [key, v] of live) yield { key, field: 'note', live: v } },
      async write(key: string, _f: string, expected: string, next: string) { if (live.get(key) !== expected) return false; live.set(key, next); return true },
    }
    await regenerateMaskedText([store], { force: true, apply: (_h, t) => t })
    expect(live.get('s1')).toBe(`Summary\nlogin with password: ${PASSWORD}`)
  })

  it('a field edited since keeps the edit; the last run can be backed out', async () => {
    const { keepMasked, regenerateMaskedText, revertLastRegeneration } = await import('../../src/core/credential-originals.js')
    keepMasked({ kind: 'test', key: 'e1', field: 'note' }, `password: ${PASSWORD}`, 'mask')
    const live = new Map([['e1', 'an edit by hand'], ['e2', 'FALSEHIT words']])
    const store = {
      kind: 'test', fields: { note: 'mask' },
      async *scan() { for (const [key, v] of live) yield { key, field: 'note', live: v } },
      async write(key: string, _f: string, expected: string, next: string) { if (live.get(key) !== expected) return false; live.set(key, next); return true },
    }
    const run = await regenerateMaskedText([store], { force: true, apply: (_h, t) => t.split('FALSEHIT').join('•••') })
    expect(run.changed).toBe(1)
    expect(live.get('e1')).toBe('an edit by hand')
    expect(live.get('e2')).toBe('••• words')
    const back = await revertLastRegeneration([store])
    expect(back.reverted).toBe(1)
    expect(live.get('e2')).toBe('FALSEHIT words')
  })

  it('runs once per rule: the same fingerprint redoes nothing', async () => {
    const { regenerateMaskedText } = await import('../../src/core/credential-originals.js')
    const store = { kind: 'test', fields: {}, async *scan() {}, async write() { return false } }
    expect((await regenerateMaskedText([store], { fingerprint: 'a' })).ran).toBe(true)
    expect((await regenerateMaskedText([store], { fingerprint: 'a' })).ran).toBe(false)
    expect((await regenerateMaskedText([store], { fingerprint: 'b' })).ran).toBe(true)
  })
})

describe('a change of the rule reaches every store (the guard)', () => {
  it('task title, note and summary', async () => {
    await olderRule()
    const tm = await import('../../src/core/task-manager.js')
    const { task } = await tm.addTask({ title: "FALSEHIT plan for Walnut's title" })
    await tm.updateNote(task.id, 'Note: FALSEHIT kept here')
    await tm.updateSummary(task.id, 'Summary FALSEHIT')
    const before = await tm.getTask(task.id)
    expect([before.title, before.note, before.summary].join(' ')).not.toContain('FALSEHIT')
    await currentRule()
    await regenerate()
    const after = await tm.getTask(task.id)
    expect(after.title).toBe("FALSEHIT plan for Walnut's title")
    expect(after.note).toBe('Note: FALSEHIT kept here')
    expect(after.summary).toBe('Summary FALSEHIT')
  })

  it('a revert asked for by hand backs the last run out at the next start', async () => {
    await olderRule()
    const tm = await import('../../src/core/task-manager.js')
    const { task } = await tm.addTask({ title: 'FALSEHIT revert check' })
    const masked = (await tm.getTask(task.id)).title
    await currentRule()
    await regenerate()
    expect((await tm.getTask(task.id)).title).toBe('FALSEHIT revert check')
    const { WALNUT_HOME } = await import('../../src/constants.js')
    const { default: Database } = await import('../../src/lib/sqlite.js')
    const raw = new Database(path.join(WALNUT_HOME, 'credential-originals.sqlite'))
    raw.prepare("INSERT OR REPLACE INTO meta VALUES ('revert', '1')").run()
    raw.close()
    const { regenerateMaskedTextAtStart } = await import('../../src/core/credential-stores.js')
    expect(await regenerateMaskedTextAtStart()).toMatchObject({ reverted: 1 })
    expect((await tm.getTask(task.id)).title).toBe(masked)
    // Held there: the next start with the same rule redoes nothing.
    expect(await regenerateMaskedTextAtStart()).toMatchObject({ ran: false })
  })

  it('a credential the older rule missed is masked by the new one', async () => {
    const { _setMaskRuleForTesting } = await import('../../src/core/credential-originals.js')
    _setMaskRuleForTesting((_h, t) => t)
    const tm = await import('../../src/core/task-manager.js')
    const { task } = await tm.addTask({ title: 'Reset staging' })
    await tm.updateNote(task.id, `staging password: ${PASSWORD}`)
    expect((await tm.getTask(task.id)).note).toContain(PASSWORD)
    await currentRule()
    await regenerate()
    expect((await tm.getTask(task.id)).note).toBe('staging password: •••')
  })

  it('a notification card', async () => {
    await olderRule()
    const { addNotification, listNotifications } = await import('../../src/core/notifications/store.js')
    await addNotification({ kind: 'hook', severity: 'info', title: 'FALSEHIT done', body: 'FALSEHIT body', dedupKey: 'regen-1' } as never)
    await currentRule()
    await regenerate()
    const card = (await listNotifications()).feed.find((n) => n.dedupKey === 'regen-1')!
    expect([card.title, card.body]).toEqual(['FALSEHIT done', 'FALSEHIT body'])
  })

  it('a chat title', async () => {
    await olderRule()
    const { createConversation, listConversations } = await import('../../src/core/conversations.js')
    const c = await createConversation('general', 'FALSEHIT chat')
    await currentRule()
    await regenerate()
    expect((await listConversations('general')).find((r) => r.id === c.id)?.title).toBe('FALSEHIT chat')
  })

  it("a letter's subject and preview", async () => {
    await olderRule()
    const { sendLetter, getLetter } = await import('../../src/core/human-inbox/store.js')
    const l = await sendLetter({ subject: 'FALSEHIT subject', type: 'info', userAsked: true, markdown: 'FALSEHIT preview words.', sender: { sessionId: 's-regen', host: 'workstation' } })
    expect(l.subject).not.toContain('FALSEHIT')
    await currentRule()
    await regenerate()
    const back = await getLetter(l.id)
    expect(back?.subject).toBe('FALSEHIT subject')
    expect(back?.textPreview).toBe('FALSEHIT preview words.')
  })

  it("a node's memory", async () => {
    await olderRule()
    const tm = await import('../../src/core/task-manager.js')
    const { task } = await tm.addTask({ title: 'Lead' })
    const { changeNodeMemory, readNodeMemory } = await import('../../src/core/artifacts/node-memory.js')
    await changeNodeMemory(task.id, () => ({ text: 'Remember FALSEHIT', at: new Date().toISOString() }))
    expect((await readNodeMemory(task.id))?.text).not.toContain('FALSEHIT')
    await currentRule()
    await regenerate()
    expect((await readNodeMemory(task.id))?.text).toBe('Remember FALSEHIT')
  })

  it('a session title', async () => {
    await olderRule()
    const tracker = await import('../../src/core/session-tracker.js')
    await tracker.createSessionRecord('sess-regen-1', 'task-x', '', undefined, { title: 'FALSEHIT session' })
    await currentRule()
    await regenerate()
    expect((await tracker.listSessions()).find((s) => s.claudeSessionId === 'sess-regen-1')?.title).toBe('FALSEHIT session')
  })

  it('a written thread title and a side thread title are redone on read', async () => {
    await olderRule()
    const { credentialFreeTitle } = await import('../../src/core/org/threads-model.js')
    const stored = credentialFreeTitle('FALSEHIT thread', undefined, 'en', false, 'task-1:th-1')
    expect(stored).not.toContain('FALSEHIT')
    await currentRule()
    expect(credentialFreeTitle(stored, undefined, 'en', false, 'task-1:th-1')).toBe('FALSEHIT thread')
    await olderRule()
    const sq = await import('../../src/core/side-questions.js')
    await sq.addSideThread('sess-side-1', { id: 'side-1', question: 'q', threadSessionId: 'sess-side-2', title: 'FALSEHIT side' })
    await currentRule()
    expect((await sq.listSideQuestions('sess-side-1'))[0]?.title).toBe('FALSEHIT side')
  })
})

describe('every kind kept masked is redone', () => {
  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      return e.isDirectory() ? sources(p) : /\.tsx?$/.test(e.name) ? [p] : []
    })
  }

  it('each kind a writer keeps is a registered store or one redone on read', async () => {
    const { maskedStores, REDONE_ON_READ } = await import('../../src/core/credential-stores.js')
    const registered = new Set([...(await maskedStores()).map((s) => s.kind), ...REDONE_ON_READ])
    const used = new Set<string>()
    for (const f of sources(path.join(ROOT, 'src'))) {
      const text = fs.readFileSync(f, 'utf8')
      if (!text.includes('credential-originals')) continue
      // keepMasked({ kind: 'task', key, field }, ...) and a store's `kind: 'task',\n fields:`.
      for (const m of text.matchAll(/keepMasked\(\{ kind: '([a-z-]+)'/g)) used.add(m[1])
      for (const m of text.matchAll(/kind: '([a-z-]+)', key: /g)) used.add(m[1])
    }
    used.delete('test')
    expect([...used].filter((k) => !registered.has(k)), 'register the store in src/core/credential-stores.ts').toEqual([])
    expect(used.size).toBeGreaterThanOrEqual(registered.size - 1)
  })
})
