/**
 * The transcript's lines no chat draws (`asides`: a note Walnut wrote for the model alone, the
 * engine's own bookkeeping) reach only the raw read, for a chat that draws hidden parts
 * (experiment chat_hidden_parts; it covers the engine's bookkeeping lines as well, and a setting
 * chooses between all hidden parts and Walnut's alone). Every other read a client draws a
 * conversation from holds none of them: the default history read, the phone's reads. With the
 * experiment off the raw read holds none either: a note for the model alone is then in no read.
 *
 * The class: every read of a session's rows. A new one joins READS and fails here when it serves
 * an aside.
 *
 * Real: Express server, the routes below, the session record, the read pipelines over JSONL on
 * disk. Mocked: constants (temp dirs) and the local daemon file reader.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-history-asides'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME, CLAUDE_HOME } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../../src/core/session-history.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { withoutAssistantRawText } from '../../../src/lib/raw-reply.js'
import { HIDDEN_FROM_CHAT_MARK, SENT_BACK_FOR_LANGUAGE } from '../../../src/lib/hidden-from-chat.js'

const CWD = '/Users/test/history-asides'
const SID = 'sess-history-asides'
// A Stop hook's reason as Claude Code writes it into the transcript: the turn-end reply-language note.
const NOTE = `Stop hook feedback:\n${HIDDEN_FROM_CHAT_MARK} ASIDE_NOTE write the reply again ${SENT_BACK_FOR_LANGUAGE}.`
const ATTACHED = 'ASIDE_ATTACHED an instruction file the model reads'

let server: HttpServer
let port: number
const at = (n: number): string => new Date(Date.UTC(2026, 11, 5, 10, 0, n)).toISOString()
const base = { sessionId: SID, cwd: CWD, version: '2.1.300', isSidechain: false, userType: 'external' }

const LINES: Record<string, unknown>[] = [
  { type: 'user', uuid: 'u-1', parentUuid: null, timestamp: at(0), ...base, message: { role: 'user', content: 'ASIDE_ASK how are the beds?' } },
  { type: 'attachment', uuid: 'at-1', parentUuid: 'u-1', timestamp: at(1), ...base, attachment: { type: 'output_style', content: ATTACHED } },
  { type: 'api-request-blob', message: { role: 'user', content: 'a copy of the request' } },
  { type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', timestamp: at(2), ...base, message: { id: 'msg_a1', role: 'assistant', content: [{ type: 'text', text: 'ASIDE_REPLY both settled.' }] } },
  { type: 'user', isMeta: true, uuid: 'n-1', parentUuid: 'a-1', timestamp: at(3), ...base, message: { role: 'user', content: NOTE } },
  { type: 'assistant', uuid: 'a-2', parentUuid: 'n-1', timestamp: at(4), ...base, message: { id: 'msg_a2', role: 'assistant', content: [{ type: 'text', text: 'ASIDE_REWRITE they are both settled.' }] } },
  { type: 'system', uuid: 's-1', parentUuid: 'a-2', timestamp: at(5), ...base, subtype: 'stop_hook_summary', hookCount: 2, hookInfos: [{ command: 'ASIDE_HOOK check-reply' }], preventedContinuation: false },
  { type: 'system', uuid: 's-2', parentUuid: 's-1', timestamp: at(6), ...base, subtype: 'turn_duration', durationMs: 136000 },
]

async function get(p: string): Promise<unknown> {
  const res = await fetch(`http://localhost:${port}${p}`)
  expect(res.status, p).toBe(200)
  return res.json()
}

/** Every `asides` key in an answer, with where it sits. */
function asideKeys(value: unknown, where = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => asideKeys(v, `${where}[${i}]`))
  if (!value || typeof value !== 'object') return []
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => (k === 'asides' ? [`${where}.asides`] : asideKeys(v, `${where}.${k}`)))
}

