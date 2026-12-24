/**
 * How to put the Walnut browser extension in Chrome, Firefox or Safari, step by step, with the download
 * this Walnut serves (/downloads/walnut-extension-<browser>.zip, built with the web app). Shared
 * by the connect page (/connect-extension) and Settings → Browser extension.
 *
 * Chrome (and Edge, Brave, Arc) add it first from the Chrome Web Store in one click, and Firefox from
 * addons.mozilla.org; the store keeps it updated. Loading it from Walnut stays below as the other way (each new build first):
 * in Chrome on the machine Walnut runs on, Set up in Chrome does everything around the two clicks
 * only the person may make (Developer mode, Load unpacked): Walnut puts the extension into a
 * folder of its own (kept up to date with every Walnut update), copies its path, and opens the
 * Extensions page (POST /api/v1/browser/extension/setup, core/browser-control/extension-install.ts).
 */
import { useState } from 'react';
import { apiPost } from '@/api/client';
import { copyTextRobust } from '@/utils/clipboard';
import type { ExtBrowser } from './ext-browser';

export { detectBrowser, type ExtBrowser } from './ext-browser';

/** The Walnut extension's Chrome Web Store page (published under Open Walnut, 2026-11-18). */
export const CHROME_STORE_URL = 'https://chromewebstore.google.com/detail/walnut/ngkloakmnoagffcjhgkjkkmdnomkphgn';

/** The Walnut extension's addons.mozilla.org page (listed and public since 2026-12-21). */
export const FIREFOX_STORE_URL = 'https://addons.mozilla.org/en-US/firefox/addon/walnut1/';

/** Safari has no download: the Walnut Mac app carries its extension (desktop/build-safari-extension.sh). */
export const EXTENSION_DOWNLOAD: Record<Exclude<ExtBrowser, 'safari'>, string> = {
  chrome: '/downloads/walnut-extension-chrome.zip',
  firefox: '/downloads/walnut-extension-firefox.zip',
};

