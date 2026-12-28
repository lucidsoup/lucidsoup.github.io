// Remote control: a collaborator moves this computer's mouse and types on it,
// during a screen share, with the owner's permission.
//
// It is the most dangerous thing this program can do, so every rule that keeps
// it safe lives in one portable file, control.c, and the platform files only
// know how to press a button:
//
//   - It is off unless the program was started with --allow-control.
//   - It acts only while the page keeps it armed. The page sends a heartbeat
//     every second; three seconds without one and it disarms itself.
//   - Disarming, for any reason, lets go of every button and key that remote
//     input pressed, so nothing is ever left held down.
//   - It is rate limited, and it acts on one chosen monitor only.
//   - Where the platform can tell (Windows), the local user wins: a real
//     mouse movement or key press here pauses remote input.

#ifndef PLUGINHOST_CONTROL_H
#define PLUGINHOST_CONTROL_H

#include "host.h"

// ------------------------------------------------------------ the key table

// One physical key. The browser names it by KeyboardEvent.code, which is about
// position, not about what the key types under the current layout.
typedef struct {
   const char *code;    // "KeyA", "ShiftLeft", …
   uint16_t    win_sc;  // set-1 scan code; 0xE000 marks the extended (E0) keys
   uint16_t    win_vk;  // Windows virtual key, used only if win_sc is 0
   uint32_t    x11;     // X11 keysym
   uint16_t    mac;     // macOS virtual key code (kVK_*)
} KeyDef;

extern const KeyDef ctl_keys[];
extern const int    ctl_nkeys;

// ---------------------------------------------- what a platform file supplies

typedef struct {
   int  x, y, w, h;  // virtual-desktop coordinates; physical pixels except on macOS
   bool primary;
} Screen;

#define MAX_SCREENS 16

// All of these are called with the control lock held, so a platform file needs
// no locking of its own (Xlib in particular is not safe to share unlocked).
void     inj_prepare(void);                // at the start of every run, control or not
bool     inj_init(char *why, size_t cap);  // false: not available; why says so
int      inj_screens(Screen *out, int max);
void     inj_move(int x, int y);
void     inj_button(int button, bool down, int x, int y);  // 0 left, 1 middle, 2 right
void     inj_wheel(float dx, float dy);                     // lines; + is right, down
void     inj_key(const KeyDef *k, bool down);
// When the person at this computer last moved the mouse or pressed a key, from
// now_ms(). 0 when the platform cannot tell. This one is called WITHOUT the lock.
uint64_t inj_local_ms(void);

// ------------------------------------------------------- what host.c calls

void control_setup(bool allowed);  // once, before the server starts
bool control_allowed(void);        // started with --allow-control
bool control_ready(void);          // allowed, and the platform part works
const char *control_why(void);     // why it is not ready
// Ask the person at this computer, in a window of the system's own, whether
// SoupJam may use the mouse and keyboard from now until the helper stops.
// 200: on. 403: they said no. 409: already asking. 503: cannot; see control_why.
int control_ask_owner(void);
void control_screens_json(Buf *b);
void control_keys_json(Buf *b);
// 0 on success, -1 for a screen index that does not exist.
int  control_arm(int screen, bool keys, bool *armed, bool *paused);
void control_disarm(bool *paused);
// Returns an HTTP status: 200, 400 (malformed body) or 409 (not armed).
int  control_input(const unsigned char *body, size_t len, int *applied, bool *paused);
// Let go of everything and stop. Safe to call from the quit handler.
void control_shutdown(void);

#endif
