#!/usr/bin/env bun
/**
 * Search golden-set eval runner (`bun run search:eval`).
 *
 * Merges two query files:
 *   tests/search-golden.yaml                     public, neutral, committed
 *   ~/.open-walnut/search-golden.local.yaml      real terms, NEVER committed
 *
 * Backends:
 *   http  (default) — live queries via HTTP GET /api/search on a running
 *                     server (read-only; never mutates any index)
 *   v2              — the in-house hybrid-search engine. Fixture queries run
 *                     against an in-memory index built from the public yaml's
 *                     corpus; live queries need --index-db (a search.sqlite
 *                     built by src/core/search/build.ts — never production's)
 *
 * The two rank differently, so each has a baseline of its own and --check never crosses them: `http`
 * is what a person and an agent get (three lanes merged, his recent tasks, finished ones sunk), `v2`
 * is one pass of the engine. 2026-12-24: a `v2` baseline read against an `http` run called 8 cases
 * regressions that the http search had never answered.
 *
 * Usage:
 *   bun scripts/search-eval.mjs                      run all, print report
 *   bun scripts/search-eval.mjs --dump               print top-10 per query
 *   bun scripts/search-eval.mjs --explain <queryId>  full results for one query
 *   bun scripts/search-eval.mjs --family cjk         only one family
 *   bun scripts/search-eval.mjs --write-baseline     write tests/search-golden-baseline.json
 *   bun scripts/search-eval.mjs --check              exit 1 if metrics regress vs baseline
 *   bun scripts/search-eval.mjs --server http://localhost:3456
 *   bun scripts/search-eval.mjs --pause 0                      http: ms between two requests (default 1000)
 *   bun scripts/search-eval.mjs --param semanticWaitMs=2500     http: added to each request (repeatable)
 *
 * The baseline file contains ONLY query ids + numbers (no query text), so the
 * local file's internal terms can never leak into the repo through it.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_GOLDEN = path.join(ROOT, 'tests', 'search-golden.yaml');
// First existing candidate wins. ~/.claude is the durable home: files that
// exist only on this machine get dropped from ~/.open-walnut by the cloud
// git-sync's LWW conflict resolution (observed twice on 2026-08-22).
const LOCAL_GOLDEN_CANDIDATES = [
  path.join(os.homedir(), '.claude', 'walnut-search-golden.local.yaml'),
  path.join(
    process.env.OPEN_WALNUT_HOME ?? path.join(os.homedir(), '.open-walnut'),
    'search-golden.local.yaml',
  ),
];
const LOCAL_GOLDEN = LOCAL_GOLDEN_CANDIDATES.find((p) => fs.existsSync(p))
  ?? LOCAL_GOLDEN_CANDIDATES[0];

// Regression tolerances for --check (absolute for rates, relative for latency).
const TOLERANCE = { recall10: 0.05, mrr: 0.05, top1: 0.05, p90LatencyRatio: 1.5 };

// ── args ──
const args = process.argv.slice(2);
function flag(name) { return args.includes(name); }
function opt(name, dflt) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
}
const BACKEND = opt('--backend', 'http');
const SERVER = opt('--server', 'http://localhost:3456');
const INDEX_DB = opt('--index-db', '/tmp/walnut-search-v2/search.sqlite');
const BASELINE_PATH = path.join(ROOT, 'tests', BACKEND === 'http' ? 'search-golden-baseline-http.json' : 'search-golden-baseline.json');
/** Between two http requests: the server is the one the person is using, and 1,500 searches sent back to
 *  back took it to 5.9 GB (2026-12-24). Run the whole set once, while nobody works there. */
