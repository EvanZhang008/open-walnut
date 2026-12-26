/**
 * scripts/leak-scan: the public leak scan for what Walnut publishes outside git (npm
 * tarballs, release assets, the site, Actions logs). Every rule here is an invented
 * neutral word; the real rule source is private and never in this repo.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { binaryHits, compileRules, loadRules, scanText, printableRuns, runOffset, slowOnLongRuns, termKey } from '../../scripts/leak-scan/core.mjs'
import { detachDmg, reapStale, scanPaths, sevenZip } from '../../scripts/leak-scan/leak-scan.mjs'
import { parseSource } from '../../scripts/leak-scan/build-rules.mjs'
import { timeBase } from '../helpers/wall-clock-cures.js'

const REPO = path.join(import.meta.dirname, '..', '..')
const CLI = path.join(REPO, 'scripts', 'leak-scan', 'leak-scan.mjs')
const BUILD = path.join(REPO, 'scripts', 'leak-scan', 'build-rules.mjs')

const SOURCE = [
  '# invented rules',
  'corp-email\tregex\t(?<=[a-z0-9._-])@acmecorp\\.example\\b',
  'host-scheme\tregex\t\\bbox-qz-[a-z0-9]',
  'demo-key\tregex-cs\t\\bQK_[A-Z0-9]{20}\\b\tPLACEHOLDER',
  'tool\tterm\tzorblax',
  'tool\tterm\tQuanta Fizzle',
  'account\tterm\t123456789012',
  'acronym\tterm-cs\tQXZ',
].join('\n')

const rules = () => loadRules(compileRules(parseSource(SOURCE)))
const labels = (text: string) => scanText(rules(), text).map((h) => h.label)

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'leak-scan-test-'))
}

function writeRules(dir: string): string {
  const src = path.join(dir, 'src.tsv')
  fs.writeFileSync(src, SOURCE)
  const out = path.join(dir, 'rules.json')
  execFileSync(process.execPath, [BUILD, src, '--out', out], { stdio: 'pipe' })
  return out
}

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}

describe('leak-scan rules', () => {
  it('keeps no term in the clear', () => {
    const json = JSON.stringify(compileRules(parseSource(SOURCE)))
    for (const word of ['zorblax', 'Quanta', 'Fizzle', '123456789012', 'QXZ']) expect(json).not.toContain(word)
  })

  it('matches a term on word boundaries, any case, whatever joins its words', () => {
    expect(labels('see ZORBLAX here')).toEqual(['tool'])
    expect(labels('/opt/zorblax/bin')).toEqual(['tool'])
    expect(labels('zorblax_sync and zorblax-cli')).toEqual(['tool', 'tool'])
    expect(labels('zorblaxer unzorblax')).toEqual([])
    for (const t of ['quanta fizzle', 'Quanta-Fizzle', 'quanta_fizzle', 'Quanta.Fizzle', 'quanta\n  fizzle']) {
      expect(labels(t)).toEqual(['tool'])
    }
    expect(labels('quantafizzle')).toEqual([])
    expect(labels('account 123456789012:role')).toEqual(['account'])
    expect(labels('1123456789012')).toEqual([])
  })

  it('matches a case-sensitive term only as written and never inside an identifier', () => {
    expect(labels('the QXZ build')).toEqual(['acronym'])
    expect(labels('the qxz build')).toEqual([])
    expect(labels('MAX_QXZ = 4')).toEqual([])
  })

  it('applies regex rules with their allow list', () => {
    expect(labels('mail jo.doe@acmecorp.example now')).toEqual(['corp-email'])
    expect(labels('ssh box-qz-01.example')).toEqual(['host-scheme'])
    expect(labels('key QK_ABCDEFGHIJ0123456789 set')).toEqual(['demo-key'])
    expect(labels('key QK_ABCDEFGHIJ0123456789 PLACEHOLDER')).toEqual([])
  })

  it('reports the offset and length of each hit', () => {
    const text = 'xx Quanta  Fizzle yy'
    const [h] = scanText(rules(), text)
    expect(text.slice(h.offset, h.offset + h.length)).toBe('Quanta  Fizzle')
  })

  it('handles Unicode and an empty text', () => {
    expect(labels('')).toEqual([])
    expect(labels('你好zorblax世界')).toEqual(['tool'])
  })

  it('refuses a malformed or empty rule set', () => {
    expect(() => loadRules({})).toThrow(/not a leak-scan rule set/)
    expect(() => loadRules({ version: 1, regex: [], terms: [] })).toThrow(/empty/)
    expect(() => compileRules([{ label: 'x', kind: 'regex', value: '(' }])).toThrow()
    expect(() => compileRules([{ label: 'x', kind: 'term', value: '--' }])).toThrow(/no letters/)
    expect(() => parseSource('justone')).toThrow(/line 1/)
    expect(termKey('A-b  C', false)).toBe('a b c')
  })

  it('maps a binary file to its long printable runs and back to byte offsets', () => {
    const buf = Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('zorblax'), Buffer.from([0]), Buffer.from('path/zorblax/x'), Buffer.from([0, 0])])
    const runs = printableRuns(buf)
    // the 7-byte run is below the minimum: a short run in binary data is noise
    expect(runs.text).toBe('path/zorblax/x')
    const [h] = scanText(rules(), runs.text)
    const at = runOffset(runs, h.offset)
    expect(buf.toString('latin1', at, at + 7)).toBe('zorblax')
  })

  it('sees a term through string escapes and inside identifiers', () => {
    expect(labels('"Hello\\nzorblax"')).toEqual(['tool'])
    expect(labels('{"body":"a\\u0020zorblax\\tok"}')).toEqual(['tool'])
    expect(labels('https://x.example/a%2Fzorblax')).toEqual(['tool'])
    expect(labels('const zorblaxClient = new HTTPZorblax(zorblax2)')).toEqual(['tool', 'tool', 'tool'])
    expect(labels('unzorblax zorblaxer')).toEqual([])
  })

  it('never reads a term out of an opaque id: a lower-case word of three or more letter and digit parts, or one that starts with digits', () => {
    // 2026-11-05: a test letter id (a base-36 timestamp, then a random suffix) split into
    // `mw`, `35` and a short term, in a public CI log. Ids like these fill every log.
    expect(labels('{"letterId":"lt-mw35zorblax-fdfa03"}')).toEqual([])
    expect(labels('task 1a2zorblax and 9zorblax7b')).toEqual([])
    // The same day a test hook's random base-36 suffix was digits, then a short term.
    expect(labels('{"hookIds":["test-hook-52zorblax"]} 2zorblax')).toEqual([])
    // Whole words, a term then digits, and camelCase keep matching.
    expect(labels('zorblax2 zorblax2026 zorblax')).toEqual(['tool', 'tool', 'tool'])
    expect(labels('lt-mw35-zorblax-fdfa03 mw35ZorblaxClient')).toEqual(['tool', 'tool'])
    // An id in capitals is no base-36 id: its parts still count.
    expect(labels('MW35ZORBLAX9')).toEqual(['tool'])
  })

  it('never reads a term out of a random mixed-case token, and still reads it out of identifiers', () => {
    // 2026-11-09, Leak audit 42556657534: an approval id (`apr-` plus nine random bytes in
    // base64url) split into `s`, `Kx`, `Ls`, a short term, `1`, `ET` in a public CI log.
    expect(labels('{"approvalId":"apr-sKxLsZorblax1ET"}')).toEqual([])
    expect(labels('tok qZorblaxW4mPa_x')).toEqual([])
    // Identifiers with word parts, a digit only at the end, or no case mix keep matching.
    expect(labels('getZorblaxById zorblaxV2Client HTTPZorblax2 fooZorblax7Bar')).toEqual(['tool', 'tool', 'tool', 'tool'])
    expect(labels('aZorblax b2ZorblaxCx')).toEqual(['tool', 'tool'])
  })

  it('keeps short C strings and UTF-8 runs of a binary, drops short noise', () => {
    // test data: two CJK characters (UTF-8, 6 bytes) then the term, so the run is 13 bytes
    const cjk = Buffer.from('\u4f60\u597dzorblax', 'utf8')
    const buf = Buffer.concat([Buffer.from([0]), Buffer.from('zorblax'), Buffer.from([0, 0x9f, 0x01]), Buffer.from('Quanta'), Buffer.from([0x01]), cjk, Buffer.from([0x02])])
    const runs = printableRuns(buf)
    expect(runs.parts).toEqual(['zorblax', cjk.toString('latin1')])
    expect(scanText(rules(), runs.text).map((h) => h.label)).toEqual(['tool', 'tool'])
  })

  it('never reads a phrase across two printable runs of a binary', () => {
    // A nightly's compressed bytes held a run ending in one word of a two-word term and the
    // next run starting with the other: a hit in all six files from bytes no string held.
    const split = Buffer.concat([Buffer.from([0]), Buffer.from('xxx Quanta'), Buffer.from([0x01, 0x9f]), Buffer.from('Fizzle yyy'), Buffer.from([0])])
    const runs = printableRuns(split)
    expect(runs.parts).toEqual(['xxx Quanta', 'Fizzle yyy'])
    expect(scanText(rules(), runs.text)).toEqual([])
    // the same phrase inside one run is still a hit, and a single word still is across runs
    const whole = printableRuns(Buffer.concat([Buffer.from([0]), Buffer.from('a Quanta-Fizzle b'), Buffer.from([0x01]), Buffer.from('zorblax!'), Buffer.from([0])]))
    expect(scanText(rules(), whole.text).map((h) => h.label)).toEqual(['tool', 'tool'])
  })

  it('counts a short word in a binary only inside a run of plain text', () => {
    // A three-letter term once stood in a 9-byte run of compressed noise in all six files of a build.
    const noise = Buffer.from([0x60, 0x09, 0x51, 0x58, 0x5a, 0xe2, 0x80, 0x94, 0x62])
    const buf = Buffer.concat([Buffer.from([0]), noise, Buffer.from([0x01])])
    const runs = printableRuns(buf)
    expect(runs.parts).toEqual([noise.toString('latin1')])
    expect(scanText(rules(), runs.text).map((h) => h.label)).toEqual(['acronym'])
    expect(binaryHits(rules(), runs)).toEqual([])
    // the same word in a string, and a longer term in a short run, still count
    const text = printableRuns(Buffer.concat([Buffer.from([0]), Buffer.from('the QXZ client failed to start'), Buffer.from([0]), Buffer.from('zorblax'), Buffer.from([0])]))
    expect(binaryHits(rules(), text).map((h) => h.label)).toEqual(['tool', 'acronym'])
  })

  it('counts a short two-word term in a binary by its letters, not the bytes between them', () => {
    // 2026-11-16: a two-word term of three letters and digits matched across the high bytes
    // between them, spanning 8 bytes of a short run of compressed data, in all six compiled
    // files of a stable: longer than CHANCE_WORD_MAX by its span, so the chance filter let it by.
    const pairRules = loadRules(compileRules(parseSource('pair\tterm\tq 7z\nip\tregex\t\\b10\\.\\d+\\.\\d+\\.\\d+')))
    const noise = Buffer.concat([Buffer.from('q', 'latin1'), Buffer.from([0xc3, 0x9e, 0xc2, 0xb0, 0xc3, 0xae]), Buffer.from('7z ;X', 'latin1')])
    const runs = printableRuns(Buffer.concat([Buffer.from([0x01]), noise, Buffer.from([0x01])]))
    const raw = scanText(pairRules, runs.text)
    expect(raw.map((h) => h.label)).toEqual(['pair'])
    expect(raw[0]!.length).toBeGreaterThan(5)
    expect(binaryHits(pairRules, runs)).toEqual([])
    // the same pair in a real string still counts, with a high byte between its words too
    const real = printableRuns(Buffer.concat([Buffer.from([0x01]), Buffer.from('the q\u00e9 7z settings were saved for this account', 'utf8'), Buffer.from([0x01])]))
    const realHits = binaryHits(pairRules, real)
    expect(realHits.map((h) => h.label)).toEqual(['pair'])
    expect(realHits[0]!.length).toBeGreaterThan(5)
    // a regex hit keeps its span: an address in a short C string of a binary still counts
    const ip = printableRuns(Buffer.concat([Buffer.from([0]), Buffer.from('10.0.0.1', 'latin1'), Buffer.from([0])]))
    expect(binaryHits(pairRules, ip).map((h) => h.label)).toEqual(['ip'])
  })

  it('counts a short word in a long run of random printable bytes only when it sits among words', () => {
    // 2026-10-31: a three-letter term stood inside a long run of random letters, digits and
    // punctuation in all six compiled files of a build. That run was 70% "plain" characters,
    // which the old guard read as text. Here a short term rides 500 such runs (seeded, so the
    // test is the same every time), each between control bytes, as compressed data holds them.
    const shortRules = loadRules(compileRules(parseSource('short\tterm\tqim')))
    let seed = 7
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n }
    const alphabet = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('')
    const noise = (n: number) => Array.from({ length: n }, () => alphabet[rand(alphabet.length)]).join('')
    const chunks: Buffer[] = []
    for (let i = 0; i < 500; i++) chunks.push(Buffer.from(`${noise(8 + rand(60))}}qim!${noise(8 + rand(60))}`, 'latin1'), Buffer.from([0x01, 0x9f]))
    const runs = printableRuns(Buffer.concat([Buffer.from([0x02]), ...chunks]))
    expect(scanText(shortRules, runs.text).length).toBeGreaterThanOrEqual(500)
    expect(binaryHits(shortRules, runs).length).toBeLessThanOrEqual(2)
    // the same word in a path, a message, a JSON value and minified code still counts
    const real = [
      '/Users/qim/work/app/src/index.ts',
      'failed to reach the qim host after 3 tries',
      '{"user":"qim","home":"/home/qim"}',
      'const n="qim-token";return e.get(n)||null',
    ]
    for (const s of real) {
      const text = printableRuns(Buffer.concat([Buffer.from([0x01]), Buffer.from(`${noise(30)}\u0001${s}`, 'latin1'), Buffer.from([0x01])]))
      expect(binaryHits(shortRules, text).length, s).toBeGreaterThan(0)
    }
  })

  it('refuses a term rule with a malformed hash', () => {
    const json = compileRules(parseSource(SOURCE))
    expect(() => loadRules({ ...json, terms: [{ label: 'x', h: 'zz', n: 1 }] })).toThrow(/malformed term rule/)
    expect(() => loadRules({ ...json, terms: [{ label: 'x', h: '00000000000000', n: 2 }] })).toThrow(/malformed term rule/)
  })

  it('refuses a regex that opens with a repeated class, which is quadratic on a long run', async () => {
    // the last one opens with a single class, so only timing it on a long run finds it
    for (const bad of ['[a-z0-9.]+@acmecorp\\.example', '\\w+\\.acmecorp', '([a-z]+)@x', '.*zorblax', '[a-z][a-z0-9]*\\.acmecorp']) {
      expect(() => compileRules([{ label: 'x', kind: 'regex', value: bad }])).toThrow(/repeated character class/)
      expect(() => loadRules({ version: 1, regex: [{ label: 'x', source: bad }], terms: [] })).toThrow(/repeated character class/)
    }
    // the same rule written from its literal, with the class in a lookbehind
    const r = loadRules(compileRules([{ label: 'corp-email', kind: 'regex', value: '(?<=[a-z0-9._-])@acmecorp\\.example\\b' }]))
    expect(scanText(r, 'mail jo.doe@acmecorp.example now').map((h) => h.label)).toEqual(['corp-email'])
    expect(scanText(r, 'mail @acmecorp.example now')).toEqual([])
    // Held against a run a tenth as long, timed on the same machine now: a linear scan takes about
    // 10 times as long, a quadratic one 100 times.
    const tenth = 'a'.repeat(40_000)
    const base = await timeBase(() => scanText(r, tenth))
    const t0 = performance.now()
    expect(scanText(r, 'a'.repeat(400_000))).toEqual([])
    expect(performance.now() - t0).toBeLessThan(30 * base)
  })

  it('judges a rule slow by the CPU it spends, never by a wall clock a busy machine stretches', () => {
    // 2026-12-21: at a load of 486 a push of main was refused for a rule that starts at a literal.
    // Every wall clock here jumps 200 ms on each read, as a process kept waiting for a CPU sees it.
    const realNow = performance.now.bind(performance)
    const realDate = Date.now
    let skew = 0
    performance.now = () => realNow() + (skew += 200)
    Date.now = () => realDate() + (skew += 200)
    try {
      expect(slowOnLongRuns(new RegExp(String.raw`\bABSK[A-Za-z0-9+/]{40,}={0,2}`, 'g'))).toBe(false)
      expect(() => loadRules(compileRules([{ label: 'cloud-key', kind: 'regex-cs', value: String.raw`\bABSK[A-Za-z0-9+/]{40,}={0,2}` }]))).not.toThrow()
      // a quadratic rule still spends the CPU, so it is still refused
      expect(slowOnLongRuns(new RegExp('[a-z][a-z0-9]*\\.acmecorp', 'gi'))).toBe(true)
    } finally {
      performance.now = realNow
      Date.now = realDate
    }
  })

  it('reads no wall clock in the scanner, so a busy machine changes no verdict', () => {
    // The class of the 2026-12-21 refusal: a scan that decides on elapsed wall time refuses a good
    // push when the machine is busy. A time a check needs comes from cpuClockMs() in core.mjs.
    const dir = path.join(REPO, 'scripts', 'leak-scan')
    const wall = /\bperformance\.now\s*\(|\bDate\.now\s*\(|\bprocess\.hrtime\b|\bnew Date\s*\(\s*\)/
    const reads = fs.readdirSync(dir).filter((f) => /\.(mjs|js|ts)$/.test(f)).flatMap((f) =>
      fs.readFileSync(path.join(dir, f), 'utf8').split('\n').flatMap((line, i) => (wall.test(line) ? [`${f}:${i + 1}  ${line.trim()}`] : [])))
    expect(reads).toEqual([])
  })

  it('gives the same hits for a word it has seen before, in any case and inside identifiers', () => {
    const r = rules()
    const text = 'zorblax x ZORBLAX zorblaxClient unzorblax Quanta Fizzle quanta zorblax the QXZ build QXZ'
    const first = scanText(r, text)
    expect(first.map((h) => h.label)).toEqual(['tool', 'tool', 'tool', 'tool', 'tool', 'acronym', 'acronym'])
    expect(scanText(r, text)).toEqual(first)
    expect(scanText(r, 'Quanta zorblax').map((h) => h.label)).toEqual(['tool'])
    // a remembered case-sensitive word still skips the end of an UPPER_SNAKE name
    const cs = 'QXZ MAX_QXZ QXZ MAX_QXZ'
    expect(scanText(r, cs).map((h) => h.offset)).toEqual([0, 12])
    expect(scanText(r, cs).map((h) => h.offset)).toEqual([0, 12])
    // a long word is not remembered, and still found
    const long = `a${'b'.repeat(80)}Zorblax`
    expect(scanText(r, long)).toEqual(scanText(r, long))
    expect(scanText(r, long).map((h) => [h.offset, h.length])).toEqual([[81, 7]])
  })

  it('scans a 40 MB text in reasonable time', async () => {
    const line = 'lorem ipsum dolor sit amet, consectetur 12345 '
    const big = `${line.repeat(900_000)}zorblax`
    // Held against the same scan of a tenth of the text, timed on the same machine now: the scan
    // grows with the text (about 10 times), never out of proportion to it.
    const tenth = `${line.repeat(90_000)}zorblax`
    const base = await timeBase(() => labels(tenth), 2)
    const t0 = performance.now()
    expect(labels(big)).toEqual(['tool'])
    expect(performance.now() - t0).toBeLessThan(30 * base)
  })
})

// The scanner itself only needs `unzip`; `zip` builds the fixture here, and a
// slim container may lack it (GitHub's ubuntu runner has it).
const hasZip = spawnSync('zip', ['-v'], { stdio: 'ignore' }).status === 0

describe('leak-scan CLI', () => {
  it.skipIf(!hasZip)('finds hits in files, binaries, tarballs and zips, and exits 1 (needs zip)', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      const tree = path.join(dir, 'pkg')
      fs.mkdirSync(path.join(tree, 'package', 'dist'), { recursive: true })
      fs.writeFileSync(path.join(tree, 'package', 'README.md'), 'clean text only\n')
      fs.writeFileSync(path.join(tree, 'package', 'dist', 'cli.js'), 'const host = "box-qz-7.internal"\n')
      fs.writeFileSync(path.join(tree, 'package', 'dist', 'walnut'), Buffer.concat([Buffer.alloc(64), Buffer.from('/home/runner/zorblax/build.ts'), Buffer.alloc(64)]))
      const tgz = path.join(dir, 'pkg-1.0.0.tgz')
      execFileSync('tar', ['-czf', tgz, '-C', tree, 'package'])
      const logs = path.join(dir, 'logs')
      fs.mkdirSync(logs)
      fs.writeFileSync(path.join(logs, '1_build.txt'), '2026-01-01T00:00:00Z mail jo@acmecorp.example\n')
      const zip = path.join(dir, 'run-logs.zip')
      execFileSync('zip', ['-qr', zip, 'logs'], { cwd: dir })
      const res = run(['--rules', r, tgz, zip])
      expect(res.code).toBe(1)
      expect(res.out).toMatch(/HIT host-scheme \S*pkg-1\.0\.0\.tgz!\/package\/dist\/cli\.js @\d+/)
      expect(res.out).toMatch(/HIT tool \S*pkg-1\.0\.0\.tgz!\/package\/dist\/walnut @\d+/)
      expect(res.out).toMatch(/HIT corp-email \S*run-logs\.zip!\/logs\/1_build\.txt/)
      expect(res.out).toMatch(/: 3 hits/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('scans file and directory names, and masks them in redacted output', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      const tree = path.join(dir, 'pkg')
      fs.mkdirSync(path.join(tree, 'package', 'zorblax'), { recursive: true })
      fs.writeFileSync(path.join(tree, 'package', 'zorblax', 'index.js'), 'export {}\n')
      const tgz = path.join(dir, 'p.tgz')
      execFileSync('tar', ['-czf', tgz, '-C', tree, 'package'])
      const red = run(['--rules', r, '--redact', tgz])
      expect(red.code).toBe(1)
      expect(red.out).toMatch(/HIT tool \S*p\.tgz!\/package\/\*{7} \(its name\)/)
      expect(red.out).not.toContain('zorblax')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prints only a count with --count-only', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      fs.writeFileSync(path.join(dir, 'comments.json'), '[{"body":"see Quanta Fizzle"}]')
      const res = run(['--rules', r, '--count-only', path.join(dir, 'comments.json')])
      expect(res.code).toBe(1)
      expect(res.out.trim().split('\n')).toEqual([expect.stringMatching(/^leak-scan: 1 files, \d+ bytes, 7 rules: 1 hits, 0 skipped$/)])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('finds a term across the 32 MB chunk boundary exactly once, at its byte offset', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      const at = 32 * 1024 * 1024 - 3
      const buf = Buffer.alloc(at + 64, 0x20)
      buf.write('zorblax', at, 'latin1')
      fs.writeFileSync(path.join(dir, 'big.txt'), buf)
      const res = run(['--rules', r, '--redact', path.join(dir, 'big.txt')])
      expect(res.code).toBe(1)
      expect(res.out.match(/HIT tool/g)).toHaveLength(1)
      expect(res.out).toContain(`@${at}`)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // 2026-12-26: 28 of about 6,000 CI browser reports read as leaks, every hit inside a screenshot's base64.
  it('reads no word out of an image embedded as base64, and everything around it still', () => {
    const dir = tmp()
    try {
      const pixels = `${'Ab3d'.repeat(300)}/QXZ/${'x7Yz'.repeat(300)}==`
      const scan = (text: string) => {
        fs.writeFileSync(path.join(dir, 'report.json'), text)
        const hits: number[] = []
        scanPaths(rules(), [path.join(dir, 'report.json')], { onHit: (h: { offset: number }) => hits.push(h.offset) })
        return hits
      }
      for (const magic of ['iVBORw0KGgo', '/9j/', 'UklGR']) {
        expect(scan(`{"body":"${magic}${pixels}"}`), magic).toEqual([])
        const after = `{"body":"${magic}${pixels}","text":"zorblax"}`
        expect(scan(after), magic).toEqual([after.indexOf('zorblax')])
      }
      expect(scan(`Quanta iVBORw0KGgo${pixels} Fizzle`)).toEqual([])
      // Not an image, or too short to be one: read as before.
      expect(scan(`{"body":"${pixels}"}`)).toHaveLength(1)
      expect(scan('{"body":"iVBORw0KGgo/QXZ/"}')).toHaveLength(1)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('opens .gz files, skips symlinks, and fails when it scanned too few files', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      const d = path.join(dir, 'd')
      fs.mkdirSync(d)
      fs.writeFileSync(path.join(dir, 'outside.txt'), 'zorblax')
      fs.symlinkSync(path.join(dir, 'outside.txt'), path.join(d, 'link.txt'))
      fs.writeFileSync(path.join(d, 'log.txt'), 'mail jo@acmecorp.example')
      execFileSync('gzip', [path.join(d, 'log.txt')])
      const res = run(['--rules', r, d])
      expect(res.code).toBe(1)
      expect(res.out).toMatch(/HIT corp-email \S*log\.txt\.gz!\/log\.txt/)
      expect(res.out).not.toMatch(/HIT tool/)
      fs.mkdirSync(path.join(dir, 'empty'))
      const empty = run(['--rules', r, path.join(dir, 'empty')])
      expect(empty.code).toBe(2)
      expect(empty.out).toMatch(/fewer than --min-files 1/)
      expect(run(['--rules', r, '--min-files', '0', path.join(dir, 'empty')]).code).toBe(0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('scans a file once when other archives carry the same bytes, and names the copies', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      const tree = path.join(dir, 'pkg')
      fs.mkdirSync(path.join(tree, 'package'), { recursive: true })
      fs.writeFileSync(path.join(tree, 'package', 'dep.js'), 'const zorblax = 1\n')
      fs.writeFileSync(path.join(tree, 'package', 'own.js'), 'export {}\n')
      execFileSync('tar', ['-czf', path.join(dir, 'a-linux.tgz'), '-C', tree, 'package'])
      fs.writeFileSync(path.join(tree, 'package', 'own.js'), 'export const host = "box-qz-9"\n')
      execFileSync('tar', ['-czf', path.join(dir, 'a-mac.tgz'), '-C', tree, 'package'])
      const res = run(['--rules', r, '--redact', path.join(dir, 'a-linux.tgz'), path.join(dir, 'a-mac.tgz')])
      expect(res.code).toBe(1)
      expect(res.out.match(/HIT tool/g)).toHaveLength(1)
      expect(res.out).toMatch(/HIT host-scheme \S*a-mac\.tgz!\/package\/own\.js/)
      expect(res.out).toMatch(/: 6 files \(1 copies of a file already scanned\), \d+ bytes, 7 rules: 2 hits/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('with --skip-deps leaves out the dependencies a package carries, never the package itself', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      const own = path.join(dir, 'rt', 'lib', 'node_modules', 'open-walnut')
      fs.mkdirSync(path.join(own, 'dist'), { recursive: true })
      fs.mkdirSync(path.join(own, 'node_modules', 'some-sdk'), { recursive: true })
      fs.writeFileSync(path.join(own, 'package.json'), '{"name":"open-walnut"}')
      fs.writeFileSync(path.join(own, 'dist', 'cli.js'), '// see box-qz-4\n')
      fs.writeFileSync(path.join(own, 'node_modules', 'some-sdk', 'README.md'), 'mail jo@acmecorp.example\n')
      const all = run(['--rules', r, '--redact', path.join(dir, 'rt')])
      expect(all.out).toMatch(/HIT corp-email/)
      const own1 = run(['--rules', r, '--redact', '--skip-deps', path.join(dir, 'rt')])
      expect(own1.code).toBe(1)
      expect(own1.out).toMatch(/HIT host-scheme \S*open-walnut\/dist\/cli\.js/)
      expect(own1.out).not.toMatch(/corp-email/)
      expect(own1.out).toMatch(/skipped the dependencies of 1 packages/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('removes the temp dirs of a scan that was killed, and only those', () => {
    const dir = tmp()
    try {
      const mk = (name: string) => { fs.mkdirSync(path.join(dir, name, 'x'), { recursive: true }); return name }
      const dead = mk('leak-scan-999999-AbC123')
      const live = mk('leak-scan-424242-QwErTy')
      const own = mk(`leak-scan-${process.pid}-ZzZzZz`)
      const other = [mk('leak-scan-test-abcdef'), mk('leak-scan-Xy12Zq'), mk('unrelated')]
      expect(reapStale(dir, (pid: number) => pid === 424242)).toBe(1)
      const left = fs.readdirSync(dir).sort()
      expect(left).not.toContain(dead)
      expect(left).toEqual([live, own, ...other].sort())
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('never prints the matched text with --redact', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      fs.writeFileSync(path.join(dir, 'a.txt'), 'see Quanta Fizzle and 123456789012\n')
      const plain = run(['--rules', r, path.join(dir, 'a.txt')])
      expect(plain.out).toContain('Quanta Fizzle')
      const red = run(['--rules', r, '--redact', path.join(dir, 'a.txt')])
      expect(red.code).toBe(1)
      expect(red.out).toMatch(/HIT tool .*a\.txt @4\n/)
      for (const w of ['Quanta', 'Fizzle', '123456789012']) expect(red.out).not.toContain(w)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits 0 on a clean tree and skips excluded directories', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      fs.mkdirSync(path.join(dir, 'site', 'node_modules'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'site', 'index.html'), '<h1>hello</h1>')
      fs.writeFileSync(path.join(dir, 'site', 'empty.txt'), '')
      fs.writeFileSync(path.join(dir, 'site', 'node_modules', 'x.js'), 'zorblax')
      const res = run(['--rules', r, '--exclude', 'node_modules', path.join(dir, 'site')])
      expect(res.code).toBe(0)
      expect(res.out).toMatch(/2 files, 14 bytes, 7 rules: 0 hits, 0 skipped/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads rules from an env var, raw or base64, and fails closed without them', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      fs.writeFileSync(path.join(dir, 'a.txt'), 'zorblax')
      const json = fs.readFileSync(r, 'utf8')
      expect(run(['--rules-env', 'LS_RULES', path.join(dir, 'a.txt')], { LS_RULES: json }).code).toBe(1)
      expect(run(['--rules-env', 'LS_RULES', path.join(dir, 'a.txt')], { LS_RULES: Buffer.from(json).toString('base64') }).code).toBe(1)
      const none = run(['--rules-env', 'LS_RULES', path.join(dir, 'a.txt')], { LS_RULES: '' })
      expect(none.code).toBe(2)
      expect(none.out).toMatch(/no rules/)
      expect(run([path.join(dir, 'a.txt')]).code).toBe(2)
      expect(run(['--rules', r, path.join(dir, 'missing')]).code).toBe(2)
      fs.writeFileSync(path.join(dir, 'bad.json'), '{"version":1}')
      expect(run(['--rules', path.join(dir, 'bad.json'), path.join(dir, 'a.txt')]).code).toBe(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('counts an archive it cannot open as an error unless --skip-ok', () => {
    const dir = tmp()
    try {
      const r = writeRules(dir)
      fs.writeFileSync(path.join(dir, 'broken.zip'), 'not a zip at all')
      const res = run(['--rules', r, path.join(dir, 'broken.zip')])
      expect(res.code).toBe(2)
      expect(res.out).toMatch(/SKIPPED .*broken\.zip \(could not open/)
      expect(run(['--rules', r, '--skip-ok', path.join(dir, 'broken.zip')]).code).toBe(0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('leak-scan: a scanned .dmg that will not detach', () => {
  it('is detached again while macOS still holds it, and the last error comes back when it never lets go', () => {
    const calls: string[][] = []
    const sleeps: number[] = []
    let fails = 2
    const exec = (cmd: string, args: string[]) => { calls.push([cmd, ...args]); if (fails-- > 0) throw new Error('hdiutil: couldn\'t unmount: Resource busy') }
    expect(detachDmg('/v/mnt', { exec, sleep: (ms: number) => sleeps.push(ms) })).toBeNull()
    expect(calls).toEqual(Array(3).fill(['hdiutil', 'detach', '/v/mnt', '-force']))
    expect(sleeps).toEqual([1000, 2000])

    const never = detachDmg('/v/mnt', { exec: () => { throw new Error('busy') }, sleep: () => {}, waits: [1, 1] })
    expect(String(never)).toContain('busy')
  })

  it('every detach in the scan goes through detachDmg, so no cleanup reads as a skip', () => {
    // 2026-11-03: a bare `hdiutil detach` in the walk's finally threw after a complete scan
    // of a release DMG, the scan reported it skipped and the leak audit failed.
    const src = fs.readFileSync(path.join(REPO, 'scripts', 'leak-scan', 'leak-scan.mjs'), 'utf8')
    const bare = src.split('\n').filter((l) => /['"]detach['"]/.test(l) && !/exec\('hdiutil', \['detach', mnt, '-force'\]\)/.test(l))
    expect(bare).toEqual([])
    // the walk detaches through scanPaths' `detach` (detachDmg by default), the reaper directly
    expect(src).toMatch(/detach = detachDmg[,}]/)
    expect(src).toContain('const e = detach(mnt)')
    expect(src).toContain('mountedAt(mnt, dir) && detachDmg(mnt, { waits: [] })')
  })

  it.runIf(process.platform === 'darwin')('warns, never skips, and keeps the mount for the next run', () => {
    const dir = tmp()
    try {
      const src = path.join(dir, 'src')
      fs.mkdirSync(src)
      fs.writeFileSync(path.join(src, 'a.txt'), 'plain words\n')
      const dmg = path.join(dir, 'x.dmg')
      execFileSync('hdiutil', ['create', '-quiet', '-fs', 'HFS+', '-srcfolder', src, '-volname', 'x', dmg])
      const skipped: unknown[] = []
      const warned: { why: string }[] = []
      let mnt = ''
      const stats = scanPaths(rules(), [dmg], {
        onSkip: (s: unknown) => skipped.push(s), onWarn: (w: { why: string }) => warned.push(w),
        detach: (m: string) => { mnt = m; return new Error('busy') },
      })
      try {
        expect(skipped).toEqual([])
        expect(stats.skipped).toBe(0)
        expect(stats.files).toBeGreaterThanOrEqual(2)
        expect(warned[0].why).toContain('left mounted')
        expect(fs.existsSync(path.join(mnt, 'a.txt'))).toBe(true)
      } finally {
        if (mnt) { execFileSync('hdiutil', ['detach', mnt, '-force']); fs.rmSync(path.dirname(mnt), { recursive: true, force: true }) }
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

// 2026-11-16: the release audit ran on macOS only to mount the Mac app's .dmg, and failed three
// times in a day when no macOS runner took the job. Off macOS a .dmg is unpacked with 7-Zip.
describe('leak-scan: a .dmg off macOS', () => {
  it('finds 7-Zip on PATH, the current 7zz before p7zip\'s 7z, and nothing on an empty PATH', () => {
    const dir = tmp()
    try {
      const bin = (n: string) => { const p = path.join(dir, n); fs.writeFileSync(p, '#!/bin/sh\n'); fs.chmodSync(p, 0o755) }
      expect(sevenZip(dir)).toBeNull()
      bin('7z')
      expect(sevenZip(dir)).toBe('7z')
      bin('7zz')
      expect(sevenZip(dir)).toBe('7zz')
      expect(sevenZip('')).toBeNull()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('is a skip, never a silent pass, with no 7-Zip', () => {
    const dir = tmp()
    try {
      const dmg = path.join(dir, 'x.dmg')
      fs.writeFileSync(dmg, 'not really an image')
      const skipped: { why: string }[] = []
      const stats = scanPaths(rules(), [dmg], { platform: 'linux', unpacker: () => null, onSkip: (s: { why: string }) => skipped.push(s) })
      expect(stats.skipped).toBe(1)
      expect(skipped[0].why).toContain('7-Zip')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it.runIf(process.platform === 'darwin' && sevenZip() !== null)('reads the files inside, the way a mount does', () => {
    const dir = tmp()
    try {
      const src = path.join(dir, 'src')
      fs.mkdirSync(path.join(src, 'App.app', 'Contents'), { recursive: true })
      fs.writeFileSync(path.join(src, 'App.app', 'Contents', 'notes.txt'), 'mail me at someone@acmecorp.example\n')
      const dmg = path.join(dir, 'x.dmg')
      execFileSync('hdiutil', ['create', '-quiet', '-format', 'UDZO', '-srcfolder', src, '-volname', 'x', dmg])
      const hits: { file: string; label: string }[] = []
      const stats = scanPaths(rules(), [dmg], { platform: 'linux', onHit: (h: { file: string; label: string }) => hits.push(h) })
      expect(stats.skipped).toBe(0)
      expect(hits.map((h) => h.label)).toEqual(['corp-email'])
      expect(hits[0].file).toMatch(/x\.dmg!.*notes\.txt$/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
