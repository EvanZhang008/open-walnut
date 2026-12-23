// Which apps with a bundle id run now: Electron tells of apps that start and end
// (systemPreferences.subscribeWorkspaceNotification) but not of those that already run.
// pids(bundle id) -> process ids of the ones with a window side (a Dock icon). Walnut's programs
// without one (`Walnut --session-host`) outlive its window and hold no key, so they do not count.
// Built by finish-mac.sh; used by src/installed-app.ts.
#import <Cocoa/Cocoa.h>
#include <node_api.h>

static napi_value Pids(napi_env env, napi_callback_info info) {
  size_t argc = 1, length = 0;
  napi_value arg[1], list;
  char name[256] = "";
  napi_get_cb_info(env, info, &argc, arg, nullptr, nullptr);
  napi_create_array(env, &list);
  if (argc < 1 || napi_get_value_string_utf8(env, arg[0], name, sizeof(name), &length) != napi_ok) return list;
  uint32_t n = 0;
  for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:@(name)]) {
    if (app.terminated || app.activationPolicy != NSApplicationActivationPolicyRegular) continue;
    napi_value pid;
    napi_create_int32(env, app.processIdentifier, &pid);
    napi_set_element(env, list, n++, pid);
  }
  return list;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "pids", NAPI_AUTO_LENGTH, Pids, nullptr, &fn);
  napi_set_named_property(env, exports, "pids", fn);
  return exports;
}
