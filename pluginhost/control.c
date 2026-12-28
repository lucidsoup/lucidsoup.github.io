// Remote control, the portable half: the rules. See control.h for the list.
//
// The platform files (input_win.c, input_x11.c, input_mac.c) are deliberately
// dumb. Everything that decides WHETHER an event reaches the system — armed or
// not, which monitor, rate, keys allowed or not, held state — is here, once.

#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "control.h"

// The page arms for this long and renews every second; a page that is closed,
// crashed, or lost its network stops renewing and control ends by itself.
#define ARM_MS 3000
// "Local user wins": a real input event here pauses remote input this long.
#define LOCAL_PAUSE_MS 1500
// Enough for smooth pointer movement and fast typing; not enough to flood.
#define RATE_PER_S 240.0
#define MAX_RECORDS 64
#define RECORD 12

// ------------------------------------------------------------- the key table
//
// The browser sends a key as its index in this list, so the order is part of
// the API. Add new keys at the end only; never reorder or remove one.
//
// Windows: injected by scan code, because KeyboardEvent.code names a physical
// key position and scan codes are physical positions too. A virtual key would
// be translated through the layout first and land on the wrong key on any
// layout that is not US (on AZERTY, VK 'Q' is where KeyA is).
#define E0 0xE000
const KeyDef ctl_keys[] = {
   // code            scan       vk     X11 keysym  mac
   {"KeyA", 0x1E, 'A', 0x0061, 0x00},
   {"KeyB", 0x30, 'B', 0x0062, 0x0B},
   {"KeyC", 0x2E, 'C', 0x0063, 0x08},
   {"KeyD", 0x20, 'D', 0x0064, 0x02},
   {"KeyE", 0x12, 'E', 0x0065, 0x0E},
   {"KeyF", 0x21, 'F', 0x0066, 0x03},
   {"KeyG", 0x22, 'G', 0x0067, 0x05},
   {"KeyH", 0x23, 'H', 0x0068, 0x04},
   {"KeyI", 0x17, 'I', 0x0069, 0x22},
   {"KeyJ", 0x24, 'J', 0x006A, 0x26},
   {"KeyK", 0x25, 'K', 0x006B, 0x28},
   {"KeyL", 0x26, 'L', 0x006C, 0x25},
   {"KeyM", 0x32, 'M', 0x006D, 0x2E},
   {"KeyN", 0x31, 'N', 0x006E, 0x2D},
   {"KeyO", 0x18, 'O', 0x006F, 0x1F},
   {"KeyP", 0x19, 'P', 0x0070, 0x23},
   {"KeyQ", 0x10, 'Q', 0x0071, 0x0C},
   {"KeyR", 0x13, 'R', 0x0072, 0x0F},
   {"KeyS", 0x1F, 'S', 0x0073, 0x01},
   {"KeyT", 0x14, 'T', 0x0074, 0x11},
   {"KeyU", 0x16, 'U', 0x0075, 0x20},
   {"KeyV", 0x2F, 'V', 0x0076, 0x09},
   {"KeyW", 0x11, 'W', 0x0077, 0x0D},
   {"KeyX", 0x2D, 'X', 0x0078, 0x07},
   {"KeyY", 0x15, 'Y', 0x0079, 0x10},
   {"KeyZ", 0x2C, 'Z', 0x007A, 0x06},
   {"Digit0", 0x0B, '0', 0x0030, 0x1D},
   {"Digit1", 0x02, '1', 0x0031, 0x12},
   {"Digit2", 0x03, '2', 0x0032, 0x13},
   {"Digit3", 0x04, '3', 0x0033, 0x14},
   {"Digit4", 0x05, '4', 0x0034, 0x15},
   {"Digit5", 0x06, '5', 0x0035, 0x17},
   {"Digit6", 0x07, '6', 0x0036, 0x16},
   {"Digit7", 0x08, '7', 0x0037, 0x1A},
   {"Digit8", 0x09, '8', 0x0038, 0x1C},
   {"Digit9", 0x0A, '9', 0x0039, 0x19},
   {"F1", 0x3B, 0x70, 0xFFBE, 0x7A},
   {"F2", 0x3C, 0x71, 0xFFBF, 0x78},
   {"F3", 0x3D, 0x72, 0xFFC0, 0x63},
   {"F4", 0x3E, 0x73, 0xFFC1, 0x76},
   {"F5", 0x3F, 0x74, 0xFFC2, 0x60},
   {"F6", 0x40, 0x75, 0xFFC3, 0x61},
   {"F7", 0x41, 0x76, 0xFFC4, 0x62},
   {"F8", 0x42, 0x77, 0xFFC5, 0x64},
   {"F9", 0x43, 0x78, 0xFFC6, 0x65},
   {"F10", 0x44, 0x79, 0xFFC7, 0x6D},
   {"F11", 0x57, 0x7A, 0xFFC8, 0x67},
   {"F12", 0x58, 0x7B, 0xFFC9, 0x6F},
   {"Escape", 0x01, 0x1B, 0xFF1B, 0x35},
   {"Tab", 0x0F, 0x09, 0xFF09, 0x30},
   {"CapsLock", 0x3A, 0x14, 0xFFE5, 0x39},
   {"ShiftLeft", 0x2A, 0xA0, 0xFFE1, 0x38},
   {"ShiftRight", 0x36, 0xA1, 0xFFE2, 0x3C},
   {"ControlLeft", 0x1D, 0xA2, 0xFFE3, 0x3B},
   {"ControlRight", E0 | 0x1D, 0xA3, 0xFFE4, 0x3E},
   {"AltLeft", 0x38, 0xA4, 0xFFE9, 0x3A},
   {"AltRight", E0 | 0x38, 0xA5, 0xFFEA, 0x3D},
   {"MetaLeft", E0 | 0x5B, 0x5B, 0xFFEB, 0x37},
   {"MetaRight", E0 | 0x5C, 0x5C, 0xFFEC, 0x36},
   {"Space", 0x39, 0x20, 0x0020, 0x31},
   {"Enter", 0x1C, 0x0D, 0xFF0D, 0x24},
   {"Backspace", 0x0E, 0x08, 0xFF08, 0x33},
   {"Delete", E0 | 0x53, 0x2E, 0xFFFF, 0x75},
   {"Insert", E0 | 0x52, 0x2D, 0xFF63, 0x72},
   {"Home", E0 | 0x47, 0x24, 0xFF50, 0x73},
   {"End", E0 | 0x4F, 0x23, 0xFF57, 0x77},
   {"PageUp", E0 | 0x49, 0x21, 0xFF55, 0x74},
   {"PageDown", E0 | 0x51, 0x22, 0xFF56, 0x79},
   {"ArrowLeft", E0 | 0x4B, 0x25, 0xFF51, 0x7B},
   {"ArrowUp", E0 | 0x48, 0x26, 0xFF52, 0x7E},
   {"ArrowRight", E0 | 0x4D, 0x27, 0xFF53, 0x7C},
   {"ArrowDown", E0 | 0x50, 0x28, 0xFF54, 0x7D},
   {"Minus", 0x0C, 0xBD, 0x002D, 0x1B},
   {"Equal", 0x0D, 0xBB, 0x003D, 0x18},
   {"BracketLeft", 0x1A, 0xDB, 0x005B, 0x21},
   {"BracketRight", 0x1B, 0xDD, 0x005D, 0x1E},
   {"Backslash", 0x2B, 0xDC, 0x005C, 0x2A},
   {"Semicolon", 0x27, 0xBA, 0x003B, 0x29},
   {"Quote", 0x28, 0xDE, 0x0027, 0x27},
   {"Backquote", 0x29, 0xC0, 0x0060, 0x32},
   {"Comma", 0x33, 0xBC, 0x002C, 0x2B},
   {"Period", 0x34, 0xBE, 0x002E, 0x2F},
   {"Slash", 0x35, 0xBF, 0x002F, 0x2C},
   {"Numpad0", 0x52, 0x60, 0xFFB0, 0x52},
   {"Numpad1", 0x4F, 0x61, 0xFFB1, 0x53},
   {"Numpad2", 0x50, 0x62, 0xFFB2, 0x54},
   {"Numpad3", 0x51, 0x63, 0xFFB3, 0x55},
   {"Numpad4", 0x4B, 0x64, 0xFFB4, 0x56},
   {"Numpad5", 0x4C, 0x65, 0xFFB5, 0x57},
   {"Numpad6", 0x4D, 0x66, 0xFFB6, 0x58},
   {"Numpad7", 0x47, 0x67, 0xFFB7, 0x59},
   {"Numpad8", 0x48, 0x68, 0xFFB8, 0x5B},
   {"Numpad9", 0x49, 0x69, 0xFFB9, 0x5C},
   {"NumpadAdd", 0x4E, 0x6B, 0xFFAB, 0x45},
   {"NumpadSubtract", 0x4A, 0x6D, 0xFFAD, 0x4E},
   {"NumpadMultiply", 0x37, 0x6A, 0xFFAA, 0x43},
   {"NumpadDivide", E0 | 0x35, 0x6F, 0xFFAF, 0x4B},
   {"NumpadDecimal", 0x53, 0x6E, 0xFFAE, 0x41},
   {"NumpadEnter", E0 | 0x1C, 0x0D, 0xFF8D, 0x4C},
   {"ContextMenu", E0 | 0x5D, 0x5D, 0xFF67, 0x6E},
};
const int ctl_nkeys = (int)(sizeof ctl_keys / sizeof *ctl_keys);
#define NKEYS_MAX 128

