/**
 * thread_compact: a node's answer to the note of the experiment threads_compact_ask
 * (core/org/thread-unseen-ask.ts), how the user reads several replies of one thread he has not read:
 * the newest alone, one combined reply, or each apart. It is the Compact route
 * (web/routes/org-threads-compact-v1.ts `keep`) under a name of its own, so Walnut answers its
 * permission ask itself (providers/acp-permission-posture.ts WALNUT_WRITE_OPS_ANSWERED), as it does
 * thread_update's: through the generic `api` op the same call asked the person, and Claude Code's
 * auto mode refused it in one run of four (2026-12-17), which left the node waiting on an approval.
 * Nothing is deleted or marked read, the earlier replies stay in the card's fold, and he can Undo.
 */
import { z } from 'zod'
import { defineOp } from './registry.js'
import { withOutcome } from './outcome.js'
import { ownTask } from './org-threads.js'
import type { CompactSkip } from '../core/org/thread-compact-run.js'

type Miss = { why: 'empty' | 'long' | 'lost' | 'made' | 'cause'; facts?: string[] }
type Run = Record<string, unknown> & { compacted?: Array<{ thread: string; parts: number; model: boolean }>; skipped?: Array<{ thread: string; why: string; miss?: Miss }>; apart?: boolean }

/** Why a node's own combined words were refused, and what to fix: they are checked against the replies themselves. */
function missWords(m: Miss | undefined): string {
  const all = m?.facts ?? []
  const facts = all.slice(0, 5).map((f) => JSON.stringify(f)).join(', ') + (all.length > 5 ? ` and ${all.length - 5} more` : '')
  switch (m?.why) {
    case 'lost': return `your text leaves out ${facts || 'a number, path or link'} of the newest reply; nothing was written. Call it again with ${facts ? 'them' : 'it'} in your text`
    case 'made': return `your text names ${facts || 'a number, path or link'} that no reply on the thread gave; nothing was written. Call it again with only what the replies say (no ids or source lines of your own)`
    case 'cause': return `your text gives a cause no reply on the thread gave (${facts}), under the line that says the replies gave it; nothing was written. Call it again with each cause as a reply said it, or without it`
    case 'long': return 'your text is too long; nothing was written. Call it again shorter'
    default: return 'your text is empty; nothing was written'
  }
}

/** What a skip means for the node, in a few words. */
const SKIP_WORDS: Record<CompactSkip | 'his' | 'none', string> = {
  his: 'he combined or undid them himself, so his choice stands',
  undone: 'he undid a combined reply of these himself, so they stay apart',
  none: 'there is nothing unread to combine any more',
  few: 'fewer than two of its replies are unread now',
  compacted: 'they show as one already',
  closed: 'the thread is closed',
  changed: 'a reply came or was read meanwhile',
  later: 'the run was out of time',
  failed: 'the write failed',
  no_thread: 'there is no such thread on this node',
  asked: 'Walnut holds them for your answer',
  words: 'your text did not pass the check against the replies',
}
const skipWords = (why: string | undefined): string => SKIP_WORDS[(why ?? 'none') as keyof typeof SKIP_WORDS] ?? why ?? SKIP_WORDS.none

defineOp({
  name: 'thread_compact',
  title: 'Choose how unread replies on a Thread show',
  description: 'How the user reads several replies of one of your Threads he has not read yet (the note Walnut sends names them): '
    + 'keep "latest" shows the newest reply alone, "combined" shows your one reply (text) instead, "apart" keeps each one its own box. '
    + 'Nothing is deleted or marked read: the earlier replies stay in the card\'s fold and he can Undo it.',
  input: {
    thread: z.string().regex(/^th-[a-f0-9]{6,32}$/).describe('The thread (th-...)'),
    keep: z.enum(['latest', 'combined', 'apart']).describe('latest, combined or apart'),
    text: z.string().min(1).max(4000).optional().describe('With combined: your one reply, where it stands now first'),
    task: z.string().min(1).optional().describe('The node whose Threads hold it; default your own task'),
  },
  handler: async (args, call) => {
    const node = await ownTask(args, call)
    const r = await call('POST', '/org/threads-compact/run', {
      node, thread: args.thread, keep: args.keep, ...(args.keep === 'combined' && args.text ? { text: args.text } : {}),
    }) as Run
    const done = r.compacted?.find((c) => c.thread === args.thread) ?? r.compacted?.[0]
    const skip = r.skipped?.[0]
    if (args.keep === 'apart') {
      return withOutcome(r, r.apart ? `Kept apart: each unread reply on ${args.thread} stays its own box.` : `Not changed: ${skipWords(skip?.why)}.`, 'No further action is required.')
    }
    if (done) {
      const how = args.keep === 'latest' ? 'the newest reply'
        : !args.text ? 'a combined reply Walnut wrote'
          : 'your combined reply'
      return withOutcome(r, `${args.thread}: ${done.parts} replies now show as one, ${how}; the others are in its fold, nothing marked read.`, 'No further action is required.')
    }
    if (skip?.why === 'words') return withOutcome(r, `Not changed: ${missWords(skip.miss)}.`, 'Call thread_compact again with the text fixed, or keep "latest" or "apart".')
    return withOutcome(r, `Not changed: ${skipWords(skip?.why)}.`, skip?.why === 'later' ? 'Call it again.' : 'No further action is required.')
  },
  tags: { readonly: false, remote: 'allow' },
})
