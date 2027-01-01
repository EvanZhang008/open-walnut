/**
 * A new version of Walnut going live never loads a page again under someone who may be reading it. In
 * view, the page says a newer build is there (StaleBuildPill) and the reload is the reader's press.
 *
 * Until 2026-12-28 the rule was "never by itself, hidden or not": a hidden page that reloaded after 20
 * seconds did so 54 times a day and came back at the top of its list (2026-12-24). That left a window
 * its reader keeps open on one old build all day, through 46 deploys, with none of the day's fixes. So
 * the web page alone may now move itself, while nobody uses it, on the conditions of web/src/utils/self-move.ts:
 * ten minutes hidden without a break, or an hour in view with the keyboard and no input, nothing on it a reload would end, the server answering with
 * another build right then, never a second time for a build whose reload brought the old one again; and it
 * checks that it came back where the reader last saw it, turning itself off in that browser for that build
 * when it did not. No time between two moves is asked for beyond those ten minutes, which each page counts
 * anew: a window whose reader is away through several deploys has the newest build when he is back.
 * This holds that there is one such place, that each condition is in it, and that none has an opt-out;
 * what each condition does is held in tests/web/self-move.test.ts.
 *
 * The Mac app's two shells load nothing for a newer build, as before: their page moves itself.
 *
 * Not counted, because the page would be broken or frozen without it: a page whose own files are
 * gone from the server reloads to recover, hidden or as its start ends (initStaleAssetRecovery), a page whose process ended is
 * loaded again, and a page that holds too much memory gets a new process, which loads the page
 * again. Not covered here: the Mac app on WebKit loads the console again when a server it owns
 * restarts (desktop/main.swift loadWebUI).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PAGE_RULES, PageJudge } from '../../desktop/electron/src/page-rules.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8')
/** The code alone: a comment may name what is gone. */
const code = (file: string): string => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
const count = (source: string, what: RegExp): number => source.match(what)?.length ?? 0
/** A member of a Swift type or a TypeScript class, from its head to its closing brace. */
const bodyOf = (source: string, head: string): string => {
  const from = source.indexOf(head)
  expect(from, `${head} not found`).toBeGreaterThanOrEqual(0)
  return source.slice(from, source.indexOf('\n    }\n', from))
}
/** The web app's code, read once: every file but the module the rule lives in. */
let web: Array<[string, string]> | null = null
const webCode = (): Array<[string, string]> => web ??= (fs.readdirSync(path.join(ROOT, 'web/src'), { recursive: true }) as string[])
  .map((f) => f.split(path.sep).join('/'))
  .filter((f) => /\.tsx?$/.test(f) && f !== 'utils/stale-assets.ts')
  .map((f) => [f, code(`web/src/${f}`)])
const webFilesWith = (word: string): string[] => webCode().filter(([, source]) => source.includes(word)).map(([f]) => f).sort()

