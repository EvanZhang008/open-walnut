#!/usr/bin/env bun
/**
 * Run the guard tests a pain registry names (src/core/org/reflection/pains.ts) and write their
 * results where the reflection's nightly note reads them (pains-tests.json, GuardRun).
 *
 * Usage (from a checkout of the repo, the one whose tests count, e.g. a clean one at main):
 *   bun scripts/pain-guards.mjs --registry <pains.json> --out <pains-tests.json> [--root <checkout>] [--dry-run]
 *     [--host <name>] [--skip-external | --external-only] [--no-run] [--python <interpreter with pytest>] [--limit-seconds <per vitest run, 600>] [--minutes <all runs together, 100>]
 *   bun scripts/pain-guards.mjs --registry <pains.json> --out <pains-tests.json> --merge <pass.json>[@<host>] ...
 *
 * For each entry with a test: no_file when its file is gone, no_test when the file no longer holds
 * a test of that name; otherwise the named files run with vitest, a few at a time (runFiles; the focus config, JSON
 * report) says passed or failed. A browser spec (*.spec.ts) is ci_only: CI's browser jobs run it.
 *
 * A guard outside this repo (the entry's `guard.kind` is external, or its file is absolute or under ~) is
 * checked where it is: its file and its test name (an it/test/describe title, a Python `def`, a Swift
 * `func`), then a Python test is run with pytest, or with `python -m unittest` where pytest is not installed
 * (a unittest.TestCase method; a bare pytest function it cannot run reads `external`, with why); any other is
 * `external` (found, not run). One whose
 * `guard.host` is not --host (a Walnut host name; left out, every guard that names a host) is not_run
 * here: a run there with --external-only checks it. --skip-external leaves external guards out (a run
 * inside a container that sees only the checkout); --no-run checks without running. An audit guard
 * (a rule no code can test) is never run.
 *
 * --merge lays the passes' results into one run, in order: a guard that names a host takes the result
 * of the pass run on that host (`@<host>`, or the host the pass wrote), any other the first pass that
 * has it. It reads the registry and writes only --out; it sends nothing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const registry = opt('--registry');
const outFile = opt('--out');
const dry = args.includes('--dry-run');
const host = opt('--host');
const here = host ?? os.hostname();
const skipExternal = args.includes('--skip-external');
const externalOnly = args.includes('--external-only');
const noRun = dry || args.includes('--no-run');
// The Python that runs a Python guard: one with pytest (a venv, when the system's has none), else its unittest.
/** Files one vitest run holds, and how long it may take (this host is shared: a file that takes 20 s alone can take minutes). */
const BATCH_FILES = 8;
const batchLimitMs = Number(opt('--limit-seconds') ?? 600) * 1000;
const aloneLimitMs = Math.min(batchLimitMs, 300_000);
/** Past this no run starts, so a caller with a limit of its own (2 h) always gets the results that are in. */
const totalMs = Number(opt('--minutes') ?? 100) * 60_000;
const python = opt('--python') ?? process.env.PAIN_GUARDS_PYTHON ?? 'python3';
if (!registry || (!outFile && !dry)) {
  process.stderr.write('usage: bun scripts/pain-guards.mjs --registry <pains.json> --out <pains-tests.json> [--root <checkout>] [--dry-run]\n');
  process.exit(2);
}
// --root: the checkout whose tests count (default: the one this script is in).
const root = path.resolve(opt('--root') ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const all = JSON.parse(fs.readFileSync(registry, 'utf-8')).entries ?? [];
const entries = all.filter((e) => e?.id && e?.test?.file && e?.test?.name && e.guard?.kind !== 'audit');

const mergeAt = args.indexOf('--merge');
if (mergeAt >= 0) {
  const hostOf = new Map(all.filter((e) => e?.id).map((e) => [e.id, e.guard?.host]));
  const results = {};
  // A guard whose host gave no pass (the Mac asleep) keeps another pass's word for it (not_run there).
  const elsewhere = {};
  let commit;
  const rest = args.slice(mergeAt + 1);
  const specs = rest.slice(0, rest.findIndex((a) => a.startsWith('--')) >>> 0);
  for (const spec of specs) {
    const at = spec.lastIndexOf('@');
    const file = at > 0 ? spec.slice(0, at) : spec;
    let pass;
    try { pass = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch (err) { process.stderr.write(`no pass in ${file}: ${err.message}\n`); continue; }
    const passHost = at > 0 ? spec.slice(at + 1) : pass.host;
    commit ??= pass.commit;
    for (const [id, r] of Object.entries(pass.results ?? {})) {
      const h = hostOf.get(id);
      if (h ? h === passHost : !(id in results)) results[id] = r;
      else if (h) elsewhere[id] ??= r;
    }
  }
  for (const [id, r] of Object.entries(elsewhere)) results[id] ??= { ...r, detail: `no pass came from ${hostOf.get(id)}: ${r.detail ?? r.result}` };
  const merged = { schemaVersion: 1, at: new Date().toISOString(), ...(commit ? { commit } : {}), results };
  fs.writeFileSync(outFile, `${JSON.stringify(merged, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ merged: Object.keys(results).length })}\n`);
  process.exit(0);
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The lines of `name` as a test or block title in the file's text: a string literal opening an it, test or
 * describe call, or a table's (`it.each(cases)('...')`), its escaped quotes read as quotes. Each is
 * { from, to }: the line the call starts on and the line of its title. Empty: not a literal title here.
 */
const titleLines = (text, name) => {
  const flat = text.replace(/\\(['"`])/g, '$1');
  const re = new RegExp(`\\b(?:it|test|describe)(?:\\.\\w+)*(?:\\([^()]*\\))?\\(\\s*(['"\`])${escRe(name)}\\1`, 'g');
  const lineAt = (i) => flat.slice(0, i).split('\n').length;
  return [...flat.matchAll(re)].map((m) => ({ from: lineAt(m.index), to: lineAt(m.index + m[0].length) }));
};
const holdsTest = (text, name) => titleLines(text, name).length > 0;

/**
 * A title vitest wrote with a filled-in string value (`$label`: in quotes, its quotes escaped, cut short
 * at 40 characters as `'the first wo…'`) as a pattern the value as written matches; null with no quotes.
 */
const ESC = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
/** A string's text as JS reads its escapes (vitest writes a tab in a value as `\t`). */
const unescapeJs = (s) => s.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_, e) =>
  e.length > 1 && (e[0] === 'u' || e[0] === 'x') ? String.fromCodePoint(parseInt(e.replace(/^[ux]\{?|\}$/g, ''), 16)) : (ESC[e] ?? e));
const filledTitle = (title) => {
  const quoted = /'((?:[^'\\]|\\.)*)'/g;
  if (!title.includes("'")) return null;
  let src = ''; let at = 0;
  for (const m of title.matchAll(quoted)) {
    const v = unescapeJs(m[1]);
    src += escRe(title.slice(at, m.index)) + (v.endsWith('\u2026') ? `${escRe(v.slice(0, -1))}.*` : escRe(v));
    at = m.index + m[0].length;
  }
  return new RegExp(`^${src}${escRe(title.slice(at))}$`, 's');
};

/**
 * The report's tests that ran as the guard: a literal title in the file is matched by where vitest says each
 * test stands (--includeTaskLocation: every row of an it.each table stands on its call), with no guessing
 * at templates; a describe block's title names its tests. A title built at run time is matched by its title
 * or full name as it ran, or by the one test whose filled-in (often cut-short) title it is (2026-12-20: three guards
 * named by an it.each title read no_test every day; review r1: a template or a shared cut prefix must not
 * let another test stand in for one that is gone). `ambiguous`: several tests fit a cut-short title.
 */
const testsOf = (tests, name, lines, text) => {
  if (lines.length) {
    const at = tests.filter((a) => a.location && lines.some((l) => a.location.line >= l.from && a.location.line <= l.to));
    return { tests: [...new Set([...at, ...tests.filter((a) => (a.ancestorTitles ?? []).includes(name))])] };
  }
  const exact = tests.filter((a) => a.title === name || a.fullName === name || (a.ancestorTitles ?? []).includes(name));
  if (exact.length) return { tests: exact };
  // A cut-short title fits any row that opens the same way: the rest of the name, past the cut, must still
  // be in the file, or its row is gone and a sister row would stand in for it (review r2).
  const restHere = (a) => [...a.title.matchAll(/'((?:[^'\\]|\\.)*)\u2026'/g)].every((m) => {
    const cut = unescapeJs(m[1]); const at = name.indexOf(cut);
    return at >= 0 && text.includes(name.slice(at + cut.length));
  });
  const filled = tests.filter((a) => filledTitle(a.title)?.test(name) && restHere(a));
  return filled.length > 1 ? { tests: [], ambiguous: filled.length } : { tests: filled };
};

