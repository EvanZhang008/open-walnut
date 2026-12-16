/**
 * Every server reader of `org-threads:changed` says, for each kind of the event, whether it acts on
 * it (review 1206 livebox r1, M1: a live card notice rode on the event as kind `queue`, and every
 * reader treated a queue move as a thread change: a full follow pass, the status caches dropped, the
 * reply index forgotten, a frame to every phone). The readers are found from the source; a new kind
 * fails here until each reader below says whether it acts on it, a new reader until it is listed.
 * The quiet kind `marked` (src/lib/threads-change.ts: a turn's marks only, no card changed) reaches
 * only the readers of marks, on the server and in the web; every other one skips it through marksOnly.
 *
 * And the live card's own notice, `org-threads:queued`, is heard by the web's threads store alone:
 * no server subscriber, not the phone's feed, not the board.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments, quotedStrings, sourceLiterals } from '../../helpers/source-literals'

const ROOT = path.resolve(__dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const files = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const rel = `${dir}/${e.name}`
  if (e.isDirectory()) return e.name === 'node_modules' ? [] : files(rel)
  return /\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [rel] : []
})
/** Code lines only: a comment names the event, it hears nothing. */
const code = (f: string) => read(f).split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n')

/**
 * Where a file hears an event: an `interest` list naming it (the bus matches interest by prefix,
 * event-bus.ts: a literal such as 'org-threads:' hears every event it begins), a test of the event's
 * name, a case, the feed's list.
 */