// ------------------------------------------------------------------- state

static Mutex    mu;
static bool     allowed = false, ready = false;
static char     why[256] = "";
static bool     asking = false;
static bool     armed = false, arm_keys = false;
static Screen   arm_scr;
static uint64_t beat = 0;
static bool     btn_down[3];
static bool     key_down[NKEYS_MAX];
static int      last_x = 0, last_y = 0;
static double   tokens = RATE_PER_S;
static uint64_t tokens_at = 0;

static bool paused_now(void) {
   uint64_t local = inj_local_ms();
   return local && now_ms() - local < LOCAL_PAUSE_MS;
}

static bool holding_anything(void) {
   for (int b = 0; b < 3; b++)
      if (btn_down[b]) return true;
   for (int k = 0; k < ctl_nkeys; k++)
      if (key_down[k]) return true;
   return false;
}

static void release_keys_locked(void) {
   for (int k = 0; k < ctl_nkeys; k++)
      if (key_down[k]) {
         inj_key(&ctl_keys[k], false);
         key_down[k] = false;
      }
}

// Everything remote input pressed and has not let go of, let go of now. This is
// what keeps a dropped connection from leaving Shift held down for the owner.
static void release_locked(void) {
   for (int b = 0; b < 3; b++)
      if (btn_down[b]) {
         inj_button(b, false, last_x, last_y);
         btn_down[b] = false;
      }
   release_keys_locked();
}

