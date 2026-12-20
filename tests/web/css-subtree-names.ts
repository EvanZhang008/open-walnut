/**
 * Which names of a style sheet make Chromium style a whole subtree again when they change on an
 * element.
 *
 * For every class, id, attribute and tracked pseudo-class a selector names, Chromium keeps what a
 * change of it on an element can restyle below that element: the features (tag, id, class,
 * attribute) of the styled compounds of the rules that name it in a compound further left. A
 * change then looks only for elements with one of those features. A styled compound that has no
 * feature leaves nothing to look for, and the name's set is marked "the whole subtree" instead
 * (third_party/blink/renderer/core/css/invalidation/rule_invalidation_data_visitor.cc,
 * UpdateInvalidationSetsForComplex: `!features.HasFeatures()`; AddFeaturesToInvalidationSet hands
 * the mark to the set of each name on the left). From then on, every time that name comes or goes
 * on an element, each element under it computes its style again
 * (pending_invalidations.cc, ScheduleInvalidationSetsForNode: "Invalidation set invalidates
 * subtree"), however few of them the rule can match. One such rule is enough for the name, in any
 * sheet of the page.
 *
 * A feature, as that file reads a compound: a tag, an id, a class or an attribute written in it;
 * the same inside an `:is()`, a `:where()` or an `:nth-child(... of S)` when every branch has one;
 * a `::part()` or an engine's own `::-webkit-` element. What stands inside a `:not()` or a
 * `:has()` is no feature. A `::first-line`, a `::first-letter` or a `:host-context()` marks the
 * whole subtree whatever else the compound names, and for the names of that compound too: the
 * first letter can stand in a block further down (the same file, RequiresSubtreeInvalidation;
 * ExtractInvalidationSetFeaturesFromCompound: "even for features in the rightmost compound").
 *
 * WebKit goes another way (Source/WebCore/style/ClassChangeInvalidation.cpp, StyleInvalidator.cpp
 * invalidateStyleForDescendants): it tries the rules filed under the changed class on each element
 * below and styles again only the ones a rule matches.
 *
 * The guard: css-whole-subtree-names-ratchet.test.ts.
 */
import { simplesOf, splitTop, subjectOf } from '../../web/css-subject-keys'
import { compoundsOf } from './css-state-keys'

/** The pseudo-classes whose argument gives the compound they stand in its features, when every branch has one. */
const FEATURE_LISTS: ReadonlySet<string> = new Set(['is', 'where', 'matches', 'any', '-webkit-any', '-moz-any'])
const NTH_OF: ReadonlySet<string> = new Set(['nth-child', 'nth-last-child'])
/** The pseudo-classes whose argument is read for the names it holds (AddFeaturesToInvalidationSetsForSelectorList: every one with a selector list). */
const NAME_LISTS: ReadonlySet<string> = new Set([...FEATURE_LISTS, 'not', 'host', 'host-context'])
/** What marks the whole subtree by itself, for the names of its own compound too (RequiresSubtreeInvalidation). */
const WHOLE_BY_ITSELF: ReadonlySet<string> = new Set(['first-line', 'first-letter', 'host-context'])
/** `::-webkit-*` names that are element types of their own, not an engine's own element: no feature. */
const NOT_AN_ENGINE_ELEMENT = /^-webkit-(?:scrollbar|resizer)/
/**
 * The pseudo-classes Chromium keeps a set for: every one a change of state can turn on or off
 * (third_party/blink/renderer/core/css/css_selector.cc, SupportsPseudoStateChange, read at its
 * source 2026-12-20), by the names a sheet can write, with an argument or without (`:dir(rtl)`,
 * `:lang(en)`, `:state(x)`). Left out: `:has()` (css-has-invalidation-ratchet.test.ts) and the
 * four `:nth-` ones, whose set is one for the whole page
 * (css-positional-subject-ratchet.test.ts).
 */
