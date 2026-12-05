/** The known source patterns of a Mac's written-since list: plain globs under /private/tmp, /private/var or /Users (only * as a wildcard). */
export function macKnownPatterns(text: string): RegExp[] {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((g) => {
    if (!/^\/(private\/(tmp|var)|Users)\//.test(g) || g.split('/').includes('..') || /[?[\]{}\\\s]/.test(g)) throw new Error(`a known-written pattern must be a plain glob under /private/tmp/, /private/var/ or /Users/ (only * as a wildcard): ${g}`)
    return new RegExp(`^${g.split('*').map((x) => x.replace(/[.+^$()|/]/g, '\\$&')).join('[^/]*')}$`)
  })
}

const escRe = (x: string) => x.replace(/[.+^$()|/\\*?[\]{}]/g, '\\$&')
const NOT_UP = '(?!.*/\\.\\.(?:/|$))'

/**
 * The files the Mac's own land and deploy pipeline writes in the account's cache, a known source of every land that runs there (the
 * run 082512 list was 50 of them, all of these):
 *   ~/.cache/walnut-cloud/{land,deploy,follow,gate}/   the tool `walnut-cloud`: the checkout and log of a land (`land/push-repo`,
 *                       `land/pick.log`, `land/landed.tsv`), the deploy and follow logs, the gate's work; a tool outside this repo
 *                       (docs/reference/testing-pipeline.md names its land, deep and live verbs), its own folders only: not
 *                       `~/.cache/walnut-cloud/tmp`, not any other folder of ~/.cache;
 *   ~/.cache/open-walnut/tsc-done/<40 hex>  the record of a web/ type check on an exact commit (this repo's scripts/lib/tsc-done.sh,
 *                       `pending/<40 hex>` the mark while it runs): a file named after a commit, nothing else.
 * Nothing of the run's own root and nothing under ~/.open-walnut is ever matched.
 */
export function macPipelinePatterns(home: string): RegExp[] {
  const h = escRe(home.replace(/\/+$/, ''))
  return [
    new RegExp(`^${NOT_UP}${h}/\\.cache/walnut-cloud/(?:land|deploy|follow|gate)/.+$`),
    new RegExp(`^${h}/\\.cache/open-walnut/tsc-done/(?:pending/)?[0-9a-f]{40}$`),
  ]
}

/**
 * written-since.sh's `k <folder> <files>` lines: one of the four pipeline folders above, counted instead of listed (the host returns
 * a long list cut at its start). Returns the folders' lines that are exactly those (known), and the rest of the text.
 */
export function splitPipelineCounts(text: string, home: string): { counted: string[]; rest: string } {
  const h = home.replace(/\/+$/, '')
  const ok = new RegExp(`^k ${escRe(h)}/\\.cache/walnut-cloud/(?:land|deploy|follow|gate) \\d+$`)
  const counted: string[] = []
  const rest: string[] = []
  for (const l of text.split('\n')) (ok.test(l.trimEnd()) ? counted : rest).push(l)
  return { counted, rest: rest.join('\n') }
}
