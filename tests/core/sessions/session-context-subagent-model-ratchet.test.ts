/**
 * Every place that builds a Claude Code session's Walnut prompt passes the session's default subagent model, so the
 * prompt says what its env sets (session-context.ts, claude-session-settings.ts subagentModelEnv). 2026-12-20: the
 * line reached a start on the leader but not one a host judged (host-start-bundle.ts built the prompt without it).
 * A new call of buildSessionContext or composeSessionContext must pass `subagentModel` or be listed here with why.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')

/** Calls that build no Claude Code start's prompt, or build it for a start that sets no subagent model. */
const EXEMPT: Record<string, string> = {
  'src/providers/acp-session.ts': 'ACP engines have no Agent tool and get no subagent model',
  'src/web/server.ts': 'an ask a host replica launches while the leader is away: no engine split there',
  'src/web/routes/agent-memory-v1.ts': 'regenerates the memory folder blocks only, not a session prompt',
  'src/providers/claude-code-session.ts#handleStartSdk': 'the SDK engine start carries no subagent model env',
  'src/core/sessions/fresh-claude-start.ts': 'the start template a host runs itself while the Mac is away: it sets no subagent model env',
  'src/core/offline-merge/apply-session.ts': 'sessions a host started while the leader was away: no engine split there',
}

async function callsIn(rel: string): Promise<{ where: string; args: string }[]> {
  const text = await fs.readFile(path.join(ROOT, rel), 'utf8')
  const out: { where: string; args: string }[] = []
  for (const m of text.matchAll(/\b(?:buildSessionContext|composeSessionContext)\(/g)) {
    const before = text.slice(0, m.index)
    if (/(?:function|export async function)\s*$/.test(before.slice(-30))) continue
    // The call's own arguments: up to the matching close paren.
    let depth = 0, i = m.index! + m[0].length - 1
    for (; i < text.length; i++) { if (text[i] === '(') depth++; else if (text[i] === ')' && --depth === 0) break }
    // The enclosing function: a method, a function declaration or a named arrow, the nearest one before the call.
    const fn = [...before.matchAll(/(?:\basync\s+(?:function\s+)?(\w+)\s*\(|\bfunction\s+(\w+)\s*\(|(\w+)\s*[:=]\s*async\s*\()/g)].pop()
    const name = fn ? fn[1] ?? fn[2] ?? fn[3] : undefined
    out.push({ where: name ? `${rel}#${name}` : rel, args: text.slice(m.index, i + 1) })
  }
  return out
}

describe('session prompts name the default subagent model their start sets', () => {
  it('every builder of a Claude Code session prompt passes subagentModel, or is listed with why', async () => {
    const files = (await fs.readdir(path.join(ROOT, 'src'), { recursive: true }))
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('core/sessions/session-context.ts')).map((f) => path.join('src', f))
    const missing: string[] = []
    let seen = 0
    for (const rel of files) {
      for (const call of await callsIn(rel)) {
        seen++
        // A wrapper that hands its caller's opts on whole (session-channel/host-port.ts) passes it too.
        const forwards = /(?:\.\.\.opts\b|[,:]\s*opts\s*\)$)/.test(call.args)
        if (call.args.includes('subagentModel') || forwards || EXEMPT[call.where] || EXEMPT[rel]) continue
        missing.push(`${call.where}: ${call.args.slice(0, 120)}`)
      }
    }
    expect(seen).toBeGreaterThan(5)
    expect(missing).toEqual([])
  })
})
