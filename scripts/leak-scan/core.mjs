/**
 * The matching half of the public leak scan (scripts/leak-scan/README.md).
 *
 * A rule set has two kinds of rules:
 *   - `regex`: a pattern for a SHAPE (an email domain, a host naming scheme, a key format).
 *   - `terms`: exact words or phrases (internal names, account ids, a private address),
 *     stored only as salted hashes, so the rule file does not carry the words in the clear.
 *     A hash of a short word can still be confirmed by guessing, so the file stays private.
 * A term matches the way `grep -w -i` does: on word boundaries, whatever separates its
 * words in the text (`a-b`, `a_b`, `a b`, `a/b`, `a.b` all match the term `a b`). A single
 * word also matches as one part of a camelCase or letter-digit identifier (`fooClient`,
 * `foo2`), and through the escapes of JSON and JS strings (`\nfoo`, `%2Ffoo`).
 */

import { gunzipSync } from 'node:zlib'

export const RULES_VERSION = 1
const SOURCE_ONLY = '@source'
const MAX_TERM_WORDS = 6
const HEX = /^[0-9a-f]{14}$/
// words remembered per scan before the memo starts over (bounds its memory)
const MEMO_MAX = 1 << 20
const MEMO_WORD_MAX = 64

/** Words of a text: runs of ASCII letters and digits. */
export function words(text) {
  return text.match(/[A-Za-z0-9]+/g) ?? []
}