/**
 * The test name of a guard that is a whole script, no test functions in it: it passes when it runs to exit 0
 * (2026-12-19: a guard of assertions at the top of a Python file read no_test every day, its name a description).
 */
const WHOLE_FILE = '(whole file)';

/** Is `name` a test in this file: a title in JS or TS, a `def` in Python, a `func` in Swift, else the name as written. */
const holdsName = (text, name, file) => {
  if (name === WHOLE_FILE) return true;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (/\.[cm]?[jt]sx?$/.test(file)) return holdsTest(text, name);
  if (/\.py$/.test(file)) return new RegExp(`\\bdef\\s+${esc}\\s*\\(`).test(text);
  if (/\.swift$/.test(file)) return new RegExp(`\\bfunc\\s+${esc}\\s*\\(`).test(text);
  return text.includes(name);
};
const expand = (p) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
/** pytest's id of a test function: file::name, or file::Class::name for a method (the class it is indented under). */
const pytestId = (text, abs, name) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => new RegExp(`^\\s*def\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`).test(l));
  const indent = at >= 0 ? /^\s*/.exec(lines[at])[0].length : 0;
  for (let i = at - 1; indent && i >= 0; i--) {
    const m = /^(\s*)class\s+(\w+)/.exec(lines[i]);
    if (m && m[1].length < indent) return `${abs}::${m[2]}::${name}`;
  }
  return `${abs}::${name}`;
};
const isExternal = (e) => e.guard?.kind === 'external' || path.isAbsolute(e.test.file) || e.test.file.startsWith('~');

