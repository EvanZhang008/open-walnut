/**
 * Every path that files the user's chat words files them for every task, not only an Org node's
 * (2026-11-03: his question in a worker's chat was in no record but the transcript, and two
 * compactions dropped it). Enumerated from the source: a file that plans an Org node's thread
 * (prepareThreadCapture) must also plan the ask for any other task (prepareUserAskCapture, directly
 * or through hint-send's captureUserAsk), whatever the thread filing answered, so a new send path
 * that files threads alone fails here.
 * The turn-end status question must keep judging the asks, and the compaction readback must keep
 * reading them first.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(__dirname, '../../../src')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

describe('the user\'s words are kept for every task', () => {
  it('every file that files a thread for an Org node also files the ask for any other task', () => {
    const callers = walk(SRC).filter((f) => !f.endsWith(path.join('org', 'thread-capture.ts')))
      .filter((f) => /prepareThreadCapture\(/.test(fs.readFileSync(f, 'utf8')))
    expect(callers.length).toBeGreaterThanOrEqual(2)
    for (const f of callers) {
      const src = fs.readFileSync(f, 'utf8')
      expect(/prepareUserAskCapture\(|captureUserAsk\(/.test(src), `${path.relative(SRC, f)} files threads but not the user asks of other tasks`).toBe(true)
      // Planned whatever the thread filing answered: Main and a lead keep both where his chat stays chat (chatFirstInForce)
      // (user-asks.ts filesUserAsks; 2026-12-17 review N2, the engine-switch path filed the ask only with no thread).
      expect(src, `${path.relative(SRC, f)} files the user ask only when no thread was filed`).not.toMatch(/if \(!capture\)[\s\S]{0,300}prepareUserAskCapture\(/)
    }
  })

  // 2026-12-23: a new task's first message passed no chat send, so the readback had every message but it.
  it('every path that starts a session with a message files the words he started it with', () => {
    const starters = walk(SRC).filter((f) => {
      const src = fs.readFileSync(f, 'utf8')
      return /bus\.emit\(EventNames\.SESSION_START,|sessionRunner\.startSession\(/.test(src)
    }).map((f) => path.relative(SRC, f)).sort()
    expect(fs.readFileSync(path.join(SRC, 'core/sessions/lane-turn.ts'), 'utf8')).toMatch(/fileLaunchWords\(/)
    // Starts with no words of his: name one here with its reason, or file them (user-asks.ts fileLaunchWords).
    const NO_WORDS_OF_HIS: Record<string, string> = {
      'core/ai/ai-agent.ts': 'a one-shot run of Walnut with no task',
      'core/subagents/on-host.ts': 'another agent wrote it',
      'core/sessions/cloud-chat-lane.ts': 'the companion\'s chat has no task',
      'core/sessions/side-thread-fork.ts': 'a side question has no task and stays out of the chat',
      'core/sessions/folder-gone.ts': 'rows that waited: each was filed when it was sent',
      'core/sessions/session-lifecycle.ts': 'the first message again, filed at its first start',
      'core/sessions/personal-ai-lane.ts': 'the lane\'s turn files it for a new and a reused lane (lane-turn.ts)',
      'web/routes/sessions.ts': 'the plan runs as Walnut wrote it',
    }
    expect(starters.length).toBeGreaterThanOrEqual(2)
    expect(starters.filter((f) => !NO_WORDS_OF_HIS[f] && !/fileLaunchWords\(|carryUserWords\(/.test(fs.readFileSync(path.join(SRC, f), 'utf8')))).toEqual([])
  })

  it('the turn-end status question judges them, and the compaction readback reads them first', () => {
    const question = fs.readFileSync(path.join(SRC, 'core/sessions/status-question.ts'), 'utf8')
    expect(question).toMatch(/owedQuestionFor\(/)
    expect(question).toMatch(/applyOwedAnswer\(/)
    const open = fs.readFileSync(path.join(SRC, 'core/sessions/open-items.ts'), 'utf8')
    expect(open).toMatch(/owedReadbackFor\(/)
    expect(open).toMatch(/const sections = [^\n]*\[\n\s*\{ name: [^\n]*text: owed, rule: true \}/)
    const stop = fs.readFileSync(path.join(SRC, 'web/routes/api-v1.ts'), 'utf8')
    expect(stop).toMatch(/owedAtStop\(sid\)/)
  })
})
