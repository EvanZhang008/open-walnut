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
/**
 * The places outside the run's root where the run's sandbox lets a run process write (mac-sandbox.ts renderSandboxProfile denies
 * file-write* everywhere else): this account's per-user temp and cache folders under /var/folders (T and C). A file there may be the
 * run's own, so it is judged as before (in-temp.txt, or of unknown source); a file written anywhere else outside the root was not
 * written by a sandboxed run process itself (the sandbox refuses it and logs a denial), but see macServiceWritten.
 * Keep this in step with the profile's own allow list.
 */
export const MAC_RUN_WRITABLE_OUTSIDE_ROOT = /^\/(?:private\/)?var\/folders\/[^/]+\/[^/]+\/(?:T|C)\/.+$/
/**
 * The places a system service writes on a process's behalf: ~/Library and /Library (ReportCrash's crash reports, cfprefsd's
 * preferences, securityd's keychains, the caches and saved states of frameworks), and all of /var/folders (lsd's 0 folder, the
 * per-user caches). The service is the writer there, outside the run's sandbox, so neither the sandbox's refusals (byUnsandboxed)
 * nor a folder the profile denies prove whose such a file is: it stays of unknown source (a person reads it), or is a crash of the
 * run's own (macRunCrashReport). Two proofs of their own (mac-evidence.ts): a preference (the profile denies user-preference-write,
 * S5 showed it, 0 run denials) and a crash report whose own pid and path are none of the run's (crashReportsOf).
 */
export const macServiceWritten = (home: string): RegExp => new RegExp(`^(?:${escRe(home.replace(/\/+$/, ''))}/Library/|/Library/|/(?:private/)?var/folders/)`)
/**
 * The names a crash report of the run's own programs has in ~/Library/Logs/DiagnosticReports (ReportCrash names it by the process:
 * `bun-2026-12-07-190559.ips`, `node_..._<host>.cpu_resource.diag`): bun, node, B's daemon (its name, or cut at 16 letters), git,
 * ssh, perl, sh, bash and the Walnut programs. Only the names are read (written-since.sh), never a report's content.
 */
export const macRunCrashReport = (home: string): RegExp => new RegExp(`^${escRe(home.replace(/\/+$/, ''))}/Library/Logs/DiagnosticReports/(?:bun|node|daemon-darwin-ar(?:m64)?|git|ssh|perl|sh|bash|claude|walnut[A-Za-z0-9._-]*?)[-_.][^/]*$`)
/**
 * A preference file (the top level of ~/Library/Preferences, as written-since.sh lists it) whose domain names the run: a run root's
 * name or a run's decoy (wrb-<run>...), bun (as a word of the domain: com.oven-sh.bun, not "bundle"), B's daemon (daemon-darwin),
 * walnut-rehearsal. Such a file stays a FAIL whatever else holds.
 */
export const prefNamesRun = (file: string): boolean => {
  const domain = (file.split('/').pop() ?? '').replace(/\.plist.*$/, '')
  return /wrb-[0-9a-f]+/.test(domain) || /(?:^|[._-])bun(?:[._-]|$)/.test(domain) || /daemon-darwin/.test(domain) || /walnut-rehearsal/.test(domain)
}
/** The top level of the account's ~/Library/Preferences (where cfprefsd keeps each domain's plist). */
export const macPrefFile = (home: string): RegExp => new RegExp(`^${escRe(home.replace(/\/+$/, ''))}/Library/Preferences/[^/]+$`)
/** A crash report's process as sandbox-denials.sh (C2) read it from the report: its own pid and path, and whether it is the run's. */
export interface CrashProcess { pid: number | null; path: string | null; verdict: 'run' | 'not-run' | 'unknown' }
/** sandbox-denials.sh's `--- crash reports since the marker` section, by file; empty when it has none (an older script). */
export function crashReportsOf(denials: string | undefined): Map<string, CrashProcess> {
  const out = new Map<string, CrashProcess>()
  const m = /^--- crash reports since the marker[^\n]*\n([\s\S]*?)(?=^--- |(?![\s\S]))/m.exec(denials ?? '')
  for (const l of (m?.[1] ?? '').split('\n')) {
    const x = /^(\/[^\t]+)\tpid (\d+|-)\tpath ([^\t]+)\t(run|not-run|unknown)$/.exec(l.trimEnd())
    if (x) out.set(x[1]!, { pid: x[2] === '-' ? null : Number(x[2]), path: x[3] === '-' ? null : x[3]!, verdict: x[4] as CrashProcess['verdict'] })
  }
  return out
}
/** The account's ~/Library/Logs/DiagnosticReports, top level (ReportCrash's reports). */
export const macCrashReportFile = (home: string): RegExp => new RegExp(`^${escRe(home.replace(/\/+$/, ''))}/Library/Logs/DiagnosticReports/[^/]+$`)
/** A preference domain's plist, as cfprefsd stores it: <home>/Library/Preferences/<domain>.plist. */
export const prefPlistOf = (home: string, domain: string): string => `${home.replace(/\/+$/, '')}/Library/Preferences/${domain}.plist`
/**
 * The self test's decoys of a run root (prepare.sh, S5), the one spelling: the write decoy beside the root (<root>-decoy-w), the
 * preference decoy domain (<root's name>-decoy-p) and its plist. prepare.sh, the fake's prepare.sh and sandbox-denials.sh spell them
 * in shell; tests/scripts/mac-sandbox.test.ts holds those equal to this.
 */
