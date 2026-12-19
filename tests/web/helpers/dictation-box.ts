/**
 * A stand-in for a plain text box, with the members useBoxDictation reads, writes and listens
 * on: its text, its selection, the focus and its events. It does what an engine does to a box
 * whose text is written by script (`value = ...`, as the hook and React write it): the caret
 * goes to the end of it, and an open composition is cut (its letters stay in as text). The
 * same text written again changes nothing.
 */
export class StandInBox {
  private text = ''
  get value(): string { return this.text }
  set value(text: string) { this.show(text) }
  selectionStart = 0
  selectionEnd = 0
  focused = false
  /** Every selection placed by script. */
  placed: Array<{ from: number; to: number }> = []
  /** The letters an input method is composing, and where: [start, end). */
  composing: { start: number; end: number } | null = null
  private readonly heard = new Map<string, Set<(e: Event) => void>>()

  addEventListener(type: string, run: (e: Event) => void): void {
    if (!this.heard.has(type)) this.heard.set(type, new Set())
    this.heard.get(type)!.add(run)
  }
  removeEventListener(type: string, run: (e: Event) => void): void { this.heard.get(type)?.delete(run) }
  /** How many listeners the box has, of every kind. */
  get listeners(): number { return [...this.heard.values()].reduce((n, set) => n + set.size, 0) }
  /** An event of the box, as the engine sends it to the box's own listeners. */
  emit(type: string, fields: Record<string, unknown> = {}): void {
    for (const run of [...(this.heard.get(type) ?? [])]) run({ type, ...fields } as unknown as Event)
  }

  focus(): void { this.focused = true }
  setSelectionRange(from: number, to: number): void {
    this.selectionStart = from; this.selectionEnd = to
    this.placed.push({ from, to })
  }
  /** The box's text written by script. */
  show(text: string): void {
    if (text === this.text) return
    this.text = text
    this.selectionStart = this.selectionEnd = text.length
    this.composing = null
  }
  /** The text after an edit that is not a script's write of the whole box (the person's keys, a setRangeText of the page): the caller puts the caret. */
  edit(text: string): void { this.text = text }
  /** A click in the box. */
  caretTo(from: number, to = from): void { this.selectionStart = from; this.selectionEnd = to }
  /** The person's key: `letters` go in at the caret, over the selection. */
  insert(letters: string): void {
    this.text = this.text.slice(0, this.selectionStart) + letters + this.text.slice(this.selectionEnd)
    this.selectionStart = this.selectionEnd = this.selectionStart + letters.length
    if (this.composing) this.composing.end = this.selectionStart
  }
  /** An input method starts composing at the caret. */
  composeStart(): void { this.composing = { start: this.selectionStart, end: this.selectionStart } }
  /** It commits `characters` for its letters. A composition a script write cut has none left: the characters go in where the caret is. */
  composeCommit(characters: string): void {
    const run = this.composing
    this.composing = null
    if (run) { this.selectionStart = run.start; this.selectionEnd = run.end }
    this.insert(characters)
  }
  get caret(): [string, number, number] { return [this.value, this.selectionStart, this.selectionEnd] }
}