describe('a newer build never loads a page again under its reader', () => {
  it('the web page: under its reader the one reload for a newer build is the press on the notice; away from him, the one rule of self-move.ts', () => {
    const stale = code('web/src/utils/stale-assets.ts')
    // The one rule, wired once, over the page's real clock, visibility and storage: nothing hands it another.
    expect(webFilesWith('createSelfMove(')).toEqual(['utils/self-move.ts'])
    expect(count(stale, /createSelfMove\(/g)).toBe(1)
    expect(webFilesWith('initStaleBuildUpgrade')).toEqual(['main.tsx'])
    expect(code('web/src/main.tsx')).toMatch(/initStaleBuildUpgrade\(\s*\)/)
    expect(webFilesWith('reloadForUpgrade')).toEqual(['components/common/StaleBuildPill.tsx'])
    expect(stale, 'the old reload, 20 seconds after a page is hidden').not.toMatch(/RELOAD_HIDDEN_TAB|reloadWhenHidden|HIDDEN_GRACE_MS/)

    const rule = code('web/src/utils/self-move.ts')
    expect(count(rule, /\breload\(\)/g), 'one reload, after every condition').toBe(1)
    expect(rule).toMatch(/AWAY_MS = 10 \* 60_000/)
    const whyNot = rule.slice(rule.indexOf('const whyNot'), rule.indexOf('const heldBy'))
    expect(rule).toMatch(/IDLE_MS = 60 \* 60_000/)
    // Whether he is here comes first, before anything a later rule may add: both waits, then the keyboard.
    expect(whyNot).toMatch(/d\.hidden\(\) !== \(hiddenSince !== null\) \|\| wait\(\) > 0\) return HERE/)
    expect(whyNot).toMatch(/hiddenSince === null && !d\.focused\(\)\)/)
    for (const later of ["'turned off'", "'the last move to it changed nothing'", 'd.page.holds()']) expect(whyNot.indexOf(later), later).toBeGreaterThan(whyNot.lastIndexOf('HERE'))
    expect(rule).toMatch(/hiddenSince !== null \? AWAY_MS - \(d\.now\(\) - hiddenSince\) : IDLE_MS - \(d\.now\(\) - quietSince\)/)
    // The input heard is a time and nothing more, passive, and only while a newer build is served.
    expect(count(stale, /passive: true/g)).toBe(2)
    expect(rule).toMatch(/d\.onActivity\(\(hand\) => \{ quietSince = d\.now\(\); if \(hand && leaving !== null\) stayAfterAll\(\); \}\)/)
    // The keyboard is the browser's own word for it, and a sleep of the machine is no time away: both waits begin again.
    expect(stale).toMatch(/focused: \(\) => document\.hasFocus\(\),/)
    expect(rule).toMatch(/> WOKE_MS\) \{\s*quietSince = d\.now\(\);\s*if \(hiddenSince !== null\) hiddenSince = quietSince;\s*plan\(\);/)
    // The switch is the server's, in the answer that names the build, and off for everyone until a person changes this line.
    expect(rule).toMatch(/SELF_MOVE_DEFAULT = false;/)
    expect(stale).toMatch(/selfMove: res\?\.selfMove/)
    // No code of the web app keeps it, copies it or writes it: a browser could turn it on again for everyone.
    expect(webCode().filter(([, source]) => /open-walnut-self-move|SELF_MOVE_SWITCH/.test(source)).map(([f]) => f)).toEqual([])
    // What stops a loop is the pair of builds, not a time: what the last move was from and to, against what runs and what is served.
    expect(whyNot).toMatch(/from === running && tried === to\)/)
    expect(whyNot.replace('quietSince = d.now();', ''), 'the one time asked about is how long he has been away').not.toMatch(/d\.now\(\)/)
    // Asked again after the server answered, with its answer, and the note of what was on screen and what the
    // move is are kept before the page goes.
    const attempt = rule.slice(rule.indexOf('const attempt'), rule.indexOf('const offVisibility'))
    expect(count(attempt, /whyNot\(/g)).toBe(2)
    expect(count(attempt, /d\.served\(\)/g), 'one answer for the build and the switch').toBe(1)
    expect(attempt).toMatch(/if \(!switchSays\(answer\.selfMove\)\) \{ why = 'switched off'; return; \}/)
    expect(attempt.indexOf('d.served()')).toBeLessThan(attempt.indexOf('whyNot(served)'))
    for (const kept of ['keep(d.session, SELF_MOVE_NOTE_KEY', 'keep(d.session, SELF_MOVE_LAST_KEY']) {
      expect(attempt.indexOf(kept), kept).toBeGreaterThan(attempt.indexOf('whyNot(served)'))
      expect(attempt.indexOf(kept), kept).toBeLessThan(attempt.indexOf('d.reload()'))
    }
    // Nothing of it is a file asked for at the move: beside a restart that fetch fails, and the recovery takes over.
    for (const f of ['stale-assets', 'self-move', 'self-move-page']) expect(code(`web/src/utils/${f}.ts`), f).not.toMatch(/import\(\s*['"][^'"]*self-move/)
    expect(stale).toMatch(/import \{ selfMovePage \} from '\.\/self-move-page'/)
    // In the entry of every window, so it brings none of the Threads list's own code there.
    expect(code('web/src/components/org/thread-list-read.ts')).not.toMatch(/^\s*(import|export .* from)\b/m)
    for (const f of ['utils/self-move-page', 'components/org/thread-row-read']) expect(code(`web/src/${f}.ts`), f).not.toMatch(/^import (?!type\b)[^;]*(cards-soon|thread-focus|thread-cards-tree|thread-list-bar)/m)
    // What it moved is checked on the page it loaded.
    expect(count(stale, /checkSelfMove\(/g)).toBe(1)
  })

  it('the Mac app on Chromium: under the size that gets a new process, the judge holds every page', () => {
    const HOUR = 3_600_000
    const T = 1_000 * HOUR
    const lived = new PageJudge()
    let n = 0
    for (const mb of [0, 600, PAGE_RULES.warnMB, PAGE_RULES.recycleMB - 1]) {
      for (const idleMs of [0, 60_000, PAGE_RULES.awayMs, HOUR, 24 * HOUR]) {
        for (const ageMs of [0, PAGE_RULES.minAgeMs, 24 * HOUR]) {
          for (const visible of [true, false]) {
            const sample = { mb, ageMs, idleMs, visible, stale: true }
            const label = JSON.stringify(sample)
            expect(new PageJudge().verdict(sample, T), label).toEqual({ act: 'hold' })
            // And one judge that lives through them all, a minute apart.
            lived.sampled(T + n * 60_000)
            expect(lived.verdict(sample, T + n++ * 60_000), label).toEqual({ act: 'hold' })
          }
        }
      }
    }
    // Memory is the only reason there is, and the judge reads `stale` nowhere: it is the sample's field alone.
    const rules = code('desktop/electron/src/page-rules.ts')
    const reasons = /export type Reason = (.*)/.exec(rules)?.[1].split('|').map((r) => r.trim()).sort()
    expect(reasons).toEqual([`'footprint'`, `'footprint_forced'`])
    expect(count(rules, /\bstale\b/g)).toBe(1)
    // What acts on the judge restarts a page in one place, never reloads one, and uses `stale` for the log alone.
    const care = code('desktop/electron/src/page-care.ts')
    expect(care).not.toMatch(/stale_bundle|new_build/)
    expect(care).not.toMatch(/\.(reload|reloadIgnoringCache|loadURL)\(/)
    expect(count(care, /host\.restart\(/g)).toBe(1)
    const stale = care.split('\n').filter((line) => /\bstale\b/.test(line))
    expect(stale).toHaveLength(2)
    for (const line of stale) expect(line, 'a use of `stale` that is not the sample or the log').toMatch(/stale: !!this\.bundle|servedBundle/)
  })

  it('the Mac app on WebKit: no way from a newer bundle to a recycle, and no reload but after a crash', () => {
    const policy = code('desktop/WebContentPolicy.swift')
    expect(policy).not.toMatch(/staleBundle|idleForStaleBundle/)
    expect(bodyOf(policy, 'func verdict(for sample: WebContentSample')).not.toContain('bundleStale')
    const reasons = /enum RecycleReason: String \{([\s\S]*?)\n\}/.exec(policy)?.[1].match(/case (\w+)/g)?.sort()
    expect(reasons).toEqual(['case footprint', 'case footprintForced'])
    const watchdog = code('desktop/WebContentWatchdog.swift')
    // The one reload is the page's after its process ended.
    expect(watchdog).not.toContain('reloadFromOrigin')
    expect(count(watchdog, /\.reload\(\)/g)).toBe(1)
    expect(bodyOf(watchdog, 'func pageProcessDidTerminate()')).toMatch(/\.reload\(\)/)
    // A recycle starts from the policy's verdict or the press on the memory notice (its function and
    // three calls), and the newer bundle is read twice: into the sample, and into the log. One more
    // of either must be shown to load no page for a newer bundle before these numbers move.
    expect(count(watchdog, /startRecycle\(/g)).toBe(4)
    expect(count(watchdog, /bundleStale/g)).toBe(2)
  })
})