/** An external guard checked here: found, then run when a runner for it is here. */
function checkExternal(e) {
  if (e.guard?.host && e.guard.host !== host) return { result: 'not_run', detail: `on ${e.guard.host}: a guard run there checks it` };
  const f = expand(e.test.file);
  const abs = path.isAbsolute(f) ? f : path.join(e.guard?.repo ? expand(e.guard.repo) : root, f);
  if (!fs.existsSync(abs)) return { result: 'no_file', detail: `${abs} (on ${here})` };
  if (!holdsName(fs.readFileSync(abs, 'utf-8'), e.test.name, abs)) return { result: 'no_test', detail: `${abs} has no test "${e.test.name}"` };
  if (noRun || !/\.py$/.test(abs)) return { result: 'external', detail: `found on ${here}, not run${noRun ? '' : ' (no runner here for this kind of test)'}` };
  const text = fs.readFileSync(abs, 'utf-8');
  const cwd = e.guard?.repo ? expand(e.guard.repo) : path.dirname(abs);
  if (e.test.name === WHOLE_FILE) return runScript(abs, cwd);
  const r = spawnSync(python, ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', pytestId(text, abs, e.test.name)], { cwd, encoding: 'utf-8', timeout: 5 * 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  // No such interpreter is a runner missing here, not a failing test; a run cut off at its limit failed.
  if (r.error?.code === 'ENOENT') return { result: 'external', detail: `found on ${here}, not run (no python at ${python})` };
  if (r.error || r.signal) return { result: 'failed', detail: `on ${here}: pytest ${r.error?.code === 'ETIMEDOUT' || r.signal ? 'timed out after 5 min' : r.error.message}` };
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  // No pytest here: Python's own unittest runs it (2026-12-19, Walnut VP: a lead's three guards read only
  // `external` on a host whose python3 has no pytest, though unittest ran all ten of the file's tests).
  if (/No module named pytest/.test(out)) return runUnittest(abs, e.test.name, cwd);
  if (r.status === 0) return { result: 'passed', detail: `ran on ${here}` };
  if (r.status === 5) return { result: 'no_test', detail: `pytest found no test "${e.test.name}" in ${abs}` };
  return { result: 'failed', detail: `on ${here}: ${out.slice(-400)}` };
}

/**
 * A Python guard run by `python -m unittest`, where pytest is not installed: the file's own folder discovered,
 * only the test of that name (`-k *.<name>`, matched whole, so a longer name beside it never runs). unittest runs
 * only unittest.TestCase methods: a test it finds none of (a bare pytest function) is `external`, with why,
 * never a missing test; the file was found holding the name already.
 */
function runUnittest(abs, name, cwd) {
  const r = spawnSync(python, ['-m', 'unittest', 'discover', '-s', path.dirname(abs), '-p', path.basename(abs), '-k', `*.${name}`], { cwd, encoding: 'utf-8', timeout: 5 * 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error || r.signal) return { result: 'failed', detail: `on ${here}: unittest ${r.error?.code === 'ETIMEDOUT' || r.signal ? 'timed out after 5 min' : r.error.message}` };
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.status === 0 && /Ran [1-9]\d* tests?/.test(out)) return { result: 'passed', detail: `ran on ${here} with unittest (no pytest here)` };
  if (r.status === 5 || /Ran 0 tests|NO TESTS RAN/.test(out)) return { result: 'external', detail: `found on ${here}, not run: pytest is not installed here and unittest runs only unittest.TestCase methods` };
  return { result: 'failed', detail: `on ${here} with unittest: ${out.slice(-400)}` };
}

/** A guard that is a whole Python script: it ran to exit 0, or it failed with its last lines. */
function runScript(abs, cwd) {
  const r = spawnSync(python, [abs], { cwd, encoding: 'utf-8', timeout: 5 * 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error?.code === 'ENOENT') return { result: 'external', detail: `found on ${here}, not run (no python at ${python})` };
  if (r.error || r.signal) return { result: 'failed', detail: `on ${here}: the script ${r.error?.code === 'ETIMEDOUT' || r.signal ? 'timed out after 5 min' : r.error.message}` };
  if (r.status === 0) return { result: 'passed', detail: `ran on ${here} (the whole script)` };
  return { result: 'failed', detail: `on ${here}: ${`${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-400)}` };
}

/**
 * The files' tests, by file, a few files a vitest run, each run with its own time limit. A run that ends with no report
 * (cut at its limit, or stopped) costs only its own files: each of them is run once more alone, and one that gives no
 * report then either is named with why (2026-12-24: one run held all 89 files, this script's own 20 minute limit cut it
 * on a busy host, and 84 guards read not_run as if something outside had stopped it). A file whose setup failed runs none
 * of its tests, and the report calls each of them skipped: it is run once more alone too, and one that fails again is
 * named with its setup's own error.
 */
function runFiles(files) {
  const byFile = new Map();
  const missing = new Map();
  const noSetup = new Map();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pain-guards-'));
  let n = 0;
  const started = Date.now();
  const run = (batch, limit) => {
    const limitMs = Math.min(limit, totalMs - (Date.now() - started));
    if (limitMs <= 0) return `not started: this runner's ${Math.round(totalMs / 60_000)} minutes were over`;
    const report = path.join(dir, `report-${n++}.json`);
    const from = Date.now();
    const r = spawnSync('bun', ['--bun', 'vitest', 'run', '--config', 'vitest.focus.config.ts', '--reporter=json', '--includeTaskLocation', `--outputFile=${report}`, ...batch],
      { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], timeout: limitMs, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 });
    const took = Date.now() - from;
    let json = null;
    try { json = JSON.parse(fs.readFileSync(report, 'utf-8')); } catch { /* no report */ }
    for (const f of json?.testResults ?? []) {
      const rel = path.relative(root, f.name);
      byFile.set(rel, f.assertionResults ?? []);
      const ranNone = (f.assertionResults ?? []).every((a) => a.status === 'skipped' || a.status === 'pending');
      if (f.status === 'failed' && ranNone) noSetup.set(rel, `the file's setup failed: ${String(f.message ?? '').slice(0, 300)}`);
      else noSetup.delete(rel);
    }
    process.stderr.write(`${batch.length} file(s), ${Math.round(took / 1000)} s, ${json ? 'report read' : 'no report'}\n`);
    if (json) return '';
    return took >= limitMs ? `cut off at this runner's own limit of ${Math.round(limitMs / 1000)} s`
      : `vitest gave no report (exit ${r.status}${r.signal ? `, ${r.signal}` : ''} after ${Math.round(took / 1000)} s): ${(r.stderr ?? '').slice(-300)}`;
  };
  for (let i = 0; i < files.length; i += BATCH_FILES) {
    const batch = files.slice(i, i + BATCH_FILES);
    const again = run(batch, batchLimitMs) ? batch : batch.filter((f) => noSetup.has(f));
    for (const f of again) {
      const why = run([f], aloneLimitMs);
      if (why) missing.set(f, why);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { byFile, missing, noSetup };
}

const results = {};
const toRun = new Map();
for (const e of entries) {
  if (isExternal(e)) { if (!skipExternal) results[e.id] = checkExternal(e); continue; }
  if (externalOnly) continue;
  const rel = path.normalize(e.test.file);
  const abs = path.join(root, rel);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(abs)) { results[e.id] = { result: 'no_file', detail: rel }; continue; }
  if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rel)) { results[e.id] = { result: 'no_test', detail: `${rel} is not a test file` }; continue; }
  const lines = titleLines(fs.readFileSync(abs, 'utf-8'), e.test.name);
  const literal = lines.length > 0;
  if (/\.spec\.[cm]?[jt]sx?$/.test(rel)) { results[e.id] = literal ? { result: 'ci_only', detail: 'a browser spec: CI runs it' } : { result: 'no_test', detail: `${rel} has no test "${e.test.name}"` }; continue; }
  // A title built at run time (it(`${kind}: ...`)) is found in the run's report, not in the text.
  toRun.set(e.id, { rel, name: e.test.name, literal, lines });
}

