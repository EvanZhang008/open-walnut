// The one thing about the window Electron has no option for: a title bar in the page's colour, with
// no text, over a page that keeps its place below it, as applyWindowChrome in desktop/main.swift.
// (`titleBarStyle: hidden` moves the page under the traffic lights instead, and setBackgroundColor
// colours the content only.) blend(window handle, red, green, blue), each 0 to 255.
// Built by finish-mac.sh; without it the window has the system's plain title bar.
#import <Cocoa/Cocoa.h>
#include <node_api.h>

static napi_value Blend(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value arg[4];
  double rgb[3] = {255, 255, 255};
  void *data = nullptr;
  size_t length = 0;
  napi_get_cb_info(env, info, &argc, arg, nullptr, nullptr);
  for (int i = 0; i < 3; i++) if (napi_get_value_double(env, arg[i + 1], &rgb[i]) != napi_ok) return nullptr;
  if (napi_get_buffer_info(env, arg[0], &data, &length) == napi_ok && length == sizeof(void *)) {
    NSView *view = (__bridge NSView *)*reinterpret_cast<void **>(data);
    NSWindow *window = view.window;
    window.titleVisibility = NSWindowTitleHidden;
    window.titlebarAppearsTransparent = YES;
    window.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
    window.backgroundColor = [NSColor colorWithSRGBRed:rgb[0] / 255 green:rgb[1] / 255 blue:rgb[2] / 255 alpha:1];
  }
  return nullptr;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "blend", NAPI_AUTO_LENGTH, Blend, nullptr, &fn);
  napi_set_named_property(env, exports, "blend", fn);
  return exports;
}
