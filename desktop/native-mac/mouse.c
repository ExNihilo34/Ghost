// Ghost: mouse events for macOS.
//
// macOS doesn't count clicks by itself: whoever sends a click has to say whether it is the
// first, second or third in a row. The input library Ghost uses for everything else can't do
// that, so double-clicks would never open anything. This small piece says it, and puts every
// event at an exact spot with the ⌘ ⇧ ⌥ ⌃ keys that are held.
//
// Built by tools/build-mac-mouse.js. Used by native.js.

#include <ApplicationServices/ApplicationServices.h>
#include <node_api.h>

enum { MOVE = 0, DOWN = 1, UP = 2 };
enum { LEFT = 0, RIGHT = 1, NONE = -1 };

static CGEventType event_type(int32_t action, int32_t button) {
  if (action == MOVE) {
    if (button == NONE) return kCGEventMouseMoved;
    return button == LEFT ? kCGEventLeftMouseDragged : button == RIGHT ? kCGEventRightMouseDragged : kCGEventOtherMouseDragged;
  }
  if (button == LEFT) return action == DOWN ? kCGEventLeftMouseDown : kCGEventLeftMouseUp;
  if (button == RIGHT) return action == DOWN ? kCGEventRightMouseDown : kCGEventRightMouseUp;
  return action == DOWN ? kCGEventOtherMouseDown : kCGEventOtherMouseUp;
}

// mouse(action, button, x, y, clicks, flags)
//   action  0 move, 1 press, 2 let go
//   button  0 left, 1 right, 2 middle; when moving: the one being held, or -1
//   clicks  1, 2, 3... in a row (0 when just moving)
//   flags   the modifier keys being held, as CGEventFlags
static napi_value mouse(napi_env env, napi_callback_info info) {
  size_t count = 6;
  napi_value args[6];
  double n[6];
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  for (size_t i = 0; i < 6; i++) {
    if (i >= count || napi_get_value_double(env, args[i], &n[i]) != napi_ok) {
      napi_throw_type_error(env, NULL, "mouse(action, button, x, y, clicks, flags) takes six numbers");
      return NULL;
    }
  }
  const int32_t action = (int32_t)n[0];
  const int32_t button = (int32_t)n[1];

  CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
  CGEventRef event = CGEventCreateMouseEvent(source, event_type(action, button), CGPointMake(n[2], n[3]), button == NONE ? kCGMouseButtonLeft : (CGMouseButton)button);
  if (event) {
    CGEventSetIntegerValueField(event, kCGMouseEventClickState, (int64_t)n[4]);
    CGEventSetFlags(event, CGEventGetFlags(event) | (CGEventFlags)n[5]);
    CGEventPost(kCGHIDEventTap, event);
    CFRelease(event);
  }
  if (source) CFRelease(source);
  if (!event) napi_throw_error(env, NULL, "macOS didn't make the mouse event");
  return NULL;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "mouse", NAPI_AUTO_LENGTH, mouse, NULL, &fn);
  napi_set_named_property(env, exports, "mouse", fn);
  return exports;
}
