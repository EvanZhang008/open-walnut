/**
 * A follower's import of the docs a copy round sends (src/lib/hybrid-search/replica.ts importDocs),
 * on a seeded random walk of the leader's writes: after each import the follower's rows are the
 * leader's, doc by doc (the doc row, the ident and name rows, the vector rows by seq and bytes, the
 * full-text row) and the copy's stamp is the one sent.
 *
 * Why (2026-12-18): the import writes a doc's vector rows by their difference (writeVecRows). A
 * copy's rows carry no passage key, so a passage whose text changed keeps its seq and changes only its
 * bytes: a diff that compared keys alone would keep the old vector. The upsert path never meets that
 * (its rows are keyed, and writeVectors rewrites them all), so the walk of the leader's writer
 * (tests/lib/diff-writes-walk.ts) cannot see it; this walk can.
 *
 * The leader here is keyword only (a text change drops its vectors) and writes each doc's vectors
 * from its paragraphs, seq by seq, so a vector is its passage's: an unchanged paragraph keeps its
 * bytes, a changed one gets others. Identifiers and names never share a token, as in real use.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js'
import { createWriter } from '../../src/lib/hybrid-search/writer.js'

const dirs: string[] = []
const opened: SearchIndex[] = []
afterEach(() => {
  for (const ix of opened.splice(0)) ix.close()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function rng(seed: number) {
  let a = seed >>> 0
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n: number): number => Math.floor(next() * n)
  return { next, int, pick: <T>(xs: readonly T[]): T => xs[int(xs.length)]!, chance: (p: number): boolean => next() < p }
}

const WORDS = 'marina lantern cedar dock harbour retry window worker budget passage vector index rota ferry tide beacon quay anchor'.split(' ')

interface LeaderDoc { kind: string; ref: string; title: string; paras: string[]; ids: string[]; names: string[]; live: boolean; vectored: boolean; v: number }

/** A paragraph's vector: 32 bytes of its text, never all zero. */
const vecOf = (text: string): Int8Array => Int8Array.from(createHash('sha256').update(text).digest().subarray(0, 32), (x) => (x % 127) + 1)

function open(name: string): SearchIndex {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `wn-import-walk-${name}-`))
  dirs.push(dir)
  const ix = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite') })
  opened.push(ix)
  return ix
}

/** One doc's rows, as compared: no row id. */
function rowsOf(ix: SearchIndex, kind: string, ref: string) {
  const d = ix.db.prepare('SELECT id, title, summary, note, meta, updated_at, hash FROM doc WHERE kind = ? AND ref = ?').get(kind, ref) as Record<string, unknown> | undefined
  if (!d) return null
  const id = d.id as number
  return {
    doc: { title: d.title, summary: d.summary, meta: d.meta, updated_at: d.updated_at, hash: d.hash, note: createHash('sha1').update(String(d.note)).digest('hex') },
    ident: (ix.db.prepare('SELECT token, field FROM ident WHERE doc_id = ? ORDER BY token').all(id) as Array<{ token: string; field: string }>).map((r) => `${r.token} ${r.field}`),
    vec: (ix.db.prepare('SELECT seq, vec FROM doc_vec WHERE doc_id = ? ORDER BY seq').all(id) as Array<{ seq: number; vec: Uint8Array }>).map((r) => `${r.seq} ${Buffer.from(r.vec).toString('hex')}`),
    fts: (ix.db.prepare('SELECT rowid FROM doc_fts WHERE rowid = ?').all(id) as unknown[]).length,
    tag: (ix.db.prepare('SELECT tag FROM replica_tag WHERE doc_id = ?').get(id) as { tag: string } | undefined)?.tag ?? null,
  }
}

