/**
 * A browser spec that changes what its mocked history answers waits for the new rows only after
 * something the page reads history on.
 *
 * The bug (2026-12-15, single-timeline-fault-injection.spec.ts FAULT C, red on main CI and green on
 * clouddev): the test rewrote its mocked history, injected a compaction's notice and waited for the
 * rewritten rows. A compaction's notice reads nothing (SessionChatHistory.tsx reads on a
 * system-event only for a retry, `replacesMsgId`). The rows came on clouddev only because the open's
 * own second read (useSessionHistory Phase 2, the whole history after the first screen) went out
 * half a second after the rewrite; on CI it had already answered, and nothing read again.
 *
 * The scan, over tests/e2e/browser: a `let` the file's history route handler reads (`page.route` on
 * a `history` URL), assigned again later in the file (a flip), and the text from that assignment
 * to the next `expect(`. That text must hold a read the product makes: a turn's end
 * (`session:result`, `session:batch-completed`), an error (`session:error`), a reconnect
 * (`_ws:reconnected`), a retry notice (`replacesMsgId`), a turn's first model output
 * (`session:text-delta`, `session:thinking-delta`, `session:tool-use`, `session:permission-request`:
 * turn-prompt-refetch.ts), or the page's own navigation or a person's action (a click, a key, a
 * reload). A flip that is not a change of the rows, or whose read is one the product makes on a
 * clock, is listed in KEPT with why; an entry that matches no site fails.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '../..')
const DIR = path.join(REPO, 'tests/e2e/browser')

const STALE_RETRY = 'the history is stale on purpose: its banner\'s retry reads by itself on a clock (useSessionHistory, window.__staleRetryMs), which is the behavior under test'
const HELD = 'holds and lets go the read the real session\'s turn end makes; it changes no row'
/** `file|trimmed flip line` and why its read is not one the scan can see. */
const KEPT: Record<string, string> = {
  'tests/e2e/browser/chat-open-kept-slot.spec.ts|firstScreenAt = 0': 'a time the route records, not the rows it answers; the open that follows is the read',
  'tests/e2e/browser/stale-history-reconnect.spec.ts|sshDown = false;': STALE_RETRY,
  'tests/e2e/browser/stale-history-reconnect.spec.ts|hostBack = true': STALE_RETRY,
  'tests/e2e/browser/stale-history-reconnect.spec.ts|down = false': STALE_RETRY,
  'tests/e2e/browser/stream-final-render-parity-real.spec.ts|holding = true;': HELD,
  'tests/e2e/browser/stream-final-render-parity-real.spec.ts|holding = false;': HELD,
}

/** What makes the page read history (see the header). */
const READS = /['"](?:session:(?:result|batch-completed|error|text-delta|thinking-delta|tool-use|permission-request))['"]|_ws:reconnected|replacesMsgId|\.(?:click|dblclick|goto|reload|press|fill|type|tap)\(/

/** Each flip of a history mock in `src` with no read before the next expect: its trimmed line. */
export function unreadFlips(src: string): string[] {
  const out: string[] = []
  const routes = /page\.route\(\s*[`'"][^`'"]*history[^`'"]*[`'"]\s*,\s*async\s*\([^)]*\)\s*=>\s*\{/g
  for (const m of src.matchAll(routes)) {
    const at = m.index! + m[0].length
    // The handler's body: to its closing brace.
    let depth = 1
    let end = at
    for (; end < src.length && depth > 0; end++) {
      if (src[end] === '{') depth++
      else if (src[end] === '}') depth--
    }
    const body = src.slice(at, end)
    const flags = [...src.slice(0, m.index).matchAll(/\blet\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:false|true|0|null|\[\])/g)]
      .map((f) => f[1]!)
      .filter((name) => new RegExp(String.raw`\b${name}\b`).test(body))
    for (const name of new Set(flags)) {
      for (const flip of src.slice(end).matchAll(new RegExp(String.raw`\n[ \t]*(${name}\s*=(?!=)[^\n]*)`, 'g'))) {
        const from = end + flip.index! + flip[0].length
        const next = src.slice(from).search(/\bexpect(?:\.poll)?\(/)
        const between = src.slice(from, next < 0 ? undefined : from + next)
        if (!READS.test(between)) out.push(flip[1]!.trim())
      }
    }
  }
  return out
}

function specFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...specFiles(full))
    else if (/\.(ts|mts)$/.test(e.name)) out.push(full)
  }
  return out.sort()
}

describe('a spec waits for rewritten history only after something reads it', () => {
  it('the scan finds the shape that failed, and passes the shape that drives a read', () => {
    const route = [
      'let compactedNow = false',
      "await page.route(`**/api/sessions/${SID}/history**`, async (route) => {",
      '  return route.fulfill({ json: { messages: compactedNow ? compacted : long } })',
      '})',
    ]
    const old = [...route,
      'compactedNow = historyFirst',
      "await injectEvent(page, 'session:system-event', { sessionId: SID, variant: 'compact', message: 'Context compacted' })",
      "if (historyFirst) await expect(history).toContainText('Summary')",
    ].join('\n')
    expect(unreadFlips(old)).toEqual(['compactedNow = historyFirst'])
    const fixed = [...route,
      'compactedNow = historyFirst',
      "await injectEvent(page, 'session:system-event', { sessionId: SID, variant: 'compact', message: 'Context compacted' })",
      "await injectEvent(page, 'session:thinking-delta', { sessionId: SID, delta: 'Reading.', msgId: 'm1' })",
      "await expect(history).toContainText('Summary')",
      'compactedNow = true',
      "await injectEvent(page, 'session:result', { sessionId: SID })",
      "await expect(history).toContainText('Summary')",
    ].join('\n')
    expect(unreadFlips(fixed)).toEqual([])
  })

  const sites: string[] = []
  for (const file of specFiles(DIR)) {
    const rel = path.relative(REPO, file).split(path.sep).join('/')
    for (const line of unreadFlips(fs.readFileSync(file, 'utf8'))) sites.push(`${rel}|${line}`)
  }

  it('every flip of a history mock is followed by a read the page makes', () => {
    expect(sites.filter((s) => !KEPT[s]), 'drive the event the page reads history on (a turn\'s start or end, a reconnect), or list it with why').toEqual([])
  })

  it('the list holds only flips still there', () => {
    expect(Object.keys(KEPT).filter((k) => !sites.includes(k)), 'gone: drop it from the list').toEqual([])
  })
})
