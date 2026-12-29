/**
 * The files of a diff (`git diff -U0 --no-renames`) where nothing but comments changed. What picks the tests to run
 * first asks it: a pass that reworded the comments of 60 test files a commit took the whole time of the check
 * after a land and every place of the deep test's browser specs, and the changes landed beside it ran none.
 * Any doubt reads as code: another kind of file, a new or deleted one, a line that moved, a line inside a block
 * comment with no star, a block opened or closed around code, a directive (`// @...`, `/// <...`).
 */
const KIND = /\.(ts|tsx|js|mjs|cjs|swift)$/
const EDGE = /^(\{?\/\*+|\*+\/\}?)$/
const code = (line) => {
  const l = line.trim()
  if (/^(\/\/\s*@|\/\/\/\s*<|(\/\*+|\*)\s*@vitest)/.test(l) || EDGE.test(l)) return l
  if (/^\/\//.test(l) || /^\{?\/\*.*\*\/\}?$/.test(l) && !/\*\/.*\*\//.test(l)) return ''
  // A line of a block comment reads as prose (two words side by side); `* 60` or `* scale` may be a product.
  // One that opens or closes the block leaves its edge, which both sides must have.
  const [, opens, words, closes] = /^(\{?\/\*+(?!\/))?(.*?)(\*+\/\}?)?$/.exec(l)
  if ((opens || /^\*/.test(l)) && !words.includes('*/') && /^\*?$|[^\x00-\x7f]|[A-Za-z]{2,}[)"'`,;:.]{0,2} [("'`]?[A-Za-z]{2,}|^\*? +\S+[.,:;!?]$/.test(words.trim())) return `${opens ? '/*' : ''}${closes ? '*/' : ''}`
  // A comment at the end of a line: its slashes are in no string when every quote before them is closed.
  for (const m of l.matchAll(/\s+\/\/ /g)) if (['"', "'", '`'].every((q) => l.slice(0, m.index).split(q).length % 2)) return l.slice(0, m.index)
  return l
}

export function commentOnly(diff) {
  const only = new Set(), more = new Set()
  for (const part of diff.split(/^(?=diff --git )/m)) {
    const name = /^\+\+\+ b\/(.*?)\t?$/m.exec(part)?.[1]
    if (!name) continue
    const words = KIND.test(name) && !/^--- \/dev\/null$/m.test(part) && part.split(/^(?=@@ )/m).slice(1).every((hunk) => {
      const side = (sign) => hunk.split('\n').slice(1).filter((l) => l[0] === sign).map((l) => code(l.slice(1))).filter(Boolean).join('\n')
      return side('-') === side('+')
    })
    ;(words ? only : more).add(name)
  }
  return new Set([...only].filter((f) => !more.has(f))) // several diffs one after another may name a file twice
}
