/**
 * A page made of cards, the one way (standard "Page grounds"; look in styles/card-page.css): a
 * grey ground, its content centred, and each card a `.page-card`. Agents, Commands and Routines
 * draw their page in it, their loading and error states too, so the ground never flips; the
 * Apps page (its own scroller, full bleed) and Settings paint the same ground from the same tokens.
 * tests/web/page-ground-guard.test.ts names every routed page as a card page or a working page.
 */
import type { ReactNode } from 'react';
import '@/styles/card-page.css';

interface CardPageProps {
  children: ReactNode;
  /** Rows that hold a name, a schedule and a switch on one line (Routines): 1040 px, not 880. */
  wide?: boolean;
}

export function CardPage({ children, wide }: CardPageProps) {
  return <div className={wide ? 'card-page card-page-wide' : 'card-page'}>{children}</div>;
}
