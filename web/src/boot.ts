import './utils/trace-dispatchers';
import { initDemoGeneration, installDemoGenerationFetch, isDemoOrigin } from './utils/demo-generation';
import { holdDevLoad } from './utils/dev-load-hold-script';
import { TEST_HOOKS } from './utils/test-hooks';
import { PAGE_MODULES } from './test-hooks/page-modules';
import { bootGuard } from './utils/boot-guard';

// The browser specs' way to the app's own modules (test-hooks/page-modules.ts), before anything runs.
if (TEST_HOOKS) window.__walnutPageModules = PAGE_MODULES;

// main is imported below once the Demo check answers, after `load`; in the dev server a module
// script of main itself (the address the import resolves to, so one module) keeps `load` waiting
// for it, and main's boot-shell.ts then holds it for App. Off the Demo only, where the check is
// none and the fetch hook below a no-op: on the Demo, main runs only after its generation is known.
if (import.meta.env.DEV && !isDemoOrigin()) holdDevLoad(import.meta.url.replace(/[^/]*$/, 'main.tsx'));

// A main that did not load (a lost request, a file a deploy replaced) loads the page again, a few
// times, then says so with Try again (boot-guard-inline.ts).
void initDemoGeneration().then(() => {
  installDemoGenerationFetch();
  return import('./main');
}).catch(error => bootGuard().failed(error));
