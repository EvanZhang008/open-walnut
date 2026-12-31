/**
 * Cards stored by older code, each with a question that waits on him under its own id while the card's words are newer than the
 * message that asks it (they were never filed as one). A new question put on such a card, with no word of which, leaves the
 * waiting one as it is: no act of his ended it, so it is still a question, with its choices, and not turned into an answer
 * (thread-requests-write.ts keepWords reads what still waits, undecided.ts questionsOn). Made-up cards; a temp home on both stores.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-old-card-new-question'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { questionsOn } from '../../../src/core/org/undecided.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const OLD = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../fixtures/old-cards-question-waits.json'), 'utf8')) as Raw[]
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const asking = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((m: Raw) => m?.replies ?? []).filter((r: Raw) => r.askId && !r.acted)

afterAll(async () => {
  setAnswerBeforeAsk(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  it.each(OLD.map((f) => [f.threads[0].state, f] as const))('a card in %s whose question waits: a new question leaves it a question, with its choices', async (_state, file) => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    await fsp.writeFile(path.join(dir, `${file.taskId}.json`), JSON.stringify(file))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(file.taskId) }
    const id = file.threads[0].id, read = async () => (await readThreads(file.taskId)).threads.find((t) => t.id === id) as Raw
    const before = await read(), waited = questionsOn(before as never).map((r) => r.id)
    expect(waited.length).toBeGreaterThan(0)
    await patchThread(file.taskId, id, { state: 'needs', ask: 'Which bed gets the beans?', reply: 'Both beds are dug. I recommend the left one.', options: [{ label: 'Left' }, { label: 'Right' }], user_kind: 'user_own', user_kind_why: 'It is his garden.' } as never, `task:${file.taskId}` as never, { sid: file.threads[0].messages[0].sid } as never, { author: true })
    const after = await read(), open = asking(after)
    for (const rid of waited) expect(open.find((r) => r.id === rid), `${rid} still waits`).toMatchObject({ kind: 'ask' })
    expect(open.find((r) => r.askId === after.askId)).toMatchObject({ ask: 'Which bed gets the beans?' })
    expect(questionsOn(after as never).map((r) => r.id)).toEqual(expect.arrayContaining(waited))
  })
})
