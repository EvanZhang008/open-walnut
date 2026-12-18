/**
 * Which rules make WebKit, the Mac app's engine, check a whole subtree again each time an element's
 * state flips (`:hover`, `:active`, `:focus`, `:focus-visible`, `:focus-within`).
 *
 * WebKit files every rule that reads a state under a key taken from the compound the state is
 * written in: its id, else an attribute, else its first class, else its tag
 * (Source/WebCore/style/RuleFeature.cpp, makePseudoClassInvalidationKey). When an element's state
 * flips, the rules filed under that element's own id, attributes, classes and tag are looked at,
 * and where the element a rule styles is below the one that flipped, every element under it is
 * checked against the rule (PseudoClassChangeInvalidation.cpp collectRuleSets;
 * StyleInvalidator.cpp invalidateStyleWithMatchElement, Ancestor: invalidateStyleForDescendants).
 * A compound that names no id, attribute, class or tag is filed under "universal": every element
 * whose state flips takes the rule. Inside `:is()`, `:where()` and `:not()` the compound is the one
 * inside the brackets, so in `.row:is(:hover, :focus-within) .actions` both states are universal,
 * although `.row` stands beside the brackets.
 *
 * `:focus-within` flips on the focused element and on each of its ancestors, one after the other
 * (Element.cpp setFocus), so with one such rule in the page every ancestor up to the root has its
 * whole subtree checked, when the focus leaves and again when it lands. `stateUses` reads a
 * selector the way those three files do and says, for each state it names, its key and what the
 * element that flips is to the element the rule styles; `checksWholeSubtree` is the costly pair.
 * The guards: css-state-invalidation-ratchet.test.ts (the style sheets) and
 * tests/e2e/browser/focus-change-main-thread.spec.ts (the page).
 */
import { simplesOf, splitTop } from '../../web/css-subject-keys'

export const STATE_PSEUDO_CLASSES = ['hover', 'active', 'focus', 'focus-visible', 'focus-within'] as const
export type StatePseudoClass = (typeof STATE_PSEUDO_CLASSES)[number]

/** What the element whose state flips must carry for the rule to be looked at. */
export type StateKey = 'id' | 'attribute' | 'class' | 'tag' | 'universal'

/**
 * What the element whose state flips is to the element the rule styles, in WebKit's words
 * (MatchElement::Relation): the element itself, its parent, an ancestor, or one of these beside it.
 */
export type StateRelation = 'subject' | 'parent' | 'ancestor' | 'direct-sibling' | 'indirect-sibling' | 'parent-sibling' | 'ancestor-sibling'

export interface StateUse {
  state: StatePseudoClass
  key: StateKey
  /** The id, attribute, class or tag the rule is filed under; `*` when universal. */
  keyName: string
  relation: StateRelation
  /** Inside a `:has()`: WebKit goes another way for those (css-has-invalidation-ratchet.test.ts). */
  inHas: boolean
}

const STATES: ReadonlySet<string> = new Set(STATE_PSEUDO_CLASSES)
/** The pseudo-classes whose argument is a selector list read as selectors of its own. */
const LISTS: ReadonlySet<string> = new Set(['is', 'where', 'not', 'has', 'matches', 'any', '-webkit-any', '-moz-any'])
const NTH_OF: ReadonlySet<string> = new Set(['nth-child', 'nth-last-child'])
/** Attributes WebKit never files a rule under (RuleFeature.cpp unlikelyToHaveSelectorForAttribute). */
const NOT_A_KEY: ReadonlySet<string> = new Set(['class', 'id', 'style'])

/** The compounds of one complex selector, left to right, each with the combinator that stands before it (`''` before the first). */
export function compoundsOf(complex: string): Array<{ compound: string; before: string }> {
  const s = complex.trim()
  const out: Array<{ compound: string; before: string }> = []
  let depth = 0
  let from = 0
  let before = ''
  let j = 0
  const push = (to: number): void => {
    const compound = s.slice(from, to)
    if (compound) { out.push({ compound, before }); before = '' }
  }
  while (j < s.length) {
    const c = s[j]!
    if (c === '"' || c === "'") {
      for (j++; j < s.length && s[j] !== c; j++) if (s[j] === '\\') j++
      j++
      continue
    }
    if (c === '\\') { j += 2; continue }
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && (c === '>' || c === '+' || c === '~' || /\s/.test(c))) {
      push(j)
      let combinator = ' '
      for (; j < s.length && (s[j] === '>' || s[j] === '+' || s[j] === '~' || /\s/.test(s[j]!)); j++) if (!/\s/.test(s[j]!)) combinator = s[j]!
      before = combinator
      from = j
      continue
    }
    j++
  }
  push(s.length)
  return out
}