static void disarm_locked(void) {
   release_locked();
   armed = false;
}

// The heartbeat is checked here rather than only when a request arrives,
// because the case that matters is the one where no request arrives at all.
static void watchdog(void *arg) {
   (void)arg;
   for (;;) {
      sleep_ms(100);
      mutex_lock(&mu);
      if (!ready) {
         mutex_unlock(&mu);
         return;
      }
      if (armed && now_ms() - beat > ARM_MS) {
         disarm_locked();
         if (verbose) say("control: no heartbeat for %d ms; disarmed", ARM_MS);
      } else if (armed && holding_anything() && paused_now()) {
         // The owner grabbed the mouse or typed: their input wins, and a
         // remote drag or held key must not fight them for it.
         release_locked();
      }
      mutex_unlock(&mu);
   }
}

static void turn_on(void) {
   allowed = true;
   why[0] = 0;
   if (ctl_nkeys > NKEYS_MAX) {
      snprintf(why, sizeof why, "the key table is larger than NKEYS_MAX");
      return;
   }
   ready = inj_init(why, sizeof why);
   if (ready && !thread_start(watchdog, NULL)) {
      ready = false;
      snprintf(why, sizeof why, "could not start the heartbeat thread");
   }
   if (!ready && !why[0]) snprintf(why, sizeof why, "this platform has no input backend");
}

void control_setup(bool allow) {
   mutex_init(&mu);
   inj_prepare();
   if (allow) turn_on();
}

