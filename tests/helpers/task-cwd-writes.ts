/**
 * Every write of a task's folder in src/: a call to addTask / updateTask / updateTaskRaw whose patch
 * names a `cwd` key (`cwd:` or the shorthand `cwd`) at its own level, and a direct `task.cwd =`
 * assignment. Each must also name `cwd_host` (Task.cwd_host: the host that folder lives on) or go
 * through the one helper, folderRecord (src/core/sessions/folder-record.ts; engine-switch-place.ts
 * takeoverPlace builds its patch with it). Read by
 * tests/core/sessions/task-cwd-host-guard.test.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, SRC, walk } from './send-call-sites';

export interface CwdWrite {
  file: string; line: number; fn: string;
  /** The write names its folder's host: a `cwd_host` key, or the folderRecord helper. */
  hosted: boolean;
}

const CALL = /\b(addTask|updateTask|updateTaskRaw)\(/g;
const ASSIGN = /\b\w+\.cwd\s*=(?!=)/g;
/** A patch that names the host: a `cwd_host` key, or a spread of a helper that writes both. */
const HOST = /\bcwd_host\b|\b(?:folderRecord|takeoverPlace)\(/;

/** Every folder write in src/. */
export function cwdWrites(): CwdWrite[] {
  return walk(SRC).flatMap((f) => cwdWritesIn(path.relative(ROOT, f), fs.readFileSync(f, 'utf8')));
}

/** The folder writes of one file's text (`file` is its path from the repo root). */
export function cwdWritesIn(file: string, raw: string): CwdWrite[] {
  // Comments and string contents blanked (same offsets, newlines kept): an apostrophe in a comment
  // or a `cwd` in a string is no code.
  const text = codeOnly(raw);
  const lineAt = (i: number) => text.slice(0, i).split('\n').length;
  const out: CwdWrite[] = [];
  for (const m of text.matchAll(CALL)) {
    // A declaration (`function updateTask(`), not a call.
    if (/function\s+$/.test(text.slice(Math.max(0, m.index! - 12), m.index!))) continue;
    const open = m.index! + m[0].length - 1;
    const args = text.slice(open + 1, closing(text, open));
    // A `cwd` key of the patch, or a helper's spread that writes the folder.
    if (!patchKeys(args).has('cwd') && !/\b(?:folderRecord|takeoverPlace)\(/.test(args)) continue;
    out.push({ file, line: lineAt(m.index!), fn: m[1], hosted: HOST.test(args) });
  }
  // A create's input built before the call (`const input = {...}`, `const createInput = {...}`).
  for (const m of text.matchAll(/\bconst\s+(input|\w+Input)\s*(?::[^=]+)?=\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const body = text.slice(open, closing(text, open) + 1);
    if (!patchKeys(`${body}`).has('cwd')) continue;
    out.push({ file, line: lineAt(m.index!), fn: `const ${m[1]}`, hosted: HOST.test(body) });
  }
  // A task row's field set directly (task-manager's own writes): `cwd_host` named beside it.
  if (file.endsWith('src/core/task-manager.ts')) {
    for (const m of text.matchAll(ASSIGN)) {
      const line = lineAt(m.index!);
      // updateTask's folder branch: the host is decided in the same block, a few lines on.
      const near = text.split('\n').slice(Math.max(0, line - 3), line + 14).join('\n');
      out.push({ file, line, fn: 'task.cwd =', hosted: HOST.test(near) });
    }
    // addTask's own row: the input's folder copied into the new task.
    for (const m of text.matchAll(/\bcwd\s*:\s*input\.cwd\b/g)) {
      const line = lineAt(m.index!);
      const near = text.split('\n').slice(Math.max(0, line - 2), line + 3).join('\n');
      out.push({ file, line, fn: 'addTask row', hosted: HOST.test(near) });
    }
  }
  return out;
}

/** `text` with comments and string contents replaced by spaces (newlines kept). */
function codeOnly(text: string): string {
  let out = '';
  let i = 0;
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (c === '/' && n === '/') { const e = text.indexOf('\n', i); const end = e < 0 ? text.length : e; out += blank(text.slice(i, end)); i = end; continue; }
    if (c === '/' && n === '*') { const e = text.indexOf('*/', i + 2); const end = e < 0 ? text.length : e + 2; out += blank(text.slice(i, end)); i = end; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\\') j++;
        // A template's `${...}` is code: kept as is (a nested string in it is rare; blanked whole).
        j++;
      }
      out += c + blank(text.slice(i + 1, j)) + (j < text.length ? c : '');
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** The index of the bracket closing the one at `open` (code-only text). */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ('({['.includes(text[i])) depth++;
    else if (')}]'.includes(text[i]) && --depth === 0) return i;
  }
  return text.length;
}

/**
 * The keys a write's patch names at its own level: those of an object literal argument, of the
 * object an updater `(cur) => ({...})` or `=> { ... return {...} }` gives, and of a conditional
 * spread in either (`...(x ? { cwd } : {})`). A key of a nested value (`params: { cwd }`) is not
 * the task's.
 */
export function patchKeys(args: string): Set<string> {
  const keys = new Set<string>();
  // The open brackets: 'obj' an object literal, 'body' a function body (`=> {`), 'spread' the parens
  // of `...(`, 'paren' any other. An object counts a level of the patch unless it sits right in a
  // spread's parens (it adds to the object around it); a function body adds none.
  const stack: Array<{ kind: 'obj' | 'body' | 'spread' | 'paren'; was: number }> = [];
  let level = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    const before = args.slice(Math.max(0, i - 8), i);
    if (c === '(' || c === '[') { stack.push({ kind: c === '(' && /\.\.\.\s*$/.test(before) ? 'spread' : 'paren', was: level }); continue; }
    if (c === '{') {
      const kind = /=>\s*$/.test(before) ? 'body' : 'obj';
      stack.push({ kind, was: level });
      if (kind === 'obj' && stack[stack.length - 2]?.kind !== 'spread') level++;
      continue;
    }
    if (c === ')' || c === ']' || c === '}') { const top = stack.pop(); if (top) level = top.was; continue; }
    if (level !== 1 || stack[stack.length - 1]?.kind !== 'obj' || /[\w$.]/.test(args[i - 1] ?? ' ')) continue;
    const key = args.slice(i).match(/^([A-Za-z_$][\w$]*)\s*(?=:(?!:)|,|\})/);
    if (!key) continue;
    // A key follows the object's `{` or a `,` (past blanks).
    const prev = args.slice(0, i).replace(/\s+$/, '');
    if (prev.endsWith('{') || prev.endsWith(',')) keys.add(key[1]);
    i += key[1].length - 1;
  }
  return keys;
}
