/**
 * Saved messages (Save for later) are never left behind: a message that went out under any send
 * path is no longer saved, and a session that is gone takes its saved messages with it
 * (core/sessions/saved-messages.ts).
 *
 *  - Sent: a send that is taken removes the saved message it was claimed for, on the leader, in
 *    the same request (the claim's token on a session send, the claim's message id on any send that
 *    carries one, a phone's Chat page included). A guard keeps every message route doing so.
 *  - Gone: deleting a session's record drops its saved messages; an id that only changed moves them.
 *    A guard keeps every place that deletes a session row accounted for.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-saved-orphans'))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { sessionSavedV1Router } from '../../../src/web/routes/session-saved-v1.js'
import {
  addSaved, claimSaved, editSaved, listSaved, removeSaved, settleSavedByMessageId, dropSavedOf, restoreSaved, CLAIM_TTL_MS,
} from '../../../src/core/sessions/saved-messages.js'

const SID = 'sess-orphans'
const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function app() {
  const a = express()
  a.use(express.json())
  a.use('/api/v1', sessionSavedV1Router)
  return a
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(async () => {
  vi.useRealTimers()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

async function saved(text: string, sid = SID) {
  const r = await addSaved(sid, { text })
  if (!r.ok) throw new Error('save failed')
  return r.item
}

describe('a saved message that went out is not saved any more', () => {
  it('a send under the claimed message id removes it, even after its claim lapsed', async () => {
    const a = await saved('ask about retries')
    const b = await saved('and timeouts')
    await claimSaved(SID, a.id, { version: 1, token: 'token-phone', messageId: 'chat-msg-1' })
    // The phone's own queue held the words past the claim time, then sent them.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + CLAIM_TTL_MS + 60_000)
    await settleSavedByMessageId('chat-msg-other')
    expect((await listSaved(SID)).map((m) => m.text)).toEqual(['ask about retries', 'and timeouts'])
    await settleSavedByMessageId('chat-msg-1')
    expect((await listSaved(SID)).map((m) => m.text)).toEqual(['and timeouts'])
    // Gone for good: a sent one is not offered back.
    expect((await restoreSaved(SID, a.id)).ok).toBe(false)
    expect((await listSaved(SID))[0].id).toBe(b.id)
  })

  it('an edit after the claim ends it: a late send under its id cannot take the new words', async () => {
    const a = await saved('v1')
    await claimSaved(SID, a.id, { version: 1, token: 'token-late', messageId: 'chat-msg-2' })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + CLAIM_TTL_MS + 1000)
    expect((await editSaved(SID, a.id, { text: 'v2', version: 1 })).ok).toBe(true)
    await settleSavedByMessageId('chat-msg-2')
    expect((await listSaved(SID)).map((m) => m.text)).toEqual(['v2'])
  })

  it('the claim route takes the message id and refuses one that is not an id; junk never throws', async () => {
    const a = await saved('hello')
    await request(app()).post(`/api/v1/sessions/${SID}/saved/${a.id}/claim`).send({ version: 1, token: 'token-route', messageId: 'bad id!' }).expect(400)
    await request(app()).post(`/api/v1/sessions/${SID}/saved/${a.id}/claim`).send({ version: 1, token: 'token-route', messageId: 'chat-msg-3' }).expect(200)
    await expect(settleSavedByMessageId(42)).resolves.toBeUndefined()
    await expect(settleSavedByMessageId('../x y')).resolves.toBeUndefined()
    await settleSavedByMessageId('chat-msg-3')
    expect(await listSaved(SID)).toEqual([])
  })

  it('one message id names one saved message: a second claim under it is refused', async () => {
    const a = await saved('first')
    const b = await saved('second', 'sess-orphans-two')
    await claimSaved(SID, a.id, { version: 1, token: 'token-one', messageId: 'chat-msg-dup' })
    await expect(claimSaved('sess-orphans-two', b.id, { version: 1, token: 'token-two', messageId: 'chat-msg-dup' })).rejects.toThrow(/already held/)
    await settleSavedByMessageId('chat-msg-dup')
    expect((await listSaved('sess-orphans-two')).map((m) => m.text)).toEqual(['second'])
  })

  it('every route a client sends a message by removes the saved one it carries (guard)', () => {
    // Each place a person's message to a session or a chat is taken: its route or RPC, and the
    // settle it runs once the send is accepted. A new message route fails here until it does.
    // A chat message is taken through claimChatSend (chat-send-once.ts), whose started() removes the
    // saved message claimed under its id: the direct POST, a join, and a relay from the companion.
    const SENDS: Array<{ file: string; marker: RegExp; settle: RegExp }> = [
      { file: 'src/web/routes/session-send-v1.ts', marker: /export async function postSessionMessage\(/, settle: /settleSentSaved\(/ },
      { file: 'src/web/routes/session-chat.ts', marker: /'session:send'/, settle: /settleSentSaved\(/ },
      { file: 'src/web/routes/api-v1.ts', marker: /\.post\('\/conversations\/:id\/messages'/, settle: /claimChatSend\(/ },
      { file: 'src/web/routes/api-v1-join.ts', marker: /offerJoinToRunningTurn|claimChatSend/, settle: /claim\.started\(/ },
      { file: 'src/web/routes/chat-join-relay.ts', marker: /export async function handlePrimaryChatJoin/, settle: /claim\.started\(/ },
      { file: 'src/web/routes/chat-turn-relay.ts', marker: /export async function handlePrimaryChatTurnRelay/, settle: /claimChatSend\([^)]*\)\.started\(/ },
    ]
    for (const s of SENDS) {
      const src = read(s.file)
      expect(src, `${s.file}: the send route is where this guard expects it`).toMatch(s.marker)
      expect(src, `${s.file}: a taken send must remove the saved message it carries`).toMatch(s.settle)
    }
    const started = read('src/web/routes/chat-send-once.ts').split(/\n {4}started: /)[1]?.split(/\n {4}dropped: /)[0] ?? ''
    expect(started, 'claimChatSend().started() removes the saved message claimed under the id').toMatch(/settleSavedByMessageId\(messageId\)/)
    // Every file that takes a chat message by its id is listed above.
    const takers = fs.readdirSync(path.join(ROOT, 'src/web/routes')).filter((f) => f.endsWith('.ts') && f !== 'chat-send-once.ts')
      .filter((f) => /claimChatSend\(/.test(fs.readFileSync(path.join(ROOT, 'src/web/routes', f), 'utf8'))).map((f) => `src/web/routes/${f}`)
    expect(takers.sort()).toEqual(SENDS.filter((x) => /claim/.test(String(x.settle))).map((x) => x.file).sort())
    // Every message route under /api/v1 is one of them.
    const routesDir = path.join(ROOT, 'src/web/routes')
    const found: string[] = []
    for (const f of fs.readdirSync(routesDir)) {
      if (!f.endsWith('.ts')) continue
      const src = fs.readFileSync(path.join(routesDir, f), 'utf8')
      for (const m of src.matchAll(/\.post\('(\/(?:sessions|conversations)\/:id\/messages)'/g)) found.push(`src/web/routes/${f} ${m[1]}`)
    }
    expect(found.sort()).toEqual([
      'src/web/routes/api-v1.ts /conversations/:id/messages',
      'src/web/routes/session-stream-v1.ts /sessions/:id/messages',
    ])
    expect(read('src/web/routes/session-stream-v1.ts')).toMatch(/\.post\('\/sessions\/:id\/messages', postSessionMessage\)/)
  })
})

describe('a session that is gone leaves no saved messages', () => {
  it('its saved messages and its Undo entries go; another session keeps its own', async () => {
    const a = await saved('keep me', 'sess-other')
    await saved('one')
    const two = await saved('two')
    await removeSaved(SID, two.id)
    await dropSavedOf([SID, 'not a sid!'])
    expect(await listSaved(SID)).toEqual([])
    expect((await restoreSaved(SID, two.id)).ok).toBe(false)
    expect((await listSaved('sess-other')).map((m) => m.id)).toEqual([a.id])
  })

  it('deleting the session record drops them', async () => {
    const { createSessionRecord, deleteSessionRecords } = await import('../../../src/core/session-tracker.js')
    await createSessionRecord(SID, 'task-orphans', 'proj', '/repo/proj', { title: 'orphans' })
    await saved('left behind?')
    await deleteSessionRecords(new Set([SID]), 'test-saved-orphans')
    expect(await listSaved(SID)).toEqual([])
  })

  it('a re-import under the same ids keeps them', async () => {
    const { createSessionRecord, deleteSessionRecords } = await import('../../../src/core/session-tracker.js')
    await createSessionRecord(SID, 'task-orphans', 'proj', '/repo/proj', { title: 'orphans' })
    await saved('waiting for the re-import')
    await deleteSessionRecords(new Set([SID]), 'test-saved-reimport', { keepSaved: true })
    expect((await listSaved(SID)).map((m) => m.text)).toEqual(['waiting for the re-import'])
  })

  it('every place that deletes a session row says what happens to its saved messages (guard)', () => {
    // file -> why its saved messages are not left behind. A new DELETE of a session row fails here
    // until it says.
    const DELETES: Record<string, string> = {
      'src/core/session-tracker.ts deleteSessionRecords': 'dropSavedOf, on the leader',
      'src/core/session-tracker.ts deleteSessionRowSqlite': 'a rename or a host batch: the id moved (renameSessionId is followed by migrateSessionQueue, which moves them; a host rename by noteHostSessionRenamed)',
      'src/core/session-db.ts applySessionCopy': 'a replica\'s copy of the leader\'s rows: the leader keeps the saved store',
      'src/core/session-db.ts applyCompanionSessionCopy': 'the companion\'s copy of the leader\'s rows: the leader keeps the saved store',
    }
    const files = ['src/core/session-db.ts', 'src/core/session-tracker.ts']
    const DELETE_RE = /DELETE\s+FROM\s+sessions\b/gi
    const seen: string[] = []
    for (const f of files) {
      const src = read(f)
      for (const m of src.matchAll(DELETE_RE)) {
        // The function the statement sits in: the nearest declaration above it, at any indent.
        const above = src.slice(0, m.index).split('\n').reverse()
        const decl = above.map((l) => l.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)|^\s*(?:export\s+)?(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(/)).find(Boolean)
        seen.push(`${f} ${decl?.[1] ?? decl?.[2] ?? '?'}`)
      }
    }
    // Each listed place deletes once, and every listed place still exists.
    expect(seen.sort(), 'a session row is deleted somewhere new (or a listed place is gone): say what happens to its saved messages').toEqual(Object.keys(DELETES).sort())
    expect(read('src/core/session-tracker.ts')).toMatch(/dropSavedOf\(removedIds\)/)
    expect(read('src/core/session-channel/leader-tasks.ts')).toMatch(/moveSaved\(from, to\)/)
    expect(read('src/core/session-queue-park.ts')).toMatch(/moveSaved\(oldSessionId, newSessionId\)/)
    // No DELETE of a session row anywhere else in src.
    const grep = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) return grep(p)
      return /\.ts$/.test(e.name) && /DELETE\s+FROM\s+sessions\b/i.test(fs.readFileSync(p, 'utf8')) ? [path.relative(ROOT, p)] : []
    })
    expect(grep(path.join(ROOT, 'src')).sort()).toEqual(files)
  })
})
