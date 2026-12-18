/**
 * What tests/web/key-draws-registry.test.ts reads off the source: the draws React makes in the
 * background (web/src and the plugins kept in this repo), every text box of web/src, and what the
 * largest page bodies subscribe to. Plain node, so `node tests/helpers/key-draws-scan.ts` prints
 * all of it as the registry holds it (for a first fill or a look at what changed).
 *
 * Every scan takes its sources as a map of path to text, so a test can hand it a file that is not
 * there and see the registry go red for it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { boxSites, type BoxSite } from './text-box-sites.ts';

const REPO = path.resolve(import.meta.dirname, '../..');
const WEB = path.join(REPO, 'web/src');
/** Plugin pages kept in this repo: drawn by the same React, outside web/src. */
const PLUGIN_ROOTS = ['plugin-store', 'examples/plugins'];
/** What the plugin API hands a plugin of the host's React (packages/plugin-api/src/react.ts). */
const PLUGIN_API = 'packages/plugin-api/src/react.ts';

/** What is on screen at Home: the page itself and the shell around every page. */
export const HOME_ROOTS = ['pages/MainPage.tsx', 'components/layout/AppShell.tsx', 'components/common/PageFind.tsx', 'components/quickbar/QuickBarHost.tsx'];

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(WEB, spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return null;
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  for (const ext of ['.tsx', '.ts', '/index.tsx', '/index.ts']) if (fs.existsSync(base + ext)) return base + ext;
  return null;
}

/** Code only: a tag or a call named in a comment is prose. */
export function withoutComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, lead: string) => lead + ' '.repeat(c.length - lead.length));
}

/** Every file a root can draw: what it imports, and what those import (a lazy import too; `import type` draws nothing). Relative to web/src. */
export function drawnFrom(roots: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const stack = roots.map((r) => path.join(WEB, r));
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:import|export)\s(?!type\s)[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const to = resolveImport(file, m[1] ?? m[2]!);
      if (to) stack.push(to);
    }
  }
  return new Set([...seen].map((f) => path.relative(WEB, f)));
}

/** How many text boxes each file of web/src draws, by file (relative to web/src). */
export function boxFiles(sites: readonly BoxSite[] = boxSites()): Record<string, number> {
  const out: Record<string, number> = {};
  for (const site of sites) {
    const rel = path.relative('web/src', site.file);
    out[rel] = (out[rel] ?? 0) + 1;
  }
  return out;
}

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(p);
  }
  return out;
}

/** The sources a background scan reads: web/src by its own relative paths, the repo's plugin pages by theirs from the repo root. */
export function backgroundSources(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of walk(WEB)) out[path.relative(WEB, file)] = fs.readFileSync(file, 'utf8');
  for (const root of PLUGIN_ROOTS) for (const file of walk(path.join(REPO, root))) out[path.relative(REPO, file)] = fs.readFileSync(file, 'utf8');
  return out;
}

/** The three ways React is asked for a draw in the background, and the tag that draws its children so. */
const STARTS = ['startTransition', 'useDeferredValue', 'useTransition'] as const;
/**
 * A hook that starts one for each caller, on the caller's own value: every call of it is a site,
 * in the caller's file. A new such hook goes here (a file of hooks or utils that starts a
 * background draw says which it is: REGISTRY.background `wrapper`).
 */
export const WRAPPERS = ['useDeferredQuery'] as const;

export interface BackgroundScan {
  /** Sites by file: calls of the three, of a transition's own start (`const [, go] = useTransition()`), of a wrapper, and <Activity> tags. */
  sites: Record<string, number>;
  /** Spellings the count cannot follow, each with its file: red until written plainly. */
  unreadable: string[];
}

const count = (src: string, re: RegExp) => [...src.matchAll(re)].length;

