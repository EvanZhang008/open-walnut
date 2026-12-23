// What Electron has no option for about a window; each call takes its handle first.
// blend(handle, red, green, blue), each 0 to 255: a title bar in the page's colour, with no text,
// over a page that keeps its place below it, as applyWindowChrome in desktop/main.swift.
// (`titleBarStyle: hidden` moves the page under the traffic lights instead, and setBackgroundColor
// colours the content only.)
// quiet(handle): a key the page leaves unhandled makes no alert sound, as desktop/QuietKeyWindow.swift.
// round(handle, radius, hairline): the corners of a window that is one sheet of glass, as the panel of
// desktop/QuickBarPanel.swift; Electron's own rounding has a radius of its own choice.
// sheet(handle): whether a file chooser or a question hangs on the window now.
// Built by finish-mac.sh; without it the window has the system's plain title bar, keys and corners.
#import <Cocoa/Cocoa.h>
#import <objc/message.h>
#import <objc/runtime.h>
#include <node_api.h>

static NSWindow *WindowOf(napi_env env, napi_value handle) {
  void *data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, handle, &data, &length) != napi_ok || length != sizeof(void *)) return nil;
  NSView *view = (__bridge NSView *)*reinterpret_cast<void **>(data);
  return view.window;
}

static napi_value Blend(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value arg[4];
  double rgb[3] = {255, 255, 255};
  napi_get_cb_info(env, info, &argc, arg, nullptr, nullptr);
  for (int i = 0; i < 3; i++) if (napi_get_value_double(env, arg[i + 1], &rgb[i]) != napi_ok) return nullptr;
  if (NSWindow *window = WindowOf(env, arg[0])) {
    window.titleVisibility = NSWindowTitleHidden;
    window.titlebarAppearsTransparent = YES;
    window.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
    window.backgroundColor = [NSColor colorWithSRGBRed:rgb[0] / 255 green:rgb[1] / 255 blue:rgb[2] / 255 alpha:1];
  }
  return nullptr;
}

static napi_value Quiet(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg[1];
  napi_get_cb_info(env, info, &argc, arg, nullptr, nullptr);
  NSWindow *window = WindowOf(env, arg[0]);
  if (!window) return nullptr;
  // `class`, not object_getClass: the class Electron made, never one KVO put in front of it.
  Class made = [window class];
  Class above = class_getSuperclass(made);
  SEL unanswered = @selector(noResponderFor:);
  IMP silent = imp_implementationWithBlock(^(id self, SEL event) {
    if (event == @selector(keyDown:)) return;
    struct objc_super next = {self, above};
    reinterpret_cast<void (*)(struct objc_super *, SEL, SEL)>(objc_msgSendSuper)(&next, unanswered, event);
  });
  // Adds nothing the second time: every later window of the class has it already.
  if (!class_addMethod(made, unanswered, silent, "v@::")) imp_removeBlock(silent);
  return nullptr;
}

static napi_value Round(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value arg[3];
  double radius = 0;
  bool hairline = false;
  napi_get_cb_info(env, info, &argc, arg, nullptr, nullptr);
  napi_get_value_double(env, arg[1], &radius);
  napi_get_value_bool(env, arg[2], &hairline);
  NSWindow *window = WindowOf(env, arg[0]);
  for (NSView *view in window.contentView.subviews) {
    view.wantsLayer = YES;
    view.layer.cornerRadius = radius;
    view.layer.masksToBounds = YES;
    if (![view isKindOfClass:[NSVisualEffectView class]]) continue;
    ((NSVisualEffectView *)view).maskImage = nil;
    view.layer.borderWidth = hairline ? 1 : 0;
    [window.effectiveAppearance performAsCurrentDrawingAppearance:^{ view.layer.borderColor = NSColor.separatorColor.CGColor; }];
  }
  [window invalidateShadow];
  return nullptr;
}

static napi_value Sheet(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg[1], open;
  napi_get_cb_info(env, info, &argc, arg, nullptr, nullptr);
  napi_get_boolean(env, WindowOf(env, arg[0]).attachedSheet != nil, &open);
  return open;
}

NAPI_MODULE_INIT() {
  const struct { const char *name; napi_callback call; } calls[] = {{"blend", Blend}, {"quiet", Quiet}, {"round", Round}, {"sheet", Sheet}};
  for (const auto &c : calls) {
    napi_value fn;
    napi_create_function(env, c.name, NAPI_AUTO_LENGTH, c.call, nullptr, &fn);
    napi_set_named_property(env, exports, c.name, fn);
  }
  return exports;
}
