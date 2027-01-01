/**
 * The choices of a decision, whole, on the message that asked it (ThreadReply.choices): each with its line of detail,
 * the recommended one marked. The thread's own `options` go once it leaves needs, and the message kept the labels
 * alone: after his pick nobody could see what the other choice said, or which one was recommended (2026-12-25).
 *
 * `options`, the labels, stays what every match goes by (his pick, a changed one, the same question again) and what a
 * release from before reads: one with anything but labels in it drops the field whole. So the rest stands beside it,
 * and choicesOf is the one reader of both. A letter's or a Board choice's message has no labels of its own: he
 * answers those on the item. Browser-safe, pure.
 */
import { holdsHeld, type Holding } from './held-marks.js';

/** One choice as the message keeps it. `id`: the option's own (a Board choice's `value`). */
export interface AskChoice { label: string; id?: string; detail?: string; recommended?: true }

interface Option { id?: string; value?: string; label: string; detail?: string; description?: string; recommended?: boolean }
type Marked = { options?: readonly Option[]; recommended?: string };
type Asks = Omit<Holding, 'letter' | 'choice'> & { options?: readonly Option[]; letter?: unknown; choice?: unknown };

const choice = (o: Option, best?: string): AskChoice => {
  const id = o.id ?? o.value, detail = o.detail ?? o.description;
  return { label: o.label, ...(id ? { id } : {}), ...(detail ? { detail } : {}), ...(o.recommended || (best !== undefined && best === o.value) ? { recommended: true as const } : {}) };
};

/** The choices of an option list, or of the letter or Board choice that holds one, as a message keeps them. Pure. */
export const choicesIn = (m: Marked): AskChoice[] => (m.options ?? []).map((o) => choice(o, m.recommended));

/** What `t` lets him pick from now: its own options, else those of the letter or Board choice it holds (`item`). Pure. */
export function choicesAsked(t: Asks): { choices: AskChoice[]; item?: true } | null {
  if (t.options?.length) return { choices: choicesIn({ options: t.options }) };
  const held = (['letter', 'choice'] as const).find((k) => holdsHeld(t as Holding, k));
  const mark = held && (t[held] as Marked);
  return mark?.options?.length ? { choices: choicesIn(mark), item: true } : null;
}

/** `choices` as stored, or undefined when any of it is malformed: the labels then say what they can. Pure. */
export function storedChoices(v: unknown): AskChoice[] | undefined {
  const text = (x: unknown): boolean => x === undefined || typeof x === 'string';
  const ok = (x: unknown): x is AskChoice => !!x && typeof x === 'object' && typeof (x as AskChoice).label === 'string' && text((x as AskChoice).id) && text((x as AskChoice).detail)
    && ((x as AskChoice).recommended === undefined || (x as AskChoice).recommended === true);
  return Array.isArray(v) && v.length > 0 && v.every(ok) ? v : undefined;
}

/**
 * The choice he picked, as the message that asked keeps it (thread-picked.ts). `id`: the option's own, when it had one (a Board choice's `value`).
 * `each`: he picked several, one by one; `label` then holds all of them as he sent them ("Oak, Pine"), so a reader that knows
 * one label, a release from before it too, still says every one he chose.
 */
export interface Picked { id?: string; label: string; each?: Picked[] }
/** `v` as stored is one. Pure. */
export function storedPick(v: unknown): v is Picked {
  const x = v as Partial<Picked> | null;
  return !!x && typeof x === 'object' && typeof x.label === 'string' && !!x.label && (x.id === undefined || typeof x.id === 'string') && (x.each === undefined || (Array.isArray(x.each) && x.each.length > 1 && x.each.every(storedPick)));
}

/** The choices of a message that asked him: THE one reader. A label with nothing kept beside it (an old row) is a choice with no detail. Pure. */
export function choicesOf(r: { options?: readonly string[]; choices?: readonly AskChoice[] }): AskChoice[] {
  if (!r.options?.length) return [...(r.choices ?? [])];
  return r.options.map((label) => r.choices?.find((c) => c.label === label) ?? { label });
}

/** The message `r` with the choices `asked`; `r` itself when it has them, or when they are not those it asked with. Pure. */
export function withChoices<R extends { options?: readonly string[]; choices?: readonly AskChoice[] }>(r: R, asked: NonNullable<ReturnType<typeof choicesAsked>>): R {
  const { choices, item } = asked;
  const its = r.options?.length ? r.options.length === choices.length && choices.every((c, i) => c.label === r.options![i]) : !!item;
  return its && JSON.stringify(r.choices) !== JSON.stringify(choices) ? { ...r, choices } : r;
}

/**
 * `given` for a question the writer names as one asked already, whose choices are `stored`: the same labels with no line of detail on any
 * say nothing new of what each leads to, so each keeps the one it has. Any detail given, or another label, and the list stands as given. Pure.
 */
export function detailsKept<T extends { label: string; detail?: string }>(given: readonly T[], stored: readonly { label: string; detail?: string }[]): T[] {
  const of = new Map(stored.map((o) => [o.label, o.detail]));
  const same = given.length === stored.length && given.every((o) => !o.detail && of.has(o.label));
  return given.map((o) => (same && of.get(o.label) ? { ...o, detail: of.get(o.label)! } : o));
}
