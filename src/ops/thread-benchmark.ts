/**
 * thread_benchmark: the Threads benchmark's rows (experiment threads_benchmark,
 * core/org/thread-benchmark.ts, routes web/routes/thread-benchmark-v1.ts), with `run` one node counted
 * now. Every person's action is an agent's too: what a person reads is what an agent reads.
 */
import { z } from 'zod'
import { defineOp } from './registry.js'
import { withOutcome } from './outcome.js'
import { badInput } from './own-refusal.js'

interface Counts {
  messages?: number; chat?: number; opened?: number; merged?: number; mergedFast?: number; mergeMsMedian?: number; kept?: number; keptUntitled?: number
  nodeOpened?: number; nodeMerged?: number; splits?: number; hisMerges?: number; agentMerges?: number; upsetWords?: number; closed?: Record<string, number>
}
interface Totals { counts?: Counts; read?: { threads?: number; same?: number; sameNew?: number; several?: number; upsetRead?: number; upset?: number; upsetThreads?: number; failed?: boolean }; complaints?: number; verdict?: string }

const pct = (n: number, of: number): string => (of > 0 ? ` (${Math.round((n / of) * 100)}%)` : '')
const VERDICT_WORDS: Record<string, string> = {
  quiet: 'too few messages to say', reasonable: 'reasonable', too_many: 'too many threads', too_few: 'too few threads', mixed: 'too many and too few at once',
}

/**
 * One day's row or a span's totals in a sentence: what his messages opened, what became of it, who
 * closed, what the model read. `span`: totals of several days or nodes, whose merge time is the
 * slowest day's median (thread-benchmark-rules.ts addCounts), not a median of the span.
 */
export function benchSentence(t: Totals, span = false): string {
  const c = t.counts ?? {}
  const closed = c.closed ?? {}
  const opened = c.opened ?? 0
  const merged = c.merged ?? 0
  const min = typeof c.mergeMsMedian === 'number' ? Math.max(1, Math.round(c.mergeMsMedian / 60_000)) : null
  const median = min === null ? '' : span ? `, on the slowest day half of them within ${min} min` : `, half of them within ${min} min`
  const read = t.read && !t.read.failed && (t.read.threads || t.read.upsetRead)
    ? ` The model read ${t.read.threads ?? 0} thread(s): ${t.read.same ?? 0} one too many (a repeat of another; ${t.read.sameNew ?? 0} of them opened that day), ${t.read.several ?? 0} hold several matters; of ${t.read.upsetRead ?? 0} such message(s) it read he is upset in ${t.read.upset ?? 0}, ${t.read.upsetThreads ?? 0} of them about the threads themselves.`
    : ' No model read.'
  const chat = c.chat ? ` (${c.chat} of them kept as chat, on no thread)` : ''
  return `${VERDICT_WORDS[t.verdict ?? ''] ?? t.verdict ?? 'no verdict'}: his ${c.messages ?? 0} message(s)${chat} opened ${opened} thread(s); ${merged}${pct(merged, opened)} were merged into another${median}, `
    + `${c.kept ?? 0} stayed (${c.keptUntitled ?? 0} still untitled); agents and Walnut opened ${c.nodeOpened ?? 0} more (${c.nodeMerged ?? 0} merged away); ${c.splits ?? 0} split(s). `
    + `Closed: ${closed.himself ?? 0} by him in the list, ${closed.asked ?? 0} by an agent he asked, ${closed.his_word ?? 0} by an agent on his word otherwise, `
    + `${closed.walnut ?? 0} by Walnut as settled, ${closed.node ?? 0} by an agent on its own, ${closed.reacted ?? 0} by a reaction of his elsewhere. `
    + `Merges made: ${c.hisMerges ?? 0} by him in the list, ${c.agentMerges ?? 0} by an agent or Walnut. `
    + `${c.upsetWords ?? 0} of his messages may read upset by their words (a word list, with false hits); ${t.complaints ?? 0} complaint(s) kept by the reflection.${read}`
}

defineOp({
  name: 'thread_benchmark',
  title: 'Threads benchmark',
  description: 'The Threads benchmark (experiment threads_benchmark): per day and per node that keeps Threads, what the user\'s messages opened and what became of those threads '
    + '(merged into another and how fast, kept, split), who closed threads (he in the list, an agent he asked in words, an agent on his word otherwise, Walnut as settled, an agent on its own) '
    + 'and who merged them (he in the list, or an agent), how many of his messages may read upset by their words, and a small model\'s read of the day: threads that repeat another, '
    + 'threads holding several matters, and in which of those messages he is upset, about the threads themselves or something else. '
    + 'Each day has a verdict: quiet, reasonable, too_many, too_few or mixed. days (default 7, at most 90), task: one node. run: true with task counts that node now.',
  input: {
    days: z.number().int().min(1).max(90).optional().describe('How many days back (default 7)'),
    task: z.string().min(1).optional().describe('One node (a task that keeps Threads: id or unique prefix)'),
    run: z.boolean().optional().describe('With task: count it now'),
  },
  handler: async (args, call) => {
    if (args.run === true) {
      if (typeof args.task !== 'string') throw badInput('run needs task: the node to count.')
      const r = await call('POST', '/thread-benchmark/run', { task: args.task }) as { ran?: boolean; why?: string; running?: boolean; rows?: Array<{ date: string; row: Totals }>; calls?: number }
      if (r.running) return withOutcome(r, 'The count still runs; its rows show on thread_benchmark soon.', 'Read thread_benchmark in a minute.')
      if (!r.ran) return withOutcome(r, `Nothing counted: ${r.why === 'off' ? 'the experiment threads_benchmark is off' : r.why ?? 'no threads'}.`, 'No further action is required.')
      const today = r.rows?.[0]
      return withOutcome(r, today ? `Counted ${today.date}: ${benchSentence(today.row)}` : 'Counted: nothing happened on its threads today or yesterday.', 'No further action is required.')
    }
    const q = new URLSearchParams()
    if (typeof args.days === 'number') q.set('days', String(args.days))
    if (typeof args.task === 'string') q.set('task', args.task)
    const r = await call('GET', `/thread-benchmark${q.toString() ? `?${q.toString()}` : ''}`) as { on?: boolean; days?: Array<{ date: string; totals?: Totals }>; totals?: Totals }
    const days = r.days ?? []
    const byVerdict = new Map<string, number>()
    for (const d of days) byVerdict.set(d.totals?.verdict ?? '?', (byVerdict.get(d.totals?.verdict ?? '?') ?? 0) + 1)
    const perDay = [...byVerdict].map(([v, n]) => `${n} ${v}`).join(', ') || 'none'
    return withOutcome(r, `${r.on ? 'On' : 'Off'}. Over ${days.length} day(s) with rows (${perDay}), ${benchSentence(r.totals ?? {}, true)}`, 'No further action is required.')
  },
  tags: { readonly: false, remote: 'allow' },
})
