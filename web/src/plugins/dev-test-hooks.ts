/// <reference types="vite/client" />
/**
 * Test hooks (utils/test-hooks.ts: the dev server and the build the browser specs run on):
 * register a fake plugin settings panel or App from a spec. A panel shows on its plugin's page
 * in Apps, so both the Apps page and Settings import this. Stripped from the build users get.
 */
import { pluginUiRegistry } from './registry'
import { appRegistry } from '@/apps/registry'
import { TEST_HOOKS } from '@/utils/test-hooks'

declare global {
  interface Window {
    __walnutSettingsTestHooks?: { pluginUiRegistry: typeof pluginUiRegistry; appRegistry: typeof appRegistry }
  }
}

if (TEST_HOOKS && typeof window !== 'undefined') {
  window.__walnutSettingsTestHooks = { pluginUiRegistry, appRegistry }
}

export {}
