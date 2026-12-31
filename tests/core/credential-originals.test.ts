/**
 * Masked text keeps its original, and a change of the rule redoes every store's masked text from it
 * (src/core/credential-originals.ts, src/core/credential-stores.ts).
 *
 * The guard: each store's text is written under an older rule (a stand-in that masks a plain word, as a
 * too-broad rule would), then the rule changes and the start's regeneration runs; every store's own
 * reader then shows the current rule's answer. A store that masks at write and is in neither list fails the kind
 * check below. All values are invented.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-credential-originals'))

const ROOT = path.resolve(__dirname, '../..')
const PASSWORD = ['Qz7', '#vR2', '!mk'].join('')

/** The older rule: masks the word FALSEHIT (a word the current rule leaves) and what the current rule masks. */
async function olderRule() {
  const { applyCurrentRule, _setMaskRuleForTesting } = await import('../../src/core/credential-originals.js')
  // An upstream field masks only its upstream lines, each through this rule's 'mask'.
  _setMaskRuleForTesting((how, t, s) => (how === 'upstream' ? applyCurrentRule(how, t, s) : applyCurrentRule(how, t, s).split('FALSEHIT').join('•••')))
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

  it('a revert keeps the originals: a later run redoes the field again', async () => {
    const { keepMasked, regenerateMaskedText, revertLastRegeneration } = await import('../../src/core/credential-originals.js')
    await olderRule()
    const live = new Map([['r1', keepMasked({ kind: 'test', key: 'r1', field: 'note' }, 'FALSEHIT note', 'mask')]])
    expect(live.get('r1')).toBe('••• note')
    const store = {
      kind: 'test', fields: { note: 'mask' },
      async *scan() { for (const [key, v] of live) yield { key, field: 'note', live: v } },
      async write(key: string, _f: string, expected: string, next: string) { if (live.get(key) !== expected) return false; live.set(key, next); return true },
    }
    await currentRule()
    await regenerateMaskedText([store], { force: true })
    expect(live.get('r1')).toBe('FALSEHIT note')
    await revertLastRegeneration([store])
    expect(live.get('r1')).toBe('••• note')
    await regenerateMaskedText([store], { force: true })
    expect(live.get('r1')).toBe('FALSEHIT note')
  })

  it("a deleted record's original is forgotten at the next start", async () => {
    const tm = await import('../../src/core/task-manager.js')
    const { task } = await tm.addTask({ title: `password: ${PASSWORD}` })
    const { WALNUT_HOME } = await import('../../src/constants.js')
    const { default: Database } = await import('../../src/lib/sqlite.js')
    const count = () => { const raw = new Database(path.join(WALNUT_HOME, 'credential-originals.sqlite')); const n = (raw.prepare("SELECT count(*) AS n FROM originals WHERE kind = 'task'").get() as { n: number }).n; raw.close(); return n }
    expect(count()).toBe(1)
    await tm.deleteTask(task.id)
    const { regenerateMaskedTextAtStart } = await import('../../src/core/credential-stores.js')
    await regenerateMaskedTextAtStart()
    expect(count()).toBe(0)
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
  it("task title, and the self-report's lines in its note and summary", async () => {
    await olderRule()
    const tm = await import('../../src/core/task-manager.js')
    const { maskRemembering } = await import('../../src/core/credential-originals.js')
    const { task } = await tm.addTask({ title: "FALSEHIT plan for Walnut's title" })
    // The self-report is masked before its parts reach the note and the summary (session-hooks/builtins.ts).
    const report = maskRemembering('Done: FALSEHIT step\nSummary FALSEHIT words')
    const [doneLine, summaryLine] = report.split('\n')
    await tm.updateNote(task.id, `Note: FALSEHIT kept here\n${doneLine}`)
    await tm.updateSummary(task.id, summaryLine)
    const before = await tm.getTask(task.id)
    expect(before.title).not.toContain('FALSEHIT')
    // Words written into the note itself stay as written; only the self-report's line came masked.
    expect(before.note).toBe('Note: FALSEHIT kept here\nDone: ••• step')
    expect(before.summary).toBe('Summary ••• words')
    await currentRule()
    await regenerate()
    const after = await tm.getTask(task.id)
    expect(after.title).toBe("FALSEHIT plan for Walnut's title")
    expect(after.note).toBe('Note: FALSEHIT kept here\nDone: FALSEHIT step')
    expect(after.summary).toBe('Summary FALSEHIT words')
  })

  it('a note keeps the words a person wrote, a credential too', async () => {
    const tm = await import('../../src/core/task-manager.js')
    const { task } = await tm.addTask({ title: 'Wifi' })
    await tm.updateNote(task.id, `wifi password: ${PASSWORD}`)
    expect((await tm.getTask(task.id)).note).toBe(`wifi password: ${PASSWORD}`)
  })

  it('a title masked upstream (a model wrote it) keeps its original for a later rule', async () => {
    const { maskCredentials } = await import('../../src/core/credential-text.js')
    const masked = maskCredentials(`password: ${PASSWORD} retry`)
    expect(masked).toBe('password: ••• retry')
    const tracker = await import('../../src/core/session-tracker.js')
    await tracker.createSessionRecord('sess-up-1', 'task-x', '', undefined, { title: masked })
    // A later rule that masks nothing here gives the words back: the original was kept.
    const { _setMaskRuleForTesting } = await import('../../src/core/credential-originals.js')
    _setMaskRuleForTesting((_h, t) => t)
    await regenerate()
    expect((await tracker.listSessions()).find((s) => s.claudeSessionId === 'sess-up-1')?.title).toBe(`password: ${PASSWORD} retry`)
  })

  it("a regeneration puts back only a field's own original, never a line the rule masked elsewhere", async () => {
    const { maskCredentials } = await import('../../src/core/credential-text.js')
    // Another record's value, masked a moment ago (a card, the fingerprint's probes).
    maskCredentials(['deploy pass', 'word: ', 'Qz7#vR2!mk'].join(''))
    const live = new Map([['n1', 'steps\ndeploy password: •••\nend']])
    const store = {
      kind: 'test', fields: { note: 'upstream' },
      async *scan() { for (const [key, v] of live) yield { key, field: 'note', live: v } },
      async write(key: string, _f: string, expected: string, next: string) { if (live.get(key) !== expected) return false; live.set(key, next); return true },
    }
    const { regenerateMaskedText } = await import('../../src/core/credential-originals.js')
    await regenerateMaskedText([store], { force: true })
    expect(live.get('n1')).toBe('steps\ndeploy password: •••\nend')
  })

  it('a title cut short after its value keeps the mask its cut lost the words for', async () => {
    const { maskCredentials } = await import('../../src/core/credential-text.js')
    const first = maskCredentials('please look: the text said 48291377 is your verification code')
    expect(first).toBe('please look: the text said ••• is your verification code')
    // The session's title is the first 40 characters of the masked words.
    const cut = first.slice(0, 40)
    const tracker = await import('../../src/core/session-tracker.js')
    await tracker.createSessionRecord('sess-cut-1', 'task-x', '', undefined, { title: cut })
    const title = (await tracker.listSessions()).find((s) => s.claudeSessionId === 'sess-cut-1')?.title
    expect(title).not.toContain('48291377')
  })

  it("an edit that took out the words naming a value keeps its mask, on a write and in a regeneration", async () => {
    const { keepMasked, regenerateMaskedText } = await import('../../src/core/credential-originals.js')
    const ref = { kind: 'test', key: 'ed1', field: 'title' }
    expect(keepMasked(ref, 'Login code 77441122 for the build box', 'written')).toBe('Login code ••• for the build box')
    // Renamed by hand from the masked title: the words that named the code are gone.
    expect(keepMasked(ref, '••• for the build box', 'written')).toBe('••• for the build box')
    const note = { kind: 'test', key: 'ed2', field: 'note' }
    const first = keepMasked(note, `setup\nWifi password: ${PASSWORD}\nend`, 'mask')
    expect(first).toBe('setup\nWifi password: •••\nend')
    expect(keepMasked(note, 'setup\n•••\nend', 'mask')).toBe('setup\n•••\nend')
    // A writer that went round keepMasked left the shortened title; the regeneration keeps its mask too.
    keepMasked({ kind: 'test', key: 'ed3', field: 'title' }, 'Login code 77441122 for the build box', 'written')
    const live = new Map([['ed3', '••• for the build box']])
    const store = {
      kind: 'test', fields: { title: 'written' },
      async *scan() { for (const [key, v] of live) yield { key, field: 'title', live: v } },
      async write(key: string, _f: string, expected: string, next: string) { if (live.get(key) !== expected) return false; live.set(key, next); return true },
    }
    await regenerateMaskedText([store], { force: true })
    expect(live.get('ed3')).toBe('••• for the build box')
  })

  it('a title masked upstream that gained a prefix gets its original', async () => {
    const { maskCredentials } = await import('../../src/core/credential-text.js')
    const { keepMasked, regenerateMaskedText, _setMaskRuleForTesting } = await import('../../src/core/credential-originals.js')
    const masked = maskCredentials(`password: ${PASSWORD}`)
    const ref = { kind: 'test', key: 'px1', field: 'title' }
    expect(keepMasked(ref, `worker: ${masked}`, 'written')).toBe('worker: password: •••')
    const live = new Map([['px1', 'worker: password: •••']])
    const store = {
      kind: 'test', fields: { title: 'written' },
      async *scan() { for (const [key, v] of live) yield { key, field: 'title', live: v } },
      async write(key: string, _f: string, expected: string, next: string) { if (live.get(key) !== expected) return false; live.set(key, next); return true },
    }
    _setMaskRuleForTesting((_h, t) => t)
    await regenerateMaskedText([store], { force: true })
    expect(live.get('px1')).toBe(`worker: password: ${PASSWORD}`)
  })

  it('a masked line two originals gave is restored for neither', async () => {
    const { maskRemembering, keepMasked, _setMaskRuleForTesting } = await import('../../src/core/credential-originals.js')
    maskRemembering('login password: hunterAA1')
    maskRemembering('login password: s3cretBB2')
    const stored = keepMasked({ kind: 'test', key: 'amb', field: 'note' }, 'login password: •••', 'mask')
    expect(stored).toBe('login password: •••')
    const live = new Map([['amb', stored]])
    const store = {
      kind: 'test', fields: { note: 'mask' },
      async *scan() { for (const [key, v] of live) yield { key, field: 'note', live: v } },
      async write(key: string, _f: string, expected: string, next: string) { if (live.get(key) !== expected) return false; live.set(key, next); return true },
    }
    _setMaskRuleForTesting((_h, t) => t)
    const { regenerateMaskedText } = await import('../../src/core/credential-originals.js')
    await regenerateMaskedText([store], { force: true })
    expect(live.get('amb')).toBe('login password: •••')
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
    const { task } = await tm.addTask({ title: `staging password: ${PASSWORD}` })
    expect((await tm.getTask(task.id)).title).toContain(PASSWORD)
    await currentRule()
    await regenerate()
    expect((await tm.getTask(task.id)).title).toBe('staging password: •••')
  })

  it('a duplicate card the store dropped gives the kept card no words', async () => {
    const { addNotification, listNotifications } = await import('../../src/core/notifications/store.js')
    await addNotification({ kind: 'hook', severity: 'info', title: `first password: ${PASSWORD}`, dedupKey: 'dup-1' } as never)
    await addNotification({ kind: 'hook', severity: 'info', title: 'second password: Zz9#other!', dedupKey: 'dup-1' } as never)
    const { _setMaskRuleForTesting } = await import('../../src/core/credential-originals.js')
    _setMaskRuleForTesting((_h, t) => t)
    await regenerate()
    expect((await listNotifications()).feed.find((n) => n.dedupKey === 'dup-1')?.title).toBe(`first password: ${PASSWORD}`)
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

  it("a node's memory: the self-report's lines", async () => {
    await olderRule()
    const tm = await import('../../src/core/task-manager.js')
    const { task } = await tm.addTask({ title: 'Lead' })
    const { maskRemembering } = await import('../../src/core/credential-originals.js')
    const line = maskRemembering('Remember FALSEHIT here')
    const { changeNodeMemory, readNodeMemory } = await import('../../src/core/artifacts/node-memory.js')
    await changeNodeMemory(task.id, () => ({ text: `Own words FALSEHIT\n${line}`, at: new Date().toISOString() }))
    expect((await readNodeMemory(task.id))?.text).toBe('Own words FALSEHIT\nRemember ••• here')
    await currentRule()
    await regenerate()
    expect((await readNodeMemory(task.id))?.text).toBe('Own words FALSEHIT\nRemember FALSEHIT here')
  })

  // A lead's memory lives in its project's folder of the one tree. The store must read there as well as in `nodes/`:
  // otherwise no rule change redoes its masked text and each start's sweep forgets its original.
  it("a node's memory in its project's folder of the one tree: redone, and its original outlives a sweep", async () => {
    const BATCH = 'K0000001'
    const { applyCurrentRule, _setMaskRuleForTesting, maskRemembering, sweepOriginals } = await import('../../src/core/credential-originals.js')
    _setMaskRuleForTesting((how, t, s) => (how === 'upstream' ? applyCurrentRule(how, t, s) : applyCurrentRule(how, t, s).split(BATCH).join('•••')))
    const paths = await import('../../src/core/artifacts/paths.js')
    const homes = await import('../../src/core/artifacts/unify/task-homes.js')
    const tm = await import('../../src/core/task-manager.js')
    const { task } = await tm.addTask({ title: 'Personal lead', project: 'Acme' })
    paths.setArtifactsByProject(true)
    homes.loadTaskHomes(paths.artifactsDir(), [{ id: task.id, project: 'Acme' }])
    try {
      const line = maskRemembering(`- Rye order ${BATCH}, the open batch`)
      const { changeNodeMemory, readNodeMemory } = await import('../../src/core/artifacts/node-memory.js')
      await changeNodeMemory(task.id, () => ({ text: `# Lead memory\n${line}`, at: new Date().toISOString() }))
      expect(paths.memoryCopyOf(task.id)).toContain(path.join('projects', 'Acme', 'memory', task.id))
      expect((await readNodeMemory(task.id))?.text).toBe('# Lead memory\n- Rye order •••, the open batch')
      const { maskedStores } = await import('../../src/core/credential-stores.js')
      expect(await sweepOriginals(await maskedStores())).toBe(0)
      await currentRule()
      await regenerate()
      expect((await readNodeMemory(task.id))?.text).toBe(`# Lead memory\n- Rye order ${BATCH}, the open batch`)
    } finally {
      paths.setArtifactsByProject(false)
      homes.clearTaskHomes()
    }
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
    // Every read, not only the first (a read writes nothing back).
    for (let i = 0; i < 3; i++) expect(credentialFreeTitle(stored, undefined, 'en', false, 'task-1:th-1')).toBe('FALSEHIT thread')
    await olderRule()
    const sq = await import('../../src/core/side-questions.js')
    await sq.addSideThread('sess-side-1', { id: 'side-1', question: 'q', threadSessionId: 'sess-side-2', title: 'FALSEHIT side' })
    await currentRule()
    for (let i = 0; i < 3; i++) expect((await sq.listSideQuestions('sess-side-1'))[0]?.title).toBe('FALSEHIT side')
  })
})

/**
 * Every server file that masks with the rule, by where its masked text goes. A new one fails until it is listed: a text
 * that is stored must reach a registered store (whose keepMasked finds the original among the lines the rule masked a
 * moment ago) or say why a better rule need not redo it.
 */
const MASKERS: Record<string, string> = {
  // Stores: they keep the original themselves (keepMasked, maskedView, defineMaskHow).
  'src/core/conversations.ts': 'store',
  'src/core/human-inbox/preview.ts': 'store',
  'src/core/org/threads-model.ts': 'store',
  // Feeds a registered store: the masked text goes into a task, session, thread or side-thread title, a note or a card.
  'src/core/title-answer.ts': 'feeds: model titles of sessions and threads',
  'src/core/sessions/launch-naming.ts': 'feeds: a session title',
  'src/core/sessions/session-record-recovery.ts': 'feeds: a recovered session title',
  'src/core/sessions/session-extras.ts': 'feeds: a promoted task title',
  'src/core/sessions/side-thread-promote.ts': 'feeds: a promoted task title',
  'src/core/quick-task-parse.ts': 'feeds: a quick-add task title',
  'src/core/org/answered-there.ts': 'feeds: the sentence on a card that says where he answered its question and what he chose; his words stay on the card he wrote them on',
  'src/core/sessions/quick-start.ts': 'feeds: a quick-start task title',
  'src/core/sessions/adopt-search-session.ts': 'feeds: a search session title',
  'src/core/sessions/thread-title.ts': 'feeds: a side thread title; and what its titling model reads',
  'src/core/session-hooks/builtins.ts': "feeds: the self-report's lines in a note, a summary, a memory; the auto-title funnel",
  'src/providers/subagent-runner.ts': 'feeds: a subagent session title',
  'src/core/sessions/external-session-import.ts': "feeds: an imported session's and task's title, cut from the host's source",
  'src/web/routes/sessions.ts': 'feeds: a bug report task title',
  // What a model reads: its answer never held the value.
  'src/core/session-title-backend.ts': 'model input',
  'src/core/conversation-title.ts': 'model input',
  'src/core/fork-title.ts': 'model input',
  'src/web/routes/private-tasks-v1.ts': 'model input: the privacy judge',
  // Read or sent at once, never stored: each read masks again with the rule of the day.
  'src/core/push/send.ts': 'exit: a phone push',
  'src/core/search.ts': 'exit: a search snippet',
  'src/core/handed-asks.ts': 'exit: an agent readback',
  'src/core/sessions/matter-news.ts': 'exit: an agent readback',
  'src/core/sessions/standing-asks.ts': 'exit: an agent readback',
  'src/core/sessions/card-end.ts': 'exit: an agent readback, the titles of a card and its task, and a letter\'s title and closing reason (letter-answered.ts), cut on each note, which all keep as written',
  'src/core/sessions/card-answered.ts': 'exit: an agent readback, his words on a card or letter cut on each note from it, which keeps them as he wrote them',
  'src/core/sessions/user-words-readback.ts': 'exit: an agent readback, cut on each read from the ask record, which keeps his words as he wrote them',
  'src/core/sessions/open-items.ts': 'exit: an agent readback, the owed messages cut on each read from the same record',
  'src/core/sessions/user-asks-model.ts': 'exit: an agent readback',
  'src/core/sessions/status-push.ts': 'exit: status words a follower hears',
  'src/core/task-deliverable.ts': 'exit: an agent readback',
  'src/core/org/recent-work.ts': 'exit: a team digest',
  'src/core/org/thread-capture.ts': 'exit: the question his words ended, named in the note the session reads with them, cut as it is written',
  'src/core/org/thread-requests-replies.ts': 'exit: his words the agent asked over, quoted in the note the session reads, cut as it is written',
  'src/core/org/thread-return.ts': 'exit: the choice he picked, named in the refusal the session reads when it asks him that question again',
  'src/core/org/team-asks.ts': 'exit: a team digest',
  'src/core/org/thread-went-words.ts': "exit: a closed record's head line words, cut on each list read; the last ones kept in memory only",
  'src/core/sessions/last-words.ts': 'exit: a session list line',
  'src/core/sessions/held-notes-list.ts': 'exit: a held note line in the chat, cut on each read',
  'src/core/approvals/asker-context.ts': 'exit: an approval card line',
  'src/core/human-inbox/letter-threads.ts': 'exit: a letter thread line',
  'src/core/topics/topics-model.ts': 'exit: a topic list line',
  'src/core/sessions/session-rewind.ts': 'exit: a rewind label',
  'src/core/workspaces/remake.ts': "exit: why a workspace was not made, in the one notice its moved session reads; the workspace keeps the error as written",
  'src/core/private-tasks/sync-exit-mask.ts': "exit: a task's note, summary and log as a service others read gets them",
  'src/core/private-tasks/exit-clean-kept.ts': 'exit: names the rule that found a text clean; it reads no text and masks none',
  'src/core/private-tasks/exit-echo-merge.ts': 'exit: merges what a service sent back with the local text; it only reads the mask',
  // Stored beside the raw text it is cut from, or only until it is answered: not redone, the source stays whole.
  'src/core/subagents/registry.ts': 'kept with its source: a run description beside its prompt',
  'src/core/session-requests.ts': 'short-lived: a request preview until it is answered',
  'src/core/sessions/worker-question.ts': 'short-lived: a request title until it is answered',
  'src/core/approvals/summary.ts': 'short-lived: an approval summary until it is decided',
  'src/core/team-reader.ts': 'kept with its source: a team inbox gist beside the message',
  'src/core/org/thread-posts-titled.ts': 'feeds: the title of a first post an agent gave by hand, kept with that post, whose words stay as written',
  'src/core/org/request-titles.ts': "kept with its source: a Request's title and line on the very message of his they name, which stays as written",
  'src/core/sessions/takeaway-line.ts': "kept with its source: a side thread's takeaway beside its answer",
  // On a host (the daemon's bundle), where no original is kept: each says why a better rule still reaches what it masks
  // (HOST_MASKERS below checks the daemon's own list).
  'src/providers/daemon-agent-subs.ts': 'host, kept with its source: a team inbox gist beside the message it is cut from',
  'src/providers/daemon-standalone.ts': 'host, exit: an offline search snippet, cut on each search by the rule of the running daemon',
  'src/providers/external-session-scan-core.ts': 'host, sends its source: a found session title goes with the words it is cut from; the leader cuts and keeps it',
  'src/providers/daemon-signal-audit.ts': "host, exit: a signalled process's command line in the daemon's log line, cut as it is written and never read back",
}

/**
 * The daemon's files that mask, by why the host keeps no original (a daemon carries the rule of its own release:
 * credential-text.ts is in its version hash, so a new rule is a new daemon):
 *   exit                cut on each read, never stored
 *   kept with its source  stored beside the whole text it is cut from, which stays as written
 *   sends its source    a text the leader stores: the host sends the words beside it and the leader cuts and keeps it
 * A daemon file that masks and stores what it masked, or hands it to the leader without its source, is none of them.
 */
const HOST_KINDS = ['host, exit:', 'host, kept with its source:', 'host, sends its source:'] as const

/** What each host kind must hold, so a file listed by it does what its kind says. */
const HOST_KIND_PROOF: Record<string, RegExp> = {
  'src/providers/daemon-standalone.ts': /createOfflineSearch\(\{ clean: withoutCredentials \}\)/,
  'src/providers/daemon-agent-subs.ts': /text,\n\s*\/\/[^\n]*\n\s*summary: withoutCredentials\(/,
  'src/providers/external-session-scan-core.ts': /titleSource: picked\.source/,
  'src/providers/daemon-signal-audit.ts': /return joined \? withoutCredentials\(joined\)/,
}

describe('every server file that masks says where its text goes', () => {
  it('a new masking file is listed, and a listed one still masks', () => {
    const files = (function walk(dir: string): string[] {
      return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name)
        return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
      })
    })(path.join(ROOT, 'src'))
    const maskers = files.map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
      .filter((rel) => !rel.endsWith('credential-text.ts') && !rel.endsWith('credential-originals.ts'))
      .filter((rel) => /from '[./]*(?:core\/)?credential-text\.js'/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')))
    expect(maskers.filter((r) => !(r in MASKERS)), 'list the file in MASKERS with where its masked text goes').toEqual([])
    expect(Object.keys(MASKERS).filter((r) => !maskers.includes(r)), 'drop the file from MASKERS').toEqual([])
  })
})

describe("every daemon file that masks says why a better rule still reaches it", () => {
  it('each masking file of the daemon is listed with a host kind, and holds what its kind says', async () => {
    const { DAEMON_SOURCE_FILES } = await import('../../src/providers/daemon-version-check.js')
    const daemonMaskers = (DAEMON_SOURCE_FILES as readonly string[])
      .filter((rel) => rel.startsWith('src/') && !rel.endsWith('credential-text.ts') && fs.existsSync(path.join(ROOT, rel)))
      .filter((rel) => /from '[./]*(?:core\/)?credential-text\.js'/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')))
    expect(daemonMaskers.length).toBeGreaterThanOrEqual(3)
    for (const rel of daemonMaskers) {
      const kind = HOST_KINDS.find((k) => (MASKERS[rel] ?? '').startsWith(k))
      expect(kind, `${rel} masks in the daemon: list it in MASKERS with one of ${HOST_KINDS.join(' ')}`).toBeDefined()
      expect(HOST_KIND_PROOF[rel], `${rel}: say in HOST_KIND_PROOF what shows it is ${kind}`).toBeDefined()
      expect(HOST_KIND_PROOF[rel].test(fs.readFileSync(path.join(ROOT, rel), 'utf8')), `${rel} no longer does what ${kind} says`).toBe(true)
    }
    // A file listed as the host's is in the daemon.
    for (const rel of Object.keys(MASKERS).filter((r) => MASKERS[r].startsWith('host'))) expect(daemonMaskers).toContain(rel)
  })

  it('a title a host masked keeps no original; one it sent with its source keeps it, and a better rule redoes it', async () => {
    const { closeOriginals, _setMaskRuleForTesting } = await import('../../src/core/credential-originals.js')
    const { scanExternalSessions, titleFromSource } = await import('../../src/providers/external-session-scan-core.js')
    const first = `Use code ${'48'}${'2913'} to sign in\nThen open the console`
    // A host's transcript, as the CLI writes it, scanned as the daemon scans it.
    const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-host-title-'))
    const file = path.join(home, '.claude', 'projects', '-work-proj', 'sess-host-1.jsonl')
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, [
      { type: 'user', message: { role: 'user', content: first }, uuid: 'u1', timestamp: '2026-08-10T10:00:00.000Z', cwd: '/work/proj', sessionId: 'sess-host-1', entrypoint: 'cli', isSidechain: false },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, timestamp: '2026-08-10T10:00:05.000Z' },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n')
    const { candidates } = await scanExternalSessions({ sinceMs: 365 * 86_400_000, homeDir: home, spawnJournal: path.join(home, 'none.jsonl') })
    await fsp.rm(home, { recursive: true, force: true })
    const [found] = candidates
    // The daemon runs in its own process: the server's memory of the lines the rule masked never saw this cut.
    closeOriginals()
    expect(found?.title).toBe('Use code ••• to sign in Then open the console')
    expect(found?.titleSource).toEqual({ text: first, message: true })
    const tracker = await import('../../src/core/session-tracker.js')
    // A host that predates the source: the masked title alone.
    await tracker.createSessionRecord('sess-host-old', 'task-host-old', '', undefined, { title: found!.title })
    // This release: the leader cuts the title from its source right before the store keeps it (external-session-import.ts).
    const cut = titleFromSource(found!.titleSource)
    expect(cut).toBe(found!.title)
    await tracker.createSessionRecord('sess-host-new', 'task-host-new', '', undefined, { title: cut })
    // A later rule that masks nothing here gives the words back where the original was kept.
    _setMaskRuleForTesting((_h, t) => t)
    await regenerate()
    const titles = new Map((await tracker.listSessions()).map((s) => [s.claudeSessionId, s.title]))
    expect(titles.get('sess-host-old')).toBe(found!.title)
    expect(titles.get('sess-host-new')).toBe('Use code 482913 to sign in Then open the console')
  })

  it('a title with nothing masked goes without its source: it is its own original', async () => {
    const { scanExternalSessions } = await import('../../src/providers/external-session-scan-core.js')
    const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-host-title-'))
    const file = path.join(home, '.claude', 'projects', '-work-proj', 'sess-host-2.jsonl')
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, [
      { type: 'user', message: { role: 'user', content: 'fix the login bug' }, uuid: 'u1', timestamp: '2026-08-10T10:00:00.000Z', cwd: '/work/proj', sessionId: 'sess-host-2', entrypoint: 'cli', isSidechain: false },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, timestamp: '2026-08-10T10:00:05.000Z' },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n')
    const { candidates } = await scanExternalSessions({ sinceMs: 365 * 86_400_000, homeDir: home, spawnJournal: path.join(home, 'none.jsonl') })
    await fsp.rm(home, { recursive: true, force: true })
    expect(candidates[0]?.title).toBe('fix the login bug')
    expect(candidates[0]).not.toHaveProperty('titleSource')
  })

  it('a source that is not one gives no title, so the leader keeps the one the host sent', async () => {
    const { titleFromSource, TITLE_SOURCE_MAX } = await import('../../src/providers/external-session-scan-core.js')
    expect(titleFromSource(undefined)).toBeUndefined()
    expect(titleFromSource({ text: 7 })).toBeUndefined()
    expect(titleFromSource({ text: 'x'.repeat(TITLE_SOURCE_MAX + 1) })).toBeUndefined()
    expect(titleFromSource({ text: 'Plain words' })).toBe('Plain words')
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
