/**
 * Every model call Walnut makes on its own reads a refusal and asks another model (2026-12-10 audit: a
 * one-shot label call the safety classifier stopped went on on the same model; micro-Claude had no
 * fallback at all). Counted from the source, so a new member of the class fails here:
 *   - a reader of a `claude -p` stream's lines (it calls parseClaudeJsonlLine) also reads each line for a
 *     refusal (refusalOfStreamLine, or the adapter's refusalOfLine), so its caller can ask the next family;
 *   - the micro-Claude runners are called only by micro-claude.ts, whose chain asks the next family;
 *   - a one-shot `claude` is started (startOneShot) only by these readers;
 *   - an adapter is called directly only by model.ts (sendMessage's fallback) or a path listed with why.
 * Sessions are not here: a refused session turn is the safeguard switch's (core/sessions/safeguard-switch.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../../src')
function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}
const all = files(SRC).map((p) => ({ rel: path.relative(path.resolve(SRC, '..'), p), text: fs.readFileSync(p, 'utf8') }))

/** Direct adapter calls that are not a model answer anyone reads, with why. */
const DIRECT_ADAPTER_CALLS: Record<string, string> = {
  'src/model/model.ts': 'sendMessage itself: its refusal fallback (refusal-fallback.ts)',
  'src/web/routes/config.ts': 'the provider connection test: a one-token "Respond with OK" call, whose answer only proves the provider answers',
  'src/core/plugins/server-api.ts': "wraps a plugin's provider as an adapter: its calls go through sendMessage",
}

describe('every Walnut model call reads a refusal and asks another model', () => {
  it('every reader of a claude stream reads each line for a refusal', () => {
    const readers = all.filter((f) => f.text.includes('parseClaudeJsonlLine(') && !f.rel.endsWith('claude-stream-parser.ts'))
    expect(readers.map((f) => f.rel).sort()).toEqual([
      'src/model/providers/adapter-claude-cli.ts', 'src/providers/inline-subagent.ts', 'src/providers/micro-claude-warm.ts',
    ])
    for (const f of readers) expect(/refusalOfStreamLine\(|refusalOfLine\(/.test(f.text), `${f.rel} reads a claude stream but no refusal`).toBe(true)
  })

  it('the micro-Claude runners are called only through micro-claude.ts, which asks the next family', () => {
    const callers = all.filter((f) => /\brunInlineSubagent\(|\brunWarmMicroClaude\(/.test(f.text.replace(/export async function run(InlineSubagent|WarmMicroClaude)\(/g, '')))
    expect(callers.map((f) => f.rel).sort()).toEqual(['src/providers/micro-claude.ts'])
    expect(all.find((f) => f.rel === 'src/providers/micro-claude.ts')!.text).toContain('pickFallbackModel(')
  })

  it('a one-shot claude is started only by a reader that reads its refusals', () => {
    const starters = all.filter((f) => /\bstartOneShot\(/.test(f.text) && !f.rel.endsWith('oneshot-client.ts')).map((f) => f.rel).sort()
    expect(starters).toEqual(['src/model/providers/adapter-claude-cli.ts', 'src/providers/inline-subagent.ts', 'src/providers/micro-claude-warm.ts'])
  })

  it('an adapter is called directly only by sendMessage or a listed path', () => {
    const direct = all.filter((f) => !f.rel.startsWith('src/model/providers/') && /\w*[aA]dapter\w*(\([^)]*\))?\.sendMessage(Stream)?\(/.test(f.text)).map((f) => f.rel).sort()
    expect(direct).toEqual(Object.keys(DIRECT_ADAPTER_CALLS).sort())
  })
})
