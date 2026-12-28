// The few things Windows, Linux and macOS do differently, behind one set of
// names, so the rest of pluginhost reads the same on all three.
//
// This header includes no system header that drags in <windows.h>. That is on
// purpose: vst3_c_api.h defines its own char16_t, and the plugin backends must
// be able to include both this and that without the two fighting. The Windows
// types that leak through here (a SOCKET, an SRWLOCK, a CONDITION_VARIABLE)
// are each one pointer wide, so a plain pointer-sized stand-in carries them.
//
// Every path that crosses this layer is UTF-8. On Windows the layer turns it
// into UTF-16 and calls the W function, because the narrow (A) functions use
// the ANSI code page and lose every character outside it.

#ifndef PLUGINHOST_COMPAT_H
#define PLUGINHOST_COMPAT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

#if defined(_WIN32)
#define PH_PLATFORM "windows"
#elif defined(__APPLE__)
#define PH_PLATFORM "mac"
#else
#define PH_PLATFORM "linux"
#endif

#if !defined(_WIN32)
#include <pthread.h>
#endif

// ------------------------------------------------------------------ start-up

// Windows hands main() its arguments in the ANSI code page. This replaces them
// with UTF-8 copies of the real (wide) command line. Elsewhere it does nothing.
void compat_args(int *argc, char ***argv);
// Console output as UTF-8 on Windows; nothing elsewhere.
void compat_console(void);
// Run fn once when the user presses Ctrl-C or the process is told to stop, then
// exit. fn runs on its own thread, never inside a signal handler.
void compat_on_quit(void (*fn)(void));

// ------------------------------------------------------------------- sockets

#if defined(_WIN32)
typedef uintptr_t sock_t;  // SOCKET
#define BAD_SOCK ((sock_t)~(uintptr_t)0)
#else
typedef int sock_t;
#define BAD_SOCK (-1)
#endif

bool        net_init(void);
sock_t      net_listen_loopback(int port);  // BAD_SOCK on failure; see net_error
sock_t      net_connect_loopback(int port); // BAD_SOCK when nobody answers
sock_t      net_accept(sock_t srv);         // BAD_SOCK when the listener is gone
void        sock_close(sock_t s);
void        sock_timeouts(sock_t s, int recv_ms, int send_ms);
long        sock_recv(sock_t s, void *p, size_t n);  // <= 0: closed, error or timed out
long        sock_send(sock_t s, const void *p, size_t n);
const char *net_error(void);

// ---------------------------------------------------------------- the system

bool     random_bytes(void *out, size_t n);
char    *exe_path(const char *argv0);  // malloc'd, '/' separators, or NULL
void     open_browser(const char *url);
// A yes/no window from this program itself, where no web page can press the
// button. 1 yes, 0 no, -1 when this system has no way to show one.
int      ask_owner(const char *title, const char *text);
char    *env_get(const char *name);    // malloc'd UTF-8, or NULL when unset or empty
char     path_list_sep(void);          // ';' on Windows, ':' elsewhere
uint64_t now_ms(void);                 // monotonic
void     sleep_ms(unsigned ms);

// Plugins on Windows expect COM and a message queue on the thread that calls
// them. Call plugin_thread_init once on that thread; plugin_pump then delivers
// waiting messages for up to ms (0: only what is already there). Both do
// nothing elsewhere.
void plugin_thread_init(void);
void plugin_pump(unsigned ms);
// A number that changes when the file or folder at path changes; 0 if missing.
uint64_t file_stamp(const char *path);
// Run this program again as `self --probe path out`, hidden, and kill it after
// ms. False if this platform cannot, and the caller has to do the work itself.
bool run_probe(const char *self, const char *path, const char *out, unsigned ms);
// Leave now, without running any plugin's clean-up code.
void quit_now(int code);
// Blocks until the program that started this one closes our stdin or ends.
void wait_for_parent(void);
void file_remove(const char *path);
// More places where people keep plugins than the two the VST3 rules name.
// Adds them to out[n..max) and returns the new count; they may not exist.
int other_plugin_dirs(char **out, int n, int max);
// The folder for this program's own notes (made if needed), or NULL.
char *notes_dir(void);

// ---------------------------------------------------------- shared libraries

void       *lib_open(const char *path);
void       *lib_sym(void *lib, const char *name);
void        lib_close(void *lib);
const char *lib_error(void);  // why the last lib_open failed

// ------------------------------------------------------------- files, folders

typedef struct Dir Dir;
Dir        *dir_open(const char *path);
const char *dir_next(Dir *d);  // the next name, never "." or "..", NULL at the end
void        dir_close(Dir *d);

FILE *file_open(const char *path, const char *mode);
// The canonical absolute path, with links and junctions resolved, '/'
// separators, and no trailing '/'. NULL if it does not exist, or (on Windows)
// if it is a device such as NUL or COM1 rather than a file on a disk.
char *path_real(const char *path);
// True if p is root itself or something below it. Both must come from
// path_real. Windows compares without case, as its file systems do.
bool path_inside(const char *root, const char *p);

// ------------------------------------------------------------------- threads

#if defined(_WIN32)
typedef struct { void *p; } Mutex;  // SRWLOCK
typedef struct { void *p; } Cond;   // CONDITION_VARIABLE
#else
typedef pthread_mutex_t Mutex;
typedef pthread_cond_t  Cond;
#endif

void mutex_init(Mutex *m);
void mutex_lock(Mutex *m);
void mutex_unlock(Mutex *m);
void cond_init(Cond *c);
void cond_wait(Cond *c, Mutex *m);
void cond_broadcast(Cond *c);
// Start fn(arg) on a new thread nobody will join. False if none could start.
bool thread_start(void (*fn)(void *), void *arg);

#endif