const PAUSE_MS = BACKEND === 'http' ? Number(opt('--pause', '1000')) : 0;
/** `--param k=v`, each added to every http request. */
const PARAMS = args.flatMap((a, i) => {
  if (a !== '--param') return [];
  const [, key, value] = /^([^=]+)=(.*)$/.exec(args[i + 1] ?? '') ?? [];
  if (!key) {
    console.error(`--param wants key=value, got "${args[i + 1] ?? ''}"`);
    process.exit(2);
  }
  return [[key, value]];
});
const LIMIT = parseInt(opt('--limit', '10'), 10);
const EXPLAIN_ID = opt('--explain', null);
const FAMILY = opt('--family', null);
const DUMP = flag('--dump');
const WRITE_BASELINE = flag('--write-baseline');
const CHECK = flag('--check');
// v2 backend: also run the semantic rescore (needs a vector-backfilled index
// + the built dist embed worker; the first query pays the model load, so a
// warmup query runs untimed).
const SEMANTIC = flag('--semantic');
// v2 backend: search only these kinds (comma list), as one lane of the app's search asks; default
// every kind the index holds. `--search-kinds task,memory,session` is the agents' default search
// (src/core/search.ts DEFAULT_SEARCH_TYPES).
const SEARCH_KINDS = opt('--search-kinds', '').split(',').filter(Boolean);
// Which embedding model the semantic rescore uses. The index's vectors MUST
// have been backfilled with the same model (the meta gate wipes doc_vec on a
// model swap) — pair --model qwen3 with --index-db <qwen3-backfilled copy>.
const MODEL = opt('--model', 'e5-small');

/** Per-kind score multipliers (kept in sync with the walnut adapter). */
// MUST mirror SEARCH_V2_KIND_WEIGHTS in src/core/search/wiring.ts. The eval is
// the instrument used to prove a ranking or passage change; running it under a
// different policy than production measures the wrong engine.
const KIND_WEIGHTS = {
  task: { weight: 1.0, noteOnlyCoverage: 0.5 },
  memory: { weight: 1.1 },
  session: { weight: 0.9, passages: { overflow: 'tail' } },
  note: { weight: 1.0 },
  skill: { weight: 1.0 },
};

const EMBEDDER_MODELS = {
  'e5-small': {
    modelId: 'Xenova/multilingual-e5-small',
    dims: 384,
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
  },
  qwen3: {
    modelId: 'onnx-community/Qwen3-Embedding-0.6B-ONNX',
    dims: 1024,
    queryPrefix: 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery: ',
    passagePrefix: '',
    pooling: 'last',
  },
};
// Fail fast on an unknown --model: a silent e5 fallback would carry a
// mismatched embedModel into the index, whose model-swap gate then DELETEs
// every doc_vec row of a backfilled index (hours of vectors gone) and the
// "semantic" numbers would silently be computed over zero vectors.
if (!EMBEDDER_MODELS[MODEL]) {
  console.error(`unknown --model "${MODEL}" (valid: ${Object.keys(EMBEDDER_MODELS).join(', ')})`);
  process.exit(1);
}
const EMBEDDER = {
  ...EMBEDDER_MODELS[MODEL],
  workerPath: path.join(ROOT, 'dist', 'lib', 'hybrid-search', 'embed-worker.js'),
};

// ── load golden files ──
function loadGolden(file, source) {
  if (!fs.existsSync(file)) return { corpus: [], queries: [] };
  const doc = yaml.load(fs.readFileSync(file, 'utf8')) ?? {};
  const queries = (doc.queries ?? []).map((q) => ({ ...q, source }));
  return { corpus: doc.corpus ?? [], queries };
}

const pub = loadGolden(PUBLIC_GOLDEN, 'public');
const loc = loadGolden(LOCAL_GOLDEN, 'local');
const ids = new Set();
for (const q of [...pub.queries, ...loc.queries]) {
  if (!q.id || !q.query) throw new Error(`golden query missing id/query: ${JSON.stringify(q)}`);
  if (ids.has(q.id)) throw new Error(`duplicate golden query id: ${q.id}`);
  ids.add(q.id);
}

let queries = [...pub.queries, ...loc.queries];
if (FAMILY) queries = queries.filter((q) => q.family === FAMILY);
if (EXPLAIN_ID) queries = queries.filter((q) => q.id === EXPLAIN_ID);
if (EXPLAIN_ID && queries.length === 0) {
  console.error(`no golden query with id "${EXPLAIN_ID}"`);
  process.exit(2);
}

// ── backends ──
// Each returns { hits: [{ ref: 'kind:id', title, score, coverage? }], ms }.

let v2Lib = null;
async function loadV2() {
  if (!v2Lib) {
    // bun imports the TypeScript library as it is.
    v2Lib = await import('../src/lib/hybrid-search/index.js');
  }
  return v2Lib;
}

