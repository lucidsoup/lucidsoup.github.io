// Remote control on Linux: X11 and the XTest extension.
//
// Every X library is opened with dlopen at run time, never linked. A machine
// without X (a server, a container) still builds and runs pluginhost; it just
// reports control:false. The handful of Xlib types used here are restated by
// value, so no X headers are needed to build either.
//
// Wayland is not supported and is not tried. A Wayland compositor gives no
// ordinary program a way to move the pointer or type into other programs; that
// is a design decision of Wayland, not a missing feature here. Under XWayland
// this can reach X11 programs only. uinput would work everywhere but needs root
// or a udev rule, and a helper that can type into every program on the machine
// is not something to install by accident.

#if !defined(_WIN32) && !defined(__APPLE__)

#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "control.h"

typedef struct _XDisplay Display;
typedef unsigned long    XWindow;
typedef unsigned long    KeySym;
typedef unsigned char    KeyCode;
typedef int              XBool;
typedef struct {
   int   screen_number;
   short x_org, y_org, width, height;
} XineramaScreenInfo;

static struct {
   Display *(*OpenDisplay)(const char *);
   int (*DefaultScreen)(Display *);
   int (*DisplayWidth)(Display *, int);
   int (*DisplayHeight)(Display *, int);
   int (*Sync)(Display *, XBool);
   int (*Free)(void *);
   KeyCode (*KeysymToKeycode)(Display *, KeySym);
   XBool (*TestQueryExtension)(Display *, int *, int *, int *, int *);
   int (*TestFakeMotionEvent)(Display *, int, int, int, unsigned long);
   int (*TestFakeButtonEvent)(Display *, unsigned int, XBool, unsigned long);
   int (*TestFakeKeyEvent)(Display *, unsigned int, XBool, unsigned long);
   XBool (*XineramaIsActive)(Display *);
   XineramaScreenInfo *(*XineramaQueryScreens)(Display *, int *);
} X;

static Display *dpy = NULL;
static float    wheel_acc_x = 0, wheel_acc_y = 0;

static bool need(void *lib, const char *name, void *slot, char *why, size_t cap) {
   void *f = lib_sym(lib, name);
   if (!f) {
      snprintf(why, cap, "%s is missing from the X libraries", name);
      return false;
   }
   memcpy(slot, &f, sizeof f);
   return true;
}

void inj_prepare(void) {}

bool inj_init(char *why, size_t cap) {
   void *x11 = lib_open("libX11.so.6");
   void *xtst = lib_open("libXtst.so.6");
   void *xin = lib_open("libXinerama.so.1");
   if (!x11 || !xtst || !xin) {
      snprintf(why, cap, "remote control needs libX11.so.6, libXtst.so.6 and libXinerama.so.1 "
                         "(on Ubuntu: apt install libxtst6 libxinerama1)");
      return false;
   }
   if (!need(x11, "XOpenDisplay", &X.OpenDisplay, why, cap) ||
       !need(x11, "XDefaultScreen", &X.DefaultScreen, why, cap) ||
       !need(x11, "XDisplayWidth", &X.DisplayWidth, why, cap) ||
       !need(x11, "XDisplayHeight", &X.DisplayHeight, why, cap) ||
       !need(x11, "XSync", &X.Sync, why, cap) || !need(x11, "XFree", &X.Free, why, cap) ||
       !need(x11, "XKeysymToKeycode", &X.KeysymToKeycode, why, cap) ||
       !need(xtst, "XTestQueryExtension", &X.TestQueryExtension, why, cap) ||
       !need(xtst, "XTestFakeMotionEvent", &X.TestFakeMotionEvent, why, cap) ||
       !need(xtst, "XTestFakeButtonEvent", &X.TestFakeButtonEvent, why, cap) ||
       !need(xtst, "XTestFakeKeyEvent", &X.TestFakeKeyEvent, why, cap) ||
       !need(xin, "XineramaIsActive", &X.XineramaIsActive, why, cap) ||
       !need(xin, "XineramaQueryScreens", &X.XineramaQueryScreens, why, cap))
      return false;

   dpy = X.OpenDisplay(NULL);
   if (!dpy) {
      snprintf(why, cap, "no X display (is DISPLAY set? remote control needs an X11 session)");
      return false;
   }
   int ev, er, maj, min;
   if (!X.TestQueryExtension(dpy, &ev, &er, &maj, &min)) {
      snprintf(why, cap, "the X server has no XTest extension");
      return false;
   }
   char *wl = env_get("WAYLAND_DISPLAY");
   if (wl) {
      say("pluginhost: WARNING: this is a Wayland session. Remote control reaches X11 "
          "(XWayland) windows only.");
      free(wl);
   }
   return true;
}