int control_ask_owner(void) {
   mutex_lock(&mu);
   if (ready || asking) {
      int r = ready ? 200 : 409;
      mutex_unlock(&mu);
      return r;
   }
   asking = true;
   mutex_unlock(&mu);
   // The words are fixed here. Nothing the page or a guest sends is shown.
   int yes = ask_owner("SoupJam helper",
                       "Allow screen control?\n\n"
                       "While you share your screen, a person you say yes to in SoupJam can use "
                       "your mouse and keyboard. SoupJam asks you each time, for each person.\n\n"
                       "This stays allowed until you close the SoupJam helper.");
   int r = 403;
   if (yes < 0) {
      snprintf(why, sizeof why, "this system cannot show the question; start the helper with --allow-control");
      r = 503;
   } else if (yes) {
      turn_on();
      r = ready ? 200 : 503;
      if (ready) say("pluginhost: you allowed screen control. Close this window to stop it.");
   }
   mutex_lock(&mu);
   asking = false;
   mutex_unlock(&mu);
   return r;
}

bool        control_allowed(void) { return allowed; }
bool        control_ready(void) { return ready; }
const char *control_why(void) { return why; }

// Primary first, then left to right, then top to bottom, so an index means the
// same monitor from one call to the next.
static int screens_sorted(Screen *s, int max) {
   int n = inj_screens(s, max);
   for (int i = 1; i < n; i++) {
      Screen t = s[i];
      int    j = i - 1;
      while (j >= 0 && (t.primary > s[j].primary ||
                        (t.primary == s[j].primary &&
                         (t.x < s[j].x || (t.x == s[j].x && t.y < s[j].y))))) {
         s[j + 1] = s[j];
         j--;
      }
      s[j + 1] = t;
   }
   return n;
}

void control_screens_json(Buf *b) {
   Screen s[MAX_SCREENS];
   mutex_lock(&mu);
   int n = screens_sorted(s, MAX_SCREENS);
   mutex_unlock(&mu);
   buf_str(b, "{\"ok\":true,\"screens\":[");
   for (int i = 0; i < n; i++)
      buf_fmt(b, "%s{\"index\":%d,\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d,\"primary\":%s}",
              i ? "," : "", i, s[i].x, s[i].y, s[i].w, s[i].h, s[i].primary ? "true" : "false");
   buf_str(b, "]}");
}

void control_keys_json(Buf *b) {
   buf_str(b, "{\"ok\":true,\"keys\":[");
   for (int i = 0; i < ctl_nkeys; i++) {
      if (i) buf_str(b, ",");
      buf_json(b, ctl_keys[i].code);
   }
   buf_str(b, "]}");
}

int control_arm(int screen, bool keys, bool *is_armed, bool *paused) {
   Screen s[MAX_SCREENS];
   mutex_lock(&mu);
   int n = screens_sorted(s, MAX_SCREENS);
   if (screen < 0 || screen >= n) {
      mutex_unlock(&mu);
      return -1;
   }
   // Keyboard taken away mid-session: let go of any key it was holding.
   if (armed && arm_keys && !keys) release_keys_locked();
   if (!armed) {
      // A fresh session starts with a full allowance, not one spent long ago.
      tokens = RATE_PER_S;
      tokens_at = now_ms();
   }
   armed = true;
   arm_keys = keys;
   arm_scr = s[screen];
   beat = now_ms();
   *is_armed = true;
   *paused = paused_now();
   mutex_unlock(&mu);
   return 0;
}

void control_disarm(bool *paused) {
   mutex_lock(&mu);
   disarm_locked();
   *paused = paused_now();
   mutex_unlock(&mu);
}

void control_shutdown(void) {
   if (!ready) return;
   mutex_lock(&mu);
   disarm_locked();
   ready = false;  // the watchdog sees this and stops; nothing injects again
   mutex_unlock(&mu);
}

// ---------------------------------------------------------------- the input

enum { R_MOVE = 1, R_DOWN = 2, R_UP = 3, R_WHEEL = 4, R_KEYDOWN = 5, R_KEYUP = 6 };

typedef struct {
   uint8_t  kind, button;
   uint16_t key;
   float    a, b;
} Record;

