/** A row's own control: its name, with what it holds at the right; its one line is its hover title, read with the name and not drawn. `off`: dimmed, read, and a press does nothing. */
export function Act({ name, line, count, off, testId, action, onPress }: { name: string; line: string; count?: string; off: boolean; testId: string; action?: string; onPress: () => void }) {
  return (
    <button type="button" role="menuitem" className="org-organize-act" title={line} aria-disabled={off || undefined} data-testid={testId} data-action={action} onClick={() => { if (!off) onPress(); }}>
      <span className="org-organize-act-name">{name}</span>
      <span className="org-organize-act-line">{line}</span>
      {count !== undefined && <span className="org-organize-act-count" data-testid="thread-organize-count">{count}</span>}
    </button>
  );
}
