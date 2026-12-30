/**
 * The words of this app (Electron) taken into the Swift one, inside that one: the steps and rules of the
 * move the other way, unchanged. desktop/build-words-back.mjs makes one file of it, with
 * the page's half (page.ts) as text; desktop/WordsBack.swift runs it before the console opens.
 */
import { backFolder, folder } from '../file'
import type { Notice } from '../notice'
import type { ServerDrafts } from '../server-check'
import { settled, Start } from '../start'
import type { Host, MovePage } from '../steps'
import { native } from './host'

/**
 * What the app hears (host.ts `said`) after each thing it asked for: whether the script has to be asked before a console opens,
 * and at which ports with the server's drafts; whether a later start has nothing left to do; what to tell the person.
 * `failed`: something threw that never should. WordsBackDecisions.swift reads it.
 */
type After = 'begin' | 'beforeConsole' | 'seen'
interface Said { after: After; holds: boolean; ports: number[]; settled: boolean; failed?: boolean; notice?: { id: number; message: string; detail: string; show?: string } }

let start: Start | null = null
let dir = ''
let stopped = false
let refuse: (err: Error) => void = () => {}
/** What the OK on each notice writes down, by its number. */
const seen = new Map<number, () => void>()
let notices = 0

const page: MovePage = {
  call: <T>(js: string) => new Promise<T>((yes, no) => native().call(js, (error, json) => (error === null ? yes(JSON.parse(json ?? 'null') as T) : no(new Error(error))))),
  close: () => native().close(),
}

/** Always says something: the app waits for it. */
function answer(after: After, work: Promise<Notice>): void {
  void work.then((notice) => say(after, notice)).catch((err: Error) => {
    native().log('words_back_failed', JSON.stringify({ error: String(err).slice(0, 300) }))
    native().said(JSON.stringify({ after, holds: false, ports: [], settled: false, failed: true } satisfies Said))
  })
}
function say(after: After, notice: Notice): void {
  const id = ++notices
  if (notice?.seen) seen.set(id, notice.seen)
  const said: Said = { after, holds: start?.holds ?? false, ports: start?.ports ?? [], settled: settled(dir), ...(notice ? { notice: { id, message: notice.message, detail: notice.detail, show: notice.show } } : {}) }
  native().said(JSON.stringify(said))
}

Object.assign(globalThis, {
  walnutWords: {
    /** `userData`: the folder both apps keep their data in. */
    begin(userData: string): void {
      dir = backFolder(userData)
      const h: Host = {
        dir, other: folder(userData), own: null, rebooted: () => false, from: 'chromium', store: null, sign: () => null, exportStore: () => Promise.reject(new Error('no store to ask')),
        openPage: (origin) => new Promise((yes, no) => { if (stopped) no(new Error('stopped')); else native().open(origin, (error) => (error === null ? yes(page) : no(new Error(error)))) }),
        flush: () => {}, stopped: () => stopped, log: (event, detail) => native().log(event, JSON.stringify(detail ?? {})),
      }
      start = new Start(h)
      const deadline = new Promise<never>((_yes, no) => { refuse = no })
      deadline.catch(() => {})
      answer('begin', start.run(deadline, () => false))
    },
    /** Past the deadline: nothing more is written. (A quit needs no word: any step of a start can be its last.) */
    stop(): void {
      stopped = true
      native().close()
      refuse(new Error('took too long'))
    },
    /** The server at `port` answers, and its console is about to open. `drafts`: its answer, null when it gave none in time. */
    beforeConsole(port: number, drafts: string | null): void {
      let read: ServerDrafts | null = null
      try { read = drafts === null ? null : (JSON.parse(drafts) as { drafts?: ServerDrafts }).drafts ?? null } catch { /* it did not say */ }
      answer('beforeConsole', start!.beforeConsole(port, () => Promise.resolve(read)))
    },
    /** The person answered this notice. A later one waits for an answer of its own. */
    seen(id: number): void { answer('seen', Promise.resolve().then(() => { seen.get(id)?.(); seen.delete(id); return null })) },
  },
})