/** RuleFeature.cpp computeNextRelation: one combinator further to the left. */
function further(relation: StateRelation, combinator: string): StateRelation {
  if (relation === 'subject' || relation === 'direct-sibling' || relation === 'indirect-sibling') {
    if (combinator === ' ') return 'ancestor'
    if (combinator === '>') return 'parent'
    if (combinator === '~') return 'indirect-sibling'
    return relation === 'subject' ? 'direct-sibling' : 'indirect-sibling'
  }
  if (combinator === ' ' || combinator === '>') return 'ancestor'
  return relation === 'parent' ? 'parent-sibling' : 'ancestor-sibling'
}

type Simples = ReturnType<typeof simplesOf>

/** RuleFeature.cpp makePseudoClassInvalidationKey: the key of the compound a state is written in. */
function keyOf(simples: Simples): { key: StateKey; keyName: string } {
  let attribute = ''
  let className = ''
  let tag = ''
  for (const simple of simples) {
    if (simple.kind === 'id') return { key: 'id', keyName: simple.name }
    if (simple.kind === 'class' && !className) className = simple.name
    if (simple.kind === 'tag') tag = simple.name
    if (simple.kind === 'attr' && !NOT_A_KEY.has(simple.name)) attribute = simple.name
  }
  if (attribute) return { key: 'attribute', keyName: attribute }
  if (className) return { key: 'class', keyName: className }
  if (tag) return { key: 'tag', keyName: tag }
  return { key: 'universal', keyName: '*' }
}

function collect(complex: string, from: StateRelation, inHas: boolean, out: StateUse[]): void {
  const parts = compoundsOf(complex)
  let relation = from
  for (let k = parts.length - 1; k >= 0; k--) {
    const simples = simplesOf(parts[k]!.compound)
    for (const simple of simples) {
      if (simple.kind !== 'pseudo-class') continue
      if (simple.arg !== undefined && LISTS.has(simple.name)) {
        for (const inner of splitTop(simple.arg, ',')) collect(inner, relation, inHas || simple.name === 'has', out)
      } else if (simple.arg !== undefined && NTH_OF.has(simple.name)) {
        // `:nth-child(2n of S)`: a flip in S moves the count for every sibling (computeSubSelectorMatchElement).
        const of = /\sof\s/i.exec(simple.arg)
        const beside: StateRelation = relation === 'ancestor' || relation === 'ancestor-sibling' ? 'ancestor-sibling' : relation === 'parent' || relation === 'parent-sibling' ? 'parent-sibling' : 'indirect-sibling'
        if (of) for (const inner of splitTop(simple.arg.slice(of.index + of[0].length), ',')) collect(inner, beside, inHas, out)
      } else if (STATES.has(simple.name)) {
        out.push({ state: simple.name as StatePseudoClass, ...keyOf(simples), relation, inHas })
      }
    }
    if (k > 0) relation = further(relation, parts[k]!.before)
  }
}

/** Every state pseudo-class one complex selector reads, with the key WebKit files it under. Throws on a selector the reader cannot read. */
export function stateUses(complex: string): StateUse[] {
  const out: StateUse[] = []
  collect(complex, 'subject', false, out)
  return out
}

/**
 * The costly pair: any element whose state flips takes the rule, and the rule styles what is below
 * it (or below its later siblings), so everything there is checked at each flip.
 */
export const checksWholeSubtree = (use: StateUse): boolean => !use.inHas && use.key === 'universal' && (use.relation === 'ancestor' || use.relation === 'ancestor-sibling')

/** The states of one complex selector that are the costly pair; empty for most selectors. */
export function wholeSubtreeStates(complex: string): StatePseudoClass[] {
  return [...new Set(stateUses(complex).filter(checksWholeSubtree).map((use) => use.state))]
}