function CopyAddress({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="pw-ext-addr"
      title="Copy, then paste it in the address bar"
      onClick={() => { void copyTextRobust(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}
    >
      <code>{text}</code>
      <span>{done ? 'Copied' : 'Copy'}</span>
    </button>
  );
}

/** This page is served by the Walnut on this machine, so a folder Walnut makes is one this browser can load. */
export function onWalnutMachine(host = location.hostname): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');
}

const isMac = () => /Mac/.test(navigator.platform || navigator.userAgent);

interface SetupResult { dir: string; copied: boolean; opened: boolean }

/**
 * Chrome on the machine Walnut runs on: Walnut sets the folder up, the person makes the two clicks.
 * The developer way, so its key is the quiet one; the store's key above is the main step.
 */
function ChromeSetupSteps() {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SetupResult | null>(null);
  const [error, setError] = useState('');
  const setup = async () => {
    setBusy(true); setError('');
    try {
      setDone(await apiPost<SetupResult>('/api/v1/browser/extension/setup', { browser: 'chrome' }, { timeoutMs: 30_000 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ol className="pw-ext-steps" data-testid="ext-steps-chrome-setup">
      <li>
        <button aria-busy={busy ? true : undefined} type="button" className="btn btn-sm" data-testid="ext-setup" disabled={busy} onClick={() => void setup()}>
          {busy ? 'Setting up…' : done ? 'Set up again' : 'Set up in Chrome'}
        </button>{' '}
        Walnut puts the extension in a folder on this computer{isMac() ? ', copies the folder\'s path' : ''} and opens Chrome&apos;s Extensions page. The rest happens in Chrome.
        {done && (
          <span className="pw-ext-done" data-testid="ext-setup-done" style={{ display: 'block', marginTop: 6 }}>
            The folder: <CopyAddress text={done.dir} />{done.copied ? ' (already copied)' : ''}
            {done.opened
              ? <> Chrome opened its Extensions page (if not, open <CopyAddress text="chrome://extensions" />).</>
              : <> Open <CopyAddress text="chrome://extensions" /> in a new tab.</>}
          </span>
        )}
        {error && <span className="settings-test-result" data-kind="fail" role="alert" style={{ display: 'block' }}>{error}</span>}
      </li>
      <li>On the Extensions page, turn on <b>Developer mode</b> (the switch at the top right). A row of buttons appears: <b>Load unpacked</b>, <b>Pack extension</b>, <b>Update</b>.</li>
      <li>
        Click <b>Load unpacked</b>. Chrome opens a window to pick a folder: {isMac()
          ? <>press <kbd className="wn-key">⌘⇧G</kbd>, paste the folder&apos;s path from step 1 (<kbd className="wn-key">⌘V</kbd>), press <kbd className="wn-key">Return</kbd></>
          : <>paste the folder&apos;s path from step 1 into its address box</>}, then click <b>Select</b>.
      </li>
      <li>Walnut now shows in the list of extensions. Click the puzzle-piece icon in Chrome&apos;s toolbar, pin Walnut, click the Walnut icon, then <b>Connect</b>.</li>
      <li className="pw-ext-note">Updates: Walnut keeps this folder current, and the extension reloads itself after each Walnut update.</li>
    </ol>
  );
}

/** Chrome's one-click way, the recommended one and so the view's main key: its store adds the extension and keeps it updated. */
function ChromeStoreStep() {
  return (
    <div className="pw-ext-store" data-testid="ext-store-step">
      <a className="btn btn-sm btn-primary" data-testid="ext-store" href={CHROME_STORE_URL} target="_blank" rel="noopener noreferrer">
        Add from Chrome Web Store
      </a>{' '}
      Click <b>Add to Chrome</b>, pin Walnut from the puzzle-piece icon in the toolbar, click the Walnut icon, then <b>Connect</b>. Updates come through the store.
    </div>
  );
}

export function ExtensionInstallSteps({ browser }: { browser: ExtBrowser }) {
  if (browser === 'safari') {
    return (
      <ol className="pw-ext-steps" data-testid="ext-steps-safari">
        <li>The Walnut app for Mac carries the Safari extension. Open the Walnut app once, so Safari finds it.</li>
        <li>In Safari, open <b>Safari</b>, <b>Settings</b> (<b>Preferences</b> in an older Safari), <b>Extensions</b> and tick <b>Walnut</b>.</li>
        <li>Click <b>Always Allow on Every Website</b> when Safari asks, so Walnut can fill your logins on any site.</li>
        <li>Click the Walnut icon in Safari&apos;s toolbar, then <b>Connect</b>.</li>
        <li className="pw-ext-note" data-testid="ext-safari-limits">Passwords work in Safari as in Chrome. Agents work best while Safari is the front window: behind other windows, on a locked screen or on a very busy Mac, Safari can pause the extension and an agent's step may fail. For long agent work use Chrome.</li>
        <li className="pw-ext-note">Safari has no side panel: the Walnut icon opens the same page in its popup. Updates come with the Walnut app. It needs Safari 16.4 or later. A Walnut app you built yourself is not signed for Safari: there, turn on <b>Allow unsigned extensions</b> in Safari&apos;s Develop menu first (Safari turns it off each time it quits).</li>
      </ol>
    );
  }
  if (browser === 'firefox') {
    return (
      <>
        <div className="pw-ext-store" data-testid="ext-store-step-firefox">
          <a className="btn btn-sm btn-primary" data-testid="ext-store-firefox" href={FIREFOX_STORE_URL} target="_blank" rel="noopener noreferrer">
            Add from Firefox Add-ons
          </a>{' '}
          Click <b>Add to Firefox</b>, then the Walnut icon in the toolbar, then <b>Connect</b>. Updates come through the store.
        </div>
        <p className="pw-ext-or" data-testid="ext-or-folder">
          Or load the copy Walnut ships with for a session. It gets each new build first:
        </p>
        <ol className="pw-ext-steps" data-testid="ext-steps-firefox">
          <li><a href={EXTENSION_DOWNLOAD.firefox} download>Download the Firefox extension</a> and unzip it.</li>
          <li>Open <CopyAddress text="about:debugging#/runtime/this-firefox" /> in a new tab.</li>
          <li>Click <b>Load Temporary Add-on…</b> and pick <code>manifest.json</code> in the unzipped folder.</li>
          <li>Click the Walnut icon in the toolbar, then <b>Connect</b>.</li>
          <li className="pw-ext-note">Firefox keeps an extension loaded this way until it quits.</li>
        </ol>
      </>
    );
  }
  return (
    <>
      <ChromeStoreStep />
      <p className="pw-ext-or" data-testid="ext-or-folder">
        Or load the copy Walnut ships with. It gets each new build first and needs Chrome&apos;s Developer mode:
      </p>
      {onWalnutMachine() ? <ChromeSetupSteps /> : (
        <ol className="pw-ext-steps" data-testid="ext-steps-chrome">
          <li><a href={EXTENSION_DOWNLOAD.chrome} download>Download the Chrome extension</a> and unzip it.</li>
          <li>Open <CopyAddress text="chrome://extensions" /> in a new tab and turn on <b>Developer mode</b> (top right).</li>
          <li>Click <b>Load unpacked</b> and pick the unzipped folder.</li>
          <li>Pin Walnut from the puzzle-piece menu, click it, then <b>Connect</b>.</li>
        </ol>
      )}
      <p className="pw-ext-note">Works the same in Edge, Brave and Arc (Edge asks once to allow extensions from other stores).</p>
    </>
  );
}
