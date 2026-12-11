/**
 * /api/v1/org/rules: ORG rules and memory (src/core/org/org-rules.ts, org-rules-store.ts).
 *
 *   GET    /org/rules?node=<ref>          → { node, rules, memory, over, file, limits }   one node's lists
 *   GET    /org/rules?task=<id>           → { task, layers: [{ node, rules, memory, over, file }], limits }
 *                                           what that task's sessions read, broadest first; with neither,
 *                                           the calling session's task, else every node that holds any
 *   POST   /org/rules/:node { kind, text, source? }        → the node's lists after it   add one
 *   PUT    /org/rules/:node/:kind/:n { text?, source?, rev? } → the same                  edit item n (1-based)
 *   DELETE /org/rules/:node/:kind/:n[?rev=]                   → the same                  delete item n
 *                                           `rev`: item n's revision as the caller read it (each item's `rev`):
 *                                           409 changed when it is another version now
 *
 * `node` is "global" (the CEO), a VP's name or a task id. Every limit (20 a list, 1 to 3 sentences, 400
 * characters) is the store's, so no writer passes it. Writes run on the primary only.
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { OrgError } from '../../core/org/org-store.js'
import { nodeCaller, primaryOnly, sendError } from './org-v1.js'
import { callerSidOrOutside } from './changed-by.js'
import { matchIdRef } from '../../lib/id-ref.js'
import {
  ORG_RULE_CHARS_MAX, ORG_RULE_SENTENCES_MAX, ORG_RULES_MAX, readableItems, type OrgRuleItem, type OrgRuleKind, type OrgRulesDoc,
} from '../../core/org/org-rules.js'
import {
  OrgRulesError, orgRuleLayersFor, orgRuleNodeOf, orgRuleRev, orgRulesFileOf, readOrgRules, resolveOrgRuleNode, writeOrgRule,
  type OrgRuleNode, type OrgRuleWrite,
} from '../../core/org/org-rules-store.js'

export const orgRulesV1Router = Router()

const LIMITS = { items: ORG_RULES_MAX, sentences: ORG_RULE_SENTENCES_MAX, chars: ORG_RULE_CHARS_MAX }

async function tasks() {
  const { orgTaskView } = await import('../../core/org/org-store.js')
  return orgTaskView()
}

function fail(res: Response, next: NextFunction, err: unknown): void {
  if (err instanceof OrgRulesError) {
    res.status(err.status).json({ error: err.message, code: err.code })
    return
  }
  sendError(res, next, err)
}

/** Every item, the ones a hand edit put past the limit too (so they can be read and deleted by number): `over` counts those. */
const view = (node: OrgRuleNode, doc: OrgRulesDoc, file: string) => {
  const over = readableItems(doc.rules).over + readableItems(doc.memory).over
  const withRev = (items: OrgRuleItem[]) => items.map((i) => ({ ...i, rev: orgRuleRev(i) }))
  return { node, file, rules: withRev(doc.rules), memory: withRev(doc.memory), over }
}