/** The background draws of `sources` (backgroundSources() by default). */
export function scanBackground(sources: Record<string, string> = backgroundSources()): BackgroundScan {
  const sites: Record<string, number> = {};
  const unreadable: string[] = [];
  for (const [file, text] of Object.entries(sources)) {
    const src = withoutComments(text);
    let n = count(src, /\b(?:startTransition|useDeferredValue|useTransition)\s*(?:<[^>()]*>)?\(/g);
    n += count(src, /<(?:React\.)?Activity\b/g);
    // A transition's own start under another name: each call of it starts one.
    for (const m of src.matchAll(/\[\s*\w*\s*,\s*(\w+)\s*\]\s*=\s*(?:React\.)?useTransition\s*\(/g)) {
      if (m[1] !== 'startTransition') n += count(src, new RegExp(`\\b${m[1]}\\s*\\(`, 'g'));
    }
    for (const wrapper of WRAPPERS) {
      n += count(src, new RegExp(`\\b${wrapper}\\s*(?:<[^>()]*>)?\\(`, 'g')) - count(src, new RegExp(`\\bfunction\\s+${wrapper}\\s*(?:<[^>()]*>)?\\(`, 'g'));
    }
    if (n) sites[file] = n;
    // Under another name, the calls are not seen.
    for (const m of src.matchAll(/\b(startTransition|useDeferredValue|useTransition|Activity)\s+as\s+(\w+)/g)) unreadable.push(`${file}: ${m[1]} imported as ${m[2]}`);
    // Handed on as a value (`.then(startTransition)`, `const run = startTransition`): whoever calls it is not seen.
    const body = src.replace(/\bimport\s[^;]*?from\s*['"][^'"]+['"]/g, '');
    for (const m of body.matchAll(/\b(startTransition|useDeferredValue|useTransition)\b(?!\s*(?:<[^>()]*>)?\()/g)) {
      const after = body.slice(m.index! + m[1]!.length, m.index! + m[1]!.length + 40);
      const own = /^\s*\]\s*=\s*(?:React\.)?useTransition\b/.test(after);
      // A plugin API file's whole job is to hand them on: it has its own list (pluginApiHands).
      if (!own && file !== PLUGIN_API) unreadable.push(`${file}: ${m[1]} handed on as a value`);
    }
  }
  return { sites, unreadable };
}

/** Which of them the plugin API hands a plugin: what a plugin outside this repo starts with one is seen by no scan. */
export function pluginApiHands(text = fs.readFileSync(path.join(REPO, PLUGIN_API), 'utf8')): string[] {
  const src = withoutComments(text);
  return [...STARTS, 'Activity'].filter((name) => new RegExp(`\\bexport\\s+(?:const|function)\\s+${name}\\b|\\bexport\\s*\\{[^}]*\\b${name}\\b`).test(src));
}

/** Hooks that keep no state of their own and read nothing that changes: they never draw a component again. */
const DRAWS_NOTHING = new Set(['useRef', 'useMemo', 'useEffect', 'useLayoutEffect', 'useCallback', 'useLeanCallback', 'useCommittedRef', 'useId', 'useImperativeHandle', 'useInsertionEffect']);

/**
 * What one component's body subscribes to: every hook it calls that can draw it again, by name
 * (React 19's `use(SomeContext)` as `use(SomeContext)`), and how many states of its own it keeps.
 * `opens`: the line that opens the component, as a pattern; the body runs to the next line that
 * closes a top-level block. `text`: the file's source (read from web/src by default).
 */
export function subscriptionsOf(file: string, opens: RegExp, text = fs.readFileSync(path.join(WEB, file), 'utf8')): { hooks: string[]; states: number } {
  const lines = withoutComments(text).split('\n');
  const from = lines.findIndex((l) => opens.test(l));
  if (from < 0) throw new Error(`${file}: no line matches ${opens}`);
  const to = lines.findIndex((l, i) => i > from && /^\}\)?;?\s*$/.test(l));
  const body = lines.slice(from, to < 0 ? undefined : to).join('\n');
  const names = [...body.matchAll(/\b(use[A-Z]\w*)\s*(?:<[^>()]*>)?\(/g)].map((m) => m[1]!);
  const contexts = [...body.matchAll(/\buse\s*\(\s*([\w.]+)/g)].map((m) => `use(${m[1]})`);
  const states = names.filter((n) => n === 'useState' || n === 'useReducer').length;
  const hooks = [...new Set([...names.filter((n) => n !== 'useState' && n !== 'useReducer' && !DRAWS_NOTHING.has(n)), ...contexts])].sort();
  return { hooks, states };
}

/** The page bodies whose reads are listed: Home's two largest components and the Org page. */
export const BODIES = {
  MainPage: { file: 'pages/MainPage.tsx', opens: /^export function MainPage\(/ },
  TodoPanel: { file: 'components/tasks/TodoPanel.tsx', opens: /^export const TodoPanel = memo\(function TodoPanel\(/ },
  OrgPage: { file: 'pages/OrgPage.tsx', opens: /^export function OrgPage\(/ },
} as const;

/**
 * `file` (from the repo root) as it was where this branch left the main line, or null when it was
 * not there or no main line is known here (a clone without history). A ratchet compares with it:
 * a number pinned in the test's own file can be raised in the change that needs it raised.
 */
export function atBase(file: string): string | null {
  const git = (args: string[]) => { try { return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  for (const ref of [process.env.WALNUT_DIFF_BASE, 'refs/trunk/main', 'upstream/main', 'origin/main', 'main']) {
    const base = ref ? git(['merge-base', 'HEAD', ref]) : '';
    if (!base) continue;
    try { return execFileSync('git', ['show', `${base}:${file}`], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const home = drawnFrom(HOME_ROOTS);
  console.log('boxes', JSON.stringify(boxFiles(), null, 1));
  console.log('boxes on Home', JSON.stringify(Object.keys(boxFiles()).filter((f) => home.has(f))));
  console.log('background', JSON.stringify(scanBackground(), null, 1));
  console.log('plugin API hands', JSON.stringify(pluginApiHands()));
  for (const [name, at] of Object.entries(BODIES)) console.log(name, JSON.stringify(subscriptionsOf(at.file, at.opens)));
}
