/**
 * Which source-reading guards to run first for a change, when there is not time for all that read it.
 *
 * A change under src/ is read by about a thousand of them, twenty minutes of one process. Two things say
 * which one is likely to turn red: it did before, and the words it looks for are in the diff. A word any
 * change holds (`return`, `state`) says nothing, so each counts by how few of the last commits held it.
 */

// A regular expression literal, by what may stand before one.
const REGEX = /(?<=^\s*|[=(,:[!&|?{};\n]\s*|return\s+)\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])*)\/[dgimsuvy]*/g
const STRING = /['"`]([^'"`\n]{4,120})['"`]/g
const NO_WORD = new Set('core test tests from import export const node vitest utf8 this that with when each every which what file files line lines list path name'.split(' '))

/** The words of a guard's own regular expressions and strings: what it looks for, and the names on its lists. */
export function wordsSought(text) {
  const code = text.replace(/^\s*(?:\*|\/\/|\/\*).*$/gm, '')
  const out = new Set()
  const add = (w) => { if (w.length >= 4 && !NO_WORD.has(w)) out.add(w) }
  for (const m of code.matchAll(REGEX)) for (const w of m[1].replace(/\\[a-zA-Z]/g, ' ').match(/[A-Za-z_$][\w$]{3,}/g) ?? []) add(w)
  for (const m of code.matchAll(STRING)) if (!/^\.\.?\//.test(m[1])) for (const w of m[1].match(/[\w$]+/g) ?? []) add(w)
  return out
}

/** The words of a diff (`git show -U0`): its lines and its file names, a camelCase name by its beginnings too. */
export function wordsOf(diff) {
  const out = new Set()
  const lines = diff.split('\n').filter((l) => /^[+-]/.test(l) && l.length < 2000)
  for (const w of lines.join('\n').match(/[\w$]+/g) ?? []) {
    out.add(w)
    for (const m of w.matchAll(/(?<=[a-z0-9])(?=[A-Z])/g)) out.add(w.slice(0, m.index))
  }
  return out
}

/**
 * The guards in the order worth running, cut where their time is spent.
 * `guards`: [{ file, text, seconds, red }], red: how many times it was red before. `recent`: the words of
 * each of the last commits.
 */
export function rankGuards(guards, { diff, recent, budgetS }) {
  const words = wordsOf(diff)
  const held = new Map()
  for (const r of recent) for (const w of r) if (words.has(w)) held.set(w, (held.get(w) ?? 0) + 1)
  const rare = (w) => Math.log((recent.length + 1) / (1 + (held.get(w) ?? 0)))
  const scored = guards.map((g) => {
    let said = 0
    for (const w of wordsSought(g.text)) if (words.has(w)) said += rare(w)
    return { ...g, worth: (said / 40 + g.red) / Math.sqrt(g.seconds + 0.3) }
  }).sort((a, b) => b.worth - a.worth || a.seconds - b.seconds || a.file.localeCompare(b.file))
  let spent = 0
  return scored.filter((g) => spent + g.seconds <= budgetS && ((spent += g.seconds), true)).map((g) => g.file)
}
