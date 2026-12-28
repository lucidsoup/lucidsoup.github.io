// Remote control on macOS: Quartz events.
//
// It builds on a Mac, but nobody has yet used it to control one. It follows Apple's documented API, but treat it as a first draft until someone
// has proven it on a real machine.
//
// macOS lets a program post input events only after the person grants it
// Accessibility access: System Settings > Privacy & Security > Accessibility,
// then add the terminal (or pluginhost itself) and switch it on. Without that,
// CGEventPost drops every event without an error, so the check is made up
// front and control reports itself unavailable instead of doing nothing.
//
// Coordinates here are Quartz global display coordinates, which are points,
// not physical pixels: that is the space CGEventPost works in. The page only
// ever sends positions as fractions of a monitor, so it never sees the
// difference.

#if defined(__APPLE__)

#include <ApplicationServices/ApplicationServices.h>
#include <math.h>
#include <string.h>

#include "control.h"

static bool  held[3];
static float acc_x = 0, acc_y = 0;

void inj_prepare(void) {}

bool inj_init(char *why, size_t cap) {
   // With the prompt option macOS shows its own window with a button that opens
   // the right settings page, instead of only saying no.
   const void     *k[] = {kAXTrustedCheckOptionPrompt}, *v[] = {kCFBooleanTrue};
   CFDictionaryRef o = CFDictionaryCreate(NULL, k, v, 1, &kCFTypeDictionaryKeyCallBacks,
                                          &kCFTypeDictionaryValueCallBacks);
   bool trusted = AXIsProcessTrustedWithOptions(o);
   if (o) CFRelease(o);
   if (!trusted) {
      snprintf(why, cap, "macOS has not given this program Accessibility access (System "
                         "Settings > Privacy & Security > Accessibility)");
      return false;
   }
   return true;
}

int inj_screens(Screen *out, int max) {
   CGDirectDisplayID ids[MAX_SCREENS];
   uint32_t          n = 0;
   if (CGGetActiveDisplayList(MAX_SCREENS, ids, &n) != kCGErrorSuccess) return 0;
   CGDirectDisplayID first = CGMainDisplayID();
   int               k = 0;
   for (uint32_t i = 0; i < n && k < max; i++) {
      CGRect r = CGDisplayBounds(ids[i]);
      out[k].x = (int)r.origin.x;
      out[k].y = (int)r.origin.y;
      out[k].w = (int)r.size.width;
      out[k].h = (int)r.size.height;
      out[k].primary = ids[i] == first;
      k++;
   }
   return k;
}

static void post(CGEventRef e) {
   if (!e) return;
   CGEventPost(kCGHIDEventTap, e);
   CFRelease(e);
}

// While a button is held, macOS wants "dragged" events, not "moved" ones, or
// a drag in progress sees the pointer stand still.
void inj_move(int x, int y) {
   CGEventType  t = kCGEventMouseMoved;
   CGMouseButton b = kCGMouseButtonLeft;
   if (held[0]) {
      t = kCGEventLeftMouseDragged;
   } else if (held[2]) {
      t = kCGEventRightMouseDragged;
      b = kCGMouseButtonRight;
   } else if (held[1]) {
      t = kCGEventOtherMouseDragged;
      b = kCGMouseButtonCenter;
   }
   post(CGEventCreateMouseEvent(NULL, t, CGPointMake(x, y), b));
}

void inj_button(int button, bool down, int x, int y) {
   static const CGEventType  types[3][2] = {{kCGEventLeftMouseUp, kCGEventLeftMouseDown},
                                            {kCGEventOtherMouseUp, kCGEventOtherMouseDown},
                                            {kCGEventRightMouseUp, kCGEventRightMouseDown}};
   static const CGMouseButton which[3] = {kCGMouseButtonLeft, kCGMouseButtonCenter,
                                          kCGMouseButtonRight};
   held[button] = down;
   post(CGEventCreateMouseEvent(NULL, types[button][down ? 1 : 0], CGPointMake(x, y),
                                which[button]));
}

// Quartz takes whole lines, positive for up and for left; the browser's deltas
// are positive for down and right. Fractions are kept until they add up.
void inj_wheel(float dx, float dy) {
   acc_x += dx;
   acc_y += dy;
   int32_t wy = (int32_t)truncf(acc_y), wx = (int32_t)truncf(acc_x);
   acc_y -= (float)wy;
   acc_x -= (float)wx;
   if (wx || wy) post(CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitLine, 2, -wy, -wx));
}

void inj_key(const KeyDef *k, bool down) {
   post(CGEventCreateKeyboardEvent(NULL, (CGKeyCode)k->mac, down));
}

// Quartz could tell local from posted events with an event tap, but a tap
// needs its own run loop and a second permission. Not done yet: on macOS the
// local user does not pre-empt remote input.
uint64_t inj_local_ms(void) { return 0; }

#endif