static float rdf32(const unsigned char *p) {
   float f;
   memcpy(&f, p, 4);
   return f;
}
static float clampf(float v, float lo, float hi) { return v < lo ? lo : v > hi ? hi : v; }

// A position inside the armed monitor. floor(a * w) puts 0.5 on the exact
// centre pixel of an even-sized screen, and 1.0 is held to the last pixel.
static int place(float t, int origin, int size) {
   int px = (int)floorf(t * (float)size);
   if (px > size - 1) px = size - 1;
   if (px < 0) px = 0;
   return origin + px;
}

// Takes one token, refilling at RATE_PER_S. A release never needs one: refusing
// to let go of a key would be the one thing worse than flooding.
static bool take_token(void) {
   uint64_t t = now_ms();
   tokens += (double)(t - tokens_at) * (RATE_PER_S / 1000.0);
   if (tokens > RATE_PER_S) tokens = RATE_PER_S;
   tokens_at = t;
   if (tokens < 1.0) return false;
   tokens -= 1.0;
   return true;
}

int control_input(const unsigned char *body, size_t len, int *applied, bool *paused) {
   *applied = 0;
   *paused = false;
   if (len % RECORD || len / RECORD > MAX_RECORDS) return 400;
   int    n = (int)(len / RECORD);
   Record r[MAX_RECORDS];
   // Check everything first, so a bad record halfway leaves nothing half done.
   for (int i = 0; i < n; i++) {
      const unsigned char *p = body + (size_t)i * RECORD;
      r[i].kind = p[0];
      r[i].button = p[1];
      r[i].key = (uint16_t)(p[2] | (p[3] << 8));
      r[i].a = rdf32(p + 4);
      r[i].b = rdf32(p + 8);
      if (r[i].kind < R_MOVE || r[i].kind > R_KEYUP) return 400;
      if (!isfinite(r[i].a) || !isfinite(r[i].b)) return 400;
      if ((r[i].kind == R_DOWN || r[i].kind == R_UP) && r[i].button > 2) return 400;
      if ((r[i].kind == R_KEYDOWN || r[i].kind == R_KEYUP) && r[i].key >= ctl_nkeys) return 400;
      if (r[i].kind == R_WHEEL) {
         r[i].a = clampf(r[i].a, -20.f, 20.f);
         r[i].b = clampf(r[i].b, -20.f, 20.f);
      } else {
         r[i].a = clampf(r[i].a, 0.f, 1.f);
         r[i].b = clampf(r[i].b, 0.f, 1.f);
      }
   }

   mutex_lock(&mu);
   if (!ready || !armed) {
      mutex_unlock(&mu);
      return 409;
   }
   *paused = paused_now();
   if (*paused) {
      // Local user wins: drop the batch, and let go of anything held.
      release_locked();
      mutex_unlock(&mu);
      return 200;
   }
   int done = 0;
   for (int i = 0; i < n; i++) {
      const Record *e = &r[i];
      bool          release = (e->kind == R_UP || e->kind == R_KEYUP);
      if (e->kind == R_KEYDOWN || e->kind == R_KEYUP) {
         if (!arm_keys) continue;  // mouse-only grant: keys are ignored
         if (release && !key_down[e->key]) continue;
      }
      if (e->kind == R_UP && !btn_down[e->button]) continue;
      if (!release && !take_token()) continue;

      switch (e->kind) {
      case R_MOVE:
      case R_DOWN:
      case R_UP: {
         int x = place(e->a, arm_scr.x, arm_scr.w), y = place(e->b, arm_scr.y, arm_scr.h);
         inj_move(x, y);
         last_x = x;
         last_y = y;
         if (e->kind != R_MOVE) {
            inj_button(e->button, e->kind == R_DOWN, x, y);
            btn_down[e->button] = e->kind == R_DOWN;
         }
         break;
      }
      case R_WHEEL: inj_wheel(e->a, e->b); break;
      case R_KEYDOWN:
         inj_key(&ctl_keys[e->key], true);
         key_down[e->key] = true;
         break;
      case R_KEYUP:
         inj_key(&ctl_keys[e->key], false);
         key_down[e->key] = false;
         break;
      }
      done++;
   }
   mutex_unlock(&mu);
   *applied = done;
   return 200;
}
