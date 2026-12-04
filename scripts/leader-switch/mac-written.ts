/** The known source patterns of a Mac's written-since list: plain globs under /private/tmp, /private/var or /Users (only * as a wildcard). */
export function macKnownPatterns(text: string): RegExp[] {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((g) => {
    if (!/^\/(private\/(tmp|var)|Users)\//.test(g) || g.split('/').includes('..') || /[?[\]{}\\\s]/.test(g)) throw new Error(`a known-written pattern must be a plain glob under /private/tmp/, /private/var/ or /Users/ (only * as a wildcard): ${g}`)
    return new RegExp(`^${g.split('*').map((x) => x.replace(/[.+^$()|/]/g, '\\$&')).join('[^/]*')}$`)
  })
}
