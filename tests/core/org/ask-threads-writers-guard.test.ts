/**
 * Every writer of a task's report ask reaches the placement that opens a thread for it (experiment
 * ask_threads, src/core/org/ask-threads.ts): the writers are enumerated from the source (any object
 * literal keyed status_report, as tests/core/same-ask-paths-guard.test.ts finds them), so a NEW
 * writer fails here until it says how its ask is placed. And every placement carries the scope
 * (askScopeOf), so none places the ask as if the experiment were off.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
function srcFiles(dir = 'src'): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...srcFiles(rel))
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel)
  }
  return out
}

describe('every report ask reaches the placement that opens', () => {
  it('each writer of status_report is listed with the way its ask is placed', () => {
    const writers = srcFiles().filter((f) => /[{,]\s*status_report\s*:/.test(code(f))).sort()
    const PLACED: Record<string, { why: string; file: string; re: RegExp }> = {
      'src/core/org/ask-named-again.ts': { why: 'the card the older question has asks it for the report again, and the one it asked goes on its own (cardsNow, cardForBeside)', file: 'src/core/org/ask-named-again.ts', re: /if \(ask\) await cardsNow\(taskId, ask, [\s\S]*?await cardForBeside\(now!, beside\)/ },
      // The turn-end answer places its ask in the same call that writes its thread lines.
      'src/core/sessions/status-question.ts': { why: 'applyThreadLines with the scope', file: 'src/core/sessions/status-question.ts', re: /const scope = await \(await import\('\.\.\/org\/thread-report-ask\.js'\)\)\.askScopeNow\(current, report\);[\s\S]*?applyThreadLines\([^\n]*holdsAsk \? report : null[^\n]*sessionId, scope(\)|, undefined, bound\))/ },
      // task_report_set and PUT /tasks/:id/report: the status sync places it when the status it derives changes (or stops asking).
      'src/core/sessions/report-set.ts': { why: 'the status write runs keepAskOnThread', file: 'src/core/user-status-sync.ts', re: /askThreadsNow\(\) && \(prior\?\.state === 'needs' \|\| \(!prior && !!task\.reopens\) \|\| !!task\.status_report\?\.last_ask\?\.over\?\.asked \|\| !!task\.result_report\?\.owed\?\.ended\?\.length\)[^\n]*\n[^\n]*keepAskOnThread\(\{ \.\.\.task, user_status: next \}\)/ },
      // It takes an ask off (a thread in needs already asks it): its places go, with the scope, so an ask thread closes.
      // The ask it brings back (askTakenBack) is placed as task_report_set's is: its status write runs keepAskOnThread.
      'src/core/org/thread-report-ask.ts': { why: 'askNowOnThread takes the places off with the scope', file: 'src/core/org/thread-report-ask.ts', re: /placeTaskAsk\(taskId, null, askedElsewhere\(askScopeOf\(task, was\), was\.ask_id, was\.at, held\.id\)\)/ },
      // A question beside the report's own that is on no card of the task: it holds no place to move, and the report's own ask stays as it is.
      'src/core/sessions/ask-answer.ts': { why: 'only the answered question on no card goes', file: 'src/core/sessions/ask-answer.ts', re: /waited \? \{ status_report: withoutTaken\(cur\.status_report!, answer\.askId\) \}/ },
      'src/core/sessions/owed-to-user.ts': { why: 'only a question on no card goes, to the hold of the refused close, which asks it', file: 'src/core/sessions/owed-to-user.ts', re: /status_report: withoutTaken\(out\.status_report \?\? r!, q\.ask_id\)/ },
      'src/core/sessions/ask-withdraw.ts': { why: 'that same question comes back, on no card', file: 'src/core/sessions/ask-withdraw.ts', re: /\{ status_report: takenAgain\(cur\.status_report, waited\) \}/ },
    }
    expect(writers, 'a new writer of task.status_report: say how its ask reaches the placement (ask-threads.ts), or route it through one listed here').toEqual(Object.keys(PLACED).sort())
    for (const [f, p] of Object.entries(PLACED)) expect(code(p.file), `${f}: ${p.why}`).toMatch(p.re)
  })

  it('keepAskOnThread places with the scope, and the status sync reads its files on every path that may open', () => {
    const ask = code('src/core/org/thread-report-ask.ts')
    expect(ask).toMatch(/export async function keepAskOnThread[\s\S]*?askScopeNow\(task, task\.status_report\)[\s\S]*?placeTaskAsk\(task\.id, placed, scope\)/)
    const sync = code('src/core/user-status-sync.ts')
    expect(sync).toMatch(/nodeThreadRows[\s\S]*?keepAskOnThread\(t, threads\)/)
    expect(sync).toMatch(/holdsAskThreadsOnly\(x\) && asksNow\(x\)[\s\S]*?nodeThreadRows\(t\)/)
  })

  it('a Threads-off task\'s own thread_create goes through the report door', () => {
    expect(code('src/core/org/ask-thread-open.ts')).toMatch(/setTaskReport\(task\.id, askChangeOf\(input\), setter\)[\s\S]*?placeTaskAsk\(task\.id, ask, askScopeOf\(/)
    expect(code('src/web/routes/org-threads-v1.ts')).toMatch(/threads\/open'[\s\S]*?if \(askOnly\) \{ await openAskOnly\(/)
  })

  it('every store write that places an ask runs the scoped placement, never placeAsk alone', () => {
    const store = code('src/core/org/threads-store.ts')
    expect(store).not.toMatch(/\bplaceAsk\(/)
    expect(store.match(/askThreadsPlaced\(taskId, /g)?.length).toBe(2)
    expect(code('src/core/sessions/status-threads.ts')).not.toMatch(/\bplaceAsk\(/)
  })
})
