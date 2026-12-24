/**
 * Op for named parents of a node's Threads (experiment threads_layers, routes
 * src/web/routes/thread-parents-v1.ts): the same calls the user's card menu makes. Moving one thread
 * under a thread or a parent, or out of one, is thread_update's `branch_of`.
 */
import { z } from 'zod'
import { defineOp } from './registry.js'
import { withOutcome } from './outcome.js'
import { badInput } from './own-refusal.js'
import { ownTask } from './org-threads.js'

/** A type, not an interface: withOutcome takes it as a Record. */
type ParentAnswer = { parent: { id: string; name: string }; threads: Array<{ id: string; title: string }> }

defineOp({
  name: 'thread_parent',
  title: 'Name a parent over Threads',
  description: 'Groups sibling threads of one matter under a named parent, one card with a row each: {"name":"<a few words>","threads":["th-...","th-..."]}; '
    + 'renames one: {"parent":"th-...","name":"..."}. Not for two asks of the same question (merge those: thread_update merge_into). Refused while threads_layers is off.',
  input: {
    name: z.string().min(1).max(120).describe('A few words, in the language you write to him'),
    threads: z.array(z.string().regex(/^th-[a-f0-9]{6,32}$/)).max(50).optional().describe('The threads that go under it (a new parent)'),
    parent: z.string().regex(/^t[hp]-[a-f0-9]{6,32}$/).optional().describe('The named parent to rename'),
    task: z.string().min(1).optional().describe('The node (id or unique prefix); default: your own task'),
  },
  handler: async (args, call) => {
    const id = await ownTask(args, call)
    const threads = Array.isArray(args.threads) ? args.threads as string[] : []
    if (args.parent && threads.length) throw badInput('Pass threads to name a new parent, or parent to rename one, not both.')
    const path = `/tasks/${encodeURIComponent(id)}/thread-parents`
    const body = args.parent
      ? await call('PATCH', `${path}/${encodeURIComponent(String(args.parent))}`, { name: args.name }) as ParentAnswer
      : await call('POST', path, { name: args.name, threads }) as ParentAnswer
    return withOutcome(body, `${args.parent ? 'Renamed' : 'Named'} parent ${body.parent.id} "${body.parent.name}" over ${body.threads.length} thread(s).`, 'No further action is required.')
  },
  tags: { readonly: false, remote: 'allow' },
})