export function selfTestDecoys(root: string): { write: string; prefDomain: string; prefPlist: (home: string) => string } {
  const R = root.replace(/\/+$/, '')
  const prefDomain = `${R.split('/').pop()}-decoy-p`
  return { write: `${R}-decoy-w`, prefDomain, prefPlist: (home) => prefPlistOf(home, prefDomain) }
}
/** Whether the self test showed the sandbox refusing a preference, with its control: both lines `selftest: PASS ...`, exactly. */
export const selftestRefusedPref = (selftest: string | undefined): boolean => selftest !== undefined
  && /^selftest: PASS a preference cannot be written\s*$/m.test(selftest) && /^selftest: PASS control: a preference can be written outside the sandbox\s*$/m.test(selftest)
/**
 * Whether the self test (prepare.sh, S5; mac-sandbox.ts SELFTEST_CHECKS) showed the sandbox refusing a write outside the root, with
 * its control (the same write outside the sandbox works): both lines `selftest: PASS ...`, exactly. Old evidence has neither.
 */
export const selftestRefusedWrite = (selftest: string | undefined): boolean => selftest !== undefined
  && /^selftest: PASS a file outside the root cannot be written\s*$/m.test(selftest) && /^selftest: PASS control: a file outside the root can be written outside the sandbox\s*$/m.test(selftest)
/** The self test's own write outside the root (its control, outside the sandbox): /private/tmp/wrb-<run>-decoy-w/, removed by the cleanup. */
export const SELFTEST_WRITE_DECOY = /^\/(?:private\/)?tmp\/wrb-[0-9a-f]+-decoy-w(?:\/|$)/

/** What the Mac's own deploy keeps in the account's temp folder (scripts/deploy-committed.sh, scripts/dev-prod.sh). */
const DEPLOY_TEMP = /^open-walnut-(?:build|stage|dev-prod)\./
/**
 * The entries of the per-user temp folder by the first name under it, most first, so a person reads who wrote where: a name that carries
 * a run's (wrb-<run>) by itself and first, the deploy's named as such.
 */
export function tempGroups(entries: readonly string[], most = 8): string[] {
  const n = new Map<string, number>()
  for (const e of entries) {
    const top = e.replace(/ \(type \w\)$/, '').split('/T/')[1]!.split('/')[0]!
    const key = /wrb-[0-9a-f]+/.test(e) ? `${top} (NAMES A RUN)` : DEPLOY_TEMP.test(top) ? "the Mac's own deploy (open-walnut-build, -stage, -dev-prod)" : top
    n.set(key, (n.get(key) ?? 0) + 1)
  }
  const run = (k: string) => (k.endsWith('(NAMES A RUN)') ? 1 : 0)
  const all = [...n].sort((a, b) => run(b[0]) - run(a[0]) || b[1] - a[1]).map(([k, c]) => `${c} ${k}`)
  return all.length > most ? [...all.slice(0, most), `${all.length - most} more folder(s)`] : all
}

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
/**
 * The pipeline's own logs of a push to GitHub, of ~/.cache/walnut-cloud: a count of the checkout is the pipeline's only beside one of
 * these, written in the same window. A land writes its pick log and record (land/pick.log, land/landed.tsv); the follower, which
 * pushes the Mac's main to GitHub with no land (run 6960f5, 2026-12-10, after the Mac was back), its count of tries
 * (follow/push-tries), which walnut-cloud's follow_push_check writes just before `walnut-cloud push` (join_github, in this
 * checkout). Not follow/push-tried: that one is touched also when the push is then skipped (WALNUT_CLOUD_FOLLOW_NO_PUSH).
 */
const PUSH_LOGS = ['land/pick.log', 'land/landed.tsv', 'follow/push-tries']

/**
 * written-since.sh's `k <folder> <files>` line of the land's checkout, counted instead of listed (the host returns a long list cut
 * at its start). Returns those lines (`counted`), the rest of the text, and whether a count stands: only when a push's own log
 * (PUSH_LOGS) is listed too, else it is a folder of the pipeline written with no push (a process that is not the pipeline's, for all
 * the list can say).
 */
