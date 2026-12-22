/**
 * A short call to a model that thinks by default has its thinking turned off (src/model/model.ts:
 * a title or a one-line summary has no use for it and once spent its whole budget thinking). A call
 * whose answer is a JUDGEMENT must keep it: 2026-11-30, the fast reads that judge a card went to the
 * direct API with 1024 tokens, lost their thinking, and the same prompt on the same cards read wrong
 * 86 times in 130 against 2 with it. Seven right cards of a lead were refused in a row.
 *
 * So every file that sends the model a short call (a literal maxTokens at or under the threshold)
 * is listed here with what its answer is. A new one fails this test until its author decides: an
 * answer that judges goes through callFastModel (fast-model-call.ts, which keeps thinking on every
 * route) or passes keepThinking: true; a title or a line of text is listed below.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..', '..')
const SRC = join(ROOT, 'src')
/** model.ts MIN_THINKING_BUDGET: at or under it a call to a model that thinks by default is told not to. */
const THRESHOLD = 1024

/** Short calls whose answer needs no thinking, by file: what the answer is. */
const SHORT_NO_THINKING: Record<string, string> = {
  'src/core/approvals/summary.ts': 'one line saying what an approval is for',
  'src/core/conversation-title.ts': 'a title',
  'src/core/fork-title.ts': 'a label of a few words',
  'src/core/hosts/host-learning.ts': 'a short note of what a host taught',
  'src/core/outbound/sensitive-hold.ts': 'a yes or no on an outward text, read before this rule existed',
  'src/core/private-tasks/privacy-judge.ts': 'a yes or no on a task title, read before this rule existed',
  'src/core/project-summary.ts': 'a summary of a few lines',
  'src/core/quick-task-parse.ts': 'the fields of a task typed in one line',
  'src/core/session-commit.ts': 'a commit message',
  'src/core/session-organize.ts': 'a category name',
  'src/core/session-title-backend.ts': 'a title',
  'src/core/sessions/unclear-ask.ts': 'a yes or no on a question, read before this rule existed',
  'src/core/sessions/voice-ack.ts': 'one sentence heard while the session starts',
  'src/core/task-ledger-desc.ts': 'one sentence',
  'src/web/routes/config.ts': 'a one-token ping that tests a provider',
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return tsFiles(path)
    return name.endsWith('.ts') ? [path] : []
  })
}

/** The literal maxTokens values of a file that calls the model. */
function shortCalls(source: string): number[] {
  if (!source.includes('sendMessage(')) return []
  return [...source.matchAll(/maxTokens:\s*(\d[\d_]*)/g)].map((m) => Number(m[1]!.replace(/_/g, ''))).filter((n) => n <= THRESHOLD)
}

describe('a short model call says whether its answer needs thinking', () => {
  const found = tsFiles(SRC)
    .map((path) => ({ file: relative(ROOT, path), source: readFileSync(path, 'utf8') }))
    .filter((f) => shortCalls(f.source).length > 0 && !/keepThinking:\s*true/.test(f.source))
    .map((f) => f.file)
    .sort()

  it('the threshold here is model.ts\'s own', () => {
    expect(readFileSync(join(SRC, 'model', 'model.ts'), 'utf8')).toMatch(new RegExp(`const MIN_THINKING_BUDGET = ${THRESHOLD};`))
  })

  it('every file with a short call is listed, and the list names no file without one', () => {
    expect(found, 'a new short model call: an answer that judges goes through callFastModel or passes keepThinking: true; a title or a line of text is listed in SHORT_NO_THINKING').toEqual(Object.keys(SHORT_NO_THINKING).sort())
  })

  it('the fast read, which every judge of a card goes through, keeps thinking', () => {
    const fast = readFileSync(join(SRC, 'core', 'fast-model-call.ts'), 'utf8')
    expect(fast).toMatch(/config: \{ maxTokens, keepThinking: true, \.\.\.pick \}/)
    // Its thinking counts in the cap, so no read gets a cap its thinking alone can spend (2026-12-17:
    // at 1024 a card check of sixteen pairs was cut every time, its last pairs unjudged).
    expect(fast).toMatch(/const maxTokens = Math\.max\(c\.maxTokens \?\? 0, FAST_READ_MIN_TOKENS\);/)
    expect(Number(/export const FAST_READ_MIN_TOKENS = (\d+);/.exec(fast)?.[1])).toBeGreaterThanOrEqual(2 * THRESHOLD)
    // Thinking kept under a cap of the caller's own choosing would go round that floor: only the fast read keeps it.
    const keepers = tsFiles(SRC).filter((path) => /keepThinking:\s*true/.test(readFileSync(path, 'utf8'))).map((path) => relative(ROOT, path)).sort()
    expect(keepers, 'a call that keeps the model thinking goes through callFastModel, which gives it room to think and logs an answer cut at its cap').toEqual(['src/core/fast-model-call.ts'])
    // No judge of a card or a thread calls the model on its own: each goes through the fast read.
    const direct = tsFiles(join(SRC, 'core', 'org'))
      .filter((path) => /\bsendMessage\(/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(ROOT, path)).sort()
    expect(direct).toEqual(['src/core/org/avatars/avatar-store.ts', 'src/core/org/reflection/judge.ts'])
  })
})
