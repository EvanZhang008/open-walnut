/**
 * The operator pipes each host_exec answer (JSON, or the text the walnut CLI printed) through this:
 *
 *   walnut tools call host_exec '{...}' | bun scripts/leader-switch/real/mac/check-answer.ts
 *
 * Exit 0: the answer is fine. 10: the user's one Allow is needed (the first call of the task). 11: a prompt, a dialog or a refusal:
 * stop the run (cleanup, report), no allow_prompts, no retry. 12: the host is busy, ask again.
 */
import fs from 'node:fs'
import { judgeHostExecAnswer } from '../../mac-judge.js'

const raw = fs.readFileSync(0, 'utf8')
const v = judgeHostExecAnswer((() => { try { return JSON.parse(raw) } catch { return raw } })())
console.log(v.kind === 'ok' ? 'ok' : `${v.kind}: ${v.why}`)
process.exit(v.kind === 'ok' ? 0 : v.kind === 'needs-allow' ? 10 : v.kind === 'busy' ? 12 : 11)
