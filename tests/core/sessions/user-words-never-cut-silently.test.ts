/**
 * No text a session reads about the user's messages shortens them without saying so.
 *
 * 2026-12-23: a readback that ended a pasted design after 160 characters with "..." read as the whole
 * message, so the session never opened the original. Every builder that turns his recorded messages into
 * text is found in the source here: a new one fails until it is listed with a call, and a listed one
 * fails when it drops characters without the note of a cut (user-words-readback.ts cutWords).
 * The second half: every engine a session can run on has a way to get his words back.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as model from '../../../src/core/sessions/user-asks-model.js'
import * as words from '../../../src/core/sessions/user-words-readback.js'
import type { UserAsk, UserAsksFile } from '../../../src/core/sessions/user-asks-model.js'
import { ENGINE_REGISTRY } from '../../../src/core/agents/engine-registry.js'
import { compactOpenItemsHooks } from '../../../src/providers/compact-open-items-hook.js'
import { ifsOn } from '../../helpers/source-calls.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const NOW = Date.parse('2026-12-23T00:45:00Z')
const KEY = 'the console still reads the old store'
const LONG = `${'start of the plan. '.repeat(20)}${KEY}. ${'rest of the plan. '.repeat(1_000)}`
const ask: UserAsk = { id: 'ua-0001', at: '2026-12-22T23:54:00.000Z', text: LONG.slice(0, 15_000), via: 'chat', state: 'open', owedAt: '2026-12-23T00:00:00.000Z' }
const file: UserAsksFile = { version: 1, taskId: 't1', asks: [ask] }

/** Every exported function that turns his messages into text, and how to call it. */
const BUILDERS: Record<string, () => string> = {
  owedQuestionBlock: () => model.owedQuestionBlock([ask], NOW),
  owedReadback: () => model.owedReadback([ask], NOW),
  owedStopReason: () => model.owedStopReason([ask], NOW),
  owedWakeBody: () => model.owedWakeBody([ask], NOW),
  wordsBlock: () => words.wordsBlock(ask),
  wordsReadback: () => words.wordsReadback(file).parts.join('\n'),
  wordsReadbackText: () => words.wordsReadbackText(file),
  wordsForMainHook: () => words.wordsForMainHook(file, 4_500).text,
  readWords: () => words.readWords(file, 'all'),
}
/** Texts no session acts on as his message. */
const NOT_READ_AS_HIS_WORDS: Record<string, string> = {
  personWordsText: 'the search index of the task, never shown as a message',
}

function textBuildersIn(src: string): string[] {
  return [...src.matchAll(/^export function (\w+)\(([\s\S]*?)\): ([^\n]*) \{$/gm)]
    .filter((m) => /UserAsk(sFile)?\b/.test(m[2]) && /\bstring\b(?!\[\])|WordsReadback/.test(m[3]) && !/Pick</.test(m[2]))
    .map((m) => m[1])
}

describe('his words are never cut silently', () => {
  it('every builder of a text about his messages is listed here', () => {
    const found = ['src/core/sessions/user-asks-model.ts', 'src/core/sessions/user-words-readback.ts'].flatMap((f) => textBuildersIn(read(f)))
    expect(found.length).toBeGreaterThan(7)
    expect(found.filter((n) => !BUILDERS[n] && !NOT_READ_AS_HIS_WORDS[n])).toEqual([])
  })

  it.each(Object.entries(BUILDERS))('%s says what it left out and how to read it', (_name, build) => {
    const text = build()
    expect(text).toContain('start of the plan.')
    expect(text).toMatch(/Walnut cut \d+ characters here: read the message whole/)
    expect(text).toContain(words.readWholeCall(ask.id))
  })

  it('the files that hold his recorded messages never shorten one on their own', () => {
    const dir = (d: string): string[] => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? dir(`${d}/${e.name}`) : /\.ts$/.test(e.name) ? [`${d}/${e.name}`] : [])
    const readers = dir('src').filter((f) => /\buser-asks(-model|-threads)?\.js/.test(read(f)))
    expect(readers.length).toBeGreaterThan(10)
    // The filing itself records what it left out (`cut`); search keeps a document of its own.
    const own = readers.filter((f) => !/user-asks-model\.ts$/.test(f))
    const cuts = own.flatMap((f) => read(f).split('\n').filter((l) => /\.text(\)|\.trim\(\)|\.replace\([^)]*\))*\.slice\(0/.test(l)).map((l) => `${f}: ${l.trim()}`))
    // Not his words shown to a session: a comparison key, and a session's own reply.
    const fine = [/user-spoke\.ts: const opening = /, /reflection\/pipeline\.ts: .*session_quote: answer\.text/]
    expect(cuts.filter((c) => !fine.some((r) => r.test(c)))).toEqual([])
  })
})

describe('a quote of his words with no record id', () => {
  it('a hand-off to another engine carries a pasted design whole, and a longer one says what is missing', async () => {
    const { owedLine } = await import('../../../src/core/sessions/engine-switch-context.js')
    expect(await owedLine(LONG.slice(0, 2_050), false)).toContain(LONG.slice(0, 2_050))
    expect(await owedLine(LONG, false)).toMatch(/Walnut left out the last \d+ characters of this message/)
  })
})

describe('every engine gets his words back after a compaction', () => {
  it('a native engine by hooks of their own; every other one by the next message, once its compaction is recorded', () => {
    const hooks = JSON.stringify(compactOpenItemsHooks({})).replace(/\\/g, '')
    for (let i = 1; i <= words.WORDS_HOOK_PARTS; i++) expect(hooks).toContain(`"words_part":${i},"words_of":${words.WORDS_HOOK_PARTS}`)
    const acp = read('src/providers/acp-session.ts')
    const kinds = new Set([...ENGINE_REGISTRY.values()].map((e) => e.runtimeKind))
    // A third kind of runtime needs a path of its own: add it, and its test, here.
    expect([...kinds].sort()).toEqual(['acp', 'native'])
    expect(acp).toMatch(/isCompactionUpdate\(update\)[^\n]*noteCompaction/)
    expect(acp).toMatch(/saysCompacted\([^\n]*noteCompaction/)
    // Each fall of the context in use, whatever it is compared with, notes one.
    const falls = ifsOn(acp, 'contextFell')
    expect(falls).toHaveLength(2)
    for (const then of falls) expect(then).toMatch(/this\.noteCompaction\(/)
  })
})