if (toRun.size && !noRun) {
  const files = [...new Set([...toRun.values()].map((t) => t.rel))];
  const { byFile, missing, noSetup } = runFiles(files);
  for (const [id, t] of toRun) {
    // The test's own title, exactly (a title built at run time is matched the same way, as it ran),
    // or a describe block's: every test in that block counts.
    const { tests, ambiguous } = testsOf(byFile.get(t.rel) ?? [], t.name, t.lines, fs.readFileSync(path.join(root, t.rel), 'utf-8'));
    if (ambiguous) { results[id] = { result: 'not_run', detail: `"${t.name}" fills in the cut-short title of ${ambiguous} tests in the run's report: name the test by its title as written in the file` }; continue; }
    if (!tests.length) {
      const why = missing.get(t.rel);
      results[id] = why ? { result: 'not_run', detail: why }
        : !t.literal ? { result: 'no_test', detail: `${t.rel} has no test "${t.name}"` } : { result: 'not_run', detail: 'not in the run\'s report' };
      continue;
    }
    const failed = tests.filter((a) => a.status !== 'passed' && a.status !== 'skipped' && a.status !== 'pending' && a.status !== 'todo');
    const ran = tests.filter((a) => a.status === 'passed' || failed.includes(a));
    results[id] = failed.length ? { result: 'failed', detail: (failed[0].failureMessages ?? []).join(' ').slice(0, 400) }
      : ran.length ? { result: 'passed' } : { result: 'not_run', detail: noSetup.get(t.rel) ?? 'skipped in the run' };
  }
} else {
  for (const [id] of toRun) results[id] = { result: 'not_run', detail: dry ? 'dry run' : 'not run (--no-run)' };
}

const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf-8' }).stdout?.trim();
const out = { schemaVersion: 1, at: new Date().toISOString(), ...(commit ? { commit } : {}), ...(host ? { host } : {}), results };
if (outFile) fs.writeFileSync(outFile, `${JSON.stringify(out, null, 2)}\n`);
const counts = Object.values(results).reduce((a, r) => ({ ...a, [r.result]: (a[r.result] ?? 0) + 1 }), {});
process.stdout.write(`${JSON.stringify({ entries: entries.length, counts })}\n`);
