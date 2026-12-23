// Which apps with a bundle id run now: Electron tells of apps that start and end
// (systemPreferences.subscribeWorkspaceNotification) but not of those that already run.
// pids(bundle id) -> process ids of the ones with a window side (a Dock icon). Walnut's programs
// without one (`Walnut --session-host`) outlive its window and hold no key, so they do not count.
// endIn(ms, code): this process and Electron's helpers of it end after so long, unless they ended by themselves: the end
// of a quit that Chromium holds up (src/quit-ends.ts).
// Built by finish-mac.sh; used by src/installed-app.ts and src/quit-ends.ts.
#import <Cocoa/Cocoa.h>
#include <node_api.h>
#include <libproc.h>
#include <pthread.h>
#include <signal.h>
#include <string.h>
#include <unistd.h>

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

static double endAfterMs;
static int32_t endCode;
static char helpers[PROC_PIDPATHINFO_MAXSIZE];

static void *EndLater(void *) {
  // On a busy Mac a thread of the usual kind may wait as long as what it is there to end.
  pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
  // A signal, such as the one for a child that ended, would cut the sleep short.
  sigset_t all;
  sigfillset(&all);
  pthread_sigmask(SIG_BLOCK, &all, nullptr);
  usleep((useconds_t)(endAfterMs * 1000));
  // Chromium's network process waits the same way in its own quit and would stay behind. Only
  // Electron's helpers of this app: a server or a tool this process started ends by its own rules.
  pid_t children[256] = {};
  int n = proc_listchildpids(getpid(), children, sizeof(children));
  for (int i = 0; i < n && i < 256; i++) {
    char file[PROC_PIDPATHINFO_MAXSIZE];
    if (children[i] > 1 && proc_pidpath(children[i], file, sizeof(file)) > 0 && strncmp(file, helpers, strlen(helpers)) == 0) kill(children[i], SIGKILL);
  }
  _exit(endCode);
}

static napi_value EndIn(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value arg[2];
  napi_get_cb_info(env, info, &argc, arg, nullptr, nullptr);
  if (argc < 2 || napi_get_value_double(env, arg[0], &endAfterMs) != napi_ok || napi_get_value_int32(env, arg[1], &endCode) != napi_ok) return nullptr;
  // As the kernel names a running file: with no link in the path.
  NSString *frameworks = [NSBundle.mainBundle.privateFrameworksPath stringByAppendingString:@"/"];
  char real[PATH_MAX];
  if (frameworks && realpath(frameworks.fileSystemRepresentation, real)) snprintf(helpers, sizeof(helpers), "%s/", real);
  else snprintf(helpers, sizeof(helpers), "//none");
  pthread_t thread;
  if (pthread_create(&thread, nullptr, EndLater, nullptr) != 0) napi_throw_error(env, nullptr, "no thread to end this process");
  else pthread_detach(thread);
  return nullptr;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "endIn", NAPI_AUTO_LENGTH, EndIn, nullptr, &fn);
  napi_set_named_property(env, exports, "endIn", fn);
  napi_create_function(env, "pids", NAPI_AUTO_LENGTH, Pids, nullptr, &fn);
  napi_set_named_property(env, exports, "pids", fn);
  return exports;
}
