/**
 * Every send source the code names, read from src: each `*_SOURCE = '...'` constant anywhere, the
 * `source:` literals of every call that puts a line into a session (send-call-sites.ts), and each
 * `source: '...'` literal or `source ?? '...'` fallback in a file that sends or enqueues. A guard
 * that sweeps these covers a new sender by its existing (status-question-automated-send.test.ts).
 * Over-collecting is harmless: a string that is no source only adds one more case.
 */
import fs from 'node:fs'
import { SRC, callSites, walk } from './send-call-sites.js'

export function sendSourcesInSrc(): string[] {
  const found = new Set<string>()
  for (const site of callSites()) for (const s of site.sources) if (!s.startsWith('<')) found.add(s)
  for (const file of walk(SRC)) {
    const code = fs.readFileSync(file, 'utf8')
    for (const m of code.matchAll(/const [A-Z_]+_SOURCE\s*(?::\s*[A-Za-z]+\s*)?=\s*['"]([^'"]+)['"]/g)) found.add(m[1])
    if (!/\b(?:sendMessageToSession|deliverToSession|enqueueMessage)\(|EventNames\.SESSION_SEND\b/.test(code)) continue
    for (const m of code.matchAll(/\bsource:\s*['"]([^'"]+)['"]/g)) found.add(m[1])
    for (const m of code.matchAll(/\bsource\b[^,;\n]{0,60}?\?\?\s*['"]([^'"]+)['"]/g)) found.add(m[1])
  }
  return [...found].sort()
}
