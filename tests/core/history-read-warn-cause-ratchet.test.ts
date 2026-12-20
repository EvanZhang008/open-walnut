/**
 * A warn about a failed history read carries the failure's own words.
 *
 * The logger folds the repeats of one outage into one told line (src/logging/outage-repeat.ts):
 * a host's link down, a name that will not resolve, the remote history storage unable to get
 * its credentials. It can tell a repeat only by the line's cause fields (`error`, `reason`,
 * ...). 2026-12-20: the storage's credentials expired, and a sweep over saved sessions read the
 * tails of 41 over-ceiling transcripts only the storage held. The reader's and the server's
 * warns carried the error and were folded; "history tail of an over-ceiling transcript could
 * not be read" carried only the session and the size, so each one was news, and the log-spike
 * alarm rang on it.
 *
 * So every warn or error about a failed read on the history read path names its cause in one
 * of the fields the fold reads. A line that has no cause to carry is listed with why.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')

/** The history read path: the transcript readers, the history cache and the remote tier. */
function historyReadFiles(): string[] {
  const dirs: Array<[string, RegExp]> = [
    ['src/core', /^(session-history.*|session-file-reader|history-.*|daemon-file-reader)\.ts$/],
    ['src/core/history-remote', /\.ts$/],
    ['src/providers', /^transcript-.*\.ts$/],
  ]
  const out: string[] = []
  for (const [dir, re] of dirs) {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) if (re.test(name)) out.push(path.join(dir, name))
  }
  return out
}

/** Warns of a failure that has no error of its own to carry, each with why. */
const NO_CAUSE_TO_CARRY: Record<string, string> = {}

/** The fields outage-repeat.ts reads a cause from (CAUSE_FIELDS), or a spread of fields built elsewhere. */
const CARRIES_CAUSE = /\b(?:error|err|reason|cause|detail)\b\s*[:,}]|\.\.\.\s*[\w.]*(?:[Ff]ields|[Ee]rr|[Cc]ause)\b/

const FAILURE_WORDS = /could not|couldn't|failed|failure|cannot|unreadable/i

/** Each warn/error call in `text` about a failure: its message and its argument list. */
function failureWarns(text: string): Array<{ message: string; args: string; line: number }> {
  const out: Array<{ message: string; args: string; line: number }> = []
  const head = /log\.\w+(?:\.(?:warn|error)|\[[^\]\n]+\])\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*?)\1/g
  for (const m of text.matchAll(head)) {
    if (!FAILURE_WORDS.test(m[2])) continue
    // The call's own paren: the one right before the message (a computed level has parens of its own).
    const open = m.index! + m[0].search(/\(\s*['"`]/)
    let depth = 0
    let end = open
    for (; end < text.length; end++) {
      if (text[end] === '(') depth++
      else if (text[end] === ')' && --depth === 0) break
    }
    out.push({ message: m[2], args: text.slice(m.index! + m[0].length, end), line: text.slice(0, m.index).split('\n').length })
  }
  return out
}

describe('history read warns carry their cause', () => {
  it('scans the read path (the scan finds the lines it guards)', () => {
    const all = historyReadFiles().flatMap(f => failureWarns(fs.readFileSync(path.join(ROOT, f), 'utf8')).map(w => w.message))
    expect(all).toContain('history tail of an over-ceiling transcript could not be read')
    expect(all).toContain('JSONL read via daemon failed')
    expect(all).toContain('session history could not be read from remote storage')
  })

  it('every warn about a failed read names its cause in a field the outage fold reads', () => {
    const offenders: string[] = []
    const seen = new Set<string>()
    for (const f of historyReadFiles()) {
      for (const w of failureWarns(fs.readFileSync(path.join(ROOT, f), 'utf8'))) {
        seen.add(w.message)
        if (!CARRIES_CAUSE.test(w.args) && !(w.message in NO_CAUSE_TO_CARRY)) offenders.push(`${f}:${w.line} ${w.message}`)
      }
    }
    expect(offenders).toEqual([])
    expect(Object.keys(NO_CAUSE_TO_CARRY).filter(m => !seen.has(m))).toEqual([])
  })

  it('tells a warn that drops its cause from one that carries it', () => {
    const bad = `log.session.warn('history tail could not be read', {\n  sessionId, fileSize,\n})`
    const good = `log.session[level(err)]('JSONL read via daemon failed', { host, error: errMsg })`
    expect(failureWarns(bad).map(w => CARRIES_CAUSE.test(w.args))).toEqual([false])
    expect(failureWarns(good).map(w => CARRIES_CAUSE.test(w.args))).toEqual([true])
  })
})
