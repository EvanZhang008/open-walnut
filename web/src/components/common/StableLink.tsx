import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { useStableNavigate } from '@/hooks/useStableNavigate';

/**
 * The router's `<Link>` for a part of the home page: the same anchor and the same in-app move on a
 * plain click, but it reads no router location (`<Link>` does, through useHref), so it never draws
 * for a move of the URL (useStableNavigate.ts says why that matters under Home). `to` is an
 * absolute path.
 */
export function StableLink({ to, replace, state, onClick, target, ...rest }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  /** An in-app path: an absolute one, never a URL of another site. */
  to: `/${string}`;
  replace?: boolean;
  state?: unknown;
}) {
  const navigate = useStableNavigate();
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    // A modified click, another button or another target is the browser's, as with `<Link>`.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || (target && target !== '_self')) return;
    e.preventDefault();
    navigate(to, { replace, state });
  };
  return <a {...rest} href={to} target={target} onClick={click} />;
}
