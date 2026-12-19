/**
 * Where the router sent an incoming message, as one secondary line: the same component on a mail row
 * and in the reader head, so the two surfaces always say the same thing about one message.
 *
 * The target's name is a `<button>`, never an `<a href>`: a link inside the row would hand the row's
 * right-click back to the browser (`keepNativeContextMenu`).
 */
import type { KeyboardEvent, SyntheticEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { MailRouteDto, MailRoutingCoverage } from '@/api/mail';
import { apiGet } from '@/api/client';
import { fetchTask } from '@/api/tasks';
import { openTaskHere } from '@/utils/open-session';
import { openLetterAnywhere } from '@/utils/open-anywhere';
import './mail-route.css';
import { mailRouteAction, mailRouteView, orgNodePath, outgoingRouteView, routerPathOf, rowShowsRoute, type MailRouteAction, type MailRouteLink } from './mail-route-model';
import { orgPlaceHref } from '@/components/org/org-place';

const stop = (event: SyntheticEvent) => { event.stopPropagation(); };
// Only the keys that activate the button: every other key still reaches the app's own shortcuts.
const stopActivation = (event: KeyboardEvent) => {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
};

export function MailRouteLine({ route, surface, subject, routingArea, routingCoverage, outgoing, unavailable = false }: {
  route: MailRouteDto | undefined;
  /** The person's own sent mail or draft, outside its own list: never routed, and the line says why. */
  outgoing?: 'sent' | 'draft' | null;
  unavailable?: boolean;
  surface: 'row' | 'reader';
  /** The reader's subject, named on the router's page when its "Open router" is followed. */
  subject?: string;
  /** The area whose router takes this message: the line names it on every surface. */
  routingArea?: { id: string; name: string; paused?: boolean };
  /** With no area: why no router has the message (the server's `routingCoverage`). */
  routingCoverage?: MailRoutingCoverage;
}) {
  const navigate = useNavigate();
  // Where the message went or why it went nowhere, on one line (a row draws it only when `rowShowsRoute`).
  const view = outgoing ? outgoingRouteView(outgoing) : mailRouteView(route, unavailable, routingArea, routingCoverage);
  const go = (link: MailRouteLink) => {
    if (link.kind === 'letter') { openLetterAnywhere(link.id); return; }
    if (link.kind === 'task') {
      // Its details open too: a routed task often has no session yet, and a bare highlight in the
      // task list reads as nothing happened.
      openTaskHere(link.id, navigate, { detail: true });
      return;
    }
    void fetchTask(link.id)
      .then((task) => navigate(orgNodePath(task)))
      .catch(() => navigate(orgNodePath(null)));
  };
  // The reader offers the one next step a stuck state has (the row keeps to its line).
  const action = surface === 'reader' && !unavailable && !outgoing ? mailRouteAction(view, route, routingArea) : null;
  const act = (next: MailRouteAction) => {
    // The router's page says which message brought the person there and what to do (OrgRouterFromMail).
    const state = [view.lead, view.name].filter(Boolean).join(' ') + (view.detail ? ` · ${view.detail}` : '');
    void apiGet<unknown>('/api/v1/router/areas')
      .then((body) => {
        const path = routerPathOf(body, next.areaId);
        const node = new URLSearchParams(path.split('?')[1] ?? '').get('node');
        navigate(path, node ? { state: { fromMail: { node, subject: subject ?? '', state } } } : undefined);
      })
      .catch(() => navigate(orgPlaceHref()));
  };
  const row = surface === 'row';
  // A row says where its mail went, or that something is wrong; the quiet states are the reader's.
  if (row && !rowShowsRoute(view, routingArea)) return null;
  // A letter's lead is a link: the family's, inside the lead (which keeps its place in the line).
  const lead = view.link?.kind === 'letter' ? (
    <span className="mail-route-lead">
      <button
        type="button"
        className="btn btn-link btn-link-inline mail-route-link"
        data-testid={`${row ? 'mail-row' : 'mail-reader'}-route-letter`}
        title={view.title}
        aria-label="Open the letter"
        onPointerDown={stop}
        onMouseDown={stop}
        onKeyDown={stopActivation}
        onClick={(event) => { event.stopPropagation(); event.preventDefault(); go(view.link!); }}
      >
        {view.lead}
      </button>
    </span>
  ) : <span className="mail-route-lead">{view.lead}</span>;
  // The target's name tells one routed mail from the next and is what the person clicks, so on a row
  // it is a title (text-fit.css .wn-title: wraps, never cut); the reader shows every word anyway.
  const name = view.name ? (view.link ? (
    <button
      type="button"
      className={`btn btn-link btn-link-inline mail-route-link${row ? ' wn-title' : ''}`}
      data-testid={`${row ? 'mail-row' : 'mail-reader'}-route-link`}
      title={view.title}
      aria-label={view.link.kind === 'vp' ? `Open ${view.name} in Org` : view.link.kind === 'letter' ? 'Open the letter' : `Open task ${view.name}`}
      onPointerDown={stop}
      onMouseDown={stop}
      onKeyDown={stopActivation}
      onClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        go(view.link!);
      }}
    >
      {view.name}
    </button>
  ) : (
    <span className={`mail-route-name${row ? ' wn-title' : ''}`} data-testid={`${row ? 'mail-row' : 'mail-reader'}-route-name`}>
      {view.name}
    </span>
  )) : null;
  const attrs = {
    'data-testid': row ? 'mail-row-route' : 'mail-reader-route',
    'data-route-status': view.status,
    'data-route-area': route?.areaId,
    ...(view.link?.kind === 'letter' ? { 'data-route-letter': view.link.id } : {}),
    ...(route?.target ? {
      'data-target-kind': route.target.kind,
      'data-target-id': route.target.id,
      'data-target-available': String(!!view.link),
    } : {}),
    title: view.title,
  };
  const mark = <span className="mail-route-mark" data-route-status={view.status} {...(view.link?.kind === 'letter' ? { 'data-route-letter': '' } : {})} aria-hidden="true" />;
  // Same words on both surfaces, laid out twice. A row: the mark and the lead, then the name and the
  // router's reason in one column, the reason beside the name while it has room and on the next line
  // when not, one line cut first (.wn-meta). The reader: the lead, the name and the reason as one
  // sentence after the mark, in full, wrapping as text (2026-11-22 review: the status and its
  // reason took a line each).
  const line = row ? (
    <span className="mail-route mail-route-row" {...attrs}>
      {mark}
      {lead}
      {(name || view.detail) && ' '}
      {(name || view.detail) && (
        <span className="mail-route-rest">
          {name}
          {name && view.detail && ' '}
          {view.detail && (
            <span className="mail-route-why wn-meta">
              <span className="mail-route-sep" aria-hidden="true">·</span>
              {' '}
              <span className="mail-route-detail">{view.detail}</span>
            </span>
          )}
        </span>
      )}
    </span>
  ) : (
    <p className="mail-route mail-route-reader" {...attrs}>
      {mark}
      <span className="mail-route-words">
        {lead}
        {name && ' '}
        {name}
        {view.detail && (
          <>
            {' '}
            <span className="mail-route-sep" aria-hidden="true">·</span>
            {' '}
            <span className="mail-route-detail">{view.detail}</span>
          </>
        )}
      </span>
    </p>
  );
  // Beside the line, never inside it: the row and the reader line keep the same words.
  const next = action ? (
    <button
      type="button"
      className="btn btn-link btn-sm mail-router-link"
      data-testid="mail-reader-route-action"
      data-action={action.kind}
      onKeyDown={stopActivation}
      onClick={(event) => { event.stopPropagation(); act(action); }}
    >
      {action.label}
    </button>
  ) : null;
  // The reader's first layer: which router decided it, above what it decided (the row keeps one line).
  const by = surface === 'reader' && view.by ? (
    <p className="mail-route-by" data-testid="mail-reader-route-by" title={view.by.text}>
      <span className="mail-route-by-lead">{view.by.lead}</span>{' '}
      {view.by.routerId ? (
        <button
          type="button"
          className="btn btn-link btn-link-inline btn-link-quiet mail-route-link"
          data-testid="mail-reader-route-router"
          aria-label={`Open ${view.by.name} in Org`}
          onKeyDown={stopActivation}
          onClick={(event) => { event.stopPropagation(); navigate(`/org?node=${encodeURIComponent(`router:${view.by!.routerId}`)}`); }}
        >
          {view.by.name}
        </button>
      ) : <span className="mail-route-by-name">{view.by.name}</span>}
      {view.by.when && <><span className="mail-route-by-sep" aria-hidden="true"> · </span><span className="mail-route-by-when">{view.by.when}</span></>}
    </p>
  ) : null;
  // One foot under the line, so the step reads as part of it.
  return <>{by}{line}{next && <div className="mail-route-foot" data-testid="mail-reader-route-foot">{next}</div>}</>;
}
