/**
 * The known source patterns of a Mac's written-since list: plain globs under /private/tmp, /private/var or /Users (only * as a wildcard).
 * Never one in a per-user temp folder (MAC_USER_TEMP): a process of the run that took the system's TMPDIR writes there too, the sandbox
 * does not deny it, so a glob there could hide the run's own file (VP, 2026-12-06). Those files are listed for a person instead.
 */
export function macKnownPatterns(text: string): RegExp[] {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((g) => {
    if (/^\/(private\/)?var\/folders\//.test(g)) throw new Error(`a known-written pattern may not name a per-user temp folder (/var/folders): its files are listed for a person, never known: ${g}`)
    if (!/^\/(private\/(tmp|var)|Users)\//.test(g) || g.split('/').includes('..') || /[?[\]{}\\\s]/.test(g)) throw new Error(`a known-written pattern must be a plain glob under /private/tmp/, /private/var/ or /Users/ (only * as a wildcard): ${g}`)
    return new RegExp(`^${g.split('*').map((x) => x.replace(/[.+^$()|/]/g, '\\$&')).join('[^/]*')}$`)
  })
}

const escRe = (x: string) => x.replace(/[.+^$()|/\\*?[\]{}]/g, '\\$&')
const NOT_UP = '(?!.*/\\.\\.(?:/|$))'

/**
 * The files the Mac's own land and deploy pipeline writes in the account's cache, a known source of every land that runs there (the
 * run 082512 list was 50 of them, all of these):
 *   ~/.cache/walnut-cloud/{land,deploy,follow,gate,deep,queue,tmp,link,link-relay}/   the tool `walnut-cloud`: the log of a land
 *                       (`land/pick.log`, `land/landed.tsv`), the deploy and follow logs, the gate's work, the deep test's log
 *                       (`deep/run.log`), its queue's takes (`queue/take.*`), its scratch (`tmp/wc.*`), and its host link to clouddev
 *                       (`link/<host>.relay`; `link-relay/{alive,calls.log,lock/pid,out/<call>.json}`, the relay its queue runner asks
 *                       through: ~/walnut-dev/bin/link.sh LINK_RELAY_DIR); a tool outside this repo (docs/reference/testing-pipeline.md
 *                       names its land, deep and live verbs), these folders only (run 312589, 2026-12-06, wrote all of them in 4
 *                       minutes beside a land): not a new folder of it, not any other folder of ~/.cache, and not the land's checkout
 *                       `land/push-repo` (written-since.sh counts it: PIPELINE_CHECKOUT);
 *   ~/.cache/open-walnut/tsc-done/<40 hex>  the record of a web/ type check on an exact commit (this repo's scripts/lib/tsc-done.sh,
 *                       `pending/<40 hex>` the mark while it runs): a file named after a commit, nothing else.
 * Nothing of the run's own root and nothing under ~/.open-walnut is ever matched. The run's own processes cannot write any of these
 * (the sandbox denies ~/.cache/walnut-cloud and ~/.cache/open-walnut: mac-sandbox.ts denyFolders), so they are the pipeline's.
 */
/** The folders of ~/.cache/walnut-cloud the pipeline writes (each as a pattern alternative; `land/` is separate, for its checkout). */
/** A file in a per-user temp folder (`/var/folders/<a>/<b>/T/...`, as written-since.sh prints it, or under /private): listed for a person. */
export const MAC_USER_TEMP = /^\/(?:private\/)?var\/folders\/[^/]+\/[^/]+\/T\/.+$/

export const PIPELINE_FOLDERS: readonly string[] = ['deploy/', 'follow/', 'gate/', 'deep/', 'queue/', 'tmp/', 'link/', 'link-relay/']

export function macPipelinePatterns(home: string): RegExp[] {
  const h = escRe(home.replace(/\/+$/, ''))
  return [
    new RegExp(`^${NOT_UP}${h}/\\.cache/walnut-cloud/(?:land/(?!push-repo(?:/|$))|${PIPELINE_FOLDERS.join('|')}).+$`),
    new RegExp(`^${h}/\\.cache/open-walnut/tsc-done/(?:pending/)?[0-9a-f]{40}$`),
  ]
}

/** The land's checkout, which written-since.sh counts instead of listing (hundreds of files a land). */
export const PIPELINE_CHECKOUT = '.cache/walnut-cloud/land/push-repo'
/** The land's own logs: a count of the checkout is the pipeline's only beside one of these, written in the same window. */
const LAND_LOGS = ['pick.log', 'landed.tsv']

/**
 * written-since.sh's `k <folder> <files>` line of the land's checkout, counted instead of listed (the host returns a long list cut
 * at its start). Returns those lines (`counted`), the rest of the text, and whether a count stands: only when a land's own log
 * (land/pick.log or land/landed.tsv) is listed too, else it is a folder of the pipeline written with no land (a process that is not
 * the pipeline's, for all the list can say).
 */
export function splitPipelineCounts(text: string, home: string): { counted: string[]; rest: string; unbacked: string[] } {
  const h = home.replace(/\/+$/, '')
  const ok = new RegExp(`^k ${escRe(`${h}/${PIPELINE_CHECKOUT}`)} \\d+$`)
  const counted: string[] = []
  const rest: string[] = []
  const lines = text.split('\n')
  for (const l of lines) (ok.test(l.trimEnd()) ? counted : rest).push(l)
  const landLog = lines.some((l) => LAND_LOGS.some((f) => l.trimEnd() === `f ${h}/.cache/walnut-cloud/land/${f}`))
  return { counted, rest: rest.join('\n'), unbacked: landLog ? [] : counted.map((l) => `${l.trimEnd()} (the land's checkout written with no land log in the window)`) }
}

/**
 * The files the operator's own steps write, exactly, each with the steps that write it. Such a file is a NOTE of its own only when its
 * mtime fits those steps' times in operator-steps.txt (operatorStepTimes, byOperatorStep: a quiet window's file within the window, a
 * freeze file within OPERATOR_STEP_WINDOW_S of a freeze step); else it stays a file of unknown source (a path alone says nothing about
 * who wrote it then):
 *   ~/.config/walnut/hold, ~/.cache/walnut-cloud/quiet/window and quiet/window.deploy   `walnut-cloud quiet on|off` (the quiet window
 *                       the run takes, design/mac-step-commands.md Q1, Q2) and the deploy it holds. walnut-cloud's source is not in this
 *                       repo: these names are the ones run 31b55c's written-since.txt and quiet-end.txt showed.
 *   ~/.local/state/open-walnut/deploy-queue/freeze and freeze.tmp.<pid>   scripts/deploy-freeze.sh start|end (F1, F2), the default
 *                       queue folder of scripts/lib/deploy-queue.sh dq_dir (written-since.sh prunes ~/.local/state/open-walnut today).
 * The run's own processes cannot write any of them: the sandbox denies ~/.config/walnut, ~/.cache/walnut-cloud and
 * ~/.local/state/open-walnut (mac-sandbox.ts denyFolders).
 */
export type OperatorStep = 'quiet-on' | 'quiet-off' | 'freeze-start' | 'freeze-end'
export const OPERATOR_STEPS: readonly OperatorStep[] = ['quiet-on', 'quiet-off', 'freeze-start', 'freeze-end']
/** How far from an operator step's time (seconds, either way) a file of that step may have been written. */
export const OPERATOR_STEP_WINDOW_S = 120

/**
 * Each pattern's steps, and how its files are timed: `span` (the quiet window's files: walnut-cloud writes them while the window is
 * open, window.deploy whenever it holds a deploy, as at 21:12 in run 31b55c) is from a quiet-on step minus the margin to the next
 * quiet-off plus the margin (no quiet-off: to the post gate's now); `near` (the freeze's) is the margin around each of its steps.
 */
export function macOperatorPatterns(home: string): Array<{ re: RegExp; steps: readonly OperatorStep[]; timed: 'span' | 'near' }> {
  const h = escRe(home.replace(/\/+$/, ''))
  const quiet: OperatorStep[] = ['quiet-on', 'quiet-off']
  const freeze: OperatorStep[] = ['freeze-start', 'freeze-end']
  return [
    { re: new RegExp(`^${h}/\\.config/walnut/hold$`), steps: quiet, timed: 'span' },
    { re: new RegExp(`^${h}/\\.cache/walnut-cloud/quiet/window(?:\\.deploy)?$`), steps: quiet, timed: 'span' },
    { re: new RegExp(`^${h}/\\.local/state/open-walnut/deploy-queue/freeze(?:\\.tmp\\.\\d+)?$`), steps: freeze, timed: 'near' },
  ]
}

/**
 * operator-steps.txt (the sheet's last part: the operator saves it): one `[operator-step ]<step> <epoch seconds by the Mac's clock>` a
 * line, as F1, F2 and the quiet window's commands print them. Other lines are ignored.
 */
export function operatorStepTimes(text: string | undefined): Array<{ step: OperatorStep; at: number }> {
  const out: Array<{ step: OperatorStep; at: number }> = []
  for (const l of (text ?? '').split('\n')) {
    const m = /^(?:operator-step )?(quiet-on|quiet-off|freeze-start|freeze-end) (\d{9,11})\s*$/.exec(l.trim())
    if (m) out.push({ step: m[1] as OperatorStep, at: Number(m[2]) })
  }
  return out
}

/**
 * Whether `file` (its mtime) is an operator step's own: its path is one of the steps' files, written in its timing (macOperatorPatterns):
 * within a quiet window's span, or near one of the freeze's steps. `postNowS` is the post gate's now (epoch seconds), the end of a quiet
 * window with no quiet-off line.
 */
export function byOperatorStep(file: string, mtime: number | undefined, home: string, steps: ReadonlyArray<{ step: OperatorStep; at: number }>, postNowS?: number): 'step' | 'no-step' | null {
  const p = macOperatorPatterns(home).find((x) => x.re.test(file))
  if (!p) return null
  if (mtime === undefined) return 'no-step'
  const W = OPERATOR_STEP_WINDOW_S
  if (p.timed === 'near') return steps.some((s) => p.steps.includes(s.step) && Math.abs(mtime - s.at) <= W) ? 'step' : 'no-step'
  const offs = steps.filter((s) => s.step === 'quiet-off').map((s) => s.at).sort((a, b) => a - b)
  const open = steps.filter((s) => s.step === 'quiet-on').map((s) => s.at).some((on) => {
    const off = offs.find((t) => t >= on) ?? postNowS ?? on
    return mtime >= on - W && mtime <= off + W
  })
  return open ? 'step' : 'no-step'
}

/**
 * written-since.sh's `<type> <mtime> <path>` lines as `<type> <path>` (what every other reader of the list takes), with each path's
 * mtime apart. An older line without the mtime (`<type> <path>`) is kept as it is; other lines (`k`, notes) are untouched.
 */
export function splitMtimes(text: string): { mtimes: Map<string, number>; rest: string } {
  const mtimes = new Map<string, number>()
  const rest = text.split('\n').map((l) => {
    const m = /^([flo]) (\d+|-) (\/.*)$/.exec(l.trimEnd())
    if (!m) return l
    if (m[2] !== '-') mtimes.set(m[3]!, Number(m[2]))
    return `${m[1]} ${m[3]}`
  })
  return { mtimes, rest: rest.join('\n') }
}
