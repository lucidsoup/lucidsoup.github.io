// Remote control on Windows: SendInput, plus low-level hooks so the person at
// this computer always wins.
//
// Two limits that come from Windows and cannot be coded around:
//
//   - User Interface Privilege Isolation. A normal program cannot send input to
//     a window that runs elevated (as administrator), and nothing can drive the
//     UAC prompt or the secure desktop (Ctrl+Alt+Del, the lock screen). Input
//     aimed at those is silently dropped by Windows. That is the right
//     behaviour, and running this helper as administrator to get round it would
//     hand a remote person an administrator's keyboard. Do not.
//   - Per-monitor DPI. The process declares itself per-monitor DPI aware (v2),
//     so every coordinate here is in physical pixels. Without that, Windows
//     would scale the numbers and a click would land beside its target on any
//     monitor that is not at 100%.

#if defined(_WIN32)

#include <winsock2.h>
#include <windows.h>
#include <math.h>
#include <string.h>

#include "control.h"

#ifndef DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
#define DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 ((HANDLE)-4)
#endif
#ifndef MOUSEEVENTF_HWHEEL
#define MOUSEEVENTF_HWHEEL 0x01000
#endif
#ifndef MAPVK_VK_TO_VSC_EX
#define MAPVK_VK_TO_VSC_EX 4
#endif
#ifndef MAPVK_VSC_TO_VK_EX
#define MAPVK_VSC_TO_VK_EX 3
#endif
#ifndef LLMHF_LOWER_IL_INJECTED
#define LLMHF_LOWER_IL_INJECTED 0x02
#endif
#ifndef LLKHF_LOWER_IL_INJECTED
#define LLKHF_LOWER_IL_INJECTED 0x02
#endif

static volatile LONG64 local_ms = 0;  // written by the hook thread, read anywhere

static void dpi_aware(void) {
   // Looked up by name: it exists from Windows 10 1703 on, and an older system
   // should get the older call rather than a program that will not start.
   HMODULE u = GetModuleHandleW(L"user32.dll");
   typedef BOOL(WINAPI * SetCtx)(HANDLE);
   typedef BOOL(WINAPI * SetOld)(void);
   SetCtx set = NULL;
   SetOld old = NULL;
   if (u) {
      FARPROC f = GetProcAddress(u, "SetProcessDpiAwarenessContext");
      memcpy(&set, &f, sizeof set);
      f = GetProcAddress(u, "SetProcessDPIAware");
      memcpy(&old, &f, sizeof old);
   }
   if (set && set(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) return;
   if (old) old();
}

// ------------------------------------------------------- local user wins

static LRESULT CALLBACK mouse_hook(int code, WPARAM w, LPARAM l) {
   if (code == HC_ACTION) {
      const MSLLHOOKSTRUCT *m = (const MSLLHOOKSTRUCT *)l;
      // Our own SendInput comes back through here marked as injected; only a
      // real hand on a real mouse counts.
      if (!(m->flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED)))
         InterlockedExchange64(&local_ms, (LONG64)now_ms());
   }
   return CallNextHookEx(NULL, code, w, l);
}
static LRESULT CALLBACK key_hook(int code, WPARAM w, LPARAM l) {
   if (code == HC_ACTION) {
      const KBDLLHOOKSTRUCT *k = (const KBDLLHOOKSTRUCT *)l;
      if (!(k->flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED)))
         InterlockedExchange64(&local_ms, (LONG64)now_ms());
   }
   return CallNextHookEx(NULL, code, w, l);
}

// Low-level hooks are called on the thread that installed them, and only while
// that thread pumps messages, so they get a thread that does nothing else.
// The callbacks only store a time: Windows drops a hook that is slow to answer.
static void hook_thread(void *arg) {
   HANDLE ready = (HANDLE)arg;
   HINSTANCE self = GetModuleHandleW(NULL);
   HHOOK m = SetWindowsHookExW(WH_MOUSE_LL, mouse_hook, self, 0);
   HHOOK k = SetWindowsHookExW(WH_KEYBOARD_LL, key_hook, self, 0);
   if (!m || !k) say("pluginhost: could not watch local input; the local user will not pre-empt");
   SetEvent(ready);
   MSG msg;
   while (GetMessageW(&msg, NULL, 0, 0) > 0) {
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
   }
}

uint64_t inj_local_ms(void) { return (uint64_t)InterlockedCompareExchange64(&local_ms, 0, 0); }

// Before any plugin is loaded: once a program has asked Windows about sizes,
// it is too late to become DPI aware.
void inj_prepare(void) { dpi_aware(); }

bool inj_init(char *why, size_t cap) {
   HANDLE ready = CreateEventW(NULL, TRUE, FALSE, NULL);
   if (!ready || !thread_start(hook_thread, ready)) {
      snprintf(why, cap, "could not start the input watch thread");
      return false;
   }
   WaitForSingleObject(ready, 5000);
   CloseHandle(ready);
   return true;
}

// -------------------------------------------------------------- monitors

