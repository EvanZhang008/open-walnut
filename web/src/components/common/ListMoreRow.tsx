import type { ButtonHTMLAttributes, ReactNode } from 'react';
import '@/styles/list-more-row.css';

interface ListMoreRowProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  /** Among cards (the board's column): the plain key, whose fill says it is a key. A quiet row
   *  under cards reads as a caption. */
  plain?: boolean;
}

/**
 * The row at a list's end that brings more of its rows (a project's Show more, a status section's
 * Show N more and Show older completed tasks, the board's Show more, Mail's Load older): the
 * family's small full-width key, one component on every list. In a list of rows it is the quiet row
 * key, its words where the rows' titles start (`--list-more-words`, styles/list-more-row.css);
 * among cards it is the plain key (`plain`). The key's attributes (a test id, off, busy, a class a
 * spec finds it by) go on the key. Guard: tests/web/list-more-row-guard.test.ts.
 */
export function ListMoreRow({ className, plain, children, ...rest }: ListMoreRowProps) {
  return (
    <div className="list-more-row">
      <button type="button" {...rest} className={`btn btn-sm btn-block${plain ? '' : ' btn-ghost'}${className ? ` ${className}` : ''}`}>{children}</button>
    </div>
  );
}