let v2LiveIndex = null;
async function getV2LiveIndex() {
  if (v2LiveIndex) return v2LiveIndex;
  if (!fs.existsSync(INDEX_DB)) {
    throw new Error(
      `no v2 index at ${INDEX_DB} — build one with src/core/search/build.ts (buildFullSearchIndex) or pass --index-db`,
    );
  }
  const { createSearchIndex } = await loadV2();
  v2LiveIndex = createSearchIndex({
    dbPath: INDEX_DB,
    kinds: KIND_WEIGHTS,
    embedder: SEMANTIC ? EMBEDDER : undefined,
  });
  if (SEMANTIC) {
    // Untimed warmup: the first embed pays the ~10s model load.
    await v2LiveIndex.searchSemantic('warmup query', { semanticDeadlineMs: 30_000 });
  }
  return v2LiveIndex;
}

let v2FixtureIndex = null;
async function getV2FixtureIndex() {
  if (v2FixtureIndex) return v2FixtureIndex;
  const { createSearchIndex } = await loadV2();
  // Production feeds the index through the adapter serializers, which drop
  // junk/probe docs (isLedgerJunk) before they ever enter. The fixture feed
  // applies the same gate so the junk family tests the real contract instead
  // of the engine's ranking of docs production would never index.
  const { isLedgerJunk } = await import('../src/core/task-junk.js');
  v2FixtureIndex = createSearchIndex({
    dbPath: ':memory:',
    kinds: KIND_WEIGHTS,
    embedder: SEMANTIC ? EMBEDDER : undefined,
  });
  for (const doc of pub.corpus) {
    if ((doc.kind === 'task' || doc.kind === 'session')
      && isLedgerJunk({ project: doc.project ?? '', title: doc.title ?? '' })) {
      continue;
    }
    v2FixtureIndex.upsert({
      kind: doc.kind,
      ref: doc.ref,
      title: doc.title ?? '',
      summary: doc.summary ?? '',
      note: doc.note ?? '',
      meta: doc.meta ?? '',
      updatedAt: Date.parse(String(doc.updated_at ?? '')) || 0,
      identifiers: doc.identifiers,
    });
  }
  if (SEMANTIC) {
    while (!(await v2FixtureIndex.backfillVectors({ batchDocs: 32 })).drained) { /* drain */ }
  }
  return v2FixtureIndex;
}

const kindsOpt = () => (SEARCH_KINDS.length ? { kinds: SEARCH_KINDS } : {});

async function runV2(index, query) {
  const t0 = performance.now();
  const hits = SEMANTIC
    ? await index.searchSemantic(query.query, { limit: LIMIT, semanticDeadlineMs: 1000, ...kindsOpt() })
    : index.search(query.query, { limit: LIMIT, ...kindsOpt() });
  const ms = performance.now() - t0;
  return {
    hits: hits.map((h) => ({
      ref: `${h.kind}:${h.ref}`,
      title: h.title,
      score: h.score,
      coverage: h.components.coverage,
    })),
    ms,
  };
}

async function runLiveHttp(query) {
  const url = `${SERVER}/api/search?${new URLSearchParams([['q', query.query], ['limit', String(LIMIT)], ...PARAMS])}`;
  const t0 = performance.now();
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  const ms = performance.now() - t0;
  if (!res.ok) throw new Error(`GET /api/search → ${res.status}`);
  const body = await res.json();
  const hits = (body.results ?? []).map((r) => ({
    // A session row names its task too, so the row's own id is read by its type.
    ref: `${r.type}:${(r.type === 'session' ? r.sessionId : r.taskId) ?? r.path ?? ''}`,
    title: r.title ?? '',
    score: r.score,
    // The coverage tier the merge sorted by, of 4 (src/core/search.ts).
    coverage: typeof r.coveredTermHits === 'number' ? r.coveredTermHits / 4 : undefined,
  }));
  return { hits, ms };
}

async function runBackend(query) {
  if (BACKEND === 'v2') {
    return query.dataset === 'live'
      ? runV2(await getV2LiveIndex(), query)
      : runV2(await getV2FixtureIndex(), query);
  }
  if (query.dataset !== 'live') {
    // The HTTP backend hits a live server; it cannot index the inline fixture
    // corpus without touching production data.
    return null;
  }
  if (BACKEND === 'http') return runLiveHttp(query);
  throw new Error(`unknown backend "${BACKEND}"`);
}

// ── assertions ──
function rankOf(hits, ref) {
  const i = hits.findIndex((h) => h.ref === ref);
  return i === -1 ? null : i + 1;
}

