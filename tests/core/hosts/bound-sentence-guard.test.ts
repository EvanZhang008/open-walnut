/**
 * The silent-link browser spec accepts every sentence the read bound says when a host stops answering.
 * remote-read-bound.ts askTheLink answers a silent host one of several ways, depending on whether
 * the link was closed or kept (a link this Mac is still sending on is kept). The spec checked one
 * sentence, "Reconnecting to Cloud", and failed whenever the link was kept: 2026-12-15 and 12-16,
 * Nightly extra tests runs 49557435551 and 49703399401, cloud-host-silent-link.spec.ts:97 got
 * "Cloud is not answering" with linkKept: true. This reads each sentence askTheLink can build and
 * the spec's BOUND_SENTENCE, and names any sentence the spec would refuse. It covers askTheLink only,
 * the silent-host answer this spec waits for; the bound's other answers (a read past its ceiling) are not
 * what the spec drives.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const BOUND = path.join(ROOT, 'src/core/hosts/remote-read-bound.ts')
const SPEC = path.join(ROOT, 'tests/e2e/browser/cloud-host-silent-link.spec.ts')
const LABEL = 'Cloud'

/** The text of the function bound to `const askTheLink = ...`, up to its closing brace at the same indent. */
function askTheLinkBody(src: string): string {
  const start = src.search(/^( *)const askTheLink = /m)
  if (start < 0) throw new Error('askTheLink is not in remote-read-bound.ts')
  const indent = /^( *)/.exec(src.slice(start))![1]
  const end = src.indexOf(`\n${indent}}\n`, start)
  return src.slice(start, end)
}

/** The constructor's own sentence when it is given none (`message = \`Reconnecting to ${label}\``), with the host named LABEL. */
function defaultSentence(src: string): string {
  const m = /constructor\(public host: string, label: string, message = `([^`]*)`\)/.exec(src)
  if (!m) throw new Error('HostReconnectingError has no default sentence this reads')
  return m[1].replace(/\$\{label\}/g, LABEL)
}

/**
 * Each sentence a `new HostReconnectingError(host, name[, \`...\`])` in the text says, with the host named
 * LABEL. A construction this cannot read (a quoted string, a variable, a helper) fails the read, so a
 * new sentence is never skipped.
 */
function sentences(body: string, fallback: string): string[] {
  const out: string[] = []
  const all = body.match(/new HostReconnectingError\(/g)?.length ?? 0
  for (const m of body.matchAll(/new HostReconnectingError\(\s*host\s*,\s*(\w+)\s*(?:,\s*`([^`]*)`)?\s*\)/g)) {
    const [, nameVar, template] = m
    out.push(template === undefined ? fallback : template.replace(new RegExp(`\\$\\{${nameVar}\\}`, 'g'), LABEL))
  }
  if (out.length !== all) throw new Error(`askTheLink builds ${all} HostReconnectingError(s); ${out.length} read as host, name and a template: read the others here`)
  return out
}

function specPattern(): RegExp {
  const m = /^const BOUND_SENTENCE = \/(.+)\/(\w*)$/m.exec(fs.readFileSync(SPEC, 'utf8'))
  if (!m) throw new Error('cloud-host-silent-link.spec.ts has no `const BOUND_SENTENCE = /.../`')
  return new RegExp(m[1], m[2])
}

describe('the silent-link spec accepts every sentence of the read bound for a silent host', () => {
  it('finds the sentences: the closed link and the kept one', () => {
    const src = fs.readFileSync(BOUND, 'utf8')
    expect(sentences(askTheLinkBody(src), defaultSentence(src))).toEqual(expect.arrayContaining(['Reconnecting to Cloud', 'Cloud is not answering']))
  })

  it('BOUND_SENTENCE matches each of them', () => {
    const re = specPattern()
    const src = fs.readFileSync(BOUND, 'utf8')
    const refused = sentences(askTheLinkBody(src), defaultSentence(src)).filter((s) => !re.test(s))
    expect(refused).toEqual([])
  })

  it('names a sentence the spec would refuse', () => {
    const body = "  const askTheLink = async () => {\n    throw new HostReconnectingError(host, name, `${name} went quiet`)\n  }\n"
    expect(sentences(askTheLinkBody(body), 'Reconnecting to Cloud')).toEqual(['Cloud went quiet'])
    expect(/Reconnecting to Cloud|Cloud is not answering/.test('Cloud went quiet')).toBe(false)
    // One built another way is a failed read, never a skipped sentence.
    expect(() => sentences("throw new HostReconnectingError(host, name, 'quoted')", 'x')).toThrow(/1 HostReconnectingError/)
  })
})