typedef struct {
   Screen *out;
   int     n, max;
} Enum;

static BOOL CALLBACK one_monitor(HMONITOR h, HDC dc, LPRECT r, LPARAM p) {
   (void)dc;
   (void)r;
   Enum         *e = (Enum *)p;
   MONITORINFOEXW mi;
   memset(&mi, 0, sizeof mi);
   mi.cbSize = sizeof mi;
   if (e->n < e->max && GetMonitorInfoW(h, (MONITORINFO *)&mi)) {
      Screen *s = &e->out[e->n++];
      s->x = mi.rcMonitor.left;
      s->y = mi.rcMonitor.top;
      s->w = mi.rcMonitor.right - mi.rcMonitor.left;
      s->h = mi.rcMonitor.bottom - mi.rcMonitor.top;
      s->primary = (mi.dwFlags & MONITORINFOF_PRIMARY) != 0;
   }
   return TRUE;
}

int inj_screens(Screen *out, int max) {
   Enum e = {out, 0, max};
   EnumDisplayMonitors(NULL, NULL, one_monitor, (LPARAM)&e);
   return e.n;
}

// ----------------------------------------------------------------- input

static void send_one(INPUT *in) { SendInput(1, in, sizeof *in); }

// MOUSEEVENTF_ABSOLUTE with VIRTUALDESK maps 0..65535 across the whole virtual
// desktop. Aiming at the centre of the pixel, not its edge, makes the result
// land on the intended pixel whatever the rounding inside Windows.
static LONG norm(int p, int origin, int size) {
   if (size < 1) size = 1;
   long long v = ((long long)(p - origin) * 2 + 1) * 65536 / ((long long)size * 2);
   return (LONG)(v < 0 ? 0 : v > 65535 ? 65535 : v);
}

void inj_move(int x, int y) {
   INPUT in;
   memset(&in, 0, sizeof in);
   in.type = INPUT_MOUSE;
   in.mi.dx = norm(x, GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN));
   in.mi.dy = norm(y, GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN));
   in.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
   send_one(&in);
}

void inj_button(int button, bool down, int x, int y) {
   (void)x;
   (void)y;
   // The browser reports the primary button as 0. On a computer set up for the
   // left hand, the primary button is the physical right one, and SendInput
   // speaks of physical buttons, so swap them back.
   if (GetSystemMetrics(SM_SWAPBUTTON) && button != 1) button = 2 - button;
   static const DWORD flag[3][2] = {{MOUSEEVENTF_LEFTUP, MOUSEEVENTF_LEFTDOWN},
                                    {MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MIDDLEDOWN},
                                    {MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_RIGHTDOWN}};
   INPUT in;
   memset(&in, 0, sizeof in);
   in.type = INPUT_MOUSE;
   in.mi.dwFlags = flag[button][down ? 1 : 0];
   send_one(&in);
}

// The browser's deltas are positive for down and right. Windows' vertical wheel
// is positive for up (away from the user), its horizontal one for right. One
// line is WHEEL_DELTA (120); fractions are allowed and smooth-scroll properly.
void inj_wheel(float dx, float dy) {
   INPUT in;
   if (dy != 0.f) {
      memset(&in, 0, sizeof in);
      in.type = INPUT_MOUSE;
      in.mi.dwFlags = MOUSEEVENTF_WHEEL;
      in.mi.mouseData = (DWORD)(LONG)lroundf(-dy * WHEEL_DELTA);
      send_one(&in);
   }
   if (dx != 0.f) {
      memset(&in, 0, sizeof in);
      in.type = INPUT_MOUSE;
      in.mi.dwFlags = MOUSEEVENTF_HWHEEL;
      in.mi.mouseData = (DWORD)(LONG)lroundf(dx * WHEEL_DELTA);
      send_one(&in);
   }
}

void inj_key(const KeyDef *k, bool down) {
   INPUT in;
   memset(&in, 0, sizeof in);
   in.type = INPUT_KEYBOARD;
   UINT sc = k->win_sc & 0xFF;
   bool ext = (k->win_sc & 0xE000) != 0;
   if (!sc) {
      sc = MapVirtualKeyW(k->win_vk, MAPVK_VK_TO_VSC_EX);
      ext = (sc & 0xFF00) == 0xE000;
      sc &= 0xFF;
   }
   if (!sc) return;
   // Windows ignores wVk when KEYEVENTF_SCANCODE is set, so this changes nothing
   // there. It is filled in anyway, as the key this layout puts at that
   // position, because Wine and some hook-reading programs look at it.
   UINT vk = MapVirtualKeyW(ext ? (0xE000u | sc) : sc, MAPVK_VSC_TO_VK_EX);
   in.ki.wVk = (WORD)(vk ? vk : k->win_vk);
   in.ki.wScan = (WORD)sc;
   in.ki.dwFlags = KEYEVENTF_SCANCODE | (ext ? KEYEVENTF_EXTENDEDKEY : 0) |
                   (down ? 0 : KEYEVENTF_KEYUP);
   send_one(&in);
}

#endif