int inj_screens(Screen *out, int max) {
   int n = 0;
   if (X.XineramaIsActive(dpy)) {
      int                 count = 0;
      XineramaScreenInfo *s = X.XineramaQueryScreens(dpy, &count);
      for (int i = 0; s && i < count && n < max; i++) {
         out[n].x = s[i].x_org;
         out[n].y = s[i].y_org;
         out[n].w = s[i].width;
         out[n].h = s[i].height;
         // Xinerama has no notion of a primary monitor; its first one stands in.
         out[n].primary = (i == 0);
         n++;
      }
      if (s) X.Free(s);
   }
   if (n == 0 && max > 0) {
      int scr = X.DefaultScreen(dpy);
      out[0].x = 0;
      out[0].y = 0;
      out[0].w = X.DisplayWidth(dpy, scr);
      out[0].h = X.DisplayHeight(dpy, scr);
      out[0].primary = true;
      n = 1;
   }
   return n;
}

// XSync rather than XFlush alone: it flushes too, and it waits for the server
// to have taken the event, so the reply to the page is not ahead of the event.
void inj_move(int x, int y) {
   X.TestFakeMotionEvent(dpy, -1, x, y, 0);
   X.Sync(dpy, 0);
}

void inj_button(int button, bool down, int x, int y) {
   (void)x;
   (void)y;
   static const unsigned map[3] = {1, 2, 3};  // left, middle, right
   X.TestFakeButtonEvent(dpy, map[button], down, 0);
   X.Sync(dpy, 0);
}

// X has no wheel, only buttons 4 to 7, one click each. Fractions of a line are
// kept until they add up to a whole one, so slow trackpad scrolling still moves.
static void clicks(float *acc, float v, unsigned neg, unsigned pos) {
   *acc += v;
   int whole = (int)truncf(*acc);
   *acc -= (float)whole;
   unsigned b = whole < 0 ? neg : pos;
   for (int i = 0; i < abs(whole); i++) {
      X.TestFakeButtonEvent(dpy, b, 1, 0);
      X.TestFakeButtonEvent(dpy, b, 0, 0);
   }
}
void inj_wheel(float dx, float dy) {
   clicks(&wheel_acc_y, dy, 4, 5);  // up, down
   clicks(&wheel_acc_x, dx, 6, 7);  // left, right
   X.Sync(dpy, 0);
}

void inj_key(const KeyDef *k, bool down) {
   KeyCode kc = X.KeysymToKeycode(dpy, (KeySym)k->x11);
   // Many layouts put AltGr (ISO_Level3_Shift) where Alt_R would be.
   if (!kc && k->x11 == 0xFFEA) kc = X.KeysymToKeycode(dpy, 0xFE03);
   if (!kc) return;  // this layout has no such key
   X.TestFakeKeyEvent(dpy, kc, down, 0);
   X.Sync(dpy, 0);
}

// X gives an ordinary client no cheap way to tell a person's input from
// XTest's, so on Linux the local user does not pre-empt remote input. They can
// still end it at once: the page disarms on its own Stop, and closing the page
// or the helper ends the heartbeat.
uint64_t inj_local_ms(void) { return 0; }

#endif