function evalAssertions(query, hits, ms) {
  const failures = [];
  const includeRefs = query.must_include ?? [];
  const anyRefs = query.must_include_any ?? [];

  let bestRank = null;
  for (const ref of [...includeRefs, ...anyRefs]) {
    const r = rankOf(hits, ref);
    if (r !== null && (bestRank === null || r < bestRank)) bestRank = r;
  }
  for (const ref of includeRefs) {
    if (rankOf(hits, ref) === null) failures.push(`must_include missing: ${ref}`);
  }
  if (anyRefs.length > 0 && !anyRefs.some((ref) => rankOf(hits, ref) !== null)) {
    failures.push(`must_include_any: none of ${anyRefs.length} refs found`);
  }
  if (query.top1 && hits[0]?.ref !== query.top1) {
    failures.push(`top1 is ${hits[0]?.ref ?? '(empty)'}, wanted ${query.top1}`);
  }
  if (query.top1_kind && hits[0]?.ref.split(':')[0] !== query.top1_kind) {
    failures.push(`top1_kind is ${hits[0]?.ref.split(':')[0] ?? '(empty)'}, wanted ${query.top1_kind}`);
  }
  for (const [above, below] of query.must_rank_above ?? []) {
    const ra = rankOf(hits, above);
    const rb = rankOf(hits, below);
    if (ra === null) failures.push(`must_rank_above: ${above} not in results`);
    else if (rb !== null && ra >= rb) failures.push(`must_rank_above: ${above} (#${ra}) not above ${below} (#${rb})`);
  }
  for (const ref of query.must_exclude ?? []) {
    const r = rankOf(hits, ref);
    if (r !== null) failures.push(`must_exclude: ${ref} appeared at #${r}`);
  }
  if (typeof query.min_coverage === 'number' && bestRank !== null) {
    const cov = hits[bestRank - 1]?.coverage;
    if (typeof cov === 'number' && cov < query.min_coverage) {
      failures.push(`coverage ${cov.toFixed(2)} < ${query.min_coverage}`);
    }
  }
  if (typeof query.max_latency_ms === 'number' && ms > query.max_latency_ms) {
    failures.push(`latency ${Math.round(ms)}ms > ${query.max_latency_ms}ms`);
  }
  return { failures, bestRank };
}

// ── run ──
const results = [];
let skipped = 0;
for (const query of queries) {
  let out;
  if (PAUSE_MS > 0 && results.length > 0) await new Promise((resolve) => { setTimeout(resolve, PAUSE_MS); });
  try {
    out = await runBackend(query);
  } catch (err) {
    results.push({ query, error: err instanceof Error ? err.message : String(err) });
    continue;
  }
  if (out === null) { skipped++; continue; }
  const { failures, bestRank } = evalAssertions(query, out.hits, out.ms);
  results.push({ query, hits: out.hits, ms: out.ms, failures, bestRank });

  if (DUMP || EXPLAIN_ID) {
    console.log(`\n━━ ${query.id} [${query.family}] (${Math.round(out.ms)}ms)`);
    console.log(`   query: ${query.query}`);
    out.hits.forEach((h, i) => {
      const cov = typeof h.coverage === 'number' ? ` cov=${h.coverage.toFixed(2)}` : '';
      console.log(`   ${String(i + 1).padStart(2)}. ${h.ref}${cov}  ${h.title.slice(0, 78)}`);
    });
    if (failures.length) console.log(`   FAIL: ${failures.join(' | ')}`);
    else console.log('   PASS');
  }
}
if (EXPLAIN_ID) process.exit(0);

// ── aggregate ──
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

const ran = results.filter((r) => !r.error);
const errored = results.filter((r) => r.error);
const recallQ = ran.filter((r) => (r.query.must_include?.length ?? 0) + (r.query.must_include_any?.length ?? 0) > 0);
const recallHits = recallQ.filter((r) => r.bestRank !== null);
const mrr = recallQ.length
  ? recallQ.reduce((s, r) => s + (r.bestRank ? 1 / r.bestRank : 0), 0) / recallQ.length
  : 0;