/** Every read a client draws a conversation from, the raw read apart. Add a new one here. */
const READS = [
  `/api/sessions/${SID}/history`,
  `/api/sessions/${SID}/history?tail=800&turns=20`,
  `/api/v1/sessions/${SID}/history`,
  `/api/v1/sessions/${SID}/transcript?fresh=1&rich=1`,
  `/api/v1/sessions/${SID}/transcript?fresh=1`,
]

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  await createSessionRecord(SID, '', '', CWD, { title: 'Beds', initialProcessStatus: 'idle' })
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD))
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${SID}.jsonl`), LINES.map((l) => JSON.stringify(l)).join('\n') + '\n')
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  await fs.rm(CLAUDE_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the lines no chat draws reach only the raw read', () => {
  it.each(READS)('%s holds none of them', async (read) => {
    const body = await get(read)
    expect(asideKeys(body)).toEqual([])
    const text = JSON.stringify(body)
    // The read answered with the conversation, not with nothing.
    expect(text, `${read}: the rewrite`).toContain('ASIDE_REWRITE')
    for (const hidden of ['ASIDE_NOTE', HIDDEN_FROM_CHAT_MARK, 'ASIDE_HOOK', 'durationMs', 'output_style']) expect(text, `${read}: ${hidden}`).not.toContain(hidden)
  })

  it('the raw read holds none while the experiment is off (as shipped), and still gives each reply as written', async () => {
    await updateConfig({ experimental: { chat_hidden_parts: false } } as never)
    const body = await get(`/api/sessions/${SID}/history?raw=1&tail=50&turns=0`) as { messages: Array<{ role: string; text: string }> }
    expect(body.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(asideKeys(body)).toEqual([])
    expect(JSON.stringify(body)).not.toContain('ASIDE_NOTE')
  })

  it('with the experiment on, the raw read gives each beside the row after it, in the order written', async () => {
    await updateConfig({ experimental: { chat_hidden_parts: true } } as never)
    const body = await get(`/api/sessions/${SID}/history?raw=1&tail=50&turns=0`) as { messages: Array<{ role: string; text: string; asides?: Array<Record<string, unknown>> }> }
    const rows = body.messages.map((m) => [m.role, m.text.slice(0, 13), (m.asides ?? []).map((a) => `${a.who}:${a.kind}${a.after ? ':after' : ''}`)])
    expect(rows).toEqual([
      ['user', 'ASIDE_ASK how', []],
      // The reply the note sent back is no row of its own: its state lines and the note stand before the rewrite.
      ['assistant', 'ASIDE_REWRITE', ['engine:lines', 'walnut:note', 'engine:system:stop_hook_summary:after', 'engine:system:turn_duration:after']],
    ])
    const asides = body.messages[1]!.asides!
    // The count carries what each line holds: its own fields, and of a request's copy its size only.
    expect(asides[0]).toEqual({
      who: 'engine', kind: 'lines', text: 'attachment:output_style, api-request-blob', count: 2,
      lines: [
        { name: 'attachment:output_style', text: JSON.stringify({ attachment: { type: 'output_style', content: ATTACHED } }) },
        { name: 'api-request-blob', text: '', size: JSON.stringify({ type: 'api-request-blob', message: { role: 'user', content: 'a copy of the request' } }).length },
      ],
    })
    expect(JSON.stringify(asides[0])).not.toContain('a copy of the request')
    expect(asides[1]!.text).toBe(NOTE)
    expect(asides[2]!.text).toContain('ASIDE_HOOK check-reply')
    expect(asides[3]!.text).toContain('"durationMs":136000')
    // An open that brings its replies as written (`written=1`): the same answer, less the raw fields the page takes off.
    for (const open of ['tail=400&turns=10&loadingOk=1', 'source=streams&screen=1&tail=400&turns=10']) {
      const [brings, usual] = [await get(`/api/sessions/${SID}/history?${open}&raw=1&written=1`), await get(`/api/sessions/${SID}/history?${open}`)] as Array<{ messages: unknown[] }>
      expect(asideKeys(brings), open).toEqual(['$.messages[1].asides'])
      expect({ ...brings, messages: withoutAssistantRawText(brings!.messages) }, open).toEqual(usual)
    }
    // Every other read still holds none, by key or by word: what a state line holds reaches the raw read only.
    for (const read of READS) {
      const other = await get(read)
      expect(asideKeys(other), read).toEqual([])
      expect(JSON.stringify(other), read).not.toContain('ASIDE_NOTE')
      expect(JSON.stringify(other), read).not.toContain(ATTACHED)
    }
  })
})
