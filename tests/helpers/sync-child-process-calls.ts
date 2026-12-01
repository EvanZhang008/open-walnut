/**
 * Counts the synchronous child-process calls in a module's code (comments already stripped), whatever
 * the local name: the three sync exports of child_process (`execSync`, `execFileSync`, `spawnSync`) are
 * followed through `import { execSync as run }`, `import * as cp` / `import cp` (`cp.execSync(`),
 * `const { execFileSync: run } = require('child_process')`, `const run = cp.spawnSync`,
 * `const run = use.execSync ?? nodeExecSync` and the like (a name bound to a known one is known too).
 * A call through a member (`x.execSync(`, `x['execSync'](`) always counts.
 */
const SYNC = ['execSync', 'execFileSync', 'spawnSync']
const SYNC_ALT = SYNC.join('|')
const MODULE = `['"](?:node:)?child_process['"]`

export function syncChildProcessNames(code: string): Set<string> {
  const names = new Set<string>(SYNC)
  // import { execSync as run, spawnSync } from 'node:child_process'
  for (const m of code.matchAll(new RegExp(`import\\s+(?:type\\s+)?[^;'"]*?\\{([^}]*)\\}\\s*from\\s*${MODULE}`, 'g'))) {
    for (const part of m[1]!.split(',')) {
      const [from, , to] = part.trim().split(/\s+/)
      if (from && SYNC.includes(from) && to) names.add(to)
    }
  }
  // const { execFileSync: run, spawnSync } = require('child_process') / await import('child_process') / any object
  for (const m of code.matchAll(new RegExp(`\\{([^{}]*)\\}\\s*=`, 'g'))) {
    for (const part of m[1]!.split(',')) {
      const [key, alias] = part.trim().split(/\s*:\s*/)
      if (key && SYNC.includes(key.trim()) && alias) names.add(alias.trim().replace(/\s*=.*$/, ''))
    }
  }
  // const run = cp.execSync / use.execFileSync ?? nodeExecFileSync / run2 = run: a name bound to a known one is
  // known too. Only a bare reference (a path, or paths joined by ?? or ||) binds one; an object or a call that
  // merely holds the name does not.
  for (let grew = true; grew;) {
    grew = false
    for (const m of code.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*([^;\n]*)/g)) {
      const name = m[1]!
      if (names.has(name)) continue
      const alts = m[2]!.replace(/[()]/g, ' ').split(/\?\?|\|\|/).map((x) => x.trim())
      if (!alts.every((x) => /^[\w$.]+$/.test(x))) continue
      if (alts.some((x) => names.has(x.split('.').pop()!))) { names.add(name); grew = true }
    }
  }
  return names
}

export function countSyncChildProcessCalls(code: string): number {
  const names = syncChildProcessNames(code)
  let n = 0
  // A call by a local name (not the definition of a function of that name, nor a member of something else).
  const bare = new RegExp(`(?<![\\w$.])(?<!function\\s)(?:${[...names].map((x) => x.replace(/\$/g, '\\$')).join('|')})\\s*\\(`, 'g')
  n += (code.match(bare) ?? []).length
  // A call through a member: cp.execSync(, raw.execFileSync(, Bun.spawnSync(, x['execSync'](
  n += (code.match(new RegExp(`\\.(?:${SYNC_ALT})\\s*\\(`, 'g')) ?? []).length
  n += (code.match(new RegExp(`\\[\\s*['"](?:${SYNC_ALT})['"]\\s*\\]\\s*\\(`, 'g')) ?? []).length
  return n
}
