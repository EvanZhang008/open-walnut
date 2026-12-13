/**
 * What the web build reaches in the server's source never loads a WASM package. The browser build
 * follows every import of web/src into src/, dynamic `import()` included (Rollup bundles a lazy chunk
 * too), and Vite cannot load a WASM module there: 2026-12-13 a pure rule the web reads
 * (src/core/org/close-only-ask.ts, through threads-model.ts and user-kind.ts) gained a lazy import of
 * the task store, which reaches the token counter (@anthropic-ai/tokenizer -> tiktoken's .wasm), and
 * every production deploy failed at `web:build` for hours.
 *
 * The walk is enumerated from the files, so a new import on any path from the web into src/ that leads
 * to such a package fails here, naming the chain.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const webSrc = path.join(root, 'web/src');
const serverSrc = path.join(root, 'src');

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? (e.name === 'node_modules' ? [] : files(p)) : /\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : [];
  });
}

/** Import specifiers of a source file: static, side-effect and dynamic with a string literal. Type-only imports are erased. */
function specifiers(code: string): string[] {
  const body = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const out: string[] = [];
  for (const m of body.matchAll(/^\s*import\s+(type\s+)?[^'"]*?from\s*['"]([^'"]+)['"]/gm)) if (!m[1]) out.push(m[2]);
  for (const m of body.matchAll(/^\s*export\s+(type\s+)?[^'"]*?from\s*['"]([^'"]+)['"]/gm)) if (!m[1]) out.push(m[2]);
  for (const m of body.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) out.push(m[1]);
  // `import('x').Name` in a type position is erased; `import('x').then(...)` is a real load.
  for (const m of body.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)(\.(?!then\b)\w)?/g)) if (!m[2]) out.push(m[1]);
  return out;
}

function resolveLocal(from: string, spec: string): string | null {
  const base = path.resolve(path.dirname(from), spec);
  const stem = base.replace(/\.(js|mjs|cjs|jsx)$/, '');
  for (const c of [base, `${stem}.ts`, `${stem}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

const packageName = (spec: string) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');

function packageDir(pkg: string): string | null {
  for (const nm of [path.join(root, 'web/node_modules'), path.join(root, 'node_modules')]) {
    const d = path.join(nm, pkg);
    if (fs.existsSync(path.join(d, 'package.json'))) return d;
  }
  return null;
}

function hasWasmFile(dir: string, depth = 0): boolean {
  if (depth > 3) return false;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    if (e.isFile() && e.name.endsWith('.wasm')) return true;
    if (e.isDirectory() && hasWasmFile(path.join(dir, e.name), depth + 1)) return true;
  }
  return false;
}

/** Whether a package or its installed dependency tree ships a .wasm module. */
function reachesWasm(pkg: string, seen = new Set<string>()): boolean {
  if (seen.has(pkg)) return false;
  seen.add(pkg);
  const dir = packageDir(pkg);
  if (!dir) return false;
  if (hasWasmFile(dir)) return true;
  const deps = Object.keys((JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {});
  return deps.some((d) => reachesWasm(d, seen));
}

describe('the web build reaches no WASM package through the server source', () => {
  it('every src/ file the web imports, statically or lazily, leads to no package that ships .wasm', () => {
    const via = new Map<string, string>();
    const queue: string[] = [];
    for (const f of files(webSrc)) {
      for (const s of specifiers(fs.readFileSync(f, 'utf8'))) {
        if (!s.startsWith('.')) continue;
        const r = resolveLocal(f, s);
        if (r && r.startsWith(serverSrc + path.sep) && !via.has(r)) { via.set(r, path.relative(root, f)); queue.push(r); }
      }
    }
    expect(queue.length).toBeGreaterThan(10);
    const wasm: string[] = [];
    const checked = new Map<string, boolean>();
    while (queue.length) {
      const f = queue.shift()!;
      for (const s of specifiers(fs.readFileSync(f, 'utf8'))) {
        if (s.startsWith('.')) {
          const r = resolveLocal(f, s);
          if (r && !via.has(r)) { via.set(r, path.relative(root, f)); queue.push(r); }
          continue;
        }
        if (s.startsWith('node:')) continue;
        const pkg = packageName(s);
        if (!checked.has(pkg)) checked.set(pkg, reachesWasm(pkg));
        if (checked.get(pkg)) {
          const chain: string[] = [];
          for (let at: string | undefined = path.relative(root, f); at && chain.length < 12; at = via.get(path.join(root, at))) chain.push(at);
          wasm.push(`${pkg} <- ${chain.join(' <- ')}`);
        }
      }
    }
    expect(wasm).toEqual([]);
    // A server-side switch read in the browser reads the server's default, never the user's setting: the web is
    // handed the value instead (review r33 r2: settle-seen-switch.ts must stay out of the web build).
    const serverOnly = ['src/core/org/settle-seen-switch.ts'].filter((f) => via.has(path.join(root, f)));
    expect(serverOnly, 'a server switch module reached from web/src').toEqual([]);
  });
});
