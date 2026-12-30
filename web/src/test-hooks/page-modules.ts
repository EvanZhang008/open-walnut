/**
 * The app's own modules a browser spec reaches from inside the page, by the source path it names.
 *
 * A spec asks `window.__walnutPageModules['/src/api/client.ts']()` and gets the module the app
 * itself runs (its queue, its socket, its stores), on the build the specs run on as on the dev
 * server; an `import('/src/...')` of its own reaches only the dev server. Installed by boot.ts in a
 * build with the test hooks (utils/test-hooks.ts), never in the one users get. A spec that needs
 * another module adds it here; tests/scripts/browser-spa-guard.test.ts fails for a spec that
 * names a path missing from this list, or imports a source path in the page.
 */
export const PAGE_MODULES = {
  'react': () => import('react'),
  'react-dom/client': () => import('react-dom/client'),
  '/src/api/client.ts': () => import('../api/client'),
  '/src/api/page-visits.ts': () => import('../api/page-visits'),
  '/src/api/sessions.ts': () => import('../api/sessions'),
  '/src/api/ws.ts': () => import('../api/ws'),
  '/src/stores/session-status-store.ts': () => import('../stores/session-status-store'),
  '/src/utils/file-drafts.ts': () => import('../utils/file-drafts'),
  '/src/utils/stale-assets.ts': () => import('../utils/stale-assets'),
  '/src/components/notes/extensions/math-katex.ts': () => import('../components/notes/extensions/math-katex'),
  '/src/plugins/link-handlers.ts': () => import('../plugins/link-handlers'),
  '/src/plugins/plugin-passwords.ts': () => import('../plugins/plugin-passwords'),
  '/src/components/common/ConfirmDialog.tsx': () => import('../components/common/ConfirmDialog'),
  '/src/components/common/Lightbox.tsx': () => import('../components/common/Lightbox'),
  '/src/hooks/useModalOverlay.ts': () => import('../hooks/useModalOverlay'),
  '/src/hooks/usePhoneOverlayHistory.ts': () => import('../hooks/usePhoneOverlayHistory'),
  '/src/components/settings/settings-pane-context.tsx': () => import('../components/settings/settings-pane-context'),
  '/src/components/settings/SettingsSection.tsx': () => import('../components/settings/SettingsSection'),
  '/src/components/settings/inputs/ToggleSwitch.tsx': () => import('../components/settings/inputs/ToggleSwitch'),
  '/src/components/settings/inputs/NumberInput.tsx': () => import('../components/settings/inputs/NumberInput'),
  '/src/components/settings/inputs/SegmentedControl.tsx': () => import('../components/settings/inputs/SegmentedControl'),
  '/src/components/settings/inputs/SettingsCheckbox.tsx': () => import('../components/settings/inputs/SettingsCheckbox'),
  '/src/components/settings/inputs/SettingsButton.tsx': () => import('../components/settings/inputs/SettingsButton'),
  '/src/components/settings/inputs/InlineConfirmButton.tsx': () => import('../components/settings/inputs/InlineConfirmButton'),
  '/src/components/settings/inputs/useOptimisticSetting.ts': () => import('../components/settings/inputs/useOptimisticSetting'),
  '/src/components/settings/inputs/useCommitField.ts': () => import('../components/settings/inputs/useCommitField'),
} satisfies Record<string, () => Promise<unknown>>

export type PageModulePath = keyof typeof PAGE_MODULES

declare global {
  interface Window {
    __walnutPageModules?: typeof PAGE_MODULES
  }
}