orgRulesV1Router.get('/org/rules', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const all = await tasks()
    const nodeRef = typeof req.query.node === 'string' ? req.query.node : ''
    if (nodeRef) {
      const node = resolveOrgRuleNode(nodeRef, all)
      res.json({ ...view(node, await readOrgRules(node.id), orgRulesFileOf(node.id)), limits: LIMITS })
      return
    }
    let taskId = typeof req.query.task === 'string' ? req.query.task : ''
    if (!taskId) {
      const sid = callerSidOrOutside(req)
      if (sid) {
        const { resolveCaller } = await import('../../core/sessions/session-send-core.js')
        const caller = await resolveCaller(sid)
        taskId = caller.kind === 'session' ? caller.record.taskId ?? '' : ''
      }
    }
    if (taskId) {
      // A task id's start names it from 8 characters, as a node's does (org-rules-store.ts).
      const found = matchIdRef(all, taskId).filter((t) => t.id === taskId || taskId.length >= 8)
      const task = found.length === 1 ? found[0] : undefined
      if (!task) throw new OrgError('unknown_task', 404, found.length > 1 ? `"${taskId}" names ${found.length} tasks: give the whole id.` : `No task "${taskId}".`)
      const layers = await orgRuleLayersFor(task, all)
      res.json({ task: { id: task.id, title: task.title }, layers: layers.map((l) => view({ id: l.id, name: l.name, level: l.level }, l.doc, l.file)), limits: LIMITS })
      return
    }
    // Every node that holds any: the org's whole set, for a person's overview.
    const nodes = all.flatMap((t) => { const n = orgRuleNodeOf(t, all); return n ? [n] : [] })
    const docs = await Promise.all(nodes.map((n) => readOrgRules(n.id)))
    const layers = nodes.flatMap((n, i) => {
      const doc = docs[i]!
      return doc.rules.length || doc.memory.length ? [view(n, doc, orgRulesFileOf(n.id))] : []
    })
    res.json({ layers, limits: LIMITS })
  } catch (err) {
    fail(res, next, err)
  }
})

const kindOf = (raw: unknown): OrgRuleKind => {
  if (raw === 'rule' || raw === 'rules') return 'rule'
  if (raw === 'memory' || raw === 'memories') return 'memory'
  throw new OrgError('bad_kind', 400, '`kind` is "rule" or "memory".')
}

const optText = (raw: unknown, name: string): string | undefined => {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') throw new OrgError(`bad_${name}`, 400, `\`${name}\` is a string.`)
  return raw
}

async function write(req: Request, res: Response, next: NextFunction, change: (kind: OrgRuleKind) => OrgRuleWrite, kindRaw: unknown): Promise<void> {
  try {
    primaryOnly('ORG rules are written')
    const node = resolveOrgRuleNode(String(req.params.node ?? ''), await tasks())
    const { writer } = await nodeCaller(req)
    const by = writer.by === 'human' ? 'you' : writer.byName ?? 'an agent'
    const doc = await writeOrgRule(node, change(kindOf(kindRaw)), by)
    res.json({ ...view(node, doc, orgRulesFileOf(node.id)), limits: LIMITS })
  } catch (err) {
    fail(res, next, err)
  }
}

orgRulesV1Router.post('/org/rules/:node', (req, res, next) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  void write(req, res, next, (kind) => {
    const text = optText(body.text, 'text')
    if (text === undefined) throw new OrgError('bad_text', 400, 'Give the words: `text`.')
    const source = optText(body.source, 'source')
    return { action: 'add', kind, text, ...(source !== undefined ? { source } : {}) }
  }, body.kind)
})

const nOf = (raw: unknown): number => {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) throw new OrgError('bad_index', 400, '`n` is the item\'s number, 1 or more.')
  return n
}

orgRulesV1Router.put('/org/rules/:node/:kind/:n', (req, res, next) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  void write(req, res, next, (kind) => {
    const text = optText(body.text, 'text')
    const source = optText(body.source, 'source')
    if (text === undefined && source === undefined) throw new OrgError('bad_text', 400, 'Give the new words (`text`), a new `source`, or both.')
    const rev = optText(body.rev, 'rev')
    return { action: 'edit', kind, n: nOf(req.params.n), ...(text !== undefined ? { text } : {}), ...(source !== undefined ? { source } : {}), ...(rev !== undefined ? { rev } : {}) }
  }, req.params.kind)
})

orgRulesV1Router.delete('/org/rules/:node/:kind/:n', (req, res, next) => {
  const rev = typeof req.query.rev === 'string' ? req.query.rev : undefined
  void write(req, res, next, (kind) => ({ action: 'delete', kind, n: nOf(req.params.n), ...(rev !== undefined ? { rev } : {}) }), req.params.kind)
})