const hears = (name: string, constant: string) => {
  const named = new RegExp(`interest:\\s*\\[[^\\]]*\\b${constant}\\b|name\\s*===\\s*EventNames\\.${constant}\\b|case EventNames\\.${constant}\\b|^\\s*'${name}',`, 'm')
  const byPrefix = (src: string) => [...src.matchAll(/interest:\s*\[([^\]]*)\]/g)].some((m) => [...m[1]!.matchAll(/['"`]([^'"`]+)['"`]/g)].some((l) => name.startsWith(l[1]!)))
  return { test: (src: string) => named.test(src) || byPrefix(src) }
}
const CHANGED = hears('org-threads:changed', 'ORG_THREADS_CHANGED')
const QUEUED = hears('org-threads:queued', 'ORG_THREADS_QUEUED')

/** The kinds of the event, from its type (event-types.ts OrgThreadsChangedEvent). */
const KINDS = (() => {
  const src = read('src/core/event-types.ts')
  const body = src.slice(src.indexOf('export interface OrgThreadsChangedEvent'))
  const union = /\bkind:\s*([^;]+);/.exec(body)![1]!
  return quotedStrings(union).sort()
})()

/** Each reader, the kinds it acts on and those it skips (space separated), and why. */
const READERS: Record<string, { acts: string; skips: string; why: string }> = {
  'src/core/org/thread-follow.ts': { acts: 'filed opened updated merged split swept cards-read', skips: 'moved answered below marked', why: 'a change that may move a thread to another team schedules a follow pass; its own moves and answers read from a chat move nothing' },
  'src/core/org/thread-reply.ts': { acts: 'filed opened updated merged split answered swept moved cards-read', skips: 'below marked', why: 'the nodes above a task hear its change as their own (pop-up, one id); a change below is already theirs' },
  'src/core/org/thread-audit.ts': { acts: 'filed opened updated merged split answered swept moved below cards-read', skips: 'marked', why: 'the notes naming the node are reviewed; some kinds soon' },
  'src/core/org/thread-compact-auto.ts': { acts: 'answered cards-read', skips: 'filed opened updated merged split swept moved below marked', why: 'replies a turn\'s end filed are combined soon (threads_compact); every other kind files none, a compact\'s own `updated` among them' },
  'src/core/org/thread-layers-auto.ts': { acts: 'filed opened updated merged split answered swept moved below cards-read', skips: 'marked', why: 'only an event that opened threads (`opened`), whatever its kind' },
  'src/core/org/reply-thread-index.ts': { acts: 'filed opened updated merged split answered swept moved below cards-read marked', skips: '', why: 'the node\'s kept rows are forgotten: a new mark must be read' },
  'src/core/user-status-sync.ts': { acts: 'filed opened updated merged split answered swept moved below cards-read', skips: 'marked', why: 'the node\'s status, its asks and the slow caches of letters and choices' },
  'src/web/routes/events-v1.ts': { acts: 'filed opened updated merged split answered swept moved below cards-read', skips: 'marked', why: 'a threads-changed frame: the phone reads the list again' },
  'src/core/org/turn-queued.ts': { acts: 'filed opened updated merged split answered swept moved below cards-read', skips: 'marked', why: 'the live card\'s list of a node a queue fact named is read again; told only when it changed' },
}

const SERVER = files('src').filter((f) => !['src/core/event-bus.ts', 'src/core/event-types.ts'].includes(f))

describe('the readers of org-threads:changed', () => {
  it('are found from the source, and each is listed', () => {
    const found = SERVER.filter((f) => CHANGED.test(code(f))).sort()
    expect(found.length).toBeGreaterThan(5)
    expect(found, 'a new reader of org-threads:changed: list it in READERS with the kinds it acts on').toEqual(Object.keys(READERS).sort())
  })

  it('each says, for every kind of the event, whether it acts on it', () => {
    expect(KINDS.length).toBeGreaterThan(5)
    for (const [f, r] of Object.entries(READERS)) {
      const said = [...r.acts.split(' '), ...r.skips.split(' ')].filter(Boolean).sort()
      expect(said, `${f}: a new kind of org-threads:changed: say whether this reader acts on it`).toEqual(KINDS)
      // A kind it skips is named in its source (its test of the kind); `marked` by its shared test.
      for (const k of r.skips.split(' ').filter(Boolean)) {
        if (k === 'marked') expect(code(f), `${f} skips marked`).toMatch(/\bmarksOnly\(/)
        else expect(code(f), `${f} skips ${k}`).toContain(`'${k}'`)
      }
      if (!r.skips.includes('marked')) expect(code(f), `${f} hears marked`).not.toMatch(/\bmarksOnly\(/)
    }
  })
})

/** Each web reader of org-threads:changed, and whether a mark-only change (kind `marked`) reaches it. */
const WEB_READERS: Record<string, { marked: boolean; why: string }> = {
  'web/src/components/sessions/useTurnWroteRefresh.ts': { marked: true, why: 'the session\'s open chat reads its rows again (wroteBy)' },
  'web/src/components/org/useOrgThreads.ts': { marked: false, why: 'the Threads page shows cards, not marks' },
  'web/src/components/board/kanban/useTeamThreadStates.ts': { marked: false, why: 'a mark moves no thread state' },
  'web/src/components/org/stay-row-read.ts': { marked: false, why: 'a held card the list dropped is read again for news on it, and a mark is no news' },
}

/**
 * The web files that name the event in code: any quoted literal of its name (single, double or back
 * quotes: a `useEvent`, a multi-event hook's list, a raw socket `on`), or a use of a constant that
 * holds it (the constant's own declaration names nothing). Comments are left out.
 */
const webNamers = (name: string): string[] => {
  const src = new Map(files('web/src').map((f) => [f, blankComments(read(f))]))
  const decl = new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=;]+)?=\\s*(['"\`])${name}\\2`, 'g')
  const consts = [...src.values()].flatMap((s) => [...s.matchAll(decl)].map((m) => m[1]!))
  return [...src].filter(([, s]) => {
    const rest = s.replace(decl, '')
    return sourceLiterals(rest).some((l) => l.quote !== '/' && l.value === name) || consts.some((c) => new RegExp(`(?<![\\w$.])${c.replace(/\$/g, '\\$')}\\b`).test(rest))
  }).map(([f]) => f).sort()
}

describe('the web readers of org-threads:changed', () => {
  it('are found from the source, each is listed, and each hears the quiet kind or skips it through marksOnly', () => {
    const web = webNamers('org-threads:changed')
    expect(web, 'a new web reader of org-threads:changed: list it in WEB_READERS').toEqual(Object.keys(WEB_READERS).sort())
    for (const [f, r] of Object.entries(WEB_READERS)) expect(/\bmarksOnly\(/.test(code(f)), `${f}: ${r.why}`).toBe(!r.marked)
  })
})

describe('the live card\'s notice (org-threads:queued)', () => {
  it('no server reader hears it but its own emitter, and the phone\'s feed does not list it', () => {
    expect(SERVER.filter((f) => QUEUED.test(code(f)))).toEqual([])
    expect(code('src/web/routes/events-v1.ts')).not.toContain('org-threads:queued')
    expect(code('src/core/org/turn-queued.ts')).toContain('EventNames.ORG_THREADS_QUEUED')
  })

  it('a reader that subscribes by a prefix of the name is found too', () => {
    const prefixed = "bus.subscribe('x', h, { global: true, interest: ['org-threads:'] })"
    expect(QUEUED.test(prefixed)).toBe(true)
    expect(CHANGED.test(prefixed)).toBe(true)
    expect(CHANGED.test("bus.subscribe('x', h, { global: true, interest: ['org-thread-'] })")).toBe(false)
    expect(QUEUED.test("bus.subscribe('x', h, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })")).toBe(false)
  })

  it('in the web, the threads store alone hears it, never the board', () => {
    const web = webNamers('org-threads:queued')
    expect(web).toEqual(['web/src/components/org/useOrgThreads.ts'])
    expect(code('web/src/components/board/kanban/useTeamThreadStates.ts')).not.toContain('org-threads:queued')
  })
})
