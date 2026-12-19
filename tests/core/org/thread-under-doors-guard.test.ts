/**
 * Guard: every door that tells a node, or decides by itself, what happens to a thread sharing a
 * matter with an open one knows the third word (experiment threads_layers, src/core/org/thread-under.ts:
 * merge = the same question again, under = another question of that matter, apart = another matter).
 * 2026-12-02, a day of real use: the doors knew only merge or apart, so 30 threads that were another
 * question of an open card's matter became second cards or were merged away; 14 of 15 node merges by
 * thread_update followed a thread check notice (since removed) that said only "Merge".
 *
 * Read from the source, two kinds:
 *   performers  every call under src/ of the merge itself (the model's mergeThreads, the store's
 *               mergeThread, mergeAcrossTree), by file, the declaration it is in, and its place among
 *               that declaration's calls of the same kind (`#2` on: a new call in a door already
 *               listed is a new entry);
 *   words       every string under src/ that names a merge for a node (merge_into, a line's merge=,
 *               "merge it into"), by file and declaration.
 * Each is listed: `knows` (its body is proved below to read the layers: under, branch_of, the switch or
 * a layer read), or a reason of its own why no branch fits there. A new door, or a new merge word in
 * one, fails here until it is listed with what it does for a branch.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const SRC = path.join(ROOT, 'src')

const KNOWS = 'knows'
/** What proves a body reads the layers. */
const LAYER_READ = /under=|branch_of|underNow\(|threadsLayersNow\(|oneLayer\(|branchCandidates\(|\{ branch \}|\.under\b/

const PERFORMERS: Record<string, string> = {
  'src/core/org/reply-card-merged.ts writeMerges mergeAcrossTree': 'the reply\'s merge lines as the session gave them; a line\'s under= is read before them (thread-followup-joins.ts joinLines, threads_followup_joins), else written by writeCards\' under loop',
  'src/core/org/reply-card-merged.ts writeMerges mergeThread': 'the reply\'s merge lines as the session gave them; a line\'s under= is read before them (thread-followup-joins.ts joinLines, threads_followup_joins), else written by writeCards\' under loop',
  'src/core/org/thread-elsewhere.ts mergeElsewhere mergeThread': 'thread_update merge_into on a thread another node holds, as the caller gave it; branch_of goes with its own call there',
  'src/core/org/card-line-below.ts linesForBelow mergeThread': 'a reply\'s merge line on a thread another node holds, as the session gave it (both on one holder); a line\'s under= is not read for another node\'s thread',
  'src/core/org/thread-join-due.ts joinsDue mergeThreads': KNOWS,
  'src/core/org/organize/merge.action.ts applyMerge mergeThread': 'the pair he applied on the page (Organize): mergeRefusal, asked inside the same locked write, refuses two threads of one layer (oneLayer) before the store merges',
  'src/core/org/organize/merge.action.ts applyMerge mergeThreads': 'a dry run of that same merge on a copy for the three Organize rules (guardWrite): nothing is written; a one-layer pair was refused just above it (mergeRefusal, oneLayer)',
  'src/core/org/thread-followup-joins.ts joinFollowUp mergeThread': 'a branch read as the merge it means (threads_followup_joins): only his message\'s thread, only into a thread his words may join (never one waiting on his decision); a separate piece of work named (separate_reason, apart=) keeps its branch, and a refused join leaves the branch to be written as asked',
  'src/core/org/thread-chat-first.ts joinTurn mergeThread': 'threads_chat_first: his chat-only message joins the one thread the turn\'s lines wrote; a line\'s under= on it names it and opens it instead (placeTurn), so a branch is always the node\'s own line',
  'src/core/org/card-line-below.ts belowAtStop mergeThreads': 'a dry run of a merge line on a copy of another node\'s file: nothing is written',
  'src/core/org/reply-card-stop.ts check mergeThreads': 'a dry run of a merge line on a copy: nothing is written; a line\'s under is tried beside it (underRefusal)',
  'src/core/org/thread-audit-merge.ts losesNothing mergeThreads': 'a dry run on a copy of two cards whose pair the Organize key already let through (never one layer: mergeRefusal)',
  'src/core/org/thread-audit-rules.ts mergeTakes mergeThreads': 'a dry run on a copy: whether the merge of a proposed pair goes through; one-layer pairs are left out before it (repeatCandidates)',
  'src/core/org/thread-answered-check.ts markAnsweredGroup mergeThreads': 'one reply that answers several of his questions at once: the same words on each card, read by no model as a matter; a branch merged so stays in its layer (branchesAfterMerge)',
  'src/core/org/thread-one-reply.ts mergeOneReply mergeThreads': 'cards that show one and the same reply with no summary of their own: one card by sight, not by a reading of the matter; a branch merged so stays in its layer (branchesAfterMerge)',
  'src/core/org/thread-join-check.ts splitWhereItIs mergeThreads': 'a node\'s split of a message the 3-minute filing join moved: the place the node asked for (filing at arrival is out of this class)',
  'src/core/org/thread-tree-merge.ts mergeAcrossTree mergeThreads': 'a trial on a copy before a merge across a task tree, which a branch cannot cross (branch_of is node-local)',
  'src/core/org/thread-tree-merge.ts mergeAcrossTree mergeThread': 'the merge across a task tree carried out as its caller asked; a branch cannot cross nodes (branch_of is node-local)',
  'src/core/org/threads-model.ts carryHisWords mergeThreads': 'his own words that close a thread, carried into it: no matter is read',
  'src/core/org/threads-model.ts mergeThreads mergeThreads': 'the merge\'s own try of the other way, on the same file, only so a refusal names a call that goes (thread-merge-way.ts): nothing of it is written',
  'src/core/org/threads-model.ts mergeThreads mergeThreads #2': 'the merge\'s own try of the merge that states one decision, on the same file, only so the join refusal names it when it goes: nothing of it is written',
  'src/core/org/threads-model.ts splitMessageInto mergeThreads': 'a split straight into another thread: the one made in the same write only carries the message on',
  'src/core/org/threads-store.ts mergeThread mergeThreads': 'the store\'s one write of every merge its callers decided (it logs a session\'s join of the thread his message opened)',
  'src/core/sessions/status-thread-title.ts settleHeldTitles mergeThreads': 'the node\'s own merge word in its status answer (a held title asked only for the same subject); its branch is thread_update branch_of, named in the branch paragraph of its prompt',
  'src/web/routes/org-threads-v1.ts projected mergeAcrossTree': 'thread_update merge_into: the caller\'s own word that it is the same question; branch_of is the same op\'s other argument',
  'src/web/routes/org-threads-v1.ts projected mergeThread': 'thread_update merge_into: the caller\'s own word that it is the same question; branch_of is the same op\'s other argument',
}

const RULE_BESIDE = 'an always-loaded rule: with threads_layers on, session-context.ts withLayers swaps in the one-matter rule\'s twin that names the third way (ONE_MATTER_*_RULE_UNDER), or adds the branch sentence in the other modes'

const WORDS: Record<string, string> = {
  'src/core/org/thread-followup-joins.ts keptUnderWords': 'told after a line\'s under= was written as a branch (threads_followup_joins kept it under because the reply gives the parent its own words): it names the branch it left and offers merge_into as the next step, never another under',
  'src/core/org/thread-agent-files-switch.ts joinWords': 'the one form of a join each door that knows the layers names (forNowStopLine, cardLineWords, proposalWords, CARD_STOP_LINES.nothing): the merge line, or with threads_explicit_open the call; the door says the branch beside it',
  'src/core/org/thread-agent-files-switch.ts mergeLineRefusal': 'threads_explicit_open: told when a card line\'s merge= with no words of his merged nothing; it names only the same two threads\' merge, which goes once his question there has its answer (never a new place for a matter)',
  'src/core/org/reply-card-stop.ts CARD_STOP_LINES.merge': KNOWS,
  'src/core/org/threads-model.ts mergeThreads': 'the join refusal naming the merge that states his words are that decision, for the same two cards, only once a try of it goes: never a branch, his words join the decision card',
  'src/core/org/thread-merge-way.ts mergeCall': 'the merge a refusal names for the same two cards (the same merge reversed, or saying they are one decision), tried first with the same rule: never a new place for a matter, so no branch is named',
  'src/ops/org-threads.ts UPDATE_INPUT.decision': 'decision "same" beside merge_into says two cards ask him one decision: the same pair, no new place for a matter, so no branch fits',
  'src/core/org/thread-capture.ts threadHintText': KNOWS,
  'src/core/org/thread-dup-words.ts sameMatterOpenedWords': KNOWS,
  'src/core/org/thread-question.ts ownQuestionRefusal': KNOWS,
  'src/core/org/thread-summary-stop.ts answeredBeforeHimReason': KNOWS,
  'src/core/org/threads-held.ts createdAnswer': KNOWS,
  'src/core/org/thread-rules.ts ONE_MATTER_OP_RULE_UNDER': KNOWS,
  'src/core/org/thread-rules.ts ONE_MATTER_OP_RULE_JOINS': KNOWS,
  'src/core/org/thread-rules.ts KEPT_BODY': RULE_BESIDE,
  'src/core/org/thread-rules.ts ONE_MATTER_OP_RULE': RULE_BESIDE,
  'src/core/org/thread-rules.ts TAG_BODY': RULE_BESIDE,
  'src/core/sessions/session-context.ts EACH_QUESTION': RULE_BESIDE,
  'src/core/sessions/session-context.ts EACH_QUESTION_KEPT': RULE_BESIDE,
  'src/core/sessions/session-context.ts SAME_THING': RULE_BESIDE,
  'src/core/org/thread-related.ts relatedThreadsText': 'related threads, mostly other tasks\' where a branch cannot go (branch_of is node-local); the node\'s own open threads are the note\'s Open list, which offers under (threadHintText)',
  'src/core/sessions/status-threads.ts threadQuestionBlock': 'the status question\'s answer has no branch field: its merge is asked only "if it is that subject"; a branch is thread_update branch_of, named in the branch paragraph of the prompt',
  'src/core/hints/hint-registry.ts BUILT_IN': 'the description of the note on his message in the hint registry; the note itself offers under (threadHintText, cardLineWords)',
  'src/core/op-cards.ts threadWords': 'the receipt card of a merge op already made: no choice is offered there',
  'src/core/org/thread-tree-merge.ts mergeAcrossTree': 'the refusal of a merge already asked, naming where merge_into reaches',
  'src/core/org/threads-model.ts notReacted': 'the refusal of a close\'s quote of his words, naming where they are',
  'src/core/org/threads-model.ts splitMessageInto': 'the refusal of a split into the thread it is already in',
  'src/lib/card-merge-line.ts mergeLine': 'the reader\'s words for a merge line it cannot read (moved out of card-tag.ts parseCardLine): its form, and with mergeRides the decision it may carry, no choice',
  'src/ops/org-thread-parents.ts op:thread_parent.description': 'the parents op itself: it names a merge only for two asks of the same question',
  'src/ops/org-threads.ts op:thread_update.description': 'the op\'s own schema: branch_of\'s argument says another question of a thread\'s matter (BRANCH_OF_ARG), and the branch paragraph rides the prompt while threads_layers is on',
  'src/ops/org-threads.ts op:thread_update.handler': 'the refusal of a merge_into sent with other fields: it goes alone',
  'src/ops/org-threads.ts UPDATE_INPUT.user_words': 'his words asking to combine: a merge he asked for himself',
  'src/ops/org-threads.ts SPLIT_INPUT.title': 'a split\'s own arguments: one message moves, no matter is read',
  'src/ops/org-threads.ts op:thread_split.description': 'a split\'s own description: one message moves, no matter is read',
  'src/ops/org-threads.ts op:thread_split.handler': 'a split\'s own answer: one message moves, no matter is read',
  'src/ops/org-threads.ts op:thread_split.renamedInput': 'a split\'s argument alias: one message moves, no matter is read',
  'src/ops/org-threads.ts titleSplitThread': 'a split\'s title answer: one message moves, no matter is read',
  'src/ops/org-threads.ts notAppliedWords': 'what an older server did with a split\'s merge_into: finish the move asked',
  'src/ops/thread-corrected-call.ts CORRECTIONS': 'the refusal of a split of a thread\'s last message, naming the call that moves it whole',
  'src/web/routes/org-threads-v1.ts projected': 'the route\'s refusals of a merge_into it cannot read',
  'src/providers/offline-host-core.ts createOfflineHostCore': 'the host\'s table of a held split\'s argument alias (into for merge_into), as the op\'s own renamedInput: it only reads which key a call set, no matter is read',
}

/** Doors the source scan cannot see by their words (they name no merge call), proved to know the layers. */
const NAMED: Array<{ file: string; decl: string; why: string }> = [
  { file: 'src/core/org/thread-one-matter.ts', decl: 'joinRefusal', why: 'a merge into his decision refused: the branch is offered' },
  { file: 'src/core/org/thread-dup-words.ts', decl: 'sameMatterWords', why: 'thread_create refused as an open card\'s matter: the branch is offered' },
  { file: 'src/core/org/thread-for-now.ts', decl: 'forNowAtStop', why: 'the Stop hold: under places the thread, a thread waiting on his decision is a candidate' },
  { file: 'src/core/org/thread-for-now.ts', decl: 'judgeJoin', why: 'the turn end\'s judge has a fourth word' },
  { file: 'src/core/org/thread-audit-rules.ts', decl: 'repeatCandidates', why: 'the thread check never pairs one layer' },
  { file: 'src/core/org/reply-card-stop.ts', decl: 'check', why: 'the Stop check tries a line\'s under' },
]

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return /\.ts$/.test(e.name) ? [p] : []
  })
}
/** A file's code: comments blanked, lines kept (so a position still names its line). */
const code = (file: string): string => fs.readFileSync(file, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

const TOP = /^(?:export\s+)?(?:async\s+)?(?:function\s+([A-Za-z_$][\w$]*)|const\s+([A-Za-z_$][\w$]*)|(defineOp)\(|class\s+([A-Za-z_$][\w$]*))/
const MEMBER = /^ {2}([A-Za-z_$][\w$]*): /

/** The declaration a line is in: a function, a const (with its two-space member: CARD_STOP_LINES.forNow), or an op by its name. */
function declOf(lines: readonly string[], at: number): { name: string; start: number; end: number } {
  let member: { name: string; line: number } | null = null
  for (let i = at; i >= 0; i--) {
    const m = TOP.exec(lines[i]!)
    if (m) {
      let name = m.slice(1).find(Boolean)!
      if (name === 'defineOp') name = `op:${/name: '([^']+)'/.exec(lines.slice(i, i + 5).join('\n'))?.[1] ?? '?'}`
      const isFunction = /\bfunction\s/.test(lines[i]!)
      let end = lines.length
      for (let j = i + 1; j < lines.length; j++) if (TOP.test(lines[j]!)) { end = j; break }
      if (member && !isFunction) {
        let mEnd = end
        for (let j = member.line + 1; j < end; j++) if (MEMBER.test(lines[j]!)) { mEnd = j; break }
        return { name: `${name}.${member.name}`, start: member.line, end: mEnd }
      }
      return { name, start: i, end }
    }
    if (!member) { const mm = MEMBER.exec(lines[i]!); if (mm) member = { name: mm[1]!, line: i } }
  }
  return { name: '<top>', start: 0, end: lines.length }
}

interface Found { key: string; body: string }

function scan(): { performers: Map<string, Found>; words: Map<string, Found> } {
  const performers = new Map<string, Found>()
  const words = new Map<string, Found>()
  const calls = new Map<string, number>()
  for (const file of files(SRC)) {
    const rel = path.relative(ROOT, file)
    const lines = code(file).split('\n')
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/(?<![\w.])(?:store\.)?(mergeThreads|mergeThread|mergeAcrossTree)\(/g)) {
        if (/function\s+$/.test(line.slice(0, m.index))) continue
        const d = declOf(lines, i)
        // One entry per call: a second call of the same kind in one declaration is `#2`, so it is listed (and proved) on its own.
        const base = `${rel} ${d.name} ${m[1]}`
        const seen = (calls.get(base) ?? 0) + 1
        calls.set(base, seen)
        const key = seen === 1 ? base : `${base} #${seen}`
        performers.set(key, { key, body: lines.slice(d.start, d.end).join('\n') })
      }
      if (/['"`][^'"`\n]*?(?:merge_into|merge=\\?"|merge it into)/.test(line)) {
        const d = declOf(lines, i)
        const key = `${rel} ${d.name}`
        words.set(key, { key, body: lines.slice(d.start, d.end).join('\n') })
      }
    })
  }
  return { performers, words }
}