async function walk(seed: number, docs: number, steps: number): Promise<{ imports: number; ops: Record<string, number> }> {
  const r = rng(seed)
  const leader = open('leader')
  const follower = open('follower')
  const lw = createWriter(leader.db)
  const tags = new Map<string, string>()
  const ops: Record<string, number> = {}
  let imports = 0
  let clock = 1_000
  let step = -1
  let what = 'load'
  const fail = (msg: string, detail: unknown): never => { throw new Error(`seed ${seed}, step ${step} (${what}): ${msg}\n${JSON.stringify(detail, null, 1).slice(0, 3000)}`) }

  const para = (k: number): string => {
    let p = `part ${k} ${clock}:`
    while (p.length < 120 + r.int(300)) p += ' ' + r.pick(WORDS)
    return p
  }
  const model: LeaderDoc[] = Array.from({ length: docs }, (_, i) => {
    const kind = ['session', 'task', 'note'][i % 3]!
    return {
      kind, ref: kind === 'note' ? `/vault/n${i}.md` : `${kind}-${i}`, title: `${r.pick(WORDS)} ${i}`,
      paras: Array.from({ length: 1 + r.int(8) }, (_, k) => para(k)),
      ids: kind === 'note' ? [] : [`${kind}-${i}`, ...Array.from({ length: r.int(20) }, (_, k) => `${i}-${k}-${r.int(1e6)}`.padStart(40, 'c'))],
      names: kind === 'session' ? Array.from({ length: r.int(6) }, () => `file-${r.int(300)}.ts`) : [],
      live: false, vectored: false, v: 0,
    }
  })
  const idOf = (m: LeaderDoc): number => (leader.db.prepare('SELECT id FROM doc WHERE kind = ? AND ref = ?').get(m.kind, m.ref) as { id: number }).id
  const write = (m: LeaderDoc, vectors: boolean): void => {
    const { changed } = leader.upsert({ kind: m.kind, ref: m.ref, title: m.title, note: m.paras.join('\n\n'), updatedAt: clock++, identifiers: m.ids, names: m.names })
    if (changed) m.vectored = false
    m.live = true
    if (vectors) embed(m)
  }
  /** The leader's vectors of a doc: one a paragraph, seq by seq, written whole. */
  const embed = (m: LeaderDoc): void => {
    lw.writeVectors(idOf(m), m.paras.map(vecOf))
    m.vectored = true
  }
  /** What a round does for these docs: each sent as the leader's export reads it, or removed. */
  const send = (batch: LeaderDoc[]): void => {
    const live = batch.filter((m) => m.live)
    for (const m of batch.filter((x) => !x.live)) follower.remove(m.kind, m.ref)
    if (!live.length) return
    const out = leader.replica.exportDocs(live.map((m) => ({ kind: m.kind, ref: m.ref })))
    const sent = out.map((d) => { const tag = `t${step}-${imports}`; tags.set(`${d.kind}:${d.ref}`, tag); return { ...d, tag } })
    follower.replica.importDocs(sent)
    imports++
  }
  const compare = (m: LeaderDoc): void => {
    const a = rowsOf(leader, m.kind, m.ref)
    const b = rowsOf(follower, m.kind, m.ref)
    if (!m.live) { if (a || b) fail('a removed doc is still there', { ref: m.ref, leader: !!a, follower: !!b }); return }
    if (!a || !b) return fail('a doc is missing', { ref: m.ref, leader: !!a, follower: !!b })
    if (JSON.stringify(a.doc) !== JSON.stringify(b.doc)) fail('the doc row differs', { ref: m.ref, leader: a.doc, follower: b.doc })
    if (a.ident.join('\n') !== b.ident.join('\n')) fail('the ident and name rows differ', { ref: m.ref, leader: a.ident, follower: b.ident })
    if (a.vec.join('\n') !== b.vec.join('\n')) fail('the vector rows differ', { ref: m.ref, leader: a.vec, follower: b.vec })
    if (b.fts !== 1) fail('the follower\'s full-text row is not there once', { ref: m.ref, rows: b.fts })
    if (b.tag !== tags.get(`${m.kind}:${m.ref}`)) fail('the copy\'s stamp is not the one sent', { ref: m.ref, held: b.tag, sent: tags.get(`${m.kind}:${m.ref}`) })
  }

  for (const m of model) write(m, r.chance(0.8))
  for (let i = 0; i < model.length; i += 25) send(model.slice(i, i + 25))
  for (const m of model) compare(m)
  for (step = 0; step < steps; step++) {
    // One to five docs change, then go in one put (a round's batch).
    const batch = [...new Set(Array.from({ length: 1 + r.int(5) }, () => r.pick(model)))]
    const did: string[] = []
    for (const m of batch) {
      const roll = r.next()
      let op: string
      if (!m.live) { m.paras.push(para(m.paras.length)); write(m, r.chance(0.6)); op = 'written back' }
      else if (roll < 0.08) { lw.remove(m.kind, m.ref); m.live = false; op = 'removed' }
      else if (roll < 0.2 && !m.vectored) { embed(m); op = 'vectors written later' }
      else if (roll < 0.45) { m.paras[r.int(m.paras.length)] = para(r.int(1000)); write(m, r.chance(0.7)); op = 'a paragraph changed' }
      else if (roll < 0.6) { m.paras.push(para(m.paras.length)); write(m, r.chance(0.7)); op = 'a paragraph added' }
      else if (roll < 0.68 && m.paras.length > 1) { m.paras.splice(r.int(m.paras.length), 1); write(m, r.chance(0.7)); op = 'a paragraph dropped' }
      else if (roll < 0.78 && m.kind !== 'note') { m.ids = [...m.ids.filter(() => !r.chance(0.2)), `${clock}-${r.int(1e6)}`.padStart(40, 'c')]; write(m, r.chance(0.7)); op = 'identifiers' }
      else if (roll < 0.85 && m.kind === 'session') { m.names = [...m.names.filter(() => !r.chance(0.3)), `file-${r.int(300)}.ts`]; write(m, r.chance(0.7)); op = 'names' }
      else if (roll < 0.92) { m.title = `${r.pick(WORDS)} ${clock}`; write(m, r.chance(0.7)); op = 'title' }
      else { write(m, false); op = 'written again unchanged' }
      did.push(op)
      ops[op] = (ops[op] ?? 0) + 1
    }
    what = did.join(', ')
    send(batch)
    for (const m of batch) compare(m)
    if (step % 50 === 49) {
      for (const m of model) compare(m)
      await new Promise<void>((res) => setImmediate(res))
    }
  }
  for (const m of model) compare(m)
  return { imports, ops }
}

describe('a follower\'s import leaves the leader\'s rows, doc by doc, over a seeded random walk of the leader\'s writes', () => {
  it('200 docs, 600 steps: paragraphs changed, added and dropped, identifiers, names, vectors now or later, removes', async () => {
    const report = await walk(20261218, 200, 600)
    for (const op of ['a paragraph changed', 'a paragraph added', 'a paragraph dropped', 'identifiers', 'names', 'vectors written later', 'removed', 'written back', 'written again unchanged']) {
      expect(report.ops[op] ?? 0, op).toBeGreaterThan(5)
    }
  }, 120_000)
})