const top1Q = ran.filter((r) => r.query.top1 || r.query.top1_kind);
const top1Pass = top1Q.filter((r) => !r.failures.some((f) => f.startsWith('top1')));
const latencies = ran.map((r) => r.ms).sort((a, b) => a - b);
const passed = ran.filter((r) => r.failures.length === 0);
/** Right answers, however slow: the machine's load is no ranking regression. */
const isRight = (r) => r.failures.every((f) => f.startsWith('latency'));
const right = ran.filter(isRight);

const aggregate = {
  queries: ran.length,
  passed: passed.length,
  right: right.length,
  recall10: recallQ.length ? recallHits.length / recallQ.length : null,
  mrr: recallQ.length ? Number(mrr.toFixed(4)) : null,
  top1: top1Q.length ? top1Pass.length / top1Q.length : null,
  p50LatencyMs: Math.round(percentile(latencies, 0.5)),
  p90LatencyMs: Math.round(percentile(latencies, 0.9)),
};

const byFamily = {};
for (const r of ran) {
  const f = r.query.family ?? 'other';
  byFamily[f] ??= { total: 0, passed: 0 };
  byFamily[f].total++;
  if (r.failures.length === 0) byFamily[f].passed++;
}

console.log(`\n═══ search-eval  backend=${BACKEND}  server=${SERVER} ═══`);
console.log(`ran ${ran.length} live queries (${skipped} fixture queries skipped, ${errored.length} errored)`);
console.log(`pass ${passed.length}/${ran.length}   right ${right.length}/${ran.length} (latency aside)   recall@${LIMIT} ${aggregate.recall10 !== null ? (aggregate.recall10 * 100).toFixed(0) + '%' : '—'}   MRR ${aggregate.mrr ?? '—'}   top1 ${aggregate.top1 !== null ? (aggregate.top1 * 100).toFixed(0) + '%' : '—'}   p50 ${aggregate.p50LatencyMs}ms   p90 ${aggregate.p90LatencyMs}ms`);
for (const [fam, s] of Object.entries(byFamily).sort()) {
  console.log(`  ${fam.padEnd(14)} ${s.passed}/${s.total}`);
}
for (const r of ran.filter((x) => x.failures.length > 0)) {
  console.log(`  ✗ ${r.query.id}: ${r.failures.join(' | ')}`);
}
for (const r of errored) console.log(`  ⚠ ${r.query.id}: ${r.error}`);

// ── baseline ──
if (WRITE_BASELINE) {
  const baseline = {
    backend: BACKEND,
    params: PARAMS,
    generatedAt: new Date().toISOString(),
    aggregate,
    perQuery: Object.fromEntries(ran.map((r) => [r.query.id, {
      pass: r.failures.length === 0,
      right: isRight(r),
      rank: r.bestRank,
      ms: Math.round(r.ms),
    }])),
  };
  fs.writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n');
  console.log(`\nbaseline written → ${BASELINE_PATH}`);
}

if (CHECK) {
  if (!fs.existsSync(BASELINE_PATH)) {
    console.error('no baseline to check against (run with --write-baseline first)');
    process.exit(2);
  }
  const base = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  // Another parameter is another ranking: its numbers say nothing about this one.
  if (JSON.stringify(base.params ?? []) !== JSON.stringify(PARAMS)) {
    console.error(`the baseline was written with --param ${JSON.stringify(base.params ?? [])}, this run has ${JSON.stringify(PARAMS)}`);
    process.exit(2);
  }
  const regressions = [];
  for (const key of ['recall10', 'mrr', 'top1']) {
    const was = base.aggregate[key];
    const now = aggregate[key];
    if (was !== null && now !== null && now < was - TOLERANCE[key]) {
      regressions.push(`${key}: ${was} → ${now}`);
    }
  }
  if (base.aggregate.p90LatencyMs > 0
    && aggregate.p90LatencyMs > base.aggregate.p90LatencyMs * TOLERANCE.p90LatencyRatio) {
    regressions.push(`p90 latency: ${base.aggregate.p90LatencyMs}ms → ${aggregate.p90LatencyMs}ms`);
  }
  if (regressions.length) {
    console.error(`\nREGRESSION vs baseline (${base.backend}, ${base.generatedAt}):`);
    for (const r of regressions) console.error(`  ${r}`);
    process.exit(1);
  }
  console.log('\nno regression vs baseline ✓');
}

// The --semantic embed worker (and its ONNX pool) can outlive the event loop
// bookkeeping; everything is flushed by here, so exit explicitly.
process.exit(0);