describe('every door for a thread that shares a matter with an open one knows the branch', () => {
  const found = scan()

  for (const [kind, table, list] of [['performer', PERFORMERS, found.performers], ['words', WORDS, found.words]] as const) {
    it(`every ${kind} under src/ is listed, and each that knows proves it`, () => {
      const unknown = [...list.keys()].filter((k) => !(k in table))
      expect(unknown, `a new ${kind}: make it know threads_layers (under, branch_of, oneLayer) or list it here with why no branch fits`).toEqual([])
      expect(Object.keys(table).filter((k) => !list.has(k)), 'stale entries').toEqual([])
      for (const [k, why] of Object.entries(table)) {
        if (why === KNOWS) expect(list.get(k)!.body, `${k} is listed as knowing the layers`).toMatch(LAYER_READ)
        else expect(why.length, k).toBeGreaterThan(30)
      }
    })
  }

  it('the doors named by what they do read the layers', () => {
    for (const d of NAMED) {
      const lines = code(path.join(ROOT, d.file)).split('\n')
      const at = lines.findIndex((l) => new RegExp(`function ${d.decl}[(<]`).test(l))
      expect(at, `${d.file} ${d.decl}`).toBeGreaterThan(-1)
      expect(lines.slice(at, declOf(lines, at).end).join('\n'), `${d.decl}: ${d.why}`).toMatch(LAYER_READ)
    }
  })

  it('the rules a node reads with the switch on: both prompt paths go through withLayers', () => {
    const ctx = code(path.join(ROOT, 'src/core/sessions/session-context.ts'))
    // Both prompt paths (a task that keeps Threads, and Main or a lead) name the third way through it (tests/core/org/thread-layers-prompt.test.ts reads the result).
    expect(ctx.match(/withLayers\(/g)?.length).toBe(2)
  })

  it('every door that knows the layers names the ways in the one-matter rule\'s words, never "the same question again"', () => {
    // 2026-12-02 review: "the same question again" for the join put "how a part works" under the thread, against his rule (thread-asks.ts).
    const OLD = /same question (?:again|twice)|asks? one (?:of your open threads )?again|another question of (?:one's|its|that|a thread's|[$]\{[^}]+\}'s) matter/i
    for (const [k, why] of [...Object.entries(PERFORMERS), ...Object.entries(WORDS)]) {
      if (why !== KNOWS) continue
      const body = found.performers.get(k)?.body ?? found.words.get(k)?.body ?? ''
      expect(body, k).not.toMatch(OLD)
    }
  })

  it('Walnut\'s own placing keeps the node\'s apart: a thread kept apart is never placed (thread-layers-auto-rules.ts mayAutoPlace)', () => {
    const rules = code(path.join(ROOT, 'src/core/org/thread-layers-auto-rules.ts'))
    expect(rules).toMatch(/export function mayAutoPlace[\s\S]*?!t\.apart/)
  })
})
