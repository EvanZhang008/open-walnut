import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AGENT_REF_CHANNEL, openAgentRef, parseAgentRef } from '@/utils/agent-ref-open';
import { randomId } from '@/utils/random-id';
import { openFileAnywhere } from '@/utils/open-anywhere';
import { markUrlValueTaken, takeFromUrl } from '@/utils/url-taken';
// The hand-off card (pw-ext-page, pw-ext-card): the extension's connect page draws the same one.
import '@/styles/passwords.css';
import '@/styles/agent-links.css';

export const OPEN_REF_PATIENCE_MS = 2500;

export function OpenAgentRefPage() {
  const navigate = useNavigate();
  // Said at the read, before the first commit: the address is rewritten in an effect below, and a
  // second mount between the two (late prefs, ui-prefs-remount.ts) would run that effect first
  // and then read a bare address.
  const [parsed] = useState(() => {
    const ref = parseAgentRef(window.location.href);
    if (ref) markUrlValueTaken();
    return ref;
  });
  const [opened, setOpened] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const expiredFile = !!parsed?.token && parsed.ref.kind === 'file';
  // The reader answers within a second as a rule, and this window closes with the answer: only a
  // wait past that is worth explaining, so a normal hand-off never flashes a sentence that reads as a fault.
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    if (!expiredFile) return;
    const timer = setTimeout(() => setWaitedLong(true), OPEN_REF_PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [expiredFile]);
  // The source document did not answer (closed or reloaded): one press looks the file up on every
  // machine, so the person neither waits on it nor has to pick the host. A press, never by itself:
  // a link in a page must not open a file the person did not ask for.
  const openAnywhere = () => {
    if (!parsed || parsed.ref.kind !== 'file') return;
    const { path, line, endLine } = parsed.ref;
    openFileAnywhere({ path, ...(line ? { line } : {}), ...(endLine ? { endLine } : {}), anywhere: true });
  };
  // The reference leaves the address (its token must not stay in the history); it lives in this
  // component from here on, so this document is never mounted again for late prefs (url-taken.ts).
  useEffect(() => { if (parsed) takeFromUrl('/open-ref'); }, [parsed]);
  useEffect(() => {
    if (!confirmed || !parsed || expiredFile) return;
    openAgentRef(parsed.ref, navigate);
    setConfirmed(false);
  }, [confirmed, parsed, navigate, expiredFile]);
  useEffect(() => {
    if (!parsed?.token || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(AGENT_REF_CHANNEL);
    const ask = randomId();
    let live = true;
    let answered = false;
    channel.onmessage = (event) => {
      if (!live || answered || event.data?.answer !== ask) return;
      answered = true;
      // A plugin link the reader could not open itself: this tab goes there, a page of the console or the link.
      const to: unknown = event.data.to;
      if (parsed.ref.kind === 'url' && typeof to === 'string') {
        if (to.startsWith('/')) { navigate(to, { replace: true }); return; }
        // As from the letter: the site is not told where the link was.
        document.head.append(Object.assign(document.createElement('meta'), { name: 'referrer', content: 'no-referrer' }));
        window.location.replace(parsed.ref.url);
        return;
      }
      setOpened(true);
      window.close();
    };
    const params = new URLSearchParams({ token: parsed.token, kind: parsed.ref.kind });
    if (parsed.ref.kind === 'file') {
      params.set('path', parsed.ref.path);
      if (parsed.ref.line) params.set('line', String(parsed.ref.line));
      if (parsed.ref.endLine) params.set('endLine', String(parsed.ref.endLine));
    } else if (parsed.ref.kind === 'url') params.set('url', parsed.ref.url);
    else params.set('id', parsed.ref.id);
    // StrictMode revokes its first effect before this tick; that request must never reach the reader.
    queueMicrotask(() => { if (live) channel.postMessage({ ask, href: `${window.location.origin}/open-ref#${params}` }); });
    return () => { live = false; channel.close(); };
  }, [parsed, navigate]);
  // One card centred on an empty page, as every hand-off page is: it stood as bare lines in the
  // page's top left corner under a 28 px title of its own.
  return <main className="open-agent-ref pw-ext-page">
    <div className="pw-ext-card">
      <h1 className="open-agent-ref-title">{opened ? 'Opened in Walnut' : 'Open in Walnut'}</h1>
      {!parsed ? <p>This reference is not valid.</p> : <>
        <p>{parsed.ref.kind === 'file' ? parsed.ref.path : parsed.ref.kind === 'url' ? parsed.ref.url : parsed.ref.id}</p>
        {!opened && expiredFile && <p role="status">{waitedLong
          ? 'The source document did not answer. Open looks for this file on every machine.'
          : 'Opening in Walnut…'}</p>}
        {/* One Open: confirms a plain reference, or, once the source document did not answer, looks the file up everywhere. */}
        {!opened && (!expiredFile || waitedLong) && (
          <button type="button" className="btn btn-primary pw-ext-go" onClick={expiredFile ? openAnywhere : () => setConfirmed(true)}>Open</button>
        )}
      </>}
    </div>
  </main>;
}