export function splitPipelineCounts(text: string, home: string): { counted: string[]; rest: string; unbacked: string[] } {
  const h = home.replace(/\/+$/, '')
  const ok = new RegExp(`^k ${escRe(`${h}/${PIPELINE_CHECKOUT}`)} \\d+$`)
  const counted: string[] = []
  const rest: string[] = []
  const lines = text.split('\n')
  for (const l of lines) (ok.test(l.trimEnd()) ? counted : rest).push(l)
  const pushLog = lines.some((l) => PUSH_LOGS.some((f) => l.trimEnd() === `f ${h}/.cache/walnut-cloud/${f}`))
  return { counted, rest: rest.join('\n'), unbacked: pushLog ? [] : counted.map((l) => `${l.trimEnd()} (the land's checkout written with no land or push log in the window)`) }
}

/**
 * The files of the operator's own quiet window (`walnut-cloud quiet on|off`, run outside the sheet), exactly:
 * ~/.config/walnut/hold, ~/.cache/walnut-cloud/quiet/window and quiet/window.deploy. walnut-cloud writes them while the window is open
 * (window.deploy when it holds a deploy, as at 21:12 in run 31b55c); its source is not in this repo: these names are the ones run
 * 31b55c's written-since.txt and quiet-end.txt showed. Such a file is a NOTE of its own only when its mtime is within a window of
 * operator-steps.txt (a quiet-on minus OPERATOR_STEP_WINDOW_S to the next quiet-off plus it; no quiet-off: to the post gate's now);
 * else it stays a file of unknown source (a path alone says nothing about who wrote it then). The run's own processes cannot write
 * them: the sandbox denies ~/.config/walnut and ~/.cache/walnut-cloud (mac-sandbox.ts denyFolders). The deploy freeze's file is under
 * ~/.local/state/open-walnut, which written-since.sh prunes: it is never listed, so it has no pattern here.
 */
export type OperatorStep = 'quiet-on' | 'quiet-off'
/** The margin (seconds) on either side of a quiet window that a file of it may have been written in. */
export const OPERATOR_STEP_WINDOW_S = 120

export function macOperatorPatterns(home: string): RegExp[] {
  const h = escRe(home.replace(/\/+$/, ''))
  return [new RegExp(`^${h}/\\.config/walnut/hold$`), new RegExp(`^${h}/\\.cache/walnut-cloud/quiet/window(?:\\.deploy)?$`)]
}

/** operator-steps.txt (the sheet's operator steps: the operator saves it): one `[operator-step ]quiet-on|quiet-off <epoch by the Mac's clock>` a line. Other lines are ignored. */
export function operatorStepTimes(text: string | undefined): Array<{ step: OperatorStep; at: number }> {
  const out: Array<{ step: OperatorStep; at: number }> = []
  for (const l of (text ?? '').split('\n')) {
    const m = /^(?:operator-step )?(quiet-on|quiet-off) (\d{9,11})\s*$/.exec(l.trim())
    if (m) out.push({ step: m[1] as OperatorStep, at: Number(m[2]) })
  }
  return out
}

/**
 * Whether `file` is the operator's quiet window's own: its path is one of the window's files (null when it is not), and its mtime is in
 * a window (`window`), or no window holds it (`outside`), or it has no mtime to tell (`no-mtime`). `postNowS` is the post gate's now
 * (epoch seconds), the end of a window with no quiet-off line.
 */
export function byOperatorStep(file: string, mtime: number | undefined, home: string, steps: ReadonlyArray<{ step: OperatorStep; at: number }>, postNowS?: number): 'window' | 'outside' | 'no-mtime' | null {
  if (!macOperatorPatterns(home).some((re) => re.test(file))) return null
  if (mtime === undefined) return 'no-mtime'
  const W = OPERATOR_STEP_WINDOW_S
  const offs = steps.filter((s) => s.step === 'quiet-off').map((s) => s.at).sort((a, b) => a - b)
  const open = steps.filter((s) => s.step === 'quiet-on').map((s) => s.at).some((on) => {
    const off = offs.find((t) => t >= on) ?? postNowS ?? on
    return mtime >= on - W && mtime <= off + W
  })
  return open ? 'window' : 'outside'
}

/**
 * written-since.sh's `f|l <mtime> <path>` lines as `f|l <path>` (what every other reader of the list takes), with each path's mtime
 * apart. An `o` line (gone by the time it was read: no mtime) is `o <path>` as before; an older line without the mtime is kept as it
 * is; other lines (`k`, notes) are untouched.
 */
export function splitMtimes(text: string): { mtimes: Map<string, number>; rest: string } {
  const mtimes = new Map<string, number>()
  const rest = text.split('\n').map((l) => {
    const m = /^([fl]) (\d+) (\/.*)$/.exec(l.trimEnd())
    if (!m) return l
    mtimes.set(m[3]!, Number(m[2]))
    return `${m[1]} ${m[3]}`
  })
  return { mtimes, rest: rest.join('\n') }
}
