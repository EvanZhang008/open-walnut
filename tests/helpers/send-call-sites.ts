/**
 * Every call in src/ that puts a line into a session (a send, a raw enqueue, a start), with the
 * `source:` literals named in the call. Shared by the guards that classify send sources, such as
 * tests/core/sessions/send-sender-guard.test.ts (who counts as a person).
 */
import fs from 'node:fs';
import path from 'node:path';
import { blankComments } from './source-literals';

export const ROOT = path.resolve(__dirname, '../..');
export const SRC = path.join(ROOT, 'src');

export function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

const CALL = /\b(sendMessageToSession|deliverToSession|enqueueMessage|startSessionForTask|quickStartSession|continueTaskConversation|performSessionSend|performMobileLaunch|getOrCreateLaneSession)\(|sessionRunner\.startSession\(/g;

export interface Site {
  file: string; fn: string; line: number;
  /** The `source:` literals near the call (a window of the text after it; `<name>` for a name). */
  sources: string[];
  /** Every sender expression inside the call's own arguments: `source: <expr>`, or `source` for the shorthand. */
  exprs: string[];
}

/** Every call that puts a line into a session, with the `source:` literals named in the call. */
export function callSites(): Site[] {
  return walk(SRC).flatMap((f) => callSitesIn(path.relative(ROOT, f), fs.readFileSync(f, 'utf8')));
}

/** The calls of one file's text (`file` is its path from the repo root). */
export function callSitesIn(file: string, text: string): Site[] {
  const sites: Site[] = [];
  const lines = text.split('\n');
  // An apostrophe in a comment among the arguments opens no string.
  const code = blankComments(text);
  const call = new RegExp(CALL.source, 'g');
  for (let m = call.exec(text); m; m = call.exec(text)) {
    if (/function\s+$/.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
    const line = text.slice(0, m.index).split('\n').length;
    if (/^\s*(\/\/|\*|\/\*)/.test(lines[line - 1])) continue;
    const window = text.slice(m.index, m.index + 900);
    const sources = [...window.matchAll(/source:\s*(?:'([^']+)'|`([^`]+)`|([A-Za-z_][\w.]*))/g)].slice(0, 3)
      .map((x) => x[1] ?? x[2] ?? `<${x[3]}>`);
    const args = balanced(code, m.index + m[0].length - 1);
    sites.push({ file, fn: m[1] ?? 'startSession', line, sources, exprs: senderExprs(args) });
  }
  return sites;
}

/** The text inside the bracket at `open` up to its match, skipping strings. */
function balanced(text: string, open: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c) && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** One expression from `from` to its top-level `,` or closing bracket. */
function exprAt(text: string, from: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) { if (depth === 0) return text.slice(from, i).trim(); depth--; }
    else if (c === ',' && depth === 0) return text.slice(from, i).trim();
  }
  return text.slice(from).trim();
}

/** The sender expressions named in a call's arguments (a key `source:`, or the shorthand `source`). */
function senderExprs(args: string): string[] {
  const out: string[] = [];
  for (const m of args.matchAll(/(?<![\w.$])source\s*:(?!:)/g)) out.push(exprAt(args, m.index! + m[0].length));
  for (const _ of args.matchAll(/(?<=[{,]\s*)source(?=\s*[,}])/g)) out.push('source');
  return out;
}

/** Every `const NAME = 'value'` in src/ (a send source named by a constant), by name. */
export function sourceConstants(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const f of walk(SRC)) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*(?::\s*\w+\s*)?=\s*'([^']+)'/g)) {
      (out.get(m[1]) ?? out.set(m[1], new Set()).get(m[1])!).add(m[2]);
    }
  }
  return out;
}

/** Split `expr` at its first top-level occurrence of `op`, or null. */
function splitTop(expr: string, op: string): [string, string] | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) depth--;
    else if (depth === 0 && expr.startsWith(op, i)) return [expr.slice(0, i).trim(), expr.slice(i + op.length).trim()];
  }
  return null;
}

/**
 * Every value a sender expression can take, or null when it cannot be read from the text: a string
 * literal, a constant of src/, both branches of a `?:`, both sides of `??` or `||`, and a route's
 * `routeSource('x', ...)` / `startRouteSource('x', ...)`, or a relay's `relayedSourceOf('x', ...)` (its own source, or `api-agent` for a session).
 */
export function resolveSource(expr: string, consts: Map<string, Set<string>>): string[] | null {
  const e = expr.replace(/\s+as\s+const$/, '').trim();
  if (/^\(.*\)$/s.test(e) && balanced(e, 0).length === e.length - 2) return resolveSource(e.slice(1, -1), consts);
  const lit = e.match(/^'([^'\\]*)'$/) ?? e.match(/^"([^"\\]*)"$/) ?? e.match(/^`([^`$\\]*)`$/);
  if (lit) return [lit[1]];
  const q = splitTop(e, '?');
  if (q && !q[1].startsWith('?') && !q[1].startsWith('.')) {
    const branches = splitTop(q[1], ':');
    if (!branches) return null;
    const a = resolveSource(branches[0], consts);
    const b = resolveSource(branches[1], consts);
    return a && b ? [...new Set([...a, ...b])] : null;
  }
  for (const op of ['??', '||']) {
    const sides = splitTop(e, op);
    if (!sides) continue;
    const a = resolveSource(sides[0], consts);
    const b = resolveSource(sides[1], consts);
    return a && b ? [...new Set([...a, ...b])] : null;
  }
  const route = e.match(/^(?:routeSource|startRouteSource|relayedSourceOf)\(\s*'([^']+)'/);
  if (route) return [route[1], 'api-agent'];
  if (/^[A-Z][A-Z0-9_]*$/.test(e) && consts.has(e)) return [...consts.get(e)!];
  return null;
}