/** cyrb53: a fast, well-mixed 53-bit string hash (a safe integer). */
export function hashNum(s, seed = 0) {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/** The same hash as a fixed-width hex string, the form a rule file stores. */
export function termHash(s, seed = 0) {
  return hashNum(s, seed).toString(16).padStart(14, '0')
}

/** The normal form a term is hashed in: its words joined by one space. */
export function termKey(term, caseSensitive) {
  const w = words(caseSensitive ? term : term.toLowerCase())
  return w.length ? w.join(' ') : null
}

/**
 * Builds a rule set from plain entries:
 *   { label, kind: 'regex' | 'regex-cs' | 'term' | 'term-cs', value, allow? }
 * `allow` (regex rules only) is a list of patterns; a hit whose surrounding text
 * matches one of them is not reported (a documented placeholder, say).
 * A label is printed with every hit, so it must name a kind of thing, never the term.
 * A kind ending in `@source` (`term@source`) is a source-only rule: it judges only text
 * Walnut's own people write (what git publishes, read by scan-git.mjs), never a build
 * artifact or a third-party tree, where the word is ordinary English or table bytes.
 */
export function compileRules(entries, { seed = 0 } = {}) {
  const regex = []
  const terms = []
  const labels = [] // term labels, stored once: a term carries its index (`l`), which keeps the file small
  const labelIndex = (l) => (labels.includes(l) ? labels.indexOf(l) : labels.push(l) - 1)
  for (const raw of entries) {
    const source = raw.kind.endsWith(SOURCE_ONLY)
    const e = source ? { ...raw, kind: raw.kind.slice(0, -SOURCE_ONLY.length) } : raw
    const src = source ? { src: 1 } : {}
    if (e.kind === 'regex' || e.kind === 'regex-cs') {
      // throw here, at build time, never in CI where the error could quote the pattern
      new RegExp(e.value, e.kind === 'regex' ? 'i' : '')
      if (slowStart(e.value) || slowOnLongRuns(new RegExp(e.value, e.kind === 'regex' ? 'gi' : 'g'))) throw new Error(`${SLOW_START} (label ${e.label})`)
      for (const a of e.allow ?? []) new RegExp(a, 'i')
      regex.push({ label: e.label, source: e.value, flags: e.kind === 'regex' ? 'i' : '', allow: e.allow ?? [], ...src })
    } else if (e.kind === 'term' || e.kind === 'term-cs') {
      const cs = e.kind === 'term-cs'
      const key = termKey(e.value, cs)
      if (!key) throw new Error(`term has no letters or digits (label ${e.label})`)
      const n = key.split(' ').length
      if (n > MAX_TERM_WORDS) throw new Error(`term longer than ${MAX_TERM_WORDS} words (label ${e.label})`)
      // `f`, the first word's hash, lets the scan skip every word no multi-word term starts with
      terms.push({ l: labelIndex(e.label), h: termHash(key, seed), n, ...(cs ? { cs: 1 } : {}), ...(n > 1 ? { f: termHash(key.split(' ')[0], seed) } : {}), ...src })
    } else {
      throw new Error(`unknown rule kind "${e.kind}" (label ${e.label})`)
    }
  }
  return { version: RULES_VERSION, seed, regex, labels, terms }
}

/**
 * The text of a rule set as a file or a secret holds it: the JSON itself, base64 of it, or
 * base64 of its gzip (an Actions secret holds 48 KB at most, and the rules with their history
 * baseline are past that in base64).
 */
export function decodeRules(raw) {
  const t = String(raw ?? '').trim()
  if (!t) throw new Error('no rules: the rule text is empty')
  if (t.startsWith('{')) return t
  const bytes = Buffer.from(t, 'base64')
  return (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString('utf8')
}

/**
 * Validates a parsed rule set and prepares it for scanning. Throws on anything malformed.
 * `scope: 'source'` keeps the source-only rules (scan-git.mjs); any other scope drops them.
 * `baseline` (a list of hex fingerprints, scan-git.mjs --history) passes through as a Set.
 */
export function loadRules(json, { scope = 'artifact' } = {}) {
  if (!json || json.version !== RULES_VERSION || !Array.isArray(json.regex) || !Array.isArray(json.terms)) {
    throw new Error(`not a leak-scan rule set (version ${RULES_VERSION} with regex and terms lists)`)
  }
  if (json.regex.length + json.terms.length === 0) throw new Error('the rule set is empty')
  if (scope !== 'source') json = { ...json, regex: json.regex.filter((r) => !r.src), terms: json.terms.filter((t) => !t.src) }
  for (const r of json.regex) if (slowStart(r.source ?? '')) throw new Error(`${SLOW_START} (label ${r.label})`)
  const regex = json.regex.map((r) => ({
    label: r.label,
    re: new RegExp(r.source, `g${r.flags ?? ''}`),
    allow: (r.allow ?? []).map((a) => new RegExp(a, 'i')),
  }))
  for (const r of regex) if (slowOnLongRuns(r.re)) throw new Error(`${SLOW_START} (label ${r.label})`)
  // per case mode: word count -> (hash -> label), and the first-word hashes of multi-word terms
  const modes = { i: { byLen: new Map(), firsts: new Set(), max: 0 }, s: { byLen: new Map(), firsts: new Set(), max: 0 } }
  for (const t of json.terms) {
    const n = t.n
    const label = t.label ?? json.labels?.[t.l]
    if (typeof label !== 'string' || !Number.isInteger(n) || n < 1 || n > MAX_TERM_WORDS || !HEX.test(t.h ?? '') || (n > 1 && !HEX.test(t.f ?? ''))) {
      throw new Error(`malformed term rule (label ${label})`)
    }
    const m = modes[t.cs ? 's' : 'i']
    if (!m.byLen.has(n)) m.byLen.set(n, new Map())
    m.byLen.get(n).set(parseInt(t.h, 16), label)
    if (n > 1) m.firsts.add(parseInt(t.f, 16))
    m.max = Math.max(m.max, n)
  }
  const baseline = new Set(Array.isArray(json.baseline) ? json.baseline.filter((b) => typeof b === 'string') : [])
  return { seed: json.seed ?? 0, regex, modes, count: json.regex.length + json.terms.length, memo: { i: new Map(), s: new Map() }, baseline }
}

/**
 * A pattern that opens with a repeated character class (`[a-z0-9.]+@x`, `\\w+\\.x`) is
 * retried from every position of a long run of that class, so one 200 KB run of letters
 * (a base64 blob in a bundle) takes 30 s and a release asset hours. A lookbehind keeps the
 * same meaning and starts at the literal: `(?<=[a-z0-9.])@x`.
 */
export function slowStart(source) {
  return /^(?:\((?:\?:)?)?(?:\[(?:\\.|[^\]])*\]|\\[wWdDsS]|\.)(?:[+*]|\{\d+,\})/.test(source)
}

/**
 * The same trap in any other form (`[a-z][a-z0-9]*\\.x`, `\\b\\w+@`): the regex is timed on
 * long runs of the characters that make it backtrack. A linear one takes well under 1 ms of CPU
 * (0.1 to 0.4 ms on a Mac), a quadratic one seconds.
 *
 * It is timed on this thread's CPU clock, never the wall clock: a busy machine keeps the process
 * waiting for a CPU, which the wall clock counts and the regex never spent (2026-12-21: at a load of
 * 486 a push of main was refused for a rule that starts at a literal, `\\bABSK...`).
 */
const PROBES = ['a', '0', 'a.', 'a-', 'a_', 'a ', 'A'].map((u) => u.repeat(Math.ceil(32768 / u.length)))
const PROBE_MS = 100
export function slowOnLongRuns(re, clock = cpuClockMs) {
  const slow = (text) => {
    const t0 = clock()
    re.lastIndex = 0
    re.test(text)
    return clock() - t0 > PROBE_MS
  }
  // twice, so one garbage collection in the middle of a probe is not taken for a slow regex
  return PROBES.some((text) => slow(text) && slow(text))
}

/**
 * The CPU time this thread has spent, in ms: process.threadCpuUsage (Node 23.9+, Bun), else the
 * whole process's (process.cpuUsage, which other threads add to but never a wait for a CPU). Linux
 * counts it in 10 ms steps, fine against PROBE_MS.
 */
export function cpuClockMs() {
  const u = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : process.cpuUsage()
  return (u.user + u.system) / 1000
}
const SLOW_START = 'a regex rule starts with a repeated character class, which is quadratic on long runs: start it at a literal, with the class in a lookbehind'

const ESCAPES = /\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}|\\[nrtfvb0]|%[0-9a-fA-F]{2}/g

/** The text with string escapes blanked to spaces of the same length, so offsets stay put. */
export function unescapeForWords(text) {
  return text.includes('\\') || text.includes('%') ? text.replace(ESCAPES, (m) => ' '.repeat(m.length)) : text
}

/** What printableRuns() joins its runs with: the unit separator, never inside a run. */
export const RUN_BREAK = '\x1f'

/** camelCase and letter-digit parts of one word: `fooBarClient2` -> foo, Bar, Client, 2. */
const PARTS = /[A-Z]{2,}(?=[A-Z][a-z]|[0-9]|$)|[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g

/**
 * A lower-case word of three or more letter and digit parts (`mw35zqx1`, `a1b2c3`), or of
 * two that starts with its digits (`52abcd`), is an opaque id (a base-36 timestamp, a random
 * suffix), not words joined: its letter runs are chance, and a short term turns up among
 * them (2026-11-05: a test letter id in a CI log read as a name, then a test hook's random
 * suffix). No name or identifier starts with a digit. Such a word is matched whole, never
 * by its parts. `foo2`, `foo2026` and camelCase still are.
 *
 * A mixed-case word is a random token (base64url, as `crypto.randomBytes().toString
 * ('base64url')` makes) when a digit run sits inside it and three or more of its letter
 * runs are one or two letters: case flips at random, so its parts are mostly that short,
 * while an identifier's parts are words (2026-11-09: an approval id `apr-` plus nine
 * random bytes split into `s`, `Kx`, `Ls`, a short term, `1`, `ET`, in a public CI log).
 */
export function opaqueId(word, parts) {
  const n = parts.length
  if ((n >= 3 || /^[0-9]/.test(word)) && /^[a-z0-9]+$/.test(word)) return true
  if (!/[a-z]/.test(word) || !/[A-Z]/.test(word)) return false
  const inner = parts.slice(1, -1).some((p) => /^[0-9]/.test(p))
  const short = parts.filter((p) => /^[A-Za-z]{1,2}$/.test(p)).length
  return inner && short >= 3
}

/**
 * Finds every rule hit in a text. Returns [{ label, offset, length, term? }], offsets into
 * `text`; `term` marks a hit of a term rule (a word or phrase), not of a regex.
 * `base` is added to every offset (for a text that is one chunk of a larger file).
 */
export function scanText(rules, text, base = 0) {
  const hits = []
  for (const r of rules.regex) {
    r.re.lastIndex = 0
    let m
    while ((m = r.re.exec(text)) !== null) {
      if (m[0].length === 0) { r.re.lastIndex++; continue }
      const around = text.slice(Math.max(0, m.index - 80), m.index + m[0].length + 80)
      if (!r.allow.some((a) => a.test(around))) hits.push({ label: r.label, offset: base + m.index, length: m[0].length })
    }
  }
  const active = Object.entries(rules.modes).filter(([, md]) => md.max > 0)
  if (!active.length) return hits
  const plain = unescapeForWords(text)
  const re = /[A-Za-z0-9]+/g
  const toks = [] // flat: start, length
  let m
  while ((m = re.exec(plain)) !== null) toks.push(m.index, m[0].length)
  for (const [mode, md] of active) {
    const ones = md.byLen.get(1)
    const norm = (w) => (mode === 'i' ? w.toLowerCase() : w)
    // what one word alone gives, by its text: the same identifiers recur all through a
    // bundle, so most words are looked up, not hashed (a 3x faster scan of a dist tree)
    const memo = rules.memo?.[mode] ?? new Map()
    const wordInfo = (raw) => {
      const first = norm(raw)
      const h0 = hashNum(first, rules.seed)
      const whole = ones?.get(h0)
      // one part of an identifier: fooClient, foo2, HTTPFoo (looked at only when nothing else matched)
      let parts = null
      if (ones && !whole && raw.length > 3) {
        PARTS.lastIndex = 0
        const subs = []
        let p
        while ((p = PARTS.exec(raw)) !== null) subs.push([p[0], p.index])
        if (subs.length > 1 && !opaqueId(raw, subs.map(([w]) => w))) {
          for (const [w, at] of subs) {
            const label = ones.get(hashNum(norm(w), rules.seed))
            if (label) (parts ??= []).push([label, at, at + w.length])
          }
        }
      }
      const starts = md.firsts.has(h0)
      return whole || parts || starts ? { whole, parts, starts, first } : null
    }
    for (let k = 0; k < toks.length; k += 2) {
      const raw = plain.substr(toks[k], toks[k + 1])
      let info = memo.get(raw)
      if (info === undefined) {
        info = wordInfo(raw)
        // a long word (a base64 run) seldom comes back, and would hold its chunk in memory
        if (raw.length <= MEMO_WORD_MAX) {
          if (memo.size >= MEMO_MAX) memo.clear()
          memo.set(raw, info)
        }
      }
      if (info === null) continue
      const found = [] // [label, start, end]
      const start = toks[k]
      if (info.whole) found.push([info.whole, start, start + raw.length])
      if (info.starts) {
        let key = info.first
        for (let n = 2; n <= md.max && k + 2 * (n - 1) < toks.length; n++) {
          const j = k + 2 * (n - 1)
          // a phrase ends at a run break: the words before and after it were never one string
          const gapFrom = toks[j - 2] + toks[j - 1]
          if (plain.slice(gapFrom, toks[j]).includes(RUN_BREAK)) break
          key = `${key} ${norm(plain.substr(toks[j], toks[j + 1]))}`
          const label = md.byLen.get(n)?.get(hashNum(key, rules.seed))
          if (label) found.push([label, start, toks[j] + toks[j + 1]])
        }
      }
      if (!found.length && info.parts) for (const [label, s, e] of info.parts) found.push([label, start + s, start + e])
      for (const [label, s, e] of found) {
        // a case-sensitive term is an acronym; one that ends an UPPER_SNAKE name (MAX_BARS) is a word of it
        if (mode === 's' && plain[s - 1] === '_') continue
        hits.push({ label, offset: base + s, length: e - s, term: true })
      }
    }
  }
  return hits
}

/**
 * The text of a binary file: runs of printable bytes (ASCII, tab, newlines, and whole
 * UTF-8 sequences, so non-English text stays in one run), each run on its own line. Runs of
 * `min`+ bytes are kept, as `strings -n <min>` keeps them; the default of 8 drops the short
 * runs compressed data is full of, where a 4-letter word turns up by chance. A shorter run
 * (4+) is kept only when NUL bytes stand on both sides of it: a C string, which random
 * bytes rarely make. Returns the text and a map back to byte offsets. The runs are joined
 * by RUN_BREAK, a byte no run holds, so a phrase is never read across two runs: in
 * compressed data one run ending in a letter and the next starting with a word made a
 * two-word term out of bytes no string ever held.
 */
export function printableRuns(buf, min = 8) {
  const parts = []
  const starts = []
  let start = -1
  const close = (i) => {
    const len = i - start
    const cString = len >= 4 && i < buf.length && buf[i] === 0 && start > 0 && buf[start - 1] === 0
    if (len >= min || cString) { parts.push(buf.toString('latin1', start, i)); starts.push(start) }
    start = -1
  }
  for (let i = 0; i < buf.length;) {
    const c = buf[i]
    let width = 0
    if ((c >= 0x20 && c < 0x7f) || c === 0x09 || c === 0x0a || c === 0x0d) width = 1
    else if (c >= 0xc2 && c <= 0xf4) {
      const need = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3
      let ok = i + need < buf.length
      for (let j = 1; ok && j <= need; j++) ok = (buf[i + j] & 0xc0) === 0x80
      if (ok) width = need + 1
    }
    if (width) { if (start < 0) start = i; i += width; continue }
    if (start >= 0) close(i)
    i++
  }
  if (start >= 0) close(buf.length)
  return { text: parts.join(RUN_BREAK), parts, starts }
}

/** A matched word this short turns up by chance in compressed bytes. */
const CHANCE_WORD_MAX = 5
/** A run shorter than this is noise, whatever it holds. */
const TEXT_RUN_MIN = 16
/** How far on each side of a short word its neighbourhood reaches. */
const TEXT_WINDOW = 48
/** A plain word: lower case, Capitalized or ALLCAPS. With camelCase: those joined. */
const PLAIN_WORD = /^(?:[a-z]+|[A-Z][a-z]+|[A-Z]+)$/
const CAMEL_WORD = /^(?:[a-z]+|[A-Z][a-z]+|[A-Z]+)(?:[A-Z][a-z]+)*$/

/** The run an offset of printableRuns().text falls in, and the offset inside that run. */
function runSpot(runs, offset) {
  let pos = 0
  for (const run of runs.parts) {
    if (offset < pos + run.length) return { run, at: offset - pos }
    pos += run.length + 1
  }
  return null
}

/** The share of a text that is words of 3+ letters of the given shape, or white space. */
function wordShare(text, shape) {
  let n = text.match(/\s/g)?.length ?? 0
  for (const m of text.matchAll(/[A-Za-z]{3,}/g)) if (shape.test(m[0])) n += m[0].length
  return n / text.length
}

/** Shannon entropy of a text's characters, in bits per character. */
function entropy(text) {
  const counts = new Map()
  for (const c of text) counts.set(c, (counts.get(c) ?? 0) + 1)
  let h = 0
  for (const k of counts.values()) h -= (k / text.length) * Math.log2(k / text.length)
  return h
}

/**
 * Whether the bytes around a short word read as text: mostly plain words and spaces, or
 * mostly words with camelCase allowed (code) and the low entropy of a language. Random
 * printable bytes, base64 and source map mappings pass about 1 time in 300; a string, a
 * path or a bundle's source almost always does (measured 2026-10-31 on the server bundle,
 * a doc and a minified web chunk against generated noise).
 */
export function readsAsText(run, at, length) {
  const near = run.slice(Math.max(0, at - TEXT_WINDOW), at + length + TEXT_WINDOW)
  return wordShare(near, PLAIN_WORD) >= 0.3 || (wordShare(near, CAMEL_WORD) >= 0.5 && entropy(near) < 4.8)
}

/**
 * The hits of a binary file's printable runs, without the chance ones: a short word
 * (CHANCE_WORD_MAX letters or fewer) whose neighbourhood is not text. Compressed data is
 * full of printable runs, and every file of a build carries the same compressed blobs, so
 * one chance word fails all six files of a build: a three-letter term in a 9-byte run
 * (2026-10-29), then a three-letter one inside a long run of random letters, digits and
 * punctuation, which an older test (70% of the run letters, digits or punctuation) read as
 * text (2026-10-31). A real string holding the word sits among words (a bundle's source, a
 * message, a path), and a longer term is no chance at all.
 */
export function binaryHits(rules, runs) {
  return scanText(rules, runs.text).filter((h) => {
    // A term is short by its letters and digits, not by the bytes it spans: a two-word term
    // matched across the high bytes between them (2026-11-16, Release run 43830277905: three
    // letters and digits spanning eight bytes of compressed data in all six files of the
    // stable 0.6.33) is as much chance as a three-letter word. A regex hit keeps its span:
    // its punctuation is the shape it matches (an address, a key), never chance.
    const size = h.term ? runs.text.slice(h.offset, h.offset + h.length).replace(/[^A-Za-z0-9]/g, '').length : h.length
    if (size > CHANCE_WORD_MAX) return true
    const spot = runSpot(runs, h.offset)
    if (!spot || spot.run.length < TEXT_RUN_MIN) return false
    return readsAsText(spot.run, spot.at, h.length)
  })
}

/** Maps an offset in printableRuns().text back to a byte offset of the file. */
export function runOffset(runs, offset) {
  let pos = 0
  for (let k = 0; k < runs.parts.length; k++) {
    const len = runs.parts[k].length
    if (offset < pos + len) return runs.starts[k] + (offset - pos)
    pos += len + 1
  }
  return -1
}
