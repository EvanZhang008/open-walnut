/**
 * Every way the thread check tells a node what it found goes through one decision: the finding names
 * only cards open as themselves now (src/core/org/thread-audit-stands.ts standing).
 *
 * 2026-11-30, real use: a note built while two cards were open waited eleven hours in a queue and
 * reached the node after it had merged them; it told the node to merge a thread into its own
 * merged-away id. The ways a note is made are enumerated from src/ here (the note's text, the send
 * under the check's source, the riding line under its key, the calls of `tell`), so a new way that
 * skips the decision fails this test until it goes through it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')

function tsFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...tsFiles(p))
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

/** Each line of src/ that matches `re` (comments left out), as "file function". */
function sites(re: RegExp): string[] {
  const out: string[] = []
  for (const f of tsFiles('src')) {
    const lines = read(f).split('\n')
    lines.forEach((l, i) => {
      if (!re.test(l) || /^\s*(\/\/|\*|\/\*)/.test(l)) return
      let fn = '(top level)'
      for (let j = i; j >= 0; j--) {
        const m = /(?:^|\s)function\s+(\w+)\s*[(<]/.exec(lines[j]!)
        if (m) { fn = m[1]!; break }
      }
      out.push(`${f} ${fn}`)
    })
  }
  return [...new Set(out)].sort()
}

/** The body of a function: from its `function <name>(` to the next top-level declaration. */
function bodyOf(file: string, fn: string): string {
  const src = read(file)
  const at = src.indexOf(`function ${fn}(`)
  expect(at, `${fn} in ${file}`).toBeGreaterThan(-1)
  const next = src.slice(at + 1).search(/\n(?:export |async |function |const |let |\/\*\*)/)
  return next < 0 ? src.slice(at) : src.slice(at, at + 1 + next)
}

const TELL = 'src/core/org/thread-audit-tell.ts tell'

describe('every note of the thread check is built from findings that stand now', () => {
  it('the note\'s text, its send under the check\'s source and its riding line are made in one place: tell', () => {
    expect(sites(/\bauditNote\(/).filter((s) => !s.endsWith(' auditNote'))).toEqual([TELL])
    expect(sites(/\bauditMessage\(/).filter((s) => !s.endsWith(' auditMessage'))).toEqual([TELL])
    // A send under the check's own source, wherever it is written.
    const sends = tsFiles('src').filter((f) => /sendMessageToSession\([^;]*THREAD_AUDIT_SOURCE/s.test(read(f).replace(/\/\/.*$/gm, '')))
    expect(sends).toEqual(['src/core/org/thread-audit-tell.ts'])
    expect(sites(/\brideLine\([^)]*RIDE_KEY/)).toEqual([TELL])
  })

  it('tell takes only Standing findings, and only the decision makes them', () => {
    expect(read('src/core/org/thread-audit-tell.ts')).toMatch(/export async function tell\(task: Task, findings: Standing, mode: TellMode\)/)
    const casts = tsFiles('src').filter((f) => /as (unknown as )?Standing\b/.test(read(f)))
    expect(casts).toEqual(['src/core/org/thread-audit-stands.ts'])
  })

  // Each caller of tell, and how its findings reach it.
  const TELLERS: Record<string, string> = {
    // A pass: found is filtered by standing, its notes on their way are reviewed first, and what it tells is passed through standing again.
    'src/core/org/thread-audit.ts auditNode': 'standing',
  }

  it('every caller of tell is listed, passes its findings through standing, and reviews the notes on their way first', () => {
    const callers = sites(/(?<![.\w])tell\(task,/)
    expect(callers).toEqual(Object.keys(TELLERS).sort())
    for (const c of callers) {
      const [file, fn] = c.split(' ')
      const body = bodyOf(file!, fn!)
      expect(body, c).toMatch(/tell\(task, standing\(/)
      expect(body.indexOf('reviewNotes('), c).toBeGreaterThan(-1)
      expect(body.indexOf('reviewNotes('), c).toBeLessThan(body.indexOf('tell(task,'))
    }
  })

  it('a review between passes tells nothing itself: what still stands waits for the next pass', () => {
    const body = bodyOf('src/core/org/thread-audit-outstanding.ts', 'reviewNode')
    expect(body).toContain('reviewNotes(')
    expect(body).not.toMatch(/(?<![.\w])tell\(/)
    expect(body).toContain('auditSoonUnchecked(')
  })

  it('every way into a review asks the check\'s own switch first: off leaves the notes on their way alone', () => {
    const src = read('src/core/org/thread-audit-outstanding.ts')
    for (const fn of ['loadNotes', 'forgetSent', 'reviewNode']) expect(bodyOf('src/core/org/thread-audit-outstanding.ts', fn), fn).toContain('await checkOn()')
    expect(bodyOf('src/core/org/thread-audit-outstanding.ts', 'checkOn')).toMatch(/threadAuditOn\(\)\) && \(await isOrgEnabled\(\)\)/)
    // A row on its way to the host is never read as read.
    expect(bodyOf('src/core/org/thread-audit-outstanding.ts', 'takeBackSent')).toMatch(/if \(await rowOnTheWay\(sent\.qm\)\) return 'moving'/)
    expect(src).not.toMatch(/'gone'/)
  })

  it('every note a pass sends or rides is kept with its findings, so it can be reviewed while on its way', () => {
    const body = bodyOf('src/core/org/thread-audit.ts', 'auditNode')
    expect(body).toMatch(/settled\.node\.sent = withSent\(prior\.sent, \{ sid: sent\.sid, qm: sent\.qm, at, findings: told \}\)/)
    expect(body).toMatch(/settled\.node\.ride = \{ sid: sent\.sid, keys: told\.map.*, findings: told \};/)
    expect(body).toContain('noteState(taskId, settled.node)')
  })
})