export const TRACKED_PSEUDO_CLASSES: ReadonlySet<string> = new Set([
  'active', 'active-option', 'active-view-transition', 'active-view-transition-type', 'animated-image', 'any-link', 'autofill',
  'buffering', 'checked', 'default', 'defined', 'dir', 'disabled', 'empty', 'enabled', 'filtered', 'first-child', 'first-of-type',
  'focus', 'focus-visible', 'focus-within', 'fullscreen', 'granted', 'has-slotted', 'hover', 'in-range', 'indeterminate',
  'interest-source', 'interest-target', 'invalid', 'lang', 'last-child', 'last-of-type', 'link', 'link-to', 'modal', 'muted',
  'navigation-source', 'only-child', 'only-of-type', 'open', 'optional', 'out-of-range', 'paused', 'picture-in-picture',
  'placeholder-shown', 'playing', 'popover-open', 'read-only', 'read-write', 'required', 'seeking', 'selection', 'stalled', 'state',
  'target', 'target-after', 'target-before', 'target-current', 'tool-form-active', 'tool-submit-active', 'unbounded', 'user-invalid',
  'user-valid', 'valid', 'visited', 'xr-overlay',
  '-webkit-any-link', '-webkit-autofill', '-webkit-drag', '-webkit-full-screen', '-webkit-full-screen-ancestor',
  '-internal-autofill-previewed', '-internal-autofill-selected', '-internal-dialog-in-top-layer', '-internal-has-datalist',
  '-internal-has-open-menuitem', '-internal-list-box', '-internal-multi-select-focus', '-internal-popover-in-top-layer',
  '-internal-select-contains-input', '-internal-select-has-slotted-button', '-internal-text-field', '-internal-video-persistent',
  '-internal-video-persistent-ancestor',
])

/** The selector list after the `of` of an `:nth-child(2n of S)`, or null. */
function listOfNth(arg: string): string | null {
  const of = /\sof\s/i.exec(arg)
  return of ? arg.slice(of.index + of[0].length) : null
}

/** True when Chromium finds, in this compound, something to look for under a changed element. */
export function hasFeature(compound: string, depth = 0): boolean {
  for (const simple of simplesOf(compound)) {
    if (simple.kind === 'id' || simple.kind === 'class' || simple.kind === 'attr' || simple.kind === 'tag') return true
    if (simple.kind === 'pseudo-element') {
      if (simple.name === 'part' || simple.name.startsWith('-internal-') || (simple.name.startsWith('-webkit-') && !NOT_AN_ENGINE_ELEMENT.test(simple.name))) return true
      continue
    }
    if (simple.arg === undefined || depth >= 8) continue
    const list = FEATURE_LISTS.has(simple.name) ? simple.arg : NTH_OF.has(simple.name) ? listOfNth(simple.arg) : null
    if (list === null) continue
    const branches = splitTop(list, ',').map((branch) => branch.trim()).filter(Boolean)
    if (branches.length > 0 && branches.every((branch) => hasFeature(subjectOf(branch), depth + 1))) return true
  }
  return false
}

/** True when the compound holds what marks the whole subtree by itself. */
function marksWholeByItself(compound: string): boolean {
  return simplesOf(compound).some((simple) => (simple.kind === 'pseudo-element' || simple.kind === 'pseudo-class') && WHOLE_BY_ITSELF.has(simple.name))
}

/** True when a change of a name on the left of this styled compound restyles everything below. */
export function leavesNothingToLookFor(styled: string): boolean {
  return marksWholeByItself(styled) || !hasFeature(styled)
}

/** The class (`.a`), id (`#a`), attribute (`[a]`) and tracked pseudo-class (`:hover`) names of one compound, with those inside `:is()`, `:where()` and `:not()`. */
function namesOf(compound: string, out: Set<string>, depth = 0): void {
  for (const simple of simplesOf(compound)) {
    if (simple.kind === 'class') out.add(`.${simple.name}`)
    else if (simple.kind === 'id') out.add(`#${simple.name}`)
    else if (simple.kind === 'attr') out.add(`[${simple.name}]`)
    else if (simple.kind === 'pseudo-class' && TRACKED_PSEUDO_CLASSES.has(simple.name)) out.add(`:${simple.name}`)
    else if (simple.kind === 'pseudo-class' && simple.arg !== undefined && depth < 8) {
      const list = NAME_LISTS.has(simple.name) ? simple.arg : NTH_OF.has(simple.name) ? listOfNth(simple.arg) : null
      if (list === null) continue
      for (const branch of splitTop(list, ',')) for (const part of compoundsOf(branch.trim())) namesOf(part.compound, out, depth + 1)
    }
  }
}

/**
 * The names of one complex selector whose change, on an element, makes Chromium style everything
 * under it again (under its later siblings, after a `+` or a `~`): every name in a compound left
 * of a styled compound that leaves nothing to look for, and the names of the styled compound
 * itself when it marks the whole subtree by itself (`.box.is-open::first-letter`). Empty for most
 * selectors. Throws on a selector the reader cannot read.
 */
export function wholeSubtreeNames(complex: string): string[] {
  const parts = compoundsOf(complex)
  const styled = parts[parts.length - 1]!.compound
  const itself = marksWholeByItself(styled)
  if (!itself && (parts.length < 2 || !leavesNothingToLookFor(styled))) return []
  const out = new Set<string>()
  for (const part of itself ? parts : parts.slice(0, -1)) namesOf(part.compound, out)
  return [...out].sort()
}
