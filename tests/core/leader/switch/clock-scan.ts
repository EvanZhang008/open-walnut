/**
 * The leader's clocks, read from the source (switch-stop-writers-ratchet.test.ts): every periodic timer of a file
 * under src/, wherever it is started: a `setInterval(` or a `runPeriodic(`. A `setTimeout(` that arms itself again
 * cannot be told from a one-shot by its text: the ratchet lists those it knows by name (REARMING).
 */
import fs from 'node:fs'
import path from 'node:path'

/** A file's code without its comments and string contents (a comment naming a call is not a call). */
export function codeOf(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n').map((l) => l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')).join('\n')
}

/** Where each timer starts in `code`: its offset and kind. */
export function clocksIn(code: string): Array<{ at: number; kind: 'interval' | 'periodic' }> {
  const out: Array<{ at: number; kind: 'interval' | 'periodic' }> = []
  for (const m of code.matchAll(/(?<![\w.])setInterval\(/g)) out.push({ at: m.index!, kind: 'interval' })
  for (const m of code.matchAll(/(?<![\w.])runPeriodic\(/g)) {
    // The definition and its imports are not a start.
    const before = code.slice(Math.max(0, m.index! - 20), m.index!)
    if (/function\s+$/.test(before)) continue
    out.push({ at: m.index!, kind: 'periodic' })
  }
  return out.sort((a, b) => a.at - b.at)
}

export function sourcesUnder(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sourcesUnder(p, out)
    else if (/\.(ts|tsx|mts)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** Every file under `root`/src with at least one clock: its relative path and how many. */
export function clockFiles(root: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const file of sourcesUnder(path.join(root, 'src'))) {
    const n = clocksIn(codeOf(fs.readFileSync(file, 'utf8'))).length
    if (n) out[path.relative(root, file)] = n
  }
  return out
}

/** The `open ... close` span that starts at the first `open` at or after `at` (balanced), with its start. */
export function spanFrom(code: string, at: number, open = '(', close = ')'): { from: number; text: string } {
  let i = code.indexOf(open, at)
  const from = i
  if (i < 0) return { from: -1, text: '' }
  for (let depth = 0; i < code.length; i++) {
    if (code[i] === open) depth++
    else if (code[i] === close && --depth === 0) break
  }
  return { from, text: code.slice(from, i + 1) }
}

/**
 * Where a `setTimeout(` arms its own function again: a call of a function (or method, or arrow kept in a name)
 * inside whose body it stands, named in the timer's own call (`setTimeout(tick, ms)`, `setTimeout(() => this.look(id), ms)`).
 * A self re-arming timer is a clock in all but name.
 */
export function rearmingIn(code: string): number[] {
  const out: number[] = []
  const defs: Array<{ name: string; from: number; to: number }> = []
  const defRe = /(?:function\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]*)?=>|^\s*(?:private\s+|public\s+|protected\s+|static\s+|async\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^{=]*)?\{)/gm
  for (const m of code.matchAll(defRe)) {
    const name = m[1] ?? m[2] ?? m[3]
    if (!name || /^(if|for|while|switch|catch|function|return)$/.test(name)) continue
    const brace = code.indexOf('{', m.index! + m[0].length - 1)
    if (brace < 0) continue
    const body = spanFrom(code, brace, '{', '}')
    defs.push({ name, from: body.from, to: body.from + body.text.length })
  }
  // armKept (src/lib/kept-work.ts) is a setTimeout a test's end can cancel: a clock all the same.
  for (const m of code.matchAll(/(?<![\w.])(?:setTimeout|armKept)\(/g)) {
    const at = m.index!
    const call = spanFrom(code, at).text
    const inside = defs.filter((d) => d.from < at && at < d.to)
    if (inside.some((d) => new RegExp(`(?<![\\w$])${d.name.replace(/\$/g, '\\$')}\\b`).test(call))) out.push(at)
  }
  return out
}

/** Every file under `root`/src with a self re-arming setTimeout: its relative path and how many. */
export function rearmingFiles(root: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const file of sourcesUnder(path.join(root, 'src'))) {
    const n = rearmingIn(codeOf(fs.readFileSync(file, 'utf8'))).length
    if (n) out[path.relative(root, file)] = n
  }
  return out
}

/**
 * Every module a server file starts with a `start*` function, as the import specifier it names, in each shape the
 * source uses:
 *  - `import('x').then((m) => m.startY())`, the body read up to the next `import(` or `.catch` (240 characters at
 *    most). The match stops at `.then(`, so a starter on the very next line is found too (2026-12-06: the match once
 *    took the 240 characters with it, and twelve starters that followed another one closely were never seen);
 *  - `const { startY } = await import('x')`;
 *  - `(await import('x')).startY(`;
 *  - `const m = await import('x')` with `m.startY(` after it;
 *  - `const [{ startY }, b] = await Promise.all([import('x'), import('z')])`, each name paired with its import by place;
 *  - `import { startY } from 'x'` at the top of the file.
 */
export function starterSpecs(server: string): string[] {
  const specs = new Set<string>()
  const starts = /\bstart[A-Z]\w*\(/
  for (const m of server.matchAll(/import\(\s*'([^']+)'\s*\)\s*\.then\((?=([\s\S]{0,240}))/g)) {
    if (starts.test(m[2]!.split('.catch')[0]!.split(/\bimport\(/)[0]!)) specs.add(m[1]!)
  }
  for (const m of server.matchAll(/const\s*\{([^}]*)\}\s*=\s*await\s+import\(\s*'([^']+)'\s*\)/g)) {
    if (/\bstart[A-Z]\w*/.test(m[1]!)) specs.add(m[2]!)
  }
  for (const m of server.matchAll(/\(\s*await\s+import\(\s*'([^']+)'\s*\)\s*\)\s*\.\s*start[A-Z]\w*\(/g)) specs.add(m[1]!)
  for (const m of server.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+import\(\s*'([^']+)'\s*\)/g)) {
    const after = server.slice(m.index! + m[0].length, m.index! + m[0].length + 2000)
    if (new RegExp(`(?<![\\w$.])${m[1]!.replace(/\$/g, '\\$')}\\s*\\.\\s*start[A-Z]\\w*\\(`).test(after)) specs.add(m[2]!)
  }
  for (const m of server.matchAll(/(?:const|let)\s*\[([^\]]*)\]\s*=\s*await\s+Promise\.all\(\s*\[([^\]]*)\]/g)) {
    // The names split at the commas outside braces: `{ a, b }, c` is two places.
    const places = m[1]!.replace(/\{[^}]*\}/g, (b) => b.replace(/,/g, ';')).split(',')
    const imports = [...m[2]!.matchAll(/import\(\s*'([^']+)'\s*\)/g)].map((i) => i[1]!)
    places.forEach((place, i) => { if (/\bstart[A-Z]\w*/.test(place) && imports[i]) specs.add(imports[i]!) })
  }
  for (const m of server.matchAll(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)'/gm)) {
    if (/\bstart[A-Z]\w*/.test(m[1]!)) specs.add(m[2]!)
  }
  return [...specs].sort()
}

/** The `(...)` span that starts at the first `(` at or after `at` (balanced). */
export function spanAt(code: string, at: number, open = '(', close = ')'): string {
  let i = code.indexOf(open, at)
  const from = i
  for (let depth = 0; i < code.length; i++) {
    if (code[i] === open) depth++
    else if (code[i] === close && --depth === 0) break
  }
  return code.slice(from, i + 1)
}

/** The body of a function, method or arrow named `name` in `code`, or ''. */
export function definitionOf(code: string, name: string): string {
  const m = new RegExp(`(?:function\\s+${name}\\s*\\(|(?:const|let)\\s+${name}\\s*=|\\b${name}\\s*\\([^)]*\\)\\s*(?::[^{=]*)?\\{)`).exec(code)
  if (!m) return ''
  const brace = code.indexOf('{', m.index)
  return brace < 0 ? '' : spanAt(code, brace, '{', '}')
}

/** A timer at `at` asks `gate` (a call's text): in its own call, or in a function its call names. */
export function asksAt(code: string, at: number, gate: string): boolean {
  const span = spanAt(code, at)
  if (span.includes(gate)) return true
  const named = [...span.matchAll(/(?<![\w.])([A-Za-z_$][\w$]*)\b(?=\s*[(,)])/g)].map((m) => m[1]!)
  return named.some((n) => !/^(setInterval|setTimeout|runPeriodic|void|async|await|if|return)$/.test(n) && definitionOf(code, n).includes(gate))
}

/** One ask for a background job's turn (src/core/background-turns.ts) in a file's code. */
export interface TurnAsk {
  at: number
  call: 'backgroundTurn' | 'withBackgroundTurn'
  /** The turn's name as written, up to a `:` or an interpolation (`history-ready:${host}` is `history-ready`). */
  name: string
  /** Whether `gate` is asked once the turn is granted: after `await turn`, or inside the job withBackgroundTurn runs. */
  gatedAfterGrant: (gate: string) => boolean
}

/**
 * Every ask for a turn in `code` (its comments out: codeOf). A direct `backgroundTurn(` must await its
 * promise as `await turn` (the shape every asker uses); the gate counts only in the 400 characters
 * after that await.
 */
export function turnAsksIn(code: string): TurnAsk[] {
  const out: TurnAsk[] = []
  for (const m of code.matchAll(/(?<![\w.$])(withBackgroundTurn|backgroundTurn)\(\s*['`]([\w.-]*)/g)) {
    const at = m.index!
    const call = m[1] as TurnAsk['call']
    out.push({
      at, call, name: m[2]!,
      gatedAfterGrant: (gate) => {
        if (call === 'withBackgroundTurn') return spanAt(code, at).includes(gate)
        const after = code.slice(at, at + 600)
        const granted = after.indexOf('await turn')
        return granted > 0 && after.slice(granted, granted + 400).includes(gate)
      },
    })
  }
  return out
}

/** The files under src/ that ask for turns themselves (background-turns.ts and runPeriodic's own ask left out), with their asks. */
export function turnAskers(root: string): Record<string, TurnAsk[]> {
  const skip = new Set([path.join('src', 'core', 'background-turns.ts'), path.join('src', 'core', 'periodic-task.ts')])
  const out: Record<string, TurnAsk[]> = {}
  for (const file of sourcesUnder(path.join(root, 'src'))) {
    const rel = path.relative(root, file)
    if (skip.has(rel)) continue
    const asks = turnAsksIn(codeOf(fs.readFileSync(file, 'utf8')))
    if (asks.length) out[rel] = asks
  }
  return out
}
